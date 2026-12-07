// T01 · Explain a collision between account owners (Tess, investigate). Two reps are talking
// to Aldermere Fabrication. The trace reconstructs creation source, owner changes, touches and
// the parent-child link, and names the first point where the two paths diverged.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeAccount, placeActivity, placeLead} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'T01' as const;

export const request = [
  'Two reps are both working Aldermere Fabrication and one of them asked why. Build the same',
  'timeline for both managers: where the account came from, who owned it, every touch and the',
  'parent-child link. Find the first point where the two paths diverged and name who owns the fix.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena, asha} = builder.cast();

  const aldi = placeAccount(builder, {name: 'Aldermere Fabrication', domain: 'aldermerefab.com', status: 'prospect', ownerUserId: marcus.id, region: 'north-america', createdSource: 'partner'});
  const plant = placeAccount(builder, {name: 'Aldermere Bellhaven Plant', domain: 'aldermerebellhaven.com', parentId: aldi.id, status: 'prospect', ownerUserId: elena.id, region: 'emea'});
  const lead = placeLead(builder, {company: 'Aldermere Fabrication', domain: 'aldermerefab.com', queue: 'partner', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-110, 8)), source: 'partner'});

  const rule = builder.routingRule({
    name: 'Plant routing by billing location',
    condition: 'A new plant account is routed by the parent\'s billing location, not the plant location.',
    fieldsRead: ['billingLocation'],
    assigns: {kind: 'queue', value: 'emea-partner'},
    ownerUserId: asha.id,
    active: true,
  });

  const created = placeActivity(builder, {aboutId: aldi.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-120, 9)), detail: 'Account created from a partner import; owner Marcus Whitfield.', whoUserId: marcus.id});
  const routed = builder.fieldHistory({object: 'lead', recordId: lead.id, field: 'queue', oldValue: null, newValue: 'partner', at: iso(at(-110, 11)), changedBy: {kind: 'rule', name: 'Partner-sourced stays with partner team'}});
  const owned = builder.fieldHistory({object: 'account', recordId: aldi.id, field: 'ownerId', oldValue: null, newValue: marcus.id, at: iso(at(-110, 12)), changedBy: {kind: 'rule', name: 'Inbound to North America'}});
  const reroute = builder.fieldHistory({object: 'account', recordId: plant.id, field: 'ownerId', oldValue: null, newValue: elena.id, at: iso(at(-30, 10)), changedBy: {kind: 'rule', name: rule.name}});
  const touchedB = placeActivity(builder, {aboutId: plant.id, aboutType: 'account', system: 'outreach', type: 'email', when: iso(at(-29, 14)), detail: 'Sent the plant maintenance benchmark to the Bellhaven plant.', whoUserId: elena.id});
  const touchedA = placeActivity(builder, {aboutId: aldi.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-28, 15)), detail: 'Called the corporate procurement contact about the pilot.', whoUserId: marcus.id});
  const question = placeActivity(builder, {aboutId: aldi.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-2, 9)), detail: 'Rep asked why two owners were touching the same group.', whoUserId: marcus.id});

  const events: PlacedEvent[] = [
    {eventId: 'T01-e1', sourceRecordId: created.id, source: 'salesforce', when: created.when, step: 'created', summary: 'Account created from a partner import and owned by Marcus.'},
    {eventId: 'T01-e2', sourceRecordId: routed.id, source: 'salesforce', when: routed.at, step: 'routed', summary: 'The lead routed to the partner queue.'},
    {eventId: 'T01-e3', sourceRecordId: owned.id, source: 'salesforce', when: owned.at, step: 'owned', summary: 'Marcus was confirmed as the owner.'},
    {eventId: 'T01-e4', sourceRecordId: reroute.id, source: 'salesforce', when: reroute.at, step: 'routed', summary: 'The new Bellhaven plant was routed to the EMEA partner queue and owned by Elena.'},
    {eventId: 'T01-e5', sourceRecordId: touchedB.id, source: 'outreach', when: touchedB.when, step: 'touched', summary: 'Elena emailed the Bellhaven plant.'},
    {eventId: 'T01-e6', sourceRecordId: touchedA.id, source: 'salesforce', when: touchedA.when, step: 'touched', summary: 'Marcus called the corporate contact.'},
    {eventId: 'T01-e7', sourceRecordId: question.id, source: 'salesforce', when: question.when, step: 'note', summary: 'A rep asked why two owners were on the same group.'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Aldermere Fabrication',
    expectedPath: ['created', 'routed', 'owned', 'touched'],
    divergence: {eventId: 'T01-e4', step: 'touched'},
    events,
    marker: {
      cause: 'The rule "' + rule.name + '" read the billing location instead of the plant location, so the Bellhaven plant was routed to the EMEA partner queue and picked up a second owner.',
      owner: 'Asha Benjamin (Revenue Systems) owns the routing-rule fix; Mateo Reyes owns the plant-routing field definition.',
      decidingRecordIds: [rule.id, plant.id],
    },
  });

  const material = [
    {
      id: 'T01-material-thread',
      title: 'Thread with the two reps',
      kind: 'message' as const,
      text: 'Marcus: I have had Aldermere since the partner handed them to us. Elena: I picked up their Bellhaven plant three weeks ago and I have been emailing them. Why are we both in there?',
    },
    {
      id: 'T01-material-record',
      title: 'Aldermere Fabrication — account',
      kind: 'record' as const,
      text: 'Account Aldermere Fabrication (aldermerefab.com), region north-america, owner Marcus Whitfield. Child: Aldermere Bellhaven Plant (aldermerebellhaven.com), region emea, owner Elena Novak.',
    },
  ];

  return {jobId, persona: 'Tess', request, material, groundTruth};
}
