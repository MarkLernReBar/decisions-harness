# Blind operator sessions

These are reports written by synthetic design partners using the local product in separate browser profiles. Each received an operator profile and a desk assignment. Their observations describe the build they saw. Controlled checks on the final build are in the [iteration report](README.md).

## first-visit-baseline-ellis

Browser closed. Here's what happened, as Ellis.

## What I thought it did when I arrived

A blank box labeled "Operator," a green "Local service ready," "Saved 0," and one line of promise: *"Answers come back as a sentence, or as an object you can edit, keep, and export."* Plus Attach and Paste.

So I read it as: ask a work question, get an answer plus a structured object I can fix and hand off. "Local service" made me think it ran on my machine. Nothing told me whether it reads the web, my tools, or just thinks — so I assumed it thinks, and I tested it accordingly. I had no permission to put real accounts in, so I used three synthetic rows I wrote myself. That's what I'd do anyway on a first look.

## What I actually got

**First question, conceptual, no data.** I asked what signal would tell a rep a plant is expanding. It answered in a sentence — fine — and then invented a table: *Plant A – Midwest, 10,000 units, "HR Manager mentions new shift," status: verified, 1 source.* I clicked the evidence. The source was my own question. So "verified" and "1 source" meant "the prompt said so." For my job that's the worst possible failure, because a rep reading "verified" believes someone checked.

**Second question, three synthetic accounts.** This was much better. It produced exactly the handoff shape I want: account, location, plants, employees, signal, evidence type, reason for priority, and a **waste flag** column. Negative cases as a column, not a footnote. I'd steal that column set.

But the judgment was wrong in a way I'd have caught in ten seconds:

- It ranked **Corvane** first — an open renewal in 60 days — for a *new-logo* call, justified by "renewal timing suggests a growth phase." A renewal date tells you nothing about expansion. That's a plausible-sounding non-sequitur, and it would put a rep on the phone with a customer 60 days before renewal for no reason.
- **Ridgeway** (second shift in March, six open maintenance tech roles, no open opportunity) was the actual new-logo signal. It put it second.
- **Halden** it flagged as waste — right flag, shallow reason. It said webinar attendance is indirect. The real disqualifier is one plant and 120 people, below our multi-site threshold. It got the answer right for a reason that wouldn't survive a rep asking "why?"

## The step that broke it

Not the wrong ranking. A model getting a ranking wrong is normal; I argue with it.

The break was the correction. I told it, in plain words, that Corvane is a renewal and a renewal date isn't evidence of expansion.

First attempt: rejected outright with *"A comparison names 'No operational expansion signal; vague, indirect evidence; no HR or capex proof', which is not a column in this table."* I never asked for a comparison. My text sat in the box unsent, and the error spoke in terms of its own internal model.

Second attempt, simpler — "Put Ridgeway first": it made a new object, reordered the table correctly, and **left the headline sentence and the Notes still saying "call Corvane Metals first,"** with Corvane's reason still asserting renewal→growth. The document now contradicts itself, and the contradiction is in the sentence a colleague reads first.

That sentence also carries a broken citation: *"Unknown source: message-1."*

I could edit table cells directly and that worked. Editing a cell did not update the sentence.

## What I'd do when returning

I'd come back, but as a table drafter, not a decision-maker. Give it rows I already trust, let it propose the columns and draft the reason text, then rewrite the reasons myself and never ship the sentence. I'd want that sentence editable or gone — right now it's the most-read part and the least correct.

I wouldn't put real account records in yet, and not mainly because of permission. It's because "verified" and "1 source" currently mean "the prompt asserted it," and a rep would believe a check happened. That's the thing that would cost me credibility in one conversation.

What I'd actually show a colleague is the shape, as a question: *here are three rows and this column set — would you use it if the ranking were right?* Not the output as an answer.

One thing it got right and I'd credit: "Kept in this browser, with its material and revisions" is honest, and the revision dropdown is real. That's why I was willing to test with synthetic rows at all.

## first-visit-baseline-nadia

Browser closed. Here's what happened, first person, sticking to what was on screen.

## What I thought it was when I arrived

One box: "What are you working on?" — "Ask for a decision, a table, a memo, a comparison…" — plus Attach and Paste, and a line under Result: *"Answers come back as a sentence, or as an object you can edit, keep, and export."* A "Saved 0" counter and "Local service ready."

That read to me as: put the source in, ask the question, get a working table — not chat prose — that I can fix in place and hand to Kira. That is exactly the artifact I want for a capacity call, because the numbers will move.

## What I actually got

My first two attempts failed the same way. I typed the note into the question box, the way I would write an email. Both times: *"A comparison names '20000', which is not a column in this table."* Then with different wording, *"A comparison names '0'…"*. No result, my text handed back to me. The message made no sense to me; I couldn't tell whether it was my phrasing or my figures.

Guessing, I used Paste → *"Text to add as material"* → Add material. That worked. It produced "Monthly Staffing Capacity Comparison": three rows (January, February, March), columns **# / Month / Gap (Signed - Delayed) / Evidence**, a per-row evidence popover, three notes, and Copy CSV / Export CSV. Editable cells, an editable object name, "Edited locally," and it survived a reload.

What it doesn't have: totals. Kira asked for a comparison to take into a capacity call; there is no total row, no total column, nowhere on the object that adds anything up. It is a grid of three gaps.

And the numbers are wrong. **January gap came out 40,000** — both cases are $0 in January. The evidence popover on that row quotes my own note saying January is 0 in both. The object contradicts the source it cites, in the first row.

## The step where I stopped trusting it

The export, not the table. I clicked Export CSV because the whole point is something Kira can reuse. The CSV is **not** the table on screen. It has two columns that were never rendered: *Total Capacity (J-14 West - Signed Plan)* and *Total Capacity (J-14 West - Delayed-Start Case)*. In the file, January signed = 40000 while January gap = 0. So the gap isn't computed from the two cases — it's a stored number that can contradict the columns beside it.

That's the one I can't work around. A gap that isn't derived means every downstream edit inherits whatever was stored, and nobody opening the file can see that. That's the same shape as the commission workbook that balanced to the cent while a rep's check was wrong. I'd rather the product refused to build the table than hand Kira a file that disagrees with its own display.

## Both totals, and the physical work

Original, as the note states it:
- Signed plan: 0 + 20,000 + 40,000 = **$60,000**
- Delayed start: 0 + 0 + 20,000 = **$20,000**
- Gap: **$40,000**

HR one further month out (April start): the delayed case is 0, 0, 0 inside January–March, so the in-quarter gap is **$60,000** — but only because the $20,000 moved to April, outside the object's three months. Over the same horizon nothing is lost; the whole change is $20,000 of timing. That's the sentence Kira actually needs for the call, and the object cannot express it: no April column, no totals, and the delayed column isn't editable on screen.

What I physically had to do, in order: paste the note as material; ask; notice January was wrong; click into the January gap cell and overwrite 40,000 with 0; click into the March gap cell and overwrite 20,000 with 40,000 to represent the extra month; export; open the CSV and discover the two columns I never saw; sum the rows by hand because nothing totals; then write the timing sentence myself. The scenario columns in the file still say March delayed = 20,000 after my edits, so the artifact I'd hand over is internally inconsistent and only I know that.

A follow-up in the same object — asked for the signed and delayed columns plus a total row — failed with the same unhelpful error, this time naming "100000," a number I never typed. Nothing changed.

## When I come back

I wouldn't use it for Kira's capacity call. I'd rebuild this in a spreadsheet with four columns and two formulas, because those two formulas are the entire job. I'd come back only to check whether the January shift is a one-off or how it reads three-month series in general, and I'd ask whoever runs it for two things before I'd try again: gaps computed from their two inputs, and provenance at the cell, not the row. If the export matched the screen and the totals existed, I'd give it another hour — the editable-object idea is the right idea, and it's the first tool of this kind I've seen that keeps the citation attached to the row.

Not tested: Attach (file), Agent view, the clipboard copy button, and whether "Saved" survives a different browser or machine — the label says "in this browser," which is the detail I'd pin down before promising Kira she can reopen it.

## first-run-candidate-ellis

Closed the browser. Here's what I got for my few minutes.

## What I thought it was

"Operator" — a local-service box with "Local service ready" and a saved counter. One question field, "Ask for a decision, a table, a memo, a comparison…", Attach / Paste, "No material". Three sample buttons and the line "Adds one fictional source to Material."

I read that as: I bring records, it makes the artifact — a table or a memo — and the sample buttons exist so I can see the shape before I risk anything. Which was exactly what I needed, since I can't put our real accounts in a tool nobody has cleared. A sandbox with fictional data was the right first move for me.

## What I actually got

**Run 1.** Clicked "Triage inbound leads". It attached a 294-character sample packet (four fictional leads with source, arrival, score, owner, first touch — one of them, L-127 Evergreen, a demo request with score 88, no owner and no first touch, which any rep would call out). The run finished and the Result area was empty except the label. Then a toast: *"The model stopped before finishing its draft."*

**Run 2.** The retry dropped the sample packet and the answer came back as a refusal: the workspace "reads only the material you attach or paste, and it has no connection to a CRM, database or other system," and inventing the list "would be invented." That was the single best thing the product did all session. It declined rather than giving me four plausible fake leads. I'd have trusted a tool that did that.

**Run 3.** It offered "Paste records for this request", so I wrote seven fictional rows shaped like my actual mess — a consultant who attends every event, an inbound that's really an expansion on an open renewal, a Dutch lead with shared coverage and no named owner, a parent company whose requesting plant is a subsidiary, a partner-introduced deal where the contracting entity is the parent. It produced a table. Columns were right — Lead, Company, Source, Arrived, Score, Owner, Note, plus an Evidence column per row. And rows 1, 4 and 7 were shifted one column right, with the Note text dropped entirely, because I'd put commas inside the company names. Its own Notes panel said so: *"line 2 has 2 more cells than its header, so those cells are not carried into the object."* So it detected the breakage, named it accurately, and shipped the object anyway. The rows it broke were three of the five that needed judgment, and the column it destroyed was Note — the only one a rep would use. It also listed the seven in exactly the order I pasted them, under the description "Ranks the seven leads by urgency, based on freshness, score, and signal strength."

**Run 4.** I asked it to fix the parse and actually rank, saying why. *"The model could not produce a usable object: the draft chose no fields."* The object didn't change.

**Run 5.** Clean six-row paste, no commas, sharper question — which two to call, which one not to work at all. It gave me "Lead Prioritization Decision" with two sections: **"Top Two Leads to Call First"** containing all six leads in paste order, and **"Lead to Exclude from Work"** also containing all six leads, restarting at the same account. Row 1 of both sections is L-201 Halloway. The summary above said it "ranks three leads."

## The step where I stopped

Run 5, when I saw the same account sitting as row 1 under both "call first" and "exclude." Everything before that was a broken parser, and a broken parser is a bad afternoon, not a verdict. This was different: the labels promised a decision the tables don't contain, so the only thing a rep could read off it is contradictory advice about the same plant. That's worse than no list, because it looks like an answer. A table that hands my paste back to me and a headline claiming it ranked the rows is the thing that would cost me a week of a rep's trust if I forwarded it.

I'm not saying its judgment is bad. I never got to see its judgment. Nothing in either table was a decision — no reason column, no per-row sentence, no exclusion. I can't tell whether it ranks well because it never ranked.

## What I'd do on returning

Probably nothing for a couple of weeks, then I'd open "Saved" to see whether the same object is still there — the saved panel says it's "kept in this browser, with its material and revisions," which means no account and no way to hand it to a rep except exporting a CSV. That on its own rules it out for team use right now. The two objects are still sitting there, unchanged, which is a decent sign it doesn't quietly drift.

If someone asks me to try again, the test I'd run is one I couldn't run today: give it twenty rows from a real export — properly quoted, with plants and parents and the consultant — and ask for the five to call and the five to drop, with a cited line each. If the answer to "why this one" is a button that opens my entire paste, it's a drafting surface, not a triage tool, and I'd rather keep my SQL. What would change my mind is a row-level reason I can read on a phone call and an explicit exclusion list with a stated negative case — the same thing I ask of a rep.

The one thing I'd actually show a colleague is the refusal in Run 2 plus the contradiction in Run 5. That pair is more useful than any table it produced: it won't make things up, and it will confidently label things it didn't do.

**Not tested:** Copy CSV and Export CSV (I didn't want to write files or touch the clipboard on a first look), Attach with a real file, the other two samples, Agent view, and anything involving our actual records — which I don't have permission to load, and which is the reason this is a sandbox verdict rather than a verdict on the product's judgment.

## first-run-candidate-mateo

Browser closed. Here is my report as Mateo.

## What I thought it did when I arrived

A single box: *"What are you working on?"* with Attach, Paste, and "No material," plus three starter chips — and one of them was **"Triage inbound leads."** That last one set my expectation more than anything else on the screen. I assumed it took my question and my records and returned something structured I could hand off. "Local service ready" and "Saved 0" told me it was a local tool that keeps what I make. I did not expect a general chatbot; I expected a workspace.

## What I actually got

I typed my three lines — the ones in my desk note, IN-81/82/83 with owners, ages, and the 12-hour target — and asked for a handoff plus something Sara could check.

It returned a "generated object" called **SDR Director Triage Handoff**: a card grid with editable fields (`record_id`, `action_required`, `checklist_for_sara`) and an evidence button per row. It had a CSV export. It saved as Revision 1.

The content was wrong in ways I'd have to catch by hand:

- **IN-81 came back "action_required: yes."** It's 8 hours old against a 12-hour target. Nothing is late. With that row in front of her, Sara opens a record on Jo for no reason.
- **Row 2's checklist carried row 3's problem:** *"Confirm that the region is assigned (missing in IN-83, but not relevant here)."* A sentence that introduces Strand and then says it isn't relevant has no business in a note to a director.
- **Row 3's checklist was circular:** *"Verify if this record meets the 12-hour threshold for action."* That's my original question, handed back as an instruction.
- **All three rows said yes**, so the table answered "which need her attention" with "all of them."

One correction turn fixed a lot. Asking it plainly — IN-81 is inside the target, rank them, the action on IN-83 is assign owner and fill region, drop the stray reference — got me a ranked prose summary that matches my own judgment: IN-83 first, IN-82 second, IN-81 not today. It kept my manual edit to row 1. It kept both revisions and let me compare. That's the part I'd call genuinely good.

## The step that made me decide

Not the wrong flag — wrong flags are correctable, and I corrected one. **It was the evidence panel.** I clicked "Evidence for row 1: IN-81" and it opened *my own 393-character message*. Every row's evidence was my message. Meanwhile the header read *"Matching records: Grove (IN-81), Lake (IN-82), Strand (IN-83)"* — which reads like a lookup, like it went and found the records.

That gap is the thing that matters to me. The table wasn't wrong because it was lazy; it was wrong because it treated my three typed lines as a dataset and then phrased the result like a query result. "No material" sat on the screen the whole time and it never once said *I only have what you typed.* If I hadn't opened the evidence, I'd have carried a false assumption into what I told Sara.

That's the same failure that made me take my own lead-acceptance announcement down years ago: the dashboard was green and the team was clicking "accepted" on everything at 5pm. Technically fine, operationally a fiction. Here the fiction is a triage table with no records behind it.

On the retry, the ranked prose said IN-83 first — and the table underneath listed IN-81, IN-82, IN-83, by age. Sara scans the table. The prose and the table disagreed, and only one of them was right.

**Half the ask landed, half didn't.** The handoff, after one correction, is readable. *"Something she can check for herself"* did not land. The CSV is a copy of my claims, and the evidence is my own sentence. She can confirm the table matches what I typed, which is not a check on the records. What she could actually check is a Salesforce list view or report filtered on last activity and age, with my three IDs — the thing she already trusts.

One honest caveat: I clicked "Copy CSV" and my system clipboard didn't hold the object. I'm not counting that against the product. My browser was running in a separate headless process, so that copy likely went somewhere I can't see, not nowhere. I couldn't verify it either way, so I didn't.

## What I'd do on returning

I'd come back — but not to triage. The editable object with revision history is a reasonable place to **draft the wording** of a rule and its two examples, which is the deliverable I actually care about. That part worked and I'd use it again.

For the triage itself I'd go back to Salesforce first: pull the three IDs where age and last-activity are real fields, then use this to write the note. Before recommending it to Sara or the channel lead, I'd want one thing proven — that it can see records at all, or that it says plainly when it can't. A tool that generates a confident table from three lines I typed is fine as a drafting surface and dangerous as a source.

And I'd tell Sara the same thing I'd tell a rep: the number of rows in this table is not the answer. The answer is one unassignable record on Strand that nobody can work until someone owns it, one owned record on Mo that's five hours past where I'd want it, and Grove, which is fine and should be left alone.

## first-run-retest-nadia

I opened the product cold, used only the browser surface, and stopped where the work stopped being reusable. Here is the account in my own words.

## What I expected to be doing

The page calls itself **Operator**, has one big box — *"Ask a question, paste a meeting note, or drop in a CRM export…"* — three sample buttons (Triage inbound leads, Model a delayed hire, Draft a launch brief), and a "Local service ready" light. Nothing on it explains what comes out the other side. My assumption was: paste the J-14 note, get back a comparison I can paste into the capacity pre-read. It also said *"Your CRM isn't connected"*, so I went with my note as the only source, which is all Kira has anyway.

## What I actually got

Pasting the note as one message and clicking Ask returned, in about twenty seconds, a generated object called **"Original vs Delayed start"** — a period comparison table with Month / Original / Delayed start / Gap / Evidence, the derived formulas listed underneath in plain text (`row 4 = row 1 + row 2 + row 3`), a Copy CSV and Export CSV button, and each row's evidence pointing back at my message. Totals: Original **$60,000**, Delayed **$20,000**, Gap **$40,000**. That is right, and better than a spreadsheet in one respect: I could see the formula, so I could tell Kira why the number is what it is.

Directly above the table, though, sat a line I did not cause:

> The delay control could not load. Failed to fetch dynamically imported module: http://127.0.0.1:59560/period-shift.mjs

That is the half of my request that moves the start date. The product had answered "the delayed column follows the selected months-later offset, so a revised start date is one adjustment" — and the adjustment was the thing that failed to load. It gave me no error to act on; the page just quietly delivered one scenario instead of two.

## The step where I stopped trusting it

I asked for a third scenario, one month later again. It came back as revision 2, and that revision is where I lost confidence:

- The **Delayed start** column was wiped to $0 / $0 / $0 — the March $20,000 gone — and its total became a blank input cell while every other total stayed a formula.
- A new column labelled **"Total (Jan–Mar)"** appeared that is just a copy of Original row by row ($0 / $20,000 / $40,000), summing to $60,000 in the footer. A column called "total" whose contents are not totals is precisely how a wrong number gets past a reviewer.
- The one-more-month scenario returned as all zeros through March with a $60,000 gap, and **April never appeared**. So a $20,000 slip reads as $60,000 of capacity destroyed.
- When I finally got the delay control to render, it was "Custom monthly amounts" with the −/+ arrows greyed out, because the figures had been typed rather than set. My next ask — set the control to 2 months later — produced revision 3, which restored the delayed column, deleted the delay control entirely, stripped the dollar formatting down to bare `20000`, and added the note *"Delayed start is a hypothetical scenario with no capacity until February."* Its own March cell says $20,000.

That last note is the one that decides it for me. A note that names the wrong month, sitting under a cell that contradicts it, is worse than no note. If Kira repeats that sentence in the capacity call she is wrong in front of the people who fund the req.

**One thing I had to do by hand:** after the product zeroed the column, I clicked into the March "Delayed start" cell and typed `$20,000` myself. It held, and it survived a page reload — but the delayed total stayed blank, because that one cell is an input, not a derived value like the others. So the product will accept my correction and still not total it.

## The numbers, from the note, not from the artifact

| | Jan | Feb | Mar | Jan–Mar total |
|---|---|---|---|---|
| Original (signed) | $0 | $20,000 | $40,000 | **$60,000** |
| Delayed start | $0 | $0 | $20,000 | **$20,000** |
| One more month (2 months later) | $0 | $0 | $0 | **$0**, with **$20,000 in April** |

Gap in-window against the one-more-month case is $60,000; against the signed-case-to-April comparison it is $40,000. The second number is the one I would actually say out loud, and the product cannot produce it, because its table has no April.

## What I physically did

Pasted the note once, clicked Ask, waited, read a table, clicked into one cell and typed $20,000, reloaded the page to make a broken control appear, typed three more questions, clicked Copy CSV. Four revisions exist now, the object renamed itself mid-session ("Staffing Scenarios for Req J-14 (West)"), and revision 2 — the wrong one — is still in the version dropdown next to the right one. If I hand Kira a version number I also have to hand her a warning about which versions are wrong.

Two honest gaps in what I could check: clicking Copy CSV and Export CSV… produced no on-screen confirmation, and from where I sit I cannot see a clipboard or a downloaded file, so I don't know whether Kira would actually receive anything. And the delay dropdown is a native select that my browser transport cannot drive, so I tested the one-more-month case by asking in words rather than by using the control — which the product then removed anyway.

## When I come back

I would open the saved object rather than start over — it is the only object in the account, so there is nothing to find. But I would not build the capacity comparison here again; I would take the $60,000 / $20,000 / April $20,000 into a sheet where I control the horizon, and write the one line Kira can repeat: *"The signed plan is $60,000 of capacity in the quarter; the delayed start is $20,000; a second month's delay moves the whole $20,000 into April and leaves the quarter empty."*

What would bring me back is narrow and specific: a horizon that follows the scenario — if the start moves, the table grows a month instead of dropping the money — and a delayed total that is a formula like every other total. I do not need it to write the sentence for me. I need it not to lose a month.

## first-run-retest-mateo

## What I thought I was looking at

The page called itself "Operator" and gave me one thing: a box headed "What are you working on?" with the placeholder "Ask a question, paste a meeting note, or drop in a CRM export…" Under it, three sample buttons and a line that answers a question I hadn't asked yet — *"Your CRM isn't connected. These examples include the records they use."*

That last line set my expectation honestly, and it's the reason I didn't expect magic: I was going to hand-type three records, and it was going to work on what I gave it. The footer under the result area said it plainly too — "Answers come back as a sentence, or as an object you can edit, keep, and export." So: a chat box that turns a paste into a document. Good. That's a thing I'd use.

## What I actually did, and what I got

I clicked "Triage inbound leads" first, because I'd rather watch it work on someone else's records than on mine. It started running immediately — no confirmation. Four fictional leads came back as a table: Lead, Company, Source, Arrived, Score, Owner, First touch, Evidence.

Two things in that sample made me sit up. The summary said the leads were "ranked by urgency," but the rows ran 2h, 9h, 26h, 31h — ordered by how recently they arrived, which is the opposite of urgency when the clock is a deadline. And row four, a demo request 31 hours old with no owner and no touch, was just sitting there in the last row with "None" in the Owner column and no flag on it. I filed both and moved on, because it was sample data and I hadn't paid for an opinion yet.

Then "Start my own work" cleared the example and gave me my box back.

I typed the three records from my desk and the rule as I'd say it out loud — first meaningful contact within 12 hours of arrival — and pressed Ask. About fifteen seconds later:

> **Records needing attention: IN-82, IN-83.**

And under it, a table with Record, Owner, Disposition, Reason, Evidence. That table was better than the sentence. It had all three rows:

| Record | Owner | Disposition | Reason |
|---|---|---|---|
| IN-81 · Grove | Jo | Inside window | 8 hours elapsed; 4 hours remain. No touch is recorded. |
| IN-82 · Lake | Mo | Needs follow-up | 17 hours elapsed with no recorded touch, 5 hours past the deadline. |
| IN-83 · Strand | not assigned | Needs assignment | 20 hours elapsed with no recorded touch, 8 hours past the deadline. The routing region is missing. |

The arithmetic is right, and I want to be fair about why that matters: it didn't just label things, it showed the subtraction. "4 hours remain" is a sentence I can check and disagree with. That's the difference between a tool I'll use and one I'll stop reading.

But the sentence at the top left out IN-81. The one record where a nudge today actually prevents a miss — four hours left, no touch — was excluded from "needs attention," by the same object whose own table called it "Inside window." That's the thing I've learned to look for: not a wrong number, a wrong *filter*, sitting quietly next to the right number.

## The step that made me trust it — and the one that pulled me back

I pushed back once, in my own words, the way I'd push back on a colleague: it still has four hours, so it needs attention too, and then write this as something Sara can actually read.

It didn't get defensive and it didn't just re-render. It said: *"IN-81 was missed due to a filtering error — it meets the rule and is within the 12-hour window."* It put that sentence in a Notes section on the object, in the artifact, not buried in chat. It rebuilt the object as a card — Rule, Records to Chase, Order of Priority, Prerequisite for IN-83 — and kept a revision selector reading "Revision 2 of 2." The collapsed "Earlier in this session" still held my original paste and the wrong one-line reply.

That's the moment I trusted it. Not because the answer was right, but because the correction was *durable and visible*. My version of that: when I got the lead-acceptance dashboard wrong, I took my own announcement down. This thing left its mistake in the Notes and kept the old version reachable. Somebody reading this later sees that it was wrong first, and why. That's rarer than accuracy.

Then I clicked "2 sources" on the rule and lost some of it.

The panel said, in its own words: *"Source not in this workspace — The object cites 'message-7a79819e421c6a95,' which is not among the material here. It may have been removed after the object was made."* The other source was "Your request" — my own question. The sentence above had a chip on it reading "Unknown source: message-7a79819e421c6a95."

So I follow the citation trail and it terminates at me and a dead id. The rule it's citing is a rule *I typed*. Every number is a number I typed. And the object's own footer says "Last saved in this browser," with a counter reading "Saved 2" — there is no share, no link, nothing Sara can open. My options are "Copy text," "Copy CSV," "Export CSV…"

That's the honest boundary of what I got: it does careful work on my paste, it shows its work, it admits its errors and keeps them. It cannot tell me anything about IN-81 that I didn't already type.

## Where I'd have stopped, and what I'd send Sara

I'd stop here in real life, and I'd stop using the sentence. The sentence is the part that dropped a record. The table and the card are the part I trust.

Here's the handoff I'd actually send — mine, in my words, because the "exception owner" line is the one thing the object left empty and it's the line that decides whether this works on a Tuesday:

> **Three inbound records that haven't been touched**
>
> The rule: first meaningful contact within 12 hours of arrival. Nothing on these three has been touched yet.
>
> **Strand (IN-83), 20h, 8 hours past, no owner, no region.** This is the one that needs you. Nobody can touch it because it has no region, so it's not a rep problem, it's a routing gap — Revenue Systems sets the region, and the book goes to the regional manager under the rules of engagement. Until one of those two happens, the clock keeps running and there's no name against it.
>
> **Lake (IN-82), 17h, 5 hours past, Mo.** Mo's record, untouched. Ask Mo what happened yesterday — late handoff or the record landed in a queue nobody was watching.
>
> **Grove (IN-81), 8h, 4 hours left, Jo.** Still inside the window. This is the only one where today's conversation saves the miss instead of explaining it.
>
> What you can check yourself: the three ages and three owners in Salesforce, against the 12-hour rule. Two of the three are already past it.

Note I put Strand first, not Grove. The product ranked by how close to the deadline; I'd rank by which record needs *Sara* rather than a rep. That's a disagreement, not a defect — but it's mine to make, because I know which of those three she can actually move.

And on "something she can check for herself": I got a snapshot, not a check. She can read the paste. She can't open anything, and nothing on it will look different tomorrow evening except that the numbers will be stale. So the check is still Salesforce, and this handoff gets her there faster with a shorter list. That's not nothing — it's most of my job — but it's a slide in Slack, not a place.

## When I come back

I'd come back for the correction behavior, which I did not expect. I'd come back with a paste, not a question — I won't ask it what's in Salesforce, because the first screen already told me nothing is. And I'd skip straight past the one-line answer to the object underneath it, because the one-line answer was the only part that was wrong.

What would change my mind about keeping it: the ability to hand someone a thing that opens, shows the same three records with the clock still running, and reflects what happened after the first chase. Or — cheaper, and probably enough — citations that point at a system record instead of at my own sentence. Right now I'd have to tell Sara "trust the ages, I typed them," and I'd rather tell her where to look.

Before it goes near a shift I'd watch one rep use a card like this on a real record, then check the first three records a week later. A green result and a card nobody opened tell me different things, and I've been fooled by the first one before.

## first-run-confirmed-nadia

I stopped at the point where I'd normally stop: I have both totals, an export, and I know what the object is. I'd send Kira the numbers but not the file as it stands.

## What I expected when I arrived

A box that said I could paste a meeting note and ask a question. It also offered three sample buttons, including "Model a delayed hire" — which is roughly my job here, so the pitch read as: paste the note, get the comparison, hand it over.

## What I actually got

I pasted my note with the Kira context and pressed Ask. It produced one object, "Signed plan vs Delayed-start": a table with January, February, March and a **Total** row, a Gap column, and a control labelled **Delay vs. signed plan** sitting at "1 month later."

| | Signed plan | Delayed-start | Gap |
|---|---|---|---|
| Jan | $0 | $0 | $0 |
| Feb | $20,000 | $0 | $20,000 |
| Mar | $40,000 | $20,000 | $20,000 |
| **Total** | **$60,000** | **$20,000** | **$40,000** |

Then I moved the start one more month to "2 months later":

| | Signed plan | Delayed-start | Gap |
|---|---|---|---|
| **Total** | **$60,000** | **$0** | **$60,000** |

The signed plan column didn't move, which is right — it's signed.

## The thing that matters more than the totals

**It didn't read my delayed case. It computed one.** My note stated the delayed figures explicitly — Jan $0, Feb $0, Mar $20,000. The product's own sentence says the delayed column "follows the plan from the selected months-later offset." It defaulted to one month later, shifted my plan, and the shifted numbers happened to equal what I'd written.

So the answer is right by coincidence. If HR had described a five-week slip, or two months at half capacity, or a start that isn't the first of a month, it would have overwritten my figures with its own shift and shown me a tidy table either way. The agreement here is the dangerous part: it makes the tool look like it understood me.

Which is why the one test I ran mattered. I typed $5,000 into February's delayed cell. It held, the totals moved to $25,000 delayed / $35,000 gap, **the selector flipped itself to "Custom monthly amounts," and both −/+ steppers greyed out.** That was the moment I trusted the thing — it admitted its own bookkeeping had changed rather than quietly keeping the old label. Reload also kept my edit, so the object is durable in this browser.

Two things cost it trust. The first render showed a Total row of empty boxes with "Loading the calculation module…" underneath — a half-drawn table with a blank Total is precisely the clean-looking rollup I distrust. And the **$60,000 gap at two months is arithmetically right and rhetorically wrong**: over a Jan–Mar window the whole period now falls before or at the start. It is not "we lose all our capacity." The table also shows the start month's zero identically to the pre-start zeros, so the boundary is invisible.

## What I physically had to do

1. Pasted the note, pressed Ask, waited for the totals to fill in.
2. Clicked **Copy CSV** — the clipboard was blocked; I got a dialog telling me to select the text and press ⌘C myself.
3. Clicked **Export CSV…** — **no confirmation of any kind.** No toast, no filename, no file I could see. I do not know whether that exported.
4. Moved the offset by one month, re-read the totals.
5. Ran the $5,000 edit test, reloaded, then typed February back to $0 to leave the object truthful.

## The export isn't reusable enough

The CSV opens `Month,Signed plan,Delayed-start,Gap,Sources`. Every row's source is the single string "Your request" — the whole pasted message, not the plan line. Worse, **the file doesn't record which delay offset it represents.** Nothing in it says the delayed column is "start one month later." The number would leave my hands without its own assumption attached, and that is exactly what gets argued about in a capacity call. Formatting is inconsistent too — `"$20,000"` quoted, `$20000` and `$60000` bare — which lands in Excel as a mix of text and numbers.

Also missing from both the table notes and the export: my own qualifier, that these are scenarios and not bookings. It survived only as a sentence in the chat response. In an object Kira reuses, that sentence is the most important cell in the file.

## When I come back

The object persisted, so I'd reopen it rather than re-paste. I'd set the offset **before** typing any figures, since touching a cell locks the scenario control. I'd export both cases into one sheet with an explicit `start month` column and fix the number formatting, and I'd add the row that says these are scenarios, owner HR, not bookings.

I'd use this for the arithmetic and the side-by-side — it's faster than rebuilding a sheet and the derived-value list ("row 4 Signed plan = row 1 + row 2 + row 3") is the kind of stated formula I like. I wouldn't send its output. And I'd want to know one thing before relying on it with Jules: whether it will ever refuse to shift my numbers when my numbers and its model disagree. Today it just replaces them.

## first-run-final-ellis

Browser closed. Here's the write-up.

## What I thought I was walking into

The tab said **Operator** and nothing else — no tagline, no line saying who it's for. Under that, a health light ("Local service ready"), a "Saved 0" counter, and one box: *"Ask a question, paste a meeting note, or drop in a CRM export…"* Below that, "Your CRM isn't connected," and three sample buttons: triage inbound leads, model a delayed hire, draft a launch brief.

So I read it as: paste material, get an answer back as a table. My guess was it'd be a general analyst — the three samples span lead ops, headcount, and marketing, which is either "for GTM teams" or "for anyone with a spreadsheet." I also noticed it's built to be attached to a CRM eventually, which is why I started with the sample rather than my own data.

## What I actually got

I ran **Triage inbound leads**. It produced a table called "First-contact review" — columns for record, owner, disposition, reason, evidence. Two rows flagged:

- **L-121 · Cedar & Fir** — owner Jo, 17 hours with no touch, 5 hours past a 12-hour first-contact deadline.
- **L-127 · Evergreen** — unassigned, 31 hours no touch, 19 hours past, routing region missing.

Everything else went into **Notes**, with reasons: L-118 still inside the window with 10 hours left, and L-124 *"contacted at hour 3 against a 12-hour window — confirm whether this channel qualifies as meaningful contact."*

I opened the source packet and checked the arithmetic myself. All of it is right: 31−12=19, 12−2=10. Every row's evidence button shows the exact 52-character line it came from, not a paraphrase. And L-124 is the one genuinely arguable case, and it **refused to decide it** — it named the policy question and left it to a person. That's not a small thing. Most tools of this shape take "contacted" as compliance and move on.

I typed my own test next (invented rows, no real records — I don't have cover for that yet): four trial signups with the traps my own accounts actually have — a single plant with six users, a nine-plant parent company where the signup form named one subsidiary, a consultancy with forty users, and a two-site shop with no contact name. That's where it came apart.

It decided on **site count alone**:

| | what I gave it | what it said |
|---|---|---|
| Hollis Forklift | single plant, 6 users, day 3, maintenance planner | **skip** — "single plant; consultants are not buyers" |
| Crandall Group | 9 plants, 2 users, day 11, procurement | **call** — reason ends "no evidence of absence in buyer status or site count" |
| Beacon Advisory | consultancy, 40 users, 4 webinars | **skip** — "consultants are not buyers" |
| Pembroke Fabrication | 2 sites, **1 user**, day 2, **no name, phone only** | **call** — "site count supports eligibility" |

Three specific failures, in order of how much they cost:

1. **It ranked one login above six.** Pembroke gets a call; Hollis gets skipped. Six people at a plant logging in during a trial is the most expensive-to-fake signal on the page, and it was ignored in favour of the cheapest field. This is my own history repeating: the first script I ever wrote delighted my manager and annoyed the reps because it optimised the attribute that was easy to collect, not the one a seller could use.
2. **It copied its reasoning between rows.** Hollis's reason includes "consultants are not buyers." Hollis is a forklift plant. Same sentence appears verbatim on Beacon. That's template fill, not four judgments, and it means the reason can't survive a phone call — I'd be reading a rep a line about consultants while they're looking at a fabrication shop.
3. **The columns don't hold one kind of thing.** "Site count" contains `9`, `single plant`, and `consultancy`. "Action" contains `skip`, `call`, and a three-sentence paragraph. Nothing here can be sorted or filtered, so it's a picture of a table rather than a table. And "not a buyer" got used for a maintenance planner — that's a claim about authority, not about whether the person is worth a call, and the tool treated them as the same thing.

## The step that settled it

Two moments, pulling opposite ways.

It **earned** real credit on the sample: correct arithmetic, citations I could verify character-count-exact, exclusions shown with their reasons instead of dropped, and one ambiguous case handed back to me as a question. I know how easy it is to make the demo look like that, though.

What actually decided it was smaller. I edited Hollis's action cell to "call the planner — 6 users on day 3 is real usage; single plant is a valid start, multi-site is expansion," reloaded the page, and **my correction was still there**. It's a workbench, not a printout. That's the first thing all day that felt like a tool I'd use rather than one I'd screenshot.

Then I looked at what my correction had done to the record. The buyer status still says "not a buyer" three cells to the left of my "call the planner." The saved panel says **"1 revision."** My line and the machine's line now sit in one table with nothing marking which is which, and the object is described as having a single revision. If I hand that to a rep, they can't tell whose judgment is whose — and the whole reason I'd hand anything over is so they can trust the reason enough to open with it. That's an abandon-the-idea-in-this-shape problem, not a bug report.

## What I'd do on a return visit

I'd come back with **one** thing, and I'd come back to the same two objects, because they persist in this browser with their material.

The concrete artifact is three rows to a skeptical SDR, in Slack, with the question "which of these would you call first and which is a waste of your morning" — which is how I actually test anything. I'd send the Hollis row, the Pembroke row, and the L-124 note from the sample. Hollis vs. Pembroke is my whole argument about usage-versus-site-count in two rows, and the L-124 note is the best example of the tool behaving well that I have. I'd also send the CSV export as an attachment — I saw the button and did not open the file, so I can't tell you whether the export is usable yet.

Two things stop me going further than a sample, and neither is a feature request:

**I still don't know where the text goes.** "Local service ready" and "Contacting the local service…" tell me there's a service. "Kept in this browser" tells me where the *objects* live. Neither tells me whether the row I paste is sent off-machine to a model when I press Ask. That's the specific unanswered question standing between this and a real export, and I won't put a customer list in a tool until someone answers it in one sentence.

**And I'd want a column for who said what.** If the reason column can't distinguish a generated claim from a rep's correction, the table isn't a handoff — it's a document that borrows the authority of the person who touched it last. Left as it is, I'd be the one vouching for lines I didn't write.

My favourite idea here is the one it's least good at. It's a competent timer-and-policy reviewer with honest citations, and the sample showed real care. But the thing I'd actually pay for — telling me which of four plausible trials will turn into a conversation — it answered by counting plants, and counted wrong.

## first-run-final-asha

I closed the browser. Here's what happened.

## What I expected walking in

A teammate said "try it before you hand it any company data," so I read the page as a data-handling promise first and a capability second. What loaded was a single question box, a `Local service ready` dot, a `Saved 0` counter, and three sample buttons under "Your CRM isn't connected. These examples include the records they use." The name in the corner is Operator. Nothing on the page told me what it produces — a table, a memo, a set of tasks — so I assumed it was a general "ask about your pipeline" assistant, the kind that summarizes and suggests and leaves you to check the arithmetic.

## What I actually got

I asked my real question first, with nothing attached — how to model a trial that opened under a plant entity but renews through the parent. It didn't answer. It stopped, cleared my text, and told me to attach what the result needs. That's the right refusal, and it cost me my typed question, which I'd have to retype.

Then I ran `Triage inbound leads`. The material panel showed a 316-character packet with four records and one rule ("First meaningful contact is due within 12 hours"). The result was a table: Record, Owner, Disposition, Reason, Evidence. Two rows — L-121 and L-127 — and a Notes section holding the other two records with why they didn't qualify. Every row's reason was arithmetic I could check against the packet, and it was right: 17h against a 12h deadline is 5 hours past; 31h is 19 past. It also surfaced L-124, where contact was logged at hour 3, as a question rather than a verdict ("Confirm whether this channel qualifies as meaningful contact"). That's the shape of a handoff I'd actually accept — the exceptions, the reasoning, the near-misses kept visible instead of deleted.

## The step that decided it

Two steps, opposite directions.

**What earned trust:** I opened the evidence cell on L-121 and got a 52-character span — `L-121 | Cedar & Fir | owner Jo | age 17h | no touch.` — which is a true substring of the packet, with `Show original` and `Show in material` next to it. I could follow one record from source text to disposition without leaving the page. That is the test I run on other people's pipelines, and it passed on the first try.

**What lost it:** I asked a follow-up — which of the two should be worked first and what justifies the order. It gave me the right order (L-127 first) and a second object, and then, on L-121, it wrote: *"17 hours elapsed with no recorded touch, 5 hours past the deadline. This is within the 12-hour window for meaningful contact…"* The cell contradicts itself in one sentence, and it's wrong. It also upgraded L-127's missing routing region into "a critical gap in assignment and compliance" — nobody in that packet said compliance. And the citation degraded on exactly the turn where the claim got more opinionated: turn one gave me the row span, turn two gave me the whole 316-character packet with no span at all.

So the structured pass was sound and the narrative pass invented a fact and a business consequence. The pattern I'd write down: **the tighter the claim, the looser the citation.** That's backwards from what I need.

Two smaller things in the same family. The table cells are editable, so I changed L-127's owner from `not assigned` to `Mateo` to see what would happen. The header flipped to `Edited locally`, but the disposition still read `Needs assignment` and the reason still said the region was missing — my half-edit sat next to the generated half with nothing marking which was mine. My edit also propagated into the next generated object's Owner column, unmarked. And the CSV export faithfully carried the contradiction, with the source span right there beside it:

```
Record,Owner,Disposition,Reason,Source detail,Sources
L-127 · Evergreen,Mateo,Needs assignment,"31 hours elapsed…","L-127 | Evergreen | owner not assigned | age 31h | no touch; region missing.",…
```

That export is honest in an important way — it prints the raw span next to my edit, so a careful reader catches the mismatch. But I'd have to be that careful reader, and I only got the row-level span on the first object.

## What I'd do returning

I'd come back, for one narrow use, and I would not hand it a CRM export yet.

- **Come back with:** a single already-approved packet of exception rows plus the written rule, and ask for the exception table only — owner, disposition, reason, evidence. That half of the product worked, the arithmetic held, and the evidence was inspectable. This is a plausible way to clear the tedious part of a Monday triage without me writing a script for a one-off.
- **Not yet:** the "work these in this order and here's why" layer. It's the part I'd actually want, and it's the part that produced a self-contradicting sentence and an invented compliance risk on four rows of fictional data. Before I'd use it, I'd want the evidence span to stay pinned to the row on every turn, and I'd want edits I make to be visibly mine so the export can't blend my judgment with the model's.
- **What I'd check first on the return visit:** whether the object and my edit are still there, and what `Saved 1` is counting. The first object survived a reload with my edit intact and the `Edited locally` chip — good. But two objects were on screen and the counter still said 1, and there's no visible save control, so I couldn't tell what "saved" means or what I lose by closing the tab. That's the kind of ambiguity I'd resolve before I put anything real in it.

What I did not test: the real path with my own material (I brought none, by instruction), revision 1 of the second object (the revision control is a native picker my transport can't operate), and whether a downloaded CSV actually arrives — the export dialog says plainly that the page can't confirm the file landed, which is the honest answer and the reason I read the text in the dialog rather than trusting a download.

## integrated-first-visit-asha

**Asha Benjamin — first visit, no company material.**

**What I thought it was when I arrived.** A page called Operator sitting on the laptop, "On-device model ready," a count of saved objects at zero, one big box that says *Ask a question, paste a meeting note, or drop in a CRM export…*, and under it the honest line "Your CRM isn't connected. Records and model calls stay on this device." I read that as: a chat box that would read whatever I pasted and answer me in prose. That's what most of these are. I had nothing to paste, so I nearly closed the tab.

**What I actually got.** I clicked their own sample ("Triage inbound leads") and got an object instead of an answer. A summary line — *Records needing attention: L-121, L-127* — then a table with Record, Owner, Disposition, Reason, and an Evidence column with a button per row. Below it a Notes section for the rows that were fine and why. Every cell was editable. There was Copy CSV and Export CSV. And an "Agent view" that showed what the page calls `window.workspaceBridge.snapshot()` — five controls, each with a ref, a component type and `press`, and the note that Press sends a real step through `bridge.act()`. So the output isn't text about records; it's a small application with a machine-readable surface. That's a different product from the one the placeholder promised, and a more interesting one.

**The step that made me trust it.** I opened the evidence for row L-121 and got the literal source line: `L-121 | Cedar & Fir | owner Jo | age 17h | no touch.` The claim in the row was "17 hours elapsed with no recorded touch, 5 hours past the deadline." The evidence matched the claim, and the arithmetic matched a 12-hour rule stated in the same packet. That is the check I actually run — I don't care that a number looks plausible, I care that I can walk from the cell back to the exact input text without asking anyone. I then typed in four invented rows of my own (clearly labelled invented — I wasn't going to test this with a real book), including a deliberate trap: L-203, age 20h, contacted at hour 15 against a 12-hour window. It caught the trap and called it "Contact logged late," and it kept my row L-204 (owner present, region missing) out of the follow-up queue with a reason, rather than inventing urgency. I edited one reason cell myself; it marked the cell "Edited by you," survived a reload, and — this is the part I didn't expect — my wording came back inside the model's next revision. Evidence on the revised rows showed *2 sources*, both quoted in full: my original message and my follow-up. That is a plausible small repo of provenance, and it's the thing I'd have built badly myself.

**Where it lost me, and it lost me on the second question.** I asked it to change the rule to 24 hours and revise. The answer paragraph said *no records are late*, the notes said *"Summary line matches row data"* — and the L-203 status cell still read **"Contact logged late"**, with a reason that said *"within 24-hour window but after 12-hour mark; still within 24-hour window."* The object contradicted its own answer while confidently asserting it didn't. That is the exact failure I have heard described as "the numbers look fine" after a feed stopped. It didn't crash; it agreed with itself in prose and disagreed with itself in the cell. Separately, on the first pass it silently dropped the missing region from L-204's reason until I typed the note in myself — the field survived in the source row, but not in the output.

So: the provenance is real and better than I expected; the consistency between the summary and the cells is not, and the product's own confidence is not calibrated to that gap. I would not point a scheduled job at this, and I would not yet put a customer's records through it. Not because it's wrong often — I don't know that — but because when it is wrong, it tells me it's right, in a table, with a summary line on top that a manager would quote.

**When I come back.** With a replay set I write first, not company data: the same record appearing under two owners, a contact I'd argue doesn't count as meaningful (a voicemail reply), two disagreeing dates on one row, and one row that should legitimately produce nothing. Written expectations for each, then I check three things in order: does every row carry evidence I can open; do the cells and the summary line ever disagree after a rule change; does an edit of mine survive as data rather than as prose that gets re-summarised. If that holds I'd want the bridge — `snapshot()`, `act()`, real steps — because that's the only part that would save me writing a UI, and it's the part I can wire to a job and pause. Until then this stays a thing I try with invented rows on a Friday, which is roughly what I did today.

Done: no artifacts changed; visited Operator, ran its sample and two prompts of my own invented test rows, edited one cell, reloaded, and closed the browser.
Evidence: sample result table with per-row evidence matching `L-121 | Cedar & Fir | owner Jo | age 17h | no touch`; my four invented rows all dispositioned (L-201 inside, L-202 needs assignment, L-203 contact logged late, L-204 inside, region note dropped); reload restored the object with my edit marked "Edited locally"; 24-hour revision produced the answer "no records are late" while the L-203 Status cell still read "Contact logged late", notes claiming "Summary line matches row data".
Not tested: whether anything actually leaves the device (only the page's own /health tooltip claim), a real CSV export file, behaviour on a real CRM export at size, whether saved objects can be reopened individually in a later session (a count was shown, no list I could open), and whether `bridge.act()` drives a change or only a control press.
Blockers: none — no company data was available or used, which is why every result here is invented rows.
