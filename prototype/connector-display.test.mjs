// node --test prototype/connector-display.test.mjs
//
// The pure tests fix the contract with a recorded model answer. The measured tests call a
// real local 4B through the same strict JSON-schema path the service uses, so a change to
// the model or to the wording of the decision is caught here rather than in a browser.
// The measured model is either one this test starts in isolation, or the operator's own
// workspace called through its public route; nothing else is inspected.
import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {access} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {connectorDisplay} from './connector-display.mjs';
import {limits, parseDelimitedTable} from './work-object.mjs';

// ---------------------------------------------------------------------------
// Synthetic fixtures. Two unrelated schemas, so nothing here can be answered by a
// vocabulary the module knows.
// ---------------------------------------------------------------------------

const SNAPSHOT_ID = 'cnx-3f9a1c2b-1-site_dep';

// deployed_at is a second date column that answers a different question. It is here so
// the measured run proves the observation time is read from the column that holds it.
const SITE_CSV = [
  'site_id,status,observed_at,deployed_at',
  'site_a,pending,2026-12-10T09:00:00Z,2026-12-09',
  'site_b,verified,2026-12-10T09:00:00Z,2026-12-08',
  'site_c,,2026-12-10T09:00:00Z,2026-12-09',
  'site_d,verified,2026-12-10T09:00:00Z,2026-12-10'
].join('\n');

const SITE_PROMPT = 'Show the current deployment status for each site. One row per site '
  + 'with its site id, status and the observation time you actually read.';

const QUEUE_CSV = [
  'queue_id,queue_name,waiting_since',
  'Q-11,Billing,2026-12-04T08:12:00Z',
  'Q-12,,2026-12-04T08:40:00Z',
  'Q-13,Returns,2026-12-04T09:02:00Z'
].join('\n');

const QUEUE_PROMPT = 'List every queue with its id, its name and the time we saw it.';

const STOCK_CSV = [
  'sku | units_on_hand | counted_at',
  'SH-40 | 12 | 2026-11-30',
  'SH-41 | 0 | 2026-11-30',
  'SH-42 |  | 2026-12-01'
].join('\n');

const STOCK_PROMPT = 'Show each item with its sku, the units on hand and when we counted it.';

function source(text = SITE_CSV, id = SNAPSHOT_ID, title = 'Current deployment status · 4 rows') {
  return {id, title, text};
}

function request(overrides = {}) {
  return {prompt: SITE_PROMPT, sources: [source()], history: [], previous: null, ...overrides};
}

// A recorded model answer. `seen` counts the calls, so "the model was never asked" is
// an assertion rather than a claim.
function recorded({mode = 'display', fields = [], content = null, onCall = null} = {}) {
  const seen = [];
  return {
    seen,
    async complete({messages, schema, maxTokens}) {
      seen.push({messages, schema, maxTokens});
      if (onCall) {
        const replacement = onCall(seen.length);
        if (replacement !== undefined) return {content: replacement};
      }
      return {content: content ?? JSON.stringify({mode, fields})};
    }
  };
}

function statuses() {
  const seen = [];
  return {seen, emit: (event) => seen.push(event)};
}

const displayAnswer = (fields) => ({mode: 'display', fields});

// ---------------------------------------------------------------------------
// The projection itself.
// ---------------------------------------------------------------------------

test('one fresh snapshot is copied row for row, blanks kept', async () => {
  const call = recorded({fields: [
    {label: 'Site id', index: 0},
    {label: 'Status', index: 1},
    {label: 'Observation time', index: 2}
  ]});
  const status = statuses();
  const result = await connectorDisplay({input: request(), call, emit: status.emit});

  assert.ok(result, 'a plain display request is this module\'s job');
  const object = result.object;
  assert.equal(object.rows.length, 4, 'every record in the snapshot is a row');
  assert.deepEqual(object.fields, ['Site id', 'Status', 'Observation time']);
  assert.deepEqual(object.rows.map((row) => row.cells), [
    ['site_a', 'pending', '2026-12-10T09:00:00Z'],
    ['site_b', 'verified', '2026-12-10T09:00:00Z'],
    ['site_c', '', '2026-12-10T09:00:00Z'],
    ['site_d', 'verified', '2026-12-10T09:00:00Z']
  ], 'cells are the snapshot values, including the blank one');
  assert.equal(object.title, 'Current deployment status', 'the row-count suffix is not part of the name');
  assert.ok(object.blocks.every((block) => !/[{}]/.test(block.title)
    && block.fields.every((field) => !/[{}]/.test(field))), 'no plan JSON reaches a block');
  assert.ok(!/ of \d+ rows/.test(result.text), 'no truncation is invented');
  assert.ok(status.seen.some((event) => event.type === 'status'), 'the operator sees progress');
  assert.deepEqual(status.seen.map((event) => event.type).filter((type) => type !== 'status'),
    ['work-preview'], 'the sink carries status messages and one preview, never a terminal event');
});

test('each row cites its own excerpt of the snapshot', async () => {
  const call = recorded({fields: [{label: 'Site id', index: 0}, {label: 'Status', index: 1}]});
  const result = await connectorDisplay({input: request(), call});

  const excerpts = new Map(result.inlineSources.map((entry) => [entry.id, entry]));
  assert.equal(excerpts.size, 4, 'one excerpt per row');
  assert.ok(result.citations.includes(SNAPSHOT_ID), 'the snapshot itself is cited');
  for (const row of result.object.rows) {
    assert.equal(row.sources.length, 1);
    const excerpt = excerpts.get(row.sources[0]);
    assert.ok(excerpt, 'the row cites an excerpt that was returned');
    assert.equal(excerpt.parentId, SNAPSHOT_ID, 'the excerpt points at the snapshot');
    assert.ok(excerpt.text.includes(row.cells[0]), 'the excerpt carries the row itself');
  }
  assert.ok(excerpts.get(result.object.rows[2].sources[0]).text.startsWith('site_c,,2026-12-10T09:00:00Z'),
    'a blank cell keeps its place in the excerpt');
});

test('a request that changes the records is left to its own composer, without a model call', async () => {
  const prompts = [
    'Join these sites with the renewal list and show the status per renewal.',
    'Show only the sites that are verified.',
    'Sort the sites by observation time, newest first.',
    'Group the sites by status and count them.',
    'Summarise the deployment status for each site.',
    'Which sites are not verified, and what should we do about each?',
    'Decide per site whether the renewal can be cleared.',
    'Pivot the statuses so each site is a column.',
    'Change the status column to say live instead of verified.',
    'Add a column for the days since we observed each site.'
  ];
  for (const prompt of prompts) {
    const call = recorded({fields: [{label: 'Site id', index: 0}]});
    const result = await connectorDisplay({input: request({prompt}), call});
    assert.equal(result, null, prompt);
    assert.equal(call.seen.length, 0, 'no model call for a job that is not a projection: ' + prompt);
  }
});

test('anything but one fresh snapshot is not a projection', async () => {
  const note = {id: 'mem-3f9a1c2b-2-renewal', title: 'Renewal convention', text: 'A blank status is unknown.'};
  const cases = {
    'two sources': {sources: [source(), note]},
    'a memory note alone': {sources: [note]},
    'a pasted packet': {sources: [source(SITE_CSV, 'message', 'Pasted in the message')]},
    'a row excerpt': {sources: [{...source(), parentId: SNAPSHOT_ID}]},
    'a previous object': {previous: {title: 'T', kind: 'K', fields: ['A'], rows: [{cells: ['1'], sources: []}]}},
    'a prose source': {sources: [source('We deployed to the north site this morning. Nothing else changed.', SNAPSHOT_ID, 'Note')]},
    'no sources': {sources: []}
  };
  for (const [label, overrides] of Object.entries(cases)) {
    const call = recorded({fields: [{label: 'Site id', index: 0}]});
    const result = await connectorDisplay({input: request(overrides), call});
    assert.equal(result, null, label);
  }
});

test('a request that is not about the records is not a projection', async () => {
  const call = recorded({fields: [{label: 'Site id', index: 0}]});
  const result = await connectorDisplay({
    input: request({prompt: 'Why did the number in the leadership deck differ from the one Finance closed?'}),
    call
  });
  assert.equal(result, null);
  assert.equal(call.seen.length, 0);
});

test('a model that chooses the richer job is obeyed', async () => {
  const call = recorded({mode: 'work', fields: []});
  assert.equal(await connectorDisplay({input: request(), call}), null);
  assert.equal(call.seen.length, 1, 'the decision is asked once');
});

// ---------------------------------------------------------------------------
// The live preview the integrated stream draws (workspace.js -> live-surface.js).
// ---------------------------------------------------------------------------

test('the preview is the table itself: same title, same fields, same cells', async () => {
  const call = recorded({fields: [
    {label: 'Site id', index: 0},
    {label: 'Status', index: 1},
    {label: 'Observation time', index: 2}
  ]});
  const status = statuses();
  const result = await connectorDisplay({input: request(), call, emit: status.emit});

  const previews = status.seen.filter((event) => event.type === 'work-preview');
  assert.equal(previews.length, 1, 'one preview per run');
  const preview = previews[0];
  assert.equal(preview.title, result.object.title);
  assert.deepEqual(preview.fields, result.object.fields);
  assert.deepEqual(preview.rows, result.object.rows.map((row) => ({cells: row.cells, sources: row.sources})),
    'the panel draws the cells the object carries, not a summary of them');
  assert.equal(preview.rows.length, 4);
  assert.deepEqual(preview.rows[2].cells, ['site_c', '', '2026-12-10T09:00:00Z'], 'a blank cell is drawn as blank');
  assert.ok(preview.rows.every((row) => row.sources.length === 1
    && result.inlineSources.some((excerpt) => excerpt.id === row.sources[0])),
    'each drawn row can still name the excerpt it came from');
  const order = status.seen.map((event) => event.type);
  assert.ok(order.indexOf('work-preview') < order.lastIndexOf('status'),
    'the preview lands before the run reports it is done');
});

test('nothing is previewed when nothing was copied', async () => {
  const outOfScope = statuses();
  const noop = recorded({fields: [{label: 'Site id', index: 0}]});
  await connectorDisplay({input: request({prompt: 'Sort the sites by observation time.'}), call: noop, emit: outOfScope.emit});
  assert.equal(outOfScope.seen.length, 0, 'a job this module does not own shows no partial table');

  const missing = statuses();
  const absent = recorded({fields: [{label: 'Renewal date', index: -1}]});
  const result = await connectorDisplay({input: request(), call: absent, emit: missing.emit});
  assert.equal(result.object, null);
  assert.equal(missing.seen.filter((event) => event.type === 'work-preview').length, 0,
    'an explained absence is text, not an empty table');
});

// ---------------------------------------------------------------------------
// What the model may choose, and what it may never author.
// ---------------------------------------------------------------------------

test('plan JSON in a label or a source title never reaches the table', async () => {
  const call = recorded({fields: [
    {label: '{"field":"site_id","index":0}', index: 0},
    {label: 'Status', index: 1}
  ]});
  const result = await connectorDisplay({
    input: request({sources: [source(SITE_CSV, SNAPSHOT_ID, '{"name":"Deploy","rows":4}')]}),
    call
  });
  assert.deepEqual(result.object.fields, ['site_id', 'Status'], 'a JSON label falls back to the observed header');
  assert.equal(result.object.title, 'site_id records', 'a JSON title falls back to the observed header');
  assert.ok(!/[{}]/.test(result.text), 'nothing JSON-shaped reaches the reply either');
});

test('a requested column the snapshot does not hold is reported, never filled', async () => {
  const call = recorded({fields: [
    {label: 'Site id', index: 0},
    {label: 'Status', index: 1},
    {label: 'Observation time', index: -1}
  ]});
  const result = await connectorDisplay({input: request(), call});
  assert.deepEqual(result.object.fields, ['Site id', 'Status', 'Observation time'],
    'the requested shape is kept, so the gap is visible per row');
  assert.deepEqual(result.object.rows.map((row) => row.cells[2]), ['', '', '', '']);
  assert.deepEqual(result.object.rows.map((row) => row.cells[1]), ['pending', 'verified', '', 'verified']);
  assert.match(result.object.notes.join(' '), /no column for “Observation time”/);
  assert.equal(result.object.columns[2].basis, 'No such column in this snapshot; the cells are blank.');
  assert.match(result.text, /Observation time/);
});

test('a request whose every column is absent is explained, not answered with an empty table', async () => {
  const call = recorded({fields: [{label: 'Renewal date', index: -1}]});
  const result = await connectorDisplay({input: request(), call});
  assert.ok(result, 'the operator gets an answer, not a fall-through to composition');
  assert.equal(result.object, null);
  assert.match(result.text, /no column for “Renewal date”/);
  assert.match(result.text, /site_id, status, observed_at/, 'the columns it does hold are named');
  assert.deepEqual(result.citations, [SNAPSHOT_ID]);
});

test('a display answer that names no column is repaired once', async () => {
  const call = recorded({
    onCall: (attempt) => attempt === 1 ? JSON.stringify({mode: 'display', fields: []}) : undefined,
    fields: [{label: 'Site id', index: 0}]
  });
  const result = await connectorDisplay({input: request(), call});
  assert.equal(call.seen.length, 2, 'one repair, then the usable answer');
  assert.deepEqual(result.object.fields, ['Site id']);
});

test('an unreadable decision fails the request instead of copying a guess', async () => {
  const call = recorded({content: 'Sure! Here is the table.'});
  await assert.rejects(() => connectorDisplay({input: request(), call}), /display decision could not be read/i);
});

test('a dead model fails the request instead of returning a partial table', async () => {
  const call = {async complete() { throw new Error('inference is down'); }};
  await assert.rejects(() => connectorDisplay({input: request(), call}), /inference is down/);
});

test('a cancelled request throws before the model is asked', async () => {
  const call = recorded({fields: [{label: 'Site id', index: 0}]});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => connectorDisplay({input: request(), call, signal: controller.signal}),
    (error) => error.name === 'AbortError'
  );
  assert.equal(call.seen.length, 0);
});

test('duplicate column names cannot collide into two headers', async () => {
  const call = recorded({fields: [
    {label: 'Status', index: 1},
    {label: 'status', index: 2}
  ]});
  const result = await connectorDisplay({input: request(), call});
  assert.deepEqual(result.object.fields, ['Status'], 'one header per name');
  assert.deepEqual(result.object.rows.map((row) => row.cells), [['pending'], ['verified'], [''], ['verified']]);
});

// ---------------------------------------------------------------------------
// Limits are stated in the result, not applied quietly.
// ---------------------------------------------------------------------------

test('a snapshot longer than one object carries is shortened in the open', async () => {
  const csv = ['record_id,state'].concat(Array.from({length: limits.rows + 2}, (_, index) => 'r' + index + ',on')).join('\n');
  const call = recorded({fields: [{label: 'Record', index: 0}, {label: 'State', index: 1}]});
  const result = await connectorDisplay({
    input: request({prompt: 'Show every record with its id and state.', sources: [source(csv, SNAPSHOT_ID, 'States')]}),
    call
  });
  assert.equal(result.object.rows.length, limits.rows);
  assert.match(result.object.notes.join(' '), new RegExp('first ' + limits.rows + ' of ' + (limits.rows + 2) + ' records'));
  assert.match(result.text, new RegExp(String(limits.rows + 2)), 'the operator is told the real count');
});

test('a snapshot the library itself shortened says so once, in its own words', async () => {
  const call = recorded({fields: [{label: 'Site id', index: 0}]});
  const result = await connectorDisplay({
    input: request({sources: [source(SITE_CSV, SNAPSHOT_ID, 'Deployed sites · 2 of 9 rows')]}),
    call
  });
  assert.equal(result.object.title, 'Deployed sites');
  assert.match(result.text, /holds 2 of 9 records/);
});

// ---------------------------------------------------------------------------
// Independence of delimiter and of schema.
// ---------------------------------------------------------------------------

test('a pipe-delimited snapshot with unrelated column names projects the same way', async () => {
  assert.ok(parseDelimitedTable(source(STOCK_CSV)), 'the fixture is a real delimited table');
  const call = recorded({fields: [
    {label: 'Sku', index: 0},
    {label: 'Units on hand', index: 1},
    {label: 'Counted', index: 2}
  ]});
  const result = await connectorDisplay({
    input: request({prompt: STOCK_PROMPT, sources: [source(STOCK_CSV, SNAPSHOT_ID, 'Stock count')]}),
    call
  });
  assert.deepEqual(result.object.rows.map((row) => row.cells), [
    ['SH-40', '12', '2026-11-30'],
    ['SH-41', '0', '2026-11-30'],
    ['SH-42', '', '2026-12-01']
  ]);
});

// ---------------------------------------------------------------------------
// Measured: real model output, from one of the two permitted sources.
//
//   1. An isolated model this test starts itself from the same local cache the service
//      uses: its own free port, a token this process mints and never prints, killed
//      when the run ends. No other process is inspected.
//   2. An operator-supplied WORKSPACE_URL, driven only through the public work route.
//
// Neither reads another process's arguments, files or credentials.
// ---------------------------------------------------------------------------

const host = '127.0.0.1';
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(cache, 'llama-b12962', 'llama-server');
const weights = join(cache, 'answer4.gguf');
const alias = 'Qwen3-4B-Instruct-2507';

let child = null;
let localUrl = null;
let localToken = null;
let starting = null;
let localFailure = null;

async function freePort() {
  const probe = createServer();
  await new Promise((ok, fail) => { probe.once('error', fail); probe.listen(0, host, ok); });
  const port = probe.address().port;
  await new Promise((ok) => probe.close(ok));
  return port;
}

async function startLocal() {
  for (const file of [binary, weights]) {
    if (!await access(file).then(() => true, () => false)) {
      throw new Error('local model file is missing: ' + file);
    }
  }
  localToken = randomUUID();
  const port = await freePort();
  localUrl = 'http://' + host + ':' + port;
  child = spawn(binary, ['-m', weights, '--alias', alias, '--host', host, '--port', String(port),
    '--api-key', localToken, '-c', '4096', '-np', '1'], {stdio: 'ignore'});
  let failure;
  child.once('error', (error) => { failure = error; });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (failure || child.exitCode !== null) throw failure || new Error('the local answering model failed to start');
    const response = await fetch(localUrl + '/health',
      {headers: {Authorization: 'Bearer ' + localToken}}).catch(() => null);
    if (response?.ok) return;
    await pause(250);
  }
  throw new Error('the local answering model did not become ready');
}

function stopLocal() {
  if (child && child.exitCode === null && !child.killed) child.kill();
  child = null;
  localUrl = null;
  localToken = null;
  starting = null;
}

// The client the module is handed: the same schema-constrained shape live.mjs passes.
function localClient() {
  const calls = [];
  return {
    calls,
    async complete({messages, schema, maxTokens}, signal) {
      calls.push({messages, schema});
      const response = await fetch(localUrl + '/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + localToken},
        body: JSON.stringify({
          model: alias,
          messages,
          temperature: 0,
          max_tokens: maxTokens,
          response_format: {type: 'json_schema', json_schema: {name: 'work_object', strict: true, schema}}
        }),
        signal
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error('local inference failed (' + response.status + ')'
          + (detail ? ' — ' + detail.slice(0, 300) : ''));
      }
      const body = await response.json();
      const choice = body.choices && body.choices[0];
      assert.equal(choice ? choice.finish_reason : null, 'stop', 'the model finished its answer');
      return {content: choice.message.content};
    }
  };
}

// One isolated model per run: started by the first measured test, stopped in after().
async function measuredModel() {
  if (localFailure) throw localFailure;
  if (!starting) {
    starting = startLocal().then(localClient).catch((error) => {
      localFailure = error;
      throw error;
    });
  }
  return starting;
}

after(stopLocal);

test('measured: the isolated 4B lays out a snapshot from its own columns',
  {skip: process.env.CONNECTOR_DISPLAY_LIVE === '1' ? false : 'set CONNECTOR_DISPLAY_LIVE=1 to run local model checks'},
  async (t) => {
  let call;
  try {
    call = await measuredModel();
  } catch (error) {
    return t.skip('the isolated local model could not start: ' + error.message);
  }
  const status = statuses();
  const result = await connectorDisplay({input: request(), call, emit: status.emit});
  assert.ok(result, 'the measured display request is projected, not handed to composition');
  const object = result.object;
  assert.equal(object.rows.length, 4, 'one row per site, none dropped');
  assert.deepEqual(object.rows.map((row) => row.cells[0]), ['site_a', 'site_b', 'site_c', 'site_d']);
  const statusAt = object.fields.findIndex((field) => /status/i.test(field));
  assert.ok(statusAt >= 0, 'the requested status column is present');
  assert.deepEqual(object.rows.map((row) => row.cells[statusAt]), ['pending', 'verified', '', 'verified'],
    'the status of every site is the snapshot value, and site_c stays blank');
  const timeAt = object.fields.findIndex((field) => /observ|time|read/i.test(field));
  assert.ok(timeAt >= 0, 'the observation time the operator asked for is present: ' + JSON.stringify(object.fields));
  assert.deepEqual(object.rows.map((row) => row.cells[timeAt]),
    ['2026-12-10T09:00:00Z', '2026-12-10T09:00:00Z', '2026-12-10T09:00:00Z', '2026-12-10T09:00:00Z'],
    'the observed timestamp is read, not the other date column');
  const excerpt = result.inlineSources[0];
  assert.equal(excerpt.parentId, SNAPSHOT_ID);
  assert.ok(excerpt.text.includes('site_a,pending,2026-12-10T09:00:00Z'), 'the excerpt is the snapshot line');
  const preview = status.seen.filter((event) => event.type === 'work-preview');
  assert.equal(preview.length, 1);
  assert.deepEqual(preview[0].rows.map((row) => row.cells), object.rows.map((row) => row.cells),
    'the panel showed the same cells the object carries');
});

test('measured: an unrelated schema is projected the same way',
  {skip: process.env.CONNECTOR_DISPLAY_LIVE === '1' ? false : 'set CONNECTOR_DISPLAY_LIVE=1 to run local model checks'},
  async (t) => {
  let call;
  try {
    call = await measuredModel();
  } catch (error) {
    return t.skip('the isolated local model could not start: ' + error.message);
  }
  const result = await connectorDisplay({
    input: request({prompt: QUEUE_PROMPT, sources: [source(QUEUE_CSV, SNAPSHOT_ID, 'Queue snapshot')]}),
    call
  });
  assert.ok(result, 'the queue snapshot is projected');
  assert.equal(result.object.rows.length, 3);
  assert.deepEqual(result.object.rows.map((row) => row.cells[0]), ['Q-11', 'Q-12', 'Q-13']);
  const nameAt = result.object.fields.findIndex((field) => /name/i.test(field));
  assert.ok(nameAt >= 0, 'the name column is present: ' + JSON.stringify(result.object.fields));
  assert.deepEqual(result.object.rows.map((row) => row.cells[nameAt]), ['Billing', '', 'Returns'],
    'the empty queue name is kept, not filled');
  const timeAt = result.object.fields.findIndex((field) => /time|seen|waiting/i.test(field));
  assert.ok(timeAt >= 0, 'the time column the operator asked for is present: ' + JSON.stringify(result.object.fields));
  assert.deepEqual(result.object.rows.map((row) => row.cells[timeAt]),
    ['2026-12-04T08:12:00Z', '2026-12-04T08:40:00Z', '2026-12-04T09:02:00Z']);
});

// The public route: the same request through the service the operator supplies, so the
// preview reaches the page's own stream instead of only this test's sink.
const workspace = (process.env.WORKSPACE_URL || '').replace(/\/+$/, '');

test('measured through the public work route: the preview and the object agree',
  {skip: workspace ? false : 'set WORKSPACE_URL to an operator-supplied workspace service'},
  async (t) => {
    const body = {...request(), sources: [source()]};
    let response;
    try {
      response = await fetch(workspace + '/api/work', {
        method: 'POST',
        headers: {Origin: workspace, 'Content-Type': 'application/json'},
        body: JSON.stringify(body)
      });
    } catch (error) {
      return t.skip('the supplied workspace is not reachable: ' + error.message);
    }
    if (!response.ok) return t.skip('the supplied workspace refused the request (' + response.status + ')');
    const events = (await response.text()).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const terminal = events.at(-1);
    assert.equal(terminal.type, 'answer', JSON.stringify(terminal).slice(0, 400));

    const previews = events.filter((event) => event.type === 'work-preview');
    assert.equal(previews.length, 1, 'the stream carries one work-preview');
    const preview = previews[0];
    assert.equal(preview.title, terminal.object.title);
    assert.deepEqual(preview.fields, terminal.object.fields);
    assert.deepEqual(preview.rows.map((row) => row.cells), terminal.object.rows.map((row) => row.cells));
    assert.equal(preview.rows.length, terminal.object.rows.length);
    assert.ok(events.indexOf(preview) < events.indexOf(terminal), 'the preview arrives before the answer');

    // And the answer itself is the snapshot, not a composition of it.
    assert.deepEqual(terminal.object.rows.map((row) => row.cells[1]), ['pending', 'verified', '', 'verified']);
    assert.ok(!/ of \d+ rows/.test(terminal.text), 'no truncation was invented');
  });
