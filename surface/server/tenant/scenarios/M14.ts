// M14 · Plan next quarter's frontline coverage (Mateo, plan). Two regions report their capacity and
// the inbound demand they are being asked to absorb. North America has 60 units of capacity against
// 80 of demand; EMEA 30 against 70. The quarter is 60 short. A regional manager moves the demand
// they will absorb, and both cases and the gap recalculate.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {placeUser} from './support.ts';

export const jobId = 'M14' as const;

export const request = [
  'Event season is changing inbound demand. Review response times, misroutes, overflow and work the',
  'regions stopped covering, identify what each region can realistically absorb, and plan next',
  'quarter\'s frontline coverage with the uncovered work and assumptions visible.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const mateo = placeUser(builder, {name: 'Mateo Reyes', role: 'ops', region: 'north-america'});

  // `overflow` is the demand the region is asked to absorb: the coverage export's own `demand`
  // column carries the same figure, so the plan reads the record field, not a second number.
  builder.regionCoverage({region: 'north-america', period: 'Q1', responseMinutes: 42, misroutes: 3, overflow: 80, uncoveredWork: 5, capacity: 60});
  builder.regionCoverage({region: 'emea', period: 'Q1', responseMinutes: 55, misroutes: 2, overflow: 70, uncoveredWork: 4, capacity: 30});

  return {
    jobId, persona: 'Mateo', request,
    material: [{id: 'M14-material-coverage', title: 'region-coverage-q1.csv', kind: 'file' as const, text: 'region,capacity,demand\nnorth-america,60,80\nemea,30,70\n'}],
    groundTruth: {
      shape: 'plan',
      scenarioId: 'M14-scenario',
      change: {stepId: 'demand-north-america-q1', scenario: 50},
      steps: [
        {stepId: 'capacity-north-america-q1', baseline: 60, scenario: 60, gap: 0},
        {stepId: 'demand-north-america-q1', baseline: 80, scenario: 50, gap: -30},
        {stepId: 'gap-north-america-q1', baseline: -20, scenario: 10, gap: 30},
        {stepId: 'capacity-emea-q1', baseline: 30, scenario: 30, gap: 0},
        {stepId: 'demand-emea-q1', baseline: 70, scenario: 70, gap: 0},
        {stepId: 'gap-emea-q1', baseline: -40, scenario: -40, gap: 0},
        {stepId: 'capacity-total-q1', baseline: 90, scenario: 90, gap: 0},
        {stepId: 'demand-total-q1', baseline: 150, scenario: 120, gap: -30},
        {stepId: 'gap-total-q1', baseline: -60, scenario: -30, gap: 30},
      ],
      fields: [{field: 'uncovered work', value: 'The quarter is 60 short of demand.'}, {field: 'assumptions', value: 'Managers absorb 120 of the 150 asked.'}],
    },
  };
}
