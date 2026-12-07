// Saved-object views: turn an existing work object into a board, a count chart or
// an explorer without regenerating a single row.
//
// Contract
//   await designView({input, call, signal, emit}) ->
//     null                          not a view request; continue ordinary inference
//     {text, object, citations, inlineSources}
//                                   `object` is the same object with a validated
//                                   `viewSpec` added. Fields, rows, notes, blocks,
//                                   formulas and edits are copied unchanged. Checklist
//                                   ticks live in object.viewState, scoped to the
//                                   revision; validateViewState normalises them.
//
// The decision is two-stage, and the model is never trusted with data:
//   1. A deterministic gate decides whether this is a view request at all. Data
//      changes, row filters, sorts and ordinary questions are left to the ordinary
//      routes, even when they mention a field. This matters more than catching
//      every possible phrasing: intercepting an edit is worse than missing a view.
//   2. A model may choose the kind and the group/filter fields from the object's
//      actual headers. Every reply is resolved against those headers and validated
//      by validateViewSpec; an invalid reply is repaired once, then replaced by a
//      field choice derived from the rows themselves.
//
// The declarative spec is deliberately small, so the renderer can draw it without
// executing anything:
//   board     {version, kind, groupBy}
//   chart     {version, kind, groupBy}
//   explorer  {version, kind, columns, facets}
//   document  {version, kind}          every field, read as a one-page memo
//   checklist {version, kind}          every field, one checkable row per record
// Every field name in it must exist on the object. A checklist's tick state is not part
// of the spec: it lives on the work object as viewState, scoped to that revision.
//
// This module has no browser or network access of its own, and imports nothing, so
// work-object.mjs can import validateViewSpec without a cycle.

export const VIEW_SPEC_VERSION = 1;
export const VIEW_STATE_VERSION = 1;
export const VIEW_KINDS = ['board', 'chart', 'explorer', 'document', 'checklist'];

export const viewLimits = {
  fields: 20,
  columns: 8,
  facets: 5,
  boardLanes: 60,
  facetValues: 50,
  field: 60
};

export class ViewInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ViewInputError';
    this.status = 400;
  }
}

// ---------------------------------------------------------------------------
// Intent gate
// ---------------------------------------------------------------------------

// A board in "board meeting" or "board deck" is an audience, not a view.
const viewNoun = /\b(?:board(?!\s+(?:meeting|deck|packet|report|memo|update|member|members|of directors))|kanban|swim\s?lane|chart|graph|histogram|plot|explorer|explore|browse|pivot(?:\s+table)?|visuali[sz]ation|visuali[sz]e|memo|one[-\s]page(?:\s+review)?(?:\s+(?:memo|brief|summary))?|one[-\s]pager|document|write[-\s]?up|handoff note|review memo|checklist|check list|sign[-\s]?off(?:\s+list|\s+checklist)?)\b/i;
const groupVerb = /\b(?:group|grouped|grouping|regroup|breakdown|break[^.\n]{0,20}down|count|counts|summari[sz]e|summarise|aggregate|pivot)\b[^.\n]{0,28}\bby\b/i;
const convertVerb = /\b(?:turn|make|convert|switch|change|show|display|render|present|reformat|format)\b[^.\n]{0,60}\b(?:into|as)\b[^.\n]{0,40}\b(?:board|kanban|chart|graph|histogram|plot|explorer|pivot|memo|document|one[-\s]page|checklist|sign[-\s]?off)\b/i;

// A request to change what the table contains, rather than how it is shown.
const rowOrFieldWrite = /\b(?:add|remove|delete|insert|append|drop|rename|overwrite|correct|fill(?:\s+in)?)\b[^.\n]{0,48}\b(?:row|rows|record|records|column|columns|field|fields|cell|cells|value|values|note|notes)\b/i;
const writeTo = /\b(?:change|update|set|edit|revise|replace|rewrite)\b[^.\n]{0,90}\b(?:to|as)\b/i;
const rowFilter = /\b(?:only|filter|filtered|filtering|exclude|excluding|hide|hidden|without|sort|sorted|order(?:ed)?\s+by|top\s+\d+|bottom\s+\d+|first\s+\d+|last\s+\d+)\b/i;
const rowsWhere = /\b(?:show|keep|list|display)\b[^.\n]{0,30}\b(?:rows?|records?)\b[^.\n]{0,20}\bwhere\b/i;

// Counts are always row counts. A request for a different measure is answered with
// an explanation, never with a count that looks like the requested total.
const unsupportedMeasure = /\b(?:sum|total|average|mean|median|minimum|maximum|min|max|percent(?:age)?|share|ratio)\b[^.\n]{0,24}\b(?:of|by|for)\b/i;

export function detectViewKind(prompt) {
  const text = String(prompt || '');
  const matches = [];
  const add = (pattern, kind) => {
    if (pattern.test(text)) matches.push([text.search(pattern), kind]);
  };
  add(/\b(?:board|kanban|swim\s?lane)\b/i, 'board');
  add(/\b(?:chart|graph|histogram|plot)\b/i, 'chart');
  add(/\b(?:explorer|explore|browse|pivot(?:\s+table)?)\b/i, 'explorer');
  add(/\b(?:checklist|check list|sign[-\s]?off(?:\s+list|\s+checklist)?)\b/i, 'checklist');
  add(/\b(?:memo|one[-\s]page(?:\s+review)?(?:\s+(?:memo|brief|summary))?|one[-\s]pager|document|write[-\s]?up|handoff note|review memo)\b/i, 'document');
  if (!matches.length) {
    if (groupVerb.test(text)) return 'board';
    return null;
  }
  matches.sort((a, b) => a[0] - b[0]);
  return matches[0][1];
}

// True only for a request about how the saved object should be presented.
export function isViewRequest(prompt) {
  const text = String(prompt || '');
  if (!text.trim()) return false;
  const kindSignal = viewNoun.test(text) || groupVerb.test(text) || convertVerb.test(text);
  if (!kindSignal) return false;
  // A memo or checklist without an object reference may be asking about something else
  // ("a checklist of fields to remove"), so those kinds need "this/these/it" or a
  // conversion verb. The other kinds are already explicit enough.
  const documentSignal = /\b(?:memo|one[-\s]page|one[-\s]pager|document|write[-\s]?up|handoff note|checklist|check list|sign[-\s]?off)\b/i.test(text);
  if (documentSignal
    && !/\b(?:this|these|it|the (?:table|object|result|rows|records|work))/i.test(text)
    && !convertVerb.test(text)
    && !/^(?:make|create|build|format|reformat|render|show|turn|write|draft|prepare)\b/i.test(text.trim())) return false;
  if (rowFilter.test(text) || rowsWhere.test(text) || rowOrFieldWrite.test(text)) return false;
  // "change the chart to group by region" is a view change; "change Status to Closed"
  // is a data change. A view noun or group verb in the same request settles it.
  if (writeTo.test(text) && !(viewNoun.test(text) || groupVerb.test(text))) return false;
  return true;
}

function namedFields(prompt, fields) {
  // Compare like with like: both the request and the header lose separators,
  // punctuation and case, so Account_Owner, account-owner and "account owner" meet.
  const text = normalisePhrase(prompt);
  const taken = [];
  const found = [];
  const ordered = fields
    .map((field, index) => ({field, index, phrase: normalisePhrase(field)}))
    .filter((item) => item.phrase.length >= 2)
    .sort((a, b) => b.phrase.length - a.phrase.length);
  for (const item of ordered) {
    let from = 0;
    let hit = -1;
    while (from <= text.length - item.phrase.length) {
      const at = text.indexOf(item.phrase, from);
      if (at < 0) break;
      const before = at === 0 ? ' ' : text[at - 1];
      const after = at + item.phrase.length >= text.length ? ' ' : text[at + item.phrase.length];
      if (before === ' ' && after === ' ') { hit = at; break; }
      from = at + 1;
    }
    if (hit < 0) continue;
    const end = hit + item.phrase.length;
    if (taken.some((range) => hit < range.end && end > range.start)) continue;
    taken.push({start: hit, end});
    found.push({field: item.field, at: hit, index: item.index});
  }
  return found.sort((a, b) => a.at - b.at).map((item) => item.field);
}

function normalisePhrase(value) {
  return String(value || '')
    .replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------
// Spec validation
// ---------------------------------------------------------------------------

function fieldIndex(fields) {
  const index = new Map();
  fields.forEach((field) => index.set(String(field).toLowerCase(), field));
  return index;
}

function requireFields(fields, label) {
  if (!Array.isArray(fields) || !fields.length) {
    throw new ViewInputError(label + ' needs at least one field name.');
  }
  if (fields.length > viewLimits.fields) {
    throw new ViewInputError(label + ' has more than ' + viewLimits.fields + ' fields.');
  }
  const seen = new Set();
  return fields.map((field) => {
    if (typeof field !== 'string' || !field.trim()) {
      throw new ViewInputError(label + ' has a field name that is not text.');
    }
    if (field.length > viewLimits.field) {
      throw new ViewInputError(label + ' has a field name longer than ' + viewLimits.field + ' characters.');
    }
    const key = field.trim().toLowerCase();
    if (seen.has(key)) throw new ViewInputError('Field “' + field + '” appears twice.');
    seen.add(key);
    return field.trim();
  });
}

function resolveField(value, index, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ViewInputError(label + ' must name a field.');
  }
  const field = index.get(value.trim().toLowerCase());
  if (!field) {
    throw new ViewInputError('“' + value + '” is not a field in this object. Available fields: '
      + [...index.values()].join(', ') + '.');
  }
  return field;
}

function resolveFieldList(value, index, max, label) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new ViewInputError(label + ' must be a list of field names.');
  if (value.length > max) throw new ViewInputError(label + ' has more than ' + max + ' fields.');
  const out = [];
  for (const item of value) {
    const field = resolveField(item, index, label);
    if (!out.includes(field)) out.push(field);
  }
  return out;
}

// Validates a spec against the object it will be drawn on. Accepts either the object
// (`{fields, rows}`) or just its field list, so work-object.mjs can normalise a stored
// `previous.viewSpec` and the browser can render from the same rules. Unknown
// properties are dropped rather than carried into storage. Throws ViewInputError with
// a message the person can act on; callers never render an invalid spec.
export function validateViewSpec(value, fieldsOrObject) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ViewInputError('A view specification must be an object.');
  }
  const fields = requireFields(Array.isArray(fieldsOrObject) ? fieldsOrObject : fieldsOrObject?.fields, 'The object');
  const index = fieldIndex(fields);
  if (value.version !== VIEW_SPEC_VERSION) {
    throw new ViewInputError('View specification version ' + JSON.stringify(value.version) + ' is not supported.');
  }
  if (!VIEW_KINDS.includes(value.kind)) {
    throw new ViewInputError('“' + String(value.kind) + '” is not a view kind this workspace can draw.');
  }
  if (value.kind === 'document' || value.kind === 'checklist') {
    return {version: VIEW_SPEC_VERSION, kind: value.kind};
  }
  if (value.kind === 'board' || value.kind === 'chart') {
    const spec = {version: VIEW_SPEC_VERSION, kind: value.kind, groupBy: resolveField(value.groupBy, index, 'groupBy')};
    return spec;
  }
  const columns = resolveFieldList(value.columns, index, viewLimits.columns, 'columns');
  if (!columns.length) throw new ViewInputError('An explorer needs at least one column.');
  const facets = resolveFieldList(value.facets, index, viewLimits.facets, 'facets');
  return {version: VIEW_SPEC_VERSION, kind: 'explorer', columns, facets};
}

// Non-throwing form for callers that want to report a problem themselves.
export function normalizeViewSpec(value, fieldsOrObject) {
  try {
    return {spec: validateViewSpec(value, fieldsOrObject), error: ''};
  } catch (error) {
    return {spec: null, error: error.message};
  }
}

// A 128-bit content digest, used only to decide whether a tick still describes the
// row it was placed on. It is not a security primitive and no cell value is stored.
function hash128(text) {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < text.length; i += 1) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1, h2, h3, h4]
    .map((part) => (part >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

// Identity of the row that was reviewed: field names in order, every cell, the set of
// source ids, and the operator-edit markers. A change to any of those is a different
// row for sign-off purposes. Source order is not meaningful, so the ids are sorted.
// Edit markers are included so a row edited and then reverted cannot look approved
// merely because its text matches what was reviewed.
export function rowAnchor(object, row) {
  if (!object || !Array.isArray(object.fields) || !row) return '';
  const canonical = JSON.stringify([
    object.fields.map((field) => String(field)),
    Array.isArray(row.cells) ? row.cells.map((cell) => String(cell == null ? '' : cell)) : [],
    Array.isArray(row.sources)
      ? [...new Set(row.sources.filter((id) => typeof id === 'string' && id))].sort()
      : [],
    Array.isArray(row.editedFields) ? [...new Set(row.editedFields.map(String))].sort() : []
  ]);
  return 'v1-' + hash128(canonical);
}

// Per-record sign-off state for a checklist. It belongs to the work object and the
// revision being read, not to the saved layout preference and not to the declarative
// spec. Each check carries the row index and the content anchor observed when it was
// ticked. A row-index-only check from an older record is kept for round-tripping but
// is never treated as approval: there is no safe way to infer what it covered.
export function validateViewState(value, rowsOrOptions) {
  const rows = Number.isInteger(rowsOrOptions) ? rowsOrOptions : rowsOrOptions?.rows;
  if (!Number.isInteger(rows) || rows < 0) {
    throw new ViewInputError('View state needs the object’s row count.');
  }
  if (value == null) return {version: VIEW_STATE_VERSION, checks: []};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ViewInputError('View state must be an object.');
  }
  if (value.version !== VIEW_STATE_VERSION) {
    throw new ViewInputError('View state version ' + JSON.stringify(value.version) + ' is not supported.');
  }
  const list = value.checks == null ? [] : value.checks;
  if (!Array.isArray(list)) throw new ViewInputError('View state checks must be a list.');
  const byRow = new Map();
  for (const entry of list.slice(0, 400)) {
    // Reconciliation is deliberately per-entry: a removed row, a malformed old entry or
    // a legacy tick without an anchor must not stop the object from opening.
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (!Number.isInteger(entry.row) || entry.row < 0 || entry.row >= rows) continue;
    const at = typeof entry.at === 'string' ? entry.at.trim().slice(0, 40) : '';
    const anchor = typeof entry.anchor === 'string' ? entry.anchor.trim().slice(0, 200) : '';
    byRow.set(entry.row, {row: entry.row, at, anchor});
  }
  return {
    version: VIEW_STATE_VERSION,
    checks: [...byRow.values()].sort((a, b) => a.row - b.row)
  };
}

export function normalizeViewState(value, rowsOrOptions) {
  try {
    return {state: validateViewState(value, rowsOrOptions), error: ''};
  } catch (error) {
    return {state: null, error: error.message};
  }
}

// Keeps only ticks whose anchor still describes the row at the same index. A reorder,
// a regenerated row, an edited cell, a renamed field or a different source set drops
// the tick; a row-index-only legacy tick is dropped too. Rows beyond the current table
// are simply ignored (a shrink never throws).
export function reconcileViewState(value, object) {
  const rows = Array.isArray(object?.rows) ? object.rows : [];
  const state = validateViewState(value, {rows: rows.length});
  const checks = state.checks.filter((check) => (
    check.anchor && check.anchor === rowAnchor(object, rows[check.row])
  ));
  return {version: VIEW_STATE_VERSION, checks};
}

// ---------------------------------------------------------------------------
// Data-derived facts (counts only; no cell is ever changed)
// ---------------------------------------------------------------------------

function cellAt(object, row, field) {
  const index = object.fields.findIndex((name) => name.toLowerCase() === field.toLowerCase());
  if (index < 0) throw new ViewInputError('“' + field + '” is not a field in this object.');
  return String(row?.cells?.[index] ?? '').trim();
}

export function groupCounts(object, field) {
  const counts = new Map();
  for (const row of object.rows) {
    const label = cellAt(object, row, field);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({label, count}))
    .sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
}

function numericValue(raw) {
  const value = String(raw)
    .replace(/[\s,$\u20ac\u00a3%]/g, '')
    .replace(/^\((.*)\)$/, '-$1');
  if (!/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function distinctCounts(object) {
  return object.fields.map((field, index) => {
    const values = new Set();
    let present = 0;
    let numeric = 0;
    for (const row of object.rows) {
      const value = String(row?.cells?.[index] ?? '').trim();
      if (!value) continue;
      values.add(value);
      present += 1;
      if (numericValue(value) !== null) numeric += 1;
    }
    return {field, distinct: values.size, present, numeric: present > 0 && numeric / present >= 0.8};
  });
}

function fieldKinds(object) {
  const kinds = new Map();
  for (const column of Array.isArray(object.columns) ? object.columns : []) {
    if (column && typeof column.field === 'string') {
      kinds.set(column.field.toLowerCase(), column.kind || 'sourced');
    }
  }
  return kinds;
}

function fieldCatalogue(object, limit = 3200) {
  const kinds = fieldKinds(object);
  const distinct = new Map(distinctCounts(object).map((item) => [item.field, item.distinct]));
  const lines = [];
  for (const field of object.fields.slice(0, viewLimits.fields)) {
    const values = [];
    const index = object.fields.indexOf(field);
    const seen = new Set();
    for (const row of object.rows) {
      const value = String(row?.cells?.[index] ?? '').trim().slice(0, 40);
      if (!value || seen.has(value)) continue;
      seen.add(value);
      values.push(JSON.stringify(value));
      if (values.length === 6) break;
    }
    lines.push('- ' + JSON.stringify(field) + ' (' + (kinds.get(field.toLowerCase()) || 'sourced') + ', '
      + (distinct.get(field) || 0) + ' distinct: ' + (values.join(', ') || 'no values') + ')');
    if (lines.join('\n').length >= limit) break;
  }
  return lines.join('\n');
}

// A useful filter or lane field repeats values. A unique id, a free-text note and a
// mostly numeric column are all poor choices, whatever they are called.
function isGroupCandidate(item, total) {
  return item.distinct >= 2 && item.distinct <= 24 && item.distinct < total && !item.numeric;
}

function derivedFacetFields(object) {
  return distinctCounts(object)
    .filter((item) => isGroupCandidate(item, object.rows.length))
    .sort((a, b) => a.distinct - b.distinct || (a.field < b.field ? -1 : 1))
    .slice(0, viewLimits.facets)
    .map((item) => item.field);
}

function derivedGroupField(object) {
  const candidates = distinctCounts(object)
    .filter((item) => isGroupCandidate(item, object.rows.length))
    .sort((a, b) => a.distinct - b.distinct || (a.field < b.field ? -1 : 1));
  return candidates.length ? candidates[0].field : null;
}

export function viewSummary(spec, object) {
  const total = object.rows.length;
  if (spec.kind === 'board') {
    const groups = groupCounts(object, spec.groupBy);
    return groups.length + (groups.length === 1 ? ' lane' : ' lanes') + ' across '
      + total + (total === 1 ? ' row' : ' rows');
  }
  if (spec.kind === 'chart') {
    const groups = groupCounts(object, spec.groupBy);
    return groups.length + (groups.length === 1 ? ' category' : ' categories') + ' across '
      + total + (total === 1 ? ' row' : ' rows');
  }
  if (spec.kind === 'document' || spec.kind === 'checklist') {
    return total + (total === 1 ? ' record' : ' records') + ' · '
      + object.fields.length + (object.fields.length === 1 ? ' field' : ' fields');
  }
  return spec.facets.length + (spec.facets.length === 1 ? ' filter' : ' filters') + ', '
    + spec.columns.length + (spec.columns.length === 1 ? ' column' : ' columns') + ', '
    + total + (total === 1 ? ' row' : ' rows');
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

const instructions = [
  'You choose a presentation for an existing work object. The object already holds its rows; you never add, remove or change one.',
  'kind board — group rows into lanes by one field.',
  'kind chart — count rows for each value of one field.',
  'kind explorer — choose columns to show and fields to filter on.',
  'Use only field names from the supplied list, copied exactly.',
  'board and chart need groupBy: one field. A field with many distinct values is a poor groupBy; prefer one with few.',
  'explorer needs columns (one to eight fields worth showing) and facets (zero to five fields with few distinct values worth filtering on).',
  'Follow the request. When it names a field or a kind, use it. When it does not name a grouping field, choose the field with the fewest distinct values that still separates rows.',
  'Return JSON only.'
].join('\n');

function specSchema(fields) {
  return {
    type: 'object',
    properties: {
      kind: {type: 'string', enum: VIEW_KINDS},
      groupBy: {type: 'string', enum: ['', ...fields]},
      columns: {type: 'array', maxItems: viewLimits.columns, items: {type: 'string', enum: fields}},
      facets: {type: 'array', maxItems: viewLimits.facets, items: {type: 'string', enum: fields}}
    },
    required: ['kind', 'groupBy', 'columns', 'facets'],
    additionalProperties: false
  };
}

async function askForChoice({prompt, object, call, signal, emit}) {
  emit({type: 'status', message: 'Choosing a view for these fields…'});
  const schema = specSchema(object.fields);
  const messages = [
    {role: 'system', content: instructions},
    {role: 'user', content: 'Request: ' + prompt + '\nObject: ' + object.title + '\nFields:\n' + fieldCatalogue(object)}
  ];
  let last = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await call.complete({messages, schema, maxTokens: 220}, signal);
    let reply = null;
    try {
      reply = JSON.parse(response?.content);
    } catch {
      reply = null;
    }
    if (reply && typeof reply === 'object' && VIEW_KINDS.includes(reply.kind)) {
      last = reply;
      // A usable reply has to survive the same validation the renderer uses.
      try {
        const probe = probeChoice(reply, object);
        if (probe) return probe;
      } catch (error) {
        last = {...reply, problem: error.message};
      }
    }
    messages.push({role: 'user', content: 'Return only the JSON object. Use field names exactly as listed; '
      + 'name a groupBy for board and chart. No prose.'});
  }
  return last;
}

// Merge what the request determined with what the model chose. Returns a spec candidate
// or null when a required piece is still missing.
function probeChoice(reply, object) {
  const index = fieldIndex(object.fields);
  const kind = VIEW_KINDS.includes(reply.kind) ? reply.kind : null;
  if (!kind) return null;
  if (kind === 'board' || kind === 'chart') {
    const groupBy = reply.groupBy ? index.get(String(reply.groupBy).toLowerCase()) : null;
    if (!groupBy) return null;
    return {kind, groupBy};
  }
  const columns = Array.isArray(reply.columns)
    ? reply.columns.map((field) => index.get(String(field).toLowerCase())).filter(Boolean)
    : [];
  const facets = Array.isArray(reply.facets)
    ? reply.facets.map((field) => index.get(String(field).toLowerCase())).filter(Boolean)
    : [];
  if (!columns.length) return null;
  return {kind: 'explorer', columns: columns.slice(0, viewLimits.columns), facets: facets.slice(0, viewLimits.facets)};
}

function resolveChoice(prompt, object, reply) {
  const index = fieldIndex(object.fields);
  const mentioned = namedFields(prompt, object.fields);
  const kind = detectViewKind(prompt) || (reply && VIEW_KINDS.includes(reply.kind) ? reply.kind : null);
  const replyGroup = reply && typeof reply.groupBy === 'string' ? index.get(reply.groupBy.toLowerCase()) : null;
  const replyColumns = reply && Array.isArray(reply.columns)
    ? reply.columns.map((field) => index.get(String(field).toLowerCase())).filter(Boolean)
    : [];
  const replyFacets = reply && Array.isArray(reply.facets)
    ? reply.facets.map((field) => index.get(String(field).toLowerCase())).filter(Boolean)
    : [];

  if (kind === 'document' || kind === 'checklist') {
    return {kind};
  }
  if (kind === 'board' || kind === 'chart') {
    const groupBy = mentioned[0] || replyGroup || derivedGroupField(object);
    if (!groupBy) {
      throw new ViewInputError('No field in this object has a small set of values to group by. '
        + 'Fields: ' + object.fields.join(', ') + '.');
    }
    return {kind, groupBy};
  }
  if (kind === 'explorer') {
    // Naming fields in an explorer request says what to filter on; the visible columns
    // stay the object's own columns unless the model chose a smaller set.
    const columns = (!mentioned.length && replyColumns.length ? replyColumns : object.fields)
      .slice(0, viewLimits.columns);
    const facets = mentioned.length ? mentioned.slice(0, viewLimits.facets)
      : replyFacets.length ? replyFacets.slice(0, viewLimits.facets)
        : derivedFacetFields(object);
    if (!facets.length) {
      throw new ViewInputError('No field in this object has a small set of values to filter by. '
        + 'Fields: ' + object.fields.join(', ') + '.');
    }
    return {kind: 'explorer', columns, facets};
  }
  throw new ViewInputError('I could not tell whether to draw a board, a count chart or an explorer. '
    + 'Name one of those in the request.');
}

function sourceIds(object) {
  const ids = [];
  for (const row of object.rows) {
    for (const id of Array.isArray(row.sources) ? row.sources : []) {
      if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

function assertDrawable(spec, object) {
  if (!object.rows.length) {
    throw new ViewInputError('This object has no rows, so there is nothing to show.');
  }
  if (spec.kind === 'board') {
    const lanes = groupCounts(object, spec.groupBy);
    if (lanes.length > viewLimits.boardLanes) {
      throw new ViewInputError('“' + spec.groupBy + '” has ' + lanes.length
        + ' distinct values, which is more lanes than a board can show. Name a field with fewer values, or ask for a chart.');
    }
  }
  if (spec.kind === 'explorer') {
    for (const field of spec.facets) {
      const values = groupCounts(object, field);
      if (values.length > viewLimits.facetValues) {
        throw new ViewInputError('“' + field + '” has ' + values.length
          + ' distinct values, which is too many for a filter. Choose a field with ' + viewLimits.facetValues + ' or fewer.');
      }
    }
  }
}

export async function designView({input, call, signal, emit = () => {}}) {
  const prompt = typeof input?.prompt === 'string' ? input.prompt : '';
  const object = input?.previous;
  if (!prompt.trim() || !object) return null;
  // View follow-ups act on the saved object. New material means ordinary work.
  if (Array.isArray(input.sources) && input.sources.length) return null;
  if (!isViewRequest(prompt)) return null;
  if (unsupportedMeasure.test(prompt)) {
    throw new ViewInputError('This workspace draws count views: rows per value of one field. '
      + 'It does not add, average or total a numeric field here. Ask for a count by a field instead.');
  }
  if (!Array.isArray(object.fields) || !object.fields.length || !Array.isArray(object.rows)) {
    throw new ViewInputError('The saved object has no fields or rows to build a view from.');
  }
  if (!object.rows.length) {
    throw new ViewInputError('This object has no rows, so there is nothing to show.');
  }

  let reply = null;
  const mentioned = namedFields(prompt, object.fields);
  const kind = detectViewKind(prompt);
  const needsModel = !kind
    || ((kind === 'board' || kind === 'chart') && !mentioned.length)
    || (kind === 'explorer' && !mentioned.length && !derivedFacetFields(object).length);
  if (needsModel) {
    if (typeof call?.complete !== 'function') {
      throw new ViewInputError('The local model is not available to choose a view.');
    }
    reply = await askForChoice({prompt, object, call, signal, emit});
  }

  const choice = resolveChoice(prompt, object, reply);
  const raw = choice.kind === 'explorer'
    ? {version: VIEW_SPEC_VERSION, kind: 'explorer', columns: choice.columns, facets: choice.facets}
    : choice.kind === 'document' || choice.kind === 'checklist'
      ? {version: VIEW_SPEC_VERSION, kind: choice.kind}
      : {version: VIEW_SPEC_VERSION, kind: choice.kind, groupBy: choice.groupBy};
  const spec = validateViewSpec(raw, object);
  assertDrawable(spec, object);

  const summary = viewSummary(spec, object);
  const guessed = (spec.kind === 'board' || spec.kind === 'chart') && !mentioned.length;
  const label = spec.kind === 'document' ? 'one-page review memo'
    : spec.kind === 'checklist' ? 'sign-off checklist'
      : spec.kind + ' view';
  const keeping = spec.kind === 'checklist' && object.viewSpec?.kind === 'checklist';
  const text = 'Added a ' + label + ' to “' + object.title + '”: ' + summary + '. '
    + (spec.kind === 'document'
      ? 'Every value comes from the table, including your edits; the table, evidence and CSV are unchanged.'
      : spec.kind === 'checklist'
        ? (keeping ? 'Existing ticks stay with this revision; ' : 'Each record is checkable and ticks stay with this revision; ')
          + 'the table, evidence and CSV are unchanged.'
        : 'The field names, rows, evidence and your edits are unchanged.')
    + (guessed ? ' I grouped by “' + spec.groupBy + '”; name another field to change it.' : '');

  // Copy the object with the spec added. Every other key is carried exactly as the
  // saved object held it; nothing is recalculated or regenerated. Checklist ticks are
  // revision-local: they survive re-asking for the same checklist, and are dropped when
  // the object is presented as a different form.
  const next = {...object, viewSpec: spec};
  if (!keeping) delete next.viewState;

  return {
    text,
    object: next,
    citations: sourceIds(object),
    inlineSources: []
  };
}