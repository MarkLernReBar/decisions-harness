# The agent workspace Tess would keep open

December 3, 2026 · Design-partner interview · B2B SaaS GTM Operations

Tess Rios is the fictional Director of GTM Operations & Systems at Kilnpath. We asked her to design one interface for an agent she could bring any GTM job. She chose the examples, described how she would steer it, and explained what would make her stop using it. These are desired experiences. The records, quantities and outcomes in her scenarios are illustrative. The user stories below are our synthesis. Quotation marks indicate her words.

> “I reach for it when I have to defend something — when a number is going to be repeated in a room I'm not in, or a rep is going to act on it Monday.”

## The interface she pictured

Tess called it **the counter**, after her grandfather’s repair counter, where two people could put the broken part in front of them and work out what was wrong. Her equivalent is a claim beside an actual account, call or opportunity that she can open.

On a return visit, she wants a short list of open claims. Each line says what someone believes, whose work or number it affects, and who is waiting. A stale claim moves up. For an investigation, three prompts reflect the reasoning she already does: What is the claim? Whose number does it move? What decision changes with the answer? On a first visit she wants to paste a messy Slack thread and a few IDs. For a quick lookup she wants to paste names and leave with the answer.

**Design implication.** Offer one place to ask and to return. Let the depth of the task determine how much structure appears. Requiring every request to become a tracked job would lose the person who has sixty seconds between calls.

## Five jobs, stories and flows

### 1. Answer a rep between meetings

**Job.** When a rep hands me a list of accounts, help me establish which are already customers somewhere in the group so they can use the list responsibly.

**User story.** I can paste the names in plain language, see the parent account and owner for each confirmed match, and see exactly which names need investigation.

**Flow.** Paste the list → match against accessible company records → return one screen with confirmed customers, checked noncustomers and unresolved matches → leave. Tess wants this interaction to be read-only, with no setup or offer to turn it into a recurring check.

**What proves the story.** Every input is accounted for once, and a similar name or possible subsidiary stays visibly unresolved. Tess’s illustrative category counts did not add up to the eight names she supplied. The actual interface should reconcile the rows before showing totals.

### 2. Investigate a problem and challenge the old explanation

**Job.** When a customer receives prospecting outreach, help me identify the extent and cause so Sales and CS can decide what should change.

**User story.** I can ask for every affected account and see which ones my previous check missed.

**Flow.** Start with the rep’s example → inspect the CRM history, implementation record and outreach → compare the old check with the observed records → open a flagged account, inspect the exceptions and test genuinely new accounts as controls → hand Sales a usable list.

**What proves the story.** Each flagged row includes an account ID, owner, touch, date and a short reason. Show what could not be checked. A clean result from the old check cannot explain away the incident that started the investigation. Changing the suppression policy remains a decision for its owners.

### 3. Retire reporting without breaking someone else’s work

**Job.** When I inherit dashboards whose owners have left, help me find what still serves a purpose so I can stop maintaining the rest.

**User story.** I can challenge the agent’s recommendation and have it reassess every affected dashboard using the reason I gave.

**Flow.** Ask which dashboards are used and what depends on them → inspect the initial usage table → correct the assumption that low traffic means low value → trace the Finance numbers, downstream users and workarounds → review what to archive, move to its actual owner, or investigate → prepare owner-specific messages.

**What proves the story.** A quarterly Finance input can survive a sixty-day inactivity check. A dashboard opened daily can turn out to be a workaround for a broken replacement. Tess chooses whom to contact privately before any broader announcement.

### 4. Turn a complaint into a working change across systems

**Job.** When CS repeatedly discovers a sales promise at kickoff, help me fix how the promise travels from evaluation to implementation.

**User story.** I can bring a Slack complaint and three opportunity IDs, steer a proposed fix, and see what was tested before anyone relies on it.

**Flow.** Paste the thread and IDs → reconstruct each failure and expose unavailable evidence, such as the quote → inspect a proposal → adjust it in place → prepare the exact field values, rep wording, CS handoff and backfill mapping → obtain decisions from the people who own them → replay in sandbox against known failures and clean deals → distinguish release verification from whether future kickoffs improve.

**The consequential interaction.** The imagined agent puts a hard stop at closed-won. Tess rejects it because a rep with a signed deal at quarter-end will enter “n/a” to get past it. She moves the prompt to close and the required check to kickoff scheduling. Leah in CS decides what the promise categories mean. Sales leadership reviews exactly what its reps will see. Tess wants to write the rollout notice herself.

**What proves the story.** A replay catches the known failures and lets clean deals through. Later evidence from actual kickoffs establishes whether CS learned about promises in time. Passing the replay answers only the first question.

### 5. Let another operator carry the work forward

**Job.** When I get interrupted or take a day off, let someone continue the work without reconstructing its history or inheriting authority that belongs to somebody else.

**User story.** Maya can open a shared job, add a fourth example, rerun the sandbox check, or revise proposed wording. On return, Tess can see where work stopped, what changed and which decision is hers.

**Flow.** Open the job → see evidence, current draft, tests, open questions and named decision owners → do the next permitted action → leave the updated state for the next person. Private rollout judgments stay private. Tess wants Maya to see when context relevant to the handoff has been withheld, without exposing its contents.

**What proves the story.** The handoff distinguishes sandbox from live and draft from sent. Maya can continue substantive work without being able to send as Tess or approve Leah’s definitions.

## How learning earns a second month

Tess wants the agent to learn the places where Kilnpath’s systems can mislead someone. Her example is using the implementation record when checking for customers being prospected, because the CRM account type can lag the event under investigation.

She wants an editable entry with **the rule, the reason, the record that demonstrated it, and the date**. The convention can travel with the shared investigation to Maya. Using it to change eligibility for outreach or how Andre’s numbers are counted requires the corresponding business decision. If the underlying field changes, the entry becomes **unproven** and stays available for inspection. Remembered output preferences can also save work, such as giving Andre a pasteable list with record IDs. Personal speculation about a colleague stays private.

> “The archaeology drops.”

Her measure of improvement is how much context she and Maya have to reconstruct before making a good decision. Reusing an obsolete check faster would make her worse at the job.

## When she grants the agent her attention

Tess named three reasons to interrupt. A claim she already shared has become false. A quiet system failure is about to affect someone else’s work. Or somebody is waiting on a decision only she can make. A finished job can wait on the worklist. During a call, her example of a worthwhile interruption was a correction to a number she was about to repeat.

The trust-breaking behavior she described most clearly was dropping the awkward record in order to produce a tidy result. In her words, “The day it hands me a clean answer to a question I know is dirty, and I go looking for the account that doesn't fit and can't find it — because it dropped the record rather than show me the mess.”

## Interview record

- session-01#msg=464 — home, prospecting investigation, dashboard retirement, trust and learning
- session-01#msg=728 — cold start, Sales-to-CS systems change, verification, collaboration and resumption
- session-01#msg=834 — quick asks, scoped memory, stale rules and interruption preferences

This is one synthetic operator’s account of an ideal. No prototype was shown in this interview. Human preference, technical feasibility across these systems and delivered behavior remain to be established.
