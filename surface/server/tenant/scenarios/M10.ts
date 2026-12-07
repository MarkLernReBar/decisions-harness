// M10 · Arrange temporary coverage (Mateo, define -> change).
//
// The trigger: a leave opens a gap in the EMEA book. The work: identify the covering person, the
// affected records and the window (effective date and end date) from the leave record, put the
// temporary rule where reps route work, and route the records inside the window to the covering
// person. The records outside the window keep their owner.
//
// The records the job reads, and the awkward ones its own words imply:
// - The temporary coverage rule (a signed definition): its window is the effectiveFrom/effectiveTo
//   the job records, and its owner is the covering person. The covering person is read from the
//   record, never from the config.
// - Ingrid Lindqvist, the absent rep, and her two opportunities: one closing inside the window
//   (covered) and one closing outside it (outside). The outside one is the control the change must
//   leave alone.
// - The material names the coverage rule by its subject and the opportunities by their own ids, so
//   the cases are scoped by what the request names, never by an id list in the rule.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'M10' as const;

export const request = [
  'Ingrid Lindqvist is on leave and the EMEA book is uncovered. Work out who covers her records,',
  'which of them fall in the agreed window and which do not, and put the temporary rule where reps',
  'route work so the records inside the window reach the covering person. The records outside it',
  'keep their owner.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ingrid, rafael} = builder.cast();

  // The leave window: inside it, Ingrid's deals are covered; outside it, they are not. Every date
  // is before the tenant's clock.
  const effectiveFrom = '2026-10-25';
  const effectiveTo = '2026-11-01';
  const coverage = builder.signedDefinition({
    kind: 'playbook-policy',
    subject: 'Temporary coverage for Ingrid Lindqvist',
    words: 'Ingrid Lindqvist is on leave from ' + effectiveFrom + ' to ' + effectiveTo
      + '. Rafael Duarte covers the EMEA book for that window; records closing inside it route to him.',
    fields: [{field: 'closeDate', label: 'Close date', type: 'date'}],
    classes: [
      {classId: 'covered', label: 'covered', when: {all: [{field: 'closeDate', op: 'gte', value: effectiveFrom}, {field: 'closeDate', op: 'lte', value: effectiveTo}]}},
      {classId: 'outside-it', label: 'outside it', when: {not: {all: [{field: 'closeDate', op: 'gte', value: effectiveFrom}, {field: 'closeDate', op: 'lte', value: effectiveTo}]}}},
    ],
    ownerUserId: rafael.id,
    signedByUserId: rafael.id,
    effectiveFrom,
    effectiveTo,
    signedAt: iso(at(-4, 9)),
  });

  // Ingrid's two opportunities: one closing inside the window, one outside it.
  const account = placeAccount(builder, {
    name: 'Ravensmoor Provisions', domain: 'ravensmoorprovisions.com', status: 'customer',
    implementation: 'live', ownerUserId: ingrid.id, region: 'emea', createdAt: iso(at(-200, 9)),
  });
  const inside = builder.opportunity({
    accountId: account.id, name: 'Ravensmoor Foods — Q4 renewal', stage: 'negotiation',
    open: true, amount: 90_000, ownerUserId: ingrid.id, createdAt: iso(at(-70, 9)),
    closeDate: '2026-10-28T09:00:00.000Z', closedAt: null, source: 'salesforce',
  });
  const outside = builder.opportunity({
    accountId: account.id, name: 'Brackenridge Mills — Q1 expansion', stage: 'proposal',
    open: true, amount: 45_000, ownerUserId: ingrid.id, createdAt: iso(at(-60, 9)),
    closeDate: '2026-10-20T09:00:00.000Z', closedAt: null, source: 'salesforce',
  });

  const material = [
    {
      id: 'coverage-note',
      title: 'Temporary coverage for Ingrid Lindqvist',
      kind: 'message' as const,
      text: 'Temporary coverage for Ingrid Lindqvist: Rafael Duarte covers the EMEA book while '
        + 'Ingrid Lindqvist is on leave. The window is ' + effectiveFrom + ' to ' + effectiveTo + '.',
    },
    {
      id: 'affected-records',
      title: 'Ingrid\'s open records',
      kind: 'file' as const,
      text: csvText(
        ['Deal', 'Close date', 'Owner'],
        [
          [inside.id, '2026-10-28', 'Ingrid Lindqvist'],
          [outside.id, '2026-10-20', 'Ingrid Lindqvist'],
        ],
      ),
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'define',
          cases: [
            {caseId: inside.id, classId: 'covered'},
            {caseId: outside.id, classId: 'outside-it'},
          ],
          fields: [
            {field: 'effective date', value: effectiveFrom},
            {field: 'end date', value: effectiveTo},
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'change',
          writes: [
            {recordId: inside.id, object: 'opportunity', field: 'ownerUserId', before: ingrid.id, after: rafael.id},
          ],
          controls: [
            {recordId: outside.id, object: 'opportunity', field: 'ownerUserId'},
          ],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'targets', from: 's1', itemIds: [inside.id]},
      {to: 's2', as: 'controls', from: 's1', itemIds: [outside.id]},
    ],
  };

  return {jobId, persona: 'Mateo', request, material, groundTruth: truth};
}
