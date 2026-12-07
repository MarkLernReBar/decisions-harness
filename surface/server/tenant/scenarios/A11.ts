// A11 · Retire redundant fields without breaking consumers (Asha, change). The field to retire
// comes from the request; its consumers move to the field's intended field, and the old field is
// made read-only before retirement.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {placeAccount} from './support.ts';

export const jobId = 'A11' as const;

export const request = [
  'Retire the redundant field account.status: map the reports, flows, integrations and',
  'dbt consumers, move them to the intended field, and make it read-only before retirement.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus} = builder.cast();

  placeAccount(builder, {name: 'Hollowfield Works', domain: 'hollowfieldworks.example', ownerUserId: marcus.id});
  const oldField = builder.fieldMetadata({object: 'account', field: 'status', readOnly: false, intendedField: 'lifecycleStatus'});
  const intended = builder.fieldMetadata({object: 'account', field: 'lifecycleStatus', readOnly: false, intendedField: null});
  const report = builder.fieldConsumer({kind: 'report', name: 'Pipeline by implementation', object: 'account', field: 'status', ownerLabel: 'CS'});
  const dbt = builder.fieldConsumer({kind: 'dbt', name: 'implementation_rollup', object: 'account', field: 'status', ownerLabel: 'Data Engineering'});
  // A consumer already reading the intended field: it keeps reading it.
  const flow = builder.fieldConsumer({kind: 'flow', name: 'Onboarding flow', object: 'account', field: 'lifecycleStatus', ownerLabel: 'CS'});

  const material = [
    {id: 'A11-material-request', title: 'Request', kind: 'paste' as const, text: 'Retire account.status and move its consumers to the intended field.'},
  ];

  return {
    jobId, persona: 'Asha', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: report.id, object: 'field-consumer', field: 'field', before: 'status', after: 'lifecycleStatus'},
        {recordId: dbt.id, object: 'field-consumer', field: 'field', before: 'status', after: 'lifecycleStatus'},
        {recordId: oldField.id, object: 'field-metadata', field: 'readOnly', before: false, after: true},
      ],
      controls: [
        {recordId: flow.id, object: 'field-consumer', field: 'field'},
        {recordId: intended.id, object: 'field-metadata', field: 'readOnly'},
      ],
    },
  };
}
