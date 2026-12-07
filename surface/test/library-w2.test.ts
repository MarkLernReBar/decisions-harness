// Wave 2, W2: six library jobs end to end, each a program of two stages joined by what the later
// stage carries in (ADR 0015). The plan and measure engines are this batch's: a plan input takes
// a carried part's count, the sum of its values or one carried figure; a measure's population is
// the carried part its policy names, and each item cites exactly one record of that object.
//
// Each job is run through runJob on the tenant with a stub decision model, the operator played as
// the requests arrive, and every result compared with the scenario's hand-written truth. The
// negatives at the end hold the receiving kinds to their rules: a carried item that cites no
// record of its object stops the stage, and so does a part the policy names that was not carried.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {TenantBuilder, buildTenant, hashSeed, mulberry32} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {collection, measureStage, w2Owner} from '../server/engines/measure.ts';
import {wave2Finding} from '../server/criteria.ts';
import {at, iso, placeUser} from '../server/tenant/scenarios/support.ts';
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenarioOf = (jobId: string) => tenant.scenarios.find((entry) => entry.jobId === jobId)!;
const jobOf = (jobId: string) => library.find((entry) => entry.jobId === jobId)!;

// What the operator answers, per job: the attestation only a person can give, the values only a
// person knows, and the one input they change on a plan.
export interface OperatorAnswers {
  attest?: string[];
  fields?: Record<string, string>;
  scenario?: {stepId: string; baseline?: number; scenario?: number};
}

// Run one job in process with a stub decision model, playing the operator as each request is
// written. Nothing is sent; the only writes are the job's own.
async function runW2(jobId: string, answers: OperatorAnswers, configs: StageConfigs = stageConfigs): Promise<RunResult & {outcome: string; reason?: string}> {
  const scenario = scenarioOf(jobId);
  const session = new JobSession('job-' + jobId.toLowerCase() + '-w2', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  const errors: unknown[] = [];
  session.onOp((op) => {
    if (op.op === 'gate.requested') setImmediate(() => {
      try {
        session.answer({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest});
      } catch (error) { errors.push(error); }
    });
    if (op.op !== 'input.requested') return;
    setImmediate(() => {
      try {
        if (op.kind === 'attest') session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Growth and the working SDR have the scoped test.'});
        else if (op.kind === 'fields') session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: answers.fields?.[field] ?? 'Given by the operator.'}))});
        else if (op.kind === 'scenario' && answers.scenario) {
          const change = answers.scenario;
          session.answer({kind: 'scenario', requestId: op.requestId, scenarioId: op.scenarioId, stepId: change.stepId, ...(change.baseline === undefined ? {} : {baseline: change.baseline}), ...(change.scenario === undefined ? {} : {scenario: change.scenario})});
        }
      } catch (error) { errors.push(error); }
    });
  });
  const result = await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: jobId,
  }, {job: jobOf(jobId), match: null, nearest: [], refused: false});
  assert.deepEqual(errors, [], jobId + ': the operator answered every request');
  return {ops: session.ops as Op[], asked: [], outcome: result.outcome, reason: result.reason};
}

// The enrichment run one cohort row pays for, found by the account name the row carries.
const runsOf = (name: string): string => {
  const run = source.enrichmentRuns(tenant.tenantId).find((entry) => source.accountById(tenant.tenantId, entry.accountId)?.name === name);
  assert.ok(run, 'the row ' + name + ' has its own enrichment run');
  return run!.id;
};

const rulesOf = (ops: readonly Op[]): string[] =>
  [...new Set(checkStream(ops, {library, stageConfigs}).map((violation) => violation.rule))].sort();

// The job-level checks every W2 job is held to: done with every criterion met, a clean stream
// (carry-matches-source included), a decision-led run, its stage truths and its carries.
function assertDone(jobId: string, result: RunResult & {outcome: string; reason?: string}): void {
  const failures: Failure[] = [];
  checkStaged(ctx, jobId, result, failures, {requireDecisionMatch: false});
  assert.deepEqual(failures, [], jobId + ': every stage equals its truth');
  const ended = result.ops.at(-1);
  assert.ok(ended && ended.op === 'job.ended');
  if (ended?.op !== 'job.ended') return;
  assert.equal(ended.outcome, 'done', jobId + ' ends done: ' + String(result.reason));
  assert.ok(ended.criteria.every((criterion) => criterion.met), jobId + ': every criterion is met');
  assert.deepEqual(rulesOf(result.ops), [], jobId + ': checkStream is clean, carry-matches-source included');
  assert.equal(classifyRun(result.ops, {library, stageConfigs}).run, 'decision-led', jobId + ' is decision-led');
}

describe('E01 · Translate a growth idea into a testable audience', () => {
  test('the screen admits the plants that fit and the plan states its falsifier', async () => {
    const result = await runW2('E01', {attest: ['E01.c1'], scenario: {stepId: 'rate', scenario: 0.3}});
    assertDone('E01', result);
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    assert.equal(rows.length, 10, 'ten proposed plants, ten rows');
    const falsePositive = rows.find((row) => row.key === 'Harbourline Foods — Dover');
    assert.equal(falsePositive?.disposition, 'exclude', 'the false positive is held out');
    assert.match(String(falsePositive?.reason), /plant of Harbourline Foods Group, an existing customer/, 'its reason says why it does not fit the idea');
    const carried = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'admitted');
    assert.ok(carried && carried.op === 'stage.carried');
    if (carried?.op !== 'stage.carried') return;
    assert.equal(carried.items.length, 5, 'the audience is the five admitted plants');
    // The falsifier is recorded from the plan's own numbers after the change.
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const falsifier = recorded.find((value) => value.field === 'the result that would make the test fail');
    assert.equal(falsifier?.value, 'Fewer than 0.5 meetings would make the test fail: the gap between the 1.5 the scoped test is planned on and the 1 the bar states.');
    assert.equal(result.ops.some((op) => op.op === 'gate.requested'), false, 'the job asks for no gate');
  });

  test('changing one input recalculates both cases and the gap', async () => {
    const result = await runW2('E01', {attest: ['E01.c1'], scenario: {stepId: 'rate', scenario: 0.3}});
    const change = result.ops.find((op) => op.op === 'scenario.changed');
    assert.ok(change && change.op === 'scenario.changed' && change.stepId === 'rate');
    const recalculated = result.ops.find((op) => op.op === 'scenario.recalculated');
    assert.ok(recalculated && recalculated.op === 'scenario.recalculated');
    if (recalculated?.op !== 'scenario.recalculated') return;
    const byId = new Map(recalculated.steps.map((step) => [step.stepId, step]));
    assert.equal(byId.get('expected')!.baseline, 2);
    assert.equal(byId.get('expected')!.scenario, 1.5);
    assert.equal(byId.get('falsifier')!.scenario, 0.5);
  });

  test('a stage that carries no rows the plan names stops the job with its reason', async () => {
    const wide = JSON.parse(JSON.stringify(stageConfigs)) as StageConfigs;
    wide.E01!.s2!.carry = [{as: 'admitted', from: 's1', take: {kind: 'rows', dispositions: ['send']}}];
    const result = await runW2('E01', {attest: ['E01.c1'], scenario: {stepId: 'rate', scenario: 0.3}}, wide);
    assert.equal(result.outcome, 'stopped');
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.match(String(ended.reason), /Stage s2 took no rows with disposition send from s1/);
    assert.ok(!result.ops.some((op) => op.op === 'scenario.set'), 'no plan was set');
  });

  test('a carried row the source did not settle fails carry-matches-source', async () => {
    const result = await runW2('E01', {attest: ['E01.c1'], scenario: {stepId: 'rate', scenario: 0.3}});
    const mutated = result.ops.map((op) => {
      if (op.op !== 'stage.carried' || op.as !== 'admitted') return op;
      return {...op, items: op.items.slice(0, 4)};
    });
    const found = checkStream(mutated, {library, stageConfigs}).filter((violation) => violation.rule === 'carry-matches-source');
    assert.ok(found.some((violation) => /Fenwick Cold Cuts.*out of part admitted/.test(violation.message)), found.map((violation) => violation.message).join(' | '));
  });
});

describe('E14 · Triage competing requests for more accounts', () => {
  test('each ask is triaged and the plan sizes what runs and what waits', async () => {
    const result = await runW2('E14', {attest: ['E14.c2'], scenario: {stepId: 'capacity', scenario: 2}});
    assertDone('E14', result);
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    assert.equal(rows.length, 8, 'eight asks, eight rows');
    assert.equal(rows.filter((row) => row.disposition === 'send').length, 2, 'two asks run');
    assert.equal(rows.filter((row) => row.disposition === 'hold').length, 2, 'two asks wait');
    assert.equal(rows.filter((row) => row.disposition === 'exclude').length, 3, 'three asks are declined');
    assert.equal(rows.find((row) => row.key === 'Partner referrals — Q1')?.disposition, "can't check", 'the ask with no domain cannot be checked');
    const waits = rows.filter((row) => row.disposition === 'hold');
    assert.ok(waits.every((row) => /departed|still open/.test(String(row.reason))), 'each waiting ask says what it waits for');
    // The hand-off carries the inputs region, whose allowance input names who authorizes an
    // override — read from the capacity plan's own record, never from the config.
    const handoffs = result.ops.filter((op) => op.op === 'handoff.prepared');
    assert.ok(handoffs.some((op) => op.op === 'handoff.prepared' && op.regionId === 'E14.s2-scenario-inputs'));
    const allowance = result.ops.filter((op) => op.op === 'scenario.set').flatMap((op) => (op.op === 'scenario.set' ? op.steps : [])).find((step) => step.stepId === 'allowance');
    assert.ok(allowance, 'the allowance is a step of the plan');
  });

  test('the allowance input names the head of Growth from the record', async () => {
    const result = await runW2('E14', {attest: ['E14.c2'], scenario: {stepId: 'capacity', scenario: 2}});
    const inputs = result.ops.find((op) => op.op === 'region.opened' && op.region.kind === 'scenario-inputs');
    assert.ok(inputs && inputs.op === 'region.opened');
    const set = result.ops.find((op) => op.op === 'scenario.set');
    assert.ok(set && set.op === 'scenario.set');
    const labels = set.steps.map((step) => step.label);
    assert.ok(labels.some((label) => String(label).includes('Amara Osei, the head of Growth')), labels.join(' | '));
  });

  test('changing the capacity recalculates what runs and what waits', async () => {
    const result = await runW2('E14', {attest: ['E14.c2'], scenario: {stepId: 'capacity', scenario: 2}});
    const recalculated = result.ops.find((op) => op.op === 'scenario.recalculated');
    assert.ok(recalculated && recalculated.op === 'scenario.recalculated');
    if (recalculated?.op !== 'scenario.recalculated') return;
    const byId = new Map(recalculated.steps.map((step) => [step.stepId, step]));
    assert.equal(byId.get('start-now')!.baseline, 1);
    assert.equal(byId.get('start-now')!.scenario, 2);
    assert.equal(byId.get('deferred')!.baseline, 1);
    assert.equal(byId.get('deferred')!.scenario, 0);
    assert.equal(byId.get('deferred')!.gap, -1);
  });

  // Review 2: the held asks always wait. `start-now` never exceeds the carried runs, and what
  // waits is never below the carried held asks, whatever the capacity says.
  test('the held asks always wait', async () => {
    const result = await runW2('E14', {attest: ['E14.c2'], scenario: {stepId: 'capacity', scenario: 2}});
    const recalculated = result.ops.find((op) => op.op === 'scenario.recalculated');
    assert.ok(recalculated && recalculated.op === 'scenario.recalculated');
    if (recalculated?.op !== 'scenario.recalculated') return;
    const byId = new Map(recalculated.steps.map((step) => [step.stepId, step]));
    const runs = byId.get('runs')!.baseline;
    const waits = byId.get('waits')!.baseline;
    assert.equal(runs, 2);
    assert.equal(waits, 2);
    for (const step of ['baseline', 'scenario'] as const) {
      assert.ok(byId.get('start-now')![step] <= runs, 'start-now never exceeds the carried runs');
      assert.ok(byId.get('waits-total')![step] >= waits, 'what waits is never below the carried held asks');
    }
    assert.deepEqual(
      {
        startNow: [byId.get('start-now')!.baseline, byId.get('start-now')!.scenario],
        deferred: [byId.get('deferred')!.baseline, byId.get('deferred')!.scenario],
        waits: [byId.get('waits-total')!.baseline, byId.get('waits-total')!.scenario],
        allowanceLeft: [byId.get('allowance-left')!.baseline, byId.get('allowance-left')!.scenario],
      },
      {startNow: [1, 2], deferred: [1, 0], waits: [3, 2], allowanceLeft: [2, 1]},
    );
    const series = result.ops.find((op) => op.op === 'scenario.set');
    assert.ok(series && series.op === 'scenario.set');
    if (series?.op !== 'scenario.set') return;
    const waitsPoint = series.series.flatMap((entry) => entry.points).find((point) => point.period === 'waits');
    assert.equal(waitsPoint?.stepId, 'waits-total', "the series' waits point reads what waits");
  });

  // Review 2b: the allowance is what the contract has left, and the allowance step cites the
  // used-credit field beside the committed one.
  test('the allowance step cites usedCredits', async () => {
    const result = await runW2('E14', {attest: ['E14.c2'], scenario: {stepId: 'capacity', scenario: 2}});
    const set = result.ops.find((op) => op.op === 'scenario.set');
    assert.ok(set && set.op === 'scenario.set');
    if (set?.op !== 'scenario.set') return;
    const allowance = set.steps.find((step) => step.stepId === 'allowance');
    assert.ok(allowance, 'the allowance is a step of the plan');
    assert.equal(allowance!.baseline, 3, 'four credits committed, one already used');
    const fields = allowance!.receipts.map((receipt) => receipt.field);
    assert.ok(fields.includes('usedCredits'), 'the allowance step cites usedCredits');
    assert.ok(fields.includes('committedCredits'), 'the allowance step cites committedCredits');
  });

  test('a plan input whose rule names no record stops the stage', async () => {
    const wide = JSON.parse(JSON.stringify(stageConfigs)) as StageConfigs;
    (wide.E14!.s2!.plan as Record<string, unknown>).committed = {
      stepId: 'committed', label: 'Credits the experiment allowance commits', baseline: 'records', scenario: 'records',
      from: {object: 'enrichment-contract', field: 'committedCredits', table: {key: 'no such column', match: 'cohort'}},
    };
    const result = await runW2('E14', {attest: ['E14.c2'], scenario: {stepId: 'capacity', scenario: 2}}, wide);
    assert.equal(result.outcome, 'stopped');
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.match(String(ended.reason), /No attached table has the no such column column/);
    assert.ok(!result.ops.some((op) => op.op === 'scenario.set'), 'no plan was set');
  });
});

describe('E09 · Decide whether the play deserves another cohort', () => {
  test('the measure owns its differences and the plan records the call', async () => {
    const result = await runW2('E09', {scenario: {stepId: 'cost-per-meeting', scenario: 450}});
    assertDone('E09', result);
    const figures = result.ops.filter((op) => op.op === 'figure.settled');
    const byKey = new Map(figures.map((op) => [op.op === 'figure.settled' ? op.key : '', op.op === 'figure.settled' ? op.value : 0]));
    assert.equal(byKey.get('conversations'), 6);
    assert.equal(byKey.get('booked'), 5);
    assert.equal(byKey.get('held'), 3);
    assert.equal(byKey.get('spend'), 1800);
    assert.equal(byKey.get('cost-per-meeting'), 600);
    const reconciliation = result.ops.find((op) => op.op === 'reconciliation.settled');
    assert.ok(reconciliation && reconciliation.op === 'reconciliation.settled');
    if (reconciliation?.op !== 'reconciliation.settled') return;
    assert.equal(reconciliation.differences.length, 1, 'one difference: the meetings booked and not held');
    assert.equal(reconciliation.differences[0]!.amount, 2);
    assert.equal(reconciliation.differences[0]!.owner, 'Elena Novak, the rep who booked them');
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const call = recorded.find((value) => value.field === 'the call');
    assert.equal(call?.value, 'Narrow — the play costs 600 a meeting, against the 500 target and the 800 stop rule the records state. The evidence that would change the call: at 450 a meeting it would be Repeat.');
    const stops = recorded.find((value) => value.field === 'work or spend that stops');
    assert.equal(stops?.value, "If the play is retired, its 1800 spend and the 6 calls with the play's target accounts and 3 held meetings stop with it.");
  });

  test('the carried figures are the plan inputs, and the change flips the call', async () => {
    const result = await runW2('E09', {scenario: {stepId: 'cost-per-meeting', scenario: 450}});
    const carried = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'results');
    assert.ok(carried && carried.op === 'stage.carried');
    if (carried?.op !== 'stage.carried') return;
    assert.deepEqual(carried.items.map((item) => item.itemId), ['cost-per-meeting', 'held']);
    assert.deepEqual(carried.items.map((item) => item.value), [600, 3], 'each item carries its figure value');
    const recalculated = result.ops.find((op) => op.op === 'scenario.recalculated');
    assert.ok(recalculated && recalculated.op === 'scenario.recalculated');
    if (recalculated?.op !== 'scenario.recalculated') return;
    const byId = new Map(recalculated.steps.map((step) => [step.stepId, step]));
    assert.equal(byId.get('over-target')!.baseline, 100);
    assert.equal(byId.get('over-target')!.scenario, -50, 'the gap against the target flips with the change');
    assert.equal(byId.get('to-stop')!.scenario, -350);
  });

  // Review 8: the bars live on the play's own brief, and the plan cites the two fields it reads.
  // Review 11: the calls figure says what it counts — the calls on the play's own account export
  // — and claims no fit the records do not test.
  test('the calls figure is labelled with what it counts', async () => {
    const result = await runW2('E09', {scenario: {stepId: 'cost-per-meeting', scenario: 450}});
    const conversations = result.ops.find((op) => op.op === 'figure.settled' && op.key === 'conversations');
    assert.ok(conversations && conversations.op === 'figure.settled');
    if (conversations?.op !== 'figure.settled') return;
    assert.equal(conversations.label, "Calls with the play's target accounts");
    assert.ok(!/target-fit/i.test(conversations.label), 'the label claims no fit the records do not test');
    const stops = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []))
      .find((value) => value.field === 'work or spend that stops');
    assert.equal(stops?.value, "If the play is retired, its 1800 spend and the 6 calls with the play's target accounts and 3 held meetings stop with it.");
  });

  test('the plan cites the brief fields the bars come from', async () => {
    const result = await runW2('E09', {scenario: {stepId: 'cost-per-meeting', scenario: 450}});
    const set = result.ops.find((op) => op.op === 'scenario.set');
    assert.ok(set && set.op === 'scenario.set');
    if (set?.op !== 'scenario.set') return;
    const briefs = source.experimentBriefs(tenant.tenantId);
    assert.equal(briefs.length, 1, 'the play has one brief');
    const brief = briefs[0]!;
    assert.equal(brief.metric, 'cost per held meeting', 'the brief names the metric it is judged on');
    for (const [stepId, field] of [['target-cost', 'targetCostUsd'], ['stop-cost', 'stopsAboveCostUsd']] as const) {
      const step: {stepId: string; receipts: readonly {recordId?: string; field?: string}[]} | undefined = set.steps.find((entry) => entry.stepId === stepId);
      assert.ok(step, stepId + ' is a step of the plan');
      assert.ok(step!.receipts.some((receipt) => receipt.recordId === brief.id && receipt.field === field), stepId + ' cites the brief\'s ' + field);
    }
    // No field of the brief names a call.
    for (const value of [brief.name, brief.metric]) assert.ok(!/repeat|narrow|stop/i.test(value), 'no brief field names a call');
  });

  test('a plan input whose figure the carried part does not hold stops the stage', async () => {
    const wide = JSON.parse(JSON.stringify(stageConfigs)) as StageConfigs;
    const plan = wide.E09!.s2!.plan as unknown as {costPerMeeting: {key: string}};
    plan.costPerMeeting.key = 'no-such-figure';
    const result = await runW2('E09', {scenario: {stepId: 'cost-per-meeting', scenario: 450}}, wide);
    assert.equal(result.outcome, 'stopped');
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.match(String(ended.reason), /The carried part results holds no figure no-such-figure/);
    assert.ok(!result.ops.some((op) => op.op === 'scenario.set'), 'no plan was set');
  });
});

// Review 5: a difference has one owner, or the stage stops naming the count.
describe('a difference has one owner', () => {
  test('two unheld bookings with different owners stop the stage', () => {
    const users = source.users(tenant.tenantId);
    const elena = users.find((user) => user.name === 'Elena Novak')!;
    const marcus = users.find((user) => user.name === 'Marcus Whitfield')!;
    // Two unheld bookings, one per rep: the difference would have to name both.
    const bookings = [
      {id: 'booking-a', type: 'meeting', whoUserId: elena.id},
      {id: 'booking-b', type: 'meeting', whoUserId: marcus.id},
    ] as unknown as Parameters<typeof w2Owner>[2];
    assert.throws(
      () => w2Owner(source, tenant.tenantId, bookings, 'whoUserId', 'the rep who booked them'),
      /The difference has 2 owners \(Elena Novak, the rep who booked them; Marcus Whitfield, the rep who booked them\); it needs exactly one\./,
    );
    // One owner stands: the difference names them.
    const one = w2Owner(source, tenant.tenantId, bookings.slice(0, 1), 'whoUserId', 'the rep who booked them');
    assert.equal(one.owner, 'Elena Novak, the rep who booked them');
  });
});

describe('E02 · Build an economically usable cohort', () => {
  test('each row is admitted with its usable reason and the cost recomputes', async () => {
    const result = await runW2('E02', {});
    assertDone('E02', result);
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    assert.equal(rows.length, 9, 'nine cohort rows');
    assert.equal(rows.filter((row) => row.disposition === 'workable').length, 4);
    assert.equal(rows.filter((row) => row.disposition === 'exclude').length, 4);
    assert.equal(rows.find((row) => row.key === 'Hearthstone Alloy')?.disposition, 'exclude', 'a key that names no account adds no usable coverage');
    assert.match(String(rows.find((row) => row.key === 'Ridgeway Cold Stores')?.reason), /shares the domain ridgewaycoldstores\.example/, 'the duplicate is deduplicated, with its reason');
    assert.equal(rows.find((row) => row.key === 'Indigo Kitchens')?.disposition, "can't check", 'the row with no source for its missing field waits for one');
    const figures = new Map(result.ops.filter((op) => op.op === 'figure.settled').map((op) => [op.op === 'figure.settled' ? op.key : '', op.op === 'figure.settled' ? op.value : 0]));
    assert.equal(figures.get('cohort-cost'), 36, 'the cost of reaching the final eligible population covers every row');
    assert.equal(figures.get('admitted-cost'), 16);
    assert.equal(figures.get('discarded-cost'), 20, 'the enrichment spent on rows that were not admitted is part of that cost');
    assert.equal(figures.get('cost-per-admitted'), 9);
    assert.equal(figures.get('billed'), 40);
    const reconciliation = result.ops.find((op) => op.op === 'reconciliation.settled');
    assert.ok(reconciliation && reconciliation.op === 'reconciliation.settled');
    if (reconciliation?.op !== 'reconciliation.settled') return;
    assert.equal(reconciliation.differences[0]!.amount, 4, 'the credits the contract commits and the cohort never used');
    assert.equal(reconciliation.differences[0]!.owner, 'Ellis Park, the sourcing owner');
  });

  test('each carried row cites exactly one enrichment record', async () => {
    const result = await runW2('E02', {});
    const carried = result.ops.filter((op) => op.op === 'stage.carried');
    assert.deepEqual(carried.map((op) => (op.op === 'stage.carried' ? op.as : '')), ['enriched', 'admitted']);
    for (const op of carried) {
      if (op.op !== 'stage.carried') continue;
      const known = new Set(source.enrichmentRuns(tenant.tenantId).map((run) => run.id));
      for (const item of op.items) {
        const runs = [...new Set(item.receipts.flatMap((receipt) => (receipt.recordId && known.has(receipt.recordId) ? [receipt.recordId] : [])))];
        assert.equal(runs.length, 1, item.itemId + ' cites exactly one enrichment record');
      }
    }
  });

  test('a carried item that cites no record of its object stops the stage', () => {
    const policy = stageConfigs.E02!.s2!.measure!;
    const carried = new Map([
      ['enriched', {as: 'enriched', from: 's1', take: {kind: 'rows' as const, dispositions: ['workable']}, items: [{itemId: 'Copperfield Prepared Meals', value: 'workable', receipts: [{sourceId: 'tenant', recordId: 'not-an-enrichment-run'}]}]}],
      ['admitted', {as: 'admitted', from: 's1', take: {kind: 'rows' as const, dispositions: ['workable']}, items: [{itemId: 'Copperfield Prepared Meals', value: 'workable', receipts: [{sourceId: 'tenant', recordId: 'not-an-enrichment-run'}]}]}],
    ]);
    assert.throws(
      () => measureStage({policy, carried, stageId: 'E02.s2', tenant: source, tenantId: tenant.tenantId, material: scenarioOf('E02').material.map((item) => ({id: item.id, title: item.title, text: item.text}))}),
      /cites 0 enrichment-run records among its receipts; the measure works on exactly one/,
    );
    // The same item citing two records of the object stops the stage too: the measure works on
    // exactly one record per item.
    const runs = source.enrichmentRuns(tenant.tenantId).slice(0, 2).map((run) => run.id);
    const two = new Map([
      ['enriched', {as: 'enriched', from: 's1', take: {kind: 'rows' as const, dispositions: ['workable']}, items: [{itemId: 'Copperfield Prepared Meals', value: 'workable', receipts: [
        {sourceId: 'enrichment-run', recordId: runs[0]!},
        {sourceId: 'enrichment-run', recordId: runs[1]!},
      ]}]}],
      ['admitted', {as: 'admitted', from: 's1', take: {kind: 'rows' as const, dispositions: ['workable']}, items: [{itemId: 'Copperfield Prepared Meals', value: 'workable', receipts: [{sourceId: 'enrichment-run', recordId: runs[0]!}]}]}],
    ]);
    assert.throws(
      () => measureStage({policy, carried: two, stageId: 'E02.s2', tenant: source, tenantId: tenant.tenantId, material: scenarioOf('E02').material.map((item) => ({id: item.id, title: item.title, text: item.text}))}),
      /cites 2 enrichment-run records among its receipts; the measure works on exactly one/,
    );
  });
});

describe('E16 · Recover unworked accounts before buying another list', () => {
  test('the cohort reconciles and the branch is recorded with its evidence', async () => {
    const result = await runW2('E16', {});
    assertDone('E16', result);
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    assert.equal(rows.length, 11, 'eleven cohort rows');
    assert.equal(rows.filter((row) => row.disposition === 'send').length, 4, 'four rows are still eligible');
    assert.equal(rows.filter((row) => row.disposition === 'missed-work').length, 2, 'two rows were assigned to a rep who left');
    assert.equal(rows.filter((row) => row.disposition === 'hold').length, 3, 'three rows were touched');
    assert.equal(rows.filter((row) => row.disposition === 'exclude').length, 1);
    assert.equal(rows.find((row) => row.key === 'Ridgeline Snacks')?.disposition, "can't check");
    const figures = new Map(result.ops.filter((op) => op.op === 'figure.settled').map((op) => [op.op === 'figure.settled' ? op.key : '', op.op === 'figure.settled' ? op.value : 0]));
    assert.equal(figures.get('effort'), 7);
    assert.equal(figures.get('spend'), 225);
    assert.equal(figures.get('eligible-spend'), 125);
    assert.equal(figures.get('replacement-cost'), 300, 'what a replacement list would cost');
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const branch = recorded.find((value) => value.field === 'usable work or a real sourcing gap');
    assert.equal(branch?.value, 'usable work: 5 untouched eligible account(s) can go back to the SDR without buying another list.');
    const evidence = recorded.find((value) => value.field === 'the untouched eligible accounts or the gap and cost figures');
    assert.equal(evidence?.value, 'The untouched eligible accounts: Harbourline Kitchens; Wexley Prepared Foods; Larkspur Creamery; Tollgate Provisions; Bramblewick Cold Cuts.');
  });

  test('a row the records show was touched is never counted as usable work', async () => {
    const result = await runW2('E16', {});
    const carried = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'usable');
    assert.ok(carried && carried.op === 'stage.carried');
    if (carried?.op !== 'stage.carried') return;
    assert.equal(carried.items.length, 6, 'six rows the screen left eligible');
    // Gable Provisions was touched 46 days ago, outside the window the policy names, so the
    // screen leaves it eligible and the measure keeps it out of the usable work.
    assert.ok(carried.items.some((item) => item.itemId === 'Gable Provisions'));
    const evidence = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []))
      .find((value) => value.field === 'the untouched eligible accounts or the gap and cost figures');
    assert.ok(!String(evidence?.value).includes('Gable Provisions'), 'the touched row is not among the untouched eligible accounts');
    const difference = result.ops.find((op) => op.op === 'reconciliation.settled');
    assert.ok(difference && difference.op === 'reconciliation.settled');
    if (difference?.op !== 'reconciliation.settled') return;
    assert.equal(difference.differences[0]!.amount, 100, 'the spend on every row the records show was touched is the difference');
    assert.equal(difference.differences[0]!.owner, 'Marcus Whitfield, the channel owner');
    assert.equal(difference.differences[0]!.openQuestion, 'May the accounts that were touched be contacted again?');
  });

  // Review 1: the two figures read the two sets the measure builds for its population, so the
  // row the records show was touched is never "still eligible" spend and never left out of the
  // difference.
  test('eligible spend reads the untouched rows and the difference every touched one', async () => {
    const result = await runW2('E16', {});
    const figures = new Map(result.ops.filter((op) => op.op === 'figure.settled').map((op) => [op.op === 'figure.settled' ? op.key : '', op.op === 'figure.settled' ? op.value : 0]));
    assert.equal(figures.get('eligible-spend'), 125);
    assert.equal(figures.get('spend'), 225);
    const inputIds = (steps: readonly {op: string; receipts: readonly {recordId?: string}[]}[]): string[] =>
      [...new Set(steps.filter((step) => step.op === 'input').flatMap((step) => step.receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))))];
    const figure = result.ops.find((op) => op.op === 'figure.settled' && op.key === 'eligible-spend');
    assert.ok(figure && figure.op === 'figure.settled');
    if (figure?.op !== 'figure.settled') return;
    const runs = source.enrichmentRuns(tenant.tenantId);
    const gableRun = runs.find((run) => source.accountById(tenant.tenantId, run.accountId)?.name === 'Gable Provisions');
    assert.ok(gableRun, 'the touched row has its own run');
    const eligibleIds = inputIds(figure.construction);
    assert.equal(eligibleIds.length, 5, 'eligible spend rests on the five untouched rows');
    assert.ok(!eligibleIds.includes(gableRun!.id), 'the row the records show was touched is not eligible spend');
    const reconciliation = result.ops.find((op) => op.op === 'reconciliation.settled');
    assert.ok(reconciliation && reconciliation.op === 'reconciliation.settled');
    if (reconciliation?.op !== 'reconciliation.settled') return;
    const difference = reconciliation.differences[0]!;
    assert.equal(difference.amount, 100, 'the difference is the spend on every row the records show was touched');
    const differenceIds = inputIds(difference.construction);
    assert.equal(differenceIds.length, 4, 'four touched rows, four runs');
    assert.ok(differenceIds.includes(gableRun!.id), 'the difference cites the touched row\'s run');
    assert.ok(differenceIds.every((id) => !eligibleIds.includes(id)), 'no run is counted in both figures');
    assert.equal(Number(figures.get('eligible-spend')) + difference.amount, figures.get('spend'), 'the two add up to the total spend');
  });

  // Review 4: the recovery-effort receiving kind owes the same negative the others have.
  test('a carried row that cites no enrichment record stops the stage', () => {
    const policy = stageConfigs.E16!.s2!.measure!;
    const material = scenarioOf('E16').material.map((item) => ({id: item.id, title: item.title, text: item.text}));
    for (const part of ['usable', 'touched'] as const) {
      const carried = new Map([
        ['usable', {as: 'usable', from: 's1', take: {kind: 'rows' as const, dispositions: ['send']}, items: part === 'usable' ? [{itemId: 'Harbourline Kitchens', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'not-an-enrichment-run'}]}] : [{itemId: 'Fenwick Frozen Foods', value: 'hold', receipts: [{sourceId: 'enrichment-run', recordId: runsOf('Fenwick Frozen Foods')}]}]}],
        ['touched', {as: 'touched', from: 's1', take: {kind: 'rows' as const, dispositions: ['hold']}, items: part === 'touched' ? [{itemId: 'Fenwick Frozen Foods', value: 'hold', receipts: [{sourceId: 'tenant', recordId: 'not-an-enrichment-run'}]}] : [{itemId: 'Fenwick Frozen Foods', value: 'hold', receipts: [{sourceId: 'enrichment-run', recordId: runsOf('Fenwick Frozen Foods')}]}]}],
      ]);
      assert.throws(
        () => measureStage({policy, carried, stageId: 'E16.s2', tenant: source, tenantId: tenant.tenantId, material}),
        /cites 0 enrichment-run records among its receipts; the measure works on exactly one/,
        part + ' items must cite exactly one enrichment record',
      );
    }
  });

  // Confirm review N1: with nothing touched there is no difference, so there is no owner to name.
  // Untouched rows whose runs name different owners must not stop the stage over a difference it
  // never emits.
  test('with nothing touched, the stage names no owner for a difference it does not emit', () => {
    const policy = stageConfigs.E16!.s2!.measure!;
    assert.ok(policy.kind === 'recovery-effort');
    const material = scenarioOf('E16').material.map((item) => ({id: item.id, title: item.title, text: item.text}));
    const names = ['Harbourline Kitchens', 'Northline Fabrication'];
    const runs = names.map((name) => source.enrichmentRuns(tenant.tenantId).find((run) => run.id === runsOf(name))!);
    assert.notEqual(runs[0]!.ownerUserId, runs[1]!.ownerUserId, 'the two runs name different owners');
    const activity = collection(source, tenant.tenantId, policy.effort.object);
    assert.ok(runs.every((run) => !activity.some((entry) => entry[policy.effort.accountField] === run.accountId)), 'neither row was touched');
    const carried = new Map([
      ['usable', {as: 'usable', from: 's1', take: {kind: 'rows' as const, dispositions: ['send']}, items: names.map((name) => ({itemId: name, value: 'send', receipts: [{sourceId: 'enrichment-run', recordId: runsOf(name)}]}))}],
      ['touched', {as: 'touched', from: 's1', take: {kind: 'rows' as const, dispositions: ['hold']}, items: []}],
    ]);
    const result = measureStage({policy, carried, stageId: 'E16.s2', tenant: source, tenantId: tenant.tenantId, material});
    assert.deepEqual(result.reconciliation?.differences, [], 'a difference of 0 is not one');
    const figures = new Map(result.figures.map((figure) => [figure.key, figure.value]));
    assert.equal(figures.get('spend'), runs.reduce((total, run) => total + run.costUsd, 0));
    assert.equal(figures.get('eligible-spend'), figures.get('spend'), 'every carried row is untouched spend');
  });

  // Review 9: no figure becomes 0 when it is missing. A measure that settles no replacement cost
  // leaves the field to the operator rather than recording a cost of 0.
  test('the gap branch asks the operator when a figure is missing', () => {
    const session = {
      plans: new Map(),
      measures: new Map([['E16.s2', {
        stageId: 'E16.s2',
        figures: [{key: 'spend', label: 'Spend on the carried rows', value: 225, construction: []}],
        population: [{role: 'usable', items: []}, {role: 'touched', items: [{itemId: 'run-1', label: 'Fenwick Frozen Foods'}]}],
      }]]),
    } as unknown as JobSession;
    assert.equal(wave2Finding('recovery-branch', session, 'E16.s2'), null, 'the branch needs the cost figure');
    assert.equal(wave2Finding('recovery-evidence', session, 'E16.s2'), null, 'the evidence needs the cost figure');
  });

  test('with no untouched row left, the branch is a real sourcing gap and names its cost', async () => {
    const wide = JSON.parse(JSON.stringify(stageConfigs)) as StageConfigs;
    wide.E16!.s2!.carry = [
      {as: 'usable', from: 's1', take: {kind: 'rows', dispositions: ['hold']}},
      {as: 'touched', from: 's1', take: {kind: 'rows', dispositions: ['send', 'missed-work']}},
    ];
    // The truth is the run the config declares, so this run is held to the job's own done-when
    // rather than to that truth: it ends done with every criterion met, and the branch it records
    // is the gap branch.
    const result = await runW2('E16', {}, wide);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended' && ended.outcome === 'done', String(result.reason));
    if (ended?.op !== 'job.ended') return;
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const branch = recorded.find((value) => value.field === 'usable work or a real sourcing gap');
    assert.equal(branch?.value, 'a real sourcing gap: no untouched eligible account is left in the cohort, and a replacement list costs 300.');
    const evidence = recorded.find((value) => value.field === 'the untouched eligible accounts or the gap and cost figures');
    assert.equal(evidence?.value, 'The gap and cost figures: 225 spent on the cohort, 300 for a replacement list.');
  });
});

describe('N14 · Coordinate shared European coverage', () => {
  test('the plan adds up and the measure totals it against the pool', async () => {
    const result = await runW2('N14', {scenario: {stepId: 'covers', scenario: 1}});
    assertDone('N14', result);
    const figures = new Map(result.ops.filter((op) => op.op === 'figure.settled').map((op) => [op.op === 'figure.settled' ? op.key : '', op.op === 'figure.settled' ? op.value : 0]));
    assert.equal(figures.get('plan-total'), 108, 'the carried steps total the plan');
    assert.equal(figures.get('pool-total'), 84, 'the shared staffing pool counted once');
    const recorded = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const shared = recorded.find((value) => value.field === 'the shared portion');
    assert.equal(shared?.value, 'The shared portion: Ingrid Marchand is counted in Germany and Netherlands — 24 of the 108 the plan totals is counted twice; the shared staffing pool holds 84.');
  });

  test('the double count is a difference the regional lead owns', async () => {
    const result = await runW2('N14', {scenario: {stepId: 'covers', scenario: 1}});
    const reconciliation = result.ops.find((op) => op.op === 'reconciliation.settled');
    assert.ok(reconciliation && reconciliation.op === 'reconciliation.settled');
    if (reconciliation?.op !== 'reconciliation.settled') return;
    assert.equal(reconciliation.left.key, 'plan-total');
    assert.equal(reconciliation.right.key, 'pool-total');
    assert.equal(reconciliation.differences.length, 1);
    const difference = reconciliation.differences[0]!;
    assert.equal(difference.amount, 24, 'the quota counted once more than the pool holds');
    assert.equal(difference.owner, 'Hassan Petrov, the regional lead');
    assert.equal(difference.cause, 'Ingrid Marchand is counted as dedicated capacity in Germany and Netherlands, and the plan counts their quota in each.');
    // The carried steps are the plan's own contributions, each citing the coverage rule it came from.
    const carried = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'allocation');
    assert.ok(carried && carried.op === 'stage.carried');
    if (carried?.op !== 'stage.carried') return;
    assert.deepEqual(carried.items.map((item) => item.itemId), ['quota-germany-0', 'shared-slot-germany', 'shared-slot-netherlands', 'quota-france-0']);
    assert.deepEqual(carried.items.map((item) => item.value), [30, 24, 24, 30], 'each step carries its baseline value');
  });

  test('the lead answer recalculates the allocation and the total', async () => {
    const result = await runW2('N14', {scenario: {stepId: 'covers', scenario: 1}});
    const recalculated = result.ops.find((op) => op.op === 'scenario.recalculated');
    assert.ok(recalculated && recalculated.op === 'scenario.recalculated');
    if (recalculated?.op !== 'scenario.recalculated') return;
    const byId = new Map(recalculated.steps.map((step) => [step.stepId, step]));
    assert.equal(byId.get('covers')!.scenario, 1, 'the lead says the shared rep covers one country');
    assert.equal(byId.get('capacity-germany')!.baseline, 54);
    assert.equal(byId.get('capacity-germany')!.scenario, 42);
    assert.equal(byId.get('total')!.baseline, 108);
    assert.equal(byId.get('total')!.scenario, 84);
    assert.equal(byId.get('total')!.gap, -24);
  });

  // Review 3: the extra-territory count comes from the carried coverage rules, so the step cites
  // the rules it is built from rather than a constant the engine placed.
  // Review 10: the construction names people, not seat ids.
  test('the plan step labels name the people the seats hold', async () => {
    const result = await runW2('N14', {scenario: {stepId: 'covers', scenario: 1}});
    const set = result.ops.find((op) => op.op === 'scenario.set');
    assert.ok(set && set.op === 'scenario.set');
    if (set?.op !== 'scenario.set') return;
    const labels = set.steps.map((step) => step.label).join(' | ');
    assert.ok(labels.includes('Ingrid Marchand'), 'the shared rep is named');
    assert.ok(labels.includes('Anke Roth') && labels.includes('Luc Bernard'), 'the dedicated reps are named');
    assert.ok(!/seat-\d+/.test(labels), 'no step names a person by their seat id');
  });

  test('the double count cites each coverage rule it is built from', async () => {
    const result = await runW2('N14', {scenario: {stepId: 'covers', scenario: 1}});
    const reconciliation = result.ops.find((op) => op.op === 'reconciliation.settled');
    assert.ok(reconciliation && reconciliation.op === 'reconciliation.settled');
    if (reconciliation?.op !== 'reconciliation.settled') return;
    const difference = reconciliation.differences[0]!;
    assert.equal(difference.amount, 24);
    const rules = source.coverageRules(tenant.tenantId).filter((rule) => rule.region === 'Germany' || rule.region === 'Netherlands');
    const byUser = new Map<string, typeof rules>();
    for (const rule of rules) byUser.set(rule.coveredByUserId, [...(byUser.get(rule.coveredByUserId) ?? []), rule]);
    const shared = [...byUser.values()].filter((entries) => entries.length > 1)[0] ?? [];
    assert.equal(shared.length, 2, 'the shared rep holds two of the carried rules');
    const cited = new Set(difference.construction.flatMap((step) => step.receipts.flatMap((receipt) => (receipt.sourceId === 'coverage-rule' && receipt.recordId ? [receipt.recordId] : []))));
    for (const rule of shared) assert.ok(cited.has(rule.id), 'the difference cites the coverage rule for ' + rule.region);
    const extra = difference.construction.find((step) => step.stepId === 'extra');
    assert.ok(extra, 'the extra-territory count is a step of the difference');
    assert.notEqual(extra!.op, 'constant', 'it is built from the rules, not placed as a constant');
  });

  // Review 7: the cause is worded from the carried rules, so it names the territories the records
  // name rather than a sentence the config wrote before the job ran.
  test('the cause names the territories the coverage rules name', () => {
    const builder = new TenantBuilder('tenant-n14-mini', mulberry32(hashSeed('n14-mini')));
    const shared = placeUser(builder, {name: 'Sofia Alvarez', role: 'ae', region: 'emea'});
    const other = placeUser(builder, {name: 'Piotr Nowak', role: 'ae', region: 'emea'});
    builder.seat({userId: shared.id, region: 'emea', role: 'ae', status: 'filled', occupied: true, monthlyQuota: 24, startsAt: iso(at(-400, 9)), rampCurveId: null, requisitionId: null});
    builder.seat({userId: other.id, region: 'emea', role: 'ae', status: 'filled', occupied: true, monthlyQuota: 30, startsAt: iso(at(-400, 9)), rampCurveId: null, requisitionId: null});
    const spain = builder.coverageRule({region: 'Spain', coveredByUserId: shared.id, effectiveFrom: '2026-01-01'});
    const portugal = builder.coverageRule({region: 'Portugal', coveredByUserId: shared.id, effectiveFrom: '2026-01-01'});
    builder.coverageRule({region: 'Italy', coveredByUserId: other.id, effectiveFrom: '2026-01-01'});
    builder.capacityPlan({name: 'Iberian coverage plan', approvedByUserId: other.id, approvedAt: iso(at(-30, 9))});
    const mini = createTenantSource(builder.tenant('n14-mini'));
    const policy = stageConfigs.N14!.s2!.measure!;
    const items = [spain, portugal, undefined].slice(0, 2).map((rule, at) => ({
      itemId: 'capacity-' + at,
      value: at === 0 ? 30 : 24,
      receipts: [{sourceId: 'coverage-rule', recordId: rule!.id, field: 'region'}],
    }));
    items.push({itemId: 'capacity-italy', value: 30, receipts: [{sourceId: 'coverage-rule', recordId: builder.coverageRules.find((rule) => rule.region === 'Italy')!.id, field: 'region'}]});
    const carried = new Map([
      ['allocation', {as: 'allocation', from: 's1', take: {kind: 'steps' as const, stepIds: items.map((item) => item.itemId)}, items}],
    ]);
    const result = measureStage({policy, carried, stageId: 'N14.s2', tenant: mini, tenantId: 'tenant-n14-mini', material: [{id: 'm', title: 'The proposed allocation', text: 'territory,plan\nSpain,Iberian coverage plan\nPortugal,Iberian coverage plan\nItaly,Iberian coverage plan\n'}]});
    const difference = result.reconciliation!.differences[0]!;
    assert.match(String(difference.cause), /Sofia Alvarez/, 'the cause names the shared rep');
    assert.match(String(difference.cause), /Spain/, 'the cause names one territory the rules name');
    assert.match(String(difference.cause), /Portugal/, 'the cause names the other');
    assert.ok(!String(difference.cause).includes('Germany'), 'the cause is not the sentence the config wrote');
  });

  test('a carried step that cites no record of its object stops the stage', () => {
    const policy = stageConfigs.N14!.s2!.measure!;
    const carried = new Map([
      ['allocation', {
        as: 'allocation', from: 's1', take: {kind: 'steps' as const, stepIds: ['quota-germany-0']},
        items: [{itemId: 'quota-germany-0', value: 30, receipts: [{sourceId: 'seat', recordId: 'not-a-coverage-rule'}]}],
      }],
    ]);
    assert.throws(
      () => measureStage({policy, carried, stageId: 'N14.s2', tenant: source, tenantId: tenant.tenantId, material: scenarioOf('N14').material.map((item) => ({id: item.id, title: item.title, text: item.text}))}),
      /cites 0 coverage-rule records among its receipts; the measure works on exactly one/,
    );
  });
});
