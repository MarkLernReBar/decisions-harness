// P4 wave-2 W3 acceptance: run the five investigate-and-screen and screen-and-define jobs end to
// end against a fresh live.mjs with the real local models, on both paths (named and intake). For
// each job the operator answers only the requests the script expects; code fills every other
// field from the records. Each run is checked against the scenario's staged truth and the boundary
// rules, and each stream is written for the browser check.
//
// Run with: node surface/test/acceptance/library-w3.ts
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {
  checkPhase4Truth, checkStaged, operatorPart, OPERATOR, runJobOn, stageOps, W3_JOBS,
  type Failure, type HarnessContext, type RunResult,
} from './harness.ts';
import type {Op} from '../../src/contracts/bridge.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

async function freePort(): Promise<number> {
  for (let port = 59826; port <= 59840; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59826–59840.');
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

// The intake path (brief: named and intake, as library-w0.ts does): post without a libraryJob.
// When intake asks, choose this scenario's own job from the candidates it offered and re-post,
// then read the stream and answer as it is asked. A run intake refused is a failure.
async function runIntake(ctx: HarnessContext, jobId: string, onAsk: Parameters<typeof runJobOn>[2]): Promise<RunResult> {
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const material = scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}));
  let body: Record<string, unknown> = {request: scenario.request, material};
  let response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (response.status === 300) {
    const ask = (await response.json()) as {candidates: {jobId: string}[]; reason: string};
    const ids = ask.candidates.map((candidate) => candidate.jobId);
    if (!ids.includes(jobId)) throw new Error(jobId + ' was not among the candidates intake offered: ' + ids.join(', '));
    body = {...body, libraryJob: jobId, chosenFrom: ids};
    response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  }
  if (response.status !== 200) throw new Error(jobId + ' intake was refused: ' + response.status + ' ' + (await response.text()));
  const capability = response.headers.get('x-job-capability');
  if (!capability) throw new Error(jobId + ' intake issued no capability.');
  const ops: Op[] = [];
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
      if (op.op === 'input.requested') await onAsk(op, capability);
    }
  }
  return {ops, asked: []};
}

// The staged truth's own define stages are checked with the Phase 4 checker beside checkStaged.
function checkDefineStages(jobId: string, result: RunResult, failures: Failure[]): void {
  const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  if (truth.shape !== 'staged') return;
  for (const stage of truth.stages) {
    if (!stage.truth) continue;
    if (stage.truth.shape !== 'define' && stage.truth.shape !== 'monitor' && stage.truth.shape !== 'communicate') continue;
    checkPhase4Truth(jobId, stage.truth, stageOps(result.ops, jobId + '.' + stage.stageId), (what) => failures.push({job: jobId, what}));
  }
}

async function main(): Promise<void> {
  const existing = process.env.LIBRARY_BASE;
  const port = existing ? 0 : await freePort();
  const origin = existing ?? 'http://127.0.0.1:' + port;
  const child = existing ? null : await startServer(port);
  const ctx: HarnessContext = {origin, tenant, library, stageConfigs};
  const failures: Failure[] = [];
  const table: {job: string; path: string; ops: number; criteria: string; carried: string; cases: string; asked: number}[] = [];
  try {
    for (const jobId of W3_JOBS) {
      for (const path of ['named', 'intake'] as const) {
        const unexpected: string[] = [];
        const operator = operatorPart(ctx, OPERATOR[jobId]!, unexpected);
        const result = path === 'named'
          ? await runJobOn(ctx, jobId, operator, {libraryJob: jobId})
          : await runIntake(ctx, jobId, operator);
        if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
        checkStaged(ctx, jobId, result, failures, {requireDecisionMatch: path === 'named' ? false : true});
        checkDefineStages(jobId, result, failures);
        const ended = result.ops.at(-1);
        const carried = result.ops.filter((op) => op.op === 'stage.carried').flatMap((op) => (op.op === 'stage.carried' ? op.items.map((item) => item.itemId) : []));
        const cases = result.ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
        const file = jobId + (path === 'named' ? '' : '-intake') + '.ndjson';
        mkdirSync(streamsDir, {recursive: true});
        mkdirSync(fixturesDir, {recursive: true});
        writeFileSync(join(streamsDir, file), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
        if (path === 'named') writeFileSync(join(fixturesDir, file), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
        table.push({
          job: jobId, path,
          ops: result.ops.length,
          criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
          carried: carried.length ? carried.join(' ') : '—',
          cases: cases.length ? String(cases.length) : '—',
          asked: result.ops.filter((op) => op.op === 'input.requested').length,
        });
      }
    }
  } finally {
    child?.kill();
  }

  const header = ['job', 'path', 'ops', 'criteria', 'carried', 'cases', 'asked'];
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
    console.log('\nAll five P4 wave-2 W3 jobs are done with every criterion met on both paths, every stage equals its truth and every carry equals its items.');
  }
}

await main();
