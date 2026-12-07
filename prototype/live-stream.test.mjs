// The streaming adapter added for the job runtime: workCall.stream speaks llama-server's
// OpenAI-compatible `stream: true` and yields the model's prose as it arrives.
//
// Run with: node --test prototype/live-stream.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {workCall} from './live.mjs';

// A tiny stand-in for llama-server's chat-completions endpoint.
async function stubServer(handler) {
  const server = createServer(handler);
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const base = 'http://127.0.0.1:' + server.address().port;
  return {base, close: () => new Promise((ok) => server.close(ok))};
}

const sse = (chunks) => chunks.map((chunk) => 'data: ' + JSON.stringify({choices: [{delta: {content: chunk}}]}) + '\n\n').join('') + 'data: [DONE]\n\n';

test('stream yields each delta and stops at [DONE]', async () => {
  let body = null;
  const stub = await stubServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      body = JSON.parse(raw);
      res.writeHead(200, {'Content-Type': 'text/event-stream'});
      res.write(sse(['Because ', 'the rule ', 'read the billing location.']));
      res.end();
    });
  });
  try {
    const call = workCall({rank: stub.base, answer: stub.base});
    const chunks = [];
    for await (const chunk of call.stream({messages: [{role: 'user', content: 'Explain.'}], maxTokens: 40})) chunks.push(chunk);
    assert.deepEqual(chunks, ['Because ', 'the rule ', 'read the billing location.']);
    assert.equal(body.stream, true, 'the request asks the server to stream');
    assert.equal(body.max_tokens, 40);
  } finally {
    await stub.close();
  }
});

// A broken stream must be an error, never a silent truncation (review M-D).
async function streamWith(body) {
  const stub = await stubServer((req, res) => {
    req.on('data', () => {});
    req.on('end', () => {
      res.writeHead(200, {'Content-Type': 'text/event-stream'});
      res.write(body);
      res.end();
    });
  });
  try {
    const call = workCall({rank: stub.base, answer: stub.base});
    const chunks = [];
    for await (const chunk of call.stream({messages: [], maxTokens: 10})) chunks.push(chunk);
    return {chunks};
  } finally {
    await stub.close();
  }
}

test('a data line that is not JSON is an error, not a dropped chunk', async () => {
  await assert.rejects(
    streamWith('data: ' + JSON.stringify({choices: [{delta: {content: 'ok '}}]}) + '\n\ndata: this is not json\n\n'),
    /sent a data line that is not JSON/,
  );
});

test('a data line carrying an error is an error', async () => {
  await assert.rejects(
    streamWith('data: ' + JSON.stringify({choices: [{delta: {content: 'ok '}}]}) + '\n\ndata: ' + JSON.stringify({error: 'model exploded'}) + '\n\n'),
    /reported an error: .*model exploded/,
  );
});

test('a stream that ends without [DONE] is incomplete, not finished', async () => {
  await assert.rejects(
    streamWith('data: ' + JSON.stringify({choices: [{delta: {content: 'cut short'}}]}) + '\n\n'),
    /ended without \[DONE\]/,
  );
});

test('stream reports a failed inference instead of ending silently', async () => {
  const stub = await stubServer((req, res) => {
    res.writeHead(500, {'Content-Type': 'text/plain'});
    res.end('model crashed');
  });
  try {
    const call = workCall({rank: stub.base, answer: stub.base});
    await assert.rejects(async () => {
      for await (const _ of call.stream({messages: [], maxTokens: 10})) void _;
    }, /Inference failed at \/v1\/chat\/completions \(500\)/);
  } finally {
    await stub.close();
  }
});
