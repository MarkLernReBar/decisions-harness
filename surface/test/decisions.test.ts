// The decision model: the local reranker behind a probability and a ranking, with the bars set
// from measured scores (docs/operator-surface-runtime.md, "Who does what").
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {IDENTITY_BARS, LIBRARY_BARS, RERANKER_MODEL, libraryDocument, logOdds, matchLibrary, rerankerModel, sameCompany, type RerankCall} from '../server/decisions.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {readFileSync} from 'node:fs';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

// The recorded measurement (scripts/measure-bars.ts). The bars are checked against it, not
// against literals: a bar that does not separate the recorded classes, a scenario whose own job
// is not settled (run or asked about), or a negative that is not refused fails here.
interface Measurement {
  model: string;
  measuredAt: string;
  document: string;
  libraryBars: {tau: number; delta: number; kappa: number};
  identityBars: {lower: number};
  identityPairs: {class: string; a: string; b: string; probability: number; logOdds: number}[];
  kappaRule: string;
  kappa: number;
  highestNegative: number;
  lowestPositive: number;
  overlap: boolean;
  positives: {jobId: string; request: string; top: {jobId: string; title: string; score: number; logOdds: number}; own: {jobId: string; rank: number; probability: number; logOdds: number; margin: number; cleared: boolean; runnerUp: {jobId: string; score: number; logOdds: number} | null}; outcome: string; candidates: {jobId: string; score: number}[]}[];
  negatives: {request: string; reason: string; top: {jobId: string; score: number; logOdds: number}}[];
}
const measured: Measurement = JSON.parse(readFileSync(new URL('./fixtures/measurements/reranker.json', import.meta.url), 'utf8'));

// A rerank call that answers by position: the first document scores what the test says.
const fixed = (score: (index: number) => number): RerankCall => ({
  async rerank({documents}) {
    return documents.map((_, index) => ({index, score: score(index)}));
  },
});

describe('the decision model', () => {
  test('probability returns the model\'s score for the evidence, clamped to 0..1', async () => {
    const model = rerankerModel(fixed(() => 1.4));
    const decision = await model.probability('The two records are the same company.', 'Meridianvale Works');
    assert.equal(decision.probability, 1);
    assert.equal(decision.model, RERANKER_MODEL);
    const low = await rerankerModel(fixed(() => -0.2)).probability('x', 'y');
    assert.equal(low.probability, 0);
  });

  test('rank orders candidates by score and drops an empty list', async () => {
    const model = rerankerModel(fixed((index) => [0.2, 0.9, 0.5][index] ?? 0));
    const ranked = await model.rank('request', [{id: 'a', text: 'A'}, {id: 'b', text: 'B'}, {id: 'c', text: 'C'}]);
    assert.deepEqual(ranked.map((entry) => entry.id), ['b', 'c', 'a']);
    assert.deepEqual(await model.rank('request', []), []);
  });

  test('the measured margin is log-odds, and matchLibrary applies the bars to it', async () => {
    // A stub that returns the recorded scores in the recorded order, so matchLibrary's own
    // arithmetic is exercised on real measurements.
    const order = ['T02', 'E04', 'M04'];
    const scores = [0.9995, 0.9947, 0.8234];
    const model = rerankerModel({async rerank({documents}) {
      return documents.map((text, index) => ({index, score: /Screen a list before outreach/.test(text) ? scores[0]! : /Audit high-confidence matches/.test(text) ? scores[1]! : /Investigate missed first-touch targets/.test(text) ? scores[2]! : 0.1}));
    }});
    const matches = await matchLibrary(model, 'screen a list before outreach', library);
    assert.deepEqual(matches.slice(0, 3).map((match) => match.jobId), order);
    const own = matches[0]!;
    assert.equal(own.logOdds, logOdds(scores[0]!));
    assert.ok(Math.abs(own.margin - (logOdds(scores[0]!) - logOdds(scores[1]!))) < 1e-9);
    assert.equal(own.cleared, own.score >= LIBRARY_BARS.tau && own.margin >= LIBRARY_BARS.delta);
  });

  test('the recorded measurement separates the identity classes', () => {
    assert.equal(measured.model, RERANKER_MODEL);
    assert.deepEqual(measured.libraryBars, LIBRARY_BARS);
    assert.deepEqual(measured.identityBars, IDENTITY_BARS);
    // The document is the design's title + trigger + work, so a change to it forces a re-measure.
    const job = library.find((entry) => entry.jobId === 'T02')!;
    assert.equal(libraryDocument(job), [job.title, job.triggerText, job.workText].join('\n'));
    assert.ok(!libraryDocument(job).includes(job.doneWhenText), 'the done-when is not the work document');

    // The model never concludes 'same': the shared-word pairs sit above the lower bar (can't
    // check) and only unrelated pairs fall below it.
    for (const pair of measured.identityPairs) {
      if (pair.class === 'unrelated') assert.ok(pair.probability < IDENTITY_BARS.lower, pair.a + ' / ' + pair.b + ' is below the lower bar');
      else assert.ok(pair.probability >= IDENTITY_BARS.lower, pair.a + ' / ' + pair.b + ' is not ruled out');
      assert.ok(Math.abs(pair.logOdds - logOdds(pair.probability)) < 1e-9);
    }
  });

  test('every recorded scenario runs its own job or asks about it, and every negative is refused', () => {
    // Every built scenario's own request, every scenario in the tenant, not just the eight
    // Phase 1 ones. It must run its own job, or ask with its own job among the candidates; it
    // must never run another job and never be refused.
    assert.equal(measured.positives.length, tenant.scenarios.length);
    for (const positive of measured.positives) {
      assert.equal(positive.own.jobId, positive.jobId);
      assert.notEqual(positive.outcome, 'refuse', positive.jobId + ' is refused');
      if (positive.outcome === 'run') {
        assert.equal(positive.top.jobId, positive.jobId, positive.jobId + ' runs another job');
        assert.equal(positive.top.score, positive.own.probability);
        assert.equal(positive.top.logOdds, positive.own.logOdds);
        assert.ok(Math.abs(positive.own.logOdds - logOdds(positive.own.probability)) < 1e-9, positive.jobId + ' log-odds');
        assert.ok(positive.top.score >= LIBRARY_BARS.tau, positive.jobId + ' clears τ');
        assert.ok(positive.own.margin >= LIBRARY_BARS.delta, positive.jobId + ' clears δ (' + positive.own.margin.toFixed(3) + ')');
        if (positive.own.runnerUp) assert.ok(Math.abs(positive.own.margin - (logOdds(positive.own.probability) - logOdds(positive.own.runnerUp.score))) < 1e-9, positive.jobId + ' margin is log-odds');
      } else {
        assert.equal(positive.outcome, 'ask', positive.jobId + ' outcome ' + positive.outcome);
        assert.ok(positive.top.score >= LIBRARY_BARS.kappa, positive.jobId + ' asks below κ');
        assert.ok(positive.candidates.length >= 1 && positive.candidates.length <= 3, positive.jobId + ' candidates');
        assert.ok(positive.candidates.some((candidate) => candidate.jobId === positive.jobId), positive.jobId + ' is not among its own candidates');
      }
    }

    // Every negative is refused: its top probability is below κ.
    assert.ok(measured.negatives.length >= 10, 'the measurement records the negatives');
    for (const negative of measured.negatives) {
      assert.ok(negative.reason.length > 0, negative.request + ' says why the library does not cover it');
      assert.ok(negative.top.score < measured.kappa, negative.request + ' (p=' + negative.top.score + ') is not refused');
    }

    // κ is measured, lies between the two sets, and is the bar the runtime applies.
    assert.equal(measured.overlap, false, 'the positive and negative sets overlap');
    assert.equal(measured.kappa, LIBRARY_BARS.kappa, 'the measured κ is the bar in server/decisions.ts');
    assert.ok(measured.kappa > measured.highestNegative, 'κ is above the highest negative');
    assert.ok(measured.kappa <= measured.lowestPositive, 'κ is at or below the lowest positive');
  });

  test('the library document carries the partner\'s words, and the score clears the bars', async () => {
    const job = library.find((entry) => entry.jobId === 'T01')!;
    assert.match(libraryDocument(job), /collision between account owners/i);
    assert.match(libraryDocument(job), /Two reps contact the same company/i);
    const model = rerankerModel({async rerank({documents}) {
      return documents.map((text, index) => ({index, score: /collision between account owners/.test(text) ? 0.9997 : 0.1}));
    }});
    const matches = await matchLibrary(model, 'two reps on the same company', library);
    assert.equal(matches[0]!.jobId, 'T01');
    assert.equal(matches[0]!.cleared, true);
  });

  test('the model rules a pair out below the lower bar and never settles it as the same', async () => {
    assert.deepEqual(IDENTITY_BARS, {lower: 0.5});
    const different = await sameCompany(rerankerModel(fixed(() => 0.0028)), 'Quartzridge Instruments', 'Quarrystone Mining');
    assert.equal(different.verdict, 'different');
    // A shared leading word is can't check; so is an identical name (code settles that, not the
    // model) — the model never says 'same'.
    for (const score of [0.9943, 0.9996]) {
      const band = await sameCompany(rerankerModel(fixed(() => score)), 'Meridianvale Works', 'Meridianvale Group');
      assert.equal(band.verdict, "can't check", 'score ' + score);
      assert.equal(band.score, score);
    }
  });
});
