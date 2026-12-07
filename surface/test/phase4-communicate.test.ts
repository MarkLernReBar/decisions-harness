// The three communicate jobs end to end (ADR 0013): E06 drafts a message and its single-difference
// variant, T17 packages an investigation for Maya and Tess, and N09 holds a ruling and reads the
// answers later cases received. Each runs through runJob on the tenant's own records with a
// scripted generative model, and every fact, draft number and criterion is compared with the
// scenario's hand-written truth.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream, classifyRun, numberTokens} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob, type Intake, type RuntimeDeps} from '../server/runtime.ts';
import type {DecisionModel} from '../server/decisions.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = createTenantSource(buildTenant('phase-1', 'tenant-a'));

// The recorded measurement of the real reranker on N09's replies (R-F11). The stub stands in for
// the local model with the scores the model actually gave, so the class the answer reads is the
// class the measurement describes.
const measured = JSON.parse(readFileSync(new URL('./fixtures/measurements/answers.json', import.meta.url), 'utf8')) as {rows: {text: string; ranking: {id: string; score: number}[]}[]};
const measuredRanking = (reply: string): Map<string, number> | null => {
  const row = measured.rows.find((entry) => entry.text === reply);
  return row ? new Map(row.ranking.map((entry) => [entry.id, entry.score])) : null;
};

// The model reads support: every sentence is supported unless it claims a commitment the prior
// reply does not make (E06's awkward record); the class a reply names is read with the measured
// ranking when the reply is one the reranker was measured on.
const model: DecisionModel = {
  async probability(_proposition, _evidence) { return {probability: /commit|promised/i.test(_proposition) ? 0.05 : 0.99, model: 'stub'}; },
  async rank(query, candidates) {
    const measuredScores = measuredRanking(query);
    // The reranker returns its candidates in ranked order; the stub reproduces that, best first.
    if (measuredScores) return candidates.map((candidate) => ({id: candidate.id, score: measuredScores.get(candidate.id) ?? 0.0001})).sort((a, b) => b.score - a.score);
    // A reply the reranker was not measured on still names its branch by its words: the stub reads
    // the same way for N09's watch, which reads the wrong answers the reps were given.
    const words = query.toLowerCase();
    const named = /old split|keep/.test(words) ? 'kept' : /new split/.test(words) ? 'new-split' : /recalculat/.test(words) ? 'recalculated' : null;
    if (named) return candidates.map((candidate) => ({id: candidate.id, score: candidate.id === named ? 0.99 : 0.05})).sort((a, b) => b.score - a.score);
    return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05}));
  },
};

const factLines = (user: string): {ids: string[]; texts: string[]} => {
  const block = user.split('Facts:\n')[1] ?? '';
  const lines = block.split('\n').filter(Boolean);
  return {ids: lines.map((line) => line.slice(0, line.indexOf(': '))), texts: lines.map((line) => line.slice(line.indexOf(': ') + 2))};
};

// The scripted model: it writes one sentence per fact, copying the fact's words. The awkward
// records are returned first so the runtime has to catch and rewrite them: T17's sandbox count is
// rounded, and E06's prior reply is restated as a commitment.
const generate = (): RuntimeDeps['generate'] => {
  const seen = new Map<string, number>();
  return async (input) => {
    const system = input.messages[0]?.content ?? '';
    const user = input.messages[input.messages.length - 1]?.content ?? '';
    if (system.includes('Rewrite the sentence') && system.includes('numbers')) {
      const match = /The fact it must state \(([^)]*)\): ([\s\S]*)$/.exec(user);
      const id = (match?.[1] ?? '').split(',')[0]!.trim();
      const text = (match?.[2] ?? '').trim();
      return {value: {text: id === 'sandbox-test' ? text : text}, tokens: 0};
    }
    if (system.includes('Rewrite the sentence')) return {value: {words: 'A note for the record'}, tokens: 0};
    const {ids, texts} = factLines(user);
    const key = ids.join(',');
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    const sentences = ids.map((id, at) => {
      const text = texts[at]!;
      if (id === 'sandbox-test' && count === 0) return {text: 'The adjusted check fired at about 3,800 rows.', cites: [id]};
      if (id === 'reply' && count === 0) return {text: 'They committed to a meeting next week.', cites: [id]};
      return {text, cites: [id]};
    });
    return {value: {words: 'A note for the record', sentences}, tokens: 0};
  };
};

const run = async (jobId: string): Promise<{session: JobSession; outcome: string}> => {
  const job = library.find((entry) => entry.jobId === jobId)!;
  const scenario = tenant.scenario('tenant-a', jobId)!;
  const session = new JobSession('job-' + jobId.toLowerCase() + '-test', 'cap-test', {
    tenant, tenantId: 'tenant-a', library, configs, model, stream: async function* () { yield ''; }, generate: generate(), now: () => Date.now(),
  } as RuntimeDeps);
  session.onOp((op) => {
    const request = op as {op?: string; kind?: string; requestId?: string; criterionId?: string; fields?: string[]};
    // The answer is queued, so the wait is registered before the operator replies.
    if (request.op === 'input.requested' && request.kind === 'attest') queueMicrotask(() => session.answer({kind: 'attest', requestId: request.requestId!, met: true, note: 'Confirmed by the operator.'}));
    // E06.c1's hypothesis is the operator's (R-F5): no record states a prediction.
    if (request.op === 'input.requested' && request.kind === 'fields' && request.criterionId === 'E06.c1') {
      queueMicrotask(() => session.answer({kind: 'fields', requestId: request.requestId!, values: (request.fields ?? []).map((field) => ({field, value: 'Version A predicts the inclusion reason earns a reply; version B predicts the call language does. We test which angle gets a reply.'}))}));
    }
    // R-F6: after the revision, the operator classifies the one case the revised examples have
    // not shown, reading the revised post as a colleague would.
    if (request.op === 'input.requested' && request.kind === 'classify' && request.criterionId === 'N09.c1') {
      queueMicrotask(() => session.answer({kind: 'classify', requestId: request.requestId!, classId: 'recalculated'}));
    }
  });
  const intake: Intake = {job, match: null, nearest: [], refused: false};
  const result = await runJob(session, {request: scenario.request, material: scenario.material, libraryJob: jobId}, intake);
  return {session, outcome: result.outcome};
};

const factsOf = (ops: readonly {op: string}[]): {factId: string; text: string}[] =>
  ops.flatMap((op) => (op.op === 'facts.settled' ? (op as unknown as {facts: {factId: string; text: string}[]}).facts : []));

const assertDraftNumbers = (ops: readonly {op: string}[]): void => {
  const byId = new Map(factsOf(ops).map((fact) => [fact.factId, fact.text]));
  // A draft written again is a new version; the latest one is what is held to its facts.
  const latest = new Map<string, {draftId: string; title: string; sentences: {text: string; cites: string[]}[]}>();
  for (const op of ops) if (op.op === 'draft.written') { const draft = op as unknown as {draftId: string; title: string; sentences: {text: string; cites: string[]}[]}; latest.set(draft.draftId, draft); }
  for (const draft of latest.values()) {
    const cited = new Set(draft.sentences.flatMap((sentence) => sentence.cites));
    const known = new Set([...cited].flatMap((id) => numberTokens(byId.get(id) ?? '')));
    for (const sentence of draft.sentences) {
      for (const token of numberTokens(sentence.text)) assert.ok(known.has(token), 'draft ' + draft.draftId + ' states ' + token + ', which no cited fact states');
    }
    for (const token of numberTokens(draft.title)) assert.ok(known.has(token), 'the title of draft ' + draft.draftId + ' states ' + token + ', which no cited fact states');
  }
};

describe('the communicate jobs end to end', () => {
  for (const jobId of ['E06', 'T17', 'N09']) {
    test(jobId + ' ends done with every criterion met, clean and decision-led', async () => {
      const {session, outcome} = await run(jobId);
      assert.equal(outcome, 'done', jobId + ' ends done: ' + (session.stopReason ?? ''));
      const violations = checkStream(session.ops, {library, stageConfigs: configs});
      assert.deepEqual(violations.map((violation) => violation.rule + ': ' + violation.message), []);
      assert.equal(classifyRun(session.ops, {library, stageConfigs: configs}).run, 'decision-led');
      assert.deepEqual(session.ops.filter((op) => op.op === 'gate.requested'), [], 'no gate is requested');
      const truth = tenant.scenario('tenant-a', jobId)!.groundTruth;
      assert.equal(truth.shape, 'communicate');
      const facts = factsOf(session.ops).map((fact) => fact.factId);
      assert.deepEqual([...facts].sort(), [...truth.factIds ?? []].sort(), jobId + '\'s facts equal the hand-written truth');
      assertDraftNumbers(session.ops);
    });
  }

  test('E06 leads each version with a different fact, and the operator\'s hypothesis is recorded', async () => {
    const {session} = await run('E06');
    const drafts = session.ops.filter((op) => op.op === 'draft.written') as unknown as {draftId: string; variantOf?: string; sentences: {cites: string[]}[]}[];
    const a = drafts.find((draft) => draft.draftId === 'version-a')!;
    const b = drafts.find((draft) => draft.draftId === 'version-b')!;
    assert.equal(b.variantOf, 'version-a');
    assert.notEqual(a.sentences[0]!.cites[0], b.sentences[0]!.cites[0], 'the two versions lead with different facts');
    const recorded = session.recorded.find((entry) => entry.field === 'hypothesis');
    assert.ok(recorded && /earns a reply/.test(recorded.value), 'the hypothesis is the operator\'s answer');
    assert.ok(session.ops.some((op) => op.op === 'input.requested' && (op as {criterionId?: string}).criterionId === 'E06.c1'), 'E06.c1 is asked of the operator');
  });

  test('T17 keeps the sandbox count exact, hands the current draft on, and hands Maya and Tess their own regions', async () => {
    const {session} = await run('T17');
    const drafts = session.ops.filter((op) => op.op === 'draft.written') as unknown as {draftId: string; title: string; sentences: {text: string}[]; by: {kind: string}}[];
    assert.ok(drafts.some((draft) => draft.draftId === 'investigation-brief' && draft.sentences.some((sentence) => /3,847/.test(sentence.text))), 'the exact sandbox count survives in the brief the model wrote');
    // The current draft is code's, written from the record on file (R-F25).
    const current = drafts.find((draft) => draft.draftId === 'current-draft')!;
    assert.equal(current.by.kind, 'code', 'the current draft is written by code');
    assert.match(current.title, /Current draft/);
    assert.ok(current.sentences.some((sentence) => /connector log/.test(sentence.text)), 'the inherited draft is on the stream');
    const handoffs = session.ops.filter((op) => op.op === 'handoff.prepared') as unknown as {recipients: string[]; regionId: string}[];
    const maya = handoffs.filter((handoff) => handoff.recipients.includes('Maya'));
    assert.equal(maya.length, 2, 'Maya gets the brief and the draft, each its own region');
    assert.notEqual(maya[0]!.regionId, maya[1]!.regionId);
    assert.ok(handoffs.some((handoff) => handoff.recipients.includes('Tess')));
  });

  test('N09 stops when two messages answer the same case, rather than reading the last (R-F21a)', async () => {
    // The reviewer's probe: a later message about the same case that answers it too. Exactly one
    // message answers a case — the one that replies to its question — so a second stops the run.
    const raw = buildTenant('phase-1', 'tenant-a');
    const truth = raw.scenarios.find((scenario) => scenario.jobId === 'N09')!.groundTruth as {teaching: {caseId: string}[]};
    const caseId = truth.teaching[0]!.caseId;
    const question = raw.channelMessages.find((message) => message.aboutCaseId === caseId && message.inReplyToId === null)!;
    raw.channelMessages.push({id: 'msg-probe-hold-off', tenantId: 'tenant-a', channel: question.channel, authorUserId: question.authorUserId, postedAt: '2026-11-01T09:00:00.000Z', text: 'Actually hold off: I need the controller to confirm before anyone applies the split to that one.', aboutCaseId: caseId, inReplyToId: question.id});
    const probeTenant = createTenantSource(raw);
    const job = library.find((entry) => entry.jobId === 'N09')!;
    const scenario = probeTenant.scenario('tenant-a', 'N09')!;
    const probe = new JobSession('job-n09-probe', 'cap-probe', {
      tenant: probeTenant, tenantId: 'tenant-a', library, configs, model,
      stream: async function* () { yield ''; }, generate: generate(), now: () => Date.now(),
    } as RuntimeDeps);
    probe.onOp((op) => {
      const request = op as {op?: string; kind?: string; requestId?: string};
      if (request.op === 'input.requested' && request.kind === 'attest') queueMicrotask(() => probe.answer({kind: 'attest', requestId: request.requestId!, met: true}));
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(probe, {request: scenario.request, material: scenario.material, libraryJob: 'N09'}, intake);
    assert.equal(result.outcome, 'stopped', 'a second answer stops the run');
    assert.match(String(probe.stopReason), /answer\(s\) in the channel; exactly one message answers it/);
  });

  test("N09 reads only the questions about its ruling, not another scenario's question", async () => {
    // An opportunity the ruling does not cover (no commission close date or paid flag), asked
    // about in another channel after the ruling. Before the fix, every channel message in the
    // tenant was read, so this set a second channel and added a candidate; now it is left alone.
    const raw = buildTenant('phase-1', 'tenant-a');
    raw.opportunities.push({id: 'opp-n09-outside', tenantId: 'tenant-a', accountId: 'acc-n09-outside', name: 'Outside Works renewal', stage: 'closed-won', open: false, amount: 1000, ownerUserId: null, createdAt: '2026-11-01T00:00:00.000Z', closeDate: '2026-11-01T00:00:00.000Z', closedAt: '2026-11-01T00:00:00.000Z', source: 'salesforce'});
    raw.channelMessages.push({id: 'msg-outside', tenantId: 'tenant-a', channel: 'gk-questions', authorUserId: raw.users[0]!.id, postedAt: '2026-11-01T20:00:00.000Z', text: 'What split does this one get?', aboutCaseId: 'opp-n09-outside', inReplyToId: null});
    const probeTenant = createTenantSource(raw);
    const job = library.find((entry) => entry.jobId === 'N09')!;
    const scenario = probeTenant.scenario('tenant-a', 'N09')!;
    const probe = new JobSession('job-n09-channel', 'cap-channel', {
      tenant: probeTenant, tenantId: 'tenant-a', library, configs, model,
      stream: async function* () { yield ''; }, generate: generate(), now: () => Date.now(),
    } as RuntimeDeps);
    probe.onOp((op) => {
      const request = op as {op?: string; kind?: string; requestId?: string};
      if (request.op === 'input.requested' && request.kind === 'classify') queueMicrotask(() => probe.answer({kind: 'classify', requestId: request.requestId!, classId: 'recalculated'}));
    });
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(probe, {request: scenario.request, material: scenario.material, libraryJob: 'N09'}, intake);
    assert.equal(result.outcome, 'done', 'another scenario\'s question leaves the run alone: ' + String(probe.stopReason));
    const channelFact = probe.ops.flatMap((op) => (op.op === 'facts.settled' ? op.facts : [])).find((fact) => fact.factId === 'channel');
    assert.match(channelFact!.text, /sales-reps/);
    assert.ok(!JSON.stringify(probe.ops).includes('gk-questions'));
  });

  test('N09 reads the repeated confusion, revises the examples and the post, and checks again after the revision (R-F6)', async () => {
    const {session} = await run('N09');
    const truth = tenant.scenario('tenant-a', 'N09')!.groundTruth as {confusion: {caseId: string; answerClassId: string; messageId: string}[]; revisedExample: string; teaching: {caseId: string; classId: string}[]};
    const taught = session.ops.filter((op) => op.op === 'teaching.checked') as unknown as {cases: {caseId: string; classId: string; answer: {classId: string; receipts?: {recordId?: string}[]; requestId?: string}}[]}[];
    assert.equal(taught.length, 2, 'the watch reads the later cases, then the re-check follows the revision');
    // The watch read the wrong answer the two confused cases were given, from their messages.
    const watch = taught[0]!;
    for (const confused of truth.confusion) {
      const kase = watch.cases.find((entry) => entry.caseId === confused.caseId)!;
      assert.equal(kase.answer.classId, confused.answerClassId, 'the watch reads the wrong answer the case got');
      assert.equal(kase.answer.receipts?.[0]?.recordId, confused.messageId, 'the answer cites the message it came from');
    }
    // The revision adds the confused case as a new example, and the last check follows it.
    const revisionAt = session.ops.findIndex((op) => op.op === 'cases.classified' && op.cases.some((entry) => entry.caseId === truth.revisedExample));
    const lastCheckAt = session.ops.map((op) => op.op).lastIndexOf('teaching.checked');
    assert.ok(revisionAt !== -1, 'the revision classifies the confused case as an example');
    assert.ok(revisionAt < lastCheckAt, 'the last teaching check follows the revision');
    // The re-check is the one unseen case, answered by the operator through a classify request.
    const recheck = taught[1]!;
    assert.equal(recheck.cases.length, 1);
    assert.equal(recheck.cases[0]!.caseId, truth.teaching[0]!.caseId);
    assert.equal(recheck.cases[0]!.classId, truth.teaching[0]!.classId);
    assert.ok(recheck.cases[0]!.answer.requestId, 'the re-check binds the operator\'s answer to its request');
    // The revised post cites the new example, in its own draft.
    const revised = session.ops.filter((op) => op.op === 'draft.written' && op.draftId === 'rep-post-revised') as unknown as {sentences: {cites: string[]}[]}[];
    assert.ok(revised.at(-1)!.sentences.some((sentence) => sentence.cites.includes(truth.revisedExample)), 'the revised post cites the new example');
    // c2 names the revised-examples branch and the repeated confusion, each citing the messages.
    const c2 = session.ops.filter((op) => op.op === 'fields.recorded' && op.subject === 'the ruling').flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const branch = c2.find((value) => value.field === 'revised examples or escalation')!;
    assert.match(branch.value, /^Revised examples/);
    assert.ok(branch.receipts.some((receipt) => receipt.recordId === truth.confusion[0]!.messageId), 'the branch cites the confusion it answers');
    assert.ok(branch.receipts.some((receipt) => receipt.recordId === truth.revisedExample), 'the branch cites the new example\'s record');
    const confusionValue = c2.find((value) => value.field === 'the repeated confusion it answers')!;
    for (const confused of truth.confusion) assert.match(confusionValue.value, new RegExp(confused.caseId));
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'));
  });
});
