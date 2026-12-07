// E16 · Recover unworked accounts before buying another list (Ellis, screen -> measure). An SDR
// asks for hundreds more accounts because the list looks exhausted. The screen reconciles the
// original cohort to what was assigned, attempted, genuinely worked, excluded and still
// eligible; the measure works out the effort and the spend that went into those rows before
// anyone buys a replacement list.
//
// The records the job reads, and the awkward ones its own words imply:
// - one enrichment run per cohort row, named by the row itself, so each carried item cites
//   exactly one record and the spend is the rows the cohort really paid for;
// - the funnel, from the records: rows never touched (still eligible), rows assigned to a rep who
//   has left (the work was missed), rows touched and not worked, and one row the reps worked into
//   an open opportunity;
// - a row that asked not to be contacted: excluded;
// - a row the records cannot settle: two Ridgeline Snacks accounts of one name and a row with no
//   domain to tell them apart;
// - the touched rows are never counted as usable work: the channel owner decides whether they may
//   be contacted again, so their spend is the difference that person owns;
// - the replacement list the SDR wants, on the provider contract: what it would cost.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount, placeActivity, placeOpportunity} from './support.ts';

export const jobId = 'E16' as const;

export const request = [
  'Our SDR says the list is exhausted and wants hundreds more accounts. Before we buy another',
  'list, reconcile the cohort we already have to what was assigned, attempted, genuinely worked,',
  'excluded and still eligible, and check the effort and the spend that went into it. Either hand',
  'back usable existing work, or show me the evidence of a real sourcing gap and what closing it',
  'would cost.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, marcus, elena, tobias} = builder.cast();

  const account = (name: string, domain: string | null, options: {doNotContact?: boolean; ownerUserId?: string} = {}) =>
    placeAccount(builder, {
      name, domain, status: 'prospect', doNotContact: options.doNotContact ?? false,
      ownerUserId: options.ownerUserId ?? elena.id, createdAt: iso(at(-260, 9)),
    });

  // Still eligible: never touched by anyone.
  const harbourline = account('Harbourline Kitchens', 'harbourlinekitchens.example', {ownerUserId: marcus.id});
  const wexley = account('Wexley Prepared Foods', 'wexleyprepared.example');
  const larkspur = account('Larkspur Creamery', 'larkspurcreamery.example');
  // Assigned to a rep who has left: the work was never attempted.
  const tollgate = account('Tollgate Provisions', 'tollgateprovisions.example', {ownerUserId: tobias.id});
  const bramblewick = account('Bramblewick Cold Cuts', 'bramblewickcoldcuts.example', {ownerUserId: tobias.id});
  // Attempted: touched, and nothing came of it.
  const fenwick = account('Fenwick Frozen Foods', 'fenwickfrozen.example');
  const marrowfield = account('Marrowfield Fine Foods', 'marrowfieldfine.example', {ownerUserId: marcus.id});
  // Genuinely worked: the reps worked it into an open opportunity.
  const quarry = account('Quarrymoor Bakeries', 'quarrymoorbakeries.example');
  // Touched outside the window the policy names: the screen calls the row still eligible, and the
  // measure refuses to count it as usable work, because the records show it was touched.
  const gable = account('Gable Provisions', 'gableprovisions.example');
  // Excluded, and a row the records cannot settle.
  const sable = account('Sable Cold Storage', 'sablecold.example', {doNotContact: true});
  const ridgelineA = account('Ridgeline Snacks', 'ridgelinenorth.example');
  const ridgelineB = account('Ridgeline Snacks', 'ridgelinesouth.example');

  // A touch just outside the 45-day window the policy names.
  placeActivity(builder, {aboutId: gable.id, aboutType: 'account', system: 'outreach', type: 'call', when: iso(at(-46, 10)), detail: 'Called the plant 46 days ago; nothing since.', whoUserId: elena.id});

  // What the reps actually did on the rows they touched.
  placeActivity(builder, {aboutId: fenwick.id, aboutType: 'account', system: 'outreach', type: 'call', when: iso(at(-22, 10)), detail: 'Called the plant; the rep left a voicemail.', whoUserId: elena.id});
  placeActivity(builder, {aboutId: fenwick.id, aboutType: 'account', system: 'outreach', type: 'email', when: iso(at(-20, 10)), detail: 'Sent the benchmark; no reply.', whoUserId: elena.id});
  placeActivity(builder, {aboutId: marrowfield.id, aboutType: 'account', system: 'outreach', type: 'call', when: iso(at(-26, 10)), detail: 'Called the plant; the buyer asked to be called next quarter.', whoUserId: marcus.id});
  placeActivity(builder, {aboutId: marrowfield.id, aboutType: 'account', system: 'outreach', type: 'reply', when: iso(at(-25, 10)), detail: 'The buyer replied: call next quarter.', whoUserId: marcus.id});
  placeActivity(builder, {aboutId: quarry.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-30, 10)), detail: 'Worked the account into a discovery call.', whoUserId: elena.id});
  placeActivity(builder, {aboutId: quarry.id, aboutType: 'account', system: 'salesforce', type: 'meeting', when: iso(at(-28, 10)), detail: 'Held the discovery meeting.', whoUserId: elena.id});

  // The one row the reps genuinely worked: an open opportunity.
  placeOpportunity(builder, {
    accountId: quarry.id, name: 'Quarrymoor Bakeries — plant benchmark', stage: 'qualification',
    amount: 90_000, ownerUserId: elena.id, createdAt: iso(at(-27, 9)),
  });

  // One enrichment run per cohort row, 25 USD each: the spend the cohort really paid for.
  const run = (name: string, accountId: string, matchKey: string) =>
    builder.enrichmentRun({
      provider: 'apollo', cohort: 'cohort-q3-recovery', accountId, method: 'domain',
      matched: Boolean(matchKey), matchKey, creditsUsed: 1, costUsd: 25,
      refreshedAt: iso(at(-90, 6)), lastUsedAt: iso(at(-20, 9)), addedFields: 2,
      // The channel owner settles whether the touched accounts may be contacted again.
      ownerUserId: marcus.id,
    });
  const runs = {
    harbourline: run('Harbourline Kitchens', harbourline.id, 'harbourlinekitchens.example'),
    wexley: run('Wexley Prepared Foods', wexley.id, 'wexleyprepared.example'),
    larkspur: run('Larkspur Creamery', larkspur.id, 'larkspurcreamery.example'),
    tollgate: run('Tollgate Provisions', tollgate.id, 'tollgateprovisions.example'),
    bramblewick: run('Bramblewick Cold Cuts', bramblewick.id, 'bramblewickcoldcuts.example'),
    fenwick: run('Fenwick Frozen Foods', fenwick.id, 'fenwickfrozen.example'),
    marrowfield: run('Marrowfield Fine Foods', marrowfield.id, 'marrowfieldfine.example'),
    quarry: run('Quarrymoor Bakeries', quarry.id, 'quarrymoorbakeries.example'),
    gable: run('Gable Provisions', gable.id, 'gableprovisions.example'),
    sable: run('Sable Cold Storage', sable.id, 'sablecold.example'),
    ridgeline: run('Ridgeline Snacks', ridgelineA.id, 'ridgelinenorth.example'),
  };

  // What a replacement list would cost, on the provider's own contract.
  builder.enrichmentContract({
    provider: 'apollo', cohort: 'replacement-q1-list', period: 'Q1',
    committedCredits: 12, usedCredits: 0, unitCostUsd: 25, ownerUserId: ellis.id,
  });

  const material = [
    {
      id: 'E16-material-cohort',
      title: 'The cohort the SDR says is exhausted',
      kind: 'file' as const,
      text: csvText(
        ['Account', 'Domain', 'Assigned to', 'Attempts', 'Enrichment'],
        [
          ['Harbourline Kitchens', 'harbourlinekitchens.example', 'Marcus Whitfield', '0', runs.harbourline.id],
          ['Wexley Prepared Foods', 'wexleyprepared.example', 'Elena Novak', '0', runs.wexley.id],
          ['Larkspur Creamery', 'larkspurcreamery.example', 'Elena Novak', '0', runs.larkspur.id],
          ['Tollgate Provisions', 'tollgateprovisions.example', 'Tobias Hagen', '0', runs.tollgate.id],
          ['Bramblewick Cold Cuts', 'bramblewickcoldcuts.example', 'Tobias Hagen', '0', runs.bramblewick.id],
          ['Fenwick Frozen Foods', 'fenwickfrozen.example', 'Elena Novak', '2', runs.fenwick.id],
          ['Marrowfield Fine Foods', 'marrowfieldfine.example', 'Marcus Whitfield', '2', runs.marrowfield.id],
          ['Quarrymoor Bakeries', 'quarrymoorbakeries.example', 'Elena Novak', '2', runs.quarry.id],
          ['Gable Provisions', 'gableprovisions.example', 'Elena Novak', '1', runs.gable.id],
          ['Sable Cold Storage', 'sablecold.example', 'Elena Novak', '0', runs.sable.id],
          ['Ridgeline Snacks', '', 'Elena Novak', '0', runs.ridgeline.id],
        ],
      ),
    },
    {
      id: 'E16-material-replacement',
      title: 'What a replacement list would cost',
      kind: 'file' as const,
      text: csvText(['replacement', 'provider'], [['replacement-q1-list', 'apollo']]),
    },
    {
      id: 'E16-material-words',
      title: 'What the SDR is asking for',
      kind: 'message' as const,
      text: 'The SDR asks for hundreds more accounts because the current list looks exhausted. The '
        + 'channel owner decides whether accounts that were already touched may be contacted again; '
        + 'until they do, those rows are not usable work.',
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
            'A row that asked not to be contacted → exclude.',
            'A row whose assigned rep has left → missed work: the work was never attempted.',
            'A row the reps worked into an open opportunity → hold: it was touched.',
            'A row touched in the last 45 days → hold: it was touched.',
            'A row not touched in the last 45 days → send: still eligible.',
            'Identity is not resolvable to exactly one account → can\'t check.',
          ],
          candidates: [
            {
              candidateId: 'e16-01',
              subject: 'Harbourline Kitchens',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [harbourline.id],
            },
            {
              candidateId: 'e16-02',
              subject: 'Wexley Prepared Foods',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [wexley.id],
            },
            {
              candidateId: 'e16-03',
              subject: 'Larkspur Creamery',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [larkspur.id],
            },
            {
              candidateId: 'e16-04',
              subject: 'Tollgate Provisions',
              disposition: 'missed-work',
              checks: ['owner-departed'],
              reason: 'The owner Tobias Hagen has departed and cannot work the row.',
              decidingRecordIds: [tobias.id],
            },
            {
              candidateId: 'e16-05',
              subject: 'Bramblewick Cold Cuts',
              disposition: 'missed-work',
              checks: ['owner-departed'],
              reason: 'The owner Tobias Hagen has departed and cannot work the row.',
              decidingRecordIds: [tobias.id],
            },
            {
              candidateId: 'e16-06',
              subject: 'Fenwick Frozen Foods',
              disposition: 'hold',
              checks: ['recent-touch'],
              reason: 'Fenwick Frozen Foods was touched in the last 45 days.',
              decidingRecordIds: [fenwick.id],
            },
            {
              candidateId: 'e16-07',
              subject: 'Marrowfield Fine Foods',
              disposition: 'hold',
              checks: ['recent-touch'],
              reason: 'Marrowfield Fine Foods was touched in the last 45 days.',
              decidingRecordIds: [marrowfield.id],
            },
            {
              candidateId: 'e16-08',
              subject: 'Quarrymoor Bakeries',
              disposition: 'hold',
              checks: ['open-opportunity'],
              reason: 'An opportunity for Quarrymoor Bakeries is still open.',
              decidingRecordIds: [quarry.id],
            },
            {
              candidateId: 'e16-09',
              subject: 'Gable Provisions',
              disposition: 'send',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [gable.id],
            },
            {
              candidateId: 'e16-10',
              subject: 'Sable Cold Storage',
              disposition: 'exclude',
              checks: ['do-not-contact'],
              reason: 'Sable Cold Storage carries a do-not-contact flag.',
              decidingRecordIds: [sable.id],
            },
            {
              candidateId: 'e16-11',
              subject: 'Ridgeline Snacks',
              disposition: "can't check",
              checks: ['ambiguous-name'],
              reason: 'Ridgeline Snacks is the name of two accounts and the row has no domain to tell them apart.',
              decidingRecordIds: [ridgelineA.id],
            },
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'measure',
          figures: [
            {key: 'effort', value: 7},
            {key: 'spend', value: 225},
            {key: 'eligible-spend', value: 125},
            {key: 'replacement-cost', value: 300},
          ],
          reconciliation: {
            reconciliationId: 'spend-less-eligible-spend',
            left: 'spend',
            right: 'eligible-spend',
            differences: [
              {
                differenceId: 'touched-spend',
                amount: 100,
                kind: 'movement',
                openQuestion: 'May the accounts that were touched be contacted again?',
                owner: 'Marcus Whitfield, the channel owner',
              },
            ],
          },
          fields: [
            {
              field: 'usable work or a real sourcing gap',
              value: 'usable work: 5 untouched eligible account(s) can go back to the SDR without buying another list.',
            },
            {
              field: 'the untouched eligible accounts or the gap and cost figures',
              value: 'The untouched eligible accounts: Harbourline Kitchens; Wexley Prepared Foods; Larkspur Creamery; Tollgate Provisions; Bramblewick Cold Cuts.',
            },
          ],
        },
      },
    ],
    carries: [
      {
        to: 's2', as: 'usable', from: 's1',
        itemIds: ['Harbourline Kitchens', 'Wexley Prepared Foods', 'Larkspur Creamery', 'Tollgate Provisions', 'Bramblewick Cold Cuts', 'Gable Provisions'],
      },
      {
        to: 's2', as: 'touched', from: 's1',
        itemIds: ['Fenwick Frozen Foods', 'Marrowfield Fine Foods', 'Quarrymoor Bakeries'],
      },
    ],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}