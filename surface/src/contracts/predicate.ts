// The conditions a definition classifies cases by and a monitor check fires on, and the one
// evaluator that decides them (docs/adr/0013-classify-fire-and-cite-by-stated-rules.md). A
// condition reads the named facts of one case or one observation: a field compared with a value,
// a field among a list of values, a field present or absent, or conditions joined by all, any or
// not. The runtime that writes the stream and the boundary check both decide a condition here, so
// a classification, a firing or a teaching answer can be recomputed from what the stream states.

export const FIELD_TYPES = ['number', 'text', 'date', 'flag'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const COMPARE_OPS = ['eq', 'ne', 'lt', 'lte', 'gt', 'gte'] as const;
export const AMONG_OPS = ['in', 'not-in'] as const;
export const PRESENCE_OPS = ['present', 'absent'] as const;

// A value a field holds: a number, words, a date as YYYY-MM-DD, or a flag. null is a field the
// records leave empty.
export type FactValue = string | number | boolean | null;
export type Facts = Readonly<Record<string, FactValue>>;
export type Comparable = string | number | boolean;

export type Condition =
  | {field: string; op: (typeof COMPARE_OPS)[number]; value: Comparable}
  | {field: string; op: (typeof AMONG_OPS)[number]; values: readonly Comparable[]}
  | {field: string; op: (typeof PRESENCE_OPS)[number]}
  | {all: readonly Condition[]}
  | {any: readonly Condition[]}
  | {not: Condition};

// A condition deeper or larger than this is not a rule a person can read.
export const CONDITION_DEPTH_MAX = 8;
export const CONDITION_NODES_MAX = 200;

// A calendar date as YYYY-MM-DD: the day exists in its month, so 2026-02-30 is not one.
const isCalendarDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

// Whether a value is one a field of this type can hold.
export function fitsType(value: FactValue, type: FieldType): boolean {
  if (value === null) return true;
  switch (type) {
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'text': return typeof value === 'string';
    case 'date': return typeof value === 'string' && isCalendarDate(value);
    case 'flag': return typeof value === 'boolean';
  }
}

const TYPE_WORDS: Record<FieldType, string> = {number: 'a number', text: 'words', date: 'a date as YYYY-MM-DD', flag: 'true or false'};

// What is wrong with the facts of one case or observation, against the fields it must state:
// every declared field, each empty or holding a value of its type, and no other.
export function factsIssues(facts: Facts, fields: ReadonlyMap<string, FieldType>): string[] {
  const issues: string[] = [];
  for (const [field, type] of fields) {
    if (!Object.prototype.hasOwnProperty.call(facts, field)) issues.push('does not state ' + field);
    else if (!fitsType(facts[field]!, type)) issues.push('states ' + field + ' as ' + JSON.stringify(facts[field]) + ', not ' + TYPE_WORDS[type]);
  }
  for (const field of Object.keys(facts)) {
    if (!fields.has(field)) issues.push('states ' + field + ', which is not declared');
  }
  return issues;
}

// What is wrong with a condition as stated, against the fields it may read: a field it does not
// declare, a value of the wrong type, an order on words or flags, or a condition too deep or too
// large to read.
export function conditionIssues(condition: Condition, fields: ReadonlyMap<string, FieldType>): string[] {
  const issues: string[] = [];
  let nodes = 0;
  const visit = (node: Condition, depth: number): void => {
    nodes += 1;
    if (depth > CONDITION_DEPTH_MAX) {
      issues.push('nests deeper than ' + CONDITION_DEPTH_MAX + ' levels');
      return;
    }
    if ('all' in node) return node.all.forEach((child) => visit(child, depth + 1));
    if ('any' in node) return node.any.forEach((child) => visit(child, depth + 1));
    if ('not' in node) return visit(node.not, depth + 1);
    const type = fields.get(node.field);
    if (type === undefined) {
      issues.push('reads field ' + node.field + ', which is not declared');
      return;
    }
    if (node.op === 'present' || node.op === 'absent') return;
    const values: readonly Comparable[] = 'values' in node ? node.values : 'value' in node ? [node.value] : [];
    const wrong = values.filter((value) => value === null || !fitsType(value, type));
    if (wrong.length) issues.push('compares ' + type + ' field ' + node.field + ' with ' + wrong.map((value) => JSON.stringify(value)).join(', '));
    if ((node.op === 'lt' || node.op === 'lte' || node.op === 'gt' || node.op === 'gte') && (type === 'text' || type === 'flag')) {
      issues.push('orders ' + type + ' field ' + node.field + '; only numbers and dates are ordered');
    }
  };
  visit(condition, 1);
  if (nodes > CONDITION_NODES_MAX) issues.push('has ' + nodes + ' parts, more than ' + CONDITION_NODES_MAX);
  return issues;
}

// Every field a condition reads.
export function conditionFields(condition: Condition): Set<string> {
  const fields = new Set<string>();
  const visit = (node: Condition): void => {
    if ('all' in node) node.all.forEach(visit);
    else if ('any' in node) node.any.forEach(visit);
    else if ('not' in node) visit(node.not);
    else fields.add(node.field);
  };
  visit(condition);
  return fields;
}

// Words as a person reads them: trimmed, with runs of spaces as one and letters in one case, so
// "Plant " and "plant" are the same words. Conditions and the comparison of two cases read words
// the same way, so a near-copy of an example is classified as the example is.
export const wordsOf = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

// Numbers compare as numbers, and words as wordsOf reads them. Dates order by their characters,
// which orders YYYY-MM-DD dates by time. Only dates are ordered among words, so an order between
// two values that are not both calendar dates is false, as 2026-9-30 is not a date. A comparison
// of an empty field is false whatever it asks, ne and not-in included; not flips it, so
// not(in ...) holds of an empty field. Use present or absent to ask about an empty field.
const compare = (fact: FactValue, op: (typeof COMPARE_OPS)[number], value: Comparable): boolean => {
  if (fact === null || typeof fact !== typeof value) return false;
  if (op === 'eq') return typeof fact === 'string' ? wordsOf(fact) === wordsOf(value as string) : fact === value;
  if (op === 'ne') return typeof fact === 'string' ? wordsOf(fact) !== wordsOf(value as string) : fact !== value;
  if (typeof fact === 'boolean') return false;
  if (typeof fact === 'string' && !(isCalendarDate(fact) && isCalendarDate(value as string))) return false;
  const order = typeof fact === 'number' ? fact - (value as number) : fact < (value as string) ? -1 : fact > (value as string) ? 1 : 0;
  switch (op) {
    case 'lt': return order < 0;
    case 'lte': return order <= 0;
    case 'gt': return order > 0;
    case 'gte': return order >= 0;
  }
};

// Whether a condition holds of one case's or one observation's facts. A field is empty when the
// facts leave it out, state null, or state no words.
export function holds(condition: Condition, facts: Facts): boolean {
  if ('all' in condition) return condition.all.every((child) => holds(child, facts));
  if ('any' in condition) return condition.any.some((child) => holds(child, facts));
  if ('not' in condition) return !holds(condition.not, facts);
  const stated = Object.prototype.hasOwnProperty.call(facts, condition.field) ? facts[condition.field]! : null;
  const fact = typeof stated === 'string' && wordsOf(stated) === '' ? null : stated;
  switch (condition.op) {
    case 'present': return fact !== null;
    case 'absent': return fact === null;
    case 'in': return fact !== null && condition.values.some((value) => compare(fact, 'eq', value));
    case 'not-in': return fact !== null && !condition.values.some((value) => compare(fact, 'eq', value));
    default: return compare(fact, condition.op, condition.value);
  }
}

// A value as two cases are compared by: an empty field is null, a number its value (-0 is 0),
// words as wordsOf reads them, and a date or a flag as it is.
const comparable = (value: FactValue | undefined, type: FieldType): FactValue => {
  if (value === undefined || value === null || value === '') return null;
  if (type === 'number' && typeof value === 'number') return value === 0 ? 0 : value;
  if (type === 'text' && typeof value === 'string') return wordsOf(value) || null;
  return value;
};

// Whether two cases state the same facts: field by field, by value, so a fact written in other
// capitals or spacing, or stated as null rather than left out, is the same fact.
export function sameFacts(a: Facts, b: Facts, fields: ReadonlyMap<string, FieldType>): boolean {
  for (const [field, type] of fields) {
    if (comparable(a[field], type) !== comparable(b[field], type)) return false;
  }
  return true;
}

export interface ClassRule {
  classId: string;
  // The condition a case meets to belong to the class. The one class without a condition takes
  // every case no other class takes.
  when?: Condition;
}

export type Classification =
  | {kind: 'class'; classId: string}
  | {kind: 'ambiguous'; classIds: string[]}
  | {kind: 'unclassified'};

// The class a definition gives a case: the one class whose condition holds; the class without a
// condition when none holds; ambiguous when several hold, and unclassified when none holds and
// every class has a condition. A definition that leaves a case ambiguous or unclassified does
// not yet say what the case is.
export function classify(classes: readonly ClassRule[], facts: Facts): Classification {
  const matching = classes.filter((rule) => rule.when !== undefined && holds(rule.when, facts)).map((rule) => rule.classId);
  if (matching.length === 1) return {kind: 'class', classId: matching[0]!};
  if (matching.length > 1) return {kind: 'ambiguous', classIds: matching};
  const otherwise = classes.find((rule) => rule.when === undefined);
  return otherwise ? {kind: 'class', classId: otherwise.classId} : {kind: 'unclassified'};
}

// Whether a check fires at each observation, in order: its condition has held at this
// observation and at every one of the `persistence - 1` before it. A check that needs three
// observations in a row fires on the third, and goes on firing while the condition holds.
export function firings(fires: Condition, persistence: number, observations: readonly Facts[]): boolean[] {
  let run = 0;
  return observations.map((facts) => {
    run = holds(fires, facts) ? run + 1 : 0;
    return run >= persistence;
  });
}

// How a check's observations follow one another (ADR 0013).
// - A replay of cases, such as A06's replay set or A07's queue records, reads each observation on
//   its own. Cases have no order, so a check on cases fires on one case at a time: persistence 1.
// - A replay of times, such as A08's hourly loads, reads observations one fixed step apart, each
//   stating the instant it was observed. Minutes and hours are steps of elapsed time; days and
//   months are steps of the calendar at the same time of day, as the instants are written. A month
//   step keeps the first observation's day of the month, or the month's last day (calendarStep).
export const STEP_UNITS = ['minute', 'hour', 'day', 'month'] as const;
export type StepUnit = (typeof STEP_UNITS)[number];
export type ObservationSeries = {kind: 'cases'} | {kind: 'times'; every: {count: number; unit: StepUnit}};

// An instant as written: YYYY-MM-DDTHH:MM, then :SS if stated, then Z or an offset such as -05:00.
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:Z|[+-](\d{2}):(\d{2}))$/;

interface Instant {
  ms: number;
  date: string;
  time: string;
}

const instantOf = (at: string): Instant | null => {
  const match = INSTANT.exec(at);
  if (!match || !isCalendarDate(match[1]!)) return null;
  const [hour, minute, second, offsetHours, offsetMinutes] = [match[2], match[3], match[4] ?? '00', match[5] ?? '00', match[6] ?? '00'].map(Number) as [number, number, number, number, number];
  if (hour > 23 || minute > 59 || second > 59 || offsetHours > 14 || offsetMinutes > 59) return null;
  return {ms: Date.parse(at), date: match[1]!, time: match[2]! + ':' + match[3]! + ':' + (match[4] ?? '00')};
};

const UNIT_MS = {minute: 60_000, hour: 3_600_000} as const;

// The calendar date `count` days or months after a series' first date. A month step keeps the
// first date's day of the month, or takes the month's last day where the month has no such day;
// a series that starts on a month's last day keeps to the last day of each month. So 30 January
// steps to 28 February and then 30 March, and 31 January to 28 February, 31 March and 30 April,
// as month-end reporting is dated.
const calendarStep = (first: string, count: number, unit: 'day' | 'month'): string => {
  const [year, month, day] = first.split('-').map(Number) as [number, number, number];
  if (unit === 'day') return new Date(Date.UTC(year, month - 1, day + count)).toISOString().slice(0, 10);
  // Day 0 of the month after a month is that month's last day.
  const firstMonthEnd = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = new Date(Date.UTC(year, month + count, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + count, day === firstMonthEnd ? last : Math.min(day, last))).toISOString().slice(0, 10);
};

// What keeps a replay's observations from being the series its check reads, or null. A replay of
// times states every instant, in order, each one step after the one before: nothing between its
// first and last observation is left out.
export function seriesIssue(series: ObservationSeries, ats: ReadonlyArray<string | undefined>): string | null {
  if (series.kind === 'cases') return null;
  const {count, unit} = series.every;
  let before: Instant | null = null;
  let first: Instant | null = null;
  for (const [at, stated] of ats.entries()) {
    if (stated === undefined) return 'observation ' + at + ' states no instant';
    const instant = instantOf(stated);
    if (!instant) return 'observation ' + at + ' states ' + JSON.stringify(stated) + ', which is not an instant such as 2026-11-30T09:00-05:00';
    if (before && first) {
      const elapsed = unit === 'minute' || unit === 'hour';
      const expected = elapsed ? '' : calendarStep(first.date, at * count, unit);
      const step = elapsed ? instant.ms - before.ms === count * UNIT_MS[unit] : instant.time === before.time && expected === instant.date;
      if (instant.ms <= before.ms) return 'observation ' + at + ' (' + stated + ') is not after the one before it';
      if (!step) {
        const notStep = 'observation ' + at + ' (' + stated + ') is not ' + count + ' ' + unit + (count === 1 ? '' : 's') + ' after the one before it';
        if (elapsed) return notStep + ', so the replay leaves observations out';
        // A calendar step names the date the series steps to, and why when it keeps to month ends.
        const monthEnd = unit === 'month' && Number(first.date.slice(8)) === new Date(Date.UTC(Number(first.date.slice(0, 4)), Number(first.date.slice(5, 7)), 0)).getUTCDate();
        return notStep + (instant.date > expected ? ', so the replay leaves observations out' : '') + ': the series steps to ' + expected + (instant.time === before.time ? '' : ' at ' + before.time) + ' there'
          + (monthEnd ? '; a series that starts on a month\'s last day keeps to month ends' : '');
      }
    }
    first ??= instant;
    before = instant;
  }
  return null;
}

// The failures a check must fire on, each as the observations it spans: in a replay of times, a
// run of consecutive failures is one incident; in a replay of cases, each failing case is its own.
export function failureRuns(series: ObservationSeries, truths: ReadonlyArray<'failure' | 'variation' | 'normal'>): number[][] {
  const runs: number[][] = [];
  let current: number[] = [];
  for (const [at, truth] of truths.entries()) {
    if (truth === 'failure' && series.kind === 'cases') runs.push([at]);
    else if (truth === 'failure') current.push(at);
    else if (current.length) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length) runs.push(current);
  return runs;
}
