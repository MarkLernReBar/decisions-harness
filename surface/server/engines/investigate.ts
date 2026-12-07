// The investigate engine (docs/operator-surface-runtime.md, "Stage configuration"). It builds
// the timeline from the tenant's records, finds the first step where the recorded path leaves
// the expected one, and leaves the explanation to the small model. It never decides a
// divergence with a generative model: the path comparison is code.
import type {DiscardReview, FieldFill, InvestigatePolicy, InvestigateTrace, StepMatcher} from '../../src/contracts/stage-config.ts';
import {isInvestigateTrace} from '../../src/contracts/stage-config.ts';
import type {Receipt} from '../../src/contracts/stream.ts';
import type {Account, Activity, FieldHistory, IdentityMap, Lead, RoutingRule, SignedDefinition, TransformationLog} from '../tenant/model.ts';
import {norm} from '../tenant/scenarios/support.ts';
import type {TenantSource} from '../tenant/source.ts';
import {recordOfObject, recordsOfObject, type TenantRecord} from '../tenant/records.ts';
import {parseTable, type JobMaterial} from './screen.ts';

export type TraceRecordKind = 'field-history' | 'activity' | 'transformation' | 'identity-map' | 'record' | 'movement';

export interface TraceEvent {
  // The tenant record this event was read from; also the event's id on the timeline.
  eventId: string;
  recordKind: TraceRecordKind;
  when: string;
  source: string;
  text: string;
  step: string;
  receipts: Receipt[];
  // The routing rule that made the change, when a field-history record was changed by a rule.
  // Absent when no rule, or more than one, carries the name the record holds (L2).
  ruleId?: string;
  // How many routing rules carry the name a rule-made change holds. The record names the rule by
  // name only, so a name two rules share cannot say which one made the change.
  ruleMatches?: number;
  // What the record itself holds, so the cause can state the values that differ (B1).
  detail: {
    field?: string;
    oldValue?: unknown;
    newValue?: unknown;
    changedByName?: string;
    ruleCondition?: string;
    transform?: {step: string; input: unknown; output: unknown};
  };
}

// A cause decided from the records (ADR 0010, review H1): what the diverging event recorded
// against what the expected step required, with the values that differ and their receipts.
export interface TraceCause {
  causeId: string;
  text: string;
  receipts: Receipt[];
  recordIds: string[];
}

export interface TraceSubject {
  kind: 'account' | 'lead';
  id: string;
  name: string;
}

export interface TraceDivergence {
  eventId: string;
  step: string;
  // How the walk left the path (H3): 'mismatch' is the first event that is not the step expected
  // next; 'stalled' is the last event read, because the records end before the path is complete;
  // 'off-path' is an event whose step the config names as leaving a path that was complete. Absent
  // on a divergence no path walk found (E10's producer rule).
  kind?: 'mismatch' | 'stalled' | 'off-path';
  whyFirst: string;
  expectedEventIds: string[];
  // What the expected step required, in the config's own words (P4-D D3).
  wanted?: string;
}

export interface TraceResult {
  subject: TraceSubject;
  // The path the trace walked, in the config's order. Absent for a discard review, which walks none.
  expectedPath?: readonly string[];
  events: TraceEvent[];
  divergence: TraceDivergence | null;
  // The routing rule the divergence names, when it was a rule that made the change.
  ruleId: string | null;
  // The records the cause rests on: the divergence's record, its rule, and the subject.
  decidingRecordIds: string[];
  // The cause decided from the records, by code. Null when nothing diverged.
  cause: TraceCause | null;
}

export interface TraceStageInput {
  trace: InvestigatePolicy;
  material: readonly JobMaterial[];
  request: string;
  tenant: TenantSource;
  tenantId: string;
}

// ------------------------------------------------------------------------- subject lookup

export function resolveSubject(input: TraceStageInput & {trace: InvestigateTrace}): TraceSubject {
  const {trace, tenant, tenantId} = input;
  const wanted = subjectValue(input);
  if (!wanted) throw new Error('The trace found no subject to follow.');
  if (trace.subject.record === 'account') {
    const accounts = tenant.accounts(tenantId);
    const matches = trace.subject.match === 'contains'
      ? accounts.filter((account) => norm(account.name).includes(norm(wanted)))
      : accounts.filter((account) => account.normalizedName === norm(wanted));
    const found = exactlyOne(matches, 'account', wanted);
    return {kind: 'account', id: found.id, name: found.name};
  }
  const leads = tenant.leads(tenantId);
  const matches = trace.subject.match === 'contains'
    ? leads.filter((lead) => lead.normalizedCompany.includes(norm(wanted)))
    : leads.filter((lead) => lead.normalizedCompany === norm(wanted));
  const found = exactlyOne(matches, 'lead', wanted);
  return {kind: 'lead', id: found.id, name: found.company};
}

// The one record that matches, or a stop with the count (M3): the first of several would let a
// position in the tenant decide whose history is read.
function exactlyOne<T>(matches: readonly T[], kind: 'account' | 'lead', wanted: string): T {
  if (matches.length === 0) throw new Error('No ' + kind + ' matches the trace subject ' + wanted + '.');
  if (matches.length > 1) throw new Error('The ' + kind + ' "' + wanted + '" matches ' + matches.length + ' ' + kind + 's; exactly one must.');
  return matches[0]!;
}

// The record names the request carries, the most specific of them: a name that is part of a longer
// name the request also carries ("Danecroft Foods" inside "Danecroft Foods — Selby") is the longer
// one's own words, not a second subject. More than one name left is a stop (M3).
function namedInRequest(names: readonly string[], text: string, kind: 'account' | 'lead'): string {
  const present = [...new Set(names.filter((name) => name.length >= 4 && text.includes(name.toLowerCase())))];
  const specific = present.filter((name) => !present.some((other) => other.length > name.length && other.toLowerCase().includes(name.toLowerCase())));
  if (specific.length > 1) throw new Error('The request names ' + specific.length + ' ' + kind + 's (' + specific.map((name) => '"' + name + '"').join(', ') + '); exactly one must.');
  return specific[0] ?? '';
}

// The value the subject is found by: a material column's first row, or the record whose name
// the request carries.
function subjectValue(input: TraceStageInput & {trace: InvestigateTrace}): string {
  const {trace, material, request, tenant, tenantId} = input;
  const column = trace.subject.from.column;
  if (column !== undefined) {
    for (const item of material) {
      const table = parseTable(item);
      if (!table) continue;
      const index = table.header.findIndex((name) => name.trim().toLowerCase() === column.toLowerCase());
      if (index === -1) continue;
      const first = table.rows[0];
      const value = first ? (first.cells[index] ?? '').trim() : '';
      if (value) return value;
    }
    throw new Error('No attached table has the column ' + column + ' the trace subject needs.');
  }
  const text = request.toLowerCase();
  if (trace.subject.record === 'account') return namedInRequest(tenant.accounts(tenantId).map((account) => account.name), text, 'account');
  return namedInRequest(tenant.leads(tenantId).map((lead) => lead.company), text, 'lead');
}

// -------------------------------------------------------------------------- record reading

interface RawRecord {
  kind: TraceRecordKind;
  recordId: string;
  when: string;
  system: string;
  text: string;
  field?: string;
  changedByKind?: string;
  changedByName?: string;
  activityType?: string;
  activitySystem?: string;
  ruleId?: string;
  ruleMatches?: number;
  oldValue?: unknown;
  newValue?: unknown;
  ruleCondition?: string;
  transform?: {step: string; input: unknown; output: unknown};
  // The records the event rests on, when it rests on more than its own: a movement cites the
  // snapshot row and the stage definitions it was read against beside the change itself.
  receipts?: Receipt[];
  record: FieldHistory | Activity | TransformationLog | IdentityMap | TenantRecord;
}

// The one signed definition whose subject is exactly this text, or a stop with the count: a
// movement cites the one stage-definition record it was read against.
export function stageDefinitionsFor(tenant: TenantSource, tenantId: string, subject: string): SignedDefinition {
  const matches = tenant.signedDefinitions(tenantId).filter((entry) => entry.subject === subject);
  if (matches.length !== 1) throw new Error('The stage definitions "' + subject + '" match ' + matches.length + ' signed definitions; exactly one must.');
  return matches[0]!;
}

// The snapshot rows by deal name. Exactly one row per deal, or a stop with the count: two rows
// for one deal would let a position decide which baseline a movement is measured against.
export function snapshotRowsByDeal<T extends {cells: string[]}>(rows: readonly T[], dealAt: number): Map<string, T[]> {
  const byDeal = new Map<string, T[]>();
  for (const row of rows) {
    const deal = (row.cells[dealAt] ?? '').toLowerCase();
    byDeal.set(deal, [...(byDeal.get(deal) ?? []), row]);
  }
  for (const [deal, list] of byDeal) {
    if (list.length > 1) throw new Error('The snapshot holds ' + list.length + ' rows for the deal "' + deal + '"; exactly one must.');
  }
  return byDeal;
}

// The routing rules that could have made a rule-made change. The record carries the rule's name and
// no id, so the rules with that name are the candidates; when several share it, a rule whose stated
// values (its `match`) did not hold on the record it changed cannot have made the change, and the
// rest stay candidates. A rule with no stated values is not excluded. A value is read from the
// record only while it has not changed since the rule fired: a field with a later change in its
// history says nothing about what held then, so a rule that names it stays a candidate.
function rulesThatCouldHaveMade(tenant: TenantSource, tenantId: string, history: FieldHistory, name: string): RoutingRule[] {
  const named = tenant.routingRules(tenantId).filter((rule) => rule.name === name);
  if (named.length <= 1) return [...named];
  const changed = recordOfObject(tenant, tenantId, history.object, history.recordId) as Record<string, unknown> | null;
  const laterChange = (field: string): boolean => tenant.fieldHistoryOf(tenantId, history.recordId).some((entry) => entry.field === field && Date.parse(entry.at) > Date.parse(history.at));
  const holds = (rule: RoutingRule): boolean => (rule.match ?? []).every((entry) => laterChange(entry.field) || (changed !== null && (changed[entry.field] ?? null) === (entry.value ?? null)));
  const applicable = named.filter(holds);
  return applicable.length ? applicable : named;
}

function readRecords(input: TraceStageInput & {trace: InvestigateTrace}, subject: TraceSubject): RawRecord[] {
  const {trace, tenant, tenantId} = input;
  const records: RawRecord[] = [];
  const subjectIds: string[] = [subject.id];
  const childIds: string[] = [];
  const leadIds: string[] = [];
  let domain: string | null = null;

  if (subject.kind === 'account') {
    const account = tenant.accountById(tenantId, subject.id);
    domain = account?.domain ?? null;
    for (const child of tenant.childrenOf(tenantId, subject.id)) childIds.push(child.id);
    if (domain) for (const lead of tenant.leadsByDomain(tenantId, domain)) leadIds.push(lead.id);
  }

  const scope = (of: readonly string[]): string[] => [
    ...(of.includes('subject') ? subjectIds : []),
    ...(of.includes('children') ? childIds : []),
    ...(of.includes('leads-by-domain') ? leadIds : []),
  ];

  for (const source of trace.sources) {
    if (source.kind === 'activity') {
      for (const id of scope(source.of)) {
        for (const activity of tenant.activitiesOf(tenantId, id)) {
          records.push({
            kind: 'activity', recordId: activity.id, when: activity.when, system: activity.system,
            text: activity.detail, activityType: activity.type, activitySystem: activity.system, record: activity,
          });
        }
      }
    }
    if (source.kind === 'field-history') {
      for (const id of scope(source.of)) {
        for (const history of tenant.fieldHistoryOf(tenantId, id)) {
          const by = history.changedBy;
          // The record names the rule by name only. One rule with that name is the rule; more than
          // one is narrowed to the rules whose stated values hold on the changed record, and a name
          // still shared is a stop if the change turns out to be the divergence (L2).
          const rules = by.kind === 'rule' ? rulesThatCouldHaveMade(tenant, tenantId, history, by.name) : [];
          const rule = rules.length === 1 ? rules[0] : undefined;
          records.push({
            kind: 'field-history', recordId: history.id, when: history.at, system: 'salesforce',
            text: history.field + ' changed to ' + String(history.newValue) + changedByPhrase(history),
            field: history.field, changedByKind: by.kind,
            changedByName: by.kind === 'user' ? by.userId : by.kind === 'rule' || by.kind === 'integration' ? by.name : undefined,
            oldValue: history.oldValue, newValue: history.newValue,
            ruleCondition: rule?.condition,
            ruleId: rule?.id, ...(by.kind === 'rule' ? {ruleMatches: rules.length} : {}), record: history,
          });
        }
      }
    }
    if (source.kind === 'identity-map') {
      for (const id of scope(source.of)) {
        for (const mapping of tenant.identityOf(tenantId, id)) {
          records.push({
            kind: 'identity-map', recordId: mapping.id, when: mapping.mappedAt, system: mapping.source,
            text: 'The event ' + mapping.externalId + ' was mapped to the record by ' + mapping.method + '.',
            record: mapping,
          });
        }
      }
    }
    if (source.kind === 'transformation') {
      for (const id of scope(source.of)) {
        for (const mapping of tenant.identityOf(tenantId, id)) {
          for (const transformation of tenant.transformationsFor(tenantId, mapping.externalId)) {
            records.push({
              kind: 'transformation', recordId: transformation.id, when: transformation.at, system: 'marketing',
              text: 'The transform ' + transformation.step + ' set ' + transformation.field + ' to ' + String(transformation.output) + '.',
              field: transformation.field, oldValue: transformation.input, newValue: transformation.output,
              transform: {step: transformation.step, input: transformation.input, output: transformation.output},
              record: transformation,
            });
          }
        }
      }
    }
    if (source.kind === 'movement') {
      // A pipeline movement: the last review's snapshot, read from the run's material, against the
      // object's own field history since, with the stage definitions the CRM keeps. Each recorded
      // change that is large enough becomes an event, so the trace compares the snapshot with the
      // history rather than asserting the comparison. The event cites the snapshot row, the stage
      // definitions and the changed object beside the change itself.
      const spec = source.movement!;
      const item = input.material.find((entry) => (entry.id + ' ' + entry.title).toLowerCase().includes(spec.snapshot.material.toLowerCase()));
      if (!item) throw new Error('No attached material carries the review snapshot "' + spec.snapshot.material + '".');
      const table = parseTable(item);
      if (!table) throw new Error('The review snapshot "' + item.id + '" is not a delimited table.');
      const at = new Map<string, number>();
      table.header.forEach((name, index) => at.set(name.trim().toLowerCase(), index));
      const column = (name: string): number => {
        const index = at.get(name.toLowerCase());
        if (index === undefined) throw new Error('The review snapshot has no column ' + name + '.');
        return index;
      };
      const dealAt = column(spec.snapshot.columns.deal);
      const stageAt = column(spec.snapshot.columns.stage);
      const amountAt = column(spec.snapshot.columns.amount);
      const asOfAt = column(spec.snapshot.columns.asOf);
      // The stage definitions: exactly one signed definition whose subject is exactly this text.
      const definitions = stageDefinitionsFor(tenant, tenantId, spec.stageDefinitions.subject);
      // Exactly one snapshot row per deal name; two rows for one deal stop the stage.
      const snapshotRows = table.rows.map((row) => ({cells: row.cells.map((value) => value.trim()), line: row.line}));
      const byDeal = snapshotRowsByDeal(snapshotRows, dealAt);
      // The date the review was taken, from the snapshot's own column: a real export carries it,
      // and it is what settles whether a deal missing from the snapshot is new or was missed.
      const asOfDay = (snapshotRows[0]?.cells[asOfAt] ?? '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(asOfDay)) throw new Error('The review snapshot states no calendar date in column ' + spec.snapshot.columns.asOf + ' (' + (asOfDay || 'empty') + ').');
      const asOfIso = asOfDay + 'T00:00:00.000Z';
      const dayOf = (value: string): string => value.slice(0, 10);
      // A record id is written as the name of the record it is, and that record is cited. A user
      // id is the person's name; any other id stays itself.
      const asName = (value: unknown): string => value === null || value === undefined ? 'no one' : (tenant.userById(tenantId, String(value))?.name ?? String(value));
      for (const accountId of scope(source.of)) {
        for (const opportunity of tenant.opportunitiesOf(tenantId, accountId)) {
          const snapshot = (byDeal.get(opportunity.name.toLowerCase()) ?? [])[0];
          if (!snapshot) {
            // A deal the snapshot does not hold is one of three cases, settled by its own dates:
            // created after the review (new since it), closed on or before the review (not the
            // pipeline the review held), or open at the review but missing from its snapshot.
            if (typeof opportunity.amount !== 'number') continue;
            const createdOn = dayOf(opportunity.createdAt);
            const closedOn = opportunity.closedAt === null ? null : dayOf(opportunity.closedAt);
            if (createdOn > asOfDay) {
              if (opportunity.amount < spec.threshold) continue;
              const text = opportunity.name + ': not in the last review; now ' + opportunity.stage + ' at ' + opportunity.amount + '.';
              records.push({
                kind: 'movement', recordId: opportunity.id, when: opportunity.createdAt, system: 'tenant', text,
                receipts: [
                  {sourceId: item.id, recordId: item.id, excerpt: 'not in the snapshot'},
                  {sourceId: 'signed-definitions', recordId: definitions.id, excerpt: definitions.subject},
                  {sourceId: 'tenant', recordId: opportunity.id, excerpt: opportunity.name},
                ],
                record: opportunity,
              });
              continue;
            }
            if (closedOn !== null && closedOn <= asOfDay) continue;
            if (opportunity.amount < spec.threshold) continue;
            const text = opportunity.name + ': open at the last review but missing from its snapshot; now ' + opportunity.stage + ' at ' + opportunity.amount + '.';
            records.push({
              kind: 'movement', recordId: opportunity.id, when: asOfIso, system: 'tenant', text,
              receipts: [
                {sourceId: item.id, recordId: item.id, excerpt: 'missing from the snapshot as of ' + asOfDay},
                {sourceId: 'signed-definitions', recordId: definitions.id, excerpt: definitions.subject},
                {sourceId: 'tenant', recordId: opportunity.id, excerpt: opportunity.name},
              ],
              record: opportunity,
            });
            continue;
          }
          const snapshotText = (snapshot.cells[stageAt] ?? '') + ' at ' + (snapshot.cells[amountAt] ?? '') + ' as of ' + asOfDay;
          for (const history of tenant.fieldHistoryOf(tenantId, opportunity.id)) {
            if (!['stage', 'amount', 'ownerId'].includes(history.field)) continue;
            if (history.field === 'amount' && !(typeof history.oldValue === 'number' && typeof history.newValue === 'number' && Math.abs(history.newValue - history.oldValue) >= spec.threshold)) continue;
            const phrase = history.field === 'ownerId'
              ? 'the owner moved from ' + asName(history.oldValue) + ' to ' + asName(history.newValue)
              : 'the ' + history.field + ' moved from ' + String(history.oldValue) + ' to ' + String(history.newValue);
            const text = opportunity.name + ': ' + phrase + ', against the snapshot (' + snapshotText + ') and the stage definitions "' + definitions.subject + '".';
            const people: Receipt[] = history.field === 'ownerId'
              ? [history.oldValue, history.newValue].flatMap((value) => (value === null || value === undefined || tenant.userById(tenantId, String(value)) === null ? [] : [{sourceId: 'tenant', recordId: String(value)} as Receipt]))
              : [];
            records.push({
              kind: 'movement', recordId: history.id, when: history.at, system: 'salesforce', text,
              receipts: [
                {sourceId: item.id, recordId: item.id + '#r' + snapshot.line, excerpt: snapshotText.slice(0, 200)},
                {sourceId: 'signed-definitions', recordId: definitions.id, excerpt: definitions.subject},
                {sourceId: 'tenant', recordId: opportunity.id, excerpt: opportunity.name},
                {sourceId: 'tenant', recordId: history.id, excerpt: text.slice(0, 200)},
                ...people,
              ],
              record: history,
            });
          }
        }
      }
    }
    if (source.kind === 'record') {
      // The record itself is the event, so eventId is the record's own id and a cause that rests
      // on it cites that id: the subject's own account (E15's settled parent), or the records of
      // the object related to the subject by their own account id (N06's disputed deal).
      const object = source.object ?? '';
      // The records of the object related to the scoped accounts: the subject's own record, or the
      // records of that object whose own account id is one the source scoped (the subject's and,
      // when asked, its children's). A record of no scoped account is never read.
      const scopedIds = new Set(scope(source.of));
      const related = object === 'account'
        ? [...scopedIds].map((id) => recordOfObject(tenant, tenantId, 'account', id)).filter((entry): entry is TenantRecord => entry !== null)
        : recordsOfObject(tenant, tenantId, object).filter((entry) => scopedIds.has(String((entry as Record<string, unknown>).accountId ?? '')));
      for (const record of related) {
        records.push({
          kind: 'record', recordId: String(record.id), when: recordWhenOf(record, tenant, tenantId), system: 'tenant',
          text: recordTextOf(object, record, tenant, tenantId),
          record,
        });
      }
    }
  }
  return records;
}

// When a read record happened, from its own dates: an account or opportunity was created at
// `createdAt`; anything else falls back to the tenant's instant rather than the wall clock.
function recordWhenOf(record: TenantRecord, tenant: TenantSource, tenantId: string): string {
  const created = record.createdAt;
  if (typeof created === 'string') return created;
  const at = record.at;
  if (typeof at === 'string') return at;
  return tenant.asOf(tenantId) ?? new Date(0).toISOString();
}

// What a read record states, in its own fields, for the timeline and the cause text.
function recordTextOf(object: string, record: TenantRecord, tenant: TenantSource, tenantId: string): string {
  if (object === 'account') {
    const parent = typeof record.parentId === 'string' ? tenant.accountById(tenantId, record.parentId) : null;
    const link = parent ? 'the CRM links it under ' + parent.name : 'the CRM links it under no parent';
    return String(record.name) + ' — ' + String(record.status) + ', implementation ' + String(record.implementation) + '; ' + link + '.';
  }
  if (object === 'opportunity') {
    const state = record.open === true ? 'an open opportunity' : 'a closed opportunity';
    const amount = typeof record.amount === 'number' ? ' at ' + record.amount : '';
    const booked = record.commissionCloseDate === null || record.commissionCloseDate === undefined ? '' : '; the commission was booked on ' + String(record.commissionCloseDate);
    const credit = record.commissionPaid === true ? ' and already paid' : record.commissionPaid === false ? ' and not yet paid' : '';
    return String(record.name) + ' — ' + String(record.stage) + '; ' + state + amount + booked + credit + '.';
  }
  return String(record.id);
}

const changedByPhrase = (history: FieldHistory): string => {
  const by = history.changedBy;
  if (by.kind === 'rule') return ' by the rule "' + by.name + '"';
  if (by.kind === 'integration') return ' by ' + by.name;
  return '';
};

// -------------------------------------------------------------------------- classification

const matcherFits = (matcher: StepMatcher, record: RawRecord): boolean => {
  if (matcher.source !== record.kind) return false;
  if (matcher.source === 'activity') {
    if (matcher.type !== record.activityType) return false;
    if (matcher.system !== undefined && matcher.system !== record.activitySystem) return false;
  }
  if (matcher.source === 'field-history') {
    if (matcher.field !== undefined && matcher.field !== record.field) return false;
    if (matcher.changedBy !== undefined && matcher.changedBy !== record.changedByKind) return false;
  }
  return true;
};

const classify = (steps: readonly StepMatcher[], record: RawRecord): string =>
  steps.find((matcher) => matcherFits(matcher, record))?.step ?? 'other';

// ------------------------------------------------------------------------------- the trace

// The investigate engine's entry: the trace, or one of the new kinds (wave 2, W1).
export function runTrace(input: TraceStageInput): TraceResult {
  if (!isInvestigateTrace(input.trace)) throw new Error('The trace engine runs an investigate trace, not a discard review.');
  return investigateTrace({...input, trace: input.trace});
}

function investigateTrace(input: TraceStageInput & {trace: InvestigateTrace}): TraceResult {
  const subject = resolveSubject(input);
  const records = readRecords(input, subject).map((record): TraceEvent => ({
    eventId: record.recordId,
    recordKind: record.kind,
    when: record.when,
    source: record.system,
    text: record.text,
    step: classify(input.trace.steps, record),
    receipts: record.receipts ?? [{sourceId: record.system, recordId: record.recordId, excerpt: record.text.slice(0, 200)}],
    ...(record.ruleId ? {ruleId: record.ruleId} : {}),
    ...(record.ruleMatches === undefined ? {} : {ruleMatches: record.ruleMatches}),
    detail: {
      ...(record.field === undefined ? {} : {field: record.field}),
      ...(record.oldValue === undefined ? {} : {oldValue: record.oldValue}),
      ...(record.newValue === undefined ? {} : {newValue: record.newValue}),
      ...(record.changedByName === undefined ? {} : {changedByName: record.changedByName}),
      ...(record.ruleCondition === undefined ? {} : {ruleCondition: record.ruleCondition}),
      ...(record.transform === undefined ? {} : {transform: record.transform}),
    },
  }));
  const events = records.sort((a, b) => Date.parse(a.when) - Date.parse(b.when) || a.eventId.localeCompare(b.eventId));

  const expected = input.trace.expectedPath;
  const offPath = new Set(input.trace.offPath ?? []);
  let cursor = 0;
  const satisfied: string[] = [];
  let divergence: TraceDivergence | null = null;
  const inOrder = (before: readonly TraceEvent[]): string => (before.length ? 'The ' + before.length + ' event(s) before it are ' + before.map((entry) => '"' + entry.step + '"').join(', ') + ' in order.' : 'No recorded event comes before it.');
  for (const [position, event] of events.entries()) {
    const before = events.slice(0, position);
    if (cursor >= expected.length) {
      // Every expected step has been met in order: the path is complete and a later event is not a
      // divergence, unless the config names its step as one that leaves a complete path (H3).
      if (!offPath.has(event.step)) continue;
      divergence = {
        eventId: event.eventId,
        step: event.step,
        kind: 'off-path',
        whyFirst: 'The expected path was complete after "' + expected[expected.length - 1] + '". "' + event.step + '" is a step that leaves it, and this event is one. ' + inOrder(before),
        expectedEventIds: [...satisfied],
        wanted: describeMatcher(input.trace.steps.find((matcher) => matcher.step === event.step)),
      };
      break;
    }
    if (event.step === expected[cursor]) {
      satisfied.push(event.eventId);
      cursor += 1;
      continue;
    }
    const wantedStep = expected[cursor]!;
    divergence = {
      eventId: event.eventId,
      step: wantedStep,
      kind: 'mismatch',
      whyFirst: 'It is the first event that does not leave the record at "' + wantedStep + '". ' + inOrder(before),
      expectedEventIds: [...satisfied],
      wanted: describeMatcher(input.trace.steps.find((matcher) => matcher.step === wantedStep)),
    };
    break;
  }
  // The records end before the path is complete and nothing left it: the divergence is the last
  // event read, and the step expected next is the one nothing follows it with (H3).
  const lastEvent = events.at(-1);
  if (!divergence && cursor < expected.length && lastEvent) {
    const wantedStep = expected[cursor]!;
    divergence = {
      eventId: lastEvent.eventId,
      step: wantedStep,
      kind: 'stalled',
      whyFirst: 'The records end here with the path unfinished: no event of "' + wantedStep + '" follows this event. ' + inOrder(events.slice(0, -1)),
      expectedEventIds: [...satisfied],
      wanted: describeMatcher(input.trace.steps.find((matcher) => matcher.step === wantedStep)),
    };
  }

  const divergenceEvent = divergence ? events.find((event) => event.eventId === divergence.eventId) : undefined;
  // A rule is cited by the one rule that carries the name the record holds; two with that name
  // cannot say which one made the change (L2).
  if (divergenceEvent && divergenceEvent.ruleMatches !== undefined && divergenceEvent.ruleMatches > 1) {
    throw new Error('The rule "' + (divergenceEvent.detail.changedByName ?? '') + '" matches ' + divergenceEvent.ruleMatches + ' routing rules; exactly one must.');
  }
  const ruleId = divergenceEvent?.ruleId ?? null;
  const decidingRecordIds = [...new Set([...(divergenceEvent ? [divergenceEvent.eventId] : []), ...(ruleId ? [ruleId] : []), subject.id])];
  // The step the divergence expected may have happened after it (H2): the first later event of that step.
  const laterEvent = divergence && divergenceEvent && divergence.kind === 'mismatch'
    ? events.slice(events.indexOf(divergenceEvent) + 1).find((entry) => entry.step === divergence.step)
    : undefined;
  const base = divergence && divergenceEvent ? causeOf(input.trace, divergence, divergenceEvent, subject, laterEvent) : null;
  // Wave 2, W4: the records the trace's `evidence` names join the cause beside its divergence
  // event, so a later stage carries the source records a cause cites by object. A trace that names
  // no evidence leaves its cause exactly as it was.
  const evidence = base ? causeEvidenceOf(input, events, base) : [];
  const cause = base && evidence.length ? {...base, receipts: [...base.receipts, ...evidence], recordIds: [...new Set([...base.recordIds, ...evidence.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))])]} : base;
  return {subject, expectedPath: [...expected], events, divergence, ruleId, decidingRecordIds, cause};
}

// What an expected step requires, in the config's own terms.
const describeMatcher = (matcher: StepMatcher | undefined): string => {
  if (!matcher) return 'the next expected step';
  if (matcher.source === 'field-history') return 'a field-history change to ' + (matcher.field ?? matcher.changedBy ?? 'the record');
  if (matcher.source === 'activity') return 'an activity of type ' + matcher.type + (matcher.system ? ' from ' + matcher.system : '');
  if (matcher.source === 'identity-map') return 'an identity-map record';
  if (matcher.source === 'record') return 'the record of the account or object the trace follows';
  if (matcher.source === 'movement') return 'a movement of the pipeline since the last review';
  return 'a transformation record';
};

const show = (value: unknown): string => (value === null || value === undefined ? 'nothing' : typeof value === 'string' ? value : JSON.stringify(value));

// Decide the cause from the records: the diverging event's own values against the expected
// step's requirement, with receipts for the records it rests on. "Never happened" is said only
// when no event of the expected step follows the divergence; when one does, the cause says it
// happened later and cites both records (H2).
function causeOf(trace: InvestigateTrace, divergence: TraceDivergence, event: TraceEvent, subject: TraceSubject, later?: TraceEvent): TraceCause {
  const requirement = describeMatcher(trace.steps.find((matcher) => matcher.step === divergence.step));
  const {detail} = event;
  // A cause cites its subject and its evidence together (ADR 0015). A divergence that is a record
  // rests on that one record, never on the other records the trace placed beside it.
  const receipts: Receipt[] = [{sourceId: 'tenant', recordId: event.eventId, excerpt: event.text.slice(0, 200)}];
  const kind = divergence.kind ?? 'mismatch';
  const expectedStep = 'The expected step "' + divergence.step + '" (' + requirement + ')';
  let text: string;
  const happened = later ? 'happened later, at ' + later.eventId + ', after ' + event.eventId : 'never happened';
  if (later && kind === 'mismatch') receipts.push({sourceId: 'tenant', recordId: later.eventId, excerpt: later.text.slice(0, 200)});
  if (detail.transform && kind === 'mismatch') {
    text = 'The transform ' + detail.transform.step + ' set ' + (detail.field ?? 'the field') + ' to ' + show(detail.transform.output)
      + ' (from ' + show(detail.transform.input) + ') before the event was ' + divergence.step + '; the expected step "' + divergence.step + '" (' + requirement + ') ' + happened + '.';
  } else {
    const changed = detail.field !== undefined;
    const lead = changed
      ? 'The ' + detail.field + ' changed from ' + show(detail.oldValue) + ' to ' + show(detail.newValue)
        + (detail.changedByName ? ' by ' + detail.changedByName : '') + (detail.ruleCondition ? ', whose rule says: "' + detail.ruleCondition + '"' : '') + '.'
      : event.text;
    const left = changed ? ', so ' + subject.name + ' left the path here.' : '.';
    if (kind === 'off-path') {
      text = lead + ' The path was already complete before this event; a "' + divergence.step + '" (' + requirement + ') after it is off the path.';
    } else if (kind === 'stalled') {
      text = lead + ' The records end here, and nothing of ' + lowerFirst(expectedStep) + ' follows.';
    } else if (later) {
      text = lead + ' ' + expectedStep + ' did not happen here: it ' + happened + left;
    } else {
      text = lead + ' ' + expectedStep + ' ' + happened + left;
    }
  }
  if (event.ruleId) receipts.push({sourceId: 'tenant', recordId: event.ruleId, field: 'condition', excerpt: detail.ruleCondition?.slice(0, 200)});
  return {causeId: 'cause-' + event.eventId, text, receipts, recordIds: receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))};
}

// The prompt the explanation model is given: the timeline with each event's id, the expected
// path, the marked divergence and the cause code decided from the records. The model writes
// prose only, and cites an event id only in the word that names it (contract round 5).
export function explanationMessages(trace: InvestigateTrace, result: TraceResult): {role: 'system' | 'user'; content: string}[] {
  const timeline = result.events.map((event) => ({id: event.eventId, when: event.when, source: event.source, step: event.step, text: event.text}));
  return [
    {
      role: 'system',
      content: 'You explain, in two or three plain sentences, why a record\'s path diverged from the path it should have taken. '
        + 'Use only the events supplied, and rely on the cause that was decided from the records. '
        + 'When you name an event, write its id exactly as given, once, in the word that names it. '
        + 'Do not invent a record, a person or a date.',
    },
    {
      role: 'user',
      content: JSON.stringify({
        subject: result.subject.name,
        expectedPath: trace.expectedPath,
        firstDivergence: result.divergence ? {step: result.divergence.step, whyFirst: result.divergence.whyFirst} : null,
        causeDecidedFromTheRecords: result.cause?.text ?? null,
        timeline,
      }),
    },
  ];
}

// The facts a trace establishes for the jobs whose criteria name them (P4-D D3). Every value is
// phrased by code from the trace's own events, and every receipt cites the record it read.
export type TraceFieldFinding =
  | 'divergence-screen' | 'divergence-assumption'
  | 'invalid-comparison' | 'comparison-removal'
  | 'recorded-compliance' | 'leads-actually-worked';

// Every receipt the events carry, or null when any of them carries none: a value with no receipt
// cannot be established, so the runtime asks the operator rather than citing a record that was
// not read (rule 7).
const receiptsOf = (events: readonly TraceEvent[]): Receipt[] | null => {
  const receipts: Receipt[] = [];
  for (const event of events) {
    if (!event.receipts.length) return null;
    receipts.push(...event.receipts);
  }
  return receipts.length ? receipts : null;
};

// A record's own words, quoted after a phrase that would otherwise leave them capitalized mid-
// sentence.
const lowerFirst = (text: string): string => (text.length ? text.charAt(0).toLowerCase() + text.slice(1) : text);

// The operator's own material, read by the role its id or title carries. The facts are the
// `key: value` lines the material states; a role the material does not carry, or a material
// with no such line, establishes nothing.
function readMaterial(material: readonly JobMaterial[] | undefined, role: string | undefined): {facts: Map<string, string>; receipts: Receipt[]; item: JobMaterial} | null {
  if (!material || !role) return null;
  const wanted = role.toLowerCase();
  const item = material.find((entry) => (entry.id + ' ' + entry.title).toLowerCase().includes(wanted));
  if (!item) return null;
  const facts = new Map<string, string>();
  for (const line of item.text.split('\n')) {
    const match = /^\s*([^:]+?)\s*:\s*(.+?)\s*$/.exec(line);
    if (match) facts.set(match[1]!.toLowerCase(), match[2]!);
  }
  return {facts, receipts: [{sourceId: item.id, recordId: item.id}], item};
}

// A whole number a readout states, or null when it states none.
const countOf = (value: string | undefined): number | null => (value !== undefined && /^\d[\d,]*$/.test(value.trim()) ? Number(value.replace(/,/g, '')) : null);

// What the readout's own comparison line and figures state (M2). The comparison is invalid only
// when it is stated over the sent count while some of the sent bounced. Figures that do not
// reconcile are a mismatch the operator is told about, not a verdict on the comparison. A readout
// that states no comparison, or no figure the check needs, states nothing to read.
interface ReadoutComparison {
  text: string;
  sent: number;
  delivered: number;
  bounced: number;
  denominator: number;
  // The comparison is stated over the sent while some of the sent bounced.
  overSent: boolean;
  // sent less bounced is not the delivered the readout states, with the arithmetic in words.
  unreconciled: string | null;
}
function readoutComparison(readout: {facts: Map<string, string>}): ReadoutComparison | null {
  const text = readout.facts.get('comparison');
  const sent = countOf(readout.facts.get('sent'));
  const delivered = countOf(readout.facts.get('delivered'));
  const bounced = countOf(readout.facts.get('bounced'));
  const ratio = text === undefined ? null : /(\d[\d,]*)\s*\/\s*(\d[\d,]*)/.exec(text);
  if (!text || !ratio || sent === null || delivered === null || bounced === null) return null;
  const denominator = Number(ratio[2]!.replace(/,/g, ''));
  const overSent = denominator === sent && denominator !== delivered && bounced > 0;
  const unreconciled = sent - bounced === delivered ? null : sent + ' sent less ' + bounced + ' bounced is ' + (sent - bounced) + ', not the ' + delivered + ' delivered';
  return {text, sent, delivered, bounced, denominator, overSent, unreconciled};
}

// The label's own words and the figure the material states after it ("Leads accepted: 63").
function reportedFigure(text: string, label: string): {label: string; count: number} | null {
  const found = new RegExp('(' + label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[^:\\n]*):\\s*(\\d[\\d,]*)', 'i').exec(text);
  return found ? {label: found[1]!, count: Number(found[2]!.replace(/,/g, ''))} : null;
}

// A value is one line the contract holds to 600 characters; one that does not fit is not recorded,
// so the runtime asks the operator.
const fits = (value: string): string | null => (value.length <= 600 ? value : null);

// What a leads-actually-worked finding counts as work, from the config's trace-finding fill.
export type WorkSpec = NonNullable<Extract<FieldFill, {from: 'trace-finding'}>['work']>;

// Null when the trace does not hold what the finding needs: the runtime asks the operator
// instead of recording a value that says nothing (rule 3).
export function traceFieldValue(finding: TraceFieldFinding, trace: TraceResult, step?: string, material?: readonly JobMaterial[], materialRole?: string, work?: WorkSpec): {value: string; receipts: Receipt[]} | null {
  const divergence = trace.divergence;
  const event = divergence ? trace.events.find((entry) => entry.eventId === divergence.eventId) : undefined;
  switch (finding) {
    case 'divergence-screen': {
      // The source exactly as the record carries it; the engine holds no display name of its own.
      const receipts = event ? receiptsOf([event]) : null;
      return event && receipts ? {value: event.source + ' — the screen the rep used at the divergence.', receipts} : null;
    }
    case 'divergence-assumption': {
      // The process's stated order (the config's expected path) against the order the records show
      // (M1). Each stated step is read at its first record, and the verdict comes from the order of
      // those steps: a pair either came in the stated order or did not. A stated step with no
      // record gives no verdict (traceFieldGap says which). A record between two stated steps is
      // cited; it decides Overturned only when it is a step the config places and the process does
      // not state (T15's email), never a repeat of a stated step or a record the config does not place.
      const stated = trace.expectedPath;
      if (!stated || stated.length < 2 || !trace.events.length) return null;
      const at = stated.map((name) => ({name, index: trace.events.findIndex((entry) => entry.step === name)}));
      if (at.some((entry) => entry.index === -1)) return null;
      const named = (entry: TraceEvent): string => '"' + entry.step + '"' + (entry.step === 'other' ? ' (a record the config does not place)' : '') + ' from ' + entry.source + ' (' + entry.eventId + ')';
      const quoted = (entry: {name: string; index: number}): string => '"' + entry.name + '" (' + trace.events[entry.index]!.eventId + ')';
      const held: string[] = [];
      const differed: string[] = [];
      const alsoBetween: string[] = [];
      const cited = new Map<string, TraceEvent>();
      for (const entry of at) cited.set(trace.events[entry.index]!.eventId, trace.events[entry.index]!);
      for (const [position, first] of at.slice(0, -1).entries()) {
        const second = at[position + 1]!;
        if (first.index > second.index) {
          differed.push(quoted(first) + ' came after "' + second.name + '" (' + trace.events[second.index]!.eventId + ')');
          continue;
        }
        held.push(quoted(first) + ' came before ' + quoted(second));
        for (const between of trace.events.slice(first.index + 1, second.index)) {
          cited.set(between.eventId, between);
          if (between.step !== 'other' && !stated.includes(between.step)) differed.push(named(between) + ' came between "' + first.name + '" and "' + second.name + '"');
          else alsoBetween.push(named(between) + ' came between "' + first.name + '" and "' + second.name + '"');
        }
      }
      const receipts = receiptsOf([...cited.values()]);
      if (!receipts) return null;
      const process = stated.map((name) => '"' + name + '"').join(', then ');
      const also = alsoBetween.length ? ' Also on the timeline: ' + alsoBetween.join('; ') + '.' : '';
      const value = differed.length
        ? 'Overturned — the proposed process runs ' + process + '. ' + (held.length ? 'What held: ' + held.join('; ') + '. ' : '') + 'What differed: ' + differed.join('; ') + '.' + also
        : 'Confirmed — the records follow the proposed process in its stated order: ' + at.map(quoted).join(', ') + '.' + also;
      const recorded = fits(value);
      return recorded ? {value: recorded, receipts} : null;
    }
    case 'invalid-comparison': {
      // Only what the readout's own comparison line and figures show, and the bounce records that
      // back them (M2). A comparison over the delivered, or no comparison, is not called invalid:
      // the runtime asks the operator, and traceFieldGap says why.
      const readout = readMaterial(material, materialRole ?? 'readout');
      const comparison = readout ? readoutComparison(readout) : null;
      if (!readout || !comparison?.overSent) return null;
      const bounces = trace.events.filter((entry) => entry.step === 'bounced');
      const bounceReceipts = bounces.length ? receiptsOf(bounces) : [];
      if (!bounceReceipts) return null;
      const value = "The readout's comparison is invalid: its denominator is the " + comparison.sent + ' sent, and the readout counts ' + comparison.bounced + ' bounced.' + (bounces.length ? ' The bounce record shows ' + lowerFirst(bounces[0]!.text) : '');
      const recorded = fits(value);
      return recorded ? {value: recorded, receipts: [...readout.receipts, ...bounceReceipts]} : null;
    }
    case 'comparison-removal': {
      // The removal states what the records support: the comparison on its stated denominator. It
      // names no replacement; the job writes nothing.
      const readout = readMaterial(material, materialRole ?? 'readout');
      const comparison = readout ? readoutComparison(readout) : null;
      if (!readout || !comparison?.overSent) return null;
      const bounces = trace.events.filter((entry) => entry.step === 'bounced');
      const bounceReceipts = bounces.length ? receiptsOf(bounces) : [];
      if (!bounceReceipts) return null;
      const recorded = fits('Remove the comparison "' + comparison.text + '" from the readout: its stated denominator is the ' + comparison.sent + ' sent, and the readout counts ' + comparison.bounced + ' of them bounced.');
      return recorded ? {value: recorded, receipts: [...readout.receipts, ...bounceReceipts]} : null;
    }
    case 'recorded-compliance': {
      const accepted = step ? trace.events.find((entry) => entry.step === step) : undefined;
      const receipts = accepted ? receiptsOf([accepted]) : null;
      return accepted && receipts ? {value: 'Recorded compliance: ' + accepted.text + ' (recorded ' + accepted.when + ').', receipts} : null;
    }
    case 'leads-actually-worked': {
      // Only events of the config's work step are work (H1). A note, a page view or a review after
      // the acceptance never is, so none of them is listed; with no work the value says so and
      // cites the acceptance and the last record read.
      const accepted = step ? trace.events.find((entry) => entry.step === step) : undefined;
      const last = trace.events.at(-1);
      if (!accepted || !last || !work) return null;
      const worked = trace.events.filter((entry) => entry.step === work.step && Date.parse(entry.when) > Date.parse(accepted.when));
      const receipts = receiptsOf(worked.length ? [accepted, ...worked] : [...new Set([accepted, last])]);
      if (!receipts) return null;
      // The material's own count of the leads worked, when the config names its labels and the
      // material states them: the field names leads, and the trace follows one.
      const report = work.report ? readMaterial(material, materialRole) : null;
      const total = report && work.report ? reportedFigure(report.item.text, work.report.total) : null;
      const counted = report && work.report ? reportedFigure(report.item.text, work.report.worked) : null;
      const reported = report && total && counted ? ' For the whole batch, the ' + report.item.title + ' states ' + counted.count + ' of ' + total.count + ' leads worked ("' + counted.label + ': ' + counted.count + '").' : '';
      const value = (worked.length
        ? 'The work after the acceptance of ' + trace.subject.name + ': ' + worked.map((entry) => entry.text).join(' ')
        : 'No call, email or meeting followed the acceptance of ' + trace.subject.name + ' (' + accepted.eventId + ', ' + accepted.when + '); the last record read is ' + last.eventId + '.') + reported;
      const recorded = fits(value);
      return recorded ? {value: recorded, receipts: report && reported ? [...receipts, ...report.receipts] : receipts} : null;
    }
  }
}

// Why a finding is not established, for the operator's question: what the records lack or
// disagree on. Null when the finding is not established for a reason the default question covers.
export function traceFieldGap(finding: TraceFieldFinding, trace: TraceResult, _step?: string, material?: readonly JobMaterial[], materialRole?: string): string | null {
  if (finding === 'divergence-assumption') {
    const stated = trace.expectedPath ?? [];
    const missing = stated.filter((name) => !trace.events.some((entry) => entry.step === name));
    return missing.length
      ? 'The proposed process states ' + missing.map((name) => '"' + name + '"').join(' and ') + ', and the records hold no record of ' + (missing.length > 1 ? 'them' : 'it') + ', so they cannot show whether the process was confirmed or overturned.'
      : null;
  }
  if (finding === 'invalid-comparison' || finding === 'comparison-removal') {
    const readout = readMaterial(material, materialRole ?? 'readout');
    if (!readout) return null;
    const comparison = readoutComparison(readout);
    if (!comparison) return 'The readout states no comparison, or no sent, delivered and bounced figure, that the records can check.';
    if (comparison.overSent) return null;
    return (comparison.unreconciled ? "The readout's figures do not reconcile: " + comparison.unreconciled + '. ' : '')
      + 'Its comparison is over ' + comparison.denominator + ', not the ' + comparison.sent + ' sent, so the records do not show it is invalid.';
  }
  return null;
}

export type {Account, Lead};

// ------------------------------------------------------------------ a cause that cites its subject
//
// ADR 0015: "a cause cites its subject and its evidence together". The existing kinds' causes cite
// the diverging record and its rule (runTrace/causeOf, unchanged). A job whose later stage carries
// a cause take by the object the defect shows on names the affected records here, in a new block,
// so no existing trace's cause moves.
export function citeAffectedRecords(result: TraceResult, trace: InvestigateTrace, tenant: TenantSource, tenantId: string): TraceResult {
  const cites = trace.causeCites;
  if (!cites || !result.cause) return result;
  const receipts: Receipt[] = [];
  const ids: string[] = [];
  if (cites.includes('subject')) {
    receipts.push({sourceId: 'tenant', recordId: result.subject.id, excerpt: result.subject.name});
    ids.push(result.subject.id);
  }
  if (cites.includes('children') && result.subject.kind === 'account') {
    for (const child of tenant.childrenOf(tenantId, result.subject.id)) {
      receipts.push({sourceId: 'tenant', recordId: child.id, excerpt: child.name});
      ids.push(child.id);
    }
  }
  let events = result.events;
  if (cites.includes('opportunity') && result.subject.kind === 'account') {
    const opportunities = tenant.opportunitiesOf(tenantId, result.subject.id);
    const dealReceipts: Receipt[] = opportunities.map((opportunity) => ({sourceId: 'tenant', recordId: opportunity.id, excerpt: opportunity.name}));
    for (const receipt of dealReceipts) {
      receipts.push(receipt);
      ids.push(receipt.recordId!);
    }
    // The deal record goes on every event classified as the first expected step, so the timeline a
    // hand-off carries hands the deal over too (T16.c2).
    const promiseStep = trace.expectedPath[0];
    events = result.events.map((entry) => (entry.step === promiseStep ? {...entry, receipts: [...entry.receipts, ...dealReceipts]} : entry));
  }
  if (!ids.length) return result;
  return {
    ...result,
    events,
    cause: {
      ...result.cause,
      receipts: [...result.cause.receipts, ...receipts],
      recordIds: [...new Set([...result.cause.recordIds, ...ids])],
    },
  };
}

// ------------------------------------------------------------------ E10: the discard review
//
// A new block. The discards are the accounts the material names; each carries the rep's recorded
// reason (an activity whose detail names the class). The classes are grouped, the top one is the
// cause, and the rule that applies to its discards is the producer the change edits.
export interface DiscardClassResult {
  classId: string;
  count: number;
  recordIds: string[];
}

export interface DiscardReviewResult {
  classes: DiscardClassResult[];
  topClassId: string;
  producerId: string;
  producerCondition: string;
  discards: {recordId: string; reasonId: string; classId: string}[];
}

export function runDiscardReview(input: {policy: DiscardReview; material: readonly JobMaterial[]; tenant: TenantSource; tenantId: string; rulesFor: (account: Account) => readonly {id: string; condition: string}[]}): DiscardReviewResult {
  const {policy, tenant, tenantId} = input;
  // The discarded accounts the material names, one per row under its header. The table is read
  // line by line, so a single column is enough and no unread column is needed.
  const table = parseSingleColumn(input.material, policy.columns.record);
  const discards: {recordId: string; reasonId: string; classId: string}[] = [];
  for (const recordId of table) {
    const account = tenant.accountById(tenantId, recordId);
    if (!account) throw new Error('The discard ' + recordId + ' names no account the tenant holds.');
    const picklist = account.disqualificationReason;
    if (!picklist) throw new Error('The discarded account ' + account.name + ' holds no disqualification reason.');
    const klass = policy.classes.find((candidate) => candidate.classId === picklist);
    if (!klass) throw new Error('The discarded account ' + account.name + ' has reason "' + picklist + '", which matches no class.');
    const notes = tenant.activitiesOf(tenantId, account.id).filter((entry) => entry.type === policy.reason.type);
    if (notes.length !== 1) throw new Error('The discarded account ' + account.name + ' has ' + notes.length + ' reason note(s); exactly one is required.');
    discards.push({recordId, reasonId: notes[0]!.id, classId: klass.classId});
  }
  if (!discards.length) throw new Error('The material names no discarded account.');
  const counts = new Map<string, string[]>();
  for (const discard of discards) counts.set(discard.classId, [...(counts.get(discard.classId) ?? []), discard.recordId]);
  const sorted = [...counts].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  if (sorted.length > 1 && sorted[0]![1].length === sorted[1]![1].length) throw new Error('Two reason classes hold the same number of discards; the top cause is not settled.');
  const [topClassId, topRecordIds] = sorted[0]!;
  const rules = new Set<string>();
  for (const recordId of topRecordIds) {
    const account = tenant.accountById(tenantId, recordId)!;
    const applies = input.rulesFor(account);
    if (applies.length !== 1) throw new Error('The discarded account ' + account.name + ' falls under ' + applies.length + ' rules; the top cause is not settled.');
    rules.add(applies[0]!.id);
  }
  if (rules.size !== 1) throw new Error('The top class\'s discards fall under ' + rules.size + ' rules; the top cause is not settled.');
  const producerId = [...rules][0]!;
  const producer = tenant.routingRules(tenantId).find((rule) => rule.id === producerId);
  if (!producer) throw new Error('The producer ' + producerId + ' is not a routing rule the tenant holds.');
  return {classes: sorted.map(([classId, ids]) => ({classId, count: ids.length, recordIds: ids})), topClassId, producerId, producerCondition: producer.condition, discards};
}

// A one-column table the material names by its header: the rows under it, in order. Used where the
// table is a list of ids and a second column would be read by nothing.
function parseSingleColumn(material: readonly JobMaterial[], header: string): string[] {
  for (const item of material) {
    const lines = item.text.replace(/^\uFEFF/, '').split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
    if (!lines.length || lines[0]!.toLowerCase() !== header.toLowerCase()) continue;
    return lines.slice(1).map((line) => line.replace(/^"|"$/g, '').trim()).filter((line) => line.length > 0);
  }
  throw new Error('No attached table has the header ' + header + '.');
}

interface SimpleTable {at: Map<string, number>; rows: {cells: string[]; line: number}[]}
function parseTableFor(material: readonly JobMaterial[], columns: readonly string[]): SimpleTable {
  const wanted = columns.map((column) => column.toLowerCase());
  for (const item of material) {
    const table = parseTable(item);
    if (!table) continue;
    const at = new Map<string, number>();
    table.header.forEach((name, index) => at.set(name.trim().toLowerCase(), index));
    if (!wanted.every((name) => at.has(name))) continue;
    return {at, rows: table.rows};
  }
  throw new Error('No attached table has the columns ' + columns.join(', ') + '.');
}
const tableCell = (table: SimpleTable, row: {cells: string[]}, column: string): string => {
  const index = table.at.get(column.toLowerCase());
  return index === undefined ? '' : (row.cells[index] ?? '').trim();
};
// -------------------------------------------------------------- wave 2, W4: cause evidence
//
// The records a cause cites beside its divergence event and the rule behind it (ADR 0015: a cause
// cites its subject and its evidence together). Two jobs need the evidence to reach past the
// divergence: A07's cause cites the feed a queue watch settled and the records that tell a
// delivery fault from an irrelevant signal, and E05's cites the source records that make the
// signal real and the one that makes a negative example. Each receipt cites the record it was read
// from, exactly as the divergence event's does, so a later stage carries the cited records of the
// object it works on and never re-reads them.
export function causeEvidenceOf(input: TraceStageInput & {trace: InvestigateTrace}, events: readonly TraceEvent[], cause: TraceCause): Receipt[] {
  const receipts: Receipt[] = [];
  const seen = new Set(cause.recordIds);
  for (const rule of input.trace.evidence ?? []) {
    if (rule.kind === 'steps') {
      for (const event of events) {
        if (!rule.steps.includes(event.step) || seen.has(event.eventId)) continue;
        seen.add(event.eventId);
        receipts.push({sourceId: 'tenant', recordId: event.eventId, excerpt: event.text.slice(0, 200)});
      }
      continue;
    }
    // The one record of `object` the request or its material names by its own field value or id.
    // A match that is not exactly one stops the stage rather than taking the first.
    const haystack = (input.request + ' ' + input.material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
    const matches = recordsOfObject(input.tenant, input.tenantId, rule.object).filter((record) => {
      const value = record[rule.matchOn];
      const subject = value === undefined || value === null ? '' : String(value).toLowerCase().trim();
      return (subject.length > 0 && haystack.includes(subject)) || haystack.includes(String(record.id).toLowerCase());
    });
    if (matches.length !== 1) throw new Error('The cause evidence names ' + matches.length + ' ' + rule.object + ' record(s) on ' + rule.matchOn + '; it needs exactly one.');
    const record = matches[0]!;
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    const excerpt = record[rule.matchOn];
    receipts.push({sourceId: 'tenant', recordId: record.id, ...(typeof excerpt === 'string' ? {excerpt: excerpt.slice(0, 200)} : {})});
  }
  return receipts;
}
