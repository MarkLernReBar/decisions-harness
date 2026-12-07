// Operation choosing: the model's answer is constrained to the documented list.
//
// The interesting failures are all about authority: a caller may not smuggle in an
// operation the browser refused, an id must come back from the supplied list, and a
// model that answers outside it is corrected once and then refused outright.
//
// Run with: node --test prototype/operation-model.test.mjs
// The live model test needs the cached local checkpoint: CANVAS_API_LIVE=1
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {access} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {chooseOperation, readOperationRequest, limits} from './operation-model.mjs';

const operations = [
  {id: 'GET /devices', description: 'List devices. Returns a JSON array of records'},
  {id: 'GET /devices/{serial}', description: 'Read one device'},
  {id: 'GET /devices/summary', description: 'Summarise devices. Returns one JSON response'}
];

function answer(match, id) {
  const calls = [];
  return {
    calls,
    complete: async ({messages, schema, maxTokens}) => {
      calls.push({messages, schema, maxTokens});
      return {content: JSON.stringify({match, id})};
    }
  };
}

test('the request body is validated before any model work', () => {
  assert.throws(() => readOperationRequest(null), (error) => error.name === 'OperationInputError' && error.status === 400);
  assert.throws(() => readOperationRequest({operations}), /Describe what the operator is trying to read/);
  assert.throws(() => readOperationRequest({task: 'x'.repeat(limits.task + 1), operations}), /Keep the task/);
  assert.throws(() => readOperationRequest({task: 'list'}), /Supply the documented operations/);
  assert.throws(() => readOperationRequest({task: 'list', operations: []}), /Supply the documented operations/);
  assert.throws(() => readOperationRequest({task: 'list', operations: [operations[0], operations[0]]}), /supplied twice/);
  assert.throws(() => readOperationRequest({task: 'list', operations: [{description: 'no id'}]}), /needs an id/);
  assert.throws(() => readOperationRequest({task: 'list', operations: [{id: 'x'.repeat(limits.id + 1)}]}), /operation id/);
  const clipped = readOperationRequest({task: 'list', operations: [{id: 'GET /a', description: 'x'.repeat(limits.description + 50)}]});
  assert.equal(clipped.operations[0].description.length, limits.description);
  const read = readOperationRequest({task: ' list devices ', operations: [{id: ' GET /devices ', description: ' list '}]});
  assert.deepEqual(read, {task: 'list devices', operations: [{id: 'GET /devices', description: 'list'}]});
});

test('one documented operation needs no model call', async () => {
  const model = answer(true, 'GET /devices');
  const result = await chooseOperation({input: {task: 'list devices', operations: [operations[0]]}, call: model});
  assert.deepEqual(result, {id: 'GET /devices'});
  assert.equal(model.calls.length, 0);
});

test('the model sees every documented id and its answer is taken when it is in the list', async () => {
  const model = answer(true, 'GET /devices/summary');
  const result = await chooseOperation({input: {task: 'summarise the fleet', operations}, call: model});
  assert.deepEqual(result, {id: 'GET /devices/summary'});
  assert.equal(model.calls.length, 1);
  const call = model.calls[0];
  const sent = JSON.parse(call.messages.at(-1).content);
  assert.deepEqual(sent.operations.map((operation) => operation.id), operations.map((operation) => operation.id));
  assert.equal(call.schema.properties.id.type, 'string');
  assert.deepEqual(call.schema.required, ['match', 'id']);
  assert.equal(call.schema.additionalProperties, false);
  assert.ok(call.maxTokens >= 64);
});

test('no match is reported as an empty id, never as a nearby operation', async () => {
  const model = answer(false, '');
  assert.deepEqual(await chooseOperation({input: {task: 'delete a device', operations}, call: model}), {id: ''});
});

test('an id outside the list is corrected once', async () => {
  const calls = [];
  const model = {
    complete: async ({messages}) => {
      calls.push(messages);
      if (calls.length === 1) return {content: JSON.stringify({match: true, id: 'GET /admin/export'})};
      return {content: JSON.stringify({match: true, id: 'GET /devices'})};
    }
  };
  const result = await chooseOperation({input: {task: 'export devices', operations}, call: model});
  assert.deepEqual(result, {id: 'GET /devices'});
  assert.equal(calls.length, 2);
  assert.match(calls[1].at(-1).content, /exactly from the list/);
  assert.equal(calls[1].at(-2).role, 'assistant');
  assert.equal(JSON.parse(calls[1].at(-2).content).id, 'GET /admin/export');
});

test('a second answer outside the list is refused', async () => {
  const model = answer(true, 'GET /admin/export');
  await assert.rejects(chooseOperation({input: {task: 'export devices', operations}, call: model}), (error) => {
    assert.equal(error.status, 502);
    assert.match(error.message, /not documented/);
    return true;
  });
  assert.equal(model.calls.length, 2);
});

test('a malformed or empty model answer is an error, not a default choice', async () => {
  await assert.rejects(
    chooseOperation({input: {task: 'list', operations}, call: {complete: async () => ({content: 'the devices one'})}}),
    /did not return JSON/
  );
  await assert.rejects(
    chooseOperation({input: {task: 'list', operations}, call: {complete: async () => ({content: ''})}}),
    /returned nothing/
  );
  await assert.rejects(
    chooseOperation({input: {task: 'list', operations}, call: {complete: async () => ({content: '{"id":"GET /devices"}'})}}),
    /did not return a match and an id/
  );
});

// ---------------------------------------------------------------------------
// Real local run. Opt in with CANVAS_API_LIVE=1. A dedicated loopback model is
// started here; the running workspace is untouched.
// ---------------------------------------------------------------------------

const live = process.env.CANVAS_API_LIVE === '1';
const inference = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(inference, 'llama-b12962', 'llama-server');
const checkpoint = join(inference, 'answer4.gguf');
const alias = 'Qwen3-4B-Instruct-2507';

async function freePort() {
  const probe = createServer();
  await new Promise((ok, fail) => { probe.once('error', fail); probe.listen(0, '127.0.0.1', ok); });
  const port = probe.address().port;
  await new Promise((ok) => probe.close(ok));
  return port;
}

async function startModel() {
  await access(binary);
  await access(checkpoint);
  const port = await freePort();
  const token = randomUUID();
  const child = spawn(binary, [
    '-m', checkpoint, '--alias', alias, '--host', '127.0.0.1', '--port', String(port),
    '--api-key', token, '-c', '4096', '-np', '1'
  ], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 480; attempt += 1) {
    if (child.exitCode !== null) throw new Error('local model failed to start');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer ' + token}}).catch(() => null);
    if (response?.ok) {
      return {
        async complete({messages, schema, maxTokens}, signal) {
          const response = await fetch(base + '/v1/chat/completions', {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
            body: JSON.stringify({
              model: alias, messages, temperature: 0, max_tokens: maxTokens,
              response_format: {type: 'json_schema', json_schema: {name: 'chosen_operation', strict: true, schema}}
            }),
            signal
          });
          if (!response.ok) throw new Error('local inference failed (' + response.status + ')');
          const body = await response.json();
          const choice = body.choices?.[0];
          if (choice?.finish_reason !== 'stop' || !choice.message?.content?.trim()) {
            throw new Error('the local model stopped before choosing an operation');
          }
          return {content: choice.message.content, tokens: body.usage?.completion_tokens || 0};
        },
        stop() { child.kill('SIGTERM'); }
      };
    }
    await pause(250);
  }
  child.kill('SIGTERM');
  throw new Error('local model startup timed out');
}

test('live: the local model chooses the collection read, and declines a write task', {skip: !live, timeout: 300000}, async () => {
  const model = await startModel();
  try {
    const fleet = [
      {id: 'GET /v2/devices', description: 'List devices. Parameters: page:query, per_page:query. Returns a JSON array of records'},
      {id: 'GET /v2/devices/{serial}', description: 'Read one device. Parameters: serial:path. Returns one JSON response'},
      {id: 'GET /v2/devices/summary', description: 'Device totals. Returns one JSON response'},
      {id: 'GET /v2/fleets/{id}/devices', description: 'List the devices in one fleet. Parameters: id:path. Returns a JSON array of records'},
      {id: 'GET /v2/health', description: 'Service health. Returns one JSON response'}
    ];
    const list = await chooseOperation({input: {task: 'pull every device so I can compare firmware versions', operations: fleet}, call: model});
    assert.equal(list.id, 'GET /v2/devices');
    const write = await chooseOperation({input: {task: 'retire the device with serial 4417', operations: fleet}, call: model});
    assert.ok(write.id === '' || write.id === 'GET /v2/devices/{serial}', 'a write task may only reach a read of that one device: ' + write.id);
    const scan = await chooseOperation({input: {task: 'list the devices in fleet F-12', operations: fleet}, call: model});
    assert.equal(scan.id, 'GET /v2/fleets/{id}/devices');
  } finally {
    model.stop();
  }
});
