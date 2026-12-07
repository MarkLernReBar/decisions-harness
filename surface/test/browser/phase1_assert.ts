// The stream half of the browser acceptance (test/browser/phase1_check.py captures the
// streams and the browser evidence; this script checks them with the Phase 1 harness).
// Run: node surface/test/browser/phase1_assert.ts <streams-dir> <summary.json>
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkStream, classifyRun} from '../../src/contracts/boundary.ts';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {checkJob, type Failure, type HarnessContext, type RunResult} from '../acceptance/harness.ts';
import {ledgerDispositions} from './ledger-order.ts';
import {evidenceProblems, jobOfRun, PHASE_RUN_KEYS, recordedProblems, runKeyProblems, type RunEvidence} from './evidence.ts';

const [streamsDirArg, summaryArg] = process.argv.slice(2);
if (!streamsDirArg || !summaryArg) throw new Error('usage: phase1_assert.ts <streams-dir> <summary.json>');
const summary = JSON.parse(readFileSync(summaryArg, 'utf8')) as Record<string, RunEvidence & {
  criteriaShown: number;
  dispositions: Record<string, string[]>;
}>;

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const ctx: HarnessContext = {origin: 'http://browser', tenant, library, stageConfigs};

const failures: Failure[] = [];
for (const what of runKeyProblems(Object.keys(summary), PHASE_RUN_KEYS.phase1)) failures.push({job: 'summary', what});
const table: Array<{job: string; matched: string; outcome: string; criteria: string; console: number; foreign: number}> = [];
for (const key of Object.keys(summary)) {
  // A rerun of a job (reduced motion, a phone viewport) is its own run with its own stream.
  const jobId = jobOfRun(key);
  const text = readFileSync(streamsDirArg + '/' + key + '.ndjson', 'utf8');
  const ops = text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  const result: RunResult = {ops, asked: []};
  const before = failures.length;
  checkJob(ctx, jobId, result, failures);
  for (const failure of failures.slice(before)) failure.job = key;

  // The browser's own evidence, the canvas's end state and the motion recorder's verdict.
  const seen = summary[key]!;
  for (const what of evidenceProblems(seen)) failures.push({job: key, what});
  for (const what of recordedProblems(ops, seen.recorded)) failures.push({job: key, what});

  // The visible criteria count equals the stream's.
  const ended = ops.at(-1);
  const metInStream = ended && ended.op === 'job.ended'
    ? ended.criteria.filter((criterion: {met: boolean}) => criterion.met).length
    : 0;
  if (metInStream !== seen.criteriaShown) failures.push({job: key, what: 'the canvas shows ' + seen.criteriaShown + ' met criteria, the stream says ' + metInStream});

  // The dispositions shown equal the stream's rows, per ledger region, in the order the
  // canvas lists a ledger's rows (test/browser/ledger-order.ts).
  // The canvas shows a disposition in words (hyphens as spaces, capital first), so the
  // comparison is against that same label form.
  const labelOf = (disposition: string): string => {
    const words = disposition.replace(/-/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  };
  const streamDispositions: Record<string, string[]> = Object.fromEntries(
    Object.entries(ledgerDispositions(ops)).map(([regionId, dispositions]) => ['region:' + regionId, dispositions.map(labelOf)]),
  );
  // Every ledger either side names: a region the stream resolved rows in that the canvas did
  // not show fails, as does a shown region whose dispositions differ.
  for (const region of new Set([...Object.keys(seen.dispositions), ...Object.keys(streamDispositions)])) {
    const shown = seen.dispositions[region];
    const wanted = streamDispositions[region] ?? [];
    if (shown === undefined) {
      failures.push({job: key, what: region + ' resolved ' + wanted.length + ' rows in the stream, but the canvas shows no such ledger'});
      continue;
    }
    if (JSON.stringify(shown) !== JSON.stringify(wanted)) {
      failures.push({job: key, what: region + ' shows [' + shown.join(',') + '], the stream resolved [' + wanted.join(',') + ']'});
    }
  }
  // The run is decision-led, as the acceptance table requires.
  const run = classifyRun(ops, {library, stageConfigs});
  if (run.run !== 'decision-led') failures.push({job: key, what: 'classifyRun is ' + run.run});
  const violations = checkStream(ops, {library, stageConfigs});
  if (violations.length) failures.push({job: key, what: 'checkStream: ' + violations.slice(0, 3).map((v) => v.rule).join(',')});

  const frameOp = ops.find((op) => op.op === 'job.framed');
  const matched = frameOp && frameOp.op === 'job.framed' ? frameOp.frame.libraryJob ?? '—' : '—';
  table.push({
    job: key,
    matched,
    outcome: ended && ended.op === 'job.ended' ? ended.outcome : 'no end',
    criteria: metInStream + ' met / shown ' + seen.criteriaShown,
    console: seen.consoleErrors.length + seen.pageErrors.length,
    foreign: seen.foreignRequests.length,
  });
}

const header = ['job', 'matched', 'outcome', 'criteria', 'console', 'foreign'];
const widths = header.map((name, index) => Math.max(name.length, ...table.map((row) => String(Object.values(row)[index]).length)));
const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ');
console.log(line(header));
console.log(widths.map((width) => '-'.repeat(width)).join('  '));
for (const row of table) console.log(line(Object.values(row).map(String)));

if (failures.length) {
  console.error('FAILURES');
  for (const failure of failures) console.error('  ' + failure.job + ': ' + failure.what);
  process.exitCode = 1;
} else {
  console.log('All jobs: ended done with every criterion met, clean, decision-led, and the canvas showed it.');
}
