// Re-derive the claims-check bars from the local reranker (ADR 0013). The claims check asks
// two questions of one sentence: does it make a claim, and do the facts it cites support it.
// This starts its own llama-server with the cached Qwen3-Reranker-0.6B weights and scores the
// Phase 4 fixtures' sentences against the facts they cite (and against an unrelated fact, the
// negative path's shape), plus the claim question on every sentence. It writes the scores to
// test/fixtures/measurements/claims.json; the bars in server/decisions.ts are set from it.
//
// Run with: node surface/scripts/measure-claims.ts
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync, writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {RERANKER_MODEL, rerankerModel} from '../server/decisions.ts';
import {e06Facts, e06SentencesA, e06SentencesB, n13Facts, n13Sentences} from '../test/fixtures/define-monitor-communicate-stream.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(cache, 'llama-b12962', 'llama-server');
const output = join(root, 'test/fixtures/measurements/claims.json');

// The proposition and the evidence the decision model scores, in the shape DecisionModel.probability
// takes: the proposition is the query, the evidence is the document. Both questions use it.
export const SUPPORT_PROPOSITION_OF = (sentence: string): string => sentence;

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

const start = async (): Promise<{base: string; child: ReturnType<typeof spawn>}> => {
  const port = await freePort();
  const child = spawn(binary, ['-m', join(cache, 'rank.gguf'), '--alias', RERANKER_MODEL, '--host', '127.0.0.1', '--port', String(port), '--api-key', 'measure', '-c', '4096', '-np', '1', '--reranking'], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 240; i += 1) {
    if (child.exitCode !== null) throw new Error('The reranker exited before it was ready.');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer measure'}}).catch(() => null);
    if (response?.ok) return {base, child};
    await pause(250);
  }
  child.kill();
  throw new Error('The reranker did not become ready.');
};

interface Sample {label: string; sentence: string; claim: boolean; notes: string; facts: string}

const fromFacts = (facts: readonly {factId: string; text: string}[], cites: readonly string[]): string =>
  cites.map((id) => facts.find((fact) => fact.factId === id)?.text ?? '').join(' ');

const samplesOf = (): Sample[] => {
  const facts = e06Facts();
  const a = e06SentencesA().map((sentence, at) => ({
    label: 'E06-A-' + at, sentence: sentence.text, claim: at !== 2, notes: 'E06 version A',
    facts: fromFacts(facts, sentence.cites),
  }));
  const b = e06SentencesB().map((sentence, at) => ({
    label: 'E06-B-' + at, sentence: sentence.text, claim: at !== 2, notes: 'E06 version B',
    facts: fromFacts(facts, sentence.cites),
  }));
  const rule = n13Facts().map((fact) => ({factId: fact.factId, text: fact.text}));
  const n13 = n13Sentences().map((sentence, at) => ({
    label: 'N13-' + at, sentence: sentence.text, claim: sentence.cites.length > 0, notes: 'N13',
    facts: fromFacts(rule, sentence.cites),
  }));
  // The negative path's shape: a claim citing a fact that is about something else.
  const unrelated = {
    label: 'E06-A-unrelated', sentence: 'Usage at Harbor Freight fell 30% in October.', claim: true,
    notes: 'cites the call fact, not the usage fact', facts: fromFacts(facts, ['call-finance']),
  };
  return [...a, ...b, ...n13, unrelated];
};

const {base, child} = await start();
try {
  const model = rerankerModel({
    async rerank({query, documents}) {
      const response = await fetch(base + '/v1/rerank', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer measure'},
        body: JSON.stringify({query, documents, top_n: documents.length}),
      });
      if (!response.ok) throw new Error('rerank failed: ' + response.status);
      const body = (await response.json()) as {results: {index: number; relevance_score: number}[]};
      return body.results.map((result) => ({index: result.index, score: result.relevance_score}));
    },
  });
  const rows = [];
  for (const sample of samplesOf()) {
    // Every sentence is held as a claim, so only the support question is measured.
    const support = sample.facts ? await model.probability(SUPPORT_PROPOSITION_OF(sample.sentence), sample.facts) : {probability: 0, model: RERANKER_MODEL};
    rows.push({...sample, supportProbability: support.probability});
    console.log(sample.label.padEnd(16), 'support=' + support.probability.toFixed(4), '|', sample.sentence.slice(0, 50));
  }
  const supported = rows.filter((row) => !row.label.endsWith('unrelated')).map((row) => row.supportProbability);
  const unrelated = rows.filter((row) => row.label.endsWith('unrelated')).map((row) => row.supportProbability);
  console.log('\nsupport question  supporting min/max=' + Math.min(...supported).toFixed(4) + '/' + Math.max(...supported).toFixed(4)
    + '  unrelated max=' + Math.max(...unrelated).toFixed(4));
  mkdirSync(join(root, 'test/fixtures/measurements'), {recursive: true});
  writeFileSync(output, JSON.stringify({
    model: RERANKER_MODEL,
    measuredAt: new Date().toISOString(),
    supportProposition: 'the sentence itself; evidence is the facts it cites',
    rows,
  }, null, 2) + '\n');
  console.log('wrote ' + output);
} finally {
  child.kill();
}
