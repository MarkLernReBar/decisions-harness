// The plan engine (ADR 0012). One stage config drives it: it builds one construction for the
// plan, evaluates it for the baseline and the scenario, and the gap at every step. A person
// changes one input and code recalculates both cases from the same construction; no model
// settles a value. Every value a leaf takes is read from the record that holds it, or the stage
// stops rather than defaulting.
import {evaluateConstruction, type StepOp} from '../../src/contracts/construction.ts';
import type {CaseStep, CaseValues, Receipt, Series} from '../../src/contracts/stream.ts';
import type {CarriedPlanInput, CarriedPart, CohortCallPolicy, PlanInput, PlanPolicy, PlanTable, ScopedTestPolicy, SharedCoveragePolicy, TriagePlanPolicy} from '../../src/contracts/stage-config.ts';
import {collection, joinByTable, readRecords, seatName} from './measure.ts';
import type {JobMaterial} from './screen.ts';
import type {TenantSource} from '../tenant/source.ts';

type AnyRecord = {id: string; tenantId: string} & Record<string, unknown>;

const safeId = (value: string): string => value.replace(/[^A-Za-z0-9._:-]/g, '-');
const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

// A strict number read: a missing or non-numeric value stops the plan rather than reading as 0.
function numericStrict(value: unknown, what: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error('The ' + what + ' value ' + JSON.stringify(value) + ' is not a number.');
}

// The place a period label names in the horizon, 1-based. A label that names none stops the
// plan rather than being read as the first period.
function periodIndex(label: string, periods: readonly string[]): number {
  const wanted = label.trim().toLowerCase().slice(0, 3);
  if (!wanted) throw new Error('A blank period label names no place in the plan horizon.');
  const at = periods.findIndex((period) => period.trim().toLowerCase().startsWith(wanted));
  if (at < 0) throw new Error('The month ' + label + ' names no place in the plan horizon.');
  return at + 1;
}

// The full name of each month, with its abbreviation, so "March" and "Mar" both read and
// "market" does not read as March.
const MONTH_WORDS: readonly (readonly [string, string])[] = [
  ['jan', 'january'], ['feb', 'february'], ['mar', 'march'], ['apr', 'april'], ['may', 'may'], ['jun', 'june'],
  ['jul', 'july'], ['aug', 'august'], ['sep', 'september'], ['oct', 'october'], ['nov', 'november'], ['dec', 'december'],
];

// The month a request names, as a place in the horizon, or null. The month token must stand
// alone, so "may" in "maybe" does not read as May, and a malformed date names no month.
export function monthFromRequest(request: string, periods: readonly string[]): number | null {
  const lower = request.toLowerCase();
  let best: {at: number; month: string} | null = null;
  for (const [month, full] of MONTH_WORDS) {
    const fullAt = lower.search(new RegExp('\\b' + full + '\\b'));
    const at = fullAt >= 0 ? fullAt : lower.search(new RegExp('\\b' + month + '\\b'));
    if (at >= 0 && (best === null || at < best.at)) best = {at, month};
  }
  if (best) {
    const period = periods.find((label) => label.trim().toLowerCase().slice(0, 3) === best!.month);
    if (period) return periodIndex(period, periods);
    throw new Error('The request names ' + best.month + ', which is not in the plan horizon ' + periods.join(', ') + '.');
  }
  const iso = /\b(\d{4})-(\d{2})-\d{2}\b/.exec(request);
  if (!iso) return null;
  const month = Number(iso[2]);
  if (month < 1 || month > 12) throw new Error('The request names the month ' + iso[2] + ', which is not a month.');
  return month;
}

type Leaf = {baseline: number; scenario: number};
interface Template {stepId: string; label: string; op: StepOp; inputs: string[]; receipts: Receipt[]}

export interface PlanScenario {
  scenarioId: string;
  label: string;
  baselineLabel: string;
  scenarioLabel: string;
  templates: Template[];
  leaves: Map<string, Leaf>;
  steps: CaseStep[];
  series: Series[];
  changedStepId: string;
}

// Evaluate the construction for both cases from the leaves, and write every step's gap.
export function evaluateCases(templates: readonly Template[], leaves: ReadonlyMap<string, Leaf>): CaseStep[] {
  const leafValue = (caseName: 'baseline' | 'scenario') => (step: Template): number => leaves.get(step.stepId)?.[caseName] ?? NaN;
  const baseline = evaluateConstruction(templates, leafValue('baseline'));
  const scenario = evaluateConstruction(templates, leafValue('scenario'));
  if ('error' in baseline) throw new Error('The plan cannot be computed in the baseline: ' + baseline.error);
  if ('error' in scenario) throw new Error('The plan cannot be computed in the scenario: ' + scenario.error);
  return templates.map((template) => {
    const b = baseline.get(template.stepId)!;
    const s = scenario.get(template.stepId)!;
    return {...template, baseline: b, scenario: s, gap: s - b};
  });
}

export function recalculateCases(templates: readonly Template[], leaves: ReadonlyMap<string, Leaf>): CaseValues[] {
  return evaluateCases(templates, leaves).map(({stepId, baseline, scenario, gap}) => ({stepId, baseline, scenario, gap}));
}

// The curve a lookup reads: the table's stated values (a constant the records do not hold), or
// the one record the table names. The receipt says which record the values came from, so it
// never names a record other than the one read; a stated table cites no record.
interface Ramp {values: number[]; receipt?: Receipt}
function tableValues(table: PlanTable, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): Ramp {
  if (table.values) return {values: [...table.values]};
  if (!table.from) throw new Error('The ' + table.label + ' table names no records and states no values.');
  const records = readRecords(tenant, tenantId, {object: table.from.object, asOf: 'tenant', ...(table.from.table ? {table: table.from.table} : {})}, material);
  if (records.length !== 1) throw new Error('The ' + table.label + ' table reads ' + records.length + ' ' + table.from.object + ' records; it needs exactly one.');
  const record = records[0]!;
  const raw = record[table.from.field];
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('The ' + table.label + ' table holds no curve.');
  return {values: raw.map((value) => numericStrict(value, table.label)), receipt: {sourceId: table.from.object, recordId: record.id, field: table.from.field}};
}

// The curve a seat's own ramp names, or the policy's table when the seat names none.
function seatRamp(seat: AnyRecord, table: PlanTable, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): Ramp {
  const curveId = text(seat.rampCurveId);
  if (!curveId) return tableValues(table, tenant, tenantId, material);
  const curve = tenant.rampCurveById(tenantId, curveId);
  if (!curve) throw new Error('The seat ' + seat.id + ' names the ramp curve ' + curveId + ', which the tenant does not hold.');
  if (!curve.monthly.length) throw new Error('The ramp curve ' + curveId + ' holds no values.');
  return {values: curve.monthly.map((value) => numericStrict(value, 'ramp curve ' + curveId)), receipt: {sourceId: 'ramp-curve', recordId: curve.id, field: 'monthly'}};
}

// The record a plan input reads, found by the rule its policy names. A rule that matches other
// than exactly one record stops the plan rather than taking the first.
function planRecord(input: PlanInput, tenant: TenantSource, tenantId: string, material: readonly JobMaterial[]): AnyRecord {
  if (!input.from) throw new Error('The plan input ' + input.stepId + ' names no record to read.');
  const records = readRecords(tenant, tenantId, {object: input.from.object, asOf: 'tenant', ...(input.from.table ? {table: input.from.table} : {}), ...(input.from.where ? {where: input.from.where} : {})}, material);
  if (records.length !== 1) throw new Error('The ' + input.stepId + ' input reads ' + records.length + ' ' + input.from.object + ' records; it needs exactly one.');
  return records[0]!;
}

function resolveInput(input: PlanInput, caseName: 'baseline' | 'scenario', tenant: TenantSource, tenantId: string, request: string, periods: readonly string[], material: readonly JobMaterial[]): {value: number; receipts: Receipt[]} {
  const source = caseName === 'baseline' ? input.baseline : input.scenario;
  if (source === 'request') {
    const month = monthFromRequest(request, periods);
    if (month === null) throw new Error('The request names no month for the ' + input.stepId + ' input.');
    return {value: month, receipts: [{sourceId: 'request', excerpt: request.slice(0, 200)}]};
  }
  if (source === 'constant') {
    if (input.value === undefined) throw new Error('The constant ' + input.stepId + ' states no value.');
    return {value: input.value, receipts: []};
  }
  const record = planRecord(input, tenant, tenantId, material);
  const raw = record[input.from!.field];
  // A date field names a place in the horizon: its calendar month. An invalid date has none.
  if (/at$/i.test(input.from!.field)) {
    const date = new Date(text(raw));
    if (Number.isNaN(date.getTime())) throw new Error('The ' + input.stepId + ' input reads ' + JSON.stringify(raw) + ', which is not a date.');
    const month = MONTHS[date.getUTCMonth()]!;
    return {value: periodIndex(month, periods), receipts: [{sourceId: input.from!.object, recordId: record.id, field: input.from!.field}]};
  }
  return {value: numericStrict(raw, input.stepId), receipts: [{sourceId: input.from!.object, recordId: record.id, field: input.from!.field}]};
}

// The absolute month a period label names: the next occurrence at or after the tenant's own
// clock. Two months' difference is a seat's months of tenure at that period.
function absoluteMonth(period: string, asOf: string): number {
  const wanted = period.trim().toLowerCase().slice(0, 3);
  const month = MONTHS.indexOf(wanted as (typeof MONTHS)[number]);
  if (month < 0) throw new Error('The period ' + period + ' is not a month.');
  const clock = new Date(asOf);
  if (Number.isNaN(clock.getTime())) throw new Error('The tenant holds no valid clock to place ' + period + '.');
  const year = clock.getUTCFullYear() + (month + 1 < clock.getUTCMonth() + 1 ? 1 : 0);
  return year * 12 + month;
}

function absoluteMonthOfDate(value: string, what: string): number {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('The ' + what + ' date ' + JSON.stringify(value) + ' is not a valid date.');
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

// N04: the submitted plan fixed, the start moved in the scenario, and the named ramp applied.
function buildDelayedHire(policy: Extract<PlanPolicy, {kind: 'delayed-hire'}>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const periods = policy.periods;
  const quota = resolveInput(policy.quota, 'baseline', tenant, tenantId, request, periods, material);
  const startBaseline = resolveInput(policy.start, 'baseline', tenant, tenantId, request, periods, material);
  const startScenario = resolveInput(policy.start, 'scenario', tenant, tenantId, request, periods, material);
  // The seat's own curve, not the tenant's first: N04's "apply the named ramp curve".
  const seat = planRecord(policy.quota, tenant, tenantId, material);
  const ramp = seatRamp(seat, policy.ramp, tenant, tenantId, material);
  const templates: Template[] = [];
  const leaves = new Map<string, Leaf>();
  const leaf = (stepId: string, label: string, value: number, receipts: Receipt[]): void => {
    templates.push({stepId, label, op: 'input', inputs: [], receipts});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  // A stated number the records do not hold: each month's place in the horizon.
  const constant = (stepId: string, label: string, value: number): void => {
    templates.push({stepId, label, op: 'constant', inputs: [], receipts: []});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  leaf(policy.quota.stepId, policy.quota.label, quota.value, quota.receipts);
  // The start takes the submitted plan in the baseline and the request's month in the scenario.
  templates.push({stepId: policy.start.stepId, label: policy.start.label, op: 'input', inputs: [], receipts: startBaseline.receipts.length ? startBaseline.receipts : startScenario.receipts});
  leaves.set(policy.start.stepId, {baseline: startBaseline.value, scenario: startScenario.value});
  // The table the lookup reads has a head of 0 labelled "Not started", so a month before the
  // start contributes nothing whatever the curve's first value; month one reads the curve's
  // first value through `since + 1`.
  const one = resolveInput(policy.one, 'baseline', tenant, tenantId, request, periods, material);
  constant(policy.one.stepId, policy.one.label, one.value);
  const rampSteps: string[] = ['ramp-not-started'];
  constant('ramp-not-started', 'Not started', 0);
  ramp.values.forEach((value, at) => {
    const stepId = 'ramp' + at;
    if (ramp.receipt) leaf(stepId, 'Ramp, month ' + (at + 1), value, [ramp.receipt]);
    else constant(stepId, 'Ramp, month ' + (at + 1), value);
    rampSteps.push(stepId);
  });
  const m = (at: number): string => 'm' + (at + 1);
  periods.forEach((period, at) => {
    constant(m(at), period, at + 1);
    // The place is months since the start, plus one for the not-started head, held to the
    // table's ends by the lookup.
    templates.push(
      {stepId: 'since' + (at + 1), label: period + ', months since the start', op: 'difference', inputs: [m(at), policy.start.stepId], receipts: []},
      {stepId: 'index' + (at + 1), label: period + ', ramp place', op: 'sum', inputs: ['since' + (at + 1), policy.one.stepId], receipts: []},
      {stepId: 'rampAt' + (at + 1), label: period + ', ramp', op: 'lookup', inputs: ['index' + (at + 1), ...rampSteps], receipts: []},
      {stepId: 'cap' + (at + 1), label: period + ' capacity', op: 'product', inputs: [policy.quota.stepId, 'rampAt' + (at + 1)], receipts: []},
    );
  });
  for (let quarter = 1; quarter * 3 <= periods.length; quarter += 1) {
    const months = [0, 1, 2].map((offset) => 'cap' + (quarter * 3 - 2 + offset));
    templates.push({stepId: 'q' + quarter, label: 'Q' + quarter + ' capacity', op: 'sum', inputs: months, receipts: []});
  }
  return {
    scenarioId: jobId + '-scenario', label: 'The submitted plan and the moved start',
    baselineLabel: 'Submitted plan', scenarioLabel: 'Start moved',
    templates, leaves, steps: evaluateCases(templates, leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// N10: each month's rebuilt capacity, built from the seats in one construction, against the
// approved plan's lines. An occupied seat counts quota times its own ramp, by months since its
// own start; a seat assigned but not occupied counts from no month; a vacancy counts from its
// requisition's expected start, the month a person changes.
function buildCapacityGap(policy: Extract<PlanPolicy, {kind: 'capacity-gap'}>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const periods = policy.periods;
  const asOf = tenant.asOf(tenantId);
  if (!asOf) throw new Error('The tenant holds no clock to place the plan horizon.');
  if (!policy.model.from) throw new Error('The rebuilt-capacity input names no record to read.');
  const seats = readRecords(tenant, tenantId, {object: policy.model.from.object, asOf: 'tenant', ...(policy.model.from.table ? {table: policy.model.from.table} : {}), ...(policy.model.from.where ? {where: policy.model.from.where} : {})}, material);
  if (!seats.length) throw new Error('No seat matches the request\'s seat ledger.');
  if (!policy.approved.from) throw new Error('The approved-plan input names no record to read.');
  const approvedFrom = policy.approved.from;
  const approvedLines = readRecords(tenant, tenantId, {object: approvedFrom.object, asOf: 'tenant', ...(approvedFrom.table ? {table: approvedFrom.table} : {}), ...(approvedFrom.where ? {where: approvedFrom.where} : {})}, material);

  const templates: Template[] = [];
  const leaves = new Map<string, Leaf>();
  const leaf = (stepId: string, label: string, value: number, receipts: Receipt[]): void => {
    templates.push({stepId, label, op: 'input', inputs: [], receipts});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  const constant = (stepId: string, label: string, value: number): void => {
    templates.push({stepId, label, op: 'constant', inputs: [], receipts: []});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  periods.forEach((period, at) => {
    constant('m' + (at + 1), period, at + 1);
    constant('abs' + (at + 1), period + ' of the year', absoluteMonth(period, asOf));
  });
  constant('one', 'One month', 1);
  // The assumption a person changes: the month the vacancy's requisition fills.
  if (!policy.fill.from) throw new Error('The fill input names no record to read.');
  const fillBaseline = resolveInput(policy.fill, 'baseline', tenant, tenantId, request, periods, material);
  const fillScenario = resolveInput(policy.fill, 'scenario', tenant, tenantId, request, periods, material);
  templates.push({stepId: policy.fill.stepId, label: policy.fill.label, op: 'input', inputs: [], receipts: fillBaseline.receipts});
  leaves.set(policy.fill.stepId, {baseline: fillBaseline.value, scenario: fillScenario.value});

  const counted: string[] = [];
  for (const seat of seats) {
    const occupied = seat[policy.seats.occupied] === true;
    const requisition = text(seat[policy.seats.requisition]);
    if (!occupied && !requisition) continue;
    const quotaStep = 'quota-' + safeId(seat.id);
    leaf(quotaStep, labelOf(seat), numericStrict(seat[policy.model.from.field], policy.model.label + ' ' + seat.id), [{sourceId: policy.model.from.object, recordId: seat.id, field: policy.model.from.field}]);
    const ramp = seatRamp(seat, policy.ramp, tenant, tenantId, material);
    // The head of 0 makes a month before the seat counts read nothing, whatever the curve.
    const rampSteps: string[] = ['ramp-' + safeId(seat.id) + '-not-started'];
    constant('ramp-' + safeId(seat.id) + '-not-started', 'Not started', 0);
    ramp.values.forEach((value, at) => {
      const stepId = 'ramp-' + safeId(seat.id) + '-' + at;
      if (ramp.receipt) leaf(stepId, 'Ramp, month ' + (at + 1), value, [ramp.receipt]);
      else constant(stepId, 'Ramp, month ' + (at + 1), value);
      rampSteps.push(stepId);
    });
    // A vacancy counts from the month the requisition fills (a place in the horizon); a seat
    // already occupied counts by the months since its own start.
    let startStep = policy.fill.stepId;
    if (!requisition) {
      startStep = 'start-' + safeId(seat.id);
      leaf(startStep, 'Months since the start, ' + labelOf(seat), absoluteMonthOfDate(text(seat.startsAt), policy.model.label + ' ' + seat.id), [{sourceId: 'seat', recordId: seat.id, field: 'startsAt'}]);
    }
    periods.forEach((_period, at) => {
      const since = 'since-' + safeId(seat.id) + '-' + (at + 1);
      templates.push({stepId: since, label: periods[at] + ', months since the start', op: 'difference', inputs: [requisition ? 'm' + (at + 1) : 'abs' + (at + 1), startStep], receipts: []});
      const index = 'index-' + safeId(seat.id) + '-' + (at + 1);
      templates.push({stepId: index, label: periods[at] + ', ramp place', op: 'sum', inputs: [since, 'one'], receipts: []});
      const rampAt = 'rampAt-' + safeId(seat.id) + '-' + (at + 1);
      templates.push({stepId: rampAt, label: periods[at] + ', ramp', op: 'lookup', inputs: [index, ...rampSteps], receipts: []});
      const capacity = 'cap-' + safeId(seat.id) + '-' + (at + 1);
      templates.push({stepId: capacity, label: labelOf(seat) + ', ' + periods[at] + ' capacity', op: 'product', inputs: [quotaStep, rampAt], receipts: []});
    });
    counted.push(safeId(seat.id));
  }
  if (!counted.length) throw new Error('No seat the plan can count: every seat is assigned but not occupied.');
  // The rebuilt capacity per month, and the approved plan's line for the same month.
  periods.forEach((period, at) => {
    templates.push({stepId: 'model-' + safeId(period).toLowerCase(), label: 'Rebuilt capacity, ' + period, op: 'sum', inputs: counted.map((id) => 'cap-' + id + '-' + (at + 1)), receipts: []});
    const matches = approvedLines.filter((line) => text(line.period).toLowerCase() === period.toLowerCase());
    if (matches.length !== 1) throw new Error('The approved plan holds ' + matches.length + ' ' + period + ' line(s); it needs exactly one.');
    const line = matches[0]!;
    leaf('approved-' + safeId(period).toLowerCase(), policy.approved.label + ', ' + period, numericStrict(line[approvedFrom.field], policy.approved.label + ' ' + line.id), [{sourceId: approvedFrom.object, recordId: line.id, field: approvedFrom.field}]);
  });
  periods.forEach((period) => {
    const key = safeId(period).toLowerCase();
    templates.push({stepId: 'gap-' + key, label: period + ' gap', op: 'difference', inputs: ['model-' + key, 'approved-' + key], receipts: []});
  });
  return {
    scenarioId: jobId + '-scenario', label: 'Rebuilt capacity against the approved plan',
    baselineLabel: 'Rebuilt model', scenarioLabel: 'Approved plan',
    templates, leaves, steps: evaluateCases(templates, leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// M14: each region's capacity, demand and gap, and the total, so what each region can absorb is
// visible region by region rather than as one summed number.
function buildCoverage(policy: Extract<PlanPolicy, {kind: 'coverage-plan'}>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const periods = policy.periods;
  if (!policy.capacity.from || !policy.demand.from) throw new Error('The coverage plan names no records to read.');
  const {object, field: capacityField} = {object: policy.capacity.from.object, field: policy.capacity.from.field};
  const records = readRecords(tenant, tenantId, {object, asOf: 'tenant', ...(policy.capacity.from.table ? {table: policy.capacity.from.table} : {}), ...(policy.capacity.from.where ? {where: policy.capacity.from.where} : {})}, material);
  if (!records.length) throw new Error('No ' + object + ' record matches the request\'s coverage export.');
  const templates: Template[] = [];
  const leaves = new Map<string, Leaf>();
  const leaf = (stepId: string, label: string, value: number, receipts: Receipt[]): void => {
    templates.push({stepId, label, op: 'input', inputs: [], receipts});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  const regions = new Map<string, AnyRecord[]>();
  for (const record of records) {
    const region = text(record[policy.region]);
    if (!region) throw new Error('A ' + object + ' record names no ' + policy.region + '.');
    regions.set(region, [...(regions.get(region) ?? []), record]);
  }
  const regionIds: string[] = [];
  for (const [region, rows] of regions) {
    const id = safeId(region);
    regionIds.push(id);
    if (rows.length !== 1) throw new Error('The coverage export names ' + rows.length + ' records for ' + region + '; it needs exactly one per region.');
    const record = rows[0]!;
    const period = text(record.period);
    const key = id + '-' + safeId(period).toLowerCase();
    leaf('capacity-' + key, policy.capacity.label + ', ' + region, numericStrict(record[capacityField], policy.capacity.label + ' ' + region), [{sourceId: object, recordId: record.id, field: capacityField}]);
    leaf('demand-' + key, policy.demand.label + ', ' + region, numericStrict(record[policy.demand.from.field], policy.demand.label + ' ' + region), [{sourceId: object, recordId: record.id, field: policy.demand.from.field}]);
    templates.push({stepId: 'gap-' + key, label: region + ' gap', op: 'difference', inputs: ['capacity-' + key, 'demand-' + key], receipts: []});
  }
  // The total the plan is signed at: a sum step over the region leaves, so the construction
  // shows where it comes from and a change to any region reaches it (review Low note). The
  // totals take the step ids the policy names.
  for (const period of periods) {
    const key = safeId(period).toLowerCase();
    const capacitySteps = regionIds.map((id) => 'capacity-' + id + '-' + key).filter((stepId) => templates.some((template) => template.stepId === stepId));
    const demandSteps = regionIds.map((id) => 'demand-' + id + '-' + key).filter((stepId) => templates.some((template) => template.stepId === stepId));
    const capacityTotal = safeId(policy.capacity.stepId) + '-' + key;
    const demandTotal = safeId(policy.demand.stepId) + '-' + key;
    templates.push({stepId: capacityTotal, label: policy.capacity.label + ', ' + period, op: 'sum', inputs: capacitySteps, receipts: capacitySteps.flatMap((stepId) => templates.find((template) => template.stepId === stepId)!.receipts)});
    templates.push({stepId: demandTotal, label: policy.demand.label + ', ' + period, op: 'sum', inputs: demandSteps, receipts: demandSteps.flatMap((stepId) => templates.find((template) => template.stepId === stepId)!.receipts)});
    templates.push({stepId: 'gap-total-' + key, label: period + ' total gap', op: 'difference', inputs: [capacityTotal, demandTotal], receipts: []});
  }
  return {
    scenarioId: jobId + '-scenario', label: 'Capacity against demand by region',
    baselineLabel: 'Capacity', scenarioLabel: 'Demand asked of the region',
    templates, leaves, steps: evaluateCases(templates, leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// N11: each period's assumed production, built from the standing quota and the prior cohort's
// observed attainment curve. The quota is the one input a person changes, and both cases and the
// gap recalculate from the same construction. No number is placed: every leaf comes from the
// record that holds it, or is a stated constant the records do not carry.
function buildRampAssumption(policy: Extract<PlanPolicy, {kind: 'ramp-assumption'}>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const periods = policy.periods;
  const templates: Template[] = [];
  const leaves = new Map<string, Leaf>();
  const leaf = (stepId: string, label: string, value: number, receipts: Receipt[]): void => {
    templates.push({stepId, label, op: 'input', inputs: [], receipts});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  const constant = (stepId: string, label: string, value: number): void => {
    templates.push({stepId, label, op: 'constant', inputs: [], receipts: []});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  const quota = resolveInput(policy.quota, 'baseline', tenant, tenantId, request, periods, material);
  leaf(policy.quota.stepId, policy.quota.label, quota.value, quota.receipts);
  // The curve the assumption is tested against, read from the prior cohort's own record.
  const ramp = tableValues(policy.ramp, tenant, tenantId, material);
  const rampSteps: string[] = ['ramp-not-started'];
  constant('ramp-not-started', 'Not started', 0);
  ramp.values.forEach((value, at) => {
    const stepId = 'ramp' + at;
    if (ramp.receipt) leaf(stepId, 'Ramp, month ' + (at + 1), value, [ramp.receipt]);
    else constant(stepId, 'Ramp, month ' + (at + 1), value);
    rampSteps.push(stepId);
  });
  periods.forEach((period, at) => {
    constant('m' + (at + 1), period, at + 1);
    // The place on the curve is the period's own month, and the table's first entry is the
    // not-started head, so month one reads the curve's first value.
    templates.push({stepId: 'index' + (at + 1), label: period + ', ramp place', op: 'sum', inputs: ['m' + (at + 1)], receipts: []});
    templates.push({stepId: 'rampAt' + (at + 1), label: period + ', ramp', op: 'lookup', inputs: ['index' + (at + 1), ...rampSteps], receipts: []});
    templates.push({stepId: 'prod' + (at + 1), label: period + ' assumed production', op: 'product', inputs: [policy.quota.stepId, 'rampAt' + (at + 1)], receipts: []});
  });
  for (let quarter = 1; quarter * 3 <= periods.length; quarter += 1) {
    const months = [0, 1, 2].map((offset) => 'prod' + (quarter * 3 - 2 + offset));
    templates.push({stepId: 'q' + quarter, label: 'Q' + quarter + ' assumed production', op: 'sum', inputs: months, receipts: []});
  }
  return {
    scenarioId: jobId + '-scenario', label: 'The assumed ramp against the prior cohort',
    baselineLabel: 'Assumed production', scenarioLabel: 'Challenged assumption',
    templates, leaves, steps: evaluateCases(templates, leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// T12: each option's absorbable pipeline, built from its own pipeline and win rate, against the
// demand it is asked to cover, option by option. Cycle time, coverage and usage are read into the
// construction as inputs, so a reader sees the whole comparison the job's words name while the win
// rate decides the gap. No number is placed: every leaf comes from the option's own record.
function buildOptionSizing(policy: Extract<PlanPolicy, {kind: 'option-sizing'}>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const periods = policy.periods;
  const fields = policy.options.fields;
  const records = readRecords(tenant, tenantId, {object: policy.options.object, asOf: 'tenant', table: policy.options.table}, material);
  if (!records.length) throw new Error('No decision-option record matches the request\'s option export.');
  const templates: Template[] = [];
  const leaves = new Map<string, Leaf>();
  const leaf = (stepId: string, label: string, value: number, receipts: Receipt[]): void => {
    templates.push({stepId, label, op: 'input', inputs: [], receipts});
    leaves.set(stepId, {baseline: value, scenario: value});
  };
  const optionIds: string[] = [];
  const grouped = new Map<string, AnyRecord[]>();
  for (const record of records) {
    const option = text(record[policy.options.optionField]);
    if (!option) throw new Error('A decision-option record names no ' + policy.options.optionField + '.');
    grouped.set(option, [...(grouped.get(option) ?? []), record]);
  }
  for (const [option, rows] of grouped) {
    const id = safeId(option);
    optionIds.push(id);
    if (rows.length !== 1) throw new Error('The option export names ' + rows.length + ' records for ' + option + '; it needs exactly one.');
    const record = rows[0]!;
    const period = text(record[policy.options.periodField]);
    if (!periods.some((label) => label.toLowerCase() === period.toLowerCase())) throw new Error('The option ' + option + ' is sized for ' + period + ', which is not in the plan horizon ' + periods.join(', ') + '.');
    const key = id + '-' + safeId(period).toLowerCase();
    const read = (field: string, id: string, label: string): void => leaf(id + '-' + key, label + ', ' + option, numericStrict(record[field], label + ' ' + option), [{sourceId: policy.options.object, recordId: record.id, field}]);
    read(fields.pipeline, 'pipeline', 'Pipeline');
    read(fields.winRate, 'winrate', 'Win rate');
    read(fields.cycleDays, 'cycletime', 'Cycle time');
    read(fields.coverage, 'coverage', 'Coverage');
    read(fields.usage, 'usage', 'Usage');
    read(fields.demand, 'demand', 'Demand');
    // The absorbable pipeline is the option's pipeline times its win rate, so the win rate decides
    // the gap; the demand is what the option is asked to cover.
    templates.push({stepId: 'capacity-' + key, label: option + ' absorbable pipeline', op: 'product', inputs: ['pipeline-' + key, 'winrate-' + key], receipts: []});
    templates.push({stepId: 'gap-' + key, label: option + ' gap', op: 'difference', inputs: ['capacity-' + key, 'demand-' + key], receipts: []});
  }
  for (const period of periods) {
    const key = safeId(period).toLowerCase();
    const capacitySteps = optionIds.map((id) => 'capacity-' + id + '-' + key).filter((stepId) => templates.some((template) => template.stepId === stepId));
    const demandSteps = optionIds.map((id) => 'demand-' + id + '-' + key).filter((stepId) => templates.some((template) => template.stepId === stepId));
    const capacityTotal = 'capacity-total-' + key;
    const demandTotal = 'demand-total-' + key;
    templates.push({stepId: capacityTotal, label: 'Absorbable pipeline, ' + period, op: 'sum', inputs: capacitySteps, receipts: capacitySteps.flatMap((stepId) => templates.find((template) => template.stepId === stepId)!.receipts)});
    templates.push({stepId: demandTotal, label: 'Demand asked, ' + period, op: 'sum', inputs: demandSteps, receipts: demandSteps.flatMap((stepId) => templates.find((template) => template.stepId === stepId)!.receipts)});
    templates.push({stepId: 'gap-total-' + key, label: period + ' total gap', op: 'difference', inputs: [capacityTotal, demandTotal], receipts: []});
  }
  return {
    scenarioId: jobId + '-scenario', label: 'Each option sized against the demand it is asked to cover',
    baselineLabel: 'Absorbable pipeline', scenarioLabel: 'Demand changed',
    templates, leaves, steps: evaluateCases(templates, leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

export function planStage(input: {policy: PlanPolicy; carried?: ReadonlyMap<string, CarriedPart>; tenant: TenantSource; tenantId: string; request: string; jobId: string; material: readonly JobMaterial[]}): PlanScenario {
  const {policy, tenant, tenantId, request, jobId, material} = input;
  switch (policy.kind) {
    case 'delayed-hire': return buildDelayedHire(policy, tenant, tenantId, request, jobId, material);
    case 'capacity-gap': return buildCapacityGap(policy, tenant, tenantId, request, jobId, material);
    case 'coverage-plan': return buildCoverage(policy, tenant, tenantId, request, jobId, material);
    case 'ramp-assumption': return buildRampAssumption(policy, tenant, tenantId, request, jobId, material);
    case 'option-sizing': return buildOptionSizing(policy, tenant, tenantId, request, jobId, material);
    // The wave-2 kinds take their population from what an earlier stage carried in.
    case 'scoped-test':
    case 'triage-plan':
    case 'cohort-call':
    case 'shared-coverage':
      return planStageW2({policy, carried: input.carried ?? new Map(), tenant, tenantId, request, jobId, material});
  }
}

// The label a record's construction step carries, as the measure engine names it.
function labelOf(record: AnyRecord): string {
  for (const field of ['name', 'title', 'label', 'period']) {
    const value = text(record[field]);
    if (value) return value;
  }
  return record.id;
}

// ------------------------------------------------------- wave 2 (W2): the carried plan kinds
//
// Four plan kinds that work on what an earlier stage carried in (ADR 0015), added by batch W2
// after the wave-1 kinds above. A carried input becomes a step of the construction and cites the
// carried items' own receipts, so the number recomputes from the records the stream shows.

// A carried input's value and its receipts: the part's count, the sum of its values, or one
// carried figure by its key. An empty part, a figure the part does not hold or a value that is
// not a number stops the plan rather than reading as 0.
function carriedInput(input: CarriedPlanInput, carried: ReadonlyMap<string, CarriedPart>): {value: number; receipts: Receipt[]} {
  const part = carried.get(input.part);
  if (!part) throw new Error('The stage carried no part ' + input.part + ', so the ' + input.stepId + ' input has nothing to read.');
  if (input.take === 'figure') {
    const item = part.items.find((entry) => entry.itemId === input.key);
    if (!item) throw new Error('The carried part ' + input.part + ' holds no figure ' + String(input.key) + '.');
    return {value: numericStrict(item.value, input.label), receipts: item.receipts.slice(0, 20)};
  }
  const receipts = part.items.flatMap((item) => item.receipts).slice(0, 20);
  if (input.take === 'count') return {value: part.items.length, receipts};
  return {value: part.items.reduce((total, item) => total + numericStrict(item.value, input.label + ' ' + item.itemId), 0), receipts};
}

// The construction every W2 plan kind is built with: leaves for the inputs, and the steps that
// read them. Each leaf is one input step, so a person's change moves a leaf and code recalculates.
function w2Scaffold(): {
  templates: Template[];
  leaves: Map<string, Leaf>;
  leaf(stepId: string, label: string, value: number, receipts: Receipt[]): void;
  both(stepId: string, label: string, baseline: number, scenario: number, receipts: Receipt[]): void;
  constant(stepId: string, label: string, value: number): void;
  step(stepId: string, label: string, op: StepOp, inputs: string[], receipts?: Receipt[]): void;
} {
  const templates: Template[] = [];
  const leaves = new Map<string, Leaf>();
  return {
    templates,
    leaves,
    leaf: (stepId, label, value, receipts) => {
      templates.push({stepId, label, op: 'input', inputs: [], receipts});
      leaves.set(stepId, {baseline: value, scenario: value});
    },
    both: (stepId, label, baseline, scenario, receipts) => {
      templates.push({stepId, label, op: 'input', inputs: [], receipts});
      leaves.set(stepId, {baseline, scenario});
    },
    constant: (stepId, label, value) => {
      templates.push({stepId, label, op: 'constant', inputs: [], receipts: []});
      leaves.set(stepId, {baseline: value, scenario: value});
    },
    step: (stepId, label, op, inputs, receipts = []) => {
      templates.push({stepId, label, op, inputs, receipts});
    },
  };
}

// E01: the scoped test over the audience the screen admitted. The falsifier is the gap between
// the two cases — the meetings the test is planned on and the meetings at the bar that would
// disprove the idea — built as a step of the same construction.
function buildScopedTest(policy: ScopedTestPolicy, carried: ReadonlyMap<string, CarriedPart>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const build = w2Scaffold();
  const audience = carriedInput(policy.audience, carried);
  build.leaf(policy.audience.stepId, policy.audience.label, audience.value, audience.receipts);
  const rate = resolveInput(policy.rate, 'baseline', tenant, tenantId, request, [], material);
  const rateScenario = resolveInput(policy.rate, 'scenario', tenant, tenantId, request, [], material);
  build.both(policy.rate.stepId, policy.rate.label, rate.value, rateScenario.value, rate.receipts.length ? rate.receipts : rateScenario.receipts);
  const bar = resolveInput(policy.bar, 'baseline', tenant, tenantId, request, [], material);
  build.leaf(policy.bar.stepId, policy.bar.label, bar.value, bar.receipts);
  build.step('expected', 'Meetings the scoped test is planned on', 'product', [policy.audience.stepId, policy.rate.stepId]);
  build.step('at-bar', 'Meetings at the bar that would disprove the idea', 'product', [policy.audience.stepId, policy.bar.stepId]);
  build.step('falsifier', 'The gap between the two cases: the result that would make the test fail', 'difference', ['expected', 'at-bar']);
  return {
    scenarioId: jobId + '-scenario', label: 'The scoped test and its falsifier',
    baselineLabel: 'Planned on the prior cohort rate', scenarioLabel: 'Rate the team challenges it with',
    templates: build.templates, leaves: build.leaves, steps: evaluateCases(build.templates, build.leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// E14: what runs and what waits, counted from the carried asks, against the capacity and the
// allowance the records hold. The allowance's own record names who authorizes an override, so
// the input's label names them from it.
function buildTriagePlan(policy: TriagePlanPolicy, carried: ReadonlyMap<string, CarriedPart>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const build = w2Scaffold();
  for (const input of [policy.runs, policy.waits]) {
    const value = carriedInput(input, carried);
    build.leaf(input.stepId, input.label, value.value, value.receipts);
  }
  const capacity = resolveInput(policy.capacity, 'baseline', tenant, tenantId, request, [], material);
  const capacityScenario = resolveInput(policy.capacity, 'scenario', tenant, tenantId, request, [], material);
  build.both(policy.capacity.stepId, policy.capacity.label, capacity.value, capacityScenario.value, capacity.receipts.length ? capacity.receipts : capacityScenario.receipts);
  // The allowance is what the contract has left: the credits it commits less the credits the
  // cohort already used. Each input cites the contract field it reads.
  for (const input of [policy.committed, policy.used]) {
    const value = resolveInput(input, 'baseline', tenant, tenantId, request, [], material);
    build.leaf(input.stepId, input.label, value.value, value.receipts);
  }
  // Who authorizes an override comes from the allowance's own record, so the plan names them
  // from it and the requester reads it off the inputs region.
  const overrides = readRecords(tenant, tenantId, {object: policy.override.object, asOf: 'tenant', table: policy.override.table}, material);
  if (overrides.length !== 1) throw new Error('The request names ' + overrides.length + ' ' + policy.override.object + ' records; the override authority needs exactly one.');
  const approver = tenant.userById(tenantId, text(overrides[0]![policy.override.approverField]));
  if (!approver) throw new Error('The ' + policy.override.object + ' record ' + overrides[0]!.id + ' names no user as its ' + policy.override.approverField + '.');
  build.step(
    policy.allowance.stepId,
    policy.allowance.label + ' — an override is authorized by ' + approver.name + ', ' + policy.override.role,
    'difference',
    [policy.committed.stepId, policy.used.stepId],
    [
      {sourceId: policy.override.object, recordId: overrides[0]!.id, field: policy.override.approverField},
      ...[policy.committed, policy.used].flatMap((input) => resolveInput(input, 'baseline', tenant, tenantId, request, [], material).receipts),
    ],
  );
  // What runs is the smallest of the carried runs, the capacity and the allowance: a held ask
  // waits whatever the capacity says. What waits is the rest of the runs plus the asks s1 held.
  build.step('start-now', 'Asks that start now', 'min', [policy.runs.stepId, policy.capacity.stepId, policy.allowance.stepId]);
  build.step('deferred', 'Asks that wait for capacity or allowance', 'difference', [policy.runs.stepId, 'start-now']);
  build.step('waits-total', 'Asks that wait', 'sum', ['deferred', policy.waits.stepId]);
  build.step('allowance-left', 'Allowance left after what starts', 'difference', [policy.allowance.stepId, 'start-now']);
  return {
    scenarioId: jobId + '-scenario', label: 'What runs and what waits',
    baselineLabel: 'Capacity as it stands', scenarioLabel: 'Capacity the operator moves it to',
    templates: build.templates, leaves: build.leaves, steps: evaluateCases(build.templates, build.leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// E09: the play's cost per meeting and held meetings, carried from the measure, against the two
// bars the records state. The call follows from where the cost per meeting lands against them.
function buildCohortCall(policy: CohortCallPolicy, carried: ReadonlyMap<string, CarriedPart>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const build = w2Scaffold();
  for (const input of [policy.costPerMeeting, policy.held]) {
    const value = carriedInput(input, carried);
    build.leaf(input.stepId, input.label, value.value, value.receipts);
  }
  for (const input of [policy.target, policy.stop]) {
    const value = resolveInput(input, 'baseline', tenant, tenantId, request, [], material);
    const scenario = resolveInput(input, 'scenario', tenant, tenantId, request, [], material);
    build.both(input.stepId, input.label, value.value, scenario.value, value.receipts.length ? value.receipts : scenario.receipts);
  }
  build.step('spend', 'What the held meetings cost', 'product', [policy.held.stepId, policy.costPerMeeting.stepId]);
  build.step('at-target', 'What the held meetings should cost at the target', 'product', [policy.held.stepId, policy.target.stepId]);
  build.step('overspend', 'What the play spent over its target', 'difference', ['spend', 'at-target']);
  build.step('over-target', 'Cost per meeting over the target', 'difference', [policy.costPerMeeting.stepId, policy.target.stepId]);
  build.step('to-stop', 'Cost per meeting less the stop rule', 'difference', [policy.costPerMeeting.stepId, policy.stop.stepId]);
  return {
    scenarioId: jobId + '-scenario', label: 'The play against its bars',
    baselineLabel: 'The play as it ran', scenarioLabel: 'Cost per meeting the operator moves it to',
    templates: build.templates, leaves: build.leaves, steps: evaluateCases(build.templates, build.leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// N14: the allocation each territory is given, built from the shared staffing pool and the
// coverage rules. Each rule contributes one step — a dedicated rep's quota, or the shared rep's
// share of their own quota — and each of those steps cites the coverage rule it comes from, so a
// later stage can total them and see a person counted twice. The regional lead's answer to how
// many territories the shared rep can cover is the one input a person changes.
function buildSharedCoverage(policy: SharedCoveragePolicy, carried: ReadonlyMap<string, CarriedPart>, tenant: TenantSource, tenantId: string, request: string, jobId: string, material: readonly JobMaterial[]): PlanScenario {
  const build = w2Scaffold();
  const rules = joinByTable(collection(tenant, tenantId, policy.territories.object), policy.territories.table, material, 'coverage rule');
  if (!rules.length) throw new Error('No coverage rule matches the request\'s allocation.');
  const seats = collection(tenant, tenantId, policy.pool.object);
  const seatOf = (rule: AnyRecord): AnyRecord => {
    const user = text(rule[policy.territories.userField]);
    const found = seats.filter((seat) => text(seat[policy.pool.userField]) === user);
    if (found.length !== 1) throw new Error('The coverage rule ' + rule.id + ' names ' + found.length + ' ' + policy.pool.object + ' records for ' + user + '; it needs exactly one.');
    return found[0]!;
  };
  // The shared rep is the one the rules assign to more than one territory; the rules name them,
  // so no person is named in the config.
  const byUser = new Map<string, AnyRecord[]>();
  for (const rule of rules) {
    const user = text(rule[policy.territories.userField]);
    byUser.set(user, [...(byUser.get(user) ?? []), rule]);
  }
  const shared = [...byUser.entries()].filter(([, entries]) => entries.length > 1);
  if (shared.length !== 1) throw new Error('The allocation has ' + shared.length + ' reps the coverage rules assign to more than one territory; it needs exactly one.');
  const [sharedUser, sharedRules] = shared[0]!;
  const sharedSeat = seatOf(sharedRules[0]!);
  build.leaf('shared-quota', seatName(sharedSeat, policy.pool.userField, tenant, tenantId) + ', monthly quota', numericStrict(sharedSeat[policy.pool.quotaField], policy.pool.quotaField + ' ' + sharedSeat.id), [{sourceId: policy.pool.object, recordId: sharedSeat.id, field: policy.pool.quotaField}]);
  // How many territories the coverage rules assign the shared rep, and the answer the regional
  // lead gives: one input, whose baseline is that count and whose scenario a person moves.
  const ruleSteps = sharedRules.map((rule) => {
    const stepId = 'rule-' + safeId(text(rule[policy.territories.territoryField])).toLowerCase();
    build.leaf(stepId, 'Coverage rule: ' + text(rule[policy.territories.territoryField]) + ' is covered by ' + seatName(sharedSeat, policy.pool.userField, tenant, tenantId), 1, [{sourceId: policy.territories.object, recordId: rule.id, field: policy.territories.userField}]);
    return stepId;
  });
  build.both(policy.covers.stepId, policy.covers.label, sharedRules.length, sharedRules.length, sharedRules.map((rule) => ({sourceId: policy.territories.object, recordId: rule.id, field: policy.territories.territoryField})));
  build.step('shared-assigned', 'Territories the coverage rules assign the shared rep', 'count', ruleSteps);
  build.step('shared-total', 'Capacity the shared rep gives the plan', 'product', ['shared-quota', policy.covers.stepId]);
  // Each territory's allocation is the sum of the contributions its coverage rules make, and each
  // contribution step cites the rule it comes from beside the seat it reads.
  const byTerritory = new Map<string, AnyRecord[]>();
  for (const rule of rules) {
    const territory = text(rule[policy.territories.territoryField]);
    byTerritory.set(territory, [...(byTerritory.get(territory) ?? []), rule]);
  }
  const capacitySteps: string[] = [];
  for (const [territory, territoryRules] of byTerritory) {
    const id = safeId(territory).toLowerCase();
    const parts: string[] = [];
    for (const [at, rule] of territoryRules.entries()) {
      const seat = seatOf(rule);
      const sharedRule = text(rule[policy.territories.userField]) === sharedUser;
      const receipt = {sourceId: policy.territories.object, recordId: rule.id, field: policy.territories.territoryField};
      const seatReceipt = {sourceId: policy.pool.object, recordId: seat.id, field: policy.pool.quotaField};
      if (sharedRule) {
        const stepId = 'shared-slot-' + id;
        build.step(stepId, territory + ': ' + seatName(seat, policy.pool.userField, tenant, tenantId) + ' shared with ' + sharedRules.length + ' territories', 'ratio', ['shared-total', 'shared-assigned'], [receipt, seatReceipt]);
        parts.push(stepId);
      } else {
        const stepId = 'quota-' + id + '-' + at;
        build.leaf(stepId, territory + ': ' + seatName(seat, policy.pool.userField, tenant, tenantId) + ', monthly quota', numericStrict(seat[policy.pool.quotaField], policy.pool.quotaField + ' ' + seat.id), [seatReceipt, receipt]);
        parts.push(stepId);
      }
    }
    const key = 'capacity-' + id;
    build.step(key, territory + ' allocation', 'sum', parts, territoryRules.map((rule) => ({sourceId: policy.territories.object, recordId: rule.id, field: policy.territories.territoryField})));
    capacitySteps.push(key);
  }
  build.step('total', 'The plan total', 'sum', capacitySteps);
  return {
    scenarioId: jobId + '-scenario', label: 'The allocation against the shared staffing pool',
    baselineLabel: 'Counted as the coverage rules assign', scenarioLabel: 'Counted at the regional lead\'s answer',
    templates: build.templates, leaves: build.leaves, steps: evaluateCases(build.templates, build.leaves), series: policy.series, changedStepId: policy.change.stepId,
  };
}

// The W2 plan kinds, appended after the wave-1 ones (ADR 0015).
export function planStageW2(input: {policy: PlanPolicy; carried: ReadonlyMap<string, CarriedPart>; tenant: TenantSource; tenantId: string; request: string; jobId: string; material: readonly JobMaterial[]}): PlanScenario {
  const {policy, carried, tenant, tenantId, request, jobId, material} = input;
  switch (policy.kind) {
    case 'scoped-test': return buildScopedTest(policy, carried, tenant, tenantId, request, jobId, material);
    case 'triage-plan': return buildTriagePlan(policy, carried, tenant, tenantId, request, jobId, material);
    case 'cohort-call': return buildCohortCall(policy, carried, tenant, tenantId, request, jobId, material);
    case 'shared-coverage': return buildSharedCoverage(policy, carried, tenant, tenantId, request, jobId, material);
    default: throw new Error('The plan kind ' + policy.kind + ' is not a wave-2 kind.');
  }
}
