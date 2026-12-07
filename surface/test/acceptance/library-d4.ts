// P4-D batch D4 acceptance: run the seven define, monitor and communicate library jobs end to end
// against a fresh live.mjs with the real local models. For each job the operator answers only the
// requests the script expects (A06's and N15's attestations, N08's and T11's classify requests);
// every other field comes from the records. Each run is checked against the scenario's
// hand-written truth — every class, firing and fact — and the boundary rules, and each stream is
// written for the browser check.
//
// Run with: node surface/test/acceptance/library-d4.ts
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {D4_JOBS, OPERATOR, checkJob, checkTruthRows, operatorPart, runJobOn, type Failure, type HarnessContext, type RunResult} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

async function freePort(): Promise<number> {
  for (let port = 59766; port <= 59780; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59766–59780.');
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

// The four Phase 4 kinds, read from the job's own operations and compared with the scenario's
// hand-written truth. A case's class, a firing and a fact are the values the run must produce.
function checkD4(ctx: HarnessContext, jobId: string, result: RunResult, failures: Failure[]): void {
  const truth = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  const fail = (what: string) => failures.push({job: jobId, what});
  const {ops} = result;
  const factsOf = (): {factId: string; text: string}[] => ops.flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
  if (truth.shape === 'define' || truth.shape === 'communicate') {
    const cases = ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
    const byId = new Map(cases.map((entry) => [entry.caseId, entry.classId]));
    const wanted = new Map((truth.cases ?? []).map((entry) => [entry.caseId, entry.classId]));
    // Both directions: the run classifies exactly the cases the truth names, each as the truth
    // gives it (review F6).
    if (byId.size !== wanted.size) fail('the run classified ' + byId.size + ' cases, the truth ' + wanted.size);
    for (const [caseId, classId] of wanted) if (byId.get(caseId) !== classId) fail('case ' + caseId + ' is ' + String(byId.get(caseId)) + ', the truth ' + classId);
    const taught = ops.filter((op) => op.op === 'teaching.checked').flatMap((op) => (op.op === 'teaching.checked' ? op.cases : []));
    for (const {caseId, classId} of truth.teaching ?? []) {
      const entry = taught.find((candidate) => candidate.caseId === caseId);
      if (!entry) fail('no teaching check of the unseen case ' + caseId);
      else if (entry.classId !== classId) fail('the unseen case ' + caseId + ' is classified ' + entry.classId + ', the truth ' + classId);
      else if (entry.answer.classId !== classId) fail('the colleague answered ' + entry.answer.classId + ' for ' + caseId + ', and the definition gives ' + classId);
    }
  }
  if (truth.shape === 'monitor') {
    const replays = ops.filter((op) => op.op === 'check.replayed');
    const last = replays.at(-1);
    if (!last || last.op !== 'check.replayed') fail('no check was replayed');
    else if (JSON.stringify(last.observations.map((observation) => observation.fired)) !== JSON.stringify(truth.firings)) fail('the firings are not the hand-written truth');
  }
  if ((truth.shape === 'define' || truth.shape === 'monitor' || truth.shape === 'communicate') && truth.factIds) {
    const ids = factsOf().map((fact) => fact.factId).sort();
    const wanted = [...truth.factIds].sort();
    if (JSON.stringify(ids) !== JSON.stringify(wanted)) fail('the facts are ' + ids.join(', ') + ', the truth ' + wanted.join(', '));
  }
  // Review F6: every value the stage establishes from the records equals the hand-written truth.
  if ((truth.shape === 'define' || truth.shape === 'monitor' || truth.shape === 'communicate') && truth.fields) {
    const recorded = ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    for (const {field, value} of truth.fields) {
      const found = recorded.filter((entry) => entry.field === field).map((entry) => entry.value);
      if (!found.length) fail('nothing recorded ' + field);
      else if (!found.includes(value)) fail(field + ' is ' + JSON.stringify(found) + ', the truth ' + JSON.stringify(value));
    }
  }
  for (const problem of checkTruthRows(truth as {rows?: {regionId: string; key: string; cells: string[]; receipts: {sourceId: string; recordId: string; field?: string}[]}[]}, ops)) fail(problem);
  if (ops.some((op) => op.op === 'gate.requested')) fail('a gate was requested');
}

async function main(): Promise<void> {
  const existing = process.env.LIBRARY_BASE;
  const port = existing ? 0 : await freePort();
  const origin = existing ?? 'http://127.0.0.1:' + port;
  const child = existing ? null : await startServer(port);
  const ctx: HarnessContext = {origin, tenant, library, stageConfigs};
  const failures: Failure[] = [];
  const table: {job: string; shape: string; ops: number; criteria: string; facts: string}[] = [];
  try {
    for (const jobId of D4_JOBS) {
      const unexpected: string[] = [];
      const result = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {libraryJob: jobId});
      if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
      checkJob(ctx, jobId, result, failures, {requireDecisionMatch: false});
      checkD4(ctx, jobId, result, failures);
      const ended = result.ops.at(-1);
      const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
      const facts = result.ops.filter((op) => op.op === 'facts.settled').flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
      mkdirSync(streamsDir, {recursive: true});
      mkdirSync(fixturesDir, {recursive: true});
      writeFileSync(join(streamsDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      writeFileSync(join(fixturesDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      table.push({
        job: jobId,
        shape: truth.shape,
        ops: result.ops.length,
        criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
        facts: String(facts.length),
      });
    }
  } finally {
    child?.kill();
  }

  const header = ['job', 'shape', 'ops', 'criteria', 'facts'];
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
    console.log('\nAll seven D4 jobs are done with every criterion met, checkStream is clean and every run is decision-led.');
  }
}

await main();
