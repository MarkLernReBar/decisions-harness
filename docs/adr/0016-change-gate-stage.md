# A change policy names the stage that requests its gate

Status: accepted, 2026-12-06, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). Plan: [universal operator surface](../universal-operator-surface.md). Builds on [ADR 0011](0011-check-changes-from-the-values-read.md) (the gate, the write and the readback) and [ADR 0010](0010-state-what-a-check-proves.md) (a claim about a person is a hand-off and an attestation). Contract: `surface/src/contracts/stage-config.ts` (`gate` on the change policy). Settles finding 1 of the batch D1 review.

## Context

A change policy sat on one stage, and that stage built the plan, requested the gate, waited, wrote and ran its own criteria afterwards. Only the readback could be placed in a later stage.

T10 ("Retire a dashboard or report safely") puts the retirement behind the users being told. Its library program has two stages:
- s1 "Map dependencies and classify each asset", with c1 (the hand-off) and c2 (the operator attests that users know);
- s2 "Retire at the gate after the user handoff", with c3 (exact action approved), preview-replay-agree, readback-matches and controls-unchanged.

The config had to put the policy on s1, so the gate and the write ran inside s1, before c1 and c2 settled. The recorded stream showed `gate.requested`, `write.applied`, then `handoff.prepared` and the c2 attestation. An operator answering "no" to c2 ended the job `failed` with the report already retired. No gate decision depended on c1 or c2, and `checkStream` found nothing wrong, because it holds the order of the ops, not which stage the library meant the gate for.

## Decision

1. **The change policy may name its gate stage.** `gate` is an optional stage id on the policy, beside `readback`. It defaults to the stage the policy sits on, so a policy without it behaves as before: the same ops in the same order. The contract holds the order: the policy's stage, then the gate stage, then the readback stage, each at or after the one before, and the gate stage is a change stage of the same job. T10 sets `gate: "s2"`; its readback stays `s2`.
2. **Two stages share one change.**
   - The policy's stage builds the plan from the records and opens the tables the operator reads, one `rows.resolved` per table. A policy whose gate is later names its first table region `<stage>-table`, so a hand-off part can name `region: "table"` and read it; a stage config may now hand over a table from a change stage.
   - The plan is held on the session as a typed field (`plannedChange`), never as a loose object.
   - The gate stage opens the write-set region, replays the plan on a copy, requests the gate, waits, and applies and writes `write.applied` for exactly that plan.
3. **The gate waits on the criteria before it.** Before the gate stage requests approval, every criterion settled in the stages from the policy's stage up to, but not including, the gate stage must be met. When one is not, the job stops there: no `gate.requested`, no write, and the reason names each unmet criterion and says that nothing was written. The gate stage's own criteria (the approval, the readback) can only be settled after the gate, so they are not part of the wait.
4. **The hand-off names the replacement by name.** T10's s1 table gains a Replacement column holding the replacement asset's name, read from the records, and c1's part hands that table over. Users are told "Pipeline by implementation (legacy) moves to Implementation dashboard", not a record id.

## Consequences

- T10's recorded stream changes: the hand-off and the attestation come first, and the gate and the write are in s2. A "no" on c2 ends the job `stopped` with the sandbox unchanged, where it ended `failed` with the report retired.
- Every other change job runs the same ops in the same order. Only the policy kinds that share `changeBase` accept `gate`; the carried-population kinds (T06, M10, A03, A02, M09, T16) keep their gate on their own stage.
- A job that wants a precondition before its gate now has a place to put it: the library's stage order, with the checks in the earlier stage. Nothing in the engine knows T10.
- The plan is built once, in the policy's stage, from the records at that time. The gate stage re-checks every `before` against the sandbox when it applies, so a plan that went stale between the stages is refused, and nothing is written.

## Alternatives considered

- **Settle named checks before the gate inside one stage.** The runtime would settle c1 and c2 inside s1, then request the gate in s1. This was rejected: the library places T10's gate in s2 and the s1 and s2 titles say so, so the stream would disagree with the program it claims to run, and every stage-bound check (`checks` per stage, `stage.ended`) would be answered from the wrong stage.
- **Move the policy to s2 and have s1 produce the hand-off's region.** The preview would then be built in s2 and s1 would hold no change policy, so the hand-off could only name a region that does not exist before the plan does. The split keeps the plan built once, where its tables are read.
- **Settle the criteria in the gate stage.** The gate stage would run c1 and c2 itself. This would move criteria out of the stage the library gives them.
