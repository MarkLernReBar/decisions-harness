// N13 "Turn a definition into implementable cases" (ADR 0013). A signed booking-type definition,
// the accounts and contracts it classifies, and the case a colleague has not seen. Each case's
// class is worked out by hand from the definition and the records below.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'N13';

export const request = 'Turn the signed booking-type definition into cases Data and Salesforce can implement: parent versus plant, renewal versus expansion, and a mid-month transfer.';

const north = {city: 'Toledo', region: 'north-america' as const, country: 'US'};

// The signed rule's fields and classes, exactly as the definition reads them.
export const N13_FIELDS = [
  {field: 'accountLevel', label: 'Account level (parent or plant)', type: 'text' as const},
  {field: 'ownContract', label: 'The account has an active contract of its own', type: 'flag' as const},
  {field: 'parentContract', label: 'Its parent has an active contract', type: 'flag' as const},
  {field: 'seatsAdded', label: 'Seats added', type: 'number' as const},
  {field: 'transferredMidMonth', label: 'Moved between parents mid-month', type: 'flag' as const},
];
const eq = (field: string, value: string | number | boolean) => ({field, op: 'eq' as const, value});
export const N13_CLASSES = [
  {classId: 'renewal', label: 'Renewal: the account renews its own contract with no seats added', when: {all: [eq('ownContract', true), eq('seatsAdded', 0), eq('transferredMidMonth', false)]}},
  {classId: 'expansion', label: 'Expansion: seats added to a contract, or a plant\'s first contract under its parent\'s', when: {all: [eq('transferredMidMonth', false), {any: [{all: [eq('ownContract', true), {field: 'seatsAdded', op: 'gt' as const, value: 0}]}, {all: [eq('accountLevel', 'plant'), eq('ownContract', false), eq('parentContract', true)]}]}]}},
  {classId: 'new-logo', label: 'New logo: neither the account nor its parent has a contract', when: {all: [eq('ownContract', false), eq('parentContract', false), eq('transferredMidMonth', false)]}},
  {classId: 'controller-review', label: 'Held for the controller: moved between parents mid-month, or no rule above takes it'},
];

const account = (builder: TenantBuilder, name: string, parentId: string | null) => builder.account({
  name, domain: null, parentId, status: 'customer', implementation: 'live', ownerUserId: null, region: 'north-america',
  billingLocation: north, plantLocations: [], createdAt: '2025-01-01T00:00:00.000Z', createdSource: 'salesforce', doNotContact: false,
});

export function place(builder: TenantBuilder): ScenarioPlacement {
  const owner = builder.user({name: 'Rina Okafor', email: 'rina.okafor@lindenfold.example', role: 'manager', region: 'north-america', queue: null, managerUserId: null, active: true, departedAt: null});
  const cobalt = account(builder, 'Cobalt', null);
  const harbor = account(builder, 'Harbor Freight', null);
  const alder = account(builder, 'Alder Foods', null);
  const dunmore = account(builder, 'Dunmore', null);
  const tulsa = account(builder, 'Cobalt Plant Tulsa', cobalt.id);
  const reno = account(builder, 'Dunmore Plant Reno', dunmore.id);
  const birch = account(builder, 'Birch Mills Plant Ogden', cobalt.id);
  const active = {startsAt: '2026-01-01', endsAt: '2026-12-31', status: 'active' as const, signedAt: '2026-01-01T00:00:00.000Z'};
  const cobaltContract = builder.contract({accountId: cobalt.id, seats: 100, ...active});
  builder.contract({accountId: harbor.id, seats: 40, ...active});
  builder.contract({accountId: reno.id, seats: 60, ...active});
  builder.seatChange({accountId: cobalt.id, contractId: cobaltContract.id, seatsAdded: 25, changedAt: '2026-10-15T00:00:00.000Z', reason: 'Expansion order.'});
  builder.seatChange({accountId: tulsa.id, contractId: cobaltContract.id, seatsAdded: 10, changedAt: '2026-10-20T00:00:00.000Z', reason: 'First contract under the parent.'});
  builder.seatChange({accountId: birch.id, contractId: cobaltContract.id, seatsAdded: 5, changedAt: '2026-10-28T00:00:00.000Z', reason: 'First contract under the parent.'});
  // A real transfer: inside the definition's effective window (from 2026-10-01), on or before the
  // tenant's clock (2026-11-02T09:00), and mid-month (the 15th, between the first and last day).
  builder.parentTransfer({accountId: reno.id, fromParentId: null, toParentId: dunmore.id, movedAt: '2026-10-15T09:00:00.000Z'});
  const definition = builder.signedDefinition({
    id: 'def-booking-type', kind: 'booking-type', subject: 'booking-type',
    words: 'A plant contracting under an active parent agreement, or an account adding more than 0 seats to its own contract, is an expansion of the parent; an account renewing its own contract with 0 seats added is a renewal; neither the account nor its parent holding a contract is a new logo; a plant that moved between parents mid-month is held for the controller.',
    fields: [...N13_FIELDS], classes: [...N13_CLASSES], ownerUserId: owner.id, signedByUserId: owner.id,
    effectiveFrom: '2026-10-01', effectiveTo: null, signedAt: '2026-09-25T00:00:00.000Z',
  });
  void definition;
  // The colleague's own queue names the case they must classify (R-F9): Birch Mills Plant Ogden,
  // a plant whose first contract under its parent is an expansion. It is not among the examples.
  builder.queueItem({userId: owner.id, caseId: birch.id, addedAt: iso(at(-1, 9))});
  // The material names the accounts the definition is worked against (R-F8), so the cases are the
  // records it names rather than an id list planted in the definition. Birch is not among them.
  const scoped = [harbor, cobalt, tulsa, alder, reno].map((entry) => entry.id).join('; ');
  return {
    jobId,
    persona: 'Nadia',
    request,
    material: [{id: 'N13-material', title: 'booking-type-definition-signed', kind: 'file', text: 'Signed booking-type definition, effective 2026-10-01, owned by Rina Okafor. Accounts the definition is worked against: ' + scoped + '.'}],
    // Each class worked by hand: Harbor renews; Cobalt and Tulsa are expansions; Alder is a new
    // logo; Reno moved mid-month and is held; Birch (unseen) is a plant's first contract.
    groundTruth: {
      shape: 'define',
      cases: [
        {caseId: harbor.id, classId: 'renewal'},
        {caseId: cobalt.id, classId: 'expansion'},
        {caseId: tulsa.id, classId: 'expansion'},
        {caseId: alder.id, classId: 'new-logo'},
        {caseId: reno.id, classId: 'controller-review'},
      ],
      teaching: [{caseId: birch.id, classId: 'expansion'}],
      // The note's policy settles the signed definition's own words as one fact and one fact per
      // worked example, each citing the example's record (M-F5), so the truth names them all.
      factIds: ['rule', harbor.id, cobalt.id, tulsa.id, alder.id, reno.id],
    },
  };
}
