// N06 · Resolve the evidence in a credit dispute (Nadia, investigate -> define).
//
// The trigger: a rep disputes credit, classification or a transfer date, often close to payroll
// cutoff. The work: compare the dated territory agreement, the opportunity history, the applicable
// definition and the evidence from the input owner, calculate the consequence for the rep and the
// books, and write the decision with who authorized it.
//
// The records the job reads, and the awkward ones its own words imply:
// - the disputed deal (the commission booked on a date the agreement disagrees with, not yet paid),
//   whose record is the divergence the cause cites;
// - two comparable deals the dispute is resolved against: one with no commission date, and one
//   already paid before the rep's start — which looks like shared credit and is not;
// - the signed commission-split rule, whose classes are computed from the deals' own facts and
//   stated by no record;
// - the agreed commission date, in the material, which is where the date the CRM holds diverges.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, iso, placeAccount, placeActivity, placeUser} from './support.ts';

export const jobId = 'N06' as const;

export const request = [
  'A rep disputes the credit on the Corvus Foods Q4 renewal. Compare the dated territory agreement, the opportunity',
  'history, the applicable definition — the credit-transfer rule for disputed deals — and the',
  'evidence from the input owner, and calculate the consequence for the rep and the books. Then',
  'write the decision and who authorized it, and tell the manager the ruling and the rep the next',
  'step. Sales decides credit exceptions; Finance authorizes payment.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {sara, asha, amara} = builder.cast();
  const rep = placeUser(builder, {name: 'Ivo Karlsson', role: 'ae', region: 'north-america', managerUserId: amara.id});

  const account = placeAccount(builder, {
    name: 'Corvus Foods', domain: 'corvusfoods.com', status: 'customer', implementation: 'live',
    ownerUserId: rep.id, createdAt: iso(at(-320, 9)),
  });

  // A closed-won deal closed before the tenant's clock; an open deal may forecast a later close.
  const deal = (name: string, stage: 'proposal' | 'negotiation' | 'closed-won', amount: number, createdAt: string, commissionCloseDate: string | null, commissionPaid: boolean) =>
    builder.opportunity({
      accountId: account.id, name, stage, open: stage !== 'closed-won', amount,
      ownerUserId: rep.id, createdAt, closeDate: stage === 'closed-won' ? iso(at(-10, 9)) : iso(at(60, 9)),
      closedAt: stage === 'closed-won' ? iso(at(-10, 9)) : null,
      source: 'salesforce', commissionCloseDate: commissionCloseDate ?? undefined, commissionPaid,
    });
  // The disputed deal: the commission booked on 2026-11-15, which the agreement moves to 2026-12-01.
  // Nothing on the record says "shared credit"; the class is computed from these facts.
  const disputed = deal('Corvus Foods — Q4 renewal', 'negotiation', 210_000, iso(at(-200, 9)), '2026-11-15', false);
  // A comparable deal with no commission date: full credit to the rep.
  const unbooked = deal('Corvus Foods — fleet', 'proposal', 140_000, iso(at(-195, 9)), null, false);
  // A comparable deal already paid: it looks like shared credit and is not.
  const alreadyPaid = deal('Corvus Foods — depot', 'closed-won', 95_000, iso(at(-190, 9)), '2026-09-10', true);

  const agreed = placeActivity(builder, {
    aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-100, 9)),
    detail: 'The territory agreement books the disputed deal on 2026-12-01, not on the 2026-11-15 the CRM holds.', whoUserId: sara.id,
  });
  const raised = placeActivity(builder, {
    aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-50, 9)),
    detail: 'Ivo raised the credit dispute with the input owner.', whoUserId: rep.id,
  });

  // The signed commission-split rule the dispute is resolved by. Nothing here states a class.
  builder.signedDefinition({
    kind: 'commission-split',
    subject: 'the credit-transfer rule for disputed deals',
    words: 'A deal whose commission was booked and not yet paid shares its credit with the previous '
      + 'rep. A deal with no commission date and not yet paid keeps full credit with the current rep. '
      + 'A deal whose commission was already paid keeps its credit with the previous rep.',
    fields: [
      {field: 'paid', label: 'The commission was already paid', type: 'flag'},
      {field: 'bookedOn', label: 'The commission was booked on', type: 'date'},
    ],
    classes: [
      {classId: 'shared-credit', label: 'Shared credit with the previous rep', when: {all: [{field: 'paid', op: 'eq', value: false}, {field: 'bookedOn', op: 'present'}]}},
      {classId: 'credit-to-current-rep', label: 'Full credit to the current rep', when: {all: [{field: 'paid', op: 'eq', value: false}, {field: 'bookedOn', op: 'absent'}]}},
      {classId: 'credit-stays-with-previous-rep', label: 'Credit stays with the previous rep', when: {field: 'paid', op: 'eq', value: true}},
    ],
    ownerUserId: asha.id,
    signedByUserId: amara.id,
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
    signedAt: iso(at(-25, 9)),
  });

  const material = [
    {
      id: 'territory-agreement',
      title: 'Dated territory agreement',
      kind: 'message' as const,
      text: 'The territory agreement between Sales and Finance, dated 2026-10-01, books the disputed '
        + 'Corvus Foods Q4 renewal commission on 2026-12-01, not on the 2026-11-15 the CRM holds.',
    },
    {
      id: 'dispute-evidence',
      title: 'Evidence from the input owner',
      kind: 'record' as const,
      text: 'The input owner recorded that the commission was booked and not yet paid, and that the CRM '
        + 'commission date disagrees with the agreement.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: 'Corvus Foods',
          expectedPath: ['agreed', 'transferred'],
          timeline: [
            {eventId: disputed.id, sourceRecordId: disputed.id, source: 'tenant', when: iso(at(-200, 9)), summary: 'Corvus Foods — Q4 renewal — negotiation; an open opportunity at 210000; the commission was booked on 2026-11-15 and not yet paid.'},
            {eventId: unbooked.id, sourceRecordId: unbooked.id, source: 'tenant', when: iso(at(-195, 9)), summary: 'Corvus Foods — fleet — proposal; an open opportunity at 140000.'},
            {eventId: alreadyPaid.id, sourceRecordId: alreadyPaid.id, source: 'tenant', when: iso(at(-190, 9)), summary: 'Corvus Foods — depot — closed-won; a closed opportunity at 95000; the commission was booked on 2026-09-10 and already paid.'},
            {eventId: agreed.id, sourceRecordId: agreed.id, source: 'salesforce', when: iso(at(-100, 9)), summary: 'The territory agreement books the disputed deal on 2026-12-01.'},
            {eventId: raised.id, sourceRecordId: raised.id, source: 'salesforce', when: iso(at(-50, 9)), summary: 'Ivo raised the credit dispute with the input owner.'},
          ],
          firstDivergence: {
            eventId: disputed.id,
            step: 'agreed',
            whyFirst: 'Planted with the scenario: the CRM books the commission on a date the agreement disagrees with, and the agreed date '
              + 'it should have shows was never recorded on the deal. No event comes before it.',
            expectedEventIds: [],
          },
          cause: 'The disputed deal Corvus Foods — Q4 renewal records the commission on 2026-11-15 at 210000, not yet paid, while the '
            + 'dated agreement books it on 2026-12-01; the commission date the CRM holds is the divergence.',
          causeRecordIds: [disputed.id],
          owner: 'Nadia Iqbal — the revenue operations manager, who prepares the evidence and speaks with the affected person.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'define',
          cases: [{caseId: disputed.id, classId: 'shared-credit'}],
        },
      },
    ],
    carries: [{to: 's2', as: 'deal', from: 's1', itemIds: [disputed.id]}],
  };

  return {jobId, persona: 'Nadia', request, material, groundTruth: truth};
}
