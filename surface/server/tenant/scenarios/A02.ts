// A02 · Triage requests for fields, views and reports (Asha, screen -> change).
//
// The trigger: a team asks for another field or report. The work: start with the example record and
// the decision it should support; check the existing fields, their writers and their consumers; then
// choose a small change, a source repair or the retirement of a duplicate, and return the change or
// a workable alternative to the requester.
//
// The records the job reads, and the awkward ones its own words imply:
// - renewalLikelihood: a field that exists and is read-only; a small change makes it writable.
// - territoryCode: written by an integration whose owner has departed; the source is repaired.
// - lifecycleStage: another field (accountTier) already intends it, so an existing field serves the
//   decision — the workable alternative, held as a control.
// - legacySegment: its metadata intends `segment` instead, so it is a duplicate to retire.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'A02' as const;

export const request = [
  'The team keeps asking for another field or report. Start from the example record and the decision',
  'each request should support, check the existing fields, their writers and their consumers, and',
  'choose a small change, a source repair or the retirement of a duplicate. Return the change or a',
  'workable alternative to the requester. A change of meaning goes to the business owner.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha, tobias, amara} = builder.cast();

  // The example record the requests are about.
  const example = placeAccount(builder, {name: 'Ridgeway Aggregates', domain: 'ridgewayagg.com', status: 'customer', implementation: 'live', ownerUserId: asha.id, region: 'north-america', createdAt: iso(at(-180, 9))});

  // The fields the requests name.
  const small = builder.fieldMetadata({object: 'account', field: 'renewalLikelihood', readOnly: true, intendedField: null});
  const repair = builder.fieldMetadata({object: 'account', field: 'territoryCode', readOnly: true, intendedField: null});
  const alt = builder.fieldMetadata({object: 'account', field: 'lifecycleStage', readOnly: false, intendedField: null});
  // Another field whose consumer serves the decision the request names, so an existing field
  // answers it.
  const accountTier = builder.fieldMetadata({object: 'account', field: 'accountTier', readOnly: false, intendedField: null});
  const dup = builder.fieldMetadata({object: 'account', field: 'legacySegment', readOnly: false, intendedField: 'segment'});
  // The consumers, each stating the decision it serves.
  const smallConsumer = builder.fieldConsumer({kind: 'report', name: 'Renewal likelihood report', object: 'account', field: 'renewalLikelihood', ownerLabel: 'RevOps', decision: 'Prioritize renewals'});
  const repairConsumer = builder.fieldConsumer({kind: 'flow', name: 'Territory routing flow', object: 'account', field: 'territoryCode', ownerLabel: 'Revenue Systems', decision: 'Route by territory'});
  const tierConsumer = builder.fieldConsumer({kind: 'report', name: 'Account tier report', object: 'account', field: 'accountTier', ownerLabel: 'RevOps', decision: 'Segment accounts'});
  // The writer of territoryCode, whose owner has departed; its metadataId links it to the field.
  const writer = builder.fieldWriter({object: 'account', field: 'territoryCode', kind: 'integration', name: 'Territory sync', ownerUserId: tobias.id, writtenAt: iso(at(-90, 9))});

  // The four request texts, stated once and carried through the objects.
  const requests = {
    small: 'Add renewal likelihood to the account page',
    repair: 'Fix the territory code on accounts',
    alternative: 'Show lifecycle stage on the account page',
    retire: 'Retire the legacy segment field',
  };

  const material = [
    {
      id: 'requests',
      title: 'Requests for fields, views and reports',
      kind: 'file' as const,
      text: csvText(
        ['Request', 'Record', 'Field', 'Decision'],
        [
          [requests.small, example.id, small.id, 'Prioritize renewals'],
          [requests.repair, example.id, repair.id, 'Route by territory'],
          [requests.alternative, example.id, alt.id, 'Segment accounts'],
          [requests.retire, example.id, dup.id, 'Retire the duplicate'],
        ],
      ),
    },
    {
      id: 'business-owner-note',
      title: 'Who decides what a field means',
      kind: 'message' as const,
      text: 'The business owner decides a change of meaning. A field that is superseded is retired; a '
        + 'field another one already intends is not duplicated.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'screen',
          policy: [
            'The field is superseded by its intended field → retire the duplicate.',
            'The field\'s own consumer serves the decision: its writer\'s owner has departed → repair the source; otherwise → a small change.',
            'Another field\'s consumer serves the decision → a workable alternative.',
            'No field\'s consumer serves the decision → can\'t check.',
          ],
          candidates: [
            {candidateId: 'a02-01', subject: requests.small, disposition: 'small-change', checks: [], reason: 'The field\'s consumer serves the decision and a small change makes it writable.', decidingRecordIds: [small.id, smallConsumer.id]},
            {candidateId: 'a02-02', subject: requests.repair, disposition: 'source-repair', checks: [], reason: 'The field\'s consumer serves the decision and its writer\'s owner has departed; the source is repaired to that owner\'s manager.', decidingRecordIds: [repair.id, repairConsumer.id, writer.id, amara.id]},
            {candidateId: 'a02-03', subject: requests.alternative, disposition: 'workable-alternative', checks: [], reason: 'accountTier\'s consumer serves the decision.', decidingRecordIds: [accountTier.id, tierConsumer.id]},
            {candidateId: 'a02-04', subject: requests.retire, disposition: 'duplicate-retire', checks: [], reason: 'The field is superseded by its intended field.', decidingRecordIds: [dup.id]},
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'change',
          writes: [
            {recordId: small.id, object: 'field-metadata', field: 'readOnly', before: true, after: false},
            {recordId: writer.id, object: 'field-writer', field: 'ownerUserId', before: tobias.id, after: amara.id},
            {recordId: dup.id, object: 'field-metadata', field: 'readOnly', before: false, after: true},
          ],
          controls: [
            {recordId: accountTier.id, object: 'field-metadata', field: 'readOnly'},
          ],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'targets', from: 's1', itemIds: [requests.small, requests.repair, requests.retire]},
      {to: 's2', as: 'controls', from: 's1', itemIds: [requests.alternative]},
    ],
  };

  return {jobId, persona: 'Asha', request, material, groundTruth: truth};
}
