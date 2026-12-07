// N06 end to end (ADR 0015, wave 2 W3): the investigation settles the disputed deal and its
// transfer evidence, and the define stage classifies the carried deals by the commission-split
// rule. The class is computed from the deals' own facts; no record states it.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {checkPhase4Truth, checkStaged, stageOps, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'N06')!;
const job = library.find((entry) => entry.jobId === 'N06')!;

async function runN06(): Promise<RunResult> {
  const session = new JobSession('job-n06-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'input.requested' && op.kind === 'attest') setImmediate(() => session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the thread.'}));
    if (op.op === 'input.requested' && op.kind === 'fields') setImmediate(() => session.answer({
      kind: 'fields', requestId: op.requestId,
      values: (op.fields ?? []).map((field) => ({field, value: 'Recorded by the operator: ' + field})),
    }));
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'N06',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('N06 · Resolve the evidence in a credit dispute', () => {
  test('the job ends done, every stage equals its truth and the deals equal their classes', async () => {
    const result = await runN06();
    const failures: Failure[] = [];
    checkStaged(ctx, 'N06', result, failures, {requireDecisionMatch: false});
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape === 'staged') {
      for (const stage of truth.stages) if (stage.truth && (stage.truth.shape === 'define' || stage.truth.shape === 'monitor' || stage.truth.shape === 'communicate')) {
        checkPhase4Truth('N06', stage.truth, stageOps(result.ops, 'N06.' + stage.stageId), (what) => failures.push({job: 'N06', what}));
      }
    }
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    const rules = [...new Set(checkStream(result.ops, {library, stageConfigs}).map((violation) => violation.rule))];
    assert.deepEqual(rules, [], 'checkStream is clean');
  });

  test('the carried deal classifies by the rule, and the decision is recorded', async () => {
    const result = await runN06();
    const cases = result.ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
    assert.equal(cases.length, 1, 'the one carried deal is the one case');
    const byId = new Map(cases.map((entry) => [entry.caseId, entry.classId]));
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape !== 'staged') return;
    const wanted = truth.stages.find((stage) => stage.stageId === 's2')!.truth as {shape: 'define'; cases: {caseId: string; classId: string}[]};
    for (const entry of wanted.cases) assert.equal(byId.get(entry.caseId), entry.classId, entry.caseId);
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    assert.ok(recorded.some((value) => value.field === 'the decision'), 'the decision is recorded');
    assert.ok(recorded.some((value) => value.field === 'who authorized it'), 'who authorized it is recorded');
  });

  test('a carried-scope stage that classifies a case no carried item gives is refused', async () => {
    // The carried reading holds every classified case to a carried item. A case the carried item
    // does not cite is refused, not silently counted.
    const result = await runN06();
    const mutated = result.ops.map((op) => (op.op === 'cases.classified' ? {...op, cases: op.cases.map((entry) => ({...entry, caseId: 'opp-not-carried'}))} : op));
    const found = checkStream(mutated, {library, stageConfigs}).find((violation) => violation.rule === 'contradicted-by-stream' && /carried/.test(violation.message));
    assert.ok(found, checkStream(mutated, {library, stageConfigs}).map((violation) => violation.rule + ':' + violation.message).join(' | '));
  });

  test('a carried deal that cites no opportunity stops the defining stage', async () => {
    const {runDefineStage} = await import('../server/engines/define.ts');
    const carry = stageConfigs.N06!.s2!.carry![0]!;
    const part = {as: carry.as, from: carry.from, take: carry.take, items: [{itemId: 'nothing', receipts: []}]};
    assert.throws(
      () => runDefineStage(
        new JobSession('job-n06-x', 'cap', {tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}, stream: async function* () {}, now: () => 0}),
        'N06.s2', stageConfigs.N06!.s2!.define!, source, tenant.tenantId, scenario.request,
        scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
        new Map([[carry.as, part]]),
      ),
      /cites 0 opportunity records/,
    );
  });
});
