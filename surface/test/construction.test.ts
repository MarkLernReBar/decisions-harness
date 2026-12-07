// The one evaluator that recomputes figures, differences and scenarios (ADR 0012).
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {constructionIssues, evaluateConstruction, evaluateStep, feeds, reachesInput, sameNumber, STEP_OPS, type StepShape} from '../src/contracts/construction.ts';

type TestStep = StepShape & {value: number};
const step = (stepId: string, op: TestStep['op'], inputs: string[], value: number, receipts: unknown[] = []): TestStep => ({stepId, op, inputs, value, receipts});
const read = (stepId: string, value: number): TestStep => step(stepId, 'input', [], value, [{sourceId: 'crm', recordId: stepId}]);
const issues = (steps: TestStep[]) => constructionIssues(steps, (entry) => entry.value).map((issue) => issue.at + ': ' + issue.message);

describe('each operation', () => {
  test('computes from the steps it reads, in order', () => {
    assert.deepEqual(evaluateStep('sum', [1, 2, 3.5]), {value: 6.5});
    assert.deepEqual(evaluateStep('sum', []), {value: 0});
    assert.deepEqual(evaluateStep('difference', [10, 4]), {value: 6});
    assert.deepEqual(evaluateStep('product', [2, 3, 4]), {value: 24});
    assert.deepEqual(evaluateStep('ratio', [3, 4]), {value: 0.75});
    assert.deepEqual(evaluateStep('count', [0, 0, 7]), {value: 3});
    assert.deepEqual(evaluateStep('min', [4, -2, 9]), {value: -2});
    assert.deepEqual(evaluateStep('max', [4, -2, 9]), {value: 9});
  });

  test('a lookup reads a table at a whole-number index, held to its ends', () => {
    const table = [0, 0.25, 0.5, 1];
    assert.deepEqual(evaluateStep('lookup', [2, ...table]), {value: 0.5});
    assert.deepEqual(evaluateStep('lookup', [-3, ...table]), {value: 0});
    assert.deepEqual(evaluateStep('lookup', [9, ...table]), {value: 1});
    assert.deepEqual(evaluateStep('lookup', [1.5, ...table]), {error: 'its index 1.5 is not a whole number'});
  });

  test('a ratio by zero has no value', () => {
    assert.deepEqual(evaluateStep('ratio', [1, 0]), {error: 'it divides by zero'});
  });

  test('the operations are the ones the contract names', () => {
    assert.deepEqual([...STEP_OPS], ['input', 'constant', 'sum', 'difference', 'product', 'ratio', 'count', 'min', 'max', 'lookup']);
  });

  test('two values are the same up to the rounding of another order of additions', () => {
    assert.ok(sameNumber(0.1 + 0.2, 0.3));
    assert.ok(sameNumber(110000, 110000.0000001));
    assert.ok(!sameNumber(110000, 110000.0001));
    assert.ok(!sameNumber(1e12, 1e12 + 500));
    assert.ok(!sameNumber(110000, 110001));
    assert.ok(!sameNumber(0, 0.001));
  });
});

describe('a construction as stated', () => {
  test('a construction that recomputes has no issues', () => {
    assert.deepEqual(issues([read('a', 50000), read('b', 30000), step('total', 'sum', ['a', 'b'], 80000)]), []);
  });

  test('a step stated as the wrong value is named, once', () => {
    // The sum is wrong; the ratio that reads it is judged on the sum as stated, so it holds.
    const steps = [read('a', 50000), read('b', 30000), step('total', 'sum', ['a', 'b'], 90000), read('n', 2), step('mean', 'ratio', ['total', 'n'], 45000)];
    assert.deepEqual(issues(steps), ['2: Step total is stated as 90000, but its sum of a, b is 80000.']);
  });

  test('a step reads only the steps before it', () => {
    assert.deepEqual(issues([step('total', 'sum', ['a'], 5), read('a', 5)]), ['0: Step total reads a, which no earlier step is; a step reads only the steps before it.']);
    assert.deepEqual(issues([read('a', 5), step('self', 'sum', ['a', 'self'], 10)]), ['1: Step self reads self, which no earlier step is; a step reads only the steps before it.']);
  });

  test('each operation reads as many steps as it takes', () => {
    assert.deepEqual(issues([read('a', 5), step('d', 'difference', ['a'], 5)]), ['1: Step d is a difference of 1 step; a difference reads 2 steps.']);
    assert.deepEqual(issues([read('a', 5), step('i', 'input', ['a'], 5, [{sourceId: 'crm'}])]), ['1: Step i is an input of 1 step; an input reads 0 steps.']);
    assert.deepEqual(issues([read('a', 5), step('m', 'min', [], 5)]), ['1: Step m is a min of 0 steps; a min reads at least 1 step.']);
  });

  test('an input cites the records it was read from; a constant need not', () => {
    assert.deepEqual(issues([step('a', 'input', [], 5)]), ['0: Step a is an input with no receipt; a value read from the records cites them.']);
    assert.deepEqual(issues([step('k', 'constant', [], 12)]), []);
  });

  test('a step is defined once', () => {
    assert.deepEqual(issues([read('a', 5), read('a', 6)]), ['1: Step a is defined twice; each step has its own id.']);
  });

  test('a step that cannot be computed is named', () => {
    assert.deepEqual(issues([read('a', 5), read('zero', 0), step('r', 'ratio', ['a', 'zero'], 0)]), ['2: Step r cannot be computed: it divides by zero.']);
  });
});

describe('recalculating from the leaves', () => {
  const steps = [read('quota', 100), read('start', 1), step('one', 'constant', [], 1), step('m3', 'constant', [], 3),
    step('since', 'difference', ['m3', 'start'], 2), step('place', 'sum', ['since', 'one'], 3),
    read('r0', 0), read('r1', 0.5), read('r2', 1), step('ramp', 'lookup', ['place', 'r0', 'r1', 'r2'], 1), step('cap', 'product', ['quota', 'ramp'], 100)];

  test('every step follows a changed leaf', () => {
    const values = evaluateConstruction(steps, (entry) => (entry.stepId === 'start' ? 3 : entry.value));
    assert.ok(values instanceof Map);
    assert.equal(values.get('place'), 1);
    assert.equal(values.get('cap'), 50);
  });

  test('a step reaches an input when an input feeds it, directly or through others', () => {
    assert.ok(reachesInput(steps, 'cap'));
    assert.ok(reachesInput(steps, 'quota'));
    assert.ok(!reachesInput(steps, 'm3'));
    assert.ok(!reachesInput([step('k', 'constant', [], 2), step('twice', 'sum', ['k', 'k'], 4)], 'twice'));
  });

  test('a leaf feeds the steps that read it, directly or through others', () => {
    assert.deepEqual([...feeds(steps, 'start')], ['since', 'place', 'ramp', 'cap']);
    assert.deepEqual([...feeds(steps, 'cap')], []);
  });
});
