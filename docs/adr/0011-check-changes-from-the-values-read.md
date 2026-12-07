# Check a change from the values it read

Status: accepted, 2026-12-05, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). It opens Phase 2: change, with gated writes to the local CRM sandbox. Specification: [Stream contract](../universal-operator-surface.md#stream-contract).

## Context

Phase 2's acceptance has four parts: "preview and replay agree, the sandbox readback matches the write set, controls keep their values, and no write passes without approval of the exact action". The Phase 0 contract carried a gate's write set, its replay result and its readback. However, the checker trusted their booleans:

- `replay.agrees` met `preview-replay-agree`;
- `readback.matches` met `readback-matches`;
- nothing corroborated `controls-unchanged` ("values outside the write set are unchanged"). Code could check it met with nothing in the stream behind it;
- an approval was bound to the action's digest, but nothing checked that the write applied was the whole approved write set;
- a write set could write one place twice, or "change" a value to itself.

The library had two change criteria that no run could meet honestly:

- **T05.c2** claimed "the first live week's destination readback". A write is read back the moment it lands. A week that has not happened cannot be.
- **A15.c2** checked the unaffected siblings at the replay stage, before the write existed.

## Decision

- **A replay and a readback carry what they read.**
  - `read` holds the value at every place the write set writes and at every control.
  - `changed` lists every place that the destination's own change log shows was changed. It must show at least the writes themselves: a log that omits a write the stream applied is no evidence of what else changed.
  - A place is one field of one record, named the same way in writes, controls and values.
  - Both fields are optional, so earlier streams still parse. A change criterion is met only from them.
  - One break: a difference now names its `object` (review L2), so a difference in the older shape no longer parses. No recorded stream carried one: every gate recorded so far is the sample's, whose differences are empty.
- **A gate declares its controls before the approval.** `controls` lists values outside the write set that the write must leave as they are: another field of a written record, or a sibling record. Each control carries its value before and why it is a control. Code picks the controls from the records. A control is never a written place.
- **The checker compares the values; it does not trust the booleans.**
  - **`preview-replay-agree`** holds when the replay read every write's new value, changed nothing outside the write set, and left each declared control as it was.
  - **`readback-matches`** holds when the readback read every write's new value.
  - **`controls-unchanged`** holds when the gate declared controls, the readback read each one unchanged, and the change log shows nothing changed outside the write set. These are two instruments with complementary blind spots:
    - a control catches a change the log missed, such as a trigger that writes without logging;
    - the log catches a change that no control covered.
  - **A contradicted claim is flagged** at its operation (`contradicted-by-stream`): a replay's `agrees` or a readback's `matches` that its own values contradict.
  - **The write applied is the approved write set, whole.** `write.applied.applied` must equal the write set's size; otherwise the rule is `unbound-write`.
  - **A write is read back once.** A second `readback.checked` at a gate is a `duplicate-definition`, and the first readback stands. A clean readback cannot replace one that found the write had not landed.
  - **The counts are borne out.** A readback's `checked` is the number of writes it read. A replay's `replayed` is at least the number of records its preview writes to. Either claim that its values contradict is flagged at its op.
  - **A difference names its place,** `object` included, as a write, a control and a value do. The checker decides from `read`; `differences` are what a person reads.
- **A write set writes each place once and changes it.**
- **A write set can be handed over whole.** A hand-off part may name the `write-set` its change stage previews, as A05 prepares what will change for the owner. The region holds the previewed writes once its stage's gate asks for approval, and not before.
- **A ledger's slots are places.** Each index appears once and is within the total. This closes the canvas review's N2: two slots at one index gave two rows one place.
- **The digest is not recomputed by the checker.** Comparing the readback's values with the write set catches a write that differs from what was approved, at every written place. Recomputing the hash would bind the same thing a second way and add hashing to the client-side contract.
  - **The residual:** an approval binds the digest the gate shows, and nothing in the stream proves that the digest describes the preview. So the runtime computes the digest from the write set and checks it again before it applies. Its tests hold that, not the checker.
- **The way back can be writes.** A gate that writes records may carry `wayBackWrites` beside the prose `wayBack`: every write of the preview undone at its own place, from its value after back to its value before, and nothing else. The schema refuses any other set. The runtime emits it on every record write, so the operator sees the recovery path value by value before approving, as A05.c3 asks. A way back that is not writes, such as a connector's, stays in the prose. Raised by the Phase 2 runtime worker's checkpoint.
  - The writes are the checkable form and the prose is context. Nothing checks the two against each other, so the canvas shows them together.
  - Running a way back is a write of its own. It goes through its own gate, with its own approval, replay and readback. Nothing in Phase 2 runs one.
- **Writes go only to the local CRM sandbox.** The sandbox is an in-process copy of the synthetic tenant behind a typed write API. The API returns the values it reads and its change log.
  - [ADR 0006](0006-test-private-reads-with-a-local-crm.md)'s provider stays read-only and deals-only.
  - Writing to a real CRM, and sending, stay outside this plan.
- **Library round 4.**
  - **T05:** the shipped rule is read back by the shape's own `readback-matches` on s2. The first live week becomes c2: `fields-recorded` "whether reps received the expected work", on a new stage s3 "Read the first live week". A person records it, as T16.c3 records the later kickoffs.
  - **A15:** c2, the unaffected siblings, moves to s3 with the readback of the corrected site and queue.

## Consequences

- **Every writing runtime reads back values and the change log.** A destination with no change log cannot meet `controls-unchanged`. That holds for the sandbox. A real destination will need its own audit source first.
- **The sample stream's T06 gate** declares its 21 other enrollments as controls, and carries the values its replay and readback read.
- **The canvas can show each write's value as read back, and each control as kept,** and the way back as writes when the gate carries them.
- **T05's acceptance asks the operator about the first live week during the run.** That answer stands in for the later kickoff, as T16's does.
- **Tests hold the rules:**
  - `surface/test/boundary.test.ts`, "the change checks read their values (ADR 0011)", including the contract review's H1, M1, L2 and L3;
  - `surface/test/boundary.test.ts`, "the way back as writes";
  - `surface/test/contracts.test.ts`, slots;
  - `surface/test/library.test.ts`, round 4.
- **F3: a readback criterion that names other records reads them** (2026-12-06, after the D1 review). The gate's readback proves the asset that was written reads back at its new values. E12.c2 ("for the previously affected cohort"), M12.c1 ("in the real records"), A09.c1 ("for the first resumed batch of intended records") and E07.c1 ("for the intended records in the approved play") name more than that, and were met by the same gate record whatever they named. A stage config may now carry a typed `records` read (`surface/src/contracts/stage-config.ts`, `RecordsRead`), and the stage that checks the criterion runs it after the write (`surface/server/engines/readback-records.ts`):
  - it reads the named records from the job's sandbox and the tenant, compares them with the values the write set wrote, and decides in code;
  - it opens a table of the records it read, each row with its receipts, and the criterion cites them;
  - a wrong cursor, region or version, or a missing or stale record, leaves the criterion unmet and its note names the record ids at fault.

  The write set is unchanged: it still writes the one asset, and the gate's replay, readback and controls are as before. The read is a second instrument with a different blind spot, so a criterion that carries one is met only when both hold. A criterion that names only the written asset has no `records` read and settles from the gate as before. The scenarios plant the records each read needs (the cohort and its rows, the closed deals, the pilot rule and its leads, the audience and its enrollments); ground truth states them in `reads`.

## Alternatives

- **Trust the booleans,** as before. Rejected: the canvas would show "readback matches" on code's word alone.
- **Controls only, with no change log.** Rejected: it misses a change to a place no control covers.
- **A change log only.** Rejected: it trusts the destination's own report.
- **Recompute the digest.** Rejected, for the reason above.
- **Extend ADR 0006's HTTP provider to take writes.** Rejected:
  - it serves deals, and the change jobs write routing rules, enrollments, identity maps and field metadata;
  - an HTTP hop adds no fact the checker can verify.
