// P4-D batch D4: the seven define, monitor and communicate library jobs, end to end on the
// tenant.
//
// Each engine is checked against the scenario's hand-written truth (the classes, the firings and
// the facts), then the whole job runs through runJob with the operator playing only the requests
// the job's own words authorize. A job must end done with every criterion met, checkStream must be
// clean and classifyRun decision-led, no gate may be answered, and the fields code established
// must carry the facts the truth names.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob, type Intake, type RuntimeDeps} from '../server/runtime.ts';
import {RERANKER_MODEL, type DecisionModel} from '../server/decisions.ts';
import {A13_FIRED} from '../server/tenant/scenarios/A13.ts';
import {A06_FIRED} from '../server/tenant/scenarios/A06.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);

const JOBS = ['M13', 'A13'] as const;

const scenarioOf = (jobId: string) => tenant.scenarios.find((scenario) => scenario.jobId === jobId)!;
const materialOf = (jobId: string) => scenarioOf(jobId).material.map((item) => ({id: item.id, title: item.title, text: item.text}));

// The decision model: the define and monitor engines never ask it, and the communicate engine
// only asks it to check a draft's claims, which the stub supports.
const model: DecisionModel = {
  async probability() { return {probability: 0.99, model: RERANKER_MODEL}; },
  async rank(_query, candidates) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); },
};

// A generative model that writes one sentence per fact, copying the fact's words, so a draft
// states only numbers its cited facts state.
const generate: RuntimeDeps['generate'] = async (input) => {
  const user = input.messages[input.messages.length - 1]?.content ?? '';
  const block = user.split('Facts:\n')[1] ?? '';
  const lines = block.split('\n').filter(Boolean);
  return {value: {sentences: lines.map((line) => ({text: line.slice(line.indexOf(': ') + 2)}))}, tokens: 0};
};

const deps = (): RuntimeDeps => ({tenant: source, tenantId: PHASE1_TENANT, library, configs, model, stream: async function* () {}, generate, now: () => 0});

const clean = (session: JobSession): void => {
  const violations = checkStream(session.ops, {library, stageConfigs: configs});
  assert.deepEqual(violations.map((violation) => violation.rule + ': ' + violation.message), []);
  assert.equal(classifyRun(session.ops, {library, stageConfigs: configs}).run, 'decision-led');
};

const classifiedCases = (session: JobSession): Map<string, string> => {
  const classified = session.ops.find((op) => op.op === 'cases.classified');
  assert.ok(classified && classified.op === 'cases.classified');
  return new Map(classified.cases.map((entry) => [entry.caseId, entry.classId]));
};

const recordedFields = (session: JobSession, subject: string): Map<string, string> => {
  const values = new Map<string, string>();
  for (const op of session.ops) if (op.op === 'fields.recorded' && op.subject === subject) for (const value of op.values) values.set(value.field, value.value);
  return values;
};

describe('the D4 jobs end to end', () => {
  test('M13 prunes the playbook: the two bypassed stale rules are removed and the three that stay are kept', async () => {
    const job = library.find((entry) => entry.jobId === 'M13')!;
    const scenario = scenarioOf('M13');
    const session = new JobSession('job-m13-d4-test', 'cap-d4', deps());
    const errors: unknown[] = [];
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      queueMicrotask(() => { try { throw new Error('M13 asked for a ' + op.kind + ' request, which its records settle.'); } catch (error) { errors.push(error); } });
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: materialOf('M13'), libraryJob: 'M13'}, intake);
    assert.deepEqual(errors, [], 'M13 asks the operator for nothing');
    assert.equal(result.outcome, 'done', 'M13 ends done: ' + String(result.reason));
    const ended = session.ops.at(-1)!;
    assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    clean(session);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'M13 asks for no gate');
    // Every case's class equals the truth worked by hand.
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'define');
    const expected = new Map((truth.shape === 'define' ? truth.cases ?? [] : []).map((entry) => [entry.caseId, entry.classId]));
    const classified = classifiedCases(session);
    assert.equal(classified.size, expected.size, 'every case is classified');
    for (const [caseId, classId] of expected) assert.equal(classified.get(caseId), classId, 'case ' + caseId + ' is classified as worked by hand');
    // c1's branch and evidence equal the hand-written truth, each citing the records it read.
    const fields = recordedFields(session, 'the operating playbook');
    const wanted = new Map((truth.shape === 'define' ? truth.fields ?? [] : []).map((entry) => [entry.field, entry.value]));
    for (const [field, value] of wanted) assert.equal(fields.get(field), value, 'the value recorded for ' + field + ' is the hand-written truth');
    const removals = session.ops.filter((op) => op.op === 'fields.recorded' && op.subject === 'the operating playbook').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    assert.ok(removals.every((value) => value.receipts.length > 0), 'every field value cites the records it read');
  });

  test('A13 rehearses the prior volume: the boundary fires on the hour it could not hold and stays quiet everywhere else', async () => {
    const job = library.find((entry) => entry.jobId === 'A13')!;
    const scenario = scenarioOf('A13');
    const session = new JobSession('job-a13-d4-test', 'cap-d4', deps());
    const errors: unknown[] = [];
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      queueMicrotask(() => { try { throw new Error('A13 asked for a ' + op.kind + ' request, which its records settle.'); } catch (error) { errors.push(error); } });
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: materialOf('A13'), libraryJob: 'A13'}, intake);
    assert.deepEqual(errors, [], 'A13 asks the operator for nothing');
    assert.equal(result.outcome, 'done', 'A13 ends done: ' + String(result.reason));
    const ended = session.ops.at(-1)!;
    assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    clean(session);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'A13 asks for no gate');
    // The check fires exactly where the hand-written truth says.
    const replays = session.ops.filter((op) => op.op === 'check.replayed');
    const last = replays.at(-1)!;
    assert.ok(last.op === 'check.replayed');
    assert.deepEqual(last.observations.map((observation) => observation.fired), [...A13_FIRED], 'the firings are the hand-written truth');
    // c1's branch and evidence equal the hand-written truth, derived from the check and the runs.
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'monitor');
    const fields = recordedFields(session, 'the rehearsal run');
    const wanted = new Map((truth.shape === 'monitor' ? truth.fields ?? [] : []).map((entry) => [entry.field, entry.value]));
    for (const [field, value] of wanted) assert.equal(fields.get(field), value, 'the value recorded for ' + field + ' is the hand-written truth');
  });

  test('A06 replays its cases: the check fires on the original failure, stays quiet on the corrected outcome, and hands the replay set to the next engineer', async () => {
    const job = library.find((entry) => entry.jobId === 'A06')!;
    const scenario = scenarioOf('A06');
    const session = new JobSession('job-a06-d4-test', 'cap-d4', deps());
    const asked: string[] = [];
    const errors: unknown[] = [];
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      asked.push(op.kind + ':' + op.criterionId);
      queueMicrotask(() => {
        try {
          if (op.kind === 'attest') session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Confirmed by the operator.'});
          else throw new Error('A06 asked for a ' + op.kind + ' request, which its records settle.');
        } catch (error) { errors.push(error); }
      });
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: materialOf('A06'), libraryJob: 'A06'}, intake);
    assert.deepEqual(errors, [], 'A06 answers every request');
    assert.deepEqual(asked, ['attest:A06.c1'], 'A06 asks only for the attestation its own words name');
    assert.equal(result.outcome, 'done', 'A06 ends done: ' + String(result.reason));
    const ended = session.ops.at(-1)!;
    assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    clean(session);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'A06 asks for no gate');
    const replays = session.ops.filter((op) => op.op === 'check.replayed');
    const last = replays.at(-1)!;
    assert.ok(last.op === 'check.replayed');
    assert.deepEqual(last.observations.map((observation) => observation.fired), [...A06_FIRED], 'the firings are the hand-written truth');
    assert.deepEqual(last.observations.map((observation) => observation.truth), ['failure', 'variation', 'failure', 'failure', 'normal'], 'the corrected outcome is the expected variation and the two awkward cases are failures');
    // c4 hands the check and the replay set over to the next engineer, each as its own region.
    const handoffs = session.ops.filter((op) => op.op === 'handoff.prepared') as unknown as {recipients: string[]; regionId: string}[];
    assert.equal(handoffs.length, 2, 'the check and the replay set are handed over');
    assert.ok(handoffs.every((handoff) => handoff.recipients.includes('the next engineer')));
    assert.deepEqual(handoffs.map((handoff) => handoff.regionId).sort(), ['A06.s1-alert-history', 'A06.s1-check']);
  });

  test('M07 works each question to an answer or an owner, records the next action, and prepares the session note', async () => {
    const job = library.find((entry) => entry.jobId === 'M07')!;
    const scenario = scenarioOf('M07');
    const session = new JobSession('job-m07-d4-test', 'cap-d4', deps());
    const asked: string[] = [];
    const errors: unknown[] = [];
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      asked.push(op.kind + ':' + op.criterionId);
      queueMicrotask(() => {
        try {
          if (op.kind === 'fields') session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'Q1: re-issue the credit; Q2: Amara confirms the paid-after-change case by Friday; Q3: no action.'}))});
          else throw new Error('M07 asked for a ' + op.kind + ' request, which its records settle.');
        } catch (error) { errors.push(error); }
      });
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: materialOf('M07'), libraryJob: 'M07'}, intake);
    assert.deepEqual(errors, [], 'M07 answers every request');
    assert.deepEqual(asked, ['fields:M07.c1'], 'M07 asks the operator only for the next action');
    assert.equal(result.outcome, 'done', 'M07 ends done: ' + String(result.reason));
    const ended = session.ops.at(-1)!;
    assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    clean(session);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'M07 asks for no gate');
    // The facts are the rule and one fact per question, each citing the question's record.
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'communicate');
    const facts = session.ops.filter((op) => op.op === 'facts.settled').flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
    assert.deepEqual(facts.map((fact) => fact.factId).sort(), [...(truth.shape === 'communicate' ? truth.factIds ?? [] : [])].sort(), 'the facts equal the hand-written truth');
    assert.ok(facts.every((fact) => fact.receipts.length > 0), 'every fact cites its record');
    // c1 records the answer or owner for each question (the hand-written truth) and the operator's
    // next action.
    const fields = recordedFields(session, 'each question raised in the session');
    const wanted = new Map((truth.shape === 'communicate' ? truth.fields ?? [] : []).map((entry) => [entry.field, entry.value]));
    for (const [field, value] of wanted) assert.equal(fields.get(field), value, 'the value recorded for ' + field + ' is the hand-written truth');
    assert.match(fields.get('the next action') ?? '', /Amara confirms the paid-after-change case by Friday/, 'the next action is the operator\'s answer');
    // The note cites the rule and every question.
    const draft = session.ops.filter((op) => op.op === 'draft.written').at(-1)!;
    assert.ok(draft.op === 'draft.written');
    const cited = new Set(draft.sentences.flatMap((sentence) => sentence.cites));
    for (const factId of truth.shape === 'communicate' ? truth.factIds ?? [] : []) assert.ok(cited.has(factId), 'the note cites fact ' + factId);
  });

  test('N08 onboards the rep: the worked deals classify as Finance rules, and the rep classifies their own next deal at the check', async () => {
    const job = library.find((entry) => entry.jobId === 'N08')!;
    const scenario = scenarioOf('N08');
    const session = new JobSession('job-n08-d4-test', 'cap-d4', deps());
    const asked: string[] = [];
    const errors: unknown[] = [];
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      asked.push(op.kind + ':' + op.criterionId);
      queueMicrotask(() => {
        try {
          if (op.kind === 'classify') session.answer({kind: 'classify', requestId: op.requestId, classId: 'full-credit'});
          else throw new Error('N08 asked for a ' + op.kind + ' request, which its records settle.');
        } catch (error) { errors.push(error); }
      });
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: materialOf('N08'), libraryJob: 'N08'}, intake);
    assert.deepEqual(errors, [], 'N08 answers every request');
    assert.deepEqual(asked, ['classify:N08.c1'], 'N08 asks only for the classify its own words name');
    assert.equal(result.outcome, 'done', 'N08 ends done: ' + String(result.reason));
    const ended = session.ops.at(-1)!;
    assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    clean(session);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'N08 asks for no gate');
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'communicate');
    // The worked deals classify as Finance's rules give them.
    const classified = classifiedCases(session);
    assert.deepEqual([...classified.values()].sort(), ['full-credit', 'previous-rep-credit', 'shared-credit'], 'one case per class');
    // The teaching check reads the rep's own next deal, unseen among the examples, answered as
    // the definition gives it.
    const taught = session.ops.filter((op) => op.op === 'teaching.checked').flatMap((op) => (op.op === 'teaching.checked' ? op.cases : []));
    const wanted = truth.shape === 'communicate' ? (truth.teaching ?? [])[0]! : {caseId: '', classId: ''};
    const entry = taught.find((candidate) => candidate.caseId === wanted.caseId);
    assert.ok(entry, 'the check reads the case the truth names');
    assert.equal(entry!.classId, wanted.classId, 'the definition gives the unseen case its truth class');
    assert.equal(entry!.answer.classId, wanted.classId, 'the rep answered as the definition gives it');
    // The facts are the rule and one fact per worked example.
    const facts = session.ops.filter((op) => op.op === 'facts.settled').flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
    assert.deepEqual(facts.map((fact) => fact.factId).sort(), [...(truth.shape === 'communicate' ? truth.factIds ?? [] : [])].sort(), 'the facts equal the hand-written truth');
  });

  test('T11 teaches the glossary lookup: the demonstrated records classify, and the colleague interprets a different record', async () => {
    const job = library.find((entry) => entry.jobId === 'T11')!;
    const scenario = scenarioOf('T11');
    const session = new JobSession('job-t11-d4-test', 'cap-d4', deps());
    const asked: string[] = [];
    const errors: unknown[] = [];
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      asked.push(op.kind + ':' + op.criterionId);
      queueMicrotask(() => {
        try {
          if (op.kind === 'classify') session.answer({kind: 'classify', requestId: op.requestId, classId: 'covered'});
          else throw new Error('T11 asked for a ' + op.kind + ' request, which its records settle.');
        } catch (error) { errors.push(error); }
      });
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: materialOf('T11'), libraryJob: 'T11'}, intake);
    assert.deepEqual(errors, [], 'T11 answers every request');
    assert.deepEqual(asked, ['classify:T11.c1'], 'T11 asks only for the classify its own words name');
    assert.equal(result.outcome, 'done', 'T11 ends done: ' + String(result.reason));
    const ended = session.ops.at(-1)!;
    assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    clean(session);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'T11 asks for no gate');
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'communicate');
    const classified = classifiedCases(session);
    assert.deepEqual([...classified.values()].sort(), ['covered', 'not-covered', 'not-covered'], 'one covered example and two that are not');
    const taught = session.ops.filter((op) => op.op === 'teaching.checked').flatMap((op) => (op.op === 'teaching.checked' ? op.cases : []));
    const wanted = truth.shape === 'communicate' ? (truth.teaching ?? [])[0]! : {caseId: '', classId: ''};
    const entry = taught.find((candidate) => candidate.caseId === wanted.caseId);
    assert.ok(entry, 'the check reads the colleague\'s own record');
    assert.equal(entry!.classId, wanted.classId, 'the glossary gives the unseen record its truth class');
    assert.equal(entry!.answer.classId, wanted.classId, 'the colleague answered as the glossary gives it');
    const facts = session.ops.filter((op) => op.op === 'facts.settled').flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
    assert.deepEqual(facts.map((fact) => fact.factId).sort(), [...(truth.shape === 'communicate' ? truth.factIds ?? [] : [])].sort(), 'the facts equal the hand-written truth');
  });

  test('N15 hands the consequential issue back to Jules and the VP or CRO', async () => {
    const job = library.find((entry) => entry.jobId === 'N15')!;
    const scenario = scenarioOf('N15');
    const session = new JobSession('job-n15-d4-test', 'cap-d4', deps());
    const asked: string[] = [];
    const errors: unknown[] = [];
    session.onOp((op) => {
      if (op.op !== 'input.requested') return;
      asked.push(op.kind + ':' + op.criterionId);
      queueMicrotask(() => {
        try {
          if (op.kind === 'attest') session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Confirmed by the operator.'});
          else throw new Error('N15 asked for a ' + op.kind + ' request, which its records settle.');
        } catch (error) { errors.push(error); }
      });
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: materialOf('N15'), libraryJob: 'N15'}, intake);
    assert.deepEqual(errors, [], 'N15 answers every request');
    assert.deepEqual(asked, ['attest:N15.c2'], 'N15 asks only for the attestation its own words name');
    assert.equal(result.outcome, 'done', 'N15 ends done: ' + String(result.reason));
    const ended = session.ops.at(-1)!;
    assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    clean(session);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'N15 asks for no gate');
    const truth = scenario.groundTruth;
    assert.equal(truth.shape, 'communicate');
    const facts = session.ops.filter((op) => op.op === 'facts.settled').flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
    assert.deepEqual(facts.map((fact) => fact.factId).sort(), [...(truth.shape === 'communicate' ? truth.factIds ?? [] : [])].sort(), 'the facts equal the hand-written truth');
    // c1 hands the brief and the draft to Jules and the VP or CRO, each as its own region.
    const handoffs = session.ops.filter((op) => op.op === 'handoff.prepared') as unknown as {recipients: string[]; regionId: string}[];
    const n15 = handoffs.filter((handoff) => handoff.regionId.startsWith('N15.') || handoff.regionId.includes('coaching'));
    assert.ok(n15.length >= 2, 'the brief and the draft are handed over');
    for (const handoff of n15) assert.ok(handoff.recipients.includes('Jules') && handoff.recipients.includes('the VP or CRO'), 'each part reaches Jules and the VP or CRO');
    assert.ok(session.ops.some((op) => op.op === 'draft.written' && op.draftId === 'coaching-brief'), 'the coaching brief is written');
  });
});
