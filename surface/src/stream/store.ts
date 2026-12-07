// The job store: a pure reducer over the operation stream, plus the selectors the canvas
// reads. No React imports here — the canvas subscribes through a small store wrapper
// (JobStore) with useSyncExternalStore.
//
// An operation that refers to a region, stage, gate or criterion that does not exist is an
// error state, never ignored. Once the state carries an error, further operations are not
// applied: the stream is corrupt until a new job starts.
import {CLASS_FIELD, fieldTypes} from '../contracts/stream.ts';
import type {
  CaseStep, CaseValues, CoreOp, Criterion, CriterionResult, Difference, FieldSpec, JobFrame, Producer, Program,
  Receipt, ReadValue, RegionSpec, RowOutcome, SettledFact, Series, Stage, Step, TimelineEvent, Write, WriteSet,
} from '../contracts/stream.ts';
import {placeKey} from '../contracts/stream.ts';
import {sameNumber} from '../contracts/construction.ts';
import {failureRuns, holds} from '../contracts/predicate.ts';
import {answerProblem, NO_EXAMPLES, noAgreedExamples, readTaughtCase, showsNewExample, taughtContent, teachingNow, withExamples, type ExamplesShown} from '../contracts/teaching.ts';
import type {Condition, Facts, FieldType} from '../contracts/predicate.ts';

// The contract exports schemas, not types, for these value shapes; derive them here.
export type ScalarValue = Extract<CoreOp, {op: 'gate.requested'}>['preview']['writes'][number]['before'];
export type WriteValue = Extract<CoreOp, {op: 'gate.requested'}>['preview']['writes'][number];
export type ControlValue = NonNullable<Extract<CoreOp, {op: 'gate.requested'}>['controls']>[number];
export type ReadValueValue = ReadValue;
export type FieldPlaceValue = {recordId: string; object: string; field: string};
export type FieldDifferenceValue = Extract<CoreOp, {op: 'readback.checked'}>['differences'][number];

// The contracts export schemas; these two operation payload types are derived here.
export type GateRequestedOp = Extract<CoreOp, {op: 'gate.requested'}>;
export type InputRequestedOp = Extract<CoreOp, {op: 'input.requested'}>;
export type FieldsRecordedOp = Extract<CoreOp, {op: 'fields.recorded'}>;
export type HandoffPreparedOp = Extract<CoreOp, {op: 'handoff.prepared'}>;
export type ScenarioSetOp = Extract<CoreOp, {op: 'scenario.set'}>;
export type ScenarioChangedOp = Extract<CoreOp, {op: 'scenario.changed'}>;
export type {Difference, Series};
export type LedgerSlotState = {index: number; key: string; cells: string[]};
// The run's steering state. Its capability is never kept here: the client holds it.
type ControlsState = {
  runId: string;
  pending: number;
  finished: number;
  owner: {field: string | null; blank: number; filled: number};
};

export interface StreamError {
  message: string;
  // The 1-based NDJSON line the invalid operation came from; a reducer-side dangling
  // reference has no line of its own, the client fills it in.
  line?: number;
  // Set when trying the same start again can help (a 503: the models are still starting).
  retryable?: boolean;
}

export type StageOutcome = 'active' | 'complete' | 'stopped' | 'failed';

// What a stage took from an earlier stage's settled result (ADR 0015), kept on the stage so the
// canvas can show it ("Took 3 rows held back by stage 2").
export interface CarriedPartState {
  as: string;
  from: string;
  // What the part takes, as the op names it (ADR 0015).
  take: Extract<CoreOp, {op: 'stage.carried'}>['take'];
  items: {itemId: string; value?: ScalarValue; receipts: Receipt[]}[];
}

export interface StageState {
  started: boolean;
  outcome: StageOutcome;
  statusText: string | null;
  carried: CarriedPartState[];
}

export interface NarrativeFieldState {
  field: string;
  text: string;
  done: boolean;
  model: string | null;
  cites: string[];
  // Who wrote the text, as its latest delta carried it; null before any text arrives.
  by: Producer | null;
}

export interface GateState {
  requested: GateRequestedOp;
  answer: {answer: 'approved' | 'declined'; digest: string; by: Producer} | null;
}

// What a replay or the readback read, kept whole so the canvas can show the values and
// compare them with the write set and the controls (ADR 0011).
export interface ReadbackState {
  gateId: string;
  matches: boolean;
  checked: number;
  differences: FieldDifferenceValue[];
  read: ReadValueValue[] | null;
  changed: FieldPlaceValue[] | null;
  // The stage that was running when the readback arrived; it may be a later stage than
  // the gate's (A15 reads back in its third stage).
  stageId: string | null;
  // Who read it back: readback.checked's own producer.
  by: Producer;
}

// A figure: one number with the construction it recomputes from (ADR 0012). A figure settled
// again under the same key replaces the earlier one; `previousValue` and `previousConstruction`
// keep what it replaced, so the canvas can show the roll.
export interface FigureState {
  key: string;
  label: string;
  value: number;
  unit: string | undefined;
  asOf: string | undefined;
  construction: Step[];
  regionId: string;
  by: Producer;
  previousValue: number | null;
  previousConstruction: Step[] | null;
  // The figure's place in the stream order, for regions that show several figures.
  sequence: number;
}

// Two figures reconciled: every difference between them, each with its amount, its cause or
// open question, and its owner. `leftConstruction` and `rightConstruction` are the exact
// constructions the figures were built from when they were reconciled, so the canvas can tell
// a figure that still stands from one that rolled or was rebuilt since.
export interface ReconciliationState {
  reconciliationId: string;
  label: string;
  left: {key: string; value: number};
  right: {key: string; value: number};
  differences: Difference[];
  regionId: string;
  by: Producer;
  leftConstruction: Step[] | null;
  rightConstruction: Step[] | null;
}

// One change a person made to a scenario's input: its value in the baseline, the scenario or
// both, and the request it answers when the job asked for one.
export interface ScenarioChangeState {
  changeId: string;
  stepId: string;
  baseline: number | undefined;
  scenario: number | undefined;
  requestId: string | undefined;
  by: Producer;
}

// A scenario against the plan: one construction evaluated for two cases, its series laid out
// by period, every change a person made, and the recalculation each change was followed by.
export interface ScenarioState {
  scenarioId: string;
  stageId: string;
  label: string;
  baselineLabel: string;
  scenarioLabel: string;
  steps: CaseStep[];
  series: Series[];
  changes: ScenarioChangeState[];
  recalculated: Array<{changeId: string; steps: CaseValues[]; by: Producer}>;
  by: Producer;
}

// What the operator answered, kept with the request it answers.
export interface RequestAnswer {
  kind: 'attest' | 'fields' | 'classify' | 'scenario';
  met?: boolean;
  note?: string;
  values?: Array<{field: string; value: string}>;
}

export interface RequestState {
  requested: InputRequestedOp;
  answer: RequestAnswer | null;
  // A classify request: the classes its definition had when the person was asked.
  classes?: readonly string[];
}

// The order the canvas assembles itself in: regions, hand-offs and requests, in the
// order the stream opens them.
export type FlowEntry =
  | {kind: 'region'; regionId: string}
  | {kind: 'handoff'; handoffId: string}
  | {kind: 'request'; requestId: string}
  // A value the job recorded, in the stage it was recorded in: the index into `recorded`.
  | {kind: 'recorded'; index: number};

export interface CauseState {
  causeId: string;
  text: string;
  probability: number | undefined;
  receipts: Receipt[];
}

export interface RegionState {
  spec: RegionSpec;
  stageId: string | null;
  // The latest producer that touched this region, for the header's by-line.
  by: Producer;
  // ledger
  slots: LedgerSlotState[];
  rows: RowOutcome[];
  // The producer of each row, at the row's place in rows (the op that last resolved it).
  rowBy: Producer[];
  done: number;
  total: number | null;
  unit: string | null;
  current: {index: number; key: string} | null;
  // timeline
  events: TimelineEvent[];
  // The producer of each event, by eventId.
  eventBy: Record<string, Producer>;
  divergence: {eventId: string; note: string; by: Producer} | null;
  // narrative
  narrative: NarrativeFieldState[];
  // write-set and gate
  preview: WriteSet | null;
  gate: GateState | null;
  applied: number | null;
  readback: ReadbackState | null;
  // causes and figures, kept for regions this canvas has no component for
  causes: CauseState[];
  // The producer of each cause, by causeId (the op that ranked them).
  causeBy: Record<string, Producer>;
}

// A criterion's check as criterion.checked gave it: the verdict, who checked it and the records
// it rests on.
export interface CheckedCriterion {
  met: boolean;
  note: string | undefined;
  by: Producer;
  evidence: Receipt[];
}

export interface AmendmentState {
  reason: string;
  by: Producer;
}

export interface JobEndState {
  outcome: 'done' | 'stopped' | 'failed' | 'refused';
  reason: string | undefined;
  criteria: CriterionResult[];
  by: Producer;
}

// ------------------------------------------------- define, monitor and communicate (ADR 0013)

// The value shapes these operations carry, derived from the contract's discriminated union.
export type DefinitionSetValue = Extract<CoreOp, {op: 'definition.set'}>;
export type CasesClassifiedValue = Extract<CoreOp, {op: 'cases.classified'}>;
export type TeachingCheckedValue = Extract<CoreOp, {op: 'teaching.checked'}>;
export type CheckSetValue = Extract<CoreOp, {op: 'check.set'}>;
export type CheckReplayedValue = Extract<CoreOp, {op: 'check.replayed'}>;
export type FactsSettledValue = Extract<CoreOp, {op: 'facts.settled'}>;
export type DraftWrittenValue = Extract<CoreOp, {op: 'draft.written'}>;
export type ClaimsCheckedValue = Extract<CoreOp, {op: 'claims.checked'}>;
export type DefinitionClassValue = DefinitionSetValue['classes'][number];
export type CoveredSituationValue = NonNullable<DefinitionSetValue['covers']>[number];
export type ObservationSeriesValue = CheckSetValue['series'];

// One version of a definition, as the stream set it. A definition set again under the same id
// is a new version.
export interface DefinitionVersionState {
  version: number;
  op: DefinitionSetValue;
  by: Producer;
  regionId: string;
}
export interface DefinitionState {
  definitionId: string;
  versions: DefinitionVersionState[];
}
// Cases classified against one version of a definition.
export interface ClassificationState {
  op: CasesClassifiedValue;
  definitionVersion: number;
  by: Producer;
  regionId: string;
}
// A teaching check, with the finding it carries and the revision of the definition it was read
// against. A failed check stands until the definition or its examples are revised.
export interface TeachingCaseFinding {
  caseId: string;
  unseen: boolean;
  correct: boolean;
  finding: string | null;
}
export interface TeachingState {
  op: TeachingCheckedValue;
  definitionVersion: number;
  revision: number;
  by: Producer;
  regionId: string;
  finding: string | null;
  caseFindings: TeachingCaseFinding[];
}
// One version of a monitor check, and one replay of it.
export interface CheckVersionState {
  version: number;
  op: CheckSetValue;
  by: Producer;
  regionId: string;
}
export interface CheckState {
  checkId: string;
  versions: CheckVersionState[];
}
export interface ReplayState {
  op: CheckReplayedValue;
  checkVersion: number;
  by: Producer;
  regionId: string;
}
// A fact settled once, with where it was settled.
export interface FactState {
  fact: SettledFact;
  by: Producer;
  regionId: string;
  order: number;
}
// One version of a draft, and the claims check of a version.
export interface DraftVersionState {
  version: number;
  op: DraftWrittenValue;
  by: Producer;
  regionId: string;
}
export interface DraftState {
  draftId: string;
  versions: DraftVersionState[];
}
export interface ClaimsState {
  op: ClaimsCheckedValue;
  draftVersion: number;
  by: Producer;
}
// What the examples of a definition have shown, for the unseen test (contracts/teaching.ts).
export type ExampleState = ExamplesShown;

// Revisions are counted by the boundary check's own rule (contracts/teaching.ts): setting a
// definition with other content, in any order, or classifying a case not shown before, revises it.
// A failed teaching check stands while its revision is still the definition's.
export interface JobState {
  error: StreamError | null;
  frame: JobFrame | null;
  stages: Stage[];
  stageState: Record<string, StageState>;
  currentStageId: string | null;
  criteria: Criterion[];
  checked: Record<string, CheckedCriterion>;
  confirmedCriteria: string[];
  regions: RegionState[];
  amendments: AmendmentState[];
  // Ids of proposals a person may confirm: a proposed program or amendment.
  proposals: string[];
  // What the job waits for from the operator, the values it recorded, and the hand-offs it
  // prepared, in arrival order.
  requests: RequestState[];
  recorded: FieldsRecordedOp[];
  handoffs: HandoffPreparedOp[];
  flow: FlowEntry[];
  ended: JobEndState | null;
  controls: ControlsState | null;
  // The define, monitor and communicate state (ADR 0013), kept so the canvas can show what the
  // stream carries.
  definitions: Record<string, DefinitionState>;
  definitionRevisions: Record<string, number>;
  definitionContent: Record<string, string>;
  definitionExamples: Record<string, ExampleState>;
  classifications: ClassificationState[];
  teachings: TeachingState[];
  checks: Record<string, CheckState>;
  replays: ReplayState[];
  facts: Record<string, FactState>;
  factRecords: string[];
  drafts: Record<string, DraftState>;
  claims: ClaimsState[];
  // The measure and plan views (ADR 0012): every figure by its key (latest replaces), every
  // reconciliation by its id, and every scenario by its id with its changes and
  // recalculations. Regions of the matching kinds show the ones settled in them.
  figures: Record<string, FigureState>;
  reconciliations: Record<string, ReconciliationState>;
  scenarios: Record<string, ScenarioState>;
  // The next figure's sequence number.
  figureSequence: number;
}

export const initialJobState: JobState = {
  error: null,
  frame: null,
  stages: [],
  stageState: {},
  currentStageId: null,
  criteria: [],
  checked: {},
  confirmedCriteria: [],
  regions: [],
  amendments: [],
  proposals: [],
  requests: [],
  recorded: [],
  handoffs: [],
  flow: [],
  ended: null,
  controls: null,
  definitions: {},
  definitionRevisions: {},
  definitionContent: {},
  definitionExamples: {},
  classifications: [],
  teachings: [],
  checks: {},
  replays: [],
  facts: {},
  factRecords: [],
  drafts: {},
  claims: [],
  figures: {},
  reconciliations: {},
  scenarios: {},
  figureSequence: 0,
};

// ----------------------------------------------------------------------------- selectors

export const findRegion = (state: JobState, regionId: string): RegionState | undefined =>
  state.regions.find((region) => region.spec.regionId === regionId);

// The region kinds that draw their stage's scenario (ADR 0012).
const SCENARIO_REGIONS: ReadonlySet<string> = new Set(['scenario-inputs', 'scenario-series', 'gap']);

// Who made what a region shows, for its header (ADR 0018): the producer of each item it holds, each
// once, gathered kind of item by kind of item. The items are its rows, events, divergence, causes
// and text; a gate's preview and the person's answer; the readback; what the stream keeps by region
// (figures, reconciliations, definitions, classifications, teaching checks, checks, replays, facts,
// drafts and the claims checked on them); and, for a scenario region, its stage's scenario with its
// changes and recalculations. A region that holds none of those yet names who touched it last. The
// count and progress operations a ledger also receives make no item, so they never name its maker.
export const regionMakers = (state: JobState, region: RegionState): Producer[] => {
  const id = region.spec.regionId;
  const here = <T extends {regionId: string; by: Producer}>(entries: readonly T[]): Producer[] =>
    entries.filter((entry) => entry.regionId === id).map((entry) => entry.by);
  const draftsHere = new Set(Object.values(state.drafts).filter((draft) => draft.versions.some((version) => version.regionId === id)).map((draft) => draft.draftId));
  const scenario = SCENARIO_REGIONS.has(region.spec.kind) ? scenarioOfStage(state, region.stageId) : undefined;
  const items: Producer[] = [
    ...region.rowBy,
    ...region.events.flatMap((event) => region.eventBy[event.eventId] ?? []),
    ...(region.divergence ? [region.divergence.by] : []),
    ...region.causes.flatMap((cause) => region.causeBy[cause.causeId] ?? []),
    ...region.narrative.flatMap((field) => field.by ?? []),
    ...(region.gate ? [region.gate.requested.by, ...(region.gate.answer ? [region.gate.answer.by] : [])] : []),
    ...(region.readback ? [region.readback.by] : []),
    ...here(Object.values(state.figures)),
    ...here(Object.values(state.reconciliations)),
    ...here(Object.values(state.definitions).flatMap((definition) => definition.versions)),
    ...here(state.classifications),
    ...here(state.teachings),
    ...here(Object.values(state.checks).flatMap((check) => check.versions)),
    ...here(state.replays),
    ...here(Object.values(state.facts)),
    ...here(Object.values(state.drafts).flatMap((draft) => draft.versions)),
    ...state.claims.filter((claim) => draftsHere.has(claim.op.draftId)).map((claim) => claim.by),
    ...(scenario ? [scenario.by, ...scenario.changes.map((change) => change.by), ...scenario.recalculated.map((entry) => entry.by)] : []),
  ];
  if (items.length === 0) return [region.by];
  const seen = new Set<string>();
  return items.filter((by) => {
    const key = by.kind + '\u241f' + (by.model ?? '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const pendingGate = (state: JobState): GateState | undefined =>
  state.regions.map((region) => region.gate).find((gate) => gate !== null && gate.answer === null) ?? undefined;

export const findRequest = (state: JobState, requestId: string): RequestState | undefined =>
  state.requests.find((request) => request.requested.requestId === requestId);

// Requests the operator has been asked and has not answered yet.
export const openRequests = (state: JobState): RequestState[] =>
  state.requests.filter((request) => request.answer === null);

export const findGate = (state: JobState, gateId: string): GateState | undefined =>
  state.regions.map((region) => region.gate).find((gate) => gate !== null && gate.requested.gateId === gateId) ?? undefined;

// A chip's tone: the ledger's declared tone for its outcome, decided when the ledger declares
// none, wait while the row has no outcome.
export type OutcomeTone = 'clear' | 'hold' | 'unknown' | 'decided';
export type ChipTone = OutcomeTone | 'wait';

export interface TallyEquation {
  supplied: number;
  outcomes: Array<{label: string; tone: OutcomeTone; count: number}>;
  waiting: number;
  reconciles: boolean;
}

export function outcomeTone(region: RegionState, disposition: string | undefined): ChipTone {
  if (disposition === undefined) return 'wait';
  const declared = region.spec.kind === 'ledger' ? region.spec.outcomes?.find((outcome) => outcome.label === disposition) : undefined;
  return declared?.tone ?? 'decided';
}

// supplied = the sum over every outcome + waiting. Declared outcomes come first, in their
// order, even at zero; an outcome the ledger did not declare follows in order of arrival.
export function tallyEquation(region: RegionState): TallyEquation {
  const supplied = region.total ?? 0;
  const counts = new Map<string, number>();
  if (region.spec.kind === 'ledger') for (const outcome of region.spec.outcomes ?? []) counts.set(outcome.label, 0);
  for (const row of region.rows) {
    const label = row.disposition ?? 'Decided';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const outcomes = [...counts].map(([label, count]) => {
    const tone = outcomeTone(region, label);
    return {label, count, tone: tone === 'wait' ? 'decided' : tone};
  });
  const waiting = Math.max(0, supplied - region.rows.length);
  const decided = outcomes.reduce((sum, outcome) => sum + outcome.count, 0);
  return {supplied, outcomes, waiting, reconciles: decided + waiting === supplied};
}

// ------------------------------------------------------------------ measure and plan views

// A figure region shows the figures settled in it, in the order they settled.
export function figuresOfRegion(state: JobState, regionId: string): FigureState[] {
  return Object.values(state.figures).filter((figure) => figure.regionId === regionId).sort((a, b) => a.sequence - b.sequence);
}

// A reconciliation region shows the reconciliation settled in it.
export function reconciliationOfRegion(state: JobState, regionId: string): ReconciliationState | undefined {
  return Object.values(state.reconciliations).find((reconciliation) => reconciliation.regionId === regionId);
}

// A plan stage's scenario regions show the scenario set in that stage.
export function scenarioOfStage(state: JobState, stageId: string | null): ScenarioState | undefined {
  if (stageId === null) return undefined;
  return Object.values(state.scenarios).find((scenario) => scenario.stageId === stageId);
}

// Every step's latest values: the recalculation that followed the last change, or the values
// the scenario was set with. This compares only values the stream holds; it computes nothing.
export function scenarioValues(scenario: ScenarioState): CaseValues[] {
  const last = scenario.recalculated[scenario.recalculated.length - 1];
  if (!last) return scenario.steps.map(({stepId, baseline, scenario, gap}) => ({stepId, baseline, scenario, gap}));
  const byId = new Map(last.steps.map((step) => [step.stepId, step] as const));
  return scenario.steps.map(({stepId, baseline, scenario, gap}) => byId.get(stepId) ?? {stepId, baseline, scenario, gap});
}

// The steps the last change moved: those whose value in either case differs from what the
// stream held before that change's recalculation (the previous recalculation, or the set).
export function movedSteps(scenario: ScenarioState): Set<string> {
  const last = scenario.recalculated[scenario.recalculated.length - 1];
  if (!last) return new Set();
  const previous = scenario.recalculated[scenario.recalculated.length - 2];
  const before = new Map<string, {baseline: number; scenario: number}>(
    previous
      ? previous.steps.map((step) => [step.stepId, {baseline: step.baseline, scenario: step.scenario}] as const)
      : scenario.steps.map((step) => [step.stepId, {baseline: step.baseline, scenario: step.scenario}] as const),
  );
  const moved = new Set<string>();
  for (const step of last.steps) {
    const was = before.get(step.stepId);
    if (was && (was.baseline !== step.baseline || was.scenario !== step.scenario)) moved.add(step.stepId);
  }
  return moved;
}

// Whether a reconciliation's figures still stand as they were reconciled: at the same value,
// built from the same construction (ADR 0012). A figure that re-settled under the same key —
// rolled to a new value, or rebuilt from other records — leaves the reconciliation behind.
export interface ReconciliationStanding {
  left: FigureState;
  right: FigureState;
  valueStands: boolean;
  constructionStands: boolean;
}

export function reconciliationStanding(state: JobState, reconciliation: ReconciliationState): ReconciliationStanding | undefined {
  const left = state.figures[reconciliation.left.key];
  const right = state.figures[reconciliation.right.key];
  if (!left || !right) return undefined;
  const valueStands = sameNumber(left.value, reconciliation.left.value) && sameNumber(right.value, reconciliation.right.value);
  const constructionStands = left.construction === reconciliation.leftConstruction && right.construction === reconciliation.rightConstruction;
  return {left, right, valueStands, constructionStands};
}

// The amounts the reconciliation's differences add to, and how much of that rests on an open
// question rather than a cause. Both are sums of values the stream holds.
export const explainedAmount = (reconciliation: ReconciliationState): number =>
  reconciliation.differences.reduce((total, difference) => total + difference.amount, 0);

export const openAmount = (reconciliation: ReconciliationState): number =>
  reconciliation.differences.filter((difference) => difference.openQuestion !== undefined)
    .reduce((total, difference) => total + difference.amount, 0);

export const criteriaStatus = (state: JobState): Array<{criterion: Criterion; met: boolean | null}> =>
  state.criteria.map((criterion) => ({criterion, met: state.checked[criterion.id]?.met ?? null}));

export const metCriteriaCount = (state: JobState): number =>
  state.criteria.filter((criterion) => state.checked[criterion.id]?.met === true).length;

// Rows in slot order, with resolved cells where a decision arrived. Used by the ledger.
export interface LedgerRowView {
  index: number;
  key: string;
  // The row's place, unique within its region and matching the store's identity rule: its
  // index, or its key in a region whose rows carry no index.
  place: string;
  cells: string[];
  resolved: RowOutcome | null;
}

export function ledgerRows(region: RegionState): LedgerRowView[] {
  const resolvedByIndex = new Map(region.rows.map((row) => [row.index, row]));
  if (region.slots.length) {
    const slotted = new Set(region.slots.map((slot) => slot.index));
    return [
      ...region.slots.map((slot): LedgerRowView => {
        const resolved = resolvedByIndex.get(slot.index) ?? null;
        return {index: slot.index, key: slot.key, place: 'i' + slot.index, cells: resolved ? resolved.cells : slot.cells, resolved};
      }),
      // A row resolved at an index no slot names is still a row of the ledger: it follows the
      // slots, by index, rather than disappearing from the list.
      ...region.rows
        .filter((row) => row.index !== undefined && !slotted.has(row.index))
        .sort((a, b) => a.index! - b.index!)
        .map((row): LedgerRowView => ({index: row.index!, key: row.key ?? '', place: 'i' + row.index, cells: row.cells, resolved: row})),
    ];
  }
  return [...region.rows]
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((row): LedgerRowView => ({
      index: row.index ?? 0,
      key: row.key ?? '',
      place: row.index !== undefined ? 'i' + row.index : 'k' + (row.key ?? ''),
      cells: row.cells,
      resolved: row,
    }));
}

// ---------------------------------------------------------------- change views (ADR 0011)

// The canvas shows what the values say, not the booleans: for each write, the value the
// replay and the readback read; for each control, whether it kept its value; and the
// places the destination's change log shows outside the write set.
const sameValue = (a: ScalarValue | undefined, b: ScalarValue | undefined): boolean =>
  a !== undefined && b !== undefined && a === b;

export interface WriteView {
  write: WriteValue;
  replayValue: ScalarValue | undefined;
  readbackValue: ScalarValue | undefined;
  // The place's read value equals the write's `after`.
  replayOk: boolean | null;
  readbackOk: boolean | null;
}

export interface ControlView {
  control: ControlValue;
  replayValue: ScalarValue | undefined;
  readbackValue: ScalarValue | undefined;
  // The control kept the value it was declared with.
  replayOk: boolean | null;
  readbackOk: boolean | null;
}

export interface ChangeViews {
  writes: WriteView[];
  controls: ControlView[];
  // Places the destination's change log shows changed, outside the write set.
  replayChangedOutside: FieldPlaceValue[];
  readbackChangedOutside: FieldPlaceValue[];
  // Places neither the replay nor the readback read a value at (compareRead's "did not read").
  replayNotRead: FieldPlaceValue[];
  readbackNotRead: FieldPlaceValue[];
  // Writes the change log does not show at all, when one came (compareRead: a log that
  // omits an applied write cannot show what else changed). Empty when `changed` is
  // undefined: there was no log to check against.
  replayLogOmitted: FieldPlaceValue[];
  readbackLogOmitted: FieldPlaceValue[];
  // Whether the read carried a change log at all.
  replayHasLog: boolean | null;
  readbackHasLog: boolean | null;
  // Whether the values agree with the claims, by the checker's rule (compareRead +
  // replayPart): every write read at its new value, every declared control read at its
  // value, and the change log — when one came — showing every write and nothing outside
  // the write set. Reading extra places is not a disagreement.
  replayAgreesFromValues: boolean | null;
  readbackMatchesFromValues: boolean | null;
}

const readAt = (read: readonly ReadValueValue[] | null) => {
  const byPlace = new Map<string, ScalarValue>();
  for (const value of read ?? []) byPlace.set(placeKey(value), value.value);
  return byPlace;
};

const changedSet = (changed: readonly FieldPlaceValue[] | null): Set<string> =>
  new Set((changed ?? []).map(placeKey));

export function changeViews(gate: GateState, readback: ReadbackState | null): ChangeViews {
  const requested = gate.requested;
  const writes = requested.preview.writes;
  const controls = requested.controls ?? [];
  const writeKeys = new Set(writes.map(placeKey));
  const controlKeys = new Set(controls.map(placeKey));

  const build = (read: readonly ReadValueValue[] | null, changed: readonly FieldPlaceValue[] | null) => {
    const byPlace = readAt(read);
    const logged = changed == null ? null : changedSet(changed);
    return {byPlace, logged};
  };
  const replay = build(requested.replay.read ?? null, requested.replay.changed ?? null);
  const back = readback ? build(readback.read, readback.changed) : null;

  const writeViews: WriteView[] = writes.map((write) => {
    const key = placeKey(write);
    const replayValue = replay.byPlace.get(key);
    const readbackValue = back?.byPlace.get(key);
    return {
      write,
      replayValue,
      readbackValue,
      replayOk: replayValue !== undefined ? sameValue(replayValue, write.after) : null,
      readbackOk: readbackValue !== undefined ? sameValue(readbackValue, write.after) : null,
    };
  });

  const controlViews: ControlView[] = controls.map((control) => {
    const key = placeKey(control);
    const replayValue = replay.byPlace.get(key);
    const readbackValue = back?.byPlace.get(key);
    return {
      control,
      replayValue,
      readbackValue,
      replayOk: replayValue !== undefined ? sameValue(replayValue, control.value) : null,
      readbackOk: readbackValue !== undefined ? sameValue(readbackValue, control.value) : null,
    };
  });

  const placesOutside = (source: readonly FieldPlaceValue[]): FieldPlaceValue[] =>
    source.filter((place) => !writeKeys.has(placeKey(place)));
  const logOmitted = (logged: Set<string> | null): FieldPlaceValue[] =>
    logged === null ? [] : writes.filter((write) => !logged.has(placeKey(write))).map(toPlace);
  const notRead = (byPlace: Map<string, ScalarValue>): FieldPlaceValue[] =>
    [...writes, ...controls].filter((place) => !byPlace.has(placeKey(place))).map(toPlace);
  // The checker's rule (compareRead + replayPart): the values agree when no place was
  // misread, no place is missing from the read, and the change log — when one came —
  // shows every write and nothing outside the write set. Reading extra places is not a
  // disagreement.
  // The checker's rule (compareRead + replayPart) for one side's own values: every write
  // read at its new value (that side's read, not the other side's), every declared control
  // read at its value, and the change log — when one came — showing every write and
  // nothing outside the write set. A gate that declared no controls gives no evidence that
  // controls kept their values, so the side does not agree (compareRead says so). Reading
  // extra places is not a disagreement.
  const valuesAgree = (
    read: readonly ReadValueValue[] | null | undefined,
    changed: readonly FieldPlaceValue[] | null | undefined,
    byPlace: Map<string, ScalarValue>,
    logged: Set<string> | null,
    ownWrites: (view: WriteView) => boolean | null,
    ownControls: (view: ControlView) => boolean | null,
  ): boolean | null =>
    read == null
      ? null
      : writeViews.every(ownWrites)
        && controlViews.every(ownControls)
        && writeViews.every((view) => byPlace.has(placeKey(view.write)))
        && controlViews.every((view) => byPlace.has(placeKey(view.control)))
        && controlViews.length > 0
        && (changed == null
          ? false
          : writes.every((write) => logged!.has(placeKey(write)))
            && (changed as readonly FieldPlaceValue[]).every((place) => writeKeys.has(placeKey(place))));

  return {
    writes: writeViews,
    controls: controlViews,
    replayChangedOutside: placesOutside(requested.replay.changed ?? []),
    readbackChangedOutside: back && readback!.changed !== undefined ? placesOutside(readback!.changed as FieldPlaceValue[]) : [],
    replayNotRead: notRead(replay.byPlace),
    readbackNotRead: back ? notRead(back.byPlace) : [],
    replayLogOmitted: logOmitted(replay.logged),
    readbackLogOmitted: back ? logOmitted(back.logged) : [],
    replayHasLog: requested.replay.changed !== undefined,
    readbackHasLog: readback ? readback.changed !== undefined : null,
    replayAgreesFromValues: valuesAgree(
      requested.replay.read,
      requested.replay.changed,
      replay.byPlace,
      replay.logged,
      (view) => view.replayOk,
      (view) => view.replayOk,
    ),
    readbackMatchesFromValues:
      readback && readback.read !== undefined
        ? valuesAgree(readback.read, readback.changed, back!.byPlace, back!.logged, (view) => view.readbackOk, (view) => view.readbackOk)
        : null,
  };
}

const toPlace = (place: {recordId: string; object: string; field: string}): FieldPlaceValue =>
  ({recordId: place.recordId, object: place.object, field: place.field});

// ----------------------------------------------- define, monitor and communicate views
// These views compare only values the stream holds: versions of the same id, two replays'
// firings at the same observation, two drafts' sentences. Nothing here classifies, fires or
// judges a claim.

const stableJson = (value: unknown): string => JSON.stringify(value, (_key, nested) =>
  (nested && typeof nested === 'object' && !Array.isArray(nested)
    ? Object.fromEntries(Object.entries(nested as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : nested));

const recordKeysOf = (receipts: readonly Receipt[]): string[] =>
  receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.sourceId + '\u0000' + receipt.recordId]));

export interface DefinitionChangeView {
  fields: boolean;
  classes: boolean;
  covers: boolean;
  addedClasses: string[];
  removedClasses: string[];
  addedFields: string[];
  removedFields: string[];
  addedCovers: string[];
  removedCovers: string[];
}

export interface DefinitionView {
  definitionId: string;
  subject: string;
  fields: FieldSpec[];
  classes: DefinitionClassValue[];
  covers: CoveredSituationValue[];
  receipts: Receipt[];
  by: Producer;
  regionId: string;
  version: number;
  versionCount: number;
  change: DefinitionChangeView | null;
}

export const definitionView = (state: JobState, definitionId: string): DefinitionView | null => {
  const definition = state.definitions[definitionId];
  if (!definition || !definition.versions.length) return null;
  const versions = definition.versions;
  const latest = versions[versions.length - 1]!;
  const previous = versions[versions.length - 2]?.op;
  const op = latest.op;
  const previousClasses = previous?.classes ?? [];
  const previousFields = previous?.fields ?? [];
  const previousCovers = previous?.covers ?? [];
  const change: DefinitionChangeView | null = previous === undefined ? null : {
    fields: stableJson(previous.fields) !== stableJson(op.fields),
    classes: stableJson(previous.classes) !== stableJson(op.classes),
    covers: stableJson(previousCovers) !== stableJson(op.covers ?? []),
    addedClasses: op.classes.map((rule) => rule.classId).filter((id) => !previousClasses.some((rule) => rule.classId === id)),
    removedClasses: previousClasses.map((rule) => rule.classId).filter((id) => !op.classes.some((rule) => rule.classId === id)),
    addedFields: op.fields.map((field) => field.field).filter((field) => !previousFields.some((candidate) => candidate.field === field)),
    removedFields: previousFields.map((field) => field.field).filter((field) => !op.fields.some((candidate) => candidate.field === field)),
    addedCovers: (op.covers ?? []).map((situation) => situation.name).filter((name) => !previousCovers.some((situation) => situation.name === name)),
    removedCovers: previousCovers.map((situation) => situation.name).filter((name) => !(op.covers ?? []).some((situation) => situation.name === name)),
  };
  return {
    definitionId, subject: op.subject, fields: [...op.fields], classes: [...op.classes], covers: [...(op.covers ?? [])],
    receipts: [...op.receipts], by: latest.by, regionId: latest.regionId, version: latest.version, versionCount: versions.length, change,
  };
};

export const definitionViews = (state: JobState): DefinitionView[] =>
  Object.keys(state.definitions).map((id) => definitionView(state, id)).filter((view): view is DefinitionView => view !== null);

// The definitions a region shows: any definition set in it at some version, at its latest.
export const definitionsForRegion = (state: JobState, regionId: string): DefinitionView[] =>
  definitionViews(state).filter((view) => state.definitions[view.definitionId]!.versions.some((version) => version.regionId === regionId));

const definitionIdsInRegion = (state: JobState, regionId: string): string[] => {
  const ids = new Set<string>();
  for (const classification of state.classifications) if (classification.regionId === regionId) ids.add(classification.op.definitionId);
  for (const definition of Object.values(state.definitions)) for (const version of definition.versions) if (version.regionId === regionId) ids.add(definition.definitionId);
  return [...ids];
};

export interface CaseView {
  caseId: string;
  label: string;
  facts: Facts;
  classId: string;
  receipts: Receipt[];
  onOwnRecord: boolean;
  // The version of the definition the case was classified under (the stream's own count).
  definitionVersion: number;
  // Classified under an earlier version than the definition has now; it stays, marked.
  underEarlierVersion: boolean;
}
export interface CaseGroupView {
  kind: 'class' | 'situation';
  key: string;
  label: string;
  cases: CaseView[];
  ownRecordCount: number;
}
export interface CasesView {
  definitionId: string;
  // The definition's latest version; each case carries the version it was made under.
  version: number;
  groups: CaseGroupView[];
  cases: CaseView[];
  total: number;
}

// The cases one region shows: the classifications that arrived in that region, each under the
// definition version it was made under. A later version of the definition does not remove them.
export const casesView = (state: JobState, definitionId: string, regionId?: string): CasesView | null => {
  const definition = state.definitions[definitionId];
  if (!definition || !definition.versions.length) return null;
  const version = definition.versions.length;
  const op = definition.versions[version - 1]!.op;
  const classifications = state.classifications.filter(
    (entry) => entry.op.definitionId === definitionId && (regionId === undefined || entry.regionId === regionId));
  const cases: CaseView[] = classifications.flatMap((entry) => entry.op.cases.map((one) => ({
    caseId: one.caseId, label: one.label, facts: one.facts, classId: one.classId, receipts: one.receipts, onOwnRecord: false,
    definitionVersion: entry.definitionVersion, underEarlierVersion: entry.definitionVersion < version,
  })));
  const ownIds = new Set<string>();
  const groups: CaseGroupView[] = [];
  const addGroup = (kind: 'class' | 'situation', key: string, label: string, matches: (entry: CaseView) => boolean): void => {
    const inside = cases.filter(matches);
    const outside = new Set(cases.filter((entry) => !matches(entry)).flatMap((entry) => recordKeysOf(entry.receipts)));
    const own = inside.filter((entry) => recordKeysOf(entry.receipts).some((record) => !outside.has(record)));
    for (const entry of own) ownIds.add(entry.caseId);
    groups.push({kind, key, label, cases: inside, ownRecordCount: own.length});
  };
  for (const rule of op.classes) addGroup('class', rule.classId, rule.label, (entry) => entry.classId === rule.classId);
  // A class the latest version no longer names keeps the cases made under it.
  const named = new Set(op.classes.map((rule) => rule.classId));
  for (const classId of new Set(cases.map((entry) => entry.classId))) {
    if (!named.has(classId)) addGroup('class', classId, classId + ' (not in version ' + version + ')', (entry) => entry.classId === classId);
  }
  for (const situation of op.covers ?? []) addGroup('situation', situation.name, situation.name, (entry) => holds(situation.when, entry.facts));
  for (const entry of cases) entry.onOwnRecord = ownIds.has(entry.caseId);
  return {definitionId, version, groups, cases, total: cases.length};
};

export const casesForRegion = (state: JobState, regionId: string): CasesView[] =>
  definitionIdsInRegion(state, regionId).map((id) => casesView(state, id, regionId)).filter((view): view is CasesView => view !== null);

export interface TeachingCaseView {
  caseId: string;
  label: string;
  facts: Facts;
  classId: string;
  answerClassId: string;
  answeredBy: string | null;
  requestId: string | null;
  receipts: Receipt[];
  unseen: boolean;
  correct: boolean;
  finding: string | null;
}
export interface TeachingView {
  teaching: TeachingState;
  definitionId: string;
  definitionVersion: number;
  isLatest: boolean;
  superseded: boolean;
  // The definition or its examples were revised after this check, so it no longer reads what a
  // colleague is taught (contracts/teaching.ts).
  stale: boolean;
  stands: boolean;
  finding: string | null;
  // Read from the answers, not from the finding: every answer agreed with the definition, and
  // every case was unseen. A check passes only when both hold.
  answersRight: boolean;
  allUnseen: boolean;
  verdict: TeachingVerdict;
  cases: TeachingCaseView[];
}
export type TeachingVerdict = 'passes' | 'wrong-answer' | 'seen-case' | 'both';

export const teachingViews = (state: JobState, definitionId?: string): TeachingView[] => {
  const list = state.teachings.filter((entry) => definitionId === undefined || entry.op.definitionId === definitionId);
  const latestByDefinition = new Map<string, TeachingState>();
  for (const entry of list) latestByDefinition.set(entry.op.definitionId, entry);
  return list.map((entry) => {
    const hereId = entry.op.definitionId;
    const version = state.definitions[hereId]?.versions.length ?? 0;
    const revision = state.definitionRevisions[hereId] ?? 0;
    const cases: TeachingCaseView[] = entry.op.cases.map((entryCase) => {
      const finding = entry.caseFindings.find((candidate) => candidate.caseId === entryCase.caseId);
      const answer = entryCase.answer;
      return {
        caseId: entryCase.caseId, label: entryCase.label, facts: entryCase.facts, classId: entryCase.classId,
        answerClassId: answer.classId,
        answeredBy: 'answeredBy' in answer ? answer.answeredBy : null,
        requestId: 'requestId' in answer ? answer.requestId : null,
        receipts: 'receipts' in answer ? [...answer.receipts] : [],
        unseen: finding?.unseen ?? false,
        correct: finding?.correct ?? answer.classId === entryCase.classId,
        finding: finding?.finding ?? null,
      };
    });
    const now = teachingNow({version: entry.definitionVersion, revision: entry.revision, finding: entry.finding}, {version, revision});
    const answersRight = cases.every((entryCase) => entryCase.correct);
    const allUnseen = cases.every((entryCase) => entryCase.unseen);
    const verdict: TeachingVerdict = answersRight && allUnseen ? 'passes' : !answersRight && allUnseen ? 'wrong-answer' : answersRight ? 'seen-case' : 'both';
    return {
      teaching: entry, definitionId: hereId, definitionVersion: entry.definitionVersion,
      isLatest: latestByDefinition.get(hereId) === entry, superseded: now.superseded, stale: now.stale,
      stands: now.stands, finding: entry.finding, answersRight, allUnseen, verdict, cases,
    };
  });
};

export const teachingsForRegion = (state: JobState, regionId: string): TeachingView[] =>
  teachingViews(state).filter((view) => view.teaching.regionId === regionId);

export interface CheckView {
  checkId: string;
  subject: string;
  measures: FieldSpec[];
  fires: Condition;
  persistence: number;
  series: ObservationSeriesValue;
  receipts: Receipt[];
  by: Producer;
  regionId: string;
  version: number;
  versionCount: number;
  previous: CheckSetValue | null;
}

export const checkView = (state: JobState, checkId: string): CheckView | null => {
  const check = state.checks[checkId];
  if (!check || !check.versions.length) return null;
  const latest = check.versions[check.versions.length - 1]!;
  const previous = check.versions[check.versions.length - 2]?.op ?? null;
  return {
    checkId, subject: latest.op.subject, measures: [...latest.op.measures], fires: latest.op.fires,
    persistence: latest.op.persistence, series: latest.op.series, receipts: [...latest.op.receipts],
    by: latest.by, regionId: latest.regionId, version: latest.version, versionCount: check.versions.length, previous,
  };
};

export const checkForRegion = (state: JobState, regionId: string): CheckView[] => {
  const ids = Object.values(state.checks)
    .filter((check) => check.versions.some((version) => version.regionId === regionId))
    .map((check) => check.checkId);
  return ids.map((id) => checkView(state, id)).filter((view): view is CheckView => view !== null);
};

export const checkVersionViews = (state: JobState, checkId: string): CheckVersionState[] =>
  [...(state.checks[checkId]?.versions ?? [])];

export interface AlertObservationView {
  key: string;
  at: string | undefined;
  values: Facts;
  receipts: Receipt[];
  truth: 'failure' | 'variation' | 'normal';
  truthReceipts: Receipt[];
  run: number | null;
  fires: Array<{version: number; fired: boolean | null}>;
}
export interface AlertRunView {
  index: number;
  from: number;
  to: number;
  keys: string[];
}
export interface AlertVersionFiringView {
  version: number;
  // Whether the stream has replayed this version of the check.
  replayed: boolean;
  // null until the version has a replay, and for a replay that holds no failure: the stream has
  // said nothing about whether the check fires within a failure.
  firesInEveryRun: boolean | null;
  firesOutside: string[];
}
export interface AlertHistoryView {
  checkId: string;
  versions: Array<{version: number; by: Producer; fires: Condition; persistence: number}>;
  observations: AlertObservationView[];
  runs: AlertRunView[];
  firings: AlertVersionFiringView[];
}

export const replaysInRegion = (state: JobState, regionId: string): ReplayState[] =>
  state.replays.filter((entry) => entry.regionId === regionId);

// The replay that carries the region's comparison of what each page was: the one made on the
// check's current version in this region, which is the highest version replayed here (the last
// such replay if several). The rows are what the pages of that version were; an earlier version's
// replay in the same region does not carry them. None when nothing has been replayed here.
export const comparisonReplay = (state: JobState, regionId: string): ReplayState | null => {
  const replays = replaysInRegion(state, regionId);
  const current = Math.max(...replays.map((replay) => replay.checkVersion));
  return replays.filter((replay) => replay.checkVersion === current).at(-1) ?? null;
};

// The history one replay in a region draws; without `replay`, the region's first.
export const alertHistoryView = (state: JobState, regionId: string, replay?: ReplayState): AlertHistoryView | null => {
  const own = replay ?? state.replays.find((entry) => entry.regionId === regionId);
  if (!own) return null;
  const checkId = own.op.checkId;
  const check = state.checks[checkId];
  const replays = state.replays.filter((entry) => entry.op.checkId === checkId);
  const versions = (check?.versions ?? []).map((version) => ({
    version: version.version, by: version.by, fires: version.op.fires, persistence: version.op.persistence,
  }));
  // One row per observation key; each replay of the check fills its own version's column.
  const observations: AlertObservationView[] = [];
  const byKey = new Map<string, AlertObservationView>();
  for (const replay of replays) {
    for (const observation of replay.op.observations) {
      let view = byKey.get(observation.key);
      if (!view) {
        view = {
          key: observation.key, at: observation.at, values: observation.values, receipts: [...observation.receipts],
          truth: observation.truth, truthReceipts: [...observation.truthReceipts], run: null,
          fires: versions.map((version) => ({version: version.version, fired: null})),
        };
        byKey.set(observation.key, view);
        observations.push(view);
      }
      const slot = view.fires.find((candidate) => candidate.version === replay.checkVersion);
      if (slot) slot.fired = observation.fired;
    }
  }
  // Failure runs follow the check's own series and each observation's truth, as the stream
  // states them; the latest replay orders the hours.
  const latestVersion = versions[versions.length - 1]?.version ?? 0;
  const latestReplay = replays.find((entry) => entry.checkVersion === latestVersion) ?? replays[replays.length - 1];
  const runs: AlertRunView[] = [];
  if (latestReplay) {
    const series = check?.versions.find((version) => version.version === latestVersion)?.op.series ?? {kind: 'cases' as const};
    const runsOfIndexes = failureRuns(series, latestReplay.op.observations.map((observation) => observation.truth));
    runsOfIndexes.forEach((indexes, index) => {
      const keys = indexes.map((at) => latestReplay.op.observations[at]!.key);
      for (const key of keys) {
        const view = byKey.get(key);
        if (view) view.run = index;
      }
      const first = observations.findIndex((observation) => observation.key === keys[0]);
      const last = observations.findIndex((observation) => observation.key === keys[keys.length - 1]);
      runs.push({index, from: Math.max(0, first), to: Math.max(0, last), keys});
    });
  }
  const firings: AlertVersionFiringView[] = versions.map((version) => {
    const fired = (observation: AlertObservationView): boolean =>
      observation.fires.find((candidate) => candidate.version === version.version)?.fired === true;
    const replayed = replays.some((entry) => entry.checkVersion === version.version);
    const firesInEveryRun = runs.every((run) => run.keys.some((key) => {
      const view = byKey.get(key);
      return view !== undefined && fired(view);
    }));
    const firesOutside = observations.filter((observation) => fired(observation) && observation.truth !== 'failure').map((observation) => observation.key);
    return {version: version.version, replayed, firesInEveryRun: replayed && runs.length > 0 ? firesInEveryRun : null, firesOutside};
  });
  return {checkId, versions, observations, runs, firings};
};

// One fields.recorded value set, as the canvas draws it: in the stage it was recorded in, with
// the criterion it settles (the fields-recorded criterion naming its subject and fields, or the
// one its request asked about), and who gave it.
export interface RecordedView {
  index: number;
  stageId: string;
  stageTitle: string | null;
  subject: string;
  by: Producer;
  requestId: string | null;
  criterionId: string | null;
  criterionText: string | null;
  values: Array<{field: string; value: string; receipts: Receipt[]}>;
}

// A value attaches to the criterion that names its subject and field only when exactly one does:
// with two, nothing says which it settles, and the first match would be a guess.
const onlyCriterion = <T,>(matches: readonly T[]): T | undefined => (matches.length === 1 ? matches[0] : undefined);

export const recordedViews = (state: JobState): RecordedView[] =>
  state.recorded.map((op, index) => {
    const request = op.requestId === undefined ? undefined : findRequest(state, op.requestId);
    const fields = new Set(op.values.map((value) => value.field));
    const criterion = request
      ? state.criteria.find((candidate) => candidate.id === request.requested.criterionId)
      : onlyCriterion(state.criteria.filter((candidate) => candidate.check.kind === 'fields-recorded'
        && candidate.check.subject === op.subject && candidate.check.fields.some((field) => fields.has(field))));
    return {
      index, stageId: op.stageId, stageTitle: state.stages.find((stage) => stage.stageId === op.stageId)?.title ?? null,
      subject: op.subject, by: op.by, requestId: op.requestId ?? null,
      criterionId: criterion?.id ?? null, criterionText: criterion?.text ?? null,
      values: op.values.map((value) => ({field: value.field, value: value.value, receipts: [...value.receipts]})),
    };
  });

export const factsForRegion = (state: JobState, regionId: string): FactState[] =>
  Object.values(state.facts).filter((fact) => fact.regionId === regionId).sort((a, b) => a.order - b.order);

export const factById = (state: JobState, factId: string): FactState | undefined => state.facts[factId];

export interface DraftChangeView {
  kind: 'rewritten' | 'left-out' | 'added';
  index: number;
  version: number;
  before: string;
  after: string | null;
}
export interface DraftView {
  draftId: string;
  versions: DraftVersionState[];
  latest: DraftVersionState;
  variantOf: string | null;
  claims: ClaimsState | null;
  changes: DraftChangeView[];
}

export const draftView = (state: JobState, draftId: string): DraftView | null => {
  const draft = state.drafts[draftId];
  if (!draft || !draft.versions.length) return null;
  const versions = draft.versions;
  const latest = versions[versions.length - 1]!;
  const changes: DraftChangeView[] = [];
  for (let at = 1; at < versions.length; at += 1) {
    const before = versions[at - 1]!.op.sentences;
    const after = versions[at]!.op.sentences;
    const version = versions[at]!.version;
    for (let index = 0; index < before.length; index += 1) {
      if (index >= after.length) changes.push({kind: 'left-out', index, version, before: before[index]!.text, after: null});
      else if (before[index]!.text !== after[index]!.text) changes.push({kind: 'rewritten', index, version, before: before[index]!.text, after: after[index]!.text});
    }
    for (let index = before.length; index < after.length; index += 1) changes.push({kind: 'added', index, version, before: '', after: after[index]!.text});
  }
  const claims = [...state.claims].reverse().find((entry) => entry.op.draftId === draftId && entry.draftVersion === latest.version) ?? null;
  return {draftId, versions, latest, variantOf: latest.op.variantOf ?? null, claims, changes};
};

export const draftsForRegion = (state: JobState, regionId: string): DraftView[] =>
  Object.keys(state.drafts)
    .filter((draftId) => state.drafts[draftId]!.versions.some((version) => version.regionId === regionId))
    .map((draftId) => draftView(state, draftId))
    .filter((view): view is DraftView => view !== null);

// ------------------------------------------------------------------------------- reducer

export class JobStreamError extends Error {}

const require = (condition: unknown, message: string): void => {
  if (!condition) throw new JobStreamError(message);
};

const requireStage = (state: JobState, stageId: string): Stage => {
  const stage = state.stages.find((candidate) => candidate.stageId === stageId);
  require(stage, `stage "${stageId}" was never set by a program`);
  return stage!;
};

const requireRegion = (state: JobState, regionId: string): RegionState => {
  const region = findRegion(state, regionId);
  require(region, `region "${regionId}" was never opened`);
  return region!;
};

const regionOfKind = (state: JobState, regionId: string, kind: string): RegionState => {
  const region = requireRegion(state, regionId)!;
  require(region.spec.kind === kind, `region "${regionId}" is a ${region.spec.kind}, not a ${kind}`);
  return region;
};

const emptyRegion = (spec: RegionSpec, stageId: string | null, by: Producer): RegionState => ({
  spec,
  stageId,
  by,
  slots: spec.kind === 'ledger' ? (spec.slots ?? []) as LedgerSlotState[] : [],
  rows: [],
  rowBy: [],
  done: 0,
  total: spec.kind === 'ledger' ? spec.total : null,
  unit: null,
  current: null,
  events: [],
  eventBy: {},
  divergence: null,
  narrative: spec.kind === 'narrative' ? spec.fields.map((field) => ({field, text: '', done: false, model: null, cites: [], by: null})) : [],
  preview: null,
  gate: null,
  applied: null,
  readback: null,
  causes: [],
  causeBy: {},
});

const withRegion = (state: JobState, regionId: string, patch: (region: RegionState) => RegionState): JobState => ({
  ...state,
  regions: state.regions.map((region) => (region.spec.regionId === regionId ? patch(region) : region)),
});

export function apply(state: JobState, op: CoreOp): JobState {
  if (state.error) return state;
  try {
    return reduce(state, op);
  } catch (cause) {
    if (cause instanceof JobStreamError) return {...state, error: {message: cause.message}};
    throw cause;
  }
}

function reduce(state: JobState, op: CoreOp): JobState {
  switch (op.op) {
    case 'job.framed': {
      require(!state.frame, 'the job was framed twice');
      return {...state, frame: op.frame, criteria: [...state.criteria, ...op.frame.doneWhen]};
    }
    case 'criteria.confirmed': {
      for (const id of op.criteria) require(state.criteria.some((criterion) => criterion.id === id), `criterion "${id}" does not exist`);
      return {...state, confirmedCriteria: [...state.confirmedCriteria, ...op.criteria]};
    }
    case 'program.set': {
      require(state.stages.length === 0, 'a program was already set');
      const next = setStages(state, op.program);
      return op.program.source === 'proposed' ? {...next, proposals: [...next.proposals, op.program.programId]} : next;
    }
    case 'program.amended': {
      const afterIndex = state.stages.findIndex((stage) => stage.stageId === op.after);
      require(afterIndex !== -1, `amendment "${op.amendmentId}" adds stages after "${op.after}", which does not exist`);
      const stages = [...state.stages];
      stages.splice(afterIndex + 1, 0, ...op.stages);
      for (const stage of op.stages) require(!state.stageState[stage.stageId], `stage "${stage.stageId}" already exists`);
      const stageState = {...state.stageState};
      for (const stage of op.stages) stageState[stage.stageId] = {started: false, outcome: 'active', statusText: null, carried: []};
      const criteria = [...state.criteria, ...op.criteria];
      const amendments = [...state.amendments, {reason: op.reason, by: op.by}];
      const proposals = op.source === 'proposed' ? [...state.proposals, op.amendmentId] : state.proposals;
      return {...state, stages, stageState, criteria, amendments, proposals};
    }
    case 'program.confirmed': {
      require(state.proposals.includes(op.subject), `there is no proposal "${op.subject}" to confirm`);
      return state;
    }
    case 'stage.started': {
      const stage = requireStage(state, op.stageId)!;
      const existing = state.stageState[op.stageId]!;
      require(!existing.started, `stage "${op.stageId}" started twice`);
      return {
        ...state,
        currentStageId: op.stageId,
        stageState: {...state.stageState, [op.stageId]: {...existing, started: true, outcome: 'active', statusText: op.status}},
      };
    }
    case 'stage.carried': {
      const stage = requireStage(state, op.stageId)!;
      const existing = state.stageState[op.stageId]!;
      require(existing.started, `stage "${op.stageId}" has not started; a stage carries only while it runs`);
      require(existing.outcome === 'active', `stage "${op.stageId}" has ended; nothing is carried into it now`);
      require(!existing.carried.some((part) => part.as === op.as), `stage "${op.stageId}" already carried "${op.as}"`);
      return {
        ...state,
        stageState: {
          ...state.stageState,
          [op.stageId]: {...existing, carried: [...existing.carried, {as: op.as, from: op.from, take: op.take, items: op.items.map((item) => ({itemId: item.itemId, ...(item.value === undefined ? {} : {value: item.value}), receipts: item.receipts}))}]},
        },
      };
    }
    case 'status': {
      if (op.stageId !== undefined) {
        const stageState = state.stageState[op.stageId];
        require(stageState !== undefined && stageState.started, `status names stage "${op.stageId}", which is not running`);
        return {...state, stageState: {...state.stageState, [op.stageId]: {...stageState!, statusText: op.text}}};
      }
      const stageId = state.currentStageId;
      require(stageId !== null, 'a status operation arrived before any stage started');
      return {...state, stageState: {...state.stageState, [stageId!]: {...state.stageState[stageId!]!, statusText: op.text}}};
    }
    case 'region.opened': {
      if (op.stageId !== undefined) requireStage(state, op.stageId);
      require(!findRegion(state, op.region.regionId), `region "${op.region.regionId}" opened twice`);
      return {
        ...state,
        regions: [...state.regions, emptyRegion(op.region, op.stageId ?? null, op.by)],
        flow: [...state.flow, {kind: 'region', regionId: op.region.regionId}],
      };
    }
    case 'progress': {
      const region = requireRegion(state, op.regionId)!;
      return withRegion(state, op.regionId, (current) => ({
        ...current,
        done: op.done,
        total: op.total ?? current.total,
        unit: op.unit,
        current: op.current ?? current.current,
        by: op.by,
      }));
    }
    case 'rows.resolved': {
      const region = requireRegion(state, op.regionId)!;
      const rows = [...region.rows];
      const rowBy = [...region.rowBy];
      for (const row of op.rows) {
        // A ledger that declared its rows places each decided row at a slot, by index; a row
        // without one would be counted by the tally but have no place in the list.
        require(row.index !== undefined || region.slots.length === 0,
          `row "${row.key ?? '(no key)'}" of ledger "${op.regionId}" names no index, though the ledger declared its rows`);
        // A resolved row's place is its index, not its key: the checker matches rows the
        // same way. A row resolved again at the same index replaces itself whole; two rows
        // with the same key at different indices are two rows (a repeat appearance keeps
        // its own row). A row without an index keeps the key match for regions that give
        // none.
        const at = row.index !== undefined
          ? rows.findIndex((candidate) => candidate.index === row.index)
          : rows.findIndex((candidate) => candidate.index === undefined && candidate.key === row.key);
        if (at === -1) {
          rows.push(row);
          rowBy.push(op.by);
        } else {
          rows[at] = row;
          rowBy[at] = op.by;
        }
      }
      return withRegion(state, op.regionId, (current) => ({
        ...current,
        rows,
        rowBy,
        done: op.processed ?? current.done,
        total: op.total ?? current.total,
        by: op.by,
      }));
    }
    case 'event.placed': {
      const region = regionOfKind(state, op.regionId, 'timeline')!;
      require(!region.events.some((event) => event.eventId === op.event.eventId), `event "${op.event.eventId}" placed twice`);
      return withRegion(state, op.regionId, (current) => ({...current, events: [...current.events, op.event], eventBy: {...current.eventBy, [op.event.eventId]: op.by}, by: op.by}));
    }
    case 'divergence.marked': {
      const region = regionOfKind(state, op.regionId, 'timeline')!;
      require(region.events.some((event) => event.eventId === op.eventId), `divergence names event "${op.eventId}", which was never placed`);
      return withRegion(state, op.regionId, (current) => ({...current, divergence: {eventId: op.eventId, note: op.note, by: op.by}, by: op.by}));
    }
    case 'causes.ranked': {
      requireRegion(state, op.regionId);
      return withRegion(state, op.regionId, (current) => ({
        ...current,
        causes: op.causes.map((cause) => ({causeId: cause.causeId, text: cause.text, probability: cause.probability, receipts: cause.receipts})),
        causeBy: Object.fromEntries(op.causes.map((cause) => [cause.causeId, op.by])),
        by: op.by,
      }));
    }
    case 'figure.settled': {
      regionOfKind(state, op.regionId, 'figure');
      const previous = state.figures[op.key];
      const figure: FigureState = {
        key: op.key,
        label: op.label,
        value: op.value,
        unit: op.unit,
        asOf: op.asOf,
        construction: op.construction,
        regionId: op.regionId,
        by: op.by,
        previousValue: previous ? previous.value : null,
        previousConstruction: previous ? previous.construction : null,
        sequence: state.figureSequence,
      };
      return {...state, figures: {...state.figures, [op.key]: figure}, figureSequence: state.figureSequence + 1};
    }
    case 'reconciliation.settled': {
      regionOfKind(state, op.regionId, 'reconciliation');
      const left = state.figures[op.left.key];
      require(left !== undefined, `reconciliation "${op.reconciliationId}" reconciles figure "${op.left.key}", which was not settled`);
      const right = state.figures[op.right.key];
      require(right !== undefined, `reconciliation "${op.reconciliationId}" reconciles figure "${op.right.key}", which was not settled`);
      require(!state.reconciliations[op.reconciliationId], `reconciliation "${op.reconciliationId}" was settled twice`);
      const record: ReconciliationState = {
        reconciliationId: op.reconciliationId,
        label: op.label,
        left: op.left,
        right: op.right,
        differences: op.differences,
        regionId: op.regionId,
        by: op.by,
        leftConstruction: left!.construction,
        rightConstruction: right!.construction,
      };
      return {...state, reconciliations: {...state.reconciliations, [op.reconciliationId]: record}};
    }
    case 'scenario.set': {
      requireStage(state, op.stageId);
      require(!state.scenarios[op.scenarioId], `scenario "${op.scenarioId}" was set twice`);
      const scenario: ScenarioState = {
        scenarioId: op.scenarioId,
        stageId: op.stageId,
        label: op.label,
        baselineLabel: op.baselineLabel,
        scenarioLabel: op.scenarioLabel,
        steps: op.steps,
        series: op.series,
        changes: [],
        recalculated: [],
        by: op.by,
      };
      return {...state, scenarios: {...state.scenarios, [op.scenarioId]: scenario}};
    }
    case 'scenario.changed': {
      const scenario = state.scenarios[op.scenarioId];
      require(scenario !== undefined, `scenario "${op.scenarioId}" was never set`);
      require(!scenario!.changes.some((change) => change.changeId === op.changeId), `change "${op.changeId}" was made twice`);
      const change: ScenarioChangeState = {
        changeId: op.changeId,
        stepId: op.stepId,
        baseline: op.baseline,
        scenario: op.scenario,
        requestId: op.requestId,
        by: op.by,
      };
      const next = {
        ...state,
        scenarios: {...state.scenarios, [op.scenarioId]: {...scenario!, changes: [...scenario!.changes, change]}},
      };
      if (op.requestId === undefined) return next;
      const request = findRequest(state, op.requestId);
      require(request !== undefined, `request "${op.requestId}" was never made`);
      require(!state.ended, 'the job has ended; nothing can be answered after it');
      require(request!.answer === null, `request "${op.requestId}" was already answered`);
      require(request!.requested.kind === 'scenario', 'a scenario request is answered with scenario.changed, not this');
      require(request!.requested.scenarioId === op.scenarioId, `the change to scenario "${op.scenarioId}" answers request "${op.requestId}", which asked about scenario "${request!.requested.scenarioId}"`);
      require(op.by.kind === 'operator', 'a request is answered by the operator, in their own name');
      return withRequests(next, op.requestId, {kind: 'scenario'}, next);
    }
    case 'scenario.recalculated': {
      const scenario = state.scenarios[op.scenarioId];
      require(scenario !== undefined, `scenario "${op.scenarioId}" was never set`);
      const change = scenario!.changes.find((candidate) => candidate.changeId === op.changeId);
      require(change !== undefined, `the recalculation names change "${op.changeId}", which scenario "${op.scenarioId}" has no record of`);
      require(!scenario!.recalculated.some((entry) => entry.changeId === op.changeId), `change "${op.changeId}" was already recalculated`);
      const known = new Set(scenario!.steps.map((step) => step.stepId));
      for (const step of op.steps) {
        require(known.has(step.stepId), `the recalculation shows step "${step.stepId}", which scenario "${op.scenarioId}" has no step for`);
      }
      return {
        ...state,
        scenarios: {...state.scenarios, [op.scenarioId]: {...scenario!, recalculated: [...scenario!.recalculated, {changeId: op.changeId, steps: op.steps, by: op.by}]}},
      };
    }
    case 'definition.set': {
      regionOfKind(state, op.regionId, 'definition');
      const prior = state.definitions[op.definitionId];
      const version: DefinitionVersionState = {version: (prior?.versions.length ?? 0) + 1, op, by: op.by, regionId: op.regionId};
      const signature = taughtContent(op);
      const known = state.definitionContent[op.definitionId];
      // The first set revises, as the boundary counts it; setting the same content again, in any
      // order, revises nothing, and different content revises.
      const revised = known === undefined || known !== signature;
      return {
        ...state,
        definitions: {...state.definitions, [op.definitionId]: {definitionId: op.definitionId, versions: [...(prior?.versions ?? []), version]}},
        definitionContent: {...state.definitionContent, [op.definitionId]: signature},
        definitionRevisions: {...state.definitionRevisions, [op.definitionId]: (state.definitionRevisions[op.definitionId] ?? 0) + (revised ? 1 : 0)},
      };
    }
    case 'cases.classified': {
      regionOfKind(state, op.regionId, 'cases');
      const definition = state.definitions[op.definitionId];
      const types: Map<string, FieldType> = definition ? fieldTypes(definition.versions[definition.versions.length - 1]!.op.fields) : new Map();
      const before = state.definitionExamples[op.definitionId] ?? NO_EXAMPLES;
      const revised = op.cases.some((entry) => showsNewExample(before, entry, types));
      return {
        ...state,
        classifications: [...state.classifications, {op, definitionVersion: definition?.versions.length ?? 0, by: op.by, regionId: op.regionId}],
        definitionRevisions: {...state.definitionRevisions, [op.definitionId]: (state.definitionRevisions[op.definitionId] ?? 0) + (revised ? 1 : 0)},
        definitionExamples: {...state.definitionExamples, [op.definitionId]: withExamples(before, op.cases)},
      };
    }
    case 'teaching.checked': {
      regionOfKind(state, op.regionId, 'teaching-check');
      const definition = state.definitions[op.definitionId];
      const types: Map<string, FieldType> = definition ? fieldTypes(definition.versions[definition.versions.length - 1]!.op.fields) : new Map();
      // A person's answer counts for the case its request asked about, once, as the person gave it:
      // the boundary's own rule (contracts/teaching.ts).
      const used = new Set(state.teachings.flatMap((entry) => entry.op.cases.flatMap((taught) => ('requestId' in taught.answer ? [taught.answer.requestId] : []))));
      for (const entry of op.cases) {
        if (!('requestId' in entry.answer)) continue;
        const answer = entry.answer;
        const request = findRequest(state, answer.requestId);
        const problem = answerProblem({...entry, answer}, op.definitionId, request && {
          kind: request.requested.kind, definitionId: request.requested.definitionId, case: request.requested.case,
          answered: request.answer !== null, answer: request.answer?.values?.find((value) => value.field === CLASS_FIELD)?.value,
        }, used, types);
        require(problem === null, `the teaching check of definition "${op.definitionId}" does not hold as stated: ${problem}`);
      }
      const examples = state.definitionExamples[op.definitionId] ?? NO_EXAMPLES;
      const version = definition?.versions.length ?? 0;
      const agreed = state.classifications.some((entry) => entry.op.definitionId === op.definitionId && entry.definitionVersion === version);
      const factRecords = new Set(state.factRecords);
      // Each case read by the boundary's own rule (contracts/teaching.ts); without agreed examples
      // the check shows nothing, as the boundary reads it.
      const caseFindings: TeachingCaseFinding[] = op.cases.map((entry) => {
        const reading = agreed ? readTaughtCase(entry, examples, factRecords, types) : {unseen: false, finding: noAgreedExamples(op.definitionId)};
        return {caseId: entry.caseId, unseen: reading.unseen, correct: entry.answer.classId === entry.classId, finding: reading.finding};
      });
      const finding = caseFindings.find((candidate) => candidate.finding !== null)?.finding ?? null;
      return {
        ...state,
        teachings: [...state.teachings, {
          op, definitionVersion: version, revision: state.definitionRevisions[op.definitionId] ?? 0,
          by: op.by, regionId: op.regionId, finding, caseFindings,
        }],
      };
    }
    case 'check.set': {
      regionOfKind(state, op.regionId, 'check');
      const prior = state.checks[op.checkId];
      const version: CheckVersionState = {version: (prior?.versions.length ?? 0) + 1, op, by: op.by, regionId: op.regionId};
      return {...state, checks: {...state.checks, [op.checkId]: {checkId: op.checkId, versions: [...(prior?.versions ?? []), version]}}};
    }
    case 'check.replayed': {
      regionOfKind(state, op.regionId, 'alert-history');
      const check = state.checks[op.checkId];
      return {...state, replays: [...state.replays, {op, checkVersion: check?.versions.length ?? 0, by: op.by, regionId: op.regionId}]};
    }
    case 'facts.settled': {
      regionOfKind(state, op.regionId, 'brief');
      const facts = {...state.facts};
      let order = state.factRecords.length;
      for (const fact of op.facts) {
        if (facts[fact.factId] !== undefined) continue;
        order += 1;
        facts[fact.factId] = {fact, by: op.by, regionId: op.regionId, order};
      }
      return {
        ...state,
        facts,
        factRecords: [...new Set([...state.factRecords, ...op.facts.flatMap((fact) => recordKeysOf(fact.receipts))])],
      };
    }
    case 'draft.written': {
      regionOfKind(state, op.regionId, 'draft');
      const prior = state.drafts[op.draftId];
      const version: DraftVersionState = {version: (prior?.versions.length ?? 0) + 1, op, by: op.by, regionId: op.regionId};
      return {...state, drafts: {...state.drafts, [op.draftId]: {draftId: op.draftId, versions: [...(prior?.versions ?? []), version]}}};
    }
    case 'claims.checked': {
      const draft = state.drafts[op.draftId];
      return {...state, claims: [...state.claims, {op, draftVersion: draft?.versions.length ?? 0, by: op.by}]};
    }
    case 'controls.offered': {
      return {...state, controls: {runId: op.runId, pending: op.pending, finished: op.finished, owner: op.owner}};
    }
    case 'controls.applied': {
      require(state.controls !== null, 'controls were applied before they were offered');
      require(state.controls!.runId === op.runId, 'controls applied for a different run');
      return {...state, controls: {...state.controls!, pending: op.pending, finished: op.finished}};
    }
    case 'narrative.delta': {
      const region = regionOfKind(state, op.regionId, 'narrative')!;
      const field = region.narrative.find((candidate) => candidate.field === op.field);
      require(field !== undefined, `narrative field "${op.field}" is not declared by region "${op.regionId}"`);
      require(!field!.done, `narrative field "${op.field}" continued after it was done`);
      return withRegion(state, op.regionId, (current) => ({
        ...current,
        by: op.by,
        narrative: current.narrative.map((candidate) =>
          candidate.field === op.field
            ? {
                ...candidate,
                text: candidate.text + op.text,
                model: op.by.model ?? candidate.model,
                by: op.by,
                cites: [...new Set([...candidate.cites, ...op.cites])],
              }
            : candidate),
      }));
    }
    case 'narrative.done': {
      const region = regionOfKind(state, op.regionId, 'narrative')!;
      const field = region.narrative.find((candidate) => candidate.field === op.field);
      require(field !== undefined, `narrative field "${op.field}" is not declared by region "${op.regionId}"`);
      return withRegion(state, op.regionId, (current) => ({
        ...current,
        by: op.by,
        narrative: current.narrative.map((candidate) => (candidate.field === op.field ? {...candidate, done: true} : candidate)),
      }));
    }
    case 'gate.requested': {
      const stage = requireStage(state, op.stageId)!;
      require(!findGate(state, op.gateId), `gate "${op.gateId}" requested twice`);
      const region = state.regions.find((candidate) => candidate.stageId === op.stageId && candidate.spec.kind === 'write-set');
      require(region !== undefined, `gate "${op.gateId}" has no write-set region in stage "${stage.stageId}" to live in`);
      return withRegion(state, region!.spec.regionId, (current) => ({
        ...current,
        preview: op.preview,
        gate: {requested: op, answer: null},
        by: op.by,
      }));
    }
    case 'gate.answered': {
      const gate = findGate(state, op.gateId);
      require(gate !== undefined, `gate "${op.gateId}" was never requested`);
      require(gate!.answer === null, `gate "${op.gateId}" was already answered`);
      require(op.by.kind === 'operator', 'a gate is answered by the operator, in their own name');
      require(gate!.requested.action.digest === op.digest, `the answer to gate "${op.gateId}" carries a different digest than the requested action`);
      return withRegion(state, gateRegionId(state, op.gateId), (current) => ({
        ...current,
        gate: {...current.gate!, answer: {answer: op.answer, digest: op.digest, by: op.by}},
        by: op.by,
      }));
    }
    case 'write.applied': {
      const gate = findGate(state, op.gateId);
      require(gate !== undefined, `gate "${op.gateId}" was never requested`);
      require(gate!.answer?.answer === 'approved', `writes applied for gate "${op.gateId}" before it was approved`);
      require(gate!.answer!.digest === op.digest, 'the write digest does not match the approved action');
      return withRegion(state, gateRegionId(state, op.gateId), (current) => ({...current, applied: op.applied, by: op.by}));
    }
    case 'readback.checked': {
      const gate = findGate(state, op.gateId);
      require(gate !== undefined, `gate "${op.gateId}" was never requested`);
      require(gate!.answer?.answer === 'approved', `readback for gate "${op.gateId}" before it was approved`);
      const readback: ReadbackState = {
        gateId: op.gateId,
        matches: op.matches,
        checked: op.checked,
        differences: op.differences,
        read: op.read ?? null,
        changed: op.changed ?? null,
        stageId: state.currentStageId,
        by: op.by,
      };
      // The readback shows in the stage that reads back: a readback region opened in the
      // current stage when there is one, otherwise the gate's write-set region.
      const readbackRegion = state.regions.find(
        (candidate) => candidate.spec.kind === 'readback' && candidate.stageId === state.currentStageId);
      const targetId = readbackRegion?.spec.regionId ?? gateRegionId(state, op.gateId);
      const next = withRegion(state, targetId, (current) => ({
        ...current,
        readback,
        by: op.by,
      }));
      if (targetId === gateRegionId(state, op.gateId)) return next;
      // Both keep it: the write-set region holds the gate's own record of what came back,
      // the readback region shows it in its stage.
      return withRegion(next, gateRegionId(state, op.gateId), (current) => ({...current, readback}));
    }
    case 'criterion.checked': {
      const criterion = state.criteria.find((candidate) => candidate.id === op.criterionId);
      require(criterion !== undefined, `criterion "${op.criterionId}" does not exist`);
      if (op.requestId !== undefined) {
        const request = findRequest(state, op.requestId);
        require(request !== undefined, `request "${op.requestId}" was never made`);
        require(!state.ended, 'the job has ended; nothing can be answered after it');
        require(request!.answer === null, `request "${op.requestId}" was already answered`);
        require(request!.requested.criterionId === op.criterionId, `the answer to request "${op.requestId}" names a different criterion than the request asked about`);
        require(request!.requested.kind === 'attest', 'a request for values is answered with fields.recorded, not criterion.checked');
        require(op.by.kind === 'operator', 'a request is answered by the operator, in their own name');
      }
      const answer: RequestAnswer | undefined = op.requestId !== undefined
        ? {kind: 'attest' as const, met: op.met, note: op.note}
        : undefined;
      return withRequests(state, op.requestId, answer, {
        ...state,
        checked: {...state.checked, [op.criterionId]: {met: op.met, note: op.note, by: op.by, evidence: op.evidence}},
      });
    }
    case 'input.requested': {
      requireStage(state, op.stageId);
      require(state.stageState[op.stageId]?.started === true, `stage "${op.stageId}" has not started; nothing happens in a stage before it starts`);
      require(!state.requests.some((request) => request.requested.requestId === op.requestId), `request "${op.requestId}" was made twice`);
      const criterion = state.criteria.find((candidate) => candidate.id === op.criterionId);
      require(criterion !== undefined, `criterion "${op.criterionId}" does not exist`);
      const askable = {attest: 'operator-attests', fields: 'fields-recorded', scenario: 'scenario-recalculates', classify: 'teaching-check'}[op.kind];
      require(criterion!.check.kind === askable, `a ${op.kind} request asks about a criterion whose check is ${criterion!.check.kind}, not ${askable}`);
      if (op.kind === 'fields') {
        const check = criterion!.check;
        if (check.kind !== 'fields-recorded') {
          throw new JobStreamError('a request for values asks about a fields-recorded criterion');
        }
        for (const field of op.fields ?? []) {
          require(check.fields.includes(field), `criterion "${op.criterionId}" does not record ${field}`);
        }
      }
      let classes: readonly string[] | undefined;
      if (op.kind === 'classify') {
        const definition = state.definitions[op.definitionId ?? ''];
        require(definition !== undefined && definition.versions.length > 0, `request "${op.requestId}" asks a person to classify by definition "${op.definitionId}", which was never set`);
        classes = definition!.versions[definition!.versions.length - 1]!.op.classes.map((rule) => rule.classId);
      }
      return {
        ...state,
        requests: [...state.requests, classes === undefined ? {requested: op, answer: null} : {requested: op, answer: null, classes}],
        flow: [...state.flow, {kind: 'request', requestId: op.requestId}],
      };
    }
    case 'fields.recorded': {
      requireStage(state, op.stageId);
      require(state.stageState[op.stageId]?.started === true, `stage "${op.stageId}" has not started; nothing happens in a stage before it starts`);
      if (op.requestId !== undefined) {
        const request = findRequest(state, op.requestId);
        require(request !== undefined, `request "${op.requestId}" was never made`);
        require(!state.ended, 'the job has ended; nothing can be answered after it');
        require(request!.answer === null, `request "${op.requestId}" was already answered`);
        require(op.by.kind === 'operator', 'a request is answered by the operator, in their own name');
        // A person's classification of a case answers its request with the one field `class`. It is
        // the request's answer, kept with the request, not a value the job records.
        if (request!.requested.kind === 'classify') {
          const caseId = request!.requested.case?.caseId;
          require(op.values.length === 1 && op.values[0]!.field === CLASS_FIELD && op.subject === caseId,
            `request "${op.requestId}" asks for the ${CLASS_FIELD} of case "${caseId}" alone`);
          require(request!.classes?.includes(op.values[0]!.value) === true,
            `request "${op.requestId}" was answered ${op.values[0]!.value}, which is not a class of definition "${request!.requested.definitionId}"`);
          const answer: RequestAnswer = {kind: 'classify', values: [{field: CLASS_FIELD, value: op.values[0]!.value}]};
          return withRequests(state, op.requestId, answer, state);
        }
        require(request!.requested.kind === 'fields', 'a request for an attestation is answered with criterion.checked, not fields.recorded');
        const asked = request!.requested.fields ?? [];
        const askedFields = new Set(asked);
        for (const value of op.values) {
          require(askedFields.has(value.field), `field "${value.field}" was not asked by request "${op.requestId}"`);
        }
        for (const field of asked) {
          require(op.values.some((value) => value.field === field), `field "${field}" was asked by request "${op.requestId}" and is missing from the answer`);
        }
        const criterion = state.criteria.find((candidate) => candidate.id === request!.requested.criterionId)!;
        const check = criterion.check;
        // A fields-recorded criterion's values, or the next contact asked for a hand-off's recipients.
        if (check.kind !== 'fields-recorded' && check.kind !== 'handoff-prepared') {
          throw new JobStreamError('a request for values asks about a fields-recorded criterion or a hand-off');
        }
        const askedSubject = check.kind === 'fields-recorded' ? check.subject : check.recipients.join(', ');
        require(
          op.subject === askedSubject,
          `the recorded subject "${op.subject}" is not the asked subject "${askedSubject}"`,
        );
      }
      const answer: RequestAnswer | undefined = op.requestId !== undefined
        ? {kind: 'fields' as const, values: op.values.map((value) => ({field: value.field, value: value.value}))}
        : undefined;
      return withRequests(state, op.requestId, answer, {
        ...state,
        recorded: [...state.recorded, op],
        flow: [...state.flow, {kind: 'recorded', index: state.recorded.length}],
      });
    }
    case 'handoff.prepared': {
      requireStage(state, op.stageId);
      if (op.regionId !== undefined) requireRegion(state, op.regionId);
      return {...state, handoffs: [...state.handoffs, op], flow: [...state.flow, {kind: 'handoff', handoffId: op.handoffId}]};
    }
    case 'stage.ended': {
      const stageState = state.stageState[op.stageId];
      require(stageState !== undefined, `stage "${op.stageId}" was never set by a program`);
      require(stageState!.started, `stage "${op.stageId}" ended before it started`);
      return {...state, stageState: {...state.stageState, [op.stageId]: {...stageState!, outcome: op.outcome}}};
    }
    case 'job.ended': {
      require(!state.ended, 'the job ended twice');
      if (op.outcome === 'done') {
        const unmet = state.criteria.filter((criterion) => state.checked[criterion.id]?.met !== true);
        require(unmet.length === 0, `the job ended done with unmet criteria: ${unmet.map((criterion) => criterion.id).join(', ')}`);
      }
      return {...state, ended: {outcome: op.outcome, reason: op.reason, criteria: op.criteria, by: op.by}};
    }
  }
}

const setStages = (state: JobState, program: Program): JobState => {
  const stageState: Record<string, StageState> = {};
  for (const stage of program.stages) stageState[stage.stageId] = {started: false, outcome: 'active', statusText: null, carried: []};
  return {...state, stages: program.stages, stageState};
};

// Records an operator's answer on the request it answers, and returns the state the
// caller built. A request without a requestId leaves the requests untouched.
const withRequests = (state: JobState, requestId: string | undefined, answer: RequestAnswer | undefined, next: JobState): JobState => {
  if (requestId === undefined || answer === undefined) return next;
  return {
    ...next,
    requests: next.requests.map((request) =>
      request.requested.requestId === requestId ? {...request, answer} : request),
  };
};

const gateRegionId = (state: JobState, gateId: string): string => {
  for (const region of state.regions) {
    if (region.gate?.requested.gateId === gateId) return region.spec.regionId;
  }
  return '';
};

// ------------------------------------------------------------------------ store wrapper

// One operation the store applied, with the state it produced. The store keeps every step of
// the run so the canvas can show the run as it stood after any of them (rewind, ADR 0019).
// `apply` never changes a state it was given, so a kept state stays exactly as it was
// (test/store-history.test.ts).
export interface RunStep {
  op: CoreOp;
  state: JobState;
}

// A tiny observable around the reducer. The canvas subscribes with useSyncExternalStore;
// the client and the replay feed operations in through dispatch.
export class JobStore {
  #state: JobState = initialJobState;
  #steps: readonly RunStep[] = [];
  #listeners = new Set<() => void>();

  get state(): JobState {
    return this.#state;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): JobState => this.#state;

  // Every operation that changed the state, in order. A new array after each step, so a
  // holder of an older list keeps exactly what it had.
  getSteps = (): readonly RunStep[] => this.#steps;

  dispatch = (op: CoreOp): void => {
    const next = apply(this.#state, op);
    if (next === this.#state) return;
    this.#state = next;
    // An operation the reducer refuses comes back as the state with its error. The page shows the
    // error, but nothing happened at that step, so it is not kept as one (ADR 0019).
    if (next.error === null) this.#steps = [...this.#steps, {op, state: next}];
    this.#emit();
  };

  // A line the schema rejected. The job goes into a visible error state and stays there.
  fail = (error: StreamError): void => {
    if (this.#state.error) return;
    this.#state = {...this.#state, error};
    this.#emit();
  };

  reset = (): void => {
    this.#state = initialJobState;
    this.#steps = [];
    this.#emit();
  };

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }
}
