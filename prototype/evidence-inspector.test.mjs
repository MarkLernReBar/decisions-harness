// Evidence inspector — focused tests. Run: node --test prototype/evidence-inspector.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const Inspector = require('./evidence-inspector.js');
const {core} = require('./canvas-library.js');
const read = body => Inspector.readTable(body, core);

// Evidence cells exactly as relational-work.mjs wrote them in a real run on the local service.
const L401 = 'crm-queue.csv line 2: Lead ID L-401 · Account Copper Finch · Assigned owner Ren · Age hours 18 · engagement.csv line 2: Lead ID: L-401, Activity: Outbound call, Status: Completed · Covered — criterion 7: Otherwise mark Covered Evidence: Lead ID L-401; Account Copper Finch; Assigned owner Ren; Age hours 18. · Decided “Covered” from the supplied records.';
const L402 = 'crm-queue.csv line 3: Lead ID L-402 · Account Blue Quarry · Assigned owner Kai · Age hours 20 · “engagement.csv”: no matching record · Follow up — criterion 6: If an owned lead is older than 12 hours and has no completed outbound call in engagement, mark Follow up Evidence: Lead ID L-402; Account Blue Quarry; Assigned owner Kai; Age hours 20. · Decided “Follow up” from the supplied records.';
const FIELDS = ['Lead ID', 'Account', 'Assigned owner', 'Age hours', 'Label', 'Evidence'];

const CRM = 'Lead ID,Account,Assigned owner,Age hours\nL-401,Copper Finch,Ren,18\nL-402,Blue Quarry,Kai,20\nL-403,Indigo Glass,Mira,19\n';
const ENGAGEMENT = 'Lead ID,Activity,Status\nL-401,Outbound call,Completed\nL-403,Outbound call,Scheduled\n';
const SOURCES = {
  'crm-queue': {id: 'crm-queue', title: 'crm-queue.csv', text: CRM},
  engagement: {id: 'engagement', title: 'engagement.csv', text: ENGAGEMENT},
  'rel-1': {id: 'rel-1', title: 'L-401 · crm-queue.csv + engagement.csv', text: L401, parentId: 'crm-queue'},
  'rel-2': {id: 'rel-2', title: 'L-402 · crm-queue.csv + engagement.csv', text: L402, parentId: 'crm-queue'}
};
const lookup = id => SOURCES[id] || null;

function leadObject(labels) {
  return {
    title: 'Lead Assignment and Follow-up Status',
    fields: FIELDS,
    decisionFields: {record: 'Lead ID', outcome: 'Label'},
    columns: FIELDS.map(field => ({field, kind: field === 'Evidence' ? 'narrative' : field === 'Label' ? 'derived' : 'sourced'})),
    rows: labels.map((label, index) => ({cells: ['L-' + (401 + index), 'Account ' + index, 'Ren', '18', label, ''], sources: []}))
  };
}

test('a decided row: label, numbered criterion, the operator\'s sentence and the cited fields', () => {
  const parsed = Inspector.parseEvidence(L401, FIELDS);
  assert.equal(parsed.basis, 'decided');
  assert.equal(parsed.label, 'Covered');
  assert.equal(parsed.criterion, 7);
  assert.equal(parsed.rule, 'Otherwise mark Covered');
  assert.deepEqual(parsed.cited, ['lead id', 'account', 'assigned owner', 'age hours']);
  assert.deepEqual(parsed.absent, []);
});

test('a file the record was looked up in but not found is named as absent', () => {
  const parsed = Inspector.parseEvidence(L402, FIELDS);
  assert.deepEqual(parsed.absent, ['engagement.csv']);
  assert.equal(parsed.criterion, 6);
  assert.match(parsed.rule, /^If an owned lead is older than 12 hours/);
});

test('undecided, against-a-label and plain reasons read without a criterion number', () => {
  const undecided = Inspector.parseEvidence('a.csv line 4: Lead ID L-9 · No catalog label was supported by the supplied evidence. Read: Lead ID L-9; Age hours 3. · Left undecided: the supplied records do not establish an outcome.', FIELDS);
  assert.equal(undecided.basis, 'undecided');
  assert.equal(undecided.rule, 'No catalog label was supported by the supplied evidence.');
  assert.equal(undecided.criterion, null);
  assert.deepEqual(undecided.cited, ['lead id', 'age hours']);

  const against = Inspector.parseEvidence('a.csv line 2: Lead ID L-1 · Follow up — the record does not meet Assign: an owner is assigned Evidence: Assigned owner Kai. · Decided “Follow up” from the supplied records.', FIELDS);
  assert.equal(against.label, 'Follow up');
  assert.equal(against.rule, 'the record does not meet Assign: an owner is assigned');
  assert.equal(against.criterion, null);
  assert.deepEqual(against.cited, ['assigned owner']);

  const plain = Inspector.parseEvidence('a.csv line 2: Lead ID L-1 · Covered — decided from the supplied record. Evidence: Lead ID L-1. · Decided “Covered” from the supplied records.', FIELDS);
  assert.equal(plain.rule, '', 'no sentence is invented when the run gives none');
});

test('a cited value holding " · " does not cut the reason short', () => {
  const parsed = Inspector.parseEvidence('a.csv line 2: Lead ID L-1 · Covered — criterion 2: mark Covered Evidence: Account North · East; Lead ID L-1. · Decided “Covered” from the supplied records.', FIELDS);
  assert.equal(parsed.criterion, 2);
  assert.equal(parsed.rule, 'mark Covered');
  assert.deepEqual(parsed.cited, ['account', 'lead id']);
});

test('a row without a decision has no reason, and a value with a dash is not mistaken for one', () => {
  const parsed = Inspector.parseEvidence('a.csv line 2: Lead ID L-1 · Account Acme — West · “b.csv”: no matching record', FIELDS);
  assert.equal(parsed.rule, '');
  assert.equal(parsed.label, '');
  assert.equal(parsed.basis, '');
  assert.deepEqual(parsed.absent, ['b.csv']);
  assert.deepEqual(Inspector.parseEvidence('', FIELDS), {basis: '', label: '', criterion: null, rule: '', cited: [], absent: []});
});

test('receipts are the record\'s own lines, read from the attached tables with the shared CSV reader', () => {
  const receipts = Inspector.receiptsFor({field: 'Lead ID', value: 'L-402'}, [SOURCES['crm-queue'], SOURCES.engagement, SOURCES['rel-2']], read);
  assert.equal(receipts.length, 1, 'engagement.csv has no L-402 line; the prose excerpt is not a table');
  assert.deepEqual(receipts[0], {
    id: 'crm-queue', title: 'crm-queue.csv', line: 3,
    pairs: [['Lead ID', 'L-402'], ['Account', 'Blue Quarry'], ['Assigned owner', 'Kai'], ['Age hours', '20']]
  });
  assert.deepEqual(Inspector.receiptsFor({field: 'Lead ID', value: ''}, [SOURCES['crm-queue']], read), [], 'no key, no receipt');
  assert.deepEqual(Inspector.receiptsFor({field: 'Lead ID', value: 'l-402'}, [SOURCES['crm-queue']], read), [], 'exact match only');
});

test('summarize puts the decision, its criterion, the receipts and the absent file together', () => {
  const object = leadObject(['Covered', 'Follow up']);
  object.rows[1] = {cells: ['L-402', 'Blue Quarry', 'Kai', '20', 'Follow up', L402], sources: ['crm-queue', 'rel-2']};
  const summary = Inspector.summarize(object, object.rows[1], lookup, read);
  assert.deepEqual(summary.record, {field: 'Lead ID', value: 'L-402'});
  assert.deepEqual(summary.outcome, {field: 'Label', value: 'Follow up'});
  assert.equal(summary.basis, 'decided');
  assert.equal(summary.criterion, 6);
  assert.deepEqual(summary.receipts.map(receipt => receipt.title + ':' + receipt.line), ['crm-queue.csv:3']);
  assert.deepEqual(summary.absent, ['engagement.csv']);
  assert.equal(Inspector.summarize({fields: FIELDS, rows: object.rows}, object.rows[1], lookup, read), null,
    'an object that does not name its decision fields gets no decision summary');
});

test('an outcome the operator edited says so, and names what the run had decided (regression: it read as the run\'s own)', () => {
  const object = leadObject(['Covered']);
  object.rows[0] = {cells: ['L-401', 'Copper Finch', 'Ren', '18', 'Follow up', L401], sources: ['crm-queue', 'engagement', 'rel-1'], editedFields: ['Label']};
  const summary = Inspector.summarize(object, object.rows[0], lookup, read);
  assert.equal(summary.basis, 'edited');
  assert.equal(summary.label, 'Covered');
  const doc = makeDocument();
  const node = Inspector.render(doc, summary);
  assert.equal(find(node, n => n.className === 'ei-basis').textContent, 'edited by you · the run decided “Covered”');
  assert.equal(find(node, n => n.className === 'ei-verdict').textContent, 'Follow up');
});

test('render draws the decision, the criterion, cited fields marked, and an amber absent receipt', () => {
  const object = leadObject(['Covered', 'Follow up']);
  object.rows[1] = {cells: ['L-402', 'Blue Quarry', 'Kai', '20', 'Follow up', L402], sources: ['crm-queue', 'rel-2']};
  const doc = makeDocument();
  const node = Inspector.render(doc, Inspector.summarize(object, object.rows[1], lookup, read));
  assert.equal(find(node, n => n.className === 'ei-rule-k').textContent, 'Criterion 6 of your request');
  const kinds = all(node, n => n.className === 'ei-receipt').map(n => n.getAttribute('data-kind'));
  assert.deepEqual(kinds, ['source', 'absent']);
  const cited = all(node, n => n.className === 'ei-kv' && n.getAttribute('data-cited') === 'true').map(n => n.getAttribute('data-field'));
  assert.deepEqual(cited, ['Lead ID', 'Account', 'Assigned owner', 'Age hours']);
  assert.equal(find(node, n => n.className === 'ei-absent').textContent, 'No matching record for Lead ID L-402.');
  assert.equal(find(node, n => n.className === 'ei-line').textContent, 'Line 3');
  assert.ok(find(node, n => n.className === 'ei-legend'));

  const undecided = Inspector.render(doc, {record: {field: 'Lead ID', value: 'L-9'}, outcome: {field: 'Label', value: ''},
    basis: 'undecided', label: '', criterion: null, rule: '', cited: [], receipts: [], absent: []});
  const verdict = find(undecided, n => n.className === 'ei-verdict');
  assert.equal(verdict.textContent, 'Undecided');
  assert.equal(verdict.getAttribute('data-undecided'), '');
  assert.equal(find(undecided, n => n.className === 'ei-receipts'), null, 'nothing to show is not drawn as an empty list');
});

test('N steps to the next row with the same decision, in on-screen order, and wraps', () => {
  const object = leadObject(['Covered', 'Follow up', 'Follow up', 'Assign', 'Covered', 'Follow up']);
  const order = [0, 1, 2, 3, 4, 5];
  assert.equal(Inspector.nextWithSame(object, order, 1), 2);
  assert.equal(Inspector.nextWithSame(object, order, 2), 5);
  assert.equal(Inspector.nextWithSame(object, order, 5), 1, 'wraps to the first match');
  assert.equal(Inspector.nextWithSame(object, order, 3), -1, 'the only Assign has no next');
  assert.equal(Inspector.nextWithSame(object, [4, 2, 0], 0), 4, 'a sorted or filtered view decides the order');
  assert.equal(Inspector.nextWithSame(object, order, 9), -1);
  assert.equal(Inspector.nextWithSame({fields: FIELDS, rows: object.rows}, order, 0), -1, 'no decision fields, no N');
  assert.equal(Inspector.outcomeOf(object, 3), 'Assign');
});

test('a record is named by its key and its name, else by what it has, never by nothing', () => {
  const object = leadObject(['Covered', 'Follow up']);
  object.rows[1] = {cells: ['L-402', 'Blue Quarry', 'Kai', '20', 'Follow up', L402], sources: ['crm-queue', 'rel-2']};
  assert.equal(Inspector.recordLabel(object, 1), 'L-402 · Blue Quarry');
  // Without decision fields the key is an id-like column.
  const plain = {fields: ['Ticket ID', 'Customer', 'Status'], rows: [{cells: ['T-7', '', 'Open'], sources: []}]};
  assert.equal(Inspector.recordLabel(plain, 0), 'T-7');
  const named = {fields: ['Company name', 'Stage'], rows: [{cells: ['Harbor Pine', 'Won'], sources: []}]};
  assert.equal(Inspector.recordLabel(named, 0), 'Harbor Pine');
  const bare = {fields: ['Note', 'When'], rows: [{cells: ['', 'Tuesday'], sources: []}, {cells: ['', ''], sources: []}]};
  assert.equal(Inspector.recordLabel(bare, 0), 'Tuesday', 'the first filled cell');
  assert.equal(Inspector.recordLabel(bare, 1), 'Row 2');
  const long = {fields: ['Name'], rows: [{cells: ['x'.repeat(300)], sources: []}]};
  assert.equal(Inspector.recordLabel(long, 0).length, 120, 'fits the 120-character source title the service accepts');
});

test('a question about one record carries that record, its own source lines and nothing else', () => {
  const object = leadObject(['Covered', 'Follow up']);
  object.rows[1] = {cells: ['L-402', 'Blue Quarry', '', '20', 'Follow up', L402], sources: ['crm-queue', 'rel-2']};
  const summary = Inspector.summarize(object, object.rows[1], lookup, read);
  const excerpt = Inspector.recordExcerpt(object, 1, summary);
  assert.deepEqual(excerpt.split('\n'), [
    'Lead ID: L-402', 'Account: Blue Quarry', 'Assigned owner: —', 'Age hours: 20', 'Label: Follow up', 'Evidence: ' + L402,
    'crm-queue.csv', 'Line 3 · Lead ID: L-402 · Account: Blue Quarry · Assigned owner: Kai · Age hours: 20'
  ]);
  const scope = {label: Inspector.recordLabel(object, 1), text: excerpt};
  const body = Inspector.recordQuestion(scope, '  Why does it need follow-up?  ');
  assert.deepEqual(Object.keys(body), ['prompt', 'sources', 'history', 'previous']);
  assert.match(body.prompt, /^Regarding L-402 · Blue Quarry: Why does it need follow-up\?\n\nAnswer from the attached record and its evidence only\./);
  assert.deepEqual(body.sources, [{id: 'selected-record', title: 'L-402 · Blue Quarry', text: excerpt}]);
  assert.deepEqual(body.history, []);
  assert.equal(body.previous, null);
});

test('a question about one record that cannot be sent that way says why', () => {
  const scope = {label: 'L-402 · Blue Quarry', text: 'Lead ID: L-402'};
  assert.throws(() => Inspector.recordQuestion(scope, '   '), /Write a question about L-402 · Blue Quarry first\./);
  assert.throws(() => Inspector.recordQuestion(scope, 'Compare it with all leads'), /asks about more than L-402 · Blue Quarry/);
  const body = Inspector.recordQuestion(scope, 'y'.repeat(3600));
  assert.ok(body.prompt.length <= 4000, 'a question that fits is sent');
  assert.throws(() => Inspector.recordQuestion(scope, 'y'.repeat(3800)), /Shorten it by \d+ characters\./,
    'the service refuses prompts over 4000 characters, so the page says by how much first');
});

// Counts what the CSV reader parses, so a test can tell a cache hit from a fresh read.
function countingCore() {
  const counter = {parsed: 0};
  counter.core = {...core, parseCsvRecords(...args) { counter.parsed += 1; return core.parseCsvRecords(...args); }};
  return counter;
}

test('a redraw of the materials list reads every attachment from the cache, however many are attached', () => {
  // Review finding: the cache held 8 tables, so with 9 or more attached every redraw parsed them all again.
  const counter = countingCore();
  const bodies = Array.from({length: 12}, (_, i) => `Cache lead,Owner\nL-${900 + i},Ren\n`);
  bodies.forEach(body => assert.ok(Inspector.readTable(body, counter.core)));
  assert.equal(counter.parsed, 12);
  bodies.forEach(body => Inspector.readTable(body, counter.core));
  assert.equal(counter.parsed, 12, 'the second pass parses nothing');
});

test('the table cache is bounded: the attachment read longest ago is parsed again', () => {
  const counter = countingCore();
  const oldest = 'Bound lead,Owner\nL-1,Ren\n';
  Inspector.readTable(oldest, counter.core);
  for (let i = 0; i < 64; i += 1) Inspector.readTable(`Bound lead,Owner\nL-${100 + i},Kai\n`, counter.core);
  const before = counter.parsed;
  Inspector.readTable(oldest, counter.core);
  assert.equal(counter.parsed, before + 1);
});

test('motion is one-shot: no timers, loops or markup injection', () => {
  const script = readFileSync(new URL('./evidence-inspector.js', import.meta.url), 'utf8');
  for (const banned of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'innerHTML', 'Infinity', 'iterations']) {
    assert.equal(script.includes(banned), false, banned + ' is not used');
  }
  const css = readFileSync(new URL('./evidence-inspector.css', import.meta.url), 'utf8');
  // Switching transitions off adds no motion: the phone sheet drops the panel's at-rest transform at once.
  const motion = css.replace(/transition\s*:\s*none\s*;/g, '');
  assert.equal(/@keyframes|infinite|animation\s*:|transition\s*:/.test(motion), false,
    'no CSS motion: the script plays every movement, and plays a fade instead under reduced motion');
});

// ---------------------------------------------------------------------------
// Micro-DOM: the surface render() uses.
// ---------------------------------------------------------------------------

function makeDocument() {
  function make(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      attributes: Object.create(null),
      className: '',
      _text: '',
      appendChild(child) { node.children.push(child); return child; },
      setAttribute(name, value) { node.attributes[name] = String(value); },
      getAttribute(name) { return name in node.attributes ? node.attributes[name] : null; }
    };
    Object.defineProperty(node, 'textContent', {
      get() { return node._text + node.children.map(child => child.textContent).join(''); },
      set(value) { node.children = []; node._text = String(value); }
    });
    return node;
  }
  return {createElement: make};
}

function all(node, predicate, out = []) {
  if (predicate(node)) out.push(node);
  node.children.forEach(child => all(child, predicate, out));
  return out;
}

function find(node, predicate) {
  return all(node, predicate)[0] || null;
}
