// Declining the gate during a replay records what a live run records: the operator's answer, in
// their own name with the action's digest, then the stop (regression: the replay stopped without
// the answer, so the gate read as never answered and the proof sheet said "Not answered").
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import type {CoreOp} from '../src/contracts/stream.ts';
import {apply, initialJobState, pendingGate, type JobState} from '../src/stream/store.ts';
import {declinedGateOps} from '../src/app/replay.ts';
import {hasEnded, proofOf} from '../src/canvas/proof/proof.ts';

const ops: CoreOp[] = readFileSync(new URL('../fixtures/streams/change-decline.ndjson', import.meta.url), 'utf8')
  .split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as CoreOp);
const fold = (list: readonly CoreOp[], from: JobState = initialJobState): JobState => list.reduce(apply, from);

const REASON = 'Stopped before the change. Work completed so far is kept; nothing was written.';

test('declining the pending gate in a replay answers it, then stops the stage and the job', () => {
  const asked = ops.findIndex((op) => op.op === 'gate.requested');
  const held = fold(ops.slice(0, asked + 1));
  assert.ok(pendingGate(held), 'the replay holds on the gate');

  const declined = fold(declinedGateOps(held, REASON), held);
  assert.equal(declined.error, null);
  const live = fold(ops);

  const gateOf = (state: JobState) => state.regions.find((region) => region.gate)!.gate!;
  assert.deepEqual(gateOf(declined).answer, gateOf(live).answer, 'the gate carries the operator\'s decline, as in the recorded live run');
  assert.equal(declined.ended?.outcome, 'stopped');
  assert.deepEqual(declined.stageState, live.stageState, 'the same stage stops');
  assert.ok(hasEnded(declined));
  assert.equal(proofOf(declined).gates[0]!.status, 'declined', 'the proof sheet says declined, not "not answered"');
});

test('with no pending gate there is nothing to decline', () => {
  assert.deepEqual(declinedGateOps(fold(ops), REASON), []);
});
