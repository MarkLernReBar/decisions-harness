// The recorded Phase 3 measure and plan streams in fixtures/streams/phase3/, one per job, from a
// run of test/acceptance/phase3.ts against the real local models. Each must still be a done,
// decision-led job that passes the boundary check with the current library and stage configs, and
// whose figures, differences and recalculations equal the scenario's planted truth.
// To record again: run the acceptance, then copy test/acceptance/streams/*.ndjson into
// fixtures/streams/phase3/.
import {describe, it} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Op} from '../src/contracts/bridge.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {PHASE3_JOBS, checkJob, type Failure, type HarnessContext} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

const recorded = (jobId: string): Op[] =>
  readFileSync(new URL('../fixtures/streams/phase3/' + jobId + '.ndjson', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => Op.parse(JSON.parse(line)));

describe('the recorded Phase 3 streams', () => {
  for (const jobId of PHASE3_JOBS) {
    it(jobId + ' ends done, settles or recalculates, and passes the boundary check', () => {
      const ops = recorded(jobId);
      const ended = ops.at(-1);
      assert.ok(ended?.op === 'job.ended', 'the stream ends with job.ended');
      assert.equal(ended.outcome, 'done');
      assert.ok(ended.criteria.length > 0 && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
      assert.deepEqual(checkStream(ops, {library, stageConfigs}), []);
      assert.equal(classifyRun(ops, {library, stageConfigs}).run, 'decision-led');
      const ctx: HarnessContext = {origin: '', tenant, library, stageConfigs};
      const failures: Failure[] = [];
      checkJob(ctx, jobId, {ops, asked: []}, failures, {requireDecisionMatch: false});
      assert.deepEqual(failures, [], jobId + ' equals its planted truth');
      const measured = ops.some((op) => op.op === 'figure.settled');
      const planned = ops.some((op) => op.op === 'scenario.set') && ops.some((op) => op.op === 'scenario.recalculated');
      assert.ok(measured || planned, jobId + ' settles a figure or recalculates a scenario');
    });
  }
});

// Batch D2's recorded streams, in fixtures/streams/library/, from a run of
// test/acceptance/library-d2.ts against the real local models. Each must still be a done,
// decision-led job that passes the boundary check with the current library and stage configs, and
// whose figures, differences and recalculations equal the scenario's planted truth.
// To record again: run the acceptance, then copy test/acceptance/streams/*.ndjson into
// fixtures/streams/library/.
const D2_JOBS = ['A12', 'N11', 'T12', 'E13', 'T04', 'T13', 'N12'] as const;

const recordedLibrary = (jobId: string): Op[] =>
  readFileSync(new URL('../fixtures/streams/library/' + jobId + '.ndjson', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => Op.parse(JSON.parse(line)));

describe('the recorded D2 streams', () => {
  for (const jobId of D2_JOBS) {
    it(jobId + ' ends done, settles or recalculates, and passes the boundary check', () => {
      const ops = recordedLibrary(jobId);
      const ended = ops.at(-1);
      assert.ok(ended?.op === 'job.ended', 'the stream ends with job.ended');
      assert.equal(ended.outcome, 'done');
      assert.ok(ended.criteria.length > 0 && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
      assert.deepEqual(checkStream(ops, {library, stageConfigs}), []);
      assert.equal(classifyRun(ops, {library, stageConfigs}).run, 'decision-led');
      const ctx: HarnessContext = {origin: '', tenant, library, stageConfigs};
      const failures: Failure[] = [];
      checkJob(ctx, jobId, {ops, asked: []}, failures, {requireDecisionMatch: false});
      assert.deepEqual(failures, [], jobId + ' equals its planted truth');
      const measured = ops.some((op) => op.op === 'figure.settled');
      const planned = ops.some((op) => op.op === 'scenario.set') && ops.some((op) => op.op === 'scenario.recalculated');
      assert.ok(measured || planned, jobId + ' settles a figure or recalculates a scenario');
    });
  }
});
