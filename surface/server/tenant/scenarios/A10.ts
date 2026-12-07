// A10 · Maintain integration access (Asha, change). A service credential that failed mid-run
// stranded a batch of writes. Asha restores the credential and exercises the authorized write
// path on an interrupted record. The change restores the credential through the gate and writes
// the named item back into the path; the run establishes the disposition and the evidence from
// its own write, its readback and the failure the items recorded.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {csvText, iso, at, placeAccount} from './support.ts';

export const jobId = 'A10' as const;

export const request = [
  'The service credential for the lead writeback failed partway through the run. Restore the',
  'credential within its approved scope, exercise the authorized write path on an interrupted',
  'record, and account for the work the failure interrupted.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha} = builder.cast();

  // The records the interrupted writes were for.
  const wexley = placeAccount(builder, {name: 'Wexley Industries', domain: 'wexleyindustries.example', ownerUserId: asha.id, region: 'north-america'});
  const harlow = placeAccount(builder, {name: 'Harlow Fabrication', domain: 'harlowfabrication.example', ownerUserId: asha.id, region: 'north-america'});

  // The credential that failed mid-run, and the work it stranded. Each item holds only the
  // error it failed with, when, and the record it was writing; the recovery words the outcome.
  const credential = builder.asset({
    name: 'Lead writeback service account', kind: 'credential', state: 'failed',
    description: 'The service account the lead writeback integration authenticates with.',
    system: 'lead-writeback', region: 'north-america', ownerUserId: asha.id, cursor: null,
    version: 8, replacementId: null, field: null, updatedAt: iso(at(-1, 7)),
  });
  const stranded = builder.workItem({
    integrationId: credential.id, name: 'Wexley Industries lead writeback', recordId: wexley.id,
    state: 'pending', error: 'HTTP 401: the service credential was rejected at the write.',
    failedAt: iso(at(-1, 7)),
  });
  // A second stranded item, left for a later run; it is not the one this change writes.
  const left = builder.workItem({
    integrationId: credential.id, name: 'Harlow Fabrication lead writeback', recordId: harlow.id,
    state: 'pending', error: 'HTTP 401: the service credential was rejected at the write.',
    failedAt: iso(at(-1, 7)),
  });
  // A credential outside the material: it keeps its state and must not be touched.
  const otherCredential = builder.asset({
    name: 'Lead writeback service account (EMEA)', kind: 'credential', state: 'active',
    description: 'The secondary lead-writeback service account; healthy throughout.',
    system: 'lead-writeback', region: 'emea', ownerUserId: asha.id, cursor: null,
    version: 2, replacementId: null, field: null, updatedAt: iso(at(-30, 8)),
  });

  const material = [
    {
      id: 'A10-material-recovery',
      title: 'The credential and the interrupted item',
      kind: 'file' as const,
      text: csvText(['credential', 'interrupted item'], [
        [credential.name, stranded.name],
      ]),
    },
  ];

  return {
    jobId, persona: 'Asha', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: credential.id, object: 'asset', field: 'state', before: 'failed', after: 'active'},
        {recordId: stranded.id, object: 'work-item', field: 'state', before: 'pending', after: 'replayed'},
      ],
      controls: [
        // The other credential in the same system keeps its state; the item the recovery did not
        // name keeps its state.
        {recordId: otherCredential.id, object: 'asset', field: 'state'},
        {recordId: left.id, object: 'work-item', field: 'state'},
      ],
    },
  };
}
