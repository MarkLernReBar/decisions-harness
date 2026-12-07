// E14 · Triage competing requests for more accounts (Ellis, screen -> plan). Three stakeholders
// ask for more accounts near quarter end. The screen holds each ask against the queue the account
// is already in, the rep who would work it and the account's own state, and the plan sizes what
// runs and what waits against the capacity and the experiment allowance the records hold — with
// the person who authorizes an override named from the allowance's own record.
//
// The records the job reads, and the awkward ones its own words imply:
// - each ask is a row, keyed by its own title, and names the audience it is about through the
//   account domain its requester gave;
// - the current queue: the prior cohort the ask's audience is already in, so an ask that
//   duplicates the queue is declined with that reason;
// - the reps' capacity: the account whose owner has left has no rep to work the ask, so it waits
//   for one;
// - an ask that waits on an open opportunity, an ask declined because we already have the account
//   as a customer and one declined because it asked not to be contacted;
// - a row the records cannot settle: "Partner referrals — Q1", whose requester gave no domain;
// - the reps' capacity and the experiment allowance for the period, each on its own record, and
//   the capacity plan whose approver authorizes an override.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeOpportunity} from './support.ts';

export const jobId = 'E14' as const;

export const request = [
  'Three teams are asking for more accounts before quarter end and we cannot run them all at',
  'once. Compare each ask with the queue we already have, the allowance we are working within and',
  'the rep capacity that is actually there, then scope, defer or decline each one with a reason.',
  'Tell the requester what will run, what will wait, and who has to authorize an override.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, marcus, elena, tobias, amara} = builder.cast();

  // The audience each ask is about. One is already in the current queue, one is a customer, one
  // asked not to be contacted, one has a rep who has left, one has an open opportunity, and two
  // are clean. The last ask's requester gave no domain at all.
  const halcyon = placeAccount(builder, {
    name: 'Halcyon Foods', domain: 'halcyonfoods.example', status: 'prospect',
    ownerUserId: marcus.id, createdAt: iso(at(-400, 9)),
  });
  const wexley = placeAccount(builder, {
    name: 'Wexley Cold Storage', domain: 'wexleycold.example', status: 'prospect',
    ownerUserId: elena.id, createdAt: iso(at(-210, 9)),
  });
  const larkspur = placeAccount(builder, {
    name: 'Larkspur Logistics', domain: 'larkspurlogistics.example', status: 'prospect',
    ownerUserId: tobias.id, createdAt: iso(at(-320, 9)),
  });
  const sable = placeAccount(builder, {
    name: 'Sable Foods', domain: 'sablefoods.example', status: 'customer',
    implementation: 'live', ownerUserId: marcus.id, createdAt: iso(at(-700, 9)),
  });
  const tollgate = placeAccount(builder, {
    name: 'Tollgate Cold Chain', domain: 'tollgatecold.example', status: 'prospect',
    ownerUserId: elena.id, createdAt: iso(at(-180, 9)),
  });
  const bramblewick = placeAccount(builder, {
    name: 'Bramblewick Provisions', domain: 'bramblewickprovisions.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-150, 9)),
  });
  const marrowfield = placeAccount(builder, {
    name: 'Marrowfield Provisions', domain: 'marrowfieldprovisions.example', status: 'prospect',
    ownerUserId: ellis.id, createdAt: iso(at(-140, 9)), doNotContact: true,
  });

  // The current queue Halcyon's audience is already in, so the ask duplicates it.
  builder.priorCohort({
    name: 'Q4 plant list — already queued',
    createdAt: iso(at(-25, 9)),
    memberAccountIds: [halcyon.id],
    source: 'sequencer',
  });
  // The opportunity Tollgate's ask waits for.
  placeOpportunity(builder, {
    accountId: tollgate.id, name: 'Tollgate Cold Chain — plant benchmark', stage: 'proposal',
    amount: 140_000, ownerUserId: elena.id, createdAt: iso(at(-40, 9)),
  });

  // The capacity the reps have this period, on the approved plan's own line, and the allowance
  // the experiment works within, on the provider contract: one credit per list build. The plan
  // the capacity sits under names who authorizes an override.
  const allowancePlan = builder.capacityPlan({
    name: 'Q4 experiment allowance', approvedByUserId: amara.id, approvedAt: iso(at(-20, 9)),
  });
  // Fewer list builds than there are runnable asks: the request says the teams cannot run them
  // all at once, so the records have to show it.
  builder.capacityPlanLine({
    planId: allowancePlan.id, period: 'Q4', region: 'north-america', amount: 1,
    seatId: null, planStatus: 'approved',
  });
  // One credit is one list build, so the allowance the plan works within is what the contract
  // has left: the credits it commits less the credits the cohort has already used.
  builder.enrichmentContract({
    provider: 'apollo', cohort: 'q4-experiment', period: 'Q4',
    committedCredits: 4, usedCredits: 1, unitCostUsd: 25, ownerUserId: ellis.id,
  });

  const material = [
    {
      id: 'E14-material-asks',
      title: 'Competing requests for more accounts',
      kind: 'file' as const,
      text: csvText(
        ['Ask', 'Audience domain', 'Requested', 'Account'],
        [
          ['Double the Halcyon plant list', 'halcyonfoods.example', '400 accounts', halcyon.id],
          ['Food and beverage plants — 400 more', 'wexleycold.example', '400 accounts', wexley.id],
          ['Benelux expansion list', 'larkspurlogistics.example', '250 accounts', larkspur.id],
          ['Renewal saves — Q4', 'sablefoods.example', '150 accounts', sable.id],
          ['Cold storage plants — 250 more', 'tollgatecold.example', '250 accounts', tollgate.id],
          ['Midwest bakeries — 300 more', 'bramblewickprovisions.example', '300 accounts', bramblewick.id],
          ['Partner referrals — Q1', '', '200 accounts', ''],
          ['Marrowfield wholesale list', 'marrowfieldprovisions.example', '150 accounts', marrowfield.id],
        ],
      ),
    },
    {
      id: 'E14-material-allowance',
      title: 'The capacity and the allowance this period',
      kind: 'file' as const,
      text: csvText(
        ['capacity', 'allowance', 'plan'],
        [['Q4', 'q4-experiment', 'Q4 experiment allowance']],
      ),
    },
    {
      id: 'E14-material-asks-words',
      title: 'What each team asked for',
      kind: 'message' as const,
      text: 'Marketing asks for 400 more food and beverage plants; Sales asks for the Benelux '
        + 'expansion list; Partners asks for 200 referral accounts. Each ask is a list build this '
        + 'quarter. The current queue, the experiment allowance and the reps who would work the '
        + 'lists decide what runs.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'screen',
          policy: [
            'The ask names an account we already have as a customer → decline.',
            'The ask names an account that asked not to be contacted → decline.',
            'The ask duplicates the current queue → decline.',
            'The ask names an account whose rep has left → hold, waiting for a rep.',
            'The ask names an account with an open opportunity → hold, waiting for the opportunity.',
            'Nothing binds → run.',
            'The row names no domain and no account → can\'t check.',
          ],
          candidates: [
            {
              candidateId: 'e14-01',
              subject: 'Double the Halcyon plant list',
              disposition: 'exclude',
              checks: ['prior-cohort-membership'],
              reason: 'Halcyon Foods was in the prior cohort "Q4 plant list — already queued".',
              decidingRecordIds: [halcyon.id],
            },
            {
              candidateId: 'e14-02',
              subject: 'Food and beverage plants — 400 more',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [wexley.id],
            },
            {
              candidateId: 'e14-03',
              subject: 'Benelux expansion list',
              disposition: 'hold',
              checks: ['owner-departed'],
              reason: 'The owner Tobias Hagen has departed and cannot work the row.',
              decidingRecordIds: [tobias.id],
            },
            {
              candidateId: 'e14-04',
              subject: 'Renewal saves — Q4',
              disposition: 'exclude',
              checks: ['customer'],
              reason: 'Sable Foods is an existing customer.',
              decidingRecordIds: [sable.id],
            },
            {
              candidateId: 'e14-05',
              subject: 'Cold storage plants — 250 more',
              disposition: 'hold',
              checks: ['open-opportunity'],
              reason: 'An opportunity for Tollgate Cold Chain is still open.',
              decidingRecordIds: [tollgate.id],
            },
            {
              candidateId: 'e14-06',
              subject: 'Midwest bakeries — 300 more',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [bramblewick.id],
            },
            {
              candidateId: 'e14-07',
              subject: 'Partner referrals — Q1',
              disposition: "can't check",
              checks: ['missing-domain'],
              reason: 'The row has no domain and no account name matched, so the check cannot run.',
              decidingRecordIds: [],
            },
            {
              candidateId: 'e14-08',
              subject: 'Marrowfield wholesale list',
              disposition: 'exclude',
              checks: ['do-not-contact'],
              reason: 'Marrowfield Provisions carries a do-not-contact flag.',
              decidingRecordIds: [marrowfield.id],
            },
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'plan',
          scenarioId: 'E14-scenario',
          // A second SDR picks up the overflow: the operator moves the capacity and both cases
          // and the gap recalculate.
          change: {stepId: 'capacity', scenario: 2},
          steps: [
            {stepId: 'runs', baseline: 2, scenario: 2, gap: 0},
            {stepId: 'waits', baseline: 2, scenario: 2, gap: 0},
            {stepId: 'capacity', baseline: 1, scenario: 2, gap: 1},
            {stepId: 'committed', baseline: 4, scenario: 4, gap: 0},
            {stepId: 'used', baseline: 1, scenario: 1, gap: 0},
            {stepId: 'allowance', baseline: 3, scenario: 3, gap: 0},
            {stepId: 'start-now', baseline: 1, scenario: 2, gap: 1},
            {stepId: 'deferred', baseline: 1, scenario: 0, gap: -1},
            {stepId: 'waits-total', baseline: 3, scenario: 2, gap: -1},
            {stepId: 'allowance-left', baseline: 2, scenario: 1, gap: -1},
          ],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'runs', from: 's1', itemIds: ['Food and beverage plants — 400 more', 'Midwest bakeries — 300 more']},
      {to: 's2', as: 'waits', from: 's1', itemIds: ['Benelux expansion list', 'Cold storage plants — 250 more']},
    ],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}