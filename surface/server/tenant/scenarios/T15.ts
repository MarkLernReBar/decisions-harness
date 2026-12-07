// T15 · Observe how a rep actually works (Tess, investigate). Tess sits beside a rep on a live
// record. The trace compares the rep's real path (open the record, send from the sequencer,
// log afterwards, update the stage) with the proposed process the workflow change assumes (open,
// log the call in Salesforce, update the stage), and names the screen the rep used and the
// assumption the observation overturned.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, investigateTruth, iso, placeAccount, placeActivity} from './support.ts';
import type {PlacedEvent} from './support.ts';

export const jobId = 'T15' as const;

export const request = [
  'I sat beside Marcus on Pellham Instruments while he worked it. Compare what he actually saw,',
  'clicked and bypassed with what the proposed process assumes, and record the screen he uses and',
  'the assumption the observation confirmed or overturned.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, amara} = builder.cast();

  const account = placeAccount(builder, {name: 'Pellham Instruments', domain: 'pellhaminstruments.example', status: 'prospect', ownerUserId: marcus.id, region: 'north-america', createdSource: 'salesforce'});

  const opened = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'page-view', when: iso(at(-3, 9)), detail: 'Opened the account record from the morning call list.', whoUserId: marcus.id});
  // The rep sent the follow-up from the sequencer before logging anything in the CRM.
  const emailed = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'outreach', type: 'email', when: iso(at(-3, 10)), detail: 'Sent the pricing follow-up from the sequencer, without logging the call first.', whoUserId: marcus.id});
  const logged = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-3, 11)), detail: 'Logged the discovery call in Salesforce after the follow-up went out.', whoUserId: marcus.id});
  const updated = builder.fieldHistory({object: 'account', recordId: account.id, field: 'stage', oldValue: 'prospect', newValue: 'qualified', at: iso(at(-3, 12)), changedBy: {kind: 'user', userId: marcus.id}});
  const reviewed = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-2, 9)), detail: 'Called the customer to confirm the next step, after the stage moved.', whoUserId: marcus.id});

  const events: PlacedEvent[] = [
    {eventId: 'T15-e1', sourceRecordId: opened.id, source: 'salesforce', when: opened.when, step: 'opened', summary: 'The rep opened the account record.'},
    {eventId: 'T15-e2', sourceRecordId: emailed.id, source: 'outreach', when: emailed.when, step: 'emailed', summary: 'The rep sent the follow-up from the sequencer before logging the call.'},
    {eventId: 'T15-e3', sourceRecordId: logged.id, source: 'salesforce', when: logged.when, step: 'logged', summary: 'The rep logged the discovery call in Salesforce afterwards.'},
    {eventId: 'T15-e4', sourceRecordId: updated.id, source: 'salesforce', when: updated.at, step: 'updated', summary: 'The stage moved to qualified.'},
    {eventId: 'T15-e5', sourceRecordId: reviewed.id, source: 'salesforce', when: reviewed.when, step: 'reviewed', summary: 'The rep called the customer to confirm the next step.'},
  ];

  const groundTruth = investigateTruth({
    subject: 'Pellham Instruments',
    expectedPath: ['opened', 'logged', 'updated'],
    divergence: {eventId: 'T15-e2', step: 'logged'},
    events,
    marker: {
      cause: 'The proposed process assumes the rep logs the call in Salesforce before contacting the customer; on Pellham Instruments the rep sent the follow-up from the sequencer first and logged the call afterwards.',
      owner: 'Amara Osei owns the workflow change and the assumption the observation overturned.',
      decidingRecordIds: [emailed.id],
    },
  });

  const material = [
    {
      id: 'T15-material-process',
      title: 'Proposed call workflow',
      kind: 'file' as const,
      text: 'Proposed process: the rep opens the account, logs the discovery call in Salesforce, then updates the stage. The change assumes the note is written in Salesforce while the call is fresh.',
    },
    {
      id: 'T15-material-observation',
      title: 'Observation notes — Pellham Instruments',
      kind: 'record' as const,
      text: '09:00 opened Pellham Instruments from the call list. 10:00 sent the pricing follow-up from the sequencer — Marcus said he does not log a call until he has something to log. 11:00 wrote the note in Salesforce. 12:00 moved the stage to qualified.',
    },
  ];

  return {jobId, persona: 'Tess', request, material, groundTruth};
}
