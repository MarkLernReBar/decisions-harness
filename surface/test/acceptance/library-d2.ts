// Batch D2 acceptance: run the seven measure and plan jobs end to end against a fresh live.mjs
// with the real local models (ADR 0012). For each job the operator answers only the requests the
// script expects: it attests, gives the values the job asks for, and — for a plan job — changes
// the one input the scenario's truth names. The run is checked against the scenario's ground truth
// and the boundary rules, and each stream is written for the browser check.
//
// Run with: node surface/test/acceptance/library-d2.ts  (or LIBRARY_BASE=http://host:port)
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {D2_JOBS, OPERATOR, checkJob, operatorPart, runJobOn, type Failure, type HarnessContext} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

// Batch D2's own port range.
async function freePort(): Promise<number> {
  for (let port = 59736; port <= 59750; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59736–59750.');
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

async function main(): Promise<void> {
  const existing = process.env.LIBRARY_BASE;
  const port = existing ? 0 : await freePort();
  const origin = existing ?? 'http://127.0.0.1:' + port;
  const child = existing ? null : await startServer(port);
  const ctx: HarnessContext = {origin, tenant, library, stageConfigs};
  const failures: Failure[] = [];
  const table: {job: string; path: string; shape: string; ops: number; criteria: string; figures: string; differences: string; change: string}[] = [];
  try {
    for (const jobId of D2_JOBS) {
      const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
      const summarise = (ops: typeof result.ops): {ops: number; criteria: string; figures: string; differences: string; change: string} => {
        const ended = ops.at(-1);
        const change = ops.find((op) => op.op === 'scenario.changed');
        return {
          ops: ops.length,
          criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
          figures: String(ops.filter((op) => op.op === 'figure.settled').length),
          differences: String(ops.filter((op) => op.op === 'reconciliation.settled').flatMap((op) => (op.op === 'reconciliation.settled' ? op.differences : [])).length),
          change: change?.op === 'scenario.changed' ? change.stepId : '—',
        };
      };
      // Path 1: the operator names the job (the acceptance's own path). Its stream is recorded.
      const unexpected: string[] = [];
      const result = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {libraryJob: jobId});
      if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
      checkJob(ctx, jobId, result, failures, {requireDecisionMatch: false});
      mkdirSync(streamsDir, {recursive: true});
      mkdirSync(fixturesDir, {recursive: true});
      writeFileSync(join(streamsDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      writeFileSync(join(fixturesDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      table.push({job: jobId, path: 'named', shape: truth.shape, ...summarise(result.ops)});
      // Path 2: the request stands alone and intake matches the job by decision, clearing τ and δ
      // (the browser's own path). Nothing is recorded from it.
      const intakeUnexpected: string[] = [];
      const intake = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, intakeUnexpected), {});
      if (intakeUnexpected.length) failures.push({job: jobId, what: 'the intake run asked for ' + intakeUnexpected.join('; ') + ', which the operator did not expect'});
      checkJob(ctx, jobId, intake, failures);
      table.push({job: jobId, path: 'intake', shape: truth.shape, ...summarise(intake.ops)});
    }
  } finally {
    child?.kill();
  }

  const header = ['job', 'path', 'shape', 'ops', 'criteria', 'figures', 'differences', 'change'];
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
    console.log('\nAll seven D2 measure and plan jobs are done with every criterion met, and every figure, difference and recalculation equals the planted truth.');
  }
}

await main();
