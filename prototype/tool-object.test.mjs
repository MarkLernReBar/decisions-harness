// Focused tests for interactive tool specs and their composition.
//
// The model is scripted here: these checks are about what must hold whatever it says
// (validation, arithmetic, state, gating, revision). The real 4B acceptance run is
// prototype/tool-acceptance.mjs.

import {test} from 'node:test';
import assert from 'node:assert/strict';

import {
  ToolSpecError,
  validateToolSpec,
  evaluateTool,
  applyToolState,
  toolFields,
  toolRows,
  toolSummary,
  formatToolNumber,
  defaultValues
} from './tool-spec.mjs';
import {composeTool} from './tool-object.mjs';
import {validateWorkObject} from './work-object.mjs';
import {rowAnchor} from './view-object.mjs';

function stubCall(script) {
  const calls = [];
  return {
    calls,
    async complete(request, signal) {
      calls.push({request, signal});
      const next = script.shift();
      if (!next) throw new Error('The stub model ran out of scripted replies.');
      if (next instanceof Error) throw next;
      return {content: typeof next === 'string' ? next : JSON.stringify(next), tokens: 1};
    }
  };
}

function input(overrides) {
  return {
    id: 'required',
    label: 'Required hours',
    type: 'number',
    unit: 'h',
    default: 40,
    ...overrides
  };
}

function derived(overrides) {
  return {
    id: 'shortfall',
    label: 'Shortfall',
    unit: 'h',
    decimals: 1,
    formula: 'Required hours minus staffed hours.',
    op: 'sub',
    left: {kind: 'ref', ref: 'required'},
    right: {kind: 'ref', ref: 'staffed'},
    ...overrides
  };
}

function coverageSpec(overrides = {}) {
  return {
    version: 1,
    kind: 'calculator',
    purpose: 'Compare staffed hours with the hours the queue requires.',
    inputs: [input(), input({id: 'staffed', label: 'Staffed hours', default: 33})],
    derived: [
      derived({id: 'coverage', label: 'Coverage', unit: '%', decimals: 1, op: 'pct',
        formula: 'Staffed hours as a share of required hours.',
        left: {kind: 'ref', ref: 'staffed'}, right: {kind: 'ref', ref: 'required'}}),
      derived()
    ],
    ...overrides
  };
}

function checklistSpec(overrides = {}) {
  return {
    version: 1,
    kind: 'checklist',
    purpose: 'Steps to open a new account.',
    items: [
      {id: 'access', label: 'Grant system access', detail: 'Ask the admin.'},
      {id: 'brief', label: 'Send the kickoff brief', detail: ''}
    ],
    checked: {access: true},
    notes: {brief: 'Waiting on the client'},
    ...overrides
  };
}

function rawCalculator(overrides = {}) {
  return {
    mode: 'calculator',
    title: 'Queue coverage planner',
    purpose: 'Compare staffed hours with the hours the queue requires.',
    inputs: [
      {id: 'required', label: 'Required hours', type: 'number', unit: 'h', min: '0', max: '200', step: '1', defaultValue: '40', options: []},
      {id: 'staffed', label: 'Staffed hours', type: 'number', unit: 'h', min: '0', max: '200', step: '1', defaultValue: '33', options: []}
    ],
    derived: [
      {id: 'coverage', label: 'Coverage', unit: '%', decimals: '1', formula: 'Staffed hours as a share of required hours.',
        show: 'true', op: 'pct', leftKind: 'ref', leftRef: 'staffed', leftValue: '', rightKind: 'ref', rightRef: 'required', rightValue: ''},
      {id: 'shortfall', label: 'Shortfall', unit: 'h', decimals: '1', formula: 'Required hours minus staffed hours.',
        show: 'true', op: 'sub', leftKind: 'ref', leftRef: 'required', leftValue: '', rightKind: 'ref', rightRef: 'staffed', rightValue: ''}
    ],
    items: [],
    ...overrides
  };
}

function rawChecklist(overrides = {}) {
  return {
    mode: 'checklist',
    title: 'New account opening',
    purpose: 'Steps to open a new account.',
    inputs: [],
    derived: [],
    items: [
      {id: 'access', label: 'Grant system access', detail: 'Ask the admin.'},
      {id: 'brief', label: 'Send the kickoff brief', detail: ''}
    ],
    ...overrides
  };
}

const request = (prompt, rest = {}) => ({prompt, sources: [], history: [], previous: null, ...rest});

// ---------------------------------------------------------------------------
// Spec validation and arithmetic
// ---------------------------------------------------------------------------

test('a calculator spec validates, is idempotent and derives values from the named inputs', () => {
  const spec = validateToolSpec(coverageSpec());
  assert.deepEqual(validateToolSpec(spec), spec);
  const result = evaluateTool(spec);
  assert.ok(Math.abs(result.derived.find((item) => item.id === 'coverage').value - 82.5) < 1e-9);
  assert.equal(result.derived.find((item) => item.id === 'shortfall').value, 7);
  assert.equal(toolSummary(spec), 'Coverage: 82.5% · Shortfall: 7h');
  assert.deepEqual(toolRows(spec)[0].cells, ['40h', '33h', '82.5%', '7h']);
});

test('the same engine generalizes to changed labels, units and numbers', () => {
  const spec = validateToolSpec({
    version: 1,
    kind: 'calculator',
    purpose: 'Quote margin.',
    inputs: [
      {id: 'price', label: 'Quoted price', type: 'number', unit: '$', min: 0, default: '1250'},
      {id: 'cost', label: 'Delivery cost', type: 'number', unit: '$', min: 0, default: '940'}
    ],
    derived: [
      {id: 'profit', label: 'Gross profit', unit: '$', decimals: 0, formula: 'Quoted price minus delivery cost.', op: 'sub',
        left: {kind: 'ref', ref: 'price'}, right: {kind: 'ref', ref: 'cost'}},
      {id: 'margin', label: 'Margin', unit: '%', decimals: 1, formula: 'Gross profit over quoted price.', op: 'pct',
        left: {kind: 'ref', ref: 'profit'}, right: {kind: 'ref', ref: 'price'}}
    ]
  });
  const result = evaluateTool(spec);
  assert.equal(result.derived.find((item) => item.id === 'profit').value, 310);
  assert.equal(formatToolNumber(result.derived.find((item) => item.id === 'margin').value, '%', 1), '24.8%');
  assert.match(toolSummary(spec), /Gross profit: \$310\.00 · Margin: 24\.8%/);
});

test('a hidden intermediate is computed but not listed or exported', () => {
  const spec = validateToolSpec(coverageSpec({
    derived: [
      derived({id: 'ratio', label: 'Ratio', unit: '', show: false, decimals: 3,
        formula: 'Staffed divided by required.', op: 'div', left: {kind: 'ref', ref: 'staffed'}, right: {kind: 'ref', ref: 'required'}}),
      derived({id: 'percent', label: 'Coverage', unit: '%', decimals: 1,
        formula: 'Ratio as a percentage.', op: 'mul', left: {kind: 'ref', ref: 'ratio'}, right: {kind: 'value', value: 100}})
    ]
  }));
  assert.deepEqual(toolFields(spec), ['Required hours', 'Staffed hours', 'Coverage']);
  assert.ok(Math.abs(evaluateTool(spec).derived.find((item) => item.id === 'percent').value - 82.5) < 1e-9);
});

test('division by zero and non-finite results show an em dash instead of a number', () => {
  const spec = validateToolSpec(coverageSpec({
    inputs: [input(), input({id: 'staffed', label: 'Staffed hours', default: 0})],
    derived: [derived({id: 'ratio', op: 'div', unit: '', formula: 'Required over staffed.',
      left: {kind: 'ref', ref: 'required'}, right: {kind: 'ref', ref: 'staffed'}})]
  }));
  const value = evaluateTool(spec).derived[0].value;
  assert.equal(value, null);
  assert.equal(formatToolNumber(value, '', 2), '—');
});

test('invalid specs are rejected rather than guessed around', () => {
  const bad = [
    ['unknown operation', coverageSpec({derived: [derived({op: 'sqrt'})]})],
    ['unknown reference', coverageSpec({derived: [derived({left: {kind: 'ref', ref: 'missing'}})]})],
    ['range without bounds', coverageSpec({inputs: [input({id: 'h', label: 'Hours', type: 'range', default: 2})], derived: [derived()]})],
    ['duplicate input id', coverageSpec({inputs: [input(), input({id: 'required', label: 'Other hours'})]})],
    ['duplicate visible label', coverageSpec({inputs: [input(), input({id: 'staffed', label: 'Required hours'})]})],
    ['too many inputs', coverageSpec({inputs: [input(), input({id: 'b', label: 'B'}), input({id: 'c', label: 'C'}),
      input({id: 'd', label: 'D'}), input({id: 'e', label: 'E'}), input({id: 'f', label: 'F'}), input({id: 'g', label: 'G'})]})],
    ['unknown top-level key', {...coverageSpec(), script: 'alert(1)'}],
    ['non-finite constant', coverageSpec({derived: [derived({right: {kind: 'value', value: Infinity}})]})],
    ['saved value out of bounds', coverageSpec({
      inputs: [input(), input({id: 'staffed', label: 'Staffed hours', default: 33, max: 200})],
      values: {staffed: 9999}
    })],
    ['saved value of the wrong type', coverageSpec({values: {staffed: '33'}})],
    ['calculator with checklist state', coverageSpec({checked: {}})]
    ,
    ['derived values that feed back into each other', coverageSpec({
      derived: [
        derived({id: 'a', label: 'A', left: {kind: 'ref', ref: 'b'}, right: {kind: 'value', value: 1}}),
        derived({id: 'b', label: 'B', left: {kind: 'ref', ref: 'a'}, right: {kind: 'value', value: 1}})
      ]
    })]
  ];
  for (const [name, spec] of bad) {
    assert.throws(() => validateToolSpec(spec), ToolSpecError, name);
  }
});

test('a select value must be one of its options', () => {
  const spec = validateToolSpec({
    version: 1,
    kind: 'calculator',
    purpose: 'Plan volume.',
    inputs: [
      {id: 'mode', label: 'Channel', type: 'select', unit: '', default: 'email',
        options: [{value: 'email', label: 'Email'}, {value: 'phone', label: 'Phone'}]},
      {id: 'per_hour', label: 'Per hour', type: 'number', unit: '', default: 12}
    ],
    derived: [derived({id: 'per_day', label: 'Per day', unit: '', decimals: 0, formula: 'Per hour times eight.',
      op: 'mul', left: {kind: 'ref', ref: 'per_hour'}, right: {kind: 'value', value: 8}})]
  });
  assert.equal(evaluateTool(spec, {mode: 'phone'}).values.mode, 'phone');
  assert.throws(() => validateToolSpec({...spec, values: {mode: 'carrier-pigeon'}}), /not one of its options/);
});

// ---------------------------------------------------------------------------
// Checklist and saved state
// ---------------------------------------------------------------------------

test('a checklist keeps toggles and notes and exports one row per item', () => {
  const spec = validateToolSpec(checklistSpec());
  assert.equal(toolSummary(spec), '1 of 2 complete');
  assert.deepEqual(toolRows(spec), [
    {cells: ['Grant system access', 'Yes', ''], sources: []},
    {cells: ['Send the kickoff brief', 'No', 'Waiting on the client'], sources: []}
  ]);
  assert.deepEqual(validateToolSpec(spec), spec);
});

test('applyToolState writes edited values into the object and survives a JSON round trip', () => {
  const object = validateWorkObject({
    title: 'Queue coverage planner',
    kind: 'Interactive calculator',
    fields: toolFields(validateToolSpec(coverageSpec())),
    rows: toolRows(validateToolSpec(coverageSpec())),
    blocks: []
  });
  applyToolState(object, coverageSpec({values: {staffed: 36}}));
  assert.equal(object.rows[0].cells[1], '36h');
  assert.equal(object.rows[0].cells[2], '90%');
  assert.match(object.notes[0], /Coverage: 90%/);

  const reloaded = validateWorkObject(JSON.parse(JSON.stringify(object)));
  assert.equal(reloaded.toolSpec.values.staffed, 36);
  assert.deepEqual(reloaded.rows, object.rows);
  assert.equal(reloaded.fields.at(-1), 'Shortfall');
});

test('the shared validator keeps a toolSpec, regenerates its rows and rejects invalid values', () => {
  const spec = validateToolSpec(coverageSpec({values: {staffed: 36}}));
  const raw = {
    title: 'Queue coverage planner',
    kind: 'Interactive calculator',
    fields: toolFields(spec),
    rows: [],
    blocks: [],
    toolSpec: spec
  };
  const object = validateWorkObject(raw);
  assert.equal(object.toolSpec.kind, 'calculator');
  assert.deepEqual(object.rows, toolRows(spec), 'rows come from the checked spec, not the posted rows');
  assert.equal(object.rows[0].cells[1], '36h');
  const reloaded = validateWorkObject(JSON.parse(JSON.stringify(object)));
  assert.deepEqual(reloaded.rows, object.rows);
  assert.equal(reloaded.toolSpec.values.staffed, 36);
  assert.throws(() => validateWorkObject({...raw, toolSpec: {...spec, values: {staffed: '36'}}}), /tool: /);
  assert.throws(() => validateWorkObject({...raw, toolSpec: {...spec, derived: [{...spec.derived[0], op: 'pow'}]}}), /tool: /);
});

// ---------------------------------------------------------------------------
// composeTool: gating, composition, revision, failure
// ---------------------------------------------------------------------------

test('an ordinary question with no tool cue never reaches the model', async () => {
  const call = stubCall([]);
  assert.equal(await composeTool({input: request('Summarise the two options.'), call}), null);
  assert.equal(call.calls.length, 0);
});

test('attached records are never turned into a tool', async () => {
  const call = stubCall([]);
  const input = request('Build a calculator for these hours.', {
    sources: [{id: 's1', title: 'Hours', text: 'site,hours\nA,12'}]
  });
  assert.equal(await composeTool({input, call}), null);
  assert.equal(call.calls.length, 0);
});

test('a follow-up on an existing table is not hijacked into a tool', async () => {
  const call = stubCall([]);
  const previous = validateWorkObject({title: 'Table', kind: 'list', fields: ['Site'], rows: [{cells: ['A'], sources: []}], blocks: []});
  assert.equal(await composeTool({input: request('Make this editable', {previous}), call}), null);
  assert.equal(call.calls.length, 0);
});

test('a calculator request composes a valid WorkObject with a validated toolSpec', async () => {
  const call = stubCall([{mode: 'calculator'}, rawCalculator()]);
  const object = await composeTool({input: request('Build an editable coverage calculator for the support queue.'), call});
  assert.ok(object);
  assert.equal(object.kind, 'Interactive calculator');
  assert.equal(object.toolSpec.kind, 'calculator');
  assert.equal(object.toolSpec.values.staffed, 33);
  assert.deepEqual(object.fields, ['Required hours', 'Staffed hours', 'Coverage', 'Shortfall']);
  assert.deepEqual(object.rows[0].cells, ['40h', '33h', '82.5%', '7h']);
  assert.equal(object.blocks[0].view, 'table');
  assert.doesNotThrow(() => validateWorkObject(object));
  assert.equal(call.calls[0].request.schema.properties.mode.enum.join(','), 'none,calculator,checklist');
  const sent = call.calls[1].request;
  assert.deepEqual(Object.keys(sent.schema.properties), ['title', 'purpose', 'inputs', 'derived']);
  assert.match(sent.messages[0].content, /Never write JavaScript/);
});

test('a checklist request composes toggles and notes, not derived numbers', async () => {
  const call = stubCall([{mode: 'checklist'}, rawChecklist()]);
  const object = await composeTool({input: request('Make an editable onboarding checklist with toggles and a note per step.'), call});
  assert.equal(object.kind, 'Editable checklist');
  assert.deepEqual(object.fields, ['Item', 'Done', 'Note']);
  assert.equal(object.rows.length, 2);
  assert.equal(object.rows[0].cells[1], 'No');
});

test('a tool-shaped prompt the model calls unrelated falls through', async () => {
  const call = stubCall([{mode: 'none'}]);
  assert.equal(await composeTool({input: request('Calculate 15 percent of 240.'), call}), null);
  assert.equal(call.calls.length, 1);
});

test('revising a tool keeps the operator’s values for controls whose ids survive', async () => {
  const prior = validateToolSpec(coverageSpec({values: {required: 42, staffed: 30}}));
  const previous = validateWorkObject({
    title: 'Queue coverage planner',
    kind: 'Interactive calculator',
    fields: toolFields(prior),
    rows: toolRows(prior),
    blocks: []
  });
  previous.toolSpec = prior;
  const call = stubCall([rawCalculator({
    title: 'Queue coverage planner',
    purpose: 'Coverage after adding a target.',
    inputs: [
      ...rawCalculator().inputs,
      {id: 'target', label: 'Target coverage', type: 'number', unit: '%', min: '0', max: '100', step: '1', defaultValue: '95', options: []}
    ]
  })]);
  const object = await composeTool({input: request('Add a target of 95 percent.', {previous}), call});
  assert.equal(object.toolSpec.inputs.length, 3);
  assert.equal(object.toolSpec.values.required, 42);
  assert.equal(object.toolSpec.values.staffed, 30);
  assert.equal(object.toolSpec.values.target, 95);
  assert.match(call.calls[0].request.messages[1].content, /Current tool/);
  assert.equal(call.calls.length, 1, 'a revision does not ask the model to re-decide its kind');
});

test('a revision still runs when ordinary session sources are attached', async () => {
  const prior = validateToolSpec(coverageSpec({values: {required: 40, staffed: 33}}));
  const previous = validateWorkObject({
    title: 'Queue coverage planner', kind: 'Interactive calculator',
    fields: toolFields(prior), rows: toolRows(prior), blocks: []
  });
  previous.toolSpec = prior;
  const call = stubCall([rawCalculator()]);
  const input = request('Add a target coverage input.', {
    previous,
    sources: [{id: 'old-records', title: 'Old export', text: 'site,hours\nA,12'}]
  });
  const object = await composeTool({input, call});
  assert.equal(object.toolSpec.kind, 'calculator');
  assert.ok(!call.calls[0].request.messages[1].content.includes('old-records'));
  assert.ok(!call.calls[0].request.messages[1].content.includes('Old export'));
});

test('a malformed tool is corrected once, then becomes the object', async () => {
  const broken = rawCalculator({derived: [rawCalculator().derived[0], {...rawCalculator().derived[1], rightRef: 'nobody'}]});
  const call = stubCall([{mode: 'calculator'}, broken, rawCalculator()]);
  const object = await composeTool({input: request('Build a coverage calculator.'), call});
  assert.equal(object.toolSpec.kind, 'calculator');
  assert.equal(call.calls.length, 3);
  assert.match(call.calls[2].request.messages.at(-1).content, /not an input or derived value/);
});

test('a tool the model cannot produce fails honestly instead of returning a fake object', async () => {
  const call = stubCall([{mode: 'calculator'}, 'not json', 'still not json']);
  await assert.rejects(
    () => composeTool({input: request('Build a coverage calculator.'), call}),
    /interactive tool could not be built/
  );
});

test('an unreadable mode decision fails instead of guessing a tool', async () => {
  const call = stubCall(['not json']);
  await assert.rejects(() => composeTool({input: request('Build a coverage calculator.'), call}), /readable tool decision/);
});

test('the default values are the ones shown before any edit', () => {
  const spec = validateToolSpec(coverageSpec());
  assert.deepEqual(defaultValues(spec), {required: 40, staffed: 33});
});


test('a sign-off can survive reload only on the same regenerated checklist row', () => {
  const spec = validateToolSpec(checklistSpec());
  const original = validateWorkObject({
    title: 'Kickoff', kind: 'Checklist', fields: toolFields(spec), rows: toolRows(spec),
    viewSpec: {version: 1, kind: 'checklist'}, toolSpec: spec
  });
  const check = {row: 0, at: '2026-12-04T09:00:00Z', anchor: rowAnchor(original, original.rows[0])};
  original.viewState = {version: 1, checks: [check]};
  assert.deepEqual(validateWorkObject(original).viewState.checks, [check]);
  original.toolSpec.items.reverse();
  const changed = validateWorkObject(original);
  assert.ok(changed.rows[0].cells.includes('Send the kickoff brief'));
  assert.deepEqual(changed.viewState.checks, []);
});
