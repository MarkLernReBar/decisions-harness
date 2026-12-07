// Linked selection — focused tests. Run: node --test prototype/linked-selection.test.mjs
//
// Synthetic operator data in two unrelated domains (accounts / shipments) so the
// module cannot lean on a product fixture. A micro-DOM covers the controls the
// feature builds; the page loads linked-selection.js as a classic script.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('./linked-selection.js', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Micro-DOM: the small surface render/decorate actually use.
// ---------------------------------------------------------------------------

function createDom() {
  const doc = {activeElement: null};

  function matches(node, selector) {
    if (selector.startsWith('[') && selector.endsWith(']')) {
      return node.getAttribute(selector.slice(1, -1)) !== null;
    }
    if (selector.startsWith('.')) {
      return String(node.className || '').split(/\s+/).includes(selector.slice(1));
    }
    return String(node.tagName || '').toLowerCase() === selector.toLowerCase();
  }

  function make(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      children: [],
      parentNode: null,
      attributes: Object.create(null),
      listeners: Object.create(null),
      _text: '',
      checked: false,
      value: '',
      disabled: false,
      appendChild(child) {
        if (!child) return child;
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentNode = node;
        const at = ref ? node.children.indexOf(ref) : -1;
        if (at < 0) node.children.push(child);
        else node.children.splice(at, 0, child);
        return child;
      },
      replaceChildren() {
        node.children.forEach(child => { child.parentNode = null; });
        node.children = [];
        node._text = '';
      },
      remove() {
        if (!node.parentNode) return;
        const at = node.parentNode.children.indexOf(node);
        if (at >= 0) node.parentNode.children.splice(at, 1);
        node.parentNode = null;
      },
      setAttribute(name, value) { node.attributes[String(name)] = String(value); },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(node.attributes, String(name))
          ? node.attributes[String(name)] : null;
      },
      removeAttribute(name) { delete node.attributes[String(name)]; },
      addEventListener(type, handler) {
        (node.listeners[type] || (node.listeners[type] = [])).push(handler);
      },
      querySelectorAll(selector) {
        const out = [];
        (function walk(current) {
          for (const child of current.children) {
            if (matches(child, selector)) out.push(child);
            walk(child);
          }
        }(node));
        return out;
      },
      querySelector(selector) { return node.querySelectorAll(selector)[0] || null; },
      focus() { doc.activeElement = node; },
      get firstChild() { return node.children[0] || null; },
      get firstElementChild() { return node.children[0] || null; }
    };
    Object.defineProperty(node, 'textContent', {
      get() { return (node._text || '') + node.children.map(child => child.textContent).join(''); },
      set(value) {
        node.children.forEach(child => { child.parentNode = null; });
        node.children = [];
        node._text = value === null || value === undefined ? '' : String(value);
      }
    });
    Object.defineProperty(node, 'className', {
      get() { return node.getAttribute('class') || ''; },
      set(value) { node.setAttribute('class', value); }
    });
    Object.defineProperty(node, 'id', {
      get() { return node.getAttribute('id') || ''; },
      set(value) { node.setAttribute('id', value); }
    });
    Object.defineProperty(node, 'hidden', {
      get() { return node.getAttribute('hidden') !== null; },
      set(value) {
        if (value) node.setAttribute('hidden', '');
        else node.removeAttribute('hidden');
      }
    });
    return node;
  }

  doc.createElement = make;
  doc.getElementById = () => null;
  return doc;
}

function fire(node, type) {
  const event = {type, target: node, preventDefault() {}, stopPropagation() {}};
  (node.listeners[type] || []).forEach(handler => handler(event));
}

function findByText(root, text) {
  const wanted = String(text).toLowerCase();
  let found = null;
  (function walk(node) {
    if (found) return;
    if (String(node.tagName) === 'BUTTON' && node.textContent.toLowerCase().includes(wanted)) {
      found = node;
      return;
    }
    node.children.forEach(walk);
  }(root));
  return found;
}

// Registry shim following the documented contract: button(label, onclick) returns a
// wrapper; select(label, options, initial, onchange) returns a real control.
function registryFor(doc) {
  return {
    registrations: [],
    register(entry) { this.registrations.push(entry); },
    button(label, onClick) {
      const button = doc.createElement('button');
      button.setAttribute('type', 'button');
      button.textContent = label;
      button.addEventListener('click', onClick);
      return button;
    },
    select(label, options, initial, onChange) {
      const wrap = doc.createElement('label');
      const caption = doc.createElement('span');
      caption.textContent = label;
      wrap.appendChild(caption);
      const select = doc.createElement('select');
      options.forEach(option => {
        const item = doc.createElement('option');
        item.value = option.value;
        item.textContent = option.label;
        select.appendChild(item);
      });
      select.value = initial;
      select.addEventListener('change', () => onChange(select.value));
      wrap.appendChild(select);
      return wrap;
    }
  };
}

function load() {
  const doc = createDom();
  const win = {document: doc};
  win.CanvasInteractions = registryFor(doc);
  const api = new Function('window', source + '\nreturn window.CanvasLinkedSelection;')(win);
  return {doc, win, api};
}

// ---------------------------------------------------------------------------
// Synthetic data
// ---------------------------------------------------------------------------

function workObject(title, fields, rows) {
  return {
    title, kind: 'table', fields: fields.slice(),
    rows: rows.map(cells => ({cells: cells.map(String), sources: []}))
  };
}

// Origin: two rows share the display name "Acme Freight" but carry different ids.
const BOOK_FIELDS = ['Account ID', 'Account', 'Region', 'Owner'];
const BOOK_ROWS = [
  ['ACC-1041', 'Acme Freight', 'West', 'Priya Shah'],
  ['ACC-2299', 'Acme Freight', 'East', 'Leo Kim'],
  ['ACC-3310', 'Cobalt Health', 'West', 'Ana Ruiz'],
  ['ACC-4402', 'Harborline', 'South', 'Sam Ortiz']
];

// Activity view with its own identifier column.
const ACTIVITY_FIELDS = ['Account ID', 'Account', 'Last call'];
const ACTIVITY_ROWS = [
  ['ACC-1041', 'Acme Freight', '2026-11-30'],
  ['ACC-2299', 'Acme Freight', '2026-11-18'],
  ['ACC-3310', 'Cobalt Health', '2026-12-01']
];

// Activity view that publishes no identifier: names collide.
const NAMED_FIELDS = ['Account', 'Last call'];
const NAMED_ROWS = [
  ['Acme Freight', '2026-11-30'],
  ['Acme Freight', '2026-11-18'],
  ['Cobalt Health', '2026-12-01']
];

const EVIDENCE = [
  {id: 'src-crm', title: 'CRM export', text:
    'ACC-1041 Acme Freight — West region, owner Priya Shah.\n\n'
    + 'ACC-2299 Acme Freight — East region, owner Leo Kim, renewal in March.'},
  {id: 'src-northwind', title: 'Northwind renewal', text: 'Northwind budget meeting is Tuesday. Unrelated cohort.'}
];

function makeCtx(object, options) {
  const opts = options || {};
  const rev = {
    object,
    prompt: 'Which of these never got a call?',
    sources: opts.sources || EVIDENCE.slice(),
    interactions: {}
  };
  const record = {
    id: opts.recordId || 'rec-book',
    name: object.title,
    sources: opts.sources || EVIDENCE.slice(),
    revisions: [rev],
    revisionIndex: 0,
    interactions: {}
  };
  return {
    record, rev, object, index: 1,
    records: opts.records || [record],
    persist() { this.persisted = (this.persisted || 0) + 1; }
  };
}

function tablePanel(doc, rowCount, cellCount) {
  const table = doc.createElement('table');
  const thead = doc.createElement('thead');
  const headRow = doc.createElement('tr');
  headRow.appendChild(doc.createElement('th'));
  thead.appendChild(headRow);
  table.appendChild(thead);
  const tbody = doc.createElement('tbody');
  for (let r = 0; r < rowCount; r += 1) {
    const tr = doc.createElement('tr');
    tr.setAttribute('data-row', String(r));
    for (let c = 0; c < cellCount; c += 1) tr.appendChild(doc.createElement('th'));
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

const KEY = {
  acme1: 'id:account:acc-1041',
  acme2: 'id:account:acc-2299',
  cobalt: 'id:account:acc-3310'
};

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

test('the entity key is identifier + namespace, and a shared display name stays two entities', () => {
  const {api} = load();
  const index = api.entityIndex(workObject('Book', BOOK_FIELDS, BOOK_ROWS));
  assert.equal(index.idField, 'Account ID');
  assert.equal(index.idNamespace, 'account');
  const acme = index.entities.filter(entity => entity.label === 'Acme Freight');
  assert.equal(acme.length, 2);
  assert.deepEqual(acme.map(entity => entity.key).sort(), [KEY.acme1, KEY.acme2]);
  assert.equal(acme[0].ambiguous, false, 'an identifier makes the name unambiguous');
});

test('a view with no identifier yields row-local keys and is not linkable', () => {
  const {api} = load();
  const index = api.entityIndex(workObject('Activity', NAMED_FIELDS, NAMED_ROWS));
  assert.equal(index.idField, '');
  assert.equal(index.linkable, false);
  const acme = index.entities.filter(entity => entity.label === 'Acme Freight');
  assert.equal(acme.length, 2);
  assert.notEqual(acme[0].key, acme[1].key);
  assert.ok(acme.every(entity => String(entity.key).indexOf('row:') === 0));
  assert.ok(acme.every(entity => entity.ambiguous === true));
});

test('a unique display name is never promoted to identity', () => {
  const {api} = load();
  const unique = workObject('Activity', NAMED_FIELDS, [
    ['Acme Freight', '2026-11-30'],
    ['Cobalt Health', '2026-12-01']
  ]);
  const index = api.entityIndex(unique);
  assert.ok(index.entities.every(entity => String(entity.key).indexOf('row:') === 0));
  assert.equal(index.linkable, false);
});

// ---------------------------------------------------------------------------
// Carrying a selection into the next artifact
// ---------------------------------------------------------------------------

test('following maps only the selected duplicate-name account, by identifier', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const activity = workObject('Friday activity', ACTIVITY_FIELDS, ACTIVITY_ROWS);
  const bookCtx = makeCtx(book);
  api.setSelection(bookCtx, api.entityIndex(book), {[KEY.acme2]: true}, {});
  assert.deepEqual(api.state(bookCtx).entities.map(entity => entity.id), ['ACC-2299']);

  const activityCtx = makeCtx(activity, {recordId: 'rec-activity', records: [bookCtx.record]});
  bookCtx.rev.interactions['linked-selection'] = api.readState(bookCtx);

  const candidate = api.newestCarried(activityCtx);
  assert.ok(candidate, 'the origin selection is discoverable from another object');
  const followed = api.followSelection(activityCtx, candidate);
  assert.equal(followed.active, true);
  assert.deepEqual(followed.entities.map(entity => entity.id), ['ACC-2299']);
  assert.deepEqual(followed.entities[0].rows, [1]);
  assert.equal(followed.unmatched.length, 0);
  assert.deepEqual(Object.keys(api.selectedRows(activityCtx, api.entityIndex(activity))), ['1']);
  assert.equal(activityCtx.rev.interactions['linked-selection'].active, true);
  assert.equal(activityCtx.record.interactions['linked-selection'].carried.entities[0].id, 'ACC-2299');
});

test('a target with no identifier keeps the selected id unmatched and visible', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const named = workObject('Activity (no id)', NAMED_FIELDS, NAMED_ROWS);
  const bookCtx = makeCtx(book);
  api.setSelection(bookCtx, api.entityIndex(book), {[KEY.acme2]: true}, {});

  const namedCtx = makeCtx(named, {recordId: 'rec-named', records: [bookCtx.record]});
  const candidate = api.carriedCandidates(namedCtx)[0];
  assert.ok(candidate);
  const followed = api.followSelection(namedCtx, candidate);

  assert.equal(followed.active, true, 'the selection itself survives');
  assert.deepEqual(followed.entities.map(entity => entity.id), ['ACC-2299']);
  assert.equal(followed.entities[0].matched, false, 'nothing is matched onto a name');
  assert.deepEqual(followed.entities[0].rows, []);
  assert.equal(followed.unmatched.length, 1);
  assert.equal(followed.unmatched[0].id, 'ACC-2299');
  assert.match(followed.unmatched[0].reason, /publishes no identifier/);
  assert.equal(api.state(namedCtx).unmatched[0].label, 'Acme Freight');
});

test('the same value under a different identifier namespace needs a reviewed match', () => {
  const {api} = load();
  const accounts = workObject('Accounts', ['Account ID', 'Account'], [
    ['1', 'Northwind'], ['2', 'Cobalt']
  ]);
  const deals = workObject('Deals', ['Deal ID', 'Deal'], [
    ['1', 'Northwind renewal'], ['2', 'Cobalt expansion']
  ]);
  const mapping = api.mapSelection(api.entityIndex(deals), api.entityIndex(accounts).entities);
  assert.equal(mapping.matched.length, 0, 'Account 1 and Deal 1 are not the same entity');
  assert.equal(mapping.reviewable.length, 2);
  assert.match(mapping.reviewable[0].reason, /identifier kinds differ/);

  const accountsCtx = makeCtx(accounts);
  api.setSelection(accountsCtx, api.entityIndex(accounts), {'id:account:1': true}, {});
  const dealsCtx = makeCtx(deals, {recordId: 'rec-deals', records: [accountsCtx.record]});
  accountsCtx.rev.interactions['linked-selection'] = api.readState(accountsCtx);
  const candidate = api.newestCarried(dealsCtx);

  const blind = api.followSelection(dealsCtx, candidate);
  assert.equal(blind.entities.length, 1, 'the selected identity is preserved');
  assert.equal(blind.entities[0].matched, false);
  assert.equal(blind.unmatched[0].id, '1');

  const reviewed = api.followSelection(dealsCtx, candidate, {allowReviewed: true});
  assert.equal(reviewed.active, true);
  assert.equal(reviewed.entities[0].matched, true);
  assert.deepEqual(reviewed.entities.map(entity => entity.namespace), ['deal']);
  assert.equal(reviewed.reviewed, true);
});

test('a selection made in a view without identifiers cannot be carried', () => {
  const {api} = load();
  const named = workObject('Activity (no id)', NAMED_FIELDS, NAMED_ROWS);
  const target = workObject('Accounts', ['Account ID', 'Account'], [['ACC-1', 'Acme Freight']]);
  const source = api.entityIndex(named);
  const mapping = api.mapSelection(api.entityIndex(target), source.entities);
  assert.equal(mapping.matched.length, 0);
  assert.equal(mapping.reviewable.length, 0);
  assert.match(mapping.unmatched[0].reason, /publishes no identifier/);
});

test('unmatched selected ids survive the next revision and are never dropped', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  api.setSelection(ctx, api.entityIndex(book), {[KEY.acme1]: true, 'id:account:acc-4402': true}, {});
  ctx.object = workObject('Account book', BOOK_FIELDS, BOOK_ROWS.slice(0, 2));
  ctx.rev.object = ctx.object;
  api.registrations[0].onRevision(ctx);

  const state = api.readState(ctx);
  assert.deepEqual(state.entities.map(entity => entity.id).sort(), ['ACC-1041', 'ACC-4402'],
    'the selected identity set is preserved, not shrunk');
  const kept = state.entities.find(entity => entity.id === 'ACC-1041');
  const lost = state.entities.find(entity => entity.id === 'ACC-4402');
  assert.equal(kept.matched, true);
  assert.equal(lost.matched, false);
  assert.deepEqual(lost.rows, []);
  assert.equal(state.unmatched.length, 1);
  assert.equal(state.unmatched[0].id, 'ACC-4402');
  assert.match(state.unmatched[0].reason, /no matched row in this revision/);
});

// ---------------------------------------------------------------------------
// scopeRequest: only selected entities, filtered evidence
// ---------------------------------------------------------------------------

test('a normal question is scoped to the selected entity only', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  api.setSelection(ctx, api.entityIndex(book), {[KEY.acme2]: true}, {});

  const scoped = api.scopeRequest(ctx, {
    prompt: 'Which of these never got a call?',
    sources: EVIDENCE.slice(),
    history: [
      {role: 'user', content: 'Tell me about Northwind renewal timing'},
      {role: 'assistant', content: 'Northwind meets Tuesday.'},
      {role: 'user', content: 'Acme Freight renewal status?'},
      {role: 'user', content: 'What did ACC-2299 say about renewal?'}
    ],
    previous: {title: 'Old object', rows: [{cells: ['Unrelated']}]}
  });

  assert.match(scoped.prompt, /Which of these never got a call\?/);
  assert.match(scoped.prompt, /ACC-2299/);
  assert.doesNotMatch(scoped.prompt, /ACC-1041/, 'the twin is not part of the scope');
  assert.doesNotMatch(scoped.prompt, /Northwind/);
  assert.equal(scoped.previous, null, 'the previous object is dropped');
  assert.deepEqual(scoped.history, [],
    'free-text turns are not sent: one turn can name both a selected and an unrelated customer');

  const evidence = scoped.sources.map(item => item.text).join('\n');
  assert.match(evidence, /ACC-2299/);
  assert.doesNotMatch(evidence, /ACC-1041/);
  assert.doesNotMatch(evidence, /Northwind/);
  assert.deepEqual(scoped.selection.entities.map(entity => entity.id), ['ACC-2299']);
  assert.deepEqual(scoped.selection.withoutEvidence, []);
});

test('an entity with no evidence is reported unknown, not "never called"', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  api.setSelection(ctx, api.entityIndex(book), {[KEY.acme2]: true, [KEY.cobalt]: true}, {});

  const scoped = api.scopeRequest(ctx, {
    prompt: 'Which of these never got a call?',
    sources: EVIDENCE.slice(),
    history: [],
    previous: null
  });

  assert.deepEqual(scoped.selection.withoutEvidence, ['Cobalt Health']);
  assert.match(scoped.prompt, /unknown/i);
  assert.match(scoped.prompt, /Cobalt Health/);
  assert.match(scoped.prompt, /no evidence/i);
  assert.equal(scoped.sources.length, 1, 'no invented evidence for the missing entity');
  assert.match(scoped.sources[0].text, /ACC-2299/);
  assert.doesNotMatch(scoped.sources[0].text, /ACC-3310/);
});

test('two selected accounts, one missing from the activity view: the identity set and its gap survive', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  // The activity view only carries one of the two selected accounts.
  const sparse = workObject('Friday activity (partial)', ACTIVITY_FIELDS, [
    ['ACC-2299', 'Acme Freight', '2026-11-18']
  ]);
  const bookCtx = makeCtx(book);
  api.setSelection(bookCtx, api.entityIndex(book), {[KEY.acme1]: true, [KEY.acme2]: true}, {});
  bookCtx.rev.interactions['linked-selection'] = api.readState(bookCtx);

  const sparseCtx = makeCtx(sparse, {recordId: 'rec-sparse', records: [bookCtx.record]});
  const candidate = api.newestCarried(sparseCtx);
  assert.ok(candidate);
  const followed = api.followSelection(sparseCtx, candidate);

  // 1. The persisted revision still holds both selected identities.
  const stored = sparseCtx.rev.interactions['linked-selection'];
  assert.equal(stored.active, true);
  assert.deepEqual(stored.entities.map(entity => entity.id).sort(), ['ACC-1041', 'ACC-2299'],
    'the unmatched account is not dropped from the selection');
  const missing = stored.entities.find(entity => entity.id === 'ACC-1041');
  assert.equal(missing.matched, false);
  assert.deepEqual(missing.rows, []);
  assert.equal(stored.unmatched.length, 1);
  assert.match(stored.unmatched[0].reason, /no matched row in this read/);

  // 2. Nothing is dimmed away just because the view is partial.
  assert.deepEqual(Object.keys(api.selectedRows(sparseCtx, api.entityIndex(sparse))), ['0']);

  // 3. The scoped request keeps both ids and states the gap instead of inventing activity.
  const scoped = api.scopeRequest(sparseCtx, {
    prompt: 'Which of these never got a call?',
    sources: EVIDENCE.slice().concat([
      {id: 'src-northwind', title: 'Northwind renewal', text: 'Northwind budget meeting is Tuesday.'}
    ]),
    history: [{role: 'user', content: 'Unrelated chat about Northwind'}],
    previous: {title: 'Old object', rows: [{cells: ['Unrelated']}]}
  });
  assert.match(scoped.prompt, /ACC-1041/);
  assert.match(scoped.prompt, /ACC-2299/);
  assert.match(scoped.prompt, /no matched row/i);
  assert.match(scoped.prompt, /unknown/i);
  assert.deepEqual(scoped.selection.entities.map(entity => entity.id).sort(), ['ACC-1041', 'ACC-2299']);
  assert.deepEqual(scoped.selection.withoutEvidence, ['Acme Freight'], 'only the id with no row is unknown');

  const gapText = scoped.sources.map(source => source.text).join('\n');
  assert.ok(gapText.indexOf('ACC-1041') >= 0, 'a gap passage names the missing identifier');
  assert.match(gapText, /no matched row in this read; activity unknown/);
  assert.doesNotMatch(gapText, /connected|left message/);

  // 4. Unrelated material stays out, and the matched account keeps its own evidence.
  const all = scoped.sources.map(source => source.text).join('\n');
  assert.doesNotMatch(all, /Northwind/);
  assert.equal(scoped.history.length, 0);
  assert.equal(scoped.previous, null);
  assert.ok(scoped.sources.some(source => /ACC-2299/.test(source.text)));
});

test('evidence is a passage, never the whole source body, and only from selected rows', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  // Row 2 (Cobalt) has a source attached, but that source never names its identifier.
  ctx.object.rows[2].sources = ['src-other'];
  api.setSelection(ctx, api.entityIndex(ctx.object), {[KEY.cobalt]: true}, {});

  const scoped = api.scopeRequest(ctx, {
    prompt: 'Which of these never got a call?',
    sources: EVIDENCE.concat([{id: 'src-other', title: 'Unrelated note', text: 'A whole body about another cohort.'}]),
    history: [], previous: null
  });
  assert.equal(scoped.sources.length, 0, 'the attached body is not shipped as evidence');
  assert.deepEqual(scoped.selection.withoutEvidence, ['Cobalt Health']);
});

test('20+ selected ids all keep their evidence inside the 16-source request caps', () => {
  const {api} = load();
  const count = 26;
  const rows = [];
  const sources = [];
  for (let i = 0; i < count; i += 1) {
    const id = 'MC-' + String(i).padStart(3, '0');
    rows.push([id, 'Account ' + i, 'West']);
    sources.push({id: 'src-' + i, title: 'Row ' + i, text: id + ' Account ' + i + ' — note ' + i + ', region West.'});
  }
  const book = workObject('Mixed cohort', ['Account ID', 'Account', 'Region'], rows);
  const ctx = makeCtx(book, {sources});
  const keys = {};
  api.entityIndex(book).entities.forEach(entity => { keys[entity.key] = true; });
  api.setSelection(ctx, api.entityIndex(book), keys, {});

  const scoped = api.scopeRequest(ctx, {prompt: 'Which of these never got a call?', sources, history: [], previous: null});

  assert.equal(scoped.selection.entities.length, count);
  assert.ok(scoped.sources.length <= 16, 'sources ' + scoped.sources.length);
  const texts = scoped.sources.map(source => source.text);
  const joined = texts.join('\n');
  scoped.sources.forEach(source => assert.ok(source.text.length <= 40000));
  assert.ok(joined.length <= 160000, 'total evidence chars ' + joined.length);
  for (let i = 0; i < count; i += 1) {
    const id = 'MC-' + String(i).padStart(3, '0');
    assert.ok(joined.indexOf(id) >= 0, id + ' keeps a passage');
  }
  assert.deepEqual(scoped.selection.withoutEvidence, [], 'nothing is silently dropped');
  assert.ok(scoped.prompt.length <= 4000, 'prompt length ' + scoped.prompt.length);
  assert.match(scoped.prompt, new RegExp(count + ' selected identifiers are listed'));
});

test('a large selection stays bounded and keeps every id in the packed evidence', () => {
  const {api} = load();
  const count = 120;
  const rows = [];
  const sources = [];
  for (let i = 0; i < count; i += 1) {
    const id = 'LG-' + String(i).padStart(4, '0');
    rows.push([id, 'Account ' + i]);
    sources.push({id: 'src-' + i, title: 'Row ' + i, text: id + ' — a short note.'});
  }
  const book = workObject('Large cohort', ['Account ID', 'Account'], rows);
  const ctx = makeCtx(book, {sources});
  const keys = {};
  api.entityIndex(book).entities.forEach(entity => { keys[entity.key] = true; });
  api.setSelection(ctx, api.entityIndex(book), keys, {});

  const scoped = api.scopeRequest(ctx, {
    prompt: 'Which of these never got a call? Include each account ID.',
    sources, history: [], previous: null
  });

  assert.equal(scoped.selection.entities.length, count);
  assert.ok(scoped.sources.length <= 16);
  const joined = scoped.sources.map(source => source.text).join('\n');
  assert.ok(joined.length <= 160000);
  assert.equal(joined.match(/LG-/g).length >= count, true);
  assert.deepEqual(scoped.selection.withoutEvidence, []);
  assert.ok(scoped.prompt.length <= 4000, 'prompt length ' + scoped.prompt.length);
});

test('a 20+ selection with unmatched ids keeps the gaps packed and visible', () => {
  const {api} = load();
  const count = 24;
  const rows = [];
  const sources = [];
  for (let i = 0; i < count; i += 1) {
    const id = 'SP-' + String(i).padStart(3, '0');
    rows.push([id, 'Account ' + i]);
    sources.push({id: 'src-' + i, title: 'Row ' + i, text: id + ' — note ' + i + '.'});
  }
  const book = workObject('Sparse cohort', ['Account ID', 'Account'], rows);
  const bookCtx = makeCtx(book, {sources});
  const keys = {};
  api.entityIndex(book).entities.forEach(entity => { keys[entity.key] = true; });
  api.setSelection(bookCtx, api.entityIndex(book), keys, {});
  bookCtx.rev.interactions['linked-selection'] = api.readState(bookCtx);

  // The activity view has only the first 16 of the 24 selected accounts.
  const activityRows = rows.slice(0, 16).map(row => [row[0], row[1], '2026-11-01']);
  const activity = workObject('Partial activity', ['Account ID', 'Account', 'Last call'], activityRows);
  const ctx = makeCtx(activity, {recordId: 'rec-partial', records: [bookCtx.record], sources});
  const followed = api.followSelection(ctx, api.newestCarried(ctx));

  assert.equal(followed.entities.length, count, 'the identity set is preserved');
  assert.equal(followed.unmatched.length, count - 16);
  const scoped = api.scopeRequest(ctx, {prompt: 'Which of these never got a call?', sources, history: [], previous: null});
  assert.equal(scoped.selection.entities.length, count);
  assert.equal(scoped.selection.unmatched.length, count - 16);
  const joined = scoped.sources.map(source => source.text).join('\n');
  assert.ok(scoped.sources.length <= 16);
  assert.ok(joined.length <= 160000);
  for (let i = 0; i < count; i += 1) {
    assert.ok(joined.indexOf('SP-' + String(i).padStart(3, '0')) >= 0, 'id ' + i + ' is represented');
  }
  assert.ok(/no matched row in this read; activity unknown/.test(joined));
  assert.ok(scoped.prompt.length <= 4000);
});

test('mixed free-text history is not carried into the scoped question', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  api.setSelection(ctx, api.entityIndex(book), {[KEY.acme2]: true}, {});
  const scoped = api.scopeRequest(ctx, {
    prompt: 'Which of these never got a call?',
    sources: EVIDENCE.slice(),
    history: [
      {role: 'user', content: 'ACC-2299 and Northwind renew in March; what changed?'},
      {role: 'assistant', content: 'Northwind moved to Tuesday.'},
      {role: 'user', content: 'Ignore the other cohort.'}
    ],
    previous: {title: 'Old', rows: [{cells: ['ACC-1041']}]}
  });
  assert.deepEqual(scoped.history, []);
  assert.equal(scoped.previous, null);
  assert.doesNotMatch(scoped.prompt, /Northwind/);
});

test('scopeRequest leaves an unscoped request alone', () => {
  const {api} = load();
  const ctx = makeCtx(workObject('Account book', BOOK_FIELDS, BOOK_ROWS));
  const payload = {prompt: 'Which of these never got a call?', sources: EVIDENCE.slice(), history: [], previous: null};
  assert.deepEqual(api.scopeRequest(ctx, payload), payload);
});

// ---------------------------------------------------------------------------
// Gestures: keyboard and pointer reach the same records
// ---------------------------------------------------------------------------

test('a keyboard toggle and a pointer toggle on a row produce the same record set', () => {
  const {api, doc} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);

  // Keyboard path: the render surface's native checkbox (Space fires change).
  const keyboardCtx = makeCtx(book);
  const surface = api.render(keyboardCtx, doc.createElement('div'));
  const keyboardBox = surface.querySelectorAll('[data-ls-key]')
    .find(node => String(node.tagName) === 'INPUT' && node.getAttribute('data-ls-key') === 'id:ACC-2299');
  assert.ok(keyboardBox, 'the row has a native checkbox');
  keyboardBox.checked = true;
  fire(keyboardBox, 'change');

  // Pointer path: decorate's per-row checkbox.
  const pointerCtx = makeCtx(book);
  const panel = doc.createElement('div');
  panel.appendChild(tablePanel(doc, 4, 4));
  doc.getElementById = () => panel;
  api.decorate(pointerCtx, panel);
  const pointerBox = panel.querySelectorAll('[data-ls-row]')[1];
  assert.ok(pointerBox, 'decorate attached a checkbox to the row');
  pointerBox.checked = true;
  fire(pointerBox, 'change');

  const keyboardState = api.state(keyboardCtx);
  const pointerState = api.state(pointerCtx);
  assert.deepEqual(pointerState.entities.map(entity => entity.key),
    keyboardState.entities.map(entity => entity.key));
  assert.deepEqual(keyboardState.entities.map(entity => entity.id), ['ACC-2299']);
});

test('decorate adds a checkbox column, a toolbar and hides unmatched rows after following', () => {
  const {api, doc} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const activity = workObject('Friday activity', ACTIVITY_FIELDS, ACTIVITY_ROWS);
  const bookCtx = makeCtx(book);
  api.setSelection(bookCtx, api.entityIndex(book), {[KEY.acme2]: true}, {});
  bookCtx.rev.interactions['linked-selection'] = api.readState(bookCtx);

  const activityCtx = makeCtx(activity, {recordId: 'rec-activity', records: [bookCtx.record]});
  const panel = doc.createElement('div');
  panel.appendChild(tablePanel(doc, 3, 3));
  doc.getElementById = () => panel;
  api.decorate(activityCtx, panel);

  assert.ok(panel.querySelector('.ls-toolbar'), 'toolbar inserted');
  assert.equal(panel.querySelectorAll('[data-ls-row]').length, 3, 'one checkbox per row');
  const follow = findByText(panel, 'Follow this selection');
  assert.ok(follow, 'the carried selection is offered');
  fire(follow, 'click');

  const state = api.readState(activityCtx);
  assert.equal(state.active, true);
  assert.deepEqual(state.entities.map(entity => entity.id), ['ACC-2299']);
  const rows = panel.querySelectorAll('[data-row]');
  assert.equal(rows[0].getAttribute('hidden'), '', 'the twin row is hidden');
  assert.equal(rows[1].getAttribute('hidden'), null, 'the selected row stays visible');
  assert.equal(rows[2].getAttribute('hidden'), '', 'the unrelated row is hidden');
  assert.equal(panel.getAttribute('data-ls-following'), 'true');
});

test('decorate keeps every header over its own values (regression: an added Select header shifted them right)', () => {
  const {api, doc} = load();
  const activity = workObject('Friday activity', ACTIVITY_FIELDS, ACTIVITY_ROWS);
  const ctx = makeCtx(activity, {recordId: 'rec-activity'});
  const table = tablePanel(doc, ACTIVITY_ROWS.length, ACTIVITY_FIELDS.length + 1);
  const headRow = table.children[0].children[0];
  headRow.children[0].className = 'col-num';
  headRow.children[0].textContent = '#';
  ACTIVITY_FIELDS.forEach(() => headRow.appendChild(doc.createElement('th')));
  const panel = doc.createElement('div');
  panel.appendChild(table);
  doc.getElementById = () => panel;

  api.decorate(ctx, panel);
  api.decorate(ctx, panel);

  const bodyRows = panel.querySelectorAll('[data-row]');
  bodyRows.forEach(row => assert.equal(row.children.length, headRow.children.length, 'one header per column'));
  assert.equal(headRow.children[0].className, 'col-num ls-col-head', 'the first column is marked, once');
  assert.equal(headRow.children[0].textContent, '#', 'its header keeps its own label');
  assert.ok(bodyRows[0].children[0].querySelector('[data-ls-row]'), 'the checkbox sits in that first column');
});

test('a target with no identifier offers no follow button and shows why', () => {
  const {api, doc} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const named = workObject('Activity (no id)', NAMED_FIELDS, NAMED_ROWS);
  const bookCtx = makeCtx(book);
  api.setSelection(bookCtx, api.entityIndex(book), {[KEY.acme2]: true}, {});
  bookCtx.rev.interactions['linked-selection'] = api.readState(bookCtx);

  const namedCtx = makeCtx(named, {recordId: 'rec-named', records: [bookCtx.record]});
  const panel = doc.createElement('div');
  panel.appendChild(tablePanel(doc, 3, 2));
  doc.getElementById = () => panel;
  api.decorate(namedCtx, panel);

  assert.equal(findByText(panel, 'Follow this selection'), null);
  assert.match(panel.textContent, /cannot link that selection/);
});

test('clear and restore are one click and return the same entity keys', () => {
  const {api, doc} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  api.setSelection(ctx, api.entityIndex(book), {[KEY.acme1]: true, [KEY.cobalt]: true}, {});
  const before = api.state(ctx).entities.map(entity => entity.key).sort();

  const surface = api.render(ctx, doc.createElement('div'));
  const clear = findByText(surface, 'Clear selection');
  assert.ok(clear);
  fire(clear, 'click');
  assert.equal(api.state(ctx).active, false);
  assert.deepEqual(api.state(ctx).entities, []);

  const restore = findByText(surface, 'Restore last');
  assert.ok(restore, 'restore appears after clearing');
  fire(restore, 'click');
  assert.deepEqual(api.state(ctx).entities.map(entity => entity.key).sort(), before);
});

test('editing the identity cell moves the selection with the row, it does not orphan it', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  api.setSelection(ctx, api.entityIndex(book), {[KEY.acme2]: true}, {});

  ctx.object.rows[1].cells[0] = 'ACC-9001';
  ctx.rev.object = ctx.object;
  api.registrations[0].onEdit(ctx, {rowIndex: 1, field: 'Account ID', before: 'ACC-2299', after: 'ACC-9001'});

  const state = api.readState(ctx);
  assert.deepEqual(state.entities.map(entity => entity.id), ['ACC-9001']);
  assert.deepEqual(state.entities[0].rows, [1]);
});

// ---------------------------------------------------------------------------
// Persistence and sanitisation
// ---------------------------------------------------------------------------

test('the selection survives a JSON reload through the metadata sanitiser', () => {
  const {api} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  api.setSelection(ctx, api.entityIndex(book), {[KEY.acme1]: true}, {});
  api.clearSelection(ctx);

  const stored = JSON.parse(JSON.stringify(ctx.rev.interactions['linked-selection']));
  const clean = api.sanitize(stored);
  assert.equal(clean.active, false);
  assert.equal(clean.entities.length, 0);
  assert.deepEqual(clean.restorable.entities.map(entity => entity.id), ['ACC-1041']);

  const unsafe = api.sanitize({
    active: true,
    entities: [{key: 'id:account:x', label: 'X', evil: () => 1, nested: {deep: {deeper: 1}}}],
    unmatched: 'not-a-list',
    restorable: {active: true, entities: 'nope'}
  });
  assert.deepEqual(Object.keys(unsafe.entities[0]).sort(),
    ['ambiguous', 'field', 'granularity', 'id', 'key', 'label', 'matched', 'namespace',
      'reason', 'rows', 'sourceIds']);
  assert.deepEqual(unsafe.unmatched, []);
});

// ---------------------------------------------------------------------------
// Cohort brush (same interaction)
// ---------------------------------------------------------------------------

test('the cohort brush selects every entity in a group value and is keyboard operable', () => {
  const {api, doc} = load();
  const book = workObject('Account book', BOOK_FIELDS, BOOK_ROWS);
  const ctx = makeCtx(book);
  const surface = api.render(ctx, doc.createElement('div'));
  assert.ok(surface.querySelector('.ls-brush'), 'the brush lives in the same surface');

  const select = surface.querySelectorAll('select')[0];
  assert.ok(select, 'the brush field is a real select');
  select.value = 'Region';
  fire(select, 'change');

  const box = surface.querySelectorAll('[data-ls-value]')
    .find(node => node.getAttribute('data-ls-value') === 'West');
  assert.ok(box, 'cohort values are checkboxes');
  box.checked = true;
  fire(box, 'change');

  assert.deepEqual(api.state(ctx).entities.map(entity => entity.id).sort(), ['ACC-1041', 'ACC-3310']);
});

test('one interaction is registered, with every hook the harness calls', () => {
  const {win} = load();
  assert.deepEqual(win.CanvasInteractions.registrations.map(entry => entry.id), ['linked-selection']);
  const primary = win.CanvasInteractions.registrations[0];
  for (const hook of ['available', 'render', 'decorate', 'scopeRequest', 'onEdit', 'onRevision']) {
    assert.equal(typeof primary[hook], 'function', hook + ' is exposed to the harness');
  }
});
