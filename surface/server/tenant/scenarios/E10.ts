// E10 · Learn from the accounts reps discard (Ellis, investigate -> change).
//
// The trigger: SDRs ignore, delete or work around rows. The work: review the discarded accounts with
// the reps' recorded reasons, separate wrong identity, poor fit and weak timing, find the top cause —
// the input rule that made the waste — with the discards that show it, change that rule, and install
// the instrument the next cohort check reads.
//
// The records the job reads, and the awkward ones its own words imply:
// - Four discarded accounts, each with a rep's recorded reason naming its class. Two are wrong
//   identity (the top class), one poor fit, one weak timing — so the top cause is not a tie.
// - The region-owner rule the top class's discards fall under: the producer the change edits.
// - A second rule the same owner holds: the control the change must leave alone.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity} from './support.ts';

export const jobId = 'E10' as const;

export const request = [
  'The reps keep ignoring or deleting rows. Review the discarded accounts with the reasons they',
  'recorded, separate wrong identity, poor fit and weak timing, and find the rule that made the waste',
  'with the discards that show it. Change that rule and give the next cohort check something to read.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, owen} = builder.cast();

  // The rule the top class's discards fall under, and a second rule the same owner holds.
  const rule = builder.routingRule({name: 'Latam inbound', condition: 'the account is in latam', fieldsRead: ['region'], match: [{field: 'region', value: 'latam'}], assigns: {kind: 'region-owner', value: owen.id}, ownerUserId: owen.id, active: true, policySet: 'latam-territory'});
  const sibling = builder.routingRule({name: 'Latam enterprise', condition: 'the account is an enterprise in latam', fieldsRead: ['region'], match: [{field: 'region', value: 'apac'}], assigns: {kind: 'queue', value: 'enterprise'}, ownerUserId: owen.id, active: true, policySet: 'latam-territory'});

  const discarded = [
    {name: 'Alderney Fabrication', domain: 'alderneyfab.com', reason: 'wrong-identity', detail: 'The rep could not tell which company it was.'},
    {name: 'Bellhaven Works', domain: 'bellhavenworks.com', reason: 'wrong-identity', detail: 'The row named a company we already have under another name.'},
    {name: 'Cobbleworth Group', domain: 'cobbleworth.com', reason: 'poor-fit', detail: 'Too small for the segment.'},
    {name: 'Dunmoor Supplies', domain: 'dunmoorsupplies.com', reason: 'weak-timing', detail: 'The renewal is two quarters away.'},
    {name: 'Elderfen Castings', domain: 'elderfencastings.com', reason: 'unusable-copy', detail: 'The template came out unreadable and the rep would not send it.'},
  ].map((entry) => {
    const account = placeAccount(builder, {name: entry.name, domain: entry.domain, status: 'prospect', implementation: 'not-started', ownerUserId: owen.id, region: 'latam', createdAt: iso(at(-60, 9))});
    // The picklist a real CRM keeps on the record: the rep's own recorded category.
    account.disqualificationReason = entry.reason;
    const reason = placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'salesforce', type: 'note', when: iso(at(-8, 9)), detail: entry.detail, whoUserId: ellis.id});
    return {account, reason, classId: entry.reason};
  });

  const material = [
    {
      id: 'discards',
      title: 'Discarded rows this month',
      kind: 'file' as const,
      text: csvText(['Record'], discarded.map((entry) => [entry.account.id])),
    },
    {
      id: 'new-condition',
      title: 'The condition the rule should carry',
      kind: 'file' as const,
      text: csvText(['New condition', 'Why'], [['the account is in latam and its name resolves to one account', 'the wrong-identity discards named two accounts at once']]),
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'investigate',
          subject: discarded[0]!.account.name,
          expectedPath: ['discarded', 'grouped'],
          timeline: [
            ...discarded.map((entry) => ({eventId: entry.reason.id, sourceRecordId: entry.reason.id, source: 'salesforce', when: iso(at(-8, 9)), summary: entry.reason.detail})),
            {eventId: rule.id, sourceRecordId: rule.id, source: 'salesforce', when: iso(at(-7, 9)), summary: 'The rule the top class\'s discards fall under.'},
          ],
          firstDivergence: {
            eventId: rule.id,
            step: 'discarded',
            whyFirst: 'Planted with the scenario: the rule discarded the accounts under it, so the waste '
              + 'began here. The four reasons before it are in order.',
            expectedEventIds: [],
          },
          cause: 'The rule "Latam inbound" discarded two accounts as wrong identity; the '
            + 'expected step "discarded" is where the waste began.',
          causeRecordIds: [rule.id, discarded[0]!.account.id, discarded[1]!.account.id],
          owner: 'Owen Brennan — owns the rule.',
          exceptions: [],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'change',
          writes: [
            {recordId: rule.id, object: 'routing-rule', field: 'condition', before: 'the account is in latam', after: 'the account is in latam and its name resolves to one account'},
          ],
          controls: [
            {recordId: sibling.id, object: 'routing-rule', field: 'condition'},
          ],
        },
        fields: [
          {field: 'the same waste recurs', value: 'The next cohort check reads the rule condition "the account is in latam and its name resolves to one account"; accounts discarded under it again show the same waste.'},
        ],
      },
    ],
    carries: [
      {to: 's2', as: 'targets', from: 's1', itemIds: [rule.id]},
    ],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}
