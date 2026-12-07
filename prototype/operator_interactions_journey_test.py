"""Independent council acceptance. Only pre-start fixtures are synthetic.

Run: WORKSPACE_URL=http://127.0.0.1:PORT python3 prototype/operator_interactions_journey_test.py
Set OPERATOR_CRM_PROOF to the directory containing retained workspace-objects.json.
Set OPERATOR_EVIDENCE to a private output directory. Each test uses a fresh browser
profile. No product code, API response, model, or browser application method is mocked.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
from pathlib import Path
import re
import unittest
from datetime import datetime, timezone
from uuid import uuid4

from playwright.sync_api import sync_playwright, expect
from operator_interactions_extra_test import ExtraCouncilCases

HERE = Path(__file__).resolve().parent
PROOF = Path(os.environ.get("OPERATOR_CRM_PROOF", HERE / "fixtures" / "operator-interactions"))
EVIDENCE = Path(os.environ.get("OPERATOR_EVIDENCE", HERE.parent / "evidence"))
ORIGIN = os.environ.get("WORKSPACE_URL", "").rstrip("/")
MODEL_TIMEOUT = 240_000


def record(name, fields, values):
    """Use the retained real workspace revision shape with new synthetic contents."""
    captured = json.loads((PROOF / "workspace-objects.json").read_text())
    item = copy.deepcopy(captured["records"][0])
    stamp = datetime.now(timezone.utc).isoformat()
    item.update(id="acceptance-" + uuid4().hex, name=name, createdAt=stamp,
                updatedAt=stamp, revisionIndex=0, turns=[], sources=[])
    sources = [{"id": "evidence-" + uuid4().hex, "title": name + " row " + str(i + 1),
                "text": ", ".join(f"{f}: {v}" for f, v in zip(fields, row)), "origin": "row"}
               for i, row in enumerate(values)]
    obj = {"title": name, "kind": "Snapshot table", "fields": fields,
           "rows": [{"cells": [str(v) if v is not None else "" for v in row],
                     "sources": [sources[i]["id"]]} for i, row in enumerate(values)],
           "notes": [], "blocks": [{"view": "table", "title": name, "fields": fields}],
           "formulas": [], "columns": [{"field": f, "kind": "sourced", "basis": "Synthetic fixture"} for f in fields]}
    item["revisions"] = [{"at": stamp, "prompt": name, "answer": name,
                          "citations": [s["id"] for s in sources], "sources": sources,
                          "object": obj, "notes": [], "layoutChoice": False, "edited": False}]
    return item


def fixture_state(records, active=0, **extra):
    item = records[active]
    return {"version": 1, "records": records, "skills": [],
            "session": {"activeId": item["id"], "continueId": item["id"],
                        "sources": [], "turns": [], "prompt": ""}, **extra}


class CouncilJourney(ExtraCouncilCases, unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not ORIGIN:
            raise RuntimeError("WORKSPACE_URL is required; candidate origin must be explicit")
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel=os.environ.get("OPERATOR_BROWSER", "chrome"))
        EVIDENCE.mkdir(parents=True, exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        if hasattr(cls, "browser"):
            cls.browser.close()
        if hasattr(cls, "driver"):
            cls.driver.stop()

    def setUp(self):
        self.context = self.browser.new_context(accept_downloads=True)
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.page.set_default_timeout(12_000)
        self.calls = []
        self.errors = []
        self.observed = {"scenario": self._testMethodName, "origin": ORIGIN,
                         "fixture": "synthetic business data; retained workspace revision shape",
                         "transport_mocked": False, "facts": []}
        self.page.on("request", self.capture_request)
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.addCleanup(self.save_evidence)

    def capture_request(self, request):
        if "/api/" in request.url:
            self.calls.append({"url": request.url, "method": request.method,
                               "body": request.post_data})

    def save_evidence(self):
        self.observed["requests"] = self.calls
        self.observed["page_errors"] = self.errors
        try:
            self.observed["visible_text"] = self.page.locator("body").inner_text(timeout=2000)
            self.observed["persisted"] = self.saved()
            self.page.screenshot(path=str(EVIDENCE / (self._testMethodName + ".png")), full_page=True)
        except Exception as error:
            self.observed["capture_error"] = str(error)
        (EVIDENCE / (self._testMethodName + ".json")).write_text(json.dumps(self.observed, indent=2))

    def boot(self, records, active=0, library=None):
        self.assertEqual(self.page.url, "about:blank", "Fixtures may only be installed before app startup")
        payload = {"workspace.v1": fixture_state(records, active)}
        if library is not None:
            payload["operator.canvas.library.v1"] = library
        self.context.add_init_script("""(() => {
            if (window.top !== window) return;
            if (sessionStorage.getItem('acceptance-seeded')) return;
            const fixtures = """ + json.dumps(payload) + """;
            for (const [key, value] of Object.entries(fixtures)) localStorage.setItem(key, JSON.stringify(value));
            sessionStorage.setItem('acceptance-seeded', 'yes');
        })();""")
        self.page.goto(ORIGIN)
        expect(self.page.locator("#object-panel")).to_be_visible()
        expect(self.page.locator("#object-title")).to_have_value(records[active]["revisions"][0]["object"]["title"])

    def saved(self):
        return self.page.evaluate("JSON.parse(localStorage.getItem('workspace.v1'))")

    def current(self):
        saved = self.saved()
        item = next(r for r in saved["records"] if r["id"] == saved["session"]["activeId"])
        return item, item["revisions"][item["revisionIndex"]]

    def choose(self, control, value=None, index=None):
        """Operate a genuine native or SDK select through its rendered controls."""
        tag = control.evaluate("el => el.tagName.toLowerCase()")
        if tag == "select":
            return control.select_option(value=value) if value is not None else control.select_option(index=index)
        native = control.locator("select")
        if native.count():
            return native.select_option(value=value) if value is not None else native.select_option(index=index)
        items = control.locator("ui-select-item")
        target = items.nth(index) if index is not None else control.locator('ui-select-item[value=' + json.dumps(value) + ']')
        label = target.text_content()
        control.locator("ui-select-trigger button").click()
        # SDK content may portal, but the option is still a real rendered control.
        self.page.locator("ui-select-item:visible").filter(has_text=re.compile("^" + re.escape(label) + "$" )).click()

    def action(self, feature):
        control = self.page.locator("#object-panel ui-select, #object-panel select").filter(has=self.page.locator('option[value="' + feature + '"], ui-select-item[value="' + feature + '"]'))
        self.choose(control, feature)
        surface = self.page.locator('[data-interaction-body="' + feature + '"]')
        expect(surface).to_be_visible()
        return surface

    def open_record(self, name):
        self.page.locator("#library").locator("summary").click()
        self.page.get_by_role("button", name=name, exact=True).click()
        expect(self.page.locator("#object-title")).to_have_value(name)

    def edit_cell(self, row, field, value):
        cell = self.page.get_by_role("textbox", name=f"Row {row}, {field}", exact=True)
        cell.fill(str(value))
        cell.press("Tab")
        self.page.wait_for_function("""([row,field,value]) => {
            const s=JSON.parse(localStorage.getItem('workspace.v1'));
            const r=s.records.find(r=>r.id===s.session.activeId), o=r.revisions[r.revisionIndex].object;
            return o.rows[row-1].cells[o.fields.indexOf(field)]===value;
        }""", arg=[row, field, str(value)])

    def ask(self, prompt):
        self.page.locator("#prompt").fill(prompt)
        with self.page.expect_response(lambda r: r.url.endswith("/api/work"), timeout=MODEL_TIMEOUT) as pending:
            self.page.locator("#ask").click()
        response = pending.value
        self.assertEqual(response.status, 200)
        expect(self.page.locator("#stop")).to_be_hidden(timeout=MODEL_TIMEOUT)
        events = [json.loads(line) for line in response.text().splitlines() if line.strip()]
        errors = [e for e in events if e.get("type") == "error"]
        self.assertEqual(errors, [], errors)
        answer = next((e for e in reversed(events) if e.get("type") == "answer"), None)
        self.assertIsNotNone(answer, events)
        self.observed["facts"].append({"live_work_events": events})
        return answer, response.request.post_data_json

    def assert_no_browser_errors(self):
        self.assertEqual(self.errors, [])

    def test_03_selection_identity_keyboard_reload_and_live_question(self):
        key = uuid4().hex[:8]
        selected, other, missing = (key + suffix for suffix in ("-a", "-b", "-c"))
        accounts = record("Trial accounts", ["Account ID", "Account", "Seats"],
                          [[selected, "Twin Cedar", 12], [other, "Twin Cedar", 20], [missing, "Larch Works", 11]])
        activity = record("Call activity", ["Account ID", "Account", "Call count", "Coverage"],
                          [[other, "Twin Cedar", 4, "complete"], [selected, "Twin Cedar", 0, "complete"]])
        self.boot([accounts, activity])
        surface = self.action("linked-selection")
        first = surface.locator('input[data-ls-key="id:' + selected + '"]')
        first.check()
        pointer = copy.deepcopy(self.current()[1]["interactions"]["linked-selection"])
        first.uncheck()
        first.focus()
        first.press("Space")
        keyboard = self.current()[1]["interactions"]["linked-selection"]
        self.assertEqual([e["id"] for e in pointer["entities"]], [e["id"] for e in keyboard["entities"]])
        surface.locator('input[data-ls-key="id:' + missing + '"]').check()
        self.open_record(activity["name"])
        surface = self.action("linked-selection")
        surface.get_by_role("button", name="Follow this selection", exact=True).click()
        expect(surface.get_by_role("list", name="Unmatched selected entities")).to_contain_text(missing)
        live = self.current()[1]["interactions"]["linked-selection"]
        self.assertEqual({e["id"] for e in live["entities"]}, {selected, missing})
        self.page.reload()
        live = self.current()[1]["interactions"]["linked-selection"]
        self.assertEqual({e["id"] for e in live["entities"]}, {selected, missing})
        answer, payload = self.ask("Which of these accounts never got a call? Include each account ID, call count and evidence; distinguish a complete zero from missing activity.")
        self.assertIn("selection", payload, "The actual /api/work request must carry the persisted selection after reload")
        self.assertEqual({e["id"] for e in payload["selection"]["entities"]}, {selected, missing})
        self.assertNotIn(other, json.dumps(payload))
        output = json.dumps(answer)
        self.assertIn(selected, output)
        self.assertIn(missing, output)
        self.assertNotIn(other, output)
        self.assertRegex(output.lower(), r"unknown|missing|no (?:activity )?evidence")
        self.assertRegex(output.lower(), r"zero|never|no calls|0")
        self.assertTrue(answer.get("citations") or any(r.get("sources") for r in answer.get("object", {}).get("rows", [])), "Scoped answer must retain evidence")
        self.assert_no_browser_errors()


    def test_04_cohort_edge_unknown_and_threshold(self):
        accounts = record("Trial cohort", ["Account", "Seats", "Plan"],
                          [["Moss Finch", 12, "trial"], ["Nine Oaks", 9, "trial"],
                           ["Blank Birch", None, "trial"], ["Paid Cedar", 9, "paid"]])
        # The displayed result is filtered; the original retained source is the universe.
        full_source = {"id": "universe-" + uuid4().hex, "title": "Trial candidate universe",
                       "text": "Account,Seats,Plan\nMoss Finch,12,trial\nNine Oaks,9,trial\nBlank Birch,,trial\nPaid Cedar,9,paid", "origin": "file"}
        accounts["revisions"][0]["sources"] = [full_source]
        accounts["revisions"][0]["object"]["rows"] = accounts["revisions"][0]["object"]["rows"][:1]
        accounts["revisions"][0]["object"]["rows"][0]["sources"] = [full_source["id"]]
        self.boot([accounts])
        surface = self.action("decision-lens")
        surface.locator(".dl-population > label select").select_option("src:" + full_source["id"])

        surface.get_by_role("button", name="Add condition", exact=True).click()
        threshold = surface.get_by_label("Threshold for Seats", exact=True)
        threshold.fill("10")
        threshold.press("Tab")
        surface.get_by_role("button", name="Add condition", exact=True).click()
        condition = surface.get_by_role("group", name="Condition 2", exact=True)
        condition.locator("select").first.select_option("Plan")
        condition.get_by_label("Value for Plan", exact=True).fill("trial")
        condition.get_by_label("Value for Plan", exact=True).press("Tab")
        surface.get_by_role("button", name="Show near misses", exact=True).click()
        expect(surface.get_by_role("list", name="Near misses", exact=True)).to_contain_text("Nine Oaks")
        expect(surface.get_by_role("list", name="Near misses", exact=True)).not_to_contain_text("Paid Cedar")
        expect(surface.get_by_role("list", name="Unknown", exact=True)).to_contain_text("Blank Birch")
        expect(surface.get_by_role("list", name="Included", exact=True)).to_contain_text("Moss Finch")
        threshold.fill("9")
        threshold.press("Tab")
        included = surface.get_by_role("list", name="Included", exact=True)
        expect(included).to_contain_text("Nine Oaks")
        expect(included).to_contain_text("Moss Finch")
        expect(included).not_to_contain_text("Paid Cedar")
        expect(included).not_to_contain_text("Blank Birch")
        self.page.reload()
        surface = self.action("decision-lens")
        expect(surface.get_by_label("Threshold for Seats", exact=True)).to_have_value("9")
        self.assert_no_browser_errors()

    def test_05_challenge_decisive_and_irrelevant_evidence(self):
        item = record("Expansion review", ["Account", "Decision"], [["Moss Finch", "Prioritize"]])
        rev = item["revisions"][0]
        decisive = {"id": "hiring-" + uuid4().hex, "title": "Hiring proof", "text": "Moss Finch has 14 open engineering roles.", "origin": "row"}
        irrelevant = {"id": "colour-" + uuid4().hex, "title": "Office colour", "text": "Moss Finch office walls are green.", "origin": "row"}
        rev["sources"] = [decisive, irrelevant]
        rev["citations"] = [s["id"] for s in rev["sources"]]
        rev["object"]["rows"][0]["sources"] = rev["citations"][:]
        rev["skill"] = {"name": "Expansion hiring", "instructions": "Prioritize an account only if its evidence states at least 10 open engineering roles. Otherwise Defer. Missing role-count evidence means Need evidence. Office colour does not affect the decision.", "outcomes": ["Prioritize", "Defer"]}
        self.boot([item])
        surface = self.action("decision-challenge")
        surface.get_by_role("switch", name='Mute “Office colour”', exact=True).check()
        with self.page.expect_response(lambda r: r.url.endswith("/api/work/replay"), timeout=MODEL_TIMEOUT) as reply:
            surface.get_by_role("button", name="Would we still decide the same?", exact=True).click()
        self.assertEqual(reply.value.status, 200)
        output = reply.value.json()
        self.assertEqual(output["results"][0]["after"], "Prioritize")
        expect(surface.get_by_role("region", name="Recomputed decisions")).to_contain_text("Stays", timeout=MODEL_TIMEOUT)
        surface.get_by_role("button", name="Restore all evidence", exact=True).click()
        surface.get_by_role("switch", name='Mute “Hiring proof”', exact=True).check()
        surface.locator(".dl-premise").filter(has_text="Hiring proof").locator("summary").click()
        expect(surface.locator("blockquote").filter(has_text=decisive["text"])).to_be_visible()
        with self.page.expect_response(lambda r: r.url.endswith("/api/work/replay"), timeout=MODEL_TIMEOUT) as reply:
            surface.get_by_role("button", name="Would we still decide the same?", exact=True).click()
        self.assertEqual(reply.value.status, 200)
        changed = reply.value.json()
        self.assertIn(changed["results"][0]["status"], ("changed", "changes", "unknown"))
        self.assertNotEqual(changed["results"][0]["after"], "Prioritize")
        expect(surface.get_by_role("region", name="Recomputed decisions")).to_contain_text(re.compile("Changes|Loses support"), timeout=MODEL_TIMEOUT)
        self.assertEqual(self.current()[1]["object"]["rows"][0]["cells"], ["Moss Finch", "Prioritize"])
        surface.get_by_role("button", name="Restore all evidence", exact=True).click()
        expect(surface.get_by_role("region", name="Recomputed decisions")).to_have_count(0)
        self.page.reload()
        self.assertEqual(self.current()[1]["object"]["rows"][0]["cells"], ["Moss Finch", "Prioritize"])
        self.assertEqual(self.current()[1]["interactions"]["decision-challenge"]["muted"], [])
        self.observed["facts"].extend([{"irrelevant_replay": output}, {"decisive_replay": changed}])
        self.assert_no_browser_errors()


    def test_09_live_allocator_move_undo_and_unseen_roster(self):
        key = uuid4().hex[:6]
        old_a, old_b = "rep-" + key + "-a", "rep-" + key + "-b"
        new_a, new_b = "rep-" + key + "-c", "rep-" + key + "-d"
        fields = ["Territory", "Rep ID", "Load USD", "Quota USD"]
        original = record("Capacity rehearsal", fields, [["North", old_a, 80, 100], ["South", old_a, 40, 100], ["West", old_b, 20, 100]])
        unseen = record("Fresh capacity roster", fields, [["East", new_a, 30, 200], ["Harbor", new_a, 50, 100], ["Hill", new_b, 20, 100]])
        self.boot([original, unseen])
        surface = self.action("allocation-tool")
        demo = surface.get_by_role("region", name="Demonstrate a move", exact=True)
        self.choose(demo.locator('[data-focus="demo-item"]'), "Territory")
        self.choose(demo.locator('[data-focus="demo-rep"]'), "Rep ID")
        self.choose(demo.locator('[data-focus="demo-unit"]'), "0")
        self.choose(demo.locator('[data-focus="demo-to"]'), old_b)
        demo.get_by_role("button", name="Demonstrate this move", exact=True).click()
        surface.get_by_label("Request", exact=True).fill("Make a tool to balance the remaining territories against quota in USD. Territory is the unit, Rep ID the owner, Load USD the load and Quota USD the quota. Move only owner assignments; conserve total load and quota.")
        with self.page.expect_response(lambda r: r.url.endswith("/api/allocation/compose"), timeout=MODEL_TIMEOUT) as reply:
            surface.get_by_role("button", name="Build tool", exact=True).click()
        self.assertEqual(reply.value.status, 200, reply.value.text())
        composition = reply.value.json()
        self.observed["facts"].append({"live_model_composition": composition})
        expect(surface.locator(".alloc-summary")).to_contain_text("300", timeout=MODEL_TIMEOUT)
        baseline = surface.locator(".alloc-summary").inner_text()
        expect(surface.get_by_role("list", name="Moves made")).to_contain_text("North")
        surface.get_by_role("button", name="Undo", exact=True).click()
        expect(surface.get_by_role("list", name="Moves made")).to_have_count(0)
        expect(surface.locator(".alloc-summary")).to_have_text(baseline)
        before = surface.locator(".alloc-meter-text").all_text_contents()
        move = surface.get_by_role("region", name="Move a unit", exact=True)
        move.get_by_label("From owner", exact=True).select_option(old_a)
        self.choose(move.locator('[data-focus="unit"]'), "0")
        move.get_by_label("To owner", exact=True).select_option(old_b)
        move.get_by_role("button", name="Move unit", exact=True).click()
        expect(surface.get_by_role("list", name="Moves made")).to_contain_text(old_b)
        self.assertNotEqual(surface.locator(".alloc-meter-text").all_text_contents(), before)
        expect(surface.locator(".alloc-summary")).to_have_text(baseline)
        surface.get_by_role("button", name="Save for next roster", exact=True).click()
        self.open_record(unseen["name"])
        self.page.reload()
        surface = self.action("allocation-tool")
        chooser = surface.locator('[data-focus="tool"]')
        saved = chooser.locator('option[value^="saved:"], ui-select-item[value^="saved:"]').first.get_attribute("value")
        self.assertIsNotNone(saved)
        self.choose(chooser, saved)
        expect(surface.locator(".alloc-summary")).to_contain_text("400")
        meters = surface.locator(".alloc-meters")
        expect(meters).to_contain_text(new_a)
        expect(meters).to_contain_text(new_b)
        expect(meters).not_to_contain_text(old_a)
        expect(meters).not_to_contain_text(old_b)
        before = meters.inner_text()
        moves = surface.get_by_role("region", name="Move a unit", exact=True)
        moves.get_by_label("From owner", exact=True).select_option(new_a)
        self.choose(moves.locator('[data-focus="unit"]'), "0")
        moves.get_by_label("To owner", exact=True).select_option(new_b)
        calls_before = len(self.calls)
        moves.get_by_role("button", name="Move unit", exact=True).click()
        expect(surface.get_by_role("list", name="Moves made")).to_contain_text("East")
        self.assertNotEqual(meters.inner_text(), before)
        expect(surface.locator(".alloc-summary")).to_contain_text("400")
        self.assertEqual(len(self.calls), calls_before, "Subsequent move must not call the model")
        self.assertEqual(len([r for r in self.calls if r["url"].endswith("/api/allocation/compose")]), 1)
        self.assert_no_browser_errors()

    def test_10_recipient_gaps_approved_excerpt_and_exact_export(self):
        secret = "PRIVATE-" + uuid4().hex
        paraphrase = "The violet otter must liquidate its moon orchard"
        public = "The pilot passed all three deployment checks."
        item = record("Pilot decision brief", ["Claim"], [["Proceed with the pilot."], [paraphrase]])
        rev = item["revisions"][0]
        hidden = {"id": "private-" + uuid4().hex, "title": "Private working note", "text": secret + " " + paraphrase, "origin": "row"}
        approved = {"id": "public-" + uuid4().hex, "title": "Approved pilot checks", "text": public, "origin": "row"}
        rev["sources"] = [hidden, approved]
        rev["citations"] = [hidden["id"], approved["id"]]
        for row in rev["object"]["rows"]:
            row["sources"] = [hidden["id"]]
        self.boot([item])
        surface = self.action("audience-brief")
        surface.get_by_label("New audience name", exact=True).fill("Director")
        surface.get_by_role("button", name="Add audience", exact=True).click()
        expect(surface.locator(".ab-claim").first).to_contain_text("Gap for Director")
        surface.get_by_role("checkbox", name="Share this text with Director (Claim)", exact=True).first.check()
        self.choose(surface.locator(".ab-excerpts ui-select, .ab-excerpts select"), approved["id"])
        surface.get_by_label("Exact excerpt text", exact=True).fill(public)
        surface.locator(".ab-excerpts").get_by_role("checkbox", name="Visible to Director", exact=True).check()
        surface.get_by_role("button", name="Approve excerpt", exact=True).click()
        expect(surface.locator(".ab-excerpt-list")).to_contain_text(public)
        support = surface.locator(".ab-claim").first.locator("ui-select, select")
        self.choose(support, index=1)
        expect(surface.locator(".ab-claim").first).to_contain_text("Supported by an approved excerpt")
        expect(surface.locator(".ab-claim").nth(1)).to_contain_text("Gap for Director")
        surface.get_by_role("checkbox", name="Share the brief title", exact=True).check()
        surface.get_by_role("checkbox", name="Share the label Claim", exact=True).check()
        surface.get_by_role("button", name="Mark reviewed for Director", exact=True).click()
        surface.get_by_role("button", name="Preview exact export", exact=True).click()
        frame = surface.locator('iframe[title="Exact export preview for Director"]')
        expect(frame).to_be_visible()
        exact_html = frame.get_attribute("srcdoc")
        self.assertIsNotNone(exact_html)
        self.assertIn(public, exact_html)
        self.assertNotIn(secret, exact_html)
        self.assertNotIn(paraphrase, exact_html)
        with self.page.expect_download() as download:
            surface.get_by_role("button", name="Download packet (.html)", exact=True).click()
        destination = EVIDENCE / "recipient-packet.html"
        download.value.save_as(str(destination))
        exported = destination.read_bytes()
        self.assertEqual(exported.decode(), exact_html, "Preview and export must have identical bytes")
        with self.browser.new_context() as recipient:
            page = recipient.new_page()
            external = []
            page.on("request", lambda r: external.append(r.url) if r.url.startswith(("http:", "https:")) else None)
            page.goto(destination.as_uri())
            expect(page.locator("body")).to_contain_text(public)
            expect(page.locator("body")).to_contain_text("Proceed with the pilot.")
            self.assertNotIn(secret, page.content())
            self.assertNotIn(paraphrase, page.content())
            self.assertEqual(external, [])
            page.screenshot(path=str(EVIDENCE / "recipient-fresh-profile.png"), full_page=True)
        self.assertEqual([r for r in self.calls if r["method"] != "GET"], [], "Preview/export must not send")
        self.observed["facts"].append({"export_sha256": hashlib.sha256(exported).hexdigest(), "export_bytes": len(exported), "fresh_profile": True})
        self.assert_no_browser_errors()


    def test_02_saved_tie_duplicates_timing_and_exact_narrowing(self):
        stamp = datetime.now(timezone.utc).date()
        from datetime import timedelta
        today, tomorrow = stamp.isoformat(), (stamp + timedelta(days=1)).isoformat()
        key = uuid4().hex[:6]
        duplicate, timing, amount, invoice = [key + s for s in ("-duplicate", "-timing", "-amount", "-invoice")]
        fields = ["Deal ID", "Amount USD", "Date"]
        crm = record("Won CRM measure", fields, [[duplicate, 1000, today], [duplicate, 400, today], [timing, 2000, today], [amount, 4000, today]])
        finance = record("Finance bookings", fields, [[duplicate, 1000, today], [timing, 2000, tomorrow], [amount, 2500, today], [invoice, 200, today]])
        self.boot([crm, finance])
        surface = self.action("reconciliation")
        for side, item in (("a", crm), ("b", finance)):
            block = surface.locator(".recon-side-" + side)
            self.choose(block.locator("ui-select, select").nth(0), "record:" + item["id"])
            # Labels on the SDK wrappers are not stable; these values belong to native controls.
            self.choose(block.locator("ui-select, select").nth(2), "Deal ID")
            self.choose(block.locator("ui-select, select").nth(3), "Amount USD")
            self.choose(block.locator("ui-select, select").nth(4), "Date")
        surface.get_by_label("Currency code", exact=True).fill("USD")
        surface.get_by_label("Currency code", exact=True).press("Tab")
        surface.get_by_role("button", name="Run the tie again", exact=True).click()
        results = surface.get_by_role("region", name="Comparison result")
        expect(results).to_contain_text("Ambiguous")
        expect(results).to_contain_text("Timing")
        expect(results).to_contain_text("Missing from A")
        expect(results).to_contain_text("Coverage check passed")
        gap = surface.locator(".recon-metric-gap dd")
        expect(gap).to_contain_text("1,700")
        surface.get_by_role("button", name="Save this tie", exact=True).click()
        self.open_record(finance["name"])
        self.edit_cell(3, "Amount USD", 4000)
        self.open_record(crm["name"])
        surface = self.action("reconciliation")
        surface.get_by_role("button", name="Refresh both reads", exact=True).click()
        expect(surface.locator(".recon-metric-gap dd")).to_contain_text("200")
        expect(surface.get_by_role("region", name="Comparison result")).to_contain_text("Coverage check passed")
        self.page.reload()
        surface = self.action("reconciliation")
        expect(surface.locator(".recon-metric-gap dd")).to_contain_text("200")
        self.observed["facts"].append({"gap_before_usd": 1700, "gap_after_usd": 200, "correction_usd": 1500})
        self.assert_no_browser_errors()


    def test_01_signed_change_identity_source_evidence_and_missing_coverage(self):
        captured = json.loads((PROOF / "workspace-objects.json").read_text())
        ordered = sorted(captured["records"], key=lambda r: r["revisions"][0]["at"])
        earlier, later = copy.deepcopy(ordered)
        for item in (earlier, later):
            rev = item["revisions"][0]
            snapshot = next(s for s in rev["sources"] if s.get("capabilityId"))
            snapshot["readReceipt"] = {"keyField": "Deal ID", "complete": True, "shown": 3, "total": 3, "observedAt": rev["at"]}
        shuffled = copy.deepcopy(later)
        shuffled["id"] = "acceptance-shuffle-" + uuid4().hex
        shuffled["name"] = "Same complete read in shuffled order"
        shuffled["revisions"][0]["object"]["rows"].reverse()
        snapshot = next(s for s in shuffled["revisions"][0]["sources"] if s.get("capabilityId"))
        lines = snapshot["text"].splitlines()
        snapshot["text"] = "\n".join([lines[0]] + list(reversed(lines[1:])))
        partial = copy.deepcopy(later)
        partial["id"] = "acceptance-partial-" + uuid4().hex
        partial["name"] = "Read with coverage unproven"
        for source in partial["revisions"][0]["sources"]:
            source.pop("readReceipt", None)
        self.boot([earlier, later, shuffled, partial], active=1)
        surface = self.action("change-inspector")
        surface.locator('input[type="radio"][name$="-from"][value="' + earlier["id"] + '#0"]').check()
        surface.locator('input[type="radio"][name$="-to"][value="' + later["id"] + '#0"]').check()
        self.choose(surface.locator("ui-select, select").filter(has=self.page.locator('ui-select-item[value="3"], option[value="3"]')), "3")
        expect(surface.locator(".ci-total")).to_contain_text("69,000")
        expect(surface.locator(".ci-total")).to_contain_text("89,000")
        options = surface.get_by_label("Contributions to the change", exact=True)
        labels = options.locator("option").all_text_contents()
        for name, amount in (("Northwind", "3,000"), ("Harborline", "9,000"), ("Vantage", "26,000"), ("Cobalt", "0")):
            label = next(v for v in labels if name in v)
            self.assertIn(amount, label)
            if name == "Harborline":
                self.assertRegex(label, r"[-−]\$?9,000")
            elif name in ("Northwind", "Vantage"):
                self.assertRegex(label, r"\+\$?" + amount)
        northwind = next(r for r in earlier["revisions"][0]["object"]["rows"] if "Northwind" in r["cells"][1])["cells"][0]
        options.select_option(northwind)
        details = surface.locator(".ci-detail")
        expect(details).to_contain_text("48,000")
        expect(details).to_contain_text("51,000")
        for item in (earlier, later):
            source = next(s for s in item["revisions"][0]["sources"] if s.get("capabilityId"))
            expect(details).to_contain_text(source["id"])
        surface.locator('input[type="radio"][name$="-to"][value="' + shuffled["id"] + '#0"]').check()
        self.assertEqual(sorted(options.locator("option").all_text_contents()), sorted(labels))
        surface.locator('input[type="radio"][name$="-to"][value="' + partial["id"] + '#0"]').check()
        harbor = next(r for r in earlier["revisions"][0]["object"]["rows"] if "Harborline" in r["cells"][1])["cells"][0]
        options.select_option(harbor)
        expect(details).to_contain_text("coverage unknown")
        expect(details).to_contain_text("no departure is claimed")
        self.observed["facts"].append({"fixture_coverage": "Complete receipts explicitly supplied for synthetic complete fixture; omitted for partial control", "signed_deltas": labels})
        self.assert_no_browser_errors()

    def test_06_three_way_refresh_reordered_rows_and_resolution_reload(self):
        captured = json.loads((PROOF / "workspace-objects.json").read_text())
        earlier = copy.deepcopy(min(captured["records"], key=lambda r: r["revisions"][0]["at"]))
        library = json.loads((PROOF / "source-definitions.json").read_text())
        connector = library["connectors"][0]
        original = earlier["revisions"][0]["object"]
        mapping = {"Deal ID": "deal_id", "Deal Name": "deal_name", "Stage": "stage", "Amount in USD": "amount_usd"}
        fresh_rows = []
        for row in reversed(original["rows"]):
            cells = row["cells"][:]
            if "Northwind" in cells[1]: cells[2], cells[3] = "Negotiation", "51000"
            if "Cobalt" in cells[1]: cells[3] = "13000"
            fresh_rows.append({mapping[f]: v for f,v in zip(original["fields"],cells)})
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        reads = []
        class Handler(BaseHTTPRequestHandler):
            def do_GET(handler):
                reads.append(handler.path)
                body = json.dumps({"deals": fresh_rows}).encode()
                handler.send_response(200)
                handler.send_header("Content-Type", "application/json")
                handler.send_header("Access-Control-Allow-Origin", "*")
                handler.send_header("Content-Length", str(len(body)))
                handler.end_headers()
                handler.wfile.write(body)
            def log_message(handler, *args):
                pass
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        connector["url"] = f"http://127.0.0.1:{server.server_port}/deals"
        self.boot([earlier], library=library)
        north = next(i for i,r in enumerate(original["rows"], 1) if "Northwind" in r["cells"][1])
        cobalt = next(i for i,r in enumerate(original["rows"], 1) if "Cobalt" in r["cells"][1])
        self.edit_cell(north, "Amount in USD", 50000)
        self.edit_cell(cobalt, "Amount in USD", 13000)
        self.edit_cell(cobalt, "Stage", "Manual review")
        fresh = copy.deepcopy(original["rows"])
        fresh[north-1]["cells"][3] = "51000"
        fresh[north-1]["cells"][2] = "Negotiation"
        fresh[cobalt-1]["cells"][3] = "13000"
        fresh.reverse()
        tracked = self.current()[0]["interactions"]["change-inspector"]["edits"]
        self.assertEqual(len(tracked), 3, "All three edits must capture their immutable original values")
        answer, payload = self.ask("Show my current deals with the deal ID, deal name, stage and amount in USD. One row per deal. Use the current source read and copy the columns as Deal ID, Deal Name, Stage, Amount in USD.")
        self.assertTrue(reads, "The connector must actually be read over HTTP")
        self.observed["facts"].append({"synthetic_connector_reads": reads})
        self.assertIsNotNone(answer.get("object"))
        surface = self.action("change-inspector")
        conflicts = surface.locator(".ci-conflict")
        expect(conflicts).to_have_count(1)
        for value in ("48,000", "50,000", "51,000"):
            expect(conflicts).to_contain_text(value)
        conflicts.locator('input[type="radio"][value="local"]').check()
        conflicts.get_by_role("button", name="Apply choice", exact=True).click()
        self.page.reload()
        current_record, rev = self.current()
        self.assertEqual(current_record["id"], earlier["id"])
        # Model labels may decorate sourced fields; identity and values must still survive.
        fields = [re.sub(r"\s+\(sourced\)$", "", field) for field in rev["object"]["fields"]]
        rows = {r["cells"][fields.index("Deal ID")]: r["cells"] for r in rev["object"]["rows"]}
        n_id = original["rows"][north-1]["cells"][0]
        c_id = original["rows"][cobalt-1]["cells"][0]
        self.assertEqual(rows[n_id][fields.index("Amount in USD")], "50000")
        self.assertEqual(rows[n_id][fields.index("Stage")], "Negotiation")
        self.assertEqual(rows[c_id][fields.index("Amount in USD")], "13000")
        self.assertEqual(rows[c_id][fields.index("Stage")], "Manual review")
        self.assertEqual([r["cells"][0] for r in rev["object"]["rows"]], [r["cells"][0] for r in fresh])
        surface = self.action("change-inspector")
        expect(surface.locator(".ci-conflict")).to_have_count(0)
        resolutions = rev["interactions"]["change-inspector"]["resolutions"]
        self.assertEqual(len(resolutions), 1)
        self.assertEqual(next(iter(resolutions.values()))["choice"], "local")
        self.assert_no_browser_errors()


class EvidenceResult(unittest.TextTestResult):
    def startTestRun(self):
        self.executed = []
        super().startTestRun()

    def startTest(self, test):
        self.executed.append(test.id())
        super().startTest(test)

    def stopTestRun(self):
        failed = {test.id(): detail for test, detail in self.failures + self.errors}
        skipped = {test.id(): reason for test, reason in self.skipped}
        report = {"origin": ORIGIN, "tests_run": self.testsRun,
                  "all_ten_ran": len(self.executed) == 10, "successful": self.wasSuccessful(),
                  "results": [{"test": name, "status": "failed" if name in failed else "skipped" if name in skipped else "passed",
                               "detail": failed.get(name, skipped.get(name, ""))} for name in self.executed]}
        EVIDENCE.mkdir(parents=True, exist_ok=True)
        (EVIDENCE / "acceptance-results.json").write_text(json.dumps(report, indent=2))
        super().stopTestRun()


if __name__ == "__main__":
    unittest.main(testRunner=unittest.TextTestRunner(verbosity=2, resultclass=EvidenceResult))
