// Balance-against-quota tools for an open work object.
//
// A person asks for a tool in ordinary words. A local model proposes which named columns
// play four roles in the roster: the unit that moves, its current owner, the measure it
// carries, and its quota. The model answers with a closed JSON object whose column names
// come from an enum built from the roster, so it cannot name a column that is not there.
//
// This module then checks the proposal against the cells that are actually present:
// every role resolves to one column, the four roles use four different columns, values
// parse in the declared unit, and a blank or non-numeric cell is reported by row rather
// than guessed at. Moves are arithmetic on those checked numbers. The only field a move
// writes is the owner of one unit inside a scenario copy. Nothing here writes to a source
// record or to a CRM, and a saved definition holds column names and units only, never row
// positions, owner names or record ids from the roster it was made on.

export class AllocationError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'AllocationError';
    this.code = code;
    this.status = status || 422;
  }
}

export const limits = Object.freeze({
  request: 500,
  fields: 60,
  fieldName: 120,
  rows: 500,
  cell: 200,
  sampleRows: 12,
  name: 80,
  rationale: 300,
  definitions: 20,
  issues: 8,
  maxTokens: 320,
  minFields: 4,
  minRows: 2
});

export const roles = Object.freeze(['item', 'rep', 'load', 'quota']);
export const units = Object.freeze(['currency', 'count']);
export const objective = 'balance-attainment';
const COMPOSITION_KEYS = new Set(['version', 'name', 'roles', 'unit', 'objective', 'rationale', 'action']);
// The only thing a tool may do is move a unit to another owner: it writes the owner role
// and nothing else. Stored with the composition so a saved tool shows its authority.
export const action = Object.freeze({ kind: 'move-unit', writes: 'rep' });
const CONTROL = /[\u0000-\u001F\u007F]/;
const TOLERANCE = 1e-6;

function fail(message, code, status) {
  throw new AllocationError(message, code, status || 422);
}

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanName(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function scalarText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return value.trim();
  return null;
}

/* ---------- request ---------- */

// The request is the open object's columns and rows plus the ordinary-language ask.
// An operator's demonstrated move fixes two roles: the column naming the unit and the
// column naming its owner. The model may then choose only the measure and the quota.
export function readComposeRequest(raw) {
  if (!plain(raw)) fail('Send the request, the columns and the rows as a JSON object.', 'bad-request', 400);
  const request = cleanName(raw.request);
  if (!request) fail('Describe the tool you want.', 'bad-request', 400);
  if (request.length > limits.request) fail('Keep the request to ' + limits.request + ' characters.', 'bad-request', 400);
  const fields = readFields(raw.fields);
  const rows = readRows(raw.rows, fields.length);
  const demonstration = raw.demonstration === undefined || raw.demonstration === null
    ? null
    : readDemonstration(raw.demonstration, fields, rows);
  return { request, fields, rows, demonstration };
}

// A demonstrated move is one owner change the operator made on a real row: unit column,
// owner column, the row's position, its owner before and the owner after. The server
// checks it against the rows it was sent, so a move that matches no row, or whose "from"
// is not that row's owner, is refused rather than used as a grounding.
function readDemonstration(raw, fields, rows) {
  if (!plain(raw)) fail('The demonstrated move is not an object.', 'bad-request', 400);
  const item = resolveColumn(cleanName(raw.item), fields);
  const rep = resolveColumn(cleanName(raw.rep), fields);
  if (!item || !rep) fail('The demonstrated move names a column that is not in this roster.', 'bad-request', 400);
  if (item === rep) fail('The unit and owner columns must differ.', 'bad-request', 400);
  if (!Number.isInteger(raw.rowIndex) || raw.rowIndex < 0 || raw.rowIndex >= rows.length) {
    fail('The demonstrated move names a row that is not in this roster.', 'bad-request', 400);
  }
  const row = rows[raw.rowIndex];
  const cell = (name) => row.cells[fields.indexOf(name)];
  const from = cleanName(raw.from);
  const to = cleanName(raw.to);
  if (!cell(item)) fail('The demonstrated row has no unit name.', 'bad-request', 400);
  if (cell(rep) !== from) fail('The demonstrated move says the row was owned by “' + from + '”, but it is owned by “' + cell(rep) + '”.', 'bad-request', 400);
  if (!to || to === from) fail('The demonstrated move needs a different owner.', 'bad-request', 400);
  if (!rows.some((other) => other.cells[fields.indexOf(rep)] === to)) {
    fail('“' + to + '” is not an owner in this roster.', 'bad-request', 400);
  }
  const example = {};
  fields.forEach((field, index) => { example[field] = row.cells[index]; });
  return { item, rep, rowIndex: raw.rowIndex, unit: cell(item), from, to, example };
}

export function readFields(raw) {
  if (!Array.isArray(raw) || raw.length === 0) fail('The open object has no columns.', 'bad-request', 400);
  if (raw.length > limits.fields) fail('A balance tool reads at most ' + limits.fields + ' columns.', 'bad-request', 400);
  const seen = new Set();
  return raw.map((entry, index) => {
    const name = cleanName(entry);
    if (!name || name.length > limits.fieldName || CONTROL.test(name)) {
      fail('Column ' + (index + 1) + ' needs a name of 1–' + limits.fieldName + ' characters.', 'bad-request', 400);
    }
    const key = name.toLowerCase();
    if (seen.has(key)) fail('The column “' + name + '” appears twice.', 'bad-request', 400);
    seen.add(key);
    return name;
  });
}

function readRows(raw, width) {
  if (!Array.isArray(raw)) fail('Send the rows as a list.', 'bad-request', 400);
  if (raw.length > limits.rows) fail('A balance tool reads at most ' + limits.rows + ' rows.', 'bad-request', 400);
  return raw.map((row, index) => {
    if (!plain(row) || !Array.isArray(row.cells)) fail('Row ' + (index + 1) + ' has no cells.', 'bad-request', 400);
    if (row.cells.length > width) fail('Row ' + (index + 1) + ' has more cells than there are columns.', 'bad-request', 400);
    const cells = [];
    for (let i = 0; i < width; i += 1) {
      const value = scalarText(row.cells[i]);
      if (value === null) fail('Row ' + (index + 1) + ' has a cell that is not a value.', 'bad-request', 400);
      cells.push(value.slice(0, limits.cell));
    }
    return { cells };
  });
}

/* ---------- composition ---------- */

// Shape only: what a composition may contain. Column existence is checked against a roster.
export function normalizeComposition(raw) {
  if (!plain(raw)) fail('The tool needs a composition.', 'invalid-composition');
  for (const key of Object.keys(raw)) {
    if (!COMPOSITION_KEYS.has(key)) fail('The composition has an unsupported property “' + key + '”.', 'invalid-composition');
  }
  if (raw.version !== 1) fail('The composition version is not supported.', 'invalid-composition');
  const name = cleanName(raw.name);
  if (!name || name.length > limits.name || CONTROL.test(name)) {
    fail('A tool needs a name of 1–' + limits.name + ' characters.', 'invalid-composition');
  }
  if (!plain(raw.roles)) fail('The tool needs its four column roles.', 'invalid-composition');
  const roleNames = Object.keys(raw.roles);
  if (roleNames.length !== roles.length || roles.some((role) => !roleNames.includes(role))) {
    fail('The tool needs exactly the roles ' + roles.join(', ') + '.', 'invalid-composition');
  }
  const bound = {};
  const used = new Map();
  for (const role of roles) {
    const column = cleanName(raw.roles[role]);
    if (!column || column.length > limits.fieldName || CONTROL.test(column)) {
      fail('The ' + role + ' role needs a column name.', 'invalid-composition');
    }
    const key = column.toLowerCase();
    if (used.has(key)) {
      fail('The same column cannot be both the ' + used.get(key) + ' and the ' + role + '.', 'duplicate-column');
    }
    used.set(key, role);
    bound[role] = column;
  }
  if (!units.includes(raw.unit)) fail('The unit must be currency or count.', 'invalid-composition');
  if (raw.objective !== objective) fail('Only the balance-attainment objective is supported.', 'invalid-composition');
  if (!plain(raw.action) || raw.action.kind !== action.kind || raw.action.writes !== action.writes) {
    fail('A balance tool may only move a unit to another owner.', 'invalid-composition');
  }
  const rationale = typeof raw.rationale === 'string' ? cleanName(raw.rationale).slice(0, limits.rationale) : '';
  return { version: 1, name, roles: bound, unit: raw.unit, objective, action: { ...action }, rationale };
}

function resolveColumn(name, fields) {
  const wanted = name.toLowerCase();
  const hits = fields.filter((field) => field.toLowerCase() === wanted);
  return hits.length === 1 ? hits[0] : null;
}

// Shape plus existence: each role resolves to one column of this roster, and the
// resolved names are returned in the roster's own spelling.
export function validateComposition(raw, fields) {
  const shape = normalizeComposition(raw);
  const bound = {};
  for (const role of roles) {
    const column = resolveColumn(shape.roles[role], fields);
    if (!column) fail('“' + shape.roles[role] + '” is not a column in this roster.', 'unknown-column');
    bound[role] = column;
  }
  return { ...shape, roles: bound };
}

// For a roster whose column names changed: a person picks which column plays each role.
// suggestMapping proposes exact (case-insensitive) matches to the saved names; a role with
// no match is left blank and must be chosen. The result is validated like any composition.
export function suggestMapping(composition, fields) {
  const shape = normalizeComposition(composition);
  const mapping = {};
  for (const role of roles) mapping[role] = resolveColumn(shape.roles[role], fields) || '';
  return mapping;
}

export function remapComposition(composition, mapping) {
  const shape = normalizeComposition(composition);
  if (!plain(mapping)) fail('Choose a column for each role.', 'invalid-composition');
  const bound = {};
  for (const role of roles) {
    const column = cleanName(mapping[role]);
    if (!column) fail('Choose a column for the ' + role + ' role.', 'unmapped-role');
    bound[role] = column;
  }
  return { ...shape, roles: bound };
}

/* ---------- amounts ---------- */

const CURRENCY = /^(-?)\$?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/;
const COUNT = /^(-?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?$/;

// blank | ok(value) | unit-mismatch | invalid. A value the declared unit cannot express is
// reported, never converted: "$48,000" in a count column is a mismatch, not 48000.
export function parseAmount(raw, unit) {
  const value = scalarText(raw);
  if (value === null) return { state: 'invalid' };
  if (value === '') return { state: 'blank' };
  const match = (unit === 'currency' ? CURRENCY : COUNT).exec(value);
  if (match) {
    const number = Number(value.replace(/[$,]/g, ''));
    if (Number.isFinite(number)) return { state: 'ok', value: number };
  }
  if (unit === 'count' && value.includes('$')) return { state: 'unit-mismatch' };
  return { state: 'invalid' };
}

export function formatAmount(value, unit) {
  if (unit === 'currency') {
    const sign = value < 0 ? '−' : '';
    return sign + '$' + Math.abs(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/* ---------- roster ---------- */

// Judge a composition against the actual cells. Status:
//   ok            — every row can be balanced; roster is present.
//   blocked       — a value is missing (blank owner, blank quota, too few rows…); the
//                   issues name each row, and nothing is balanced on a guess.
//   incompatible  — a column holds a value the declared unit cannot express; the
//                   composition does not fit this roster at all.
export function analyzeRoster(rawComposition, fields, rows) {
  const composition = validateComposition(rawComposition, fields);
  const column = {};
  for (const role of roles) column[role] = fields.indexOf(composition.roles[role]);
  const issues = [];
  const add = (status, code, message) => issues.push({ status, code, message });
  const parsedRows = [];
  const unitWord = composition.unit === 'currency' ? 'money amount' : 'plain count';

  if (!Array.isArray(rows) || rows.length < limits.minRows) {
    add('blocked', 'too-few-rows', 'A balance needs at least ' + limits.minRows + ' rows; this roster has ' + (rows ? rows.length : 0) + '.');
  }
  (rows || []).forEach((row, index) => {
    const cells = row && Array.isArray(row.cells) ? row.cells : [];
    const at = 'Row ' + (index + 1);
    const item = scalarText(cells[column.item]) || '';
    const owner = scalarText(cells[column.rep]) || '';
    if (!item) add('blocked', 'blank-unit', at + ' has no ' + composition.roles.item + '.');
    if (!owner) add('blocked', 'blank-owner', at + ' has no ' + composition.roles.rep + '.');
    const amounts = {};
    for (const role of ['load', 'quota']) {
      const raw = cells[column[role]];
      const parsed = parseAmount(raw, composition.unit);
      const name = composition.roles[role];
      if (parsed.state === 'blank') add('blocked', 'blank-' + role, at + ' has no ' + name + '.');
      else if (parsed.state === 'unit-mismatch') add('incompatible', 'unit-mismatch', at + ' ' + name + ' is “' + raw + '”, a money amount, but this tool balances ' + unitWord + 's.');
      else if (parsed.state === 'invalid') add('incompatible', 'bad-' + role, at + ' ' + name + ' is “' + raw + '”, which is not a ' + unitWord + '.');
      else if (parsed.value < 0) add('incompatible', 'negative-' + role, at + ' ' + name + ' is negative.');
      else amounts[role] = parsed.value;
    }
    parsedRows.push({ item, owner, load: amounts.load, quota: amounts.quota });
  });

  const incompatible = issues.some((issue) => issue.status === 'incompatible');
  const blocked = issues.length > 0;
  const status = incompatible ? 'incompatible' : blocked ? 'blocked' : 'ok';
  if (status !== 'ok') return report(status, issues, composition, null);

  const totalQuota = parsedRows.reduce((sum, row) => sum + row.quota, 0);
  if (!(totalQuota > 0)) {
    add('blocked', 'no-quota', 'The quotas add up to zero, so there is nothing to balance against.');
    return report('blocked', issues, composition, null);
  }
  const repNames = [];
  const seen = new Set();
  for (const row of parsedRows) {
    if (!seen.has(row.owner)) { seen.add(row.owner); repNames.push(row.owner); }
  }
  const items = parsedRows.map((row, index) => ({ index, label: row.item, rep: row.owner, load: row.load, quota: row.quota }));
  const totals = {
    load: parsedRows.reduce((sum, row) => sum + row.load, 0),
    quota: totalQuota
  };
  return report('ok', issues, composition, { reps: repNames, items, totals });
}

function report(status, issues, composition, roster) {
  return {
    status,
    composition,
    issueCount: issues.length,
    issues: issues.slice(0, limits.issues),
    roster
  };
}

/* ---------- scenario ---------- */

// A scenario is the roster plus the current owner of each unit and a history of moves.
// The roster itself never changes, so load and quota are conserved by construction; a
// check on the totals is still reported so a broken edit would be visible.
export function createScenario(roster) {
  return { roster, owners: roster.items.map((item) => item.rep), past: [], future: [] };
}

export function scenarioTotals(scenario) {
  return { load: scenario.roster.totals.load, quota: scenario.roster.totals.quota };
}

export function currentTotals(scenario) {
  let load = 0;
  let quota = 0;
  scenario.roster.items.forEach((item) => { load += item.load; quota += item.quota; });
  return { load, quota };
}

export function conserved(scenario) {
  const now = currentTotals(scenario);
  const base = scenarioTotals(scenario);
  return Math.abs(now.load - base.load) < TOLERANCE && Math.abs(now.quota - base.quota) < TOLERANCE;
}

export function repTotals(scenario) {
  const byRep = new Map(scenario.roster.reps.map((name) => [name, { name, load: 0, quota: 0, count: 0 }]));
  scenario.roster.items.forEach((item, index) => {
    const rep = byRep.get(scenario.owners[index]);
    rep.load += item.load;
    rep.quota += item.quota;
    rep.count += 1;
  });
  const target = scenario.roster.totals.load / scenario.roster.totals.quota;
  return scenario.roster.reps.map((name) => {
    const rep = byRep.get(name);
    const ratio = rep.quota > 0 ? rep.load / rep.quota : null;
    let state = 'no-target';
    if (ratio !== null) {
      if (ratio > target * 1.05 && rep.load > 0) state = 'over';
      else if (ratio < target * 0.95) state = 'under';
      else state = 'level';
    }
    return { ...rep, ratio, state, target };
  });
}

// Sum of squared gaps between each owner's load and its share of total load (quota times
// the company-wide ratio). Zero means every owner carries exactly its quota share.
export function imbalance(scenario) {
  const target = scenario.roster.totals.load / scenario.roster.totals.quota;
  return repTotals(scenario).reduce((sum, rep) => sum + Math.pow(rep.load - rep.quota * target, 2), 0);
}

export function moveItem(scenario, index, toOwner) {
  const item = Number.isInteger(index) ? scenario.roster.items[index] : undefined;
  if (!item) fail('That unit is not in this roster.', 'unknown-unit');
  if (!scenario.roster.reps.includes(toOwner)) fail('“' + toOwner + '” is not a rep in this roster.', 'unknown-owner');
  const from = scenario.owners[index];
  if (from === toOwner) fail(toOwner + ' already owns this unit.', 'same-owner');
  const owners = scenario.owners.slice();
  owners[index] = toOwner;
  return { ...scenario, owners, past: scenario.past.concat([{ index, from, to: toOwner }]), future: [] };
}

export function undoMove(scenario) {
  if (!scenario.past.length) return scenario;
  const last = scenario.past[scenario.past.length - 1];
  const owners = scenario.owners.slice();
  owners[last.index] = last.from;
  return { ...scenario, owners, past: scenario.past.slice(0, -1), future: [last].concat(scenario.future) };
}

export function redoMove(scenario) {
  if (!scenario.future.length) return scenario;
  const next = scenario.future[0];
  const owners = scenario.owners.slice();
  owners[next.index] = next.to;
  return { ...scenario, owners, past: scenario.past.concat([next]), future: scenario.future.slice(1) };
}

// The single move that most reduces imbalance, found by trying every unit against every
// other owner. Returns null when no move strictly improves the balance. Deterministic:
// earlier units and owners win ties.
export function suggestMove(scenario) {
  const reps = repTotals(scenario);
  const target = scenario.roster.totals.load / scenario.roster.totals.quota;
  const byName = new Map(reps.map((rep) => [rep.name, { load: rep.load, quota: rep.quota }]));
  const before = imbalance(scenario);
  const dev = (load, quota) => load - quota * target;
  let best = null;
  scenario.roster.items.forEach((item, index) => {
    const from = scenario.owners[index];
    const source = byName.get(from);
    for (const to of scenario.roster.reps) {
      if (to === from) continue;
      const dest = byName.get(to);
      const after = before
        - Math.pow(dev(source.load, source.quota), 2) - Math.pow(dev(dest.load, dest.quota), 2)
        + Math.pow(dev(source.load - item.load, source.quota - item.quota), 2)
        + Math.pow(dev(dest.load + item.load, dest.quota + item.quota), 2);
      if (after < before - TOLERANCE && (!best || after < best.after - TOLERANCE)) {
        best = { index, from, to, before, after };
      }
    }
  });
  return best;
}

/* ---------- saved definitions ---------- */

// A definition is the composition only: column names, unit and name. It carries no row
// position, owner name or record id, so it can be applied to any roster with the columns.
export function makeDefinition(composition, { id, createdAt }) {
  const shape = normalizeComposition(composition);
  return sanitizeDefinition({ id, name: shape.name, createdAt, composition: shape });
}

export function sanitizeDefinition(raw) {
  if (!plain(raw)) return null;
  const id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(raw.id) ? raw.id : '';
  if (!id) return null;
  const createdAt = typeof raw.createdAt === 'string' && raw.createdAt.length <= 40 ? raw.createdAt : '';
  let composition;
  try {
    composition = normalizeComposition(raw.composition);
  } catch (error) {
    if (error instanceof AllocationError) return null;
    throw error;
  }
  const name = composition.name;
  return { id, name, createdAt, composition };
}

// Reads a record's stored list: invalid entries are dropped, duplicates keep the first.
export function sanitizeDefinitions(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const definition = sanitizeDefinition(entry);
    if (!definition || seen.has(definition.id)) continue;
    seen.add(definition.id);
    out.push(definition);
    if (out.length === limits.definitions) break;
  }
  return out;
}

/* ---------- proposal (local model) ---------- */

const instructions = [
  'You design a balance tool for a roster that is already open in an operator workspace.',
  'Each roster row is one unit, such as a territory or an account, owned by one rep. The tool moves units between reps and balances each rep\'s load against that rep\'s quota.',
  'Choose exactly one column for each role, using only the column names offered:',
  'item: the column that names each unit so a person can recognise it.',
  'rep: the column that names the current owner of the unit.',
  'load: a numeric column measuring what the unit carries (for example pipeline, volume or accounts).',
  'quota: a numeric column with the target assigned to the unit. Load and quota must measure the same kind of thing.',
  'Set unit to "currency" when load and quota are money, or "count" when they are plain numbers.',
  'Set match to false when the columns cannot support this: no column names units, no column names an owner, or fewer than two numeric columns exist. Then copy any column name for the roles and explain in rationale.',
  'Never invent a column name. The sample rows only show what the columns hold; do not copy values into your answer.',
  'Answer with name (a short title), match, the four roles, unit and rationale (one sentence).'
].join('\n');

function schemaFor(fields, demonstration) {
  const column = { type: 'string', enum: fields };
  const fixed = (name) => (demonstration ? { type: 'string', enum: [demonstration[name]] } : column);
  return {
    type: 'object',
    properties: {
      match: { type: 'boolean' },
      name: { type: 'string' },
      item: fixed('item'),
      rep: fixed('rep'),
      load: column,
      quota: column,
      unit: { type: 'string', enum: [...units] },
      rationale: { type: 'string' }
    },
    required: ['match', 'name', 'item', 'rep', 'load', 'quota', 'unit', 'rationale'],
    additionalProperties: false
  };
}

async function ask(messages, call, schema, signal) {
  const response = await call.complete({ messages, schema, maxTokens: limits.maxTokens }, signal);
  const content = scalarText(response && response.content) || '';
  if (!content) fail('The local model returned nothing.', 'empty-answer', 502);
  try {
    return JSON.parse(content);
  } catch {
    fail('The local model did not return JSON.', 'bad-json', 502);
  }
}

// One reading of a model answer: either a composition that passes the checks, a plain
// refusal from the model, or a problem to repair once.
function judge(answer, fields, demonstration, rows) {
  if (!plain(answer) || typeof answer.match !== 'boolean') {
    return { problem: 'Answer with match, name, item, rep, load, quota, unit and rationale.' };
  }
  if (!answer.match) return { refusal: cleanName(answer.rationale) || 'No columns in this roster fit a balance tool.' };
  try {
    const composition = validateComposition({
      version: 1,
      name: answer.name,
      roles: { item: answer.item, rep: answer.rep, load: answer.load, quota: answer.quota },
      unit: answer.unit,
      objective,
      action: { ...action },
      rationale: answer.rationale
    }, fields);
    if (demonstration) {
      const example = rows[demonstration.rowIndex];
      for (const role of ['load', 'quota']) {
        const column = composition.roles[role];
        const parsed = parseAmount(example.cells[fields.indexOf(column)], composition.unit);
        if (parsed.state !== 'ok') {
          return { problem: 'The demonstrated row’s ' + column + ' is not a ' + composition.unit + ' amount, so it cannot be the ' + role + '.' };
        }
      }
    }
    return { composition };
  } catch (error) {
    if (error instanceof AllocationError) return { problem: error.message };
    throw error;
  }
}

// composeAllocation({input, call, signal}) -> {composition, check}
//   call is the local model adapter: call.complete({messages, schema, maxTokens}, signal).
//   The roles are chosen from an enum of this roster's columns; an answer that still fails
//   the checks is repaired once, and a second failure is an error, never a fallback tool.
export async function composeAllocation({ input, call, signal }) {
  const request = readComposeRequest(input);
  if (request.fields.length < limits.minFields) {
    fail('A balance tool needs at least four columns: a unit, its owner, a measure and a quota. This roster has ' + request.fields.length + '.', 'too-few-columns');
  }
  if (request.rows.length < limits.minRows) {
    fail('A balance tool needs at least ' + limits.minRows + ' rows. This roster has ' + request.rows.length + '.', 'too-few-rows');
  }
  if (!call || typeof call.complete !== 'function') {
    fail('The balance tool needs the local model to propose its columns.', 'no-model', 503);
  }
  const schema = schemaFor(request.fields, request.demonstration);
  const sample = request.rows.slice(0, limits.sampleRows).map((row) => {
    const values = {};
    request.fields.forEach((field, index) => { values[field] = row.cells[index]; });
    return values;
  });
  const messages = [
    { role: 'system', content: instructions },
    { role: 'user', content: JSON.stringify({
      request: request.request,
      columns: request.fields,
      demonstratedMove: request.demonstration ? {
        unitColumn: request.demonstration.item,
        ownerColumn: request.demonstration.rep,
        unit: request.demonstration.unit,
        from: request.demonstration.from,
        to: request.demonstration.to,
        row: request.demonstration.example
      } : null,
      sampleRows: sample
    }) }
  ];
  let verdict = judge(await ask(messages, call, schema, signal), request.fields, request.demonstration, request.rows);
  if (verdict.problem) {
    messages.push(
      { role: 'assistant', content: JSON.stringify(verdict) },
      { role: 'user', content: 'That proposal was rejected: ' + verdict.problem + ' Answer again, copying column names exactly from the list.' }
    );
    verdict = judge(await ask(messages, call, schema, signal), request.fields, request.demonstration, request.rows);
  }
  if (verdict.refusal) fail(verdict.refusal, 'no-match');
  if (verdict.problem) fail('The local model did not propose a usable tool: ' + verdict.problem, 'invalid-proposal', 502);
  const check = analyzeRoster(verdict.composition, request.fields, request.rows);
  return { composition: verdict.composition, check: { status: check.status, issueCount: check.issueCount, issues: check.issues } };
}

// The HTTP seam: the route parses the body, calls this, and writes JSON or the error.
export async function handleCompose(body, call, signal) {
  return composeAllocation({ input: body, call, signal });
}
