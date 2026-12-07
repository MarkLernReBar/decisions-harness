// A12 · Check enrichment match quality and cost (Asha, measure). Seven enrichment runs cover the
// q4-inbound cohort. The provider matched six of them; four keys name exactly one account. Two
// runs matched on `shared.example`, which two units of one company both carry, so they are not
// reliable matches and the difference the reconciliation is built from. The contract used 1,200
// credits at 0.35 each, so the cost is 420.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount} from './support.ts';

export const jobId = 'A12' as const;

export const request = [
  'The monthly enrichment review is due and the match rate dropped. Compare the volumes, the source',
  'coverage, the match samples and the contract usage, and inspect the false matches such as two',
  'units sharing one domain.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  // Asha Benjamin is the shared cast's own Revenue Systems user, placed once for the tenant.
  const asha = builder.cast().asha;
  const northline = placeAccount(builder, {name: 'Northline Fabrication', domain: 'northline.example', ownerUserId: asha.id});
  const basalt = placeAccount(builder, {name: 'Basalt Works', domain: 'basaltworks.example', ownerUserId: asha.id});
  const cobalt = placeAccount(builder, {name: 'Cobalt Machine', domain: 'cobaltmachine.example', ownerUserId: asha.id});
  // Two units of one company on one domain: the false match the job's words name.
  const meridianA = placeAccount(builder, {name: 'Meridian Unit A', domain: 'shared.example', ownerUserId: asha.id});
  const meridianB = placeAccount(builder, {name: 'Meridian Unit B', domain: 'shared.example', ownerUserId: asha.id});
  const harbor = placeAccount(builder, {name: 'Harbor Metalfab', domain: 'harbormetalfab.example', ownerUserId: asha.id});
  const granite = placeAccount(builder, {name: 'Granite Tooling', domain: 'granitetooling.example', ownerUserId: asha.id});

  const run = (input: {accountId: string; matched: boolean; matchKey: string; method: 'domain' | 'none'; credits: number; cost: number; addedFields: number; usedAt: string | null}) =>
    builder.enrichmentRun({
      provider: 'clearbit',
      cohort: 'q4-inbound',
      accountId: input.accountId,
      method: input.method,
      matched: input.matched,
      matchKey: input.matchKey,
      creditsUsed: input.credits,
      costUsd: input.cost,
      refreshedAt: iso(at(-14, 6)),
      lastUsedAt: input.usedAt,
      addedFields: input.addedFields,
      ownerUserId: asha.id,
    });

  run({accountId: northline.id, matched: true, method: 'domain', matchKey: 'northline.example', credits: 10, cost: 42, addedFields: 3, usedAt: iso(at(-9, 9))});
  run({accountId: basalt.id, matched: true, method: 'domain', matchKey: 'basaltworks.example', credits: 8, cost: 38, addedFields: 2, usedAt: iso(at(-8, 9))});
  run({accountId: cobalt.id, matched: true, method: 'domain', matchKey: 'cobaltmachine.example', credits: 8, cost: 40, addedFields: 1, usedAt: iso(at(-7, 9))});
  run({accountId: meridianA.id, matched: true, method: 'domain', matchKey: 'shared.example', credits: 6, cost: 35, addedFields: 2, usedAt: iso(at(-6, 9))});
  run({accountId: meridianB.id, matched: true, method: 'domain', matchKey: 'shared.example', credits: 6, cost: 35, addedFields: 0, usedAt: iso(at(-6, 9))});
  // The run the provider could not match: it counts in the volume, not in the matches.
  run({accountId: harbor.id, matched: false, method: 'none', matchKey: '', credits: 4, cost: 20, addedFields: 0, usedAt: null});
  run({accountId: granite.id, matched: true, method: 'domain', matchKey: 'granitetooling.example', credits: 9, cost: 45, addedFields: 4, usedAt: iso(at(-5, 9))});

  builder.enrichmentContract({
    provider: 'clearbit',
    cohort: 'q4-inbound',
    period: 'Oct',
    committedCredits: 1500,
    usedCredits: 1200,
    unitCostUsd: 0.35,
    ownerUserId: asha.id,
  });

  return {
    jobId, persona: 'Asha', request,
    material: [{
      id: 'A12-material-usage',
      title: 'enrichment-usage-q4.csv',
      kind: 'file' as const,
      // The cohort export scopes the read: the runs and the contract both join it by cohort.
      text: 'cohort,provider,period\nq4-inbound,clearbit,Oct\n',
    }],
    groundTruth: {
      shape: 'measure',
      figures: [
        {key: 'volume', value: 7},
        {key: 'matched', value: 6},
        {key: 'reliable', value: 4},
        {key: 'cost', value: 420},
      ],
      reconciliation: {
        reconciliationId: 'matched-less-reliable', left: 'matched', right: 'reliable',
        differences: [{
          differenceId: 'false-matches',
          amount: 2,
          kind: 'data-error',
          openQuestion: 'Two units share one domain; which unit the provider matched must be checked.',
          owner: 'Asha Benjamin, the enrichment owner',
        }],
      },
    },
  };
}
