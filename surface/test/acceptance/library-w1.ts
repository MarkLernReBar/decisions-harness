// P4 wave 2, batch W1 acceptance: run the seven carry jobs end to end against a fresh live.mjs with
// the real local models, on both paths (named and intake). For each job the operator approves the
// gate only after checking that the preview is the scenario's planted truth and that the controls are
// declared; each run is checked against the scenario's staged truth and the boundary rules.
//
// Run with: node surface/test/acceptance/library-w1.ts
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {placeKey, placeWords} from '../../src/contracts/stream.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {answerOn, checkStagedPhase4, operatorPart, runJobOn, W1_JOBS, OPERATOR, type AskedInput, type Failure, type HarnessContext, type RunResult} from './harness.ts';
import type {Op} from '../../src/contracts/bridge.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

async function freePort(): Promise<number> {
  for (let port = 59796; port <= 59810; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59796–59810.');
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

// The operator checks the gate against the change stage's planted truth before it approves it.
function gateFault(op: Extract<RunResult['ops'][number], {op: 'gate.requested'}>, jobId: string): string | null {
  const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  if (truth.shape !== 'staged') return 'the scenario has no staged truth';
  const change = truth.stages.map((stage) => stage.truth).find((entry) => entry !== undefined && entry.shape === 'change');
  if (!change || change.shape !== 'change') return 'the scenario has no change stage';
  const planned = new Map(op.preview.writes.map((write) => [placeKey(write), write]));
  if (planned.size !== change.writes.length) return 'the preview writes ' + planned.size + ' place(s), the truth ' + change.writes.length;
  for (const write of change.writes) {
    const found = planned.get(placeKey(write));
    if (!found) return 'the preview does not write ' + placeWords(write);
    if (found.before !== write.before || found.after !== write.after) return 'the preview writes ' + JSON.stringify(found.after) + ' at ' + placeWords(write) + ', the truth ' + JSON.stringify(write.after);
  }
  const controlled = new Set((op.controls ?? []).map(placeKey));
  for (const control of change.controls) if (!controlled.has(placeKey(control))) return 'the gate declares no control at ' + placeWords(control);
  if (!op.wayBackWrites) return 'the gate carries no wayBackWrites';
  return null;
}

// The intake path: post the request with no library job, take the operator's choice when the decision
// model asks, and stream the run. Mirrors runJobOn, which does not answer an intake ask.
async function runIntakeOn(ctx: HarnessContext, jobId: string, onAsk: (op: Extract<Op, {op: 'input.requested'}>, capability: string) => Promise<void>, onGate: (op: Extract<Op, {op: 'gate.requested'}>, capability: string) => Promise<void>): Promise<RunResult> {
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const material = scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}));
  const post = (body: unknown) => fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  let response = await post({request: scenario.request, material});
  if (response.status === 300) {
    const choice = await response.json() as {candidates: {jobId: string}[]};
    const ids = choice.candidates.map((candidate) => candidate.jobId);
    if (!ids.includes(jobId)) throw new Error('intake offered ' + ids.join(', ') + ', not ' + jobId);
    response = await post({request: scenario.request, material, libraryJob: jobId, chosenFrom: ids});
  }
  if (response.status !== 200) throw new Error(jobId + ' was refused: ' + response.status + ' ' + (await response.text()));
  const capability = response.headers.get('x-job-capability');
  if (!capability) throw new Error(jobId + ' issued no capability.');
  const ops: Op[] = [];
  const asked: AskedInput[] = [];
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
      if (op.op === 'input.requested') { asked.push({requestId: op.requestId, criterionId: op.criterionId, kind: op.kind}); await onAsk(op, capability); }
      if (op.op === 'gate.requested') { asked.push({requestId: op.gateId, criterionId: '', kind: 'gate'}); await onGate(op, capability); }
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
  const table: {job: string; path: string; ops: number; criteria: string; writes: number; controls: number; readback: string; gate: string}[] = [];
  try {
    for (const jobId of W1_JOBS) {
      for (const path of ['named', 'intake'] as const) {
        const unexpected: string[] = [];
        let fault: string | null = null;
        let writes = 0;
        let controls = 0;
        const gateAnswer = async (op: Extract<Op, {op: 'gate.requested'}>, capability: string): Promise<void> => {
          fault = gateFault(op, jobId);
          writes = op.preview.writes.length;
          controls = op.controls?.length ?? 0;
          if (fault) {
            failures.push({job: jobId, what: path + ' gate was not the truth: ' + fault});
            await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'declined', digest: op.action.digest});
            return;
          }
          await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest});
        };
        const result = path === 'named'
          ? await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {libraryJob: jobId, onGate: gateAnswer})
          : await runIntakeOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), gateAnswer);
        if (unexpected.length) failures.push({job: jobId, what: path + ' asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
        checkStagedPhase4(ctx, jobId, result, failures, {requireDecisionMatch: path === 'intake'});
        const ended = result.ops.at(-1);
        const back = result.ops.find((op) => op.op === 'readback.checked');
        if (path === 'named' && !result.ops.some((op) => op.op === 'write.applied')) failures.push({job: jobId, what: 'the named path wrote nothing'});
        mkdirSync(streamsDir, {recursive: true});
        mkdirSync(fixturesDir, {recursive: true});
        if (path === 'named') {
          writeFileSync(join(streamsDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
          writeFileSync(join(fixturesDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
        }
        table.push({
          job: jobId, path, ops: result.ops.length,
          criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
          writes, controls,
          readback: back?.op === 'readback.checked' ? (back.matches ? 'matches' : 'differs') : 'none',
          gate: fault ? 'FAULT' : 'approved',
        });
      }
    }
  } finally {
    child?.kill();
  }

  const header = ['job', 'path', 'ops', 'criteria', 'writes', 'controls', 'readback', 'gate'];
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
    console.log('\nAll seven wave-2 W1 carry jobs are done with every criterion met on both paths.');
  }
}

await main();
