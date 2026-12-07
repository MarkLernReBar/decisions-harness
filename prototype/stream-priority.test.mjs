// Run from the project root: node --test prototype/stream-priority.test.mjs
//
// The client feature, loaded as the browser loads it (a classic script in a window-like
// context). A stand-in registry records what the feature registers; no DOM is needed for
// the reducer, placement and disposal checks. The rendered toolbar is checked in the browser
// (stream_priority_browser_test.py).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const source = readFileSync(fileURLToPath(new URL('./stream-priority.js', import.meta.url)), 'utf8');

function load() {
  const registered = [];
  const windowLike = {
    CanvasInteractions: {
      register(feature) { registered.push(feature); },
      button(label, onclick) { return {label, onclick}; }
    }
  };
  windowLike.window = windowLike;
  vm.runInNewContext(source, windowLike, {filename: 'stream-priority.js'});
  return {api: windowLike.CanvasStreamPriority, registered, windowLike};
}

const runControl = (overrides = {}) => ({
  type: 'run-control',
  runId: 'run-1',
  capability: 'cap-run-1-secret',
  total: 6,
  pending: 6,
  finished: 0,
  owner: {field: 'Assigned owner', blank: 2, filled: 4},
  controls: [{id: 'unassigned-first', label: 'Unassigned first', field: 'Assigned owner', state: 'blank'}],
  ...overrides
});

test('the feature registers at page placement, so its onStream sees the first run-control', () => {
  const {registered} = load();
  assert.equal(registered.length, 1);
  const feature = registered[0];
  assert.equal(feature.id, 'stream-priority');
  assert.equal(feature.placement, 'page', 'surface placement would filter the first event out');
  assert.equal(typeof feature.onStream, 'function');
  assert.equal(typeof feature.dispose, 'function');
});

test('the toolbar is offered only once a run has offered controls, and never before its first event', () => {
  const {registered, api} = load();
  const feature = registered[0];
  assert.equal(feature.available({}), false, 'no run yet');
  feature.onStream({}, runControl());
  assert.equal(feature.available({}), true);
  assert.equal(api.reduceEvent(runControl({runId: 'run-1'})), false, 'a repeated control does not replace the run');
});

test('a run with no owner column offers nothing and says why, without showing a capability', () => {
  const {api} = load();
  api.reduceEvent(runControl({
    runId: 'run-2', capability: 'cap-2', controls: [],
    owner: {field: null, blank: 0, filled: 0, reason: 'No column names an owner, so no owner steering is offered.'}
  }));
  const run = api.__runs.get('run-2');
  assert.deepEqual(run.controls, []);
  assert.match(run.message, /No column names an owner/);
});

test('an amendment updates order and counts in place, and adds the restore control once', () => {
  const {api} = load();
  api.reduceEvent(runControl());
  api.reduceEvent({type: 'work-preview', stage: 'rows', processed: 2, total: 6, rows: []});
  assert.match(api.statusLine(api.__runs.get('run-1')), /2 of 6 records decided; 4 remaining/);
  api.reduceEvent({
    type: 'amendment', runId: 'run-1', sequence: 1, control: 'unassigned-first', label: 'Unassigned first',
    applied: true, finished: 2, pending: 3,
    order: [{index: 3, id: 'L-404'}, {index: 5, id: 'L-406'}, {index: 4, id: 'L-405'}]
  });
  const run = api.__runs.get('run-1');
  assert.equal(run.finished, 2);
  assert.equal(run.pending, 3);
  assert.match(api.statusLine(run), /Unassigned first applied after 2 of 6 records had finished/);
  assert.match(api.statusLine(run), /next L-404, L-406, L-405/);
  assert.deepEqual(run.controls.map(c => c.id), ['unassigned-first', 'original-order']);
  api.reduceEvent({
    type: 'amendment', runId: 'run-1', sequence: 2, control: 'original-order', label: 'Original order',
    applied: true, finished: 3, pending: 2, order: []
  });
  assert.equal(run.controls.filter(c => c.id === 'original-order').length, 1, 'restore is not duplicated');
});

test('an amendment for another run is ignored', () => {
  const {api} = load();
  api.reduceEvent(runControl());
  assert.equal(api.reduceEvent({type: 'amendment', runId: 'other', control: 'unassigned-first', order: [], finished: 1}), false,
    'an amendment naming another run changes nothing');
  assert.equal(api.__runs.get('run-1').applied.length, 0);
});

test('the capability is dropped when the answer arrives', () => {
  const {api} = load();
  api.reduceEvent(runControl());
  api.reduceEvent({type: 'answer', text: 'done'});
  const run = api.__runs.get('run-1');
  assert.equal(run.capability, '');
  assert.equal(run.finishedRun, true);
  assert.equal(api.reduceEvent({type: 'amendment', runId: 'run-1', control: 'unassigned-first', order: [], finished: 6}), false,
    'a finished run takes no further amendments');
});

test('cancelling before any answer disposes the run: no steering remains after dispose', () => {
  const {registered, api} = load();
  const feature = registered[0];
  feature.onStream({}, runControl());
  assert.equal(feature.available({}), true);
  feature.dispose();
  assert.equal(feature.available({}), false, 'a cancelled run is not steerable');
  assert.equal(api.__runs.get('run-1').capability, '', 'the capability is dropped on cancel');
  // A later event from the cancelled stream cannot revive the run.
  assert.equal(api.reduceEvent({type: 'amendment', runId: 'run-1', control: 'unassigned-first', order: [], finished: 1}), false);
});

test('an error ends a run and a new run replaces it as the current one', () => {
  const {api, registered} = load();
  api.reduceEvent(runControl({runId: 'run-a', capability: 'a'}));
  api.reduceEvent({type: 'error', message: 'stopped'});
  assert.equal(registered[0].available({}), false);
  api.reduceEvent(runControl({runId: 'run-b', capability: 'b'}));
  assert.equal(registered[0].available({}), true);
  assert.equal(api.__runs.get('run-b').capability, 'b');
  assert.equal(api.__runs.get('run-a').capability, '');
});

test('the host run-end event is terminal: it releases the capability and hides a Stop before any answer', () => {
  const {api, registered} = load();
  registered[0].onStream({}, runControl());
  assert.equal(registered[0].available({}), true);
  registered[0].onStream({}, {type: 'run-end'});
  assert.equal(registered[0].available({}), false, 'no toolbar after Stop');
  assert.equal(api.__runs.get('run-1').capability, '', 'capability released');
  assert.equal(api.reduceEvent({type: 'amendment', runId: 'run-1', control: 'unassigned-first', order: [], finished: 0}), false);
});

// Regression: the stream receipt for an applied change was overwritten by the HTTP
// acknowledgement that resolved after it. The receipt must survive either arrival order and
// later clicks.
const applied = (sequence, finished = 2, pending = 3) => ({
  type: 'amendment', runId: 'run-1', sequence, control: 'unassigned-first', label: 'Unassigned first',
  applied: true, finished, pending,
  order: [{index: 3, id: 'L-404'}, {index: 5, id: 'L-406'}, {index: 4, id: 'L-405'}]
});

test('receipt survives when the stream event arrives before the HTTP acknowledgement', () => {
  const {api} = load();
  api.reduceEvent(runControl());
  const run = api.__runs.get('run-1');
  api.reduceEvent(applied(1));
  api.applyAck(run, {accepted: true, sequence: 1, finished: 2, pending: 3});
  const line = api.statusLine(run);
  assert.match(line, /Unassigned first applied after 2 of 6 records had finished/);
  assert.doesNotMatch(line, /Accepted/, 'the acknowledgement does not replace the receipt');
});

test('receipt survives when the HTTP acknowledgement arrives first, then the stream event', () => {
  const {api} = load();
  api.reduceEvent(runControl());
  const run = api.__runs.get('run-1');
  api.applyAck(run, {accepted: true, sequence: 1});
  assert.match(api.statusLine(run), /Accepted/, 'interim acknowledgement is shown');
  api.reduceEvent(applied(1));
  const line = api.statusLine(run);
  assert.match(line, /Unassigned first applied after 2 of 6 records/);
  assert.doesNotMatch(line, /Accepted/, 'the receipt replaces the interim notice');
});

test('a later click keeps the earlier receipt; a stale acknowledgement cannot overwrite a newer receipt', () => {
  const {api} = load();
  api.reduceEvent(runControl());
  const run = api.__runs.get('run-1');
  api.reduceEvent(applied(1, 2, 3));
  api.reduceEvent({type: 'amendment', runId: 'run-1', sequence: 2, control: 'original-order', label: 'Original order',
    applied: true, finished: 3, pending: 2, order: []});
  // A stale acknowledgement for the first change, delivered late.
  api.applyAck(run, {accepted: true, sequence: 1});
  const line = api.statusLine(run);
  assert.match(line, /Original order applied after 3 of 6/, 'the newest receipt is kept');
  assert.doesNotMatch(line, /Accepted/);
});

test('a second click shows its in-flight notice beside the earlier receipt', () => {
  const {api} = load();
  api.reduceEvent(runControl());
  const run = api.__runs.get('run-1');
  api.reduceEvent(applied(1));
  run.notice = 'Applying original order…';
  const line = api.statusLine(run);
  assert.match(line, /Unassigned first applied after 2 of 6/, 'earlier receipt stays visible while the next click is in flight');
  assert.match(line, /Applying original order/);
  api.applyFailure(run, 'The run is finished, so it can no longer be steered.');
  assert.match(api.statusLine(run), /Unassigned first applied after 2 of 6/, 'a failed request leaves the receipt');
  assert.match(api.statusLine(run), /can no longer be steered/);
});
