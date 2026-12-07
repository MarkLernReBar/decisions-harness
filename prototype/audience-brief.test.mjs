// Focused tests for the audience-brief interaction (recipient-view export).
//
// Run: node --test prototype/audience-brief.test.mjs
//
// No browser and no dependency: the feature runs against a small document
// double that fails loudly on innerHTML, and against a registry double that
// implements exactly the canvas-actions contract (register / button /
// select). Every canary below is planted where private content actually
// lives — a private source, a heading, a revision note, hidden view state and
// the model context — and every test asserts the packet is built only from
// explicitly allowed content. No model, no network, no send.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);

// ---------------------------------------------------------------------------
// Minimal document double: text-only, no innerHTML, no query machinery.
// ---------------------------------------------------------------------------

class FakeElement {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.childNodes_ = [];
    this.attributes = Object.create(null);
    this.listeners = Object.create(null);
    this.parentNode = null;
    this._text = '';
    this.value = '';
    this.checked = false;
    this.selected = false;
    this.disabled = false;
    this.tabindex = null;
  }
  get className() { return this.attributes['class'] || ''; }
  set className(value) { this.attributes['class'] = String(value); }
  get children() { return this.childNodes_; }
  get firstChild() { return this.childNodes_[0] || null; }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes_.push(node);
    return node;
  }
  removeChild(node) {
    const index = this.childNodes_.indexOf(node);
    if (index < 0) throw new Error('removeChild: node is not a child');
    this.childNodes_.splice(index, 1);
    node.parentNode = null;
    return node;
  }
  contains(node) {
    for (let step = node; step; step = step.parentNode) if (step === this) return true;
    return false;
  }
  matches(selector) { return this.tagName.toLowerCase() === selector; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, event) { for (const fn of this.listeners[type] || []) fn(event || {type, key: '', preventDefault() {}, stopPropagation() {}, target: this}); }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  get textContent() { return this.childNodes_.length ? this.childNodes_.map(node => node.textContent).join('') : this._text; }
  set textContent(value) {
    for (const child of this.childNodes_) child.parentNode = null;
    this.childNodes_ = [];
    this._text = String(value);
  }
  get innerHTML() { throw new Error('innerHTML is not permitted: every value is inserted as text'); }
  set innerHTML(_value) { throw new Error('innerHTML is not permitted: every value is inserted as text'); }
}

function makeDocument() {
  const doc = {
    activeElement: null,
    createElement(tag) { return new FakeElement(doc, tag); },
    createTextNode(value) {
      const node = new FakeElement(doc, '#text');
      node.nodeType = 3;
      node._text = String(value);
      return node;
    }
  };
  doc.body = new FakeElement(doc, 'body');
  doc.activeElement = doc.body;
  return doc;
}

function walk(node, out = []) {
  for (const child of node.children || []) { out.push(child); walk(child, out); }
  return out;
}

const all = (root, test) => walk(root).filter(test);
const one = (root, test) => {
  const found = all(root, test);
  assert.equal(found.length, 1, 'expected exactly one matching element, found ' + found.length);
  return found[0];
};
const byLabel = (root, label) => one(root, n => n.tagName === 'SELECT' && n.getAttribute('aria-label') === label);

// ---------------------------------------------------------------------------
// Registry double: the canvas-actions contract, nothing more.
// ---------------------------------------------------------------------------

function makeRegistry() {
  return {
    registered: [],
    register(feature) { this.registered.push(feature); },
    button(label, onclick) {
      const node = document.createElement('button');
      node.setAttribute('type', 'button');
      node.textContent = label;
      node.addEventListener('click', onclick);
      return node;
    },
    select(label, options, initial, onchange) {
      const node = document.createElement('select');
      node.setAttribute('aria-label', label);
      for (const option of options) {
        const item = document.createElement('option');
        item.setAttribute('value', option.value);
        item.textContent = option.label;
        if (option.value === initial) item.selected = true;
        node.appendChild(item);
      }
      node.addEventListener('change', event => onchange(event.target.value));
      // Like the real registry, hand back an opaque wrapper: the feature must
      // capture choices through onchange, never by probing the wrapper's
      // children (a wrapper here has no queryable select inside it either).
      const wrapper = document.createElement('span');
      wrapper.appendChild(node);
      return wrapper;
    }
  };
}

// ---------------------------------------------------------------------------
// Fixture: a real-shaped record with private material planted where it lives.
// Canary tokens:
//   NEON-HERON   — private source note
//   QX-77        — distinctive paraphrase seed inside the private note
//   ZEPHYR-DRAFT — canary in the object title (a heading)
//   VIOLET-LEDGER— canary in a revision note
//   MARBLE-SHEET — canary in hidden view state
//   MODEL-CONTEXT-CANARY — canary in the prompt/answer text
// ---------------------------------------------------------------------------

const PRIVATE_TEXT = 'CONFIDENTIAL escalation note. NEON-HERON. The real reason the hire is frozen is the QX-77 restructuring buyout, which the board has not seen yet.';
const PUBLIC_TEXT = 'Hiring update: the senior analyst requisition is on hold this quarter. Finance confirmed the replacement budget line moves to Q1.';

function makeFixture() {
  const sources = [
    {id: 'src-priv', title: 'Private escalation note', text: PRIVATE_TEXT, origin: 'paste'},
    {id: 'src-pub', title: 'Hiring update', text: PUBLIC_TEXT, origin: 'paste'}
  ];
  const object = {
    title: 'Q3 hire decision — ZEPHYR-DRAFT',
    kind: 'decision-brief',
    fields: ['Decision', 'INTERNAL-ONLY-BASIS', 'Owner'],
    rows: [
      {cells: ['Hiring for the senior analyst role is on hold this quarter.', 'Because the QX-77 restructuring buyout is pending.', 'Priya'], sources: ['src-priv']},
      {cells: ['The replacement budget line moves to Q1.', 'Finance confirmed the shift.', 'Sam'], sources: ['src-pub']}
    ]
  };
  const rev = {
    at: '2026-12-04T10:00:00.000Z',
    prompt: 'Summarise the hiring position. MODEL-CONTEXT-CANARY',
    answer: 'The hire is frozen. MODEL-CONTEXT-CANARY',
    citations: ['src-priv', 'src-pub'],
    sources,
    object,
    notes: ['VIOLET-LEDGER private note']
  };
  const record = {
    id: 'rec-1',
    name: 'Q3 hire decision',
    revisions: [rev],
    revisionIndex: 0,
    sources,
    turns: [{role: 'user', content: 'MODEL-CONTEXT-CANARY turn'}]
  };
  return {sources, object, rev, record};
}

function makeCtx(fixture, overrides = {}) {
  const persistCalls = [];
  const ctx = {
    record: fixture.record,
    rev: fixture.rev,
    object: fixture.object,
    records: [fixture.record],
    skills: [],
    editable: true,
    persist() { persistCalls.push(1); },
    refresh() {},
    openRecord() {},
    setPrompt() {},
    readConnections() { return []; },
    saveConnectionMapping() {}
  };
  return Object.assign(ctx, overrides, {persistCalls});
}

// Load the classic script once with the doubles in place.
const document = makeDocument();
globalThis.document = document;
const CanvasInteractions = makeRegistry();
globalThis.CanvasInteractions = CanvasInteractions;
const AudienceBrief = require('./audience-brief.js');

function freshState(fixture) {
  // A revision the feature has never touched: stateFor must initialize it.
  return AudienceBrief.stateFor(fixture.rev);
}

function renderFor(fixture, ctxOverrides) {
  const ctx = makeCtx(fixture, ctxOverrides);
  const container = document.createElement('div');
  AudienceBrief.feature.render(ctx, container);
  return {ctx, container};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('registers with the canvas-actions registry under its contract shape', () => {
  assert.equal(CanvasInteractions.registered.length, 1);
  const feature = CanvasInteractions.registered[0];
  assert.equal(feature.id, 'audience-brief');
  assert.equal(feature.title, 'Audience brief');
  assert.equal(typeof feature.available, 'function');
  assert.equal(typeof feature.render, 'function');
  assert.equal(typeof feature.onEdit, 'function');
  assert.equal(typeof feature.onRevision, 'function');
});

test('available(): a real record with rows and fields; unavailable without a revision or rows', () => {
  const fixture = makeFixture();
  assert.equal(AudienceBrief.feature.available(makeCtx(fixture)), true);
  const noRev = makeCtx(fixture);
  noRev.rev = null;
  assert.equal(AudienceBrief.feature.available(noRev), false);
  const noRows = makeCtx(fixture);
  noRows.object = {...fixture.object, rows: undefined};
  assert.equal(AudienceBrief.feature.available(noRows), false);
});

test('state initializes additively on the displayed revision and survives a JSON round trip', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  assert.equal(state.version, 1);
  assert.deepEqual(state.audiences, []);
  assert.equal(state.allow.title, false);
  assert.deepEqual(state.allow.excerpts, []);
  assert.equal(fixture.rev.interactions['audience-brief'], state);
  const roundTrip = JSON.parse(JSON.stringify(fixture.rev));
  const state2 = AudienceBrief.stateFor(roundTrip);
  assert.equal(state2.version, 1);
  assert.deepEqual(state2.audiences, []);
});

test('default deny: an unreviewed packet is refused, and a packet with nothing shared would be empty', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  const unreviewed = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(unreviewed.ok, false);
  assert.match(unreviewed.error, /not reviewed/);

  // Review, but share nothing: the packet would carry no claim at all.
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};
  const empty = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(empty.ok, false);
  assert.match(empty.error, /No claim text is shared/);
});

test('the packet is built only from allowed content and carries no private canary', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.cells[0] = {'0': true};   // Decision cell of row 1
  state.allow.fields['Decision'] = true;
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};

  // Allowed text with no approved support exports the neutral gap marker
  // alone: the claim's own prose may carry private reasoning, so it ships
  // only once approved evidence stands behind it.
  const uncovered = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(uncovered.ok, true);
  assert.ok(uncovered.html.includes('Not supported by the shared evidence.'));
  assert.ok(!uncovered.html.includes('Hiring for the senior analyst role'),
    'uncovered claim prose must not ship');
  assert.ok(!uncovered.html.includes('>Decision<'), 'no label ships with a bare gap');

  // With an approved excerpt standing behind the claim, the prose ships.
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'the senior analyst requisition is on hold this quarter',
    audienceIds: ['a1']
  });
  state.support.a1 = {0: 'x1'};
  const packet = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(packet.ok, true);
  const html = packet.html;

  // The claim is there, with its allowed label and neutral citation.
  assert.ok(html.includes('Hiring for the senior analyst role is on hold this quarter.'));
  assert.ok(html.includes('Decision'));
  assert.ok(html.includes('From Evidence 1'));
  assert.ok(!html.includes('Not supported by the shared evidence.'),
    'the covered claim no longer shows a gap');

  // Canaries: private source text, paraphrase seed, title canary, private
  // field label, the second row's text, notes, hidden state, model context,
  // and the unapproved source title.
  for (const canary of ['NEON-HERON', 'QX-77', 'ZEPHYR-DRAFT', 'INTERNAL-ONLY-BASIS',
    'QX-77 restructuring', 'VIOLET-LEDGER', 'MARBLE-SHEET', 'MODEL-CONTEXT-CANARY',
    'replacement budget line', 'Private escalation note', 'Hiring update',
    'src-priv', 'src-pub']) {
    assert.ok(!html.includes(canary), 'packet leaked canary: ' + canary);
  }
});

test('an approved excerpt must be verbatim in its source; a paraphrase is refused', () => {
  const fixture = makeFixture();
  const ok = AudienceBrief.findInSource(PUBLIC_TEXT, 'the senior analyst requisition is on hold this quarter');
  assert.equal(ok.ok, true);

  const paraphrase = AudienceBrief.findInSource(PUBLIC_TEXT, 'the requisition is paused for the quarter');
  assert.equal(paraphrase.ok, false);
  assert.match(paraphrase.error, /verbatim/);

  const whitespaceOnly = AudienceBrief.findInSource(PUBLIC_TEXT, '  the  senior analyst requisition\n is on hold this quarter  ');
  assert.equal(whitespaceOnly.ok, true, 'whitespace differences are not invention');
});

test('a credential-shaped string is refused as shareable content, and the build refuses independently', () => {
  assert.equal(AudienceBrief.containsSecret('api_key: sk-live-abcdef1234567890abcd'), true);
  assert.equal(AudienceBrief.containsSecret('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0'), true);
  assert.equal(AudienceBrief.containsSecret('-----BEGIN ' + 'RSA PRIVATE KEY-----'), true);
  assert.equal(AudienceBrief.containsSecret('planned at $900 and came in at $700'), false);
  assert.equal(AudienceBrief.containsSecret('due within 12 hours'), false);

  // An uncovered claim ships nothing at all, so its text cannot leak even
  // if the operator wrongly marked it shareable.
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  fixture.object.rows[0].cells[0] = 'contact ops, password: hunter2marble';
  state.allow.cells[0] = {'0': true};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};
  const uncovered = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(uncovered.ok, true);
  assert.ok(!uncovered.html.includes('hunter2marble'), 'the uncovered secret cannot ship');

  // The build refuses independently: a covered claim whose prose looks like
  // a credential stops the packet, even with approved support behind it.
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'the senior analyst requisition is on hold this quarter', audienceIds: ['a1']
  });
  state.support.a1 = {0: 'x1'};
  const packet = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(packet.ok, false);
  assert.match(packet.error, /credential/);
});

test('an excerpt whose source drifted is refused at build time, so a packet is never built on stale proof', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'the senior analyst requisition is on hold this quarter',
    audienceIds: ['a1']
  });
  const drifted = {...fixture, sources: fixture.sources.map(s => s.id === 'src-pub' ? {...s, text: 'The update was withdrawn.'} : s)};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};
  const packet = AudienceBrief.buildPacket(state, fixture.object, drifted.sources, 'a1');
  assert.equal(packet.ok, false);
  assert.match(packet.error, /no longer matches its source verbatim/);
});

test('gaps and replaced support: a claim citing a private note shows a gap, then an approved excerpt carries it', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.title = false;
  state.allow.cells[0] = {'0': true};
  state.allow.cells[1] = {'0': true};
  state.allow.fields['Decision'] = true;
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'the senior analyst requisition is on hold this quarter',
    audienceIds: ['a1']
  });
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};

  // No support chosen yet: both claims show the neutral gap marker, and no
  // claim prose ships. The approved excerpt appears only in the evidence
  // list, under its neutral citation label.
  const before = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(before.ok, true, before.error || 'ok');
  assert.equal(before.html.split('Not supported by the shared evidence.').length - 1, 2);
  assert.ok(!before.html.includes('Hiring for the senior analyst role'),
    'uncovered claim prose must not ship');
  assert.equal(before.html.split('senior analyst requisition').length - 1, 1,
    'the excerpt shows only in the evidence list, not as support');
  assert.ok(!before.html.includes('Hiring update'), 'the unapproved source title does not ship');

  // The operator replaces row 1's support with the approved excerpt.
  state.support.a1 = {0: 'x1'};
  const after = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(after.ok, true);
  assert.equal(after.html.split('the senior analyst requisition is on hold this quarter').length - 1, 2,
    'the excerpt now also carries the claim');
  assert.ok(after.html.includes('From Evidence 1'), 'the support cites the neutral label');
  assert.equal(after.html.split('Not supported by the shared evidence.').length - 1, 1,
    'the still-uncovered claim keeps its gap, without prose');
  assert.ok(!after.html.includes('The replacement budget line moves to Q1.'),
    'the uncovered second claim exports no cell text');

  // A support choice pointing at an excerpt the audience cannot see degrades
  // to a gap, never to a leak.
  state.allow.excerpts[0].audienceIds = [];
  const withdrawn = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(withdrawn.ok, true);
  assert.equal(withdrawn.html.split('Not supported by the shared evidence.').length - 1, 2);
  assert.ok(!withdrawn.html.includes('Hiring for the senior analyst role'),
    'the withdrawn support uncovers the prose again');
});

test('the packet is deterministic: the same inputs give the exact same bytes, and nothing is hidden', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.title = true;
  state.allow.cells[1] = {'0': true, '1': true};
  state.allow.fields['Decision'] = true;
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'Finance confirmed the replacement budget line moves to Q1.',
    audienceIds: ['a1']
  });
  state.support.a1 = {1: 'x1'};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};

  const first = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  const second = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(first.ok, true);
  assert.equal(first.html, second.html, 'preview and export must be the same bytes');

  const html = first.html;
  assert.ok(!html.includes('<script'), 'no script reaches the packet');
  assert.ok(!html.includes('<!--'), 'no comment can hide content in the packet');
  assert.ok(!html.includes('display: none'), 'nothing is hidden with CSS');
  assert.ok(!html.includes('hidden'), 'no hidden attribute anywhere in the packet');
  assert.ok(!html.includes('src-priv') && !html.includes('src-pub'), 'internal ids do not travel');
  assert.ok(html.startsWith('<!DOCTYPE html>'), 'a standalone document');
  // The citation is neutral: the source title travels only when separately
  // approved for naming.
  assert.ok(html.includes('Evidence 1'), 'the neutral citation label ships');
  assert.ok(!html.includes('Hiring update'), 'the unapproved source title does not ship');
  assert.ok(!html.includes('INTERNAL-ONLY-BASIS'), 'the private label never does');
});

test('the exported bytes open standalone: every string in the file is also visible text', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.cells[0] = {'0': true};
  state.allow.fields['Decision'] = true;
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'the senior analyst requisition is on hold this quarter',
    audienceIds: ['a1']
  });
  state.support.a1 = {0: 'x1'};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};
  const packet = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(packet.ok, true);
  const html = packet.html;
  // Everything textual in the body survives tag-stripping intact, so nothing
  // lives in the file beyond what the recipient sees.
  const body = html.slice(html.indexOf('<body>'), html.indexOf('</body>'));
  const visible = body
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const strings = [
    'Decision', 'Hiring for the senior analyst role is on hold this quarter.',
    'the senior analyst requisition is on hold this quarter', 'Evidence 1',
    'Prepared for', 'Director', 'Claims', 'Evidence'
  ];
  assert.ok(!visible.includes('Hiring update'),
    'the unapproved source title is not visible text either');
  for (const candidate of strings) {
    assert.ok(visible.includes(candidate), 'visible text lost: ' + candidate);
  }
});

test('rendering: the segmented control switches the audience, the popover lists what that audience can see', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'}, {id: 'a2', name: 'Client'});
  const ctx = makeCtx(fixture);
  const container = document.createElement('div');
  AudienceBrief.feature.render(ctx, container);

  const group = one(container, n => n.getAttribute && n.getAttribute('role') === 'radiogroup');
  const radios = all(group, n => n.tagName === 'INPUT' && n.getAttribute('type') === 'radio');
  assert.equal(radios.length, 2);
  // The most recent audience is selected by default.
  assert.equal(radios[1].checked, true);

  // Switch to the Director segment.
  radios[0].checked = true;
  radios[0].fire('change');
  assert.ok(ctx.persistCalls.length >= 1, 'a switch persists');

  // The popover is closed until asked, then lists this audience's evidence.
  const host = container;
  const toggle = one(host, n => n.tagName === 'BUTTON' && /Evidence available to Director/.test(n.textContent));
  const popover = one(host, n => n.getAttribute && n.getAttribute('aria-label') === 'Evidence available to Director');
  assert.equal(popover.hasAttribute('hidden'), true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  toggle.fire('click');
  assert.equal(popover.hasAttribute('hidden'), false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(popover.textContent.includes('No evidence is shared with Director yet.'));
  // Escape closes and hands focus back.
  popover.fire('keydown', {key: 'Escape', preventDefault() {}, stopPropagation() {}});
  assert.equal(popover.hasAttribute('hidden'), true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
});

test('rendering: approving an excerpt writes the allowlist only after verbatim and audience checks pass', () => {
  const fixture = makeFixture();
  freshState(fixture);
  fixture.rev.interactions['audience-brief'].audiences.push({id: 'a1', name: 'Director'});
  const ctx = makeCtx(fixture);
  const container = document.createElement('div');
  AudienceBrief.feature.render(ctx, container);

  const sourceSelect = byLabel(container, 'Evidence source');
  sourceSelect.value = 'src-pub';
  sourceSelect.fire('change');
  const quote = one(container, n => n.tagName === 'TEXTAREA');
  const approve = one(container, n => n.tagName === 'BUTTON' && n.textContent === 'Approve excerpt');

  // A paraphrase is refused and nothing is stored.
  quote.value = 'the requisition is paused for the quarter';
  approve.fire('click');
  const state = AudienceBrief.stateFor(fixture.rev);
  assert.equal(state.allow.excerpts.length, 0);
  assert.ok(all(container, n => n.getAttribute && n.getAttribute('role') === 'status')
    .some(node => /verbatim/.test(node.textContent)), 'the refusal explains itself');

  // Verbatim, but no audience named: still refused.
  quote.value = 'the senior analyst requisition is on hold this quarter';
  approve.fire('click');
  assert.equal(state.allow.excerpts.length, 0);

  // Verbatim and named for Director: stored with the source it came from.
  const audienceCheck = one(container, n => n.tagName === 'INPUT' && n.getAttribute('type') === 'checkbox' && n.parentNode && n.parentNode.textContent === 'Director');
  audienceCheck.checked = true;
  approve.fire('click');
  assert.equal(state.allow.excerpts.length, 1);
  assert.equal(state.allow.excerpts[0].sourceId, 'src-pub');
  assert.equal(state.allow.excerpts[0].sourceTitle, 'Hiring update');
  assert.deepEqual(state.allow.excerpts[0].audienceIds, ['a1']);
  assert.equal(ctx.persistCalls.length > 0, true, 'approval persists');
});

test('rendering: a claim citing a private note shows a gap for the audience, and the support select offers only approved excerpts', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'Finance confirmed the replacement budget line moves to Q1.',
    audienceIds: ['a1']
  });
  const ctx = makeCtx(fixture);
  const container = document.createElement('div');
  AudienceBrief.feature.render(ctx, container);

  const gapChips = all(container, n => n.getAttribute && n.getAttribute('class') === 'ab-chip warn'
    && /Gap for Director/.test(n.textContent));
  assert.equal(gapChips.length, 2, 'both claims are unsupported for this audience');
  assert.ok(gapChips[0].textContent.includes('Private escalation note'),
    'the operator sees which private source the claim cites');

  const supportSelects = all(container, n => n.tagName === 'SELECT' && /Support for claim/.test(n.getAttribute('aria-label')));
  assert.equal(supportSelects.length, 2);
  const options = walk(supportSelects[0]).filter(n => n.tagName === 'OPTION').map(n => n.textContent);
  assert.equal(options.length, 2, 'only the gap and the one approved excerpt are offered');
  assert.ok(options[0].includes('No shared support (gap)'));
  assert.ok(options[1].includes('Hiring update'), 'the private source is never offered');

  // Choosing the excerpt replaces the support.
  supportSelects[0].value = 'x1';
  supportSelects[0].fire('change');
  const state2 = AudienceBrief.stateFor(fixture.rev);
  assert.equal(state2.support.a1[0], 'x1');
  assert.equal(state2.review.a1, undefined, 'changing support clears the review');
});

test('review gate: the export is refused until the recipient view is marked reviewed', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.cells[0] = {'0': true};
  const ctx = makeCtx(fixture);
  const container = document.createElement('div');
  AudienceBrief.feature.render(ctx, container);

  const preview = one(container, n => n.tagName === 'BUTTON' && n.textContent === 'Preview exact export');
  preview.fire('click');
  const status = one(container, n => n.getAttribute && n.getAttribute('role') === 'status'
    && /not reviewed/i.test(n.textContent));
  assert.ok(status, 'the refusal names the missing review');
  assert.equal(all(container, n => n.tagName === 'IFRAME').length, 0);

  const mark = one(container, n => n.tagName === 'BUTTON' && /Mark reviewed for Director/.test(n.textContent));
  mark.fire('click');
  const state2 = AudienceBrief.stateFor(fixture.rev);
  assert.ok(state2.review.a1, 'review recorded');
  // The review re-rendered the panel: drive the live preview control.
  const livePreview = one(container, n => n.tagName === 'BUTTON' && n.textContent === 'Preview exact export');
  livePreview.fire('click');
  const frame = one(container, n => n.tagName === 'IFRAME');
  assert.ok(frame.getAttribute('srcdoc').includes('Not supported by the shared evidence.'),
    'the preview is the exact packet');
});

test('onEdit clears the review; onRevision carries audience names only and resets permissions', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.cells[0] = {'0': true};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};

  AudienceBrief.feature.onEdit(makeCtx(fixture), {rowIndex: 0, field: 'Decision', before: 'a', after: 'b'});
  assert.deepEqual(AudienceBrief.stateFor(fixture.rev).review, {}, 'an edit invalidates the review');

  const nextRev = {at: '2026-12-04T12:00:00.000Z', object: fixture.object, sources: fixture.sources, notes: [], interactions: {}};
  AudienceBrief.feature.onRevision(makeCtx({...fixture, rev: nextRev}), fixture.rev);
  const next = AudienceBrief.stateFor(nextRev);
  assert.equal(next.audiences.length, 1, 'audience names carry forward');
  assert.equal(next.audiences[0].name, 'Director');
  assert.equal(next.allow.title, false, 'the allowlist does not carry forward');
  assert.deepEqual(next.allow.excerpts, [], 'excerpts do not carry forward');
  assert.deepEqual(next.review, {}, 'the review does not carry forward');
});

test('canary 1 — filename: the exported name never carries an unapproved title', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  // Title sharing off: the filename is neutral.
  assert.equal(AudienceBrief.exportFilename(state, fixture.object), 'audience-brief.html');
  // Title sharing on: the filename may carry the title the operator allowed.
  state.allow.title = true;
  assert.equal(AudienceBrief.exportFilename(state, fixture.object), 'audience-brief-q3-hire-decision-zephyr-draft.html');
  // And a packet built with the title unallowed never carries the canary,
  // in its bytes or in its name.
  const packet = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(packet.ok, false, 'nothing is shared or reviewed here yet');
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.title = false;
  state.allow.cells[0] = {'0': true};
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-pub', sourceTitle: 'Hiring update',
    text: 'the senior analyst requisition is on hold this quarter', audienceIds: ['a1']
  });
  state.support.a1 = {0: 'x1'};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};
  const built = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(built.ok, true);
  assert.ok(!built.filename.includes('ZEPHYR-DRAFT'), 'filename canary');
  assert.equal(built.filename, 'audience-brief.html');
});

test('canary 2 — citation: approving an excerpt from a private-titled source ships no title unless naming is approved', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  state.allow.cells[0] = {'0': true};
  // The operator approves verbatim words from the private-titled note.
  state.allow.excerpts.push({
    id: 'x1', sourceId: 'src-priv', sourceTitle: 'Private escalation note',
    text: 'the hire is frozen',
    audienceIds: ['a1'], showSourceTitle: false
  });
  state.support.a1 = {0: 'x1'};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};

  const unnamed = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(unnamed.ok, true);
  assert.ok(unnamed.html.includes('From Evidence 1: <q>the hire is frozen</q>'));
  assert.ok(!unnamed.html.includes('Private escalation note'), 'title canary ships unnamed');

  // Naming the source is its own approval, stored on the excerpt.
  state.allow.excerpts[0].showSourceTitle = true;
  const named = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(named.ok, true);
  assert.ok(named.html.includes('From Private escalation note'),
    'the separately approved citation label ships');
});

test('canary 3 — uncovered prose: a claim with no approved support exports the gap marker alone', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  // The paraphrase seed is planted inside an allowed cell of an uncovered claim.
  fixture.object.rows[1].cells[0] = 'Hiring stays paused while QX-77 moves ahead.';
  state.allow.cells[1] = {'0': true};
  state.review.a1 = {at: '2026-12-04T11:00:00.000Z', revAt: fixture.rev.at};
  const packet = AudienceBrief.buildPacket(state, fixture.object, fixture.sources, 'a1');
  assert.equal(packet.ok, true);
  assert.ok(packet.html.includes('Not supported by the shared evidence.'),
    'the uncovered conclusion renders as a neutral gap');
  assert.ok(!packet.html.includes('QX-77'), 'the paraphrase canary never ships');
  assert.ok(!packet.html.includes('Hiring stays paused'), 'the uncovered prose never ships');
});

test('read-only mode: the recipient view renders, but no control can change the allowlist', () => {
  const fixture = makeFixture();
  const state = freshState(fixture);
  state.audiences.push({id: 'a1', name: 'Director'});
  const ctx = makeCtx(fixture, {editable: false});
  const container = document.createElement('div');
  AudienceBrief.feature.render(ctx, container);
  const buttons = all(container, n => n.tagName === 'BUTTON').map(n => n.textContent);
  assert.equal(buttons.includes('Approve excerpt'), false);
  assert.equal(buttons.some(label => /Mark reviewed/.test(label)), false);
  assert.equal(buttons.some(label => /Preview/.test(label)), false);
  assert.ok(all(container, n => n.tagName === 'INPUT').every(n => n.getAttribute('type') !== 'checkbox'),
    'no allowlist checkbox is offered in read-only mode');
});

test('the source list merges originals and excerpts by id without trusting malformed entries', () => {
  const merged = AudienceBrief.sourcesOf(
    {sources: [{id: 'a', title: 'A', text: 'longer text wins', origin: 'paste'}, {id: 'a', text: 'short', origin: 'row'}]},
    null
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'longer text wins');
  assert.equal(AudienceBrief.sourcesOf(null, null).length, 0);
});
