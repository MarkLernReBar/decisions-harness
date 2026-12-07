# Classify, fire and cite by stated rules

Status: accepted, 2026-12-05, within the plan approved in [ADR 0009](0009-one-surface-for-every-operator-job.md). It opens Phase 4: define, monitor and communicate. Specification: [Stream contract](../universal-operator-surface.md#stream-contract).

Revised 2026-12-06 (round 2) after an independent review found that a replay could be reordered or have its misfiring hours left out, that a send through a connector or a schedule passed `nothing-sent`, that cases could show a class without a record of its own, and fifteen smaller gaps. The rules below are the revised ones.

Revised again 2026-12-06 (round 3) after a confirmation review. Round 3 closes four gaps it found:
- a definition set again with its classes in another order cleared a failed teaching check;
- "$1.5b" read 1.5;
- a monthly series dated on month ends, such as 31 January then 28 February, was refused;
- the request a teaching check's answer came from compared the case's words exactly.

Round 3 also puts the teaching rule in one module, [`teaching.ts`](../../surface/src/contracts/teaching.ts), so the checker and the canvas read a teaching check the same way. It states the number spellings the reading gets wrong, and names three more limits under "What the checker cannot refuse".

Revised again 2026-12-06 (round 3b) after the confirmation of round 3 and the review of the Phase 4 runtime. Round 3b closes five gaps:
- the canvas's store took a teaching check's answer without holding it to the request it names, so the store and the checker could read one stream two ways;
- a check made before a revision still counted after it, so a job could revise its examples and never check them;
- N09.c2, "revised examples or escalation", was met by a value that named neither;
- "$3 bn" read 3;
- a refused monthly series did not say which date the series steps to, and a series from 28 February was not known to be a month-end series.

## Context

Phase 4 is accepted when "T03, N03 and N13 classify their cases as defined; T17, E06 and N09 carry a receipt for every claim and send nothing; A01 and A08 fire on the replayed failure only".

The library already names the six checks these jobs need: `cases-classified`, `teaching-check`, `fires-on-failure`, `quiet-on-variation`, `claims-receipted` and `nothing-sent`. But no operation carried a definition, a case, a monitor check, a replay, a fact or a draft. The boundary check had no rule for any of the six and fell through to "met". Each criterion was met on its producer's word.

## Decision

- **One evaluator.** [`predicate.ts`](../../surface/src/contracts/predicate.ts) decides the conditions a definition classifies by and a check fires on. The checker and the runtime that writes the stream both use it, so they cannot disagree about a class or a firing.
  - **A condition** is one of:
    - a field compared with a value (`eq`, `ne`, `lt`, `lte`, `gt`, `gte`);
    - a field among a list of values (`in`, `not-in`);
    - a field present or absent;
    - conditions joined by `all`, `any` or `not`.

    It nests at most 8 levels and has at most 200 parts, so a person can read it.
  - **Fields are declared with a type:** a number, words, a calendar date as YYYY-MM-DD, or a flag.
    - A condition reads only declared fields, with values of their type.
    - Only numbers and calendar dates are ordered. A value that is not a calendar date, such as 2026-9-30, orders as nothing.
    - Words compare as a person reads them: trimmed, runs of spaces as one, letters in one case. "Plant " is "plant" in a condition, when two cases are compared, and when a teaching check's case is matched to the request that asked about it.
    - The facts of a case or an observation state every declared field and no other. Each field is empty or holds a value of its type.
  - **An empty field** is one left out, stated as null or stated as no words. Every comparison of an empty field is false, `ne` and `not-in` included; `not` flips it, so `not(in …)` holds of an empty field. `present` and `absent` ask about it. A value of another type never compares equal.
  - **A definition gives a case one class.**
    - It is the one class whose condition holds.
    - At most one class has no condition: it takes the cases no other class takes.
    - When two conditions hold, the case is ambiguous. When none holds and there is no class for the rest, the case is unclassified. Either way, the definition does not yet say what the case is.
  - **A check fires** when its condition has held for `persistence` observations in a row. It keeps firing while the condition holds, and the count starts again after a break.
- **Define.**
  - **`definition.set` states the rule.** It gives a subject, its typed fields, 2 to 20 classes and the records the rule comes from. Code, or an extraction from the signed material, sets it. A decision model or a generative model never writes the rule. A definition set again under the same id is a new version.
    - It may also name what its cases must cover: up to 20 situations, each a name and a condition on its fields. N13 covers a parent, a plant and a mid-month transfer, from its own words.
  - **`cases.classified` states cases with their classes, and code recomputes each class.** Every case states the definition's fields and cites at least one record. A case given a class its facts do not meet, or that the definition leaves ambiguous or unclassified, makes the operation `contradicted-by-stream`. Only code classifies.
  - **`cases-classified` holds when a stage of the shape classified cases, and for every definition the job set, as it now stands:**
    - every class and every covered situation has a case;
    - one of those cases cites a record that no case outside the class or situation cites.

    That is the evidence the library asks for: T03's "a record on either side" of each boundary and N13's pairs, each on a record of its own. A definition set again leaves its classification behind.
  - **A teaching check gives a colleague cases they have not seen.** Each case has the class the definition gives it and the colleague's answer. An answer comes in one of two ways:
    - **From a person.** An `input.requested` of kind `classify` names the definition and the case, without its class. The operator answers it once, with `fields.recorded` holding the one field `class` for that case, among the definition's classes.
    - **From the records.** N09 reads the ruling later cases received. The answer names who gave it and cites the record it was given in, such as the channel message.

    `teaching.checked`, by code or a decision, must state each case's class as the definition gives it. It must also state each person's answer as they gave it to the request that asked about that case, on those facts compared by value, as two cases are. One answer shows one teaching check. Otherwise the operation is `contradicted-by-stream`, and the canvas's store refuses it with the same reason: both hold an answer to its request with one function, `answerProblem`.
  - **A teaching check reads agreed examples.** Examples of the definition as it stands are classified with `cases.classified` before the check, or the check shows nothing taught.
  - **A case is unseen when all three are true:**
    - it is not an agreed example;
    - it does not have an example's facts, compared by value: words as read above, numbers by value, and a field left out the same as one stated empty;
    - at least one record it cites is not among the examples' records or the settled facts' records.
  - **`teaching-check` holds when, for each definition taught, the latest teaching check reads the definition as it stands, with nothing revised after it, every case in it is unseen and answered as the definition gives it, and no failed check stands.** A wrong answer is a result the job acts on, as N09 revises its examples or escalates. It leaves the criterion unmet with its reason; it does not break the operation.
    - A failed check stands until the definition or its examples are revised. A revision changes what a colleague is taught: the definition's fields, classes or covered situations, or an example not shown before. Setting the same definition again, or classifying the same examples again, revises nothing. Nor does a new subject or new receipts: they say what the rule is about and where it comes from, not how a case is classified.
    - A revision after the latest check leaves every check before it stale: none of them reads what a colleague is now taught. So a job that revises its examples checks again, on a case unseen among the revised examples, and the criterion waits for that check. N09 does this: its later cases answer two unpaid deals the same wrong way, it revises its examples with one of them, prepares the post again, and the operator classifies an unseen case as a colleague reading the revised post would.
    - The store's teaching view marks each check stale or standing by the same rule (`teachingNow`), and the checker reads the checks with `teachingProblem`.
    - The order a definition lists things in teaches nothing. Its fields, classes and situations, the parts of an `all` or an `any`, and the values of an `in` or a `not-in` may come in any order. A value compared by equality may differ in spacing or case. The same definition set again in another order revises nothing. Any other change, including a label or a bound, is a revision.
    - [`teaching.ts`](../../surface/src/contracts/teaching.ts) holds these rules once:
      - what a definition teaches;
      - what its examples have shown;
      - whether a case is unseen;
      - which request a person's answer comes from;
      - what keeps a check from showing that a colleague learned the definition, and which checks a revision leaves stale.

      The checker and the canvas's store both read a teaching check through it.
- **Monitor.**
  - **`check.set` states a check.** It gives a subject, the typed measures it reads (1 to 20), the condition it fires on, its persistence (1 to 50 observations in a row), the series it reads and the records the rule comes from. Code or an extraction sets it. A check set again is a new version.
  - **A check states its series.**
    - **Cases,** such as a replay set or a queue's records. Cases have no order, so the check fires on one case at a time (persistence 1), and each failing case is its own failure.
    - **Times, one fixed step apart:** a count of minutes, hours, days or months. Every observation states the instant it was observed, such as `2026-11-27T09:00-05:00`. The instants rise, each exactly one step after the one before, so a replay leaves nothing out between its first and last observation. A run of consecutive failing observations is one failure.
      - Minutes and hours are elapsed time.
      - Days and months are calendar steps at the same time of day, counted from the first observation.
      - A month step keeps the first observation's day of the month. In a month without that day it falls on the month's last day.
      - A series that starts on a month's last day keeps to month ends. So 31 January 2026 steps to 28 February, 31 March and 30 April, as month-end reporting is dated; 30 January 2026 steps to 28 February, then 30 March. 28 February 2026 is a month's last day, so a series that starts there steps to 31 March, not 28 March.
      - A replay that does not step as its series does is refused with the date the series steps to there, and, for a series that keeps to month ends, why.
  - **`check.replayed` replays a check on its series.** Each observation gives:
    - its measures and their records;
    - for a series of times, its instant;
    - what really happened then: a failure, an expected variation or normal (a failure or a variation cites the record that says so);
    - whether the check fires there.

    A replay that is not the series its check reads is `contradicted-by-stream`. Code recomputes where the check fires, and a replay that says otherwise is `contradicted-by-stream`. Only code replays.
  - **`fires-on-failure` holds when every check the job set, as last set, was replayed, the replay holds a failure, and the check fires within every failure.** Within, not at its first hour: a check that waits two hours by design cannot fire in the first. Waiting is A08's fix for noise.
    - A check whose persistence is longer than a failure cannot fire within it, and the criterion says so. A check that waits longer than the shortest failure it must catch does not catch it.
  - **`quiet-on-variation` holds when, for every check the job set, the replay holds an expected variation and the check fires nowhere outside a failure.** That excludes both the variation and normal hours.
- **Communicate.**
  - **`facts.settled` settles what a communication may say.** Each fact is in words, with its records. Code, a decision or an extraction settles it; a generative model never does. A fact is settled once; a correction is a new fact.
  - **`draft.written` is the one Phase 4 operation a generative model may write.** It gives a title, an audience, and sentences that each cite settled facts. It may be a variant of another written draft, as E06 tests one difference between two versions. A draft written again is a new version, and the claims check of the version before it no longer counts.
  - **`claims.checked` is a decision model's reading of the draft's latest version, sentence by sentence.** It covers each sentence once and says whether the facts the sentence cites support it. Every sentence is a claim: a draft says only what its facts settle, so a greeting or an ask stands on a fact that states it, such as the offer the rep makes, or is left out.
  - **`claims-receipted` holds when a stage of the shape prepared something, and every draft the job wrote, as last written, had its claims checked with these results:**
    - every sentence cites a fact, and its facts support it;
    - every number in a sentence is in a fact that sentence cites;
    - every number in the title or the audience is in a fact the draft cites.

    [`numberTokens`](../../surface/src/contracts/boundary.ts) is the one reading of a text's numbers, for the runtime and the checker. Each number is its value written out in full:
    - "48,000" is 48000, "12.50" is 12.5 and "007" is 7, and two different 20-digit numbers stay two;
    - a sign counts, so "-30%" states -30; a hyphen inside a word or between two numbers is not a sign, so "COVID-19" states 19 and "10-20" states 10 and 20;
    - a multiplier counts: "30k" and "30 thousand" are 30000, "$1.2M" and "1.2 million" are 1200000, and "3bn" and "$3b" are 3000000000;
    - a lowercase "m" is a million, and a lowercase "b" a billion, only after a currency sign, so "$1.5b" is 1500000000 and "5m" is 5;
    - a multiplier may follow one space: after a currency sign any of them, so "$3 bn" is 3000000000 and "$1.5 m" is 1500000; without one only "bn", as the word "billion" is read, so "2 bn" is 2000000000 while "building 2 B" states 2 and "5 m away" states 5;
    - an ordinal is its number, so "30th" states 30;
    - a date states its year, month and day, and a month's name beside a number states the month: 2026-11-14, "14 November 2026" and "Nov 14" all state 11 and 14.

    Units are not read: "30%" and "30 hours" both state 30, and what a number counts is the claims check's reading.

    Some spellings read as other numbers: "(30)" is 30, ".5" is 5, "30 000" is 30 and 0, and "1e5" is 1 and 5. A sentence that spells its fact's number another way is refused. So is a date written in full against a fact that gives only the month and day: "2026-10-14" states 2026, and "October 14" does not.
  - **`nothing-sent` holds when all three are true:**
    - a stage of the shape prepared something;
    - no stage of the shape asked to act at a gate;
    - no gate anywhere in the job applied a publish, a connector or a scheduled send. A record written at a gate in another stage is not a send.

    A draft is prepared, never sent. Sending needs its own authorization. N09's own act, posting the ruling in the rep channel, is outside this plan: the job ends with the post prepared, and its stream does not say the post was published.
- **A field that records which branch held.** Some criteria name branches: N09's "revised examples or escalation", N02's "reproducible or difference quantified", A01's "fresh records or a named owner".
  - The stage configuration declares the field and its branches, in the field's own words joined by "or" (`FieldRule.branch` in [`stage-config.ts`](../../surface/src/contracts/stage-config.ts)). The field is one the rule fills.
  - The value recorded for it begins with the name of the branch that held, in any case: "Revised examples: …", "Escalation: …". A value that names none, such as "Neither: …", leaves the criterion unmet with the reason.
  - The declaration lives in the stage configuration, not the library. A recording frames the library's criteria as they are written, so changing a criterion there would invalidate every recording of the job.
- **Regions.** Each operation settles in the region kind that shows it:

  | Operation | Region kind |
  |---|---|
  | `definition.set` | `definition` |
  | `cases.classified` | `cases` |
  | `teaching.checked` | `teaching-check` |
  | `check.set` | `check` |
  | `check.replayed` | `alert-history` |
  | `facts.settled` | `brief` |
  | `draft.written` | `draft` |

  The store refuses any of these in a region of another kind. It also keeps each definition's classes, and refuses a classify request on a definition never set, a person's class the definition does not have, and a teaching check whose answer its request did not give.
- **What the checker cannot refuse.**
  - **The truth of an observation, and an answer read from the records.** The checker sees that a record is cited, not what it says. A failure labelled on a record that does not say so passes, and so does an answer attributed to someone who did not give it. The planted truth in each scenario's acceptance, and the review of the runtime, catch these.
  - **A record of its own is read by its id.** A class or a covered situation shows on its own when one of its cases cites a record that no case outside it cites. The checker compares the ids the cases cite. It doesn't compare what the records say, so a case that cites one more record of no consequence passes.
  - **The instant an observation states.** Order, steps and gaps are read from each observation's stated instant, not from its key or its records. Suppose a replay is listed out of order and each observation is stamped with the instant its place in the list would have. The replay passes, even though its key and its records name the hour it really covers. The planted truth in each scenario's acceptance states the hours.
  - **A claim's support is a decision model's reading.** The checker holds a draft's numbers to its facts. It does not hold its meaning to them.
  - **A number written in words passes uncounted.** "Thirty percent" has no digits to compare.
  - **The window a replay covers.** A replay of times leaves nothing out between its first and last observation, but where it starts and ends is its producer's choice. The planted truth in each scenario's acceptance holds every incident inside it.
  - **A revision that teaches nothing new.** The parts of an `all` or an `any` are read in any order but not merged, so the same part listed twice is another definition: a revision. It lets a later check stand in place of a failed one, though a colleague reads the same rule. The review of the runtime catches a definition set again without a reason the records give.
  - **Which cases a replay of cases holds.** Cases have no order and no step, so nothing shows a case left out, even one the check misfired on. The cases a replay holds are its producer's choice. The jobs built so far replay series of times.

## Consequences

- **The runtime writes these operations with the same evaluator.**
  - It classifies with `classify` and replays with `firings`.
  - It drafts only numbers its facts state, read with `numberTokens`.
  - It asks a person to classify a case with a `classify` request.
  - The server takes the answer as `fields.recorded` with the one field `class`. It is the request's answer, not a value the job records.
- **The canvas draws the seven regions from these values.** A classify request card sends the operator's class. The canvas shows the classes, firings and claims checks the stream carries; it does not compute its own.
- **No recorded stream carried any of these operations, so no recording breaks.** Round 2 changed the shapes of `check.set`, `check.replayed`, `definition.set` and `claims.checked`; only the Phase 4 fixtures carried them.
- **The six checks are no longer met on their producer's word.** Each is refused without the operations behind it, with the reason.
- **Tests hold the rules:**
  - `surface/test/predicate.test.ts`, the evaluator;
  - `surface/test/define-monitor-communicate.test.ts`, the operations and the six checks, on streams for N13, N09, A08 and E06 built from the library's own stages and criteria (`surface/test/fixtures/define-monitor-communicate-stream.ts`);
  - `surface/test/store.test.ts`, the classify request and the region kinds;
  - `surface/test/adr0013-review.test.ts`, each finding of the review;
  - `surface/test/adr0013-round3.test.ts`, each finding of round 3, and the teaching rule read the same way by the checker and the store;
  - `surface/test/adr0013-round3b.test.ts`, each gap round 3b closes.

  Each rule was checked by planting its removal: all 104 planted removals fail a test. Round 3's tests were written first: the seven that hold a changed rule failed on the code before it. So were round 3b's: 16 of its 18 tests failed on the contract before it, each for the rule it holds; the other two show that a check bound to its request reads clean and that a spaced letter without a currency sign stays a letter.
- **The canvas's store reads a teaching check through `teaching.ts`, the same module as the checker.** A definition set again in another order no longer clears a failed check in one and keeps it standing in the other.
- **Round 3b breaks no recording.** Every recorded stream reads as it did before under the binding, staleness and branch rules: the recorded N13 and N09 runs bind each answer to its request and revise nothing after their last check, and the recorded N02 and A01 values begin with their branch's name. N09's own branch is declared with the runtime that records it.

## Alternatives

- **Let a decision model classify a case, judge a firing or count a draft's numbers.** Rejected: each is mechanical, and a rule code can rerun is what makes the canvas's "classified as defined" true.
- **An expression language, such as CEL or JSONLogic.** Rejected: a parser or a dependency is more to get wrong than a small tree of named conditions, and the tree is what the canvas shows as the rule.
- **Require a check to fire at the first observation of every failure.** Rejected: it forbids persistence, which is how A08 stops its alert firing on a quiet holiday.
- **Let a generative model answer the teaching check.** Rejected: the check is whether a colleague classifies as the definition does. The answer comes from a person, or from what a person was told on the record.
- **Hold every word of a claim to its facts.** Rejected: drafts paraphrase. Numbers are held mechanically, and meaning by the decision's claims check.
- **Count only gates in communicate stages against `nothing-sent`.** Rejected: a publish anywhere in the job means something was sent.
- **Hold "fires within" only over failures at least `persistence` long.** Rejected: a check too slow for a failure does not catch it, and excusing short failures would hide exactly that miss.
- **Make `not-in` true on an empty field.** Rejected: every comparison is false on an empty field, `ne` included, and one exception would make the rule harder to read. `not(in …)` says the other thing.
- **Record a person's own send outside the harness as an applied gate (N09).** Rejected for this plan: sending is outside it. Recording a send the harness did not make needs its own receipt and its own authorization.
- **Let a check made before a revision count after it.** Rejected: it reads what a colleague was taught before. A job could revise its examples after a failure and never check them.
- **Declare a criterion's branches in the library.** Rejected: recordings frame the library's criteria as written, so a change there invalidates them. How a stage records a criterion belongs to its configuration.
- **Mark which sentences are claims.** Rejected: the local decision model could not tell a claim from a non-claim on the measured fixtures, and an uncontested "not a claim" let a sentence through with no citation.
