// Work objects for POST /api/work.
//
// The shape of the answer is decided by the model; the values inside it are not
// trusted without a check. Every field carries a kind, and the kind decides what
// "grounded" means for its cells:
//
//   sourced   — a value copied from the material. It must appear verbatim in the
//               source text. A sheet's rows are transcribed by this module from the
//               parsed file, so a sourced cell cannot be invented at all.
//   derived   — a comparison, delta or threshold verdict the request asked for, e.g.
//               "9 staff scheduled against a 6 staff need: 3 short". Every number in
//               it must exist in the material or be arithmetic on numbers in that
//               row, and a stated comparison is re-checked here (the direction is
//               checked, not just the magnitude).
//   narrative — a reason, recommendation or paraphrase. Prose is kept as written
//               because the person asked for a judgement, not a transcript; its
//               numbers must still be grounded, and its claims are labelled.
//
// Nothing is dropped silently. A record the material does not fill is kept with
// blank cells and a note that names the row; a value the material contradicts is
// cleared and the clearing is reported. `columns[].basis` carries the model's
// stated basis for a derived or narrative field so the reader can see the inputs.
//
// Additive to the agreed shape: WorkObject.columns. Older stored objects without
// it are normalised, with every field treated as sourced.

import {applyToolState} from './tool-spec.mjs';
import {validateViewSpec, reconcileViewState} from './view-object.mjs';
import {validatePeriodShift} from './period-shift.mjs';

export class WorkInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WorkInputError';
    this.status = 400;
  }
}

export const limits = {
  prompt: 4000,
  sources: 16,
  sourceTitle: 120,
  sourceText: 40000,
  totalSourceText: 160000,
  history: 8,
  historyEntry: 4000,
  title: 120,
  kind: 40,
  field: 60,
  fields: 20,
  rows: 400,
  notes: 40,
  note: 400,
  blocks: 6,
  cell: 1000,
  basis: 240
};

const sourceIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const fieldKinds = ['sourced', 'derived', 'narrative'];
const views = ['table', 'cards', 'document', 'metrics'];
// One chunk must fit the 4096-token context alongside the instructions and draft rows.
const chunkSize = 1200;
const maxChunks = 3;
const authoredRowsPerCall = 10;
const maxAuthoredCalls = 4;
const maxTableSamples = 3;
const sampleCell = 120;

// ---------------------------------------------------------------------------
// Input validation. The browser is untrusted: every field is checked here.
// ---------------------------------------------------------------------------

export function parseWorkRequest(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new WorkInputError('The request body must be a JSON object.');
  }
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) {
    throw new WorkInputError('Describe what you want in the prompt.');
  }
  if (body.prompt.length > limits.prompt) {
    throw new WorkInputError('The prompt must be ' + limits.prompt + ' characters or fewer.');
  }

  const sources = body.sources == null ? [] : body.sources;
  if (!Array.isArray(sources)) throw new WorkInputError('sources must be a list.');
  if (sources.length > limits.sources) throw new WorkInputError('Attach at most ' + limits.sources + ' sources.');

  const seen = new Set();
  let total = 0;
  const parsedSources = sources.map((source, index) => {
    if (source === null || typeof source !== 'object' || Array.isArray(source)) {
      throw new WorkInputError('Source ' + (index + 1) + ' is not an object.');
    }
    if (typeof source.id !== 'string' || !sourceIdPattern.test(source.id)) {
      throw new WorkInputError('Source ' + (index + 1) + ' needs an id of letters, digits, _ or -.');
    }
    if (seen.has(source.id)) throw new WorkInputError('Source id “' + source.id + '” is used twice.');
    seen.add(source.id);
    if (typeof source.title !== 'string' || !source.title.trim() || source.title.length > limits.sourceTitle) {
      throw new WorkInputError('Source ' + (index + 1) + ' needs a title of 1–' + limits.sourceTitle + ' characters.');
    }
    if (typeof source.text !== 'string') throw new WorkInputError('Source ' + (index + 1) + ' needs text.');
    if (source.text.length > limits.sourceText) {
      throw new WorkInputError('Source “' + source.title + '” is longer than ' + limits.sourceText + ' characters.');
    }
    total += source.text.length;
    return {id: source.id, title: source.title.trim(), text: source.text};
  });
  if (total > limits.totalSourceText) {
    throw new WorkInputError('The attached material is too large. Attach the relevant part only.');
  }

  const history = body.history == null ? [] : body.history;
  if (!Array.isArray(history)) throw new WorkInputError('history must be a list.');
  if (history.length > limits.history) throw new WorkInputError('history must be ' + limits.history + ' turns or fewer.');
  const parsedHistory = history.map((turn) => {
    if (turn === null || typeof turn !== 'object') throw new WorkInputError('A history turn is not an object.');
    if (turn.role !== 'user' && turn.role !== 'assistant') {
      throw new WorkInputError('A history turn needs role “user” or “assistant”.');
    }
    if (typeof turn.content !== 'string' || turn.content.length > limits.historyEntry) {
      throw new WorkInputError('A history turn needs content of at most ' + limits.historyEntry + ' characters.');
    }
    return {role: turn.role, content: turn.content};
  });

  const previous = body.previous == null ? null : validateWorkObject(body.previous, 'previous');

  return {prompt: body.prompt.trim(), sources: parsedSources, history: parsedHistory, previous};
}

function requireText(value, label, max) {
  if (typeof value !== 'string') throw new WorkInputError(label + ' must be a string.');
  const text = value.trim();
  if (!text) throw new WorkInputError(label + ' must not be empty.');
  if (value.length > max) throw new WorkInputError(label + ' is longer than ' + max + ' characters.');
  return text;
}

function normaliseFields(fields, label) {
  if (!Array.isArray(fields) || !fields.length) throw new WorkInputError(label + ' needs at least one field name.');
  if (fields.length > limits.fields) throw new WorkInputError(label + ' has more than ' + limits.fields + ' fields.');
  const seen = new Set();
  return fields.map((field) => {
    const name = requireText(field, 'A field name', limits.field);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new WorkInputError('Field “' + name + '” appears twice.');
    seen.add(key);
    return name;
  });
}

// Kind and basis travel with the field list so the reader can see which cells are
// transcribed and which are the model's reading of the material.
function normaliseColumns(value, fields) {
  const declared = new Map();
  if (Array.isArray(value)) {
    for (const column of value) {
      if (column === null || typeof column !== 'object') continue;
      if (typeof column.field !== 'string') continue;
      const key = column.field.trim().toLowerCase();
      if (!key || declared.has(key)) continue;
      declared.set(key, column);
    }
  }
  return fields.map((field) => {
    const column = declared.get(field.toLowerCase()) || {};
    const kind = fieldKinds.includes(column.kind) ? column.kind : 'sourced';
    const basis = typeof column.basis === 'string' ? column.basis.trim().slice(0, limits.basis) : '';
    return {field, kind, basis};
  });
}

// Block fields must point at the object's own fields; unknown names are dropped
// rather than rendered as an empty column.
function bindBlockFields(fields, canonical) {
  const byKey = new Map(canonical.map((field) => [field.toLowerCase(), field]));
  const bound = [];
  for (const field of fields) {
    if (typeof field !== 'string') continue;
    const name = byKey.get(field.trim().toLowerCase());
    if (name && !bound.includes(name)) bound.push(name);
  }
  return bound;
}

// Optional formulas on a work object. The values themselves are computed by
// calculations.mjs; here a formula is only accepted when it points at real rows and
// real fields, uses a known operation, and cannot form a cycle. Nothing is evaluated.
const formulaOps = ['difference', 'sum'];
export function validateFormulas(value, {fields, rows, columns}) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new WorkInputError('formulas must be a list.');
  if (value.length > fields.length * Math.max(rows, 1)) throw new WorkInputError('There are more formulas than cells.');

  const byField = new Map(fields.map((field, index) => [field.toLowerCase(), {field, index}]));
  const kindOf = new Map(columns.map((column) => [column.field, column.kind]));
  const formulas = [];
  const seen = new Set();

  value.forEach((formula, position) => {
    if (formula === null || typeof formula !== 'object' || Array.isArray(formula)) {
      throw new WorkInputError('formula ' + (position + 1) + ' is not an object.');
    }
    const row = formula.row;
    if (!Number.isInteger(row) || row < 0 || row >= rows) {
      throw new WorkInputError('formula ' + (position + 1) + ' points at row ' + String(row) + ', which is not in the object.');
    }
    const target = typeof formula.field === 'string' ? byField.get(formula.field.trim().toLowerCase()) : null;
    if (!target) throw new WorkInputError('formula ' + (position + 1) + ' names a field that is not in this object.');
    // A copied value is not a calculated one; a formula on a sourced cell would claim both.
    if (kindOf.get(target.field) === 'sourced') {
      throw new WorkInputError('formula ' + (position + 1) + ' targets “' + target.field + '”, which is copied from the material.');
    }
    if (formulaOps.includes(formula.op) === false) {
      throw new WorkInputError('formula ' + (position + 1) + ' uses an operation this prototype does not calculate.');
    }
    if (!Array.isArray(formula.refs) || formula.refs.length < 1 || formula.refs.length > Math.max(rows, 8)) {
      throw new WorkInputError('formula ' + (position + 1) + ' needs inputs within the size of this table.');
    }
    const refs = formula.refs.map((ref) => {
      const refRow = ref?.row;
      const refTarget = typeof ref?.field === 'string' ? byField.get(ref.field.trim().toLowerCase()) : null;
      if (!Number.isInteger(refRow) || refRow < 0 || refRow >= rows) {
        throw new WorkInputError('formula ' + (position + 1) + ' reads a row that is not in the object.');
      }
      if (!refTarget) throw new WorkInputError('formula ' + (position + 1) + ' reads a field that is not in this object.');
      return {row: refRow, field: refTarget.field};
    });
    if (formula.op === 'difference' && refs.length !== 2) {
      throw new WorkInputError('formula ' + (position + 1) + ' is a difference, so it needs exactly two inputs.');
    }
    const key = row + '\u0000' + target.field;
    if (seen.has(key)) throw new WorkInputError('“' + target.field + '” has two formulas in row ' + (row + 1) + '.');
    seen.add(key);
    formulas.push({row, field: target.field, op: formula.op, refs});
  });

  // A cycle would make recalculation depend on itself: walk from every formula cell.
  const byCell = new Map(formulas.map((formula) => [formula.row + '\u0000' + formula.field, formula]));
  const settled = new Set();
  const visiting = new Set();
  const visit = (key) => {
    if (settled.has(key)) return;
    if (visiting.has(key)) throw new WorkInputError('The formulas feed back into each other, so they cannot be calculated.');
    visiting.add(key);
    const formula = byCell.get(key);
    if (formula) {
      for (const ref of formula.refs) visit(ref.row + '\u0000' + ref.field);
    }
    visiting.delete(key);
    settled.add(key);
  };
  for (const formula of formulas) visit(formula.row + '\u0000' + formula.field);
  return formulas;
}

export function fallbackBlocks(title, fields) {
  return [{view: 'table', title: title.slice(0, limits.title), fields: [...fields]}];
}

export function validateWorkObject(value, label = 'object') {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new WorkInputError(label + ' is not an object.');
  }
  const title = requireText(value.title, label + ' title', limits.title);
  const kind = requireText(value.kind, label + ' kind', limits.kind);
  const fields = normaliseFields(value.fields, label);

  if (!Array.isArray(value.rows)) throw new WorkInputError(label + ' rows must be a list.');
  if (value.rows.length > limits.rows) throw new WorkInputError(label + ' has more than ' + limits.rows + ' rows.');
  const rows = value.rows.map((row, index) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new WorkInputError(label + ' row ' + (index + 1) + ' is not an object.');
    }
    if (!Array.isArray(row.cells) || row.cells.length !== fields.length) {
      throw new WorkInputError(label + ' row ' + (index + 1) + ' must have ' + fields.length + ' cells.');
    }
    const cells = row.cells.map((cell) => {
      if (typeof cell !== 'string') throw new WorkInputError(label + ' row ' + (index + 1) + ' has a non-text cell.');
      if (cell.length > limits.cell) throw new WorkInputError(label + ' row ' + (index + 1) + ' has an over-long cell.');
      return cell;
    });
    const sources = row.sources == null ? [] : row.sources;
    if (!Array.isArray(sources)) throw new WorkInputError(label + ' row ' + (index + 1) + ' sources must be a list.');
    const ids = [];
    for (const id of sources) {
      if (typeof id !== 'string' || !sourceIdPattern.test(id)) {
        throw new WorkInputError(label + ' row ' + (index + 1) + ' cites an invalid source id.');
      }
      if (!ids.includes(id)) ids.push(id);
    }
    if (row.editedFields !== undefined) {
      if (!Array.isArray(row.editedFields) || row.editedFields.length > fields.length || row.editedFields.some(f=>!fields.includes(f))) {
        throw new WorkInputError(label+' row '+(index+1)+' names an unknown edited field.');
      }
      return {cells,sources:ids,editedFields:[...new Set(row.editedFields)]};
    }
    return {cells, sources: ids};
  });

  const notes = value.notes == null ? [] : value.notes;
  if (!Array.isArray(notes)) throw new WorkInputError(label + ' notes must be a list.');
  if (notes.length > limits.notes) throw new WorkInputError(label + ' has more than ' + limits.notes + ' notes.');
  const parsedNotes = notes.map((note) => {
    if (typeof note !== 'string') throw new WorkInputError(label + ' has a non-text note.');
    if (note.length > limits.note) throw new WorkInputError(label + ' has a note longer than ' + limits.note + ' characters.');
    return note.trim();
  }).filter(Boolean);

  const blocks = [];
  if (Array.isArray(value.blocks)) {
    for (const block of value.blocks.slice(0, limits.blocks)) {
      if (block === null || typeof block !== 'object') continue;
      if (!views.includes(block.view)) continue;
      const blockFields = bindBlockFields(Array.isArray(block.fields) ? block.fields : [], fields);
      if (!blockFields.length) continue;
      const blockTitle = typeof block.title === 'string' && block.title.trim()
        ? block.title.trim().slice(0, limits.title)
        : title;
      blocks.push({view: block.view, title: blockTitle, fields: blockFields});
    }
  }

  const columns = normaliseColumns(value.columns, fields);
  const object = {
    title,
    kind,
    fields,
    columns,
    rows,
    notes: parsedNotes,
    blocks: blocks.length ? blocks : fallbackBlocks(title, fields)
  };
  if (value.decisionFields != null) {
    const {record, outcome} = value.decisionFields;
    if (record === outcome || !fields.includes(record) || !fields.includes(outcome)) {
      throw new WorkInputError(label + ' decision fields must identify two distinct columns in the table.');
    }
    object.decisionFields = {record, outcome};
  }
  if (value.viewSpec != null) object.viewSpec = validateViewSpec(value.viewSpec, fields);
  const formulas = validateFormulas(value.formulas, {fields, rows: rows.length, columns});
  if (formulas.length) object.formulas = formulas;
  // The months-later assumption is metadata about this object's own fields, so it is
  // checked here with the object it belongs to rather than trusted from the browser.
  if (value.periodShift != null) {
    try {
      object.periodShift = validatePeriodShift(value.periodShift, {fields, rows: object.rows, formulas});
    } catch (error) {
      throw new WorkInputError(label + ' period shift: ' + error.message);
    }
  }
  if (value.toolSpec != null) {
    try { applyToolState(object, value.toolSpec); }
    catch (error) { throw new WorkInputError(label + ' tool: ' + error.message); }
  }
  if (value.viewState != null && object.viewSpec?.kind === 'checklist') object.viewState = reconcileViewState(value.viewState, object);
  return object;
}

// ---------------------------------------------------------------------------
// Delimited text: parsed here so sheet values come from the file, not the model.
// ---------------------------------------------------------------------------

function looksTabular(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 12);
  if (lines.length < 2) return null;
  let best = null;
  for (const delimiter of [',', '\t', ';', '|']) {
    const counts = lines.map((line) => parseRecords(line, delimiter)[0].cells.length - 1);
    const headerCount = counts[0];
    if (headerCount < 1) continue;
    // Two lines must agree with the header. Prose has commas, but only one line carries
    // the same count as the first, which is what separates a sheet from a sentence.
    const agreeing = counts.filter((count) => count === headerCount).length;
    if (agreeing < 2) continue;
    if (!best || headerCount > best.headerCount) best = {delimiter, headerCount};
  }
  return best ? best.delimiter : null;
}

// Minimal RFC4180 reader: quoted fields, doubled quotes, embedded newlines.
export function parseRecords(text, delimiter) {
  const records = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let recordLine = 1;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') { cell += '"'; index += 1; } else { quoted = false; }
      } else {
        if (char === '\n') line += 1;
        cell += char;
      }
      continue;
    }
    if (char === '"') { quoted = true; continue; }
    if (char === delimiter) { cells.push(cell); cell = ''; continue; }
    if (char === '\r') continue;
    if (char === '\n') {
      cells.push(cell);
      cell = '';
      records.push({cells, line: recordLine});
      cells = [];
      line += 1;
      recordLine = line;
      continue;
    }
    cell += char;
  }
  if (cell.length || cells.length) {
    cells.push(cell);
    records.push({cells, line: recordLine});
  }
  return records;
}

export function parseDelimitedTable(source) {
  const text = source.text.replace(/^\uFEFF/, '');
  const delimiter = looksTabular(text);
  if (!delimiter) return null;

  const records = parseRecords(text, delimiter).filter((record) => record.cells.some((cell) => cell.trim()));
  if (records.length < 2) return null;

  const header = records[0].cells.map((cell, index) => cell.trim() || 'column ' + (index + 1));
  const table = {id: source.id, title: source.title, delimiter, header, rows: [], ragged: []};

  for (const record of records.slice(1)) {
    const cells = record.cells.map((cell) => cell.trim());
    if (cells.length > header.length) table.ragged.push({line: record.line, extra: cells.length - header.length});
    while (cells.length < header.length) cells.push('');
    table.rows.push({cells: cells.slice(0, header.length), line: record.line});
  }
  return table.rows.length ? table : null;
}

export function chunkText(text, size = chunkSize) {
  const chunks = [];
  let current = '';
  for (const line of text.split('\n')) {
    if (line.length > size) {
      if (current) { chunks.push(current); current = ''; }
      for (let at = 0; at < line.length; at += size) chunks.push(line.slice(at, at + size));
      continue;
    }
    if (current.length + line.length + 1 > size) { chunks.push(current); current = line; }
    else current = current ? current + '\n' + line : line;
  }
  if (current.trim()) chunks.push(current);
  return chunks.filter((chunk) => chunk.trim());
}

// ---------------------------------------------------------------------------
// Evidence pasted into the message.
//
// People paste records straight into the composer, so a prompt can carry material
// as well as an instruction. Only blocks that look like records become a source: a
// sentence of instruction is never evidence, however assertive it is. Detected text
// keeps its own source id so every row it produces cites something the browser can
// show.
// ---------------------------------------------------------------------------

const dateLike = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/\d{4}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}/i;
const measureLike = /\b\d+(?:\.\d+)?\s*(?:h|hr|hrs|hour|hours|day|days|week|weeks|month|months|%|\$|usd|k|units?|tickets?|calls?|seats?|people|staff|customers?|accounts?)\b/i;

function recordLines(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  if (parseDelimitedTable({id: 'block', title: 'block', text})) return lines.length;
  const counted = lines.filter((line) => {
    const bullet = /^[-*•]\s+\S/.test(line);
    const labelled = /^[^:]{1,40}:\s+\S/.test(line);
    const piped = line.split('|').length >= 3;
    const measured = dateLike.test(line) || measureLike.test(line);
    // A bullet or a label only counts when it also carries a value; otherwise it is
    // a list of instructions, not records.
    return piped || measured || ((bullet || labelled) && /[:|\d]/.test(line.replace(/^[-*•]\s+/, '')));
  });
  return counted.length >= 2 && counted.length / lines.length >= 0.6 ? counted.length : null;
}

// Returns [{text, title}] for the record-looking blocks of a prompt.
export function extractInlineSources(prompt) {
  const found = [];
  let rest = prompt;

  for (const match of prompt.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    const body = match[1].trim();
    if (body && recordLines(body)) found.push({text: body, title: 'Pasted in the message'});
    rest = rest.replace(match[0], '\n');
  }

  for (const paragraph of rest.split(/\n\s*\n/)) {
    const block = paragraph.trim();
    if (!block) continue;
    const quoted = block.split('\n').every((line) => /^>\s?/.test(line.trim()));
    const body = quoted ? block.split('\n').map((line) => line.replace(/^>\s?/, '')).join('\n') : block;
    if (!recordLines(body)) continue;
    // "Here are the records:" introduces the material rather than being part of it.
    const lines = body.split('\n');
    const lead = lines[0].trim();
    const hasIntro = lines.length > 2 && /:$/.test(lead) && !/\d/.test(lead) && lead.length <= 80;
    found.push({text: (hasIntro ? lines.slice(1) : lines).join('\n').trim(), title: hasIntro ? lead.replace(/:$/, '') : 'Pasted in the message'});
  }

  return found.filter((item) => item.text.length >= 24);
}

// ---------------------------------------------------------------------------
// Grounding: literal location for sourced values, arithmetic and comparison
// audits for values the model wrote.
// ---------------------------------------------------------------------------

export function normaliseForMatch(text) {
  return text.replace(/\u200B|\uFEFF/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function normaliseWithMap(text) {
  const original = [];
  let haystack = '';
  let pendingSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (/\s/.test(char)) { pendingSpace = haystack.length > 0; continue; }
    if (pendingSpace) { haystack += ' '; original.push(index - 1); pendingSpace = false; }
    haystack += char.toLowerCase();
    original.push(index);
  }
  return {haystack, original};
}

// Returns the material's own wording for a value, or null when it never says it.
export function locateValue(sourceText, value) {
  const needleText = typeof value === 'string' ? value.trim() : '';
  if (!needleText) return null;
  const {haystack, original} = normaliseWithMap(sourceText);
  const needle = normaliseForMatch(needleText);
  if (!needle) return null;
  const at = haystack.indexOf(needle);
  if (at < 0) return null;
  // A short value such as "12" must not be found inside "2012".
  if (needleText.length < 3) {
    const before = at === 0 ? '' : haystack[at - 1];
    const after = at + needle.length >= haystack.length ? '' : haystack[at + needle.length];
    if (/[\p{L}\p{N}]/u.test(before) || /[\p{L}\p{N}]/u.test(after)) return null;
  }
  return sourceText.slice(original[at], original[at + needle.length - 1] + 1);
}

const datePatterns = [
  {pattern: /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g, parts: (m) => [Number(m[1]), Number(m[2]), Number(m[3])]},
  {pattern: /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, parts: (m) => [Number(m[3]), Number(m[1]), Number(m[2])]},
  {pattern: /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2}),?\s+(\d{4})\b/gi,
    parts: (m) => [Number(m[3]), monthNumber(m[1]), Number(m[2])]},
  {pattern: /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{4})\b/gi,
    parts: (m) => [Number(m[3]), monthNumber(m[2]), Number(m[1])]}
];

function monthNumber(name) {
  return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
    .indexOf(name.toLowerCase().slice(0, 3)) + 1;
}

export function extractDates(text) {
  const found = [];
  for (const {pattern, parts} of datePatterns) {
    for (const match of text.matchAll(pattern)) {
      const [year, month, day] = parts(match);
      if (!month || month > 12 || day > 31) continue;
      const ms = Date.UTC(year, month - 1, day);
      if (Number.isNaN(ms)) continue;
      found.push({raw: match[0], ms, key: year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0')});
    }
  }
  return found;
}

const round3 = (value) => Math.round(value * 1000) / 1000;

// Numbers only, with dates removed first so a year or a day number is not counted.
export function extractNumbers(text) {
  const withoutDates = extractDates(text).reduce((rest, date) => rest.split(date.raw).join(' '), text);
  const found = [];
  for (const match of withoutDates.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)) {
    const value = Number(match[0].replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    found.push({value, key: String(round3(value)), raw: match[0]});
  }
  return found;
}

// Precomputed once per request; the audits must stay cheap for a 400-row object.
export function indexMaterial(sources) {
  const text = sources.map((source) => source.text).join('\n');
  return {
    text,
    numbers: new Set(extractNumbers(text).map((number) => number.key)),
    dates: extractDates(text)
  };
}

function numberValues(text) {
  return extractNumbers(text).map((number) => number.value);
}

function pairAllows(values) {
  const sums = new Set();
  const deltas = new Set();
  const unique = [...new Set(values.map(round3))];
  for (let left = 0; left < unique.length; left += 1) {
    for (let right = 0; right < unique.length; right += 1) {
      if (left === right) continue;
      sums.add(String(round3(unique[left] + unique[right])));
      if (unique[left] > unique[right]) deltas.add(String(round3(unique[left] - unique[right])));
    }
  }
  return {sums, deltas};
}

const overWords = /^(over|above|beyond|exceeding|exceeds|exceed|more than|greater than|higher than|too high)$/i;
const underWords = /^(under|below|beneath|short of|less than|lower than|within|at most|no more than|remaining|left|behind|early|short)$/i;
const atLeastWords = /^(at least|no less than|minimum|or more)$/i;
const overClaim = /\b(over|above|beyond|exceeding|exceeds|more than|greater than|higher than)\b/i;
const underClaim = /\b(under|below|beneath|short of|short|less than|lower than|within|at most|no more than|remaining|left|behind|early)\b/i;

// "A against B" fixes which number is measured and which is the reference, so the
// direction of the verdict can be re-derived instead of trusted. This is the check that
// catches a value reported as comfortably inside a limit it actually breaks.
function againstProblems(text) {
  const problems = [];
  const pairs = [...text.matchAll(
    /(-?\d[\d,]*(?:\.\d+)?)\s*(?:[a-z%"]+\s*)?(?:against|versus|vs\.?|compared (?:with|to))\s*(?:a|an|the)?\s*(-?\d[\d,]*(?:\.\d+)?)/gi
  )];
  for (const match of pairs) {
    const measured = Number(match[1].replace(/,/g, ''));
    const reference = Number(match[2].replace(/,/g, ''));
    if (!Number.isFinite(measured) || !Number.isFinite(reference) || measured === reference) continue;
    const rest = text.slice(match.index + match[0].length);
    const saysOver = overClaim.test(rest);
    const saysUnder = underClaim.test(rest);
    // Both or neither means the wording is not a single directional claim; leave it.
    if (saysOver === saysUnder) continue;
    const holds = saysOver ? measured > reference : measured < reference;
    if (!holds) {
      problems.push('“' + match[0].trim() + '” is described as ' + (saysOver ? 'over' : 'under') +
        ', but ' + measured + ' is ' + (measured > reference ? 'above' : 'below') + ' ' + reference + '.');
    }
  }
  return problems;
}

// "29h under the 24h limit" with the relation stated directly.
function relationProblems(text, rowNumbers) {
  const problems = [];
  const numbers = numberValues(text).concat(rowNumbers);
  const {deltas} = pairAllows(numbers);
  const pattern = /(-?\d[\d,]*(?:\.\d+)?)\s*[a-z%"]*\s*(?:is|was|were|are|of|at|the|a|an|just|only|now|still|sits|sitting|comes|landed)?\s*(over|above|beyond|exceeds?|exceeding|within|at most|at least|more than|less than|short of|under|below|no more than)\s*(?:the\s*)?(-?\d[\d,]*(?:\.\d+)?)/gi;
  for (const match of text.matchAll(pattern)) {
    const subject = Number(match[1].replace(/,/g, ''));
    const limit = Number(match[3].replace(/,/g, ''));
    if (!Number.isFinite(subject) || !Number.isFinite(limit)) continue;
    // A delta phrase ("5h over the 24h limit") is checked by the arithmetic instead.
    if (subject !== limit && deltas.has(String(round3(Math.abs(limit - subject)))) &&
        numbers.some((value) => Math.abs(Math.abs(limit - value) - subject) < 0.001)) continue;
    const holds = overWords.test(match[2]) ? subject > limit
      : underWords.test(match[2]) ? (subject < limit || (match[2].toLowerCase() === 'within' && subject <= limit))
      : atLeastWords.test(match[2]) ? subject >= limit
      : true;
    if (!holds) problems.push('“' + match[0].trim() + '” does not hold: ' + subject + ' against ' + limit + '.');
  }
  return problems;
}

// Dates are compared, not just quoted: an overdue claim must match the gap between
// dates that are actually present, and that gap then counts as a real number.
function dateProblems(text, rowText) {
  const problems = [];
  const allowed = new Set();
  const dates = extractDates(text);
  const pool = [...dates, ...extractDates(rowText)];

  const orderPattern = /(\S+\s+\d{1,2},?\s+\d{4}|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}\/\d{4})\s*(?:is|was|comes|sits)?\s*(before|after|later than|earlier than|ahead of|behind)\b/gi;
  for (const match of text.matchAll(orderPattern)) {
    const first = extractDates(match[1])[0];
    const second = dates.find((date) => date.raw !== first?.raw);
    if (!first || !second) continue;
    const later = /later|after|ahead/i.test(match[2]);
    const holds = later ? second.ms > first.ms : first.ms < second.ms;
    if (!holds) problems.push('“' + match[0].trim() + '” does not hold for ' + first.key + ' and ' + second.key + '.');
  }

  const gapPattern = /(\d+(?:\.\d+)?)\s*(day|days|week|weeks)\s*(overdue|late|behind|early|ahead|past|after|before)/gi;
  for (const match of text.matchAll(gapPattern)) {
    const stated = Number(match[1]) * (/week/i.test(match[2]) ? 7 : 1);
    const gaps = new Set();
    for (const left of pool) for (const right of pool) {
      if (left.key === right.key) continue;
      gaps.add(Math.round(Math.abs(left.ms - right.ms) / 86400000));
    }
    if (!gaps.size) continue;
    if (gaps.has(stated)) allowed.add(String(round3(stated)));
    else {
      const nearest = Math.min(...[...gaps].map((gap) => Math.abs(gap - stated)));
      problems.push('“' + match[0].trim() + '” does not match the dates here; the gap is ' + nearest + ' day' +
        (nearest === 1 ? '' : 's') + ' different.');
    }
  }
  return {problems, allowed};
}

const absencePattern = /\b(no|never|none|not|didn'?t|doesn'?t|hasn'?t|haven'?t|without|absent|missing)\b/i;

// Audits one model-written value. `material` is the index built by indexMaterial.
// Numbers may come from the material, from the row, from the value itself, from a gap
// between two of them, or from a date gap that checked out. Nothing else passes.
export function auditAuthoredValue({value, rowText = '', material}) {
  const text = typeof value === 'string' ? value.trim() : '';
  const problems = [];
  if (!text) return {problems, absence: false};

  const dates = dateProblems(text, rowText);
  const rowNumbers = numberValues(rowText);
  const cellNumbers = numberValues(text);
  const {sums, deltas} = pairAllows([...rowNumbers, ...cellNumbers]);
  // A sum is only expected when the value says it is summing something.
  const sumsClaimed = /\b(total|totalling|totaling|combined|sum|altogether|in all|across both)\b/i.test(text);
  const inRow = new Set(rowNumbers.map((number) => String(round3(number))));

  for (const number of extractNumbers(text)) {
    const key = number.key;
    if (material.numbers.has(key) || inRow.has(key) || deltas.has(key)) continue;
    if (sumsClaimed && sums.has(key)) continue;
    if (dates.allowed.has(key)) continue;
    problems.push('“' + number.raw + '” is not in the material and is not arithmetic on the row’s own numbers.');
  }

  problems.push(...againstProblems(text));
  problems.push(...relationProblems(text, rowNumbers));
  problems.push(...dates.problems);

  return {problems: [...new Set(problems)], absence: absencePattern.test(text)};
}

function listLines(lines, max = 4) {
  const shown = lines.slice(0, max).map((line) => 'line ' + line).join(', ');
  return lines.length > max ? shown + ' and ' + (lines.length - max) + ' more' : shown;
}

// ---------------------------------------------------------------------------
// Prompts and schemas. Constraints live next to the wording they enforce.
// ---------------------------------------------------------------------------

// The plan is a bounded call on a 4096-token context, so its own output is bounded
// too: the table list can only name a table that exists, and the free-text fields
// carry a maximum length. A plan that cannot finish costs the whole request.
function planSchema(headers, tableIds = []) {
  const headerChoices = ['', ...headers];
  const tableChoices = ['', ...tableIds];
  // alias exists for the second table that spells a column differently. With one table
  // it is a guaranteed empty string, and a wide sheet paid for it once per column.
  const withAlias = tableIds.length > 1;
  const columnProperties = {
    field: {type: 'string', maxLength: limits.field},
    kind: {type: 'string', enum: fieldKinds},
    header: {type: 'string', enum: headerChoices},
    basis: {type: 'string', maxLength: 60}
  };
  if (withAlias) columnProperties.alias = {type: 'string', enum: headerChoices};
  return {
    type: 'object',
    properties: {
      title: {type: 'string', maxLength: limits.title},
      kind: {type: 'string', maxLength: limits.kind},
      brief: {type: 'string', maxLength: 240},
      use: {type: 'string', enum: ['answer', 'tables', 'passages', 'blank']},
      tables: {type: 'array', maxItems: Math.max(1, tableIds.length), items: {type: 'string', enum: tableChoices}},
      columns: {
        type: 'array',
        maxItems: limits.fields,
        items: {
          type: 'object',
          properties: columnProperties,
          required: withAlias ? ['field', 'kind', 'header', 'alias', 'basis'] : ['field', 'kind', 'header', 'basis'],
          additionalProperties: false
        }
      },
      filterHeader: {type: 'string', enum: headerChoices},
      filterValue: {type: 'string', maxLength: 120},
      notes: {type: 'array', maxItems: 4, items: {type: 'string', maxLength: 200}}
    },
    required: ['title', 'kind', 'brief', 'use', 'tables', 'columns', 'filterHeader', 'filterValue', 'notes'],
    additionalProperties: false
  };
}

function rowsSchema(fieldCount, sourceIds) {
  return {
    type: 'object',
    properties: {
      rows: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            cells: {type: 'array', items: {type: 'string'}, minItems: fieldCount, maxItems: fieldCount},
            quote: {type: 'string'},
            source: {type: 'string', enum: sourceIds}
          },
          required: ['cells', 'quote', 'source'],
          additionalProperties: false
        }
      }
    },
    required: ['rows'],
    additionalProperties: false
  };
}

function blankRowsSchema(fieldCount) {
  return {
    type: 'object',
    properties: {
      rows: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            cells: {type: 'array', items: {type: 'string'}, minItems: fieldCount, maxItems: fieldCount}
          },
          required: ['cells'],
          additionalProperties: false
        }
      }
    },
    required: ['rows'],
    additionalProperties: false
  };
}

function authoredCellsSchema(rowIndexes, fieldCount) {
  return {
    type: 'object',
    properties: {
      values: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            row: {type: 'string', enum: rowIndexes.map(String)},
            cells: {type: 'array', items: {type: 'string'}, minItems: fieldCount, maxItems: fieldCount}
          },
          required: ['row', 'cells'],
          additionalProperties: false
        }
      }
    },
    required: ['values'],
    additionalProperties: false
  };
}

// The layout keeps its original shape: up to four blocks, each free to choose the
// fields it shows, so a document block can leave out a column a table needs. That rich
// reply is the primary ask; only a reply the token budget cut off falls back to the
// compact one-view retry, which shows the object's own fields.
function blocksSchema(fields) {
  return {
    type: 'object',
    properties: {
      blocks: {
        type: 'array',
        maxItems: 4,
        items: {
          type: 'object',
          properties: {
            view: {type: 'string', enum: views},
            title: {type: 'string'},
            fields: {type: 'array', items: {type: 'string', enum: fields}, minItems: 1}
          },
          required: ['view', 'title', 'fields'],
          additionalProperties: false
        }
      }
    },
    required: ['blocks'],
    additionalProperties: false
  };
}

function planMessages({input, tables, excerpts}) {
  const {prompt, sources, history, previous} = input;
  const rules = [
    'You decide the shape of one work object: its title, kind, field names, and what each field is for.',
    'Field names and kind are yours to invent, in the words the request uses. There is no fixed list.',
    'Every field has a kind. "sourced" is a value copied from the material: it must map to a real column header (use="tables") or be quoted from the passage (use="passages").',
    '"derived" is something the request asks you to work out — a comparison, gap, threshold verdict or total. Give its basis in the plan, e.g. "hours logged against the policy limit".',
    '"narrative" is a reason, recommendation or paraphrase the request asks for. Give its basis too.',
    'Use "derived" and "narrative" when the request asks for judgement or analysis; do not force the reader to subtract two columns themselves, and do not refuse a analysis because the material does not spell out the answer.',
    'Choose use="tables" when the material is a sheet and the rows are its rows. Map each sourced field to a column header from the catalogue, verbatim, and name the table by its bracketed id in tables. Use alias only when a second table spells the same column differently. Give derived and narrative fields header "" and alias "".',
    'Choose use="passages" when the material is prose, notes, a transcript or a message. Name the fields; you do not write values in this step.',
    'Choose use="blank" only when the request asks for a plan, template, checklist, outline or agenda and no supplied material provides the values.',
    'Choose use="answer" when the request wants a short reply and no table: an explanation, a recommendation, one fact, or a question about the reader’s own data. Then columns may be empty.',
    'When the request asks about business data and no material was attached, choose use="answer" and say in brief which records or file you need. Never present an empty template as if it answered a data question.',
    'Never map a field to a column that is not in the catalogue. Never invent a column header.',
    'One row per record. Do not summarise several records into one row. Pick the smallest set of fields that answers the request.',
    'brief: 1–2 sentences for the person saying what the object contains and, if it matters, which input is missing. No preamble, no promise of future work.',
    'notes: only a concrete limit of the material, e.g. a value it does not state. Leave empty otherwise.',
    'Write the JSON object only. Do not explain your choices.'
  ].join(' ');

  const historyLines = history.slice(-2).map((turn) => turn.role + ': ' + turn.content.slice(0, 300)).join('\n');

  const parts = ['Request: ' + prompt];
  if (historyLines) parts.push('Earlier turns:\n' + historyLines);
  if (previous) {
    parts.push('Existing object you are revising — keep its title, kind and fields unless the request changes them: ' +
      JSON.stringify({
        title: previous.title,
        kind: previous.kind,
        columns: previous.columns.map((column) => column.field + ' (' + column.kind + ')'),
        rows: previous.rows.length
      }));
  }
  parts.push(tables.length
    ? 'Table catalogue — name each table by its bracketed id in tables:\n' + tables.map((table) => tableAddress(table) +
        (table.rows.length ? '\n  sample: ' + tableSample(table).join('\n  sample: ') : '')).join('\n')
    : 'Table catalogue: none.');
  parts.push('Available column headers: ' + (tables.length
    ? JSON.stringify([...new Set(tables.flatMap((table) => table.header))])
    : '[] — no sheet is attached, so every field must use header ""'));
  if (excerpts.length) {
    parts.push('Passages, most relevant first:\n' + excerpts.map((excerpt) =>
      '[' + excerpt.id + '] ' + excerpt.title + '\n' + excerpt.text.slice(0, 400)).join('\n---\n'));
  }
  parts.push('Sources supplied: ' + (sources.length ? sources.map((source) => source.title).join('; ') : 'none'));
  return [
    {role: 'system', content: rules},
    {role: 'user', content: parts.join('\n\n')}
  ];
}

// Every prompt builds its field list here, from the one shape the rest of the module
// uses. A missing name throws instead of reaching the model as "undefined".
function describeFields(fields) {
  const named = fields.map((field) => ({
    field: typeof field?.field === 'string' ? field.field.trim() : '',
    kind: fieldKinds.includes(field?.kind) ? field.kind : 'sourced'
  }));
  for (const field of named) {
    if (!field.field) throw new Error('A field name was lost before the model was asked for values.');
  }
  return named;
}

function rowsMessages({input, fields: rawFields, chunk, planned}) {
  const fields = describeFields(rawFields);
  const kinds = fields.map((field) => field.field + ' (' + field.kind + ')').join(', ');
  const rules = planned
    ? [
        'Build the blank structure the request asks for. One row per item.',
        'Write only structural labels a person would fill in themselves: step names, section titles, field prompts. Do not state facts, figures, dates, names or results — the material does not provide them, and empty is the honest value.',
        'Each row needs exactly ' + fields.length + ' cells, in this order: ' + kinds + '. Use an empty string for anything not yet known.'
      ].join(' ')
    : [
        'Extract the records this request asks for from the passage. One row per record.',
        'sourced fields: copy the value verbatim from the passage — same wording, spelling, punctuation and numbers. Never paraphrase, round, expand an abbreviation, or merge two records into one row.',
        'derived fields: work the value out and write the inputs with the result, e.g. "9 staff scheduled against a 6 staff need: 3 short". Every number must be copied from the row or be arithmetic on those numbers. State the direction honestly: compare the numbers before you write over, under, within or overdue.',
        'narrative fields: at most 20 words, using only what the row and passage state. If the material has no record of something, write "no record of X" — never "X did not happen".',
        'If the passage does not state a value, use an empty string. Never guess, and never carry a value over from the request text.',
        'quote: copy the shortest contiguous excerpt of the passage that supports the row, exactly as written. source: the passage id.',
        'Each row needs exactly ' + fields.length + ' cells, in this order: ' + kinds + '.',
        'Return no rows when the passage has nothing for this request.'
      ].join(' ');
  return [
    {role: 'system', content: rules},
    {role: 'user', content: 'Request: ' + input.prompt + '\n\nPassage [' + chunk.id + '] ' + chunk.title + ':\n' + chunk.text}
  ];
}

function authoredMessages({input, fields: rawFields, rows}) {
  const fields = describeFields(rawFields);
  // Each row is written out as name: value pairs. Concatenating the row object
  // produced "[object Object]", which left the model with no evidence at all.
  const listed = rows.map((row) => '[' + row.index + '] ' + Object.entries(row.text)
    .map(([name, value]) => name + ': ' + value).join(' | ')).join('\n');
  return [
    {
      role: 'system',
      content: [
        'You are adding columns to a table that already exists. Each row below lists the values the material states for that record.',
        'Write one value per row for each of these fields: ' + fields.map((field) => field.field + ' (' + field.kind + ')').join(', ') + '.',
        'derived: work it out and write that row’s own inputs with the result — the two values, the word against, then the difference with over, under, within or short. Every number must be in that row’s values or be arithmetic on them. Compare the numbers before writing over, under, within, overdue or short.',
        'narrative: one sentence of at most 20 words, using only that row’s values. Give the reason or the recommendation the request asks for.',
        'If a row does not carry the inputs the field needs, use an empty string. An empty cell is correct; a guessed one is not.',
        'If the material has no record of something, write "no record of X", never "X did not happen".',
        'Do not repeat a field name in the value, keep IDs and figures exactly as the row has them, and write no praise or preamble.',
        'Return one entry per row index, with exactly ' + fields.length + ' cells in this field order: ' +
          JSON.stringify(fields.map((field) => field.field)) + '.'
      ].join(' ')
    },
    {role: 'user', content: 'Request: ' + input.prompt + '\n\nRows:\n' + listed}
  ];
}

// The retry after a cut-off reply: one view, one title, no field list to repeat.
function oneViewSchema() {
  return {
    type: 'object',
    properties: {
      view: {type: 'string', enum: views},
      title: {type: 'string', maxLength: 60}
    },
    required: ['view', 'title'],
    additionalProperties: false
  };
}

const tableAddress = (table) => table.title + ' [' + table.id + '] ' + table.header.join(' | ') +
  ' — ' + table.rows.length + ' rows';

function tableSample(table) {
  return table.rows.slice(0, maxTableSamples).map((row) => row.cells
    .map((cell) => (cell.length > sampleCell ? cell.slice(0, sampleCell) + '…' : cell))
    .join(' | '));
}

function blocksMessages(object) {
  const sample = object.rows.slice(0, 2)
    .map((row) => JSON.stringify(Object.fromEntries(object.fields.map((field, index) => [field, row.cells[index]]))))
    .join('\n');
  return [
    {
      role: 'system',
      content: [
        'Choose how to present this object to the person who asked for it.',
        'Views: "table" for rows to scan and edit; "document" for something to read straight through, such as a handoff memo, brief, summary or instructions; "cards" for a handful of records to browse one at a time; "metrics" for a few figures the person will compare at a glance.',
        'A memo or handoff request wants "document". A working list wants "table". Give several blocks when the object supports both, e.g. a document first and its table beneath. Order them by what the person needs first.',
        'Every block title is plain words for that section. Every block field must come from the field list; never add one that is not listed.',
        'Return one to four blocks.'
      ].join(' ')
    },
    {
      role: 'user',
      content: 'Request: ' + object.prompt + '\nKind: ' + object.kind + '\nTitle: ' + object.title +
        '\nFields: ' + JSON.stringify(object.fields) + '\nRows: ' + object.rows.length +
        (sample ? '\nExample rows:\n' + sample : '')
    }
  ];
}

function oneViewMessages(object) {
  return [
    {
      role: 'system',
      content: 'Choose one view for this object: "table" for rows to scan, "document" for prose to read straight through, "cards" for a few records, "metrics" for a few figures. Answer with the JSON object only; do not explain.'
    },
    {
      role: 'user',
      content: 'Request: ' + object.prompt + '\nKind: ' + object.kind + '\nTitle: ' + object.title +
        '\nRows: ' + object.rows.length
    }
  ];
}

// Parses a layout reply strictly. A cut-off reply stays rejected here rather than
// becoming a half-rendered object.
function readBlocks(content, object) {
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) throw new Error('the layout reply was empty');
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new Error('the layout reply was cut off'); }
  if (!Array.isArray(parsed.blocks)) throw new Error('the layout reply chose no view');
  const seen = new Set();
  const blocks = [];
  for (const block of parsed.blocks) {
    if (!block || typeof block !== 'object') continue;
    if (!views.includes(block.view)) continue;
    const title = typeof block.title === 'string' && block.title.trim()
      ? block.title.trim().slice(0, limits.title)
      : object.title;
    const fields = Array.isArray(block.fields) && block.fields.length ? block.fields : object.fields;
    // The same view twice would render the same rows twice, so it is kept once.
    const key = block.view + '\u0000' + title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    blocks.push({view: block.view, title, fields});
  }
  return blocks;
}

// The layout is presentation, so a truncated reply gets one narrower retry instead of
// a bigger budget or a bigger loop. Every other failure is reported as it was.
async function askForBlocks({call, object, signal, report = () => {}}) {
  try {
    const {content} = await call.complete({
      messages: blocksMessages(object),
      schema: blocksSchema(object.fields),
      maxTokens: 320
    }, signal);
    const blocks = readBlocks(content, object);
    if (blocks.length) return blocks;
    throw new Error('the layout reply chose no view');
  } catch (error) {
    if (signal?.aborted || !/cut off|empty|stopped before finishing/i.test(error.message)) throw error;
    report('The layout reply was incomplete. Choosing a simpler view…');
  }

  const {content} = await call.complete({
    messages: oneViewMessages(object),
    schema: oneViewSchema(),
    maxTokens: 160
  }, signal);
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) throw new Error('the layout reply was empty');
  let reply;
  try { reply = JSON.parse(text); } catch { throw new Error('the layout reply was cut off'); }
  if (!views.includes(reply?.view)) throw new Error('the layout reply chose no view');
  const title = typeof reply.title === 'string' && reply.title.trim()
    ? reply.title.trim().slice(0, limits.title)
    : object.title;
  return [{view: reply.view, title, fields: object.fields}];
}

// ---------------------------------------------------------------------------
// Ranking. The reranker decides what the small model reads; it never decides values.
// ---------------------------------------------------------------------------

async function rerankChunks(call, query, chunks, signal) {
  if (!chunks.length) return [];
  const scored = [];
  const wave = 24;
  for (let start = 0; start < chunks.length; start += wave) {
    const slice = chunks.slice(start, start + wave);
    const results = await call.rerank({query, documents: slice.map((chunk) => chunk.title + '\n' + chunk.text)}, signal);
    if (!Array.isArray(results)) throw new Error('The evidence model returned no ranking.');
    for (const result of results) {
      const chunk = slice[result.index];
      if (chunk) scored.push({...chunk, score: Number(result.score) || 0});
    }
  }
  scored.sort((left, right) => right.score - left.score);
  return scored;
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

function canonicalHeaderIndex(table, wanted) {
  const target = normaliseForMatch(wanted || '');
  if (!target) return -1;
  return table.header.findIndex((header) => normaliseForMatch(header) === target);
}

function filterMatches(cell, value) {
  const target = normaliseForMatch(value);
  if (!target) return true;
  const cellText = normaliseForMatch(cell || '');
  return cellText === target || cellText.includes(target);
}

// Sourced columns are copied from the parsed sheet. Derived and narrative columns are
// left blank here and filled by the authoring pass, which audits what it is given.
function buildFromTables({plan, tables, kinds}) {
  const columns = plan.columns
    .map((column) => ({field: String(column.field || '').trim(), header: column.header, alias: column.alias}))
    .filter((column) => column.field);

  // A plan that names the same table twice would transcribe every row twice, so the
  // ids are de-duplicated before any row is built.
  const wanted = [...new Set(plan.tables.map(String))];
  const chosen = wanted.map((id) => tables.find((table) => table.id === id)).filter(Boolean);
  const usable = chosen.length ? chosen : tables;

  const rows = [];
  const notes = [];
  const unresolved = new Map();
  const reportUnresolved = (field, reason, line) => {
    const key = field + '\u0000' + reason;
    if (!unresolved.has(key)) unresolved.set(key, {field, reason, lines: []});
    if (line != null) unresolved.get(key).lines.push(line);
  };

  let filteredOut = 0;
  let overflow = 0;
  let filterApplied = false;
  let filterAppliedValue = '';

  for (const table of usable) {
    const indexes = columns.map((column) => {
      const kind = kinds.get(column.field);
      if (kind !== 'sourced') return -1;
      const direct = canonicalHeaderIndex(table, column.header);
      return direct >= 0 ? direct : canonicalHeaderIndex(table, column.alias);
    });
    columns.forEach((column, position) => {
      if (kinds.get(column.field) === 'sourced' && indexes[position] < 0) {
        reportUnresolved(column.field, 'is not a column of ' + table.title, null);
      }
    });

    let filterIndex = -1;
    let filterValue = '';
    if (plan.filterHeader && plan.filterValue && plan.filterValue.trim()) {
      const index = canonicalHeaderIndex(table, plan.filterHeader);
      if (index >= 0) {
        const matching = table.rows.filter((row) => filterMatches(row.cells[index], plan.filterValue));
        // A filter that matches nothing must not empty the sheet; keep every row.
        if (matching.length) { filterIndex = index; filterValue = plan.filterValue.trim(); }
      }
    }

    for (const row of table.rows) {
      if (filterIndex >= 0 && !filterMatches(row.cells[filterIndex], filterValue)) { filteredOut += 1; continue; }
      if (filterIndex >= 0) { filterApplied = true; filterAppliedValue = filterValue; }
      const cells = columns.map((column, position) => {
        const index = indexes[position];
        if (index < 0) return '';
        const value = (row.cells[index] || '').trim();
        if (!value) reportUnresolved(column.field, 'is blank where the material states no value', row.line);
        return value;
      });
      if (rows.length >= limits.rows) { overflow += 1; continue; }
      rows.push({cells, sources: [table.id], line: row.line});
    }

    for (const ragged of table.ragged) {
      notes.push('“' + table.title + '” line ' + ragged.line + ' has ' + ragged.extra +
        ' more cells than its header, so those cells are not carried into the object.');
    }
  }

  if (filterApplied) {
    notes.push('Showing rows where “' + plan.filterHeader + '” is “' + filterAppliedValue + '”. ' +
      filteredOut + ' of ' + (filteredOut + rows.length) + ' rows are not shown.');
  } else if (plan.filterValue && plan.filterValue.trim()) {
    const headerKnown = usable.some((table) => canonicalHeaderIndex(table, plan.filterHeader) >= 0);
    notes.push(headerKnown
      ? 'No row matched “' + plan.filterValue + '”, so every row is shown.'
      : 'There is no column named “' + plan.filterHeader + '”, so no filter was applied and every row is shown.');
  }
  if (overflow) notes.push(overflow + ' more rows exist than fit in one object; they are not shown.');
  for (const entry of unresolved.values()) {
    const where = entry.lines.length ? ' (' + listLines(entry.lines) + ')' : '';
    notes.push('“' + entry.field + '” ' + entry.reason + where + '. Kept blank.');
  }
  return {rows, notes, usedTables: usable, columns};
}

// Prose path. Sourced cells must be found in the passage; derived and narrative cells
// are audited instead of being matched, so analysis survives while invented inputs do not.
function buildFromPassages({plan, chunks, input, kinds, material}) {
  const columns = plan.columns.map((column) => String(column.field || '').trim()).filter(Boolean);
  const rows = [];
  const notes = [];
  const cleared = [];
  const blanks = new Map();
  const unanchored = {count: 0};
  let absence = 0;
  const byId = new Map(input.sources.map((source) => [source.id, source]));

  for (const chunk of chunks) {
    const source = byId.get(chunk.id);
    if (!source) continue;
    for (const draft of chunk.rows || []) {
      const proposed = Array.isArray(draft.cells) ? draft.cells : [];
      // A record with the wrong number of cells is kept and reported, never dropped.
      if (proposed.length !== columns.length) {
        notes.push('A record from “' + source.title + '” came back with ' + proposed.length +
          ' values for ' + columns.length + ' fields; it is kept with the surplus removed and the gap blank.');
      }
      const cells = columns.map((_, index) => proposed[index]);
      const quote = typeof draft.quote === 'string' ? draft.quote.trim() : '';
      const anchor = locateValue(chunk.text, quote) || locateValue(source.text, quote);
      if (!anchor) {
        unanchored.count += 1;
        rows.push({cells: columns.map(() => ''), sources: [source.id]});
        continue;
      }
      const verified = cells.map((cell, index) => {
        const value = typeof cell === 'string' ? cell.trim() : '';
        if (!value) { blanks.set(columns[index], (blanks.get(columns[index]) || 0) + 1); return ''; }
        const kind = kinds.get(columns[index]) || 'sourced';
        if (kind === 'sourced') {
          const grounded = locateValue(anchor, value) || locateValue(chunk.text, value);
          if (grounded) return grounded;
          cleared.push('“' + value.slice(0, 40) + '” for “' + columns[index] + '” is not in “' + source.title + '”');
          return '';
        }
        const audit = auditAuthoredValue({value, rowText: anchor, material});
        if (audit.absence) absence += 1;
        if (audit.problems.length) {
          cleared.push(audit.problems[0] + ' (' + columns[index] + ', ' + source.title + ')');
          return '';
        }
        return value;
      });
      if (rows.length >= limits.rows) { notes.push('Only the first ' + limits.rows + ' records are included.'); break; }
      rows.push({cells: verified, sources: [source.id]});
    }
  }

  for (const [field, count] of blanks) {
    notesPush(notes, '“' + field + '” is blank for ' + count + ' record' + (count === 1 ? '' : 's') +
      ' where the passage does not state it.');
  }
  if (unanchored.count) {
    notesPush(notes, unanchored.count + ' record' + (unanchored.count === 1 ? '' : 's') +
      ' could not be traced to an exact quote and ' + (unanchored.count === 1 ? 'is' : 'are') +
      ' kept with blank cells rather than filled in.');
  }
  if (cleared.length) {
    notesPush(notes, 'Cleared because the material does not support the value: ' + cleared.slice(0, 3).join('; ') +
      (cleared.length > 3 ? '; and ' + (cleared.length - 3) + ' more' : '') + '.');
  }
  if (!rows.length) notesPush(notes, 'No records could be read from the passages for this request.');
  return {rows, notes, usedTables: [], absence};
}

function buildFromBlank({plan}) {
  const rows = (plan.authored || []).slice(0, limits.rows)
    .map((draft) => (Array.isArray(draft.cells) ? draft.cells : []).map((cell) => String(cell).trim()))
    .filter((cells) => cells.some(Boolean))
    .map((cells) => ({cells, sources: []}));
  const notes = ['This is a planning structure, not a summary: no supplied source provides these values, so every cell stays blank until someone fills it in.'];
  return {rows, notes, usedTables: []};
}

function notesPush(notes, note) {
  if (!notes.includes(note)) notes.push(note);
}

function describePlanProblem(plan, tables, {hasMaterial, templateIntent}) {
  if (!plan || typeof plan !== 'object') return 'the draft was not an object';
  if (typeof plan.title !== 'string' || !plan.title.trim()) return 'the draft had no title';
  if (typeof plan.kind !== 'string' || !plan.kind.trim()) return 'the draft had no kind';
  if (!['answer', 'tables', 'passages', 'blank'].includes(plan.use)) return 'the draft did not choose how to use the material';
  if (!Array.isArray(plan.columns)) return 'the draft did not return a field list';
  // A data question with nothing attached is answered, not dressed up as an object.
  if (!hasMaterial && plan.use !== 'answer' && !templateIntent) {
    return 'no material was attached for a question about data';
  }
  if (plan.use === 'answer') return null;
  if (!plan.columns.length) return 'the draft chose no fields';
  const fields = plan.columns.map((column) => String(column?.field || '').trim()).filter(Boolean);
  if (!fields.length) return 'the draft chose no fields';
  if (fields.length > limits.fields) return 'the draft chose more than ' + limits.fields + ' fields';
  if (new Set(fields.map((field) => field.toLowerCase())).size !== fields.length) return 'the draft repeated a field name';
  if (plan.columns.some((column) => !fieldKinds.includes(column.kind))) return 'a field had no valid kind';
  if (plan.use === 'tables' && !tables.length) return 'the draft chose table mode without a table';
  if (plan.use === 'tables' && !plan.columns.some((column) => column.header)) {
    return 'no field is mapped to a column of the sheet';
  }
  return null;
}

// Two field names that differ only by case cannot both be columns of one object, and a
// constrained model does produce them ("Owner" beside "owner"). The first spelling is
// kept and the later duplicate dropped, so a name collision costs a field instead of
// the whole request. The sheet's own columns are never touched by this.
function dropDuplicateFields(plan) {
  if (!Array.isArray(plan?.columns)) return plan;
  const seen = new Set();
  const columns = [];
  for (const column of plan.columns) {
    const key = String(column?.field ?? '').trim().toLowerCase();
    if (!key) { columns.push(column); continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    columns.push(column);
  }
  return {...plan, columns};
}

// One retry with the rejection reason attached: enough for a constrained model, and
// bounded so a weak draft cannot turn into an unbounded loop of model calls.
async function askForPlan({call, input, tables, excerpts, signal, report, hasMaterial, templateIntent}) {
  const headers = [...new Set(tables.flatMap((table) => table.header))];
  const messages = planMessages({input, tables, excerpts});
  const schema = planSchema(headers, tables.map((table) => table.id));
  let lastProblem = '';
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const {content} = await call.complete({messages, schema, maxTokens: 700}, signal);
    let plan;
    try { plan = JSON.parse(content); } catch { lastProblem = 'the draft was not valid JSON'; continue; }
    plan = dropDuplicateFields(plan);
    const problem = describePlanProblem(plan, tables, {hasMaterial, templateIntent});
    if (!problem) return plan;
    lastProblem = problem;
    if (attempt === 1) {
      report('Reshaping the draft — ' + problem + '…');
      messages.push({role: 'assistant', content: String(content).slice(0, 1200)});
      messages.push({role: 'user', content: 'That draft was rejected: ' + problem +
        '. Return a corrected draft, same schema, using only the listed column headers.'});
    }
  }
  throw new Error('The model could not produce a usable object: ' + lastProblem + '.');
}

// Used only when the plan still insists on a data object with nothing to ground it.
// The reply asks for the material instead of handing back an empty success.
function materialRequestText(prompt) {
  return 'I need the records for this: attach the file or paste the rows, and I will build “' +
    prompt.replace(/\s+/g, ' ').trim().slice(0, 60) + '” from them. Without them any table would be invented.';
}

// Fills derived and narrative columns. Rows are batched to stay inside the context;
// rows the batching cannot reach are reported instead of quietly left blank.
async function fillAuthored({call, input, rows, authoredFields, material, signal}) {
  const notes = [];
  const cleared = [];
  let absence = 0;
  const limit = authoredRowsPerCall * maxAuthoredCalls;

  for (let start = 0; start < Math.min(rows.length, limit); start += authoredRowsPerCall) {
    const batch = rows.slice(start, start + authoredRowsPerCall);
    const payload = batch.map((row, offset) => ({
      index: start + offset,
      text: Object.fromEntries(input.fields
        .map((field, index) => [field, row.cells[index]])
        .filter(([, value]) => value))
    }));
    const {content} = await call.complete({
      messages: authoredMessages({
        input,
        fields: authoredFields.map(({field, kind}) => ({field, kind})),
        rows: payload
      }),
      schema: authoredCellsSchema(batch.map((_, offset) => start + offset), authoredFields.length),
      maxTokens: 900
    }, signal);

    let parsed;
    try { parsed = JSON.parse(content); } catch {
      throw new Error('The model returned worked-out columns that could not be read. Try again.');
    }
    if (!Array.isArray(parsed.values)) throw new Error('The model returned worked-out columns in an unexpected shape. Try again.');
    const values = new Map();
    for (const entry of parsed.values) {
      const index = Number(entry?.row);
      if (!Number.isInteger(index) || index < start || index >= start + batch.length) continue;
      if (!Array.isArray(entry.cells) || entry.cells.length !== authoredFields.length) continue;
      if (!values.has(index)) values.set(index, entry.cells);
    }

    batch.forEach((row, offset) => {
      const index = start + offset;
      const cells = values.get(index);
      const rowText = input.fields.map((field, position) => field + ': ' + row.cells[position]).join('\n');
      authoredFields.forEach(({field, position}, slot) => {
        const value = cells ? String(cells[slot] || '').trim() : '';
        if (!value) return;
        const audit = auditAuthoredValue({value, rowText, material});
        if (audit.absence) absence += 1;
        if (audit.problems.length) { cleared.push(audit.problems[0] + ' (' + field + ')'); return; }
        row.cells[position] = value;
      });
    });
  }

  if (rows.length > limit) {
    notes.push('Rows after the first ' + limit + ' do not carry the worked-out values; only the transcribed columns are filled.');
  }
  // A blank here means no value was produced or the value did not check out. The note
  // must not blame the row, which may well have carried every input.
  const missing = authoredFields.length * rows.length - rows.reduce((total, row) =>
    total + authoredFields.filter(({position}) => row.cells[position]).length, 0);
  if (missing) {
    notes.push(missing + ' worked-out cell' + (missing === 1 ? ' is' : 's are') +
      ' blank: no value came back for ' + (missing === 1 ? 'it' : 'them') +
      ', or the value that came back could not be checked against the row.');
  }
  if (cleared.length) {
    notes.push('Cleared because the numbers or the comparison did not check out: ' + cleared.slice(0, 3).join('; ') +
      (cleared.length > 3 ? '; and ' + (cleared.length - 3) + ' more' : '') + '.');
  }
  return {notes, absence};
}


// ---------------------------------------------------------------------------
// Entry point used by /api/work.
// ---------------------------------------------------------------------------

// Answer mode: a short reply, no object. Used for explanations, recommendations and
// for data questions that arrived without material.
async function answerDirectly({call, input, sources, excerpts, plan, signal}) {
  const schema = {
    type: 'object',
    properties: {
      text: {type: 'string'},
      citations: {
        type: 'array',
        maxItems: 3,
        items: {type: 'string', enum: sources.length ? sources.map((source) => source.id) : ['']}
      }
    },
    required: ['text', 'citations'],
    additionalProperties: false
  };
  const context = excerpts.length
    ? excerpts.map((excerpt) => '[' + excerpt.id + '] ' + excerpt.title + '\n' + excerpt.text.slice(0, 700)).join('\n---\n')
    : 'No material was attached.';
  const {content} = await call.complete({
    messages: [
      {
        role: 'system',
        content: [
          'Answer the person in one to three sentences.',
          'Use only the material below. If it does not contain the fact, say what is missing and which records or file would settle it; do not fill the gap yourself.',
          'Never invent a figure, name, date, threshold or outcome, and never claim an action was taken.',
          'No preamble, no restating the question.'
        ].join(' ')
      },
      {role: 'user', content: 'Request: ' + input.prompt + '\n\nMaterial:\n' + context}
    ],
    schema,
    maxTokens: 320
  }, signal);

  let reply;
  try { reply = JSON.parse(content); } catch {
    throw new Error('The model returned a reply that could not be read. Try again.');
  }
  const text = typeof reply.text === 'string' ? reply.text.trim() : '';
  if (!text) throw new Error('The model returned an empty reply. Try again.');
  const citations = (Array.isArray(reply.citations) ? reply.citations : [])
    .filter((id) => sources.some((source) => source.id === id));
  return {text: clip(text, 900), object: null, citations};
}

export async function createWorkObject({input, call, emit = () => {}, signal, modelNames = {}}) {
  const reranker = modelNames.rerank || 'Qwen3-Reranker-0.6B';
  const writer = modelNames.answer || 'Qwen3-4B-Instruct-2507';
  const report = (message) => emit({type: 'status', message});

  report('Reading the material you supplied…');

  // Records pasted into the message become a source of their own, so a row built from
  // them cites something the browser can show. Instructions alone are never evidence.
  const inline = extractInlineSources(input.prompt);
  if (inline.length) report('Found records in your message — reading them as a source…');
  const inlineSources = inline.map((item, index) => ({
    id: uniqueSourceId(input.sources, index === 0 ? 'message' : 'message-' + (index + 1)),
    title: item.title.slice(0, limits.sourceTitle),
    text: item.text.slice(0, limits.sourceText)
  }));
  const sources = [...input.sources, ...inlineSources];
  const context = {...input, sources, inlineSources};

  const tables = sources.map(parseDelimitedTable).filter(Boolean);
  // Passages are ranked for every source, sheet or prose, so the extraction path can
  // read a sheet's lines when the request is not about its columns.
  const chunks = sources.flatMap((source) => chunkText(source.text).map((text, index) => ({
    id: source.id,
    title: source.title,
    index,
    text
  })));
  const material = indexMaterial(sources);

  const query = input.prompt + (input.previous
    ? '\n' + input.previous.title + '\n' + input.previous.fields.join(', ')
    : '');
  const passages = sources.length ? await rerankChunks(call, query, chunks, signal) : [];
  const excerpts = passages.slice(0, 4);

  report(sources.length
    ? 'Choosing the parts that matter with ' + reranker + '…'
    : 'No material attached — working out what you need…');

  const hasMaterial = sources.length > 0;
  const templateIntent = /\b(template|checklist|outline|agenda|structure|framework|worksheet|sections?|fields?)\b/i
    .test(input.prompt);

  let plan;
  try {
    plan = await askForPlan({
      call, input: context, tables, excerpts, signal, report, hasMaterial, templateIntent
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (!hasMaterial && !templateIntent) {
      // A data question with nothing attached gets a request for the material rather
      // than a failed request or an empty object.
      return {
        text: materialRequestText(input.prompt),
        object: null,
        citations: [],
        inlineSources
      };
    }
    throw error;
  }

  if (plan.use === 'answer') {
    report('Answering directly with ' + writer + '…');
    const answer = await answerDirectly({call, input: context, sources, excerpts, plan, signal});
    return {...answer, inlineSources};
  }

  const columns = plan.columns
    .map((column) => ({
      field: String(column.field || '').trim(),
      kind: column.kind,
      basis: String(column.basis || '').trim()
    }))
    .filter((column) => column.field);
  const kinds = new Map(columns.map((column) => [column.field, column.kind]));
  const fields = columns.map((column) => column.field);

  let rows;
  let notes;
  let usedTables = [];
  let absence = 0;

  if (plan.use === 'tables') {
    report('Copying values from the sheet, not from the model…');
    ({rows, notes, usedTables} = buildFromTables({plan, tables, kinds}));
    const authoredFields = columns
      .map((column, position) => ({field: column.field, position, kind: column.kind}))
      .filter((column) => column.kind !== 'sourced');
    if (authoredFields.length && rows.length) {
      report('Working out the analysed columns with ' + writer + '…');
      const authored = await fillAuthored({call, input: {...context, fields, kinds}, rows, authoredFields, material, signal});
      notes.push(...authored.notes);
      absence += authored.absence;
    }
  } else if (plan.use === 'passages') {
    report('Reading the most relevant passages with ' + writer + '…');

    // A chunk that comes back with no rows is asked again once, with the field names
    // spelled out. Only then is "this passage has no records" accepted.
    const readChunk = async (chunk, correction) => {
      const messages = rowsMessages({input: context, fields: columns, chunk, planned: false});
      if (correction) {
        messages.push({role: 'assistant', content: '{"rows":[]}'});
        messages.push({role: 'user', content: correction});
      }
      const {content} = await call.complete({
        messages,
        schema: rowsSchema(columns.length, [chunk.id]),
        maxTokens: 800
      }, signal);
      let parsed;
      try { parsed = JSON.parse(content); } catch {
        throw new Error('The model returned records that could not be read. Try again.');
      }
      if (!Array.isArray(parsed.rows)) throw new Error('The model returned records in an unexpected shape. Try again.');
      return parsed.rows;
    };

    const extracted = [];
    for (const chunk of passages.slice(0, maxChunks + 2)) {
      let chunkRows = await readChunk(chunk);
      if (!chunkRows.length) {
        report('No records in one passage — asking again with the fields named…');
        chunkRows = await readChunk(chunk,
          'That reply had no rows, but this passage may hold records. Use exactly these field names, in this order: ' +
          JSON.stringify(columns.map((column) => column.field)) +
          '. Return one row per record with the exact wording from the passage, or an empty list only if the passage truly contains no such record.');
      }
      extracted.push({...chunk, rows: chunkRows});
      if (extracted.reduce((total, item) => total + item.rows.length, 0) >= limits.rows) break;
    }
    report('Checking every value against its passage…');
    ({rows, notes, absence} = buildFromPassages({plan, chunks: extracted, input: context, kinds, material}));
  } else {
    report('Drafting the blank structure…');
    const {content} = await call.complete({
      messages: rowsMessages({input: context, fields: columns, chunk: {id: '', title: '', text: ''}, planned: true}),
      schema: blankRowsSchema(columns.length),
      maxTokens: 800
    }, signal);
    let parsed;
    try { parsed = JSON.parse(content); } catch {
      throw new Error('The model returned a draft that could not be read. Try again.');
    }
    plan.authored = Array.isArray(parsed.rows) ? parsed.rows : [];
    ({rows, notes} = buildFromBlank({plan}));
  }

  // Absence language is the trap that turns "nothing recorded" into "nothing happened".
  if (absence) {
    notesPush(notes, absence + ' cell' + (absence === 1 ? ' describes' : 's describe') + ' something as absent. Read ' + (absence === 1 ? 'it' : 'those') + ' as “no record in the material”, which is not proof it did not happen.');
  }

  const modelNotes = (Array.isArray(plan.notes) ? plan.notes : [])
    .map((note) => String(note).trim())
    .filter((note) => note && note.length <= limits.note);

  const citations = [];
  for (const row of rows) for (const id of row.sources) if (!citations.includes(id)) citations.push(id);
  if (plan.use === 'tables') for (const table of usedTables) if (!citations.includes(table.id)) citations.push(table.id);

  const draft = {
    title: String(plan.title).trim().slice(0, limits.title),
    kind: String(plan.kind).trim().slice(0, limits.kind),
    fields,
    columns,
    rows: rows.map((row) => ({cells: row.cells, sources: row.sources})),
    notes: mergeNotes([...notes, ...modelNotes]),
    blocks: [],
    prompt: input.prompt
  };

  const carried = carryFormulas(input.previous, {fields, rows: rows.length, columns});
  if (carried.formulas.length) draft.formulas = carried.formulas;
  if (carried.dropped) {
    draft.notes = mergeNotes([...draft.notes, 'The formulas on the previous object no longer fit these rows, so no formula is attached. Ask for the calculation again if you still want it.']);
  }

  report('Laying out the object…');
  let blocks = [];
  try {
    blocks = await askForBlocks({call, object: draft, signal, report});
  } catch (error) {
    if (signal?.aborted) throw error;
    // The layout step is presentation only. Say it failed rather than pretend the
    // default table was chosen freely, and keep the object's data intact.
    report('The layout step failed (' + error.message + '). Showing the table instead.');
    blocks = [];
  }
  draft.blocks = blocks;

  // validateWorkObject is the single gate: the browser receives only what it accepts.
  const object = validateWorkObject(draft, 'object');

  const blank = object.rows.reduce((total, row) => total + row.cells.filter((cell) => !cell).length, 0);
  let text;
  if (!object.rows.length) {
    // An empty object is a failure to read the material, not a result. Say so plainly
    // and name the next step; the model's optimistic summary is not shown here.
    const reason = plan.use === 'tables'
      ? 'No row of the attached sheet could be read for this request.'
      : 'No record in the material matched this request.';
    notesPush(object.notes, reason + ' The table is empty on purpose; nothing was filled in.');
    text = reason + ' Name the records, attach the right file, or paste the rows and I will build it from those.';
  } else {
    const brief = String(plan.brief || '').trim().slice(0, 400);
    const summary = brief || (object.rows.length + ' rows in “' + object.title + '”.');
    text = clip(summary + (blank
      ? ' ' + blank + ' cell' + (blank === 1 ? ' is' : 's are') + ' blank; the notes say which.'
      : ''), 600);
  }

  return {
    text,
    object,
    citations: citations.filter((id) => sources.some((source) => source.id === id)),
    inlineSources
  };
}

// A revision keeps the formulas the person already had, but only while they still fit:
// the same fields in the same order and the same rows. Otherwise they are dropped and
// said so, because a formula silently reattached to a different row is worse than one
// the person has to ask for again.
function carryFormulas(previous, {fields, rows, columns}) {
  const formulas = previous?.formulas;
  if (!Array.isArray(formulas) || !formulas.length) return {formulas: [], dropped: false};
  const sameFields = fields.length === previous.fields.length &&
    fields.every((field, index) => field.toLowerCase() === previous.fields[index].toLowerCase());
  if (!sameFields || previous.rows.length !== rows) return {formulas: [], dropped: true};
  try {
    const carried = validateFormulas(JSON.parse(JSON.stringify(formulas)), {fields, rows, columns});
    return {formulas: carried, dropped: carried.length !== formulas.length};
  } catch {
    return {formulas: [], dropped: true};
  }
}

function uniqueSourceId(sources, wanted) {
  if (!sources.some((source) => source.id === wanted)) return wanted;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = wanted + '-' + suffix;
    if (!sources.some((source) => source.id === candidate)) return candidate;
  }
  return wanted + '-' + Date.now();
}

function mergeNotes(notes) {
  const seen = new Set();
  const merged = [];
  for (const note of notes) {
    const clean = String(note || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(clean.length > limits.note ? clean.slice(0, limits.note - 1) + '…' : clean);
  }
  if (merged.length > limits.notes) {
    const kept = merged.slice(0, limits.notes - 1);
    kept.push('…and ' + (merged.length - kept.length) + ' further notes about missing values.');
    return kept;
  }
  return merged;
}

function clip(text, max) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}
