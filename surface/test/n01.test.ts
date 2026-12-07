// N01 end to end (ADR 0015, wave 2 W3): the investigation isolates the largest pipeline move and
// names its records, and the screen checks the rollup against the expected reps. The screen takes
// no carry: the expected reps are the material's, and the staged truth shows the two stages agree.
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
import {runTrace, snapshotRowsByDeal, stageDefinitionsFor} from '../server/engines/investigate.ts';
import type {TenantSource} from '../server/tenant/source.ts';
import type {InvestigateTrace} from '../src/contracts/stage-config.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'N01')!;
const job = library.find((entry) => entry.jobId === 'N01')!;

async function runN01(): Promise<RunResult> {
  const session = new JobSession('job-n01-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'N01',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('N01 · Explain pipeline movement before the review', () => {
  test('the job ends done, every stage equals its truth, and the run asks for nothing', async () => {
    const result = await runN01();
    const failures: Failure[] = [];
    checkStaged(ctx, 'N01', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    const rules = [...new Set(checkStream(result.ops, {library, stageConfigs}).map((violation) => violation.rule))];
    assert.deepEqual(rules, [], 'checkStream is clean');
    assert.ok(!result.ops.some((op) => op.op === 'input.requested'), 'the job asks the operator for nothing');
    assert.ok(!result.ops.some((op) => op.op === 'stage.carried'), 'the screen takes no carry');
  });

  test('the rollup carries a row for every expected rep, each with its disposition', async () => {
    const result = await runN01();
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    const dispositions = new Map(rows.map((row) => [row.key, row.disposition]));
    assert.equal(dispositions.get('Rhea Anand'), 'workable');
    assert.equal(dispositions.get('Kian Duarte'), 'workable');
    assert.equal(dispositions.get('Otto Beckett'), 'hold');
    assert.equal(dispositions.get('Nora Petrova'), 'hold');
    assert.equal(dispositions.get('Alexi Fontaine'), "can't check");
  });

  test('s1 reads the snapshot, the opportunity history and the stage definitions it compares', async () => {
    const result = await runN01();
    const events = result.ops.filter((op) => op.op === 'event.placed');
    const sources = new Set(events.flatMap((op) => (op.op === 'event.placed' ? op.event.receipts.map((receipt) => receipt.sourceId) : [])));
    assert.ok(sources.has('review-snapshot'), 'an event cites the review snapshot');
    assert.ok(sources.has('signed-definitions'), 'an event cites the stage definitions');
    const movement = events.find((op) => op.op === 'event.placed' && op.event.text.includes('stage moved from qualification to negotiation'));
    assert.ok(movement, 'the stage movement is on the timeline, read from the opportunity history');
  });

  test('two stage definitions with the same subject stop the movement read', async () => {
    const definition = (id: string) => ({id, tenantId: 't', kind: 'glossary-term', subject: 'the pipeline stage definitions', words: '...', fields: [], classes: [], ownerUserId: 'u', signedByUserId: null, effectiveFrom: '2026-01-01', effectiveTo: null, signedAt: '2026-11-01T09:00:00.000Z'});
    const stub = {signedDefinitions: () => [definition('def-a'), definition('def-b')]} as unknown as TenantSource;
    assert.throws(() => stageDefinitionsFor(stub, 't', 'the pipeline stage definitions'), /match 2 signed definitions/);
  });

  test('two snapshot rows for one deal stop the movement read', () => {
    const rows = [{cells: ['Meridian Freight — fleet', 'qualification', '240000']}, {cells: ['Meridian Freight — fleet', 'proposal', '180000']}];
    assert.throws(() => snapshotRowsByDeal(rows, 0), /holds 2 rows for the deal/);
    assert.equal(snapshotRowsByDeal([{cells: ['Quarry Line — depot', 'proposal', '180000']}], 0).size, 1);
  });

  // A stub tenant for the movement source's three missing-from-snapshot cases.
  function movementEventsFor(opportunities: readonly Record<string, unknown>[]) {
    const account = {id: 'acct-m', tenantId: 't', name: 'Meridian Freight', normalizedName: 'meridian freight', domain: 'meridianfreight.com', parentId: null, status: 'prospect', implementation: 'not-started', ownerUserId: null, region: 'north-america', billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt: '2026-01-01T09:00:00.000Z', createdSource: 'salesforce', doNotContact: false};
    const definition = {id: 'def-pipeline', tenantId: 't', kind: 'glossary-term', subject: 'the pipeline stage definitions', words: '...', fields: [], classes: [], ownerUserId: 'u', signedByUserId: null, effectiveFrom: '2026-01-01', effectiveTo: null, signedAt: '2026-01-01T00:00:00.000Z'};
    const stub = {
      asOf: () => '2026-11-02T09:00:00.000Z',
      accounts: () => [account], accountById: () => account, childrenOf: () => [], leadsByDomain: () => [],
      signedDefinitions: () => [definition], opportunitiesOf: () => opportunities, fieldHistoryOf: () => [], userById: () => null,
    } as unknown as TenantSource;
    const trace = {
      subject: {record: 'account', from: {request: true}, match: 'name'},
      sources: [{kind: 'movement', of: ['subject'], movement: {snapshot: {material: 'snap', columns: {deal: 'Deal', stage: 'Stage', amount: 'Amount', asOf: 'As of'}}, stageDefinitions: {collection: 'signed-definitions', subject: 'the pipeline stage definitions'}, threshold: 50000}}],
      expectedPath: ['a', 'b'],
      steps: [{step: 'a', source: 'activity', type: 'form-fill'}, {step: 'b', source: 'movement'}],
    } as unknown as InvestigateTrace;
    const material = [{id: 'snap', title: 'review snapshot', text: 'Deal,Stage,Amount,As of\nOther Deal,proposal,10000,2026-09-25\n'}];
    return runTrace({trace, material, request: 'Meridian Freight', tenant: stub, tenantId: 't'}).events.filter((event) => event.recordKind === 'movement');
  }
  const opportunity = (overrides: Record<string, unknown>) => ({id: 'opp-new', tenantId: 't', accountId: 'acct-m', name: 'Meridian Freight — expansion', stage: 'closed-lost', open: false, amount: 90_000, ownerUserId: 'u', createdAt: '2026-09-01T09:00:00.000Z', closeDate: '2026-12-01T09:00:00.000Z', closedAt: null, source: 'salesforce', ...overrides});

  test('a deal created after the snapshot date is a movement at its creation', () => {
    const events = movementEventsFor([opportunity({createdAt: '2026-10-13T09:00:00.000Z', closedAt: '2026-10-18T09:00:00.000Z'})]);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.when, '2026-10-13T09:00:00.000Z');
    assert.equal(events[0]!.text, 'Meridian Freight — expansion: not in the last review; now closed-lost at 90000.');
  });

  test('a deal closed on or before the snapshot date is not a movement', () => {
    const events = movementEventsFor([opportunity({createdAt: '2026-08-01T09:00:00.000Z', closedAt: '2026-09-20T09:00:00.000Z'})]);
    assert.deepEqual(events, []);
  });

  test('a deal open at the snapshot date but missing from it is a movement at that date', () => {
    const events = movementEventsFor([opportunity({createdAt: '2026-08-01T09:00:00.000Z', closedAt: null, stage: 'proposal', open: true})]);
    assert.equal(events.length, 1);
    assert.equal(events[0]!.when, '2026-09-25T00:00:00.000Z');
    assert.equal(events[0]!.text, 'Meridian Freight — expansion: open at the last review but missing from its snapshot; now proposal at 90000.');
  });

  test('a deal absent from the snapshot is a movement with no baseline, and names the person', async () => {
    const result = await runN01();
    const events = result.ops.filter((op) => op.op === 'event.placed').flatMap((op) => (op.op === 'event.placed' ? [op.event] : []));
    assert.ok(events.some((event) => event.text === 'Meridian Freight — expansion: not in the last review; now closed-lost at 90000.'), 'the new deal is an event');
    const owner = events.find((event) => event.text.includes('the owner moved'));
    assert.ok(owner, 'the owner movement is on the timeline');
    assert.match(owner!.text, /the owner moved from no one to Rhea Anand/);
    assert.ok(!/user-\d/.test(owner!.text), 'no raw user id is shown');
  });

  test('the two stages agree: the movement names s2\'s rep, and no hold row is a rep it names', async () => {
    const result = await runN01();
    const marked = result.ops.find((op) => op.op === 'divergence.marked');
    assert.ok(marked && marked.op === 'divergence.marked');
    if (marked?.op !== 'divergence.marked') return;
    // The divergence is the owner change; its new value resolves to the user the movement names.
    const history = tenant.fieldHistory.find((entry) => entry.id === marked.eventId);
    assert.ok(history, 'the divergence is a field-history record');
    const owner = history && typeof history.newValue === 'string' ? tenant.users.find((user) => user.id === history.newValue) : undefined;
    assert.ok(owner, 'the movement names a user record');
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    const byKey = new Map(rows.map((row) => [row.key, row.disposition]));
    assert.equal(byKey.get(owner!.name), 'workable', 'the rep the movement names is workable in the rollup');
    // No movement names the reps the rollup holds back: the two holds are reps with no open pipeline.
    const movementUsers = new Set(tenant.fieldHistory.filter((entry) => entry.field === 'ownerId' && typeof entry.newValue === 'string'
      && entry.recordId === tenant.opportunities.find((opportunity) => opportunity.name === 'Meridian Freight — fleet')?.id).map((entry) => entry.newValue));
    for (const key of rows.filter((row) => row.disposition === 'hold').map((row) => row.key)) {
      const user = tenant.users.find((candidate) => candidate.name === key);
      assert.ok(user && !movementUsers.has(user.id), key + ' is a hold row named by a movement');
    }
  });
});
