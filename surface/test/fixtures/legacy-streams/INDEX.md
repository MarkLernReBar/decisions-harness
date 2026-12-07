# Recorded /api/work streams

Every stream POST /api/work emitted, one file per recorded run. Recorded 2026-12-05 from the local workspace at http://127.0.0.1:59560 (node prototype/live.mjs, Qwen3-4B-Instruct-2507 and Qwen3-Reranker-0.6B). No external service was contacted. "Route" is the module that produced the answer when the stream or its request makes it identifiable, otherwise unknown; it matches `route` in `../legacy-corpus.ts`, which the adapter test uses to attribute an answer's producer.

| File | Request summary | Route | Where it came from | Date |
| --- | --- | --- | --- | --- |
| `canvas-snapshot.ndjson` | Which leads have no assigned owner? One row per lead with id, account, owner and age. | work-object-composer (from statuses) | project root canvas_last_events.jsonl | 2026-12-05 |
| `fresh-board.ndjson` | Make this a board grouped by Stage. | work-object-composer | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-error.ndjson` | A saved rule run with no records attached (rejected before streaming). | request-validation | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-first-turn.ndjson` | No sources and no revision: the intake check decides what the request needs. | first-turn | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-memo.ndjson` | Short memo with the decision and the open question from a note. | small-composer | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-partial.ndjson` | A request carrying coverage notes: an explicitly partial evidence object. | coverage-partial | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-purchasing.ndjson` | Editable purchasing comparison: plan minus actual and a total. | compose-tool | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-quote-tool.ndjson` | Editable quote margin calculator (gross profit and margin). | compose-tool | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-relational-steer.ndjson` | Inbound queue review: one row per lead ID, joined and decided, steered with Unassigned first. | relational-work | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-sample-hire.ndjson` | Compare signed plan and delayed-start scenario by month for rep J-14. | small-composer | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-sample-launch.ndjson` | Short launch brief from a fictional note. | small-composer | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-sample-triage.ndjson` | Which inbound exceptions need action today? Make a handoff with an owner and a reason. | register-result | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-skill-draft.ndjson` | Draft a rule from the operator correction (skillAction draft). | skill-draft | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-skill-run.ndjson` | Triage this week's trial packet with the approved rule (skillAction run). | skill-run | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-snapshot.ndjson` | Show each account with its account name and owner (one cnx- snapshot). | connector-display | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-stated-policy.ndjson` | A stated rule against a lead export. | work-object-composer | live POST /api/work (this recording) | 2026-12-05 |
| `fresh-view.ndjson` | A layout follow-up on a saved object, with no new material. | design-view (layout only) | live POST /api/work (this recording) | 2026-12-05 |
| `root-output-live-03_.ndjson` | Twin Cedar (3ad890e7-a) never received a call, with a documented complete zero. Larch Works (3ad890e7-c) has n | unknown (terminal only) | $BB_THREAD_STORAGE/suites/root-output/evidence/test_03_selection_identity_keyboard_reload_and_live_question.json | 2026-12-05 |
| `root-output-live-06_.ndjson` | Contains current deals with Deal ID, Deal Name, Stage, and Amount in USD; based on the source table with 3 row | unknown (terminal only) | $BB_THREAD_STORAGE/suites/root-output/evidence/test_06_three_way_refresh_reordered_rows_and_resolution_reload.json | 2026-12-05 |
| `run2-canvas-00.ndjson` | Show the current deployment status for each site. One row per site with its site id, status and the observatio | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-canvas-journey | 2026-12-05 |
| `run2-canvas-01.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-canvas-journey | 2026-12-05 |
| `run2-canvas-02.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-canvas-journey | 2026-12-05 |
| `run2-canvas-03.ndjson` | Review the current deployment records and give me one row per site, calling out any site whose status is blank | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-canvas-journey | 2026-12-05 |
| `run2-canvas-04.ndjson` | What rule do we use before clearing a renewal? | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-canvas-journey | 2026-12-05 |
| `run2-canvas-05.ndjson` | Which leads have no assigned owner? Give one row per lead with the owner and the age in hours. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-canvas-journey | 2026-12-05 |
| `run2-skill-00.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-skill-journey | 2026-12-05 |
| `run2-skill-01.ndjson` | Exclude any trial that already has an open opportunity, and mark a record that does not say whether an opportu | skill-draft | $BB_THREAD_STORAGE/suites/run2/evidence-skill-journey | 2026-12-05 |
| `run2-skill-02.ndjson` | Triage this week's trial packet with the approved rule. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-skill-journey | 2026-12-05 |
| `run2-skill-03.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-skill-journey | 2026-12-05 |
| `run2-skill-05.ndjson` | Triage this week's trial packet with the approved rule. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run2/evidence-skill-journey | 2026-12-05 |
| `run3-canvas-00.ndjson` | Show the current deployment status for each site. One row per site with its site id, status and the observatio | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-canvas-journey | 2026-12-05 |
| `run3-canvas-01.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-canvas-journey | 2026-12-05 |
| `run3-canvas-02.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-canvas-journey | 2026-12-05 |
| `run3-canvas-03.ndjson` | Review the current deployment records and give me one row per site, calling out any site whose status is blank | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-canvas-journey | 2026-12-05 |
| `run3-canvas-04.ndjson` | What rule do we use before clearing a renewal? | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-canvas-journey | 2026-12-05 |
| `run3-canvas-05.ndjson` | Which leads have no assigned owner? Give one row per lead with the owner and the age in hours. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-canvas-journey | 2026-12-05 |
| `run3-live-03_.ndjson` | Twin Cedar (145be13f-a) never received a call, with a confirmed call count of 0. Larch Works (145be13f-c) has  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/root-output/evidence/test_03_selection_identity_keyboard_reload_and_live_question.json | 2026-12-05 |
| `run3-live-06_.ndjson` | Contains current deals with Deal ID, Deal Name, Stage, and Amount in USD; based on the provided source data. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/root-output/evidence/test_06_three_way_refresh_reordered_rows_and_resolution_reload.json | 2026-12-05 |
| `run3-skill-00.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-skill-journey | 2026-12-05 |
| `run3-skill-02.ndjson` | Triage this week's trial packet with the approved rule. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-skill-journey | 2026-12-05 |
| `run3-skill-03.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-skill-journey | 2026-12-05 |
| `run3-skill-05.ndjson` | Triage this week's trial packet with the approved rule. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run3/evidence-skill-journey | 2026-12-05 |
| `run4-canvas-00.ndjson` | Show the current deployment status for each site. One row per site with its site id, status and the observatio | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-canvas-journey | 2026-12-05 |
| `run4-canvas-01.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-canvas-journey | 2026-12-05 |
| `run4-canvas-02.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-canvas-journey | 2026-12-05 |
| `run4-canvas-03.ndjson` | Review the current deployment records and give me one row per site, calling out any site whose status is blank | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-canvas-journey | 2026-12-05 |
| `run4-canvas-04.ndjson` | What rule do we use before clearing a renewal? | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-canvas-journey | 2026-12-05 |
| `run4-canvas-05.ndjson` | Which leads have no assigned owner? Give one row per lead with the owner and the age in hours. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-canvas-journey | 2026-12-05 |
| `run4-live-03_.ndjson` | Twin Cedar (84cb4f69-a) never received a call, with a complete zero call count confirmed by evidence. Larch Wo | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/root-output/evidence/test_03_selection_identity_keyboard_reload_and_live_question.json | 2026-12-05 |
| `run4-live-06_.ndjson` | Contains current deals with Deal ID, Deal Name, Stage, and Amount in USD; based on the provided source data. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/root-output/evidence/test_06_three_way_refresh_reordered_rows_and_resolution_reload.json | 2026-12-05 |
| `run4-skill-00.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-skill-journey | 2026-12-05 |
| `run4-skill-02.ndjson` | Triage this week's trial packet with the approved rule. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-skill-journey | 2026-12-05 |
| `run4-skill-03.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-skill-journey | 2026-12-05 |
| `run4-skill-05.ndjson` | Triage this week's trial packet with the approved rule. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/run4/evidence-skill-journey | 2026-12-05 |
| `six-leads.ndjson` | Inbound queue review: one row per lead ID, joined and decided (6 leads). | relational-work | $BB_THREAD_STORAGE/product-port/probes/stream-six-leads.ndjson | 2026-12-05 |
| `steer-run.ndjson` | Inbound queue review: one row per lead ID, joined and decided (6 leads). | relational-work | $BB_THREAD_STORAGE/evidence/steer-run.ndjson | 2026-12-05 |
| `suites-canvas-00.ndjson` | Show the current deployment status for each site. One row per site with its site id, status and the observatio | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-canvas-journey | 2026-12-05 |
| `suites-canvas-01.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-canvas-journey | 2026-12-05 |
| `suites-canvas-02.ndjson` | For the January renewal review, check each site on the attached renewal list against the current deployment st | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-canvas-journey | 2026-12-05 |
| `suites-canvas-03.ndjson` | Review the current deployment records and give me one row per site, calling out any site whose status is blank | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-canvas-journey | 2026-12-05 |
| `suites-canvas-04.ndjson` | What rule do we use before clearing a renewal? | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-canvas-journey | 2026-12-05 |
| `suites-canvas-05.ndjson` | Which leads have no assigned owner? Give one row per lead with the owner and the age in hours. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-canvas-journey | 2026-12-05 |
| `suites-skill-00.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-skill-journey | 2026-12-05 |
| `suites-skill-01.ndjson` | Triage these B2B trial accounts for the weekly risk call. A trial needs attention when its activation call is  | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-skill-journey | 2026-12-05 |
| `suites-skill-02.ndjson` | Exclude any trial that already has an open opportunity, and mark a record that does not say whether an opportu | skill-draft | $BB_THREAD_STORAGE/suites/evidence-skill-journey | 2026-12-05 |
| `suites-skill-03.ndjson` | Triage this week's trial packet with the approved rule. | unknown (terminal only) | $BB_THREAD_STORAGE/suites/evidence-skill-journey | 2026-12-05 |

## Event types

Covered by the corpus: `status`; `work-preview` in its four forms (plan, deciding, rows, and the plain snapshot table); `run-control`; `amendment`; `answer` (plain, `partial`, and `appliedSkill`); `error`; `skill-proposal`.

## Routes that stream on /api/work

Recorded: register-result, connector-display, relational-work (with steering and an amendment), small-composer, work-object-composer, compose-tool, skill-draft, skill-run, coverage-partial, design-view (layout-only path), first-turn, and the request-validation error.

Not recorded, with reason:

- The applying-stated-policy route: the recorded "stated rule" request was taken by the general composer before it, so no stream shows the `Reading the stated policy…` status. Its output is an ordinary `answer` with `appliedSkill`, which the corpus does carry from the skill-run route.
- The advice branch of first-turn (`Working through your question…`): it needs a design-advice question; the recorded first-turn stream is the help/request branch. Its `answer` shape (`object: null`, `inputRequest`) is already covered.
- A design-view stream that calls the model (`Choosing a view for these fields…`): the recorded view follow-up reuses a layout, so no model step was needed; its `answer` shape is the same as the recorded one.
- `/api/ask` streams: its `evidence` event and its own `answer` variant are not `/api/work` events, so they are outside the adapter's contract.
- `run-end` and `cancelled`: synthesized by the browser on Stop or disconnect, never emitted by the server as NDJSON.
- `job.ended` outcomes other than `failed`: the legacy vocabulary has only the `error` event, which the adapter maps to `job.ended` `failed`.
- A `work-preview` plan whose `rows` are not empty, a deciding/rows preview with no opened ledger, and a plan whose `processed` is not 0: the emitters never produce them, and the adapter refuses them rather than guessing.

Streams extracted from `suites/*/evidence-*-journey` and `suites/*/root-output/evidence/*.json` carry only the terminal event(s) those checks stored; the intervening status events were not retained by the recorder.
