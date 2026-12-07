// T17 "Hand an investigation to another operator" (ADR 0013). An investigation's working
// records — its claim, the records behind it, its open question, the next permitted action and
// the draft as it stands on file — and two test results, one sandbox and one live, are settled as
// facts. The sandbox result's count is exact; a draft that rounds it is held to the record. The
// current draft is code's, written sentence by sentence from its record, so Maya can tell the
// inherited draft from the new brief.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeUser} from './support.ts';

export const jobId = 'T17';

export const request = 'Package the lead-feed investigation for Maya, with the current draft and the test results, then record what changed and Tess\'s open decisions.';

// The sandbox result's exact count: a draft that says "about 3,800" is held to the record.
export const SANDBOX_COUNT = '3,847';

// The draft the investigation already has on file, held as its own record.
export const CURRENT_DRAFT = 'The lead feed stopped for three hours on 2026-11-30. The connector log shows the feed restarted at 12:05 on 2026-11-30.';

export function place(builder: TenantBuilder): ScenarioPlacement {
  const maya = placeUser(builder, {name: 'Maya Iyer', role: 'ops', region: 'north-america'});
  const tess = placeUser(builder, {name: 'Tess Alvarez', role: 'manager', region: 'north-america'});
  const working = (id: string, subject: string, kind: 'claim' | 'record' | 'open-question' | 'next-action' | 'context', text: string, environment: 'sandbox' | 'live', ownerUserId: string): void => {
    builder.workingRecord({id, subject, kind, text, ownerUserId, environment, aboutId: null, recordedAt: iso(at(-3, 9))});
  };
  working('t17-claim', 'The lead feed stopped', 'claim', 'The lead feed stopped for three hours on 2026-11-30.', 'live', tess.id);
  working('t17-record', 'The connector log', 'record', 'The connector log shows the feed restarted at 12:05 on 2026-11-30.', 'live', tess.id);
  working('t17-question', 'Whose outage it was', 'open-question', 'Was the outage the vendor\'s or our scheduler\'s?', 'live', tess.id);
  working('t17-action', 'Re-run the sandbox replay', 'next-action', 'Re-run the sandbox replay before the adjusted check is published.', 'sandbox', maya.id);
  working('t17-changed', 'The claim was widened', 'record', 'The claim was widened to the vendor after the connector log was read.', 'sandbox', maya.id);
  working('t17-decision', 'Whether to publish the adjusted check', 'open-question', 'Tess decides whether the adjusted check is published to the on-call channel.', 'live', tess.id);
  working('t17-current-draft', 'Current draft: the lead-feed outage', 'context', CURRENT_DRAFT, 'live', tess.id);
  builder.testResult({id: 't17-sandbox-test', name: 'Sandbox replay', passed: true, summary: 'The adjusted check fired at ' + SANDBOX_COUNT + ' rows compared, and every one matched.', environment: 'sandbox', ranAt: iso(at(-2, 9)), aboutId: null});
  builder.testResult({id: 't17-live-test', name: 'Live replay', passed: false, summary: 'The live check missed the outage that started at 09:00.', environment: 'live', ranAt: iso(at(-1, 9)), aboutId: null});
  return {
    jobId,
    persona: 'Tess',
    request,
    material: [{id: 'T17-working-records', title: 'lead-feed-investigation.txt', kind: 'file', text: 'The lead-feed investigation\'s working records:\n' + ['The lead feed stopped', 'The connector log', 'Whose outage it was', 'Re-run the sandbox replay', 'The claim was widened', 'Whether to publish the adjusted check', 'Current draft: the lead-feed outage'].join('\n') + '\nTest results:\n' + ['Sandbox replay', 'Live replay'].join('\n') + '\n'}],
    // Each fact worked by hand from its record: the claim, the connector record, the open
    // question, the next action, the current draft, and the two test results (sandbox 3,847;
    // live missed 09:00), plus what changed and Tess's decision.
    groundTruth: {shape: 'communicate', factIds: ['claim', 'record', 'question', 'action', 'draft', 'sandbox-test', 'live-test', 'changed', 'decision']},
  };
}
