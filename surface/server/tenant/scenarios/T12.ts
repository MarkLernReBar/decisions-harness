// T12 · Size a strategic coverage or segment decision (Tess, plan). Two options are on the table:
// splitting the enterprise segment and covering APAC. Each option's coverage absorbs the pipeline
// it can work times its win rate: 80 × 0.25 = 20 of the 120 asked of the enterprise split, and
// 40 × 0.5 = 20 of the 40 asked of APAC. A leader changes the enterprise demand to 100, and both
// cases and the gap recalculate from the same construction.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {placeUser} from './support.ts';

export const jobId = 'T12' as const;

export const request = [
  'A leader asks whether to split the enterprise segment or put coverage into APAC. Compare the',
  'pipeline, cycle time, coverage, usage and win rates, size each option, and identify which',
  'assumption could reverse the choice.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const tess = placeUser(builder, {name: 'Tess Rios', role: 'ops', region: 'north-america'});
  // Each option's own record: the pipeline its coverage can work, the pipeline it is asked to
  // cover, and the cycle time, coverage, usage and win rate the decision rests on.
  builder.decisionOption({
    option: 'enterprise-split', period: 'Q1',
    pipeline: 80, demand: 120, cycleDays: 95, coverage: 6, usage: 0.72, winRate: 0.25, costUsd: 240000, ownerUserId: tess.id,
  });
  // APAC: twice the enterprise split's win rate on half its pipeline, so it absorbs the same 20
  // against a far smaller demand (a gap of 20 against the split's 100).
  builder.decisionOption({
    option: 'apac-coverage', period: 'Q1',
    pipeline: 40, demand: 40, cycleDays: 60, coverage: 4, usage: 0.83, winRate: 0.5, costUsd: 180000, ownerUserId: tess.id,
  });

  return {
    jobId, persona: 'Tess', request,
    material: [{
      id: 'T12-material-options',
      title: 'option-sizing-q1.csv',
      kind: 'file' as const,
      // The comparison export names each option, so the plan reads each option's own record.
      text: 'option,pipeline,demand,cycleDays,coverage,usage,winRate\nenterprise-split,80,120,95,6,0.72,0.25\napac-coverage,40,40,60,4,0.83,0.5\n',
    }],
    groundTruth: {
      shape: 'plan',
      scenarioId: 'T12-scenario',
      change: {stepId: 'demand-enterprise-split-q1', scenario: 100},
      steps: [
        {stepId: 'pipeline-enterprise-split-q1', baseline: 80, scenario: 80, gap: 0},
        {stepId: 'winrate-enterprise-split-q1', baseline: 0.25, scenario: 0.25, gap: 0},
        {stepId: 'cycletime-enterprise-split-q1', baseline: 95, scenario: 95, gap: 0},
        {stepId: 'coverage-enterprise-split-q1', baseline: 6, scenario: 6, gap: 0},
        {stepId: 'usage-enterprise-split-q1', baseline: 0.72, scenario: 0.72, gap: 0},
        {stepId: 'demand-enterprise-split-q1', baseline: 120, scenario: 100, gap: -20},
        {stepId: 'capacity-enterprise-split-q1', baseline: 20, scenario: 20, gap: 0},
        {stepId: 'gap-enterprise-split-q1', baseline: -100, scenario: -80, gap: 20},
        {stepId: 'pipeline-apac-coverage-q1', baseline: 40, scenario: 40, gap: 0},
        {stepId: 'winrate-apac-coverage-q1', baseline: 0.5, scenario: 0.5, gap: 0},
        {stepId: 'cycletime-apac-coverage-q1', baseline: 60, scenario: 60, gap: 0},
        {stepId: 'coverage-apac-coverage-q1', baseline: 4, scenario: 4, gap: 0},
        {stepId: 'usage-apac-coverage-q1', baseline: 0.83, scenario: 0.83, gap: 0},
        {stepId: 'demand-apac-coverage-q1', baseline: 40, scenario: 40, gap: 0},
        {stepId: 'capacity-apac-coverage-q1', baseline: 20, scenario: 20, gap: 0},
        {stepId: 'gap-apac-coverage-q1', baseline: -20, scenario: -20, gap: 0},
        {stepId: 'capacity-total-q1', baseline: 40, scenario: 40, gap: 0},
        {stepId: 'demand-total-q1', baseline: 160, scenario: 140, gap: -20},
        {stepId: 'gap-total-q1', baseline: -120, scenario: -100, gap: 20},
      ],
      fields: [],
    },
  };
}
