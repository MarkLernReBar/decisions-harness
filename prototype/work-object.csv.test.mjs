// Regression tests for the CSV path of /api/work.
//
// Each test pins one measured failure from a real run against the local 4B model:
// a sheet whose rows reached the worked-out call as [object Object], a layout reply
// cut off by the token budget, a plan that named the same table twice, and a plan
// that repeated a field name so the whole request failed. No model is used here: a
// scripted call records exactly what the module asked for.
//
//   node --test prototype/work-object.csv.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';

import {parseWorkRequest, createWorkObject} from './work-object.mjs';

// A scripted model: each `complete` call returns the next payload in order.
function stubCall(script) {
  const calls = [];
  return {
    calls,
    async rerank({documents}) {
      calls.push({kind: 'rerank', documents});
      return documents.map((text, index) => ({index, score: 1 / (index + 1)}));
    },
    async complete(request) {
      calls.push({kind: 'complete', request});
      const next = script.shift();
      if (next === undefined) throw new Error('The stub model ran out of scripted replies.');
      if (next instanceof Error) throw next;
      return {content: typeof next === 'string' ? next : JSON.stringify(next)};
    }
  };
}

const isLayout = (call) => Boolean(call?.request?.schema?.properties?.blocks) ||
  Boolean(call?.request?.schema?.properties?.view);
const layoutCalls = (call) => call.calls.filter((entry) => entry.kind === 'complete' && isLayout(entry));
const completeCalls = (call) => call.calls.filter((entry) => entry.kind === 'complete');

const leads = {
  id: 'message',
  title: 'Fictional inbound leads',
  text: [
    'Lead,Company,Arrived,Score,Owner',
    'L-118,Bramwell (fictional),2h ago,82,Pat',
    'L-127,Evergreen (fictional),31h ago,88,None'
  ].join('\n')
};

const leadPlan = {
  title: 'Lead triage',
  kind: 'triage',
  brief: 'Ranked leads with an owner and the next action.',
  use: 'tables',
  tables: ['message'],
  columns: [
    {field: 'Lead', kind: 'sourced', header: 'Lead', alias: '', basis: ''},
    {field: 'Company', kind: 'sourced', header: 'Company', alias: '', basis: ''},
    {field: 'Arrived', kind: 'sourced', header: 'Arrived', alias: '', basis: ''},
    {field: 'Score', kind: 'sourced', header: 'Score', alias: '', basis: ''},
    {field: 'Owner', kind: 'sourced', header: 'Owner', alias: '', basis: ''},
    {field: 'Next action', kind: 'narrative', header: '', alias: '', basis: 'what to do next'}
  ],
  filterHeader: '',
  filterValue: '',
  notes: []
};

const authoredLeads = {
  values: [
    {row: '0', cells: ['Pat should call Bramwell today']},
    {row: '1', cells: ['Assign an owner, then email Evergreen today']}
  ]
};

// The layout keeps its original shape: several blocks, each choosing the fields it shows.
const layoutReply = {
  blocks: [
    {view: 'document', title: 'Lead triage', fields: ['Lead', 'Company', 'Next action']},
    {view: 'table', title: 'Lead triage', fields: ['Lead', 'Company', 'Arrived', 'Score', 'Owner', 'Next action']}
  ]
};

test('the worked-out call receives each row’s own values, never a placeholder', async () => {
  const call = stubCall([leadPlan, authoredLeads, layoutReply]);
  const input = parseWorkRequest({
    prompt: 'Triage these fictional leads. Rank them, say why, and give each an owner and next action.',
    sources: [leads]
  });
  const result = await createWorkObject({input, call});

  const authored = completeCalls(call)[1].request.messages.map((message) => message.content).join('\n');
  // The measured defect: the row object was concatenated straight into the prompt and
  // arrived as "[object Object]", so the model had no values and invented some.
  assert.doesNotMatch(authored, /\[object Object\]/, authored.slice(0, 600));
  for (const value of ['L-118', 'Bramwell (fictional)', 'Arrived: 2h ago', 'Score: 82', 'Owner: Pat']) {
    assert.ok(authored.includes(value), 'the worked-out call is missing ' + value);
  }
  // Nothing value-shaped from the instructions can be copied into a cell.
  const authoredSystem = completeCalls(call)[1].request.messages[0].content;
  assert.doesNotMatch(authoredSystem, /e\.g\.\s*"[^"]*\d/, authoredSystem);

  // Every source column is transcribed exactly, including the empty owner.
  assert.deepEqual(result.object.rows.map((row) => row.cells.slice(0, 5)), [
    ['L-118', 'Bramwell (fictional)', '2h ago', '82', 'Pat'],
    ['L-127', 'Evergreen (fictional)', '31h ago', '88', 'None']
  ]);
  // The conditional owner action survives: the record without an owner is told to assign one.
  assert.match(result.object.rows[1].cells.at(-1), /Assign an owner/);
});

test('a plan may leave out columns the request did not ask for, and rows follow that choice', async () => {
  const narrow = {
    ...leadPlan,
    columns: [
      {field: 'Lead', kind: 'sourced', header: 'Lead', alias: '', basis: ''},
      {field: 'Score', kind: 'sourced', header: 'Score', alias: '', basis: ''}
    ]
  };
  const call = stubCall([narrow, layoutReply]);
  const input = parseWorkRequest({prompt: 'Show each lead with its score.', sources: [leads]});
  const result = await createWorkObject({input, call});
  assert.deepEqual(result.object.fields, ['Lead', 'Score']);
  assert.deepEqual(result.object.rows.map((row) => row.cells), [['L-118', '82'], ['L-127', '88']]);
  // No worked-out column was planned, so no second model call was spent on one.
  assert.equal(completeCalls(call).length, 2);
});

test('a cut-off layout reply is retried once with the compact one-view schema, never accepted', async () => {
  // A truncated reply is what the model actually returned when the budget ran out:
  // valid prefix, no closing braces.
  const truncated = '{"blocks": [{"view": "table", "title": "Lead tri';
  const call = stubCall([leadPlan, authoredLeads, truncated, {view: 'table', title: 'Lead triage'}]);
  const input = parseWorkRequest({prompt: 'Triage these fictional leads.', sources: [leads]});
  const result = await createWorkObject({input, call});

  const attempts = layoutCalls(call);
  assert.equal(attempts.length, 2, 'the layout must be attempted exactly twice');
  // First attempt keeps the rich, multi-block schema.
  assert.equal(attempts[0].request.schema.properties.blocks.maxItems, 4);
  assert.deepEqual(attempts[0].request.schema.properties.blocks.items.required, ['view', 'title', 'fields']);
  // The retry is one view, one title, no field list, on a smaller budget.
  assert.deepEqual(Object.keys(attempts[1].request.schema.properties).sort(), ['title', 'view']);
  assert.equal(attempts[1].request.schema.additionalProperties, false);
  assert.ok(attempts[1].request.maxTokens <= 160, 'the retry budget is ' + attempts[1].request.maxTokens);
  // The retry's block shows the object's own fields, in order.
  assert.deepEqual(result.object.blocks, [{view: 'table', title: 'Lead triage', fields: result.object.fields}]);
});

test('a layout that never completes falls back to a table of the object’s own fields', async () => {
  const call = stubCall([leadPlan, authoredLeads, '', '{"view": "table"']);
  const input = parseWorkRequest({prompt: 'Triage these fictional leads.', sources: [leads]});
  const events = [];
  const result = await createWorkObject({input, call, emit: (event) => events.push(event)});

  // The turn still answers; the rows are unaffected and the default is the real table.
  assert.equal(result.object.rows.length, 2);
  assert.equal(result.object.blocks.length, 1);
  assert.equal(result.object.blocks[0].view, 'table');
  assert.deepEqual(result.object.blocks[0].fields, result.object.fields);
  assert.ok(events.some((event) => /layout step failed/i.test(event.message)),
    'the fallback has to be reported, not passed off as a chosen layout');
});

test('a layout reply that lands is taken on the first attempt, with every block kept', async () => {
  const call = stubCall([leadPlan, authoredLeads, layoutReply]);
  const input = parseWorkRequest({prompt: 'Triage these fictional leads.', sources: [leads]});
  const result = await createWorkObject({input, call});
  assert.equal(layoutCalls(call).length, 1, 'a good reply must not be retried');
  // Both blocks survive, and each keeps the field choice it made.
  assert.deepEqual(result.object.blocks.map((block) => [block.view, block.fields]), [
    ['document', ['Lead', 'Company', 'Next action']],
    ['table', ['Lead', 'Company', 'Arrived', 'Score', 'Owner', 'Next action']]
  ]);
});

test('a plan that names the same table twice transcribes each row once', async () => {
  const doubled = {...leadPlan, tables: ['message', 'message']};
  const call = stubCall([doubled, authoredLeads, layoutReply]);
  const input = parseWorkRequest({prompt: 'Triage these fictional leads.', sources: [leads]});
  const result = await createWorkObject({input, call});
  assert.deepEqual(result.object.rows.map((row) => row.cells[0]), ['L-118', 'L-127']);
});

test('a repeated field name in different case costs the duplicate, not the request', async () => {
  const repeated = {
    ...leadPlan,
    columns: [...leadPlan.columns, {field: 'owner', kind: 'narrative', header: '', alias: '', basis: 'who acts'}]
  };
  const call = stubCall([repeated, authoredLeads, layoutReply]);
  const input = parseWorkRequest({prompt: 'Triage these fictional leads.', sources: [leads]});
  const result = await createWorkObject({input, call});
  assert.equal(result.object.fields.filter((field) => field.toLowerCase() === 'owner').length, 1);
  assert.ok(result.object.fields.includes('Owner'), 'the sheet’s own column is the one kept');
  assert.equal(result.object.rows.length, 2);
});

test('both layout schemas stay bounded and the primary one keeps the four-block ceiling', async () => {
  const truncated = '{"blocks": [';
  const call = stubCall([leadPlan, authoredLeads, truncated, {view: 'table', title: 'Lead triage'}]);
  const input = parseWorkRequest({prompt: 'Triage these fictional leads.', sources: [leads]});
  await createWorkObject({input, call});

  const [primary, retry] = layoutCalls(call);
  assert.equal(primary.request.schema.properties.blocks.maxItems, 4);
  assert.equal(primary.request.maxTokens, 320);
  assert.equal(retry.request.maxTokens, 160);
});
