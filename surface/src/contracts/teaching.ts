// The teaching rule of ADR 0013 in one place. The boundary check and the canvas's store both read a
// teaching check through these functions, so they agree on it by construction:
// - what a definition teaches, compared however its lists are ordered;
// - what its agreed examples have shown, and when a classification shows something new;
// - for each taught case, whether it was unseen among the examples and the facts settled, and
//   what keeps it from showing that a colleague classified an unseen case as the definition does.
// - which request a person's answer comes from (answerProblem);
// - how each check reads now, and whether the checks show what the criterion asks (teachingNow,
//   teachingProblem).
// A revision (a definition set with other content, or an example not shown before) is what
// clears a failed teaching check; setting the same definition again, in any order, revises nothing.
// A revision after the last check leaves every check stale, so the job checks again.
import {sameFacts, wordsOf, type Condition, type Comparable, type Facts, type FieldType} from './predicate.ts';
import type {Receipt} from './stream.ts';

// The records a list of receipts cites, each as its source and id.
export const receiptRecords = (receipts: readonly Receipt[]): string[] =>
  receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.sourceId + '\u0000' + receipt.recordId]));

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// JSON with every object's keys in one order, so two values that differ only in key order write
// the same text.
const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, nested: unknown) =>
  (nested && typeof nested === 'object' && !Array.isArray(nested)
    ? Object.fromEntries(Object.entries(nested as Record<string, unknown>).sort(([a], [b]) => byText(a, b)))
    : nested));

// A value a condition compares by equality, as the condition reads it: words as wordsOf reads them.
const equalityValue = (value: Comparable): string => typeof value + ':' + (typeof value === 'string' ? wordsOf(value) : String(value));

// A condition written one way: the parts of all and any in one order, and the values of in and
// not-in as a set read as the condition reads them. Whether a condition holds depends on none of
// these orders.
const canonicalCondition = (condition: Condition): unknown => {
  if ('all' in condition) return {all: condition.all.map((part) => canonicalJson(canonicalCondition(part))).sort(byText)};
  if ('any' in condition) return {any: condition.any.map((part) => canonicalJson(canonicalCondition(part))).sort(byText)};
  if ('not' in condition) return {not: canonicalCondition(condition.not)};
  if ('values' in condition) return {field: condition.field, op: condition.op, values: [...new Set(condition.values.map(equalityValue))].sort(byText)};
  if ('value' in condition) return {field: condition.field, op: condition.op, value: condition.op === 'eq' || condition.op === 'ne' ? equalityValue(condition.value) : condition.value};
  return {field: condition.field, op: condition.op};
};

export interface TaughtContent {
  fields: ReadonlyArray<{field: string}>;
  classes: ReadonlyArray<{classId: string; when?: Condition | undefined}>;
  covers?: ReadonlyArray<{name: string; when: Condition}> | undefined;
}

// What a definition teaches, as one text: its fields by name, its classes by id and its covered
// situations by name, each condition written one way. Classification takes the one class whose
// condition holds, and a field, a class or a situation is named once, so the order a definition
// lists them in teaches nothing: the same definition in another order writes the same text. Any
// other change, a label or a condition included, writes another.
export function taughtContent(definition: TaughtContent): string {
  return canonicalJson({
    fields: [...definition.fields].sort((a, b) => byText(a.field, b.field)),
    classes: [...definition.classes].sort((a, b) => byText(a.classId, b.classId))
      .map((rule) => (rule.when === undefined ? rule : {...rule, when: canonicalCondition(rule.when)})),
    covers: [...(definition.covers ?? [])].sort((a, b) => byText(a.name, b.name))
      .map((situation) => ({...situation, when: canonicalCondition(situation.when)})),
  });
}

// What a definition's agreed examples have shown so far: each classified case, and every record
// the cases cite.
export interface ExamplesShown {
  readonly cases: ReadonlyArray<{caseId: string; classId: string; facts: Facts}>;
  readonly records: readonly string[];
}
export const NO_EXAMPLES: ExamplesShown = {cases: [], records: []};

interface ExampleCase {
  caseId: string;
  classId: string;
  facts: Facts;
}

// Whether a classified case shows something its definition's examples have not: no example before
// it had its id, its class and its facts, the facts compared by value. Classifying a case that
// shows something new revises the examples.
export const showsNewExample = (examples: ExamplesShown, entry: ExampleCase, types: ReadonlyMap<string, FieldType>): boolean =>
  !examples.cases.some((seen) => seen.caseId === entry.caseId && seen.classId === entry.classId && sameFacts(seen.facts, entry.facts, types));

// The examples once a classification's cases are added to them.
export const withExamples = (examples: ExamplesShown, cases: ReadonlyArray<ExampleCase & {receipts: readonly Receipt[]}>): ExamplesShown => ({
  cases: [...examples.cases, ...cases.map((entry) => ({caseId: entry.caseId, classId: entry.classId, facts: entry.facts}))],
  records: [...new Set([...examples.records, ...cases.flatMap((entry) => receiptRecords(entry.receipts))])],
});

// Why no agreed examples stand behind a teaching check.
export const noAgreedExamples = (definitionId: string): string =>
  'no agreed examples of definition ' + definitionId + ' as it stands were classified before its teaching check';

export interface TaughtCaseReading {
  // The case was not among the agreed examples: not one of them, not their facts, and not only
  // their records or the records of the facts settled.
  unseen: boolean;
  // What keeps the case from showing that the colleague classified an unseen case as the
  // definition does; null when nothing does.
  finding: string | null;
}

// A classify request as the job made it: the definition and the case it asks a person about, and
// whether and how the person answered it.
export interface ClassifyRequestRead {
  kind: string;
  definitionId: string | undefined;
  case: {caseId: string; facts: Facts} | undefined;
  answered: boolean;
  answer: string | undefined;
}

// Why a taught case's answer does not show the person's answer to the request it names, or null
// when it does. A person's answer counts for the case the request asked them about, on those facts
// compared by value, once, and as the person gave it. `used` holds the requests earlier teaching
// checks took their answers from.
export function answerProblem(
  entry: {caseId: string; facts: Facts; answer: {classId: string; requestId: string}},
  definitionId: string,
  request: ClassifyRequestRead | undefined,
  used: ReadonlySet<string>,
  types: ReadonlyMap<string, FieldType>,
): string | null {
  const requestId = entry.answer.requestId;
  if (!request || request.kind !== 'classify' || request.definitionId !== definitionId || request.case?.caseId !== entry.caseId || !sameFacts(request.case.facts, entry.facts, types)) {
    return 'case ' + entry.caseId + '\'s answer names request ' + requestId + ', which did not ask a person to classify this case';
  }
  if (used.has(requestId)) return 'the answer to request ' + requestId + ' was already used by an earlier teaching check; one answer shows one check';
  if (!request.answered) return 'request ' + requestId + ' was not answered';
  if (request.answer !== entry.answer.classId) return 'the person answered request ' + requestId + ' with ' + request.answer + ', not ' + entry.answer.classId;
  return null;
}

// A teaching check as it was read: the definition's version and revision count when it was made,
// and what kept it from showing a colleague classifying an unseen case correctly (null: nothing).
export interface TeachingRead {
  version: number;
  revision: number;
  finding: string | null;
}

// How a teaching check reads now. It is superseded when the definition was set again after it, and
// stale when the definition or its examples were revised after it: it no longer reads what a
// colleague is taught. A check that found something stands while nothing was revised after it.
export const teachingNow = (check: TeachingRead, now: {version: number; revision: number}): {superseded: boolean; stale: boolean; stands: boolean} => ({
  superseded: check.version !== now.version,
  stale: check.revision !== now.revision,
  stands: check.finding !== null && check.revision === now.revision,
});

// Why a definition's teaching checks, in order, do not show a colleague classifying unseen cases
// as the definition now teaches them, or null when they do. The latest check must read the
// definition as it stands, with nothing revised after it, and find nothing; and no earlier check
// may have found something with nothing revised between it and the latest. So a revision after the
// last check calls for another check.
export function teachingProblem(definitionId: string, checks: readonly TeachingRead[], now: {version: number; revision: number}): string | null {
  const latest = checks.at(-1);
  if (!latest) return null;
  if (latest.version !== now.version) return 'definition ' + definitionId + ' was set again after its teaching check';
  if (latest.revision !== now.revision) return 'definition ' + definitionId + ' or its examples were revised after its last teaching check, so no check reads them as they stand';
  if (latest.finding) return latest.finding;
  const standing = checks.find((entry) => entry.finding !== null && entry.revision === latest.revision);
  return standing ? 'a teaching check of definition ' + definitionId + ' found that ' + standing.finding + ', and neither the definition nor its examples were revised before the next' : null;
}

// How a teaching check's case reads against the agreed examples and the facts settled so far.
export function readTaughtCase(
  entry: ExampleCase & {receipts: readonly Receipt[]; answer: {classId: string}},
  examples: ExamplesShown,
  factRecords: ReadonlySet<string>,
  types: ReadonlyMap<string, FieldType>,
): TaughtCaseReading {
  if (examples.cases.some((seen) => seen.caseId === entry.caseId)) return {unseen: false, finding: 'case ' + entry.caseId + ' is one of the agreed examples'};
  if (examples.cases.some((seen) => sameFacts(seen.facts, entry.facts, types))) return {unseen: false, finding: 'case ' + entry.caseId + ' has the facts of an agreed example'};
  if (receiptRecords(entry.receipts).every((record) => examples.records.includes(record) || factRecords.has(record))) {
    return {unseen: false, finding: 'every record case ' + entry.caseId + ' cites is among the agreed examples'};
  }
  if (entry.answer.classId !== entry.classId) {
    return {unseen: true, finding: 'the colleague classified case ' + entry.caseId + ' as ' + entry.answer.classId + ', and the definition gives ' + entry.classId};
  }
  return {unseen: true, finding: null};
}
