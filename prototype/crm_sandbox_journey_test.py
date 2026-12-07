"""Live Chromium check. Start the workspace, then run python3 prototype/crm_sandbox_journey_test.py."""
import json
import re
import unittest

from playwright.sync_api import expect
from canvas_journey_test import CanvasBase, CanvasUi, ORIGIN

DAY_ONE = {
    "D-101": ("Northwind renewal", "Proposal", 48000),
    "D-102": ("Cobalt expansion", "Discovery", 12000),
    "D-103": ("Harborline pilot", "Qualified", 9000),
}
DAY_TWO = {
    "D-101": ("Northwind renewal", "Negotiation", 51000),
    "D-102": DAY_ONE["D-102"],
    "D-104": ("Vantage rollout", "Won", 26000),
}
PROMPT = "Show my current deals with the deal ID, deal name, stage and amount in USD. One row per deal."


class SandboxJourney(CanvasBase):
    def setUp(self):
        self.context = self.browser.new_context()
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.ui = CanvasUi(self.page)

    def console(self):
        self.page.goto(ORIGIN + "/crm-sandbox")

    def return_to_workspace(self):
        self.page.get_by_role("link", name="← Workspace").click()
        self.fresh_conversation()

    def check_rows(self, rows, expected):
        self.assertEqual(len(rows), len(expected))
        for deal_id, (name, stage, amount) in expected.items():
            matches = [row for row in rows if deal_id in row]
            self.assertEqual(len(matches), 1, deal_id)
            self.assertIn(name, matches[0])
            self.assertIn(stage, matches[0])
            self.assertTrue(any(re.fullmatch(r"[0-9]+(?:\.0+)?", value.replace(",", "").lstrip("$"))
                                and float(value.replace(",", "").lstrip("$")) == amount for value in matches[0]), deal_id)

    def visible_rows(self):
        return self.page.locator("#object-panel .obj-row").evaluate_all(
            "rows => rows.map(row => Array.from(row.querySelectorAll('.cell-input'), cell => cell.value))")

    def read_worklist(self, expected):
        with self.page.expect_response(lambda r: r.url.endswith("/api/work"), timeout=120000) as response:
            self.page.locator("#prompt").fill(PROMPT)
            self.page.locator("#ask").click()
        result = json.loads(response.value.text().strip().splitlines()[-1])
        self.assertEqual(result.get("type"), "answer", result.get("message"))
        self.check_rows([row["cells"] for row in result["object"]["rows"]], expected)
        self.page.locator("#stop").wait_for(state="hidden", timeout=120000)
        self.check_rows(self.visible_rows(), expected)
        inputs = response.value.request.post_data_json
        self.assertIsNone(inputs["previous"])
        [source] = [s for s in inputs["sources"] if s["id"].startswith("cnx-")]
        return source["id"]

    def definition(self):
        return self.page.evaluate("""() => CanvasLibrary.core.readLibrary(localStorage).connectors.map(
          ({id, name, url, path, key, fields}) => ({id, name, url, path, key, fields}))""")

    def test_read_change_revoke_and_reconnect(self):
        self.console()
        self.assertEqual(self.context.request.get(ORIGIN + "/api/crm-sandbox/deals").status, 401)
        self.page.get_by_role("button", name="Authorize read access").click()
        with self.page.expect_response(lambda r: r.url.endswith("/api/canvas/plan"), timeout=90000) as plan:
            self.page.get_by_role("link", name="Open in workspace").click()
        self.assertEqual(plan.value.status, 200)
        self.ui.save()
        self.ui.close_library()
        mapping = self.definition()
        self.assertEqual(len(mapping), 1)
        first = self.read_worklist(DAY_ONE)

        self.console()
        self.page.get_by_role("button", name="Advance to day two").click()
        expect(self.page.get_by_role("heading", name="Day two")).to_be_visible()
        self.return_to_workspace()
        second = self.read_worklist(DAY_TWO)
        self.assertNotEqual(first, second)
        self.page.get_by_role("button", name="Explain +$20,000", exact=True).click()
        comparison = self.page.locator('[data-interaction-body="change-inspector"]')
        expect(comparison.locator(".ci-total")).to_contain_text("89,000")
        expect(comparison.locator("ui-timeline-item")).to_have_count(2)
        contribution = comparison.get_by_label("Contributions to the change")
        northwind = contribution.locator("option").filter(has_text="Northwind")
        contribution.select_option(northwind.get_attribute("value"))
        expect(comparison.locator(".ci-detail")).to_contain_text("48,000")
        expect(comparison.locator(".ci-detail")).to_contain_text("51,000")
        self.page.locator("#library summary").click()
        self.page.locator("#library-list .library-open").last.click()
        self.check_rows(self.visible_rows(), DAY_ONE)

        self.console()
        self.page.get_by_role("button", name="Revoke read access").click()
        expect(self.page.locator("#access")).to_have_text("Read access off")
        self.return_to_workspace()
        sent = []
        self.page.on("request", lambda r: sent.append(True) if r.url.endswith("/api/work") else None)
        with self.page.expect_response(lambda r: r.url.endswith("/api/crm-sandbox/deals") and r.status == 401):
            self.page.locator("#prompt").fill(PROMPT)
            self.page.locator("#ask").click()
        expect(self.page.locator("#banner")).to_contain_text(re.compile("authoriz|reconnect", re.I))
        self.assertFalse(sent)
        expect(self.page.locator("#object-panel")).to_have_count(0)

        self.console()
        self.page.get_by_role("button", name="Authorize read access").click()
        self.page.get_by_role("link", name="Open in workspace").click()
        self.ui.close_library()
        self.assertEqual(mapping, self.definition())
        self.assertEqual(self.page.locator("#prompt").input_value(), PROMPT)
        self.assertNotEqual(second, self.read_worklist(DAY_TWO))


if __name__ == "__main__":
    unittest.main()
