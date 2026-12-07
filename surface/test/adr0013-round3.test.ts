// Round 3 of the Phase 4 contract (ADR 0013): what the confirmation of round 2 found, each as a
// stream or a reading the contract got wrong (review/p4a-r2-confirm.md, N2, N3, N8 and the month
// end), and the one reading of a teaching check the boundary and the canvas's store now share.
// Every test marked "failed before round 3" failed on the contract round 3 changed.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream, numberTokens} from '../src/contracts/boundary.ts';
import type {Condition} from '../src/contracts/predicate.ts';
import {seriesIssue} from '../src/contracts/predicate.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {CoreOp, Receipt} from '../src/contracts/stream.ts';
import {apply, initialJobState, teachingViews} from '../src/stream/store.ts';
import {n13Cases, n13Ids, n13Stream} from './fixtures/define-monitor-communicate-stream.ts';
import {library, producers} from './fixtures/sample-stream.ts';

const {code, operator} = producers;
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const found = (ops: readonly unknown[]) => checkStream(ops, {library, stageConfigs}).map((violation) => violation.rule + '@' + violation.index + ': ' + violation.message);
type OpNamed<N extends CoreOp['op']> = Extract<CoreOp, {op: N}>;
const where = <N extends CoreOp['op']>(ops: readonly CoreOp[], name: N, predicate: (op: OpNamed<N>) => boolean = () => true): number => {
  const index = ops.findIndex((op) => op.op === name && predicate(op as OpNamed<N>));
  assert.ok(index >= 0, 'the stream has the operation this test changes');
  return index;
};
const edit = <N extends CoreOp['op']>(ops: CoreOp[], name: N, change: (op: OpNamed<N>) => CoreOp, predicate?: (op: OpNamed<N>) => boolean): CoreOp[] => {
  const index = where(ops, name, predicate);
  ops[index] = change(ops[index] as OpNamed<N>);
  return ops;
};
const insertAfter = <N extends CoreOp['op']>(ops: CoreOp[], name: N, added: CoreOp[], predicate?: (op: OpNamed<N>) => boolean): CoreOp[] => {
  ops.splice(where(ops, name, predicate) + 1, 0, ...added);
  return ops;
};
const contradicted = (ops: readonly CoreOp[], criterionId: string, reason: string) =>
  'contradicted-by-stream@' + (ops.length - 1) + ': Criterion ' + criterionId + ' was checked met, but ' + reason + '.';
const crm = (recordId: string): Receipt => ({sourceId: 'crm', recordId});
const fold = (ops: readonly CoreOp[]) => ops.reduce(apply, initialJobState);

// N13 with a first teaching check the colleague fails, `between`, then a second check on another
// unseen case that the colleague passes (as the round-2 tests build it).
const failedThenPassed = (between: CoreOp[]): CoreOp[] => {
  const ops = n13Stream();
  edit(ops, 'fields.recorded', (op) => ({...op, values: [{field: 'class', value: 'renewal', receipts: []}]}), (op) => op.requestId === n13Ids.request);
  edit(ops, 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId: 'renewal', requestId: n13Ids.request}}))}));
  const oak = {caseId: 'oak', label: 'Oak Ridge Foods adds 12 seats', facts: {accountLevel: 'parent', ownContract: true, parentContract: false, seatsAdded: 12, transferredMidMonth: false}, receipts: [crm('opp-n13-oak')]};
  return insertAfter(ops, 'teaching.checked', [
    ...between,
    {op: 'input.requested', requestId: 'ask-classify-2', stageId: n13Ids.stages.teach, criterionId: n13Ids.criteria.teaching, kind: 'classify', prompt: 'Using the worked cases, which booking type is this deal?', definitionId: n13Ids.definition, case: oak, by: code},
    {op: 'fields.recorded', stageId: n13Ids.stages.teach, subject: 'oak', values: [{field: 'class', value: 'expansion', receipts: []}], requestId: 'ask-classify-2', by: operator},
    {op: 'teaching.checked', regionId: n13Ids.regions.teaching, definitionId: n13Ids.definition, cases: [{...oak, classId: 'expansion', answer: {classId: 'expansion', requestId: 'ask-classify-2'}}], by: code},
  ]);
};
const failed = 'a teaching check of definition booking-type found that the colleague classified case birch as renewal, and the definition gives expansion, and neither the definition nor its examples were revised before the next';

// The definition set again in another region, changed by `change`, with the same examples
// classified again under it.
const setAgain = (change: (op: OpNamed<'definition.set'>) => OpNamed<'definition.set'>): CoreOp[] => {
  const definition = n13Stream().find((op): op is OpNamed<'definition.set'> => op.op === 'definition.set')!;
  return [
    {op: 'region.opened', stageId: n13Ids.stages.teach, region: {regionId: 'definition-again', kind: 'definition', title: 'Booking type, set again'}, by: code},
    {...change(definition), regionId: 'definition-again'},
    {op: 'region.opened', stageId: n13Ids.stages.teach, region: {regionId: 'more-cases', kind: 'cases', title: 'The worked cases again'}, by: code},
    {op: 'cases.classified', regionId: 'more-cases', definitionId: n13Ids.definition, cases: n13Cases(), by: code},
  ];
};

// Every list a definition holds as a set, in reverse: its fields, classes and covered situations,
// the parts of each all and any, and the values of each in and not-in.
const reversedCondition = (condition: Condition): Condition => {
  if ('all' in condition) return {all: [...condition.all].reverse().map(reversedCondition)};
  if ('any' in condition) return {any: [...condition.any].reverse().map(reversedCondition)};
  if ('not' in condition) return {not: reversedCondition(condition.not)};
  if ('values' in condition) return {...condition, values: [...condition.values].reverse()};
  return condition;
};
const reordered = (op: OpNamed<'definition.set'>): OpNamed<'definition.set'> => ({
  ...op,
  fields: [...op.fields].reverse(),
  classes: [...op.classes].reverse().map((rule) => (rule.when ? {...rule, when: reversedCondition(rule.when)} : rule)),
  covers: [...(op.covers ?? [])].reverse().map((situation) => ({...situation, when: reversedCondition(situation.when)})),
});

describe('N2: the same definition, listed in another order, revises nothing', () => {
  test('the reordering touches every list the definition holds (the test changes what it claims to)', () => {
    const definition = n13Stream().find((op): op is OpNamed<'definition.set'> => op.op === 'definition.set')!;
    const again = reordered(definition);
    assert.notDeepEqual(again.fields, definition.fields);
    assert.notDeepEqual(again.classes, definition.classes);
    assert.notDeepEqual(again.covers, definition.covers);
    assert.ok(JSON.stringify(definition.classes).includes('"all"') || JSON.stringify(definition.covers).includes('"all"'), 'a condition joins parts, so their order is reversed too');
  });

  test('a failed teaching check stands through a reordered re-set (failed before round 3)', () => {
    const ops = failedThenPassed(setAgain(reordered));
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.teaching, failed)]);
  });

  test('a changed class label is a revision, so the next check counts', () => {
    const relabelled = (op: OpNamed<'definition.set'>): OpNamed<'definition.set'> => ({
      ...op, classes: op.classes.map((rule) => (rule.classId === 'renewal' ? {...rule, label: rule.label + ' (no seats added)'} : rule)),
    });
    assert.deepEqual(found(failedThenPassed(setAgain(relabelled))), []);
  });

  test('the store reads the reordered re-set as the boundary does: the failed check still stands (failed before round 3)', () => {
    const state = fold(failedThenPassed(setAgain(reordered)));
    assert.equal(state.error, null);
    const [first, second] = teachingViews(state);
    assert.equal(first?.finding, 'the colleague classified case birch as renewal, and the definition gives expansion');
    assert.equal(first?.stands, true);
    assert.equal(second?.finding, null);
  });

  test('the store clears the failure where the boundary does: a changed label', () => {
    const state = fold(failedThenPassed(setAgain((op) => ({...op, subject: op.subject, classes: op.classes.map((rule) => (rule.classId === 'renewal' ? {...rule, label: rule.label + ' (no seats added)'} : rule))}))));
    assert.equal(state.error, null);
    assert.equal(teachingViews(state)[0]?.stands, false);
  });
});

describe('N3: a lowercase "b" after a currency sign is a billion', () => {
  test('"$1.5b" states 1500000000 (failed before round 3)', () => {
    assert.deepEqual(numberTokens('$1.5b'), ['1500000000']);
    assert.deepEqual(numberTokens('$1.5b versus $1.5bn'), ['1500000000', '1500000000']);
  });

  test('without a currency sign a lowercase "b" scales nothing, as a lowercase "m" does not', () => {
    assert.deepEqual(numberTokens('item 5b and 30m'), ['5', '30']);
    assert.deepEqual(numberTokens('3bn, 2B and 1 billion'), ['3000000000', '2000000000', '1000000000']);
  });

  test('a draft cannot state a billion where its fact states a million', () => {
    assert.notDeepEqual(numberTokens('$1.5b'), numberTokens('$1.5 million'));
  });
});

describe('the month end: a monthly series keeps to its day, or to the month\'s last day', () => {
  const monthly = (count: number) => ({kind: 'times' as const, every: {count, unit: 'month' as const}});

  test('a series that starts on a month\'s last day steps to each month\'s last day (failed before round 3)', () => {
    assert.equal(seriesIssue(monthly(1), ['2026-01-31T09:00-05:00', '2026-02-28T09:00-05:00', '2026-03-31T09:00-04:00', '2026-04-30T09:00-04:00']), null);
    assert.equal(seriesIssue(monthly(1), ['2026-02-28T09:00Z', '2026-03-31T09:00Z']), null);
    assert.equal(seriesIssue(monthly(1), ['2028-01-31T09:00Z', '2028-02-29T09:00Z', '2028-03-31T09:00Z']), null);
    assert.equal(seriesIssue(monthly(3), ['2026-01-31T09:00Z', '2026-04-30T09:00Z', '2026-07-31T09:00Z']), null);
  });

  test('a series that starts on a day some months lack keeps to that day, or the last day where a month lacks it (failed before round 3)', () => {
    assert.equal(seriesIssue(monthly(1), ['2026-01-30T09:00Z', '2026-02-28T09:00Z', '2026-03-30T09:00Z']), null);
  });

  test('a series on a day every month has keeps to it', () => {
    assert.equal(seriesIssue(monthly(1), ['2026-01-28T09:00Z', '2026-02-28T09:00Z', '2026-03-28T09:00Z']), null);
  });

  test('a month left out, or a month-end series that drifts off the month end, is still refused', () => {
    assert.match(seriesIssue(monthly(1), ['2026-01-31T09:00Z', '2026-03-31T09:00Z']) ?? '', /is not 1 month after the one before it, so the replay leaves observations out/);
    assert.match(seriesIssue(monthly(1), ['2026-01-31T09:00Z', '2026-02-28T09:00Z', '2026-03-28T09:00Z']) ?? '', /observation 2 \(2026-03-28T09:00Z\) is not 1 month after the one before it/);
    assert.match(seriesIssue(monthly(1), ['2026-01-30T09:00Z', '2026-02-28T09:00Z', '2026-03-28T09:00Z']) ?? '', /observation 2 \(2026-03-28T09:00Z\) is not 1 month after the one before it/);
  });
});

describe('N8: a classify request\'s case is read as cases are', () => {
  test('a teaching check binds to the request that asked about the case, its words written either way (failed before round 3)', () => {
    const ops = n13Stream();
    edit(ops, 'input.requested', (op) => (op.kind === 'classify' && op.case ? {...op, case: {...op.case, facts: {...op.case.facts, accountLevel: ' PLANT '}}} : op), (op) => op.requestId === n13Ids.request);
    assert.deepEqual(found(ops), []);
  });

  test('a request about a case with other facts still does not bind', () => {
    const ops = n13Stream();
    edit(ops, 'input.requested', (op) => (op.kind === 'classify' && op.case ? {...op, case: {...op.case, facts: {...op.case.facts, seatsAdded: 6}}} : op), (op) => op.requestId === n13Ids.request);
    assert.match(found(ops).join('\n'), /names request ask-classify, which did not ask a person to classify this case/);
  });
});
