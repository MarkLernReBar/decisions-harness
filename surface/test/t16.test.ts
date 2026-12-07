// T16 end to end (ADR 0015): an investigation traces where a promise was lost, a change trials the
// rule over the carried misses and the clean deals the material names, and a stage that runs no
// engine records whether CS learned of each promise in time. The staged truth is written by hand.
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
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'T16')!;
const job = library.find((entry) => entry.jobId === 'T16')!;

async function runT16(): Promise<RunResult> {
  const session = new JobSession('job-t16-test', 'cap', {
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
    libraryJob: 'T16',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('T16 · Carry a sales promise into implementation', () => {
  test('the job ends done, every stage equals its truth and the carry equals its items', async () => {
    const result = await runT16();
    const failures: Failure[] = [];
    checkStaged(ctx, 'T16', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), [], 'checkStream is clean');
  });

  test('the trial catches the miss, lets the clean deals through, and writes the rule', async () => {
    const result = await runT16();
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.equal(gate.preview.writes.length, 1, 'the rule condition is the one write');
    assert.ok(gate.preview.writes.every((write) => write.object === 'routing-rule'), 'the rule is the write');
    // The written condition is the material's own check, not a value the record already held.
    assert.equal(gate.preview.writes[0]!.after, 'the account is a customer');
    const table = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    assert.ok(table.some((row) => row.cells.includes('caught')), 'the miss is caught');
    assert.ok(table.some((row) => row.cells.includes('let through')), 'the clean deals are let through');
  });

  test('a material whose check is the opposite one makes the trial fail', () => {
    // The trial evaluates the typed condition the material states, so the opposite check does not
    // catch the miss the change would write it for.
    const policy = stageConfigs.T16!.s2!.change!;
    const missed = tenant.opportunities.find((entry) => entry.name.startsWith('Northwind Trading'))!;
    const carried = new Map<string, CarriedPart>([['misses', {as: 'misses', from: 's1', take: {kind: 'cause', object: 'opportunity'}, items: [{itemId: missed.id, receipts: [{sourceId: 'tenant', recordId: missed.id}]}]}]]);
    const material = scenario.material.map((item) => (item.id === 'promise-check' ? {...item, text: item.text.replace('status,customer', 'status,prospect')} : item));
    assert.throws(
      () => planChange({policy, stageId: 'T16.s2', material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /the trial and the rule must agree/,
    );
  });

  test('a rule whose stored match differs from the trialled condition stops the stage', () => {
    // The reviewer's case: the rule holds `region: latam`, so the trial would install a rule it
    // never tested.
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    other.routingRules.find((entry) => entry.name === 'Kickoff promise check')!.match = [{field: 'region', value: 'latam'}];
    const otherSource = createTenantSource(other);
    const policy = stageConfigs.T16!.s2!.change!;
    const missed = other.opportunities.find((entry) => entry.name.startsWith('Northwind Trading'))!;
    const carried = new Map<string, CarriedPart>([['misses', {as: 'misses', from: 's1', take: {kind: 'cause', object: 'opportunity'}, items: [{itemId: missed.id, receipts: [{sourceId: 'tenant', recordId: missed.id}]}]}]]);
    assert.throws(
      () => planChange({policy, stageId: 'T16.s2', material: scenario.material, request: scenario.request, tenant: otherSource, tenantId: other.tenantId, sandbox: createSandbox(otherSource, other.tenantId), carried}),
      /the trial and the rule must agree/,
    );
  });

  test('the promise event cites the missed deal, so the timeline hand-off carries it', async () => {
    const result = await runT16();
    const events = result.ops.filter((op) => op.op === 'event.placed').flatMap((op) => (op.op === 'event.placed' ? [op.event] : []));
    const promise = events.find((event) => event.text.includes('plant maintenance benchmark'));
    assert.ok(promise, 'the promise event is on the timeline');
    assert.ok((promise.receipts ?? []).some((receipt) => receipt.recordId !== undefined && tenant.opportunities.some((deal) => deal.id === receipt.recordId)), 'the promise event cites the deal');
  });

  test('a carried miss the trialled condition does not catch stops the stage', () => {
    // The material's condition equals the stored match, so the agreement guard passes and the trial
    // itself decides: the miss's account is a prospect.
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    other.accounts.find((entry) => entry.name === 'Northwind Trading')!.status = 'prospect';
    const otherSource = createTenantSource(other);
    const policy = stageConfigs.T16!.s2!.change!;
    const missed = other.opportunities.find((entry) => entry.name.startsWith('Northwind Trading'))!;
    const carried = new Map<string, CarriedPart>([['misses', {as: 'misses', from: 's1', take: {kind: 'cause', object: 'opportunity'}, items: [{itemId: missed.id, receipts: [{sourceId: 'tenant', recordId: missed.id}]}]}]]);
    assert.throws(
      () => planChange({policy, stageId: 'T16.s2', material: scenario.material, request: scenario.request, tenant: otherSource, tenantId: other.tenantId, sandbox: createSandbox(otherSource, other.tenantId), carried}),
      /does not catch the carried miss/,
    );
  });

  test('a clean deal the trialled condition catches stops the stage', () => {
    const other = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const cleanId = scenario.material.find((item) => item.id === 'promise-check')!.text.trim().split('\n')[1]!.split(',')[5]!;
    other.accounts.find((entry) => entry.id === cleanId)!.status = 'customer';
    const otherSource = createTenantSource(other);
    const policy = stageConfigs.T16!.s2!.change!;
    const missed = other.opportunities.find((entry) => entry.name.startsWith('Northwind Trading'))!;
    const carried = new Map<string, CarriedPart>([['misses', {as: 'misses', from: 's1', take: {kind: 'cause', object: 'opportunity'}, items: [{itemId: missed.id, receipts: [{sourceId: 'tenant', recordId: missed.id}]}]}]]);
    assert.throws(
      () => planChange({policy, stageId: 'T16.s2', material: scenario.material, request: scenario.request, tenant: otherSource, tenantId: other.tenantId, sandbox: createSandbox(otherSource, other.tenantId), carried}),
      /catches the clean deal/,
    );
  });
});
