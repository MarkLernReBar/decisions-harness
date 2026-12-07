// Grounds model-written numeric cells in values the material literally states.
//
// Runs between the model call and validate/finalizeScenario. The model chooses, per
// cell, one of that cell's own candidate ids — a constrained choice over an occurrence
// in the material's own text — and this module writes the chosen literal into the cell.
// It never generates, sums, converts or reformats a figure. A cell that is not a
// placeholder is left exactly as written, so operator edits survive. A provider failure
// or a malformed decision rejects, so the caller sees the upstream error.
//
// Returns a NEW result. Neither `result` nor `material` is mutated.

import {parseCellValue} from './calculations.mjs';

const CURRENCY_SYMBOL = new Map([['USD', '$'], ['EUR', '€'], ['GBP', '£'], ['JPY', '¥']]);
const NUMERIC_NAME = /\b(?:amount|cost|price|total|subtotal|planned|plan|actual|budget|budgeted|invoice|invoiced|variance|gap|delta|difference|sum|quantity|qty|count|units?|rate|fee|spend|spent|revenue|usd|eur|gbp|jpy|value|balance|paid|due|estimated?|estimates|forecast|forecasted)\b/i;
const REF_WORD = /(?:source|src|ref|reference|citation|evidence|cite|material|message|row|cell)/i;
const TOTAL_HEAD = /^(?:totals?|sum|subtotal|grand|overall|aggregate)$/i;
const TOTAL_LABEL = /^\s*totals?\b/i;
const CURRENCY_TOKEN = /^(?:usd|eur|gbp|jpy|dollars?|cents?|currency)$/;
const MAX_CANDIDATES = 8;
const SLOTS_PER_CALL = 40;

const unique = (items) => [...new Set(items)];
const names = (value) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim()) : []);
const escapeText = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SYSTEM = [
  'You bind one numeric cell to one occurrence in the material.',
  'For every slot choose one candidate id, or "none".',
  'Each candidate quotes the words around that occurrence. Choose the candidate whose nearby words describe this field\'s role — for example the amount described as planned, or the one described as actual.',
  'Never output a number, sum, average, estimate or conversion.',
  'A candidate marked "this row" comes from a sentence that names this row. A candidate marked "other" comes from material that never names it; prefer "none" for those unless the wording is unmistakable.',
  'Choose "none" only when no candidate\'s own words state a value for this field on this row, or when the wording genuinely fits two candidates equally.',
  'Decide every slot independently. Equal amounts are allowed and are not evidence that a value is unavailable.'
].join(' ');

// Model cells arrive as text, as raw numbers, or as typed currency objects.
function toCellText(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (!value || typeof value !== 'object') return '';
  const amount = value.amount ?? value.value ?? value.number;
  if (typeof amount !== 'number' && typeof amount !== 'string') return '';
  const text = String(amount).trim();
  if (!text || parseCellValue(text)?.unit) return text;
  const unit = value.currency ?? value.unit ?? value.code;
  if (typeof unit !== 'string' || !unit.trim()) return text;
  const key = unit.trim();
  if (key === '%') return text + '%';
  const symbol = /^[$€£¥]$/.test(key) ? key : CURRENCY_SYMBOL.get(key.toUpperCase()) ?? '';
  return symbol + text;
}

// A cell that cites its source instead of holding a value: ../../source:1, [message-1],
// <source:1>, {{total}}. Anything else, including "n/a", is left to the caller.
function isPlaceholder(value) {
  const text = String(value ?? '').trim();
  if (!text) return false;
  if (/^(?:\.{0,2}[\/\\])*(?:source|src|ref|reference|citation|evidence|cite|material|message)\s*[:#-]?\s*\d+$/i.test(text)) return true;
  if (/^(?:\.{1,2}[\/\\])+/.test(text)) return true;
  if (/^\{\{[^{}]{0,60}\}\}$/.test(text)) return true;
  const wrapped = /^[[(<{]{1,2}\s*([^[\]()<>{}]{0,60}?)\s*[\])>}]{1,2}$/.exec(text);
  if (wrapped) return REF_WORD.test(wrapped[1]) || /^\d+$/.test(wrapped[1]);
  return false;
}

function isTotalRow(cells) {
  const at = cells.findIndex((cell) => TOTAL_LABEL.test(cell));
  return at >= 0 && cells.every((cell, index) => index === at || !String(cell ?? '').trim() || Boolean(parseCellValue(cell)));
}

function materialEntries(material) {
  const list = Array.isArray(material) ? material : material == null ? [] : [material];
  return list
    .map((entry, index) => (typeof entry === 'string'
      ? {id: 'material-' + index, text: entry}
      : {id: String(entry?.id ?? 'material-' + index), text: String(entry?.text ?? '')}))
    .filter((entry) => entry.text.trim());
}

function sentences(text) {
  return text.split(/(?<=[.!?;])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
}

// Citation ids, record ids and dates are not amounts. Masking them keeps "E-61" and
// "2025-04-30" out of the candidate pool. Replacements keep the original length so a
// match still points at the same place in the unmasked sentence.
function mask(text) {
  const pad = (match) => ' '.repeat(match.length);
  return String(text)
    .replace(/\[[^\]\n]{0,40}\]/g, pad)
    .replace(/\b[A-Za-z][A-Za-z0-9_-]{0,20}-\d{1,12}\b/g, pad)
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, pad)
    .replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, pad);
}

function amountsIn(text) {
  const found = [];
  for (const match of mask(text).matchAll(/([$€£¥])?\s?(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(\s*%)?/g)) {
    const raw = match[0];
    const lead = raw.length - raw.trimStart().length;
    const literal = raw.trim();
    const parsed = parseCellValue(literal);
    if (!parsed) continue;
    found.push({literal, value: parsed.value, unit: parsed.unit, index: match.index + lead, length: literal.length});
  }
  return found;
}

// The words immediately around one occurrence. Two amounts in one sentence must not
// share their evidence, or the model cannot tell which one the field means.
function contextAround(sentence, index, length) {
  const start = Math.max(0, index - 36);
  const end = Math.min(sentence.length, index + length + 30);
  return (start > 0 ? '…' : '') + sentence.slice(start, end).replace(/\s+/g, ' ').trim() + (end < sentence.length ? '…' : '');
}

function mentions(text, label) {
  return new RegExp('(^|[^\\p{L}\\p{N}])' + escapeText(label) + '($|[^\\p{L}\\p{N}])', 'iu').test(text);
}

// A row's own words are the cells that are neither a value nor a citation.
function rowLabels(cells) {
  const labels = cells
    .map((cell) => String(cell ?? '').trim())
    .filter((cell) => cell.length >= 2 && !isPlaceholder(cell) && !parseCellValue(cell));
  return unique(labels.sort((left, right) => right.length - left.length));
}

// Each match is its own occurrence, so "planned at $500 and came in at $500" offers two
// candidates with the same literal. Occurrence identity is only used to keep the row's
// own sentences out of the "other" tier; it never decides whether a value is available.
function candidatesFor(labels, entries, scope) {
  const found = [];
  for (const entry of entries) {
    sentences(entry.text).forEach((sentence, sentenceIndex) => {
      if (scope === 'row' && !labels.some((label) => mentions(sentence, label))) return;
      amountsIn(sentence).forEach((amount, matchIndex) => {
        found.push({
          ...amount,
          scope,
          key: entry.id + '\u0000' + sentenceIndex + '\u0000' + matchIndex,
          evidence: contextAround(sentence, amount.index, amount.length)
        });
      });
    });
  }
  return found;
}

function normaliseName(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function substance(name) {
  return normaliseName(name).split(' ').filter((token) => token && !CURRENCY_TOKEN.test(token)).join(' ');
}

function totalSubject(name) {
  const parts = normaliseName(name).split(' ').filter(Boolean);
  return parts.length && TOTAL_HEAD.test(parts[0]) ? parts.slice(1).join(' ') : null;
}

// "total_planned_usd" totals "planned_cost_usd": the subject's words must all appear in
// the real field, which may add qualifiers (cost, amount). Two equally good real columns
// leave the total column alone rather than guessing which one it repeats.
function realColumn(fields, name, subject) {
  const wanted = substance(subject).split(' ').filter(Boolean);
  if (!wanted.length) return null;
  const matches = fields.filter((other) => {
    if (other === name || totalSubject(other)) return false;
    const tokens = substance(other).split(' ').filter(Boolean);
    return wanted.every((token) => tokens.includes(token));
  });
  if (matches.length === 1) return matches[0];
  return matches.find((other) => normaliseName(other) === normaliseName(subject)) ?? null;
}

// A placeholder-only "total_planned_usd" column repeats planned_usd: drop it and total
// the real column in a row instead. A total column holding a figure is left alone.
function dropTotalColumns(fields, rows, differences, totalFields) {
  const aliases = new Map();
  for (const name of [...fields]) {
    const subject = totalSubject(name);
    if (!subject) continue;
    const real = realColumn(fields, name, subject);
    if (!real) continue;
    const at = fields.indexOf(name);
    const holdsValue = rows.some((row) => !isTotalRow(row.cells) && String(row.cells[at] ?? '').trim() && !isPlaceholder(row.cells[at]));
    if (holdsValue) continue;
    aliases.set(name, real);
  }
  if (!aliases.size) return {fields, rows, differences, totalFields, aliases};

  for (const name of [...aliases.keys()].sort((left, right) => fields.indexOf(right) - fields.indexOf(left))) {
    const at = fields.indexOf(name);
    fields.splice(at, 1);
    for (const row of rows) row.cells.splice(at, 1);
  }
  for (const comparison of differences) {
    for (const key of ['field', 'left', 'right']) {
      if (aliases.has(comparison[key])) comparison[key] = aliases.get(comparison[key]);
    }
  }
  const mapped = unique(totalFields.map((name) => aliases.get(name) ?? name));
  for (const real of unique([...aliases.values()])) if (!mapped.includes(real)) mapped.push(real);
  return {fields, rows, differences, totalFields: mapped, aliases};
}

function numericFields(fields, rows, declared) {
  return new Set(fields.filter((field, at) =>
    declared.has(field) ||
    NUMERIC_NAME.test(String(field).replace(/[_\-.]+/g, ' ')) ||
    rows.some((row) => parseCellValue(row.cells[at]))));
}

function buildSlots(fields, rows, declared, derived, entries) {
  const numeric = numericFields(fields, rows, declared);
  const slots = [];
  const placeholders = [];
  rows.forEach((row, rowIndex) => {
    if (!Array.isArray(row.cells)) row.cells = [];
    const labels = rowLabels(row.cells);
    const own = candidatesFor(labels, entries, 'row');
    const ownKeys = new Set(own.map((candidate) => candidate.key));
    const all = candidatesFor([], entries, 'other').filter((candidate) => !ownKeys.has(candidate.key));
    fields.forEach((field, at) => {
      if (!numeric.has(field) || !isPlaceholder(row.cells[at])) return;
      placeholders.push([rowIndex, at]);
      // A comparison result is computed by finalizeScenario, never bound from material.
      if (derived.has(field)) return;
      const pool = (own.length ? own : all).slice(0, MAX_CANDIDATES);
      if (!pool.length) return;
      const id = 'r' + rowIndex + 'f' + at;
      slots.push({
        id,
        col: at,
        row: rowIndex,
        field,
        label: labels[0] ?? '',
        pool: pool.map((candidate, index) => ({...candidate, id: id + 'c' + index}))
      });
    });
  });
  return {slots, placeholders};
}

function slotLines(slot) {
  return [
    'Slot ' + slot.id + ': row "' + slot.label + '", field "' + slot.field + '"',
    ...slot.pool.map((candidate) => '    ' + candidate.id + ' = ' + candidate.literal +
      ' [' + (candidate.scope === 'row' ? 'this row' : 'other') + '] "' + candidate.evidence.replace(/"/g, "'") + '"')
  ];
}

// The answer names a candidate id, a literal, or a prefixed form such as "r0f1c0: $900".
// "none" and anything unrecognised bind nothing.
function readPick(answer, slot) {
  const value = answer?.[slot.id];
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || /^(?:none|null)$/i.test(text)) return null;
  return slot.pool.find((candidate) => text === candidate.literal)
    ?? slot.pool.find((candidate) => text.includes(candidate.id))
    ?? null;
}

// The words that tell one numeric field from the others in this table: its own words
// minus the words every field shares. "planned cost" against "actual cost" leaves
// "planned" and "actual". Nothing here knows what the job is about.
function distinguishingWords(field, fields) {
  const own = substance(field).split(' ').filter(Boolean);
  const shared = new Set(fields
    .filter((other) => other !== field)
    .flatMap((other) => substance(other).split(' ').filter(Boolean)));
  return own.filter((word) => !shared.has(word));
}

// How far the closest instance of `word` sits from this amount in its own sentence, in
// characters. Infinity when the word is not beside it; the window keeps a word from a
// different clause out of the answer.
const ROLE_WINDOW = 24;
function roleDistance(evidence, literal, word) {
  const at = String(evidence).indexOf(literal);
  if (at < 0) return Infinity;
  const pattern = new RegExp('(^|[^\\p{L}\\p{N}])' + escapeText(word) + '(?=$|[^\\p{L}\\p{N}])', 'giu');
  let nearest = Infinity;
  for (const match of String(evidence).matchAll(pattern)) {
    const start = match.index + match[0].length - word.length;
    const end = start + word.length;
    const after = at - end;
    const before = start - (at + literal.length);
    nearest = Math.min(nearest, Math.max(0, after >= 0 ? after : before));
  }
  return nearest;
}

// A pair the material states outright needs no model judgement: when the amount nearest
// to the field's distinguishing word is the only one beside it, that occurrence is the
// value. Anything less certain — no word nearby, two equally near amounts, a word that
// only appears next to another row — is left to the constrained choice below.
function anchoredPick(slot, fields) {
  const words = distinguishingWords(slot.field, fields);
  if (!words.length) return null;
  const scored = slot.pool
    .filter((candidate) => candidate.scope === 'row')
    .map((candidate) => ({
      candidate,
      distance: Math.min(...words.map((word) => roleDistance(candidate.evidence, candidate.literal, word)))
    }))
    .filter((entry) => entry.distance <= ROLE_WINDOW)
    .sort((left, right) => left.distance - right.distance);
  if (!scored.length) return null;
  if (scored.length > 1 && scored[1].distance === scored[0].distance) return null;
  return scored[0].candidate;
}

async function chooseBindings(slots, entries, call, signal) {
  const chosen = new Map();
  if (!slots.length || typeof call?.complete !== 'function') return chosen;
  const context = entries.map((entry) => '[' + entry.id + '] ' + entry.text).join('\n\n').slice(0, 8000);
  for (let start = 0; start < slots.length; start += SLOTS_PER_CALL) {
    const batch = slots.slice(start, start + SLOTS_PER_CALL);
    const schema = {
      type: 'object',
      properties: Object.fromEntries(batch.map((slot) => [slot.id, {
        type: 'string',
        enum: [...slot.pool.map((candidate) => candidate.id), 'none']
      }])),
      required: batch.map((slot) => slot.id),
      additionalProperties: false
    };
    const messages = [
      {role: 'system', content: SYSTEM},
      {role: 'user', content: 'Material:\n' + context + '\n\nSlots:\n' + batch.flatMap(slotLines).join('\n')}
    ];
    const response = await call.complete({messages, schema, maxTokens: 900}, signal);
    const answer = JSON.parse(String(response?.content ?? response).trim());
    for (const slot of batch) {
      const pick = readPick(answer, slot);
      if (pick) chosen.set(slot.id, pick);
    }
  }
  return chosen;
}

// Writes only the chosen literal. Two slots in one row may receive the same amount: a
// plan and an actual are allowed to be equal, including zero.
function applyBindings(rows, slots, chosen) {
  for (const slot of slots) {
    const candidate = chosen.get(slot.id);
    if (!candidate) continue;
    rows[slot.row].cells[slot.col] = candidate.literal;
  }
}

function remapBlocks(blocks, aliases, fields) {
  if (!Array.isArray(blocks)) return blocks;
  return blocks.map((block) => ({
    ...block,
    fields: unique(names(block?.fields).map((name) => aliases.get(name) ?? name)).filter((name) => fields.includes(name))
  }));
}

/**
 * @param {object} input
 * @param {object} input.result model result: {fields, rows:[{cells,sources}], differences?, totalFields?, total_fields?, ...}
 * @param {Array|string} input.material supplied sources: [{id,title,text}] or text
 * @param {{complete:Function}} input.call model call, same contract composeSmall uses
 * @param {AbortSignal} [input.signal]
 * @returns {Promise<object>} a NEW result with numeric cells grounded; `result` is untouched
 */
export async function groundNumericInputs({result, material, call, signal} = {}) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.fields) || !Array.isArray(result.rows)) {
    return result;
  }
  const fields = result.fields.map(String);
  const rows = result.rows.map((row) => ({
    ...row,
    cells: (Array.isArray(row?.cells) ? row.cells : []).map(toCellText)
  }));
  const differences = (Array.isArray(result.differences) ? result.differences : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({...entry}));
  const totalFields = names(result.totalFields ?? result.total_fields);

  const dropped = dropTotalColumns(fields, rows, differences, totalFields);
  const declared = new Set([
    ...dropped.totalFields,
    ...differences.flatMap((entry) => [entry.field, entry.left, entry.right]).filter((name) => typeof name === 'string')
  ]);
  const derived = new Set(differences.map((entry) => entry.field).filter((name) => typeof name === 'string'));
  const entries = materialEntries(material);

  const {slots, placeholders} = buildSlots(fields, rows, declared, derived, entries);
  for (const [rowIndex, at] of placeholders) rows[rowIndex].cells[at] = '';
  // Amounts the material states outright are read here, not regenerated by the model.
  // Only the genuinely ambiguous pairs reach it.
  const chosen = new Map();
  const open = [];
  for (const slot of slots) {
    const anchored = anchoredPick(slot, fields);
    if (anchored) chosen.set(slot.id, anchored);
    else open.push(slot);
  }
  for (const [id, candidate] of await chooseBindings(open, entries, call, signal)) chosen.set(id, candidate);
  applyBindings(rows, slots, chosen);

  const next = {...result, fields, rows, totalFields: dropped.totalFields};
  if ('differences' in result || differences.length) next.differences = differences;
  if (dropped.aliases.size && Array.isArray(result.blocks)) next.blocks = remapBlocks(result.blocks, dropped.aliases, fields);
  delete next.total_fields;
  return next;
}
