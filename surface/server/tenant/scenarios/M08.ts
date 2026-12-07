// M08 · Check the first follow-up after an event (Mateo, investigate then screen). Field
// Marketing passed an attendee list to the regional teams. The trace samples attendees,
// compares plant location with billing location, inspects the receiving queue and verifies
// the first real touch, then sends named misroutes to their owners.
import type {TenantBuilder} from '../world.ts';
import type {ExceptionTruth, ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeAccount, placeActivity, placeLead} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'M08' as const;

export const request = [
  'Field Marketing handed the Automech Expo attendee list to the regional teams. Sample the',
  'attendees, compare plant location with billing location, inspect the receiving queue and',
  'verify the first real touch. Tell me which attendees still need follow-up and whether the',
  'handoff field can be trusted.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {sara, marcus, elena, asha} = builder.cast();

  const handoffRule = builder.routingRule({
    name: 'Attendee routing by billing location',
    condition: 'An event attendee is routed by the account\'s billing location rather than the plant location.',
    fieldsRead: ['billingLocation'],
    assigns: {kind: 'queue', value: 'north-america-inbound'},
    ownerUserId: asha.id,
    active: true,
  });

  // Subject attendee: a Coventry plant behind a North America HQ, routed to the wrong region.
  const subject = placeLead(builder, {company: 'Ravenshill Fabrication — Elin Marsh', domain: 'ravenshillfab.com', queue: 'inbound', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-12, 18)), source: 'webinar'});
  placeAccount(builder, {name: 'Ravenshill Fabrication', domain: 'ravenshillfab.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id});

  const attended = placeActivity(builder, {aboutId: subject.id, aboutType: 'lead', system: 'webinar', type: 'webinar-attendance', when: iso(at(-12, 18)), detail: 'Elin Marsh attended the Automech Expo session.', whoLabel: 'Automech Expo'});
  const handedOff = placeActivity(builder, {aboutId: subject.id, aboutType: 'lead', system: 'marketing', type: 'note', when: iso(at(-11, 9)), detail: 'Field Marketing passed the attendee list to the regional teams.', whoLabel: 'Field Marketing'});
  const routed = builder.fieldHistory({object: 'lead', recordId: subject.id, field: 'queue', oldValue: null, newValue: 'north-america-inbound', at: iso(at(-11, 10)), changedBy: {kind: 'rule', name: handoffRule.name}});
  const touched = placeActivity(builder, {aboutId: subject.id, aboutType: 'lead', system: 'outreach', type: 'email', when: iso(at(-10, 9)), detail: 'Marcus emailed the attendee, who works at the Coventry plant.', whoUserId: marcus.id});
  const spotted = placeActivity(builder, {aboutId: subject.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-2, 9)), detail: 'Mateo: this attendee is a Coventry plant, not the North America HQ.', whoUserId: marcus.id});

  const events: PlacedEvent[] = [
    {eventId: 'M08-e1', sourceRecordId: attended.id, source: 'webinar', when: attended.when, step: 'attended', summary: 'Elin Marsh attended the Automech Expo session.'},
    {eventId: 'M08-e2', sourceRecordId: handedOff.id, source: 'marketing', when: handedOff.when, step: 'handed-off', summary: 'Field Marketing passed the attendee list to the regional teams.'},
    {eventId: 'M08-e3', sourceRecordId: routed.id, source: 'salesforce', when: routed.at, step: 'routed', summary: 'The attendee was routed to the North America inbound queue on the billing address.'},
    {eventId: 'M08-e4', sourceRecordId: touched.id, source: 'outreach', when: touched.when, step: 'touched', summary: 'A North America rep emailed the attendee.'},
    {eventId: 'M08-e5', sourceRecordId: spotted.id, source: 'salesforce', when: spotted.when, step: 'note', summary: 'The misroute was spotted at a sample check.'},
  ];

  // Two more attendees: a correct route with no touch, and a second misroute.
  const cole = placeLead(builder, {company: 'Vantagepoint Precision — Cole Reyes', domain: 'vantagepointprecision.com', queue: 'inbound', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-12, 18)), source: 'webinar'});
  const petra = placeLead(builder, {company: 'Cinderwick Fabrication — Petra Novak', domain: 'cinderwickfab.com', queue: 'inbound', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-12, 18)), source: 'webinar'});
  placeAccount(builder, {name: 'Cinderwick Fabrication', domain: 'cinderwickfab.com', status: 'customer', implementation: 'live', ownerUserId: elena.id, region: 'emea'});

  const exceptions: ExceptionTruth[] = [
    {exceptionId: 'M08-x1', subject: 'Elin Marsh, Coventry plant — misroute', cause: 'Routed on the corporate billing address; the plant is in Coventry (EMEA).', owner: 'Field Marketing, with Revenue Systems for the handoff field.', decidingRecordIds: [subject.id, routed.id, handoffRule.id], disposition: 'hold'},
    {exceptionId: 'M08-x2', subject: 'Cole Reyes, Toledo plant — no touch', cause: 'Routed correctly to North America but no touch was recorded within 48 hours.', owner: 'Marcus Whitfield (AE).', decidingRecordIds: [cole.id], disposition: 'hold'},
    {exceptionId: 'M08-x3', subject: 'Petra Novak, Grenoble plant — misroute', cause: 'Routed to North America on the shared corporate domain.', owner: 'Revenue Systems (Asha Benjamin).', decidingRecordIds: [petra.id, handoffRule.id], disposition: 'hold'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Elin Marsh — first follow-up after Automech Expo',
    expectedPath: ['attended', 'handed-off', 'plant-checked', 'routed', 'touched'],
    divergence: {eventId: 'M08-e3', step: 'plant-checked'},
    events,
    marker: {
      cause: 'The handoff routed on the corporate billing location (the North America HQ) instead of the Coventry plant location, so the follow-up went to the wrong regional queue and the wrong rep.',
      owner: 'Revenue Systems (Asha Benjamin) owns the handoff field; Field Marketing owns the attendee list.',
      decidingRecordIds: [handoffRule.id, subject.id],
      disposition: 'hold',
    },
    exceptions,
  });

  const material = [
    {
      id: 'M08-material-list',
      title: 'Automech Expo attendee handoff (sample)',
      kind: 'file' as const,
      text: 'attendee,account,billingLocation,plantLocation,queue\nElin Marsh,Ravenshill Fabrication,North America HQ,Coventry UK,north-america-inbound\nCole Reyes,Vantagepoint Precision,Toledo OH,Toledo OH,north-america-inbound\nPetra Novak,Cinderwick Fabrication,North America HQ,Grenoble FR,north-america-inbound',
    },
    {
      id: 'M08-material-note',
      title: 'Note from Field Marketing',
      kind: 'paste' as const,
      text: 'We used the billing address on file for the handoff, as agreed. Let us know if the regional teams need the plant address instead.',
    },
  ];

  return {jobId, persona: 'Mateo', request, material, groundTruth};
}
