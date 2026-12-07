# Reusing an operator decision

A GTM engineer reviews expansion trials, corrects the rule for accounts with an open opportunity, and uses it on the next CRM export. The deliverable is an editable, source-backed worklist the SDR can download. A second operator can review the decision rule independently and apply it to their own records.

## What crosses each boundary

| Action | What travels | Where the result lives |
| --- | --- | --- |
| Save a rule that just worked | The exact name, instructions and outcome labels returned with the worklist | An editable review. Saving it requires approval and makes no further model call |
| Teach | An operator instruction and the work being used as an example | An editable proposal until the operator approves it |
| Approve | A name, the decision criteria and ordered outcome labels | The current browser profile |
| Run | The approved definition, a request and fresh records | A new work object with per-record reasons, evidence and source references |
| Hand off the result | A CSV of the current revision, including local edits | A downloaded file |
| Hand off the skill | A versioned JSON definition | A downloaded file. The recipient reviews and approves a separate private copy |

Changing or removing a saved definition must leave past run results inspectable. The rule file has no field for a CRM connection, action, schedule, source packet or conversation history. Text inside the criteria is visible to whoever receives the file.

## Acceptance case

The teaching rule gives an open opportunity precedence over usage. An account with no open opportunity qualifies for outreach when at least two plants have verified active usage. Missing inputs need review. Total sites cannot substitute for active usage.

Check that the next export yields different results for one active plant, two active plants, and four active plants alongside an open opportunity. Include an open opportunity with missing usage. Inspect a row’s evidence, correct a disposition, reload, download the worklist and apply the portable rule in a clean browser profile.

## What ran

The main screen, skill creator, approved definitions, work objects, and downloads run locally. Structured policy evaluation uses the local Qwen model to select fields, comparisons and outcomes. Code then applies the ordered comparisons to each row. Free-text registers use bounded record-level model decisions and keep the original row available for inspection.

An early model-only implementation cited the correct cell on an open opportunity but recommended working the account. The compiled run put those records on hold. On six synthetic expansion records it produced one Work, three Hold and two Review. A separate five-record invoice policy distinguished a closed balance of $500 from an actionable balance of $501 and escalated an open dispute even with a missing balance. The applied comparisons appear in the result notes.

A separate offline Jev benchmark on the six synthetic expansion cases matched five expected labels. The exception with an open opportunity and missing usage was returned as Review. This comparison used synthetic inputs and does not route operator material to Jev. These cases establish behavior on these packets, not a general model ranking.

## Try the same job

For a first visit, paste the [worked request with six fictional accounts](design-partners/skill-handoff/try-expansion-triage.txt) into the workspace and choose **Ask**. The result includes a disposition and a cited reason for each account. Choose **Save this rule…** to inspect the criteria that produced it.

Open Skills in the local workspace, choose **Import a skill…**, and select [Expansion triage](design-partners/skill-handoff/expansion-triage.json). Inspect the decision criteria and outcome order, then choose **Save skill**. Run the skill, attach [the fresh trial export](design-partners/skill-handoff/fresh-trials.csv), and request the SDR worklist. You can inspect evidence, edit the result, and download a CSV. The [verified worklist](design-partners/skill-handoff/expansion-worklist.csv) is the output from the browser run.

When a request includes a policy and the workspace applies it, choose **Save this rule…** on the result. Compare the criteria with the worklist and save them for your next packet. Choose **Teach a skill…** when you want to change the decision. Describe your correction and review the proposal. With an exported rule, two operators can use the same criteria and independently change their private copies. Exporting or importing a rule does not establish a live subscription between their workspaces.

## Running this locally

Objects and approved rules stay in the current browser profile. A downloaded rule can be imported and changed independently by another operator. Scheduled jobs, a shared skill registry, and live CRM reads or writes are outside this local workflow. Free-text judgments still require operator review. A CSV and the visible comparison clauses make an explicit policy easier to verify.

In a blind test, the GTM engineer combined the policy, an exception and a handoff request in one paragraph. The local model could not reliably resolve which field the exception referred to or which condition took precedence. The installed version reported the conflict. The six-account worked example above uses explicit precedence and reproduces the intended decisions.

## Verification on the local release

The latest primary release passed all 3 live Chrome skill journeys, 23 controlled interface tests and 38 policy/route checks. A separate real Chrome run saved the exact six-account policy without another model request, reopened it, classified three fresh accounts correctly, and retained a manual change in both the worklist and handoff after reload. The earlier build also passed 267 Node checks including opt-in live cases and 9 Chrome regressions. Jev escalated the aggregate coverage review; these results establish the named journeys only.
