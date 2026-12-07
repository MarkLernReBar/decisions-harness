// N11 · Set out the evidence for a ramp assumption (Nadia, plan). The plan assumes a mid-market AE
// produces 100 a month at full ramp on a curve read from the prior cohort's own attainment
// (0.25, 0.5, 0.75, 1). A leader challenges the assumption downward to 80, and both cases and the
// gap recalculate from the same construction.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeUser} from './support.ts';

export const jobId = 'N11' as const;

export const request = [
  'Planning starts and last year\'s new hires did not reach plan. Compare the prior cohorts by',
  'tenure and segment mix, test the ramp curve against the actuals, and write the assumption where a',
  'leader can challenge it.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const nadia = placeUser(builder, {name: 'Nadia Wexler', role: 'ops', region: 'north-america'});
  // The prior cohort's own record: the quota it was planned on, what it attained by tenure month,
  // and the words the assumption rests on. The plan reads both the curve and the base from here.
  builder.cohortAttainment({
    cohort: '2025 H2 mid-market cohort',
    segment: 'mid-market',
    monthly: [0.25, 0.5, 0.75, 1],
    quotaMonthly: 100,
    basis: 'Nine mid-market AEs hired in 2025 attained 25, 50 and 75 per cent of quota in months one to three and full quota from month four; the 2026 curve is set from those actuals.',
    ownerUserId: nadia.id,
    measuredAt: iso(at(-45, 9)),
  });

  return {
    jobId, persona: 'Nadia', request,
    material: [{
      id: 'N11-material-plan',
      title: 'ramp-assumption-plan.csv',
      kind: 'file' as const,
      // The cohort the assumption is written for, with the quota it was planned on.
      text: 'cohort,segment,quota\n2025 H2 mid-market cohort,mid-market,100\n',
    }],
    groundTruth: {
      shape: 'plan',
      scenarioId: 'N11-scenario',
      change: {stepId: 'quota', scenario: 80},
      steps: [
        {stepId: 'quota', baseline: 100, scenario: 80, gap: -20},
        {stepId: 'prod1', baseline: 25, scenario: 20, gap: -5},
        {stepId: 'prod2', baseline: 50, scenario: 40, gap: -10},
        {stepId: 'prod3', baseline: 75, scenario: 60, gap: -15},
        {stepId: 'prod4', baseline: 100, scenario: 80, gap: -20},
        {stepId: 'prod5', baseline: 100, scenario: 80, gap: -20},
        {stepId: 'prod6', baseline: 100, scenario: 80, gap: -20},
        {stepId: 'q1', baseline: 150, scenario: 120, gap: -30},
        {stepId: 'q2', baseline: 300, scenario: 240, gap: -60},
      ],
      // The sentence the stage records for c2, worked by hand from the plan's own steps and the
      // leader's challenge to 80: it states the assumption and the challenged value for each period.
      fields: [{
        field: 'assumed production',
        value: 'Jan assumed production — assumed 25, at the challenged value 20; Feb assumed production — assumed 50, at the challenged value 40; Mar assumed production — assumed 75, at the challenged value 60; Apr assumed production — assumed 100, at the challenged value 80; May assumed production — assumed 100, at the challenged value 80; Jun assumed production — assumed 100, at the challenged value 80',
      }],
    },
  };
}
