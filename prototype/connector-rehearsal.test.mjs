// Connector rehearsal — focused tests. Run: node --test prototype/connector-rehearsal.test.mjs
//
// Synthetic data only; no service, no network. The classic scripts are loaded
// the way the page loads them, in the same realm, so array and object
// assertions stay honest. The browser test drives the real UI.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseCellValue as calcParseCellValue, recalculate} from './calculations.mjs';

const librarySource = readFileSync(new URL('./canvas-library.js', import.meta.url), 'utf8');
const featureSource = readFileSync(new URL('./connector-rehearsal.js', import.meta.url), 'utf8');

function loadClassic(source, windowOverrides) {
  const browserWindow = Object.assign({
    crypto: globalThis.crypto,
    location: {origin: 'https://workspace.example.test', pathname: '/', search: '', hash: ''}
  }, windowOverrides || {});
  const moduleShim = {exports: {}};
  const factory = new Function('window', 'module', 'crypto', 'URL', 'AbortSignal', 'console',
    source + '\nreturn module.exports;');
  return {api: factory(browserWindow, moduleShim, globalThis.crypto, URL, AbortSignal, console), window: browserWindow};
}

const Canvas = loadClassic(librarySource).api;
const Rehearsal = loadClassic(featureSource).api;
const core = Rehearsal.core;

/* ---------------------------------------------------------------- fixtures */

const ROWS_A = [
  {id: 'D-1', account: 'Northwind Logistics', owner: 'Priya Shah', amount: 48000, stage: 'Negotiation'},
  {id: 'D-2', account: 'Cobalt Health', owner: 'Priya Shah', amount: 12000, stage: 'Renewal'},
  {id: 'D-3', account: 'Harborline Foods', owner: 'Leo Kim', amount: 9000, stage: 'Discovery'}
];
const ROWS_B = [
  {email: 'priya@cobalt.example', region: 'EMEA', owner: 'Priya Shah'},
  {email: 'leo@harborline.example', region: 'APAC', owner: 'Leo Kim'}
];

const CNX_A = {
  id: 'cnx-a', kind: 'connector', name: 'Open renewals',
  url: 'https://reports.example.test/open-renewals', path: [], key: 'id',
  fields: [
    {source: 'id', label: 'Deal'},
    {source: 'account', label: 'Account'},
    {source: 'owner', label: 'Owner'},
    {source: 'amount', label: 'Amount'},
    {source: 'stage', label: 'Stage'}
  ],
  disabled: false, useOnce: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
};
const CNX_B = {
  id: 'cnx-b', kind: 'connector', name: 'Owners',
  url: 'https://reports.example.test/owners', path: [], key: 'email',
  fields: [
    {source: 'email', label: 'Email'},
    {source: 'region', label: 'Region'},
    {source: 'owner', label: 'Owner'}
  ],
  disabled: false, useOnce: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
};

const SRC_A = {id: 'src-a', title: 'Open renewals · 3 rows', text: 'csv', capabilityId: 'cnx-a'};
const SRC_B = {id: 'src-b', title: 'Owners · 2 rows', text: 'csv', capabilityId: 'cnx-b'};
const SRC_FEES = {id: 'src-fees', title: 'Pasted fees', text: '90\n950'};

const PLAN_TEXT = [
  'One row per deal, from “Open renewals · 3 rows”, one row per Deal.',
  '“Owners · 2 rows” joins on Email as lookup.',
  'Copied as supplied: Deal (Open renewals · 3 rows), Owner (Open renewals · 3 rows), Region (Owners · 2 rows).',
  'Decided per row, from the joined record and your own criteria: “Decision” (Work, Hold, or blank when the records do not decide it).',
  'Rows are never filtered; each entity appears once, in the export\'s order. A row with no key value is kept as its own row.'
].join('\n');

const JOIN_OBJECT = {
  title: 'Renewal worklist', kind: 'Reconciled worklist',
  fields: ['Deal', 'Owner', 'Region', 'Decision'],
  columns: [
    {field: 'Deal', kind: 'sourced', basis: 'copied from “Open renewals · 3 rows” · Deal'},
    {field: 'Owner', kind: 'sourced', basis: 'copied from “Open renewals · 3 rows” · Owner'},
    {field: 'Region', kind: 'sourced', basis: 'copied from “Owners · 2 rows” · Region'},
    {field: 'Decision', kind: 'derived', basis: 'decided per row from the joined record and the operator\'s own labels'}
  ],
  rows: [
    {cells: ['D-1', 'Priya Shah', 'EMEA', ''], sources: ['x1']},
    {cells: ['D-2', 'Priya Shah', '', ''], sources: ['x2']},
    {cells: ['D-3', 'Leo Kim', 'APAC', ''], sources: ['x3']}
  ],
  notes: []
};

const JOIN_RECORD = {
  id: 'rec-join', name: 'Renewal worklist', revisions: [{
    at: '2026-12-02T10:00:00.000Z',
    sources: [SRC_A, SRC_B, {id: 'plan-1', title: 'Applied join · Renewal worklist', text: PLAN_TEXT}],
    object: JOIN_OBJECT
  }]
};

const CALC_OBJECT = {
  title: 'Deal margin', kind: 'Comparison',
  fields: ['Deal', 'Amount', 'Fee', 'Margin'],
  columns: [
    {field: 'Deal', kind: 'sourced', basis: 'copied from “Open renewals · 3 rows” · Deal'},
    {field: 'Amount', kind: 'sourced', basis: 'copied from “Open renewals · 3 rows” · Amount'},
    {field: 'Fee', kind: 'sourced', basis: 'copied from “Pasted fees” · Fee'},
    {field: 'Margin', kind: 'derived', basis: 'Calculated from the saved formula inputs.'}
  ],
  formulas: [{row: 0, field: 'Margin', op: 'difference', refs: [{row: 0, field: 'Amount'}, {row: 0, field: 'Fee'}]}],
  rows: [{cells: ['D-1', '48000', '900', '$47,100'], sources: ['x9']}],
  notes: []
};

const CALC_RECORD = {
  id: 'rec-calc', name: 'Deal margin', revisions: [{
    at: '2026-12-02T11:00:00.000Z',
    sources: [SRC_A, SRC_FEES],
    object: CALC_OBJECT
  }]
};

const SKILL_LINKED = {
  id: 'skl-triage', name: 'Renewal triage',
  instructions: 'Work deals where Stage is Discovery and Owner is Leo Kim; otherwise Review.',
  outcomes: ['Work', 'Review'], requiredConnectorIds: ['cnx-a'], disabled: false
};
const SKILL_UNRELATED = {
  id: 'skl-other', name: 'Unrelated rule',
  instructions: 'Approve items whose total exceeds one hundred dollars.',
  outcomes: ['Approve'], requiredConnectorIds: [], disabled: false
};
const SKILL_SUBSTRING = {
  id: 'skl-own', name: 'Ownership check',
  instructions: 'Ownership of the account must be recorded before approval.',
  outcomes: ['Work', 'Hold'], requiredConnectorIds: [], disabled: false
};

function readerKinds(entry) {
  return entry.readers.map(reader => reader.kind + ':' +
    (reader.label !== undefined ? reader.label : reader.column !== undefined ? reader.column : reader.skillName || ''));
}

/* -------------------------------------------------------------- join plan */

test('join plan: the recorded plan text parses into tables, keys, copies and decided labels', () => {
  const plan = core.parseJoinPlan(PLAN_TEXT);
  assert.equal(plan.parsed, true);
  assert.equal(plan.primaryTitle, 'Open renewals · 3 rows');
  assert.equal(plan.primaryKey, 'Deal');
  assert.deepEqual(plan.related, [{title: 'Owners · 2 rows', key: 'Email', role: 'lookup'}]);
  assert.deepEqual(plan.copied, [
    {label: 'Deal', table: 'Open renewals · 3 rows'},
    {label: 'Owner', table: 'Open renewals · 3 rows'},
    {label: 'Region', table: 'Owners · 2 rows'}
  ]);
  assert.deepEqual(plan.decided, ['Decision']);
});

test('join plan: unreadable text reports parsed:false instead of a guess', () => {
  const plan = core.parseJoinPlan('Some memo about joining things.');
  assert.equal(plan.parsed, false);
  assert.deepEqual(plan.related, []);
  assert.deepEqual(plan.copied, []);
  assert.equal(core.parseJoinPlan(''), null);
});

/* ------------------------------------------------------------ reader index */

function fixtureIndex(extra) {
  return core.indexReaders(Object.assign({
    connectors: [CNX_A, CNX_B],
    records: [JOIN_RECORD, CALC_RECORD],
    skills: [SKILL_LINKED, SKILL_UNRELATED, SKILL_SUBSTRING]
  }, extra || {}));
}

test('reader index: the recorded join attributes its keys and copies through capabilityId', () => {
  const index = fixtureIndex();
  const a = index.byId.get('cnx-a');
  const b = index.byId.get('cnx-b');
  assert.ok(a.readers.some(r => r.kind === 'join' && r.role === 'primary' && r.column === 'Deal'));
  assert.ok(b.readers.some(r => r.kind === 'join' && r.role === 'lookup' && r.label === 'Email'));
  assert.ok(a.readers.some(r => r.kind === 'join-copy' && r.label === 'Owner'));
  assert.ok(b.readers.some(r => r.kind === 'join-copy' && r.label === 'Region'));
});

test('reader index: the same field label across two distinct sources does not cross-attribute', () => {
  // 'Owner' is a mapped label of BOTH sources, but the join copies it only
  // from “Open renewals · 3 rows”. cnx-b must not become a reader of that copy.
  const index = fixtureIndex();
  const b = index.byId.get('cnx-b');
  assert.ok(!b.readers.some(r => r.kind === 'join-copy' && r.label === 'Owner'));
  assert.ok(!b.readers.some(r => r.kind === 'column' && r.label === 'Owner'));
});

test('reader index: copied columns attribute through the basis, formulas through their inputs', () => {
  const index = fixtureIndex();
  const a = index.byId.get('cnx-a');
  // Column 'Amount' in the calculator was copied from cnx-a.
  assert.ok(a.readers.some(r => r.kind === 'column' && r.column === 'Amount' && r.recordId === 'rec-calc'));
  // The margin formula reads an attributed field of cnx-a, so it is a reader of cnx-a.
  const formula = a.readers.find(r => r.kind === 'formula' && r.target.field === 'Margin');
  assert.ok(formula);
  assert.deepEqual(formula.refs, [{row: 0, field: 'Amount'}, {row: 0, field: 'Fee'}]);
  // …and the unattributed input ('Fee', pasted) is reported, not guessed.
  assert.ok(index.unknowns.some(u => u.kind === 'formula-input' && /“Fee”/.test(u.reason)));
});

test('reader index: approved skills appear through explicit links and whole-term field mentions only', () => {
  const index = fixtureIndex();
  const a = index.byId.get('cnx-a');
  assert.ok(a.readers.some(r => r.kind === 'skill' && r.skillName === 'Renewal triage'));
  assert.ok(a.readers.some(r => r.kind === 'skill-mention' && r.label === 'Stage' && r.skillName === 'Renewal triage'));
  // 'Ownership' is not a whole-term mention of 'Owner'. (The 'Ownership check'
  // rule does say "account", which is genuinely a source column, so it appears
  // — as a mention of that column, never as the 'Owner' label.)
  assert.ok(!a.readers.some(r => r.kind === 'skill-mention' && r.skillName === 'Ownership check' && r.label === 'Owner'));
  assert.ok(a.readers.some(r => r.kind === 'skill-mention' && r.skillName === 'Ownership check' && r.label.toLowerCase() === 'account'));
  assert.ok(!a.readers.some(r => r.kind === 'skill-mention' && r.skillName === 'Unrelated rule'));
  const b = index.byId.get('cnx-b');
  assert.ok(!b.readers.some(r => r.kind === 'skill'));
});

test('reader index: ambiguous source names and model-decided columns stay unknown', () => {
  const ambiguous = Object.assign({}, CNX_A, {id: 'cnx-a2', name: 'Owners'});
  const index = core.indexReaders({
    connectors: [CNX_B, ambiguous],
    records: [{id: 'rec-x', name: 'X', revisions: [{
      at: '2026-12-03T00:00:00.000Z',
      sources: [
        {id: 's', title: 'Owners · 2 rows', text: 'csv'},  // no capabilityId
        {id: 'plan-1', title: 'Applied join · Renewal worklist', text: PLAN_TEXT}
      ],
      object: JOIN_OBJECT
    }]}],
    skills: []
  });
  // Two saved sources are named “Owners”: the title cannot be attributed.
  assert.ok(!index.byId.get('cnx-b').readers.some(r => r.kind === 'column'));
  assert.ok(index.unknowns.some(u => /no single saved source/.test(u.reason)));
  // The decided column is never claimed as replayable.
  assert.ok(index.unknowns.some(u => u.kind === 'column' && u.column === 'Decision' && /model/.test(u.reason)));
  assert.ok(index.unknowns.some(u => u.kind === 'decided' && /cannot replay a model decision/.test(u.reason)));
});

test('reader index: a revision without column metadata is uninspected, not silently indexed', () => {
  const index = core.indexReaders({
    connectors: [CNX_A], records: [{
      id: 'rec-old', name: 'Old result',
      revisions: [{at: '2026-12-01T00:00:00.000Z', sources: [SRC_A],
        object: {title: 'T', fields: ['Deal'], rows: [{cells: ['D-1'], sources: []}]}}]
    }], skills: []
  });
  assert.ok(index.unknowns.some(u => u.kind === 'columns' && /column metadata/.test(u.reason)));
});

/* -------------------------------------------------------------------- diff */

test('diff: rename, remove, replace source and rekey are distinguished', () => {
  const current = {key: 'id', fields: CNX_A.fields};
  const renamed = core.diffMappings(current, {
    key: 'id',
    fields: [{source: 'id', label: 'Deal ID'}, {source: 'account', label: 'Account'}, {source: 'owner', label: 'Owner'}, {source: 'amount', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
  });
  assert.deepEqual(renamed.relabeled, [{source: 'id', from: 'Deal', to: 'Deal ID'}]);
  assert.equal(renamed.rekeyed.keyLabelFrom, 'Deal');
  assert.equal(renamed.rekeyed.keyLabelTo, 'Deal ID');
  // Renaming the key label touches the old header: join recipes match by name.
  assert.ok(core.affectedOf(renamed).has('deal'));
  assert.ok(core.affectedOf(renamed).has('deal id'));

  const rekeyed = core.diffMappings(current, {
    key: 'account',
    fields: [{source: 'id', label: 'Deal'}, {source: 'account', label: 'Account'}, {source: 'owner', label: 'Owner'}, {source: 'amount', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
  });
  assert.equal(rekeyed.rekeyed.from, 'id');
  assert.equal(rekeyed.rekeyed.to, 'account');
  assert.ok(core.affectedOf(rekeyed).has('account'));

  assert.equal(core.diffMappings(current, {key: 'id', fields: CNX_A.fields}).unchanged, true);
});

/* ------------------------------------------------------- arithmetic parity */

test('cell arithmetic: parse and format agree with calculations.mjs', () => {
  const cases = ['$1,200.50', '-3', '45%', '1,200', '12.5', '€900', 'abc', '', '1,20', '1,200.5%'];
  for (const value of cases) {
    const mine = core.parseCellValue(value);
    const theirs = calcParseCellValue(value);
    assert.deepEqual(
      mine === null ? null : {value: mine.value, unit: mine.unit, decimals: mine.decimals},
      theirs === null ? null : {value: theirs.value, unit: theirs.unit, decimals: theirs.decimals},
      'parity for ' + JSON.stringify(value)
    );
  }
});

test('formula replay: the recomputed cell equals calculations.mjs recalculate() on the same edit', () => {
  const edited = JSON.parse(JSON.stringify(CALC_OBJECT));
  edited.rows[0].cells[1] = '51000'; // Amount changes under the candidate
  const recalculated = recalculate(edited);
  const expected = recalculated.rows[0].cells[3]; // Margin

  const affected = new Set(['amount']);
  const reader = Object.assign({kind: 'formula'}, CALC_OBJECT.formulas[0],
    {target: {row: 0, field: 'Margin'}});
  const replay = core.replayChange({
    object: CALC_OBJECT,
    diff: {removed: [], added: [], relabeled: [], rekeyed: null,
      effectiveFields: [{source: 'amount', label: 'Amount'}, {source: 'fee', label: 'Fee'}]},
    affected, readers: [Object.assign({}, reader, {kind: 'formula'})],
    rows: [{amount: '51000', fee: '900', id: 'D-1'}],
    fields: ['amount', 'fee', 'id'],
    currentKeySource: 'id', keyLabel: 'Deal'
  });
  const result = replay.results[0];
  assert.equal(result.verdict, 'pass');
  const mine = /→ “(.*)”/.exec(result.examples[0])[1];
  assert.equal(mine, expected);
});

/* --------------------------------------------------- replay discriminating */

function joinReadersOf(index, connectorId) {
  return index.byId.get(connectorId).readers;
}

test('replay: renaming the identity breaks the dependent join and the copied column, and the unrelated calculator still passes', () => {
  const index = fixtureIndex();
  const candidate = {
    key: 'id',
    fields: [{source: 'id', label: 'Deal ID'}, {source: 'account', label: 'Account'}, {source: 'owner', label: 'Owner'},
      {source: 'amount', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
  };
  const diff = core.diffMappings({key: 'id', fields: CNX_A.fields}, candidate);
  diff.effectiveFields = candidate.fields;
  const affected = core.affectedOf(diff);
  const readers = joinReadersOf(index, 'cnx-a').filter(r => core.readerAffected(r, affected));

  // The calculator's formula reads Amount and Fee: untouched by this change.
  assert.ok(!readers.some(r => r.kind === 'formula' && r.target.field === 'Margin'));

  const rows = [{id: 'D-1', owner: 'Priya Shah', amount: '48000', stage: 'Negotiation', deal: 'D-1'},
    {id: 'D-2', owner: 'Priya Shah', amount: '12000', stage: 'Renewal', deal: 'D-2'},
    {id: 'D-3', owner: 'Leo Kim', amount: '9000', stage: 'Discovery', deal: 'D-3'}];
  const replay = core.replayChange({
    object: JOIN_OBJECT, diff, affected, readers,
    rows, fields: ['id', 'account', 'owner', 'amount', 'stage'],
    currentKeySource: 'id', keyLabel: 'Deal'
  });
  const byKind = {};
  replay.results.forEach(result => { byKind[result.reader.kind] = result; });
  assert.equal(byKind.join.verdict, 'fail');
  assert.match(byKind.join.detail, /matches “Deal”, which the candidate mapping no longer produces/);
  assert.equal(byKind['join-copy'].verdict, 'fail');
  // The formula is not in the affected set, so it is not replayed at all here —
  // the calculator passes by being untouched.
  assert.ok(!replay.results.some(r => r.kind === 'formula' || (r.reader && r.reader.kind === 'formula')));
});

test('replay: removing a mapped field fails the formula that reads it', () => {
  const index = fixtureIndex();
  const candidate = {
    key: 'id',
    fields: [{source: 'id', label: 'Deal'}, {source: 'account', label: 'Account'}, {source: 'owner', label: 'Owner'}, {source: 'stage', label: 'Stage'}]
  };
  const diff = core.diffMappings({key: 'id', fields: CNX_A.fields}, candidate);
  diff.effectiveFields = candidate.fields;
  const affected = core.affectedOf(diff);
  const readers = joinReadersOf(index, 'cnx-a').filter(r => core.readerAffected(r, affected));
  assert.ok(readers.some(r => r.kind === 'formula' && r.target.field === 'Margin'));
  const replay = core.replayChange({
    object: CALC_OBJECT, diff, affected, readers,
    rows: [{id: 'D-1', owner: 'Priya Shah', stage: 'Negotiation'}],
    fields: ['id', 'account', 'owner', 'stage'],
    currentKeySource: 'id', keyLabel: 'Deal'
  });
  const formula = replay.results.find(r => r.reader.kind === 'formula');
  assert.equal(formula.verdict, 'fail');
  assert.match(formula.detail, /no longer produces “Amount”/);
});

test('replay: a working replacement keeps the join intact and shows the value drift; skills stay unknown', () => {
  const index = fixtureIndex();
  const candidate = {
    key: 'id',
    fields: [{source: 'id', label: 'Deal'}, {source: 'account', label: 'Account'},
      {source: 'sales_owner', label: 'Owner'}, {source: 'amount', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
  };
  const diff = core.diffMappings({key: 'id', fields: CNX_A.fields}, candidate);
  diff.effectiveFields = candidate.fields;
  const affected = core.affectedOf(diff);
  const readers = joinReadersOf(index, 'cnx-a').filter(r => core.readerAffected(r, affected));
  const replay = core.replayChange({
    object: JOIN_OBJECT, diff, affected, readers,
    rows: [{id: 'D-1', sales_owner: 'P. Shah', amount: '48000', stage: 'Negotiation'},
      {id: 'D-2', sales_owner: 'P. Shah', amount: '12000', stage: 'Renewal'},
      {id: 'D-3', sales_owner: 'L. Kim', amount: '9000', stage: 'Discovery'}],
    fields: ['id', 'account', 'sales_owner', 'amount', 'stage'],
    currentKeySource: 'id', keyLabel: 'Deal'
  });
  const joinCopy = replay.results.find(r => r.reader.kind === 'join-copy');
  assert.equal(joinCopy.verdict, 'pass');
  assert.match(joinCopy.detail, /replayed rows read a different value/);
  assert.ok(joinCopy.examples.some(line => /“Priya Shah” → “P. Shah”/.test(line)));
  const skill = replay.results.find(r => r.reader.kind === 'skill-mention');
  assert.equal(skill.verdict, 'unknown');
  assert.match(skill.detail, /cannot replay/);
  assert.equal(core.verdictOf(replay.results), 'unknown');
});

/* ------------------------------------------------- readConnectorSnapshot */

function memoryStorage(initial) {
  const data = new Map(Object.entries(initial || {}));
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: key => { data.delete(key); },
    dump: () => Object.fromEntries(data)
  };
}
function csvResponse(body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: true, status: 200,
    headers: {get: name => (String(name).toLowerCase() === 'content-type' ? 'text/csv' : null)},
    text: async () => text
  };
}
function snapshotStore(extra) {
  const connector = Object.assign({}, CNX_A, extra || {});
  return memoryStorage({
    [Canvas.core.STORAGE_KEY]: JSON.stringify({version: 1, connectors: [connector], memories: []})
  });
}
function fetchCalls() {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({url, options});
    return csvResponse(
      'id,account,owner,amount,stage\n' +
      'D-1,Northwind,Priya Shah,48000,Negotiation\n' +
      'D-2,Cobalt,Priya Shah,12000,Renewal\n' +
      'D-3,Harborline,Leo Kim,9000,Discovery\n');
  };
  return {fetch, calls};
}

test('readConnectorSnapshot: returns ok:true with the built source, capabilityId and a receipt keyed by the mapped label', async () => {
  const {fetch} = fetchCalls();
  const result = await Canvas.readConnectorSnapshot('cnx-a', {storage: snapshotStore(), fetch});
  assert.equal(result.ok, true);
  const source = result.source;
  assert.equal(source.capabilityId, 'cnx-a');
  assert.match(source.title, /^Open renewals · 3 rows/);
  assert.equal(source.readReceipt.keyField, 'Deal'); // the mapped label, not 'id'
  assert.equal(source.readReceipt.complete, true);
  assert.equal(source.readReceipt.shown, 3);
  assert.equal(source.readReceipt.total, 3);
  assert.ok(source.readReceipt.observedAt);
  assert.match(source.text, /^Deal,Account/); // the identity is the first column
  // Every column the response carries, for replacement candidates.
  assert.deepEqual(result.fields, ['id', 'account', 'owner', 'amount', 'stage']);
  assert.deepEqual(result.notes, []);
});

test('readConnectorSnapshot: a renamed identity label is reported as its label', async () => {
  const renamed = Object.assign({}, CNX_A, {
    fields: [{source: 'id', label: 'Deal ID'}, {source: 'account', label: 'Account'}, {source: 'owner', label: 'Owner'}]
  });
  const {fetch} = fetchCalls();
  const result = await Canvas.readConnectorSnapshot('cnx-a', {
    storage: snapshotStore({fields: renamed.fields}), fetch
  });
  assert.equal(result.source.readReceipt.keyField, 'Deal ID');
});

test('readConnectorSnapshot: missing mapped fields are reported, the receipt says incomplete', async () => {
  const {fetch} = fetchCalls();
  const result = await Canvas.readConnectorSnapshot('cnx-a', {
    storage: snapshotStore(), fetch,
  });
  // The fixture CSV carries every mapped field; drop one at the fetch level.
  const partialFetch = async () => csvResponse('id,account,owner\nD-1,Northwind,Priya Shah\nD-2,Cobalt,Priya Shah\nD-3,Harborline,Leo Kim\n');
  const partial = await Canvas.readConnectorSnapshot('cnx-a', {storage: snapshotStore(), fetch: partialFetch});
  assert.equal(partial.source.readReceipt.complete, false);
  assert.ok(partial.notes.some(note => note.kind === 'fields-missing' && /amount, stage/.test(note.message)));
});

test('readConnectorSnapshot: a broken identity or unknown id raises instead of returning less', async () => {
  const {fetch} = fetchCalls();
  // Identity value repeats: the read is refused.
  const dupeFetch = async () => csvResponse('id,account,owner\nD-1,a,x\nD-1,b,y\n');
  await assert.rejects(
    Canvas.readConnectorSnapshot('cnx-a', {storage: snapshotStore(), fetch: dupeFetch}),
    error => error.kind === 'duplicate-key' && /repeats/.test(error.message)
  );
  await assert.rejects(
    Canvas.readConnectorSnapshot('cnx-zz', {storage: snapshotStore(), fetch}),
    error => error.kind === 'unknown-source'
  );
  await assert.rejects(
    Canvas.readConnectorSnapshot('cnx-a', {storage: snapshotStore({disabled: true}), fetch}),
    error => error.kind === 'disabled' && /turned off/.test(error.message)
  );
  await assert.rejects(Canvas.readConnectorSnapshot('', {storage: snapshotStore(), fetch}), /saved source id/);
});

test('readConnectorSnapshot: re-reads the exact authorized resource only, and never consumes use-once', async () => {
  const {fetch, calls} = fetchCalls();
  const storage = snapshotStore({useOnce: true});
  await Canvas.readConnectorSnapshot('cnx-a', {storage, fetch});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://reports.example.test/open-renewals');
  assert.equal(calls[0].options.credentials, 'omit'); // anonymous read, like a run
  const after = JSON.parse(storage.dump()[Canvas.core.STORAGE_KEY]);
  assert.equal(after.connectors[0].useOnce, true); // a rehearsal is not a run
  assert.equal(after.connectors[0].disabled, false);
});

test('readConnectorSnapshot: the sandbox session travels only for the exact sandbox resource', async () => {
  const sandboxConnector = Object.assign({}, CNX_A, {
    id: 'cnx-sandbox', name: 'CRM sandbox', sandbox: true,
    url: 'https://workspace.example.test/api/crm-sandbox/deals'
  });
  const storage = memoryStorage({
    [Canvas.core.STORAGE_KEY]: JSON.stringify({version: 1, connectors: [sandboxConnector], memories: []})
  });
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({url, options});
    return csvResponse('id,account,owner\nD-1,a,x\n');
  };
  const result = await Canvas.readConnectorSnapshot('cnx-sandbox', {storage, fetch});
  assert.equal(calls[0].options.credentials, 'same-origin');
  assert.equal(result.source.readReceipt.keyField, 'Deal');
  // A non-sandbox address never gets the session even when the flag is set.
  const stray = Object.assign({}, sandboxConnector, {id: 'cnx-stray', url: 'https://other.example.test/deals'});
  const strayStorage = memoryStorage({
    [Canvas.core.STORAGE_KEY]: JSON.stringify({version: 1, connectors: [stray], memories: []})
  });
  await Canvas.readConnectorSnapshot('cnx-stray', {storage: strayStorage, fetch});
  assert.equal(calls[1].options.credentials, 'omit');
});

test('readConnectorSnapshot: a description-backed source resolves with the saved job, not the current question', async () => {
  const resolved = [];
  const canvasApi = {
    resolve: async ({task}) => {
      resolved.push(task);
      return null; // keep the entered address
    }
  };
  const described = Object.assign({}, CNX_A, {
    semantics: 'One row is an open deal, not yet booked.'
  });
  const storage = memoryStorage({
    [Canvas.core.STORAGE_KEY]: JSON.stringify({version: 1, connectors: [described], memories: []})
  });
  // A description is JSON; the resolver only runs on that path.
  const jsonFetch = async () => ({
    ok: true, status: 200,
    headers: {get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null)},
    text: async () => JSON.stringify([
      {id: 'D-1', account: 'Northwind', owner: 'Priya Shah', amount: 48000, stage: 'Negotiation'},
      {id: 'D-2', account: 'Cobalt', owner: 'Priya Shah', amount: 12000, stage: 'Renewal'},
      {id: 'D-3', account: 'Harborline', owner: 'Leo Kim', amount: 9000, stage: 'Discovery'}
    ])
  });
  await Canvas.readConnectorSnapshot('cnx-a', {storage, fetch: jsonFetch, canvasApi});
  assert.deepEqual(resolved, ['One row is an open deal, not yet booked.']);
});

/* --------------------------------------------- rehearseConnectorMapping */

function rehearseFetch(extraHeader, extraRows) {
  const header = extraHeader || 'id,account,owner,amount,stage';
  const rows = extraRows || [
    'D-1,Northwind,Priya Shah,48000,Negotiation',
    'D-2,Cobalt,Priya Shah,12000,Renewal',
    'D-3,Harborline,Leo Kim,9000,Discovery'
  ];
  return async () => csvResponse(header + '\n' + rows.join('\n') + '\n');
}

const CANDIDATE_REPLACE_OWNER = {
  key: 'id',
  fields: [{source: 'id', label: 'Deal'}, {source: 'account', label: 'Account'},
    {source: 'sales_owner', label: 'Owner'}, {source: 'amount', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
};

test('rehearseConnectorMapping: a valid replacement returns fields, raw rows, checks and a candidate receipt', async () => {
  const fetch = rehearseFetch('id,account,owner,sales_owner,amount,stage', [
    'D-1,Northwind,Priya Shah,P. Shah,48000,Negotiation',
    'D-2,Cobalt,Priya Shah,P. Shah,12000,Renewal',
    'D-3,Harborline,Leo Kim,L. Kim,9000,Discovery'
  ]);
  const result = await Canvas.rehearseConnectorMapping('cnx-a', CANDIDATE_REPLACE_OWNER,
    {storage: snapshotStore(), fetch});
  assert.equal(result.ok, true);
  assert.ok(result.fields.includes('sales_owner'));
  assert.ok(result.rows.some(row => row.sales_owner === 'P. Shah'));
  assert.ok(result.checks.every(check => check.verdict === 'pass'));
  assert.equal(result.source.readReceipt.keyField, 'Deal');
  // Type profiles measure the replaced label over the same rows: Owner was text
  // before and after, so no numeric claim is made.
  assert.deepEqual(Object.keys(result.profiles), ['sales_owner']);
  assert.equal(result.profiles.sales_owner.after.other, 3);
});

test('rehearseConnectorMapping: a duplicate identity is rejected even when the label looks right', async () => {
  // 'Deal' keeps its label; the underlying values repeat. The name is fine, the
  // identity is not.
  const fetch = rehearseFetch('id,account,owner,deal_ref,amount,stage', [
    'D-1,Northwind,Priya Shah,R-1,48000,Negotiation',
    'D-2,Cobalt,Priya Shah,R-1,12000,Renewal',
    'D-3,Harborline,Leo Kim,R-3,9000,Discovery'
  ]);
  const result = await Canvas.rehearseConnectorMapping('cnx-a', {
    key: 'deal_ref',
    fields: [{source: 'deal_ref', label: 'Deal'}, {source: 'account', label: 'Account'},
      {source: 'owner', label: 'Owner'}, {source: 'amount', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
  }, {storage: snapshotStore(), fetch});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'duplicate-key');
  assert.equal(result.checks[0].verdict, 'fail');
  assert.match(result.checks[0].detail, /repeats "R-1" in 2 current rows/);
});

test('rehearseConnectorMapping: an empty or missing identity is rejected', async () => {
  const fetch = rehearseFetch('id,account,owner,deal_ref,amount,stage', [
    'D-1,Northwind,Priya Shah,,48000,Negotiation',
    'D-2,Cobalt,Priya Shah,R-2,12000,Renewal',
    'D-3,Harborline,Leo Kim,R-3,9000,Discovery'
  ]);
  const result = await Canvas.rehearseConnectorMapping('cnx-a', {
    key: 'deal_ref',
    fields: [{source: 'deal_ref', label: 'Deal'}, {source: 'account', label: 'Account'},
      {source: 'owner', label: 'Owner'}, {source: 'amount', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
  }, {storage: snapshotStore(), fetch});
  assert.equal(result.ok, false);
  assert.match(result.checks[0].detail, /identity field "deal_ref" is empty/);
});

test('rehearseConnectorMapping: type drift is measured over every row of the fresh read', async () => {
  // 'Amount' is numeric in the saved rows; the candidate binds a text column.
  const fetch = rehearseFetch('id,account,owner,stage_note,amount,stage', [
    'D-1,Northwind,Priya Shah,Negotiation,48000,Negotiation',
    'D-2,Cobalt,Priya Shah,Renewal,12000,Renewal',
    'D-3,Harborline,Leo Kim,Discovery,9000,Discovery'
  ]);
  const result = await Canvas.rehearseConnectorMapping('cnx-a', {
    key: 'id',
    fields: [{source: 'id', label: 'Deal'}, {source: 'account', label: 'Account'},
      {source: 'owner', label: 'Owner'}, {source: 'stage_note', label: 'Amount'}, {source: 'stage', label: 'Stage'}]
  }, {storage: snapshotStore(), fetch});
  assert.equal(result.ok, true); // the fetch is fine; the check is the point
  assert.equal(result.profiles.stage_note.before.numeric, 3);
  assert.equal(result.profiles.stage_note.after.other, 3);
});

/* ------------------------------------------------- saveConnectionMapping */

test('saveConnectionMapping: an accepted mapping changes key and fields in storage and preserves everything else', () => {
  const connector = Object.assign({}, CNX_A, {
    useOnce: true, disabled: false,
    provenance: {descriptionUrl: 'https://api.example.test/description', operation: 'listDeals', resolvedAt: '2026-12-01T00:00:00.000Z'}
  });
  const storage = memoryStorage({
    [Canvas.core.STORAGE_KEY]: JSON.stringify({version: 1, connectors: [connector], memories: []})
  });
  const result = Canvas.saveConnectionMapping('cnx-a', {
    key: 'account',
    fields: [
      {source: 'account', label: 'Account'},
      {source: 'owner', label: 'Owner'},
      {source: 'amount', label: 'Amount'}
    ]
  }, {storage});
  assert.equal(result.ok, true, result.message);
  assert.equal(result.connector.key, 'account');
  // The definition an operator sees on reopen/reload is the accepted one.
  const reopened = JSON.parse(storage.dump()[Canvas.core.STORAGE_KEY]);
  const saved = reopened.connectors.find(entry => entry.id === 'cnx-a');
  assert.equal(saved.key, 'account');
  assert.deepEqual(saved.fields.map(f => f.source), ['account', 'owner', 'amount']);
  // Grants, handles and provenance survive the apply untouched.
  assert.equal(saved.useOnce, true);
  assert.deepEqual(saved.provenance, connector.provenance);
  assert.equal(saved.url, connector.url);
  assert.equal(saved.name, connector.name);
  assert.equal(saved.createdAt, connector.createdAt);
});

test('saveConnectionMapping: the sandbox grant and a local file handle survive an apply', () => {
  const sandboxConnector = Object.assign({}, CNX_A, {
    id: 'cnx-sandbox', name: 'CRM sandbox', sandbox: true,
    url: 'https://workspace.example.test/api/crm-sandbox/deals'
  });
  const fileConnector = Object.assign({}, CNX_A, {
    id: 'cnx-file', name: 'Local deals', kind: 'file', url: '',
    locator: 'fsrc-0123456789abcdef', fileName: 'deals.csv'
  });
  const storage = memoryStorage({
    [Canvas.core.STORAGE_KEY]: JSON.stringify({version: 1, connectors: [sandboxConnector, fileConnector], memories: []})
  });
  const sandboxResult = Canvas.saveConnectionMapping('cnx-sandbox', {
    key: 'owner', fields: [{source: 'owner', label: 'Owner'}, {source: 'amount', label: 'Amount'}]
  }, {storage});
  assert.equal(sandboxResult.ok, true, sandboxResult.message);
  const fileResult = Canvas.saveConnectionMapping('cnx-file', {
    key: 'account', fields: [{source: 'account', label: 'Account'}]
  }, {storage});
  assert.equal(fileResult.ok, true, fileResult.message);
  const saved = JSON.parse(storage.dump()[Canvas.core.STORAGE_KEY]);
  const sandbox = saved.connectors.find(entry => entry.id === 'cnx-sandbox');
  assert.equal(sandbox.sandbox, true); // the grant marker is preserved
  assert.equal(sandbox.url, 'https://workspace.example.test/api/crm-sandbox/deals');
  const file = saved.connectors.find(entry => entry.id === 'cnx-file');
  assert.equal(file.locator, 'fsrc-0123456789abcdef'); // the file handle is preserved
  assert.equal(file.fileName, 'deals.csv');
});

test('saveConnectionMapping: refusals return ok:false and leave the saved definition untouched', () => {
  const storage = snapshotStore();
  const before = storage.dump()[Canvas.core.STORAGE_KEY];
  const refused = [
    ['unknown id', Canvas.saveConnectionMapping('cnx-zz', {key: 'id', fields: [{source: 'id', label: 'Deal'}]}, {storage})],
    ['key outside the mapping', Canvas.saveConnectionMapping('cnx-a', {key: 'region', fields: [{source: 'id', label: 'Deal'}]}, {storage})],
    ['no fields', Canvas.saveConnectionMapping('cnx-a', {key: 'id', fields: []}, {storage})],
    ['no mapping', Canvas.saveConnectionMapping('cnx-a', null, {storage})]
  ];
  for (const [name, result] of refused) {
    assert.equal(result.ok, false, name);
    assert.ok(result.message, name + ' carries a reason');
  }
  assert.equal(storage.dump()[Canvas.core.STORAGE_KEY], before);
});

test('listConnectionMappings: the reviewed mapping list is the stored state, no fetch', () => {
  const result = Canvas.listConnectionMappings({storage: snapshotStore()});
  assert.equal(result.ok, true);
  assert.equal(result.mappings.length, 1);
  const mapping = result.mappings[0];
  assert.equal(mapping.id, 'cnx-a');
  assert.equal(mapping.keyLabel, 'Deal');
  assert.deepEqual(mapping.fields.map(f => f.source),
    ['id', 'account', 'owner', 'amount', 'stage']);
  assert.equal(mapping.sandbox, false);
});

test('mappingsEqual: the stale-stage compare is exact on fields and case-insensitive on names', () => {
  const a = {key: 'id', fields: [{source: 'id', label: 'Deal'}, {source: 'owner', label: 'Owner'}]};
  assert.equal(core.mappingsEqual(a, {key: 'id', fields: [{source: 'id', label: 'Deal'}, {source: 'owner', label: 'Owner'}]}), true);
  assert.equal(core.mappingsEqual(a, {key: 'ID', fields: [{source: 'ID', label: 'deal'}, {source: 'OWNER', label: 'owner'}]}), true);
  // Field order is what a run reads: swapped order is a different mapping.
  assert.equal(core.mappingsEqual(a, {key: 'id', fields: [{source: 'owner', label: 'Owner'}, {source: 'id', label: 'Deal'}]}), false);
  assert.equal(core.mappingsEqual(a, {key: 'owner', fields: [{source: 'id', label: 'Deal'}, {source: 'owner', label: 'Owner'}]}), false);
  assert.equal(core.mappingsEqual(a, {key: 'id', fields: [{source: 'id', label: 'Deal'}]}), false);
  assert.equal(core.mappingsEqual(a, null), false);
});

/* ------------------------------------------------- prepare read receipts

   Every source a run attaches is built by buildSource, so every one of them
   carries a read receipt: what was read, how much, and whether the read was
   complete — including the ordinary Ask path. */

function selectResponse(ids) {
  const body = JSON.stringify({ids});
  return {
    ok: true, status: 200,
    headers: {get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null)},
    text: async () => body,
    json: async () => ({ids})
  };
}

function prepareFetch(rowsText) {
  const csv = 'id,account,owner,amount,stage\n' + rowsText;
  return async url => {
    if (String(url).indexOf('/api/canvas/select') !== -1) {
      return selectResponse(['cnx-a']);
    }
    return csvResponse(csv);
  };
}

const FULL_ROWS = [
  'D-1,Northwind Logistics,Priya Shah,48000,Negotiation',
  'D-2,Cobalt Health,Priya Shah,12000,Renewal',
  'D-3,Harborline Foods,Leo Kim,9000,Discovery'
].join('\n');

const WIDE_ROWS = [
  'D-1,' + 'A'.repeat(120) + ',Priya Shah,48000,Negotiation',
  'D-2,' + 'B'.repeat(120) + ',Priya Shah,12000,Renewal',
  'D-3,' + 'C'.repeat(120) + ',Leo Kim,9000,Discovery'
].join('\n');

test('prepare: an ordinary Ask read attaches a source with a complete receipt', async () => {
  const result = await Canvas.prepare(
    {prompt: 'open renewals', skills: []},
    {storage: snapshotStore(), fetch: prepareFetch(FULL_ROWS)});
  const source = result.sources.find(entry => entry.capabilityId === 'cnx-a');
  assert.ok(source, 'the connector source was attached');
  assert.match(source.id, /^cnx-/); // the snapshot id is kept
  assert.equal(source.readReceipt.keyField, 'Deal');
  assert.equal(source.readReceipt.complete, true);
  assert.equal(source.readReceipt.shown, 3);
  assert.equal(source.readReceipt.total, 3);
  assert.ok(source.readReceipt.observedAt);
});

test('prepare: a budgeted read is partial and never truncates the last cell while claiming complete', async () => {
  // Leave only 300 characters of source text for this run: the header and one
  // 150-character row fit, the next row does not.
  const result = await Canvas.prepare(
    {prompt: 'open renewals', skills: [],
      reservedTextChars: Canvas.LIMITS.MAX_TOTAL_SOURCE_TEXT - 300},
    {storage: snapshotStore(), fetch: prepareFetch(WIDE_ROWS)});
  const source = result.sources.find(entry => entry.capabilityId === 'cnx-a');
  assert.ok(source, 'the row that fits is still attached');
  const receipt = source.readReceipt;
  assert.equal(receipt.complete, false);
  assert.equal(receipt.shown, 1);
  assert.equal(receipt.total, 3);
  assert.ok(result.notes.some(note => note.kind === 'truncated'));
  // The text never lost cells to the cap: every line is a whole row.
  const lines = source.text.split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'Deal,Account,Owner,Amount,Stage');
  assert.equal(lines[1].split(',').length, 5);
  assert.ok(lines[1].endsWith(',Negotiation'));
  assert.ok(source.text.length <= 300);
});

test('buildSource: an exact-fit budget keeps the whole last row and stays complete', () => {
  // Header 'Deal,Account,Owner,Amount,Stage' (31) + three rows, joined with
  // \n and no trailing newline: 31 + (1+52) + (1+42) + (1+43) = 171. A budget
  // of exactly 171 keeps every row; one character less drops the last row,
  // whole, and the receipt says incomplete.
  const checked = {
    fields: CNX_A.fields,
    total: 3,
    missingFields: [],
    rows: [
      {id: 'D-1', account: 'Northwind Logistics', owner: 'Priya Shah', amount: 48000, stage: 'Negotiation'},
      {id: 'D-2', account: 'Cobalt Health', owner: 'Priya Shah', amount: 12000, stage: 'Renewal'},
      {id: 'D-3', account: 'Harborline Foods', owner: 'Leo Kim', amount: 9000, stage: 'Discovery'}
    ]
  };
  const exact = Canvas.core.buildSource(CNX_A, checked, memoryStorage(), 171);
  assert.equal(exact.shown, 3);
  assert.equal(exact.source.text.length, 171);
  assert.ok(exact.source.text.endsWith(',Discovery'));
  assert.equal(exact.source.readReceipt.complete, true);
  assert.equal(exact.source.readReceipt.shown, 3);

  const tight = Canvas.core.buildSource(CNX_A, checked, memoryStorage(), 170);
  assert.equal(tight.shown, 2);
  assert.equal(tight.source.text.length, 31 + 1 + 52 + 1 + 42);
  assert.ok(tight.source.text.endsWith(',Renewal')); // the last row is whole
  assert.equal(tight.source.readReceipt.complete, false);
  assert.equal(tight.source.readReceipt.shown, 2);
  assert.equal(tight.source.readReceipt.total, 3);
});

test('prepare: at its own 200-character floor every row still fits and the read stays complete', async () => {
  // prepare refuses to read with less than 200 characters left; at exactly
  // that floor the 170-character body fits whole.
  const result = await Canvas.prepare(
    {prompt: 'open renewals', skills: [],
      reservedTextChars: Canvas.LIMITS.MAX_TOTAL_SOURCE_TEXT - 200},
    {storage: snapshotStore(), fetch: prepareFetch(FULL_ROWS)});
  const source = result.sources.find(entry => entry.capabilityId === 'cnx-a');
  assert.ok(source, 'the source was attached at the floor');
  assert.equal(source.readReceipt.complete, true);
  assert.equal(source.readReceipt.shown, 3);
  assert.equal(source.text.length, 171);
  assert.ok(source.text.endsWith(',Discovery'));
});

/* ------------------------------------------------------------ registration */

test('registration: the feature registers itself with the shared registry contract at load', () => {
  const registered = [];
  const {api} = loadClassic(featureSource, {
    CanvasInteractions: {register: spec => registered.push(spec)}
  });
  // The module registers itself during load, like the other feature modules.
  assert.equal(registered.length, 1);
  const spec = registered[0];
  assert.equal(spec.id, 'connector-rehearsal');
  assert.ok(typeof spec.available === 'function');
  assert.ok(typeof spec.render === 'function');
  assert.equal(spec.available({readConnections: () => []}), true);
  assert.equal(spec.available({}), false);
  assert.equal(spec.available(null), false);
  // An explicit second register call must not duplicate the interaction.
  assert.equal(api.register(), false);
  assert.equal(registered.length, 1);
});

test('registration: without the host registry the feature stays inert but testable', () => {
  const {api} = loadClassic(featureSource, {});
  assert.equal(api.register(), false);
  assert.equal(api.FEATURE_ID, 'connector-rehearsal');
});
