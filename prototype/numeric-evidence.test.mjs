// Run from the numeric-evidence directory: node --test prototype/numeric-evidence.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {groundNumericInputs} from './numeric-evidence.mjs';
import {finalizeScenario} from './scenario.mjs';

// A stand-in for the model: it answers the constrained decision it is shown. For each
// slot it takes the k-th amount its row's own sentences state, in material order, and
// returns "none" when the row has no k-th amount of its own. It does not treat an
// amount already given to another slot as used. Every literal it sees must already
// exist in the material, which is the no-invented-values guarantee under test.
function decisionModel(materialText) {
  const calls = [];
  return {
    calls,
    async complete({messages, schema}) {
      const user = messages[1].content;
      calls.push(user);
      const pools = new Map();
      let current = null;
      for (const line of user.split('\n')) {
        const head = /^Slot (r\d+f\d+): row ".*", field ".*"$/.exec(line);
        if (head) {
          current = head[1];
          pools.set(current, []);
          continue;
        }
        const candidate = /^\s+(r\d+f\d+c\d+) = (\S+) \[(this row|other)\] ".*"$/.exec(line);
        if (candidate && current) {
          assert.ok(materialText.includes(candidate[2]), 'candidate ' + candidate[2] + ' is not in the material');
          pools.get(current).push({id: candidate[1], literal: candidate[2], scope: candidate[3]});
        }
      }
      const answer = {};
      for (const [slot, pool] of pools) {
        // The k-th amount of a row fills its k-th numeric field, whatever other slots the
        // module resolved itself and therefore did not send.
        const [, , at] = /^r(\d+)f(\d+)$/.exec(slot);
        const pick = pool[Number(at) - 1];
        answer[slot] = pick && pick.scope === 'this row' ? pick.id : 'none';
        assert.ok(schema.properties[slot].enum.includes(answer[slot]), 'answer is outside the constrained choice');
      }
      return {content: JSON.stringify(answer)};
    }
  };
}

// The live prompt from verify-surface.py, which the 4B answered with placeholders.
const REAL_PROMPT = 'Make an editable purchasing comparison, by line, with plan minus actual and a total. Freight was planned at $900 and came in at $700. Packaging was planned at $300 and came in at $450. These are estimates in USD.';

function placeholderRow(line, fields) {
  return {cells: [line, ...fields.slice(1).map(() => '../../source:1')], sources: ['message']};
}

function column(object, field) {
  const at = object.fields.indexOf(field);
  assert.ok(at >= 0, 'missing column ' + field + ' in ' + JSON.stringify(object.fields));
  return object.rows.map((row) => row.cells[at]);
}

test('the real run: placeholders become the stated amounts and the duplicate total columns become a total row', async () => {
  const fields = ['Line', 'planned_cost_usd', 'actual_cost_usd', 'variance_usd', 'total_planned_usd', 'total_actual_usd', 'total_variance_usd'];
  const result = {
    title: 'Purchasing comparison',
    kind: 'comparison',
    fields,
    rows: [placeholderRow('Freight', fields), placeholderRow('Packaging', fields)],
    differences: [{field: 'variance_usd', left: 'planned_cost_usd', right: 'actual_cost_usd'}],
    totalFields: ['total_planned_usd', 'total_actual_usd', 'total_variance_usd'],
    blocks: [{view: 'table', title: 'Plan and actual', fields: ['Line', 'total_planned_usd', 'variance_usd']}],
    notes: []
  };
  const material = [{id: 'message', title: 'Your request', text: REAL_PROMPT}];

  const grounded = await groundNumericInputs({result, material, call: decisionModel(REAL_PROMPT)});

  assert.deepEqual(grounded.fields, ['Line', 'planned_cost_usd', 'actual_cost_usd', 'variance_usd']);
  assert.deepEqual(column(grounded, 'planned_cost_usd'), ['$900', '$300']);
  assert.deepEqual(column(grounded, 'actual_cost_usd'), ['$700', '$450']);
  assert.deepEqual(column(grounded, 'variance_usd'), ['', '']);
  assert.deepEqual(grounded.totalFields, ['planned_cost_usd', 'actual_cost_usd', 'variance_usd']);
  assert.deepEqual(grounded.blocks[0].fields, ['Line', 'planned_cost_usd', 'variance_usd']);

  const final = finalizeScenario(grounded, grounded);
  assert.deepEqual(final.rows.map((row) => row.cells), [
    ['Freight', '$900', '$700', '$200'],
    ['Packaging', '$300', '$450', '-$150'],
    ['Total', '$1200', '$1150', '$50']
  ]);
});

test('regression: other lines, other terms and other amounts bind the same way; typed amounts and total_fields survive', async () => {
  const text = 'Courier was budgeted at $1,250 and invoiced at $1,180; cartons were budgeted at $640 and invoiced at $690.';
  const fields = ['Item', 'budgeted_usd', 'invoiced_usd', 'variance_usd', 'total_budgeted_usd', 'total_invoiced_usd'];
  const result = {
    title: 'Courier and carton spend',
    kind: 'comparison',
    fields,
    rows: [
      // The operator's typed currency is a value, not a placeholder: it must survive as written.
      {cells: ['Courier', '../../source:1', {amount: 1180, currency: 'usd'}, '../../source:1', '../../source:1', '../../source:1'], sources: ['message']},
      {cells: ['Cartons', '../../source:1', '../../source:1', '../../source:1', '../../source:1', '../../source:1'], sources: ['message']}
    ],
    differences: [{field: 'variance_usd', left: 'budgeted_usd', right: 'invoiced_usd'}],
    total_fields: ['total_budgeted_usd', 'total_invoiced_usd'],
    notes: []
  };

  const grounded = await groundNumericInputs({result, material: text, call: decisionModel(text)});

  assert.deepEqual(grounded.fields, ['Item', 'budgeted_usd', 'invoiced_usd', 'variance_usd']);
  assert.deepEqual(column(grounded, 'budgeted_usd'), ['$1,250', '$640']);
  assert.deepEqual(column(grounded, 'invoiced_usd'), ['$1180', '$690']);
  assert.deepEqual(grounded.totalFields, ['budgeted_usd', 'invoiced_usd']);
  assert.equal('total_fields' in grounded, false);

  const final = finalizeScenario(grounded, grounded);
  assert.deepEqual(final.rows.map((row) => row.cells), [
    ['Courier', '$1,250', '$1180', '$70'],
    ['Cartons', '$640', '$690', '-$50'],
    ['Total', '$1890', '$1870', '$20']
  ]);
});

test('the same stated amount may fill both plan and actual, including zero', async () => {
  const text = 'Freight was planned at $500 and came in at $500. Packaging was planned at $0 and came in at $0.';
  const result = {
    title: 'Freight and packaging, flat',
    kind: 'comparison',
    fields: ['Line', 'planned_usd', 'actual_usd', 'variance_usd'],
    rows: [placeholderRow('Freight', ['Line', 'planned_usd', 'actual_usd', 'variance_usd']),
      placeholderRow('Packaging', ['Line', 'planned_usd', 'actual_usd', 'variance_usd'])],
    differences: [{field: 'variance_usd', left: 'planned_usd', right: 'actual_usd'}],
    totalFields: ['planned_usd', 'actual_usd'],
    notes: []
  };

  const grounded = await groundNumericInputs({result, material: text, call: decisionModel(text)});

  assert.deepEqual(column(grounded, 'planned_usd'), ['$500', '$0']);
  assert.deepEqual(column(grounded, 'actual_usd'), ['$500', '$0']);
  assert.deepEqual(finalizeScenario(grounded, grounded).rows.map((row) => row.cells), [
    ['Freight', '$500', '$500', '$0'],
    ['Packaging', '$0', '$0', '$0'],
    ['Total', '$500', '$500', '$0']
  ]);
});

test('an upstream failure surfaces instead of being swallowed', async () => {
  const result = {
    title: 'Freight plan and actual',
    kind: 'comparison',
    fields: ['Line', 'planned_usd'],
    rows: [{cells: ['Freight', '../../source:1'], sources: ['message']}],
    notes: []
  };
  // The field's own role word is absent from the material, so this pair cannot be read
  // locally and the model's failure must reach the caller.
  const call = {complete: async () => { throw new Error('upstream 502'); }};

  await assert.rejects(
    () => groundNumericInputs({result, material: 'Freight was 900.', call}),
    /upstream 502/
  );
});

test('nothing is invented: a row with no amount of its own stays blank, and the inputs are untouched', async () => {
  const text = 'Freight was planned at $900 and came in at $700.';
  const result = {
    title: 'Freight plan and actual',
    kind: 'comparison',
    fields: ['Line', 'planned_usd', 'actual_usd', 'variance_usd'],
    rows: [
      {cells: ['Freight', '../../source:1', '../../source:1', '../../source:1'], sources: ['message']},
      // 1200 is an operator edit, not a placeholder: it survives as written.
      {cells: ['Insurance', '1200', '../../source:1', '../../source:1'], sources: ['message']}
    ],
    notes: []
  };
  const before = JSON.parse(JSON.stringify(result));

  const grounded = await groundNumericInputs({result, material: [{id: 'message', text}], call: decisionModel(text)});

  assert.notEqual(grounded, result);
  assert.deepEqual(result, before, 'the model result is not mutated');
  assert.deepEqual(grounded.rows.map((row) => row.cells), [
    ['Freight', '$900', '$700', ''],
    ['Insurance', '1200', '', '']
  ]);
  const numericCells = ['planned_usd', 'actual_usd', 'variance_usd'].flatMap((field) => column(grounded, field));
  for (const cell of numericCells) {
    assert.ok(['', '$900', '$700', '1200'].includes(cell), 'unexpected cell ' + JSON.stringify(cell));
  }
});

// Stated amounts are read from the material, not regenerated: a table whose figures the
// source already names does not need, and does not call, a generation model.
test('a stated role pair is read without a model call', async () => {
  const text = 'Freight planned $900 and actual $700. Packaging planned $300 and actual $450.';
  const fields = ['Line', 'planned_cost_usd', 'actual_cost_usd', 'variance_usd'];
  const result = {
    title: 'Purchasing comparison',
    kind: 'comparison',
    fields,
    rows: ['Freight', 'Packaging'].map((line) => ({cells: [line, '../../source:1', '../../source:1', '../../source:1'], sources: ['message']})),
    differences: [{field: 'variance_usd', left: 'planned_cost_usd', right: 'actual_cost_usd'}],
    totalFields: [],
    notes: []
  };
  const call = {complete: async () => { throw new Error('the model must not be asked'); }};

  const grounded = await groundNumericInputs({result, material: [{id: 'message', text}], call});

  assert.deepEqual(grounded.rows.map((row) => row.cells), [
    ['Freight', '$900', '$700', ''],
    ['Packaging', '$300', '$450', '']
  ]);
});

test('an ambiguous pair still goes to the constrained choice', async () => {
  const text = 'The freight line shows 900 and 700 for this month.';
  const fields = ['Line', 'planned_usd', 'actual_usd'];
  const result = {
    title: 'Freight figures',
    kind: 'comparison',
    fields,
    rows: [{cells: ['Freight', '../../source:1', '../../source:1'], sources: ['message']}],
    differences: [],
    totalFields: [],
    notes: []
  };
  const decision = decisionModel(text);
  const grounded = await groundNumericInputs({result, material: [{id: 'message', text}], call: decision});

  assert.equal(decision.calls.length, 1, 'the ambiguous row reaches the model');
  assert.deepEqual(grounded.rows[0].cells, ['Freight', '900', '700']);
});
