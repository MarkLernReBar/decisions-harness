// Phase 1 acceptance: run the eight library jobs end to end against a fresh live.mjs with the
// real local models, and check each one against the tenant's ground truth
// (docs/operator-surface-runtime.md, "Acceptance").
//
// The script plays the operator: it answers each attestation and each request for values the
// job makes, through the answer route, and fails if a job asks for something it did not
// expect. A job that stops, refuses, fails, or leaves a criterion unmet fails the phase.
//
// Run with: node surface/test/acceptance/phase1.ts
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {JOBS, OPERATOR, checkJob, checkNegative, matchOf, operatorPart, runJobOn, type Failure, type HarnessContext, type RunResult} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const streamsDir = join(here, 'streams');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

async function freePort(): Promise<number> {
  for (let port = 59601; port < 59660; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port above 59600.');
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
  // A fresh live.mjs on its own port by default. PHASE1_BASE points the same assertions at a
  // server already running (a warm run while iterating on the runtime).
  const existing = process.env.PHASE1_BASE;
  const port = existing ? 0 : await freePort();
  const origin = existing ?? 'http://127.0.0.1:' + port;
  const child = existing ? null : await startServer(port);
  const ctx: HarnessContext = {origin, tenant, library, stageConfigs};
  const failures: Failure[] = [];
  const streams: Record<string, RunResult> = {};
  const table: {job: string; ops: number; criteria: number; matched: string; score: string; margin: string; runnerUp: string; truth: string; divergence: string; asked: number}[] = [];
  try {
    for (const jobId of JOBS) {
      const unexpected: string[] = [];
      const result = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected));
      if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
      streams[jobId] = result;
      checkJob(ctx, jobId, result, failures);
      const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
      const ended = result.ops.at(-1);
      const matched = matchOf(result.ops);
      table.push({
        job: jobId,
        ops: result.ops.length,
        criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length : 0,
        matched: matched ? matched.jobId + (matched.jobId === jobId ? '' : ' (WRONG)') : '—',
        score: matched?.score === null || matched?.score === undefined ? '—' : matched.score.toFixed(4),
        margin: matched?.margin === null || matched?.margin === undefined ? '—' : matched.margin.toFixed(3),
        runnerUp: matched?.runnerUp ? matched.runnerUp.jobId + ' ' + matched.runnerUp.score.toFixed(4) : '—',
        truth: scenario.groundTruth.shape === 'screen' ? 'screen ' + scenario.groundTruth.candidates.length + ' rows' : 'investigate',
        divergence: scenario.groundTruth.shape === 'investigate' ? scenario.groundTruth.firstDivergence.step : '—',
        asked: result.asked.length,
      });
      mkdirSync(streamsDir, {recursive: true});
      writeFileSync(join(streamsDir, jobId + '.ndjson'), result.ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
    }
    checkNegative(streams.T01!, streams.T02!, ctx, failures);
  } finally {
    child?.kill();
  }

  const header = ['job', 'ops', 'criteria', 'matched', 'score', 'margin', 'runnerUp', 'truth', 'divergence', 'asked'];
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
    console.log('\nAll eight jobs are done, every criterion is met, checkStream is clean and the run is decision-led.');
  }
}

await main();
