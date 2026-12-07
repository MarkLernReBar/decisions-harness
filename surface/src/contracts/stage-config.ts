// The typed configuration of a library stage (docs/operator-surface-runtime.md, "Stage
// configuration"). An engine is driven only by its stage's configuration and the tenant: a
// screen stage carries a ScreenPolicy, an investigate stage an InvestigateTrace, and a stage
// that only names the result carries neither.
//
// The configuration is authored from the design partner's "Work and evidence", not from a
// scenario's ground truth. The vocabulary here (the checks a screen can fire, the dispositions
// it can give, the activity systems and types a trace can match) is the tenant's own, so a
// config and a ground truth are written in the same words; a test asserts the two lists agree.
import {z} from 'zod';
import {FIELD_TYPES} from './predicate.ts';
import {CarryTake, ConditionSchema, Id, LABEL_MAX, Scalar, Shape, type Receipt} from './stream.ts';

const line = (max = 300) => z.string().min(1).max(max);
type ScalarValue = z.infer<typeof Scalar>;

// ---------------------------------------------------------------- shared vocabularies

// server/tenant/model.ts owns these lists; the copy here keeps the client-side contract free
// of a server import. test/stage-config.test.ts asserts the two agree.
export const SCREEN_CHECK_KINDS = [
  'exact-domain-match', 'uncertain-name-match', 'uncertain-location-match', 'shared-name',
  'subsidiary-of-customer', 'no-account-found', 'missing-domain', 'missing-location', 'ambiguous-name',
  'customer', 'open-implementation', 'open-opportunity', 'recent-touch', 'do-not-contact', 'suppression',
  'owner-departed', 'owner-unowned', 'owner-wrong-region', 'owner-duplicate', 'named-book-conflict',
  'prior-cohort-membership', 'second-contact-reentry', 'no-conflict', 'checked-nonmatch',
  'resolved-by-name',
  // Lead candidates: the checks a stale-work screen fires on the lead itself.
  'untouched', 'missing-writeback', 'wrong-queue', 'misrouted',
  // Wave 2 receiving screens (ADR 0015): a row read against a carried rule or parent, and a rep
  // read against the rollup (N01).
  'matched-by-carried-rule', 'sibling-of-carried-parent', 'similar-name-to-carried-parent',
  'unlinked-plant', 'absent-from-rollup',
  // Wave 2, W4 (N07 "Find structural errors in the commercial model"): the five structural
  // errors the partner's words name, and the row whose record the tenant no longer holds. A
  // reconciliation row is a correction request when its record confirms the error it is filed
  // under, an error it is not when the record does not, and can't check when the record is gone.
  'unmapped-rep', 'orphan-plant', 'duplicate-expansion', 'ownerless-territory', 'vacant-seat-carrying-quota',
  'no-record-found',
] as const;
export const ScreenCheckKind = z.enum(SCREEN_CHECK_KINDS);
export type ScreenCheckKind = z.infer<typeof ScreenCheckKind>;

// The last three are exceptions named by their cause, so each can go to its own owner: M04
// gives a rep the missed work and Systems the missing activity.
export const DISPOSITIONS = [
  'send', 'workable', 'hold', 'withhold', 'exclude', 'reassign', 'escalate', "can't check",
  'customer', 'not-a-customer', 'missed-work', 'missing-activity', 'wrong-queue',
  // Wave 2, W1: A03's run records, and M09's territory request and published-list comparison.
  'missing-write', 'duplicate-task', 'correct', 'approved', 'contested',
  'matches', 'discrepancy-explained', 'discrepancy-unexplained',
  // A02's field, view and report requests.
  'small-change', 'source-repair', 'workable-alternative', 'duplicate-retire', 'inactive',
] as const;
export const Disposition = z.enum(DISPOSITIONS);
export type Disposition = z.infer<typeof Disposition>;

export const SYSTEMS = ['salesforce', 'outreach', 'marketing', 'webinar', 'sequencer'] as const;
export const System = z.enum(SYSTEMS);
export type System = z.infer<typeof System>;

export const ACTIVITY_TYPES = [
  'call', 'email', 'meeting', 'task', 'note', 'stage-change',
  'webinar-registration', 'webinar-attendance', 'form-fill', 'page-view', 'sequence-step', 'reply', 'bounce',
] as const;
export const ActivityType = z.enum(ACTIVITY_TYPES);
export type ActivityType = z.infer<typeof ActivityType>;

// The tone a disposition carries in the tally: clear (the record goes ahead), hold (it is
// withheld, held, excluded, reassigned or escalated) or unknown (it could not be checked).
export const TONES = ['clear', 'hold', 'unknown'] as const;
export const Tone = z.enum(TONES);
export type Tone = z.infer<typeof Tone>;

// The tone of each disposition, so a ledger's outcomes and the tally equation agree.
export const DISPOSITION_TONE: Readonly<Record<Disposition, Tone>> = {
  send: 'clear', workable: 'clear', 'not-a-customer': 'clear', customer: 'clear',
  hold: 'hold', withhold: 'hold', exclude: 'hold', reassign: 'hold', escalate: 'hold',
  'missed-work': 'hold', 'missing-activity': 'hold', 'wrong-queue': 'hold',
  "can't check": 'unknown',
  // Wave 2, W1: the run's defects and the territory request and comparison.
  'missing-write': 'hold', 'duplicate-task': 'hold', correct: 'clear',
  approved: 'clear', contested: 'hold',
  matches: 'clear', 'discrepancy-explained': 'clear', 'discrepancy-unexplained': 'hold',
  // A02: a small change or a source repair goes ahead; an alternative is the control; a duplicate
  // is retired.
  'small-change': 'clear', 'source-repair': 'clear', 'workable-alternative': 'clear', 'duplicate-retire': 'hold', inactive: 'hold',
};

// ------------------------------------------------------------------------ candidate source

// The columns a candidate list carries, matched case-insensitively on the header. The record
// column names the record a row is about in the tenant, so the row cites it and a later stage can
// work on exactly that record (ADR 0015, "one rule for the records").
const CandidateColumns = z.strictObject({
  name: line(120),
  domain: line(120).optional(),
  city: line(120).optional(),
  contact: line(120).optional(),
  email: line(120).optional(),
  owner: line(120).optional(),
  flag: line(120).optional(),
  record: line(120).optional(),
});

// The candidate list is the first attached material that parses as a delimited table and carries
// these columns, or — for a screen that receives a carried parent (ADR 0015) — the material's rows
// unioned with the records the tenant links to that carried item.
export const CandidateSource = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('material-table'),
    // What one candidate row is: an account (matched against the account records), a lead
    // (matched against the lead records, for a stale-work screen), or a user (a rep the rollup is
    // checked against, N01).
    record: z.enum(['account', 'lead', 'user']),
    columns: CandidateColumns,
    // A lead row that carries where the handoff sent it and where the plant actually is, so a
    // misroute (routed on billing where the plant is elsewhere) can be seen.
    locations: z.strictObject({plant: line(120), billing: line(120)}).optional(),
  }).superRefine((source, ctx) => {
    if (source.record === 'account' && source.locations !== undefined) {
      ctx.addIssue({code: 'custom', path: ['locations'], message: 'Only a lead candidate list names location columns.'});
    }
  }),
  // ADR 0015's own example: E15's screen lists the accounts under the carried parent. The
  // candidates are the union of the records the tenant links to the carried item (the accounts
  // whose parent link is that record) and the rows the material names, deduplicated by record.
  // The carried item is the policy's own `carried.parameter`; the variant names no part, so a
  // config can never key the population by a second key the engine does not read (ADR 0015).
  z.strictObject({
    kind: z.literal('children-and-material'),
    record: z.literal('account'),
    columns: CandidateColumns,
  }),
]);
export type CandidateSource = z.infer<typeof CandidateSource>;

// ------------------------------------------------------------------------- identity keys

// An exact key: a code join on the row's value settles identity when it matches exactly one
// record. `settles: 'decided'` means only the decision model may settle it, above its bars.
const exactKeyBase = {
  settles: z.enum(['exact', 'decided']),
  // The check recorded when the key matches exactly one record.
  check: ScreenCheckKind,
  // What a key that matches several records means: 'finding' leaves the record identified and
  // lets the policy's own checks handle the duplicate (M01's shared domain); 'unresolved'
  // leaves identity unsettled.
  onMultiple: z.enum(['finding', 'unresolved']),
  // The check recorded when a key matches several records and onMultiple is 'unresolved'.
  multiple: ScreenCheckKind.optional(),
  // The check recorded when the key's value is absent from the row.
  absent: ScreenCheckKind.optional(),
};

// A name key adds the decided comparison: no exact match, but one account shares the name's
// leading word. The decision model compares the two records; above its upper bar the key
// settles, below its lower bar it is a checked non-match, and between them the row is
// unresolved with both records named.
export const IdentityKey = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('domain'), ...exactKeyBase}),
  z.strictObject({kind: z.literal('record-id'), ...exactKeyBase}),
  z.strictObject({kind: z.literal('email'), ...exactKeyBase}),
  z.strictObject({
    kind: z.literal('name'),
    ...exactKeyBase,
    // 'name' matches the record's normalized name; 'contains' finds the one record whose
    // name contains the value (an attendee named on a lead).
    by: z.enum(['name', 'contains']),
    near: z.strictObject({
      // The check recorded when the decision could not settle the comparison.
      check: ScreenCheckKind,
      // A corroborating field the decision weighs: the row's city against the account's.
      corroborate: z.strictObject({field: z.literal('location'), check: ScreenCheckKind}).optional(),
    }),
  }),
]);
export type IdentityKey = z.infer<typeof IdentityKey>;

export const IdentityPolicy = z.strictObject({
  // In order. The first key that settles identity wins; a key that matches nothing passes to
  // the next. When every key has passed, `absent` or `noMatch` decides the row.
  keys: z.array(IdentityKey).min(1).max(4),
  // The check recorded when no key had a value to try (a row with no domain and no name match).
  absent: ScreenCheckKind,
  // The check recorded when the keys had values but matched no account.
  noMatch: ScreenCheckKind,
});
export type IdentityPolicy = z.infer<typeof IdentityPolicy>;

// --------------------------------------------------------------------------- screen checks

// One check in the policy, in the order the dispositions are decided. `kind` is the
// record-derived fact; `disposition` is what the policy gives when it fires.
export const ScreenCheck = z.strictObject({
  kind: ScreenCheckKind,
  disposition: Disposition,
  // recent-touch: the window, in days, measured from the tenant's own clock.
  withinDays: z.number().int().positive().max(3650).optional(),
  // suppression: which of the row's values are matched against the suppression lists.
  match: z.array(z.enum(['domain', 'email', 'account'])).min(1).max(3).optional(),
  // owner-duplicate: which of two owner records with the same name is the stale copy. The
  // partner's row gives no basis for choosing; the rule is declared so a review can see it.
  staleCopy: z.enum(['owns-fewer-accounts']).optional(),
}).superRefine((check, ctx) => {
  if (check.kind === 'owner-duplicate' && check.staleCopy === undefined) {
    ctx.addIssue({code: 'custom', path: ['staleCopy'], message: 'An owner-duplicate check names which copy is stale.'});
  }
  if (check.kind !== 'owner-duplicate' && check.staleCopy !== undefined) {
    ctx.addIssue({code: 'custom', path: ['staleCopy'], message: 'Only an owner-duplicate check names a stale copy.'});
  }
  if (check.kind === 'recent-touch' && check.withinDays === undefined) {
    ctx.addIssue({code: 'custom', path: ['withinDays'], message: 'A recent-touch check names its window in days.'});
  }
  if (check.kind !== 'recent-touch' && check.withinDays !== undefined) {
    ctx.addIssue({code: 'custom', path: ['withinDays'], message: 'Only a recent-touch check takes a window.'});
  }
  if (check.kind === 'suppression' && check.match === undefined) {
    ctx.addIssue({code: 'custom', path: ['match'], message: 'A suppression check names what it matches.'});
  }
  if (check.kind !== 'suppression' && check.match !== undefined) {
    ctx.addIssue({code: 'custom', path: ['match'], message: 'Only a suppression check names a match.'});
  }
});
export type ScreenCheck = z.infer<typeof ScreenCheck>;

// A field a criterion needs, filled by code from a record or asked of the operator. The
// criterion names the fields and the subject; this says where each value comes from.
export const FieldFill = z.discriminatedUnion('from', [
  // The owner of the routing rule named by the first divergence: T01's recurring cause.
  z.strictObject({from: z.literal('rule-owner'), field: line(120)}),
  // A fact the trace itself establishes, phrased by code from the divergence or from the step
  // the rule names.
  z.strictObject({
    from: z.literal('trace-finding'),
    field: line(120),
    finding: z.enum([
      'next-action-affected', 'handoff-field-trusted',
      // P4-D D3: the facts an operator's own trace establishes. The screen the rep used and the
      // proposed process's assumption the observation overturned (T15); the invalid comparison
      // the spike created and its removal from the readout (E11); what was recorded as accepted
      // and what work actually followed (M05).
      'divergence-screen', 'divergence-assumption',
      'invalid-comparison', 'comparison-removal',
      'recorded-compliance', 'leads-actually-worked',
    ]),
    // The step a fact is read from, e.g. the acceptance the recorded compliance belongs to.
    step: line(120).optional(),
    // The material a fact is read from, by the role word the operator's own material carries in
    // its title or id (e.g. the 'readout' item). Absent when the finding reads the tenant only.
    material: line(120).optional(),
    // leads-actually-worked (M05): the step whose events count as work, and, when the material's
    // report counts the leads worked, the labels of its two counts ("Leads accepted: 63"). Only
    // events of the work step are work; a note, a page view or a review never is.
    work: z.strictObject({
      step: line(120),
      report: z.strictObject({total: line(120), worked: line(120)}).optional(),
    }).optional(),
  }),
  // A fact the screen's own ledger establishes, phrased by code from its rows (D3).
  z.strictObject({
    from: z.literal('screen-finding'),
    field: line(120),
    finding: z.enum(['affected-rows', 'unverified-links']),
  }),
  // A person and a next action for each exception the stage's `exceptions` rule names, read from
  // that row's own records (T07, review M4). One value pair per row, so the field names the row.
  z.strictObject({
    from: z.literal('screen-exceptions'),
    field: line(120),
    finding: z.enum(['person', 'next-action']),
  }),
  // A fact a definition or a check establishes: the definition's own subject and its cases, or
  // the check's subject and where it fires (Phase 4).
  z.strictObject({from: z.literal('definition'), field: line(120), finding: z.enum(['definition-subject', 'cases-covered', 'check-subject', 'fired-where'])}),
  // A fact a stage's own records establish: A11's downstream reports; Phase 3's measure and plan
  // facts; Phase 4's interruption, variant, ruling branch, field writer and propagation. Code
  // fills it where the records hold it, and asks the operator where they do not.
  z.strictObject({
    from: z.literal('records'),
    field: line(120),
    finding: z.enum([
      'downstream-reports-work',
      // T09: the unresolved deals a human decision could change, and the tolerance they imply.
      'unresolved-deals', 'tolerance',
      // N02: which branch held, and the reproduction or the quantified difference.
      'published-branch', 'published-evidence',
      // E08: the results that cannot be measured, each labeled as such.
      'unmeasurable-results',
      // N10: the uncovered capacity, and the plan actually approved.
      'uncovered-capacity', 'approved-plan',
      // M14: the work no region covers, and the assumptions the plan rests on.
      'uncovered-work', 'operating-assumptions',
      // A01: whether fresh records have arrived, or the interruption has a named owner; and the
      // load times, counts and timestamps, or the communicated workaround.
      'interruption-fresh-or-owned', 'interruption-evidence',
      // N09: whether the later cases were answered as the ruling says, and the repeated confusion.
      'later-cases-consistent', 'repeated-confusion',
      // A10: the disposition and the evidence the recovery recorded on the interrupted work.
      'interrupted-disposition', 'interrupted-evidence',
      // E07: the version of the approved play the launched records received.
      'launched-version',
      // T03: who writes the field, and where a change to it will propagate.
      'field-writer', 'field-propagation',
      // Batch D2: A12's reliable matches, its cost and the changes it calls for; E13's stopped
      // spend; N11's assumed production and the evidence it rests on.
      'reliable-matches', 'enrichment-cost', 'changes-needed', 'stopped-spend', 'assumed-production', 'ramp-basis',
      // M13: which branch the playbook review took — obsolete rules removed or open rules owned —
      // and the deletion list or the named owners that show it.
      'playbook-pruned', 'playbook-deletion-list',
      // A07 (wave 2, W4): which branch the queue review took — a feed improvement or retirement —
      // and the worked, ignored and retyped records (or the retirement decision) that show it.
      'queue-branch', 'queue-evidence',
      // A13: which branch the rehearsal took — volume sustained or the failure point known — and
      // the limiting step the run found.
      'rehearsal-branch', 'rehearsal-evidence',
      // M07: the answer the run worked out, or the owner the rule names, for each question.
      'session-answers',
      // T14: the exception list's exception, owner and date, read from the traced defect and the
      // field's own writer record.
      'source-exception', 'source-exception-owner', 'source-exception-date',
      // M10: the effective date and the end date on the temporary coverage rule.
      'coverage-window-start', 'coverage-window-end',
      // A03: what the repair wrote and how, read from the change's own readback.
      'repair-what', 'repair-how',
      // M09: which branch the published-list comparison took, and its evidence.
      'territory-comparison-branch', 'territory-comparison-evidence',
      // T16: whether CS learned of each promise in time, from the kickoffs already scheduled.
      'kickoff-transfer',
      // E10: the instrument the next cohort check reads.
      'next-cohort-check',
      // Wave 2 (W2): the falsifier a scoped test states (E01), the call a play earns and the work
      // or spend that stops with it (E09), which branch a recovery took and its evidence (E16),
      // and the shared portion of an allocation (N14).
      'test-falsifier', 'play-call', 'play-stops', 'recovery-branch', 'recovery-evidence', 'shared-portion',
    ]),
    // M13: the definition's own class ids for the rules a review removes and the rules that need
    // an owner, so the finding never infers them from the class with no condition.
    classes: z.strictObject({remove: line(120), open: line(120)}).optional(),
  }),
  // Something only a person knows, asked with input.requested kind fields.
  z.strictObject({from: z.literal('operator'), field: line(120), prompt: line(600)}),
]);
export type FieldFill = z.infer<typeof FieldFill>;

export const FieldRule = z.strictObject({
  // The stage criterion whose fields-recorded check this fills, by its local id (c2).
  criterion: Id,
  subject: line(200),
  fills: z.array(FieldFill).min(1).max(12),
  // The field that records which branch held, when the criterion's words name branches ("revised
  // examples or escalation"), and the branches in its own words. Its value begins with the name of
  // the branch that held (ADR 0013).
  branch: z.strictObject({field: line(120), names: z.array(line(120)).min(2).max(4)}).optional(),
}).superRefine((rule, ctx) => {
  if (rule.branch && rule.branch.names.join(' or ') !== rule.branch.field) {
    ctx.addIssue({code: 'custom', path: ['branch', 'names'], message: 'The branches of ' + rule.branch.field + ' are its own words, joined by "or".'});
  }
  if (rule.branch && !rule.fills.some((fill) => fill.field === rule.branch!.field)) {
    ctx.addIssue({code: 'custom', path: ['branch', 'field'], message: 'Criterion ' + rule.criterion + '\'s rule fills no field ' + rule.branch.field + '.'});
  }
  const fields = new Set<string>();
  for (const [index, fill] of rule.fills.entries()) {
    if (fields.has(fill.field)) ctx.addIssue({code: 'custom', path: ['fills', index, 'field'], message: 'Field ' + fill.field + ' is filled twice.'});
    fields.add(fill.field);
  }
});
export type FieldRule = z.infer<typeof FieldRule>;

// ------------------------------------------------------------- exceptions and next contact

// Which screen rows a stage assigns a person and a next action to (T07, review M4). The config
// names the dispositions the partner's words call consequential (an ownership change, an
// escalation) and the one that recurs, with the line of the operator's own material that says it
// recurs. Code reads that line from the material and cites it; it never infers a recurrence from
// a check's name.
export const ScreenExceptions = z.strictObject({
  consequential: z.array(Disposition).min(1).max(6),
  // The recurring exception: the check that finds it, the disposition that check gives, and the
  // line of the material that says it recurs. A row recurs only when it has both.
  recurring: z.strictObject({check: ScreenCheckKind, disposition: Disposition, line: line(300)}),
  // Who a row's person is: the owner of the routing rule that assigns the row's account (the rule
  // the row cites, or the one region-owner rule that covers its region). A row for which the
  // records name no such person is asked of the operator, with the people its own records name.
  person: z.enum(['rule-owner']),
}).superRefine((rule, ctx) => {
  if (new Set(rule.consequential).size !== rule.consequential.length) {
    ctx.addIssue({code: 'custom', path: ['consequential'], message: 'Each consequential disposition is named once.'});
  }
  if (!rule.consequential.includes(rule.recurring.disposition)) {
    ctx.addIssue({code: 'custom', path: ['recurring', 'disposition'], message: 'The recurring disposition ' + rule.recurring.disposition + ' is one of the consequential ones.'});
  }
});
export type ScreenExceptions = z.infer<typeof ScreenExceptions>;

// Who contacts the buyer next, decided from the records an earlier stage's trace read (M11, review
// M5). `owner-with-recorded-contact`: the account's owner is the next contact when the owner is
// active and every recorded contact (an event of `contactStep`) is the owner's own. The next step
// is to follow up on the last of those contacts. Any other state of the records leaves it open:
// the operator is asked, with every candidate the records name and the records each rests on.
export const NextContactPolicy = z.strictObject({
  // The earlier stage whose trace holds the contact events, by its local id.
  from: z.string().regex(/^s\d+$/),
  // The trace step whose events record a rep's contact with the buyer.
  contactStep: line(60),
  rule: z.literal('owner-with-recorded-contact'),
  // The title of the region the decision opens, which is what the buyer's hand-off carries.
  title: line(120),
  // The one field the operator is asked for when the records leave the contact open. The request
  // is made for the hand-off criterion of the part that carries the region, and the answer is
  // recorded for that criterion's recipients (ADR 0010).
  field: line(120),
});
export type NextContactPolicy = z.infer<typeof NextContactPolicy>;

// ------------------------------------------------------------------------------ hand-offs

// One part of what a stage hands over to meet a `handoff-prepared` criterion it checks, and who
// gets that part. A ledger's part is its rows with the outcomes the criterion's words name ("the
// records to withhold, and those that could not be checked"); any other region is handed over
// whole, such as an investigation's timeline. A criterion's parts together reach every recipient
// it names. test/stage-config.test.ts holds each part to its library criterion; given the stage
// configs, the boundary check holds each hand-off in the stream to the part it carries out.
export const HandoffPart = z.strictObject({
  // The criterion this part helps meet, by its local id (c2).
  criterion: Id,
  recipients: z.array(line(120)).min(1).max(12),
  // The stage whose region is handed over, by its local id: this stage or an earlier one.
  from: z.string().regex(/^s\d+$/),
  // The one region of this kind that stage opens: the ledger its screen policy fills, the
  // timeline its investigate trace places, the write set its change previews at the gate (A05:
  // what will change, prepared for the owner), a figure or reconciliation its measure settles,
  // a scenario region its plan fills (ADR 0012), or a Phase 4 region — the definition it states,
  // its cases, its teaching check, the check and its replay, a brief or a draft.
  region: z.enum(['ledger', 'timeline', 'write-set', 'figure', 'reconciliation', 'scenario-inputs', 'scenario-series', 'gap', 'definition', 'cases', 'teaching-check', 'table', 'consumers', 'check', 'alert-history', 'brief', 'draft']),
  outcomes: z.array(Disposition).min(1).max(20).optional(),
}).superRefine((part, ctx) => {
  if (part.region === 'ledger' && part.outcomes === undefined) {
    ctx.addIssue({code: 'custom', path: ['outcomes'], message: 'A ledger is handed over by the outcomes its rows have; name them.'});
  }
  if (part.region !== 'ledger' && part.outcomes !== undefined) {
    ctx.addIssue({code: 'custom', path: ['outcomes'], message: 'Only a ledger\'s rows are selected by outcome.'});
  }
  if (part.outcomes && new Set(part.outcomes).size !== part.outcomes.length) {
    ctx.addIssue({code: 'custom', path: ['outcomes'], message: 'Each outcome is named once.'});
  }
  if (new Set(part.recipients).size !== part.recipients.length) {
    ctx.addIssue({code: 'custom', path: ['recipients'], message: 'Each recipient is named once.'});
  }
});
export type HandoffPart = z.infer<typeof HandoffPart>;

// The recipients of a part, as one comparable value: a hand-off in the stream carries out the
// part whose recipients it names, in any order.
export const recipientsKey = (recipients: readonly string[]): string => [...recipients].sort().join('\u0000');

// ------------------------------------------------------------------------- screen policy

// A screen that takes a carried part (ADR 0015). A parameter keys the population instead of
// being it: one carried rule, or one carried parent, that the policy's own checks read. The
// policy states how many items the part must hold, and the stage stops on any other count.
// ADR 0015: "exactly one rule, exactly one parent". The count is literally 1, so a policy can
// never declare two and then apply only the first.
export const ScreenCarried = z.strictObject({
  parameter: z.strictObject({part: Id, count: z.literal(1), object: line(120)}),
});
export type ScreenCarried = z.infer<typeof ScreenCarried>;

export const CandidateScreenPolicy = z.strictObject({
  candidates: CandidateSource,
  identity: IdentityPolicy,
  checks: z.array(ScreenCheck).min(1).max(20),
  // The disposition when identity settled and no check fired.
  fallback: Disposition,
  // The disposition when identity could not be settled.
  cantCheck: Disposition,
  // The part this screen takes from an earlier stage, when it works on a carried rule or parent.
  carried: ScreenCarried.optional(),
}).superRefine((policy, ctx) => {
  if (policy.cantCheck !== "can't check") {
    ctx.addIssue({code: 'custom', path: ['cantCheck'], message: 'An unresolved identity is can\'t check.'});
  }
  const kinds = new Set<string>();
  for (const [index, check] of policy.checks.entries()) {
    if (kinds.has(check.kind)) ctx.addIssue({code: 'custom', path: ['checks', index, 'kind'], message: 'Check ' + check.kind + ' appears twice; the first firing one decides.'});
    kinds.add(check.kind);
  }
});
export type CandidateScreenPolicy = z.infer<typeof CandidateScreenPolicy>;

// ---------------------------------------------------------------- new screen kinds (wave 2, W1)
//
// A screen policy is a union: the candidate-row screen above, unchanged, and the new kinds below.
// Every existing config has no `kind`, so it is still the candidate screen.

// A03 "Repair partial writes and duplicate tasks": split the run's target records into missing,
// duplicate and correct. The row cites the record the run wrote, the log entry for a write that did
// not land, and the tasks that repeat.
export const RunSplitPolicy = z.strictObject({
  kind: z.literal('run-split'),
  // The run's target table: the record's name, its domain, and the record it is about.
  columns: z.strictObject({name: line(120), domain: line(120).optional(), record: line(120)}),
  // The object the run wrote and the field it meant to set.
  object: line(120),
  field: line(120),
  // The task records. The only key the records support is the record the write was for, so the
  // duplicate check compares the tasks of one record; there is no separate key field.
  tasks: z.strictObject({object: line(120)}),
  missing: Disposition,
  duplicate: Disposition,
  correct: Disposition,
  cantCheck: Disposition,
}).superRefine((policy, ctx) => {
  if (policy.cantCheck !== "can't check") ctx.addIssue({code: 'custom', path: ['cantCheck'], message: 'An unresolved identity is can\'t check.'});
});
export type RunSplitPolicy = z.infer<typeof RunSplitPolicy>;

// M09 "Refresh territory lists": compare the published list with the request, each request row
// either matching, a discrepancy the row's contest explains, or a discrepancy it does not.
export const ComparisonPolicy = z.strictObject({
  kind: z.literal('comparison'),
  // The request table: the account's name, the requested region and owner, and the record.
  columns: z.strictObject({name: line(120), region: line(120), owner: line(120), record: line(120)}),
  // The account fields the carried published list holds; the list itself comes from the stage's
  // `readback` take (ADR 0015), never a side input.
  published: z.strictObject({region: line(120), owner: line(120)}),
  // The contest record that explains a discrepancy: the account and the requested region as fields.
  contest: z.strictObject({collection: z.literal('contests')}),
  matches: Disposition,
  explained: Disposition,
  unexplained: Disposition,
  cantCheck: Disposition,
}).superRefine((policy, ctx) => {
  if (policy.cantCheck !== "can't check") ctx.addIssue({code: 'custom', path: ['cantCheck'], message: 'An unresolved identity is can\'t check.'});
});
export type ComparisonPolicy = z.infer<typeof ComparisonPolicy>;

// A02 "Triage requests for fields, views and reports": screen the requests against the existing
// fields, their writers and their consumers. Each request row is about one field's metadata record.
export const FieldRequestPolicy = z.strictObject({
  kind: z.literal('field-request'),
  // The request table's columns: the ask, the example record, the field's metadata record, and the
  // decision the field should support.
  columns: z.strictObject({request: line(120), record: line(120), field: line(120), decision: line(120)}),
  // The field-metadata collection's object and field fields, and the field it intends instead.
  metadata: z.strictObject({object: line(120), field: line(120), intendedField: line(120)}),
  small: Disposition,
  repair: Disposition,
  alternative: Disposition,
  retire: Disposition,
  cantCheck: Disposition,
}).superRefine((policy, ctx) => {
  if (policy.cantCheck !== "can't check") ctx.addIssue({code: 'custom', path: ['cantCheck'], message: 'A request whose field cannot be resolved is can\'t check.'});
});
export type FieldRequestPolicy = z.infer<typeof FieldRequestPolicy>;

// M09 "Refresh territory lists": screen the row-level request — the additions, moves and inactive
// accounts, each with its reason. A regional owner's contest holds a move back.
export const TerritoryRequestPolicy = z.strictObject({
  kind: z.literal('territory-request'),
  // The request table: the account's name, domain and record, the requested region and owner.
  columns: z.strictObject({name: line(120), domain: line(120).optional(), record: line(120), region: line(120), owner: line(120)}),
  // The contest record: the account and the requested region as fields, so a note that names no
  // move contests nothing.
  contest: z.strictObject({collection: z.literal('contests')}),
  approved: Disposition,
  contested: Disposition,
  // The disposition an inactive account's row takes; the job's words only ask to list it, so it
  // takes no write.
  inactive: Disposition,
  cantCheck: Disposition,
}).superRefine((policy, ctx) => {
  if (policy.cantCheck !== "can't check") ctx.addIssue({code: 'custom', path: ['cantCheck'], message: 'A request whose account cannot be resolved is can\'t check.'});
});
export type TerritoryRequestPolicy = z.infer<typeof TerritoryRequestPolicy>;

export const ScreenPolicy = z.union([CandidateScreenPolicy, RunSplitPolicy, ComparisonPolicy, FieldRequestPolicy, TerritoryRequestPolicy]);
export type ScreenPolicy = z.infer<typeof ScreenPolicy>;

// The kind a screen policy is, for the runtime and the engine to narrow on.
export const isRunSplitPolicy = (policy: ScreenPolicy): policy is RunSplitPolicy => 'kind' in policy && policy.kind === 'run-split';
export const isComparisonPolicy = (policy: ScreenPolicy): policy is ComparisonPolicy => 'kind' in policy && policy.kind === 'comparison';
export const isCandidateScreenPolicy = (policy: ScreenPolicy): policy is CandidateScreenPolicy => !('kind' in policy);
export const isFieldRequestPolicy = (policy: ScreenPolicy): policy is FieldRequestPolicy => 'kind' in policy && policy.kind === 'field-request';
export const isTerritoryRequestPolicy = (policy: ScreenPolicy): policy is TerritoryRequestPolicy => 'kind' in policy && policy.kind === 'territory-request';

// ---------------------------------------------------------------------- investigate trace

// How the subject of a trace is found. From a material table's first row, or from the request.
export const TraceSubject = z.strictObject({
  record: z.enum(['account', 'lead']),
  from: z.strictObject({
    // The first attached table with this column supplies the value.
    column: line(120).optional(),
    // The account or lead whose name appears in the request.
    request: z.literal(true).optional(),
  }),
  // 'name' matches the record's normalized name; 'contains' finds the record whose name
  // contains the value (an attendee named on a lead).
  match: z.enum(['name', 'contains']),
}).superRefine((subject, ctx) => {
  if ((subject.from.column === undefined) === (subject.from.request === undefined)) {
    ctx.addIssue({code: 'custom', path: ['from'], message: 'A trace subject comes from a column or from the request, not both.'});
  }
});
export type TraceSubject = z.infer<typeof TraceSubject>;

// A record family the trace reads. `subject` is the subject record; `children` its child
// accounts; `leads-by-domain` the leads sharing its domain. A transformation is read for the
// external ids the subject's identity map names.
// A movement source reads what a pipeline job's words name: the snapshot used in the last review,
// read from the run's material, against the objects' own field history since, with the stage
// definitions a real CRM keeps. It places one event per recorded change, so the trace compares
// the snapshot with the history and isolates the movements large enough to affect a decision.
export const MovementSource = z.strictObject({
  snapshot: z.strictObject({
    // The attached material that holds the review's snapshot, found by the role word in its id or
    // title, and the columns each row carries: the deal, its stage and its amount as of the review,
    // and the calendar date the review was taken.
    material: line(120),
    columns: z.strictObject({deal: line(120), stage: line(120), amount: line(120), asOf: line(120)}),
  }),
  // The stage definitions, the one signed definition whose subject is exactly this text.
  stageDefinitions: z.strictObject({collection: z.literal('signed-definitions'), subject: line(200)}),
  // How much an amount must move, or any stage change, to be a movement worth a decision.
  threshold: z.number().finite().positive(),
});
export type MovementSource = z.infer<typeof MovementSource>;

export const TraceSource = z.strictObject({
  kind: z.enum(['field-history', 'activity', 'transformation', 'identity-map', 'record', 'movement']),
  of: z.array(z.enum(['subject', 'children', 'leads-by-domain'])).min(1).max(3),
  // The object a `record` source reads (an account, an opportunity): the subject's own record, or
  // the records of that object related to the subject. The event is the record itself, so a cause
  // that rests on it cites that record's id (E15's parent account, N06's disputed deal).
  object: line(120).optional(),
  // What a `movement` source reads: the snapshot, the stage definitions and the size a move must
  // reach.
  movement: MovementSource.optional(),
}).superRefine((source, ctx) => {
  if (source.kind === 'record' && source.object === undefined) {
    ctx.addIssue({code: 'custom', path: ['object'], message: 'A record source names the object it reads.'});
  }
  if (source.kind !== 'record' && source.object !== undefined) {
    ctx.addIssue({code: 'custom', path: ['object'], message: 'Only a record source names an object.'});
  }
  if (source.kind === 'movement' && source.movement === undefined) {
    ctx.addIssue({code: 'custom', path: ['movement'], message: 'A movement source names its snapshot, stage definitions and threshold.'});
  }
  if (source.kind !== 'movement' && source.movement !== undefined) {
    ctx.addIssue({code: 'custom', path: ['movement'], message: 'Only a movement source names a snapshot.'});
  }
});
export type TraceSource = z.infer<typeof TraceSource>;

// How a record becomes a step on the path. Tried in order; the first match wins. A record
// that matches none is placed on the timeline as 'other' and never satisfies a step.
export const StepMatcher = z.strictObject({
  step: line(120),
  source: z.enum(['field-history', 'activity', 'transformation', 'identity-map', 'record', 'movement']),
  // field-history: the field that changed.
  field: line(120).optional(),
  // activity: the system and type it came from.
  system: System.optional(),
  type: ActivityType.optional(),
  // field-history: who made the change.
  changedBy: z.enum(['rule', 'integration', 'user']).optional(),
}).superRefine((matcher, ctx) => {
  if (matcher.source === 'field-history' && matcher.field === undefined && matcher.changedBy === undefined) {
    ctx.addIssue({code: 'custom', path: ['field'], message: 'A field-history step names the field or the changer.'});
  }
  if (matcher.source === 'activity' && matcher.type === undefined) {
    ctx.addIssue({code: 'custom', path: ['type'], message: 'An activity step names its type.'});
  }
  if (matcher.source !== 'activity' && (matcher.system !== undefined || matcher.type !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['type'], message: 'Only an activity step names a system or type.'});
  }
  if (matcher.source !== 'field-history' && matcher.changedBy !== undefined) {
    ctx.addIssue({code: 'custom', path: ['changedBy'], message: 'Only a field-history step names its changer.'});
  }
});
export type StepMatcher = z.infer<typeof StepMatcher>;

// Wave 2, W4: the records a cause cites beside its divergence event and the rule behind it. A
// cause cites its subject and its evidence together (ADR 0015), and two jobs need the evidence to
// reach past the divergence: A07's cause cites the feed the queue watch settled and the records
// that tell a delivery fault from an irrelevant signal, and E05's cites the source records that
// make the signal real and the one that makes a negative example. A later stage carries the cited
// records of the object it works on, so nothing is re-read from the records.
export const CauseEvidence = z.discriminatedUnion('kind', [
  // The trace's own events, the ones that satisfied these steps, cited as the records they were
  // read from.
  z.strictObject({kind: z.literal('steps'), steps: z.array(line(120)).min(1).max(6)}),
  // A record of one object the request or its material names by its own field value or id.
  z.strictObject({kind: z.literal('named-record'), object: line(120), matchOn: line(120)}),
]);
export type CauseEvidence = z.infer<typeof CauseEvidence>;

export const InvestigateTrace = z.strictObject({
  subject: TraceSubject,
  sources: z.array(TraceSource).min(1).max(8),
  // The steps a correct record goes through, in order, in the operator's words.
  expectedPath: z.array(line(120)).min(2).max(12),
  steps: z.array(StepMatcher).min(2).max(20),
  // ADR 0015: a cause cites its subject and its evidence together. When this names records, the
  // decided cause cites them too, so a later stage's cause take can carry the record the defect
  // shows on. 'opportunity' cites the subject's own opportunities (T16's missed deals). Absent
  // leaves every existing trace's cause exactly as it was.
  causeCites: z.array(z.enum(['subject', 'children', 'opportunity'])).min(1).max(3).optional(),
  // The records the cause cites beside its divergence event (wave 2, W4).
  evidence: z.array(CauseEvidence).min(1).max(6).optional(),
  // Steps that leave the path when they follow its last step (E05's source page). Once every
  // expected step has been met in order, a later event is not a divergence unless its step is
  // named here. Absent: nothing after a complete path is a divergence.
  offPath: z.array(line(120)).min(1).max(6).optional(),
}).superRefine((trace, ctx) => {
  // Every expected step must be reachable by a matcher. A matcher may also label a record that
  // is not on the path (a note the investigation reads but does not expect), so an extra step
  // is allowed.
  const matched = new Set(trace.steps.map((matcher) => matcher.step));
  for (const [index, step] of trace.expectedPath.entries()) {
    if (!matched.has(step)) ctx.addIssue({code: 'custom', path: ['expectedPath', index], message: 'No step matcher places the expected step ' + step + '.'});
  }
  for (const [index, step] of (trace.offPath ?? []).entries()) {
    if (!matched.has(step)) ctx.addIssue({code: 'custom', path: ['offPath', index], message: 'No step matcher places the off-path step ' + step + '.'});
    if (trace.expectedPath.includes(step)) ctx.addIssue({code: 'custom', path: ['offPath', index], message: 'The step ' + step + ' is on the expected path; an off-path step is not.'});
  }
});
export type InvestigateTrace = z.infer<typeof InvestigateTrace>;

// ---------------------------------------------------------------- new investigate kinds (wave 2, W1)
//
// The investigate policy is a union: the trace above, unchanged, and the new kinds below. Every
// existing config has no `kind`, so it is still the trace.

// E10 "Learn from the accounts reps discard": review the discarded accounts with the reps' recorded
// reasons, separate them into the reason classes, and find the top cause — the rule or message that
// made the waste — with the discards that show it.
export const DiscardReview = z.strictObject({
  kind: z.literal('discard-review'),
  // The material table naming the discarded accounts by their own id, one per row.
  columns: z.strictObject({record: line(120)}),
  // The reps' recorded reason: an activity of this type on the account that holds the rep's prose,
  // cited as evidence. Exactly one per discard.
  reason: z.strictObject({type: ActivityType}),
  // The reason classes, by the disqualification-reason picklist the account record holds.
  classes: z.array(z.strictObject({classId: Id, label: line(200)})).min(2).max(8),
  // The rule the waste is traced to, read from the account's own routing rules.
  producer: z.strictObject({collection: z.literal('routing-rules')}),
});
export type DiscardReview = z.infer<typeof DiscardReview>;

export const InvestigatePolicy = z.union([InvestigateTrace, DiscardReview]);
export type InvestigatePolicy = z.infer<typeof InvestigatePolicy>;

export const isInvestigateTrace = (policy: InvestigatePolicy): policy is InvestigateTrace => !('kind' in policy);
export const isDiscardReview = (policy: InvestigatePolicy): policy is DiscardReview => 'kind' in policy && policy.kind === 'discard-review';

// -------------------------------------------------------------------------- change policy

// An engine's population source that names a carried part also names the object it works on.
// Each item must cite exactly one record of that object among its receipts, or the stage stops
// with the item and the count; that record is the item's population member (the record a change
// writes or holds as a control, the case a define stage classifies, the record a measure counts).
export const CarriedPopulation = z.strictObject({kind: z.literal('carried'), part: Id, object: line(120)});
export type CarriedPopulation = z.infer<typeof CarriedPopulation>;
// A change policy's write population: the part `targets`, and the related objects it writes for
// a member beside the member itself (ADR 0015). `link` is the field on a related record that
// holds its member's id; the engine resolves a member's related records from the tenant by it,
// never from the receipts.
export const ChangeTargets = CarriedPopulation.extend({
  part: z.literal('targets'),
  related: z.array(z.strictObject({object: line(120), link: Id})).min(1).max(5).optional(),
});
export type ChangeTargets = z.infer<typeof ChangeTargets>;

// Wave 2, W4: a parameter part — a carried part that keys a stage's population instead of being
// it (ADR 0015). Its policy states how many items it must hold; the stage stops on any other
// count, so a population is never keyed by a part that holds more or less than the rule names.
export const CarriedParameter = z.strictObject({kind: z.literal('carried'), part: Id, object: line(120), count: z.number().int().min(1).max(4)});
export type CarriedParameter = z.infer<typeof CarriedParameter>;

// One value outside the write set that the change must leave as it is, and the records code
// picks it from. The gate declares each one, with its value then, before the approval; the
// readback reads each one again, and the change log shows nothing changed outside the write
// set (ADR 0011). Each kind names the records it picks and the field it reads at each, so a
// reviewer can rebuild the control list from the records alone.
export const ControlRule = z.discriminatedUnion('kind', [
  // Every record of the written records' object whose `shares` field holds the same value as a
  // written record, and is not itself written: T05's existing books (shares "region"), A15's
  // unaffected siblings (shares "attributedAccountId"). Reads `field` at each.
  z.strictObject({
    kind: z.literal('sibling'),
    shares: line(120),
    field: line(120),
    why: line(300),
  }),
  // Another field of every written record. Reads `field` at each written record.
  z.strictObject({kind: z.literal('same-record'), field: line(120), why: line(300)}),
  // Every record whose field history shows `field` changed before this change: the past
  // routing exceptions. Reads `field` at each.
  z.strictObject({kind: z.literal('history'), field: line(120), why: line(300)}),
  // Every consumer that already reads the intended field and must keep reading it (A11).
  // Reads the consumer's own `field`.
  z.strictObject({kind: z.literal('already-intended'), why: line(300)}),
  // A field's metadata flag, which must stay as it is: the intended field stays writable while
  // the old field is made read-only (A11). Reads `field` at `object`'s metadata record; `field`
  // is optional and taken from the records (the intended field) when it is left out.
  z.strictObject({kind: z.literal('field-flag'), object: line(120), field: line(120).optional(), why: line(300)}),
  // A record related to a written one by a value a real field states: A09's other exports in
  // the same system, A14's consumers of the field the signal moves away from. The rule names
  // both sides of the relation (`writtenField` on the written record, `relatedField` on the
  // related one) and the field it reads, so the control list is the job's own records, never
  // every record of the object. It is never dropped silently.
  z.strictObject({kind: z.literal('related'), object: line(120), writtenField: line(120), relatedField: line(120), field: line(120), why: line(300)}),
]);
export type ControlRule = z.infer<typeof ControlRule>;

// P4-D: the assets a change job reads and writes. server/tenant/model.ts owns these lists; the
// copy here keeps the client contract free of a server import, and test/stage-config.test.ts
// asserts the two agree.
export const ASSET_KINDS = ['scheduled-flow', 'refresh', 'report', 'dashboard', 'signal', 'pilot', 'credential'] as const;
export const AssetKind = z.enum(ASSET_KINDS);
export type AssetKind = z.infer<typeof AssetKind>;

export const ASSET_STATES = ['active', 'paused', 'failed', 'degraded', 'draft', 'retired'] as const;
export const AssetState = z.enum(ASSET_STATES);
export type AssetState = z.infer<typeof AssetState>;

// The states an interrupted item of work holds (A10); the tenant's own list, held equal by a test.
export const WORK_ITEM_STATES = ['pending', 'replayed', 'skipped'] as const;
export const WorkItemState = z.enum(WORK_ITEM_STATES);
export type WorkItemState = z.infer<typeof WorkItemState>;

// What an `asset-transition` writes: the asset's state, a value the run's material supplies, the
// asset that survives it, or the asset's own code version plus one. The rule names the field and
// where its new value comes from; every value is a record's own or the run's material, never a
// number or a date the config states.
export const AssetWrite = z.discriminatedUnion('from', [
  z.strictObject({field: line(120), from: z.literal('column'), column: line(120)}),
  z.strictObject({field: line(120), from: z.literal('constant'), value: z.union([z.string().min(1).max(200), z.number(), z.boolean()])}),
  z.strictObject({field: line(120), from: z.literal('replacement')}),
  z.strictObject({field: line(120), from: z.literal('version-plus-one')}),
]);
export type AssetWrite = z.infer<typeof AssetWrite>;

// A record the change writes beside the asset, in the same gated action, because the job's words
// say the change does it (round 2 of F3). Each kind names the records it finds from the asset's
// own links and the values it writes; it carries no id or value of its own:
//   pilot-rule        the routing rule that carries the pilot's name, activated;
//   play-enrollments  the enrollments the play's sequence holds for the members of the audience
//                     the play launches to who may be contacted, moved from paused to active.
export const ASSET_COMPANIONS = ['pilot-rule', 'play-enrollments'] as const;
export const AssetCompanion = z.enum(ASSET_COMPANIONS);
export type AssetCompanion = z.infer<typeof AssetCompanion>;

// The stage that reads back, and how the way back is built. The policy sits on the stage that
// requests the gate; a gate's approval, write and readback may come in a later stage, and a
// change criterion is corroborated from every gate in the stages of its shape in the same unit.
// Every value that differs between runs comes from the run: its request or material, its
// records, or an earlier stage's recorded finding. Nothing run-specific is written here.
const changeBase = {
  // The stage that reads the writes and the controls back from the sandbox: a change stage of
  // the same job, at or after the stage this policy sits on.
  readback: z.string().regex(/^s\d+$/, 'The stage that reads back is s<number>.'),
  // The stage that requests the gate, waits for the answer and writes (ADR 0016). It defaults to
  // the stage the policy sits on, which then builds the plan and requests the gate in one go.
  // A later stage lets the policy's stage settle its own criteria first, a hand-off and an
  // attestation among them, and the job stops before the gate when one of them is not met. The
  // order is the policy's stage, the gate stage, then the readback stage, each at or after the
  // one before.
  gate: z.string().regex(/^s\d+$/, 'The stage that requests the gate is s<number>.').optional(),
  // The way back is the inverse write set: each write with its before and after swapped.
  wayBack: z.literal('inverse-writes'),
  // The values outside the write set the change must leave as they are.
  controls: z.array(ControlRule).min(1).max(6),
};

// What a change stage does, one kind per change the four Phase 2 jobs make, named and shaped
// from the design partner's "Work and evidence". The engine previews the write set and the
// controls, replays it on a copy, gates the exact action, writes it to the local sandbox and
// reads it back — all in code. No model sets a write, a control or a value read.
export const ChangePolicy = z.discriminatedUnion('kind', [
  // T05 "Change routing without disturbing existing books": inspect the existing flow logic and
  // past exceptions, choose where to apply the rule, preview which records would move, and
  // replay normal and awkward records in the sandbox.
  z.strictObject({
    kind: z.literal('routing-rule'),
    ...changeBase,
    // The rule the change ships: its record, the field that carries the condition, and the
    // attached change table that carries the rule (by id or name) and the new condition's
    // fields and values. The table is found by its columns, not its name; the rule comes from
    // the table, never from position or the one active rule.
    rule: z.strictObject({
      object: z.literal('routing-rule'),
      field: line(120),
      table: z.strictObject({columns: z.strictObject({rule: line(120), field: line(120), value: line(120)})}),
    }),
    // The account field the rule assigns. Which records move is computed by evaluating the
    // rule's typed condition before and after the change over the records.
    moves: z.strictObject({object: z.literal('account'), field: line(120)}),
  }),
  // A05 "Review the proposed CRM writes": inspect a dry-run list of record IDs, old and new
  // values, representative exceptions, dependent users and rollback; check for a second
  // process writing the same field.
  z.strictObject({
    kind: z.literal('dry-run-writes'),
    ...changeBase,
    // The attached dry-run table, found by its columns as a candidate list is.
    dryRun: z.strictObject({
      columns: z.strictObject({recordId: line(120), object: line(120), field: line(120), before: line(120), after: line(120), exception: line(120).optional()}),
    }),
    // The dependent users are computed from the tenant: the consumers of each field the dry run
    // writes, with their owners.
    dependents: z.literal('field-consumers'),
    // Where a second process writing the same field is looked for.
    secondWriter: z.strictObject({from: z.array(z.enum(['field-history', 'transformation'])).min(1).max(2)}),
  }),
  // A15 "Correct a product signal attributed to the wrong plant": trace the event ID through
  // the identity join, enumerate the affected source and destination IDs, inspect the
  // before-and-after values, and replay the known siblings plus unaffected controls.
  z.strictObject({
    kind: z.literal('identity-correction'),
    ...changeBase,
    // The event the material names, by the column carrying its id.
    event: z.strictObject({column: line(120)}),
    // The product event fields the correction writes. The plant account is derived through the
    // identity map from the event's site key, and the corrected site and queue come from that
    // account's own records.
    corrected: z.strictObject({object: z.literal('product-event'), attributionField: line(120), siteField: line(120), queueField: line(120)}),
  }),
  // A11 "Retire redundant fields without breaking consumers": map reports, flows, integrations
  // and dbt consumers, agree the source of truth, sequence the migration, and make the old
  // field read-only before retirement.
  z.strictObject({
    kind: z.literal('field-retirement'),
    ...changeBase,
    // The field to retire: from the request, or an attached material's columns.
    oldField: z.discriminatedUnion('kind', [
      z.strictObject({kind: z.literal('request')}),
      z.strictObject({kind: z.literal('material'), columns: z.strictObject({object: line(120), field: line(120)})}),
    ]),
    // The consumers move to the old field's FieldMetadata.intendedField, read from the records,
    // so the policy names no field.
    newFieldFrom: z.literal('intended-field'),
    // The consumer kinds the mapping covers.
    consumers: z.array(z.enum(['report', 'flow', 'integration', 'dbt'])).min(1).max(4),
  }),
  // A09, T10, E12, E07, M12 and A14: an operator transitions assets through a gate. The assets
  // are named by the run's material table; the change requires each to be in a state and writes
  // the new state, and the values the job's own words call for (a resume boundary, a surviving
  // asset, a repaired version, an isolated field). The rule names the asset kind and the fields;
  // the run's records and material hold the values.
  z.strictObject({
    kind: z.literal('asset-transition'),
    ...changeBase,
    // The material table: the asset's name, and the columns the writes read.
    // `channel` names the column that states the channel each asset runs on: the change stops when
    // it is not the asset's own system.
    table: z.strictObject({columns: z.strictObject({asset: line(120), value: line(120).optional(), replacement: line(120).optional(), channel: line(120).optional()})}),
    // The assets the change reads: their kind and the state the change requires.
    select: z.strictObject({kind: AssetKind, state: AssetState}),
    // What the change writes, field by field.
    writes: z.array(AssetWrite).min(1).max(6),
    // The kind the replacement asset must be, when a write names one.
    replacementKind: AssetKind.optional(),
    // The state the replacement asset must hold, when a write names one: a retirement moves to a
    // surface that works.
    replacementState: AssetState.optional(),
    // The records the change also writes through the same gate (see AssetCompanion).
    companions: z.array(AssetCompanion).min(1).max(2).optional(),
  }),
  // A10 "Maintain integration access": restore a service credential and exercise the authorized
  // write path, then account for the work the failure interrupted.
  z.strictObject({
    kind: z.literal('credential-restore'),
    ...changeBase,
    // The material table names the credential (kind 'credential') and the interrupted item.
    table: z.strictObject({columns: z.strictObject({credential: line(120), item: line(120)})}),
    // The state the credential must hold to be restored, and the state each interrupted item must
    // hold to be written back; a record in any other state stops the change.
    from: z.strictObject({credential: AssetState, item: WorkItemState}),
    // The state the credential is restored to, and the state the interrupted item is written to.
    restored: AssetState,
    itemState: WorkItemState,
  }),
  // T06 "Contain outreach to an existing customer": suppress the outreach the screen held back,
  // and leave every registrant it kept eligible exactly as it is. The write set is built from the
  // carried targets' own records and the controls from the carried controls'; the change never
  // re-reads the registrants the screen decided (ADR 0015).
  z.strictObject({
    kind: z.literal('enrollment-suppression'),
    readback: z.string().regex(/^s\d+$/, 'The stage that reads back is s<number>.'),
    wayBack: z.literal('inverse-writes'),
    // The population to write, and the population to leave alone. Each names the object its
    // items must each cite exactly one record of, and the part it reads: a change stage's parts
    // are named `targets` and `controls` (ADR 0015), so the checker's write rules always apply.
    targets: ChangeTargets,
    controls: CarriedPopulation.extend({part: z.literal('controls')}),
    // What suppressing one enrollment writes on its record. Each field is read from the record
    // before it is written, so a write is a value the records already hold.
    writes: z.array(z.strictObject({field: line(120), to: Scalar})).min(1).max(3),
    // Why the carried controls must stay as they are, in the operator's words.
    why: line(300),
  }).superRefine((policy, ctx) => {
    if (policy.targets.object !== policy.controls.object) {
      ctx.addIssue({code: 'custom', path: ['controls', 'object'], message: 'The targets and the controls are records of one object; the controls name ' + policy.controls.object + ', the targets ' + policy.targets.object + '.'});
    }
    const fields = new Set<string>();
    for (const [index, write] of policy.writes.entries()) {
      if (fields.has(write.field)) ctx.addIssue({code: 'custom', path: ['writes', index, 'field'], message: 'A suppression writes ' + write.field + ' once.'});
      fields.add(write.field);
    }
  }),
  // T14 "Repair one deteriorating source": restore the field a bad producer wrote on the carried
  // record, and leave the record's other fields as they are. The carried target is the record the
  // defect shows on; the new value is the value the bad field-history write replaced, read from
  // the record's own history. A new block at the end of the union, so every existing kind is
  // unchanged.
  z.strictObject({
    kind: z.literal('field-reversion'),
    ...changeBase,
    targets: ChangeTargets,
    // The field the bad producer wrote, and the producer kind whose one write is restored.
    field: line(120),
    restore: z.strictObject({from: z.literal('field-history'), changedBy: z.enum(['integration', 'rule'])}),
  }),
  // M10 "Arrange temporary coverage": route the covered records to the covering person and leave
  // the records outside the window as they are. The covering person is read from the coverage
  // record the policy names, never from the config. A new block at the end of the union.
  z.strictObject({
    kind: z.literal('coverage-routing'),
    readback: z.string().regex(/^s\d+$/, 'The stage that reads back is s<number>.'),
    wayBack: z.literal('inverse-writes'),
    targets: ChangeTargets,
    controls: CarriedPopulation.extend({part: z.literal('controls')}),
    // The coverage record the covering person is read from, and the field that names them.
    covering: z.strictObject({collection: z.literal('signed-definitions'), matchOn: z.literal('subject'), field: line(120)}),
    // The field each covered record is routed by.
    write: line(120),
    why: line(300),
  }).superRefine((policy, ctx) => {
    if (policy.targets.object !== policy.controls.object) {
      ctx.addIssue({code: 'custom', path: ['controls', 'object'], message: 'The targets and the controls are records of one object; the controls name ' + policy.controls.object + ', the targets ' + policy.targets.object + '.'});
    }
  }),
  // A03 "Repair partial writes and duplicate tasks": repair the run's missing and duplicate rows on
  // the records the screen cited. A missing row gets the value the run log says it meant to write;
  // a duplicate row's later task is closed as a duplicate, never deleted. A new block at the end of
  // the union.
  z.strictObject({
    kind: z.literal('run-repair'),
    readback: z.string().regex(/^s\d+$/, 'The stage that reads back is s<number>.'),
    wayBack: z.literal('inverse-writes'),
    targets: ChangeTargets,
    controls: CarriedPopulation.extend({part: z.literal('controls')}),
    // The field a missing write was meant to set.
    field: line(120),
    // The state a duplicate task is closed with (never a delete).
    duplicateState: line(120),
    why: line(300),
  }).superRefine((policy, ctx) => {
    if (policy.targets.object !== policy.controls.object) {
      ctx.addIssue({code: 'custom', path: ['controls', 'object'], message: 'The targets and the controls are records of one object; the controls name ' + policy.controls.object + ', the targets ' + policy.targets.object + '.'});
    }
  }),
  // A02 "Triage requests for fields, views and reports": write the field-metadata change each request
  // row settled on. A new block at the end of the union.
  z.strictObject({
    kind: z.literal('field-metadata-change'),
    readback: z.string().regex(/^s\d+$/, 'The stage that reads back is s<number>.'),
    wayBack: z.literal('inverse-writes'),
    targets: ChangeTargets,
    controls: CarriedPopulation.extend({part: z.literal('controls')}),
    // What the change writes, per disposition the screen gave: the object (the targets' own, or a
    // declared related object), the field, and where its new value comes from — a constant the
    // policy defines, or the departed owner's manager, read from the records.
    writes: z.array(z.union([
      z.strictObject({disposition: line(120), object: line(120).optional(), field: line(120), from: z.literal('constant'), to: Scalar}),
      z.strictObject({disposition: line(120), object: line(120).optional(), field: line(120), from: z.literal('manager')}),
    ])).min(1).max(4),
    why: line(300),
  }).superRefine((policy, ctx) => {
    if (policy.targets.object !== policy.controls.object) {
      ctx.addIssue({code: 'custom', path: ['controls', 'object'], message: 'The targets and the controls are records of one object; the controls name ' + policy.controls.object + ', the targets ' + policy.targets.object + '.'});
    }
  }),
  // M09 "Refresh territory lists": write the approved territory and owner changes on the accounts,
  // and leave the contested ones as they are. A new block at the end of the union.
  z.strictObject({
    kind: z.literal('territory-refresh'),
    readback: z.string().regex(/^s\d+$/, 'The stage that reads back is s<number>.'),
    wayBack: z.literal('inverse-writes'),
    targets: ChangeTargets,
    controls: CarriedPopulation.extend({part: z.literal('controls')}),
    // The request table's columns, and the account fields they write.
    columns: z.strictObject({record: line(120), region: line(120), owner: line(120)}),
    regionField: line(120),
    ownerField: line(120),
    why: line(300),
  }).superRefine((policy, ctx) => {
    if (policy.targets.object !== policy.controls.object) {
      ctx.addIssue({code: 'custom', path: ['controls', 'object'], message: 'The targets and the controls are records of one object; the controls name ' + policy.controls.object + ', the targets ' + policy.targets.object + '.'});
    }
  }),
  // T16 "Carry a sales promise into implementation": trial the rule at close and the required check
  // at kickoff scheduling. The rule is written through the gate, and the trial runs it over the
  // carried misses (which it must catch) and the clean deals the material names (which it must let
  // through). A new block at the end of the union.
  z.strictObject({
    kind: z.literal('rule-trial'),
    readback: z.string().regex(/^s\d+$/, 'The stage that reads back is s<number>.'),
    wayBack: z.literal('inverse-writes'),
    // The missed deals the rule must catch, carried from the investigation as a parameter part.
    misses: CarriedPopulation,
    // The rule the trial writes, and the row that states it: the rule's own name, the check's
    // words, and the typed condition (one field and the value it matches) the trial evaluates. The
    // trial's condition must equal the rule's stored `match`, or the stage stops; the change then
    // writes the check's words as the rule's `condition`.
    rule: z.strictObject({object: z.literal('routing-rule'), field: line(120), table: z.strictObject({columns: z.strictObject({rule: line(120), condition: line(120), field: line(120), value: line(120)})})}),
    // The clean deals the rule must let through: the material column naming their accounts.
    clean: z.strictObject({column: line(120)}),
    why: line(300),
  }),
  // E10 "Learn from the accounts reps discard": change the one rule or message the top cause cites.
  // A new block at the end of the union.
  z.strictObject({
    kind: z.literal('cause-edit'),
    ...changeBase,
    targets: ChangeTargets,
    // The field the change writes on the carried rule or message.
    field: line(120),
    // The material table that states the new value.
    table: z.strictObject({columns: z.strictObject({value: line(120)})}),
  }),
]);
export type ChangePolicy = z.infer<typeof ChangePolicy>;

// -------------------------------------------------- Phase 4: define, monitor, communicate
//
// Three more shapes (ADR 0013). A define stage states a rule and classifies cases by it; a
// monitor stage states a check and replays it; a communicate stage settles facts, drafts a
// message from them and has its claims checked. Every policy below is authored from the design
// partner's "Work and evidence" and "Done when", never from a scenario's truth, and names
// records, fields and rules: a class, a threshold, a date, a person or a number lives in the
// records. Each policy is a union of one kind per job it serves.

// Where a rule comes from. A tenant record read by code (a signed definition, an alert's own
// configuration, an on-call runbook that exists for its own reasons), or the request's signed
// material read by an extraction that cites it. A record that already holds the result — an
// "adjusted alert" record that is the adjusted alert — is never a source.
export const RuleSource = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('tenant-record'),
    collection: z.enum(['signed-definitions', 'rulings', 'field-definitions', 'alert-configs', 'runbooks']),
    // The one record to read is the one the request or its material names, matched on this
    // field. The engine requires exactly one match, or the stage stops with its reason.
    matchOn: z.enum(['subject', 'title', 'alertId']),
  }),
  z.strictObject({
    kind: z.literal('material'),
    // The one attached material whose title carries this word supplies the rule.
    titleContains: line(120),
    // Code reads it, or an extraction cites it. A generative model never sets the rule.
    readBy: z.enum(['code', 'extraction']),
  }),
]);
export type RuleSource = z.infer<typeof RuleSource>;

// A field of a definition's subject and how code reads it from a case's records. Each case's
// facts state every field here and no other (ADR 0013). A `record-field` reads it off one of
// the case's own records; a `derived` value code computes from those records, so no record
// carries the answer. An empty field is left out or null; `emptyWhen` names a record value
// that means empty, such as a blank string.
export const CaseFieldRule = z.strictObject({
  field: line(120),
  label: line(200),
  type: z.enum(FIELD_TYPES),
  unit: line(40).optional(),
  read: z.discriminatedUnion('kind', [
    z.strictObject({kind: z.literal('record-field'), record: z.enum(['account', 'opportunity', 'contract', 'seat-change', 'transfer', 'playbook-rule', 'credit-deal']), field: line(120), emptyWhen: z.array(z.string().min(1).max(120)).min(1).max(4).optional()}),
    z.strictObject({kind: z.literal('derived'), rule: z.enum(['account-level', 'has-active-contract', 'parent-has-active-contract', 'seats-added-at-close', 'moved-parent-mid-month', 'closed-after-rep-start', 'coverage-owner', 'next-person-or-exception-owner'])}),
  ]),
}).superRefine((rule, ctx) => {
  if (rule.read.kind === 'record-field' && rule.read.emptyWhen !== undefined && rule.type !== 'text') {
    ctx.addIssue({code: 'custom', path: ['read', 'emptyWhen'], message: 'Only words have a record value that means empty.'});
  }
});
export type CaseFieldRule = z.infer<typeof CaseFieldRule>;

// The records that are the cases, and how code reads each one: the subject record and the
// fields above. `cover` states how the cases are chosen so every class is shown — the partner
// asks T03 for "a record on either side of the proposed definition", and N13 for a pair of
// examples at each boundary.
export const CaseSelection = z.strictObject({
  record: z.enum(['account', 'opportunity', 'playbook-rule', 'credit-deal']),
  // The record's own id and label fields, for the case id and label a receipt cites.
  idField: line(120),
  labelField: line(120),
  cover: z.enum(['every-class', 'every-class-and-both-sides']),
  maxCases: z.number().int().min(1).max(50),
  // Which records are the cases. A real tenant holds thousands of accounts, so the pool is the
  // records the request's material names by their own id or label — never an id list planted in
  // the rule record. A pool larger than `maxCases` stops the stage. A carried define stage works
  // on exactly the records its carried items cite (ADR 0015), one each.
  scope: z.discriminatedUnion('kind', [
    z.strictObject({kind: z.literal('named-in-material')}),
    z.strictObject({kind: z.literal('carried'), part: Id, object: line(120)}),
  ]),
});
export type CaseSelection = z.infer<typeof CaseSelection>;

// What a definition's cases must cover (ADR 0013, round 2): a situation, named, and the
// condition a case meets to be in it. `cases-classified` needs a case for every class and every
// covered situation, and at least one of those cases cites a record no outside case cites.
// N13 covers a parent, a plant and a mid-month transfer, from its own words.
export const DefinitionCover = z.strictObject({name: line(120), when: ConditionSchema});
export type DefinitionCover = z.infer<typeof DefinitionCover>;

// How a teaching check chooses the case a colleague has not seen, and who answers it: a person
// through a classify request (N13), or the records of what later cases were answered (N09).
// The case must be one the agreed examples do not show, so the engine holds it to being unseen.
export const TeachingRule = z.strictObject({
  definitionId: line(120),
  // The collection the unseen case comes from: the cases the channel messages answer (N09), or a
  // colleague's own queue (N13). Exactly one case there must be unseen, or the stage stops.
  unseenFrom: z.enum(['later-cases', 'colleague-queue']),
  answers: z.discriminatedUnion('kind', [
    z.strictObject({kind: z.literal('operator'), prompt: line(600)}),
    z.strictObject({kind: z.literal('records'), collection: z.literal('channel-messages'), answerField: line(120), answeredByField: line(120)}),
  ]),
  // R-F6: a stage that watches the answers later cases received and, when the same wrong answer
  // repeats, revises the examples, prepares the post again and then runs the teaching check above
  // on a case the revision has not shown. Absent means the stage only runs the check.
  revise: z.strictObject({
    // The same wrong answer given on this many cases in the collection is a repeated confusion.
    alike: z.number().int().min(2).max(6),
    // The revised post's own draft, on the stage that revises.
    draftId: line(120),
    // The revised post's title, from the ruling record's own field (R-F15).
    titleField: line(120),
    maxRewrites: z.number().int().min(0).max(5),
  }).optional(),
});
export type TeachingRule = z.infer<typeof TeachingRule>;

// What a define stage does, one kind per define job, named and shaped from the partner's
// words. The engine sets the definition from its record, reads each case's facts by the
// definition's fields, classifies every case with the contract's evaluator, and, for a
// teaching check, asks a person or reads the answers later cases received.
export const DefinePolicy = z.discriminatedUnion('kind', [
  // N13 "Turn a definition into implementable cases": map a signed definition to fields and
  // specify expected outcomes for parent versus plant, renewal versus expansion and a mid-month
  // transfer, so a colleague classifies a previously unseen case.
  z.strictObject({
    kind: z.literal('signed-definition'),
    definitionId: line(120),
    subject: line(300),
    source: RuleSource,
    fields: z.array(CaseFieldRule).min(1).max(50),
    cases: CaseSelection,
    covers: z.array(DefinitionCover).min(1).max(20).optional(),
    // A job that teaches a colleague on an unseen case names how it is chosen and who answers.
    // N13 and N09 do; the cases are classified either way, because the agreed examples are what
    // "unseen" is measured against.
    teaching: TeachingRule.optional(),
  }),
  // N03 "Record a decision and its effective date": who decided, what changes, which dates and
  // records are covered, and how already-paid cases are treated, so managers can repeat it.
  z.strictObject({
    kind: z.literal('record-decision'),
    definitionId: line(120),
    subject: line(300),
    source: RuleSource,
    fields: z.array(CaseFieldRule).min(1).max(50),
    cases: CaseSelection,
    covers: z.array(DefinitionCover).min(1).max(20).optional(),
  }),
  // T03 "Give a CRM field a business definition": trace how the field is populated, who writes
  // it, which reports read it, and a record on either side of the proposed definition.
  z.strictObject({
    kind: z.literal('field-definition'),
    definitionId: line(120),
    subject: line(300),
    source: RuleSource,
    // The field whose meaning is defined, and its metadata records.
    object: line(120),
    field: line(120),
    fields: z.array(CaseFieldRule).min(1).max(50),
    cases: CaseSelection,
    covers: z.array(DefinitionCover).min(1).max(20).optional(),
    // Who writes the field, and the consumers that read it, read from their own records.
    writersFrom: z.enum(['field-writers']),
    consumersFrom: z.literal('field-consumers'),
  }),
]);
export type DefinePolicy = z.infer<typeof DefinePolicy>;

// What a check's series is (ADR 0013, round 2): cases have no order, so persistence is 1; a
// time series steps by a fixed interval and its observations are strictly increasing and exactly
// one step apart, so nothing between the first and last is left out. A01 and A08 are hourly.
export const CheckSeries = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('cases')}),
  z.strictObject({kind: z.literal('times'), every: z.strictObject({count: z.number().int().min(1).max(1000), unit: z.enum(['minute', 'hour', 'day', 'month'])})}),
]);
export type CheckSeries = z.infer<typeof CheckSeries>;

// A monitor policy's observations: which records, which measures, in time order, and how each
// observation's truth is read from the records — an incident record for a failure, a business
// calendar for an expected quiet period.
export const ObservationRule = z.strictObject({
  // The measure fields, each read from the observation's record.
  measures: z.array(z.strictObject({field: line(120), label: line(200), type: z.enum(FIELD_TYPES), unit: line(40).optional(), recordField: line(120)})).min(1).max(20),
  // The records replayed, in time order, and the hour each covers.
  collection: z.literal('alert-loads'),
  hourField: line(120),
  // What really happened then: an incident record for a failure, a business calendar entry
  // for an expected variation, and neither for a normal hour.
  truth: z.strictObject({
    failureFrom: z.literal('incidents'),
    variationFrom: z.literal('business-calendar'),
  }),
});
export type ObservationRule = z.infer<typeof ObservationRule>;

// What a monitor stage does, one kind per monitor job.
export const MonitorPolicy = z.discriminatedUnion('kind', [
  // A01 "Detect a feed that went quiet": compare expected arrivals with load times, counts and
  // Snowflake timestamps, and distinguish a quiet business period from a missing upstream feed.
  z.strictObject({
    kind: z.literal('feed-freshness'),
    checkId: line(120),
    subject: line(300),
    source: RuleSource,
    series: CheckSeries,
    observations: ObservationRule,
    persistenceFrom: z.literal('alert-config'),
  }),
  // A08 "Make operational alerts actionable": compare alert history against real incidents and
  // adjust the threshold and the condition that distinguishes missing data from normal variation.
  // The adjusted rule is built by code from records that exist for their own reasons — the
  // on-call runbook's discriminator and the business calendar — never from a record that holds it.
  z.strictObject({
    kind: z.literal('alert-threshold'),
    checkId: line(120),
    subject: line(300),
    source: RuleSource,
    series: CheckSeries,
    observations: ObservationRule,
    persistenceFrom: z.literal('alert-config'),
    // The adjusted check, on the stage that tests it: the measures and the series, and the
    // records the derivation reads. The adjusted condition and its persistence are derived in
    // code from the comparison of the current check's pages against the real incidents and the
    // tenant's opening hours (R-F19); a threshold, a condition or a number is never a run value
    // in the config. `calendar` names the calendar the derivation reads.
    adjusted: z.strictObject({
      measures: z.array(z.strictObject({field: line(120), label: line(200), type: z.enum(FIELD_TYPES), unit: line(40).optional(), recordField: line(120)})).min(1).max(20),
      series: CheckSeries,
      calendar: z.literal('business-calendar'),
    }).optional(),
  }),
  // A13 "Rehearse peak renewal volume" and A06 "Maintain replay cases": a check replayed over
  // runs recorded for their own reasons. The check's configuration is its own record; each
  // observation's measures and truth are read from its own run record, never from where the check
  // fired. A time series replays a rehearsal hour by hour; a series of cases replays a set of
  // cases one at a time.
  z.strictObject({
    kind: z.literal('recorded-replay'),
    checkId: line(120),
    subject: line(300),
    source: RuleSource,
    series: CheckSeries,
    observations: z.strictObject({
      measures: z.array(z.strictObject({field: line(120), label: line(200), type: z.enum(FIELD_TYPES), unit: line(40).optional(), recordField: line(120)})).min(1).max(20),
      collection: z.literal('check-runs'),
      // The run's own fields: the key it is replayed under, the instant it was observed (null for
      // a case), and what really happened then.
      keyField: line(120),
      atField: line(120),
      truthField: line(120),
    }),
    persistenceFrom: z.literal('check-config'),
  }),
  // N07 "Find structural errors in the commercial model" (wave 2, W4): the error rows an earlier
  // screen carried, watched in the next period. The population is the carried rows' own records;
  // each observation is the next period's row for one of them, and the check fires where the same
  // exception is back with no record showing the fix is already approved. It stays quiet where a
  // record shows the fix — a vacant seat with a hire already approved — and where the exception is
  // gone. The truth of each observation is the run's own label; it judges the check and never
  // words a finding.
  z.strictObject({
    kind: z.literal('carried-recurrence'),
    checkId: line(120),
    subject: line(300),
    source: RuleSource,
    population: CarriedPopulation,
    series: CheckSeries,
    observations: z.strictObject({
      measures: z.array(z.strictObject({field: line(120), label: line(200), type: z.enum(FIELD_TYPES), unit: line(40).optional(), recordField: line(120)})).min(1).max(20),
      collection: z.literal('check-runs'),
      // The run's own fields: the key it is replayed under, the instant the period closed, and
      // what really happened then.
      keyField: line(120),
      atField: line(120),
      truthField: line(120),
      // The record that shows the fix is already approved: the measure whose value names it, the
      // object it is a record of, and the field and values that show the fix (review 3 and 4). The
      // monitor reads exactly that record and evaluates the field, so an id alone never quiets the
      // check and a record that holds none of these values leaves it firing.
      fix: z.strictObject({field: line(120), object: line(120), recordField: line(120), values: z.array(Scalar).min(1).max(6)}),
    }),
    persistenceFrom: z.literal('check-config'),
  }),
  // A07 "Verify that a queue earns its place" (wave 2, W4): the feed an investigation settled,
  // replayed over the feed's own history. The feed is a parameter part, exactly one record, and it
  // keys the population: the runs recorded against it. The check fires where the queue fails to
  // earn its place and stays quiet on the weeks a record makes expected. Which branch the review
  // takes follows from the investigation's own records, which tell a delivery fault from an
  // irrelevant signal — never from a placed decision.
  z.strictObject({
    kind: z.literal('carried-feed-replay'),
    checkId: line(120),
    subject: line(300),
    source: RuleSource,
    parameter: CarriedParameter,
    series: CheckSeries,
    observations: z.strictObject({
      measures: z.array(z.strictObject({field: line(120), label: line(200), type: z.enum(FIELD_TYPES), unit: line(40).optional(), recordField: line(120)})).min(1).max(20),
      collection: z.literal('check-runs'),
      keyField: line(120),
      atField: line(120),
      truthField: line(120),
    }),
    // The branch the review records: the investigation stage that told the two apart, and the
    // steps its records place a delivery fault and an irrelevant signal at.
    branch: z.strictObject({from: z.string().regex(/^s\d+$/), deliveryFault: line(120), irrelevant: line(120)}),
    persistenceFrom: z.literal('check-config'),
  }),
]);
export type MonitorPolicy = z.infer<typeof MonitorPolicy>;

// Where a communication's facts come from: code writes each fact's words from its record, or an
// extraction reads them; either way the fact cites the record. A generative model never settles
// a fact.
export const FactSource = z.strictObject({
  factId: line(120),
  from: z.discriminatedUnion('kind', [
    // A record: its words, and the fields its value must hold when a collection has several
    // records a request names at once (T17's working records), so each fact reads exactly one.
    z.strictObject({kind: z.literal('record'), collection: line(120), idField: line(120), wordsField: line(120), where: z.array(z.strictObject({field: line(120), value: Scalar})).min(1).max(6).optional()}),
    z.strictObject({kind: z.literal('ruling'), collection: z.enum(['rulings', 'signed-definitions', 'field-definitions']), wordsField: line(120)}),
    z.strictObject({kind: z.literal('material'), titleContains: line(120), readBy: z.enum(['code', 'extraction'])}),
  ]),
});
export type FactSource = z.infer<typeof FactSource>;

// A draft: its audience, its purpose, and — for a variant — the one difference worth testing
// between it and the draft it varies. `generation` is the only model call a draft makes; every
// number it states must be in a fact it cites, and the runtime rewrites or withholds a sentence
// that states a number its cited facts do not.
export const DraftRule = z.strictObject({
  draftId: line(120),
  audience: z.array(line(120)).min(1).max(12),
  purpose: z.enum(['handoff', 'message', 'post', 'brief']),
  // The settled facts this draft's sentences rest on, in order. Code writes one sentence per
  // cited fact from the fact's own words, so every number is in a fact the sentence cites; a
  // generative model may write the words instead, and the runtime holds them to the same rule.
  cites: z.array(line(120)).min(1).max(20),
  variantOf: line(120).optional(),
  // The single difference this variant tests, in the partner's words (E06). Named only on a
  // variant, so the pair differs in exactly one stated way.
  difference: line(300).optional(),
  maxSentences: z.number().int().min(1).max(40),
  // How many times the runtime may ask the model to rewrite a sentence that states an unmet
  // number. Bounded so a bad draft cannot loop; each retry is recorded on the stream.
  maxRewrites: z.number().int().min(0).max(5),
  // R-F15: the model writes sentences only. Code writes the title from this fact's record field
  // (a record's subject, or a field the policy names), so no title says what its records do not.
  titleFrom: z.strictObject({factId: line(120), field: line(120)}),
  // The audience is read from a record rather than a role string: the channel the reps' questions
  // are in (N09). Absent means the draft's declared audience.
  audienceFrom: z.strictObject({kind: z.literal('channel-of-later-cases')}).optional(),
  // R-F25: a draft the investigation already holds is written by code, sentence by sentence, from
  // the one fact it cites, rather than generated. Absent means the generative model writes it.
  writtenBy: z.enum(['generation', 'code']).optional(),
}).superRefine((draft, ctx) => {
  if ((draft.variantOf !== undefined) !== (draft.difference !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['difference'], message: 'A variant names the one difference it tests, and a draft that is not a variant names none.'});
  }
  if (draft.writtenBy === 'code' && draft.cites.length !== 1) {
    ctx.addIssue({code: 'custom', path: ['cites'], message: 'A code-written draft is written from one fact: the record that holds it.'});
  }
  if (!draft.cites.includes(draft.titleFrom.factId)) {
    ctx.addIssue({code: 'custom', path: ['titleFrom', 'factId'], message: 'A draft writes its title from a fact it cites, so the title is held to the same facts as its sentences.'});
  }
});
export type DraftRule = z.infer<typeof DraftRule>;

// What a communicate stage does, one kind per communicate job.
export const CommunicatePolicy = z.discriminatedUnion('kind', [
  // T17 "Hand an investigation to another operator": package the claim, records, current draft,
  // test results, open questions and next permitted action, and mark sandbox against live.
  z.strictObject({
    kind: z.literal('handoff-package'),
    facts: z.array(FactSource).min(1).max(50),
    recordsFrom: z.literal('investigation-working'),
    testsFrom: z.literal('test-results'),
    drafts: z.array(DraftRule).min(1).max(3),
  }),
  // E06 "Draft a message and a useful variant": use the inclusion reason, actual call language
  // and prior replies to choose an angle, and state the single difference worth testing.
  z.strictObject({
    kind: z.literal('message-variant'),
    facts: z.array(FactSource).min(1).max(50),
    reasonsFrom: z.literal('cohort-memberships'),
    callsFrom: z.literal('call-recordings'),
    repliesFrom: z.literal('activities'),
    drafts: z.array(DraftRule).min(2).max(2),
  }),
  // N09 "Publish a ruling where reps work": translate the ruling into short language and
  // examples, and read whether later cases received consistent answers from the records.
  z.strictObject({
    kind: z.literal('ruling-post'),
    facts: z.array(FactSource).min(1).max(50),
    // The ruling this post states, and its worked examples's draft. The teaching rule lives on
    // the job's define policy (ADR 0013, round 2).
    drafts: z.array(DraftRule).min(1).max(2),
    // Carry the job's own worked examples: one settled fact per case the define stage classified,
    // citing the case's record, so a note that teaches the examples actually holds them (M-F5,
    // R-F2). The ids are the cases' own, so nothing is planted in the config.
    carryCases: z.strictObject({from: z.literal('define-stage')}).optional(),
    // The channel to publish in, read from the record of the channel the reps' questions are in
    // (R-F2), never a role string.
    channelFrom: z.literal('later-cases').optional(),
  }),
  // M07 "Clear questions in office hours": work each question the field raised in the session,
  // distinguish an answerable question from one needing an owner decision, and write the session
  // note. The questions are the messages in the channel the request's material names; each is
  // settled as a fact citing the question and the answer it received, and the note cites them.
  z.strictObject({
    kind: z.literal('office-hours'),
    facts: z.array(FactSource).min(1).max(50),
    questionsFrom: z.strictObject({collection: z.literal('session-questions'), sessionFrom: z.literal('material')}),
    drafts: z.array(DraftRule).min(1).max(3),
  }),
  // E05 "Prove a buying signal works on the phone" (wave 2, W4): the examples a rep sees are the
  // source records an investigation's cause cites — the events, filings, job postings and source
  // pages that make the signal real, and the one that makes a negative example. Each carried
  // record is one example's fact, so the draft rests on the records themselves and never on a
  // restatement of them.
  z.strictObject({
    kind: z.literal('carried-examples'),
    facts: z.array(FactSource).min(1).max(50),
    examples: z.strictObject({kind: z.literal('carried'), part: Id, object: line(120), wordsField: line(120)}),
    drafts: z.array(DraftRule).min(1).max(3),
  }),
  // M06 "Keep a handoff rule usable" (wave 2, W4): the post carries the worked examples the job's
  // define stage classified and this stage took from it, one settled fact per example, each citing
  // the example's own record.
  z.strictObject({
    kind: z.literal('carried-cases'),
    facts: z.array(FactSource).min(1).max(50),
    examples: CarriedPopulation,
    drafts: z.array(DraftRule).min(1).max(3),
  }),
]);
export type CommunicatePolicy = z.infer<typeof CommunicatePolicy>;
// -------------------------------------------------------------------------- measure policy

// The collections a measure or plan policy reads, in the tenant's own words. server/tenant/
// model.ts owns the list; the copy here keeps the client contract free of a server import, and
// test/stage-config.test.ts asserts the two agree. Nothing here is a run value: a policy names
// a collection, a column and a rule, and the engine reads the records.
export const MEASURE_OBJECTS = [
  'opportunity', 'activity', 'account', 'lead',
  'finance-close-line', 'published-figure', 'signed-measure',
  'seat', 'ramp-curve', 'requisition', 'capacity-plan', 'capacity-plan-line',
  'build-log', 'region-coverage',
  // Batch D2: the enrichment, campaign, ramp-evidence, option and reporting-booking records.
  'enrichment-run', 'enrichment-contract', 'campaign-membership', 'cohort-attainment', 'decision-option', 'reporting-booking', 'call-recording',
  // Wave 2 (W2): the coverage rules a shared European allocation is read from (N14), and the
  // growth team's experiment briefs (E09).
  'coverage-rule', 'experiment-brief',
] as const;
export const MeasureObject = z.enum(MEASURE_OBJECTS);
export type MeasureObject = z.infer<typeof MeasureObject>;

// The date a figure's records are read as of. Two figures are reconciled as of the same date: a
// figure states the date its read was cut at, and reads only the records on or before it.
export const AsOfRule = z.union([
  z.literal('tenant'),
  // A record whose own date field is the as-of date: the signed measure's reporting date.
  z.strictObject({object: MeasureObject, field: line(120)}),
]);
export type AsOfRule = z.infer<typeof AsOfRule>;

// How a rule joins the request's material to the tenant's records, as the screen engine joins a
// candidate list: the attached table's `key` column holds each row's reference value, matched
// against the record's `match` field. When a row's key matches several records, `select` names a
// second table column and the record field it must equal, so the rule says which record a row is.
// A rule with no table reads the records its `where` clause selects.
export const TableJoin = z.strictObject({
  key: line(120),
  match: line(120),
  select: z.strictObject({column: line(120), field: line(120)}).optional(),
});
export type TableJoin = z.infer<typeof TableJoin>;

// The records one figure is built from. The engine writes one input step per record, each
// citing the record and the field, so the construction rests on the records and recomputes.
export const RecordRule = z.strictObject({
  object: MeasureObject,
  // The numeric field each record's amount is read from; absent for a count.
  amount: line(120).optional(),
  asOf: AsOfRule,
  // The request material the records are joined to by key. Absent reads every record the
  // `where` clause selects.
  table: TableJoin.optional(),
  // The record field the read is cut by: a record whose value is after the as-of date is not read.
  cut: line(120).optional(),
  // Every condition the records must hold to be read (all of them), each a field and the values
  // it may take. Absent reads every record.
  where: z.array(z.strictObject({field: line(120), values: z.array(Scalar).min(1).max(20)})).min(1).max(6).optional(),
  // The field naming the person who owns the record, and the role that settles a difference
  // when the record names none. Read from the records, never written here.
  owner: z.strictObject({field: line(120), role: line(120).optional()}).optional(),
});
export type RecordRule = z.infer<typeof RecordRule>;

// One figure: the records it is built from and how their amounts combine.
export const FigureRule = z.strictObject({
  key: Id,
  label: line(200),
  unit: line(40).optional(),
  records: RecordRule,
  // How the records' amounts combine: summed (the default) or counted.
  combine: z.enum(['sum', 'count']).optional(),
});
export type FigureRule = z.infer<typeof FigureRule>;

// How two figures' records are matched to find each difference. Each difference's amount is
// built as a construction, so the amounts add up to the gap by construction (ADR 0012).
export const ReconcileRule = z.strictObject({
  left: Id,
  right: Id,
  label: line(300),
  // The fields the records are matched on: the left record's field against the right's.
  join: z.array(z.strictObject({left: line(120), right: line(120)})).min(1).max(4),
});
export type ReconcileRule = z.infer<typeof ReconcileRule>;

// How each difference's kind, cause or open question is settled, and who owns it. Code reads the
// records where they state it; only where they do not does the decision model classify among
// the stated kinds. A generative model settles nothing here.
export const DifferenceSideKind = z.enum(['data-error', 'definition', 'movement']);
export type DifferenceSideKind = z.infer<typeof DifferenceSideKind>;

export const DifferenceRule = z.strictObject({
  kinds: z.array(DifferenceSideKind).min(1).max(3),
  // The field on the difference's own record that states its cause, or its open question. A
  // difference the records do not explain is an open question only when the config states one.
  causeField: line(120).optional(),
  questionField: line(120).optional(),
  openQuestion: line(600).optional(),
  // The field on the difference's own record that states its kind, when one does.
  kindField: line(120).optional(),
  // How a difference whose kind no record states is classified: from how its records joined
  // ('join'), from the record ('records'), or by the decision model ('decision').
  classify: z.enum(['join', 'records', 'decision']),
  // The kind the join status gives, when classify is 'join'.
  bySide: z.strictObject({matched: DifferenceSideKind.optional(), leftOnly: DifferenceSideKind.optional(), rightOnly: DifferenceSideKind.optional()}).optional(),
  // Who settles each difference, read from the record as the person holding this role. The
  // config names the role, never a person.
  owners: z.array(z.strictObject({kind: DifferenceSideKind, role: line(120)})).min(1).max(3),
});
export type DifferenceRule = z.infer<typeof DifferenceRule>;

// One difference built from a set of records rather than a join: E08's inflated results. Its
// amount is those records' amounts combined, its question is read from the record where it
// states one, and its owner is the person in the tenant who holds the role.
export const DifferenceSource = z.strictObject({
  differenceId: Id,
  label: line(300),
  // The records that make this difference, read and combined by code.
  records: RecordRule,
  // The field on these records that states the open question, or the cause, and a stated
  // question when no record states one.
  questionField: line(120).optional(),
  causeField: line(120).optional(),
  openQuestion: line(600).optional(),
  // The kind, when the difference is one.
  kind: DifferenceSideKind.optional(),
  // The role whose holder settles it, read from the tenant's users.
  ownerRole: line(120),
});
export type DifferenceSource = z.infer<typeof DifferenceSource>;

// A figure that is the ratio of two other figures: T09's tolerance is the unresolved amount
// over the total, both built from the deal records' inputs and settled as their own figure.
export const RatioRule = z.strictObject({
  key: Id,
  label: line(200),
  unit: line(40).optional(),
  numerator: FigureRule,
  denominator: FigureRule,
  asPercent: z.boolean().optional(),
});
export type RatioRule = z.infer<typeof RatioRule>;

// A signed rule a measure stage reads its own filter from (T13): the record holds the words and
// the typed classes, "stored twice" so a reader sees both. The engine reads each view's filter
// from the class named for it and cites the record in the figure's construction; a config filter
// that selects a different population stops the stage.
export const SignedRuleRef = z.strictObject({
  collection: z.enum(['rulings', 'signed-definitions']),
  // The one record to read is the one whose subject contains this text.
  subjectContains: line(200),
});
export type SignedRuleRef = z.infer<typeof SignedRuleRef>;

// ---------------------------------------------------- wave 2 (W2): carried measure populations
//
// The measure kinds that work on what an earlier stage carried in (ADR 0015), added by batch W2
// after the wave-1 kinds below. Nothing above is changed: a measure's population is the carried
// part its policy names, and each item cites exactly one record of that population's object.

// One figure a W2 measure settles: its key, its label and its unit.
export const FigureKey = z.strictObject({key: Id, label: line(200), unit: line(40).optional()});
export type FigureKey = z.infer<typeof FigureKey>;

// The coverage rules a shared allocation is read from: the territories the request's own table
// names, each rule saying which user covers it. Which rep is shared is read from the rules
// themselves — the one the rules assign to more than one territory — never from a name the
// config states.
export const CoverageRules = z.strictObject({
  object: z.literal('coverage-rule'),
  territoryField: line(120),
  userField: line(120),
  table: TableJoin,
});
export type CoverageRules = z.infer<typeof CoverageRules>;

// The staffing pool behind an allocation: the seats of the users the coverage rules name, and
// the quota field each territory's capacity is read from.
export const StaffPool = z.strictObject({
  object: z.literal('seat'),
  userField: line(120),
  quotaField: line(120),
});
export type StaffPool = z.infer<typeof StaffPool>;

// What a W2 measure kind settles where its records state no cause: the question its owner
// answers, and the role whose holder owns it.
export const OwnedDifference = z.strictObject({
  differenceId: Id,
  label: line(300),
  kind: DifferenceSideKind,
  cause: line(600).optional(),
  openQuestion: line(600).optional(),
  ownerRole: line(120),
});
export type OwnedDifference = z.infer<typeof OwnedDifference>;

// E02 "Build an economically usable cohort": the cost of reaching the final eligible population
// over every enriched row the screen settled. The enrichment spent on rows that were not
// admitted is part of that cost, so the construction carries both parts and each item cites
// exactly one enrichment record. The provider's billed amount is the other side of the
// reconciliation; the credits the contract commits and the cohort never used are the difference
// its owner settles.
export const CohortCostPolicy = z.strictObject({
  kind: z.literal('cohort-cost'),
  enriched: CarriedPopulation,
  admitted: CarriedPopulation,
  costField: line(120),
  contract: z.strictObject({
    object: MeasureObject,
    committedField: line(120),
    usedField: line(120),
    unitCostField: line(120),
    table: TableJoin,
    owner: z.strictObject({field: line(120), role: line(120)}),
  }),
  figures: z.strictObject({
    cohortCost: FigureKey,
    admittedCost: FigureKey,
    discardedCost: FigureKey,
    costPerAdmitted: FigureKey,
    billed: FigureKey,
  }),
  difference: OwnedDifference,
});
export type CohortCostPolicy = z.infer<typeof CohortCostPolicy>;

// E16 "Recover unworked accounts before buying another list": the effort and the spend that went
// into the carried rows, before a replacement list is bought. The untouched eligible rows are
// the usable work; the spend on rows that were touched is not, because the channel owner decides
// whether they may be contacted again — so that spend is the difference they own.
export const RecoveryEffortPolicy = z.strictObject({
  kind: z.literal('recovery-effort'),
  usable: CarriedPopulation,
  touched: CarriedPopulation,
  effort: z.strictObject({object: MeasureObject, accountField: line(120)}),
  spend: z.strictObject({object: MeasureObject, accountField: line(120), costField: line(120)}),
  replacement: z.strictObject({object: MeasureObject, creditsField: line(120), unitCostField: line(120), table: TableJoin}),
  figures: z.strictObject({
    effort: FigureKey,
    spend: FigureKey,
    eligibleSpend: FigureKey,
    replacementCost: FigureKey,
  }),
  difference: OwnedDifference,
});
export type RecoveryEffortPolicy = z.infer<typeof RecoveryEffortPolicy>;

// N14 "Coordinate shared European coverage" (measure stage): the total of the carried plan
// steps against the shared staffing pool counted once. A person counted as dedicated capacity in
// two territories is the difference, and the regional lead owns it.
export const AllocationTotalPolicy = z.strictObject({
  kind: z.literal('allocation-total'),
  allocation: CarriedPopulation,
  rule: z.strictObject({territoryField: line(120), userField: line(120)}),
  pool: StaffPool,
  // The capacity plan the allocation is reconciled to; its approver is the regional lead who
  // owns the double count.
  plan: z.strictObject({object: MeasureObject, approverField: line(120), role: line(120), table: TableJoin}),
  figures: z.strictObject({planTotal: FigureKey, poolTotal: FigureKey}),
  difference: OwnedDifference,
});
export type AllocationTotalPolicy = z.infer<typeof AllocationTotalPolicy>;

// E09 "Decide whether the play deserves another cohort": the play's target-fit conversations,
// the meetings it booked and the meetings that were held, against the spend behind it. A meeting
// booked and not held is the difference, and the rep who booked it owns it. Every record below is
// scoped to the accounts the request's own export names, so the play is never "everything".
export const PlayResultsPolicy = z.strictObject({
  kind: z.literal('play-results'),
  // The play's accounts, named by the request's own export (its `account` column holds each
  // account's id), matched against the records' own account field.
  accounts: TableJoin,
  // The conversations the play ran: the calls recorded against its accounts.
  calls: z.strictObject({object: MeasureObject, accountField: line(120), typeField: line(120), typeValue: Scalar}),
  // The meetings the reps booked, and the recordings that show which of them were held.
  bookings: z.strictObject({object: MeasureObject, accountField: line(120), typeField: line(120), typeValue: Scalar, ownerField: line(120)}),
  held: z.strictObject({object: MeasureObject, accountField: line(120)}),
  // The spend behind the play.
  spend: z.strictObject({object: MeasureObject, accountField: line(120), costField: line(120)}),
  figures: z.strictObject({
    conversations: FigureKey,
    booked: FigureKey,
    held: FigureKey,
    spend: FigureKey,
    costPerMeeting: FigureKey,
  }),
  difference: OwnedDifference,
});
export type PlayResultsPolicy = z.infer<typeof PlayResultsPolicy>;

// What a measure stage does, one kind per measure job, named and shaped from the design
// partner's "Work and evidence". The engine builds every figure, reconciliation and difference
// from the records in code (ADR 0012); no model settles a number.
export const MeasurePolicy = z.discriminatedUnion('kind', [
  // N05 "Reconcile the operating book to Finance close": both books as of one date, each
  // difference classified as a data error, a definition disagreement or real movement, and who
  // can settle it read from the records.
  z.strictObject({
    kind: z.literal('operating-book'),
    asOf: AsOfRule,
    left: FigureRule,
    right: FigureRule,
    // The signed rule each side's filter comes from, when the job's words require one.
    rule: SignedRuleRef.optional(),
    classes: z.strictObject({left: Id, right: Id}).optional(),
    reconcile: ReconcileRule,
    differences: DifferenceRule,
  }),
  // N02 "Check the number on a leadership slide": reproduce the published number through its
  // source query, and where a difference stands, quantify it against the signed measure. The
  // difference between the two definitions is built from the population the slide's definition
  // names and the signed measure's does not (its `definition`), so it is a cause, not a plug.
  z.strictObject({
    kind: z.literal('published-figure'),
    published: FigureRule,
    recomputed: FigureRule,
    // The signed measure the published figure is compared with: its object and amount field.
    signedMeasure: z.strictObject({object: line(120), field: line(120)}),
    // The population the published definition names and the signed measure does not: the
    // records that make the difference. Its construction is the difference's construction.
    definition: FigureRule,
    // The branch labels the fields-recorded criterion writes.
    branches: z.strictObject({reproducible: line(200), quantified: line(200)}),
    differences: DifferenceRule,
  }),
  // T09 "Defend a number before close": the operational total, the settled part of it, the
  // unresolved deals a human decision could change, and the tolerance they imply.
  z.strictObject({
    kind: z.literal('operational-total'),
    total: FigureRule,
    // The settled part of the book: the right side of the reconciliation.
    settled: FigureRule,
    // The deals a human decision could change: open, at a stage before close.
    unresolved: FigureRule,
    // The tolerance: the unresolved amount over the total, a figure of its own.
    tolerance: RatioRule,
    reconcile: ReconcileRule,
    differences: DifferenceRule,
  }),
  // E08 "Measure the cohort honestly": the denominator, the negative cases and the uncertain
  // attribution, each recomputing from the cohort's build logs, activity and CRM records, and
  // the count the sequencer reports reconciled to the honest count.
  z.strictObject({
    kind: z.literal('cohort-scorecard'),
    denominator: FigureRule,
    negativeCases: FigureRule,
    uncertainAttribution: FigureRule,
    // The count the sequencer reports, and the honest count, reconciled.
    reported: FigureRule,
    honest: FigureRule,
    reconcile: ReconcileRule,
    // The results counted as more than they are: automatic replies, meetings booked but not
    // held, and opportunities already in play.
    differences: z.array(DifferenceSource).min(1).max(8),
    // How code tells a human reply from an automatic one: the fields that record it.
    replies: z.strictObject({human: z.array(line(120)).min(1).max(4), automatic: z.array(line(120)).min(1).max(4)}),
    // How code tells a meeting booked from one held.
    meetings: z.strictObject({booked: z.array(line(120)).min(1).max(4), held: z.array(line(120)).min(1).max(4)}),
    // Where code sees a deal was already in play before the outreach: the opportunity's own
    // creation field, read against the activity's date.
    inPlay: z.strictObject({object: z.literal('opportunity'), createdAtField: line(120), before: line(120)}),
  }),
  // N10 "Rebuild coverage after a reorg" (measure stage): month-by-month capacity from seats,
  // quotas, start dates, vacancies and requisition status, reconciled to the approved plan.
  z.strictObject({
    kind: z.literal('capacity-model'),
    model: FigureRule,
    approved: FigureRule,
    reconcile: ReconcileRule,
    differences: DifferenceRule,
    // The seat fields that say whether a seat counts: its status, its occupancy and its
    // requisition. An assigned seat that is not occupied does not count.
    seats: z.strictObject({status: line(120), occupied: line(120), requisition: line(120)}),
  }),
  // T13 "Align operational and financial definitions" (measure stage): the two views of the same
  // sample, each a figure built from its own records. The reconciliation and the differences come
  // in the next stage, so the sample's figures stand as their own construction first.
  z.strictObject({
    kind: z.literal('view-figures'),
    // The signed rule the views' filters come from, when the job's words require one.
    rule: SignedRuleRef.optional(),
    views: z.array(z.strictObject({classId: Id.optional(), rule: FigureRule})).min(2).max(4),
  }),
  // A12 "Check enrichment match quality and cost": the volume of enrichment runs, the ones the
  // provider matched, the ones that matched reliably, and the provider's cost. A match is reliable
  // when the key it matched on names exactly one account in the tenant; the rest are the false
  // matches a difference is built from.
  z.strictObject({
    kind: z.literal('enrichment-quality'),
    // The runs the request names, joined to its cohort by the table's key.
    runs: RecordRule,
    matchedField: line(120),
    matchKeyField: line(120),
    // The accounts whose own domain decides whether a matched key names one unit or several.
    accounts: z.strictObject({object: z.literal('account'), domainField: line(120)}),
    // The provider's contract usage, and the fields its cost is built from.
    contracts: RecordRule,
    usedCreditsField: line(120),
    unitCostField: line(120),
    figures: z.strictObject({
      volume: z.strictObject({key: Id, label: line(200)}),
      matched: z.strictObject({key: Id, label: line(200)}),
      reliable: z.strictObject({key: Id, label: line(200)}),
      cost: z.strictObject({key: Id, label: line(200), unit: line(40).optional()}),
    }),
    // The false matches the reconciliation explains, and who settles them.
    differenceId: Id,
    differences: DifferenceRule,
  }),
  // E13 "Stop paying for enrichment that earns nothing" (first measure stage): the spend
  // attributed to a cohort against the spend on accounts that can use it, and the cost per usable
  // account. A run is usable when its account is not excluded; the abandoned refreshes and the
  // runs that added no coverage are the differences the reconciliation is built from.
  z.strictObject({
    kind: z.literal('enrichment-spend'),
    runs: RecordRule,
    costField: line(120),
    usedAtField: line(120),
    addedFieldsField: line(120),
    // The account fields that decide whether a spend was usable: the statuses that exclude an
    // account, and the field that says it asked not to be contacted.
    accounts: z.strictObject({
      object: z.literal('account'),
      statusField: line(120),
      excludedStatuses: z.array(Scalar).min(1).max(4),
      doNotContactField: line(120),
    }),
    figures: z.strictObject({
      spend: z.strictObject({key: Id, label: line(200), unit: line(40).optional()}),
      usableSpend: z.strictObject({key: Id, label: line(200), unit: line(40).optional()}),
      usable: z.strictObject({key: Id, label: line(200)}),
      costPerUsable: z.strictObject({key: Id, label: line(200), unit: line(40).optional()}),
    }),
    // The spend that earned nothing, split by the condition code reads on the runs.
    differences: z.array(z.strictObject({
      differenceId: Id,
      label: line(300),
      kind: DifferenceSideKind.optional(),
      condition: z.enum(['abandoned-refresh', 'low-coverage', 'excluded-account']),
      cause: line(600).optional(),
      openQuestion: line(600).optional(),
      ownerRole: line(120),
    })).min(1).max(4),
  }),
  // T04 "Establish what a campaign contributed" (first measure stage): the pipeline of the
  // campaign's accounts against the part of it the campaign can honestly claim. A deal is not
  // sourced when the relationship predates the campaign, the account is already a customer, or
  // the source is missing or defaulted; each of those is a difference.
  z.strictObject({
    kind: z.literal('campaign-contribution'),
    campaign: z.strictObject({
      object: z.literal('campaign-membership'),
      campaignField: line(120),
      accountField: line(120),
      // The field that holds when the account was enrolled: a deal created before it is a
      // relationship that predates the campaign.
      enrolledField: line(120),
      table: TableJoin,
    }),
    opportunity: z.strictObject({
      object: z.literal('opportunity'),
      amountField: line(120),
      accountField: line(120),
      sourceField: line(120),
      createdAtField: line(120),
      // The field naming the person a difference on this deal is owned by.
      ownerField: line(120),
    }),
    accounts: z.strictObject({object: z.literal('account'), statusField: line(120), customerValues: z.array(Scalar).min(1).max(4)}),
    // The calls on the campaign's accounts: a call before the enrolment is a relationship that
    // predates the campaign even when the deal was created after it.
    calls: z.strictObject({object: z.literal('call-recording'), accountField: line(120), occurredAtField: line(120)}),
    // The deal sources that mean the campaign is what sourced the deal. A reported deal that is
    // not prior, not a customer's and not defaulted must carry one of these, or the stage stops.
    origins: z.array(Scalar).min(1).max(8),
    // The deal sources that are missing or defaulted: a deal carrying one is not campaign-sourced.
    defaultedSources: z.array(Scalar).min(1).max(8),
    figures: z.strictObject({
      reported: z.strictObject({key: Id, label: line(200), unit: line(40).optional()}),
      defensible: z.strictObject({key: Id, label: line(200), unit: line(40).optional()}),
    }),
    differences: z.array(z.strictObject({
      differenceId: Id,
      label: line(300),
      kind: DifferenceSideKind.optional(),
      condition: z.enum(['prior-relationship', 'customer-registration', 'missing-source']),
      cause: line(600).optional(),
      openQuestion: line(600).optional(),
      ownerRole: line(120),
    })).min(1).max(4),
  }),
  CohortCostPolicy,
  RecoveryEffortPolicy,
  AllocationTotalPolicy,
  PlayResultsPolicy,
]);
export type MeasurePolicy = z.infer<typeof MeasurePolicy>;

// ----------------------------------------------------------------------------- plan policy

// One leaf of a plan's construction: a value read from the records, or a stated constant the
// records do not hold (such as a month's place in the year).
export const PlanInput = z.strictObject({
  stepId: Id,
  label: line(300),
  // Where the baseline and the scenario take their value: the records, a constant, or the
  // request's own words. A constant is the same in both cases.
  baseline: z.enum(['records', 'constant', 'request']),
  scenario: z.enum(['records', 'constant', 'request']),
  // For a value read from the records: the collection and the field, and the rule that selects
  // the record (never a run's record id). The request names the record where only a person
  // knows which one, as A11 takes its field from the request. `table` joins the request's
  // material to the records by key, as a RecordRule does.
  from: z.strictObject({object: MeasureObject, field: line(120), table: TableJoin.optional(), where: z.array(z.strictObject({field: line(120), values: z.array(Scalar).min(1).max(20)})).min(1).max(6).optional()}).optional(),
  // For a constant: the stated number.
  value: z.number().finite().optional(),
  unit: line(40).optional(),
});
export type PlanInput = z.infer<typeof PlanInput>;

// A table a lookup step reads: the named ramp curve, read at a whole-number place, held to the
// table's ends so a ramp starts at its first value and stays at its last.
export const PlanTable = z.strictObject({
  tableId: Id,
  label: line(200),
  // The records the table comes from, or its stated values. `table` joins the request's material
  // to the record by key, so a table read is scoped by the job like any other read.
  from: z.strictObject({object: MeasureObject, field: line(120), table: TableJoin.optional()}).optional(),
  values: z.array(z.number().finite()).min(1).max(120).optional(),
}).superRefine((table, ctx) => {
  if ((table.from === undefined) === (table.values === undefined)) {
    ctx.addIssue({code: 'custom', path: ['values'], message: 'A plan table states its values or reads them from the records, not both.'});
  }
});
export type PlanTable = z.infer<typeof PlanTable>;

// One series a plan shows, by period: which step each period's point reads.
export const PlanSeries = z.strictObject({
  seriesId: Id,
  label: line(200),
  unit: line(40).optional(),
  points: z.array(z.strictObject({period: line(60), stepId: Id})).min(1).max(120),
});
export type PlanSeries = z.infer<typeof PlanSeries>;

// What a plan stage does, one kind per plan job, named and shaped from the design partner's
// "Work and evidence". The engine evaluates the construction for both cases and writes the gap
// in code (ADR 0012); no model settles a value. Each kind names its own inputs and the ramp
// table, so the engine knows which input a period's capacity reads.
// -------------------------------------------------------- wave 2 (W2): carried plan inputs

// A plan input that takes a carried part instead of the records: the part's count, the sum of
// its values, or one carried figure by its key. Its step cites the carried items' own receipts,
// so the number recomputes from the records the stream shows (ADR 0015).
export const CarriedPlanInput = z.strictObject({
  stepId: Id,
  label: line(300),
  // The carried part this input reads.
  part: Id,
  take: z.enum(['count', 'sum', 'figure']),
  // For take 'figure': the carried figure's key.
  key: Id.optional(),
  unit: line(40).optional(),
}).superRefine((input, ctx) => {
  if (input.take === 'figure' && input.key === undefined) {
    ctx.addIssue({code: 'custom', path: ['key'], message: 'A carried figure input names the figure key it reads.'});
  }
  if (input.take !== 'figure' && input.key !== undefined) {
    ctx.addIssue({code: 'custom', path: ['key'], message: 'Only a carried figure input names a key.'});
  }
});
export type CarriedPlanInput = z.infer<typeof CarriedPlanInput>;

// E01 "Translate a growth idea into a testable audience": the scoped test over the audience the
// screen admitted. The audience is the count of the carried admitted rows; the rate the test is
// planned on and the bar that would disprove the idea come from the records. The falsifier is
// the gap between the two cases, built as a step of the construction (ADR 0012).
export const ScopedTestPolicy = z.strictObject({
  kind: z.literal('scoped-test'),
  audience: CarriedPlanInput,
  rate: PlanInput,
  bar: PlanInput,
  series: z.array(PlanSeries).min(1).max(20),
  change: z.strictObject({stepId: Id, criterion: Id}),
});
export type ScopedTestPolicy = z.infer<typeof ScopedTestPolicy>;

// E14 "Triage competing requests for more accounts": what runs and what waits, counted from the
// carried asks, against the capacity and the allowance the records hold. The allowance's own
// record names who authorizes an override, so the plan's input names them from it.
export const TriagePlanPolicy = z.strictObject({
  kind: z.literal('triage-plan'),
  runs: CarriedPlanInput,
  waits: CarriedPlanInput,
  capacity: PlanInput,
  // The allowance is what the contract has left: the credits it commits less the credits the
  // cohort has already used. Each is its own input, citing the contract field it reads, and the
  // allowance is the difference between them rather than a number the engine places.
  allowance: z.strictObject({stepId: Id, label: line(300)}),
  committed: PlanInput,
  used: PlanInput,
  // The record that names who authorizes an override of the allowance: its approver, read by the
  // engine into the allowance input's own label, so no person is named in the config.
  override: z.strictObject({object: MeasureObject, approverField: line(120), role: line(120), table: TableJoin}),
  series: z.array(PlanSeries).min(1).max(20),
  change: z.strictObject({stepId: Id, criterion: Id}),
});
export type TriagePlanPolicy = z.infer<typeof TriagePlanPolicy>;

// E09 "Decide whether the play deserves another cohort": the play's cost per meeting and the
// meetings it held, carried from the measure, against the two bars the records state. The call
// follows from where the gap lands, and the one input a person changes is the cost per meeting.
export const CohortCallPolicy = z.strictObject({
  kind: z.literal('cohort-call'),
  costPerMeeting: CarriedPlanInput,
  held: CarriedPlanInput,
  target: PlanInput,
  stop: PlanInput,
  series: z.array(PlanSeries).min(1).max(20),
  change: z.strictObject({stepId: Id, criterion: Id}),
});
export type CohortCallPolicy = z.infer<typeof CohortCallPolicy>;

// N14 "Coordinate shared European coverage": the allocation each territory is given, built from
// the shared staffing pool and the coverage rules, with the regional lead's answer to how many
// territories the shared rep can cover as the one input a person changes. A rep assigned to two
// territories is counted in both in the baseline; the total counts them once.
export const SharedCoveragePolicy = z.strictObject({
  kind: z.literal('shared-coverage'),
  territories: CoverageRules,
  pool: StaffPool,
  // The lead's answer: the territories the shared rep can actually cover. Its baseline is the
  // count of the coverage rules that assign them, so a reader rebuilds it from the records; the
  // operator's answer moves the scenario case.
  covers: z.strictObject({stepId: Id, label: line(300)}),
  series: z.array(PlanSeries).min(1).max(20),
  change: z.strictObject({stepId: Id, criterion: Id}),
});
export type SharedCoveragePolicy = z.infer<typeof SharedCoveragePolicy>;

export const PlanPolicy = z.discriminatedUnion('kind', [
  // N04 "Model a delayed hire in the meeting": keep the submitted plan fixed, move the start in
  // the scenario, apply the named ramp curve, total each month and quarter, and extend the
  // horizon to tell deferred capacity from lost capacity.
  z.strictObject({
    kind: z.literal('delayed-hire'),
    // The monthly capacity at full ramp, read from the plan's own records.
    quota: PlanInput,
    // The start month: the submitted plan in the baseline, the leader's new month in the
    // scenario (the request names it).
    start: PlanInput,
    // A stated one, so a month's place on the ramp is its months since the start plus one.
    one: PlanInput,
    ramp: PlanTable,
    periods: z.array(line(60)).min(1).max(120),
    series: z.array(PlanSeries).min(1).max(20),
    // The input a person changes, and the criterion that asks for it.
    change: z.strictObject({stepId: Id, criterion: Id}),
  }),
  // N10 "Rebuild coverage after a reorg" (plan stage): uncovered capacity against the approved
  // plan, month by month. Each seat's capacity is its quota times the ramp at its own start, so
  // the rebuild is code's, not a planted line's.
  z.strictObject({
    kind: z.literal('capacity-gap'),
    // The seats the rebuild reads, joined to the request's seat ledger by key. Each seat's quota
    // is `model`'s field.
    model: PlanInput,
    // The approved plan's line for each period, found by the line's own plan status.
    approved: PlanInput,
    ramp: PlanTable,
    // The seat fields that say whether a seat counts, and how its start is placed.
    seats: z.strictObject({status: line(120), occupied: line(120), requisition: line(120)}),
    // The month a vacancy's requisition fills: read from the requisition's own date field, and the
    // assumption a person changes. A seat with a requisition counts from this month; a seat
    // assigned but not occupied counts from no month.
    fill: PlanInput,
    periods: z.array(line(60)).min(1).max(120),
    series: z.array(PlanSeries).min(1).max(20),
    change: z.strictObject({stepId: Id, criterion: Id}),
  }),
  // N11 "Set out the evidence for a ramp assumption" (plan stage): what a rep is assumed to
  // produce in each period, built from the standing quota and the ramp curve, against the prior
  // cohort's observed attainment. The one input a person changes is the quota the assumption rests
  // on, and both cases and the gap recalculate from the same construction.
  z.strictObject({
    kind: z.literal('ramp-assumption'),
    // The standing monthly production at full ramp, read from the plan's own records.
    quota: PlanInput,
    // The prior cohort's observed attainment by tenure month, read from its own record.
    ramp: PlanTable,
    periods: z.array(line(60)).min(1).max(120),
    series: z.array(PlanSeries).min(1).max(20),
    change: z.strictObject({stepId: Id, criterion: Id}),
  }),
  // T12 "Size a strategic coverage or segment decision": each option's absorbable pipeline against
  // the demand it is asked to cover. The absorbable pipeline is the option's pipeline times its win
  // rate, so the win rate decides the gap; cycle time, coverage and usage are read into the
  // construction as inputs so a reader sees what the decision rests on.
  z.strictObject({
    kind: z.literal('option-sizing'),
    options: z.strictObject({
      object: z.literal('decision-option'),
      optionField: line(120),
      periodField: line(120),
      table: TableJoin,
      fields: z.strictObject({
        pipeline: line(120),
        winRate: line(120),
        cycleDays: line(120),
        coverage: line(120),
        usage: line(120),
        demand: line(120),
      }),
    }),
    periods: z.array(line(60)).min(1).max(120),
    series: z.array(PlanSeries).min(1).max(20),
    change: z.strictObject({stepId: Id, criterion: Id}),
  }),
  // M14 "Plan next quarter's frontline coverage": each region's absorbable demand against what
  // it is asked to cover, with the uncovered work and the assumptions visible.
  z.strictObject({
    kind: z.literal('coverage-plan'),
    // Each region's capacity, and the demand it is asked to absorb.
    capacity: PlanInput,
    demand: PlanInput,
    // The record field that names the region, so each region gets its own capacity, demand and gap.
    region: line(120),
    periods: z.array(line(60)).min(1).max(120),
    series: z.array(PlanSeries).min(1).max(20),
    change: z.strictObject({stepId: Id, criterion: Id}),
  }),
  ScopedTestPolicy,
  TriagePlanPolicy,
  CohortCallPolicy,
  SharedCoveragePolicy,
]);
export type PlanPolicy = z.infer<typeof PlanPolicy>;

// --------------------------------------------------------------------- carried parts
//
// A later stage works on what an earlier stage settled (ADR 0015). A stage config declares
// one or more named parts, each taken from one earlier stage of the same job, and the runtime
// resolves each part from the job session's own settled results — never by re-reading the
// records or the stream text. An empty selection stops the job; it is never a carry of nothing.

// What a part takes from an earlier stage's settled result. stream.ts defines the schema so the
// stage.carried operation can name it (ADR 0015); it is re-exported here beside StageCarry.
export {CarryTake};

export const StageCarry = z.strictObject({
  // The part's name; the stage's engine reads its population by it ("targets", "controls", ...).
  as: Id,
  // An earlier stage of the same job, as s<number>.
  from: Id,
  take: CarryTake,
}).superRefine((carry, ctx) => {
  // The order of a job's stages comes from the stage id's number. A stage may only carry from
  // a stage before it; the stage's own id is known on the job's config map (StageConfigs).
  if (!/^s\d+$/.test(carry.from)) {
    ctx.addIssue({code: 'custom', path: ['from'], message: 'A carry names its source stage as s<number>, not ' + carry.from + '.'});
  }
});
export type StageCarry = z.infer<typeof StageCarry>;

// One carried item, as the runtime resolves it and the stage.carried operation records it.
export interface CarriedItem {
  itemId: string;
  value?: ScalarValue;
  // The source's own receipts for the item, whole: source, record, field and excerpt.
  receipts: Receipt[];
}
// A part handed to a stage's engine: its take, its source stage and the items it selected.
export interface CarriedPart {
  as: string;
  from: string;
  take: CarryTake;
  items: CarriedItem[];
}

// ------------------------------------------------------------------------ stage configs

// F3: the records a change criterion names beyond the one asset the change writes. A
// `readback-matches` criterion that says "for the previously affected cohort", "for the first
// resumed batch", "in the real records" or "for the intended records" is met only when the stage
// that checks it has read those records from the sandbox, after the write, and found them to
// agree with the values the write set wrote. Each kind is the rule one job's criterion states;
// the engine reads the records and the written values and decides, in code. No kind carries a
// value: the cohort, the cursor, the region and the version are read from the records.
export const RecordsReadKind = z.discriminatedUnion('kind', [
  // E12: the cohort the refresh builds is named by the refresh's own `field`. Each expected
  // member that has no membership row, or whose row was built before the expected cohort was
  // set, is affected; the refresh re-checks the cohort from the cursor it now holds, in account
  // order, so every affected member must sit at or after that cursor.
  z.strictObject({kind: z.literal('cohort-recheck')}),
  // A09: a writer resumed at its cursor reaches every closed deal of its region from that deal
  // on. The deals closed since it was paused must all be reached, and no deal it had already
  // sent before the pause may be reached again.
  z.strictObject({kind: z.literal('resume-batch')}),
  // M12: the pilot rule is the routing rule that carries the pilot's name. In the region the
  // pilot now holds, every lead the rule matches that arrived since the pilot was last updated
  // is owned by the person the rule assigns, who works in that region.
  z.strictObject({kind: z.literal('pilot-batch')}),
  // E07: the audience the play's `field` names. Each audience member who may be contacted
  // holds an enrollment in the play's sequence, each who may not holds none, and the play
  // reads back active.
  z.strictObject({kind: z.literal('launch-audience')}),
]);
export type RecordsReadKind = z.infer<typeof RecordsReadKind>;

export const RecordsRead = z.strictObject({
  // The criterion this read settles, by its local id (c2): its check is `readback-matches`.
  criterion: Id,
  read: RecordsReadKind,
});
export type RecordsRead = z.infer<typeof RecordsRead>;

export const StageConfig = z.strictObject({
  shape: Shape,
  // Present when the stage runs a screen; absent on a stage that only names the result.
  screen: ScreenPolicy.optional(),
  // Present when the stage runs an investigation.
  investigate: InvestigatePolicy.optional(),
  // Present when the stage makes a change: it previews the write set and its controls, replays
  // it on a copy, gates the exact action, writes it to the local sandbox and reads it back.
  change: ChangePolicy.optional(),
  // Present when the stage reads the records a `readback-matches` criterion names after the
  // write, and compares them with the values written (F3).
  records: RecordsRead.optional(),
  // Present when the stage settles figures and reconciles them (Phase 3, ADR 0012).
  measure: MeasurePolicy.optional(),
  // Present when the stage models a scenario against the plan (Phase 3, ADR 0012).
  plan: PlanPolicy.optional(),
  // Present when the stage states a definition and classifies cases by it (Phase 4). A define
  // policy runs on a define stage, or on the communicate stage of a job that sets a ruling and
  // checks it there (N09).
  define: DefinePolicy.optional(),
  // Present when the stage replays a check (Phase 4).
  monitor: MonitorPolicy.optional(),
  // Present when the stage settles facts and drafts a message (Phase 4).
  communicate: CommunicatePolicy.optional(),
  // The fields a criterion on this stage needs, filled from the records it read or asked of
  // the operator. A stage that only names the result may still fill a field an earlier
  // stage's work established.
  fields: z.array(FieldRule).max(6).optional(),
  // What this stage takes from an earlier stage's settled result, part by part (ADR 0015).
  carry: z.array(StageCarry).min(1).max(4).optional(),
  // What the stage hands over, part by part. Two parts to the same recipients hand over
  // different regions (M14's assumptions and gaps go to the same people).
  handoffs: z.array(HandoffPart).min(1).max(12).optional(),
  // Present when the stage assigns a person and a next action to its job's screen rows (T07).
  exceptions: ScreenExceptions.optional(),
  // Present when the stage decides who contacts the buyer next from an earlier trace (M11).
  nextContact: NextContactPolicy.optional(),
}).superRefine((config, ctx) => {
  const usesExceptions = (config.fields ?? []).some((rule) => rule.fills.some((fill) => fill.from === 'screen-exceptions'));
  if (usesExceptions && !config.exceptions) {
    ctx.addIssue({code: 'custom', path: ['exceptions'], message: 'A field filled from the screen\'s exceptions needs the stage\'s exceptions rule.'});
  }
  if (config.exceptions && config.shape !== 'screen') {
    ctx.addIssue({code: 'custom', path: ['exceptions'], message: 'A ' + config.shape + ' stage has no exceptions rule.'});
  }
  if (config.nextContact && (config.shape !== 'investigate' || config.investigate || config.screen)) {
    ctx.addIssue({code: 'custom', path: ['nextContact'], message: 'A next contact is decided on an investigate stage that runs no trace of its own.'});
  }

  const seen = new Set<string>();
  for (const [index, part] of (config.handoffs ?? []).entries()) {
    const key = recipientsKey(part.recipients) + '\u0000' + part.region;
    if (seen.has(key)) ctx.addIssue({code: 'custom', path: ['handoffs', index, 'region'], message: 'Another part already hands over a ' + part.region + ' to ' + part.recipients.join(', ') + '.'});
    seen.add(key);
  }
  // Part names are unique on a stage: an engine reads its population by the part's name.
  const carried = new Set<string>();
  for (const [index, part] of (config.carry ?? []).entries()) {
    if (carried.has(part.as)) ctx.addIssue({code: 'custom', path: ['carry', index, 'as'], message: 'Part ' + part.as + ' is declared twice; a stage names each part once.'});
    carried.add(part.as);
  }
  // A work step a field names is a step the stage's own trace places, as an off-path step is.
  if (config.investigate && isInvestigateTrace(config.investigate)) {
    const placed = new Set(config.investigate.steps.map((matcher) => matcher.step));
    for (const [ruleIndex, rule] of (config.fields ?? []).entries()) {
      for (const [fillIndex, fill] of rule.fills.entries()) {
        if (fill.from === 'trace-finding' && fill.work !== undefined && !placed.has(fill.work.step)) {
          ctx.addIssue({code: 'custom', path: ['fields', ruleIndex, 'fills', fillIndex, 'work', 'step'], message: 'No step matcher places the work step ' + fill.work.step + '.'});
        }
      }
    }
  }
  if (config.shape === 'screen' && config.investigate) {
    ctx.addIssue({code: 'custom', path: ['investigate'], message: 'A screen stage does not run an investigation.'});
  }
  if (config.shape === 'investigate' && config.screen) {
    ctx.addIssue({code: 'custom', path: ['screen'], message: 'An investigate stage does not run a screen.'});
  }
  if (config.shape !== 'screen' && config.screen) {
    ctx.addIssue({code: 'custom', path: ['screen'], message: 'A ' + config.shape + ' stage has no screen policy.'});
  }
  if (config.shape !== 'investigate' && config.investigate) {
    ctx.addIssue({code: 'custom', path: ['investigate'], message: 'A ' + config.shape + ' stage has no investigate trace.'});
  }
  if (config.shape !== 'change' && config.change) {
    ctx.addIssue({code: 'custom', path: ['change'], message: 'A ' + config.shape + ' stage has no change policy.'});
  }
  if (config.shape !== 'change' && config.records) {
    ctx.addIssue({code: 'custom', path: ['records'], message: 'A ' + config.shape + ' stage reads no records after a write.'});
  }
  if (config.shape !== 'measure' && config.measure) {
    ctx.addIssue({code: 'custom', path: ['measure'], message: 'A ' + config.shape + ' stage has no measure policy.'});
  }
  if (config.shape !== 'plan' && config.plan) {
    ctx.addIssue({code: 'custom', path: ['plan'], message: 'A ' + config.shape + ' stage has no plan policy.'});
  }
  if (config.change && (config.screen || config.investigate)) {
    ctx.addIssue({code: 'custom', path: ['change'], message: 'A change stage runs a change, not a screen or an investigation.'});
  }
}).superRefine((config, ctx) => {
  // Phase 4: the define, monitor and communicate policies are valid only on a stage of their
  // shape. A define policy also runs on the communicate stage of a job that sets a ruling and
  // checks it there (N09, whose stages are both communicate).
  if (config.shape !== 'define' && config.shape !== 'communicate' && config.define) {
    ctx.addIssue({code: 'custom', path: ['define'], message: 'A define policy runs on a define stage, or on the communicate stage of a job that sets a ruling and checks it there.'});
  }
  if (config.shape !== 'monitor' && config.monitor) {
    ctx.addIssue({code: 'custom', path: ['monitor'], message: 'A ' + config.shape + ' stage has no monitor policy.'});
  }
  if (config.shape !== 'communicate' && config.communicate) {
    ctx.addIssue({code: 'custom', path: ['communicate'], message: 'A ' + config.shape + ' stage has no communicate policy.'});
  }
  if (config.define && (config.screen || config.investigate || config.change)) {
    ctx.addIssue({code: 'custom', path: ['define'], message: 'A define stage runs a define, not a screen, an investigation or a change.'});
  }
  if (config.monitor && (config.screen || config.investigate || config.change)) {
    ctx.addIssue({code: 'custom', path: ['monitor'], message: 'A monitor stage runs a monitor, not a screen, an investigation or a change.'});
  }
  if (config.communicate && (config.screen || config.investigate || config.change)) {
    ctx.addIssue({code: 'custom', path: ['communicate'], message: 'A communicate stage runs a communicate, not a screen, an investigation or a change.'});
  }
});
export type StageConfig = z.infer<typeof StageConfig>;

// Keyed by library job id, then by the stage's local id ("T02" -> "s1" -> config).
export const StageConfigs = z.record(z.string().regex(/^[TNMAE]\d{2}$/), z.record(z.string().regex(/^s\d+$/), StageConfig)).superRefine((configs, ctx) => {
  // A part draws on a stage of its own job that opens the part's region: a screen policy fills
  // a ledger, an investigate trace places a timeline, a change policy previews a write set.
  for (const [job, stagesOfJob] of Object.entries(configs)) {
    // A job has one change policy: its stage requests the one gate (review M1).
    const changeStages = Object.entries(stagesOfJob).filter(([, config]) => config.change !== undefined).map(([stageId]) => stageId);
    if (changeStages.length > 1) {
      ctx.addIssue({code: 'custom', path: [job, changeStages[1]!, 'change'], message: job + ' has a change policy on ' + changeStages[0] + ' and ' + changeStages[1] + '; a job has one change policy.'});
    }
    // Wave 2, W1: a job runs one screen that is not the published-list comparison; a later screen
    // stage may run only the comparison kind (M09).
    const screens = Object.entries(stagesOfJob).filter(([, config]) => config.screen !== undefined && !isComparisonPolicy(config.screen));
    if (screens.length > 1) {
      ctx.addIssue({code: 'custom', path: [job, screens[1]![0], 'screen'], message: job + ' has screen policies on ' + screens[0]![0] + ' and ' + screens[1]![0] + '; a job runs one screen, and a later screen is the published-list comparison.'});
    }
    for (const [stageId, config] of Object.entries(stagesOfJob)) {
      // A carry names a stage before this one; the order is the stage id's number (ADR 0015).
      const carryOrder = (id: string): number => Number(id.replace(/^s/, ''));
      for (const [at, part] of (config.carry ?? []).entries()) {
        if (!/^s\d+$/.test(part.from)) continue;
        if (carryOrder(part.from) >= carryOrder(stageId)) {
          ctx.addIssue({code: 'custom', path: [job, stageId, 'carry', at, 'from'], message: job + '.' + stageId + ' carries from ' + part.from + '; a stage carries only from a stage before it.'});
        }
      }
      // A next contact reads the trace of an earlier stage of its own job.
      if (config.nextContact) {
        const source = stagesOfJob[config.nextContact.from];
        if (!source?.investigate || isDiscardReview(source.investigate)) {
          ctx.addIssue({code: 'custom', path: [job, stageId, 'nextContact', 'from'], message: job + '.' + stageId + ' reads the trace of ' + config.nextContact.from + ', which runs no trace.'});
        } else if (Number(config.nextContact.from.replace(/^s/, '')) >= Number(stageId.replace(/^s/, ''))) {
          ctx.addIssue({code: 'custom', path: [job, stageId, 'nextContact', 'from'], message: job + '.' + stageId + ' reads the trace of ' + config.nextContact.from + '; a stage reads only a stage before it.'});
        }
      }
      // The change policy sits on the stage that requests the gate; its readback names a change
      // stage of the same job, at or after this one. (The config's stage order is the library's;
      // test/stage-config.test.ts holds it there.)
      if (config.change) {
        const readback = stagesOfJob[config.change.readback];
        if (!readback) {
          ctx.addIssue({code: 'custom', path: [job, stageId, 'change', 'readback'], message: job + '.' + stageId + ' reads back at ' + config.change.readback + ', which has no configuration.'});
        } else {
          if (readback.shape !== 'change') {
            ctx.addIssue({code: 'custom', path: [job, stageId, 'change', 'readback'], message: 'A readback is a change stage; ' + job + '.' + config.change.readback + ' is a ' + readback.shape + ' stage.'});
          }
          // Order by the stage's number, not the config object's key order.
          const stageNumber = (id: string): number => Number(id.replace(/^s/, ''));
          if (stageNumber(config.change.readback) < stageNumber(stageId)) {
            ctx.addIssue({code: 'custom', path: [job, stageId, 'change', 'readback'], message: 'The readback at ' + job + '.' + config.change.readback + ' comes before the policy at ' + job + '.' + stageId + '.'});
          }
        }
        // The gate stage (ADR 0016): a change stage at or after the policy's stage, at or before the
        // readback stage.
        const gateStage = 'gate' in config.change ? config.change.gate : undefined;
        if (gateStage !== undefined) {
          const gate = stagesOfJob[gateStage];
          const stageNumber = (id: string): number => Number(id.replace(/^s/, ''));
          if (!gate) {
            ctx.addIssue({code: 'custom', path: [job, stageId, 'change', 'gate'], message: job + '.' + stageId + ' gates at ' + gateStage + ', which has no configuration.'});
          } else {
            if (gate.shape !== 'change') {
              ctx.addIssue({code: 'custom', path: [job, stageId, 'change', 'gate'], message: 'A gate is requested in a change stage; ' + job + '.' + gateStage + ' is a ' + gate.shape + ' stage.'});
            }
            if (stageNumber(gateStage) < stageNumber(stageId)) {
              ctx.addIssue({code: 'custom', path: [job, stageId, 'change', 'gate'], message: 'The gate at ' + job + '.' + gateStage + ' comes before the policy at ' + job + '.' + stageId + '.'});
            }
            if (stageNumber(config.change.readback) < stageNumber(gateStage)) {
              ctx.addIssue({code: 'custom', path: [job, stageId, 'change', 'readback'], message: 'The readback at ' + job + '.' + config.change.readback + ' comes before the gate at ' + job + '.' + gateStage + '.'});
            }
          }
        }
      }
      // A records read follows a write: the job has a change policy, and this stage is at or after
      // the stage that reads the write back.
      if (config.records) {
        const policy = Object.values(stagesOfJob).find((candidate) => candidate.change !== undefined)?.change;
        const stageNumber = (id: string): number => Number(id.replace(/^s/, ''));
        if (!policy) {
          ctx.addIssue({code: 'custom', path: [job, stageId, 'records'], message: job + '.' + stageId + ' reads records after a write, and ' + job + ' has no change policy.'});
        } else if (stageNumber(stageId) < stageNumber(policy.readback)) {
          ctx.addIssue({code: 'custom', path: [job, stageId, 'records'], message: job + '.' + stageId + ' reads records before the write is read back at ' + policy.readback + '.'});
        }
      }
      (config.handoffs ?? []).forEach((part, at) => {
        const from = stagesOfJob[part.from];
        // The region a part hands over comes from a stage whose policy opens that region.
        const opener: Record<(typeof part.region), {policy: 'screen' | 'investigate' | 'change' | 'measure' | 'plan' | 'define' | 'monitor' | 'communicate'; source: string}> = {
          ledger: {policy: 'screen', source: 'a screen policy'},
          timeline: {policy: 'investigate', source: 'an investigate trace'},
          'write-set': {policy: 'change', source: 'a change policy'},
          figure: {policy: 'measure', source: 'a measure policy'},
          reconciliation: {policy: 'measure', source: 'a measure policy'},
          'scenario-inputs': {policy: 'plan', source: 'a plan policy'},
          'scenario-series': {policy: 'plan', source: 'a plan policy'},
          gap: {policy: 'plan', source: 'a plan policy'},
          definition: {policy: 'define', source: 'a define policy'},
          cases: {policy: 'define', source: 'a define policy'},
          'teaching-check': {policy: 'define', source: 'a define policy'},
          // N03's ruling terms and T03's consumers are opened by the define engine from the
          // records, so the stage that hands them over carries the define policy that made them.
          table: {policy: 'define', source: 'a define policy'},
          consumers: {policy: 'define', source: 'a define policy'},
          check: {policy: 'monitor', source: 'a monitor policy'},
          'alert-history': {policy: 'monitor', source: 'a monitor policy'},
          brief: {policy: 'communicate', source: 'a communicate policy'},
          draft: {policy: 'communicate', source: 'a communicate policy'},
        };
        const openerFor = opener[part.region];
        // A change stage opens a write-set region when its own stage requests the gate, and a table
        // of the assets it reads when the gate is in a later stage (ADR 0016); the runtime opens
        // nothing else for a hand-off to read.
        const gate = from?.change && 'gate' in from.change ? from.change.gate : undefined;
        const gateLater = gate !== undefined && gate !== part.from;
        let opens = from?.[openerFor.policy] !== undefined;
        let message = 'A ' + part.region + ' comes from a stage with ' + openerFor.source + '; ' + job + '.' + part.from + (from ? ' has none.' : ' has no configuration.');
        if (part.region === 'table') {
          opens = opens || (from?.change !== undefined && gateLater) || from?.nextContact !== undefined;
          if (!opens && from?.change !== undefined) message = 'A table comes from a change policy only when its gate is in a later stage; ' + job + '.' + part.from + '\'s change policy requests its gate in ' + job + '.' + part.from + '.';
          else message = 'A table comes from a stage with a define policy, a next-contact rule, or a change policy whose gate is in a later stage; ' + job + '.' + part.from + (from ? ' has none of them.' : ' has no configuration.');
        } else if (part.region === 'write-set' && opens && gateLater) {
          opens = false;
          message = 'A write-set comes from the stage that requests the gate; the change policy at ' + job + '.' + part.from + ' gates at ' + job + '.' + gate + ', so ' + job + '.' + part.from + ' opens no write-set.';
        } else if (part.region === 'write-set') {
          message = 'A write-set comes from a stage with a change policy; ' + job + '.' + part.from + (from ? ' has none.' : ' has no configuration.');
        }
        if (!opens) {
          ctx.addIssue({code: 'custom', path: [job, stageId, 'handoffs', at, 'from'], message});
        }
      });
    }
  }
});
export type StageConfigs = z.infer<typeof StageConfigs>;
