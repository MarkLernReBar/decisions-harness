// P4 wave 2, batch W4 acceptance: run the four jobs end to end against a fresh live.mjs with the
// real local models, on both paths — the operator naming the job, and intake matching it by
// decision (or asking and the operator choosing it among the candidates). Each run must end done
// with every criterion met, checkStream clean and the run decision-led, every stage equal to its
// hand-written truth and every carry's items equal to their itemIds.
//
// Run with: node surface/test/acceptance/library-w4.ts
// Against a server already running: LIBRARY_BASE=http://127.0.0.1:59841 node surface/test/acceptance/library-w4.ts
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import type {Op} from '../../src/contracts/bridge.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {answerOn, checkStagedPhase4, operatorPart, runJobOn, OPERATOR, W4_JOBS, type Failure, type HarnessContext, type RunResult} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

// The batch's own ports (59841-59855): every process this file starts stays inside them.
async function freePort(): Promise<number> {
  for (let port = 59841; port <= 59855; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59841–59855.');
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer(port: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['prototype/live.mjs'], {cwd: root, env: {...process.env, PORT: String(port)}, stdio: ['ignore', 'pipe', 'pipe']});
  let log = '';
  child.stdout?.on('data', (chunk) => { log += String(chunk); });
  child.stderr?.on('data', (chunk) => { log += String(chunk); });
  const origin = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 480; i += 1) {
    if (child.exitCode !== null) throw new Error('live.mjs exited: ' + log.slice(-800));
    const response = await fetch(origin + '/health').catch(() => null);
    if (response?.ok) return child;
    await wait(250);
  }
  child.kill();
  throw new Error('live.mjs did not become ready. ' + log.slice(-800));
}

// Intake matches the job by decision; when the model cannot separate the candidates it asks, and
// the operator chooses the job among them and re-posts the choice (ADR 0014). A run on this path
// must therefore be decision-led or chosen, never the operator naming the job on their own.
async function runByIntake(ctx: HarnessContext, jobId: string, onAsk: Parameters<typeof runJobOn>[2]): Promise<RunResult> {
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const body = {request: scenario.request, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))};
  const post = (payload: unknown) => fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
  const first = await post(body);
  if (first.status === 300) {
    // The operator chooses the job among the candidates the model offered, and the re-post runs
    // it: the stream's program.set says the operator chose it among them.
    const ask = await first.json() as {candidates: {jobId: string}[]};
    return readStream(ctx, jobId, await post({...body, libraryJob: jobId, chosenFrom: ask.candidates.map((candidate) => candidate.jobId)}), onAsk);
  }
  if (first.status !== 200) throw new Error(jobId + ' was refused by intake: ' + first.status + ' ' + (await first.text()));
  // Intake ran it: read the stream exactly as runJobOn does.
  return readStream(ctx, jobId, first, onAsk);
}

async function readStream(ctx: HarnessContext, jobId: string, response: Response, onAsk: Parameters<typeof runJobOn>[2]): Promise<RunResult> {
  const capability = response.headers.get('x-job-capability');
  if (!capability) throw new Error(jobId + ' issued no capability.');
  const ops: Op[] = [];
  const asked: RunResult['asked'] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const op = JSON.parse(line) as Op;
      ops.push(op);
      if (op.op === 'input.requested') {
        asked.push({requestId: op.requestId, criterionId: op.criterionId, kind: op.kind});
        await onAsk(op, capability);
      }
      if (op.op === 'gate.requested') {
        asked.push({requestId: op.gateId, criterionId: '', kind: 'gate'});
        await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest});
      }
    }
  }
  return {ops, asked};
}

async function main(): Promise<void> {
  const existing = process.env.LIBRARY_BASE;
  const port = existing ? 0 : await freePort();
  const origin = existing ?? 'http://127.0.0.1:' + port;
  const child = existing ? null : await startServer(port);
  const ctx: HarnessContext = {origin, tenant, library, stageConfigs};
  const failures: Failure[] = [];
  const table: {job: string; path: string; ops: number; criteria: string; asked: string; carried: string}[] = [];
  try {
    for (const jobId of W4_JOBS) {
      for (const path of ['named', 'intake'] as const) {
        const unexpected: string[] = [];
        const result = path === 'named'
          ? await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {libraryJob: jobId})
          : await runByIntake(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected));
        if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator does not answer'});
        // The staged truth is held stage by stage and carry by carry, and each define,
        // monitor and communicate stage is held to its Phase 4 truth (review 2).
        checkStagedPhase4(ctx, jobId, result, failures, path === 'named' ? {requireDecisionMatch: false} : {});
        const ended = result.ops.at(-1);
        const carried = result.ops.filter((op) => op.op === 'stage.carried');
        mkdirSync(streamsDir, {recursive: true});
        mkdirSync(fixturesDir, {recursive: true});
        writeFileSync(join(streamsDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
        writeFileSync(join(fixturesDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
        table.push({
          job: jobId, path, ops: result.ops.length,
          criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
          asked: result.asked.map((entry) => entry.kind + ':' + entry.criterionId).join(', ') || 'none',
          carried: carried.map((op) => (op.op === 'stage.carried' ? op.as + ' (' + op.items.length + ')' : '')).join(', ') || 'none',
        });
      }
    }
  } finally {
    child?.kill();
  }

  const header = ['job', 'path', 'ops', 'criteria', 'asked', 'carried'];
  const widths = header.map((name, index) => Math.max(name.length, ...table.map((row) => String(Object.values(row)[index]).length)));
  const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ');
  console.log(line(header));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of table) console.log(line(Object.values(row).map(String)));

  if (failures.length) {
    console.error('\nFAILURES');
    for (const failure of failures) console.error('  ' + failure.job + ': ' + failure.what);
    process.exitCode = 1;
  } else {
    console.log('\nAll four W4 jobs are done with every criterion met on both the named and the intake path.');
  }
}

await main();