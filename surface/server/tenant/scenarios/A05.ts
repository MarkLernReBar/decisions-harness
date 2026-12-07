// A05 · Review the proposed CRM writes (Asha, change). A dry-run write list arrives in the
// material; A05 inspects it, names the exceptions and the dependent users, checks for a second
// process writing the same field, and puts the exact change to the owner.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'A05' as const;

export const request = [
  'Review the proposed CRM writes in the attached dry run before it runs: the record IDs, old',
  'and new values, the exceptions, the dependent users and the rollback. Check for a second',
  'process writing the same field.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena} = builder.cast();

  const writable = placeAccount(builder, {name: 'Vexley Works', domain: 'vexleyworks.example', region: 'north-america', implementation: 'not-started', ownerUserId: marcus.id});
  const secondWriter = placeAccount(builder, {name: 'Draycott Systems', domain: 'draycottsystems.example', region: 'emea', implementation: 'not-started', ownerUserId: elena.id});
  const flagged = placeAccount(builder, {name: 'Fenwick Tools', domain: 'fenwicktools.example', region: 'north-america', implementation: 'not-started', ownerUserId: marcus.id});

  // A second process writing the same field: the legacy sync already changed Marlowe's, so the
  // dry run's `before` no longer matches the record.
  builder.fieldHistory({object: 'account', recordId: secondWriter.id, field: 'implementation', oldValue: 'not-started', newValue: 'in-progress', at: iso(at(-2, 9)), changedBy: {kind: 'integration', name: 'Legacy sync'}});
  // The dependent users: the consumers of the field the dry run writes.
  builder.fieldConsumer({kind: 'dbt', name: 'implementation_rollup', object: 'account', field: 'implementation', ownerLabel: 'Data Engineering'});

  const material = [
    {
      id: 'A05-material-dry-run',
      title: 'Dry run',
      kind: 'file' as const,
      text: csvText(
        ['record id', 'object', 'field', 'before', 'after', 'exception'],
        [
          [writable.id, 'account', 'implementation', 'not-started', 'in-progress', ''],
          [secondWriter.id, 'account', 'implementation', 'not-started', 'in-progress', ''],
          [flagged.id, 'account', 'implementation', 'not-started', 'in-progress', 'The owner has not approved this record.'],
        ],
      ),
    },
  ];

  return {
    jobId, persona: 'Asha', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: writable.id, object: 'account', field: 'implementation', before: 'not-started', after: 'in-progress'},
      ],
      controls: [
        {recordId: writable.id, object: 'account', field: 'ownerUserId'},
      ],
    },
  };
}
