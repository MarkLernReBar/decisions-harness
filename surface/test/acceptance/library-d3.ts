// P4-D batch D3 acceptance: run the six investigate and screen library jobs end to end against a
// fresh live.mjs with the real local models. For each job the operator answers only the requests
// the script expects (these jobs ask for attestations; code fills every field from the records).
// Each run is checked against the scenario's hand-written truth and the boundary rules, and each
// stream is written for the browser check.
//
// Run with: node surface/test/acceptance/library-d3.ts
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {D3_JOBS, OPERATOR, checkJob, operatorPart, runJobOn, type Failure, type HarnessContext} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');
const fixturesDir = join(here, '..', '..', 'fixtures', 'streams', 'library');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

async function freePort(): Promise<number> {
  for (let port = 59751; port <= 59765; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59751–59765.');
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
  const table: {job: string; shape: string; ops: number; criteria: string; divergence: string; rows: string; facts: string}[] = [];
  try {
    for (const jobId of D3_JOBS) {
      const unexpected: string[] = [];
      const result = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {libraryJob: jobId});
      if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
      checkJob(ctx, jobId, result, failures, {requireDecisionMatch: false});
      // Review M4: every consequential T07 row has a person and a next action recorded by code, and
      // the recurrence is the material's own line. Review M5: the buyer's M11 hand-off carries the
      // decided next contact in its own region, never the timeline Partnerships and the manager get.
      if (jobId === 'T07') {
        const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? [op] : []));
        for (const name of ['Cedarline Works', 'Grayling Precision', 'Thornbury Castings']) {
          const row = recorded.find((op) => op.values.some((value) => value.field === 'person' && value.value.startsWith(name)));
          if (!row || row.by.kind !== 'code' || !row.values.some((value) => value.field === 'next action' && value.value.startsWith(name))) failures.push({job: jobId, what: name + ' has no person and next action recorded by code'});
        }
        const recurrence = recorded.flatMap((op) => op.values).some((value) => value.receipts.some((receipt) => receipt.sourceId === 'T07-material-note' && /come back every morning/.test(receipt.excerpt ?? '')));
        if (!recurrence) failures.push({job: jobId, what: 'no value cites the material line that says the unowned ones recur'});
      }
      if (jobId === 'M11') {
        const buyer = result.ops.find((op) => op.op === 'handoff.prepared' && op.recipients.includes('the buyer'));
        const partnerships = result.ops.find((op) => op.op === 'handoff.prepared' && op.recipients.includes('Dev in Partnerships'));
        if (!buyer || buyer.op !== 'handoff.prepared' || !partnerships || partnerships.op !== 'handoff.prepared') failures.push({job: jobId, what: 'a hand-off is missing'});
        else if (buyer.regionId === partnerships.regionId) failures.push({job: jobId, what: 'the buyer is handed the same region as Partnerships'});
        else {
          const rows = result.ops.filter((op) => op.op === 'rows.resolved' && op.regionId === buyer.regionId).flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
          if (rows.length !== 1 || !/Elena Novak/.test(rows[0]!.cells.join(' '))) failures.push({job: jobId, what: 'the buyer\'s region does not name Elena Novak as the next contact'});
        }
      }
      const ended = result.ops.at(-1);
      const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
      const divergence = result.ops.find((op) => op.op === 'divergence.marked');
      const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
      const fields = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
      mkdirSync(streamsDir, {recursive: true});
      mkdirSync(fixturesDir, {recursive: true});
      writeFileSync(join(streamsDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      writeFileSync(join(fixturesDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
      table.push({
        job: jobId,
        shape: truth.shape,
        ops: result.ops.length,
        criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
        divergence: divergence?.op === 'divergence.marked' ? divergence.eventId : '—',
        rows: rows.length ? String(rows.length) : '—',
        facts: String(fields.length),
      });
    }
  } finally {
    child?.kill();
  }

  const header = ['job', 'shape', 'ops', 'criteria', 'divergence', 'rows', 'facts'];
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
    console.log('\nAll six D3 jobs are done with every criterion met, checkStream is clean and every run is decision-led.');
  }
}

await main();
