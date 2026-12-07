// N04 · Model a delayed hire in the meeting (Nadia, plan). The submitted plan starts Dana Ortiz in
// January at a monthly capacity of 100, on the standard AE ramp (0, 0.25, 0.5, 1). The leader moves
// the start to March; the operator then moves it again, and code recalculates both cases and the gap
// at every month and quarter.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {iso, placeUser} from './support.ts';

export const jobId = 'N04' as const;

export const request = [
  'Dana Ortiz now starts in March, not January. Keep the submitted plan fixed, move the start in',
  'the scenario, apply the named ramp curve, calculate monthly and quarter totals, and extend the',
  'horizon so the VP and CRO can tell deferred capacity from lost capacity.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const nadia = placeUser(builder, {name: 'Nadia Iqbal', role: 'ops', region: 'north-america'});
  const dana = placeUser(builder, {name: 'Dana Ortiz', role: 'ae', region: 'north-america'});
  const ramp = builder.rampCurve({name: 'Standard AE ramp', monthly: [0, 0.25, 0.5, 1]});
  const seat = builder.seat({userId: dana.id, region: 'north-america', role: 'ae', status: 'filled', occupied: true, monthlyQuota: 100, startsAt: iso(Date.UTC(2026, 0, 1, 9)), rampCurveId: ramp.id, requisitionId: null});

  return {
    jobId, persona: 'Nadia', request,
    // The submitted plan names the seat it plans, so the plan joins the seat's own records by key.
    material: [{id: 'N04-material-plan', title: 'delayed-hire-plan.csv', kind: 'file' as const, text: 'seat,rep,quota,startsAt\n' + seat.id + ',Dana Ortiz,' + seat.monthlyQuota + ',' + seat.startsAt.slice(0, 10) + '\n'}],
    groundTruth: {
      shape: 'plan',
      scenarioId: 'N04-scenario',
      change: {stepId: 'start', scenario: 2},
      steps: [
        {stepId: 'start', baseline: 1, scenario: 2, gap: 1},
        {stepId: 'cap1', baseline: 0, scenario: 0, gap: 0},
        {stepId: 'cap2', baseline: 25, scenario: 0, gap: -25},
        {stepId: 'cap3', baseline: 50, scenario: 25, gap: -25},
        {stepId: 'cap4', baseline: 100, scenario: 50, gap: -50},
        {stepId: 'cap5', baseline: 100, scenario: 100, gap: 0},
        {stepId: 'cap6', baseline: 100, scenario: 100, gap: 0},
        {stepId: 'q1', baseline: 75, scenario: 25, gap: -50},
        {stepId: 'q2', baseline: 300, scenario: 250, gap: -50},
      ],
      fields: [],
    },
  };
}
