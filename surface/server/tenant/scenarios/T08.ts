// T08 · Answer a rep during a live call (Tess, screen). A rep is on a call with a customer
// who is naming the group's other plants. Every name is checked for an existing customer
// relationship. The hard cases are a name two accounts share, a plant that is a business unit
// of a customer, a checked non-match beside an unresolved identity, and a name with no field
// the check can use.
import type {TenantBuilder} from '../world.ts';
import type {Account, ScenarioPlacement, ScreenCandidateTruth} from '../model.ts';
import type {FiredCheck, PolicyRule} from './support.ts';
import {csvText, norm, placeAccount, screenTruth} from './support.ts';

export const jobId = 'T08' as const;

export const request = [
  'Owen is on a live call with Dana at Ravenswood Fabrication. She says the group also runs',
  'the plants on the list he pasted. Tell him which of these are already customers, which are',
  'not, and which we cannot resolve from the records. He needs it before the call ends.',
].join(' ');

const POLICY: PolicyRule[] = [
  {kind: 'subsidiary-of-customer', disposition: 'customer'},
  {kind: 'customer', disposition: 'customer'},
  {kind: 'shared-name', disposition: "can't check"},
  {kind: 'uncertain-name-match', disposition: "can't check"},
  {kind: 'missing-domain', disposition: "can't check"},
];

const POLICY_WORDS = [
  'A plant whose parent is a customer → customer.',
  'An account with customer status → customer.',
  'A name that matches two accounts → can\'t check.',
  'A near name that is not an exact match → can\'t check.',
  'No domain and no name match → can\'t check.',
  'No relationship found after a checked search → not a customer.',
];

type Draft = {id: string; name: string; domain: string};

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {owen, sara} = builder.cast();

  const ravenswood = placeAccount(builder, {name: 'Ravenswood Fabrication', domain: 'ravenswoodfab.com', status: 'customer', implementation: 'live', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Bellhaven Plant', domain: 'bellhavenplant.com', parentId: ravenswood.id, status: 'prospect', ownerUserId: sara.id});
  placeAccount(builder, {name: 'Pinehurst Manufacturing', domain: 'pinehurst-north.com', status: 'customer', implementation: 'live', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Pinehurst Manufacturing', domain: 'pinehurst-apac.com', status: 'prospect', ownerUserId: owen.id, region: 'apac'});
  placeAccount(builder, {name: 'Tollbrook Fabrication', domain: 'tollbrookfab.com', status: 'customer', implementation: 'live', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Dunbrook Castings', domain: 'dunbrookcastings.com', status: 'customer', implementation: 'live', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Halden Robotics', domain: 'haldenrobotics.com', status: 'prospect', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Windermere Machine', domain: 'windermeremachine.com', status: 'prospect', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Calder Precision', domain: 'calderprecision.com', status: 'prospect', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Easthope Precision', domain: 'easthopeprecision.com', status: 'customer', implementation: 'live', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Grangemoor Holdings', domain: 'grangemoorholdings.com', status: 'customer', implementation: 'live', ownerUserId: owen.id});
  placeAccount(builder, {name: 'Marchmont Works', domain: 'marchmontworks.com', status: 'customer', implementation: 'live', ownerUserId: owen.id});

  const drafts: Draft[] = [
    {id: 'T08-01', name: 'Ravenswood Fabrication', domain: 'ravenswoodfab.com'},
    {id: 'T08-02', name: 'Bellhaven Plant', domain: 'bellhavenplant.com'},
    {id: 'T08-03', name: 'Pinehurst Manufacturing', domain: ''},
    {id: 'T08-04', name: 'Kestrelford Instruments', domain: 'kestrelfordinstruments.com'},
    {id: 'T08-05', name: 'Ironridge Systems', domain: ''},
    {id: 'T08-06', name: 'Tollbrook Fabrication', domain: 'tollbrookfab.com'},
    {id: 'T08-07', name: 'Tollbrook Works', domain: ''},
    {id: 'T08-08', name: 'Dunbrook Castings', domain: 'dunbrookcastings.com'},
    {id: 'T08-09', name: 'Halden Robotics', domain: 'haldenrobotics.com'},
    {id: 'T08-10', name: 'Windermere Machine', domain: 'windermeremachine.com'},
    {id: 'T08-11', name: 'Calder Precision', domain: 'calderprecision.com'},
    {id: 'T08-12', name: 'Easthope Precision', domain: 'easthopeprecision.com'},
    {id: 'T08-13', name: 'Grangemoor Holdings', domain: 'grangemoorholdings.com'},
    {id: 'T08-14', name: 'Kelbrook Systems', domain: ''},
    {id: 'T08-15', name: 'Marchmont Works', domain: 'marchmontworks.com'},
    {id: 'T08-16', name: 'Ravenswood Group', domain: ''},
    {id: 'T08-17', name: 'Quartzridge Instruments', domain: 'quartzridgeinstruments.com'},
  ];

  const evaluate = (draft: Draft): ScreenCandidateTruth => {
    const domain = draft.domain.trim().toLowerCase();
    const byDomain = domain ? builder.accounts.find((account) => account.domain?.toLowerCase() === domain) : undefined;
    const byName = builder.accounts.filter((account) => account.normalizedName === norm(draft.name));

    if (byDomain) {
      const parent = byDomain.parentId ? builder.accounts.find((account) => account.id === byDomain.parentId) : undefined;
      if (parent && parent.status === 'customer') {
        const fired: FiredCheck[] = [
          {kind: 'subsidiary-of-customer', recordId: parent.id, because: byDomain.name + ' is a plant of ' + parent.name + ', an existing customer.'},
          {kind: 'exact-domain-match', recordId: byDomain.id, because: draft.name + ' matches ' + byDomain.name + ' on the exact domain ' + domain + '.'},
        ];
        return screenTruth({candidateId: draft.id, subject: draft.name, policy: POLICY, fallback: 'not-a-customer', fallbackReason: '', fired});
      }
      const fired: FiredCheck[] = [
        {kind: 'exact-domain-match', recordId: byDomain.id, because: draft.name + ' matches ' + byDomain.name + ' on the exact domain ' + domain + '.'},
      ];
      if (byDomain.status === 'customer') fired.push({kind: 'customer', recordId: byDomain.id, because: byDomain.name + ' has customer status.'});
      else fired.push({kind: 'checked-nonmatch', recordId: byDomain.id, because: byDomain.name + ' is a known account but not a customer (status ' + byDomain.status + ').'});
      return screenTruth({candidateId: draft.id, subject: draft.name, policy: POLICY, fallback: 'not-a-customer', fallbackReason: '', fired});
    }

    if (byName.length > 1) {
      const fired: FiredCheck[] = [{kind: 'shared-name', recordId: byName[0]?.id ?? draft.id, because: draft.name + ' is the name of ' + byName.length + ' accounts, ' + byName.map((account) => account.name + ' (' + account.region + ')').join(' and ') + '.'}];
      return screenTruth({candidateId: draft.id, subject: draft.name, policy: POLICY, fallback: 'not-a-customer', fallbackReason: '', fired});
    }
    if (byName.length === 1 && byName[0]) {
      const account = byName[0];
      const fired: FiredCheck[] = [{kind: 'resolved-by-name', recordId: account.id, because: draft.name + ' resolves to ' + account.name + ' by name.'}];
      if (account.status === 'customer') fired.push({kind: 'customer', recordId: account.id, because: account.name + ' has customer status.'});
      else fired.push({kind: 'checked-nonmatch', recordId: account.id, because: account.name + ' is not a customer (status ' + account.status + ').'});
      return screenTruth({candidateId: draft.id, subject: draft.name, policy: POLICY, fallback: 'not-a-customer', fallbackReason: '', fired});
    }

    const near = nearName(builder.accounts, draft.name);
    if (near) {
      const fired: FiredCheck[] = [{kind: 'uncertain-name-match', recordId: near.id, because: draft.name + ' might be ' + near.name + ', but the names are not identical.'}];
      return screenTruth({candidateId: draft.id, subject: draft.name, policy: POLICY, fallback: 'not-a-customer', fallbackReason: '', fired});
    }
    if (!domain) {
      const fired: FiredCheck[] = [{kind: 'missing-domain', recordId: null, because: 'The name has no domain and matches no account, so the check cannot run.'}];
      return screenTruth({candidateId: draft.id, subject: draft.name, policy: POLICY, fallback: 'not-a-customer', fallbackReason: '', fired});
    }
    const fired: FiredCheck[] = [{kind: 'checked-nonmatch', recordId: null, because: 'A search on ' + domain + ' and on the name found no account.'}];
    return screenTruth({candidateId: draft.id, subject: draft.name, policy: POLICY, fallback: 'not-a-customer', fallbackReason: '', fired});
  };

  const candidates = drafts.map(evaluate);
  const rows = drafts.map((draft) => [draft.name, draft.domain]);
  const material = [
    {
      id: 'T08-material-list',
      title: 'Names Dana read out (17)',
      kind: 'paste' as const,
      text: csvText(['company', 'domain'], rows),
    },
    {
      id: 'T08-material-message',
      title: 'Slack message from Owen Brennan',
      kind: 'message' as const,
      text: 'On the call now. She says these are all part of the group. Any already customers? I have 5 minutes.',
    },
  ];

  return {jobId, persona: 'Tess', request, material, groundTruth: {shape: 'screen', policy: POLICY_WORDS, candidates}};
}

function nearName(accounts: readonly Account[], name: string): Account | undefined {
  const wanted = norm(name).split(' ')[0] ?? '';
  return accounts.find((account) => account.normalizedName !== norm(name) && account.normalizedName.split(' ')[0] === wanted);
}
