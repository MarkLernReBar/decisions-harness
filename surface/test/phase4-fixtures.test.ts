// The recorded Phase 4 define, monitor and communicate replay streams in fixtures/streams/phase4/.
// They are the ADR 0013 fixtures with one value bent per variant, so the canvas can replay a
// state the base does not. Each must be the generator's output, parse, pass the boundary check,
// fold into the store without an error, and end with a named outcome.
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Op} from '../src/contracts/bridge.ts';
import {checkStream} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {apply, initialJobState} from '../src/stream/store.ts';
import type {CoreOp} from '../src/contracts/stream.ts';
import {PHASE4_STREAM_FILES} from '../scripts/write-phase4-streams.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));

const read = (name: string): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/phase4/' + name, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => Op.parse(JSON.parse(line)) as unknown as CoreOp);

describe('the Phase 4 replay streams', () => {
  it('are the generator output, unchanged', () => {
    for (const [name, body] of Object.entries(PHASE4_STREAM_FILES)) {
      assert.equal(readFileSync(new URL('../fixtures/streams/phase4/' + name, import.meta.url), 'utf8'), body,
        name + ': run node scripts/write-phase4-streams.ts');
    }
  });

  for (const name of Object.keys(PHASE4_STREAM_FILES)) {
    it(name + ' passes the boundary check and folds cleanly', () => {
      const ops = read(name);
      assert.deepEqual(checkStream(ops, {library, stageConfigs}), []);
      const state = ops.reduce(apply, initialJobState);
      assert.equal(state.error, null, state.error?.message);
      const ended = ops.at(-1);
      assert.equal(ended?.op, 'job.ended', 'the stream ends with a named outcome');
    });
  }
});
