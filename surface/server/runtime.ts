// The job runtime: intake, the program on screen, the stage engines and the job's end
// (docs/operator-surface-runtime.md, "How a job runs"). Every operation is validated with Op
// before it is written, the frame comes first, the program second, and job.ended is last. A
// stop by the operator keeps the partial work.
import {randomUUID} from 'node:crypto';
import {Op} from '../src/contracts/bridge.ts';
import {namesId} from '../src/contracts/boundary.ts';
import type {Op as AnyOp} from '../src/contracts/bridge.ts';
import {libraryProgram, type LibraryJob} from '../src/contracts/library.ts';
import {jobOf, placeKey, placeWords} from '../src/contracts/stream.ts';
import type {Control, FieldPlace, MaterialRef, Producer, ReadValue, Receipt, ReplayResult, Stage, Write, WriteSet} from '../src/contracts/stream.ts';
import type {CarriedItem, CarriedPart, CarryTake, StageConfig, StageConfigs} from '../src/contracts/stage-config.ts';
import {createSandbox, type Sandbox} from './sandbox.ts';
import {runRecordsRead} from './engines/readback-records.ts';
import {digestOf, mergeWrites, planChange, readbackChange, replayChange, type ChangePlan, type ReadbackResult} from './engines/change.ts';
import {LIBRARY_BARS, RERANKER_MODEL, inseparable, matchLibrary, matchOutcome, type DecisionModel, type LibraryMatch} from './decisions.ts';
import type {IntakeCandidate, IntakeChoice} from '../src/contracts/intake.ts';
import {citeAffectedRecords, explanationMessages, runDiscardReview, runTrace, type DiscardReviewResult, type TraceResult} from './engines/investigate.ts';
import {measureStage, type MeasureStageResult} from './engines/measure.ts';
import {planStage, recalculateCases, type PlanScenario} from './engines/plan.ts';
import {regionOwnerRulesFor, screenRows, type JobMaterial, type ScreenStageResult} from './engines/screen.ts';
import {isComparisonPolicy, isDiscardReview, type ComparisonPolicy, type DiscardReview} from '../src/contracts/stage-config.ts';
import {runDefineStage, runTeachingStage, type DefineResult, type RevisionRecord} from './engines/define.ts';
import {runCarriedReplayStage, runMonitorStage, runRecordedReplayStage, type MonitorResult} from './engines/monitor.ts';
import {runCommunicateStage, type CommunicateResult} from './engines/communicate.ts';
import {runNextContactStage} from './engines/next-contact.ts';
import {settleStage, type StageState} from './criteria.ts';
import {recordOfObject} from './tenant/records.ts';
import type {TenantSource} from './tenant/source.ts';

export const GENERATION_MODEL = 'Qwen3-4B-Instruct-2507';

export const CODE: Producer = {kind: 'code'};
export const DECISION: Producer = {kind: 'decision', model: RERANKER_MODEL};
export const PROSE: Producer = {kind: 'generation', model: GENERATION_MODEL, purpose: 'explanation'};
export const OPERATOR: Producer = {kind: 'operator'};

export interface RuntimeDeps {
  tenant: TenantSource;
  tenantId: string;
  library: readonly LibraryJob[];
  configs: StageConfigs;
  model: DecisionModel;
  stream(input: {messages: {role: 'system' | 'user' | 'assistant'; content: string}[]; maxTokens: number}, signal?: AbortSignal): AsyncIterable<string>;
  // Structured generation against a JSON schema, for a draft's sentences and the claims check.
  // A generative model may write a draft's words and an explanation, nothing else; the schema
  // bounds what it returns, and the runtime holds every number to the facts the draft cites.
  generate?(input: {messages: {role: 'system' | 'user' | 'assistant'; content: string}[]; schema: unknown; maxTokens: number}, signal?: AbortSignal): Promise<{value: unknown; tokens: number}>;
  now(): number;
}

export interface JobRequest {
  request: string;
  material: readonly JobMaterial[];
  libraryJob?: string;
  // The candidates' ids, exactly as the choice offered them. Present only on a re-post: the
  // operator's answer to an ask. `libraryJob` must be one of them.
  chosenFrom?: readonly string[];
}

// The contract's line limit for a reason or a note; every message the runtime writes is clipped
// to it, so a long error can never fail the schema and take the server down (review M-A).
const REASON_LIMIT = 600;
export const clip = (text: string, limit = REASON_LIMIT): string => (text.length <= limit ? text : text.slice(0, limit - 1) + '…');

// What intake decided about the request: the job to run, the match that chose it (null when the
// operator named it), and whether the match cleared the bars. When intake asks instead, `ask`
// carries the choice and no job runs; when the operator chose from an ask, `chosen` carries the
// candidates that were offered.
export interface Intake {
  job: LibraryJob;
  match: LibraryMatch | null;
  nearest: readonly LibraryMatch[];
  refused: boolean;
  ask?: IntakeChoice;
  chosen?: readonly IntakeCandidate[];
}

const describeMatch = (match: LibraryMatch, library: readonly LibraryJob[]): string => {
  const title = library.find((entry) => entry.jobId === match.jobId)?.title ?? '';
  const runner = match.runnerUp ? '; runner-up ' + match.runnerUp.jobId + ' at ' + match.runnerUp.score.toFixed(4) : '';
  return match.jobId + ' — "' + title + '" (' + match.score.toFixed(4) + ', margin ' + match.margin.toFixed(2) + ' in log-odds' + runner + ')';
};

const candidateOf = (match: LibraryMatch, library: readonly LibraryJob[]): IntakeCandidate => {
  const job = library.find((entry) => entry.jobId === match.jobId);
  if (!job) throw new JobInputError('The library match named an unknown job ' + match.jobId + '.', 500);
  return {jobId: match.jobId, title: job.title, triggerText: job.triggerText, score: match.score, logOdds: match.logOdds};
};

const candidatesOf = (matches: readonly LibraryMatch[], library: readonly LibraryJob[]): IntakeCandidate[] =>
  matches.map((match) => candidateOf(match, library));

// Why intake asks, in words with the scores: which bar the top match missed, and the jobs the
// operator may choose among.
const askReason = (top: LibraryMatch, candidates: readonly LibraryMatch[], library: readonly LibraryJob[]): string => {
  const title = library.find((entry) => entry.jobId === top.jobId)?.title ?? '';
  const below = top.score < LIBRARY_BARS.tau
    ? 'scored ' + top.score.toFixed(4) + ', below τ=' + LIBRARY_BARS.tau
    : 'cleared τ but its margin over ' + (top.runnerUp?.jobId ?? 'the runner-up') + ' was ' + top.margin.toFixed(2) + ' in log-odds, below δ=' + LIBRARY_BARS.delta;
  const offered = candidates.map((match) => match.jobId + ' (score ' + match.score.toFixed(4) + ')').join(', ');
  return clip('The decision model cannot tell the nearest library jobs apart: ' + top.jobId + ' — "' + title + '" ' + below + '. Choose the job to run among ' + offered + '.');
};

// Intake (docs/operator-surface-runtime.md, "How a job runs", step 1). A request that names a
// library job is the operator's choice; one that does not is matched by decision. The top job
// runs when it clears τ and δ, intake asks the operator when it clears κ instead, and a top job
// below κ is refused. A re-post from a choice is checked against the candidates the model offers
// again: the reranker is deterministic, so the choice must still be the one it offered.
export async function resolveIntake(deps: RuntimeDeps, request: JobRequest): Promise<Intake> {
  if (request.libraryJob && request.chosenFrom) {
    const matches = await matchLibrary(deps.model, request.request, deps.library);
    const top = matches[0];
    if (!top || matchOutcome(top) !== 'ask') {
      const why = !top
        ? 'the library is empty.'
        : matchOutcome(top) === 'run'
          ? 'the decision model now runs ' + top.jobId + ' on its own.'
          : 'nothing in the library is near.';
      throw new JobInputError('The request is no longer a choice to answer: ' + why, 409);
    }
    const offered = inseparable(matches);
    const ids = offered.map((match) => match.jobId);
    const same = request.chosenFrom.length === ids.length && ids.every((id, index) => id === request.chosenFrom![index]);
    if (!same || !ids.includes(request.libraryJob)) {
      throw new JobInputError('The choice does not match the candidates the decision model offered: ' + ids.join(', ') + '.', 409);
    }
    const job = deps.library.find((entry) => entry.jobId === request.libraryJob);
    if (!job) throw new JobInputError('The library has no job ' + request.libraryJob + '.', 404);
    return {job, match: null, nearest: [], refused: false, chosen: candidatesOf(offered, deps.library)};
  }
  if (request.libraryJob) {
    const job = deps.library.find((entry) => entry.jobId === request.libraryJob);
    if (!job) throw new JobInputError('The library has no job ' + request.libraryJob + '.', 404);
    return {job, match: null, nearest: [], refused: false};
  }
  const matches = await matchLibrary(deps.model, request.request, deps.library);
  const top = matches[0];
  if (!top) throw new JobInputError('The library is empty; no program can be chosen.', 503);
  const job = deps.library.find((entry) => entry.jobId === top.jobId);
  if (!job) throw new JobInputError('The library match named an unknown job ' + top.jobId + '.', 500);
  const outcome = matchOutcome(top);
  if (outcome === 'ask') {
    const candidates = inseparable(matches);
    return {
      job, match: top, nearest: matches.slice(0, 3), refused: false,
      ask: {request: request.request, reason: askReason(top, candidates, deps.library), candidates: candidatesOf(candidates, deps.library)},
    };
  }
  return {job, match: top, nearest: matches.slice(0, 3), refused: outcome === 'refuse'};
}

const refusalReason = (intake: Intake, library: readonly LibraryJob[]): string => {
  const nearest = intake.nearest.map((match) => describeMatch(match, library)).join('; ');
  return clip('No library job cleared the bars (τ=' + LIBRARY_BARS.tau + ', δ=' + LIBRARY_BARS.delta + ' in log-odds). Nearest: ' + nearest + '.');
};

// The reason `program.set` gives when the operator chose the job from an ask. The chosen job
// comes first, then the other jobs the model could not separate, with their scores.
const chosenReason = (job: LibraryJob, chosen: readonly IntakeCandidate[]): string => {
  const ordered = [chosen.find((candidate) => candidate.jobId === job.jobId), ...chosen.filter((candidate) => candidate.jobId !== job.jobId)].filter((candidate): candidate is IntakeCandidate => candidate !== undefined);
  const list = ordered.map((candidate) => candidate.jobId + ' (' + candidate.score.toFixed(4) + ')').join(', ');
  return 'The operator chose library job ' + job.jobId + ' — "' + job.title + '" — among the jobs the decision model could not separate: ' + list + '.';
};

export interface AnswerRequest {
  kind: 'gate' | 'confirm' | 'attest' | 'fields' | 'scenario' | 'classify' | 'stop';
  [key: string]: unknown;
}

interface PendingInput {
  kind: 'attest' | 'fields' | 'scenario' | 'classify';
  criterionId: string;
  fields: readonly string[];
  // A classify request: the classes the definition had when asked, and the case the person
  // classifies. The answer writes the one field `class` for that case alone.
  classIds: ReadonlySet<string>;
  caseId: string | undefined;
  scenarioId?: string;
  answered: boolean;
  resolve: (op: AnyOp) => void;
}

// What the runtime knows about a plan scenario: its construction, the stage that set it, the
// request that asked for a change, and the change the operator made.
export interface PlanScenarioState {
  scenario: PlanScenario;
  stageId: string;
  criterionId: string;
  leaves: Map<string, {baseline: number; scenario: number}>;
  change?: {changeId: string; stepId: string; baseline?: number; scenario?: number};
}

// What the runtime knows about a gate it requested: the exact action, the values the replay
// read, the operator's answer and the write that followed, and the readback when it comes.
// criteria.ts checks the four change kinds from these, the way the boundary corroborates them.
export interface GateRecord {
  gateId: string;
  stageId: string;
  writeSet: WriteSet;
  controls: Control[];
  digest: string;
  replay: ReplayResult;
  answer: 'approved' | 'declined' | null;
  applied: number;
  readback: ReadbackResult | null;
}

// The plan a change policy's stage built, held for the stage that requests its gate when that is a
// later one (ADR 0016). The gate stage requests, waits and writes exactly this plan.
export interface PlannedChange {
  // The stage the policy sits on, which built the plan and opened its tables.
  stageId: string;
  // The stage that requests the gate (job-prefixed).
  gateStageId: string;
  plan: ChangePlan;
}

interface PendingGate {
  gateId: string;
  digest: string;
  resolve: (op: AnyOp) => void;
}

export class JobInputError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'JobInputError';
    this.status = status;
  }
}

// One running job. Its capability is issued once, in a response header, and is the only way to
// answer it; a saved stream cannot steer a run.
export class JobSession {
  readonly jobId: string;
  readonly capability: string;
  readonly deps: RuntimeDeps;
  readonly ops: AnyOp[] = [];
  readonly screens = new Map<string, ScreenStageResult>();
  readonly traces = new Map<string, TraceResult>();
  // What each Phase 4 stage established, for the criteria and a later teaching check to read.
  readonly defines = new Map<string, DefineResult>();
  // R-F6: the repeated confusion a watch stage answered and the example it revised, kept in
  // memory so the c2 fields read what the job actually did (the stream does not change).
  readonly revisions: RevisionRecord[] = [];
  readonly monitors = new Map<string, MonitorResult>();
  readonly communicates = new Map<string, CommunicateResult>();
  readonly divergences = new Map<string, string>();
  // The causes decided from the records, by stage, the records each cites and its receipts.
  readonly causes: {stageId: string; recordIds: string[]; receipts: Receipt[]}[] = [];
  readonly operatorChecks = new Map<string, boolean>();
  // The material the operator brought, so a field rule may read a fact the tenant does not hold.
  material: readonly JobMaterial[] = [];
  readonly recorded: {stageId: string; subject: string; field: string; value: string; requestId?: string; byOperator: boolean}[] = [];
  readonly asked = new Set<string>();
  // The job's sandbox: one per run, the only place a change writes.
  readonly sandbox: Sandbox;
  readonly measures = new Map<string, MeasureStageResult>();
  readonly plans = new Map<string, PlanScenarioState>();
  readonly gates = new Map<string, GateRecord>();
  // The plan a change policy's stage built for a later gate stage, until that stage takes it.
  plannedChange: PlannedChange | null = null;
  ended = false;
  stopReason: string | null = null;
  private readonly pending = new Map<string, PendingInput>();
  private readonly pendingGates = new Map<string, PendingGate>();
  private readonly listeners = new Set<(op: AnyOp) => void>();

  constructor(jobId: string, capability: string, deps: RuntimeDeps) {
    this.jobId = jobId;
    this.capability = capability;
    this.deps = deps;
    this.sandbox = createSandbox(deps.tenant, deps.tenantId);
  }

  onOp(listener: (op: AnyOp) => void): void {
    this.listeners.add(listener);
  }

  // Validate before writing. A line that fails validation never reaches the stream.
  write(op: AnyOp): AnyOp {
    const parsed = Op.safeParse(op);
    if (!parsed.success) {
      throw new JobInputError('The runtime produced an invalid operation ' + op.op + ': ' + parsed.error.issues.slice(0, 3).map((issue) => issue.path.join('.') + ' ' + issue.message).join('; '), 500);
    }
    this.ops.push(parsed.data);
    for (const listener of this.listeners) listener(parsed.data);
    return parsed.data;
  }

  stopped(): boolean {
    return this.stopReason !== null;
  }

  stop(reason: string): void {
    this.stopReason = reason;
    for (const [requestId, input] of this.pending) {
      // A stop answers nothing; the engine is told by stopped(), and the wait is released.
      input.resolve({op: 'status', text: 'Stopped before the answer arrived.', by: OPERATOR} as AnyOp);
      this.pending.delete(requestId);
    }
    for (const [gateId, gate] of this.pendingGates) {
      gate.resolve({op: 'status', text: 'Stopped before the gate was answered.', by: OPERATOR} as AnyOp);
      this.pendingGates.delete(gateId);
    }
  }

  // The engine waits here for the operator; the answer route resolves it.
  awaitAnswer(requestId: string, expected: {kind: 'attest' | 'fields'; criterionId: string; fields?: readonly string[]}): Promise<AnyOp> {
    this.asked.add(requestId);
    return new Promise((resolve) => {
      this.pending.set(requestId, {kind: expected.kind, criterionId: expected.criterionId, fields: expected.fields ?? [], classIds: new Set(), caseId: undefined, answered: false, resolve});
    });
  }

  // The define engine waits here for the operator's class of a case; the answer route resolves
  // it. A classify answer is the request's answer, not a recorded value (ADR 0013).
  awaitClassify(requestId: string, expected: {criterionId: string; classIds: ReadonlySet<string>; caseId: string}): Promise<AnyOp> {
    this.asked.add(requestId);
    return new Promise((resolve) => {
      this.pending.set(requestId, {kind: 'classify', criterionId: expected.criterionId, fields: [], classIds: expected.classIds, caseId: expected.caseId, answered: false, resolve});
    });
  }

  // The plan engine waits here for the operator to change one input; the answer route resolves
  // it with the scenario.changed it wrote.
  awaitScenario(requestId: string, expected: {scenarioId: string; criterionId: string}): Promise<AnyOp> {
    this.asked.add(requestId);
    return new Promise((resolve) => {
      this.pending.set(requestId, {kind: 'scenario', criterionId: expected.criterionId, fields: [], classIds: new Set(), caseId: undefined, scenarioId: expected.scenarioId, answered: false, resolve});
    });
  }

  // The change engine waits here for the operator's gate answer; the answer route resolves it
  // with the gate.answered it wrote.
  awaitGate(gateId: string, expected: {digest: string}): Promise<AnyOp> {
    this.asked.add(gateId);
    return new Promise((resolve) => {
      this.pendingGates.set(gateId, {gateId, digest: expected.digest, resolve});
    });
  }

  // An operator's answer, validated with Op and only for something the job asked.
  answer(body: AnswerRequest): AnyOp {
    if (this.ended) throw new JobInputError('This job has ended.', 409);
    const op = this.operatorOp(body);
    const parsed = Op.safeParse(op);
    if (!parsed.success) {
      throw new JobInputError('That answer is not a valid operation: ' + parsed.error.issues.slice(0, 3).map((issue) => issue.path.join('.') + ' ' + issue.message).join('; '), 422);
    }
    const requestId = typeof body.requestId === 'string' ? body.requestId : undefined;
    const written = this.write(parsed.data);
    if (body.kind === 'attest') this.operatorChecks.set(String(requestId), parsed.data.op === 'criterion.checked' ? parsed.data.met : false);
    // A classify answer is the request's answer, not a value the job records: it never enters
    // session.recorded, which feeds fields-recorded criteria (ADR 0013).
    if (written.op === 'fields.recorded' && body.kind !== 'classify') {
      for (const value of written.values) this.recorded.push({stageId: written.stageId, subject: written.subject, field: value.field, value: value.value, requestId: written.requestId, byOperator: written.by.kind === 'operator'});
    }
    // The engine is waiting on this request; release it with the answer it was given. The
    // request is marked answered before it is released, so a second answer is refused as a
    // request that was already answered rather than only as one that no longer exists.
    if (requestId !== undefined) {
      const request = this.pending.get(requestId);
      if (request) {
        request.answered = true;
        request.resolve(written);
        this.pending.delete(requestId);
      }
    }
    if (body.kind === 'gate') {
      const gateId = String(body.gateId ?? '');
      const gate = this.pendingGates.get(gateId);
      if (gate) {
        gate.resolve(written);
        this.pendingGates.delete(gateId);
      }
    }
    return written;
  }

  // Turn an operator's answer into the operation the stream records. Each kind is only valid
  // for something the job actually asked.
  private operatorOp(body: AnswerRequest): AnyOp {
    switch (body.kind) {
      case 'attest': {
        const requestId = String(body.requestId ?? '');
        const request = this.pending.get(requestId);
        if (!request || request.kind !== 'attest') throw new JobInputError('No open attestation request matches ' + requestId + '.', 404);
        if (typeof body.met !== 'boolean') throw new JobInputError('An attestation says whether the statement holds.', 422);
        return {op: 'criterion.checked', criterionId: request.criterionId, met: body.met, evidence: [], note: typeof body.note === 'string' ? body.note.slice(0, 600) : undefined, requestId, by: OPERATOR} as AnyOp;
      }
      case 'fields': {
        const requestId = String(body.requestId ?? '');
        const request = this.pending.get(requestId);
        if (!request || request.kind !== 'fields') throw new JobInputError('No open request for values matches ' + requestId + '.', 404);
        const values = Array.isArray(body.values) ? body.values : [];
        const stageId = this.stageOfCriterion(request.criterionId) ?? '';
        // The subject is the criterion's own: the checker compares it with the check.
        const subject = this.subjectOfCriterion(request.criterionId) ?? String(body.subject ?? '');
        const cleaned = values.map((value) => {
          const entry = value as {field?: unknown; value?: unknown};
          if (typeof entry.field !== 'string' || !request.fields.includes(entry.field)) throw new JobInputError('The request did not ask for the field ' + String(entry.field) + '.', 422);
          if (typeof entry.value !== 'string' || !entry.value.trim()) throw new JobInputError('Field ' + entry.field + ' needs a value.', 422);
          return {field: entry.field, value: entry.value.trim().slice(0, 600), receipts: []};
        });
        if (!cleaned.length) throw new JobInputError('An answer to a request for values supplies at least one value.', 422);
        return {op: 'fields.recorded', stageId, subject, values: cleaned, requestId, by: OPERATOR} as AnyOp;
      }
      case 'classify': {
        const requestId = String(body.requestId ?? '');
        const request = this.pending.get(requestId);
        // A request that was not asked, is not a classify request, or was already answered
        // refuses; nothing is written.
        if (!request || request.kind !== 'classify') throw new JobInputError('No open classify request matches ' + requestId + '.', 422);
        if (request.answered) throw new JobInputError('Classify request ' + requestId + ' was already answered.', 422);
        const classId = typeof body.classId === 'string' ? body.classId : '';
        if (!classId || !request.classIds.has(classId)) throw new JobInputError('Class ' + classId + ' is not a class of the definition this request asked about.', 422);
        // A classify request always names the case it asked about. One without a case is a bug
        // in the runtime, so the answer stops rather than recording it against an empty subject.
        if (!request.caseId) throw new JobInputError('Classify request ' + requestId + ' names no case, so no class can be recorded for it.', 500);
        const stageId = this.stageOfCriterion(request.criterionId) ?? '';
        return {op: 'fields.recorded', stageId, subject: request.caseId, values: [{field: 'class', value: classId, receipts: []}], requestId, by: OPERATOR} as AnyOp;
      }
      case 'scenario': {
        const requestId = String(body.requestId ?? '');
        const request = this.pending.get(requestId);
        if (!request || request.kind !== 'scenario' || !request.scenarioId) throw new JobInputError('No open scenario request matches ' + requestId + '.', 404);
        const plan = this.plans.get(request.scenarioId);
        if (!plan) throw new JobInputError('Scenario ' + request.scenarioId + ' was not set by this job.', 422);
        const stepId = String(body.stepId ?? '');
        const step = plan.scenario.templates.find((template) => template.stepId === stepId);
        if (!step || step.op !== 'input') throw new JobInputError(stepId ? 'Scenario ' + request.scenarioId + ' has no input ' + stepId + '.' : 'A scenario change names the input it changes.', 422);
        const baseline = typeof body.baseline === 'number' && Number.isFinite(body.baseline) ? body.baseline : undefined;
        const scenario = typeof body.scenario === 'number' && Number.isFinite(body.scenario) ? body.scenario : undefined;
        if (baseline === undefined && scenario === undefined) throw new JobInputError('A scenario change gives the input a new value in the baseline or the scenario.', 422);
        return {op: 'scenario.changed', scenarioId: request.scenarioId, changeId: 'change-' + safeId(requestId), stepId, ...(baseline === undefined ? {} : {baseline}), ...(scenario === undefined ? {} : {scenario}), requestId, by: OPERATOR} as AnyOp;
      }
      case 'confirm': {
        const subject = String(body.subject ?? '');
        const kind = body.op === 'criteria.confirmed' ? 'criteria.confirmed' : 'program.confirmed';
        if (kind === 'program.confirmed') {
          if (!this.ops.some((op) => (op.op === 'program.set' && op.program.programId === subject) || (op.op === 'program.amended' && op.amendmentId === subject))) {
            throw new JobInputError('No proposal ' + subject + ' was made by this job.', 404);
          }
          return {op: 'program.confirmed', subject, by: OPERATOR} as AnyOp;
        }
        const criteria = Array.isArray(body.criteria) ? body.criteria.map(String) : [];
        if (!criteria.length) throw new JobInputError('Name the criteria to confirm.', 422);
        // A confirmation answers a proposal's criteria, and only those (review M-C). Phase 1
        // makes no proposal, so there is nothing to confirm.
        const proposed = this.ops.some((op) => (op.op === 'program.set' && op.program.source === 'proposed') || (op.op === 'program.amended' && op.source === 'proposed'));
        if (!proposed) throw new JobInputError('This job proposed no criteria to confirm.', 409);
        const brought = new Set<string>();
        for (const op of this.ops) {
          if (op.op !== 'job.framed') continue;
          for (const criterion of op.frame.doneWhen) if (criterion.source !== 'library') brought.add(criterion.id);
        }
        const unknown = criteria.filter((id) => !brought.has(id));
        if (unknown.length) throw new JobInputError('No proposal brought ' + unknown.join(', ') + ' to confirm.', 404);
        return {op: 'criteria.confirmed', criteria, by: OPERATOR} as AnyOp;
      }
      case 'gate': {
        const gateId = String(body.gateId ?? '');
        const gate = this.ops.find((op) => op.op === 'gate.requested' && op.gateId === gateId);
        if (!gate || gate.op !== 'gate.requested') throw new JobInputError('No gate ' + gateId + ' was requested by this job.', 404);
        // A gate takes one answer. This check and the write that records the answer happen
        // together, with no await between them, so two answers cannot both pass (review H1).
        if (this.ops.some((op) => op.op === 'gate.answered' && op.gateId === gateId)) {
          throw new JobInputError('Gate ' + gateId + ' was already answered.', 409);
        }
        if (body.answer !== 'approved' && body.answer !== 'declined') throw new JobInputError('A gate answer is approved or declined.', 422);
        // The answer carries the digest the operator was shown. A missing or different digest
        // approves nothing, so nothing is written.
        if (typeof body.digest !== 'string' || body.digest !== gate.action.digest) {
          throw new JobInputError('The answer must carry the digest of the exact action gate ' + gateId + ' requested.', 422);
        }
        return {op: 'gate.answered', gateId, answer: body.answer, digest: body.digest, by: OPERATOR} as AnyOp;
      }
      case 'stop':
        throw new JobInputError('A stop is not an operation.', 422);
      default:
        throw new JobInputError('Unknown answer kind.', 422);
    }
  }

  stageOfCriterion(criterionId: string): string | null {
    for (const op of this.ops) {
      if (op.op === 'program.set') {
        const stage = op.program.stages.find((entry) => entry.checks.includes(criterionId));
        if (stage) return stage.stageId;
      }
      if (op.op === 'program.amended') {
        const stage = op.stages.find((entry) => entry.checks.includes(criterionId));
        if (stage) return stage.stageId;
      }
    }
    return null;
  }

  subjectOfCriterion(criterionId: string): string | null {
    for (const op of this.ops) {
      if (op.op === 'job.framed') {
        const criterion = op.frame.doneWhen.find((entry) => entry.id === criterionId);
        if (criterion && criterion.check.kind === 'fields-recorded') return criterion.check.subject;
        // A next contact is asked for the recipients of the hand-off that carries it.
        if (criterion && criterion.check.kind === 'handoff-prepared') return criterion.check.recipients.join(', ');
      }
    }
    return null;
  }
}

// ---------------------------------------------------------------------------- intake

// Validate the request before the stream opens, so a bad request is a 400 rather than a
// half-written job.
export function validateJobRequest(body: unknown): JobRequest {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new JobInputError('The request body must be a JSON object.');
  const input = body as {request?: unknown; material?: unknown; libraryJob?: unknown; chosenFrom?: unknown};
  if (typeof input.request !== 'string' || !input.request.trim() || input.request.length > 20000) {
    throw new JobInputError('The request must be 1–20000 characters.');
  }
  if (!Array.isArray(input.material)) throw new JobInputError('material must be a list.');
  const ids = new Set<string>();
  const material: JobMaterial[] = input.material.map((item, index) => {
    if (!item || typeof item !== 'object') throw new JobInputError('Material ' + (index + 1) + ' is not an object.');
    const entry = item as {id?: unknown; title?: unknown; text?: unknown};
    if (typeof entry.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(entry.id)) throw new JobInputError('Material ' + (index + 1) + ' needs an id of letters, digits, dot, underscore, colon or hyphen.');
    if (ids.has(entry.id)) throw new JobInputError('Material id ' + entry.id + ' is used twice.');
    ids.add(entry.id);
    if (typeof entry.title !== 'string' || !entry.title.trim() || entry.title.length > 300) throw new JobInputError('Material ' + entry.id + ' needs a title of 1–300 characters.');
    if (typeof entry.text !== 'string' || !entry.text.length || entry.text.length > 20000) throw new JobInputError('Material ' + entry.id + ' needs text of 1–20000 characters.');
    return {id: entry.id, title: entry.title.trim(), text: entry.text};
  });
  if (input.libraryJob !== undefined && typeof input.libraryJob !== 'string') throw new JobInputError('libraryJob must be a library job id.');
  let chosenFrom: string[] | undefined;
  if (input.chosenFrom !== undefined) {
    if (!Array.isArray(input.chosenFrom) || input.chosenFrom.length < 1 || input.chosenFrom.length > 3
      || input.chosenFrom.some((id) => typeof id !== 'string' || !/^[TNMAE]\d{2}$/.test(id))) {
      throw new JobInputError('chosenFrom must be the one to three library job ids the choice offered.');
    }
    if (!input.libraryJob) throw new JobInputError('chosenFrom names the candidates; the request must also name the libraryJob chosen from them.');
    chosenFrom = input.chosenFrom as string[];
  }
  return {request: input.request.trim(), material, ...(input.libraryJob ? {libraryJob: input.libraryJob} : {}), ...(chosenFrom ? {chosenFrom} : {})};
}

function frameOf(body: JobRequest, deps: RuntimeDeps, job: LibraryJob): {frame: AnyOp; material: readonly JobMaterial[]} {
  const {material} = body;
  const program = libraryProgram(job);
  const refs: MaterialRef[] = material.map((item) => ({id: item.id, title: item.title, kind: 'file'}));
  const frame: AnyOp = {
    op: 'job.framed',
    frame: {
      jobId: 'job-' + job.jobId.toLowerCase() + '-' + randomUUID().slice(0, 8),
      tenantId: deps.tenantId,
      trigger: job.trigger,
      request: body.request,
      material: refs,
      // A refused job names the nearest library job the intake considered; the end says it did
      // not clear the bars, so the frame is not a claim that the job is that job.
      libraryJob: job.jobId,
      doneWhen: program.criteria,
    },
    by: CODE,
  };
  return {frame, material};
}

// ------------------------------------------------------------------------ the stage runners

// ------------------------------------------------------------------------ carried parts

// What a take selects, in words, for the stop reason when the selection is empty.
const takeWords = (take: CarryTake): string => {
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

// The items a take selects from one earlier stage's settled result (ADR 0015). The session's
// own results are the source — the screens, causes, definitions, measures, plans and gates it
// settled — never the stream text and never the records again. Each item carries the source's
// own receipts: a row's, a case's, the cause's own for the record it cites, a figure's
// construction, a step's, or none for a write the readback confirmed.
export function carryItems(session: JobSession, from: string, take: CarryTake): CarriedItem[] {
  switch (take.kind) {
    case 'rows': {
      const screen = session.screens.get(from);
      if (!screen) return [];
      return screen.rows
        .filter((row) => take.dispositions.includes(row.disposition) && row.key !== undefined)
        .map((row) => ({itemId: row.key!, value: row.disposition, receipts: row.receipts}));
    }
    case 'cases': {
      const define = session.defines.get(from);
      if (!define) return [];
      return define.cases
        .filter((entry) => take.classes.includes(entry.classId))
        .map((entry) => ({itemId: entry.caseId, value: entry.classId, receipts: entry.receipts}));
    }
    case 'cause': {
      // The top cause of the source stage, and only the records of the object the take names.
      // A cause cites its subject and its evidence together, so which object a cited record
      // belongs to is settled from the tenant, never by parsing its id.
      const cause = [...session.causes].reverse().find((entry) => entry.stageId === from);
      if (!cause) return [];
      const items: CarriedItem[] = [];
      for (const recordId of cause.recordIds) {
        const record = recordOfObject(session.deps.tenant, session.deps.tenantId, take.object, recordId);
        if (!record) continue;
        items.push({itemId: record.id, receipts: cause.receipts.filter((receipt) => receipt.recordId === recordId)});
      }
      return items;
    }
    case 'figures': {
      const measure = session.measures.get(from);
      if (!measure) return [];
      return take.keys.flatMap((key) => {
        const figure = measure.figures.find((entry) => entry.key === key);
        return figure ? [{itemId: key, value: figure.value, receipts: figure.construction.flatMap((step) => step.receipts)}] : [];
      });
    }
    case 'steps': {
      const plan = [...session.plans.values()].find((entry) => entry.stageId === from);
      if (!plan) return [];
      return take.stepIds.flatMap((stepId) => {
        const step = plan.scenario.steps.find((entry) => entry.stepId === stepId);
        return step ? [{itemId: stepId, value: step.baseline, receipts: step.receipts}] : [];
      });
    }
    case 'writes': {
      const items: CarriedItem[] = [];
      for (const gate of session.gates.values()) {
        if (gate.stageId !== from || !gate.readback?.matches) continue;
        for (const write of gate.writeSet.writes) items.push({itemId: write.object + ':' + write.recordId + ':' + write.field, value: write.after, receipts: []});
      }
      return items;
    }
    case 'readback': {
      // Every place the source stage's last readback read — write places and control places
      // alike, matching or not (ADR 0015). "Last" is the stage's last gate that has a readback:
      // the gate the operator answered last. A stage with no readback settles nothing here, and
      // the empty selection stops the job like any other take.
      const back = [...session.gates.values()].filter((gate) => gate.stageId === from && gate.readback).at(-1)?.readback;
      if (!back) return [];
      return (back.read ?? []).map((value) => ({
        itemId: value.object + ':' + value.recordId + ':' + value.field,
        value: value.value,
        receipts: [],
      }));
    }
  }
}

// What a stage takes from an earlier stage's settled result. One stage.carried per part follows
// the stage's stage.started and comes before anything else; the typed parts go to the stage's
// engines. An empty selection stops the job with its reason: it is never a carry of nothing.
function resolveCarries(session: JobSession, stage: Stage, config: StageConfig): Map<string, CarriedPart> {
  const carried = new Map<string, CarriedPart>();
  const job = jobOf(stage.stageId);
  for (const part of config.carry ?? []) {
    const items = carryItems(session, job + '.' + part.from, part.take);
    if (!items.length) {
      session.stop(clip('Stage ' + localStageId(stage.stageId) + ' took no ' + takeWords(part.take) + ' from ' + part.from + '.'));
      return carried;
    }
    session.write({op: 'stage.carried', stageId: stage.stageId, as: part.as, from: job + '.' + part.from, take: part.take, items: items.map((item) => ({itemId: item.itemId, ...(item.value === undefined ? {} : {value: item.value}), receipts: item.receipts})), by: CODE});
    carried.set(part.as, {as: part.as, from: part.from, take: part.take, items});
  }
  return carried;
}

const localStageId = (stageId: string): string => stageId.slice(stageId.indexOf('.') + 1);
const safeId = (value: string): string => value.replace(/[^A-Za-z0-9._:-]/g, '-');

async function runScreenStage(session: JobSession, stage: Stage, config: StageConfig, material: readonly JobMaterial[], carried: ReadonlyMap<string, CarriedPart>): Promise<void> {
  if (!config.screen) return;
  const {deps} = session;
  const result = await screenRows({policy: config.screen, material, tenant: deps.tenant, tenantId: deps.tenantId, model: deps.model, carried});
  session.screens.set(stage.stageId, result);
  const regionId = stage.stageId + '-ledger';
  const tally = new Map<string, number>();
  session.write({
    op: 'region.opened', stageId: stage.stageId,
    region: {
      regionId, kind: 'ledger', title: stage.title, fields: result.fields, total: result.total,
      slots: result.rows.map((row) => ({index: row.index, key: row.key, cells: row.cells.map((value, index) => (index < result.fields.length - 2 ? value : ''))})),
      decisionFields: {record: result.fields[0] ?? 'Record', outcome: 'Disposition'},
      outcomes: result.outcomes,
    },
    by: CODE,
  });
  for (const row of result.rows) {
    session.write({op: 'progress', regionId, done: row.index, total: result.total, unit: 'records', current: {index: row.index, key: row.key}, by: CODE});
    tally.set(row.disposition, (tally.get(row.disposition) ?? 0) + 1);
    session.write({
      op: 'rows.resolved', regionId,
      rows: [{index: row.index, key: row.key, cells: row.cells, sources: row.sources, disposition: row.disposition, reason: row.reason, receipts: row.receipts}],
      processed: row.index + 1, total: result.total,
      tally: [...tally].map(([outcome, count]) => ({outcome, count})),
      by: row.by,
    });
  }
}

async function runInvestigateStage(session: JobSession, stage: Stage, config: StageConfig, material: readonly JobMaterial[], request: string): Promise<void> {
  if (!config.investigate) return;
  if (isDiscardReview(config.investigate)) { runDiscardReviewStage(session, stage, config.investigate, material); return; }
  const {deps} = session;
  const trace = citeAffectedRecords(runTrace({trace: config.investigate, material, request, tenant: deps.tenant, tenantId: deps.tenantId}), config.investigate, deps.tenant, deps.tenantId);
  session.traces.set(stage.stageId, trace);
  const regionId = stage.stageId + '-timeline';
  session.write({
    op: 'region.opened', stageId: stage.stageId,
    region: {regionId, kind: 'timeline', title: stage.title, subjects: [trace.subject.name], extent: {items: trace.events.length}},
    by: CODE,
  });
  for (const event of trace.events) {
    session.write({
      op: 'event.placed', regionId,
      event: {eventId: event.eventId, when: event.when, at: event.when, source: event.source, text: event.text, receipts: event.receipts},
      by: CODE,
    });
  }
  if (trace.divergence) {
    session.divergences.set(stage.stageId, trace.divergence.eventId);
    session.write({op: 'divergence.marked', regionId, eventId: trace.divergence.eventId, note: trace.divergence.whyFirst, by: CODE});
  }
  // The cause is decided from the records, by code; the explanation only explains it (B1).
  if (trace.cause) {
    const causesId = stage.stageId + '-causes';
    session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: causesId, kind: 'causes', title: 'Cause'}, by: CODE});
    session.write({op: 'causes.ranked', regionId: causesId, causes: [{causeId: trace.cause.causeId, text: trace.cause.text, receipts: trace.cause.receipts}], by: CODE});
    session.causes.push({stageId: stage.stageId, recordIds: trace.cause.recordIds, receipts: trace.cause.receipts});
  }
  const narrativeId = stage.stageId + '-explanation';
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: narrativeId, kind: 'narrative', title: 'Why it happened', fields: ['explanation']}, by: CODE});
  // Prose cites only the event ids its own text names, once each (contract round 5).
  let prose = '';
  const cited = new Set<string>();
  try {
    for await (const chunk of deps.stream({messages: explanationMessages(config.investigate, trace), maxTokens: 220})) {
      if (session.stopped()) break;
      if (!chunk) continue;
      const text = chunk.slice(0, 4000);
      prose += text;
      const newCites = trace.events.map((event) => event.eventId).filter((id) => !cited.has(id) && namesId(prose, id));
      for (const id of newCites) cited.add(id);
      session.write({op: 'narrative.delta', regionId: narrativeId, field: 'explanation', text, cites: newCites, by: PROSE});
    }
  } catch (error) {
    // The explanation stopped. Say so on the stream, close the region, and fail the job: a
    // truncated explanation must never look like a finished one (review M-D).
    const message = error instanceof Error ? error.message : 'The explanation stream failed.';
    session.write({op: 'status', stageId: stage.stageId, text: clip('The explanation stopped: ' + message), by: CODE});
    session.write({op: 'narrative.done', regionId: narrativeId, field: 'explanation', by: PROSE});
    throw error;
  }
  session.write({op: 'narrative.done', regionId: narrativeId, field: 'explanation', by: PROSE});
}


// A measure stage (ADR 0012). The policy drives the engine: it settles every figure in a figure
// region and reconciles two of them in a reconciliation region, all from the records. No model
// settles a number.
async function runMeasureStage(session: JobSession, stage: Stage, config: StageConfig, material: readonly JobMaterial[], carried: ReadonlyMap<string, CarriedPart>): Promise<void> {
  const policy = config.measure;
  if (!policy) return;
  const {deps} = session;
  let result: MeasureStageResult;
  try {
    result = measureStage({policy, carried, stageId: stage.stageId, tenant: deps.tenant, tenantId: deps.tenantId, material});
  } catch (error) {
    session.stop(clip(error instanceof Error ? error.message : 'The measure could not be built from the records.'));
    return;
  }
  session.measures.set(stage.stageId, result);
  const figureRegion = stage.stageId + '-figure';
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: figureRegion, kind: 'figure', title: stage.title}, by: CODE});
  for (const figure of result.figures) {
    session.write({
      op: 'figure.settled', regionId: figureRegion, key: figure.key, label: figure.label, value: figure.value,
      ...(figure.unit === undefined ? {} : {unit: figure.unit}), ...(figure.asOf === undefined ? {} : {asOf: figure.asOf}),
      construction: figure.construction, by: CODE,
    });
  }
  if (result.reconciliation) {
    const varianceRegion = stage.stageId + '-reconciliation';
    session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: varianceRegion, kind: 'reconciliation', title: 'Differences'}, by: CODE});
    session.write({
      op: 'reconciliation.settled', regionId: varianceRegion, reconciliationId: result.reconciliation.reconciliationId,
      label: result.reconciliation.label, left: result.reconciliation.left, right: result.reconciliation.right,
      differences: result.reconciliation.differences, by: CODE,
    });
  }
}

// A plan stage (ADR 0012). The engine sets the scenario, asks the operator to change one input,
// and recalculates both cases and the gap from the same construction when the answer arrives.
async function runPlanStage(session: JobSession, stage: Stage, config: StageConfig, request: string, criteria: readonly {id: string; text: string}[], material: readonly JobMaterial[], carried: ReadonlyMap<string, CarriedPart>): Promise<void> {
  const policy = config.plan;
  if (!policy) return;
  const {deps} = session;
  const jobId = stage.stageId.split('.')[0] ?? '';
  let scenario: PlanScenario;
  try {
    scenario = planStage({policy, carried, tenant: deps.tenant, tenantId: deps.tenantId, request, jobId, material});
  } catch (error) {
    session.stop(clip(error instanceof Error ? error.message : 'The plan could not be built from the records.'));
    return;
  }
  const criterionId = jobId + '.' + policy.change.criterion;
  const prompt = criteria.find((criterion) => criterion.id === criterionId)?.text ?? 'Change one input to see both cases and the gap recalculate.';
  session.plans.set(scenario.scenarioId, {scenario, stageId: stage.stageId, criterionId, leaves: new Map(scenario.leaves)});
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: stage.stageId + '-scenario-inputs', kind: 'scenario-inputs', title: 'Inputs'}, by: CODE});
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: stage.stageId + '-scenario-series', kind: 'scenario-series', title: scenario.baselineLabel + ' and ' + scenario.scenarioLabel}, by: CODE});
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: stage.stageId + '-gap', kind: 'gap', title: 'The gap'}, by: CODE});
  session.write({op: 'scenario.set', stageId: stage.stageId, scenarioId: scenario.scenarioId, label: scenario.label, baselineLabel: scenario.baselineLabel, scenarioLabel: scenario.scenarioLabel, steps: scenario.steps, series: scenario.series, by: CODE});
  const requestId = 'scenario-' + safeId(scenario.scenarioId);
  session.write({op: 'input.requested', requestId, stageId: stage.stageId, criterionId, kind: 'scenario', scenarioId: scenario.scenarioId, prompt: clip(prompt), by: CODE});
  const answer = await session.awaitScenario(requestId, {scenarioId: scenario.scenarioId, criterionId});
  if (session.stopped() || answer.op !== 'scenario.changed') return;
  const state = session.plans.get(scenario.scenarioId)!;
  const before = state.leaves.get(answer.stepId) ?? {baseline: 0, scenario: 0};
  state.leaves.set(answer.stepId, {baseline: answer.baseline ?? before.baseline, scenario: answer.scenario ?? before.scenario});
  state.change = {changeId: answer.changeId, stepId: answer.stepId, ...(answer.baseline === undefined ? {} : {baseline: answer.baseline}), ...(answer.scenario === undefined ? {} : {scenario: answer.scenario})};
  session.write({op: 'scenario.recalculated', scenarioId: scenario.scenarioId, changeId: answer.changeId, steps: recalculateCases(scenario.templates, state.leaves), by: CODE});
}

// The stage a change policy requests its gate in: the policy's own, unless it names a later one.
const gateStageOf = (policy: NonNullable<StageConfig['change']>, policyStage: string): string => ('gate' in policy && policy.gate !== undefined ? policy.gate : policyStage);

// A change stage (ADR 0011). The policy's stage previews the write set and its controls,
// replays it on a copy, gates the exact action and waits for the operator, then applies it to
// the job's sandbox; the stage the policy names reads the writes and the controls back.

async function runChangeStage(session: JobSession, stage: Stage, config: StageConfig, changePolicy: StageConfig['change'], material: readonly JobMaterial[], request: string, carried: ReadonlyMap<string, CarriedPart>): Promise<void> {
  const {deps} = session;
  const local = localStageId(stage.stageId);
  if (config.change) {
    const policy = config.change;
    // The preview is built in code from the policy and the tenant. A control the config names
    // that cannot be placed stops the stage with its reason rather than running with fewer
    // controls than the config declared (review Low-1).
    let plan: ChangePlan;
    const gateStage = gateStageOf(policy, local);
    // Everything the preview can refuse — a place written twice with different values, a write that
    // changes nothing, a replay that disagrees — stops the stage here, inside the try, so no
    // preview refusal leaves runJob as a 500.
    try {
      plan = planChange({policy, stageId: stage.stageId, material, request, tenant: deps.tenant, tenantId: deps.tenantId, sandbox: session.sandbox, carried});
      // Write each place once.
      plan = {...plan, writeSet: {writes: mergeWrites(plan.writeSet.writes)}};
      // N1: a write whose new value is the one the record already holds is not a change.
      const noop = plan.writeSet.writes.find((write) => write.before === write.after);
      if (noop) throw new Error('The write at ' + noop.object + ' ' + noop.recordId + ' ' + noop.field + ' would leave it at ' + JSON.stringify(noop.after) + '; a write changes its value.');
      // The records the change read, so the operator sees them before the gate. A policy whose
      // gate comes in a later stage names its first table `<stage>-table`, the region a hand-off
      // of this stage's table reads (ADR 0016).
      for (const [index, table] of plan.tables.entries()) {
        const regionId = gateStage !== local && index === 0 ? stage.stageId + '-table' : stage.stageId + '-table-' + index;
        session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId, kind: 'table', title: table.title, fields: table.fields, extent: {rows: table.rows.length}}, by: CODE});
        session.write({
          op: 'rows.resolved', regionId,
          rows: table.rows.map((row, at) => ({index: at, key: table.title + ' ' + (at + 1), cells: row.cells, sources: row.sources, reason: row.reason, receipts: row.receipts})),
          processed: table.rows.length, total: table.rows.length, by: CODE,
        });
      }
    } catch (error) {
      session.stop(clip(error instanceof Error ? error.message : 'The change could not be built from the records.'));
      return;
    }
    if (gateStage !== local) {
      // The gate comes in a later stage: this stage's criteria settle first, and the plan waits.
      session.plannedChange = {stageId: stage.stageId, gateStageId: stage.stageId.slice(0, stage.stageId.length - local.length) + gateStage, plan};
    } else {
      await requestAndApplyChange(session, stage, plan);
    }
  } else if (session.plannedChange && session.plannedChange.gateStageId === stage.stageId) {
    const planned = session.plannedChange;
    session.plannedChange = null;
    await requestAndApplyChange(session, stage, planned.plan);
  }
  // The readback, in the stage the policy names (the same stage when the gate and readback share
  // one). It reads every write's new value and every control, and takes `changed` from the log.
  if (changePolicy && local === changePolicy.readback) {
    const gate = [...session.gates.values()][0];
    if (gate && gate.applied > 0 && !session.stopped()) {
      const back = readbackChange(session.sandbox, gate.writeSet, gate.controls);
      session.write({op: 'readback.checked', gateId: gate.gateId, matches: back.matches, checked: back.checked, differences: back.differences, read: back.read, changed: back.changed, by: CODE});
      gate.readback = back;
    }
  }
}

// The stage that requests the gate: it previews the write set in its write-set region, replays it
// on a copy, requests the gate for the exact action, waits for the operator, and applies the plan
// to the job's sandbox after an approval whose digest still matches.
async function requestAndApplyChange(session: JobSession, stage: Stage, plan: ChangePlan): Promise<void> {
  const {deps} = session;
  let digest = '';
  let gateId = '';
  try {
    // The previewed writes, in the stage's one write-set region.
    const writeSetRegion = stage.stageId + '-write-set';
    session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: writeSetRegion, kind: 'write-set', title: 'Previewed writes', extent: {rows: plan.writeSet.writes.length}}, by: CODE});
    const {replay, wayBackWrites} = replayChange(session.sandbox, plan);
    digest = digestOf(plan.writeSet);
    gateId = 'gate-' + safeId(stage.stageId);
    session.gates.set(gateId, {gateId, stageId: stage.stageId, writeSet: plan.writeSet, controls: plan.controls, digest, replay, answer: null, applied: 0, readback: null});
    session.write({
      op: 'gate.requested', gateId, stageId: stage.stageId,
      action: {actionId: gateId, kind: 'record.write', destination: 'crm-sandbox/' + deps.tenantId, summary: clip(plan.summary), digest},
      preview: plan.writeSet, replay, wayBack: 'The way back is the inverse write set: every write undone at its own place.', wayBackWrites,
      controls: plan.controls, by: CODE,
    });
  } catch (error) {
    session.stop(clip(error instanceof Error ? error.message : 'The change could not be built from the records.'));
    return;
  }
  // Wait for the operator's answer; the answer route writes gate.answered and releases this.
  await session.awaitGate(gateId, {digest});
  const gate = session.gates.get(gateId)!;
  // The first (and only) answer: a second is refused before it is written (review H1).
  const answered = session.ops.find((op) => op.op === 'gate.answered' && op.gateId === gateId);
  gate.answer = answered?.op === 'gate.answered' ? answered.answer : null;
  if (session.stopped()) return;
  if (gate.answer !== 'approved') {
    session.stop('The operator declined; nothing was written.');
    return;
  }
  // Re-check the digest and every before against the sandbox; if anything moved since the
  // preview, write nothing and stop.
  if (digestOf(plan.writeSet) !== digest) {
    session.stop('The preview changed since the approval; nothing was written.');
    return;
  }
  const result = session.sandbox.apply(plan.writeSet);
  if ('refused' in result) {
    session.stop(result.refused);
    return;
  }
  gate.applied = result.applied;
  session.write({op: 'write.applied', gateId, digest, applied: result.applied, by: CODE});
}

// The criteria a gate waits on: those of the stages from the policy's stage up to, not including,
// the gate stage. Every one must be met before the gate is requested (ADR 0016); the gate stage's
// own criteria (the approval, the readback) can only be settled after it.
function criteriaUnmetBeforeGate(program: {stages: readonly Stage[]; criteria: readonly {id: string; text: string}[]}, policyStage: string, gateStage: string, results: ReadonlyMap<string, boolean>): {id: string; text: string}[] {
  const number = (stageId: string): number => Number(localStageId(stageId).replace(/^s/, ''));
  const from = number(policyStage);
  const to = number(gateStage);
  const ids = program.stages.filter((entry) => number(entry.stageId) >= from && number(entry.stageId) < to).flatMap((entry) => entry.checks);
  return ids.filter((id) => results.get(id) !== true).map((id) => ({id, text: program.criteria.find((criterion) => criterion.id === id)?.text ?? id}));
}

// --------------------------------------------------------------------------------- run

export interface RunResult {
  outcome: 'done' | 'stopped' | 'failed' | 'refused';
  reason?: string;
}

export async function runJob(session: JobSession, body: JobRequest, intake: Intake): Promise<RunResult> {
  const {deps} = session;
  const {job} = intake;
  const {frame, material} = frameOf(body, deps, job);
  session.material = material;
  session.write(frame);
  const program = libraryProgram(job);

  // A request that cleared neither bar runs nothing: the frame names the nearest job the intake
  // considered, and the job ends refused with the three nearest, their titles and their scores.
  if (intake.refused) {
    const reason = refusalReason(intake, deps.library);
    session.write({op: 'job.ended', outcome: 'refused', criteria: [], reason, by: CODE} as AnyOp);
    session.ended = true;
    return {outcome: 'refused', reason};
  }

  // The stream says who chose the program: the decision model when intake matched it, the
  // operator when the request named it or when the operator chose among the candidates the model
  // could not separate (review M-E). Only code or a decision may write program.set, so code
  // writes the operator's choice, and the reason names it.
  const match = intake.match;
  const chosen = intake.chosen;
  session.write({
    op: 'program.set',
    program: {programId: 'program-' + job.jobId.toLowerCase(), source: 'library', libraryJob: job.jobId, stages: program.stages},
    reason: chosen
      ? clip(chosenReason(job, chosen))
      : match
        ? clip('The decision model matched the request to library job ' + describeMatch(match, deps.library) + '.')
        : clip('The operator chose library job ' + job.jobId + ' — "' + job.title + '".'),
    by: match ? DECISION : CODE,
  });

  // A job has at most one change policy; its stage requests the gate, and the stage the policy
  // names reads back (the same stage when they share one).
  const changeStage = program.stages.find((stage) => deps.configs[job.jobId]?.[localStageId(stage.stageId)]?.change !== undefined);
  const changePolicy = changeStage ? deps.configs[job.jobId]![localStageId(changeStage.stageId)]!.change : undefined;
  // The stage that requests the gate: the policy's own, or the later one it names (ADR 0016).
  const gateStageId = changeStage && changePolicy ? job.jobId + '.' + gateStageOf(changePolicy, localStageId(changeStage.stageId)) : undefined;
  // A job has one define policy; its teaching rule runs on whichever stage checks the teaching
  // criterion, the way a change policy's readback runs on a later stage.
  const definePolicy = program.stages.map((stage) => deps.configs[job.jobId]?.[localStageId(stage.stageId)]?.define).find((policy) => policy !== undefined);
  const criteriaState: StageState = {criteria: program.criteria, results: new Map(), session};
  for (const stage of program.stages) {
    if (session.stopped()) break;
    session.write({op: 'stage.started', stageId: stage.stageId, status: stage.title, by: CODE});
    const config = deps.configs[job.jobId]?.[localStageId(stage.stageId)];
    if (!config) throw new JobInputError('No stage configuration for ' + stage.stageId + '.', 500);
    // What this stage takes from an earlier stage's settled result (ADR 0015), written as one
    // stage.carried per part before anything else in the stage runs. An empty selection stops
    // the job with its reason.
    const carried = resolveCarries(session, stage, config);
    if (session.stopped()) {
      await settleStage(session, stage, config, criteriaState);
      session.write({op: 'stage.ended', stageId: stage.stageId, outcome: 'stopped', by: CODE});
      break;
    }
    if (config.screen) {
      // A screen that cannot read what it needs stops the job with its reason, keeping the partial
      // work, rather than failing the request (as the measure, plan and Phase 4 engines do).
      try { await runScreenStage(session, stage, config, material, carried); }
      catch (error) { session.stop(clip(error instanceof Error ? error.message : 'The screen could not be read from the records.')); }
    }
    if (config.investigate) await runInvestigateStage(session, stage, config, material, body.request.trim());
    if (config.measure) await runMeasureStage(session, stage, config, material, carried);
    if (config.plan) await runPlanStage(session, stage, config, body.request.trim(), program.criteria, material, carried);
    if (changeStage && gateStageId && stage.stageId === gateStageId && gateStageId !== changeStage.stageId) {
      // The gate comes after the stages that tell the users and ask the operator: when one of their
      // criteria is not met, the job stops here, before any gate, with nothing written.
      const unmet = criteriaUnmetBeforeGate(program, changeStage.stageId, gateStageId, criteriaState.results);
      if (unmet.length) {
        session.plannedChange = null;
        session.stop(clip('Stopped before the gate at ' + gateStageId + ': ' + unmet.map((criterion) => criterion.id + ' (' + criterion.text + ')').join('; ') + ' not met, so nothing was written.'));
      }
    }
    if (config.change || (changePolicy && (localStageId(stage.stageId) === changePolicy.readback || stage.stageId === gateStageId))) {
      await runChangeStage(session, stage, config, changePolicy, material, body.request, carried);
    }
    // The records a criterion on this stage names, read from the sandbox after the write (F3).
    if (config.records) {
      // The criterion a read answers must be one this stage checks; otherwise the read would answer
      // nothing and the criterion would be met from the gate alone (N9).
      const answered = job.jobId + '.' + config.records.criterion;
      if (!stage.checks.includes(answered)) throw new JobInputError('The records read on ' + stage.stageId + ' answers ' + answered + ', which this stage does not check.', 500);
      if (!session.stopped()) runRecordsRead(session, stage.stageId, config.records.read, answered);
    }
    try {
      // The Phase 4 engines. When the records do not hold what a stage needs, the stage stops
      // with its reason, keeping the partial work; a silent fallback would not be honest.
      if (config.nextContact) await runNextContactStage(session, stage, config.nextContact, config.handoffs ?? [], program.criteria);
      if (config.define) runDefineStage(session, stage.stageId, config.define, deps.tenant, deps.tenantId, body.request.trim(), material, carried);
      if (config.monitor) {
        // Only a policy that names an adjusted rule tests one. A01 checks the same fires-on-
        // failure and quiet-on-variation criteria as A08, so the criteria alone cannot say
        // whether this stage is the adjusted replay.
        if (config.monitor.kind === 'recorded-replay') {
          runRecordedReplayStage(session, stage.stageId, config.monitor, deps.tenant, deps.tenantId, body.request.trim(), material);
        } else if (config.monitor.kind === 'carried-recurrence' || config.monitor.kind === 'carried-feed-replay') {
          // Wave 2, W4: the monitors that work on what an earlier stage carried.
          runCarriedReplayStage(session, stage.stageId, config.monitor, deps.tenant, deps.tenantId, body.request.trim(), material, carried);
        } else {
          const adjusted = config.monitor.kind === 'alert-threshold' && config.monitor.adjusted !== undefined;
          runMonitorStage(session, stage.stageId, config.monitor, deps.tenant, deps.tenantId, body.request.trim(), material, adjusted);
        }
      }
      if (config.communicate) {
        // A draft is written by the generative model; the runtime holds every number and claim
        // to the facts it cites. A run without one stops with its reason rather than copy facts.
        const generate = deps.generate;
        if (!generate) throw new Error('A communicate stage needs a generative model to write its draft, and this run has none.');
        await runCommunicateStage(session, stage.stageId, config.communicate, deps.tenant, deps.tenantId, body.request.trim(), material, deps.model, generate, carried);
      }
      // A teaching check runs on the stage that checks it, from the job's define policy.
      const teachingRule = definePolicy && 'teaching' in definePolicy ? definePolicy.teaching : undefined;
      if (definePolicy && teachingRule) {
        const teaching = stage.checks.find((criterionId) => program.criteria.find((entry) => entry.id === criterionId)?.check.kind === 'teaching-check');
        if (teaching) await runTeachingStage(session, stage.stageId, teaching, definePolicy, teachingRule, deps.tenant, deps.tenantId, deps.model, body.request.trim(), material);
      }
    } catch (error) {
      session.stop(clip(error instanceof Error ? error.message : 'The stage could not read what it needed.'));
    }
    await settleStage(session, stage, config, criteriaState);
    session.write({op: 'stage.ended', stageId: stage.stageId, outcome: session.stopped() ? 'stopped' : 'complete', by: CODE});
  }

  const reported = program.criteria.map((criterion) => ({criterionId: criterion.id, met: criteriaState.results.get(criterion.id) === true}));
  const unmet = reported.filter((result) => !result.met).map((result) => result.criterionId);
  const outcome: RunResult['outcome'] = session.stopped() ? 'stopped' : unmet.length ? 'failed' : 'done';
  const reason = outcome === 'stopped' ? clip(session.stopReason ?? 'The operator stopped the job.')
    : outcome === 'failed' ? clip('Criteria not met: ' + unmet.join(', ') + '.') : undefined;
  session.write({op: 'job.ended', outcome, criteria: reported, reason, by: CODE} as AnyOp);
  session.ended = true;
  return {outcome, reason: unmet.length ? unmet.join(', ') : undefined};
}


// E10's discard review (a new investigate kind): the top cause is the rule that discarded the most
// accounts, and it cites that rule and the discards that show it. A synthetic trace carries the
// divergence so `cause-cited` settles from the records, and `session.causes` holds the cause.
function runDiscardReviewStage(session: JobSession, stage: Stage, policy: DiscardReview, material: readonly JobMaterial[]): void {
  const {deps} = session;
  let result: DiscardReviewResult;
  try {
    result = runDiscardReview({policy, material, tenant: deps.tenant, tenantId: deps.tenantId, rulesFor: (account) => regionOwnerRulesFor(deps.tenant, deps.tenantId, account)});
  } catch (error) {
    session.stop(clip(error instanceof Error ? error.message : 'The discard review could not be read from the records.'));
    return;
  }
  const regionId = stage.stageId + '-causes';
  const top = result.classes.find((entry) => entry.classId === result.topClassId)!;
  const receipts: Receipt[] = [
    {sourceId: 'tenant', recordId: result.producerId, field: 'condition'},
    ...result.discards.filter((discard) => discard.classId === result.topClassId).flatMap((discard) => [{sourceId: 'tenant', recordId: discard.recordId}, {sourceId: 'tenant', recordId: discard.reasonId}]),
  ];
  const text = 'The rule "' + result.producerCondition + '" discarded ' + top.count + ' account(s) as ' + result.topClassId + '; the expected step "discarded" is where the waste began.';
  // The timeline the divergence is marked on: the rule the waste is traced to. A stream marks a
  // divergence on a placed event, so the rule is placed here.
  const asOf = deps.tenant.asOf(deps.tenantId) ?? new Date().toISOString();
  const timelineId = stage.stageId + '-timeline';
  const subjectName = deps.tenant.accountById(deps.tenantId, top.recordIds[0]!)?.name ?? top.recordIds[0]!;
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId: timelineId, kind: 'timeline', title: 'The rule the waste is traced to', subjects: [subjectName], extent: {items: 1}}, by: CODE});
  session.write({op: 'event.placed', regionId: timelineId, event: {eventId: result.producerId, when: asOf, at: asOf, source: 'salesforce', text, receipts: [{sourceId: 'tenant', recordId: result.producerId}]}, by: CODE});
  session.write({op: 'divergence.marked', regionId: timelineId, eventId: result.producerId, note: 'The rule discarded the accounts under it; the waste began here.', by: CODE});
  session.write({op: 'region.opened', stageId: stage.stageId, region: {regionId, kind: 'causes', title: 'Cause'}, by: CODE});
  session.write({op: 'causes.ranked', regionId, causes: [{causeId: 'cause-' + result.topClassId, text, receipts}], by: CODE});
  const recordIds = [result.producerId, ...top.recordIds];
  session.causes.push({stageId: stage.stageId, recordIds, receipts});
  const first = deps.tenant.accountById(deps.tenantId, top.recordIds[0]!);
  session.traces.set(stage.stageId, {
    subject: {kind: 'account', id: top.recordIds[0]!, name: first?.name ?? top.recordIds[0]!},
    events: [],
    divergence: {eventId: result.producerId, step: 'discarded', whyFirst: 'The rule discarded the accounts under it; the waste began here.', expectedEventIds: []},
    ruleId: result.producerId,
    decidingRecordIds: recordIds,
    cause: {causeId: 'cause-' + result.topClassId, text, receipts, recordIds},
  });
}
