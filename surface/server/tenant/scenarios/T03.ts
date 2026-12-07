// T03 "Give a CRM field a business definition" (ADR 0013). The proposed meaning of the account
// domain field, the field's own metadata (its owner, who writes it and the reports that read it),
// and the accounts on either side of the boundary, including one with an empty domain. Each
// case's class is worked out by hand from the meaning and the records below.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';

export const jobId = 'T03';

export const request = 'Two teams read the Account domain field differently. Give the Account domain field a business definition: trace how it is populated, who writes it, which reports read it, and show a record on either side of the proposed definition.';

// The proposed meaning's fields and classes, exactly as the signed definition reads them. The
// boundary is the effective date: an account created on or after 2026-07-01 that is a customer
// with a recorded domain counts; everything else is excluded.
export const T03_FIELDS = [
  {field: 'status', label: 'Account status', type: 'text' as const},
  {field: 'createdOn', label: 'The account was created on', type: 'date' as const},
  {field: 'domain', label: 'The account domain', type: 'text' as const},
];
const eq = (field: string, value: string | number | boolean) => ({field, op: 'eq' as const, value});
const gte = (field: string, value: string | number) => ({field, op: 'gte' as const, value});
export const T03_CLASSES = [
  {classId: 'counts', label: 'Counts: created on or after the effective date, a customer, with a domain', when: {all: [gte('createdOn', '2026-07-01'), eq('status', 'customer'), {field: 'domain', op: 'present' as const}]}},
  {classId: 'excluded', label: 'Excluded: created before the effective date, not a customer, or with no domain'},
];

const account = (builder: TenantBuilder, name: string, createdAt: string, status: 'customer' | 'prospect', domain: string | null) => builder.account({
  name, domain, parentId: null, status, implementation: 'live', ownerUserId: null, region: 'north-america',
  billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt, createdSource: 'salesforce', doNotContact: false,
});

export function place(builder: TenantBuilder): ScenarioPlacement {
  const owner = builder.user({name: 'Halima Okoro', email: 'halima.okoro@lindenfold.example', role: 'manager', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null});
  const boundary = account(builder, 'Boundary Casting', '2026-07-01T00:00:00.000Z', 'customer', 'boundarycasting.example');
  const empty = account(builder, 'Hollow Works', '2026-08-01T00:00:00.000Z', 'customer', null);
  const before = account(builder, 'Old Foundry', '2026-06-01T00:00:00.000Z', 'customer', 'oldfoundry.example');
  const after = account(builder, 'New Alloy', '2026-09-01T00:00:00.000Z', 'customer', 'newalloy.example');
  const prospect = account(builder, 'Prospect Plating', '2026-08-15T00:00:00.000Z', 'prospect', 'prospectplating.example');
  const definition = builder.signedDefinition({
    id: 'def-account-domain',
    kind: 'field-meaning',
    subject: 'Account domain field',
    words: 'The account domain field counts for a customer account created on or after 2026-07-01 whose domain is recorded. It is excluded for an account created before that date, for a prospect, and for a customer whose domain is empty.',
    fields: [...T03_FIELDS],
    classes: [...T03_CLASSES],
    ownerUserId: owner.id,
    signedByUserId: owner.id,
    effectiveFrom: '2026-07-01',
    effectiveTo: null,
    signedAt: '2026-06-25T00:00:00.000Z',
  });
  builder.fieldDefinition({
    id: 'fdef-account-domain',
    object: 'account',
    field: 'domain',
    subject: 'The account domain field',
    words: 'Agreed meaning: see the signed field definition def-account-domain.',
    ownerUserId: owner.id,
    signedByUserId: owner.id,
    effectiveFrom: '2026-07-01',
    signedAt: '2026-06-25T00:00:00.000Z',
  });
  builder.fieldWriter({object: 'account', field: 'domain', kind: 'rule', name: 'Domain-from-website flow', ownerUserId: owner.id, writtenAt: '2026-05-01T00:00:00.000Z'});
  builder.fieldWriter({object: 'account', field: 'domain', kind: 'integration', name: 'Clearbit enrichment', ownerUserId: null, writtenAt: '2026-05-02T00:00:00.000Z'});
  const coverage = builder.fieldConsumer({object: 'account', field: 'domain', kind: 'report', name: 'Territory coverage by domain', ownerLabel: 'CS'});
  const dim = builder.fieldConsumer({object: 'account', field: 'domain', kind: 'dbt', name: 'dim_account_domain', ownerLabel: 'Data Engineering'});
  void definition;
  // The material names the accounts the meaning is read against (R-F8): the cases are the records
  // it names, not an id list planted in the definition record.
  const scoped = [boundary, after, before, empty, prospect].map((entry) => entry.id).join('; ');
  return {
    jobId,
    persona: 'Tess',
    request,
    material: [{id: 'T03-material-meaning', title: 'Account domain field proposed meaning', kind: 'file', text: 'Proposed meaning of the Account domain field, effective 2026-07-01, owned by Halima Okoro. Accounts the meaning is read against: ' + scoped + '.'}],
    // Worked by hand: Boundary Casting is created exactly on the effective date and counts; New
    // Alloy counts; Old Foundry (before the date), Hollow Works (no domain) and Prospect Plating
    // (a prospect) are excluded.
    groundTruth: {
      shape: 'define',
      cases: [
        {caseId: boundary.id, classId: 'counts'},
        {caseId: after.id, classId: 'counts'},
        {caseId: before.id, classId: 'excluded'},
        {caseId: empty.id, classId: 'excluded'},
        {caseId: prospect.id, classId: 'excluded'},
      ],
      // R-F4 (review F4): the consumers a change propagates to, as the table the define stage
      // writes, one row per consumer record, each cell and receipt the record's own. Worked by
      // hand from the placement, never by an engine call.
      rows: [
        {regionId: 'T03.s1-consumers', key: coverage.id, cells: ['Territory coverage by domain', 'report', 'CS'], receipts: [{sourceId: 'field-consumers', recordId: coverage.id}]},
        {regionId: 'T03.s1-consumers', key: dim.id, cells: ['dim_account_domain', 'dbt', 'Data Engineering'], receipts: [{sourceId: 'field-consumers', recordId: dim.id}]},
      ],
    },
  };
}
