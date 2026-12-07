// E03 · Apply eligibility and suppressions (Ellis, screen). A cohort is about to reach the
// SDRs. Every candidate is checked against suppressions, do-not-contact state, open
// opportunities, prior cohort membership and owner departures. The hard cases are an account
// that re-enters through a second contact after being excluded, and inputs with no field the
// check can use.
import type {TenantBuilder} from '../world.ts';
import type {Account, ScenarioPlacement, ScreenCandidateTruth} from '../model.ts';
import type {FiredCheck, PolicyRule} from './support.ts';
import {at, csvText, iso, placeAccount, placeContact, placeOpportunity, screenTruth} from './support.ts';

export const jobId = 'E03' as const;

export const request = [
  'Cohort CL-114 goes out to the SDRs this afternoon. Apply the eligibility and suppression',
  'rules to the attached candidate list and give me the workable set and the exceptions for',
  'Marketing Ops. Keep a reason for every hold and exclusion, and flag anything you cannot',
  'check. An account we already excluded must not come back in under a second contact.',
].join(' ');

const POLICY: PolicyRule[] = [
  {kind: 'suppression', disposition: 'exclude'},
  {kind: 'do-not-contact', disposition: 'exclude'},
  {kind: 'second-contact-reentry', disposition: 'exclude'},
  {kind: 'open-opportunity', disposition: 'hold'},
  {kind: 'prior-cohort-membership', disposition: 'hold'},
  {kind: 'owner-departed', disposition: "can't check"},
  {kind: 'missing-domain', disposition: "can't check"},
];

const POLICY_WORDS = [
  'On a suppression list → exclude.',
  'Do-not-contact flag → exclude.',
  'An excluded account re-entering through a second contact → exclude.',
  'Open opportunity → hold.',
  'Member of a prior cohort → hold.',
  'Departed owner → can\'t check.',
  'No domain and no account → can\'t check.',
  'No check fires → workable.',
];

type Draft = {id: string; company: string; domain: string; contact: string; email: string};

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, tobias, marcus} = builder.cast();

  const cinderfell = placeAccount(builder, {name: 'Cinderfell Fabrication', domain: 'cinderfellfab.com', status: 'prospect', ownerUserId: marcus.id});
  const marlowe = placeAccount(builder, {name: 'Marlowe Precision', domain: 'marloweprecision.com', status: 'prospect', ownerUserId: marcus.id});
  const redcliff = placeAccount(builder, {name: 'Redcliff Components', domain: 'redcliffcomponents.com', status: 'prospect', ownerUserId: marcus.id, doNotContact: true});
  const sablewick = placeAccount(builder, {name: 'Sableworth Alloys', domain: 'sableworthalloys.com', status: 'prospect', ownerUserId: marcus.id});
  const blackmoor = placeAccount(builder, {name: 'Blackmoor Works', domain: 'blackmoorworks.com', status: 'prospect', ownerUserId: marcus.id});
  const fernhollow = placeAccount(builder, {name: 'Fernhollow Machine', domain: 'fernhollowmachine.com', status: 'prospect', ownerUserId: marcus.id});
  const stanmore = placeAccount(builder, {name: 'Stanmore Robotics', domain: 'stanmorerobotics.com', status: 'prospect', ownerUserId: tobias.id});
  placeAccount(builder, {name: 'Wexcombe Alloys', domain: 'wexcombealloys.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Halewood Castings', domain: 'halewoodcastings.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Brightwater Fabrication', domain: 'brightwaterfab.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Ashcombe Tooling', domain: 'ashcombetooling.com', status: 'prospect', ownerUserId: marcus.id});
  const larkmoor = placeAccount(builder, {name: 'Larkmoor Systems', domain: 'larkmoorsystems.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Nettlecombe Precision', domain: 'nettlecombeprecision.com', status: 'prospect', ownerUserId: marcus.id});
  placeAccount(builder, {name: 'Rookhaven Machine', domain: 'rookhavenmachine.com', status: 'prospect', ownerUserId: marcus.id});

  const cinderfellContactA = placeContact(builder, {accountId: cinderfell.id, name: 'Dana Redfern', email: 'dana.redfern@cinderfellfab.com', title: 'Procurement Manager'});
  placeContact(builder, {accountId: cinderfell.id, name: 'Priya Sallow', email: 'priya.sallow@cinderfellfab.com', title: 'Plant Manager'});
  const sablewickContactA = placeContact(builder, {accountId: sablewick.id, name: 'Owen Marchetti', email: 'owen.marchetti@sableworthalloys.com', title: 'Operations Director'});
  placeContact(builder, {accountId: sablewick.id, name: 'Ingrid Solberg', email: 'ingrid.solberg@sableworthalloys.com', title: 'Maintenance Lead'});
  placeContact(builder, {accountId: marlowe.id, name: 'Dan Marlowe', email: 'dan.marlowe@marloweprecision.com', title: 'Plant Manager'});

  const sequence = builder.sequence({name: 'Inbound plant maintenance', steps: 6, ownerUserId: ellis.id});
  for (const [accountId, contactId] of [[sablewick.id, sablewickContactA.id], [cinderfell.id, cinderfellContactA.id]] as const) {
    builder.enrollment({
      sequenceId: sequence.id, accountId, contactId,
      status: 'removed', enrolledAt: iso(at(-60, 10)), removedAt: iso(at(-40, 10)),
      removedReason: 'Suppressed by Marketing Ops', source: 'outreach',
    });
  }

  const suppression = builder.suppressionList({
    name: 'Marketing Ops suppressions, Q4',
    reason: 'These accounts and people must not receive outbound for the rest of the quarter.',
    domains: ['cinderfellfab.com'],
    emails: ['dan.marlowe@marloweprecision.com'],
    accountIds: [sablewick.id],
    createdAt: iso(at(-30, 9)),
  });

  const cohort = builder.priorCohort({
    name: 'Q3 maintenance play',
    createdAt: iso(at(-90, 9)),
    memberAccountIds: [blackmoor.id],
    source: 'marketing',
  });

  placeOpportunity(builder, {accountId: fernhollow.id, name: 'Fernhollow — Pilot', stage: 'proposal', ownerUserId: marcus.id});
  placeOpportunity(builder, {accountId: larkmoor.id, name: 'Larkmoor — Expansion', stage: 'qualification', ownerUserId: marcus.id});

  const drafts: Draft[] = [
    {id: 'E03-01', company: 'Cinderfell Fabrication', domain: 'cinderfellfab.com', contact: 'Dana Redfern', email: 'dana.redfern@cinderfellfab.com'},
    {id: 'E03-02', company: 'Marlowe Precision', domain: 'marloweprecision.com', contact: 'Dan Marlowe', email: 'dan.marlowe@marloweprecision.com'},
    {id: 'E03-03', company: 'Redcliff Components', domain: 'redcliffcomponents.com', contact: 'Petra Novak', email: 'petra.novak@redcliffcomponents.com'},
    {id: 'E03-04', company: 'Sableworth Alloys', domain: 'sableworthalloys.com', contact: 'Ingrid Solberg', email: 'ingrid.solberg@sableworthalloys.com'},
    {id: 'E03-05', company: 'Blackmoor Works', domain: 'blackmoorworks.com', contact: 'Sofia Duarte', email: 'sofia.duarte@blackmoorworks.com'},
    {id: 'E03-06', company: 'Fernhollow Machine', domain: 'fernhollowmachine.com', contact: 'Callum Brennan', email: 'callum.brennan@fernhollowmachine.com'},
    {id: 'E03-07', company: 'Stanmore Robotics', domain: 'stanmorerobotics.com', contact: 'Noor Iqbal', email: 'noor.iqbal@stanmorerobotics.com'},
    {id: 'E03-08', company: 'Wexcombe Alloys', domain: 'wexcombealloys.com', contact: 'Diego Alvarez', email: 'diego.alvarez@wexcombealloys.com'},
    {id: 'E03-09', company: 'Halewood Castings', domain: 'halewoodcastings.com', contact: 'Freya Bauer', email: 'freya.bauer@halewoodcastings.com'},
    {id: 'E03-10', company: 'Pinewood Systems', domain: '', contact: 'Yuki Tanaka', email: 'yuki.tanaka@pinewoodsystems.example'},
    {id: 'E03-11', company: 'Cobbleton Metals', domain: 'cobbletonmetals.com', contact: 'Hassan Petrov', email: 'hassan.petrov@cobbletonmetals.com'},
    {id: 'E03-12', company: 'Brightwater Fabrication', domain: 'brightwaterfab.com', contact: 'Camila Silva', email: 'camila.silva@brightwaterfab.com'},
    {id: 'E03-13', company: 'Ashcombe Tooling', domain: 'ashcombetooling.com', contact: 'Owen Brennan', email: 'owen.brennan@ashcombetooling.com'},
    {id: 'E03-14', company: 'Larkmoor Systems', domain: 'larkmoorsystems.com', contact: 'Lena Schuster', email: 'lena.schuster@larkmoorsystems.com'},
    {id: 'E03-15', company: 'Nettlecombe Precision', domain: 'nettlecombeprecision.com', contact: 'Rafael Duarte', email: 'rafael.duarte@nettlecombeprecision.com'},
    {id: 'E03-16', company: 'Rookhaven Machine', domain: 'rookhavenmachine.com', contact: 'Amara Osei', email: 'amara.osei@rookhavenmachine.com'},
    {id: 'E03-17', company: 'Cinderfell Fabrication', domain: 'cinderfellfab.com', contact: 'Priya Sallow', email: 'priya.sallow@cinderfellfab.com'},
    {id: 'E03-18', company: 'Sableworth Alloys', domain: 'sableworthalloys.com', contact: 'Owen Marchetti', email: 'owen.marchetti@sableworthalloys.com'},
  ];

  const openOpportunities = new Set(builder.opportunities.filter((opp) => opp.open).map((opp) => opp.accountId));
  const cohortMembers = new Set(cohort.memberAccountIds);

  const evaluate = (draft: Draft): ScreenCandidateTruth => {
    const domain = draft.domain.trim().toLowerCase();
    const email = draft.email.trim().toLowerCase();
    const account: Account | undefined = domain ? builder.accounts.find((candidate) => candidate.domain?.toLowerCase() === domain) : undefined;
    const fired: FiredCheck[] = [];

    const accountIds = new Set(suppression.accountIds);
    const onList = (candidate: Account | undefined): boolean =>
      Boolean(candidate && (suppression.domains.includes(candidate.domain ?? '') || accountIds.has(candidate.id)));
    const emailOnList = suppression.emails.includes(email);

    if (emailOnList) {
      fired.push({kind: 'suppression', recordId: suppression.id, because: draft.email + ' is on the suppression list "' + suppression.name + '".'});
    }
    if (onList(account) && account) {
      fired.push({kind: 'suppression', recordId: suppression.id, because: draft.company + ' is on the suppression list "' + suppression.name + '".'});
      // The contact removed earlier is on record; a different contact is the re-entry.
      const removedContacts = builder.enrollments
        .filter((enrollment) => enrollment.accountId === account.id && enrollment.status === 'removed')
        .map((enrollment) => enrollment.contactId);
      const suppressedEmails = builder.contacts
        .filter((candidate) => removedContacts.includes(candidate.id))
        .map((candidate) => candidate.email.toLowerCase());
      if (suppressedEmails.length && !suppressedEmails.includes(email)) {
        const secondContact = builder.contacts.find((candidate) => candidate.accountId === account.id && candidate.email.toLowerCase() === email);
        fired.push({kind: 'second-contact-reentry', recordId: secondContact?.id ?? account.id, because: draft.contact + ' is a second contact at ' + draft.company + ', which was already excluded.'});
      }
    }
    if (account?.doNotContact) {
      fired.push({kind: 'do-not-contact', recordId: account.id, because: draft.company + ' carries a do-not-contact flag.'});
    }
    if (account && openOpportunities.has(account.id)) {
      const opp = builder.opportunities.find((candidate) => candidate.accountId === account.id && candidate.open);
      if (opp) fired.push({kind: 'open-opportunity', recordId: opp.id, because: 'An opportunity for ' + account.name + ' is still open.'});
    }
    if (account && cohortMembers.has(account.id)) {
      fired.push({kind: 'prior-cohort-membership', recordId: cohort.id, because: account.name + ' was in the prior cohort "' + cohort.name + '".'});
    }
    const owner = account?.ownerUserId ? builder.users.find((user) => user.id === account.ownerUserId) : undefined;
    if (owner && !owner.active) {
      fired.push({kind: 'owner-departed', recordId: owner.id, because: 'The owner ' + owner.name + ' has departed, so no one can work the row.'});
    }
    if (!account && (!domain || !builder.accounts.some((candidate) => candidate.domain?.toLowerCase() === domain))) {
      // Only a missing domain leaves the candidate truly unresolvable; a domain with no account still passes.
      if (!domain) fired.push({kind: 'missing-domain', recordId: null, because: 'The row has no domain, so no account rule can run.'});
    }

    return screenTruth({candidateId: draft.id, subject: draft.company, policy: POLICY, fallback: 'workable', fallbackReason: 'No suppression, do-not-contact, opportunity, cohort or owner problem was found.', fired});
  };

  const candidates = drafts.map(evaluate);
  const material = [
    {
      id: 'E03-material-list',
      title: 'Cohort CL-114 candidate list (18 rows)',
      kind: 'file' as const,
      text: csvText(['company', 'domain', 'contact', 'email'], drafts.map((draft) => [draft.company, draft.domain, draft.contact, draft.email])),
    },
    {
      id: 'E03-material-note',
      title: 'Note from Marketing Ops',
      kind: 'paste' as const,
      text: 'Reminder: the Q4 suppression list is authoritative. If an account is on it, no contact at that account goes out.',
    },
  ];

  return {jobId, persona: 'Ellis', request, material, groundTruth: {shape: 'screen', policy: POLICY_WORDS, candidates}};
}
