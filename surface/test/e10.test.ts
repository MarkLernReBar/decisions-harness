// E10 end to end (ADR 0015): an investigation reviews the discarded accounts with the reps' recorded
// reasons, finds the rule that made the waste with the discards that show it, and a change edits that
// one rule. The staged truth is written by hand from the records the scenario placed.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {isDiscardReview, StageConfigs, type CarriedPart} from '../src/contracts/stage-config.ts';
import {placeKey} from '../src/contracts/stream.ts';
import {runDiscardReview} from '../server/engines/investigate.ts';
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
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'E10')!;
const job = library.find((entry) => entry.jobId === 'E10')!;

async function runE10(): Promise<RunResult> {
  const session = new JobSession('job-e10-test', 'cap', {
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
    libraryJob: 'E10',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('E10 · Learn from the accounts reps discard', () => {
  test('the job ends done, every stage equals its truth and the carry equals its items', async () => {
    const result = await runE10();
    const failures: Failure[] = [];
    checkStaged(ctx, 'E10', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), [], 'checkStream is clean');
  });

  test('the cause cites the rule and the discards that show it, and the change edits one rule', async () => {
    const result = await runE10();
    const ranked = result.ops.find((op) => op.op === 'causes.ranked');
    assert.ok(ranked && ranked.op === 'causes.ranked');
    if (ranked?.op !== 'causes.ranked') return;
    const cited = new Set(ranked.causes.flatMap((cause) => cause.receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))));
    assert.ok(cited.size >= 3, 'the cause cites the rule and its discards');
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.equal(gate.preview.writes.length, 1, 'exactly one rule is edited');
    assert.equal(gate.preview.writes[0]!.object, 'routing-rule');
    assert.equal(gate.preview.writes[0]!.field, 'condition');
  });

  test('a carry that holds more than one rule stops the change', () => {
    const policy = stageConfigs.E10!.s2!.change!;
    const rules = tenant.routingRules.filter((rule) => rule.name === 'Latam inbound' || rule.name === 'Latam enterprise');
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'cause', object: 'routing-rule'}, items: rules.map((rule) => ({itemId: rule.id, receipts: [{sourceId: 'tenant', recordId: rule.id}]}))}]]);
    assert.throws(
      () => planChange({policy, stageId: 'E10.s2', material: scenario.material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /edits exactly one rule or message/,
    );
  });

  test('the four reason classes the job names are configured', () => {
    const policy = stageConfigs.E10!.s1!.investigate!;
    assert.ok(isDiscardReview(policy), 'E10.s1 is a discard review');
    if (!isDiscardReview(policy)) return;
    assert.deepEqual([...policy.classes.map((entry) => entry.classId)].sort(), ['poor-fit', 'unusable-copy', 'weak-timing', 'wrong-identity']);
  });

  test('a discard the records cannot read stops the stage, naming it', () => {
    const policy = stageConfigs.E10!.s1!.investigate!;
    assert.ok(isDiscardReview(policy));
    if (!isDiscardReview(policy)) return;
    const material = [{id: 'm', title: 'discards', text: 'Record\nacct-not-held\n'}];
    assert.throws(
      () => runDiscardReview({policy, material, tenant: source, tenantId: tenant.tenantId, rulesFor: () => []}),
      /names no account the tenant holds/,
    );
  });

  test('a discard whose record holds no reason class stops the stage', () => {
    const policy = stageConfigs.E10!.s1!.investigate!;
    assert.ok(isDiscardReview(policy));
    if (!isDiscardReview(policy)) return;
    // The account exists but holds no disqualification reason: the class is the record's own
    // picklist, so the stage stops rather than reading a class out of the prose.
    const account = tenant.accounts.find((entry) => entry.disqualificationReason === undefined && entry.name.length > 3)!;
    const material = [{id: 'm', title: 'discards', text: 'Record\n' + account.id + '\n'}];
    assert.throws(
      () => runDiscardReview({policy, material, tenant: source, tenantId: tenant.tenantId, rulesFor: () => []}),
      /holds no disqualification reason/,
    );
  });

  test('the gate controls exactly the rules the policy set names', async () => {
    const result = await runE10();
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape !== 'staged') return;
    const change = truth.stages.map((stage) => stage.truth).find((entry) => entry !== undefined && entry.shape === 'change');
    assert.ok(change && change.shape === 'change');
    if (!change || change.shape !== 'change') return;
    assert.deepEqual([...(gate.controls ?? []).map(placeKey)].sort(), change.controls.map(placeKey).sort());
  });

  test('a table that names the new condition twice stops the stage', () => {
    const policy = stageConfigs.E10!.s2!.change!;
    const rule = tenant.routingRules.find((entry) => entry.policySet === 'latam-territory' && entry.assigns.kind === 'region-owner')!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'cause', object: 'routing-rule'}, items: [{itemId: rule.id, receipts: [{sourceId: 'tenant', recordId: rule.id}]}]}]]);
    const material = [{id: 'm', title: 'conditions', text: 'New condition,Why\nthe account is in latam and its name resolves to one account,because the names collide\nthe account is in latam,older wording\n'}];
    assert.throws(
      () => planChange({policy, stageId: 'E10.s2', material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /names 2 new-condition row/,
    );
  });
});
