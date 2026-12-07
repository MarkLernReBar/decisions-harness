"""Runs against the local workspace using Chrome and the real model service."""
import csv
import io
import json
from pathlib import Path
import re
import unittest

from playwright.sync_api import sync_playwright

ORIGIN = 'http://127.0.0.1:59560'


def submit(page, action):
    with page.expect_response(lambda r:r.url.endswith('/api/work'), timeout=100000) as response:
        action()
    event = json.loads(response.value.text().strip().splitlines()[-1])
    if event['type'] != 'answer':
        raise AssertionError(event)
    page.locator('#stop').wait_for(state='hidden')
    return response.value.request.post_data_json, event


class FirstVisit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.page = self.browser.new_page(viewport={'width':1120,'height':800})
        self.addCleanup(self.page.close)
        self.page.goto(ORIGIN)
        self.page.locator('#first-use').wait_for()

    def test_sample_shift_reopen_and_start_real_work(self):
        page = self.page
        body, answer = submit(page, lambda:page.get_by_role('button',name='Model a delayed hire').click())
        self.assertEqual(page.locator('#stage-title').inner_text(), 'Ask about the example or start your own work')
        self.assertIsNone(body['previous'])
        self.assertEqual(len(body['sources']),1)
        self.assertEqual(body['history'],[])
        self.assertTrue(answer['object']['periodShift'])
        self.assertIn('HR', body['sources'][0]['text'])
        selector = page.get_by_label('Delay vs. signed plan')
        self.assertEqual(selector.input_value(),'1')
        gap = next(f['field'] for f in answer['object']['formulas'] if f['op']=='difference')
        total = page.get_by_role('textbox',name=f'Row 4, {gap}, derived value',exact=True)
        number = lambda: int(re.sub(r'[^0-9-]','',total.input_value()))
        self.assertEqual(number(),40000)
        page.get_by_role('button',name='Move one month later').click()
        self.assertEqual(selector.input_value(),'2')
        self.assertEqual(number(),60000)
        page.reload()
        self.assertEqual(selector.input_value(),'2')
        self.assertEqual(number(),60000)
        page.get_by_role('button',name='Save this object as a CSV file').click()
        with page.expect_download() as download:
            page.locator('#copy-dialog a[download]').click()
        data = Path(download.value.path()).read_text(encoding='utf-8-sig')
        rows = list(csv.DictReader(io.StringIO(data)))
        self.assertEqual(rows[-1]['Delay vs signed plan'], '2 months later')
        self.assertEqual(rows[-1]['Reporting period'], 'January–March')
        self.assertIn('HR', rows[-1]['Scenario notes'])
        self.assertIn('not actual bookings', rows[-1]['Scenario notes'])
        self.assertIn('60000', rows[-1].values())
        page.keyboard.press('Escape')
        page.locator('#prompt').fill('Try another fictional delay')
        page.get_by_role('button',name='Start my own work').click()
        self.assertEqual(page.locator('#object-panel').count(),0)
        self.assertEqual(page.locator('#stage-title').inner_text(), 'What are you working on?')
        self.assertFalse(page.locator('#sample-note').is_visible())
        self.assertEqual(page.locator('#prompt').input_value(),'')
        page.locator('#prompt').fill('What is a pipeline review?')
        sent,_=submit(page,lambda:page.locator('#ask').click())
        self.assertEqual([sent['sources'],sent['history'],sent['previous']],[[],[],None])
        page.locator('#library summary').click()
        self.assertIn('sample',page.locator('#library-list').inner_text().lower())

    def test_own_question_then_supply_the_missing_records(self):
        page=self.page
        request='Which of our deals slipped this week? Make me a handoff for the pipeline call.'
        page.locator('#prompt').fill(request)
        _, answer=submit(page,lambda:page.locator('#ask').click())
        self.assertTrue(answer['inputRequest'])
        self.assertIsNone(answer['object'])
        self.assertEqual(page.locator('#library-count').inner_text(),'0')
        page.reload()
        self.assertEqual(page.locator('#prompt').input_value(),request)
        page.get_by_role('button',name='Paste records for this request').click()
        page.locator('#paste').fill('Close-date history, week of 2026-11-30. DL-14 | Mica | owner Inez | prior close 2026-12-04 | current close 2026-12-18 | moved on 2026-12-02 | legal requested a new review. DL-15 | Cove | owner Lei | prior close 2026-12-11 | current close 2026-12-11 | no change. DL-16 | Flint | owner Cam | prior close 2026-12-17 | current close 2026-12-10 | moved earlier on 2026-12-01.')
        body, answer=submit(page,lambda:page.get_by_role('button',name='Add records and run').click())
        self.assertEqual(body['prompt'],request)
        self.assertIn('Mica',answer['text'])
        self.assertNotIn('Cove',answer['text'])
        self.assertNotIn('Flint',answer['text'])
        self.assertEqual(len(answer['object']['rows']),3)
        self.assertTrue(all(r['sources'] for r in answer['object']['rows']))

    def test_lead_priority_preserves_an_operator_correction_and_row_evidence(self):
        page = self.page
        _, first = submit(page, lambda: page.get_by_role('button', name='Triage inbound leads').click())
        obj = first['object']
        key = obj['fields'].index('Record')
        evergreen = next(i for i, row in enumerate(obj['rows']) if 'L-127' in row['cells'][key])
        owner = page.get_by_role('textbox', name=f'Row {evergreen + 1}, Owner', exact=True)
        owner.fill('Sam')
        owner.press('Tab')
        page.locator('#prompt').fill('Which of the two records needing attention should be worked first, and what in the packet justifies that order?')
        _, result = submit(page, lambda: page.get_by_role('button', name='Ask about example').click())
        self.assertIn('L-127', result['text'])
        self.assertIn('19 hours', result['text'])
        row = result['object']['rows'][0]
        self.assertIn('Sam', row['cells'])
        self.assertIn('Owner', row['editedFields'])
        self.assertIn('Confirm assignment', row['cells'])
        page.locator('button[data-evidence="0"]').first.click()
        self.assertIn('owner not assigned', page.locator('#row-evidence').inner_text())
        self.assertNotIn('L-118', page.locator('#row-evidence').inner_text())
        page.get_by_role('button',name='Save this object as a CSV file').click()
        with page.expect_download() as download:
            page.locator('#copy-dialog a[download]').click()
        with open(download.value.path(), encoding='utf-8-sig', newline='') as csv_file:
            exported = list(csv.DictReader(csv_file))
        row = next(r for r in exported if 'L-127' in r['Record'])
        self.assertEqual(row['Owner'], 'Sam')
        self.assertIn('Owner', row['Edited locally'])


    def test_plain_submit_and_new_material_leave_the_example(self):
        page = self.page
        submit(page, lambda: page.get_by_role('button',name='Triage inbound leads').click())
        page.locator('#prompt').fill('Which of our deals slipped this week?')
        sent, result = submit(page, lambda: page.get_by_role('button',name='Ask separately').click())
        self.assertEqual([sent['sources'], sent['history'], sent['previous']], [[], [], None])
        self.assertTrue(result['inputRequest'])
        page.locator('#library summary').click()
        page.locator('#library-list button').first.click()
        page.locator('#prompt').fill('Prepare a brief from my launch note.')
        page.locator('#paste-toggle').click()
        page.locator('#paste').fill('My launch note. Inez owns the pricing page rollout.')
        page.locator('#add-paste').click()
        self.assertFalse(page.locator('#sample-note').is_visible())
        sent, result = submit(page, lambda:page.locator('#ask').click())
        self.assertIsNone(sent['previous'])
        self.assertEqual(len(sent['sources']), 1)
        self.assertIn('Inez',sent['sources'][0]['text'])
        self.assertNotIn('Evergreen', str(sent))
        self.assertTrue(result.get('text'))

    def test_change_the_contact_rule_after_an_edit(self):
        page = self.page
        page.locator('#prompt').fill("Invented test rows, not real customers — I am checking the rule, not a real book. Rule: first meaningful contact is due within 12 hours of inbound. Rows: L-201 | Ashgrove | owner Kim | age 9h | no touch. L-202 | Bellweather | owner not assigned | age 14h | no touch. L-203 | Cinderpath | owner Kim | age 20h | contacted at hour 15. L-204 | Dunmore | owner Rae | age 3h | no touch; region missing. Which records need attention under that rule, and was the L-203 contact inside the window?")
        _, first = submit(page, lambda: page.locator('#ask').click())
        self.assertIn('L-203',first['text'])
        self.assertIn('Contact logged late',first['object']['rows'][2]['cells'])
        note=page.get_by_role('textbox',name='Row 4, Reason',exact=True)
        note.fill('Check the routing region before assignment.')
        note.press('Tab')
        page.reload()
        page.locator('#prompt').fill("Change the rule to 24 hours instead of 12 and revise this object: which rows are late now, and does the summary line still match the rows?")
        _, revised=submit(page, lambda:page.locator('#ask').click())
        self.assertIn('No confirmed late contacts under the 24-hour rule',revised['text'])
        rows=revised['object']['rows']
        self.assertNotIn('Contact logged late',str([r['cells'][2] for r in rows]))
        self.assertEqual('Contact logged in window',rows[2]['cells'][2])
        self.assertIn('Contact at hour 15 against a 24-hour window',rows[2]['cells'][3])
        self.assertIn('Check the routing region',rows[3]['cells'][-1])
        self.assertIn('Operator note',rows[3]['editedFields'])
        page.locator('button[data-evidence="2"]').first.click()
        self.assertIn('Your updated contact rule',page.locator('#row-evidence').inner_text())

    def test_attached_csv_preserves_the_real_rows(self):
        page = self.page
        rows = 'Ticket,Account,Owner\nT-318,Mallow,Inez\nT-427,Rye,Jo'
        page.locator('#file').set_input_files({'name': 'support-export.csv','mimeType':'text/csv','buffer':rows.encode()})
        page.locator('#source-summary').filter(has_text='1 item attached').wait_for()
        page.locator('#prompt').fill('Make a table showing each ticket, account and owner exactly as recorded in this export.')
        sent, answer = submit(page, lambda:page.locator('#ask').click())
        self.assertEqual(sent['sources'][0]['text'], rows)
        records = [r['cells'] for r in answer['object']['rows']]
        self.assertEqual(len(records), 2)
        self.assertTrue(any(all(v in row for v in ['T-318', 'Mallow', 'Inez']) for row in records), records)
        self.assertTrue(any(all(v in row for v in ['T-427', 'Rye', 'Jo']) for row in records), records)
        self.assertTrue(all(r['sources'] for r in answer['object']['rows']))
        self.assertIn('T-427', page.locator('#object-panel input').evaluate_all('es => es.map(e=>e.value).join(" ")'))

    def test_mobile_launch_brief_uses_its_sample(self):
        page=self.page
        page.set_viewport_size({'width':390,'height':844})
        self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'))
        body,answer=submit(page,lambda:page.get_by_role('button',name='Draft a launch brief').click())
        self.assertEqual(len(body['sources']),1)
        self.assertTrue(answer['object'] and answer['object']['rows'])
        facts=json.dumps(answer['object']['rows'])
        self.assertIn('Priya',facts)
        self.assertRegex(facts,r'21|Mar')
        page.locator('button[data-evidence="0"]').first.click()
        self.assertIn('fictional',page.locator('#row-evidence').inner_text().lower())


if __name__ == '__main__':
    unittest.main()
