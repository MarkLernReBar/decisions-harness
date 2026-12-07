// Opt-in live proof against the local model. Runs only with ALLOCATION_LIVE=1, because it
// starts the answer model (about 2.5 GB, already cached by live.mjs) on a private port.
//   ALLOCATION_LIVE=1 node --test prototype/allocation-live.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import * as d from './allocation-design.mjs';

const live = process.env.ALLOCATION_LIVE === '1';
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');

async function startModel() {
  const token = 'allocation-' + Date.now();
  const port = 59600 + Math.floor(Math.random() * 300);
  const child = spawn(join(cache, 'llama-b12962/llama-server'), ['-m', join(cache, 'answer4.gguf'), '--alias', 'Qwen3-4B-Instruct-2507', '--host', '127.0.0.1', '--port', String(port), '--api-key', token, '-c', '4096', '-np', '1'], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 240; i += 1) {
    const r = await fetch(base + '/health', {headers: {Authorization: 'Bearer ' + token}}).catch(() => null);
    if (r?.ok) break;
    await pause(500);
  }
  const call = {
    async complete({messages, schema, maxTokens}, signal) {
      const r = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
        body: JSON.stringify({model: 'Qwen3-4B-Instruct-2507', messages, temperature: 0, max_tokens: maxTokens, response_format: {type: 'json_schema', json_schema: {name: 'allocation', strict: true, schema}}}),
        signal
      });
      if (!r.ok) throw new Error('model ' + r.status);
      const j = await r.json();
      const c = j.choices?.[0];
      if (c?.finish_reason !== 'stop') throw new Error('model stopped: ' + c?.finish_reason);
      return {content: c.message.content, tokens: j.usage?.completion_tokens || 0};
    }
  };
  return {call, stop: () => child.kill()};
}

const rowsOf = (raw) => raw.map((cells) => ({cells}));

test('live model: a demonstrated move grounds the owner and unit; the measure and quota are chosen from the columns', {skip: !live && 'set ALLOCATION_LIVE=1'}, async () => {
  const model = await startModel();
  try {
    const fields = ['Territory', 'Owner', 'Pipeline', 'Quota'];
    const rows = rowsOf([['T1', 'Ana', '$100,000', '$50,000'], ['T2', 'Ana', '$80,000', '$40,000'], ['T3', 'Ben', '$10,000', '$60,000'], ['T4', 'Cy', '$30,000', '$30,000']]);
    const result = await d.composeAllocation({input: {request: 'Make me a tool to balance the rest against quota', fields, rows, demonstration: {item: 'Territory', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ben'}}, call: model.call, signal: AbortSignal.timeout(170000)});
    assert.equal(result.composition.roles.item, 'Territory');
    assert.equal(result.composition.roles.rep, 'Owner');
    assert.equal(result.composition.roles.load, 'Pipeline');
    assert.equal(result.composition.roles.quota, 'Quota');
    assert.equal(result.check.status, 'ok');
  } finally {
    model.stop();
  }
});

test('live model: with decoy count columns the chosen measure must be a currency column that the roster accepts', {skip: !live && 'set ALLOCATION_LIVE=1'}, async () => {
  const model = await startModel();
  try {
    const fields = ['Account', 'Owner', 'Notes', 'Headcount', 'Bookings', 'Target'];
    const rows = rowsOf([['A1', 'Ana', 'renewal', '12', '$100,000', '$50,000'], ['A2', 'Ben', 'new', '4', '$10,000', '$60,000'], ['A3', 'Ben', 'pilot', '7', '$20,000', '$30,000']]);
    const result = await d.composeAllocation({input: {request: 'Make me a tool to balance the rest against quota', fields, rows, demonstration: {item: 'Account', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ben'}}, call: model.call, signal: AbortSignal.timeout(170000)});
    assert.equal(result.composition.roles.item, 'Account');
    assert.equal(result.composition.roles.rep, 'Owner');
    assert.ok(['Bookings', 'Target', 'Headcount'].includes(result.composition.roles.load));
    assert.notEqual(result.composition.roles.load, 'Notes');
    assert.notEqual(result.composition.roles.quota, 'Notes');
    console.log('live decoy proposal:', JSON.stringify(result.composition.roles), result.check.status);
  } finally {
    model.stop();
  }
});

test('live model: a roster with no measure is refused, not filled in with a guess', {skip: !live && 'set ALLOCATION_LIVE=1'}, async () => {
  const model = await startModel();
  try {
    const fields = ['Name', 'Owner', 'Email', 'Phone'];
    const rows = rowsOf([['Acme', 'Ana', 'a@x.test', '555-0101'], ['Beta', 'Ben', 'b@x.test', '555-0102']]);
    await assert.rejects(d.composeAllocation({input: {request: 'Make me a tool to balance the rest against quota', fields, rows, demonstration: {item: 'Name', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ben'}}, call: model.call, signal: AbortSignal.timeout(170000)}), (error) => error.code === 'no-match' || error.code === 'invalid-proposal');
  } finally {
    model.stop();
  }
});
