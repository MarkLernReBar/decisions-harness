// Measure the Phase 4 communicate drafts with the real local models (ADR 0013). It runs E06, T17
// and N09 through the runtime's own communicate engine against the local answer model (which
// writes the words) and the local reranker (which reads each sentence's support), and records
// every draft version's sentences, the numbers that failed, the rewrites used and the support
// score. The rows are written to test/fixtures/measurements/communicate.json; the counts are
// re-derived from that fixture by scripts/communicate-counts.ts.
//
// It starts its own llama-servers with the cached weights, the way scripts/measure-claims.ts does.
// Run with: node surface/scripts/measure-drafts.ts
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {numberTokens} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob as runRuntimeJob, type RuntimeDeps} from '../server/runtime.ts';
import {rerankerModel, type DecisionModel} from '../server/decisions.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(cache, 'llama-b12962', 'llama-server');
const output = join(root, 'test/fixtures/measurements/communicate.json');
const library = JobLibrary.parse(JSON.parse(readFileSync(join(root, 'library/jobs.json'), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(join(root, 'library/stage-configs.json'), 'utf8')));
const tenant = createTenantSource(buildTenant('phase-1', 'tenant-a'));

const freePort = async (): Promise<number> => {
  const probe = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  await new Promise((resolve) => probe.close(resolve));
  return port;
};

const start = async (name: 'answer' | 'rank'): Promise<{base: string; child: ReturnType<typeof spawn>}> => {
  const port = await freePort();
  const args = ['-m', join(cache, name === 'answer' ? 'answer4.gguf' : 'rank.gguf'), '--alias', name === 'answer' ? 'Qwen3-4B-Instruct-2507' : 'Qwen3-Reranker-0.6B', '--host', '127.0.0.1', '--port', String(port), '--api-key', 'measure', '-c', '4096', '-np', '1'];
  if (name === 'rank') args.push('--reranking');
  const child = spawn(binary, args, {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 480; i += 1) {
    if (child.exitCode !== null) throw new Error(name + ' exited before it was ready.');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer measure'}}).catch(() => null);
    if (response?.ok) return {base, child};
    await pause(250);
  }
  child.kill();
  throw new Error(name + ' did not become ready.');
};

interface Call {
  rerank(input: {query: string; documents: readonly string[]; topN?: number}, signal?: AbortSignal): Promise<readonly {index: number; score: number}[]>;
  generate(input: {messages: {role: 'system' | 'user' | 'assistant'; content: string}[]; schema: unknown; maxTokens: number}, signal?: AbortSignal): Promise<{value: unknown; tokens: number}>;
}

const callOf = (rankBase: string, answerBase: string): Call => ({
  async rerank({query, documents, topN}) {
    const response = await fetch(rankBase + '/v1/rerank', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer measure'}, body: JSON.stringify({query, documents, top_n: topN ?? documents.length})});
    if (!response.ok) throw new Error('rerank failed: ' + response.status);
    const body = (await response.json()) as {results: {index: number; relevance_score: number}[]};
    return body.results.map((result) => ({index: result.index, score: result.relevance_score}));
  },
  async generate({messages, schema, maxTokens}) {
    const response = await fetch(answerBase + '/v1/chat/completions', {method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer measure'}, body: JSON.stringify({model: 'Qwen3-4B-Instruct-2507', messages, temperature: 0, max_tokens: maxTokens, response_format: {type: 'json_schema', json_schema: {name: 'draft', strict: true, schema}}})});
    if (!response.ok) throw new Error('generate failed: ' + response.status + ' ' + (await response.text()).slice(0, 200));
    const body = (await response.json()) as {choices?: {finish_reason?: string; message?: {content?: string}}[]; usage?: {completion_tokens?: number}};
    const content = body.choices?.[0]?.message?.content;
    if (!content?.trim()) throw new Error('The answer model returned nothing.');
    return {value: JSON.parse(content), tokens: body.usage?.completion_tokens ?? 0};
  },
});

interface Row {job: string; draftId: string; version: number; sentence: number; text: string; cites: string[]; failedNumbers: string[]; supportScore: number | null; supported: boolean | null; rewrite: boolean}
interface DraftReport {job: string; draftId: string; versions: number; rewrites: number; sentences: number; failedNumbers: number; failedClaims: number; finalSupported: boolean}

const measureJob = async (jobId: string, call: Call): Promise<{rows: Row[]; reports: DraftReport[]; outcome: string; reason: string | null}> => {
  const job = library.find((entry) => entry.jobId === jobId)!;
  const scenario = tenant.scenario('tenant-a', jobId)!;
  const scores = new Map<string, {score: number; supported: boolean | null}>();
  const model: DecisionModel = rerankerModel({
    rerank: (input, signal) => call.rerank(input, signal),
  });
  const recordingModel: DecisionModel = {
    async probability(proposition, evidence, signal) {
      const decision = await model.probability(proposition, evidence, signal);
      scores.set(proposition, {score: decision.probability, supported: decision.probability >= 0.9 ? true : decision.probability <= 0.1 ? false : null});
      return decision;
    },
    rank: (query, candidates, signal) => model.rank(query, candidates, signal),
  };
  const session = new JobSession('job-' + jobId.toLowerCase() + '-measure', 'cap-measure', {
    tenant, tenantId: 'tenant-a', library, configs, model: recordingModel,
    stream: async function* () { yield ''; },
    generate: (input, signal) => call.generate(input, signal),
    now: () => Date.now(),
  } as RuntimeDeps);
  session.onOp((op) => {
    const request = op as {op?: string; kind?: string; requestId?: string};
    if (request.op === 'input.requested' && request.kind === 'attest') queueMicrotask(() => session.answer({kind: 'attest', requestId: request.requestId!, met: true}));
  });
  const result = await runRuntimeJob(session, {request: scenario.request, material: scenario.material, libraryJob: jobId}, {job, match: null, nearest: [], refused: false});

  const facts = new Map<string, string>();
  for (const op of session.ops) if (op.op === 'facts.settled') for (const fact of op.facts) facts.set(fact.factId, fact.text);
  const rows: Row[] = [];
  const reports: DraftReport[] = [];
  const byDraft = new Map<string, Extract<(typeof session.ops)[number], {op: 'draft.written'}>[]>();
  for (const op of session.ops) if (op.op === 'draft.written') byDraft.set(op.draftId, [...(byDraft.get(op.draftId) ?? []), op]);
  for (const [draftId, versions] of byDraft) {
    let failedNumbers = 0;
    let failedClaims = 0;
    versions.forEach((version, at) => {
      const cited = new Set(version.sentences.flatMap((sentence) => sentence.cites));
      const known = new Set([...cited].flatMap((id) => numberTokens(facts.get(id) ?? '')));
      version.sentences.forEach((sentence, index) => {
        const failed = [...new Set(numberTokens(sentence.text).filter((token) => !known.has(token)))];
        const score = scores.get(sentence.text);
        const supported = score ? score.supported : null;
        if (at === versions.length - 1) {
          if (failed.length) failedNumbers += 1;
          if (supported !== true) failedClaims += 1;
        }
        rows.push({job: jobId, draftId, version: at, sentence: index, text: sentence.text, cites: [...sentence.cites], failedNumbers: failed, supportScore: score?.score ?? null, supported, rewrite: at > 0});
      });
    });
    const last = versions.at(-1)!;
    const cited = new Set(last.sentences.flatMap((sentence) => sentence.cites));
    const known = new Set([...cited].flatMap((id) => numberTokens(facts.get(id) ?? '')));
    const finalSupported = last.sentences.every((sentence) => numberTokens(sentence.text).every((token) => known.has(token)) && scores.get(sentence.text)?.supported === true);
    reports.push({job: jobId, draftId, versions: versions.length, rewrites: versions.length - 1, sentences: last.sentences.length, failedNumbers, failedClaims, finalSupported});
  }
  return {rows, reports, outcome: result.outcome, reason: result.reason ?? null};
};

const {base: rankBase, child: rankChild} = await start('rank');
const {base: answerBase, child: answerChild} = await start('answer');
try {
  const call = callOf(rankBase, answerBase);
  const allRows: Row[] = [];
  const reports: DraftReport[] = [];
  for (const jobId of ['E06', 'T17', 'N09']) {
    const result = await measureJob(jobId, call);
    allRows.push(...result.rows);
    reports.push(...result.reports);
    console.log(jobId, 'outcome=' + result.outcome, result.reason ?? '', '| drafts', result.reports.map((report) => report.draftId + ' v' + report.versions).join(', '));
  }
  mkdirSync(join(root, 'test/fixtures/measurements'), {recursive: true});
  writeFileSync(output, JSON.stringify({
    model: {draft: 'Qwen3-4B-Instruct-2507', decision: 'Qwen3-Reranker-0.6B'},
    measuredAt: new Date().toISOString(),
    claimsBars: {lower: 0.1, upper: 0.9},
    reports,
    rows: allRows,
  }, null, 2) + '\n');
  console.log('wrote ' + output);
  for (const report of reports) console.log(report.job, report.draftId, 'versions=' + report.versions, 'rewrites=' + report.rewrites, 'sentences=' + report.sentences, 'failedNumbers=' + report.failedNumbers, 'failedClaims=' + report.failedClaims, 'finalSupported=' + report.finalSupported);
} finally {
  rankChild.kill();
  answerChild.kill();
}
