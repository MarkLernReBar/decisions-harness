// N10 · Rebuild coverage after a reorg (Nadia, measure then plan). The seat ledger has three seats:
// one filled and occupied, one assigned to a rep who has not started (so it is not occupied), and
// one open requisition. The rebuilt model counts only the occupied seat; the approved plan counts
// 150 a month, so the monthly difference is the unoccupied seat. The plan stage rebuilds each month
// from the seats in code and lets a person move the month the requisition fills.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeUser} from './support.ts';

export const jobId = 'N10' as const;

export const request = [
  'Quarter start with a transfer and a new hiring plan. Rebuild month-by-month capacity from the',
  'dated seat ledger, quotas, start dates, vacancies and requisition status, check that an assigned',
  'seat is actually occupied, and show the uncovered capacity against the plan actually approved.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const sara = placeUser(builder, {name: 'Tara Lindgren', role: 'manager', region: 'north-america'});
  const owen = placeUser(builder, {name: 'Neel Bhat', role: 'ae', region: 'north-america'});
  const dana = placeUser(builder, {name: 'Dana Quintero', role: 'ae', region: 'north-america'});
  const standard = builder.rampCurve({name: 'Standard AE ramp', monthly: [0, 0.25, 0.5, 1]});
  const immediate = builder.rampCurve({name: 'Vacancy fill ramp', monthly: [0, 1]});
  const seat1 = builder.seat({userId: owen.id, region: 'north-america', role: 'ae', status: 'filled', occupied: true, monthlyQuota: 100, startsAt: iso(at(-120, 9)), rampCurveId: standard.id, requisitionId: null});
  const seat2 = builder.seat({userId: dana.id, region: 'north-america', role: 'ae', status: 'filled', occupied: false, monthlyQuota: 100, startsAt: iso(at(30, 9)), rampCurveId: standard.id, requisitionId: null});
  const seat3 = builder.seat({userId: null, region: 'north-america', role: 'ae', status: 'vacant', occupied: false, monthlyQuota: 50, startsAt: iso(at(60, 9)), rampCurveId: immediate.id, requisitionId: null});
  const req = builder.requisition({title: 'North America AE', region: 'north-america', status: 'open', openedAt: iso(at(-10, 9)), expectedStartAt: '2027-02-01T09:00:00.000Z', seatId: seat3.id});
  seat3.requisitionId = req.id;

  const approved = builder.capacityPlan({name: 'Approved plan', approvedByUserId: sara.id, approvedAt: iso(at(-30, 9))});
  [['Jan', 150], ['Feb', 150], ['Mar', 150]].forEach(([period, amount]) => builder.capacityPlanLine({planId: approved.id, period: String(period), region: 'north-america', amount: Number(amount), seatId: null, planStatus: 'approved'}));

  return {
    jobId, persona: 'Nadia', request,
    // The seat ledger names the seats the rebuild reads; the plan joins it by key rather than by a tag.
    material: [{id: jobId + '-material-seats', title: 'seat-ledger.csv', kind: 'file' as const, text: 'seat,rep,quota,start,occupied,requisition\n' + [seat1, seat2, seat3].map((seat) => [seat.id, seat.userId ?? 'vacant', seat.monthlyQuota, seat.startsAt.slice(0, 10), seat.occupied, seat.requisitionId ?? ''].join(',')).join('\n') + '\n'}],
    groundTruth: {
      shape: 'measure-plan',
      measure: {
        shape: 'measure',
        figures: [{key: 'model', value: 100}, {key: 'approved', value: 150}],
        reconciliation: {
          reconciliationId: 'model-less-approved', left: 'model', right: 'approved',
          differences: [{differenceId: seat1.id, amount: -50, kind: 'movement', openQuestion: 'The approved plan counts capacity the occupied seats do not yet cover.', owner: 'Neel Bhat, the sales leader'}],
        },
      },
      plan: {
        shape: 'plan',
        scenarioId: jobId + '-scenario',
        change: {stepId: 'fill', scenario: 1},
        steps: [
          {stepId: 'fill', baseline: 2, scenario: 1, gap: -1},
          {stepId: 'model-jan', baseline: 100, scenario: 100, gap: 0},
          {stepId: 'model-feb', baseline: 100, scenario: 150, gap: 50},
          {stepId: 'model-mar', baseline: 150, scenario: 150, gap: 0},
          {stepId: 'approved-jan', baseline: 150, scenario: 150, gap: 0},
          {stepId: 'approved-feb', baseline: 150, scenario: 150, gap: 0},
          {stepId: 'approved-mar', baseline: 150, scenario: 150, gap: 0},
          {stepId: 'gap-jan', baseline: -50, scenario: -50, gap: 0},
          {stepId: 'gap-feb', baseline: -50, scenario: 0, gap: 50},
          {stepId: 'gap-mar', baseline: 0, scenario: 0, gap: 0},
        ],
        fields: [{field: 'uncovered capacity', value: 'January and February are 50 short of the approved plan.'}, {field: 'approved plan', value: 'The approved plan is 150 a month.'}],
      },
    },
  };
}
