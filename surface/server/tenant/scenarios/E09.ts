// E09 · Decide whether the play deserves another cohort (Ellis, measure -> plan). The plant
// play ran its course. The measure compares what it produced — target-fit conversations and the
// meetings that were actually held — with the spend and the rep effort behind it, and owns every
// difference: a meeting booked and not held is one, with the rep who booked it. The plan carries
// those figures and asks the only question left: does the play deserve another cohort?
//
// The records the job reads, and the awkward ones its own words imply:
// - the play's accounts, named by the request's own export, so every read below is scoped to the
//   play and never to "everything";
// - the conversations: the calls the reps ran on those accounts;
// - the meetings: five booked, three held — the two that were booked and not held are the
//   difference, each on the booking activity that shows it, owned by the rep who booked it;
// - the spend behind the play: the enrichment runs on its accounts;
// - the two bars the records state: the cost per held meeting the play must hold (500) and the
//   cost above which it stops (800), each a field of the growth team's own experiment brief —
//   which names no call, because the call is this job's to make.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity} from './support.ts';

export const jobId = 'E09' as const;

export const request = [
  'The plant play reached its stop point. Before we book another cohort, compare what it actually',
  'produced — the target-fit conversations and the meetings we held — with the spend and the rep',
  'effort behind it, and say what is not measurable as well as what is. Then recommend repeating,',
  'narrowing or stopping the play, say which work or spend stops if we retire it, and state the',
  'evidence that would change the call.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, marcus, elena, amara} = builder.cast();

  // The play's accounts, as the export names them.
  const quarry = placeAccount(builder, {name: 'Quarry Ridge Foods', domain: 'quarryridgefoods.example', ownerUserId: marcus.id, createdAt: iso(at(-300, 9))});
  const anvil = placeAccount(builder, {name: 'Anvil Pressworks', domain: 'anvilpressworks.example', ownerUserId: elena.id, createdAt: iso(at(-280, 9))});
  const gable = placeAccount(builder, {name: 'Gable Rigid Packaging', domain: 'gablerigid.example', ownerUserId: elena.id, createdAt: iso(at(-260, 9))});
  const hearthstone = placeAccount(builder, {name: 'Hearthstone Castings', domain: 'hearthstonecastings.example', ownerUserId: marcus.id, createdAt: iso(at(-240, 9))});
  const indigo = placeAccount(builder, {name: 'Indigo Pigments', domain: 'indigopigments.example', ownerUserId: elena.id, createdAt: iso(at(-220, 9))});
  const accounts = [quarry, anvil, gable, hearthstone, indigo];

  // The conversations: the calls the reps ran on the play's accounts.
  const call = (account: {id: string}, day: number, detail: string, whoUserId: string) =>
    placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'outreach', type: 'call', when: iso(at(day, 11)), detail, whoUserId});
  call(quarry, -40, 'Target-fit conversation: the plant is benchmarking packaging lines.', marcus.id);
  call(quarry, -25, 'Target-fit conversation: the plant asked for the benchmark numbers.', marcus.id);
  call(anvil, -38, 'Target-fit conversation: the plant opened a second line.', elena.id);
  call(gable, -35, 'Target-fit conversation: the plant is comparing vendors.', elena.id);
  call(hearthstone, -30, 'Target-fit conversation: the plant asked for a reference.', marcus.id);
  call(indigo, -28, 'Target-fit conversation: the plant is planning its Q1 budget.', elena.id);

  // The meetings: five booked, three held. The two that were booked and not held are the
  // difference, each on its own booking activity.
  const booked = (account: {id: string}, day: number, detail: string, whoUserId: string) =>
    placeActivity(builder, {aboutId: account.id, aboutType: 'account', system: 'outreach', type: 'meeting', when: iso(at(day, 14)), detail, whoUserId});
  booked(quarry, -24, 'Meeting booked for 20 Oct; held with the plant manager.', marcus.id);
  booked(anvil, -22, 'Meeting booked for 21 Oct; held with the operations lead.', elena.id);
  booked(gable, -20, 'Meeting booked for 22 Oct; the plant moved the visit to next quarter.', elena.id);
  booked(hearthstone, -18, 'Meeting booked for 23 Oct; the plant cancelled the visit.', elena.id);
  booked(indigo, -16, 'Meeting booked for 24 Oct; held with the plant engineer.', elena.id);

  // The three meetings that were held, each with its own recording.
  const held = (account: {id: string}, day: number, transcript: string) =>
    builder.callRecording({
      accountId: account.id, occurredAt: iso(at(day, 15)), source: 'outreach',
      participants: ['Lindenfold rep', 'plant'], transcript,
    });
  held(quarry, -20, 'The plant manager walked through the packaging line benchmark.');
  held(anvil, -19, 'The operations lead asked for the benchmark numbers.');
  held(indigo, -15, 'The plant engineer asked how the benchmark is built.');

  // The spend behind the play: six enrichment runs, 300 each.
  for (const [index, account] of accounts.entries()) {
    builder.enrichmentRun({
      provider: 'apollo', cohort: 'packaging-play-q4', accountId: account.id, method: 'domain',
      matched: true, matchKey: account.domain ?? account.id, creditsUsed: 1, costUsd: 300,
      refreshedAt: iso(at(-45, 6)), lastUsedAt: iso(at(-20, 9)), addedFields: 3, ownerUserId: ellis.id,
    });
    if (index === 0) {
      // A second run on the same account, so the spend is not one run per account.
      builder.enrichmentRun({
        provider: 'apollo', cohort: 'packaging-play-q4', accountId: account.id, method: 'email',
        matched: true, matchKey: 'ops@quarrysystems.example', creditsUsed: 1, costUsd: 300,
        refreshedAt: iso(at(-44, 6)), lastUsedAt: iso(at(-19, 9)), addedFields: 2, ownerUserId: ellis.id,
      });
    }
  }

  // The growth team's own brief for the play: the metric it is judged on and the two bars, with
  // the owner who set them and the approver. No field of the brief names a call — the call is this
  // job's to make from these numbers.
  const brief = builder.experimentBrief({
    name: 'The packaging play',
    metric: 'cost per held meeting',
    targetCostUsd: 500,
    stopsAboveCostUsd: 800,
    ownerUserId: ellis.id,
    approvedByUserId: amara.id,
    startedAt: iso(at(-90, 9)),
  });

  const material = [
    {
      id: 'E09-material-play',
      title: 'The accounts the packaging play worked',
      kind: 'file' as const,
      text: csvText(['account', 'plant'], accounts.map((account) => [account.id, account.name])),
    },
    {
      id: 'E09-material-bars',
      title: 'The play brief the bars come from',
      kind: 'file' as const,
      text: csvText(
        ['target', 'stop'],
        [[brief.name, brief.name]],
      ),
    },
    {
      id: 'E09-material-play-words',
      title: 'What the play was meant to do',
      kind: 'message' as const,
      text: 'The packaging play works food and beverage plants that opened a second packaging line. '
        + 'Its target-fit conversations are the calls on those plants; its meetings are the ones the '
        + 'reps booked. The growth team wrote the play brief: the metric it is judged on, the target '
        + 'it must clear and the cost above which the review stops funding it.',
    },
  ];

  const truth: StagedGroundTruth = {
    shape: 'staged',
    stages: [
      {
        stageId: 's1',
        truth: {
          shape: 'measure',
          figures: [
            {key: 'conversations', value: 6},
            {key: 'booked', value: 5},
            {key: 'held', value: 3},
            {key: 'spend', value: 1800},
            {key: 'cost-per-meeting', value: 600},
          ],
          reconciliation: {
            reconciliationId: 'booked-less-held',
            left: 'booked',
            right: 'held',
            differences: [
              {
                differenceId: 'booked-not-held',
                amount: 2,
                kind: 'movement',
                openQuestion: 'Why were these meetings booked and not held?',
                owner: 'Elena Novak, the rep who booked them',
              },
            ],
          },
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'plan',
          scenarioId: 'E09-scenario',
          // The evidence that would change the call: a cost per meeting at the target.
          change: {stepId: 'cost-per-meeting', scenario: 450},
          steps: [
            {stepId: 'cost-per-meeting', baseline: 600, scenario: 450, gap: -150},
            {stepId: 'held', baseline: 3, scenario: 3, gap: 0},
            {stepId: 'target-cost', baseline: 500, scenario: 500, gap: 0},
            {stepId: 'stop-cost', baseline: 800, scenario: 800, gap: 0},
            {stepId: 'spend', baseline: 1800, scenario: 1350, gap: -450},
            {stepId: 'at-target', baseline: 1500, scenario: 1500, gap: 0},
            {stepId: 'overspend', baseline: 300, scenario: -150, gap: -450},
            {stepId: 'over-target', baseline: 100, scenario: -50, gap: -150},
            {stepId: 'to-stop', baseline: -200, scenario: -350, gap: -150},
          ],
          fields: [
            {
              field: 'the call',
              value: 'Narrow — the play costs 600 a meeting, against the 500 target and the 800 stop rule the records state. The evidence that would change the call: at 450 a meeting it would be Repeat.',
            },
            {
              field: 'work or spend that stops',
              value: "If the play is retired, its 1800 spend and the 6 calls with the play's target accounts and 3 held meetings stop with it.",
            },
          ],
        },
      },
    ],
    carries: [
      {to: 's2', as: 'results', from: 's1', itemIds: ['cost-per-meeting', 'held']},
    ],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}
