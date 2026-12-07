// M11 · Resolve a partner-registration collision (Mateo, investigate then investigate). A
// partner registration overlaps a rep's active relationship. The trace puts the dated
// introduction, the registration and the rep's activity on one timeline; the registration came
// after the rep had already contacted the buyer, so the sourcing question and the buyer's next
// contact are separated on the same evidence.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeAccount, placeActivity} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'M11' as const;

export const request = [
  'A partner just registered Cobbleworth Instruments, and Elena has been working them for weeks.',
  'Put the dated introduction, the partner registration and Elena\'s rep activity on one timeline,',
  'so Dev in Partnerships and the regional manager decide sourced status from the same evidence and',
  'the buyer gets a clear next contact.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {elena, hassan, ingrid} = builder.cast();

  const account = placeAccount(builder, {name: 'Cobbleworth Instruments', domain: 'cobbleworthinstruments.example', status: 'prospect', ownerUserId: elena.id, region: 'emea', createdSource: 'salesforce'});

  const introduced = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-30, 9)), detail: 'A dated introduction: the partner introduced Cobbleworth Instruments to Elena at the Dusseldorf show.', whoUserId: hassan.id});
  const contacted = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'email', when: iso(at(-21, 14)), detail: 'Elena sent Cobbleworth Instruments the integration proposal, three weeks before the registration.', whoUserId: elena.id});
  const registered = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'marketing', type: 'form-fill', when: iso(at(-3, 10)), detail: 'The partner registered Cobbleworth Instruments through the partner portal, after the rep already had an active relationship.', whoUserId: null});
  const accepted = builder.fieldHistory({object: 'account', recordId: account.id, field: 'sourced', oldValue: 'rep', newValue: 'partner', at: iso(at(-2, 9)), changedBy: {kind: 'user', userId: ingrid.id}});
  const reviewed = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'task', when: iso(at(-1, 9)), detail: 'Met the partner desk to review the sourcing and the buyer\'s next contact.', whoUserId: hassan.id});

  const events: PlacedEvent[] = [
    {eventId: 'M11-e1', sourceRecordId: introduced.id, source: 'salesforce', when: introduced.when, step: 'introduced', summary: 'The partner introduced Cobbleworth Instruments to Elena.'},
    {eventId: 'M11-e2', sourceRecordId: contacted.id, source: 'salesforce', when: contacted.when, step: 'contacted', summary: 'Elena emailed the integration proposal three weeks before the registration.'},
    {eventId: 'M11-e3', sourceRecordId: registered.id, source: 'marketing', when: registered.when, step: 'registered', summary: 'The partner registered Cobbleworth Instruments through the portal.'},
    {eventId: 'M11-e4', sourceRecordId: accepted.id, source: 'salesforce', when: accepted.at, step: 'accepted', summary: 'The account was marked sourced to the partner.'},
    {eventId: 'M11-e5', sourceRecordId: reviewed.id, source: 'salesforce', when: reviewed.when, step: 'reviewed', summary: 'The partner desk reviewed the sourcing and the buyer\'s next contact.'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Cobbleworth Instruments',
    expectedPath: ['introduced', 'registered', 'contacted'],
    divergence: {eventId: 'M11-e2', step: 'registered'},
    events,
    marker: {
      cause: 'The rep contacted Cobbleworth Instruments three weeks before the partner registered the deal, so the registration is the later record and the sourcing question and the buyer\'s next contact rest on different dates.',
      owner: 'Dev in Partnerships decides sourced status; Hassan Petrov decides a disputed book.',
      decidingRecordIds: [contacted.id, registered.id],
    },
  });

  const material = [
    {
      id: 'M11-material-packet',
      title: 'Partner registration packet',
      kind: 'file' as const,
      text: 'Partner: Nordwerk Automation. Registration: Cobbleworth Instruments, submitted through the partner portal. Introduction: Dusseldorf show stand. Claimed sourcing: partner-introduced.',
    },
    {
      id: 'M11-material-thread',
      title: 'Thread with Elena and the partner desk',
      kind: 'message' as const,
      text: 'Elena: I have been on Cobbleworth since the Dusseldorf introduction and sent the proposal three weeks ago. Partner desk: the registration came in only this week; the sourced status is disputed.',
    },
  ];

  return {jobId, persona: 'Mateo', request, material, groundTruth};
}
