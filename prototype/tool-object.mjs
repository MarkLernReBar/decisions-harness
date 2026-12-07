// Composes an interactive tool object for an operator request.
//
// composeTool is a gate, one short mode decision, then one constrained composition
// call. It returns null for any request that is not asking for a small interactive
// tool, so the existing specialised views, record tables and plain answers keep their
// routes. When it does answer, the model produces only the closed tool schema from
// tool-spec.mjs; every number shown to the operator is derived there.
//
// Deliberate limits, stated so a later integration does not have to guess:
//   * A new request with attached records is never turned into a tool. Record work
//     belongs to the existing table/skill paths.
//   * A revision of an existing tool ignores attached session sources: the selected
//     tool and its current values are the context, never stale records.
//   * A follow-up on an existing non-tool object is never turned into a tool.
//   * A revision keeps the values of controls whose ids survive.
//   * Calculator inputs are 1–6, derived metrics 1–6, checklist items 1–12.

import {validateWorkObject} from './work-object.mjs';
import {
  ToolSpecError,
  validateToolSpec,
  applyToolState,
  toolObjectKind,
  toolFields,
  toolRows,
  toolLimits
} from './tool-spec.mjs';

export {validateToolSpec, toolLimits, ToolSpecError};

const text = {type: 'string'};
const list = (items) => ({type: 'array', items});
const record = (properties) => ({type: 'object', properties, required: Object.keys(properties), additionalProperties: false});
const oneOf = (...values) => ({type: 'string', enum: values});

const modeSchema = record({mode: oneOf('none', 'calculator', 'checklist')});

const inputSchema = record({
  id: text,
  label: text,
  type: oneOf('number', 'range', 'text', 'select', 'toggle'),
  unit: text,
  min: text,
  max: text,
  step: text,
  defaultValue: text,
  options: list(record({value: text, label: text}))
});

const derivedSchema = record({
  id: text,
  label: text,
  unit: text,
  decimals: text,
  formula: text,
  show: oneOf('true', 'false'),
  op: oneOf('add', 'sub', 'mul', 'div', 'min', 'max', 'pct'),
  leftKind: oneOf('ref', 'value'),
  leftRef: text,
  leftValue: text,
  rightKind: oneOf('ref', 'value'),
  rightRef: text,
  rightValue: text
});

const calculatorSchema = record({
  title: text,
  purpose: text,
  inputs: list(inputSchema),
  derived: list(derivedSchema)
});

const checklistSchema = record({
  title: text,
  purpose: text,
  items: list(record({id: text, label: text, detail: text}))
});

const common = `You design one small interactive tool for an operator. Return only the requested JSON fields. Never write JavaScript, spreadsheet formulas or expressions as code: each derived value is ONE binary operation over two named references or fixed numbers, and the application computes it.
Calculator: editable named inputs and computed results.
Checklist: editable steps, each with a toggle and a note.
Not a tool: an ordinary question, an explanation, a memo, a summary, a table of supplied records, a saved-skill run, a plan, or anything that is not a small interactive tool.`;

const calculatorInstructions = `${common}
- Use 2 to 6 inputs with short labels in the operator's own words, not snake_case. Give every input a sensible default taken from the request; if none is stated use a neutral value. Never invent business facts.
- type is number, range, text, select or toggle. A range also needs min and max. A select needs options. min, max, step and defaultValue are text; leave them empty when not needed. A toggle default is "true" or "false".
- unit is display only, e.g. "$", "%", "h", "FTE". A percentage input is entered in percent points (20, not 0.2); divide it by 100 when a formula needs a ratio. To show a ratio as a percentage use op pct, which divides left by right and multiplies by 100; never multiply by 100 by hand.
- Every derived value needs a one-sentence formula in normal words (like "Staffed hours divided by required hours, times one hundred."), a unit, decimals 0-6, and one op add/sub/mul/div/min/max/pct. Each operand is either a ref (an input id or another derived id) or a fixed value. Use show "false" for an intermediate step that a later formula reads; show only metrics the request asked for or plainly implied.
- The formula is shown to the operator as the basis. Never write op names, function names or code in it.
- Do not add guard metrics, hidden defaults or extra inputs the request did not imply. Division by zero shows an em dash, so never invent a workaround for it.`;

const checklistInstructions = `${common}
- Use 3 to 8 items with short labels in the operator's words. detail is one short sentence or empty.
- Do not invent names, companies, people, prices, dates or records.`;

const modeInstructions = `${common}
Return mode only. Choose calculator when the operator wants editable named inputs with computed results. Choose checklist when they want editable steps with toggles and notes. Choose none for every other request, including arithmetic that can be answered in a sentence.`;

// Generic vocabulary for a small interactive tool, not a fixture phrase. A miss only
// skips the mode call for an uncued prompt; a hit never decides the result.
const toolCue = /\b(calculator|calculate|compute|estimator|estimate|roi|return on investment|coverage|conversion|break[- ]?even|margin|unit economics|checklist|check list|to-?do|toggles?|editable|interactive|what[- ]?if|scorecard|tracker)\b/i;

function numberOrUndefined(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

function valueOrNaN(value) {
  return typeof value === 'string' && value.trim() ? Number(value) : NaN;
}

// The model sends one flat record per control; this turns it into the canonical
// spec shape that validateToolSpec checks and tool-spec.mjs evaluates.
function candidate(kind, raw, prior) {
  const inputs = kind === 'calculator' ? raw.inputs.map((input) => ({
    id: input.id,
    label: input.label,
    type: input.type,
    unit: input.unit,
    default: input.defaultValue,
    min: numberOrUndefined(input.min),
    max: numberOrUndefined(input.max),
    step: numberOrUndefined(input.step),
    options: input.options.map((option) => ({value: option.value, label: option.label}))
  })) : [];
  const derived = kind === 'calculator' ? raw.derived.map((item) => ({
    id: item.id,
    label: item.label,
    unit: item.unit,
    decimals: item.decimals === '' ? 2 : Number(item.decimals),
    formula: item.formula,
    show: item.show !== 'false',
    op: item.op,
    left: item.leftKind === 'value' ? {kind: 'value', value: valueOrNaN(item.leftValue)} : {kind: 'ref', ref: item.leftRef},
    right: item.rightKind === 'value' ? {kind: 'value', value: valueOrNaN(item.rightValue)} : {kind: 'ref', ref: item.rightRef}
  })) : [];
  const items = kind === 'checklist' ? raw.items.map((item) => ({id: item.id, label: item.label, detail: item.detail})) : [];
  const ids = new Set([...inputs.map((input) => String(input.id).toLowerCase()), ...items.map((item) => String(item.id).toLowerCase())]);
  const carry = (source) => Object.fromEntries(Object.entries(prior?.[source] || {})
    .filter(([key]) => ids.has(key.toLowerCase()))
    .map(([key, entry]) => [key, entry]));
  return {
    title: raw.title,
    spec: {
      version: 1,
      kind,
      purpose: raw.purpose,
      inputs,
      derived,
      items,
      ...(kind === 'calculator' ? {values: carry('values')} : {checked: carry('checked'), notes: carry('notes')})
    }
  };
}

function build(kind, raw, prior) {
  const {title, spec} = candidate(kind, raw, prior);
  let normalised;
  try {
    normalised = validateToolSpec(spec);
  } catch (error) {
    // A carried number can stop fitting after the operator changes an input's type
    // or bounds. The new schema is still usable; only the stale value is dropped.
    if (!/Saved value/.test(error.message)) throw error;
    normalised = validateToolSpec({
      ...spec,
      values: undefined,
      checked: kind === 'checklist' ? {} : undefined,
      notes: kind === 'checklist' ? {} : undefined
    });
  }
  const object = validateWorkObject({
    title,
    kind: toolObjectKind(normalised),
    fields: toolFields(normalised),
    rows: toolRows(normalised),
    blocks: []
  });
  return applyToolState(object, normalised);
}

function describe(error) {
  return error instanceof ToolSpecError || error?.name === 'WorkInputError'
    ? error.message
    : error?.message || 'The tool did not match the page’s controls.';
}

async function decideMode({input, call, signal}) {
  const response = await call.complete({
    messages: [
      {role: 'system', content: modeInstructions},
      {role: 'user', content: 'Request: ' + input.prompt}
    ],
    schema: modeSchema,
    maxTokens: 12
  }, signal);
  let parsed;
  try {
    parsed = JSON.parse(response.content);
  } catch {
    throw new Error('The model did not return a readable tool decision.');
  }
  if (parsed?.mode === 'none') return null;
  if (parsed?.mode !== 'calculator' && parsed?.mode !== 'checklist') {
    throw new Error('The model chose a tool kind this page cannot draw.');
  }
  return parsed.mode;
}

function composeMessages(kind, input, prior) {
  return [
    {role: 'system', content: kind === 'calculator' ? calculatorInstructions : checklistInstructions},
    {role: 'user', content: 'Task: ' + input.prompt +
      (prior ? '\n\nCurrent tool (keep ids and the operator’s values unless the request changes them):\n' + JSON.stringify(prior) : '')}
  ];
}

async function compose(kind, {input, call, emit, signal}, prior) {
  const messages = composeMessages(kind, input, prior);
  const schema = kind === 'calculator' ? calculatorSchema : checklistSchema;
  let last = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await call.complete({messages, schema, maxTokens: 1400}, signal);
    let raw;
    try {
      raw = JSON.parse(response.content);
    } catch {
      last = new Error('The model did not return readable tool fields.');
      messages.push({role: 'user', content: 'Return the JSON object only, in the given shape.'});
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      last = new Error('The model did not return a tool object.');
      continue;
    }
    try {
      const object = build(kind, raw, prior);
      if (emit) emit({type: 'status', message: 'Checked the generated controls.'});
      return object;
    } catch (error) {
      last = error;
      messages.push({role: 'user', content: 'Correct the tool using the same shape. ' + describe(error)});
    }
  }
  throw new Error('The interactive tool could not be built: ' + describe(last));
}

export async function composeTool({input, call, emit, signal}) {
  if (!input || typeof input.prompt !== 'string') return null;
  const prior = input.previous?.toolSpec ? validateToolSpec(input.previous.toolSpec) : null;
  // Turning an existing table, memo or metrics view into a tool would hijack a data
  // follow-up. Only an object that is already a tool is eligible for revision.
  if (input.previous && !prior) return null;
  // Record work stays with the table, skill and evidence routes. A revision of a tool
  // ignores saved session sources: its context is the selected tool, not old records.
  if (Array.isArray(input.sources) && input.sources.length && !prior) return null;
  if (!prior && !toolCue.test(input.prompt)) return null;
  if (typeof call?.complete !== 'function') throw new Error('This workspace has no model to shape an interactive tool.');

  if (emit) emit({type: 'status', message: prior ? 'Revising the interactive tool…' : 'Shaping an interactive tool…'});
  if (prior) return compose(prior.kind, {input, call, emit, signal}, prior);
  const kind = await decideMode({input, call, signal});
  if (!kind) return null;
  return compose(kind, {input, call, emit, signal}, null);
}
