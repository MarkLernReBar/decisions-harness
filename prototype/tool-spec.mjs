// Interactive tool specs for WorkObjects.
//
// A tool is a small, closed data structure: named inputs with defaults, derived
// metrics written as one binary operation over named references, or a checklist of
// toggles and notes. Nothing here evaluates text as code. The model may only produce
// this schema; every arithmetic result is computed here from numbers that passed
// validation, so a cell containing "=A1-B1" is missing input, not a program.
//
// The stored shape is versioned and idempotent: validateToolSpec(validateToolSpec(x))
// equals validateToolSpec(x). Values, checked flags and notes live in the spec so a
// saved object reloads exactly as it was left.

export class ToolSpecError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ToolSpecError';
    this.code = 'INVALID_TOOL_SPEC';
  }
}

export const toolLimits = {
  inputs: 6,
  derived: 6,
  items: 12,
  options: 8,
  id: 32,
  label: 60,
  itemLabel: 80,
  unit: 8,
  formula: 160,
  purpose: 240,
  text: 200,
  note: 500,
  decimals: 6,
  magnitude: 1e12
};

const SPEC_KEYS = new Set(['version', 'kind', 'purpose', 'inputs', 'derived', 'items', 'values', 'checked', 'notes']);
const INPUT_KEYS = new Set(['id', 'label', 'type', 'unit', 'min', 'max', 'step', 'default', 'options']);
const DERIVED_KEYS = new Set(['id', 'label', 'unit', 'decimals', 'formula', 'show', 'op', 'left', 'right']);
const OPERAND_KEYS = new Set(['kind', 'ref', 'value']);
const ITEM_KEYS = new Set(['id', 'label', 'detail']);
const OPTION_KEYS = new Set(['value', 'label']);
const INPUT_TYPES = new Set(['number', 'range', 'text', 'select', 'toggle']);
const OPS = new Set(['add', 'sub', 'mul', 'div', 'min', 'max', 'pct']);
const ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function fail(message) {
  throw new ToolSpecError(message);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rejectUnknown(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(label + ' has an unsupported property “' + key + '”.');
  }
}

function plainText(value, label, max, {allowEmpty = false} = {}) {
  if (typeof value !== 'string') fail(label + ' must be text.');
  if (CONTROL.test(value)) fail(label + ' contains a control character.');
  const text = value.trim();
  if (!text && !allowEmpty) fail(label + ' must not be empty.');
  if (value.length > max) fail(label + ' is longer than ' + max + ' characters.');
  return text;
}

function normaliseId(value, label) {
  if (typeof value !== 'string' || !ID_PATTERN.test(value.trim())) {
    fail(label + ' needs an id of letters, digits, _ or - (1–' + toolLimits.id + ').');
  }
  return value.trim().toLowerCase();
}

function optionalNumber(value, label, {min = -toolLimits.magnitude, max = toolLimits.magnitude} = {}) {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(label + ' must be a finite number.');
  if (value < min || value > max) fail(label + ' is outside the range this tool accepts.');
  return value;
}

function parseNumberText(value, label) {
  if (typeof value !== 'string' || !value.trim()) fail(label + ' must be a number.');
  const number = Number(value);
  if (!Number.isFinite(number)) fail(label + ' must be a finite number.');
  if (Math.abs(number) > toolLimits.magnitude) fail(label + ' is outside the range this tool accepts.');
  return number;
}

function uniqueBy(list, key, label) {
  const seen = new Set();
  for (const item of list) {
    const value = item[key].toLowerCase();
    if (seen.has(value)) fail(label + ' “' + item[key] + '” appears twice.');
    seen.add(value);
  }
}

function assertUniqueLabels(labels) {
  const seen = new Set();
  for (const label of labels) {
    const key = label.toLowerCase();
    if (seen.has(key)) fail('Two controls would both be labelled “' + label + '”.');
    seen.add(key);
  }
}

// ---------------------------------------------------------------------------
// Spec validation
// ---------------------------------------------------------------------------

function normaliseOptions(raw, label) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) fail(label + ' options must be a list.');
  if (raw.length < 1 || raw.length > toolLimits.options) fail(label + ' needs between 1 and ' + toolLimits.options + ' options.');
  const options = raw.map((option, index) => {
    if (!isObject(option)) fail(label + ' option ' + (index + 1) + ' is not an object.');
    rejectUnknown(option, OPTION_KEYS, label + ' option ' + (index + 1));
    return {
      value: plainText(option.value, label + ' option value', toolLimits.label),
      label: plainText(option.label, label + ' option label', toolLimits.label)
    };
  });
  uniqueBy(options, 'value', label + ' option value');
  return options;
}

function normaliseInput(raw, position) {
  const label = 'Input ' + (position + 1);
  if (!isObject(raw)) fail(label + ' is not an object.');
  rejectUnknown(raw, INPUT_KEYS, label);
  const type = raw.type;
  if (!INPUT_TYPES.has(type)) fail(label + ' needs a type of number, range, text, select or toggle.');
  const input = {
    id: normaliseId(raw.id, label),
    label: plainText(raw.label, label + ' label', toolLimits.label),
    type,
    unit: plainText(raw.unit ?? '', label + ' unit', toolLimits.unit, {allowEmpty: true})
  };
  if (type === 'select') {
    input.options = normaliseOptions(raw.options, label);
  } else if (Array.isArray(raw.options) && raw.options.length) {
    fail(label + ' is not a select, so it cannot carry options.');
  }
  if (type === 'number' || type === 'range') {
    const min = optionalNumber(raw.min, label + ' minimum');
    const max = optionalNumber(raw.max, label + ' maximum');
    if (min !== undefined && max !== undefined && min > max) fail(label + ' minimum is above its maximum.');
    const step = optionalNumber(raw.step, label + ' step', {min: 1e-9, max: toolLimits.magnitude});
    if (min !== undefined) input.min = min;
    if (max !== undefined) input.max = max;
    if (step !== undefined) input.step = step;
    if (type === 'range' && (min === undefined || max === undefined)) fail(label + ' is a range, so it needs a minimum and a maximum.');
    if (typeof raw.default === 'string') input.default = parseNumberText(raw.default, label + ' default');
    else input.default = optionalNumber(raw.default, label + ' default');
    if (input.default === undefined) fail(label + ' needs a default.');
    if (min !== undefined && input.default < min) fail(label + ' default is below its minimum.');
    if (max !== undefined && input.default > max) fail(label + ' default is above its maximum.');
  } else if (type === 'toggle') {
    if (typeof raw.default === 'boolean') input.default = raw.default;
    else if (raw.default === 'true' || raw.default === 'false') input.default = raw.default === 'true';
    else fail(label + ' needs a default of true or false.');
  } else {
    if (typeof raw.default !== 'string') fail(label + ' needs a text default (it may be empty).');
    input.default = plainText(raw.default, label + ' default', toolLimits.text, {allowEmpty: true});
  }
  return input;
}

function normaliseOperand(raw, label) {
  if (!isObject(raw)) fail(label + ' is not an operand.');
  rejectUnknown(raw, OPERAND_KEYS, label);
  if (raw.kind === 'ref') {
    return {kind: 'ref', ref: normaliseId(raw.ref, label + ' reference')};
  }
  if (raw.kind === 'value') {
    if (typeof raw.value === 'number') return {kind: 'value', value: optionalNumber(raw.value, label + ' value')};
    if (typeof raw.value === 'string') return {kind: 'value', value: parseNumberText(raw.value, label + ' value')};
    fail(label + ' needs a fixed number.');
  }
  fail(label + ' must be a reference to a named control or a fixed value.');
}

function normaliseDerived(raw, position) {
  const label = 'Derived value ' + (position + 1);
  if (!isObject(raw)) fail(label + ' is not an object.');
  rejectUnknown(raw, DERIVED_KEYS, label);
  if (!OPS.has(raw.op)) fail(label + ' uses an operation this tool does not calculate.');
  const decimals = raw.decimals === undefined ? 2
    : typeof raw.decimals === 'number' && Number.isInteger(raw.decimals) && raw.decimals >= 0 && raw.decimals <= toolLimits.decimals
      ? raw.decimals
      : null;
  if (decimals === null) fail(label + ' needs whole-number decimals from 0 to ' + toolLimits.decimals + '.');
  const show = raw.show === undefined ? true : typeof raw.show === 'boolean' ? raw.show : null;
  if (show === null) fail(label + ' show must be true or false.');
  return {
    id: normaliseId(raw.id, label),
    label: plainText(raw.label, label + ' label', toolLimits.label),
    unit: plainText(raw.unit ?? '', label + ' unit', toolLimits.unit, {allowEmpty: true}),
    decimals,
    formula: plainText(raw.formula, label + ' formula', toolLimits.formula),
    show,
    op: raw.op,
    left: normaliseOperand(raw.left, label + ' left operand'),
    right: normaliseOperand(raw.right, label + ' right operand')
  };
}

function normaliseItem(raw, position) {
  const label = 'Checklist item ' + (position + 1);
  if (!isObject(raw)) fail(label + ' is not an object.');
  rejectUnknown(raw, ITEM_KEYS, label);
  return {
    id: normaliseId(raw.id, label),
    label: plainText(raw.label, label + ' label', toolLimits.itemLabel),
    detail: plainText(raw.detail ?? '', label + ' detail', toolLimits.formula, {allowEmpty: true})
  };
}

function normaliseValues(spec, raw) {
  const values = {};
  if (raw === undefined) return values;
  if (!isObject(raw)) fail('Saved values must be an object.');
  const inputs = new Map(spec.inputs.map((input) => [input.id, input]));
  for (const [key, value] of Object.entries(raw)) {
    const id = key.toLowerCase();
    const input = inputs.get(id);
    if (!input) fail('Saved values name “' + key + '”, which is not an input of this tool.');
    if (input.type === 'number' || input.type === 'range') {
      if (typeof value !== 'number' || !Number.isFinite(value)) fail('Saved value for “' + input.label + '” must be a finite number.');
      if (Math.abs(value) > toolLimits.magnitude) fail('Saved value for “' + input.label + '” is outside the range this tool accepts.');
      if (input.min !== undefined && value < input.min) fail('Saved value for “' + input.label + '” is below its minimum.');
      if (input.max !== undefined && value > input.max) fail('Saved value for “' + input.label + '” is above its maximum.');
      values[id] = value;
    } else if (input.type === 'toggle') {
      if (typeof value !== 'boolean') fail('Saved value for “' + input.label + '” must be true or false.');
      values[id] = value;
    } else if (input.type === 'select') {
      if (typeof value !== 'string' || !input.options.some((option) => option.value === value)) {
        fail('Saved value for “' + input.label + '” is not one of its options.');
      }
      values[id] = value;
    } else {
      if (typeof value !== 'string' || value.length > toolLimits.text) fail('Saved value for “' + input.label + '” must be short text.');
      values[id] = value;
    }
  }
  return values;
}

function normaliseChecklistState(spec, raw, allowed, label) {
  const result = {};
  if (raw === undefined) return result;
  if (!isObject(raw)) fail(label + ' must be an object.');
  const ids = new Set(spec.items.map((item) => item.id));
  for (const [key, value] of Object.entries(raw)) {
    const id = key.toLowerCase();
    if (!ids.has(id)) fail(label + ' name “' + key + '”, which is not an item of this checklist.');
    if (allowed === 'checked' ? typeof value !== 'boolean' : typeof value !== 'string' || CONTROL.test(value) || value.length > toolLimits.note) {
      fail(label + ' for “' + key + '” has the wrong shape.');
    }
    result[id] = value;
  }
  return result;
}

export function validateToolSpec(raw) {
  if (!isObject(raw)) fail('The tool spec must be an object.');
  rejectUnknown(raw, SPEC_KEYS, 'The tool spec');
  if (raw.version !== 1) fail('The tool spec version is not one this page reads.');
  if (raw.kind !== 'calculator' && raw.kind !== 'checklist') fail('The tool kind must be calculator or checklist.');

  const spec = {
    version: 1,
    kind: raw.kind,
    purpose: plainText(raw.purpose ?? '', 'The tool purpose', toolLimits.purpose, {allowEmpty: true}),
    inputs: [],
    derived: [],
    items: []
  };

  if (raw.kind === 'calculator') {
    if (!Array.isArray(raw.inputs) || raw.inputs.length < 1 || raw.inputs.length > toolLimits.inputs) {
      fail('A calculator needs between 1 and ' + toolLimits.inputs + ' named inputs.');
    }
    spec.inputs = raw.inputs.map(normaliseInput);
    uniqueBy(spec.inputs, 'id', 'Input id');
    if (!Array.isArray(raw.derived) || raw.derived.length < 1 || raw.derived.length > toolLimits.derived) {
      fail('A calculator needs between 1 and ' + toolLimits.derived + ' derived values.');
    }
    spec.derived = raw.derived.map(normaliseDerived);
    uniqueBy(spec.derived, 'id', 'Derived id');
    if (raw.items !== undefined && (!Array.isArray(raw.items) || raw.items.length)) fail('A calculator cannot carry checklist items.');
    if (raw.checked !== undefined || raw.notes !== undefined) fail('A calculator cannot carry checklist state.');
    const derivedIds = new Set(spec.derived.map((item) => item.id));
    const reads = new Map();
    for (const derived of spec.derived) {
      const refs = [derived.left, derived.right].filter((operand) => operand.kind === 'ref').map((operand) => operand.ref);
      for (const ref of refs) {
        if (!spec.inputs.some((input) => input.id === ref) && !derivedIds.has(ref)) {
          fail('“' + derived.label + '” reads “' + ref + '”, which is not an input or derived value here.');
        }
      }
      reads.set(derived.id, refs.filter((ref) => derivedIds.has(ref)));
    }
    // A loop would make the display depend on itself; refuse it instead of showing an
    // em dash for a spec that can never settle.
    const settled = new Set();
    const visiting = new Set();
    const visit = (id) => {
      if (settled.has(id)) return;
      if (visiting.has(id)) fail('The derived values feed back into each other, so they cannot be calculated.');
      visiting.add(id);
      for (const ref of reads.get(id) || []) visit(ref);
      visiting.delete(id);
      settled.add(id);
    };
    for (const id of derivedIds) visit(id);
    assertUniqueLabels([...spec.inputs.map((input) => input.label), ...spec.derived.filter((derived) => derived.show).map((derived) => derived.label)]);
    spec.values = normaliseValues(spec, raw.values);
  } else {
    if (raw.inputs !== undefined && (!Array.isArray(raw.inputs) || raw.inputs.length)) fail('A checklist cannot carry calculator inputs.');
    if (raw.derived !== undefined && (!Array.isArray(raw.derived) || raw.derived.length)) fail('A checklist cannot carry derived values.');
    if (!Array.isArray(raw.items) || raw.items.length < 1 || raw.items.length > toolLimits.items) {
      fail('A checklist needs between 1 and ' + toolLimits.items + ' items.');
    }
    spec.items = raw.items.map(normaliseItem);
    uniqueBy(spec.items, 'id', 'Checklist item id');
    assertUniqueLabels(spec.items.map((item) => item.label));
    spec.checked = normaliseChecklistState(spec, raw.checked, 'checked', 'Saved toggles');
    spec.notes = normaliseChecklistState(spec, raw.notes, 'notes', 'Saved notes');
  }
  return spec;
}

// ---------------------------------------------------------------------------
// Values and derivation
// ---------------------------------------------------------------------------

export function defaultValues(spec) {
  const values = {};
  for (const input of spec.inputs) values[input.id] = input.default;
  return values;
}

// Resolves every derived value from the inputs and earlier/other derived values.
// A missing input, a division by zero or a non-finite result is null: the page shows
// an em dash rather than inventing a number.
export function evaluateTool(spec, supplied) {
  const values = {...defaultValues(spec), ...(isObject(spec.values) ? spec.values : {}), ...(isObject(supplied) ? supplied : {})};
  const byId = new Map();
  for (const input of spec.inputs) byId.set(input.id, {input});
  for (const derived of spec.derived) byId.set(derived.id, {derived});
  const cache = new Map();
  const visiting = new Set();

  const number = (id) => {
    const node = byId.get(id);
    if (!node) return null;
    if (node.input) {
      const value = values[node.input.id];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }
    if (cache.has(id)) return cache.get(id);
    if (visiting.has(id)) return null;
    visiting.add(id);
    const left = operand(node.derived.left);
    const right = operand(node.derived.right);
    let result = null;
    if (left !== null && right !== null) {
      switch (node.derived.op) {
        case 'add': result = left + right; break;
        case 'sub': result = left - right; break;
        case 'mul': result = left * right; break;
        case 'div': result = right === 0 ? null : left / right; break;
        case 'pct': result = right === 0 ? null : (left / right) * 100; break;
        case 'min': result = Math.min(left, right); break;
        case 'max': result = Math.max(left, right); break;
        default: result = null;
      }
      if (result !== null && !Number.isFinite(result)) result = null;
    }
    visiting.delete(id);
    cache.set(id, result);
    return result;
  };

  const operand = (value) => {
    if (value.kind === 'value') return value.value;
    return number(value.ref);
  };

  const derived = spec.derived.map((item) => ({
    id: item.id,
    label: item.label,
    unit: item.unit,
    value: number(item.id),
    formula: item.formula
  }));
  return {values, derived};
}

export function formatToolNumber(value, unit = '', decimals = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const money = /^[$€£¥]$/.test(unit);
  const places = money ? 2 : Number.isInteger(decimals) ? decimals : 2;
  const negative = value < 0;
  let body = Math.abs(value).toFixed(places);
  if (!money && body.includes('.')) body = body.replace(/0+$/, '').replace(/\.$/, '');
  const spaced = unit && !money && unit !== '%' && unit.length > 1;
  const suffix = unit && !money ? (spaced ? ' ' : '') + unit : '';
  return (negative ? '-' : '') + (money ? unit : '') + body + suffix;
}

function displayInput(input, value) {
  if (input.type === 'number' || input.type === 'range') {
    return formatToolNumber(value, input.unit, 2);
  }
  if (input.type === 'toggle') return value ? 'Yes' : 'No';
  if (input.type === 'select') {
    const option = input.options.find((candidate) => candidate.value === value);
    return option ? option.label : '';
  }
  return typeof value === 'string' ? value : '';
}

export function toolFields(spec) {
  if (spec.kind === 'checklist') return ['Item', 'Done', 'Note'];
  const sources = spec.inputs.map((input) => input.label);
  const derived = spec.derived.filter((item) => item.show).map((item) => item.label);
  return [...sources, ...derived];
}

export function toolSummary(spec, supplied) {
  if (spec.kind === 'checklist') {
    const done = spec.items.filter((item) => spec.checked[item.id] === true).length;
    return done + ' of ' + spec.items.length + ' complete';
  }
  const result = evaluateTool(spec, supplied);
  const visible = spec.derived.filter((item) => item.show);
  if (!visible.length) return '';
  return visible.map((item) => {
    const value = result.derived.find((candidate) => candidate.id === item.id);
    return item.label + ': ' + formatToolNumber(value.value, item.unit, item.decimals);
  }).join(' · ');
}

export function toolRows(spec, supplied) {
  if (spec.kind === 'checklist') {
    return spec.items.map((item) => ({
      cells: [item.label, spec.checked[item.id] ? 'Yes' : 'No', spec.notes[item.id] || ''],
      sources: []
    }));
  }
  const result = evaluateTool(spec, supplied);
  const cells = spec.inputs.map((input) => displayInput(input, result.values[input.id]));
  for (const item of spec.derived.filter((candidate) => candidate.show)) {
    const value = result.derived.find((candidate) => candidate.id === item.id);
    cells.push(formatToolNumber(value.value, item.unit, item.decimals));
  }
  return [{cells, sources: []}];
}

export function toolColumns(spec) {
  if (spec.kind === 'checklist') {
    return ['Item', 'Done', 'Note'].map((field) => ({field, kind: 'sourced', basis: 'Edited in the interactive checklist.'}));
  }
  return [
    ...spec.inputs.map((input) => ({field: input.label, kind: 'sourced', basis: 'Entered in the interactive tool.'})),
    ...spec.derived.filter((item) => item.show).map((item) => ({field: item.label, kind: 'derived', basis: item.formula}))
  ];
}

// Writes the validated spec and its current values back into the WorkObject. The
// table the workspace exports is derived from the same spec, so a saved object and
// its CSV carry the interactive state rather than the defaults it started with.
export function applyToolState(object, rawSpec) {
  if (!isObject(object)) fail('The object must be an object.');
  const validated = validateToolSpec(rawSpec);
  // Store the values the operator can see, not an empty override map: a reload and
  // its CSV must not silently fall back to defaults after an edit.
  const spec = validated.kind === 'calculator'
    ? {...validated, values: {...defaultValues(validated), ...validated.values}}
    : validated;
  object.toolSpec = spec;
  object.fields = toolFields(spec);
  object.columns = toolColumns(spec);
  object.rows = toolRows(spec);
  object.blocks = [{view: 'table', title: spec.kind === 'checklist' ? 'Checklist for export' : 'Values for export', fields: object.fields.slice()}];
  const summary = toolSummary(spec);
  object.notes = summary ? [summary] : [];
  return object;
}

export function toolObjectKind(spec) {
  return spec.kind === 'checklist' ? 'Editable checklist' : 'Interactive calculator';
}
