"""Regression tests for persisted UI state. The transport is controlled to force failure and revision events."""
import json
import os
import unittest

from playwright.sync_api import sync_playwright

ORIGIN = os.environ.get("WORKSPACE_URL", "http://127.0.0.1:59560")
RULE = {"id": "trial-rule", "name": "Review inventory", "instructions": "Check each item's count.", "outcomes": ["Present", "Unknown"]}
OBJECT = {"title": "Review inventory", "kind": "Inventory", "fields": ["Item", "Region"], "notes": [],
          "rows": [{"cells": ["One", "West"], "sources": []}, {"cells": ["Two", "East"], "sources": []}],
          "blocks": [{"view": "table", "title": "Inventory", "fields": ["Item", "Region"]}]}

# Records every scripted animation: the element's id, whether it is inside the row evidence, the
# animated properties and the duration.
MOTION_RECORDER = """(() => {
  const animate = Element.prototype.animate;
  window.__motion = [];
  Element.prototype.animate = function (frames, timing) {
    const keys = new Set();
    (Array.isArray(frames) ? frames : []).forEach((frame) => Object.keys(frame).forEach((key) => {
      if (!['offset', 'easing', 'composite'].includes(key)) keys.add(key);
    }));
    window.__motion.push({id: this.id, inEvidence: Boolean(this.closest && this.closest('#row-evidence')),
      props: [...keys].sort(), duration: typeof timing === 'number' ? timing : timing && timing.duration});
    return animate.call(this, frames, timing);
  };
})()"""

class SavedState(unittest.TestCase):
    def setUp(self):
        driver = sync_playwright().start()
        self.addCleanup(driver.stop)
        browser = driver.chromium.launch(channel="chrome")
        self.addCleanup(browser.close)
        self.page = browser.new_page()
        self.page.goto(ORIGIN)

    def restore(self, session, records=(), skills=()):
        seed = json.dumps({"version": 1, "records": list(records), "skills": list(skills), "session": session})
        self.page.add_init_script("if (!sessionStorage.getItem('restored-test')) { localStorage.setItem('workspace.v1'," +
                                  json.dumps(seed) + "); sessionStorage.setItem('restored-test','yes'); }")
        self.page.reload()

    def submit(self, prompt):
        self.page.locator("#prompt").fill(prompt)
        with self.page.expect_request(lambda r: r.url.endswith("/api/work")) as request:
            self.page.locator("#ask").click()
        self.page.locator("#stop").wait_for(state="hidden")
        return request.value.post_data_json

    def test_edited_retry_releases_the_previous_skill(self):
        self.restore({"prompt": "Inspect this packet", "pendingRequest": {"prompt": "Inspect this packet", "skillId": RULE["id"]}},
                     skills=[RULE])
        self.assertTrue(self.page.locator("#skill-run").is_visible())
        self.page.route("**/api/canvas/select", lambda r: r.fulfill(json={"ids": []}))
        self.page.route("**/api/work", lambda r: r.fulfill(status=503, body="Test interruption"))
        body = self.submit("Give me a blank capacity calculator")
        self.assertNotIn("skillAction", body)
        self.assertFalse(self.page.locator("#skill-run").is_visible())
        self.assertIn("Test interruption", self.page.locator("#form-status").inner_text())

    def test_recovered_request_clears_its_failure_banner(self):
        self.page.route("**/api/work", lambda r: r.fulfill(status=503, body="Read interrupted"), times=1)
        self.submit("Show me my accounts")
        self.assertIn("Read interrupted", self.page.locator("#banner").inner_text())
        answer = {"type": "answer", "text": "Two accounts", "object": OBJECT, "sources": [], "citations": []}
        self.page.route("**/api/work", lambda r: r.fulfill(content_type="application/x-ndjson", body=json.dumps(answer)+"\n"))
        self.submit("Show me my accounts")
        self.assertTrue(self.page.locator("#object-panel").is_visible())
        self.assertTrue(self.page.locator("#banner").is_hidden())

    def test_decision_edit_updates_the_reply_and_followup_context(self):
        original = 'Review (B). Clear (A).'
        task = 'Review these accounts'
        turns = [{"role": "user", "content": task}, {"role": "assistant", "content": original}]
        obj = {"title": "Handoff", "kind": "Reconciled worklist", "fields": ["Decision", "Account"],
               "decisionFields": {"record": "Account", "outcome": "Decision"},
               "rows": [{"cells": ["Clear", "A"], "sources": []}, {"cells": ["Review", "B"], "sources": []}],
               "notes": ["B needs review."], "blocks": [{"view": "table", "title": "Handoff", "fields": ["Decision", "Account"]}]}
        record = {"id": "handoff", "revisionIndex": 0, "turns": turns,
                  "revisions": [{"prompt": task, "answer": original, "object": obj}]}
        self.restore({"activeId": "handoff", "continueId": "handoff", "turns": turns}, records=[record])
        self.page.get_by_role("textbox", name="Row 2, Decision", exact=True).fill("Clear")
        self.page.get_by_role("textbox", name="Row 2, Account", exact=True).fill("B amended")
        self.page.reload()
        self.assertIn("Clear (A, B amended)", self.page.locator("#reply-text").inner_text())
        self.assertEqual(self.page.locator("#object-notes").text_content(), "Notes from the original run")
        self.page.route("**/api/work", lambda r: r.fulfill(status=503, body="End of probe"))
        request = self.submit("Summarise my changes")
        self.assertIn("Clear (A, B amended)", request["history"][-1]["content"])
        self.assertEqual(request["previous"]["decisionFields"], obj["decisionFields"])

    def test_revision_keeps_compatible_layout_without_changing_values(self):
        obj = dict(OBJECT, viewSpec={"version": 1, "kind": "board", "groupBy": "Region"})
        record = {"id": "rec-one", "name": obj["title"], "revisionIndex": 0, "sources": [], "turns": [],
                  "revisions": [{"prompt": "Review inventory", "answer": "Two rows", "object": obj, "sources": [], "notes": []}]}
        self.restore({"activeId": "rec-one", "continueId": "rec-one"}, records=[record])
        changed = dict(OBJECT, title="Ready for review")
        terminal = {"type": "answer", "text": "Renamed the inventory.", "object": changed, "citations": [], "sources": []}
        self.page.route("**/api/work", lambda r: r.fulfill(content_type="application/x-ndjson", body=json.dumps(terminal)+"\n"))
        self.submit("Rename this inventory to Ready for review")
        self.page.reload()
        self.assertTrue(self.page.locator("[data-canvas-view]").is_visible())
        saved = self.page.evaluate("JSON.parse(localStorage.getItem('workspace.v1')).records[0].revisions")
        self.assertEqual(len(saved), 2)
        self.assertEqual(saved[1]["object"]["viewSpec"], obj["viewSpec"])
        self.assertEqual([r["cells"] for r in saved[1]["object"]["rows"]], [r["cells"] for r in obj["rows"]])

    # A change of work is made inside the action that asks for it (docs/adr/0008-live-ledger-motion.md).
    # These failed while the change waited a frame for a view transition.

    def saved_work(self, record_id, title, turns=()):
        obj = dict(OBJECT, title=title)
        return {"id": record_id, "name": title, "revisionIndex": 0, "sources": [], "turns": list(turns),
                "revisions": [{"prompt": "Review inventory", "answer": "Two items.", "object": obj, "sources": [], "notes": []}]}

    def test_new_work_is_saved_by_a_reload_that_follows_at_once(self):
        # Regression: a reload straight after New work saved the old work again, so the next
        # question still carried the old result and conversation.
        turns = [{"role": "user", "content": "Review inventory"}, {"role": "assistant", "content": "Two items."}]
        self.restore({"activeId": "inv", "continueId": "inv", "turns": turns},
                     records=[self.saved_work("inv", "Review inventory", turns)])
        self.page.locator("#canvas-new-work").wait_for()
        session = self.page.evaluate("""() => {
          document.getElementById('canvas-new-work').click();
          window.dispatchEvent(new PageTransitionEvent('pagehide'));
          return JSON.parse(localStorage.getItem('workspace.v1')).session;
        }""")
        self.assertIsNone(session["activeId"])
        self.assertEqual(session["turns"], [])
        self.page.reload()
        self.page.route("**/api/work", lambda r: r.fulfill(status=503, body="End of probe"))
        request = self.submit("A new question")
        self.assertIsNone(request.get("previous"))
        self.assertEqual(request.get("history"), [])

    def test_text_typed_right_after_opening_saved_work_is_kept(self):
        # Regression: opening saved work reset the field a frame later, over text already typed.
        self.restore({"activeId": "first", "continueId": "first"},
                     records=[self.saved_work("first", "First inventory"), self.saved_work("second", "Second inventory")])
        self.page.locator("#object-title").wait_for()
        self.page.evaluate("""() => {
          const open = [...document.querySelectorAll('.library-open')].find((b) => b.textContent === 'Second inventory');
          open.click();
          const prompt = document.getElementById('prompt');
          prompt.focus();
          document.execCommand('insertText', false, 'typed at once');
        }""")
        self.page.wait_for_timeout(250)
        self.assertEqual(self.page.locator("#prompt").input_value(), "typed at once")
        self.assertEqual(self.page.locator("#object-title").input_value(), "Second inventory")

    def test_the_result_is_on_the_page_when_its_stream_ends(self):
        # Regression: the result replaced the live panel a frame after the stream ended, so anything
        # that read the page as the response finished found no result yet. (The panel still slides
        # open two frames later; what is checked is that the result is in the page.)
        self.page.add_init_script("""(() => {
          const read = ReadableStreamDefaultReader.prototype.read;
          ReadableStreamDefaultReader.prototype.read = function () {
            return read.call(this).then((chunk) => {
              if (chunk.done) {
                const title = document.getElementById('object-title');
                window.__resultAtStreamEnd = title ? title.value : 'absent';
              }
              return chunk;
            });
          };
        })()""")
        self.page.reload()
        answer = {"type": "answer", "text": "Two items.", "object": OBJECT, "sources": [], "citations": []}
        self.page.route("**/api/work", lambda r: r.fulfill(content_type="application/x-ndjson", body=json.dumps(answer) + "\n"))
        self.submit("Review inventory")
        self.assertEqual(self.page.evaluate("window.__resultAtStreamEnd"), OBJECT["title"])

    # Asking about one record (review findings on the port).

    def ask_about_first_row(self):
        self.page.locator('[data-evidence="0"]').first.click()
        self.page.locator(".evidence-ask").click()
        self.page.locator("#record-scope").wait_for()

    def test_a_question_about_one_record_stays_out_of_later_requests(self):
        # Review finding: the scoped question and its answer went out as history with the next
        # ordinary question, quoting the record. The scope was also left set after its answer.
        turns = [{"role": "user", "content": "Review inventory"}, {"role": "assistant", "content": "Two items."}]
        self.restore({"activeId": "inv", "continueId": "inv", "turns": turns},
                     records=[self.saved_work("inv", "Review inventory", turns)])
        bodies = []

        def answer(route):
            bodies.append(route.request.post_data_json)
            if len(bodies) == 1:
                reply = {"type": "answer", "text": "Its count is missing from the export.", "citations": [], "sources": []}
                route.fulfill(content_type="application/x-ndjson", body=json.dumps(reply) + "\n")
            else:
                route.fulfill(status=503, body="End of probe")
        self.page.route("**/api/work", answer)
        self.ask_about_first_row()
        self.submit("Why is this one here?")
        self.assertTrue(bodies[0]["prompt"].startswith("Regarding "), bodies[0]["prompt"])
        self.assertTrue(self.page.locator("#record-scope").is_hidden(), "the scope ends with its answer")
        self.assertIn("Its count is missing", self.page.locator("#reply-text").inner_text())
        self.submit("Summarise the inventory")
        later = bodies[1]
        self.assertFalse(later["prompt"].startswith("Regarding "))
        self.assertEqual(later["history"], turns, "only the ordinary conversation goes with the next question")

    def test_ask_about_a_record_is_not_offered_while_a_skill_is_armed(self):
        # Review finding: with a saved skill armed and a result open, Ask about this record set a scope
        # that the composer cleared at once, then read it and threw.
        errors = []
        self.page.on("pageerror", lambda error: errors.append(str(error)))
        self.restore({"activeId": "inv", "continueId": "inv", "prompt": "Inspect this packet",
                      "pendingRequest": {"prompt": "Inspect this packet", "skillId": RULE["id"]}},
                     records=[self.saved_work("inv", "Review inventory")], skills=[RULE])
        self.assertTrue(self.page.locator("#skill-run").is_visible(), "the skill is armed")
        self.page.locator('[data-evidence="0"]').first.click()
        self.page.locator("#row-evidence h3").wait_for()
        self.assertEqual(self.page.locator(".evidence-ask").count(), 0)
        self.assertEqual(errors, [])

    def test_a_steered_run_keeps_the_scope_it_was_sent_with(self):
        # Review finding: the steered re-send read the composer's scope afresh, so choosing "Ask about
        # this record" during a full run turned the steered run into a one-record question.
        turns = [{"role": "user", "content": "Review inventory"}, {"role": "assistant", "content": "Two items."}]
        self.restore({"activeId": "inv", "continueId": "inv", "turns": turns},
                     records=[self.saved_work("inv", "Review inventory", turns)])
        held = []
        self.addCleanup(lambda: self.page.unroute_all(behavior="ignoreErrors"))

        def work(route):
            if not held:
                held.append(route)  # the first run stays open, so it can be steered
            else:
                route.fulfill(status=503, body="End of probe")
        self.page.route("**/api/work", work)
        self.page.locator("#prompt").fill("Count each item again")
        with self.page.expect_request(lambda r: r.url.endswith("/api/work")):
            self.page.locator("#ask").click()
        steer = self.page.get_by_role("textbox", name="Change direction for this run")
        steer.wait_for()
        self.ask_about_first_row()
        steer.fill("Only the West region")
        with self.page.expect_request(lambda r: r.url.endswith("/api/work")) as resent:
            self.page.get_by_role("button", name="Send change").click()
        body = resent.value.post_data_json
        self.assertIn("Only the West region", body["prompt"])
        self.assertFalse(body["prompt"].startswith("Regarding "), body["prompt"])
        self.assertNotIn("selected-record", [source["id"] for source in body["sources"]])
        self.assertIsNotNone(body["previous"], "the steered run still continues the open work")
        try:
            held[0].abort()  # the page already dropped this request; release the test's hold on it
        except Exception:
            pass

    def test_a_note_with_a_comma_is_not_shown_as_a_table(self):
        # Review finding: a note whose first line held a comma read as "1 row · 2 columns" with a
        # table preview, and a blank line in a CSV was counted as a row.
        self.page.locator("#file").set_input_files([
            {"name": "call-notes.txt", "mimeType": "text/plain",
             "buffer": b"Call with Acme, Tuesday\nThey want pricing before Friday."},
            {"name": "ids.csv", "mimeType": "text/csv", "buffer": b"id,name\n1,a\n\n2,b\n"},
        ])
        self.page.locator("#source-summary", has_text="2 items attached").wait_for()
        note = self.page.locator("#source-list li").filter(has_text="call-notes.txt")
        table = self.page.locator("#source-list li").filter(has_text="ids.csv")
        self.assertEqual(note.locator(".source-meta").inner_text(), "56 characters")
        self.assertEqual(note.locator(".source-peek").count(), 0)
        self.assertEqual(table.locator(".source-meta").inner_text(), "2 rows · 2 columns")
        self.assertEqual(table.locator(".source-peek").count(), 1)

    def test_open_evidence_stays_open_through_a_redraw_and_esc_closes_it(self):
        # Review finding: a redraw (here, a scoped answer arriving) drew the evidence closed but kept it
        # as open, so its button still read expanded and Esc anywhere moved focus to the old row.
        self.restore({"activeId": "inv", "continueId": "inv"}, records=[self.saved_work("inv", "Review inventory")])
        reply = {"type": "answer", "text": "Its count is missing from the export.", "citations": [], "sources": []}
        self.page.route("**/api/work", lambda r: r.fulfill(content_type="application/x-ndjson", body=json.dumps(reply) + "\n"))
        self.ask_about_first_row()
        self.submit("Why is this one here?")
        self.page.locator("#reply-text", has_text="Its count is missing").wait_for()
        evidence = self.page.locator("#row-evidence")
        opener = self.page.locator('#object-panel [data-evidence="0"]').first
        self.assertTrue(evidence.is_visible(), "the evidence that was open stays open")
        self.assertEqual(opener.get_attribute("aria-expanded"), "true")
        self.page.evaluate("document.activeElement && document.activeElement.blur()")
        self.page.keyboard.press("Escape")
        self.assertTrue(evidence.is_hidden())
        self.assertEqual(opener.get_attribute("aria-expanded"), "false")

    def test_the_excerpt_says_how_much_more_is_sent(self):
        # Review finding: the excerpt of what a question about one record sends stopped at 1,600
        # characters without saying so, while the whole record was sent.
        note = ("Counted twice in the spring audit. " * 60).strip()
        obj = dict(OBJECT, fields=["Item", "Notes"], rows=[{"cells": ["One", note], "sources": []}],
                   blocks=[{"view": "table", "title": "Inventory", "fields": ["Item", "Notes"]}])
        record = {"id": "inv", "name": "Review inventory", "revisionIndex": 0, "sources": [], "turns": [],
                  "revisions": [{"prompt": "Review inventory", "answer": "One item.", "object": obj, "sources": [], "notes": []}]}
        self.restore({"activeId": "inv", "continueId": "inv"}, records=[record])
        self.ask_about_first_row()
        excerpt = self.page.locator("#record-scope-excerpt")
        excerpt.wait_for()  # asking opens what the question will send
        sent = "Item: One\nNotes: " + note
        self.assertEqual(excerpt.inner_text(),
                         sent[:1600] + "\n… " + format(len(sent) - 1600, ",") + " more characters, also sent.")
        self.page.route("**/api/work", lambda r: r.fulfill(status=503, body="End of probe"))
        body = self.submit("Why was it counted twice?")
        self.assertEqual(body["sources"][0]["text"], sent, "the whole record is sent")

    # A change of work is made at once, and the motion follows it (ADR 0008).

    def change_of_work_motion(self):
        self.page.add_init_script(MOTION_RECORDER)
        self.restore({"activeId": "inv", "continueId": "inv"}, records=[self.saved_work("inv", "Review inventory")])
        self.page.locator("#canvas-new-work").wait_for()
        heading = self.page.locator("#stage-title").inner_text()
        moved = self.page.evaluate("""() => {
          const composer = document.getElementById('composer');
          const from = composer.getBoundingClientRect();
          window.__motion = [];
          document.getElementById('canvas-new-work').click();
          const motion = window.__motion.slice();
          composer.getAnimations().forEach((animation) => animation.finish());  // where its layout put it
          const to = composer.getBoundingClientRect();
          return {motion, shift: Math.max(Math.abs(from.left - to.left), Math.abs(from.top - to.top))};
        }""")
        self.assertNotEqual(self.page.locator("#stage-title").inner_text(), heading, "the heading's words change")
        return lambda node: [(m["props"], m["duration"]) for m in moved["motion"] if m["id"] == node], moved["shift"]

    def test_new_work_eases_in_its_heading_blurs_across_and_the_composer_glides(self):
        played, shift = self.change_of_work_motion()
        self.assertEqual(played("work"), [(["opacity"], 220)])
        self.assertEqual(played("stage-title"), [(["filter", "opacity"], 320)])
        self.assertEqual(played("composer"), [(["transform"], 420)] if shift >= 1 else [])

    def test_under_reduced_motion_a_change_of_work_only_fades(self):
        self.page.emulate_media(reduced_motion="reduce")
        played, _ = self.change_of_work_motion()
        self.assertEqual(played("work"), [(["opacity"], 150)])
        self.assertEqual(played("stage-title") + played("composer"), [])

    # Confirmation review of the fixes.

    def test_open_evidence_survives_every_redraw_of_the_panel(self):
        # Review finding: "Edit as table" (like the delay-period choice) redrew the panel without its
        # evidence, while the row and its button still read open.
        obj = dict(OBJECT, blocks=[{"view": "table", "title": "Inventory", "fields": ["Item", "Region"]},
                                   {"view": "metrics", "title": "Figures", "fields": ["Item", "Region"]}])
        record = self.saved_work("inv", "Review inventory")
        record["revisions"] = [dict(record["revisions"][0], object=obj)]
        self.restore({"activeId": "inv", "continueId": "inv"}, records=[record])
        self.page.locator('#object-panel [data-evidence="0"]').first.click()
        evidence = self.page.locator("#row-evidence")
        evidence.locator("h3").wait_for()
        self.page.evaluate("document.getElementById('row-evidence').dataset.probe = 'before'")
        self.page.get_by_role("button", name="Edit as table").click()
        self.assertIsNone(evidence.get_attribute("data-probe"), "the panel was rebuilt")
        self.assertTrue(evidence.is_visible(), "the evidence that was open stays open")
        self.assertEqual(self.page.locator('#object-panel [data-evidence="0"]').first.get_attribute("aria-expanded"), "true")

    def test_a_redraw_does_not_replay_the_evidence_entrance(self):
        # Review finding: every full redraw rebuilt the evidence closed and played its opening again;
        # on a phone the sheet rose from the bottom edge each time.
        self.page.set_viewport_size({"width": 390, "height": 844})
        self.page.add_init_script(MOTION_RECORDER)
        self.restore({"activeId": "inv", "continueId": "inv"}, records=[self.saved_work("inv", "Review inventory")])
        self.page.locator('#object-panel [data-evidence="0"]').first.click()
        evidence = self.page.locator("#row-evidence")
        evidence.locator("h3").wait_for()
        played = "window.__motion.filter((m) => m.id === 'row-evidence' || m.inEvidence)"
        self.assertTrue(self.page.evaluate(played), "opening the evidence plays its entrance")
        self.page.evaluate("window.__motion = []; document.getElementById('row-evidence').dataset.probe = 'before'")
        self.page.locator("#file").set_input_files([{"name": "more.csv", "mimeType": "text/csv", "buffer": b"id,name\n1,a\n"}])
        self.page.locator("#source-summary", has_text="1 item attached").wait_for()
        self.assertIsNone(evidence.get_attribute("data-probe"), "the panel was rebuilt")
        self.assertTrue(evidence.is_visible())
        self.assertEqual(self.page.evaluate(played), [], "the same evidence is drawn again without moving")

    def decision_work(self):
        # A worklist with decision fields: its evidence offers N (next row with the same decision),
        # which reads the rows' layout.
        fields = ["Lead ID", "Account", "Label"]
        rows = [["L-401", "Copper Finch", "Covered"], ["L-402", "Blue Quarry", "Follow up"], ["L-403", "Indigo Glass", "Follow up"]]
        obj = {"title": "Lead worklist", "kind": "Worklist", "fields": fields, "notes": [],
               "decisionFields": {"record": "Lead ID", "outcome": "Label"},
               "rows": [{"cells": cells, "sources": []} for cells in rows]}
        record = {"id": "leads", "name": "Lead worklist", "revisionIndex": 0, "sources": [], "turns": [],
                  "revisions": [{"prompt": "Review leads", "answer": "Three leads.", "object": obj, "sources": [], "notes": []}]}
        self.restore({"activeId": "leads", "continueId": "leads"}, records=[record])

    def test_a_redraw_with_evidence_open_does_not_replay_the_panel_reveal(self):
        # Review finding: the evidence read the rows' layout while the rebuilt panel was still closed,
        # so opening it ran the panel's 400 ms reveal (fade, slide, blur) again on every redraw.
        self.page.add_init_script("""window.__panelRuns = [];
          document.addEventListener('transitionrun', (event) => {
            if (event.target.id === 'object-panel') window.__panelRuns.push(event.propertyName);
          }, true);""")
        self.decision_work()
        self.page.locator('#object-panel [data-evidence="1"]').first.click()
        evidence = self.page.locator("#row-evidence")
        self.assertIn("next “Follow up”", evidence.inner_text())
        self.page.evaluate("window.__panelRuns = []")
        self.page.locator("#file").set_input_files([{"name": "more.csv", "mimeType": "text/csv", "buffer": b"id,name\n1,a\n"}])
        self.page.locator("#source-summary", has_text="1 item attached").wait_for()
        moved = self.page.evaluate("""() => new Promise((done) => {
          const panel = document.getElementById('object-panel');
          panel.getBoundingClientRect();
          requestAnimationFrame(() => requestAnimationFrame(() => done({
            runs: window.__panelRuns,
            running: panel.getAnimations().map((a) => a.transitionProperty || a.animationName || 'scripted')})));
        })""")
        self.assertTrue(evidence.is_visible())
        self.assertEqual(moved, {"runs": [], "running": []}, "the redrawn panel opens in place")

    def test_on_a_phone_the_evidence_sheet_is_in_place_from_its_first_frame(self):
        # Regression: opening the sheet let the panel's at-rest transform and blur ease to none over
        # 400 ms. Until then the panel held the fixed sheet inside itself, out of place, and it jumped.
        self.page.set_viewport_size({"width": 390, "height": 844})
        self.decision_work()
        self.page.locator("#object-panel[data-open='true']").wait_for()
        opened = self.page.evaluate("""() => {
          document.querySelector('#object-panel [data-evidence="1"]').click();
          const panel = document.getElementById('object-panel');
          const sheet = document.getElementById('row-evidence');
          sheet.getAnimations({subtree: true}).forEach((animation) => animation.finish());  // its own rise
          const style = getComputedStyle(panel);
          return {transform: style.transform, filter: style.filter,
                  sheetBottom: Math.round(sheet.getBoundingClientRect().bottom), viewport: innerHeight};
        }""")
        self.assertEqual(opened["transform"], "none")
        self.assertEqual(opened["filter"], "none")
        self.assertEqual(opened["sheetBottom"], opened["viewport"], "the sheet sits on the bottom edge at once")

    def test_an_answer_ends_only_the_scope_it_was_asked_with(self):
        # Review finding: a scoped answer cleared any scope on the same work, so a row chosen again
        # while the question ran was dropped when the first answer arrived.
        self.restore({"activeId": "inv", "continueId": "inv"}, records=[self.saved_work("inv", "Review inventory")])
        held = []
        self.addCleanup(lambda: self.page.unroute_all(behavior="ignoreErrors"))
        self.page.route("**/api/work", lambda route: held.append(route))
        self.ask_about_first_row()
        self.page.locator("#prompt").fill("Why is this one here?")
        with self.page.expect_request(lambda r: r.url.endswith("/api/work")):
            self.page.locator("#ask").click()
        self.page.locator('#object-panel [data-evidence="1"]').first.click()
        self.page.locator(".evidence-ask").click()
        chosen = self.page.locator("#record-scope-chip").inner_text().strip()
        reply = {"type": "answer", "text": "Its count is missing from the export.", "citations": [], "sources": []}
        held[0].fulfill(content_type="application/x-ndjson", body=json.dumps(reply) + "\n")
        self.page.locator("#stop").wait_for(state="hidden")
        self.assertIn("Its count is missing", self.page.locator("#reply-text").inner_text())
        self.assertTrue(self.page.locator("#record-scope").is_visible(), "the row chosen during the run stays chosen")
        self.assertEqual(self.page.locator("#record-scope-chip").inner_text().strip(), chosen)

if __name__ == "__main__":
    unittest.main()
