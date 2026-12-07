// The replay's hold-and-skip over requests, in a node test: the replay holds on a
// request, the operator's answer is applied, the recorded copy of the same answer is
// skipped, and the stream runs to the end without an error.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {createReplayController} from '../src/app/replay.ts';
import {JobStore, findRequest, metCriteriaCount, openRequests, pendingGate} from '../src/stream/store.ts';
import {OPERATOR} from '../src/canvas/labels.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until the replay holds on a request or the job ends, whichever comes first —
// bounded, so a broken replay fails the test instead of hanging it.
async function untilHolds(controller: ReturnType<typeof createReplayController>, store: JobStore, phase: () => string): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    await wait(5);
    if (phase() === 'holding' && openRequests(store.state).length > 0) return;
    if (store.state.ended || store.state.error) return;
  }
  void controller;
}

async function untilDone(store: JobStore): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    await wait(5);
    if (store.state.ended || store.state.error) return;
  }
}

const replayText = (job: string): string => readFileSync(new URL(`../fixtures/streams/phase1/${job}.ndjson`, import.meta.url), 'utf8');

test('the T01 replay answers a fields request live and skips the recorded copy', async () => {
  const store = new JobStore();
  let phase = '';
  const controller = createReplayController({store, text: replayText('T01'), onPhase: (next) => (phase = next), pacingScale: 0});
  controller.start();
  // Wait for the first hold (the attestation request).
  await untilHolds(controller, store, () => phase);
  assert.equal(store.state.requests.length >= 1, true, 'the replay held on a request');
  // The operator confirms the attestation live.
  const attest = store.state.requests.find((request) => request.answer === null)!;
  store.dispatch({
    op: 'criterion.checked',
    criterionId: attest.requested.criterionId,
    met: true,
    evidence: [],
    note: 'Answered at the desk.',
    requestId: attest.requested.requestId,
    by: OPERATOR,
  });
  controller.resumeAfterAnswer();
  await untilHolds(controller, store, () => phase);
  const fields = store.state.requests.find((request) => request.answer === null);
  assert.ok(fields, 'the replay holds on the fields request');
  assert.equal(fields!.requested.kind, 'fields');
  assert.deepEqual(fields!.requested.fields, ['fix date']);
  store.dispatch({
    op: 'fields.recorded',
    stageId: fields!.requested.stageId,
    subject: 'the recurring routing cause',
    values: [{field: 'fix date', value: '2026-11-16', receipts: []}],
    requestId: fields!.requested.requestId,
    by: OPERATOR,
  });
  controller.resumeAfterAnswer();
  await untilDone(store);
  assert.equal(store.state.error, null, 'no double answer slipped through');
  assert.equal(store.state.ended?.outcome, 'done');
  assert.equal(metCriteriaCount(store.state), store.state.criteria.length);
  // Exactly one recorded answer per request: the recorded copies were skipped.
  assert.equal(store.state.recorded.filter((op) => op.requestId === fields!.requested.requestId).length, 1);
  assert.equal(findRequest(store.state, fields!.requested.requestId)?.answer?.values?.[0]?.value, '2026-11-16');
  controller.stop();
});

test('the sample replay answers both of its requests live and runs clean to done', async () => {
  const text = readFileSync(new URL('../fixtures/streams/sample-t02-t06.ndjson', import.meta.url), 'utf8');
  const store = new JobStore();
  let phase = '';
  const controller = createReplayController({store, text, onPhase: (next) => (phase = next), pacingScale: 0});
  controller.start();
  let answered = 0;
  let gates = 0;
  for (let i = 0; i < 600 && !store.state.ended; i += 1) {
    await wait(10);
    const gate = pendingGate(store.state);
    if (gate) {
      gates += 1;
      store.dispatch({
        op: 'gate.answered',
        gateId: gate.requested.gateId,
        answer: 'approved',
        digest: gate.requested.action.digest,
        by: OPERATOR,
      });
      controller.resumeAfterAnswer();
      continue;
    }
    const open = openRequests(store.state);
    for (const request of open) {
      answered += 1;
      store.dispatch({
        op: request.requested.kind === 'attest' ? 'criterion.checked' : 'fields.recorded',
        ...(request.requested.kind === 'attest'
          ? {criterionId: request.requested.criterionId, met: true, evidence: [], note: 'Answered at the desk.'}
          : {stageId: request.requested.stageId, subject: 'the sender', values: (request.requested.fields ?? []).map((field) => ({field, value: 'now'}))}),
        requestId: request.requested.requestId,
        by: OPERATOR,
      } as never);
      controller.resumeAfterAnswer();
      break;
    }
  }
  assert.equal(store.state.error, null);
  assert.equal(store.state.ended?.outcome, 'done', 'the replay reaches the end only when every hold was answered');
  assert.equal(answered, 2, 'both requests were answered live');
  assert.equal(gates, 1, 'the gate was answered once');
  assert.equal(store.state.regions.map((region) => region.spec.kind).includes('write-set'), true);
  controller.stop();
});
