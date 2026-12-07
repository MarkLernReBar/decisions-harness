// Phase 3: measures and scenarios are checked from their constructions (ADR 0012). A figure
// recomputes from its steps, a reconciliation lists every difference between two figures with
// its owner, and a scenario recalculates both cases and the gap after a person changes one input.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream, classifyRun, type RuleId} from '../src/contracts/boundary.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {CaseStep, CoreOp, Step} from '../src/contracts/stream.ts';
import {hireSeries, hireSteps, measureIds, measureStream, planIds, planStream, valuesOf} from './fixtures/measure-plan-stream.ts';
import {library, producers} from './fixtures/sample-stream.ts';

const {code, prose, operator} = producers;
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const check = (ops: readonly unknown[]) => checkStream(ops, {library, stageConfigs});
const found = (ops: readonly unknown[]) => check(ops).map((violation) => violation.rule + '@' + violation.index + ': ' + violation.message);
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
const without = (ops: CoreOp[], ...names: CoreOp['op'][]): CoreOp[] => ops.filter((op) => !names.includes(op.op));
const rulesAt = (ops: readonly unknown[], rule: RuleId): number[] => check(ops).filter((violation) => violation.rule === rule).map((violation) => violation.index);
const atEnd = (ops: readonly CoreOp[]) => ops.length - 1;

describe('a figure recomputes from its construction', () => {
  test('the N05 reconciliation is clean against the library, and decision-led', () => {
    assert.deepEqual(found(measureStream()), []);
    assert.equal(classifyRun(measureStream(), {library, stageConfigs}).run, 'decision-led');
  });

  test('a figure whose sum does not hold is not a valid operation', () => {
    const ops = edit(measureStream(), 'figure.settled', (op) => ({...op, construction: op.construction.map((step: Step) => (step.stepId === 'opp-101' ? {...step, value: 55000} : step))}), (op) => op.key === measureIds.figures.book);
    const at = where(ops, 'figure.settled', (op) => op.key === measureIds.figures.book);
    assert.deepEqual(rulesAt(ops, 'invalid-op'), [at]);
    assert.match(found(ops).join('\n'), /Step book is stated as 110000, but its sum of opp-101, opp-102, opp-103, opp-104 is 115000/);
  });

  test('a figure is the number its construction ends at', () => {
    const ops = edit(measureStream(), 'figure.settled', (op) => ({...op, value: 120000}), (op) => op.key === measureIds.figures.book);
    assert.match(found(ops).join('\n'), /The construction of figure operating-book ends at 110000, not at 120000/);
  });

  test('a figure rests on values read from the records', () => {
    const ops = edit(measureStream(), 'figure.settled', (op) => ({...op, value: 90000, construction: [{stepId: 'stated', label: 'As stated', op: 'constant', inputs: [], value: 90000, receipts: []}]}), (op) => op.key === measureIds.figures.close);
    assert.match(found(ops).join('\n'), /The construction of figure finance-close rests on no input/);
  });

  test('figure-recomputes is not met when no figure was settled', () => {
    const ops = without(measureStream(), 'figure.settled', 'reconciliation.settled');
    assert.deepEqual(found(ops), [
      'contradicted-by-stream@' + atEnd(ops) + ': Criterion N05.c1 was checked met, but no measure stage settled a reconciliation.',
      'contradicted-by-stream@' + atEnd(ops) + ': Criterion N05.figure-recomputes was checked met, but no measure stage settled a figure.',
    ]);
  });

  test('a generative model never settles a figure or a reconciliation', () => {
    const figure = edit(measureStream(), 'figure.settled', (op) => ({...op, by: prose}));
    assert.deepEqual(rulesAt(figure, 'generated-judgment'), [where(figure, 'figure.settled')]);
    const reconciliation = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, by: prose}));
    assert.deepEqual(rulesAt(reconciliation, 'generated-judgment'), [where(reconciliation, 'reconciliation.settled')]);
  });
});

describe('every difference has an amount, a cause or open question, and an owner', () => {
  test('the differences add up to the gap between the figures, or the reconciliation is not valid', () => {
    const ops = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, differences: op.differences.filter((difference) => difference.differenceId !== 'opp-103-timing')}));
    assert.deepEqual(rulesAt(ops, 'invalid-op'), [where(ops, 'reconciliation.settled')]);
    assert.match(found(ops).join('\n'), /The differences add up to 0, but operating-book less finance-close is 20000; every difference is listed/);
  });

  test('a difference has a cause or an open question, and not both', () => {
    const both = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, differences: op.differences.map((difference) => ({...difference, cause: 'A cause', openQuestion: 'A question'}))}));
    assert.match(found(both).join('\n'), /Difference opp-101-amount has a cause or an open question, and not both/);
    const neither = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, differences: op.differences.map(({cause: _cause, openQuestion: _question, ...difference}) => difference)}));
    assert.match(found(neither).join('\n'), /Difference opp-101-amount has a cause or an open question, and not both/);
  });

  test('a difference names its owner', () => {
    const ops = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, differences: op.differences.map((difference) => ({...difference, owner: ''}))}));
    assert.deepEqual(rulesAt(ops, 'invalid-op'), [where(ops, 'reconciliation.settled')]);
  });

  test('a difference\'s amount recomputes from its own construction', () => {
    const ops = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, differences: op.differences.map((difference) => (difference.differenceId === 'opp-101-amount'
      ? {...difference, construction: difference.construction.map((step) => (step.stepId === 'invoiced' ? {...step, value: 46000} : step))} : difference))}));
    assert.match(found(ops).join('\n'), /Step gap is stated as 5000, but its difference of crm, invoiced is 4000/);
  });

  test('a difference of nothing is not one', () => {
    const ops = edit(measureStream(), 'reconciliation.settled', (op) => ({
      ...op,
      differences: [...op.differences, {...op.differences[1]!, differenceId: 'nothing', amount: 0, construction: [{stepId: 'zero', label: 'Nothing', op: 'input', inputs: [], value: 0, receipts: [{sourceId: 'crm'}]}]}],
    }));
    assert.match(found(ops).join('\n'), /Difference nothing amounts to nothing; a difference of 0 is not one/);
  });

  test('a reconciliation names figures the stream settled', () => {
    const ops = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, right: {...op.right, key: 'ghost-close'}}));
    assert.deepEqual(rulesAt(ops, 'unknown-reference'), [where(ops, 'reconciliation.settled')]);
    assert.match(found(ops).join('\n'), /Reconciliation nov-variance reconciles figure ghost-close, which was not settled/);
    assert.match(found(ops).join('\n'), /Criterion N05.c1 was checked met, but no measure stage settled a reconciliation/);
  });

  test('a figure is settled in a figure region, and a reconciliation in a reconciliation region', () => {
    const figure = edit(measureStream(), 'figure.settled', (op) => ({...op, regionId: measureIds.regions.variance}), (op) => op.key === measureIds.figures.close);
    assert.match(found(figure)[0]!, new RegExp('unknown-reference@' + where(figure, 'figure.settled', (op) => op.key === measureIds.figures.close) + ': Region variance is a reconciliation region; a figure is settled in a figure region\\.'));
    const reconciliation = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, regionId: measureIds.regions.figures}));
    assert.deepEqual(found(reconciliation), [
      'unknown-reference@' + where(reconciliation, 'reconciliation.settled') + ': Region books is a figure region; a reconciliation is settled in a reconciliation region.',
      'contradicted-by-stream@' + atEnd(reconciliation) + ': Criterion N05.c1 was checked met, but no measure stage settled a reconciliation.',
    ]);
  });

  test('two figures are reconciled as of the same date', () => {
    const later = edit(measureStream(), 'figure.settled', (op) => ({...op, asOf: '2026-12-31'}), (op) => op.key === measureIds.figures.close);
    assert.deepEqual(found(later), ['contradicted-by-stream@' + where(later, 'reconciliation.settled') + ': Reconciliation nov-variance compares figure operating-book as of 2026-11-30 with figure finance-close as of 2026-12-31; two figures are reconciled as of the same date.']);
    const undated = edit(measureStream(), 'figure.settled', ({asOf: _asOf, ...op}) => op, (op) => op.key === measureIds.figures.close);
    assert.match(found(undated).join('\n'), /compares figure operating-book as of 2026-11-30 with figure finance-close as of no date/);
  });

  test('a reconciliation reconciles each figure at the value it settled at', () => {
    // The book is settled at 115,000, and the reconciliation still says 110,000.
    const ops = edit(measureStream(), 'figure.settled', (op) => ({
      ...op, value: 115000,
      construction: op.construction.map((step: Step) => (step.stepId === 'opp-101' ? {...step, value: 55000} : step.stepId === 'book' ? {...step, value: 115000} : step)),
    }), (op) => op.key === measureIds.figures.book);
    assert.deepEqual(found(ops), [
      'contradicted-by-stream@' + where(ops, 'reconciliation.settled') + ': Reconciliation nov-variance reconciles figure operating-book at 110000, but the figure was settled at 115000.',
      'contradicted-by-stream@' + atEnd(ops) + ': Criterion N05.c1 was checked met, but reconciliation nov-variance reconciled figure operating-book at 110000, and the figure stands at 115000.',
    ]);
  });

  test('a figure that rolls after its reconciliation leaves the reconciliation behind', () => {
    const ops = measureStream();
    const book = ops[where(ops, 'figure.settled', (op) => op.key === measureIds.figures.book)] as OpNamed<'figure.settled'>;
    const rolled: CoreOp = {
      ...book, value: 115000,
      construction: book.construction.map((step) => (step.stepId === 'opp-101' ? {...step, value: 55000} : step.stepId === 'book' ? {...step, value: 115000} : step)),
    };
    ops.splice(where(ops, 'reconciliation.settled') + 1, 0, rolled);
    assert.deepEqual(found(ops), [
      'contradicted-by-stream@' + atEnd(ops) + ': Criterion N05.c1 was checked met, but reconciliation nov-variance reconciled figure operating-book at 110000, and the figure stands at 115000.',
    ]);
  });
});

describe('changing one input recalculates both cases and the gap', () => {
  const scenarioSet = (ops: CoreOp[], change: (steps: CaseStep[]) => CaseStep[]) => edit(ops, 'scenario.set', (op) => ({...op, steps: change(op.steps)}));

  test('the N04 delayed hire is clean against the library, and decision-led', () => {
    assert.deepEqual(found(planStream()), []);
    assert.equal(classifyRun(planStream(), {library, stageConfigs}).run, 'decision-led');
  });

  test('the fixture is the delayed hire it says: capacity lost in Q1 and regained by Q2', () => {
    const set = planStream()[where(planStream(), 'scenario.set')] as OpNamed<'scenario.set'>;
    const gap = (id: string) => set.steps.find((step) => step.stepId === id)!.gap;
    assert.deepEqual(['cap1', 'cap2', 'cap3', 'cap4', 'cap5', 'cap6', 'q1', 'q2'].map(gap), [-25, -50, -75, -50, 0, 0, -150, -50]);
  });

  test('a step that does not recompute in one case is not a valid operation', () => {
    const ops = scenarioSet(planStream(), (steps) => steps.map((step) => (step.stepId === 'q1' ? {...step, scenario: 30, gap: -145} : step)));
    assert.deepEqual(rulesAt(ops, 'invalid-op'), [where(ops, 'scenario.set')]);
    assert.match(found(ops).join('\n'), /Step q1, in the scenario, is stated as 30, but its sum of cap1, cap2, cap3 is 25/);
  });

  test('a gap is the scenario less the baseline', () => {
    const ops = scenarioSet(planStream(), (steps) => steps.map((step) => (step.stepId === 'q2' ? {...step, gap: 50} : step)));
    assert.match(found(ops).join('\n'), /Step q2's gap is 50, but its scenario less its baseline is -50/);
  });

  test('a constant is the same in both cases', () => {
    const ops = scenarioSet(planStream(), (steps) => steps.map((step) => (step.stepId === 'one' ? {...step, scenario: 2, gap: 1} : step)));
    assert.match(found(ops).join('\n'), /Step one is a constant, the same in both cases; an input is what a scenario changes/);
  });

  test('a series shows only steps the scenario has', () => {
    const ops = edit(planStream(), 'scenario.set', (op) => ({...op, series: [...op.series, {seriesId: 'ghost', label: 'Ghost', points: [{period: 'Jul', stepId: 'cap7'}]}]}));
    assert.match(found(ops).join('\n'), /Series ghost shows cap7, which the scenario has no step for/);
  });

  test('scenario-recalculates is not met until a person changes an input', () => {
    const ops = without(planStream(), 'scenario.changed', 'scenario.recalculated');
    assert.deepEqual(found(ops), [
      'done-without-criteria@' + atEnd(ops) + ': Done although request ask-change, for criterion N04.c1, was never answered.',
      'contradicted-by-stream@' + atEnd(ops) + ': Criterion N04.c1 was checked met, but no person changed an input.',
    ]);
  });

  test('a change is recalculated', () => {
    const ops = without(planStream(), 'scenario.recalculated');
    assert.deepEqual(found(ops), ['contradicted-by-stream@' + atEnd(ops) + ': Criterion N04.c1 was checked met, but change change-1 to scenario delayed-hire was not recalculated.']);
  });

  test('a recalculation shows what the construction computes from the changed input', () => {
    const ops = edit(planStream(), 'scenario.recalculated', (op) => ({...op, steps: op.steps.map((step) => (step.stepId === 'q1' ? {...step, scenario: 80, gap: -95} : step))}));
    assert.deepEqual(found(ops), [
      'contradicted-by-stream@' + where(ops, 'scenario.recalculated') + ': The recalculation of change change-1 to scenario delayed-hire shows step q1 as 80 in the scenario, but it recomputes to 75.',
      'contradicted-by-stream@' + atEnd(ops) + ': Criterion N04.c1 was checked met, but change change-1 to scenario delayed-hire was recalculated to values its construction does not bear out.',
    ]);
  });

  test('a recalculation that still shows the old values is contradicted', () => {
    const ops = edit(planStream(), 'scenario.recalculated', (op) => ({...op, steps: valuesOf(hireSteps({baseline: 1, scenario: 3}))}));
    assert.match(found(ops)[0]!, /shows step start as 3 in the scenario, but it recomputes to 2/);
  });

  test('a recalculation shows every step', () => {
    const ops = edit(planStream(), 'scenario.recalculated', (op) => ({...op, steps: op.steps.filter((step) => step.stepId !== 'q2')}));
    assert.match(found(ops)[0]!, /The recalculation of change change-1 to scenario delayed-hire leaves out step q2/);
  });

  test('a change is a person\'s', () => {
    const ops = edit(planStream(), 'scenario.changed', (op) => ({...op, by: code}));
    assert.deepEqual(found(ops), [
      'wrong-producer@' + where(ops, 'scenario.changed') + ': scenario.changed comes from operator, not code.',
      'contradicted-by-stream@' + atEnd(ops) + ': Criterion N04.c1 was checked met, but no person changed an input.',
    ]);
  });

  test('a change that leaves the input as it was proves nothing', () => {
    const ops = edit(planStream(), 'scenario.changed', (op) => ({...op, scenario: 3}));
    edit(ops, 'scenario.recalculated', (op) => ({...op, steps: valuesOf(hireSteps({baseline: 1, scenario: 3}))}));
    assert.deepEqual(found(ops), ['contradicted-by-stream@' + atEnd(ops) + ': Criterion N04.c1 was checked met, but no change gave an input a new value.']);
  });

  test('a change to an input that feeds nothing the scenario shows proves nothing', () => {
    const note: CaseStep = {stepId: 'note', label: 'Hiring manager\'s estimate', op: 'input', inputs: [], baseline: 1, scenario: 1, gap: 0, receipts: [{sourceId: 'request'}]};
    const ops = scenarioSet(planStream(), (steps) => [...steps, note]);
    edit(ops, 'scenario.changed', (op) => ({...op, stepId: 'note', scenario: 2}));
    edit(ops, 'scenario.recalculated', (op) => ({...op, steps: [...valuesOf(hireSteps({baseline: 1, scenario: 3})), {stepId: 'note', baseline: 1, scenario: 2, gap: 1}]}));
    assert.deepEqual(found(ops), ['contradicted-by-stream@' + atEnd(ops) + ': Criterion N04.c1 was checked met, but no input a person changed feeds what the scenario shows.']);
  });

  test('only an input is changed', () => {
    const ops = edit(planStream(), 'scenario.changed', (op) => ({...op, stepId: 'one'}));
    assert.match(found(ops)[0]!, /unknown-reference@\d+: Scenario delayed-hire has no input one; it is a constant, and a person changes an input/);
  });

  test('a change is recalculated once', () => {
    const ops = planStream();
    const at = where(ops, 'scenario.recalculated');
    ops.splice(at + 1, 0, ops[at]!);
    assert.deepEqual(rulesAt(ops, 'duplicate-definition'), [at + 1]);
  });

  test('a request to change a scenario is asked for a criterion a changed scenario meets', () => {
    const ops = edit(planStream(), 'input.requested', (op) => ({...op, criterionId: planIds.criteria.explain}), (op) => op.kind === 'scenario');
    assert.match(found(ops).join('\n'), /Criterion N04.c3 is a operator-attests check, not one a changed scenario meets/);
  });

  test('a scenario request names its scenario, and no other request does', () => {
    const ops = edit(planStream(), 'input.requested', (op) => {
      const {scenarioId: _scenarioId, ...rest} = op;
      return rest;
    }, (op) => op.kind === 'scenario');
    assert.match(found(ops).join('\n'), /A request to change a scenario names the scenario, and no other request does/);
  });

  test('a generative model never sets or recalculates a scenario', () => {
    const set = edit(planStream(), 'scenario.set', (op) => ({...op, by: prose}));
    assert.deepEqual(rulesAt(set, 'generated-judgment'), [where(set, 'scenario.set')]);
    const recalculated = edit(planStream(), 'scenario.recalculated', (op) => ({...op, by: prose}));
    assert.deepEqual(rulesAt(recalculated, 'generated-judgment'), [where(recalculated, 'scenario.recalculated')]);
  });

  test('a stage\'s scenario regions hold the scenario once it is set, and not before', () => {
    // The comparison handed over before the scenario is set holds nothing yet.
    const ops = planStream();
    const handoff = ops.splice(where(ops, 'handoff.prepared'), 1)[0]!;
    const early = [...ops];
    early.splice(where(early, 'scenario.set'), 0, {...handoff, stageId: planIds.stages.model} as CoreOp);
    assert.match(found(early).join('\n'), /Hand-off comparison hands over region series, which holds nothing yet/);
  });

  test('hireSeries lays out the months and the quarters', () => {
    assert.deepEqual(hireSeries().map((series) => series.points.length), [6, 2]);
  });
});

describe('the producer of each Phase 3 operation', () => {
  test('a person changes a scenario; code sets and recalculates it', () => {
    const recalculated = edit(planStream(), 'scenario.recalculated', (op) => ({...op, by: operator}));
    assert.deepEqual(rulesAt(recalculated, 'wrong-producer'), [where(recalculated, 'scenario.recalculated')]);
    const set = edit(planStream(), 'scenario.set', (op) => ({...op, by: operator}));
    assert.deepEqual(rulesAt(set, 'wrong-producer'), [where(set, 'scenario.set')]);
  });
});

// Contract review of ADR 0012 (review/p3a-contract-review.md): constructions that are valid while
// meaning less than their figure claims, and the hand-off that gives the same people two regions.
describe('the contract review of the Phase 3 contract', () => {
  const book = (ops: readonly CoreOp[]) => ops[where(ops, 'figure.settled', (op) => op.key === measureIds.figures.book)] as OpNamed<'figure.settled'>;

  test('M1: a figure is built from the records it cites, not from a constant beside an unused input', () => {
    const constant: Step[] = [
      {stepId: 'dummy', label: 'A record read and not used', op: 'input', inputs: [], value: 1, receipts: [{sourceId: 'crm', recordId: 'opp-101', field: 'amount'}]},
      {stepId: 'k', label: 'A stated number', op: 'constant', inputs: [], value: 90000, receipts: []},
      {stepId: 'close', label: 'Finance close', op: 'sum', inputs: ['k'], value: 90000, receipts: []},
    ];
    const ops = edit(measureStream(), 'figure.settled', (op) => ({...op, construction: constant}), (op) => op.key === measureIds.figures.close);
    assert.match(found(ops).join('\n'), /The construction of figure finance-close ends at a step that reads no input; a number is built from the records it cites/);
  });

  test('M1: a count counts records', () => {
    const counted: Step[] = [
      {stepId: 'r1', label: 'A record', op: 'input', inputs: [], value: 1, receipts: [{sourceId: 'crm', recordId: 'opp-101'}]},
      {stepId: 'a', label: 'One', op: 'constant', inputs: [], value: 1, receipts: []},
      {stepId: 'n', label: 'How many', op: 'count', inputs: ['r1', 'a'], value: 2, receipts: []},
    ];
    const ops = edit(measureStream(), 'figure.settled', (op) => ({...op, value: 2, construction: counted}), (op) => op.key === measureIds.figures.close);
    assert.match(found(ops).join('\n'), /Step n counts a, which is not an input; a count counts the records it reads/);
  });

  test('M1: every step a scenario shows reaches an input', () => {
    const flat: CaseStep = {stepId: 'flat', label: 'A stated line', op: 'constant', inputs: [], baseline: 100, scenario: 100, gap: 0, receipts: []};
    const ops = edit(planStream(), 'scenario.set', (op) => ({...op, steps: [...op.steps, flat], series: [...op.series, {seriesId: 'target', label: 'Target', points: [{period: 'Jan', stepId: 'flat'}]}]}));
    assert.match(found(ops).join('\n'), /Series target shows flat, which reads no input; a scenario shows what the records build/);
  });

  test('M2: a figure is stated as its construction computes, to the unit at a trillion', () => {
    const trillion = (offset: number): CoreOp[] => edit(measureStream(), 'figure.settled', (op) => ({
      ...op, value: 1e12 + 60000 + offset,
      construction: op.construction.map((step: Step) => (step.stepId === 'opp-101' ? {...step, value: 1e12} : step.stepId === 'book' ? {...step, value: 1e12 + 60000 + offset} : step)),
    }), (op) => op.key === measureIds.figures.book);
    assert.match(found(trillion(500)).join('\n'), /Step book is stated as 1000000060500, but its sum of opp-101, opp-102, opp-103, opp-104 is 1000000060000/);
  });

  test('L1: an owner, a cause and an open question say something', () => {
    const blank = edit(measureStream(), 'reconciliation.settled', (op) => ({...op, differences: op.differences.map((difference) => (difference.differenceId === 'opp-101-amount' ? {...difference, owner: '   ', cause: '  '} : difference))}));
    const said = found(blank).join('\n');
    assert.match(said, /differences\.0\.owner/);
    assert.match(said, /differences\.0\.cause/);
  });

  test('L2: two figures are reconciled as of a date, not as of no date', () => {
    const undated = measureStream().map((op) => (op.op === 'figure.settled' ? (({asOf: _asOf, ...rest}) => rest)(op) as CoreOp : op));
    assert.deepEqual(found(undated), ['contradicted-by-stream@' + where(undated, 'reconciliation.settled') + ': Reconciliation nov-variance compares figure operating-book as of no date with figure finance-close as of no date; two figures are reconciled as of the same date.']);
  });

  test('L3: a figure rebuilt from another construction after its reconciliation leaves it behind, even at the same value', () => {
    const ops = measureStream();
    const settled = book(ops);
    const rebuilt: CoreOp = {
      ...settled,
      construction: [...settled.construction.slice(0, -1).map((step) => (step.stepId === 'opp-104' ? {...step, value: 5000} : step)),
        {stepId: 'opp-105', label: 'opp-105', op: 'input', inputs: [], value: 5000, receipts: [{sourceId: 'crm', recordId: 'opp-105', field: 'amount'}]},
        {...settled.construction.at(-1)!, inputs: [...settled.construction.at(-1)!.inputs, 'opp-105']}],
    };
    ops.splice(where(ops, 'reconciliation.settled') + 1, 0, rebuilt);
    assert.deepEqual(found(ops), ['contradicted-by-stream@' + atEnd(ops) + ': Criterion N05.c1 was checked met, but reconciliation nov-variance reconciled figure operating-book as it was built then, and the figure was rebuilt from other records since.']);
    // Settled again from the same construction, the reconciliation still holds.
    const again = measureStream();
    again.splice(where(again, 'reconciliation.settled') + 1, 0, book(again));
    assert.deepEqual(found(again), []);
  });

  test('L4: a job ends done only when every request it made was answered', () => {
    const ops = planStream();
    edit(ops, 'scenario.changed', ({requestId: _requestId, ...op}) => op);
    assert.deepEqual(found(ops), ['done-without-criteria@' + atEnd(ops) + ': Done although request ask-change, for criterion N04.c1, was never answered.']);
  });

  test('two parts may go to the same people when each hands over its own region', () => {
    // N04's stage configs arrive with the Phase 3 runtime; these name the series and the gap for
    // the same people, as M14 gives its managers the assumptions and the gaps.
    const parts = [
      {criterion: 'c2', recipients: ['the VP and CRO'], from: 's1', region: 'scenario-series'},
      {criterion: 'c2', recipients: ['the VP and CRO'], from: 's1', region: 'gap'},
    ];
    const configs = {...stageConfigs, N04: {s2: {shape: 'plan', handoffs: parts}}} as unknown as StageConfigs;
    const run = (ops: readonly CoreOp[]) => checkStream(ops, {library, stageConfigs: configs}).map((violation) => violation.rule + '@' + violation.index + ': ' + violation.message);
    const one = planStream();
    assert.deepEqual(run(one), ['contradicted-by-stream@' + atEnd(one) + ': Criterion N04.c2 was checked met, but no hand-off carried out stage N04.s1\'s gap for the VP and CRO.']);
    const both = planStream();
    const series = both[where(both, 'handoff.prepared')] as OpNamed<'handoff.prepared'>;
    both.splice(where(both, 'handoff.prepared') + 1, 0, {...series, handoffId: 'gaps', regionId: planIds.regions.gap});
    assert.deepEqual(run(both), []);
    const stray = planStream();
    edit(stray, 'handoff.prepared', (op) => ({...op, regionId: planIds.regions.inputs}));
    assert.match(run(stray)[0]!, /hands over region inputs; stage N04.s2 declares stage N04.s1's scenario-series or stage N04.s1's gap\./);
  });
});
