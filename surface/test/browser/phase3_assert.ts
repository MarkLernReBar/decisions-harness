// The stream half of the Phase 3 browser acceptance (test/browser/phase3_check.py captures
// the streams and the browser evidence; this script checks them with the Phase 3 harness,
// and holds every figure, difference, case and gap the canvas showed against the values the
// stream carries (ADR 0012).
// Run: node surface/test/browser/phase3_assert.ts <streams-dir> <summary.json>
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkStream, classifyRun} from '../../src/contracts/boundary.ts';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {checkJob, PHASE3_JOBS, type Failure, type HarnessContext, type RunResult} from '../acceptance/harness.ts';
import {sameNumber} from '../../src/contracts/construction.ts';
import {evidenceProblems, jobOfRun, PHASE_RUN_KEYS, recordedProblems, runKeyProblems, type RunEvidence} from './evidence.ts';

const [streamsDirArg, summaryArg] = process.argv.slice(2);
if (!streamsDirArg || !summaryArg) throw new Error('usage: phase3_assert.ts <streams-dir> <summary.json>');

interface SummaryEntry extends RunEvidence {
  criteriaShown: number;
  figures: Record<string, {value: string; asOf: string}>;
  recons: Array<{id: string; gap: string; differences: Array<{amount: string; kind: string; owner: string}>}>;
  series: Record<string, Array<{period: string; baseline: string; scenario: string}>>;
  gaps: Record<string, Array<{period: string; gap: string; moved: string}>>;
  scenarioShown: string | null;
  movedMarks: number;
  edited: boolean;
}
const summary = JSON.parse(readFileSync(summaryArg, 'utf8')) as Record<string, SummaryEntry>;

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const ctx: HarnessContext = {origin: 'http://browser', tenant, library, stageConfigs};

// The canvas shows numbers the way the canvas's own formatter does.
const shown = (value: number): string => new Intl.NumberFormat('en-US', {maximumFractionDigits: 4}).format(value);

const failures: Failure[] = [];
for (const what of runKeyProblems(Object.keys(summary), PHASE_RUN_KEYS.phase3)) failures.push({job: 'summary', what});
const table: Array<{job: string; matched: string; outcome: string; criteria: string; console: number; foreign: number}> = [];

for (const jobId of PHASE3_JOBS) {
  if (!summary[jobId as string]) failures.push({job: jobId, what: 'the browser check produced no summary for this job'});
}
for (const key of Object.keys(summary)) {
  // A rerun of a job (reduced motion, a phone viewport) is its own run with its own stream.
  const jobId = jobOfRun(key);
  const seen = summary[key]!;
  const text = readFileSync(streamsDirArg + '/' + key + '.ndjson', 'utf8');
  const ops = text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  const result: RunResult = {ops, asked: []};
  // Intake decides: a person types the request, and the run the check holds is one the
  // decision model matched to this scenario's own job, clearing τ and δ. A run intake
  // refused or sent to another job fails here, with its reason.
  const before = failures.length;
  checkJob(ctx, jobId, result, failures);
  for (const failure of failures.slice(before)) failure.job = key;

  // The browser's own evidence, the canvas's end state and the motion recorder's verdict.
  for (const what of evidenceProblems(seen)) failures.push({job: key, what});
  for (const what of recordedProblems(ops, seen.recorded)) failures.push({job: key, what});

  // The visible criteria count equals the stream's.
  const ended = ops.at(-1) as {op?: string; outcome?: string; criteria?: Array<{met: boolean}>} | undefined;
  const metInStream = ended && ended.op === 'job.ended'
    ? (ended.criteria ?? []).filter((criterion) => criterion.met).length
    : 0;
  if (metInStream !== seen.criteriaShown) {
    failures.push({job: key, what: 'the canvas shows ' + seen.criteriaShown + ' met criteria, the stream says ' + metInStream});
  }

  // Every figure the stream settled last is the figure the canvas shows.
  const figureOps = new Map<string, {key: string; value: number; asOf?: string}>();
  for (const op of ops) {
    if (op.op === 'figure.settled') figureOps.set(op.key, op);
  }
  for (const [key, op] of figureOps) {
    const shownFigure = seen.figures[key];
    if (!shownFigure) {
      failures.push({job: key, what: 'the stream settles figure ' + key + ' at ' + op.value + ', but the canvas shows no such figure'});
      continue;
    }
    if (shownFigure.value !== shown(op.value)) {
      failures.push({job: key, what: 'figure ' + key + ' shows ' + shownFigure.value + ', the stream settles ' + shown(op.value)});
    }
    const wantAsOf = op.asOf === undefined ? '' : 'as of ' + op.asOf;
    if (shownFigure.asOf !== wantAsOf) {
      failures.push({job: key, what: 'figure ' + key + ' shows “' + shownFigure.asOf + '”, the stream reads it as of “' + wantAsOf + '”'});
    }
  }
  for (const key of Object.keys(seen.figures)) {
    if (!figureOps.has(key)) failures.push({job: key, what: 'the canvas shows figure ' + key + ', which the stream never settled'});
  }

  // Every reconciliation: the gap and every difference, with its amount, kind and owner.
  const reconOps = new Map<string, {reconciliationId: string; left: {value: number}; right: {value: number}; differences: Array<{amount: number; kind?: string; owner: string}>}>();
  for (const op of ops) {
    if (op.op === 'reconciliation.settled') reconOps.set(op.reconciliationId, op);
  }
  if (seen.recons.length !== reconOps.size) {
    failures.push({job: key, what: 'the canvas shows ' + seen.recons.length + ' reconciliations, the stream settled ' + reconOps.size});
  }
  for (const shownRecon of seen.recons) {
    const op = reconOps.get(shownRecon.id);
    if (!op) {
      failures.push({job: key, what: 'the canvas shows reconciliation ' + shownRecon.id + ', which the stream never settled'});
      continue;
    }
    const gap = op.left.value - op.right.value;
    if (!sameNumber(Number(shownRecon.gap), gap)) {
      failures.push({job: key, what: 'reconciliation ' + shownRecon.id + ' shows gap ' + shownRecon.gap + ', the stream reconciles ' + gap});
    }
    if (shownRecon.differences.length !== op.differences.length) {
      failures.push({job: key, what: 'reconciliation ' + shownRecon.id + ' shows ' + shownRecon.differences.length + ' differences, the stream lists ' + op.differences.length});
    }
    op.differences.forEach((difference, at) => {
      const shownDifference = shownRecon.differences[at];
      if (!shownDifference) return;
      if (!sameNumber(Number(shownDifference.amount), difference.amount)) {
        failures.push({job: key, what: 'difference ' + at + ' of ' + shownRecon.id + ' shows ' + shownDifference.amount + ', the stream holds ' + difference.amount});
      }
      const kind = difference.kind ?? 'unclassified';
      if (shownDifference.kind !== kind) {
        failures.push({job: key, what: 'difference ' + at + ' of ' + shownRecon.id + ' shows kind ' + shownDifference.kind + ', the stream says ' + kind});
      }
      if (shownDifference.owner !== difference.owner) {
        failures.push({job: key, what: 'difference ' + at + ' of ' + shownRecon.id + ' shows owner “' + shownDifference.owner + '”, the stream says “' + difference.owner + '”'});
      }
    });
  }

  // Every scenario: the two cases by period, and the gap, at the values the stream last held.
  const scenarioOps = ops.filter((op) => op.op === 'scenario.set');
  const recalcByScenario = new Map<string, Array<{stepId: string; baseline: number; scenario: number}>>();
  for (const op of ops) {
    if (op.op === 'scenario.recalculated') recalcByScenario.set(op.scenarioId, op.steps);
  }
  const stepValues = (scenarioId: string, stepId: string): {baseline: number; scenario: number} | null => {
    const recalculated = recalcByScenario.get(scenarioId);
    if (recalculated) {
      const step = recalculated.find((entry) => entry.stepId === stepId);
      if (step) return {baseline: step.baseline, scenario: step.scenario};
    }
    for (const op of scenarioOps) {
      if (op.scenarioId !== scenarioId) continue;
      const step = op.steps.find((entry: {stepId: string}) => entry.stepId === stepId);
      if (step) return {baseline: step.baseline, scenario: step.scenario};
    }
    return null;
  };
  for (const setOp of scenarioOps) {
    const scenarioId = setOp.scenarioId;
    for (const series of setOp.series as Array<{seriesId: string; points: Array<{period: string; stepId: string}>}>) {
      const shownSeries = seen.series[series.seriesId];
      if (!shownSeries) {
        failures.push({job: key, what: 'scenario ' + scenarioId + ' lays out series ' + series.seriesId + ', but the canvas shows no such table'});
        continue;
      }
      if (shownSeries.length !== series.points.length) {
        failures.push({job: key, what: 'series ' + series.seriesId + ' shows ' + shownSeries.length + ' periods, the stream lays out ' + series.points.length});
      }
      series.points.forEach((point, at) => {
        const row = shownSeries[at];
        if (!row) return;
        if (row.period !== point.period) {
          failures.push({job: key, what: 'series ' + series.seriesId + ' shows period ' + row.period + ' where the stream lays out ' + point.period});
          return;
        }
        const values = stepValues(scenarioId, point.stepId);
        if (!values) {
          failures.push({job: key, what: 'series ' + series.seriesId + ' shows step ' + point.stepId + ', which the stream has no values for'});
          return;
        }
        if (row.baseline !== shown(values.baseline) || row.scenario !== shown(values.scenario)) {
          failures.push({job: key, what: 'series ' + series.seriesId + ' at ' + point.period + ' shows ' + row.baseline + ' / ' + row.scenario + ', the stream holds ' + shown(values.baseline) + ' / ' + shown(values.scenario)});
        }
      });
    }
    // The gap, at every period the series lays out.
    for (const series of setOp.series as Array<{seriesId: string; points: Array<{period: string; stepId: string}>}>) {
      const shownGaps = seen.gaps[series.seriesId];
      if (!shownGaps) {
        failures.push({job: key, what: 'scenario ' + scenarioId + ' lays out series ' + series.seriesId + ', but the canvas shows no gap table for it'});
        continue;
      }
      series.points.forEach((point, at) => {
        const row = shownGaps[at];
        const values = stepValues(scenarioId, point.stepId);
        if (!row || !values) return;
        if (!sameNumber(Number(row.gap), values.scenario - values.baseline)) {
          failures.push({job: key, what: 'gap of ' + series.seriesId + ' at ' + point.period + ' shows ' + row.gap + ', the stream holds ' + (values.scenario - values.baseline)});
        }
      });
    }
  }
  // No gap table names a series the stream never laid out.
  const laidOut = new Set(scenarioOps.flatMap((op) => (op.series as Array<{seriesId: string}>).map((series) => series.seriesId)));
  for (const seriesId of Object.keys(seen.gaps)) {
    if (!laidOut.has(seriesId)) failures.push({job: key, what: 'the canvas shows a gap table for ' + seriesId + ', which the stream never laid out'});
  }

  // A plan job's edit: the operator's change went through the canvas, and the
  // recalculated values are shown.
  const truth = tenant.scenarios.find((scenario) => scenario.jobId === jobId)?.groundTruth;
  const plan = truth && (truth as {shape: string; change?: {stepId: string; scenario?: number; baseline?: number}}).shape === 'plan'
    ? truth as {shape: string; change?: {stepId: string; scenario?: number; baseline?: number}}
    : truth && (truth as {shape: string; plan?: {change?: {stepId: string; scenario?: number; baseline?: number}}}).shape === 'measure-plan'
      ? (truth as {plan?: {change?: {stepId: string; scenario?: number; baseline?: number}}}).plan ?? null
      : null;
  if (plan?.change) {
    const change = plan.change;
    if (!seen.edited) failures.push({job: key, what: 'the operator script names a change, but the canvas never sent one'});
    const operatorChange = ops.find((op) => op.op === 'scenario.changed' && op.by?.kind === 'operator') as
      {stepId: string; scenario?: number; baseline?: number} | undefined;
    if (!operatorChange) {
      failures.push({job: key, what: 'the operator never changed an input in the stream'});
    } else {
      if (operatorChange.stepId !== change.stepId) {
        failures.push({job: key, what: 'the operator changed ' + operatorChange.stepId + ', the truth names ' + change.stepId});
      }
      for (const field of ['baseline', 'scenario'] as const) {
        if (change[field] !== undefined && !sameNumber(operatorChange[field] as number, change[field] as number)) {
          failures.push({job: key, what: 'the operator changed ' + field + ' to ' + operatorChange[field] + ', the truth says ' + change[field]});
        }
      }
    }
    const recalculated = recalcByScenario.get(String((ops.find((op) => op.op === 'scenario.changed') as {scenarioId?: string})?.scenarioId));
    if (!recalculated) failures.push({job: key, what: 'the change was never recalculated'});
    const caseField = change.scenario !== undefined ? 'scenario' : 'baseline';
    const wantShown = change[caseField] === undefined ? null : shown(change[caseField] as number);
    if (wantShown !== null && seen.scenarioShown !== wantShown) {
      failures.push({job: key, what: 'the changed input shows ' + seen.scenarioShown + ', the stream recalculated it to ' + wantShown});
    }
    // Something moved on the canvas: the periods the change moved are marked.
    const movedInStream = new Set<string>();
    const setOp = scenarioOps[0] as {steps: Array<{stepId: string; baseline: number; scenario: number}>} | undefined;
    if (recalculated && setOp) {
      for (const step of recalculated) {
        const was = setOp.steps.find((entry) => entry.stepId === step.stepId);
        if (was && (was.baseline !== step.baseline || was.scenario !== step.scenario)) movedInStream.add(step.stepId);
      }
    }
    if (movedInStream.size === 0) failures.push({job: key, what: 'the recalculation moved nothing'});
    if (seen.movedMarks === 0 && movedInStream.size > 0) {
      failures.push({job: key, what: 'the stream moved ' + movedInStream.size + ' steps, but the canvas marks no period as moved'});
    }
  }

  // The run is decision-led and passes the boundary check, as the acceptance table requires.
  const run = classifyRun(ops, {library, stageConfigs});
  if (run.run !== 'decision-led') failures.push({job: key, what: 'classifyRun is ' + run.run});
  const violations = checkStream(ops, {library, stageConfigs});
  if (violations.length) failures.push({job: key, what: 'checkStream: ' + violations.slice(0, 3).map((v) => v.rule).join(',')});

  const frameOp = ops.find((op) => op.op === 'job.framed') as {frame?: {libraryJob?: string}} | undefined;
  table.push({
    job: key,
    matched: frameOp?.frame?.libraryJob ?? '—',
    outcome: ended && ended.op === 'job.ended' ? String(ended.outcome) : 'no end',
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
  console.log('All jobs: ended done with every criterion met, clean, decision-led, and the canvas showed every figure, difference, case and gap the stream holds.');
}
