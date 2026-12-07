"""Run with the local workspace running, Playwright for Python, and Chrome installed."""
import csv
import io
import json
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright


class WorkspacePanelTest(unittest.TestCase):
    def test_creation_reduced_motion_and_export(self):
        brief = (
            'Which inbound exceptions need attention? First contact due within 12 hours. '
            'LD-71 | Briar | owner Pat | age 20h | no touch. '
            'LD-72 | Alder | owner Jo | age 3h | no touch.'
        )
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel='chrome')
            for preference in ['no-preference', 'reduce']:
                with self.subTest(preference=preference):
                    page = browser.new_page(reduced_motion=preference, accept_downloads=True)
                    page.add_init_script("""
                      window.panelTransitions = [];
                      document.addEventListener('transitionrun', event => {
                        if (event.target.id === 'object-panel') window.panelTransitions.push(event.propertyName);
                      });
                    """)
                    page.goto('http://127.0.0.1:59560/')
                    question = page.get_by_role('textbox', name='Your question')
                    question.fill(brief)
                    question.press('Enter')
                    self.assertTrue(question.input_value().endswith('\n'))
                    self.assertEqual(page.locator('#object-panel').count(), 0)
                    question.press('Control+Enter')
                    panel = page.locator('#object-panel[data-open="true"]')
                    panel.wait_for()
                    if preference == 'no-preference':
                        page.wait_for_function("window.panelTransitions.includes('transform')")
                    else:
                        self.assertEqual(panel.evaluate("e=>getComputedStyle(e).transitionDuration"), '0s')
                    self.assertFalse(panel.evaluate('e=>e.inert'))
                    self.assertIn('LD-71', page.locator('#reply-text').inner_text())
                    panel.get_by_role('button', name='Save this object as a CSV file').click()
                    dialog = page.get_by_role('dialog')
                    expected = dialog.get_by_role('textbox').input_value().lstrip('\ufeff')
                    with page.expect_download() as download:
                        dialog.get_by_role('link').click()
                    actual = download.value.path().read_text(encoding='utf-8-sig')
                    self.assertEqual(list(csv.reader(io.StringIO(expected))), list(csv.reader(io.StringIO(actual))))
                    self.assertIn('Pat', actual)
                    page.keyboard.press('Escape')
                    page.evaluate('window.panelTransitions = []')
                    panel.get_by_role('textbox', name='Row 1, Owner', exact=True).fill('Rae')
                    page.wait_for_timeout(450)
                    self.assertEqual(page.evaluate('window.panelTransitions'), [])
                    page.reload()
                    panel.wait_for()
                    page.wait_for_timeout(450)
                    self.assertEqual(page.evaluate('window.panelTransitions'), [])
                    self.assertEqual(panel.get_by_role('textbox', name='Row 1, Owner', exact=True).input_value(), 'Rae')
                    page.close()
            browser.close()

    def test_a_draft_typed_during_a_run_survives_stop(self):
        # Regression: Stop put the stopped question back over a draft typed while the run was going.
        # Two joined exports keep the run going long enough (rows are decided one by one) to type into.
        crm = ('Lead ID,Account,Assigned owner,Age hours\nL-401,Copper Finch,Ren,18\nL-402,Blue Quarry,Kai,20\n'
               'L-403,Indigo Glass,Mira,19\nL-404,Ochre Loom,,6\nL-405,Harbor Pine,Ren,30\nL-406,Slate Row,,11\n')
        engagement = ('Lead ID,Activity,Status\nL-401,Outbound call,Completed\nL-403,Outbound call,Scheduled\n'
                      'L-405,Outbound call,Completed\n')
        brief = (
            'For my inbound queue review, give me one worklist row per lead ID. Match the CRM export and the '
            'engagement export by Lead ID. A blank owner takes precedence: Assign. If an owned lead is older than '
            '12 hours and has no completed outbound call in engagement, mark Follow up. Otherwise mark Covered.'
        )
        draft = 'Next: which owner has the most overdue leads?'
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel='chrome')
            page = browser.new_page()
            page.goto('http://127.0.0.1:59560/')
            page.locator('#file').set_input_files([
                {'name': 'crm-queue.csv', 'mimeType': 'text/csv', 'buffer': crm.encode()},
                {'name': 'engagement.csv', 'mimeType': 'text/csv', 'buffer': engagement.encode()},
            ])
            page.locator('#source-summary', has_text='2 items attached').wait_for()
            question = page.get_by_role('textbox', name='Your question')
            question.fill(brief)
            question.press('Control+Enter')
            stop = page.locator('#stop:not([hidden])')
            stop.wait_for()
            self.assertEqual(question.input_value(), '', 'the field is emptied for the next draft')
            question.fill(draft)
            question.press('Control+Enter')
            self.assertEqual(question.input_value(), draft, 'send during a run sends nothing and keeps the draft')
            self.assertEqual(page.locator('#composer-hint').inner_text(), 'Draft kept · send when this run ends')
            stop.click()
            page.locator('#stop[hidden]').wait_for(state='attached')
            self.assertEqual(question.input_value(), draft)
            self.assertIn('Your new draft is kept', page.locator('#form-status').inner_text())
            self.assertEqual(page.locator('#composer-hint').inner_text(), '⌘ / Ctrl + Enter to send')
            browser.close()

    def test_a_question_about_one_record_sends_only_that_record_and_keeps_the_worklist(self):
        crm = ('Lead ID,Account,Assigned owner,Age hours\nL-401,Copper Finch,Ren,18\nL-402,Blue Quarry,Kai,20\n'
               'L-403,Indigo Glass,Mira,19\nL-404,Ochre Loom,,6\nL-405,Harbor Pine,Ren,30\nL-406,Slate Row,,11\n')
        engagement = ('Lead ID,Activity,Status\nL-401,Outbound call,Completed\nL-403,Outbound call,Scheduled\n'
                      'L-405,Outbound call,Completed\n')
        brief = (
            'For my inbound queue review, give me one worklist row per lead ID. Match the CRM export and the '
            'engagement export by Lead ID. A blank owner takes precedence: Assign. If an owned lead is older than '
            '12 hours and has no completed outbound call in engagement, mark Follow up. Otherwise mark Covered.'
        )
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel='chrome')
            page = browser.new_page()
            page.goto('http://127.0.0.1:59560/')
            page.locator('#file').set_input_files([
                {'name': 'crm-queue.csv', 'mimeType': 'text/csv', 'buffer': crm.encode()},
                {'name': 'engagement.csv', 'mimeType': 'text/csv', 'buffer': engagement.encode()},
            ])
            page.locator('#source-summary', has_text='2 items attached').wait_for()
            question = page.get_by_role('textbox', name='Your question')
            question.fill(brief)
            question.press('Control+Enter')
            page.locator('#object-panel[data-open="true"]').wait_for(timeout=240000)
            page.locator('#stop[hidden]').wait_for(state='attached', timeout=240000)
            rows = page.locator('#object-panel [data-evidence]')
            self.assertEqual(rows.count(), 6)

            page.get_by_role('button', name='Evidence for row 2: L-402').click()
            page.get_by_role('button', name='Ask about this record').click()
            chip = page.locator('#record-scope-chip')
            self.assertEqual(chip.inner_text().strip(), 'L-402 · Blue Quarry')
            self.assertTrue(page.locator('#source-summary').is_hidden(), 'the chip names what is sent, in place of the material count')
            self.assertEqual(question.get_attribute('placeholder'), 'Ask about L-402 · Blue Quarry…')
            self.assertEqual(page.evaluate('document.activeElement.id'), 'prompt')

            question.fill('Why does Blue Quarry need follow-up, and who owns it?')
            with page.expect_request(lambda r: r.url.endswith('/api/work') and r.method == 'POST') as sent:
                question.press('Control+Enter')
            body = sent.value.post_data_json
            self.assertEqual([s['id'] for s in body['sources']], ['selected-record'])
            self.assertEqual(body['sources'][0]['title'], 'L-402 · Blue Quarry')
            self.assertIn('Lead ID: L-402', body['sources'][0]['text'])
            self.assertEqual(body['history'], [])
            self.assertIsNone(body['previous'])
            self.assertTrue(body['prompt'].startswith('Regarding L-402 · Blue Quarry: Why does Blue Quarry need follow-up'))

            page.locator('#reply-scope:not([hidden])').wait_for(timeout=120000)
            page.locator('#stop[hidden]').wait_for(state='attached', timeout=120000)
            self.assertIn('L-402 · Blue Quarry', page.locator('#reply-scope').inner_text())
            self.assertTrue(page.locator('#reply-text').inner_text().strip())
            # The worklist is not replaced by the table that may come back with the sentence.
            self.assertEqual(rows.count(), 6)
            self.assertEqual(page.locator('#source-count').inner_text(), '2', 'the record text is not added as material')
            stored = page.evaluate("""() => {
              const key = Object.keys(localStorage).find(k => { try { return JSON.parse(localStorage.getItem(k)).records; } catch { return false; } });
              const data = JSON.parse(localStorage.getItem(key));
              return {revisions: data.records[0].revisions.length, replySources: data.session.reply.sources.length};
            }""")
            self.assertEqual(stored, {'revisions': 1, 'replySources': 0})

            # The scope was for that one question: the chip is gone and all material is used again.
            self.assertTrue(page.locator('#record-scope').is_hidden(), 'the scope ends with its answer')
            self.assertEqual(page.locator('#source-summary').inner_text(), '2 items attached')
            self.assertEqual(page.locator('#composer-hint').inner_text(), '⌘ / Ctrl + Enter to send')
            # The row's evidence stays open through the redraw, so the person can ask again; x returns to all material.
            page.get_by_role('button', name='Ask about this record').click()
            self.assertEqual(chip.inner_text().strip(), 'L-402 · Blue Quarry')
            page.locator('#record-scope-clear').click()
            self.assertEqual(page.locator('#source-summary').inner_text(), '2 items attached')
            self.assertEqual(page.locator('#composer-hint').inner_text(), '⌘ / Ctrl + Enter to send')
            browser.close()

    def test_staffing_edit_survives_reload(self):
        fixture = Path(__file__).resolve().parents[1] / 'docs/design-partners/trials-2026-12-03/staffing-request.txt'
        with sync_playwright() as driver:
            browser = driver.chromium.launch(channel='chrome')
            page = browser.new_page()
            page.goto('http://127.0.0.1:59560/')
            page.get_by_role('textbox', name='Your question').fill(fixture.read_text().strip())
            with page.expect_response(lambda r: r.url.endswith('/api/work'), timeout=90000) as reply:
                page.get_by_role('button', name='Ask', exact=True).click()
            answer = json.loads(reply.value.text().strip().splitlines()[-1])
            self.assertEqual(answer['type'], 'answer')
            formula = next(f for f in answer['object']['formulas'] if f['op']=='difference' and f['row']==1)
            left, right = [ref['field'] for ref in formula['refs']]
            def derived(row, field):
                label = f'Row {row}, {field}, derived value'
                return int(page.get_by_role('textbox', name=label, exact=True).input_value().replace(',','').replace('$',''))
            page.locator('#object-panel[data-open="true"]').wait_for()
            self.assertEqual([derived(4, f) for f in [left,right,formula['field']]], [60000,20000,40000])
            revised = page.get_by_role('textbox', name=f'Row 2, {right}', exact=True)
            revised.fill('$20000' if '$' in revised.input_value() else '20000')
            revised.press('Tab')
            self.assertEqual(derived(2,formula['field']),0)
            self.assertEqual(derived(4,formula['field']),20000)
            page.reload()
            self.assertEqual(derived(4,formula['field']),20000)
            browser.close()


if __name__ == '__main__':
    unittest.main()
