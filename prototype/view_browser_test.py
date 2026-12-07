"""Browser checks for saved-object views.

Runs the real renderer in Chrome against synthetic objects. No workspace service and no
model are needed: the test serves the prototype directory from an ephemeral local port so
localStorage has a real origin, injects canvas-views.css/js, and mounts objects directly.

    python3 prototype/view_browser_test.py

Requires Playwright for Python and Google Chrome (the same setup as
workspace_browser_test.py). Every fixture is synthetic.
"""
import functools
import http.server
import json
import threading
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

PROTOTYPE = Path(__file__).resolve().parent
CANVAS_JS = PROTOTYPE / 'canvas-views.js'
CANVAS_CSS = PROTOTYPE / 'canvas-views.css'
WORKSPACE_CSS = PROTOTYPE / 'workspace.css'
SDK_JS = PROTOTYPE / 'sdk.js'


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start_server():
    handler = functools.partial(QuietHandler, directory=str(PROTOTYPE))
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, server.server_address[1]


class CanvasViews(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server, port = start_server()
        cls.origin = 'http://127.0.0.1:' + str(port)
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()
        cls.server.shutdown()

    def setUp(self):
        self.page = self.browser.new_page(viewport={'width': 1120, 'height': 900})
        self.errors = []
        self.page.on('pageerror', lambda error: self.errors.append(str(error)))
        self.addCleanup(self.page.close)
        self.page.goto(self.origin + '/workspace.css', wait_until='domcontentloaded')
        self.page.evaluate('localStorage.clear()')
        self.install()
        self.page.evaluate("document.body.innerHTML = '<main id=\"host\"></main>'")

    def install(self):
        page = self.page
        page.add_style_tag(path=str(WORKSPACE_CSS))
        page.add_style_tag(path=str(CANVAS_CSS))
        page.add_script_tag(path=str(CANVAS_JS))

    def mount(self, obj, state_host=False, read_only=False):
        return self.page.evaluate(
            """({obj, makeHost, readOnly}) => {
                const host = document.getElementById('host');
                host.replaceChildren();
                window.__object = obj;
                let options = {readOnly};
                if (makeHost) {
                    window.__stateHost = JSON.parse(JSON.stringify(obj));
                    delete window.__stateHost.viewState;
                    window.__changes = [];
                    options = {
                        stateHost: window.__stateHost,
                        readOnly,
                        onChange: (value) => window.__changes.push(JSON.parse(JSON.stringify(value.viewState || null)))
                    };
                }
                const node = window.CanvasViews.render(obj, options);
                if (node) host.append(node);
                return Boolean(node);
            }""",
            {'obj': obj, 'makeHost': state_host, 'readOnly': read_only},
        )

    def rerender_state(self):
        return self.page.evaluate(
            """() => {
                const host = document.getElementById('host');
                host.replaceChildren();
                const node = window.CanvasViews.render(window.__object, {
                    stateHost: window.__stateHost,
                    onChange: (value) => window.__changes.push(JSON.parse(JSON.stringify(value.viewState || null)))
                });
                if (node) host.append(node);
                return Boolean(node);
            }"""
        )

    def remount(self, obj, read_only=False):
        return self.page.evaluate(
            """({obj, readOnly}) => {
                const host = document.getElementById('host');
                host.replaceChildren();
                const node = window.CanvasViews.render(obj, {
                    stateHost: window.__stateHost,
                    readOnly,
                    onChange: (value) => window.__changes.push(JSON.parse(JSON.stringify(value.viewState || null)))
                });
                if (node) host.append(node);
                return Boolean(node);
            }""",
            {'obj': obj, 'readOnly': read_only},
        )

    # Fixtures -----------------------------------------------------------

    @staticmethod
    def board_object():
        return {
            'title': 'Renewal review',
            'kind': 'review',
            'fields': ['Territory_Code', 'Renewal_Status', 'Renewal_Window', 'Note'],
            'columns': [
                {'field': 'Territory_Code', 'kind': 'sourced'},
                {'field': 'Renewal_Status', 'kind': 'sourced'},
                {'field': 'Renewal_Window', 'kind': 'sourced'},
                {'field': 'Note', 'kind': 'narrative'},
            ],
            'rows': [
                {'cells': ['NE', 'At risk', 'Q1', 'call scheduled'], 'sources': ['s1']},
                {'cells': ['NE', 'On track', 'Q2', '<img src=x onerror="window.__pwned=1">'], 'sources': ['s1']},
                {'cells': ['SW', 'At risk', 'Q1', 'waiting on legal'], 'sources': ['s2'],
                 'editedFields': ['Renewal_Status']},
                {'cells': ['SW', 'On track', 'Q3', ''], 'sources': ['s2']},
                {'cells': ['NW', 'At risk', 'Q2', 'exec sponsor changed'], 'sources': ['s1']},
                {'cells': ['', '', 'Q4', 'unassigned'], 'sources': ['s2']},
            ],
            'viewSpec': {'version': 1, 'kind': 'board', 'groupBy': 'Renewal_Status'},
        }

    @staticmethod
    def chart_object():
        rows = []
        for i in range(30):
            rows.append({'cells': ['Row ' + str(i), 'S' + str(i % 26), str(i)], 'sources': ['s1']})
        return {
            'title': 'Volume',
            'kind': 'review',
            'fields': ['Ref', 'Stage', 'Amount'],
            'columns': [
                {'field': 'Ref', 'kind': 'sourced'},
                {'field': 'Stage', 'kind': 'sourced'},
                {'field': 'Amount', 'kind': 'sourced'},
            ],
            'rows': rows,
            'viewSpec': {'version': 1, 'kind': 'chart', 'groupBy': 'Stage'},
        }

    @staticmethod
    def explorer_object():
        return {
            'title': 'Book of work',
            'kind': 'review',
            'fields': ['Account', 'Territory_Code', 'Renewal_Status', 'Renewal_Window', 'Owner'],
            'columns': [
                {'field': 'Account', 'kind': 'sourced'},
                {'field': 'Territory_Code', 'kind': 'sourced'},
                {'field': 'Renewal_Status', 'kind': 'sourced'},
                {'field': 'Renewal_Window', 'kind': 'sourced'},
                {'field': 'Owner', 'kind': 'sourced'},
            ],
            'rows': [
                {'cells': ['Acme', 'NE', 'At risk', 'Q1', 'Dana'], 'sources': ['s1']},
                {'cells': ['Borealis', 'NE', 'On track', 'Q2', 'Sam'], 'sources': ['s1']},
                {'cells': ['Cobalt', 'SW', 'At risk', 'Q1', 'Dana'], 'sources': ['s2'],
                 'editedFields': ['Renewal_Window']},
                {'cells': ['Delta', 'SW', 'On track', 'Q3', 'Priya'], 'sources': ['s2']},
                {'cells': ['Evergreen', 'NW', 'At risk', 'Q2', 'Sam'], 'sources': ['s1']},
                {'cells': ['Fjord', 'NW', 'On track', 'Q4', 'Dana'], 'sources': ['s2']},
            ],
            'viewSpec': {
                'version': 1,
                'kind': 'explorer',
                'columns': ['Account', 'Territory_Code', 'Renewal_Status', 'Renewal_Window'],
                'facets': ['Renewal_Status', 'Territory_Code'],
            },
        }

    @staticmethod
    def review_object(kind):
        return {
            'title': 'Consumer inventory',
            'kind': 'review',
            'fields': ['Consumer', 'Reads', 'Owner', 'Evidence status',
                       'Open question before removal', 'Source'],
            'columns': [
                {'field': 'Consumer', 'kind': 'sourced'},
                {'field': 'Reads', 'kind': 'sourced'},
                {'field': 'Owner', 'kind': 'sourced'},
                {'field': 'Evidence status', 'kind': 'sourced'},
                {'field': 'Open question before removal', 'kind': 'narrative'},
                {'field': 'Source', 'kind': 'sourced'},
            ],
            'rows': [
                {'cells': ['Welcome flow', 'reads onboarding_code', 'CS Ops', 'recorded: reads the field',
                           'Does CS Ops still need this read after retirement, and what would the welcome flow read instead?',
                           'CS inventory, line 1'],
                 'sources': ['src-7876ee97'], 'editedFields': ['Open question before removal', 'Source']},
                {'cells': ['Billing export', 'contract_state', 'Finance Systems', 'recorded: does not read the field',
                           'Does any billing-export query read onboarding_code outside the recorded contract_state read?',
                           'CS inventory, line 2'],
                 'sources': ['src-7876ee97']},
                {'cells': ['Weekly rollout report', 'onboarding_code and launch_phase', 'Data', 'recorded: reads the field',
                           'Which rollout-report columns depend on onboarding_code, and does Data accept losing them?',
                           'CS inventory, line 3'],
                 'sources': ['src-7876ee97']},
                {'cells': ['Partner bridge', 'unknown - no mapping inspected', 'Integrations', 'not inspected',
                           'Is there a mapping between onboarding_code and partner systems, and who can show it?',
                           'CS inventory, line 4'],
                 'sources': ['src-7876ee97'],
                 'editedFields': ['Reads', 'Open question before removal', 'Source']},
            ],
            'viewSpec': {'version': 1, 'kind': kind},
        }

    # Tests --------------------------------------------------------------

    def test_board_groups_rows_keeps_counts_and_does_not_execute_cell_text(self):
        page = self.page
        self.assertTrue(self.mount(self.board_object()))
        view = page.locator('.canvas-view[data-canvas-view="board"]')
        self.assertEqual(view.get_attribute('role'), 'region')
        title = view.locator('h3')
        self.assertEqual(title.inner_text(), 'Board by Renewal_Status')
        self.assertEqual(title.get_attribute('id'), view.get_attribute('aria-labelledby'))

        lanes = view.locator('.cv-lane')
        self.assertEqual(lanes.count(), 3)
        headings = [text.strip() for text in lanes.locator('h4').all_inner_texts()]
        self.assertEqual(headings, ['At risk', 'On track', '(blank)'])
        counts = [text.strip() for text in lanes.locator('.cv-count').all_inner_texts()]
        self.assertEqual(counts, ['3 rows', '2 rows', '1 row'])
        self.assertEqual(view.locator('.cv-card').count(), 6)
        self.assertIn('Row 3', view.inner_text())
        self.assertEqual(page.evaluate('window.__pwned'), None)
        self.assertEqual(view.locator('img').count(), 0)
        self.assertIn('<img src=x', view.inner_text())
        # The object is only read.
        self.assertEqual(len(page.evaluate('window.__object.rows')), 6)
        self.assertEqual(page.evaluate('window.__object.rows[2].cells[0]'), 'SW')
        # Every action is an SDK-compatible ui-button with an accessible name.
        self.assertGreaterEqual(view.locator('ui-button > button').count(), 1)
        self.assertTrue(view.get_by_role('button', name='Save this layout in this browser').count() == 1)

    def test_chart_caps_categories_into_other_and_preserves_the_total(self):
        page = self.page
        self.assertTrue(self.mount(self.chart_object()))
        view = page.locator('.canvas-view[data-canvas-view="chart"]')
        self.assertEqual(view.locator('h3').inner_text(), 'Count of rows by Stage')
        bars = view.locator('.cv-bar-row')
        self.assertEqual(bars.count(), 24)
        counts = [int(text) for text in view.locator('.cv-bar-count').all_inner_texts()]
        self.assertEqual(sum(counts), 30)
        self.assertIn('Other (3 values)', view.inner_text())
        self.assertIn('Top 23 categories', view.inner_text())
        widths = page.evaluate(
            "[...document.querySelectorAll('.cv-bar')].map((bar) => parseFloat(bar.style.width))"
        )
        self.assertTrue(all(0 <= width <= 100 for width in widths))
        self.assertEqual(page.evaluate('window.__object.rows.length'), 30)

    def test_explorer_filters_without_changing_the_object(self):
        page = self.page
        obj = self.explorer_object()
        before = json.dumps(obj['rows'], sort_keys=True)
        self.assertTrue(self.mount(obj))
        view = page.locator('.canvas-view[data-canvas-view="explorer"]')
        self.assertEqual(view.locator('.cv-table tbody tr').count(), 6)
        self.assertEqual(view.locator('.cv-status').inner_text(), '6 of 6 rows')

        status = view.get_by_role('combobox', name='Filter by Renewal_Status')
        status.select_option(label='At risk (3)')
        self.assertEqual(view.locator('.cv-table tbody tr').count(), 3)
        self.assertEqual(view.locator('.cv-status').inner_text(), '3 of 6 rows')
        self.assertIn('edited', view.locator('.cv-table tbody').inner_text())

        territory = view.get_by_role('combobox', name='Filter by Territory_Code')
        territory.select_option(label='NE (2)')
        self.assertEqual(view.locator('.cv-table tbody tr').count(), 1)
        self.assertIn('Acme', view.locator('.cv-table tbody').inner_text())

        view.get_by_role('button', name='Clear all filters in this explorer').click()
        self.assertEqual(view.locator('.cv-table tbody tr').count(), 6)
        self.assertEqual(view.locator('.cv-status').inner_text(), '6 of 6 rows')
        self.assertEqual(json.dumps(page.evaluate('window.__object.rows'), sort_keys=True), before)

    def test_invalid_or_absent_spec_returns_null(self):
        node = self.page.evaluate(
            """() => {
                const base = {
                    title: 'x', kind: 'review', fields: ['A'],
                    rows: [{cells: ['1'], sources: []}]
                };
                return [
                    window.CanvasViews.render({...base, viewSpec: {version: 1, kind: 'board', groupBy: 'Missing'}}),
                    window.CanvasViews.render(base),
                    window.CanvasViews.render({...base, fields: [], viewSpec: {version: 1, kind: 'chart', groupBy: 'A'}})
                ].map((value) => value === null);
            }"""
        )
        self.assertEqual(node, [True, True, True])

    def test_saved_layout_survives_reload_and_shows_attribution_and_forget(self):
        page = self.page
        self.assertTrue(self.mount(self.board_object()))
        view = page.locator('.canvas-view')
        self.assertNotIn('Saved layout', view.inner_text())

        view.get_by_role('button', name='Save this layout in this browser').click()
        self.assertIn('Saved layout', view.inner_text())
        self.assertIn('Applied from this browser', view.inner_text())
        stored = page.evaluate("JSON.parse(localStorage.getItem('canvas-views.preferences.v1'))")
        self.assertEqual(stored['version'], 1)
        self.assertEqual(len(stored['items']), 1)
        self.assertEqual(stored['items'][0]['spec']['groupBy'], 'Renewal_Status')

        compatible = self.board_object()
        compatible.pop('viewSpec')
        compatible['fields'] = compatible['fields'] + ['Owner']
        compatible['columns'] = compatible['columns'] + [{'field': 'Owner', 'kind': 'sourced'}]
        for row in compatible['rows']:
            row['cells'] = row['cells'] + ['Dana']
        self.assertEqual(
            page.evaluate('(obj) => window.CanvasViews.preferred(obj)', compatible),
            {'version': 1, 'kind': 'board', 'groupBy': 'Renewal_Status'},
        )

        page.reload(wait_until='domcontentloaded')
        self.install()
        page.evaluate("document.body.innerHTML = '<main id=\"host\"></main>'")
        self.assertEqual(
            page.evaluate('(obj) => Boolean(window.CanvasViews.preferred(obj))', compatible),
            True,
        )
        compatible['viewSpec'] = page.evaluate(
            '(obj) => window.CanvasViews.preferred(obj)', compatible
        )
        self.assertTrue(self.mount(compatible))
        view = page.locator('.canvas-view')
        self.assertIn('Saved layout', view.inner_text())
        view.get_by_role('button', name='Forget this saved layout').click()
        self.assertNotIn('Saved layout', view.inner_text())
        self.assertEqual(
            page.evaluate('(obj) => window.CanvasViews.preferred(obj)', compatible),
            None,
        )

    def test_checklist_anchor_drops_on_content_change_reorder_and_shrink(self):
        page = self.page
        obj = self.review_object('checklist')
        self.assertTrue(self.mount(obj, state_host=True))
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        boxes = view.locator('input[type="checkbox"]')
        boxes.nth(0).check()
        boxes.nth(3).check()
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '2 of 4 signed off')

        # Editing the signed row through its cells prunes only that tick before save.
        page.evaluate("""() => {
            window.__originalFirst = window.__stateHost.rows[0].cells[0];
            window.__stateHost.rows[0].cells[0] = window.__originalFirst + ' (edited)';
            window.__object.rows[0].cells[0] = window.__originalFirst + ' (edited)';
            window.__stateHost.rows[0].editedFields = ['Consumer'];
            window.__prunedOnEdit = window.CanvasViews.reconcileInPlace(window.__stateHost);
            window.__checksOnEdit = window.__stateHost.viewState.checks.map((check) => check.row);
        }""")
        self.assertEqual(page.evaluate('window.__prunedOnEdit'), True)
        self.assertEqual(page.evaluate('window.__checksOnEdit'), [3])
        # Reverting the text later cannot restore the tick.
        page.evaluate("""() => {
            window.__stateHost.rows[0].cells[0] = window.__originalFirst;
            window.__object.rows[0].cells[0] = window.__originalFirst;
            window.__prunedOnRevert = window.CanvasViews.reconcileInPlace(window.__stateHost);
            window.__checksOnRevert = window.__stateHost.viewState.checks.map((check) => check.row);
        }""")
        self.assertEqual(page.evaluate('window.__prunedOnRevert'), False)
        self.assertEqual(page.evaluate('window.__checksOnRevert'), [3])
        self.assertTrue(self.rerender_state())
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        boxes = view.locator('input[type="checkbox"]')
        self.assertEqual([i for i in range(4) if boxes.nth(i).is_checked()], [3])
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '1 of 4 signed off')

        # A legacy index-only tick is never treated as approval.
        page.evaluate("""() => {
            window.__stateHost.viewState = {version: 1, checks: [{row: 1, at: '2026-12-04T10:00:00.000Z'}]};
        }""")
        self.assertTrue(self.rerender_state())
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        self.assertEqual([i for i in range(4) if view.locator('input[type="checkbox"]').nth(i).is_checked()], [])

        # Reordering rows does not move the tick to the new occupant.
        page.evaluate("""() => {
            const host = window.__stateHost;
            host.viewState = {version: 1, checks: [{
                row: 0, at: '2026-12-04T10:00:00.000Z',
                anchor: window.CanvasViews.anchor(host, host.rows[0])
            }]};
            [host.rows[0], host.rows[1]] = [host.rows[1], host.rows[0]];
            [window.__object.rows[0], window.__object.rows[1]] = [window.__object.rows[1], window.__object.rows[0]];
        }""")
        self.assertTrue(self.rerender_state())
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        self.assertEqual([i for i in range(4) if view.locator('input[type="checkbox"]').nth(i).is_checked()], [])

        # Shrinking the table drops the removed row's tick without throwing.
        self.assertTrue(self.mount(obj, state_host=True))
        page.evaluate("""() => {
            const host = window.__stateHost;
            host.viewState = {version: 1, checks: [{
                row: 1, at: '2026-12-04T10:00:00.000Z',
                anchor: window.CanvasViews.anchor(host, host.rows[1])
            }]};
            host.rows = host.rows.slice(0, 1);
            window.__object.rows = window.__object.rows.slice(0, 1);
        }""")
        self.assertTrue(self.rerender_state())
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        self.assertEqual(view.locator('input[type="checkbox"]').count(), 1)
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '0 of 1 signed off')
        self.assertEqual(self.errors, [])

    def test_controls_are_readable_by_the_bundled_sdk_bridge(self):
        page = self.page
        page.add_script_tag(path=str(SDK_JS))
        page.wait_for_function('window.workspaceBridge && typeof window.workspaceBridge.snapshot === "function"')
        self.assertTrue(self.mount(self.board_object()))
        snapshot = page.evaluate('window.workspaceBridge.snapshot()')
        labels = [entry.get('label', '') for entry in snapshot]
        self.assertTrue(
            any('Save this layout' in label for label in labels),
            'the SDK bridge lists the view action: ' + repr(labels),
        )

    def test_document_memo_uses_every_field_and_preserves_edits_and_sources(self):
        page = self.page
        obj = self.review_object('document')
        before = json.dumps(obj, sort_keys=True)
        self.assertTrue(self.mount(obj))
        view = page.locator('.canvas-view[data-canvas-view="document"]')
        self.assertEqual(view.locator('h3').inner_text(), 'Review memo')
        text = view.inner_text()
        self.assertNotIn('only one field', text.lower())
        self.assertNotIn('confirmed safe', text.lower())
        self.assertNotIn('safe to drop', text.lower())

        labels = view.locator('.cv-field dt').all_text_contents()
        self.assertEqual(labels.count('Consumer'), 4)
        for field in obj['fields']:
            self.assertEqual(labels.count(field), 4, field)
        for row in obj['rows']:
            for cell in row['cells']:
                self.assertIn(cell, text, 'memo dropped a value')
        self.assertEqual(view.locator('.cv-edited').count(), 5)
        self.assertIn('src-7876ee97', text)
        self.assertIn('RECORD 4', text.upper())
        self.assertEqual(page.evaluate('window.__object.rows'), obj['rows'])
        self.assertEqual(json.dumps(page.evaluate('window.__object'), sort_keys=True), before)

    def test_checklist_signoff_is_per_row_state_on_the_revision(self):
        page = self.page
        obj = self.review_object('checklist')
        before_rows = json.dumps(obj['rows'], sort_keys=True)
        self.assertTrue(self.mount(obj, state_host=True))
        view = page.locator('.canvas-view[data-canvas-view="checklist"]')
        self.assertEqual(view.locator('h3').inner_text(), 'Sign-off checklist')
        boxes = view.locator('input[type="checkbox"]')
        self.assertEqual(boxes.count(), 4)
        labels = [boxes.nth(i).get_attribute('aria-label') for i in range(4)]
        for name in ['Welcome flow', 'Billing export', 'Weekly rollout report', 'Partner bridge']:
            self.assertTrue(any(name in label for label in labels), name)
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '0 of 4 signed off')
        self.assertEqual(view.locator('.cv-field dt').count(), 24)

        boxes.nth(0).check()
        boxes.nth(3).check()
        self.assertEqual(view.locator('.cv-check-count').inner_text(), '2 of 4 signed off')
        state = page.evaluate('window.__stateHost.viewState')
        self.assertEqual([check['row'] for check in state['checks']], [0, 3])
        self.assertEqual(page.evaluate('window.__changes.length'), 2)
        self.assertIsNone(page.evaluate('window.__object.viewState'),
                          'sign-off state belongs on the revision, not on the displayed object')
        self.assertEqual(json.dumps(page.evaluate('window.__object.rows'), sort_keys=True), before_rows)

        # Re-render from the same revision object: the ticks come back.
        self.assertTrue(self.remount(obj))
        boxes = page.locator('.canvas-view input[type="checkbox"]')
        self.assertEqual(sum(1 for i in range(4) if boxes.nth(i).is_checked()), 2)

        # An earlier revision is read only.
        self.assertTrue(self.remount(obj, read_only=True))
        boxes = page.locator('.canvas-view input[type="checkbox"]')
        self.assertTrue(all(boxes.nth(i).is_disabled() for i in range(4)))
        self.assertIn('read only', page.locator('.cv-check-count').inner_text())

    def test_small_viewport_does_not_overflow(self):
        page = self.page
        page.set_viewport_size({'width': 360, 'height': 760})
        self.assertTrue(self.mount(self.explorer_object()))
        overflow = page.evaluate(
            """() => ({
                document: document.documentElement.scrollWidth,
                viewport: window.innerWidth,
                section: document.querySelector('.canvas-view').scrollWidth,
                host: document.getElementById('host').clientWidth
            })"""
        )
        self.assertLessEqual(overflow['document'], overflow['viewport'] + 1, overflow)
        self.assertLessEqual(overflow['section'], overflow['host'] + 1, overflow)
        columns = page.evaluate(
            "getComputedStyle(document.querySelector('.cv-facets')).flexDirection"
        )
        self.assertEqual(columns, 'row')
        # The table becomes a horizontal scroller rather than widening the page.
        self.assertEqual(
            page.evaluate(
                "getComputedStyle(document.querySelector('.cv-table-scroll')).overflowX"
            ),
            'auto',
        )


if __name__ == '__main__':
    unittest.main(verbosity=2)