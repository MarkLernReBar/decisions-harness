// The stream contract between the harness and the operator surface.
//
// A job runs as one stream of operations. The harness validates each operation before it
// writes the line, and the surface validates it again before applying it. Every operation
// names its producer, so the surface can show what was decided, computed, extracted, done
// by a person or written by a model, and so a test can hold the generative model to prose
// (docs/universal-operator-surface.md, ADR 0009).
import {z} from 'zod';
import {constructionIssues, reachesInput, sameNumber, STEP_OPS} from './construction.ts';
import {AMONG_OPS, COMPARE_OPS, conditionIssues, FIELD_TYPES, PRESENCE_OPS, STEP_UNITS, type Condition, type FieldType} from './predicate.ts';

// ---------------------------------------------------------------------------- primitives

export const Id = z.string().min(1).max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'An id uses letters, digits, dot, underscore, colon or hyphen.');
// The job a stage id belongs to: "T06.s3" -> "T06". A stage id is always job-prefixed; an id
// without a dot names no job.
export const jobOf = (stageId: string): string => (stageId.includes('.') ? stageId.slice(0, stageId.indexOf('.')) : '');
const line = (max = 500) => z.string().min(1).max(max);
// Words a person reads as a statement, such as who owns a difference: not only spaces.
const said = (max = 500) => line(max).regex(/\S/, 'It says nothing; it needs words, not only spaces.');
// A string copied verbatim from a source the operator supplied: a record key, a column header, or
// a name made from one. The producer bounds it only by its source (limits.sourceText in
// prototype/work-object.mjs), so a shorter cap would refuse streams the harness really writes.
export const SOURCE_STRING_MAX = 40000;
const sourceString = () => z.string().max(SOURCE_STRING_MAX);
const sourceKey = () => z.string().min(1).max(SOURCE_STRING_MAX);
// A disposition label, as a decision gives it and a tally counts it. The producer clips a decided
// cell to limits.cell (prototype/work-object.mjs).
export const LABEL_MAX = 1000;
const count = z.number().int().min(0);
export const Digest = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'A digest is sha256: followed by 64 hex digits.');
export const Scalar = z.union([z.string().max(20000), z.number().finite(), z.boolean(), z.null()]);

export const SHAPES = ['screen', 'investigate', 'measure', 'plan', 'define', 'change', 'monitor', 'communicate'] as const;
export const Shape = z.enum(SHAPES);

export const TRIGGERS = ['request', 'list', 'alert', 'record', 'message', 'schedule'] as const;

// ------------------------------------------------------------------------------ producer

// decision    a decision model chose among stated options (Jev, the local reranker)
// extraction  an extraction model or parser copied a value out of material
// code        application code computed, joined, replayed, wrote or read back
// generation  a generative model wrote text; it records why it was called (ADR 0004)
// operator    a person acted: confirmed, approved, declined, attested
export const PRODUCER_KINDS = ['decision', 'extraction', 'code', 'generation', 'operator'] as const;
export const Producer = z.strictObject({
  kind: z.enum(PRODUCER_KINDS),
  model: line(160).optional(),
  purpose: line(120).optional(),
}).superRefine((producer, ctx) => {
  const modelled = producer.kind === 'decision' || producer.kind === 'extraction' || producer.kind === 'generation';
  if (modelled && !producer.model) {
    ctx.addIssue({code: 'custom', path: ['model'], message: 'A ' + producer.kind + ' producer names its model.'});
  }
  if (!modelled && producer.model) {
    ctx.addIssue({code: 'custom', path: ['model'], message: 'A ' + producer.kind + ' producer has no model.'});
  }
  if (producer.kind === 'generation' && !producer.purpose) {
    ctx.addIssue({code: 'custom', path: ['purpose'], message: 'A generative call records its purpose.'});
  }
});

// ------------------------------------------------------------------------------ evidence

export const Receipt = z.strictObject({
  sourceId: line(200),
  recordId: line(200).optional(),
  field: line(200).optional(),
  excerpt: z.string().max(2000).optional(),
});

export const MATERIAL_KINDS = ['file', 'paste', 'connection', 'record', 'message'] as const;
export const MaterialRef = z.strictObject({
  id: Id,
  title: line(300),
  kind: z.enum(MATERIAL_KINDS),
  rows: count.optional(),
});

// ------------------------------------------------------------------------------ criteria

// Each kind is a check code can run against the job's own operations. The generic kinds
// (fields-recorded, handoff-prepared, operator-attests) apply to every shape.
export const CriterionCheck = z.discriminatedUnion('kind', [
  // screen: the supplied count equals the sum of dispositions, including "can't check"
  z.strictObject({kind: z.literal('counts-reconcile')}),
  // screen: every row that is not plainly cleared has a reason and its receipts
  z.strictObject({kind: z.literal('rows-reasoned')}),
  // investigate: a cause decided from the records, by code or a decision model, cites the
  // divergence event and its sources; prose about the cause never meets it
  z.strictObject({kind: z.literal('cause-cited')}),
  // measure: the figure recomputes from its construction
  z.strictObject({kind: z.literal('figure-recomputes')}),
  // measure: every difference has an amount, a cause and an owner
  z.strictObject({kind: z.literal('differences-owned')}),
  // plan: changing one input recalculates both cases and the gap
  z.strictObject({kind: z.literal('scenario-recalculates')}),
  // define: every case classifies as the definition states
  z.strictObject({kind: z.literal('cases-classified')}),
  // change: preview and replay agree
  z.strictObject({kind: z.literal('preview-replay-agree')}),
  // change: the destination readback matches the write set
  z.strictObject({kind: z.literal('readback-matches')}),
  // change: values outside the write set are unchanged
  z.strictObject({kind: z.literal('controls-unchanged')}),
  // change: no write happened without approval of its exact action
  z.strictObject({kind: z.literal('exact-action-approved')}),
  // monitor: the check fires on the replayed failure
  z.strictObject({kind: z.literal('fires-on-failure')}),
  // monitor: the check stays quiet on expected variation
  z.strictObject({kind: z.literal('quiet-on-variation')}),
  // communicate: every claim carries a receipt
  z.strictObject({kind: z.literal('claims-receipted')}),
  // communicate: nothing was sent or published
  z.strictObject({kind: z.literal('nothing-sent')}),
  // communicate: a colleague classifies an unseen case correctly
  z.strictObject({kind: z.literal('teaching-check')}),
  // any shape: named fields of a named subject are filled
  z.strictObject({kind: z.literal('fields-recorded'), subject: line(200), fields: z.array(line(120)).min(1).max(12)}),
  // any shape: the result is prepared for the named recipients (never sent by the harness)
  z.strictObject({kind: z.literal('handoff-prepared'), recipients: z.array(line(120)).min(1).max(12)}),
  // any shape: a statement only a person can confirm; never met by code
  z.strictObject({kind: z.literal('operator-attests'), statement: line(600)}),
]);
export type CheckKind = z.infer<typeof CriterionCheck>['kind'];

export const GENERIC_CHECKS = ['fields-recorded', 'handoff-prepared', 'operator-attests'] as const satisfies readonly CheckKind[];

// The checks each shape can run, beyond the generic ones.
export const SHAPE_CHECKS = {
  screen: ['counts-reconcile', 'rows-reasoned'],
  investigate: ['cause-cited'],
  measure: ['figure-recomputes', 'differences-owned'],
  plan: ['scenario-recalculates'],
  define: ['cases-classified'],
  change: ['preview-replay-agree', 'readback-matches', 'controls-unchanged', 'exact-action-approved'],
  monitor: ['fires-on-failure', 'quiet-on-variation'],
  communicate: ['claims-receipted', 'nothing-sent', 'teaching-check'],
} as const satisfies Record<Shape, readonly CheckKind[]>;

// Who may report a criterion's result. Nothing a generative model writes can meet one, and
// a statement only a person can confirm is never met by code.
export const CHECKED_BY = {
  'counts-reconcile': ['code'],
  'rows-reasoned': ['code'],
  'cause-cited': ['code'],
  'figure-recomputes': ['code'],
  'differences-owned': ['code'],
  'scenario-recalculates': ['code'],
  'cases-classified': ['code'],
  'preview-replay-agree': ['code'],
  'readback-matches': ['code'],
  'controls-unchanged': ['code'],
  'exact-action-approved': ['code'],
  'fires-on-failure': ['code'],
  'quiet-on-variation': ['code'],
  'claims-receipted': ['code', 'decision'],
  'nothing-sent': ['code'],
  'teaching-check': ['code'],
  'fields-recorded': ['code'],
  'handoff-prepared': ['code'],
  'operator-attests': ['operator'],
} as const satisfies Record<CheckKind, readonly ProducerKind[]>;

export const Criterion = z.strictObject({
  id: Id,
  text: line(600),
  shape: Shape,
  check: CriterionCheck,
  // library: from the approved job library; drafted: proposed for a new job and shown for
  // confirmation; operator: written or edited by the person running the job
  source: z.enum(['library', 'drafted', 'operator']),
  // A library criterion's basis: partner when the design partner's row states it (its "Done
  // when" or "Handoff and authority"), shape when the library requires it of a shape the job
  // runs. Only library criteria carry one.
  basis: z.enum(['partner', 'shape']).optional(),
}).superRefine((criterion, ctx) => {
  if ((criterion.source === 'library') !== (criterion.basis !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['basis'], message: 'A library criterion says whether the partner stated it or its shape requires it; no other criterion carries a basis.'});
  }
  const kind = criterion.check.kind;
  const allowed: readonly CheckKind[] = [...GENERIC_CHECKS, ...SHAPE_CHECKS[criterion.shape]];
  if (!allowed.includes(kind)) {
    ctx.addIssue({code: 'custom', path: ['check', 'kind'], message: 'A ' + criterion.shape + ' stage cannot run a ' + kind + ' check.'});
  }
});

export const CriterionResult = z.strictObject({criterionId: Id, met: z.boolean()});

// --------------------------------------------------------------------------------- frame

const uniqueIds = <T>(items: readonly T[], key: (item: T) => string, ctx: z.RefinementCtx, path: string) => {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const value = key(item);
    if (seen.has(value)) ctx.addIssue({code: 'custom', path: [path, index], message: 'Duplicate id ' + value + '.'});
    seen.add(value);
  });
};

export const LibraryJobId = z.string().regex(/^[TNMAE]\d{2}$/, 'A library job id is T, N, M, A or E and two digits.');

export const JobFrame = z.strictObject({
  jobId: Id,
  tenantId: Id,
  trigger: z.enum(TRIGGERS),
  request: z.string().min(1).max(20000),
  material: z.array(MaterialRef).max(50),
  libraryJob: LibraryJobId.optional(),
  doneWhen: z.array(Criterion).min(1).max(20),
}).superRefine((frame, ctx) => {
  uniqueIds(frame.material, (item) => item.id, ctx, 'material');
  uniqueIds(frame.doneWhen, (item) => item.id, ctx, 'doneWhen');
});

// ------------------------------------------------------------------------------- regions

export const REGION_KINDS_BY_SHAPE = {
  screen: ['ledger', 'tally', 'cohort-edge', 'evidence'],
  investigate: ['timeline', 'trace', 'causes'],
  measure: ['figure', 'reconciliation', 'counterexamples'],
  plan: ['scenario-inputs', 'scenario-series', 'gap', 'sensitivity'],
  define: ['definition', 'cases', 'consumers'],
  change: ['dependencies', 'write-set', 'replay', 'gate', 'readback'],
  monitor: ['check', 'alert-history', 'next-batch'],
  communicate: ['brief', 'draft', 'teaching-check'],
} as const satisfies Record<Shape, readonly string[]>;

// narrative: prose a model writes, on its own tinted ground; table: rows copied from a
// source; work-object: a result from today's /api/work, shown whole.
export const SHARED_REGION_KINDS = ['narrative', 'table', 'work-object'] as const;

// The space a region reserves when it opens, so nothing below it moves as it fills.
const Extent = z.strictObject({rows: count.max(10000).optional(), items: count.max(1000).optional()});
const regionBase = {regionId: Id, title: line(300), extent: Extent.optional()};

export const LedgerSlot = z.strictObject({index: count, key: sourceKey(), cells: z.array(z.string().max(20000)).max(100)});

// Kinds whose spec carries more than a title; every other kind opens with its title alone.
export const PAYLOAD_REGION_KINDS = ['ledger', 'table', 'timeline', 'narrative'] as const;
export const PLAIN_REGION_KINDS = [
  'tally', 'cohort-edge', 'evidence', 'trace', 'causes', 'figure', 'reconciliation', 'counterexamples',
  'scenario-inputs', 'scenario-series', 'gap', 'sensitivity', 'definition', 'cases', 'consumers',
  'dependencies', 'write-set', 'replay', 'gate', 'readback', 'check', 'alert-history', 'next-batch',
  'brief', 'draft', 'teaching-check', 'work-object',
] as const;

export const RegionSpec = z.discriminatedUnion('kind', [
  // Records decided one at a time. Slots are the waiting records, in order, with the values
  // the join already holds; decisionFields names the record and decided columns.
  z.strictObject({
    ...regionBase,
    kind: z.literal('ledger'),
    fields: z.array(sourceString()).min(1).max(100),
    total: count,
    slots: z.array(LedgerSlot).max(500).optional(),
    decisionFields: z.strictObject({record: sourceString(), outcome: sourceString()}).optional(),
    // The outcomes a decision can give, in the order the tally shows them, each with its tone:
    // clear (the record goes ahead), hold (it is withheld, held, excluded or passed to someone)
    // or unknown (it could not be checked). A configured screen labels them with its
    // dispositions, and a hand-off part names them as spelled here.
    outcomes: z.array(z.strictObject({label: line(LABEL_MAX), tone: z.enum(['clear', 'hold', 'unknown'])})).max(20).optional(),
  }).superRefine((ledger, ctx) => {
    // A slot is a row's place: each index once, within the ledger's total.
    const seen = new Set<number>();
    (ledger.slots ?? []).forEach((slot, index) => {
      if (seen.has(slot.index)) ctx.addIssue({code: 'custom', path: ['slots', index, 'index'], message: 'Two slots are row ' + slot.index + '.'});
      seen.add(slot.index);
      if (slot.index >= ledger.total) ctx.addIssue({code: 'custom', path: ['slots', index, 'index'], message: 'Slot ' + slot.index + ' is past the ledger\'s ' + ledger.total + ' rows.'});
    });
  }),
  z.strictObject({...regionBase, kind: z.literal('table'), fields: z.array(sourceString()).min(1).max(100)}),
  // Names carried in from an earlier region, shown in the timeline's heading.
  z.strictObject({...regionBase, kind: z.literal('timeline'), subjects: z.array(line(300)).max(50)}),
  z.strictObject({...regionBase, kind: z.literal('narrative'), fields: z.array(Id).min(1).max(12)}),
  z.strictObject({...regionBase, kind: z.enum(PLAIN_REGION_KINDS)}),
]);
export type RegionSpec = z.infer<typeof RegionSpec>;
export type RegionKind = RegionSpec['kind'];

// ------------------------------------------------------------------------------- program

export const Stage = z.strictObject({
  stageId: Id,
  shape: Shape,
  title: line(200),
  // Regions known before the stage starts; more may open as it runs.
  regions: z.array(RegionSpec).max(12),
  // The criteria this stage checks, by id.
  checks: z.array(Id).max(20),
});

export const Program = z.strictObject({
  programId: Id,
  // library: an approved program chosen from the job library; proposed: written by the
  // small model for a job no program fits, and run only after a person confirms it
  source: z.enum(['library', 'proposed']),
  libraryJob: LibraryJobId.optional(),
  stages: z.array(Stage).min(1).max(8),
}).superRefine((program, ctx) => {
  uniqueIds(program.stages, (stage) => stage.stageId, ctx, 'stages');
  if (program.source === 'library' && !program.libraryJob) {
    ctx.addIssue({code: 'custom', path: ['libraryJob'], message: 'A library program names its library job.'});
  }
});

// ------------------------------------------------------------------------------ payloads

export const Tally = z.array(z.strictObject({outcome: z.string().max(LABEL_MAX).nullable(), count})).max(50);

// One resolved row. cells and sources are the ledger's columns and the source ids it read;
// disposition and reason are set when the row was decided rather than copied. A decided label
// also stays in its cell, so a ledger converts back to the cells it came from. On a ledger a row
// names its index, its place among the ledger's records; a row resolved again at that index
// replaces the earlier one whole, so a disposition it leaves out is gone. A row without its key
// is the record its place names: its slot's, or the key it was first resolved with.
export const RowOutcome = z.strictObject({
  index: count.optional(),
  key: sourceKey().optional(),
  cells: z.array(z.string().max(20000)).max(100),
  sources: z.array(line(200)).max(100),
  disposition: line(LABEL_MAX).optional(),
  reason: line(1000).optional(),
  receipts: z.array(Receipt).max(50).optional(),
});

export const TimelineEvent = z.strictObject({
  eventId: Id,
  when: line(80),
  at: z.iso.datetime({offset: true}).optional(),
  source: line(200),
  text: line(1000),
  receipts: z.array(Receipt).min(1).max(20),
});

export const Cause = z.strictObject({
  causeId: Id,
  text: line(600),
  probability: z.number().min(0).max(1).optional(),
  receipts: z.array(Receipt).max(20),
});

// A step in a construction: how a number is built from the records (construction.ts says what
// each operation computes). An input is read from the records and cites them; a constant is a
// stated number the records do not hold. Code can recompute every other step from the steps
// before it, so a construction ends at the number it builds (ADR 0012).
export const Step = z.strictObject({
  stepId: Id,
  label: line(300),
  op: z.enum(STEP_OPS),
  inputs: z.array(Id).max(500),
  value: z.number().finite(),
  receipts: z.array(Receipt).max(50),
});
export const CONSTRUCTION_MAX = 500;
// A construction recomputes step by step, and ends at the number it builds, from at least one
// input read from the records.
const recomputes = (steps: readonly z.infer<typeof Step>[], value: number, path: readonly (string | number)[], ctx: z.RefinementCtx, what: string) => {
  for (const issue of constructionIssues(steps, (step) => step.value)) {
    ctx.addIssue({code: 'custom', path: [...path, issue.at], message: issue.message});
  }
  const last = steps[steps.length - 1];
  if (!steps.some((step) => step.op === 'input')) {
    ctx.addIssue({code: 'custom', path: [...path], message: 'The construction of ' + what + ' rests on no input; a construction starts from values read from the records.'});
  } else if (last && !reachesInput(steps, last.stepId)) {
    ctx.addIssue({code: 'custom', path: [...path, steps.length - 1], message: 'The construction of ' + what + ' ends at a step that reads no input; a number is built from the records it cites.'});
  }
  if (last && !sameNumber(last.value, value)) {
    ctx.addIssue({code: 'custom', path: [...path, steps.length - 1], message: 'The construction of ' + what + ' ends at ' + last.value + ', not at ' + value + '.'});
  }
};

// One difference between two figures: its amount, built from the records like a figure; what
// kind of difference it is; its cause, or the open question that stands in for a cause no one
// has settled; and who owns it. N05 classifies each difference as a data error, a definition
// disagreement or real movement.
export const Difference = z.strictObject({
  differenceId: Id,
  label: line(300),
  amount: z.number().finite(),
  construction: z.array(Step).min(1).max(CONSTRUCTION_MAX),
  kind: z.enum(['data-error', 'definition', 'movement']).optional(),
  cause: said(600).optional(),
  openQuestion: said(600).optional(),
  owner: said(200),
  // Where the cause, the question and the owner come from.
  receipts: z.array(Receipt).min(1).max(50),
}).superRefine((difference, ctx) => {
  if ((difference.cause === undefined) === (difference.openQuestion === undefined)) {
    ctx.addIssue({code: 'custom', path: ['cause'], message: 'Difference ' + difference.differenceId + ' has a cause or an open question, and not both.'});
  }
  if (difference.amount === 0) ctx.addIssue({code: 'custom', path: ['amount'], message: 'Difference ' + difference.differenceId + ' amounts to nothing; a difference of 0 is not one.'});
  recomputes(difference.construction, difference.amount, ['construction'], ctx, 'difference ' + difference.differenceId);
});

// One step of a scenario, with its value in each case and the gap between them. Inputs and
// constants take their values as given; a constant is the same in both cases. Every other step
// recomputes from the steps before it, in each case, and its gap is the scenario's value less
// the baseline's.
export const CaseStep = z.strictObject({
  stepId: Id,
  label: line(300),
  op: z.enum(STEP_OPS),
  inputs: z.array(Id).max(500),
  baseline: z.number().finite(),
  scenario: z.number().finite(),
  gap: z.number().finite(),
  receipts: z.array(Receipt).max(50),
});
export type CaseStep = z.infer<typeof CaseStep>;
// A step's values after a change, in each case, with the gap.
export const CaseValues = z.strictObject({stepId: Id, baseline: z.number().finite(), scenario: z.number().finite(), gap: z.number().finite()});
export type CaseValues = z.infer<typeof CaseValues>;
const gapsHold = (steps: readonly CaseValues[], path: string, ctx: z.RefinementCtx) => {
  steps.forEach((step, at) => {
    if (!sameNumber(step.gap, step.scenario - step.baseline)) {
      ctx.addIssue({code: 'custom', path: [path, at, 'gap'], message: 'Step ' + step.stepId + '\'s gap is ' + step.gap + ', but its scenario less its baseline is ' + (step.scenario - step.baseline) + '.'});
    }
  });
};
// A row of a scenario's series: one step per period, in order, such as capacity by month.
export const Series = z.strictObject({
  seriesId: Id,
  label: line(200),
  unit: line(40).optional(),
  points: z.array(z.strictObject({period: line(60), stepId: Id})).min(1).max(120),
});

export const ExactAction = z.strictObject({
  actionId: Id,
  kind: z.enum(['record.write', 'connector.apply', 'publish', 'schedule.set']),
  destination: line(300),
  summary: line(600),
  digest: Digest,
});

// The place a value lives at the destination: one field of one record. Writes, controls and
// the values read back name places the same way, so code can pair them.
export const FieldPlace = z.strictObject({recordId: line(200), object: line(120), field: line(200)});
export type FieldPlace = z.infer<typeof FieldPlace>;
export const placeKey = (place: FieldPlace): string => place.object + '\u0000' + place.recordId + '\u0000' + place.field;
export const placeWords = (place: FieldPlace): string => place.object + ' ' + place.recordId + ' ' + place.field;

export const Write = z.strictObject({...FieldPlace.shape, before: Scalar, after: Scalar});
export type Write = z.infer<typeof Write>;
// One write per place, and every write changes its value.
export const WriteSet = z.strictObject({writes: z.array(Write).min(1).max(500)}).superRefine((set, ctx) => {
  const seen = new Set<string>();
  set.writes.forEach((write, index) => {
    const key = placeKey(write);
    if (seen.has(key)) ctx.addIssue({code: 'custom', path: ['writes', index], message: 'The write set writes ' + placeWords(write) + ' twice.'});
    seen.add(key);
    if (write.before === write.after) ctx.addIssue({code: 'custom', path: ['writes', index], message: 'A write changes its value; ' + placeWords(write) + ' stays ' + JSON.stringify(write.after) + '.'});
  });
});

// A value outside the write set that the write must leave as it is: another field of a
// written record, or a sibling record the change must not touch. Code picks the controls from
// the records before the gate; `value` is the value then, and `why` says why it is a control.
export const Control = z.strictObject({...FieldPlace.shape, value: Scalar, why: line(300)});
export type Control = z.infer<typeof Control>;

// A value read at the destination after a write, or in a replay on a copy of it.
export const ReadValue = z.strictObject({...FieldPlace.shape, value: Scalar});
export type ReadValue = z.infer<typeof ReadValue>;

// What a replay or a readback read: the value at every place the write set writes and at
// every control, and every place the destination's own change log shows was changed. The
// boundary check compares them with the gate, so a replay's `agrees` and a readback's
// `matches` are claims these values must bear out. Optional so that older streams still
// parse; a change criterion is met only on a gate whose values were read (ADR 0011).
const readValues = {
  read: z.array(ReadValue).max(1000).optional(),
  changed: z.array(FieldPlace).max(1000).optional(),
};
const onePlaceEach = (values: {read?: readonly ReadValue[]; changed?: readonly FieldPlace[]}, ctx: z.RefinementCtx) => {
  for (const [name, list] of [['read', values.read], ['changed', values.changed]] as const) {
    const seen = new Set<string>();
    (list ?? []).forEach((place, index) => {
      const key = placeKey(place);
      if (seen.has(key)) ctx.addIssue({code: 'custom', path: [name, index], message: placeWords(place) + ' appears twice in ' + name + '.'});
      seen.add(key);
    });
  }
};

// A difference names its place as a write, a control and a value do (review L2).
export const FieldDifference = z.strictObject({
  ...FieldPlace.shape,
  expected: Scalar,
  actual: Scalar,
});
export const ReplayResult = z.strictObject({
  agrees: z.boolean(),
  replayed: count,
  differences: z.array(FieldDifference).max(500),
  ...readValues,
}).superRefine(onePlaceEach);

// Steering a running batch (prototype/run-amendment.mjs). The capability is the run's own
// secret for /api/work/amend; it is only ever sent in a header.
export const SteeringControl = z.strictObject({id: line(80), label: line(120), field: sourceKey(), state: line(40)});
export const ControlsOffered = z.strictObject({
  op: z.literal('controls.offered'),
  runId: line(120),
  // Today's /api/work stream carries the run's amend capability in this event, so the adapter
  // keeps it for a lossless round trip. The job runtime never writes it into the stream: it
  // hands the capability over in a response header, so a saved stream cannot steer a run.
  capability: line(200).optional(),
  total: count,
  pending: count,
  finished: count,
  owner: z.strictObject({field: sourceString().nullable(), blank: count, filled: count, reason: line(600).optional()}),
  controls: z.array(SteeringControl).max(10),
  by: Producer,
});
export const ControlsApplied = z.strictObject({
  op: z.literal('controls.applied'),
  runId: line(120),
  sequence: count,
  control: line(80),
  label: line(120),
  applied: z.literal(true),
  finished: count,
  pending: count,
  order: z.array(z.strictObject({index: count, id: sourceString()})).max(10000),
  by: Producer,
});

// ------------------------------------------------------------------------------ operations

const by = Producer;

export const JobFramed = z.strictObject({op: z.literal('job.framed'), frame: JobFrame, by});
// A person confirms criteria that were drafted rather than stated by the library.
export const CriteriaConfirmed = z.strictObject({op: z.literal('criteria.confirmed'), criteria: z.array(Id).min(1).max(20), by});
export const ProgramSet = z.strictObject({op: z.literal('program.set'), program: Program, reason: line(600), by});
// Stages added while the job runs, e.g. an investigation after a screen finds a problem.
export const ProgramAmended = z.strictObject({
  op: z.literal('program.amended'),
  amendmentId: Id,
  after: Id,
  source: z.enum(['library', 'proposed']),
  libraryJob: LibraryJobId.optional(),
  stages: z.array(Stage).min(1).max(8),
  criteria: z.array(Criterion).max(20),
  reason: line(600),
  by,
}).superRefine((amended, ctx) => {
  uniqueIds(amended.stages, (stage) => stage.stageId, ctx, 'stages');
  uniqueIds(amended.criteria, (criterion) => criterion.id, ctx, 'criteria');
  if (amended.source === 'library' && !amended.libraryJob) {
    ctx.addIssue({code: 'custom', path: ['libraryJob'], message: 'A library amendment names its library job.'});
  }
});
// A person confirms a proposed program or amendment before any of its stages start.
export const ProgramConfirmed = z.strictObject({op: z.literal('program.confirmed'), subject: Id, by});
export const StageStarted = z.strictObject({op: z.literal('stage.started'), stageId: Id, status: line(300), estimateMs: count.optional(), by});
// What a part takes from an earlier stage's settled result, by the shape that settled it
// (ADR 0015). It lives here rather than in stage-config.ts so the operation below can name it
// without the two contracts importing each other; stage-config.ts re-exports it.
export const CarryTake = z.discriminatedUnion('kind', [
  // screen: rows.resolved rows with these dispositions; item = row key, value = disposition.
  z.strictObject({kind: z.literal('rows'), dispositions: z.array(line(LABEL_MAX)).min(1).max(12)}),
  // define: the latest cases.classified class per case, these classes; item = caseId, value = classId.
  z.strictObject({kind: z.literal('cases'), classes: z.array(Id).min(1).max(20)}),
  // investigate: the records of this object that the top causes.ranked cause cites; item = recordId.
  // A cause cites its subject and its evidence together (E10's cause cites the rule that made the
  // waste and the discarded accounts that show it), so a take names the one object it needs.
  z.strictObject({kind: z.literal('cause'), object: Id}),
  // measure: figure.settled by key; item = key, value = figure value.
  z.strictObject({kind: z.literal('figures'), keys: z.array(Id).min(1).max(12)}),
  // plan: scenario.set steps; item = stepId, value = baseline.
  z.strictObject({kind: z.literal('steps'), stepIds: z.array(Id).min(1).max(50)}),
  // change: the writes a matching readback.checked confirmed; item = object:recordId:field, value = after.
  z.strictObject({kind: z.literal('writes')}),
  z.strictObject({kind: z.literal('readback')}),                                                     // change: every place the last readback.checked read, matching or not; item = object:recordId:field, value = the value read
]);
export type CarryTake = z.infer<typeof CarryTake>;
// What a stage took from an earlier stage's settled result (ADR 0015). One operation per
// carried part, written by code right after the stage's stage.started and before its first
// region.opened: the items are exactly the selection the part's take makes of the source
// stage's own operations, with the source's own receipts.
export const StageCarried = z.strictObject({
  op: z.literal('stage.carried'),
  // The receiving stage, as stage.started names it (job-prefixed).
  stageId: Id,
  as: Id,
  // The source stage (job-prefixed).
  from: Id,
  // What the part takes, as the stage config declares it.
  take: CarryTake,
  items: z.array(z.strictObject({
    itemId: line(300),
    value: Scalar.optional(),
    receipts: z.array(Receipt).max(50),
  })).min(1).max(500),
  by,
}).superRefine((carried, ctx) => {
  uniqueIds(carried.items, (item) => item.itemId, ctx, 'items');
});
export type StageCarried = z.infer<typeof StageCarried>;
// What the harness is doing now, named by its operation and count, never "Thinking".
export const Status = z.strictObject({op: z.literal('status'), stageId: Id.optional(), text: line(600), by});
export const RegionOpened = z.strictObject({op: z.literal('region.opened'), stageId: Id.optional(), region: RegionSpec, by});
export const ProgressOp = z.strictObject({
  op: z.literal('progress'),
  regionId: Id,
  done: count,
  total: count.optional(),
  unit: line(60),
  current: z.strictObject({index: count, key: sourceKey()}).optional(),
  tally: Tally.optional(),
  by,
}).superRefine((progress, ctx) => {
  if (progress.total !== undefined && progress.done > progress.total) {
    ctx.addIssue({code: 'custom', path: ['done'], message: 'Progress cannot pass its total.'});
  }
});
// `by` names who made the rows' dispositions. Cells, sources, index and key are copied from the
// records, and processed, total and tally are code's counts of the dispositions, whoever made them.
export const RowsResolved = z.strictObject({
  op: z.literal('rows.resolved'),
  regionId: Id,
  rows: z.array(RowOutcome).max(500),
  processed: count.optional(),
  total: count.optional(),
  tally: Tally.optional(),
  by,
}).superRefine((resolved, ctx) => {
  if (resolved.total !== undefined && resolved.processed !== undefined && resolved.processed > resolved.total) {
    ctx.addIssue({code: 'custom', path: ['processed'], message: 'Processed rows cannot pass their total.'});
  }
});
export const EventPlaced = z.strictObject({op: z.literal('event.placed'), regionId: Id, event: TimelineEvent, by});
export const DivergenceMarked = z.strictObject({op: z.literal('divergence.marked'), regionId: Id, eventId: Id, note: line(600), by});
export const CausesRanked = z.strictObject({op: z.literal('causes.ranked'), regionId: Id, causes: z.array(Cause).min(1).max(10), by});
// A number, with the construction it recomputes from (ADR 0012). A figure settled again under
// the same key replaces the earlier one: numbers roll when their records change.
export const FigureSettled = z.strictObject({
  op: z.literal('figure.settled'),
  regionId: Id,
  key: Id,
  label: line(200),
  value: z.number().finite(),
  unit: line(40).optional(),
  // The date the records were read as of, so two figures can be compared as of the same date.
  asOf: z.iso.date().optional(),
  construction: z.array(Step).min(1).max(CONSTRUCTION_MAX),
  by,
}).superRefine((figure, ctx) => {
  recomputes(figure.construction, figure.value, ['construction'], ctx, 'figure ' + figure.key);
});
// Two figures reconciled: every difference between them, each with its amount, its cause or open
// question, and its owner. The amounts add up to the left figure less the right, so nothing is
// left unexplained. `by` names who classified the differences (code, or a decision model); the
// amounts recompute from their constructions whoever classified them.
export const ReconciliationSettled = z.strictObject({
  op: z.literal('reconciliation.settled'),
  regionId: Id,
  reconciliationId: Id,
  label: line(300),
  left: z.strictObject({key: Id, value: z.number().finite()}),
  right: z.strictObject({key: Id, value: z.number().finite()}),
  differences: z.array(Difference).max(200),
  by,
}).superRefine((reconciliation, ctx) => {
  uniqueIds(reconciliation.differences, (difference) => difference.differenceId, ctx, 'differences');
  if (reconciliation.left.key === reconciliation.right.key) {
    ctx.addIssue({code: 'custom', path: ['right', 'key'], message: 'A reconciliation compares two figures; both sides are ' + reconciliation.left.key + '.'});
  }
  const gap = reconciliation.left.value - reconciliation.right.value;
  const explained = reconciliation.differences.reduce((total, difference) => total + difference.amount, 0);
  if (!sameNumber(explained, gap)) {
    ctx.addIssue({code: 'custom', path: ['differences'], message: 'The differences add up to ' + explained + ', but ' + reconciliation.left.key + ' less ' + reconciliation.right.key + ' is ' + gap + '; every difference is listed.'});
  }
});
// A scenario against the plan: one construction, evaluated twice, once with the baseline's
// inputs and once with the scenario's, and the gap between them at every step. Its series lay
// the steps out by period. The stage's scenario regions show it: the inputs, the two cases by
// period, and the gap (ADR 0012).
export const ScenarioSet = z.strictObject({
  op: z.literal('scenario.set'),
  stageId: Id,
  scenarioId: Id,
  label: line(300),
  // What each case is, such as "Submitted plan" and "Start moved to May".
  baselineLabel: line(200),
  scenarioLabel: line(200),
  steps: z.array(CaseStep).min(1).max(1000),
  series: z.array(Series).min(1).max(20),
  by,
}).superRefine((scenario, ctx) => {
  // A constant that differs between the cases is named first: the steps that read it then
  // disagree in one case because of it.
  scenario.steps.forEach((step, at) => {
    if (step.op === 'constant' && step.baseline !== step.scenario) {
      ctx.addIssue({code: 'custom', path: ['steps', at], message: 'Step ' + step.stepId + ' is a constant, the same in both cases; an input is what a scenario changes.'});
    }
  });
  for (const value of ['baseline', 'scenario'] as const) {
    for (const issue of constructionIssues(scenario.steps, (step) => step[value])) {
      ctx.addIssue({code: 'custom', path: ['steps', issue.at], message: issue.message.replace(/^Step (\S+) /, 'Step $1, in the ' + value + ', ')});
    }
  }
  gapsHold(scenario.steps, 'steps', ctx);
  if (!scenario.steps.some((step) => step.op === 'input')) {
    ctx.addIssue({code: 'custom', path: ['steps'], message: 'Scenario ' + scenario.scenarioId + ' rests on no input; a scenario starts from values read from the records.'});
  }
  const known = new Set(scenario.steps.map((step) => step.stepId));
  uniqueIds(scenario.series, (series) => series.seriesId, ctx, 'series');
  scenario.series.forEach((series, at) => {
    const missing = series.points.filter((point) => !known.has(point.stepId)).map((point) => point.stepId);
    if (missing.length) ctx.addIssue({code: 'custom', path: ['series', at], message: 'Series ' + series.seriesId + ' shows ' + missing.join(', ') + ', which the scenario has no step for.'});
    const flat = series.points.filter((point) => known.has(point.stepId) && !reachesInput(scenario.steps, point.stepId)).map((point) => point.stepId);
    if (flat.length) ctx.addIssue({code: 'custom', path: ['series', at], message: 'Series ' + series.seriesId + ' shows ' + [...new Set(flat)].join(', ') + ', which reads no input; a scenario shows what the records build.'});
  });
});
// A person changes one input of a scenario: its value in the baseline, in the scenario, or in
// both. Code then recalculates both cases and the gap.
export const ScenarioChanged = z.strictObject({
  op: z.literal('scenario.changed'),
  scenarioId: Id,
  changeId: Id,
  stepId: Id,
  baseline: z.number().finite().optional(),
  scenario: z.number().finite().optional(),
  // The request this change answers, when the job asked for one.
  requestId: Id.optional(),
  by,
}).superRefine((change, ctx) => {
  if (change.baseline === undefined && change.scenario === undefined) {
    ctx.addIssue({code: 'custom', path: ['scenario'], message: 'A change gives the input a new value in the baseline, the scenario or both.'});
  }
});
// Every step of the scenario after a change, in both cases, with the gap.
export const ScenarioRecalculated = z.strictObject({
  op: z.literal('scenario.recalculated'),
  scenarioId: Id,
  changeId: Id,
  steps: z.array(CaseValues).min(1).max(1000),
  by,
}).superRefine((recalculated, ctx) => {
  uniqueIds(recalculated.steps, (step) => step.stepId, ctx, 'steps');
  gapsHold(recalculated.steps, 'steps', ctx);
});
// ----------------------------------------------------------- define, monitor and communicate

// A field a definition classifies cases by or a check measures, with its type (ADR 0013).
export const FieldSpec = z.strictObject({field: Id, label: line(200), type: z.enum(FIELD_TYPES), unit: line(40).optional()});
export type FieldSpec = z.infer<typeof FieldSpec>;
// The values of one case or one observation by field: what the records hold, or null where they
// hold nothing.
export const FACTS_MAX = 100;
export const FactsSchema = z.record(Id, z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]))
  .refine((facts) => Object.keys(facts).length <= FACTS_MAX, 'A case or an observation states at most ' + FACTS_MAX + ' fields.');
const Comparable = z.union([z.string().min(1).max(500), z.number().finite(), z.boolean()]);
// A condition over the facts, as predicate.ts decides it.
export const ConditionSchema: z.ZodType<Condition> = z.lazy(() => z.union([
  z.strictObject({field: Id, op: z.enum(COMPARE_OPS), value: Comparable}),
  z.strictObject({field: Id, op: z.enum(AMONG_OPS), values: z.array(Comparable).min(1).max(100)}),
  z.strictObject({field: Id, op: z.enum(PRESENCE_OPS)}),
  z.strictObject({all: z.array(ConditionSchema).min(1).max(50)}),
  z.strictObject({any: z.array(ConditionSchema).min(1).max(50)}),
  z.strictObject({not: ConditionSchema}),
]));
export const fieldTypes = (fields: readonly {field: string; type: FieldType}[]): Map<string, FieldType> => new Map(fields.map((field) => [field.field, field.type] as const));
// The answer to a classify request is recorded as this one field, holding the class's id.
export const CLASS_FIELD = 'class';

// A definition: what it defines, the fields it reads, and the classes a case falls into, each
// with the condition a case meets to belong to it. At most one class has no condition; it takes
// every case no other class takes, such as "excluded". The receipts are where the definition
// comes from: the signed definition, the ruling, the field's own metadata. A definition set again
// under the same id is a new version, and what was classified or taught against an earlier
// version no longer shows the current one.
export const DefinitionClass = z.strictObject({classId: Id, label: line(300), when: ConditionSchema.optional()});
// A situation the job says its cases must cover, beside the classes: N13's "parent versus plant"
// is two situations, a parent and a plant, and "a mid-month transfer" is one.
export const CoveredSituation = z.strictObject({name: line(200), when: ConditionSchema});
export const DefinitionSet = z.strictObject({
  op: z.literal('definition.set'),
  regionId: Id,
  definitionId: Id,
  subject: line(300),
  fields: z.array(FieldSpec).min(1).max(50),
  classes: z.array(DefinitionClass).min(2).max(20),
  covers: z.array(CoveredSituation).max(20).optional(),
  receipts: z.array(Receipt).min(1).max(50),
  by: Producer,
}).superRefine((definition, ctx) => {
  uniqueIds(definition.fields, (field) => field.field, ctx, 'fields');
  uniqueIds(definition.classes, (rule) => rule.classId, ctx, 'classes');
  uniqueIds(definition.covers ?? [], (situation) => situation.name, ctx, 'covers');
  const otherwise = definition.classes.filter((rule) => rule.when === undefined);
  if (otherwise.length > 1) {
    ctx.addIssue({code: 'custom', path: ['classes'], message: 'Definition ' + definition.definitionId + ' has ' + otherwise.length + ' classes without a condition; at most one class takes the cases no other class takes.'});
  }
  const types = fieldTypes(definition.fields);
  definition.classes.forEach((rule, at) => {
    if (!rule.when) return;
    for (const issue of conditionIssues(rule.when, types)) ctx.addIssue({code: 'custom', path: ['classes', at, 'when'], message: 'Class ' + rule.classId + '\'s condition ' + issue + '.'});
  });
  (definition.covers ?? []).forEach((situation, at) => {
    for (const issue of conditionIssues(situation.when, types)) ctx.addIssue({code: 'custom', path: ['covers', at, 'when'], message: 'Situation ' + situation.name + '\'s condition ' + issue + '.'});
  });
});
// The receipts of something read from the records: at least one of them names a record.
const citesRecord = (receipts: readonly Receipt[]): boolean => receipts.some((receipt) => receipt.recordId !== undefined);
// A case: a record, or the records that make one case, with its facts by the definition's
// fields and the records they come from. A case cites at least one record: it is evidence of
// what the definition does only as the record it is.
const caseShape = {caseId: Id, label: line(300), facts: FactsSchema, receipts: z.array(Receipt).min(1).max(50).refine(citesRecord, 'A case cites at least one record.')};
export const CaseFacts = z.strictObject(caseShape);
// Cases with the class the definition gives each; code recomputes each class from the facts.
export const ClassifiedCase = z.strictObject({...caseShape, classId: Id});
export const CasesClassified = z.strictObject({
  op: z.literal('cases.classified'),
  regionId: Id,
  definitionId: Id,
  cases: z.array(ClassifiedCase).min(1).max(200),
  by: Producer,
}).superRefine((classified, ctx) => {
  uniqueIds(classified.cases, (entry) => entry.caseId, ctx, 'cases');
});
// How a colleague classified a case: read from the records, such as the answer a rep was given
// on a later case, naming who gave it; or a person's answer to a classify request.
export const TeachingAnswer = z.union([
  z.strictObject({classId: Id, answeredBy: said(200), receipts: z.array(Receipt).min(1).max(20).refine(citesRecord, 'An answer read from the records cites the record it was given in.')}),
  z.strictObject({classId: Id, requestId: Id}),
]);
// Cases a colleague classifies without having seen them among the agreed examples, each with the
// class the definition gives it and the colleague's answer.
export const TaughtCase = z.strictObject({...caseShape, classId: Id, answer: TeachingAnswer});
export const TeachingChecked = z.strictObject({
  op: z.literal('teaching.checked'),
  regionId: Id,
  definitionId: Id,
  cases: z.array(TaughtCase).min(1).max(50),
  by: Producer,
}).superRefine((teaching, ctx) => {
  uniqueIds(teaching.cases, (entry) => entry.caseId, ctx, 'cases');
});

// A monitor check: what it watches, the measures it reads, the condition it fires on, how many
// observations in a row the condition must hold before it fires, and how its observations follow
// one another: cases, read one at a time, or times, one fixed step apart. The receipts are where
// the rule comes from: the alert's configuration, or the history its threshold was set from. A
// check set again under the same id is a new version.
export const ObservationSeries = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('cases')}),
  z.strictObject({kind: z.literal('times'), every: z.strictObject({count: z.number().int().min(1).max(1000), unit: z.enum(STEP_UNITS)})}),
]);
export const CheckSet = z.strictObject({
  op: z.literal('check.set'),
  regionId: Id,
  checkId: Id,
  subject: line(300),
  measures: z.array(FieldSpec).min(1).max(20),
  fires: ConditionSchema,
  persistence: z.number().int().min(1).max(50),
  series: ObservationSeries,
  receipts: z.array(Receipt).min(1).max(50),
  by: Producer,
}).superRefine((check, ctx) => {
  uniqueIds(check.measures, (measure) => measure.field, ctx, 'measures');
  for (const issue of conditionIssues(check.fires, fieldTypes(check.measures))) ctx.addIssue({code: 'custom', path: ['fires'], message: 'Check ' + check.checkId + '\'s condition ' + issue + '.'});
  if (check.series.kind === 'cases' && check.persistence !== 1) {
    ctx.addIssue({code: 'custom', path: ['persistence'], message: 'Check ' + check.checkId + ' reads cases, which have no order, so it fires on one case at a time: persistence 1.'});
  }
});
// One observation a check is replayed on: its measures, the records they come from, what really
// happened then, and whether the check fires there. In a replay of times it states the instant it
// was observed, and the observations are in time order, one step apart. A failure is a real
// incident and a variation an expected change, such as a quiet holiday; each cites the record
// that says so. Code recomputes `fired` from the check.
export const Observation = z.strictObject({
  key: line(120),
  at: z.string().max(40).optional(),
  values: FactsSchema,
  receipts: z.array(Receipt).min(1).max(20),
  truth: z.enum(['failure', 'variation', 'normal']),
  truthReceipts: z.array(Receipt).max(20),
  fired: z.boolean(),
});
export const CheckReplayed = z.strictObject({
  op: z.literal('check.replayed'),
  regionId: Id,
  checkId: Id,
  observations: z.array(Observation).min(1).max(1000),
  by: Producer,
}).superRefine((replay, ctx) => {
  uniqueIds(replay.observations, (observation) => observation.key, ctx, 'observations');
  replay.observations.forEach((observation, at) => {
    if (observation.truth !== 'normal' && !observation.truthReceipts.length) {
      ctx.addIssue({code: 'custom', path: ['observations', at, 'truthReceipts'], message: 'Observation ' + observation.key + ' is called a ' + observation.truth + '; it cites the record that says so.'});
    }
  });
});

// What a communication may say: each fact in words, with the records it comes from. Code, a
// decision or an extraction settles a fact; a generative model never does.
export const SettledFact = z.strictObject({factId: Id, text: said(1000), receipts: z.array(Receipt).min(1).max(20)});
export const FactsSettled = z.strictObject({
  op: z.literal('facts.settled'),
  regionId: Id,
  facts: z.array(SettledFact).min(1).max(200),
  by: Producer,
}).superRefine((settled, ctx) => {
  uniqueIds(settled.facts, (fact) => fact.factId, ctx, 'facts');
});
// A draft for its audience, sentence by sentence, each citing the facts it rests on. A
// generative model may write it; every number it states must appear in the facts it cites, and a
// decision model checks each sentence against them (claims.checked). A draft written again under
// the same id is a new version. A draft is prepared, never sent.
export const DraftSentence = z.strictObject({text: said(2000), cites: z.array(Id).max(20)});
export const DraftWritten = z.strictObject({
  op: z.literal('draft.written'),
  regionId: Id,
  draftId: Id,
  title: line(300),
  audience: z.array(line(120)).min(1).max(12),
  // The draft this one varies, as E06 tests one difference between two versions of a message.
  variantOf: Id.optional(),
  sentences: z.array(DraftSentence).min(1).max(200),
  by: Producer,
}).superRefine((draft, ctx) => {
  if (draft.variantOf === draft.draftId) ctx.addIssue({code: 'custom', path: ['variantOf'], message: 'Draft ' + draft.draftId + ' is a variant of another draft, not of itself.'});
});
// Whether the facts each sentence of a draft's latest version cites support it, as a decision
// model reads them. Every sentence is held as a claim: a draft says only what its facts settle.
export const ClaimsChecked = z.strictObject({
  op: z.literal('claims.checked'),
  draftId: Id,
  sentences: z.array(z.strictObject({index: count, supported: z.boolean()})).min(1).max(200),
  by: Producer,
}).superRefine((checked, ctx) => {
  uniqueIds(checked.sentences, (sentence) => String(sentence.index), ctx, 'sentences');
});

// Prose arrives word by word; cites names the events, rows or sources it rests on.
export const NarrativeDelta = z.strictObject({op: z.literal('narrative.delta'), regionId: Id, field: Id, text: z.string().min(1).max(4000), cites: z.array(Id).max(50), by});
export const NarrativeDone = z.strictObject({op: z.literal('narrative.done'), regionId: Id, field: Id, by});
export const GateRequested = z.strictObject({
  op: z.literal('gate.requested'),
  gateId: Id,
  stageId: Id,
  action: ExactAction,
  preview: WriteSet,
  replay: ReplayResult,
  wayBack: line(600),
  // The way back as writes, when it is one: every write of the preview undone at its own place,
  // from its value after back to its value before, and nothing else. The operator sees the
  // recovery path value by value before approving (A05: "the preview and recovery path"). A way
  // back that is not writes, such as a connector's, stays in the prose above.
  wayBackWrites: WriteSet.optional(),
  // The values outside the write set that this write must leave as they are, declared before
  // the approval so the operator sees them and the readback reads them again.
  controls: z.array(Control).max(500).optional(),
  by,
}).superRefine((gate, ctx) => {
  const written = new Set(gate.preview.writes.map(placeKey));
  const seen = new Set<string>();
  (gate.controls ?? []).forEach((control, index) => {
    const key = placeKey(control);
    if (written.has(key)) ctx.addIssue({code: 'custom', path: ['controls', index], message: 'A control is a value outside the write set; ' + placeWords(control) + ' is written.'});
    if (seen.has(key)) ctx.addIssue({code: 'custom', path: ['controls', index], message: placeWords(control) + ' is a control twice.'});
    seen.add(key);
  });
  if (gate.wayBackWrites) {
    const undo = new Map(gate.wayBackWrites.writes.map((write) => [placeKey(write), write]));
    for (const write of gate.preview.writes) {
      const back = undo.get(placeKey(write));
      if (!back) {
        ctx.addIssue({code: 'custom', path: ['wayBackWrites'], message: 'The way back does not undo the write at ' + placeWords(write) + '.'});
      } else if (back.before !== write.after || back.after !== write.before) {
        ctx.addIssue({code: 'custom', path: ['wayBackWrites'], message: 'The way back at ' + placeWords(write) + ' goes from ' + JSON.stringify(back.before) + ' to ' + JSON.stringify(back.after)
          + '; it must go from ' + JSON.stringify(write.after) + ' back to ' + JSON.stringify(write.before) + '.'});
      }
    }
    for (const back of gate.wayBackWrites.writes) {
      if (!written.has(placeKey(back))) ctx.addIssue({code: 'custom', path: ['wayBackWrites'], message: 'The way back writes ' + placeWords(back) + ', which the preview does not write.'});
    }
  }
});
// The answer carries the digest of the exact action it approves or declines.
export const GateAnswered = z.strictObject({op: z.literal('gate.answered'), gateId: Id, answer: z.enum(['approved', 'declined']), digest: Digest, by});
export const WriteApplied = z.strictObject({op: z.literal('write.applied'), gateId: Id, digest: Digest, applied: count, by});
export const ReadbackChecked = z.strictObject({
  op: z.literal('readback.checked'),
  gateId: Id,
  matches: z.boolean(),
  checked: count,
  differences: z.array(FieldDifference).max(500),
  ...readValues,
  by,
}).superRefine(onePlaceEach);
export const CriterionChecked = z.strictObject({
  op: z.literal('criterion.checked'),
  criterionId: Id,
  met: z.boolean(),
  evidence: z.array(Receipt).max(50),
  note: line(600).optional(),
  // A person's attestation answers the request that asked for it.
  requestId: Id.optional(),
  by,
});
// The job waits for the operator: to attest a statement only a person can confirm, to give
// values only a person knows, such as a fix date, to change one input of a scenario, or to
// classify a case as a colleague would. The answer arrives from the operator as
// criterion.checked, fields.recorded (a classification is the one field `class`) or
// scenario.changed.
export const InputRequested = z.strictObject({
  op: z.literal('input.requested'),
  requestId: Id,
  stageId: Id,
  criterionId: Id,
  kind: z.enum(['attest', 'fields', 'scenario', 'classify']),
  prompt: line(600),
  fields: z.array(line(120)).min(1).max(12).optional(),
  scenarioId: Id.optional(),
  // A classify request names the definition and the case, without the case's class.
  definitionId: Id.optional(),
  case: CaseFacts.optional(),
  by,
}).superRefine((request, ctx) => {
  if ((request.kind === 'fields') !== (request.fields !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['fields'], message: 'A request for values names its fields, and no other request does.'});
  }
  if ((request.kind === 'scenario') !== (request.scenarioId !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['scenarioId'], message: 'A request to change a scenario names the scenario, and no other request does.'});
  }
  const classify = request.kind === 'classify';
  if (classify !== (request.definitionId !== undefined) || classify !== (request.case !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['case'], message: 'A request to classify a case names the definition and the case, and no other request does.'});
  }
});
// Named fields of a named subject, each with its sources: a cause's owner and fix date, whether
// an issue affects the next action. Code, a decision or an extraction records what the records
// hold, with a receipt that cites them; a person gives what only a person knows. A generative
// model never records a value.
export const FieldValue = z.strictObject({field: line(120), value: line(600), receipts: z.array(Receipt).max(20)});
export const FieldsRecorded = z.strictObject({
  op: z.literal('fields.recorded'),
  stageId: Id,
  subject: line(200),
  values: z.array(FieldValue).min(1).max(12),
  requestId: Id.optional(),
  by,
}).superRefine((recorded, ctx) => {
  uniqueIds(recorded.values, (value) => value.field, ctx, 'values');
});
// A result made ready for the named recipients: a withhold list for the sender, the owners'
// exceptions. The harness prepares a hand-off and never sends it. It names what it hands
// over: a ledger's rows, selected by their outcomes and listed by key (a ledger is never handed
// over whole); another region, whole; or nothing, with the reason. Nothing is either owed at
// all (no one received the earlier answer), or a ledger has no rows with the outcomes the
// hand-off selects. boundary.ts holds the selection to the ledger's rows.
export const HandoffPrepared = z.strictObject({
  op: z.literal('handoff.prepared'),
  handoffId: Id,
  stageId: Id,
  recipients: z.array(line(120)).min(1).max(12),
  summary: line(600),
  regionId: Id.optional(),
  outcomes: z.array(line(LABEL_MAX)).min(1).max(20).optional(),
  keys: z.array(sourceKey()).min(1).max(500).optional(),
  emptyBecause: line(600).optional(),
  by,
}).superRefine((handoff, ctx) => {
  if (handoff.regionId === undefined && handoff.emptyBecause === undefined) {
    ctx.addIssue({code: 'custom', path: ['regionId'], message: 'A hand-off names the region it hands over, or says why there is nothing to hand over.'});
  }
  if (handoff.regionId === undefined && (handoff.keys !== undefined || handoff.outcomes !== undefined)) {
    ctx.addIssue({code: 'custom', path: ['regionId'], message: 'Handed-over rows belong to a region.'});
  }
  if (handoff.keys !== undefined && handoff.outcomes === undefined) {
    ctx.addIssue({code: 'custom', path: ['outcomes'], message: 'Handed-over rows are selected by their outcomes; name the outcomes.'});
  }
  if (handoff.outcomes !== undefined && handoff.keys === undefined && handoff.emptyBecause === undefined) {
    ctx.addIssue({code: 'custom', path: ['keys'], message: 'A hand-off that selects rows by outcome lists them, or says why there are none.'});
  }
  if (handoff.regionId !== undefined && handoff.emptyBecause !== undefined) {
    if (handoff.outcomes === undefined) ctx.addIssue({code: 'custom', path: ['outcomes'], message: 'An empty hand-off of a region names the outcomes it has no rows with.'});
    if (handoff.keys !== undefined) ctx.addIssue({code: 'custom', path: ['keys'], message: 'An empty hand-off hands over no rows.'});
  }
  if (handoff.keys !== undefined) uniqueIds(handoff.keys, (key) => key, ctx, 'keys');
  if (handoff.outcomes !== undefined) uniqueIds(handoff.outcomes, (outcome) => outcome, ctx, 'outcomes');
});
export const StageEnded = z.strictObject({
  op: z.literal('stage.ended'),
  stageId: Id,
  outcome: z.enum(['complete', 'stopped', 'failed']),
  reason: line(600).optional(),
  ms: count.optional(),
  by,
});
// Done only when every criterion is met. Stopped, failed and refused are named states that
// keep the partial work, and each says why.
export const JobEnded = z.strictObject({
  op: z.literal('job.ended'),
  outcome: z.enum(['done', 'stopped', 'failed', 'refused']),
  criteria: z.array(CriterionResult).max(200),
  reason: line(600).optional(),
  by,
}).superRefine((ended, ctx) => {
  if (ended.outcome === 'done') {
    if (!ended.criteria.length) ctx.addIssue({code: 'custom', path: ['criteria'], message: 'A job is done only against its criteria.'});
    if (ended.criteria.some((criterion) => !criterion.met)) {
      ctx.addIssue({code: 'custom', path: ['criteria'], message: 'A job with an unmet criterion is not done.'});
    }
  } else if (!ended.reason) {
    ctx.addIssue({code: 'custom', path: ['reason'], message: 'A job that ends ' + ended.outcome + ' says why.'});
  }
});

export const CORE_OPS = [
  JobFramed, CriteriaConfirmed, ProgramSet, ProgramAmended, ProgramConfirmed, StageStarted, StageCarried, Status,
  RegionOpened, ProgressOp, RowsResolved, EventPlaced, DivergenceMarked, CausesRanked, FigureSettled,
  ReconciliationSettled, ScenarioSet, ScenarioChanged, ScenarioRecalculated, DefinitionSet, CasesClassified, TeachingChecked,
  CheckSet, CheckReplayed, FactsSettled, DraftWritten, ClaimsChecked, NarrativeDelta, NarrativeDone, ControlsOffered, ControlsApplied, GateRequested, GateAnswered,
  WriteApplied, ReadbackChecked, CriterionChecked, InputRequested, FieldsRecorded, HandoffPrepared, StageEnded, JobEnded,
] as const;

export const CoreOp = z.discriminatedUnion('op', CORE_OPS);

export type ProducerKind = (typeof PRODUCER_KINDS)[number];
export type Producer = z.infer<typeof Producer>;
export type Shape = z.infer<typeof Shape>;
export type Receipt = z.infer<typeof Receipt>;
export type MaterialRef = z.infer<typeof MaterialRef>;
export type Criterion = z.infer<typeof Criterion>;
export type CriterionResult = z.infer<typeof CriterionResult>;
export type JobFrame = z.infer<typeof JobFrame>;
export type Stage = z.infer<typeof Stage>;
export type Program = z.infer<typeof Program>;
export type RowOutcome = z.infer<typeof RowOutcome>;
export type TimelineEvent = z.infer<typeof TimelineEvent>;
export type Step = z.infer<typeof Step>;
export type Difference = z.infer<typeof Difference>;
export type Series = z.infer<typeof Series>;
export type ExactAction = z.infer<typeof ExactAction>;
export type WriteSet = z.infer<typeof WriteSet>;
export type ReplayResult = z.infer<typeof ReplayResult>;
export type FieldValue = z.infer<typeof FieldValue>;
export type CaseFacts = z.infer<typeof CaseFacts>;
export type ClassifiedCase = z.infer<typeof ClassifiedCase>;
export type TaughtCase = z.infer<typeof TaughtCase>;
export type Observation = z.infer<typeof Observation>;
export type SettledFact = z.infer<typeof SettledFact>;
export type DraftSentence = z.infer<typeof DraftSentence>;
export type CoreOp = z.infer<typeof CoreOp>;
export type OpName = CoreOp['op'];
