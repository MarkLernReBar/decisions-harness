// Run from the project root: node --test prototype/steer-journey.test.mjs
//
// Journey: a mixed batch of leads is being decided and the operator pins "Unassigned first"
// after two rows have arrived. This drives the real request listener over HTTP (the same
// /api/work and /api/work/amend routes production uses). Only the model call is a
// deterministic stand-in: it returns one of the operator's own labels and blocks on a gate
// the test controls, so the amendment lands while a record is in flight. Nothing in the
// stand-in knows about owners; the ordering under test comes from the server's run control.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';

import {requestListener} from './live.mjs';
import {RunControl, RunRegistry, ownerColumn} from './run-amendment.mjs';

const PROMPT = 'For the inbound queue, give one worklist row per lead ID. Match the CRM export and the engagement '
  + 'export by Lead ID. Use the labels Assign, Follow up, Covered and show the evidence for each row.';
const CRM = {
  id: 'crm',
  title: 'crm-queue.csv',
  text: 'Lead ID,Account,Assigned owner,Age hours\n'
    + 'L-401,Copper Finch,Ren,18\n'
    + 'L-402,Blue Quarry,Kai,20\n'
    + 'L-403,Indigo Glass,Mira,19\n'
    + 'L-404,Ochre Loom,,6\n'
    + 'L-405,Harbor Pine,Ren,30\n'
    + 'L-406,Slate Row,,11'
};
const ACTIVITY = {
  id: 'activity',
  title: 'engagement.csv',
  text: 'Lead ID,Activity,Status\nL-401,Outbound call,Completed\nL-403,Outbound call,Scheduled\nL-405,Outbound call,Completed'
};
// Decision order the original export would give; the blank owners are L-404 and L-406.
const ORIGINAL = ['L-401', 'L-402', 'L-403', 'L-404', 'L-405', 'L-406'];

const SHAPE = {
  name: 'Inbound Queue Worklist',
  entity: 'lead',
  primary: {table: 'crm-queue', key: 'Lead ID'},
  join: [{table: 'engagement', as: 'collection', key: 'Lead ID'}],
  copy: [
    {label: 'Lead ID', table: 'crm-queue', column: 'Lead ID'},
    {label: 'Account', table: 'crm-queue', column: 'Account'},
    {label: 'Assigned owner', table: 'crm-queue', column: 'Assigned owner'},
    {label: 'Age hours', table: 'crm-queue', column: 'Age hours'}
  ]
};

// Every wait in this file is bounded: a missed event fails the test in seconds instead of
// holding the test runner until the file times out.
const WAIT_MS = 15000;
function bounded(promise, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out after ' + WAIT_MS + ' ms waiting for ' + label)), WAIT_MS);
    })
  ]).finally(() => clearTimeout(timer));
}

// A stand-in model for one decision. It chooses the first operator label offered, and records
// which record it decided from. Calls named in `holds` wait until the test releases them.
function standIn() {
  const decided = [];
  const holds = new Map();
  const entered = new Map();
  const releases = [];
  return {
    decided,
    hold(call) {
      let release;
      holds.set(call, new Promise(resolve => { release = resolve; }));
      releases.push(release);
      return release;
    },
    // Releases every held decision; used in finally so a failed test cannot leave a socket
    // waiting on a gate.
    releaseAll() {
      releases.forEach(release => release());
    },
    entered(call) {
      return bounded(new Promise(resolve => {
        if (decided.length >= call) return resolve();
        entered.set(call, resolve);
      }), 'decision ' + call + ' to start');
    },
    async complete({messages, schema}) {
      // The shape plan (which table is one row per lead, and which columns are copied) is
      // the same planning answer relational-work.test.mjs stubs. It is not a decision.
      if (schema.properties.copy) return {content: JSON.stringify(SHAPE), tokens: 1};
      const body = messages.at(-1).content;
      const match = /Identity\n\s+[^:\n]+: (.*)$/m.exec(body);
      assert.ok(match, 'the decision request names its record');
      const key = match[1].trim();
      decided.push(key);
      const call = decided.length;
      entered.get(call)?.();
      if (holds.has(call)) await holds.get(call);
      const allowed = schema.properties.choice.enum.filter(id => id !== 'unknown_outcome');
      return {content: JSON.stringify({reason: 'Decided from the joined record.', choice: allowed[0]}), tokens: 1};
    }
  };
}

async function serve(stand) {
  const state = {ready: {rank: 'rank', answer: 'answer'}, call: stand, authority: null, runs: new RunRegistry()};
  const server = createServer(requestListener(state));
  const sockets = new Set();
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  state.authority = '127.0.0.1:' + server.address().port;
  const controllers = [];
  const origin = 'http://' + state.authority;
  return {
    state, origin,
    // A client stream opened through this helper is aborted on close.
    track(controller) { controllers.push(controller); return controller; },
    close: async () => {
      stand.releaseAll();
      controllers.forEach(controller => controller.abort());
      server.closeAllConnections();
      sockets.forEach(socket => socket.destroy());
      await new Promise(ok => server.close(ok));
    }
  };
}

// Reads NDJSON events from one streaming response as they arrive.
function eventReader(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const queue = [];
  let waiting = null;
  let done = false;
  (async () => {
    for (;;) {
      const {value, done: finished} = await reader.read();
      if (finished) break;
      buffer += decoder.decode(value, {stream: true});
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) queue.push(JSON.parse(line));
      }
      if (waiting) { waiting(); waiting = null; }
    }
    done = true;
    if (waiting) { waiting(); waiting = null; }
  })();
  const all = [];
  const next = () => new Promise(resolve => { waiting = resolve; });
  return {
    all,
    async until(predicate) {
      for (;;) {
        while (queue.length) {
          const event = queue.shift();
          all.push(event);
          if (predicate(event)) return event;
        }
        if (done) throw new Error('stream ended before the expected event; saw ' + all.map(e => e.type).join(','));
        await bounded(next(), 'a stream event');
      }
    },
    async drain() {
      for (;;) {
        while (queue.length) all.push(queue.shift());
        if (done) return all;
        await bounded(next(), 'the stream to end');
      }
    },
    cancel() { reader.cancel().catch(() => {}); }
  };
}

async function startRun(h, sources = [CRM, ACTIVITY]) {
  const controller = h.track(new AbortController());
  return bounded(fetch(h.origin + '/api/work', {
    method: 'POST',
    headers: {Origin: h.origin, 'Content-Type': 'application/json', Accept: 'application/x-ndjson'},
    body: JSON.stringify({prompt: PROMPT, sources, history: [], previous: null}),
    signal: controller.signal
  }), 'the run to open');
}

function amend(origin, runId, capability, control, extra = {}) {
  return fetch(origin + '/api/work/amend', {
    method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'application/json', 'X-Run-Capability': capability, ...extra.headers},
    body: JSON.stringify(extra.body ?? {runId, control})
  });
}

test('the run offers the owner control before any record is decided', async () => {
  const stand = standIn();
  const h = await serve(stand); const {origin} = h; const close = h.close;
  try {
    const release = stand.hold(1);
    const response = await startRun(h);
    assert.equal(response.status, 200);
    const reader = eventReader(response);
    const control = await reader.until(e => e.type === 'run-control');
    assert.equal(reader.all.filter(e => e.type === 'work-preview' && e.stage === 'rows').length, 0,
      'no row is previewed before the control arrives');
    assert.ok(stand.decided.length <= 1, 'at most the first held decision has started');
    assert.equal(control.total, 6);
    assert.equal(control.owner.field, 'Assigned owner');
    assert.deepEqual([control.owner.blank, control.owner.filled], [2, 4]);
    assert.deepEqual(control.controls.map(c => c.id), ['unassigned-first']);
    assert.match(control.capability, /^[A-Za-z0-9_-]{43}$/, 'a 256-bit capability');
    release();
    await reader.drain();
  } finally {
    await close();
  }
});

test('pinning Unassigned first mid-run reorders only the records not yet started, once each, in one run', async () => {
  const stand = standIn();
  const h = await serve(stand); const {origin, state} = h; const close = h.close;
  try {
    // Hold the third decision: it has started when the amendment arrives.
    const release = stand.hold(3);
    const response = await startRun(h);
    const reader = eventReader(response);
    const control = await reader.until(e => e.type === 'run-control');
    await reader.until(e => e.type === 'work-preview' && e.stage === 'rows' && e.processed === 2);
    await stand.entered(3);

    const ack = await amend(origin, control.runId, control.capability, 'unassigned-first');
    assert.equal(ack.status, 200);
    const ackBody = await ack.json();
    assert.equal(ackBody.accepted, true);
    assert.equal(ackBody.finished, 2, 'two rows had finished when the change was accepted');
    assert.equal(ackBody.pending, 3, 'the started record is not counted as pending');

    release(); // The held record finishes; the run continues without a restart.
    const amendment = await reader.until(e => e.type === 'amendment');
    assert.deepEqual(amendment.order.map(item => item.id), ['L-404', 'L-406', 'L-405']);
    await reader.drain();
    const events = reader.all;
    const answer = events.find(e => e.type === 'answer');
    assert.ok(answer, 'the run ends with one answer');
    assert.equal(events.filter(e => e.type === 'answer' || e.type === 'error').length, 1, 'exactly one terminal event');

    // Decisions: the started record first, then the unassigned ones, then the rest.
    assert.deepEqual(stand.decided, ['L-401', 'L-402', 'L-403', 'L-404', 'L-406', 'L-405']);
    // Every eligible record exactly once, and no second run started.
    assert.equal(new Set(stand.decided).size, 6);
    assert.equal(stand.decided.length, 6);

    const object = answer.object;
    assert.equal(object.rows.length, 6);
    assert.deepEqual(object.rows.map(row => row.cells[0]), ORIGINAL, 'the finished object keeps the export order');
    const previews = events.filter(e => e.type === 'work-preview' && e.stage === 'rows');
    const arrival = previews.at(-1).rows.map(row => row.key);
    assert.deepEqual(arrival, ['L-401', 'L-402', 'L-403', 'L-404', 'L-406', 'L-405'], 'preview rows arrive in decision order');
    assert.deepEqual(previews.at(-1).rows.map(row => row.index), [0, 1, 2, 3, 5, 4], 'each row keeps its original index');
    assert.ok(answer.text.includes('6 rows'), 'summary reports six rows');
    assert.ok(answer.object.notes.some(note => /Steering: “Unassigned first” was applied after 2 of 6/.test(note)),
      'the record says when the change took effect');
    assert.equal(state.runs.size, 0, 'the run is removed when its response closes');
  } finally {
    await close();
  }
});

test('an amendment cannot be reused after the run finishes, and a wrong capability reaches nothing', async () => {
  const stand = standIn();
  const h = await serve(stand); const {origin, state} = h; const close = h.close;
  try {
    const response = await startRun(h);
    const reader = eventReader(response);
    const control = await reader.until(e => e.type === 'run-control');
    await reader.drain();
    const late = await amend(origin, control.runId, control.capability, 'unassigned-first');
    assert.equal(late.status, 404, 'a finished run is no longer addressable');
    assert.equal(state.runs.size, 0);
  } finally {
    await close();
  }
});

test('capabilities are scoped: a bad, missing, or mismatched capability and a foreign origin are refused', async () => {
  const stand = standIn();
  const h = await serve(stand); const {origin} = h; const close = h.close;
  try {
    const release = stand.hold(1);
    const response = await startRun(h);
    const reader = eventReader(response);
    const control = await reader.until(e => e.type === 'run-control');
    await stand.entered(1);

    assert.equal((await amend(origin, control.runId, 'not-a-capability', 'unassigned-first')).status, 404);
    assert.equal((await amend(origin, control.runId, '', 'unassigned-first')).status, 404, 'missing capability');
    assert.equal((await amend(origin, 'other-run', control.capability, 'unassigned-first')).status, 404,
      'a capability cannot name a different run');
    assert.equal((await amend(origin, control.runId, control.capability, 'drop-everything')).status, 422,
      'only offered controls apply');
    assert.equal((await amend(origin, control.runId, control.capability, 'unassigned-first', {
      headers: {Origin: 'http://example.test'}
    })).status, 403, 'a foreign origin is refused');
    const wrongType = await amend(origin, control.runId, control.capability, 'unassigned-first', {body: {runId: control.runId, control: 7}});
    assert.equal(wrongType.status, 422);
    const ok = await amend(origin, control.runId, control.capability, 'unassigned-first');
    assert.equal(ok.status, 200, 'the genuine capability still works');
    release();
    await reader.drain();
  } finally {
    await close();
  }
});

test('simultaneous independent runs keep separate controls, and steering one leaves the other alone', async () => {
  const stand = standIn();
  const h = await serve(stand); const {origin, state} = h; const close = h.close;
  try {
    // Decisions are serialized per stand-in call, so holding call 1 blocks the first run and
    // holding call 2 (the first decision of the second run) keeps both runs open at once.
    const release1 = stand.hold(1);
    const release2 = stand.hold(2);
    const first = eventReader(await startRun(h));
    const firstControl = await first.until(e => e.type === 'run-control');
    await stand.entered(1);
    const second = eventReader(await startRun(h, [CRM, ACTIVITY]));
    const secondControl = await second.until(e => e.type === 'run-control');
    await stand.entered(2);
    assert.notEqual(firstControl.runId, secondControl.runId);
    assert.notEqual(firstControl.capability, secondControl.capability);
    assert.equal(state.runs.size, 2, 'both runs are open at once');
    const cross = await amend(origin, secondControl.runId, firstControl.capability, 'unassigned-first');
    assert.equal(cross.status, 404, 'the first capability does not steer the second run');
    release1();
    release2();
    const secondAll = await second.drain();
    const firstAll = await first.drain();
    assert.equal(secondAll.filter(e => e.type === 'amendment').length, 0);
    assert.equal(firstAll.filter(e => e.type === 'amendment').length, 0);
    assert.equal(secondAll.at(-1).type, 'answer');
    assert.equal(firstAll.at(-1).type, 'answer');
    assert.equal(state.runs.size, 0);
  } finally {
    await close();
  }
});

test('a batch with no owner column (or with two) offers no owner control, and says why', () => {
  assert.deepEqual(ownerColumn(['Lead ID', 'Account']), {column: -1, candidates: []});
  assert.equal(ownerColumn(['Owner', 'Account manager']).column, -1, 'two owner columns are ambiguous');
  assert.equal(ownerColumn(['Lead ID', 'Assigned owner']).column, 1);

  const control = new RunControl({emit: e => (control.last = e)});
  control.bind({keys: ['A', 'B'], owner: null, ambiguous: []});
  assert.deepEqual(control.last.controls, []);
  assert.match(control.last.owner.reason, /No column names an owner/);

  const all = new RunControl({emit: e => (all.last = e)});
  all.bind({keys: ['A', 'B'], owner: {header: 'Owner', values: ['', '']}});
  assert.deepEqual(all.last.controls, [], 'every record unassigned: nothing to move');
});

test('a steering amendment is refused before the run is bound, and restoring the order returns it', () => {
  const events = [];
  const control = new RunControl({emit: e => events.push(e)});
  assert.throws(() => control.amend('unassigned-first'), err => err.status === 409);
  control.bind({keys: ['A', 'B', 'C'], owner: {header: 'Owner', values: ['x', '', 'y']}});
  assert.equal(control.pick([0, 1, 2]), 0, 'original order before any amendment');
  control.done(0);
  control.amend('unassigned-first');
  assert.equal(control.pick([1, 2]), 1, 'the unassigned record is chosen first');
  control.done(1);
  assert.equal(control.pick([2]), 2);
  control.done(2);
  assert.throws(() => control.amend('unassigned-first'), err => err.status === 409, 'nothing left to reorder');
});

test('a scheduled pick must come from the records still waiting', async () => {
  const {decideRows} = await import('./row-decision.mjs');
  const bad = {pick: () => 99};
  await assert.rejects(decideRows({
    prompt: 'Use the labels Assign, Covered.',
    entities: [{identity: {id: 'A'}, record: {a: '1'}, refs: [], relations: []}],
    call: {complete: async () => ({content: '{"reason":"x","choice":"assign"}', tokens: 0})},
    schedule: bad
  }), /not waiting/);
});
