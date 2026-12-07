# Show live work as a ledger with one-shot, event-driven motion

## Context

While a request ran, the live panel listed status lines and a preview table. It promised no animation: its stylesheet defined no keyframes, its only animation declaration was `none !important`, and its script used no timers. When the result arrived, it replaced the panel in one jump. The steering toolbar was mounted below the panel, so during a long run it was out of view. A person could not see which record was being decided, which records were waiting, or what Stop had left behind.

The canvas delivery study (version 2) tested a different shape. Records hold their place in a ledger, the decision moves down it, and each outcome is written into its row. In the study, steering visibly reordered the queue and Stop left an honest account of what was decided. Porting that into the workspace changes the panel's no-animation convention. This record states the new convention.

## Decision

Live work is shown as a ledger. Motion in the workspace is one-shot and event-driven: a stream event or a person's action starts it, and it runs once.

**Rules for motion**

- Motion uses the Web Animations API and CSS transitions only. There are no `@keyframes`, no infinite or repeating animations, and no timers or animation-frame loops. `live-surface.test.mjs` and `evidence-inspector.test.mjs` check the source for these.
- Entering and feedback use `cubic-bezier(0.23, 1, 0.32, 1)`. Movement on screen (a reorder, a label carried to the composer) uses `cubic-bezier(0.77, 0, 0.175, 1)`. The phone sheet and the composer's glide to a new place use `cubic-bezier(0.32, 0.72, 0, 1)`.
- Motion follows a change; it never holds one back. The page and the saved state change inside the event or action that causes them, and the animation starts from that new state.
- Under the device's reduced-motion setting, nothing moves. Each change becomes an opacity or colour change of 150 ms or less. Scrolling is instant, and nothing flies, rolls, scales or blurs. Dragging a calculator label and pulling the phone sheet still work, because those are the person's own movements.
- The ledger is driven by typed fields from the server, not by parsing status text:
  - the `work-preview` plan event carries `slots` (the waiting records and their known cells) and `decisionFields`;
  - a `deciding` stage names the record being decided as `deciding: {index, key}` and carries the whole-run `tally`. Records are decided one at a time, so when it arrives the record before it is decided;
  - each `rows` stage carries `processed` and a per-outcome `tally`. A row is published as soon as it joins the first 40 decided rows; past those, the counts are refreshed every five decisions.

**What each surface does**

- **Live ledger** (`live-surface.js`):
  - Waiting rows appear with a short stagger.
  - A band follows the record being decided.
  - A decided row's cells ink in column by column, and its outcome label is stamped.
  - A record the run has moved past reads *Decided* until its row arrives in a later batch, then takes its label in place. Stop keeps it as decided.
  - Counts per outcome roll to their new number.
  - A steering amendment moves the waiting rows to their new places with a 460 ms FLIP reorder. FLIP measures each row's old and new position and animates only the difference. The row being decided stays first.
  - Stop marks every unstarted row *Not reached* with a hatch. It states "Stopped after N of M records were decided. These rows were not saved." The panel stays until it is dismissed.
- **Hand-off and changes of work** (`workspace.js` `changeView`):
  - The result replaces the live panel in one synchronous update, which finishes the panel and renders the answer, so nothing below it jumps. Starting new work and opening saved work go through the same function.
  - The change is complete when the action returns. A reload, a keypress or a script that reads the page straight afterwards sees the new work.
  - Then, with full motion, the work area eases in from 30% opacity over 220 ms, the stage heading blurs in over 320 ms when its words changed, and the composer glides from its old place (FLIP, 420 ms). Reduced motion keeps only a 150 ms fade of the work area; a hidden tab gets no motion.
  - The object panel's existing reveal is kept.
- **Evidence inspector** (`evidence-inspector.js`):
  - A row's evidence shows the decision, the criterion that decided it, and each supplied line it read, with the cited fields marked.
  - A file with no matching record says so in amber.
  - ↑ and ↓ move between rows, N goes to the next row with the same decision, and Esc closes the inspector when it is on screen. Evidence that was open stays open, without replaying its entrance, whenever the panel is redrawn. It is drawn once the redrawn panel is open, so the panel's reveal does not replay either.
  - The evidence region sits under the table.
  - Narrative cells preview four lines.
  - At 560 px and narrower, the inspector is a bottom sheet. Pulling it 110 px, or flicking it faster than 0.11 px/ms, closes it.
  - The object panel's reveal leaves an identity transform on the panel, and a transformed ancestor would hold the fixed sheet inside itself. While the sheet is open, a `:has()` rule removes that transform at once, without a transition, so the sheet is in place from its first frame.
- **A question about one record:**
  - **Ask about this record** carries the record's label from the inspector to a chip beside **Attach**. The chip takes the place of the material count, and the question field names the record.
  - The request sends only that record and its evidence, as the source `selected-record`, with no history and no previous object. The scope is fixed when the question is sent: a run steered while it is going is re-sent with the scope it started with, whatever the chip shows by then.
  - The answer is a reply titled by the record. If the server returns a one-row table with it, the table is not saved as a revision, because it would replace the worklist. The record's text is not kept as reply material, and the question and answer are kept in this session's earlier turns but marked so they are never sent as history, because they quote the record.
  - The scope covers one question: it ends when its answer arrives, unless the person chose a record again while it ran.
  - While the question is scoped, the "Continuing …" row is hidden. While a saved skill is set to run, the composer belongs to that skill and **Ask about this record** is not offered.
  - The excerpt of what is sent says when it is cut short; the whole record is still sent.
- **Composer:**
  - **Ask** and **Stop** cross-fade.
  - A draft typed during a run is kept, and the hint reads "Draft kept · send when this run ends".
  - When the run ends with a draft ready, one ring is drawn around **Ask**.
- **Attachments:**
  - A table is named by its shape, for example "6 rows · 4 columns". Material counts as a table only when every record is as wide as its header; blank lines are not records, and a note whose first line holds a comma stays a note.
  - A pasted table takes its title from its headers.
  - Hovering an attachment shows a peek of its first three rows and four columns.
- **Calculator** (`canvas-tools.js`):
  - A derived value rolls to its new text.
  - A percentage result has a meter.
  - Dragging a number field's label sideways changes the value by one step every 6 px; half a step rounds away from zero in both directions.

## Consequences

The panel's static promises still hold, and its tests still check them: no keyframes, `animation: none !important` as the only animation declaration, no timers, no HTML insertion, no storage. These checks were added:

- `live-surface.test.mjs` also rules out loops, repeat counts and animation-frame callbacks.
- `live-surface-browser.test.py` now checks every element inside the panel under reduced motion, including scripted animations. Only opacity and colour may change, in 150 ms or less.
- `saved_state_browser_test.py` checks that a change of work is in place when the action returns: New work survives a reload made at once, text typed right after opening saved work is kept, and the result is in the page when its stream ends. On New work the work area fades in, the changed heading blurs across and the composer glides; under reduced motion only the 150 ms fade plays.
- The same file checks the record scope: a scoped question stays out of later requests, a steered run keeps its scope, an answer ends only the scope it was asked with, the question is not offered while a skill is armed, and the excerpt says how much more is sent. It also checks that a note with a comma is not labelled a table, that a blank CSV line is not a row, and that evidence open before any redraw (a full one, or switching a view to a table) is still open, closes with Esc, and does not replay its entrance. With evidence open on a worklist, a redraw starts no transition on the panel, and on a phone the sheet sits on the bottom edge from its first frame.
- `live-surface.test.mjs` replays a long run's batched timing, and `relational-work.test.mjs` checks that every shown row is published before the next record starts.
- `evidence-inspector.test.mjs` checks that a redraw of twelve attachments parses none of them again, and that the table cache is bounded. `canvas-tools.test.mjs` checks scrub rounding in both directions.

Movement keeps to transform and opacity. The exceptions are:

- colour changes on cells;
- the band's height;
- a one-time background wash on a decided row, which is skipped under reduced motion;
- the ring around **Ask**, which becomes a fade under reduced motion.

The phone sheet depends on `:has()`.

A scoped answer exists only as a reply. To keep it, the person asks again about all material. Answers remain the local model's, and this change does not alter them.

## Alternatives

- **Keep the panel static.** Status lines cannot show which record is decided, which are waiting, or what steering changed. This was rejected.
- **Keyframe pulses, shimmer or looping indicators.** They run without any event, cannot be interrupted, and would contradict the panel's promise that progress is never fabricated. This was rejected.
- **Morph the ledger into the result table.** The result's columns and order can differ from the ledger's. The existing panel reveal is kept, and `workspace_browser_test.py` still asserts it.
- **The View Transitions API for changes of work.** This was implemented first and then removed. Its update runs a frame or more after the action, once the old page has been captured. In that gap a reload straight after New work saved the old work again, so the next request still carried the old object (`canvas_journey_test.py`, `crm_sandbox_journey_test.py`). Text typed in that frame was overwritten (`first_visit_browser_test.py`). The result was not yet in the page when its stream ended (`skill_journey_test.py`). Applying the change early on the first key or press did not cover reloads or scripts that read the page. The motion now follows a synchronous change instead. It keeps the fade, the heading blur and the composer's glide, but loses the cross-fade of the old view.
- **A tether from the inspector to its row, as in the study.** It was not ported, because the workspace shows evidence under the table rather than beside it.
- **Save the scoped answer's one-row table as a revision.** It would hide the worklist the question was about. This was rejected.
