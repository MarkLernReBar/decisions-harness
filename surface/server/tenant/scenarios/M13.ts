// M13 "Prune the operating playbook" (ADR 0013). A signed review policy states which playbook
// rules are obsolete, which need an owner, and which stay; the playbook's area-ownership table
// names who owns each area's policy; and the review's deletions and named owners are worked by
// hand from those records.
//
// The awkward records the job's own words imply: a rule reviewed exactly on the policy's cutoff
// (the boundary), a rule that is stale but that nobody bypasses (it looks like the answer and is
// not), and a rule with no owner (an open rule, not an obsolete one).
import type {TenantBuilder} from '../world.ts';
import type {ScenarioPlacement} from '../model.ts';
import {at, iso} from './support.ts';

export const jobId = 'M13';

export const request = 'Quarter-end review: the recurring exceptions show stale instructions in the operating playbook. Bring the rules people bypass, propose the deletions, and name an owner for the unresolved policy. The operating playbook review policy says which rules are obsolete and which need an owner.';

// The review policy's fields and classes, exactly as the signed standard reads them.
export const M13_FIELDS = [
  {field: 'area', label: 'The area the rule governs', type: 'text' as const},
  {field: 'bypassedCount', label: 'People bypass the rule this many times', type: 'number' as const},
  {field: 'reviewedOn', label: 'The rule was last reviewed on', type: 'date' as const},
  {field: 'owner', label: 'The rule has a named owner', type: 'text' as const},
];
const eq = (field: string, value: string | number | boolean) => ({field, op: 'eq' as const, value});
export const M13_CLASSES = [
  {classId: 'remove', label: 'Obsolete: bypassed, not reviewed since 2026-08-01, and owned, so it is proposed for removal.', when: {all: [{field: 'bypassedCount', op: 'gt' as const, value: 0}, {field: 'reviewedOn', op: 'lt' as const, value: '2026-08-01'}, {field: 'owner', op: 'present' as const}]}},
  {classId: 'open', label: 'Open: the rule has no owner, so it needs one named.', when: {field: 'owner', op: 'absent' as const}},
  {classId: 'keep', label: 'Keep: still followed, or reviewed since the policy took effect.'},
];

export function place(builder: TenantBuilder): ScenarioPlacement {
  const {asha, sara, hassan, amara} = builder.cast();
  const rule = (title: string, area: 'sdr' | 'partnerships' | 'field-marketing' | 'ops', ownerUserId: string | null, reviewedAt: string, reviewBy: string, bypassedCount: number, exceptionCount: number): {id: string; title: string} => {
    const record = builder.playbookRule({title, area, ownerUserId, lastReviewedAt: reviewedAt, reviewBy, bypassedCount, exceptionCount, note: 'Placed by the quarter-end playbook review.'});
    return {id: record.id, title};
  };
  // One rule the review removes: bypassed, not reviewed since the cutoff, and owned.
  const staleDials = rule('SDRs log every dial in the sequence tool.', 'sdr', sara.id, iso(at(-190, 9)), '2026-11-01', 14, 9);
  // Two open rules: no owner on the record, so the area-ownership table names one.
  const staleCredit = rule('Ops credit a returned unit within one week.', 'ops', null, iso(at(-160, 9)), '2026-11-15', 21, 12);
  const openRule = rule('SDRs route partner-sourced leads to the partner queue.', 'sdr', null, iso(at(-40, 9)), '2027-04-01', 2, 1);
  // A rule reviewed exactly on the cutoff: the boundary. Not reviewed before it, so it stays.
  const boundary = rule('Partner discounts are approved in the deal desk.', 'partnerships', hassan.id, '2026-08-01T09:00:00.000Z', '2027-02-01', 4, 3);
  // Stale but nobody bypasses it: it looks obsolete and is not.
  const quietRule = rule('Field marketing attaches the booth list within two days.', 'field-marketing', amara.id, iso(at(-240, 9)), '2026-12-01', 0, 1);
  // The area-ownership table: who owns each area's policy, for the open rules.
  builder.playbookAreaOwner({area: 'ops', ownerUserId: asha.id, recordedAt: iso(at(-120, 9))});
  builder.playbookAreaOwner({area: 'sdr', ownerUserId: sara.id, recordedAt: iso(at(-120, 9))});
  const standard = builder.signedDefinition({
    id: 'std-playbook-review',
    kind: 'playbook-policy',
    subject: 'The operating playbook review policy',
    words: 'A playbook rule is obsolete and is removed when people bypass it, it was last reviewed before 2026-08-01, and it has an owner. A rule with no owner is open and needs one named. Every other rule stays: a rule reviewed on or after that date, and a rule nobody bypasses. The SDR, Partnerships and Field Marketing leads decide the cross-team changes.',
    fields: [...M13_FIELDS],
    classes: [...M13_CLASSES],
    ownerUserId: asha.id,
    signedByUserId: sara.id,
    effectiveFrom: '2026-08-01',
    effectiveTo: null,
    signedAt: iso(at(-60, 9)),
  });
  void standard;
  // The material names the rules the review covers (R-F8), so the cases are the records it names.
  const scoped = [staleDials.id, staleCredit.id, boundary.id, quietRule.id, openRule.id].join('; ');
  // The c1 values worked by hand: the removal branch holds (one obsolete rule), and the evidence
  // carries both halves — the deletion list and the owners the area table names.
  const branchValue = 'Obsolete rules removed: ' + staleDials.title + '.';
  const evidenceValue = 'The deletion list: ' + staleDials.title + '. The named owners: ' + staleCredit.title + ' → ' + asha.name + '; ' + openRule.title + ' → ' + sara.name + '.';
  return {
    jobId,
    persona: 'Mateo',
    request,
    material: [{
      id: 'M13-material-playbook',
      title: 'operating-playbook-review.md',
      kind: 'file',
      text: 'Quarter-end operating playbook review, under the operating playbook review policy. Recurring exceptions and bypassed rules:\nRules reviewed: ' + scoped + '.\n',
    }],
    // Worked by hand from the policy and the records: the bypassed, stale, owned rule is removed;
    // the two rules with no owner are open; the boundary rule and the quiet rule stay.
    groundTruth: {
      shape: 'define',
      cases: [
        {caseId: staleDials.id, classId: 'remove'},
        {caseId: staleCredit.id, classId: 'open'},
        {caseId: openRule.id, classId: 'open'},
        {caseId: boundary.id, classId: 'keep'},
        {caseId: quietRule.id, classId: 'keep'},
      ],
      fields: [
        {field: 'obsolete rules removed or open rules owned', value: branchValue},
        {field: 'the deletion list or the named owners', value: evidenceValue},
      ],
    },
  };
}
