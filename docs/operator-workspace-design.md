# Operator workspace — system overview

Product design · December 3, 2026

## Local implementation, December 4, 2026

Open the [operator workspace](http://127.0.0.1:59560/) on the Mac running the service. An operator can connect a local CSV or JSON export, an anonymous CSV or JSON endpoint, or a JSON OpenAPI description. The workspace proposes a collection, identity field and mapping for review. On a later job it can select the saved connection, read the current records, and apply a saved convention or skill. Each revision keeps the evidence it used. A file connection uses the browser’s permission to reopen a file. Portable skills carry the reviewed rules and outcomes.

The agent can build an editable table, calculator, checklist, board, count chart, explorer or memo. It can show completed decisions while the remaining records are being evaluated. An operator can open a row’s evidence, change a value, reopen a result or export CSV. After the operator chooses the same layout on two separate saved jobs, the workspace can offer it on a compatible third job. Approval stores field names, types and layout. The result, skills, source definitions and approved memories live in the current browser profile.

On synthetic operator jobs, the installed service joined two independently pasted ticket extracts and produced four correct dispositions. A monthly planning comparison retained the supplied inputs and calculated running signed and delayed totals of $90,000 and $40,000. In Chrome, a saved local export picked up changed rows after a new read and kept the previous revision’s evidence. The model runtime uses a local Qwen reranker and a 4B instruction model alongside deterministic calculations. Multi-week usage by human operators and the least expensive reliable model mix remain open.

A [local CRM sandbox](http://127.0.0.1:59560/crm-sandbox) exercises authenticated deal reads through the ordinary connector builder. The operator can authorize one browser profile, save the mapping, advance the synthetic pipeline and revoke access. The read adapter holds the bearer grant. Vendor SaaS authorization, hosted team state, live invitations, CRM writeback and unattended scheduling remain design targets. See the [local guide](../prototype/README.md) for the supported workflows.

## 1. The system in one page

The workspace is for people who run Revenue Operations, GTM Operations, or GTM Engineering at a B2B SaaS company. It is a persistent place to investigate a question, decide what matters, produce a useful work product, and act across the systems where the work lives. An operator can start with a sentence, a file, a selected record, an existing brief, or a scheduled assignment. The workspace carries the goal, relevant evidence, decisions, and unfinished work forward. Over time it learns the operator’s preferences and how to perform recurring jobs.

Imagine opening the workspace before a pipeline meeting. An implementation lead has confirmed a new launch date in a meeting. The CRM still shows the old date, and a Finance brief uses it to forecast when revenue starts. Home shows the discrepancy and links to the affected paragraph. The operator inspects the customer’s words, revises the forecast, instructs the workspace to update the CRM, and sees the saved field read back. “Do this again before my Friday meeting” turns the investigation into a reusable skill and schedules it. Next Friday, the skill checks fresh evidence.

Three choices shape the product. First, the operator can see a useful finding and start working with it while the rest of an investigation continues. Second, decision and extraction models do the substantive work wherever they can. A small, inexpensive open model handles the parts that require generation. Third, the workspace can acquire capabilities. It can connect an unfamiliar system, recognize a new type of record, create a tool, or learn a skill. This lets a general-purpose workspace do specific jobs well.

The workspace supports the range of jobs a B2B SaaS GTM operator owns, from explaining pipeline movement and repairing routing to joining product usage to accounts and handing customer commitments from Sales to CS. CRM, calls, email, and Slack are starting points. Operators can bring other tools, sources, and workflows used by their own GTM team. This document describes intended product behavior. The interaction sketch and research findings informed the design. An end-to-end workspace, production integrations, selected models, and measured performance are still to be demonstrated.

**Guide to the detail**

- [Operator interface](#2-the-operators-interface) and [agent execution](#3-how-the-agent-performs-a-job)
- [Connectors and primitives](#4-connections-access-and-a-vocabulary-that-grows) and [company knowledge](#5-company-knowledge-evidence-and-memory)
- [Account intelligence, enrichment, and business cases](#6-operator-capabilities-starting-with-go-to-market-work)
- [Artifacts and actions](#7-artifacts-and-actions), [learning](#8-skills-preferences-and-improvement-over-time), and [scheduling](#9-scheduling-and-background-work)
- [Multiplayer and sharing](#10-multiplayer-and-skill-distribution) and [evaluation](#11-what-success-means)

## 2. The operator’s interface

**Home and first use.** A new operator can enter a real request or drop in a file immediately. A returning operator opens on active work, upcoming reviews, and changes that matter to something they are doing. “Acme moved launch to May 12. Your Finance brief uses April 28” is a useful home item because opening it takes the operator directly to the affected work. Connections are added when a task needs them. Pasted notes can support a first result.

**A stable workspace around an adaptive work area.** The proposed shell has a narrow navigation rail, a central area for the current work, and an always-available command field. A short factual question can receive an inline answer. A portfolio, editable brief, comparison, or forecast gets a dedicated work area. Navigation, sources, activity, and history stay in familiar places while the agent adapts the content and controls to the job.

**Visible context and direct manipulation.** The command field shows what the request applies to: a whole review, one account, one paragraph, or selected rows. Selecting two similarly named accounts binds their underlying record identities. “Compare these” then has a precise meaning. Operators can select, sort, edit, and inspect directly, or ask the agent to perform the same interaction. Moving a row changes the current view. “Always rank slipped milestones first in my Friday review” teaches a preference in that context.

**Progress, steering, and resumption.** Findings appear as soon as they are supported. A compact activity view shows which sources have returned, what remains in progress, and where help is needed. The operator can inspect evidence, narrow the task midway, change focus, or leave and return. A follow-up uses the existing task and selection. The operator can tell which result changed after a correction and which source still needs attention.

**Proactive assistance.** New evidence can affect work the operator did not think to reopen. The workspace connects a changed fact to the specific assumption, account, or paragraph that depends on it, shows the new source, and offers the relevant revision. The operator can inspect the implications before changing a finished deliverable. [Workspace experience](workspace-experience.md)

## 3. How the agent performs a job

The **harness** is the software that runs the work: it keeps track of the goal and current state, presents the models with available actions and evidence, executes permitted operations, and checks what actually happened. A skill can guide a familiar job. An unfamiliar combination of familiar tools can start immediately, before anyone has packaged it as a skill.

| Responsibility | How the workspace uses it |
| --- | --- |
| Decision models | Select a source or next action, classify a signal, match a record, rank candidates, assess whether evidence supports a claim, and decide whether another observation is needed. The harness supplies the options or question and handles the returned judgment. |
| Extraction models | Identify values, relationships, dates, passages, and grouped fields in records or documents. Preserve the source and its location when available. A quoted date, a calculated date, an estimate, and a missing date have different meanings downstream. |
| Conventional software | Enforce access, call tools, paginate, preserve record identities, validate arguments, calculate exact values, schedule work, save revisions, and verify external results. A successful model judgment alone cannot establish that a write happened. |
| Small open generative model | Propose a plan when the harness has no credible next step, write from established findings, author a missing parser or adapter, or create a custom UI component. Choose the smallest, lowest-cost model that meets the task’s quality and timing requirements. |

**The execution loop.** Resolve the request in context. Find reusable skills and available operations. Collect an observation, extract what matters, choose the next action, execute it, and inspect the result. Several independent questions or reads can run together. A later choice depends on what the earlier steps actually returned. When candidate actions are inadequate, the harness can acquire more evidence, construct better candidates, or ask the small model for a plan. It checks proposed operations against real capabilities. It asks the operator when a material ambiguity remains.

**Learning a missing operation.** If no tool understands an unfamiliar export, a skill can have the small model write a parser, execute it in isolation within existing access, and check the output against the input. A verified tool can then be reused directly. This is distinct from learning a skill: the parser supplies an operation. The skill knows when to apply it and what outcome to verify. [Tool creation](adr/0003-let-skills-create-tools.md)

**What counts as decision-led.** If decision models establish the evidence and its significance, code computes the figures, and a small model drafts the memo, the run is decision-led. If the generative model decides which evidence to believe or which accounts deserve attention, the run is mixed. Record where generation entered, including plan proposals and drafting. Jev is one decision-model candidate. Other models can win different operations. Inkling 2 Mini is a candidate for generation. The first complete operator journey must work with frontier generative models disabled. [Model policy](adr/0004-select-models-on-operator-tasks.md)

## 4. Connections, access, and a vocabulary that grows

**Start with any useful source.** The operator can use any available combination of CRM, meeting transcripts, email, Slack, and files. Fathom, Zoom, Google, and Gong are examples of transcript sources. Depending on the task, connected documents, calendars, trackers, wikis, code repositories, support records, or internal systems can also contribute. A tool name or URL can start discovery.

**Create a connector.** The workspace looks for an existing connector or a documented interface, identifies the access needed for the operation, and requests sign-in or a credential through the appropriate flow. Extractors can recover operation descriptions, parameters, fields, and pagination rules. Decision models match operations to the requested job and map records to workspace concepts. The runtime assembles and exercises the connector. The small model can author an adapter for behavior the runtime cannot express. Public documentation establishes a candidate capability. An authorized read, recurrent lookup, or verified write establishes what the connector can actually do.

**Use the route the job supports.** APIs and MCP servers support programmatic operations. Files, exports, and pasted content supply snapshots. A permitted browser session can operate a tool that only exposes a visual interface, with the operator present from the first release. Unattended browser operations require evidence that they can repeat the task and detect a changed page or expired session. A transcript imported once is usable evidence for that meeting. A standing review needs a route that can obtain future meetings.

**Map business primitives.** A primitive is a kind of thing the workspace recognizes across systems, such as an Account or Contact. The connector preserves the source identity, fields, and relationships needed for the job. If three records called “customers” have independent milestones under one company, the useful model might be one Account linked to three Implementations. The workspace can introduce that primitive, resolve ambiguity with the operator, and reuse the confirmed mapping across the workspace. Each operator continues to work within their own access.

**Resolve identities before joining or acting.** Prefer explicit source record IDs. Use supported evidence such as company domain, owner, linked opportunity, or account documentation when a name has multiple matches. Surface meaningful uncertainty rather than silently merging two companies or writing a contact’s value onto a similarly named record. A skill shared by a colleague supplies a method. The recipient’s connections determine which records it can use. [Connector and primitive decisions](adr/0005-build-connectors-and-extend-primitives.md)

## 5. Company knowledge, evidence, and memory

**Cross-system questions.** An operator can ask about an owner, decision, customer promise, project status, policy, implementation, or meeting. The workspace identifies the facts the answer needs and chooses sources for each. A signed plan can establish a commitment, a customer email can establish a change request, and the current CRM field establishes what the CRM records. For a code question, inspect the file, diff, or pull request when available. For a meeting question, open the meeting or transcript.

**Search and coverage.** Inspect what each connection can actually search or read. In ordinary company-knowledge searches, search relevant independent sources in parallel, merge their results, then make a focused second pass for a material gap or conflict. An explicit inventory or “search everything” request broadens coverage across connected searchable sources. Search with exact names, identifiers, dates, titles, and relevant aliases. Keep track of what was searched, what returned usable evidence, what failed, and which gap affects the answer.

**Evidence and citations.** Open the relevant source, deduplicate references to the same event, and link each material finding to the passage, record, thread, meeting timestamp, or code location that supports it. The source view should expose a readable title, origin, and date where available. A search result can locate a document. Its title alone cannot establish the document’s claim. When sources disagree, show what each says, which source has authority for the particular fact, and what would resolve it. State the coverage behind a “latest,” “all,” or “no evidence found” answer.

**Persistent knowledge.** Carry forward facts with their sources, relationships among records, accepted mappings, explicit operator preferences, and verified working methods. Keep their scope and freshness visible. A customer statement can update the knowledge available to the agent while a finished brief retains the evidence available when it was prepared. The new fact can prompt a revision and improve future decisions without rewriting history.

## 6. Operator capabilities across go-to-market work

These are the concrete jobs supplied for the initial workspace. The examples describe the capability the operator should experience. A provider’s method names, numerical limits, and available fields belong to its connector.

### Account intelligence and portfolio monitoring

**Find and understand an account.** Resolve an account by name, domain, or CRM identifier. Read its research profile as a summary, a full account report, or selected sections. The profile can contain cited account details, initiatives, pain points, products, requirements, timing signals, contacts, and custom research questions. Retrieve the most recent dated activity for “what changed?” requests. Retrieve strategic recommendations separately, including engagement strategy, value hypotheses, prioritized contacts, and the evidence behind the suggested next step.

**Work across accounts.** Fetch profiles or recommendations in batches, compare selected accounts, and show which requested accounts lack a profile or prior analysis. Query accessible accounts, contacts, and deals with natural-language filters. “My accounts,” a saved audience, a watchlist, a territory, and an entire accessible portfolio are different scopes. Return the applied filter, matched count when available, and paginated results. An explicit watchlist determines the population for that review.

**Produce a single-account brief.** For one account and a chosen time window, show its current posture, recent signals, strategic interpretation, recommended actions, and open questions. Signals include momentum, expansion opportunities, retention risk, blockers, stakeholder changes, commitments or deadlines, and evidence gaps. Preserve source, date, confidence, and recommended response. A weakly sourced rumor and a dated customer commitment should read differently.

**Produce a ranked watchlist.** Identify which accounts need attention and why. Rank fresh, corroborated, actionable changes and identify expansion readiness, blocked expansion, retention risk, or execution risk. Show whether a material signal is new, updated, worsening, resolved, or unchanged since the comparison point. Record the window, freshness cutoff, population checked, accounts ranked, and material gaps. A quiet portfolio can produce a short result showing the scope checked. A failed lookup remains visible as a coverage gap.

**Act on a signal.** Inspect the evidence, revise the interpretation, and prepare a seller follow-up, account-team update, escalation note, tracker, or CRM-ready note. The operator can proceed to an authorized write or delivery when the relevant connection supports it. A read-only analysis skill can complete its brief before a separate action performs the write.

### Prospecting, enrichment, and custom functions

**Find companies and people.** Look up a company from a domain or other supported identifier. Find contacts at a company by role, title, or department, or enrich a supplied list of named contacts at specified companies. More specific searches can include geography, profile terms, certifications, languages, education, and tenure where supported. A follow-up can add roles, narrow a population, or replace the criteria. Rerun the search with the revised criteria so the result reflects the current request.

**Enrich the records the operator chooses.** Add requested fields to one record, selected records, or the whole result set. Company examples include headcount growth, news, competitors, customers, investors, technology stack, traffic, hiring, revenue model, annual revenue, and funding. Contact examples include a published email address, work history, thought leadership, and custom role or professional-activity questions. Retain reported evidence and field status where available. Asking for “finance leaders” requests a search. “Find their email addresses too” adds an enrichment that may consume credits.

**Ask questions about existing accounts.** Resolve accessible account IDs and answer questions using the corresponding contacts, opportunities, calls, and correspondence. For example, “Who owns this deal and what is blocking it?” calls for the account’s own evidence. Public-company enrichment can supply background for the investigation.

**Run existing functions.** Discover available functions and their required inputs. Run a function on a direct value the operator supplied, on selected entities from an earlier search with explicit field mapping, or with a provider-supported automatic mapping. Check available credits for paid operations. Track asynchronous work, retrieve the actual result values and per-record completion or error state, and show them in the artifact or inline. A submitted job ID proves submission. Provider-supported event tracking can record workflow activity separately from its business outcome.

### Customer-led business cases

**Build the case around the customer’s work.** Start with the account’s discovery notes, opportunity, pilot proposal, usage data, or prior business case. Identify the buyer’s objective, urgency, actors, current workflow, handoffs, bottlenecks, and success measures. Preserve commercial facts such as pilot amount, expansion path, timing, and budget ownership. Company filings, public commentary, analogous wins, and external benchmarks can provide context, with their origin identified.

**Model value transparently.** Prioritize one to three use cases. Tie each to productivity, cost reduction, risk reduction, revenue acceleration, or time to market. Make the causal link explicit. For example, hours saved requires a credible task volume and time saved per task. Labor savings also requires a cost assumption and an adoption estimate. Code performs the arithmetic. Show formulas, units, known inputs, assumptions, and low/base/high cases when the evidence supports them. Label findings as known, inferred, assumed, or missing. When inputs are insufficient, produce the qualitative case and identify the figures needed for Finance to rely on it.

**Prepare the deliverable for its audience.** A full case covers the executive summary, strategic initiatives, challenges, priority workflows and use cases, value hypotheses, metrics and assumptions, ROI, solution differentiators, comparable proof points, and open questions. The operator can revise it into a customer-ready summary, champion talk track, value table, spreadsheet model, follow-up questions, customer-facing draft, or internal account-team note. The final artifact keeps customer-specific evidence distinguishable from assumptions and analogies.

## 7. Artifacts and actions

**A result the operator can work in.** An artifact is a persistent work product: a watchlist, source comparison, tracker, account brief, value model, or Finance memo. The workspace and the agent-created interfaces use Vercel UI SDK. Familiar tasks compose existing components. For an unfamiliar interaction, a small open model can author a custom component, such as a comparison that lets an operator resolve conflicting dates and see their effect on a forecast. The harness can inspect exposed component state and invoke available actions through the SDK bridge. UI state, such as a selected row, gives a request its immediate context.

**Live views and preserved revisions.** A live watchlist reflects new evidence. A presented brief retains the values and evidence used for that revision. The operator can see which source changed, inspect the affected assumption, and create a new revision deliberately. A browser interaction can change a draft locally. The backend owns durable artifacts, external operations, and their outcomes.

**Exact actions and verification.** Before a CRM write, resolve the intended account, field, and sourced value. Execute within the operator’s instruction and connection permissions, then read back the persisted result. If a transcript gives only a relative delay and the starting date is unknown, preserve the sourced note and request the missing reference before setting a date. Similar distinctions apply to drafting, saving, sharing, and sending. The interface should tell the operator exactly which of those happened and where. [Artifact decision](adr/0001-use-vercel-ui-sdk.md)

## 8. Skills, preferences, and improvement over time

**Create a skill from real work.** “Do this again” invokes a skill whose job is to create skills. Capture the goal, necessary evidence, accepted corrections, tools or inputs the work depends on, and how to recognize a finished result. On a later run, choose steps that fit the new evidence. The workspace can discover personal or organization-level skills and inspect a skill’s instructions before using it. Skill creation is also available after an unfamiliar job is solved for the first time.

**Teach the workspace directly.** An explicit correction can change the current result immediately and apply to future work in the stated context. The operator can see the consequence, such as which accounts moved after a ranking change. If the workspace detects an unstated pattern, it can show the examples and propose a preference. Accepting it makes it durable. A personal preference applies to the relevant operator and scope.

**Improve execution from outcomes.** The workspace can discover that the implementation plan yields verified rollout dates more reliably or cheaply than a chat-first search. Compare the proposed method with the existing method on past cases and test it on held-out cases. Adopt it automatically if answer quality holds and time or cost improves. Changing the meaning of “at risk” changes the operator’s judgment and requires their acceptance. This is how accumulated knowledge improves decisions and recurring work. The design does not require continuous retraining of model weights. [Skill and learning decisions](adr/0002-learn-skills-and-preferences.md)

## 9. Scheduling and background work

**Remember, run, deliver.** “Keep this method” saves the skill. “Prepare it every Friday before my meeting” authorizes recurring execution on that schedule. “Send it to Finance” specifies a separate delivery action and audience. The workspace carries those instructions forward with their respective scope.

**Work while the operator is away.** A scheduled job runs while the operator’s device is offline using connections authorized for background access. If a portal requires a live sign-in, finish independent reads and show precisely which fact remains unverified. Preserve completed results. When access returns, resume the outstanding step and update the review. A partially verified review shows its limits and remains distinct from a completed one. Interactive and scheduled work can use different model or provider routes to meet their different timing needs.

## 10. Multiplayer and skill distribution

**Invite someone into the work.** The initial operator works alone by default. They enable collaboration for the work and invite a second operator. Both operators and the agent can then work on the same artifact. In the intended experience, collaborators can tell who changed the draft or an assumption. When the agent’s new evidence conflicts with a teammate’s edit, surface the conflict for resolution.

**Give someone the method.** Sharing a skill transfers its procedure and expected output. The recipient runs it against the data they can access. Personal preferences travel only when the author deliberately makes them part of the shared rules. Sharing a reusable investigation is a different invitation from granting someone access to the investigation already in progress.

**Handle edits and updates.** An adopter can choose **Save as my own**, which explains that the edit creates an unshared copy, or **Suggest to owner**, which sends the proposed change to the owner for approval or rejection. An approved change applies to the owner-maintained original on the next run, including scheduled runs. Show adopters what changed before their next scheduled run and offer to preserve the prior version as a private copy. Existing private copies retain their own rules.

**Let useful skills introduce the product.** Ideally an external recipient can inspect an author-selected example, understand the inputs, and see what a skill produces before connecting their own data. “Run this on my pipeline” gives that person an immediate reason to adopt the workspace. When packaging a skill for a broader audience competes with delivering the operator’s actual workflow, prioritize the workflow.

## 11. What success means

A first-time evaluation asks whether the harness can complete an unfamiliar job by composing capabilities. A repeat evaluation asks whether it learned a reusable method. Give the repeat fresh inputs and an independently checkable result. Use equivalent evidence, tools, permissions, and success criteria when comparing models.

Measure **correctness**, **time to the first useful finding**, and **total cost per successful job**, including failed attempts and retries. Check the complete action and arguments, source support, and the external readback when a write was requested. Record whether a suitable action was available, whether the model selected it, and whether the right entity and fields reached the tool. Those failures need different remedies.

Report decision-led and mixed runs, where generation entered, and how many jobs finished without general-purpose generation. Call volume alone can rise without improving an outcome. For interactive tasks, choose the least expensive route that meets the quality and responsiveness target. For scheduled tasks, choose the least expensive equally reliable route that finishes by the deadline.

The first end-to-end demonstration is an operator finding a meaningful discrepancy, inspecting the source, and completing an authorized action. A later run on fresh evidence tests the learned skill. Connecting a previously unseen system separately tests the integration claim. The winning model mix, numeric latency and cost targets, and demonstrated provider coverage remain empirical questions. [Research brief](decision-model-research-2026-12-03.md) · [Glossary](../GLOSSARY.md)
