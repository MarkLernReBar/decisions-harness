# The canvas is a job cockpit, not a feed

## Context

Through Phase 4 the canvas was one 720 px column of cards in arrival order. It used the same tokens as the workspace it replaces, so side by side the two looked alike. On a wide screen it used a third of the width. The job's contract (Done when), its place in the program and anything waiting for the operator all scrolled out of view as the work grew.

The canvas study (version 2), which Mark approved, gave the workspace an evidence inspector, a question about one record, a hatched Stop, an unassigned-first reorder, an attachment peek, a calculator scrub, view transitions and a phone sheet (ADR 0008). The canvas carried over the row stamp, the waiting slots, the deciding band, the rolling tally and the name carry. It did not carry the rest. Phase acceptance counted jobs reaching done-when, so it never noticed.

The stream already says who made every value and which records back it: `by` on every op, and `receipts` with source, record, field and excerpt. The canvas showed that as small text.

## Decision

The canvas is a cockpit with three columns: a **spine** (the request, Done when, the program, Your turn and provenance), the **work** (stage sections of region sheets, hand-offs, requests and the outcome), and an **inspector** (the evidence for the selected value). Below 1100 px the spine becomes a band. Below 700 px the layout is one column with a sticky summary bar, and the inspector becomes a bottom sheet. `surface/DESIGN.md` is the spec.

- **Provenance** is drawn as a hue and a shape for each producer word (computed, read, decided, written, you). The provenance view (P) tints every value by its producer.
- **Blue means the operator.** Only things waiting for the operator are blue.
- **Evidence** opens from any value that carries receipts. It shows the producer, the criterion, the decision and each receipt's excerpt.
- **A proof sheet** follows the outcome line. It lists every criterion with its evidence, the producer breakdown, each write with its read-back, and each hand-off marked not sent. It shows no time taken: no op carries a timestamp. It can be copied as Markdown.
- **Things that stay:**
  - the markup the acceptance checks read (`.outcome`, `#job .state`, `.criterion`, `[data-request]`, gate buttons inside `[data-region]`, and the region classes);
  - one root `.canvas`;
  - bundled fonts, with no request leaving the origin;
  - ADR 0008 motion, including reduced motion.
- **No new runtime dependency.**

## Consequences

- **What it shows the operator:** the contract and the next thing they owe stay in view for the whole job. Every value says who made it, and one click shows the records behind it. The end of a job is something they can forward.
- **CSS:** `canvas.css` keeps the region styles; `tokens.css` and `cockpit.css` own the shell. Region styles read the new tokens through the old names until each region is restyled.
- **The browser checks still hold:** the 390 px overflow rule, the motion recorder, reduced motion, dark and phone. A closed inspector is not rendered, so nothing sits off-screen.
- **The store keeps who made each item.** The stream already carried the producer of every row, event, cause and read-back, and who checked each criterion with the evidence it cited; the store kept one producer per region and dropped the rest. It now keeps them, in additive fields (`rowBy`, `eventBy`, `causeBy`, `ReadbackState.by`, `CheckedCriterion`, and `by` on a narrative field, a gate's answer, a divergence and a scenario's recalculated steps). A region's header names the producers of what it shows (`regionMakers`): every item the region holds, whether kept on the region or in the job's figures, reconciliations, definitions, classifications, teachings, checks, replays, facts, drafts and claims that name it; the region's opener only when it holds nothing yet. No stream or contract change.
- **Ask about this record** (ADR 0008) is not carried. In the workspace it scoped a question to one record. The job runtime has no scoped question yet, and adding one changes intake. That is a separate decision.

## Alternatives

- **Polish the column.** This keeps the scanning problem: the contract and Your turn still scroll away.
- **A chat thread of assistant-ui messages.** A job is a program of typed ops with a contract, not a conversation. Messages would hide the structure the stream already has.
