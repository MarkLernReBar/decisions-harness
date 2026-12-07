// N08 "Onboard a rep to quota and credit" (ADR 0013). Finance's onboarding credit rules as a
// ruling, the rep's quota and start date as a record, the coverage rule for the region, the
// anonymized training deals (with their transfer dates), and the rep's own next deal — a case
// the worked examples do not show — which the rep classifies at the check. The session note is
// prepared; nothing is sent.
//
// The awkward records the job's own words imply: a deal that transferred mid-quarter and was not
// yet paid (shared credit), a deal the previous rep already had paid (it looks like shared credit
// and is not), and the rep's own next deal, whose facts differ from every example's.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'N08';

export const request = 'Onboard the new rep to quota and credit: work through the anonymized training deals, the transfer dates and the relevant quota, credit and coverage rules with the rep and their manager, then check the rep on their own next deal.';

// The ruling's fields and classes, exactly as Finance signed them. The start date and the coverage
// owner are read from their own records, not stated in the rule's words.
export const N08_FIELDS = [
  {field: 'closedOn', label: 'The deal closed on', type: 'date' as const},
  {field: 'paid', label: 'The credit was already paid', type: 'flag' as const},
  {field: 'closedAfterStart', label: 'The deal closed on or after the rep\'s start date', type: 'flag' as const},
  {field: 'transferredOn', label: 'The deal transferred to the rep on', type: 'date' as const},
  {field: 'coveredBy', label: 'The person who covers the region', type: 'text' as const},
];
const eq = (field: string, value: string | number | boolean) => ({field, op: 'eq' as const, value});
export const N08_CLASSES = [
  {classId: 'full-credit', label: 'Full credit: the deal closed on or after the rep\'s start date, was not yet paid, and did not transfer.', when: {all: [eq('closedAfterStart', true), eq('paid', false), {field: 'transferredOn', op: 'absent' as const}]}},
  {classId: 'shared-credit', label: 'Shared credit: the deal transferred to the rep and was not yet paid.', when: {all: [{field: 'transferredOn', op: 'present' as const}, eq('paid', false)]}},
  {classId: 'previous-rep-credit', label: 'Previous rep: the deal closed before the rep\'s start date, was already paid, and did not transfer.', when: {all: [eq('closedAfterStart', false), eq('paid', true), {field: 'transferredOn', op: 'absent' as const}]}},
];

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha, amara} = builder.cast();
  const rep = builder.user({name: 'Yusuf Adeyemi', email: 'yusuf.adeyemi@lindenfold.example', role: 'ae', region: 'north-america', queue: null, managerUserId: amara.id, active: true, departedAt: null});
  const account = builder.account({name: 'Northline Manufacturing', domain: null, parentId: null, status: 'customer', implementation: 'live', ownerUserId: rep.id, region: 'north-america', billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt: iso(at(-300, 9)), createdSource: 'salesforce', doNotContact: false});
  // The rep's quota record states the start date and the quota; the coverage rule states who
  // covers the region. Both are records the definition's fields read.
  builder.repQuota({userId: rep.id, startsOn: '2026-10-01', period: 'FY27 Q1', quota: 500_000});
  builder.coverageRule({region: 'north-america', coveredByUserId: amara.id, effectiveFrom: '2026-01-01'});
  const deal = (name: string, closedOn: string, paid: boolean, transferredOn: string | null): string => {
    const record = builder.creditDeal({accountId: account.id, name, closedOn, paid, transferredOn, region: 'north-america', repUserId: rep.id, note: 'An anonymized training deal placed for the onboarding session.'});
    return record.id;
  };
  // The worked examples, one for each class.
  const full = deal('Brightwater renewal', '2026-10-15', false, null);
  const shared = deal('Stonefield renewal', '2026-09-20', false, '2026-10-05');
  const previous = deal('Cedarline renewal', '2026-09-10', true, null);
  // The rep's own next deal: it closed after the start date, so it is a full credit. It is not
  // among the worked examples and it is not in the material.
  const next = deal('Harborview renewal', '2026-10-20', false, null);
  builder.ruling({
    id: 'ruling-n08-credit',
    subject: 'the onboarding credit rules',
    words: 'A deal that closed on or after the rep\'s start date, was not yet paid and did not transfer earns the new rep full credit. A deal that transferred to the rep and was not yet paid shares its credit with the previous rep. A deal that closed before the rep\'s start date, was already paid and did not transfer keeps its credit with the previous rep.',
    fields: [...N08_FIELDS],
    classes: [...N08_CLASSES],
    decidedByUserId: asha.id,
    enforcedByUserId: amara.id,
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
    coveredFrom: '2026-10-01',
    coveredTo: null,
    alreadyPaidRule: 'A deal already paid keeps its credit with the previous rep.',
    decidedAt: iso(at(-15, 9)),
  });
  // The rep's own queue names the case they must classify (R-F9).
  builder.queueItem({userId: rep.id, caseId: next, addedAt: iso(at(-1, 9))});
  const scoped = [full, shared, previous].join('; ');
  return {
    jobId,
    persona: 'Nadia',
    request,
    material: [{
      id: 'N08-material-deals',
      title: 'onboarding-credit-deals.md',
      kind: 'file',
      text: 'Anonymized training deals worked through the onboarding credit rules, the rep\'s quota record and the region\'s coverage rule. These are anonymized training deals, not CRM opportunities. Worked deals: ' + scoped + '. Yusuf Adeyemi\'s next deal is in his own queue.\n',
    }],
    // Worked by hand: Brightwater is a full credit, Stonefield shares (it transferred), Cedarline
    // keeps the previous rep's credit; Harborview (unseen) is a full credit.
    groundTruth: {
      shape: 'communicate',
      cases: [
        {caseId: full, classId: 'full-credit'},
        {caseId: shared, classId: 'shared-credit'},
        {caseId: previous, classId: 'previous-rep-credit'},
      ],
      teaching: [{caseId: next, classId: 'full-credit'}],
      factIds: ['rule', full, shared, previous],
    },
  };
}
