// P4-C item 11: every value a job records through fields.recorded is read by the canvas, in the
// stage it was recorded in, attached to the criterion it settles, labelled by who gave it.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {apply, initialJobState, recordedViews, type JobState} from '../src/stream/store.ts';
import type {CoreOp} from '../src/contracts/stream.ts';
import {recordedWho} from '../src/canvas/labels.ts';
import {n09Stream} from './fixtures/define-monitor-communicate-stream.ts';
import {recordedProblems, type RecordedEvidence} from './browser/evidence.ts';

const library = (job: string): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/library/' + job + '.ndjson', import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as CoreOp);
const fold = (ops: Iterable<CoreOp>): JobState => {
  let state = initialJobState;
  for (const op of ops) state = apply(state, op);
  return state;
};

test('11: T07 draws the person and next action its code recorded, in the stage and under its criterion', () => {
  const ops = library('T07');
  const state = fold(ops);
  assert.equal(state.error, null);
  const views = recordedViews(state);
  // T07 records one person and next action per consequential row (12a7996), and each is drawn.
  const recorded = ops.filter((op) => op.op === 'fields.recorded').length;
  assert.ok(recorded >= 2, 'T07 records a person and next action per consequential row');
  assert.equal(views.length, recorded);
  for (const view of views) {
    assert.equal(view.stageId, 'T07.s2');
    assert.equal(view.stageTitle, state.stages.find((stage) => stage.stageId === 'T07.s2')!.title);
    assert.equal(view.criterionId, 'T07.c2');
    assert.match(view.criterionText ?? '', /./);
    assert.deepEqual(view.values.map((value) => value.field), ['person', 'next action']);
    assert.ok(view.values.every((value) => value.value.length > 0));
    assert.equal(recordedWho(view.by), 'computed');
  }
  assert.equal(new Set(views.map((view) => view.values[0]!.value)).size, views.length, 'each row names its own person');
  assert.equal(state.flow.filter((entry) => entry.kind === 'recorded').length, recorded, 'each value has its place in the flow');
});

test('11: A10\'s disposition and evidence are drawn, with the receipts they carry', () => {
  const state = fold(library('A10'));
  const [view] = recordedViews(state);
  assert.deepEqual(view!.values.map((value) => value.field), ['disposition', 'evidence']);
  assert.equal(view!.criterionId, 'A10.c2');
});

test('11: every recorded value of a stream is drawn once, and an operator\'s value says it is the operator\'s', () => {
  const ops = n09Stream();
  const state = fold(ops);
  const wanted = ops.filter((op) => op.op === 'fields.recorded' && !(op.values.length === 1 && op.values[0]!.field === 'class'));
  const views = recordedViews(state);
  assert.equal(views.length, wanted.length, 'a classification answers its card; every other recorded value is drawn');
  for (const view of views) assert.ok(view.values.length > 0);
  const operator = fold(library('T07').map((op) => (op.op === 'fields.recorded' ? {...op, by: {kind: 'operator' as const}} : op)));
  assert.equal(operator.error, null);
  assert.equal(recordedWho(recordedViews(operator)[0]!.by), 'you');
});

// ----------------------------------------------------------------------------- the browser checks

// What the canvas puts on the page for a stream, in the shape the browser checks capture it.
const shownOnPage = (ops: CoreOp[]): RecordedEvidence[] =>
  recordedViews(fold(ops)).map((view) => ({
    stage: view.stageId, subject: view.subject, by: view.by.kind, criterion: view.criterionId ?? '',
    values: view.values.map((value) => ({
      field: value.field, value: value.value,
      receipts: value.receipts.map((receipt) => [receipt.sourceId, receipt.recordId ?? '', receipt.field ?? '', receipt.excerpt ?? ''].join('│')),
    })),
  }));

test('11: the check passes a page that shows exactly the values the stream records', () => {
  for (const job of ['T07', 'A10']) {
    const ops = library(job);
    assert.deepEqual(recordedProblems(ops as never, shownOnPage(ops)), [], job);
  }
});

test('11: the check fails a value the stream records and the page does not draw', () => {
  const ops = library('T07');
  const shown = shownOnPage(ops);
  const withoutOne = shown.map((block) => ({...block, values: block.values.slice(1)}));
  const problems = recordedProblems(ops as never, withoutOne);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /does not draw in its stage/);
  assert.match(problems[0]!, /person/);
  assert.match(recordedProblems(ops as never, [])[0]!, /does not draw/);
  assert.match(recordedProblems(ops as never, undefined)[0]!, /no "Recorded" evidence/);
});

test('11: the check fails a value the page draws and the stream does not hold, in the wrong stage, or with the wrong producer or receipts', () => {
  const ops = library('T07');
  const shown = shownOnPage(ops);
  const first = shown[0]!;
  const extra = recordedProblems(ops as never, [...shown, {...first, values: [{field: 'person', value: 'Nobody Real', receipts: []}]}]);
  assert.equal(extra.length, 1);
  assert.match(extra[0]!, /the stream does not record/);
  assert.match(extra[0]!, /Nobody Real/);
  const elsewhere = recordedProblems(ops as never, [{...first, stage: 'T07.s1'}, ...shown.slice(1)]);
  assert.equal(elsewhere.length, 2, 'the value is missing from its stage and extra in another');
  const byOperator = recordedProblems(ops as never, [{...first, by: 'operator'}, ...shown.slice(1)]);
  assert.equal(byOperator.length, 2);
  const noReceipts = recordedProblems(ops as never, [{...first, values: first.values.map((value) => ({...value, receipts: []}))}, ...shown.slice(1)]);
  assert.equal(noReceipts.length, 2);
  const duplicate = recordedProblems(ops as never, [...shown, first]);
  assert.equal(duplicate.length, 1, 'a value drawn twice is an extra');
});

test('11: the Recorded block does not reuse data-stage, which the stage list and the checks select on', () => {
  const block = readFileSync(new URL('../src/canvas/regions/RecordedBlock.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(block, /data-stage=/);
  assert.match(block, /data-recorded-stage=/);
});

// ----------------------------------------------------------------------------- round 2: L2

// A value attaches to a criterion only when exactly one fields-recorded criterion names its
// subject and one of its fields. Two that do leave the value unattached rather than pick the first.
const withSecondCriterion = (ops: CoreOp[]): CoreOp[] =>
  ops.flatMap((op): CoreOp[] => {
    if (op.op === 'job.framed') {
      const first = op.frame.doneWhen.find((criterion) => criterion.id === 'T07.c2')!;
      return [{...op, frame: {...op.frame, doneWhen: [...op.frame.doneWhen, {...first, id: 'T07.c9'}]}}];
    }
    if (op.op === 'criterion.checked' && op.criterionId === 'T07.c2') return [op, {...op, criterionId: 'T07.c9'}];
    if (op.op === 'job.ended') {
      const first = op.criteria.find((criterion) => criterion.criterionId === 'T07.c2')!;
      return [{...op, criteria: [...op.criteria, {...first, criterionId: 'T07.c9'}]}];
    }
    return [op];
  });

test('L2: a value two fields-recorded criteria both match attaches to neither', () => {
  const planted = withSecondCriterion(library('T07'));
  const state = fold(planted);
  assert.equal(state.error, null);
  const [view] = recordedViews(state);
  assert.equal(view!.criterionId, null);
  assert.equal(view!.criterionText, null);
  assert.deepEqual(fold(library('T07')).criteria.map((criterion) => criterion.id).includes('T07.c9'), false);
  assert.equal(recordedViews(fold(library('T07')))[0]!.criterionId, 'T07.c2', 'one match still attaches');
});

test('L2: the browser check reads an ambiguous value the same way: attached to no criterion', () => {
  const planted = withSecondCriterion(library('T07'));
  assert.deepEqual(recordedProblems(planted as never, shownOnPage(planted)), []);
  const wrong = shownOnPage(planted).map((block) => ({...block, criterion: 'T07.c2'}));
  assert.match(recordedProblems(planted as never, wrong)[0] ?? '', /does not draw|does not record/);
});

type LibraryJobs = Array<{jobId: string; criteria: Array<{id: string; check: {kind: string; subject?: string; fields?: string[]}}>}>;
const ambiguousPairs = (jobs: LibraryJobs): string[] => {
  const ambiguous: string[] = [];
  for (const job of jobs) {
    const seen = new Map<string, string>();
    for (const criterion of job.criteria) {
      if (criterion.check.kind !== 'fields-recorded') continue;
      for (const field of criterion.check.fields ?? []) {
        const key = criterion.check.subject + '\u241f' + field;
        const other = seen.get(key);
        if (other) ambiguous.push(job.jobId + ': ' + other + ' and ' + criterion.id + ' both record "' + field + '" of ' + criterion.check.subject);
        else seen.set(key, criterion.id);
      }
    }
  }
  return ambiguous;
};
const libraryJobs = (): LibraryJobs => JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')) as LibraryJobs;

test('L2: no library job has two fields-recorded criteria that name the same subject and field', () => {
  assert.deepEqual(ambiguousPairs(libraryJobs()), []);
});

test('L2: the library test fails on a planted ambiguous pair', () => {
  const jobs = libraryJobs();
  const job = jobs.find((entry) => entry.criteria.some((criterion) => criterion.check.kind === 'fields-recorded'))!;
  const first = job.criteria.find((criterion) => criterion.check.kind === 'fields-recorded')!;
  const planted = jobs.map((entry) => (entry === job ? {...entry, criteria: [...entry.criteria, {...first, id: first.id + '-again'}]} : entry));
  const found = ambiguousPairs(planted);
  assert.ok(found.length >= 1);
  assert.match(found[0]!, new RegExp(job.jobId + ': ' + first.id + ' and ' + first.id + '-again'));
});
