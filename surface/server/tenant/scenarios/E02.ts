// E02 · Build an economically usable cohort (Ellis, screen -> measure). The audience and the
// allowance are approved; now the cohort has to be built economically. The screen admits each
// row with its usable reason — a source per missing field, the deduplicated accounts, and a
// provider whose key adds too little usable coverage — and the measure works out what reaching
// the final eligible population actually cost, over every row the screen settled.
//
// The records the job reads, and the awkward ones its own words imply:
// - one enrichment run per row, named by the row itself, so each carried item cites exactly one
//   enrichment record (ADR 0015) and the cost is the runs the cohort really paid for;
// - a row the provider matched on a key that names no account: it adds too little usable coverage
//   to be admitted, and the row says so;
// - a row with no domain at all, which needs a source for the field it is missing, and cannot be
//   checked until it has one;
// - the deduplicated accounts: two Ridgeway Cold Stores records share one domain, so the row is
//   admitted once and the duplicate is held out;
// - a row that asked not to be contacted and a row that is already a customer;
// - the provider contract: what the allowance commits and what the cohort used, so the difference
//   between the run log and the bill is a number the records explain.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement, StagedGroundTruth} from '../model.ts';
import {at, csvText, iso, placeAccount} from './support.ts';

export const jobId = 'E02' as const;

export const request = [
  'The audience and the allowance are approved. Build the cohort economically: choose a source for',
  'each missing field, enrich in order of marginal value, deduplicate the accounts and stop when',
  'the next provider adds too little usable coverage. Each admitted row needs a usable reason, and',
  'I need to know what reaching the final eligible population actually cost.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, marcus, elena} = builder.cast();

  const account = (name: string, domain: string | null, options: {status?: 'customer' | 'prospect'; doNotContact?: boolean; ownerUserId?: string} = {}) =>
    placeAccount(builder, {
      name, domain, status: options.status ?? 'prospect', doNotContact: options.doNotContact ?? false,
      ownerUserId: options.ownerUserId ?? ellis.id, createdAt: iso(at(-200, 9)),
    });

  // The rows that are usable: a product event this quarter and nothing that holds them back.
  const copperfield = account('Copperfield Prepared Meals', 'copperfieldmeals.example');
  const larkspur = account('Larkspur Fine Foods', 'larkspurfoods.example', {ownerUserId: elena.id});
  const tollgate = account('Tollgate Cold Stores', 'tollgatecoldstores.example');
  const bramblewick = account('Bramblewick Creamery', 'bramblewickcream.example', {ownerUserId: marcus.id});
  // A row that asked not to be contacted, and one that is already a customer.
  const marrowfield = account('Marlow Street Bakery', 'marlowstreetbakery.example', {doNotContact: true});
  const vantage = account('Vantage Packaging Group', 'vantagepackaging.example', {status: 'customer'});
  // The deduplicated accounts: two records of one company on one domain.
  const ridgeway = account('Ridgeway Cold Stores', 'ridgewaycoldstores.example');
  const ridgewayEast = account('Ridgeway Cold Stores — East', 'ridgewaycoldstores.example');
  // The row the provider matched on a key that names no account, and the row with no domain at
  // all: two ways a provider adds too little usable coverage to admit a row.
  const hearthstone = account('Hearthstone Alloy', 'hearthstonealloy.example');
  const indigo = account('Indigo Kitchens', null);

  // One enrichment run per row, named by the row itself: 4 USD each, so the cost of reaching the
  // final eligible population is 36 and the four admitted rows cost 16 of it.
  const run = (name: string, accountId: string, matchKey: string, addedFields: number) =>
    builder.enrichmentRun({
      provider: 'apollo', cohort: 'cohort-q4-usability', accountId, method: matchKey ? 'domain' : 'none',
      matched: Boolean(matchKey), matchKey, creditsUsed: 1, costUsd: 4,
      refreshedAt: iso(at(-30, 6)), lastUsedAt: iso(at(-9, 9)), addedFields, ownerUserId: ellis.id,
    });
  const runs = {
    copperfield: run('Copperfield Prepared Meals', copperfield.id, 'copperfieldmeals.example', 3),
    larkspur: run('Larkspur Fine Foods', larkspur.id, 'larkspurfoods.example', 2),
    tollgate: run('Tollgate Cold Stores', tollgate.id, 'tollgatecoldstores.example', 4),
    bramblewick: run('Bramblewick Creamery', bramblewick.id, 'bramblewickcream.example', 1),
    marrowfield: run('Marlow Street Bakery', marrowfield.id, 'marlowstreetbakery.example', 2),
    vantage: run('Vantage Packaging Group', vantage.id, 'vantagepackaging.example', 3),
    ridgeway: run('Ridgeway Cold Stores', ridgeway.id, 'ridgewaycoldstores.example', 2),
    // The provider matched this row on a key that names no account at all.
    hearthstone: run('Hearthstone Alloy', hearthstone.id, 'hearthstonemetals-new.example', 0),
    // The row with no domain: nothing was matched and no field was filled.
    indigo: run('Indigo Kitchens', indigo.id, '', 0),
  };

  // The provider contract: what the allowance commits and what the cohort used.
  builder.enrichmentContract({
    provider: 'apollo', cohort: 'cohort-q4-usability', period: 'Q4',
    committedCredits: 10, usedCredits: 9, unitCostUsd: 4, ownerUserId: ellis.id,
  });

  const material = [
    {
      id: 'E02-material-cohort',
      title: 'The cohort rows to build',
      kind: 'file' as const,
      text: csvText(
        ['Company', 'Domain', 'Fields added', 'Enrichment'],
        [
          ['Copperfield Prepared Meals', 'copperfieldmeals.example', '3', runs.copperfield.id],
          ['Larkspur Fine Foods', 'larkspurfoods.example', '2', runs.larkspur.id],
          ['Tollgate Cold Stores', 'tollgatecoldstores.example', '4', runs.tollgate.id],
          ['Bramblewick Creamery', 'bramblewickcream.example', '1', runs.bramblewick.id],
          ['Marlow Street Bakery', 'marlowstreetbakery.example', '2', runs.marrowfield.id],
          ['Vantage Packaging Group', 'vantagepackaging.example', '3', runs.vantage.id],
          ['Ridgeway Cold Stores', 'ridgewaycoldstores.example', '2', runs.ridgeway.id],
          ['Hearthstone Alloy', 'hearthstonemetals-new.example', '0', runs.hearthstone.id],
          ['Indigo Kitchens', '', '0', runs.indigo.id],
        ],
      ),
    },
    {
      id: 'E02-material-contract',
      title: 'The provider contract this cohort is billed under',
      kind: 'file' as const,
      text: csvText(['contract', 'provider'], [['cohort-q4-usability', 'apollo']]),
    },
    {
      id: 'E02-material-words',
      title: 'What the SDR needs in the CRM',
      kind: 'message' as const,
      text: 'The SDR receives CRM rows with evidence. Each row must carry a usable reason: the '
        + 'source that filled its missing field, or the reason it is not usable. Duplicate accounts '
        + 'are admitted once. A provider that matches on a key naming no account adds no usable '
        + 'coverage.',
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
            'A row that is already a customer → exclude.',
            'A row whose account shares its domain with another record → exclude, deduplicated.',
            'A row whose key names no account → exclude: the provider added no usable coverage.',
            'Nothing holds the row back → workable, with its usable reason.',
            'The row has no domain and no source filled it → can\'t check.',
          ],
          candidates: [
            {
              candidateId: 'e02-01',
              subject: 'Copperfield Prepared Meals',
              disposition: 'workable',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [copperfield.id],
            },
            {
              candidateId: 'e02-02',
              subject: 'Larkspur Fine Foods',
              disposition: 'workable',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [larkspur.id],
            },
            {
              candidateId: 'e02-03',
              subject: 'Tollgate Cold Stores',
              disposition: 'workable',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [tollgate.id],
            },
            {
              candidateId: 'e02-04',
              subject: 'Bramblewick Creamery',
              disposition: 'workable',
              checks: ['exact-domain-match'],
              reason: 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.',
              decidingRecordIds: [bramblewick.id],
            },
            {
              candidateId: 'e02-05',
              subject: 'Marlow Street Bakery',
              disposition: 'exclude',
              checks: ['do-not-contact'],
              reason: 'Marlow Street Bakery carries a do-not-contact flag.',
              decidingRecordIds: [marrowfield.id],
            },
            {
              candidateId: 'e02-06',
              subject: 'Vantage Packaging Group',
              disposition: 'exclude',
              checks: ['customer'],
              reason: 'Vantage Packaging Group is an existing customer.',
              decidingRecordIds: [vantage.id],
            },
            {
              candidateId: 'e02-07',
              subject: 'Ridgeway Cold Stores',
              disposition: 'exclude',
              checks: ['owner-duplicate'],
              reason: 'Ridgeway Cold Stores shares the domain ridgewaycoldstores.example with Ridgeway Cold Stores — East.',
              decidingRecordIds: [ridgewayEast.id],
            },
            {
              candidateId: 'e02-08',
              subject: 'Hearthstone Alloy',
              disposition: 'exclude',
              checks: ['no-account-found'],
              reason: 'A search on hearthstonemetals-new.example and on the name found no account.',
              decidingRecordIds: [],
            },
            {
              candidateId: 'e02-09',
              subject: 'Indigo Kitchens',
              disposition: "can't check",
              checks: ['missing-domain'],
              reason: 'The row has no domain and no account name matched, so the check cannot run.',
              decidingRecordIds: [],
            },
          ],
        },
      },
      {
        stageId: 's2',
        truth: {
          shape: 'measure',
          figures: [
            {key: 'cohort-cost', value: 36},
            {key: 'admitted-cost', value: 16},
            {key: 'discarded-cost', value: 20},
            {key: 'cost-per-admitted', value: 9},
            {key: 'billed', value: 40},
          ],
          reconciliation: {
            reconciliationId: 'billed-less-cohort-cost',
            left: 'billed',
            right: 'cohort-cost',
            differences: [
              {
                differenceId: 'committed-not-used',
                amount: 4,
                kind: 'definition',
                openQuestion: 'Should the allowance commit credits the cohort does not use?',
                owner: 'Ellis Park, the sourcing owner',
              },
            ],
          },
        },
      },
    ],
    carries: [
      {
        to: 's2', as: 'enriched', from: 's1',
        itemIds: [
          'Copperfield Prepared Meals', 'Larkspur Fine Foods', 'Tollgate Cold Stores', 'Bramblewick Creamery',
          'Marlow Street Bakery', 'Vantage Packaging Group', 'Ridgeway Cold Stores', 'Hearthstone Alloy', 'Indigo Kitchens',
        ],
      },
      {
        to: 's2', as: 'admitted', from: 's1',
        itemIds: ['Copperfield Prepared Meals', 'Larkspur Fine Foods', 'Tollgate Cold Stores', 'Bramblewick Creamery'],
      },
    ],
  };

  return {jobId, persona: 'Ellis', request, material, groundTruth: truth};
}