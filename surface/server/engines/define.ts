// The define engine (ADR 0013). It is driven only by its stage's DefinePolicy and the tenant,
// all in code: it reads the signed rule from its record, reads each case's facts by the
// definition's typed fields, classifies every case with the contract's one evaluator, and — for
// a teaching check — asks a person through a classify request or reads the class a later case
// was answered with from the records. No model sets a definition, a class or a case's facts.
import {classify, sameFacts} from '../../src/contracts/predicate.ts';
import type {Condition, FactValue, Facts} from '../../src/contracts/predicate.ts';
import type {CarriedPart, CaseFieldRule, DefinePolicy, TeachingRule} from '../../src/contracts/stage-config.ts';
import {recordOfObject} from '../tenant/records.ts';
import {fieldTypes} from '../../src/contracts/stream.ts';
import type {FieldSpec, Receipt} from '../../src/contracts/stream.ts';
import type {Producer} from '../../src/contracts/stream.ts';
import type {DecisionModel} from '../decisions.ts';
import {checkClaim, readClassFromReply} from '../decisions.ts';
import type {JobSession} from '../runtime.ts';
import type {TenantSource} from '../tenant/source.ts';
import type {Account, CreditDeal, Opportunity, PlaybookRule} from '../tenant/model.ts';
import type {JobMaterial} from './screen.ts';

const CODE: Producer = {kind: 'code'};
const DECISION: Producer = {kind: 'decision', model: 'Qwen3-Reranker-0.6B'};
const CLIP = 600;
const clip = (text: string, limit = CLIP): string => (text.length <= limit ? text : text.slice(0, limit - 1) + '…');
const safeId = (value: string): string => value.replace(/[^A-Za-z0-9._:-]/g, '-');

// What one define stage established, for the criteria and the later teaching check to read.
export interface DefineResult {
  definitionId: string;
  fields: FieldSpec[];
  classes: {classId: string; label: string; when?: Condition}[];
  cases: {caseId: string; label: string; facts: Facts; receipts: Receipt[]; classId: string}[];
  recordIds: string[];
  // The rule's effective window, so a derived value (a transfer) is read inside it as the
  // definition states, not against a made-up date.
  effectiveFrom: string;
  effectiveTo: string | null;
  // A ruling's own terms: when it was decided, and the cases it covers (the records its rule
  // classifies). A channel question is about this ruling when it names one of those cases and
  // was posted after the ruling was decided; a signed definition has neither.
  decidedAt: string | null;
  coveredCaseIds: ReadonlySet<string>;
  // T03: the field's own metadata — who owns it, who writes it and which reports read it — read
  // by code from the field's records. Absent for a definition that is not about a CRM field.
  field?: DefineFieldMetadata;
}

// Who owns a field's meaning, who writes it and which reports read it, each a record the
// criteria can cite. Nothing here is computed: every list is read from the field's own records.
export interface DefineFieldMetadata {
  object: string;
  field: string;
  recordId: string;
  owner: string;
  ownerUserId: string;
  writerNames: string[];
  writerRecordIds: string[];
  consumerNames: string[];
  consumerRecordIds: string[];
  consumerRows: {index: number; key: string; cells: string[]; sources: string[]; receipts: Receipt[]}[];
  effectiveFrom: string;
}

// R-F6: a repeated confusion the job answered, the case that became the revised example, and the
// records that say so, kept in memory for the c2 fields (the stream does not change).
export interface RevisionRecord {
  stageId: string;
  definitionId: string;
  confusion: {caseId: string; answerClassId: string; messageId: string}[];
  example: {caseId: string; receipts: Receipt[]};
}

const caseReceipt = (id: string): Receipt => ({sourceId: 'tenant', recordId: id});

// The record ids of a set of receipts. A receipt the engine writes always cites the record it
// read; one without an id is a bug, and the stage stops rather than citing nothing.
export const recordIdsOf = (receipts: readonly Receipt[]): string[] => receipts.map((receipt) => {
  if (!receipt.recordId) throw new Error('A receipt must cite the record it read; one has no record id.');
  return receipt.recordId;
});

// Whether a calendar date falls mid-month: after the month's first day and before its last. The
// month's length is read from the date itself, so the rule holds for every month.
const midMonth = (day: string): boolean => {
  const [year, month, date] = day.split('-').map(Number);
  if (year === undefined || month === undefined || date === undefined || !Number.isFinite(date)) return false;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return date > 1 && date < last;
};

// The tenant's as-of instant, which a derived value reads contracts and transfers against. A
// tenant without one cannot answer, so the stage stops instead of comparing against a made-up
// date.
const asOfInstant = (tenant: TenantSource, tenantId: string): string => {
  const value = tenant.asOf(tenantId);
  if (!value) throw new Error('The tenant has no as-of instant, so a definition cannot read which contracts and transfers hold as of now.');
  return value;
};

// The one record a rule comes from. The request, or the material, names it; a match that is not
// exactly one stops the stage with its reason rather than picking the first.
const namedRecords = <T extends {id: string; subject: string; words?: string}>(records: readonly T[], request: string, material: readonly JobMaterial[]): T[] => {
  const haystack = (request + ' ' + material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
  return records.filter((record) => {
    const subject = record.subject.toLowerCase().trim();
    const id = record.id.toLowerCase();
    return (subject.length > 0 && haystack.includes(subject)) || haystack.includes(id);
  });
};

const readRule = (policy: DefinePolicy, tenant: TenantSource, tenantId: string, request: string, material: readonly JobMaterial[]): {recordId: string; subject: string; words: string; fields: FieldSpec[]; classes: {classId: string; label: string; when?: Condition}[]; effectiveFrom: string; effectiveTo: string | null; sourceKind: string} => {
  if (policy.source.kind !== 'tenant-record') throw new Error('This define policy reads its rule from ' + policy.source.kind + '; the scenario supplies a tenant record.');
  const source = policy.source.collection;
  if (source === 'signed-definitions') {
    const matches = namedRecords(tenant.signedDefinitions(tenantId), request, material);
    if (matches.length !== 1) throw new Error('The signed definition the request names is not exactly one record (' + matches.length + ' matched).');
    const record = matches[0]!;
    return {recordId: record.id, subject: record.subject, words: record.words, fields: record.fields, classes: record.classes, effectiveFrom: record.effectiveFrom, effectiveTo: record.effectiveTo, sourceKind: 'signed-definitions'};
  }
  if (source === 'rulings') {
    const matches = namedRecords(tenant.rulings(tenantId), request, material);
    if (matches.length !== 1) throw new Error('The ruling the request names is not exactly one record (' + matches.length + ' matched).');
    const record = matches[0]!;
    return {recordId: record.id, subject: record.subject, words: record.words, fields: record.fields, classes: record.classes, effectiveFrom: record.effectiveFrom, effectiveTo: record.effectiveTo, sourceKind: 'rulings'};
  }
  if (source === 'field-definitions') {
    throw new Error('A field definition is read as a signed definition of kind field-meaning.');
  }
  throw new Error('A define policy does not read its rule from ' + source + '.');
};

// M02's exception owner: the one active region-owner routing rule that applies to the account,
// resolved to exactly one, and the person its region-owner assignment names. The rule's own
// `ownerUserId` is who maintains the rule, not whom the account goes to, so it is never read here.
export function exceptionOwnerFor(tenant: TenantSource, tenantId: string, account: Account): string {
  // A rule with no match values applies by the region of the person its assignment names, never
  // by its owner's region: the owner maintains the rule, the assignee receives the account.
  const rules = tenant.routingRules(tenantId).filter((rule) => rule.active && rule.assigns.kind === 'region-owner' && (rule.match
    ? rule.match.every((entry) => String((account as unknown as Record<string, unknown>)[entry.field] ?? '') === String(entry.value ?? ''))
    : tenant.userById(tenantId, String(rule.assigns.value))?.region === account.region));
  if (rules.length !== 1) throw new Error('The account ' + account.id + ' has ' + rules.length + ' applicable region-owner routing rules; exactly one names the exception owner.');
  const assigned = tenant.userById(tenantId, String(rules[0]!.assigns.value));
  if (!assigned) throw new Error('The routing rule "' + rules[0]!.name + '" assigns the account to ' + String(rules[0]!.assigns.value) + ', who is not a user in the tenant.');
  return assigned.name;
}

// A case's facts, read by the definition's fields from the case's own records. A derived value
// is computed from those records, so no record carries the answer.
export const readCase = (policy: DefinePolicy, record: Account | Opportunity | PlaybookRule | CreditDeal, tenant: TenantSource, tenantId: string, window?: {from: string; to: string | null}): {facts: Facts; receipts: Receipt[]} => {
  const facts: Record<string, FactValue> = {};
  const receipts: Receipt[] = [caseReceipt(record.id)];
  const isAccount = 'status' in record;
  const isPlaybook = 'bypassedCount' in record;
  const accountId: string | null = isAccount ? record.id : isPlaybook ? null : record.accountId;
  const valueOf = (rule: CaseFieldRule): string | number | boolean | null => {
    if (rule.read.kind === 'record-field') {
      const raw = (record as unknown as Record<string, unknown>)[rule.read.field];
      if (raw === undefined || raw === null) return null;
      // A case field reads one value. A record that holds a list is not one a definition can
      // read, so the stage stops rather than silently taking the first element.
      if (Array.isArray(raw)) throw new Error('Case field ' + rule.field + ' reads ' + rule.read.field + ', which is a list; a case field reads one value, so name the field that holds the one it reads.');
      if ((rule.read.emptyWhen ?? []).includes(String(raw))) return null;
      // A date field reads the calendar date. The record may hold an instant, so its date part
      // is read; a value that is not a calendar date stops the stage rather than being coerced.
      if (rule.type === 'date') {
        const date = String(raw).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Case field ' + rule.field + ' reads ' + rule.read.field + ' as a date, and the record holds ' + String(raw) + ', which is not one.');
        return date;
      }
      return typeof raw === 'number' || typeof raw === 'boolean' ? raw : String(raw);
    }
    // A derived value reads an account's contracts and transfers; a playbook rule has none. A
    // credit deal's derived reads come from the rep's quota record and the coverage rules (N08).
    if (isPlaybook) throw new Error('Case field ' + rule.field + ' reads a derived value, and a playbook rule has no contracts or transfers; name the rule field that holds it.');
    if ('closedOn' in record) {
      const deal = record as CreditDeal;
      switch (rule.read.rule) {
        case 'closed-after-rep-start': {
          // Exactly one quota record states the rep's start date; with several, which one a
          // deal is read against would be decided by placement order, so the stage stops.
          const quotas = tenant.repQuotasFor(tenantId, deal.repUserId);
          if (quotas.length !== 1) throw new Error('The deal ' + deal.id + ' names rep ' + deal.repUserId + ', who has ' + quotas.length + ' quota records; exactly one states the start date the deal is read against.');
          return deal.closedOn >= quotas[0]!.startsOn;
        }
        case 'coverage-owner': {
          const rules = tenant.coverageRulesFor(tenantId, deal.region);
          if (rules.length !== 1) throw new Error('The region ' + deal.region + ' has ' + rules.length + ' coverage rules; exactly one covers it.');
          return rules[0]!.coveredByUserId;
        }
        default:
          throw new Error('Case field ' + rule.field + ' reads a derived rule a credit deal does not have.');
      }
    }
    const account = tenant.accountById(tenantId, accountId!);
    const contracts = account ? tenant.contractsOf(tenantId, account.id) : [];
    const active = (accountIdToCheck: string): boolean => {
      const asOf = asOfInstant(tenant, tenantId).slice(0, 10);
      return contracts.some((contract) => contract.startsAt <= asOf && contract.endsAt >= asOf && contract.status === 'active');
    };
    switch (rule.read.rule) {
      case 'account-level': return account ? (account.parentId === null ? 'parent' : 'plant') : null;
      case 'has-active-contract': return active(accountId!);
      case 'parent-has-active-contract': {
        const parent = tenant.parentOf(tenantId, accountId!);
        if (!parent) return false;
        const parentContracts = tenant.contractsOf(tenantId, parent.id);
        const asOf = asOfInstant(tenant, tenantId).slice(0, 10);
        return parentContracts.some((contract) => contract.startsAt <= asOf && contract.endsAt >= asOf && contract.status === 'active');
      }
      case 'seats-added-at-close': {
        // R-F13: only the seat changes of the contract being closed — the account's own contract,
        // or its parent's, that is in force as of the clock — dated on or before the clock. A
        // change on a contract no longer in force, or dated after the clock, is not seats added.
        const asOf = asOfInstant(tenant, tenantId);
        const day = asOf.slice(0, 10);
        const parent = tenant.parentOf(tenantId, accountId!);
        const contracts = [...tenant.contractsOf(tenantId, accountId!), ...(parent ? tenant.contractsOf(tenantId, parent.id) : [])];
        const inForce = new Set(contracts
          .filter((contract) => contract.startsAt <= day && contract.endsAt >= day && contract.status === 'active')
          .map((contract) => contract.id));
        return tenant.seatChangesOf(tenantId, accountId!)
          .filter((change) => inForce.has(change.contractId) && change.changedAt <= asOf)
          .reduce((total, change) => total + change.seatsAdded, 0);
      }
      case 'moved-parent-mid-month': {
        // R-F12: a transfer dated on or before the clock, inside the rule's effective window, and
        // mid-month — after the month's first day and before its last. The days are read from the
        // transfer's own month, and a transfer dated after the clock never counts.
        const asOf = asOfInstant(tenant, tenantId);
        return tenant.transfersOf(tenantId, accountId!).some((transfer) => {
          if (transfer.movedAt > asOf) return false;
          const movedOn = transfer.movedAt.slice(0, 10);
          if (window && movedOn < window.from) return false;
          if (window && window.to !== null && movedOn > window.to) return false;
          return midMonth(movedOn);
        });
      }
      // M02: the person to involve. A documented handoff names the account's owner; an open case
      // names the regional manager the applicable routing rule assigns (its region-owner
      // assignment, not the rule's own owner). Both names are read from the user record, never
      // from a literal, and the stage stops unless exactly one region-owner rule applies.
      case 'next-person-or-exception-owner': {
        const owner = account && account.ownerUserId ? tenant.userById(tenantId, account.ownerUserId) : null;
        if (owner) return owner.name;
        if (!account) throw new Error('The account ' + String(accountId) + ' is not in the tenant, so its exception owner cannot be read.');
        return exceptionOwnerFor(tenant, tenantId, account);
      }
      default:
        throw new Error('Case field ' + rule.field + ' reads a derived rule an account does not have.');
    }
  };
  for (const rule of policy.fields) facts[rule.field] = valueOf(rule);
  return {facts: facts as Facts, receipts};
};

const casesOf = (policy: DefinePolicy, tenant: TenantSource, tenantId: string): (Account | Opportunity | PlaybookRule | CreditDeal)[] =>
  policy.cases.record === 'account' ? [...tenant.accounts(tenantId)]
    : policy.cases.record === 'playbook-rule' ? [...tenant.playbookRules(tenantId)]
      : policy.cases.record === 'credit-deal' ? [...tenant.creditDeals(tenantId)]
        : [...tenant.opportunities(tenantId)];

// The records that are the cases (R-F8): the records the request or its material names by their
// own id, never an id list planted in the rule record. A shared tenant holds several records with
// the same label (two scenarios' "Harbor Freight"), so the id is what names one record.
const scopedRecords = (policy: DefinePolicy, tenant: TenantSource, tenantId: string, request: string, material: readonly JobMaterial[], carried?: ReadonlyMap<string, CarriedPart>): (Account | Opportunity | PlaybookRule | CreditDeal)[] => {
  // A carried define stage works on exactly the records its carried items cite (ADR 0015): each
  // item cites one record of the object the scope names, and that record is the case. The records
  // are never re-read from the tenant by a name or a position.
  if (policy.cases.scope.kind === 'carried') {
    const scope = policy.cases.scope;
    const part = carried?.get(scope.part);
    if (!part) throw new Error('The define stage carried no part ' + scope.part + ', so it has no cases to classify.');
    const members: (Account | Opportunity | PlaybookRule | CreditDeal)[] = [];
    for (const item of part.items) {
      const ids = [...new Set(item.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId])))];
      const records = ids.map((id) => recordOfObject(tenant, tenantId, scope.object, id)).filter((record) => record !== null);
      const one = [...new Map(records.map((record) => [record.id, record])).values()];
      if (one.length !== 1) throw new Error('Carried case ' + item.itemId + ' cites ' + one.length + ' ' + scope.object + ' records among its receipts; the define stage classifies exactly one.');
      members.push(one[0] as Account | Opportunity | PlaybookRule | CreditDeal);
    }
    return members;
  }
  const haystack = (request + ' ' + material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
  // A whole id, not a substring: the id is not part of a longer token of letters, digits or
  // hyphens, so material naming opp-n09-crane-2 does not scope opp-n09-crane.
  const inMaterial = (id: string): boolean => {
    const escaped = id.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(^|[^a-z0-9-])' + escaped + '([^a-z0-9-]|$)').test(haystack);
  };
  return casesOf(policy, tenant, tenantId).filter((record) => inMaterial(String((record as unknown as Record<string, unknown>)[policy.cases.idField] ?? record.id)));
};

// N03 (R-F1): the ruling's terms as a table, one row per term, each cell copied from the ruling
// record and each receipt citing the record and the field. The decider is a user record.
type Rule = ReturnType<typeof readRule>;
const writeRulingTerms = (session: JobSession, stageId: string, rule: Rule, tenant: TenantSource, tenantId: string): void => {
  const ruling = tenant.ruling(tenantId, rule.recordId);
  if (!ruling) throw new Error('The ruling ' + rule.recordId + ' is not in the records, so its terms cannot be stated.');
  const decider = tenant.userById(tenantId, ruling.decidedByUserId);
  if (!decider) throw new Error('The ruling ' + ruling.id + ' names decider ' + ruling.decidedByUserId + ', who is not a user in the tenant.');
  const terms: {term: string; value: string; field: string}[] = [
    {term: 'Who decided', value: decider.name, field: 'decidedByUserId'},
    {term: 'When it was decided', value: ruling.decidedAt, field: 'decidedAt'},
    {term: 'What changes', value: ruling.words, field: 'words'},
    {term: 'Effective from', value: ruling.effectiveFrom, field: 'effectiveFrom'},
    {term: 'Effective to', value: ruling.effectiveTo ?? 'None', field: 'effectiveTo'},
    {term: 'Covered from', value: ruling.coveredFrom, field: 'coveredFrom'},
    {term: 'Covered to', value: ruling.coveredTo ?? 'None', field: 'coveredTo'},
    {term: 'How already-paid cases are treated', value: ruling.alreadyPaidRule, field: 'alreadyPaidRule'},
  ];
  const regionId = stageId + '-table';
  session.write({op: 'region.opened', stageId, region: {regionId, kind: 'table', title: 'The ruling', fields: ['Term', 'The ruling']}, by: CODE});
  session.write({
    op: 'rows.resolved', regionId,
    rows: terms.map((entry, index) => ({
      index, key: 'term-' + entry.field, cells: [entry.term, entry.value], sources: ['rulings'],
      receipts: [{sourceId: 'rulings', recordId: ruling.id, field: entry.field}, ...(entry.field === 'decidedByUserId' ? [{sourceId: 'users', recordId: decider.id}] : [])],
    })),
    processed: terms.length, total: terms.length, by: CODE,
  });
};

// Run one define stage: set the rule, classify its cases, and record the result for the
// criteria and a later teaching check. Throws with the reason when the records do not hold what
// the stage needs; the runtime stops the job with that reason.
export function runDefineStage(session: JobSession, stageId: string, policy: DefinePolicy, tenant: TenantSource, tenantId: string, request: string, material: readonly JobMaterial[], carried?: ReadonlyMap<string, CarriedPart>): DefineResult {
  const rule = readRule(policy, tenant, tenantId, request, material);
  const definitionRegion = stageId + '-definition';
  const casesRegion = stageId + '-cases';
  session.write({op: 'region.opened', stageId, region: {regionId: definitionRegion, kind: 'definition', title: 'The rule as signed'}, by: CODE});
  session.write({
    op: 'definition.set', regionId: definitionRegion, definitionId: policy.definitionId, subject: rule.subject,
    fields: rule.fields, classes: rule.classes,
    // Round 2: a definition may state the situations its cases must cover, from the policy's own
    // words. It is never invented here.
    ...(policy.covers && policy.covers.length ? {covers: policy.covers} : {}),
    receipts: [{sourceId: rule.sourceKind, recordId: rule.recordId, excerpt: rule.words.slice(0, 200)}],
    by: CODE,
  });
  session.write({op: 'region.opened', stageId, region: {regionId: casesRegion, kind: 'cases', title: 'Worked cases'}, by: CODE});
  // R-F8: the records that are the cases are scoped by what they are — the records the request's
  // material names, or a condition their own facts hold. The shared tenant holds thousands, so a
  // pool larger than the policy allows stops the stage rather than classifying a curated subset.
  const window = {from: rule.effectiveFrom, to: rule.effectiveTo};
  const pool = scopedRecords(policy, tenant, tenantId, request, material, carried);
  if (pool.length > policy.cases.maxCases) throw new Error('The definition governs ' + pool.length + ' cases, more than the ' + policy.cases.maxCases + ' it is configured for.');
  const cases = pool.map((record) => {
    const {facts, receipts} = readCase(policy, record, tenant, tenantId, window);
    const classification = classify(rule.classes, facts);
    if (classification.kind !== 'class') throw new Error('The definition leaves case ' + record.id + ' ' + classification.kind + ', so it does not yet say what the case is.');
    const label = String((record as unknown as Record<string, unknown>)[policy.cases.labelField] ?? record.id);
    return {caseId: record.id, label, facts, receipts, classId: classification.classId};
  });
  // A ruling's terms and the cases it covers, so the channel questions about it can be read
  // without reaching for every message in the tenant. Only a job whose teaching check reads the
  // later cases needs this, so the read is scoped to it: another job's cases are never read here.
  const ruling = rule.sourceKind === 'rulings' ? tenant.ruling(tenantId, rule.recordId) : null;
  const coveredCaseIds = ruling && 'teaching' in policy && policy.teaching?.unseenFrom === 'later-cases'
    ? new Set(casesOf(policy, tenant, tenantId).filter((record) => classify(rule.classes, readCase(policy, record, tenant, tenantId, window).facts).kind === 'class').map((record) => record.id))
    : new Set<string>();
  if (!cases.length) throw new Error('No case of the definition could be read from the records.');
  session.write({op: 'cases.classified', regionId: casesRegion, definitionId: policy.definitionId, cases, by: CODE});
  // A field definition also reads the field's own records: its owner, who writes it and which
  // reports read it. The engine stops when those records are not there, so no value is invented.
  const field = policy.kind === 'field-definition' ? readFieldMetadata(policy, tenant, tenantId) : undefined;
  const result: DefineResult = {definitionId: policy.definitionId, fields: rule.fields, classes: rule.classes, cases, recordIds: [rule.recordId, ...recordIdsOf(cases.flatMap((entry) => entry.receipts))], effectiveFrom: rule.effectiveFrom, effectiveTo: rule.effectiveTo, decidedAt: ruling ? ruling.decidedAt : null, coveredCaseIds, ...(field ? {field} : {})};
  // N03 (R-F1): the ruling's terms as a table, one row per term copied from the ruling record.
  if (policy.kind === 'record-decision') writeRulingTerms(session, stageId, rule, tenant, tenantId);
  if (field) {
    // T03 (R-F4): the consumers a change propagates to, one row per consumer record, so Finance
    // signs the meaning and the uses a change will reach.
    const consumersRegion = stageId + '-consumers';
    session.write({op: 'region.opened', stageId, region: {regionId: consumersRegion, kind: 'consumers', title: 'Where a change propagates'}, by: CODE});
    session.write({op: 'rows.resolved', regionId: consumersRegion, rows: field.consumerRows, processed: field.consumerRows.length, total: field.consumerRows.length, by: CODE});
    session.write({op: 'status', stageId, text: clip(field.owner + ' owns ' + field.object + '.' + field.field + '; it is written by ' + field.writerNames.join(', ') + '; ' + field.consumerNames.length + ' consumers read it: ' + field.consumerNames.join(', ') + '.'), by: CODE});
  }
  session.defines.set(stageId, result);
  return result;
}

// The field's own metadata (T03): the one definition record for the field, the people and
// integrations that write it, and the reports that read it. A missing record stops the stage.
const readFieldMetadata = (policy: Extract<DefinePolicy, {kind: 'field-definition'}>, tenant: TenantSource, tenantId: string): DefineFieldMetadata => {
  const definitions = tenant.fieldDefinitions(tenantId).filter((entry) => entry.object === policy.object && entry.field === policy.field);
  if (definitions.length !== 1) throw new Error('The field ' + policy.object + '.' + policy.field + ' has ' + definitions.length + ' field definitions; a meaning needs exactly one.');
  const definition = definitions[0]!;
  const owner = tenant.userById(tenantId, definition.ownerUserId);
  if (!owner) throw new Error('Field definition ' + definition.id + ' names owner ' + definition.ownerUserId + ', who is not a user in the tenant.');
  const writers = tenant.fieldWritersOf(tenantId, policy.object, policy.field);
  if (!writers.length) throw new Error('No writer is recorded for ' + policy.object + '.' + policy.field + ', so how the field is populated is not in the records.');
  const consumers = tenant.fieldConsumersOf(tenantId, policy.object, policy.field);
  if (!consumers.length) throw new Error('No consumer is recorded for ' + policy.object + '.' + policy.field + ', so where a change will propagate is not in the records.');
  return {
    object: policy.object,
    field: policy.field,
    recordId: definition.id,
    owner: owner.name,
    ownerUserId: owner.id,
    writerNames: writers.map((writer) => writer.name),
    writerRecordIds: writers.map((writer) => writer.id),
    consumerNames: consumers.map((consumer) => consumer.kind + ' ' + consumer.name),
    consumerRecordIds: consumers.map((consumer) => consumer.id),
    consumerRows: consumers.map((consumer, index) => ({
      index, key: consumer.id, cells: [consumer.name, consumer.kind, consumer.ownerLabel], sources: ['field-consumers'],
      receipts: [{sourceId: 'field-consumers', recordId: consumer.id}],
    })),
    effectiveFrom: definition.effectiveFrom,
  };
};

// The latest definition the job set, for a teaching check on a later stage.
const definitionOf = (session: JobSession, definitionId: string): DefineResult | null => {
  // The define stage's own result carries what the teaching check needs, the rule's effective
  // window included, so a derived value on the unseen case is read inside it. A teaching check
  // runs in the job whose define stage set the definition, so the result is always here; one
  // that is not stops the stage rather than reading the window off a made-up date.
  return [...session.defines.values()].find((entry) => entry.definitionId === definitionId) ?? null;
};

// The channel questions that are about this ruling (R-F6 and the channel fact read the same way):
// a question about a case the ruling covers, posted after it was decided. Every other scenario's
// question, in any channel, is left alone.
export const rulingQuestions = (definition: DefineResult, tenant: TenantSource, tenantId: string): {id: string; channel: string; aboutCaseId: string}[] => {
  const decidedAt = definition.decidedAt;
  if (decidedAt === null) return [];
  return tenant.channelMessagesAll(tenantId)
    .filter((message) => message.inReplyToId === null && message.aboutCaseId !== null && message.postedAt > decidedAt && definition.coveredCaseIds.has(message.aboutCaseId))
    .map((message) => ({id: message.id, channel: message.channel, aboutCaseId: message.aboutCaseId!}));
};

// The cases a colleague has not seen: not an agreed example, not an example's facts, and citing
// at least one record the examples do not. R-F9: they come from the collection the policy names —
// the cases the channel messages answer (N09), or a colleague's own queue (N13) — never a scan of
// the whole tenant by order.
const unseenCandidates = (policy: DefinePolicy, definition: DefineResult, teaching: TeachingRule, tenant: TenantSource, tenantId: string, request = '', material: readonly JobMaterial[] = []): {caseId: string; label: string; facts: Facts; receipts: Receipt[]}[] => {
  const exampleIds = new Set(definition.cases.map((entry) => entry.caseId));
  const exampleRecords = new Set(recordIdsOf(definition.cases.flatMap((entry) => entry.receipts)));
  // Facts are compared by value: words as a person reads them, numbers by value, and a field left
  // out the same as one stated empty (ADR 0013, round 2).
  const types = fieldTypes(definition.fields);
  const window = {from: definition.effectiveFrom, to: definition.effectiveTo};
  // A colleague's queue is scoped by the job: the queue items whose owner the request's material
  // names are the colleague's own. Another job's queue item names another colleague and is left
  // alone, so two jobs that both teach from a queue do not read each other's cases (rule 2).
  const haystack = (request + ' ' + material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
  const named = teaching.unseenFrom === 'later-cases'
    ? new Set(rulingQuestions(definition, tenant, tenantId).map((message) => message.aboutCaseId))
    : new Set(tenant.colleagueQueueItems(tenantId).filter((item) => {
      const user = tenant.userById(tenantId, item.userId);
      return user !== null && haystack.includes(user.name.toLowerCase());
    }).map((item) => item.caseId));
  return casesOf(policy, tenant, tenantId).filter((record) => {
    if (!named.has(record.id)) return false;
    if (exampleIds.has(record.id)) return false;
    const {facts, receipts} = readCase(policy, record, tenant, tenantId, window);
    if (definition.cases.some((entry) => sameFacts(entry.facts, facts, types))) return false;
    if (recordIdsOf(receipts).every((recordId) => exampleRecords.has(recordId))) return false;
    return true;
  }).map((record) => {
    const {facts, receipts} = readCase(policy, record, tenant, tenantId, window);
    const label = String((record as unknown as Record<string, unknown>)[policy.cases.labelField] ?? record.id);
    return {caseId: record.id, label, facts, receipts};
  });
};

// The one unseen case a teaching check reads, when the policy checks a single case.
const unseenCase = (policy: DefinePolicy, definition: DefineResult, teaching: TeachingRule, tenant: TenantSource, tenantId: string, request = '', material: readonly JobMaterial[] = []): {caseId: string; label: string; facts: Facts; receipts: Receipt[]} => {
  const unseen = unseenCandidates(policy, definition, teaching, tenant, tenantId, request, material);
  if (unseen.length !== 1) throw new Error('The ' + teaching.unseenFrom + ' cases hold ' + unseen.length + ' that the agreed examples do not show; a teaching check needs exactly one.');
  return unseen[0]!;
};

// The one message that answers a case (R-F21a): the message that replies to the case's question,
// by the link the records hold. Two answers, or none, stop the stage with its reason.
const answerFor = (tenant: TenantSource, tenantId: string, caseId: string): {message: ReturnType<TenantSource['messagesAbout']>[number]; answeredBy: string} => {
  const about = tenant.messagesAbout(tenantId, caseId).filter((message) => message.aboutCaseId === caseId);
  const questions = about.filter((message) => message.inReplyToId === null);
  const answers = about.filter((message) => message.inReplyToId !== null);
  if (questions.length !== 1) throw new Error('Case ' + caseId + ' has ' + questions.length + ' question(s) in the channel; an answer replies to exactly one.');
  if (answers.length !== 1) throw new Error('Case ' + caseId + ' has ' + answers.length + " answer(s) in the channel; exactly one message answers it.");
  const message = answers[0]!;
  const author = tenant.userById(tenantId, message.authorUserId);
  return {message, answeredBy: author ? author.name : message.authorUserId};
};

// The first sentence of a record field, clipped to the title length (R-F15).
const titleFromField = (record: Record<string, unknown>, field: string, draftId: string): string => {
  const raw = record[field];
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('The record holds no ' + field + ' to write the title of draft ' + draftId + ' from.');
  const first = raw.trim().split(/(?<=[.!?])\s+/)[0] ?? raw.trim();
  return clip(first, 300);
};

// Run the teaching check for a definition on the stage that checks it. A person answers a
// `classify` request (N13); or the records hold the answers later cases received (N09), read
// from the reply text by the decision model.
export async function runTeachingStage(session: JobSession, stageId: string, criterionId: string, policy: DefinePolicy, teaching: TeachingRule, tenant: TenantSource, tenantId: string, model: DecisionModel, request = '', material: readonly JobMaterial[] = []): Promise<void> {
  const definition = definitionOf(session, teaching.definitionId);
  if (!definition) throw new Error('No definition ' + teaching.definitionId + ' was set before its teaching check.');
  if (teaching.revise) return runReviseStage(session, stageId, criterionId, policy, teaching, tenant, tenantId, model, request, material);
  const regionId = stageId + '-teaching';
  session.write({op: 'region.opened', stageId, region: {regionId, kind: 'teaching-check', title: 'An unseen case'}, by: CODE});
  const unseen = unseenCase(policy, definition, teaching, tenant, tenantId, request, material);
  const classification = classify(definition.classes, unseen.facts);
  if (classification.kind !== 'class') throw new Error('The definition leaves the unseen case ' + unseen.caseId + ' ' + classification.kind + '.');
  const caseClassId = classification.classId;

  if (teaching.answers.kind === 'operator') {
    const requestId = 'classify-' + stageId.replace(/[^A-Za-z0-9._:-]/g, '-');
    // The wait is registered before the request is written, so an answer that arrives with the
    // op (a live operator or a listener) is never refused as one that was not asked.
    const waiting = session.awaitClassify(requestId, {criterionId, classIds: new Set(definition.classes.map((entry) => entry.classId)), caseId: unseen.caseId});
    session.write({op: 'input.requested', requestId, stageId, criterionId, kind: 'classify', prompt: teaching.answers.prompt, definitionId: definition.definitionId, case: {caseId: unseen.caseId, label: unseen.label, facts: unseen.facts, receipts: unseen.receipts}, by: CODE});
    await waiting;
    if (session.stopped()) return;
    const answer = session.ops.find((op) => op.op === 'fields.recorded' && op.requestId === requestId);
    const answered = answer && answer.op === 'fields.recorded' ? answer.values[0]?.value : undefined;
    if (answered === undefined) throw new Error('The classify request ' + requestId + ' was not answered.');
    session.write({op: 'teaching.checked', regionId, definitionId: definition.definitionId, cases: [{...unseen, classId: caseClassId, answer: {classId: answered, requestId}}], by: CODE});
    return;
  }

  // From the records (R-F21a): exactly one message answers a case — the message that replies to
  // the case's question, by the link the records hold.
  const {message, answeredBy} = answerFor(tenant, tenantId, unseen.caseId);
  const read = await readClassFromReply(model, message.text, definition.classes);
  if (read.classId === undefined) throw new Error('The reply that answers case ' + unseen.caseId + ' does not settle a class (top ' + read.score.toFixed(3) + ').');
  session.write({op: 'teaching.checked', regionId, definitionId: definition.definitionId, cases: [{...unseen, classId: caseClassId, answer: {classId: read.classId, answeredBy, receipts: [caseReceipt(message.id)]}}], by: DECISION});
}

// Review N4: exactly one class's wrong answer may reach `alike` cases. Two classes that each
// reach it, or none, stop the stage rather than revise on whichever group came first.
export const confusionGroup = <T extends {classId: string; answer: {classId: string}}>(watched: readonly T[], alike: number): T[] => {
  const wrong = watched.filter((entry) => entry.answer.classId !== entry.classId);
  const groups = new Map<string, T[]>();
  for (const entry of wrong) groups.set(entry.answer.classId, [...(groups.get(entry.answer.classId) ?? []), entry]);
  const reaching = [...groups.values()].filter((list) => list.length >= alike);
  if (reaching.length !== 1) throw new Error(reaching.length === 0
    ? 'The later cases were not answered the same wrong way on ' + alike + ' or more of them, so the examples are not revised.'
    : reaching.length + ' classes were each answered the same wrong way on ' + alike + ' or more cases; no rule names which confusion to revise.');
  return reaching[0]!;
};

// Review N4: every question about the ruling names the same channel, or the stage stops.
export const singleChannel = (questions: readonly {channel: string}[]): string => {
  const channels = [...new Set(questions.map((question) => question.channel))];
  if (channels.length !== 1) throw new Error('The questions about the ruling are in ' + channels.length + ' channels; a post is published in one.');
  return channels[0]!;
};

// Review N3: each sentence of the revised post is checked against the fact set the post may not
// exceed — every fact settled in the revised brief, joined — not against itself. A sentence the
// facts do not support leaves its entry false, and the caller stops.
export const revisedPostSupported = async (model: DecisionModel, facts: readonly {text: string}[]): Promise<boolean[]> => {
  const evidence = facts.map((fact) => fact.text).join(' ');
  const supported: boolean[] = [];
  for (const fact of facts) supported.push((await checkClaim(model, fact.text, evidence)).supported === true);
  return supported;
};

// R-F6: watch the answers later cases received. When the same wrong answer repeats, revise the
// examples with one of those cases, prepare the post again citing it, and only then run the
// teaching check on a case the revision has not shown — so the last check follows the revision.
async function runReviseStage(session: JobSession, stageId: string, criterionId: string, policy: DefinePolicy, teaching: TeachingRule, tenant: TenantSource, tenantId: string, model: DecisionModel, request = '', material: readonly JobMaterial[] = []): Promise<void> {
  const revise = teaching.revise!;
  const definition = definitionOf(session, teaching.definitionId)!;
  const regionId = stageId + '-watch';
  session.write({op: 'region.opened', stageId, region: {regionId, kind: 'teaching-check', title: 'The next cases'}, by: CODE});
  // Teaching check 1: every unseen case in the collection, with the answer the records hold.
  const watched: {caseId: string; label: string; facts: Facts; receipts: Receipt[]; classId: string; answer: {classId: string; answeredBy: string; receipts: Receipt[]}}[] = [];
  for (const candidate of unseenCandidates(policy, definition, teaching, tenant, tenantId, request, material)) {
    const classification = classify(definition.classes, candidate.facts);
    if (classification.kind !== 'class') throw new Error('The definition leaves case ' + candidate.caseId + ' ' + classification.kind + '.');
    const {message, answeredBy} = answerFor(tenant, tenantId, candidate.caseId);
    const read = await readClassFromReply(model, message.text, definition.classes);
    if (read.classId === undefined) throw new Error('The reply that answers case ' + candidate.caseId + ' does not settle a class (top ' + read.score.toFixed(3) + ').');
    watched.push({...candidate, classId: classification.classId, answer: {classId: read.classId, answeredBy, receipts: [caseReceipt(message.id)]}});
  }
  if (!watched.length) throw new Error('No ' + teaching.unseenFrom + ' case was answered in the channel to watch.');
  session.write({op: 'teaching.checked', regionId, definitionId: definition.definitionId, cases: watched, by: DECISION});
  // Review N4: every question about the ruling must name the same channel, or the stage stops
  // rather than publish in the first question's channel.
  const channel = singleChannel(rulingQuestions(definition, tenant, tenantId));
  // The repeated confusion: the same wrong answer given on `alike` cases. Review N4: exactly one
  // class's group may reach `alike`, or the stage stops rather than revise on the first group.
  const group = confusionGroup(watched, revise.alike);
  const example = group[0]!;
  const confusion = group.map((entry) => ({caseId: entry.caseId, answerClassId: entry.answer.classId, messageId: entry.answer.receipts[0]!.recordId!}));
  // The revision: one confused case becomes an example no example has shown.
  const revisedRegion = stageId + '-revised-cases';
  session.write({op: 'region.opened', stageId, region: {regionId: revisedRegion, kind: 'cases', title: 'The revised example'}, by: CODE});
  session.write({op: 'cases.classified', regionId: revisedRegion, definitionId: definition.definitionId, cases: [{caseId: example.caseId, label: example.label, facts: example.facts, receipts: example.receipts, classId: example.classId}], by: CODE});
  // The revised post, on this stage's own brief and draft regions, citing the new example.
  const ruleRecord = tenant.ruling(tenantId, definition.recordIds[0] ?? '');
  if (!ruleRecord) throw new Error('The definition of ' + definition.definitionId + ' names no ruling record to write the revised post from.');
  const branchFact = {factId: 'revised-branch', text: ruleRecord.words, receipts: [caseReceipt(ruleRecord.id)], record: ruleRecord as unknown as Record<string, unknown>};
  const classLabel = definition.classes.find((rule) => rule.classId === example.classId)?.label ?? example.classId;
  const exampleFact = {factId: example.caseId, text: example.label + ' — ' + classLabel, receipts: example.receipts, record: {}};
  const facts = [branchFact, exampleFact];
  const briefRegion = stageId + '-revised-brief';
  const draftRegion = stageId + '-revised-draft';
  session.write({op: 'region.opened', stageId, region: {regionId: briefRegion, kind: 'brief', title: 'What the revised post may say'}, by: CODE});
  session.write({op: 'region.opened', stageId, region: {regionId: draftRegion, kind: 'draft', title: 'Revised post for the rep channel'}, by: CODE});
  session.write({op: 'facts.settled', regionId: briefRegion, facts: facts.map(({factId, text, receipts}) => ({factId, text, receipts})), by: CODE});
  const title = titleFromField(branchFact.record, revise.titleField, revise.draftId);
  const sentences = facts.map((fact) => ({text: fact.text, cites: [fact.factId]}));
  session.write({op: 'draft.written', regionId: draftRegion, draftId: revise.draftId, title, audience: [channel], sentences, by: CODE});
  const supported = await revisedPostSupported(model, facts);
  if (supported.some((value) => !value)) throw new Error('The revised post states a fact the decision model does not support.');
  session.write({op: 'claims.checked', draftId: revise.draftId, sentences: supported.map((value, index) => ({index, supported: value})), by: DECISION});
  // Teaching check 2, after the revision: exactly one case the revised examples do not show.
  const revised: DefineResult = {...definition, cases: [...definition.cases, {caseId: example.caseId, label: example.label, facts: example.facts, receipts: example.receipts, classId: example.classId}]};
  const unseen = unseenCase(policy, revised, teaching, tenant, tenantId, request, material);
  const classification = classify(revised.classes, unseen.facts);
  if (classification.kind !== 'class') throw new Error('The definition leaves the unseen case ' + unseen.caseId + ' ' + classification.kind + '.');
  if (teaching.answers.kind !== 'operator') throw new Error('A revision re-checks the unseen case with the operator, who reads the revised post.');
  const recheckRegion = stageId + '-recheck';
  session.write({op: 'region.opened', stageId, region: {regionId: recheckRegion, kind: 'teaching-check', title: 'An unseen case, after the revised post'}, by: CODE});
  const requestId = 'classify-' + safeId(stageId);
  const waiting = session.awaitClassify(requestId, {criterionId, classIds: new Set(revised.classes.map((entry) => entry.classId)), caseId: unseen.caseId});
  session.write({op: 'input.requested', requestId, stageId, criterionId, kind: 'classify', prompt: teaching.answers.prompt, definitionId: revised.definitionId, case: {caseId: unseen.caseId, label: unseen.label, facts: unseen.facts, receipts: unseen.receipts}, by: CODE});
  await waiting;
  if (session.stopped()) return;
  const answer = session.ops.find((op) => op.op === 'fields.recorded' && op.requestId === requestId);
  const answered = answer && answer.op === 'fields.recorded' ? answer.values[0]?.value : undefined;
  if (answered === undefined) throw new Error('The classify request ' + requestId + ' was not answered.');
  session.write({op: 'teaching.checked', regionId: recheckRegion, definitionId: revised.definitionId, cases: [{...unseen, classId: classification.classId, answer: {classId: answered, requestId}}], by: CODE});
  session.revisions.push({stageId, definitionId: revised.definitionId, confusion, example: {caseId: example.caseId, receipts: example.receipts}});
}
