// Focused tests for the temporary in-flight panel.
//
// Run: node --test prototype/live-surface.test.mjs
// No browser and no dependency: the panel is driven through a small document
// double that fails loudly on innerHTML, so "text only" is a checked property
// rather than a promise. Synthetic records only; nothing here calls a model.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const LiveSurface = require('./live-surface.js');

class FakeElement {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.childNodes_ = [];
    this.attributes = Object.create(null);
    this.className = '';
    this.listeners = Object.create(null);
    this.parentNode = null;
    this._text = '';
    this.id = '';
    this.value = '';
    this.disabled = false;
    this.scrollTop = 0;
    this.scrollLeft = 0;
  }
  get children() { return this.childNodes_; }
  get firstChild() { return this.childNodes_[0] || null; }
  appendChild(node) {
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes_.push(node);
    return node;
  }
  insertBefore(node, reference) {
    if (!reference) return this.appendChild(node);
    if (node.parentNode) node.parentNode.removeChild(node);
    const index = this.childNodes_.indexOf(reference);
    if (index < 0) throw new Error('insertBefore: reference is not a child');
    node.parentNode = this;
    this.childNodes_.splice(index, 0, node);
    return node;
  }
  removeChild(node) {
    const index = this.childNodes_.indexOf(node);
    if (index < 0) throw new Error('removeChild: node is not a child');
    this.childNodes_.splice(index, 1);
    node.parentNode = null;
    const doc = this.ownerDocument;
    if (doc && doc.activeElement && (doc.activeElement === node || node.contains(doc.activeElement))) doc.activeElement = doc.body;
    return node;
  }
  contains(node) {
    for (let step = node; step; step = step.parentNode) if (step === this) return true;
    return false;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
  }
  getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null; }
  removeAttribute(name) { delete this.attributes[name]; }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attributes, name); }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, event) { for (const fn of this.listeners[type] || []) fn(event || {type, preventDefault() {}}); }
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
    getElementById(id) { return doc.body ? walk(doc.body).find(node => node.id === id) || null : null; }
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
const mountFor = doc => {
  const mount = doc.createElement('div');
  doc.body.appendChild(mount);
  return mount;
};
const settle = () => new Promise(resolve => setImmediate(resolve));

const statusLine = host => one(host, node => node.getAttribute('role') === 'status');
const phases = host => one(host, node => node.tagName === 'OL').children.map(item => item.textContent);
const records = host => all(host, node => node.getAttribute('data-source-id'));
const previewRegion = host => one(host, node => node.getAttribute('role') === 'region');
const steerForm = host => all(host, node => node.tagName === 'FORM')[0] || null;

test('start() returns the handle and draws a labelled panel without taking focus', () => {
  const doc = makeDocument();
  const mount = mountFor(doc);
  const surface = LiveSurface.start({document: doc, mount});

  for (const name of ['status', 'source', 'preview', 'finish', 'cancel']) assert.equal(typeof surface[name], 'function', name);
  assert.equal(mount.children.length, 1);
  assert.equal(doc.activeElement, doc.body, 'appearing mid-typing must not move the caret');

  const host = mount.children[0];
  assert.equal(host.tagName, 'SECTION');
  assert.equal(host.getAttribute('data-live-surface'), surface.element.getAttribute('data-live-surface'));
  const heading = one(host, node => node.tagName === 'H2');
  assert.equal(host.getAttribute('aria-labelledby'), heading.id);
  assert.equal(heading.textContent, 'In progress');
  assert.equal(statusLine(host).getAttribute('aria-live'), 'polite');
  assert.equal(statusLine(host).textContent, '');
});

test('start() uses #canvas-progress when the page adds it and the body otherwise', () => {
  const first = makeDocument();
  const named = first.createElement('div');
  named.id = 'canvas-progress';
  first.body.appendChild(named);
  const inNamed = LiveSurface.start({document: first});
  assert.equal(named.children.length, 1);
  assert.equal(named.children[0], inNamed.element);
  inNamed.finish();

  const second = makeDocument();
  const inBody = LiveSurface.start({document: second});
  assert.equal(second.body.children.length, 1);
  assert.equal(second.body.children[0], inBody.element);
  inBody.finish();
});

test('start() throws rather than drawing nowhere', () => {
  assert.throws(() => LiveSurface.start({}), /document/);
  const doc = makeDocument();
  doc.body = null;
  assert.throws(() => LiveSurface.start({document: doc}), /body|mount/);
});

test('status() shows the current phase and keeps a bounded trail of earlier ones', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const host = surface.element;

  surface.status('Reading the attached records…');
  surface.status('  Searching saved connectors…  ');
  surface.status('Searching saved connectors…');
  surface.status('');
  surface.status(undefined);

  assert.equal(statusLine(host).textContent, 'Searching saved connectors…');
  assert.deepEqual(phases(host), ['Reading the attached records…']);

  for (let i = 0; i < 12; i++) surface.status('Step ' + i);
  assert.equal(statusLine(host).textContent, 'Step 11');
  assert.ok(phases(host).length <= 8, 'trail stays short: ' + phases(host).length);
  assert.equal(phases(host).at(-1), 'Step 10');
});

test('source() shows a real excerpt as text, with a one-line snippet and a kind label', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const host = surface.element;

  const text = '<img src=x onerror="alert(1)"> Acme renewal\n\nFinance asked for the Q3 note.';
  surface.source({id: 'snap-1', kind: 'connector', title: 'Acme renewal notes', text});

  assert.equal(records(host).length, 1);
  assert.equal(host.getAttribute('hidden'), null);
  const item = records(host)[0];
  assert.equal(item.getAttribute('data-source-id'), 'snap-1');
  const details = one(item, node => node.tagName === 'DETAILS');
  const summary = one(item, node => node.tagName === 'SUMMARY');
  assert.match(summary.textContent, /Acme renewal notes/);
  assert.match(summary.textContent, /connector/);
  assert.match(summary.textContent, /characters/);
  assert.match(summary.textContent, /Acme renewal Finance asked for the Q3 note\./, 'snippet collapses whitespace');
  const body = one(details, node => node.className === 'ls-source-text');
  assert.match(body.textContent, /^<img src=x onerror="alert\(1\)">/);
  assert.equal(all(host, node => node.tagName === 'IMG').length, 0, 'markup stays text');
});

test('a long record is excerpted and Show all reveals the rest in place', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const full = 'x'.repeat(1500);
  surface.source({id: 'snap-2', title: 'Long export', text: full});

  const item = records(surface.element)[0];
  const body = one(item, node => node.className === 'ls-source-text');
  assert.equal(body.textContent.length, 601);
  assert.ok(body.textContent.endsWith('…'));

  const button = one(item, node => node.tagName === 'BUTTON');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  button.fire('click');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(body.textContent, full);
  assert.equal(button.textContent, 'Show less');
  button.fire('click');
  assert.equal(body.textContent.length, 601);
});

test('repeating a source id updates that snapshot instead of adding a duplicate', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  surface.source({id: 'snap-3', title: 'First title', text: 'one'});
  surface.source({id: 'snap-3', title: 'Second title', text: 'two words'});

  assert.equal(records(surface.element).length, 1);
  const summary = one(records(surface.element)[0], node => node.tagName === 'SUMMARY');
  assert.match(summary.textContent, /Second title/);
  assert.match(summary.textContent, /9 characters/);
});

test('preview() draws named rows, resolves chips to records, and fills ids that arrive later', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});

  surface.preview({
    type: 'work-preview', title: 'Exceptions today', fields: ['Account', 'Owner'],
    rows: [
      {cells: ['Bramwell', 'Pat'], sources: ['snap-9', 'snap-3']},
      {cells: ['Dovetail'], sources: ['snap-9']}
    ]
  });
  surface.source({id: 'snap-9', title: 'Operator memory · Friday review', text: 'prioritise slipped launches'});

  const region = previewRegion(surface.element);
  const table = one(region, node => node.tagName === 'TABLE');
  assert.equal(one(table, node => node.tagName === 'CAPTION').textContent, 'Exceptions today');
  assert.deepEqual(all(table, node => node.tagName === 'TH').map(node => node.textContent), ['Account', 'Owner', 'Sources']);
  assert.equal(all(table, node => node.tagName === 'TR').length, 3);
  const chips = all(table, node => node.className === 'ls-chip');
  assert.equal(chips[0].textContent, 'Operator memory · Friday review');
  assert.equal(chips[0].getAttribute('data-unresolved'), null);
  assert.equal(chips[1].textContent, 'snap-3', 'an unresolved id is shown as itself, not invented');
  assert.equal(chips[1].getAttribute('data-unresolved'), '');
  const rowCells = all(table, node => node.tagName === 'TR').slice(1).map(row => row.children.filter(node => node.tagName === 'TD').length);
  assert.deepEqual(rowCells, [3, 3], 'a short row is padded, not skewed');
});

test('a later preview replaces the rows and keeps focus on the scrollable region', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const rows = [{cells: ['one'], sources: []}];
  surface.preview({type: 'work-preview', title: 'First', fields: ['A'], rows});
  const region = previewRegion(surface.element);
  assert.equal(region.getAttribute('tabindex'), '0');
  region.focus();
  assert.equal(doc.activeElement, region);

  surface.preview({type: 'work-preview', title: 'Second', fields: ['A'], rows: [{cells: ['two'], sources: []}]});
  assert.equal(previewRegion(surface.element), region, 'the scroll container survives re-render');
  assert.equal(doc.activeElement, region, 'focus stays where the reader put it');
  assert.equal(one(region, node => node.tagName === 'CAPTION').textContent, 'Second');
  assert.equal(one(region, node => node.tagName === 'TD').textContent, 'two');
});

test('an empty preview update is a partial and leaves the readable rows alone', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  surface.preview({type: 'work-preview', title: 'Kept', fields: ['A'], rows: [{cells: ['kept'], sources: []}]});
  surface.preview({type: 'work-preview', title: 'Empty', fields: ['A'], rows: []});
  surface.preview({type: 'status', message: 'not a preview'});
  surface.preview(null);

  const region = previewRegion(surface.element);
  assert.equal(one(region, node => node.tagName === 'CAPTION').textContent, 'Kept');
  assert.equal(one(region, node => node.tagName === 'TD').textContent, 'kept');
});

test('preview() caps rows and columns and says what it left out', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const fields = Array.from({length: 30}, (_, i) => 'Field ' + i);
  const rows = Array.from({length: 60}, (_, i) => ({cells: fields.map((_, c) => i + ':' + c), sources: []}));
  surface.preview({type: 'work-preview', title: 'Big', fields, rows});

  const host = surface.element;
  const region = previewRegion(host);
  const table = one(region, node => node.tagName === 'TABLE');
  assert.equal(all(table, node => node.tagName === 'TR').length, 41);
  assert.equal(all(table, node => node.tagName === 'TH').length, 24);
  const note = one(host, node => node.className === 'ls-note ls-row-note');
  assert.equal(note.textContent, 'Showing 40 of 60 rows. Only the first 24 columns are shown.');
});

test('a change of direction is sent once, trims the instruction, and locks the control while it runs', async () => {
  const doc = makeDocument();
  const calls = [];
  let release;
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc), onSteer(instruction) {
    calls.push(instruction);
    return new Promise(resolve => { release = resolve; });
  }});
  surface.status('Searching saved connectors…');

  const form = steerForm(surface.element);
  const input = one(form, node => node.tagName === 'TEXTAREA');
  const send = one(form, node => node.tagName === 'BUTTON');
  input.value = '  Focus on enterprise accounts  ';
  form.fire('submit', {preventDefault() {}});

  assert.deepEqual(calls, ['Focus on enterprise accounts']);
  assert.equal(statusLine(surface.element).textContent, 'Changing direction…');
  assert.equal(input.disabled, true);
  assert.equal(send.disabled, true);
  assert.equal(form.getAttribute('aria-busy'), 'true');
  form.fire('submit', {preventDefault() {}});
  assert.equal(calls.length, 1, 'a second submit while the first is in flight is ignored');

  release();
  await settle();
  assert.equal(input.disabled, false);
  assert.equal(send.disabled, false);
  assert.equal(input.value, '  Focus on enterprise accounts  ', 'the person keeps their words');
});

test('a refused change is reported, and the phase goes back to what was true', async () => {
  const doc = makeDocument();

  const rejected = LiveSurface.start({document: doc, mount: mountFor(doc), onSteer() {
    return Promise.reject(new Error('the run was already gone'));
  }});
  rejected.status('Ranking records…');
  const form = steerForm(rejected.element);
  const input = one(form, node => node.tagName === 'TEXTAREA');
  const alert = one(form, node => node.getAttribute('role') === 'alert');
  input.value = 'Narrow to the west region';
  form.fire('submit', {preventDefault() {}});
  await settle();

  assert.equal(statusLine(rejected.element).textContent, 'Ranking records…');
  assert.equal(alert.textContent, 'The change was not sent. the run was already gone');
  assert.equal(input.disabled, false);
  assert.equal(input.value, 'Narrow to the west region');
  assert.equal(doc.activeElement, input, 'the field is ready for a retry');

  const thrown = LiveSurface.start({document: doc, mount: mountFor(doc), onSteer() {
    throw new Error('no signal');
  }});
  const second = steerForm(thrown.element);
  one(second, node => node.tagName === 'TEXTAREA').value = 'anything';
  second.fire('submit', {preventDefault() {}});
  assert.match(one(second, node => node.getAttribute('role') === 'alert').textContent, /not sent\. no signal/);
});

test('an empty instruction sends nothing and puts the caret back', () => {
  const doc = makeDocument();
  let calls = 0;
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc), onSteer() { calls++; }});
  surface.status('Reading records…');
  const form = steerForm(surface.element);
  const input = one(form, node => node.tagName === 'TEXTAREA');
  input.value = '   ';
  form.fire('submit', {preventDefault() {}});

  assert.equal(calls, 0);
  assert.equal(statusLine(surface.element).textContent, 'Reading records…');
  assert.equal(doc.activeElement, input);
});

test('no steer control is drawn when nobody can act on it', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  assert.equal(steerForm(surface.element), null);
});

test('finish() and cancel() remove the panel, and later events do nothing', () => {
  const doc = makeDocument();
  const mount = mountFor(doc);
  const surface = LiveSurface.start({document: doc, mount});
  surface.status('Reading…');
  surface.source({id: 'snap-4', title: 'kept', text: 'kept'});
  surface.finish();

  assert.equal(mount.children.length, 0);
  surface.status('late');
  surface.source({id: 'snap-5', title: 'late', text: 'late'});
  surface.preview({type: 'work-preview', title: 'late', fields: ['A'], rows: [{cells: ['late'], sources: []}]});
  surface.finish();
  surface.cancel();
  assert.equal(mount.children.length, 0);

  const again = LiveSurface.start({document: doc, mount});
  again.cancel();
  assert.equal(mount.children.length, 0);
  again.status('after cancel');
  assert.equal(mount.children.length, 0);
});

test('a second start() replaces the previous panel rather than stacking one', () => {
  const doc = makeDocument();
  const mount = mountFor(doc);
  const firstPanel = LiveSurface.start({document: doc, mount});
  const secondPanel = LiveSurface.start({document: doc, mount});
  assert.equal(mount.children.length, 1);
  assert.equal(mount.children[0], secondPanel.element);
  assert.notEqual(firstPanel.element, secondPanel.element);
  firstPanel.status('stale');
  assert.equal(mount.children[0].textContent.includes('stale'), false);
});

test('the panel inserts no HTML and no inline script', async () => {
  const source = await readFile(new URL('./live-surface.js', import.meta.url), 'utf8');
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(source), false);
  assert.equal(/<script|javascript:/.test(source), false);
  assert.equal(/localStorage|sessionStorage|indexedDB/.test(source), false, 'the panel persists nothing');
  assert.equal(/setInterval|setTimeout/.test(source), false, 'no timer fabricates progress');
});

test('the stylesheet keeps mobile, motion and contrast promises', async () => {
  const css = await readFile(new URL('./live-surface.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(prefers-contrast: more\)/);
  assert.match(css, /\.ls-steer-input[\s\S]*?font-size: 16px/, 'no iOS zoom on focus');
  assert.match(css, /min-height: 44px/, 'touch targets are at least 44px');
  assert.equal(/@keyframes/.test(css), false, 'no keyframes are defined');
  assert.deepEqual([...css.matchAll(/animation\s*:\s*([^;]+)/g)].map(match => match[1].trim()), ['none !important'], 'the only animation declaration is none');
});

test('a hidden mount is revealed while the panel is up and hidden again when it empties', () => {
  const doc = makeDocument();
  const mount = mountFor(doc);
  mount.setAttribute('hidden', '');
  const surface = LiveSurface.start({document: doc, mount});
  assert.equal(mount.getAttribute('hidden'), null, 'a hidden wrapper must not swallow the panel');
  surface.finish();
  assert.equal(mount.getAttribute('hidden'), '', 'an empty wrapper goes back to taking no space');
});

test('a mount that holds the page\'s own content is never hidden by the panel', () => {
  const doc = makeDocument();
  const mount = mountFor(doc);
  mount.setAttribute('hidden', '');
  const kept = doc.createElement('p');
  kept.textContent = 'the page put this here';
  const surface = LiveSurface.start({document: doc, mount});
  mount.appendChild(kept);
  surface.cancel();
  assert.equal(mount.getAttribute('hidden'), null);
  assert.equal(kept.parentNode, mount);
});

const noteOf = host => one(host, node => node.className === 'ls-note ls-row-note');
const rowsOf = host => all(one(host, node => node.getAttribute('role') === 'region'), node => node.tagName === 'TR').filter(row => row.getAttribute('data-row-index') !== null);
const rowText = row => row.children.map(child => child.textContent);

test('the first finished decision is shown at once, with the run counts beside it', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  surface.preview({
    type: 'work-preview', title: 'Decisions so far', fields: ['Account', 'Decision'],
    rows: [{cells: ['Bramwell', 'hold'], sources: []}], processed: 1, total: 400
  });
  assert.equal(rowsOf(surface.element).length, 1);
  assert.deepEqual(rowText(rowsOf(surface.element)[0]), ['Bramwell', 'hold']);
  assert.equal(noteOf(surface.element).textContent, 'Showing 1 of 1 processed (400 total).');
});

test('the caption keeps shown rows apart from processed and total beyond the row bound', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const fields = ['Account', 'Decision'];
  const rows = Array.from({length: 40}, (_, index) => ({cells: ['A' + index, 'hold'], sources: []}));
  surface.preview({type: 'work-preview', title: 'Decisions', fields, rows, processed: 137, total: 400});

  const host = surface.element;
  assert.equal(rowsOf(host).length, 40, 'the bounded prefix is what is drawn');
  assert.equal(noteOf(host).textContent, 'Showing 40 of 137 processed (400 total).');
  assert.equal(noteOf(host).textContent.includes('of 40 rows'), false, 'rows shown is not called work done');
  assert.equal(noteOf(host).getAttribute('aria-hidden'), null);
  const region = one(host, node => node.getAttribute('role') === 'region');
  assert.equal(region.getAttribute('aria-describedby'), noteOf(host).id, 'the counts are read with the table');
});

test('cumulative previews keep every earlier decision on screen', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const fields = ['Account', 'Decision'];
  surface.preview({type: 'work-preview', title: 'Decisions', fields, processed: 3, total: 40,
    rows: ['Bramwell', 'Cedar and Fir', 'Dovetail'].map(name => ({cells: [name, 'hold'], sources: []}))});
  const firstThree = rowsOf(surface.element).map(rowText);
  assert.deepEqual(firstThree, [['Bramwell', 'hold'], ['Cedar and Fir', 'hold'], ['Dovetail', 'hold']]);

  surface.preview({type: 'work-preview', title: 'Decisions', fields, processed: 5, total: 40,
    rows: ['Bramwell', 'Cedar and Fir', 'Dovetail', 'Evergreen', 'Foxglove'].map(name => ({cells: [name, 'hold'], sources: []}))});

  const after = rowsOf(surface.element).map(rowText);
  assert.equal(after.length, 5);
  assert.deepEqual(after.slice(0, 3), firstThree, 'the earlier decisions are unchanged, not replaced');
  assert.deepEqual(after.slice(3), [['Evergreen', 'hold'], ['Foxglove', 'hold']]);
  assert.equal(noteOf(surface.element).textContent, 'Showing 5 of 5 processed (40 total).');
});

test('a counts-only update leaves the rows, their evidence and the reader in place', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const rows = [{cells: ['Bramwell'], sources: ['snap-7']}];
  surface.preview({type: 'work-preview', title: 'Decisions', fields: ['Account'], rows, processed: 1});
  surface.source({id: 'snap-7', title: 'Inbound leads', text: 'from the export'});

  const host = surface.element;
  const region = one(host, node => node.getAttribute('role') === 'region');
  const row = rowsOf(host)[0];
  const chip = one(row, node => node.className === 'ls-chip');
  region.scrollTop = 180;
  region.focus();

  surface.preview({type: 'work-preview', title: 'Decisions', fields: ['Account'], rows, processed: 9, total: 120});

  assert.equal(rowsOf(host)[0], row, 'the row node survives, so nothing inside it is lost');
  assert.equal(one(row, node => node.className === 'ls-chip'), chip);
  assert.equal(chip.textContent, 'Inbound leads');
  assert.equal(doc.activeElement, region, 'the reader keeps their place');
  assert.equal(region.scrollTop, 180);
  assert.equal(noteOf(host).textContent, 'Showing 1 of 9 processed (120 total).');
});

test('a rebuild keeps the read position and row identity', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  surface.preview({type: 'work-preview', title: 'Decisions', fields: ['Account'], processed: 1,
    rows: [{cells: ['Bramwell'], sources: []}]});
  const region = one(surface.element, node => node.getAttribute('role') === 'region');
  region.scrollTop = 240;
  region.scrollLeft = 30;
  region.focus();

  surface.preview({type: 'work-preview', title: 'Decisions', fields: ['Account'], processed: 2,
    rows: [{cells: ['Bramwell'], sources: []}, {cells: ['Cedar and Fir'], sources: []}]});

  assert.equal(rowsOf(surface.element).length, 2);
  assert.equal(region.scrollTop, 240, 'new rows do not throw the reader back to the top');
  assert.equal(region.scrollLeft, 30);
  assert.equal(doc.activeElement, region);
  assert.deepEqual(rowsOf(surface.element).map(row => row.getAttribute('data-row-index')), ['0', '1']);
});

test('impossible or missing counts are ignored, never invented', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const many = Array.from({length: 45}, (_, index) => ({cells: ['A' + index], sources: []}));
  const few = Array.from({length: 6}, (_, index) => ({cells: ['A' + index], sources: []}));
  const note = () => noteOf(surface.element).textContent;

  // No usable count: the payload's own row numbers, and only when the prefix is short.
  for (const counts of [{}, {processed: 'many'}, {processed: -4}, {processed: NaN, total: Infinity}, {processed: null, total: 40}]) {
    surface.preview(Object.assign({type: 'work-preview', title: 'Decisions', fields: ['Account'], rows: many}, counts));
    assert.equal(note(), 'Showing 40 of 45 rows.', JSON.stringify(counts));
  }
  // A total with no processed count is not a progress claim either.
  surface.preview({type: 'work-preview', title: 'Decisions', fields: ['Account'], rows: few, total: 40});
  assert.equal(note(), '', 'six of six shown says nothing about a total of forty');
  // A count below the rows on screen is raised to them rather than trusted downwards.
  surface.preview({type: 'work-preview', title: 'Decisions', fields: ['Account'], rows: few, processed: 3, total: 20});
  assert.equal(note(), 'Showing 6 of 6 processed (20 total).');
  assert.equal(/%|estimated|remaining time/i.test(note()), false, 'no rate or estimate is derived');
});

test('no progress is claimed without a payload', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  surface.preview({type: 'work-preview', title: 'Decisions', fields: ['Account'], rows: [], processed: 5, total: 40});
  const block = one(surface.element, node => node.className === 'ls-block ls-preview');
  assert.equal(block.getAttribute('hidden'), '', 'a progress-only payload does not open an empty table');
  assert.equal(all(surface.element, node => node.tagName === 'TABLE').length, 0);
  assert.equal(noteOf(surface.element).textContent, '', 'and states no number at all');
});

// ── The ledger: a plan that names its waiting records ──────────────────────────
const LEDGER_FIELDS = ['Lead ID', 'Account', 'Label', 'Evidence'];
const planEvent = (count, extra = {}) => Object.assign({
  type: 'work-preview', stage: 'plan', title: 'Inbound queue', fields: LEDGER_FIELDS,
  total: count, processed: 0, rows: [],
  decisionFields: {record: 'Lead ID', outcome: 'Label'},
  slots: Array.from({length: count}, (_, index) => ({
    index, key: 'L-' + (401 + index), cells: ['L-' + (401 + index), 'Account ' + index, '']
  }))
}, extra);
const deciding = (index, processed, total) => ({
  type: 'work-preview', stage: 'deciding', title: 'Inbound queue', fields: LEDGER_FIELDS,
  total, processed, rows: [], deciding: {index, key: 'L-' + (401 + index)}
});
const decidedRows = (pairs, processed, total, tally) => ({
  type: 'work-preview', stage: 'rows', title: 'Inbound queue', fields: LEDGER_FIELDS, total, processed,
  rows: pairs.map(([index, label]) => ({cells: ['L-' + (401 + index), 'Account ' + index, label], sources: ['crm'], index, key: 'L-' + (401 + index)})),
  tally
});
const ledgerRows = host => all(host, node => node.tagName === 'TR' && node.getAttribute('data-row-index') !== null);
const order = host => ledgerRows(host).map(row => row.getAttribute('data-row-index'));
const stateOf = row => row.getAttribute('data-state');
const outcomeText = row => row.children[2].textContent;

test('a plan that names its records draws one waiting row per record before any decision', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  surface.preview(planEvent(3));

  const host = surface.element;
  const table = one(previewRegion(host), node => node.tagName === 'TABLE');
  assert.deepEqual(all(table, node => node.tagName === 'TH').map(node => node.textContent), ['Lead ID', 'Account', 'Label'],
    'a column only the finished object fills (Evidence) is not drawn empty for the whole run');
  assert.deepEqual(order(host), ['0', '1', '2']);
  assert.deepEqual(ledgerRows(host).map(stateOf), ['waiting', 'waiting', 'waiting']);
  assert.deepEqual(ledgerRows(host).map(row => row.children[0].textContent), ['L-401', 'L-402', 'L-403'],
    'the first cell is the record itself, with nothing added to it');
  assert.deepEqual(ledgerRows(host).map(outcomeText), ['Waiting', 'Waiting', 'Waiting']);
  assert.equal(noteOf(host).textContent, '0 of 3 records decided.');
  assert.equal(all(host, node => node.className === 'ls-tally').length, 0, 'no tally before the server sends one');
  const blocks = host.children.map(node => node.className).filter(name => /ls-(sources|preview)/.test(name));
  assert.deepEqual(blocks, ['ls-block ls-preview', 'ls-block ls-sources'], 'the ledger leads; the records it reads follow');
});

test('a deciding record is marked, and its decided row is the same node, inked in place', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const host = surface.element;
  surface.preview(planEvent(3));
  const waitingNode = ledgerRows(host)[1];

  surface.preview(deciding(1, 0, 3));
  assert.deepEqual(order(host), ['1', '0', '2'], 'the record the server took is the next one');
  assert.equal(stateOf(waitingNode), 'deciding');
  assert.equal(outcomeText(waitingNode), 'Deciding');

  surface.preview(decidedRows([[1, 'Covered']], 1, 3, [{outcome: 'Covered', count: 1}]));
  const decided = ledgerRows(host).find(row => row.getAttribute('data-row-index') === '1');
  assert.equal(decided, waitingNode, 'the reader keeps the same row node');
  assert.equal(stateOf(decided), 'decided');
  assert.equal(outcomeText(decided), 'Covered');
  assert.deepEqual(ledgerRows(host).map(stateOf), ['decided', 'waiting', 'waiting']);
  assert.equal(one(decided, node => node.className === 'ls-chip').textContent, 'crm', 'evidence chips arrive with the decision');
  assert.equal(noteOf(host).textContent, '1 of 3 records decided.');
  const tally = one(host, node => node.className === 'ls-tally');
  assert.equal(tally.getAttribute('role'), 'group');
  assert.deepEqual(tally.children.map(chip => chip.textContent), ['Covered1']);
});

test('the tally is the server\'s count for the whole run, never a sum of the rows on screen', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const host = surface.element;
  surface.preview(planEvent(45));
  assert.equal(ledgerRows(host).length, 40, 'the ledger is bounded like every preview');
  assert.equal(noteOf(host).textContent, '0 of 45 records decided. Showing 40 of 45.');

  const forty = Array.from({length: 40}, (_, index) => [index, 'Covered']);
  surface.preview(decidedRows(forty, 45, 45, [{outcome: 'Covered', count: 44}, {outcome: null, count: 1}]));
  const chips = one(host, node => node.className === 'ls-tally').children;
  assert.deepEqual(chips.map(chip => chip.textContent), ['Covered44', 'Undecided1']);
  assert.equal(chips[1].getAttribute('data-undecided'), '', 'an undecided count is not drawn as a label');
  assert.equal(noteOf(host).textContent, '45 of 45 records decided. Showing 40 of 45.');
});

test('an amendment moves only the waiting rows into the server\'s order', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const host = surface.element;
  surface.preview(planEvent(4));
  surface.preview(deciding(0, 0, 4));
  surface.preview(decidedRows([[0, 'Covered']], 1, 4, [{outcome: 'Covered', count: 1}]));
  surface.preview(deciding(1, 1, 4));

  surface.amend({type: 'amendment', order: [{index: 3, id: 'L-404'}, {index: 2, id: 'L-403'}]});
  assert.deepEqual(order(host), ['0', '1', '3', '2'], 'decided first, then the record being decided, then the new order');
  assert.deepEqual(ledgerRows(host).map(stateOf), ['decided', 'deciding', 'waiting', 'waiting']);

  surface.amend({type: 'amendment', order: []});
  surface.amend(null);
  assert.deepEqual(order(host), ['0', '1', '3', '2'], 'an empty or broken amendment changes nothing');
});

test('stop keeps the decided rows, marks the rest not reached, and says nothing was saved', () => {
  const doc = makeDocument();
  const mount = mountFor(doc);
  mount.setAttribute('hidden', '');
  const surface = LiveSurface.start({document: doc, mount, onSteer() {}});
  const host = surface.element;
  surface.preview(planEvent(4));
  surface.preview(deciding(0, 0, 4));
  surface.preview(decidedRows([[0, 'Covered']], 1, 4, [{outcome: 'Covered', count: 1}]));
  surface.preview(deciding(1, 1, 4));

  surface.stop();
  assert.equal(surface.stopped, true);
  assert.equal(one(host, node => node.tagName === 'H2').textContent, 'Stopped');
  assert.deepEqual(ledgerRows(host).map(stateOf), ['decided', 'not-reached', 'not-reached', 'not-reached']);
  assert.deepEqual(ledgerRows(host).map(outcomeText), ['Covered', 'Not reached', 'Not reached', 'Not reached']);
  assert.equal(statusLine(host).textContent, 'Stopped after 1 of 4 records was decided. These rows were not saved.');
  assert.equal(steerForm(host), null, 'a stopped run cannot be steered');

  surface.preview(decidedRows([[0, 'Covered'], [1, 'Assign']], 2, 4, [{outcome: 'Covered', count: 1}]));
  surface.status('late');
  assert.equal(outcomeText(ledgerRows(host)[1]), 'Not reached', 'a late event changes nothing');

  let dismissed = 0;
  const kept = LiveSurface.start({document: doc, mount, onDismiss() { dismissed++; }});
  assert.equal(mount.children.length, 1, 'the next run replaces a stopped panel');
  assert.equal(mount.children[0], kept.element);
  kept.preview(planEvent(2));
  kept.stop();
  one(kept.element, node => node.className === 'ls-dismiss').fire('click');
  assert.equal(mount.children.length, 0);
  assert.equal(dismissed, 1, 'the page is told, so it can put the caret back');
  assert.equal(mount.getAttribute('hidden'), '', 'the empty mount is hidden again');
});

// A long run sends its rows in batches (past the visible prefix, every few decisions), but it
// announces every start. Decisions run one at a time, so a record the server has moved past is
// decided even before its row arrives. (Review finding: such rows went back to Waiting, and Stop
// called them Not reached while counting them as decided.)
const batchedRun = (surface) => {
  const covered = (count) => [{outcome: 'Covered', count}];
  surface.preview(planEvent(45));
  surface.preview(Object.assign(deciding(0, 0, 45), {tally: []}));
  surface.preview(decidedRows([[0, 'Covered']], 1, 45, covered(1)));
  surface.preview(Object.assign(deciding(1, 1, 45), {tally: covered(1)}));
  surface.preview(Object.assign(deciding(2, 2, 45), {tally: covered(2)}));
  surface.preview(Object.assign(deciding(3, 3, 45), {tally: covered(3)}));
};

test('a record the run moved past reads Decided until its batched row arrives, then inks in place', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  const host = surface.element;
  batchedRun(surface);
  const rows = ledgerRows(host);
  assert.deepEqual(order(host).slice(0, 5), ['0', '1', '2', '3', '4'], 'records stay in the order they were decided');
  assert.deepEqual(rows.slice(0, 5).map(stateOf), ['decided', 'decided', 'decided', 'deciding', 'waiting']);
  assert.deepEqual(rows.slice(0, 4).map(outcomeText), ['Covered', 'Decided', 'Decided', 'Deciding']);
  assert.equal(noteOf(host).textContent, '3 of 45 records decided. Showing 40 of 45.');
  assert.deepEqual(one(host, node => node.className === 'ls-tally').children.map(chip => chip.textContent), ['Covered3'],
    'each start carries the whole-run tally, so the counts do not wait for a batch');

  surface.preview(decidedRows([[0, 'Covered'], [1, 'Follow up'], [2, 'Covered']], 3, 45,
    [{outcome: 'Covered', count: 2}, {outcome: 'Follow up', count: 1}]));
  assert.equal(ledgerRows(host)[1], rows[1], 'the same row node takes its label');
  assert.deepEqual(rows.slice(0, 4).map(outcomeText), ['Covered', 'Follow up', 'Covered', 'Deciding']);
  assert.equal(one(rows[1], node => node.className === 'ls-verdict').getAttribute('data-pending'), null);
});

test('stop keeps a record the run moved past as decided, even before its row arrived', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc), onSteer() {}});
  const host = surface.element;
  batchedRun(surface);
  surface.stop();
  assert.deepEqual(ledgerRows(host).slice(0, 5).map(stateOf), ['decided', 'decided', 'decided', 'not-reached', 'not-reached']);
  assert.deepEqual(ledgerRows(host).slice(0, 4).map(outcomeText), ['Covered', 'Decided', 'Decided', 'Not reached']);
  assert.equal(statusLine(host).textContent, 'Stopped after 3 of 45 records were decided. These rows were not saved.',
    'the message and the rows agree');
});

test('stop with nothing on screen removes the panel, and clearStopped leaves a running panel alone', () => {
  const doc = makeDocument();
  const mount = mountFor(doc);
  const empty = LiveSurface.start({document: doc, mount});
  empty.status('Reading…');
  empty.stop();
  assert.equal(mount.children.length, 0, 'there is nothing to keep');

  const running = LiveSurface.start({document: doc, mount});
  running.preview(planEvent(2));
  LiveSurface.clearStopped();
  assert.equal(mount.children.length, 1, 'a run in progress is ended only by its own run');
  running.stop();
  LiveSurface.clearStopped();
  assert.equal(mount.children.length, 0, 'the page can clear a stopped panel when it moves on');
});

test('a plan without slots keeps the free-form preview, and broken slots are ignored', () => {
  const doc = makeDocument();
  const surface = LiveSurface.start({document: doc, mount: mountFor(doc)});
  surface.preview({type: 'work-preview', stage: 'plan', title: 'Plain', fields: ['A'], rows: [], slots: [null, {index: -1}, {index: 1.5}]});
  assert.equal(surface.element.getAttribute('data-ledger'), null);
  const blocks = surface.element.children.map(node => node.className).filter(name => /ls-(sources|preview)/.test(name));
  assert.deepEqual(blocks, ['ls-block ls-sources', 'ls-block ls-preview'], 'the free-form panel keeps its order');
  surface.preview({type: 'work-preview', stage: 'rows', title: 'Plain', fields: ['A'], rows: [{cells: ['one'], sources: []}]});
  assert.deepEqual(rowsOf(surface.element).map(rowText), [['one']]);
  surface.amend({type: 'amendment', order: [{index: 0}]});
  assert.deepEqual(rowsOf(surface.element).map(rowText), [['one']], 'an amendment needs a ledger');
});

test('motion is one-shot: no loop, no timer, no keyframes', async () => {
  const source = await readFile(new URL('./live-surface.js', import.meta.url), 'utf8');
  const css = await readFile(new URL('./live-surface.css', import.meta.url), 'utf8');
  assert.equal(/Infinity|iterations|setTimeout|setInterval|requestAnimationFrame/.test(source), false);
  assert.equal(/infinite|@keyframes/.test(css), false);
});
