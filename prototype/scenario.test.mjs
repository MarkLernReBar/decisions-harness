// Run from the scenario directory: node --test prototype/scenario.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {finalizeScenario, scenarioNarrative} from './scenario.mjs';
import {recalculate} from './calculations.mjs';

function workObject(fields, rows, extra = {}) {
  return {
    title: 'Working table',
    kind: 'comparison',
    fields,
    rows: rows.map((cells, index) => ({cells, sources: ['note-' + (index % 2 === 0 ? 1 : 2)]})),
    notes: [],
    ...extra
  };
}

function column(object, field) {
  const at = object.fields.indexOf(field);
  assert.ok(at >= 0, 'missing column ' + field + ' in ' + JSON.stringify(object.fields));
  return object.rows.map((row) => row.cells[at]);
}

function cellOf(object, field) {
  const at = object.fields.indexOf(field);
  assert.ok(at >= 0, 'missing column ' + field);
  return object.rows[object.rows.length - 1].cells[at];
}

function totalRow(object) {
  const row = object.rows[object.rows.length - 1];
  return row.cells.some((cell) => /^total$/i.test(cell.trim())) ? row : null;
}

test('duplicate gap columns collapse into the one declared comparison', () => {
  const object = workObject(
    ['Region', 'Committed', 'Spent', 'Monthly Gap', 'Total Gap'],
    [
      ['North', '1,000', '800', '200', '200'],
      ['South', '2,500', '2,750', '-250', '-250'],
      ['West', '400', '400', '0', '0']
    ]
  );
  const output = {differences: [{field: 'Total Gap', left: 'Committed', right: 'Spent'}], totalFields: ['Total Gap']};

  const result = finalizeScenario(object, output);

  assert.deepEqual(result.fields, ['Region', 'Committed', 'Spent', 'Total Gap']);
  assert.deepEqual(column(result, 'Total Gap').slice(0, 3), ['200', '-250', '0']);
  assert.deepEqual(totalRow(result).cells, ['Total', '3900', '3950', '-50']);
  assert.match(result.notes.join(' '), /one column is kept/);
});

test('an equivalent gap column that disagrees is not merged', () => {
  const object = workObject(
    ['Line', 'Plan', 'Actual', 'Monthly Variance', 'Variance'],
    [['A', '1,000', '800', '250', ''], ['B', '2,000', '2,400', '-300', '']]
  );
  const result = finalizeScenario(object, {differences: [{field: 'Variance', left: 'Plan', right: 'Actual'}], totalFields: ['Variance']});

  assert.ok(result.fields.includes('Monthly Variance'));
  assert.deepEqual(column(result, 'Monthly Variance').slice(0, 2), ['250', '-300']);
  assert.deepEqual(column(result, 'Variance').slice(0, 2), ['200', '-400']);
  assert.doesNotMatch(result.notes.join(' '), /one column is kept/);
});

test('distinct comparisons are both kept and both calculated', () => {
  const object = workObject(
    ['Account', 'Quoted', 'Invoiced', 'Forecast', 'Quote gap', 'Forecast gap'],
    [['A', '1,000', '900', '950', '', ''], ['B', '2,000', '2,100', '1,800', '', '']]
  );
  const output = {
    differences: [
      {field: 'Quote gap', left: 'Quoted', right: 'Invoiced'},
      {field: 'Forecast gap', left: 'Invoiced', right: 'Forecast'}
    ],
    totalFields: ['Quote gap', 'Forecast gap']
  };

  const result = finalizeScenario(object, output);

  assert.deepEqual(column(result, 'Quote gap').slice(0, 2), ['100', '-100']);
  assert.deepEqual(column(result, 'Forecast gap').slice(0, 2), ['-50', '300']);
  assert.equal(totalRow(result).cells[0], 'Total');
});

test('a comparison declared twice keeps one column, and blocks follow the merge', () => {
  const object = workObject(
    ['Account', 'Plan', 'Actual', 'Variance', 'Total Variance'],
    [['A', '1,000', '800', '200', '200'], ['B', '500', '700', '-200', '-200']],
    {blocks: [{view: 'table', title: 'Plan and actual', fields: ['Account', 'Total Variance']}]}
  );
  const output = {
    differences: [
      {field: 'Variance', left: 'Plan', right: 'Actual'},
      {field: 'Total Variance', left: 'Plan', right: 'Actual'}
    ],
    totalFields: ['Total Variance']
  };

  const result = finalizeScenario(object, output);

  assert.equal(result.fields.filter((field) => /variance/i.test(field)).length, 1);
  assert.deepEqual(column(result, 'Variance').slice(0, 2), ['200', '-200']);
  assert.deepEqual(result.blocks[0].fields, ['Account', 'Variance']);
  assert.deepEqual(totalRow(result).cells, ['Total', '1500', '1500', '0']);
});

test('alternate periods and currency amounts are totalled on the declared columns', () => {
  const object = workObject(
    ['Period', 'Budget', 'Actual', 'Gap'],
    [['2025-04-30', '$1,200.50', '$980', ''], ['2025-05-31', '$2,200', '$2,350', '']]
  );
  const result = finalizeScenario(object, {differences: [{field: 'Gap', left: 'Budget', right: 'Actual'}], totalFields: ['Gap']});

  assert.deepEqual(column(result, 'Gap').slice(0, 2), ['$220.50', '-$150']);
  assert.deepEqual(totalRow(result).cells, ['Total', '$3400.50', '$3330', '$70.50']);
  assert.match(result.notes.join(' '), /Amounts are in USD\./);
});

test('missing values stay blank and the affected total stays blank', () => {
  const object = workObject(
    ['Line', 'Plan', 'Actual', 'Gap'],
    [['A', '1,000', '800', ''], ['B', '2,000', '', ''], ['C', '500', '600', '']]
  );
  const output = {differences: [{field: 'Gap', left: 'Plan', right: 'Actual'}], totalFields: ['Gap']};

  const result = finalizeScenario(object, output);

  assert.deepEqual(column(result, 'Gap'), ['200', '', '-100', '']);
  assert.deepEqual(totalRow(result).cells, ['Total', '3500', '', '']);
  assert.match(result.notes.join(' '), /affected total is blank too/);
});

test('a stale total row is replaced, not appended, when an input changes', () => {
  const object = workObject(
    ['Region', 'Committed', 'Spent', 'Gap'],
    [['North', '1,000', '800', ''], ['South', '2,500', '2,750', '']]
  );
  const output = {differences: [{field: 'Gap', left: 'Committed', right: 'Spent'}], totalFields: ['Gap']};
  const first = finalizeScenario(object, output);

  first.rows[0].cells[1] = '1,200';
  const revised = finalizeScenario(first, output);

  assert.equal(revised.rows.filter((row) => row.cells.some((cell) => /^total$/i.test(cell.trim()))).length, 1);
  assert.deepEqual(totalRow(revised).cells, ['Total', '3700', '3550', '150']);
});

test('a revision recalculates the totals it already has', () => {
  const object = workObject(
    ['Region', 'Committed', 'Spent', 'Gap'],
    [['North', '1,000', '800', ''], ['South', '2,500', '2,750', '']]
  );
  const differences = [{field: 'Gap', left: 'Committed', right: 'Spent'}];
  const first = finalizeScenario(object, {differences, totalFields: ['Gap']});

  first.rows[0].cells[1] = '1,200';
  const revised = finalizeScenario(first, {differences});

  assert.deepEqual(totalRow(revised).cells, ['Total', '3700', '3550', '150']);
});

test('finalising twice yields the same object', () => {
  const object = workObject(
    ['Region', 'Committed', 'Spent', 'Gap'],
    [['North', '1,000', '800', ''], ['South', '2,500', '2,750', '']]
  );
  const output = {differences: [{field: 'Gap', left: 'Committed', right: 'Spent'}], totalFields: ['Gap']};

  assert.deepEqual(finalizeScenario(finalizeScenario(object, output), output), finalizeScenario(object, output));
});

test('neither the object nor the model output is mutated', () => {
  const object = workObject(['Line', 'Plan', 'Actual', 'Gap'], [['A', '1,000', '800', ''], ['B', '500', '700', '']]);
  const output = {differences: [{field: 'Gap', left: 'Plan', right: 'Actual'}], totalFields: ['Gap']};
  const before = JSON.parse(JSON.stringify({object, output}));

  finalizeScenario(object, output);

  assert.deepEqual({object, output}, before);
});

test('amounts leave the notes; unit context and reasons stay', () => {
  const object = workObject(
    ['Line', 'Plan', 'Actual', 'Gap'],
    [['A', '$1,000', '$800', ''], ['B', '$500', '$700', '']],
    {notes: ['Total gap is $800 across 2 lines.', 'Amounts in USD.', 'Gap is plan minus actual.']}
  );
  const result = finalizeScenario(object, {differences: [{field: 'Gap', left: 'Plan', right: 'Actual'}], totalFields: ['Gap']});
  const text = result.notes.join(' ');

  assert.doesNotMatch(text, /\$800/);
  assert.doesNotMatch(text, /across 2 lines/);
  assert.match(text, /Amounts in USD\./);
  assert.match(text, /Gap is plan minus actual\./);
  assert.match(text, /the cells carry the figures/);
});

test('narrative carries no amount and does not move when an amount moves', () => {
  const object = workObject(
    ['Line', 'Plan', 'Actual', 'Gap'],
    [['A', '$1,000', '$800', ''], ['B', '$500', '$700', '']]
  );
  const output = {differences: [{field: 'Gap', left: 'Plan', right: 'Actual'}], totalFields: ['Gap']};
  const first = finalizeScenario(object, output);
  const before = scenarioNarrative(first);

  first.rows[0].cells[1] = '$9,000';
  const after = scenarioNarrative(finalizeScenario(first, output));

  for (const narrative of [before, after]) {
    assert.doesNotMatch(narrative.summary, /[$€£¥]\s*\d/);
    assert.match(narrative.summary, /recalculates Plan, Actual and Gap\./);
    assert.match(narrative.summary, /Amounts are in USD\./);
  }
  assert.equal(before.summary, after.summary);
});

test('sources travel with rows and the total row cites the rows it sums', () => {
  const object = workObject(['Line', 'Plan', 'Actual', 'Gap'], [['A', '1,000', '800', ''], ['B', '2,000', '2,400', '']]);
  object.rows[0].sources = ['sheet-1'];
  object.rows[1].sources = ['sheet-2'];

  const result = finalizeScenario(object, {differences: [{field: 'Gap', left: 'Plan', right: 'Actual'}], totalFields: ['Gap']});

  assert.deepEqual(result.rows[0].sources, ['sheet-1']);
  assert.deepEqual(totalRow(result).sources, ['sheet-1', 'sheet-2']);
});

test('percentages are not summed', () => {
  const object = workObject(
    ['Team', 'Target %', 'Hit %', 'Gap %'],
    [['One', '50%', '45%', ''], ['Two', '60%', '66%', '']]
  );
  const result = finalizeScenario(object, {differences: [{field: 'Gap %', left: 'Target %', right: 'Hit %'}], totalFields: ['Gap %']});

  assert.deepEqual(column(result, 'Gap %').slice(0, 2), ['5%', '-6%']);
  assert.equal(totalRow(result), null);
  assert.match(result.notes.join(' '), /Percentages are not totalled: Target %, Hit % and Gap %\./);
});

test('a table with nothing declared is returned as written', () => {
  const object = workObject(['Item', 'Owner'], [['First', 'A'], ['Second', 'B']], {notes: ['Two items are open.']});

  const result = finalizeScenario(object, {});

  assert.deepEqual(result.fields, object.fields);
  assert.deepEqual(result.rows, object.rows);
  assert.equal(result.formulas, undefined);
  assert.deepEqual(result.notes, ['Two items are open.']);
});

test('invalid arithmetic is an explicit error, never a silent skip', () => {
  const object = workObject(['Line', 'Plan', 'Actual', 'Gap'], [['A', '1,000', '800', ''], ['B', '500', '700', '']]);

  assert.throws(() => finalizeScenario(object, {differences: [{field: 'Gap', left: 'Plan', right: 'Missing'}]}), /not a column in this table/);
  assert.throws(() => finalizeScenario(object, {differences: [{field: 'Plan', left: 'Plan', right: 'Actual'}]}), /needs two different input columns/);
  assert.throws(() => finalizeScenario(object, {totalFields: ['Gap'], differences: [{field: 'Gap', left: 'Plan', right: 'Line'}]}), /is not a number/);
  assert.throws(() => finalizeScenario(workObject(['Line', 'Plan', 'Actual', 'Gap'], [['A', '$1,000', '$800', ''], ['B', '700', '700', '']]), {
    differences: [{field: 'Gap', left: 'Plan', right: 'Actual'}], totalFields: ['Gap']
  }), /more than one unit/);
});

test('a non-object input is refused', () => {
  assert.throws(() => finalizeScenario(null, {}), TypeError);
  assert.deepEqual(scenarioNarrative(undefined), {summary: '', notes: []});
});
test('a subtraction stated in prose stays live when the model only declares the total',()=>{
  const fields=['Period','budget_plan','actual_spend','weekly_gap','total_gap'];
  const rows=[['One','300','250','50','50'],['Two','450','320','130','130']].map(cells=>({cells,sources:['budget']}));
  const output={differences:[],totalFields:['total_gap'],notes:['The weekly gap is calculated as budget_plan minus actual_spend.']};
  const object=finalizeScenario({fields,rows,notes:output.notes},output);
  assert.deepEqual(object.fields,fields.slice(0,4));
  assert.deepEqual(object.rows.at(-1).cells,['Total','750','570','180']);
  assert.equal(object.formulas.filter(f=>f.op==='difference').length,2);
});

test('a total-gap column containing running sums is never itself summed',()=>{
  const fields=['Period','Base','Revised','Period gap','Total gap'];
  const rows=[['A','30','25','5','5'],['B','45','32','13','18']].map(cells=>({cells,sources:['case']}));
  const out=finalizeScenario({fields,rows,notes:[]},{differences:[{field:'Period gap',left:'Base',right:'Revised'}],totalFields:['Total gap']});
  assert.deepEqual(out.fields,fields.slice(0,4));
  assert.deepEqual(out.rows.at(-1).cells,['Total','75','57','18']);
});

// The replay from the capacity review. Three monthly figures, a gap per month, and the
// running columns the model copied beside them. The total row must report 90,000 /
// 40,000 / 50,000: the monthly columns are summed, the running columns end at their last
// row, and no money is counted twice.
test('monthly and running columns together total 90,000 / 40,000 / 50,000', () => {
  const fields = ['Month', 'Signed', 'Delayed', 'Gap', 'Total Signed', 'Total Delayed'];
  const object = workObject(fields, [
    ['Jan', '10000', '0', '', '10000', '0'],
    ['Feb', '30000', '10000', '', '40000', '10000'],
    ['Mar', '50000', '30000', '', '90000', '40000']
  ]);
  const output = {
    differences: [{field: 'Gap', left: 'Signed', right: 'Delayed'}],
    totalFields: ['Signed', 'Delayed', 'Gap']
  };
  const out = finalizeScenario(object, output);

  assert.deepEqual(column(out, 'Gap'), ['10000', '20000', '20000', '50000']);
  assert.deepEqual(totalRow(out).cells, ['Total', '90000', '40000', '50000', '90000', '40000']);
  assert.equal(column(out, 'Total Signed').at(-1), '90000');
  assert.equal(column(out, 'Total Delayed').at(-1), '40000');
  // The running columns are arithmetic on the monthly ones, not values copied by a model.
  const targets = new Set(out.formulas.map((formula) => formula.field));
  assert.ok(targets.has('Total Signed') && targets.has('Total Delayed'));
  assert.ok(out.notes.some((note) => /repeat the monthly figures/.test(note)));
});

test('an edit to a month moves the running column and the total together', () => {
  const fields = ['Month', 'Signed', 'Delayed', 'Gap', 'Total Signed'];
  const object = workObject(fields, [
    ['Jan', '10000', '0', '', '10000'],
    ['Feb', '30000', '10000', '', '40000'],
    ['Mar', '50000', '30000', '', '90000']
  ]);
  const output = {differences: [{field: 'Gap', left: 'Signed', right: 'Delayed'}], totalFields: ['Signed']};
  const first = finalizeScenario(object, output);

  const edited = structuredClone(first);
  edited.rows[0].cells[1] = '20000';
  const moved = recalculate(edited);

  assert.deepEqual(column(moved, 'Total Signed'), ['20000', '50000', '100000', '100000']);
  assert.deepEqual(totalRow(moved).cells, ['Total', '100000', '40000', '60000', '100000']);
  // Reverting the month restores the printed totals exactly.
  edited.rows[0].cells[1] = '10000';
  assert.deepEqual(totalRow(recalculate(edited)).cells, ['Total', '90000', '40000', '50000', '90000']);
});

test('an unlabelled aggregate row from a correction is replaced, not summed', () => {
  const fields = ['Month', 'Signed', 'Delayed', 'Gap'];
  const object = workObject(fields, [
    ['Jan', '10000', '0', '10000'],
    ['Feb', '30000', '10000', '20000'],
    ['Mar', '50000', '30000', '20000'],
    ['', '90000', '40000', '50000'],
    ['Total', '140000', '50000', '90000']
  ]);
  const out = finalizeScenario(object, {
    differences: [{field: 'Gap', left: 'Signed', right: 'Delayed'}],
    totalFields: ['Signed', 'Delayed', 'Gap']
  });

  assert.equal(out.rows.length, 4);
  assert.deepEqual(totalRow(out).cells, ['Total', '90000', '40000', '50000']);
});

test('an increasing column that is not a running total is summed', () => {
  const fields = ['Month', 'Plan', 'Delayed'];
  const object = workObject(fields, [['Jan', '1000', '1100'], ['Feb', '2000', '2100'], ['Mar', '3000', '3200']]);
  const out = finalizeScenario(object, {totalFields: ['Plan', 'Delayed']});

  assert.deepEqual(totalRow(out).cells, ['Total', '6000', '6400']);
  assert.equal(out.formulas.filter((formula) => formula.op === 'sum' && formula.row < 3).length, 0);
});

// A name that states a running total is a claim, not a value: verified, it is calculated
// and totalled at its last row; unverified, it is left out of the total and said aloud.
test('a column named as a running total is never summed', () => {
  const fields = ['Month', 'Budget', 'Actual', 'Gap', 'To-Date Budget', 'To-Date Actual', 'To-Date Gap'];
  const object = workObject(fields, [
    ['January', '4000', '3500', '', '4000', '3500', '500'],
    ['February', '6000', '7000', '', '10000', '10500', '500'],
    ['March', '5000', '4500', '', '15000', '15000', '0']
  ]);
  const out = finalizeScenario(object, {
    differences: [{field: 'Gap', left: 'Budget', right: 'Actual'}],
    totalFields: ['To-Date Budget', 'To-Date Actual', 'To-Date Gap']
  });

  assert.deepEqual(column(out, 'To-Date Budget'), ['4000', '10000', '15000', '15000']);
  assert.deepEqual(column(out, 'To-Date Actual'), ['3500', '10500', '15000', '15000']);
  // The mismatch is not silently turned into a total.
  assert.equal(cellOf(out, 'To-Date Gap'), '');
  assert.ok(out.notes.some((note) => /“To-Date Gap” is named as a running total/.test(note)));
});

// A declared running column is created empty and filled by its own formulas, so the
// monthly inputs stay the input and the total row ends at the last row.
test('a declared running column is calculated beside the monthly inputs', () => {
  const fields = ['Month', 'Signed', 'Delayed', 'Gap'];
  const object = workObject(fields, [
    ['January', '10000', '0', ''],
    ['February', '30000', '10000', ''],
    ['March', '50000', '30000', '']
  ]);
  const out = finalizeScenario(object, {
    differences: [{field: 'Gap', left: 'Signed', right: 'Delayed'}],
    totalFields: ['Signed', 'Delayed', 'Gap'],
    running: [{field: 'Signed to date', base: 'Signed'}]
  });

  assert.deepEqual(out.fields, ['Month', 'Signed', 'Delayed', 'Gap', 'Signed to date']);
  assert.deepEqual(column(out, 'Signed'), ['10000', '30000', '50000', '90000']);
  assert.deepEqual(column(out, 'Signed to date'), ['10000', '40000', '90000', '90000']);
  assert.equal(out.columns, undefined, 'no column metadata is invented');
  // An edit moves the monthly figure, the running figure and both totals.
  const edited = structuredClone(out);
  edited.rows[0].cells[1] = '20000';
  assert.deepEqual(column(recalculate(edited), 'Signed to date'), ['20000', '50000', '100000', '100000']);
});

test('a declared running column never overwrites figures already in that column', () => {
  const fields = ['Month', 'Signed', 'Signed to date'];
  const object = workObject(fields, [
    ['January', '10000', '1111'],
    ['February', '30000', '2222']
  ]);
  const out = finalizeScenario(object, {running: [{field: 'Signed to date', base: 'Signed'}]});

  assert.deepEqual(column(out, 'Signed to date'), ['1111', '2222']);
  assert.equal(out.formulas, undefined, 'nothing is derived over the existing values');
});

test('a running declaration with an unknown base is an explicit error', () => {
  const object = workObject(['Month', 'Signed'], [['January', '10000'], ['February', '30000']]);
  assert.throws(() => finalizeScenario(object, {running: [{field: 'Signed to date', base: 'Nope'}]}),
    /which is not a column in this table/);
  assert.throws(() => finalizeScenario(object, {running: [{field: '', base: 'Signed'}]}),
    /needs its own name and the column it repeats/);
});
