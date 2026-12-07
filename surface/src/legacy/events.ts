// The legacy events of POST /api/work, exactly as prototype/live.mjs and the modules it
// drives emit them today. These are the schemas the adapter reads before it converts a
// recorded stream to the typed operation stream, so the adapter never guesses a shape.
//
// The answer's object is not re-described here. prototype/work-object.mjs already owns the
// canonical work object, so this file imports validateWorkObject and requires the object to
// be exactly what that function returns: a value whose validation is a no-op is canonical,
// and one that would be normalised is refused rather than silently changed.
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {validateWorkObject} from '../../../prototype/work-object.mjs';
import {LABEL_MAX, SOURCE_STRING_MAX} from '../contracts/stream.ts';

// The canonical work object: whatever validateWorkObject produces. Using the function's own
// return type keeps one source of truth; there is no second, hand-written object schema.
export type WorkObjectValue = ReturnType<typeof validateWorkObject>;

export const WorkObjectValue = z.custom<WorkObjectValue>((value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    return isDeepStrictEqual(validateWorkObject(value), value);
  } catch {
    return false;
  }
}, {message: 'The object is not the canonical work object validateWorkObject returns.'});

// ----------------------------------------------------------------------------- primitives

const text = (max: number) => z.string().max(max);
const nonempty = (max: number) => z.string().min(1).max(max);
const count = z.number().int().min(0);
const id = (max: number) => z.string().min(1).max(max);
// A string the producer copies verbatim from the operator's own material: a record key, a column
// header, or a name made from one. The producer bounds these only by limits.sourceText, so the
// schema uses SOURCE_STRING_MAX rather than a shorter guess that would refuse a real stream.
const sourceString = () => z.string().max(SOURCE_STRING_MAX);
const sourceKey = () => z.string().min(1).max(SOURCE_STRING_MAX);

// Inline evidence the answer carries beside the object.
export const InlineSource = z.strictObject({
  id: id(200),
  title: text(300),
  text: text(40000),
  parentId: id(200).optional(),
});

// An approved or drafted rule. A warned draft keeps its text with empty outcomes; a
// complete rule has 2-6 outcome labels.
export const SkillDefinition = z.strictObject({
  name: nonempty(80),
  instructions: nonempty(2000),
  outcomes: z.array(text(60)).max(6).optional(),
  warning: nonempty(2000).optional(),
});

// --------------------------------------------------------------------------------- status

export const LegacyStatus = z.strictObject({
  type: z.literal('status'),
  message: nonempty(2000),
});

// -------------------------------------------------------------------------- work-preview
//
// Four forms leave /api/work:
//   plan      relational-work opens the worklist before anything is decided
//   deciding  the record whose decision begins now
//   rows      the whole visible prefix, once per decision or batch
//   plain     connector-display copies a snapshot table, with no stage and no counts

export const PreviewRow = z.strictObject({
  cells: z.array(text(20000)).max(100),
  sources: z.array(id(300)).max(100),
  index: count.optional(),
  key: sourceKey().optional(),
});
export type PreviewRow = z.infer<typeof PreviewRow>;

const TallyEntry = z.strictObject({outcome: z.string().max(LABEL_MAX).nullable(), count});

export const PlanPreview = z.strictObject({
  type: z.literal('work-preview'),
  stage: z.literal('plan'),
  title: nonempty(300),
  fields: z.array(sourceString()).min(1).max(100),
  total: count,
  processed: z.literal(0),
  rows: z.array(PreviewRow).max(0),
  slots: z.array(z.strictObject({index: count, key: sourceKey(), cells: z.array(text(20000)).max(100)})).max(500).optional(),
  decisionFields: z.strictObject({record: sourceString(), outcome: sourceString()}).optional(),
}).refine((plan) => plan.decisionFields === undefined
  || (plan.fields.includes(plan.decisionFields.record) && plan.fields.includes(plan.decisionFields.outcome)), {
  // relational-work.mjs:726-732 names the record and decided columns from the same `fields`
  // array it emits, so a decisionFields entry that is not in fields is not a form it can write.
  path: ['decisionFields'],
  message: 'The decided columns must be among the ledger fields.',
});
export type PlanPreview = z.infer<typeof PlanPreview>;

export const DecidingPreview = z.strictObject({
  type: z.literal('work-preview'),
  stage: z.literal('deciding'),
  title: nonempty(300),
  fields: z.array(sourceString()).min(1).max(100),
  total: count,
  processed: count,
  rows: z.array(PreviewRow).max(0),
  deciding: z.strictObject({index: count, key: sourceKey()}),
  tally: z.array(TallyEntry).max(50).optional(),
}).refine((preview) => preview.processed <= preview.total, {
  // relational-work.mjs:854-856 sends total=entityList.length and processed=lastProcessed, which
  // only ever increments once per entity, so processed cannot pass total.
  path: ['processed'],
  message: 'A deciding preview cannot have decided more records than it has.',
});

export const RowsPreview = z.strictObject({
  type: z.literal('work-preview'),
  stage: z.literal('rows'),
  title: nonempty(300),
  fields: z.array(sourceString()).min(1).max(100),
  total: count,
  processed: count,
  rows: z.array(PreviewRow).max(500),
  tally: z.array(TallyEntry).max(50).optional(),
}).refine((preview) => preview.processed <= preview.total, {
  // relational-work.mjs:843-845 sends total=entityList.length and processed=lastProcessed, same
  // guard as the deciding preview above.
  path: ['processed'],
  message: 'A rows preview cannot have decided more records than it has.',
});

export const PlainPreview = z.strictObject({
  type: z.literal('work-preview'),
  title: nonempty(300),
  fields: z.array(sourceString()).min(1).max(100),
  rows: z.array(PreviewRow).max(500),
});

export const LegacyPreview = z.union([PlanPreview, DecidingPreview, RowsPreview, PlainPreview]);
export type LegacyPreview = z.infer<typeof LegacyPreview>;

// ------------------------------------------------------------------------- run steering

export const LegacyRunControl = z.strictObject({
  type: z.literal('run-control'),
  runId: id(120),
  capability: id(200),
  total: count,
  pending: count,
  finished: count,
  owner: z.strictObject({
    field: z.string().max(SOURCE_STRING_MAX).nullable(),
    blank: count,
    filled: count,
    reason: text(600).optional(),
  }),
  controls: z.array(z.strictObject({id: text(80), label: text(120), field: z.string().max(SOURCE_STRING_MAX), state: text(40)})).max(10),
});

export const LegacyAmendment = z.strictObject({
  type: z.literal('amendment'),
  runId: id(120),
  sequence: count,
  control: text(80),
  label: text(120),
  applied: z.literal(true),
  finished: count,
  pending: count,
  order: z.array(z.strictObject({index: count, id: sourceKey()})).max(10000),
});

// ---------------------------------------------------------------------------- terminal

export const LegacyAnswer = z.strictObject({
  type: z.literal('answer'),
  text: text(20000),
  object: WorkObjectValue.nullable(),
  citations: z.array(id(200)).max(200),
  sources: z.array(InlineSource).max(100),
  inputRequest: z.boolean().optional(),
  appliedSkill: SkillDefinition.optional(),
  partial: z.boolean().optional(),
});

export const LegacySkillProposal = z.strictObject({
  type: z.literal('skill-proposal'),
  skill: SkillDefinition,
});

export const LegacyError = z.strictObject({
  type: z.literal('error'),
  message: nonempty(2000),
});

// The union covers every type POST /api/work emits today. /api/ask's `evidence` event and
// the browser's synthetic `run-end`/`cancelled` events never leave /api/work, so they are
// deliberately absent; the adapter names any event that is not here.
export const LegacyEvent = z.union([
  LegacyStatus, LegacyPreview, LegacyRunControl, LegacyAmendment, LegacyAnswer, LegacySkillProposal, LegacyError,
]);
export type LegacyEvent = z.infer<typeof LegacyEvent>;

// Parse by type (and, for a preview, by stage) rather than through the union, so a bad field
// is reported by name instead of as a union's anonymous "invalid input".
export type LegacyParseResult = {ok: true; event: LegacyEvent} | {ok: false; path: string; message: string};

function parseWith<T extends LegacyEvent>(schema: z.ZodType<T>, value: unknown): LegacyParseResult {
  const parsed = schema.safeParse(value);
  if (parsed.success) return {ok: true, event: parsed.data};
  const issue = parsed.error.issues.find((item) => item.path.length > 0) ?? parsed.error.issues[0];
  return {ok: false, path: issue ? issue.path.join('.') : '', message: issue ? issue.message : 'Invalid input'};
}

export function parseLegacyEventValue(value: unknown): LegacyParseResult {
  if (value === null || typeof value !== 'object' || !('type' in value)) {
    return {ok: false, path: '', message: 'Not an object with a type.'};
  }
  switch (value.type) {
    case 'status': return parseWith(LegacyStatus, value);
    case 'run-control': return parseWith(LegacyRunControl, value);
    case 'amendment': return parseWith(LegacyAmendment, value);
    case 'answer': return parseWith(LegacyAnswer, value);
    case 'skill-proposal': return parseWith(LegacySkillProposal, value);
    case 'error': return parseWith(LegacyError, value);
    case 'work-preview': {
      const stage = 'stage' in value ? value.stage : undefined;
      if (stage === 'plan') return parseWith(PlanPreview, value);
      if (stage === 'deciding') return parseWith(DecidingPreview, value);
      if (stage === 'rows') return parseWith(RowsPreview, value);
      if (stage === undefined) return parseWith(PlainPreview, value);
      return {ok: false, path: 'stage', message: 'Unknown work-preview stage ' + String(stage) + '.'};
    }
    default: return {ok: false, path: 'type', message: 'Unknown event type ' + String(value.type) + '.'};
  }
}
