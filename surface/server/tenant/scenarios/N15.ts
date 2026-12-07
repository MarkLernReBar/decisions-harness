// N15 "Coach the analyst to run the review" (ADR 0013). Jules's first pass at the churn review is
// held as working records — the claim, the report behind it, the open question and the evidence
// the review asks for — and the coaching brief states each one, so the consequential issue is
// formed from the records rather than read from a pre-written verdict. Nothing is sent.
//
// The awkward records the job's own words imply: a claim the report supports and an open question
// that looks settled and is not, so the brief states what the records hold rather than a verdict.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeUser} from './support.ts';

export const jobId = 'N15';

export const request = 'Jules has finished a first pass on the churn review and presents to the VP next week. Review the reasoning on the ambiguous records, ask for the supporting evidence, and hand the judgment back to Jules to explain.';

export function place(builder: TenantBuilder): ScenarioPlacement {
  // One person is one record: N04 already places Nadia Iqbal, so the coach is that record.
  const nadia = builder.users.find((user) => user.name === 'Nadia Iqbal') ?? placeUser(builder, {name: 'Nadia Iqbal', role: 'manager', region: 'north-america'});
  const jules = placeUser(builder, {name: 'Jules Ferrand', role: 'cs', region: 'emea', managerUserId: nadia.id});
  const working = (subject: string, kind: 'claim' | 'record' | 'open-question' | 'next-action' | 'context', text: string): string => {
    const record = builder.workingRecord({subject, kind, text, ownerUserId: jules.id, environment: 'live', aboutId: null, recordedAt: iso(at(-4, 9))});
    return record.id;
  };
  working('The EMEA churn claim', 'claim', 'The EMEA renewal churn is a coverage problem rather than a pricing problem.');
  working('The churn report', 'record', 'The churn report shows 18 of 22 cancelled EMEA renewals were on accounts with no assigned CS owner.');
  working('Whether coverage or pricing', 'open-question', 'Whether the EMEA churn is a coverage problem or a pricing problem is not yet settled.');
  working('Re-run the churn report by segment', 'next-action', 'Jules re-runs the churn report by segment before the review.');
  working('Jules keeps this set private', 'context', 'Jules keeps this working set private until the review is presented.');
  return {
    jobId,
    persona: 'Nadia',
    request,
    material: [{
      id: 'N15-material-working',
      title: 'churn-review-working-records.md',
      kind: 'file',
      text: 'Jules\'s first pass on the churn review:\n' + ['The EMEA churn claim', 'The churn report', 'Whether coverage or pricing', 'Re-run the churn report by segment', 'Jules keeps this set private'].join('\n') + '\n',
    }],
    groundTruth: {
      shape: 'communicate',
      factIds: ['claim', 'report', 'question', 'evidence'],
    },
  };
}
