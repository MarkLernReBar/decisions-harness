import test from 'node:test';
import assert from 'node:assert/strict';
import {recalculate, recogniseFormulas, scenarioForExport, CalculationError} from './calculations.mjs';

const FIELDS = ['Month', 'Plan', 'Revised', 'Variance'];

function workObject(rows, formulas) {
  const object = {
    title: 'Q1 capacity scenario',
    kind: 'scenario',
    fields: [...FIELDS],
    rows: rows.map((cells) => ({cells: [...cells], sources: ['s1']})),
    notes: ['Unconfirmed scenario, not bookings.'],
    blocks: [{view: 'table', title: 'Q1', fields: [...FIELDS]}]
  };
  if (formulas !== undefined) object.formulas = formulas;
  return object;
}

const difference = (row) => ({
  row,
  field: 'Variance',
  op: 'difference',
  refs: [{row, field: 'Plan'}, {row, field: 'Revised'}]
});

function expectCode(code) {
  return (error) => {
    assert.ok(error instanceof CalculationError, 'expected a CalculationError');
    assert.equal(error.code, code);
    return true;
  };
}

test('an object without formulas is returned unchanged as a clone', () => {
  const input = workObject([['Jan', '0', '0', '0']]);
  const output = recalculate(input);
  assert.deepEqual(output, input);
  assert.notEqual(output, input);
  assert.notEqual(output.rows[0], input.rows[0]);
  const empty = workObject([['Jan', '0', '0', '0']], []);
  assert.deepEqual(recalculate(empty), empty);
});

test('difference keeps the currency unit and reads thousands separators', () => {
  const input = workObject([['Feb', '$20,000', '$5,000', '']], [difference(0)]);
  const output = recalculate(input);
  assert.equal(output.rows[0].cells[3], '$15000');
  assert.equal(input.rows[0].cells[3], '', 'the input object is not mutated');
});

test('percent inputs produce a percent result', () => {
  const input = workObject([['Jan', '18%', '10%', '']], [difference(0)]);
  assert.equal(recalculate(input).rows[0].cells[3], '8%');
});

test('missing inputs leave the computed cell empty, never zero', () => {
  for (const revised of ['', 'TBD', '=B2-C2', '12 apples']) {
    const input = workObject([['Jan', '100', revised, 'STALE']], [difference(0)]);
    assert.equal(recalculate(input).rows[0].cells[3], '', 'for ' + JSON.stringify(revised));
  }
});

test('a sum runs over computed cells regardless of declaration order', () => {
  const input = workObject([
    ['Feb', '100', '40', ''],
    ['Mar', '200', '50', ''],
    ['Q1', '', '', 'old text']
  ], [
    {row: 2, field: 'Variance', op: 'sum', refs: [{row: 0, field: 'Variance'}, {row: 1, field: 'Variance'}]},
    difference(0),
    difference(1)
  ]);
  const output = recalculate(input);
  assert.equal(output.rows[0].cells[3], '60');
  assert.equal(output.rows[1].cells[3], '150');
  assert.equal(output.rows[2].cells[3], '210');
});

test('decimal arithmetic does not leak binary noise', () => {
  const input = workObject([
    ['Jan', '0.1', '0', ''],
    ['Feb', '0.2', '0', ''],
    ['Q1', '', '', '']
  ], [
    {row: 2, field: 'Variance', op: 'sum', refs: [{row: 0, field: 'Plan'}, {row: 1, field: 'Plan'}]}
  ]);
  assert.equal(recalculate(input).rows[2].cells[3], '0.3');
});

test('editing an input recalculates the output without touching the original', () => {
  const first = workObject([['Mar', '40000', '20000', '']], [difference(0)]);
  const recalculated = recalculate(first);
  assert.equal(recalculated.rows[0].cells[3], '20000');

  const edited = structuredClone(recalculated);
  edited.rows[0].cells[1] = '50000';
  assert.equal(recalculate(edited).rows[0].cells[3], '30000');
  assert.equal(first.rows[0].cells[1], '40000');
});

test('mixed units are ambiguous, so the computed cell stays empty', () => {
  const input = workObject([['Jan', '$100', '10%', '']], [difference(0)]);
  assert.equal(recalculate(input).rows[0].cells[3], '');
});

test('a cycle is rejected with a structured error', () => {
  const input = workObject([
    ['Jan', '100', '40', ''],
    ['Feb', '200', '50', '']
  ], [
    {row: 0, field: 'Variance', op: 'difference', refs: [{row: 0, field: 'Plan'}, {row: 1, field: 'Variance'}]},
    {row: 1, field: 'Variance', op: 'sum', refs: [{row: 0, field: 'Variance'}]}
  ]);
  assert.throws(() => recalculate(input), (error) => {
    expectCode('CYCLE')(error);
    assert.ok(Array.isArray(error.details.path));
    assert.ok(error.details.path.length >= 2);
    return true;
  });
});

test('a formula that reads itself is a cycle', () => {
  const input = workObject([['Jan', '1', '2', '']], [
    {row: 0, field: 'Variance', op: 'sum', refs: [{row: 0, field: 'Variance'}]}
  ]);
  assert.throws(() => recalculate(input), expectCode('CYCLE'));
});

test('a missing row or field is an invalid reference', () => {
  assert.throws(
    () => recalculate(workObject([['Jan', '1', '2', '']], [
      {row: 0, field: 'Variance', op: 'difference', refs: [{row: 0, field: 'Plan'}, {row: 0, field: 'Nope'}]}
    ])),
    expectCode('INVALID_REF')
  );
  assert.throws(
    () => recalculate(workObject([['Jan', '1', '2', '']], [
      {row: 4, field: 'Variance', op: 'sum', refs: [{row: 0, field: 'Plan'}]}
    ])),
    expectCode('INVALID_REF')
  );
});

test('unsupported operations, wrong arity and duplicate targets are rejected', () => {
  const base = workObject([['Jan', '1', '2', '']]);
  assert.throws(
    () => recalculate({...base, formulas: [{row: 0, field: 'Variance', op: 'multiply', refs: [{row: 0, field: 'Plan'}]}]}),
    expectCode('INVALID_FORMULA')
  );
  assert.throws(
    () => recalculate({...base, formulas: [{
      row: 0, field: 'Variance', op: 'difference',
      refs: [{row: 0, field: 'Plan'}, {row: 0, field: 'Revised'}, {row: 0, field: 'Month'}]
    }]}),
    expectCode('INVALID_FORMULA')
  );
  assert.throws(
    () => recalculate({...base, formulas: [difference(0), difference(0)]}),
    expectCode('INVALID_FORMULA')
  );
});

test('non-formula data, notes, blocks and row sources survive recalculation', () => {
  const input = workObject([['Feb', '20000', '0', '']], [difference(0)]);
  input.extra = {kept: true};
  const output = recalculate(input);
  assert.deepEqual(output.notes, input.notes);
  assert.deepEqual(output.blocks, input.blocks);
  assert.deepEqual(output.rows[0].sources, ['s1']);
  assert.deepEqual(output.extra, {kept: true});
  assert.equal(output.title, input.title);
  assert.equal(output.fields.length, 4);
});

test('recognition derives variance as plan minus revised from the field names', () => {
  const input = workObject([
    ['Jan', '0', '5000', '-5000'],
    ['Feb', '20000', '0', '20000'],
    ['Mar', '40000', '20000', '20000'],
    ['Q1', '', '', '']
  ]);
  const formulas = recogniseFormulas(input);
  assert.equal(formulas.length, 3);
  assert.ok(formulas.every((formula) => formula.op === 'difference'));
  assert.deepEqual(formulas[0].refs, [{row: 0, field: 'Plan'}, {row: 0, field: 'Revised'}]);

  const output = recalculate({...input, formulas});
  assert.deepEqual(output.rows.map((row) => row.cells[3]), ['-5000', '20000', '20000', '']);
});

test('recognition refuses an ambiguous direction or an unnamed operation', () => {
  const ambiguous = {
    title: 't', kind: 'k', fields: ['Month', 'Plan', 'Actual', 'Scenario', 'Variance'],
    rows: [{cells: ['Jan', '1', '2', '3', ''], sources: []}]
  };
  assert.deepEqual(recogniseFormulas(ambiguous), []);

  const unnamed = {...workObject([['Jan', '1', '2', '']])};
  unnamed.fields = ['Month', 'Plan', 'Revised', 'Gap'];
  unnamed.rows[0].cells[3] = '';
  assert.deepEqual(recogniseFormulas(unnamed), []);

  const prose = workObject([['Jan', 'n/a', 'TBD', '']]);
  assert.deepEqual(recogniseFormulas(prose), []);
});

test('recognition defers to formulas the model already wrote', () => {
  const input = workObject([['Feb', '20000', '0', '']], [difference(0)]);
  assert.deepEqual(recogniseFormulas(input), []);
});
test('export distinguishes supplied capacity from alternatives and states the assumption once', () => {
  const original = {
    fields: ['Month', 'Signed', 'Delayed', 'Gap'], notes: ['USD; awaiting the hiring manager.'],
    formulas: [{op:'difference', field:'Gap'}],
    rows: [['Jan', '10000', '0', '10000'], ['Feb','30000','10000','20000'], ['Total','40000','10000','30000']].map(cells => ({cells, sources: ['finance']})),
    periodShift: {periodField:'Month', planField:'Signed', scenarioField:'Delayed', mode:'linked', offset:1, observedOffset:1}
  };
  const supplied = scenarioForExport(original);
  assert.deepEqual(supplied.rows[0].cells.slice(-3), ['', '', '']);
  assert.deepEqual(supplied.rows.at(-1).cells.slice(-3), ['As supplied — 1 month later', 'Jan–Feb', original.notes[0]]);
  const alternative = scenarioForExport({...original, periodShift: {...original.periodShift, offset:2}});
  assert.equal(alternative.rows.at(-1).cells.at(-3), '2 months later');
  assert.equal(original.rows[0].cells.length, 4);
});
