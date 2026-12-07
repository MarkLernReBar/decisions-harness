# State what a criterion's check proves

Status: accepted, 2026-12-05, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). It settles findings of the Phase 0 library and contract reviews. Specification: [Stream contract](../universal-operator-surface.md#stream-contract).

## Context

The job library splits each design partner's "Done when" into criteria that code can check ([ADR 0009](0009-one-surface-for-every-operator-job.md)). The Phase 0 library review found that the criteria kept the partner's words while their checks proved something narrower. "The sender knows which records to withhold" was met once a hand-off had been prepared: a check can show that the list exists, never that a person knows it. The canvas showed a tick beside claims that no check had established. Checks the build adds for a shape read as the partner's own words. Some criteria were sentence fragments ("what could not be checked"). And no test tied a criterion to its job: a criterion rewritten as "The sender is happy." passed every test.

The contract review found the same gap in the stream rules:

- a hand-off counted even when it named nothing it handed over;
- an attestation counted without anyone being asked;
- code could write the value a person had been asked for;
- a criterion no stage checked was read against the whole job;
- a library criterion relabelled as drafted escaped comparison with the library;
- a library program could run its stages in any order;
- an amendment could reuse the program's id.

## Decision

- **A criterion's text states what its check proves, and nothing more.** The partner's words stay verbatim on the job, in `doneWhenText`, `workText` and `handoffText`. Each criterion the partner stated carries an anchor: the exact clause of the partner's row it stands for. That clause comes from "Done when", or from "Handoff and authority" when the done-when rests on a person's act. The canvas shows the criterion, and the clause shows what it stands for.
- **Every library criterion has a basis.** Its basis is `partner` when the partner's row states it. A partner criterion has exactly one anchor. The basis is `shape` when the build adds it because the program runs a stage of that shape. A shape criterion carries the shape's own sentence and no anchor. Only library criteria have a basis.
- **A claim about a person becomes two criteria in one stage.** Claims such as knows, receives, acknowledges or can explain are split:
  - a `handoff-prepared` criterion: the result is prepared for the recipients the partner names. Code checks it. The harness has no authority to send;
  - an `operator-attests` criterion: the operator answers through `input.requested`, and the answer is recorded as theirs.
- **A claim about what the operator can describe, when the partner names no one to receive anything, records what they describe.** "She can describe the screen and the assumption it overturned" (T15) and "He can describe the errors seen" (E04) have no hand-off: the row says the operator keeps the result. Their check is `fields-recorded` on the content the claim names, and the run asks the operator for any field no record holds. Writing the description down is closer proof than an attestation that they could.
- **A disjunction stays one criterion.** When the partner's done-when reads "A or B", the job ends in either branch. Splitting it into one criterion per branch would require both branches. Its check must be able to pass on either branch: usually `fields-recorded` naming the branch that holds and its evidence.
- **A hand-off names what it hands over.** A ledger is handed over by the outcomes its rows have, never whole: the hand-off names the `outcomes` it selects and lists the `keys` (rule `handoff-selection`). The checker reads the ledger's own rows once it has resolved them all. It counts them by index: each row names its place in the ledger, within the total, and keeps the record its slot declares, or the key it was first resolved with. A row read without its key is that record. A row resolved again replaces itself whole, so it counts once, and a repeat appearance of a key is a row of its own. A row whose record nothing names still counts toward the total. The keys must be exactly the rows with those outcomes, and from then on no row may enter or leave that selection. A selected row whose record nothing names cannot be handed over, so its criterion stays unmet until the record's key can be read. So "the records to withhold" cannot be one row of twenty, nor the whole list unless the hand-off names every outcome. The outcomes must be ones the ledger declares, and only a ledger's rows are selected by outcome. Any other region, such as a timeline, is handed over whole once it holds something. The region may be one an earlier stage opened: the change stage can hand over the screen's ledger. When there is nothing to hand over, the hand-off gives the reason in `emptyBecause`. Either nothing is owed at all, or the ledger has no rows with the selected outcomes, which the checker verifies against the ledger.
- **The stage configuration declares each hand-off, part by part.** A part names the criterion it helps meet, its recipients, the stage whose region it hands over, and which region: the ledger the stage's screen fills or the timeline its investigate trace places. A ledger part also names the outcomes the criterion's words name, spelled as the stage's screen gives them, because the checker compares them with the ledger's labels as written. Different recipients get different parts: M01's receiving rep gets the reassigned records and its regional manager the escalations. A test holds each part to its library criterion: its recipients are the criterion's, together the parts reach each recipient once, and a ledger part selects only outcomes its stage's screen can give. Given the stage configs, the checker holds each hand-off of a configured stage to the part for its recipients, and meets the criterion only when every part declared for it was carried out. A part hands over the one region of its kind that its stage opens, so a stage a part draws on may not open a second one: a decoy ledger cannot carry the part out. In a framed job every region opens in a named stage, so no region escapes that count. A stage the configs do not cover has no parts to hold its hand-offs to; the runtime runs no stage without a configuration, so this gap is open only to streams from other producers. Whether the declared outcomes are what the words mean remains a review's to check.
- **A cause is decided from the records; prose explains it.** `cause-cited` is met by a cause in `causes.ranked`, decided by code or a decision model, whose receipts cite the marked divergence event: the event itself, or a record the event rests on, read from the event placed on the divergence's own region. The records an event rests on are the receipts the runtime gives it, so a runtime that gave every event one shared receipt would widen what a cause may cite; today's runtime gives each event one receipt, its own record. The explanation is a generative model's prose about that cause. Its citations never meet a criterion. It may cite only what its own text names: each id in a `narrative.delta`'s `cites` must appear, whole, in that field's text up to and including the delta (rule `unsupported-cite`). A runtime that stamps citations on prose, or lets the prose decide the cause, fails the check.
- **A person answers only what they were asked.** An attestation answers the attest request for its criterion, and it answers only once. When a field was asked of a person, a value counts only as the operator's answer to that request: `fields.recorded`, by the operator, naming the request and only the fields asked. A value that code, a decision or an extraction read from the records counts only with a receipt that cites them; a person's answer is its own source. A hand-off can wait on one such answer: when its stage's configuration has a next-contact rule and a `table` part for the hand-off's criterion, a `fields` request may ask about that `handoff-prepared` criterion for the rule's one field, with the part's recipients as its subject (round 9). The answer names the contact; the criterion is met by the hand-off that follows, never by the answer.
- **The library and the program bind every criterion.** A criterion that no stage checks cannot be met. Nothing happens in a stage before it starts, and a criterion counts only when it was checked after the stage that checks it started. So a proposal's stage does nothing until a person confirms the proposal. A criterion or stage carrying a library job's prefix is compared with the library, whatever source it claims and whichever operation brings it, a proposal included. A library program runs its stages in the library's order. Program and amendment ids share one namespace.
- **Tests hold the rule** (`surface/test/library.test.ts`):
  - every clause of a done-when is some criterion's anchor;
  - every criterion names its check in that check's own terms;
  - every attestation follows a hand-off in the same stage.

  Jobs not yet rewritten are listed in `FOLLOWS_ADR_0010`. The library sweep rewrites them and removes the list.

## Consequences

- Done counts change:
  - T02 gains the sender's attestation;
  - T01 gains a hand-off of the same timeline to both managers;
  - the sample job (T02 then T06) has 13 criteria instead of 11.
- A job whose done-when claims something about a person now ends on that person's answer. The run asks, the operator answers, and only then can the job be done. The canvas needs a way to answer requests (Phase 1).
- The available checks prove some clauses only in part. For example, T06's "known failures are caught" is checked by `rows-reasoned`. The criterion says what is proven, and the anchor makes the gap visible. The sweep chooses closer checks where the vocabulary allows. T06's fix check is a replay: it should fire on the known failures and stay quiet on the controls.
- A field asked of a person appears verbatim in the criterion's text. A04's field became "affects the recipient's next action".
- The naming test is a necessary condition, not proof of meaning. A library change still needs an independent review.
- The runtime and every fixture must emit keyed hand-offs, attest requests and answers bound to their requests.
- Round 5 (2026-12-05, after the Phase 1 runtime review):
  - hand-offs of rows carry their `outcomes`;
  - investigate stages emit `causes.ranked` by code or a decision model;
  - narrative cites follow the text.

  The shape criterion's text became "A cause decided from the records cites the divergence event and its sources", and A04.c1's became "The cause cites the first incorrect value and its sources". Recorded runs from before must be recorded again.
- Round 6 (2026-12-05, after the confirmation review of round 5):
  - a ledger is handed over only by outcome, and no row enters or leaves a selection after its hand-off;
  - a row without a key counts toward its ledger's total and cannot be handed over;
  - only a ledger that declares its outcomes is selected by outcome;
  - an event's records are read on its own region;
  - stage configurations declare their hand-off parts.

  M04's exceptions now carry their cause as the disposition: `missed-work`, `missing-activity` or `wrong-queue`. Without that, a rep and Systems could not each get their own. The owner-duplicate check declares which copy is stale (`staleCopy`). The partner's row gives no basis for that rule, so it is declared where a review can see it. Recorded runs must be recorded again.
- Round 7 (2026-12-05, after the confirmation review of round 6):
  - a ledger counts and selects its rows by index, and a row keeps the record its slot declares;
  - a part hands over the one region of its kind that its stage opens, and names only a region that stage opens;
  - a part's outcomes are the ledger's labels as spelled.

  T02's sender part now selects every record not to send, and T02.c2's text names them. The partner's hand-off clause returns the "named exclusions and holds" to the sender, and T02.c4 attests that the sender has the exclusions, holds and unchecked records. The part had followed the word "withhold" as a disposition, so the excluded, held and reassigned rows went to no one.

  M04's Systems part keeps the wrong-queue exceptions, and M04.c1 now says so. The partner's row names Systems for missing activity and no owner for misrouting. The scenario plants Revenue Systems as the owner of the overflow rule that misroutes, and a wrong-queue exception is fixed in that rule. This is a decision recorded here, not a reading of the partner's words.

  A row resolved again without a disposition is undecided, as the canvas shows it, so a runtime that refreshes a row sends its disposition again. Recorded runs of T02 and M04 must be recorded again.
- Round 8 (2026-12-05, after the confirmation review of round 7 and the runtime):
  - a row read without its key is the record its place names, and it can be handed over by that record;
  - in a framed job every region opens in a named stage, including a region opened before the program is set;
  - a value read from the records counts only with its receipt;
  - a ledger row decided by the decision model's ruling is written by the decision, and every other row by code.

  Declined: comparing a ledger's total with a record count declared at intake (review R1). Both numbers would come from one parse of the same material, so the frame would repeat the total, not check it. The independent check is the acceptance harness, which compares every ledger row with the planted truth. Outside the fixtures no truth is planted, so there the reconciliation rests on the runtime's parse of the material.

  Also declined: requiring a receipt to name a record the stage read (confirmation of round 8, N2). Receipts are the runtime's claim, as an event's are. The checker requires that a value from the records names its source, not that the source holds the value. The acceptance harness compares the values with the planted truth. The harness now matches a row to the record the truth names exactly, not by a prefix (R3). No recorded run changes: none has a region outside a stage, a value from the records without a receipt, or a row the decision ruled out.

- Round 9 (2026-12-06, after the review of the Phase 4 library sweep, D3T):
  - a hand-off may ask the operator for the one value its records leave open: the next contact, when the stage's configuration has a next-contact rule and a `table` part for the criterion. The checker allows a `fields` request on that `handoff-prepared` criterion for the rule's field only, and the subject is the part's recipients joined;
  - an answer counts only when it equals exactly one candidate's full name or user id, or, when the records name no active candidate, exactly one active user's. A sentence that contains a name is not an answer, and the run asks again with the reason;
  - the attestation that the recipient has the result is asked only after the hand-off is prepared.

  M11's open path now asks this way instead of reading a name out of an attestation note. Recorded runs of M11 must be recorded again.

## Alternatives

- **Keep the partner's sentence as the criterion's text.** The canvas would show a tick on claims nothing checked. Rejected.
- **Let the harness send, so "receives" is checked by a send and its readback.** Sends need separate authorization, and the no-send gate stays. Rejected for now. It can be revisited with the gated writes of Phase 2.
- **Have a model judge, in the tests, whether a criterion matches its clause.** That puts a nondeterministic call into every test run. Rejected as a gate; it remains useful as a review aid.
- **Record provenance as a fourth `source` value, `shape`.** `source` says who must confirm a criterion, and the basis says why the library holds it. Merging them would make confirmation and library comparison branch on provenance. Rejected.
