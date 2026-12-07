# First visit in the operator workspace

The first visit starts with a work question. An operator who can share material can type their request or add a file immediately. Someone evaluating the product before sharing company data can run a fictional lead review, staffing comparison or launch brief with one click. Each sends real input to the same local work endpoint used by the main composer.

[Open the workspace](http://127.0.0.1:59560/) · [Watch the first visit](first-visit.mp4) · [Open the exported staffing case](delayed-hire.csv)

![Empty workspace with the composer and three sample jobs](first-visit.png)

## What changed because of the trials

**Missing records.** On the starting build, asking which deals slipped with no material produced three invented deals. A question about trying the app privately produced a compliance checklist. The first now asks for the old close date, new date, and date of the change. The pending request survives a reload. Paste the missing records and the original question runs against them. In a three-deal browser check, Mica moved later by 14 days. Cove was unchanged and Flint moved earlier. All three remain available for inspection.

**Lead handoff.** Asha found that the initial exception table was accurate but the next turn contradicted its own deadline. The lead example now uses a stated 12-hour first-contact target. When asked who to work first, the workspace checks the packet and puts Evergreen first at 19 hours overdue. Editing its owner to Sam preserves the original excerpt showing the unassigned routing state. Sam’s correction is marked in the artifact and export. Ranking on a different criterion goes through ordinary inference.

**Changing the operating rule.** In the last blind session, Asha entered four unfamiliar leads and moved the deadline from 12 to 24 hours. The old reply said all were on time while one row still said late. An explicit change to the contact window now reruns the rule over the original records. Each revised row cites the source line and the operator’s rule change. A locally edited reason stays in a separate operator-note column so a new calculation can coexist with the original human judgment.

**Staffing decision.** Nadia wanted to take a number to the capacity call and explain what it assumed. For the supplied January–March hiring case, one month of delay reduces capacity by $40,000. Changing the assumption to two months reduces it by $60,000. The workspace generates the delay control when both monthly profiles support that interpretation. An independently supplied nonmatching curve retained its numbers and a $20,000 gap. A manual edit creates a custom case. The downloaded CSV includes numeric values, period, delay, ownership and the qualifier that the figures describe expected capacity.

![The signed plan alongside the two-month delayed scenario and the derived gap](delayed-hire.png)

**Private evaluation.** Ellis could tell where objects were saved but could not tell where inference happened. The first screen now states that records and model calls stay on device. An open example offers **Ask about example** and **Ask separately**. Attaching personal material exits the fictional context. A browser check inspected the outgoing request body and verified that the sample’s sources, previous object and history stayed out. Saved objects and revisions are labelled separately.

**Working with a real export.** CSV imports previously rendered each row as an opaque object in the model’s input. The model now receives the individual field names and values. The import plan can only name supplied tables. A truncated layout gets one smaller attempt while the original rows stay available. A fresh Chrome session uploaded a two-ticket CSV and displayed both ticket IDs with the matching account and owner.

## What the tests establish

Ten sessions used fresh instances of four synthetic design partners with a role, a business situation and a desk assignment. They had browser-only access and no implementation notes or suggested route. Their first-person debriefs include failures on earlier builds. The controlled Chrome tests separately inspected visible results, request bodies, reloads, exact citations and downloaded files. [Read the debriefs](participant-debriefs.md).

The standalone build uses a local Qwen3 reranker and Qwen3-4B-Instruct-2507 for open-ended work. Explicit rules and scenario arithmetic run in code. Stored replies and scripted artifacts do not power the samples. A single matched pair of warm local requests took 6.79 seconds on the original pipeline question and 1.18 seconds for the corrected request for records. These timings describe two interactions on this Mac.

153 Node checks passed, including live inference. Seven first-visit Chrome journeys and both existing workspace browser checks passed. The mobile check used a 390-pixel Chrome viewport. The desktop browser downloaded and reopened the staffing CSV. All checks used synthetic records on the local service.

## What still matters for adoption

Ellis’s open-ended exercise exposed the difference between applying a deadline and deciding which trial is most likely to expand. Usage, site count, who controls purchasing, and the operator’s own correction can point in different directions. The current build can preserve a correction with an object. Reusing it as a proposed, operator-approved rule on a *different* packet remains unverified. That is a better next adoption test than adding more sample buttons.

The current build uses browser-local storage. Live CRM sync, team learning, cross-device return, and adoption by human operators remain unverified.

## Review boundary

Jev returned **escalate**, citing uncertainty about test coverage. The staffing export and sample isolation were the two lower-confidence claims. The downloaded CSV was independently parsed: its Total row contains 60,000 USD, two months later, January–March, HR ownership, and the capacity caveat. The Chrome isolation test examined the submitted sources, history and previous object, then reopened the sample and attached personal material. These are local, scenario-specific checks.
