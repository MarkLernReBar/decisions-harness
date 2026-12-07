# Recompute measures and plans from their construction

Status: accepted, 2026-12-05, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). It opens Phase 3: measure and plan. Specification: [Stream contract](../universal-operator-surface.md#stream-contract).

## Context

Phase 3 is accepted when "T09, N02, N05 and E08 recompute from their construction, with every difference owned; N04, N10 and M14 recalculate both cases and the gap from one changed input". The Phase 0 contract could not hold a run to either half:

- **Figures.** `figure.settled` carried a construction of steps, but nothing recomputed it. `figure-recomputes` was met on code's word.
- **Reconciliations.** No operation carried one. `differences-owned` could be checked met with nothing in the stream behind it.
- **Scenarios.** No operation carried a scenario, or a person's change to one of its inputs. `scenario-recalculates` had nothing to check.
- **The step operations** had no constant and no table lookup. N04's delayed hire could not be written as a construction: it needs each month's place in the year and a ramp curve.

## Decision

- **One evaluator.** [`construction.ts`](../../surface/src/contracts/construction.ts) defines ten step operations: input, constant, sum, difference, product, ratio, count, min, max and lookup. It recomputes a construction. The checker and the runtime that writes the stream both use this code, so they cannot disagree about a number. The canvas shows the values the stream carries.
  - A step reads only the steps before it, and each operation reads the number of steps it takes.
  - An input cites the records it was read from. A constant is a stated number that the records do not hold, such as a month's place in the year.
  - A count counts the records it reads: every step it reads is an input.
  - A lookup reads a table at a whole-number index, held to the table's ends. A ramp curve starts at its first value and stays at its last.
  - Two values are the same when they differ by no more than adding in another order explains. Adding 500 values in another order moves a sum by about 10⁻¹³ of its size, so the tolerance is a relative difference of 10⁻¹²: a unit at a trillion.
  - That tolerance is arithmetic, and it absorbs nothing else. A business tolerance, such as the one T09's presenter must state, is a figure of its own: built from the records, settled and shown beside the figure it qualifies. A difference inside it is still listed.
  - Each step is judged on the values its inputs state. A wrong step is named once, not again at every step that reads it.
- **A figure recomputes, or it is not a valid operation.**
  - Every step recomputes.
  - Its last step reads an input, directly or through the steps it reads. A number built only from constants restates a number; it is not built from the records, even beside an input nothing reads.
  - It ends at the figure's value.

  A figure may state the date its records were read as of (`asOf`). A figure settled again under the same key replaces the earlier one, because numbers roll when their records change.
- **A reconciliation lists every difference between two figures.** `reconciliation.settled` names two settled figures, at the values they settled at, and their differences.
  - **Each difference has:**
    - an amount, built from the records like a figure;
    - a cause or an open question, not both;
    - an owner;
    - the receipts the cause, question and owner come from.

    The cause, the question and the owner are words, not only spaces. A difference of 0 is not one. N05's classification (data error, definition or movement) is an optional `kind`.
  - **The amounts add up to the left figure less the right.** Nothing is left unexplained. A reconciliation with no differences proves that the two figures agree, as N02's "reproducible" branch needs.
  - **The two figures are reconciled as of the same date.** Both state the date they were read as of (`asOf`), and it is the same date. Two figures read as of different dates also differ by the time between them, and two undated figures may be months apart.
  - **Code or a decision model classifies the differences.** A generative model never settles a number. The amounts recompute whoever classified them.
- **A figure settles in a figure region, and a reconciliation in a reconciliation region.** These are the regions the canvas draws them in.
- **`figure-recomputes` holds when a stage of the criterion's shape settled a figure.** A figure that does not recompute is refused at its operation.
- **`differences-owned` holds when a stage of the shape settled a reconciliation and each of its figures still stands as it was reconciled: at the same value, built from the same construction.** A figure that rolls afterwards leaves the reconciliation behind. So does a figure rebuilt from other records, even when it lands on the same value, because the differences were found between the records it was built from before.
- **A scenario is one construction, evaluated for two cases.**
  - `scenario.set` gives every step's value in the baseline and in the scenario, and the gap: the scenario less the baseline.
  - Each case recomputes, and a constant is the same in both.
  - Its series lay steps out by period, such as capacity by month. Every step a series shows reads an input, directly or through the steps it reads.
  - It fills its stage's scenario-inputs, scenario-series and gap regions. A hand-off of one of those regions before the scenario is set hands over nothing.
- **A person changes one input, and code recalculates.**
  - `scenario.changed` comes only from the operator. It gives one input a new value in the baseline, the scenario or both. When the job asked with a `scenario` request, the change answers it.
  - `scenario.recalculated` comes only from code. It shows every step in both cases, with the gap.
  - The checker recomputes these values from the inputs as they stood just after the change, and flags any value the construction does not bear out.
- **`scenario-recalculates` holds when all of these are true:**
  - a stage of the shape set a scenario;
  - every change was recalculated, to values the construction bears out;
  - a person changed an input to a new value;
  - that input is one the scenario's series show, or it feeds one.
- **A job ends done only with every request it asked answered**, whatever its shape. A request asked of a person and never answered by them proves nothing it asked for, even when the criterion it was for is met another way. A refused answer records nothing, so its request stays unanswered.
- **A stage may hand the same people two parts when each hands over its own region,** as M14 gives the managers both the assumptions and the gaps. A hand-off carries out the part whose region, and rows, it hands over. The stage configuration's rule that relaxes "one part per set of recipients" to this comes with the Phase 3 runtime.
- **Limits.**
  - A construction has at most 500 steps.
  - A scenario has at most 1,000 steps, and 20 series of up to 120 periods each.
  - A reconciliation has at most 200 differences.
- **What the checker cannot refuse: a plug.** A difference whose amount is the whole gap, built from the two figures' own totals, passes. It cannot be refused by its shape, because N02's honest answer when a published figure cannot be reproduced has the same shape: the whole gap, with an open question and its owner. The planted truth in each scenario's acceptance, and the review of the engines, catch a plug where the records explain the gap. The whole-gap difference is honest only while the published side is one stated number. When the records hold a published breakdown, the runtime reconciles it record by record, or the plug hides causes the records hold.

## Consequences

- **The runtime writes every construction with the same evaluator.** It records `asOf` on every figure it reconciles, and it answers a `scenario` request with `scenario.changed`, then `scenario.recalculated`.
- **The canvas draws figures, reconciliations and scenarios from these values.** An editable input sends the person's change. The canvas shows the recalculation the runtime streams; it does not compute its own.
- **No recorded stream carried a `figure.settled`,** so the stricter figure breaks no recording. The boundary tests' planted figures now recompute. Every recorded stream of Phases 1 and 2 still passes, including the rule that done needs every request answered.
- **Nine assertions in six existing tests, and one acceptance negative, gained a second reason to refuse.** Where a person's answer was removed, refused or written by code, done is now also flagged for the request left unanswered.
- **Values are JavaScript numbers.** At the 10⁻¹² tolerance, two amounts in the trillions are the same within about a unit. That is exact enough for the library's figures, but not for a ledger that must balance to the cent at that scale.
- **Tests hold the rules:**
  - `surface/test/construction.test.ts`, the evaluator;
  - `surface/test/measure-plan.test.ts`, the operations and the three checks, on an N05 reconciliation and an N04 delayed hire (`surface/test/fixtures/measure-plan-stream.ts`), whose values are computed by plain arithmetic, not by the evaluator.

  Each rule was checked by planting its removal: all 29 planted removals fail a test.

## Alternatives

- **Trust the figure's value, as before.** Rejected: the canvas would show "recomputes" on code's word alone.
- **A formula language.** Rejected: a parser is more to get wrong than ten named operations, and named steps are what the canvas shows as the construction.
- **Store only a scenario's inputs, and recompute everything on read.** Rejected: the stream must carry the values the operator saw, so that a wrong recalculation is caught rather than silently corrected.
- **Refuse a difference that cites only the two figures' own records.** Rejected: it refuses N02's honest unresolved difference along with the plug (see Limits).
- **Carry a tolerance on each figure and check against it.** Rejected: the checker's tolerance is arithmetic. A business tolerance stated as a field the checker uses would let a run widen its own test; as a figure, it is built and shown like any other number.
- **Decimal arithmetic.** Not now: the library's numbers are within double precision. Revisit when a job must balance to the cent across sums in the billions.
