// N09 "Publish a ruling where reps work" (ADR 0013). A ruling about the November commission
// split is held as a definition with its worked examples; the later cases are opportunities not
// among the examples, each answered in the rep channel. One later case is a near-copy of an
// example and must not count as unseen. Two of the later cases were answered the same wrong way
// — a repeated confusion — so the watch stage revises the examples and the post and checks a
// case the revision has not shown. The post is prepared; nothing is published.
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso, placeUser} from './support.ts';

export const jobId = 'N09';

export const request = 'Publish the November commission split ruling where reps work, with examples, and watch the next questions.';

export const RULING_ID = 'ruling-nov-split';
export const RULING_FIELDS = [
  {field: 'closeDate', label: 'Close date', type: 'date' as const},
  {field: 'paid', label: 'Commission already paid', type: 'flag' as const},
];
const before = {field: 'closeDate', op: 'lt' as const, value: '2026-11-01'};
const after = {field: 'closeDate', op: 'gte' as const, value: '2026-11-01'};
const paid = (value: boolean) => ({field: 'paid', op: 'eq' as const, value});
// The classes in the order the ruling states them (R-F11), with the labels the reranker was
// measured on in scripts/measure-answers.ts, so the answer the model reads is the answer the
// recorded margins describe.
export const RULING_CLASSES = [
  {classId: 'new-split', label: 'New split: the deal closed on or after 2026-11-01, so the new commission split applies.', when: after},
  {classId: 'kept', label: 'Old split kept: the deal closed before November and the commission was already paid.', when: {all: [before, paid(true)]}},
  {classId: 'recalculated', label: 'Recalculated: the deal closed before November and was not yet paid, so it moves to the new split.', when: {all: [before, paid(false)]}},
];

// The correct reply, exactly the text the reranker was measured on: it answers the near-copy case
// and clears R-F11's recorded margins.
export const CRANE_REPLY = 'Crane Supply closed 2026-10-20 and has not been paid yet, so recalculate it at the new split.';
// The same wrong answer, given twice: each case closed before November and was not yet paid, so
// each is recalculated, but both were answered as keeping the old split.
const keptTwice = (name: string): string => name + ' closed before November and was already paid, so it keeps the old split.';

export function place(builder: TenantBuilder): ScenarioPlacement {
  const nadia = placeUser(builder, {name: 'Nadia Osei', role: 'manager', region: 'north-america'});
  const lena = placeUser(builder, {name: 'Lena Park', role: 'manager', region: 'north-america'});
  const opportunity = (accountId: string, name: string, closeDate: string, commissionPaid: boolean): string => {
    const record = builder.opportunity({accountId, name, stage: 'closed-won', open: false, amount: 120_000, ownerUserId: nadia.id, createdAt: iso(at(-120, 9)), closeDate: iso(at(-60, 9)), closedAt: iso(at(-60, 9)), source: 'salesforce', commissionCloseDate: closeDate, commissionPaid});
    return record.id;
  };
  const names = {fresh: 'Fresh Foods renewal', kept: 'Kept Supply renewal', recalc: 'Recalc Works renewal', crane: 'Crane Supply renewal', dove: 'Dove Logistics renewal', copy: 'Copy Fasteners renewal'};
  // Worked examples, one for each class.
  const fresh = opportunity('acc-n09-fresh', names.fresh, '2026-11-03', false);
  const kept = opportunity('acc-n09-kept', names.kept, '2026-10-20', true);
  const recalc = opportunity('acc-n09-recalc', names.recalc, '2026-10-28', false);
  // Later cases. Crane and Dove closed before November and were not yet paid, so each is
  // recalculated; the copy has the facts of the worked recalculated example.
  const crane = opportunity('acc-n09-crane', names.crane, '2026-10-20', false);
  const dove = opportunity('acc-n09-dove', names.dove, '2026-10-14', false);
  const copy = opportunity('acc-n09-copy', names.copy, '2026-10-28', false);
  builder.ruling({
    id: RULING_ID, subject: 'November commission split',
    words: 'The new commission split applies to deals closed on or after 2026-11-01. Deals closed before November that were already paid keep the old split; those not yet paid are recalculated at the new split.',
    fields: [...RULING_FIELDS], classes: [...RULING_CLASSES],
    decidedByUserId: nadia.id, enforcedByUserId: lena.id,
    effectiveFrom: '2026-11-01', effectiveTo: null, coveredFrom: '2026-11-01', coveredTo: null,
    alreadyPaidRule: 'A deal already paid keeps the old split, whatever the close date.',
    decidedAt: iso(at(-5, 9)),
  });
  const channel = 'sales-reps';
  // The questions and the answers they got, dated after the ruling and not after the tenant's
  // clock (2026-11-02T09:00). Each answer replies to its case's question by a link the records
  // hold, as R-F21a reads answers.
  const answered = (caseId: string, text: string, postedAt: string): string => {
    const question = builder.channelMessage({channel, authorUserId: nadia.id, postedAt, text: 'How does the November split treat this deal?', aboutCaseId: caseId, inReplyToId: null}).id;
    return builder.channelMessage({channel, authorUserId: lena.id, postedAt, text, aboutCaseId: caseId, inReplyToId: question}).id;
  };
  const craneAnswer = answered(crane, keptTwice(names.crane), '2026-11-01T10:00:00.000Z');
  const doveAnswer = answered(dove, keptTwice(names.dove), '2026-11-01T13:00:00.000Z');
  answered(copy, CRANE_REPLY, '2026-11-02T08:00:00.000Z');
  return {
    jobId,
    persona: 'Nadia',
    request,
    // The material names the ruling and the worked examples it is read against; the later cases
    // the channel answers are not named, so they stay outside the examples (R-F8).
    material: [{id: 'N09-ruling', title: 'commission-ruling-nov.pdf', kind: 'file', text: 'November commission split ruling, effective 2026-11-01, decided by Nadia Osei. Worked examples: ' + [fresh, kept, recalc].join('; ') + '.'}],
    // Each class worked by hand from the ruling: fresh is the new split; kept was already paid;
    // recalc, Crane, Dove and the copy are recalculated. Crane and Dove were each answered as
    // keeping the old split; the revision makes Crane the new worked example; Dove, unseen among
    // the revised examples, is the case the operator classifies again.
    groundTruth: {
      shape: 'communicate',
      factIds: ['ruling', fresh, kept, recalc, 'channel', 'revised-branch', crane],
      teaching: [{caseId: dove, classId: 'recalculated'}],
      confusion: [
        {caseId: crane, answerClassId: 'kept', messageId: craneAnswer},
        {caseId: dove, answerClassId: 'kept', messageId: doveAnswer},
      ],
      revisedExample: crane,
    },
  };
}
