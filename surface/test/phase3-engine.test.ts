// Phase 3 engines and the scenario answer route. The measure engine builds every figure and
// difference from the records; the plan engine builds one construction and recalculates both cases
// and the gap. The answer route refuses a change that is not an input, a scenario this job did not
// set, a request that was not asked, and an answer with neither value — and writes nothing when it
// refuses (ADR 0012).
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {sameNumber} from '../src/contracts/construction.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {measureStage} from '../server/engines/measure.ts';
import {planStage, recalculateCases} from '../server/engines/plan.ts';
import {JobInputError, JobSession, runJob} from '../server/runtime.ts';
import {assumedProductionValue, differencesOwned, scenarioRecalculates} from '../server/criteria.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import type {MeasureGroundTruth, PlanGroundTruth} from '../server/tenant/model.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const scenarioOf = (jobId: string) => tenant.scenarios.find((scenario) => scenario.jobId === jobId)!;

describe('the measure engine builds every figure and difference from the records', () => {
  for (const jobId of ['T09', 'N02', 'N05', 'E08', 'N10']) {
    test(jobId + ' settles the figures and the reconciliation its truth plants', () => {
      const scenario = scenarioOf(jobId);
      const truth = scenario.groundTruth;
      const measureTruth: MeasureGroundTruth | null = truth.shape === 'measure' ? truth : truth.shape === 'measure-plan' ? truth.measure : null;
      assert.ok(measureTruth, jobId + ' has a measure truth');
      for (const [stageId, config] of Object.entries(configs[jobId]!)) {
        if (!config.measure) continue;
        const result = measureStage({policy: config.measure, stageId: jobId + '.' + stageId, tenant: source, tenantId: tenant.tenantId, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))});
        const figures: readonly {key: string; value: number}[] = measureTruth.figures;
        for (const expected of figures) {
          const figure = result.figures.find((candidate) => candidate.key === expected.key);
          assert.ok(figure, jobId + ' settles ' + expected.key);
          assert.ok(sameNumber(figure!.value, expected.value), jobId + ' ' + expected.key + ' is ' + figure!.value + ', the truth ' + expected.value);
        }
        if (!measureTruth.reconciliation) continue;
        assert.ok(result.reconciliation, jobId + ' reconciles');
        const byId = new Map(result.reconciliation!.differences.map((difference) => [difference.differenceId, difference]));
        assert.equal(result.reconciliation!.differences.length, measureTruth.reconciliation.differences.length, jobId + ' lists every difference');
        for (const wanted of measureTruth.reconciliation.differences) {
          const difference = byId.get(wanted.differenceId);
          assert.ok(difference, jobId + ' lists difference ' + wanted.differenceId);
          assert.ok(sameNumber(difference!.amount, wanted.amount), jobId + ' difference ' + wanted.differenceId + ' amount');
          assert.equal(difference!.kind ?? undefined, wanted.kind, jobId + ' difference ' + wanted.differenceId + ' kind');
          if (wanted.cause !== undefined) assert.equal(difference!.cause, wanted.cause, jobId + ' difference ' + wanted.differenceId + ' cause');
          if (wanted.openQuestion !== undefined) assert.equal(difference!.openQuestion, wanted.openQuestion, jobId + ' difference ' + wanted.differenceId + ' question');
          assert.equal(difference!.owner, wanted.owner, jobId + ' difference ' + wanted.differenceId + ' owner');
        }
      }
    });
  }
});

describe('the plan engine evaluates one construction for both cases and the gap', () => {
  for (const jobId of ['N04', 'N10', 'M14']) {
    test(jobId + ' recalculates both cases and the gap after the operator changes one input', () => {
      const scenario = scenarioOf(jobId);
      const truth = scenario.groundTruth;
      const planTruth: PlanGroundTruth | null = truth.shape === 'plan' ? truth : truth.shape === 'measure-plan' ? truth.plan : null;
      assert.ok(planTruth, jobId + ' has a plan truth');
      const stage = Object.entries(configs[jobId]!).find(([, config]) => config.plan)!;
      const built = planStage({policy: stage[1].plan!, tenant: source, tenantId: tenant.tenantId, request: scenario.request, jobId, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))});
      assert.equal(built.scenarioId, planTruth!.scenarioId, jobId + ' names its scenario');
      assert.equal(built.changedStepId, planTruth!.change.stepId, jobId + ' changes the input the truth names');
      // Apply the operator's change to the leaves and recalculate from the same construction.
      const leaves = new Map(built.leaves);
      const before = leaves.get(planTruth!.change.stepId);
      assert.ok(before, jobId + ' has the changed input');
      leaves.set(planTruth!.change.stepId, {baseline: planTruth!.change.baseline ?? before!.baseline, scenario: planTruth!.change.scenario ?? before!.scenario});
      const recalculated = recalculateCases(built.templates, leaves);
      const byId = new Map(recalculated.map((step) => [step.stepId, step]));
      for (const wanted of planTruth!.steps) {
        const step = byId.get(wanted.stepId);
        assert.ok(step, jobId + ' recalculates ' + wanted.stepId);
        assert.ok(sameNumber(step!.baseline, wanted.baseline), jobId + ' ' + wanted.stepId + ' baseline');
        assert.ok(sameNumber(step!.scenario, wanted.scenario), jobId + ' ' + wanted.stepId + ' scenario');
        assert.ok(sameNumber(step!.gap, wanted.gap), jobId + ' ' + wanted.stepId + ' gap');
      }
    });
  }

  test('M14 sums each region into the total, so a regional change reaches it (review Low note)', () => {
    const scenario = scenarioOf('M14');
    const stage = Object.entries(configs.M14!).find(([, config]) => config.plan)!;
    const built = planStage({policy: stage[1].plan!, tenant: source, tenantId: tenant.tenantId, request: scenario.request, jobId: 'M14', material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))});
    const total = built.templates.find((template) => template.stepId === 'demand-total-q1');
    assert.ok(total, 'the total is a construction step');
    assert.equal(total!.op, 'sum', 'the total is a sum over the region leaves, not a planted input');
    assert.ok(!built.leaves.has('demand-total-q1'), 'the total is no longer an input');
    // A regional change reaches the total and the gap the series shows.
    const leaves = new Map(built.leaves);
    const region = leaves.get('demand-north-america-q1')!;
    leaves.set('demand-north-america-q1', {baseline: region.baseline, scenario: 50});
    const byId = new Map(recalculateCases(built.templates, leaves).map((step) => [step.stepId, step]));
    assert.ok(sameNumber(byId.get('demand-total-q1')!.scenario, 120), 'the total follows the region');
    assert.ok(sameNumber(byId.get('gap-total-q1')!.scenario, -30), 'the shown gap follows the region');
  });
});

describe('the whole run: the runtime writes a clean, decision-led stream for each job', () => {
  for (const jobId of ['T09', 'N02', 'N05', 'E08', 'N04', 'N10', 'M14']) {
    test(jobId + ' runs done through runJob with a clean stream', async () => {
      const scenario = scenarioOf(jobId);
      const truth = scenario.groundTruth;
      const planTruth = truth.shape === 'plan' ? truth : truth.shape === 'measure-plan' ? truth.plan : null;
      const job = library.find((entry) => entry.jobId === jobId)!;
      const session = new JobSession('job-' + jobId.toLowerCase() + '-test', 'cap', {
        tenant: source, tenantId: tenant.tenantId, library, configs,
        model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
        stream: async function* () {}, now: () => 0,
      });
      // Play the operator as each request is written: the runtime writes input.requested, then
      // waits, so the answer is queued and lands after the wait is registered.
      const errors: unknown[] = [];
      session.onOp((op) => {
        if (op.op !== 'input.requested') return;
        queueMicrotask(() => {
          try {
            if (op.kind === 'attest') session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the test.'} as never);
            else if (op.kind === 'fields') session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'Given in the test.'}))} as never);
            else if (op.kind === 'scenario' && planTruth) session.answer({kind: 'scenario', requestId: op.requestId, scenarioId: op.scenarioId, stepId: planTruth.change.stepId, ...(planTruth.change.baseline === undefined ? {} : {baseline: planTruth.change.baseline}), ...(planTruth.change.scenario === undefined ? {} : {scenario: planTruth.change.scenario})} as never);
          } catch (error) { errors.push(error); }
        });
      });
      const result = await runJob(session, {request: scenario.request, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})), libraryJob: jobId}, {job, match: null, nearest: [], refused: false});
      assert.deepEqual(errors, [], jobId + ' the operator answered every request');
      assert.equal(result.outcome, 'done', jobId + ' ends done: ' + String(result.reason));
      assert.deepEqual(checkStream(session.ops, {library, stageConfigs: configs}), [], jobId + ' stream is clean');
      assert.equal(classifyRun(session.ops, {library, stageConfigs: configs}).run, 'decision-led', jobId + ' is decision-led');
    });
  }
});

describe('the scenario answer route refuses nothing it was not asked, and writes nothing', () => {
  const session = () => {
    const s = new JobSession('job-n04-test', 'cap', {
      tenant: source, tenantId: tenant.tenantId,
      library: [], configs,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {}, now: () => 0,
    });
    const built = planStage({policy: configs.N04!.s1!.plan!, tenant: source, tenantId: tenant.tenantId, request: scenarioOf('N04').request, jobId: 'N04', material: scenarioOf('N04').material.map((item) => ({id: item.id, title: item.title, text: item.text}))});
    s.plans.set(built.scenarioId, {scenario: built, stageId: 'N04.s1', criterionId: 'N04.c1', leaves: new Map(built.leaves)});
    return {s, built};
  };
  const refused = (body: unknown, status: number) => {
    const {s} = session();
    const before = s.ops.length;
    let error: unknown = null;
    try { s.answer(body as never); } catch (caught) { error = caught; }
    assert.ok(error instanceof JobInputError, 'refused with a JobInputError');
    assert.equal((error as JobInputError).status, status);
    assert.equal(s.ops.length, before, 'nothing was written');
  };

  test('a scenario this job did not set is refused', () => refused({kind: 'scenario', requestId: 'r', scenarioId: 'other', stepId: 'start', scenario: 2}, 404));
  test('a request that was not asked is refused', () => refused({kind: 'scenario', requestId: 'r', scenarioId: 'N04-scenario', stepId: 'start', scenario: 2}, 404));

  test('a step that is not an input is refused, and an answer with neither value is refused', () => {
    const {s} = session();
    s.awaitScenario('r1', {scenarioId: 'N04-scenario', criterionId: 'N04.c1'});
    for (const body of [
      {kind: 'scenario', requestId: 'r1', scenarioId: 'N04-scenario', stepId: 'cap1', scenario: 2},
      {kind: 'scenario', requestId: 'r1', scenarioId: 'N04-scenario', stepId: 'start'},
    ]) {
      const before = s.ops.length;
      assert.throws(() => s.answer(body as never), JobInputError);
      assert.equal(s.ops.length, before, 'nothing was written');
    }
  });

  test('a valid change is written as the operator\'s, and answers its request once', () => {
    const {s} = session();
    s.awaitScenario('r1', {scenarioId: 'N04-scenario', criterionId: 'N04.c1'});
    const written = s.answer({kind: 'scenario', requestId: 'r1', scenarioId: 'N04-scenario', stepId: 'start', scenario: 2} as never);
    assert.equal(written.op, 'scenario.changed');
    assert.equal(written.op === 'scenario.changed' ? written.by.kind : '', 'operator');
    // The request is answered once.
    assert.throws(() => s.answer({kind: 'scenario', requestId: 'r1', scenarioId: 'N04-scenario', stepId: 'start', scenario: 3} as never), JobInputError);
  });
});

// The criteria checks decide scenario-recalculates and differences-owned by the boundary's own
// rules (review F2), so a stream the checker contradicts is never reported met. These probes build
// the contradicting stream and assert both verdicts agree.
describe('the criteria checks agree with the boundary', () => {
  const runProbe = async (jobId: string, change: {stepId: string; baseline?: number; scenario?: number}): Promise<JobSession> => {
    const scenario = scenarioOf(jobId);
    const job = library.find((entry) => entry.jobId === jobId)!;
    const probe = new JobSession('job-' + jobId.toLowerCase() + '-probe', 'cap', {
      tenant: source, tenantId: tenant.tenantId, library, configs,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {}, now: () => 0,
    });
    probe.onOp((op) => {
      if (op.op !== 'input.requested') return;
      queueMicrotask(() => {
        if (op.kind === 'attest') probe.answer({kind: 'attest', requestId: op.requestId, met: true} as never);
        else if (op.kind === 'fields') probe.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'Given in the test.'}))} as never);
        else if (op.kind === 'scenario') probe.answer({kind: 'scenario', requestId: op.requestId, scenarioId: op.scenarioId, stepId: change.stepId, ...(change.baseline === undefined ? {} : {baseline: change.baseline}), ...(change.scenario === undefined ? {} : {scenario: change.scenario})} as never);
      });
    });
    await runJob(probe, {request: scenario.request, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})), libraryJob: jobId}, {job, match: null, nearest: [], refused: false});
    return probe;
  };

  test('a change that moves nothing is not met, and the checker contradicts it', async () => {
    // The scenario's start is 3 (the request names March); setting it to 3 again is no change.
    const probe = await runProbe('N04', {stepId: 'start', scenario: 3});
    const outcome = scenarioRecalculates(probe);
    assert.equal(outcome.met, false, 'the criteria check says not met: ' + outcome.note);
    // The same stream, claiming the criterion met, is contradicted at the end.
    for (const op of probe.ops) {
      if (op.op === 'criterion.checked' && op.criterionId === 'N04.c1') op.met = true;
      if (op.op === 'job.ended') {
        (op as {outcome: string}).outcome = 'done';
        (op as {criteria: {criterionId: string; met: boolean}[]}).criteria = (op as {criteria: {criterionId: string; met: boolean}[]}).criteria.map((criterion) => ({...criterion, met: true}));
      }
    }
    const violations = checkStream(probe.ops, {library, stageConfigs: configs});
    assert.ok(violations.some((violation) => violation.rule === 'contradicted-by-stream' && violation.message.includes('no change gave an input a new value')), 'the checker contradicts it: ' + violations.map((violation) => violation.rule + ' ' + violation.message).join(' | '));
  });

  test('a figure rebuilt after its reconciliation is not met, and the checker contradicts it', async () => {
    const probe = await runProbe('N05', {stepId: 'start'});
    assert.equal(differencesOwned(probe).met, true, 'a clean N05 reconciliation is met');
    const original = probe.ops.find((op) => op.op === 'figure.settled' && op.key === 'operating-book');
    assert.ok(original && original.op === 'figure.settled');
    const rebuilt = JSON.parse(JSON.stringify(original)) as Extract<Op, {op: 'figure.settled'}>;
    rebuilt.construction[0]!.label = rebuilt.construction[0]!.label + ' (rebuilt from other records)';
    const end = probe.ops.findIndex((op) => op.op === 'job.ended');
    probe.ops.splice(end, 0, rebuilt);
    const outcome = differencesOwned(probe);
    assert.equal(outcome.met, false, 'the criteria check says not met: ' + outcome.note);
    const violations = checkStream(probe.ops, {library, stageConfigs: configs});
    assert.ok(violations.some((violation) => violation.rule === 'contradicted-by-stream' && violation.message.includes('rebuilt from other records since')), 'the checker contradicts it: ' + violations.map((violation) => violation.rule + ' ' + violation.message).join(' | '));
  });
});

// ----------------------------------------------- batch D2 (P4-D): the seven measure and plan jobs
//
// The same three rules the built jobs are held to: the engine settles figures and differences that
// equal the hand-written truth, the plan recalculates both cases and the gap from one change, and
// the whole run ends done with a clean, decision-led stream. Added in a block of its own so the
// existing assertions are untouched.
const D2_JOBS = ['A12', 'N11', 'T12', 'E13', 'T04', 'T13', 'N12'] as const;

describe('the D2 measure and plan jobs', () => {
  for (const jobId of D2_JOBS) {
    test(jobId + ' settles the figures and differences its truth plants', () => {
      const scenario = scenarioOf(jobId);
      const truth = scenario.groundTruth;
      const measureTruth: MeasureGroundTruth | null = truth.shape === 'measure' ? truth : truth.shape === 'measure-plan' ? truth.measure : null;
      // A plan-only job has no measure truth to settle here.
      if (!measureTruth) return;
      const wantedFigures: readonly {key: string; value: number}[] = measureTruth.figures;
      const wantedReconciliation: MeasureGroundTruth['reconciliation'] = measureTruth.reconciliation;
      // Every figure the job's stages settle, by key, collected across the stages before any is
      // compared: a truth figure no stage produces must fail rather than be skipped.
      const settled = new Map<string, {value: number}>();
      let reconciliation: ReturnType<typeof measureStage>['reconciliation'];
      for (const [stageId, config] of Object.entries(configs[jobId]!)) {
        if (!config.measure) continue;
        const result = measureStage({policy: config.measure, stageId: jobId + '.' + stageId, tenant: source, tenantId: tenant.tenantId, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))});
        for (const figure of result.figures) settled.set(figure.key, figure);
        if (result.reconciliation) reconciliation = result.reconciliation;
      }
      for (const expected of wantedFigures) {
        const figure = settled.get(expected.key);
        assert.ok(figure, jobId + ' settles ' + expected.key);
        assert.ok(sameNumber(figure!.value, expected.value), jobId + ' ' + expected.key + ' is ' + figure!.value + ', the truth ' + expected.value);
      }
      if (wantedReconciliation) {
        assert.ok(reconciliation, jobId + ' reconciles');
        const byId = new Map(reconciliation!.differences.map((difference) => [difference.differenceId, difference]));
        assert.equal(reconciliation!.differences.length, wantedReconciliation.differences.length, jobId + ' lists every difference');
        for (const wanted of wantedReconciliation.differences) {
          const difference = byId.get(wanted.differenceId);
          assert.ok(difference, jobId + ' lists difference ' + wanted.differenceId);
          assert.ok(sameNumber(difference!.amount, wanted.amount), jobId + ' difference ' + wanted.differenceId + ' amount is ' + difference!.amount + ', the truth ' + wanted.amount);
          assert.equal(difference!.kind ?? undefined, wanted.kind, jobId + ' difference ' + wanted.differenceId + ' kind');
          if (wanted.cause !== undefined) assert.equal(difference!.cause, wanted.cause, jobId + ' difference ' + wanted.differenceId + ' cause');
          if (wanted.openQuestion !== undefined) assert.equal(difference!.openQuestion, wanted.openQuestion, jobId + ' difference ' + wanted.differenceId + ' question');
          assert.equal(difference!.owner, wanted.owner, jobId + ' difference ' + wanted.differenceId + ' owner');
        }
      }
    });
  }

  for (const jobId of ['N11', 'T12']) {
    test(jobId + ' recalculates both cases and the gap after the operator changes one input', () => {
      const scenario = scenarioOf(jobId);
      const planTruth = scenario.groundTruth as PlanGroundTruth;
      const stage = Object.entries(configs[jobId]!).find(([, config]) => config.plan)!;
      const built = planStage({policy: stage[1].plan!, tenant: source, tenantId: tenant.tenantId, request: scenario.request, jobId, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))});
      assert.equal(built.scenarioId, planTruth.scenarioId, jobId + ' names its scenario');
      assert.equal(built.changedStepId, planTruth.change.stepId, jobId + ' changes the input the truth names');
      const leaves = new Map(built.leaves);
      const before = leaves.get(planTruth.change.stepId);
      assert.ok(before, jobId + ' has the changed input');
      leaves.set(planTruth.change.stepId, {baseline: planTruth.change.baseline ?? before!.baseline, scenario: planTruth.change.scenario ?? before!.scenario});
      const byId = new Map(recalculateCases(built.templates, leaves).map((step) => [step.stepId, step]));
      for (const wanted of planTruth.steps) {
        const step = byId.get(wanted.stepId);
        assert.ok(step, jobId + ' recalculates ' + wanted.stepId);
        assert.ok(sameNumber(step!.baseline, wanted.baseline), jobId + ' ' + wanted.stepId + ' baseline');
        assert.ok(sameNumber(step!.scenario, wanted.scenario), jobId + ' ' + wanted.stepId + ' scenario');
        assert.ok(sameNumber(step!.gap, wanted.gap), jobId + ' ' + wanted.stepId + ' gap');
      }
    });
  }

  for (const jobId of D2_JOBS) {
    test(jobId + ' runs done through runJob with a clean, decision-led stream', async () => {
      const scenario = scenarioOf(jobId);
      const truth = scenario.groundTruth;
      const planTruth = truth.shape === 'plan' ? truth : truth.shape === 'measure-plan' ? truth.plan : null;
      const job = library.find((entry) => entry.jobId === jobId)!;
      const session = new JobSession('job-' + jobId.toLowerCase() + '-test', 'cap', {
        tenant: source, tenantId: tenant.tenantId, library, configs,
        model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
        stream: async function* () {}, now: () => 0,
      });
      const errors: unknown[] = [];
      session.onOp((op) => {
        if (op.op !== 'input.requested') return;
        queueMicrotask(() => {
          try {
            if (op.kind === 'attest') session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the test.'} as never);
            else if (op.kind === 'fields') session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'Given in the test.'}))} as never);
            else if (op.kind === 'scenario' && planTruth) session.answer({kind: 'scenario', requestId: op.requestId, scenarioId: op.scenarioId, stepId: planTruth.change.stepId, ...(planTruth.change.baseline === undefined ? {} : {baseline: planTruth.change.baseline}), ...(planTruth.change.scenario === undefined ? {} : {scenario: planTruth.change.scenario})} as never);
          } catch (error) { errors.push(error); }
        });
      });
      const result = await runJob(session, {request: scenario.request, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})), libraryJob: jobId}, {job, match: null, nearest: [], refused: false});
      assert.deepEqual(errors, [], jobId + ' the operator answered every request');
      assert.equal(result.outcome, 'done', jobId + ' ends done: ' + String(result.reason));
      assert.deepEqual(checkStream(session.ops, {library, stageConfigs: configs}), [], jobId + ' stream is clean');
      assert.equal(classifyRun(session.ops, {library, stageConfigs: configs}).run, 'decision-led', jobId + ' is decision-led');
    });
  }
});

// T12's job words: "Compare pipeline, cycle time, coverage, usage and win rates. Size the options
// and identify which assumption could reverse the choice." The win rate decides the gap (the
// absorbable pipeline is the option's pipeline times its win rate), and cycle time, coverage and
// usage are read into the construction from the option's own record so a reader sees them.
describe('T12 sizes each option from its own record (fix 4c)', () => {
  test('the win rate decides the gap and the other measures are read into the construction', () => {
    const scenario = scenarioOf('T12');
    const stage = Object.entries(configs.T12!).find(([, config]) => config.plan)!;
    const built = planStage({policy: stage[1].plan!, tenant: source, tenantId: tenant.tenantId, request: scenario.request, jobId: 'T12', material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}))});
    const capacity = built.templates.find((template) => template.stepId === 'capacity-enterprise-split-q1');
    assert.ok(capacity, 'the option has an absorbable-pipeline step');
    assert.equal(capacity!.op, 'product', 'the absorbable pipeline is built, not read');
    assert.deepEqual(capacity!.inputs, ['pipeline-enterprise-split-q1', 'winrate-enterprise-split-q1']);
    for (const id of ['cycletime-enterprise-split-q1', 'coverage-enterprise-split-q1', 'usage-enterprise-split-q1']) {
      const step = built.templates.find((template) => template.stepId === id);
      assert.ok(step, id + ' is read into the construction');
      assert.equal(step!.op, 'input');
      assert.ok(step!.receipts.some((receipt) => receipt.sourceId === 'decision-option' && receipt.recordId !== undefined), id + ' cites the option record');
    }
  });
});

// N11's assumed-production field states both cases (the assumption and the challenged value) and
// is never cut: a sentence that does not fit is asked of the operator, not recorded short.
describe('N11 records the assumption in both cases (fix 5)', () => {
  test('a production sentence that does not fit is asked, never cut', () => {
    const steps = Array.from({length: 40}, (_, at) => ({
      stepId: 'prod' + (at + 1), label: 'Month ' + (at + 1) + ' assumed production', op: 'product' as const,
      inputs: [], baseline: 100, scenario: 80, gap: -20, receipts: [],
    }));
    assert.equal(assumedProductionValue({scenario: {steps}}, new Map()), null, 'a long sentence is not recorded');
    const short = assumedProductionValue({scenario: {steps: steps.slice(0, 2)}}, new Map());
    assert.ok(short, 'a sentence that fits is recorded');
    assert.match(short!.value, /assumed 100, at the challenged value 80/);
  });

  test('a period the challenge left unchanged is not called challenged', () => {
    const steps = [
      {stepId: 'prod1', label: 'Jan assumed production', op: 'product' as const, inputs: [], baseline: 25, scenario: 25, gap: 0, receipts: []},
      {stepId: 'prod2', label: 'Feb assumed production', op: 'product' as const, inputs: [], baseline: 50, scenario: 40, gap: -10, receipts: []},
    ];
    const value = assumedProductionValue({scenario: {steps}}, new Map())!.value;
    assert.equal(value, 'Jan assumed production — assumed 25, not challenged; Feb assumed production — assumed 50, at the challenged value 40');
  });

  test('the run records the sentence the truth works by hand', async () => {
    const scenario = scenarioOf('N11');
    const truth = scenario.groundTruth as PlanGroundTruth;
    assert.ok(truth.fields && truth.fields.length > 0, 'N11 truth records a field');
    const job = library.find((entry) => entry.jobId === 'N11')!;
    const session = new JobSession('job-n11-field-test', 'cap', {
      tenant: source, tenantId: tenant.tenantId, library, configs,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {}, now: () => 0,
    });
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      queueMicrotask(() => {
        if (op.kind === 'attest') session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the test.'} as never);
        else if (op.kind === 'scenario') session.answer({kind: 'scenario', requestId: op.requestId, scenarioId: op.scenarioId, stepId: 'quota', scenario: 80} as never);
        else if (op.kind === 'fields') session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'Asked in the test.'}))} as never);
      });
    });
    await runJob(session, {request: scenario.request, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})), libraryJob: 'N11'}, {job, match: null, nearest: [], refused: false});
    const recorded = session.ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    for (const wanted of truth.fields ?? []) {
      const value = recorded.find((entry) => entry.field === wanted.field);
      assert.ok(value, 'the run records ' + wanted.field);
      assert.equal(value!.value, wanted.value);
    }
  });
});
