// Formula recalculation for WorkObjects.
//
// A formula is declared on the object itself, never in a cell:
//   {row, field, op: 'difference' | 'sum', refs: [{row, field}]}
// Rows are zero-based; fields are exact names from object.fields. Recalculation is
// plain arithmetic over parsed cell text — nothing here evaluates JavaScript, so a
// cell containing "=A1-B1" is a missing input, not a program.
//
// The module is pure: recalculate() clones the object, writes the computed values into
// the clone's formula cells, and leaves every other value untouched.

const OPS = new Set(['difference', 'sum']);
const NUMBER_BODY = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+';
// Leading sign, currency symbol, optional sign after the symbol, number, percent.
const CELL_PATTERN = new RegExp(
  '^([+-])?\\s*([$€£¥])?\\s*([+-])?\\s*(' + NUMBER_BODY + ')\\s*(%)?$'
);

export class CalculationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CalculationError';
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return {name: this.name, code: this.code, message: this.message, details: this.details};
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneObject(value) {
  if (typeof globalThis.structuredClone === 'function') return globalThis.structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

// Parses only the numeric shapes the contract allows: plain decimal, thousands
// separators, a leading currency symbol, or a percent suffix. Anything else is a
// missing input rather than a guess.
export function parseCellValue(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/\u00a0/g, ' ').trim();
  if (!text) return null;
  const match = CELL_PATTERN.exec(text);
  if (!match) return null;
  const [, firstSign = '', symbol = '', secondSign = '', body, percent = ''] = match;
  if (symbol && percent) return null;
  if (firstSign && secondSign && firstSign !== secondSign) return null;
  const sign = secondSign || firstSign;
  const number = Number(body.replace(/,/g, ''));
  if (!Number.isFinite(number)) return null;
  const fraction = body.includes('.') ? body.split('.')[1].length : 0;
  return {
    value: sign === '-' ? -number : number,
    unit: symbol || (percent ? '%' : ''),
    decimals: fraction
  };
}

// Computed cells keep the unit and are rounded the way the unit is normally read:
// money to cents, percentages and plain numbers to the inputs' precision.
function formatResult(value, unit, decimals) {
  if (!Number.isFinite(value)) return '';
  const negative = value < 0;
  const magnitude = Math.abs(value);
  const money = Boolean(unit) && unit !== '%';
  let digits;
  if (money) {
    const cents = Math.round(magnitude * 100) / 100;
    digits = Number.isInteger(cents) ? String(cents) : cents.toFixed(2);
  } else {
    const places = Math.min(6, Math.max(0, decimals));
    digits = places === 0
      ? String(Math.round(magnitude))
      : magnitude.toFixed(places).replace(/0+$/, '').replace(/\.$/, '');
    if (!digits) digits = '0';
  }
  if (unit === '%') return (negative ? '-' : '') + digits + '%';
  return (negative ? '-' : '') + (unit || '') + digits;
}

function cellKey(row, field) {
  return row + '\u0000' + field;
}

function invalidFormula(message, details) {
  return new CalculationError('INVALID_FORMULA', message, details);
}

function invalidRef(message, details) {
  return new CalculationError('INVALID_REF', message, details);
}

function readCell(object, fieldIndex, row, field) {
  const record = object.rows[row];
  const index = fieldIndex.get(field);
  if (!record || !Array.isArray(record.cells) || index === undefined) return '';
  const value = record.cells[index];
  return typeof value === 'string' ? value : '';
}

function writeCell(object, fieldIndex, row, field, text) {
  const record = object.rows[row];
  if (!record) return;
  if (!Array.isArray(record.cells)) record.cells = [];
  const index = fieldIndex.get(field);
  while (record.cells.length < index) record.cells.push('');
  record.cells[index] = text;
}

function describeKey(key) {
  const [row, field] = key.split('\u0000');
  return 'row ' + (Number(row) + 1) + ' · ' + field;
}

// Returns a clone of the object with every formula cell recalculated. Validation is
// strict: a formula that points at a nonexistent row or field, repeats a target, or
// feeds back into itself rejects the whole pass with a structured error rather than
// leaving a half-computed object.
export function recalculate(object) {
  if (!isObject(object) || !Array.isArray(object.rows)) {
    throw new CalculationError('INVALID_OBJECT', 'recalculate needs a work object with rows.');
  }
  const formulas = object.formulas;
  // No formulas means nothing is derived: the object is returned unchanged (as a clone).
  if (formulas === undefined || formulas === null) return cloneObject(object);
  if (!Array.isArray(formulas)) throw invalidFormula('formulas must be a list.');
  if (!formulas.length) return cloneObject(object);
  if (!Array.isArray(object.fields)) {
    throw new CalculationError('INVALID_OBJECT', 'A work object with formulas needs a field list.');
  }

  const fieldIndex = new Map();
  const ambiguous = new Set();
  object.fields.forEach((field, index) => {
    if (typeof field !== 'string') return;
    if (fieldIndex.has(field)) ambiguous.add(field);
    else fieldIndex.set(field, index);
  });

  const resolveField = (name, context) => {
    if (typeof name !== 'string' || !fieldIndex.has(name)) {
      throw invalidRef('Formula ' + context + ' names a field that is not in this object.', {field: name});
    }
    if (ambiguous.has(name)) {
      throw invalidRef('Formula ' + context + ' reads “' + name + '”, which is defined twice.', {field: name});
    }
    return name;
  };

  const rowCount = object.rows.length;
  const byCell = new Map();

  formulas.forEach((formula, position) => {
    const label = position + 1;
    if (!isObject(formula)) throw invalidFormula('Formula ' + label + ' is not an object.', {index: position});
    if (!Number.isInteger(formula.row) || formula.row < 0 || formula.row >= rowCount) {
      throw invalidRef('Formula ' + label + ' points at a row that is not in the object.', {
        index: position, row: formula.row
      });
    }
    const target = resolveField(formula.field, label);
    if (!OPS.has(formula.op)) {
      throw invalidFormula('Formula ' + label + ' uses an unsupported operation.', {
        index: position, op: formula.op
      });
    }
    if (!Array.isArray(formula.refs) || formula.refs.length === 0) {
      throw invalidFormula('Formula ' + label + ' has no inputs.', {index: position});
    }
    if (formula.op === 'difference' && formula.refs.length !== 2) {
      throw invalidFormula('Formula ' + label + ' is a difference, so it needs exactly two inputs.', {
        index: position, refs: formula.refs.length
      });
    }
    for (const ref of formula.refs) {
      if (!isObject(ref)) throw invalidRef('Formula ' + label + ' has an input that is not a cell reference.', {index: position});
      if (!Number.isInteger(ref.row) || ref.row < 0 || ref.row >= rowCount) {
        throw invalidRef('Formula ' + label + ' reads a row that is not in the object.', {
          index: position, row: ref.row
        });
      }
      resolveField(ref.field, label);
    }
    const key = cellKey(formula.row, target);
    if (byCell.has(key)) {
      throw invalidFormula('“' + target + '” has two formulas in row ' + (formula.row + 1) + '.', {
        index: position, row: formula.row, field: target
      });
    }
    byCell.set(key, {formula, target});
  });

  const clone = cloneObject(object);
  const cache = new Map();
  const state = new Map();
  const path = [];

  const evaluate = (key) => {
    if (cache.has(key)) return cache.get(key);
    if (state.get(key) === 'visiting') {
      const start = path.indexOf(key);
      const chain = (start < 0 ? path : path.slice(start)).concat(key);
      const names = chain.map(describeKey);
      throw new CalculationError(
        'CYCLE',
        'The formulas feed back into each other: ' + names.join(' → ') + '.',
        {path: chain.map((item) => {
          const [row, field] = item.split('\u0000');
          return {row: Number(row), field};
        })}
      );
    }

    const entry = byCell.get(key);
    const {formula, target} = entry;
    state.set(key, 'visiting');
    path.push(key);

    const values = [];
    const units = new Set();
    let decimals = 0;
    let missing = false;
    // Every input is visited, even after one turns out to be missing, so a cycle
    // hidden behind a blank cell is still reported.
    for (const ref of formula.refs) {
      const refKey = cellKey(ref.row, ref.field);
      const text = byCell.has(refKey) ? evaluate(refKey) : readCell(object, fieldIndex, ref.row, ref.field);
      const parsed = parseCellValue(text);
      if (!parsed) {
        missing = true;
        continue;
      }
      values.push(parsed.value);
      units.add(parsed.unit);
      decimals = Math.max(decimals, parsed.decimals);
    }

    let text = '';
    if (!missing && units.size === 1) {
      const value = formula.op === 'difference'
        ? values[0] - values[1]
        : values.reduce((total, item) => total + item, 0);
      text = formatResult(value, [...units][0], decimals);
    }

    path.pop();
    state.set(key, 'settled');
    cache.set(key, text);
    writeCell(clone, fieldIndex, formula.row, target, text);
    return text;
  };

  for (const key of byCell.keys()) evaluate(key);
  return clone;
}

// ---------------------------------------------------------------------------
// Optional recognition of model-written derived text.
//
// recalculate() never invents formulas: an object without `formulas` is returned
// unchanged, so existing derived prose cannot pretend to recalculate. A caller may
// explicitly ask this helper for formulas, and it only proposes one when the field
// names state both the operation and the direction. Directions are never inferred
// from the numbers.
// ---------------------------------------------------------------------------

const OP_WORD = /\b(variance|difference)\b/i;
const BASE_WORD = /\b(plan|planned|planning|budget|budgeted|target|targeted|forecast|forecasted|baseline|base)\b/i;
const COMPARISON_WORD = /\b(revised|actual|scenario|current|latest|updated)\b/i;

export function recogniseFormulas(object) {
  if (!isObject(object) || !Array.isArray(object.fields) || !Array.isArray(object.rows)) return [];
  const indexOf = new Map();
  const duplicated = new Set();
  object.fields.forEach((field, index) => {
    if (typeof field !== 'string') return;
    if (indexOf.has(field)) duplicated.add(field);
    else indexOf.set(field, index);
  });
  const fields = [...indexOf.keys()].filter((field) => !duplicated.has(field));
  const claimed = new Set(
    (Array.isArray(object.formulas) ? object.formulas : [])
      .filter((formula) => isObject(formula) && typeof formula.field === 'string')
      .map((formula) => formula.field)
  );

  const formulas = [];
  for (const target of fields) {
    if (!OP_WORD.test(target) || claimed.has(target)) continue;
    const operands = fields.filter((field) => field !== target && !OP_WORD.test(field));
    const bases = operands.filter((field) => BASE_WORD.test(field) && !COMPARISON_WORD.test(field));
    const comparisons = operands.filter((field) => COMPARISON_WORD.test(field) && !BASE_WORD.test(field));
    // Two plans or two scenarios leave the direction ambiguous; do not guess.
    if (bases.length !== 1 || comparisons.length !== 1) continue;
    const base = bases[0];
    const comparison = comparisons[0];
    const baseIndex = indexOf.get(base);
    const comparisonIndex = indexOf.get(comparison);

    let added = false;
    object.rows.forEach((row, rowIndex) => {
      const cells = Array.isArray(row?.cells) ? row.cells : [];
      const left = parseCellValue(cells[baseIndex]);
      const right = parseCellValue(cells[comparisonIndex]);
      // Recognition is grounded in real numeric inputs; blank or prose rows stay blank.
      if (!left || !right) return;
      formulas.push({
        row: rowIndex,
        field: target,
        op: 'difference',
        refs: [{row: rowIndex, field: base}, {row: rowIndex, field: comparison}]
      });
      added = true;
    });
    if (added) claimed.add(target);
  }
  return formulas;
}
// Include the assumption in portable scenarios. Keep ordinary object exports intact.
export function scenarioForExport(object) {
  if (!object.periodShift) return object;
  const {periodField, planField, scenarioField, mode, offset}=object.periodShift;
  const periodIndex=object.fields.indexOf(periodField);
  const periods=object.rows.map(row=>row.cells[periodIndex]).filter(v=>v && !/^total/i.test(v));
  const gap=object.formulas.find(f=>f.op==='difference')?.field;
  const numeric=new Set([planField,scenarioField,gap]);
  const values=object.rows.flatMap(row=>row.cells.filter((_,i)=>numeric.has(object.fields[i])));
  const explicit=object.notes.join(' ').match(/\b(?:USD|EUR|GBP|JPY)\b/i)?.[0]?.toUpperCase();
  const units=[...new Set(values.map(parseCellValue).filter(Boolean).map(v=>v.unit).filter(Boolean))];
  const symbols={USD:'$',EUR:'€',GBP:'£',JPY:'¥'};
  const consistent=units.length<=1 && (!explicit || !units.length || symbols[explicit]===units[0]);
  const unit=consistent ? explicit || units[0] || '' : '';
  const fields=object.fields.map(f=>numeric.has(f) && unit && !f.toUpperCase().includes(unit) ? f+' ('+unit+')' : f);
  const delay=offset===0?'No delay':offset+(offset===1?' month later':' months later');
  const supplied=Number.isInteger(object.periodShift.observedOffset) && offset===object.periodShift.observedOffset;
  const assumption=mode==='custom'?'Custom monthly amounts':supplied?'As supplied — '+delay:delay;
  const scope=periods.length?periods[0]+'–'+periods.at(-1):'';
  return {...object,fields:[...fields,'Delay vs signed plan','Reporting period','Scenario notes'],
    rows:object.rows.map((row,index)=>({...row,cells:[
      ...row.cells.map((value,i)=>consistent && numeric.has(object.fields[i]) ? String(parseCellValue(value)?.value ?? value) : value),
      ...(index===object.rows.length-1 ? [assumption,scope,object.notes.join(' ')] : ['','',''])
    ]}))};
}
