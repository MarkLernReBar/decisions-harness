// The job route, driven through requestListener with a stubbed model (as prototype/live.test.mjs
// drives the live server). These run all eight Phase 1 jobs end to end and check the stream,
// the ground truth and the three negative cases of ADR 0010, plus the route's own guards.
import assert from 'node:assert/strict';
import {after, before, describe, test} from 'node:test';
import {createServer, type Server} from 'node:http';
import {readFileSync} from 'node:fs';
import {requestListener} from '../../prototype/live.mjs';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {Op} from '../src/contracts/bridge.ts';
import {checkStream} from '../src/contracts/boundary.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {JOBS, OPERATOR, answerOn, checkJob, checkNegative, operatorPart, runJobOn, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

// A model stub. A single document is the identity comparison: 0.99 is in the can't-check band.
// Many documents are the library match: the test names the expected job's title, and its
// document wins with a clear margin. The explanation is prose the engine streams.
const call = {
  expected: null as string | null,
  prose: null as string[] | null,
  identity: 0.99,
  async rerank({documents}: {documents: readonly string[]}) {
    if (documents.length === 1) return [{index: 0, score: call.identity}];
    return documents.map((document, index) => ({index, score: call.expected && document.includes(call.expected) ? 0.999 : 0.001}));
  },
  async complete() {
    return {content: JSON.stringify({text: 'stub'}), tokens: 3};
  },
  async *stream() {
    for (const chunk of call.prose ?? ['Because ', 'the rule read the billing location.']) yield chunk;
  },
};

let server: Server;
let ctx: HarnessContext;

before(async () => {
  const state: {ready: unknown; call: unknown; authority: string | null} = {ready: {rank: 'x', answer: 'y'}, call, authority: null};
  server = createServer(requestListener(state));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  state.authority = '127.0.0.1:' + address.port;
  ctx = {origin: 'http://' + state.authority, tenant, library, stageConfigs};
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const postGate = (capability: string, body: unknown): Promise<Response> =>
  fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability}, body: JSON.stringify(body)});

type Refusal = {status: number; error: string};
const refusalOf = async (response: Response): Promise<Refusal> =>
  ({status: response.status, error: String(((await response.json()) as {error?: unknown}).error ?? '')});

// A second answer to a gate is refused for one of two reasons: the gate was answered (the job is
// still running), or the first answer ended the job and its capability no longer opens one.
const refusedAsAnswered = (refusal: Refusal): boolean =>
  (refusal.status === 409 && / was already answered\.$/.test(refusal.error)) ||
  (refusal.status === 404 && refusal.error === 'No active job matches this capability.');

describe('the job route', () => {
  const streams: Record<string, RunResult> = {};

  for (const jobId of JOBS) {
    test(jobId + ' reaches done with every criterion met, clean and decision-led', async () => {
      const unexpected: string[] = [];
      call.expected = library.find((job) => job.jobId === jobId)!.title;
      const result = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected));
      streams[jobId] = result;
      const failures: Failure[] = [];
      if (unexpected.length) failures.push({job: jobId, what: 'unexpected request: ' + unexpected.join('; ')});
      checkJob(ctx, jobId, result, failures);
      assert.deepEqual(failures, [], failures.map((failure) => failure.what).join(' | '));
    });
  }

  // Review of round 7, R4: the stream names the decision model as the producer of a row it decided.
  test('a row the decision model rules out is written by the decision, every other row by code', async () => {
    call.expected = library.find((job) => job.jobId === 'T02')!.title;
    call.identity = 0.0028;
    try {
      const result = await runJobOn(ctx, 'T02', operatorPart(ctx, OPERATOR.T02!, []));
      const resolved = result.ops.filter((op) => op.op === 'rows.resolved');
      const ruledOut = (op: (typeof resolved)[number]) => op.op === 'rows.resolved'
        && op.rows.some((row) => (row.receipts ?? []).some((receipt) => /not the same company/.test(receipt.excerpt ?? '')));
      const byDecision = resolved.filter(ruledOut);
      assert.ok(byDecision.some((op) => op.op === 'rows.resolved' && op.rows.some((row) => row.key === 'Meridianvale Works')));
      assert.ok(byDecision.every((op) => op.by.kind === 'decision' && op.by.model === 'Qwen3-Reranker-0.6B'));
      assert.ok(resolved.filter((op) => !ruledOut(op)).every((op) => op.by.kind === 'code'));
      assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), []);
    } finally {
      call.identity = 0.99;
    }
  });

  test('the operator answers only what the job asked', async () => {
    // Every request the job made is one the operator's table named, and every answer is the
    // operator's own operation with the request's id.
    for (const jobId of JOBS) {
      const result = streams[jobId]!;
      const expected = OPERATOR[jobId]!;
      const askedAttest = result.asked.filter((ask) => ask.kind === 'attest').map((ask) => ask.criterionId).sort();
      assert.deepEqual(askedAttest, [...expected.attest].sort(), jobId + ' asked the attestations the operator expected');
      for (const op of result.ops) {
        if (op.op === 'criterion.checked' && op.requestId !== undefined) assert.equal(op.by.kind, 'operator', jobId + ' attestation is the operator\'s');
        if (op.op === 'fields.recorded' && op.requestId !== undefined) assert.equal(op.by.kind, 'operator', jobId + ' answer to a request is the operator\'s');
      }
    }
  });

  test('the negative cases give the checker\'s exact rules, including one row of twenty', () => {
    const failures: Failure[] = [];
    checkNegative(streams.T01!, streams.T02!, ctx, failures);
    assert.deepEqual(failures, [], failures.map((failure) => failure.what).join(' | '));
  });

  test('a model that cannot explain still leaves the cause to code, and cites nothing (review H1)', async () => {
    call.prose = ['I could not say what happened here.'];
    try {
      call.expected = library.find((job) => job.jobId === 'A04')!.title;
      const result = await runJobOn(ctx, 'A04', operatorPart(ctx, OPERATOR.A04!, []));
      const failures: Failure[] = [];
      checkJob(ctx, 'A04', result, failures);
      assert.deepEqual(failures, [], failures.map((failure) => failure.what).join(' | '));
      const ranked = result.ops.filter((op) => op.op === 'causes.ranked');
      assert.equal(ranked.length, 1, 'the cause is decided from the records');
      assert.ok(ranked[0]!.op === 'causes.ranked' && ranked[0]!.by.kind === 'code');
      assert.ok(ranked[0]!.op === 'causes.ranked' && !ranked[0]!.causes.some((cause) => cause.text.includes('I could not say')), 'the cause is not the model\'s prose');
      for (const op of result.ops) if (op.op === 'narrative.delta') assert.deepEqual(op.cites, [], 'prose that names no event cites nothing');
    } finally {
      call.prose = null;
    }
  });

  test('a foreign origin, a wrong content type and a missing capability are refused', async () => {
    const foreign = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: 'http://example.test', 'Content-Type': 'application/json'}, body: '{}'});
    assert.equal(foreign.status, 403);
    const wrongType = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'text/plain'}, body: '{}'});
    assert.equal(wrongType.status, 403);
    const noCapability = await fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify({kind: 'stop'})});
    assert.equal(noCapability.status, 404);
  });

  test('an unknown library job is a 404 with no stream (review M-B)', async () => {
    const response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify({request: 'Screen this list.', libraryJob: 'T99', material: []})});
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
    const body = (await response.json()) as {error?: string};
    assert.match(body.error ?? '', /no job T99/);
  });

  test('a request no library job matches ends refused with the three nearest', async () => {
    // The stub scores every document 0.001, so nothing clears τ.
    call.expected = null;
    const scenario = tenant.scenarios.find((entry) => entry.jobId === 'T02')!;
    const response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify({request: scenario.request, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))})});
    const ops: Op[] = [];
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) ops.push(Op.parse(JSON.parse(line)));
    }
    assert.equal(ops[0]?.op, 'job.framed');
    const ended = ops.at(-1);
    assert.equal(ended?.op, 'job.ended');
    assert.equal(ended?.op === 'job.ended' ? ended.outcome : '', 'refused');
    assert.match(ended?.op === 'job.ended' ? String(ended.reason) : '', /Nearest: \S+ —/);
    assert.deepEqual(checkStream(ops, {library, stageConfigs}), []);
  });

  test('a bad request is refused before a stream opens', async () => {
    const response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify({request: '', libraryJob: 'T02', material: []})});
    assert.equal(response.status, 400);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/);
  });

  test('an answer is refused unless the job asked for it', async () => {
    // T01 waits on an attestation and a value, so it is still running while the answers are
    // posted. An answer to a request the job never made, or a confirmation of a proposal it
    // never made, is refused and never written.
    const scenario = tenant.scenarios.find((entry) => entry.jobId === 'T01')!;
    const body = {request: scenario.request, libraryJob: 'T01', material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))};
    const response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const capability = response.headers.get('x-job-capability')!;
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let answered = 0;
    let checkedBogus = false;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const op = JSON.parse(line);
        if (op.op !== 'input.requested') continue;
        if (!checkedBogus) {
          checkedBogus = true;
          const bogus = await fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability}, body: JSON.stringify({kind: 'attest', requestId: 'never-asked', met: true})});
          assert.equal(bogus.status, 404, 'an attestation with no request is refused');
          const proposal = await fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability}, body: JSON.stringify({kind: 'confirm', op: 'program.confirmed', subject: 'never-proposed'})});
          assert.equal(proposal.status, 404, 'a confirmation of a proposal the job never made is refused');
          const criteria = await fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability}, body: JSON.stringify({kind: 'confirm', op: 'criteria.confirmed', criteria: ['T01.c1']})});
          assert.equal(criteria.status, 409, 'criteria.confirmed is refused when the job proposed nothing');
          const wrongField = await fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability}, body: JSON.stringify({kind: 'fields', requestId: 'never-asked', values: [{field: 'owner', value: 'x'}]})});
          assert.equal(wrongField.status, 404, 'values with no request are refused');
        }
        answered += 1;
        await answerOn(ctx, capability, op.kind === 'attest' ? {kind: 'attest', requestId: op.requestId, met: true, note: 'ok'} : {kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field: string) => ({field, value: '2026-11-16'}))});
      }
    }
    assert.equal(answered, 2, 'the job asked for the operator\'s attestation and its value');
  });

  test('a long failure message is clipped, the stream still ends with job.ended, and the server survives (review M-A)', async () => {
    // The review's input: an M04 report whose lead cell is 700 characters and matches no lead,
    // so the trace throws. The fallback job.ended reason must be clipped to 600 characters; the
    // server must not write after the response ended.
    const scenario = tenant.scenarios.find((entry) => entry.jobId === 'M04')!;
    const report = scenario.material.find((item) => item.id === 'M04-material-report')!;
    const lines = report.text.split('\n');
    lines[1] = 'Z'.repeat(700) + lines[1]!.slice(lines[1]!.indexOf(','));
    const material = scenario.material.map((item) => (item.id === report.id ? {...item, text: lines.join('\n')} : item));
    const response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify({request: scenario.request, libraryJob: 'M04', material})});
    const ops: {op: string; outcome?: string; reason?: string}[] = [];
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) ops.push(JSON.parse(line));
    }
    const ended = ops.at(-1);
    assert.equal(ended?.op, 'job.ended');
    assert.equal(ended?.outcome, 'failed');
    assert.ok((ended?.reason ?? '').length <= 600, 'the reason is clipped to the contract limit');

    // The server is still alive: the next job runs normally.
    call.expected = library.find((job) => job.jobId === 'T02')!.title;
    const after = await runJobOn(ctx, 'T02', operatorPart(ctx, OPERATOR.T02!, []));
    const failures: Failure[] = [];
    checkJob(ctx, 'T02', after, failures);
    assert.deepEqual(failures, []);
  });

  test('a change job gates its exact action, writes after the approval, and reads back', async () => {
    call.expected = library.find((job) => job.jobId === 'T05')!.title;
    const gates: Extract<Op, {op: 'gate.requested'}>[] = [];
    const result = await runJobOn(ctx, 'T05', operatorPart(ctx, OPERATOR.T05!, []), {onGate: async (op, capability) => {
      gates.push(op);
      await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest});
    }});
    const failures: Failure[] = [];
    checkJob(ctx, 'T05', result, failures);
    assert.deepEqual(failures, [], failures.map((failure) => failure.what).join(' | '));
    assert.equal(gates.length, 1, 'one gate');
    assert.ok(gates[0]!.wayBackWrites, 'the gate carries its way back as writes');
    assert.ok(result.ops.some((op) => op.op === 'write.applied'), 'the write ran after the approval');
  });

  test('a gate answer with no digest or a different digest is refused, and writes nothing', async () => {
    call.expected = library.find((job) => job.jobId === 'T05')!.title;
    const refused: number[] = [];
    const result = await runJobOn(ctx, 'T05', operatorPart(ctx, OPERATOR.T05!, []), {onGate: async (op, capability) => {
      const post = (body: unknown) => fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability}, body: JSON.stringify(body)});
      refused.push((await post({kind: 'gate', gateId: op.gateId, answer: 'approved'})).status);
      refused.push((await post({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: 'sha256:' + '0'.repeat(64)})).status);
      await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest});
    }});
    assert.deepEqual(refused, [422, 422], 'a missing or different digest is refused');
    assert.equal(result.ops.filter((op) => op.op === 'write.applied').length, 1, 'only the approval wrote');
  });

  test('an answer after a decline is refused, and a declined gate writes nothing (review H1)', async () => {
    call.expected = library.find((job) => job.jobId === 'T05')!.title;
    let second: Refusal = {status: 0, error: ''};
    const result = await runJobOn(ctx, 'T05', operatorPart(ctx, OPERATOR.T05!, []), {onGate: async (op, capability) => {
      // Decline, then approve: the approval must be refused and nothing written. The decline ends
      // the job, so the approval meets the answered gate (409) or, once the job has ended, no job (404).
      assert.equal((await postGate(capability, {kind: 'gate', gateId: op.gateId, answer: 'declined', digest: op.action.digest})).status, 200);
      second = await refusalOf(await postGate(capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest}));
    }});
    assert.ok(refusedAsAnswered(second), 'the second answer is refused as answered or late: ' + JSON.stringify(second));
    assert.ok(!result.ops.some((op) => op.op === 'write.applied'), 'a declined gate writes nothing');
    const ended = result.ops.at(-1);
    assert.equal(ended?.op === 'job.ended' ? ended.outcome : '', 'stopped');
    assert.equal(result.ops.filter((op) => op.op === 'gate.answered').length, 1, 'one answer is recorded');
  });

  test('approve then approve is refused, and there is one write (review H1)', async () => {
    call.expected = library.find((job) => job.jobId === 'T05')!.title;
    let second = 0;
    const result = await runJobOn(ctx, 'T05', operatorPart(ctx, OPERATOR.T05!, []), {onGate: async (op, capability) => {
      assert.equal((await postGate(capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest})).status, 200);
      second = (await postGate(capability, {kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest})).status;
    }});
    assert.equal(second, 409, 'the second answer is refused');
    assert.equal(result.ops.filter((op) => op.op === 'write.applied').length, 1, 'one approval allows one write');
  });

  for (const pair of [['declined', 'approved'], ['approved', 'approved']] as const) {
    test('two answers sent at once (' + pair.join(' and ') + '): exactly one is accepted, recorded and acted on (review H1)', async () => {
      call.expected = library.find((job) => job.jobId === 'T05')!.title;
      let responses: Refusal[] = [];
      const result = await runJobOn(ctx, 'T05', operatorPart(ctx, OPERATOR.T05!, []), {onGate: async (op, capability) => {
        responses = await Promise.all(pair.map(async (answer) => refusalOf(await postGate(capability, {kind: 'gate', gateId: op.gateId, answer, digest: op.action.digest}))));
      }});
      assert.equal(responses.filter((response) => response.status === 200).length, 1, 'exactly one answer is accepted: ' + JSON.stringify(responses));
      assert.ok(responses.filter((response) => response.status !== 200).every(refusedAsAnswered), 'the other is refused as answered or late: ' + JSON.stringify(responses));
      const answers = result.ops.filter((op) => op.op === 'gate.answered');
      assert.equal(answers.length, 1, 'one answer is recorded');
      const recorded = answers[0]!.op === 'gate.answered' ? answers[0]!.answer : '';
      assert.equal(result.ops.filter((op) => op.op === 'write.applied').length, recorded === 'approved' ? 1 : 0, 'the job acts on the recorded answer only');
    });
  }

  test('a declined gate ends the job stopped and writes nothing', async () => {
    call.expected = library.find((job) => job.jobId === 'T05')!.title;
    const result = await runJobOn(ctx, 'T05', operatorPart(ctx, OPERATOR.T05!, []), {onGate: async (op, capability) => {
      await answerOn(ctx, capability, {kind: 'gate', gateId: op.gateId, answer: 'declined', digest: op.action.digest});
    }});
    const ended = result.ops.at(-1);
    assert.equal(ended?.op, 'job.ended');
    assert.equal(ended?.op === 'job.ended' ? ended.outcome : '', 'stopped');
    assert.ok(!result.ops.some((op) => op.op === 'write.applied'), 'nothing was written');
    assert.ok(!result.ops.some((op) => op.op === 'readback.checked'), 'nothing was read back');
  });

  test('a stop keeps the partial work and ends the job stopped', async () => {
    const scenario = tenant.scenarios.find((entry) => entry.jobId === 'T02')!;
    const body = {request: scenario.request, libraryJob: 'T02', material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))};
    const response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
    const capability = response.headers.get('x-job-capability')!;
    const ops: {op: string; outcome?: string; reason?: string}[] = [];
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let stopped = false;
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        ops.push(JSON.parse(line));
        if (!stopped && ops.length === 3) {
          stopped = true;
          const answer = await fetch(ctx.origin + '/api/jobs/answer', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability}, body: JSON.stringify({kind: 'stop', reason: 'Enough for now.'})});
          assert.equal(answer.status, 200);
        }
      }
    }
    const ended = ops.at(-1);
    assert.equal(ended?.op, 'job.ended');
    assert.equal(ended?.outcome, 'stopped');
    assert.ok(ops.length > 3, 'the partial work is kept');
  });
});
