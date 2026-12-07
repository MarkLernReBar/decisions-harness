// A03 end to end (ADR 0015): a screen splits the run's records into missing, duplicate and correct;
// a change repairs the missing value and closes the later duplicate task; a stage that runs no
// engine records what was repaired and how. The staged truth is written by hand from the records.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs, type CarriedPart} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {planChange} from '../server/engines/change.ts';
import {screenRows} from '../server/engines/screen.ts';
import {createSandbox} from '../server/sandbox.ts';
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'A03')!;
const job = library.find((entry) => entry.jobId === 'A03')!;

async function runA03(): Promise<RunResult> {
  const session = new JobSession('job-a03-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'gate.requested') setImmediate(() => session.answer({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest}));
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'A03',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('A03 · Repair partial writes and duplicate tasks', () => {
  test('the job ends done, every stage equals its truth and every carry equals its items', async () => {
    const result = await runA03();
    const failures: Failure[] = [];
    checkStaged(ctx, 'A03', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), [], 'checkStream is clean');
  });

  test('the repair writes the missing value and closes the later task, never deletes one', async () => {
    const result = await runA03();
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    const accountWrite = gate.preview.writes.find((write) => write.object === 'account');
    const taskWrite = gate.preview.writes.find((write) => write.object === 'work-item');
    assert.equal(accountWrite?.field, 'ownerUserId');
    assert.equal(taskWrite?.field, 'state');
    assert.equal(taskWrite?.after, 'skipped');
    assert.ok((gate.controls ?? []).some((control) => control.object === 'account'), 'the correct row is held as a control');
  });

  test('a carried target the change does not repair stops the stage', () => {
    const policy = stageConfigs.A03!.s2!.change!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['missing-write', 'duplicate-task']}, items: [{itemId: 'a03-x', value: 'correct', receipts: [{sourceId: 'tenant', recordId: tenant.accounts[0]!.id}]}]}], ['controls', {as: 'controls', from: 's1', take: {kind: 'rows', dispositions: ['correct']}, items: []}]]);
    assert.throws(
      () => planChange({policy, stageId: 'A03.s2', material: scenario.material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /which the change does not repair/,
    );
  });

  test('a record with two writes that did not land stops the stage', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const account = other.accounts.find((entry) => entry.name === 'Northgate Provisions')!;
    const first = other.transformations.find((entry) => entry.externalId === account.id)!;
    other.transformations.push({...first, id: 'xform-second'});
    const otherSource = createTenantSource(other);
    const policy = stageConfigs.A03!.s1!.screen!;
    await assert.rejects(
      () => screenRows({policy, material: scenario.material, tenant: otherSource, tenantId: other.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}}),
      /has 2 writes the run meant to make and did not land/,
    );
  });

  test('a duplicate row whose later task links to a different account stops the stage', () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const halden = other.accounts.find((entry) => entry.name === 'Halden Mills')!;
    // The correct row's own record, from the scenario's truth, never a name lookup.
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape !== 'staged') return;
    const change = truth.stages.map((stage) => stage.truth).find((entry) => entry !== undefined && entry.shape === 'change');
    assert.ok(change && change.shape === 'change');
    if (!change || change.shape !== 'change') return;
    const wexley = other.accounts.find((entry) => entry.id === change.controls[0]!.recordId)!;
    const tasks = other.workItems.filter((entry) => entry.recordId === halden.id).sort((a, b) => a.failedAt.localeCompare(b.failedAt) || a.id.localeCompare(b.id));
    // The later task now links to a different account, so the member has only one related task and
    // the duplicate pair the row decided is not there.
    tasks.at(-1)!.recordId = wexley.id;
    const otherSource = createTenantSource(other);
    const policy = stageConfigs.A03!.s2!.change!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['missing-write', 'duplicate-task']}, items: [{itemId: halden.name, value: 'duplicate-task', receipts: [{sourceId: 'tenant', recordId: halden.id}]}]}], ['controls', {as: 'controls', from: 's1', take: {kind: 'rows', dispositions: ['correct']}, items: []}]]);
    assert.throws(
      () => planChange({policy, stageId: 'A03.s2', material: scenario.material, request: scenario.request, tenant: otherSource, tenantId: other.tenantId, sandbox: createSandbox(otherSource, other.tenantId), carried}),
      /has 1 related task\(s\)/,
    );
  });

  test('a record with three tasks stops the split', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const halden = other.accounts.find((entry) => entry.name === 'Halden Mills')!;
    const first = other.workItems.find((entry) => entry.recordId === halden.id)!;
    other.workItems.push({...first, id: 'witem-third', name: 'Assign owner — Halden Mills (third)'});
    const otherSource = createTenantSource(other);
    await assert.rejects(
      () => screenRows({policy: stageConfigs.A03!.s1!.screen!, material: scenario.material, tenant: otherSource, tenantId: other.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}}),
      /has 3 tasks; the duplicate pair is exactly two/,
    );
  });
});
