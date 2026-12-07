// node --test prototype/allocation-design.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import * as d from './allocation-design.mjs';

const fields = ['Territory', 'Owner', 'Pipeline', 'Quota'];
const roster = (rows, cols = fields) => rows.map((cells) => ({ cells }));
const base = roster([
  ['T1', 'Ana', '$100,000', '$50,000'],
  ['T2', 'Ana', '$80,000', '$40,000'],
  ['T3', 'Ben', '$10,000', '$60,000'],
  ['T4', 'Cy', '$30,000', '$30,000']
]);
const composition = (over = {}) => ({
  version: 1,
  name: 'Balance territories',
  roles: { item: 'Territory', rep: 'Owner', load: 'Pipeline', quota: 'Quota' },
  unit: 'currency',
  objective: 'balance-attainment',
  action: { kind: 'move-unit', writes: 'rep' },
  rationale: '',
  ...over
});
const modelAnswer = (over = {}) => ({
  match: true,
  name: 'Balance territories',
  item: 'Territory',
  rep: 'Owner',
  load: 'Pipeline',
  quota: 'Quota',
  unit: 'currency',
  rationale: 'Pipeline is carried; quota is the target.',
  ...over
});
const stubCall = (answers) => {
  const calls = [];
  return {
    calls,
    complete: async (request) => {
      calls.push(request);
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return { content: typeof next === 'string' ? next : JSON.stringify(next) };
    }
  };
};

test('amounts parse in the declared unit and refuse what the unit cannot express', () => {
  assert.deepEqual(d.parseAmount('$1,200.50', 'currency'), { state: 'ok', value: 1200.5 });
  assert.deepEqual(d.parseAmount('1200', 'currency'), { state: 'ok', value: 1200 });
  assert.deepEqual(d.parseAmount('-$5', 'currency'), { state: 'ok', value: -5 });
  assert.deepEqual(d.parseAmount('  ', 'count'), { state: 'blank' });
  assert.deepEqual(d.parseAmount(undefined, 'count'), { state: 'blank' });
  assert.equal(d.parseAmount('1,2', 'currency').state, 'invalid');
  assert.equal(d.parseAmount('12%', 'currency').state, 'invalid');
  assert.equal(d.parseAmount('TBD', 'currency').state, 'invalid');
  assert.equal(d.parseAmount('$48,000', 'count').state, 'unit-mismatch');
  assert.equal(d.parseAmount('48,000', 'count').value, 48000);
});

test('composition rejects extra authority, duplicate columns, unknown columns and wrong objective', () => {
  assert.throws(() => d.normalizeComposition(composition({ writes: 'Pipeline' })), /unsupported property/);
  assert.throws(() => d.normalizeComposition(composition({ action: { kind: 'move-unit', writes: 'quota' } })), /only move a unit/);
  assert.throws(() => d.normalizeComposition(composition({ objective: 'max-load' })), /balance-attainment/);
  assert.throws(() => d.normalizeComposition(composition({ unit: 'percent' })), /currency or count/);
  assert.throws(() => d.validateComposition(composition({ roles: { item: 'Territory', rep: 'territory', load: 'Pipeline', quota: 'Quota' } }), fields), /cannot be both|appears|same column/);
  assert.throws(() => d.validateComposition(composition({ roles: { item: 'Territory', rep: 'Owner', load: 'Pipeline', quota: 'Target' } }), fields), /not a column/);
  const ok = d.validateComposition(composition({ roles: { item: 'territory', rep: 'OWNER', load: 'pipeline', quota: 'quota' } }), fields);
  assert.deepEqual(ok.roles, { item: 'Territory', rep: 'Owner', load: 'Pipeline', quota: 'Quota' });
});

test('uneven quotas across reps balance against each rep quota share', () => {
  const result = d.analyzeRoster(composition(), fields, base);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.roster.reps, ['Ana', 'Ben', 'Cy']);
  assert.deepEqual(result.roster.totals, { load: 220000, quota: 180000 });
});

test('a blank quota blocks the roster and names the row; nothing is balanced on a guess', () => {
  const rows = base.map((row, i) => (i === 2 ? { cells: ['T3', 'Ben', '$10,000', ''] } : row));
  const result = d.analyzeRoster(composition(), fields, rows);
  assert.equal(result.status, 'blocked');
  assert.equal(result.roster, null);
  assert.match(result.issues[0].message, /Row 3 has no Quota/);
});

test('a blank owner or unit is blocked by row; a blank measure is blocked too', () => {
  const rows = [
    { cells: ['T1', '', '$1', '$1'] },
    { cells: ['', 'Ben', '$1', '$1'] },
    { cells: ['T3', 'Ben', '', '$1'] }
  ];
  const result = d.analyzeRoster(composition(), fields, rows);
  assert.equal(result.status, 'blocked');
  const codes = result.issues.map((issue) => issue.code);
  assert.deepEqual(codes.sort(), ['blank-load', 'blank-owner', 'blank-unit'].sort());
});

test('a non-numeric quota is incompatible, not blank', () => {
  const rows = base.map((row, i) => (i === 0 ? { cells: ['T1', 'Ana', '$100,000', 'TBD'] } : row));
  const result = d.analyzeRoster(composition(), fields, rows);
  assert.equal(result.status, 'incompatible');
  assert.equal(result.issues[0].code, 'bad-quota');
});

test('a money column declared as count is a unit mismatch, and a negative quota is incompatible', () => {
  const countResult = d.analyzeRoster(composition({ unit: 'count' }), fields, base);
  assert.equal(countResult.status, 'incompatible');
  assert.equal(countResult.issues[0].code, 'unit-mismatch');
  const negative = base.map((row, i) => (i === 1 ? { cells: ['T2', 'Ana', '$80,000', '-$40,000'] } : row));
  assert.equal(d.analyzeRoster(composition(), fields, negative).issues[0].code, 'negative-quota');
});

test('a roster whose quotas sum to zero, or that has fewer than two rows, is blocked', () => {
  const zero = roster([['T1', 'Ana', '$1', '$0'], ['T2', 'Ben', '$1', '$0']]);
  assert.equal(d.analyzeRoster(composition(), fields, zero).issues[0].code, 'no-quota');
  assert.equal(d.analyzeRoster(composition(), fields, roster([['T1', 'Ana', '$1', '$5']])).issues[0].code, 'too-few-rows');
});

test('moves conserve total load and quota, and undo and redo restore exact owners', () => {
  const scenario = d.createScenario(d.analyzeRoster(composition(), fields, base).roster);
  const moved = d.moveItem(scenario, 2, 'Ana');
  assert.equal(d.conserved(moved), true);
  assert.deepEqual(d.currentTotals(moved), { load: 220000, quota: 180000 });
  assert.deepEqual(moved.owners, ['Ana', 'Ana', 'Ana', 'Cy']);
  const undone = d.undoMove(moved);
  assert.deepEqual(undone.owners, ['Ana', 'Ana', 'Ben', 'Cy']);
  const redone = d.redoMove(undone);
  assert.deepEqual(redone.owners, moved.owners);
  assert.equal(d.conserved(redone), true);
  assert.equal(d.undoMove(scenario), scenario);
  assert.equal(d.redoMove(scenario), scenario);
});

test('a new move clears the redo history', () => {
  const scenario = d.createScenario(d.analyzeRoster(composition(), fields, base).roster);
  const undone = d.undoMove(d.moveItem(scenario, 2, 'Ana'));
  const next = d.moveItem(undone, 3, 'Ben');
  assert.equal(next.future.length, 0);
});

test('moves refuse an unknown owner, an unknown unit, and a no-op', () => {
  const scenario = d.createScenario(d.analyzeRoster(composition(), fields, base).roster);
  assert.throws(() => d.moveItem(scenario, 0, 'Zed'), /not a rep/);
  assert.throws(() => d.moveItem(scenario, 9, 'Ben'), /not in this roster/);
  assert.throws(() => d.moveItem(scenario, 0, 'Ana'), /already owns/);
});

test('suggestMove reduces imbalance and returns null once the balance cannot improve', () => {
  const scenario = d.createScenario(d.analyzeRoster(composition(), fields, base).roster);
  const suggestion = d.suggestMove(scenario);
  assert.ok(suggestion);
  const after = d.imbalance(d.moveItem(scenario, suggestion.index, suggestion.to));
  assert.ok(after < d.imbalance(scenario));
  assert.ok(Math.abs(after - suggestion.after) < 1e-3);
  const even = roster([['T1', 'Ana', '$10', '$10'], ['T2', 'Ben', '$10', '$10']]);
  assert.equal(d.suggestMove(d.createScenario(d.analyzeRoster(composition(), fields, even).roster)), null);
});

test('repTotals marks reps without quota and reports ratio against the company share', () => {
  const rows = roster([['T1', 'Ana', '$100', '$50'], ['T2', 'Ben', '$1', '$0'], ['T3', 'Cy', '$1', '$50']]);
  const scenario = d.createScenario(d.analyzeRoster(composition(), fields, rows).roster);
  const [ana, ben, cy] = d.repTotals(scenario);
  assert.equal(ana.state, 'over');
  assert.equal(ana.ratio, 2);
  assert.equal(cy.state, 'under');
  assert.equal(ben.state, 'no-target');
  assert.equal(ben.ratio, null);
});

test('a saved definition holds column names and units only, and survives an unseen roster with other owners', () => {
  const definition = d.makeDefinition(composition(), { id: 'tool_1', createdAt: '2026-01-01T00:00:00.000Z' });
  const text = JSON.stringify(definition);
  assert.doesNotMatch(text, /Ana|Ben|Cy|T1|row/);
  const unseen = roster([['A9', 'Dee', '$7', '$9'], ['B2', 'Eli', '$3', '$3']]);
  const result = d.analyzeRoster(definition.composition, fields, unseen);
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.roster.reps, ['Dee', 'Eli']);
});

test('a renamed column needs an explicit remap; the remap is validated and the old names are not guessed', () => {
  const definition = d.makeDefinition(composition(), { id: 'tool_1', createdAt: '' });
  const renamedFields = ['Account', 'Rep', 'Bookings', 'Target'];
  const renamedRows = roster([['A1', 'Ana', '$5', '$5'], ['A2', 'Ben', '$1', '$9']]);
  assert.throws(() => d.analyzeRoster(definition.composition, renamedFields, renamedRows), /not a column/);
  const suggested = d.suggestMapping(definition.composition, renamedFields);
  assert.deepEqual(suggested, { item: '', rep: '', load: '', quota: '' });
  const mapping = { item: 'Account', rep: 'Rep', load: 'Bookings', quota: 'Target' };
  const remapped = d.remapComposition(definition.composition, mapping);
  assert.equal(d.analyzeRoster(remapped, renamedFields, renamedRows).status, 'ok');
  assert.throws(() => d.remapComposition(definition.composition, { ...mapping, quota: '' }), /Choose a column for the quota/);
});

test('sanitizeDefinitions drops invalid, duplicate and unsafe entries and caps the list', () => {
  const good = d.makeDefinition(composition(), { id: 'tool_ok', createdAt: '' });
  const list = d.sanitizeDefinitions([
    good,
    good,
    { id: 'bad id!', composition: composition() },
    { id: 'x', composition: composition({ action: { kind: 'move-unit', writes: 'quota' } }) },
    null,
    'text'
  ]);
  assert.deepEqual(list.map((item) => item.id), ['tool_ok']);
  assert.equal(d.sanitizeDefinitions('nope').length, 0);
});

test('readComposeRequest refuses a demonstration that matches no real row', () => {
  const body = (demonstration) => ({
    request: 'Make me a tool to balance the rest against quota',
    fields,
    rows: base.map((row) => ({ cells: row.cells })),
    demonstration
  });
  assert.throws(() => d.readComposeRequest(body({ item: 'Territory', rep: 'Owner', rowIndex: 0, from: 'Ben', to: 'Cy' })), /owned by “Ana”/);
  assert.throws(() => d.readComposeRequest(body({ item: 'Territory', rep: 'Owner', rowIndex: 9, from: 'Ana', to: 'Ben' })), /not in this roster/);
  assert.throws(() => d.readComposeRequest(body({ item: 'Territory', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Zed' })), /not an owner/);
  assert.throws(() => d.readComposeRequest(body({ item: 'Territory', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ana' })), /different owner/);
  assert.throws(() => d.readComposeRequest(body({ item: 'Nope', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ben' })), /not in this roster/);
  const ok = d.readComposeRequest(body({ item: 'Territory', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ben' }));
  assert.deepEqual(ok.demonstration, { item: 'Territory', rep: 'Owner', rowIndex: 0, unit: 'T1', from: 'Ana', to: 'Ben', example: { Territory: 'T1', Owner: 'Ana', Pipeline: '$100,000', Quota: '$50,000' } });
});

test('composeAllocation grounds the proposal in the demonstrated move and fixes the unit and owner columns', async () => {
  const call = stubCall([modelAnswer()]);
  const result = await d.composeAllocation({
    input: { request: 'Make me a tool to balance the rest against quota', fields, rows: base.map((r) => ({ cells: r.cells })), demonstration: { item: 'Territory', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ben' } },
    call
  });
  assert.equal(result.composition.roles.item, 'Territory');
  assert.equal(result.composition.roles.rep, 'Owner');
  assert.deepEqual(result.composition.action, { kind: 'move-unit', writes: 'rep' });
  assert.equal(result.check.status, 'ok');
  const schema = call.calls[0].schema;
  assert.deepEqual(schema.properties.item.enum, ['Territory']);
  assert.deepEqual(schema.properties.rep.enum, ['Owner']);
  assert.deepEqual(schema.properties.load.enum, fields);
  const prompt = JSON.parse(call.calls[0].messages[1].content);
  assert.equal(prompt.demonstratedMove.from, 'Ana');
  assert.equal(prompt.demonstratedMove.to, 'Ben');
  assert.equal(prompt.demonstratedMove.row.Territory, 'T1');
});

test('a proposed measure that is not an amount in the demonstrated row is repaired once, then refused', async () => {
  const badRows = base.map((r) => ({ cells: r.cells.slice() }));
  badRows[0].cells[2] = 'n/a';
  const input = { request: 'balance quota', fields, rows: badRows, demonstration: { item: 'Territory', rep: 'Owner', rowIndex: 0, from: 'Ana', to: 'Ben' } };
  const repaired = stubCall([modelAnswer({ load: 'Territory' }), modelAnswer()]);
  await assert.rejects(d.composeAllocation({ input, call: repaired }), /cannot be the|not a currency|item|demonstrated/);
  // A non-numeric measure in the demonstrated row is caught even when the roster as a whole is fine.
  const nonNumeric = stubCall([modelAnswer(), modelAnswer()]);
  await assert.rejects(d.composeAllocation({ input: { ...input, rows: badRows }, call: nonNumeric }), /not a currency amount/);
});

test('a repaired composition is accepted when the second answer is valid', async () => {
  const call = stubCall([modelAnswer({ quota: 'Owner' }), modelAnswer()]);
  const result = await d.composeAllocation({ input: { request: 'balance against quota', fields, rows: base }, call });
  assert.equal(result.composition.roles.quota, 'Quota');
  assert.equal(call.calls.length, 2);
  assert.match(call.calls[1].messages.at(-1).content, /rejected/);
});

test('a model refusal, invalid JSON, or missing model is an error, never a fake tool', async () => {
  await assert.rejects(d.composeAllocation({ input: { request: 'x', fields, rows: base }, call: stubCall([modelAnswer({ match: false, rationale: 'No owner column.' })]) }), (error) => error.code === 'no-match' && /No owner column/.test(error.message));
  await assert.rejects(d.composeAllocation({ input: { request: 'x', fields, rows: base }, call: stubCall(['not json', 'still not']) }), (error) => error.code === 'bad-json');
  await assert.rejects(d.composeAllocation({ input: { request: 'x', fields, rows: base }, call: null }), (error) => error.status === 503);
});

test('a roster with fewer than four columns is refused before any model call', async () => {
  const call = stubCall([modelAnswer()]);
  await assert.rejects(d.composeAllocation({ input: { request: 'x', fields: ['A', 'B', 'C'], rows: [{ cells: ['1', '2', '3'] }, { cells: ['4', '5', '6'] }] }, call }), /at least four columns/);
  assert.equal(call.calls.length, 0);
});

test('readComposeRequest bounds the body and rejects non-scalar cells', () => {
  assert.throws(() => d.readComposeRequest({ request: '', fields, rows: [] }), /Describe the tool/);
  assert.throws(() => d.readComposeRequest({ request: 'x', fields, rows: [{ cells: [{ nested: 1 }] }] }), /not a value/);
  assert.throws(() => d.readComposeRequest({ request: 'x', fields: ['A', 'a'], rows: [] }), /appears twice/);
});
