// The one evaluator for definitions and monitor checks (ADR 0013): what a condition holds of,
// the class a definition gives a case, where a check fires, and what is wrong with a condition or
// with the facts it reads.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {numberTokens} from '../src/contracts/boundary.ts';
import {classify, conditionFields, conditionIssues, factsIssues, firings, holds, type Condition, type Facts, type FieldType} from '../src/contracts/predicate.ts';
import {ConditionSchema} from '../src/contracts/stream.ts';

const eq = (field: string, value: string | number | boolean): Condition => ({field, op: 'eq', value});
const fields = (entries: Record<string, FieldType>) => new Map(Object.entries(entries));

describe('a condition holds of the facts', () => {
  test('numbers compare as numbers, words and dates by their characters', () => {
    assert.equal(holds({field: 'n', op: 'lt', value: 10}, {n: 9}), true);
    assert.equal(holds({field: 'w', op: 'lt', value: '10'}, {w: '9'}), false, '"9" sorts after "10"');
    assert.equal(holds({field: 'd', op: 'gte', value: '2026-11-01'}, {d: '2026-11-01'}), true);
    assert.equal(holds({field: 'd', op: 'gte', value: '2026-11-01'}, {d: '2026-10-31'}), false);
  });

  test('a value of another type never compares equal', () => {
    assert.equal(holds(eq('n', 1), {n: '1'}), false);
    assert.equal(holds(eq('f', true), {f: 'true'}), false);
  });

  test('a comparison of an empty field is false, whatever it asks', () => {
    for (const facts of [{n: null}, {}, {n: ''}] as Facts[]) {
      assert.equal(holds(eq('n', 1), facts), false);
      assert.equal(holds({field: 'n', op: 'ne', value: 1}, facts), false);
      assert.equal(holds({field: 'n', op: 'in', values: [1, 2]}, facts), false);
      assert.equal(holds({field: 'n', op: 'not-in', values: [1, 2]}, facts), false);
      assert.equal(holds({field: 'n', op: 'absent'}, facts), true);
      assert.equal(holds({field: 'n', op: 'present'}, facts), false);
    }
    assert.equal(holds({not: eq('n', 1)}, {n: null}), true, 'not of a comparison of an empty field is true');
  });

  test('all, any and not join conditions', () => {
    const facts = {a: 1, b: 'x'};
    assert.equal(holds({all: [eq('a', 1), eq('b', 'x')]}, facts), true);
    assert.equal(holds({all: [eq('a', 1), eq('b', 'y')]}, facts), false);
    assert.equal(holds({any: [eq('a', 2), eq('b', 'x')]}, facts), true);
    assert.equal(holds({not: {any: [eq('a', 2), eq('b', 'y')]}}, facts), true);
    assert.equal(holds({field: 'b', op: 'in', values: ['x', 'z']}, facts), true);
    assert.equal(holds({field: 'b', op: 'not-in', values: ['x', 'z']}, facts), false);
  });

  test('a condition names the fields it reads', () => {
    assert.deepEqual([...conditionFields({all: [eq('a', 1), {not: {field: 'b', op: 'present'}}, {any: [eq('c', 'x')]}]})].sort(), ['a', 'b', 'c']);
  });
});

describe('a definition gives a case one class', () => {
  const classes = [
    {classId: 'big', when: {field: 'n', op: 'gte', value: 100} as Condition},
    {classId: 'small', when: {field: 'n', op: 'lt', value: 10} as Condition},
    {classId: 'rest'},
  ];
  test('the one class whose condition holds', () => {
    assert.deepEqual(classify(classes, {n: 150}), {kind: 'class', classId: 'big'});
    assert.deepEqual(classify(classes, {n: 5}), {kind: 'class', classId: 'small'});
  });
  test('the class without a condition takes what no other class takes', () => {
    assert.deepEqual(classify(classes, {n: 50}), {kind: 'class', classId: 'rest'});
    assert.deepEqual(classify(classes, {n: null}), {kind: 'class', classId: 'rest'});
  });
  test('two classes that both hold leave the case ambiguous', () => {
    const overlapping = [{classId: 'a', when: {field: 'n', op: 'gt', value: 1} as Condition}, {classId: 'b', when: {field: 'n', op: 'gt', value: 5} as Condition}];
    assert.deepEqual(classify(overlapping, {n: 9}), {kind: 'ambiguous', classIds: ['a', 'b']});
  });
  test('with no class for the rest, a case no condition takes is unclassified', () => {
    assert.deepEqual(classify(classes.slice(0, 2), {n: 50}), {kind: 'unclassified'});
  });
});

describe('a check fires when its condition has held long enough', () => {
  const empty = eq('rows', 0);
  const hours = [5, 0, 0, 0, 7, 0, 0].map((rows) => ({rows}));
  test('at once, with a persistence of one', () => {
    assert.deepEqual(firings(empty, 1, hours), [false, true, true, true, false, true, true]);
  });
  test('on the third hour in a row, with a persistence of three, and the count starts again after a break', () => {
    assert.deepEqual(firings(empty, 3, hours), [false, false, false, true, false, false, false]);
  });
});

describe('a condition and its facts are checked against the declared fields', () => {
  const declared = fields({n: 'number', w: 'text', d: 'date', f: 'flag'});
  test('a sound condition has no issues', () => {
    assert.deepEqual(conditionIssues({all: [{field: 'n', op: 'gt', value: 1}, {field: 'd', op: 'lt', value: '2026-11-01'}, eq('f', true), {field: 'w', op: 'in', values: ['a']}]}, declared), []);
  });
  test('an undeclared field, a value of the wrong type, and an order on words or flags', () => {
    assert.deepEqual(conditionIssues(eq('x', 1), declared), ['reads field x, which is not declared']);
    assert.deepEqual(conditionIssues(eq('n', 'one'), declared), ['compares number field n with "one"']);
    assert.deepEqual(conditionIssues({field: 'd', op: 'lt', value: '2026-02-30'}, declared), ['compares date field d with "2026-02-30"']);
    assert.deepEqual(conditionIssues({field: 'w', op: 'lt', value: 'b'}, declared), ['orders text field w; only numbers and dates are ordered']);
    assert.deepEqual(conditionIssues({field: 'f', op: 'gt', value: true}, declared), ['orders flag field f; only numbers and dates are ordered']);
  });
  test('a condition too deep or too large to read', () => {
    let deep: Condition = eq('n', 1);
    for (let level = 0; level < 8; level += 1) deep = {not: deep};
    assert.deepEqual(conditionIssues(deep, declared), ['nests deeper than 8 levels']);
    const wide: Condition = {any: Array.from({length: 4}, () => ({all: Array.from({length: 50}, () => eq('n', 1))}))};
    assert.deepEqual(conditionIssues(wide, declared), ['has 205 parts, more than 200']);
  });
  test('facts state every declared field, each empty or of its type, and no other', () => {
    assert.deepEqual(factsIssues({n: 1, w: null, d: '2026-11-30', f: false}, declared), []);
    assert.deepEqual(factsIssues({n: '1', w: 'a', d: '2026-02-30', x: 1}, declared), [
      'states n as "1", not a number',
      'states d as "2026-02-30", not a date as YYYY-MM-DD',
      'does not state f',
      'states x, which is not declared',
    ]);
  });
  test('the schema parses the condition grammar and refuses anything else', () => {
    assert.equal(ConditionSchema.safeParse({all: [eq('n', 1), {not: {field: 'w', op: 'absent'}}]}).success, true);
    assert.equal(ConditionSchema.safeParse({field: 'n', op: 'eq', values: [1]}).success, false);
    assert.equal(ConditionSchema.safeParse({field: 'n', op: 'between', value: 1}).success, false);
    assert.equal(ConditionSchema.safeParse({all: []}).success, false);
  });
});

describe('the numbers a sentence states', () => {
  test('each number by its value, with thousands separators and leading zeros read away', () => {
    assert.deepEqual(numberTokens('Usage fell 30% to 48,000 rows, or 12.50 a day, on 2026-10-07.'), ['30', '48000', '12.5', '2026', '10', '7']);
    assert.deepEqual(numberTokens('Groups of three only: 1,2,3 and 1,234,567.'), ['1', '2', '3', '1234567']);
    assert.deepEqual(numberTokens('No numbers here.'), []);
  });
});
