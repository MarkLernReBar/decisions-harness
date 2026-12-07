// The decision model the harness consults for the two questions code cannot settle: which
// library job a request is, and whether two records name the same company
// (docs/operator-surface-runtime.md, "Who does what").
//
// The model is the local Qwen3-Reranker-0.6B behind llama.cpp's rerank endpoint. A reranker
// returns a relevance score, not a probability; the bars below are set from measured scores on
// the Phase 1 fixtures, and a score between the bars is *can't check*, never a disposition.
import type {LibraryJob} from '../src/contracts/library.ts';

export const RERANKER_MODEL = 'Qwen3-Reranker-0.6B';

export interface Ranked {
  id: string;
  score: number;
}

export interface Decision {
  probability: number;
  model: string;
}

// The part of a model call a decision needs. prototype/live.mjs supplies it from the local
// llama.cpp server; a test supplies a stub.
export interface RerankCall {
  // topN asks the reranker for that many results; the library match asks for all of them, so
  // the runner-up and the three nearest come from the whole library rather than its top 8.
  rerank(input: {query: string; documents: readonly string[]; topN?: number}, signal?: AbortSignal): Promise<readonly {index: number; score: number}[]>;
}

export interface DecisionModel {
  /**
   * The probability that `proposition` holds given `evidence`, on 0..1. The local reranker
   * scores the proposition as a query against the evidence as a passage.
   */
  probability(proposition: string, evidence: string, signal?: AbortSignal): Promise<Decision>;
  /** Rank candidates for a query, highest first. Used to match a request to the library. */
  rank(query: string, candidates: readonly {id: string; text: string}[], signal?: AbortSignal): Promise<Ranked[]>;
}

export function rerankerModel(call: RerankCall): DecisionModel {
  const score = async (query: string, documents: readonly string[], topN: number | undefined, signal?: AbortSignal): Promise<readonly {index: number; score: number}[]> => {
    const results = await call.rerank({query, documents, ...(topN === undefined ? {} : {topN})}, signal);
    if (!Array.isArray(results)) throw new Error('The decision model returned no ranking.');
    return results;
  };
  return {
    async probability(proposition, evidence, signal) {
      const results = await score(proposition, [evidence], 1, signal);
      const first = results.find((result) => result.index === 0);
      if (!first || typeof first.score !== 'number') throw new Error('The decision model returned no score for the proposition.');
      return {probability: clamp(first.score), model: RERANKER_MODEL};
    },
    async rank(query, candidates, signal) {
      if (!candidates.length) return [];
      const results = await score(query, candidates.map((candidate) => candidate.text), candidates.length, signal);
      return results
        .map((result) => ({id: candidates[result.index]?.id ?? '', score: clamp(result.score)}))
        .filter((entry) => entry.id !== '')
        .sort((a, b) => b.score - a.score);
    },
  };
}

const clamp = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

// --------------------------------------------------------------------------- library match

// τ and δ: the top job must score at least τ (a probability) and beat the runner-up by at least
// δ *in log-odds*. Measured on the eight Phase 1 requests with the title + trigger + work
// document, re-derivable with scripts/measure-bars.ts and recorded in
// test/fixtures/measurements/reranker.json.
//
// The margin is in log-odds because the reranker's probabilities saturate: the right job and a
// near-duplicate both score above 0.99, so a probability margin cannot separate them. In
// log-odds (logit(p) = ln(p / (1 - p)), p clamped to [1e-6, 1 - 1e-6]) the near-duplicates are
// about 2.4 (T02), 2.8 (E03) and 3.0 (M04); the other five are larger. δ = 1.0 requires the top
// job's odds to be at least e (about 2.7) times the runner-up's.
//
// What δ cannot catch: a confidently wrong match. Under the older title + trigger + done-when
// document A04 was rank 1 behind T06 by about 3.7 in log-odds the wrong way; the document and
// the rank-1 requirement decide that, which is why the measurement records rank as well as
// margin.
// κ: when the top job clears neither τ nor δ, intake asks the operator instead of refusing,
// as long as the top job is at least near the library. κ was measured (scripts/measure-bars.ts)
// between the highest top probability among the negative requests and the lowest among the
// built scenarios' own requests.
export const LIBRARY_BARS = {tau: 0.5, delta: 1.0, kappa: 0.43} as const;

// A reranker returns a probability; log-odds is what separates a saturated top. The clamp keeps
// the transform finite at 0 and 1.
export const logOdds = (probability: number): number => {
  const p = Math.min(1 - 1e-6, Math.max(1e-6, probability));
  return Math.log(p / (1 - p));
};

export interface LibraryMatch {
  jobId: string;
  score: number;
  logOdds: number;
  // The log-odds margin over the runner-up (the runner-up's own odds are e^margin times smaller).
  margin: number;
  runnerUp: {jobId: string; score: number; logOdds: number} | null;
  // Whether the match cleared both bars on its own.
  cleared: boolean;
}

// The document a job is matched on: its title, its trigger and its work, the words a sender
// would use. (docs/operator-surface-runtime.md, "How a job runs", step 1.)
export const libraryDocument = (job: LibraryJob): string =>
  [job.title, job.triggerText, job.workText].filter(Boolean).join('\n');

export async function matchLibrary(model: DecisionModel, request: string, library: readonly LibraryJob[], signal?: AbortSignal): Promise<LibraryMatch[]> {
  const ranked = await model.rank(request, library.map((job) => ({id: job.jobId, text: libraryDocument(job)})), signal);
  return ranked.map((entry, index) => {
    const runner = ranked[index + 1] ?? null;
    const own = logOdds(entry.score);
    const margin = runner ? own - logOdds(runner.score) : own;
    return {
      jobId: entry.id,
      score: entry.score,
      logOdds: own,
      margin,
      runnerUp: runner ? {jobId: runner.id, score: runner.score, logOdds: logOdds(runner.score)} : null,
      cleared: entry.score >= LIBRARY_BARS.tau && margin >= LIBRARY_BARS.delta,
    };
  });
}

// What intake decided from the match: run the top job (it cleared τ and δ), ask the operator
// (it did not clear both, but its probability is at least κ), or refuse (nothing is near).
export type LibraryOutcome = 'run' | 'ask' | 'refuse';

export function matchOutcome(match: LibraryMatch | undefined): LibraryOutcome {
  if (!match) return 'refuse';
  if (match.cleared) return 'run';
  return match.score >= LIBRARY_BARS.kappa ? 'ask' : 'refuse';
}

// The jobs the decision model cannot separate from the top match: the top itself, then every
// next job whose log-odds is within δ of the top's, at most three, best first. These are the
// candidates the operator chooses among when intake asks.
export function inseparable(matches: readonly LibraryMatch[]): readonly LibraryMatch[] {
  const top = matches[0];
  if (!top) return [];
  const out: LibraryMatch[] = [top];
  for (const match of matches.slice(1)) {
    if (out.length >= 3) break;
    if (top.logOdds - match.logOdds <= LIBRARY_BARS.delta) out.push(match);
  }
  return out;
}

// ------------------------------------------------------------------------ company identity

// The identity bar. Measured on the Phase 1 near-name pairs, one name scored against the other
// (the form sameCompany uses), re-derivable with scripts/measure-bars.ts:
//
//   identical names          0.9996 – 0.9999   (Cedarline Fabrication, Bellhaven Plant)
//   shared leading word      0.9763 – 0.9974   (Meridianvale Works/Group, Ironbrook Works/Holdings,
//                                               Tollbrook Works/Fabrication, Ravenswood Group/Fabrication)
//   unrelated names          0.0008 – 0.8855   (Quartzridge/Quarrystone, Netherford/Northgrove,
//                                               Kestrelford/Kestrel Robotics)
//
// The identical-name band (0.9996) sits 0.0022 above the top of the shared-word band (0.9974),
// so no threshold in between separates "same" from "similar": at 0.9992 a shared-word pair
// settles to the account and takes its disposition. This reranker therefore concludes only
// *different*, and only below the lower bar; everything above it is can't check, with both
// records named. "Same company" is concluded by code alone: an exact key, or names identical
// after normalization. The lower bar is wide on purpose — unrelated names reach 0.8855, so the
// model only ever rules a pair out when it is sure they are not the same.
export const IDENTITY_BARS = {lower: 0.5} as const;

// --------------------------------------------------------------------------- claims check

// The claims check (ADR 0013, round 2): every sentence of a draft is held as a claim, and the
// decision model reads only whether the facts it cites support it. The claim/non-claim question
// was dropped: measured with the local Qwen3-Reranker-0.6B, it does not separate a claim from a
// question or an instruction (claims 0.0001–0.0001, non-claims 0.0001–0.0002).
//
// Measured on the Phase 4 fixtures, re-derivable with scripts/measure-claims.ts and recorded in
// test/fixtures/measurements/claims.json. Proposition = the sentence, evidence = the facts it
// cites, in DecisionModel.probability's shape:
//   supporting facts            0.9933 – 1.0000
//   a fact about something else 0.0009
// A score between the bars is *can't check*, never a verdict: the sentence is rewritten or
// withheld, never decided by default.
export const CLAIMS_BARS = {lower: 0.1, upper: 0.9} as const;

const verdict = (score: number, bars: {lower: number; upper: number}): boolean | undefined =>
  score >= bars.upper ? true : score <= bars.lower ? false : undefined;

export interface ClaimsDecision {
  // Whether the facts the sentence cites support it; undefined when it cites none, or when the
  // score is between the bars (can't check).
  supported: boolean | undefined;
  supportScore: number;
  model: string;
}

/**
 * Read one sentence of a draft: whether the facts it cites support it. `facts` is the text of
 * the facts the sentence cites, joined; empty when it cites none, in which case nothing supports
 * it. A score between the bars is *can't check*, never a verdict.
 */
export async function checkClaim(model: DecisionModel, sentence: string, facts: string, signal?: AbortSignal): Promise<ClaimsDecision> {
  if (!facts.trim()) return {supported: undefined, supportScore: 0, model: RERANKER_MODEL};
  const support = await model.probability(sentence, facts, signal);
  return {supported: verdict(support.probability, CLAIMS_BARS), supportScore: support.probability, model: support.model};
}

// ------------------------------------------------------------------ reading an answer

// A teaching answer read from the records: the class a later case was answered with, read from
// the reply text. The reranker ranks the reply against the definition's class labels; the top
// label is the answer only when it clears the top bar and beats the runner-up by the margin bar
// in log-odds, the way the library match does. Measured on the Phase 4 fixtures, re-derivable
// with scripts/measure-answers.ts and recorded in test/fixtures/measurements/answers.json:
//   a reply that names a branch  top 0.9994–0.9999, margin 0.62–2.77 in log-odds
//   a reply that answers neither top 0.0268–0.0914, margin 0.07–0.15
// Between the bars is *can't check*, and the stage stops with its reason.
export const ANSWER_BARS = {top: 0.5, margin: 0.5} as const;

export interface AnswerDecision {
  // The class the reply names, or undefined when the model cannot settle it.
  classId: string | undefined;
  score: number;
  margin: number;
  model: string;
}

/**
 * Read a class from a reply's words against a definition's class labels. The top label's score
 * must clear `top` and beat the runner-up by `margin` in log-odds; otherwise no class is settled.
 */
export async function readClassFromReply(model: DecisionModel, reply: string, classes: readonly {classId: string; label: string}[], signal?: AbortSignal): Promise<AnswerDecision> {
  const ranked = await model.rank(reply, classes.map((entry) => ({id: entry.classId, text: entry.label})), signal);
  const top = ranked[0];
  const runner = ranked[1];
  const margin = top && runner ? logOdds(top.score) - logOdds(runner.score) : top ? logOdds(top.score) : 0;
  const settled = top !== undefined && top.score >= ANSWER_BARS.top && margin >= ANSWER_BARS.margin;
  return {classId: settled ? top!.id : undefined, score: top?.score ?? 0, margin, model: RERANKER_MODEL};
}

// The model never says 'same' (see IDENTITY_BARS): the engine settles identity by code, and a
// 'same' verdict is kept only so the type can express what code may conclude.
export type IdentityVerdict = 'same' | 'different' | "can't check";

export interface IdentityDecision {
  verdict: IdentityVerdict;
  score: number;
  model: string;
}

/**
 * Whether a list entry and an account on file are the same company.
 *
 * A whole-sentence proposition scored against a whole record saturates: measured 0.9996–1.0000
 * for every pair, same or different, so it cannot settle identity. A city in the comparison
 * also pushes a shared-name pair above the bar (Meridianvale Works/Group scored 0.9995 with
 * "in Toledo" on both, 0.9943 without). The reranker does separate the two *names*, which is
 * the comparison here; the policy declares a separate check for a corroborating location.
 */
export async function sameCompany(model: DecisionModel, candidateName: string, accountName: string, signal?: AbortSignal): Promise<IdentityDecision> {
  const decision = await model.probability(candidateName, accountName, signal);
  // Only 'different' is concluded, and only below the lower bar.
  const verdict: IdentityVerdict = decision.probability <= IDENTITY_BARS.lower ? 'different' : "can't check";
  return {verdict, score: decision.probability, model: decision.model};
}
