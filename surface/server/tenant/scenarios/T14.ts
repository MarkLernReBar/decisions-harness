// T14 · Repair one deteriorating source (Tess, investigate -> change).
//
// The trigger: the monthly pass shows one account's region as emea when the plant is in Ohio, and
// the owner's book no longer matches. The work: trace the defect to its producer, tell a CRM-side
// change from a shared warehouse change, give the exception list with owners and dates, and verify
// one correction at its destination.
//
// The records the job reads, and the awkward ones its own words imply:
// - Westbrook Milling: the account whose `region` field deteriorated. Its region is 'emea' now, the
//   bad value; the field history holds the north-america it replaced.
// - A field history by a user (the owner assignment) and one by the CRM integration
//   "Territory sync (EMEA)" that overwrote the region before the account was routed. The
//   integration write is the first event that leaves the expected path.
// - The integration's own writer record, which names the person accountable for it (Asha). It is
//   what makes the owner read from the records rather than from a literal.
// - A second account whose field is produced by a shared dbt transformation, so the run can tell
//   the CRM-side defect it corrects from a warehouse change that is not its own. It is the awkward
//   record: it looks like another defect and is not one the job may write.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'T14' as const;

export const request = [
  'The monthly pass flags Westbrook Milling: its region reads emea but the plant is in Ohio, and',
  'the owner\'s book no longer matches the record. Inspect the nulls and the changed value',
  'distributions, trace the defect to its producer, and tell a CRM change from a shared warehouse',
  'change. Give me the exception list with owners and dates, and verify one correction at its',
  'destination.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha, owen} = builder.cast();
  // The data engineer who owns the shared warehouse model.
  const dara = builder.user({name: 'Dara Okafor', email: 'dara.okafor@lindenfold.example', role: 'ops', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null});

  // The account the defect shows on. Its region is the bad value; the field history holds what it
  // replaced.
  const westbrook = placeAccount(builder, {
    name: 'Westbrook Milling', domain: 'westbrookmilling.com', status: 'prospect',
    implementation: 'not-started', ownerUserId: owen.id, region: 'emea', createdAt: iso(at(-120, 9)),
  });
  // A second account whose field is produced by a shared warehouse transformation: a defect, but
  // not one the CRM-side change may write.
  const shared = placeAccount(builder, {
    name: 'Halden Feed & Grain', domain: 'haldenfeed.com', status: 'prospect',
    implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-110, 9)),
  });

  // The owner assignment, by a person: the expected first step.
  const owned = builder.fieldHistory({
    recordId: westbrook.id, object: 'account', field: 'ownerUserId', oldValue: null, newValue: owen.id,
    at: iso(at(-40, 9)), changedBy: {kind: 'user', userId: asha.id},
  });
  // The bad write: the CRM integration overwrote the region before the routing step.
  const written = builder.fieldHistory({
    recordId: westbrook.id, object: 'account', field: 'region', oldValue: 'north-america', newValue: 'emea',
    at: iso(at(-30, 9)), changedBy: {kind: 'integration', name: 'Territory sync (EMEA)'},
  });
  // Records after the bad write, so the trace reads a full timeline. The divergence is already the
  // integration write, so these never move it; they are the record's later, ordinary changes.
  const implemented = builder.fieldHistory({
    recordId: westbrook.id, object: 'account', field: 'implementation', oldValue: 'not-started', newValue: 'in-progress',
    at: iso(at(-25, 9)), changedBy: {kind: 'user', userId: asha.id},
  });
  const touched = builder.fieldHistory({
    recordId: westbrook.id, object: 'account', field: 'lastTouchAt', oldValue: null, newValue: iso(at(-20, 9)),
    at: iso(at(-20, 9)), changedBy: {kind: 'rule', name: 'Touch rollup'},
  });
  const renamed = builder.fieldHistory({
    recordId: westbrook.id, object: 'account', field: 'name', oldValue: 'Westbrook Mill', newValue: 'Westbrook Milling',
    at: iso(at(-10, 9)), changedBy: {kind: 'user', userId: owen.id},
  });
  // The shared warehouse change, on the other account: a dbt step wrote its segment. It is a
  // transformation record, not a CRM field history, so the run can tell the two apart.
  const warehouse = builder.transformation({
    externalId: shared.id, field: 'segment', step: 'dbt_customer_segment_v3',
    input: 'unknown', output: 'grain', at: iso(at(-28, 9)),
  });
  // The writer of the warehouse field, whose owner is the data engineer.
  const warehouseWriter = builder.fieldWriter({object: 'account', field: 'segment', kind: 'integration', name: 'dbt_customer_segment_v3', ownerUserId: dara.id, writtenAt: iso(at(-28, 9))});

  // Who is accountable for the CRM integration: a real person record, so the exception's owner is
  // read from the records and not from the config.
  const writer = builder.fieldWriter({
    object: 'account', field: 'region', kind: 'integration', name: 'Territory sync (EMEA)',
    ownerUserId: asha.id, writtenAt: iso(at(-30, 9)),
  });

  const material = [
    {
      id: 'monthly-pass',
      title: 'Monthly hygiene pass — deteriorating fields',
      kind: 'report' as const,
      text: csvText(
        ['Company', 'Domain', 'Record', 'Field', 'Defect'],
        [
          [westbrook.name, 'westbrookmilling.com', westbrook.id, 'region', 'reads emea; the plant is in Ohio'],
          [shared.name, 'haldenfeed.com', shared.id, 'segment', 'produced by the shared warehouse model'],
        ],
      ),
    },
    {
      id: 'ownership-note',
      title: 'Who owns which producer',
      kind: 'message' as const,
      text: 'The CRM integrations are owned by the systems team. The shared dbt models are the data '
        + 'engineer\'s, and a change there is not ours to write.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: 'Westbrook Milling',
          expectedPath: ['owned', 'routed'],
          timeline: [
            {eventId: owned.id, sourceRecordId: owned.id, source: 'salesforce', when: iso(at(-40, 9)), summary: 'The account was assigned to its owner.'},
            {eventId: written.id, sourceRecordId: written.id, source: 'salesforce', when: iso(at(-30, 9)), summary: 'The region was set to emea by the Territory sync (EMEA).'},
            {eventId: implemented.id, sourceRecordId: implemented.id, source: 'salesforce', when: iso(at(-25, 9)), summary: 'The implementation moved to in-progress.'},
            {eventId: touched.id, sourceRecordId: touched.id, source: 'salesforce', when: iso(at(-20, 9)), summary: 'The touch rollup rule set lastTouchAt.'},
            {eventId: renamed.id, sourceRecordId: renamed.id, source: 'salesforce', when: iso(at(-10, 9)), summary: 'The account name was corrected.'},
          ],
          firstDivergence: {
            eventId: written.id,
            step: 'routed',
            whyFirst: 'Planted with the scenario: the integration wrote the region before the account '
              + 'was routed, so the record left the expected path here. The event before it is the '
              + 'owner assignment, in order.',
            expectedEventIds: [owned.id],
          },
          cause: 'The Territory sync (EMEA) integration wrote account.region from north-america to '
            + 'emea before the account was routed, so the record left the expected path at the '
            + 'routed step.',
          causeRecordIds: [written.id, westbrook.id],
          owner: 'Asha Benjamin — owns the Territory sync (EMEA) integration.',
          exceptions: [],
        },
        fields: [
          {field: 'exception', value: 'A shared warehouse change: the ' + warehouse.step + ' step set account.' + warehouse.field + ' on ' + shared.name + ' to ' + JSON.stringify(warehouse.output) + ', and the data engineer controls shared dbt changes.'},
          {field: 'owner', value: dara.name + ' owns the ' + warehouseWriter.kind + ' "' + warehouseWriter.name + '" that writes account.' + warehouse.field + '.'},
          {field: 'date', value: 'The shared change wrote account.' + warehouse.field + ' at ' + warehouse.at + '.'},
        ],
      },
      {
        stageId: 's2',
        truth: {
          shape: 'change',
          writes: [
            {recordId: westbrook.id, object: 'account', field: 'region', before: 'emea', after: 'north-america'},
          ],
          controls: [
            {recordId: westbrook.id, object: 'account', field: 'ownerUserId'},
          ],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'targets', from: 's1', itemIds: [westbrook.id]},
    ],
  };

  return {jobId, persona: 'Tess', request, material, groundTruth: truth};
}
