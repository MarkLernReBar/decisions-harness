// The recorded Phase 1 streams in fixtures/streams/phase1/, one per job, from a run of
// test/acceptance/phase1.ts against the real local models. The canvas replays them, so each must
// still be a done, decision-led job that the boundary check passes with the current library.
// A library change that alters a Phase 1 job's criteria makes its recording stale; this test
// names the job. To record again: run the acceptance, then copy test/acceptance/streams/*.ndjson
// into fixtures/streams/phase1/.
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Op} from '../src/contracts/bridge.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JOBS} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));

const recorded = (jobId: string): Op[] =>
  readFileSync(new URL('../fixtures/streams/phase1/' + jobId + '.ndjson', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => Op.parse(JSON.parse(line)));

describe('the recorded Phase 1 streams', () => {
  for (const jobId of JOBS) {
    it(jobId + ' ends done with every criterion met, passes the boundary check with the current library, and is decision-led', () => {
      const ops = recorded(jobId);
      const ended = ops.at(-1);
      assert.ok(ended?.op === 'job.ended', 'the stream ends with job.ended');
      assert.equal(ended.outcome, 'done');
      assert.ok(ended.criteria.length > 0 && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
      assert.deepEqual(checkStream(ops, {library, stageConfigs}), []);
      assert.equal(classifyRun(ops, {library, stageConfigs}).run, 'decision-led');
    });
  }
});
