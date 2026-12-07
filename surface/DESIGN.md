# Operator cockpit: design direction

Mode: **Operate**. The person is a GTM operator running a consequential job on CRM records:
screen accounts, trace why a lead went to the wrong rep, change routing behind a gate, prepare
a hand-off, define and monitor an alert. They succeed when the job reaches its done-when state.
Every claim must trace to a record, nothing is written without their approval, and nothing is sent.

ADR 0018 records the decision. This file is the working spec. Tokens are in `src/canvas/tokens.css`.

## The idea: show the job, not a feed

The stream carries the job, but it is not the interface. A feed of cards in arrival order makes
the operator scroll and re-read to answer four questions. The cockpit answers each one in a fixed
place.

| Question | Where it is answered |
|---|---|
| What was asked, and what does done look like? | **Spine:** the request, the material and the **Done when** contract, each criterion ticking as it is met |
| Where is it now? | **Spine:** the program track with a live cursor. **Work:** the stage sections, each with its state and time |
| Does it need me? | **Spine:** a blue *Your turn* entry that jumps to the open request or gate. The controls stay in the region with their evidence |
| Can I trust this? | **Provenance** on every value (who made it) and the **evidence inspector** (the records it came from). At the end, the **proof sheet** |

## Layout

The root is `<main class="canvas" data-layout="cockpit">`. It is a grid:

```
┌ top bar (52) ─────────────────────────────────────────────────────────────────────┐
├ spine (312) ──┬ work (fluid, content max 880) ─────────────┬ inspector (400) ─────┤
│ title, state  │ stage section 1                            │ evidence for the     │
│ request       │   region sheets, hand-offs, requests       │ selected value       │
│ Done when     │ stage section 2 …                          │                      │
│ Program       │ outcome line + proof sheet                 │                      │
│ Your turn     │                                            │                      │
│ Provenance    │                                            │                      │
└───────────────┴────────────────────────────────────────────┴──────────────────────┘
```

- **1440 px and up:** the inspector docks as the third column when it is open.
- **1100 to 1439 px:** the inspector floats over the right edge of the work column as a drawer with `--shadow-float`.
- **Under 1100 px:** the spine becomes a band above the work column, in two columns (the contract, then the program).
- **Under 700 px (phone):**
  - One column, with a sticky summary bar: the title, the state, `N of M met`, and Your turn.
  - The contract stays inline in the flow. Criteria must stay visible, because the checks count them.
  - The inspector is a bottom sheet. Pulling it 110 px down, or flicking it faster than 0.11 px/ms, closes it.
- **The inspector:** a closed inspector is not in the DOM. Nothing may extend past the right edge of a 390 px viewport, and the checks measure every `.canvas *`.

## Type

- **Baskervville** (`--serif`, bundled, never fetched). Use it only where the job speaks as a document: the job title (30/34), stage titles (19/24), proof numerals (48/52), and the start view headline (40/44).
- **UI sans** (`--sans`). Body 13.5/20, meta 12/16. Labels are 11/14 at 600 weight, uppercase with 0.06em tracking, and used sparingly: no more than one label per block.
- **Mono** (`--mono`) for record ids, digests, field names and excerpts. Use 12/18.
- Numbers use `font-variant-numeric: tabular-nums` everywhere.
- Headings use `text-wrap: balance` and prose uses `text-wrap: pretty`.

## Colour

- **Planes:** `--paper` (the app), `--spine` (the left rail), `--plane` (sheets), `--plane-2` and `--sunk` (inset rows and table heads).
- **Ink:** `--ink` (text), `--ink-2` (secondary), `--ink-3` (muted, 4.5:1 minimum; all small text), `--ink-4` (marks and numerals of 24 px or more only, 3:1 minimum; never small text).
- **State:** `--met` (sage) for a met criterion, `--open` (amber) for open, `--fail` (red) for a failure. *Stopped* is ink with a hatch.
- **Provenance:**

  | Word | Producer kind | Hue token | Shape |
  |---|---|---|---|
  | computed | code | `--p-computed` | square |
  | read | extraction | `--p-read` | ring |
  | decided | decision | `--p-decided` | diamond |
  | written | generation | `--p-written` | triangle |
  | you | operator | `--p-you` | dot |

  Use `provenanceOf(by)` from `src/canvas/provenance.ts`, and draw the mark as `<span class="pmark" data-p="decided">`.
- **Blue means you.** Anything waiting for the operator (Your turn, an open request, a pending gate's frame) uses `--p-you`. Nothing else is blue.
- **Light and dark** come from the same tokens. Dark follows the device unless `data-theme` pins it. The top bar's toggle pins it for as long as the page is open; nothing is kept in the browser's storage.

## Surfaces

- **No card in a card.** A stage is a section with a header rule. A region is a *sheet*: `--plane`, a 1 px `--line` border, `--r-sheet`, no shadow.
- **Sheet header:** a kind label, the title, and on the right the region's provenance micro-bar and a receipt count.
- **Floating layers** use `--shadow-float`: the inspector drawer, the phone sheet and the keymap.
- **Radius** is concentric: an inner radius equals the outer radius minus the padding.

## Provenance view (key P)

`.canvas[data-provenance="on"]` tints every element that carries `data-by="<word>"` with its `--p-<word>-tint`, and draws a 1 px inset outline in its hue. No coloured leading rule. The spine's provenance meter becomes the legend.

- Switching the view is a colour change only, under 150 ms. Layout never shifts.
- Off is the default.

## Evidence inspector

Every producer shown, in the inspector, the provenance view and the proof sheet, is the item's own: the store keeps the `by` of the op that made each row, event, cause, read-back and check, and each check's evidence. Nothing is attributed by the region's latest producer.

- **Opening it:** click any element with `data-evidence`, or focus it and press Enter.
- **What it shows:**
  - the value, and where it sits: the stage's number and its card's heading ("Stage 4: Fixed rule · known failures and prospects"), or "Done when" for a criterion;
  - who made it (the provenance mark, the producer word, the model and the purpose);
  - the criterion it serves;
  - the decision or reason;
  - each receipt: source, record id, field, and the excerpt with the field's value marked;
  - every other item citing one of the same records ("Also cited by"), each with its place, and a recorded value with its value too (its title is its question and field, which every answer to that question shares). A ledger row is titled by its record; when two rows of one ledger share a record, each takes the stream's key for it ("Cinderfell Fabrication (line 18)"). No entry reads the same as the item it is listed on.
- **Keys:** ↑ and ↓ move between items in the same region, N goes to the next item with the same decision, and Esc closes the inspector.
- **Selection:** the selected element keeps a 2 px `--p-you` outline while the inspector is open. Following an entry under "Also cited by" selects that item and moves focus to it, as ↑, ↓ and N do, so the keys keep working.

## Proof sheet

When `job.ended` arrives, a proof sheet follows the outcome line.

- **Contents:**
  - the outcome in Baskervville numerals (`6 of 6 criteria met`);
  - every criterion with its evidence and who checked it;
  - the producer breakdown as one segmented bar;
  - each write applied, with its read-back;
  - each hand-off prepared and *not sent*.

  It shows no time taken: no op carries a timestamp, and the runtime sends no stage duration.
- **Stopped, failed or refused:** the criteria not reached are hatched, and the sheet says what was kept.
- **Copy as Markdown** puts the same content on the clipboard. Print gives a clean single page.

## Rewind (ADR 0019)

The run as a strip of steps. Each slot is one operation, in the hue of who made it. Marks above the strip show stage starts (numbered), questions to the person (a blue diamond), their answers (a blue dot) and the end (an ink square). Each criterion check is a tick under the strip: green when met, red when not.

- **Where it sits:** in the replay bar once the job is framed, to the right of Pause and Replay, or under the composer in a live run. It sticks under the top bar, flush on the page's paper, with a 1 px rule under it.
- **The caption** under the strip shows the step number, the producer mark and word, and one sentence made only of what the operation carries. Resting the pointer on the strip previews another step's caption, and a 1 px ghost line marks that step.
- **The head** is a 2 px ink line with a 12 px knob on the strip. Steps after it are covered with the paper colour at 68%.
- **Keys** (on the focused strip): ← and → move one step; Shift with ← or → moves to the mark before or after; Page Up and Page Down move a tenth of the run; Home goes to the first step and End goes to now. A click or drag lands on the nearest step, or on a mark within 6 px.
- **Rewound:**
  - The page draws that step's state and scrolls the step's place into view.
  - The spine and the flow are inert.
  - The inspector closes.
  - **Now** returns to the run as it is.
- **Phone:** Now joins Pause and Replay on the first row, and the strip takes the full width.
- **Motion:** none of its own. While rewound, `data-still` on the root holds every entrance, stamp, roll and carry.

## Motion (ADR 0008 holds)

- **What may move:** one-shot motion started by an op or a person, using WAAPI or CSS transitions on transform, opacity and colour only. No keyframes, loops or timers.
- **Under reduced motion:** only opacity or colour changes, each 150 ms or less.
- **New moves:**
  - the inspector drawer slides 16 px and fades (240 ms, `--ease-out`);
  - the phone sheet rises from 100% (320 ms, `--ease-drawer`);
  - the program cursor glides (320 ms, `--ease-move`);
  - Your turn arrives with a fade and one ring;
  - the provenance view is a colour transition only.

## What must not change (the acceptance checks depend on it)

- **The root:** `.canvas`.
- **The outcome:** `.outcome` is the first outcome element and its text is unchanged.
- **The job and criteria:**
  - `#job .state` keeps its `data-tone`.
  - `.criterion` is drawn exactly once per criterion, visible, with `.box svg`.
- **Requests and gates:**
  - Each `[data-request]` keeps its buttons inside it.
  - Gate buttons stay inside their `[data-region]`.
- **Region markup:** the region class names and data attributes the browser checks read stay as they are.
- **Fonts and network:** no request leaves the origin, and fonts are bundled.
