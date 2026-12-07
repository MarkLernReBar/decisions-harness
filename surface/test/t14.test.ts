// T14 end to end (ADR 0015): an investigation traces one defect to its producer, and a change
// restores the field the bad producer wrote on exactly the record the cause cites. The staged
// truth is written by hand from the records the scenario placed; the carry's items are the records
// the top cause cites that belong to the object the take names.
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
import {createSandbox} from '../server/sandbox.ts';
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'T14')!;
const job = library.find((entry) => entry.jobId === 'T14')!;

const westbrook = tenant.accounts.find((account) => account.name === 'Westbrook Milling')!;
const badWrite = tenant.fieldHistory.find((entry) => entry.recordId === westbrook.id && entry.field === 'region' && entry.changedBy.kind === 'integration')!;

// Run T14 in process with a stub decision model, playing the operator: approve the gate. The
// fields are filled by code from the records, so the operator answers nothing else.
async function runT14(built = tenant): Promise<RunResult> {
  const session = new JobSession('job-t14-test', 'cap', {
    tenant: built === tenant ? source : createTenantSource(built), tenantId: built.tenantId, library, configs: stageConfigs,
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
    libraryJob: 'T14',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('T14 · Repair one deteriorating source', () => {
  test('the job ends done, every stage equals its truth and the carry equals its items', async () => {
    const result = await runT14();
    const failures: Failure[] = [];
    checkStaged(ctx, 'T14', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), [], 'checkStream is clean, carry-matches-source included');
  });

  test('the cause cites the record the defect shows on, and the change restores only its field', async () => {
    const result = await runT14();
    const ranked = result.ops.find((op) => op.op === 'causes.ranked');
    assert.ok(ranked && ranked.op === 'causes.ranked');
    if (ranked?.op !== 'causes.ranked') return;
    const cited = new Set(ranked.causes.flatMap((cause) => cause.receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))));
    assert.ok(cited.has(westbrook.id), 'the cause cites the account the defect shows on');
    assert.ok(cited.has(badWrite.id), 'the cause cites the bad write');
    const carried = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'targets');
    assert.ok(carried && carried.op === 'stage.carried');
    if (carried?.op !== 'stage.carried') return;
    assert.deepEqual(carried.items.map((item) => item.itemId), [westbrook.id]);
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.equal(gate.preview.writes.length, 1);
    const write = gate.preview.writes[0]!;
    assert.deepEqual({object: write.object, field: write.field, before: write.before, after: write.after}, {object: 'account', field: 'region', before: 'emea', after: 'north-america'});
    assert.ok((gate.controls ?? []).some((control) => control.recordId === westbrook.id && control.field === 'ownerUserId'), 'the account owner is held as a control');
  });

  test('a carried target that cites no record of its object stops the stage', () => {
    // The item cites the field history only, not the account: the change works on exactly one
    // record of the object, so it must stop rather than guess.
    const policy = stageConfigs.T14!.s2!.change!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'cause', object: 'account'}, items: [{itemId: 'no-account', receipts: [{sourceId: 'tenant', recordId: badWrite.id}]}]}]]);
    assert.throws(
      () => planChange({policy, stageId: 'T14.s2', material: scenario.material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /cites 0 account records among its receipts/,
    );
  });

  test('two integration writes of the field stop the stage: it restores exactly one', () => {
    // A second integration write of account.region leaves no single value to restore, so the stage
    // stops rather than picking the first or the last.
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const account = other.accounts.find((entry) => entry.name === 'Westbrook Milling')!;
    const first = other.fieldHistory.find((entry) => entry.recordId === account.id && entry.field === 'region')!;
    other.fieldHistory.push({...first, id: 'fh-t14-second', newValue: 'latam', at: new Date(Date.parse(first.at) + 86_400_000).toISOString()});
    const otherSource = createTenantSource(other);
    const policy = stageConfigs.T14!.s2!.change!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'cause', object: 'account'}, items: [{itemId: account.name, receipts: [{sourceId: 'tenant', recordId: account.id}]}]}]]);
    assert.throws(
      () => planChange({policy, stageId: 'T14.s2', material: scenario.material, request: scenario.request, tenant: otherSource, tenantId: other.tenantId, sandbox: createSandbox(otherSource, other.tenantId), carried}),
      /restores exactly one/,
    );
  });

  test('the exception list is the warehouse change, not the CRM change the run corrects', async () => {
    const result = await runT14();
    const values = result.ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const exception = values.find((value) => value.field === 'exception');
    assert.ok(exception, 'the exception is recorded');
    assert.ok(exception.value.includes('dbt_customer_segment_v3'), 'the shared warehouse step is the exception');
    assert.ok(!exception.value.includes('account.region'), 'the CRM change the run corrects is not the exception');
    const owner = values.find((value) => value.field === 'owner');
    assert.ok(owner?.value.includes('Dara Okafor'), 'the data engineer owns the shared change');
  });
});
