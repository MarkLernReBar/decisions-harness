// P4 wave 2, batch W4: the four jobs whose stages end in a monitor or a communicate, end to end
// on the tenant.
//
// Each job runs through runJob with the operator playing only what the job's own words authorize:
// N07 and A07 ask for nothing, E05 attests and classifies, M06 classifies. Every run must end done
// with every criterion met, checkStream must be clean (carry-matches-source included), the run must
// be decision-led, every stage must equal its hand-written truth and every carry's items must equal
// their itemIds. The four receiving kinds — a carried population of rows, a carried parameter of one
// feed, a carried population of source records and a carried population of cases — each get a
// negative that stops the stage for the right reason.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob, type RuntimeDeps} from '../server/runtime.ts';
import {RERANKER_MODEL, type DecisionModel} from '../server/decisions.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {A07_EVIDENCE, A07_FIRED, A07_BRANCH} from '../server/tenant/scenarios/A07.ts';
import {checkPhase4Truth, checkStaged, stageOps, type Failure, type HarnessContext} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
type StageConfigsType = typeof stageConfigs;

const JOBS = ['N07', 'A07', 'E05', 'M06'] as const;

// The decision model: the monitor and define engines never ask it, and the communicate engine only
// asks it to check a draft's claims, which this stub supports.
const model: DecisionModel = {
  async probability() { return {probability: 0.99, model: RERANKER_MODEL}; },
  async rank(_query, candidates) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); },
};

// A generative model that writes one sentence per fact, copying the fact's own words, so a draft
// states only numbers its cited facts state.
const generate: RuntimeDeps['generate'] = async (input) => {
  const user = input.messages[input.messages.length - 1]?.content ?? '';
  const block = user.split('Facts:\n')[1] ?? '';
  const lines = block.split('\n').filter(Boolean);
  return {value: {sentences: lines.map((line) => ({text: line.slice(line.indexOf(': ') + 2)}))}, tokens: 0};
};

interface Answers {
  attest?: string[];
  classify?: Record<string, string>;
  configs?: StageConfigsType;
}

interface W4Result {
  ops: Op[];
  asked: string[];
  errors: unknown[];
}

// Run one job in process, answering only what the operator's own words authorize.
async function runW4(jobId: string, answers: Answers = {}): Promise<W4Result> {
  const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const job = library.find((entry) => entry.jobId === jobId)!;
  const session = new JobSession('job-' + jobId.toLowerCase() + '-w4', 'cap-w4', {
    tenant: source, tenantId: tenant.tenantId, library, configs: answers.configs ?? stageConfigs,
    model, stream: async function* () {}, generate, now: () => 0,
  });
  const asked: string[] = [];
  const errors: unknown[] = [];
  session.onOp((op) => {
    if (op.op !== 'input.requested') return;
    asked.push(op.kind + ':' + op.criterionId);
    queueMicrotask(() => {
      try {
        if (op.kind === 'attest' && (answers.attest ?? []).includes(op.criterionId)) {
          session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Confirmed in the thread.'});
        } else if (op.kind === 'classify' && answers.classify?.[op.criterionId]) {
          session.answer({kind: 'classify', requestId: op.requestId, classId: answers.classify[op.criterionId]!});
        } else {
          throw new Error(jobId + ' asked for a ' + op.kind + ' request on ' + op.criterionId + ', which the operator does not answer.');
        }
      } catch (error) { errors.push(error); }
    });
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: jobId,
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked, errors};
}

const rulesOf = (ops: readonly Op[]): string[] =>
  [...new Set(checkStream(ops, {library, stageConfigs}).map((violation) => violation.rule))].sort();

// The job's own assertions: done with every criterion met, the stream clean and decision-led, every
// stage equal to its hand-written truth and every carry's items equal to their itemIds.
function checkW4(jobId: string, result: W4Result): void {
  const failures: Failure[] = [];
  checkStaged(ctx, jobId, {ops: result.ops, asked: []}, failures, {requireDecisionMatch: false});
  // The Phase 4 truths run on each stage's own operations, beside the other shapes.
  const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const truth = scenario.groundTruth;
  if (truth.shape === 'staged') {
    for (const stage of truth.stages) {
      if (stage.truth) checkPhase4Truth(jobId, stage.truth, stageOps(result.ops, jobId + '.' + stage.stageId), (what) => failures.push({job: jobId, what: 'stage ' + stage.stageId + ': ' + what}));
    }
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(result.errors, []);
  const ended = result.ops.at(-1);
  assert.ok(ended && ended.op === 'job.ended', jobId + ' ends with job.ended');
  if (ended?.op !== 'job.ended') return;
  assert.equal(ended.outcome, 'done', jobId + ' ends done: ' + String(ended.reason ?? ''));
  assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
  assert.deepEqual(rulesOf(result.ops), [], 'checkStream is clean, carry-matches-source included');
  assert.ok(!result.ops.some((op) => op.op === 'gate.requested'), jobId + ' asks for no gate');
}

describe('the W4 jobs end to end', () => {
  test('N07 finds the structural errors, raises correction requests at record level, and watches the next period', async () => {
    const result = await runW4('N07');
    assert.deepEqual(result.asked, [], 'N07 asks the operator for nothing');
    checkW4('N07', result);
    // Each row is a record-level correction request, not an error, or can't check — worked by hand.
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    assert.deepEqual(rows.map((row) => row.disposition), ['escalate', 'escalate', 'escalate', 'escalate', 'escalate', 'send', "can't check"]);
    // The check fires on the recurrence and stays quiet where a record shows the fix is approved
    // and where the exception is gone.
    const replay = result.ops.filter((op) => op.op === 'check.replayed').at(-1);
    assert.ok(replay && replay.op === 'check.replayed');
    assert.deepEqual(replay.observations.map((observation) => observation.fired), [true, true, false, true, false], 'the firings are the hand-written truth');
    assert.deepEqual(replay.observations.map((observation) => observation.truth), ['failure', 'failure', 'normal', 'failure', 'variation'], 'each observation carries the truth its run records');
    assert.deepEqual(replay.observations.map((observation) => observation.key), ['the plant without a parent', 'the unmapped rep', 'the duplicated expansion', 'the ownerless territory', 'the vacant seat carrying quota']);
  });
  test('A07 tells a delivery fault from an irrelevant signal and records the branch with its evidence', async () => {
    const result = await runW4('A07');
    assert.deepEqual(result.asked, [], 'A07 asks the operator for nothing');
    checkW4('A07', result);
    // The branch follows from what the investigation found and from the replay, never from a
    // placed decision.
    const values = result.ops.filter((op) => op.op === 'fields.recorded').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const branch = values.find((value) => value.field === 'a feed improvement or retirement');
    assert.equal(branch?.value, A07_BRANCH, 'the branch is the hand-written truth');
    const evidence = values.find((value) => value.field === 'the worked, ignored and retyped records or the retirement decision');
    assert.equal(evidence?.value, A07_EVIDENCE, 'the evidence is the hand-written truth');
    assert.ok(values.every((value) => value.receipts.length > 0), 'every field value cites the records it read');
    const replay = result.ops.filter((op) => op.op === 'check.replayed').at(-1);
    assert.ok(replay && replay.op === 'check.replayed');
    assert.deepEqual(replay.observations.map((observation) => observation.fired), [...A07_FIRED], 'the firings are the hand-written truth');
  });
  test('E05 puts the source records in front of a rep and checks one on an unseen case they pass over', async () => {
    const result = await runW4('E05', {attest: ['E05.c1'], classify: {'E05.c2': 'pass-over'}});
    assert.deepEqual(result.asked.sort(), ['attest:E05.c1', 'classify:E05.c2'], 'E05 asks for the attestation its words name and one classify');
    checkW4('E05', result);
    // The examples classify as the signed rule gives them, and the case a rep handles is unseen.
    const classified = result.ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
    const byId = new Map(classified.map((entry) => [entry.caseId, entry.classId]));
    const stageTruth = (tenant.scenarios.find((entry) => entry.jobId === 'E05')!.groundTruth as {stages: {truth?: {shape: string; cases?: {caseId: string; classId: string}[]}}[]}).stages[1]!.truth!;
    for (const entry of stageTruth.cases ?? []) {
      assert.equal(byId.get(entry.caseId), entry.classId, 'case ' + entry.caseId + ' is classified as worked by hand');
    }
    const taught = result.ops.filter((op) => op.op === 'teaching.checked').flatMap((op) => (op.op === 'teaching.checked' ? op.cases : []));
    assert.equal(taught.length, 1, 'one unseen case is taught');
    assert.equal(taught[0]!.classId, 'pass-over', 'the rule makes the unseen case one to pass over');
    assert.equal(taught[0]!.answer.classId, 'pass-over', 'the rep answered as the definition gives it');
    // The evidence is prepared for the SDR, and the examples for a rep.
    const handoffs = result.ops.filter((op) => op.op === 'handoff.prepared');
    assert.deepEqual(handoffs.map((op) => (op.op === 'handoff.prepared' ? op.recipients.join(' & ') + ' <- ' + op.regionId : '')).sort(), [
      'a rep <- E05.s2-draft',
      'the SDR <- E05.s2-brief',
    ]);
  });
  test('M06 defines the rule with two worked examples and checks a rep on a fresh case', async () => {
    const result = await runW4('M06', {classify: {'M06.c1': 'exception'}});
    assert.deepEqual(result.asked, ['classify:M06.c1'], 'M06 asks only for the classify its words name');
    checkW4('M06', result);
    const classified = result.ops.filter((op) => op.op === 'cases.classified').flatMap((op) => (op.op === 'cases.classified' ? op.cases : []));
    assert.deepEqual(classified.map((entry) => entry.classId).sort(), ['exception', 'handoff'], 'one worked example per class');
    const taught = result.ops.filter((op) => op.op === 'teaching.checked').flatMap((op) => (op.op === 'teaching.checked' ? op.cases : []));
    assert.equal(taught.length, 1, 'one fresh case is taught');
    assert.equal(taught[0]!.classId, 'exception', 'the rule sends the unclear case to the exception owner');
    assert.equal(taught[0]!.answer.classId, 'exception', 'the rep handled it as the rule says');
    // The post carries the rule and both worked examples.
    const facts = result.ops.filter((op) => op.op === 'facts.settled').flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
    assert.deepEqual(facts.map((fact) => fact.factId).sort(), [...['rule', ...classified.map((entry) => entry.caseId)]].sort(), 'the facts are the rule and one per worked example');
  });
});

// The four receiving kinds each stop the stage for the right reason: a population item that cites
// no record of the object the policy names, a parameter part that holds more items than the rule
// names, and the same for the two communicate populations.
describe('a carried population is held to its object', () => {
  const withConfigs = (mutate: (configs: Record<string, Record<string, {monitor?: {population?: unknown; parameter?: unknown}; communicate?: {examples?: unknown}}>>) => void): StageConfigsType => {
    const copy = JSON.parse(JSON.stringify(stageConfigs)) as Record<string, Record<string, {monitor?: {population?: unknown; parameter?: unknown}; communicate?: {examples?: unknown}}>>;
    mutate(copy);
    return copy as StageConfigsType;
  };

  const stopReason = async (jobId: string, configs: StageConfigsType): Promise<string> => {
    const result = await runW4(jobId, {attest: ['E05.c1'], classify: {'E05.c2': 'pass-over', 'M06.c1': 'exception'}, configs});
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended', jobId + ' ends with job.ended');
    if (ended?.op !== 'job.ended') return '';
    assert.equal(ended.outcome, 'stopped', jobId + ' stops rather than work on a population it was not given');
    return String(ended.reason ?? '');
  };

  test('a recurrence check whose carried rows cite no record of its object stops', async () => {
    const configs = withConfigs((copy) => {
      copy.N07!.s2!.monitor!.population = {kind: 'carried', part: 'error-rows', object: 'contact'};
    });
    const reason = await stopReason('N07', configs);
    assert.match(reason, /cites 0 contact record\(s\) among its receipts; the stage works on exactly one/);
  });
  test('a feed replay whose parameter part holds more than its rule names stops', async () => {
    const configs = withConfigs((copy) => {
      copy.A07!.s2!.monitor!.parameter = {kind: 'carried', part: 'feed', object: 'alert-config', count: 2};
    });
    const reason = await stopReason('A07', configs);
    assert.match(reason, /The feed is carried as 1 item\(s\); the check replays the history of exactly 2/);
  });
  test('an example post whose carried source records cite no record of its object stops', async () => {
    const configs = withConfigs((copy) => {
      copy.E05!.s2!.communicate!.examples = {kind: 'carried', part: 'sources', object: 'account', wordsField: 'detail'};
    });
    const reason = await stopReason('E05', configs);
    assert.match(reason, /cites 0 account record\(s\) among its receipts; the stage works on exactly one/);
  });
  test('a post whose carried worked examples cite no record of its object stops', async () => {
    const configs = withConfigs((copy) => {
      copy.M06!.s2!.communicate!.examples = {kind: 'carried', part: 'examples', object: 'opportunity'};
    });
    const reason = await stopReason('M06', configs);
    assert.match(reason, /cites 0 opportunity record\(s\) among its receipts; the stage works on exactly one/);
  });
});