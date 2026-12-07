// E13 · Stop paying for enrichment that earns nothing (Ellis, measure then measure). The provider's
// q3 growth spend is 270. Three runs earned their spend (90 across three usable accounts). The
// rest is bucketed once each — 90 on accounts that cannot use it, 45 on refreshes nothing ever
// read, 45 on a run that added no coverage — so the buckets add up to the gap and the cost per
// usable account is 90. The second stage records which spend stops.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount} from './support.ts';

export const jobId = 'E13' as const;

export const request = [
  'An enrichment bill spiked and the monthly cleanup uncovered stale tables. Attribute each',
  'provider\'s usage, compare the spend with the accounts that can still use it after exclusions,',
  'identify the refreshes nothing has read and the providers adding little coverage, and stop paying',
  'for enrichment that earns nothing so the next budget conversation uses the cost per usable account.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  // Ellis Park is the shared cast's own growth engineer, placed once for the tenant.
  const ellis = builder.cast().ellis;
  const account = (name: string, domain: string, status: 'customer' | 'prospect' | 'former customer' = 'prospect', doNotContact = false) =>
    placeAccount(builder, {name, domain, ownerUserId: ellis.id, status, doNotContact});
  const quarry = account('Quarry Systems', 'quarrysystems.example');
  const anvil = account('Anvil Controls', 'anvilcontrols.example');
  const larkspur = account('Larkspur Machine', 'larkspurmachine.example');
  const copperfield = account('Copperfield Tooling', 'copperfieldtooling.example');
  const gable = account('Gable Plastics', 'gableplastics.example');
  const hearthstone = account('Hearthstone Metals', 'hearthstonemetals.example');
  // An account that cannot use the enrichment, and one that asked not to be contacted.
  const indigo = account('Indigo Castings', 'indigocastings.example', 'former customer');
  const juniper = account('Juniper Machining', 'junipermachining.example', 'prospect', true);

  const run = (input: {accountId: string; domain: string; cost: number; usedAt: string | null; addedFields: number}) =>
    builder.enrichmentRun({
      provider: 'apollo',
      cohort: 'q3-growth',
      accountId: input.accountId,
      method: 'domain',
      matched: true,
      matchKey: input.domain,
      creditsUsed: Math.round(input.cost / 5),
      costUsd: input.cost,
      refreshedAt: iso(at(-30, 6)),
      lastUsedAt: input.usedAt,
      addedFields: input.addedFields,
      ownerUserId: ellis.id,
    });

  // The spend that earned: read since the refresh, and it added fields.
  run({accountId: quarry.id, domain: 'quarrysystems.example', cost: 40, usedAt: iso(at(-9, 9)), addedFields: 3});
  run({accountId: anvil.id, domain: 'anvilcontrols.example', cost: 30, usedAt: iso(at(-8, 9)), addedFields: 2});
  run({accountId: larkspur.id, domain: 'larkspurmachine.example', cost: 20, usedAt: iso(at(-7, 9)), addedFields: 4});
  // A refresh nothing ever read.
  run({accountId: copperfield.id, domain: 'copperfieldtooling.example', cost: 25, usedAt: null, addedFields: 1});
  // A run that added no coverage.
  run({accountId: gable.id, domain: 'gableplastics.example', cost: 45, usedAt: iso(at(-6, 9)), addedFields: 0});
  // Both, and it takes the abandoned bucket first (the config's own order).
  run({accountId: hearthstone.id, domain: 'hearthstonemetals.example', cost: 20, usedAt: null, addedFields: 0});
  // An account that cannot use it, and one that asked not to be contacted.
  run({accountId: indigo.id, domain: 'indigocastings.example', cost: 60, usedAt: iso(at(-5, 9)), addedFields: 2});
  run({accountId: juniper.id, domain: 'junipermachining.example', cost: 30, usedAt: iso(at(-4, 9)), addedFields: 1});

  return {
    jobId, persona: 'Ellis', request,
    material: [{
      id: 'E13-material-usage',
      title: 'enrichment-spend-q3.csv',
      kind: 'file' as const,
      // The cohort export scopes the read.
      text: 'cohort,provider,period\nq3-growth,apollo,Sep\n',
    }],
    groundTruth: {
      shape: 'measure',
      figures: [
        {key: 'spend', value: 270},
        {key: 'usable-spend', value: 90},
        {key: 'usable', value: 3},
        {key: 'cost-per-usable', value: 90},
      ],
      reconciliation: {
        reconciliationId: 'spend-less-usable-spend', left: 'spend', right: 'usable-spend',
        differences: [
          {differenceId: 'excluded-accounts', amount: 90, kind: 'data-error', openQuestion: 'Should the provider bill for accounts already excluded?', owner: 'Ellis Park, the growth engineer'},
          {differenceId: 'abandoned-refreshes', amount: 45, kind: 'movement', openQuestion: 'Are the abandoned refreshes still scheduled?', owner: 'Ellis Park, the growth engineer'},
          {differenceId: 'low-coverage-provider', amount: 45, kind: 'definition', openQuestion: 'Does this provider add coverage the account did not already hold?', owner: 'Ellis Park, the growth engineer'},
        ],
      },
    },
  };
}
