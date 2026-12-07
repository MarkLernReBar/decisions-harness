# A later stage works on what an earlier stage settled

Status: accepted, 2026-12-06, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). Plan: [universal operator surface](../universal-operator-surface.md), P4 ("all 77 jobs reach done-when on fixtures"). Contracts: `surface/src/contracts/stage-config.ts` (`StageCarry`), `surface/src/contracts/stream.ts` (`stage.carried`), `surface/server/tenant/model.ts` (`StagedGroundTruth`). Amended 2026-12-06 after the T06 pilot and its review: where an item's receipts and a screen row's record come from, the names of a change stage's parts, the op's place, what the checker can and cannot hold, and that the op names its take. Amended again during the wave-2 integration: a change may write a member's related records, a define stage whose cases are carried applies a definition, a later screen may compare what an earlier stage published, the screen and investigate policies become unions, a readback take carries what was read, and a control item may cite several records.

## Context

The plan says a job is a **program**: "a short sequence of stages of different shapes". When the first wave lands, 54 jobs are built. Each of the 23 left chains two or three shapes, for example:
- T06 traces a customer's example, screens the fix against known failures and new prospects, then suppresses the outreach;
- E09 measures a play's results, then plans whether to repeat it;
- M10 defines who covers which records, then routes those records.

The built jobs that chain shapes join their stages in four ad hoc ways:

| How | Jobs | Problem |
| --- | --- | --- |
| A second stage re-reads the same records through its own config. | N10's plan reads the seats its measure read. M04's investigation reads the lead its screen read. | The two stages agree only while their configs agree. Nothing checks it. |
| A communicate policy carries the define stage's cases. | N13 and N09, through `carryCases: {from: 'define-stage'}`. | Specific to one pair of shapes, and not visible as a step in the stream. |
| A hand-off names an earlier stage's region. | M04, through `handoffs[].from: 's1'`. | Carries what is handed over, not what the next stage works on. |
| One truth variant per combination. | `MeasurePlanGroundTruth` (N10); `InvestigateGroundTruth.exceptions` (M04, M08); the three-shape enum of `Phase4GroundTruth` (N13, N09). | The 23 jobs span 18 combinations of shapes, and no variant covers 16 of them. This way would mean 16 more variants. |

The risk shows on the writes. T06's change must suppress exactly the registrants its screen held back, and leave every registrant the screen kept eligible as a control. If the change re-derives its write set from the records:
- a drift between the two configs writes to someone the screen cleared, or misses someone it held back;
- every check still passes, because each stage is right about its own population.

## Decision

### 1. A later stage's population is a selection of an earlier stage's settled result
A stage config may declare `carry`: one or more named parts, each taken from one earlier stage of the same job.

```ts
// What a part takes from the earlier stage's settled result, by the shape that settled it.
export const CarryTake = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('rows'), dispositions: z.array(line(LABEL_MAX)).min(1).max(12)}),  // screen: rows.resolved rows with these dispositions; item = row key, value = disposition
  z.strictObject({kind: z.literal('cases'), classes: z.array(Id).min(1).max(20)}),                   // define: the latest cases.classified class per case, these classes; item = caseId, value = classId
  z.strictObject({kind: z.literal('cause'), object: Id}),                                            // investigate: the records of this object that the top causes.ranked cause cites; item = recordId
  z.strictObject({kind: z.literal('figures'), keys: z.array(Id).min(1).max(12)}),                    // measure: figure.settled by key; item = key, value = figure value
  z.strictObject({kind: z.literal('steps'), stepIds: z.array(Id).min(1).max(50)}),                   // plan: scenario.set steps; item = stepId, value = baseline
  z.strictObject({kind: z.literal('writes')}),                                                       // change: the writes a matching readback.checked confirmed; item = object:recordId:field, value = after
  z.strictObject({kind: z.literal('readback')}),                                                     // change: every place the last readback.checked read, matching or not; item = object:recordId:field, value = the value read
]);
export const StageCarry = z.strictObject({
  as: Id,     // the part's name; the stage's engine reads its population by it ("targets", "controls", "cases", ...)
  from: Id,   // an earlier stage of the same job, e.g. "s2"
  take: CarryTake,
});
// on the stage config, beside `shape` and its policy:
carry: z.array(StageCarry).min(1).max(4).optional(),
```

How the parts are resolved:
- **From the session, not the config.** The runtime resolves each part from the earlier stage's settled result in the job session, and hands the typed items to the stage's engine (`carried: ReadonlyMap<string, CarriedPart>`).
- **The engine uses exactly what was carried.** It reads its population only from the carried parts the policy names, and never re-reads the same population from the records. For example, a change policy's write targets and controls name carried parts; a plan input's leaf names a carried figure or count.
- **A cause take names one object.** A cause cites its subject and its evidence together: E10's cause cites the rule that made the waste and the discarded accounts that show it. A cause take carries only the cited records of the object it names, here the rule. The runtime settles each cited record's object from the tenant.
- **A readback take carries what was read, not what was meant.** A later stage that checks what a change published takes the change stage's last readback, every place it read, whether it matched or not: M09 compares the published list with the approved changes and explains each discrepancy. A `writes` take carries only the writes a matching readback confirmed, so it cannot show a discrepancy.
- **A part may key the population instead of being it.** E04's screen applies the carried rule to every row of the list, and E15's screen lists the accounts under the carried parent. The policy then states how many items the part must hold (exactly one rule, exactly one parent), and the stage stops on any other count. The population is read from the records by the carried item, never by a key the config repeats.
- **An empty selection stops the job.** It is never a carry of nothing. The reason names the stage, the part and the take, for example: "stage s3 took no rows with disposition withhold from s2".
- **The receiving engine owns the meaning.** Each engine that takes a carry checks that its population is exactly the carried items, and stops otherwise.
- **One rule for the records.** An engine's population source that names a carried part also names the object it works on, for example `{kind: 'carried', part: 'targets', object: 'enrollment'}`. Each item must cite exactly one record of that object among its receipts, or the stage stops with the item and the count. That record is the item's population member:
  - the record a change writes or holds as a control;
  - the case a define stage classifies;
  - the record a measure figure counts or sums.

  A plan input takes a carried part's count, or the sum of its values.

  One exception: an item of a change's `controls` part may cite several records of the object. The change writes none of them, so it holds every one unchanged. In A02, the workable-alternative row cites the requested field and each field whose consumer already serves the decision. A `targets` item still cites exactly one.
- **A change may write a member's related records.** A change policy's `targets` may also name related objects it writes for a member, each with the field that links a related record to its member. A03 repairs a run's partial write on the account itself and closes the later of the account's duplicate tasks: `related: [{object: 'work-item', link: 'recordId'}]`. The engine resolves a member's related records from the tenant by that link, never from the receipts, and writes only the member and those records.
- **The receipts are the source's own.** An item carries the receipts the source's settled result gives it: a row's, a case's, a figure's construction steps', a plan step's, and the top cause's own receipts for the record it cites. A write the readback confirmed carries none.
- **A screen row names the record it is about.** A screen's candidate list may name the record each row is about (`candidates.columns.record`). The row cites that record among its receipts, beside the records its checks fired on, and a later stage's population member is that record.
- **A change stage's parts are named `targets` and `controls`.** A change policy's write population is the part `targets`, and the population it must leave as it is is the part `controls`. The config schema refuses any other name, so the checker's write rules always apply to a change stage's carries.
- **A define stage whose cases are carried applies a definition.** `cases-classified` then holds when every carried case is classified exactly once, each case's facts meet the class the definition gives it, and the number of classified cases equals the number of carried items. A define stage that carries nothing writes a definition with worked examples and keeps the coverage reading of [ADR 0013](0013-classify-fire-and-cite-by-stated-rules.md): every class has a case on a record of its own. The checker decides "carried" from the stage config's case scope when it has the configs, and from the stage's own `stage.carried` op when it does not; the criterion settles the same way. N06 is the worked example: one carried disputed deal, a three-class definition, one case.
- **A later screen stage may compare what an earlier stage published.** A job runs one screen that is not a comparison. A later screen stage may run only the comparison kind, which checks what a change stage published against what was approved and explains each difference (M09's s3). It reads the published values only through a carry, never from the session directly. Its result settles in the screens like any other, so `counts-reconcile` and `rows-reasoned` hold over it.

### 2. The stream shows what was carried
A new operation, written by code only, follows the stage's `stage.started` and comes before its first `region.opened`:

```ts
export const StageCarried = z.strictObject({
  op: z.literal('stage.carried'),
  stageId: Id,  // the receiving stage, as stage.started names it (job-prefixed)
  as: Id,
  from: Id,     // the source stage (job-prefixed)
  take: CarryTake, // what the part takes, as the stage config declares it
  items: z.array(z.strictObject({
    itemId: line(300),
    value: Scalar.optional(),
    receipts: z.array(Receipt).max(50),
  })).min(1).max(500),
  by,
});
```

The boundary allows `stage.carried` only from `code`. `checkStream` gains the rule `carry-matches-source`, which requires all of these:
- **In its place.** Each op comes after its stage's `stage.started` and before that stage's first `region.opened`.
- **The source ran first.** The source stage is a stage of the same job that started and ended earlier in the stream.
- **One op per part.** Every carry part the stage's config declares is carried exactly once, with the config's `from` and `take`. No op carries a part the config does not declare.
- **The items equal the selection.** They are exactly the selection the take makes of the source stage's operations: the same ids and values, and every item's receipts are the source's own.
  - A stream does not say which object a record is. So for a cause take, the rule checks that every item is a record the top cause cites, with that cause's receipts for it.
  - The acceptance holds the exact selection: the staged truth's `itemIds`.
- **Writes stay inside the targets.** For a change stage that carries `targets` (and `controls` where declared), at every gate:
  - every write in its `gate.requested` preview is on the object the policy's `targets` names or on a related object it declares, and falls on a record that a carried target's receipts cite;
  - each target's writes fall on one record, and every target has at least one write;
  - every carried control's records appear among the gate's controls. This holds for a declared `controls` part whether or not `targets` was carried.
- **What the checker cannot hold.** A stream does not say which object a record is, and a screen row cites the accounts its checks fired on beside the record it is about. So the checker cannot tell a target's population member from another record the target cites. The receiving engine holds each write to the member (exactly one record of the object, settled from the tenant), and the acceptance holds the exact writes through the staged truth. Nor can it tell whether a related record is linked to its member; the engine resolves the link from the tenant.
- **The op names its take.** The rule computes the selection from the op's own `take`, so a stream shows what each part took and is checked without the configs. Given the stage configs, as the server, the acceptance and the stream checks always are, the rule also requires each op's `from` and `take` to be the config's, and every declared part to be carried. The canvas words the part from the take, for example "Took 3 rows held back by stage 2".

### 3. A job of several shapes has one truth per stage
The scenario's ground truth gains one variant. The existing variants and the jobs that use them are unchanged, so nothing is migrated.

```ts
// One truth per stage, each the single-shape truth that stage's shape already has, and the items
// each carry takes, written by hand from the placements.
export const StageTruth = z.discriminatedUnion('shape', [ScreenGroundTruth, InvestigateGroundTruth, ChangeGroundTruth, Phase4GroundTruth, MeasureGroundTruth, PlanGroundTruth]);
export const StagedGroundTruth = z.strictObject({
  shape: z.literal('staged'),
  stages: z.array(z.strictObject({
    stageId: Id,
    // The stage's own result, when the stage runs an engine.
    truth: StageTruth.optional(),
    // The values the stage records from the records for its fields-recorded criteria. A value
    // the operator supplies is the operator's answer, not truth, and is not listed.
    fields: z.array(z.strictObject({field: line(120), value: line(2000)})).max(12).optional(),
  }).refine((stage) => stage.truth !== undefined || (stage.fields?.length ?? 0) > 0, 'A stage truth states its result or the fields it records.')).min(2).max(4),
  carries: z.array(z.strictObject({to: Id, as: Id, from: Id, itemIds: z.array(line(300)).min(1).max(500)})).max(8),
});
```

A stage may only record what earlier stages established and run no engine. A03's s3 records the repair that s2 made, and T16's s3 records whether CS learned of each promise in time. Such a stage's truth is its `fields` alone.

A tenant test holds a staged truth to its job:
- its stage ids are the library job's stages, in order;
- each stage `truth` has that stage's shape;
- its carries are exactly the stage configs' carry parts, each from an earlier stage.

### 4. The acceptance checks each stage on its own operations
The harness scopes a stream to a stage: the operations from that stage's `stage.started` up to the next `stage.started` or `job.ended`.
- **Per-stage checks.** `checkJob`'s per-shape checks for screen, investigate, change, measure and plan become functions of a stage's operations. The Phase 4 checks in `test/acceptance/phase4.ts` move into the harness beside them: classes, the teaching check, firings and receipted facts. A staged truth then runs one check per stage.
- **Fields.** It compares each stage's `fields` with that stage's `fields.recorded` values.
- **Carries.** It compares each carry's `itemIds` with the stream's `stage.carried` items.
- **Phase 4.** `phase4.ts` calls the moved checks and asserts what it asserts today.

## Consequences

- **The chained-job risk becomes a checker rule.** A change that writes a record no held-back row cites, misses a held-back row, or touches a registrant the screen kept eligible now fails `carry-matches-source`, in the stream and in the acceptance, even when each stage's own truth holds. A write on a record a held-back row cites but is not about is caught by the engine's member rule and by the staged truth, not by the stream rule.
- **The receiving engines change.** Every engine that receives a carry gains a population source that names a carried part. The wave-2 batches build each one as their jobs need it. The pilot, T06, builds two: a screen that takes nothing and a change that takes `targets` and `controls`.
- **The canvas shows the op.** `stage.carried` is a new operation, and the store must accept it and show it on the stage ("Took 3 rows held back by stage 2"). It follows [ADR 0008](0008-live-ledger-motion.md), and the browser checks cover it.
- **The screen and investigate policies become unions.** A screen policy is the candidate-row screen or a kind of its own (`run-split`, `comparison`, `field-request`, `territory-request`), and an investigate policy is the trace or a `discard-review`. Every existing config names no `kind`, so it stays the candidate screen or the trace, with its behavior unchanged. Each new kind is a block of its own, and the engine narrows on `kind` and delegates.
- **Built jobs keep their joins.** N10, M04, M08, N13 and N09 keep how they join their stages today, and their truths do not move. Rewriting them is outside this plan.

## Alternatives

- **Each stage re-reads its population from the records.** This is N10's way. It was rejected because two configs can drift, and nothing in the stream would show it.
- **One truth variant per combination of shapes.** This is `MeasurePlanGroundTruth`'s way. It was rejected at 16 new combinations: every variant would need its own acceptance block, and none would reuse the single-shape checks.
- **Carry through the hand-off.** M04's `handoffs[].from` names what goes to a person, not what the next stage works on, and it is checked when the job ends, not when the stage starts.
