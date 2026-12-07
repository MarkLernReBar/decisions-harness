// N03 "Record a decision and its effective date" (ADR 0013). A ruling that corrects a disputed
// onboarding credit, with its effective date, the records it covers, how already-credited cases
// are treated, and the accounts on either side of the boundary. Each case's class is worked out
// by hand from the ruling and the records below.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';

export const jobId = 'N03';

export const request = 'A review has ended in a ruling on the disputed onboarding credit. Record the decision and its effective date: who decided, what changes, which dates and records are covered, and how already-credited cases are treated, so managers can repeat it.';

// The ruling's fields and classes, exactly as the ruling record reads them. A customer account
// created before 2026-07-01 keeps the credit it already received; one created on or after that
// date takes the corrected credit; a prospect follows the corrected credit when it becomes a
// customer.
export const N03_FIELDS = [
  {field: 'status', label: 'Account status', type: 'text' as const},
  {field: 'createdOn', label: 'The account was created on', type: 'date' as const},
];
const eq = (field: string, value: string | number | boolean) => ({field, op: 'eq' as const, value});
const before = (field: string, value: string) => ({field, op: 'lt' as const, value});
const onOrAfter = (field: string, value: string) => ({field, op: 'gte' as const, value});
export const N03_CLASSES = [
  {classId: 'kept-old-credit', label: 'Kept the old credit: a customer created before the effective date, already credited', when: {all: [eq('status', 'customer'), before('createdOn', '2026-07-01')]}},
  {classId: 'corrected-credit', label: 'Corrected credit: a customer created on or after the effective date', when: {all: [eq('status', 'customer'), onOrAfter('createdOn', '2026-07-01')]}},
  {classId: 'prospect-follows-new-rule', label: 'A prospect: follows the corrected credit when it becomes a customer'},
];

const account = (builder: TenantBuilder, name: string, createdAt: string, status: 'customer' | 'prospect') => builder.account({
  name, domain: null, parentId: null, status, implementation: 'live', ownerUserId: null, region: 'north-america',
  billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt, createdSource: 'salesforce', doNotContact: false,
});

export function place(builder: TenantBuilder): ScenarioPlacement {
  const owner = builder.user({name: 'Ines Duarte', email: 'ines.duarte@lindenfold.example', role: 'manager', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null});
  const creditedJune = account(builder, 'Delta Stamping (credited June)', '2026-06-15T00:00:00.000Z', 'customer');
  const boundary = account(builder, 'Delta Stamping (effective date)', '2026-07-01T00:00:00.000Z', 'customer');
  const createdAugust = account(builder, 'Delta Stamping (August)', '2026-08-10T00:00:00.000Z', 'customer');
  const prospect = account(builder, 'Delta Stamping (prospect)', '2026-08-15T00:00:00.000Z', 'prospect');
  const ruling = builder.ruling({
    id: 'ruling-onboarding-credit',
    subject: 'Disputed onboarding credit',
    words: 'The disputed onboarding credit is corrected for a customer account created on or after 2026-07-01. An account created before that date that was already credited keeps the credit it received. An account still a prospect follows the corrected credit when it becomes a customer.',
    fields: [...N03_FIELDS],
    classes: [...N03_CLASSES],
    decidedByUserId: owner.id,
    enforcedByUserId: owner.id,
    effectiveFrom: '2026-07-01',
    effectiveTo: null,
    coveredFrom: '2026-07-01',
    coveredTo: null,
    alreadyPaidRule: 'An account created before 2026-07-01 that was already credited keeps the credit it received; no adjustment is raised.',
    decidedAt: '2026-06-28T00:00:00.000Z',
  });
  // The material names the accounts the ruling is read against: the cases are the records it
  // names, not an id list planted in the ruling record.
  const scoped = [creditedJune, boundary, createdAugust, prospect].map((entry) => entry.id).join('; ');
  return {
    jobId,
    persona: 'Nadia',
    request,
    material: [{id: 'N03-material-ruling', title: 'Ruling on the disputed onboarding credit', kind: 'file', text: 'Ruling effective 2026-07-01, decided and enforced by Ines Duarte. Accounts the ruling is read against: ' + scoped + '.'}],
    // Worked by hand: the June account was credited before the effective date and keeps the old
    // credit; the account created exactly on the effective date takes the corrected credit; the
    // August account takes it too; the prospect follows it when it becomes a customer.
    groundTruth: {
      shape: 'define',
      cases: [
        {caseId: creditedJune.id, classId: 'kept-old-credit'},
        {caseId: boundary.id, classId: 'corrected-credit'},
        {caseId: createdAugust.id, classId: 'corrected-credit'},
        {caseId: prospect.id, classId: 'prospect-follows-new-rule'},
      ],
      // R-F1 (review F1): the ruling's terms as the table the define stage writes, one row per
      // term, each value the placed ruling's or user's own field and each receipt the record and
      // the field it was read from. Worked by hand from the placement, never by an engine call.
      rows: [
        {regionId: 'N03.s1-table', key: 'term-decidedByUserId', cells: ['Who decided', owner.name], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'decidedByUserId'}, {sourceId: 'users', recordId: owner.id}]},
        {regionId: 'N03.s1-table', key: 'term-decidedAt', cells: ['When it was decided', ruling.decidedAt], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'decidedAt'}]},
        {regionId: 'N03.s1-table', key: 'term-words', cells: ['What changes', ruling.words], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'words'}]},
        {regionId: 'N03.s1-table', key: 'term-effectiveFrom', cells: ['Effective from', ruling.effectiveFrom], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'effectiveFrom'}]},
        {regionId: 'N03.s1-table', key: 'term-effectiveTo', cells: ['Effective to', 'None'], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'effectiveTo'}]},
        {regionId: 'N03.s1-table', key: 'term-coveredFrom', cells: ['Covered from', ruling.coveredFrom], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'coveredFrom'}]},
        {regionId: 'N03.s1-table', key: 'term-coveredTo', cells: ['Covered to', 'None'], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'coveredTo'}]},
        {regionId: 'N03.s1-table', key: 'term-alreadyPaidRule', cells: ['How already-paid cases are treated', ruling.alreadyPaidRule], receipts: [{sourceId: 'rulings', recordId: ruling.id, field: 'alreadyPaidRule'}]},
      ],
    },
  };
}
