// The live client: starts a job through the route, streams its operations into the store,
// answers through the route with the capability header, and puts every failure on the
// canvas with what happened — nothing silent. Driven against the stub route
// (requestListener with a stub model, like route.test.ts) and against a fake fetch for
// the failure shapes the stub route cannot produce.
import assert from 'node:assert/strict';
import {after, before, describe, test} from 'node:test';
import {createServer, type Server} from 'node:http';
import {readFileSync} from 'node:fs';
import {createLiveClient, type AnswerBody, type MaterialInput} from '../src/stream/live.ts';
import {JobStore, openRequests} from '../src/stream/store.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';

// The stub model, exactly as route.test.ts drives it.
const stubCall = {
  async rerank({documents}: {documents: readonly string[]}) {
    return documents.map((_, index) => ({index, score: index === 0 ? 0.99 : 0.01}));
  },
  async complete() {
    return {content: JSON.stringify({text: 'stub'}), tokens: 3};
  },
  async *stream() {
    yield 'Because ';
    yield 'the rule read the billing location.';
  },
};

const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const scenario = (job: string) => {
  const found = tenant.scenarios.find((entry) => entry.jobId === job);
  if (!found) throw new Error('no scenario ' + job);
  return found;
};
const materialOf = (job: string): MaterialInput[] =>
  scenario(job).material.map((item) => ({id: item.id, title: item.title, text: item.text}));

let server: Server;
let origin = '';

before(async () => {
  const {requestListener} = await import('../../prototype/live.mjs');
  // One job's entry is removed, so the route error is tested without depending on which library
  // jobs are configured: a library job with no stage configuration is a route error, and by the
  // end of wave 2 every job is configured.
  const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
  const {A02: _removed, ...configsWithoutOne} = configs;
  const state: {ready: unknown; call: unknown; authority: string | null; jobsState?: unknown} = {ready: {rank: 'x', answer: 'y'}, call: stubCall, authority: null, jobsState: {call: stubCall, ready: true, configs: configsWithoutOne}};
  server = createServer(requestListener(state));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  state.authority = '127.0.0.1:' + address.port;
  origin = 'http://' + state.authority;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// Points the client's relative fetch at the stub server and adds the Origin header the
// browser sends on every POST, which the route's same-origin guard checks.
const relativeFetch = (impl: typeof fetch): typeof fetch => (input, init) => {
  const url = typeof input === 'string' && input.startsWith('/') ? origin + input : input;
  const headers = new Headers(init?.headers);
  if (!headers.has('Origin')) headers.set('Origin', origin);
  return impl(url as Parameters<typeof fetch>[0], {...init, headers});
};

describe('the live client against the stub route', () => {
  test('T01 runs from start to done, answering both requests through the route', async () => {
    const store = new JobStore();
    const client = createLiveClient({store, fetchImpl: relativeFetch(fetch)});
    const answers: AnswerBody[] = [];
    const drain = (async () => {
      // While the stream is open, answer each request as the route asks for it.
      for (let i = 0; i < 400 && !store.state.ended; i += 1) {
        const open = openRequests(store.state);
        for (const request of open) {
          if (request.requested.kind === 'attest') {
            answers.push({kind: 'attest', requestId: request.requested.requestId, met: true, note: 'Answered at the desk.'});
          } else {
            answers.push({
              kind: 'fields',
              requestId: request.requested.requestId,
              values: (request.requested.fields ?? []).map((field) => ({field, value: '2026-11-16'})),
            });
          }
          await client.answer(answers.at(-1)!);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    })();
    const result = await client.start(scenario('T01').request, materialOf('T01'), 'T01');
    await drain;
    assert.deepEqual(result, {ok: true});
    assert.equal(store.state.error, null);
    assert.equal(store.state.ended?.outcome, 'done');
    assert.ok(store.state.criteria.length > 0);
    assert.ok(store.state.criteria.every((criterion) => store.state.checked[criterion.id]?.met === true));
    // The answers went through the route: the stream carries them back as operator
    // operations bound to the request ids.
    const written = store.state.recorded
      .filter((op) => op.requestId !== undefined)
      .map((op) => op.requestId);
    assert.deepEqual(written, answers.filter((answer) => answer.kind === 'fields').map((answer) => (answer as {requestId: string}).requestId));
    for (const op of store.state.recorded) {
      if (op.requestId !== undefined) assert.equal(op.by.kind, 'operator');
    }
  });

  test('a stop through the route ends the job stopped and keeps the partial work', async () => {
    const store = new JobStore();
    const client = createLiveClient({store, fetchImpl: relativeFetch(fetch)});
    let stopped = false;
    const drain = (async () => {
      for (let i = 0; i < 400 && !store.state.ended; i += 1) {
        if (!stopped && store.state.regions.length >= 1) {
          stopped = true;
          const result = await client.answer({kind: 'stop', reason: 'Enough for now.'});
          assert.deepEqual(result, {ok: true});
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    })();
    const result = await client.start(scenario('T02').request, materialOf('T02'), 'T02');
    await drain;
    assert.deepEqual(result, {ok: true});
    assert.equal(store.state.ended?.outcome, 'stopped');
    assert.equal(store.state.ended?.reason, 'Enough for now.');
    assert.ok(store.state.regions.length >= 1, 'the partial work is kept');
  });

  test('a refused start names the route error; a 503 offers Try again', async () => {
    const store = new JobStore();
    const client = createLiveClient({store, fetchImpl: relativeFetch(fetch)});
    // A job the library holds but no stage configuration covers is a route error, not a stream.
    // The stub route is given a config set with A02's entry removed, so this does not depend on
    // which library jobs are configured.
    const refused = await client.start('Give A02 a business definition.', [], 'A02');
    assert.deepEqual(refused, {ok: false, retryable: false});
    assert.match(store.state.error!.message, /library job/);
    assert.equal(store.state.error!.retryable, undefined);

    const starting = new JobStore();
    const notReady = createLiveClient({store: starting, fetchImpl: relativeFetch(async (input, init) => {
      const response = await fetch(input, init);
      if (new URL(String(input)).pathname === '/api/jobs') {
        return new Response(JSON.stringify({error: 'Local models are starting.'}), {status: 503, headers: {'Content-Type': 'application/json'}});
      }
      return response;
    })});
    const fiftyThree = await notReady.start('x', []);
    assert.deepEqual(fiftyThree, {ok: false, retryable: true});
    assert.equal(starting.state.error!.retryable, true);
    assert.equal(starting.state.error!.message, 'Local models are starting.');
  });
});

describe('the live client against a fake fetch', () => {
  const json = (value: unknown, status = 200, headers?: Record<string, string>): Response =>
    new Response(JSON.stringify(value), {status, headers});

  const streamOf = (lines: string[]): Response => {
    const bytes = new TextEncoder().encode(lines.map((line) => line + '\n').join(''));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of [bytes.subarray(0, 40), bytes.subarray(40)]) controller.enqueue(chunk);
        controller.close();
      },
    });
    return new Response(body);
  };

  const frame = {
    op: 'job.framed',
    frame: {
      jobId: 'j', tenantId: 't', trigger: 'request', request: 'x', material: [],
      doneWhen: [{id: 'c1', text: 'The counts reconcile.', shape: 'screen', check: {kind: 'counts-reconcile'}, source: 'library', basis: 'shape'}],
    },
    by: {kind: 'code'},
  };

  test('a body line {"error": …} before the frame is the job error', async () => {
    const store = new JobStore();
    const failing = createLiveClient({store, fetchImpl: (async () => streamOf(['{"error":"The tenant source is unavailable."}'])) as unknown as typeof fetch});
    const result = await failing.start('x', []);
    assert.deepEqual(result, {ok: true});
    assert.equal(store.state.error!.message, 'The tenant source is unavailable.');
    assert.equal(store.state.frame, null);
  });

  test('a 300 with a choice is returned typed, starts no job, and the re-post carries chosenFrom', async () => {
    const store = new JobStore();
    const choice = {
      request: 'screen this list',
      reason: 'The decision model cannot tell the nearest library jobs apart: T02 — "Screen a list before outreach" scored 0.4674, below τ=0.5. Choose the job to run among T02 (score 0.4674).',
      candidates: [{jobId: 'T02', title: 'Screen a list before outreach', triggerText: 'A sender plans to load a sequence or campaign.', score: 0.4674, logOdds: -0.13}],
    };
    const client = createLiveClient({store, fetchImpl: (async () => json(choice, 300)) as unknown as typeof fetch});
    const result = await client.start('screen this list', []);
    assert.equal(result.ok, false);
    assert.ok(!result.ok && 'choice' in result, 'the result carries the choice');
    if (!result.ok && 'choice' in result) assert.deepEqual(result.choice, choice);
    assert.equal(store.state.frame, null, 'no job started');
    assert.equal(store.state.error, null, 'a choice is not an error');

    // A 300 the surface cannot read is an error, not a silent stop.
    const broken = new JobStore();
    const brokenClient = createLiveClient({store: broken, fetchImpl: (async () => json({nonsense: true}, 300)) as unknown as typeof fetch});
    const unread = await brokenClient.start('x', []);
    assert.deepEqual(unread, {ok: false, retryable: false});
    assert.match(broken.state.error!.message, /cannot read/);

    // The re-post posts the request, its material, the chosen job and the candidates as offered.
    let posted: unknown = null;
    const reposter = createLiveClient({store: new JobStore(), fetchImpl: (async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      posted = JSON.parse(String(init?.body));
      return json({error: 'stop here'}, 400);
    }) as unknown as typeof fetch});
    const repost = await reposter.start('screen this list', [{id: 'f1', title: 'List', text: 'Company' }], 'T02', ['T02']);
    assert.deepEqual(repost, {ok: false, retryable: false});
    assert.deepEqual(posted, {request: 'screen this list', material: [{id: 'f1', title: 'List', text: 'Company'}], libraryJob: 'T02', chosenFrom: ['T02']});
  });

  test('a stream that ends without job.ended says so', async () => {
    const store = new JobStore();
    const client = createLiveClient({store, fetchImpl: (async () => streamOf([JSON.stringify(frame)])) as unknown as typeof fetch});
    const result = await client.start('x', []);
    assert.deepEqual(result, {ok: true});
    assert.equal(store.state.error!.message, 'The stream ended before the job did.');
  });

  test('an invalid line keeps its line number; a network failure names itself', async () => {
    const broken = new JobStore();
    const brokenClient = createLiveClient({store: broken, fetchImpl: (async () => streamOf([JSON.stringify(frame), '{"op":"nonsense"}'])) as unknown as typeof fetch});
    await brokenClient.start('x', []);
    assert.equal(broken.state.error!.line, 2);

    const unreachable = new JobStore();
    const offline = createLiveClient({store: unreachable, fetchImpl: (async () => {
      throw new TypeError('connection refused');
    }) as unknown as typeof fetch});
    const result = await offline.start('x', []);
    assert.deepEqual(result, {ok: false, retryable: true});
    assert.match(unreachable.state.error!.message, /could not be reached: connection refused/);
  });

  test('a refused answer (4xx) surfaces the route error; a missing capability refuses locally', async () => {
    // A start first, so the client holds a capability from the response header.
    const store = new JobStore();
    let started = false;
    const client = createLiveClient({store, fetchImpl: (async () => {
      if (!started) {
        started = true;
        return streamOf(['{"error":"the start failed on the route"}']);
      }
      return json({error: 'The value must be text.'}, 422);
    }) as unknown as typeof fetch});
    // The start's response carries the capability header.
    const withHeader = createLiveClient({store, fetchImpl: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const response = started
        ? json({error: 'The value must be text.'}, 422)
        : streamOf(['{"error":"the start failed on the route"}']);
      if (!started) {
        started = true;
        // Rebuild the start response with the capability header.
        return new Response((response as Response).body, {status: 200, headers: {'Content-Type': 'application/x-ndjson', 'X-Job-Capability': 'cap-test'}});
      }
      return response;
    }) as unknown as typeof fetch});
    await withHeader.start('x', []);
    const refused = await withHeader.answer({kind: 'attest', requestId: 'r1', met: true});
    assert.deepEqual(refused, {ok: false, error: 'The value must be text.'});
    // A client that never started holds no capability, so it refuses locally.
    const bare = createLiveClient({store: new JobStore(), fetchImpl: (async () => json({accepted: true})) as unknown as typeof fetch});
    const local = await bare.answer({kind: 'stop', reason: 'x'});
    assert.equal(local.ok, false);
    if (!local.ok) assert.match(local.error, /capability/);
  });
});

describe('the network failure during the stream (F1)', () => {
  test('two good lines then the socket closes: the job error is shown and a retry can help', async () => {
    const store = new JobStore();
    // The review's stub shape: two good lines, then the socket closes mid-stream.
    const bytes = new TextEncoder().encode(
      JSON.stringify({op: 'job.framed', frame: {jobId: 'j', tenantId: 't', trigger: 'request', request: 'x', material: [], doneWhen: [{id: 'c1', text: 'x', shape: 'screen', check: {kind: 'counts-reconcile'}, source: 'library', basis: 'shape'}]}, by: {kind: 'code'}}) + '\n'
      + JSON.stringify({op: 'program.set', program: {programId: 'p', source: 'library', libraryJob: 'T02', stages: [{stageId: 's1', shape: 'screen', title: 'S', regions: [], checks: ['c1']}]}, reason: 'r', by: {kind: 'decision', model: 'm'}}) + '\n',
    );
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 60));
        controller.enqueue(bytes.subarray(60));
        setTimeout(() => controller.error(new TypeError('network error')), 5);
      },
    });
    // The retried run gets a whole stream: the same two lines and the job's end.
    const whole = new TextEncoder().encode(
      new TextDecoder().decode(bytes)
      + JSON.stringify({op: 'job.ended', outcome: 'stopped', criteria: [{criterionId: 'c1', met: false}], reason: 'Stopped at the desk.', by: {kind: 'code'}}) + '\n',
    );
    let called = 0;
    const client = createLiveClient({store, fetchImpl: (async () => {
      called += 1;
      return new Response(called === 1 ? body : new ReadableStream<Uint8Array>({start(c) { c.enqueue(whole); c.close(); }}), {
        status: 200,
        headers: {'Content-Type': 'application/x-ndjson', 'X-Job-Capability': 'cap'},
      });
    }) as unknown as typeof fetch});
    const result = await client.start('x', []);
    assert.deepEqual(result, {ok: false, retryable: true}, 'the client reports the interrupted stream');
    assert.match(store.state.error!.message, /The stream was interrupted/);
    assert.equal(store.state.error!.retryable, true);
    // The partial work stays: the frame and the program are on the canvas.
    assert.notEqual(store.state.frame, null);
    assert.ok(store.state.stages.length > 0);
    // And trying again can help: the retry starts over, the interruption is gone and the
    // retried run reaches its end.
    const second = await client.retry();
    assert.deepEqual(second, {ok: true});
    assert.equal(called, 2, 'the retry posted the request once more');
    assert.equal(store.state.error, null, 'the interruption no longer shows');
    assert.equal(store.state.ended?.outcome, 'stopped', 'the retried run reached its end');
  });
});

describe('the scenario answer body', () => {
  test('a change to one input posts exactly the change the operator entered', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const client = createLiveClient({
      store: new JobStore(),
      fetchImpl: (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (typeof input === 'string' && input.endsWith('/api/jobs')) {
          // A start whose stream ends before the job does: the answer tests only the body.
          return new Response(new TextEncoder().encode('{"error":"the start is not under test"}\n'), {
            status: 200,
            headers: {'Content-Type': 'application/x-ndjson', 'X-Job-Capability': 'cap-scenario'},
          });
        }
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return new Response(JSON.stringify({accepted: true}), {status: 200, headers: {'Content-Type': 'application/json'}});
      }) as unknown as typeof fetch,
    });
    // The scenario field alone: the body names the request it answers, the scenario, the
    // input, and the one value that changed. A start first, so the client holds a capability.
    await client.start('x', []);
    const scenarioOnly = await client.answer({kind: 'scenario', requestId: 'r1', scenarioId: 's1', stepId: 'start', scenario: 2});
    assert.deepEqual(scenarioOnly, {ok: true});
    assert.deepEqual(bodies.at(-1), {kind: 'scenario', requestId: 'r1', scenarioId: 's1', stepId: 'start', scenario: 2});
    // The baseline field alone.
    await client.answer({kind: 'scenario', requestId: 'r1', scenarioId: 's1', stepId: 'start', baseline: 3});
    assert.deepEqual(bodies.at(-1), {kind: 'scenario', requestId: 'r1', scenarioId: 's1', stepId: 'start', baseline: 3});
    // Both at once.
    await client.answer({kind: 'scenario', requestId: 'r1', scenarioId: 's1', stepId: 'start', baseline: 3, scenario: 5});
    assert.deepEqual(bodies.at(-1), {kind: 'scenario', requestId: 'r1', scenarioId: 's1', stepId: 'start', baseline: 3, scenario: 5});
  });
});
