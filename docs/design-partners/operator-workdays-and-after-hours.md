# A working day in B2B SaaS operations

## Normal responsibilities in an ordinary week

These are standing responsibilities even when everything is working. Queue checks, field questions and in-progress work recur most days. Forecast reviews, launches, releases, close and planning follow their own cycles. The time-stamped walkthroughs below illustrate particular days.

### Tess Rios — Director of GTM Operations & Systems

Runs the GTM operations function and remains hands-on with the CRM, reporting and workflows.

- Set the team’s priorities. Review requests from Sales, Marketing, CS and Finance, decide what deserves operator time, delegate work and follow up on decisions.
- Keep the business using consistent numbers. Maintain operational reports and field definitions, agree on meaning with the business owners, and brief the CRO on figures that affect a decision.
- Oversee how work moves between teams. Maintain ownership, routing, outreach eligibility and sales-to-CS handoffs with the people who use them.
- Help the field and develop the team. Answer record-level questions, coach Maya and document procedures another operator can run.
- Improve the operation. Turn repeated manual requests into a better process or a standing check, and retire reports or steps that no longer earn their upkeep.

**Typical outputs.** An agreed priority list, a leadership brief, a maintained workflow and a delegated decision with a named owner.

### Nadia Iqbal — Senior Manager, Revenue Operations

Maintains the commercial plan and explains how actual performance compares with it.

- Prepare pipeline and forecast reviews. Compare the current book with the previous snapshot, explain material movements and give Sales leadership the deals that need judgment.
- Maintain coverage, capacity and quota models. Keep hiring dates, vacancies, territories and ramp assumptions current, and show how changes affect the plan.
- Reconcile reporting with Finance. Check that the numbers use the agreed period, population and definition, and explain variances down to the underlying records.
- Administer commercial rules. Answer questions about territory, credit and quota, prepare adjustments and record approved rulings with effective dates.
- Run the review cycle and coach the analyst. Turn analysis into pre-reads, help Jules defend the numbers, and track decisions and owners after each meeting.

**Typical outputs.** A pipeline movement list, an updated plan model, a reconciled variance list and a decision-ready pre-read.

### Mateo Reyes — GTM Operations Business Partner

Keeps the frontline sales process working for reps, managers, Marketing and Partnerships.

- Keep work assigned. Review inbound and partner queues, route unowned records under existing rules and send contested ownership to the right manager.
- Keep handoffs timely. Compare lead arrival, acceptance and actual first touch, then follow up with the rep, manager or systems owner responsible for the next action.
- Support frontline teams. Answer process questions, work through exceptions, hold office hours and sit with reps to understand how they actually use the process.
- Maintain the operating playbook. Keep territory lists, temporary coverage, partner registration rules and event follow-up instructions usable.
- Roll out and check process changes. Write the brief for Systems, train the receiving team and inspect subsequent records to see whether the change took hold.

**Typical outputs.** A workable queue, a clear owner for each exception, and a short rule a rep can apply without asking Ops.

### Asha Benjamin — Senior GTM Systems Engineer

Builds and operates the systems that move commercial data into the CRM and into people’s workflows.

- Operate integrations and scheduled jobs. Check freshness, volumes, failures and destination records across product data, the warehouse and Salesforce.
- Maintain the data model. Manage objects, fields, identity mappings, permissions and service accounts. Coordinate shared warehouse changes with Data Engineering.
- Implement approved business rules. Translate routing, enrichment and handoff requirements into workflows, and check what else reads or writes the affected fields.
- Test and release changes. Preview affected records, replay representative cases in sandbox, verify the result in the destination and document recovery.
- Support and maintain what is live. Explain unexpected values to reps and CSMs, resolve failed or duplicate writes, maintain alerts, and remove obsolete fields and jobs.

**Typical outputs.** A reliable data feed, a tested workflow change and CRM records whose values the team can trace.

### Ellis Park — GTM Engineer, Growth

Builds and measures repeatable ways for sellers to reach the right accounts with a credible reason to call.

- Define audiences and buying signals with Growth and Sales. Turn an idea into account criteria, exclusions and a claim the experiment can test.
- Source and prepare accounts. Query CRM and product data, enrich missing fields, deduplicate, apply suppressions and check a sample against original sources.
- Equip reps and launch approved plays. Deliver a prioritized list with a reason per account, draft copy and variants, and coordinate execution with the channel owner.
- Measure commercial results. Track human replies, qualified conversations, held meetings, existing pipeline and cost per usable account.
- Improve or retire plays. Review discarded rows with SDRs, refine selection and messaging, maintain the sourcing workflows, and recommend where to spend the next round of effort.

**Typical outputs.** A cohort reps can work, a play they can explain and a scorecard supporting a decision to repeat, change or stop.

## About the walkthroughs

Five returning synthetic design partners described a representative workday on December 4, 2026. The times are approximate local times chosen by the participants. Use the sequence to understand what interrupts what. None of the times, volumes or coverage arrangements are measured customer data. Tess works at Kilnpath. The other four work at Lindenfold.

Each walkthrough separates daily rituals, rotating or periodic work, and a specific interruption. The after-hours cases distinguish a situation that warrants immediate containment from whether someone is actually staffed to notice it. None of the five reported a formal personal overnight GTM rotation. Asha described a separate platform on-call path for infrastructure.

[All 77 jobs by persona](operator-jobs-to-be-done.md) · [Structured walkthroughs](operator-workdays-and-after-hours.json)

## Jump to a workday

- [Tess Rios — Director of GTM Operations & Systems](#tess-rios)
- [Nadia Iqbal — Senior Manager, Revenue Operations](#nadia-iqbal)
- [Mateo Reyes — GTM Operations Business Partner](#mateo-reyes)
- [Asha Benjamin — Senior GTM Systems Engineer](#asha-benjamin)
- [Ellis Park — GTM Engineer, Growth](#ellis-park)

<a id="tess-rios"></a>

## Tess Rios — Director of GTM Operations & Systems

Kilnpath Software. Interview record session-01#msg=1637.

| Approx. local time | Type of work | What actually happens |
| --- | --- | --- |
| 07:40 | Daily opening | **Read the overnight exceptions before Slack.** Compare sync failures with earlier days. In her example, nine ownership records fail. She fixes three routine cases and parks six that would change someone’s book, recording the error signature for follow-up. |
| 08:20 | Daily rep support | **Answer the customer-status lookups.** Open account and parent records for reps starting calls. Return IDs where the match is clear and name the unresolved possibilities. A lookup that turns into an ownership dispute goes into a separate investigation. |
| 09:00–10:30 | Review-day block | **Prepare and defend the coverage number.** Read the opportunity query, attribution fields and exception list. Take the CRO a number, its uncertainty and two deals needing a human call. Learn which figure the CRO will repeat so Tess knows what to double-check. Leadership decides coverage. |
| 10:40 | Deadline interruption | **Screen a webinar list before the 11:30 send.** Imani asks for help. Check the audience against customers, active opportunities, implementations and recent touches. Send back the named records, counts and matching method. The scheduled replay loses its slot. |
| 11:30 | Rotating deep work | **Make an ambiguous field usable.** One team counts trials and another counts completed evaluations. Test the boundary on three records, trace the consumers and draft the population rule and exclusions. Send the owner the two questions that still need a business decision. |
| 13:15 | Deferred requests and coaching | **Resolve what the morning lookups exposed.** Build a dated account history for a rep and CS lead who both claim it. Give their managers the same timeline and ask for a ruling. Review Maya’s work with her rather than silently taking it over. |
| 15:00 | Build-and-test block | **Try a standing check against known records.** Run a named sandbox sample with known failures and clean controls. The check catches the three expected failures but also stops two controls. Record those examples and queue the next test. |
| 16:30 | Daily close | **Leave Maya a resumable job.** Write what changed, what is parked, who owes a decision and what to open first tomorrow. Today that includes six ownership exceptions, the unsigned definition, the sandbox rerun and Leah’s correction to the proposed field values. |

**What gets bumped.** An imminent webinar send displaces a planned sandbox replay. Tess leaves the displaced work and outstanding tests in writing for Maya and tomorrow’s review.

### After hours

**Who hears about it.** No formal GTM rota was identified. A few leaders text her directly. Tess can contain CRM or outreach problems within her remit. Product Engineering has its own on-call path.

#### A sequence is sending to customers who should be suppressed

Immediate while messages are leaving or the next send precedes the next staffed check. A rep report or a pre-send check reveals the affected records.

- **First responder and authority.** Tess can pause the sequence and suppress the affected set. Imani owns the campaign decision.
- **First action.** Pause first. Read the recipient history, identify who was already reached and hold the remaining affected records.
- **Evidence of containment or recovery.** The sending system shows the pause, the sent count is known and no further affected messages leave.
- **What follows.** Trace the failed suppression and agree on a permanent change with Sales and CS. The campaign owner decides whether to cancel or resume.

#### The CRO’s morning deck contains a wrong number

Time-sensitive correction. In the described case it can still be changed before the morning meeting.

- **First responder and authority.** Tess flags the affected figure to the CRO or presenter in the channel where she gave it.
- **First action.** Trace the number to its source, prepare the correction and tell the presenter which version to use.
- **Evidence of containment or recovery.** The presenter has the corrected figure before it is repeated.
- **What follows.** Reconcile the wider reporting problem during working hours.

#### A customer is about to be promised an unsupported feature

Immediate for the person holding the customer conversation. It is a business escalation to CS.

- **First responder and authority.** Leah or the CS lead controls the conversation. Tess supplies the evidence.
- **First action.** Find the contract or opportunity record showing what was sold and get it to Leah before the call.
- **Evidence of containment or recovery.** Leah has the record in time to correct what is said to the customer.
- **What follows.** Review why the promise was unclear and whether the handoff needs changing.

**Can wait until morning.** A leader texts at night that pipeline looks off. With no customer action or publication before morning, put it first in the morning review.

<a id="nadia-iqbal"></a>

## Nadia Iqbal — Senior Manager, Revenue Operations

Lindenfold Software. Interview record session-08#msg=838.

| Approx. local time | Type of work | What actually happens |
| --- | --- | --- |
| 06:40 | Daily opening at home | **Scan for cutoffs before the inbox takes over.** Read Europe’s overnight Slack handoff, especially anything involving payout, a closed period or a deck about to circulate. Write three priorities and one deliberately deferred item. |
| 08:00 | Morning casework | **Prepare a manager’s credit-dispute page.** Open the opportunity, dated territory agreement and yesterday’s snapshot. Write what moved, its effect on the rep and who decides. An upset manager calls at 08:40. Nadia takes the call and finishes the written account before starting another case. |
| 09:15 | When a figure is due out | **Check the number the presenter will repeat.** Put the source query beside the last signed definition. Reconcile to the underlying records. Tell the presenter whether a difference reflects bad data, a disputed definition or actual movement. |
| 10:30 | Rotating deep work | **Rebuild the part of the plan that changed.** On this day a hire slips. Change the start in the working scenario, preserve the submitted plan and show four months of capacity. Other days this block goes to definition examples or reconciliation. |
| 12:15 | Midday break | **Make room for a difficult conversation.** Take a walking lunch, sometimes with the one sensitive call she has been avoiding. Any ruling that matters still needs a written record. |
| 13:30 | Analyst review | **Review Jules’s movement list.** Pick an ambiguous inclusion and exclusion. Ask Jules to explain both so she can defend the reasoning when she presents. Give her the judgment to work through. |
| 15:00 | Close-cycle dependent | **Reconcile Finance variances or repair hygiene.** During close, classify each variance and name the owner. Outside close, turn unmapped reps, orphan plants or occupied-looking vacant seats into a correction specification for Data. |
| 16:30 | After a ruling | **Close the loop with managers and reps.** Publish the agreed interpretation where reps look, with two worked examples. Check whether the same question comes back. A published answer that leaves them guessing needs work. |
| 17:30–18:15 | Daily close | **Leave the next decision and evidence together.** Before leaving, record unresolved cases, who can decide, what evidence is outstanding and tomorrow’s first check. Jules can continue the analysis. Corrected books or a financial decision go through the appropriate owner. |

**What gets bumped.** A manager’s call interrupts the credit dispute. She protects the written ruling by completing it immediately afterward, even when it delays the next block.

### After hours

**Who hears about it.** No formal RevOps rota was identified. Payroll Ops, the controller or Nadia’s VP may call her for business analysis. Jules covers analysis. Her VP is the escalation for an authority gap.

#### A payroll file is about to pay reps incorrectly

Immediate if the payroll cutoff will pass before the issue can be addressed. A wrong transfer date can leave a rep underpaid for a cycle.

- **First responder and authority.** Payroll Ops or Finance responds first. Nadia is the business escalation for scoping the error.
- **First action.** Compare the file with the effective agreement, identify the known affected reps and tell Finance what remains unknown. Finance or the controller authorizes holding or adjusting the run.
- **Evidence of containment or recovery.** Finance confirms the hold or correction in writing and the affected rep knows what will happen and when.
- **What follows.** Complete the broader reconciliation and root-cause work after the immediate cutoff is protected.

#### New bookings are continuously assigned to the wrong territory

Immediate while new assignments are accumulating. An isolated old error has different urgency.

- **First responder and authority.** Data Engineering handles a faulty job. Nadia investigates incorrect application of a rule. Sales leadership owns a freeze that changes book assignment.
- **First action.** Bound the affected accounts, obtain the sales VP’s decision on freezing reassignments and capture the last bad assignment time.
- **Evidence of containment or recovery.** No new misattributions appear after that timestamp, and the already-affected set is counted.
- **What follows.** Rebuild the historical books and settle credit with the authorized owners.

#### A board or leadership deck has a wrong figure

Deadline-driven. In this example the deck can be corrected before presentation.

- **First responder and authority.** Nadia alerts the presenter and her VP. The presenter owns distribution.
- **First action.** Name the disputed figure and version, reconcile it, and get the correction to whoever will present it.
- **Evidence of containment or recovery.** The presenter can identify the corrected figure and its supporting records.
- **What follows.** Address the broader reporting discrepancy after the meeting risk is handled.

**Can wait until morning.** A rep reports a large pipeline drop at 21:40 before a 09:00 forecast call. The records are intact and no payment or irreversible action is pending. Nadia takes it in the morning.

<a id="mateo-reyes"></a>

## Mateo Reyes — GTM Operations Business Partner

Lindenfold Software. Interview record session-09#msg=824.

| Approx. local time | Type of work | What actually happens |
| --- | --- | --- |
| 07:40 | Daily opening at home | **Choose the one overnight thread that cannot wait.** Scan EMEA Slack, live-buyer ownership questions and notices of Revenue Systems changes. Check leadership email for anything that changes the day. Decide what needs attention before 08:30. |
| 08:15 | Daily exception sweep | **Give unowned work a reachable owner.** Compare the saved Salesforce report with yesterday: missing owner, departed owner, two owners or wrong region. Assign a genuinely unowned record under the existing rule. Send contested named accounts to the regional manager with the timeline. On Mondays, prepare Sara’s missed-touch list against Outreach and the overflow sheet. |
| 08:50 | Live rep interruption | **Settle the next contact while a buyer is waiting.** A rep asks who should act after two reps emailed a plant or a partner claim appeared. Apply the rules of engagement or name the exception owner. Resume the saved report at the next row. |
| 09:30 | Twice-weekly observation | **Sit in the overflow queue with a rep.** Watch where one shift’s work stalls, including steps the dashboard says were completed. On other days use the block to speak with a manager. |
| 10:30 | Protected writing on selected days | **Produce a rule or build specification.** Write the one-page handoff, expected behavior for Revenue Systems or an event triage sheet. A field-event list with suspect routing can displace this block because it has a fixed handoff date. |
| 12:00 | Midday break | **Step away before the afternoon casework.** Mateo describes taking about forty minutes away from the desk before moving into sampling and manager conversations. |
| 13:00 | Rotating sampling | **Establish what happened to a small set of records.** Trace event follow-up into the receiving region, compare partner registration dates with rep activity, or compare CRM acceptance with an actual Outreach touch. Give the relevant owner a short, dated evidence page. |
| 14:30 | Manager conversations | **Agree how the next case will be handled.** Speak with Sara, Dev or a regional manager about a rule their team relies on. Mateo keeps the conversation himself. Managers retain disputed books and Partnerships retains sourcing decisions. |
| 16:15 | Daily close | **Assign the open threads before leaving.** Give each item a name, the specific decision needed and a due time in Slack. A disputed book waiting on a manager and a rollout waiting on a date go to the top of tomorrow’s list. |

**What gets bumped.** A field-event export appears to route plants to the wrong region. Mateo checks the export and prior event touches immediately. The writing block moves to Thursday.

### After hours

**Who hears about it.** Mateo reports no assigned shift and no history of being paged. Overnight, the manager on duty, Revenue Systems or CS follows its own chain. Mateo usually reconstructs the frontline impact the next morning.

#### A new rule sends a region’s inbound to the wrong queue

Immediate while the bad batch grows and reps are contacting buyers. Reps may be the first to report out-of-region records.

- **First responder and authority.** The on-shift manager or Revenue Systems can receive the first report. When reached, Mateo and the engineer work together.
- **First action.** Mateo holds the pilot and asks reps to stop working the affected batch. The engineer reverts routing. Regional managers decide book changes.
- **Evidence of containment or recovery.** Check newly created records in the receiving queues. Mateo’s example was watching an hour of arrivals and inspecting the first twenty. That was his incident check, not a standing SLA.
- **What follows.** Reconcile earlier misroutes, communicate to affected reps and review the rollout.

#### Two people are about to give a live buyer conflicting instructions

Immediate if the second contact is about to reach the same named buyer. An internal ownership argument alone can wait.

- **First responder and authority.** The rep alerts Mateo. Dev can intervene on the partner side and the regional manager on the sales side.
- **First action.** Show both owners the thread and agree on one person to continue. The authorized owner pauses the duplicate outreach.
- **Evidence of containment or recovery.** The buyer has one active thread and one recognized contact, and the second outreach is stopped.
- **What follows.** Settle longer-term sourcing and account credit with the respective owners.

#### A partner receives records outside its scope

Immediate exposure if the share remains accessible.

- **First responder and authority.** Mateo alerts his GTM Ops lead, the relationship owner and the security response owner. Access must be contained by someone able to revoke it.
- **First action.** Take down or request revocation of the exposed share and establish which file, recipients and records were involved. Route the incident through the responsible owners.
- **Evidence of containment or recovery.** Access to the shared link is revoked and its known scope is documented. Copies already downloaded remain a separate question for the response owner.
- **What follows.** Reissue only the intended records under the owner’s direction and revisit the export process.

**Can wait until morning.** A territory transfer arrived one day early for a single rep. Nobody is contacting the buyer and the change is reversible. It waits until morning.

<a id="asha-benjamin"></a>

## Asha Benjamin — Senior GTM Systems Engineer

Lindenfold Software. Interview record session-10#msg=594.

| Approx. local time | Type of work | What actually happens |
| --- | --- | --- |
| 07:55 | Daily opening | **Check arrival patterns before Slack.** Open the freshness view, run logs and Snowflake load timestamps. Look for missing windows, abnormal row counts or late arrivals even when the job reports success. Let it catch up, pause it, or give Data Engineering the upstream evidence. |
| 08:25 | Daily intake | **Sort the queue without beginning repairs.** Read European handoffs, Slack and tickets. Decide who needs a response today and what can be scheduled. Protect the morning against the first request consuming it. |
| 08:45 | Rep and CS replies | **Trace a surprising field back to its first wrong value.** Open the source event and CRM field history. Give the rep or CSM a record-level explanation, or acknowledge the bad value and say when the scoped answer will arrive. |
| 10:00 | Rotating deep work | **Prepare an inspectable technical change.** Review a proposed write set, maintain replay cases, or trace field consumers and vendor match quality. At 10:40 a rep sends a cropped screenshot mid-deal. Ask for the ID, commit to a response time and move undated dependency work to Thursday. |
| 12:15 | Daily second look | **Catch a job that broke after the morning check.** Reopen the feeds and run status. An expired token or partial run since arrival matters more than the earlier green result. |
| 13:00 | Review slot on selected days | **Approve the technical safety of a change.** Walk the builder or field owner through before-and-after values, awkward records and rollback. Sign the technical side or block the write. On days without a review, use the slot for deferred replies. |
| 14:00 | Routine cleanup | **Repair failed writes and duplicates.** Determine which records are missing or duplicated. Choose targeted repair or a replay and check the actual values the downstream user sees. Leave the affected team a plain-language note. |
| 15:15 | Periodic operations | **Check whether queues, alerts and vendors are useful.** On selected days, sit with the people using the queue, tune a noisy threshold or compare provider volume with the contract. These compete for the same block. |
| 16:30 | Daily close | **Verify what will run after she leaves.** Confirm any intended resumption, inspect the first resulting records, and account for jobs that should stay paused. List outstanding cases, who is waiting and what to inspect at the next morning’s feed check. |

**What gets bumped.** A live-deal screenshot interrupts dependency work. She asks for the missing record ID, gives the rep a time and moves the field-consumer inventory to a named later block.

### After hours

**Who hears about it.** Monitoring points to platform on-call. Asha has no confirmed personal Revenue Systems rotation or known overnight mapping backup. A semantic mapping error can therefore survive until a rep reports it or she checks the next morning.

#### A mapping is actively writing to the wrong accounts

Immediate while incorrect writes accumulate, particularly when they trigger outbound tasks or customer contact.

- **First responder and authority.** Platform on-call handles infrastructure incidents. Asha owns a mapping fault when reached. The business owner approves changes to policy meaning.
- **First action.** Pause the writer. Find the first incorrect write and affected IDs. Keep the repair decision separate from the authority to stop.
- **Evidence of containment or recovery.** Confirm bad writes cease. After a controlled restart, inspect the first clean destination records and confirm the bad pattern does not return.
- **What follows.** Plan the historical repair and coordinate any customer communication with CS.

#### Yesterday’s feed silently stopped

In Asha’s example queues stop filling, but no incorrect outbound writes are occurring. This gets business-hours recovery.

- **First responder and authority.** Asha usually detects it in the morning freshness check and involves the upstream data owner.
- **First action.** Warn the queue owner, hold use of stale results as appropriate, locate the missing input window and recover the feed.
- **Evidence of containment or recovery.** New inputs and destination records appear for the expected window, and missed records are accounted for.
- **What follows.** Review why freshness monitoring did not surface the problem earlier.

#### A service credential expires mid-batch

Usually self-limiting when writes fail cleanly. A time-critical live dependency or unsafe retry changes the assessment.

- **First responder and authority.** Asha owns the integration credential. Job infrastructure can involve platform on-call.
- **First action.** Establish which records succeeded before expiry. Restore authorized access, verify a destination write and reconcile the partial batch before retrying.
- **Evidence of containment or recovery.** A real destination record confirms recovery and the rerun does not duplicate already completed work.
- **What follows.** Handle routine rotation and the broader cleanup in the staffed window when no harm is spreading.

**Can wait until morning.** A rep wants a whole territory re-stamped for a changed commission rule. With no ongoing bad writes or customer impact, the business owner interprets the rule during working hours.

<a id="ellis-park"></a>

## Ellis Park — GTM Engineer, Growth

Lindenfold Software. Interview record session-11#msg=848.

| Approx. local time | Type of work | What actually happens |
| --- | --- | --- |
| 08:10 | Daily opening | **Check what sent and what is queued next.** Open Outreach before Slack. Inspect overnight sends, bounces and apparent auto-replies, then scheduled Clay runs. Decide whether a cohort scheduled for today should be held. |
| 08:35 | Two SDR-floor mornings a week | **Inspect the rows reps skipped.** Sit with reps, show three cohort records and ask which they would call first. Find the inclusion rule or explanation that falls apart in conversation. Write down the two observations worth keeping before leaving the floor. |
| 10:05 | When a cohort is in flight | **Build an honest scorecard.** Join activity, replies, meetings and actual spend. Identify meetings that predated the cohort and replies generated by forwarding rules. The head of Growth gets a defensible readout later in the week. |
| 10:45 | Rotating build block | **Define and sample the next cohort.** Close Slack, work in SQL and Clay, apply inclusion and suppression criteria, and spot-check source records before launch. The outcome is a small audience an SDR can defend account by account. |
| 12:40 | Routine plumbing | **Repair a refresh or source mapping.** Inspect scheduled runs and provider field changes. Patch the experiment workflow and check the active cohort for gaps. Shared dbt changes go through their owner. |
| 13:30 | Daily request window | **Clear the decisions holding work up.** Triage new audience requests, answer rep questions, get copy cleared by the channel owner and resolve provider questions together to protect build time. |
| 14:20–15:30 | Example interruption | **Handle a customer’s stop-emailing complaint.** A rep forwards the customer’s reply. Check suppression and whether more messages are scheduled, stop the affected cohort where warranted, and establish who was reached. Signal prototyping loses most of its second block. |
| 16:00–17:15 | Daily close | **Give tomorrow’s SDR a workable starting point.** Send the row changes, which accounts to skip and which two to call first. Update the play rule and verify tomorrow’s scheduled sends. Leave the disputed reply definition, suspect provider and cohort-retirement question visible before signing off. |

**What gets bumped.** A customer asks why messages are still arriving. Cohort triage takes the afternoon signal-prototyping slot. He may salvage a short block, but most of the prototype moves to another day.

### After hours

**Who hears about it.** No known Growth pager. Ellis usually discovers sequence problems in his morning send check. He may be reached informally as the cohort builder, while the channel owner and Marketing Ops control broader changes.

#### A live sequence is reaching suppressed recipients

Immediate while blocked recipients remain queued. Each additional delivery is irreversible. A rep complaint or pre-send check can reveal it.

- **First responder and authority.** Ellis can contain his cohort when reached. Marketing Ops owns suppression policy and the channel owner controls sending configuration.
- **First action.** Stop the cohort and pull the sent and queued recipients. Give Marketing Ops and the channel owner the known affected set.
- **Evidence of containment or recovery.** The sending system confirms the halt, no further sends reach the affected set and prior recipients are enumerated.
- **What follows.** Investigate how the list entered the sequence and let the authorized owner decide any customer response.

#### A live cohort is sending wrong or unapproved content

Immediate when incorrect messages are still leaving at volume, for example a merge field names another plant.

- **First responder and authority.** Ellis stops his cohort. The channel owner controls the approved version and the restart.
- **First action.** Pause sending, inspect what rendered for actual recipients and identify the version and records already sent.
- **Evidence of containment or recovery.** The affected version has stopped and the team can enumerate which recipients received it.
- **What follows.** Repair the mapping or copy and obtain clearance before restarting.

#### An enrichment table is burning credits overnight

Ellis treats this as costly operating work. In his example there is no customer-facing consequence or known overnight page.

- **First responder and authority.** Ellis owns the workflow within the agreed allowance.
- **First action.** Stop the loop when discovered, check the provider run log and bound the spend by table and cohort.
- **Evidence of containment or recovery.** Paid calls to the looping table cease and the affected allowance is understood.
- **What follows.** Explain the cost the same morning and correct the scheduled refresh.

**Can wait until morning.** A founder asks late at night for every plant using a competitor. Nothing is sending or breaking. Ellis scopes the audience, cost and displaced work the next morning.
