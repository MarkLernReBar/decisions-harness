// Re-derive the decision bars from the local reranker (review M-E, brief A1/A7).
//
// It starts its own llama-server with the cached Qwen3-Reranker-0.6B weights, runs the named
// identity pairs, every built scenario's own request (the positives) and a set of requests the
// library does not cover (the negatives) against every library job, and writes the scores to
// test/fixtures/measurements/reranker.json with the model, the date and the inputs. The bars in
// server/decisions.ts are set from this file, and a test reads it back.
//
// κ (the ask bar) is measured here: it must sit above the highest top probability among the
// negatives and at or below the lowest among the positives, so every positive runs or asks with
// its own job among the candidates and every negative is refused. The rule is the midpoint of
// the two numbers, rounded down to two decimals. If the sets overlap, the script writes the
// numbers and stops.
//
// Run with: node surface/scripts/measure-bars.ts
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {JobLibrary} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {IDENTITY_BARS, LIBRARY_BARS, RERANKER_MODEL, inseparable, libraryDocument, logOdds, matchLibrary, matchOutcome, rerankerModel, sameCompany} from '../server/decisions.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(cache, 'llama-b12962', 'llama-server');
const output = join(root, 'test/fixtures/measurements/reranker.json');

// The named identity pairs. `class` is what the pair is, not what the bars must say:
//   same-by-code   names identical after normalization; code settles identity, the model is not asked
//   shared-word    names sharing their leading word; the model cannot settle them
//   unrelated      names with nothing in common
const IDENTITY_PAIRS: {class: 'same-by-code' | 'shared-word' | 'unrelated'; a: string; b: string; note: string}[] = [
  {class: 'same-by-code', a: 'Cedarline Fabrication', b: 'Cedarline Fabrication', note: 'T02-01 vs the customer'},
  {class: 'same-by-code', a: 'Bellhaven Plant', b: 'Bellhaven Plant', note: 'T08-02 vs the plant'},
  {class: 'shared-word', a: 'Meridianvale Works', b: 'Meridianvale Group', note: 'T02-02, same city'},
  {class: 'shared-word', a: 'Ironbrook Works', b: 'Ironbrook Holdings', note: 'T02-14, different city'},
  {class: 'shared-word', a: 'Tollbrook Works', b: 'Tollbrook Fabrication', note: 'T08-07'},
  {class: 'shared-word', a: 'Ravenswood Group', b: 'Ravenswood Fabrication', note: 'T08-16'},
  {class: 'unrelated', a: 'Quartzridge Instruments', b: 'Quarrystone Mining', note: 'T08-17 vs another account'},
  {class: 'unrelated', a: 'Netherford Systems', b: 'Northgrove Machine', note: 'T02-16 vs another account'},
];

// Requests the library does not cover, as an operator of this surface might type them. The
// plainly-outside ones take nothing the library does; the near misses sit close to a job but are
// a one-record edit or a question about a single number, which the job does not answer. κ must
// refuse every one of them.
const NEGATIVES: {request: string; reason: string}[] = [
  {request: 'Book a flight to Chicago for the customer summit next Tuesday and put it on my calendar.', reason: 'travel booking; no library job arranges travel'},
  {request: 'Summarize the board deck from last quarter into three bullets for the exec email.', reason: 'summarizing a document; no library job writes prose summaries'},
  {request: 'Order new laptops for the two reps starting in January and send IT the specs.', reason: 'equipment procurement; no library job buys equipment'},
  {request: 'Write the job posting for the sales engineer role we opened.', reason: 'recruiting; no library job writes a job posting'},
  {request: 'Book the conference booth for the summit and pay the deposit.', reason: 'event logistics; no library job books a booth'},
  {request: 'Change the owner on the Acme account to Dana Reyes.', reason: 'a one-record edit; M01 finds records with no workable owner and T05 changes routing rules, neither edits one account by hand'},
  {request: 'What was the win rate on webinar-sourced deals last month?', reason: 'a question about a single number; N02 checks a figure on a slide and T09 defends a number, neither answers a bare metric lookup'},
  {request: 'Delete the duplicate task for Jordan at Northwind.', reason: 'a one-record edit; A03 repairs a batch of duplicate tasks from the records, not one the operator names'},
  {request: 'Add a custom field called renewal probability to the account object.', reason: 'a single field request; A02 triages a queue of field, view and report requests against a policy'},
  {request: 'Rename the Segment field to Tier everywhere.', reason: 'a rename across records; A11 retires a redundant field after checking its consumers, it does not rename one'},
  {request: 'How many accounts does Priya own right now?', reason: 'a question about a single number; M02 answers who should handle a buyer, not an ownership count'},
  {request: 'Which plan is the Cedarline account on?', reason: 'a lookup of one field; no library job answers a single-field question about one account'},
];

// MEASURE_PORT keeps the reranker inside the caller's own port range; without it the system
// picks a free port.
const freePort = async (): Promise<number> => {
  const probe = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(Number(process.env.MEASURE_PORT ?? 0), '127.0.0.1', () => {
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

const round2 = (value: number): number => Math.round(value * 100) / 100;

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

const {base, child} = await start();
try {
  const call = {
    async rerank({query, documents}: {query: string; documents: readonly string[]}) {
      const response = await fetch(base + '/v1/rerank', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer measure'},
        // Every document, so the ranking and the runner-up margin are the model's whole answer.
        body: JSON.stringify({query, documents, top_n: documents.length}),
      });
      if (!response.ok) throw new Error('rerank ' + response.status + ' ' + (await response.text()));
      const body = (await response.json()) as {results: {index: number; relevance_score: number}[]};
      return body.results.map((result) => ({index: result.index, score: result.relevance_score}));
    },
  };
  const model = rerankerModel(call);

  const identity = [];
  for (const pair of IDENTITY_PAIRS) {
    const decision = await sameCompany(model, pair.a, pair.b);
    identity.push({...pair, probability: decision.score, logOdds: logOdds(decision.score)});
  }

  // Positives: every built scenario's own request, matched against the whole library. Each must
  // run its own job, or ask with its own job among the candidates.
  const positives = [];
  for (const scenario of tenant.scenarios) {
    const matches = await matchLibrary(model, scenario.request, library);
    const top = matches[0]!;
    const ownIndex = matches.findIndex((match) => match.jobId === scenario.jobId);
    const own = matches[ownIndex]!;
    const candidates = inseparable(matches);
    const outcome = matchOutcome(top);
    positives.push({
      jobId: scenario.jobId,
      request: scenario.request,
      top: {jobId: top.jobId, title: library.find((entry) => entry.jobId === top.jobId)?.title ?? '', score: top.score, logOdds: top.logOdds},
      own: {jobId: own.jobId, rank: ownIndex, probability: own.score, logOdds: own.logOdds, margin: own.margin, cleared: own.cleared, runnerUp: own.runnerUp},
      outcome,
      candidates: candidates.map((match) => ({jobId: match.jobId, score: match.score})),
    });
    const label = (outcome === 'run' && top.jobId === scenario.jobId) || (outcome === 'ask' && candidates.some((match) => match.jobId === scenario.jobId)) ? 'OK  ' : 'FAIL';
    console.log(label + ' ' + scenario.jobId + ' ' + outcome + ' top=' + top.jobId + ' p=' + top.score.toFixed(4) + ' ownRank=' + ownIndex + ' candidates=' + candidates.map((match) => match.jobId).join(','));
  }

  // Negatives: requests the library does not cover. Each must be refused.
  const negatives = [];
  for (const negative of NEGATIVES) {
    const matches = await matchLibrary(model, negative.request, library);
    const top = matches[0]!;
    negatives.push({request: negative.request, reason: negative.reason, top: {jobId: top.jobId, score: top.score, logOdds: top.logOdds}});
    console.log('NEG  p=' + top.score.toFixed(4) + ' top=' + top.jobId + ' | ' + negative.request);
  }

  const lowestPositive = Math.min(...positives.map((entry) => entry.top.score));
  const highestNegative = Math.max(...negatives.map((entry) => entry.top.score));
  const overlap = highestNegative >= lowestPositive;
  const kappa = overlap ? null : round2((highestNegative + lowestPositive) / 2);
  console.log('\nlowest positive top: ' + lowestPositive.toFixed(4));
  console.log('highest negative top: ' + highestNegative.toFixed(4));
  console.log('measured κ: ' + String(kappa) + ' (rule: midpoint of the two, rounded down to two decimals)');

  const payload = {
    model: RERANKER_MODEL,
    measuredAt: new Date().toISOString(),
    document: 'title + triggerText + workText, joined by newlines',
    libraryBars: LIBRARY_BARS,
    identityBars: IDENTITY_BARS,
    margin: 'log-odds, logit(p) = ln(p / (1 - p)) with p clamped to [1e-6, 1 - 1e-6]',
    kappaRule: 'the midpoint of the highest negative top probability and the lowest positive top probability, rounded down to two decimals',
    kappa,
    highestNegative,
    lowestPositive,
    overlap,
    identityPairs: identity,
    positives,
    negatives,
  };
  mkdirSync(join(root, 'test/fixtures/measurements'), {recursive: true});
  writeFileSync(output, JSON.stringify(payload, null, 2) + '\n');
  console.log('\nwrote ' + output);
  for (const entry of identity) console.log(entry.class.padEnd(13) + entry.a + ' / ' + entry.b + ' = ' + entry.probability + ' (log-odds ' + entry.logOdds.toFixed(3) + ')');

  if (overlap) throw new Error('The positives and negatives overlap: highest negative ' + highestNegative.toFixed(4) + ' >= lowest positive ' + lowestPositive.toFixed(4) + '. No κ separates them.');
  if (kappa !== LIBRARY_BARS.kappa) throw new Error('The measured κ ' + String(kappa) + ' disagrees with LIBRARY_BARS.kappa ' + LIBRARY_BARS.kappa + '; update server/decisions.ts.');
} finally {
  child.kill();
}
