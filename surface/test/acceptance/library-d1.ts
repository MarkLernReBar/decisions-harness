// P4-D batch D1 acceptance: run the seven change jobs end to end against a fresh live.mjs with
// the real local models, on both paths. For each job the operator approves the gate only after
// checking that the preview is the scenario's planted truth and that the controls are declared;
// then it runs the job again and declines, so nothing is written.
//
// Run with: node surface/test/acceptance/library-d1.ts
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
import {answerOn, checkJob, operatorPart, runJobOn, D1_JOBS, OPERATOR, type Failure, type HarnessContext, type RunResult} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

async function freePort(): Promise<number> {
  for (let port = 59721; port <= 59735; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59721–59735.');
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

// The operator checks the gate against the planted truth before it approves it.
function gateFault(op: Extract<RunResult['ops'][number], {op: 'gate.requested'}>, jobId: string): string | null {
  const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  if (truth.shape !== 'change') return 'the scenario has no change truth';
  const planned = new Map(op.preview.writes.map((write) => [placeKey(write), write]));
  if (planned.size !== truth.writes.length) return 'the preview writes ' + planned.size + ' place(s), the truth ' + truth.writes.length;
  for (const write of truth.writes) {
    const found = planned.get(placeKey(write));
    if (!found) return 'the preview does not write ' + placeWords(write);
    if (found.before !== write.before || found.after !== write.after) return 'the preview writes ' + JSON.stringify(found.after) + ' at ' + placeWords(write) + ', the truth ' + JSON.stringify(write.after);
  }
  const controlled = new Set((op.controls ?? []).map(placeKey));
  for (const control of truth.controls) if (!controlled.has(placeKey(control))) return 'the gate declares no control at ' + placeWords(control);
  if (!op.wayBackWrites) return 'the gate carries no wayBackWrites';
  return null;
}

// F3: a job whose criterion names records beyond the written asset must list those records on the
// stage that checks it, and the criterion must cite each one. The truth names them, by criterion.
function readsFault(ops: RunResult['ops'], jobId: string): string | null {
  const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  if (truth.shape !== 'change' || !truth.reads) return null;
  for (const read of truth.reads) {
    const criterionId = jobId + '.' + read.criterionId;
    const checked = ops.find((op) => op.op === 'criterion.checked' && op.criterionId === criterionId);
    if (checked?.op !== 'criterion.checked' || !checked.met) return criterionId + ' was not met';
    const region = ops.find((op) => op.op === 'region.opened' && op.region.regionId.endsWith('-records'));
    if (region?.op !== 'region.opened') return criterionId + ' opened no records region';
    const listed = new Set(ops.flatMap((op) => (op.op === 'rows.resolved' && op.regionId === region.region.regionId ? op.rows.flatMap((row) => (row.receipts ?? []).flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))) : [])));
    const cited = new Set(checked.evidence.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : [])));
    for (const id of read.recordIds) {
      if (!listed.has(id)) return criterionId + ' does not list ' + id + ' in ' + region.region.regionId;
      if (!cited.has(id)) return criterionId + ' does not cite ' + id;
    }
  }
  return null;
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
    for (const jobId of D1_JOBS) {
      const unexpected: string[] = [];
      let fault: string | null = null;
      let writes = 0;
      let controls = 0;
      const approved = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {libraryJob: jobId, onGate: async (op, capability) => {
        fault = gateFault(op, jobId);
        writes = op.preview.writes.length;
        controls = op.controls?.length ?? 0;
        if (fault) {
          failures.push({job: jobId, what: 'the gate was not the truth: ' + fault});
          await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'declined', digest: op.action.digest});
          return;
        }
        await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest});
      }});
      if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
      checkJob(ctx, jobId, approved, failures, {requireDecisionMatch: false});
      const readsProblem = readsFault(approved.ops, jobId);
      if (readsProblem) failures.push({job: jobId, what: 'the records the criterion names were not read: ' + readsProblem});
      const ended = approved.ops.at(-1);
      const back = approved.ops.find((op) => op.op === 'readback.checked');
      if (!approved.ops.some((op) => op.op === 'write.applied')) failures.push({job: jobId, what: 'the approve path wrote nothing'});
      if (jobId === 'T10') {
        // The report is retired only after the users are told (ADR 0016): the hand-off and the c2
        // attestation come before the gate, and the gate and the write are in s2.
        const index = (test: (op: RunResult['ops'][number]) => boolean) => approved.ops.findIndex(test);
        const gate = index((op) => op.op === 'gate.requested');
        const handoff = index((op) => op.op === 'handoff.prepared');
        const c2 = index((op) => op.op === 'criterion.checked' && op.criterionId === 'T10.c2');
        const gateOp = approved.ops[gate];
        if (gate < 0 || handoff < 0 || c2 < 0) failures.push({job: jobId, what: 'the stream lacks a gate (' + gate + '), a hand-off (' + handoff + ') or the c2 check (' + c2 + ')'});
        else {
          if (handoff > gate) failures.push({job: jobId, what: 'the hand-off came after the gate'});
          if (c2 > gate) failures.push({job: jobId, what: 'the c2 attestation came after the gate'});
        }
        if (gateOp?.op !== 'gate.requested' || gateOp.stageId !== 'T10.s2') failures.push({job: jobId, what: 'the gate was not requested in s2'});
      }
      mkdirSync(streamsDir, {recursive: true});
      mkdirSync(fixturesDir, {recursive: true});
      writeFileSync(join(streamsDir, jobId + '.ndjson'), approved.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      writeFileSync(join(fixturesDir, jobId + '.ndjson'), approved.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      table.push({
        job: jobId, path: 'approve', ops: approved.ops.length,
        criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
        writes, controls,
        readback: back?.op === 'readback.checked' ? (back.matches ? 'matches' : 'differs') : 'none',
        gate: fault ? 'FAULT' : 'approved',
      });

      // The decline path: the job ends stopped, nothing is written, nothing is read back.
      const declined = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, []), {libraryJob: jobId, onGate: async (op, capability) => {
        await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'declined', digest: op.action.digest});
      }});
      const declinedEnd = declined.ops.at(-1);
      if (declinedEnd?.op !== 'job.ended' || declinedEnd.outcome !== 'stopped') failures.push({job: jobId, what: 'a declined job ended ' + String(declinedEnd?.op === 'job.ended' ? declinedEnd.outcome : declinedEnd?.op)});
      if (declined.ops.some((op) => op.op === 'write.applied')) failures.push({job: jobId, what: 'a declined job wrote'});
      if (declined.ops.some((op) => op.op === 'readback.checked')) failures.push({job: jobId, what: 'a declined job read back'});
      writeFileSync(join(streamsDir, jobId + '-declined.ndjson'), declined.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      table.push({job: jobId, path: 'decline', ops: declined.ops.length, criteria: '—', writes: 0, controls: 0, readback: 'none', gate: 'declined'});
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
    console.log('\nAll seven P4-D change jobs are done with every criterion met on the approve path, and stop with nothing written on the decline path.');
  }
}

await main();
