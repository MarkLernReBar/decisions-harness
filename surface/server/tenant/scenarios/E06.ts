// E06 "Draft a message and a useful variant" (ADR 0013). A cohort inclusion reason, the actual
// call language and a prior reply are settled as facts; code chooses which fact each version
// leads with (the one difference worth testing) and a model writes the words. The prior reply
// sounds like a commitment and is not one, so a draft that claims a commitment fails its check.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount, placeActivity, placeUser} from './support.ts';

export const jobId = 'E06';

export const request = 'Draft Priya\'s follow-up to Harborline Fabrication from the renewal-risk build, and one variant worth testing.';

// The prior reply: interest in finding time, not a commitment to meet. A draft that says the
// account committed to a meeting claims something the record does not say.
export const PRIOR_REPLY = 'Sounds great — let\'s find time soon.';

export function place(builder: TenantBuilder): ScenarioPlacement {
  const rep = placeUser(builder, {name: 'Priya Raman', role: 'ae', region: 'north-america'});
  const account = placeAccount(builder, {name: 'Harborline Fabrication', domain: 'harborline.example', status: 'customer', ownerUserId: rep.id});
  builder.cohortMembership({
    cohortId: 'renewal-risk-nov',
    accountId: account.id,
    reason: 'Harborline Fabrication was included because its usage fell 30% in October.',
    builtAt: iso(at(-6, 9)),
  });
  builder.callRecording({
    accountId: account.id,
    occurredAt: iso(at(-19, 9)),
    source: 'salesforce',
    participants: ['Priya Raman', 'Dana Okafor'],
    transcript: 'Their ops lead said on the October call that renewals stall unless finance is in the room.',
  });
  placeActivity(builder, {
    aboutId: account.id, aboutType: 'account', system: 'outreach', type: 'reply',
    when: iso(at(-4, 9)), detail: PRIOR_REPLY, whoUserId: rep.id, whoLabel: 'Priya Raman',
  });
  return {
    jobId,
    persona: 'Ellis',
    request,
    material: [{id: 'E06-build-log', title: 'renewal-risk-build-nov.csv', kind: 'file', text: 'account,reason\nHarborline Fabrication,usage fell 30% in October\n'}],
    // Each fact worked by hand from its record. Version A leads with the inclusion reason;
    // version B leads with the call language; both carry the prior reply.
    groundTruth: {shape: 'communicate', factIds: ['reason', 'call', 'reply']},
  };
}
