// M03 · Work a shift in the overflow queue (Mateo, investigate). The covering rep works a lead
// the overflow sheet re-queued. The trace follows the shift's own records and marks the step
// that breaks under load: the rule re-queues the lead before any owner is assigned, so the rep
// works it unowned. The cause is the rule, not staffing.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeActivity, placeLead} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'M03' as const;

export const request = [
  'I covered the overflow shift yesterday. Follow the shift\'s records on Halbrook Fabrication',
  'with the covering rep and show me where they repeated work or left the normal workflow, so I',
  'can tell whether the constraint is a rule or staffing. Give the manager the precise step that',
  'breaks under load.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {owen, sara, asha} = builder.cast();

  const inboundRule = builder.routingRule({
    name: 'Inbound to North America',
    condition: 'A new inbound lead in North America goes to the North America inbound queue.',
    fieldsRead: ['region'],
    assigns: {kind: 'queue', value: 'north-america-inbound'},
    ownerUserId: sara.id,
    active: true,
  });
  // The overflow catch-all fires on every refreshed overflow sheet, so a lead already in the
  // work can be re-queued after it was routed.
  const overflowRule = builder.routingRule({
    name: 'Overflow catch-all',
    condition: 'A lead the overflow sheet names is re-queued to the overflow queue on every sheet refresh.',
    fieldsRead: ['overflowSheet'],
    assigns: {kind: 'queue', value: 'overflow'},
    ownerUserId: asha.id,
    active: true,
  });

  const lead = placeLead(builder, {company: 'Halbrook Fabrication', queue: 'inbound', ownerUserId: null, region: 'north-america', createdAt: iso(at(-9, 8)), source: 'marketing'});
  const raised = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'marketing', type: 'form-fill', when: iso(at(-9, 8)), detail: 'Requested a fabrication capacity review.', whoLabel: 'Marketing form'});
  const queued = builder.fieldHistory({object: 'lead', recordId: lead.id, field: 'queue', oldValue: null, newValue: 'north-america-inbound', at: iso(at(-9, 9)), changedBy: {kind: 'rule', name: inboundRule.name}});
  const requeued = builder.fieldHistory({object: 'lead', recordId: lead.id, field: 'queue', oldValue: 'north-america-inbound', newValue: 'overflow', at: iso(at(-8, 9)), changedBy: {kind: 'rule', name: overflowRule.name}});
  const worked = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'outreach', type: 'email', when: iso(at(-8, 11)), detail: 'Worked the lead from the overflow queue before anyone owned it.', whoUserId: owen.id});
  const logged = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-8, 12)), detail: 'The overflow sheet re-queued this lead after it was routed, so I picked it up by hand.', whoUserId: owen.id});

  const events: PlacedEvent[] = [
    {eventId: 'M03-e1', sourceRecordId: raised.id, source: 'marketing', when: raised.when, step: 'raised', summary: 'The lead was created from a marketing form.'},
    {eventId: 'M03-e2', sourceRecordId: queued.id, source: 'salesforce', when: queued.at, step: 'queued', summary: 'The lead routed to the North America inbound queue.'},
    {eventId: 'M03-e3', sourceRecordId: requeued.id, source: 'salesforce', when: requeued.at, step: 'queued', summary: 'The overflow sheet re-queued the lead to the overflow queue before any owner was set.'},
    {eventId: 'M03-e4', sourceRecordId: worked.id, source: 'outreach', when: worked.when, step: 'worked', summary: 'The covering rep worked the lead from the overflow queue, unowned.'},
    {eventId: 'M03-e5', sourceRecordId: logged.id, source: 'salesforce', when: logged.when, step: 'logged', summary: 'The rep noted that the overflow sheet re-queued the lead after routing.'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Halbrook Fabrication',
    expectedPath: ['raised', 'queued', 'assigned', 'worked'],
    divergence: {eventId: 'M03-e3', step: 'assigned'},
    events,
    marker: {
      cause: 'The rule "Overflow catch-all" re-queued the lead to the overflow queue before an owner was assigned, so the assignment step never happened and the covering rep worked the lead by hand.',
      owner: 'Asha Benjamin (Revenue Operations) owns the overflow catch-all rule and its fix.',
      decidingRecordIds: [overflowRule.id, requeued.id],
    },
  });

  const material = [
    {
      id: 'M03-material-shift',
      title: 'Overflow shift note',
      kind: 'message' as const,
      text: 'Overflow shift, Owen Brennan. Halbrook Fabrication appeared on the overflow sheet twice before I got to it. I emailed them at 11:00 and logged a note; I could not find an owner on the record, so I picked it up myself rather than wait.',
    },
    {
      id: 'M03-material-sheet',
      title: 'overflow-sheet.csv',
      kind: 'file' as const,
      text: 'lead,queue,refresh\nHalbrook Fabrication,overflow,2026-10-25 09:00\nHalbrook Fabrication,overflow,2026-10-26 09:00\n',
    },
  ];

  return {jobId, persona: 'Mateo', request, material, groundTruth};
}
