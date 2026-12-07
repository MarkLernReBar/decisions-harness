# Tess’s first visit to the operator workspace
December 3, 2026 · Historical synthetic session outside the target audience. This record describes the Bayline persona. The active design partner represents a B2B SaaS GTM operator.

Tess Rios runs operations at the fictional Bayline Learning Cooperative. She chose a Friday class room change before seeing the product. She wanted a notice for twenty confirmed attendees before Thursday’s 11:15 print pickup. Her usual workflow ends with a printed sheet in the door volunteer’s tray.

> “worth two minutes for the wording, not worth changing how I do the rest.” — Tess, in her debrief

## What happened

Tess landed on a dashboard that greeted Mark and described a change to Acme’s launch. She explored Friday review and Skills, found the note field, and condensed the venue email and registration figures into it by hand. Her request repeated the room, entrance and door time. The product never read her office files during the session. Both turns cited her pasted note.

**Attendee notice.** The first turn displayed this reply in 4.0 seconds.

> Important update: The Practical Bookkeeping session on Friday has moved to the Annex. Enter through Pine Street, not the main lobby. Doors open at 5:30. Please arrive on time.

Tess kept the entrance directions. In her own revision she named Harbor Hall and the old studio, described the ceiling work, and added blanks for the class start time and desk number. Both blanks still needed real values. Facilities was holding the Annex until 10. The announcement was a draft for use after Tess accepted the room.

**Volunteer handoff.** Without prompting from the moderator, Tess then asked for two things in the same turn. One was a two-line run sheet for the door volunteer. The other was a note confirming two places for Calver Works. The second turn took 1.8 seconds.

> Door volunteer run sheet: Volunteer needed for Annex (Pine Street entrance) – first shift, Friday. Volunteer has not worked this building since summer; confirm availability and training. Note to Calver Works coordinator: Confirmed: only 2 places allocated for Calver Works. Please confirm attendance for those two.

Tess would use the Calver wording. She rejected the volunteer entry. Luis had already offered to cover the door. He needed directions for attendees arriving at the old entrance. The office records explicitly established his assignment. Tess’s pasted summary called him the door volunteer and mentioned his unfamiliarity with the building, but omitted his name and his original message. Recruiting and training were inventions.

**Where she stopped.** Tess opened Activity. It listed the sample Friday account review. Her drafts were still visible in Conversation. She ended the visit without a saved Bayline document, anything to hand Luis or a sheet ready for the copy shop. She intended to finish in her usual tools. This session did not test transcript retention across a reload.

## What the records establish

- The roster listed 18 paid attendees and two confirmed fee waivers. Four provisional Calver holds were separate, with only two verbally committed. No individual contact details were supplied.
- Robin offered a 22-seat Annex with a Pine Street entrance. Accepting it and notifying attendees were still Tess’s jobs. No booking, printing or delivery took place.
- 5:30 was room access. Anita requested 5:00 for setup, which required caretaker approval. The class start time and desk phone number were absent. In debrief Tess said she would tell Anita 5:00 was fine and also ask Robin for earlier access. The office records support asking Robin first.
- The ceiling-work reason *was* in the pasted note even though Tess later grouped it with facts she said the workspace did not know.

## Product implication

Give an operator a way to bring the original messages and roster into the work, then leave with an editable, named document they can reopen and print. A test for the next build is whether Tess can accept a new venue update, revise Friday’s sheet, and hand Luis the right directions using the saved document. Keep unknowns visible until someone supplies them. One session gives us a concrete task to test across candidate models. It cannot rank the models or establish human demand.

## Session conditions

Tess was a continuing subagent in a separate BB thread. She received fictional office materials and the product URL, with no design brief, success rubric, or directions about what product controls to use. Browser access required technical help. During setup she checked the first 500 bytes of the HTML response and looked for browser-tool instructions. The returned HTML excerpt held the page title and opening styles. The product interactions above used visible controls in a fresh headless browser. The browser reported Qwen3-Reranker-0.6B and Qwen3-4B-Instruct-2507 for both turns. Timings above are the product’s displayed inference timings.

Jev escalated the interpretation of the volunteer reply for review. The browser snapshot gives its exact wording (“Volunteer needed”), and Tess explained in debrief that Luis was covering the door. Both headless sessions were closed. Tess also reported that a desktop Edge tab and a Chrome window from setup might still be open.

The original operator debrief is in session-02#msg=453. The two model outputs and timing labels are in that thread’s browser snapshot at event 425, and the Activity view is at event 435.
