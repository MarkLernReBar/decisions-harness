# Operator workspace

Open [the local workspace](http://127.0.0.1:59560/) on the Mac running the service. Start it from the project root with `node prototype/live.mjs`. The first start downloads and verifies llama.cpp and two GGUF checkpoints (about 3.2 GB combined). Later starts reuse the files under `~/Library/Caches/DecisionsHarness/inference`. The [earlier guided prototype](http://127.0.0.1:59560/example) is still available.

## Try it

On a first visit, type a work question, attach your own material, or select **Triage inbound leads**, **Model a delayed hire** or **Draft a launch brief**. Each sample submits a fictional source through the ordinary work endpoint. **Ask about example** continues with the fictional packet. **Ask separately**, or attaching personal material, switches back to your own context. **Start my own work** closes the example. Saved samples can be reopened in this browser.

A question about missing company records asks for the fields needed. Use **Paste records for this request** to continue the original question after supplying them. For a comparison with inline data, paste the following into the question field and press **Ask**.

> Make an editable purchasing comparison, by line, with plan minus actual and a total. Freight was planned at $900 and came in at $700. Packaging was planned at $300 and came in at $450. These are estimates in USD.

Change an input and inspect the calculated cells. Open a row’s evidence, export the table, then reload to revisit the object. For a different result, start a new object and ask for a memo with a decision and an open question from a supplied note. Text files, pasted notes and CSVs can be added as material. An attached table (a header and rows of the same width) is named by its shape; hover it to see its first rows.

A row’s evidence shows the decision, the criterion that decided it, and the supplied lines it read. A file with no matching record says so. Use ↑ and ↓ to move between rows, N for the next row with the same decision, and Esc to close. On a phone the evidence opens as a sheet; pull it down to close it. **Ask about this record** sends your next question with only that row and its evidence. The chip beside **Attach** names what is sent, and **×** returns to all material. The answer is a reply titled by the record; the saved result does not change, the question after it uses all material again, and neither that question nor its answer goes out with later requests. It is not offered while a saved skill is set to run.

## How the interaction works

The composer posts to `/api/work`. It receives status events while local inference runs, then an answer or a work object. The object contains a title, kind, named fields, records, evidence and presentation blocks. A new kind can use tables, cards, document sections and metrics in combination. Model output never executes as application code. Exact arithmetic uses sums and differences over named cells. The bundled Vercel UI SDK exposes controls for inspection and action.

When records are decided one at a time, the live panel lists them in a ledger. A band marks the record being decided, each outcome is written into its row, and counts per outcome update as rows finish. **Unassigned first** moves the waiting rows into their new order. On a long run a record already decided reads *Decided* until its outcome arrives with the next batch. **Stop** keeps the decided rows, marks the rest *Not reached* and saves nothing from that run. The result takes the panel’s place in the same change, so the page below does not jump; the change is made at once and the motion follows it, so a reload or a keypress straight afterwards already sees the new work. With the device’s reduced-motion preference, nothing moves: changes become fades of 150 ms or less. [ADR 0008](../docs/adr/0008-live-ledger-motion.md) records the motion rules.

The Qwen3 0.6B reranker ranks material. Qwen3-4B-Instruct-2507 composes open-ended results on the Mac. For recognizable operational rules with explicit observations, small tools compute the result directly. Source citations connect a claim back to the supplied material. Source coverage and business judgment still need checking. The comparison against other decision, extraction and generation models remains open.

Objects, edits, revisions and their material live in the current browser profile. A CSV is a portable copy. The CRM sandbox supplies synthetic records for integration testing. Shared team storage and cross-operator learning remain design targets. The historical example uses fixture accounts and jobs.

## Build a source and use it again

Open **Connections & memory** and choose **Add a source**, or type **Connect** followed by the URL and the job you want to do. Choose a local CSV or JSON export in a browser that can reopen files, or enter a CSV endpoint, JSON endpoint, or JSON OpenAPI description. For a local file, approve the native file picker. Chrome may ask you to renew that permission on a later visit. For a description with several supported reads, the local model chooses an operation from the documented choices. In the preview, check the record collection, the identity field, and the fields you need, then save. For a general URL connection, the browser must be able to read the address anonymously. The bundled CRM sandbox has a separate read-only grant. Local loopback endpoints work for local services. A remote server needs HTTPS and must allow this page to read its response.

Type **Remember that** followed by a convention, review the note and save it. Choose **New work** to start a separate job. When a saved connection or memory is relevant, the workspace retrieves it. Source definitions, notes, approved skills and saved results live in the current browser profile. Evidence on a saved revision preserves what was read at the time. Disable or remove an entry from **Connections & memory** to stop using it on future reads.

## Try an authenticated CRM connection

Open **Connections & memory → Try CRM sandbox** or [open the local CRM sandbox](http://127.0.0.1:59560/crm-sandbox). Choose **Authorize read access**, then **Open in workspace**. Review the proposed deal ID and fields, including the deal name, stage and amount, and save the connection. Ask “List each deal with its ID, name, stage and amount.”

In the sandbox, choose **Advance to day two**. Start **New work** and ask again. Northwind renewal moves from Proposal at $48,000 to Negotiation at $51,000. Vantage rollout takes the place of Harborline pilot. The original saved result keeps the earlier records. **Revoke read access** turns off further reads. Authorizing again reconnects the saved definition.

The local fixture issues a tenant-scoped bearer grant to the workspace service. A path-scoped HttpOnly cookie identifies the browser session. The connector builder and the model receive records and field names. Each browser profile has its own synthetic tenant. Restarting the service resets these tenants and grants. This trial exercises authentication and fresh reads. HubSpot and Salesforce sign-in, vendor token refresh, pagination and writeback require separate integrations and verification.

## Work with what the agent makes

Try “Build an editable quote margin calculator with quoted price and delivery cost. Show gross profit in dollars and margin as a percentage. Start at 1250 and 940.” Change a number, drag a number’s label sideways to adjust it, reload, or choose **Export CSV…**. A percentage result shows a bar. For a sourced table, ask “Make this a board grouped by” followed by a column name. Boards, count charts, filterable explorers, review memos and sign-off checklists use the rows of the open result. A sign-off belongs to the reviewed row and revision. Editing a signed row clears its sign-off. Recheck older checklists whose sign-offs were saved before the workspace recorded which row values were approved. **Save this layout** remembers the layout for compatible tables. If you explicitly choose the same field-based layout on two separate jobs, the workspace can offer it on a third and show which jobs the suggestion came from. You can approve it or dismiss it.

## Teach and reuse a decision

Open a result from your own work and choose **Teach a skill…**. Review the proposed criteria and outcome order, then save. On a later visit, open **Skills** and run the approved rule against a new export. Download the resulting worklist or export the skill itself for another operator to inspect and approve in their own browser. [Try the complete workflow with sample files](../docs/operator-skill-workflow.md).

## Verification

With the service running, use `node --test prototype/*.test.mjs` from the project root. The live model checks require this local service. The [operator trial report](../docs/agent-workspace-iteration-2026-12-03.md) describes the blind design-partner sessions and the separate browser checks.

For the first-visit, sample isolation, evidence, and scenario download checks, run `python3 prototype/first_visit_browser_test.py`. The [first-visit iteration report](../docs/design-partners/first-use-2026-12-03/README.md) includes the recording and session evidence.

For the Chrome motion, multiline-composer, file-download, draft-kept-through-Stop and one-record question checks, run `python3 prototype/workspace_browser_test.py` with Playwright for Python and Google Chrome installed. The live panel’s layout and reduced-motion checks run with `python3 prototype/live-surface-browser.test.py`. `python3 prototype/saved_state_browser_test.py` checks, without the model, that a change of work is in place when the action returns and that its motion is a fade alone under reduced motion. It also checks that a question about one record stays out of later requests, that its excerpt says how much more is sent, that a note is not labelled a table, and that open evidence survives a redraw without replaying the panel's reveal or moving the phone sheet.

## Work with a result

Open a saved result and use **Work with this result**. The action picker shows the interactions supported by that result. Each saved revision keeps its original material.

- **Change inspector** compares two source reads by record identity and shows each contribution to a changed total. When a local edit disagrees with a new source value, resolve the field using the original, edited and incoming values. A row leaving a result is not evidence of a deletion.
- **Reconcile two measures** binds the key, amount, date, currency and grain on two saved tables. Refresh the tie to see matched lines, timing, duplicates and unresolved differences.
- **Linked selection** carries selected identifiers to another saved object. Follow the selection before asking a question to include matching evidence and keep missing counterparts explicit.
- **Edge of the cohort** evaluates typed conditions against a selected saved population. Open near misses to see accounts outside the displayed result, and distinguish missing values from failed conditions. **Would we still decide the same?** temporarily mutes evidence and re-evaluates affected decisions under a held rule.
- **Rehearse a connector change** is also available in **Connections & memory**. Preview a replacement field on a read, inspect dependencies, and explicitly apply the reviewed mapping. Applying it changes the local connector definition.
- **Unassigned first** appears on eligible incoming joined queues when there is one identifiable owner column and pending assigned and unassigned records. It amends the pending order during the same request. The completed object keeps the source order.
- **Balance against quota** starts with a scenario move. Ask “Make me a tool to balance the rest against quota,” inspect the field bindings and save the tool. Load it against a new roster, remap renamed columns, and undo scenario moves locally.
- **Audience brief** previews a named recipient’s support for each claim. Approve the exact excerpts and labels to share, review the gaps, and export the standalone HTML file. No recipient is contacted.

The **One local action** control lets the local model operate explicitly permitted view controls through the Vercel SDK and read back the result. The pinned Web Components bundle can be rebuilt with `npm ci && npm run build` in `prototype/sdk-build`. Normal workspace runs use the bundled file.

With the local service running, exercise the operator journeys in a fresh browser with `WORKSPACE_URL=http://127.0.0.1:59560 python3 prototype/operator_interactions_journey_test.py`. The suite uses disposable browser profiles and synthetic records.
