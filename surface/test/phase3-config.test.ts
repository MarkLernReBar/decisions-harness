// Phase 3 stage configuration: a measure policy and a plan policy are typed, one kind per
// library job, and are refused on a stage of any other shape (ADR 0012). The vocabulary a
// policy is written in is the tenant's own, and no policy carries a run value: it names a
// collection, a column and a rule, and the engine reads the records.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {MEASURE_OBJECTS, MeasurePolicy, PlanPolicy, StageConfig} from '../src/contracts/stage-config.ts';
import * as tenantModel from '../server/tenant/model.ts';

const figure = (key: string, object: string, amount: string | undefined, extra: object = {}) => ({
  key, label: key, records: {object, ...(amount === undefined ? {} : {amount}), asOf: 'tenant', ...extra},
});

const MEASURES: Record<string, unknown> = {
  'operating-book': {
    kind: 'operating-book', asOf: 'tenant',
    left: figure('book', 'opportunity', 'amount', {where: [{field: 'stage', values: ['closed-won']}], owner: {field: 'ownerUserId', role: 'deal owner'}}),
    right: figure('close', 'finance-close-line', 'amount', {owner: {field: 'ownerUserId', role: 'controller'}}),
    reconcile: {left: 'book', right: 'close', label: 'Operating book less Finance close', join: [{left: 'name', right: 'normalizedOpportunityName'}]},
    differences: {kinds: ['data-error', 'definition', 'movement'], causeField: 'differenceCause', questionField: 'openQuestion', classify: 'decision',
      owners: [{kind: 'data-error', role: 'deal owner'}, {kind: 'definition', role: 'controller'}, {kind: 'movement', role: 'controller'}]},
  },
  'published-figure': {
    kind: 'published-figure',
    published: figure('published', 'published-figure', 'value'),
    recomputed: figure('recomputed', 'opportunity', 'amount', {where: [{field: 'stage', values: ['closed-won']}]}),
    signedMeasure: {object: 'opportunity', field: 'amount'},
    definition: figure('definition', 'opportunity', 'amount', {where: [{field: 'open', values: [true]}]}),
    branches: {reproducible: 'reproducible', quantified: 'difference quantified'},
    differences: {kinds: ['definition', 'movement'], causeField: 'definition', classify: 'records', owners: [{kind: 'definition', role: 'controller'}]},
  },
  'operational-total': {
    kind: 'operational-total',
    total: figure('total', 'opportunity', 'amount', {owner: {field: 'ownerUserId', role: 'deal owner'}}),
    settled: figure('settled', 'opportunity', 'amount', {where: [{field: 'stage', values: ['closed-won']}]}),
    unresolved: figure('unresolved', 'opportunity', 'amount', {where: [{field: 'open', values: [true]}]}),
    tolerance: {key: 'tolerance', label: 'Tolerance', unit: 'share', numerator: figure('unresolved', 'opportunity', 'amount', {where: [{field: 'open', values: [true]}]}), denominator: figure('total', 'opportunity', 'amount')},
    reconcile: {left: 'total', right: 'settled', label: 'Total less settled', join: [{left: 'id', right: 'id'}]},
    differences: {kinds: ['movement'], questionField: 'openQuestion', classify: 'join', bySide: {leftOnly: 'movement'}, owners: [{kind: 'movement', role: 'deal owner'}]},
  },
  'cohort-scorecard': {
    kind: 'cohort-scorecard',
    denominator: figure('denominator', 'build-log', undefined),
    negativeCases: figure('negative', 'build-log', undefined, {where: [{field: 'outcome', values: ['failed', 'skipped']}]}),
    uncertainAttribution: figure('uncertain', 'activity', undefined, {where: [{field: 'replyKind', values: ['automatic']}]}),
    reported: figure('reported', 'activity', undefined),
    honest: figure('honest', 'activity', undefined, {where: [{field: 'replyKind', values: ['human']}]}),
    reconcile: {left: 'reported', right: 'honest', label: 'Reported less honest', join: [{left: 'id', right: 'id'}]},
    differences: [
      {differenceId: 'automatic-replies', label: 'Automatic replies counted as replies', records: {object: 'activity', asOf: 'tenant', where: [{field: 'replyKind', values: ['automatic']}], owner: {field: 'whoUserId', role: 'RevOps'}}, questionField: 'detail', ownerRole: 'RevOps'},
      {differenceId: 'booked-not-held', label: 'Meetings booked but not held', records: {object: 'activity', asOf: 'tenant', where: [{field: 'meetingOutcome', values: ['booked']}], owner: {field: 'whoUserId', role: 'RevOps'}}, kind: 'movement', ownerRole: 'RevOps'},
      {differenceId: 'already-in-play', label: 'Opportunities already in play', records: {object: 'opportunity', asOf: 'tenant', owner: {field: 'ownerUserId', role: 'Finance'}}, openQuestion: 'Was this opportunity already in play before the outreach?', ownerRole: 'Finance'},
    ],
    replies: {human: ['replyKind'], automatic: ['autoSubmitted']},
    meetings: {booked: ['meetingOutcome'], held: ['meetingOutcome']},
    inPlay: {object: 'opportunity', createdAtField: 'createdAt', before: 'builtAt'},
  },
  'capacity-model': {
    kind: 'capacity-model',
    model: figure('model', 'seat', 'monthlyQuota', {where: [{field: 'status', values: ['filled']}]}),
    approved: figure('approved', 'capacity-plan-line', 'amount'),
    reconcile: {left: 'model', right: 'approved', label: 'Model less approved plan', join: [{left: 'region', right: 'region'}]},
    differences: {kinds: ['movement'], classify: 'records', owners: [{kind: 'movement', role: 'sales leader'}]},
    seats: {status: 'status', occupied: 'occupied', requisition: 'requisitionId'},
  },
  // Batch D2's measure kinds.
  'view-figures': {
    kind: 'view-figures',
    views: [{rule: figure('one', 'opportunity', 'amount')}, {rule: figure('two', 'reporting-booking', 'amount')}],
  },
  'enrichment-quality': {
    kind: 'enrichment-quality',
    runs: {object: 'enrichment-run', asOf: 'tenant', owner: {field: 'ownerUserId'}},
    matchedField: 'matched',
    matchKeyField: 'matchKey',
    accounts: {object: 'account', domainField: 'domain'},
    contracts: {object: 'enrichment-contract', asOf: 'tenant'},
    usedCreditsField: 'usedCredits',
    unitCostField: 'unitCostUsd',
    figures: {volume: {key: 'volume', label: 'Volume'}, matched: {key: 'matched', label: 'Matched'}, reliable: {key: 'reliable', label: 'Reliable'}, cost: {key: 'cost', label: 'Cost'}},
    differenceId: 'false-matches',
    differences: {kinds: ['data-error'], classify: 'join', bySide: {matched: 'data-error'}, openQuestion: 'Which unit matched?', owners: [{kind: 'data-error', role: 'the enrichment owner'}]},
  },
  'enrichment-spend': {
    kind: 'enrichment-spend',
    runs: {object: 'enrichment-run', asOf: 'tenant', owner: {field: 'ownerUserId'}},
    costField: 'costUsd',
    usedAtField: 'lastUsedAt',
    addedFieldsField: 'addedFields',
    accounts: {object: 'account', statusField: 'status', excludedStatuses: ['former customer'], doNotContactField: 'doNotContact'},
    figures: {spend: {key: 'spend', label: 'Spend'}, usableSpend: {key: 'usable-spend', label: 'Earned'}, usable: {key: 'usable', label: 'Usable'}, costPerUsable: {key: 'cost-per-usable', label: 'Cost per usable'}},
    differences: [{differenceId: 'abandoned', label: 'Abandoned refreshes', condition: 'abandoned-refresh', openQuestion: 'Still scheduled?', ownerRole: 'the growth engineer'}],
  },
  'campaign-contribution': {
    kind: 'campaign-contribution',
    campaign: {object: 'campaign-membership', campaignField: 'campaign', accountField: 'accountId', enrolledField: 'enrolledAt', table: {key: 'campaign', match: 'campaign'}},
    opportunity: {object: 'opportunity', amountField: 'amount', accountField: 'accountId', sourceField: 'source', createdAtField: 'createdAt', ownerField: 'ownerUserId'},
    accounts: {object: 'account', statusField: 'status', customerValues: ['customer']},
    calls: {object: 'call-recording', accountField: 'accountId', occurredAtField: 'occurredAt'},
    origins: ['webinar'],
    defaultedSources: ['import'],
    figures: {reported: {key: 'reported', label: 'Reported'}, defensible: {key: 'defensible', label: 'Defensible'}},
    differences: [{differenceId: 'prior', label: 'Prior relationship', condition: 'prior-relationship', openQuestion: 'Was it already in play?', ownerRole: 'the campaign owner'}],
  },
};

const PLANS: Record<string, unknown> = {
  'delayed-hire': {
    kind: 'delayed-hire',
    quota: {stepId: 'quota', label: 'Monthly capacity at full ramp', baseline: 'records', scenario: 'records', from: {object: 'seat', field: 'monthlyQuota'}},
    start: {stepId: 'start', label: 'Start month', baseline: 'records', scenario: 'request', from: {object: 'seat', field: 'startsAt'}},
    one: {stepId: 'one', label: 'One month', baseline: 'constant', scenario: 'constant', value: 1},
    ramp: {tableId: 'ramp', label: 'Ramp curve', from: {object: 'ramp-curve', field: 'monthly'}},
    periods: ['Jan', 'Feb', 'Mar'],
    series: [{seriesId: 'capacity', label: 'Capacity by month', points: [{period: 'Jan', stepId: 'cap1'}]}],
    change: {stepId: 'start', criterion: 'c1'},
  },
  'capacity-gap': {
    kind: 'capacity-gap',
    model: {stepId: 'model', label: 'Rebuilt capacity', baseline: 'records', scenario: 'records', from: {object: 'seat', field: 'monthlyQuota'}},
    approved: {stepId: 'approved', label: 'Approved plan', baseline: 'records', scenario: 'records', from: {object: 'capacity-plan-line', field: 'amount'}},
    ramp: {tableId: 'ramp', label: 'Ramp curve', from: {object: 'ramp-curve', field: 'monthly'}},
    seats: {status: 'status', occupied: 'occupied', requisition: 'requisitionId'},
    fill: {stepId: 'fill', label: 'The month the requisition fills', baseline: 'records', scenario: 'request', from: {object: 'requisition', field: 'expectedStartAt'}},
    periods: ['Jan', 'Feb'],
    series: [{seriesId: 'gap', label: 'Uncovered capacity', points: [{period: 'Jan', stepId: 'gap1'}]}],
    change: {stepId: 'fill', criterion: 'c2'},
  },
  'coverage-plan': {
    kind: 'coverage-plan',
    capacity: {stepId: 'capacity', label: 'Region capacity', baseline: 'records', scenario: 'records', from: {object: 'region-coverage', field: 'capacity'}},
    demand: {stepId: 'demand', label: 'Inbound demand', baseline: 'records', scenario: 'request', from: {object: 'region-coverage', field: 'overflow'}},
    region: 'region',
    periods: ['Q1', 'Q2'],
    series: [{seriesId: 'coverage', label: 'Coverage by quarter', points: [{period: 'Q1', stepId: 'gap1'}]}],
    change: {stepId: 'demand', criterion: 'scenario-recalculates'},
  },
  'option-sizing': {
    kind: 'option-sizing',
    options: {object: 'decision-option', optionField: 'option', periodField: 'period', table: {key: 'option', match: 'option'}, fields: {pipeline: 'pipeline', winRate: 'winRate', cycleDays: 'cycleDays', coverage: 'coverage', usage: 'usage', demand: 'demand'}},
    periods: ['Q1'],
    series: [{seriesId: 'coverage', label: 'Coverage by option', points: [{period: 'Q1', stepId: 'gap-total-q1'}]}],
    change: {stepId: 'demand-enterprise-split-q1', criterion: 'scenario-recalculates'},
  },
  'ramp-assumption': {
    kind: 'ramp-assumption',
    quota: {stepId: 'quota', label: 'Monthly capacity at full ramp', baseline: 'records', scenario: 'records', from: {object: 'cohort-attainment', field: 'quotaMonthly', table: {key: 'cohort', match: 'cohort'}}},
    ramp: {tableId: 'prior', label: 'Prior cohort attainment', from: {object: 'cohort-attainment', field: 'monthly', table: {key: 'cohort', match: 'cohort'}}},
    periods: ['Jan', 'Feb'],
    series: [{seriesId: 'production', label: 'Assumed production', points: [{period: 'Jan', stepId: 'prod1'}]}],
    change: {stepId: 'quota', criterion: 'scenario-recalculates'},
  },
};

describe('the Phase 3 stage configuration', () => {
  test('the vocabulary a measure or plan policy is written in is the tenant\'s own', () => {
    assert.deepEqual([...MEASURE_OBJECTS], [...tenantModel.MEASURE_OBJECTS]);
  });

  test('each measure kind is a valid policy on a measure stage, and refused elsewhere', () => {
    for (const [kind, measure] of Object.entries(MEASURES)) {
      assert.ok(MeasurePolicy.safeParse(measure).success, kind + ' is a valid measure policy: ' + JSON.stringify(MeasurePolicy.safeParse(measure).error?.issues.slice(0, 2)));
      assert.ok(StageConfig.safeParse({shape: 'measure', measure}).success, kind + ' sits on a measure stage');
      assert.ok(!StageConfig.safeParse({shape: 'plan', measure}).success, kind + ' is refused on a plan stage');
    }
  });

  test('each plan kind is a valid policy on a plan stage, and refused elsewhere', () => {
    for (const [kind, plan] of Object.entries(PLANS)) {
      assert.ok(PlanPolicy.safeParse(plan).success, kind + ' is a valid plan policy: ' + JSON.stringify(PlanPolicy.safeParse(plan).error?.issues.slice(0, 2)));
      assert.ok(StageConfig.safeParse({shape: 'plan', plan}).success, kind + ' sits on a plan stage');
      assert.ok(!StageConfig.safeParse({shape: 'measure', plan}).success, kind + ' is refused on a measure stage');
    }
  });

  test('no policy carries a run value: an unknown collection or an unstated field is refused', () => {
    assert.ok(!MeasurePolicy.safeParse({...MEASURES['operating-book'] as object, left: {...(MEASURES['operating-book'] as {left: object}).left, records: {object: 'a-collection-that-does-not-exist', amount: 'amount', asOf: 'tenant'}}}).success);
    assert.ok(!PlanPolicy.safeParse({...PLANS['delayed-hire'] as object, ramp: {tableId: 'ramp', label: 'Ramp', from: {object: 'ramp-curve', field: 'monthly'}, values: [0, 1]}}).success, 'a table reads its values or states them, not both');
  });
});
