// M02 end to end (ADR 0015, wave 2 W3): the screen checks the rules of engagement on the account
// and the accounts they relate to, and the define stage classifies the carried rows as a
// documented handoff or an open case. The cases are exactly the records the carried rows cite.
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
import type {TenantSource} from '../server/tenant/source.ts';
import {checkPhase4Truth, checkStaged, stageOps, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'M02')!;
const job = library.find((entry) => entry.jobId === 'M02')!;

async function runM02(): Promise<RunResult> {
  const session = new JobSession('job-m02-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'input.requested' && op.kind === 'attest') setImmediate(() => session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the thread.'}));
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'M02',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('M02 · Answer an ownership question in the moment', () => {
  test('the job ends done, every stage equals its truth and the cases equal their classes', async () => {
    const result = await runM02();
    const failures: Failure[] = [];
    checkStaged(ctx, 'M02', result, failures, {requireDecisionMatch: false});
    // checkStaged runs the define stage's own truth through the Phase 4 checks explicitly.
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape === 'staged') {
      for (const stage of truth.stages) if (stage.truth && (stage.truth.shape === 'define' || stage.truth.shape === 'monitor' || stage.truth.shape === 'communicate')) {
        checkPhase4Truth('M02', stage.truth, stageOps(result.ops, 'M02.' + stage.stageId), (what) => failures.push({job: 'M02', what}));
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
    assert.ok(result.ops.some((op) => op.op === 'handoff.prepared'), 'the next person or exception owner is prepared for the rep');
  });

  test('the ownership question separates a documented handoff from an open case', async () => {
    const result = await runM02();
    const cases = result.ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
    const byId = new Map(cases.map((entry) => [entry.caseId, entry.classId]));
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'staged');
    if (truth.shape !== 'staged') return;
    const wanted = truth.stages.find((stage) => stage.stageId === 's2')!.truth as {shape: 'define'; cases: {caseId: string; classId: string}[]};
    for (const entry of wanted.cases) assert.equal(byId.get(entry.caseId), entry.classId, entry.caseId);
  });

  test('the hand-off names a person for every case, read from the records', async () => {
    const result = await runM02();
    const cases = result.ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
    assert.equal(cases.length, 3);
    for (const entry of cases) {
      const person = entry.facts.nextPerson;
      assert.ok(typeof person === 'string' && person.trim(), entry.caseId + ' names no person in the hand-off');
      assert.ok(tenant.users.some((user) => user.name === person), person + ' is not a user record the hand-off read');
    }
    // The documented hand-offs name each account's owner; the open case names the exception owner
    // the routing rule assigns (the regional manager).
    const open = cases.find((entry) => entry.classId === 'open-case');
    assert.equal(open?.facts.nextPerson, 'Amara Osei');
    const documented = cases.filter((entry) => entry.classId === 'documented-handoff').map((entry) => entry.facts.nextPerson).sort();
    assert.deepEqual(documented, ['Marcus Whitfield', 'Owen Brennan']);
  });

  test('the exception owner is the rule\'s assignment, not the rule\'s own owner', async () => {
    const {exceptionOwnerFor} = await import('../server/engines/define.ts');
    const account = {id: 'acct-m02', region: 'north-america'};
    const rule = {id: 'rule-m02', tenantId: 't', name: 'New North America accounts', condition: 'x', fieldsRead: ['region'], assigns: {kind: 'region-owner', value: 'user-manager'}, ownerUserId: 'user-admin', active: true};
    const users = [
      {id: 'user-manager', tenantId: 't', name: 'Maya Manager', email: 'maya@example.com', role: 'manager', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null},
      {id: 'user-admin', tenantId: 't', name: 'Ada Admin', email: 'ada@example.com', role: 'ops', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null},
    ];
    const stub = {routingRules: () => [rule], userById: (_tenantId: string, id: string) => users.find((user) => user.id === id) ?? null} as unknown as TenantSource;
    assert.equal(exceptionOwnerFor(stub, 't', account as never), 'Maya Manager');
  });

  test('a rule with no match values applies by its assignee\'s region, not its owner\'s', async () => {
    const {exceptionOwnerFor} = await import('../server/engines/define.ts');
    const account = {id: 'acct-m02', region: 'north-america'};
    const rule = {id: 'rule-m02b', tenantId: 't', name: 'Coverage owner', condition: 'x', fieldsRead: ['region'], assigns: {kind: 'region-owner', value: 'user-manager'}, ownerUserId: 'user-admin', active: true};
    const users = [
      {id: 'user-manager', tenantId: 't', name: 'Maya Manager', email: 'maya@example.com', role: 'manager', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null},
      {id: 'user-admin', tenantId: 't', name: 'Ada Admin', email: 'ada@example.com', role: 'ops', region: 'emea', queue: null, managerUserId: null, active: true, departedAt: null},
    ];
    const stub = {routingRules: () => [rule], userById: (_tenantId: string, id: string) => users.find((user) => user.id === id) ?? null} as unknown as TenantSource;
    assert.equal(exceptionOwnerFor(stub, 't', account as never), 'Maya Manager');
  });

  test('a carried row that cites no account stops the defining stage', async () => {
    const {runDefineStage} = await import('../server/engines/define.ts');
    const carry = stageConfigs.M02!.s2!.carry![0]!;
    const part = {as: carry.as, from: carry.from, take: carry.take, items: [{itemId: 'nothing', receipts: []}]};
    assert.throws(
      () => runDefineStage(
        new JobSession('job-m02-x', 'cap', {tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}, stream: async function* () {}, now: () => 0}),
        'M02.s2', stageConfigs.M02!.s2!.define!, source, tenant.tenantId, scenario.request,
        scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
        new Map([[carry.as, part]]),
      ),
      /cites 0 account records/,
    );
  });
});
