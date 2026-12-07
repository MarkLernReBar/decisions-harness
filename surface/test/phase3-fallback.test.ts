// The engines stop rather than default (review F1/F3/F4/F6 and fix 4). Each case here drove a
// lenient read before the fix: a missing amount read as 0, a zero denominator read as 0, a role
// with no user read as an owner, a period that names no place read as the first, a curve that is
// absent read as nothing, and a receipt that named a record other than the one read. Each test
// either stops the stage with its reason, or proves the receipt cites the record actually read.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {StageConfigs, type FigureRule, type MeasurePolicy, type PlanPolicy} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {EnrichmentRun} from '../server/tenant/model.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {buildFigure, measureStage} from '../server/engines/measure.ts';
import {planStage} from '../server/engines/plan.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const scenarioOf = (jobId: string) => tenant.scenarios.find((scenario) => scenario.jobId === jobId)!;
const materialOf = (jobId: string) => scenarioOf(jobId).material.map((item) => ({id: item.id, title: item.title, text: item.text}));
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe('an engine stops rather than defaulting (fix 4)', () => {
  test('a record with no amount stops the figure (a missing amount is not 0)', () => {
    const policy = clone(configs.T09!.s1!.measure! as MeasurePolicy);
    assert.equal(policy.kind, 'operational-total');
    const rule = (policy as Extract<MeasurePolicy, {kind: 'operational-total'}>).total as FigureRule;
    assert.throws(
      () => buildFigure(rule, [{id: 'opp-no-amount', tenantId: tenant.tenantId, name: 'No amount'} as never], source, tenant.tenantId),
      /Operational total opp-no-amount value undefined is not a number/,
    );
  });

  test('a zero denominator stops the ratio (it does not read as 0)', () => {
    const policy = clone(configs.T09!.s1!.measure! as MeasurePolicy) as Extract<MeasurePolicy, {kind: 'operational-total'}>;
    policy.tolerance.denominator.records.where = [{field: 'stage', values: ['no-such-stage']}];
    assert.throws(
      () => measureStage({policy, stageId: 'T09.s1', tenant: source, tenantId: tenant.tenantId, material: materialOf('T09')}),
      /divides by zero/,
    );
  });

  test('a difference whose record names no owner who is a user stops the stage', () => {
    const policy = clone(configs.T09!.s1!.measure! as MeasurePolicy) as Extract<MeasurePolicy, {kind: 'operational-total'}>;
    policy.total.records.owner = {field: 'noSuchOwnerField', role: 'the deal owner'};
    assert.throws(
      () => measureStage({policy, stageId: 'T09.s1', tenant: source, tenantId: tenant.tenantId, material: materialOf('T09')}),
      /names no owner who is a user in the tenant/,
    );
  });

  test('a period label that names no place in the horizon stops the plan', () => {
    const policy = clone(configs.N04!.s1!.plan! as PlanPolicy) as Extract<PlanPolicy, {kind: 'delayed-hire'}>;
    policy.periods = ['Q1'];
    assert.throws(
      () => planStage({policy, tenant: source, tenantId: tenant.tenantId, request: scenarioOf('N04').request, jobId: 'N04', material: materialOf('N04')}),
      /names no place in the plan horizon/,
    );
  });

  test('a seat whose curve is absent and a policy table with no record stops the plan', () => {
    const bare = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const seat = bare.seats.find((candidate) => candidate.id === 'seat-00001')!;
    seat.rampCurveId = null;
    bare.rampCurves.length = 0;
    const bareSource = createTenantSource(bare);
    assert.throws(
      () => planStage({policy: configs.N04!.s1!.plan! as PlanPolicy, tenant: bareSource, tenantId: bare.tenantId, request: scenarioOf('N04').request, jobId: 'N04', material: materialOf('N04')}),
      /ramp-curve records; it needs exactly one/,
    );
  });

  test('an approved plan with no line for a period stops the plan (F1: no borrowing another period)', () => {
    const broken = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const line = broken.capacityPlanLines.find((candidate) => candidate.period === 'Feb' && candidate.planStatus === 'approved')!;
    line.period = 'Smarch';
    const brokenSource = createTenantSource(broken);
    assert.throws(
      () => planStage({policy: configs.N10!.s2!.plan! as PlanPolicy, tenant: brokenSource, tenantId: broken.tenantId, request: scenarioOf('N10').request, jobId: 'N10', material: materialOf('N10')}),
      /approved plan holds 0 Feb line\(s\)/,
    );
  });

  test('the ramp receipt cites the seat\'s own curve, not the policy table', () => {
    const seat = tenant.seats.find((candidate) => candidate.id === 'seat-00001')!;
    const built = planStage({policy: configs.N04!.s1!.plan! as PlanPolicy, tenant: source, tenantId: tenant.tenantId, request: scenarioOf('N04').request, jobId: 'N04', material: materialOf('N04')});
    const rampInputs = built.templates.filter((template) => template.op === 'input' && template.stepId.startsWith('ramp'));
    assert.ok(rampInputs.length >= 1, 'the ramp has input steps');
    for (const step of rampInputs) {
      assert.ok(step.receipts.some((receipt) => receipt.sourceId === 'ramp-curve' && receipt.recordId === seat.rampCurveId), 'the ramp cites ' + String(seat.rampCurveId) + ': ' + JSON.stringify(step.receipts));
    }
  });

  test('N10\'s rebuild cites each seat\'s own curve', () => {
    const built = planStage({policy: configs.N10!.s2!.plan! as PlanPolicy, tenant: source, tenantId: tenant.tenantId, request: scenarioOf('N10').request, jobId: 'N10', material: materialOf('N10')});
    const seats = tenant.seats.filter((seat) => ['seat-00002', 'seat-00003', 'seat-00004'].includes(seat.id));
    for (const step of built.templates.filter((template) => template.op === 'input' && template.stepId.startsWith('ramp-'))) {
      const recorded = step.receipts.find((receipt) => receipt.sourceId === 'ramp-curve');
      assert.ok(recorded && seats.some((seat) => seat.rampCurveId === recorded.recordId), 'a ramp step cites a seat curve: ' + JSON.stringify(step.receipts));
    }
  });
});

// Batch D2: the new measure and plan kinds stop rather than defaulting too. Each guard was driven
// by a lenient read before it was written: a matched key no record holds read as a false match, a
// run pointing nowhere read as one more spend, an empty campaign read as a clean figure, a curve
// with no record read as nothing, and a cost with no number read as 0.
describe('the D2 engines stop rather than defaulting (fix 4)', () => {
  const broken = () => {
    const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    return {built, source: createTenantSource(built)};
  };

  test('a matched key no account holds stops the enrichment-quality stage', () => {
    const {built, source: brokenSource} = broken();
    const run = built.enrichmentRuns.find((candidate) => candidate.cohort === 'q4-inbound')!;
    run.matchKey = 'a-domain-no-account-holds.example';
    assert.throws(
      () => measureStage({policy: configs.A12!.s1!.measure! as MeasurePolicy, stageId: 'A12.s1', tenant: brokenSource, tenantId: built.tenantId, material: materialOf('A12')}),
      /which no account holds/,
    );
  });

  test('a contract with no credit count stops the cost figure (a missing amount is not 0)', () => {
    const {built, source: brokenSource} = broken();
    built.enrichmentContracts[0]!.usedCredits = Number.NaN;
    assert.throws(
      () => measureStage({policy: configs.A12!.s1!.measure! as MeasurePolicy, stageId: 'A12.s1', tenant: brokenSource, tenantId: built.tenantId, material: materialOf('A12')}),
      /is not a number/,
    );
  });

  test('a run naming no account in the tenant stops the enrichment-spend stage', () => {
    const {built, source: brokenSource} = broken();
    const run = built.enrichmentRuns.find((candidate) => candidate.cohort === 'q3-growth')!;
    run.accountId = 'acct-does-not-exist';
    assert.throws(
      () => measureStage({policy: configs.E13!.s1!.measure! as MeasurePolicy, stageId: 'E13.s1', tenant: brokenSource, tenantId: built.tenantId, material: materialOf('E13')}),
      /which the tenant does not hold/,
    );
  });

  test('a reported deal that is neither campaign-sourced nor in a named bucket stops the stage (fix 1)', () => {
    const {built, source: brokenSource} = broken();
    // The deal was created after the enrolment and the account is not a customer, so its source
    // alone settles it. With an origin the campaign does not claim, nothing places it in a bucket
    // the job names, so the stage stops rather than leave the buckets short of the gap.
    const deal = built.opportunities.find((candidate) => candidate.name === 'Basalt expansion')!;
    deal.source = 'salesforce';
    assert.throws(
      () => measureStage({policy: configs.T04!.s1!.measure! as MeasurePolicy, stageId: 'T04.s1', tenant: brokenSource, tenantId: built.tenantId, material: materialOf('T04')}),
      /neither campaign-sourced nor in a bucket/,
    );
  });

  test('a campaign with no membership records stops the contribution stage', () => {
    const {built, source: brokenSource} = broken();
    built.campaignMemberships.length = 0;
    assert.throws(
      () => measureStage({policy: configs.T04!.s1!.measure! as MeasurePolicy, stageId: 'T04.s1', tenant: brokenSource, tenantId: built.tenantId, material: materialOf('T04')}),
      /no campaign the membership records hold/,
    );
  });

  test('a ramp table with no cohort record stops the plan', () => {
    const {built, source: brokenSource} = broken();
    built.cohortAttainments.length = 0;
    assert.throws(
      () => planStage({policy: configs.N11!.s1!.plan! as PlanPolicy, tenant: brokenSource, tenantId: built.tenantId, request: scenarioOf('N11').request, jobId: 'N11', material: materialOf('N11')}),
      /cohort-attainment records; it needs exactly one/,
    );
  });
});

// Batch D2's fan-out rule: every read is scoped by the job, so a record another batch adds to the
// same collection cannot stop or change the job. N11's cohort reads join the request's cohort
// export by its `cohort` column.
describe('batch D2 reads are scoped by the job (fan-out rule)', () => {
  test('N11 still reads its own cohort when another cohort-attainment record is in the tenant (fix 2)', () => {
    const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const source = createTenantSource(built);
    const mine = built.cohortAttainments.find((candidate) => candidate.cohort === '2025 H2 mid-market cohort')!;
    // Another batch's cohort record, appended after N11's own.
    built.cohortAttainments.push({...mine, id: 'catt-other', cohort: '2026 H1 enterprise cohort'});
    const scenario = built.scenarios.find((entry) => entry.jobId === 'N11')!;
    const material = scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}));
    const recalculated = planStage({policy: configs.N11!.s1!.plan! as PlanPolicy, tenant: source, tenantId: built.tenantId, request: scenario.request, jobId: 'N11', material});
    const quota = recalculated.steps.find((step) => step.stepId === 'quota')!;
    assert.equal(quota.baseline, 100, 'the quota is read from N11\'s own cohort');
  });
});

// Batch D2's group rule: the first record does not settle a group. Every record must name the same
// owner, and state the same cause where a cause field is read; a second membership for one account
// is refused rather than overwriting the first.
describe('batch D2 does not let the first record settle a group (rule 3)', () => {
  test('a second campaign membership for one account stops the contribution stage (fix 3)', () => {
    const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const source = createTenantSource(built);
    const first = built.campaignMemberships.find((membership) => membership.campaign === 'spring-webinar')!;
    built.campaignMemberships.push({...first, id: 'cmem-other'});
    assert.throws(
      () => measureStage({policy: configs.T04!.s1!.measure! as MeasurePolicy, stageId: 'T04.s1', tenant: source, tenantId: built.tenantId, material: materialOf('T04')}),
      /more than one membership for account/,
    );
  });

  test('false matches whose records state different causes stop the stage (fix 3)', () => {
    const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const source = createTenantSource(built);
    const falseRuns = built.enrichmentRuns.filter((run) => run.cohort === 'q4-inbound' && run.matchKey === 'shared.example');
    assert.equal(falseRuns.length, 2, 'the scenario plants two false matches');
    // The field the config reads as the cause is real; two records with different values must not
    // let the first settle the group. (provider is a real run field.)
    falseRuns[0]!.provider = 'clearbit';
    falseRuns[1]!.provider = 'apollo';
    const policy = clone(configs.A12!.s1!.measure! as MeasurePolicy) as Extract<MeasurePolicy, {kind: 'enrichment-quality'}>;
    policy.differences.causeField = 'provider';
    assert.throws(
      () => measureStage({policy, stageId: 'A12.s1', tenant: source, tenantId: built.tenantId, material: materialOf('A12')}),
      /state different causes/,
    );
  });

  test('false matches owned by different people stop the stage (fix 3)', () => {
    const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const source = createTenantSource(built);
    const falseRuns = built.enrichmentRuns.filter((run) => run.cohort === 'q4-inbound' && run.matchKey === 'shared.example');
    const other = built.users.find((user) => user.role === 'ops' && user.name !== 'Asha Benjamin')!;
    falseRuns[1]!.ownerUserId = other.id;
    assert.throws(
      () => measureStage({policy: configs.A12!.s1!.measure! as MeasurePolicy, stageId: 'A12.s1', tenant: source, tenantId: built.tenantId, material: materialOf('A12')}),
      /owners differ/,
    );
  });
});

// Batch D2's rule-8 guard: the clause of the job's own words must be read, not restated as a
// config literal. T13's views take their filters from the signed rule record and cite it.
describe('batch D2 reads the clause its words name (rule 8)', () => {
  test('T13 cites the signed rule and stops when a config filter disagrees (fix 4b)', () => {
    const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const source = createTenantSource(built);
    const scenario = built.scenarios.find((entry) => entry.jobId === 'T13')!;
    const material = scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}));
    const policy = clone(configs.T13!.s1!.measure! as MeasurePolicy);
    const result = measureStage({policy, stageId: 'T13.s1', tenant: source, tenantId: built.tenantId, material});
    for (const figure of result.figures) {
      assert.ok(figure.construction.at(-1)!.receipts.some((receipt) => receipt.sourceId === 'rulings'), 'the ' + figure.key + ' construction cites the signed rule');
    }
    // A config filter that selects a different population than the rule's class stops the stage.
    const view = (policy as Extract<MeasurePolicy, {kind: 'view-figures'}>).views[0]!;
    view.rule.records.where = [{field: 'stage', values: ['proposal']}];
    assert.throws(
      () => measureStage({policy, stageId: 'T13.s1', tenant: source, tenantId: built.tenantId, material}),
      /must agree/,
    );
  });
});

// A run the provider could not match leaves its key empty; a matched run states the key it matched
// on. An empty key on a matched run is refused rather than read as a key.
describe('an enrichment run states its key only when it matched (fix 7)', () => {
  test('a matched run with an empty key is refused, an unmatched one is allowed', () => {
    const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const matched = built.enrichmentRuns.find((run) => run.matched)!;
    const unmatched = built.enrichmentRuns.find((run) => !run.matched)!;
    assert.ok(EnrichmentRun.safeParse({...matched, matchKey: ''}).success === false, 'a matched run needs its key');
    assert.ok(EnrichmentRun.safeParse({...unmatched, matchKey: ''}).success, 'an unmatched run holds no key');
  });
});
