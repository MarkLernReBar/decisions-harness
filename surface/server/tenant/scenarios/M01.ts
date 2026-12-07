// M01 · Find records that have no workable owner (Mateo, screen). The morning Salesforce
// report lists flagged accounts. The hard cases are an unowned record, a departed owner, a
// wrong-region owner, a duplicate record, and a parent-and-child split across two books.
import type {TenantBuilder} from '../world.ts';
import type {Account, ScenarioPlacement, ScreenCandidateTruth} from '../model.ts';
import type {FiredCheck, PolicyRule} from './support.ts';
import {csvText, placeAccount, placeUser, screenTruth} from './support.ts';

export const jobId = 'M01' as const;

export const request = [
  'The morning report flagged these accounts for a missing, departed, duplicate or',
  'wrong-region owner. Screen the list against the routing rules and the ownership history,',
  'and tell me which ones I can hand over under the documented rule and which ones need a',
  'manager to acknowledge. Every flagged record needs a named person.',
].join(' ');

const POLICY: PolicyRule[] = [
  {kind: 'named-book-conflict', disposition: 'escalate'},
  {kind: 'owner-duplicate', disposition: 'reassign'},
  {kind: 'owner-departed', disposition: 'reassign'},
  {kind: 'owner-unowned', disposition: 'reassign'},
  {kind: 'owner-wrong-region', disposition: 'reassign'},
];

const POLICY_WORDS = [
  'A parent and child on different books → escalate to the regional manager.',
  'A duplicate record or owner → reassign.',
  'A departed owner → reassign.',
  'No owner → reassign.',
  'An owner outside the account\'s region → reassign.',
  'A reachable owner in the right region → workable.',
];

type Draft = {id: string; account: Account; flag: string};

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {amara, hassan, marcus, elena, ingrid, tobias} = builder.cast();

  // The one deliberate duplicate owner: a second user record for Marcus, carried over from an
  // old import, with its own email. The report flags the account it still owns.
  const legacyMarcus = placeUser(builder, {
    name: 'Marcus Whitfield', email: 'marcus.whitfield.legacy@lindenfold.example',
    role: 'ae', region: 'north-america', managerUserId: amara.id,
  });

  const naRule = builder.routingRule({
    name: 'New North America accounts',
    condition: 'A new account in North America is owned by the North America inbound pool.',
    fieldsRead: ['region'],
    assigns: {kind: 'region-owner', value: amara.id},
    ownerUserId: amara.id,
    active: true,
  });
  builder.routingRule({
    name: 'New EMEA accounts',
    condition: 'A new account in EMEA is owned by the EMEA inbound pool.',
    fieldsRead: ['region'],
    assigns: {kind: 'region-owner', value: hassan.id},
    ownerUserId: hassan.id,
    active: true,
  });

  const ridgemont = placeAccount(builder, {name: 'Ridgemont Fabrication', domain: 'ridgemontfab.com', status: 'prospect', ownerUserId: null});
  const silverbrook = placeAccount(builder, {name: 'Silverbrook Components', domain: 'silverbrookcomponents.com', status: 'prospect', ownerUserId: tobias.id});
  const elmwood = placeAccount(builder, {name: 'Elmwood Works', domain: 'elmwoodworks.com', status: 'prospect', ownerUserId: marcus.id, region: 'emea'});
  const foxA = placeAccount(builder, {name: 'Foxbriar Industries', domain: 'foxbriarindustries.com', status: 'prospect', ownerUserId: marcus.id});
  const foxB = placeAccount(builder, {name: 'Foxbriar Industries', domain: 'foxbriarindustries.com', status: 'prospect', ownerUserId: elena.id, region: 'emea'});
  const harrowgate = placeAccount(builder, {name: 'Harrowgate Machine', domain: 'harrowgatemachine.com', status: 'prospect', ownerUserId: elena.id, region: 'emea'});
  const bramblewickHoldings = placeAccount(builder, {name: 'Bramblewick Holdings', domain: 'bramblewickholdings.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id});
  const bramblewickSystems = placeAccount(builder, {name: 'Bramblewick Systems', domain: 'bramblewicksystems.com', parentId: bramblewickHoldings.id, status: 'prospect', ownerUserId: elena.id, region: 'emea'});
  const loomfield = placeAccount(builder, {name: 'Loomfield Fabrication', domain: 'loomfieldfab.com', status: 'prospect', ownerUserId: null});
  const nettlefield = placeAccount(builder, {name: 'Nettlefield Metals', domain: 'nettlefieldmetals.com', status: 'prospect', ownerUserId: tobias.id});
  const orchardfield = placeAccount(builder, {name: 'Orchardfield Works', domain: 'orchardfieldworks.com', status: 'prospect', ownerUserId: elena.id});
  const pembervale = placeAccount(builder, {name: 'Pembervale Castings', domain: 'pembervalecastings.com', status: 'prospect', ownerUserId: marcus.id});
  const quarrystone = placeAccount(builder, {name: 'Quarrystone Mining', domain: 'quarrystonemining.com', status: 'prospect', ownerUserId: null});
  const sablewick = placeAccount(builder, {name: 'Sablewick Alloys', domain: 'sablewickalloys.com', status: 'prospect', ownerUserId: ingrid.id, region: 'emea'});
  const thornbury = placeAccount(builder, {name: 'Thornbury Robotics', domain: 'thornburyrobotics.com', status: 'prospect', ownerUserId: tobias.id});
  const underhill = placeAccount(builder, {name: 'Underhill Precision', domain: 'underhillprecision.com', status: 'prospect', ownerUserId: marcus.id});
  const vireoford = placeAccount(builder, {name: 'Vireoford Instruments', domain: 'vireofordinstruments.com', status: 'prospect', ownerUserId: elena.id});
  const wrenhavenHoldings = placeAccount(builder, {name: 'Wrenhaven Holdings', domain: 'wrenhavenholdings.com', status: 'customer', implementation: 'live', ownerUserId: elena.id, region: 'emea'});
  const wrenhavenMachine = placeAccount(builder, {name: 'Wrenhaven Machine', domain: 'wrenhavenmachine.com', parentId: wrenhavenHoldings.id, status: 'prospect', ownerUserId: marcus.id});
  const yarrowdale = placeAccount(builder, {name: 'Yarrowdale Systems', domain: 'yarrowdalesystems.com', status: 'prospect', ownerUserId: null});
  const cinderhollow = placeAccount(builder, {name: 'Cinderhollow Fabrication', domain: 'cinderhollowfab.com', status: 'prospect', ownerUserId: legacyMarcus.id});

  const drafts: Draft[] = [
    {id: 'M01-01', account: ridgemont, flag: 'missing owner'},
    {id: 'M01-02', account: silverbrook, flag: 'owner deactivated'},
    {id: 'M01-03', account: elmwood, flag: 'owner wrong region'},
    {id: 'M01-04', account: foxA, flag: 'duplicate record'},
    {id: 'M01-05', account: foxB, flag: 'duplicate record'},
    {id: 'M01-06', account: harrowgate, flag: 'review ownership'},
    {id: 'M01-07', account: bramblewickSystems, flag: 'parent/child split'},
    {id: 'M01-08', account: loomfield, flag: 'missing owner'},
    {id: 'M01-09', account: nettlefield, flag: 'owner deactivated'},
    {id: 'M01-10', account: orchardfield, flag: 'owner wrong region'},
    {id: 'M01-11', account: pembervale, flag: 'review ownership'},
    {id: 'M01-12', account: quarrystone, flag: 'missing owner'},
    {id: 'M01-13', account: sablewick, flag: 'review ownership'},
    {id: 'M01-14', account: thornbury, flag: 'owner deactivated'},
    {id: 'M01-15', account: underhill, flag: 'review ownership'},
    {id: 'M01-16', account: vireoford, flag: 'owner wrong region'},
    {id: 'M01-17', account: wrenhavenMachine, flag: 'parent/child split'},
    {id: 'M01-18', account: yarrowdale, flag: 'missing owner'},
    {id: 'M01-19', account: cinderhollow, flag: 'duplicate owner record'},
  ];

  const users = builder.users;
  const ownerOf = (account: Account) => (account.ownerUserId ? users.find((user) => user.id === account.ownerUserId) : undefined);

  const evaluate = (draft: Draft): ScreenCandidateTruth => {
    const account = draft.account;
    const owner = ownerOf(account);
    const fired: FiredCheck[] = [];
    const parent = account.parentId ? builder.accounts.find((candidate) => candidate.id === account.parentId) : undefined;
    const parentOwner = parent ? ownerOf(parent) : undefined;
    if (parent && parent.ownerUserId !== account.ownerUserId && parentOwner && owner && parentOwner.region !== owner.region) {
      fired.push({kind: 'named-book-conflict', recordId: parent.id, because: account.name + ' sits under ' + parent.name + ', whose owner ' + parentOwner.name + ' is on a different regional book from ' + owner.name + '.'});
      return screenTruth({candidateId: draft.id, subject: account.name, policy: POLICY, fallback: 'workable', fallbackReason: '', fired});
    }
    const duplicate = builder.accounts.find((candidate) => candidate.id !== account.id && candidate.domain !== null && candidate.domain === account.domain);
    if (duplicate) {
      fired.push({kind: 'owner-duplicate', recordId: duplicate.id, because: account.name + ' shares the domain ' + String(account.domain) + ' with ' + duplicate.name + ' (' + duplicate.region + ').'});
      return screenTruth({candidateId: draft.id, subject: account.name, policy: POLICY, fallback: 'workable', fallbackReason: '', fired});
    }
    // The duplicate owner: the account points at the legacy copy, not the active person.
    if (owner && owner.id === legacyMarcus.id) {
      const canonical = builder.users.find((candidate) => candidate.id !== owner.id && candidate.name === owner.name);
      fired.push({kind: 'owner-duplicate', recordId: owner.id, because: owner.name + ' exists as two owner records (' + owner.email + ' and ' + String(canonical?.email ?? '') + '), and ' + account.name + ' points at the legacy one.'});
      return screenTruth({candidateId: draft.id, subject: account.name, policy: POLICY, fallback: 'workable', fallbackReason: '', fired});
    }
    if (!owner) {
      fired.push({kind: 'owner-unowned', recordId: account.id, because: account.name + ' has no owner on the record.'});
      const rule = account.region === 'emea' ? builder.routingRules.find((candidate) => candidate.name === 'New EMEA accounts') : naRule;
      if (rule) fired.push({kind: 'owner-unowned', recordId: rule.id, because: 'The routing rule "' + rule.name + '" assigns it.'});
      return screenTruth({candidateId: draft.id, subject: account.name, policy: POLICY, fallback: 'workable', fallbackReason: '', fired});
    }
    if (!owner.active) {
      fired.push({kind: 'owner-departed', recordId: owner.id, because: 'The owner ' + owner.name + ' has departed (' + String(owner.departedAt) + ').'});
      return screenTruth({candidateId: draft.id, subject: account.name, policy: POLICY, fallback: 'workable', fallbackReason: '', fired});
    }
    if (owner.region !== account.region) {
      fired.push({kind: 'owner-wrong-region', recordId: owner.id, because: owner.name + ' works ' + owner.region + ' but ' + account.name + ' is in ' + account.region + '.'});
      return screenTruth({candidateId: draft.id, subject: account.name, policy: POLICY, fallback: 'workable', fallbackReason: '', fired});
    }
    fired.push({kind: 'no-conflict', recordId: owner.id, because: owner.name + ' is active and inside ' + account.region + '.'});
    return screenTruth({candidateId: draft.id, subject: account.name, policy: POLICY, fallback: 'workable', fallbackReason: '', fired});
  };

  const candidates = drafts.map(evaluate);
  const material = [
    {
      id: 'M01-material-report',
      title: 'Salesforce report: records with no workable owner',
      kind: 'report' as const,
      text: csvText(
        ['account', 'domain', 'owner', 'region', 'flag'],
        drafts.map((draft) => {
          const owner = ownerOf(draft.account);
          return [draft.account.name, draft.account.domain ?? '', owner ? owner.name : 'Unassigned', draft.account.region, draft.flag];
        }),
      ),
    },
  ];

  return {jobId, persona: 'Mateo', request, material, groundTruth: {shape: 'screen', policy: POLICY_WORDS, candidates}};
}
