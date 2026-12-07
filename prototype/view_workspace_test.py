"""Normal-entry workspace test for saved views.

Creates a sourced object from an attached CSV, asks for a board (or explorer) as a
plain-language follow-up, saves the layout, reloads, inspects the retained evidence,
and exports the object. It also asserts the follow-up request was view-only:

    sources: []                  no connector refresh, no retained material re-sent
    previous: <the saved object> the same fields and rows, without a viewSpec yet
    object.rows unchanged        the view added no row and regenerated none

Run against a freshly reloaded local workspace:

    python3 prototype/view_workspace_test.py
    VIEW_WORKSPACE_ORIGIN=http://127.0.0.1:59560 python3 prototype/view_workspace_test.py

Requires Playwright for Python and Google Chrome, and a running `live.mjs` that serves
`/view-object.mjs` (the browser imports it to classify the follow-up). Every fixture is
synthetic; no external service is contacted.
"""
import csv
import io
import json
import os
import re
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

ORIGIN = os.environ.get('VIEW_WORKSPACE_ORIGIN', 'http://127.0.0.1:59560').rstrip('/')

CSV_NAME = 'renewals-synthetic.csv'
CSV_TEXT = '\n'.join([
    'Account,Territory,Renewal_Status,Renewal_Window,Amount',
    'Zephyr-9,NE,At risk,Q1,12000',
    'Borealis,NE,On track,Q2,24000',
    'Cobalt,SW,At risk,Q1,9000',
    'Delta,SW,On track,Q3,31000',
    'Evergreen,NW,At risk,Q2,15000',
    'Fjord,NW,On track,Q4,18000',
]) + '\n'

CREATE_PROMPT = (
    'Make a table with one row per renewal from this file. '
    'Keep the Account, Territory, Renewal_Status, Renewal_Window and Amount columns exactly as they appear.'
)

ASHA_NAME = 'consumer-inventory-synthetic.csv'
ASHA_TEXT = '\n'.join([
    'Consumer,Reads,Owner,Evidence status,Open question before removal,Source',
    'Welcome flow,reads onboarding_code,CS Ops,recorded: reads the field,'
    '"Does CS Ops still need this read after retirement, and what would the welcome flow read instead?",'
    '"CS inventory, line 1"',
    'Billing export,contract_state,Finance Systems,recorded: does not read the field,'
    '"Does any billing-export query read onboarding_code outside the recorded contract_state read?",'
    '"CS inventory, line 2"',
    'Weekly rollout report,onboarding_code and launch_phase,Data,recorded: reads the field,'
    '"Which rollout-report columns depend on onboarding_code, and does Data accept losing them?",'
    '"CS inventory, line 3"',
    'Partner bridge,unknown - no mapping inspected,Integrations,not inspected,'
    '"Is there a mapping between onboarding_code and partner systems, and who can show it?",'
    '"CS inventory, line 4"',
]) + '\n'

MEMO_PROMPT = (
    'Make a table with one row per consumer from this file. Keep the Consumer, Reads, Owner, '
    'Evidence status, Open question before removal and Source columns exactly as they appear.'
)


def http_status(path):
    try:
        with urllib.request.urlopen(ORIGIN + path, timeout=5) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except OSError:
        return None


def numeric(text):
    cleaned = str(text).replace(',', '').replace('$', '').replace('%', '').strip()
    try:
        float(cleaned)
        return True
    except ValueError:
        return False


def choose_group_field(obj):
    """Pick a low-cardinality repeating, non-numeric field from the real object."""
    candidates = []
    rows = obj['rows']
    for index, field in enumerate(obj['fields']):
        values = []
        for row in rows:
            value = str(row['cells'][index]).strip() if index < len(row['cells']) else ''
            if value:
                values.append(value)
        distinct = set(values)
        if 2 <= len(distinct) <= 24 and len(distinct) < len(rows) and not all(numeric(v) for v in distinct):
            candidates.append((len(distinct), field))
    if not candidates:
        return None
    candidates.sort()
    return candidates[0][1]


class ViewWorkspace(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        # A clean context means "this browser" has no layout before the test starts.
        self.context = self.browser.new_context(viewport={'width': 1180, 'height': 900}, accept_downloads=True)
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.requests = []
        self.page.on('request', lambda request: self.requests.append(request.url))

    # Helpers ------------------------------------------------------------

    def require_server(self):
        status = http_status('/health')
        self.assertEqual(status, 200, ORIGIN + '/health is not ready')
        for path in ('/view-object.mjs', '/canvas-views.js', '/canvas-views.css'):
            self.assertEqual(
                http_status(path), 200,
                path + ' is not served. Reload live.mjs so the browser can classify view requests.',
            )

    def submit(self, action, timeout=180000):
        with self.page.expect_response(
            lambda response: response.url.endswith('/api/work'), timeout=timeout
        ) as response:
            action()
        self.page.locator('#stop').wait_for(state='hidden', timeout=timeout)
        events = []
        for line in response.value.text().splitlines():
            if line.strip():
                events.append(json.loads(line))
        answers = [event for event in events if event.get('type') == 'answer']
        if not answers:
            raise AssertionError('No answer event. Events: ' + json.dumps(events)[:4000])
        return response.value.request.post_data_json, events, answers[-1]

    def draw_follow_up(self, obj):
        field = choose_group_field(obj)
        if field:
            prompt = 'Group this by ' + field + ' as a board.'
            kind = 'board'
        else:
            prompt = 'Make an explorer for this data.'
            kind = 'explorer'
        self.page.get_by_role('textbox', name='Your question').fill(prompt)
        before = len(self.requests)
        body, events, answer = self.submit(
            lambda: self.page.get_by_role('button', name='Ask', exact=True).click()
        )
        return prompt, kind, body, events, answer, self.requests[before:]

    # Test ---------------------------------------------------------------

    def test_memo_and_checklist_use_every_field_and_keep_signoff_with_the_revision(self):
        self.require_server()
        page = self.page
        page.goto(ORIGIN, wait_until='domcontentloaded')

        page.locator('#file').set_input_files(files=[{
            'name': ASHA_NAME,
            'mimeType': 'text/csv',
            'buffer': ASHA_TEXT.encode('utf-8'),
        }])
        page.wait_for_function(
            "() => document.getElementById('source-count') && document.getElementById('source-count').textContent.trim() !== '0'"
        )
        page.get_by_role('textbox', name='Your question').fill(MEMO_PROMPT)
        _, create_events, created = self.submit(
            lambda: page.get_by_role('button', name='Ask', exact=True).click()
        )
        self.assertIn('object', created, json.dumps(create_events)[:4000])
        obj = created['object']
        self.assertEqual(len(obj['rows']), 4)
        fields = obj['fields']
        self.assertGreaterEqual(len(fields), 5)

        # An operator repair on the table must survive the memo and the CSV.
        edit_field = 'Source' if 'Source' in fields else fields[-1]
        edit_index = fields.index(edit_field)
        first_cell = str(obj['rows'][0]['cells'][edit_index])
        revised = first_cell + ' — reviewed'
        field_input = page.get_by_role('textbox', name='Row 1, ' + edit_field, exact=True)
        field_input.fill(revised)
        field_input.press('Tab')
        page.wait_for_timeout(500)
        obj['rows'][0]['cells'][edit_index] = revised
        if 'editedFields' not in obj['rows'][0]:
            obj['rows'][0]['editedFields'] = [edit_field]

        # 1. One-page review memo: every field and value, no invented conclusion.
        page.get_by_role('textbox', name='Your question').fill('Turn this into a one-page review memo.')
        memo_body, memo_events, memo = self.submit(
            lambda: page.get_by_role('button', name='Ask', exact=True).click()
        )
        self.assertEqual(memo_body['sources'], [])
        self.assertEqual(memo_body['previous']['fields'], obj['fields'])
        self.assertEqual(memo_body['previous']['rows'], obj['rows'])
        self.assertEqual(memo['object']['viewSpec']['kind'], 'document')
        memo_view = page.locator('.canvas-view[data-canvas-view="document"]')
        memo_view.wait_for()
        memo_text = memo_view.inner_text()
        self.assertNotIn('only one field', memo_text.lower())
        self.assertNotIn('confirmed safe', memo_text.lower())
        labels = memo_view.locator('.cv-field dt').all_text_contents()
        for field in fields:
            self.assertEqual(labels.count(field), 4, 'memo dropped ' + field)
        for row in obj['rows']:
            for cell in row['cells']:
                self.assertIn(cell, memo_text, 'memo dropped a value')
        self.assertIn(revised, memo_text)
        self.assertGreaterEqual(memo_view.locator('.cv-edited').count(), 1)
        self.assertIn('src-', memo_text)

        memo_view.get_by_role('button', name='Save this layout in this browser').click()
        memo_view.get_by_role('button', name='Forget this saved layout').wait_for()
        self.assertIn('Saved layout', memo_view.inner_text())

        page.reload(wait_until='domcontentloaded')
        page.locator('#object-panel[data-open="true"]').wait_for()
        memo_view = page.locator('.canvas-view[data-canvas-view="document"]')
        memo_view.wait_for()
        self.assertIn('Saved layout', memo_view.inner_text())
        self.assertIn(revised, memo_view.inner_text())
        self.assertIn('Welcome flow', memo_view.inner_text())

        # The CSV is unchanged by the memo: same fields, same cells, no view column.
        page.get_by_role('button', name='Save this object as a CSV file').click()
        dialog = page.get_by_role('dialog')
        memo_csv = dialog.get_by_role('textbox').input_value().lstrip('\ufeff')
        self.assertNotIn('viewSpec', memo_csv.splitlines()[0])
        self.assertNotIn('Signed off', memo_csv.splitlines()[0])
        reader = list(csv.reader(io.StringIO(memo_csv)))
        header = reader[0]
        self.assertEqual(header, obj['fields'] + ['Edited locally', 'Sources'])
        rows = list(csv.DictReader(io.StringIO(memo_csv)))
        self.assertEqual(rows[0][edit_field], revised)
        self.assertEqual(len(rows), 4)
        page.keyboard.press('Escape')

        # 2. Sign-off checklist: names stay named, every field stays visible, and the
        #    tick is stored on this revision only.
        page.get_by_role('textbox', name='Your question').fill('Make a sign-off checklist.')
        check_body, check_events, checklist = self.submit(
            lambda: page.get_by_role('button', name='Ask', exact=True).click()
        )
        self.assertEqual(check_body['sources'], [])
        self.assertEqual(check_body['previous']['viewSpec']['kind'], 'document')
        self.assertEqual(check_body['previous']['rows'], obj['rows'])
        self.assertEqual(checklist['object']['viewSpec']['kind'], 'checklist')
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        view.wait_for()
        boxes = view.locator('input[type="checkbox"]')
        self.assertEqual(boxes.count(), 4)
        labels = [boxes.nth(i).get_attribute('aria-label') for i in range(4)]
        for name in ['Welcome flow', 'Billing export', 'Weekly rollout report', 'Partner bridge']:
            self.assertTrue(any(name in label for label in labels), 'checklist dropped ' + name)
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '0 of 4 signed off')
        for field in fields:
            self.assertEqual(view.locator('.cv-field dt').all_text_contents().count(field), 4, field)

        boxes.nth(0).check()
        boxes.nth(2).check()
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '2 of 4 signed off')
        stored = page.evaluate("JSON.parse(localStorage.getItem('workspace.v1'))")
        revision = stored['records'][0]['revisions'][-1]
        self.assertEqual([check['row'] for check in revision['object']['viewState']['checks']], [0, 2])

        page.reload(wait_until='domcontentloaded')
        page.locator('#object-panel[data-open="true"]').wait_for()
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        view.wait_for()
        boxes = view.locator('input[type="checkbox"]')
        self.assertEqual([i for i in range(4) if boxes.nth(i).is_checked()], [0, 2])
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '2 of 4 signed off')
        self.assertIn('Welcome flow', view.inner_text())

        # Editing the signed row through the actual table must drop its tick.
        historical = page.evaluate(
            "JSON.parse(localStorage.getItem('workspace.v1')).records[0].revisions.slice(0, -1)"
        )
        edited_on_screen = page.get_by_role('textbox', name='Row 1, ' + edit_field, exact=True)
        final_value = edited_on_screen.input_value() + ' — final'
        edited_on_screen.fill(final_value)
        edited_on_screen.press('Tab')
        page.wait_for_timeout(700)
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        boxes = view.locator('input[type="checkbox"]')
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '1 of 4 signed off',
                         'editing the signed row must clear its approval')
        self.assertEqual([i for i in range(4) if boxes.nth(i).is_checked()], [2])
        self.assertFalse(boxes.nth(0).is_checked())
        stored_checks = page.evaluate(
            "JSON.parse(localStorage.getItem('workspace.v1')).records[0].revisions.at(-1).object.viewState.checks.map((check) => check.row)"
        )
        self.assertEqual(stored_checks, [2], 'the edit must prune the tick before it is persisted')

        # Reverting the text cannot bring the approval back.
        edited_on_screen.fill(revised)
        edited_on_screen.press('Tab')
        page.wait_for_timeout(700)
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        boxes = view.locator('input[type="checkbox"]')
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '1 of 4 signed off',
                         'reverting the edit must not restore approval')
        self.assertEqual([i for i in range(4) if boxes.nth(i).is_checked()], [2])
        stored_checks = page.evaluate(
            "JSON.parse(localStorage.getItem('workspace.v1')).records[0].revisions.at(-1).object.viewState.checks.map((check) => check.row)"
        )
        self.assertEqual(stored_checks, [2])

        page.reload(wait_until='domcontentloaded')
        page.locator('#object-panel[data-open="true"]').wait_for()
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        view.wait_for()
        boxes = view.locator('input[type="checkbox"]')
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '1 of 4 signed off')
        self.assertEqual([i for i in range(4) if boxes.nth(i).is_checked()], [2])

        # Earlier revisions are untouched and open read-only.
        after_historical = page.evaluate(
            "JSON.parse(localStorage.getItem('workspace.v1')).records[0].revisions.slice(0, -1)"
        )
        self.assertEqual(after_historical, historical, 'an earlier revision changed')
        revision_select = page.locator('select.rev-select')
        revision_select.select_option('1')
        page.wait_for_timeout(300)
        panel = page.locator('#object-panel')
        self.assertIn('Earlier revision', panel.inner_text())
        self.assertEqual(
            page.get_by_role('textbox', name='Row 1, ' + edit_field, exact=True).input_value(),
            revised,
            'the historical revision kept the value from before the final edit',
        )
        page.locator('select.rev-select').select_option('2')
        page.wait_for_timeout(300)
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '1 of 4 signed off')

        # The checklist's sign-off is not a CSV column, and the edited cell is exported.
        page.get_by_role('button', name='Save this object as a CSV file').click()
        dialog = page.get_by_role('dialog')
        checklist_csv = dialog.get_by_role('textbox').input_value().lstrip('\ufeff')
        self.assertNotIn('Signed off', checklist_csv.splitlines()[0])
        self.assertNotIn('viewState', checklist_csv.splitlines()[0])
        checklist_rows = list(csv.DictReader(io.StringIO(checklist_csv)))
        self.assertEqual(checklist_rows[0][edit_field], revised)
        self.assertEqual(list(csv.reader(io.StringIO(checklist_csv)))[0], reader[0])
        page.keyboard.press('Escape')
        self.assertEqual(self.errors, [], 'the page reported a script error')
        print('verified memo + checklist | sources on follow-ups: [] | rows:', len(obj['rows']),
              '| sign-offs before edit: [0, 2], after edit: [2]')

    def test_sourced_object_board_save_reload_inspect_export(self):
        self.require_server()
        page = self.page
        page.goto(ORIGIN, wait_until='domcontentloaded')

        # 1. Normal entry: attach material, then ask for an object.
        page.locator('#file').set_input_files(files=[{
            'name': CSV_NAME,
            'mimeType': 'text/csv',
            'buffer': CSV_TEXT.encode('utf-8'),
        }])
        page.wait_for_function(
            "() => document.getElementById('source-count') && document.getElementById('source-count').textContent.trim() !== '0'"
        )
        page.get_by_role('textbox', name='Your question').fill(CREATE_PROMPT)
        create_body, create_events, created = self.submit(
            lambda: page.get_by_role('button', name='Ask', exact=True).click()
        )
        self.assertIsNone(create_body['previous'], 'a first request must not carry a previous object')
        self.assertTrue(create_body['sources'], 'the attached CSV did not reach the request')
        self.assertIn('object', created)
        obj = created['object']
        self.assertTrue(obj and obj.get('rows'), 'no sourced object was created. Events: '
                        + json.dumps(create_events)[:4000])

        page.locator('#object-panel[data-open="true"]').wait_for()
        first_value = str(obj['rows'][0]['cells'][0])
        first_field = obj['fields'][0]
        self.assertEqual(
            page.get_by_role('textbox', name='Row 1, ' + first_field, exact=True).input_value(),
            first_value,
        )

        # 2. Follow-up turns the same saved object into a view. The browser must
        #    recognise a view-only request and stop re-sending retained material.
        prompt, kind, view_body, view_events, viewed, follow_requests = self.draw_follow_up(obj)
        self.assertEqual(view_body['sources'], [],
                         'a view-only follow-up re-sent material or refreshed connectors')
        self.assertIsNone(view_body['previous'].get('viewSpec'),
                          'the first view must not overwrite an existing spec')
        self.assertEqual(view_body['previous']['fields'], obj['fields'])
        self.assertEqual(view_body['previous']['rows'], obj['rows'])
        self.assertEqual(viewed['object']['fields'], obj['fields'])
        self.assertEqual(viewed['object']['rows'], obj['rows'])
        self.assertEqual(viewed['object']['viewSpec']['kind'], kind)
        self.assertFalse(
            [url for url in follow_requests if '/api/canvas/' in url],
            'a view-only follow-up called the library/connector endpoints: ' + repr(follow_requests),
        )

        view = page.locator('.canvas-view[data-canvas-view="' + kind + '"]')
        view.wait_for()
        if kind == 'board':
            self.assertIn('Board by ' + viewed['object']['viewSpec']['groupBy'], view.inner_text())
            lane_counts = view.locator('.cv-count').all_inner_texts()
            self.assertEqual(len(lane_counts), len(set(
                row['cells'][obj['fields'].index(viewed['object']['viewSpec']['groupBy'])]
                for row in obj['rows']
            )))
        else:
            self.assertIn('Explorer', view.inner_text())
            self.assertEqual(view.locator('.cv-table tbody tr').count(), len(obj['rows']))
            self.assertEqual(view.locator('.cv-status').inner_text(), str(len(obj['rows'])) + ' of '
                             + str(len(obj['rows'])) + ' rows')
        # The original table is still present below the view, with every row.
        self.assertEqual(
            page.get_by_role('textbox', name='Row 1, ' + first_field, exact=True).input_value(),
            first_value,
        )

        # 3. Save the layout for this browser.
        view.get_by_role('button', name='Save this layout in this browser').click()
        view.get_by_role('button', name='Forget this saved layout').wait_for()
        self.assertIn('Saved layout', view.inner_text())
        self.assertIn('Applied from this browser', view.inner_text())
        prefs_raw = page.evaluate("localStorage.getItem('canvas-views.preferences.v1')")
        prefs = json.loads(prefs_raw)
        self.assertEqual(prefs['version'], 1)
        self.assertEqual(len(prefs['items']), 1)
        self.assertEqual(prefs['items'][0]['spec']['kind'], kind)
        self.assertNotIn('Zephyr-9', prefs_raw, 'a cell value must never be stored in a layout preference')
        self.assertNotIn('editedFields', prefs_raw)

        # 4. The follow-up added a revision with the spec; the earlier revision is intact.
        stored = page.evaluate("JSON.parse(localStorage.getItem('workspace.v1'))")
        revisions = stored['records'][0]['revisions']
        self.assertGreaterEqual(len(revisions), 2)
        self.assertNotIn('viewSpec', revisions[0]['object'],
                         'the view mutated the saved prior revision')
        self.assertEqual(revisions[-1]['object']['viewSpec']['kind'], kind)

        # 5. Reload: the view, its attribution, the rows and the evidence come back.
        page.reload(wait_until='domcontentloaded')
        page.locator('#object-panel[data-open="true"]').wait_for()
        view = page.locator('.canvas-view[data-canvas-view="' + kind + '"]')
        view.wait_for()
        self.assertIn('Saved layout', view.inner_text())
        self.assertIn('Applied from this browser', view.inner_text())
        self.assertEqual(
            page.get_by_role('textbox', name='Row 1, ' + first_field, exact=True).input_value(),
            first_value,
        )

        page.locator('#object-panel [data-evidence="0"]').click()
        page.locator('#row-evidence').wait_for()
        evidence = page.locator('#row-evidence').inner_text()
        self.assertNotIn('No source', evidence, 'row evidence disappeared after the layout was saved')
        self.assertIn('Zephyr-9', evidence, 'the attached record did not survive reload')

        # 6. Export after reload: the same fields and cells, with no view metadata column.
        page.get_by_role('button', name='Save this object as a CSV file').click()
        dialog = page.get_by_role('dialog')
        text = dialog.get_by_role('textbox').input_value().lstrip('\ufeff')
        self.assertNotIn('viewSpec', text.splitlines()[0])
        reader = list(csv.reader(io.StringIO(text)))
        header = reader[0]
        has_edits = any(len(row.get('editedFields') or []) for row in obj['rows'])
        expected_header = obj['fields'] + (['Edited locally'] if has_edits else []) + ['Sources']
        self.assertEqual(header, expected_header, 'the export added or lost a column')
        exported = list(csv.DictReader(io.StringIO(text)))
        self.assertEqual(len(exported), len(obj['rows']))
        for csv_row, object_row in zip(exported, obj['rows']):
            for index, field in enumerate(obj['fields']):
                self.assertEqual(csv_row[field], object_row['cells'][index],
                                 'exported value changed for ' + field)

        with page.expect_download() as download:
            dialog.get_by_role('link').click()
        downloaded = Path(download.value.path()).read_text(encoding='utf-8-sig')
        self.assertEqual(list(csv.reader(io.StringIO(downloaded))), reader,
                         'the downloaded CSV differs from the on-screen export')
        page.keyboard.press('Escape')

        self.assertEqual(self.errors, [], 'the page reported a script error')

        # A short, visible record of what was exercised.
        print('verified:', kind, 'by', viewed['object']['viewSpec'].get('groupBy', '') or 'filters',
              '| sources on follow-up:', view_body['sources'], '| rows:', len(obj['rows']),
              '| saved layout:', prefs['items'][0]['spec'])


if __name__ == '__main__':
    unittest.main(verbosity=2)