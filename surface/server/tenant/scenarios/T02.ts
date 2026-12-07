// T02 · Screen a list before outreach (Tess, screen). The campaign owner is about to load a
// webinar follow-up list; every company is checked against customers, open implementations,
// open opportunities, do-not-contact flags and touches in the last 30 days. The hard cases
// are an exact domain match beside an uncertain name or location match, a blank domain the
// check cannot resolve, and a departed owner.
import type {TenantBuilder} from '../world.ts';
import type {Account, ScenarioPlacement, ScreenCandidateTruth} from '../model.ts';
import type {FiredCheck, PolicyRule} from './support.ts';
import {AS_OF, at, csvText, iso, norm, placeAccount, placeActivity, placeOpportunity, screenTruth} from './support.ts';

export const jobId = 'T02' as const;

export const request = [
  'Priya is loading her Q3 plant-maintenance webinar follow-up into the inbound sequence',
  'tomorrow morning. Screen the attached list before she loads it: match every company',
  'against customers, open implementations, open opportunities, do-not-contact flags and',
  'touches in the last 30 days. Tell me which rows to withhold, which to hold, which to',
  'reassign, and which you could not check. Leave a reason and the records for each one.',
].join(' ');

const POLICY: PolicyRule[] = [
  {kind: 'suppression', disposition: 'exclude'},
  {kind: 'do-not-contact', disposition: 'exclude'},
  {kind: 'customer', disposition: 'withhold'},
  {kind: 'open-implementation', disposition: 'hold'},
  {kind: 'open-opportunity', disposition: 'hold'},
  {kind: 'recent-touch', disposition: 'hold'},
  {kind: 'owner-departed', disposition: 'reassign'},
];

const POLICY_WORDS = [
  'Suppression list or do-not-contact flag → exclude.',
  'Existing customer → withhold.',
  'Open implementation → hold.',
  'Open opportunity → hold.',
  'Touched in the last 30 days → hold.',
  'Owner has departed → reassign.',
  'Identity not resolvable to exactly one account → can\'t check.',
  'No check fires → send.',
];

const FALLBACK_REASON = 'No customer, implementation, opportunity, do-not-contact, recent-touch or owner problem was found.';

type Draft = {id: string; company: string; domain: string; city: string};

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {marcus, elena, tobias, rafael} = builder.cast();

  placeAccount(builder, {name: 'Cedarline Fabrication', domain: 'cedarlinefab.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Meridianvale Group', domain: 'meridianvalegroup.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Ironbrook Holdings', domain: 'ironbrookholdings.com', status: 'customer', implementation: 'in-progress', ownerUserId: marcus.id});
  const vantagepoint = placeAccount(builder, {name: 'Vantagepoint Precision', domain: 'vantagepointprecision.com', status: 'prospect', ownerUserId: marcus.id});
  const sablerock = placeAccount(builder, {name: 'Sablerock Components', domain: 'sablerockcomponents.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Kestrelton Tooling', domain: 'kestreltontooling.com', status: 'prospect', ownerUserId: marcus.id, doNotContact: true});
  placeAccount(builder, {name: 'Northgrove Machine', domain: 'northgrovemachine.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Pioneerfield Metals', domain: 'pioneerfieldmetals.com', status: 'prospect', ownerUserId: marcus.id});
  const stonebrook = placeAccount(builder, {name: 'Stonebrook Fabrication', domain: 'stonebrookfabrication.com', status: 'former customer', ownerUserId: marcus.id});
  const harborline = placeAccount(builder, {name: 'Harborline Works', domain: 'harborlineworks.com', status: 'former customer', ownerUserId: elena.id});
  placeAccount(builder, {name: 'Anvilcrest Industries', domain: 'anvilcrestindustries.com', status: 'prospect', ownerUserId: tobias.id});
  placeAccount(builder, {name: 'Bellcrest Tooling', domain: 'bellcresttooling.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Ironbrook Holdings', domain: 'ironbrook-emea.example', status: 'customer', implementation: 'live', ownerUserId: rafael.id, region: 'emea'});
  placeAccount(builder, {name: 'Cloverfield Alloys', domain: null, status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Ashvale Precision', domain: 'ashvaleprecision.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Mosswick Robotics', domain: 'mosswickrobotics.com', status: 'prospect', ownerUserId: marcus.id, doNotContact: true});
  placeAccount(builder, {name: 'Zenobrook Works', domain: 'zenobrookworks.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Ingramvale Fabrication', domain: 'ingramfab-north.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Ingramvale Fabrication', domain: 'ingramfab-apac.com', status: 'customer', implementation: 'live', ownerUserId: marcus.id, region: 'apac'});

  // Opportunities that make an account hold.
  placeOpportunity(builder, {accountId: vantagepoint.id, name: 'Vantagepoint — Pilot', stage: 'proposal', ownerUserId: marcus.id});
  placeOpportunity(builder, {accountId: harborline.id, name: 'Harborline — Renewal', stage: 'negotiation', ownerUserId: elena.id});

  // Touches: one inside the 30-day window, one well outside it.
  placeActivity(builder, {aboutId: sablerock.id, aboutType: 'account', system: 'outreach', type: 'email', when: iso(at(-12, 11)), detail: 'Sent the maintenance benchmark', whoUserId: marcus.id});
  placeActivity(builder, {aboutId: stonebrook.id, aboutType: 'account', system: 'salesforce', type: 'call', when: iso(at(-200, 11)), detail: 'Last renewal conversation', whoUserId: marcus.id});

  // A suppression list the campaign must respect.
  const suppression = builder.suppressionList({
    name: 'Campaign opt-outs, Q4',
    reason: 'Marketing Ops removed these companies from outbound campaigns.',
    domains: ['northgrovemachine.com'],
    emails: [],
    accountIds: [],
    createdAt: iso(at(-20, 9)),
  });

  // The list the sender would attach.
  const drafts: Draft[] = [
    {id: 'T02-01', company: 'Cedarline Fabrication', domain: 'cedarlinefab.com', city: 'Toledo'},
    {id: 'T02-02', company: 'Meridianvale Works', domain: 'meridianvaleworks.com', city: 'Toledo'},
    {id: 'T02-03', company: 'Ironbrook Holdings', domain: 'ironbrookholdings.com', city: 'Green Bay'},
    {id: 'T02-04', company: 'Vantagepoint Precision', domain: 'vantagepointprecision.com', city: 'Wichita'},
    {id: 'T02-05', company: 'Sablerock Components', domain: 'sablerockcomponents.com', city: 'Hamilton'},
    {id: 'T02-06', company: 'Kestrelton Tooling', domain: 'kestreltontooling.com', city: 'Monterrey'},
    {id: 'T02-07', company: 'Northgrove Machine', domain: 'northgrovemachine.com', city: 'Toledo'},
    {id: 'T02-08', company: 'Graniteridge Systems', domain: '', city: 'Wichita'},
    {id: 'T02-09', company: 'Pioneerfield Metals', domain: 'pioneerfieldmetals.com', city: 'Green Bay'},
    {id: 'T02-10', company: 'Stonebrook Fabrication', domain: 'stonebrookfabrication.com', city: 'Toledo'},
    {id: 'T02-11', company: 'Harborline Works', domain: 'harborlineworks.com', city: 'Hamilton'},
    {id: 'T02-12', company: 'Anvilcrest Industries', domain: 'anvilcrestindustries.com', city: 'Monterrey'},
    {id: 'T02-13', company: 'Bellcrest Tooling', domain: 'bellcresttooling.com', city: 'Wichita'},
    {id: 'T02-14', company: 'Ironbrook Works', domain: 'ironbrookworks.example', city: 'Wichita'},
    {id: 'T02-15', company: 'Cloverfield Alloys', domain: '', city: 'Green Bay'},
    {id: 'T02-16', company: 'Netherford Systems', domain: 'netherfordsystems.com', city: 'Toledo'},
    {id: 'T02-17', company: 'Ashvale Precision', domain: 'ashvaleprecision.com', city: 'Hamilton'},
    {id: 'T02-18', company: 'Mosswick Robotics', domain: 'mosswickrobotics.com', city: 'Monterrey'},
    {id: 'T02-19', company: 'Zenobrook Works', domain: 'zenobrookworks.com', city: 'Wichita'},
    {id: 'T02-20', company: 'Ingramvale Fabrication', domain: '', city: 'Green Bay'},
  ];

  const openOpportunities = new Set(builder.opportunities.filter((opp) => opp.open).map((opp) => opp.accountId));
  const latestTouch = new Map<string, number>();
  for (const activity of builder.activities) {
    const previous = latestTouch.get(activity.aboutId) ?? 0;
    const when = Date.parse(activity.when);
    if (when > previous) latestTouch.set(activity.aboutId, when);
  }
  const now = Date.parse(AS_OF);
  const within30Days = (accountId: string): boolean => {
    const when = latestTouch.get(accountId);
    return when !== undefined && now - when <= 30 * 24 * 3600_000;
  };

  // A suppression match can fire even for a row whose account is not found.
  const suppressionFired = (domain: string): FiredCheck[] => {
    if (domain && suppression.domains.includes(domain)) {
      return [{kind: 'suppression', recordId: suppression.id, because: 'The domain ' + domain + ' is on the suppression list "Campaign opt-outs, Q4".'}];
    }
    return [];
  };

  // The account facts that make a check fire. Read from the placed records, not typed.
  const accountFired = (account: Account, fired: FiredCheck[]): FiredCheck[] => {
    if (account.status === 'customer') fired.push({kind: 'customer', recordId: account.id, because: account.name + ' is an existing customer.'});
    if (account.implementation === 'in-progress' || account.implementation === 'on-hold') {
      fired.push({kind: 'open-implementation', recordId: account.id, because: account.name + ' has an implementation ' + account.implementation + '.'});
    }
    if (openOpportunities.has(account.id)) {
      const opp = builder.opportunities.find((candidate) => candidate.accountId === account.id && candidate.open);
      if (opp) fired.push({kind: 'open-opportunity', recordId: opp.id, because: 'An opportunity for ' + account.name + ' is still open.'});
    }
    if (within30Days(account.id)) fired.push({kind: 'recent-touch', recordId: account.id, because: account.name + ' was touched in the last 30 days.'});
    if (account.doNotContact) fired.push({kind: 'do-not-contact', recordId: account.id, because: account.name + ' carries a do-not-contact flag.'});
    const rep = account.ownerUserId ? builder.users.find((user) => user.id === account.ownerUserId) : undefined;
    if (rep && !rep.active) fired.push({kind: 'owner-departed', recordId: rep.id, because: 'The owner, ' + rep.name + ', has departed and cannot work the row.'});
    return fired;
  };

  const evaluate = (draft: Draft): ScreenCandidateTruth => {
    const domain = draft.domain.trim().toLowerCase();
    const base = suppressionFired(domain);
    const byDomain = domain ? builder.accounts.find((account) => account.domain?.toLowerCase() === domain) : undefined;
    const byName = builder.accounts.filter((account) => account.normalizedName === norm(draft.company));

    if (byDomain) {
      const fired = accountFired(byDomain, [...base, {kind: 'exact-domain-match', recordId: byDomain.id, because: draft.company + ' matches ' + byDomain.name + ' on the exact domain ' + domain + '.'}]);
      return screenTruth({candidateId: draft.id, subject: draft.company, policy: POLICY, fallback: 'send', fallbackReason: FALLBACK_REASON, fired});
    }
    if (byName.length === 1 && byName[0]) {
      const account = byName[0];
      const fired = accountFired(account, [...base, {kind: 'uncertain-name-match', recordId: account.id, because: draft.company + ' resolves to ' + account.name + ' by name only.'}]);
      return screenTruth({candidateId: draft.id, subject: draft.company, policy: POLICY, fallback: 'send', fallbackReason: FALLBACK_REASON, fired});
    }
    if (byName.length > 1) {
      const first = byName[0];
      const fired: FiredCheck[] = [...base, {kind: 'ambiguous-name', recordId: first ? first.id : null, because: draft.company + ' is the name of ' + byName.length + ' accounts and the row has no domain to tell them apart.'}];
      return screenTruth({candidateId: draft.id, subject: draft.company, policy: POLICY, fallback: "can't check", fallbackReason: '', fired});
    }
    // No account matched. A blank domain leaves the identity unresolved; a domain that matched
    // nothing is a checked non-match unless a near name or the suppression list interrupts.
    const near = nearName(builder.accounts, draft.company);
    if (!domain) {
      const fired: FiredCheck[] = near
        ? [{kind: 'uncertain-name-match', recordId: near.id, because: draft.company + ' might be ' + near.name + ', but the row has no domain and the names are not identical.'}]
        : [{kind: 'missing-domain', recordId: null, because: 'The row has no domain and no account name matched, so the check cannot run.'}];
      return screenTruth({candidateId: draft.id, subject: draft.company, policy: POLICY, fallback: "can't check", fallbackReason: '', fired: [...base, ...fired]});
    }
    if (near) {
      const sameCity = near.billingLocation.city === draft.city;
      const fired = [...base, {kind: 'uncertain-name-match' as const, recordId: near.id, because: draft.company + ' might be ' + near.name + ', but the domains differ and the names are not identical.'}];
      if (sameCity) fired.push({kind: 'uncertain-location-match', recordId: near.id, because: 'Both records list ' + draft.city + '.'});
      return screenTruth({candidateId: draft.id, subject: draft.company, policy: POLICY, fallback: "can't check", fallbackReason: '', fired});
    }
    return screenTruth({candidateId: draft.id, subject: draft.company, policy: POLICY, fallback: 'send', fallbackReason: FALLBACK_REASON, fired: base});
  };

  const candidates = drafts.map(evaluate);

  const material = [
    {
      id: 'T02-material-list',
      title: 'Q3 webinar follow-up list (20 rows)',
      kind: 'file' as const,
      text: csvText(['company', 'domain', 'city'], drafts.map((draft) => [draft.company, draft.domain, draft.city])),
    },
    {
      id: 'T02-material-message',
      title: 'Message from Priya Nandakumar',
      kind: 'message' as const,
      text: 'Can you screen this before it loads tomorrow? If a company is already a customer or has an open deal, I do not want it in the sequence. Same for anyone we touched this month.',
    },
  ];

  return {jobId, persona: 'Tess', request, material, groundTruth: {shape: 'screen', policy: POLICY_WORDS, candidates}};
}

// A near name: shares a leading token with the candidate but is not an exact normalized match.
function nearName(accounts: readonly Account[], company: string): Account | undefined {
  const wanted = norm(company).split(' ')[0] ?? '';
  return accounts.find((account) => account.normalizedName !== norm(company) && account.normalizedName.split(' ')[0] === wanted);
}
