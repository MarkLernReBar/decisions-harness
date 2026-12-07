// Round 3b of the Phase 4 contract (ADR 0013): what the confirmation of round 3 found
// (review/p4a-r3-confirm.md, D1, D2 and the Lows), and the branch a fields-recorded criterion
// names (the Phase 4 runtime review, F6: N09.c2 was met by "Neither"). Every test marked "failed
// before round 3b" failed on the contract round 3b changed.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream, numberTokens} from '../src/contracts/boundary.ts';
import {seriesIssue} from '../src/contracts/predicate.ts';
import {StageConfigs, type StageConfigs as StageConfigsType} from '../src/contracts/stage-config.ts';
import type {CoreOp, Receipt} from '../src/contracts/stream.ts';
import {apply, initialJobState, teachingViews} from '../src/stream/store.ts';
import {n09Ids, n09Stream, n13Ids, n13Stream} from './fixtures/define-monitor-communicate-stream.ts';
import {library, producers} from './fixtures/sample-stream.ts';

const {code, operator} = producers;
const configsJson = (): unknown => JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8'));
const stageConfigs = StageConfigs.parse(configsJson());
const found = (ops: readonly unknown[], configs: StageConfigsType = stageConfigs) =>
  checkStream(ops, {library, stageConfigs: configs}).map((violation) => violation.rule + '@' + violation.index + ': ' + violation.message);
type OpNamed<N extends CoreOp['op']> = Extract<CoreOp, {op: N}>;
const where = <N extends CoreOp['op']>(ops: readonly CoreOp[], name: N, predicate: (op: OpNamed<N>) => boolean = () => true): number => {
  const index = ops.findIndex((op) => op.op === name && predicate(op as OpNamed<N>));
  assert.ok(index >= 0, 'the stream has the operation this test changes');
  return index;
};
const lastWhere = <N extends CoreOp['op']>(ops: readonly CoreOp[], name: N): number => {
  const index = ops.findLastIndex((op) => op.op === name);
  assert.ok(index >= 0, 'the stream has the operation this test changes');
  return index;
};
const edit = <N extends CoreOp['op']>(ops: CoreOp[], name: N, change: (op: OpNamed<N>) => CoreOp, predicate?: (op: OpNamed<N>) => boolean): CoreOp[] => {
  const index = where(ops, name, predicate);
  ops[index] = change(ops[index] as OpNamed<N>);
  return ops;
};
const contradicted = (ops: readonly CoreOp[], criterionId: string, reason: string) =>
  'contradicted-by-stream@' + (ops.length - 1) + ': Criterion ' + criterionId + ' was checked met, but ' + reason + '.';
const crm = (recordId: string): Receipt => ({sourceId: 'crm', recordId});
const fold = (ops: readonly CoreOp[]) => ops.reduce(apply, initialJobState);

// ---------------------------------------------------------------------------------------- D1

describe('D1: the store holds a teaching check to the request its answer names, as the boundary does', () => {
  const refused = (ops: readonly CoreOp[], problem: RegExp) => {
    assert.match(found(ops).join('\n'), problem);
    const state = fold(ops);
    assert.notEqual(state.error, null, 'the store refuses the teaching check');
    assert.match(state.error!.message, problem);
  };

  test('an answer to a request that asked about other facts (failed before round 3b)', () => {
    const ops = n13Stream();
    edit(ops, 'input.requested', (op) => (op.kind === 'classify' && op.case ? {...op, case: {...op.case, facts: {...op.case.facts, seatsAdded: 6}}} : op), (op) => op.requestId === n13Ids.request);
    refused(ops, /case birch's answer names request ask-classify, which did not ask a person to classify this case/);
  });

  test('an answer other than the one the person gave (failed before round 3b)', () => {
    const ops = n13Stream();
    edit(ops, 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId: 'renewal', requestId: n13Ids.request}}))}));
    refused(ops, /the person answered request ask-classify with expansion, not renewal/);
  });

  test('one answer used by two checks (failed before round 3b)', () => {
    const ops = n13Stream();
    const check = ops[where(ops, 'teaching.checked')]!;
    ops.splice(where(ops, 'teaching.checked') + 1, 0, check);
    refused(ops, /the answer to request ask-classify was already used by an earlier teaching check; one answer shows one check/);
  });

  test('the check that binds to its request reads clean in both', () => {
    const ops = n13Stream();
    assert.deepEqual(found(ops), []);
    assert.equal(fold(ops).error, null);
  });
});

// ---------------------------------------------------------------------------------------- D2

// N13 with a first teaching check the colleague fails and a second, on another unseen case, the
// colleague passes; `between` comes between the checks and `after` after the second.
const failedThenPassed = (between: CoreOp[], after: CoreOp[]): CoreOp[] => {
  const ops = n13Stream();
  edit(ops, 'fields.recorded', (op) => ({...op, values: [{field: 'class', value: 'renewal', receipts: []}]}), (op) => op.requestId === n13Ids.request);
  edit(ops, 'teaching.checked', (op) => ({...op, cases: op.cases.map((entry) => ({...entry, answer: {classId: 'renewal', requestId: n13Ids.request}}))}));
  const oak = {caseId: 'oak', label: 'Oak Ridge Foods adds 12 seats', facts: {accountLevel: 'parent', ownContract: true, parentContract: false, seatsAdded: 12, transferredMidMonth: false}, receipts: [crm('opp-n13-oak')]};
  ops.splice(where(ops, 'teaching.checked') + 1, 0,
    ...between,
    {op: 'input.requested', requestId: 'ask-classify-2', stageId: n13Ids.stages.teach, criterionId: n13Ids.criteria.teaching, kind: 'classify', prompt: 'Using the worked cases, which booking type is this deal?', definitionId: n13Ids.definition, case: oak, by: code},
    {op: 'fields.recorded', stageId: n13Ids.stages.teach, subject: 'oak', values: [{field: 'class', value: 'expansion', receipts: []}], requestId: 'ask-classify-2', by: operator},
    {op: 'teaching.checked', regionId: n13Ids.regions.teaching, definitionId: n13Ids.definition, cases: [{...oak, classId: 'expansion', answer: {classId: 'expansion', requestId: 'ask-classify-2'}}], by: code},
    ...after,
  );
  return ops;
};
// One new worked case, so the examples are revised: a plant with no contract of its own whose
// parent has one, 4 seats, is an expansion as the definition gives it.
const revision = (): CoreOp[] => [
  {op: 'region.opened', stageId: n13Ids.stages.teach, region: {regionId: 'more-cases', kind: 'cases', title: 'One more worked case'}, by: code},
  {op: 'cases.classified', regionId: 'more-cases', definitionId: n13Ids.definition, cases: [
    {caseId: 'pine', label: 'Pine Valley Plant Fresno\'s first contract, 4 seats', facts: {accountLevel: 'plant', ownContract: false, parentContract: true, seatsAdded: 4, transferredMidMonth: false}, receipts: [crm('opp-n13-pine')], classId: 'expansion'},
  ], by: code},
];
const failure = 'the colleague classified case birch as renewal, and the definition gives expansion';

describe('D2: a revision after the last teaching check makes the checks before it stale', () => {
  test('the boundary says the examples were revised after the last check (failed before round 3b)', () => {
    const ops = failedThenPassed([], revision());
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.teaching, 'definition booking-type or its examples were revised after its last teaching check, so no check reads them as they stand')]);
  });

  test('the store reads both checks as stale, and neither failure as standing (failed before round 3b)', () => {
    const state = fold(failedThenPassed([], revision()));
    assert.equal(state.error, null);
    const [first, second] = teachingViews(state);
    assert.equal(first?.finding, failure);
    assert.equal(first?.stale, true);
    assert.equal(first?.stands, false);
    assert.equal(second?.stale, true);
  });

  test('revised between the checks: the second check counts, and only the first is stale', () => {
    const ops = failedThenPassed(revision(), []);
    assert.deepEqual(found(ops), []);
    const [first, second] = teachingViews(fold(ops));
    assert.equal(first?.stale, true);
    assert.equal(first?.stands, false);
    assert.equal(second?.stale, false);
  });

  test('not revised at all: the failure stands, and nothing is stale', () => {
    const ops = failedThenPassed([], []);
    assert.deepEqual(found(ops), [contradicted(ops, n13Ids.criteria.teaching, 'a teaching check of definition booking-type found that ' + failure + ', and neither the definition nor its examples were revised before the next')]);
    const [first, second] = teachingViews(fold(ops));
    assert.equal(first?.stands, true);
    assert.equal(first?.stale, false);
    assert.equal(second?.stale, false);
  });
});

// --------------------------------------------------------------------------- F6: the branch

// N09's stage configuration with c2's branch declared: the field that records which branch held,
// and the branches as the field names them.
type ConfigsJson = Record<string, Record<string, {fields?: Array<Record<string, unknown>>}>>;
const n09Branch = (names: string[] = ['revised examples', 'escalation']): StageConfigsType => {
  const json = configsJson() as ConfigsJson;
  const rule = json.N09!.s2!.fields!.find((entry) => entry.criterion === 'c2')!;
  rule.branch = {field: 'revised examples or escalation', names};
  return StageConfigs.parse(json);
};
const branchValue = (value: string) => (ops: CoreOp[]): CoreOp[] =>
  edit(ops, 'fields.recorded', (op) => ({...op, values: op.values.map((entry) => (entry.field === 'revised examples or escalation' ? {...entry, value} : entry))}), (op) => op.subject === 'the ruling');

describe('F6: a branch field records the branch that held', () => {
  test('N09 records revised examples, after the repeated confusion, and its stream reads clean under the declared branch', () => {
    const ops = n09Stream();
    assert.deepEqual(found(ops, n09Branch()), []);
  });

  test('a value that names neither branch does not record which held (failed before round 3b)', () => {
    const ops = branchValue('Neither: both later questions got the ruling\'s answer, so the examples stand.')(n09Stream());
    assert.deepEqual(found(ops, n09Branch()), [contradicted(ops, n09Ids.criteria.branch, 'the value recorded for revised examples or escalation on the ruling names neither revised examples nor escalation')]);
  });

  test('either branch, written in any case, records it', () => {
    assert.deepEqual(found(branchValue('Escalation: the controller decides unpaid October deals.')(n09Stream()), n09Branch()), []);
    assert.deepEqual(found(branchValue('REVISED EXAMPLES: Crane is now an example.')(n09Stream()), n09Branch()), []);
  });

  test('a branch\'s names are its field\'s own words, and the field is one the rule fills', () => {
    assert.throws(() => n09Branch(['revised examples', 'an escalation']), /The branches of revised examples or escalation are its own words/);
    const json = configsJson() as ConfigsJson;
    json.N09!.s2!.fields!.find((entry) => entry.criterion === 'c2')!.branch = {field: 'fresh records or a named owner', names: ['fresh records', 'a named owner']};
    assert.throws(() => StageConfigs.parse(json), /fills no field fresh records or a named owner/);
  });

  test('N02 and A01 declare the branch their criterion names', () => {
    for (const [job, stage, criterion, field] of [['N02', 's1', 'c1', 'reproducible or difference quantified'], ['A01', 's1', 'c1', 'fresh records or a named owner']] as const) {
      const rule = stageConfigs[job]?.[stage]?.fields?.find((entry) => entry.criterion === criterion);
      assert.deepEqual(rule?.branch, {field, names: field.split(' or ')}, job + '.' + stage);
    }
  });

  test('every configured "Which branch held" criterion declares the branch its own words name', () => {
    // A branch criterion whose fill is configured but declares no branch would be met by any
    // value, "Neither" included. Criteria with no configuration yet are left for their batch.
    const declared: string[] = [];
    for (const job of library) {
      for (const criterion of job.criteria) {
        const words = /^Which branch held is recorded on .+? as (.+?), and its evidence/.exec(criterion.text)?.[1];
        if (words === undefined) continue;
        for (const stage of job.stages.filter((entry) => entry.checks.includes(criterion.id))) {
          const rule = stageConfigs[job.jobId]?.[stage.stageId]?.fields?.find((entry) => entry.criterion === criterion.id);
          if (!rule) continue;
          assert.deepEqual(rule.branch, {field: words, names: words.split(' or ')}, job.jobId + '.' + criterion.id + ' on ' + stage.stageId);
          declared.push(job.jobId + '.' + criterion.id);
        }
      }
    }
    for (const id of ['A01.c1', 'N02.c1', 'N09.c2']) assert.ok(declared.includes(id), id + ' is configured and declares its branch');
  });
});

// ------------------------------------------------------------------------------- the Lows

describe('a multiplier after one space', () => {
  test('"$3 bn" is three billion, as "$3bn" is (failed before round 3b)', () => {
    assert.deepEqual(numberTokens('$3 bn'), ['3000000000']);
    assert.deepEqual(numberTokens('$3 bn versus $3bn'), ['3000000000', '3000000000']);
    assert.deepEqual(numberTokens('$1.5 m and $2 k'), ['1500000', '2000']);
  });

  test('"bn" after a space is a billion anywhere, as the word is', () => {
    assert.deepEqual(numberTokens('3 bn and 3 billion'), ['3000000000', '3000000000']);
  });

  test('without a currency sign a spaced letter is not a multiplier', () => {
    assert.deepEqual(numberTokens('building 2 B, 5 m away, 3 K units'), ['2', '5', '3']);
  });
});

describe('a monthly series names the step it takes', () => {
  const monthly = (count: number) => ({kind: 'times' as const, every: {count, unit: 'month' as const}});

  test('a series from 28 February 2026 is a month-end series, and the refusal says so (failed before round 3b)', () => {
    const issue = seriesIssue(monthly(1), ['2026-02-28T09:00Z', '2026-03-28T09:00Z']) ?? '';
    assert.equal(issue, 'observation 1 (2026-03-28T09:00Z) is not 1 month after the one before it: the series steps to 2026-03-31 there; a series that starts on a month\'s last day keeps to month ends');
  });

  test('a month left out still leaves observations out, and names the step', () => {
    assert.equal(seriesIssue(monthly(1), ['2026-01-15T09:00Z', '2026-03-15T09:00Z']), 'observation 1 (2026-03-15T09:00Z) is not 1 month after the one before it, so the replay leaves observations out: the series steps to 2026-02-15 there');
  });
});
