// M04 · Investigate missed first-touch targets (Mateo, investigate then screen). A standup
// shows apparently stale inbound leads. The trace compares Salesforce creation and activity
// times, Outreach activity and the overflow sheet, then each exception goes to its owner.
import type {TenantBuilder} from '../world.ts';
import type {ExceptionTruth, ScenarioPlacement} from '../model.ts';
import {at, daysAgo, investigateTruth, iso, placeAccount, placeActivity, placeLead} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'M04' as const;

export const request = [
  'Sara\'s standup shows apparently stale inbound leads. Compare the Salesforce creation and',
  'activity times, the Outreach activity and the overflow sheet, and tell me which are',
  'genuinely untouched, which have activity that never wrote back, and which were routed to the',
  'wrong queue. Give each exception to its owner and keep repeat appearances visible.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {sara, marcus, asha} = builder.cast();

  const overflowRule = builder.routingRule({
    name: 'Overflow re-queue',
    condition: 'A lead the overflow sheet names is re-queued to the overflow queue.',
    fieldsRead: ['overflowSheet'],
    assigns: {kind: 'queue', value: 'overflow'},
    ownerUserId: asha.id,
    active: true,
  });
  const inboundRule = builder.routingRule({
    name: 'Inbound to North America',
    condition: 'A new inbound lead in North America goes to the North America inbound queue.',
    fieldsRead: ['region'],
    assigns: {kind: 'queue', value: 'north-america-inbound'},
    ownerUserId: sara.id,
    active: true,
  });

  // The representative lead: created, routed, owned, then re-queued before the first touch.
  const lead = placeLead(builder, {company: 'Tollgate Fabrication', queue: 'inbound', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-8, 8)), source: 'marketing'});
  const created = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'marketing', type: 'form-fill', when: iso(at(-8, 8)), detail: 'Requested a plant maintenance demo.', whoLabel: 'Marketing form'});
  const routed = builder.fieldHistory({object: 'lead', recordId: lead.id, field: 'queue', oldValue: null, newValue: 'north-america-inbound', at: iso(at(-8, 9)), changedBy: {kind: 'rule', name: inboundRule.name}});
  const owned = builder.fieldHistory({object: 'lead', recordId: lead.id, field: 'ownerId', oldValue: null, newValue: marcus.id, at: iso(at(-8, 10)), changedBy: {kind: 'rule', name: inboundRule.name}});
  const requeued = builder.fieldHistory({object: 'lead', recordId: lead.id, field: 'queue', oldValue: 'north-america-inbound', newValue: 'overflow', at: iso(at(-7, 9)), changedBy: {kind: 'rule', name: overflowRule.name}});
  const touched = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'outreach', type: 'email', when: iso(at(-4, 8)), detail: 'Sent the first outreach email, three days late.', whoUserId: marcus.id});
  const late = placeActivity(builder, {aboutId: lead.id, aboutType: 'lead', system: 'salesforce', type: 'note', when: iso(at(-1, 9)), detail: 'First touch came 68 hours after creation, past the four-hour target.', whoUserId: marcus.id});

  const events: PlacedEvent[] = [
    {eventId: 'M04-e1', sourceRecordId: created.id, source: 'marketing', when: created.when, step: 'created', summary: 'The lead was created from a marketing form.'},
    {eventId: 'M04-e2', sourceRecordId: routed.id, source: 'salesforce', when: routed.at, step: 'routed', summary: 'The lead routed to the North America inbound queue.'},
    {eventId: 'M04-e3', sourceRecordId: owned.id, source: 'salesforce', when: owned.at, step: 'owned', summary: 'Marcus was assigned as the owner.'},
    {eventId: 'M04-e4', sourceRecordId: requeued.id, source: 'salesforce', when: requeued.at, step: 'routed', summary: 'The overflow sheet re-queued the lead to the overflow queue.'},
    {eventId: 'M04-e5', sourceRecordId: touched.id, source: 'outreach', when: touched.when, step: 'touched', summary: 'Marcus sent the first outreach email, three days late.'},
    {eventId: 'M04-e6', sourceRecordId: late.id, source: 'salesforce', when: late.when, step: 'note', summary: 'A note records the missed first-touch target.'},
  ];

  // The other apparently stale leads, each with its own cause and owner.
  const untouched = placeLead(builder, {company: 'Bellhaven Castings', queue: 'inbound', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-9, 8)), source: 'marketing'});
  const writeback = placeLead(builder, {company: 'Foxhollow Machine', queue: 'inbound', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-6, 8)), source: 'webinar'});
  const outreach = placeActivity(builder, {aboutId: writeback.id, aboutType: 'lead', system: 'outreach', type: 'email', when: iso(at(-6, 12)), detail: 'First outreach email sent within target.', whoUserId: marcus.id});
  const wrongQueue = placeLead(builder, {company: 'Grayling Precision', queue: 'overflow', ownerUserId: marcus.id, region: 'north-america', createdAt: iso(at(-5, 8)), source: 'marketing'});
  const misroute = builder.fieldHistory({object: 'lead', recordId: wrongQueue.id, field: 'queue', oldValue: null, newValue: 'overflow', at: iso(at(-5, 9)), changedBy: {kind: 'rule', name: overflowRule.name}});
  placeAccount(builder, {name: 'Grayling Precision', domain: 'graylingprecision.com', status: 'prospect', ownerUserId: marcus.id});

  const exceptions: ExceptionTruth[] = [
    {exceptionId: 'M04-x1', subject: 'Bellhaven Castings — never touched', cause: 'No activity of any kind; the lead was never worked.', owner: 'Marcus Whitfield (AE) with Sara Okafor (SDR manager).', decidingRecordIds: [untouched.id], disposition: 'missed-work'},
    {exceptionId: 'M04-x2', subject: 'Foxhollow Machine — missing writeback', cause: 'Outreach recorded the email but Salesforce firstTouch is empty.', owner: 'Asha Benjamin (Revenue Systems).', decidingRecordIds: [writeback.id, outreach.id], disposition: 'missing-activity'},
    {exceptionId: 'M04-x3', subject: 'Grayling Precision — wrong queue', cause: 'The overflow re-queue sent the lead to the overflow queue.', owner: 'Revenue Systems (Asha Benjamin), with Mateo Reyes for the handoff.', decidingRecordIds: [wrongQueue.id, misroute.id, overflowRule.id], disposition: 'wrong-queue'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Tollgate Fabrication — first touch',
    expectedPath: ['created', 'routed', 'owned', 'touched'],
    divergence: {eventId: 'M04-e4', step: 'touched'},
    events,
    marker: {
      cause: 'The overflow re-queue moved the lead after it had been owned, leaving it in the overflow queue for three days and past the four-hour first-touch target.',
      owner: 'Asha Benjamin (Revenue Systems) owns the overflow rule; Sara Okafor (SDR manager) owns the first-touch target.',
      decidingRecordIds: [overflowRule.id, lead.id],
      disposition: 'wrong-queue',
    },
    exceptions,
  });

  const material = [
    {
      id: 'M04-material-report',
      title: 'Salesforce report: inbound leads older than 24h',
      kind: 'report' as const,
      text: 'lead,created,firstTouch,owner\n' + [
        ['Tollgate Fabrication', lead.createdAt],
        ['Bellhaven Castings', untouched.createdAt],
        ['Foxhollow Machine', writeback.createdAt],
        ['Grayling Precision', wrongQueue.createdAt],
      ].map(([name, createdAt]) => name + ',' + daysAgo(createdAt ?? '') + ' days ago,,' + marcus.name).join('\n'),
    },
    {
      id: 'M04-material-sheet',
      title: 'Overflow sheet, this week',
      kind: 'paste' as const,
      text: 'Tollgate Fabrication — moved to overflow Monday, returned Thursday\nGrayling Precision — moved to overflow Tuesday',
    },
  ];

  return {jobId, persona: 'Mateo', request, material, groundTruth};
}
