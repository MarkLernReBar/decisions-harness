// Tests for saved-object views.
//
// The first half drives the server module with synthetic objects and a scripted model.
// It pins the two guarantees that matter most: a view never regenerates or mutates a
// row, and a data change or row filter is never mistaken for a view request.
//
// The second half exercises the browser registry's headless surface: spec normalisation
// parity with the service, and explicit per-browser layout preferences with compatible
// field binding, attribution and Forget. Actual DOM rendering is covered by
// view_browser_test.py, which needs Chrome.
//
//   node --test prototype/view-object.test.mjs
//   python3 prototype/view_browser_test.py     # DOM, responsiveness, SDK controls

import {test} from 'node:test';
import assert from 'node:assert/strict';

import {
  VIEW_SPEC_VERSION,
  VIEW_STATE_VERSION,
  ViewInputError,
  designView,
  isViewRequest,
  detectViewKind,
  validateViewSpec,
  normalizeViewSpec,
  validateViewState,
  normalizeViewState,
  reconcileViewState,
  rowAnchor,
  groupCounts,
  viewSummary
} from './view-object.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeObject({
  title = 'Saved work',
  kind = 'review',
  fields,
  cells,
  sources = ['src-a', 'src-b'],
  columns,
  viewSpec,
  edited
} = {}) {
  const rows = cells.map((row, position) => {
    const value = {cells: row.slice(), sources: [sources[position % sources.length]]};
    if (edited && edited[position]) value.editedFields = edited[position];
    return value;
  });
  const object = {
    title,
    kind,
    fields: fields.slice(),
    columns: columns || fields.map((field) => ({field, kind: 'sourced', basis: ''})),
    rows,
    notes: [],
    blocks: [{view: 'table', title: 'Table', fields: fields.slice()}]
  };
  if (viewSpec) object.viewSpec = viewSpec;
  return object;
}

function scriptedModel(replies) {
  const calls = [];
  return {
    calls,
    async complete(request) {
      calls.push(request);
      const next = replies.shift();
      if (next === undefined) throw new Error('the scripted model ran out of replies');
      if (next instanceof Error) throw next;
      return {content: typeof next === 'string' ? next : JSON.stringify(next)};
    }
  };
}

const review = () => makeObject({
  title: 'Pipeline review',
  fields: ['Account', 'Owner', 'Status', 'Amount'],
  cells: [
    ['Acme', 'Dana', 'Open', '100'],
    ['Borealis', 'Sam', 'Open', '250'],
    ['Cobalt', 'Dana', 'Won', '90'],
    ['Delta', 'Priya', 'Lost', '40'],
    ['Evergreen', 'Sam', 'Open', '300'],
    ['Fjord', 'Dana', 'Won', '120']
  ],
  sources: ['s1', 's2']
});

const quiet = () => {};

// ---------------------------------------------------------------------------
// Intent gate
// ---------------------------------------------------------------------------

test('data changes, row filters and ordinary questions are not view requests', () => {
  const unrelated = [
    'Change Status to Closed.',
    'Update the Owner to Sam.',
    'Add a column for Region.',
    'Delete the Region column.',
    'Remove row 4.',
    'Show only rows where Status is Closed.',
    'Filter this to Won deals.',
    'Sort by Owner.',
    'Which owner has the most rows?',
    'Summarise this for the board meeting.',
    'Make a note of the renewal date.',
    'What is our total revenue by region?'
  ];
  for (const prompt of unrelated) {
    assert.equal(isViewRequest(prompt), false, prompt);
  }
});

test('explicit view language is recognised, including a change to an existing view', () => {
  const related = [
    'Group this by owner as a board.',
    'Show count by status as a chart.',
    'Make an explorer for this data.',
    'Turn this into a kanban by stage.',
    'Break this down by region.',
    'Change the chart to group by region.',
    'Can I see a graph of amounts by owner?',
    'Make this a board.'
  ];
  for (const prompt of related) {
    assert.equal(isViewRequest(prompt), true, prompt);
    assert.ok(detectViewKind(prompt), prompt);
  }
  assert.equal(detectViewKind('Show count by status as a chart.'), 'chart');
  assert.equal(detectViewKind('Group this by owner as a board.'), 'board');
  assert.equal(detectViewKind('Make an explorer for this data.'), 'explorer');
});

// ---------------------------------------------------------------------------
// designView: unrelated and guarded requests
// ---------------------------------------------------------------------------

test('designView returns null for unrelated follow-ups without calling the model', async () => {
  const call = scriptedModel([]);
  const input = {prompt: 'Change Status to Closed.', sources: [], previous: review()};
  assert.equal(await designView({input, call, signal: null, emit: quiet}), null);
  assert.equal(call.calls.length, 0);
});

test('designView leaves view requests with new material to ordinary work', async () => {
  const call = scriptedModel([]);
  const input = {
    prompt: 'Group this by owner as a board.',
    sources: [{id: 'extra', title: 'Extra', text: 'x'}],
    previous: review()
  };
  assert.equal(await designView({input, call, signal: null, emit: quiet}), null);
  assert.equal(call.calls.length, 0);
});

test('designView is inert without a saved object', async () => {
  const call = scriptedModel([]);
  const input = {prompt: 'Group this by owner as a board.', sources: [], previous: null};
  assert.equal(await designView({input, call, signal: null, emit: quiet}), null);
  assert.equal(call.calls.length, 0);
});

test('an unsupported aggregate is explained instead of drawn as a count', async () => {
  const call = scriptedModel([]);
  const input = {prompt: 'Show the sum of Amount by Owner as a chart.', sources: [], previous: review()};
  await assert.rejects(
    () => designView({input, call, signal: null, emit: quiet}),
    (error) => error instanceof ViewInputError && /count views/i.test(error.message)
  );
});

test('an object with no rows fails clearly rather than drawing an empty view', async () => {
  const empty = makeObject({fields: ['Owner'], cells: []});
  const input = {prompt: 'Group this by owner as a board.', sources: [], previous: empty};
  await assert.rejects(
    () => designView({input, call: scriptedModel([]), signal: null, emit: quiet}),
    (error) => error instanceof ViewInputError && /no rows/i.test(error.message)
  );
});

// ---------------------------------------------------------------------------
// designView: deterministic specs
// ---------------------------------------------------------------------------

test('a named field and kind produce a board without a model call', async () => {
  const previous = review();
  const call = scriptedModel([]);
  const input = {prompt: 'Group this by owner as a board.', sources: [], previous};
  const result = await designView({input, call, signal: null, emit: quiet});
  assert.equal(call.calls.length, 0, 'the model is not needed when the request is explicit');
  assert.deepEqual(result.object.viewSpec, {version: VIEW_SPEC_VERSION, kind: 'board', groupBy: 'Owner'});
  assert.match(result.text, /Board|board/);
  assert.match(result.text, /3 lanes/);
  assert.match(result.text, /unchanged/);
});

test('a count chart names the field and counts every category', async () => {
  const input = {prompt: 'show count by status as a chart', sources: [], previous: review()};
  const result = await designView({input, call: scriptedModel([]), signal: null, emit: quiet});
  assert.deepEqual(result.object.viewSpec, {version: VIEW_SPEC_VERSION, kind: 'chart', groupBy: 'Status'});
  assert.deepEqual(groupCounts(result.object, 'Status').map((g) => [g.label, g.count]), [
    ['Open', 3],
    ['Won', 2],
    ['Lost', 1]
  ]);
  assert.match(result.text, /3 categories/);
});

test('an explorer derives low-cardinality filters from the data', async () => {
  const input = {prompt: 'make an explorer for this data', sources: [], previous: review()};
  const result = await designView({input, call: scriptedModel([]), signal: null, emit: quiet});
  const spec = result.object.viewSpec;
  assert.equal(spec.kind, 'explorer');
  assert.deepEqual(spec.columns, ['Account', 'Owner', 'Status', 'Amount']);
  assert.deepEqual(spec.facets, ['Owner', 'Status'],
    'unique and mostly numeric fields are not offered as filters');
});

test('field names are matched through underscores, spaces and camelCase', async () => {
  const previous = makeObject({
    fields: ['Account_Owner', 'dealStage'],
    cells: [['Acme', 'Open'], ['Borealis', 'Won'], ['Cobalt', 'Open']]
  });
  for (const prompt of ['group by account owner as a board', 'group by Account_Owner as a board']) {
    const input = {prompt, sources: [], previous};
    const result = await designView({input, call: scriptedModel([]), signal: null, emit: quiet});
    assert.equal(result.object.viewSpec.groupBy, 'Account_Owner', prompt);
  }
});

test('field matching keeps non-Latin header names', async () => {
  const previous = makeObject({
    fields: ['Région', 'Statut'],
    cells: [['Nord', 'Ouvert'], ['Sud', 'Fermé'], ['Nord', 'Fermé']]
  });
  const input = {prompt: 'groupe by région as a board', sources: [], previous};
  const result = await designView({input, call: scriptedModel([]), signal: null, emit: quiet});
  assert.equal(result.object.viewSpec.groupBy, 'Région');
});

// ---------------------------------------------------------------------------
// designView: model-assisted choice
// ---------------------------------------------------------------------------

test('an unnamed grouping field is chosen by the model against the real headers', async () => {
  const call = scriptedModel([{kind: 'board', groupBy: 'Status', columns: [], facets: []}]);
  const input = {prompt: 'Make this a board.', sources: [], previous: review()};
  const result = await designView({input, call, signal: null, emit: quiet});
  assert.equal(call.calls.length, 1);
  assert.equal(result.object.viewSpec.groupBy, 'Status');
  const sent = call.calls[0];
  assert.match(sent.messages[1].content, /"Account" \(sourced, 6 distinct/);
  assert.match(sent.messages[1].content, /"Status" \(sourced, 3 distinct/);
  assert.deepEqual(sent.schema.properties.groupBy.enum, ['', 'Account', 'Owner', 'Status', 'Amount']);
});

test('an invalid model field is repaired once, then derived from the rows', async () => {
  const call = scriptedModel([
    {kind: 'board', groupBy: 'NotAField', columns: [], facets: []},
    {kind: 'board', groupBy: 'NotAField', columns: [], facets: []}
  ]);
  const input = {prompt: 'Make this a board.', sources: [], previous: review()};
  const result = await designView({input, call, signal: null, emit: quiet});
  assert.equal(call.calls.length, 2);
  assert.ok(result.object.viewSpec.groupBy, 'a real field is chosen');
  assert.equal(result.object.viewSpec.groupBy, 'Owner', 'the least ambiguous repeating, non-numeric field');
});

test('a dead model propagates instead of silently regenerating the object', async () => {
  const call = scriptedModel([new Error('model offline'), new Error('model offline')]);
  const input = {prompt: 'Make this a board.', sources: [], previous: review()};
  await assert.rejects(() => designView({input, call, signal: null, emit: quiet}), /model offline/);
});

test('a model cannot choose a field that does not exist in the object', () => {
  assert.throws(
    () => validateViewSpec({version: VIEW_SPEC_VERSION, kind: 'board', groupBy: 'Owner'}, ['Account', 'Status']),
    (error) => error instanceof ViewInputError && /not a field/i.test(error.message)
  );
});

// ---------------------------------------------------------------------------
// designView: the saved object is not regenerated or mutated
// ---------------------------------------------------------------------------

test('rows, fields, notes, blocks, formulas and edits survive a view request intact', async () => {
  const previous = review();
  previous.notes = ['A note'];
  previous.blocks = [{view: 'table', title: 'Table', fields: previous.fields.slice()}];
  previous.formulas = [{row: 0, field: 'Amount', op: 'sum', refs: []}];
  previous.rows[0].editedFields = ['Owner'];
  const before = JSON.parse(JSON.stringify(previous));
  deepFreeze(previous);

  const input = {prompt: 'Group this by owner as a board.', sources: [], previous};
  const result = await designView({input, call: scriptedModel([]), signal: null, emit: quiet});

  assert.deepEqual(previous, before, 'the saved object is untouched');
  assert.deepEqual(result.object.rows, before.rows);
  assert.deepEqual(result.object.fields, before.fields);
  assert.deepEqual(result.object.notes, before.notes);
  assert.deepEqual(result.object.blocks, before.blocks);
  assert.deepEqual(result.object.formulas, before.formulas);
  assert.equal(result.object.viewSpec.kind, 'board');
  assert.equal('viewSpec' in previous, false);
});

test('a view follow-up keeps the table evidence ids as citations', async () => {
  const input = {prompt: 'Group this by owner as a board.', sources: [], previous: review()};
  const result = await designView({input, call: scriptedModel([]), signal: null, emit: quiet});
  assert.deepEqual(result.citations, ['s1', 's2']);
  assert.deepEqual(result.inlineSources, []);
});

test('replacing an existing view changes only the spec', async () => {
  const previous = review();
  previous.viewSpec = {version: VIEW_SPEC_VERSION, kind: 'board', groupBy: 'Owner'};
  const before = JSON.parse(JSON.stringify(previous));
  const input = {prompt: 'Now show count by status as a chart.', sources: [], previous};
  const result = await designView({input, call: scriptedModel([]), signal: null, emit: quiet});
  assert.deepEqual(previous, before);
  assert.deepEqual(result.object.viewSpec, {version: VIEW_SPEC_VERSION, kind: 'chart', groupBy: 'Status'});
});

test('more than 60 board lanes is refused with an actionable message', async () => {
  const fields = ['Ref', 'Owner'];
  const cells = Array.from({length: 61}, (_, i) => ['R' + i, 'Owner ' + i]);
  const previous = makeObject({fields, cells});
  const input = {prompt: 'Group this by Ref as a board.', sources: [], previous};
  await assert.rejects(
    () => designView({input, call: scriptedModel([]), signal: null, emit: quiet}),
    (error) => error instanceof ViewInputError && /more lanes/i.test(error.message)
  );
});

// ---------------------------------------------------------------------------
// Document and checklist reformatting
// ---------------------------------------------------------------------------

const reviewPacket = () => makeObject({
  title: 'Consumer inventory',
  fields: ['Consumer', 'Reads', 'Owner', 'Evidence status', 'Open question before removal', 'Source'],
  cells: [
    ['Welcome flow', 'reads onboarding_code', 'CS Ops', 'recorded: reads the field',
      'Does CS Ops still need this read after retirement, and what would the welcome flow read instead?',
      'CS inventory, line 1'],
    ['Billing export', 'contract_state', 'Finance Systems', 'recorded: does not read the field',
      'Does any billing-export query read onboarding_code outside the recorded contract_state read?',
      'CS inventory, line 2'],
    ['Weekly rollout report', 'onboarding_code and launch_phase', 'Data', 'recorded: reads the field',
      'Which rollout-report columns depend on onboarding_code, and does Data accept losing them?',
      'CS inventory, line 3'],
    ['Partner bridge', 'unknown - no mapping inspected', 'Integrations', 'not inspected',
      'Is there a mapping between onboarding_code and partner systems, and who can show it?',
      'CS inventory, line 4']
  ],
  edited: {
    0: ['Open question before removal', 'Source'],
    3: ['Reads', 'Open question before removal', 'Source']
  }
});

test('memo and checklist language is a view, not a data edit', () => {
  assert.equal(isViewRequest('Turn this into a one-page review memo.'), true);
  assert.equal(detectViewKind('Turn this into a one-page review memo.'), 'document');
  assert.equal(isViewRequest('Make a sign-off checklist.'), true);
  assert.equal(detectViewKind('Make a sign-off checklist.'), 'checklist');
  assert.equal(isViewRequest('Prepare a one-page review memo for the team.'), true);
  assert.equal(isViewRequest('A checklist of fields to remove.'), false);
  assert.equal(isViewRequest('Change the Owner to Data.'), false);
});

test('a memo uses the existing fields unchanged and calls no model', async () => {
  const previous = reviewPacket();
  const before = JSON.parse(JSON.stringify(previous));
  const call = scriptedModel([]);
  const input = {prompt: 'Turn this into a one-page review memo.', sources: [], previous};
  const result = await designView({input, call, signal: null, emit: quiet});
  assert.equal(call.calls.length, 0);
  assert.deepEqual(result.object.viewSpec, {version: VIEW_SPEC_VERSION, kind: 'document'});
  assert.deepEqual(result.object.fields, before.fields);
  assert.deepEqual(result.object.rows, before.rows);
  assert.match(result.text, /one-page review memo/);
  assert.match(result.text, /4 records/);
  assert.match(result.text, /6 fields/);
});

test('a checklist keeps per-row ticks with the revision and drops them when the form changes', async () => {
  const previous = reviewPacket();
  previous.viewSpec = {version: VIEW_SPEC_VERSION, kind: 'checklist'};
  previous.viewState = {
    version: VIEW_STATE_VERSION,
    checks: [{row: 0, at: '2026-12-04T10:00:00.000Z'}, {row: 2, at: '2026-12-04T10:05:00.000Z'}]
  };
  const before = JSON.parse(JSON.stringify(previous));

  const again = await designView({
    input: {prompt: 'Turn this into a sign-off checklist.', sources: [], previous},
    call: scriptedModel([]), signal: null, emit: quiet
  });
  assert.deepEqual(again.object.viewSpec, {version: VIEW_SPEC_VERSION, kind: 'checklist'});
  assert.deepEqual(again.object.viewState, before.viewState,
    're-asking for the same checklist must not erase sign-offs');
  assert.deepEqual(previous, before);

  const memo = await designView({
    input: {prompt: 'Turn this into a one-page review memo.', sources: [], previous},
    call: scriptedModel([]), signal: null, emit: quiet
  });
  assert.equal('viewState' in memo.object, false, 'a different form starts without checklist ticks');
  assert.deepEqual(previous, before);
});

test('view state is bounded to real rows and never stores a cell value', () => {
  assert.deepEqual(validateViewState(null, {rows: 2}), {version: VIEW_STATE_VERSION, checks: []});
  const state = validateViewState({
    version: 1,
    checks: [
      {row: 1, at: '2026-12-04T10:00:00.000Z'},
      {row: 0, at: '2026-12-04T09:00:00.000Z'},
      {row: 1, at: '2026-12-04T11:00:00.000Z'}
    ]
  }, 2);
  assert.deepEqual(state, {
    version: VIEW_STATE_VERSION,
    checks: [
      {row: 0, at: '2026-12-04T09:00:00.000Z', anchor: ''},
      {row: 1, at: '2026-12-04T11:00:00.000Z', anchor: ''}
    ]
  });
  assert.equal(JSON.stringify(state).includes('Welcome flow'), false);
  // A removed row and a malformed old entry are dropped, not thrown over: the object
  // must still open after a shrink or a legacy state.
  assert.deepEqual(validateViewState({version: 1, checks: [{row: 2}, 'bad', null]}, {rows: 2}), {
    version: VIEW_STATE_VERSION,
    checks: []
  });
  for (const bad of [
    {version: 2, checks: []},
    {version: 1, checks: 'nope'}
  ]) {
    assert.throws(() => validateViewState(bad, {rows: 2}), ViewInputError);
  }
  assert.deepEqual(validateViewState({version: 1, checks: [{row: 0}, {row: 1}, {row: 1}, {row: 0}]}, {rows: 2}).checks, [
    {row: 0, at: '', anchor: ''},
    {row: 1, at: '', anchor: ''}
  ]);
  assert.equal(normalizeViewState({version: 2}, {rows: 2}).state, null);
  assert.equal(normalizeViewState(null, {rows: 2}).state.checks.length, 0);
  assert.deepEqual(normalizeViewState({version: 1, checks: [{row: 9}]}, {rows: 2}).state.checks, []);
});

test('a tick is anchored to the exact reviewed row content', () => {
  const object = reviewPacket();
  const anchor = rowAnchor(object, object.rows[0]);
  assert.match(anchor, /^v1-[0-9a-f]{32}$/);
  assert.equal(rowAnchor(object, object.rows[0]), anchor);
  assert.equal(rowAnchor(object, {...object.rows[0], sources: [...object.rows[0].sources].reverse()}), anchor,
    'source order does not change identity');
  assert.notEqual(rowAnchor(object, {...object.rows[0], cells: object.rows[0].cells.map((cell, i) => i === 4 ? cell + ' — changed' : cell)}), anchor);
  assert.notEqual(rowAnchor({...object, fields: ['Reads', 'Consumer', ...object.fields.slice(2)]}, object.rows[0]), anchor,
    'a field reorder changes what the cells mean');
  assert.notEqual(rowAnchor(object, {...object.rows[0], editedFields: ['Consumer']}), anchor,
    'an edit marker is part of the reviewed identity');

  const check = {row: 0, at: '2026-12-04T10:00:00.000Z', anchor};
  assert.deepEqual(reconcileViewState({version: 1, checks: [check]}, object), {version: VIEW_STATE_VERSION, checks: [check]});

  const edited = JSON.parse(JSON.stringify(object));
  edited.rows[0].cells[4] += ' — changed';
  assert.deepEqual(reconcileViewState({version: 1, checks: [check]}, edited).checks, [],
    'an edited signed row must lose its tick');

  const reordered = {...object, rows: [object.rows[1], object.rows[0], object.rows[2], object.rows[3]]};
  assert.deepEqual(reconcileViewState({version: 1, checks: [check]}, reordered).checks, [],
    'a reordered table must not transfer the tick');

  const shrunk = {...object, rows: [object.rows[0], object.rows[1]]};
  assert.deepEqual(reconcileViewState({
    version: 1,
    checks: [{row: 3, at: '2026-12-04T10:00:00.000Z', anchor: rowAnchor(object, object.rows[3])}]
  }, shrunk).checks, [], 'a removed row is dropped without throwing');
  assert.deepEqual(reconcileViewState({version: 1, checks: [check]}, shrunk).checks, [check],
    'a surviving unchanged row keeps its tick');

  assert.deepEqual(reconcileViewState({version: 1, checks: [{row: 0, at: '2026-12-04T10:00:00.000Z'}]}, object).checks, [],
    'a legacy index-only tick is never promoted to approval');
});

// ---------------------------------------------------------------------------
// Spec validation
// ---------------------------------------------------------------------------

test('validateViewSpec accepts an object or a field list and normalises field case', () => {
  const fields = ['Owner', 'Status', 'Amount'];
  const board = validateViewSpec({version: 1, kind: 'board', groupBy: 'owner'}, fields);
  assert.deepEqual(board, {version: 1, kind: 'board', groupBy: 'Owner'});

  const explorer = validateViewSpec({
    version: 1,
    kind: 'explorer',
    columns: ['amount', 'Status', 'Amount'],
    facets: ['owner'],
    extra: 'dropped'
  }, {fields});
  assert.deepEqual(explorer, {
    version: 1,
    kind: 'explorer',
    columns: ['Amount', 'Status'],
    facets: ['Owner']
  });
  assert.deepEqual(validateViewSpec({version: 1, kind: 'explorer', columns: ['Owner'], facets: []}, fields), {
    version: 1,
    kind: 'explorer',
    columns: ['Owner'],
    facets: []
  });
});

test('invalid specs are rejected with a reason a person can act on', () => {
  const fields = ['Owner', 'Status'];
  const bad = [
    [{version: 2, kind: 'board', groupBy: 'Owner'}, /version/i],
    [{version: 1, kind: 'table', groupBy: 'Owner'}, /not a view kind/i],
    [{version: 1, kind: 'board'}, /groupBy/i],
    [{version: 1, kind: 'chart', groupBy: 'Missing'}, /not a field/i],
    [{version: 1, kind: 'explorer', columns: []}, /at least one column/i],
    [{version: 1, kind: 'explorer', columns: ['Owner'], facets: ['a', 'b', 'c', 'd', 'e', 'f']}, /more than 5/i]
  ];
  for (const [spec, pattern] of bad) {
    assert.throws(() => validateViewSpec(spec, fields), pattern);
  }
  assert.deepEqual(normalizeViewSpec({version: 1, kind: 'board'}, fields), {
    spec: null,
    error: 'groupBy must name a field.'
  });
});

test('view summaries count lanes and rows without touching cells', () => {
  const object = review();
  const summary = viewSummary({version: 1, kind: 'board', groupBy: 'Owner'}, object);
  assert.equal(summary, '3 lanes across 6 rows');
  assert.equal(viewSummary({version: 1, kind: 'chart', groupBy: 'Status'}, object), '3 categories across 6 rows');
});

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  Object.getOwnPropertyNames(value).forEach((key) => deepFreeze(value[key]));
  return Object.freeze(value);
}

// ---------------------------------------------------------------------------
// Browser registry: headless validation and per-browser preferences
// ---------------------------------------------------------------------------

function memoryStorage() {
  const map = new Map();
  return {
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
    clear() { map.clear(); },
    key(index) { return [...map.keys()][index] ?? null; },
    get length() { return map.size; }
  };
}

const browserStorage = memoryStorage();
try {
  Object.defineProperty(globalThis, 'localStorage', {value: browserStorage, configurable: true});
} catch {
  globalThis.localStorage = browserStorage;
}
await import('./canvas-views.js');
const CanvasViews = globalThis.CanvasViews;

test('the browser prunes an edited tick in place and does not restore it on revert', () => {
  const object = reviewPacket();
  const original = object.rows[0].cells[0];
  object.viewSpec = {version: VIEW_SPEC_VERSION, kind: 'checklist'};
  object.viewState = {
    version: VIEW_STATE_VERSION,
    checks: [{row: 0, at: '2026-12-04T10:00:00.000Z', anchor: CanvasViews.anchor(object, object.rows[0])}]
  };
  assert.deepEqual(CanvasViews.reconcile(object).checks.map((check) => check.row), [0]);
  object.rows[0].cells[0] = original + ' (edited)';
  object.rows[0].editedFields = ['Consumer'];
  assert.equal(CanvasViews.reconcileInPlace(object), true);
  assert.deepEqual(object.viewState.checks, [], 'the edit pruned the tick before any save');

  object.rows[0].cells[0] = original;
  assert.equal(CanvasViews.reconcileInPlace(object), false);
  assert.deepEqual(object.viewState.checks, [], 'reverting the text does not restore the tick');
});

test('a raw row anchor cannot see another row change through a formula', () => {
  // This is the documented boundary: reconcileViewState compares the raw row that was
  // reviewed, not a recalculated clone. A caller that allows formula edits must clear
  // the checklist state rather than expect the anchor to detect a cross-row effect.
  const object = reviewPacket();
  object.formulas = [{row: 1, field: 'Reads', op: 'sum', refs: [{row: 0, field: 'Reads'}]}];
  const check = {row: 1, at: '2026-12-04T10:00:00.000Z', anchor: rowAnchor(object, object.rows[1])};
  const edited = JSON.parse(JSON.stringify(object));
  edited.rows[0].cells[1] = 'reads onboarding_code and legacy_code';
  assert.equal(rowAnchor(edited, edited.rows[1]), check.anchor,
    'the raw anchor deliberately ignores computed output');
  assert.deepEqual(reconcileViewState({version: 1, checks: [check]}, edited).checks, [check],
    'so formula-bearing callers must clear state; this test records the limit');
});

test('the browser and service compute the same row anchor', () => {
  const object = reviewPacket();
  for (let index = 0; index < object.rows.length; index += 1) {
    assert.equal(CanvasViews.anchor(object, object.rows[index]), rowAnchor(object, object.rows[index]), 'row ' + index);
  }
  const edited = JSON.parse(JSON.stringify(object));
  edited.rows[0].cells[0] += '!';
  assert.equal(CanvasViews.anchor(edited, edited.rows[0]), rowAnchor(edited, edited.rows[0]));
  assert.notEqual(CanvasViews.anchor(edited, edited.rows[0]), rowAnchor(object, object.rows[0]));
});

test('the browser registry and the service agree on which specs are valid', () => {
  const object = review();
  const specs = [
    {version: 1, kind: 'board', groupBy: 'Owner'},
    {version: 1, kind: 'chart', groupBy: 'status'},
    {version: 1, kind: 'explorer', columns: ['Account', 'Owner'], facets: ['Status']},
    {version: 1, kind: 'document'},
    {version: 1, kind: 'checklist'},
    {version: 1, kind: 'board', groupBy: 'Missing'},
    {version: 2, kind: 'board', groupBy: 'Owner'},
    {version: 1, kind: 'explorer', columns: []}
  ];
  for (const spec of specs) {
    let server = true;
    let client = true;
    try { validateViewSpec(spec, object); } catch { server = false; }
    try { CanvasViews.validate(spec, object); } catch { client = false; }
    assert.equal(client, server, JSON.stringify(spec));
  }
  assert.equal(typeof CanvasViews.render, 'function');
  assert.equal(typeof CanvasViews.preferred, 'function');
});

test('an explicitly saved layout is remembered for compatible new results only', () => {
  browserStorage.clear();
  const saved = review();
  saved.viewSpec = {version: 1, kind: 'board', groupBy: 'Owner'};
  const record = CanvasViews.savePreference(saved);
  assert.ok(record);
  assert.equal(record.spec.kind, 'board');
  assert.deepEqual(record.fields, [{name: 'Owner', kind: 'sourced'}]);

  const compatible = makeObject({
    fields: ['Account', 'Owner', 'Status', 'Amount', 'Region'],
    cells: [['Acme', 'Dana', 'Open', '1', 'West'], ['Borealis', 'Sam', 'Won', '2', 'East']]
  });
  assert.deepEqual(CanvasViews.preferred(compatible), {version: 1, kind: 'board', groupBy: 'Owner'});

  const renamed = makeObject({
    fields: ['Account', 'Account_Owner', 'Status'],
    cells: [['Acme', 'Dana', 'Open']]
  });
  assert.equal(CanvasViews.preferred(renamed), null, 'a different field name is not the same layout');

  const changedKind = makeObject({
    fields: ['Account', 'Owner', 'Status'],
    cells: [['Acme', 'Dana', 'Open']],
    columns: [
      {field: 'Account', kind: 'sourced'},
      {field: 'Owner', kind: 'derived'},
      {field: 'Status', kind: 'sourced'}
    ]
  });
  assert.equal(CanvasViews.preferred(changedKind), null, 'a field whose kind changed is not compatible');

  const explicit = makeObject({
    fields: ['Account', 'Owner', 'Status'],
    cells: [['Acme', 'Dana', 'Open']],
    viewSpec: {version: 1, kind: 'chart', groupBy: 'Status'}
  });
  assert.equal(CanvasViews.preferred(explicit), null, 'an explicit view is never overridden');
});

test('a preference stores the layout and bound fields, never a cell or an edit', () => {
  browserStorage.clear();
  const object = makeObject({
    fields: ['Account', 'Owner', 'Status', 'Amount'],
    cells: [['ZZ-SECRET-ACCOUNT', 'Dana', 'Open', '999999']],
    edited: {0: ['Amount']}
  });
  object.viewSpec = {version: 1, kind: 'chart', groupBy: 'Status'};
  assert.ok(CanvasViews.savePreference(object));
  const raw = browserStorage.getItem('canvas-views.preferences.v1');
  assert.match(raw, /"kind":"chart"/);
  assert.doesNotMatch(raw, /ZZ-SECRET-ACCOUNT/);
  assert.doesNotMatch(raw, /999999/);
  assert.doesNotMatch(raw, /editedFields/);
  assert.doesNotMatch(raw, /anchor/);
});

test('Forget removes the matching remembered layout and leaves the others', () => {
  browserStorage.clear();
  const object = review();
  object.viewSpec = {version: 1, kind: 'explorer', columns: ['Account', 'Owner'], facets: ['Status']};
  assert.ok(CanvasViews.savePreference(object));
  const other = makeObject({
    fields: ['Territory_Code', 'Renewal_Window'],
    cells: [['NE', 'Q1'], ['SW', 'Q2']]
  });
  other.viewSpec = {version: 1, kind: 'board', groupBy: 'Territory_Code'};
  assert.ok(CanvasViews.savePreference(other));

  assert.ok(CanvasViews.preferenceFor(object));
  assert.equal(CanvasViews.forgetPreference(object), true);
  assert.equal(CanvasViews.preferred(object), null);
  assert.deepEqual(CanvasViews.preferred(makeObject({
    fields: ['Territory_Code', 'Renewal_Window'],
    cells: [['NE', 'Q1'], ['SW', 'Q2']]
  })), {version: 1, kind: 'board', groupBy: 'Territory_Code'});
  assert.equal(CanvasViews.forgetPreference(object), false);
  CanvasViews.clearPreferences();
});

test('an invalid spec is never saved as a preference', () => {
  browserStorage.clear();
  const object = review();
  object.viewSpec = {version: 1, kind: 'board', groupBy: 'Missing'};
  assert.equal(CanvasViews.savePreference(object), null);
  assert.equal(browserStorage.getItem('canvas-views.preferences.v1'), null);
});

test('a memo or checklist layout binds every saved field and tolerates a new one', () => {
  browserStorage.clear();
  const saved = makeObject({
    fields: ['Consumer', 'Owner', 'Reads'],
    cells: [['Welcome flow', 'CS Ops', 'onboarding_code']]
  });
  saved.viewSpec = {version: 1, kind: 'document'};
  assert.ok(CanvasViews.savePreference(saved));
  const record = JSON.parse(browserStorage.getItem('canvas-views.preferences.v1')).items[0];
  assert.deepEqual(record.fields.map((field) => field.name), ['Consumer', 'Owner', 'Reads']);

  const compatible = makeObject({
    fields: ['Consumer', 'Owner', 'Reads', 'Evidence status'],
    cells: [['Welcome flow', 'CS Ops', 'onboarding_code', 'recorded']]
  });
  assert.deepEqual(CanvasViews.preferred(compatible), {version: 1, kind: 'document'});

  const renamed = makeObject({
    fields: ['Consumer', 'Owner', 'Source'],
    cells: [['Welcome flow', 'CS Ops', 'CS inventory']]
  });
  assert.equal(CanvasViews.preferred(renamed), null, 'a missing bound field is not compatible');

  const changedKind = makeObject({
    fields: ['Consumer', 'Owner', 'Reads'],
    cells: [['Welcome flow', 'CS Ops', 'onboarding_code']],
    columns: [
      {field: 'Consumer', kind: 'sourced'},
      {field: 'Owner', kind: 'sourced'},
      {field: 'Reads', kind: 'narrative'}
    ]
  });
  assert.equal(CanvasViews.preferred(changedKind), null);
  CanvasViews.clearPreferences();
});

test('preferences work for arbitrary field names, not a known fixture vocabulary', () => {
  browserStorage.clear();
  const object = makeObject({
    fields: ['Territory_Code', 'Renewal_Window'],
    cells: [['NE', 'Q1'], ['SW', 'Q2'], ['NE', 'Q3']]
  });
  object.viewSpec = {version: 1, kind: 'board', groupBy: 'Territory_Code'};
  assert.ok(CanvasViews.savePreference(object));
  const compatible = makeObject({
    fields: ['Territory_Code', 'Renewal_Window', 'Rep'],
    cells: [['NE', 'Q1', 'A'], ['SW', 'Q2', 'B']]
  });
  assert.deepEqual(CanvasViews.preferred(compatible), {
    version: 1,
    kind: 'board',
    groupBy: 'Territory_Code'
  });
  CanvasViews.clearPreferences();
});