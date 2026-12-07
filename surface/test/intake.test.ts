// Intake's three outcomes and the re-post: when the decision model cannot separate the nearest
// library jobs, the operator chooses among them (docs/operator-surface-runtime.md, "How a job
// runs", step 1). The decision model is scripted, so each outcome is exact.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {type DecisionModel} from '../server/decisions.ts';
import {CODE, DECISION, JobInputError, JobSession, resolveIntake, runJob, validateJobRequest, type RuntimeDeps} from '../server/runtime.ts';
import {matchOf} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const tenantSource = createTenantSource(tenant);
const scenarioOf = (jobId: string) => tenant.scenarios.find((entry) => entry.jobId === jobId)!;

// A decision model that scores each library job by a table, so intake's outcome is exact. A job
// the table does not name scores 0.001.
const scripted = (scores: Record<string, number>): DecisionModel => ({
  async probability() { return {probability: 0.5, model: 'scripted'}; },
  async rank(_query, candidates) {
    return candidates
      .map((candidate) => ({id: candidate.id, score: scores[candidate.id] ?? 0.001}))
      .sort((a, b) => b.score - a.score);
  },
});

const deps = (model: DecisionModel): RuntimeDeps => ({
  tenant: tenantSource,
  tenantId: PHASE1_TENANT,
  library,
  configs,
  model,
  stream: async function* () { yield 'prose'; },
  now: () => Date.now(),
});

const statusOf = (error: unknown): number => (error instanceof JobInputError ? error.status : 0);

describe('intake', () => {
  test('run: the top job clears τ and δ and runs it', async () => {
    const intake = await resolveIntake(deps(scripted({T02: 0.99, T08: 0.02})), {request: scenarioOf('T02').request, material: []});
    assert.equal(intake.refused, false);
    assert.equal(intake.ask, undefined);
    assert.equal(intake.job.jobId, 'T02');
    assert.ok(intake.match);
    assert.equal(intake.match.cleared, true);
  });

  test('ask: the top job clears κ but not both bars, so the operator chooses', async () => {
    const intake = await resolveIntake(deps(scripted({T02: 0.46, T08: 0.45})), {request: scenarioOf('T02').request, material: []});
    assert.equal(intake.refused, false);
    assert.ok(intake.ask, 'intake asks');
    assert.equal(intake.ask!.request, scenarioOf('T02').request);
    assert.deepEqual(intake.ask!.candidates.map((candidate) => candidate.jobId), ['T02', 'T08']);
    for (const candidate of intake.ask!.candidates) {
      assert.equal(candidate.title, library.find((entry) => entry.jobId === candidate.jobId)!.title);
      assert.equal(candidate.triggerText, library.find((entry) => entry.jobId === candidate.jobId)!.triggerText);
    }
    assert.ok(intake.ask!.reason.includes('0.4600'), intake.ask!.reason);
  });

  test('refuse: the top job is below κ and the three nearest are named', async () => {
    const intake = await resolveIntake(deps(scripted({T02: 0.01, T08: 0.008, M01: 0.006})), {request: 'Book my travel.', material: []});
    assert.equal(intake.refused, true);
    assert.equal(intake.ask, undefined);
    assert.equal(intake.nearest.length, 3);
    assert.deepEqual(intake.nearest.map((match) => match.jobId), ['T02', 'T08', 'M01']);
  });

  test('a re-post runs the chosen job when the choice matches the candidates', async () => {
    const model = scripted({T02: 0.46, T08: 0.45});
    const asked = await resolveIntake(deps(model), {request: 'x', material: []});
    const ids = asked.ask!.candidates.map((candidate) => candidate.jobId);
    const repost = await resolveIntake(deps(model), {request: 'x', material: [], libraryJob: 'T08', chosenFrom: ids});
    assert.equal(repost.refused, false);
    assert.equal(repost.ask, undefined);
    assert.equal(repost.job.jobId, 'T08');
    assert.deepEqual(repost.chosen!.map((candidate) => candidate.jobId), ids);
    assert.equal(repost.chosen!.find((candidate) => candidate.jobId === 'T08')!.score, 0.45);
  });

  test('a re-post whose libraryJob is outside the candidates is refused 409', async () => {
    const model = scripted({T02: 0.46, T08: 0.45});
    await assert.rejects(
      resolveIntake(deps(model), {request: 'x', material: [], libraryJob: 'E03', chosenFrom: ['T02', 'T08']}),
      (error) => statusOf(error) === 409,
    );
  });

  test('a re-post whose chosenFrom differs from the candidates is refused 409', async () => {
    const model = scripted({T02: 0.46, T08: 0.45});
    // A job that was not offered, and the offered ids in the wrong order.
    await assert.rejects(
      resolveIntake(deps(model), {request: 'x', material: [], libraryJob: 'T02', chosenFrom: ['T02', 'M08']}),
      (error) => statusOf(error) === 409,
    );
    await assert.rejects(
      resolveIntake(deps(model), {request: 'x', material: [], libraryJob: 'T02', chosenFrom: ['T08', 'T02']}),
      (error) => statusOf(error) === 409,
    );
    await assert.rejects(
      resolveIntake(deps(model), {request: 'x', material: [], libraryJob: 'T02', chosenFrom: ['T02']}),
      (error) => statusOf(error) === 409,
    );
  });

  test('a re-post the model would now run on its own is refused 409', async () => {
    await assert.rejects(
      resolveIntake(deps(scripted({T02: 0.99, T08: 0.02})), {request: 'x', material: [], libraryJob: 'T02', chosenFrom: ['T02']}),
      (error) => statusOf(error) === 409,
    );
  });

  test('libraryJob without chosenFrom is the operator\'s own choice, not a re-post', async () => {
    const intake = await resolveIntake(deps(scripted({})), {request: 'x', material: [], libraryJob: 'E03'});
    assert.equal(intake.job.jobId, 'E03');
    assert.equal(intake.match, null);
    assert.equal(intake.ask, undefined);
    assert.equal(intake.refused, false);
    assert.equal(intake.chosen, undefined);
  });

  test('chosenFrom is refused without libraryJob, and must be one to three library job ids', () => {
    for (const body of [
      {request: 'x', material: [], chosenFrom: ['T02']},
      {request: 'x', material: [], libraryJob: 'T02', chosenFrom: []},
      {request: 'x', material: [], libraryJob: 'T02', chosenFrom: ['T02', 'T08', 'M01', 'E03']},
      {request: 'x', material: [], libraryJob: 'T02', chosenFrom: ['T02', 'X99']},
    ]) {
      assert.throws(() => validateJobRequest(body), (error) => statusOf(error) === 400, JSON.stringify(body));
    }
  });

  test('the program.set reason of a chosen job names the operator, the job and the inseparable scores', async () => {
    const model = scripted({T02: 0.46, T08: 0.45});
    const d = deps(model);
    const scenario = scenarioOf('T02');
    const asked = await resolveIntake(d, {request: scenario.request, material: []});
    const ids = asked.ask!.candidates.map((candidate) => candidate.jobId);
    const repost = await resolveIntake(d, {request: scenario.request, material: [], libraryJob: 'T02', chosenFrom: ids});
    const session = new JobSession('job-t02-chosen', 'cap-chosen', d);
    session.onOp((op) => {
      const request = op as {op?: string; kind?: string; requestId?: string};
      if (request.op === 'input.requested' && request.kind === 'attest') queueMicrotask(() => session.answer({kind: 'attest', requestId: request.requestId!, met: true}));
    });
    await runJob(session, {request: scenario.request, material: scenario.material, libraryJob: 'T02', chosenFrom: ids}, repost);
    const set = session.ops.find((op) => op.op === 'program.set');
    assert.ok(set && set.op === 'program.set', 'program.set was written');
    // The operator chose; only code or a decision may write program.set, so code writes the
    // operator's choice, as it does for a request that names its job.
    assert.deepEqual(set.by, CODE);
    assert.match(set.reason, /^The operator chose library job T02 — ".*" — among the jobs the decision model could not separate: T02 \(0\.4600\), T08 \(0\.4500\)\.$/, set.reason);
    // The acceptance harness reads the same reason as the operator's choice among those candidates.
    const matched = matchOf(session.ops)!;
    assert.equal(matched.by, 'chosen');
    assert.deepEqual(matched.candidates, [{jobId: 'T02', score: 0.46}, {jobId: 'T08', score: 0.45}]);
  });
});
