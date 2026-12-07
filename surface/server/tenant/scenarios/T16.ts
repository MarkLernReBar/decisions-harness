// T16 · Carry a sales promise into implementation (Tess, investigate -> change -> investigate).
//
// The trigger: CS discovers a commitment for the first time at kickoff. The work: reconstruct where
// capture and transfer failed, trial the prompt at close and the required check at kickoff
// scheduling so the rule catches the missed promises and lets the clean deals through, and record on
// each later kickoff whether CS learned of the promise in time.
//
// The records the job reads, and the awkward ones its own words imply:
// - Northwind Trading: a customer whose deal carried a promise that never reached CS. Its own
//   activities are the trace; the deal it holds is the miss the rule must catch.
// - The rule "Kickoff promise check": its typed condition matches a customer, so the miss is caught.
// - Two clean prospect accounts the material names: the rule must let them through.
// - Two kickoffs already scheduled at the clock (one with a CS notification before it, one without).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity} from './support.ts';

export const jobId = 'T16' as const;

export const request = [
  'CS found out about a commitment for the first time at kickoff. Reconstruct where capture and',
  'transfer failed from the opportunity history and the calls, then trial the prompt at close and the',
  'required check at kickoff scheduling so the rule catches the promises we missed and lets the clean',
  'deals through. Record on each later kickoff whether CS learned of the promise in time.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {owen, ellis} = builder.cast();
  const priya = builder.user({name: 'Priya Nair', email: 'priya.nair@lindenfold.example', role: 'cs', region: 'north-america', queue: 'cs', managerUserId: null, active: true, departedAt: null});

  const northwind = placeAccount(builder, {name: 'Northwind Trading', domain: 'northwindtrading.com', status: 'customer', implementation: 'live', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-300, 9))});
  const cleanA = placeAccount(builder, {name: 'Ravensmoor Trading', domain: 'ravensmoortrading.com', status: 'prospect', implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-60, 9))});
  const cleanB = placeAccount(builder, {name: 'Halden Grain', domain: 'haldengrain.com', status: 'prospect', implementation: 'not-started', ownerUserId: owen.id, region: 'north-america', createdAt: iso(at(-50, 9))});
  const missed = builder.opportunity({accountId: northwind.id, name: 'Northwind Trading — plant maintenance renewal', stage: 'closed-won', open: false, amount: 120_000, ownerUserId: owen.id, createdAt: iso(at(-40, 9)), closeDate: iso(at(-22, 9)), closedAt: iso(at(-21, 9)), source: 'salesforce'});

  // The trace: the promise at close, then the path that left it behind.
  const promised = placeActivity(builder, {aboutId: northwind.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-20, 10)), detail: 'The buyer asked for the plant maintenance benchmark to be carried into implementation.', whoUserId: owen.id});
  const missedTransfer = placeActivity(builder, {aboutId: northwind.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-18, 10)), detail: 'Kickoff was scheduled without the promise recorded anywhere CS could see it.', whoUserId: owen.id});
  const followUp = placeActivity(builder, {aboutId: northwind.id, aboutType: 'account', system: 'salesforce', type: 'email', when: iso(at(-16, 10)), detail: 'The implementation plan was sent without the benchmark commitment.', whoUserId: owen.id});
  const internal = placeActivity(builder, {aboutId: northwind.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-14, 10)), detail: 'The rep noted the benchmark as a follow-up, not a commitment.', whoUserId: owen.id});
  const review = placeActivity(builder, {aboutId: northwind.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-12, 10)), detail: 'The account team reviewed the renewal.', whoUserId: ellis.id});

  // The rule the trial writes.
  const rule = builder.routingRule({name: 'Kickoff promise check', condition: 'the account is a customer or a prospect', fieldsRead: ['status'], match: [{field: 'status', value: 'customer'}], assigns: {kind: 'queue', value: 'cs'}, ownerUserId: owen.id, active: false});

  // Two kickoffs already scheduled at the clock: one CS learned of in time, one it did not. The
  // notification that counts names the deal it is about.
  const dealA = builder.opportunity({accountId: cleanA.id, name: 'Ravensmoor Trading — pilot', stage: 'closed-won', open: false, amount: 40_000, ownerUserId: owen.id, createdAt: iso(at(-30, 9)), closeDate: iso(at(-6, 9)), closedAt: iso(at(-5, 9)), source: 'salesforce'});
  const dealB = builder.opportunity({accountId: cleanB.id, name: 'Halden Grain — pilot', stage: 'closed-won', open: false, amount: 30_000, ownerUserId: owen.id, createdAt: iso(at(-28, 9)), closeDate: iso(at(-5, 9)), closedAt: iso(at(-4, 9)), source: 'salesforce'});
  placeActivity(builder, {aboutId: cleanA.id, aboutType: 'account', system: 'salesforce', type: 'meeting', when: iso(at(-4, 10)), detail: 'Kickoff with the customer.', whoUserId: owen.id});
  placeActivity(builder, {aboutId: cleanA.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-5, 10)), detail: 'CS was told of the promise on ' + dealA.name + ' before the kickoff.', whoUserId: priya.id});
  placeActivity(builder, {aboutId: cleanB.id, aboutType: 'account', system: 'salesforce', type: 'meeting', when: iso(at(-3, 10)), detail: 'Kickoff with the customer.', whoUserId: owen.id});
  placeActivity(builder, {aboutId: cleanB.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-4, 10)), detail: 'Sent the QBR deck.', whoUserId: priya.id});

  const material = [
    {
      id: 'promise-check',
      title: 'The prompt at close and the check at kickoff scheduling',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Rule', 'Check', 'Field', 'Value', 'Clean deal'],
        [
          ['Northwind Trading', rule.name, 'the account is a customer', 'status', 'customer', cleanA.id],
          ['', '', '', '', '', cleanB.id],
        ],
      ),
    },
    {
      id: 'cs-note',
      title: 'What CS needs before a kickoff',
      kind: 'message' as const,
      text: 'CS defines the categories and Sales leadership reviews the rep-facing wording. A promise '
        + 'reaches CS only when the check fires before the kickoff is scheduled.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: 'Northwind Trading',
          expectedPath: ['promised', 'transferred'],
          timeline: [
            {eventId: promised.id, sourceRecordId: promised.id, source: 'salesforce', when: iso(at(-20, 10)), summary: 'The buyer asked for the benchmark to be carried into implementation.'},
            {eventId: missedTransfer.id, sourceRecordId: missedTransfer.id, source: 'salesforce', when: iso(at(-18, 10)), summary: 'Kickoff was scheduled without the promise recorded.'},
            {eventId: followUp.id, sourceRecordId: followUp.id, source: 'salesforce', when: iso(at(-16, 10)), summary: 'The implementation plan left the commitment out.'},
            {eventId: internal.id, sourceRecordId: internal.id, source: 'salesforce', when: iso(at(-14, 10)), summary: 'The rep noted the benchmark as a follow-up.'},
            {eventId: review.id, sourceRecordId: review.id, source: 'salesforce', when: iso(at(-12, 10)), summary: 'The account team reviewed the renewal.'},
          ],
          firstDivergence: {
            eventId: missedTransfer.id,
            step: 'transferred',
            whyFirst: 'Planted with the scenario: the kickoff was scheduled without the promise '
              + 'recorded, so the record left the expected path here. The event before it is the call '
              + 'where the promise was made, in order.',
            expectedEventIds: [promised.id],
          },
          cause: 'The kickoff was scheduled without the promise recorded, so the deal left the '
            + 'expected path at the transferred step; the promise never reached CS.',
          causeRecordIds: [missed.id],
          owner: 'Owen Brennan — the account owner.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'change',
          writes: [
            {recordId: rule.id, object: 'routing-rule', field: 'condition', before: 'the account is a customer or a prospect', after: 'the account is a customer'},
          ],
          controls: [
            {recordId: rule.id, object: 'routing-rule', field: 'name'},
          ],
        },
      },
      {
        stageId: 's3',
        fields: [
          {field: 'whether CS learned of the promise in time', value: 'Ravensmoor Trading: yes; Halden Grain: no'},
        ],
      },
    ],
    carries: [
      {to: 's2', as: 'misses', from: 's1', itemIds: [missed.id]},
    ],
  };

  return {jobId, persona: 'Tess', request, material, groundTruth: truth};
}
