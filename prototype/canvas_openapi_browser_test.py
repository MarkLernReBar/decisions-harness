"""OpenAPI connector builder: real Chromium against the integrated workspace.

What this proves, on a read-only CORS endpoint this file starts itself:

  1. a published OpenAPI 3 description is turned into a connector by selecting
     the right documented GET from plausible alternatives (list items, list
     suppliers, list audit events; search, single record and POST are offered too);
  2. the preview is the response that was actually read, including a row whose
     value is blank, and saving goes through the model plan;
  3. after a reload the saved source still exists, and a fresh run re-reads
     changed rows with a new snapshot id and none of the earlier values;
  4. a failing data endpoint and an authenticated description are refused
     rather than saved as if they held records.

Selector contract (library id set): #canvas-library, #canvas-library-dialog,
#canvas-library-add, -url, -task, -fetch, -collection, -preview, -plan-note,
-name, -purpose, -key, -fields, -semantics, -save, -cancel, -close, -status,
-canvas-library-connectors li.

Run:

    python3 prototype/canvas_openapi_browser_test.py
    WORKSPACE_URL=http://127.0.0.1:59560 python3 prototype/canvas_openapi_browser_test.py
"""
import json
import os
import re
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

ORIGIN = os.environ.get('WORKSPACE_URL', 'http://127.0.0.1:59560').rstrip('/')
PLAN_TIMEOUT = 180_000
SETTLE_TIMEOUT = 180

ITEMS_DAY1 = [
    {'sku': 'I-100', 'name': 'Aluminium bracket', 'qty': '4', 'status': 'ok', 'updated_at': '2026-12-04T08:00:00Z'},
    {'sku': 'I-101', 'name': 'Steel pin', 'qty': '0', 'status': 'backorder', 'updated_at': '2026-12-04T08:00:00Z'},
    {'sku': 'I-102', 'name': 'Rubber gasket', 'qty': '12', 'status': '', 'updated_at': '2026-12-04T08:00:00Z'},
]
# Day 2: the first item ran out, the second was replenished, the third left the
# list and a fourth appeared. No day-1 value may survive.
ITEMS_DAY2 = [
    {'sku': 'I-100', 'name': 'Aluminium bracket', 'qty': '0', 'status': 'backorder', 'updated_at': '2026-12-11T08:00:00Z'},
    {'sku': 'I-101', 'name': 'Steel pin', 'qty': '6', 'status': 'ok', 'updated_at': '2026-12-11T08:00:00Z'},
    {'sku': 'I-103', 'name': 'Copper shim', 'qty': '30', 'status': 'ok', 'updated_at': '2026-12-11T08:00:00Z'},
]
SUPPLIERS = [
    {'supplier_id': 'S-1', 'name': 'Northline Metals', 'lead_days': '12'},
    {'supplier_id': 'S-2', 'name': 'Kestrel Fasteners', 'lead_days': '4'},
]
AUDIT = [
    {'event_id': 'E-1', 'action': 'recount', 'at': '2026-12-03T17:20:00Z'},
    {'event_id': 'E-2', 'action': 'adjustment', 'at': '2026-12-04T07:05:00Z'},
]

ITEM_SCHEMA = {
    'type': 'array',
    'items': {
        'type': 'object',
        'properties': {
            'sku': {'type': 'string'}, 'name': {'type': 'string'}, 'qty': {'type': 'integer'},
            'status': {'type': 'string'}, 'updated_at': {'type': 'string'},
        },
    },
}


def collection(summary, schema):
    return {
        'get': {
            'summary': summary,
            'parameters': [
                {'name': 'page', 'in': 'query', 'schema': {'type': 'integer', 'default': 1}},
                {'name': 'per_page', 'in': 'query', 'schema': {'type': 'integer', 'default': 100}},
            ],
            'responses': {'200': {'description': 'ok', 'content': {'application/json': {'schema': schema}}}},
        }
    }


SPEC = {
    'openapi': '3.1.0',
    'info': {'title': 'Workshop inventory', 'version': '1.4.0', 'x-owner': {'team': 'Stores'}},
    'servers': [{'url': '/api'}],
    'paths': {
        '/inventory/items': collection('List inventory items', ITEM_SCHEMA),
        '/inventory/suppliers': collection('List suppliers', {'type': 'array', 'items': {'type': 'object'}}),
        '/inventory/audit': collection('List inventory audit events', {'type': 'array', 'items': {'type': 'object'}}),
        '/inventory/items/{sku}': {
            'get': {
                'summary': 'Read one item',
                'parameters': [{'name': 'sku', 'in': 'path', 'required': True, 'schema': {'type': 'string'}}],
                'responses': {'200': {'description': 'ok', 'content': {'application/json': {'schema': {'type': 'object'}}}}},
            }
        },
        '/inventory/items/search': {
            'get': {
                'summary': 'Search inventory items',
                'parameters': [{'name': 'q', 'in': 'query', 'required': True, 'schema': {'type': 'string'}}],
                'responses': {'200': {'description': 'ok', 'content': {'application/json': {'schema': ITEM_SCHEMA}}}},
            }
        },
    },
    'components': {},
}

BROKEN_SPEC = {
    'openapi': '3.0.3',
    'info': {'title': 'Broken inventory', 'version': '0.1.0'},
    'servers': [{'url': '/api'}],
    'paths': {'/broken/items': collection('List broken items', ITEM_SCHEMA)},
}

PAGED_SPEC = {
    'openapi': '3.0.3',
    'info': {'title': 'Paged inventory', 'version': '0.2.0'},
    'servers': [{'url': '/api'}],
    'paths': {'/paged/items': collection('List inventory items, one page at a time', ITEM_SCHEMA)},
}

LOCKED_SPEC = {
    'openapi': '3.0.3',
    'info': {'title': 'Locked inventory', 'version': '0.1.0'},
    'servers': [{'url': '/api'}],
    'security': [{'key': []}],
    'paths': {'/locked/items': collection('List locked items', ITEM_SCHEMA)},
    'components': {'securitySchemes': {'key': {'type': 'apiKey', 'in': 'header', 'name': 'X-Api-Key'}}},
}


class InventoryFixture:
    """Read-only, CORS-enabled Store API plus three descriptions.

    It records every request with its headers so the test can prove what the
    browser read and that nothing carried a credential.
    """

    def __init__(self):
        self.rows = list(ITEMS_DAY1)
        self.log = []
        self.lock = threading.Lock()
        fixture = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, *args):
                pass

            def _cors(self):
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type')
                self.send_header('Vary', 'Origin')
                self.send_header('Cache-Control', 'no-store')

            def _send(self, status, payload):
                body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
                self.send_response(status)
                self._cors()
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                if self.command != 'HEAD':
                    self.wfile.write(body)

            def _record(self):
                with fixture.lock:
                    fixture.log.append({
                        'method': self.command,
                        'path': self.path,
                        'origin': self.headers.get('Origin'),
                        'authorization': self.headers.get('Authorization'),
                        'cookie': self.headers.get('Cookie'),
                        'at': time.time(),
                    })

            def do_OPTIONS(self):
                self._record()
                self.send_response(204)
                self._cors()
                self.send_header('Content-Length', '0')
                self.end_headers()

            def do_GET(self):
                self._record()
                path = self.path.split('?')[0]
                if path == '/openapi.json':
                    return self._send(200, SPEC)
                if path == '/broken-openapi.json':
                    return self._send(200, BROKEN_SPEC)
                if path == '/locked-openapi.json':
                    return self._send(200, LOCKED_SPEC)
                if path == '/paged-openapi.json':
                    return self._send(200, PAGED_SPEC)
                if path == '/api/inventory/items':
                    with fixture.lock:
                        return self._send(200, {'data': list(fixture.rows)})
                if path == '/api/inventory/suppliers':
                    return self._send(200, {'data': SUPPLIERS})
                if path == '/api/inventory/audit':
                    return self._send(200, {'data': AUDIT})
                if path == '/api/paged/items':
                    # A truthful first page: the envelope says another page exists.
                    return self._send(200, {'data': list(fixture.rows), 'next_cursor': 'page-2'})
                if path == '/api/broken/items':
                    return self._send(500, {'error': 'the store service is down'})
                return self._send(404, {'error': 'not found'})

            def do_POST(self):
                self._record()
                return self._send(405, {'error': 'read only'})

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def origin(self):
        return f'http://127.0.0.1:{self.port}'

    def url(self, name='openapi.json'):
        return f'{self.origin}/{name}'

    def gets(self):
        with self.lock:
            return [entry for entry in self.log if entry['method'] == 'GET']

    def paths(self):
        return [entry['path'] for entry in self.gets()]

    def set_rows(self, rows):
        with self.lock:
            self.rows = list(rows)

    def stop(self):
        self.server.shutdown()
        self.server.server_close()


class Builder:
    """Only the ids the library publishes."""

    def __init__(self, page):
        self.page = page

    def open(self):
        dialog = self.page.locator('#canvas-library-dialog')
        if not dialog.is_visible():
            self.page.locator('#canvas-library').click()
        dialog.wait_for()
        return dialog

    def start_source(self):
        dialog = self.open()
        if dialog.locator('#canvas-library-add').count():
            dialog.locator('#canvas-library-add').click()
        return dialog

    def fill(self, task, url):
        dialog = self.start_source()
        dialog.locator('#canvas-library-task').fill(task)
        dialog.locator('#canvas-library-url').fill(url)
        return dialog

    def status(self):
        locator = self.page.locator('#canvas-library-status')
        return locator.first.inner_text().strip() if locator.count() else ''

    def settled(self, timeout=SETTLE_TIMEOUT):
        """Wait for the dialog to stop reporting progress, then read the status."""
        deadline = time.time() + timeout
        previous = None
        while time.time() < deadline:
            current = self.status()
            if current and '…' not in current and current == previous:
                return current
            previous = current
            self.page.wait_for_timeout(700)
        raise AssertionError('the connector builder never settled: ' + repr(self.status()))

    def inspect_source(self):
        """Fetch and wait until the dialog stops reporting progress.

        Returns (last plan response or None, status text). The plan is optional
        on purpose: a refused or partial read is decided before a plan is written.
        """
        plans = []

        def collect(response):
            if '/api/canvas/plan' in response.url:
                plans.append(response)

        self.page.on('response', collect)
        try:
            self.page.locator('#canvas-library-fetch').click()
            status = self.settled()
            self.page.wait_for_timeout(600)
        finally:
            self.page.remove_listener('response', collect)
        return (plans[-1] if plans else None), status

    def preview(self):
        return self.page.locator('#canvas-library-preview').first.inner_text()

    def plan_note(self, visible_only=False):
        """The note's text. It is hidden again once a model plan succeeds, so a
        successful read is asserted on the text and a refusal on its visibility."""
        locator = self.page.locator('#canvas-library-plan-note')
        if not locator.count():
            return ''
        if visible_only and not locator.first.is_visible():
            return ''
        return (locator.first.text_content() or '').strip()

    def fields(self):
        return self.page.locator('#canvas-library-fields').first.inner_text()

    def key_value(self):
        locator = self.page.locator('#canvas-library-key')
        if not locator.count():
            return ''
        element = locator.first
        if element.evaluate('e => e.tagName') == 'SELECT':
            return element.input_value()
        return element.input_value()

    def save(self, name, purpose):
        dialog = self.open()
        if dialog.locator('#canvas-library-name').count():
            dialog.locator('#canvas-library-name').fill(name)
        if dialog.locator('#canvas-library-purpose').count():
            dialog.locator('#canvas-library-purpose').fill(purpose)
        dialog.locator('#canvas-library-save').click()
        self.row(name).wait_for()

    def row(self, name):
        return self.page.locator('#canvas-library-connectors li').filter(
            has_text=re.compile(re.escape(name))).first

    def saved_count(self):
        return self.page.locator('#canvas-library-connectors li').count()

    def close(self):
        dialog = self.page.locator('#canvas-library-dialog')
        if dialog.is_visible():
            close = dialog.locator('#canvas-library-close')
            if close.count():
                close.first.click()
            else:
                self.page.keyboard.press('Escape')
            dialog.wait_for(state='hidden')


class OpenApiConnectorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        try:
            cls.browser = cls.driver.chromium.launch()
        except Exception as error:  # noqa: BLE001 - only a missing executable falls back
            if "Executable doesn't exist" not in str(error):
                raise
            cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.fixture = InventoryFixture()
        self.addCleanup(self.fixture.stop)
        self.context = self.browser.new_context(viewport={'width': 1360, 'height': 940})
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.page.set_default_timeout(30_000)
        self.builder = Builder(self.page)
        self.page.goto(ORIGIN)
        self.page.locator('#composer').wait_for()
        # A fresh browser profile is a fresh operator: nothing saved yet.
        self.builder.open()
        self.assertEqual(self.builder.saved_count(), 0, 'the session must start with no saved sources')
        self.builder.close()

    # -- helpers -------------------------------------------------------------

    def read_description(self, url, task):
        dialog = self.builder.fill(task, url)
        response, status = self.builder.inspect_source()
        self.assertIsNotNone(response, 'the model plan never ran for a usable source: ' + status)
        self.assertEqual(response.status, 200,
                         'the model plan must answer 2xx, not the observed-field fallback: '
                         f'{response.status} {response.text()[:300]}')
        plan = response.json()
        self.page.wait_for_function(
            "() => document.querySelector('#canvas-library-preview')?.textContent.trim().length > 0",
            timeout=60_000)
        return dialog, plan, status

    def assert_refused(self, patterns):
        """Save is disabled and the dialog states why, in the operator's words."""
        save = self.page.locator('#canvas-library-save')
        self.assertTrue(save.count(), 'the dialog has no save control')
        self.assertTrue(save.first.is_disabled(),
                        'Save must be disabled when the address holds no usable records: '
                        + self.builder.plan_note() + ' | ' + self.builder.status())
        self.assertTrue(self.builder.plan_note(visible_only=True),
                        'the reason must be visible on #canvas-library-plan-note')
        text = ' '.join(part for part in (
            self.builder.plan_note(visible_only=True), self.builder.status(), self.builder.preview()) if part)
        for pattern in patterns:
            self.assertRegex(text, pattern, 'the dialog must say why: ' + text[:600])
        return text

    def assert_read_is_credential_free(self):
        gets = self.fixture.gets()
        self.assertTrue(gets, 'the browser performed no read at all')
        for entry in gets:
            self.assertIsNone(entry['authorization'], f'GET {entry["path"]} carried Authorization')
            self.assertIsNone(entry['cookie'], f'GET {entry["path"]} carried a Cookie')
            self.assertEqual(entry['origin'], ORIGIN, f'GET {entry["path"]} came from {entry["origin"]}')
        methods = {entry['method'] for entry in self.fixture.log}
        self.assertEqual(methods - {'GET', 'OPTIONS'}, set(), 'the page only ever reads')

    # -- tests ---------------------------------------------------------------

    def test_description_selects_the_item_collection_and_saves_through_the_plan(self):
        dialog, plan, status = self.read_description(
            self.fixture.url(),
            'Track current stock per inventory item so I can see what to reorder')

        note = self.builder.plan_note()
        self.assertIn('via GET /inventory/items', note, note)
        # The dialog now holds the data endpoint, so a later refresh reads rows
        # rather than the description again.
        self.assertEqual(dialog.locator('#canvas-library-url').input_value(),
                         self.fixture.origin + '/api/inventory/items?page=1&per_page=100')
        preview = self.builder.preview()
        self.assertEqual(status, 'Read 3 records. Check the preview, then save.', status)
        for cell in ('I-100', 'I-101', 'I-102', 'Aluminium bracket', 'backorder'):
            self.assertIn(cell, preview, f'the preview must show the rows actually read: {preview[:400]}')

        # The plan is the model's, and it is shaped as the contract says.
        self.assertEqual(set(plan), {'name', 'purpose', 'path', 'key', 'fields'}, plan)
        self.assertTrue(plan['path'], plan)
        self.assertTrue(plan['key'], plan)
        for field in plan['fields']:
            self.assertEqual(set(field), {'source', 'label'}, field)
        sources = {field['source'] for field in plan['fields']}
        observed = {'sku', 'name', 'qty', 'status', 'updated_at'}
        self.assertTrue(sources <= observed, f'plan invented fields outside the response: {sources - observed}')
        self.assertIn('sku', sources, f'the identity must be mapped: {sources}')

        # Only the collection read happened: not search, not one item, not the audit list.
        paths = self.fixture.paths()
        self.assertEqual(paths, ['/openapi.json', '/api/inventory/items?page=1&per_page=100'], paths)
        self.assert_read_is_credential_free()

        self.builder.save('Stock per item', 'Current quantity and status of each inventory item')
        self.builder.row('Stock per item').wait_for()
        self.builder.close()

        # Durable in this browser profile.
        self.page.reload()
        self.page.locator('#composer').wait_for()
        self.builder.open()
        self.builder.row('Stock per item').wait_for()
        self.builder.close()

    def test_supplier_collection_is_chosen_for_a_supplier_task(self):
        dialog, plan, _ = self.read_description(
            self.fixture.url('openapi.json'),
            'Show each supplier with its lead time in days so I can plan replenishment')
        note = self.builder.plan_note()
        self.assertIn('via GET /inventory/suppliers', note, note)
        self.assertNotIn('/inventory/items', note, note)
        self.assertEqual(dialog.locator('#canvas-library-url').input_value(),
                         self.fixture.origin + '/api/inventory/suppliers?page=1&per_page=100')
        preview = self.builder.preview()
        self.assertIn('S-1', preview, preview[:400])
        self.assertIn('Northline Metals', preview, preview[:400])
        self.assertNotIn('I-100', preview, 'the item rows must not appear for a supplier task')
        self.assertIn('/api/inventory/suppliers', self.fixture.paths()[-1])
        self.assertIn('lead_days', {field['source'] for field in plan['fields']})
        self.builder.close()

    def test_a_blank_value_is_shown_and_kept_rather_than_filled_in(self):
        self.read_description(
            self.fixture.url(),
            'Track current stock per inventory item so I can see what to reorder')
        preview = self.builder.preview()
        # I-102 has no status. The row is present; its cell is empty.
        rows = [line for line in preview.splitlines() if 'Rubber gasket' in line]
        self.assertTrue(rows, preview[:400])
        cells = re.split(r'\t', rows[0])
        self.assertIn('', [cell.strip() for cell in cells],
                      f'the blank status must stay blank, never invented: {cells}')
        fields = self.builder.fields()
        self.assertNotIn('unknown', fields.lower(), fields[:300])

    def test_a_failing_endpoint_is_refused_with_its_reason_and_cannot_be_saved(self):
        before = self.builder.saved_count()
        self.builder.fill('Track current stock per inventory item', self.fixture.url('broken-openapi.json'))
        self.builder.inspect_source()
        text = self.assert_refused([r'could not be read', r'500'])
        self.assertIn('Used the address you entered', text, text[:400])
        preview = self.builder.preview()
        for cell in ('I-100', 'I-101', 'Rubber gasket', 'backorder'):
            self.assertNotIn(cell, preview, f'a failed read must not present records: {preview[:400]}')
        self.assertIn('/api/broken/items', ' '.join(self.fixture.paths()))
        self.assertEqual(self.builder.saved_count(), before, 'nothing may be saved from a failed read')
        self.assertTrue(self.page.locator('#canvas-library-fetch').is_visible(),
                        'the dialog stays usable after a failed read')
        self.builder.close()

    def test_a_partial_page_is_refused_rather_than_saved_as_if_complete(self):
        before = self.builder.saved_count()
        self.builder.fill('Track current stock per inventory item', self.fixture.url('paged-openapi.json'))
        self.builder.inspect_source()
        self.assert_refused([r'more rows exist', r'partial page is never saved'])
        # The rows were really read; only the write is refused.
        preview = self.builder.preview()
        self.assertIn('I-100', preview, preview[:400])
        self.assertIn('/api/paged/items', self.fixture.paths()[-1])
        self.assertEqual(self.builder.saved_count(), before, 'a partial page must not be saved')
        self.builder.close()

    def test_a_request_with_no_matching_read_is_refused_with_its_reason(self):
        before = self.builder.saved_count()
        self.builder.fill('Delete the expired inventory items and close their records', self.fixture.url())
        self.builder.inspect_source()
        text = self.assert_refused([r'No documented read operation serves this request'])
        self.assertNotIn('I-100', self.builder.preview(), 'no item rows may be claimed for a write task')
        self.assertEqual(self.builder.saved_count(), before, 'nothing may be saved without a matching read')
        self.builder.close()

    def test_an_authenticated_description_is_refused_with_its_reason(self):
        before = self.builder.saved_count()
        self.builder.fill('Track current stock per inventory item', self.fixture.url('locked-openapi.json'))
        self.builder.inspect_source()
        text = self.assert_refused([r'Used the address you entered', r'no read operation', r'requires authentication'])
        self.assertNotIn('I-100', self.builder.preview(), 'an authenticated description must not yield item rows')
        self.assertEqual(self.builder.saved_count(), before,
                         'an authenticated description must not add a source')
        self.builder.close()

    def test_changed_rows_are_re_read_after_reload_with_a_new_snapshot_id(self):
        self.read_description(self.fixture.url(), 'Track current stock per inventory item')
        self.builder.save('Stock per item', 'Current quantity and status of each inventory item')
        self.builder.close()

        day1 = self.prepare('current stock per item')
        day1_text, day1_id = day1
        for value in ('I-100', '4', 'I-102', 'Rubber gasket'):
            self.assertIn(value, day1_text, day1_text[:400])

        self.fixture.set_rows(ITEMS_DAY2)
        self.page.reload()
        self.page.locator('#composer').wait_for()

        day2_text, day2_id = self.prepare('current stock per item')
        for value in ('I-100', 'I-103', 'Copper shim', 'backorder'):
            self.assertIn(value, day2_text, day2_text[:400])
        self.assertNotIn('I-102', day2_text, 'a row that left the endpoint must not survive a re-read')
        self.assertNotIn('2026-12-04T08:00:00Z', day2_text, 'no day-1 observation may ride along')
        self.assertNotEqual(day1_id, day2_id, 'a changed snapshot must not reuse the earlier id')

        # Two real reads of the endpoint, one before and one after the change.
        self.assertGreaterEqual(len([p for p in self.fixture.paths() if p.startswith('/api/inventory/items')]), 2)

    # -- page-side prepare ---------------------------------------------------

    def prepare(self, prompt):
        payload = self.page.evaluate(
            """async (prompt) => {
                const controller = new AbortController();
                const result = await window.CanvasLibrary.prepare({
                  prompt,
                  signal: controller.signal,
                  skills: [],
                  onStatus: () => {},
                  onPreview: () => {}
                });
                return result;
            }""",
            prompt)
        self.assertTrue(payload and payload.get('sources'), f'prepare returned nothing: {payload}')
        for source in payload['sources']:
            text = source.get('text') or ''
            if 'I-10' in text or 'sku' in text.lower():
                return text, source.get('id')
        raise AssertionError('no fetched inventory source in ' + json.dumps(
            [s.get('title') for s in payload['sources']]))


if __name__ == '__main__':
    unittest.main(verbosity=2)
