// T11 "Teach someone to answer the next question" (ADR 0013). A glossary entry defines what a
// covered plant is, a real record demonstrates the lookup, and the colleague interprets a
// different record — one the demonstrated examples do not show — at the check. The teaching note
// is prepared; nothing is sent.
//
// The awkward records the job's own words imply: a plant account that is not a customer (it looks
// covered and is not), a parent account that is a customer (it looks covered and is not), and the
// colleague's own record, whose facts differ from every example's.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'T11';

export const request = 'A new hire keeps asking which plants count as covered. Use the glossary entry and a real record to demonstrate the lookup, then let the colleague interpret a different record.';

export const T11_FIELDS = [
  {field: 'hasParent', label: 'The account sits under a parent', type: 'text' as const},
  {field: 'status', label: 'Account status', type: 'text' as const},
  {field: 'implementation', label: 'Implementation state', type: 'text' as const},
];
const eq = (field: string, value: string) => ({field, op: 'eq' as const, value});
export const T11_CLASSES = [
  {classId: 'covered', label: 'Covered plant: the account sits under a parent and is a customer.', when: {all: [{field: 'hasParent', op: 'present' as const}, eq('status', 'customer')]}},
  {classId: 'not-covered', label: 'Not covered: a parent account, or a plant that is not a customer.'},
];

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {ellis, sara} = builder.cast();
  // One person is one record: T17 already places Maya Iyer, so the colleague is that record
  // rather than a second one with the same name.
  const colleague = builder.users.find((user) => user.name === 'Maya Iyer') ?? builder.user({name: 'Maya Iyer', email: 'maya.iyer@lindenfold.example', role: 'cs', region: 'north-america', queue: 'cs', managerUserId: sara.id, active: true, departedAt: null});
  const parent = builder.account({name: 'Tallgrass Holdings', domain: null, parentId: null, status: 'customer', implementation: 'live', ownerUserId: null, region: 'north-america', billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt: iso(at(-400, 9)), createdSource: 'salesforce', doNotContact: false});
  const account = (name: string, parentId: string | null, status: 'customer' | 'prospect', implementation: 'live' | 'in-progress' | 'not-started'): string => {
    const record = builder.account({name, domain: null, parentId, status, implementation, ownerUserId: null, region: 'north-america', billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt: iso(at(-200, 9)), createdSource: 'salesforce', doNotContact: false});
    return record.id;
  };
  // The demonstrated example, one covered plant.
  const example = account('Tallgrass Plant Lima', parent.id, 'customer', 'live');
  // A plant that is not a customer: it looks covered and is not.
  const prospect = account('Tallgrass Plant Gary', parent.id, 'prospect', 'live');
  // A parent account: no parent of its own, so it is not a covered plant.
  const parentAccount = account('Lone Pine Works', null, 'customer', 'live');
  // The colleague's own record: a covered plant whose facts differ from the example's, so it is
  // unseen among the demonstrated examples.
  const next = account('Tallgrass Plant Erie', parent.id, 'customer', 'in-progress');
  builder.signedDefinition({
    id: 'std-covered-plant',
    kind: 'glossary-term',
    subject: 'the covered-plant glossary entry',
    words: 'A covered plant is a plant account that sits under a parent and is a customer. A parent account, and a plant that is a prospect, are not covered.',
    fields: [...T11_FIELDS],
    classes: [...T11_CLASSES],
    ownerUserId: ellis.id,
    signedByUserId: sara.id,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    signedAt: iso(at(-90, 9)),
  });
  builder.queueItem({userId: colleague.id, caseId: next, addedAt: iso(at(-1, 9))});
  const scoped = [example, prospect, parentAccount].join('; ');
  return {
    jobId,
    persona: 'Tess',
    request,
    material: [{
      id: 'T11-material-glossary',
      title: 'covered-plant-glossary.md',
      kind: 'file',
      text: 'Glossary: the covered-plant glossary entry. Demonstrated records: ' + scoped + '. Maya Iyer\'s own record is in her queue.\n',
    }],
    // Worked by hand: the Lima plant is covered, the Gary plant and Lone Pine Works are not, and
    // the Erie plant (unseen) is covered.
    groundTruth: {
      shape: 'communicate',
      cases: [
        {caseId: example, classId: 'covered'},
        {caseId: prospect, classId: 'not-covered'},
        {caseId: parentAccount, classId: 'not-covered'},
      ],
      teaching: [{caseId: next, classId: 'covered'}],
      factIds: ['rule', example, prospect, parentAccount],
    },
  };
}
