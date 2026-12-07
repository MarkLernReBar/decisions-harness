// Finalisation for numeric work objects. Drop-in replacement for withFormulas in
// compose-small.mjs: one comparison per subtraction, totals for every declared input and
// result, and no amounts in prose. Derived values live in formula cells (calculations.mjs).
import {parseCellValue, recalculate} from './calculations.mjs';

const GAP_WORD = /\b(?:gap|variance|delta|difference|shortfall|overrun|surplus|excess|remainder)\b/i;
const TOTAL_LABEL = /^\s*totals?\b/i;
const AMOUNT_CLAIM = /(?:[$€£¥]\s*[+-]?\d)|(?:\b\d[\d,]*(?:\.\d+)?\s*(?:dollars?|usd|eur|gbp|cents?|percent|%))|(?:\b(?:total|totals|sum|subtotal|gap|variance|difference|average)\b[^.]{0,32}?\b\d)/i;
const CURRENCY = new Map([['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY']]);

const cellText = (row, at) => (typeof row?.cells?.[at] === 'string' ? row.cells[at] : '');
const names = (value) => (Array.isArray(value) ? value.filter((name) => typeof name === 'string' && name.trim()) : []);
const list = (items) => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
const column = (fields, rows, name) => {
  const at = fields.indexOf(name);
  return at < 0 ? [] : rows.map((row) => cellText(row, at));
};

function removeColumn(fields, rows, name) {
  const at = fields.indexOf(name);
  fields.splice(at, 1);
  for (const row of rows) row.cells.splice(at, 1);
}

// A total row left from an earlier turn (or written by the model) is recomputed, not
// carried forward, so a revision cannot keep a stale total.
function isTotalRow(row) {
  const at = row.cells.findIndex((cell) => TOTAL_LABEL.test(cell));
  return at >= 0 && row.cells.every((cell, index) => index === at || !cell.trim() || Boolean(parseCellValue(cell)));
}

// A model can spell out the arithmetic in a note and omit its structured declaration.
// Recover only an explicit subtraction that the existing data rows independently reproduce.
function writtenDifference(fields, rows, output) {
  const plain = value => value.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const byLength = [...fields].sort((a,b)=>b.length-a.length);
  for (const note of output.notes || []) {
    const statement = plain(note);
    const pieces = statement.split(/\s+(?:minus|less|−)\s+/);
    if (pieces.length !== 2) continue;
    const left = byLength.find(f=>pieces[0].endsWith(plain(f)));
    const right = byLength.find(f=>pieces[1].startsWith(plain(f)));
    const field = byLength.find(f=>f!==left && f!==right && GAP_WORD.test(plain(f)) && pieces[0].includes(plain(f)));
    if (field && left && right && equalsDifference(fields, rows, field, left, right)) return {field,left,right};
  }
  return null;
}

function readDifferences(fields, output) {
  const differences = [];
  const aliases = new Map();
  const seen = new Set();
  for (const raw of Array.isArray(output.differences) ? output.differences : []) {
    const {field, left, right} = raw || {};
    const missing = [field, left, right].find((name) => typeof name !== 'string' || !fields.includes(name));
    if (missing !== undefined) throw new Error('A comparison names “' + String(missing) + '”, which is not a column in this table.');
    if (new Set([field, left, right]).size !== 3) throw new Error('The comparison “' + field + '” needs two different input columns and its own result column.');
    const key = [field, left, right].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    const twin = differences.find((entry) => entry.left === left && entry.right === right);
    if (twin) {
      aliases.set(field, twin.field);
      continue;
    }
    differences.push({field, left, right});
  }
  return {differences, aliases};
}

// Exact-value match: every written cell equals left − right with matching units. A
// blank alias cell is skipped; a value that cannot be reproduced keeps the columns apart.
function equalsDifference(fields, rows, name, left, right) {
  const [at, leftAt, rightAt] = [name, left, right].map((field) => fields.indexOf(field));
  let verified = 0;
  for (const row of rows) {
    const written = parseCellValue(cellText(row, at));
    if (!written) continue;
    const base = parseCellValue(cellText(row, leftAt));
    const comparison = parseCellValue(cellText(row, rightAt));
    if (!base || !comparison) return false;
    if (written.unit && base.unit && written.unit !== base.unit) return false;
    if (Math.abs(written.value - (base.value - comparison.value)) > 1e-9) return false;
    verified += 1;
  }
  return verified > 0;
}

// Gap-named columns that reproduce a declared comparison become that comparison's
// column. Distinct pairs and disagreeing numbers stay independent.
function mergeGapColumns(fields, rows, differences, aliases, notes) {
  const operands = new Set(differences.flatMap((entry) => [entry.left, entry.right]));
  const targets = new Set(differences.map((entry) => entry.field));
  for (const {field, left, right} of differences) {
    for (const name of [...fields]) {
      if (name === field || operands.has(name) || targets.has(name) || !GAP_WORD.test(name.replace(/_/g, ' '))) continue;
      let running = 0;
      const repeatsTotal = /\btotal\b/i.test(name.replace(/_/g,' ')) && rows.every(row=>{
        const [base,actual,aggregate] = [left,right,name].map(f=>parseCellValue(row.cells[fields.indexOf(f)]));
        if (!base || !actual || !aggregate || base.unit !== actual.unit || base.unit !== aggregate.unit) return false;
        running += base.value-actual.value;
        return Math.abs(running-aggregate.value)<1e-9;
      });
      if (!repeatsTotal && !equalsDifference(fields, rows, name, left, right)) continue;
      aliases.set(name, field);
      notes.push(repeatsTotal ? 'The final total uses the individual differences in “'+field+'”.' : '“'+name+'” is the same comparison as “'+field+'”; one column is kept.');
    }
  }
}

// A column whose cells are another column's running totals states arithmetic, and a sum
// of a running column counts the same money once per row. The evidence is the values:
// every row must equal the base column's total up to that row, in the same unit. A
// column that cannot be verified on every row is left exactly as written, and so is a
// comparison result, because finalizeScenario writes that column itself.
function cumulativeColumns(fields, rows, skip) {
  const found = new Map();
  const readable = (name) => rows.every((row) => Boolean(parseCellValue(cellText(row, fields.indexOf(name)))));
  const numeric = fields.filter((name) => !skip.has(name) && fields.indexOf(name) >= 0 && readable(name));
  if (rows.length < 2) return found;
  for (const name of numeric) {
    const at = fields.indexOf(name);
    const values = rows.map((row) => parseCellValue(cellText(row, at)));
    for (const base of numeric) {
      if (base === name) continue;
      const baseAt = fields.indexOf(base);
      const bases = rows.map((row) => parseCellValue(cellText(row, baseAt)));
      let running = 0;
      const fits = values.every((value, row) => {
        running += bases[row].value;
        return value.unit === bases[row].unit && Math.abs(running - value.value) < 1e-9;
      });
      if (!fits) continue;
      found.set(name, base);
      break;
    }
  }
  // A column that is the running total of another running column is still derived from
  // the same figures; keep the direct base so the formulas read one step at a time.
  return found;
}

// A trailing row that reproduces the aggregate of the rows above it is the previous
// answer's total, not a record. Without a label the arithmetic is the only evidence, so
// a column sum must appear and every numeric column must either sum or repeat the last
// row's value; a row of ordinary figures that merely repeats one column is kept.
function isTrailingAggregate(fields, rows) {
  const last = rows.length - 1;
  if (last < 2) return false;
  const target = rows[last];
  let summed = 0;
  for (let at = 0; at < fields.length; at += 1) {
    const value = parseCellValue(cellText(target, at));
    if (!value) {
      const text = cellText(target, at).trim();
      if (text && !TOTAL_LABEL.test(text)) return false;
      continue;
    }
    const above = rows.slice(0, last).map((row) => parseCellValue(cellText(row, at)));
    if (above.some((parsed) => !parsed) || above.some((parsed) => parsed.unit !== value.unit)) return false;
    const total = above.reduce((sum, parsed) => sum + parsed.value, 0);
    if (Math.abs(total - value.value) < 1e-9) summed += 1;
    else if (Math.abs(above[above.length - 1].value - value.value) > 1e-9) return false;
  }
  return summed > 0;
}

// A name that states a running total is a claim about the arithmetic, so it can refuse a
// sum but never create one. A column that says it is a running total and does not
// reproduce one is left out of the totals and said out loud instead of being summed.
const RUNNING_NAME = /\b(?:to[- ]?date|running|cumulative|year[- ]to[- ]date|ytd)\b/i;

// Totals cover the requested fields and both sides of every declared comparison plus
// its result. A column that is not arithmetic (or mixes units) is an explicit error.
function selectTotals(fields, rows, differences, output, aliases, notes, totalsExisted, unproven) {
  const requested = names(output.totalFields).map((name) => aliases.get(name) ?? name);
  if (!requested.length && !totalsExisted) return [];
  const wanted = new Set(requested);
  for (const {field, left, right} of differences) {
    wanted.add(field);
    wanted.add(left);
    wanted.add(right);
  }
  for (const name of unproven) wanted.delete(name);
  for (const name of wanted) {
    if (!fields.includes(name)) throw new Error('A total was requested for “' + name + '”, which is not a column in this table.');
  }
  // A comparison result is still empty here; its unit comes from its two operands.
  const operandUnit = new Map();
  for (const {field, left, right} of differences) {
    const units = [left, right].map((name) => [...new Set(column(fields, rows, name).map(parseCellValue).filter(Boolean).map((parsed) => parsed.unit))]);
    if (units[0].length === 1 && units[1].length === 1 && units[0][0] === units[1][0]) operandUnit.set(field, units[0][0]);
  }
  const totals = [];
  const percents = [];
  for (const name of fields) {
    if (!wanted.has(name)) continue;
    const units = new Set();
    for (const value of column(fields, rows, name)) {
      if (!value.trim()) continue;
      const parsed = parseCellValue(value);
      if (!parsed) throw new Error('Cannot total “' + name + '”: “' + value + '” is not a number.');
      units.add(parsed.unit);
    }
    if (!units.size && operandUnit.has(name)) units.add(operandUnit.get(name));
    if (units.size > 1) throw new Error('Cannot total “' + name + '”: its values use more than one unit.');
    if (units.has('%')) {
      percents.push(name);
      continue;
    }
    totals.push(name);
  }
  if (percents.length) notes.push('Percentages are not totalled: ' + list(percents) + '.');
  return totals;
}

function remapBlocks(blocks, aliases, fields) {
  if (!Array.isArray(blocks)) return blocks;
  const present = new Set(fields);
  return blocks
    .map((block) => ({...block, fields: [...new Set(names(block.fields).map((name) => aliases.get(name) ?? name).filter((name) => present.has(name)))]}))
    .filter((block) => block.fields.length);
}

// Notes keep units and reasons. Any sentence carrying an amount is dropped, because it
// goes stale the moment a cell is edited.
function stableNotes(existing, added) {
  const notes = [];
  let dropped = false;
  const add = (text) => {
    const trimmed = String(text).trim();
    if (trimmed && !notes.includes(trimmed)) notes.push(trimmed);
  };
  for (const note of Array.isArray(existing) ? existing : []) {
    if (typeof note !== 'string') continue;
    for (const sentence of note.split(/(?<=[.!?])\s+/)) {
      if (!sentence.trim()) continue;
      if (AMOUNT_CLAIM.test(sentence)) dropped = true;
      else add(sentence);
    }
  }
  for (const note of added) add(note);
  if (dropped) add('Amounts were removed from the notes; the cells carry the figures.');
  return notes;
}

/**
 * @param {object} object validated work object: {fields, rows, notes, blocks?, ...}
 * @param {object} output model result: {differences, totalFields, ...} (read only)
 * @returns {object} a new object with recalculated formula cells
 */
export function finalizeScenario(object, output = {}) {
  if (!object || typeof object !== 'object' || !Array.isArray(object.fields) || !Array.isArray(object.rows)) {
    throw new TypeError('finalizeScenario needs a work object with fields and rows.');
  }
  const fields = [...object.fields];
  const rows = object.rows.map((row) => ({cells: [...(row?.cells ?? [])], sources: [...new Set(row?.sources ?? [])]}));
  let totalsExisted = false;
  while (rows.length > 1 && (isTotalRow(rows[rows.length - 1]) || isTrailingAggregate(fields, rows))) {
    rows.pop();
    totalsExisted = true;
  }

  // A request that asks for a cumulative view gets columns the object calculates, added
  // beside the monthly inputs rather than in place of them, so the figures the operator
  // supplied stay visible and editable.
  const running = [];
  for (const entry of Array.isArray(output.running) ? output.running : []) {
    const field = typeof entry?.field === 'string' ? entry.field.trim() : '';
    const base = typeof entry?.base === 'string' ? entry.base.trim() : '';
    if (!field || !base) throw new Error('A running column needs its own name and the column it repeats.');
    if (!fields.includes(base)) throw new Error('A running column repeats “' + base + '”, which is not a column in this table.');
    if (!fields.includes(field)) {
      fields.push(field);
      for (const row of rows) row.cells.push('');
    } else if (rows.some((row) => cellText(row, fields.indexOf(field)).trim())) {
      // The column already carries figures, so its own values decide whether it is a
      // running total; a declaration does not overwrite them.
      continue;
    }
    running.push({field, base});
  }

  const notes = [];
  const recovery = !output.differences?.length && writtenDifference(fields, rows, output);
  const {differences, aliases} = readDifferences(fields, recovery ? {...output,differences:[recovery]} : output);
  mergeGapColumns(fields, rows, differences, aliases, notes);
  for (const [from, to] of aliases) if (from !== to && fields.includes(from)) removeColumn(fields, rows, from);

  const cumulative = cumulativeColumns(fields, rows, new Set(differences.map((entry) => entry.field)));
  // Declared running columns are empty until their formulas run, so they are recorded
  // here rather than detected; the value check never sees them.
  for (const entry of running) cumulative.set(entry.field, entry.base);
  const unproven = fields.filter((name) => RUNNING_NAME.test(name.replace(/[_-]+/g, ' '))
    && !cumulative.has(name) && !differences.some((entry) => entry.field === name));
  if (unproven.length) {
    notes.push(list(unproven.map((name) => '“' + name + '”'))
      + (unproven.length === 1 ? ' is' : ' are') + ' named as a running total but do' + (unproven.length === 1 ? 'es' : '') + ' not reproduce one from another column, so the figure is left out of the total rather than summed.');
  }
  const totals = selectTotals(fields, rows, differences, output, aliases, notes, totalsExisted, new Set(unproven));
  if (cumulative.size) {
    notes.push('The running ' + (cumulative.size === 1 ? 'column ' : 'columns ')
      + list([...cumulative.keys()].map((name) => '“' + name + '”'))
      + ' repeat' + (cumulative.size === 1 ? 's' : '') + ' the monthly figures to each row, so the total row shows the last row, not a sum of the column.');
  }
  const aggregate = fields.filter((name) => totals.includes(name) || cumulative.has(name));
  let aggregated = aggregate;
  const dataRows = rows.length;
  let totalRow = null;
  if (aggregate.length && dataRows) {
    let labelAt = fields.findIndex((name) => !aggregate.includes(name));
    if (labelAt < 0) {
      labelAt = fields.indexOf(aggregate[0]);
      aggregated = aggregate.slice(1);
    }
    if (aggregated.length) {
      totalRow = dataRows;
      rows.push({cells: fields.map((_, at) => (at === labelAt ? 'Total' : '')), sources: [...new Set(rows.flatMap((row) => row.sources))]});
    }
  }

  const formulas = [];
  for (const {field, left, right} of differences) {
    for (let row = 0; row < dataRows; row += 1) {
      formulas.push({row, field, op: 'difference', refs: [{row, field: left}, {row, field: right}]});
    }
  }
  // A verified running column is written from its base like any other derived cell, so
  // an edit to a month moves the column and its total together instead of leaving the
  // figures the model copied in place.
  for (const [field, base] of cumulative) {
    for (let row = 0; row < dataRows; row += 1) {
      formulas.push({row, field, op: 'sum', refs: Array.from({length: row + 1}, (_, at) => ({row: at, field: base}))});
    }
  }
  if (totalRow !== null) {
    for (const field of aggregated) {
      const refs = cumulative.has(field)
        ? [{row: dataRows - 1, field}]
        : Array.from({length: dataRows}, (_, row) => ({row, field}));
      formulas.push({row: totalRow, field, op: 'sum', refs});
    }
  }

  const result = {...object, fields, rows, blocks: remapBlocks(object.blocks, aliases, fields)};
  delete result.formulas;
  if (formulas.length) result.formulas = formulas;
  const done = formulas.length ? recalculate(result) : result;

  // Column metadata drives which cells the page lets an operator type into. A column
  // this pass now calculates is announced as derived, so an edit cannot overwrite it.
  if (Array.isArray(done.columns)) {
    const derived = new Map([...cumulative].map(([field, base]) => [field, 'The running total of “' + base + '”; calculated from the monthly cells.']));
    done.columns = done.columns.map((entry) => derived.has(entry?.field)
      ? {...entry, kind: 'derived', basis: derived.get(entry.field)}
      : entry);
  }

  const units = new Set();
  for (const name of aggregated) {
    for (const value of column(done.fields, done.rows, name)) {
      const parsed = parseCellValue(value);
      if (parsed && parsed.unit && parsed.unit !== '%') units.add(parsed.unit);
    }
  }
  const blank = (done.formulas || []).some((formula) => !cellText(done.rows[formula.row], done.fields.indexOf(formula.field)).trim());
  if (units.size === 1) notes.push('Amounts are in ' + (CURRENCY.get([...units][0]) || [...units][0]) + '.');
  else if (units.size > 1) notes.push('Columns use more than one currency; no conversion is applied.');
  if (blank) notes.push('Some cells are blank where a value is missing; the affected total is blank too.');

  done.notes = stableNotes(object.notes, notes);
  return done;
}

/**
 * Phrasing that stays true after an edit: units, totalled fields and blanks, never an
 * amount. Regenerate it from the current object; do not store a figure in it.
 * @returns {{summary: string, notes: string[]}}
 */
export function scenarioNarrative(object) {
  if (!object || typeof object !== 'object') return {summary: '', notes: []};
  const fields = Array.isArray(object?.fields) ? object.fields : [];
  const rows = Array.isArray(object?.rows) ? object.rows : [];
  let totalAt = -1;
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    if (rows[at].cells?.some((cell) => TOTAL_LABEL.test(cell))) {
      totalAt = at;
      break;
    }
  }
  const dataRows = totalAt < 0 ? rows : rows.slice(0, totalAt);
  const totals = totalAt < 0 ? [] : fields.filter((_, at) => {
    const value = cellText(rows[totalAt], at);
    return value.trim() && !TOTAL_LABEL.test(value) && Boolean(parseCellValue(value));
  });
  const units = new Set();
  for (const row of dataRows) {
    fields.forEach((_, at) => {
      const parsed = parseCellValue(cellText(row, at));
      if (parsed && parsed.unit && parsed.unit !== '%') units.add(parsed.unit);
    });
  }
  const blank = (Array.isArray(object?.formulas) ? object.formulas : [])
    .some((formula) => !cellText(rows[formula.row], fields.indexOf(formula.field)).trim());

  const notes = [];
  if (!dataRows.length) notes.push('No rows are in this table yet.');
  else {
    notes.push('Every row is listed with its source.');
    notes.push(totals.length ? 'The total row recalculates ' + list(totals.map(name=>name.replace(/_/g,' '))) + '.' : 'No column is totalled.');
  }
  if (units.size === 1) notes.push('Amounts are in ' + (CURRENCY.get([...units][0]) || [...units][0]) + '.');
  else if (units.size > 1) notes.push('Columns use more than one currency; no conversion is applied.');
  if (blank) notes.push('Blank cells stay blank where an input is missing.');
  return {summary: notes.join(' '), notes};
}