# Rewind shows the run as it stood at any step

## Context

The cockpit (ADR 0018) shows a job as it is now: the contract, the work, the evidence behind each value and, at the end, the proof. To trust a run an operator also asks how it got there. What did the job know when it held a registrant? What had been checked before the change was asked for? Which steps were a model's decisions and which were code? The end state cannot answer, because later steps cover earlier ones.

The stream already holds the answer. It is an ordered log of typed operations, each carrying who made it, and the store is a pure fold over that log (`apply`). The state after any step can be recovered exactly, without guessing.

## Decision

The store keeps every step, and the canvas can show the run as it stood after any of them.

- **The store** keeps each operation that changed the state, with the state it produced (`RunStep`, `JobStore.getSteps()`). It makes a new list after each step, and `reset` empties it. A line the schema rejects is not a step, and neither is an operation the reducer refuses: the page shows that error at now, but nothing happened at that step, so no kept step carries an error. `apply` never changes a state it was given, so every kept state stays as it was. `test/store-history.test.ts` checks this by deep-freezing each kept state across every recorded stream.
- **The strip** sits in the replay bar once the job is framed, or under the composer in a live run. It stays under the top bar while the page scrolls.
  - The run is drawn as one slot per step, in the hue of whoever made the step.
  - Marks above the strip show where each stage starts, where the run asked the person, where the person answered, and the end. Each criterion check is a tick under the strip, green when met and red when not.
  - Under the strip, a caption gives the step number, the producer word and one plain sentence. The sentence uses only what the operation carries, with one case per operation kind and an exhaustive switch (`src/canvas/rewind/rewind.ts`).
- **Moving through the run.**
  - The strip is a slider (`role="slider"`). The arrow keys move one step, Shift with an arrow moves to the mark before or after, and the Page keys move a tenth of the run. Home goes to the first step and End to now.
  - Clicking or dragging the strip lands on the nearest step. Within 6 px of a mark, it lands on the nearest such mark's step instead.
  - Resting the pointer on the strip shows the caption for that step without moving the view.
  - **Now** returns to the run as it is. Focus stays on the strip, so a keyboard user keeps their place. While the run as it is waits for the person (a gate or a request it can still take an answer to, so it has neither failed nor ended), Now carries the person's mark and says that the run is waiting for them. The spine's Your turn and the top bar read the same list (`src/canvas/turn.ts`).
- **What the page shows while rewound:**
  - It draws the state from that step: the spine, the stage sections, the regions, the top bar's count and the provenance meter. It also scrolls the step's place into view.
  - The spine and the flow are `inert`. They can be read but not answered, so no gate, request or button acts from an earlier step.
  - The inspector closes, because it reads the run as it is.
  - The top bar's Your turn button and the Y key are off, because they act on the run as it is.
  - No error card is drawn, because no kept step carries an error.
  - The provenance view (P) still works.
- **Motion.** Nothing on the strip moves by itself, so there are no transitions, animations or timers. While rewound, and in the one frame that returns to now, the canvas root carries `data-still`. Every motion function in `motion.ts` then returns early, as does every other animation the canvas starts (the inspector sheet settling, the proof sheet's Copied fade), and CSS transitions are off under it, so regions appear and leave as the step says, with no entrance, stamp, roll, carry or easing between two past states.
- **The run carries on underneath.** A live run or a replay keeps receiving operations while the person looks back. The strip grows, and answers, gates and the replay's buttons act on the run as it is.

## Consequences

- **Costs.**
  - Memory: one state reference per step. Each fold shares structure with the step before it.
  - Time: folding and freezing all 5,198 operations in the 96 recorded streams takes about 0.1 s in all.
- **The acceptance checks are unchanged.** They read the page at now, which is the default and the state at the last step.
- **The browser check** (`test/browser/rewind_check.py`) folds the recorded stream apart from the page (`rewind_expect.ts`) and compares every mark, keyed step, drag and hover with that fold, including the caption sentence and the producer word. It also checks that the past is inert, that nothing animates or transitions while rewound, that the view holds while later steps arrive or while the run waits at each of its holds, that Now puts back the page it left, ADR 0008 under reduced motion, and 390 px.
- **What an earlier step shows:**
  - It contains only what the stream had delivered by then.
  - A request card that was not yet drawn at that step is not on the page. Text typed into a card that unmounts this way is not kept.
- **A replay answered differently from its recording** (for example, approving a gate the recording declined) still ends with the recorded steps. Rewind makes this visible but does not change it.
- **No new dependency.**

## Alternatives

- **Re-fold from the start on every move.** The result is the same, but the cost is O(n) on each pointer move. Kept steps cost nothing to show, and the immutability test makes them safe.
- **Play the view forward from a step.** This needs a timer to drive what is shown. ADR 0008 keeps timers on delivery only, and the replay's own Replay button already plays from the start.
- **A snapshot every N steps.** This uses less memory but needs more code. It is not needed at the sizes the streams have.
