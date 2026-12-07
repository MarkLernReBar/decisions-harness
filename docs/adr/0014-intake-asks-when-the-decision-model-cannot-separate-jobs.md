# Ask the operator when the decision model cannot separate the jobs

Status: accepted, 2026-12-06, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). Specification: [Operator surface runtime](../operator-surface-runtime.md#how-a-job-runs). Contract: [`surface/src/contracts/intake.ts`](../../surface/src/contracts/intake.ts).

## Context

Intake matches a typed request to one of the library jobs with the local Qwen3-Reranker-0.6B, and runs the top job only when it clears two bars: τ = 0.5 on its probability and δ = 1.0 on its log-odds margin over the runner-up. Otherwise the job ends `refused`, naming the three nearest jobs. The bars were set from the eight Phase 1 requests.

Measuring every built scenario's own request against the whole library (47 requests: the 27 jobs in main and the 20 a batch has built, logged in `work/probe-intake-*.log`) shows three refusals, each for a different reason:

- **T05.** Its own job ranks first at 0.9802, but M08 is at 0.9507: a margin of 0.945 in log-odds, under δ. The Phase 2 browser check hit this five times out of five.
- **E06.** Its own job ranks first with a margin of 8.376, but at 0.4674, under τ.
- **E13.** E02 and E13 both score 0.9999; the scores saturate, and E02 ranks first by 0.43 in log-odds. No setting of τ and δ runs E13.

The plan says a job that ends refused fails its phase. A person typing a request knows what they asked for; the model only fails to separate the nearest jobs. The refusals were not a rejection of the request — they were the model saying it could not tell.

## Decision

When the decision model cannot tell the jobs apart, the person who asked can. Intake has three outcomes:

1. **Run.** The top job clears τ and δ. Unchanged: the decision model chose it, and `program.set` says so.
2. **Ask.** The top job misses a bar but its probability is at least κ, a new measured bar. `POST /api/jobs` answers **300** with an `IntakeChoice` and starts no stream and no job. The operator chooses among the candidates:
   - the top job;
   - every other job whose log-odds is within δ of the top job's (the jobs the model cannot separate from it);
   - at most three, best first.

   The re-post is `{request, material, libraryJob, chosenFrom}`, where `chosenFrom` lists the candidates' ids exactly as offered. The runtime runs the match again — the reranker is deterministic — and checks that it would still ask, and that `chosenFrom` equals its candidates and holds `libraryJob`; otherwise it answers 409 with the reason, and no job starts. A valid re-post frames and runs the job. The operator chose it, and only code or a decision may write `program.set`, so it is by `code`, as for a request that names its job. Its reason names the operator's choice and the jobs the model could not separate, with their scores:

   > The operator chose library job E13 — "Stop paying for enrichment that earns nothing" — among the jobs the decision model could not separate: E13 (0.9999), E02 (0.9999).

3. **Refuse.** The top job is below κ, so nothing in the library is near: today's refusal, `job.framed` then `job.ended` refused with the nearest three.

`libraryJob` without `chosenFrom` stays the operator's own choice, as today. The stream contract (`src/contracts/stream.ts`, `boundary.ts`) does not change.

### κ, measured

`surface/scripts/measure-bars.ts` measures two sets:

- **Positives:** every built scenario's own request (every scenario in the tenant). Each must run its own job, or ask with its own job among the candidates; it must never run another job and never be refused.
- **Negatives:** twelve requests the library does not cover, written as an operator of this surface might type them — plainly outside GTM operations (booking travel, summarizing a board deck, ordering laptops, writing a job posting, booking a booth) and near misses (a one-record edit, or a question about a single number). Each must be refused.

The measured gap:

| set | number | top probability |
| --- | --- | --- |
| highest negative | "Delete the duplicate task for Jordan at Northwind." → A03 | 0.3961 |
| lowest positive | E06's own request | 0.4674 |

**κ = 0.43**, the midpoint of the two numbers rounded down to two decimals (the rule the script states and repeats). No setting of τ and δ can run E13, and κ does not try to: E13's request asks, and the operator chooses E13 from `[E02, E13]`. τ and δ stay as they are — the measurement shows no positive that would run another job.

## Consequences

- A request the reranker cannot settle now reaches the person who made it instead of ending refused. T05 and E06 run after one choice; E13 can be chosen although the model ranked E02 first.
- A request genuinely outside the library still refuses: all twelve negatives score below κ.
- The surface gains a choice card (request, reason with the scores, one button per candidate with its title and trigger, "None of these") that follows [ADR 0008](0008-live-ledger-motion.md) — an opacity fade under reduced motion, keyboard-reachable buttons, no horizontal overflow at 390 px in dark mode. "None of these" starts nothing and returns the request and its files to the composer.
- The re-post is held to the choice that was offered: a choice outside the candidates, a `chosenFrom` that differs from them, or a request the model would now run on its own is a 409, and no job starts.
- `measure-bars.ts` becomes the re-derivation of all three bars, and `test/decisions.test.ts` holds the measurement to them: every positive settled, every negative refused, κ between the two sets and equal to the bar in `server/decisions.ts`.
- A change to the library or the match document forces a re-measure; the script fails when the measured κ disagrees with `LIBRARY_BARS.kappa`.

## Alternatives

- **Lower τ and δ.** Rejected. Running T05 needs δ below 0.945, and running E06 needs τ below 0.4674. Lower bars run whatever ranks first and ask no one, so a request whose own job ranks a close second runs the wrong job. No setting runs E13 at all: E02 ranks first at the same saturated 0.9999. The bars separate the built positives; they cannot separate a saturated near-duplicate.
- **Add the material's titles to the query.** Rejected by measurement: it made the match worse, not better. A04 dropped to rank 1 behind A15 (margin −0.027) and T05 to rank 2 behind A15 and M08 (margin −0.779), so the query carries more of the wrong signal. The document stays title + trigger + work, and the query stays the request.
