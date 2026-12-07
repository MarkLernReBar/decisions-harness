// E08 · Measure the cohort honestly (Ellis, measure). The sequencer reports eight results: eight
// replies and meetings. Five of them are inflated — two automatic replies, two meetings booked but
// never held, and one reply about an opportunity that was already in play. The honest count is
// three. RevOps settles the counting rules and Finance owns the revenue definitions.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount, placeUser} from './support.ts';

export const jobId = 'E08' as const;

export const request = [
  'Enough time has passed for replies and meetings to appear. Join the build logs, Outreach',
  'activity and CRM records, distinguish human from automatic replies, booked from held meetings,',
  'and new activity from an opportunity already in play, and retain wasted rep effort.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const nadia = placeUser(builder, {name: 'Mira Chandra', role: 'ops', region: 'north-america'});
  const rina = placeUser(builder, {name: 'Ravi Menon', role: 'ops', region: 'north-america'});
  const ellis = placeUser(builder, {name: 'Jaya Pillai', role: 'ops', region: 'north-america'});
  const account = placeAccount(builder, {name: 'Lantern Fabrication', domain: 'lantern.example', ownerUserId: nadia.id});
  const inPlayOpp = builder.opportunity({accountId: account.id, name: 'Lantern rollout', stage: 'proposal', open: true, amount: 80000, ownerUserId: nadia.id, createdAt: iso(at(-120, 9)), closeDate: iso(at(40, 9)), closedAt: null, source: 'salesforce'});

  const logs: {accountId: string; step: string; builtAt: string; outcome: 'built' | 'failed' | 'skipped'}[] = [
    {accountId: account.id, step: 'enrich', builtAt: iso(at(-20, 9)), outcome: 'built'},
    {accountId: account.id, step: 'sequence-load', builtAt: iso(at(-19, 9)), outcome: 'built'},
    {accountId: account.id, step: 'enroll', builtAt: iso(at(-18, 9)), outcome: 'built'},
    {accountId: account.id, step: 'reply-tracking', builtAt: iso(at(-17, 9)), outcome: 'failed'},
    {accountId: account.id, step: 'meeting-booking', builtAt: iso(at(-16, 9)), outcome: 'skipped'},
  ];
  for (const log of logs) builder.buildLog({cohort: 'spring-inbound', ...log, ownerUserId: ellis.id});

  const activity = (id: string, input: {type: 'reply' | 'meeting'; detail: string; whoUserId: string; extra: object}) =>
    builder.activity({system: 'outreach', type: input.type, whoUserId: input.whoUserId, whoLabel: 'Lindenfold rep', when: iso(at(-Number(id.slice(1)), 10)), detail: input.detail, aboutId: account.id, aboutType: 'account', ...input.extra});

  activity('a1', {type: 'reply', detail: 'Human reply asking for pricing.', whoUserId: nadia.id, extra: {replyKind: 'human', countable: true}});
  activity('a2', {type: 'reply', detail: 'Human reply asking for a call.', whoUserId: nadia.id, extra: {replyKind: 'human', countable: true}});
  activity('a3', {type: 'reply', detail: 'Out of office until Monday.', whoUserId: nadia.id, extra: {replyKind: 'automatic', autoSubmitted: true, countable: false}});
  activity('a4', {type: 'reply', detail: 'Automatic acknowledgement from the no-reply mailbox.', whoUserId: nadia.id, extra: {replyKind: 'automatic', autoSubmitted: true, countable: false}});
  activity('a5', {type: 'meeting', detail: 'Discovery call held.', whoUserId: nadia.id, extra: {meetingOutcome: 'held', countable: true}});
  activity('a6', {type: 'meeting', detail: 'Booked for next week.', whoUserId: nadia.id, extra: {meetingOutcome: 'booked', countable: false}});
  activity('a7', {type: 'meeting', detail: 'Booked then postponed.', whoUserId: nadia.id, extra: {meetingOutcome: 'booked', countable: false}});
  builder.activity({system: 'outreach', type: 'reply', whoUserId: rina.id, whoLabel: 'Lindenfold rep', when: iso(at(-1, 10)), detail: 'Reply about an opportunity already open.', aboutId: account.id, aboutType: 'account', replyKind: 'human', alreadyInPlay: true, countable: false});

  return {
    jobId, persona: 'Ellis', request,
    // The export names the build the scorecard is for and the account it covers, so the figures
    // join the build logs by cohort and the activity by the account it is about.
    material: [{id: 'E08-material-cohort', title: 'cohort-results.csv', kind: 'file' as const, text: 'result,count,cohort,account\nreplies,4,spring-inbound,' + account.id + '\nmeetings,4,spring-inbound,' + account.id + '\n'}],
    groundTruth: {
      shape: 'measure',
      figures: [
        {key: 'denominator', value: 5}, {key: 'negative-cases', value: 2}, {key: 'uncertain', value: 2},
        {key: 'reported', value: 8}, {key: 'honest', value: 3},
      ],
      reconciliation: {
        reconciliationId: 'reported-less-honest', left: 'reported', right: 'honest',
        differences: [
          {differenceId: 'automatic-replies', amount: 2, owner: 'Mira Chandra, RevOps', openQuestion: 'Are automatic replies counted as replies?'},
          {differenceId: 'booked-not-held', amount: 2, owner: 'Mira Chandra, RevOps', openQuestion: 'Are meetings booked but never held counted?'},
          {differenceId: 'already-in-play', amount: 1, owner: 'Ravi Menon, Finance', openQuestion: 'Are opportunities already in play counted as new results?'},
        ],
      },
    },
  };
}
