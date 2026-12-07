// A02 end to end (ADR 0015): a screen triages field, view and report requests against the existing
// fields, their writers and their consumers; a change writes the field-metadata change each request
// settled on. The staged truth is written by hand from the records the scenario placed.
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
import {mergeWrites, planChange} from '../server/engines/change.ts';
import {screenRows} from '../server/engines/screen.ts';
import {createSandbox} from '../server/sandbox.ts';
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'A02')!;
const job = library.find((entry) => entry.jobId === 'A02')!;

async function runA02(built = tenant, material = scenario.material): Promise<RunResult> {
  const session = new JobSession('job-a02-test', 'cap', {
    tenant: built === tenant ? source : createTenantSource(built), tenantId: built.tenantId, library, configs: stageConfigs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'gate.requested') setImmediate(() => session.answer({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest}));
    if (op.op === 'input.requested' && op.kind === 'attest') setImmediate(() => session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'The requester has the alternative.'}));
  });
  await runJob(session, {
    request: scenario.request,
    material: material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'A02',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('A02 · Triage requests for fields, views and reports', () => {
  test('the job ends done, every stage equals its truth and the carries equal theirs', async () => {
    const result = await runA02();
    const failures: Failure[] = [];
    checkStaged(ctx, 'A02', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), [], 'checkStream is clean');
  });

  test('the change writes only the requests that need one, and holds the alternative', async () => {
    const result = await runA02();
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.ok(gate.preview.writes.every((write) => (write.object === 'field-metadata' && write.field === 'readOnly') || (write.object === 'field-writer' && write.field === 'ownerUserId')), 'the writes are the field-metadata changes and the writer repair');
    assert.equal(gate.preview.writes.length, 3);
    assert.equal((gate.controls ?? []).length, 1, 'the alternative is held as a control');
  });

  test('a carried request the change writes nothing for stops the stage', () => {
    const policy = stageConfigs.A02!.s2!.change!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'rows', dispositions: ['small-change', 'source-repair', 'duplicate-retire']}, items: [{itemId: 'a02-x', value: 'workable-alternative', receipts: [{sourceId: 'tenant', recordId: tenant.fieldMetadata[0]!.id}]}]}], ['controls', {as: 'controls', from: 's1', take: {kind: 'rows', dispositions: ['workable-alternative']}, items: []}]]);
    assert.throws(
      () => planChange({policy, stageId: 'A02.s2', material: scenario.material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /which the change writes nothing for/,
    );
  });

  test('the screen cites the consumers and the decision they serve', async () => {
    const result = await runA02();
    const consumerIds = new Set(tenant.fieldConsumers.map((entry) => entry.id));
    const rows = result.ops.flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    const small = rows.find((row) => row.disposition === 'small-change');
    assert.ok(small, 'a small-change row exists');
    assert.ok((small.receipts ?? []).some((receipt) => receipt.recordId !== undefined && consumerIds.has(receipt.recordId)), 'the row cites the consumer that serves its decision');
    const retired = rows.find((row) => row.disposition === 'duplicate-retire');
    assert.ok(retired, 'the superseded field is retired');
  });

  test('a target already at its disposition value stops the stage', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    // The field the small change would make writable is already writable, so the write would
    // change nothing.
    other.fieldMetadata.find((entry) => entry.object === 'account' && entry.field === 'renewalLikelihood')!.readOnly = false;
    const result = await runA02(other);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'stopped');
    assert.match(String(ended.reason), /would leave it at false; a write changes its value/);
  });

  test('a decision no consumer serves is can\'t check', async () => {
    const material = scenario.material.map((item) => (item.id === 'requests' ? {...item, text: item.text.replace('Prioritize renewals', 'Comply with a regulator')} : item));
    const result = await screenRows({policy: stageConfigs.A02!.s1!.screen!, material, tenant: source, tenantId: tenant.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}});
    const row = result.rows.find((entry) => entry.key.includes('renewal likelihood'))!;
    assert.equal(row.disposition, "can't check");
    assert.match(row.reason, /no field's consumer serves Comply with a regulator; a field with a new meaning is the business owner's decision/);
  });

  test('a field whose own consumer serves the decision is a small change', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    other.fieldConsumers.push({id: 'fc-test', tenantId: other.tenantId, kind: 'report', name: 'Lifecycle report', object: 'account', field: 'lifecycleStage', ownerLabel: 'RevOps', decision: 'Segment accounts'});
    const otherSource = createTenantSource(other);
    const result = await screenRows({policy: stageConfigs.A02!.s1!.screen!, material: scenario.material, tenant: otherSource, tenantId: other.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}});
    const row = result.rows.find((entry) => entry.key.includes('lifecycle stage'))!;
    assert.equal(row.disposition, 'small-change');
  });

  test('a departed writer whose manager is inactive is can\'t check', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    other.users.find((entry) => entry.name === 'Amara Osei')!.active = false;
    const otherSource = createTenantSource(other);
    const result = await screenRows({policy: stageConfigs.A02!.s1!.screen!, material: scenario.material, tenant: otherSource, tenantId: other.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}});
    const row = result.rows.find((entry) => entry.key.includes('territory code'))!;
    assert.equal(row.disposition, "can't check");
    assert.match(row.reason, /is not active/);
  });

  test('the merge stops on two different values for one place', () => {
    const place = {object: 'field-metadata', recordId: 'fmd-1', field: 'readOnly'};
    assert.deepEqual(mergeWrites([{...place, before: true, after: false}, {...place, before: true, after: false}]), [{...place, before: true, after: false}]);
    assert.throws(
      () => mergeWrites([{...place, before: true, after: false}, {...place, before: false, after: true}]),
      /twice with different values/,
    );
  });

  test('a second request row for the same field ends done with one write', async () => {
    // A team asking twice for the same field is ordinary material: the two rows decide the same
    // disposition, so the preview names the field once and both rows cite it.
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape !== 'staged') return;
    const change = truth.stages.map((stage) => stage.truth).find((entry) => entry !== undefined && entry.shape === 'change');
    assert.ok(change && change.shape === 'change');
    if (!change || change.shape !== 'change') return;
    const smallId = change.writes.find((write) => write.object === 'field-metadata' && write.field === 'readOnly' && write.after === false)!.recordId;
    const material = scenario.material.map((item) => (item.id === 'requests' ? {...item, text: item.text + 'Add renewal likelihood again,example,' + smallId + ',Prioritize renewals\n'} : item));
    const result = await runA02(tenant, material);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.equal(gate.preview.writes.filter((write) => write.recordId === smallId).length, 1, 'one write on the field');
    // The summary counts the writes after the merge, so the operator reads the same number twice.
    assert.ok(gate.action.summary.includes('Apply ' + gate.preview.writes.length + ' field-metadata change'), 'the summary counts the merged writes: ' + gate.action.summary);
    const targets = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'targets');
    assert.ok(targets && targets.op === 'stage.carried');
    if (targets?.op !== 'stage.carried') return;
    const citing = targets.items.filter((item) => item.receipts.some((receipt) => receipt.recordId === smallId));
    assert.ok(citing.length >= 2, 'both rows cite the field');
  });

  test('several fields serving the decision are a workable alternative, all cited', async () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    // A second field whose consumer serves the decision the request names.
    other.fieldMetadata.push({id: 'fmd-segment', tenantId: other.tenantId, object: 'account', field: 'segment', readOnly: false, intendedField: null});
    other.fieldConsumers.push({id: 'fc-segment', tenantId: other.tenantId, kind: 'report', name: 'Segment report', object: 'account', field: 'segment', ownerLabel: 'RevOps', decision: 'Segment accounts'});
    const otherSource = createTenantSource(other);
    const result = await screenRows({policy: stageConfigs.A02!.s1!.screen!, material: scenario.material, tenant: otherSource, tenantId: other.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}});
    const row = result.rows.find((entry) => entry.key.includes('lifecycle stage'))!;
    assert.equal(row.disposition, 'workable-alternative');
    assert.match(row.reason, /accountTier and segment already serve Segment accounts; the requester can use either/);
    const cited = new Set((row.receipts ?? []).map((receipt) => receipt.recordId));
    assert.ok(cited.has('fmd-segment') && cited.has('fc-segment'), 'the row cites the second field and its consumer');
  });
});
