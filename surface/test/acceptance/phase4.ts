// Phase 4 acceptance: run the eight define, monitor and communicate jobs end to end against a
// fresh live.mjs with the real local models (ADR 0013). For each job the operator answers only
// the requests the script expects: N13's colleague classifies the unseen case, and the jobs that
// ask for an attestation get one. The run is checked against the scenario's hand-written truth
// — every class, firing and fact — and the boundary rules, and each stream is written for the
// browser check and the recorded-stream check.
//
// Three negative paths follow, each ending stopped with its reason: a colleague's wrong class
// (N13 run live), a check whose replay misses the failure (A01 run in process against a variant of
// its records whose alert waits longer than the outage), and a draft whose claim is overstated:
// E06 runs in process with only its generation stubbed, against the real decision model built
// from the same factory and pointed at a local rank model (E06-stubbed-draft-real-claims-model).
//
// Run with: node surface/test/acceptance/phase4.ts
import {spawn, type ChildProcess} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {checkStream, classifyRun, numberTokens} from '../../src/contracts/boundary.ts';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {createTenantSource, type TenantSource} from '../../server/tenant/source.ts';
import {JobSession, runJob, type Intake, type RuntimeDeps} from '../../server/runtime.ts';
import {RERANKER_MODEL, rerankerModel, type DecisionModel} from '../../server/decisions.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {OPERATOR, PHASE4_JOBS, checkJob, checkPhase4Truth, operatorPart, runJobOn, type Failure, type HarnessContext, type RunResult} from './harness.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
// The acceptance writes only its own streams. fixtures/streams/phase4/ holds the generator's
// output alone, so the acceptance's run can no longer turn test/phase4-fixtures.test.ts red
// (R-F24).
const streamsDir = join(here, 'streams');

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

async function freePort(): Promise<number> {
  for (let port = 59691; port <= 59705; port += 1) {
    const probe = createServer();
    const free = await new Promise<boolean>((resolve) => {
      probe.once('error', () => resolve(false));
      probe.listen(port, '127.0.0.1', () => resolve(true));
    });
    await new Promise((resolve) => probe.close(resolve));
    if (free) return port;
  }
  throw new Error('No free port in 59691–59705.');
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function startServer(port: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, ['prototype/live.mjs'], {cwd: root, env: {...process.env, PORT: String(port)}, stdio: ['ignore', 'pipe', 'pipe']});
  let log = '';
  child.stdout?.on('data', (chunk) => { log += String(chunk); });
  child.stderr?.on('data', (chunk) => { log += String(chunk); });
  const origin = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 480; i += 1) {
    if (child.exitCode !== null) throw new Error('live.mjs exited: ' + log.slice(-800));
    const response = await fetch(origin + '/health').catch(() => null);
    if (response?.ok) return child;
    await wait(250);
  }
  child.kill();
  throw new Error('live.mjs did not become ready. ' + log.slice(-800));
}

// ---------------------------------------------------------------- the eight jobs' truths

type Ops = RunResult['ops'];
const factsOf = (ops: Ops): {factId: string; text: string}[] => ops.flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
const latestDrafts = (ops: Ops): {draftId: string; title: string; audience: string[]; sentences: {text: string; cites: string[]}[]}[] => {
  const drafts = new Map<string, {draftId: string; title: string; audience: string[]; sentences: {text: string; cites: string[]}[]}>();
  for (const op of ops) if (op.op === 'draft.written') drafts.set(op.draftId, {draftId: op.draftId, title: op.title, audience: op.audience, sentences: op.sentences});
  return [...drafts.values()];
};

// Every class, firing and fact equals the scenario's hand-written truth, every draft number is
// in a cited fact, and a communicate job asked for no gate.
export function checkPhase4(ctx: HarnessContext, jobId: string, result: RunResult, failures: Failure[]): void {
  const truth = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  const fail = (what: string) => failures.push({job: jobId, what});
  const {ops} = result;
  checkPhase4Truth(jobId, truth, ops, fail);
  // M-F5 / R-F2: a note or post that teaches the ruling's worked examples holds them as facts
  // and its sentences cite them; N09's post names the channel it is prepared for.
  if (jobId === 'N13' || jobId === 'N09') {
    const ruleIds = new Set(['rule', 'ruling', 'channel']);
    const exampleIds = ('factIds' in truth ? truth.factIds ?? [] : []).filter((id: string) => !ruleIds.has(id));
    const cited = new Set(latestDrafts(ops).flatMap((draft) => draft.sentences.flatMap((sentence) => sentence.cites)));
    for (const id of exampleIds) if (!cited.has(id)) fail('the note does not cite worked example fact ' + id);
    if (jobId === 'N09') {
      const post = latestDrafts(ops).find((draft) => draft.audience.includes('sales-reps'));
      if (!post) fail('the post does not name the channel it is prepared for');
      if (!cited.has('channel')) fail('the post does not cite the channel fact');
    }
  }
  // R-F6: the last teaching check follows the revision, and c2 records the revised-examples
  // branch, naming the repeated confusion and citing the messages it answers.
  if (jobId === 'N09') {
    const truthN09 = truth as {confusion?: {caseId: string; messageId: string}[]; revisedExample?: string};
    const lastCheck = ops.map((op) => op.op).lastIndexOf('teaching.checked');
    const lastRevision = Math.max(ops.map((op) => op.op).lastIndexOf('cases.classified'), ops.map((op) => op.op).lastIndexOf('definition.set'));
    if (lastCheck < lastRevision) fail('the last teaching check does not follow the last revision');
    const c2 = ops.flatMap((op) => (op.op === 'fields.recorded' && op.subject === 'the ruling' ? op.values : []));
    const branch = c2.find((value) => value.field === 'revised examples or escalation');
    if (!branch || !/^Revised examples/.test(branch.value)) fail("N09.c2's value does not begin 'Revised examples'");
    const confusion = c2.find((value) => value.field === 'the repeated confusion it answers');
    if (!confusion || !truthN09.confusion?.every((entry) => confusion.value.includes(entry.caseId))) fail('the repeated confusion does not name every confused case');
    if (!confusion || !truthN09.confusion?.every((entry) => confusion.receipts.some((receipt) => receipt.recordId === entry.messageId))) fail('the repeated confusion does not cite the messages it answers');
    const revised = latestDrafts(ops).find((draft) => draft.draftId === 'rep-post-revised');
    if (!revised || !revised.sentences.some((sentence) => sentence.cites.includes(String(truthN09.revisedExample)))) fail('the revised post does not cite the new example');
  }
  // R-F5: E06's hypothesis is the operator's answer, not a value a record does not state.
  if (jobId === 'E06') {
    const hypothesis = ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : [])).find((value) => value.field === 'hypothesis');
    if (!hypothesis || !/earns a reply/.test(hypothesis.value)) fail('E06\'s hypothesis is not the operator\'s answer');
  }
  const byId = new Map(factsOf(ops).map((fact) => [fact.factId, fact.text]));
  for (const draft of latestDrafts(ops)) {
    const cited = new Set(draft.sentences.flatMap((sentence) => sentence.cites));
    const known = new Set([...cited].flatMap((id) => numberTokens(byId.get(id) ?? '')));
    for (const sentence of draft.sentences) for (const token of numberTokens(sentence.text)) if (!known.has(token)) fail('draft ' + draft.draftId + ' states ' + token + ', which no cited fact states');
    for (const token of numberTokens(draft.title)) if (!known.has(token)) fail('the title of draft ' + draft.draftId + ' states ' + token + ', which no cited fact states');
    for (const name of draft.audience) for (const token of numberTokens(name)) if (!known.has(token)) fail('the audience of draft ' + draft.draftId + ' states ' + token + ', which no cited fact states');
  }
  if (ops.some((op) => op.op === 'gate.requested')) fail('a gate was requested');
}

// ---------------------------------------------------------------- the negative paths

// Run one job in process, with a scripted model and generator and the operator answering only
// what is passed. Used for a negative path that the live operator cannot induce.
async function runInProcess(jobId: string, model: DecisionModel, generate: RuntimeDeps['generate'], play: {classify?: string; fields?: Record<string, Record<string, string>>} = {}, source?: TenantSource): Promise<{session: JobSession; outcome: string; reason: string}> {
  const job = library.find((entry) => entry.jobId === jobId)!;
  const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const deps: RuntimeDeps = {
    tenant: source ?? createTenantSource(tenant), tenantId: PHASE1_TENANT, library, configs: stageConfigs, model,
    stream: async function* () { yield ''; }, generate, now: () => Date.now(),
  };
  const session = new JobSession('job-' + jobId.toLowerCase() + '-negative', 'cap-negative', deps);
  session.onOp((op) => {
    const request = op as {op?: string; kind?: string; requestId?: string; criterionId?: string; fields?: string[]};
    if (request.op === 'input.requested' && request.kind === 'classify' && play.classify !== undefined) session.answer({kind: 'classify', requestId: request.requestId!, classId: play.classify});
    if (request.op === 'input.requested' && request.kind === 'fields') {
      const values = play.fields?.[request.criterionId ?? ''] ?? {};
      queueMicrotask(() => session.answer({kind: 'fields', requestId: request.requestId!, values: (request.fields ?? []).map((field) => ({field, value: values[field] ?? 'The operator\'s answer.'}))}));
    }
    if (request.op === 'input.requested' && request.kind === 'attest') queueMicrotask(() => session.answer({kind: 'attest', requestId: request.requestId!, met: true}));
  });
  const intake: Intake = {job, match: null, nearest: [], refused: false};
  const result = await runJob(session, {request: scenario.request, material: scenario.material, libraryJob: jobId}, intake);
  return {session, outcome: result.outcome, reason: session.stopReason ?? result.reason ?? ''};
}

// Negative 2's model and generator. A01's monitor path makes no model or generation call, so
// these only satisfy the runtime's dependencies; the check's replay is the records' own.
const stubModel = (probability: number): DecisionModel => ({
  async probability() { return {probability, model: 'stub'}; },
  async rank(_query, candidates) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); },
});

// A generator that copies each fact into a sentence, so no number fails: the claims check is the
// only thing standing between the draft and the stream.
const copyFacts = (): RuntimeDeps['generate'] => async (input) => {
  const system = input.messages[0]?.content ?? '';
  const user = input.messages[input.messages.length - 1]?.content ?? '';
  if (system.includes('Rewrite the sentence')) return {value: {text: 'This sentence rests on the facts it cites.'}, tokens: 0};
  const block = user.split('Facts:\n')[1] ?? '';
  const lines = block.split('\n').filter(Boolean);
  return {value: {words: 'A note for the record', sentences: lines.map((line) => ({text: 'This sentence rests on the facts it cites.', cites: []}))}, tokens: 0};
};

// A stubbed generator (M-F2/R-F17): it copies each fact into a sentence, and overstates one — the
// prior reply, which sounds like a commitment and is not one. The decision model is the real one
// (realClaimsModel below), which contradicts the overstated sentence (supported false).
const overstateOne = (): RuntimeDeps['generate'] => async (input) => {
  const system = input.messages[0]?.content ?? '';
  const user = input.messages[input.messages.length - 1]?.content ?? '';
  const overstated = 'They committed to a meeting next week.';
  if (system.includes('Rewrite the sentence')) {
    const match = /The fact it must state \(([^)]*)\): ([\s\S]*)$/.exec(user);
    const id = (match?.[1] ?? '').split(',')[0]!.trim();
    return {value: {text: id === 'reply' ? overstated : (match?.[2] ?? '').trim()}, tokens: 0};
  }
  const lines = (user.split('Facts:\n')[1] ?? '').split('\n').filter(Boolean);
  return {value: {sentences: lines.map((line) => {
    const id = line.slice(line.indexOf('fact ') + 5, line.indexOf(': ')).trim();
    return {text: id === 'reply' ? overstated : line.slice(line.indexOf(': ') + 2)};
  })}, tokens: 0};
};

// The local rank model the server uses, started here for the in-process negative path (the live
// server does not expose its rank endpoint). The same cached binary and weights live.mjs uses.
const inferenceCache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');

async function startRankServer(): Promise<{base: string; child: ChildProcess}> {
  const binary = join(inferenceCache, 'llama-b12962', 'llama-server');
  // PHASE4_RANK_PORT keeps the rank model inside the caller's own port range; without it the
  // system picks a free port.
  const probe = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(Number(process.env.PHASE4_RANK_PORT ?? 0), '127.0.0.1', () => {
      const address = probe.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(binary, ['-m', join(inferenceCache, 'rank.gguf'), '--alias', RERANKER_MODEL, '--host', '127.0.0.1', '--port', String(port), '--api-key', 'measure', '-c', '4096', '-np', '1', '--reranking'], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 240; i += 1) {
    if (child.exitCode !== null) throw new Error('The rank model exited before it was ready.');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer measure'}}).catch(() => null);
    if (response?.ok) return {base, child};
    await wait(250);
  }
  child.kill();
  throw new Error('The rank model did not become ready.');
}

// The decision model the server builds, from the same factory (rerankerModel), pointed at the
// rank model this run started. It records the score the real model gave the overstated sentence,
// so the acceptance can report it.
const realClaimsModel = (base: string, seen: {proposition: string; probability: number}[]): DecisionModel => {
  const real = rerankerModel({
    async rerank({query, documents, topN}, signal) {
      const response = await fetch(base + '/v1/rerank', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer measure'}, body: JSON.stringify({query, documents, top_n: topN ?? documents.length}), signal});
      if (!response.ok) throw new Error('rerank failed: ' + response.status);
      const body = (await response.json()) as {results: {index: number; relevance_score: number}[]};
      return body.results.map((result) => ({index: result.index, score: result.relevance_score}));
    },
  });
  return {
    async probability(proposition, evidence, signal) {
      const decision = await real.probability(proposition, evidence, signal);
      if (/They committed to a meeting next week/i.test(proposition)) seen.push({proposition, probability: decision.probability});
      return decision;
    },
    rank: real.rank.bind(real),
  };
};

function writeStream(name: string, ops: Ops): void {
  const body = ops.map((op) => JSON.stringify(op)).join('\n') + '\n';
  mkdirSync(streamsDir, {recursive: true});
  writeFileSync(join(streamsDir, name + '.ndjson'), body);
}

async function main(): Promise<void> {
  const existing = process.env.PHASE4_BASE;
  const port = existing ? 0 : await freePort();
  const origin = existing ?? 'http://127.0.0.1:' + port;
  const child = existing ? null : await startServer(port);
  const ctx: HarnessContext = {origin, tenant, library, stageConfigs};
  const failures: Failure[] = [];
  const streams = new Map<string, RunResult>();
  const negatives: {name: string; outcome: string; reason: string}[] = [];
  let rankServer: {base: string; child: ChildProcess} | null = null;
  const table: {job: string; shape: string; ops: number; criteria: string; outcome: string; facts: number; drafts: number}[] = [];
  try {
    for (const jobId of PHASE4_JOBS) {
      const unexpected: string[] = [];
      const result = await runJobOn(ctx, jobId, operatorPart(ctx, OPERATOR[jobId]!, unexpected), {libraryJob: jobId});
      if (unexpected.length) failures.push({job: jobId, what: 'the job asked for ' + unexpected.join('; ') + ', which the operator did not expect'});
      streams.set(jobId, result);
      checkJob(ctx, jobId, result, failures, {requireDecisionMatch: false});
      checkPhase4(ctx, jobId, result, failures);
      const ended = result.ops.at(-1);
      writeStream(jobId, result.ops);
      table.push({
        job: jobId,
        shape: tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth.shape,
        ops: result.ops.length,
        criteria: ended?.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length + '/' + ended.criteria.length : '—',
        outcome: ended?.op === 'job.ended' ? ended.outcome : '—',
        facts: factsOf(result.ops).length,
        drafts: latestDrafts(result.ops).length,
      });
    }

    // Negative 1: a colleague's wrong class. The unseen case is an expansion; the colleague says
    // renewal, so N13 ends stopped with its reason.
    const wrongClass = await runJobOn(ctx, 'N13', operatorPart(ctx, {...OPERATOR.N13!, classify: {'N13.c1': 'renewal'}}, []), {libraryJob: 'N13'});
    const wrongEnd = wrongClass.ops.at(-1);
    const n13Truth = tenant.scenarios.find((entry) => entry.jobId === 'N13')!.groundTruth as {teaching: {caseId: string; classId: string}[]};
    const taught = n13Truth.teaching[0]!;
    // The runtime's own reason: the teaching rule's finding (src/contracts/teaching.ts), read the
    // same way the boundary reads it.
    const exactWrong = 'the colleague classified case ' + taught.caseId + ' as renewal, and the definition gives ' + taught.classId;
    if (wrongEnd?.op !== 'job.ended' || wrongEnd.outcome !== 'stopped') failures.push({job: 'N13-wrong-class', what: 'the wrong class ended ' + String(wrongEnd?.op === 'job.ended' ? wrongEnd.outcome : wrongEnd?.op)});
    else if (String(wrongEnd.reason) !== exactWrong) failures.push({job: 'N13-wrong-class', what: 'the stop reason is not the runtime\'s own: ' + String(wrongEnd.reason)});
    negatives.push({name: 'N13-wrong-class', outcome: wrongEnd?.op === 'job.ended' ? wrongEnd.outcome : '—', reason: wrongEnd?.op === 'job.ended' ? String(wrongEnd.reason ?? '') : ''});
    writeStream('N13-wrong-class', wrongClass.ops);

    // Negative 2: a check whose replay misses the failure. A01 runs in process against a variant
    // of its own records whose alert waits longer than the outage, so its check stays quiet
    // through a real failure. It ends stopped with the runtime's own reason, reports the
    // fires-on-failure criterion unmet with its note, and the stream is clean (R-F16, M-F1).
    const longWait = createTenantSource({...tenant, alertConfigs: tenant.alertConfigs.map((config) => config.id === 'alert-sdr-queue' ? {...config, persistence: 20} : config)});
    const missed = await runInProcess('A01', stubModel(0.9), copyFacts(), {}, longWait);
    const missedEnd = missed.session.ops.at(-1);
    const fires = missed.session.ops.filter((op) => op.op === 'criterion.checked' && op.criterionId === 'A01.fires-on-failure').at(-1);
    const missedViolations = checkStream(missed.session.ops, {library, stageConfigs});
    const expectedReason = 'The check stays quiet through the failure at 2026-10-28T20:00:00-04:00.';
    if (missed.outcome !== 'stopped') failures.push({job: 'A01-replay-misses', what: 'the missed check ended ' + missed.outcome});
    else if (missed.reason !== expectedReason) failures.push({job: 'A01-replay-misses', what: 'the stop reason is ' + JSON.stringify(missed.reason) + ', expected ' + JSON.stringify(expectedReason)});
    if (missedEnd?.op !== 'job.ended' || missedEnd.outcome !== 'stopped') failures.push({job: 'A01-replay-misses', what: 'the run does not end stopped'});
    if (fires?.op !== 'criterion.checked' || fires.met !== false) failures.push({job: 'A01-replay-misses', what: 'fires-on-failure is not reported unmet'});
    else if (!/stays quiet through the failure/.test(fires.note ?? '')) failures.push({job: 'A01-replay-misses', what: 'the unmet criterion carries no note: ' + String(fires.note)});
    if (missedViolations.length) failures.push({job: 'A01-replay-misses', what: 'the stream is not clean: ' + missedViolations.map((violation) => violation.rule + ': ' + (violation.message ?? '')).join(' | ').slice(0, 300)});
    negatives.push({name: 'A01-replay-misses', outcome: missed.outcome, reason: missed.reason});
    writeStream('A01-replay-misses', missed.session.ops as Ops);

    // Negative 3: only the generation is stubbed, to overstate one fact; the decision model is the
    // real one. The run withholds that sentence and stops with the runtime's own reason; its
    // stream shows the sentence false and stays clean.
    rankServer = await startRankServer();
    const scores: {proposition: string; probability: number}[] = [];
    const unchecked = await runInProcess('E06', realClaimsModel(rankServer.base, scores), overstateOne(), {fields: {'E06.c1': {hypothesis: 'Version A predicts the inclusion reason earns a reply; version B predicts the call language does.'}}});
    const exactReason = 'Draft version-a must state fact reply; it was withheld, so the stage stops.';
    if (unchecked.outcome !== 'stopped') failures.push({job: 'E06-stubbed-draft-real-claims-model', what: 'the stubbed draft ended ' + unchecked.outcome});
    else if (unchecked.reason !== exactReason) failures.push({job: 'E06-stubbed-draft-real-claims-model', what: 'the stop reason is not the runtime\'s own: ' + unchecked.reason});
    const unsupported = unchecked.session.ops.flatMap((op) => (op.op === 'claims.checked' ? op.sentences : [])).some((sentence) => sentence.supported === false);
    if (!unsupported) failures.push({job: 'E06-stubbed-draft-real-claims-model', what: 'the withheld sentence is not shown as unsupported'});
    const negativeViolations = checkStream(unchecked.session.ops, {library, stageConfigs});
    if (negativeViolations.length) failures.push({job: 'E06-stubbed-draft-real-claims-model', what: 'the stream is not clean: ' + negativeViolations.slice(0, 3).map((violation) => violation.rule + ': ' + violation.message).join('; ')});
    const scored = scores.at(-1);
    negatives.push({name: 'E06-stubbed-draft-real-claims-model', outcome: unchecked.outcome, reason: unchecked.reason + (scored ? ' [the real model scored the overstated sentence ' + scored.probability.toFixed(4) + ']' : '')});
    writeStream('E06-stubbed-draft-real-claims-model', unchecked.session.ops);
  } finally {
    child?.kill();
    rankServer?.child.kill();
  }

  const header = ['job', 'shape', 'ops', 'criteria', 'outcome', 'facts', 'drafts'];
  const widths = header.map((name, index) => Math.max(name.length, ...table.map((row) => String(Object.values(row)[index]).length)));
  const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ');
  console.log(line(header));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of table) console.log(line(Object.values(row).map(String)));
  console.log('\nnegative paths');
  for (const negative of negatives) console.log('  ' + negative.name + ': ' + negative.outcome + ' — ' + negative.reason);

  if (failures.length) {
    console.error('\nFAILURES');
    for (const failure of failures) console.error('  ' + failure.job + ': ' + failure.what);
    process.exitCode = 1;
  } else {
    console.log('\nAll eight Phase 4 jobs are done with every criterion met, every class, firing and fact the hand-written truth, and every draft number in a cited fact; the three negative paths stop with their reasons.');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
