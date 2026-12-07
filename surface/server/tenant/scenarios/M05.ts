// M05 · Check whether acceptance led to real work (Mateo, investigate then investigate). A new
// motion requires reps to click Accept. The trace follows one accepted lead: the acceptance was
// clicked in an end-of-day batch, no outreach followed, and the two facts are recorded so the
// manager and the step's designer can tell recorded compliance from leads actually worked.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeActivity, placeLead} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'M05' as const;

export const request = [
  'We rolled out the Accept step on the new motion last week and Tarnbrook Fabrication shows a',
  'click with no real work behind it. Compare the acceptance timestamp with the actual outreach and',
  'conversations, check for end-of-day batch clicks, and tell the SDR manager and the person who',
  'designed the step whether the gap is workload, training or a needless step — recorded compliance',
  'against leads actually worked.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, sara, asha} = builder.cast();

  const lead = placeLead(builder, {company: 'Tarnbrook Fabrication', source: 'marketing', queue: 'inbound', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-5, 8))});

  const created = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'marketing', type: 'form-fill', when: iso(at(-5, 8)), detail: 'Requested a fabricating capacity quote.', whoLabel: 'Marketing form'});
  const accepted = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'task', when: iso(at(-5, 18)), detail: 'Clicked Accept in the end-of-day batch.', whoUserId: marcus.id});
  const batch = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-5, 19)), detail: 'The Accept step was cleared for 63 leads in the end-of-day batch; no call, email or meeting was recorded for any of them that day.', whoUserId: marcus.id});
  const reopened = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'page-view', when: iso(at(-4, 9)), detail: 'Reopened the lead the next morning to check for outreach.', whoUserId: marcus.id});
  const reviewed = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-4, 10)), detail: 'Reviewed the batch with the SDR manager.', whoUserId: marcus.id});

  const events: PlacedEvent[] = [
    {eventId: 'M05-e1', sourceRecordId: created.id, source: 'marketing', when: created.when, step: 'created', summary: 'The lead was created from a marketing form.'},
    {eventId: 'M05-e2', sourceRecordId: accepted.id, source: 'salesforce', when: accepted.when, step: 'accepted', summary: 'The rep clicked Accept in the end-of-day batch.'},
    {eventId: 'M05-e3', sourceRecordId: batch.id, source: 'salesforce', when: batch.when, step: 'noted', summary: 'A note records the 63-lead end-of-day batch and that no outreach followed.'},
    {eventId: 'M05-e4', sourceRecordId: reopened.id, source: 'salesforce', when: reopened.when, step: 'reopened', summary: 'The lead was reopened the next morning to check for outreach.'},
    {eventId: 'M05-e5', sourceRecordId: reviewed.id, source: 'salesforce', when: reviewed.when, step: 'reviewed', summary: 'The batch was reviewed with the SDR manager.'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Tarnbrook Fabrication',
    expectedPath: ['created', 'accepted', 'worked'],
    divergence: {eventId: 'M05-e3', step: 'worked'},
    events,
    marker: {
      cause: 'The acceptance was clicked in the end-of-day batch and no outreach followed, so the recorded compliance is not work: the gap is a needless step rather than workload or training.',
      owner: 'Sara Okafor (SDR manager) and Asha Benjamin (who designed the step) own the response.',
      decidingRecordIds: [accepted.id, batch.id],
    },
    exceptions: [],
  });

  const material = [
    {
      id: 'M05-material-acceptance',
      title: 'Accept-step acceptance report',
      kind: 'report' as const,
      text: 'Accept step, week of 27 October. Leads accepted: 63. Acceptances between 18:30 and 19:00: 61. Leads with a call, email or meeting within two days of acceptance: 5.',
    },
    {
      id: 'M05-material-note',
      title: 'Rep note — Tarnbrook Fabrication',
      kind: 'record' as const,
      text: 'I clear the Accept queue at the end of the day so it stops showing red. Tarnbrook looked like the others; there was no real outreach after I clicked.',
    },
  ];

  return {jobId, persona: 'Mateo', request, material, groundTruth};
}
