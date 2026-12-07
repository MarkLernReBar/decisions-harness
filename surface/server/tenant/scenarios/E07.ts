// E07 · Launch an approved cohort (Ellis, change). The audience, copy and channel are approved;
// Ellis checks the final eligible rows and the sequence version, then launches the play through
// the gate, raising its version so the later readout can tell which version each record received.
// A play that was not approved for this launch is left alone.
//
// The audience the play launches to is a cohort the tenant holds, linked to by the play's cohortId.
// The play's sequence holds an enrollment, staged and paused until the launch, for every audience
// member who may be contacted, and none for the member who may not. The launch moves each of those
// enrollments to active through the same gate as the play, and the criterion reads them after the
// write (F3: it reads these records, not only the play's own).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {csvText, iso, at} from './support.ts';

export const jobId = 'E07' as const;

export const request = [
  'The maintenance-signal audience and its copy are approved. Check the final eligible rows and',
  'the sequence version, then launch the approved play so the intended records enter it and the',
  'later readout can identify which version each record received.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis} = builder.cast();

  const AUDIENCE_NAME = 'Maintenance signal audience';
  // The approved audience: six accounts from the background block, each with a person to
  // contact. The last of them is on a suppression list the audience was approved against.
  const suppressed = new Set(builder.suppressionLists.flatMap((list) => list.accountIds));
  const withContact = builder.accounts.slice(3000, 3100)
    .filter((account) => !account.doNotContact && !suppressed.has(account.id) && builder.contacts.some((contact) => contact.accountId === account.id))
    .slice(0, 6);
  if (withContact.length < 6) throw new Error('E07 needs six contactable accounts to hold the audience.');
  const [excluded] = withContact.splice(5, 1);
  const audience = builder.priorCohort({
    id: 'cohort-e07-audience', name: AUDIENCE_NAME, createdAt: iso(at(-5, 9)),
    memberAccountIds: [...withContact, excluded!].map((account) => account.id), source: 'salesforce',
  });
  const exclusions = builder.suppressionList({
    name: 'Maintenance signal exclusions', reason: 'Asked not to receive the maintenance-signal play.',
    domains: [], emails: [], accountIds: [excluded!.id], createdAt: iso(at(-6, 9)),
  });
  // The play's sequence and the enrollments staged in it for the members who may be contacted.
  const sequence = builder.sequence({id: 'seq-e07-maintenance', name: 'Maintenance signal play', steps: 3, ownerUserId: ellis.id});
  const staged = withContact.map((account, index) => builder.enrollment({
    id: 'enr-e07-' + String(index + 1).padStart(2, '0'), sequenceId: sequence.id, accountId: account.id,
    contactId: builder.contacts.find((contact) => contact.accountId === account.id)!.id,
    status: 'paused', enrolledAt: iso(at(-3, 9 + index)), removedAt: null, removedReason: null, source: 'sequencer',
  }));

  // The approved play, still a draft, at the version the channel owner signed off. Its cohortId
  // links the audience it launches to.
  const play = builder.asset({
    name: 'Maintenance signal play', kind: 'scheduled-flow', state: 'draft',
    description: 'The approved inbound play for the maintenance-signal cohort.',
    system: 'sequencer', region: 'north-america', ownerUserId: ellis.id, cursor: null,
    version: 7, replacementId: null, field: null, updatedAt: iso(at(-4, 9)), cohortId: audience.id,
  });
  // A play that was not approved for this launch: it must keep its state and version.
  const otherPlay = builder.asset({
    name: 'Partner introduction play', kind: 'scheduled-flow', state: 'active',
    description: 'The partner play, already launched last week.',
    system: 'sequencer', region: 'emea', ownerUserId: ellis.id, cursor: null,
    version: 3, replacementId: null, field: null, updatedAt: iso(at(-10, 9)),
  });

  const material = [
    {
      id: 'E07-material-launch',
      title: 'The approved play to launch',
      kind: 'file' as const,
      text: csvText(['play', 'channel'], [
        [play.name, 'sequencer'],
      ]),
    },
  ];

  return {
    jobId, persona: 'Ellis', request, material,
    groundTruth: {
      shape: 'change',
      writes: [
        {recordId: play.id, object: 'asset', field: 'state', before: 'draft', after: 'active'},
        {recordId: play.id, object: 'asset', field: 'version', before: 7, after: 8},
        // The launch moves each staged enrollment of a member who may be contacted into the play.
        ...staged.map((row) => ({recordId: row.id, object: 'enrollment', field: 'status', before: 'paused', after: 'active'})),
      ],
      controls: [
        {recordId: otherPlay.id, object: 'asset', field: 'state'},
      ],
      // The intended records the criterion reads: the audience, the sequence, each member of it
      // and the enrollment staged for each who may be contacted, and the suppression that keeps
      // the last one out.
      reads: [{criterionId: 'c1', recordIds: [audience.id, sequence.id, ...audience.memberAccountIds, ...staged.map((row) => row.id), exclusions.id]}],
    },
  };
}
