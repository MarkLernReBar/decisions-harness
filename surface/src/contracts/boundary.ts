// The harness's rules over a whole stream, checked by tests and by the harness itself.
//
// The generation boundary: a generative model writes prose and proposes programs or rules for
// a person to confirm. It never sets a disposition, a number, a cause, a write, a criterion
// result, the job frame or an approved program. Every other operation comes from the producer
// the spec assigns to that work (docs/universal-operator-surface.md, "Where the language model
// is allowed").
//
// The stream rules hold a job to ADR 0009: the frame comes first and once; the program is set
// once and changes only by amendment; a proposal, and every criterion it brings, counts only
// after a person confirms it; nothing happens in a stage before it starts, and a criterion counts
// only when checked after its own stage started; criteria said to come from the library match
// the library; a gate takes one answer and one approval allows one write of exactly the approved
// action; and a job is done only when every criterion was checked met by a producer allowed to
// check it, and the stream's own records agree with each check. A stream without a frame, such as one bridged
// from today's /api/work, can carry work but can never end done: it has no criteria to meet.
import {Op} from './bridge.ts';
import {libraryProgram, type LibraryJob} from './library.ts';
import {recipientsKey, type CarryTake, type HandoffPart, type StageConfig, type StageConfigs} from './stage-config.ts';
import {evaluateConstruction, feeds, sameNumber} from './construction.ts';
import {classify, factsIssues, failureRuns, firings, holds, seriesIssue, type ClassRule, type Condition, type Facts, type FieldType, type ObservationSeries} from './predicate.ts';
import {answerProblem, NO_EXAMPLES, noAgreedExamples, readTaughtCase, showsNewExample, taughtContent, teachingProblem, withExamples, type ExamplesShown} from './teaching.ts';
import {CHECKED_BY, CLASS_FIELD, fieldTypes, jobOf, placeKey, placeWords, type CaseFacts, type CaseStep, type CaseValues, type Control, type Criterion, type DraftSentence, type FieldPlace, type ProducerKind, type ReadValue, type Receipt, type RegionKind, type Stage, type Write} from './stream.ts';

export type RuleId =
  | 'invalid-op'
  | 'generated-judgment'
  | 'wrong-producer'
  | 'frame-order'
  | 'duplicate-definition'
  | 'unknown-reference'
  | 'unconfirmed-proposal'
  | 'unconfirmed-criteria'
  | 'criteria-not-from-library'
  | 'criterion-checker'
  | 'contradicted-by-stream'
  | 'done-without-criteria'
  | 'unbound-write'
  | 'gate-answer-producer'
  | 'gate-answered-twice'
  | 'unsupported-cite'
  | 'handoff-selection'
  | 'carry-matches-source'
  | 'gate-stage';

export interface Violation {
  rule: RuleId;
  index: number;
  op: string;
  message: string;
}

export interface CheckOptions {
  // With the library, every criterion and stage said to come from it is compared with it.
  // Library ids appear in a job as "<job>.<id>", for example "T02.c1".
  library?: readonly LibraryJob[];
  // With the stage configs, a hand-off in a configured stage must carry out a part that stage
  // declares, and a hand-off criterion is met only when every part declared for it was.
  stageConfigs?: StageConfigs;
}

type AnyOp = Op;

// What each operation settles, for the message when a generative model produced it.
const SETTLES: Partial<Record<AnyOp['op'], string>> = {
  'job.framed': 'the job frame',
  'program.set': 'an approved program',
  'program.amended': 'an approved program',
  'stage.started': 'the state of a stage',
  'stage.ended': 'the state of a stage',
  'status': 'the harness status',
  'region.opened': 'the canvas layout',
  'progress': 'a count',
  'rows.resolved': 'a disposition',
  'event.placed': 'a timeline event',
  'divergence.marked': 'a cause',
  'causes.ranked': 'a cause',
  'figure.settled': 'a number',
  'reconciliation.settled': 'a number',
  'scenario.set': 'a number',
  'scenario.changed': 'a change only a person makes',
  'scenario.recalculated': 'a number',
  'definition.set': 'a definition',
  'cases.classified': 'a classification',
  'teaching.checked': 'a teaching check',
  'check.set': 'a monitor check',
  'check.replayed': 'what a check fires on',
  'facts.settled': 'a fact',
  'claims.checked': 'whether a claim is supported',
  'controls.offered': 'a steering control',
  'controls.applied': 'a steering control',
  'gate.requested': 'a write',
  'gate.answered': 'a write',
  'write.applied': 'a write',
  'readback.checked': 'a write',
  'criterion.checked': 'a criterion result',
  'input.requested': 'what the job waits for',
  'fields.recorded': 'a recorded value',
  'handoff.prepared': 'a hand-off',
  'stage.carried': 'what a stage took from an earlier stage',
  'criteria.confirmed': 'a confirmation that only a person can give',
  'program.confirmed': 'a confirmation that only a person can give',
  'job.ended': 'a criterion result',
  'result.ready': 'a result with values and dispositions',
};

// Who may produce each operation, besides a generative model's proposals and prose. Four
// operations have their own rule and message instead: the confirmations, a gate's answer and
// a criterion's check.
const PRODUCED_BY: Record<AnyOp['op'], readonly ProducerKind[]> = {
  'job.framed': ['extraction', 'code'],
  'criteria.confirmed': ['operator'],
  'program.set': ['decision', 'code'],
  'program.amended': ['decision', 'code'],
  'program.confirmed': ['operator'],
  'stage.started': ['code'],
  'stage.carried': ['code'],
  'status': ['code'],
  'region.opened': ['code'],
  'progress': ['code'],
  'rows.resolved': ['decision', 'code'],
  'event.placed': ['extraction', 'code'],
  'divergence.marked': ['decision', 'code'],
  'causes.ranked': ['decision', 'code'],
  'figure.settled': ['code'],
  // A decision model may classify the differences; their amounts recompute either way.
  'reconciliation.settled': ['code', 'decision'],
  'scenario.set': ['code'],
  'scenario.changed': ['operator'],
  'scenario.recalculated': ['code'],
  // A definition and a check are read from the material or built by code from the records;
  // code recomputes every class and firing from them (ADR 0013).
  'definition.set': ['code', 'extraction'],
  'cases.classified': ['code'],
  // A decision model may read the class a later case was answered with out of the records.
  'teaching.checked': ['code', 'decision'],
  'check.set': ['code', 'extraction'],
  'check.replayed': ['code'],
  'facts.settled': ['code', 'decision', 'extraction'],
  // A draft is prose; a generative model may write it as well (generativeAllowed).
  'draft.written': ['code', 'extraction'],
  'claims.checked': ['decision'],
  'narrative.delta': ['code'],
  'narrative.done': ['code'],
  'controls.offered': ['code'],
  'controls.applied': ['code'],
  'gate.requested': ['code'],
  'gate.answered': ['operator'],
  'write.applied': ['code'],
  'readback.checked': ['code'],
  'criterion.checked': ['code', 'decision', 'operator'],
  'input.requested': ['code'],
  'fields.recorded': ['code', 'decision', 'extraction', 'operator'],
  'handoff.prepared': ['code'],
  'stage.ended': ['code', 'operator'],
  'job.ended': ['code', 'operator'],
  'result.ready': ['code', 'decision'],
  'skill.proposed': ['operator', 'code'],
};
const OWN_RULE = new Set<string>(['criteria.confirmed', 'program.confirmed', 'gate.answered', 'criterion.checked']);

// What a generative model may produce: prose, and proposals a person must confirm.
function generativeAllowed(op: AnyOp): boolean {
  switch (op.op) {
    case 'narrative.delta':
    case 'narrative.done':
    case 'skill.proposed':
    // A draft is prose for its audience. Its numbers are held to the facts it cites, and a
    // decision model checks its claims against them (claims-receipted).
    case 'draft.written':
      return true;
    case 'program.set':
      return op.program.source === 'proposed';
    case 'program.amended':
      return op.source === 'proposed';
    default:
      return false;
  }
}

const sameJson = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a).filter(([, value]) => value !== undefined);
  const right = Object.entries(b).filter(([, value]) => value !== undefined);
  if (left.length !== right.length) return false;
  return left.every(([key, value]) => sameJson(value, (b as Record<string, unknown>)[key]));
};

interface CriterionState {
  criterion: Criterion;
  // A drafted or operator-stated criterion needs criteria.confirmed; one brought by a proposal
  // counts only once that proposal is confirmed, whatever it calls its own source.
  confirmation: {kind: 'none'} | {kind: 'criteria'} | {kind: 'proposal'; proposal: string};
}

// One part of a comparison between values read and what a gate declared: null when it holds;
// otherwise what failed, and whether a value contradicts the gate (a write that reads
// otherwise, a control that changed, a place changed outside the write set) or the values
// leave it unproved (something not read, no change log, no controls declared).
type ReadPart = {reason: string; contradicts: boolean} | null;
interface ReadComparison {
  writes: ReadPart;
  controls: ReadPart;
  outside: ReadPart;
}

interface GateState {
  gateId: string;
  stageId: string;
  digest: string;
  // What the approved action does: write records, apply a connector, publish, set a schedule.
  actionKind: string;
  // The write set by place, and the controls declared before the approval (none: empty).
  writes: Map<string, Write>;
  controls: Map<string, Control>;
  // What the replay claimed, and its values compared with the preview (null: it carried none).
  replayClaimed: boolean;
  replay: ReadComparison | null;
  answer: 'approved' | 'declined' | null;
  // Writes recorded at this gate, and how many of them its one approval allowed.
  applied: number;
  allowed: number;
  // Whether a readback came, what it claimed, and its values compared with the gate.
  readBack: boolean;
  readbackClaimed: boolean;
  readback: ReadComparison | null;
}

const showValue = (value: unknown): string => JSON.stringify(value);

// Values read at the destination, or in a replay on a copy of it, against what the gate
// declared: each write's new value, each control's value before, and nothing changed outside
// the write set. A contradiction is reported before anything merely unproved.
function compareRead(gate: GateState, read: readonly ReadValue[], changed: readonly FieldPlace[] | undefined, where: 'the replay' | 'the readback'): ReadComparison {
  const values = new Map(read.map((value) => [placeKey(value), value.value]));
  const first = (parts: ReadPart[]): ReadPart => parts.find((part) => part?.contradicts) ?? parts.find((part) => part !== null) ?? null;
  const writes = first([...gate.writes.values()].map((write): ReadPart => {
    const key = placeKey(write);
    if (!values.has(key)) return {reason: where + ' did not read ' + placeWords(write), contradicts: false};
    const value = values.get(key);
    return value === write.after ? null : {
      reason: where + ' reads ' + placeWords(write) + ' as ' + showValue(value) + ' where the write set has ' + showValue(write.after),
      contradicts: true,
    };
  }));
  const controls = gate.controls.size === 0
    ? {reason: 'gate ' + gate.gateId + ' declared no controls before the write', contradicts: false}
    : first([...gate.controls.values()].map((control): ReadPart => {
      const key = placeKey(control);
      if (!values.has(key)) return {reason: where + ' did not read control ' + placeWords(control), contradicts: false};
      const value = values.get(key);
      return value === control.value ? null : {
        reason: 'control ' + placeWords(control) + ' was ' + showValue(control.value) + ' and ' + where + ' reads ' + showValue(value),
        contradicts: true,
      };
    }));
  // The change log is evidence of what else changed only if it shows the writes themselves
  // (review M1); then nothing it shows may lie outside the write set.
  const logged = new Set((changed ?? []).map(placeKey));
  const outside = changed === undefined
    ? {reason: where + ' did not say what the write changed', contradicts: false}
    : first([
      ...[...gate.writes.values()].map((write): ReadPart => logged.has(placeKey(write)) ? null : {
        reason: where + '\'s change log does not show the write at ' + placeWords(write) + ', so it cannot show what else changed',
        contradicts: true,
      }),
      ...changed.map((place): ReadPart => gate.writes.has(placeKey(place)) ? null : {
        reason: where + ' shows ' + placeWords(place) + ' changed, outside the write set',
        contradicts: true,
      }),
    ]);
  return {writes, controls, outside};
}

// A replay agrees with its preview when it wrote the previewed values, changed nothing else
// and, where the gate declared controls, left them as they were.
const replayPart = (gate: GateState): ReadPart => {
  if (gate.replay === null) return {reason: 'the replay at gate ' + gate.gateId + ' carries no values to compare with the preview', contradicts: false};
  const {writes, controls, outside} = gate.replay;
  const parts = gate.controls.size ? [writes, outside, controls] : [writes, outside];
  return parts.find((part) => part?.contradicts) ?? parts.find((part) => part !== null) ?? null;
};

// A scenario as the stream set it, and every change a person made to one of its inputs
// (ADR 0012). A recalculation is held to the construction evaluated from the inputs as they stood
// just after its change.
interface ScenarioChange {
  changeId: string;
  stepId: string;
  byOperator: boolean;
  // Whether the change gave the input a value it did not have.
  moved: boolean;
  leaves: ReadonlyMap<string, {baseline: number; scenario: number}>;
  recalculated: 'no' | 'recomputes' | 'contradicted';
}
interface ScenarioState {
  stageId: string;
  steps: readonly CaseStep[];
  // The steps its series show.
  shown: ReadonlySet<string>;
  // The value of each input and constant now, in each case.
  leaves: Map<string, {baseline: number; scenario: number}>;
  changes: Map<string, ScenarioChange>;
}

// What a recalculation shows that its scenario's construction does not bear out: every step, in
// both cases, recomputed from the inputs as they stood just after the change.
function recalculationProblem(scenario: ScenarioState, change: ScenarioChange, shown: readonly CaseValues[]): string | null {
  const values = new Map(shown.map((step) => [step.stepId, step]));
  const own = new Set(scenario.steps.map((step) => step.stepId));
  const missing = scenario.steps.filter((step) => !values.has(step.stepId)).map((step) => step.stepId);
  if (missing.length) return 'leaves out step ' + missing.slice(0, 5).join(', ');
  const extra = shown.filter((step) => !own.has(step.stepId)).map((step) => step.stepId);
  if (extra.length) return 'shows step ' + extra.slice(0, 5).join(', ') + ', which the scenario does not have';
  for (const value of ['baseline', 'scenario'] as const) {
    const expected = evaluateConstruction(scenario.steps, (step) => change.leaves.get(step.stepId)![value]);
    if ('error' in expected) return 'cannot be recomputed in the ' + value + ': ' + expected.error;
    for (const step of scenario.steps) {
      const stated = values.get(step.stepId)![value];
      const computed = expected.get(step.stepId)!;
      if (!sameNumber(stated, computed)) return 'shows step ' + step.stepId + ' as ' + stated + ' in the ' + value + ', but it recomputes to ' + computed;
    }
  }
  return null;
}

// A definition or a check as last set, with its version: set again under the same id, it is a
// new version, and what was classified, taught or replayed against an earlier one no longer
// shows it (ADR 0013).
interface DefinitionState {
  version: number;
  types: ReadonlyMap<string, FieldType>;
  classes: readonly ClassRule[];
  classIds: ReadonlySet<string>;
  // The situations the job says its cases must cover, beside the classes.
  covers: ReadonlyArray<{name: string; when: Condition}>;
}
interface CheckState {
  version: number;
  stageId: string | undefined;
  fires: Condition;
  persistence: number;
  series: ObservationSeries;
  types: ReadonlyMap<string, FieldType>;
}
interface ReplayState {
  checkId: string;
  version: number;
  stageId: string | undefined;
  observations: ReadonlyArray<{key: string; truth: 'failure' | 'variation' | 'normal'; fired: boolean}>;
}
// A classified case as the cover rule reads it: its id, its class, its facts and the records it
// cites. The id lets a carried define stage hold each carried case to being classified once.
interface ShownCase {
  caseId: string;
  classId: string;
  facts: Facts;
  records: readonly string[];
}
interface DraftState {
  version: number;
  stageId: string | undefined;
  title: string;
  audience: readonly string[];
  sentences: readonly DraftSentence[];
  // The claims check of this version, sentence by sentence, once a decision has made it.
  claims: ReadonlyArray<{supported: boolean}> | null;
}

// What is wrong with a case as a definition reads it: its facts against the definition's
// fields, and the class it is given against the class the definition gives it.
function caseProblem(definition: DefinitionState, entry: {caseId: string; facts: Facts; classId: string}): string | null {
  const issues = factsIssues(entry.facts, definition.types);
  if (issues.length) return 'case ' + entry.caseId + ' ' + issues[0];
  const result = classify(definition.classes, entry.facts);
  if (result.kind === 'ambiguous') return 'case ' + entry.caseId + ' meets the conditions of ' + result.classIds.join(' and ') + ', so the definition does not say which it is';
  if (result.kind === 'unclassified') return 'case ' + entry.caseId + ' meets no class\'s condition, and no class takes the rest';
  if (result.classId !== entry.classId) return 'case ' + entry.caseId + ' is given class ' + entry.classId + ', but the definition gives it ' + result.classId;
  return null;
}

// The records receipts name, as "<source>\u0000<record>"; a receipt that names no record names
// none.
const recordsOf = (receipts: readonly Receipt[]): string[] => receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.sourceId + '\u0000' + receipt.recordId]));

// The numbers a text states, each as its value written out in full (ADR 0013). The runtime holds
// what it drafts to this one reading, and the checker holds a draft to it.
// - A value is its digits without separators: "48,000" is 48000, "12.50" is 12.5, "007" is 7.
// - A sign is part of it: "-30%" states -30. A hyphen inside a word or between two numbers is not
//   a sign, so "COVID-19" states 19 and "10-20" states 10 and 20.
// - A multiplier scales it: "30k" and "30 thousand" are 30000, "$1.2M" and "1.2 million" are
//   1200000, and "3bn" and "3 billion" are 3000000000. A lowercase "m" is a million, and a
//   lowercase "b" a billion, only after a currency sign: "30m" may be minutes, and "5b" an item.
// - An ordinal is its number: "30th" is 30.
// - A date states its year, month and day: 2026-10-07 states 2026, 10 and 7. A month's name beside
//   a number states the month too, so "14 November 2026" and "Nov 14" state 11.
// Units are not read: "30%" and "30 hours" both state 30, and what a number counts is the claims
// check's reading. Values are compared as written out, so two different 20-digit numbers stay two.
const MONTHS: Readonly<Record<string, number>> = {
  January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12,
  Jan: 1, Feb: 2, Mar: 3, Apr: 4, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Sept: 9, Oct: 10, Nov: 11, Dec: 12,
};
const MONTH_BESIDE_NUMBER = new RegExp('(?<=\\d(?:st|nd|rd|th)?[ \\u00a0]+)(' + Object.keys(MONTHS).join('|') + ')\\b|\\b(' + Object.keys(MONTHS).join('|') + ')\\.?(?=[ \\u00a0]+\\d)', 'g');
const ISO_DATE = /(?<![\p{L}\p{N}])(\d{4})-(\d{2})-(\d{2})(?![\p{L}\p{N}])/gu;
// A multiplier follows the number, or one space after it: "bn" anywhere, as the word "billion"
// does, and any other letter only after a currency sign, so "$3 bn" and "$1.5 m" scale and
// "building 2 B" does not.
const NUMBER = /([-−])?([$€£¥])?(\d{1,3}(?:,\d{3})+(?![\d,])|\d+)(?:\.(\d+))?(?:(st|nd|rd|th|[kK]|MM|M|[bB]n|B|m|b)(?!\p{L})|[  ]([bB]n|[kK]|MM|M|B|m|b)(?!\p{L}))?(?:[  ]+(thousand|million|billion)\b)?/gu;
const SCALE: Readonly<Record<string, number>> = {k: 3, K: 3, thousand: 3, M: 6, MM: 6, m: 6, million: 6, bn: 9, Bn: 9, B: 9, b: 9, billion: 9};

// A value written out: digits with the decimal point moved by the multiplier's power of ten, no
// leading or trailing zeros, and a sign only when it is not zero.
const writtenOut = (negative: boolean, whole: string, fraction: string, power: number): string => {
  const digits = whole + fraction;
  const point = whole.length + power;
  const integer = (point >= digits.length ? digits + '0'.repeat(point - digits.length) : digits.slice(0, point)).replace(/^0+(?=\d)/, '');
  const decimals = point >= digits.length ? '' : digits.slice(point).replace(/0+$/, '');
  const value = decimals ? integer + '.' + decimals : integer;
  return negative && /[1-9]/.test(value) ? '-' + value : value;
};

export const numberTokens = (text: string): string[] => {
  const found: Array<{at: number; token: string}> = [];
  // Dates first, so their hyphens are not read as signs; then the text without them.
  const rest = text.replace(ISO_DATE, (date: string, year: string, month: string, day: string, at: number) => {
    found.push({at, token: writtenOut(false, year, '', 0)}, {at: at + 5, token: writtenOut(false, month, '', 0)}, {at: at + 8, token: writtenOut(false, day, '', 0)});
    return ' '.repeat(date.length);
  });
  for (const match of rest.matchAll(MONTH_BESIDE_NUMBER)) found.push({at: match.index, token: String(MONTHS[match[1] ?? match[2]!])});
  for (const match of rest.matchAll(NUMBER)) {
    const [, minus, currency, whole, fraction, suffix, spaced, word] = match;
    const before = match.index === 0 ? '' : rest[match.index - 1]!;
    // A minus is a sign where it starts the number, not where it joins a word or another number.
    const negative = minus !== undefined && !/[\p{L}\p{N}]/u.test(before);
    const afterSpace = spaced !== undefined && (currency !== undefined || spaced === 'bn' || spaced === 'Bn') ? spaced : undefined;
    const multiplier = word ?? afterSpace ?? ((suffix === 'm' || suffix === 'b') && currency === undefined ? undefined : suffix);
    const power = multiplier !== undefined && multiplier in SCALE ? SCALE[multiplier]! : 0;
    found.push({at: match.index + (minus !== undefined && !negative ? 1 : 0), token: writtenOut(negative, whole!.replace(/,/g, ''), fraction ?? '', power)});
  }
  return found.sort((a, b) => a.at - b.at).map((entry) => entry.token);
};

interface LedgerState {
  stageId: string | undefined;
  total: number;
  tally: ReadonlyArray<{outcome: string | null; count: number}> | null;
  // The outcome labels the ledger declares, when it declares them.
  outcomes: ReadonlySet<string> | null;
  // The key each declared slot gives the record at its index.
  slots: ReadonlyMap<number, string>;
}

// Whether prose names an id: the id stands on its own, not inside a longer id. A full stop or
// a colon after it ends a sentence or a label, so either may follow. The runtime uses it to cite
// only what its prose names, so the producer and the rule agree by construction.
export const namesId = (text: string, id: string): boolean => {
  const inId = /[A-Za-z0-9_-]/;
  for (let at = text.indexOf(id); at !== -1; at = text.indexOf(id, at + 1)) {
    const before = at === 0 ? '' : text[at - 1]!;
    const after = text[at + id.length] ?? '';
    if (!inId.test(before) && !(after && inId.test(after))) return true;
  }
  return false;
};

// ------------------------------------------------------------------- carried parts (ADR 0015)

type ScalarValue = string | number | boolean | null;
interface CarriedItem {itemId: string; value?: ScalarValue; receipts: readonly Receipt[]}

const receiptKey = (receipt: Receipt): string =>
  [receipt.sourceId, receipt.recordId ?? '', receipt.excerpt ?? '', receipt.field ?? ''].join('\u0000');
const sameReceipts = (left: readonly Receipt[], right: readonly Receipt[]): boolean => {
  if (left.length !== right.length) return false;
  const a = left.map(receiptKey).sort();
  const b = right.map(receiptKey).sort();
  return a.every((key, index) => key === b[index]);
};

// The records a cause cites, one item per record, with that cause's own receipts for it.
const causeItems = (receipts: readonly Receipt[]): CarriedItem[] => {
  const byRecord = new Map<string, Receipt[]>();
  for (const receipt of receipts) {
    if (receipt.recordId === undefined) continue;
    const list = byRecord.get(receipt.recordId) ?? [];
    list.push(receipt);
    byRecord.set(receipt.recordId, list);
  }
  return [...byRecord].map(([recordId, own]) => ({itemId: recordId, receipts: own}));
};

// The selection a take makes of one stage's own operations. A row resolved again at its index
// replaces itself, a case classified again takes the latest class, and a figure settled again
// under its key replaces the earlier one.
export function carrySelection(ops: readonly AnyOp[], take: CarryTake): CarriedItem[] {
  switch (take.kind) {
    case 'rows': {
      const rows = new Map<string, {key?: string; disposition?: string; receipts: readonly Receipt[]}>();
      for (const op of ops) {
        if (op.op !== 'rows.resolved') continue;
        for (const row of op.rows) rows.set(op.regionId + '\u0000' + String(row.index ?? row.key ?? ''), {key: row.key, disposition: row.disposition, receipts: row.receipts ?? []});
      }
      const items: CarriedItem[] = [];
      for (const row of rows.values()) {
        if (row.key === undefined || row.disposition === undefined || !take.dispositions.includes(row.disposition)) continue;
        items.push({itemId: row.key, value: row.disposition, receipts: row.receipts});
      }
      return items;
    }
    case 'cases': {
      const cases = new Map<string, {classId: string; receipts: readonly Receipt[]}>();
      for (const op of ops) {
        if (op.op !== 'cases.classified') continue;
        for (const entry of op.cases) cases.set(entry.caseId, {classId: entry.classId, receipts: entry.receipts});
      }
      const items: CarriedItem[] = [];
      for (const [caseId, entry] of cases) {
        if (!take.classes.includes(entry.classId)) continue;
        items.push({itemId: caseId, value: entry.classId, receipts: entry.receipts});
      }
      return items;
    }
    case 'cause': {
      let top: {receipts: readonly Receipt[]} | null = null;
      for (const op of ops) if (op.op === 'causes.ranked') top = op.causes[0] ?? null;
      return top ? causeItems(top.receipts) : [];
    }
    case 'figures': {
      const figures = new Map<string, {value: number; receipts: Receipt[]}>();
      for (const op of ops) {
        if (op.op !== 'figure.settled') continue;
        figures.set(op.key, {value: op.value, receipts: op.construction.flatMap((step) => step.receipts)});
      }
      const items: CarriedItem[] = [];
      for (const key of take.keys) {
        const figure = figures.get(key);
        if (figure) items.push({itemId: key, value: figure.value, receipts: figure.receipts});
      }
      return items;
    }
    case 'steps': {
      const items: CarriedItem[] = [];
      for (const op of ops) {
        if (op.op !== 'scenario.set') continue;
        for (const step of op.steps) {
          if (!take.stepIds.includes(step.stepId)) continue;
          items.push({itemId: step.stepId, value: step.baseline, receipts: step.receipts});
        }
      }
      return items;
    }
    case 'writes': {
      const items: CarriedItem[] = [];
      for (const op of ops) {
        if (op.op !== 'gate.requested') continue;
        const back = ops.find((other) => other.op === 'readback.checked' && other.gateId === op.gateId && other.matches);
        if (!back) continue;
        for (const write of op.preview.writes) items.push({itemId: write.object + ':' + write.recordId + ':' + write.field, value: write.after, receipts: []});
      }
      return items;
    }
    case 'readback': {
      // Every place the source stage's last readback checked — write places and control places
      // alike, matching or not (ADR 0015). The last one is the stage's last gate that has a
      // readback: the gate the operator answered last.
      const back = ops.filter((op) => op.op === 'readback.checked').at(-1);
      return (back?.read ?? []).map((value) => ({
        itemId: value.object + ':' + value.recordId + ':' + value.field,
        value: value.value,
        receipts: [],
      }));
    }
  }
}

// The rule gate-stage (ADR 0016): when a change policy's gate is in a later stage than its own, the
// gate is requested and written in that stage, and only after every criterion of the stages from
// the policy's stage up to the gate stage was last checked met. A stream that gates earlier, or
// gates over an unmet criterion, retires what the users were to be told about first.
function gateStageViolations(input: readonly unknown[], options: CheckOptions): Violation[] {
  const violations: Violation[] = [];
  if (!options.stageConfigs) return violations;
  const parsed: {index: number; op: AnyOp}[] = [];
  input.forEach((raw, index) => {
    const result = Op.safeParse(raw);
    if (result.success) parsed.push({index, op: result.data});
  });
  const program = parsed.map((entry) => entry.op).filter((op): op is Extract<AnyOp, {op: 'program.set'}> => op.op === 'program.set').at(-1);
  const started = new Map<string, {from: number; to: number}>();
  let open: {from: number; to: number} | null = null;
  for (const {index, op} of parsed) {
    if (op.op === 'stage.started') {
      if (open) open.to = index;
      open = {from: index, to: Number.MAX_SAFE_INTEGER};
      started.set(op.stageId, open);
    } else if (op.op === 'job.ended' && open) {
      open.to = index;
      open = null;
    }
  }
  const stageOf = (index: number): string | undefined => [...started.entries()].find(([, span]) => index >= span.from && index < span.to)?.[0];
  const number = (stageId: string): number => Number(stageId.slice(stageId.indexOf('.') + 1).replace(/^s/, ''));
  for (const [job, stagesOfJob] of Object.entries(options.stageConfigs)) {
    for (const [local, config] of Object.entries(stagesOfJob)) {
      const policy = config.change;
      const gateLocal = policy && 'gate' in policy ? policy.gate : undefined;
      if (!policy || gateLocal === undefined || gateLocal === local) continue;
      const policyStage = job + '.' + local;
      const gateStage = job + '.' + gateLocal;
      if (!started.has(policyStage)) continue;
      const checkedMet = new Map<string, boolean>();
      const before = (stageId: string) => number(stageId) >= number(policyStage) && number(stageId) < number(gateStage);
      const owed = (program?.program.stages ?? []).filter((stage) => before(stage.stageId)).flatMap((stage) => stage.checks);
      for (const {index, op} of parsed) {
        if (op.op === 'criterion.checked') checkedMet.set(op.criterionId, op.met);
        if (op.op === 'gate.requested' && op.stageId.startsWith(job + '.')) {
          if (op.stageId !== gateStage) {
            violations.push({rule: 'gate-stage', index, op: op.op, message: 'Gate ' + op.gateId + ' is requested in ' + op.stageId + '; the policy at ' + policyStage + ' gates at ' + gateStage + '.'});
          }
          const unmet = owed.filter((id) => checkedMet.get(id) !== true);
          if (unmet.length) {
            violations.push({rule: 'gate-stage', index, op: op.op, message: 'Gate ' + op.gateId + ' is requested before ' + unmet.join(', ') + ' was checked met; the gate waits on the criteria of ' + policyStage + ' up to ' + gateStage + '.'});
          }
        } else if (op.op === 'write.applied') {
          const at = stageOf(index);
          if (at !== undefined && at.startsWith(job + '.') && at !== gateStage) {
            violations.push({rule: 'gate-stage', index, op: op.op, message: 'A write is applied in ' + at + '; the policy at ' + policyStage + ' gates at ' + gateStage + '.'});
          }
        }
      }
    }
  }
  return violations;
}

// The rule carry-matches-source (ADR 0015, section 2): every part a stage declares is carried
// once, from the source stage that ran and ended first, holding exactly that stage's selection;
// and a change stage writes only the records its carried targets cite.
function carryViolations(input: readonly unknown[], options: CheckOptions): Violation[] {
  const violations: Violation[] = [];
  const flag = (index: number, op: string, message: string) => violations.push({rule: 'carry-matches-source', index, op, message});
  // Only operations that parse are read; an invalid one is the checker's own finding.
  const parsed: {index: number; op: AnyOp}[] = [];
  input.forEach((raw, index) => {
    const result = Op.safeParse(raw);
    if (result.success) parsed.push({index, op: result.data});
  });

  // The span of each stage: its stage.started up to the next stage.started or job.ended.
  const spans = new Map<string, {from: number; to: number}>();
  const endedAt = new Map<string, number>();
  let open: {stageId: string; from: number; to: number} | null = null;
  for (const {index, op} of parsed) {
    if (op.op === 'stage.started') {
      if (open) open.to = index;
      open = {stageId: op.stageId, from: index, to: Number.MAX_SAFE_INTEGER};
      spans.set(op.stageId, open);
    } else if (op.op === 'stage.ended') {
      endedAt.set(op.stageId, index);
    } else if (op.op === 'job.ended' && open) {
      open.to = index;
      open = null;
    }
  }

  const opsOf = (stageId: string): AnyOp[] => {
    const span = spans.get(stageId);
    return span ? parsed.filter((entry) => entry.index >= span.from && entry.index < span.to).map((entry) => entry.op) : [];
  };
  const configOf = (stageId: string): StageConfig | null => {
    const match = /^([TNMAE]\d{2})\.(s\d+)$/.exec(stageId);
    const config = match && options.stageConfigs ? options.stageConfigs[match[1]!]?.[match[2]!] : undefined;
    return config ?? null;
  };

  // Every part a stage carried, by the stage's span. One op per part, never two.
  const carried = new Map<string, Map<string, {index: number; op: Extract<AnyOp, {op: 'stage.carried'}>}>>();
  for (const {index, op} of parsed) {
    if (op.op !== 'stage.carried') continue;
    const span = spans.get(op.stageId);
    if (!span || index < span.from || index >= span.to) {
      flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + op.as + ' outside its own stage; a stage carries after it starts.');
      continue;
    }
    // Its place (ADR 0015): after the stage's stage.started and before its first region.opened.
    const firstRegion = parsed.find((entry) => entry.index > span.from && entry.index < span.to && entry.op.op === 'region.opened');
    if (firstRegion && index >= firstRegion.index) {
      flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + op.as + ' after its first region opened; a stage carries before anything it shows.');
      continue;
    }
    const source = spans.get(op.from);
    const ended = endedAt.get(op.from);
    if (!source) {
      flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + op.as + ' from ' + op.from + ', which is not a stage of this job.');
      continue;
    }
    if (ended === undefined || ended > index) {
      flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + op.as + ' from ' + op.from + ', which had not ended.');
      continue;
    }
    if (jobOf(op.from) !== jobOf(op.stageId)) {
      flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + op.as + ' from ' + op.from + ', a stage of another job.');
      continue;
    }
    const parts = carried.get(op.stageId) ?? new Map<string, {index: number; op: Extract<AnyOp, {op: 'stage.carried'}>}>();
    carried.set(op.stageId, parts);
    if (parts.has(op.as)) {
      flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + op.as + ' twice; a part is carried once.');
      continue;
    }
    parts.set(op.as, {index, op});
    // The items equal the selection the op's own take makes of the source stage's operations: the
    // same ids and values, and every item's receipts are the source's own. A cause take names one
    // object and a stream does not say which object a record is, so it is held to a subset (the
    // acceptance holds the exact selection); every other take is held to the exact selection.
    const expected = carrySelection(opsOf(op.from), op.take);
    for (const item of op.items) {
      const want = expected.find((candidate) => candidate.itemId === item.itemId);
      if (!want) {
        flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + item.itemId + ' as ' + op.as + ', which ' + op.from + ' did not settle.');
        continue;
      }
      if (want.value !== item.value) {
        flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + item.itemId + ' as ' + JSON.stringify(item.value) + ', and ' + op.from + ' settled it as ' + JSON.stringify(want.value) + '.');
      }
      if (!sameReceipts(want.receipts, item.receipts)) {
        flag(index, op.op, 'Stage ' + op.stageId + ' carried ' + item.itemId + ' with receipts that are not ' + op.from + '\'s own.');
      }
    }
    if (op.take.kind !== 'cause') {
      for (const want of expected) {
        if (!op.items.some((item) => item.itemId === want.itemId)) {
          flag(index, op.op, 'Stage ' + op.stageId + ' left ' + want.itemId + ' out of part ' + op.as + ', which ' + op.from + ' settled.');
        }
      }
    }
  }

  const cites = (item: {receipts: readonly Receipt[]}): string[] =>
    [...new Set(item.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId])))];
  // What a take selects, in words, for the message when the config's take is not the op's.
  const describeTake = (take: CarryTake): string => {
    switch (take.kind) {
      case 'rows': return 'rows with disposition ' + take.dispositions.join(' or ');
      case 'cases': return 'cases of class ' + take.classes.join(' or ');
      case 'cause': return 'cause records of object ' + take.object;
      case 'figures': return 'figures ' + take.keys.join(' or ');
      case 'steps': return 'steps ' + take.stepIds.join(' or ');
      case 'writes': return 'confirmed writes';
      case 'readback': return 'the places its last readback read';
    }
  };

  for (const [stageId, span] of spans) {
    const parts = carried.get(stageId) ?? new Map<string, {index: number; op: Extract<AnyOp, {op: 'stage.carried'}>}>();
    const config = configOf(stageId);
    const targets = parts.get('targets');
    const controls = parts.get('controls');
    const gates = opsOf(stageId).filter((op): op is Extract<AnyOp, {op: 'gate.requested'}> => op.op === 'gate.requested');
    // What the change writes stays inside the carried targets, whatever the config says. Every
    // gate the stage asks for is held to them, not only the first: a stage that previews, changes
    // its plan and previews again writes at both.
    const change = config?.change;
    // The objects the carried targets write: the member's own, and the related objects the
    // policy declares (ADR 0015, "a change may write a member's related records").
    const writeObjects = change && 'targets' in change
      ? [change.targets.object, ...(change.targets.related ?? []).map((entry) => entry.object)]
      : undefined;
    if (targets) {
      const held = new Map<string, string[]>();
      for (const item of targets.op.items) held.set(item.itemId, cites(item));
      for (const gate of gates) {
        for (const write of gate.preview.writes) {
          if (writeObjects !== undefined && !writeObjects.includes(write.object)) {
            flag(targets.index, 'gate.requested', 'Gate ' + gate.gateId + ' writes ' + placeWords(write) + ', which is not a ' + writeObjects.join(' or ') + ' place; the carried targets write those objects.');
          }
          if (![...held.values()].some((records) => records.includes(write.recordId))) {
            flag(targets.index, 'gate.requested', 'Gate ' + gate.gateId + ' writes ' + placeWords(write) + ', which no carried target cites.');
          }
        }
      }
      // Each target's writes fall on one record, and every target has at least one write, at
      // every gate (ADR 0015): each gate's preview is the whole change, so an earlier gate that
      // spreads one target over two records is refused as surely as a later one.
      for (const gate of gates) {
        for (const [itemId, records] of held) {
          const touched = new Set(gate.preview.writes.filter((write) => records.includes(write.recordId)).map((write) => write.recordId));
          if (touched.size > 1) {
            flag(targets.index, targets.op.op, 'Gate ' + gate.gateId + ' writes carried target ' + itemId + ' on ' + touched.size + ' records; a target is one record.');
          } else if (!touched.size) {
            flag(targets.index, targets.op.op, 'Gate ' + gate.gateId + ' leaves carried target ' + itemId + ' with no write.');
          }
        }
      }
    }
    // The controls are held at every gate whether or not the targets were carried.
    if (controls) {
      for (const gate of gates) {
        const watched = new Set((gate.controls ?? []).map((control) => control.recordId));
        for (const item of controls.op.items) {
          if (!cites(item).some((recordId) => watched.has(recordId))) {
            flag(controls.index, controls.op.op, 'Carried control ' + item.itemId + ' is not among gate ' + gate.gateId + '\'s controls.');
          }
        }
      }
    }
    if (!config) continue;
    // Given the configs, every part the stage declares is carried exactly once, with its from and
    // its take (ADR 0015, "the op names its take").
    const declared = config.carry ?? [];
    for (const part of declared) {
      const entry = parts.get(part.as);
      // The config names the source stage locally (s1); the stream names it with its job.
      const sourceStage = jobOf(stageId) + '.' + part.from;
      if (!entry) {
        flag(span.from, 'stage.carried', 'Stage ' + stageId + ' declares part ' + part.as + ' and never carried it.');
        continue;
      }
      if (entry.op.from !== sourceStage) {
        flag(entry.index, entry.op.op, 'Stage ' + stageId + ' carried ' + part.as + ' from ' + entry.op.from + ', which its configuration does not declare; it takes it from ' + sourceStage + '.');
      }
      if (!sameJson(entry.op.take, part.take)) {
        flag(entry.index, entry.op.op, 'Stage ' + stageId + ' carried ' + part.as + ' taking ' + describeTake(entry.op.take) + ', which its configuration does not declare; it takes ' + describeTake(part.take) + '.');
      }
    }
    // No op carries a part the stage's config does not declare.
    for (const [as, entry] of parts) {
      if (!declared.some((part) => part.as === as)) {
        flag(entry.index, entry.op.op, 'Stage ' + stageId + ' carried ' + as + ', which its configuration does not declare.');
      }
    }
  }
  return violations;
}

export function checkStream(input: readonly unknown[], options: CheckOptions = {}): Violation[] {
  return readStream(input, options).violations;
}
// The checker's own reading of one criterion at the end of `input`: null when the stream's records
// agree that it is met, or the reason they do not, as checkStream states it when a job ends done.
// The runtime settles a criterion with it, so the two cannot disagree (ADR 0013). `input` holds
// the criterion's own criterion.checked: the reading is of a criterion the stream checked, in the
// stage that checks it.
export function corroborate(input: readonly unknown[], criterionId: string, options: CheckOptions = {}): string | null {
  return readStream(input, options).corroborate(criterionId);
}

function readStream(input: readonly unknown[], options: CheckOptions): {violations: Violation[]; corroborate: (criterionId: string) => string | null} {
  const violations: Violation[] = [];
  const flag = (rule: RuleId, index: number, op: string, message: string) => {
    violations.push({rule, index, op, message});
  };
  const library = options.library ? new Map(options.library.map((job) => [job.jobId, job])) : null;

  let framed = false;
  let programSet = false;
  let stageStarted = false;
  let ended = false;
  let frameLibraryJob: string | undefined;
  const criteria = new Map<string, CriterionState>();
  const criterionStage = new Map<string, string>();
  const confirmedCriteria = new Set<string>();
  const latestCheck = new Map<string, boolean>();
  // Whether a criterion's latest check came while the stage that checks it had started.
  const checkedInStage = new Map<string, boolean>();
  // Each stage belongs to a unit: the program, or the amendment that added it.
  const stages = new Map<string, {proposal: string | null; shape: Stage['shape']; unit: string}>();
  const proposals = new Map<string, {confirmed: boolean}>();
  // Nothing happens in a stage before it starts, and a proposal's stage starts only once a
  // person has confirmed the proposal.
  const startedStages = new Set<string>();
  const amendments = new Set<string>();
  const regionStage = new Map<string, string | undefined>();
  const placedEvents = new Map<string, Set<string>>();
  const ledgers = new Map<string, LedgerState>();
  const regionKind = new Map<string, RegionKind>();
  const divergences: Array<{stageId: string | undefined; regionId: string; eventId: string}> = [];
  // The records each placed event rests on, by region and event id.
  const eventRecords = new Map<string, Set<string>>();
  const eventKey = (regionId: string, eventId: string) => regionId + '\u0000' + eventId;
  // The records the causes decided from the records cite, by stage. Prose never adds to this.
  const causeCites: Array<{stageId: string | undefined; recordIds: ReadonlySet<string>}> = [];
  // The text of each narrative field so far, so a citation can be held to what the text names.
  const narrativeText = new Map<string, string>();
  const gates = new Map<string, GateState>();
  // What the job asked a person for, and whether the person has answered.
  const requests = new Map<string, {
    kind: 'attest' | 'fields' | 'scenario' | 'classify';
    criterionId: string;
    fields: readonly string[];
    scenarioId: string | undefined;
    // A classify request: the definition, the classes it had when asked, the case, and the
    // class the person answered.
    definitionId: string | undefined;
    classIds: ReadonlySet<string>;
    case: CaseFacts | undefined;
    answered: boolean;
    answer: string | undefined;
  }>();
  // Each figure's latest value by key, and the stage of the region each figure settled on.
  const figureValues = new Map<string, number>();
  // The date each figure's records were read as of, when it says.
  const figureAsOf = new Map<string, string | undefined>();
  const figureStages: Array<string | undefined> = [];
  // Each reconciliation as last settled, by id.
  // Each figure's construction as last settled, so a reconciliation can tell a figure rebuilt
  // from other records from one settled again as it was.
  const figureBuilt = new Map<string, unknown>();
  type ReconciledSide = {key: string; value: number; built: unknown};
  const reconciliations = new Map<string, {stageId: string | undefined; left: ReconciledSide; right: ReconciledSide}>();
  const scenarios = new Map<string, ScenarioState>();
  const recorded: Array<{stageId: string; subject: string; field: string; value: string; requestId: string | undefined; byOperator: boolean; by: string; sourced: boolean}> = [];
  const handoffs: Array<{stageId: string; recipients: readonly string[]}> = [];
  const gateOrder: string[] = [];
  // The program's id and every amendment's id share one namespace.
  const programIds = new Set<string>();
  // Rows resolved on each region, by key, and the regions that hold anything to hand over.
  const resolvedKeys = new Map<string, Set<string>>();
  // Each ledger's rows by their index: the key and latest outcome of each. A ledger counts its
  // rows by index, so a row resolved again replaces itself, and a repeat appearance of a key keeps
  // its own row. A row without a key counts toward the total, and no hand-off can list it.
  const ledgerRows = new Map<string, Map<number, {key: string | undefined; disposition: string | undefined}>>();
  // The rows each hand-off selected by outcome; from then on no row enters or leaves them.
  const selections: Array<{handoffId: string; regionId: string; outcomes: ReadonlySet<string>}> = [];
  // The configured hand-off parts some hand-off carried out, as "<stage>#<part index>".
  const carriedOut = new Set<string>();
  // The first region of each kind each stage opened, as "<stage>\u0000<kind>" -> region id, and
  // the stage regions configured hand-off parts draw on. A part hands over the one region of its
  // kind its stage opens, so such a stage opens one.
  const stageRegion = new Map<string, string>();
  const partSources = new Set<string>();
  for (const [job, stagesOfJob] of Object.entries(options.stageConfigs ?? {})) {
    for (const config of Object.values(stagesOfJob)) {
      for (const part of config.handoffs ?? []) partSources.add(job + '.' + part.from + '\u0000' + part.region);
    }
  }
  const regionsWithContent = new Set<string>();
  // Definitions and checks by id, as last set (ADR 0013).
  const definitions = new Map<string, DefinitionState>();
  const checks = new Map<string, CheckState>();
  // The stage of every check.set, so a stage of the shape that set a check is known even after
  // the check is set again elsewhere.
  const checkStages: Array<string | undefined> = [];
  // Each classification: the definition version it read, its stage and the cases it classified.
  const classifications: Array<{definitionId: string; version: number; stageId: string | undefined; cases: readonly ShownCase[]}> = [];
  // What each definition's agreed examples showed, so a teaching case can be held to being unseen
  // (teaching.ts, which the canvas's store reads a teaching check by too).
  const examples = new Map<string, ExamplesShown>();
  // How many times each definition or its examples were revised. A revision changes what a
  // colleague is taught: the definition's fields, classes or covered situations, or an example not
  // shown before. Setting the same definition again, in any order, or classifying the same examples
  // again, revises nothing, so it does not clear a failed teaching check.
  const revisions = new Map<string, number>();
  const revise = (definitionId: string) => revisions.set(definitionId, (revisions.get(definitionId) ?? 0) + 1);
  const taught = new Map<string, string>();
  // Each teaching check: the definition version it taught, the revision it read, its stage, and
  // what keeps it from showing that a colleague classified unseen cases correctly (null: nothing).
  const teachings: Array<{definitionId: string; version: number; revision: number; stageId: string | undefined; finding: string | null}> = [];
  // The classify requests whose answers a teaching check has used: one answer serves one check.
  const taughtRequests = new Set<string>();
  const replays: ReplayState[] = [];
  // The facts the job settled, by id, and the records they cite.
  const settledFacts = new Map<string, {text: string}>();
  const factRecords = new Set<string>();
  const drafts = new Map<string, DraftState>();
  // The stages that settled facts or wrote a draft: something was prepared to communicate.
  const prepared: Array<string | undefined> = [];

  // The library job whose prefix an id carries, as in "T02.c1".
  const prefixedJob = (id: string): LibraryJob | undefined => {
    const dot = id.indexOf('.');
    return library && dot > 0 ? library.get(id.slice(0, dot)) : undefined;
  };

  // The configuration of a library stage ("T02.s2"), when the stage configs were given.
  const configured = (stageId: string): {job: string; config: StageConfig} | null => {
    const match = /^([TNMAE]\d{2})\.(s\d+)$/.exec(stageId);
    const config = match && options.stageConfigs ? options.stageConfigs[match[1]!]?.[match[2]!] : undefined;
    return match && config ? {job: match[1]!, config} : null;
  };
  const describePart = (job: string, part: HandoffPart) => (part.outcomes
    ? 'the rows of stage ' + job + '.' + part.from + '\'s ledger with outcome ' + part.outcomes.join(' or ')
    : 'stage ' + job + '.' + part.from + '\'s ' + part.region);

  // Every criterion that says it comes from the library or carries a library job's prefix, and
  // every stage of a library program or with a library job's prefix, is that job's as stated,
  // whatever source it claims and whichever operation brings it. `declared` is the job that a
  // library frame, program or amendment names.
  const asStated = (index: number, name: string, declared: LibraryJob | undefined, items: {criteria: readonly Criterion[]; stages: readonly Stage[]}) => {
    if (!library) return;
    for (const criterion of items.criteria) {
      const job = criterion.source === 'library' ? declared ?? prefixedJob(criterion.id) : prefixedJob(criterion.id);
      if (!job) {
        if (criterion.source === 'library') flag('criteria-not-from-library', index, name, 'Criterion ' + criterion.id + ' says it is the library\'s, but no library job has it.');
        continue;
      }
      const own = libraryProgram(job).criteria.find((entry) => entry.id === criterion.id);
      if (!own || !sameJson(own, criterion)) {
        flag('criteria-not-from-library', index, name, 'Criterion ' + criterion.id + ' is not library job ' + job.jobId + '\'s criterion as stated.');
      }
    }
    // A stage may carry its own title and regions; its shape and checks are the library's.
    for (const stage of items.stages) {
      const job = declared ?? prefixedJob(stage.stageId);
      if (!job) continue;
      const own = libraryProgram(job).stages.find((entry) => entry.stageId === stage.stageId);
      if (!own || own.shape !== stage.shape || !sameJson(own.checks, stage.checks)) {
        flag('criteria-not-from-library', index, name, 'Stage ' + stage.stageId + ' is not library job ' + job.jobId + '\'s stage as stated.');
      }
    }
  };

  // A frame, program or amendment that names library job `jobId` brings all of the job's
  // criteria, or all of its stages in the library's order, so that none is dropped on the way.
  const fromLibrary = (index: number, name: string, jobId: string | undefined, items: {criteria: readonly Criterion[]; stages: readonly Stage[]}, complete: {criteria: boolean; stages: boolean}) => {
    if (!library) return;
    const job = jobId ? library.get(jobId) : undefined;
    if (!job) {
      flag('criteria-not-from-library', index, name, 'Library job ' + (jobId ?? '(none)') + ' is not in the library.');
      return;
    }
    const expected = libraryProgram(job);
    const missing = [
      ...(complete.criteria ? expected.criteria.filter((entry) => !items.criteria.some((criterion) => criterion.id === entry.id)) : []),
      ...(complete.stages ? expected.stages.filter((entry) => !items.stages.some((stage) => stage.stageId === entry.stageId)) : []),
    ].map((entry) => ('stageId' in entry ? entry.stageId : entry.id));
    if (missing.length) flag('criteria-not-from-library', index, name, 'Library job ' + job.jobId + ' also has ' + missing.join(', ') + '.');
    if (complete.stages) {
      const order = items.stages.map((stage) => stage.stageId).filter((id) => expected.stages.some((entry) => entry.stageId === id));
      const expectedOrder = expected.stages.map((entry) => entry.stageId).filter((id) => order.includes(id));
      if (!sameJson(order, expectedOrder)) {
        flag('criteria-not-from-library', index, name, 'Library job ' + job.jobId + ' runs its stages in the order ' + expectedOrder.join(', ') + '.');
      }
    }
    asStated(index, name, job, items);
  };

  const addCriteria = (index: number, name: string, list: readonly Criterion[], proposal: string | null) => {
    for (const criterion of list) {
      if (criteria.has(criterion.id)) {
        flag('duplicate-definition', index, name, 'Criterion ' + criterion.id + ' is already defined; a criterion is defined once.');
        continue;
      }
      const confirmation: CriterionState['confirmation'] = proposal
        ? {kind: 'proposal', proposal}
        : criterion.source === 'library' ? {kind: 'none'} : {kind: 'criteria'};
      criteria.set(criterion.id, {criterion, confirmation});
    }
  };

  const addStages = (index: number, name: string, list: readonly Stage[], unit: string, proposal: string | null, extraCriteria: readonly Criterion[]) => {
    const known = (id: string) => criteria.has(id) || extraCriteria.some((criterion) => criterion.id === id);
    for (const stage of list) {
      if (stages.has(stage.stageId)) {
        flag('duplicate-definition', index, name, 'Stage ' + stage.stageId + ' is already defined.');
        continue;
      }
      stages.set(stage.stageId, {proposal, shape: stage.shape, unit});
      for (const id of stage.checks) {
        if (!known(id)) flag('unknown-reference', index, name, 'Stage ' + stage.stageId + ' checks criterion ' + id + ', which the job does not have.');
        else if (criterionStage.has(id)) flag('duplicate-definition', index, name, 'Criterion ' + id + ' is checked by two stages.');
        else criterionStage.set(id, stage.stageId);
      }
    }
  };

  const needRegion = (index: number, name: string, regionId: string): boolean => {
    if (regionStage.has(regionId)) return true;
    flag('unknown-reference', index, name, 'No region ' + regionId + ' was opened.');
    return false;
  };
  const stageOfRegion = (regionId: string): string | undefined => regionStage.get(regionId);
  // A figure settles in a figure region and a reconciliation in a reconciliation region, the
  // regions the canvas draws them in.
  const regionIs = (index: number, name: string, regionId: string, kind: RegionKind, what: string): boolean => {
    const actual = regionKind.get(regionId);
    if (actual === kind) return true;
    flag('unknown-reference', index, name, 'Region ' + regionId + ' is a ' + actual + ' region; a ' + what + ' is settled in a ' + kind + ' region.');
    return false;
  };
  const needStarted = (index: number, name: string, stageId: string): boolean => {
    if (!stages.has(stageId) || startedStages.has(stageId)) return true;
    flag('frame-order', index, name, 'Stage ' + stageId + ' has not started; nothing happens in a stage before it starts.');
    return false;
  };
  const addTo = (map: Map<string, Set<string>>, key: string, values: readonly string[]) => {
    const set = map.get(key) ?? new Set<string>();
    for (const value of values) set.add(value);
    map.set(key, set);
  };

  // A define stage whose case population is carried (ADR 0015) applies a definition to the cases
  // its items give it, so `cases-classified` reads as coverage only for a stage that carries
  // nothing. The stage's own config says carried when the checker has the configs; otherwise the
  // stage's `stage.carried` op does.
  const carriedCaseItems = (stageId: string): {part: string | null; items: readonly {itemId: string; receipts: readonly Receipt[]}[]} | null => {
    const match = /^([TNMAE]\d{2})\.(s\d+)$/.exec(stageId);
    const config = match && options.stageConfigs ? options.stageConfigs[match[1]!]?.[match[2]!] : undefined;
    const scope = config?.define?.cases?.scope;
    const part = config !== undefined ? (scope?.kind === 'carried' ? scope.part : null) : null;
    const carriedOps: Extract<AnyOp, {op: 'stage.carried'}>[] = [];
    for (const raw of input) {
      const parsed = Op.safeParse(raw);
      if (!parsed.success || parsed.data.op !== 'stage.carried') continue;
      if (parsed.data.stageId !== stageId) continue;
      if (config !== undefined && parsed.data.as !== part) continue;
      carriedOps.push(parsed.data);
    }
    if (config !== undefined) return part === null ? null : {part, items: carriedOps.flatMap((op) => op.items)};
    if (!carriedOps.length) return null;
    return {part: null, items: carriedOps.flatMap((op) => op.items)};
  };

  // Whether the stream's own records agree that a criterion of this kind is met, read from the
  // stages of the criterion's shape in the unit (program or amendment) of the stage that checks
  // it: a screen's counts from its ledgers, a change's replay and readback from its gates. A
  // shape's work may span several stages; a criterion no stage checks reads the whole job.
  const corroborated = (criterion: Criterion): string | null => {
    const checking = criterionStage.get(criterion.id);
    const unit = checking === undefined ? undefined : stages.get(checking)?.unit;
    if (unit === undefined) return 'no stage of the program checks it';
    if (!checkedInStage.get(criterion.id)) return 'it was checked before stage ' + checking + ' started';
    const inScope = (stageId: string | undefined) => {
      const stage = stageId === undefined ? undefined : stages.get(stageId);
      return stage !== undefined && stage.shape === criterion.shape && stage.unit === unit;
    };
    const shapeGates = gateOrder.map((id) => gates.get(id)!).filter((gate) => inScope(gate.stageId));
    const wrote = shapeGates.filter((gate) => gate.applied > 0);
    switch (criterion.check.kind) {
      case 'counts-reconcile': {
        const stageLedgers = [...ledgers.values()].filter((ledger) => inScope(ledger.stageId));
        if (!stageLedgers.length) return 'no ' + criterion.shape + ' stage opened a ledger';
        for (const ledger of stageLedgers) {
          const tally = ledger.tally ?? [];
          const undecided = tally.some((entry) => entry.outcome === null && entry.count > 0);
          const sum = tally.reduce((total, entry) => total + entry.count, 0);
          if (undecided || sum !== ledger.total) return 'its ledger tallies ' + sum + ' of ' + ledger.total + (undecided ? ', with rows undecided' : '');
        }
        return null;
      }
      case 'cause-cited': {
        // A cause decided from the records, not the prose about it, cites the divergence event:
        // the event itself or a record it rests on.
        const marked = divergences.filter((entry) => inScope(entry.stageId));
        if (!marked.length) return 'no divergence was marked';
        const decided = causeCites.filter((entry) => inScope(entry.stageId));
        if (!decided.length) return 'no cause was decided from the records';
        const citesDivergence = (mark: {regionId: string; eventId: string}) => decided.some((entry) => entry.recordIds.has(mark.eventId)
          || [...(eventRecords.get(eventKey(mark.regionId, mark.eventId)) ?? [])].some((recordId) => entry.recordIds.has(recordId)));
        return marked.some(citesDivergence) ? null : 'no cause decided from the records cites the divergence';
      }
      case 'handoff-prepared': {
        const prepared = new Set(handoffs.filter((entry) => inScope(entry.stageId)).flatMap((entry) => entry.recipients));
        const missing = criterion.check.recipients.filter((recipient) => !prepared.has(recipient));
        if (missing.length) return 'no hand-off was prepared for ' + missing.join(', ');
        // A configured stage declares what the criterion hands over, part by part.
        const stage = configured(checking!);
        if (!stage) return null;
        const owed = (stage.config.handoffs ?? []).flatMap((part, at) => (stage.job + '.' + part.criterion === criterion.id ? [{part, at}] : []));
        if (!owed.length) return 'stage ' + checking + '\'s configuration declares nothing it hands over';
        const undone = owed.filter(({at}) => !carriedOut.has(checking + '#' + at));
        return undone.length ? 'no hand-off carried out ' + undone.map(({part}) => describePart(stage.job, part) + ' for ' + part.recipients.join(', ')).join('; ') : null;
      }
      case 'fields-recorded': {
        // A field the job asked a person for counts only as that person's answer to the request.
        // A value code, a decision or an extraction read from the records counts only with a
        // receipt for them; a person's answer is its own source.
        const {subject, fields} = criterion.check;
        const askedOf = (field: string) => [...requests.entries()]
          .filter(([, request]) => request.kind === 'fields' && request.criterionId === criterion.id && request.fields.includes(field))
          .map(([requestId]) => requestId);
        const missing: string[] = [];
        const unsourced: string[] = [];
        for (const field of fields) {
          const asked = askedOf(field);
          const values = recorded.filter((entry) => inScope(entry.stageId) && entry.subject === subject && entry.field === field && entry.value.trim() !== ''
            && (asked.length === 0 || (entry.byOperator && entry.requestId !== undefined && asked.includes(entry.requestId))));
          if (!values.length) missing.push(field);
          else if (!values.some((entry) => entry.sourced)) unsourced.push(field + ' for ' + subject + ' was recorded by ' + values[0]!.by + ' without a receipt');
        }
        if (missing.length) return 'nothing recorded ' + missing.join(', ') + ' for ' + subject;
        if (unsourced.length) return unsourced.join('; ') + '; a value read from the records cites them';
        // A field that records which branch held, as the stage's configuration declares it, holds
        // a value that begins with the branch's name ("Revised examples: …"); a value that names
        // neither, such as "Neither …", records no branch.
        const stage = configured(checking!);
        const branch = stage?.config.fields?.find((rule) => stage.job + '.' + rule.criterion === criterion.id)?.branch;
        if (branch) {
          const values = recorded.filter((entry) => inScope(entry.stageId) && entry.subject === subject && entry.field === branch.field && entry.value.trim() !== '');
          const names = (value: string) => branch.names.some((name) => value.trim().toLowerCase().startsWith(name.toLowerCase()));
          if (!values.some((entry) => names(entry.value))) {
            return 'the value recorded for ' + branch.field + ' on ' + subject + ' names ' + (branch.names.length === 2 ? 'neither ' + branch.names[0] + ' nor ' + branch.names[1] : 'none of ' + branch.names.join(', '));
          }
        }
        return null;
      }
      // The change checks read the gates that wrote, from the values each one read (ADR 0011):
      // the replay wrote the previewed values and nothing else, the readback reads every write's
      // new value, every control kept its value and the destination changed nothing outside
      // the write set, and each write was the one its approval allowed.
      case 'preview-replay-agree': {
        if (!wrote.length) return 'nothing was written';
        for (const gate of wrote) {
          if (!gate.replayClaimed) return 'the replay at gate ' + gate.gateId + ' disagreed with its preview';
          const part = replayPart(gate);
          if (part) return part.reason;
        }
        return null;
      }
      case 'readback-matches': {
        if (!wrote.length) return 'nothing was written';
        for (const gate of wrote) {
          if (!gate.readBack) return 'the write at gate ' + gate.gateId + ' was not read back';
          if (!gate.readbackClaimed) return 'the readback at gate ' + gate.gateId + ' did not match';
          if (gate.readback === null) return 'the readback at gate ' + gate.gateId + ' carries no values to compare with the write set';
          if (gate.readback.writes) return gate.readback.writes.reason;
        }
        return null;
      }
      case 'controls-unchanged': {
        if (!wrote.length) return 'nothing was written';
        for (const gate of wrote) {
          if (!gate.readBack) return 'the write at gate ' + gate.gateId + ' was not read back';
          if (gate.readback === null) return 'the readback at gate ' + gate.gateId + ' carries no values to compare with the controls';
          const part = [gate.readback.controls, gate.readback.outside].find((candidate) => candidate?.contradicts)
            ?? gate.readback.controls ?? gate.readback.outside;
          if (part) return part.reason;
        }
        return null;
      }
      case 'exact-action-approved':
        if (!wrote.length) return 'nothing was written';
        return wrote.every((gate) => gate.applied === gate.allowed) ? null : 'a write ran without approval of its exact action';
      // The measure and plan checks read the stream's own constructions (ADR 0012). A figure
      // that does not recompute from its construction is not a valid operation, so a figure
      // settled in the shape's stages is one that recomputes.
      case 'figure-recomputes':
        return figureStages.some(inScope) ? null : 'no ' + criterion.shape + ' stage settled a figure';
      // Every difference between the two figures is listed with its amount, its cause or open
      // question and its owner, or the reconciliation is not a valid operation; it still holds
      // only while the figures keep the values it reconciled.
      case 'differences-owned': {
        const settled = [...reconciliations].filter(([, entry]) => inScope(entry.stageId));
        if (!settled.length) return 'no ' + criterion.shape + ' stage settled a reconciliation';
        for (const [id, entry] of settled) {
          for (const side of [entry.left, entry.right]) {
            const value = figureValues.get(side.key)!;
            if (!sameNumber(value, side.value)) return 'reconciliation ' + id + ' reconciled figure ' + side.key + ' at ' + side.value + ', and the figure stands at ' + value;
            if (!sameJson(figureBuilt.get(side.key), side.built)) return 'reconciliation ' + id + ' reconciled figure ' + side.key + ' as it was built then, and the figure was rebuilt from other records since';
          }
        }
        return null;
      }
      // A person changed one input, the change moves what the scenario shows, and code
      // recalculated both cases and the gap from the construction; no change is left without
      // its recalculation.
      case 'scenario-recalculates': {
        const set = [...scenarios].filter(([, scenario]) => inScope(scenario.stageId));
        if (!set.length) return 'no ' + criterion.shape + ' stage set a scenario';
        const changes = set.flatMap(([scenarioId, scenario]) => [...scenario.changes.values()].map((change) => ({scenarioId, scenario, change})));
        const open = changes.find(({change}) => change.recalculated !== 'recomputes');
        if (open) return 'change ' + open.change.changeId + ' to scenario ' + open.scenarioId + (open.change.recalculated === 'no' ? ' was not recalculated' : ' was recalculated to values its construction does not bear out');
        const made = changes.filter(({change}) => change.byOperator);
        if (!made.length) return 'no person changed an input';
        const moved = made.filter(({change}) => change.moved);
        if (!moved.length) return 'no change gave an input a new value';
        const shows = moved.some(({scenario, change}) => scenario.shown.has(change.stepId) || [...feeds(scenario.steps, change.stepId)].some((id) => scenario.shown.has(id)));
        return shows ? null : 'no input a person changed feeds what the scenario shows';
      }
      // Every definition the job set, as it stands, has its cases classified: each class, and each
      // situation the job says its cases must cover, has a case, and one of them cites a record no
      // case outside it cites: a record on either side of each boundary (ADR 0013). A case given a
      // class its facts do not meet is not a valid operation.
      case 'cases-classified': {
        if (!classifications.some((entry) => inScope(entry.stageId))) return 'no ' + criterion.shape + ' stage classified cases';
        for (const [definitionId, definition] of definitions) {
          const entries = classifications.filter((entry) => entry.definitionId === definitionId && entry.version === definition.version);
          const cases = entries.flatMap((entry) => entry.cases);
          if (!cases.length) {
            return classifications.some((entry) => entry.definitionId === definitionId)
              ? 'definition ' + definitionId + ' was set again after its cases were classified'
              : 'no case of definition ' + definitionId + ' was classified';
          }
          // A carried define stage applies a definition: every carried case is classified exactly
          // once, each case's facts meet the class the definition as it stands gives it, and the
          // number of cases equals the number of carried items. A stage that carries nothing
          // keeps the coverage reading below.
          const stageId = entries.map((entry) => entry.stageId).find((id): id is string => id !== undefined);
          const carried = stageId ? carriedCaseItems(stageId) : null;
          if (carried) {
            if (cases.length !== carried.items.length) {
              return 'definition ' + definitionId + ' classified ' + cases.length + ' case(s) for ' + carried.items.length + ' carried item(s)';
            }
            const claimed = carried.items.map((item) => new Set(item.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId]))));
            for (const entry of cases) {
              const owners = claimed.filter((records) => records.has(entry.caseId)).length;
              if (owners !== 1) return 'case ' + entry.caseId + ' of definition ' + definitionId + ' is not one of the carried cases exactly once (' + owners + ' carried item(s) cite it)';
              const problem = caseProblem(definition, entry);
              if (problem) return problem;
            }
            for (const [at, records] of claimed.entries()) {
              const matched = cases.filter((entry) => records.has(entry.caseId)).length;
              if (matched !== 1) return 'carried item ' + carried.items[at]!.itemId + ' was classified ' + matched + ' time(s)';
            }
            continue;
          }
          const groups: Array<{name: string; holds: (entry: ShownCase) => boolean}> = [
            ...[...definition.classIds].map((classId) => ({name: 'class ' + classId, holds: (entry: ShownCase) => entry.classId === classId})),
            ...definition.covers.map((situation) => ({name: 'situation ' + situation.name, holds: (entry: ShownCase) => holds(situation.when, entry.facts)})),
          ];
          for (const group of groups) {
            const inside = cases.filter(group.holds);
            if (!inside.length) return 'no case of definition ' + definitionId + ' shows ' + group.name;
            const outside = new Set(cases.filter((entry) => !group.holds(entry)).flatMap((entry) => entry.records));
            if (!inside.some((entry) => entry.records.some((record) => !outside.has(record)))) {
              return 'every record the cases of ' + group.name + ' cite is cited by a case outside it too, so no record of definition ' + definitionId + ' shows ' + group.name + ' on its own';
            }
          }
        }
        return null;
      }
      // For each definition a colleague was taught, the latest teaching check reads the definition
      // as it stands, and a colleague classified every case in it, unseen among the agreed
      // examples, as the definition does. A check that found otherwise stands until the
      // definition or its examples are revised.
      case 'teaching-check': {
        if (!teachings.some((entry) => inScope(entry.stageId))) return 'no ' + criterion.shape + ' stage checked a colleague on an unseen case';
        for (const definitionId of new Set(teachings.map((entry) => entry.definitionId))) {
          const problem = teachingProblem(definitionId, teachings.filter((entry) => entry.definitionId === definitionId),
            {version: definitions.get(definitionId)!.version, revision: revisions.get(definitionId) ?? 0});
          if (problem) return problem;
        }
        return null;
      }
      // Every check the job set, as last set, was replayed on observations whose truth the records
      // state, in the order and at the step its series reads them, and code recomputed where it
      // fires. It fires within every failure, and nowhere else.
      case 'fires-on-failure':
      case 'quiet-on-variation': {
        if (!checkStages.some(inScope)) return 'no ' + criterion.shape + ' stage set a check';
        for (const [checkId, check] of checks) {
          const replay = replays.filter((entry) => entry.checkId === checkId && entry.version === check.version).at(-1);
          if (!replay) return 'check ' + checkId + ' as last set was not replayed';
          if (criterion.check.kind === 'fires-on-failure') {
            const runs = failureRuns(check.series, replay.observations.map((observation) => observation.truth));
            if (!runs.length) return 'the replay of check ' + checkId + ' holds no failure to fire on';
            const missed = runs.find((run) => !run.some((at) => replay.observations[at]!.fired));
            if (missed) return 'check ' + checkId + ' stays quiet through the failure at ' + replay.observations[missed[0]!]!.key + (missed.length > 1 ? ' to ' + replay.observations[missed.at(-1)!]!.key : '');
          } else {
            if (!replay.observations.some((observation) => observation.truth === 'variation')) return 'the replay of check ' + checkId + ' holds no expected variation to stay quiet on';
            const noisy = replay.observations.find((observation) => observation.fired && observation.truth !== 'failure');
            if (noisy) return 'check ' + checkId + ' fires at ' + noisy.key + ', which is ' + (noisy.truth === 'variation' ? 'expected variation' : 'normal');
          }
        }
        return null;
      }
      // Something was prepared, and every draft the job wrote, as last written, had its claims
      // checked: every sentence cites a fact, its facts support it, and every number it states is
      // in a fact it cites; every number in the title or the audience is in a fact the draft cites.
      // A fact carries its records, or it is not a valid operation.
      case 'claims-receipted': {
        if (!prepared.some(inScope)) return 'no ' + criterion.shape + ' stage settled facts or wrote a draft';
        for (const [draftId, draft] of drafts) {
          if (!draft.claims) return 'no decision checked the claims of draft ' + draftId + ' as last written';
          const cited = new Set(draft.sentences.flatMap((sentence) => sentence.cites));
          const unstated = (text: string, cites: Iterable<string>) => {
            const known = new Set([...cites].flatMap((id) => numberTokens(settledFacts.get(id)!.text)));
            return [...new Set(numberTokens(text).filter((token) => !known.has(token)))];
          };
          for (const [at, sentence] of draft.sentences.entries()) {
            if (!sentence.cites.length) return 'sentence ' + at + ' of draft ' + draftId + ' cites no fact';
            if (!draft.claims[at]!.supported) return 'sentence ' + at + ' of draft ' + draftId + ' says what the facts it cites do not support';
            const numbers = unstated(sentence.text, sentence.cites);
            if (numbers.length) return 'sentence ' + at + ' of draft ' + draftId + ' states ' + numbers.join(', ') + ', which no fact it cites states';
          }
          const titled = unstated(draft.title, cited);
          if (titled.length) return 'the title of draft ' + draftId + ' states ' + titled.join(', ') + ', which no fact the draft cites states';
          for (const name of draft.audience) {
            const named = unstated(name, cited);
            if (named.length) return 'the audience "' + name + '" of draft ' + draftId + ' states ' + named.join(', ') + ', which no fact the draft cites states';
          }
        }
        return null;
      }
      // Something was prepared, no stage of the shape asked to act at a gate, and nothing left the
      // job anywhere: no gate applied a publish, a connector or a scheduled send.
      case 'nothing-sent': {
        if (!prepared.some(inScope)) return 'no ' + criterion.shape + ' stage settled facts or wrote a draft';
        const all = gateOrder.map((id) => gates.get(id)!);
        const asked = all.find((gate) => inScope(gate.stageId));
        if (asked) return 'stage ' + asked.stageId + ' asked at gate ' + asked.gateId + ' to ' + asked.actionKind;
        const sent = all.find((gate) => gate.actionKind !== 'record.write' && gate.applied > 0);
        if (sent) return 'gate ' + sent.gateId + ' ' + ({publish: 'published', 'connector.apply': 'applied a connector', 'schedule.set': 'scheduled a send'}[sent.actionKind] ?? 'applied ' + sent.actionKind);
        return null;
      }
      default:
        return null;
    }
  };

  input.forEach((raw, index) => {
    const parsed = Op.safeParse(raw);
    if (!parsed.success) {
      const name = typeof raw === 'object' && raw !== null && 'op' in raw && typeof raw.op === 'string' ? raw.op : '(unknown)';
      flag('invalid-op', index, name, 'Not a valid operation: ' + parsed.error.issues.slice(0, 3).map((issue) => issue.path.join('.') + ' ' + issue.message).join('; '));
      return;
    }
    const op = parsed.data;
    if (ended) flag('frame-order', index, op.op, 'Nothing follows job.ended.');

    if (op.by.kind === 'generation') {
      if (!generativeAllowed(op)) {
        flag('generated-judgment', index, op.op,
          'A generative model (' + (op.by.model ?? 'unnamed') + ') produced ' + op.op + ', which sets ' + (SETTLES[op.op] ?? 'something other than prose') + '.');
      }
    } else if (!OWN_RULE.has(op.op) && !PRODUCED_BY[op.op].includes(op.by.kind)) {
      flag('wrong-producer', index, op.op, op.op + ' comes from ' + PRODUCED_BY[op.op].join(' or ') + ', not ' + op.by.kind + '.');
    }

    switch (op.op) {
      case 'job.framed': {
        if (framed) {
          flag('frame-order', index, op.op, 'The job was framed twice; a frame comes once.');
          break;
        }
        if (index !== 0) flag('frame-order', index, op.op, 'job.framed must open the stream.');
        framed = true;
        frameLibraryJob = op.frame.libraryJob;
        if (op.frame.libraryJob) {
          fromLibrary(index, op.op, op.frame.libraryJob, {criteria: op.frame.doneWhen, stages: []}, {criteria: true, stages: false});
        } else {
          if (op.frame.doneWhen.some((criterion) => criterion.source === 'library')) {
            flag('criteria-not-from-library', index, op.op, 'Library criteria in a frame that names no library job.');
          }
          asStated(index, op.op, undefined, {criteria: op.frame.doneWhen, stages: []});
        }
        addCriteria(index, op.op, op.frame.doneWhen, null);
        break;
      }
      case 'criteria.confirmed': {
        if (op.by.kind !== 'operator') {
          flag('unconfirmed-criteria', index, op.op, 'Only a person confirms drafted criteria.');
          break;
        }
        for (const id of op.criteria) {
          if (!criteria.has(id)) flag('unknown-reference', index, op.op, 'No criterion ' + id + ' to confirm.');
          else confirmedCriteria.add(id);
        }
        break;
      }
      case 'program.set': {
        if (programSet) {
          flag('frame-order', index, op.op, 'The program was set twice; later stages arrive by program.amended.');
          break;
        }
        if (!framed) flag('frame-order', index, op.op, 'The program was set before the job was framed.');
        if (stageStarted) flag('frame-order', index, op.op, 'The program was set after a stage started.');
        programSet = true;
        programIds.add(op.program.programId);
        const proposal = op.program.source === 'proposed' ? op.program.programId : null;
        if (proposal) proposals.set(proposal, {confirmed: false});
        if (op.program.source === 'library') {
          if (frameLibraryJob && op.program.libraryJob !== frameLibraryJob) {
            flag('criteria-not-from-library', index, op.op, 'The program is library job ' + op.program.libraryJob + ' but the job was framed as ' + frameLibraryJob + '.');
          }
          fromLibrary(index, op.op, op.program.libraryJob, {criteria: [], stages: op.program.stages}, {criteria: false, stages: true});
        } else {
          asStated(index, op.op, undefined, {criteria: [], stages: op.program.stages});
        }
        addStages(index, op.op, op.program.stages, 'program', proposal, []);
        break;
      }
      case 'program.amended': {
        if (amendments.has(op.amendmentId) || proposals.has(op.amendmentId) || programIds.has(op.amendmentId)) {
          flag('duplicate-definition', index, op.op, 'Amendment ' + op.amendmentId + ' is already defined.');
          break;
        }
        amendments.add(op.amendmentId);
        if (!stages.has(op.after)) flag('unknown-reference', index, op.op, 'The amendment follows stage ' + op.after + ', which the program does not have.');
        const proposal = op.source === 'proposed' ? op.amendmentId : null;
        if (proposal) {
          proposals.set(proposal, {confirmed: false});
          asStated(index, op.op, undefined, {criteria: op.criteria, stages: op.stages});
        } else {
          fromLibrary(index, op.op, op.libraryJob, {criteria: op.criteria, stages: op.stages}, {criteria: true, stages: true});
        }
        addCriteria(index, op.op, op.criteria, proposal);
        addStages(index, op.op, op.stages, op.amendmentId, proposal, op.criteria);
        break;
      }
      case 'program.confirmed': {
        const proposal = proposals.get(op.subject);
        if (!proposal) {
          flag('unknown-reference', index, op.op, 'No proposal ' + op.subject + ' to confirm.');
          break;
        }
        if (op.by.kind !== 'operator') {
          flag('unconfirmed-proposal', index, op.op, 'Only a person confirms a proposal.');
          break;
        }
        proposal.confirmed = true;
        break;
      }
      case 'stage.started': {
        const stage = stages.get(op.stageId);
        if (!stage) {
          flag('unknown-reference', index, op.op, 'No stage ' + op.stageId + ' in the program.');
          break;
        }
        if (startedStages.has(op.stageId)) {
          flag('frame-order', index, op.op, 'Stage ' + op.stageId + ' already started; a stage starts once.');
          break;
        }
        stageStarted = true;
        startedStages.add(op.stageId);
        if (stage.proposal && !proposals.get(stage.proposal)?.confirmed) {
          flag('unconfirmed-proposal', index, op.op, 'Stage ' + op.stageId + ' started before a person confirmed proposal ' + stage.proposal + '.');
        }
        break;
      }
      case 'stage.ended': {
        if (!stages.has(op.stageId)) flag('unknown-reference', index, op.op, 'No stage ' + op.stageId + ' in the program.');
        else needStarted(index, op.op, op.stageId);
        break;
      }
      case 'status': {
        if (op.stageId !== undefined && !stages.has(op.stageId)) flag('unknown-reference', index, op.op, 'No stage ' + op.stageId + ' in the program.');
        break;
      }
      case 'region.opened': {
        if (op.stageId === undefined && (framed || stages.size > 0)) {
          flag('frame-order', index, op.op, 'Region ' + op.region.regionId + ' opens outside any stage; in a framed job each region opens in the stage whose work it shows.');
        }
        if (op.stageId !== undefined && !stages.has(op.stageId)) {
          flag('unknown-reference', index, op.op, 'Region ' + op.region.regionId + ' opens in stage ' + op.stageId + ', which the program does not have.');
        }
        if (op.stageId !== undefined) needStarted(index, op.op, op.stageId);
        if (regionStage.has(op.region.regionId)) {
          flag('duplicate-definition', index, op.op, 'Region ' + op.region.regionId + ' is already open.');
          break;
        }
        regionStage.set(op.region.regionId, op.stageId);
        regionKind.set(op.region.regionId, op.region.kind);
        if (op.stageId !== undefined) {
          const at = op.stageId + '\u0000' + op.region.kind;
          const first = stageRegion.get(at);
          if (first === undefined) stageRegion.set(at, op.region.regionId);
          else if (partSources.has(at)) {
            flag('handoff-selection', index, op.op, 'Stage ' + op.stageId + ' opens a second ' + op.region.kind + ', ' + op.region.regionId + ', after ' + first
              + '; a hand-off part of its job hands over that stage\'s ' + op.region.kind + ', so the stage opens one.');
          }
        }
        if (op.region.kind === 'ledger') {
          const declared = op.region.outcomes ? new Set(op.region.outcomes.map((outcome) => outcome.label)) : null;
          const slots = new Map((op.region.slots ?? []).map((slot) => [slot.index, slot.key] as const));
          ledgers.set(op.region.regionId, {stageId: op.stageId, total: op.region.total, tally: null, outcomes: declared, slots});
        }
        break;
      }
      case 'progress':
      case 'rows.resolved': {
        if (!needRegion(index, op.op, op.regionId)) break;
        const ledger = ledgers.get(op.regionId);
        if (ledger && op.tally) ledger.tally = op.tally;
        if (op.op === 'rows.resolved' && op.rows.length) {
          regionsWithContent.add(op.regionId);
          addTo(resolvedKeys, op.regionId, op.rows.flatMap((row) => (row.key === undefined ? [] : [row.key])));
          if (!ledger) break;
          // A ledger's rows are its records by index: each row names its place, within the total,
          // and keeps the record its slot declares or it was first resolved as. A row read without
          // its key is that record. A row resolved again replaces itself whole.
          const rows = ledgerRows.get(op.regionId) ?? new Map<number, {key: string | undefined; disposition: string | undefined}>();
          const selected = selections.filter((selection) => selection.regionId === op.regionId);
          for (const row of op.rows) {
            const name = row.key ?? 'without a key';
            if (row.index === undefined || row.index >= ledger.total) {
              flag('unknown-reference', index, op.op, 'Row ' + name + ' of ledger ' + op.regionId + (row.index === undefined
                ? ' names no index; a ledger counts and selects its rows by their place in it.'
                : ' is at index ' + row.index + ', past the ledger\'s ' + ledger.total + ' rows.'));
              continue;
            }
            const before = rows.get(row.index);
            const declared = ledger.slots.get(row.index);
            const known = declared ?? before?.key;
            if (row.key !== undefined && known !== undefined && row.key !== known) {
              flag('contradicted-by-stream', index, op.op, 'Row ' + row.index + ' of ledger ' + op.regionId + ' is ' + name + ', but the ledger ' + (declared !== undefined ? 'declared' : 'resolved') + ' it as ' + known + '.');
            }
            const key = row.key ?? known;
            if (row.key === undefined && key !== undefined) addTo(resolvedKeys, op.regionId, [key]);
            // A hand-off selected rows by their outcomes; a row that enters or leaves that
            // selection afterwards makes the hand-off wrong.
            for (const selection of selected) {
              const was = before?.disposition !== undefined && selection.outcomes.has(before.disposition);
              const is = row.disposition !== undefined && selection.outcomes.has(row.disposition);
              if (was !== is) {
                flag('contradicted-by-stream', index, op.op, 'Row ' + name + ' of region ' + op.regionId + (is ? ' enters' : ' leaves')
                  + ' the rows that hand-off ' + selection.handoffId + ' selected by outcome ' + [...selection.outcomes].join(' or ') + ', after the hand-off was prepared.');
              }
            }
            rows.set(row.index, {key, disposition: row.disposition});
          }
          ledgerRows.set(op.regionId, rows);
        }
        break;
      }
      case 'event.placed': {
        if (needRegion(index, op.op, op.regionId)) {
          addTo(placedEvents, op.regionId, [op.event.eventId]);
          addTo(eventRecords, eventKey(op.regionId, op.event.eventId), op.event.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId])));
          regionsWithContent.add(op.regionId);
        }
        break;
      }
      case 'divergence.marked': {
        if (!needRegion(index, op.op, op.regionId)) break;
        if (!placedEvents.get(op.regionId)?.has(op.eventId)) {
          flag('unknown-reference', index, op.op, 'Event ' + op.eventId + ' was not placed on region ' + op.regionId + '.');
          break;
        }
        divergences.push({stageId: stageOfRegion(op.regionId), regionId: op.regionId, eventId: op.eventId});
        break;
      }
      case 'causes.ranked': {
        if (!needRegion(index, op.op, op.regionId)) break;
        regionsWithContent.add(op.regionId);
        // Only a cause decided from the records counts; a generated one is flagged above.
        if (op.by.kind === 'code' || op.by.kind === 'decision') {
          const recordIds = new Set(op.causes.flatMap((cause) => cause.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.recordId]))));
          causeCites.push({stageId: stageOfRegion(op.regionId), recordIds});
        }
        break;
      }
      case 'figure.settled': {
        if (needRegion(index, op.op, op.regionId) && regionIs(index, op.op, op.regionId, 'figure', 'figure')) {
          regionsWithContent.add(op.regionId);
          figureValues.set(op.key, op.value);
          figureAsOf.set(op.key, op.asOf);
          figureBuilt.set(op.key, op.construction);
          figureStages.push(stageOfRegion(op.regionId));
        }
        break;
      }
      case 'reconciliation.settled': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'reconciliation', 'reconciliation')) break;
        regionsWithContent.add(op.regionId);
        let known = true;
        for (const side of [op.left, op.right]) {
          const value = figureValues.get(side.key);
          if (value === undefined) {
            flag('unknown-reference', index, op.op, 'Reconciliation ' + op.reconciliationId + ' reconciles figure ' + side.key + ', which was not settled.');
            known = false;
          } else if (!sameNumber(value, side.value)) {
            flag('contradicted-by-stream', index, op.op, 'Reconciliation ' + op.reconciliationId + ' reconciles figure ' + side.key + ' at ' + side.value + ', but the figure was settled at ' + value + '.');
          }
        }
        // Two figures read as of different dates differ by the time between them as well.
        const dates = [op.left, op.right].map((side) => figureAsOf.get(side.key));
        if (known && (dates[0] === undefined || dates[1] === undefined || dates[0] !== dates[1])) {
          flag('contradicted-by-stream', index, op.op, 'Reconciliation ' + op.reconciliationId + ' compares figure ' + op.left.key + ' as of ' + (dates[0] ?? 'no date') + ' with figure ' + op.right.key + ' as of ' + (dates[1] ?? 'no date') + '; two figures are reconciled as of the same date.');
        }
        if (known) {
          const side = (reconciled: {key: string; value: number}): ReconciledSide => ({...reconciled, built: figureBuilt.get(reconciled.key)});
          reconciliations.set(op.reconciliationId, {stageId: stageOfRegion(op.regionId), left: side(op.left), right: side(op.right)});
        }
        break;
      }
      case 'scenario.set': {
        if (!stages.has(op.stageId)) {
          flag('unknown-reference', index, op.op, 'Scenario ' + op.scenarioId + ' belongs to stage ' + op.stageId + ', which the program does not have.');
          break;
        }
        if (!needStarted(index, op.op, op.stageId)) break;
        if (scenarios.has(op.scenarioId)) {
          flag('duplicate-definition', index, op.op, 'Scenario ' + op.scenarioId + ' was already set; a person changes it with scenario.changed.');
          break;
        }
        scenarios.set(op.scenarioId, {
          stageId: op.stageId,
          steps: op.steps,
          shown: new Set(op.series.flatMap((series) => series.points.map((point) => point.stepId))),
          leaves: new Map(op.steps.filter((step) => step.op === 'input' || step.op === 'constant').map((step) => [step.stepId, {baseline: step.baseline, scenario: step.scenario}])),
          changes: new Map(),
        });
        // The stage's scenario regions now hold the scenario, so they can be handed over.
        for (const kind of ['scenario-inputs', 'scenario-series', 'gap'] as const) {
          const region = stageRegion.get(op.stageId + '\u0000' + kind);
          if (region !== undefined) regionsWithContent.add(region);
        }
        break;
      }
      case 'scenario.changed': {
        const scenario = scenarios.get(op.scenarioId);
        if (!scenario) {
          flag('unknown-reference', index, op.op, 'No scenario ' + op.scenarioId + ' was set.');
          break;
        }
        const step = scenario.steps.find((entry) => entry.stepId === op.stepId);
        if (!step || step.op !== 'input') {
          flag('unknown-reference', index, op.op, 'Scenario ' + op.scenarioId + ' has no input ' + op.stepId + (step ? '; it is a ' + step.op + ', and a person changes an input' : '') + '.');
          break;
        }
        if (scenario.changes.has(op.changeId)) {
          flag('duplicate-definition', index, op.op, 'Change ' + op.changeId + ' was already made to scenario ' + op.scenarioId + '.');
          break;
        }
        if (op.requestId !== undefined) {
          const request = requests.get(op.requestId);
          if (!request || request.kind !== 'scenario' || request.scenarioId !== op.scenarioId) {
            flag('unknown-reference', index, op.op, 'No request ' + op.requestId + ' asked for a change to scenario ' + op.scenarioId + '.');
            break;
          }
          if (request.answered) {
            flag('duplicate-definition', index, op.op, 'Request ' + op.requestId + ' was already answered.');
            break;
          }
          request.answered = true;
        }
        const before = scenario.leaves.get(op.stepId)!;
        const after = {baseline: op.baseline ?? before.baseline, scenario: op.scenario ?? before.scenario};
        scenario.leaves.set(op.stepId, after);
        scenario.changes.set(op.changeId, {
          changeId: op.changeId,
          stepId: op.stepId,
          byOperator: op.by.kind === 'operator',
          moved: after.baseline !== before.baseline || after.scenario !== before.scenario,
          leaves: new Map(scenario.leaves),
          recalculated: 'no',
        });
        break;
      }
      case 'scenario.recalculated': {
        const scenario = scenarios.get(op.scenarioId);
        const change = scenario?.changes.get(op.changeId);
        if (!scenario || !change) {
          flag('unknown-reference', index, op.op, 'No change ' + op.changeId + ' was made to scenario ' + op.scenarioId + '.');
          break;
        }
        if (change.recalculated !== 'no') {
          flag('duplicate-definition', index, op.op, 'Change ' + op.changeId + ' to scenario ' + op.scenarioId + ' was already recalculated.');
          break;
        }
        const problem = recalculationProblem(scenario, change, op.steps);
        change.recalculated = problem ? 'contradicted' : 'recomputes';
        if (problem) flag('contradicted-by-stream', index, op.op, 'The recalculation of change ' + op.changeId + ' to scenario ' + op.scenarioId + ' ' + problem + '.');
        break;
      }
      case 'definition.set': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'definition', 'definition')) break;
        regionsWithContent.add(op.regionId);
        definitions.set(op.definitionId, {
          version: (definitions.get(op.definitionId)?.version ?? 0) + 1,
          types: fieldTypes(op.fields),
          classes: op.classes,
          classIds: new Set(op.classes.map((rule) => rule.classId)),
          covers: op.covers ?? [],
        });
        const content = taughtContent(op);
        if (taught.get(op.definitionId) !== content) revise(op.definitionId);
        taught.set(op.definitionId, content);
        break;
      }
      case 'cases.classified': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'cases', 'classification')) break;
        const definition = definitions.get(op.definitionId);
        if (!definition) {
          flag('unknown-reference', index, op.op, 'No definition ' + op.definitionId + ' was set.');
          break;
        }
        const problems = op.cases.flatMap((entry) => caseProblem(definition, entry) ?? []);
        if (problems.length) {
          flag('contradicted-by-stream', index, op.op, 'Definition ' + op.definitionId + ' does not classify its cases as stated: ' + problems.slice(0, 3).join('; ') + '.');
          break;
        }
        regionsWithContent.add(op.regionId);
        classifications.push({definitionId: op.definitionId, version: definition.version, stageId: stageOfRegion(op.regionId), cases: op.cases.map((entry) => ({caseId: entry.caseId, classId: entry.classId, facts: entry.facts, records: recordsOf(entry.receipts)}))});
        const before = examples.get(op.definitionId) ?? NO_EXAMPLES;
        if (op.cases.some((entry) => showsNewExample(before, entry, definition.types))) revise(op.definitionId);
        examples.set(op.definitionId, withExamples(before, op.cases));
        break;
      }
      case 'teaching.checked': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'teaching-check', 'teaching check')) break;
        const definition = definitions.get(op.definitionId);
        if (!definition) {
          flag('unknown-reference', index, op.op, 'No definition ' + op.definitionId + ' was set.');
          break;
        }
        // The check states each case's class as the definition gives it, and a person's answer as
        // the person gave it to the request that asked them.
        const problems: string[] = [];
        for (const entry of op.cases) {
          const problem = caseProblem(definition, entry);
          if (problem) problems.push(problem);
          if (!('requestId' in entry.answer)) continue;
          const answer = entry.answer;
          const binding = answerProblem({...entry, answer}, op.definitionId, requests.get(answer.requestId), taughtRequests, definition.types);
          if (binding) problems.push(binding);
        }
        if (problems.length) {
          flag('contradicted-by-stream', index, op.op, 'The teaching check of definition ' + op.definitionId + ' does not hold as stated: ' + problems.slice(0, 3).join('; ') + '.');
          break;
        }
        for (const entry of op.cases) if ('requestId' in entry.answer) taughtRequests.add(entry.answer.requestId);
        // Whether it shows what the criterion asks: agreed examples of the definition as it stands
        // came first; each case is unseen among them and the facts settled so far, its facts
        // compared by value; and each answer is the definition's class. A wrong answer is a result
        // the job can act on, as N09 revises its examples, not a broken operation.
        const shown = examples.get(op.definitionId) ?? NO_EXAMPLES;
        const agreed = classifications.some((entry) => entry.definitionId === op.definitionId && entry.version === definition.version);
        const findings = agreed
          ? op.cases.flatMap((entry) => readTaughtCase(entry, shown, factRecords, definition.types).finding ?? [])
          : [noAgreedExamples(op.definitionId)];
        regionsWithContent.add(op.regionId);
        teachings.push({definitionId: op.definitionId, version: definition.version, revision: revisions.get(op.definitionId) ?? 0, stageId: stageOfRegion(op.regionId), finding: findings[0] ?? null});
        break;
      }
      case 'check.set': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'check', 'check')) break;
        regionsWithContent.add(op.regionId);
        checks.set(op.checkId, {
          version: (checks.get(op.checkId)?.version ?? 0) + 1,
          stageId: stageOfRegion(op.regionId),
          fires: op.fires,
          persistence: op.persistence,
          series: op.series,
          types: fieldTypes(op.measures),
        });
        checkStages.push(stageOfRegion(op.regionId));
        break;
      }
      case 'check.replayed': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'alert-history', 'replay')) break;
        const check = checks.get(op.checkId);
        if (!check) {
          flag('unknown-reference', index, op.op, 'No check ' + op.checkId + ' was set.');
          break;
        }
        const unread = op.observations.flatMap((observation) => factsIssues(observation.values, check.types).map((issue) => 'observation ' + observation.key + ' ' + issue));
        if (unread.length) {
          flag('contradicted-by-stream', index, op.op, 'The replay of check ' + op.checkId + ' does not state its measures: ' + unread.slice(0, 3).join('; ') + '.');
          break;
        }
        // A check on times fires on observations in time order, one step apart: a replay in
        // another order, or with observations left out, does not show where it fires.
        const order = seriesIssue(check.series, op.observations.map((observation) => observation.at));
        if (order) {
          flag('contradicted-by-stream', index, op.op, 'The replay of check ' + op.checkId + ' is not the series the check reads: ' + order + '.');
          break;
        }
        const fired = firings(check.fires, check.persistence, op.observations.map((observation) => observation.values));
        const wrong = op.observations.findIndex((observation, at) => observation.fired !== fired[at]);
        if (wrong !== -1) {
          const observation = op.observations[wrong]!;
          flag('contradicted-by-stream', index, op.op, 'The replay of check ' + op.checkId + ' says it ' + (observation.fired ? 'fires' : 'stays quiet') + ' at ' + observation.key
            + ', but its condition' + (check.persistence > 1 ? ', held ' + check.persistence + ' observations in a row,' : '') + (fired[wrong] ? ' fires there' : ' does not fire there') + '.');
          break;
        }
        regionsWithContent.add(op.regionId);
        replays.push({checkId: op.checkId, version: check.version, stageId: stageOfRegion(op.regionId), observations: op.observations.map(({key, truth, fired: firedThere}) => ({key, truth, fired: firedThere}))});
        break;
      }
      case 'facts.settled': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'brief', 'fact')) break;
        const repeated = op.facts.filter((fact) => settledFacts.has(fact.factId)).map((fact) => fact.factId);
        if (repeated.length) {
          flag('duplicate-definition', index, op.op, 'Fact ' + repeated.slice(0, 5).join(', ') + ' was already settled; a fact is settled once, and a correction is a new fact.');
          break;
        }
        for (const fact of op.facts) {
          settledFacts.set(fact.factId, {text: fact.text});
          for (const record of recordsOf(fact.receipts)) factRecords.add(record);
        }
        prepared.push(stageOfRegion(op.regionId));
        regionsWithContent.add(op.regionId);
        break;
      }
      case 'draft.written': {
        if (!needRegion(index, op.op, op.regionId) || !regionIs(index, op.op, op.regionId, 'draft', 'draft')) break;
        const unknown = [...new Set(op.sentences.flatMap((sentence) => sentence.cites).filter((id) => !settledFacts.has(id)))];
        if (unknown.length) {
          flag('unknown-reference', index, op.op, 'Draft ' + op.draftId + ' cites ' + unknown.slice(0, 5).join(', ') + ', which no facts.settled settled.');
          break;
        }
        if (op.variantOf !== undefined && !drafts.has(op.variantOf)) {
          flag('unknown-reference', index, op.op, 'Draft ' + op.draftId + ' is a variant of draft ' + op.variantOf + ', which was not written.');
          break;
        }
        drafts.set(op.draftId, {
          version: (drafts.get(op.draftId)?.version ?? 0) + 1,
          stageId: stageOfRegion(op.regionId),
          title: op.title,
          audience: op.audience,
          sentences: op.sentences,
          claims: null,
        });
        prepared.push(stageOfRegion(op.regionId));
        regionsWithContent.add(op.regionId);
        break;
      }
      case 'claims.checked': {
        const draft = drafts.get(op.draftId);
        if (!draft) {
          flag('unknown-reference', index, op.op, 'No draft ' + op.draftId + ' was written.');
          break;
        }
        // One check per sentence of the latest version, each sentence once.
        const indexes = op.sentences.map((sentence) => sentence.index).sort((a, b) => a - b);
        if (indexes.length !== draft.sentences.length || indexes.some((value, at) => value !== at)) {
          flag('contradicted-by-stream', index, op.op, 'The claims check of draft ' + op.draftId + ' covers sentences ' + indexes.join(', ') + '; its latest version has ' + draft.sentences.length + ', each checked once.');
          break;
        }
        draft.claims = [...op.sentences].sort((a, b) => a.index - b.index).map((sentence) => ({supported: sentence.supported}));
        break;
      }
      case 'narrative.done': {
        needRegion(index, op.op, op.regionId);
        break;
      }
      case 'narrative.delta': {
        if (needRegion(index, op.op, op.regionId)) {
          // Prose cites only what its own text names, up to and including this delta.
          const field = op.regionId + '\u0000' + op.field;
          const text = (narrativeText.get(field) ?? '') + op.text;
          narrativeText.set(field, text);
          const unnamed = op.cites.filter((id) => !namesId(text, id));
          if (unnamed.length) {
            flag('unsupported-cite', index, op.op, 'The ' + op.field + ' of region ' + op.regionId + ' cites ' + unnamed.slice(0, 5).join(', ') + ', which its text does not name.');
          }
          if (op.text.trim()) regionsWithContent.add(op.regionId);
        }
        break;
      }
      case 'gate.requested': {
        if (gates.has(op.gateId)) {
          flag('duplicate-definition', index, op.op, 'Gate ' + op.gateId + ' was already requested.');
          break;
        }
        if (!stages.has(op.stageId)) flag('unknown-reference', index, op.op, 'Gate ' + op.gateId + ' belongs to stage ' + op.stageId + ', which the program does not have.');
        needStarted(index, op.op, op.stageId);
        const gate: GateState = {
          gateId: op.gateId, stageId: op.stageId, digest: op.action.digest, actionKind: op.action.kind,
          writes: new Map(op.preview.writes.map((write) => [placeKey(write), write])),
          controls: new Map((op.controls ?? []).map((control) => [placeKey(control), control])),
          replayClaimed: op.replay.agrees && op.replay.differences.length === 0, replay: null,
          answer: null, applied: 0, allowed: 0, readBack: false, readbackClaimed: false, readback: null,
        };
        // The replay ran over at least the records its preview writes (review L3).
        const writtenRecords = new Set(op.preview.writes.map((write) => write.object + '\u0000' + write.recordId)).size;
        if (op.replay.replayed < writtenRecords) {
          flag('contradicted-by-stream', index, op.op, 'Gate ' + op.gateId + '\'s replay says it replayed ' + op.replay.replayed + ' records, but its preview writes to ' + writtenRecords + '.');
        }
        if (op.replay.read !== undefined) {
          gate.replay = compareRead(gate, op.replay.read, op.replay.changed, 'the replay');
          // The replay's own claim must agree with its values.
          const part = replayPart(gate);
          if (gate.replayClaimed && part?.contradicts) {
            flag('contradicted-by-stream', index, op.op, 'Gate ' + op.gateId + '\'s replay says it agrees with the preview, but ' + part.reason + '.');
          } else if (!gate.replayClaimed && part === null) {
            flag('contradicted-by-stream', index, op.op, 'Gate ' + op.gateId + '\'s replay says it disagrees with the preview, but its values agree with it.');
          }
        }
        gates.set(op.gateId, gate);
        gateOrder.push(op.gateId);
        // The stage's write-set region now holds the previewed writes, so it can be handed over.
        const writeSet = stageRegion.get(op.stageId + '\u0000write-set');
        if (writeSet !== undefined) regionsWithContent.add(writeSet);
        break;
      }
      case 'gate.answered': {
        const gate = gates.get(op.gateId);
        if (!gate) {
          flag('unknown-reference', index, op.op, 'No gate ' + op.gateId + ' was requested.');
          break;
        }
        if (op.by.kind !== 'operator') {
          flag('gate-answer-producer', index, op.op, 'Only a person answers a gate.');
          break;
        }
        if (gate.answer !== null) {
          flag('gate-answered-twice', index, op.op, 'Gate ' + op.gateId + ' was already answered ' + gate.answer + '; a gate takes one answer.');
          break;
        }
        if (op.digest !== gate.digest) {
          flag('unbound-write', index, op.op, 'The answer names a different action than gate ' + op.gateId + ' requested.');
          break;
        }
        gate.answer = op.answer;
        break;
      }
      case 'write.applied': {
        const gate = gates.get(op.gateId);
        if (gate) gate.applied += 1;
        if (!gate || gate.answer !== 'approved' || gate.digest !== op.digest) {
          flag('unbound-write', index, op.op, 'A write ran without approval of its exact action at gate ' + op.gateId + '.');
        } else if (gate.allowed > 0) {
          flag('unbound-write', index, op.op, 'Gate ' + op.gateId + '\'s approval was already used; one approval allows one write.');
        } else if (op.applied !== gate.writes.size) {
          // The approval covers the write set it was shown, whole.
          flag('unbound-write', index, op.op, 'Gate ' + op.gateId + ' approved a write set of ' + gate.writes.size + ' writes; ' + op.applied + ' were applied.');
        } else {
          gate.allowed = 1;
        }
        break;
      }
      case 'readback.checked': {
        const gate = gates.get(op.gateId);
        if (!gate) flag('unknown-reference', index, op.op, 'No gate ' + op.gateId + ' was requested.');
        else if (gate.applied === 0) flag('unknown-reference', index, op.op, 'Nothing was written at gate ' + op.gateId + ' to read back.');
        // One write, one readback: a later readback cannot replace what the first one found
        // (review H1).
        else if (gate.readBack) flag('duplicate-definition', index, op.op, 'Gate ' + op.gateId + ' was already read back; a write is read back once.');
        else {
          gate.readBack = true;
          gate.readbackClaimed = op.matches && op.differences.length === 0;
          gate.readback = op.read === undefined ? null : compareRead(gate, op.read, op.changed, 'the readback');
          // `checked` counts the writes the readback read (review L3).
          if (op.read !== undefined) {
            const readWrites = op.read.filter((value) => gate.writes.has(placeKey(value))).length;
            if (op.checked !== readWrites) {
              flag('contradicted-by-stream', index, op.op, 'Gate ' + op.gateId + '\'s readback says it checked ' + op.checked + ' writes, but it read ' + readWrites + ' of them.');
            }
          }
          // `matches` speaks for the write set; it must agree with the values read.
          const writes = gate.readback?.writes;
          if (gate.readback && gate.readbackClaimed && writes?.contradicts) {
            flag('contradicted-by-stream', index, op.op, 'Gate ' + op.gateId + '\'s readback says it matches the write set, but ' + writes.reason + '.');
          } else if (gate.readback && !gate.readbackClaimed && writes === null) {
            flag('contradicted-by-stream', index, op.op, 'Gate ' + op.gateId + '\'s readback says it does not match, but every write reads its new value.');
          }
        }
        break;
      }
      case 'criterion.checked': {
        const state = criteria.get(op.criterionId);
        if (!state) {
          flag('unknown-reference', index, op.op, 'No criterion ' + op.criterionId + ' in the job frame or its amendments.');
          break;
        }
        if (op.by.kind === 'generation') break;
        const kind = state.criterion.check.kind;
        const allowed: readonly string[] = CHECKED_BY[kind];
        if (!allowed.includes(op.by.kind)) {
          flag('criterion-checker', index, op.op, 'A ' + kind + ' criterion is checked by ' + allowed.join(' or ') + ', not ' + op.by.kind + '.');
          break;
        }
        // A person's attestation answers the request that asked for it, once.
        if (kind === 'operator-attests' || op.requestId !== undefined) {
          const request = op.requestId === undefined ? undefined : requests.get(op.requestId);
          if (!request || request.kind !== 'attest' || request.criterionId !== op.criterionId) {
            flag('unknown-reference', index, op.op, 'No request asked a person to attest ' + op.criterionId + '; an attestation answers its request.');
            break;
          }
          if (request.answered) {
            flag('duplicate-definition', index, op.op, 'Request ' + op.requestId + ' was already answered.');
            break;
          }
          request.answered = true;
        }
        latestCheck.set(op.criterionId, op.met);
        const checking = criterionStage.get(op.criterionId);
        checkedInStage.set(op.criterionId, checking !== undefined && startedStages.has(checking));
        break;
      }
      case 'input.requested': {
        if (!stages.has(op.stageId)) {
          flag('unknown-reference', index, op.op, 'No stage ' + op.stageId + ' in the program.');
          break;
        }
        if (!needStarted(index, op.op, op.stageId)) break;
        if (requests.has(op.requestId)) {
          flag('duplicate-definition', index, op.op, 'Request ' + op.requestId + ' was already made.');
          break;
        }
        const check = criteria.get(op.criterionId)?.criterion.check;
        if (!check) {
          flag('unknown-reference', index, op.op, 'No criterion ' + op.criterionId + ' for the request to answer.');
          break;
        }
        // An attestation is asked for an operator-attests criterion; values for the fields a
        // fields-recorded criterion names.
        if (op.kind === 'attest' && check.kind !== 'operator-attests') {
          flag('unknown-reference', index, op.op, 'Criterion ' + op.criterionId + ' is a ' + check.kind + ' check, not one a person attests.');
          break;
        }
        if (op.kind === 'fields') {
          // Values for a fields-recorded criterion's fields; or, on the hand-off criterion of a
          // stage that decides a next contact, the one field its rule names, asked when the
          // records leave the contact open (M11).
          const nextContact = configured(op.stageId);
          const handedOver = nextContact?.config.nextContact !== undefined
            && (nextContact.config.handoffs ?? []).some((part) => nextContact.job + '.' + part.criterion === op.criterionId && part.region === 'table');
          const named: readonly string[] = check.kind === 'fields-recorded' ? check.fields
            : check.kind === 'handoff-prepared' && handedOver ? [nextContact!.config.nextContact!.field] : [];
          const unknown = (op.fields ?? []).filter((field) => !named.includes(field));
          if (!named.length || unknown.length) {
            flag('unknown-reference', index, op.op, 'Criterion ' + op.criterionId + ' does not record ' + (unknown.length ? unknown.join(', ') : 'fields') + '.');
            break;
          }
        }
        // A change to a scenario is asked for the criterion that it recalculates, of a scenario
        // the job has set.
        if (op.kind === 'scenario') {
          if (check.kind !== 'scenario-recalculates') {
            flag('unknown-reference', index, op.op, 'Criterion ' + op.criterionId + ' is a ' + check.kind + ' check, not one a changed scenario meets.');
            break;
          }
          if (!scenarios.has(op.scenarioId!)) {
            flag('unknown-reference', index, op.op, 'No scenario ' + op.scenarioId + ' was set.');
            break;
          }
        }
        // A person classifies a case for the teaching check, by a definition the job has set, on
        // the facts that definition reads.
        let classIds: ReadonlySet<string> = new Set();
        if (op.kind === 'classify') {
          if (check.kind !== 'teaching-check') {
            flag('unknown-reference', index, op.op, 'Criterion ' + op.criterionId + ' is a ' + check.kind + ' check, not one a classified case meets.');
            break;
          }
          const definition = definitions.get(op.definitionId!);
          if (!definition) {
            flag('unknown-reference', index, op.op, 'No definition ' + op.definitionId + ' was set.');
            break;
          }
          const issues = factsIssues(op.case!.facts, definition.types);
          if (issues.length) {
            flag('contradicted-by-stream', index, op.op, 'Request ' + op.requestId + ' asks about case ' + op.case!.caseId + ', which ' + issues[0] + '.');
            break;
          }
          classIds = definition.classIds;
        }
        requests.set(op.requestId, {
          kind: op.kind, criterionId: op.criterionId, fields: op.fields ?? [], scenarioId: op.scenarioId,
          definitionId: op.definitionId, classIds, case: op.case, answered: false, answer: undefined,
        });
        break;
      }
      case 'fields.recorded': {
        if (!stages.has(op.stageId)) {
          flag('unknown-reference', index, op.op, 'No stage ' + op.stageId + ' in the program.');
          break;
        }
        if (!needStarted(index, op.op, op.stageId)) break;
        // An answer to a request comes from the person asked, for the fields and subject asked.
        if (op.requestId !== undefined) {
          const request = requests.get(op.requestId);
          const check = request ? criteria.get(request.criterionId)?.criterion.check : undefined;
          // A person's classification of a case answers its request, and records nothing a
          // criterion's fields count.
          if (request?.kind === 'classify') {
            if (op.by.kind !== 'operator') {
              flag('wrong-producer', index, op.op, 'Request ' + op.requestId + ' asked a person; its answer comes from the operator, not ' + op.by.kind + '.');
              break;
            }
            if (request.answered) {
              flag('duplicate-definition', index, op.op, 'Request ' + op.requestId + ' was already answered.');
              break;
            }
            const value = op.values.length === 1 && op.values[0]!.field === CLASS_FIELD ? op.values[0]!.value : undefined;
            if (value === undefined || op.subject !== request.case!.caseId) {
              flag('unknown-reference', index, op.op, 'Request ' + op.requestId + ' asked a person to classify case ' + request.case!.caseId + '; its answer records the ' + CLASS_FIELD + ' of that case alone.');
              break;
            }
            if (!request.classIds.has(value)) {
              flag('unknown-reference', index, op.op, 'Request ' + op.requestId + ' was answered ' + value + ', which is not a class of definition ' + request.definitionId + '.');
              break;
            }
            request.answered = true;
            request.answer = value;
            break;
          }
          if (!request || request.kind !== 'fields') {
            flag('unknown-reference', index, op.op, 'No request for values ' + op.requestId + ' was made.');
            break;
          }
          if (op.by.kind !== 'operator') {
            flag('wrong-producer', index, op.op, 'Request ' + op.requestId + ' asked a person; its answer comes from the operator, not ' + op.by.kind + '.');
            break;
          }
          if (request.answered) {
            flag('duplicate-definition', index, op.op, 'Request ' + op.requestId + ' was already answered.');
            break;
          }
          const unasked = op.values.map((value) => value.field).filter((field) => !request.fields.includes(field));
          // The subject a request's answer is recorded for: a fields-recorded criterion's own, or
          // the recipients of the hand-off a next contact is asked for.
          const askedSubject = check?.kind === 'fields-recorded' ? check.subject : check?.kind === 'handoff-prepared' ? check.recipients.join(', ') : undefined;
          if (unasked.length || askedSubject === undefined || askedSubject !== op.subject) {
            flag('unknown-reference', index, op.op, 'Request ' + op.requestId + ' did not ask for ' + (unasked.length ? unasked.join(', ') : 'values') + ' of ' + op.subject + '.');
            break;
          }
          request.answered = true;
        }
        for (const value of op.values) {
          recorded.push({stageId: op.stageId, subject: op.subject, field: value.field, value: value.value, requestId: op.requestId, byOperator: op.by.kind === 'operator',
            by: op.by.kind, sourced: op.by.kind === 'operator' || value.receipts.length > 0});
        }
        break;
      }
      case 'handoff.prepared': {
        if (!stages.has(op.stageId)) {
          flag('unknown-reference', index, op.op, 'No stage ' + op.stageId + ' in the program.');
          break;
        }
        if (!needStarted(index, op.op, op.stageId)) break;
        // A hand-off names what it hands over: a ledger's rows, selected by their outcomes; a
        // region that is not a ledger and holds something; or nothing, with the reason (the
        // schema requires it).
        if (op.regionId !== undefined) {
          if (!needRegion(index, op.op, op.regionId)) break;
          const ledger = ledgers.get(op.regionId);
          if (ledger && op.outcomes === undefined) {
            flag('handoff-selection', index, op.op, 'Hand-off ' + op.handoffId + ' hands over ledger ' + op.regionId + ' whole; a ledger\'s rows are handed over by the outcomes they have.');
            break;
          }
          if (!ledger && op.outcomes !== undefined) {
            flag('unknown-reference', index, op.op, 'Hand-off ' + op.handoffId + ' selects rows of region ' + op.regionId + ' by outcome; only a ledger\'s rows are selected by outcome.');
            break;
          }
          if (op.keys !== undefined) {
            const resolved = resolvedKeys.get(op.regionId) ?? new Set<string>();
            const unresolved = op.keys.filter((key) => !resolved.has(key));
            if (unresolved.length) {
              flag('unknown-reference', index, op.op, 'Hand-off ' + op.handoffId + ' names rows ' + unresolved.slice(0, 5).join(', ') + ' that region ' + op.regionId + ' never resolved.');
              break;
            }
          }
          if (ledger && op.outcomes !== undefined) {
            // Rows selected by outcome: the selection is read from the ledger's own rows, once it
            // has resolved them all, and the hand-off must hand over exactly those rows.
            const declared = ledger.outcomes;
            const undeclared = declared ? op.outcomes.filter((outcome) => !declared.has(outcome)) : op.outcomes;
            if (undeclared.length) {
              flag('unknown-reference', index, op.op, 'Hand-off ' + op.handoffId + ' selects ' + undeclared.join(', ') + ', which region ' + op.regionId + (declared ? ' does not declare as an outcome.' : ' does not declare; it declares no outcomes.'));
              break;
            }
            const rows = ledgerRows.get(op.regionId) ?? new Map<number, {key: string | undefined; disposition: string | undefined}>();
            if (rows.size < ledger.total) {
              flag('frame-order', index, op.op, 'Hand-off ' + op.handoffId + ' selects rows of region ' + op.regionId + ' by outcome after ' + rows.size + ' of its ' + ledger.total + ' rows were resolved; select once all are.');
              break;
            }
            const chosen = [...rows.values()].filter((row) => row.disposition !== undefined && op.outcomes!.includes(row.disposition));
            const selected = [...new Set(chosen.flatMap((row) => (row.key === undefined ? [] : [row.key])))];
            const unlisted = chosen.filter((row) => row.key === undefined).length;
            const given = new Set(op.keys ?? []);
            const missing = selected.filter((key) => !given.has(key));
            const extra = [...given].filter((key) => !selected.includes(key));
            if (missing.length || extra.length || unlisted) {
              flag('contradicted-by-stream', index, op.op, 'Hand-off ' + op.handoffId + (op.keys === undefined ? ' says region ' + op.regionId + ' has no rows' : ' does not hand over exactly the rows of region ' + op.regionId)
                + ' with outcome ' + op.outcomes.join(' or ') + (missing.length ? '; it leaves out ' + missing.slice(0, 5).join(', ') : '') + (extra.length ? '; it adds ' + extra.slice(0, 5).join(', ') : '')
                + (unlisted ? '; ' + unlisted + ' of them ' + (unlisted === 1 ? 'has' : 'have') + ' no key to hand over by' : '') + '.');
              break;
            }
            selections.push({handoffId: op.handoffId, regionId: op.regionId, outcomes: new Set(op.outcomes)});
          } else if (!regionsWithContent.has(op.regionId)) {
            flag('unknown-reference', index, op.op, 'Hand-off ' + op.handoffId + ' hands over region ' + op.regionId + ', which holds nothing yet.');
            break;
          }
        }
        // A configured stage declares its hand-offs part by part; this one must carry out the part
        // for the recipients it names.
        const stage = configured(op.stageId);
        if (stage) {
          const parts = stage.config.handoffs ?? [];
          // Two parts may go to the same people when each hands over its own region, as M14 gives
          // the managers both the assumptions and the gaps; a hand-off carries out the part whose
          // region, and rows, it hands over.
          const forThem = parts.flatMap((part, at) => (recipientsKey(part.recipients) === recipientsKey(op.recipients) ? [{part, at}] : []));
          if (!forThem.length) {
            flag('handoff-selection', index, op.op, 'Hand-off ' + op.handoffId + ' goes to ' + op.recipients.join(', ') + '; stage ' + op.stageId + '\'s configuration declares no part for them.');
            break;
          }
          const carries = (part: HandoffPart) => op.regionId !== undefined && op.regionId === stageRegion.get(stage.job + '.' + part.from + '\u0000' + part.region)
            && sameJson([...(op.outcomes ?? [])].sort(), [...(part.outcomes ?? [])].sort());
          const match = forThem.find(({part}) => carries(part));
          if (!match) {
            const given = op.regionId === undefined ? 'nothing' : op.outcomes ? 'the rows of ' + op.regionId + ' with outcome ' + op.outcomes.join(' or ') : 'region ' + op.regionId;
            flag('handoff-selection', index, op.op, 'Hand-off ' + op.handoffId + ' to ' + op.recipients.join(', ') + ' hands over ' + given + '; stage ' + op.stageId + ' declares ' + forThem.map(({part}) => describePart(stage.job, part)).join(' or ') + '.');
            break;
          }
          carriedOut.add(op.stageId + '#' + match.at);
        }
        handoffs.push({stageId: op.stageId, recipients: op.recipients});
        break;
      }
      case 'job.ended': {
        ended = true;
        if (op.outcome !== 'done') break;
        // Done is reached with every question the job asked answered: an answer it went on without
        // proves nothing it asked for.
        for (const [requestId, request] of requests) {
          if (!request.answered) flag('done-without-criteria', index, op.op, 'Done although request ' + requestId + ', for criterion ' + request.criterionId + ', was never answered.');
        }
        const reported = new Map(op.criteria.map((result) => [result.criterionId, result.met]));
        for (const [id, state] of criteria) {
          if (latestCheck.get(id) !== true) {
            flag('done-without-criteria', index, op.op, 'Done although criterion ' + id + ' was not checked met.');
          } else {
            const disagreement = corroborated(state.criterion);
            if (disagreement) flag('contradicted-by-stream', index, op.op, 'Criterion ' + id + ' was checked met, but ' + disagreement + '.');
          }
          if (!reported.has(id)) flag('done-without-criteria', index, op.op, 'The end does not report criterion ' + id + '.');
          const confirmation = state.confirmation;
          if (confirmation.kind === 'criteria' && !confirmedCriteria.has(id)) {
            flag('unconfirmed-criteria', index, op.op, 'Done on ' + state.criterion.source + ' criterion ' + id + ' that no person confirmed.');
          }
          if (confirmation.kind === 'proposal' && !proposals.get(confirmation.proposal)?.confirmed) {
            flag('unconfirmed-criteria', index, op.op, 'Done on criterion ' + id + ' from proposal ' + confirmation.proposal + ', which no person confirmed.');
          }
        }
        // A done ending reports every criterion met (the contract refuses anything else), so a
        // report that differs from the last check was already flagged above.
        for (const id of reported.keys()) {
          if (!criteria.has(id)) flag('unknown-reference', index, op.op, 'The end reports criterion ' + id + ', which the job never had.');
        }
        break;
      }
      default:
        break;
    }
  });
  violations.push(...carryViolations(input, options), ...gateStageViolations(input, options));
  return {
    violations,
    corroborate: (criterionId) => {
      const state = criteria.get(criterionId);
      if (!state) return 'the job has no criterion ' + criterionId;
      if (!latestCheck.has(criterionId)) return 'the stream never checked it';
      return corroborated(state.criterion);
    },
  };
}

// ADR 0004: a run is decision-led when no generative model made a substantive judgment, and
// mixed when one did. Generative involvement is recorded by purpose either way.
export function classifyRun(ops: readonly AnyOp[], options: CheckOptions = {}): {run: 'decision-led' | 'mixed'; generative: Record<string, number>} {
  const generative: Record<string, number> = {};
  for (const op of ops) {
    if (op.by.kind !== 'generation') continue;
    const purpose = op.by.purpose ?? 'unrecorded';
    generative[purpose] = (generative[purpose] ?? 0) + 1;
  }
  const mixed = checkStream(ops, options).some((violation) => violation.rule === 'generated-judgment');
  return {run: mixed ? 'mixed' : 'decision-led', generative};
}

// The producer table, for tests and for the surface's labels.
export const OPERATION_PRODUCERS: Readonly<Record<AnyOp['op'], readonly ProducerKind[]>> = PRODUCED_BY;
