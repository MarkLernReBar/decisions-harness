// Node tests for the canvas interaction registry and host.
// Run: node --test prototype/canvas-actions.test.mjs
// The script runs in a vm context with a small fake DOM (no browser needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.className = '';
    this.textContent = '';
    this.value = undefined;
    this.isConnected = true;
    this.focused = false;
  }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null; }
  append(...nodes) {
    nodes.forEach((node) => {
      if (typeof node !== 'string') { node.parent = this; }
      this.children.push(node);
    });
  }
  replaceChildren() { this.children.forEach((c) => { if (typeof c !== 'string') c.parent = null; }); this.children = []; }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
    this.isConnected = false;
  }
  focus() { this.focused = true; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event = {}) { (this.listeners[type] || []).forEach((fn) => fn(event)); }
  querySelector(selector) {
    for (const child of this.children) {
      if (typeof child === 'string') continue;
      if (child.tagName === selector.toUpperCase()) return child;
      const inner = child.querySelector(selector);
      if (inner) return inner;
    }
    return null;
  }
}

function loadRegistry() {
  const sandbox = {
    console: { error() {}, warn() {} },
    document: { createElement: (tag) => new FakeNode(tag) },
    Map, Set, Promise, JSON, Object, Array, Number, Error, TypeError, Math, String
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const source = fs.readFileSync(path.join(here, 'canvas-actions.js'), 'utf8');
  vm.runInContext(source, sandbox, { filename: 'canvas-actions.js' });
  return sandbox;
}

function freshRegistry() {
  const sandbox = loadRegistry();
  return { api: sandbox.CanvasInteractions, sandbox };
}

// The vm context has its own realm, so compare plain copies.
const plain = (value) => JSON.parse(JSON.stringify(value));

function ctxFor(record, extra = {}) {
  const report = [];
  const rev = { id: 'rev-1', interactions: undefined, object: { fields: ['A'], rows: [] } };
  const ctx = {
    record: record === undefined ? { id: 'rec-1', interactions: undefined } : record,
    rev,
    object: rev.object,
    records: [],
    skills: [],
    editable: true,
    report: (message) => report.push(message),
    ...extra
  };
  ctx.reports = report;
  return ctx;
}

test('register accepts a feature and rejects malformed ones', () => {
  const { api } = freshRegistry();
  const render = () => {};
  assert.equal(api.register({ id: 'change-inspector', title: 'Change inspector', render }), 'change-inspector');
  assert.throws(() => api.register({ id: 'Bad Id', title: 'x', render }), /lowercase/);
  assert.throws(() => api.register({ id: 'change-inspector', title: 'again', render }), /already registered/);
  assert.throws(() => api.register({ id: 'no-render', title: 'x' }), /render/);
  assert.throws(() => api.register({ id: 'bad-hook', title: 'x', render, onEdit: 'nope' }), /onEdit/);
  assert.throws(() => api.register({ id: 'bad-place', title: 'x', render, placement: 'dock' }), /placement/);
  assert.throws(() => api.register({ id: 'empty-title', title: '  ', render }), /title/);
});

test('metadata sanitising keeps valid JSON and strips only prototype-unsafe keys', () => {
  const { api } = freshRegistry();
  const raw = JSON.parse('{"reconciliation":{"count":2,"nested":{"ok":true}},"__proto__":{"x":1},"Bad Id":{"a":1},"linked-selection":{"token":"abc","label":"keep","apiKey":"business field","fn":"text","constructor":"x"},"audience-brief":"not an object"}');
  const out = api.sanitizeBuckets(raw);
  assert.deepEqual(plain(Object.keys(out).sort()), ['linked-selection', 'reconciliation']);
  assert.deepEqual(plain(out.reconciliation), { count: 2, nested: { ok: true } });
  // Business field names that look like credentials are data, not secrets.
  assert.deepEqual(plain(out['linked-selection']), { token: 'abc', label: 'keep', apiKey: 'business field', fn: 'text' });
  assert.equal(Object.prototype.hasOwnProperty.call(out, '__proto__'), false);
  assert.deepEqual(plain(api.sanitizeBuckets(null)), {});
  assert.deepEqual(plain(api.sanitizeBuckets([])), {});
});

test('a round trip keeps 250 ids, spaced labels, long text and nested definitions unchanged', () => {
  const { api } = freshRegistry();
  const metrics = {};
  for (let i = 0; i < 250; i += 1) {
    metrics[`metric ${i} / Q${i % 4} "north" & ümlaut`] = { label: `Metric ${i}: ${'x'.repeat(5000)}`, rows: Array.from({ length: 400 }, (_, row) => row), weights: { 'record id with spaces': i } };
  }
  const bucket = { selections: metrics, definitions: { nested: { deeper: { deepest: { list: [[1, [2, [3, [4, [5, [6, [7]]]]]]]] } } } }, ratio: 0.125, flag: false, none: null };
  const raw = { 'decision-lens': bucket };
  const out = api.sanitizeBuckets(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(plain(out), JSON.parse(JSON.stringify(raw)));
  assert.equal(Object.keys(out['decision-lens'].selections).length, 250);
});

test('circular metadata is refused, not silently truncated', () => {
  const { api } = freshRegistry();
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.throws(() => api.sanitizeBuckets({ 'decision-lens': cyclic }), /circular/);
});

test('finalRequest keeps only the sanitised request fields and validates sources', () => {
  const { api } = freshRegistry();
  const out = api.finalRequest({
    prompt: 'compare',
    sources: [{ id: 's1', text: 'row' }],
    history: [{ role: 'user', content: 'x' }],
    previous: null,
    attached: [{ id: 'leaked', text: 'must not ride along' }]
  });
  assert.deepEqual(plain(out), {
    prompt: 'compare',
    sources: [{ id: 's1', text: 'row' }],
    history: [{ role: 'user', content: 'x' }],
    previous: null
  });
  assert.throws(() => api.finalRequest({ prompt: '  ' }), /prompt/);
  assert.throws(() => api.finalRequest({ prompt: 'x', sources: [{ id: 'bad' }] }), /id and text/);
  assert.throws(() => api.finalRequest({ prompt: 'x', history: 'none' }), /history/);
});

test('prepareRequest sends the hook result as the final sanitised request', async () => {
  const { api } = freshRegistry();
  api.register({
    id: 'scope-final',
    title: 'Scope final',
    render() {},
    scopeRequest: async (ctx, payload) => ({ prompt: payload.prompt + ' [scoped]', sources: [{ id: 'scoped', text: 'only this' }], history: [], previous: null, extra: 'dropped' })
  });
  const ctx = ctxFor();
  api.mountHost(new FakeNode('div'), ctx);
  api.openAction(ctx, 'scope-final');
  const sent = await api.prepareRequest(ctx, { prompt: 'follow up', sources: [{ id: 'attached', text: 'attached' }], history: [{ role: 'user', content: 'old' }], previous: { x: 1 } });
  assert.deepEqual(plain(sent), { prompt: 'follow up [scoped]', sources: [{ id: 'scoped', text: 'only this' }], history: [], previous: null });
});

test('notifyRevision passes null for a revision that opens a new record', () => {
  const { api } = freshRegistry();
  const calls = [];
  api.register({ id: 'revision-watch', title: 'Revision watch', render() {}, onRevision: (ctx, previous) => calls.push(previous) });
  api.notifyRevision(ctxFor(), null);
  api.notifyRevision(ctxFor(), { id: 'rev-0' });
  assert.equal(calls[0], null);
  assert.deepEqual(plain(calls[1]), { id: 'rev-0' });
});

test('bucketFor initialises a record or revision holder when absent', () => {
  const { api } = freshRegistry();
  const holder = { id: 'rev-1' };
  const bucket = api.bucketFor(holder, 'decision-lens');
  assert.deepEqual(plain(bucket), {});
  bucket.choice = 'b';
  assert.equal(holder.interactions['decision-lens'].choice, 'b');
  assert.equal(api.bucketFor(holder, 'decision-lens'), bucket);
  assert.throws(() => api.bucketFor(null, 'x'), TypeError);
});

test('list filters out actions whose available() is false or throws, reporting the throw', () => {
  const { api } = freshRegistry();
  const ctx = ctxFor();
  api.register({ id: 'on-one', title: 'On', render() {}, available: () => true, quick: true });
  api.register({ id: 'off-one', title: 'Off', render() {}, available: () => false });
  api.register({ id: 'throw-one', title: 'Broken', render() {}, available: () => { throw new Error('boom'); } });
  assert.deepEqual(plain(api.list(ctx).map((entry) => entry.id)), ['on-one']);
  assert.ok(ctx.reports.some((message) => /Broken could not finish: boom/.test(message)));
});

test('the host shows quick buttons and a picker, and a chosen action mounts its surface', () => {
  const { api, sandbox } = freshRegistry();
  let rendered = 0;
  api.register({ id: 'alpha', title: 'Alpha', group: 'Review', quick: true, render(ctx, body) { rendered += 1; body.append('alpha surface'); } });
  api.register({ id: 'beta', title: 'Beta', render() {} });
  const ctx = ctxFor();
  const container = new FakeNode('div');
  api.mountHost(container, ctx);

  const article = container.querySelector('article');
  assert.ok(article, 'article rendered');
  assert.equal(rendered, 0, 'no action mounted until chosen');
  const picker = article.querySelector('select');
  assert.deepEqual(plain(picker.children.map((o) => o.attrs.value)), ['', 'alpha', 'beta']);

  picker.value = 'beta';
  picker.dispatch('change');
  assert.equal(api.selectedFor(ctx), 'beta');
  const surface = container.querySelector('section');
  assert.equal(surface.attrs['data-interaction'], 'beta');

  picker.value = 'alpha';
  picker.dispatch('change');
  assert.equal(rendered, 1);
  assert.equal(api.selectedFor(ctx), 'alpha');
  assert.equal(ctx.record.interactions.alpha !== undefined, true, 'bucket initialised');
  assert.equal(ctx.rev.interactions.alpha !== undefined, true, 'revision bucket initialised');
  assert.ok(sandbox.CanvasInteractions);
});

test('selection is per result: a different record clears it', () => {
  const { api } = freshRegistry();
  api.register({ id: 'alpha', title: 'Alpha', render() {} });
  const first = ctxFor({ id: 'rec-1' });
  const container = new FakeNode('div');
  api.mountHost(container, first);
  api.openAction(first, 'alpha');
  assert.equal(api.selectedFor(first), 'alpha');
  const second = ctxFor({ id: 'rec-2' });
  api.mountHost(new FakeNode('div'), second);
  assert.equal(api.selectedFor(second), null);
  assert.equal(api.selectedFor(first), null);
});

test('handlePrompt runs only for the selected action and must answer a boolean', async () => {
  const { api } = freshRegistry();
  const seen = [];
  api.register({
    id: 'design-maker',
    title: 'Design maker',
    render() {},
    handlePrompt: async (ctx, text) => { seen.push(text); return text.startsWith('design'); }
  });
  const ctx = ctxFor();
  assert.equal(await api.handlePrompt(ctx, 'design a form'), false, 'no target, no handler');
  assert.deepEqual(seen, []);

  api.mountHost(new FakeNode('div'), ctx);
  api.openAction(ctx, 'design-maker');
  assert.equal(await api.handlePrompt(ctx, 'design a form'), true);
  assert.equal(await api.handlePrompt(ctx, 'summarise the rows'), false);
  assert.deepEqual(seen, ['design a form', 'summarise the rows']);

  api.reset();
  api.register({ id: 'loose', title: 'Loose', render() {}, handlePrompt: () => 'yes' });
  api.mountHost(new FakeNode('div'), ctx);
  api.openAction(ctx, 'loose');
  await assert.rejects(() => api.handlePrompt(ctx, 'x'), /true or false/);
});

test('prepareRequest rewrites the payload only for the selected action', async () => {
  const { api } = freshRegistry();
  api.register({
    id: 'scoped',
    title: 'Scoped',
    render() {},
    scopeRequest: async (ctx, payload) => ({ ...payload, prompt: payload.prompt + ' [scoped]', sources: [] })
  });
  const ctx = ctxFor();
  const payload = { prompt: 'follow up', sources: [{ id: 's1' }] };
  assert.deepEqual(plain(await api.prepareRequest(ctx, payload)), payload, 'unselected: unchanged');
  api.mountHost(new FakeNode('div'), ctx);
  api.openAction(ctx, 'scoped');
  const next = await api.prepareRequest(ctx, payload);
  assert.equal(next.prompt, 'follow up [scoped]');
  assert.deepEqual(plain(next.sources), []);
  assert.deepEqual(plain(payload.sources), [{ id: 's1' }], 'original payload not mutated');
});

test('prepareRequest refuses a hook that returns no request', async () => {
  const { api } = freshRegistry();
  api.register({ id: 'broken-scope', title: 'Broken scope', render() {}, scopeRequest: () => null });
  const ctx = ctxFor();
  api.mountHost(new FakeNode('div'), ctx);
  api.openAction(ctx, 'broken-scope');
  await assert.rejects(() => api.prepareRequest(ctx, { prompt: 'x' }), /did not return a request/);
});

test('edit, revision and decorate hooks receive their scope; errors are reported, not thrown', () => {
  const { api } = freshRegistry();
  const edits = [];
  let frozenPrevious = null;
  let decorated = null;
  api.register({
    id: 'watcher',
    title: 'Watcher',
    render() {},
    onEdit: (ctx, info) => edits.push(info),
    onRevision: (ctx, previous) => { frozenPrevious = previous; },
    decorate: (ctx, panel) => { decorated = panel; }
  });
  api.register({ id: 'faulty', title: 'Faulty', render() {}, onEdit() { throw new Error('edit failed'); } });
  const ctx = ctxFor();
  api.notifyEdit(ctx, { rowIndex: 0, field: 'A', before: '1', after: '2' });
  assert.deepEqual(plain(edits), [{ rowIndex: 0, field: 'A', before: '1', after: '2' }]);
  assert.ok(ctx.reports.some((message) => /Faulty could not finish: edit failed/.test(message)));

  const previous = { id: 'rev-0', object: { fields: ['A'], rows: [] } };
  api.notifyRevision(ctx, previous);
  assert.deepEqual(plain(frozenPrevious), previous);
  assert.equal(Object.isFrozen(frozenPrevious), true);
  assert.equal(Object.isFrozen(frozenPrevious.object.rows), true);

  const panel = new FakeNode('article');
  api.decorate(ctx, panel);
  assert.equal(decorated, panel);
});

test('stream events reach onStream in order, before a terminal event is handled', () => {
  const { api } = freshRegistry();
  const seen = [];
  api.register({ id: 'stream-watch', title: 'Stream watch', render() {}, onStream: (ctx, event) => seen.push(event.type) });
  const ctx = ctxFor(null);
  const emit = api.startStream(ctx);
  emit({ type: 'status', message: 'Reading' });
  emit({ type: 'work-preview' });
  seen.push('terminal-applied-after');
  emit({ type: 'answer' });
  assert.deepEqual(plain(seen), ['status', 'work-preview', 'terminal-applied-after', 'answer']);
});

test('page controls mount once, keep their surface across renders, and leave when unavailable', () => {
  const { api } = freshRegistry();
  let mounts = 0;
  let available = true;
  api.register({ id: 'page-stream', title: 'Stream priority', placement: 'page', available: () => available, render(ctx, body) { mounts += 1; body.append('controls'); } });
  const page = new FakeNode('div');
  const ctx = ctxFor(null);
  assert.deepEqual(plain(api.mountPage(page, ctx)), ['page-stream']);
  api.mountPage(page, ctx);
  assert.equal(mounts, 1, 'a re-render keeps the mounted control');
  available = false;
  assert.deepEqual(plain(api.mountPage(page, ctx)), []);
  assert.equal(page.children.length, 0);
});

test('button and select return SDK-shaped controls, and select reports changes', () => {
  const { api } = freshRegistry();
  const wrapper = api.button('Export', () => {});
  assert.equal(wrapper.tagName, 'UI-BUTTON');
  assert.equal(wrapper.querySelector('button').tagName, 'BUTTON');
  let picked = null;
  const field = api.select('Layout', [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], 'a', (value) => { picked = value; });
  const native = field.querySelector('select');
  assert.equal(native.value, 'a');
  native.value = 'b';
  native.dispatch('change');
  assert.equal(picked, 'b');
});

test('current() returns the registered context getter result, or null before one is set', () => {
  const { api } = freshRegistry();
  assert.equal(api.current(), null);
  api.setContextFactory(() => ({ record: null, editable: false }));
  assert.deepEqual(plain(api.current()), { record: null, editable: false });
});

test('allowLocal opts in harmless view controls and refuses handoff, export, save and destructive ones', () => {
  const { api } = freshRegistry();
  const view = api.allowLocal(new FakeNode('button'));
  // FakeNode sets no label: an unlabelled view control is allowed.
  assert.equal(view.getAttribute('data-agent-local'), 'view');

  const named = (tag, text) => { const node = new FakeNode(tag); node.textContent = text; return node; };
  assert.equal(api.allowLocal(named('button', 'Open evidence')).getAttribute('data-agent-local'), 'view');
  assert.equal(api.allowLocal(named('select', 'Action')).getAttribute('data-agent-local'), 'view');
  for (const text of ['Export CSV…', 'Save this rule', 'Hand off to team', 'Delete row', 'Send to CRM', 'Approve sign-off']) {
    assert.throws(() => api.allowLocal(named('button', text)), /refused/, text);
  }
  const submit = new FakeNode('button');
  submit.setAttribute('type', 'submit');
  assert.throws(() => api.allowLocal(submit), /submits a form/);
  const link = new FakeNode('a');
  link.setAttribute('href', '/file.csv');
  assert.throws(() => api.allowLocal(link), /link or download/);
  assert.throws(() => api.allowLocal(null), /control element/);
});

test('markViewControl marks a view control without throwing on row text that names an export', () => {
  const { api } = freshRegistry();
  const evidence = new FakeNode('button');
  evidence.textContent = 'Evidence for row 3: Export Corp';
  assert.equal(api.markViewControl(evidence), evidence);
  assert.equal(evidence.getAttribute('data-agent-local'), null);
  const open = new FakeNode('button');
  open.textContent = 'Evidence for row 1: Acme';
  api.markViewControl(open);
  assert.equal(open.getAttribute('data-agent-local'), 'view');
});


test('a first edit is observed before its comparison is available in the menu', () => {
  const {api} = freshRegistry();
  const events = [];
  api.register({ id: 'first-change', title: 'Compare reads', available: () => false, render() {}, onEdit: () => events.push('edit'), onRevision: () => events.push('revision') });
  api.notifyEdit({}, {field:'Amount',before:'48000',after:'50000',rowIndex:0});
  api.notifyRevision({}, null);
  assert.deepEqual(events, ['edit','revision']);
});

test('a followed selection scopes questions after reload while a passive inspector leaves connector intake available', async () => {
  const {api} = freshRegistry();
  const ctx = ctxFor({ id: 'r1' });
  api.register({id:'follow',title:'Follow',render(){},scopeActive:c=>c.follow===true,scopeRequest:(_c,p)=>({...p,history:[],previous:null,selection:{entities:[{id:'A'}]}})});
  api.register({id:'inspect',title:'Inspect',render(){}});
  assert.equal(api.scopesRequest(ctx),false);
  ctx.follow=true;
  assert.equal(api.scopesRequest(ctx),true);
  const request=await api.prepareRequest(ctx,{prompt:'which of these?',sources:[],history:[],previous:{title:'others'}});
  assert.equal(request.previous,null);
  assert.equal(request.selection.entities[0].id,'A');
});
test('a streaming feature receives the event that makes it visible', () => {
  const {api}=freshRegistry();
  const seen=[];
  api.register({id:'steer',title:'Steer',render(){},available:()=>false,onStream:(_c,e)=>seen.push(e.type)});
  api.startStream({})({type:'run-control'});
  assert.deepEqual(seen,['run-control']);
});

test('a feature cannot opt a save control into agent actions through the SDK select helper', () => {
  const {api, sandbox} = freshRegistry();
  const permitted = [];
  sandbox.OperatorSDK = {
    select(label) {
      const control = new FakeNode('ui-select');
      control.setAttribute('aria-label', label);
      return control;
    },
    allowLocal(control) { permitted.push(control); }
  };
  assert.throws(() => api.select('Save mapping', [], '', () => {}, {allowLocal:true}), /refused/);
  assert.equal(permitted.length, 0);
  const amount = api.select('Amount to compare', [], '', () => {}, {allowLocal:true});
  assert.equal(permitted[0], amount);
});
