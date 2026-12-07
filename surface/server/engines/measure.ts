// The measure engine (ADR 0012). One stage config drives it: every figure is built from the
// records its policy names, every reconciliation is the join of two figures' records, and every
// difference's amount is a construction of the records that make it up, so the amounts add up to
// the gap by construction rather than by a balancing line. Every value comes from the contract's
// one evaluator, `evaluateConstruction`; a missing record, field or number stops the stage rather
// than reading as 0. No model settles a number.
import {evaluateConstruction, sameNumber, type StepOp} from '../../src/contracts/construction.ts';
import type {AllocationTotalPolicy, CarriedItem, CarriedPart, CarriedPopulation, CohortCostPolicy, DifferenceRule, DifferenceSideKind, DifferenceSource, FigureKey, FigureRule, MeasurePolicy, PlayResultsPolicy, RatioRule, RecordRule, RecoveryEffortPolicy, SignedRuleRef, TableJoin} from '../../src/contracts/stage-config.ts';
import {recordOfObject, type TenantRecord} from '../tenant/records.ts';
import {holds} from '../../src/contracts/predicate.ts';
import type {Condition} from '../../src/contracts/predicate.ts';
import type {Difference, Receipt, Step} from '../../src/contracts/stream.ts';
import {USER_ROLES} from '../tenant/model.ts';
import type {TenantSource} from '../tenant/source.ts';
import {parseTable, type JobMaterial} from './screen.ts';

type AnyRecord = {id: string; tenantId: string} & Record<string, unknown>;
interface Template {stepId: string; label: string; op: StepOp; inputs: string[]; receipts: Receipt[]}

const safeId = (value: string): string => value.replace(/[^A-Za-z0-9._:-]/g, '-');
const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));
const sameValue = (a: unknown, b: unknown): boolean => {
  if (typeof a === 'number' || typeof b === 'number') return numericStrict(a, 'a') === numericStrict(b, 'b');
  if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
  const fold = (value: unknown): string => text(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return fold(a) === fold(b);
};

// A strict number: a missing or non-numeric value stops the stage rather than reading as 0.
function numericStrict(value: unknown, what: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error('The ' + what + ' value ' + JSON.stringify(value) + ' is not a number.');
}

export function collection(tenant: TenantSource, tenantId: string, object: RecordRule['object']): readonly AnyRecord[] {
  switch (object) {
    case 'opportunity': return tenant.opportunities(tenantId) as readonly AnyRecord[];
    case 'activity': return tenant.activities(tenantId) as readonly AnyRecord[];
    case 'account': return tenant.accounts(tenantId) as readonly AnyRecord[];
    case 'lead': return tenant.leads(tenantId) as readonly AnyRecord[];
    case 'finance-close-line': return tenant.financeCloseLines(tenantId) as readonly AnyRecord[];
    case 'published-figure': return tenant.publishedFigures(tenantId) as readonly AnyRecord[];
    case 'signed-measure': return tenant.signedMeasures(tenantId) as readonly AnyRecord[];
    case 'seat': return tenant.seats(tenantId) as readonly AnyRecord[];
    case 'ramp-curve': return tenant.rampCurves(tenantId) as readonly AnyRecord[];
    case 'requisition': return tenant.requisitions(tenantId) as readonly AnyRecord[];
    case 'capacity-plan': return tenant.capacityPlans(tenantId) as readonly AnyRecord[];
    case 'capacity-plan-line': return tenant.capacityPlanLines(tenantId) as readonly AnyRecord[];
    case 'build-log': return tenant.buildLogs(tenantId) as readonly AnyRecord[];
    case 'region-coverage': return tenant.regionCoverage(tenantId) as readonly AnyRecord[];
    case 'enrichment-run': return tenant.enrichmentRuns(tenantId) as readonly AnyRecord[];
    case 'enrichment-contract': return tenant.enrichmentContracts(tenantId) as readonly AnyRecord[];
    case 'campaign-membership': return tenant.campaignMemberships(tenantId) as readonly AnyRecord[];
    case 'cohort-attainment': return tenant.cohortAttainments(tenantId) as readonly AnyRecord[];
    case 'decision-option': return tenant.decisionOptions(tenantId) as readonly AnyRecord[];
    case 'reporting-booking': return tenant.reportingBookings(tenantId) as readonly AnyRecord[];
    case 'call-recording': return tenant.callRecordingsAll(tenantId) as readonly AnyRecord[];
    // Wave 2 (W2): the coverage rules a shared European allocation is read from (N14).
    case 'coverage-rule': return tenant.coverageRules(tenantId) as readonly AnyRecord[];
    // Wave 2 (W2): the growth team's experiment briefs.
    case 'experiment-brief': return tenant.experimentBriefs(tenantId) as readonly AnyRecord[];
  }
}

// The value a join folds to, as `sameValue` folds: case, punctuation and surrounding
// whitespace do not distinguish two cells ("Renewal, no deal named" is "Renewal no deal named").
const fold = (value: unknown): string => text(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Join a rule's records to the request's material by key, as a screen candidate list is joined:
// the attached table's `key` column holds each row's reference value, matched against the
// record's `match` field. No table with that column stops the stage rather than reading the
// whole population. `select` narrows a key that matches several records to the one the row names.
export function joinByTable(records: readonly AnyRecord[], join: TableJoin, material: readonly JobMaterial[], what: string): readonly AnyRecord[] {
  for (const item of material) {
    const table = parseTable(item);
    if (!table) continue;
    const at = new Map<string, number>();
    table.header.forEach((name, index) => at.set(name.trim().toLowerCase(), index));
    const keyAt = at.get(join.key.toLowerCase());
    if (keyAt === undefined) continue;
    const selectAt = join.select ? at.get(join.select.column.toLowerCase()) : undefined;
    if (join.select && selectAt === undefined) throw new Error('The table ' + item.title + ' has no ' + join.select.column + ' column to select the ' + what + ' by.');
    const wanted = new Map<string, string | undefined>();
    for (const row of table.rows) {
      const key = fold(row.cells[keyAt]);
      if (!key) continue;
      wanted.set(key, join.select ? fold(row.cells[selectAt!]) : undefined);
    }
    if (!wanted.size) throw new Error('The table ' + item.title + ' names no ' + what + ' in its ' + join.key + ' column.');
    return records.filter((record) => {
      const key = fold(record[join.match]);
      if (!wanted.has(key)) return false;
      if (!join.select) return true;
      return fold(record[join.select.field]) === wanted.get(key);
    });
  }
  throw new Error('No attached table has the ' + join.key + ' column the ' + what + ' joins by.');
}

export function readRecords(tenant: TenantSource, tenantId: string, rule: RecordRule, material: readonly JobMaterial[]): readonly AnyRecord[] {
  const all = collection(tenant, tenantId, rule.object);
  const filtered = rule.where === undefined ? all : all.filter((record) => rule.where!.every((condition) => condition.values.some((value) => sameValue(record[condition.field], value))));
  return rule.table === undefined ? filtered : joinByTable(filtered, rule.table, material, rule.object);
}

const labelOf = (record: AnyRecord): string => {
  for (const field of ['name', 'opportunityName', 'company', 'label', 'title', 'period', 'step']) {
    const value = text(record[field]);
    if (value) return value;
  }
  return record.id;
};

const receiptOf = (object: string, record: AnyRecord, field: string): Receipt => ({sourceId: object, recordId: record.id, field});

// Every value of a construction comes from the one evaluator; a leaf the records do not supply
// stops the construction rather than defaulting.
function buildSteps(templates: readonly Template[], leaves: ReadonlyMap<string, number>, what: string): Step[] {
  const result = evaluateConstruction(templates, (step) => {
    if (!leaves.has(step.stepId)) throw new Error('The construction of ' + what + ' reads ' + step.stepId + ', which no record supplies.');
    return leaves.get(step.stepId)!;
  });
  if ('error' in result) throw new Error('The construction of ' + what + ' cannot be computed: ' + result.error);
  return templates.map((template) => ({...template, value: result.get(template.stepId)!}));
}

const asOfOf = (rule: RecordRule, tenant: TenantSource, tenantId: string): string | undefined => {
  if (rule.asOf === 'tenant') {
    const value = tenant.asOf(tenantId);
    if (!value) throw new Error('The tenant holds no clock to read the ' + rule.object + ' records as of.');
    return value.slice(0, 10);
  }
  const asOfRecords = collection(tenant, tenantId, rule.asOf.object);
  const record = asOfRecords[0];
  if (!record) throw new Error('No ' + rule.asOf.object + ' record holds the date the read is cut at.');
  const value = text(record[rule.asOf.field]);
  if (!value) throw new Error('The ' + rule.asOf.object + ' record holds no ' + rule.asOf.field + ' date.');
  return value.slice(0, 10);
};

export interface MeasureFigureResult {
  key: string;
  label: string;
  unit?: string;
  value: number;
  asOf?: string;
  construction: Step[];
}

// A figure's input step cites the record and the field it read. The published figure's input
// also names the source query the figure was built from, which is on its own record.
const inputReceipt = (object: RecordRule['object'], record: AnyRecord, field: string): Receipt => {
  const receipt = receiptOf(object, record, field);
  if (object === 'published-figure') {
    const query = text(record.sourceQuery);
    if (query) receipt.excerpt = query.slice(0, 2000);
  }
  return receipt;
};

function figureTemplates(rule: FigureRule, records: readonly AnyRecord[], leaves: Map<string, number>): Template[] {
  const templates: Template[] = records.map((record) => {
    const stepId = safeId(record.id);
    leaves.set(stepId, rule.combine === 'count' ? 1 : numericStrict(record[rule.records.amount ?? ''], rule.label + ' ' + record.id));
    return {stepId, label: labelOf(record), op: 'input', inputs: [], receipts: [inputReceipt(rule.records.object, record, rule.records.amount ?? 'id')]};
  });
  templates.push({stepId: 'value', label: rule.label, op: rule.combine === 'count' ? 'count' : 'sum', inputs: templates.map((template) => template.stepId), receipts: []});
  return templates;
}

// The records a rule reads, cut at the as-of date: a record whose `cut` field is after the date
// is not read, so a figure states the date its read was cut at.
function cutRecords(rule: RecordRule, records: readonly AnyRecord[], asOf: string | undefined): readonly AnyRecord[] {
  if (rule.cut === undefined || asOf === undefined) return records;
  return records.filter((record) => text(record[rule.cut!]).slice(0, 10) <= asOf);
}

// One figure: an input step per record, then a sum (or a count). The construction rests on the
// records and ends at the figure's value, computed by the evaluator.
export function buildFigure(rule: FigureRule, recordsIn: readonly AnyRecord[], tenant: TenantSource, tenantId: string): MeasureFigureResult {
  const asOf = asOfOf(rule.records, tenant, tenantId);
  const records = cutRecords(rule.records, recordsIn, asOf);
  const leaves = new Map<string, number>();
  const steps = buildSteps(figureTemplates(rule, records, leaves), leaves, 'figure ' + rule.key);
  return {key: rule.key, label: rule.label, ...(rule.unit === undefined ? {} : {unit: rule.unit}), value: steps.at(-1)!.value, ...(asOf === undefined ? {} : {asOf}), construction: steps};
}

// A tolerance figure: the numerator's records over the denominator's, as one construction. Both
// sides read their own records' inputs, so the ratio recomputes; a zero denominator is refused by
// the evaluator rather than stated as 0.
export function buildRatio(rule: RatioRule, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureFigureResult {
  const numeratorRecords = readRecords(tenant, tenantId, rule.numerator.records, material);
  const denominatorRecords = readRecords(tenant, tenantId, rule.denominator.records, material);
  const leaves = new Map<string, number>();
  const templates: Template[] = [];
  const numInputs = numeratorRecords.map((record) => {
    const stepId = 'n-' + safeId(record.id);
    leaves.set(stepId, numericStrict(record[rule.numerator.records.amount ?? ''], rule.numerator.label + ' ' + record.id));
    return {stepId, label: labelOf(record), op: 'input' as StepOp, inputs: [] as string[], receipts: [receiptOf(rule.numerator.records.object, record, rule.numerator.records.amount ?? 'id')]};
  });
  const denInputs = denominatorRecords.map((record) => {
    const stepId = 'd-' + safeId(record.id);
    leaves.set(stepId, numericStrict(record[rule.denominator.records.amount ?? ''], rule.denominator.label + ' ' + record.id));
    return {stepId, label: labelOf(record), op: 'input' as StepOp, inputs: [] as string[], receipts: [receiptOf(rule.denominator.records.object, record, rule.denominator.records.amount ?? 'id')]};
  });
  templates.push(
    ...numInputs, ...denInputs,
    {stepId: 'numerator', label: rule.numerator.label, op: 'sum', inputs: numInputs.map((step) => step.stepId), receipts: []},
    {stepId: 'denominator', label: rule.denominator.label, op: 'sum', inputs: denInputs.map((step) => step.stepId), receipts: []},
    {stepId: 'value', label: rule.label, op: 'ratio', inputs: ['numerator', 'denominator'], receipts: []},
  );
  const steps = buildSteps(templates, leaves, 'tolerance ' + rule.key);
  return {key: rule.key, label: rule.label, ...(rule.unit === undefined ? {} : {unit: rule.unit}), value: steps.at(-1)!.value, construction: steps};
}

export type DifferenceSide = 'matched' | 'leftOnly' | 'rightOnly';

// The person who settles a difference, read from the users records (review F4). The record's own
// owner field names the person; when it names none, only a user who holds a role the tenant uses
// can stand in. A role that names no person is not an owner, so it stops the stage.
function ownerOf(tenant: TenantSource, tenantId: string, record: AnyRecord | undefined, ownerField: string | undefined, role: string | undefined): {owner: string; receipts: Receipt[]} {
  const userId = ownerField === undefined || record === undefined ? '' : text(record[ownerField]);
  const user = userId ? tenant.userById(tenantId, userId) : null;
  if (user) {
    const receipts: Receipt[] = [{sourceId: 'user', recordId: user.id, field: 'name'}];
    return {owner: role ? user.name + ', ' + role : user.name, receipts};
  }
  if (role && (USER_ROLES as readonly string[]).includes(role)) {
    const holder = tenant.users(tenantId).find((candidate) => candidate.role === role && candidate.active);
    if (holder) return {owner: holder.name + ', ' + role, receipts: [{sourceId: 'user', recordId: holder.id, field: 'role'}]};
  }
  throw new Error('The difference on ' + (record?.id ?? 'a record') + ' names no owner who is a user in the tenant.');
}

// A difference built from the records that make it up: a matched pair, or a record on one side.
// Its kind, cause or open question come from its own record or the config; code does not invent
// one to fill the slot.
function makeDifference(input: {
  differenceId: string;
  label: string;
  side: DifferenceSide;
  left?: AnyRecord;
  right?: AnyRecord;
  leftRule: RecordRule;
  rightRule: RecordRule;
  leftAmount: number;
  rightAmount: number;
  rule: DifferenceRule;
  tenant: TenantSource;
  tenantId: string;
}): Difference {
  const {rule, side, left, right, leftRule, rightRule} = input;
  const leaves = new Map<string, number>();
  const templates: Template[] = [];
  if (left) {
    const stepId = 'l-' + safeId(left.id);
    leaves.set(stepId, input.leftAmount);
    templates.push({stepId, label: labelOf(left), op: 'input', inputs: [], receipts: [receiptOf(leftRule.object, left, leftRule.amount ?? 'id')]});
  }
  if (right) {
    const stepId = 'r-' + safeId(right.id);
    leaves.set(stepId, input.rightAmount);
    templates.push({stepId, label: labelOf(right), op: 'input', inputs: [], receipts: [receiptOf(rightRule.object, right, rightRule.amount ?? 'id')]});
  }
  if (left && right) {
    templates.push({stepId: 'difference', label: input.label, op: 'difference', inputs: ['l-' + safeId(left.id), 'r-' + safeId(right.id)], receipts: []});
  } else if (left) {
    leaves.set('none', 0);
    templates.push({stepId: 'none', label: 'No record on the other side', op: 'constant', inputs: [], receipts: []});
    templates.push({stepId: 'difference', label: input.label, op: 'difference', inputs: ['l-' + safeId(left.id), 'none'], receipts: []});
  } else if (right) {
    leaves.set('none', 0);
    templates.push({stepId: 'none', label: 'No record on the other side', op: 'constant', inputs: [], receipts: []});
    templates.push({stepId: 'difference', label: input.label, op: 'difference', inputs: ['none', 'r-' + safeId(right.id)], receipts: []});
  }
  const steps = buildSteps(templates, leaves, 'difference ' + input.differenceId);
  const own = left ?? right!;
  const ownRule = left ? leftRule : rightRule;
  const statedKind = rule.kindField ? text(own[rule.kindField]).trim() : '';
  const kind = statedKind || (rule.classify === 'join' ? rule.bySide?.[side] : undefined);
  const cause = rule.causeField ? text(own[rule.causeField]).trim() : '';
  const question = rule.questionField ? text(own[rule.questionField]).trim() : '';
  const ownerRule = rule.owners.find((owner) => owner.kind === kind);
  if (!ownerRule) throw new Error('The difference on ' + own.id + ' has kind ' + (kind ?? 'none') + ', which no owner rule settles.');
  const resolved = ownerOf(input.tenant, input.tenantId, own, ownRule.owner?.field, ownerRule.role);
  const difference: Difference = {
    differenceId: input.differenceId,
    label: input.label,
    amount: steps.at(-1)!.value,
    construction: steps,
    ...(kind ? {kind: kind as Difference['kind']} : {}),
    owner: resolved.owner,
    receipts: [...steps.flatMap((step) => step.receipts), ...resolved.receipts].slice(0, 50),
  };
  if (cause) difference.cause = cause;
  else if (question) difference.openQuestion = question;
  else if (rule.openQuestion) difference.openQuestion = rule.openQuestion;
  else throw new Error('The difference on ' + own.id + ' states no cause and no open question.');
  return difference;
}

export interface MeasureReconciliationResult {
  reconciliationId: string;
  label: string;
  left: {key: string; value: number};
  right: {key: string; value: number};
  differences: Difference[];
}

export interface MeasureStageResult {
  stageId: string;
  figures: MeasureFigureResult[];
  reconciliation?: MeasureReconciliationResult;
  // The carried population a wave-2 stage worked on, named by role, so a finding that words it
  // reads the stage's own result rather than a record (ADR 0015).
  population?: {role: string; items: {itemId: string; label: string}[]}[];
}

type ReconcilePolicy = {reconcile: {left: string; right: string; label: string; join: readonly {left: string; right: string}[]}; differences: DifferenceRule};

function reconcileByJoin(policy: ReconcilePolicy, leftRule: FigureRule, rightRule: FigureRule, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureReconciliationResult {
  const {reconcile, differences: rule} = policy;
  const leftRecords = readRecords(tenant, tenantId, leftRule.records, material);
  const rightRecords = readRecords(tenant, tenantId, rightRule.records, material);
  const left = buildFigure(leftRule, leftRecords, tenant, tenantId);
  const right = buildFigure(rightRule, rightRecords, tenant, tenantId);
  const used = new Set<number>();
  const differences: Difference[] = [];
  for (const record of cutRecords(leftRule.records, leftRecords, left.asOf)) {
    const match = cutRecords(rightRule.records, rightRecords, right.asOf).findIndex((candidate, at) => !used.has(at) && reconcile.join.every((pair) => sameValue(record[pair.left], candidate[pair.right])));
    const leftAmount = leftRule.combine === 'count' ? 1 : numericStrict(record[leftRule.records.amount ?? ''], leftRule.label + ' ' + record.id);
    if (match >= 0) {
      used.add(match);
      const other = cutRecords(rightRule.records, rightRecords, right.asOf)[match]!;
      const rightAmount = rightRule.combine === 'count' ? 1 : numericStrict(other[rightRule.records.amount ?? ''], rightRule.label + ' ' + other.id);
      if (!sameNumber(leftAmount, rightAmount)) differences.push(makeDifference({differenceId: record.id, label: labelOf(record) + ': ' + leftRule.label + ' over ' + rightRule.label, side: 'matched', left: record, right: other, leftRule: leftRule.records, rightRule: rightRule.records, leftAmount, rightAmount, rule, tenant, tenantId}));
    } else {
      differences.push(makeDifference({differenceId: record.id, label: labelOf(record) + ': on ' + leftRule.label + ' only', side: 'leftOnly', left: record, leftRule: leftRule.records, rightRule: rightRule.records, leftAmount, rightAmount: 0, rule, tenant, tenantId}));
    }
  }
  cutRecords(rightRule.records, rightRecords, right.asOf).forEach((record, at) => {
    if (used.has(at)) return;
    const rightAmount = rightRule.combine === 'count' ? 1 : numericStrict(record[rightRule.records.amount ?? ''], rightRule.label + ' ' + record.id);
    differences.push(makeDifference({differenceId: record.id, label: labelOf(record) + ': on ' + rightRule.label + ' only', side: 'rightOnly', right: record, leftRule: leftRule.records, rightRule: rightRule.records, leftAmount: 0, rightAmount, rule, tenant, tenantId}));
  });
  return {reconciliationId: safeId(leftRule.key + '-less-' + rightRule.key), label: reconcile.label, left: {key: left.key, value: left.value}, right: {key: right.key, value: right.value}, differences};
}

// A difference built from a set of records rather than a join: E08's inflated results. Its amount
// is those records' amounts combined, its question or cause is read from the records or stated by
// the config, and its owner is a person in the tenant. A set whose records state different causes
// is one difference per cause, each citing the records that state it.
function differencesFromSources(sources: readonly DifferenceSource[], tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): Difference[] {
  const result: Difference[] = [];
  for (const source of sources) {
    const records = readRecords(tenant, tenantId, source.records, material);
    if (!records.length) continue;
    const groups = new Map<string, AnyRecord[]>();
    for (const record of records) {
      const cause = source.causeField ? text(record[source.causeField]).trim() : '';
      const question = source.questionField ? text(record[source.questionField]).trim() : '';
      const key = cause + '\u0000' + question;
      groups.set(key, [...(groups.get(key) ?? []), record]);
    }
    let part = 0;
    for (const [key, group] of groups) {
      const [cause, question] = key.split('\u0000');
      const differenceId = groups.size === 1 ? source.differenceId : source.differenceId + '-' + (part + 1);
      part += 1;
      const leaves = new Map<string, number>();
      const templates: Template[] = group.map((record) => {
        const stepId = safeId(record.id);
        leaves.set(stepId, 1);
        return {stepId, label: labelOf(record), op: 'input' as StepOp, inputs: [] as string[], receipts: [receiptOf(source.records.object, record, source.records.amount ?? 'id')]};
      });
      templates.push({stepId: 'value', label: source.label, op: 'count', inputs: templates.map((template) => template.stepId), receipts: []});
      const steps = buildSteps(templates, leaves, 'difference ' + differenceId);
      const resolved = ownerOf(tenant, tenantId, group[0], source.records.owner?.field, source.ownerRole);
      const difference: Difference = {
        differenceId,
        label: source.label,
        amount: steps.at(-1)!.value,
        construction: steps,
        ...(source.kind ? {kind: source.kind} : {}),
        owner: resolved.owner,
        receipts: [...steps.flatMap((step) => step.receipts), ...resolved.receipts].slice(0, 50),
      };
      if (cause) difference.cause = cause;
      else if (question) difference.openQuestion = question;
      else if (source.openQuestion) difference.openQuestion = source.openQuestion;
      else throw new Error('The difference ' + differenceId + ' states no cause and no open question.');
      result.push(difference);
    }
  }
  return result;
}

// The published figure's reconciliation (N02). The published record states one number; the
// recomputed population is the signed measure's definition, and the records the published
// definition names and the signed one does not are the difference. When those records explain
// the gap the difference is theirs, a definition difference with a cause; when they do not, the
// gap is an honest open question.
function reconcilePublished(policy: Extract<MeasurePolicy, {kind: 'published-figure'}>, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureReconciliationResult {
  const publishedRecords = readRecords(tenant, tenantId, policy.published.records, material);
  const recomputedRecords = readRecords(tenant, tenantId, policy.recomputed.records, material);
  const published = buildFigure(policy.published, publishedRecords, tenant, tenantId);
  const recomputed = buildFigure(policy.recomputed, recomputedRecords, tenant, tenantId);
  const definitionRecords = readRecords(tenant, tenantId, policy.definition.records, material);
  const definition = buildFigure(policy.definition, definitionRecords, tenant, tenantId);
  // The signed measure the comparison rests on, read from its record (review F5).
  const signedRecords = readRecords(tenant, tenantId, {object: 'signed-measure', asOf: 'tenant'}, material);
  if (signedRecords.length !== 1) throw new Error('N02 reads the signed measure from its record; the tenant holds ' + signedRecords.length + '.');
  const signed = signedRecords[0]!;
  if (text(signed.object) !== policy.signedMeasure.object || text(signed.field) !== policy.signedMeasure.field) {
    throw new Error('The signed measure defines ' + text(signed.object) + '.' + text(signed.field) + ', not ' + policy.signedMeasure.object + '.' + policy.signedMeasure.field + '.');
  }
  const signedReceipt: Receipt = {sourceId: 'signed-measure', recordId: signed.id, field: 'definition'};
  if (published.asOf !== undefined) recomputed.asOf = published.asOf;
  const differences: Difference[] = [];
  if (!sameNumber(published.value, recomputed.value)) {
    const gap = published.value - recomputed.value;
    const own = publishedRecords[0];
    if (!own) throw new Error('The published figure names no record.');
    const rule = policy.differences;
    const kind = rule.bySide?.matched ?? rule.kinds[0]!;
    const ownerRule = rule.owners.find((owner) => owner.kind === kind);
    if (!ownerRule) throw new Error('The published difference has kind ' + kind + ', which no owner rule settles.');
    const resolved = ownerOf(tenant, tenantId, own, policy.published.records.owner?.field, ownerRule.role);
    if (sameNumber(definition.value, gap)) {
      // The published definition's own population makes the gap: its records are the difference.
      const price = rule.causeField ? text(own[rule.causeField]).trim() : '';
      const question = rule.questionField ? text(own[rule.questionField]).trim() : '';
      const difference: Difference = {
        differenceId: published.key + '-difference',
        label: 'The published definition over the signed measure',
        amount: definition.construction.at(-1)!.value,
        construction: definition.construction,
        kind,
        owner: resolved.owner,
        receipts: [...definition.construction.flatMap((step) => step.receipts), signedReceipt, ...resolved.receipts].slice(0, 50),
      };
      if (price) difference.cause = price;
      else if (question) difference.openQuestion = question;
      else throw new Error('The published difference states no cause and no open question.');
      differences.push(difference);
    } else {
      // The records do not explain the gap: the honest open question (ADR 0012, Limits).
      if (!rule.openQuestion) throw new Error('The published figure differs by ' + gap + ' and the records do not explain it; no open question is stated.');
      const leaves = new Map<string, number>();
      const templates: Template[] = [published, recomputed].flatMap((figure, side) => figure.construction.map((step) => {
        const stepId = (side === 0 ? 'p-' : 'r-') + step.stepId;
        if (step.op === 'input') leaves.set(stepId, step.value);
        return {...step, stepId, inputs: step.inputs.map((id) => (side === 0 ? 'p-' : 'r-') + id)};
      }));
      templates.push({stepId: 'value', label: 'Published less recomputed', op: 'difference', inputs: ['p-value', 'r-value'], receipts: []});
      const steps = buildSteps(templates, leaves, 'published difference');
      differences.push({
        differenceId: published.key + '-difference',
        label: 'Published figure over the recomputed figure',
        amount: steps.at(-1)!.value,
        construction: steps,
        kind,
        owner: resolved.owner,
        openQuestion: rule.openQuestion,
        receipts: [...steps.flatMap((step) => step.receipts), signedReceipt, ...resolved.receipts].slice(0, 50),
      });
    }
  }
  return {reconciliationId: 'published-less-recomputed', label: 'Published figure less recomputed figure', left: {key: published.key, value: published.value}, right: {key: recomputed.key, value: recomputed.value}, differences};
}

// The date the tenant believes it is, as the figures' as-of date: two figures reconciled
// together must be read as of the same date, and the tenant's own clock is that date.
function cutDate(tenant: TenantSource, tenantId: string): string {
  const asOf = tenant.asOf(tenantId);
  if (!asOf) throw new Error('The tenant holds no clock to read the records as of.');
  return asOf.slice(0, 10);
}

// A figure whose inputs are records an earlier step already selected: one input step per record
// (its amount, or 1 for a count) and a sum or count over them. Used where the engine has already
// filtered the records (a derived reliability, a usable subset), so the construction still rests
// on the records it read rather than on a number the engine placed.
function figureFromRecords(input: {
  key: string; label: string; unit?: string; asOf?: string;
  records: readonly AnyRecord[]; object: RecordRule['object']; amount?: string;
}): MeasureFigureResult {
  const {key, label, unit, asOf, records, object, amount} = input;
  const leaves = new Map<string, number>();
  const templates: Template[] = records.map((record) => {
    const stepId = safeId(record.id);
    leaves.set(stepId, amount === undefined ? 1 : numericStrict(record[amount], label + ' ' + record.id));
    return {stepId, label: labelOf(record), op: 'input' as StepOp, inputs: [] as string[], receipts: [receiptOf(object, record, amount ?? 'id')]};
  });
  templates.push({stepId: 'value', label, op: amount === undefined ? 'count' : 'sum', inputs: templates.map((template) => template.stepId), receipts: []});
  const steps = buildSteps(templates, leaves, 'figure ' + key);
  return {key, label, ...(unit === undefined ? {} : {unit}), value: steps.at(-1)!.value, ...(asOf === undefined ? {} : {asOf}), construction: steps};
}

// One figure over another: the numerator's and the denominator's own constructions, renamed, with
// the ratio on top, so the ratio recomputes from the parts rather than from a second read of the
// records.
function ratioFromFigures(input: {key: string; label: string; unit?: string; asOf?: string; numerator: MeasureFigureResult; denominator: MeasureFigureResult}): MeasureFigureResult {
  const {key, label, unit, asOf, numerator, denominator} = input;
  const templates: Template[] = [];
  const leaves = new Map<string, number>();
  const renames = (side: string, figure: MeasureFigureResult): void => {
    for (const step of figure.construction) {
      const stepId = side + '-' + step.stepId;
      if (step.op === 'input') leaves.set(stepId, step.value);
      templates.push({...step, stepId, inputs: step.inputs.map((id) => side + '-' + id)});
    }
  };
  renames('n', numerator);
  renames('d', denominator);
  templates.push({stepId: 'value', label, op: 'ratio', inputs: ['n-value', 'd-value'], receipts: []});
  const steps = buildSteps(templates, leaves, 'ratio ' + key);
  return {key, label, ...(unit === undefined ? {} : {unit}), value: steps.at(-1)!.value, ...(asOf === undefined ? {} : {asOf}), construction: steps};
}

// A difference built from a group of records: its amount is the group's own construction (a count,
// or a sum of the amount field it names). Its owner and its cause or question are the group's own:
// every record must name the same owner, and state the same cause or question where a field is
// read, or the stage stops with the reason rather than letting the first record settle the group.
function differenceFromGroup(input: {
  differenceId: string; label: string; group: readonly AnyRecord[]; object: RecordRule['object'];
  amount?: string; kind?: DifferenceSideKind;
  causeField?: string; questionField?: string; cause?: string; question?: string; openQuestion?: string;
  ownerRole: string; ownerField?: string; tenant: TenantSource; tenantId: string;
}): Difference {
  const figure = figureFromRecords({key: input.differenceId, label: input.label, records: input.group, object: input.object, ...(input.amount === undefined ? {} : {amount: input.amount})});
  const owners = input.group.map((record) => ownerOf(input.tenant, input.tenantId, record, input.ownerField, input.ownerRole).owner);
  const distinctOwners = [...new Set(owners)];
  if (distinctOwners.length > 1) throw new Error('The difference ' + input.differenceId + ' groups records whose owners differ: ' + distinctOwners.join('; ') + '.');
  const distinctValues = (field: string | undefined): string[] =>
    field === undefined ? [] : [...new Set(input.group.map((record) => text(record[field]).trim()).filter((value) => value))];
  const causes = distinctValues(input.causeField);
  const questions = distinctValues(input.questionField);
  if (causes.length > 1) throw new Error('The difference ' + input.differenceId + ' groups records that state different causes: ' + causes.join('; ') + '.');
  if (questions.length > 1) throw new Error('The difference ' + input.differenceId + ' groups records that state different questions: ' + questions.join('; ') + '.');
  const cause = causes[0] ?? input.cause;
  const question = questions[0] ?? input.question;
  const own = input.group[0]!;
  const resolved = ownerOf(input.tenant, input.tenantId, own, input.ownerField, input.ownerRole);
  const difference: Difference = {
    differenceId: input.differenceId,
    label: input.label,
    amount: figure.value,
    construction: figure.construction,
    ...(input.kind === undefined ? {} : {kind: input.kind}),
    owner: resolved.owner,
    receipts: [...figure.construction.flatMap((step) => step.receipts), ...resolved.receipts].slice(0, 50),
  };
  if (cause) difference.cause = cause;
  else if (question) difference.openQuestion = question;
  else if (input.openQuestion) difference.openQuestion = input.openQuestion;
  else throw new Error('The difference ' + input.differenceId + ' states no cause and no open question.');
  return difference;
}

// A12: the provider's cost, one input pair and a product per contract, summed. The total is a sum
// step over the parts, never a number the engine places.
function enrichmentCostFigure(spec: {key: string; label: string; unit?: string; asOf?: string}, contracts: readonly AnyRecord[], usedCreditsField: string, unitCostField: string): MeasureFigureResult {
  const templates: Template[] = [];
  const leaves = new Map<string, number>();
  const parts: string[] = [];
  for (const record of contracts) {
    const creditsId = 'credits-' + safeId(record.id);
    const unitId = 'unit-' + safeId(record.id);
    const partId = 'cost-' + safeId(record.id);
    leaves.set(creditsId, numericStrict(record[usedCreditsField], spec.label + ' ' + record.id));
    leaves.set(unitId, numericStrict(record[unitCostField], spec.label + ' ' + record.id));
    templates.push({stepId: creditsId, label: labelOf(record) + ' credits used', op: 'input', inputs: [], receipts: [receiptOf('enrichment-contract', record, usedCreditsField)]});
    templates.push({stepId: unitId, label: labelOf(record) + ' unit cost', op: 'input', inputs: [], receipts: [receiptOf('enrichment-contract', record, unitCostField)]});
    templates.push({stepId: partId, label: labelOf(record) + ' cost', op: 'product', inputs: [creditsId, unitId], receipts: []});
    parts.push(partId);
  }
  templates.push({stepId: 'value', label: spec.label, op: 'sum', inputs: parts, receipts: []});
  const steps = buildSteps(templates, leaves, 'figure ' + spec.key);
  return {key: spec.key, label: spec.label, ...(spec.unit === undefined ? {} : {unit: spec.unit}), value: steps.at(-1)!.value, ...(spec.asOf === undefined ? {} : {asOf: spec.asOf}), construction: steps};
}

// A12: the volume of runs, the ones the provider matched, the ones whose match key names exactly
// one account, and the provider's cost. The matched runs whose key names several accounts are the
// false matches the reconciliation is built from.
function buildEnrichmentQuality(policy: Extract<MeasurePolicy, {kind: 'enrichment-quality'}>, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureStageResult {
  const asOf = cutDate(tenant, tenantId);
  const runs = readRecords(tenant, tenantId, policy.runs, material);
  const accounts = collection(tenant, tenantId, policy.accounts.object);
  const matchedRuns = runs.filter((record) => record[policy.matchedField] === true);
  const isReliable = (record: AnyRecord): boolean => {
    const key = fold(record[policy.matchKeyField]);
    if (!key) throw new Error('The enrichment run ' + record.id + ' matched with no key, so nothing settles what it matched.');
    const holders = accounts.filter((account) => fold(account[policy.accounts.domainField]) === key);
    // A key that names no account is not an unreliable match, it is a read the records do not
    // hold: the stage stops rather than counting it as false.
    if (!holders.length) throw new Error('The enrichment run ' + record.id + ' matched on ' + text(record[policy.matchKeyField]) + ', which no account holds.');
    return holders.length === 1;
  };
  const reliableRuns = matchedRuns.filter(isReliable);
  const falseRuns = matchedRuns.filter((record) => !isReliable(record));
  const volume = figureFromRecords({key: policy.figures.volume.key, label: policy.figures.volume.label, asOf, records: runs, object: policy.runs.object});
  const matched = figureFromRecords({key: policy.figures.matched.key, label: policy.figures.matched.label, asOf, records: matchedRuns, object: policy.runs.object});
  const reliable = figureFromRecords({key: policy.figures.reliable.key, label: policy.figures.reliable.label, asOf, records: reliableRuns, object: policy.runs.object});
  const contracts = readRecords(tenant, tenantId, policy.contracts, material);
  const cost = enrichmentCostFigure({...policy.figures.cost, asOf}, contracts, policy.usedCreditsField, policy.unitCostField);
  const differences: Difference[] = [];
  if (!sameNumber(matched.value, reliable.value)) {
    if (!falseRuns.length) throw new Error('The matched figure exceeds the reliable one and no run shows why.');
    const kind = policy.differences.bySide?.matched ?? policy.differences.kinds[0]!;
    const ownerRule = policy.differences.owners.find((owner) => owner.kind === kind);
    if (!ownerRule) throw new Error('The false matches have kind ' + kind + ', which no owner rule settles.');
    differences.push(differenceFromGroup({
      differenceId: policy.differenceId,
      label: policy.figures.matched.label + ' over ' + policy.figures.reliable.label,
      group: falseRuns,
      object: policy.runs.object,
      kind,
      ...(policy.differences.causeField === undefined ? {} : {causeField: policy.differences.causeField}),
      ...(policy.differences.questionField === undefined ? {} : {questionField: policy.differences.questionField}),
      ...(policy.differences.openQuestion === undefined ? {} : {openQuestion: policy.differences.openQuestion}),
      ownerRole: ownerRule.role,
      ...(policy.runs.owner ? {ownerField: policy.runs.owner.field} : {}),
      tenant,
      tenantId,
    }));
  }
  return {
    stageId: '',
    figures: [volume, matched, reliable, cost],
    reconciliation: {
      reconciliationId: safeId(matched.key + '-less-' + reliable.key),
      label: policy.figures.matched.label + ' less ' + policy.figures.reliable.label,
      left: {key: matched.key, value: matched.value},
      right: {key: reliable.key, value: reliable.value},
      differences,
    },
  };
}

// E13: the spend on a cohort's enrichment runs against the spend that earned. A run is bucketed
// into the first difference its records match — its account is excluded, nothing ever read the
// refresh, or the run added no coverage — so the buckets are disjoint and add up to the gap by
// construction. The runs in no bucket are the spend that earned and the accounts that can use it.
function buildEnrichmentSpend(policy: Extract<MeasurePolicy, {kind: 'enrichment-spend'}>, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureStageResult {
  const asOf = cutDate(tenant, tenantId);
  const runs = readRecords(tenant, tenantId, policy.runs, material);
  const accounts = collection(tenant, tenantId, policy.accounts.object);
  const accountOf = (record: AnyRecord): AnyRecord => {
    const account = accounts.find((candidate) => candidate.id === text(record.accountId));
    if (!account) throw new Error('The enrichment run ' + record.id + ' names account ' + text(record.accountId) + ', which the tenant does not hold.');
    return account;
  };
  const excluded = (record: AnyRecord): boolean => {
    const account = accountOf(record);
    if (policy.accounts.excludedStatuses.some((value) => sameValue(account[policy.accounts.statusField], value))) return true;
    return account[policy.accounts.doNotContactField] === true;
  };
  const unused = (record: AnyRecord): boolean => record[policy.usedAtField] === null || record[policy.usedAtField] === undefined;
  const addsNothing = (record: AnyRecord): boolean => numericStrict(record[policy.addedFieldsField], policy.figures.spend.label + ' ' + record.id) === 0;
  // The first difference the run matches, in the config's own order. A run that matches none is
  // spend that earned.
  const bucketOf = (record: AnyRecord): string | null => {
    for (const spec of policy.differences) {
      if (spec.condition === 'excluded-account' && excluded(record)) return spec.differenceId;
      if (spec.condition === 'abandoned-refresh' && unused(record)) return spec.differenceId;
      if (spec.condition === 'low-coverage' && addsNothing(record)) return spec.differenceId;
    }
    return null;
  };
  const earnedRuns = runs.filter((record) => bucketOf(record) === null);
  const spend = figureFromRecords({key: policy.figures.spend.key, label: policy.figures.spend.label, asOf, ...(policy.figures.spend.unit === undefined ? {} : {unit: policy.figures.spend.unit}), records: runs, object: policy.runs.object, amount: policy.costField});
  const usableSpend = figureFromRecords({key: policy.figures.usableSpend.key, label: policy.figures.usableSpend.label, asOf, ...(policy.figures.usableSpend.unit === undefined ? {} : {unit: policy.figures.usableSpend.unit}), records: earnedRuns, object: policy.runs.object, amount: policy.costField});
  const seen = new Set<string>();
  const onePerAccount: AnyRecord[] = [];
  for (const record of earnedRuns) {
    const id = text(record.accountId);
    if (seen.has(id)) continue;
    seen.add(id);
    onePerAccount.push(record);
  }
  const usable = figureFromRecords({key: policy.figures.usable.key, label: policy.figures.usable.label, asOf, records: onePerAccount, object: policy.runs.object});
  const costPerUsable = ratioFromFigures({key: policy.figures.costPerUsable.key, label: policy.figures.costPerUsable.label, asOf, ...(policy.figures.costPerUsable.unit === undefined ? {} : {unit: policy.figures.costPerUsable.unit}), numerator: spend, denominator: usable});
  const differences: Difference[] = [];
  for (const spec of policy.differences) {
    const group = runs.filter((record) => bucketOf(record) === spec.differenceId);
    if (!group.length) continue;
    differences.push(differenceFromGroup({
      differenceId: spec.differenceId,
      label: spec.label,
      group,
      object: policy.runs.object,
      amount: policy.costField,
      ...(spec.kind === undefined ? {} : {kind: spec.kind}),
      ...(spec.cause === undefined ? {} : {cause: spec.cause}),
      ...(spec.openQuestion === undefined ? {} : {openQuestion: spec.openQuestion}),
      ownerRole: spec.ownerRole,
      ...(policy.runs.owner ? {ownerField: policy.runs.owner.field} : {}),
      tenant,
      tenantId,
    }));
  }
  return {
    stageId: '',
    figures: [spend, usableSpend, usable, costPerUsable],
    reconciliation: {
      reconciliationId: safeId(spend.key + '-less-' + usableSpend.key),
      label: policy.figures.spend.label + ' less ' + policy.figures.usableSpend.label,
      left: {key: spend.key, value: spend.value},
      right: {key: usableSpend.key, value: usableSpend.value},
      differences,
    },
  };
}

// T04: the pipeline the campaign's accounts hold against the part of it the campaign can honestly
// claim. Each excluded opportunity falls in exactly one bucket — a prior relationship, an account
// that is already a customer, or a missing or defaulted source — so the buckets add up to the gap
// by construction.
function buildCampaignContribution(policy: Extract<MeasurePolicy, {kind: 'campaign-contribution'}>, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureStageResult {
  const asOf = cutDate(tenant, tenantId);
  const memberships = readRecords(tenant, tenantId, {object: policy.campaign.object, asOf: 'tenant', table: policy.campaign.table}, material);
  if (!memberships.length) throw new Error('The request names no campaign the membership records hold.');
  const membershipByAccount = new Map<string, AnyRecord>();
  for (const membership of memberships) {
    const accountId = text(membership[policy.campaign.accountField]);
    // A second membership for the same account would silently overwrite the first, so the stage
    // stops rather than read a campaign that names one account twice.
    if (membershipByAccount.has(accountId)) throw new Error('The campaign holds more than one membership for account ' + accountId + '; it needs one.');
    membershipByAccount.set(accountId, membership);
  }
  const opportunities = collection(tenant, tenantId, policy.opportunity.object).filter((record) => membershipByAccount.has(text(record[policy.opportunity.accountField])));
  const accounts = collection(tenant, tenantId, policy.accounts.object);
  const accountBy = new Map(accounts.map((account) => [account.id, account]));
  // The calls on the campaign's own accounts, scoped to them by the membership set.
  const calls = collection(tenant, tenantId, policy.calls.object).filter((call) => membershipByAccount.has(text(call[policy.calls.accountField])));
  const prior = (record: AnyRecord): boolean => {
    const accountId = text(record[policy.opportunity.accountField]);
    const membership = membershipByAccount.get(accountId);
    if (!membership) return false;
    const enrolledAt = Date.parse(text(membership[policy.campaign.enrolledField]));
    if (Date.parse(text(record[policy.opportunity.createdAtField])) < enrolledAt) return true;
    // A deal created after the enrolment is still a prior relationship when the account was
    // already on a call before it: the clause the job's words name.
    return calls.some((call) => text(call[policy.calls.accountField]) === accountId && Date.parse(text(call[policy.calls.occurredAtField])) < enrolledAt);
  };
  const customer = (record: AnyRecord): boolean => {
    const account = accountBy.get(text(record[policy.opportunity.accountField]));
    if (!account) return false;
    return policy.accounts.customerValues.some((value) => sameValue(account[policy.accounts.statusField], value));
  };
  const missingSource = (record: AnyRecord): boolean => policy.defaultedSources.some((value) => sameValue(record[policy.opportunity.sourceField], value));
  const campaignSourced = (record: AnyRecord): boolean => policy.origins.some((value) => sameValue(record[policy.opportunity.sourceField], value));
  const bucketOf = (record: AnyRecord): 'prior-relationship' | 'customer-registration' | 'missing-source' | null =>
    prior(record) ? 'prior-relationship' : customer(record) ? 'customer-registration' : missingSource(record) ? 'missing-source' : null;
  // Every reported deal is either campaign-sourced or in a bucket the job's words name. A deal
  // that is neither would leave the buckets short of the gap, so the stage stops with its reason
  // rather than dropping it silently.
  for (const record of opportunities) {
    if (bucketOf(record) === null && !campaignSourced(record)) {
      throw new Error('The deal ' + record.id + ' (' + text(record[policy.opportunity.sourceField]) + ') is neither campaign-sourced nor in a bucket the job names: ' + policy.origins.join(', ') + '.');
    }
  }
  const reported = figureFromRecords({key: policy.figures.reported.key, label: policy.figures.reported.label, asOf, ...(policy.figures.reported.unit === undefined ? {} : {unit: policy.figures.reported.unit}), records: opportunities, object: policy.opportunity.object, amount: policy.opportunity.amountField});
  const defensibleRuns = opportunities.filter((record) => bucketOf(record) === null && campaignSourced(record));
  const defensible = figureFromRecords({key: policy.figures.defensible.key, label: policy.figures.defensible.label, asOf, ...(policy.figures.defensible.unit === undefined ? {} : {unit: policy.figures.defensible.unit}), records: defensibleRuns, object: policy.opportunity.object, amount: policy.opportunity.amountField});
  const differences: Difference[] = [];
  for (const spec of policy.differences) {
    const group = opportunities.filter((record) => bucketOf(record) === spec.condition);
    if (!group.length) continue;
    differences.push(differenceFromGroup({
      differenceId: spec.differenceId,
      label: spec.label,
      group,
      object: policy.opportunity.object,
      amount: policy.opportunity.amountField,
      ...(spec.kind === undefined ? {} : {kind: spec.kind}),
      ...(spec.cause === undefined ? {} : {cause: spec.cause}),
      ...(spec.openQuestion === undefined ? {} : {openQuestion: spec.openQuestion}),
      ownerRole: spec.ownerRole,
      ownerField: policy.opportunity.ownerField,
      tenant,
      tenantId,
    }));
  }
  return {
    stageId: '',
    figures: [reported, defensible],
    reconciliation: {
      reconciliationId: safeId(reported.key + '-less-' + defensible.key),
      label: policy.figures.reported.label + ' less ' + policy.figures.defensible.label,
      left: {key: reported.key, value: reported.value},
      right: {key: defensible.key, value: defensible.value},
      differences,
    },
  };
}

// T13: the signed rule a view's filter comes from. The record holds the words and the typed
// classes ("stored twice"), so code reads the filter and a reader can see both. Each view is
// paired with the class named for it; the view's own table scopes the read, the class's condition
// is the filter, and the config's own filter must select the same population or the stage stops.
// The record is cited on the figure's own construction.
interface SignedRuleRecord {id: string; subject: string; classes: readonly {classId: string; when?: Condition}[]}

function signedRule(ref: SignedRuleRef, tenant: TenantSource, tenantId: string): SignedRuleRecord {
  const records = ref.collection === 'rulings' ? tenant.rulings(tenantId) : tenant.signedDefinitions(tenantId);
  const matches = records.filter((record) => record.subject.toLowerCase().includes(ref.subjectContains.toLowerCase()));
  if (matches.length !== 1) throw new Error('The ' + ref.collection + ' hold ' + matches.length + ' subjects containing "' + ref.subjectContains + '"; the signed rule needs exactly one.');
  return matches[0]!;
}

const factsOf = (record: AnyRecord): Record<string, string | number | boolean | null> => {
  const facts: Record<string, string | number | boolean | null> = {};
  for (const [field, value] of Object.entries(record)) {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') facts[field] = value;
  }
  return facts;
};

function readSignedView(input: {ref: SignedRuleRef; ruleRecord: SignedRuleRecord; classId: string; rule: FigureRule; tenant: TenantSource; tenantId: string; material: readonly JobMaterial[]}): readonly AnyRecord[] {
  const klass = input.ruleRecord.classes.find((candidate) => candidate.classId === input.classId);
  if (!klass) throw new Error('The signed rule ' + input.ruleRecord.id + ' has no class ' + input.classId + '.');
  if (!klass.when) throw new Error('The class ' + input.classId + ' of the signed rule ' + input.ruleRecord.id + ' states no condition.');
  const scoped = readRecords(input.tenant, input.tenantId, {...input.rule.records, where: undefined}, input.material);
  const byRule = scoped.filter((candidate) => holds(klass.when!, factsOf(candidate)));
  const byConfig = readRecords(input.tenant, input.tenantId, input.rule.records, input.material);
  const ids = (records: readonly AnyRecord[]): string => records.map((candidate) => candidate.id).sort().join(',');
  if (ids(byRule) !== ids(byConfig)) {
    throw new Error('The config filter for ' + input.rule.key + ' selects ' + byConfig.length + ' record(s) and the signed rule ' + input.ruleRecord.id + ' class ' + input.classId + ' selects ' + byRule.length + '; they must agree.');
  }
  return byConfig;
}

// Cite the signed rule on a figure's own construction: its value step names the record the filter
// was read from, so the figure's construction rests on it.
function citeRule(figure: MeasureFigureResult, ref: SignedRuleRef, recordId: string): MeasureFigureResult {
  const value = figure.construction.at(-1);
  if (value) value.receipts = [...value.receipts, {sourceId: ref.collection, recordId, field: 'classes'}].slice(0, 50);
  return figure;
}

export function measureStage(input: {policy: MeasurePolicy; carried?: ReadonlyMap<string, CarriedPart>; stageId: string; tenant: TenantSource; tenantId: string; material: readonly JobMaterial[]}): MeasureStageResult {
  const {policy, stageId, tenant, tenantId, material} = input;
  switch (policy.kind) {
    case 'operating-book': {
      const ruleRecord = policy.rule ? signedRule(policy.rule, tenant, tenantId) : null;
      if (policy.rule && !policy.classes) throw new Error('The signed rule needs a class named for each side.');
      if (!policy.rule && policy.classes) throw new Error('Classes are named but the policy names no signed rule.');
      const side = (rule: FigureRule, classId: string | undefined): MeasureFigureResult => {
        const records = policy.rule && ruleRecord && classId !== undefined
          ? readSignedView({ref: policy.rule, ruleRecord, classId, rule, tenant, tenantId, material})
          : readRecords(tenant, tenantId, rule.records, material);
        const figure = buildFigure(rule, records, tenant, tenantId);
        return policy.rule && ruleRecord ? citeRule(figure, policy.rule, ruleRecord.id) : figure;
      };
      const figures = [side(policy.left, policy.classes?.left), side(policy.right, policy.classes?.right)];
      return {stageId, figures, reconciliation: reconcileByJoin(policy, policy.left, policy.right, tenant, tenantId, material)};
    }
    case 'published-figure': {
      const published = buildFigure(policy.published, readRecords(tenant, tenantId, policy.published.records, material), tenant, tenantId);
      const recomputed = buildFigure(policy.recomputed, readRecords(tenant, tenantId, policy.recomputed.records, material), tenant, tenantId);
      if (published.asOf !== undefined) recomputed.asOf = published.asOf;
      return {stageId, figures: [published, recomputed], reconciliation: reconcilePublished(policy, tenant, tenantId, material)};
    }
    case 'operational-total': {
      const figures = [policy.total, policy.settled].map((rule) => buildFigure(rule, readRecords(tenant, tenantId, rule.records, material), tenant, tenantId));
      figures.push(buildRatio(policy.tolerance, tenant, tenantId, material));
      return {stageId, figures, reconciliation: reconcileByJoin(policy, policy.total, policy.settled, tenant, tenantId, material)};
    }
    case 'cohort-scorecard': {
      const figures = [policy.denominator, policy.negativeCases, policy.uncertainAttribution, policy.reported, policy.honest].map((rule) => buildFigure(rule, readRecords(tenant, tenantId, rule.records, material), tenant, tenantId));
      const reported = figures.find((figure) => figure.key === policy.reported.key)!;
      const honest = figures.find((figure) => figure.key === policy.honest.key)!;
      return {stageId, figures, reconciliation: {reconciliationId: 'reported-less-honest', label: policy.reconcile.label, left: {key: reported.key, value: reported.value}, right: {key: honest.key, value: honest.value}, differences: differencesFromSources(policy.differences, tenant, tenantId, material)}};
    }
    case 'capacity-model': {
      const figures = [policy.model, policy.approved].map((rule) => buildFigure(rule, readRecords(tenant, tenantId, rule.records, material), tenant, tenantId));
      return {stageId, figures, reconciliation: reconcileByJoin(policy, policy.model, policy.approved, tenant, tenantId, material)};
    }
    case 'view-figures': {
      const ruleRecord = policy.rule ? signedRule(policy.rule, tenant, tenantId) : null;
      const figures = policy.views.map((view) => {
        if (policy.rule && view.classId === undefined) throw new Error('The view ' + view.rule.key + ' names no class of the signed rule.');
        if (!policy.rule && view.classId !== undefined) throw new Error('The view ' + view.rule.key + ' names a class but the policy names no signed rule.');
        const records = policy.rule && ruleRecord && view.classId !== undefined
          ? readSignedView({ref: policy.rule, ruleRecord, classId: view.classId, rule: view.rule, tenant, tenantId, material})
          : readRecords(tenant, tenantId, view.rule.records, material);
        const figure = buildFigure(view.rule, records, tenant, tenantId);
        return policy.rule && ruleRecord ? citeRule(figure, policy.rule, ruleRecord.id) : figure;
      });
      return {stageId, figures};
    }
    case 'enrichment-quality': return {...buildEnrichmentQuality(policy, tenant, tenantId, material), stageId};
    case 'enrichment-spend': return {...buildEnrichmentSpend(policy, tenant, tenantId, material), stageId};
    case 'campaign-contribution': return {...buildCampaignContribution(policy, tenant, tenantId, material), stageId};
    // The wave-2 kinds take their population from what an earlier stage carried in.
    case 'cohort-cost':
    case 'recovery-effort':
    case 'allocation-total':
    case 'play-results':
      return measureStageW2({policy, carried: input.carried, stageId, tenant, tenantId, material});
  }
}

// ------------------------------------------------------- wave 2 (W2): the carried measure kinds
//
// Three measure kinds that work on what an earlier stage carried in (ADR 0015), added by batch
// W2 after the wave-1 kinds above. A population source names the carried part and the object it
// works on; each item must cite exactly one record of that object among its receipts, or the
// stage stops with the item and the count. The engine never re-reads from the records a
// population that was carried.

// The carried items' members of a population: the one record of the source's object each item
// cites among its receipts (ADR 0015, "one rule for the records").
export function w2Members(carried: ReadonlyMap<string, CarriedPart> | undefined, source: CarriedPopulation, tenant: TenantSource, tenantId: string, role: string): {item: CarriedItem; record: AnyRecord}[] {
  const part = carried?.get(source.part);
  if (!part) throw new Error('The stage carried no part ' + source.part + ', so the measure has no ' + role + ' to work on.');
  const members: {item: CarriedItem; record: AnyRecord}[] = [];
  for (const item of part.items) {
    const ids = [...new Set(item.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId])))];
    const records = ids.map((id) => recordOfObject(tenant, tenantId, source.object, id)).filter((record): record is TenantRecord => record !== null);
    const one = [...new Map(records.map((record) => [record.id, record])).values()];
    if (one.length !== 1) {
      throw new Error('Carried ' + role + ' ' + item.itemId + ' cites ' + one.length + ' ' + source.object + ' records among its receipts; the measure works on exactly one.');
    }
    members.push({item, record: one[0]! as AnyRecord});
  }
  return members;
}

// A figure over the records a carried part names: one input step per record and a sum (or a
// count) over them, so the figure recomputes from the records the stream shows.
function w2Figure(spec: FigureKey, entries: readonly {record: AnyRecord; amount?: number}[], object: string, field: string, asOf: string): MeasureFigureResult {
  return figureFromRecords({
    key: spec.key, label: spec.label, ...(spec.unit === undefined ? {} : {unit: spec.unit}), asOf,
    records: entries.map((entry) => entry.record), object,
    ...(entries.some((entry) => entry.amount === undefined) ? {} : {amount: field}),
  } as Parameters<typeof figureFromRecords>[0]);
}

// The billed amount a contract states: its credits times the unit cost, one input pair and a
// product, so it recomputes from the contract's own fields.
function w2BilledFigure(spec: FigureKey, record: AnyRecord, creditsField: string, unitCostField: string, asOf: string): MeasureFigureResult {
  const templates: Template[] = [];
  const leaves = new Map<string, number>();
  leaves.set('credits', numericStrict(record[creditsField], spec.label + ' ' + record.id));
  leaves.set('unit', numericStrict(record[unitCostField], spec.label + ' ' + record.id));
  templates.push(
    {stepId: 'credits', label: spec.label + ', credits', op: 'input', inputs: [], receipts: [receiptOf('enrichment-contract', record, creditsField)]},
    {stepId: 'unit', label: spec.label + ', unit cost', op: 'input', inputs: [], receipts: [receiptOf('enrichment-contract', record, unitCostField)]},
    {stepId: 'value', label: spec.label, op: 'product', inputs: ['credits', 'unit'], receipts: []},
  );
  const steps = buildSteps(templates, leaves, 'figure ' + spec.key);
  return {key: spec.key, label: spec.label, ...(spec.unit === undefined ? {} : {unit: spec.unit}), value: steps.at(-1)!.value, asOf, construction: steps};
}

// The person a seat holds, by name: a seat has no name field, so a construction names the person
// it belongs to rather than an opaque id. A seat with no user is a vacant seat, named by its id.
export function seatName(seat: AnyRecord, userField: string, tenant: TenantSource, tenantId: string): string {
  const user = tenant.userById(tenantId, text(seat[userField]));
  return user ? user.name : 'vacant seat ' + text(seat.id);
}

// The name a carried row goes by: the account its record is about, so a finding words the rows by
// the names the operator knows them by rather than by record ids.
function nameOfRow(record: AnyRecord, accountField: string, tenant: TenantSource, tenantId: string): string {
  const account = tenant.accountById(tenantId, text(record[accountField]));
  return account ? account.name : labelOf(record);
}

// The owner of a W2 difference, read like every other one: the record's own owner field, or the
// role whose holder settles it. A difference has one owner: where the records name more than one
// person, the stage stops naming the count rather than keeping the first and dropping the rest.
export function w2Owner(tenant: TenantSource, tenantId: string, records: readonly AnyRecord[], ownerField: string, role: string): {owner: string; receipts: Receipt[]} {
  if (!records.length) throw new Error('The difference names no record to own it.');
  const resolved = records.map((record) => ownerOf(tenant, tenantId, record, ownerField, role));
  const distinct = [...new Set(resolved.map((entry) => entry.owner))];
  if (distinct.length > 1) {
    throw new Error('The difference has ' + distinct.length + ' owners (' + distinct.join('; ') + '); it needs exactly one.');
  }
  return {owner: distinct[0]!, receipts: resolved[0]!.receipts};
}

// E02: the cost of reaching the final eligible population over every enriched row the screen
// settled. The enrichment spent on rows that were not admitted is part of that cost, so both
// carried parts are read and each item's enrichment record is the row it pays for. The provider's
// billed amount is the other side; the credits the contract commits and the cohort never used
// are the difference, built from the contract's own fields.
function buildCohortCost(policy: CohortCostPolicy, carried: ReadonlyMap<string, CarriedPart> | undefined, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureStageResult {
  const asOf = cutDate(tenant, tenantId);
  const enriched = w2Members(carried, policy.enriched, tenant, tenantId, 'enriched row');
  const admitted = w2Members(carried, policy.admitted, tenant, tenantId, 'admitted row');
  const admittedIds = new Set(admitted.map((entry) => entry.record.id));
  for (const entry of admitted) {
    if (!enriched.some((candidate) => candidate.record.id === entry.record.id)) {
      throw new Error('The admitted row ' + entry.item.itemId + ' is not among the enriched rows the stage carried.');
    }
  }
  const cost = (record: AnyRecord): number => numericStrict(record[policy.costField], policy.figures.cohortCost.label + ' ' + record.id);
  const discarded = enriched.filter((entry) => !admittedIds.has(entry.record.id));
  const cohortCost = w2Figure(policy.figures.cohortCost, enriched.map((entry) => ({record: entry.record, amount: cost(entry.record)})), policy.enriched.object, policy.costField, asOf);
  const admittedCost = w2Figure(policy.figures.admittedCost, admitted.map((entry) => ({record: entry.record, amount: cost(entry.record)})), policy.admitted.object, policy.costField, asOf);
  const discardedCost = w2Figure(policy.figures.discardedCost, discarded.map((entry) => ({record: entry.record, amount: cost(entry.record)})), policy.enriched.object, policy.costField, asOf);
  const admittedCount = w2Figure({key: policy.figures.costPerAdmitted.key + '-rows', label: policy.figures.admittedCost.label + ', rows'}, admitted.map((entry) => ({record: entry.record})), policy.admitted.object, policy.costField, asOf);
  const costPerAdmitted = ratioFromFigures({key: policy.figures.costPerAdmitted.key, label: policy.figures.costPerAdmitted.label, ...(policy.figures.costPerAdmitted.unit === undefined ? {} : {unit: policy.figures.costPerAdmitted.unit}), asOf, numerator: cohortCost, denominator: admittedCount});
  const contracts = readRecords(tenant, tenantId, {object: policy.contract.object, asOf: 'tenant', table: policy.contract.table}, material);
  if (contracts.length !== 1) throw new Error('The request names ' + contracts.length + ' ' + policy.contract.object + ' records; the provider\'s bill needs exactly one.');
  const contract = contracts[0]!;
  const billed = w2BilledFigure(policy.figures.billed, contract, policy.contract.committedField, policy.contract.unitCostField, asOf);
  // The difference is the credits the contract commits and the cohort never used: (committed -
  // used) x unit cost, built from the contract's own fields so it recomputes and adds up.
  const leaves = new Map<string, number>();
  const templates: Template[] = [];
  const input = (stepId: string, label: string, field: string): void => {
    leaves.set(stepId, numericStrict(contract[field], label + ' ' + contract.id));
    templates.push({stepId, label, op: 'input', inputs: [], receipts: [receiptOf(policy.contract.object, contract, field)]});
  };
  input('committed', 'Credits the contract commits', policy.contract.committedField);
  input('used', 'Credits the cohort used', policy.contract.usedField);
  input('unit', 'Unit cost', policy.contract.unitCostField);
  templates.push(
    {stepId: 'unused', label: 'Credits committed and never used', op: 'difference', inputs: ['committed', 'used'], receipts: []},
    {stepId: 'value', label: policy.difference.label, op: 'product', inputs: ['unused', 'unit'], receipts: []},
  );
  const steps = buildSteps(templates, leaves, 'difference ' + policy.difference.differenceId);
  const resolved = w2Owner(tenant, tenantId, [contract], policy.contract.owner.field, policy.contract.owner.role);
  const difference: Difference = {
    differenceId: policy.difference.differenceId,
    label: policy.difference.label,
    amount: steps.at(-1)!.value,
    construction: steps,
    kind: policy.difference.kind,
    owner: resolved.owner,
    receipts: [...steps.flatMap((step) => step.receipts), ...resolved.receipts].slice(0, 50),
  };
  if (policy.difference.cause) difference.cause = policy.difference.cause;
  else if (policy.difference.openQuestion) difference.openQuestion = policy.difference.openQuestion;
  else throw new Error('The difference ' + policy.difference.differenceId + ' states no cause and no open question.');
  return {
    stageId: '',
    figures: [cohortCost, admittedCost, discardedCost, admittedCount, costPerAdmitted, billed],
    population: [{role: 'admitted', items: admitted.map((entry) => ({itemId: entry.record.id, label: entry.item.itemId}))}],
    reconciliation: {
      reconciliationId: safeId(billed.key + '-less-' + cohortCost.key),
      label: policy.figures.billed.label + ' less ' + policy.figures.cohortCost.label,
      left: {key: billed.key, value: billed.value},
      right: {key: cohortCost.key, value: cohortCost.value},
      differences: [difference],
    },
  };
}

// E16: the effort and the spend that went into the carried rows, before a replacement list is
// bought. The rows the screen left eligible are not all usable work: a row the records show was
// touched is kept out of it until the channel owner says the account may be contacted again. Both
// figures read the same two sets the population is built from — the untouched rows and every row
// the records show was touched — so no row is "still eligible" spend and touched spend at once.
function buildRecoveryEffort(policy: RecoveryEffortPolicy, carried: ReadonlyMap<string, CarriedPart> | undefined, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureStageResult {
  const asOf = cutDate(tenant, tenantId);
  const eligible = w2Members(carried, policy.usable, tenant, tenantId, 'eligible row');
  const touched = w2Members(carried, policy.touched, tenant, tenantId, 'touched row');
  const members = [...eligible, ...touched];
  const ids = new Set(members.map((entry) => text(entry.record[policy.spend.accountField])));
  const efforts = collection(tenant, tenantId, policy.effort.object).filter((record) => ids.has(text(record[policy.effort.accountField])));
  const runs = collection(tenant, tenantId, policy.spend.object).filter((record) => ids.has(text(record[policy.spend.accountField])));
  const touchedAccount = (record: AnyRecord): boolean => efforts.some((entry) => text(entry[policy.effort.accountField]) === text(record[policy.spend.accountField]));
  const untouched = eligible.filter((entry) => !touchedAccount(entry.record));
  const untouchedIds = new Set(untouched.map((entry) => text(entry.record[policy.spend.accountField])));
  // Every row the records show was touched: the rows s1 held and any row it left eligible whose
  // records show a touch (a touch outside the window the policy names).
  const workedOn = members.filter((entry) => !untouchedIds.has(text(entry.record[policy.spend.accountField])));
  const cost = (record: AnyRecord): number => numericStrict(record[policy.spend.costField], policy.figures.spend.label + ' ' + record.id);
  const effort = w2Figure(policy.figures.effort, efforts.map((record) => ({record})), policy.effort.object, 'id', asOf);
  const spend = w2Figure(policy.figures.spend, runs.map((record) => ({record, amount: cost(record)})), policy.spend.object, policy.spend.costField, asOf);
  const untouchedRuns = runs.filter((record) => untouchedIds.has(text(record[policy.spend.accountField])));
  const spentRuns = runs.filter((record) => !untouchedIds.has(text(record[policy.spend.accountField])));
  const replacements = readRecords(tenant, tenantId, {object: policy.replacement.object, asOf: 'tenant', table: policy.replacement.table}, material);
  if (replacements.length !== 1) throw new Error('The request names ' + replacements.length + ' ' + policy.replacement.object + ' records; what a replacement list costs needs exactly one.');
  const replacementCost = w2BilledFigure(policy.figures.replacementCost, replacements[0]!, policy.replacement.creditsField, policy.replacement.unitCostField, asOf);
  // The spend on every row the records show was touched: one construction over their runs, and
  // the difference the channel owner settles. A difference of 0 is not one: when nothing was
  // touched the two figures agree, so there is no difference to build and no owner to name.
  const differences: Difference[] = [];
  if (spentRuns.length) {
    const leaves = new Map<string, number>();
    const templates: Template[] = spentRuns.map((record) => {
      const stepId = safeId(record.id);
      leaves.set(stepId, cost(record));
      return {stepId, label: labelOf(record), op: 'input' as StepOp, inputs: [] as string[], receipts: [receiptOf(policy.spend.object, record, policy.spend.costField)]};
    });
    templates.push({stepId: 'value', label: policy.difference.label, op: 'sum', inputs: templates.map((template) => template.stepId), receipts: []});
    const steps = buildSteps(templates, leaves, 'difference ' + policy.difference.differenceId);
    const resolved = w2Owner(tenant, tenantId, spentRuns, 'ownerUserId', policy.difference.ownerRole);
    const difference: Difference = {
      differenceId: policy.difference.differenceId,
      label: policy.difference.label,
      amount: spentRuns.reduce((total, record) => total + cost(record), 0),
      construction: steps,
      kind: policy.difference.kind,
      owner: resolved.owner,
      receipts: [...steps.flatMap((step) => step.receipts), ...resolved.receipts].slice(0, 50),
    };
    if (policy.difference.cause) difference.cause = policy.difference.cause;
    else if (policy.difference.openQuestion) difference.openQuestion = policy.difference.openQuestion;
    else throw new Error('The difference ' + policy.difference.differenceId + ' states no cause and no open question.');
    differences.push(difference);
  }
  // The spend on the untouched eligible rows. When every carried row was touched there is no run
  // left to read, and a figure cannot rest on no input: it is then the total less the touched
  // spend, which reads the same two sets and lands on 0 with inputs on both sides.
  const eligibleSpend = untouchedRuns.length
    ? w2Figure(policy.figures.eligibleSpend, untouchedRuns.map((record) => ({record, amount: cost(record)})), policy.spend.object, policy.spend.costField, asOf)
    : differenceOfFigures(policy.figures.eligibleSpend, spend, workedOnFigure(policy, spentRuns, cost, asOf), asOf);
  return {
    stageId: '',
    figures: [effort, spend, eligibleSpend, replacementCost],
    population: [
      {role: 'usable', items: untouched.map((entry) => ({itemId: entry.record.id, label: nameOfRow(entry.record, policy.spend.accountField, tenant, tenantId)}))},
      {role: 'touched', items: workedOn.map((entry) => ({itemId: entry.record.id, label: nameOfRow(entry.record, policy.spend.accountField, tenant, tenantId)}))},
    ],
    reconciliation: {
      reconciliationId: safeId(spend.key + '-less-' + eligibleSpend.key),
      label: policy.figures.spend.label + ' less ' + policy.figures.eligibleSpend.label,
      left: {key: spend.key, value: spend.value},
      right: {key: eligibleSpend.key, value: eligibleSpend.value},
      differences,
    },
  };
}

// The touched rows' spend as its own figure, for the case where the untouched set is empty.
function workedOnFigure(policy: RecoveryEffortPolicy, spentRuns: readonly AnyRecord[], cost: (record: AnyRecord) => number, asOf: string): MeasureFigureResult {
  return w2Figure({key: policy.figures.eligibleSpend.key + '-touched', label: policy.difference.label}, spentRuns.map((record) => ({record, amount: cost(record)})), policy.spend.object, policy.spend.costField, asOf);
}

// One figure less another, as a construction over both: the same two sets, and inputs on both
// sides even where one of them counts nothing.
function differenceOfFigures(spec: FigureKey, left: MeasureFigureResult, right: MeasureFigureResult, asOf: string): MeasureFigureResult {
  const templates: Template[] = [];
  const leaves = new Map<string, number>();
  const rename = (side: string, figure: MeasureFigureResult): string => {
    for (const step of figure.construction) {
      const stepId = side + '-' + step.stepId;
      if (step.op === 'input') leaves.set(stepId, step.value);
      templates.push({...step, stepId, inputs: step.inputs.map((id) => side + '-' + id)});
    }
    return side + '-value';
  };
  const leftValue = rename('l', left);
  const rightValue = rename('r', right);
  templates.push({stepId: 'value', label: spec.label, op: 'difference', inputs: [leftValue, rightValue], receipts: []});
  const steps = buildSteps(templates, leaves, 'figure ' + spec.key);
  return {key: spec.key, label: spec.label, ...(spec.unit === undefined ? {} : {unit: spec.unit}), value: steps.at(-1)!.value, asOf, construction: steps};
}

// N14: the total of the plan's carried steps against the shared staffing pool counted once. The
// total is a sum over the carried steps — never a number the engine adds up and places as an
// input — and the pool is read one seat per person, so a person counted twice is the difference.
function buildAllocationTotal(policy: AllocationTotalPolicy, carried: ReadonlyMap<string, CarriedPart> | undefined, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureStageResult {
  const asOf = cutDate(tenant, tenantId);
  const allocation = w2Members(carried, policy.allocation, tenant, tenantId, 'allocation step');
  const templates: Template[] = [];
  const leaves = new Map<string, number>();
  const parts: string[] = [];
  for (const {item, record} of allocation) {
    const stepId = 'part-' + safeId(item.itemId);
    leaves.set(stepId, numericStrict(item.value, 'the carried step ' + item.itemId));
    templates.push({stepId, label: item.itemId, op: 'input', inputs: [], receipts: [{sourceId: policy.allocation.object, recordId: record.id, field: policy.rule.territoryField}, ...item.receipts].slice(0, 20)});
    parts.push(stepId);
  }
  templates.push({stepId: 'value', label: policy.figures.planTotal.label, op: 'sum', inputs: parts, receipts: []});
  const steps = buildSteps(templates, leaves, 'figure ' + policy.figures.planTotal.key);
  const planTotal: MeasureFigureResult = {key: policy.figures.planTotal.key, label: policy.figures.planTotal.label, ...(policy.figures.planTotal.unit === undefined ? {} : {unit: policy.figures.planTotal.unit}), value: steps.at(-1)!.value, asOf, construction: steps};
  // The pool counted once: one seat per person the coverage rules name.
  const users = [...new Set(allocation.map(({record}) => text(record[policy.rule.userField])))];
  const seats = collection(tenant, tenantId, policy.pool.object);
  const poolSeats: AnyRecord[] = [];
  for (const user of users) {
    const found = seats.filter((seat) => text(seat[policy.pool.userField]) === user);
    if (found.length !== 1) throw new Error('The coverage rules name ' + found.length + ' ' + policy.pool.object + ' records for ' + user + '; the pool needs exactly one.');
    poolSeats.push(found[0]!);
  }
  const poolTotal = w2Figure(policy.figures.poolTotal, poolSeats.map((record) => ({record, amount: numericStrict(record[policy.pool.quotaField], policy.figures.poolTotal.label + ' ' + record.id)})), policy.pool.object, policy.pool.quotaField, asOf);
  // The person the rules assign to more than one territory: their quota counted once more for
  // each extra territory, which is what the plan total holds over the pool.
  const byUser = new Map<string, AnyRecord[]>();
  for (const {record} of allocation) {
    const user = text(record[policy.rule.userField]);
    byUser.set(user, [...(byUser.get(user) ?? []), record]);
  }
  const shared = [...byUser.entries()].filter(([, entries]) => entries.length > 1);
  if (shared.length !== 1) throw new Error('The allocation counts ' + shared.length + ' people in more than one territory; the difference needs exactly one.');
  const [sharedUser, sharedRules] = shared[0]!;
  const sharedSeat = poolSeats.find((seat) => text(seat[policy.pool.userField]) === sharedUser)!;
  const quota = numericStrict(sharedSeat[policy.pool.quotaField], policy.figures.poolTotal.label + ' ' + sharedSeat.id);
  const differenceLeaves = new Map<string, number>();
  // The extra territories come from the carried coverage rules themselves: one input per rule,
  // a count over them, less one. The step cites the rules it is built from, so the number moves
  // when the rules do and not because the engine recounted them.
  const ruleSteps = sharedRules.map((rule) => {
    const stepId = 'rule-' + safeId(text(rule.id));
    differenceLeaves.set(stepId, 1);
    return {
      stepId,
      label: 'Coverage rule: ' + text(rule[policy.rule.territoryField]),
      op: 'input' as StepOp,
      inputs: [] as string[],
      receipts: [{sourceId: policy.allocation.object, recordId: rule.id, field: policy.rule.territoryField}],
    };
  });
  const differenceTemplates: Template[] = [
    {stepId: 'quota', label: seatName(sharedSeat, policy.pool.userField, tenant, tenantId) + ', ' + policy.pool.quotaField, op: 'input', inputs: [], receipts: [{sourceId: policy.pool.object, recordId: sharedSeat.id, field: policy.pool.quotaField}]},
    ...ruleSteps,
    {stepId: 'assigned', label: 'Territories the coverage rules assign the shared rep', op: 'count', inputs: ruleSteps.map((step) => step.stepId), receipts: []},
    {stepId: 'one', label: 'Counted once', op: 'constant', inputs: [], receipts: []},
    {stepId: 'extra', label: 'Territories beyond the first', op: 'difference', inputs: ['assigned', 'one'], receipts: []},
    {stepId: 'value', label: policy.difference.label, op: 'product', inputs: ['quota', 'extra'], receipts: []},
  ];
  differenceLeaves.set('quota', quota);
  differenceLeaves.set('one', 1);
  const differenceSteps = buildSteps(differenceTemplates, differenceLeaves, 'difference ' + policy.difference.differenceId);
  const plans = readRecords(tenant, tenantId, {object: policy.plan.object, asOf: 'tenant', table: policy.plan.table}, material);
  if (plans.length !== 1) throw new Error('The request names ' + plans.length + ' ' + policy.plan.object + ' records; the allocation is reconciled to exactly one.');
  const plan = plans[0]!;
  const resolved = w2Owner(tenant, tenantId, [plan], policy.plan.approverField, policy.plan.role);
  const difference: Difference = {
    differenceId: policy.difference.differenceId,
    label: policy.difference.label,
    amount: differenceSteps.at(-1)!.value,
    construction: differenceSteps,
    kind: policy.difference.kind,
    owner: resolved.owner,
    receipts: [...differenceSteps.flatMap((step) => step.receipts), ...sharedRules.map((rule) => ({sourceId: policy.allocation.object, recordId: rule.id, field: policy.rule.territoryField})), ...resolved.receipts].slice(0, 50),
  };
  if (policy.difference.cause) difference.cause = policy.difference.cause;
  else if (policy.difference.openQuestion) difference.openQuestion = policy.difference.openQuestion;
  else {
    // The cause is worded from the carried rules themselves: the person, the territories their
    // rules cover, and what the plan does with their quota. Nothing here is written before the
    // job runs.
    const name = tenant.userById(tenantId, sharedUser)?.name ?? sharedUser;
    const territories = sharedRules.map((rule) => text(rule[policy.rule.territoryField]));
    difference.cause = name + ' is counted as dedicated capacity in ' + territories.join(' and ')
      + ', and the plan counts their quota in each.';
  }
  return {
    stageId: '',
    figures: [planTotal, poolTotal],
    population: [
      {
        role: 'shared',
        items: [{
          itemId: sharedUser,
          label: (tenant.userById(tenantId, sharedUser)?.name ?? sharedUser) + ' is counted in ' + sharedRules.map((rule) => text(rule[policy.rule.territoryField])).join(' and '),
        }],
      },
    ],
    reconciliation: {
      reconciliationId: safeId(planTotal.key + '-less-' + poolTotal.key),
      label: policy.figures.planTotal.label + ' less ' + policy.figures.poolTotal.label,
      left: {key: planTotal.key, value: planTotal.value},
      right: {key: poolTotal.key, value: poolTotal.value},
      differences: [difference],
    },
  };
}

// The wave-2 measure kinds, appended after the wave-1 ones (ADR 0015).
export function measureStageW2(input: {policy: MeasurePolicy; carried?: ReadonlyMap<string, CarriedPart>; stageId: string; tenant: TenantSource; tenantId: string; material: readonly JobMaterial[]}): MeasureStageResult {
  const {policy, carried, stageId, tenant, tenantId, material} = input;
  switch (policy.kind) {
    case 'cohort-cost': return {...buildCohortCost(policy, carried, tenant, tenantId, material), stageId};
    case 'recovery-effort': return {...buildRecoveryEffort(policy, carried, tenant, tenantId, material), stageId};
    case 'allocation-total': return {...buildAllocationTotal(policy, carried, tenant, tenantId, material), stageId};
    case 'play-results': return {...buildPlayResults(policy, tenant, tenantId, material), stageId};
    default: throw new Error('The measure kind ' + policy.kind + ' is not a wave-2 kind.');
  }
}

// E09: the play's target-fit conversations, the meetings it booked and the ones that were held,
// against the spend behind it. Every record is scoped to the accounts the request's own export
// names, so the play is the one the operator brought. A meeting booked and not held is the
// difference: its amount is the count of those bookings, its owner the rep who booked it.
function buildPlayResults(policy: PlayResultsPolicy, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): MeasureStageResult {
  const asOf = cutDate(tenant, tenantId);
  const accounts = joinByTable(collection(tenant, tenantId, 'account'), policy.accounts, material, 'play account');
  if (!accounts.length) throw new Error('The request names no account the play is about.');
  const ids = new Set(accounts.map((account) => account.id));
  const ofPlay = (object: MeasurePolicy extends never ? never : string, accountField: string): AnyRecord[] =>
    collection(tenant, tenantId, object as RecordRule['object']).filter((record) => ids.has(text(record[accountField])));
  const calls = ofPlay(policy.calls.object, policy.calls.accountField).filter((record) => sameValue(record[policy.calls.typeField], policy.calls.typeValue));
  const bookings = ofPlay(policy.bookings.object, policy.bookings.accountField).filter((record) => sameValue(record[policy.bookings.typeField], policy.bookings.typeValue));
  const held = ofPlay(policy.held.object, policy.held.accountField);
  const runs = ofPlay(policy.spend.object, policy.spend.accountField);
  const conversations = w2Figure(policy.figures.conversations, calls.map((record) => ({record})), policy.calls.object, policy.calls.typeField, asOf);
  const booked = w2Figure(policy.figures.booked, bookings.map((record) => ({record})), policy.bookings.object, policy.bookings.typeField, asOf);
  const heldFigure = w2Figure(policy.figures.held, held.map((record) => ({record})), policy.held.object, 'id', asOf);
  const spend = w2Figure(policy.figures.spend, runs.map((record) => ({record, amount: numericStrict(record[policy.spend.costField], policy.figures.spend.label + ' ' + record.id)})), policy.spend.object, policy.spend.costField, asOf);
  const costPerMeeting = ratioFromFigures({key: policy.figures.costPerMeeting.key, label: policy.figures.costPerMeeting.label, ...(policy.figures.costPerMeeting.unit === undefined ? {} : {unit: policy.figures.costPerMeeting.unit}), asOf, numerator: spend, denominator: heldFigure});
  // The meetings booked and not held: a booking whose account has no recording of a held meeting.
  const unheld = bookings.filter((booking) => !held.some((record) => text(record[policy.held.accountField]) === text(booking[policy.bookings.accountField])));
  const differences: Difference[] = [];
  if (!sameNumber(booked.value, heldFigure.value)) {
    if (!unheld.length) throw new Error('The booked figure exceeds the held one and no booking shows why.');
    const resolved = w2Owner(tenant, tenantId, unheld, policy.bookings.ownerField, policy.difference.ownerRole);
    const leaves = new Map<string, number>();
    const templates: Template[] = unheld.map((record) => {
      const stepId = safeId(record.id);
      leaves.set(stepId, 1);
      return {stepId, label: labelOf(record), op: 'input' as StepOp, inputs: [] as string[], receipts: [receiptOf(policy.bookings.object, record, policy.bookings.typeField)]};
    });
    templates.push({stepId: 'value', label: policy.difference.label, op: 'count', inputs: templates.map((template) => template.stepId), receipts: []});
    const steps = buildSteps(templates, leaves, 'difference ' + policy.difference.differenceId);
    const difference: Difference = {
      differenceId: policy.difference.differenceId,
      label: policy.difference.label,
      amount: steps.at(-1)!.value,
      construction: steps,
      kind: policy.difference.kind,
      owner: resolved.owner,
      receipts: [...steps.flatMap((step) => step.receipts), ...resolved.receipts].slice(0, 50),
    };
    if (policy.difference.cause) difference.cause = policy.difference.cause;
    else if (policy.difference.openQuestion) difference.openQuestion = policy.difference.openQuestion;
    else throw new Error('The difference ' + policy.difference.differenceId + ' states no cause and no open question.');
    differences.push(difference);
  }
  return {
    stageId: '',
    figures: [conversations, booked, heldFigure, spend, costPerMeeting],
    reconciliation: {
      reconciliationId: safeId(booked.key + '-less-' + heldFigure.key),
      label: policy.figures.booked.label + ' less ' + policy.figures.held.label,
      left: {key: booked.key, value: booked.value},
      right: {key: heldFigure.key, value: heldFigure.value},
      differences,
    },
  };
}
