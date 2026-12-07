"""Council scenarios 7 (connector rehearsal) and 8 (live stream amendment).

Mixin for the host journey class; it adds no setUp/setUpClass and uses only the
host helpers (page/context/browser, boot, action, choose, ask, observed, calls).
Every end-user step is a real workspace control. The only synthetic transport is
the read-only GET endpoint scenario 7 rehearses against, served on loopback by
this test.

    WORKSPACE_URL=http://127.0.0.1:PORT python3 prototype/operator_interactions_journey_test.py
"""
from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from uuid import uuid4

from playwright.sync_api import expect

MODEL_TIMEOUT = 240_000
SURFACE_TIMEOUT = 90_000
CONNECTOR = "Deal feed"


def fixture_server(rows):
    """One read-only JSON table on loopback. Returns (httpd, url, seen)."""
    seen = {"methods": []}
    body = json.dumps(rows).encode()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            seen["methods"].append("GET")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):  # noqa: N802 - proves nothing writes
            seen["methods"].append("POST")
            self.send_response(405)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, "http://127.0.0.1:%d/deals" % httpd.server_address[1], seen


class ExtraCouncilCases:
    def _field_row(self, surface, label):
        rows = surface.locator(".cr-field")
        for index in range(rows.count()):
            if rows.nth(index).locator(".cr-field-name").inner_text().strip() == label:
                return rows.nth(index)
        raise AssertionError("no mapped field named %r" % label)

    def _stream(self, responses, timeout=MODEL_TIMEOUT):
        """Wait for the run to end, then read the events it streamed."""
        expect(self.page.locator("#stop")).to_be_hidden(timeout=timeout)
        if not responses:
            return []
        try:
            text = responses[-1].text()
        except Exception as error:
            raise AssertionError(
                "The /api/work response body could not be read: %s" % error) from error
        return [json.loads(line) for line in text.splitlines() if line.strip()]

    # ------------------------------------------------------------- scenario 7

    def test_07_connector_rehearsal_rename_duplicate_and_unknowns(self):
        from operator_interactions_journey_test import record

        connector_id = "cnx-accept-" + uuid4().hex[:10]
        rows = [{"id": "D-1", "owner": "Priya Shah", "amount": "1000", "fee": "50"},
                {"id": "D-2", "owner": "Priya Shah", "amount": "2500", "fee": "75"},
                {"id": "D-3", "owner": "Sam Ortiz", "amount": "400", "fee": "10"}]
        server, url, seen = fixture_server(rows)
        self.addCleanup(lambda: (server.shutdown(), server.server_close()))
        stamp = datetime.now(timezone.utc).isoformat()
        connector = {"id": connector_id, "kind": "connector", "name": CONNECTOR,
                     "url": url, "path": [], "key": "id", "mapping": "manual",
                     "fields": [{"source": "id", "label": "Deal"}, {"source": "owner", "label": "Owner"},
                                {"source": "amount", "label": "Amount"}, {"source": "fee", "label": "Fee"}],
                     "createdAt": stamp, "updatedAt": stamp}

        # Saved work that reads the source: a copied result, a recorded join on
        # the identity header, and a calculator over two other fields.
        title = "%s \u00b7 %d rows" % (CONNECTOR, len(rows))
        item = record("Deal margin", ["Deal", "Owner", "Amount", "Fee", "Total"],
                      [["D-1", "Priya Shah", "1000", "50", "1050"],
                       ["D-2", "Priya Shah", "2500", "75", "2575"],
                       ["D-3", "Sam Ortiz", "400", "10", "410"]])
        rev = item["revisions"][0]
        feed = {"id": "src-" + uuid4().hex, "title": title, "origin": "connector",
                "capabilityId": connector_id,
                "text": "Deal,Owner,Amount,Fee\n" + "\n".join(
                    "%s,%s,%s,%s" % (r["id"], r["owner"], r["amount"], r["fee"]) for r in rows)}
        join = {"id": "src-" + uuid4().hex, "title": "Applied join \u00b7 Deal margin", "origin": "join",
                "text": "One row per deal, from \u201c%s\u201d, one row per Deal.\n"
                        "\u201c%s\u201d joins on Deal as lookup.\n"
                        "Copied as supplied: Owner (%s).\n" % (title, title, title)}
        rev["sources"] = [feed, join]
        rev["citations"] = [feed["id"], join["id"]]
        for row in rev["object"]["rows"]:
            row["sources"] = [feed["id"]]
        rev["object"]["columns"] = [
            {"field": name, "kind": "sourced", "basis": "copied from \u201c%s\u201d \u00b7 %s" % (title, name)}
            for name in ("Deal", "Owner", "Amount", "Fee")
        ] + [{"field": "Total", "kind": "derived", "basis": "Amount + Fee"}]
        rev["object"]["formulas"] = [{"row": 0, "field": "Total", "op": "sum",
                                      "refs": [{"row": 0, "field": "Amount"},
                                               {"row": 0, "field": "Fee"}]}]
        self.boot([item], library={"version": 1, "connectors": [connector], "memories": []})

        surface = self.action("connector-rehearsal")
        expect(surface.locator(".cr-receipt")).to_contain_text("3 of 3 rows read", timeout=30_000)
        tree = surface.locator(".cr-fields").inner_text()
        self.assertIn("identity field", tree)
        self.assertIn("a recorded join matches \u201cDeal\u201d (primary)", tree)
        self.assertIn("a recorded join copies \u201cOwner\u201d", tree)
        # Readers the index cannot attribute are unknown, never guessed.
        unknowns = surface.locator(".cr-unknown-box").text_content()
        self.assertIn("uninspected reader", unknowns)
        self.assertIn("Total", unknowns)

        # 1. Rename the identity header: the join must fail, the calculator pass.
        deal = self._field_row(surface, "Deal")
        self.choose(deal.locator("select.cr-action"), value="rename")
        deal.locator("input.cr-rename").fill("Deal ID")
        surface.locator("#cr-rehearse").click()
        expect(surface.locator(".cr-results")).to_contain_text("FAIL \u2014 recorded join", timeout=30_000)
        expect(surface.locator(".cr-verdict")).to_have_text("Rehearsal failed")
        renamed = surface.locator(".cr-results").inner_text()
        self.assertIn("PASS \u2014 formula \u201cTotal\u201d", renamed)
        self.assertIn("reads fields the candidate does not touch", renamed)
        self.assertTrue(surface.locator("#cr-stage").is_disabled())

        # 2. Bind a replacement identity whose values repeat: its label can look
        #    right, but the rehearsal must still fail on the values.
        self.choose(surface.locator("#cr-key"), value="owner")
        owner = self._field_row(surface, "Owner")
        self.choose(owner.locator("select.cr-action"), value="rename")
        owner.locator("input.cr-rename").fill("Deal")
        surface.locator("#cr-rehearse").click()
        expect(surface.locator(".cr-results")).to_contain_text(
            'repeats "Priya Shah" in 2 current rows', timeout=30_000)
        duplicate = surface.locator(".cr-results").inner_text()
        self.assertIn("FAIL \u2014 candidate check", duplicate)
        self.assertTrue(surface.locator("#cr-stage").is_disabled())

        # 3. Neither failure may touch the saved connector or stage anything.
        stored = self.page.evaluate("JSON.parse(localStorage.getItem('operator.canvas.library.v1'))")
        self.assertEqual(stored["connectors"][0]["key"], "id")
        self.assertEqual([f["label"] for f in stored["connectors"][0]["fields"]],
                         ["Deal", "Owner", "Amount", "Fee"])
        saved = self.saved()
        active = next(r for r in saved["records"] if r["id"] == saved["session"]["activeId"])
        self.assertNotIn("staged", (active.get("interactions") or {}).get("connector-rehearsal") or {})
        self.assertEqual(set(seen["methods"]), {"GET"}, "the rehearsal must only read")

        self.observed["facts"].append({"renamed": renamed, "duplicate": duplicate,
                                       "connector_reads": len(seen["methods"])})
        self.assert_no_browser_errors()

    # ------------------------------------------------------------- scenario 8

    def test_08_stream_amendment_pending_unassigned_first(self):
        # A joined queue: the CRM export carries the owner column, the engagement
        # export supplies the activity. Two tables plus a join cue is what sends
        # the run down the row-decision path that publishes run-control.
        leads = [("L-401", "Copper Finch", "Ren", 18), ("L-402", "Blue Quarry", "Kai", 20),
                 ("L-403", "Indigo Glass", "Mira", 19), ("L-404", "Ochre Loom", "", 6),
                 ("L-405", "Harbor Pine", "Ren", 30), ("L-406", "Slate Row", "", 11)]
        blank = {lead for lead, _, owner, _ in leads if not owner}
        crm = {"id": "src-" + uuid4().hex, "title": "crm-queue.csv", "origin": "row",
               "text": "Lead ID,Account,Assigned owner,Age hours\n" + "\n".join(
                   ",".join(str(part) for part in row) for row in leads)}
        activity = {"id": "src-" + uuid4().hex, "title": "engagement.csv", "origin": "row",
                    "text": "Lead ID,Activity,Status\nL-401,Outbound call,Completed\n"
                            "L-403,Outbound call,Scheduled\nL-405,Outbound call,Completed"}
        from operator_interactions_journey_test import ORIGIN
        self.page.goto(ORIGIN)
        # Use the actual first-turn upload path so previous/history cannot redirect
        # the request into an edit of an existing result.
        self.page.locator("#file").set_input_files([
            {"name": "crm-queue.csv", "mimeType": "text/csv", "buffer": crm["text"].encode()},
            {"name": "engagement.csv", "mimeType": "text/csv", "buffer": activity["text"].encode()},
        ])
        expect(self.page.locator("#source-summary")).to_contain_text("2 items attached")


        responses = []
        self.page.on("response", lambda r: responses.append(r)
                     if r.url.endswith("/api/work") else None)
        self.page.locator("#prompt").fill(
            "For the inbound queue, give one worklist row per lead ID. Match the CRM export "
            "and the engagement export by Lead ID. Use the labels Assign, Follow up, Covered "
            "and show the evidence for each row.")
        self.page.locator("#ask").click()

        toolbar = self.page.locator('[data-interaction="stream-priority"]')
        try:
            expect(toolbar).to_be_visible(timeout=SURFACE_TIMEOUT)
        except AssertionError as error:
            events = self._stream(responses)
            observed = {}
            for event in events:
                observed[event.get("type")] = observed.get(event.get("type"), 0) + 1
            messages = [e.get("message") for e in events if e.get("type") == "status"]
            raise AssertionError(
                "No stream-priority toolbar was rendered, so no typed amendment could be sent. "
                "Observed stream events: %r. Status messages: %r" % (observed, messages)) from error

        control = toolbar.get_by_role("button", name="Unassigned first", exact=True)
        control.wait_for(state="visible", timeout=SURFACE_TIMEOUT)
        status = toolbar.locator(".stream-priority__status")
        expect(status).to_contain_text("2 of %d records decided" % len(leads), timeout=MODEL_TIMEOUT)

        # What the operator can actually see before steering: the preview rows.
        visible = [text.strip() for text in
                   self.page.locator(".ls-preview tbody tr td:first-child").all_text_contents()
                   if text.strip()]
        self.assertGreaterEqual(len(visible), 2, "two rows must have arrived before steering")
        shown = visible[:2]

        self.observed["facts"].append({"rows_on_screen_before": shown,
                                       "status_before_amendment": status.inner_text()})
        control.focus()
        with self.page.expect_response(lambda r: r.url.endswith("/api/work/amend")) as ack:
            control.click()
        self.assertEqual(ack.value.status, 200, ack.value.text())
        self.observed["facts"].append({"amendment_http_ack": ack.value.json()})
        expect(status).to_contain_text("applied after", timeout=12_000)
        focused = self.page.evaluate(
            "document.activeElement ? document.activeElement.textContent.trim() : ''")
        self.assertIn("Unassigned first", focused, "focus must survive the acknowledgement")
        expect(self.page.locator("#stop")).to_be_hidden(timeout=MODEL_TIMEOUT)
        events = self._stream(responses)

        # Identities the run actually decided, in order, split at the amendment.
        decided, after, prefix, amended = [], [], [], False
        for event in events:
            if event.get("type") == "amendment":
                amended = True
            elif event.get("type") == "work-preview" and event.get("stage") == "rows":
                # Each preview is the entire visible prefix, not an appended batch.
                ids = [row["cells"][0] for row in event["rows"]]
                self.assertEqual(len(ids), len(set(ids)), "A preview must not duplicate identities")
                self.assertEqual(ids[:len(prefix)], prefix, "Already visible rows must retain order and identity")
                (after if amended else decided).extend(ids[len(prefix):])
                prefix = ids

        self.assertEqual(len([c for c in self.calls if c["url"].endswith("/api/work")]), 1,
                         "an amendment must not start a second run")
        self.assertEqual(len([c for c in self.calls if c["url"].endswith("/api/work/amend")]), 1)
        self.assertEqual([e for e in events if e.get("type") == "error"], [])
        self.assertEqual(len([e for e in events if e.get("type") == "run-control"]), 1)
        amendments = [e for e in events if e.get("type") == "amendment"]
        self.assertEqual(len(amendments), 1)
        amendment = amendments[0]
        self.assertGreaterEqual(amendment["finished"], 2,
                                "the amendment must land after work had started")
        pending_order = [entry["id"] for entry in amendment["order"]]
        self.assertIn(pending_order[0], blank, "a pending unassigned lead must come next")

        self.assertEqual(decided[:2], shown,
                         "the rows on screen must be the rows the stream decided first")
        self.assertTrue(after, "the run must keep deciding rows after the amendment")
        # Work already in flight may finish first; the pending order is what the
        # server reordered, so the rows decided after the amendment must follow it.
        self.assertEqual([lead for lead in after if lead in pending_order], pending_order,
                         "pending records must be decided in the amended order")
        for lead, _, _, _ in leads:
            self.assertEqual((decided + after).count(lead), 1,
                             "%s must be decided exactly once" % lead)
        # And in the result the operator is left with.
        cells = [cell for row in self.current()[1]["object"]["rows"] for cell in row["cells"]]
        for lead, _, _, _ in leads:
            self.assertEqual(cells.count(lead), 1,
                             "%s must appear exactly once in the saved result" % lead)

        run_control = next(e for e in events if e.get("type") == "run-control")
        self.observed["facts"].append({
            "amendment": amendment,
            "rows_on_screen_before": shown,
            "rows_decided_after": after,
            "run_control": {key: value for key, value in run_control.items()
                            if key != "capability"},
            "focus_after_ack": focused,
        })
        self.assert_no_browser_errors()


if __name__ == "__main__":
    raise SystemExit("This module is a mixin; run the host journey file instead.")
