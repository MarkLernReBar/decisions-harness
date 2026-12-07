// Layout learning — focused tests. Run: node --test prototype/layout-learning.test.mjs
//
// Synthetic data only: two unrelated operator domains (renewals and shipments) so
// the module cannot lean on a fixture, plus a micro-DOM so the offer can be
// exercised without a browser. canvas-views.js is loaded as the real reference
// implementation of the preference store; the page loads it the same way.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const learningSource = readFileSync(new URL('./layout-learning.js', import.meta.url), 'utf8');
const viewsSource = readFileSync(new URL('./canvas-views.js', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Micro-DOM: only the small surface render() uses.
// ---------------------------------------------------------------------------

function fakeDocument() {
  const doc = {activeElement: null};
  function element(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      className: '',
      children: [],
      attributes: {},
      listeners: {},
      parentNode: null,
      hidden: false,
      set textContent(value) {
        this.children = [];
        this._text = value === null || value === undefined ? '' : String(value);
      },
      get textContent() {
        return (this._text || '') + this.children.map(child => child.textContent).join('');
      },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      setAttribute(name, value) {
        node.attributes[String(name)] = String(value);
        if (name === 'hidden') node.hidden = true;
      },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(node.attributes, String(name))
          ? node.attributes[String(name)]
          : null;
      },
      addEventListener(type, handler) {
        node.listeners[type] = (node.listeners[type] || []).concat([handler]);
      },
      click() {
        (node.listeners.click || []).forEach(handler => handler({}));
      },
      querySelector(selector) {
        const wanted = String(selector).replace(/^\./, '');
        return find(node, child => child.className === wanted);
      },
      focus() {
        node.focused = true;
        doc.activeElement = node;
      }
    };
    return node;
  }
  doc.createElement = tag => element(tag);
  doc.createElementNS = (_ns, tag) => element(tag);
  return doc;
}

function find(node, predicate) {
  if (!node) return null;
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const hit = find(child, predicate);
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------
// A window with the real canvas-views.js preference store and the module.
// ---------------------------------------------------------------------------

function memoryStorage(initial) {
  const data = new Map(Object.entries(initial || {}));
  const store = {
    writes: [],
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { store.writes.push(String(key)); data.set(String(key), String(value)); },
    removeItem: key => { store.writes.push('-' + String(key)); data.delete(String(key)); },
    dump: () => Object.fromEntries(data)
  };
  return store;
}

function load(initialStorage) {
  const storage = memoryStorage(initialStorage);
  const win = {localStorage: storage};
  const CanvasViews = new Function('window', 'document', viewsSource + '\nreturn window.CanvasViews;')(win, {});
  const Learning = new Function('window', learningSource + '\nreturn window.CanvasLayoutLearning;')(win);
  return {win, storage, CanvasViews, Learning};
}

const STORE_KEY = 'canvas-views.preferences.v1';

// ---------------------------------------------------------------------------
// Synthetic operators. Nothing here is special-cased by the module.
// ---------------------------------------------------------------------------

const RENEWAL_FIELDS = ['Customer', 'Stage', 'Owner', 'Amount'];
const RENEWAL_COLUMNS = [{field: 'Amount', kind: 'derived', basis: 'Calculated.'}];

function renewalObject(extra) {
  const object = {
    title: (extra && extra.title) || 'Open renewals',
    fields: RENEWAL_FIELDS.slice(),
    columns: RENEWAL_COLUMNS.map(column => Object.assign({}, column)),
    rows: [
      {cells: ['Acme Freight', 'Negotiation', 'Priya Shah', '48000'], sources: []},
      {cells: ['Cobalt Health', 'Renewal', 'Leo Kim', '12000'], sources: []}
    ],
    kind: 'table'
  };
  if (extra && extra.viewSpec) object.viewSpec = extra.viewSpec;
  return object;
}

const SHIPMENT_FIELDS = ['Carrier', 'Lane', 'Units', 'Late'];
const SHIPMENT_COLUMNS = [{field: 'Units', kind: 'derived'}];

function shipmentObject(extra) {
  const object = {
    title: (extra && extra.title) || 'Inbound shipments',
    fields: SHIPMENT_FIELDS.slice(),
    columns: SHIPMENT_COLUMNS.map(column => Object.assign({}, column)),
    rows: [
      {cells: ['Harborline', 'SEA-ORD', '640', 'yes'], sources: []},
      {cells: ['Northwind', 'LAX-DFW', '1250', 'no'], sources: []}
    ]
  };
  if (extra && extra.viewSpec) object.viewSpec = extra.viewSpec;
  return object;
}

function boardOf(field) {
  return {version: 1, kind: 'board', groupBy: field};
}

/* One saved result. `choices` is a list of revisions; only the ones marked as an
   explicit operator choice carry layoutChoice, which is what the host sets. */
function record(id, name, at, object, choices) {
  const revisions = (choices || []).map(choice => ({
    at: choice.at || at,
    prompt: choice.prompt || '',
    answer: '',
    citations: [],
    sources: [],
    object: choice.object || object,
    notes: [],
    edited: false,
    layoutChoice: choice.layoutChoice === true,
    // The real workspace stores the spec on the revision's object; some callers
    // also keep a revision-level copy. Both must be read.
    viewSpec: choice.viewSpec,
    object: choice.object || object
  }));
  return {
    id,
    name,
    createdAt: (choices && choices[0] && choices[0].at) || at,
    updatedAt: at,
    sources: [],
    turns: [],
    revisions,
    revisionIndex: Math.max(0, revisions.length - 1)
  };
}

// Two distinct results where the operator deliberately asked for the same board.
function renewalHistory() {
  return [
    record('rec-a2', 'Q4 renewal review', '2026-11-10T09:00:00.000Z', renewalObject(), [
      {at: '2026-11-10T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')}
    ]),
    record('rec-a1', 'Q3 renewal review', '2026-11-01T09:00:00.000Z', renewalObject(), [
      {at: '2026-11-01T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')}
    ])
  ];
}

const NEW_TABLE_AT = '2026-12-01T12:00:00.000Z';

// ---------------------------------------------------------------------------
// Contract and hygiene
// ---------------------------------------------------------------------------

test('exposes a classic-script namespace with no network or storage of its own', () => {
  const {Learning} = load();
  assert.equal(Learning.version, 1);
  assert.deepEqual(Learning.kinds, ['board', 'chart', 'explorer']);
  assert.equal(typeof Learning.suggest, 'function');
  assert.equal(typeof Learning.apply, 'function');
  assert.equal(typeof Learning.render, 'function');
  assert.equal(Learning.marker, 'layoutChoice');

  assert.equal(/\bfetch\s*\(/.test(learningSource), false, 'no fetch');
  assert.equal(/XMLHttpRequest/.test(learningSource), false, 'no XHR');
  assert.equal(/(?:global|window)\.localStorage|localStorage\.(?:set|get|remove)Item/.test(learningSource), false,
    'reads and writes no store of its own');
  assert.equal(/\bconsole\./.test(learningSource), false, 'no console output');
});

test('no synthetic field, record or domain name is baked into the module', () => {
  const words = ['Customer', 'Stage', 'Owner', 'Amount', 'Acme', 'Cobalt', 'Priya',
    'renewal', 'Renewals', 'Carrier', 'Lane', 'Units', 'Harborline', 'shipment'];
  words.forEach(word => {
    assert.equal(new RegExp(word, 'i').test(learningSource), false, 'found ' + word);
  });
});

test('a suggestion is only produced for a newer, compatible, unarranged result', () => {
  const {Learning} = load();
  const records = renewalHistory();
  const open = renewalObject();
  const suggestion = Learning.suggest(records, 'rec-new', open, {now: NEW_TABLE_AT});

  assert.ok(suggestion, 'the repeated layout is proposed');
  assert.equal(suggestion.kind, 'layout');
  assert.equal(suggestion.key, 'board|stage');
  assert.deepEqual(suggestion.spec, {version: 1, kind: 'board', groupBy: 'Stage'});
  assert.equal(suggestion.count, 2);
  assert.deepEqual(suggestion.evidence.map(item => item.name),
    ['Q4 renewal review', 'Q3 renewal review']);
  assert.equal(open.viewSpec, undefined, 'suggest never applies anything by itself');
});

test('one saved result, however many times it was rearranged, is not two choices', () => {
  const {Learning} = load();
  const repeated = record('rec-a1', 'Q3 renewal review', '2026-11-20T09:00:00.000Z', renewalObject(), [
    {at: '2026-11-01T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')},
    {at: '2026-11-05T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')},
    {at: '2026-11-20T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')}
  ]);
  const other = record('rec-b1', 'Inbound leads', '2026-11-10T09:00:00.000Z', {
    title: 'Inbound leads',
    fields: ['Company', 'Source', 'Score', 'Rep'],
    columns: [{field: 'Score', kind: 'derived'}],
    rows: [{cells: ['Cobalt Health', 'Web', '82', 'Leo Kim'], sources: []}]
  }, [{at: '2026-11-10T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Source')}]);

  assert.equal(Learning.suggest([repeated, other], 'rec-new', renewalObject(), {now: NEW_TABLE_AT}), null);
});

test('the persisted shape — spec on revision.object.viewSpec — is observed', () => {
  const {Learning} = load();
  const records = [
    record('rec-b2', 'Q4 renewal review', '2026-11-10T09:00:00.000Z',
      renewalObject({viewSpec: boardOf('Stage')}), [{at: '2026-11-10T09:00:00.000Z', layoutChoice: true}]),
    record('rec-b1', 'Q3 renewal review', '2026-11-01T09:00:00.000Z',
      renewalObject({viewSpec: boardOf('Stage')}), [{at: '2026-11-01T09:00:00.000Z', layoutChoice: true}])
  ];
  const suggestion = Learning.suggest(records, 'rec-new', renewalObject(), {now: NEW_TABLE_AT});
  assert.ok(suggestion, 'a revision that keeps its spec on the object still counts');
  assert.equal(suggestion.key, 'board|stage');
  assert.equal(suggestion.spec.groupBy, 'Stage');
});

test('a program-generated view without the explicit-choice marker is ignored', () => {
  const {Learning} = load();
  const records = renewalHistory().map(item => {
    item.revisions = item.revisions.map(revision => {
      const copy = Object.assign({}, revision);
      delete copy.layoutChoice;
      return copy;
    });
    return item;
  });
  assert.equal(Learning.suggest(records, 'rec-new', renewalObject(), {now: NEW_TABLE_AT}), null);
});

test('the saved result that supplied evidence is never offered its own layout again', () => {
  const {Learning} = load();
  const records = renewalHistory();
  const continued = renewalObject();
  assert.equal(Learning.suggest(records, 'rec-a2', continued, {now: NEW_TABLE_AT}), null);
});

test('a result that already carries a view is left alone', () => {
  const {Learning} = load();
  const open = renewalObject({viewSpec: boardOf('Stage')});
  assert.equal(Learning.suggest(renewalHistory(), 'rec-new', open, {now: NEW_TABLE_AT}), null);
});

test('a mismatched schema, a changed field kind, or an older result is ignored', () => {
  const {Learning} = load();

  const otherDomain = renewalObject();
  otherDomain.fields = ['Company', 'Source', 'Score', 'Rep'];
  otherDomain.columns = [{field: 'Score', kind: 'derived'}];
  assert.equal(Learning.suggest(renewalHistory(), 'rec-new', otherDomain, {now: NEW_TABLE_AT}), null);

  const derivedFlip = renewalObject();
  derivedFlip.columns = [];
  assert.equal(Learning.suggest(renewalHistory(), 'rec-new', derivedFlip, {now: NEW_TABLE_AT}), null,
    'Amount is derived in the evidence and sourced here');

  assert.equal(Learning.suggest(renewalHistory(), 'rec-new', renewalObject(), {now: '2026-10-01T00:00:00.000Z'}), null,
    'the open result is not newer than the evidence');
});

test('bound-mode compatibility still requires the fields the layout reads', () => {
  const {Learning} = load();
  const wider = record('rec-a3', 'Q2 renewal review', '2026-11-05T09:00:00.000Z', {
    title: 'Q2 renewal review',
    fields: RENEWAL_FIELDS.concat(['Region']),
    columns: RENEWAL_COLUMNS.map(column => Object.assign({}, column)).concat([{field: 'Region', kind: 'sourced'}]),
    rows: [{cells: ['Acme Freight', 'Negotiation', 'Priya Shah', '48000', 'West'], sources: []}]
  }, [{at: '2026-11-05T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')}]);
  const records = renewalHistory().concat([wider]);
  const open = renewalObject();

  assert.equal(Learning.suggest(records, 'rec-new', open, {now: NEW_TABLE_AT}), null,
    'default full field/kind match refuses a different schema');
  const bound = Learning.suggest(records, 'rec-new', open, {now: NEW_TABLE_AT, schemaMatch: 'bound'});
  assert.ok(bound, 'bound mode accepts the extra field the layout does not read');
  assert.equal(bound.count, 3);
});

test('a second domain proves the rule generalizes across jobs and field names', () => {
  const {Learning} = load();
  const records = [
    record('rec-s2', 'October lanes', '2026-11-12T09:00:00.000Z', shipmentObject(), [
      {at: '2026-11-12T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Lane')}
    ]),
    record('rec-s1', 'September lanes', '2026-11-02T09:00:00.000Z', shipmentObject(), [
      {at: '2026-11-02T09:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Lane')}
    ])
  ];
  const suggestion = Learning.suggest(records, 'rec-new', shipmentObject(), {now: NEW_TABLE_AT});
  assert.ok(suggestion);
  assert.equal(suggestion.key, 'board|lane');
  assert.match(suggestion.summary, /October lanes/);
  assert.match(suggestion.summary, /September lanes/);

  // Same field names with a different kind is a different schema, so nothing is offered.
  const retyped = shipmentObject();
  retyped.columns = [];
  assert.equal(Learning.suggest(records, 'rec-new', retyped, {now: NEW_TABLE_AT}), null);
});

test('malformed input is refused rather than thrown on', () => {
  const {Learning} = load();
  assert.equal(Learning.suggest([], 'x', null), null);
  assert.equal(Learning.suggest(null, 'x', renewalObject()), null);
  assert.equal(Learning.suggest([{id: 'a', revisions: 'nope'}, {id: 'b'}], 'new', renewalObject()), null);
  assert.deepEqual(Learning.apply(null, renewalObject()), {applied: false, saved: false, reason: 'There is no layout to apply.'});
  assert.deepEqual(Learning.apply({spec: boardOf('Stage')}, null),
    {applied: false, saved: false, reason: 'The open result is missing.'});

  const arranged = renewalObject({viewSpec: boardOf('Stage')});
  const refused = Learning.apply({spec: boardOf('Stage')}, arranged);
  assert.equal(refused.applied, false);
  assert.match(refused.reason, /already shows a view/);
});

// ---------------------------------------------------------------------------
// Approval, dismissal, reload
// ---------------------------------------------------------------------------

test('approval applies the layout, saves only the layout, and is remembered', () => {
  const {Learning, CanvasViews, storage} = load();
  const records = renewalHistory();
  const open = renewalObject();
  const suggestion = Learning.suggest(records, 'rec-new', open, {now: NEW_TABLE_AT});
  assert.ok(suggestion);

  const writesBefore = storage.writes.length;
  const rowsBefore = JSON.stringify(open.rows);
  const fieldsBefore = JSON.stringify(open.fields);
  const result = Learning.apply(suggestion, open);

  assert.equal(result.applied, true);
  assert.equal(result.saved, true);
  assert.deepEqual(open.viewSpec, {version: 1, kind: 'board', groupBy: 'Stage'});
  assert.equal(JSON.stringify(open.rows), rowsBefore, 'no row, cell or edit changes');
  assert.equal(JSON.stringify(open.fields), fieldsBefore, 'no field changes');
  // canvas-views.js probes the store with a temporary key; every other write is ours.
  const writes = storage.writes.slice(writesBefore).filter(key => key.replace(/^-/, '') !== '__canvas_views_probe__');
  assert.deepEqual(writes, [STORE_KEY], 'only the preference key is written');

  const stored = JSON.parse(storage.getItem(STORE_KEY));
  assert.equal(stored.items.length, 1);
  const saved = stored.items[0];
  assert.deepEqual(Object.keys(saved).sort(), ['fields', 'savedAt', 'signature', 'spec']);
  assert.deepEqual(saved.spec, {version: 1, kind: 'board', groupBy: 'Stage'});
  assert.deepEqual(saved.fields, [{name: 'Stage', kind: 'sourced'}]);
  const serialised = JSON.stringify(stored);
  ['Acme Freight', 'Cobalt Health', 'Priya Shah', '48000', '12000'].forEach(value => {
    assert.equal(serialised.includes(value), false, 'no cell value may be stored: ' + value);
  });

  // The preference now covers the shape, so a later matching result is not asked again.
  const laterNewer = Object.assign(renewalObject(), {createdAt: NEW_TABLE_AT, updatedAt: NEW_TABLE_AT});
  const nextRecords = records.concat([record('rec-new', 'Q1 renewal review', NEW_TABLE_AT, laterNewer, [
    {at: NEW_TABLE_AT, layoutChoice: true, viewSpec: boardOf('Stage')}
  ])]);
  assert.equal(Learning.suggest(nextRecords, 'rec-later', renewalObject(), {now: '2026-12-10T00:00:00.000Z'}), null);
  assert.ok(CanvasViews.preferenceFor(renewalObject()), 'the saved preference matches the shape');
  // The existing preferred() path is what applies it from now on, with no help here.
  assert.deepEqual(CanvasViews.preferred(renewalObject()), {version: 1, kind: 'board', groupBy: 'Stage'});
});

test('a result that is dismissed is not asked again, and reload keeps that decision', () => {
  const {Learning, storage} = load();
  const records = renewalHistory();
  const current = record('rec-new', 'Q1 renewal review', NEW_TABLE_AT, renewalObject(), [
    {at: NEW_TABLE_AT}
  ]);
  current.layoutDismissed = 'board|stage';

  const open = renewalObject();
  assert.equal(Learning.suggest(records.concat([current]), 'rec-new', open, {now: NEW_TABLE_AT}), null);
  assert.equal(storage.writes.filter(key => key === STORE_KEY).length, 0, 'dismissal is not a preference');

  // Reload: the same record, restored from storage, still refuses to nag.
  const restored = {
    id: 'rec-new',
    name: current.name,
    createdAt: current.createdAt,
    updatedAt: current.updatedAt,
    revisions: [{at: NEW_TABLE_AT, object: renewalObject(), viewSpec: undefined}],
    revisionIndex: 0,
    layoutDismissed: 'board|stage'
  };
  assert.equal(Learning.suggest(records.concat([restored]), 'rec-new', renewalObject(), {now: NEW_TABLE_AT}), null);

  // A different result with the same schema is still offered it.
  const fresh = record('rec-other', 'Q2 renewal review', NEW_TABLE_AT, renewalObject(), [{at: NEW_TABLE_AT}]);
  assert.ok(Learning.suggest(records.concat([fresh]), 'rec-other', renewalObject(), {now: NEW_TABLE_AT}));
});

test('render offers both choices, keeps values out of the DOM, and settles focus', () => {
  const {Learning, storage} = load();
  const records = renewalHistory();
  const open = renewalObject();
  const suggestion = Learning.suggest(records, 'rec-new', open, {now: NEW_TABLE_AT});
  const doc = fakeDocument();
  const returnFocus = {focus() { this.focused = true; }};
  const approved = [];
  const dismissed = [];

  const box = Learning.render(suggestion, {
    document: doc,
    object: open,
    returnFocus,
    onApprove: (_suggestion, result) => approved.push(result),
    onDismiss: item => dismissed.push(item.key)
  });

  assert.ok(box);
  assert.equal(box.getAttribute('role'), 'region');
  const shown = box.textContent;
  assert.match(shown, /Use the same layout here\?/);
  assert.match(shown, /Q4 renewal review/);
  assert.match(shown, /Q3 renewal review/);
  assert.equal(shown.includes('Acme Freight'), false);
  assert.equal(shown.includes('48000'), false);

  const use = find(box, node => node.className === 'lx-use');
  const notNow = find(box, node => node.className === 'lx-dismiss');
  assert.ok(use && notNow);
  assert.equal(doc.activeElement, null, 'nothing is focused unless the host asks');

  use.click();
  assert.equal(open.viewSpec.kind, 'board');
  assert.deepEqual(JSON.parse(storage.getItem(STORE_KEY)).items[0].fields, [{name: 'Stage', kind: 'sourced'}]);
  assert.equal(approved.length, 1);
  assert.equal(approved[0].saved, true);
  assert.equal(box.getAttribute('data-settled'), 'true');
  assert.equal(returnFocus.focused, true, 'focus is offered back to the content');
  // That container cannot take focus, so the outcome message receives it instead of
  // the button that just disappeared.
  assert.equal(doc.activeElement.className, 'lx-status');
  assert.match(box.textContent, /applied and saved/i);

  const second = Learning.render(suggestion, {
    document: doc,
    object: renewalObject(),
    onDismiss: item => dismissed.push(item.key)
  });
  find(second, node => node.className === 'lx-dismiss').click();
  assert.deepEqual(dismissed, ['board|stage']);
  assert.match(second.textContent, /Not offered again/i);

  // A detached offer cannot take focus, so render leaves it alone and the host
  // moves focus after appending it.
  doc.activeElement = null;
  const focusable = Learning.render(suggestion, {document: doc, object: renewalObject(), focus: true});
  assert.equal(doc.activeElement, null);
  assert.equal(Learning.focusOffer(focusable), true);
  assert.equal(doc.activeElement, find(focusable, node => node.className === 'lx-use'));
});

test('a browser without storage still applies the view and says it was not saved', () => {
  // The page's localStorage can be unavailable (private mode, quota, policy).
  const win = {};
  const CanvasViews = new Function('window', 'document', viewsSource + '\nreturn window.CanvasViews;')(win, {});
  const Learning = new Function('window', learningSource + '\nreturn window.CanvasLayoutLearning;')(win);
  assert.equal(CanvasViews, win.CanvasViews);
  const open = renewalObject();
  const suggestion = Learning.suggest(renewalHistory(), 'rec-new', open, {now: NEW_TABLE_AT});
  assert.ok(suggestion, 'evidence does not depend on the preference store');
  const result = Learning.apply(suggestion, open);
  assert.equal(result.applied, true);
  assert.equal(result.saved, false, 'nothing is claimed to be remembered');
  assert.equal(open.viewSpec.kind, 'board');
});

test('the newest repeated layout wins when two have the same evidence count', () => {
  const {Learning} = load();
  const records = [
    record('rec-1', 'Alpha review', '2026-11-02T00:00:00.000Z', renewalObject(), [
      {at: '2026-11-02T00:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')}
    ]),
    record('rec-2', 'Beta review', '2026-11-03T00:00:00.000Z', renewalObject(), [
      {at: '2026-11-03T00:00:00.000Z', layoutChoice: true, viewSpec: {version: 1, kind: 'explorer', columns: ['Customer', 'Amount'], facets: []}}
    ]),
    record('rec-3', 'Gamma review', '2026-11-08T00:00:00.000Z', renewalObject(), [
      {at: '2026-11-08T00:00:00.000Z', layoutChoice: true, viewSpec: {version: 1, kind: 'explorer', columns: ['Customer', 'Amount'], facets: []}}
    ]),
    record('rec-4', 'Delta review', '2026-11-04T00:00:00.000Z', renewalObject(), [
      {at: '2026-11-04T00:00:00.000Z', layoutChoice: true, viewSpec: boardOf('Stage')}
    ])
  ];
  const suggestion = Learning.suggest(records, 'rec-new', renewalObject(), {now: NEW_TABLE_AT});
  assert.equal(suggestion.key, 'explorer|customer,amount|');
  assert.deepEqual(suggestion.spec.columns, ['Customer', 'Amount']);
});

test('a layout is never learned from document or checklist views', () => {
  const {Learning} = load();
  const records = renewalHistory().map(item => {
    item.revisions[0].viewSpec = {version: 1, kind: 'document'};
    return item;
  });
  assert.equal(Learning.suggest(records, 'rec-new', renewalObject(), {now: NEW_TABLE_AT}), null);
});
