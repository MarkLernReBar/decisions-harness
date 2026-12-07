// node --test prototype/allocation-tool.test.mjs
// Loads the classic feature script the way the workspace does, with a stub registry and
// no DOM. Rendering and clicks are proven in allocation_tool_browser_test.py.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';

const dir = fileURLToPath(new URL('.', import.meta.url));

async function load(registry = true) {
  const source = await readFile(dir + 'allocation-tool.js', 'utf8');
  const registered = [];
  const window = registry ? {CanvasInteractions: {register: (feature) => registered.push(feature)}} : {};
  const context = vm.createContext({window, console, fetch: async () => { throw new Error('no fetch in this test'); }, Promise, Date, Math, Number, String, JSON, Object, Array, Set, Map});
  const script = new vm.Script(source, {
    filename: dir + 'allocation-tool.js',
    importModuleDynamically: (specifier) => import(pathToFileURL(dir + specifier.replace(/^\.\//, '')).href)
  });
  script.runInContext(context);
  return {registered, window};
}

const fields = ['Territory', 'Owner', 'Pipeline', 'Quota'];
const object = (rows, cols = fields) => ({fields: cols, rows: rows.map((cells) => ({cells, sources: []}))});
const ctxFor = (obj, extra = {}) => ({
  record: {id: 'r1', name: 'Roster', revisions: [], interactions: {}},
  records: [],
  rev: {at: 't1', object: obj},
  refresh() {},
  persist() {},
  ...extra
});
const rows4 = [['T1', 'Ana', '$1', '$1'], ['T2', 'Ben', '$1', '$1']];

test('registers one interaction with the expected id, title and render hook', async () => {
  const {registered} = await load();
  assert.equal(registered.length, 1);
  const [feature] = registered;
  assert.equal(feature.id, 'allocation-tool');
  assert.equal(typeof feature.title, 'string');
  assert.equal(typeof feature.render, 'function');
  assert.equal(typeof feature.available, 'function');
  assert.equal(typeof feature.handlePrompt, 'function');
});

test('without the shared registry the script refuses to load rather than failing silently', async () => {
  await assert.rejects(load(false), /canvas-actions\.js loaded before it/);
});

test('available only for an object with at least four columns and two rows', async () => {
  const {registered} = await load();
  const [feature] = registered;
  assert.equal(feature.available(ctxFor(object(rows4))), true);
  assert.equal(feature.available(ctxFor(object(rows4.slice(0, 1)))), false);
  assert.equal(feature.available(ctxFor(object(rows4.map((r) => r.slice(0, 2)), ['A', 'B']))), false);
  assert.equal(feature.available({record: {id: 'x'}, rev: {}}), false);
});

test('handlePrompt declines a request with no demonstrated move, a non-matching intent, or too little object', async () => {
  const {registered} = await load();
  const [feature] = registered;
  const ctx = ctxFor(object(rows4));
  const intent = 'Make me a tool to balance the rest against quota';
  assert.equal(feature.handlePrompt(ctx, intent), false, 'no demonstration yet');
  assert.equal(feature.handlePrompt(ctx, 'Summarise the roster'), false);
  assert.equal(feature.handlePrompt(ctx, 'Make me a tool to track churn'), false);
  assert.equal(feature.handlePrompt(ctxFor(object(rows4.slice(0, 1))), intent), false);
  assert.equal(feature.handlePrompt(ctxFor(object(rows4.map((r) => r.slice(0, 2)), ['A', 'B'])), intent), false);
  assert.equal(feature.handlePrompt({record: {id: 'x'}, rev: {}}, intent), false);
});
