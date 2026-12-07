// The change engine (ADR 0011, docs/operator-surface-runtime.md). It is driven only by its
// stage's ChangePolicy and the tenant, all in code: it previews the write set and the values
// outside it that must not move, replays the set on a copy of the sandbox, gates the exact
// action, applies it to the job's sandbox after the approval, and reads it back. No model sets
// a write, a control, a value read, a digest, a gate, an exception or a criterion.
import {createHash} from 'node:crypto';
import type {CarriedItem, CarriedPart, CarriedPopulation, ChangePolicy, ControlRule} from '../../src/contracts/stage-config.ts';
import type {Control, FieldPlace, ReadValue, Receipt, ReplayResult, Write, WriteSet} from '../../src/contracts/stream.ts';
import {placeKey, placeWords} from '../../src/contracts/stream.ts';
import type {Sandbox} from '../sandbox.ts';
import type {TenantSource} from '../tenant/source.ts';
import {recordOfObject, recordsOfObject, type TenantRecord} from '../tenant/records.ts';
import {Asset as AssetSchema} from '../tenant/model.ts';
import type {Account, Asset, FieldConsumer, FieldHistory, FieldMetadata, ProductEvent, RoutingRule, User, WorkItem} from '../tenant/model.ts';
import {norm} from '../tenant/scenarios/support.ts';
import {parseTable, type JobMaterial} from './screen.ts';
import {companionPlan, type CompanionTable} from './asset-companions.ts';

// A difference names its place as a write, a control and a value do (the contract's
// FieldDifference, which has no exported type).
type ScalarValue = string | number | boolean | null;
export type Difference = {object: string; recordId: string; field: string; expected: ScalarValue; actual: ScalarValue};

// A table region the job shows: the records a change reads, so the operator sees them before
// the gate. Code fills it with rows.resolved; the canvas renders any table with its fields.
export interface ChangeTable {
  title: string;
  fields: string[];
  rows: {cells: string[]; sources: string[]; reason?: string; receipts?: Receipt[]}[];
}

export interface ChangePlan {
  writeSet: WriteSet;
  controls: Control[];
  summary: string;
  tables: ChangeTable[];
}

// A suppression policy as the engine reads it. A stage config parses `controls` as a carried
// population (ADR 0015); a hand-built policy holds the engine to stopping with its reason, so the
// engine's input also takes the ControlRule list the four earlier kinds use and stops when the
// controls are not a carried population.
export type SuppressionPolicy = Omit<Extract<ChangePolicy, {kind: 'enrollment-suppression'}>, 'controls'> & {controls: CarriedPopulation | ControlRule[]};

// M10's coverage routing reads its controls from a carried part too. A hand-built policy holds the
// engine to stopping with its reason, so the input also takes the ControlRule list and stops when
// the controls are not a carried population.
export type CoveragePolicy = Omit<Extract<ChangePolicy, {kind: 'coverage-routing'}>, 'controls'> & {controls: CarriedPopulation | ControlRule[]};

// A03's run repair reads its controls from a carried part too; a hand-built policy holds the engine
// to stopping with its reason.
export type RunRepairPolicy = Omit<Extract<ChangePolicy, {kind: 'run-repair'}>, 'controls'> & {controls: CarriedPopulation | ControlRule[]};

// A02's field-metadata change reads its controls from a carried part too; a hand-built policy holds
// the engine to stopping with its reason.
export type FieldMetadataChangePolicy = Omit<Extract<ChangePolicy, {kind: 'field-metadata-change'}>, 'controls'> & {controls: CarriedPopulation | ControlRule[]};

// M09's territory refresh reads its controls from a carried part too.
export type TerritoryRefreshPolicy = Omit<Extract<ChangePolicy, {kind: 'territory-refresh'}>, 'controls'> & {controls: CarriedPopulation | ControlRule[]};

// T16's rule trial carries its misses as a parameter part (not controls), so its type is itself.
export type RuleTrialPolicy = Extract<ChangePolicy, {kind: 'rule-trial'}>;

export interface ChangeStageInput {
  policy: ChangePolicy | SuppressionPolicy | CoveragePolicy | RunRepairPolicy | FieldMetadataChangePolicy | TerritoryRefreshPolicy;
  stageId: string;
  material: readonly JobMaterial[];
  request: string;
  tenant: TenantSource;
  tenantId: string;
  sandbox: Sandbox;
  // The parts the runtime carried into this stage (ADR 0015). A policy that names a carried
  // part reads its population here, never from the records.
  carried?: ReadonlyMap<string, CarriedPart>;
}

// ---------------------------------------------------------------------------- material tables

const tableByColumns = (material: readonly JobMaterial[], columns: readonly string[]) => {
  const wanted = columns.map((column) => column.toLowerCase());
  for (const item of material) {
    const table = parseTable(item);
    if (!table) continue;
    const at = new Map<string, number>();
    table.header.forEach((name, index) => at.set(name.trim().toLowerCase(), index));
    if (!wanted.every((name) => at.has(name))) continue;
    return {materialId: item.id, at, rows: table.rows};
  }
  throw new Error('No attached table has the columns ' + columns.join(', ') + '.');
};

const cell = (table: {at: Map<string, number>}, row: {cells: string[]}, column: string): string => {
  const index = table.at.get(column.toLowerCase());
  return index === undefined ? '' : (row.cells[index] ?? '').trim();
};

// The value a dry-run cell states, as the scalar it is: `true`, a number, or the text.
const scalarOf = (text: string): string | number | boolean => {
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
};

const recordValue = (record: Record<string, unknown>, field: string): unknown => record[field];

// Strict, like the contract's compareRead: a read of "1" is not the written 1 (review L3).
const sameValue = (a: unknown, b: unknown): boolean => (a ?? null) === (b ?? null);

// ---------------------------------------------------------------------------- control places

// The records a control rule picks, and the field it reads at each. A reviewer can rebuild the
// list from the records alone: every rule names its places.
function controlPlaces(rule: ControlRule, written: readonly Write[], input: ChangeStageInput, scope: ReadonlyMap<string, ReadonlySet<string>>): FieldPlace[] {
  const {tenant, tenantId} = input;
  const places: FieldPlace[] = [];
  const writtenKeys = new Set(written.map(placeKey));
  const add = (place: FieldPlace) => {
    if (!writtenKeys.has(placeKey(place)) && !places.some((entry) => placeKey(entry) === placeKey(place))) places.push(place);
  };
  const recordsOf = (object: string): readonly Record<string, unknown>[] => {
    switch (object) {
      case 'account': return tenant.accounts(tenantId) as readonly Account[];
      case 'routing-rule': return tenant.routingRules(tenantId) as readonly RoutingRule[];
      case 'field-consumer': return tenant.fieldConsumers(tenantId) as readonly FieldConsumer[];
      case 'product-event': return tenant.productEvents(tenantId) as readonly ProductEvent[];
      // Phase 4 (P4-D): the assets a change reads, and the interrupted work A10 accounts for.
      case 'asset': return tenant.assets(tenantId) as readonly Asset[];
      case 'work-item': return tenant.workItems(tenantId) as readonly WorkItem[];
      case 'field-metadata': return tenant.fieldMetadata(tenantId) as readonly FieldMetadata[];
      default: return [];
    }
  };
  switch (rule.kind) {
    case 'same-record':
      for (const write of written) add({object: write.object, recordId: write.recordId, field: rule.field});
      break;
    case 'sibling': {
      for (const write of written) {
        const record = recordsOf(write.object).find((entry) => entry.id === write.recordId);
        if (!record) continue;
        const shared = sharedValue(record, rule.shares);
        if (shared === undefined) continue;
        const inScope = scope.get(write.object);
        for (const other of recordsOf(write.object)) {
          if (other.id === write.recordId) continue;
          if (inScope && !inScope.has(String(other.id))) continue;
          if (sharedValue(other, rule.shares) === shared) add({object: write.object, recordId: String(other.id), field: rule.field});
        }
      }
      break;
    }
    case 'history':
      for (const write of written) {
        for (const history of tenant.fieldHistoryOf(tenantId, write.recordId)) {
          if (history.field === rule.field) add({object: write.object, recordId: write.recordId, field: rule.field});
        }
      }
      break;
    case 'already-intended': {
      // A consumer that already reads the field the change moves to keeps reading it. The
      // intended field is the value the change writes to a consumer's own field.
      const intended = written.find((write) => write.object === 'field-consumer' && write.field === 'field')?.after;
      if (typeof intended !== 'string') break;
      for (const consumer of tenant.fieldConsumers(tenantId)) {
        if (consumer.field !== intended) continue;
        add({object: 'field-consumer', recordId: consumer.id, field: 'field'});
      }
      break;
    }
    case 'related': {
      // Every record related to a written one by a value a real field states, and only those:
      // A09's other exports in the same system, A10's items of the restored credential, A14's
      // consumers of the field the signal moves away from. The relation names both sides, so
      // the control list never grows to every record of the object.
      for (const write of written) {
        const record = recordsOf(write.object).find((entry) => entry.id === write.recordId);
        if (!record) continue;
        const shared = sharedValue(record, rule.writtenField);
        if (shared === undefined) continue;
        for (const other of recordsOf(rule.object)) {
          if (other.id === write.recordId) continue;
          if (sharedValue(other, rule.relatedField) !== shared) continue;
          add({object: rule.object, recordId: String(other.id), field: rule.field});
        }
      }
      break;
    }
    case 'field-flag': {
      // The flag to keep belongs to the field the change moves to, taken from the records as
      // the write is: the consumer write's `after` names the intended field (review L1). A
      // control the config names is never dropped silently (review Low-1): a field with no
      // metadata record, or a control at a place the change itself writes, stops the stage.
      const intended = written.find((write) => write.object === 'field-consumer' && write.field === 'field')?.after;
      const field = rule.field ?? (typeof intended === 'string' ? intended : undefined);
      if (field === undefined) throw new Error('The field-flag control names no field, and the change writes no intended field to read one from.');
      const metadata = tenant.fieldMetadataOf(tenantId, rule.object, field);
      if (!metadata) throw new Error('The field-flag control names ' + rule.object + '.' + field + ', which has no metadata record.');
      const place: FieldPlace = {object: 'field-metadata', recordId: metadata.id, field: 'readOnly'};
      if (writtenKeys.has(placeKey(place))) throw new Error('The field-flag control would watch ' + rule.object + '.' + field + ' readOnly, a place the change itself writes.');
      add(place);
      break;
    }
  }
  return places;
}

// The value a record shares with its siblings: the value of the field the rule names.
function sharedValue(record: Record<string, unknown>, shares: string): string | undefined {
  const value = recordValue(record, shares);
  return value === null || value === undefined ? undefined : String(value);
}

// Read every control place from the sandbox, with the rule's own words as its `why`.
function controlsOf(plan: {writeSet: WriteSet; rules: readonly ControlRule[]}, input: ChangeStageInput, scope: ReadonlyMap<string, ReadonlySet<string>>): Control[] {
  const controls: Control[] = [];
  for (const rule of plan.rules) {
    for (const place of controlPlaces(rule, plan.writeSet.writes, input, scope)) {
      const [read] = input.sandbox.read([place]);
      if (!read) continue;
      controls.push({...place, value: read.value, why: rule.why});
    }
  }
  return controls;
}

// ------------------------------------------------------------------------------- previews

// A user's name for a hand-off or a row.
const userName = (tenant: TenantSource, tenantId: string, userId: string | null): string => (userId ? tenant.userById(tenantId, userId)?.name ?? userId : 'Unassigned');

const accountMatches = (account: Record<string, unknown>, match: readonly {field: string; value: unknown}[]): boolean =>
  match.every((entry) => sameValue(recordValue(account, entry.field), entry.value));

// T05: the rule's condition changes, so the records it assigns change. Which records move is
// computed by evaluating the typed condition before and after over the accounts.
function routingRulePlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'routing-rule'}>): {plan: Omit<ChangePlan, 'controls'>; rules: ControlRule[]; scope: Map<string, Set<string>>} {
  const {tenant, tenantId, material} = input;
  const columns = policy.rule.table.columns;
  const table = tableByColumns(material, [columns.rule, columns.field, columns.value]);
  // The rule comes from the run: the table's rule column, by id or by name.
  const ruleName = cell(table, table.rows[0]!, columns.rule);
  const rule = tenant.routingRules(tenantId).find((entry) => entry.id === ruleName || entry.name === ruleName);
  if (!rule) throw new Error('The change table names no routing rule "' + ruleName + '".');
  const newMatch = table.rows.map((row) => ({field: cell(table, row, columns.field), value: scalarOf(cell(table, row, columns.value))}));
  if (!newMatch.length) throw new Error('The change table names no new rule condition.');
  const owner = rule.assigns.value;
  const oldMatch = rule.match ?? [];
  const writes: Write[] = [];
  const moving: {account: Account; from: string | null; to: string | null}[] = [];
  const scope = new Map<string, Set<string>>([['account', new Set<string>()]]);
  for (const account of tenant.accounts(tenantId)) {
    const before = accountMatches(account as unknown as Record<string, unknown>, oldMatch);
    const after = accountMatches(account as unknown as Record<string, unknown>, newMatch);
    // The records the change considered: the accounts the rule matched before or after.
    if (before || after) scope.get('account')!.add(account.id);
    if (after && account.ownerUserId !== owner) {
      writes.push({object: 'account', recordId: account.id, field: policy.moves.field, before: account.ownerUserId, after: owner});
      moving.push({account, from: account.ownerUserId, to: owner});
    } else if (before && !after && account.ownerUserId === owner) {
      writes.push({object: 'account', recordId: account.id, field: policy.moves.field, before: owner, after: null});
      moving.push({account, from: owner, to: null});
    }
  }
  const condition = newMatch.map((entry) => entry.field + ' is ' + String(entry.value)).join(' and ');
  writes.push({object: policy.rule.object, recordId: rule.id, field: policy.rule.field, before: rule.condition, after: condition});
  if (!moving.length) throw new Error('No account would move under the new rule; there is nothing to change.');
  return {
    plan: {
      writeSet: {writes},
      summary: 'Move ' + moving.length + ' account(s) under "' + rule.name + '" and set its condition to "' + condition + '".',
      tables: [{
        title: 'Records that would move',
        fields: ['Account', 'Region', 'Owner before', 'Owner after'],
        rows: moving.map((entry) => ({
          cells: [entry.account.name, entry.account.region, userName(tenant, tenantId, entry.from), userName(tenant, tenantId, entry.to)],
          sources: ['tenant'],
          receipts: [{sourceId: 'tenant', recordId: entry.account.id}],
        })),
      }],
    },
    rules: policy.controls,
    scope,
  };
}

// A05: the dry-run list is the material's; the exceptions are its flagged rows, a row whose
// before is not the record's value, and a second process writing the same field.
function dryRunPlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'dry-run-writes'}>): {plan: Omit<ChangePlan, 'controls'>; rules: ControlRule[]; scope: Map<string, Set<string>>} {
  const {tenant, tenantId, material} = input;
  const columns = policy.dryRun.columns;
  const wanted = [columns.recordId, columns.object, columns.field, columns.before, columns.after, ...(columns.exception ? [columns.exception] : [])];
  const table = tableByColumns(material, wanted);
  const writes: Write[] = [];
  const exceptions: {recordId: string; reason: string}[] = [];
  const dependents = new Map<string, {consumer: FieldConsumer; owner: string}>();
  for (const row of table.rows) {
    const recordId = cell(table, row, columns.recordId);
    const object = cell(table, row, columns.object);
    const field = cell(table, row, columns.field);
    const before = cell(table, row, columns.before);
    const after = scalarOf(cell(table, row, columns.after));
    const flagged = columns.exception ? cell(table, row, columns.exception) : '';
    const [current] = input.sandbox.read([{object, recordId, field}]);
    // A second process writing the same field is an exception, not a write.
    const other = secondWriterFor(tenant, tenantId, recordId, field, policy.secondWriter.from);
    if (flagged) {
      exceptions.push({recordId, reason: flagged});
    } else if (other) {
      exceptions.push({recordId, reason: other});
    } else if (!current || !sameValue(current.value, scalarOf(before))) {
      exceptions.push({recordId, reason: 'The record holds ' + JSON.stringify(current?.value ?? null) + ', not ' + JSON.stringify(before) + ' as the dry run states.'});
    } else {
      writes.push({object, recordId, field, before: current.value, after});
      for (const consumer of tenant.fieldConsumersOf(tenantId, object, field)) dependents.set(consumer.id, {consumer, owner: consumer.ownerLabel});
    }
  }
  if (!writes.length) throw new Error('The dry run has no write the records support.');
  const owners = [...new Set([...dependents.values()].map((entry) => entry.owner))].sort();
  return {
    plan: {
      writeSet: {writes},
      summary: 'Apply ' + writes.length + ' of the dry run\'s ' + table.rows.length + ' write(s); ' + exceptions.length + ' exception(s); dependent users: ' + (owners.join(', ') || 'none') + '.',
      tables: [
        {
          title: 'Exceptions',
          fields: ['Record', 'Why it is an exception'],
          rows: exceptions.map((entry) => ({cells: [entry.recordId, entry.reason], sources: ['tenant'], reason: entry.reason, receipts: [{sourceId: 'tenant', recordId: entry.recordId}]})),
        },
        {
          title: 'Dependent users',
          fields: ['Consumer', 'Kind', 'Field', 'Owner'],
          rows: [...dependents.values()].map((entry) => ({cells: [entry.consumer.name, entry.consumer.kind, entry.consumer.object + '.' + entry.consumer.field, entry.owner], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: entry.consumer.id}]})),
        },
      ],
    },
    rules: policy.controls,
    scope: new Map<string, Set<string>>(),
  };
}

// The reason a second process writes the field, or null: a field history by a rule or an
// integration, or a transformation that writes the field.
function secondWriterFor(tenant: TenantSource, tenantId: string, recordId: string, field: string, from: readonly ('field-history' | 'transformation')[]): string | null {
  if (from.includes('field-history')) {
    const history = tenant.fieldHistoryOf(tenantId, recordId).find((entry) => entry.field === field && entry.changedBy.kind !== 'user');
    if (history) return 'Another process (' + changedByLabel(history) + ') changed ' + field + ' at ' + history.at + '.';
  }
  if (from.includes('transformation')) {
    const transform = tenant.transformations(tenantId).find((entry) => entry.field === field);
    if (transform) return 'The transform ' + transform.step + ' also writes ' + field + '.';
  }
  return null;
}

const changedByLabel = (history: FieldHistory): string => (history.changedBy.kind === 'rule' ? 'the rule "' + history.changedBy.name + '"' : history.changedBy.kind === 'integration' ? history.changedBy.name : history.changedBy.userId);

// A15: trace the event's site key through the identity join to the plant account, then take the
// corrected site and queue from that account's own records.
function identityCorrectionPlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'identity-correction'}>): {plan: Omit<ChangePlan, 'controls'>; rules: ControlRule[]; scope: Map<string, Set<string>>} {
  const {tenant, tenantId, material} = input;
  const table = tableByColumns(material, [policy.event.column]);
  const externalId = cell(table, table.rows[0]!, policy.event.column);
  const event = tenant.productEventsByExternalId(tenantId, externalId)[0];
  if (!event) throw new Error('No product event matches ' + externalId + '.');
  const mapping = tenant.identityFor(tenantId, event.siteKey)[0];
  if (!mapping) throw new Error('The identity map has no entry for the site key ' + event.siteKey + '.');
  const siteAccount = tenant.accountById(tenantId, mapping.accountId);
  if (!siteAccount) throw new Error('The identity map names no account ' + mapping.accountId + '.');
  const site = siteAccount.plantLocations[0]?.city ?? siteAccount.billingLocation.city;
  const queue = tenant.routingRules(tenantId).find((rule) => rule.active && rule.match && accountMatches(siteAccount as unknown as Record<string, unknown>, rule.match))?.assigns.value ?? siteAccount.region + '-inbound';
  const writes: Write[] = [
    {object: policy.corrected.object, recordId: event.id, field: policy.corrected.attributionField, before: event.attributedAccountId, after: siteAccount.id},
    {object: policy.corrected.object, recordId: event.id, field: policy.corrected.siteField, before: event.site, after: site},
    {object: policy.corrected.object, recordId: event.id, field: policy.corrected.queueField, before: event.queue, after: queue},
  ];
  const parent = tenant.accountById(tenantId, event.attributedAccountId);
  const scope = new Map<string, Set<string>>([['product-event', new Set(tenant.productEvents(tenantId).filter((entry) => entry.attributedAccountId === event.attributedAccountId).map((entry) => entry.id))]]);
  return {
    plan: {
      writeSet: {writes},
      summary: 'Attribute ' + externalId + ' to ' + siteAccount.name + ' (' + site + ', ' + queue + ') instead of ' + (parent?.name ?? event.attributedAccountId) + '.',
      tables: [{
        title: 'Affected source and destination IDs',
        fields: ['Role', 'Account', 'Site', 'Queue'],
        rows: [
          {cells: ['Attributed to (source)', parent?.name ?? event.attributedAccountId, event.site, event.queue], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: event.id}]},
          {cells: ['Should be (destination)', siteAccount.name, site, queue], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: mapping.id}]},
        ],
      }],
    },
    rules: policy.controls,
    scope,
  };
}

// A11: the field to retire comes from the request or the material; its consumers move to the
// field's intended field, and the old field is made read-only.
function fieldRetirementPlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'field-retirement'}>): {plan: Omit<ChangePlan, 'controls'>; rules: ControlRule[]; scope: Map<string, Set<string>>} {
  const {tenant, tenantId, material, request} = input;
  let object: string;
  let field: string;
  if (policy.oldField.kind === 'request') {
    const found = tenant.fieldMetadata(tenantId).find((metadata) => request.includes(metadata.field) && metadata.intendedField !== null);
    if (!found) throw new Error('The request names no field to retire.');
    object = found.object;
    field = found.field;
  } else {
    const table = tableByColumns(material, [policy.oldField.columns.object, policy.oldField.columns.field]);
    object = cell(table, table.rows[0]!, policy.oldField.columns.object);
    field = cell(table, table.rows[0]!, policy.oldField.columns.field);
  }
  const metadata = tenant.fieldMetadataOf(tenantId, object, field);
  if (!metadata) throw new Error('No field metadata for ' + object + '.' + field + '.');
  if (!metadata.intendedField) throw new Error(object + '.' + field + ' names no intended field.');
  const intended = metadata.intendedField;
  const consumers = tenant.fieldConsumersOf(tenantId, object, field).filter((consumer) => policy.consumers.includes(consumer.kind));
  const writes: Write[] = consumers.map((consumer) => ({object: 'field-consumer', recordId: consumer.id, field: 'field', before: consumer.field, after: intended}));
  writes.push({object: 'field-metadata', recordId: metadata.id, field: 'readOnly', before: metadata.readOnly, after: true});
  const scope = new Map<string, Set<string>>([['field-consumer', new Set(tenant.fieldConsumersOf(tenantId, object, field).map((consumer) => consumer.id))]]);
  return {
    plan: {
      writeSet: {writes},
      summary: 'Move ' + consumers.length + ' consumer(s) from ' + object + '.' + field + ' to ' + intended + ', and make ' + field + ' read-only.',
      tables: [{
        title: 'Consumer map',
        fields: ['Consumer', 'Kind', 'Reads', 'Owner'],
        rows: consumers.map((consumer) => ({cells: [consumer.name, consumer.kind, consumer.object + '.' + consumer.field, consumer.ownerLabel], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: consumer.id}]})),
      }],
    },
    rules: policy.controls,
    scope,
  };
}

// P4-D: a transition over the assets the run's material names. Each asset is read from the
// records by name, held to the kind and state the policy requires, and written as the policy's
// writes say. Every new value comes from the records or the run's material, never the config.
// A plan whose controls are carried (a suppression reads them from its carried part) states
// them; every other plan builds its controls from its control rules.
type BuiltPlan = {plan: Omit<ChangePlan, 'controls'>; rules: ControlRule[]; scope: Map<string, Set<string>>; controls?: Control[]};

// The one asset a run's material names, by its exact name. Several matches stop the stage rather
// than letting the first win, and no match stops it too. A name is a name: the lookup never also
// matches an id, so a run cannot silently pick between a name and an id.
function exactlyOneAsset(tenant: TenantSource, tenantId: string, name: string): Asset {
  const matches = tenant.assetsByName(tenantId, name);
  if (matches.length === 0) throw new Error('The change table names no asset "' + name + '".');
  if (matches.length > 1) throw new Error('The change table names "' + name + '", which matches ' + matches.length + ' assets.');
  return matches[0]!;
}

// A column write keeps the cell's text, unless the Asset field is a number or a boolean: then the
// cell is that scalar. The field's own schema decides, so "1001" stays text in a string field
// and 12 becomes a number in `version`. A field the Asset does not have stops the change.
function assetColumnValue(name: string, field: string, text: string): ScalarValue {
  const shape = (AssetSchema.shape as Record<string, {safeParse(value: unknown): {success: boolean}} | undefined>)[field];
  if (!shape) throw new Error('The asset "' + name + '" has no field ' + field + ' to write.');
  return shape.safeParse(text).success ? text : scalarOf(text);
}

// The asset after the writes must still be one the tenant's Asset schema accepts; otherwise the
// change stops, naming the field and the value (review F4).
function assertAssetAfterWrites(asset: Asset, writes: readonly Write[]): void {
  const after: Record<string, unknown> = {...asset};
  for (const write of writes) after[write.field] = write.after;
  const parsed = AssetSchema.safeParse(after);
  if (parsed.success) return;
  const issue = parsed.error.issues[0]!;
  const field = String(issue.path[0] ?? 'record');
  const value = JSON.stringify(after[field] ?? null);
  throw new Error('The asset "' + asset.name + '" cannot hold ' + value + ' in ' + field + ': ' + issue.message + '.');
}

function assetTransitionPlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'asset-transition'}>): BuiltPlan {
  const {tenant, tenantId, material} = input;
  const columns = policy.table.columns;
  const wanted = [columns.asset, ...(columns.value ? [columns.value] : []), ...(columns.replacement ? [columns.replacement] : []), ...(columns.channel ? [columns.channel] : [])];
  const table = tableByColumns(material, wanted);
  const writes: Write[] = [];
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  const scope = new Map<string, Set<string>>([['asset', new Set<string>()]]);
  const companionTables = new Map<string, CompanionTable>();
  for (const row of table.rows) {
    const name = cell(table, row, columns.asset);
    const asset = exactlyOneAsset(tenant, tenantId, name);
    if (asset.kind !== policy.select.kind) throw new Error('The asset "' + name + '" is a ' + asset.kind + ', not a ' + policy.select.kind + '.');
    if (asset.state !== policy.select.state) throw new Error('The asset "' + name + '" is ' + asset.state + ', not ' + policy.select.state + '.');
    // The channel the table names is the asset's own system: a play approved for one channel is
    // never launched on another (review F7).
    if (columns.channel) {
      const channel = cell(table, row, columns.channel);
      if (channel === '') throw new Error('The change table names no channel for "' + name + '".');
      if (channel !== asset.system) throw new Error('The change table names the channel "' + channel + '" for "' + name + '", which runs in "' + asset.system + '".');
    }
    scope.get('asset')!.add(asset.id);
    const held = asset as unknown as Record<string, unknown>;
    const rowWrites: Write[] = [];
    // The replacement the row names, read from the records: its name is shown, never its id.
    let replacementName = '';
    for (const write of policy.writes) {
      let after: ScalarValue;
      if (write.from === 'column') {
        const text = cell(table, row, write.column);
        if (text === '') throw new Error('The change table has no ' + write.column + ' for "' + name + '".');
        after = assetColumnValue(name, write.field, text);
      } else if (write.from === 'constant') {
        after = write.value as ScalarValue;
      } else if (write.from === 'replacement') {
        const named = cell(table, row, columns.replacement ?? '');
        const replacement = named ? exactlyOneAsset(tenant, tenantId, named) : null;
        if (!replacement) throw new Error('The change table names no replacement asset for "' + name + '".');
        if (policy.replacementKind && replacement.kind !== policy.replacementKind) throw new Error('The replacement "' + replacement.name + '" is a ' + replacement.kind + ', not a ' + policy.replacementKind + '.');
        if (policy.replacementState && replacement.state !== policy.replacementState) throw new Error('The replacement "' + replacement.name + '" is ' + replacement.state + ', not ' + policy.replacementState + '.');
        replacementName = replacement.name;
        after = replacement.id;
      } else {
        const current = held[write.field];
        if (typeof current !== 'number') throw new Error('The asset "' + name + '" has no numeric ' + write.field + ' to raise.');
        after = current + 1;
      }
      const before = held[write.field];
      rowWrites.push({object: 'asset', recordId: asset.id, field: write.field, before: (before ?? null) as ScalarValue, after});
    }
    assertAssetAfterWrites(asset, rowWrites);
    writes.push(...rowWrites);
    // The records the change's words say it also writes, through the same gate.
    for (const kind of policy.companions ?? []) {
      const companion = companionPlan(kind, tenant, tenantId, asset);
      writes.push(...companion.writes);
      const shown = companionTables.get(companion.table.title);
      if (shown) shown.rows.push(...companion.table.rows);
      else companionTables.set(companion.table.title, companion.table);
    }
    rows.push({cells: [asset.name, asset.kind, asset.state, asset.region, ...(columns.replacement ? [replacementName] : [])], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: asset.id}]});
  }
  if (!writes.length) throw new Error('The change writes nothing.');
  return {
    plan: {
      writeSet: {writes},
      summary: 'Transition ' + rows.length + ' ' + policy.select.kind + ' asset(s) through the gate, one write set, previewed and read back.',
      tables: [{title: 'Assets the change reads', fields: ['Asset', 'Kind', 'State now', 'Region', ...(columns.replacement ? ['Replacement'] : [])], rows}, ...companionTables.values()],
    },
    rules: policy.controls,
    scope,
  };
}

// A10: restore the service credential the run's material names and write the interrupted item
// back into the path, so the readback proves the recovery on both records.
function credentialRestorePlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'credential-restore'}>): BuiltPlan {
  const {tenant, tenantId, material} = input;
  const columns = policy.table.columns;
  const table = tableByColumns(material, [columns.credential, columns.item]);
  const writes: Write[] = [];
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  const scope = new Map<string, Set<string>>([['asset', new Set<string>()], ['work-item', new Set<string>()]]);
  for (const row of table.rows) {
    const credentialName = cell(table, row, columns.credential);
    const credential = exactlyOneAsset(tenant, tenantId, credentialName);
    if (credential.kind !== 'credential') throw new Error('The asset "' + credentialName + '" is a ' + credential.kind + ', not a credential.');
    if (credential.state !== policy.from.credential) throw new Error('The credential "' + credentialName + '" is ' + credential.state + ', not ' + policy.from.credential + '.');
    const itemName = cell(table, row, columns.item);
    // Scope the item by its own credential before matching its name, and require exactly one:
    // another credential's item with the same name is never a candidate.
    const matched = tenant.workItemsOf(tenantId, credential.id).filter((entry) => entry.name === itemName);
    if (matched.length === 0) throw new Error('The change table names no interrupted item "' + itemName + '" for the credential "' + credentialName + '".');
    if (matched.length > 1) throw new Error('The change table names "' + itemName + '", which matches ' + matched.length + ' interrupted items of the credential "' + credentialName + '".');
    const item = matched[0]!;
    if (item.state !== policy.from.item) throw new Error('The interrupted item "' + itemName + '" is ' + item.state + ', not ' + policy.from.item + '.');
    scope.get('asset')!.add(credential.id);
    scope.get('work-item')!.add(item.id);
    writes.push({object: 'asset', recordId: credential.id, field: 'state', before: credential.state, after: policy.restored});
    writes.push({object: 'work-item', recordId: item.id, field: 'state', before: item.state, after: policy.itemState});
    rows.push({cells: [credential.name, item.name, item.state, credential.region], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: credential.id}, {sourceId: 'tenant', recordId: item.id}]});
  }
  if (!writes.length) throw new Error('The change writes nothing.');
  return {
    plan: {
      writeSet: {writes},
      summary: 'Restore the service credential and write ' + rows.length + ' interrupted item(s) back into the path; the readback proves both records.',
      tables: [{title: 'The credential and the work it interrupted', fields: ['Credential', 'Interrupted item', 'Item state', 'Region'], rows}],
    },
    rules: policy.controls,
    scope,
  };
}

// T06: the write set is built from the carried targets' own records and the controls from the
// carried controls'; the change never re-reads the registrants the screen decided (ADR 0015).
// One rule for the records: every carried item must cite exactly one record of the population
// source's object among its receipts, and that record is the item's population member.
function carriedMembers(input: ChangeStageInput, source: CarriedPopulation, role: string): {item: CarriedItem; record: TenantRecord}[] {
  const part = input.carried?.get(source.part);
  if (!part) throw new Error('The stage carried no part ' + source.part + ', so the change has no ' + role + ' to work on.');
  const members: {item: CarriedItem; record: TenantRecord}[] = [];
  for (const item of part.items) {
    const ids = [...new Set(item.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId])))];
    const records = ids.map((id) => recordOfObject(input.tenant, input.tenantId, source.object, id)).filter((record): record is TenantRecord => record !== null);
    const one = [...new Map(records.map((record) => [record.id, record])).values()];
    if (one.length !== 1) {
      throw new Error('Carried ' + role + ' ' + item.itemId + ' cites ' + one.length + ' ' + source.object + ' records among its receipts; the change works on exactly one.');
    }
    members.push({item, record: one[0]!});
  }
  return members;
}

function enrollmentSuppressionPlan(input: ChangeStageInput, policy: SuppressionPolicy): {plan: Omit<ChangePlan, 'controls'>; rules: ControlRule[]; scope: Map<string, Set<string>>; controls: Control[]} {
  const held = policy.controls;
  if (Array.isArray(held)) throw new Error('The suppression takes its controls from a carried part, not from a list of control rules.');
  const {tenantId} = input;
  const object = policy.targets.object;
  const targets = carriedMembers(input, policy.targets, 'target');
  const controls = carriedMembers(input, held, 'control');
  const writes: Write[] = [];
  for (const {record} of targets) {
    for (const field of policy.writes) {
      if (!(field.field in record)) throw new Error('The carried target ' + record.id + ' has no field ' + field.field + ' to suppress.');
      writes.push({object, recordId: record.id, field: field.field, before: record[field.field] as Write['before'], after: field.to});
    }
  }
  if (!writes.length) throw new Error('The suppression has no write; no carried target was handed to it.');
  const watch = policy.writes.map((entry) => entry.field);
  const declared: Control[] = [];
  for (const {item, record} of controls) {
    for (const field of watch) {
      if (!(field in record)) throw new Error('The carried control ' + item.itemId + ' has no field ' + field + ' to hold.');
      declared.push({object, recordId: record.id, field, value: record[field] as Control['value'], why: policy.why});
    }
  }
  const scope = new Map<string, Set<string>>([[object, new Set([...targets, ...controls].map((member) => member.record.id))]]);
  return {
    plan: {
      writeSet: {writes},
      summary: 'Suppress the outreach to ' + targets.length + ' registrant(s) the screen held back, and hold ' + controls.length + ' registrant(s) it kept eligible.',
      tables: [
        {
          title: 'Registrants held back by the screen',
          fields: ['Registrant', 'Disposition', 'Enrollment', 'Writes'],
          rows: targets.map(({item, record}) => ({
            cells: [item.itemId, String(item.value ?? ''), String(record.id), watch.map((field) => field + ' -> ' + String(policy.writes.find((entry) => entry.field === field)?.to)).join(', ')],
            sources: ['tenant'],
            reason: 'Held back by the screen.',
            receipts: [{sourceId: 'tenant', recordId: record.id}, ...item.receipts],
          })),
        },
        {
          title: 'Registrants the screen kept eligible (held as controls)',
          fields: ['Registrant', 'Disposition', 'Enrollment', 'Held'],
          rows: controls.map(({item, record}) => ({
            cells: [item.itemId, String(item.value ?? ''), String(record.id), watch.join(', ')],
            sources: ['tenant'],
            reason: policy.why,
            receipts: [{sourceId: 'tenant', recordId: record.id}, ...item.receipts],
          })),
        },
      ],
    },
    rules: [],
    scope,
    controls: declared,
  };
}

// Write each place once (N1): two identical writes merge into one; two different values for one
// place stop the stage, naming the place and both values. Exported so a test can hold it directly.
export function mergeWrites(writes: readonly Write[]): Write[] {
  const merged = new Map<string, Write>();
  for (const write of writes) {
    const key = placeKey(write);
    const found = merged.get(key);
    if (!found) { merged.set(key, write); continue; }
    if (found.before === write.before && found.after === write.after) continue;
    throw new Error('The write set names ' + placeWords(write) + ' twice with different values: '
      + JSON.stringify(found.before) + ' -> ' + JSON.stringify(found.after) + ' and '
      + JSON.stringify(write.before) + ' -> ' + JSON.stringify(write.after) + '.');
  }
  return [...merged.values()];
}

// The preview: the write set, the controls and the tables, all from the policy and the tenant.
export function planChange(input: ChangeStageInput): ChangePlan {
  const {policy} = input;
  let built: BuiltPlan;
  switch (policy.kind) {
    case 'routing-rule': built = routingRulePlan(input, policy); break;
    case 'dry-run-writes': built = dryRunPlan(input, policy); break;
    case 'identity-correction': built = identityCorrectionPlan(input, policy); break;
    case 'field-retirement': built = fieldRetirementPlan(input, policy); break;
    case 'asset-transition': built = assetTransitionPlan(input, policy); break;
    case 'credential-restore': built = credentialRestorePlan(input, policy); break;
    case 'enrollment-suppression': built = enrollmentSuppressionPlan(input, policy); break;
    case 'field-reversion': built = fieldReversionPlan(input, policy); break;
    case 'coverage-routing': built = coverageRoutingPlan(input, policy); break;
    case 'run-repair': built = runRepairPlan(input, policy); break;
    case 'field-metadata-change': built = fieldMetadataChangePlan(input, policy); break;
    case 'territory-refresh': built = territoryRefreshPlan(input, policy); break;
    case 'rule-trial': built = ruleTrialPlan(input, policy); break;
    case 'cause-edit': built = causeEditPlan(input, policy); break;
  }
  const controls = built.controls ?? controlsOf({writeSet: built.plan.writeSet, rules: built.rules}, input, built.scope);
  // The preview names each place once, and the summary states that count: the operator must read
  // the same number in both (N1's note).
  const writes = mergeWrites(built.plan.writeSet.writes);
  return {...built.plan, writeSet: {writes}, controls};
}

// ---------------------------------------------------------------------------- the digest

// The canonical form the digest covers: each write as its place and its two values, sorted, so
// the digest does not depend on the order the preview built the writes in. A test pins it.
export function canonicalWriteSet(writeSet: WriteSet): string {
  return writeSet.writes
    .map((write) => [write.object, write.recordId, write.field, JSON.stringify(write.before), JSON.stringify(write.after)].join('\u0000'))
    .sort()
    .join('\n');
}

export const digestOf = (writeSet: WriteSet): string => 'sha256:' + createHash('sha256').update(canonicalWriteSet(writeSet)).digest('hex');

// ---------------------------------------------------------------------------- replay, readback

const placesOf = (writeSet: WriteSet, controls: readonly Control[]): FieldPlace[] => [
  ...writeSet.writes.map(({object, recordId, field}) => ({object, recordId, field})),
  ...controls.map(({object, recordId, field}) => ({object, recordId, field})),
];

// Compare what a read found with the write set and the controls: every write's new value, every
// control unchanged, and nothing changed outside the write set.
function differencesOf(writeSet: WriteSet, controls: readonly Control[], read: readonly ReadValue[], changed: readonly FieldPlace[]): Difference[] {
  const differences: Difference[] = [];
  const valueAt = new Map(read.map((entry) => [placeKey(entry), entry.value]));
  // An omitted place is not a read of null: the boundary calls the same case unproved (review
  // Low-3), so the engine records a difference that says it was not read.
  for (const write of writeSet.writes) {
    const key = placeKey(write);
    if (!valueAt.has(key)) { differences.push({object: write.object, recordId: write.recordId, field: write.field, expected: write.after, actual: null}); continue; }
    const actual = valueAt.get(key);
    if (!sameValue(actual, write.after)) differences.push({object: write.object, recordId: write.recordId, field: write.field, expected: write.after, actual: actual ?? null});
  }
  for (const control of controls) {
    const key = placeKey(control);
    if (!valueAt.has(key)) { differences.push({object: control.object, recordId: control.recordId, field: control.field, expected: control.value, actual: null}); continue; }
    const actual = valueAt.get(key);
    if (!sameValue(actual, control.value)) differences.push({object: control.object, recordId: control.recordId, field: control.field, expected: control.value, actual: actual ?? null});
  }
  const writtenKeys = new Set(writeSet.writes.map(placeKey));
  for (const place of changed) {
    if (!writtenKeys.has(placeKey(place))) differences.push({object: place.object, recordId: place.recordId, field: place.field, expected: null, actual: 'changed'});
  }
  for (const write of writeSet.writes) {
    if (!changed.some((place) => placeKey(place) === placeKey(write))) differences.push({object: write.object, recordId: write.recordId, field: write.field, expected: 'changed', actual: null});
  }
  return differences;
}

// Replay the whole set on a copy: the values it read, the places it changed, and whether they
// agree with the preview. The way back is the exact inverse of the write set.
export function replayChange(sandbox: Sandbox, plan: ChangePlan): {replay: ReplayResult; wayBackWrites: WriteSet} {
  const copy = sandbox.copy();
  const applied = copy.apply(plan.writeSet);
  if ('refused' in applied) throw new Error('The replay refused the write set: ' + applied.refused);
  const read = copy.read(placesOf(plan.writeSet, plan.controls));
  const changed = [...copy.changeLog()];
  const differences = differencesOf(plan.writeSet, plan.controls, read, changed);
  return {
    replay: {
      agrees: differences.length === 0,
      replayed: new Set(plan.writeSet.writes.map((write) => write.object + '\u0000' + write.recordId)).size,
      differences,
      read,
      changed,
    },
    wayBackWrites: {writes: plan.writeSet.writes.map((write) => ({object: write.object, recordId: write.recordId, field: write.field, before: write.after, after: write.before}))},
  };
}

// Read the writes and the controls back from the sandbox, and take `changed` from its log.
export type ReadbackResult = {read: ReadValue[]; changed: FieldPlace[]; matches: boolean; checked: number; differences: Difference[]};
export function readbackChange(sandbox: Sandbox, writeSet: WriteSet, controls: readonly Control[]): ReadbackResult {
  const read = sandbox.read(placesOf(writeSet, controls));
  const changed = sandbox.changeLog();
  const differences = differencesOf(writeSet, controls, read, changed);
  return {read, changed: [...changed], matches: differences.length === 0, checked: writeSet.writes.length, differences};
}

// ------------------------------------------------------------------- T14: field reversion
//
// A new block at the end of the engine. The carried target is the record the defect shows on; the
// change reads that record's own field history for the field the policy names, requires exactly
// one write by the producer kind the policy names (a CRM integration or a rule — never a person,
// so a correction is ours and not the data engineer's), and writes back the value that write
// replaced. The new value is a record's own `oldValue`, never a config value.
function fieldReversionPlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'field-reversion'}>): BuiltPlan {
  const {tenant, tenantId} = input;
  const targets = carriedMembers(input, policy.targets, 'target');
  const writes: Write[] = [];
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  for (const {item, record} of targets) {
    const history = tenant.fieldHistoryOf(tenantId, record.id).filter((entry) => entry.field === policy.field && entry.changedBy.kind === policy.restore.changedBy);
    if (history.length !== 1) {
      throw new Error('The carried target ' + item.itemId + ' has ' + history.length + ' ' + policy.field + ' change(s) by a ' + policy.restore.changedBy + '; the change restores exactly one.');
    }
    const bad = history[0]!;
    const before = record[policy.field];
    writes.push({object: policy.targets.object, recordId: record.id, field: policy.field, before: (before ?? null) as ScalarValue, after: bad.oldValue as ScalarValue});
    rows.push({
      cells: [String(record.name ?? record.id), policy.field, showValue(before), showValue(bad.oldValue), String(bad.changedBy.kind)],
      sources: ['tenant'],
      receipts: [{sourceId: 'tenant', recordId: record.id}, {sourceId: 'tenant', recordId: bad.id}],
    });
  }
  if (!writes.length) throw new Error('The reversion has no write; no carried target was handed to it.');
  return {
    plan: {
      writeSet: {writes},
      summary: 'Restore ' + policy.field + ' on ' + writes.length + ' record(s) from the value the ' + policy.restore.changedBy + ' replaced.',
      tables: [{title: 'The defect and the value it replaced', fields: ['Record', 'Field', 'Now', 'Restore to', 'Written by'], rows}],
    },
    rules: policy.controls,
    scope: new Map<string, Set<string>>([[policy.targets.object, new Set(targets.map((member) => member.record.id))]]),
  };
}

const showValue = (value: unknown): string => (value === null || value === undefined ? '(none)' : typeof value === 'string' ? value : JSON.stringify(value));

// ------------------------------------------------------------------- M10: coverage routing
//
// A new block at the end of the engine. The carried targets are the cases the definition classified
// covered; the carried controls are the cases it classified outside the window. The covering person
// is read from the coverage record the policy names (the one the request or material names by its
// subject), never from the config, and every covered record is routed to that person. The controls
// keep the field the change writes.
function coverageRoutingPlan(input: ChangeStageInput, policy: CoveragePolicy): BuiltPlan {
  const held = policy.controls;
  if (Array.isArray(held)) throw new Error('The coverage change takes its controls from a carried part, not from a list of control rules.');
  const targets = carriedMembers(input, policy.targets, 'target');
  const controls = carriedMembers(input, held, 'control');
  const coverage = coverageRecordOf(input, policy);
  const writes: Write[] = [];
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  for (const {item, record} of targets) {
    const before = record[policy.write];
    writes.push({object: policy.targets.object, recordId: record.id, field: policy.write, before: (before ?? null) as ScalarValue, after: coverage.value});
    rows.push({cells: [String(record.name ?? record.id), showValue(before), coverage.name], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: record.id}, {sourceId: 'tenant', recordId: coverage.recordId}]});
  }
  if (!writes.length) throw new Error('The coverage change has no write; no covered case was handed to it.');
  const declared: Control[] = controls.map(({item, record}) => ({
    object: held.object, recordId: record.id, field: policy.write,
    value: (record[policy.write] ?? null) as Control['value'], why: policy.why,
  }));
  return {
    plan: {
      writeSet: {writes},
      summary: 'Route ' + targets.length + ' covered record(s) to ' + coverage.name + ' for the agreed window, and leave ' + controls.length + ' record(s) outside it as they are.',
      tables: [{title: 'The covered records and the covering person', fields: ['Record', 'Owner now', 'Routes to'], rows}],
    },
    rules: [],
    scope: new Map<string, Set<string>>([[policy.targets.object, new Set([...targets, ...controls].map((member) => member.record.id))]]),
    controls: declared,
  };
}

// The one coverage record the request or material names by its subject, and the covering person's
// id the policy's field holds. Exactly one, or the stage stops with its reason.
function coverageRecordOf(input: ChangeStageInput, policy: CoveragePolicy): {recordId: string; value: string; name: string} {
  const haystack = (input.request + ' ' + input.material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
  const matches = input.tenant.signedDefinitions(input.tenantId).filter((record) => haystack.includes(record.subject.toLowerCase().trim()));
  if (matches.length !== 1) throw new Error('The request names ' + matches.length + ' coverage rules; exactly one states the covering person.');
  const record = matches[0]!;
  const value = String((record as unknown as Record<string, unknown>)[policy.covering.field] ?? '');
  if (!value) throw new Error('The coverage rule "' + record.subject + '" names no ' + policy.covering.field + '.');
  const user = input.tenant.userById(input.tenantId, value);
  if (!user) throw new Error('The coverage rule "' + record.subject + '" names ' + value + ', who is not a user in the tenant.');
  return {recordId: record.id, value, name: user.name};
}

// ------------------------------------------------------------------- A03: run repair
//
// A new block at the end of the engine. The carried targets are the run's missing and duplicate
// rows; the carried controls are its correct rows. A missing row gets the value the run log says it
// meant to write (the log entry's own `output`); a duplicate row's later task is closed as a
// duplicate, never deleted. The write falls on a record the row's receipts cite: the account for a
// missing row, the later task for a duplicate one.
function runRepairPlan(input: ChangeStageInput, policy: RunRepairPolicy): BuiltPlan {
  const held = policy.controls;
  if (Array.isArray(held)) throw new Error('The run repair takes its controls from a carried part, not from a list of control rules.');
  const targets = carriedMembers(input, policy.targets, 'target');
  const controls = carriedMembers(input, held, 'control');
  const writes: Write[] = [];
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  for (const {item, record} of targets) {
    const disposition = String(item.value ?? '');
    if (disposition === 'missing-write') {
      const logs = input.tenant.transformationsFor(input.tenantId, record.id).filter((entry) => entry.field === policy.field);
      if (logs.length !== 1) throw new Error('The carried missing row ' + item.itemId + ' has ' + logs.length + ' log entries for ' + policy.field + '; the repair writes exactly one.');
      const log = logs[0]!;
      const before = record[policy.field];
      writes.push({object: policy.targets.object, recordId: record.id, field: policy.field, before: (before ?? null) as ScalarValue, after: log.output as ScalarValue});
      rows.push({cells: [String(record.name ?? record.id), 'missing', policy.field, showValue(log.output)], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: record.id}, {sourceId: 'tenant', recordId: log.id}]});
    } else if (disposition === 'duplicate-task') {
      // The member's related records are resolved from the tenant by the declared link, never from
      // the row's receipts. The duplicate pair the row decided is exactly two; anything else stops.
      const related = (policy.targets.related ?? []).filter((entry) => entry.object === 'work-item');
      if (related.length !== 1) throw new Error('The run repair declares no single related work-item object to close a duplicate task on.');
      const link = related[0]!.link;
      const tasks = input.tenant.workItems(input.tenantId).filter((entry) => String((entry as unknown as Record<string, unknown>)[link] ?? '') === record.id);
      if (tasks.length !== 2) throw new Error('The member ' + String(record.name ?? record.id) + ' has ' + tasks.length + ' related task(s); the duplicate pair the row decided is exactly two.');
      const later = [...tasks].sort((a, b) => a.failedAt.localeCompare(b.failedAt) || a.id.localeCompare(b.id)).at(-1)!;
      writes.push({object: 'work-item', recordId: later.id, field: 'state', before: later.state, after: policy.duplicateState});
      rows.push({cells: [String(record.name ?? record.id), 'duplicate', later.name, policy.duplicateState], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: record.id}, {sourceId: 'tenant', recordId: later.id}]});
    } else {
      throw new Error('A carried target of the run repair is ' + disposition + ', which the change does not repair.');
    }
  }
  if (!writes.length) throw new Error('The run repair has no write; no missing or duplicate row was handed to it.');
  const declared: Control[] = controls.map(({record}) => ({
    object: held.object, recordId: record.id, field: policy.field,
    value: (record[policy.field] ?? null) as Control['value'], why: policy.why,
  }));
  return {
    plan: {
      writeSet: {writes},
      summary: 'Repair ' + targets.length + ' record(s) from the run log, and close the later duplicate task rather than delete it.',
      tables: [{title: 'What replaying would overwrite', fields: ['Record', 'Defect', 'Place', 'New value'], rows}],
    },
    rules: [],
    scope: new Map<string, Set<string>>([[policy.targets.object, new Set([...targets, ...controls].map((member) => member.record.id))]]),
    controls: declared,
  };
}

// ------------------------------------------------------------------- A02: field-metadata change
//
// A new block at the end of the engine. The carried targets are the requests that need a change; the
// carried controls are the requests an existing field already serves. Each target writes the
// field-metadata value its disposition settled on; the controls hold the written field as it is.
function fieldMetadataChangePlan(input: ChangeStageInput, policy: FieldMetadataChangePolicy): BuiltPlan {
  const held = policy.controls;
  if (Array.isArray(held)) throw new Error('The field-metadata change takes its controls from a carried part, not from a list of control rules.');
  const targets = carriedMembers(input, policy.targets, 'target');
  // A control may cite more than one record of its object — an alternative row cites every field
  // whose consumer serves the decision — so every cited record is held, not just one.
  const controlPart = input.carried?.get(held.part);
  if (!controlPart) throw new Error('The stage carried no part ' + held.part + ', so the change has no control to hold.');
  const controls: {item: CarriedItem; record: TenantRecord}[] = controlPart.items.flatMap((item) => {
    const ids = [...new Set(item.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId])))];
    const found = ids.map((id) => recordOfObject(input.tenant, input.tenantId, held.object, id)).filter((record): record is TenantRecord => record !== null);
    const one = [...new Map(found.map((record) => [record.id, record])).values()];
    if (!one.length) throw new Error('Carried control ' + item.itemId + ' cites no ' + held.object + ' record among its receipts.');
    return one.map((record) => ({item, record}));
  });
  // A member's related record, resolved from the tenant by the declared link, never from the row's
  // receipts (ADR 0015).
  const relatedOf = (memberId: string, object: string): TenantRecord => {
    const declared = (policy.targets.related ?? []).filter((entry) => entry.object === object);
    if (declared.length !== 1) throw new Error('The change declares no single related ' + object + ' object.');
    const link = declared[0]!.link;
    const found = recordsOfObject(input.tenant, input.tenantId, object).filter((entry) => String(entry[link] ?? '') === memberId);
    if (found.length !== 1) throw new Error('The member ' + memberId + ' has ' + found.length + ' related ' + object + ' record(s); exactly one is required.');
    return found[0]!;
  };
  const raw: Write[] = [];
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  for (const {item, record} of targets) {
    const disposition = String(item.value ?? '');
    const rule = policy.writes.find((entry) => entry.disposition === disposition);
    if (!rule) throw new Error('The carried request ' + item.itemId + ' is ' + disposition + ', which the change writes nothing for.');
    const object = rule.object ?? policy.targets.object;
    const target = object === policy.targets.object ? record : relatedOf(record.id, object);
    let after: ScalarValue;
    if (rule.from === 'manager') {
      // The departed owner's manager, read from the records; the manager must be active.
      const ownerId = target.ownerUserId;
      const owner = typeof ownerId === 'string' ? input.tenant.userById(input.tenantId, ownerId) : null;
      const manager = owner?.managerUserId ? input.tenant.userById(input.tenantId, owner.managerUserId) : null;
      if (!owner || !manager || !manager.active) throw new Error('The writer ' + target.id + ' names no active manager to pass to.');
      after = manager.id;
    } else {
      after = rule.to as ScalarValue;
    }
    const before = target[rule.field];
    raw.push({object, recordId: target.id, field: rule.field, before: (before ?? null) as ScalarValue, after});
    rows.push({cells: [object === policy.targets.object ? String(record.object ?? '') + '.' + String(record.field ?? record.id) : String(target.name ?? target.id), disposition, rule.field, showValue(after)], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: target.id}]});
  }
  if (!raw.length) throw new Error('The field-metadata change has no write; no request was handed to it.');
  // Two rows may settle on the same change: the preview names each place once, and the summary
  // states that count.
  const writes = mergeWrites(raw);
  // The control place is the field a write rule writes on the targets' own object (the metadata
  // field), never whichever rule happens to be listed first.
  const controlField = policy.writes.find((entry) => (entry.object ?? policy.targets.object) === policy.targets.object)!.field;
  // A control may cite more than one record of its object (an alternative row cites every field
  // whose consumer serves the decision): every one is declared.
  const declared: Control[] = controls.map(({record}) => ({
    object: held.object, recordId: record.id, field: controlField,
    value: (record[controlField] ?? null) as Control['value'], why: policy.why,
  }));
  return {
    plan: {
      writeSet: {writes},
      summary: 'Apply ' + writes.length + ' field-metadata change(s) the requests settled on, and leave ' + controls.length + ' alternative(s) as they are.',
      tables: [{title: 'What the requests settled on', fields: ['Field', 'Decision', 'Write', 'New value'], rows}],
    },
    rules: [],
    scope: new Map<string, Set<string>>([[policy.targets.object, new Set([...targets, ...controls].map((member) => member.record.id))]]),
    controls: declared,
  };
}

// ------------------------------------------------------------------- M09: territory refresh
//
// A new block at the end of the engine. The carried targets are the approved request rows; the
// carried controls are the contested ones. Each approved account is written to the requested region
// and owner the request table names (the owner is a user record, so its id is read from the tenant);
// the contested accounts keep both fields.
function territoryRefreshPlan(input: ChangeStageInput, policy: TerritoryRefreshPolicy): BuiltPlan {
  const held = policy.controls;
  if (Array.isArray(held)) throw new Error('The territory refresh takes its controls from a carried part, not from a list of control rules.');
  const targets = carriedMembers(input, policy.targets, 'target');
  const controls = carriedMembers(input, held, 'control');
  const table = tableByColumns(input.material, [policy.columns.record, policy.columns.region, policy.columns.owner]);
  const writes: Write[] = [];
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  for (const {item, record} of targets) {
    const row = exactlyOneRow(table.rows.filter((candidate) => cell(table, candidate, policy.columns.record) === record.id), 'request row for ' + record.id);
    const region = cell(table, row, policy.columns.region);
    const ownerName = cell(table, row, policy.columns.owner);
    const owners = input.tenant.users(input.tenantId).filter((user) => user.name === ownerName);
    if (owners.length !== 1) throw new Error('The request names owner "' + ownerName + '", which matches ' + owners.length + ' users; the change routes to exactly one.');
    const owner = owners[0]!;
    writes.push({object: policy.targets.object, recordId: record.id, field: policy.regionField, before: (record[policy.regionField] ?? null) as ScalarValue, after: region});
    writes.push({object: policy.targets.object, recordId: record.id, field: policy.ownerField, before: (record[policy.ownerField] ?? null) as ScalarValue, after: owner.id});
    rows.push({cells: [String(record.name ?? record.id), region, owner.name], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: record.id}, {sourceId: 'tenant', recordId: owner.id}]});
  }
  if (!writes.length) throw new Error('The territory refresh has no write; no approved row was handed to it.');
  const declared: Control[] = controls.flatMap(({record}) => [policy.regionField, policy.ownerField].map((field) => ({object: held.object, recordId: record.id, field, value: (record[field] ?? null) as Control['value'], why: policy.why})));
  return {
    plan: {
      writeSet: {writes},
      summary: 'Apply ' + targets.length + ' approved territory change(s), and leave ' + controls.length + ' contested move(s) as they are.',
      tables: [{title: 'The approved moves', fields: ['Account', 'Region', 'Owner'], rows}],
    },
    rules: [],
    scope: new Map<string, Set<string>>([[policy.targets.object, new Set([...targets, ...controls].map((member) => member.record.id))]]),
    controls: declared,
  };
}

// ------------------------------------------------------------------- T16: rule trial
//
// A new block at the end of the engine. The carried misses are the deals the investigation cited; the
// clean deals are the accounts the material names. The trial runs the rule the material names over
// both: every miss must match the rule's typed condition, every clean deal must not. The rule is
// written through the gate only when the trial passes.
function ruleTrialPlan(input: ChangeStageInput, policy: RuleTrialPolicy): BuiltPlan {
  const {tenant, tenantId} = input;
  const columns = policy.rule.table.columns;
  const table = tableByColumns(input.material, [columns.rule, columns.condition, columns.field, columns.value]);
  // Exactly one row names the rule; the clean-deal rows carry no rule cell.
  const trialRow = exactlyOneRow(table.rows.filter((row) => cell(table, row, columns.rule) !== ''), 'trial row');
  const ruleName = cell(table, trialRow, columns.rule);
  const rule = tenant.routingRules(tenantId).find((entry) => entry.id === ruleName || entry.name === ruleName);
  if (!rule) throw new Error('The trial table names no routing rule "' + ruleName + '".');
  const condition = cell(table, trialRow, columns.condition);
  if (!condition) throw new Error('The trial table states no check.');
  const field = cell(table, trialRow, columns.field);
  const value = cell(table, trialRow, columns.value);
  if (!field || !value) throw new Error('The trial table states no typed condition to evaluate.');
  // The new typed condition, built from the run's own material exactly as routingRulePlan builds
  // its newMatch, and evaluated over the misses and the clean deals. The write contract carries a
  // scalar, so the condition string is what is written; the typed condition is what is trialled.
  const newMatch = [{field, value: scalarOf(value)}];
  // N5: the trial must test the rule the change installs. The typed condition it evaluates has to
  // equal the rule's stored `match`; otherwise the stage stops, naming both.
  const stored = (rule.match ?? []).map((entry) => ({field: entry.field, value: entry.value}));
  if (JSON.stringify(stored) !== JSON.stringify(newMatch)) {
    throw new Error('The trial evaluates ' + JSON.stringify(newMatch) + ', and the rule "' + rule.name + '" holds ' + JSON.stringify(stored) + '; the trial and the rule must agree.');
  }
  const matched = (account: Record<string, unknown>): boolean => newMatch.every((entry) => (account[entry.field] ?? null) === entry.value);
  const misses = carriedMembers(input, policy.misses, 'miss');
  const rows: {cells: string[]; sources: string[]; receipts: Receipt[]}[] = [];
  for (const {item, record} of misses) {
    const accountId = String((record as Record<string, unknown>).accountId ?? '');
    const account = tenant.accountById(tenantId, accountId);
    if (!account) throw new Error('The carried miss ' + item.itemId + ' names no account.');
    if (!matched(account as unknown as Record<string, unknown>)) throw new Error('The rule does not catch the carried miss ' + item.itemId + '; the trial fails.');
    rows.push({cells: [String((record as Record<string, unknown>).name ?? record.id), 'missed', 'caught'], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: record.id}, {sourceId: 'tenant', recordId: account.id}]});
  }
  const cleanTable = tableByColumns(input.material, [policy.clean.column]);
  for (const row of cleanTable.rows) {
    const accountId = cell(cleanTable, row, policy.clean.column);
    const account = tenant.accountById(tenantId, accountId);
    if (!account) throw new Error('The clean deal ' + accountId + ' names no account.');
    if (matched(account as unknown as Record<string, unknown>)) throw new Error('The rule catches the clean deal ' + accountId + '; the trial fails.');
    rows.push({cells: [account.name, 'clean', 'let through'], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: account.id}]});
  }
  const writes: Write[] = [{object: 'routing-rule', recordId: rule.id, field: policy.rule.field, before: rule.condition, after: condition}];
  return {
    plan: {
      writeSet: {writes},
      summary: 'Trial the check "' + condition + '" on the rule "' + rule.name + '" over ' + misses.length + ' miss(es) and ' + cleanTable.rows.length + ' clean deal(s).',
      tables: [{title: 'The trial', fields: ['Deal', 'Kind', 'Result'], rows}],
    },
    rules: [{kind: 'same-record', field: 'name', why: policy.why}],
    scope: new Map<string, Set<string>>([['routing-rule', new Set([rule.id])]]),
  };
}

// ------------------------------------------------------------------- E10: cause edit
//
// A new block at the end of the engine. The carried target is exactly one rule or message — the top
// cause — and the change writes the one field the material's table states. The other rules the same
// owner holds are the controls.
function causeEditPlan(input: ChangeStageInput, policy: Extract<ChangePolicy, {kind: 'cause-edit'}>): BuiltPlan {
  const targets = carriedMembers(input, policy.targets, 'target');
  if (targets.length !== 1) throw new Error('The change edits exactly one rule or message; ' + targets.length + ' were carried.');
  const table = tableByColumns(input.material, [policy.table.columns.value]);
  const valueRow = exactlyOneRow(table.rows, 'new-condition row');
  const value = cell(table, valueRow, policy.table.columns.value);
  if (!value) throw new Error('The change table states no new value.');
  const {record} = targets[0]!;
  const before = record[policy.field];
  const writes: Write[] = [{object: policy.targets.object, recordId: record.id, field: policy.field, before: (before ?? null) as ScalarValue, after: value}];
  return {
    plan: {
      writeSet: {writes},
      summary: 'Edit exactly one rule or message (' + record.id + '): ' + policy.field + ' becomes ' + JSON.stringify(value) + '.',
      tables: [{title: 'The rule the waste is traced to', fields: ['Record', 'Field', 'Now', 'After'], rows: [{cells: [String(record.name ?? record.id), policy.field, showValue(before), value], sources: ['tenant'], receipts: [{sourceId: 'tenant', recordId: record.id}]}]}],
    },
    rules: policy.controls,
    // The sibling rules the same owner holds are outside the target's own scope, so the control
    // search is not narrowed to the target.
    scope: new Map<string, Set<string>>(),
  };
}

// Exactly one row names the thing, or the stage stops with the count (the pattern exactlyOneAsset
// uses). A table that names the same rule, value or record twice decides nothing.
function exactlyOneRow<T>(rows: readonly T[], what: string): T {
  if (rows.length === 0) throw new Error('The change table names no ' + what + '.');
  if (rows.length > 1) throw new Error('The change table names ' + rows.length + ' ' + what + '; exactly one is required.');
  return rows[0]!;
}
