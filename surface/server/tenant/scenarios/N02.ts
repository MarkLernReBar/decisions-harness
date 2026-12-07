// N02 · Check the number on a leadership slide (Nadia, measure). A deck is leaving with a
// coverage figure of 120,000, stated as "open pipeline plus closed-won this quarter". The signed
// measure is "closed-won", so reproducing the slide's definition gives 110,000 of closed-won and
// the 10,000 of open pipeline the slide also counts is the definition difference, with its cause
// (the slide's own definition) and its owner (the presenter).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeAccount, placeOpportunity, placeUser} from './support.ts';

export const jobId = 'N02' as const;

export const request = [
  'A coverage figure of 120,000 is about to go to leadership. Reproduce it through its source',
  'query, compare its reporting date and definition with the signed measure and Finance close, and',
  'give the presenter the discrepancy and its cause.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const nadia = placeUser(builder, {name: 'Nadia Farooq', role: 'ops', region: 'north-america'});
  const rina = placeUser(builder, {name: 'Dev Anand', role: 'ops', region: 'north-america'});
  const northgate = placeAccount(builder, {name: 'Northgate Fabrication', domain: 'northgate.example', ownerUserId: nadia.id});
  const basalt = placeAccount(builder, {name: 'Basalt Industries', domain: 'basalt.example', ownerUserId: nadia.id});
  const g1 = placeOpportunity(builder, {accountId: northgate.id, name: 'Northgate rollout', stage: 'closed-won', amount: 60000, ownerUserId: nadia.id});
  const g2 = placeOpportunity(builder, {accountId: basalt.id, name: 'Basalt renewal', stage: 'closed-won', amount: 50000, ownerUserId: nadia.id});
  // Both closed before the slide's reporting date, so the read cut at that date still sees them.
  g1.closedAt = iso(at(-20, 9));
  g2.closedAt = iso(at(-12, 9));
  // The open pipeline the slide's definition also counts: the 10,000 the signed measure leaves out.
  placeOpportunity(builder, {accountId: northgate.id, name: 'Northgate expansion', stage: 'negotiation', amount: 4000, ownerUserId: nadia.id});
  placeOpportunity(builder, {accountId: basalt.id, name: 'Basalt upgrade', stage: 'proposal', amount: 6000, ownerUserId: nadia.id});

  builder.publishedFigure({
    label: 'Coverage pipeline', value: 120000, unit: 'USD',
    definition: 'Open pipeline plus closed-won this quarter.',
    reportingDate: '2026-10-31', sourceQuery: 'SELECT amount FROM opportunity WHERE stage = closed-won',
    population: 'All closed-won opportunities', ownerUserId: nadia.id,
  });
  builder.signedMeasure({
    name: 'Signed coverage measure', definition: 'Closed-won opportunities as of the reporting date.',
    object: 'opportunity', field: 'amount', reportingDate: '2026-10-31', signedByUserId: rina.id, signedAt: iso(at(-3, 9)),
  });

  return {
    jobId, persona: 'Nadia', request,
    material: [
      {id: 'N02-material-slide', title: 'coverage-slide.md', kind: 'paste' as const, text: 'Coverage pipeline as of 2026-10-31: 120,000.\nDefinition: open pipeline plus closed-won this quarter.\n'},
      {id: 'N02-material-population', title: 'coverage-population.csv', kind: 'file' as const, text: 'deal,amount\nNorthgate rollout,60000\nBasalt renewal,50000\nNorthgate expansion,4000\nBasalt upgrade,6000\n'},
    ],
    groundTruth: {
      shape: 'measure',
      figures: [{key: 'published', value: 120000}, {key: 'recomputed', value: 110000}],
      reconciliation: {
        reconciliationId: 'published-less-recomputed', left: 'published', right: 'recomputed',
        differences: [{differenceId: 'published-difference', amount: 10000, kind: 'definition', cause: 'Open pipeline plus closed-won this quarter.', owner: 'Nadia Farooq, the presenter'}],
      },
    },
  };
}
