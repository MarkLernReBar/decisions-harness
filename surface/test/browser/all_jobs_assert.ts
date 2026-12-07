// The stream half of the all-jobs browser check (all_jobs_check.py captures the streams and the
// canvas evidence). Each job must end done, run as its own library job, pass the boundary check,
// be decision-led, hold the scenario's ground truth the way the live acceptance suite holds it
// (ground_truth.ts), show exactly the met criteria the stream checks, and show each carried line
// in the words of its own take. ADR 0010: the check proves what it names, and the summary says
// which jobs have no ground-truth check.
// Run: node test/browser/all_jobs_assert.ts <streams-dir> <summary.json>
import {readFileSync, writeFileSync} from 'node:fs';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {checkStream, classifyRun} from '../../src/contracts/boundary.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import type {Failure, HarnessContext} from '../acceptance/harness.ts';
import type {StageCarried} from '../../src/contracts/stream.ts';
import {checkGroundTruth} from './ground_truth.ts';
import {evidenceProblems, recordedProblems, type RunEvidence} from './evidence.ts';

const [streamsDirArg, summaryArg] = process.argv.slice(2);
if (!streamsDirArg || !summaryArg) throw new Error('usage: all_jobs_assert.ts <streams-dir> <summary.json>');

interface CarriedLine {
  as: string;
  take: string;
  from: string;
  count: number;
  text: string;
}
interface CarriedStage {
  stage: string;
  lines: CarriedLine[];
}
interface Seen extends RunEvidence {
  source: string;
  shape: string | null;
  outcome: string;
  criteriaShown: number;
  criteriaTotal: number;
  choiceAnswered?: boolean;
  carried?: CarriedStage[];
  groundTruth?: {checked: boolean; shape?: string; reason?: string};
}
const summary = JSON.parse(readFileSync(summaryArg, 'utf8')) as Record<string, Seen>;
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const ctx: HarnessContext = {origin: 'http://browser', tenant, library, stageConfigs};

// The words a carried line says, built from the op's own take and items and the source stage's
// title (ADR 0015), not from the canvas's own function: a line that named other rows, classes or
// keys than the take does must not pass.
const orList = (items: readonly string[]): string => (items.length <= 2 ? items.join(' or ') : items.slice(0, -1).join(', ') + ' or ' + items[items.length - 1]);
const andList = (items: readonly string[]): string => (items.length <= 2 ? items.join(' and ') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1]);
const noun = (count: number, one: string, many: string): string => (count === 1 ? one : many);
const dispositionWords = (disposition: string): string => {
  const words = disposition.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};
const carriedWordsOf = (op: StageCarried, source: string): string => {
  const count = op.items.length;
  const take = op.take;
  switch (take.kind) {
    case 'rows': return 'Took ' + count + ' ' + noun(count, 'row', 'rows') + ' marked ' + orList(take.dispositions.map(dispositionWords)) + ' by ' + source;
    case 'cases': return 'Took ' + count + ' ' + noun(count, 'case', 'cases') + ' classed ' + orList(take.classes) + ' by ' + source;
    case 'cause': return 'Took the ' + count + ' ' + noun(count, take.object, take.object + 's') + ' the top cause in ' + source + ' cites';
    case 'figures': return 'Took ' + andList(take.keys) + ' from ' + source;
    case 'steps': return 'Took ' + count + ' ' + noun(count, 'plan step', 'plan steps') + ' from ' + source;
    case 'writes': return 'Took ' + count + ' confirmed ' + noun(count, 'write', 'writes') + ' from ' + source;
    case 'readback': return 'Took ' + count + ' ' + noun(count, 'value', 'values') + ' read back by ' + source;
  }
};

const failures: Failure[] = [];
const table: Array<{job: string; shape: string; source: string; outcome: string; criteria: string; truth: string; stream: string}> = [];

for (const jobId of Object.keys(summary)) {
  const seen = summary[jobId]!;
  const fail = (what: string) => failures.push({job: jobId, what});
  const ops = readFileSync(streamsDirArg + '/' + jobId + '.ndjson', 'utf8')
    .split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  const frame = ops.find((op) => op.op === 'job.framed');
  const ended = ops.at(-1);
  if (!ended || ended.op !== 'job.ended') fail('the stream does not end with job.ended');
  else if (ended.outcome !== 'done') fail('the job ended ' + ended.outcome + ': ' + String(ended.reason ?? ''));
  if (!frame || frame.op !== 'job.framed') fail('the stream has no job.framed');
  else if (frame.frame.libraryJob !== jobId) fail('the run matched ' + String(frame.frame.libraryJob) + ', not ' + jobId);

  // The browser's own evidence: console, page errors, foreign requests, the canvas's end state (no
  // outcome, the stream-error state or an outcome other than Done fails) and the motion recorder.
  for (const what of evidenceProblems(seen)) fail(what);
  for (const what of recordedProblems(ops, seen.recorded)) fail(what);

  const violations = checkStream(ops, {library, stageConfigs});
  if (violations.length) fail('checkStream found ' + violations.length + ': ' + violations.slice(0, 3).map((v) => v.rule).join(','));
  const run = classifyRun(ops, {library, stageConfigs});
  if (run.run !== 'decision-led') fail('classifyRun is ' + run.run);

  // The same ground-truth check the live acceptance suite runs for this job.
  const before = failures.length;
  const truth = checkGroundTruth(ctx, jobId, ops, failures);
  for (const failure of failures.slice(before)) failure.job = jobId;
  seen.groundTruth = truth.checked ? {checked: true, shape: truth.shape} : {checked: false, reason: truth.reason};

  const met = ended && ended.op === 'job.ended' ? ended.criteria.filter((criterion: {met: boolean}) => criterion.met).length : 0;
  const total = ended && ended.op === 'job.ended' ? ended.criteria.length : 0;
  if (met !== seen.criteriaShown) fail('the canvas shows ' + seen.criteriaShown + ' met criteria, the stream says ' + met);
  if (total !== seen.criteriaTotal) fail('the canvas shows ' + seen.criteriaTotal + ' criteria, the stream reports ' + total);

  // Every part the stream carried shows as one line on its own stage, in the words of its own take
  // (ADR 0015): the count, the source stage's title, and the dispositions, classes or keys the
  // take names. A job whose stream carries nothing shows no line.
  const stageTitles = new Map<string, string>();
  for (const op of ops) {
    if (op.op === 'program.set') for (const stage of op.program.stages) stageTitles.set(stage.stageId, stage.title);
    if (op.op === 'program.amended') for (const stage of op.stages) stageTitles.set(stage.stageId, stage.title);
  }
  const carriedOps = ops.filter((op) => op.op === 'stage.carried') as StageCarried[];
  const shownCarried = seen.carried ?? [];
  const shownLines = shownCarried.flatMap((entry) => entry.lines.map((line) => ({...line, stage: entry.stage})));
  if (shownLines.length !== carriedOps.length) fail('the canvas shows ' + shownLines.length + ' carried line(s), the stream writes ' + carriedOps.length);
  for (const op of carriedOps) {
    const line = shownLines.find((candidate) => candidate.stage === op.stageId && candidate.as === op.as);
    if (!line) { fail('stage ' + op.stageId + ' does not show the part ' + op.as); continue; }
    if (line.take !== op.take.kind) fail('part ' + op.as + ' shows take ' + line.take + ', the stream says ' + op.take.kind);
    if (line.from !== op.from) fail('part ' + op.as + ' names source ' + line.from + ', the stream says ' + op.from);
    if (line.count !== op.items.length) fail('part ' + op.as + ' shows ' + line.count + ' item(s), the stream carries ' + op.items.length);
    const words = carriedWordsOf(op, stageTitles.get(op.from) ?? op.from);
    if (line.text !== words) fail('the line for ' + op.as + ' reads “' + line.text + '”, the take says “' + words + '”');
  }
  table.push({
    job: jobId,
    shape: seen.shape ?? '—',
    source: seen.source,
    outcome: ended && ended.op === 'job.ended' ? ended.outcome : 'no end',
    criteria: met + '/' + total + ' shown ' + seen.criteriaShown + '/' + seen.criteriaTotal,
    truth: seen.groundTruth.checked ? 'checked (' + seen.groundTruth.shape + ')' : 'NONE: ' + seen.groundTruth.reason,
    stream: violations.length ? violations.length + ' violation(s)' : 'clean',
  });
}

// The summary keeps what this script found, so the check's verdict can count it.
writeFileSync(summaryArg, JSON.stringify(summary, null, 1) + '\n');

const header = ['job', 'shape', 'source', 'outcome', 'criteria', 'ground truth', 'stream'];
const widths = header.map((name, index) => Math.max(name.length, ...table.map((row) => String(Object.values(row)[index]).length)));
const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ');
console.log(line(header));
console.log(widths.map((width) => '-'.repeat(width)).join('  '));
for (const row of table) console.log(line(Object.values(row).map(String)));

const checkedTruth = Object.values(summary).filter((seen) => seen.groundTruth?.checked).length;
const withoutTruth = Object.entries(summary).filter(([, seen]) => !seen.groundTruth?.checked).map(([jobId]) => jobId);
const choices = Object.values(summary).filter((seen) => seen.choiceAnswered === true).length;
console.log('Ground truth: ' + checkedTruth + ' of ' + table.length + ' jobs checked' + (withoutTruth.length ? '; no ground-truth check for ' + withoutTruth.join(', ') : '') + '.');
console.log('Choice card: answered on ' + choices + ' of ' + table.length + ' jobs.');

if (failures.length) {
  console.error('FAILURES');
  for (const failure of failures) console.error('  ' + failure.job + ': ' + failure.what);
  process.exitCode = 1;
} else {
  console.log('All ' + table.length + ' jobs ended done as their own job, clean and decision-led, held to their ground truth, with every met criterion shown.');
}
