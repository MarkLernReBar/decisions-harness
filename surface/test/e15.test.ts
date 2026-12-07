// E15 end to end (ADR 0015, wave 2 W3): the investigation settles the contracting entity as the
// real parent, and the screen lists the plants under it. The screen carries that one parent as a
// parameter part (exactly one) and reads each candidate's own link to it.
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
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'E15')!;
const job = library.find((entry) => entry.jobId === 'E15')!;

async function runE15(): Promise<RunResult> {
  const session = new JobSession('job-e15-test', 'cap', {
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
    libraryJob: 'E15',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('E15 · Map sibling plants for an expansion conversation', () => {
  test('the job ends done, every stage equals its truth and the carry equals the parent', async () => {
    const result = await runE15();
    const failures: Failure[] = [];
    checkStaged(ctx, 'E15', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    const rules = [...new Set(checkStream(result.ops, {library, stageConfigs}).map((violation) => violation.rule))];
    assert.deepEqual(rules, [], 'checkStream is clean');
  });

  test('the dispositions separate a verified sibling, a similar name and an unproven link', async () => {
    const result = await runE15();
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    const dispositions = new Map(rows.map((row) => [row.key, row.disposition]));
    assert.equal(dispositions.get('Corliss Foods — Findlay'), 'workable');
    assert.equal(dispositions.get('Corliss Foods — Marion'), 'workable');
    assert.equal(dispositions.get('Corliss Foods — Sidney'), 'escalate');
    assert.equal(dispositions.get('Corliss Provisions'), 'hold');
    assert.equal(dispositions.get('Delmar Feed'), 'send');
  });

  test('a linked plant the material omits is screened from the records', async () => {
    const result = await runE15();
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    // Corliss Foods — Dayton is linked under the carried parent but not in the material: the union
    // of the records' children and the material's rows screens it.
    const dayton = rows.find((row) => row.key === 'Corliss Foods — Dayton');
    assert.ok(dayton, 'the linked plant the material omits is screened');
    assert.equal(dayton.disposition, 'workable');
  });

  test('s1 reads the open opportunities it verifies', async () => {
    const result = await runE15();
    const events = result.ops.filter((op) => op.op === 'event.placed');
    const named = events.filter((op) => op.op === 'event.placed' && /open opportunity/.test(op.event.text));
    assert.equal(named.length, 2, 'the parent\'s and the site\'s open opportunities are on the timeline');
  });

  test('the c3 value lists the relationships that still need verification', async () => {
    const result = await runE15();
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const c3 = recorded.find((value) => value.field === 'relationships that still need verification');
    assert.ok(c3, 'the sibling map recorded what still needs verification');
  });

  test('the union candidate source names no part: a config that repeats one is refused', async () => {
    const {CandidateSource} = await import('../src/contracts/stage-config.ts');
    assert.throws(() => CandidateSource.parse({kind: 'children-and-material', record: 'account', part: 'parent', object: 'account', columns: {name: 'Company', domain: 'Domain'}}));
    assert.doesNotThrow(() => CandidateSource.parse({kind: 'children-and-material', record: 'account', columns: {name: 'Company', domain: 'Domain'}}));
  });

  test('a parameter part of two parents stops the stage rather than picking one', async () => {
    const carry = stageConfigs.E15!.s2!.carry![0]!;
    const screen = stageConfigs.E15!.s2!.screen!;
    const {screenRows} = await import('../server/engines/screen.ts');
    const part = {as: carry.as, from: carry.from, take: carry.take, items: [{itemId: 'parent-a', receipts: []}, {itemId: 'parent-b', receipts: []}]};
    await assert.rejects(
      () => screenRows({policy: screen, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})), tenant: createTenantSource(tenant), tenantId: tenant.tenantId, model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []}, carried: new Map([[carry.as, part]])}),
      /the policy says 1/,
    );
  });
});
