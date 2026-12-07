"""Exercise real generated controls through the workspace in a fresh profile."""
import csv
import io
import json
import os
import re
import unittest
from pathlib import Path
from playwright.sync_api import sync_playwright

class ToolWorkspace(unittest.TestCase):
    def setUp(self):
        self.driver = sync_playwright().start()
        self.browser = self.driver.chromium.launch(channel="chrome")
        self.addCleanup(self.driver.stop)
        self.addCleanup(self.browser.close)
        self.page = self.browser.new_page(accept_downloads=True)
        self.page.goto(os.environ.get("WORKSPACE_URL", "http://127.0.0.1:59560"))
        self.page.locator("#prompt").wait_for()

    def ask(self, prompt, kind):
        self.page.locator("#prompt").fill(prompt)
        with self.page.expect_response(lambda r: r.url.endswith("/api/work"), timeout=180000) as response:
            self.page.locator("#ask").click()
        terminal = json.loads(response.value.text().strip().splitlines()[-1])
        self.assertEqual(terminal.get("type"), "answer", terminal.get("message"))
        spec = terminal["object"].get("toolSpec")
        self.assertIsNotNone(spec, terminal["object"].get("title"))
        self.assertEqual(spec["kind"], kind)
        self.page.locator(".canvas-tool").wait_for()
        return spec

    def download(self):
        self.page.get_by_role("button", name="Save this object as a CSV file").click()
        with self.page.expect_download() as event:
            self.page.locator("#copy-dialog a[download]").click()
        return list(csv.reader(io.StringIO(Path(event.value.path()).read_text(encoding="utf-8-sig"))))


    def test_interrupted_request_is_ready_to_retry(self):
        prompt = "Make me an editable first-month handoff checklist for a new sales operations hire."
        self.page.locator("#prompt").fill(prompt)
        with self.page.expect_request(lambda req: req.url.endswith("/api/work")):
            self.page.locator("#ask").click()
        self.page.reload()
        self.assertEqual(self.page.locator("#prompt").input_value(), prompt)
        self.assertIn("retry", self.page.locator("#form-status").inner_text().lower())
        self.assertEqual(self.page.locator("#library-count").inner_text().strip(), "0")

    def test_quote_margin_edit_reload_download(self):
        self.ask("Build an editable quote margin calculator with quoted price and delivery cost. Show gross profit in dollars and margin as a percentage. Start at 1250 and 940.", "calculator")
        tool = self.page.locator(".canvas-tool")
        self.assertRegex(tool.locator(".canvas-tool-summary").inner_text(), r"310(?:\.00)?")
        self.assertRegex(tool.locator(".canvas-tool-summary").inner_text(), r"24\.8")
        # Regression: the margin's meter made its card taller and the profit card's rows stretched,
        # so the dollar value sat lower than the percentage beside it.
        self.assertGreaterEqual(tool.locator(".canvas-tool-meter").count(), 1, "a percentage result has a meter")
        offsets = tool.locator(".canvas-tool-result").evaluate_all(
            "cards => cards.map(card => Math.round(card.querySelector('.canvas-tool-value').getBoundingClientRect().top"
            " - card.getBoundingClientRect().top))")
        self.assertEqual(len(set(offsets)), 1, f"every result value sits at the same height in its card: {offsets}")
        price = tool.get_by_label(re.compile("price", re.I)).first
        price.fill("1880")
        price.blur()
        self.page.reload()
        self.assertEqual(tool.get_by_label(re.compile("price", re.I)).first.input_value(), "1880")
        summary = tool.locator(".canvas-tool-summary").inner_text()
        self.assertRegex(summary, r"940(?:\.00)?")
        self.assertRegex(summary, r"50(?:\.0+)?%")
        rows = self.download()
        self.assertTrue(any(any("50" in field for field in row) for row in rows))
        print("Reopened quote", summary, "downloaded", rows, flush=True)

    def test_checklist_edit_reload_download(self):
        self.ask("Make an editable onboarding checklist for a new account manager, with a toggle and a note for each step. Keep it to practical steps.", "checklist")
        tool = self.page.locator(".canvas-tool")
        tool.get_by_role("checkbox").first.check()
        tool.get_by_role("textbox").first.fill("Reviewed with the sales manager")
        self.page.reload()
        self.assertTrue(tool.get_by_role("checkbox").first.is_checked())
        self.assertEqual(tool.get_by_role("textbox").first.input_value(), "Reviewed with the sales manager")
        rows = self.download()
        self.assertTrue(any("Reviewed with the sales manager" in row for row in rows))
        print("Reopened checklist", tool.locator(".canvas-tool-summary").inner_text(), "downloaded first item", rows[1], flush=True)

if __name__ == "__main__":
    unittest.main()
