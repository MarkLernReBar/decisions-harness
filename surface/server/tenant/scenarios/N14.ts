// N14 · Coordinate shared European coverage (Nadia, plan -> measure). A cross-country deal draws
// on shared headcount. The plan reconciles the proposed allocation with the shared staffing pool,
// territory by territory, and the measure totals it — and finds the person the plan counts as
// dedicated capacity in two territories.
//
// The records the job reads, and the awkward ones its own words imply:
// - the shared staffing pool: one seat per rep, with the monthly quota each territory is given;
// - the coverage rules: which rep covers which country. Two of them name the same rep, so the
//   plan counts that person's quota in both territories she is assigned to — the double count the
//   done-when is about;
// - the regional lead's answer to "which countries can this rep actually cover" is the one input
//   a person changes. Here the operator gives it, as Nadia's own question to the lead;
// - the capacity plan the allocation is reconciled to, which names Hassan Petrov as the regional
//   lead who owns the double count.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeUser} from './support.ts';

export const jobId = 'N14' as const;

export const request = [
  'A cross-country deal is drawing on shared headcount again. Reconcile the proposed European',
  'allocation with the shared staffing pool, territory by territory, and ask the regional lead',
  'which countries the shared rep can actually cover. I supply the arithmetic and label the',
  'shared portion; the plan has to add up without counting the same person as dedicated capacity',
  'in two territories.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {hassan} = builder.cast();

  // The shared staffing pool: one seat per rep, with the quota each territory is given.
  const anke = placeUser(builder, {name: 'Anke Roth', role: 'ae', region: 'emea'});
  const ingrid = placeUser(builder, {name: 'Ingrid Marchand', role: 'ae', region: 'emea'});
  const luc = placeUser(builder, {name: 'Luc Bernard', role: 'ae', region: 'emea'});
  const seat = (userId: string, quota: number) =>
    builder.seat({
      userId, region: 'emea', role: 'ae', status: 'filled', occupied: true,
      monthlyQuota: quota, startsAt: iso(at(-400, 9)), rampCurveId: null, requisitionId: null,
    });
  // Anke Roth and Luc Bernard hold their own territory; Ingrid Marchand is assigned to two.
  seat(anke.id, 30);
  seat(ingrid.id, 24);
  seat(luc.id, 30);

  // The coverage rules: who covers which country. Ingrid is assigned to two of them.
  const rule = (region: string, coveredByUserId: string, day: number) =>
    builder.coverageRule({region, coveredByUserId, effectiveFrom: new Date(at(day, 9)).toISOString().slice(0, 10)});
  rule('Germany', anke.id, -200);
  rule('Germany', ingrid.id, -120);
  rule('Netherlands', ingrid.id, -120);
  rule('France', luc.id, -180);

  // The plan the allocation is reconciled to. Its approver is the regional lead who owns a person
  // counted in two territories.
  builder.capacityPlan({
    name: 'European coverage plan — Q4', approvedByUserId: hassan.id, approvedAt: iso(at(-30, 9)),
  });

  const material = [
    {
      id: 'N14-material-allocation',
      title: 'The proposed European allocation',
      kind: 'file' as const,
      text: csvText(
        ['territory', 'plan'],
        [
          ['Germany', 'European coverage plan — Q4'],
          ['Netherlands', 'European coverage plan — Q4'],
          ['France', 'European coverage plan — Q4'],
        ],
      ),
    },
    {
      id: 'N14-material-words',
      title: 'What the deal needs covered',
      kind: 'message' as const,
      text: 'The cross-country deal touches Germany, the Netherlands and France. The proposed '
        + 'allocation gives each territory the quota of the reps the coverage rules assign to it. '
        + 'The regional lead owns local judgment: only they can say which countries the shared rep '
        + 'can actually cover.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'plan',
          scenarioId: 'N14-scenario',
          // The regional lead's answer: the shared rep can cover one country, not two.
          change: {stepId: 'covers', scenario: 1},
          steps: [
            {stepId: 'shared-quota', baseline: 24, scenario: 24, gap: 0},
            {stepId: 'rule-germany', baseline: 1, scenario: 1, gap: 0},
            {stepId: 'rule-netherlands', baseline: 1, scenario: 1, gap: 0},
            {stepId: 'covers', baseline: 2, scenario: 1, gap: -1},
            {stepId: 'shared-assigned', baseline: 2, scenario: 2, gap: 0},
            {stepId: 'shared-total', baseline: 48, scenario: 24, gap: -24},
            {stepId: 'quota-germany-0', baseline: 30, scenario: 30, gap: 0},
            {stepId: 'shared-slot-germany', baseline: 24, scenario: 12, gap: -12},
            {stepId: 'capacity-germany', baseline: 54, scenario: 42, gap: -12},
            {stepId: 'shared-slot-netherlands', baseline: 24, scenario: 12, gap: -12},
            {stepId: 'capacity-netherlands', baseline: 24, scenario: 12, gap: -12},
            {stepId: 'quota-france-0', baseline: 30, scenario: 30, gap: 0},
            {stepId: 'capacity-france', baseline: 30, scenario: 30, gap: 0},
            {stepId: 'total', baseline: 108, scenario: 84, gap: -24},
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'measure',
          figures: [
            {key: 'plan-total', value: 108},
            {key: 'pool-total', value: 84},
          ],
          reconciliation: {
            reconciliationId: 'plan-total-less-pool-total',
            left: 'plan-total',
            right: 'pool-total',
            differences: [
              {
                differenceId: 'shared-double-count',
                amount: 24,
                kind: 'definition',
                cause: 'Ingrid Marchand is counted as dedicated capacity in Germany and Netherlands, and the plan counts their quota in each.',
                owner: 'Hassan Petrov, the regional lead',
              },
            ],
          },
          fields: [
            {
              field: 'the shared portion',
              value: 'The shared portion: Ingrid Marchand is counted in Germany and Netherlands — 24 of the 108 the plan totals is counted twice; the shared staffing pool holds 84.',
            },
          ],
        },
      },
    ],
    carries: [
      {
        to: 's2', as: 'allocation', from: 's1',
        itemIds: ['quota-germany-0', 'shared-slot-germany', 'shared-slot-netherlands', 'quota-france-0'],
      },
    ],
  };

  return {jobId, persona: 'Nadia', request, material, groundTruth: truth};
}