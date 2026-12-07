# Operator surface runtime: Phase 1 design

Status: accepted for Phase 1, 2026-12-05. Parent: [One surface for every operator job](universal-operator-surface.md), [ADR 0009](adr/0009-one-surface-for-every-operator-job.md). Contract: [`surface/src/contracts/`](../surface/src/contracts/).

Phase 1 runs eight library jobs end to end in the new surface: T02, T08, M01 and E03 (screen), and T01, A04, M04 and M08 (investigate, the last two then screen). Each runs against a synthetic tenant, from the operator's request to its done-when state, with no generative call deciding a row or a cause.

## The route

- `POST /api/jobs` takes a JSON body: `{request, material, libraryJob?}`. The material is attached files and pasted text, as `/api/work` takes them. The route answers with NDJSON, one operation per line. Every line is validated against `Op` before it is written. A line that fails validation ends the job as `failed`, naming the operation; it is never written half-checked.
- The first operation is `job.framed`, then `program.set`. Stages run in order. The last operation is always `job.ended`.
- `POST /api/jobs/answer` carries the operator's answers while a job runs: `program.confirmed`, `criteria.confirmed`, `gate.answered`, and a stop. The job's capability is sent in a header, as `/api/work/amend` does today. The harness writes each accepted answer into the stream as an `operator` operation, so the stream stays the complete record.
- `live.mjs` loads the runtime from `surface/server/` with a dynamic import on the first `/api/jobs` request, so today's workspace keeps working without the surface installed. It serves the built surface at `/surface/` from its own origin, so the existing Host and Origin checks apply unchanged.

## How a job runs

1. **Frame.** Intake reads the request and material into a `JobFrame`. Parsers read the attached tables. The library match is a decision: the local reranker scores the request against every library job's **title, trigger and work** (its `workText`; the done-when is not part of the document). A match needs a probability of at least τ and a margin of at least δ over the runner-up **in log-odds**; the top match must also be rank 1. τ, δ and κ are set from the measured scores (`surface/scripts/measure-bars.ts`, recorded in `surface/test/fixtures/measurements/reranker.json`) and re-checked by a test. A match brings the job's design-partner criteria. Intake has three outcomes:
   - **Run.** The top job clears τ and δ: it is the decision model's choice and `program.set` says so.
   - **Ask.** The top job misses a bar but its probability is at least κ: the route answers **300** with an `IntakeChoice` (`surface/src/contracts/intake.ts`) naming the request, why intake asks with the scores, and the top job plus every other job within δ of it, at most three, best first. The composer shows a choice card and no job starts. The re-post is `{request, material, libraryJob, chosenFrom}`, where `chosenFrom` lists the candidates' ids exactly as offered; the runtime runs the match again (the reranker is deterministic), checks that it would still ask and that `chosenFrom` equals its candidates and holds `libraryJob` (otherwise 409), and frames and runs the chosen job. `program.set`'s reason says the operator chose it and names the jobs the model could not separate, with their scores.
   - **Refuse.** The top job is below κ: the job ends `refused` with the three nearest library jobs named, their titles and their scores.
   - **κ, measured.** κ must sit above the highest top probability among the requests the library does not cover (the negatives) and at or below the lowest among the built scenarios' own requests (the positives), so every positive runs or asks with its own job and every negative is refused. `measure-bars.ts` measures both sets, sets κ to the midpoint of the two numbers rounded down to two decimals, and writes the table. Measured: highest negative 0.3961, lowest positive 0.4674, κ = **0.43**.
   - `libraryJob` without `chosenFrom` stays the operator's own choice, as before. Phase 1 adds no proposal path; that comes with Phase 4.
   - **Why log-odds.** The reranker's probabilities saturate: a request's correct job and a near-duplicate both score above 0.99, so a probability margin cannot separate them. In log-odds (`logit(p) = ln(p / (1 - p))`, `p` clamped to `[1e-6, 1 - 1e-6]`) the near-duplicates are about 2.4 (T02), 2.8 (E03) and 3.0 (M04); the other five are larger. δ = 1.0 requires the top job's odds to be at least e (about 2.7) times the runner-up's.
   - **What δ cannot catch.** A confidently wrong match. Under the older title + trigger + done-when document A04 was rank 1 behind T06 by about 3.7 in log-odds *the wrong way*; δ cannot see that, which is why the match also requires rank 1 and the measurement records rank. The document correction (title + trigger + work) fixed A04's ranking.
   - The reranker is asked for **all** library documents, not a top-8 subset, so the runner-up and the three nearest come from the whole library.
2. **Program.** The matched library job's stages become the program, with the stage configuration below. `program.set` is by `decision` when intake matched the job, naming the model, the job, its score, its log-odds margin and the runner-up; when the operator chose from an ask, or a request names `libraryJob` outright, the choice is the operator's and `program.set` is by `code`; after an ask, the reason names the choice and the jobs the model could not separate, with their scores.
3. **Stages.** Each stage runs its engine, emits its regions and results, then checks its own criteria. `criterion.checked` comes from code; `operator-attests` waits for the operator's answer.
4. **Amendments.** An engine may add stages only from the library: M04 and M08 add a screen after the investigation. The amendment is by `decision`, or by `code` when the rule is fixed.
5. **End.** `job.ended` is `done` only when every criterion is met. A failed check, a refusal or a stop by the operator ends the job in that named state, and the partial work stays on the canvas.

## Who does what

| Work | Done by | Phase 1 implementation |
| --- | --- | --- |
| Parse tables and dates from material and records | code (parsers) | `work-object.mjs` table parser; ISO and US date parsing |
| Match a request to a library job | decision | Qwen3-Reranker-0.6B in `live.mjs` (`rerank`); title + trigger + work, τ a probability, δ a log-odds margin, rank 1 required |
| Exact joins: domain, ID, email, owner, flags | code | `surface/server/engines/` |
| Whether two names are the same company, when no exact key settles it | code settles *same*; the model may only rule *different* | "Same company" is code's alone: an exact key, or names identical after normalization. The reranker may conclude only *different*, below the lower bar (0.5); everything above it is *can't check*, with both records named. Measured: identical names 0.9996–0.9999, a shared leading word 0.9763–0.9974, unrelated names 0.0008–0.8855 — so the model cannot separate "same" from "similar" near the top, and only rules a pair out when it is sure. |
| Disposition of each row | code, from the stage policy and the check results | no model |
| Reason for each row | code, assembled from the checks that decided it | no model |
| First divergence on a timeline | code, comparing the expected path with the recorded one | a decision only when two events could both be first |
| Explanation and hand-off text | generation (Qwen3-4B-Instruct-2507), with cites | `narrative.delta`; the boundary check fails the run if generation sets anything else |

Jev can replace the reranker for any decision above once it is configured for the harness; the producer names the model either way. Phase 1 runs locally and adds no spend.

## Stage configuration

A library stage for a Phase 1 job carries a typed configuration authored from the design partner's "Work and evidence".

- **Screen policy.** The candidate source (the attached list, or a tenant report). The identity keys in order: exact keys such as domain, record ID and email, then the fields that may only support a decided match, such as name and location. The checks in order, each with the disposition it gives: for example *customer → withhold*, *open implementation → hold*, *open opportunity → hold*, *do-not-contact → exclude*, *touched in the last N days → hold*, *owner departed → reassign*. The disposition when no check fires (*send*, *workable*), and *can't check* for an identity left unresolved. The canvas shows the policy before the first row, so the operator sees what will be checked.
- **Investigate trace.** The subject (records, an ID, a cohort), the sources to read, and the expected path: the steps a correct record goes through, such as created → routed → owned → touched. The timeline is the recorded path. The first divergence is the first step where the recorded path leaves the expected one.

## The synthetic tenant

The Phase 1 fixtures live in one synthetic GTM tenant: accounts with domains, parents, billing and plant locations; users with region, queue and departure; opportunities; contacts and do-not-contact flags; suppression lists; sequences and enrollments; leads; activities from Salesforce, Outreach, marketing automation, webinars and the sequencer; field history; routing rules; and the identity map and transformation log one event takes into the CRM. It is generated deterministically from a seed, and every read is scoped to a tenant ID.

Each Phase 1 job has a scenario in this tenant: the material the operator attaches, the request, and the **ground truth** derived from how the scenario was built. For a screen, that is every row's expected disposition and the records that decide it. For an investigation, it is the expected first divergence and the records it cites. The acceptance test checks the run's outcome against the ground truth as well as the done-when criteria, because a run can reconcile and still be wrong.

The tenant is served beside the existing CRM sandbox ([ADR 0006](adr/0006-test-private-reads-with-a-local-crm.md)). It is read-only in Phase 1; Phase 2 adds gated writes.

## Acceptance

For each of T02, T08, M01, E03, T01, A04, M04 and M08, a test starts a fresh `live.mjs` on its own port with the local models. It opens a fresh browser at `/surface/`, types the scenario's request, attaches its material and runs the job. The test passes only when all of these hold:

- the job ends `done` with every criterion met;
- every disposition and every divergence equals the ground truth;
- `checkStream` finds no violation and `classifyRun` reports *decision-led*;
- the ADR 0008 motion checks pass, including reduced motion;
- the browser shows no console error.

A job that ends stopped, refused, failed or with an unmet criterion fails the phase and gets an owner and a fix.
