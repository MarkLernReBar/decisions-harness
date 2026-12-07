// A signed monthly profile, a delayed profile, and the whole months between them.
//
// The assumption is optional metadata on a work object:
//   periodShift = {mode, periodField, planField, scenarioField, offset,
//                  observedOffset, baseline}
//   mode    'linked' — the delayed column is the plan moved later by offset months
//           'custom' — the delayed column was entered by hand; no control
//   offset  whole months the delayed column starts after the plan, >= 0
//   observedOffset  the offset the supplied delayed column was proved to equal, or null
//   baseline        the delayed cells as supplied, one per month, so the control can
//                   return to them after a counterfactual
//
// A control is offered only for a counterfactual the observed figures prove: the
// supplied delayed column must be reproduced exactly by shifting the plan by one whole
// number of months. Without that proof the figures stay as supplied and no control is
// mounted, so a wrong inference cannot overwrite an operator's table. Moving the
// control is a new revision, and 'as supplied' writes the original cells back.
//
// Browser contract (load as /period-shift.mjs; imports only ./calculations.mjs):
//
//   getPeriodShiftOptions(object) -> number[]
//     Offsets the months-later control may offer, ascending. [] disables it.
//   periodShiftOptionLabel(object, offset) -> string
//     The option text: 'As supplied …' for the proved baseline, 'Calculated …' otherwise.
//   readPeriodShift(object) -> {hasShift, linked, mode, offset, observedOffset, restorable,
//                               periodField, planField, scenarioField, reason}
//     Never throws. The control reads its value and its off-reason here.
//   applyPeriodShift(object, offset) -> object
//     New object: the delayed column is the plan shifted by `offset` with zeros before
//     the start, the formula graph is recalculated, offset is recorded. Returning to
//     `observedOffset` writes the supplied cells back verbatim. Throws PeriodShiftError
//     (INVALID_OBJECT, NOT_LINKED, INVALID_META, INVALID_OFFSET, OUT_OF_RANGE,
//     USABLE_PLAN, UNORDERED_PERIODS, WRITER_CONFLICT, OBSERVED_BASELINE_UNPROVEN).
//   validatePeriodShift(value, {fields, rows, formulas}) -> metadata
//     Input boundary. Throws instead of repairing.
//
// Composer-side, still pure:
//   isPeriodShiftRequest(material, prompt) -> boolean          routing
//   composePeriodShift({material, prompt}) -> {object, reply, citations} | null
//   revisePeriodShift(previous, {prompt, sources}) -> {object, reply, citations} | null
//   carryPeriodShift(previous, object, prompt) -> object | null
//
// The composed object carries the supplied scope and ownership sentences verbatim in
// object.notes, and every recalculation clones the object, so they survive a revision
// and an export. The page's saved-object normaliser must keep `periodShift` next to
// `columns`, or the control is gone after a reload.
//
// Custom mode is set on the object by the page (`periodShift.mode = 'custom'`); the
// page's existing recalculate() keeps the gap and total from the hand-entered columns.
// Setting mode back to 'linked' and calling applyPeriodShift re-links it.

import {parseCellValue, recalculate} from './calculations.mjs';
import {finalizeScenario} from './scenario.mjs';

export class PeriodShiftError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'PeriodShiftError';
    this.code = code;
    this.details = details;
  }
}

const MODES = new Set(['linked', 'custom']);
const TOTAL_LABEL = /^\s*totals?\b/i;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const textOf = (value) => (typeof value === 'string' ? value : '');
const fail = (code, message, details) => { throw new PeriodShiftError(code, message, details); };

function clone(value) {
  return typeof globalThis.structuredClone === 'function'
    ? globalThis.structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

function cellText(object, row, field) {
  const at = Array.isArray(object?.fields) ? object.fields.indexOf(field) : -1;
  const cells = object?.rows?.[row]?.cells;
  return at < 0 || !Array.isArray(cells) ? '' : textOf(cells[at]);
}

// ---------------------------------------------------------------------------
// Rows: a total row is the row the formula graph sums into.
// ---------------------------------------------------------------------------

function totalRows(object) {
  const rows = new Set();
  for (const formula of Array.isArray(object?.formulas) ? object.formulas : []) {
    if (!isObject(formula) || formula.op !== 'sum') continue;
    if (!Array.isArray(formula.refs) || formula.refs.length < 2) continue;
    if (!Number.isInteger(formula.row)) continue;
    // A total row sums the rows above it. A running column also sums its own row, so its
    // formula does not mark that row as a total.
    if (!formula.refs.every((ref) => Number.isInteger(ref?.row) && ref.row < formula.row)) continue;
    rows.add(formula.row);
  }
  return rows;
}

function looksTotal(row) {
  const cells = Array.isArray(row?.cells) ? row.cells : [];
  const at = cells.findIndex((cell) => TOTAL_LABEL.test(textOf(cell)));
  return at >= 0 && cells.every((cell, index) => index === at || !textOf(cell).trim() || Boolean(parseCellValue(textOf(cell))));
}

function dataRows(object) {
  const rows = Array.isArray(object?.rows) ? object.rows : [];
  const totals = totalRows(object);
  const data = [];
  rows.forEach((row, index) => {
    if (totals.has(index)) return;
    if (index === rows.length - 1 && looksTotal(row)) return;
    data.push(index);
  });
  return data;
}

// The caller's field name as this object spells it, or '' when it is absent.
const fieldNamed = (fields, name) =>
  (Array.isArray(fields) ? fields : []).find((field) => typeof field === 'string'
    && field.trim().toLowerCase() === String(name).trim().toLowerCase()) || '';

// ---------------------------------------------------------------------------
// Months.
// ---------------------------------------------------------------------------

const MONTH_NAMES = [
  ['january', 'jan'], ['february', 'feb'], ['march', 'mar'], ['april', 'apr'],
  ['may'], ['june', 'jun'], ['july', 'jul'], ['august', 'aug'],
  ['september', 'sep', 'sept'], ['october', 'oct'], ['november', 'nov'], ['december', 'dec']
];
const MONTH_OF = new Map();
MONTH_NAMES.forEach((names, at) => names.forEach((name) => MONTH_OF.set(name, at + 1)));
const MONTH_TOKEN = new RegExp(
  '(?<![A-Za-z])(' + [...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|') + ')(?![A-Za-z])\\.?',
  'gi'
);
const MONTH_CELL = /^([A-Za-z]{3,9})\.?$/;

function monthOf(value) {
  return MONTH_OF.get(String(value).toLowerCase()) ?? null;
}

function monthCell(raw) {
  const match = MONTH_CELL.exec(textOf(raw).trim());
  return match ? monthOf(match[1]) : null;
}

const follows = (previous, month) => month === (previous % 12) + 1;

// ---------------------------------------------------------------------------
// Units. One delayed column can only be derived from a plan column in one unit.
// ---------------------------------------------------------------------------

function planUnit(object, field, rows) {
  const units = new Set();
  let bare = false;
  for (const row of rows) {
    const value = parseCellValue(cellText(object, row, field));
    if (!value) {
      fail('USABLE_PLAN', 'Row ' + (row + 1) + ' has no readable number in "' + field + '".', {row: row + 1});
    }
    if (value.unit) units.add(value.unit);
    else if (value.value !== 0) bare = true;
  }
  if (units.size > 1 || (units.size === 1 && bare)) {
    fail('USABLE_PLAN', '"' + field + '" mixes currencies or units.', {field});
  }
  return units.size === 1 ? [...units][0] : '';
}

const zeroCell = (unit) => (unit === '%' ? '0%' : unit ? unit + '0' : '0');

// Keep the literal; only fill in the unit the rest of the column already states.
function withUnit(literal, unit) {
  const raw = textOf(literal).trim();
  const value = parseCellValue(raw);
  if (!value || !unit || value.unit) return raw;
  return unit === '%' ? raw + '%' : unit + raw;
}

// ---------------------------------------------------------------------------
// Metadata validation and the reader.
// ---------------------------------------------------------------------------

export function validatePeriodShift(value, {fields, rows, formulas} = {}) {
  if (!isObject(value)) fail('INVALID_META', 'The period assumption must be an object.');
  if (!Array.isArray(fields) || !Array.isArray(rows)) {
    fail('INVALID_OBJECT', 'A period assumption needs the object’s fields and rows.');
  }
  const resolve = (name, key) => {
    const found = fieldNamed(fields, name);
    if (!found) fail('INVALID_META', 'The period assumption names "' + String(name) + '" for ' + key + ', which is not a field.', {key});
    return found;
  };
  const periodField = resolve(value.periodField, 'periodField');
  const planField = resolve(value.planField, 'planField');
  const scenarioField = resolve(value.scenarioField, 'scenarioField');
  if (new Set([periodField, planField, scenarioField].map((name) => name.toLowerCase())).size !== 3) {
    fail('INVALID_META', 'The period, plan and delayed fields must be three different fields.');
  }
  const mode = value.mode === undefined ? 'linked' : value.mode;
  if (!MODES.has(mode)) fail('INVALID_META', 'The period assumption mode must be "linked" or "custom".', {mode});
  if (!Number.isInteger(value.offset) || value.offset < 0) {
    fail('INVALID_OFFSET', 'The delay must be a whole number of months, zero or more.', {offset: value.offset});
  }

  const object = {fields, rows, formulas};
  const data = dataRows(object);
  if (data.length < 2) fail('INVALID_OBJECT', 'A period assumption needs at least two months.', {months: data.length});
  if (value.offset > data.length) {
    fail('OUT_OF_RANGE', 'A ' + value.offset + '-month delay is outside the ' + data.length + '-month horizon.', {
      min: 0, max: data.length, offset: value.offset
    });
  }

  const months = data.map((row) => monthCell(cellText(object, row, periodField)));
  if (months.some(Boolean) && !months.every(Boolean)) {
    fail('UNORDERED_PERIODS', 'The period column mixes month names with labels that cannot be ordered.');
  }
  for (let at = 1; at < months.length && months[at]; at += 1) {
    if (!follows(months[at - 1], months[at])) {
      fail('UNORDERED_PERIODS', 'The period column is no longer in month order.', {row: data[at] + 1});
    }
  }

  if (mode === 'linked') {
    for (const formula of Array.isArray(formulas) ? formulas : []) {
      if (!isObject(formula) || !data.includes(formula.row)) continue;
      if (textOf(formula.field).toLowerCase() === scenarioField.toLowerCase()) {
        fail('WRITER_CONFLICT', '"' + scenarioField + '" is written by both a formula and the period assumption.', {field: scenarioField});
      }
    }
  }
  // The proved baseline and its cells are optional, and are checked against the object
  // they describe rather than repaired: a baseline that does not line up with these
  // months cannot restore them.
  const observedOffset = value.observedOffset === undefined || value.observedOffset === null ? null : value.observedOffset;
  if (observedOffset !== null && (!Number.isInteger(observedOffset) || observedOffset < 0 || observedOffset > data.length)) {
    fail('INVALID_META', 'The proved baseline offset must be a whole number of months inside the horizon.', {observedOffset});
  }
  let baseline = null;
  if (value.baseline !== undefined && value.baseline !== null) {
    if (!Array.isArray(value.baseline) || value.baseline.length !== data.length
      || value.baseline.some((cell) => typeof cell !== 'string')) {
      fail('INVALID_META', 'The supplied delayed cells must be one string per month.', {months: data.length});
    }
    baseline = [...value.baseline];
  }
  if (observedOffset !== null && !baseline) {
    fail('INVALID_META', 'A proved baseline offset needs the supplied delayed cells to restore.', {observedOffset});
  }
  return {mode, periodField, planField, scenarioField, offset: value.offset, observedOffset, baseline};
}

const valuesOf = (object, field, rows) => rows.map((row) => parseCellValue(cellText(object, row, field)));

// The offset that reproduces the supplied delayed column from the plan, or null when
// no single whole-month shift does. This is the proof a control needs: a counterfactual
// is only offered for a baseline the figures themselves round-trip.
function provedOffset(plan, delayed) {
  const unit = plan.find(Boolean)?.unit ?? '';
  const fits = [];
  for (let offset = 0; offset <= plan.length; offset += 1) {
    // The same shape applyPeriodShift writes: the plan moved later, zero before it starts.
    const same = delayed.every((value, at) => {
      const expected = at - offset >= 0 ? plan[at - offset] : {value: 0, unit};
      return Boolean(value) && value.unit === expected.unit
        && Math.abs(value.value - expected.value) < 1e-9;
    });
    if (same) fits.push(offset);
  }
  return fits.length === 1 ? fits[0] : null;
}

// The proved baseline for this object: the offset recorded with the supplied cells, or,
// for an object saved before that was recorded, the single offset its own cells fit.
function observedBaseline(object, meta) {
  if (meta.observedOffset !== null && Array.isArray(meta.baseline)) {
    return {offset: meta.observedOffset, baseline: meta.baseline};
  }
  const rows = dataRows(object);
  const plan = valuesOf(object, meta.planField, rows);
  const delayed = valuesOf(object, meta.scenarioField, rows);
  if (plan.some((value) => !value) || delayed.some((value) => !value)) return null;
  const offset = provedOffset(plan, delayed);
  if (offset === null) return null;
  return {offset, baseline: rows.map((row) => cellText(object, row, meta.scenarioField))};
}

export function readPeriodShift(object) {
  const empty = {
    hasShift: false, linked: false, mode: null, offset: null, observedOffset: null, restorable: false,
    periodField: '', planField: '', scenarioField: '', reason: ''
  };
  if (!isObject(object) || object.periodShift == null) {
    return {...empty, reason: 'This object has no period assumption.'};
  }
  let meta;
  try {
    meta = validatePeriodShift(object.periodShift, object);
  } catch (error) {
    return {...empty, hasShift: true, reason: error.message};
  }
  const observed = meta.mode === 'linked' ? observedBaseline(object, meta) : null;
  let linked = meta.mode === 'linked';
  let reason = linked
    ? ''
    : 'The delayed column was entered by hand; attach the assumption to recalculate it.';
  if (linked) {
    try {
      planUnit(object, meta.planField, dataRows(object));
    } catch (error) {
      linked = false;
      reason = error.message;
    }
  }
  // No proved baseline means no control: shifting the plan would overwrite figures
  // nothing can put back.
  if (linked && !observed) {
    linked = false;
    reason = 'The delayed column cannot be reproduced by shifting the plan a whole number of months, so no months-later control is offered and these figures stay as supplied.';
  }
  return {
    hasShift: true, linked, mode: meta.mode, offset: meta.offset,
    observedOffset: observed ? observed.offset : null,
    restorable: Boolean(observed && Array.isArray(observed.baseline)),
    periodField: meta.periodField, planField: meta.planField,
    scenarioField: meta.scenarioField, reason
  };
}

export function getPeriodShiftOptions(object) {
  const info = readPeriodShift(object);
  if (!info.linked) return [];
  const months = dataRows(object).length;
  return Array.from({length: months + 1}, (_, offset) => offset);
}

// The control's option text. 'As supplied' marks the proved baseline, so an operator can
// tell the figures they gave from a counterfactual calculated for them.
export function periodShiftOptionLabel(object, offset) {
  const info = readPeriodShift(object);
  const months = Number(offset);
  const after = months === 0
    ? 'no delay'
    : months + ' month' + (months === 1 ? '' : 's') + ' after the plan';
  if (info.observedOffset === months) return 'As supplied — ' + after;
  return 'Calculated — ' + after;
}

export function applyPeriodShift(object, offset) {
  if (!isObject(object) || !Array.isArray(object.fields) || !Array.isArray(object.rows)) {
    fail('INVALID_OBJECT', 'The period assumption needs a work object with fields and rows.');
  }
  if (object.periodShift == null) fail('NOT_LINKED', 'This object has no period assumption.');
  const meta = validatePeriodShift(object.periodShift, object);
  if (meta.mode !== 'linked') fail('NOT_LINKED', 'The delayed column is in custom mode; attach the assumption first.', {mode: meta.mode});
  if (!Number.isInteger(offset) || offset < 0) {
    fail('INVALID_OFFSET', 'Choose a whole number of months, zero or more.', {offset});
  }
  const data = dataRows(object);
  if (offset > data.length) {
    fail('OUT_OF_RANGE', 'A ' + offset + '-month delay is outside the ' + data.length + '-month horizon.', {
      min: 0, max: data.length, offset
    });
  }
  // A counterfactual is only computed over figures that can be put back.
  const observed = observedBaseline(object, meta);
  if (!observed) {
    fail('OBSERVED_BASELINE_UNPROVEN', 'The supplied delayed column is not a whole-month shift of the plan, so it cannot be recalculated without losing the figures you gave.');
  }

  const unit = planUnit(object, meta.planField, data);
  const scenarioAt = object.fields.indexOf(meta.scenarioField);
  const next = clone(object);
  next.rows.forEach((row) => {
    if (!Array.isArray(row.cells)) row.cells = [];
    while (row.cells.length < scenarioAt) row.cells.push('');
  });
  data.forEach((row, at) => {
    if (offset === observed.offset) {
      next.rows[row].cells[scenarioAt] = observed.baseline[at];
      return;
    }
    const source = at - offset;
    next.rows[row].cells[scenarioAt] = source >= 0
      ? withUnit(cellText(next, data[source], meta.planField), unit)
      : zeroCell(unit);
  });
  next.periodShift = {...meta, offset};
  try {
    return recalculate(next);
  } catch (error) {
    throw new PeriodShiftError('CALCULATION_FAILED', error.message, {cause: error.code});
  }
}

// ---------------------------------------------------------------------------
// Extraction: two labelled monthly profiles and the whole months between them.
// ---------------------------------------------------------------------------

const PROJECTION = /\b(?:project(?:ed|ion)?|forecast(?:ed)?|estimat(?:ed|e)|assum(?:ed|ing|ption)|approx(?:\.|imately)?|about|roughly|circa|nearly)\b/i;
const SEPARATORS = /^[.!?]?[\s,;·•|&+\-–—\/]*(?:and)?[\s,;·•|&+\-–—\/]*$/i;
const PLAN_WORD = /\b(?:plan|planned|planning|baseline|signed|budget|budgeted|target|targeted|contracted|agreed)\b/i;
const DELAY_WORD = /\b(?:delay|delayed|revised|revision|slip|slipped|shift|shifted|later|postponed|deferred|pushed|moved|alternative|scenario)\b/i;
const GAP_WORD = /\b(gap|variance|delta|difference|shortfall|slippage)\b/i;
const RUNNING_CUE = /\b(?:cumulative|cumulatively|running|to[- ]date|year[- ]to[- ]date|ytd)\b/i;
const COMPARISON_CUE = /\b(?:compare|comparison|versus|vs\.?|gap|variance|delta|difference|scenario|by month|month[- ]by[- ]month|delay|delayed|slip|shift|total)\b/i;
const CURRENCY_WORD = /\b(USD|EUR|GBP|JPY)\b/;

function sentencesOf(value) {
  return String(value).split(/(?<=[.!?;])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
}

// Ids and dates are not amounts: "J-14" must never read as -14.
function masked(value) {
  const pad = (match) => ' '.repeat(match.length);
  return String(value)
    .replace(/\b[A-Za-z][A-Za-z0-9_-]{0,24}-\d{1,12}\b/g, pad)
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, pad);
}

function amountsIn(value) {
  const found = [];
  for (const match of masked(value).matchAll(/([$€£¥])?\s?(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(\s*%)?/g)) {
    const literal = match[0].trim();
    const value = parseCellValue(literal);
    // The match can start on the space before a bare number; the literal's own offset
    // is what the caller subtracts when it checks for stray digits.
    if (value) found.push({literal, value: value.value, unit: value.unit, index: match.index + match[0].indexOf(literal)});
  }
  return found;
}

function periodsIn(value) {
  const tokens = [];
  for (const match of String(value).matchAll(MONTH_TOKEN)) {
    const month = monthOf(match[1]);
    if (month) tokens.push({month, start: match.index, end: match.index + match[0].length});
  }
  return tokens;
}

// One month's value: the first sentence after its label, with exactly one amount and
// no projection wording. Anything else leaves the month unknown.
function valueAfter(value, token, nextStart) {
  const region = value.slice(token.end, nextStart ?? value.length);
  const clause = region.split(/(?<=[.!?])\s+|\n/)[0] || '';
  const amounts = amountsIn(clause);
  if (amounts.length !== 1) return null;
  const rest = clause.slice(0, amounts[0].index) + ' ' + clause.slice(amounts[0].index + amounts[0].literal.length);
  if (PROJECTION.test(rest) || /\d/.test(rest)) return null;
  return {amount: amounts[0], end: token.end + clause.length};
}

function cutWord(value, limit) {
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit + 1);
  return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : limit).trim();
}

// The words before a run's first month, in its own sentence, name the column. A scope
// phrase ("for J-14"), a unit note and a trailing "case" are not part of the name.
function labelFor(value, start) {
  const tail = value.slice(Math.max(0, start - 240), start);
  let label = (tail.split(/(?<=[.!?])\s+|\n+/).pop() || '').split(/[,:;]/)[0].trim();
  label = label.replace(/\s+for\s+.*$/i, '').replace(/\s+(?:case|scenario|figures|numbers)$/i, '');
  label = label.replace(/\s*(?:=|[-–—]|\bis|\bare|\bwas|\bwere)\s*$/i, '').replace(/\s+/g, ' ').trim();
  return label.length > 80 || /\d/.test(label) ? '' : cutWord(label, 60);
}

function textRuns(value) {
  const tokens = periodsIn(value);
  const runs = [];
  let run = null;
  let last = null;
  tokens.forEach((token, at) => {
    const found = valueAfter(value, token, tokens[at + 1]?.start);
    if (!found) {
      run = null;
      last = null;
      return;
    }
    if (run && (!follows(last.month, token.month) || !SEPARATORS.test(value.slice(last.end, token.start)))) run = null;
    if (!run) {
      run = {label: labelFor(value, token.start), labels: [], months: [], values: []};
      runs.push(run);
    }
    run.labels.push(value.slice(token.start, token.end).replace(/\.$/, '').trim());
    run.months.push(token.month);
    run.values.push(found.amount);
    last = {month: token.month, end: found.end};
  });
  return runs.filter((entry) => entry.months.length >= 2);
}

function splitRow(line, delimiter) {
  if (!line.includes('"')) return line.split(delimiter).map((cell) => cell.trim());
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (line[at + 1] === '"') { cell += '"'; at += 1; } else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) { cells.push(cell.trim()); cell = ''; }
    else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

// A running column repeats the figures to its left, so it is arithmetic this module
// writes rather than a third profile. The check is value by value: a column is kept
// unless another column's running total reproduces it on every row.
function isRunningColumn(values, others) {
  return others.some((other) => {
    let running = 0;
    return values.every((value, row) => {
      running += other[row].value;
      return value.unit === other[row].unit && Math.abs(running - value.value) < 1e-9;
    });
  });
}

// An attachment with one period column and two month columns is read by column, so
// its header names are the labels. A pasted export may also carry the gap and running
// columns and a total row; those are arithmetic this module writes itself, so they are
// skipped rather than treated as extra profiles or extra months.
// One block of equal-width rows: the header names the profiles, and the month column
// orders them. Returns null when the block is not two month-ordered profiles.
function tableBlock(rows) {
  if (rows.length < 3) return null;
  const data = rows.slice(1).filter((row) => !TOTAL_LABEL.test(row[0]));
  if (data.length < 2) return null;
  const numeric = rows[0].map((_, at) => at).slice(1)
    .filter((at) => data.every((row) => parseCellValue(row[at])));
  const values = new Map(numeric.map((at) => [at, data.map((row) => parseCellValue(row[at]))]));
  // A gap column and a running column are results, not inputs: the header names the
  // first, and the figures prove the second.
  const profiles = numeric.filter((at) => !(GAP_WORD.test(rows[0][at])
    && !PLAN_WORD.test(rows[0][at]) && !DELAY_WORD.test(rows[0][at])));
  const candidates = profiles.length >= 2 ? profiles : numeric;
  const withoutRunning = candidates.filter((at) => !isRunningColumn(
    values.get(at), candidates.filter((other) => other !== at).map((other) => values.get(other))
  ));
  const columns = withoutRunning.length >= 2 ? withoutRunning : candidates;
  if (columns.length !== 2) return null;
  const months = data.map((row) => monthCell(row[0]));
  if (!months.every(Boolean) || months.some((month, at) => at > 0 && !follows(months[at - 1], month))) return null;
  return columns.map((at) => ({
    label: rows[0][at],
    labels: data.map((row) => row[0]),
    months,
    values: data.map((row) => {
      const parsed = parseCellValue(row[at]);
      return {literal: row[at], value: parsed.value, unit: parsed.unit};
    })
  }));
}

// The table may be the whole message, an attachment, or rows pasted after the request,
// so every run of equal-width rows whose first cell names the period is tried.
function tableRuns(value) {
  const lines = String(value).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 3) return null;
  for (let start = 0; start < lines.length - 2; start += 1) {
    for (const delimiter of [',', '\t', ';', '|']) {
      const first = splitRow(lines[start], delimiter);
      if (first.length < 3) continue;
      if (!/^\s*(?:months?|period|date)\b/i.test(first[0])) continue;
      const block = [first];
      for (let at = start + 1; at < lines.length; at += 1) {
        const row = splitRow(lines[at], delimiter);
        if (row.length !== first.length) break;
        block.push(row);
      }
      const runs = tableBlock(block);
      if (runs) return runs;
    }
  }
  return null;
}

function profileUnit(values) {
  const units = new Set();
  let bare = false;
  for (const value of values) {
    if (value.unit) units.add(value.unit);
    else if (value.value !== 0) bare = true;
  }
  if (units.size > 1 || (units.size && bare)) return null;
  return units.size ? [...units][0] : '';
}

// Whole-month delays that turn `plan` into `delayed`. Only a single fit proves a start.
function shiftOffsets(plan, delayed) {
  const found = [];
  for (let offset = 1; offset <= plan.length; offset += 1) {
    const fits = delayed.every((value, at) => {
      const expected = at - offset >= 0 ? plan[at - offset].value : 0;
      return Math.abs(value.value - expected) < 1e-9;
    });
    if (fits) found.push(offset);
  }
  return found;
}

const SCOPE_MEANING = /\b(?:not\s+(?:actual|bookings?|committed|confirmed|approved|a\s+commitment)|scenarios?\s*,?\s+not\b|means?\b[^.]{0,80}?\bcapacity\b|expected\b[^.]{0,40}?\bcapacity\b)/i;
const REQUEST_VERB = /\b(?:name|list|show|include|display|give|write|report|compare|explain|who owns|what decision)\b/i;

function cleanSentence(value) {
  const trimmed = String(value).replace(/[\s,;:]+$/, '').trim();
  return trimmed && !/[.!?]$/.test(trimmed) ? trimmed + '.' : trimmed;
}

// Supplied sentences that limit what the figures mean. They travel with the object, so
// a reader (or an export) keeps the qualifier the source gave.
function scopeOf(material) {
  const notes = [];
  for (const entry of material) {
    for (const sentence of sentencesOf(entry.text)) {
      if (sentence.length < 12 || sentence.length > 300) continue;
      // A sentence carrying a month or a figure is a data fragment, not a qualifier.
      if (periodsIn(sentence).length || /[0-9$€£¥%]/.test(sentence)) continue;
      if (!SCOPE_MEANING.test(sentence) || REQUEST_VERB.test(sentence)) continue;
      const line = cleanSentence(sentence);
      if (line && !notes.includes(line)) notes.push(line);
    }
  }
  return notes;
}

function ownershipOf(material) {
  const request = /\b(?:name|list|show|say|include|report|who owns|what decision|display|give|write)\b/i;
  const pending = /\b(?:still )?pending\b|\bnot (?:yet )?(?:committed|decided|confirmed|approved|set|agreed)\b|\bundecided\b|\bunconfirmed\b|\bawaiting\b/i;
  const owner = /\b(?:owns?|owner|responsible|decides?|committ?(?:ed|s)?|approv(?:e|es|ed)|signs? off|holds?)\b/i;
  const subject = /^(?:The\s+)?(?:I|we|[A-Z][A-Za-z&.\- ]{1,40}|HR|People|Talent|Legal|Finance|Ops|Operations|Sales|Leadership|Management)\b/;
  for (const entry of material) {
    const parts = sentencesOf(entry.text);
    for (let at = 0; at < parts.length; at += 1) {
      const sentence = parts[at];
      if (sentence.length < 12 || sentence.length > 220) continue;
      if (request.test(sentence) || /\d/.test(sentence) || !subject.test(sentence)) continue;
      if (!owner.test(sentence) || !/\b(?:start|begin|hire|onboard|date|month)\b/i.test(sentence)) continue;
      const next = parts[at + 1] || '';
      const line = pending.test(sentence) ? sentence
        : next && pending.test(next) && !request.test(next) && !/\d/.test(next) ? sentence + ' ' + next
        : '';
      if (line) return {text: cleanSentence(line), sourceId: entry.id};
    }
  }
  return null;
}

function findShift(material, prompt) {
  const entries = (Array.isArray(material) ? material : [material])
    .filter((entry) => entry && typeof entry.text === 'string' && entry.text.trim())
    .map((entry) => ({id: String(entry.id || 'material'), title: String(entry.title || ''), text: entry.text}));

  const runs = [];
  for (const entry of entries) {
    for (const run of tableRuns(entry.text) ?? textRuns(entry.text)) {
      if (run.months.length >= 2) runs.push({...run, source: entry});
    }
  }
  // A profile supplied twice — the attachment and the operator repeating it — is one
  // reading, whatever its two labels say. Months, values and the column's unit must
  // agree, and the labels must not name opposing directions.
  const sameReading = (first, second) => first.months.length === second.months.length
    && first.months.every((month, at) => month === second.months[at])
    && first.values.length === second.values.length
    && first.unit === second.unit
    && first.values.every((value, at) => Math.abs(value.value - second.values[at].value) < 1e-9);
  const roleOf = (label) => {
    const plan = PLAN_WORD.test(label) && !DELAY_WORD.test(label);
    const delay = DELAY_WORD.test(label) && !PLAN_WORD.test(label);
    return plan ? 'plan' : delay ? 'delay' : 'neutral';
  };
  const unique = [];
  for (const run of runs) {
    const unit = profileUnit(run.values);
    const role = roleOf(run.label);
    const twin = unique.find((other) => sameReading(other, {...run, unit})
      && (other.role === role || other.role === 'neutral' || role === 'neutral'));
    if (!twin) {
      unique.push({...run, unit, role});
      continue;
    }
    // The first reading keeps its label; a label that names a side is the stronger one.
    if (twin.role === 'neutral') twin.role = role;
  }
  if (unique.length !== 2) return null;

  const [a, b] = unique;
  if (!a.label || !b.label || a.label.toLowerCase() === b.label.toLowerCase()) return null;
  if (a.months.join(',') !== b.months.join(',')) return null;
  const unitA = a.unit;
  const unitB = b.unit;
  if (unitA === null || unitB === null || unitA !== unitB) return null;
  // Two readings that both call themselves the plan (or both the delay) are distinct
  // scenarios, not a comparison: the figures do not get to overrule their labels.
  if ((a.role === 'plan' && b.role === 'plan') || (a.role === 'delay' && b.role === 'delay')) return null;

  const forward = shiftOffsets(a.values, b.values);
  const backward = shiftOffsets(b.values, a.values);
  if (forward.length + backward.length !== 1) return null;

  const aPlan = a.role === 'plan';
  const aDelay = a.role === 'delay';
  const bPlan = b.role === 'plan';
  const bDelay = b.role === 'delay';
  // Labels that name a direction must agree with the figures; otherwise the figures decide.
  let plan;
  let delayed;
  let offsets;
  if (aPlan && bDelay) { plan = a; delayed = b; offsets = forward; }
  else if (bPlan && aDelay) { plan = b; delayed = a; offsets = backward; }
  else if (forward.length === 1) { plan = a; delayed = b; offsets = forward; }
  else if (backward.length === 1) { plan = b; delayed = a; offsets = backward; }
  else return null;
  if (offsets.length !== 1) return null;

  const gap = GAP_WORD.exec(String(prompt));
  const currency = entries.map((entry) => CURRENCY_WORD.exec(entry.text)?.[1]).find(Boolean) || '';
  return {
    months: plan.months,
    labels: plan.labels,
    plan: plan.values,
    delayed: delayed.values,
    planLabel: plan.label,
    scenarioLabel: delayed.label,
    offset: offsets[0],
    unit: unitA || unitB,
    gapLabel: gap ? gap[1].charAt(0).toUpperCase() + gap[1].slice(1).toLowerCase() : 'Gap',
    currency,
    sources: [...new Set([plan.source.id, delayed.source.id])],
    scope: scopeOf(entries),
    ownership: ownershipOf(entries)
  };
}

export function composePeriodShift({material, prompt = ''} = {}) {
  if (!COMPARISON_CUE.test(String(prompt))) return null;
  const found = findShift(material, prompt);
  if (!found) return null;

  const periodField = 'Month';
  const planField = found.planLabel;
  const scenarioField = found.scenarioLabel;
  const gapField = found.gapLabel;
  const fields = [periodField, planField, scenarioField, gapField];
  // A request that names a cumulative or running view gets running columns beside the
  // monthly ones, calculated from them. Without that ask the table keeps its four
  // columns, so an ordinary monthly comparison is unchanged.
  const running = RUNNING_CUE.test(String(prompt))
    ? [{field: planField + ' to date', base: planField}, {field: scenarioField + ' to date', base: scenarioField}]
    : [];
  const runningFields = running.map((entry) => entry.field);
  const allFields = [...fields, ...runningFields];
  if (new Set(allFields.map((name) => name.toLowerCase())).size !== allFields.length) return null;

  const title = cutWord(planField + ' vs ' + scenarioField, 120);
  const object = {
    title,
    kind: 'Period comparison',
    fields: allFields,
    columns: [
      {field: periodField, kind: 'sourced', basis: 'The months supplied in the material.'},
      {field: planField, kind: 'derived', basis: 'Formula cells are calculated; other cells are editable.'},
      {field: scenarioField, kind: 'derived', basis: 'The plan moved later by the months-later offset; no capacity before the start.'},
      {field: gapField, kind: 'derived', basis: 'Plan minus the delayed profile, month by month and in total.'},
      ...running.map((entry) => ({field: entry.field, kind: 'derived', basis: 'The running total of “' + entry.base + '”, calculated from the monthly cells.'}))
    ],
    rows: found.months.map((month, at) => ({
      cells: [
        found.labels[at],
        withUnit(found.plan[at].literal, found.unit),
        withUnit(found.delayed[at].literal, found.unit),
        '',
        ...runningFields.map(() => '')
      ],
      sources: [...found.sources]
    })),
    blocks: [{view: 'table', title, fields: allFields}],
    notes: ['The gap column is the plan minus the delayed column for the same month; the total row reports each column’s total, and a running column ends at its last row.'],
    periodShift: {
      mode: 'linked', periodField, planField, scenarioField, offset: found.offset,
      // The supplied figures are the baseline: this is the offset they provably fit, and
      // these are the cells a counterfactual must be able to put back.
      observedOffset: found.offset,
      baseline: found.months.map((_, at) => withUnit(found.delayed[at].literal, found.unit))
    }
  };
  if (!found.unit && found.currency) object.notes.push('Amounts are stated in ' + found.currency + '.');

  let done;
  try {
    // The existing finaliser builds the gap and total formulas and refuses mixed units.
    done = finalizeScenario(object, {
      differences: [{field: gapField, left: planField, right: scenarioField}],
      totalFields: [planField, scenarioField, gapField],
      running
    });
  } catch {
    return null;
  }
  // Supplied scope and ownership sentences are literal source facts, so they are added
  // after the finaliser (which drops any note carrying an amount).
  const supplied = [...found.scope, ...(found.ownership ? [found.ownership.text] : [])];
  done.notes = [...new Set([...supplied, ...done.notes])];

  const months = found.months.length;
  let reply = 'Both monthly profiles are in one table with the monthly gap and its total. '
    + 'The delayed column you supplied is the plan moved later by whole months, which the figures confirm month by month; '
    + 'moving the months-later control recalculates it, and choosing “as supplied” puts your figures back.';
  // An explicit further month is reported as a computed alternative; the object keeps
  // the base the supplied profiles prove.
  const asked = askedOffset(prompt);
  if (asked) {
    const alternative = Math.min(months, asked.months ?? found.offset + asked.add);
    if (alternative !== found.offset) {
      const alt = applyPeriodShift(done, alternative);
      const base = totalGapText(done, done.periodShift);
      const changed = totalGapText(alt, alt.periodShift);
      if (base && changed) {
        reply += ' Across the supplied ' + months + ' months the total gap is ' + base
          + ' at ' + found.offset + ' month' + (found.offset === 1 ? '' : 's')
          + ' and ' + changed + ' at ' + alternative + ' month' + (alternative === 1 ? '' : 's') + '.';
      }
    }
  }
  reply += unsuppliedNote(prompt, found.months);
  if (found.ownership) reply += ' ' + found.ownership.text;
  const citations = [...new Set([...found.sources, ...(found.ownership ? [found.ownership.sourceId] : [])])];
  return {object: done, reply, citations};
}

export function isPeriodShiftRequest(material, prompt = '') {
  return composePeriodShift({material, prompt}) !== null;
}

// ---------------------------------------------------------------------------
// Revisions. The offset moves only when the request states one, and never by guesswork.
// ---------------------------------------------------------------------------

const NUMBER_WORDS = new Map([
  ['one', 1], ['two', 2], ['three', 3], ['four', 4], ['five', 5], ['six', 6],
  ['seven', 7], ['eight', 8], ['nine', 9], ['ten', 10], ['eleven', 11], ['twelve', 12]
]);

const AMOUNT_WORD = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
const OFFSET_PATTERNS = [
  /\b(?:another|one more)\s+month\b/gi,
  new RegExp('\\b' + AMOUNT_WORD + '\\s*(?:more\\s+)?months?\\s*(?:later|delay|deferral|slip|shift)\\b', 'gi'),
  new RegExp('\\b(?:delay(?:ed|s)?|slip(?:s|ped)?|shift(?:s|ed)?|push(?:es|ed)?|defer(?:s|red)?|mov(?:e|es|ed|ing))\\b[^.\\n]{0,40}?\\b' + AMOUNT_WORD + '\\s+months?\\b', 'gi'),
  new RegExp('\\b' + AMOUNT_WORD + '[- ]month\\s+(?:delay|slip|shift|deferral)\\b', 'gi')
];

// The delay a request states, or null when it states none or more than one.
function askedOffset(prompt) {
  const value = String(prompt || '');
  if (/\b(?:another|one more)\s+month\b/i.test(value)) return {add: 1};
  const found = new Set();
  for (const pattern of OFFSET_PATTERNS.slice(1)) {
    for (const match of value.matchAll(new RegExp(pattern.source, 'gi'))) {
      const raw = match[1].toLowerCase();
      const number = /^\d{1,2}$/.test(raw) ? Number(raw) : NUMBER_WORDS.get(raw);
      if (Number.isInteger(number)) found.add(number);
    }
  }
  return found.size === 1 ? {months: [...found][0]} : null;
}

// Only the supplied months may be reported. A month the request names but the material
// never supplies is acknowledged, never filled in.
function unsuppliedNote(prompt, supplied) {
  const have = new Set(supplied);
  const absent = [];
  for (const token of periodsIn(String(prompt))) {
    if (have.has(token.month) || absent.includes(token.month)) continue;
    absent.push(token.month);
  }
  if (!absent.length) return '';
  const names = absent.map((month) => MONTH_NAMES[month - 1][0].replace(/^./, (letter) => letter.toUpperCase()));
  return ' ' + names.join(' and ') + (names.length === 1 ? ' is' : ' are')
    + ' outside the supplied months, so no figure is given for ' + (names.length === 1 ? 'it' : 'them') + '.';
}

const monthsAfter = (months) => months === 0
  ? 'with the plan'
  : months + ' month' + (months === 1 ? '' : 's') + ' after the plan';

// The gap column is the difference formula the object already carries.
function gapFieldOf(object, meta) {
  for (const formula of Array.isArray(object?.formulas) ? object.formulas : []) {
    if (!isObject(formula) || formula.op !== 'difference' || !Array.isArray(formula.refs)) continue;
    const names = formula.refs.map((ref) => textOf(ref?.field).toLowerCase());
    if (names.includes(meta.planField.toLowerCase()) && names.includes(meta.scenarioField.toLowerCase())) return formula.field;
  }
  return (object.fields || []).find((name) => GAP_WORD.test(name)) || '';
}

function totalGapText(object, meta) {
  const field = gapFieldOf(object, meta);
  const row = object.rows.at(-1);
  return field && row ? textOf(row.cells[object.fields.indexOf(field)]).trim() : '';
}

// A delay-only change to an existing linked scenario: the explicit ask, no new figures,
// no new material, no rename and no other instruction. Anything else stays on the
// ordinary generation path, which keeps every other edit intact.
const STRUCTURAL = /\b(?:add|adding|remove|removing|delete|drop|insert|column|columns|field|fields|rename|renaming|relabel|call it|label it|title it|shorten|longer|trim|merge|split|sort|reorder|format|style|bold|chart|graph|metric|metrics|card|cards|document|memo|brief|summar(?:y|ise|ize)|explain|why|convert|conversion|percent|percentage|share|revenue|booking|bookings|actual|forecast|attach|upload|save|send|email|approve|reject)\b/i;

function delayOnly(previous, prompt, sources) {
  const info = readPeriodShift(previous);
  if (!info.linked) return null;
  const asked = askedOffset(prompt);
  if (!asked) return null;
  const value = String(prompt || '');
  if (STRUCTURAL.test(value)) return null;
  let rest = value;
  for (const pattern of OFFSET_PATTERNS) rest = rest.replace(new RegExp(pattern.source, 'gi'), ' ');
  if (/[0-9$€£¥%]/.test(masked(rest))) return null;
  if (Array.isArray(sources) && sources.some((source) => !previous.rows.some((row) => row.sources.includes(source.id)))) return null;
  return {info, asked};
}

/**
 * Deterministic revision of a linked comparison. Returns the recalculated object and a
 * reply, or null so the ordinary generation path owns the request. Rows, sources,
 * notes, labels and the plan column are kept exactly as they were.
 */
export function revisePeriodShift(previous, {prompt = '', sources = []} = {}) {
  const allowed = delayOnly(previous, prompt, sources);
  if (!allowed) return null;
  const {info, asked} = allowed;
  const data = dataRows(previous);
  const offset = asked.months ?? info.offset + asked.add;
  // A delay beyond the supplied horizon is not clamped to a different one.
  if (offset > data.length) return null;
  let object;
  try {
    object = applyPeriodShift(previous, offset);
  } catch {
    return null;
  }
  const supplied = data.map((row) => monthCell(cellText(previous, row, info.periodField))).filter(Boolean);
  const total = totalGapText(object, info);
  const reply = 'The delayed column now starts ' + monthsAfter(offset) + '. '
    + 'The existing rows, sources and notes are kept, and the gap and its total recalculate'
    + (total ? '; at this offset the total gap is ' + total : '')
    + '.' + unsuppliedNote(prompt, supplied);
  const citations = [...new Set(object.rows.flatMap((row) => row.sources))];
  return {object, reply, citations};
}

// A revision that rewrites the plan, or rewrites the delayed column without asking for
// a new delay, is not silently shifted again: it keeps the ordinary model result.
export function carryPeriodShift(previous, object, prompt = '') {
  try {
    const meta = validatePeriodShift(previous?.periodShift, previous);
    if (meta.mode !== 'linked') return null;
    const lookup = (name) => fieldNamed(object.fields, name) || '';
    const periodField = lookup(meta.periodField);
    const planField = lookup(meta.planField);
    const scenarioField = lookup(meta.scenarioField);
    if (!periodField || !planField || !scenarioField) return null;

    const before = dataRows(previous);
    const after = dataRows(object);
    if (before.length !== after.length || after.length < 2) return null;
    const unchanged = (fieldName) => before.every((row, at) =>
      cellText(previous, row, fieldName).trim() === cellText(object, after[at], lookup(fieldName)).trim());
    if (!unchanged(meta.periodField) || !unchanged(meta.planField)) return null;

    const asked = askedOffset(prompt);
    if (!asked && !unchanged(meta.scenarioField)) return null;
    const offset = asked ? (asked.months ?? meta.offset + asked.add) : meta.offset;
    // An explicit ask beyond the horizon is not clamped to a different delay.
    if (offset > after.length) return null;

    const next = clone(object);
    next.periodShift = {
      mode: 'linked', periodField, planField, scenarioField, offset,
      observedOffset: meta.observedOffset, baseline: meta.baseline
    };
    if (!Array.isArray(next.formulas) || !next.formulas.length) {
      const rows = next.rows.length;
      const carried = [];
      for (const formula of Array.isArray(previous.formulas) ? previous.formulas : []) {
        const field = lookup(formula.field);
        if (!isObject(formula) || !field || !Number.isInteger(formula.row) || formula.row >= rows) return null;
        const refs = [];
        for (const ref of formula.refs || []) {
          const name = lookup(ref?.field);
          if (!name || !Number.isInteger(ref.row) || ref.row >= rows) return null;
          refs.push({row: ref.row, field: name});
        }
        carried.push({row: formula.row, field, op: formula.op, refs});
      }
      if (!carried.length) return null;
      next.formulas = carried;
    }
    return applyPeriodShift(next, offset);
  } catch {
    return null;
  }
}