// The recorded P4-D batch D1 change streams in fixtures/streams/library/, one per job, from a
// run of test/acceptance/library-d1.ts against the real local models. The canvas replays them,
// so each must still be a done, decision-led change job that the boundary check passes with the
// current library and stage configs, with its gate's way back, its write and its readback.
// To record again: run the acceptance, then copy test/acceptance/streams/*.ndjson into
// fixtures/streams/library/.
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Op} from '../src/contracts/bridge.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {D1_JOBS} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));

const recorded = (jobId: string): Op[] =>
  readFileSync(new URL('../fixtures/streams/library/' + jobId + '.ndjson', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => Op.parse(JSON.parse(line)));

describe('the recorded P4-D batch D1 streams', () => {
  for (const jobId of D1_JOBS) {
    it(jobId + ' ends done, writes after its gate, reads back, and passes the boundary check', () => {
      const ops = recorded(jobId);
      const ended = ops.at(-1);
      assert.ok(ended?.op === 'job.ended', 'the stream ends with job.ended');
      assert.equal(ended.outcome, 'done');
      assert.ok(ended.criteria.length > 0 && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
      assert.deepEqual(checkStream(ops, {library, stageConfigs}), []);
      assert.equal(classifyRun(ops, {library, stageConfigs}).run, 'decision-led');
      const gate = ops.find((op) => op.op === 'gate.requested');
      assert.ok(gate?.op === 'gate.requested' && gate.wayBackWrites, 'the gate carries its way back as writes');
      assert.ok(ops.some((op) => op.op === 'write.applied'), 'the write ran');
      assert.ok(ops.some((op) => op.op === 'readback.checked'), 'the readback ran');
    });
  }
});
