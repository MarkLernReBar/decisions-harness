// The monitor engine (ADR 0013, the P4-B fix round). It is driven only by its stage's
// MonitorPolicy and the tenant, all in code: it sets the check as its configuration record states
// it, replays it over hourly loads in time order, reads each hour's truth from the records — an
// incident for a failure, a business calendar and the tenant's opening hours for an expected quiet
// period — and computes where it fires with the contract's one evaluator. For A08 the adjusted
// condition and its persistence are derived in code from the comparison of the current check's
// pages against the real incidents and the tenant's opening hours (R-F19); the replay judges it.
import {failureRuns, firings} from '../../src/contracts/predicate.ts';
import type {Condition, FactValue, Facts} from '../../src/contracts/predicate.ts';
import type {MonitorPolicy} from '../../src/contracts/stage-config.ts';
import type {Observation, Receipt} from '../../src/contracts/stream.ts';
import type {Producer} from '../../src/contracts/stream.ts';
import type {JobSession} from '../runtime.ts';
import type {TenantSource} from '../tenant/source.ts';
import type {AlertConfig, AlertLoad, BusinessHours, CheckRun, Incident} from '../tenant/model.ts';
import {recordOfObject, type TenantRecord} from '../tenant/records.ts';
import type {CarriedItem, CarriedPart, CarriedParameter, CarriedPopulation} from '../../src/contracts/stage-config.ts';
import type {JobMaterial} from './screen.ts';

const CODE: Producer = {kind: 'code'};

export interface MonitorResult {
  checkId: string;
  // The check's configuration record, and the condition and persistence it was set with, so a
  // field's finding can word the rule the run computed from (review F2).
  configId: string;
  fires: Condition;
  persistence: number;
  observations: Observation[];
  fired: boolean[];
  recordIds: string[];
  // A01: the interruption the replay shows, read by code from the records — its first and last
  // failure hour, the incident records that say so, whether fresh records resumed after it and
  // the load times, counts and timestamps around it. Null when the replay has no failure.
  interruption: Interruption | null;
  // A07 (wave 2, W4): which branch the queue review takes, read by code from the investigation's
  // own records beside the replay. Absent for a check that names no branch.
  queue?: QueueReview;
}

// Which branch a queue review takes, and the records that say so (A07). A delivery fault — the
// reps had to retype what the feed delivered — calls for a feed improvement; an irrelevant signal
// — the reps ignored it as no fit — calls for retiring it. Neither is ever read off a placed
// decision: it follows from the investigation's records and from the replay.
export interface QueueReview {
  branch: 'a feed improvement' | 'retirement' | null;
  branchReceipts: Receipt[];
}

export interface Interruption {
  firstFailureKey: string;
  lastFailureKey: string;
  failureRecordIds: string[];
  ownerName: string | null;
  resumed: {key: string; recordId: string; rows: number} | null;
  evidence: {key: string; recordId: string; rows: number; loadedAt: string | null; snowflakeTimestamp: string | null}[];
}

const toMinutes = (clock: string): number => {
  const [hours, minutes] = clock.split(':');
  return Number(hours) * 60 + Number(minutes);
};

// The date, weekday and time of day an instant falls on in a time zone. `Intl.DateTimeFormat`
// does the zone arithmetic, so an instant written in UTC reads as the local wall time in the
// opening-hours record's zone, not as the offset written on the instant (item 1).
export interface LocalMoment {date: string; weekday: string; minutes: number}
export const localMoment = (instant: string, timeZone: string): LocalMoment => {
  const parts = new Intl.DateTimeFormat('en-US', {timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'long'}).formatToParts(new Date(instant));
  const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: get('year') + '-' + get('month') + '-' + get('day'),
    weekday: get('weekday').toLowerCase(),
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
};

// The tenant's one opening-hours record. A tenant with more than one is ambiguous: no rule names
// which of them an hour is read against, so the stage stops rather than silently take the first
// (review N2). A tenant with none returns null, and the caller stops with its own reason.
const openingHoursOf = (tenant: TenantSource, tenantId: string): BusinessHours | null => {
  const records = tenant.businessHours(tenantId);
  if (records.length > 1) throw new Error('The tenant holds ' + records.length + ' opening-hours records; exactly one is read, and no rule names which.');
  return records[0] ?? null;
};

const zoneOf = (tenant: TenantSource, tenantId: string): string | null => openingHoursOf(tenant, tenantId)?.timezone ?? null;

const localDateOf = (tenant: TenantSource, tenantId: string, hour: string): string => {
  const zone = zoneOf(tenant, tenantId);
  return zone === null ? hour.slice(0, 10) : localMoment(hour, zone).date;
};

// Whether an hour is a business hour: the instant's date and time of day in the opening-hours
// record's time zone, the tenant's calendar saying the day is a business day, and the hour falling
// inside the weekly open times. Null when the records hold nothing for the day — no calendar entry,
// or no opening-hours record — and the stage stops rather than record a value no record states
// (R-F14, M-F3).
export const businessHourOf = (tenant: TenantSource, tenantId: string, hour: string): boolean | null => {
  const opening = openingHoursOf(tenant, tenantId);
  if (!opening) return null;
  const local = localMoment(hour, opening.timezone);
  const entry = tenant.calendarEntry(tenantId, local.date);
  if (!entry) return null;
  if (entry.kind !== 'business') return false;
  const open = opening.weekly.find((weekday) => weekday.day === local.weekday);
  if (!open) return false;
  return local.minutes >= toMinutes(open.opens) && local.minutes < toMinutes(open.closes);
};

// Whether an hour falls inside an incident. An incident with no `endedAt` is still failing: its
// hours run to the tenant's clock and no further (R-F14).
const covers = (incident: Incident, at: number, asOf: number | null): boolean => {
  const start = Date.parse(incident.startedAt);
  if (Number.isNaN(start) || at < start - 1) return false;
  if (incident.endedAt) return at < Date.parse(incident.endedAt);
  return asOf !== null && at <= asOf;
};

// The one incident covering an hour. Two incidents covering one hour stop the stage: no rule names
// which of them labels the hour (R-F21b).
const incidentAt = (incidents: readonly Incident[], hour: string, asOf: number | null): Incident | null => {
  const at = Date.parse(hour);
  const covering = incidents.filter((incident) => covers(incident, at, asOf));
  if (covering.length > 1) throw new Error('The hour ' + hour + ' is covered by ' + covering.length + ' incidents (' + covering.map((incident) => incident.id).join(', ') + '); exactly one incident labels an hour.');
  return covering[0] ?? null;
};

// The truth of one hour: a failure cites the incident that covers it, an expected variation the
// calendar entry that says no loads were expected, and normal cites nothing. An hour with no
// calendar entry where the opening hours are needed is left to the caller, which stops.
export const truthOf = (tenant: TenantSource, tenantId: string, feed: string, hour: string): {truth: 'failure' | 'variation' | 'normal'; receipts: Receipt[]} => {
  const incidents = tenant.incidentsOf(tenantId, feed);
  const incident = incidentAt(incidents, hour, asOfOf(tenant, tenantId));
  if (incident) return {truth: 'failure', receipts: [{sourceId: 'incidents', recordId: incident.id, excerpt: incident.summary.slice(0, 200)}]};
  const entry = tenant.calendarEntry(tenantId, localDateOf(tenant, tenantId, hour));
  if (entry && !entry.expectedLoads) return {truth: 'variation', receipts: [{sourceId: 'business-calendar', recordId: entry.id, excerpt: entry.label}]};
  return {truth: 'normal', receipts: []};
};

const asOfOf = (tenant: TenantSource, tenantId: string): number | null => {
  const asOf = tenant.asOf(tenantId);
  return asOf === null ? null : Date.parse(asOf);
};

// The value of one measure of one load. `businessHours` is read from the tenant's opening hours
// on the day's calendar entry; every other measure is the load's own field. Null when the records
// do not state it.
export const valueOf = (tenant: TenantSource, tenantId: string, load: AlertLoad, recordField: string): FactValue => {
  if (recordField === 'businessHours') return businessHourOf(tenant, tenantId, load.hour);
  const raw = (load as unknown as Record<string, unknown>)[recordField];
  if (raw === undefined || raw === null) return null;
  return typeof raw === 'number' || typeof raw === 'boolean' ? raw : String(raw);
};

// The measures the replay reads for one load, and where each comes from. A null measure means the
// records hold nothing for the hour, and the stage stops rather than replay with a made-up value.
const observationsFor = (policy: MonitorPolicy, tenant: TenantSource, tenantId: string, destination: string): {observations: Observation[]; loads: AlertLoad[]} => {
  const rule = policy.observations;
  const loads = [...tenant.alertLoadsFor(tenantId, destination)].sort((a, b) => a.hour.localeCompare(b.hour));
  const observations: Observation[] = loads.map((load) => {
    const values: Record<string, FactValue> = {};
    for (const measure of rule.measures) values[measure.field] = valueOf(tenant, tenantId, load, measure.recordField);
    const missing = rule.measures.filter((measure) => values[measure.field] === null || values[measure.field] === undefined);
    if (missing.length) throw new Error('The records do not state ' + missing.map((measure) => measure.field).join(', ') + ' for the hour ' + load.hour + '; the calendar or the opening-hours record is missing, and the stage stops rather than replay a value no record states.');
    const {truth, receipts} = truthOf(tenant, tenantId, load.feed, load.hour);
    return {
      key: load.hour,
      // The instant the observation was read at, from the load's own record (round 2).
      at: load.hour,
      values: values as Facts,
      receipts: [{sourceId: 'tenant', recordId: load.id, field: rule.measures[0]?.recordField}],
      truth,
      truthReceipts: receipts,
      fired: false,
    };
  });
  return {observations, loads};
};

// The adjusted rule, derived in code from the comparison (R-F19). The adjusted condition is the
// alert's own condition with the condition that separates the noise pages from the real ones — an
// hour inside the tenant's opening hours. The persistence is the smallest one that leaves no page
// outside an incident while every incident still has a firing inside its span. Null when no rule
// both catches every incident and silences the noise: the stage then stops with its reason.
export const adjustedCondition = (fires: Condition): Condition => {
  const base = 'all' in fires ? fires.all : [fires];
  return {all: [...base, {field: 'businessHours', op: 'eq', value: true}]};
};

export const deriveAdjustedRule = (
  fires: Condition,
  series: MonitorPolicy['series'],
  observations: readonly {values: Facts; truth: 'failure' | 'variation' | 'normal'}[],
): {condition: Condition; persistence: number} | {reason: string} => {
  const condition = adjustedCondition(fires);
  const runs = failureRuns(series, observations.map((observation) => observation.truth));
  const values = observations.map((observation) => observation.values);
  for (let persistence = 1; persistence <= 50; persistence += 1) {
    const fired = firings(condition, persistence, values);
    const everyIncident = runs.every((run) => run.some((at) => fired[at]));
    const noNoise = fired.every((fires, at) => !fires || observations[at]!.truth === 'failure');
    if (everyIncident && noNoise) return {condition, persistence};
  }
  return {reason: 'No adjusted rule both catches every incident and silences the noise.'};
};

// What the replay says about the feed: the failure hours, whether a later load resumed, and the
// load times, counts and timestamps around the interruption. Every value comes from a record. The
// owner comes from exactly one incident covering the failure hours; more than one stops the stage.
const interruptionOf = (loads: readonly AlertLoad[], observations: readonly Observation[], tenant: TenantSource, tenantId: string, feed: string): Interruption | null => {
  const failures = observations.filter((observation) => observation.truth === 'failure');
  if (!failures.length) return null;
  const first = failures[0]!;
  const last = failures[failures.length - 1]!;
  const asOf = asOfOf(tenant, tenantId);
  const incidents = tenant.incidentsOf(tenantId, feed);
  const covering = incidents.filter((incident) => failures.some((failure) => covers(incident, Date.parse(failure.key), asOf)));
  if (covering.length > 1) throw new Error('The interruption at ' + first.key + ' is covered by ' + covering.length + ' incidents (' + covering.map((incident) => incident.id).join(', ') + '); exactly one incident owns it.');
  const incidentOwner = covering[0]?.ownerUserId ? tenant.userById(tenantId, covering[0]!.ownerUserId!) : null;
  const lastAt = Date.parse(last.key);
  const later = loads.filter((load) => Date.parse(load.hour) > lastAt).sort((a, b) => a.hour.localeCompare(b.hour));
  const resumed = later.find((load) => load.rows > 0);
  const window = loads.filter((load) => {
    const at = Date.parse(load.hour);
    return at >= Date.parse(first.key) && at <= (resumed ? Date.parse(resumed.hour) : lastAt);
  });
  return {
    firstFailureKey: first.key,
    lastFailureKey: last.key,
    failureRecordIds: covering.map((incident) => incident.id),
    ownerName: incidentOwner ? incidentOwner.name : null,
    resumed: resumed ? {key: resumed.hour, recordId: resumed.id, rows: resumed.rows} : null,
    evidence: window.map((load) => ({key: load.hour, recordId: load.id, rows: load.rows, loadedAt: load.loadedAt, snowflakeTimestamp: load.snowflakeTimestamp})),
  };
};

const named = <T extends {id: string; subject: string}>(records: readonly T[], request: string, material: readonly JobMaterial[]): T[] => {
  const haystack = (request + ' ' + material.map((item) => item.title + ' ' + item.text).join(' ')).toLowerCase();
  return records.filter((record) => {
    const subject = record.subject.toLowerCase().trim();
    return (subject.length > 0 && haystack.includes(subject)) || haystack.includes(record.id.toLowerCase());
  });
};

// A03: the comparison of the current check's pages against the real incidents, as rows of the
// stage's alert-history region (R-F3). Every page the current check fires is marked real, inside
// an incident and citing it, or noise, citing the calendar entry or the opening hours that make it
// expected. The adjusted rule rests on these rows.
interface ComparisonRow {index: number; key: string; cells: string[]; sources: string[]; disposition: string; reason: string; receipts: Receipt[]}
const comparisonRows = (tenant: TenantSource, tenantId: string, feed: string, observations: readonly Observation[], currentFired: readonly boolean[]): ComparisonRow[] => {
  const incidents = tenant.incidentsOf(tenantId, feed);
  const asOf = asOfOf(tenant, tenantId);
  const rows = observations.flatMap((observation, at) => {
    if (!currentFired[at]) return [];
    const incidentsHere = incidents.filter((incident) => covers(incident, Date.parse(observation.key), asOf));
    const incident = incidentsHere[0];
    if (incident) {
      return [{index: at, key: observation.key, cells: [observation.key, String(observation.values.rows), 'real'], sources: ['incidents'], disposition: 'real', reason: 'Inside incident ' + incident.id + '.', receipts: [{sourceId: 'incidents', recordId: incident.id, excerpt: incident.summary.slice(0, 200)}]}];
    }
    // Only a record makes a page expected: the calendar entry that says no loads were expected,
    // or the opening hours when the page falls outside them. A page inside the opening hours on a
    // business day with no incident is not explained by any record, and the derivation then has
    // nothing that silences it (item 2).
    const entry = tenant.calendarEntry(tenantId, localDateOf(tenant, tenantId, observation.key));
    if (entry && !entry.expectedLoads) {
      return [{index: at, key: observation.key, cells: [observation.key, String(observation.values.rows), 'noise'], sources: ['business-calendar'], disposition: 'noise', reason: 'Expected quiet: ' + entry.label, receipts: [{sourceId: 'business-calendar', recordId: entry.id, excerpt: entry.label}]}];
    }
    const opening = openingHoursOf(tenant, tenantId);
    if (opening && businessHourOf(tenant, tenantId, observation.key) === false) {
      return [{index: at, key: observation.key, cells: [observation.key, String(observation.values.rows), 'noise'], sources: ['business-hours'], disposition: 'noise', reason: 'Outside the opening hours.', receipts: [{sourceId: 'business-hours', recordId: opening.id, excerpt: 'Open ' + opening.weekly.map((weekday) => weekday.day + ' ' + weekday.opens + '-' + weekday.closes).join(', ') + '.'}]}];
    }
    return [{index: at, key: observation.key, cells: [observation.key, String(observation.values.rows), 'unexplained'], sources: [], disposition: 'unexplained', reason: 'No record makes this page expected: it is inside the business hours and outside every incident.', receipts: []}];
  });
  return rows;
};

// Run one monitor stage: set the check (current, or the adjusted one when the stage tests it)
// and replay it over every hour of its span. Throws with the reason when the records do not
// hold a check or a series; the runtime stops the job with that reason.
export function runMonitorStage(session: JobSession, stageId: string, policy: MonitorPolicy, tenant: TenantSource, tenantId: string, request: string, material: readonly JobMaterial[], adjusted: boolean): MonitorResult {
  const configs = named(tenant.alertConfigs(tenantId), request, material);
  const [alert] = configs;
  if (configs.length !== 1 || !alert) throw new Error('The alert the request names is not exactly one configuration (' + configs.length + ' matched).');
  const checkRegion = stageId + '-check';
  const historyRegion = stageId + '-history';
  session.write({op: 'region.opened', stageId, region: {regionId: checkRegion, kind: 'check', title: adjusted ? 'The adjusted check' : 'The check as it is'}, by: CODE});
  session.write({op: 'region.opened', stageId, region: {regionId: historyRegion, kind: 'alert-history', title: 'Where it fires'}, by: CODE});

  const {observations, loads} = observationsFor(policy, tenant, tenantId, alert.destination);
  if (!observations.length) throw new Error('No hourly loads exist for alert ' + alert.id + "'s destination " + alert.destination + '.');

  const recordIds: string[] = [alert.id];
  let measures = alert.measures;
  let fires = alert.fires;
  let persistence = alert.persistence;
  let series: MonitorPolicy['series'] = policy.series;
  let receipts: Receipt[] = [{sourceId: 'alert-configs', recordId: alert.id, field: 'condition', excerpt: alert.words.slice(0, 200)}];

  if (adjusted) {
    const block = 'adjusted' in policy ? policy.adjusted : undefined;
    if (!block) throw new Error('An adjusted monitor stage names where its adjusted rule comes from.');
    measures = block.measures;
    series = block.series;
    // The records the derivation reads: the alert's configuration, the real incidents, the
    // tenant's opening hours and the calendar entries of the days the replay covers (R-F19).
    const feed = loads[0]!.feed;
    if (new Set(loads.map((load) => load.feed)).size !== 1) throw new Error('The loads for alert ' + alert.id + ' come from more than one feed; the incidents cannot be read.');
    const incidents = tenant.incidentsOf(tenantId, feed);
    if (!incidents.length) throw new Error('Alert ' + alert.id + ' has no incident records to compare its alert history against.');
    const openings = tenant.businessHours(tenantId);
    const [opening] = openings;
    if (openings.length !== 1 || !opening) throw new Error('Alert ' + alert.id + ' needs exactly one opening-hours record to read business hours; ' + openings.length + ' were found.');
    const derived = deriveAdjustedRule(alert.fires, series, observations);
    if ('reason' in derived) throw new Error(derived.reason);
    fires = derived.condition;
    persistence = derived.persistence;
    const days = [...new Set(observations.map((observation) => observation.key.slice(0, 10)))];
    const calendar = days.map((day) => tenant.calendarEntry(tenantId, day)).filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    receipts = [
      {sourceId: 'alert-configs', recordId: alert.id, field: 'condition', excerpt: alert.words.slice(0, 200)},
      ...incidents.map((incident) => ({sourceId: 'incidents', recordId: incident.id, excerpt: incident.summary.slice(0, 200)})),
      {sourceId: 'business-hours', recordId: opening.id, excerpt: 'Open ' + opening.weekly.map((weekday) => weekday.day + ' ' + weekday.opens + '-' + weekday.closes).join(', ') + '.'},
      ...calendar.map((entry) => ({sourceId: 'business-calendar', recordId: entry.id})),
    ];
    recordIds.push(opening.id, ...incidents.map((incident) => incident.id), ...calendar.map((entry) => entry.id));
  }

  // The comparison of the current check's pages against the real incidents, on the stream: A08's
  // work is "compare alert history against real incidents", and the adjusted rule rests on it.
  // It is the alert-threshold job's history stage: the stage that replays the check as it is.
  if (!adjusted && policy.kind === 'alert-threshold') {
    const currentFired = firings(alert.fires, alert.persistence, observations.map((observation) => observation.values));
    const rows = comparisonRows(tenant, tenantId, loads[0]!.feed, observations, currentFired);
    session.write({op: 'rows.resolved', regionId: historyRegion, rows, processed: rows.length, total: rows.length, by: CODE});
  }

  // The check states its measures as typed fields; `recordField` is how the replay reads each
  // one from a load, not part of the check itself.
  const checkMeasures = measures.map((measure) => ({field: measure.field, label: measure.label, type: measure.type, ...('unit' in measure && measure.unit ? {unit: measure.unit} : {})}));
  session.write({op: 'check.set', regionId: checkRegion, checkId: policy.checkId, subject: alert.subject, measures: checkMeasures, fires, persistence, series, receipts, by: CODE});
  const fired = firings(fires, persistence, observations.map((observation) => observation.values));
  const replayed: Observation[] = observations.map((observation, at) => ({...observation, fired: fired[at]!}));
  session.write({op: 'check.replayed', regionId: historyRegion, checkId: policy.checkId, observations: replayed, by: CODE});
  const result: MonitorResult = {checkId: policy.checkId, configId: alert.id, fires, persistence, observations: replayed, fired, recordIds, interruption: interruptionOf(loads, replayed, tenant, tenantId, loads[0]!.feed)};
  session.monitors.set(stageId, result);
  return result;
}

// A D4 recorded replay (A13's rehearsal, A06's replay set). The check's configuration is its own
// record, and each observation's measures and truth are read from its own run record — a failure,
// an expected variation or normal — never from where the check fired. Code computes where the
// check fires with the same evaluator the boundary reads. A time series replays the runs in time
// order, one step apart; a replay of cases reads them one at a time.
export function runRecordedReplayStage(session: JobSession, stageId: string, policy: Extract<MonitorPolicy, {kind: 'recorded-replay'}>, tenant: TenantSource, tenantId: string, request: string, material: readonly JobMaterial[]): MonitorResult {
  const configs = named(tenant.alertConfigs(tenantId), request, material);
  const [config] = configs;
  if (configs.length !== 1 || !config) throw new Error('The check the request names is not exactly one configuration (' + configs.length + ' matched).');
  const checkRegion = stageId + '-check';
  const historyRegion = stageId + '-alert-history';
  session.write({op: 'region.opened', stageId, region: {regionId: checkRegion, kind: 'check', title: 'The check'}, by: CODE});
  session.write({op: 'region.opened', stageId, region: {regionId: historyRegion, kind: 'alert-history', title: 'Where it fires'}, by: CODE});
  const runs = [...tenant.checkRunsFor(tenantId, config.id)];
  if (!runs.length) throw new Error('Check ' + config.id + ' has no recorded runs to replay.');
  // A time series is replayed in time order, one step apart; a replay of cases keeps the order
  // the runs were recorded in.
  const ordered = policy.series.kind === 'times'
    ? [...runs].sort((a, b) => String(a.at).localeCompare(String(b.at)))
    : [...runs];
  const observations: Observation[] = ordered.map((run) => {
    const values: Record<string, FactValue> = {};
    for (const measure of policy.observations.measures) {
      const entry = run.values.find((value) => value.field === measure.recordField);
      if (!entry || entry.value === null || entry.value === undefined) throw new Error('Run ' + run.id + ' does not state ' + measure.recordField + ' for ' + run.key + '; the stage stops rather than replay a value no record states.');
      values[measure.field] = entry.value as FactValue;
    }
    // Review F9: the key, the instant and the truth are read through the policy's own field
    // names, not hard-coded, and a time series run that states no instant stops the stage.
    const raw = run as unknown as Record<string, unknown>;
    const rawKey = raw[policy.observations.keyField];
    if (typeof rawKey !== 'string' || !rawKey) throw new Error('Run ' + run.id + ' states no ' + policy.observations.keyField + ' to be replayed under.');
    const rawTruth = raw[policy.observations.truthField];
    if (rawTruth !== 'failure' && rawTruth !== 'variation' && rawTruth !== 'normal') throw new Error('Run ' + run.id + ' states no ' + policy.observations.truthField + ' saying what really happened.');
    let at: string | undefined;
    if (policy.series.kind === 'times') {
      const rawAt = raw[policy.observations.atField];
      if (typeof rawAt !== 'string' || !rawAt) throw new Error('Run ' + run.id + ' states no ' + policy.observations.atField + ', and the check reads a time series; the stage stops rather than invent an instant.');
      at = rawAt;
    }
    const truth = rawTruth;
    return {
      key: rawKey,
      ...(at === undefined ? {} : {at}),
      values: values as Facts,
      receipts: [{sourceId: 'check-runs', recordId: run.id, field: policy.observations.measures[0]?.recordField}],
      truth,
      truthReceipts: truth === 'normal' ? [] : [{sourceId: 'check-runs', recordId: run.id, excerpt: run.note.slice(0, 200)}],
      fired: false,
    };
  });
  const measures = policy.observations.measures.map((measure) => ({field: measure.field, label: measure.label, type: measure.type, ...('unit' in measure && measure.unit ? {unit: measure.unit} : {})}));
  session.write({op: 'check.set', regionId: checkRegion, checkId: policy.checkId, subject: config.subject, measures, fires: config.fires, persistence: config.persistence, series: policy.series, receipts: [{sourceId: 'check-configs', recordId: config.id, field: 'condition', excerpt: config.words.slice(0, 200)}], by: CODE});
  const fired = firings(config.fires, config.persistence, observations.map((observation) => observation.values));
  const replayed: Observation[] = observations.map((observation, at) => ({...observation, fired: fired[at]!}));
  session.write({op: 'check.replayed', regionId: historyRegion, checkId: policy.checkId, observations: replayed, by: CODE});
  const result: MonitorResult = {checkId: policy.checkId, configId: config.id, fires: config.fires, persistence: config.persistence, observations: replayed, fired, recordIds: [config.id, ...ordered.map((run) => run.id)], interruption: null};
  session.monitors.set(stageId, result);
  return result;
}

// ------------------------------------------------------- wave 2, W4: the carried replays
//
// Two monitors work on what an earlier stage carried (ADR 0015). N07 watches the error rows a
// screen carried, in the next period; A07 replays the feed an investigation settled. Both read
// their observations from recorded runs — the reconciliation's own rows, and the feed's weekly desk
// checks — and both compute where the check fires with the contract's one evaluator. A run's own
// label judges the check; it never words a finding, and no run's label is read back as one.


// One rule for the records (ADR 0015): every carried item must cite exactly one record of the
// population source's object among its receipts, and that record is the item's population member.
export function carriedMembers(carried: ReadonlyMap<string, CarriedPart>, source: CarriedPopulation | CarriedParameter, role: string, tenant: TenantSource, tenantId: string): {item: CarriedItem; record: TenantRecord}[] {
  const part = carried.get(source.part);
  if (!part) throw new Error('The stage carried no part ' + source.part + ', so the check has no ' + role + ' to replay.');
  const members: {item: CarriedItem; record: TenantRecord}[] = [];
  for (const item of part.items) {
    const ids = [...new Set(item.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId])))];
    const records = ids.map((id) => recordOfObject(tenant, tenantId, source.object, id)).filter((record): record is TenantRecord => record !== null);
    const one = [...new Map(records.map((record) => [record.id, record])).values()];
    if (one.length !== 1) {
      throw new Error('Carried ' + role + ' ' + item.itemId + ' cites ' + one.length + ' ' + source.object + ' record(s) among its receipts; the stage works on exactly one.');
    }
    members.push({item, record: one[0]!});
  }
  return members;
}

type CarriedReplayPolicy = Extract<MonitorPolicy, {kind: 'carried-recurrence'} | {kind: 'carried-feed-replay'}>;
type RunRule = CarriedReplayPolicy['observations'];

const runOf = (record: TenantRecord): CheckRun => record as unknown as CheckRun;

// The policy's fixing record: the measure whose value names it, the object it is a record of, and
// the field and values that show the fix (review 3 and 4).
type FixRule = {field: string; object: string; recordField: string; values: readonly (string | number | boolean | null)[]};

// The record that shows a fix is already approved. The monitor reads exactly the record the run
// names, in the object the policy states, and evaluates the field the policy names: an id alone
// never quiets the check, and a record holding none of these values leaves it firing. A record the
// tenant does not hold stops the stage rather than quiet the check on one nobody can read.
const fixReading = (run: CheckRun, id: string, fix: FixRule, tenant: TenantSource, tenantId: string): {value: string | null; receipt: Receipt} => {
  const record = recordOfObject(tenant, tenantId, fix.object, id);
  if (!record) throw new Error('Run ' + run.id + ' names ' + id + ' as the record that shows the fix is approved, which the tenant does not hold as a ' + fix.object + '.');
  const held = (record as Record<string, unknown>)[fix.recordField];
  const receipt: Receipt = {sourceId: fix.object, recordId: record.id, field: fix.recordField};
  return {value: fix.values.some((value) => String(value) === String(held ?? '')) ? id : null, receipt};
};

// One observation from one recorded run: its measures, its truth and the records it was read from.
const observationOf = (run: CheckRun, rule: RunRule, withAt: boolean, tenant: TenantSource, tenantId: string, fix?: FixRule): Observation => {
  const values: Record<string, FactValue> = {};
  for (const measure of rule.measures) {
    const entry = run.values.find((value) => value.field === measure.recordField);
    if (!entry || entry.value === null || entry.value === undefined) {
      throw new Error('Run ' + run.id + ' does not state ' + measure.recordField + ' for ' + run.key + '; the stage stops rather than replay a value no record states.');
    }
    // A value stated as no words is the empty field, which is what `absent` and `present` read.
    values[measure.field] = entry.value === '' ? null : (entry.value as FactValue);
  }
  // The record that shows the fix is already approved is read, never taken on its name (review 3
  // and 4): the measure holds the id only when that record's own field shows the fix, so an id
  // alone never quiets the check and a record holding none of these values leaves it firing.
  let fixReceipt: Receipt | null = null;
  if (fix) {
    if (!rule.measures.some((measure) => measure.field === fix.field)) {
      throw new Error('The policy names ' + fix.field + ' as the measure that names the fixing record, which the check does not read.');
    }
    const named = values[fix.field];
    if (named === null || named === undefined || named === '') {
      values[fix.field] = null;
    } else {
      const reading = fixReading(run, String(named), fix, tenant, tenantId);
      values[fix.field] = reading.value;
      fixReceipt = reading.receipt;
    }
  }
  const raw = run as unknown as Record<string, unknown>;
  const key = raw[rule.keyField];
  if (typeof key !== 'string' || !key) throw new Error('Run ' + run.id + ' states no ' + rule.keyField + ' to be replayed under.');
  const truth = raw[rule.truthField];
  if (truth !== 'failure' && truth !== 'variation' && truth !== 'normal') throw new Error('Run ' + run.id + ' states no ' + rule.truthField + ' saying what really happened.');
  let at: string | undefined;
  if (withAt) {
    const rawAt = raw[rule.atField];
    if (typeof rawAt !== 'string' || !rawAt) throw new Error('Run ' + run.id + ' states no ' + rule.atField + ', and the check reads a time series; the stage stops rather than invent an instant.');
    at = rawAt;
  }
  return {
    key,
    ...(at === undefined ? {} : {at}),
    values: values as Facts,
    receipts: [{sourceId: 'check-runs', recordId: run.id, field: rule.measures[0]?.recordField}, ...(fixReceipt ? [fixReceipt] : [])],
    truth,
    truthReceipts: truth === 'normal' ? [] : [{sourceId: 'check-runs', recordId: run.id, excerpt: run.note.slice(0, 200)}, ...(fixReceipt ? [fixReceipt] : [])],
    fired: false,
  };
};

// N07: the next period's row for one carried error row — the same check's run for the same key,
// in the period that follows. The next period must have closed by the tenant's clock, so no
// observation is ever placed after it, and no run is picked by position.
const nextPeriodRow = (tenant: TenantSource, tenantId: string, config: AlertConfig, row: CheckRun): CheckRun => {
  const later = tenant.checkRunsFor(tenantId, config.id)
    .filter((candidate) => candidate.key === row.key && row.at !== null && candidate.at !== null && Date.parse(candidate.at) > Date.parse(row.at!))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (!later.length) throw new Error('The carried error row ' + row.key + ' has no next-period row to watch.');
  if (later.length > 1) throw new Error('The carried error row ' + row.key + ' has ' + later.length + ' later rows; the check watches the next period, and no rule names which of them it is.');
  const next = later[0]!;
  const asOf = tenant.asOf(tenantId);
  if (asOf !== null && next.at !== null && Date.parse(next.at) > Date.parse(asOf)) {
    throw new Error('The next period of the carried error row ' + row.key + ' closes at ' + next.at + ', after the tenant\'s clock; the stage stops rather than watch a period that has not closed.');
  }
  return next;
};

// Run one carried replay stage. Throws with the reason when the records do not hold what the
// stage needs; the runtime stops the job with that reason.
export function runCarriedReplayStage(
  session: JobSession,
  stageId: string,
  policy: CarriedReplayPolicy,
  tenant: TenantSource,
  tenantId: string,
  request: string,
  material: readonly JobMaterial[],
  carried: ReadonlyMap<string, CarriedPart>,
): MonitorResult {
  const checkRegion = stageId + '-check';
  const historyRegion = stageId + '-alert-history';
  session.write({op: 'region.opened', stageId, region: {regionId: checkRegion, kind: 'check', title: 'The check'}, by: CODE});
  session.write({op: 'region.opened', stageId, region: {regionId: historyRegion, kind: 'alert-history', title: 'Where it fires'}, by: CODE});

  let config: AlertConfig;
  let runs: CheckRun[];
  let queue: QueueReview | undefined;
  if (policy.kind === 'carried-recurrence') {
    const configs = named(tenant.alertConfigs(tenantId), request, material);
    const [found] = configs;
    if (configs.length !== 1 || !found) throw new Error('The check the request names is not exactly one configuration (' + configs.length + ' matched).');
    config = found;
    const rows = carriedMembers(carried, policy.population, 'error rows', tenant, tenantId);
    runs = rows.map(({item, record}) => {
      const row = runOf(record);
      if (typeof row.checkId !== 'string' || row.checkId !== config.id) {
        throw new Error('The carried error row ' + item.itemId + ' is not a recorded run of check ' + config.id + ', so the next period cannot be read for it.');
      }
      return nextPeriodRow(tenant, tenantId, config, row);
    });
  } else {
    if (policy.source.kind !== 'tenant-record' || policy.source.collection !== 'alert-configs') {
      throw new Error('A carried feed replay reads its check from the feed\'s own configuration record.');
    }
    const feeds = carriedMembers(carried, policy.parameter, 'feed', tenant, tenantId);
    if (feeds.length !== policy.parameter.count) {
      throw new Error('The feed is carried as ' + feeds.length + ' item(s); the check replays the history of exactly ' + policy.parameter.count + '.');
    }
    const feed = feeds[0]!;
    const found = tenant.alertConfig(tenantId, feed.record.id);
    if (!found) throw new Error('The carried feed ' + feed.record.id + ' is not a check configuration whose history can be replayed.');
    config = found;
    runs = [...tenant.checkRunsFor(tenantId, config.id)];
    if (!runs.length) throw new Error('Feed ' + config.id + ' has no recorded runs to replay.');
    // Which branch the review takes: from the investigation's own records, which tell a delivery
    // fault from an irrelevant signal, and from the replay this stage writes. Never a decision.
    // Two branches' records beside each other stop the stage: no rule names which of the two the
    // review records, so it is never the first one that happened to be read (review 5).
    const trace = session.traces.get(stageId.slice(0, stageId.indexOf('.')) + '.' + policy.branch.from);
    const events = trace?.events ?? [];
    const faults = events.filter((event) => event.step === policy.branch.deliveryFault);
    const irrelevant = events.filter((event) => event.step === policy.branch.irrelevant);
    if (faults.length && irrelevant.length) {
      const records = (list: readonly {eventId: string}[]): string => list.map((event) => event.eventId).join(', ');
      throw new Error('The investigation\'s records show both a delivery fault (' + policy.branch.deliveryFault + ': ' + records(faults)
        + ') and an irrelevant signal (' + policy.branch.irrelevant + ': ' + records(irrelevant) + '); no rule names which of the two holds.');
    }
    const branch = faults.length ? 'a feed improvement' : irrelevant.length ? 'retirement' : null;
    const branchReceipts = [...faults, ...irrelevant].flatMap((event) => event.receipts).slice(0, 20);
    queue = {branch, branchReceipts};
  }

  const rule = policy.observations;
  const withAt = policy.series.kind === 'times';
  const fix = policy.kind === 'carried-recurrence' ? policy.observations.fix : undefined;
  const ordered = policy.series.kind === 'times' ? [...runs].sort((a, b) => String(a.at).localeCompare(String(b.at))) : runs;
  const observations: Observation[] = ordered.map((run) => observationOf(run, rule, withAt, tenant, tenantId, fix));
  const measures = rule.measures.map((measure) => ({field: measure.field, label: measure.label, type: measure.type, ...('unit' in measure && measure.unit ? {unit: measure.unit} : {})}));
  session.write({
    op: 'check.set', regionId: checkRegion, checkId: policy.checkId, subject: config.subject, measures,
    fires: config.fires, persistence: config.persistence, series: policy.series,
    receipts: [{sourceId: 'alert-configs', recordId: config.id, field: 'condition', excerpt: config.words.slice(0, 200)}],
    by: CODE,
  });
  const fired = firings(config.fires, config.persistence, observations.map((observation) => observation.values));
  const replayed: Observation[] = observations.map((observation, at) => ({...observation, fired: fired[at]!}));
  session.write({op: 'check.replayed', regionId: historyRegion, checkId: policy.checkId, observations: replayed, by: CODE});
  const result: MonitorResult = {
    checkId: policy.checkId, configId: config.id, fires: config.fires, persistence: config.persistence,
    observations: replayed, fired, recordIds: [config.id, ...ordered.map((run) => run.id)], interruption: null,
    ...(queue ? {queue} : {}),
  };
  session.monitors.set(stageId, result);
  return result;
}
