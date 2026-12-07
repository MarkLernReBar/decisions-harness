// Row decisions from grounded entity records.
//
// An independent, smaller alternative to compiling relational criteria into a
// predicate DSL. The caller supplies records it has already joined; this module
// never parses a rule into an evaluator and never rewrites a value. It reads the
// operator's criteria (plus saved conventions), derives one bounded catalog of
// mutually exclusive outcome labels, checks the catalog against the caller's
// typed values, and asks the decision model for one label per entity.
//
// Contract
//   await decideRows({prompt, memories, entities, call, signal, emit, onStart, onDecision}) ->
//     {
//       catalog: [{id, label}],
//       rows: [{
//         identity,            exact identity fields, copied from the input
//         outcome,             the chosen label verbatim, or null when unknown
//         outcomeId,           the catalog id, or null when unknown
//         unknown,             true when no label was supported
//         reason,              assembled from the criterion and the facts; never model prose
//         refs,                source ids the row was decided from
//         facts: [{field, value, source}],  scalars copied from the input
//         checks: [{clause, field, value, op, threshold, holds, supports}],
//                              typed clauses the operator stated, with the value read
//         rejected: [{outcomeId, field, value, op, threshold, holds, clause}],
//                              labels the typed check refused, with the same values
//         ms                   wall time spent deciding this row
//       }],
//       stats: {calls, tokens, ms}
//     }
//
//   prompt    the operator's criteria/disposition, verbatim
//   memories  saved conventions: [{name?, text}] (strings are accepted too)
//   entities  [{identity, record, refs, relations:[{name, sourceId, rows}]}]
//             identity and record hold verbatim scalar fields; relation rows are
//             the matched rows for that entity, and rows:[] means the entity is
//             absent from that source. identity must name at least one field.
//   call      the shared decision-model adapter: complete({messages, schema,
//             maxTokens}, signal) -> {content, tokens}
//   signal    request AbortSignal; an aborted request throws
//   emit      status sink only: ({type:'status', message})
//   onStart   optional streaming sink: (index) once per input entity, at the moment
//             that record is taken from the waiting list and its decision begins, in
//             the same order as onDecision and always before that row's onDecision.
//             It reports a fact the loop already knows; it carries no estimate.
//   onDecision optional streaming sink: (index, decision) once per input entity, in
//             input order, after that row's outcome, refs, facts, checks and
//             rejected trail are final — unknown rows included. The object handed
//             over is the same row returned in `rows`; it is not a copy, so a sink
//             that mutates it changes the result. The catalog is computed once for
//             the whole run, so every call sees the same labels. A sink exception
//             propagates, like emit; nothing is swallowed.
//
// How a row is decided
//   1. Labels. Explicit labels the operator lists ("use the labels A, B, C") are
//      reused verbatim with no catalog call. Otherwise one bounded catalog call
//      returns a positive, a negative and up to four special (missing/blank/
//      absent) labels, each with its own definition.
//   2. Typed check. Each label's definition, or its criterion sentence, is read
//      for three checkable forms: a field that must be blank (or not), a numeric
//      threshold, an equality with a quoted value, and a value that must be
//      absent from a relation. The check reads observed scalars and names the
//      field it read; an ambiguous field is not checked. A label the record
//      contradicts is removed before the model is asked, and the reason it was
//      removed (with its value, operator and threshold) is kept in `rejected`.
//      A generated negative label is checked against the positive condition.
//   3. Choice. One tiny constrained call per entity chooses among the labels the
//      check did not rule out. The reply is a bounded comparison plus the id;
//      the comparison is discarded. If no label survives, or the reply is
//      unreadable twice, the row is unknown, never a pass by default.
//   4. Reason. Assembled from the label's criterion (or the positive condition it
//      failed) and the caller's facts. The model's prose never reaches a row.
//   5. Stream. With onDecision, each finished row is handed to the caller at once,
//      so a UI can draw row i while row i+1 is still being decided.
//
// Limits, all deliberate:
//   - 6 labels, 40 characters and 4 words each; 12 criteria sentences; 4000
//     characters of criteria; 6000 characters of evidence per record; 400
//     characters of assembled reason; 3 model rounds per record including one
//     repair for a truncated or unreadable reply.
//   - facts and refs are copied from the caller's entity. The model chooses an id
//     and writes a short comparison; it cannot write a value, a reference or a
//     reason that reaches the row.
//   - Nothing here names a persona, a job or a field. Field binding is by token
//     overlap with the caller's own field names; all semantics come from the
//     operator's criteria and the caller's join.

export const ROW_DECISION_VERSION = 'row-decision/1.0.0';

const MAX_LABELS = 6;
const MAX_LABEL_CHARS = 40;
const MAX_LABEL_WORDS = 4;
const MAX_PROMPT_CHARS = 4000;
const MAX_EVIDENCE_CHARS = 6000;
const MAX_REASON_CHARS = 400;
const MAX_CRITERIA_SENTENCES = 12;
// Ids are built from [a-z0-9-] only, so this sentinel can never collide with one.
const UNKNOWN = 'unknown_outcome';

const labelSchema = {
  type: 'object',
  properties: {
    label: {type: 'string'},
    meaning: {type: 'string'},
    field: {type: 'string'}
  },
  required: ['label', 'meaning', 'field'],
  additionalProperties: false
};

// The catalog always has a positive and a negative outcome for a present record,
// plus any missing/blank/absent outcome the criteria distinguish. Making that
// structure a schema field rather than a sentence keeps the negative case from
// being dropped, which is what stops a record falling between labels.
const catalogSchema = {
  type: 'object',
  properties: {
    labels: {type: 'array', minItems: 1, maxItems: MAX_LABELS, items: labelSchema},
    fallback: labelSchema
  },
  required: ['labels', 'fallback'],
  additionalProperties: false
};

// The answer is the outcome id and nothing else. A prose rationale is what made
// the reply run into its token limit, and it is not evidence. The human reason is
// assembled from the operator's own criterion sentence and the caller's facts.
// The answer is two small choices: which numbered criterion decides the record,
// and which catalog id that criterion assigns. Both are bounded indexes; there is
// no prose to run into a token limit, and the reason quotes that criterion.
// The model writes one short comparison before the choice, then the id. The
// comparison is bounded to a single sentence and is discarded: it exists so the
// decoder weighs the record before committing, and the row's reason is assembled
// deterministically instead. Without it this 4B model answers before reading and
// latches onto a label that shares a word with a column name.
const choiceSchema = ids => ({
  type: 'object',
  properties: {
    reason: {type: 'string', maxLength: 320},
    choice: {type: 'string', enum: [...ids, UNKNOWN]}
  },
  required: ['reason', 'choice'],
  additionalProperties: false
});

const CATALOG_SYSTEM = [
  'Name every outcome an operator\'s criteria assign to one record, in the order the criteria state them.',
  'fallback: the otherwise/default outcome for a record that meets no other condition. Use an empty label only when the criteria assign every record to a named outcome.',
  'Use the operator\'s own disposition words exactly as written (the outcome after a word like means, needs, mark, becomes, assign or otherwise). Do not rename a disposition after its condition.',
  'A label is the decision or conclusion the criteria ask for, not a value copied from a source column; each label must answer the operator\'s question on its own.',
  'Cover every case the criteria decide, including an otherwise or default outcome and any exception the criteria put first.',
  'Do not invent an outcome for missing, partial or absent data unless the criteria assign a decision to it.',
  'A label is never a value the record already carries: do not label a record with a status, stage, amount or other source value. If two labels would both be true for one record, keep the decision and drop the restatement.',
  'Never use a role word (fallback, default, exception, label) as a label; write the outcome the criteria use.',
  'If the operator puts a precedence word such as first, immediately or always after the outcome, keep the outcome name and drop the modifier.',
  'field: the exact observed field name this outcome tests for a blank or absent value, or an empty string when it tests none. Choose only from the supplied field names.',
  'Use the operator\'s own terms. Each label is 1 to 4 words and distinct. Return 2 to ' + MAX_LABELS + ' labels.',
  'Do not invent records, people, systems, fields or values. Do not write a rule or an expression.',
  'Return only the JSON object.'
].join(' ');

const CHOICE_SYSTEM = [
  'Choose exactly one catalog id for this one record against the operator\'s criteria.',
  'Read the criteria as conditions and outcomes: each label applies when the criteria\'s condition for it holds.',
  'A label is an outcome, never a description of a field. A label may share a word with a column name; that does not make it the column\'s value.',
  'Evaluate every condition against the supplied evidence, including a blank cell and a relation with no rows.',
  'A condition holds only when all of its parts hold; satisfying one part is not enough. Compare any threshold with the record\'s actual value before applying it.',
  'A criterion that names a field applies only to that field: a blank or missing value in a different field never satisfies it, and a shared word in another column is not that field.',
  'When a criterion requires a completed action and the source states a status in another word, a status that means the action finished satisfies it; a planned, scheduled, open or pending status does not.',
  'A relation line lists the rows the source matched. A value a listed row states is present; do not report it as missing, and do not read a value from a row that is not listed. "no matching rows" means the source has no row for this record.',
  'A condition with several parts holds only if every part holds; satisfying one part is not enough.',
  'Choose the label whose condition the evidence satisfies. If no condition holds, choose the unknown id rather than the nearest or last label; never choose a label by default or because it is listed first.',
  'Do not invent records, systems, fields or values.',
  'Return only the JSON object.'
].join(' ');

class RowDecisionError extends Error {}

function fail(message) {
  throw new RowDecisionError(message);
}

function now() {
  return Number(process.hrtime.bigint() / 1000000n);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isScalar(value) {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

function tidy(value) {
  return text(value).replace(/\s+/g, ' ').replace(/^[\s,;:.\u2014-]+|[\s,;:.\u2014-]+$/g, '');
}

function slug(label) {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, MAX_LABEL_CHARS);
  return base || 'label';
}

function checkAbort(signal) {
  if (signal?.aborted) fail('The request was cancelled.');
}

function status(emit, message) {
  if (typeof emit !== 'function') return;
  emit({type: 'status', message});
}

// A label is the operator's own short outcome term. Anything that reads like a
// sentence fragment or an instruction is rejected rather than shown as a label.
function looksLikeLabel(value) {
  const label = tidy(value);
  if (!label || label.length > MAX_LABEL_CHARS) return false;
  if (!/^[A-Z0-9]/.test(label)) return false;
  if (/[;:!?]/.test(label) || /[.]$/.test(label)) return false;
  if (label.split(/\s+/).length > MAX_LABEL_WORDS) return false;
  if (/\b(?:show|give|include|mark|read|use|each|row|rows|evidence|and|or|the)\b$/i.test(label)) return false;
  return true;
}

// Reuses labels the operator actually wrote: a quoted term next to a label cue,
// or a comma list introduced as "use the labels …" / "labels are …". This is the
// only deterministic path; everything else is one bounded catalog call.
export function explicitLabels(prompt) {
  const source = text(prompt);
  const labels = [];
  const add = value => {
    const label = tidy(value);
    if (!looksLikeLabel(label)) return;
    if (labels.some(seen => seen.toLowerCase() === label.toLowerCase())) return;
    labels.push(label);
  };

  for (const match of source.matchAll(/["\u201c\u2018']([^"\u201d\u2019'\n]{1,40})["\u201d\u2019']/g)) {
    const before = source.slice(Math.max(0, match.index - 80), match.index);
    if (!/\b(?:labels?|statuses?|outcomes?|dispositions?|categories?|verdicts?|mark|call (?:it|them))\b/i.test(before)) continue;
    add(match[1]);
  }

  const lists = [
    /\b(?:use|using|with|as|following)\s+(?:the\s+)?(?:labels?|statuses?|outcomes?|dispositions?|categories?|verdicts?)\b\s*(?:are|is|:|\u2014|-)?\s*([^.\n]{1,240})/gi,
    /\b(?:labels?|statuses?|outcomes?|dispositions?|categories?|verdicts?)\s+(?:are|is|:|\u2014|-)\s*([^.\n]{1,240})/gi
  ];
  for (const pattern of lists) {
    for (const match of source.matchAll(pattern)) {
      for (const part of match[1].split(',')) {
        // "Covered and show the evidence for each row" ends at the conjunction.
        add(part.split(/\s+(?:and|or)\s+/i)[0]);
      }
    }
  }
  return labels;
}

function normaliseMemories(memories) {
  if (memories === undefined || memories === null) return [];
  if (!Array.isArray(memories)) fail('memories must be an array.');
  return memories.map((memory, index) => {
    if (typeof memory === 'string') {
      return {name: 'Saved convention ' + (index + 1), text: text(memory).replace(/\s+/g, ' ').trim()};
    }
    if (!isPlainObject(memory)) fail('memories[' + index + '] must be an object or a string.');
    const body = text(memory.text ?? memory.instructions ?? memory.content ?? '').replace(/\s+/g, ' ').trim();
    return {name: tidy(memory.name ?? '') || 'Saved convention ' + (index + 1), text: body};
  }).filter(memory => memory.text);
}

function scalarObject(value, where) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) fail(where + ' must be an object of scalar fields.');
  const copy = {};
  for (const [field, item] of Object.entries(value)) {
    if (!isScalar(item)) fail(where + '.' + field + ' must be a scalar value.');
    copy[field] = item;
  }
  return copy;
}

function normaliseEntity(entity, index) {
  const where = 'entities[' + index + ']';
  if (!isPlainObject(entity)) fail(where + ' must be an object.');
  const identity = scalarObject(entity.identity, where + '.identity');
  if (!Object.keys(identity).length) fail(where + '.identity must name at least one field.');
  const record = scalarObject(entity.record, where + '.record');

  const refs = [];
  for (const value of [].concat(entity.refs ?? entity.sourceIds ?? [])) {
    const source = tidy(value);
    if (source && !refs.includes(source)) refs.push(source);
  }

  const rawRelations = entity.relations ?? [];
  if (!Array.isArray(rawRelations)) fail(where + '.relations must be an array.');
  const relations = rawRelations.map((relation, position) => {
    const label = where + '.relations[' + position + ']';
    if (!isPlainObject(relation)) fail(label + ' must be an object.');
    const sourceId = tidy(relation.sourceId ?? relation.source ?? '');
    if (!sourceId) fail(label + '.sourceId is required.');
    const rows = relation.rows ?? relation.records ?? [];
    if (!Array.isArray(rows)) fail(label + '.rows must be an array.');
    return {
      name: tidy(relation.name ?? '') || sourceId,
      sourceId,
      rows: rows.map((row, rowIndex) => scalarObject(row, label + '.rows[' + rowIndex + ']'))
    };
  });

  const facts = [];
  for (const [field, value] of Object.entries(identity)) facts.push({field, value, source: refs[0] ?? '', relation: ''});
  for (const [field, value] of Object.entries(record)) facts.push({field, value, source: refs[0] ?? '', relation: ''});
  for (const relation of relations) {
    for (const row of relation.rows) {
      for (const [field, value] of Object.entries(row)) {
        facts.push({field, value, source: relation.sourceId, relation: relation.name});
      }
    }
  }

  const allRefs = [...refs];
  for (const relation of relations) if (!allRefs.includes(relation.sourceId)) allRefs.push(relation.sourceId);

  return {identity, record, relations, refs: allRefs, facts, identityFields: Object.keys(identity)};
}

function catalogFromLabels(labels) {
  if (labels.length > MAX_LABELS) {
    fail('The criteria name ' + labels.length + ' labels; at most ' + MAX_LABELS + ' can be decided between.');
  }
  const ids = new Set();
  return labels.map(label => {
    let id = slug(label);
    for (let suffix = 2; ids.has(id); suffix += 1) id = slug(label) + '-' + suffix;
    ids.add(id);
    return {id, label};
  });
}

function parseJson(content, what) {
  const raw = text(content).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  if (!raw) fail('The model returned no ' + what + '.');
  try {
    return JSON.parse(raw);
  } catch {
    fail('The model returned unreadable ' + what + '.');
  }
}

async function ask(call, {messages, schema, maxTokens}, signal) {
  checkAbort(signal);
  const response = await call.complete({messages, schema, maxTokens}, signal);
  checkAbort(signal);
  return {content: response?.content, tokens: Number(response?.tokens) || 0};
}

async function generateCatalog({prompt, memories, fields, call, signal}) {
  const criteria = text(prompt);
  if (!criteria.trim()) fail('A criteria prompt is required to decide rows.');
  if (criteria.length > MAX_PROMPT_CHARS) {
    fail('The criteria prompt is ' + criteria.length + ' characters; at most ' + MAX_PROMPT_CHARS + ' are decided against.');
  }
  const messages = [
    {role: 'system', content: CATALOG_SYSTEM},
    {role: 'user', content: JSON.stringify({
      criteria,
      saved_conventions: memories.map(memory => ({name: memory.name, text: memory.text})),
      fields
    })}
  ];
  const first = await ask(call, {messages, schema: catalogSchema, maxTokens: 360}, signal);
  let tokens = first.tokens;
  try {
    return {catalog: catalogFromReply(parseJson(first.content, 'catalog'), fields), tokens, calls: 1};
  } catch (error) {
    if (!(error instanceof RowDecisionError) || !/unreadable|named no labels|fewer than two|too long/.test(error.message)) throw error;
  }

  const repair = [
    ...messages,
    {role: 'user', content: 'Return only the JSON object with positive, negative and special labels, each {label, meaning}. No prose.'}
  ];
  const second = await ask(call, {messages: repair, schema: catalogSchema, maxTokens: 360}, signal);
  tokens += second.tokens;
  return {catalog: catalogFromReply(parseJson(second.content, 'catalog'), fields), tokens, calls: 2};
}

function catalogFromReply(reply, fields = []) {
  if (!isPlainObject(reply)) fail('The catalog reply was not an object.');
  const raw = Array.isArray(reply.labels) ? [...reply.labels] : null;
  if (!raw) fail('The catalog reply named no labels.');
  if (reply.fallback?.label) raw.push(reply.fallback);
  const labels = [];
  const meanings = new Map();
  const fieldFor = new Map();
  for (const entry of raw) {
    if (!entry) continue;
    const value = typeof entry === 'string' ? entry : entry.label;
    const cleaned = tidy(value);
    const label = cleaned ? cleaned[0].toUpperCase() + cleaned.slice(1) : '';
    if (!label) continue;
    if (label.length > MAX_LABEL_CHARS) fail('The catalog label "' + label.slice(0, 60) + '" is too long.');
    if (label.split(/\s+/).length > MAX_LABEL_WORDS) fail('The catalog label "' + label + '" is too long.');
    if (labels.some(seen => seen.toLowerCase() === label.toLowerCase())) continue;
    labels.push(label);
    const meaning = tidy(typeof entry === 'object' ? entry.meaning : '');
    if (meaning) meanings.set(label, meaning);
    const named = tidy(typeof entry === 'object' ? entry.field : '').toLowerCase();
    if (named) {
      const exact = fields.find(field => field.toLowerCase() === named);
      if (exact) fieldFor.set(label, exact);
    }
  }
  if (labels.length < 2) fail('The catalog reply produced fewer than two usable labels.');
  if (labels.length > MAX_LABELS) labels.length = MAX_LABELS;
  const fallback = tidy(reply.fallback?.label).toLowerCase();
  return catalogFromLabels(labels).map(entry => ({
    ...entry,
    meaning: meanings.get(entry.label) ?? entry.label,
    field: fieldFor.get(entry.label) ?? '',
    polarity: fallback && entry.label.toLowerCase() === fallback ? 'negative' : 'stated'
  }));
}

function hasEvidence(entity) {
  const recorded = Object.values(entity.record).some(value => tidy(value) !== '');
  const matched = entity.relations.some(relation => relation.rows.length);
  return recorded || matched;
}

function valueLines(fields, prefix) {
  const entries = Object.entries(fields);
  if (!entries.length) return prefix + '(none)';
  return entries.map(([field, value]) => prefix + field + ': ' + (tidy(value) === '' ? '(blank)' : text(value))).join('\n');
}

// The record is laid out one value per line rather than as nested JSON: the small
// model reads a blank cell, a matching row and an empty relation far more
// reliably this way, and nothing about the values is changed.
function evidenceLines(entity) {
  const lines = ['Identity', valueLines(entity.identity, '  '), 'Record', valueLines(entity.record, '  ')];
  for (const relation of entity.relations) {
    lines.push('Relation "' + relation.name + '" (source ' + relation.sourceId + '): '
      + (relation.rows.length ? relation.rows.length + ' matching row' + (relation.rows.length === 1 ? '' : 's') : 'no matching rows'));
    relation.rows.forEach((row, index) => {
      lines.push('  Row ' + (index + 1) + '\n' + valueLines(row, '    '));
    });
  }
  return lines.join('\n');
}

const DISPOSITION_CUE = /\b(?:mark|otherwise|assign|hold|clear|classify|treat|label|labels|call it|call them|set to|status is|status becomes|takes? precedence|route|flag|only when)\b/i;

// A conditional clause is where a label is actually assigned; a pure enumeration
// only lists the labels. Conditions are tried first, enumerations last.
const CONDITIONAL_CUE = /\b(?:if|when|unless|otherwise|takes? precedence|mark|assign|route|flag|hold|clear|classify|treat|set to|call it|call them|only when)\b/i;
const LABEL_NOUN = '(?:labels?|statuses?|outcomes?|dispositions?|categories?|verdicts?)';
const LIST_INTRO = new RegExp('\\b(?:use|using|choose|choosing|pick|select|one of|allowed|available|permitted|valid|possible|following|these)\\b[^.\\n]{0,30}\\b' + LABEL_NOUN + '\\b', 'i');
const LIST_DECLARATION = /\b(?:the\s+)?(?:labels|statuses|outcomes|dispositions|categories|verdicts)\s+(?:are|is|:)\b/i;

// Each label is shown next to the operator's own sentence that assigns it. This is
// a lookup over the operator's words, not a compiled rule: no operator, condition
// or value is generated. A generated catalog's own meaning is the fallback.
// An enumeration is a list-introducing instruction that names two or more of the
// catalog's own labels ("use the labels A, B", "allowed outcomes are X, Y"). A
// conditional that happens to contain a label noun and two labels ("if payment
// status is closed mark Hold, otherwise Review") is not an enumeration.
function isLabelEnumeration(sentence, catalog) {
  if (!LIST_INTRO.test(sentence) && !LIST_DECLARATION.test(sentence)) return false;
  const lower = sentence.toLowerCase();
  return catalog.filter(entry => lower.includes(entry.label.toLowerCase())).length >= 2;
}

function bindLabels(catalog, clauses) {
  const bound = new Map();
  const all = clauses.map((sentence, index) => ({sentence, index}));
  const enumerations = all.filter(candidate => isLabelEnumeration(candidate.sentence, catalog));
  const rest = all.filter(candidate => !enumerations.includes(candidate));
  const conditions = rest.filter(candidate => CONDITIONAL_CUE.test(candidate.sentence));
  // Conditions first, then other non-enumerating sentences, then the enumeration
  // itself only when nothing else names the label.
  const tiers = [conditions, rest, enumerations].filter(tier => tier.length);

  for (const entry of catalog) {
    const words = entry.label.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 3);
    let best = null;
    for (const tier of tiers) {
      for (const candidate of tier) {
        const lower = candidate.sentence.toLowerCase();
        const hits = words.filter(word => lower.includes(word)).length;
        if (!hits) continue;
        const score = hits * 2 + (DISPOSITION_CUE.test(candidate.sentence) ? 1 : 0);
        if (!best || score > best.score) best = {index: candidate.index, sentence: candidate.sentence, score, source: 'criterion'};
      }
      if (best) break;
    }
    if (entry.meaning && tidy(entry.meaning) && entry.meaning !== entry.label) {
      // A generated label carries its own definition, which states the condition
      // more precisely than any single criterion sentence.
      bound.set(entry.id, {index: -1, sentence: tidy(entry.meaning), source: 'meaning'});
    } else if (best) bound.set(entry.id, best);
  }
  return bound;
}

async function decideEntity({entity, catalog, prompt, memories, call, signal, bound}) {
  const criteria = text(prompt);
  const saved = memories.length
    ? memories.map(memory => '- ' + memory.name + ': ' + memory.text).join('\n')
    : '(none)';
  const catalogLines = catalog
    .map(entry => {
      const binding = bound.get(entry.id);
      return '- ' + entry.id + ' | ' + entry.label + ' | ' + (binding ? binding.sentence : (entry.meaning ?? entry.label));
    })
    .join('\n');
  const clauses = criteria.split(/(?<=[.!?])\s+/).map(tidy).filter(Boolean);
  if (clauses.length > MAX_CRITERIA_SENTENCES) {
    fail('The criteria prompt has ' + clauses.length + ' sentences; the bounded decision reads at most '
      + MAX_CRITERIA_SENTENCES + '.');
  }
  const numbered = clauses.map((line, index) => (index + 1) + '. ' + line).join('\n');
  const body = [
    'Criteria:', numbered, '',
    'Saved conventions:', saved, '',
    'Catalog (choose exactly one id):', catalogLines, '',
    'Evidence for this record:', evidenceLines(entity)
  ].join('\n');
  if (body.length > MAX_EVIDENCE_CHARS) {
    fail('One record needs ' + body.length + ' characters of evidence; at most ' + MAX_EVIDENCE_CHARS + ' are decided from.');
  }
  const ids = catalog.map(entry => entry.id);
  let tokens = 0;
  let calls = 0;
  let failure = null;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const messages = [
      {role: 'system', content: CHOICE_SYSTEM},
      {role: 'user', content: body}
    ];
    if (attempt > 0) {
      messages.push({role: 'user', content: 'Return only one JSON object: reason (two sentences, at most 30 words) and choice, one of '
        + JSON.stringify([...ids, UNKNOWN]) + '.'});
    }
    let reply;
    try {
      const answer = await ask(call, {messages, schema: choiceSchema(ids), maxTokens: 128}, signal);
      tokens += answer.tokens;
      calls += 1;
      reply = readChoice(answer.content, ids);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!(error instanceof RowDecisionError || /cut off|stopped before finishing|empty|length/i.test(error.message))) throw error;
      failure = error;
      continue;
    }
    return {reply, tokens, calls};
  }
  throw new Error('The row decision could not be read for one record. ' + (failure?.message ?? ''));
}

// The human reason is assembled, not generated: the operator's own criterion
// sentence (the first one that names the chosen label) plus the caller's verbatim
// facts. No model prose survives into a row.
function nextIndex(schedule, pending) {
  if (!schedule) return pending[0];
  const index = schedule.pick(pending.slice());
  if (!pending.includes(index)) fail('The run schedule picked a record that is not waiting to be decided.');
  return index;
}

function evidenceSummary(facts) {
  const seen = new Set();
  const parts = [];
  for (const fact of facts) {
    const value = tidy(fact.value);
    if (!value) continue;
    const key = fact.field + '\u0000' + value;
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(fact.field + ' ' + text(fact.value));
    if (parts.length === 4) break;
  }
  return parts.join('; ');
}

function readChoice(content, ids) {
  const reply = parseJson(content, 'decision');
  if (!isPlainObject(reply)) fail('The decision reply was not an object.');
  const choice = text(reply.choice).trim();
  if (choice !== UNKNOWN && !ids.includes(choice)) fail('The decision reply chose an id outside the catalog.');
  return {choice, comparison: tidy(reply.reason).slice(0, 220)};
}

function reasonFor({label, binding, against, checks, facts, unknown}) {
  const seen = evidenceSummary(facts);
  if (unknown) {
    return ('No catalog label was supported by the supplied evidence.'
      + (seen ? ' Read: ' + seen + '.' : '')).slice(0, 300);
  }
  let head;
  if (against) {
    const defeated = checks.filter(check => check.supports).map(checkPhrase);
    head = label + ' \u2014 the record does not meet ' + against.label + ': '
      + (defeated.length ? defeated.join('; ') : against.sentence);
  } else if (binding) {
    head = label + ' \u2014 '
      + (binding.index >= 0 ? 'criterion ' + (binding.index + 1) + ': ' : '') + binding.sentence;
  } else {
    head = label + ' \u2014 decided from the supplied record.';
  }
  const full = head + (seen ? ' Evidence: ' + seen + '.' : '');
  return full.length > MAX_REASON_CHARS ? full.slice(0, MAX_REASON_CHARS - 1) + '\u2026' : full;
}

function identityText(identity) {
  const values = Object.values(identity).map(tidy).filter(Boolean);
  const joined = values.join(' \u00b7 ');
  return joined.length > 80 ? joined.slice(0, 77) + '\u2026' : joined;
}


// ---------------------------------------------------------------------------
// Typed consistency check
//
// The model's label is checked against the caller's observed values when the
// operator's own sentence states a checkable clause: a field that must be blank,
// a numeric threshold, or a value that must be absent from a relation. The check
// reads the operator's words and the caller's typed scalars; it generates no rule,
// no predicate and no expression. A clause outside those three forms is left to
// the model, and a field that does not resolve unambiguously is not checked.
// ---------------------------------------------------------------------------

const CHECK_STOP = new Set(['blank', 'empty', 'missing', 'no', 'without', 'the', 'a', 'an', 'is', 'are', 'was',
  'were', 'be', 'been', 'not', 'filled', 'present', 'set', 'has', 'have', 'had', 'if', 'when', 'and', 'or', 'than',
  'then', 'exactly', 'only', 'same', 'its', 'their', 'this', 'that', 'with', 'from', 'into', 'each', 'any', 'all',
  'more', 'less', 'older', 'younger', 'greater', 'fewer', 'over', 'under', 'above', 'below', 'takes', 'precedence']);

function checkTokens(phrase) {
  return phrase.toLowerCase().split(/[^a-z0-9]+/)
    .filter(token => token.length >= 3 && !CHECK_STOP.has(token));
}

function fieldNamesOf(entity) {
  // The join key names the record; it is not evidence about the record's state, so
  // a blank/absence clause is never bound to it.
  const names = new Set(Object.keys(entity.record));
  for (const relation of entity.relations) {
    for (const row of relation.rows) for (const field of Object.keys(row)) names.add(field);
  }
  return [...names];
}

// Resolve a clause phrase to one observed field. Ambiguity is refused, not guessed.
function resolveField(phrase, entity) {
  const tokens = checkTokens(phrase);
  if (!tokens.length) return '';
  const scored = fieldNamesOf(entity).map(name => {
    const nameTokens = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const hits = tokens.filter(token => nameTokens.some(part => part.startsWith(token) || token.startsWith(part))).length;
    return {name, hits};
  }).filter(entry => entry.hits > 0).sort((left, right) => right.hits - left.hits);
  if (!scored.length) return '';
  if (scored.length > 1 && scored[0].hits === scored[1].hits) return '';
  return scored[0].name;
}

function observed(entity, field) {
  const facts = entity.facts.filter(fact => fact.field === field);
  return facts.find(fact => fact.relation === '') ?? facts[0] ?? null;
}

function numberFrom(value) {
  const raw = text(value).replace(/[,\s$%]/g, '');
  if (!raw) return null;
  const value1 = Number(raw);
  return Number.isFinite(value1) ? value1 : null;
}

const THRESHOLD = /\b(at\s+least|at\s+most|older\s+than|younger\s+than|greater\s+than|less\s+than|more\s+than|fewer\s+than|over|under|above|below|exceeds?)\s*(\d+(?:\.\d+)?)\s*([a-z][a-z0-9]*)?/gi;
const THRESHOLD_SUFFIX = /(\d+(?:\.\d+)?)\s+[a-z]+\s+or\s+(more|less|older|younger)/gi;

function thresholdOp(phrase) {
  const lower = phrase.toLowerCase().replace(/\s+/g, ' ');
  if (lower.startsWith('at least') || lower.includes('or more') || lower.includes('or older')) return 'at-least';
  if (lower.startsWith('at most') || lower.includes('or less') || lower.includes('or younger')) return 'at-most';
  if (/older|greater|more|over|above|exceed/.test(lower)) return 'greater-than';
  if (/younger|less|fewer|under|below/.test(lower)) return 'less-than';
  return '';
}

function thresholdHolds(op, value, threshold) {
  if (op === 'at-least') return value >= threshold;
  if (op === 'at-most') return value <= threshold;
  if (op === 'greater-than') return value > threshold;
  if (op === 'less-than') return value < threshold;
  return true;
}

function relationText(entity) {
  return entity.relations.flatMap(relation => relation.rows.map(row => Object.values(row).map(text).join(' ').toLowerCase()));
}

// Returns every check the clause states, each with the observed value it read.
// A generated negative label means "the positive condition does not hold", so it
// is checked against the positive label's own definition rather than against the
// negative's wording, which otherwise tends to restate the missing/blank cases.
function checksForLabel(entry, catalog, bound, entity) {
  if (entry.polarity === 'negative') {
    // The otherwise/default outcome means "no other outcome applies". It is
    // contradicted only when another label's whole condition was evaluated and
    // holds; a partly-evaluated condition leaves the default open.
    for (const other of catalog) {
      if (other.id === entry.id) continue;
      const binding = bound.get(other.id);
      if (!binding) continue;
      const evaluated = evaluateChecks(binding.sentence, entity, other.field);
      if (evaluated.complete && evaluated.checks.length && evaluated.checks.every(check => check.holds)) {
        return {
          checks: evaluated.checks.map(check => ({...check, supports: false})),
          violations: evaluated.checks.map(check => ({outcomeId: entry.id, via: other.id, ...check})),
          against: {label: other.label, sentence: binding.sentence}
        };
      }
    }
    return {checks: [], violations: [], against: null};
  }
  const binding = bound.get(entry.id);
  const evaluated = binding ? evaluateChecks(binding.sentence, entity, entry.field) : {checks: [], complete: true};
  return {
    checks: evaluated.checks.map(check => ({...check, supports: check.holds})),
    violations: evaluated.checks.filter(check => !check.holds).map(check => ({outcomeId: entry.id, ...check})),
    against: null
  };
}

// One deterministic sentence for a check, so a row never carries model prose.
function checkPhrase(check) {
  const value = tidy(check.value) || 'blank';
  switch (check.op) {
    case 'equals': return check.field + ' is ' + value + ', not ' + check.threshold;
    case 'not-equals': return check.field + ' is ' + value + ' (wanted not ' + check.threshold + ')';
    case 'blank': return check.field + ' is ' + value + ', not blank';
    case 'not-blank': return check.field + ' is blank';
    case 'greater-than': return check.field + ' is ' + value + ', not greater than ' + check.threshold;
    case 'less-than': return check.field + ' is ' + value + ', not less than ' + check.threshold;
    case 'at-least': return check.field + ' is ' + value + ', below ' + check.threshold;
    case 'at-most': return check.field + ' is ' + value + ', above ' + check.threshold;
    case 'absent': return check.field + ' is present';
    default: return check.field + ' is ' + value;
  }
}


// A completed-action predicate is read from a related row's own named fields: the
// activity/type value and the status/state value, on the same row. Matching is
// full token equality after two documented aliases (Phone = phone call, Done =
// completed); every other word in the criterion must also be present, so
// "outbound phone call" does not match "Phone", "Phone survey" is not a phone
// call, and a value in a field that is not a status never completes anything.
// Anything outside that shape stays inconclusive and is left to the model.
const COMPLETION_SUPPORTED = new Set(['completed', 'complete', 'done', 'finished']);
const COMPLETION_UNSUPPORTED = new Set(['closed', 'resolved']);
const ACTIVITY_FIELD = /\b(?:activity|activities|type|kind|channel|category|action|event)\b/i;
const STATE_FIELD = /\b(?:status|state|stage|result)\b/i;
const STATE_POSITIVE = new Set(['completed', 'complete', 'done', 'finished', 'succeeded', 'success']);
const STATE_NEGATIVE = new Set(['planned', 'scheduled', 'open', 'pending', 'inprogress', 'started', 'notstarted',
  'cancelled', 'canceled', 'missed', 'failed', 'notcompleted', 'incomplete', 'todo', 'queued', 'backlog']);

function activityTokensOf(value) {
  return String(value).toLowerCase().split(/[^a-z0-9]+/)
    .filter(token => token.length > 1)
    .map(token => (token.length > 3 && token.endsWith('s') ? token.slice(0, -1) : token));
}

// The two aliases the check is allowed to make; everything else must match exactly.
function canonicalActivity(tokens) {
  const set = new Set(tokens);
  if (set.size === 2 && set.has('phone') && set.has('call')) return 'phone';
  return [...set].sort().join(' ');
}

function stateClass(value) {
  const word = String(value).toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!word) return 'unknown';
  if (STATE_POSITIVE.has(word)) return 'positive';
  if (STATE_NEGATIVE.has(word)) return 'negative';
  return 'unknown';
}

function fieldWithRole(row, pattern) {
  const fields = Object.keys(row).filter(field => pattern.test(field));
  return fields.length === 1 ? fields[0] : '';
}

function evaluateChecks(clause, entity, fallbackField = '') {
  const checks = [];
  let complete = true;
  const knownFields = fieldNamesOf(entity);
  const usableFallback = fallbackField && knownFields.includes(fallbackField) ? fallbackField : '';
  const sentence = tidy(clause);
  if (!sentence) return {checks, complete};
  const seen = new Set();
  const record = check => {
    const key = [check.field, check.op, check.threshold, check.value].join('\u0000');
    if (seen.has(key)) return;
    seen.add(key);
    checks.push({clause: sentence, ...check});
  };

  for (const match of sentence.matchAll(THRESHOLD)) {
    const phrase = `${match[1]} ${match[2]} ${match[3] ?? ''}`.trim();
    const op = thresholdOp(phrase);
    const threshold = Number(match[2]);
    const field = resolveField(match[3] || '', entity) || resolveField(match[1], entity);
    const fact = field ? observed(entity, field) : null;
    if (!op || !fact) { complete = false; continue; }
    const value = numberFrom(fact.value);
    if (value === null) { complete = false; continue; }
    record({field, value: fact.value, op, threshold, holds: thresholdHolds(op, value, threshold)});
  }
  for (const match of sentence.matchAll(THRESHOLD_SUFFIX)) {
    const op = thresholdOp(match[2]);
    const threshold = Number(match[1]);
    const field = resolveField(match[0].replace(/[\d.]+/g, ' '), entity);
    const fact = field ? observed(entity, field) : null;
    if (!op || !fact) { complete = false; continue; }
    const value = numberFrom(fact.value);
    if (value === null) { complete = false; continue; }
    record({field, value: fact.value, op, threshold, holds: thresholdHolds(op, value, threshold)});
  }

  const equals = /\b([a-z][a-z0-9 ]{0,40}?)\s+(?:is|are|equals?|exactly|matches)\s+["\u201c']([^"\u201d']{1,40})["\u201d']/i.exec(sentence);
  if (equals) {
    const field = resolveField(equals[1], entity);
    const fact = field ? observed(entity, field) : null;
    if (!fact) complete = false;
    if (fact) {
      const same = tidy(fact.value).toLowerCase() === tidy(equals[2]).toLowerCase();
      const negated = /\bnot\b/i.test(equals[1]);
      record({
        field,
        value: fact.value,
        op: negated ? 'not-equals' : 'equals',
        threshold: equals[2],
        holds: negated ? !same : same
      });
    }
  }

  const unassigned = /\b(?:unassigned|unowned|unclaimed|unallocated|unrouted|not\s+assigned|not\s+owned)\b/i.exec(sentence);
  if (unassigned) {
    const field = usableFallback
      || resolveField(sentence.slice(Math.max(0, unassigned.index - 40), unassigned.index + 40), entity);
    const fact = field ? observed(entity, field) : null;
    if (!fact) complete = false;
    else record({field, value: fact.value, op: 'blank', threshold: null, holds: tidy(fact.value) === ''});
  }

  const blankPatterns = [
    /\b(?:blank|empty|missing)\s+([a-z][a-z0-9 -]{0,40})/i,
    /\b([a-z][a-z0-9 -]{0,40})\s+(?:is|are|stays?|remains?)\s+(?:blank|empty|missing)\b/i
  ];
  for (const pattern of blankPatterns) {
    const match = pattern.exec(sentence);
    if (!match) continue;
    const field = resolveField(match[1], entity) || usableFallback;
    const fact = field ? observed(entity, field) : null;
    if (!fact) { complete = false; continue; }
    record({field, value: fact.value, op: 'blank', threshold: null, holds: tidy(fact.value) === ''});
  }

  const nonBlank = /\b([a-z][a-z0-9 -]{0,40})\s+(?:is|are)\s+(?:not\s+blank|filled|present|set)\b/i.exec(sentence);
  if (nonBlank) {
    const field = resolveField(nonBlank[1], entity);
    const fact = field ? observed(entity, field) : null;
    if (!fact) complete = false;
    if (fact) record({field, value: fact.value, op: 'not-blank', threshold: null, holds: tidy(fact.value) !== ''});
  }

  // "no completed check in the source": the absence is contradicted only when a
  // matched row itself states the named value.
  const absent = /\b(?:no|without)\s+([a-z][a-z0-9 -]{0,60})/i.exec(sentence);
  if (absent) {
    // The captured phrase ends where the consequent starts ("... phone call needs
    // Follow up"), so the action tokens are the object only.
    const phrase = absent[1].split(/\s+(?:in|from|on|for|with|that|which|and|needs?|requires?|must|should|is|are|was|were|means?|marks?|becomes?|gets?|then|unless|otherwise|if|when|to|will|can|would|could)\s+/i)[0];
    const field = resolveField(phrase, entity);
    if (field) {
      // A column that already records presence/absence ("Completed outbound call:
      // No") is read as the answer it carries, not as text that must be empty.
      const fact = observed(entity, field);
      if (fact) {
        const stated = tidy(fact.value).toLowerCase();
        const negative = stated === '' || ['no', 'false', 'none', 'not', 'n', '0'].includes(stated);
        record({field, value: fact.value, op: 'absent', threshold: null, holds: negative});
      }
    } else {
      const completionWords = checkTokens(phrase).filter(token => COMPLETION_SUPPORTED.has(token) || COMPLETION_UNSUPPORTED.has(token));
      if (completionWords.length) {
        const supported = completionWords.every(token => COMPLETION_SUPPORTED.has(token));
        const wantedActivity = canonicalActivity(activityTokensOf(phrase
          .split(/\s+/).filter(token => !COMPLETION_SUPPORTED.has(token.toLowerCase()) && !COMPLETION_UNSUPPORTED.has(token.toLowerCase())).join(' ')));
        let positiveRow = null;
        let anyRow = false;
        let unsupported = !supported || !wantedActivity;
        for (const relation of entity.relations) {
          for (const row of relation.rows) {
            anyRow = true;
            const activityField = fieldWithRole(row, ACTIVITY_FIELD);
            const stateField = fieldWithRole(row, STATE_FIELD);
            if (!activityField || !stateField) { unsupported = true; continue; }
            if (canonicalActivity(activityTokensOf(row[activityField])) !== wantedActivity) continue;
            if (stateClass(row[stateField]) === 'positive') positiveRow = row;
          }
        }
        if (positiveRow) {
          record({
            field: phrase,
            value: Object.values(positiveRow).map(text).join(' '),
            op: 'absent',
            threshold: null,
            holds: false
          });
        } else if (!entity.relations.length || anyRow || unsupported) {
          // An unsupported concept, a named-field gap, a row in another state or for
          // another activity: none of these proves the completed action is absent.
          complete = false;
        } else {
          record({field: phrase, value: '', op: 'absent', threshold: null, holds: true});
        }
      }
      const tokens = checkTokens(phrase);
      const rows = relationText(entity);
      let matched = tokens.length
        ? rows.find(rowText => tokens.every(token => rowText.includes(token)))
        : undefined;
      // "no current row" is contradicted by a matched row whose source the phrase
      // names, even when the row's own columns do not repeat the phrase's words.
      if (!matched && /\b(?:row|rows|record|records)\b/i.test(phrase)) {
        const named = entity.relations.filter(relation => relation.rows.length
          && checkTokens(phrase).some(token => (relation.name + ' ' + relation.sourceId).toLowerCase().includes(token)));
        const any = named.length ? named : entity.relations.filter(relation => relation.rows.length);
        if (any.length) matched = any[0].rows.map(row => Object.values(row).map(text).join(' ')).join(' | ');
      }
      if (completionWords.length) {
        // handled above by the typed completed-action check
      } else if (matched) {
        record({field: phrase, value: matched, op: 'absent', threshold: null, holds: false});
      } else if (!entity.relations.length || rows.length) {
        // No source was supplied, or a row states the concept in other words
        // ("Done" for "completed"). Neither proves absence, so the check is
        // inconclusive and the decision is left to the model.
        complete = false;
      } else {
        record({field: phrase, value: '', op: 'absent', threshold: null, holds: true});
      }
    }
  }

  return {checks, complete};
}

export async function decideRows({prompt, memories, entities, call, signal, emit, onStart, onDecision, schedule} = {}) {
  if (schedule !== undefined && (schedule === null || typeof schedule.pick !== 'function')) fail('schedule must offer pick(pending) when provided.');
  if (!call || typeof call.complete !== 'function') fail('A decision-model adapter with complete() is required.');
  if (onStart !== undefined && typeof onStart !== 'function') fail('onStart must be a function when provided.');
  if (onDecision !== undefined && typeof onDecision !== 'function') fail('onDecision must be a function when provided.');
  if (!Array.isArray(entities) || !entities.length) fail('entities must be a non-empty array.');
  const criteria = text(prompt);
  if (!criteria.trim()) fail('A criteria prompt is required to decide rows.');
  const conventions = normaliseMemories(memories);
  const normalised = entities.map((entity, index) => normaliseEntity(entity, index));
  checkAbort(signal);

  const started = now();
  status(emit, 'Reading the operator criteria\u2026');
  const explicit = explicitLabels(criteria);
  let catalog;
  let calls = 0;
  let tokens = 0;
  if (explicit.length >= 2) {
    catalog = catalogFromLabels(explicit).map(entry => ({...entry, meaning: entry.label, polarity: 'stated'}));
  } else {
    status(emit, 'Naming the outcome labels\u2026');
    const fields = [...new Set(normalised.flatMap(entity => [
      ...Object.keys(entity.record),
      ...entity.relations.flatMap(relation => relation.rows.flatMap(row => Object.keys(row)))
    ]))].slice(0, 40);
    const generated = await generateCatalog({prompt: criteria, memories: conventions, fields, call, signal});
    catalog = generated.catalog;
    calls += generated.calls;
    tokens += generated.tokens;
  }

  const byId = new Map(catalog.map(entry => [entry.id, entry.label]));
  const clauses = criteria.split(/(?<=[.!?])\s+/).map(tidy).filter(Boolean);
  const bound = bindLabels(catalog, clauses);
  // The otherwise/default word in the sentence that assigns a label marks the
  // fallback outcome; every other label is checked against its own condition.
  for (const entry of catalog) {
    const sentence = bound.get(entry.id)?.sentence ?? '';
    entry.polarity = /\b(?:otherwise|else|default|all other|remaining|everything else)\b/i.test(sentence)
      ? 'negative'
      : (entry.polarity ?? 'stated');
  }
  const publish = (index, row) => {
    if (onDecision) onDecision(index, row);
  };
  status(emit, 'Deciding ' + normalised.length + ' record' + (normalised.length === 1 ? '' : 's') + '\u2026');
  const manyRows = normalised.length > 12;
  // Rows are stored at their input index, so row i stays entity i however the records are
  // scheduled. A schedule may reorder the records that have not started; it cannot skip or
  // repeat one.
  const rows = new Array(normalised.length);
  const pending = normalised.map((_, index) => index);
  let scheduled = 0;
  while (pending.length) {
    const index = nextIndex(schedule, pending);
    pending.splice(pending.indexOf(index), 1);
    const entity = normalised[index];
    scheduled += 1;
    checkAbort(signal);
    const label = identityText(entity.identity) || 'record ' + (index + 1);
    if (!manyRows) status(emit, 'Deciding ' + label + ' (' + scheduled + '/' + normalised.length + ')\u2026');
    if (onStart) onStart(index);
    const rowStarted = now();

    if (!hasEvidence(entity)) {
      rows[index] = {
        identity: entity.identity,
        outcome: null,
        outcomeId: null,
        unknown: true,
        reason: 'No evidence was supplied for this record.',
        refs: entity.refs,
        facts: entity.facts,
        checks: [],
        rejected: [],
        ms: now() - rowStarted
      };
      publish(index, rows[index]);
      continue;
    }

    const rejected = [];
    // A label whose own stated clause already contradicts observed data cannot be
    // chosen, so it is removed before the model is asked. The model then decides
    // among candidates that the record does not rule out.
    const remaining = catalog.filter(entry => {
      const {violations} = checksForLabel(entry, catalog, bound, entity);
      rejected.push(...violations);
      return !violations.length;
    });
    let decided = null;
    let checks = [];
    let against = null;
    if (!remaining.length) {
      decided = {reply: {choice: UNKNOWN}, calls: 0, tokens: 0};
    } else {
      decided = await decideEntity({entity, catalog: remaining, prompt: criteria, memories: conventions, call, signal, bound});
      calls += decided.calls;
      tokens += decided.tokens;
      checkAbort(signal);
      if (decided.reply.choice !== UNKNOWN) {
        const entry = catalog.find(item => item.id === decided.reply.choice);
        const evaluated = checksForLabel(entry, catalog, bound, entity);
        checks = evaluated.checks;
        against = evaluated.against;
        if (evaluated.violations.length) {
          // The label survived the pre-filter but the check disagrees; it is not a
          // result. The row becomes unknown rather than a pass.
          rejected.push(...evaluated.violations);
          decided = {reply: {choice: UNKNOWN}, calls: 0, tokens: 0};
          checks = [];
        }
      }
    }
    let unknown = decided.reply.choice === UNKNOWN;
    // A surviving label whose check does not support it is not a result. The row
    // becomes unknown rather than a pass.
    if (!unknown && checks.some(check => !check.supports)) unknown = true;
    const outcome = unknown ? null : byId.get(decided.reply.choice) ?? null;
    rows[index] = {
      identity: entity.identity,
      outcome,
      outcomeId: unknown ? null : decided.reply.choice,
      unknown,
      reason: reasonFor({label: outcome ?? '', binding: bound.get(decided.reply.choice), against,
        checks, facts: entity.facts, unknown}),
      refs: entity.refs,
      facts: entity.facts,
      checks,
      rejected,
      ms: now() - rowStarted
    };
    publish(index, rows[index]);
  }

  return {
    catalog: catalog.map(entry => ({id: entry.id, label: entry.label})),
    rows,
    stats: {calls, tokens, ms: now() - started}
  };
}

export {RowDecisionError, MAX_LABELS, MAX_LABEL_CHARS, UNKNOWN};
