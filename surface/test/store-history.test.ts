// The store keeps every step of a run, and a kept step stays exactly as it was (ADR 0019): rewind
// shows the run as it stood after any step, so a later operation must never change an earlier
// state. Each kept state is deep-frozen as soon as it is kept; an apply that wrote into an earlier
// state would throw. Checked against every recorded stream.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {apply, initialJobState, JobStore} from '../src/stream/store.ts';
import {validateLine} from '../src/stream/client.ts';
import type {CoreOp} from '../src/contracts/stream.ts';

const ROOT = fileURLToPath(new URL('../fixtures/streams/', import.meta.url));

const streams = (dir: string): string[] =>
  readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? streams(path) : path.endsWith('.ndjson') ? [path] : [];
  });

const opsOf = (path: string): CoreOp[] =>
  readFileSync(path, 'utf8').split('\n').flatMap((line, index) => {
    const result = validateLine(line, index + 1);
    assert.ok(result.ok, path + ':' + (index + 1) + ' is not a valid op');
    return result.op ? [result.op] : [];
  });

const freeze = (value: unknown): void => {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const key of Object.keys(value)) freeze((value as Record<string, unknown>)[key]);
};

test('every recorded run keeps one step per operation that changed it, and no step changes after it is kept', () => {
  let walked = 0;
  let kept = 0;
  for (const path of streams(ROOT)) {
    const name = path.slice(ROOT.length);
    const ops = opsOf(path);
    const store = new JobStore();
    let changed = 0;
    for (const op of ops) {
      const before = store.getState();
      store.dispatch(op); // throws here if apply writes into a state kept (and frozen) earlier
      if (store.getState() !== before) {
        changed += 1;
        const steps = store.getSteps();
        assert.equal(steps.at(-1)!.op, op, name + ': the step keeps the operation that made it');
        assert.equal(steps.at(-1)!.state, store.getState(), name + ': the step keeps the state it made');
        freeze(steps.at(-1)!.state);
      }
    }
    const steps = store.getSteps();
    assert.equal(steps.length, changed, name + ': one step per operation that changed the state');
    // Each kept state is still exactly what its operation made from the step before it.
    steps.forEach((step, index) => {
      const from = index === 0 ? initialJobState : steps[index - 1]!.state;
      assert.deepEqual(apply(from, step.op), step.state, name + ' step ' + (index + 1));
    });
    walked += 1;
    kept += steps.length;
  }
  assert.ok(walked > 0 && kept > 0, 'walked no recorded steps');
});

test('a new list after each step, and none after reset', () => {
  const [first, second] = opsOf(join(ROOT, 'sample-t02-t06.ndjson'));
  const store = new JobStore();
  store.dispatch(first!);
  const held = store.getSteps();
  store.dispatch(second!);
  assert.equal(held.length, 1, 'a list already handed out keeps what it had');
  assert.equal(store.getSteps().length, 2);
  store.fail({message: 'a line the schema rejected', line: 3});
  assert.equal(store.getSteps().length, 2, 'a rejected line is not a step');
  store.reset();
  assert.deepEqual(store.getSteps(), []);
});

test('an operation the reducer refuses is not a step: the strip ends at the last operation that held', () => {
  // Regression (review F1): a refused operation came back as a new state carrying the error, so
  // it was kept as a step and captioned as if it had happened ("Done: all 3 criteria met" on a job
  // whose ending was refused). T07 without its last check ends done with a criterion unmet.
  const ops = opsOf(join(ROOT, 'library', 'T07.ndjson'));
  const lastCheck = ops.findLastIndex((op) => op.op === 'criterion.checked');
  assert.ok(lastCheck > 0 && ops.at(-1)!.op === 'job.ended', 'T07 checks its criteria, then ends');
  const planted = ops.filter((_, index) => index !== lastCheck);
  const held = new JobStore();
  for (const op of planted.slice(0, -1)) held.dispatch(op);
  const store = new JobStore();
  for (const op of planted) store.dispatch(op);
  assert.match(store.getState().error?.message ?? '', /unmet/, 'the ending is refused');
  assert.equal(store.getState().ended, null);
  assert.ok(store.getSteps().every((step) => step.state.error === null), 'no kept step carries an error');
  assert.equal(store.getSteps().length, held.getSteps().length, 'the refused ending adds no step');
  assert.equal(store.getSteps().at(-1)!.op, planted.at(-2), 'the last step is the last operation that held');
});
