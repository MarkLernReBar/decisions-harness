// E11 · Diagnose a bounce spike or reply collapse (Ellis, investigate then investigate). The
// active play's reply rate fell. The trace follows the stale address from the imported list
// through validation to the message that was sent before it was suppressed, isolates the bad
// address and its source, and the second stage records the invalid reply-rate comparison and
// its removal from the readout.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeActivity, placeLead} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'E11' as const;

export const request = [
  'Ravensmere Tooling bounced out of the October play and the reply rate fell with it. Break the',
  'results down by address source, domain, suppression status, message and cohort, and check for',
  'stale addresses and nonhuman replies before I read anything into the reply rate. Show me the',
  'bad addresses and their sources, then correct the readout.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, owen} = builder.cast();

  const lead = placeLead(builder, {company: 'Ravensmere Tooling', source: 'import', queue: 'inbound', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-40, 8)), email: 'dana@ravensmeretooling.example'});

  const sourced = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'marketing', type: 'form-fill', when: iso(at(-40, 8)), detail: 'Captured by the trade-show form and imported into the 2024 list.', whoLabel: 'Trade-show form'});
  const validated = builder.fieldHistory({object: 'lead', recordId: lead.id, field: 'emailValidated', oldValue: null, newValue: true, at: iso(at(-39, 9)), changedBy: {kind: 'integration', name: 'list-cleanup'}});
  // The message went out before the suppression step ran, so the stale address was never held.
  const sent = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'outreach', type: 'email', when: iso(at(-6, 10)), detail: 'Sent "the October release" to dana@ravensmeretooling.example from the imported 2024 list.', whoUserId: owen.id});
  const bounced = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'outreach', type: 'bounce', when: iso(at(-6, 11)), detail: 'The mailbox dana@ravensmeretooling.example does not exist: the address came from the imported 2024 list and was never suppressed.', whoUserId: null});
  const reviewed = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-1, 9)), detail: 'Ellis reviewed the bounce with the channel owner and the imported list.', whoUserId: ellis.id});

  const events: PlacedEvent[] = [
    {eventId: 'E11-e1', sourceRecordId: sourced.id, source: 'marketing', when: sourced.when, step: 'sourced', summary: 'The lead was captured at the trade show and imported in the 2024 list.'},
    {eventId: 'E11-e2', sourceRecordId: validated.id, source: 'salesforce', when: validated.at, step: 'validated', summary: 'An integration marked the address validated.'},
    {eventId: 'E11-e3', sourceRecordId: sent.id, source: 'outreach', when: sent.when, step: 'sent', summary: 'The October play sent the message to dana@ravensmeretooling.example.'},
    {eventId: 'E11-e4', sourceRecordId: bounced.id, source: 'outreach', when: bounced.when, step: 'bounced', summary: 'The address bounced: it does not exist and was never suppressed.'},
    {eventId: 'E11-e5', sourceRecordId: reviewed.id, source: 'salesforce', when: reviewed.when, step: 'reviewed', summary: 'Ellis reviewed the bounce with the channel owner.'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Ravensmere Tooling',
    expectedPath: ['sourced', 'validated', 'suppressed', 'sent'],
    divergence: {eventId: 'E11-e3', step: 'suppressed'},
    events,
    marker: {
      cause: 'The message went to dana@ravensmeretooling.example from the imported 2024 list before the address was suppressed, so the address bounced and the reply rate counted a message that never reached a mailbox.',
      owner: 'Owen Brennan owns the play; the imported list and its suppression are the source of the bad addresses.',
      decidingRecordIds: [sent.id, bounced.id],
    },
  });

  const material = [
    {
      id: 'E11-material-bounces',
      title: 'October play — bounce report',
      kind: 'report' as const,
      text: 'Play: October manufacturing play. Sent 3,100. Delivered 2,688. Bounced 412. Replies 4. Hard bounces cluster on addresses imported from the 2024 trade-show list, including dana@ravensmeretooling.example.',
    },
    {
      id: 'E11-material-readout',
      title: 'October play — readout',
      kind: 'file' as const,
      text: 'sent: 3100\ndelivered: 2688\nbounced: 412\nreplies: 4\ncomparison: 4 / 3100 = 0.13%, against 1.1% for the September play\n',
    },
  ];

  return {jobId, persona: 'Ellis', request, material, groundTruth};
}
