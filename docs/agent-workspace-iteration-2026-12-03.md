# Operator workspace trials · December 3, 2026

We tested whether a B2B SaaS operator could take an ordinary request from a colleague and leave with something the colleague could use. The four roles were a revenue operations manager, a GTM operations business partner, a GTM systems engineer and a growth-focused GTM engineer. Their [profiles and employer research](design-partners/README.md) predate these builds. Each session started in a fresh thread and browser with only one role, a colleague’s request and fictional desk material. Participants chose what to ask, when to correct the result and when to give up. The observer kept the expected record-level outcomes outside their rooms. These are synthetic usability trials, using real local inference.

## What changed across trials

The original guided workspace could get the staffing gap right, but Nadia could not reuse it. Mateo saw a CRM logging discrepancy treated as a missed contact. Ellis was given a capped account and lost an untouched one. Asha needed to recover an uninspected dependency and had no editable handoff. These are consequential differences in what gets worked or changed. All four used the same service and supplied their own material.

The first redesign generated and saved objects. Two fresh users, Mateo and Asha, both saw “Saved 1” followed by a service error and neither could use the result. A local variable shadowed the text helper during rendering. Persistence had succeeded, then the interface mislabeled the rendering exception as a network failure. We repaired that path and the idle Stop control.

Four more fresh sessions exercised the repaired interface. Mateo arrived at two actionable exceptions after a follow-up and corrected a fictitious reassignment. Nadia got the correct initial $40,000 capacity gap and found that editing one month changed one calculated column while its neighbor and the summary kept the old number. Asha found a fabricated inventory when putting context in the composer and corrected a mixed dependency even after attaching the source. Ellis had to correct the touch cap and add distinct reasons to work each of the two eligible accounts. Clicks alone did not establish that a CSV had reached a participant. No credit was given for an operator hand-editing the right answer into the result.

These observations led to narrower fixes. Explicit caps and deadlines are checked against individual records before the general model can recommend action. Each recognized record carries a link to its exact passage. Generated comparisons calculate their values from editable inputs. The interaction keeps the source, the answer and the revisable object together.

## What operators could do after the repairs

**Mateo, GTM Ops.** His first result showed Briar assigned to Leon, five hours past the window, and Cove unassigned, ten hours past with the routing region missing. Opening Briar’s evidence showed its original record. The list correctly separated assigning ownership from following up. It also exposed a real policy question. Alder has a send at hour seven, but the desk packet does not establish whether that channel counts as meaningful contact. The interface can show that uncertainty. The sales manager owns the definition. Fresh session session-03.

**Ellis, growth engineering.** The final fresh first-use session got the decision to hold the top-up and work E-61 with May and E-64 with Ida. The existing opportunity and the two-touch cap excluded E-62 and E-63. The distinct buying signals survived into the handoff. He would use it as a draft for the reps. He could read the export text but could not confirm a download from the blind harness. He also caught his budget and no-send instructions in the last row’s excerpt. We moved closing instructions back to the packet and added a regression for that wording. His source was the supplied note. We did not verify its claims in external systems. Fresh session session-04.

**Asha, GTM systems engineering.** The first object now distinguished the two confirmed readers, the explicitly independent warehouse model and the uninspected partner integration. It preserved both fields in the mixed report, the owners, and an editable reviewer correction. Asha still changed the impact wording before handoff. A field can be repointed and a report can continue running while measuring something different. Source reads alone do not establish replacement semantics or permission to retire a field. She also caught the inventory-wide approval statement attributed to the last row. The checked source boundary now keeps it with the inventory. Fresh session session-05.

**Nadia, RevOps.** A multiline brief exposed an input defect. Plain Enter submitted the opening line before the remaining evidence arrived through the browser transport. She received unrelated historical headcount figures and rejected the output. We changed the composer to use plain Enter for a newline and Cmd/Ctrl+Enter or Ask to submit. In a fresh session she got the correct $40,000 initial staffing gap but filled two empty total cells by hand. We then bound the subtraction the model had described only in prose and stopped summing running totals a second time. A separate Chrome replay of her exact request produced $60,000 signed, $20,000 delayed and $40,000 gap. Changing February’s delayed capacity from $0 to $20,000 brought February’s gap to $0 and the quarter’s to $20,000, including after reload. She still has to change the monthly inputs herself. A single start-month assumption that shifts the entire ramp is an open requirement. Fresh session session-06.

## What was independently checked

- The UI SDK inspected panel controls and opened row-specific evidence with focus on the evidence region.
- Chrome observed transform, filter and opacity transitions on first reveal, each lasting 0.4 seconds. Reduced-motion emulation produced zero transition events. Reopening or editing an existing object uses its open state.
- The Chrome download event delivered a real prospecting CSV. Reading the file back yielded the same rows as the export dialog. Blind testers’ download claims were not counted as evidence of file delivery.
- A purchasing comparison outside the four desk packets exercised the local reranker and generator. It initially produced source placeholders in amount cells. Constraining extraction to literal amounts yielded $900/$700 for freight and $300/$450 for packaging. Editing freight plan to $1,200 changed its variance from $200 to $500. The edited total variance of $350 survived a reload and CSV export.
- The full local suite passed 94 tests, including live inference and the superseding-source, cap, unknown-dependency and formula regressions. Fresh browser sessions and controlled replays are separately identified above.

[Recorded panel reveal](design-partners/trials-2026-12-03/panel-reveal.mp4) · [Staffing scenario after editing](design-partners/trials-2026-12-03/staffing-scenario.png) · [Cohort and excerpts](design-partners/trials-2026-12-03/cohort-workspace.png) · [Check results and trial IDs](design-partners/trials-2026-12-03/checks.json)

## Product implications

The valuable moment was changing an assumption and watching the decision change, or pressing a questionable row and seeing the exact line that justified it. First-use failures came from premature submission, plausible but unsupported records, and arithmetic in prose that never executed. Those defects survived attractive presentation and participants sometimes repaired the answer themselves. Score what the product produced before the correction, then separately score what the operator could finish.

New object kinds and fields work within four supported views and a small arithmetic vocabulary. Recognized operational rules run in deterministic tools. Open-ended requests use the local Qwen models. The tests used fictional work and synthetic participants. Adoption by working operators, an optimal decision-model mix, shared reusable skills, live integrations and cross-operator learning remain unverified.

## Review evidence

Jev verified the three runtime claims and escalated the patch review. Its review used a selected excerpt. Direct Chrome checks and the independent code review are recorded separately. The repeatable browser regression is in [workspace_browser_test.py](../prototype/workspace_browser_test.py).

The independent reviewer found no blocker in the three claims and identified a reproducibility gap. We added the exact synthetic staffing request and a checkout-local Chrome test for the $40,000 to $20,000 edit and reload. The browser regression also checks that editing and reopening an existing object cause zero panel transitions. Both browser tests passed against the running build. Independent review session-07.
