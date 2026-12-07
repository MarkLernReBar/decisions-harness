// The Phase 1 acceptance harness: run one job through /api/jobs, play the operator through
// /api/jobs/answer, and check the stream against the tenant's ground truth and the boundary
// rules. Shared by the acceptance script (which starts a fresh live.mjs with the real models)
// and by test/route.test.ts (which drives requestListener with a stub model).
import {checkStream, classifyRun} from '../../src/contracts/boundary.ts';
import type {LibraryJob} from '../../src/contracts/library.ts';
import type {StageConfigs} from '../../src/contracts/stage-config.ts';
import {LIBRARY_BARS} from '../../server/decisions.ts';
import type {Op} from '../../src/contracts/bridge.ts';
import {sameNumber} from '../../src/contracts/construction.ts';
import {placeKey, placeWords} from '../../src/contracts/stream.ts';
import type {GroundTruth, Tenant} from '../../server/tenant/model.ts';

export const JOBS = ['T02', 'T08', 'M01', 'E03', 'T01', 'A04', 'M04', 'M08'] as const;

// What the operator answers, per job. A request outside this table fails the run.
export interface OperatorScript {
  attest: string[];
  fields: Record<string, Record<string, string>>;
  // The class the operator gives a definition's classify request, by criterion (N13).
  classify?: Record<string, string>;
  // A plan job's one changed input: the step the operator moves, and the values it moves to.
  scenario?: {stepId: string; baseline?: number; scenario?: number};
}
export const OPERATOR: Record<string, OperatorScript> = {
  T02: {attest: ['T02.c4'], fields: {}},
  T08: {attest: ['T08.c3'], fields: {}},
  M01: {attest: ['M01.c3'], fields: {}},
  E03: {attest: ['E03.c4'], fields: {}},
  T01: {attest: ['T01.c1'], fields: {'T01.c2': {'fix date': '2026-11-16'}}},
  A04: {attest: ['A04.c4'], fields: {}},
  M04: {attest: ['M04.c3'], fields: {}},
  M08: {attest: ['M08.c3'], fields: {}},
  T05: {attest: [], fields: {'T05.c2': {'whether reps received the expected work': 'Yes — the first live week shows reps receiving the expected work.'}}},
  // T06 attests the correction only; its writes and its controls come from the records.
  T06: {attest: ['T06.c4'], fields: {}},
  A05: {attest: ['A05.c2', 'A05.c3'], fields: {}},
  A15: {attest: [], fields: {}},
  A11: {attest: [], fields: {}},
  T09: {attest: ['T09.c1'], fields: {}},
  N02: {attest: [], fields: {}},
  N05: {attest: [], fields: {}},
  E08: {attest: [], fields: {}},
  N04: {attest: ['N04.c3'], fields: {}, scenario: {stepId: 'start', scenario: 2}},
  N10: {attest: [], fields: {}, scenario: {stepId: 'fill', scenario: 1}},
  M14: {attest: ['M14.c2'], fields: {}, scenario: {stepId: 'demand-north-america-q1', scenario: 50}},
  // The Phase 4 jobs. N13's colleague classifies the unseen case; E06's sending owner clears
  // the copy; Tess attests for herself and for Maya on the T17 hand-off. N09 asks for nothing
  // of the operator, and A08 and A01 fill their own fields from the records.
  E06: {attest: ['E06.c3'], fields: {'E06.c1': {hypothesis: 'Version A predicts the inclusion reason earns a reply; version B predicts the call language does. We test which angle gets a reply.'}}},
  T17: {attest: ['T17.c2', 'T17.c4'], fields: {}},
  N09: {attest: [], fields: {}, classify: {'N09.c1': 'recalculated'}},
  N13: {attest: [], fields: {}, classify: {'N13.c1': 'expansion'}},
  A08: {attest: [], fields: {}},
  A01: {attest: [], fields: {}},
  T03: {attest: ['T03.c1'], fields: {}},
  N03: {attest: ['N03.c2'], fields: {}},
  // P4-D batch D3. Every fields-recorded criterion of these jobs is established by code from the
  // records, so the operator answers only the attestations the library names.
  M03: {attest: ['M03.c1'], fields: {}},
  T15: {attest: [], fields: {}},
  E11: {attest: [], fields: {}},
  M05: {attest: ['M05.c1'], fields: {}},
  M11: {attest: ['M11.c2', 'M11.c4'], fields: {}},
  T07: {attest: [], fields: {}},
  // Batch D2's measure and plan jobs. A12 attests; N11 and T12 change one input; N12's decisions
  // are the only values only a person knows.
  A12: {attest: ['A12.c1'], fields: {}},
  N11: {attest: ['N11.c1'], fields: {}, scenario: {stepId: 'quota', scenario: 80}},
  T12: {attest: ['T12.c2'], fields: {}, scenario: {stepId: 'demand-enterprise-split-q1', scenario: 100}},
  E13: {attest: [], fields: {}},
  T04: {attest: ['T04.c3'], fields: {}},
  T13: {attest: [], fields: {}},
  N12: {attest: [], fields: {'N12.c2': {'the resulting decisions': 'Approved the coverage change and deferred the enterprise split.', 'who decided': 'The CRO, with the head of GTM Operations.'}}},
  // P4-D batch D4. M13, A13 and A06 fill every field from the records; N08, T11 and N15's
  // colleague classifies an unseen case; M07's answers are the operator's own work.
  M13: {attest: [], fields: {}},
  A13: {attest: [], fields: {}},
  A06: {attest: ['A06.c1'], fields: {}},
  M07: {attest: [], fields: {'M07.c1': {'the next action': 'Q1: re-issue the credit; Q2: Amara confirms the paid-after-change case by Friday; Q3: no action.'}}},
  N08: {attest: [], fields: {}, classify: {'N08.c1': 'full-credit'}},
  T11: {attest: [], fields: {}, classify: {'T11.c1': 'covered'}},
  N15: {attest: ['N15.c2'], fields: {}},
  // Wave 2, W1's carry jobs. Only A02 asks the operator to attest; every other field is filled by
  // code from the records or the gate's readback.
  T14: {attest: [], fields: {}},
  M10: {attest: [], fields: {}},
  A03: {attest: [], fields: {}},
  A02: {attest: ['A02.c2'], fields: {}},
  M09: {attest: [], fields: {}},
  T16: {attest: [], fields: {}},
  E10: {attest: [], fields: {}},
  // The P4-D change jobs (batch D1). T10's hand-off is prepared by the runtime; its attestation
  // is the operator's. The rest fill their criteria from the records or the gate's readback.
  A09: {attest: [], fields: {}},
  T10: {attest: ['T10.c2'], fields: {}},
  A10: {attest: [], fields: {}},
  E12: {attest: [], fields: {}},
  E07: {attest: [], fields: {}},
  A14: {attest: [], fields: {}},
  M12: {attest: [], fields: {}},
  // Wave 2, W3: the investigate-and-screen and screen-and-define jobs. E04 and N06 record a field
  // only a person establishes; E15, M02 and N06 attest; N01 asks for nothing.
  E04: {attest: [], fields: {'E04.c1': {'the errors seen': 'The matching rule "Match by source and region" put Ashcombe Mills and Ashcombe Milling under one owner on the source and region both share.'}}},
  E15: {attest: ['E15.c1'], fields: {}},
  N01: {attest: [], fields: {}},
  M02: {attest: ['M02.c2'], fields: {}},
  N06: {attest: ['N06.c2', 'N06.c5'], fields: {'N06.c3': {'the decision': 'Shared credit: the commission on the disputed deal was booked and not yet paid.', 'who authorized it': 'Sales authorized the credit exception; Finance authorizes payment.'}}},
  // Wave 2, W2. E01 attests the scoped test; E14's requester attests the answer. The three plan
  // jobs change one input — the challenged rate, the capacity, and the regional lead's answer —
  // and E09's evidence that would change the call is its own changed input.
  E01: {attest: ['E01.c1'], fields: {}, scenario: {stepId: 'rate', scenario: 0.3}},
  E14: {attest: ['E14.c2'], fields: {}, scenario: {stepId: 'capacity', scenario: 2}},
  E09: {attest: [], fields: {}, scenario: {stepId: 'cost-per-meeting', scenario: 450}},
  E02: {attest: [], fields: {}},
  E16: {attest: [], fields: {}},
  N14: {attest: [], fields: {}, scenario: {stepId: 'covers', scenario: 1}},
  // P4 wave 2, batch W4. N07 and A07 settle every field from the records; E05 attests and its rep
  // classifies the unseen case; M06's rep handles the fresh case.
  N07: {attest: [], fields: {}},
  A07: {attest: [], fields: {}},
  E05: {attest: ['E05.c1'], fields: {}, classify: {'E05.c2': 'pass-over'}},
  M06: {attest: [], fields: {}, classify: {'M06.c1': 'exception'}},
};

// The Phase 2 change jobs, in the order the acceptance runs them.
export const CHANGE_JOBS = ['T05', 'A05', 'A15', 'A11'] as const;

// The P4-D change jobs (batch D1), in the order the batch acceptance runs them.
export const D1_JOBS = ['A09', 'T10', 'A10', 'E12', 'E07', 'A14', 'M12'] as const;

// The Phase 3 measure and plan jobs.
export const PHASE3_JOBS = ['T09', 'N02', 'N05', 'E08', 'N04', 'N10', 'M14'] as const;

// Batch D2's measure and plan jobs, in the order its acceptance runs them.
export const D2_JOBS = ['A12', 'N11', 'T12', 'E13', 'T04', 'T13', 'N12'] as const;

// All eight Phase 4 jobs, in the order the acceptance runs them: the five define and monitor
// jobs first, then the three communicate jobs.
export const PHASE4_JOBS = ['N13', 'A08', 'A01', 'T03', 'N03', 'E06', 'T17', 'N09'] as const;
// P4-D batch D3: the six investigate and screen library jobs.
export const D3_JOBS = ['M03', 'T15', 'E11', 'M05', 'M11', 'T07'] as const;
// P4-D batch D4: the seven define, monitor and communicate library jobs.
export const D4_JOBS = ['M13', 'A13', 'A06', 'M07', 'N08', 'T11', 'N15'] as const;

// Wave 2, W0: the carry pilot, a job of three shapes joined by what a later stage carries.
export const CARRY_JOBS = ['T06'] as const;
// Wave 2, W1: the seven carry jobs.
export const W1_JOBS = ['T14', 'M10', 'A03', 'A02', 'M09', 'T16', 'E10'] as const;

// Wave 2, W3: the investigate-and-screen and screen-and-define jobs, in the order the batch
// acceptance runs them.
export const W3_JOBS = ['E04', 'E15', 'N01', 'M02', 'N06'] as const;

// Wave 2, W2: six library jobs whose stages carry what an earlier stage settled, in the order
// the batch acceptance runs them.
export const W2_JOBS = ['E01', 'E14', 'E09', 'E02', 'E16', 'N14'] as const;
// Wave 2, batch W4: the four jobs whose stages end in a monitor or a communicate.
export const W4_JOBS = ['N07', 'A07', 'E05', 'M06'] as const;

// Whether a ledger row's key is the record the truth names. A screen's subject is the record's
// name; an investigation's names the record first, then its detail after a comma or what
// happened after a dash ("Cole Reyes, Toledo plant — no touch"). A name the list repeats
// carries its line ("Tollgate Fabrication (line 7)").
export const keyIsSubject = (key: string, subject: string): boolean =>
  [subject, subject.split(/, | — /)[0]!].some((record) =>
    key === record || (key.startsWith(record) && /^ \(line \d+\)$/.test(key.slice(record.length))));

export interface Failure {
  job: string;
  what: string;
}

export interface AskedInput {
  requestId: string;
  criterionId: string;
  // What the job asked of a person: a request's kind, or a gate's approval.
  kind: Extract<Op, {op: 'input.requested'}>['kind'] | 'gate';
}

export interface RunResult {
  ops: Op[];
  asked: AskedInput[];
}

// Who chose the program, and with what scores: the decision model's match (score, log-odds
// margin and runner-up) or the operator's named job. Read from the stream, so the acceptance
// checks the match the run actually made.
export interface Matched {
  jobId: string;
  // decision: intake matched the job. chosen: the operator chose it among the jobs the decision
  // model could not separate (ADR 0014). code: the request named the job.
  by: 'decision' | 'chosen' | 'code';
  reason: string;
  score: number | null;
  margin: number | null;
  runnerUp: {jobId: string; score: number} | null;
  // The jobs the choice offered, with their scores, when the operator chose among them.
  candidates: Array<{jobId: string; score: number}> | null;
}

export function matchOf(ops: readonly Op[]): Matched | null {
  const set = ops.find((op) => op.op === 'program.set');
  if (!set || set.op !== 'program.set') return null;
  const frame = ops.find((op) => op.op === 'job.framed');
  const jobId = frame?.op === 'job.framed' ? frame.frame.libraryJob ?? '' : '';
  if (set.by.kind !== 'decision') {
    // The runtime writes the operator's choice from an ask as code, with the candidates in its reason.
    const chosen = /^The operator chose library job \S+ — ".*" — among the jobs the decision model could not separate: (.+)\.$/.exec(set.reason);
    const candidates = chosen ? [...chosen[1]!.matchAll(/(\S+) \(([\d.]+)\)/g)].map((entry) => ({jobId: entry[1]!, score: Number(entry[2])})) : null;
    return {jobId, by: candidates?.length ? 'chosen' : 'code', reason: set.reason, score: null, margin: null, runnerUp: null, candidates: candidates?.length ? candidates : null};
  }
  const parsed = /library job (\S+) — ".*" \(([\d.]+), margin (-?[\d.]+) in log-odds; runner-up (\S+) at ([\d.]+)\)/.exec(set.reason);
  return {
    jobId,
    by: 'decision',
    reason: set.reason,
    score: parsed ? Number(parsed[2]) : null,
    margin: parsed ? Number(parsed[3]) : null,
    runnerUp: parsed ? {jobId: parsed[4]!, score: Number(parsed[5])} : null,
    candidates: null,
  };
}

export interface HarnessContext {
  origin: string;
  tenant: Tenant;
  library: readonly LibraryJob[];
  // The stage configs, so the boundary holds each hand-off to its declared part.
  stageConfigs: StageConfigs;
}

// The rows a define stage writes to a table region, held to the scenario's hand-written truth
// (review F1/F4): the region holds exactly those rows, each row's cells and receipts equal the
// truth's (the receipts as a set), and the hand-off that names the region carries it. Returns one
// problem per wrong row, or an empty list when the region reads as the truth says.
export function checkTruthRows(
  truth: {rows?: {regionId: string; key: string; cells: string[]; receipts: {sourceId: string; recordId: string; field?: string}[]}[]},
  ops: readonly Op[],
): string[] {
  const wanted = truth.rows ?? [];
  if (!wanted.length) return [];
  const byRegion = new Map<string, readonly {key?: string; cells?: readonly string[]; receipts?: readonly {sourceId: string; recordId?: string; field?: string}[]}[]>();
  for (const op of ops) if (op.op === 'rows.resolved') byRegion.set(op.regionId, op.rows);
  const problems: string[] = [];
  for (const regionId of new Set(wanted.map((row) => row.regionId))) {
    const rows = byRegion.get(regionId) ?? [];
    const expected = wanted.filter((row) => row.regionId === regionId);
    if (rows.length !== expected.length) {
      problems.push('region ' + regionId + ' holds ' + rows.length + ' rows, the truth ' + expected.length);
      continue;
    }
    for (const row of expected) {
      const found = rows.find((candidate) => candidate.key === row.key);
      if (!found) { problems.push('region ' + regionId + ' has no row ' + row.key); continue; }
      if (JSON.stringify(found.cells) !== JSON.stringify(row.cells)) problems.push('row ' + row.key + ' is ' + JSON.stringify(found.cells) + ', the truth ' + JSON.stringify(row.cells));      const actual = new Set((found.receipts ?? []).map((receipt) => receipt.sourceId + '\u0000' + (receipt.recordId ?? '') + '\u0000' + (receipt.field ?? '')));
      const want = new Set(row.receipts.map((receipt) => receipt.sourceId + '\u0000' + receipt.recordId + '\u0000' + (receipt.field ?? '')));
      if (actual.size !== want.size || [...want].some((key) => !actual.has(key))) problems.push('row ' + row.key + ' receipts are ' + [...actual].join(', ') + ', the truth ' + [...want].join(', '));
    }
    if (!ops.some((op) => op.op === 'handoff.prepared' && op.regionId === regionId)) problems.push('no hand-off carries region ' + regionId);
  }
  return problems;
}

export async function answerOn(ctx: HarnessContext, capability: string, body: unknown): Promise<void> {
  const response = await fetch(ctx.origin + '/api/jobs/answer', {
    method: 'POST',
    headers: {Origin: ctx.origin, 'Content-Type': 'application/json', 'X-Job-Capability': capability},
    body: JSON.stringify(body),
  });
  if (response.status !== 200) throw new Error('The answer was refused: ' + response.status + ' ' + (await response.text()));
}

// Run one job, answering what the operator is asked for as it is asked.
export type OnAsk = (op: Extract<Op, {op: 'input.requested'}>, capability: string) => Promise<void>;
export type OnGate = (op: Extract<Op, {op: 'gate.requested'}>, capability: string) => Promise<void>;

export interface RunOptions {
  // The operator's gate answer, when the job gates.
  onGate?: OnGate;
  // The library job the operator names; omitted, intake matches the job by decision.
  libraryJob?: string;
}

export async function runJobOn(ctx: HarnessContext, jobId: string, onAsk: OnAsk, options: RunOptions = {}): Promise<RunResult> {
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId);
  if (!scenario) throw new Error('The tenant has no scenario ' + jobId + '.');
  // No libraryJob: the browser sends a request and files, and intake matches the job by
  // decision (brief A1). The scenario only supplies the request and the material.
  const body = {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    ...(options.libraryJob ? {libraryJob: options.libraryJob} : {}),
  };
  const response = await fetch(ctx.origin + '/api/jobs', {method: 'POST', headers: {Origin: ctx.origin, 'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (response.status !== 200) throw new Error(jobId + ' was refused: ' + response.status + ' ' + (await response.text()));
  const capability = response.headers.get('x-job-capability');
  if (!capability) throw new Error(jobId + ' issued no capability.');
  const ops: Op[] = [];
  const asked: AskedInput[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, {stream: true});
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const op = JSON.parse(line) as Op;
      ops.push(op);
      if (op.op === 'input.requested') {
        asked.push({requestId: op.requestId, criterionId: op.criterionId, kind: op.kind});
        await onAsk(op, capability);
      }
      if (op.op === 'gate.requested') {
        asked.push({requestId: op.gateId, criterionId: '', kind: 'gate'});
        if (options.onGate) await options.onGate(op, capability);
      }
    }
  }
  return {ops, asked};
}

// The operator's part: attest with a short note, and give the values the job asked for. A
// request the operator did not expect is recorded, and the run fails on it.
export function operatorPart(ctx: HarnessContext, expected: OperatorScript, unexpected: string[]) {
  return async (op: Extract<Op, {op: 'input.requested'}>, capability: string): Promise<void> => {
    if (op.kind === 'scenario') {
      const change = expected.scenario;
      if (!change) {
        unexpected.push('a change to scenario ' + op.scenarioId + ' for ' + op.criterionId);
        return;
      }
      await answerOn(ctx, capability, {kind: 'scenario', requestId: op.requestId, scenarioId: op.scenarioId, stepId: change.stepId, ...(change.baseline === undefined ? {} : {baseline: change.baseline}), ...(change.scenario === undefined ? {} : {scenario: change.scenario})});
      return;
    }
    if (op.kind === 'attest') {
      if (!expected.attest.includes(op.criterionId)) unexpected.push('an attestation for ' + op.criterionId);
      await answerOn(ctx, capability, {kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the thread.'});
      return;
    }
    if (op.kind === 'classify') {
      const classId = expected.classify?.[op.criterionId];
      if (!classId) unexpected.push('a classify answer for ' + op.criterionId);
      await answerOn(ctx, capability, {kind: 'classify', requestId: op.requestId, classId: classId ?? 'not expected'});
      return;
    }
    const values = expected.fields[op.criterionId];
    if (!values) unexpected.push('values for ' + op.criterionId);
    await answerOn(ctx, capability, {
      kind: 'fields',
      requestId: op.requestId,
      values: (op.fields ?? []).map((field) => ({field, value: values?.[field] ?? 'not expected'})),
    });
  };
}

// ---------------------------------------------------------------- the job's own assertions

// The job-level checks every run is held to: the frame first, the job done with every criterion
// met, the match the intake made, the boundary rules and a decision-led run. They return false
// when the stream says the job never finished, and there is nothing left to compare.
function checkRun(ctx: HarnessContext, jobId: string, result: RunResult, failures: Failure[], options: {requireDecisionMatch?: boolean}): boolean {
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId);
  if (!scenario) {
    failures.push({job: jobId, what: 'no scenario in the tenant'});
    return false;
  }
  const {ops} = result;
  const fail = (what: string) => failures.push({job: jobId, what});
  if (ops[0]?.op !== 'job.framed') fail('the first operation is ' + ops[0]?.op + ', not job.framed');
  const ended = ops.at(-1);
  if (!ended || ended.op !== 'job.ended') {
    fail('the stream does not end with job.ended');
    return false;
  }
  if (ended.outcome !== 'done') {
    fail('the job ended ' + ended.outcome + ': ' + String(ended.reason ?? ''));
    return false;
  }
  // Intake must have matched this scenario's own job, by decision, clearing \u03c4 and \u03b4, or asked
  // and had the operator choose it among the jobs the model could not separate (ADR 0014) \u2014
  // unless the operator named it (Phase 2's change jobs, whose request the reranker cannot separate).
  const matched = matchOf(ops);
  if (!matched) fail('no program.set: intake chose no job');
  else if (options.requireDecisionMatch === false) {
    if (matched.jobId !== jobId) fail('intake matched ' + matched.jobId + ', not ' + jobId);
  } else if (matched.by === 'chosen') {
    if (matched.jobId !== jobId) fail('the operator chose ' + matched.jobId + ', not ' + jobId);
    if (!matched.candidates!.some((candidate) => candidate.jobId === jobId)) fail('the operator chose ' + jobId + ', which the choice did not offer: ' + matched.reason);
  } else {
    if (matched.jobId !== jobId) fail('intake matched ' + matched.jobId + ', not ' + jobId);
    if (matched.by !== 'decision') fail('intake did not match by decision');
    if (matched.score === null || matched.margin === null || !matched.runnerUp) fail('the match reason names no score, margin or runner-up: ' + matched.reason);
    else {
      if (matched.score < LIBRARY_BARS.tau) fail('the match scored ' + matched.score + ', below \u03c4');
      if (matched.margin < LIBRARY_BARS.delta) fail('the match margin ' + matched.margin.toFixed(3) + ' is below \u03b4');
    }
  }
  if (ended.criteria.some((criterion) => !criterion.met)) fail('the job reported an unmet criterion');
  const violations = checkStream(ops, {library: ctx.library, stageConfigs: ctx.stageConfigs});
  if (violations.length) fail('checkStream found ' + violations.length + ' violation(s): ' + violations.slice(0, 3).map((violation) => violation.rule + ' ' + violation.message).join(' | '));
  const run = classifyRun(ops, {library: ctx.library, stageConfigs: ctx.stageConfigs});
  if (run.run !== 'decision-led') fail('classifyRun is ' + run.run);
  return true;
}

export function checkJob(ctx: HarnessContext, jobId: string, result: RunResult, failures: Failure[], options: {requireDecisionMatch?: boolean} = {}): void {
  if (!checkRun(ctx, jobId, result, failures, options)) return;
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  // A staged truth has one entry per stage and a list of carries. checkShapeTruth has no staged
  // branch, so handing it one would check nothing and say nothing: refuse it and name the check
  // that does hold it (review 2).
  if (scenario.groundTruth.shape === 'staged') {
    failures.push({job: jobId, what: 'the truth is staged; checkStaged holds its stages and carries (checkStagedPhase4 adds the Phase 4 ones), and checkJob checked none of them.'});
    return;
  }
  checkShapeTruth(jobId, scenario.groundTruth, result.ops, (what) => failures.push({job: jobId, what}));
}

// A staged truth (ADR 0015, section 3): one check per stage on that stage's own operations, the
// values a stage recorded compared with what its truth lists, and each carry's items compared
// with the stream's own stage.carried.
export function checkStaged(ctx: HarnessContext, jobId: string, result: RunResult, failures: Failure[], options: {requireDecisionMatch?: boolean} = {}): void {
  if (!checkRun(ctx, jobId, result, failures, options)) return;
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const truth = scenario.groundTruth;
  const fail = (what: string) => failures.push({job: jobId, what});
  if (truth.shape !== 'staged') {
    fail('the truth is ' + truth.shape + ', not a staged truth');
    return;
  }
  for (const stage of truth.stages) {
    const scoped = stageOps(result.ops, jobId + '.' + stage.stageId);
    if (!scoped.length) {
      fail('stage ' + stage.stageId + ' never started');
      continue;
    }
    if (stage.truth) checkShapeTruth(jobId, stage.truth, scoped, fail);
    // The values the stage recorded from the records for its fields-recorded criteria. A value
    // the operator supplied is the operator's answer, and is not in the truth.
    for (const wanted of stage.fields ?? []) {
      const recorded = scoped.flatMap((op) => (op.op === 'fields.recorded' ? op.values : [])).filter((value) => value.field === wanted.field).at(-1);
      if (!recorded) fail('stage ' + stage.stageId + ' recorded no ' + wanted.field);
      else if (recorded.value !== wanted.value) fail('stage ' + stage.stageId + ' recorded ' + wanted.field + ' as ' + JSON.stringify(recorded.value) + ', the truth ' + JSON.stringify(wanted.value));
    }
  }
  for (const carry of truth.carries) {
    const op = result.ops.find((entry) => entry.op === 'stage.carried' && entry.stageId === jobId + '.' + carry.to && entry.as === carry.as);
    if (!op || op.op !== 'stage.carried') {
      fail('stage ' + carry.to + ' never carried ' + carry.as + ' from ' + carry.from);
      continue;
    }
    if (op.from !== jobId + '.' + carry.from) fail('stage ' + carry.to + ' carried ' + carry.as + ' from ' + op.from + ', the truth names ' + carry.from);
    const ids = op.items.map((item) => item.itemId);
    if (JSON.stringify([...ids].sort()) !== JSON.stringify([...carry.itemIds].sort())) {
      fail('stage ' + carry.to + ' carried ' + ids.join(', ') + ' as ' + carry.as + ', the truth ' + carry.itemIds.join(', '));
    }
  }
}

// One stage's own operations: from its stage.started up to the next stage.started or job.ended
// (ADR 0015, section 4), so a stage is checked on what it wrote and nothing else.
export function stageOps(ops: readonly Op[], stageId: string): Op[] {
  const at = ops.findIndex((op) => op.op === 'stage.started' && op.stageId === stageId);
  if (at === -1) return [];
  const next = ops.findIndex((op, index) => index > at && (op.op === 'stage.started' || op.op === 'job.ended'));
  return ops.slice(at, next === -1 ? ops.length : next);
}

// The single-shape truths, each checked against the operations one stage wrote. checkJob runs
// them over a whole stream for the jobs that carry one truth; a staged truth runs one per stage.
export function checkShapeTruth(jobId: string, truth: GroundTruth, ops: readonly Op[], fail: (what: string) => void): void {
  if (truth.shape === 'screen') {
    const rows = ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => op.rows);
    if (rows.length !== truth.candidates.length) fail('the ledger resolved ' + rows.length + ' rows, the truth has ' + truth.candidates.length);
    truth.candidates.forEach((candidate, index) => {
      const row = rows[index];
      if (!row) return;
      if (row.key === undefined || !keyIsSubject(row.key, candidate.subject)) fail('row ' + index + ' is ' + String(row.key) + ', the truth says ' + candidate.subject);
      if (row.disposition !== candidate.disposition) fail(row.key + ' is ' + row.disposition + ', the truth says ' + candidate.disposition);
    });
  }
  if (truth.shape === 'investigate') {
    const marked = ops.find((op) => op.op === 'divergence.marked');
    const wanted = truth.timeline.find((step) => step.eventId === truth.firstDivergence.eventId);
    if (!marked) fail('no divergence was marked; the truth marks ' + String(wanted?.sourceRecordId));
    else if (marked.eventId !== wanted?.sourceRecordId) fail('the divergence is ' + marked.eventId + ', the truth says ' + String(wanted?.sourceRecordId));
    // The cause is decided from the records (B1) and compared structurally with the planted one:
    // it must cite a record the scenario planted and name the step it left unmet.
    const ranked = ops.find((op) => op.op === 'causes.ranked');
    if (!ranked || ranked.op !== 'causes.ranked') {
      fail('no cause was decided from the records; the truth plants ' + truth.causeRecordIds.join(', '));
    } else {
      const cited = new Set(ranked.causes.flatMap((cause) => cause.receipts.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))));
      if (!truth.causeRecordIds.some((recordId) => cited.has(recordId))) fail('the cause cites none of the planted records ' + truth.causeRecordIds.join(', ') + '; it cites ' + [...cited].join(', '));
      if (!ranked.causes.some((cause) => cause.text.includes(truth.firstDivergence.step))) fail('the cause does not name the planted step ' + truth.firstDivergence.step);
    }
    // M04/M08 also screen: every ledger row must carry the disposition the scenario planted.
    // The rows of ledger regions only: a table region's rows (M11's next contact) are not ledger
    // rows, and a ledger row with no disposition is a row left undecided, which fails below.
    const ledgers = new Set(ops.flatMap((op) => (op.op === 'region.opened' && op.region.kind === 'ledger' ? [op.region.regionId] : [])));
    const rows = ops.filter((op) => op.op === 'rows.resolved' && ledgers.has(op.regionId)).flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    if (rows.length) {
      const planted = new Map<string, string>();
      if (truth.markerDisposition) planted.set(truth.subject, truth.markerDisposition);
      for (const exception of truth.exceptions) planted.set(exception.subject, exception.disposition);
      for (const row of rows) {
        const key = row.key ?? '';
        const entry = [...planted].find(([subject]) => keyIsSubject(key, subject));
        if (!entry) fail('ledger row ' + key + ' has no planted disposition');
        else if (row.disposition !== entry[1]) fail(key + ' is ' + row.disposition + ', the truth plants ' + entry[1]);
      }
    }
  }
  if (truth.shape === 'change') {
    // The gate's preview and controls are the planted truth, and its way back is the inverse
    // write set.
    const gate = ops.find((op) => op.op === 'gate.requested');
    if (!gate || gate.op !== 'gate.requested') {
      fail('no gate was requested');
      return;
    }
    if (!gate.wayBackWrites) fail('the gate carries no wayBackWrites');
    const planned = new Map(gate.preview.writes.map((write) => [placeKey(write), write]));
    if (planned.size !== truth.writes.length) fail('the preview writes ' + planned.size + ' place(s), the truth ' + truth.writes.length);
    for (const write of truth.writes) {
      const found = planned.get(placeKey(write));
      if (!found) fail('the preview does not write ' + placeWords(write));
      else {
        if (found.before !== write.before) fail(placeWords(write) + ' reads ' + JSON.stringify(found.before) + ', the truth ' + JSON.stringify(write.before));
        if (found.after !== write.after) fail(placeWords(write) + ' writes ' + JSON.stringify(found.after) + ', the truth ' + JSON.stringify(write.after));
      }
    }
    const controlled = new Set((gate.controls ?? []).map(placeKey));
    for (const control of truth.controls) {
      if (!controlled.has(placeKey(control))) fail('the gate declares no control at ' + placeWords(control));
    }
    if ((gate.controls ?? []).some((control) => planned.has(placeKey(control)))) fail('a control sits at a written place');
    // The readback reads every write's new value and every control unchanged, and `changed` is
    // exactly the write set.
    const back = ops.find((op) => op.op === 'readback.checked');
    if (!back || back.op !== 'readback.checked') {
      fail('no readback was checked');
      return;
    }
    if (!back.matches) fail('the readback did not match');
    if (back.checked !== gate.preview.writes.length) fail('the readback checked ' + back.checked + ' of ' + gate.preview.writes.length + ' writes');
    if ((back.changed ?? []).length !== gate.preview.writes.length) fail('changed lists ' + (back.changed ?? []).length + ' place(s), the write set has ' + gate.preview.writes.length);
    for (const write of gate.preview.writes) {
      const read = (back.read ?? []).find((value) => placeKey(value) === placeKey(write));
      if (!read || read.value !== write.after) fail('the readback does not read ' + placeWords(write) + ' at its new value');
    }
    for (const control of gate.controls ?? []) {
      const read = (back.read ?? []).find((value) => placeKey(value) === placeKey(control));
      if (!read || read.value !== control.value) fail('the readback does not read the control at ' + placeWords(control) + ' unchanged');
    }
  }

  // Phase 3: a measure job's figures and reconciliation, a plan job's recalculated cases and
  // gap, and a job that does both (N10), each compared with the truth the scenario planted.
  const measureTruth = truth.shape === 'measure' ? truth : truth.shape === 'measure-plan' ? truth.measure : undefined;
  const planTruth = truth.shape === 'plan' ? truth : truth.shape === 'measure-plan' ? truth.plan : undefined;
  if (measureTruth) {
    const figures = ops.filter((op): op is Extract<Op, {op: 'figure.settled'}> => op.op === 'figure.settled');
    for (const expected of measureTruth.figures) {
      const figure = figures.find((op) => op.key === expected.key);
      if (!figure) fail('no figure was settled at ' + expected.key);
      else if (!sameNumber(figure.value, expected.value)) fail('figure ' + expected.key + ' is ' + figure.value + ', the truth ' + expected.value);
    }
    const expected = measureTruth.reconciliation;
    if (expected) {
      const reconciliation = ops.find((op): op is Extract<Op, {op: 'reconciliation.settled'}> => op.op === 'reconciliation.settled');
      if (!reconciliation) fail('no reconciliation was settled');
      else {
        if (reconciliation.left.key !== expected.left || reconciliation.right.key !== expected.right) fail('the reconciliation compares ' + reconciliation.left.key + ' and ' + reconciliation.right.key + ', the truth ' + expected.left + ' and ' + expected.right);
        const byId = new Map(reconciliation.differences.map((difference) => [difference.differenceId, difference]));
        for (const wanted of expected.differences) {
          const difference = byId.get(wanted.differenceId);
          if (!difference) { fail('no difference ' + wanted.differenceId + ' was listed'); continue; }
          if (!sameNumber(difference.amount, wanted.amount)) fail('difference ' + wanted.differenceId + ' is ' + difference.amount + ', the truth ' + wanted.amount);
          if ((difference.kind ?? undefined) !== wanted.kind) fail('difference ' + wanted.differenceId + ' is ' + String(difference.kind) + ', the truth ' + String(wanted.kind));
          if (wanted.cause !== undefined && difference.cause !== wanted.cause) fail('difference ' + wanted.differenceId + ' cause is ' + String(difference.cause) + ', the truth ' + wanted.cause);
          if (wanted.openQuestion !== undefined && difference.openQuestion !== wanted.openQuestion) fail('difference ' + wanted.differenceId + ' question is ' + String(difference.openQuestion) + ', the truth ' + wanted.openQuestion);
          if (difference.owner !== wanted.owner) fail('difference ' + wanted.differenceId + ' owner is ' + difference.owner + ', the truth ' + wanted.owner);
        }
        if (reconciliation.differences.length !== expected.differences.length) fail('the reconciliation lists ' + reconciliation.differences.length + ' differences, the truth ' + expected.differences.length);
      }
    }
  }
  if (planTruth) {
    const change = ops.find((op): op is Extract<Op, {op: 'scenario.changed'}> => op.op === 'scenario.changed');
    if (!change) fail('no scenario change was made');
    else if (change.stepId !== planTruth.change.stepId) fail('the operator changed ' + change.stepId + ', the truth changes ' + planTruth.change.stepId);
    const recalculated = ops.find((op): op is Extract<Op, {op: 'scenario.recalculated'}> => op.op === 'scenario.recalculated');
    if (!recalculated) fail('no recalculation was written');
    else {
      const byId = new Map(recalculated.steps.map((step) => [step.stepId, step]));
      for (const wanted of planTruth.steps) {
        const step = byId.get(wanted.stepId);
        if (!step) { fail('the recalculation leaves out ' + wanted.stepId); continue; }
        if (!sameNumber(step.baseline, wanted.baseline)) fail(wanted.stepId + ' baseline is ' + step.baseline + ', the truth ' + wanted.baseline);
        if (!sameNumber(step.scenario, wanted.scenario)) fail(wanted.stepId + ' scenario is ' + step.scenario + ', the truth ' + wanted.scenario);
        if (!sameNumber(step.gap, wanted.gap)) fail(wanted.stepId + ' gap is ' + step.gap + ', the truth ' + wanted.gap);
      }
    }
  }
}

// The Phase 4 truths, moved here from the Phase 4 acceptance (ADR 0015, section 4): every class
// a definition gives, the class a colleague gave an unseen case, where a check fired, and the
// facts a communication may say. They run on one stage's operations, so a staged truth can hold
// a define, monitor or communicate stage to them beside the other shapes.
export function checkPhase4Truth(jobId: string, truth: GroundTruth, ops: readonly Op[], fail: (what: string) => void): void {
  const factsOf = (list: readonly Op[]): {factId: string; text: string}[] => list.flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
  if (truth.shape === 'define') {
    const cases = ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
    const byId = new Map(cases.map((entry) => [entry.caseId, entry.classId]));
    const wanted = new Map((truth.cases ?? []).map((entry) => [entry.caseId, entry.classId]));
    if (byId.size !== wanted.size) fail('the run classified ' + byId.size + ' cases, the truth ' + wanted.size);
    for (const [caseId, classId] of wanted) if (byId.get(caseId) !== classId) fail('case ' + caseId + ' is ' + String(byId.get(caseId)) + ', the truth ' + classId);
    const taught = ops.filter((op) => op.op === 'teaching.checked').flatMap((op) => (op.op === 'teaching.checked' ? op.cases : []));
    for (const {caseId, classId} of truth.teaching ?? []) {
      const entry = taught.find((candidate) => candidate.caseId === caseId);
      if (!entry) fail('no teaching check of the unseen case ' + caseId);
      else if (entry.classId !== classId) fail('the unseen case ' + caseId + ' is classified ' + entry.classId + ', the truth ' + classId);
      else if (entry.answer.classId !== classId) fail('the colleague answered ' + entry.answer.classId + ' for ' + caseId + ', and the definition gives ' + classId);
    }
  }
  if (truth.shape === 'monitor') {
    const replays = ops.filter((op) => op.op === 'check.replayed');
    const last = replays.at(-1);
    if (!last || last.op !== 'check.replayed') fail('no check was replayed');
    else if (JSON.stringify(last.observations.map((observation) => observation.fired)) !== JSON.stringify(truth.firings)) fail('the firings are not the hand-written truth');
  }
  if ((truth.shape === 'define' || truth.shape === 'monitor' || truth.shape === 'communicate') && truth.factIds) {
    const ids = factsOf(ops).map((fact) => fact.factId).sort();
    const wanted = [...truth.factIds].sort();
    if (JSON.stringify(ids) !== JSON.stringify(wanted)) fail('the facts are ' + ids.join(', ') + ', the truth ' + wanted.join(', '));
  }
  // R-F1 / R-F4 (review F1, F4): a define stage's table region holds exactly the rows the
  // scenario placed, each row's cells and receipts equal the truth's, and the hand-off that names
  // the region carries it.
  // Review F6: every value the stage establishes from the records equals the hand-written truth.
  if ((truth.shape === 'define' || truth.shape === 'monitor' || truth.shape === 'communicate') && truth.fields) {
    const recorded = ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    for (const {field, value} of truth.fields) {
      const found = recorded.filter((entry) => entry.field === field).map((entry) => entry.value);
      if (!found.length) fail('nothing recorded ' + field);
      else if (!found.includes(value)) fail(field + ' is ' + JSON.stringify(found) + ', the truth ' + JSON.stringify(value));
    }
  }
  for (const problem of checkTruthRows(truth as {rows?: {regionId: string; key: string; cells: string[]; receipts: {sourceId: string; recordId: string; field?: string}[]}[]}, ops)) fail(problem);
}

// --------------------------------------------------------------------------- negative cases

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function rulesOf(ops: readonly Op[], ctx: HarnessContext): string[] {
  return [...new Set(checkStream(ops, {library: ctx.library, stageConfigs: ctx.stageConfigs}).map((violation) => violation.rule))].sort();
}

export function checkNegative(attested: RunResult, keyed: RunResult, ctx: HarnessContext, failures: Failure[]): void {
  // An attestation with no request.
  const noRequest = clone(attested.ops).filter((op) => !(op.op === 'input.requested' && op.kind === 'attest'));
  const attestRules = rulesOf(noRequest, ctx);
  if (attestRules.join(',') !== 'done-without-criteria,unknown-reference') failures.push({job: 'negative', what: 'an attestation with no request gave ' + attestRules.join(',')});

  // A fields answer written by code. The request asked of the person stays unanswered.
  const codeFields = clone(attested.ops).map((op) => (op.op === 'fields.recorded' && op.by.kind === 'operator' ? {...op, by: {kind: 'code' as const}} : op));
  const fieldsRules = rulesOf(codeFields, ctx);
  if (fieldsRules.join(',') !== 'contradicted-by-stream,done-without-criteria,wrong-producer') failures.push({job: 'negative', what: 'a fields answer by code gave ' + fieldsRules.join(',')});

  // A hand-off naming a row the region never resolved.
  const badKey = clone(keyed.ops).map((op) => (op.op === 'handoff.prepared' && op.keys ? {...op, keys: [...op.keys, 'a row that was never resolved']} : op));
  const handoffRules = rulesOf(badKey, ctx);
  if (handoffRules.join(',') !== 'contradicted-by-stream,unknown-reference') failures.push({job: 'negative', what: 'a hand-off naming an unresolved row gave ' + handoffRules.join(',')});

  // The review's mutation: hand over one of twenty rows. The selection is the rows with the
  // declared outcomes, so leaving nineteen out must fail (review H3).
  const oneRow = clone(keyed.ops).map((op) => (op.op === 'handoff.prepared' && op.keys && op.keys.length > 1 ? {...op, keys: op.keys.slice(0, 1)} : op));
  const oneRowRules = rulesOf(oneRow, ctx);
  if (!oneRowRules.includes('contradicted-by-stream')) failures.push({job: 'negative', what: 'a hand-off of one of twenty rows gave ' + (oneRowRules.join(',') || '(nothing)')});
}

// A staged truth whose stages include a define, monitor or communicate stage (ADR 0015, section 4):
// `checkStaged` runs the single-shape checks it already has, and this runs the Phase 4 checks on
// each Phase 4 stage's own operations. A new block, so `checkStaged` itself is unchanged.
export function checkStagedPhase4(ctx: HarnessContext, jobId: string, result: RunResult, failures: Failure[], options: {requireDecisionMatch?: boolean} = {}): void {
  checkStaged(ctx, jobId, result, failures, options);
  const ended = result.ops.at(-1);
  if (!ended || ended.op !== 'job.ended' || ended.outcome !== 'done') return;
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId);
  if (!scenario || scenario.groundTruth.shape !== 'staged') return;
  for (const stage of scenario.groundTruth.stages) {
    if (!stage.truth) continue;
    const shape = stage.truth.shape;
    if (shape !== 'define' && shape !== 'monitor' && shape !== 'communicate') continue;
    checkPhase4Truth(jobId, stage.truth, stageOps(result.ops, jobId + '.' + stage.stageId), (what) => failures.push({job: jobId, what}));
  }
}
