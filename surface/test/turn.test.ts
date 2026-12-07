// Your turn (ADR 0018): the job waits on the person only while it can still take their answer.
// Once the stream has failed or the job has ended, nothing may say the run waits for them: not
// the spine's list, not the top bar, not Now's cue on the rewind strip (App.tsx reads the same list).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {validateLine} from '../src/stream/client.ts';
import {JobStore} from '../src/stream/store.ts';
import {turnItems} from '../src/canvas/turn.ts';
import type {CoreOp} from '../src/contracts/stream.ts';

const t10 = (): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/library/T10.ndjson', import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as CoreOp);

// T10 folded up to and including its first hold: the run waits for the person there.
const atFirstHold = (): JobStore => {
  const ops = t10();
  const hold = ops.findIndex((op) => op.op === 'gate.requested' || op.op === 'input.requested');
  assert.ok(hold > 0, 'T10 holds for the person');
  const store = new JobStore();
  for (const op of ops.slice(0, hold + 1)) store.dispatch(op);
  assert.equal(store.state.error, null);
  return store;
};

test('at a hold the job waits on the person for exactly that hold', () => {
  const items = turnItems(atFirstHold().state);
  assert.equal(items.length, 1);
  assert.match(items[0]!.key, /^(gate|request):/);
});

test('a stream that failed at a hold waits on no one', () => {
  const store = atFirstHold();
  store.fail({message: 'line 13 is not a valid operation', line: 13});
  assert.notEqual(store.state.error, null);
  assert.deepEqual(turnItems(store.state), []);
});

test('a job that ended at a hold waits on no one', () => {
  const store = atFirstHold();
  const line = JSON.stringify({op: 'job.ended', outcome: 'stopped', criteria: [], reason: 'Stopped by the operator', by: {kind: 'operator'}});
  const parsed = validateLine(line, 1);
  assert.ok(parsed.ok && parsed.op, 'a stop is a valid operation');
  store.dispatch(parsed.op!);
  assert.equal(store.state.error, null);
  assert.notEqual(store.state.ended, null);
  assert.deepEqual(turnItems(store.state), []);
});
