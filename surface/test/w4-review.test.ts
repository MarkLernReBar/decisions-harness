// The W4 review, round 2: one test per finding the independent review sent back, each written
// before its fix and held to it. The runner runs a job in process against a tenant the test may
// relabel or extend, so a finding can be held to what the check computed rather than to what a
// record's truth label says.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {Tenant} from '../server/tenant/model.ts';
import {checkJob, type Failure, type HarnessContext} from './acceptance/harness.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource, type TenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob, type RuntimeDeps} from '../server/runtime.ts';
import {RERANKER_MODEL, type DecisionModel} from '../server/decisions.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {A07_EVIDENCE} from '../server/tenant/scenarios/A07.ts';
import {EVIDENCE_VALUE} from '../server/tenant/scenarios/A13.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const baseTenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const ctx: HarnessContext = {origin: 'http://in-process', tenant: baseTenant, library, stageConfigs};

const model: DecisionModel = {
  async probability() { return {probability: 0.99, model: RERANKER_MODEL}; },
  async rank(_query, candidates) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); },
};
const generate: RuntimeDeps['generate'] = async (input) => {
  const user = input.messages[input.messages.length - 1]?.content ?? '';
  const block = user.split('Facts:\n')[1] ?? '';
  const lines = block.split('\n').filter(Boolean);
  return {value: {sentences: lines.map((line) => ({text: line.slice(line.indexOf(': ') + 2)}))}, tokens: 0};
};

// A fresh tenant the test may change — a run relabelled, an activity added, a record's state moved.
const freshTenant = (): Tenant => buildTenant(PHASE1_SEED, PHASE1_TENANT);

// Run one job in process against the tenant and source the test supplies.
async function runOn(tenant: Tenant, source: TenantSource, jobId: string, answers: {attest?: string[]; classify?: Record<string, string>; scenario?: {stepId: string; scenario?: number}; configs?: typeof stageConfigs} = {}): Promise<{ops: Op[]; errors: unknown[]; asked: string[]}> {
  const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const job = library.find((entry) => entry.jobId === jobId)!;
  const session = new JobSession('job-' + jobId.toLowerCase() + '-review', 'cap-review', {
    tenant: source, tenantId: tenant.tenantId, library, configs: answers.configs ?? stageConfigs,
    model, stream: async function* () {}, generate, now: () => 0,
  });
  const asked: string[] = [];
  const errors: unknown[] = [];
  session.onOp((op) => {
    if (op.op !== 'input.requested') return;
    asked.push(op.kind + ':' + op.criterionId);
    queueMicrotask(() => {
      try {
        if (op.kind === 'attest' && (answers.attest ?? []).includes(op.criterionId)) {
          session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Confirmed in the thread.'});
        } else if (op.kind === 'classify' && answers.classify?.[op.criterionId]) {
          session.answer({kind: 'classify', requestId: op.requestId, classId: answers.classify[op.criterionId]!});
        } else if (op.kind === 'scenario' && answers.scenario) {
          session.answer({kind: 'scenario', requestId: op.requestId, scenarioId: op.scenarioId, stepId: answers.scenario.stepId, ...(answers.scenario.scenario === undefined ? {} : {scenario: answers.scenario.scenario})});
        } else {
          throw new Error(jobId + ' asked for a ' + op.kind + ' request on ' + op.criterionId + ', which the operator does not answer.');
        }
      } catch (error) { errors.push(error); }
    });
  });
  const result = await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: jobId,
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], errors, asked};
}

// The value a stage recorded for one of its fields.
const recorded = (ops: readonly Op[], field: string): string | undefined =>
  ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []))
    .find((value) => value.field === field)?.value;

describe('review 1: a finding is worded from what the check computed, never from a truth label', () => {
  test('A07\'s evidence does not change when a run is relabelled', async () => {
    const tenant = freshTenant();
    const week = tenant.checkRuns.find((run) => run.key === 'the week of September 14')!;
    const before = await runOn(tenant, createTenantSource(tenant), 'A07');
    // Relabel the quiet week and leave its measures exactly as they were.
    const relabelled = freshTenant();
    const run = relabelled.checkRuns.find((candidate) => candidate.key === 'the week of September 14')!;
    run.result = 'normal';
    const after = await runOn(relabelled, createTenantSource(relabelled), 'A07');
    assert.equal(week.result, 'variation', 'the test copy relabels one run');
    assert.equal(recorded(before.ops, 'the worked, ignored and retyped records or the retirement decision'), A07_EVIDENCE, 'the evidence is the hand-written truth');
    assert.equal(recorded(after.ops, 'the worked, ignored and retyped records or the retirement decision'), recorded(before.ops, 'the worked, ignored and retyped records or the retirement decision'),
      'the evidence is worded from what the check fired on, so a run\'s truth label cannot move it');
  });

  test('A13\'s evidence does not change when a quiet hour is relabelled', async () => {
    const before = await runOn(baseTenant, createTenantSource(baseTenant), 'A13');
    const relabelled = freshTenant();
    const quiet = relabelled.checkRuns.find((candidate) => candidate.result === 'variation')!;
    quiet.result = 'normal';
    const after = await runOn(relabelled, createTenantSource(relabelled), 'A13');
    assert.equal(recorded(before.ops, 'the delays, failures and resulting records or the limiting step'), EVIDENCE_VALUE, 'the evidence is the hand-written truth');
    assert.equal(recorded(after.ops, 'the delays, failures and resulting records or the limiting step'), recorded(before.ops, 'the delays, failures and resulting records or the limiting step'),
      'the evidence names the hours the check fired on and no hour by its label');
  });
});
describe('review 2: the acceptance checks a staged truth, and says so when it cannot', () => {
  test('checkJob fails when it is handed a staged truth, naming checkStaged', async () => {
    const run = await runOn(baseTenant, createTenantSource(baseTenant), 'N07');
    const failures: Failure[] = [];
    checkJob(ctx, 'N07', {ops: run.ops, asked: []}, failures, {requireDecisionMatch: false});
    assert.ok(failures.some((failure) => /checkStaged/.test(failure.what)),
      'checkJob names checkStaged instead of silently checking nothing: ' + JSON.stringify(failures));
  });
});

describe('review 3 and 4: the check quiets on a record that shows the fix, never on an id', () => {
  test('an id alone never quiets N07\'s check, and a requisition that is not approved leaves it firing', async () => {
    // The row's fix names a record that is not the one the policy states: the check must fire.
    const stray = freshTenant();
    const row = stray.checkRuns.find((candidate) => candidate.key === 'the vacant seat carrying quota' && candidate.at !== null && candidate.at.startsWith('2026-10'))!;
    const account = stray.accounts.find((entry) => entry.name === 'Kelsall Fabrication')!;
    row.values = row.values.map((value) => (value.field === 'fix' ? {field: 'fix', value: account.id} : value));
    const strayRun = await runOn(stray, createTenantSource(stray), 'N07');
    const strayEnd = strayRun.ops.at(-1);
    assert.ok(strayEnd && strayEnd.op === 'job.ended');
    assert.equal(strayEnd.outcome, 'stopped', 'a fix cell naming a record the policy does not state stops the stage rather than quiet the check');
    assert.match(String(strayEnd.reason), /shows the fix is approved/);
    assert.ok(!strayRun.ops.some((op) => op.op === 'check.replayed'), 'the check is never replayed on a record nobody can hold to');

    // The requisition the row names is not approved: the check must fire.
    const open = freshTenant();
    const nextRow = open.checkRuns.find((candidate) => candidate.key === 'the vacant seat carrying quota' && candidate.at !== null && candidate.at.startsWith('2026-10'))!;
    const named = String(nextRow.values.find((value) => value.field === 'fix')!.value);
    const requisition = open.requisitions.find((entry) => entry.id === named)!;
    assert.equal(requisition.status, 'approved', 'the scenario places the approval the row names');
    requisition.status = 'open';
    const openRun = await runOn(open, createTenantSource(open), 'N07');
    const openFired = openRun.ops.filter((op) => op.op === 'check.replayed').at(-1);
    assert.ok(openFired && openFired.op === 'check.replayed');
    assert.equal(openFired.observations.find((observation) => observation.key === 'the vacant seat carrying quota')?.fired, true,
      'an open requisition leaves the check firing');
  });

  test('N10 reads its own requisition when the tenant holds another one', async () => {
    const tenant = freshTenant();
    // A second requisition, placed elsewhere in the tenant and named by nobody's material.
    tenant.requisitions.push({
      id: 'req-review-elsewhere', tenantId: tenant.tenantId, title: 'EMEA enterprise AE', region: 'emea',
      status: 'approved', openedAt: '2026-10-02T09:00:00.000Z', expectedStartAt: '2027-02-01T09:00:00.000Z', seatId: null,
    });
    const run = await runOn(tenant, createTenantSource(tenant), 'N10', {scenario: {stepId: 'fill', scenario: 1}});
    const ended = run.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    assert.equal(ended.outcome, 'done', 'N10 reads the requisition its own seat ledger names: ' + String(ended.reason ?? ''));
  });
});

describe('review 5: a trace that shows both branches stops', () => {
  test('A07 stops when the records show a delivery fault and an irrelevant signal', async () => {
    const tenant = freshTenant();
    const lead = tenant.leads.find((entry) => entry.company === 'Cottesloe Freight')!;
    // A record of the other branch beside the retyped one: reps ignored a signal as no fit.
    tenant.activities.push({
      id: 'act-review-ignored', tenantId: tenant.tenantId, system: 'salesforce', type: 'task',
      whoUserId: tenant.users[0]!.id, whoLabel: 'Mateo\'s team', when: '2026-10-30T09:00:00.000Z',
      detail: 'The rep left the signal alone: nothing about it was worth a call.', aboutId: lead.id, aboutType: 'lead',
    });
    const run = await runOn(tenant, createTenantSource(tenant), 'A07');
    const ended = run.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    assert.equal(ended.outcome, 'stopped', 'no rule names which of two present branches holds');
    const reason = String(ended.reason ?? '');
    assert.match(reason, /retyped/, 'the reason names the delivery-fault step');
    assert.match(reason, /ignored/, 'the reason names the irrelevant step');
    assert.match(reason, /act-\w+/, 'the reason names the records the steps rest on');
  });
});

describe('review 6: the branch names the check it replayed', () => {
  test('the branch names the carried config, whatever the policy calls its check', async () => {
    const configs = JSON.parse(JSON.stringify(stageConfigs)) as typeof stageConfigs;
    const policy = configs.A07!.s2!.monitor!;
    configs.A07!.s2!.monitor = {...policy, checkId: 'a-check-the-run-never-read'} as typeof policy;
    const tenant = freshTenant();
    const run = await runOn(tenant, createTenantSource(tenant), 'A07', {configs});
    const value = recorded(run.ops, 'a feed improvement or retirement');
    assert.ok(value, 'the branch is recorded');
    assert.match(value, /partner-referral-feed/, 'the branch names the check the carried feed holds');
    assert.ok(!value.includes('a-check-the-run-never-read'), 'the branch never names a check the replay did not read');
  });
});
