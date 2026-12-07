// First-turn intake checks.
//
//   node --test prototype/first-turn.test.mjs
//
// The decision tests inject the classifier's answer, so they run anywhere and pin the
// guards and the reply text around it. The live suite runs the same requests through the
// real local Qwen3-4B and only starts when FIRST_TURN_LIVE=1, e.g.
//
//   FIRST_TURN_LIVE=1 node --test prototype/first-turn.test.mjs
//
// It reuses the checkpoints the workspace already downloaded; nothing leaves this Mac.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {access} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {firstTurn, decideNeed, SAMPLE_JOBS} from './first-turn.mjs';

const keys = ['citations', 'inlineSources', 'inputRequest', 'object', 'text'];
const workInput = (prompt, rest = {}) => ({prompt, sources: [], history: [], previous: null, ...rest});
const sentences = (text) => (text.match(/[.!?](\s|$)/g) || []).length;

// The classifier's answer, injected.
function stub(decision, {fail = false} = {}) {
  const calls = [];
  const call = {
    async complete(request) {
      calls.push(request);
      if (fail) throw Error('the local model is not answering');
      return {content: typeof decision === 'string' ? decision : JSON.stringify(decision)};
    },
    async rerank() {
      throw Error('rerank must not be used by the intake decision');
    }
  };
  return {call, calls};
}

const request = (kind = 'deals', facts = []) => ({need: 'request', kind, facts, helpTopic: 'capabilities'});
const help = (helpTopic) => ({need: 'help', kind: 'other', facts: [], helpTopic});

test('a request that needs records returns a short, specific ask', async () => {
  const {call, calls} = stub(request());
  const result = await firstTurn({
    input: workInput('Which of our deals slipped this week? Make me a handoff for the pipeline call.'),
    call, emit: () => {}
  });
  assert.deepEqual(Object.keys(result).sort(), keys, 'the result shape is the contract');
  assert.equal(result.inputRequest, true);
  assert.equal(result.object, null);
  assert.deepEqual(result.citations, []);
  assert.deepEqual(result.inlineSources, []);
  assert.equal(calls.length, 1, 'one bounded decision, one model call');
  assert.equal(sentences(result.text), 2, result.text);
  assert.match(result.text, /no source records for/i);
  assert.match(result.text, /deal or account name, previous and current close dates, and when each change was recorded/i);
  assert.doesNotMatch(result.text, /ask again|invent|lecture|reminder/i);
  assert.doesNotMatch(result.text, /acme|northwind|vertex|halo/i);
});

test('each kind of work asks for its own material in operator terms', async () => {
  const expected = {
    leads: /company, contact, source/i,
    renewals: /renewal date, amount and owner/i,
    hires: /role, planned and revised start dates/i,
    briefs: /note, brief or call record behind it/i,
    other: /rows this is about/i
  };
  for (const [kind, pattern] of Object.entries(expected)) {
    const result = await firstTurn({input: workInput('Build the thing I asked about.'), call: stub(request(kind)).call});
    assert.equal(result.inputRequest, true, kind);
    assert.match(result.text, pattern, kind + ': ' + result.text);
    assert.equal(sentences(result.text), 2, kind + ': ' + result.text);
  }
});

test('an unknown kind still asks for the rows rather than guessing', async () => {
  const result = await firstTurn({input: workInput('Build it.'), call: stub(request('quarterly-miracle')).call});
  assert.equal(result.inputRequest, true);
  assert.match(result.text, /rows this is about/);
});

test('an inline claim on a question with no material is treated as a request for records', async () => {
  const prompt = 'Which of our deals slipped this week? Make me a handoff for the pipeline call.';
  assert.equal(decideNeed(prompt, {need: 'inline', facts: ['our deals slipped this week']}), 'request');
  const {call} = stub({need: 'inline', kind: 'deals', facts: ['our deals slipped this week'], helpTopic: 'capabilities'});
  const result = await firstTurn({input: workInput(prompt), call});
  assert.equal(result.inputRequest, true);
});

test('facts that cannot be found in the request fall back to asking for the records', async () => {
  const prompt = 'Make a handoff for the pipeline call.';
  const invented = {need: 'inline', kind: 'deals', facts: ['Northwind down 12%, Vertex slipping to Q4'], helpTopic: 'capabilities'};
  assert.equal(decideNeed(prompt, invented), 'request');
  const result = await firstTurn({input: workInput(prompt), call: stub(invented).call});
  assert.equal(result.inputRequest, true);
  assert.doesNotMatch(result.text, /northwind|vertex|12%/i);
});

const figurePrompt = 'Freight was planned at $900 and came in at $700. Packaging was planned at $300 and came in at $450. '
  + 'Make an editable comparison with a total.';

test('the same question with values already in it stays with ordinary inference', async () => {
  const decision = {need: 'inline', kind: 'other', facts: ['Freight was planned at $900 and came in at $700'], helpTopic: 'capabilities'};
  assert.equal(decideNeed(figurePrompt, decision), 'inline');
  assert.equal(await firstTurn({input: workInput(figurePrompt), call: stub(decision).call}), null);
});

test('a request that states its own figures is never answered with a request for them', async () => {
  const {call} = stub(request('deals', ['Freight was planned at $900 and came in at $700.']));
  assert.equal(await firstTurn({input: workInput(figurePrompt), call}), null);
});

test('a blank template, a hypothetical and a conceptual question are not requests', async () => {
  for (const prompt of [
    'Make me a blank handoff template for a pipeline call.',
    'If a deal slips by a month, what should the renewal forecast look like?',
    'What does slipped mean in a pipeline?',
    'Write a two-line haiku about pipeline reviews.'
  ]) {
    const {call} = stub({need: 'general', kind: 'other', facts: [], helpTopic: 'capabilities'});
    assert.equal(await firstTurn({input: workInput(prompt), call}), null, prompt);
  }
});

// Phrasings of the same missing-records request, none of them the two reported lines.
for (const prompt of [
  'Which deals are at risk this month? Build a one-pager for Monday.',
  'Summarise last quarter’s renewals for the board.',
  'Pull together the accounts where the champion left and draft a plan.',
  'Make a table of everything our team has in flight for the forecast call.',
  'Turn the note from Tuesday’s call into a follow-up memo.'
]) {
  test('missing records are requested for: ' + prompt, async () => {
    const result = await firstTurn({input: workInput(prompt), call: stub(request('other')).call});
    assert.equal(result.inputRequest, true);
    assert.match(result.text, /no source records for/i);
    assert.equal(sentences(result.text), 2, result.text);
  });
}

test('a request that already carries pasted rows is left to the ordinary paths', async () => {
  const pasted = 'Deal | Owner | Stage\nNorthwind renewal | Priya | Negotiation\nVertex expansion | Leo | Proposal';
  const {call, calls} = stub(request());
  assert.equal(await firstTurn({input: workInput('Build the pipeline handoff.\n\n' + pasted), call}), null);
  assert.equal(calls.length, 0, 'no decision is needed when rows are already in the message');
});

test('attached material and an existing object skip the decision entirely', async () => {
  const {call, calls} = stub(request());
  const input = workInput('Which deals slipped?', {sources: [{id: 'crm', title: 'CRM export', text: 'Northwind | Negotiation | 2026-05-12'}]});
  assert.equal(await firstTurn({input, call}), null);
  const revision = workInput('Update the total.', {previous: {title: 'Pipeline', kind: 'pipeline-handoff', fields: ['Deal'], rows: [], blocks: [], notes: []}});
  assert.equal(await firstTurn({input: revision, call}), null);
  assert.equal(calls.length, 0);
});

test('a capability question is answered from what this build actually does', async () => {
  // "What can I do here before sharing company records?" was answered with a generic
  // compliance checklist before this module existed.
  const {call, calls} = stub(help('capabilities'));
  const result = await firstTurn({input: workInput('What can I do here before sharing company records?'), call});
  assert.equal(calls.length, 1);
  assert.equal(result.inputRequest, false);
  assert.deepEqual(result.citations, []);
  assert.equal(sentences(result.text), 2, result.text);
  assert.match(result.text, /attach|paste/i);
  assert.match(result.text, /try with sample data/i);
  for (const job of SAMPLE_JOBS) assert.ok(result.text.includes(job), 'names the shipped sample: ' + job);
});

test('the data-boundary answer says where the material goes and offers no compliance checklist', async () => {
  const {call} = stub(help('data-boundary'));
  const result = await firstTurn({input: workInput('What can I do here before sharing company records?'), call});
  assert.equal(sentences(result.text), 2, result.text);
  assert.match(result.text, /models run locally/i);
  assert.match(result.text, /run locally/i);
  assert.match(result.text, /try with sample data/i);
  assert.doesNotMatch(result.text, /\bhipaa\b|\bgdpr\b|\bsoc ?2\b|\bcompliance\b|\bchecklist\b/i);
  assert.doesNotMatch(result.text, /salesforce|hubspot|slack|google drive|sharepoint/i, 'no imagined integration');
});

test('a sample request points at the sample buttons and the normal material controls', async () => {
  const {call} = stub(help('sample'));
  const result = await firstTurn({input: workInput('Show me a sample. How do I try this?'), call});
  assert.equal(sentences(result.text), 2, result.text);
  assert.match(result.text, /try with sample data/i);
  for (const job of SAMPLE_JOBS) assert.ok(result.text.includes(job), 'the reply names the shipped sample: ' + job);
  assert.match(result.text, /attach or paste/i);
  assert.doesNotMatch(result.text, /purchasing comparison|plan minus actual|freight/i, 'no extra sample job is offered');
});

test('workspace help carries no setup or command-line language', async () => {
  for (const topic of ['sample', 'capabilities', 'data-boundary']) {
    const result = await firstTurn({input: workInput('How do I use this?'), call: stub(help(topic)).call});
    assert.ok(sentences(result.text) <= 2, topic + ': ' + result.text);
    assert.doesNotMatch(result.text, /\bnode\b|\bnpm\b|\bcli\b|readme|command line|\/example|\bgit\b|localhost|127\.0\.0\.1|\.mjs\b/i, topic + ': ' + result.text);
  }
});

test('the sample titles can follow the buttons the first screen shows', async () => {
  const {call} = stub(help('sample'));
  const result = await firstTurn({input: workInput('What should I try first?'), call, sampleJobs: ['Review a renewal', 'Plan a handover']});
  assert.ok(result.text.includes('Review a renewal') && result.text.includes('Plan a handover'));
  assert.ok(!result.text.includes(SAMPLE_JOBS[0]));
});

test('a reply never quotes anything the classifier wrote', async () => {
  const hostile = {need: 'request', kind: 'deals', facts: ['Acme $1.2m'], helpTopic: 'capabilities'};
  const result = await firstTurn({input: workInput('Summarise the deals we lost.'), call: stub(hostile).call});
  assert.equal(result.inputRequest, true);
  assert.doesNotMatch(result.text, /acme|1\.2m/i);
});

test('a request that is already showing its material is not blocked', async () => {
  const prompt = 'Here is the export from the pipeline review:\n\nDeal, Owner, Stage\nNorthwind, Priya, Negotiation';
  assert.equal(await firstTurn({input: workInput(prompt), call: stub(request()).call}), null);
});

test('a dead classifier is propagated at once, never silently continued', async () => {
  const failing = stub(undefined, {fail: true});
  await assert.rejects(
    () => firstTurn({input: workInput('Which deals slipped this week?'), call: failing.call}),
    (error) => /intake check could not run/i.test(error.message) && /not answering/.test(error.message)
  );
  assert.equal(failing.calls.length, 1, 'the upstream message travels with the failure');
});

test('a malformed classifier answer is repaired once, then propagated', async () => {
  const garbage = stub('not json');
  await assert.rejects(
    () => firstTurn({input: workInput('Which deals slipped this week?'), call: garbage.call}),
    /intake check could not decide/i
  );
  assert.equal(garbage.calls.length, 2);
  assert.match(garbage.calls[1].messages.at(-1).content, /return only the json/i);
  const wrongSchema = stub({need: 'maybe', kind: 'deals', facts: [], helpTopic: 'capabilities'});
  await assert.rejects(
    () => firstTurn({input: workInput('Which deals slipped this week?'), call: wrongSchema.call}),
    /intake check could not decide/i
  );
  assert.equal(wrongSchema.calls.length, 2);
});

test('a cancelled request stops instead of answering', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => firstTurn({input: workInput('Which deals slipped?'), call: stub(request()).call, signal: controller.signal}), /cancel/i);
});

// ---------------------------------------------------------------------------
// Live: the real local Qwen3-4B decides. Opt in with FIRST_TURN_LIVE=1.
// ---------------------------------------------------------------------------

const live = process.env.FIRST_TURN_LIVE === '1';
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = process.env.FIRST_TURN_LLAMA || join(cache, 'llama-b12962', 'llama-server');
const gguf = process.env.FIRST_TURN_GGUF || join(cache, 'answer4.gguf');

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const {port} = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startLocal() {
  await access(binary);
  await access(gguf);
  const port = await freePort();
  const token = randomUUID();
  const child = spawn(binary, ['-m', gguf, '--alias', 'Qwen3-4B-Instruct-2507', '--host', '127.0.0.1',
    '--port', String(port), '--api-key', token, '-c', '4096', '-np', '1'], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (child.exitCode !== null) throw Error('the local model exited before it was ready');
    const health = await fetch(base + '/health', {headers: {Authorization: 'Bearer ' + token}}).catch(() => null);
    if (health?.ok) return {child, base, token};
    await pause(250);
  }
  child.kill();
  throw Error('the local model did not start');
}

function liveCall({base, token}) {
  return {
    async complete({messages, schema, maxTokens}, signal) {
      const response = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
        body: JSON.stringify({model: 'Qwen3-4B-Instruct-2507', messages, temperature: 0, max_tokens: maxTokens,
          response_format: {type: 'json_schema', json_schema: {name: 'first_turn', strict: true, schema}}}),
        signal
      });
      const body = await response.json();
      const choice = body.choices?.[0];
      if (choice?.finish_reason !== 'stop' || !choice.message?.content?.trim()) throw Error('the local model stopped early');
      return {content: choice.message.content, tokens: body.usage?.completion_tokens || 0};
    }
  };
}

test('live: the real local model reaches the same decisions', {skip: live ? false : 'set FIRST_TURN_LIVE=1 with the cached checkpoints'}, async (t) => {
  const server = await startLocal();
  t.after(() => server.child.kill());
  const call = liveCall(server);
  const ask = async (prompt, sampleJobs) => firstTurn({input: workInput(prompt), call, sampleJobs});

  const pipeline = await ask('Which of our deals slipped this week? Make me a handoff for the pipeline call.');
  assert.ok(pipeline, 'a cold-start pipeline question is not left to invention');
  assert.equal(pipeline.inputRequest, true, pipeline.text);
  assert.match(pipeline.text, /deal or account name, previous and current close dates/i);
  assert.equal(sentences(pipeline.text), 2, pipeline.text);
  assert.doesNotMatch(pipeline.text, /acme|northwind|vertex|halo/i);

  const boundary = await ask('What can I do here before sharing company records?');
  assert.ok(boundary, 'a capability question is answered here, not by the composer');
  assert.equal(boundary.inputRequest, false, boundary.text);
  assert.doesNotMatch(boundary.text, /\bhipaa\b|\bgdpr\b|\bsoc ?2\b/i);
  assert.ok(sentences(boundary.text) <= 2, boundary.text);

  const sample = await ask('Show me a sample. How do I try this?');
  assert.ok(sample && /try with sample data/i.test(sample.text), 'a sample request points at the sample group');
  assert.ok(sample.text.includes(SAMPLE_JOBS[0]), sample.text);

  for (const prompt of [
    'Which deals are at risk this month? Build a one-pager for Monday.',
    'Summarise last quarter’s renewals for the board.',
    'Turn the note from Tuesday’s call into a follow-up memo.'
  ]) {
    const result = await ask(prompt);
    assert.ok(result && result.inputRequest === true, prompt + ' -> ' + (result ? result.text : 'continued'));
    assert.equal(sentences(result.text), 2, result.text);
  }

  for (const prompt of [
    'Make me a blank handoff template for a pipeline call.',
    'What does “slipped” mean in a pipeline?',
    figurePrompt
  ]) {
    assert.equal(await ask(prompt), null, prompt);
  }
});

test('a mention of an export, filter amounts or an empty fence supplies no records', async () => {
  for (const prompt of ['Summarise my attached export.', 'Which deals are above $50k and below $100k?', 'Summarise the deals below.\n```csv\n```']) {
    for (const need of ['inline','request']) {
      const decision = {...request(), need, facts: []};
      assert.equal((await firstTurn({input: workInput(prompt), call: stub(decision).call})).inputRequest, true, prompt);
    }
  }
});

test('an advisory question receives a generated answer without customer records or self-citations', async () => {
  const prompt = 'A plant opened a trial but its parent signs the renewal. How should I model the account so renewal stays with the contracting entity?';
  const replies = [help('capabilities'), {answer:'Link the trial to the plant and the renewal to its contracting parent.'}];
  const result = await firstTurn({input:workInput(prompt), call:{complete:async () => ({content:JSON.stringify(replies.shift())})}});
  assert.match(result.text, /contracting parent/);
  assert.equal(result.object, null);
  assert.deepEqual(result.citations, []);
  assert.equal(replies.length, 0);
});
