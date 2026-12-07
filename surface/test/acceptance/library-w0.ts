// Wave 2, W0 acceptance: run the carry pilot T06 end to end against a fresh live.mjs with the
// real local models (ADR 0015). The operator approves the gate only after checking that the
// preview is the staged truth's write set and that its controls are declared; the intake path
// runs the same job from the request alone, and a third run declines the gate so nothing is
// written. Each run is checked against T06's staged truth — one truth per stage, and the items
// each carry took — and against the boundary rules.
//
// Run with: node surface/test/acceptance/library-w0.ts   (or LIBRARY_BASE=http://host:port)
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
import {answerOn, checkStaged, operatorPart, runJobOn, CARRY_JOBS, OPERATOR, type Failure, type HarnessContext, type RunResult} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

// W0's own port range.
async function freePort(): Promise<number> {
  for (let port = 59781; port <= 59795; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59781–59795.');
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

// The staged truth's change stage: the writes and the controls the gate must declare.
function gateFault(op: Extract<RunResult['ops'][number], {op: 'gate.requested'}>, jobId: string): string | null {
  const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  if (truth.shape !== 'staged') return 'the scenario has no staged truth';
  const change = truth.stages.flatMap((stage) => (stage.truth && stage.truth.shape === 'change' ? [stage.truth] : []))[0];
  if (!change) return 'the staged truth has no change stage';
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

// What the run shows: the carries and the rows the screen settled.
const carried = (ops: RunResult['ops']): string => ops
  .filter((op) => op.op === 'stage.carried')
  .map((op) => (op.op === 'stage.carried' ? op.as + '=' + op.items.length : ''))
  .join(' ');

async function main(): Promise<void> {
  const existing = process.env.LIBRARY_BASE;
  const port = existing ? 0 : await freePort();
  const origin = existing ?? 'http://127.0.0.1:' + port;
  const child = existing ? null : await startServer(port);
  const ctx: HarnessContext = {origin, tenant, library, stageConfigs};
  const failures: Failure[] = [];
  const table: {job: string; path: string; ops: number; criteria: string; writes: number; controls: number; carried: string; gate: string}[] = [];
  try {
    for (const jobId of CARRY_JOBS) {
      const approve = async (options: {libraryJob?: string} & {label: string; record: boolean}) => {
        const unexpected: string[] = [];
        let fault: string | null = null;
        let writes = 0;
        let controls = 0;
        const run = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {
          ...(options.libraryJob ? {libraryJob: options.libraryJob} : {}),
          onGate: async (op, capability) => {
            fault = gateFault(op, jobId);
            writes = op.preview.writes.length;
            controls = op.controls?.length ?? 0;
            if (fault) {
              failures.push({job: jobId, what: 'the gate was not the staged truth: ' + fault});
              await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'declined', digest: op.action.digest});
              return;
            }
            await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest});
          },
        });
        if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
        checkStaged(ctx, jobId, run, failures, options.libraryJob ? {requireDecisionMatch: false} : {});
        const ended = run.ops.at(-1);
        if (!run.ops.some((op) => op.op === 'write.applied')) failures.push({job: jobId, what: 'the ' + options.label + ' path wrote nothing'});
        if (options.record) {
          mkdirSync(streamsDir, {recursive: true});
          mkdirSync(fixturesDir, {recursive: true});
          writeFileSync(join(streamsDir, jobId + '.ndjson'), run.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
          writeFileSync(join(fixturesDir, jobId + '.ndjson'), run.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
        }
        table.push({
          job: jobId, path: options.label, ops: run.ops.length,
          criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
          writes, controls, carried: carried(run.ops), gate: fault ? 'FAULT' : 'approved',
        });
      };

      // Path 1: the operator names the job. Its stream is recorded.
      await approve({libraryJob: jobId, label: 'named', record: true});
      // Path 2: the request stands alone and intake matches the job by decision.
      await approve({label: 'intake', record: false});

      // The decline path: the job ends stopped, nothing is written, nothing is read back.
      const declined = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, []), {libraryJob: jobId, onGate: async (op, capability) => {
        await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'declined', digest: op.action.digest});
      }});
      const declinedEnd = declined.ops.at(-1);
      if (declinedEnd?.op !== 'job.ended' || declinedEnd.outcome !== 'stopped') failures.push({job: jobId, what: 'a declined job ended ' + String(declinedEnd?.op === 'job.ended' ? declinedEnd.outcome : declinedEnd?.op)});
      if (declined.ops.some((op) => op.op === 'write.applied')) failures.push({job: jobId, what: 'a declined job wrote'});
      if (declined.ops.some((op) => op.op === 'readback.checked')) failures.push({job: jobId, what: 'a declined job read back'});
      writeFileSync(join(streamsDir, jobId + '-declined.ndjson'), declined.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      table.push({job: jobId, path: 'decline', ops: declined.ops.length, criteria: '—', writes: 0, controls: 0, carried: carried(declined.ops), gate: 'declined'});
    }
  } finally {
    child?.kill();
  }

  const header = ['job', 'path', 'ops', 'criteria', 'writes', 'controls', 'carried', 'gate'];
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
    console.log('\nT06 is done with every criterion met on both paths, its staged truth holds, and the decline path stops with nothing written.');
  }
}

await main();