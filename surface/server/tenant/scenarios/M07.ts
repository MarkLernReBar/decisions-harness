// M07 "Clear questions in office hours" (ADR 0013). The rule the session worked through, and the
// questions the field raised. A session log holds only the question, who asked it and when, and
// the record and rule it is about; the run works each question out — the rule's own class is the
// answer, or the rule's decider owns it — and the next action is the operator's.
//
// The awkward records the job's own words imply: a question the rule really does not decide (a
// deal closed after the change that was already paid), which needs an owner's decision.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'M07';

export const request = 'The scheduled office hours brought live questions from the field. Work each question to an answer or a named owner, record the next action, and write the session note under the office-hours renewal credit rule.';

export const M07_SESSION = 'oh-2026-10-30';

// The rule's classes, exactly as it reads them. It leaves a real gap: a deal closed on or after
// the effective date that was already paid matches no class, so the rule does not decide it.
export const M07_CLASSES = [
  {classId: 'credit-applies', label: 'New credit: the deal closed on or after 2026-10-01 and was not yet paid.', when: {all: [{field: 'closedOn', op: 'gte' as const, value: '2026-10-01'}, {field: 'paid', op: 'eq' as const, value: false}]}},
  {classId: 'credit-kept', label: 'Old credit kept: the deal closed before 2026-10-01 and was already paid.', when: {all: [{field: 'closedOn', op: 'lt' as const, value: '2026-10-01'}, {field: 'paid', op: 'eq' as const, value: true}]}},
  {classId: 'credit-recalculated', label: 'Recalculated: the deal closed before 2026-10-01 and was not yet paid.', when: {all: [{field: 'closedOn', op: 'lt' as const, value: '2026-10-01'}, {field: 'paid', op: 'eq' as const, value: false}]}},
];

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha, amara} = builder.cast();
  const rep = builder.user({name: 'Dana Whitcombe', email: 'dana.whitcombe@lindenfold.example', role: 'ae', region: 'north-america', queue: null, managerUserId: amara.id, active: true, departedAt: null});
  // The account the live deals are on, so a deal's account field names an account, not a person.
  const account = builder.account({name: 'Westbrook Components', domain: null, parentId: null, status: 'customer', implementation: 'live', ownerUserId: rep.id, region: 'north-america', billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt: iso(at(-260, 9)), createdSource: 'salesforce', doNotContact: false});
  const rule = builder.ruling({
    id: 'ruling-office-hours-credit',
    subject: 'the office-hours renewal credit rule',
    words: 'The new renewal credit applies to a deal closed on or after 2026-10-01 that was not yet paid. A deal closed before 2026-10-01 that was already paid keeps the credit it received; one not yet paid is recalculated at the new credit. The rule does not say what happens to a deal closed on or after 2026-10-01 that was already paid.',
    fields: [
      {field: 'closedOn', label: 'The deal closed on', type: 'date'},
      {field: 'paid', label: 'The credit was already paid', type: 'flag'},
    ],
    classes: [...M07_CLASSES],
    decidedByUserId: amara.id,
    enforcedByUserId: amara.id,
    effectiveFrom: '2026-10-01',
    effectiveTo: null,
    coveredFrom: '2026-10-01',
    coveredTo: null,
    alreadyPaidRule: 'A deal closed before 2026-10-01 that was already paid keeps the credit it received; the rule does not say what happens to a deal closed on or after 2026-10-01 that was already paid.',
    decidedAt: iso(at(-12, 9)),
  });
  const deal = (name: string, closedOn: string, paid: boolean): string => {
    const record = builder.creditDeal({accountId: account.id, name, closedOn, paid, transferredOn: null, region: 'north-america', repUserId: rep.id, note: 'A deal the office-hours questions are about.'});
    return record.id;
  };
  const applies = deal('Brightwater renewal', '2026-10-15', false);
  const gap = deal('Northgate renewal', '2026-10-20', true);
  const kept = deal('Cedarline renewal', '2026-09-10', true);
  const question = (text: string, aboutRecordId: string, askedAt: string): {id: string; text: string} => {
    const record = builder.sessionQuestion({sessionId: M07_SESSION, askedByUserId: rep.id, askedAt, question: text, aboutRecordId, aboutRuleId: rule.id});
    return {id: record.id, text};
  };
  const q1 = question('Does the new renewal credit apply to this deal?', applies, iso(at(-4, 9)));
  const q2 = question('Does the new credit apply to a deal that closed after the change but was already paid?', gap, iso(at(-4, 9)));
  const q3 = question('Does this deal keep the credit it was already paid?', kept, iso(at(-4, 10)));
  // The c1 value worked by hand, each expected answer written out as a literal so a class label
  // that drifts from the rule's words makes the run disagree with the truth instead of the truth
  // following it (D4 confirm review N3). The first and third questions are answered by the class
  // the rule gives their deal; the rule does not decide the second, so its owner is the rule's
  // decider. The question texts and the owner's name are the placed records' own.
  const answers = [
    q1.text + ' → New credit: the deal closed on or after 2026-10-01 and was not yet paid.',
    q2.text + ' → Owner: ' + amara.name,
    q3.text + ' → Old credit kept: the deal closed before 2026-10-01 and was already paid.',
  ].join('; ');
  return {
    jobId,
    persona: 'Mateo',
    request,
    material: [{
      id: 'M07-material-office-hours',
      title: 'office-hours-2026-10-30.md',
      kind: 'file',
      text: 'Office hours session ' + M07_SESSION + ', worked through the office-hours renewal credit rule. Questions raised: does the new renewal credit apply to this deal; does it apply to a deal that closed after the change but was already paid; and does this deal keep the credit it was paid.\n',
    }],
    groundTruth: {
      shape: 'communicate',
      factIds: ['rule', q1.id, q2.id, q3.id],
      fields: [{field: 'the answer or its owner', value: answers}],
    },
  };
}
