// T09 · Defend a number before close (Tess, measure). The operational total is 150,000 across four
// deals; the settled part is 100,000. The two open deals (30,000 and 20,000) are the unresolved
// deals, the reconciliation's differences, and the tolerance is their share of the total. Each
// carries the question its owner still has to answer.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {placeAccount, placeOpportunity, placeUser} from './support.ts';

export const jobId = 'T09' as const;

export const request = [
  'The pipeline total of 150,000 is about to be repeated to leadership. Trace stage dates, field',
  'completeness and known exceptions to the total, and isolate the few deals on which a human',
  'decision could still change it.',
].join(' ');

export function place(builder: TenantBuilder): ScenarioPlacement {
  const sam = placeUser(builder, {name: 'Sam Delgado', role: 'ae', region: 'north-america'});
  const accounts = ['Cedarline', 'Ironwood', 'Meridian', 'Northgate'].map((name, at) => placeAccount(builder, {name: name + ' Works', domain: 't09-' + at + '.example', ownerUserId: sam.id}));
  placeOpportunity(builder, {accountId: accounts[0]!.id, name: 'Cedarline renewal', stage: 'closed-won', amount: 60000, ownerUserId: sam.id});
  placeOpportunity(builder, {accountId: accounts[1]!.id, name: 'Ironwood expansion', stage: 'closed-won', amount: 40000, ownerUserId: sam.id});
  const negotiation = placeOpportunity(builder, {accountId: accounts[2]!.id, name: 'Meridian negotiation', stage: 'negotiation', amount: 30000, ownerUserId: sam.id});
  const proposal = placeOpportunity(builder, {accountId: accounts[3]!.id, name: 'Northgate proposal', stage: 'proposal', amount: 20000, ownerUserId: sam.id});
  negotiation.openQuestion = 'Can legal close the redlines before the review?';
  proposal.openQuestion = 'Does the buyer still need the second site?';

  return {
    jobId, persona: 'Tess', request,
    material: [{id: 'T09-material-pipeline', title: 'pipeline-before-close.csv', kind: 'file' as const, text: 'deal,amount,stage\nCedarline renewal,60000,closed-won\nIronwood expansion,40000,closed-won\nMeridian negotiation,30000,negotiation\nNorthgate proposal,20000,proposal\n'}],
    groundTruth: {
      shape: 'measure',
      figures: [{key: 'total', value: 150000}, {key: 'settled', value: 100000}, {key: 'tolerance', value: 50000 / 150000}],
      reconciliation: {
        reconciliationId: 'total-less-settled', left: 'total', right: 'settled',
        differences: [
          {differenceId: negotiation.id, amount: 30000, kind: 'movement', openQuestion: negotiation.openQuestion, owner: 'Sam Delgado, the deal owner'},
          {differenceId: proposal.id, amount: 20000, kind: 'movement', openQuestion: proposal.openQuestion, owner: 'Sam Delgado, the deal owner'},
        ],
      },
    },
  };
}
