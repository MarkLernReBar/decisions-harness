// Projection of one fresh connector snapshot into a table.
//
// A saved connector read arrives as exactly one cnx- source: a delimited snapshot of
// the records the operator's endpoint returned. When the request asks for those records
// laid out — one row per record, naming the columns they asked for — copying them is a
// projection, not composition. This module copies them before the general composer,
// whose model-written plan can shorten the table ("showing 8 of 24") or carry plan JSON
// into a title.
//
// Contract
//   await connectorDisplay({input, call, emit, signal}) ->
//     null                              not a single-snapshot display; the caller
//                                       continues exactly as before
//     {text, object, citations, inlineSources}
//                                       the table, every row kept, each row citing its
//                                       own excerpt of the snapshot
//   input  the parsed POST /api/work body: {prompt, sources, history, previous}
//   call   the same structured-inference adapter the composer uses
//   emit   status messages, and one work-preview carrying the rows just copied. Never
//          the terminal event; the caller owns that.
//   signal the request's AbortSignal; an aborted request throws instead of answering.
//   validate the work-object validator (validateWorkObject in production)
//
// The model answers one bounded question: is this a display at all, and which observed
// column answers each field the operator named. Every cell, every row and the title are
// then taken from the parsed snapshot by index, so no value, row count or column in the
// result is model-authored. A field the snapshot does not hold is reported, never
// filled. Nothing is filtered, sorted, joined, grouped or summed here: those requests
// return null and belong to the composers that own them.

import {createHash} from 'node:crypto';
import {limits, parseDelimitedTable, validateWorkObject} from './work-object.mjs';

// A snapshot of fetched records. mem- notes and row excerpts are not snapshots.
const FRESH_CONNECTOR = /^cnx-/;

// Requests that change the records or need a second source are not a projection. They
// are recognised here so the cheaper, deterministic answer is "not mine" before a model
// is asked at all. Wording is drawn from the job, never from a fixture.
const RICHER_JOB = /\b(?:join\w*|merge\w*|combin\w*|match(?:es|ed|ing)?\s+(?:against|to|with)|compare\w*|reconcil\w*|cross[- ]?reference\w*|group(?:ed|ing)?\s+by|aggregate\w*|summari[sz]\w*|total(?:s|led)?|count|counts|counting|sum|average|avg|median|percent\w*|ratio|pivot\w*|transpose\w*|reshape\w*|rank(?:ed|ing)?|sort(?:ed|ing)?|order(?:ed)?\s+by|in\s+order\s+of|filter(?:ed|ing)?|exclud\w*|only\s+(?:the\s+)?(?:rows?|records?|ones?|those|where)\b|dedup\w*|distinct|uniq\w*|top\s+\d+|bottom\s+\d+|chart|graph|dashboard|convert\w*|export\s+as|reformat\w*|rewrite|rename|delete|remove\s+(?:the\s+)?(?:column|field|row))\b/i;

// The verbs and nouns of a layout request. "each" and "every" are not enough on their
// own: a question can say "what should we do about each" without asking for a table.
const DISPLAY_CUE = /\b(?:show|list|give|table|rows?|records?|column|columns|display|report|laid?\s+out|as\s+a\s+table|one\s+row\s+per)\b/i;

// A subset clause ("only the accounts that are current", "records where the owner is
// blank") chooses some records. Selecting columns is not a subset, so a request for
// "only the columns …" stays a display.
const SUBSET_CLAUSE = /\b(?:only|just|except|excluding|other\s+than)\s+(?:the\s+|those\s+|these\s+)?(?!columns?\b|fields?\b)[a-z]|\b(?:that|which|where|whose|who)\s+(?:are|is|was|were|has|have|had|do|does|did|not|no)\b|\bwithout\s+(?:a|an|any|the)?\s*[a-z]/i;

// An instruction to change the records opens a clause ("Change the status column to
// say live", "then add a column …"). The same verb inside a sentence describes the
// material ("the set of records to review") and is not an edit.
const EDIT_CLAUSE = /(?:^|[.!?;:]\s*|\bthen\s+|\balso\s+)(?:please\s+)?(?:change|edit|update|replace|set|add|insert|rename|delete|remove|drop)\b/i;

const schema = {
  type: 'object',
  properties: {
    mode: {type: 'string', enum: ['display', 'work']},
    fields: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        properties: {
          label: {type: 'string'},
          index: {type: 'integer'}
        },
        required: ['label', 'index'],
        additionalProperties: false
      }
    }
  },
  required: ['mode', 'fields'],
  additionalProperties: false
};

const instructions = [
  'You read one operator request and the columns of one snapshot of records.',
  'mode "display" means the request asks for those records laid out as a table: one row per record, carrying the columns the operator names, and no change to the records.',
  'mode "work" means the request needs another source joined or compared, a subset chosen, a value counted, summed, averaged or calculated, an order imposed, a decision taken per record, or a change to the records. It is also "work" when the request is a question about what the records mean rather than a request to lay them out.',
  'fields lists the columns the operator asked for, in the order they asked, each with the exact index of the listed column that answers it. Label each field with the operator\'s own words, shortened to a column name.',
  'When the operator asked for something no listed column holds, keep their words as the label and use index -1. Never invent a column, a value or an index.',
  'Example: for "list each account with its id and when we last called it" against columns 0:account_id 1:last_call_at 2:owner_name, answer display with fields [{"label":"Account id","index":0},{"label":"Last called","index":1}].'
].join(' ');

const repairNote = 'That answer could not be used. Answer again from the supplied list only: mode "display" or "work", '
  + 'and for each field the operator named, the exact index of the listed column that holds it, or -1 when no listed column does.';

export async function connectorDisplay({input, call, emit = () => {}, signal, validate = validateWorkObject} = {}) {
  if (signal?.aborted) throw cancelled();
  const snapshot = snapshotOf(input);
  if (!snapshot) return null;

  const {source, table} = snapshot;
  const {title: sourceName, snapshot: counted} = cleanTitle(source.title, table.header[0]);

  emit({type: 'status', message: 'Reading the current records in “' + sourceName + '”…'});

  const choice = await choose({call, prompt: input.prompt, sourceName, table, signal});
  if (choice.mode !== 'display') return null;

  const picked = pick(choice.fields, table.header);
  if (!picked.fields.length) return null;
  // Asked-for columns the snapshot does not hold are named, never approximated with a
  // column that happens to be nearby, and never filled from the model's own knowledge.
  if (picked.fields.every((field) => field.index < 0)) {
    return missingColumns({source, sourceName, table, wanted: picked.missing});
  }

  const notes = [];
  for (const missing of picked.missing) {
    notes.push('The snapshot has no column for “' + missing + '”, so its cells are blank rather than substituted.');
  }
  for (const dropped of picked.dropped) {
    notes.push('“' + dropped + '” was asked for twice and appears once.');
  }

  const keep = Math.min(table.rows.length, limits.rows);
  const shown = table.rows.slice(0, keep);
  const excerpts = [];
  const rows = [];
  // A big snapshot reports progress while it is laid out; a small one does not repeat
  // itself four times.
  const every = shown.length > 20 ? Math.ceil(shown.length / 4) : shown.length;
  for (let index = 0; index < shown.length; index += 1) {
    const row = shown[index];
    const excerpt = excerptOf(source, table, index, row);
    excerpts.push(excerpt);
    rows.push({
      cells: picked.fields.map((field) => clipCell(row.cells[field.index] ?? '')),
      sources: [excerpt.id]
    });
    if (index > 0 && index % every === 0) {
      emit({type: 'status', message: 'Laid out ' + index + ' of ' + shown.length + ' rows…'});
    }
  }

  const fields = picked.fields.map((field) => field.label);

  // The panel draws exactly these cells, so the reader sees the table before the answer
  // is validated and laid out. It replaces, never appends: one preview per run.
  emit({
    type: 'work-preview',
    title: sourceName,
    fields,
    rows: rows.map((row) => ({cells: row.cells, sources: row.sources}))
  });

  const blank = rows.reduce((total, row) => total + row.cells.filter((cell) => !cell).length, 0);
  const partial = shown.length < table.rows.length;

  notes.unshift('Every record in the snapshot is kept, in the order the snapshot holds it. Nothing was filtered, sorted, summarised or recalculated.');
  notes.push('Cells are copied from the snapshot by column. A blank cell means the snapshot states no value there.');
  if (partial) {
    notes.push('The table holds the first ' + shown.length + ' of ' + table.rows.length
      + ' records; an object carries at most ' + limits.rows + '. The snapshot source holds all of them.');
  }

  const object = validate({
    title: sourceName,
    kind: 'Snapshot table',
    fields,
    columns: picked.fields.map((field) => ({
      field: field.label,
      kind: 'sourced',
      basis: clip(field.index < 0
        ? 'No such column in this snapshot; the cells are blank.'
        : 'Column ' + (field.index + 1) + ' of the snapshot, copied as read.', limits.basis)
    })),
    rows,
    notes: notes.slice(0, limits.notes),
    blocks: [{view: 'table', title: sourceName, fields}]
  });

  const text = summary({sourceName, rows: rows.length, total: table.rows.length, fields, blank, partial, counted});
  emit({type: 'status', message: 'Copied ' + rows.length + ' row' + (rows.length === 1 ? '' : 's') + ' from the snapshot.'});

  return {
    text,
    object,
    citations: [source.id, ...excerpts.map((excerpt) => excerpt.id)],
    inlineSources: excerpts
  };
}

// ---------------------------------------------------------------------------
// Eligibility: exactly one fresh snapshot, and nothing that changes it.
// ---------------------------------------------------------------------------

function snapshotOf(input) {
  if (!input || typeof input !== 'object') return null;
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  if (!prompt.trim() || prompt.length > limits.prompt) return null;
  // A revision carries the previous object's shape; it is not a fresh read.
  if (input.previous != null) return null;
  if (!Array.isArray(input.sources) || input.sources.length !== 1) return null;

  const source = input.sources[0];
  if (!source || typeof source !== 'object') return null;
  if (typeof source.id !== 'string' || !FRESH_CONNECTOR.test(source.id) || source.parentId) return null;
  if (typeof source.title !== 'string' || !source.title.trim()) return null;
  if (typeof source.text !== 'string' || !source.text.trim()) return null;

  // A join, a filter, a decision or a transformed shape is a different job. Asking a
  // model to re-confirm that would let it drift into copying what it was told to change.
  if (RICHER_JOB.test(prompt) || SUBSET_CLAUSE.test(prompt) || EDIT_CLAUSE.test(prompt)) return null;
  if (!DISPLAY_CUE.test(prompt)) return null;

  const table = parseDelimitedTable({id: source.id, title: source.title, text: source.text});
  if (!table || !table.rows.length || table.header.length < 1) return null;

  return {source, table};
}

// ---------------------------------------------------------------------------
// The one bounded decision: display or work, and which observed column answers each
// field the operator named.
// ---------------------------------------------------------------------------

async function choose({call, prompt, sourceName, table, signal}) {
  const content = listing(table);
  const messages = [
    {role: 'system', content: instructions},
    {role: 'user', content: 'Operator request: ' + prompt + '\n\nSnapshot: ' + sourceName + '\n' + content}
  ];
  const first = await complete({call, messages, signal});
  const usable = usableChoice(readChoice(first), table.header);
  if (usable) return usable;
  const retry = [...messages];
  if (first.trim()) retry.push({role: 'assistant', content: first.slice(0, 400)});
  retry.push({role: 'user', content: repairNote});
  const repaired = usableChoice(readChoice(await complete({call, messages: retry, signal})), table.header);
  if (!repaired) throw new Error('The display decision could not be read, so nothing was copied. Try the request again.');
  return repaired;
}

// A display answer that names no column is as unusable as malformed JSON: it would
// produce an empty table from records that are right there.
function usableChoice(choice, header) {
  if (!choice) return null;
  if (choice.mode !== 'display') return choice;
  return pick(choice.fields, header).fields.length ? choice : null;
}

function listing(table) {
  const columns = table.header.map((label, index) => index + ':' + clip(label, 48)).join(' ');
  const sample = table.rows.slice(0, 3)
    .map((row, index) => index + ': ' + row.cells.map((cell) => clip(cell, 48)).join(' | '))
    .join('\n');
  return 'Columns: ' + columns + '\nFirst rows:\n' + sample;
}

async function complete({call, messages, signal}) {
  if (signal?.aborted) throw cancelled();
  const reply = await call.complete({messages, schema, maxTokens: 300}, signal);
  return reply && typeof reply.content === 'string' ? reply.content : '';
}

function readChoice(content) {
  let raw;
  try { raw = JSON.parse(content); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.mode !== 'display' && raw.mode !== 'work') return null;
  return {mode: raw.mode, fields: Array.isArray(raw.fields) ? raw.fields : []};
}

// ---------------------------------------------------------------------------
// Names and columns the model may choose only from what the snapshot holds.
// ---------------------------------------------------------------------------

// A label is the operator's own column name or the snapshot's. Plan JSON that escaped
// into a label is never shown as a header, so it becomes the snapshot's own header
// instead of reaching the table.
function cleanLabel(value) {
  const label = typeof value === 'string' ? value.trim().replace(/[.;,:\s]+$/, '') : '';
  if (!label || label.length > limits.field) return '';
  if (/[{}[\]"\\]|\\u[0-9a-f]{4}/i.test(label)) return '';
  if (/^(?:null|undefined|true|false|-?\d+(?:\.\d+)?)$/i.test(label)) return '';
  return label;
}

function pick(entries, header) {
  const fields = [];
  const missing = [];
  const dropped = [];
  const seenIndex = new Set();
  const seenLabel = new Set();
  for (const entry of entries.slice(0, limits.fields)) {
    if (!entry || typeof entry !== 'object') continue;
    const label = cleanLabel(entry.label);
    const index = Number.isInteger(entry.index) && entry.index >= 0 && entry.index < header.length
      ? entry.index
      : -1;
    const name = label || (index >= 0 ? cleanLabel(header[index]) : '');
    if (!name) continue;
    if (seenLabel.has(name.toLowerCase())) { dropped.push(name); continue; }
    if (index >= 0 && seenIndex.has(index)) { dropped.push(name); continue; }
    seenLabel.add(name.toLowerCase());
    if (index >= 0) seenIndex.add(index);
    else missing.push(name);
    fields.push({label: name, index});
  }
  return {fields, missing, dropped};
}

// A display request whose columns are not in the snapshot is answered with what the
// snapshot does hold. An empty table would read as "no records", which is not the case.
function missingColumns({source, sourceName, table, wanted}) {
  const held = table.header.map((label) => label).filter(Boolean);
  const text = 'The snapshot in “' + sourceName + '” has no column for '
    + wanted.map((name) => '“' + name + '”').join(' or ')
    + '. It holds ' + held.join(', ') + ', so nothing was copied and nothing was substituted.'
    + ' Ask for one of those columns, or map that column on the source and read it again.';
  return {text: clip(text, 600), object: null, citations: [source.id], inlineSources: []};
}

function clipCell(value) {
  const cell = typeof value === 'string' ? value : String(value ?? '');
  return cell.length > limits.cell ? cell.slice(0, limits.cell) : cell;
}

// ---------------------------------------------------------------------------
// Per-row provenance: the row's own line from the snapshot, never a rewrite of it.
// ---------------------------------------------------------------------------

function excerptOf(source, table, index, row) {
  const lines = source.text.split('\n');
  const start = Math.max(0, (Number.isInteger(row.line) ? row.line : index + 2) - 1);
  const next = table.rows[index + 1];
  const stop = next && Number.isInteger(next.line) && next.line > start + 1 ? next.line - 1 : undefined;
  let body = lines.slice(start, stop).join('\n').trim();
  if (!containsRow(body, row.cells)) body = rebuiltRow(table, row.cells);
  const label = row.cells.find((cell) => cell) || 'row ' + (index + 1);
  return {
    id: digest('excerpt', source.id + '\n' + (row.line ?? index) + '\n' + body),
    title: clip(label + ' · ' + stripCount(source.title), limits.sourceTitle),
    text: body,
    parentId: source.id
  };
}

function containsRow(body, cells) {
  const haystack = body.toLowerCase();
  return cells.some((cell) => cell && haystack.includes(cell.toLowerCase()));
}

function rebuiltRow(table, cells) {
  const quote = (value) => (value === '' && table.delimiter === ',') ? '""' : value;
  return table.header.map(quote).join(table.delimiter) + '\n'
    + cells.slice(0, table.header.length).map(quote).join(table.delimiter);
}

// ---------------------------------------------------------------------------
// Titles and summaries are built here from the snapshot, not asked of a model.
// ---------------------------------------------------------------------------

// The library marks a shortened snapshot in the title ("… · 12 of 340 rows"). The count
// belongs to the snapshot, not to this table, so it is read out of the title and stated
// once, in its own words.
function cleanTitle(title, hint) {
  let value = typeof title === 'string' ? title.trim() : '';
  const counted = value.match(/^(.*?)\s*·\s*(\d+)\s*(?:of\s*(\d+)\s*)?rows?$/i);
  if (counted) value = counted[1].trim();
  const snapshot = counted
    ? {shown: Number(counted[2]), total: Number(counted[3] ?? counted[2])}
    : null;
  value = value.replace(/^[{\[]+\s*/, '').replace(/\s*[}\]]+$/, '').replace(/^"(.*)"$/, '$1').trim();
  if (!value || /[{}[\]"]/.test(value)) {
    const name = typeof hint === 'string' ? hint.trim() : '';
    value = name ? name + ' records' : 'Snapshot records';
  }
  return {title: clip(value, limits.title), snapshot};
}

function stripCount(title) {
  return String(title ?? '').replace(/\s*·\s*\d+\s*(?:of\s*\d+\s*)?rows?$/i, '').trim();
}

function summary({sourceName, rows, total, fields, blank, partial, counted}) {
  const parts = ['Copied ' + rows + (rows === 1 ? ' row' : ' rows') + ' from “' + sourceName + '”: '
    + fields.join(', ') + '.'];
  if (partial) parts.push('The snapshot holds ' + total + ', and the table carries the first ' + rows + '.');
  if (counted && counted.shown < counted.total) {
    parts.push('The attached snapshot itself holds ' + counted.shown + ' of ' + counted.total
      + ' records, so the rest were not in this read.');
  }
  if (blank) {
    parts.push(blank + ' cell' + (blank === 1 ? ' is' : 's are') + ' blank where the snapshot states no value; a blank is not a value.');
  }
  return clip(parts.join(' '), 600);
}

// ---------------------------------------------------------------------------
// Small shared helpers.
// ---------------------------------------------------------------------------

function digest(prefix, text) {
  return prefix + '-' + createHash('sha256').update(text).digest('hex').slice(0, 16);
}

function clip(text, max) {
  const value = typeof text === 'string' ? text : '';
  if (value.length <= max) return value;
  const window = value.slice(0, max);
  const at = Math.max(window.lastIndexOf(' '), window.lastIndexOf('\n'));
  return (at > max * 0.6 ? window.slice(0, at) : window).trim();
}

function cancelled() {
  const error = new Error('The request was cancelled.');
  error.name = 'AbortError';
  return error;
}
