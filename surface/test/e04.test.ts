// E04 end to end (ADR 0015, wave 2 W3): an investigation finds the matching rule that made the
// error, and the screen projects that rule onto the rest of the list. The screen carries the one
// rule the investigation's top cause cites as a parameter part (exactly one), and reads each
// row's own match evidence. The staged truth is written by hand from the records the scenario
// placed.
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
import {carriedRoutingRule, ruleMatchHolds, screenRows} from '../server/engines/screen.ts';
import type {CarriedPart} from '../src/contracts/stage-config.ts';
import type {TenantSource} from '../server/tenant/source.ts';
import type {CandidateScreenInput} from '../server/engines/screen.ts';
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'E04')!;
const job = library.find((entry) => entry.jobId === 'E04')!;

async function runE04(configs = stageConfigs): Promise<RunResult> {
  const session = new JobSession('job-e04-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'input.requested' && op.kind === 'fields') {
      setImmediate(() => session.answer({
        kind: 'fields', requestId: op.requestId,
        values: (op.fields ?? []).map((field) => ({field, value: 'Recorded by the operator. ' + field})),
      }));
    }
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'E04',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('E04 · Audit high-confidence matches', () => {
  test('the job ends done, every stage equals its truth and the carry equals the rule', async () => {
    const result = await runE04();
    const failures: Failure[] = [];
    checkStaged(ctx, 'E04', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    const rules = [...new Set(checkStream(result.ops, {library, stageConfigs}).map((violation) => violation.rule))];
    assert.deepEqual(rules, [], 'checkStream is clean');
    const carried = result.ops.find((op) => op.op === 'stage.carried');
    assert.ok(carried && carried.op === 'stage.carried' && carried.as === 'rule', 'the rule was carried');
  });

  test('the screen holds back exactly the rows the carried rule matched', async () => {
    const result = await runE04();
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    const dispositions = new Map(rows.map((row) => [row.key, row.disposition]));
    assert.equal(dispositions.get('Ashcombe Mills'), 'hold');
    assert.equal(dispositions.get('Ashcombe Milling'), 'hold');
    assert.equal(dispositions.get('Ashcombe Provisions'), 'send');
    assert.equal(dispositions.get('Delmar Grain'), 'send');
  });

  test('the carried rule fires only where its own match values hold, and the evidence is read', async () => {
    const match = [{field: 'createdSource', value: 'partner'}, {field: 'region', value: 'north-america'}];
    assert.equal(ruleMatchHolds({createdSource: 'partner', region: 'north-america'} as never, match), true);
    assert.equal(ruleMatchHolds({createdSource: 'partner', region: 'emea'} as never, match), false, 'a row outside the region is not affected');
    assert.equal(ruleMatchHolds({createdSource: 'import', region: 'north-america'} as never, match), false, 'a row from another source is not affected');
    assert.equal(ruleMatchHolds({} as never, undefined), false, 'a rule with no match values matches nothing');
  });

  test('the carried rule\'s name must identify exactly one routing-rule record', async () => {
    // A stub tenant with two routing rules of the same name: the stage must not read either.
    const rules = [
      {id: 'rule-a', tenantId: 't', name: 'Duplicate rule', condition: 'x', fieldsRead: ['region'], assigns: {kind: 'region-owner', value: 'u'}, ownerUserId: 'u', active: true},
      {id: 'rule-b', tenantId: 't', name: 'Duplicate rule', condition: 'x', fieldsRead: ['region'], assigns: {kind: 'region-owner', value: 'u'}, ownerUserId: 'u', active: true},
    ];
    const stub = {routingRules: () => rules} as unknown as TenantSource;
    const part: CarriedPart = {as: 'rule', from: 's1', take: {kind: 'cause', object: 'routing-rule'}, items: [{itemId: 'rule-a', receipts: []}]};
    const input = {
      policy: {...stageConfigs.E04!.s2!.screen!, carried: {parameter: {part: 'rule', count: 1 as const, object: 'routing-rule'}}},
      material: [], tenant: stub, tenantId: 't',
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      carried: new Map([[part.as, part]]),
    } as unknown as CandidateScreenInput;
    assert.throws(() => carriedRoutingRule(input), /matches 2 routing-rule records/);
  });

  test('other rows excludes the row the investigation audited', async () => {
    const result = await runE04();
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const c2 = recorded.find((value) => value.field === 'other rows the same error could affect');
    assert.ok(c2, 'c2 is recorded');
    assert.match(String(c2.value), /^1 other row/);
    assert.ok(!String(c2.value).includes('Ashcombe Mills,'), 'the audited row is not also an other row');
  });

  test('two changes made by the carried rule on one account stop the screen', async () => {
    const rule = tenant.routingRules.find((entry) => entry.name === 'Match by source and region');
    assert.ok(rule, 'the carried rule is in the tenant');
    const account = tenant.accounts.find((entry) => entry.normalizedName === 'ashcombe mills');
    assert.ok(account);
    const histories = [
      {id: 'h-e04-1', tenantId: tenant.tenantId, object: 'account', recordId: account.id, field: 'ownerId', oldValue: null, newValue: 'user-x', at: '2026-10-12T09:00:00.000Z', changedBy: {kind: 'rule', name: rule.name}},
      {id: 'h-e04-2', tenantId: tenant.tenantId, object: 'account', recordId: account.id, field: 'ownerId', oldValue: null, newValue: 'user-y', at: '2026-10-11T09:00:00.000Z', changedBy: {kind: 'rule', name: rule.name}},
    ];
    const stub = {
      asOf: () => '2026-11-02T09:00:00.000Z',
      routingRules: () => [rule], accountsByDomain: () => [account], accounts: () => [account], accountsByNormalizedName: () => [account],
      fieldHistoryOf: () => histories,
    } as unknown as TenantSource;
    const carry = stageConfigs.E04!.s2!.carry![0]!;
    const part: CarriedPart = {as: carry.as, from: carry.from, take: carry.take, items: [{itemId: rule.id, receipts: []}]};
    await assert.rejects(
      () => screenRows({
        policy: stageConfigs.E04!.s2!.screen!,
        material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
        tenant: stub, tenantId: tenant.tenantId,
        model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
        carried: new Map([[carry.as, part]]),
      }),
      /cannot say which one matched it/,
    );
  });

  test('no account this batch places shares a name or domain with another scenario\'s account', () => {
    const names = ['Ashcombe Mills', 'Ashcombe Milling', 'Ashcombe Provisions', 'Delmar Grain', 'Corliss Foods', 'Corliss Foods — Findlay', 'Corliss Foods — Marion', 'Corliss Foods — Sidney', 'Corliss Foodservice', 'Corliss Provisions', 'Corliss Foods — Dayton', 'Delmar Feed', 'Meridian Freight', 'Quarry Line Logistics', 'Corvus Foods'];
    for (const name of names) {
      assert.equal(tenant.accounts.filter((account) => account.name === name).length, 1, name + ' is placed once');
    }
    for (const name of names) {
      const account = tenant.accounts.find((entry) => entry.name === name)!;
      if (!account.domain) continue;
      assert.equal(tenant.accounts.filter((entry) => entry.domain?.toLowerCase() === account.domain!.toLowerCase()).length, 1, account.domain + ' is one record');
    }
  });

  test('a parameter part with two rules stops the stage rather than picking one', async () => {
    // The runtime never carries two items for a take that selects one; the engine's own guard is
    // exercised by handing it a part of two.
    const carry = stageConfigs.E04!.s2!.carry![0]!;
    const policy = stageConfigs.E04!.s2!.screen!;
    const part: CarriedPart = {as: carry.as, from: carry.from, take: carry.take, items: [{itemId: 'rule-a', receipts: []}, {itemId: 'rule-b', receipts: []}]};
    const carried = new Map([[carry.as, part]]);
    await assert.rejects(
      () => screenRows({
        policy,
        material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
        tenant: createTenantSource(tenant), tenantId: tenant.tenantId,
        model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
        carried,
      }),
      /the policy says 1/,
    );
  });
});
