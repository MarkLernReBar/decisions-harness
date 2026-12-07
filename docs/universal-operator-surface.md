# One surface for every operator job

Status: accepted, 2026-12-05. Decision record: [ADR 0009](adr/0009-one-surface-for-every-operator-job.md). Job data: [operator-job-shapes.csv](design-partners/operator-job-shapes.csv).

## What it is

The workspace becomes the place where a RevOps or GTM operations operator does all of their work, from the moment a job arrives until its done-when condition holds. A job arrives as a request, a list, an alert, a record, a message or a schedule. The surface works out what kind of job it is, lays out the canvas that job needs, and fills it in as the work happens.

Decision and extraction models make the judgments. Application code does the arithmetic, joins, replays and writes. A small open model writes prose and nothing else ([ADR 0004](adr/0004-select-models-on-operator-tasks.md)).

## Every job is made of eight shapes of work

The 77 design-partner jobs in [operator-jobs-to-be-done.csv](design-partners/operator-jobs-to-be-done.csv) were classified with a decision model (Jev, `typesafe/jev-1.14-20261014`; accepted at probability 0.85 or more with a margin of 0.5) against eight shapes and a ninth class, "none of these fits".

| Shape | What the operator is doing | Main shape of | Part of |
| --- | --- | --- | --- |
| screen | Give each item in a list or queue a disposition with a reason | 11 | 18 |
| investigate | Reconstruct what happened and find where it went wrong | 17 | 19 |
| measure | Build or defend a number and reconcile it to another view | 10 | 13 |
| plan | Model a scenario against the approved plan | 8 | 10 |
| define | Settle a definition, a rule, an owner or a ruling | 5 | 9 |
| change | Change a system: dependencies, preview, replay, apply, verify | 14 | 18 |
| monitor | Keep a recurring check honest | 4 | 6 |
| communicate | Brief, hand off, draft, teach | 8 | 10 |

"Part of" counts every job that gives the shape a probability of 0.15 or more.

- No job went to "none of these fits". The highest probability it received was 0.10, for T15, where the operator observes a rep in person.
- 47 jobs were classified with confidence and 30 fell below the threshold. 24 of those 30 split their probability between two or three shapes. They are jobs that chain shapes. M04, *Investigate missed first-touch targets*, is 0.53 investigate and 0.45 screen: find out why targets were missed, then send each exception to its owner.
- The unit the surface builds is therefore a **program**, a short sequence of stages of different shapes, rather than a single view.

This is a first pass from written job descriptions, not from watching the work. The 30 jobs below the threshold are marked in the CSV for review.

## How the surface builds itself

1. **Intake.** Extraction reads the request and the attached material into a job frame: the records, the sources, the trigger and the done-when criteria. A job that matches the job library takes the criteria its design partner stated. For a new job, the criteria are drafted and shown for confirmation.
2. **Program.** A decision model chooses the program from the job library. The model only selects among approved programs, and material read during the job never selects operations (the action-selector and plan-then-execute patterns). When no program fits, the small model proposes one built from the eight shapes and the available operations. The harness checks that every operation exists ([ADR 0004](adr/0004-select-models-on-operator-tasks.md)) and the operator confirms it before it runs. The program is on screen before the work starts.
3. **Regions.** Each stage opens its regions. A screen stage opens a ledger, a tally and the evidence inspector. A region takes its final place and size when it opens, so nothing below it moves later.
4. **Stream.** Work arrives as typed operations. Rows resolve, events take their place on a timeline, numbers settle, prose is written and gates ask for approval. Every operation names what produced it.
5. **Gates.** Anything that writes or publishes stops at a gate bound to the exact action: the write set, the replay result and the way back. The approval is checked again just before the action runs, and the result is read back from the destination.
6. **Done.** A job is done when its done-when criteria are checked true: the counts reconcile, preview and replay agree, the readback matches. Stopped, failed and refused are named states that keep the partial work. None of them counts as done.

The canvas is saved with the job's revision ([ADR 0007](adr/0007-operator-interactions.md)). A later turn adds or amends a stage. It never regenerates the surface.

## The canvas vocabulary

| Shape | Regions | Done-when check | In the workspace today |
| --- | --- | --- | --- |
| screen | Ledger, tally, edge of the cohort, evidence | The supplied count equals the sum of dispositions; every row has a reason and its receipts | Live ledger (`live-surface.js`), Edge of the cohort (`decision-lens.js`), Unassigned first (`stream-priority.js`), evidence inspector, skills |
| investigate | Timeline across sources with the first divergence marked; trace of one ID through each hop; ranked causes | A cause decided from the records cites the divergence event and its sources | Change inspector compares two reads by record identity and lists saved reads (`change-inspector.js`). No timeline across sources, no divergence marker |
| measure | Figure with its construction, reconciliation, counterexamples | The figure recomputes from its construction; every difference has an amount, a cause and an owner | Reconcile two measures (`reconciliation.js`), exact arithmetic (`calculations.mjs`), period shift |
| plan | Scenario inputs, baseline and scenario by month, the gap, sensitivity | Changing one input recalculates both cases and the gap | Delayed-hire scenario (`scenario.mjs`), Balance against quota (`allocation-tool.js`), calculator |
| define | Definition (counts, excludes, owner, effective date), cases on either side, consumers | Every case classifies as the definition states | Sign-off checklists, Teach a skill, Remember that |
| change | Dependency map, write set before and after by ID, replay, gate, destination readback | Preview and replay agree; the readback matches; controls are unchanged | Rehearse a connector change, local mapping only (`connector-rehearsal.js`); read-only CRM sandbox ([ADR 0006](adr/0006-test-private-reads-with-a-local-crm.md)). No record writes |
| monitor | Check of expected against arrived, alert history against incidents, the next batch | The check fires on the replayed failure and stays quiet on expected variation | Not in the workspace. Scheduled work is a stated target ([workspace-experience.md](workspace-experience.md)) |
| communicate | Brief with receipts, drafts and a variant with its hypothesis, teaching check | Every claim has a receipt; the colleague classifies an unseen case correctly | Audience brief (`audience-brief.js`), review memos |

## Where the language model is allowed

| Work | Done by |
| --- | --- |
| Reading the request and material into fields | Extraction model and parsers |
| Choosing the program, matching records, dispositions, ranking causes, classifying differences, checking claims against sources | Decision models (Jev classify, decide, compare, rerank and verify; the local Qwen3 0.6B reranker) |
| Arithmetic, joins, scenario math, write sets, replay, readback | Application code |
| Explanations, briefs, message drafts, teaching examples | Small open model (Qwen3-4B-Instruct-2507 today; ADR 0004 chooses the smallest that meets the bar) |
| A program for a job no program fits | Small open model, checked by the harness and confirmed by the operator |

Every operation in the stream carries its producer: decision, extraction, code, generation or operator. A contract test fails if a generated operation sets a disposition, a number, a write or a criterion result. Each run records its generative calls by purpose, so whether the run was decision-led or mixed ([ADR 0004](adr/0004-select-models-on-operator-tasks.md)) shows in evaluation.

## Stream contract

The contract is code: zod schemas and the types inferred from them in [`surface/src/contracts/`](../surface/src/contracts/). `stream.ts` defines the operations, `boundary.ts` the rules over a whole stream, and `library.ts` the job library. Changes from the draft above:

- **Criteria are checks code can run.** Each criterion names a check kind its stage can run, for example `counts-reconcile` for a screen or `readback-matches` for a change. Three generic kinds apply to every shape: `fields-recorded`, `handoff-prepared` and `operator-attests`. Each kind lists who may report its result. No kind can be met by a generative model, and `operator-attests` is met only by a person. A library job always has at least one criterion that code checks, so a click cannot close it.
- **A library program carries its partner's criteria and its shapes' checks.** The library (`surface/library/jobs.json`, built by `scripts/build-library.ts`) splits each partner's "Done when" into criteria, then adds the check each of the program's shapes is done by (the "Done-when check" column above), unless a partner criterion already runs it. In a running job, library ids carry the job's prefix, for example `T06.readback-matches`, so chained jobs cannot collide. Given the library, the boundary check compares every criterion and stage that claims the library or carries a library job's prefix, whichever operation brings it, refuses a program that leaves one out, and holds a library program to the library's stage order.
- **A criterion states what its check proves** ([ADR 0010](adr/0010-state-what-a-check-proves.md)). The partner's words stay verbatim on the job, and each partner criterion is anchored to the clause it stands for. Every library criterion says whether the partner stated it or its shape requires it. A claim about a person (knows, receives, acknowledges) is a hand-off prepared for the people the partner names, plus that person's attestation, asked for with `input.requested`. A hand-off names a ledger's rows, selected by their outcomes, or another region it hands over whole, or says why there is nothing; the stage configuration declares, per recipient, what each hand-off criterion hands over, from the one ledger or timeline its stage opens; an attestation or a value asked of a person counts only as the operator's answer to that request. An investigation's cause is decided from the records by code or a decision model; the model's prose explains it and may cite only what its text names. A criterion no stage checks cannot be met. Nothing happens in a stage before it starts, and a criterion counts only when it was checked after its own stage started.
- **Done must agree with the stream.** A criterion checked met is compared with what the stream recorded: a screen's tally must reach its ledger's total, a cause decided from the records must cite the marked divergence, a hand-off's rows keep the outcomes that selected them, and every write must have a replay that agreed, a matching readback and its own approval.
- **Confirmations are operations.** `criteria.confirmed` and `program.confirmed` come from the operator. A proposed program or amendment runs only after its confirmation. `program.amended` adds stages while a job runs, for example an investigation after a screen.
- **A gate answer carries the digest of the exact action.** A write is valid only after an approval whose digest matches the action the gate requested. A gate takes one answer, and one approval allows one write, of the whole write set. A gate that writes records carries its way back as writes, the exact inverse of the write set.
- **A change is checked from the values it read** ([ADR 0011](adr/0011-check-changes-from-the-values-read.md)). A gate declares its controls before the approval. The replay and the readback carry the value at every written place and every control, and the places the destination's change log shows changed. The checker compares them with the write set and the controls rather than trusting `agrees` and `matches`. A write is read back once, and a change log that omits a write proves nothing about what else changed.
- **A number is checked from its construction** ([ADR 0012](adr/0012-recompute-measures-and-plans-from-their-construction.md)).
  - **A figure** recomputes step by step, and its value is built from inputs that cite the records.
  - **A reconciliation** lists every difference between two figures as of the same date. Each difference has its amount, its cause or open question, and its owner, and the amounts add up to the gap.
  - **A scenario** evaluates one construction for a baseline and a scenario. A person changes one input, code recalculates both cases and the gap, and the checker recomputes them.
- **A definition, a monitor check and a draft are held to stated rules** ([ADR 0013](adr/0013-classify-fire-and-cite-by-stated-rules.md)).
  - **A definition** states typed fields and a condition for each class. Code recomputes the class of every case, and the cases show every class. A colleague's class for an unseen case is compared with the definition's. The colleague answers a `classify` request, or the answer is read from the records.
  - **A monitor check** is replayed on observations whose truth the records state, and code recomputes where it fires. It fires within every failure and nowhere else.
  - **A draft** cites settled facts sentence by sentence. A decision model checks each claim against them, and every number the draft states is in a fact it cites. A draft is prepared, never sent: nothing is published, and no communicate stage asks to act at a gate.
- **Steering is part of the stream.** `controls.offered` and `controls.applied` carry today's **Unassigned first** controls.
- **Done is enforced.** A `job.ended` with outcome `done` is rejected unless every criterion is met and every request the job asked was answered. Every other ending must give a reason.

The ledger's existing typed fields ([ADR 0008](adr/0008-live-ledger-motion.md)) map onto these operations. The `work-preview` slots open a ledger region, and the `deciding` and `rows` stages become `progress` and `rows.resolved`. An adapter carries today's `/api/work` streams onto the new canvas without losing a field.

**Finding from Phase 0.** Today, each row of a decided ledger is labelled by Qwen3-4B-Instruct choosing from the operator's label list (`row-decision.mjs`). By [ADR 0004](adr/0004-select-models-on-operator-tasks.md), that makes those runs *mixed*: a generative model made the disposition. The adapter labels those rows honestly, and the boundary check classifies the runs as mixed. Phase 1 moves dispositions to code joins, with a decision model only for questions code cannot settle, such as whether two names are the same company.

## Making it feel alive

The surface feels alive because work is happening, and each piece of work is shown arriving. [ADR 0008](adr/0008-live-ledger-motion.md) holds unchanged: motion is one-shot and started by an event or a person, it follows the change and never holds it back, and reduced motion turns it into fades of 150 ms or less. There are no loops, shimmer or timers.

What changes is how much there is to show. The harness reports each step as it happens, so there is always a real event to draw.

- **No silent waits.** A step that can take more than a few seconds reports progress as events: pages read, records decided, words written. Its status names the operation and its count, such as "Matching 24 names against 3,112 accounts", never "Thinking". It shows its estimate before it runs and its actual time afterwards.
- **Regions open in place.** A region opens where it will stay, at its final size, and fills in.
- **Things come from somewhere.** A record taken into an investigation carries its name into the timeline's heading, as **Ask about this record** carries a label to the composer today.
- **Decisions land; prose is written.** A disposition, a number or an event appears whole when it is decided. Only generated prose arrives word by word, on a tinted ground that names the model. The motion tells the operator which parts were computed and which were written.
- **Numbers roll when their records change.** A tally shows its equation, for example 24 = 17 + 5 + 2, so reconciliation can be read at a glance.
- **A gate holds its place until it is answered.** Nothing behind it is applied early.
- **Large batches stay calm.** Past the first rows, rows land without their own motion and the tally carries the movement, as the ledger does after 40 rows today.

## Stack

- **A. Extend the current workspace.** Vanilla JavaScript with the UI SDK web components (`@ui-sdk/web` 0.1.0-beta.23). Keeps `workspace.js` (4,904 lines), 47 node test files and 17 browser suites. No static types at the stream boundary, and assistant-ui, which is React-only, cannot be used.
- **B. Build the surface in React and TypeScript (Vite).** assistant-ui supplies the composer, attachments, thread list, rendering of tool calls as components and inline approvals; UI SDK supplies behaviors such as roving focus, selection, reorder and virtualization through its React bindings. The harness stays in `live.mjs` and its modules behind the typed stream. The browser suites are rewritten for the new surface, and the current workspace stays as the reference until the new one passes the same journeys.

Decision (Mark, 2026-12-05): B. The program, region and stream types are the core of this design and need checking at the boundary. The product stack is React and TypeScript, and assistant-ui's LangGraph runtime is a path to the DeepAgents harness.

Checked in Phase 1 (2026-12-05): **One local action** works through UI SDK's agent bridge on React.
- `@ui-sdk/react` 0.1.0-beta.24's `./agent` export re-exports `createAgent` from `@ui-sdk/core/agent`. A React control registers with the bridge when it mounts, so `snapshot()`, `query()` and `act()` work on React controls as they do on the web components.
- In a headless browser, `act` ran `setValue` on a labelled React `Select` and the React state changed. `act`'s `values` and the next `snapshot()` both read the change back.
- A step on a control the page's `allow` did not permit was refused. A control inside `data-agent-hidden` was missing from the snapshot and refused by name.
- Two consequences for the surface:
  - `allow` decides each step by its component, action and arguments, so the operator's permission becomes that function.
  - A `ref` holds only while its control stays mounted, so a canvas that re-mounts controls finds them by label.

## Plan

Each phase is accepted only when the named jobs reach their done-when state on fixtures in a fresh browser. A job that ends stopped, refused, empty or sent to manual review fails the phase and gets an owner and a fix. Each phase also has an independent review, the ADR 0008 motion checks, and the generation-boundary test.

| Phase | Builds | Jobs fully covered | Accepted when |
| --- | --- | --- | --- |
| 0 | Stream schemas, adapter from `/api/work`, job library from the CSV, generation-boundary test | 0 | Every recorded `/api/work` stream converts to operations and back without losing a field. The boundary test fails on each kind of planted violation and passes a clean job stream. Recorded streams are classified decision-led or mixed per ADR 0004 |
| 1 | The self-building canvas: intake, program on screen, regions, motion; screen and investigate | 18 | T02, T08, M01, E03, T01, A04, M04 and M08 reach done-when, with no generative call deciding a row or a cause |
| 2 | Change, with gated writes to the local CRM sandbox | 35 | T05, A05, A15 and A11: preview and replay agree, the sandbox readback matches the write set, controls keep their values, and no write passes without approval of the exact action |
| 3 | Measure and plan | 54 | T09, N02, N05 and E08 recompute from their construction, with every difference owned; N04, N10 and M14 recalculate both cases and the gap from one changed input |
| 4 | Define, communicate and monitor; then every library job | 77 | T03, N03 and N13 classify their cases as defined; T17, E06 and N09 carry a receipt for every claim and send nothing; A01 and A08 fire on the replayed failure only; all 77 jobs reach done-when on fixtures |

"Jobs fully covered" counts the jobs whose every shape exists after that phase, from the classification above.

Writes to a real CRM and sending messages are outside this plan. Each needs its own authorization.

## Open questions

- **Fixtures.** Each job needs fixture data with a known done-when outcome. The CRM sandbox covers deals. Most jobs also need accounts, activities, sequences, territories and warehouse tables.
- **Decision model in the product path.** Jev is hosted; the reranker runs locally. ADR 0004's comparison is still open.
