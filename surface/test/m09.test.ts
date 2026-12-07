// M09 end to end (ADR 0015): a screen prepares the row-level request, a change applies the approved
// territory and owner changes, and a second screen compares the published list with the request.
// The staged truth is written by hand from the records the scenario placed.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {isComparisonPolicy, StageConfigs, type CarriedPart} from '../src/contracts/stage-config.ts';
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
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'M09')!;
const job = library.find((entry) => entry.jobId === 'M09')!;

async function runM09(configs = stageConfigs): Promise<RunResult> {
  const session = new JobSession('job-m09-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs,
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
    libraryJob: 'M09',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('M09 · Refresh territory lists', () => {
  test('the job ends done, every stage equals its truth and the carries equal theirs', async () => {
    const result = await runM09();
    const failures: Failure[] = [];
    checkStaged(ctx, 'M09', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), [], 'checkStream is clean');
  });

  test('the change writes the approved rows and holds the contested one', async () => {
    const result = await runM09();
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.equal(gate.preview.writes.length, 4, 'two approved accounts, two fields each');
    assert.ok(gate.preview.writes.every((write) => write.object === 'account'), 'every write is on an account');
    assert.equal((gate.controls ?? []).length, 4, 'the contested and inactive accounts hold both fields each');
    const carried = result.ops.filter((op) => op.op === 'stage.carried');
    assert.deepEqual(carried.map((op) => (op.op === 'stage.carried' ? op.as : '')), ['targets', 'controls', 'published']);
  });

  test('a request naming an owner that is not exactly one user stops the stage', () => {
    const policy = stageConfigs.M09!.s2!.change!;
    // The account the scenario's own change truth writes, never a name lookup.
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape !== 'staged') return;
    const change = truth.stages.map((stage) => stage.truth).find((entry) => entry !== undefined && entry.shape === 'change');
    assert.ok(change && change.shape === 'change');
    if (!change || change.shape !== 'change') return;
    const accountId = change.writes.find((write) => write.object === 'account')!.recordId;
    const account = tenant.accounts.find((entry) => entry.id === accountId)!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['approved']}, items: [{itemId: account.name, receipts: [{sourceId: 'tenant', recordId: account.id}]}]}], ['controls', {as: 'controls', from: 's1', take: {kind: 'rows', dispositions: ['contested']}, items: []}]]);
    const material = scenario.material.map((item) => (item.id === 'territory-request' ? {...item, text: item.text.replaceAll('Rafael Duarte', 'Nobody At All')} : item));
    assert.throws(
      () => planChange({policy, stageId: 'M09.s2', material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /matches 0 users/,
    );
  });

  test('an unexplained discrepancy leaves c1 unmet and is never asked', async () => {
    // The published list is read from the wrong field, so the approved rows differ and no contest
    // explains them. The branch names neither branch, so c1 is unmet; it is never asked.
    const broken = structuredClone(stageConfigs);
    const policy = broken.M09!.s3!.screen!;
    assert.ok(isComparisonPolicy(policy));
    if (!isComparisonPolicy(policy)) return;
    policy.published.region = 'name';
    const result = await runM09(broken);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'failed');
    assert.ok(!result.ops.some((op) => op.op === 'input.requested' && op.criterionId === 'M09.c1'), 'the branch is never asked of the operator');
    const checked = result.ops.find((op) => op.op === 'criterion.checked' && op.criterionId === 'M09.c1');
    assert.ok(checked && checked.op === 'criterion.checked');
    if (checked?.op !== 'criterion.checked') return;
    assert.equal(checked.met, false, 'c1 is unmet');
  });

  test('an inactive account is listed and gets no write', async () => {
    const result = await runM09();
    const rows = result.ops.flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    const inactive = rows.find((row) => row.key === 'Fenwick Haulage');
    assert.ok(inactive, 'the inactive account is listed');
    assert.equal(inactive.disposition, 'inactive');
    const inactiveId = scenario.material.find((item) => item.id === 'territory-request')!.text.split('\n').find((line) => line.startsWith('Fenwick Haulage'))!.split(',')[2]!;
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.ok(!gate.preview.writes.some((write) => write.recordId === inactiveId), 'the inactive account is not written');
  });

  test('a note that names no move contests nothing', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const addition = other.accounts.find((entry) => entry.name === 'Ravensmoor Foods')!;
    const amara = other.users.find((entry) => entry.name === 'Amara Osei')!;
    // A note by the regional owner, naming no move: it is not a contest record, so the row stays
    // approved.
    other.activities.push({id: 'act-note', tenantId: other.tenantId, system: 'salesforce', type: 'note', whoUserId: amara.id, whoLabel: amara.name, when: other.asOf, detail: 'renewal deck updated', aboutId: addition.id, aboutType: 'account'});
    const otherSource = createTenantSource(other);
    const result = await screenRows({policy: stageConfigs.M09!.s1!.screen!, material: scenario.material, tenant: otherSource, tenantId: other.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}});
    const row = result.rows.find((entry) => entry.key === 'Ravensmoor Foods')!;
    assert.equal(row.disposition, 'approved');
  });

  test('s3 carries the readback take, and its items equal s2\'s readback reads', async () => {
    const result = await runM09();
    const carried = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'published');
    assert.ok(carried && carried.op === 'stage.carried');
    if (carried?.op !== 'stage.carried') return;
    assert.equal(carried.take.kind, 'readback');
    const back = result.ops.filter((op) => op.op === 'readback.checked').at(-1);
    assert.ok(back && back.op === 'readback.checked');
    if (back?.op !== 'readback.checked') return;
    const read = (back.read ?? []).map((value) => value.object + ':' + value.recordId + ':' + value.field).sort();
    assert.deepEqual(carried.items.map((item) => item.itemId).sort(), read);
  });

  test('a contest by a non-regional owner contests nothing', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const contested = other.accounts.find((entry) => entry.name === 'Rookwood Supplies')!;
    const elena = other.users.find((entry) => entry.name === 'Elena Novak')!;
    // The account's contest is made by an EMEA owner, not its regional owner.
    other.contests.find((entry) => entry.accountId === contested.id)!.ownerUserId = elena.id;
    const otherSource = createTenantSource(other);
    const result = await screenRows({policy: stageConfigs.M09!.s1!.screen!, material: scenario.material, tenant: otherSource, tenantId: other.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}});
    const row = result.rows.find((entry) => entry.key === 'Rookwood Supplies')!;
    assert.equal(row.disposition, 'approved');
  });
});
