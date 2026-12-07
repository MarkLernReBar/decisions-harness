"""Canvas acceptance journey: learn a connector and a personal convention one day,
then use both implicitly against changed external rows the next day.

Real Playwright Chromium, the real local workspace service, and a throwaway
read-only HTTP fixture started by this file. Nothing is mocked: every record the
browser reads leaves a logged GET, and every result is the service's own answer.

Run against the integrated workspace:

    python3 prototype/canvas_journey_test.py

Point elsewhere with WORKSPACE_URL=http://127.0.0.1:PORT. Set
CANVAS_JOURNEY_EVIDENCE to a path to append request/terminal JSONL for failures.

Selector contract (the one class to adapt when the canvas UI lands):

    #canvas-new-work                  "New work" (root adds)
    #canvas-library                    topbar opener (root adds)
    #canvas-library-dialog             sources & memory dialog
      #canvas-library-add              "Add a source"
      #canvas-library-url              "Endpoint URL"
      #canvas-library-task             "What it is for"
      #canvas-library-fetch            "Fetch and preview"
      #canvas-library-collection       "Records to use" (only when >1 array)
      #canvas-library-preview          table of the real response
      #canvas-library-name / -purpose / -semantics / -key
      #canvas-library-fields           checkboxes + label inputs
      #canvas-library-save             "Save source"
      #canvas-library-cancel           "Cancel"
    #canvas-library-connectors         saved sources; each li has data-id
      Edit {name} / Disable {name} / Enable {name} / Remove {name}
    #canvas-library-memories           saved notes; same row verbs
      #canvas-library-memory-add / -name / -text / -save / -cancel
    #canvas-library-status             role=status, aria-live=polite
    #canvas-library-close              "Close"

The library owner published these ids and accessible names; this journey
resolves them exactly and fails with the missing selector when one is absent.
"""
import csv
import io
import json
import os
import re
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from playwright.sync_api import sync_playwright

ORIGIN = os.environ.get('WORKSPACE_URL', 'http://127.0.0.1:59560').rstrip('/')
MODEL_TIMEOUT = 200_000
EVIDENCE = os.environ.get('CANVAS_JOURNEY_EVIDENCE')

# --------------------------------------------------------------------------
# Synthetic fixture. No real company, person, site or deployment appears here.
# --------------------------------------------------------------------------

SITES = {
    'site_a': 'Alder Creek Outfitters',
    'site_b': 'Blue Quarry Analytics',
    'site_c': 'Copperline Studio',
    'site_d': 'Dovetail Interiors',
    'site_z': 'Zephyr Yard Works',
    'site_e': 'Elmwood Robotics',
}

DAY1_OBSERVED = '2026-12-03T09:00:00Z'
DAY2_OBSERVED = '2026-12-10T09:00:00Z'


def deployment_row(site_id, status, observed_at, release):
    return {
        'site_id': site_id,
        'site_name': SITES[site_id],
        'region': 'us-east',
        'environment': 'production',
        'status': status,
        'deployed_at': observed_at[:10],
        'observed_at': observed_at,
        'release': release,
    }


# Day 1: Alder Creek, Copperline and Zephyr Yard verified; Blue Quarry pending.
DAY1_ROWS = [
    deployment_row('site_a', 'verified', DAY1_OBSERVED, '2026.11.3'),
    deployment_row('site_b', 'pending', DAY1_OBSERVED, '2026.11.2'),
    deployment_row('site_c', 'verified', DAY1_OBSERVED, '2026.11.3'),
    deployment_row('site_z', 'verified', DAY1_OBSERVED, '2026.11.1'),
]

# Day 2: Alder Creek now pending, Blue Quarry now verified, Copperline present
# with a blank status, Zephyr Yard gone. Dovetail is new and is not on the
# renewal list, so it must not become an unsolicited result row.
DAY2_ROWS = [
    deployment_row('site_a', 'pending', DAY2_OBSERVED, '2026.12.1'),
    deployment_row('site_b', 'verified', DAY2_OBSERVED, '2026.12.1'),
    deployment_row('site_c', '', DAY2_OBSERVED, '2026.12.1'),
    deployment_row('site_d', 'verified', DAY2_OBSERVED, '2026.12.2'),
]

RENEWAL_CSV = """site_id,site_name,renewal_date,renewal_amount_usd,renewal_owner
site_a,Alder Creek Outfitters,2027-01-15,48000,Ren Ito
site_b,Blue Quarry Analytics,2027-01-20,36000,Kai Mercer
site_c,Copperline Studio,2027-01-22,24000,Sam Okafor
site_z,Zephyr Yard Works,2027-01-25,18000,Ren Ito
site_e,Elmwood Robotics,2027-01-28,12000,Kai Mercer
"""

LEADS_CSV = """lead_id,account,assigned_owner,age_hours
L-901,Copper Finch,,18
L-902,Blue Quarry,Kai,20
L-903,Indigo Glass,,19
"""

CONNECTOR_NAME = 'Current site deployment status'
MEMORY_NAME = 'Renewal clearing convention'
DATA_MEANING = (
    'Each row is one site\'s current deployment. site_id identifies the site; '
    'status is the deployment verification state for that row.'
)
CONVENTION = (
    'A site is verified only when its current deployment row has status exactly '
    '"verified" and the same site identity. A row with a blank status is unknown, '
    'not verified. A site with no current deployment row is absent, not verified. '
    'Never reuse a status from an earlier snapshot.'
)

DAY1_PROMPT = (
    'Show the current deployment status for each site. One row per site with its '
    'site id, status and the observation time you actually read.'
)

DAY2_PROMPT = (
    'For the January renewal review, check each site on the attached renewal list '
    'against the current deployment state and tell me which renewals we can clear. '
    'One row per site on the renewal list, with the deployment status you actually '
    'read, the decision, and the evidence. Mark records whose state is unknown or '
    'not present.'
)


class SyntheticSiteService:
    """A changing, read-only, CORS-enabled deployment endpoint.

    Every request is logged with its headers so the test can prove what the
    browser actually read and that it carried no credentials.
    """

    def __init__(self):
        self.rows = list(DAY1_ROWS)
        self.observed = DAY1_OBSERVED
        self.available = True
        self.log = []
        self._lock = threading.Lock()
        service = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'

            def log_message(self, *args):
                pass

            def _cors(self):
                self.send_header('Access-Control-Allow-Origin', '*')
                self.send_header('Access-Control-Allow-Methods', 'GET, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type')
                self.send_header('Access-Control-Expose-Headers', 'Date')
                self.send_header('Vary', 'Origin')
                self.send_header('Cache-Control', 'no-store')

            def _record(self):
                headers = {k.lower(): v for k, v in self.headers.items()}
                with service._lock:
                    service.log.append({
                        'method': self.command,
                        'path': self.path,
                        'headers': headers,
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
                if not service.available:
                    body = json.dumps({'error': 'fixture unavailable'}).encode()
                    self.send_response(503)
                    self._cors()
                    self.send_header('Content-Type', 'application/json; charset=utf-8')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if self.path.split('?')[0] != '/deployments/current':
                    self.send_response(404)
                    self._cors()
                    self.send_header('Content-Type', 'text/plain; charset=utf-8')
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
                with service._lock:
                    rows = [dict(row) for row in service.rows]
                    observed = service.observed
                # An unfamiliar nested envelope: the record array sits under
                # result.dataset.records, beside unrelated summary objects.
                body = json.dumps({
                    'ok': True,
                    'generated': observed,
                    'result': {
                        'summary': {
                            'sites_reported': len(rows),
                            'source': 'fixture',
                            'regions': [{'code': 'us-east', 'label': 'US East'}],
                        },
                        'dataset': {'records': rows},
                    },
                }).encode()
                self.send_response(200)
                self._cors()
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _refuse(self):
                self._record()
                self.send_response(405)
                self._cors()
                self.send_header('Allow', 'GET, OPTIONS')
                self.send_header('Content-Length', '0')
                self.end_headers()

            do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = _refuse

        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.httpd.server_address[1]
        self.url = f'http://127.0.0.1:{self.port}/deployments/current'
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def set_available(self, available):
        with self._lock:
            self.available = available

    def set_day(self, day):
        with self._lock:
            if day == 1:
                self.rows = [dict(row) for row in DAY1_ROWS]
                self.observed = DAY1_OBSERVED
            elif day == 2:
                self.rows = [dict(row) for row in DAY2_ROWS]
                self.observed = DAY2_OBSERVED
            else:
                raise ValueError(day)

    def gets(self):
        with self._lock:
            return [entry for entry in self.log if entry['method'] == 'GET']

    def stop(self):
        if getattr(self, '_stopped', False):
            return
        self._stopped = True
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)


def request_json(path, payload, timeout=90):
    body = json.dumps(payload).encode()
    request = Request(
        ORIGIN + path,
        data=body,
        headers={'Content-Type': 'application/json', 'Origin': ORIGIN},
        method='POST',
    )
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode()
    except HTTPError as error:
        body = error.read().decode()
        error.close()
        return error.code, body
    except URLError as error:
        return 0, str(error)


def walk_array(data, path):
    node = data
    for step in path:
        if isinstance(node, dict):
            node = node[step]
        elif isinstance(node, list):
            node = node[int(step)]
        else:
            raise KeyError(step)
    if not isinstance(node, list):
        raise AssertionError(f'{path} is not an array')
    return node


def scalar(value):
    return value is None or isinstance(value, (str, int, float, bool))


def observed_collection(rows, path):
    fields = []
    for row in rows:
        for key, value in row.items():
            if scalar(value) and key not in fields:
                fields.append(key)
    preview = [
        {key: value for key, value in row.items() if scalar(value)}
        for row in rows[:3]
    ]
    return {'path': list(path), 'fields': fields, 'preview': preview}


def csv_collection(text):
    reader = csv.DictReader(io.StringIO(text))
    rows = list(reader)
    return {
        'path': [],
        'fields': list(reader.fieldnames or []),
        'preview': rows[:3],
    }


def column(fields, pattern, label):
    for index, name in enumerate(fields):
        if re.search(pattern, name, re.I):
            return index
    raise AssertionError(f'No {label} column matching {pattern!r} in {fields}')


class CanvasUi:
    """The accessible-name contract for the canvas. Adapt only this class."""

    def __init__(self, page):
        self.page = page

    def _first(self, locators, description):
        for locator in locators:
            if locator.count():
                return locator.first
        raise AssertionError(
            f'Canvas capability is absent: no {description}. '
            f'Expected the selector contract in this file.'
        )

    def open_library(self):
        opener = self._first([
            self.page.locator('#canvas-library'),
        ], 'topbar canvas library opener (#canvas-library)')
        if not self.dialog().is_visible():
            opener.click()
        self.dialog().wait_for()
        return self.dialog()

    def dialog(self):
        return self.page.locator('#canvas-library-dialog')

    def close_library(self):
        if self.dialog().is_visible():
            close = self.dialog().locator('#canvas-library-close')
            if close.count():
                close.first.click()
            else:
                self.page.keyboard.press('Escape')
            self.dialog().wait_for(state='hidden')

    def new_work(self):
        self._first([
            self.page.locator('#canvas-new-work'),
        ], 'New work control (#canvas-new-work)').click()

    def open_saved_work(self, title):
        library = self.page.locator('#library')
        if not library.get_attribute('open'):
            library.locator('summary').click()
        self.page.locator('#library-list').get_by_role(
            'button', name=re.compile(re.escape(title))).first.click()
        self.page.locator('#object-panel').wait_for()

    def add_connector(self):
        dialog = self.open_library()
        self._first([
            dialog.locator('#canvas-library-add'),
        ], 'Add a source control (#canvas-library-add)').click()

    def url_input(self):
        return self._first([
            self.dialog().locator('#canvas-library-url'),
        ], 'endpoint URL field (#canvas-library-url)')

    def task_input(self):
        return self._first([
            self.dialog().locator('#canvas-library-task'),
        ], 'what-it-is-for field (#canvas-library-task)')

    def inspect(self):
        self._first([
            self.dialog().locator('#canvas-library-fetch'),
        ], 'Fetch and preview control (#canvas-library-fetch)').click()

    def preview(self):
        return self._first([
            self.dialog().locator('#canvas-library-preview'),
        ], 'real-response preview (#canvas-library-preview)')

    def collection_select(self):
        return self.dialog().locator('#canvas-library-collection')

    def name_input(self):
        return self._first([self.dialog().locator('#canvas-library-name')],
                           'source name (#canvas-library-name)')

    def purpose_input(self):
        return self.dialog().locator('#canvas-library-purpose')

    def key_input(self):
        return self._first([self.dialog().locator('#canvas-library-key')],
                           'identity field (#canvas-library-key)')

    def fields_area(self):
        return self._first([self.dialog().locator('#canvas-library-fields')],
                           'field mapping (#canvas-library-fields)')

    def semantics_input(self):
        return self._first([self.dialog().locator('#canvas-library-semantics')],
                           'record meaning field (#canvas-library-semantics)')

    def save(self):
        self._first([
            self.dialog().locator('#canvas-library-save'),
        ], 'Save source control (#canvas-library-save)').click()

    def connector_row(self, name):
        row = self.page.locator('#canvas-library-connectors li').filter(
            has_text=re.compile(re.escape(name))).first
        if not row.count():
            raise AssertionError(
                f'No saved source named {name!r} in #canvas-library-connectors')
        return row

    def memory_row(self, name):
        row = self.page.locator('#canvas-library-memories li').filter(
            has_text=re.compile(re.escape(name))).first
        if not row.count():
            raise AssertionError(f'No saved memory named {name!r} in #canvas-library-memories')
        return row

    def add_memory(self, name, text):
        self.open_library()
        self._first([
            self.dialog().locator('#canvas-library-memory-add'),
        ], 'Add a note control (#canvas-library-memory-add)').click()
        self.dialog().locator('#canvas-library-memory-name').fill(name)
        self.dialog().locator('#canvas-library-memory-text').fill(text)
        self.dialog().locator('#canvas-library-memory-save').click()
        self.memory_row(name).wait_for()

    def _row_button(self, row, verb, name):
        button = row.get_by_role('button', name=re.compile(
            rf'^{verb}\s+{re.escape(name)}$', re.I))
        if button.count():
            return button.first
        button = row.get_by_role('button', name=re.compile(verb, re.I))
        if button.count():
            return button.first
        raise AssertionError(f'No {verb} control on connector row {name!r}')

    def edit_connector(self, name):
        row = self.connector_row(name)
        button = row.get_by_role('button', name=re.compile(r'^(edit|open|view)\b', re.I))
        if button.count():
            button.first.click()
        else:
            row.get_by_text(re.compile(re.escape(name))).first.click()

    def disable_connector(self, name):
        self._row_button(self.connector_row(name), 'Disable', name).click()

    def remove_connector(self, name):
        self._row_button(self.connector_row(name), 'Remove', name).click()
        confirm = self.page.get_by_role(
            'button', name=re.compile(rf'confirm remove {re.escape(name)}', re.I))
        if confirm.count():
            confirm.first.click()


class CanvasBase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        # Normal Playwright Chromium. This machine's cache does not always match
        # the installed Python package's pinned headless-shell revision, so fall
        # back to the installed Google Chrome build, as the repository's other
        # browser tests do. No browser is downloaded by this file.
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
        self.service = SyntheticSiteService()
        self.addCleanup(self.service.stop)
        self.context = self.browser.new_context(
            viewport={'width': 1360, 'height': 940}, accept_downloads=True)
        self.addCleanup(self.context.close)
        self.page = self.context.new_page()
        self.page.set_default_timeout(30_000)
        self.navigations = []

        def note_navigation(frame):
            if frame == self.page.main_frame:
                self.navigations.append(frame.url)

        self.page.on('framenavigated', note_navigation)
        self.ui = CanvasUi(self.page)
        self.page.goto(ORIGIN)
        self.page.locator('#composer').wait_for()
        self.wait_ready()

    # -- shared journey steps ------------------------------------------------

    def wait_ready(self):
        """Wait for the page's own ready indicator, not merely its markup."""
        self.page.wait_for_function(
            "() => document.querySelector('#health')?.dataset.state === 'ok'",
            timeout=30_000)


    def choose_records(self):
        """Pick the deployment records when the endpoint offers several arrays."""
        collection = self.ui.collection_select()
        if not collection.count():
            return
        options = collection.locator('option')
        labels = options.evaluate_all('os => os.map(o => o.textContent.trim())')
        self.assertGreaterEqual(len(labels), 2, f'two arrays were offered, got {labels}')
        current = collection.evaluate(
            'el => el.options[el.selectedIndex] && el.options[el.selectedIndex].textContent')
        if not re.search(r'record|dataset|deploy', current or '', re.I):
            index = next((i for i, text in enumerate(labels)
                          if re.search(r'record|dataset|deploy', text, re.I)), None)
            self.assertIsNotNone(index, f'no records collection in {labels}')
            collection.select_option(index=index)
        self.page.wait_for_timeout(250)
        self.ui.preview().wait_for()

    def install_connector(self):
        ui = self.ui
        ui.open_library()
        ui.add_connector()
        ui.task_input().fill(
            'Track the current deployment verification status for each site')
        ui.url_input().fill(self.service.url)
        with self.page.expect_response(
                lambda r: '/api/canvas/plan' in r.url, timeout=60_000) as plan_info:
            ui.inspect()
        plan_response = plan_info.value
        self.assertEqual(
            plan_response.status, 200,
            'automatic connector evidence needs a genuine 2xx plan, not a fallback: '
            f'{plan_response.status} {plan_response.text()[:400]}')
        ui.preview().wait_for()
        self.choose_records()
        preview = ui.preview().inner_text()
        self.assertIn('site_a', preview, f'the preview must show actual rows: {preview[:400]}')
        self.assertIn('site_b', preview)

        # The key is the stable site identity, not the company name. The
        # naming call can be slow and the UI falls back to observed fields.
        self.page.wait_for_function(
            "() => document.querySelector('#canvas-library-fields')"
            "?.textContent.trim().length > 0",
            timeout=60_000)
        self.assertEqual(ui.key_input().input_value(), 'site_id',
                         'the proposed identity must be the observed site_id')

        ui.name_input().fill(CONNECTOR_NAME)
        purpose = ui.purpose_input()
        if purpose.count() and not purpose.input_value().strip():
            purpose.fill('Current per-site deployment verification status')
        ui.semantics_input().fill(DATA_MEANING)
        ui.fields_area().wait_for()
        mapping = ui.fields_area().inner_text()
        for field in ('site_id', 'status'):
            self.assertIn(field, mapping,
                          f'the mapping must show observed field {field!r}: {mapping[:400]}')
        for envelope in ('dataset', 'records'):
            self.assertNotIn(envelope, mapping,
                             f'the mapping must not offer envelope key {envelope!r}')
        ui.save()
        ui.connector_row(CONNECTOR_NAME).wait_for()

        # Teach the durable personal convention as an operator memory.
        ui.add_memory(MEMORY_NAME, CONVENTION)

        # Durable after reload: both the source and the note are still there.
        self.page.reload()
        self.page.locator('#composer').wait_for()
        self.wait_ready()
        ui.open_library()
        ui.connector_row(CONNECTOR_NAME).wait_for()
        ui.memory_row(MEMORY_NAME).wait_for()
        ui.edit_connector(CONNECTOR_NAME)
        self.assertIn('status is the deployment verification state',
                      ui.semantics_input().input_value())
        ui.dialog().locator('#canvas-library-cancel').click()
        ui.open_library()
        ui.memory_row(MEMORY_NAME).get_by_role(
            'button', name=re.compile(rf'^Edit {re.escape(MEMORY_NAME)}$', re.I)).click()
        self.assertEqual(ui.dialog().locator('#canvas-library-memory-text').input_value(),
                         CONVENTION)
        ui.dialog().locator('#canvas-library-memory-cancel').click()
        ui.close_library()

    def fresh_conversation(self):
        """Start clean through the operator's New work control, then reload."""
        if self.page.locator('#canvas-new-work').is_visible():
            self.ui.new_work()
        self.page.reload()
        self.page.locator('#composer').wait_for()
        self.wait_ready()
        self.assertEqual(self.page.locator('#source-summary').inner_text().strip(),
                         'No material')
        self.assertEqual(self.page.locator('#prompt').input_value(), '')

    def attach_text_file(self, name, text):
        self.page.locator('#file').set_input_files({
            'name': name,
            'mimeType': 'text/csv',
            'buffer': text.encode(),
        })
        self.page.locator('#source-summary').filter(
            has_text=re.compile(r'1 item attached')).wait_for()

    def ask(self, prompt, timeout=MODEL_TIMEOUT):
        page = self.page
        with page.expect_response(
                lambda r: r.url.endswith('/api/work'), timeout=timeout) as response:
            self.page.locator('#prompt').fill(prompt)
            self.page.locator('#ask').click()
        body = response.value.request.post_data_json
        try:
            raw_text = response.value.text()
            lines = [line for line in raw_text.strip().splitlines() if line.strip()]
            events = [json.loads(line) for line in lines]
        except Exception as transport:
            # A page navigation or a restarted stream can discard the response
            # body. The result is still in the browser's own saved revision;
            # read that rather than inventing an event. The exact request is
            # kept either way.
            self.page.locator('#stop').wait_for(state='hidden', timeout=timeout)
            snapshot = self.page.evaluate("""() => {
                const raw = localStorage.getItem('workspace.v1');
                const data = raw ? JSON.parse(raw) : null;
                const record = data && data.records && data.records[data.records.length - 1];
                const revision = record && record.revisions && record.revisions[record.revisions.length - 1];
                return {url: location.href, record: record ? {
                    name: record.name, sources: record.sources, revision: revision
                } : null};
            }""")
            revision = (snapshot.get('record') or {}).get('revision')
            if not revision or not revision.get('object'):
                base = os.path.join(
                    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                    'canvas_body_lost')
                with open(base + '_request.json', 'w', encoding='utf-8') as handle:
                    json.dump(body, handle, indent=2)
                with open(base + '_state.json', 'w', encoding='utf-8') as handle:
                    json.dump({'transport': str(transport), 'page': snapshot,
                               'navigations': self.navigations}, handle, indent=2)
                raise AssertionError(
                    'the work response body was lost and the page holds no saved '
                    f'revision; request saved to {base}_request.json')
            events = [{
                'type': 'answer',
                'text': revision.get('answer', ''),
                'object': revision.get('object'),
                'citations': revision.get('citations', []),
                'sources': revision.get('sources', []),
            }]
        self.assertTrue(events, 'the work stream ended with no events')
        last = events[-1]
        # Always leave the last raw request and events where a failure can be
        # replayed, whether the terminal is an error or a wrong answer.
        base = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            'canvas_last')
        with open(base + '_request.json', 'w', encoding='utf-8') as handle:
            json.dump(body, handle, indent=2)
        with open(base + '_events.jsonl', 'w', encoding='utf-8') as handle:
            for event in events:
                handle.write(json.dumps(event) + '\n')
        if last.get('type') != 'answer':
            raise AssertionError(f'expected an answer, got {last}; raw request saved to '
                                 f'{base}_request.json')
        if EVIDENCE:
            with open(EVIDENCE, 'a', encoding='utf-8') as log:
                log.write(json.dumps({'request': body, 'terminal': last}) + '\n')
        self.page.locator('#stop').wait_for(state='hidden')
        return body, last

    def canvasPrepare(self, prompt, skills=None, selected_skill_id=None,
                      has_fresh_records=None):
        available = self.page.evaluate(
            "() => !!(window.CanvasLibrary && window.CanvasLibrary.prepare)")
        if not available:
            raise AssertionError(
                'Canvas capability is absent: window.CanvasLibrary.prepare is not defined. '
                'Expected the browser registry contract {sources:[{id,title,text}],skillId?}.')
        return self.page.evaluate(
            """async ({prompt, skills, selectedSkillId, hasFreshRecords}) => {
                const events = [];
                const controller = new AbortController();
                const input = {
                  prompt,
                  signal: controller.signal,
                  skills,
                  onStatus: message => events.push({type: 'status', message}),
                  onPreview: source => events.push({
                    type: 'preview', id: source.id,
                    title: source.title, text: source.text
                  })
                };
                if (selectedSkillId != null) input.selectedSkillId = selectedSkillId;
                if (hasFreshRecords != null) input.hasFreshRecords = hasFreshRecords;
                const result = await window.CanvasLibrary.prepare(input);
                return {result, events};
            }""",
            {'prompt': prompt, 'skills': skills or [],
             'selectedSkillId': selected_skill_id,
             'hasFreshRecords': has_fresh_records})

    @staticmethod
    def source_by_title(sources, pattern):
        for source in sources:
            if re.search(pattern, source.get('title', ''), re.I):
                return source
        return None

    @staticmethod
    def source_by_text(sources, *needles):
        for source in sources:
            text = source.get('text', '')
            if all(needle in text for needle in needles):
                return source
        return None

    def records_source(self, sources):
        """Find the fetched deployment snapshot and read it as rows.

        The library returns the snapshot as CSV. Header labels may be the
        operator's labels rather than source keys, so a row is matched on the
        site identifier in any value and the status column by header or value.
        """
        for source in sources:
            text = source.get('text', '')
            if not text.strip():
                continue
            try:
                reader = csv.DictReader(io.StringIO(text))
                rows = list(reader)
            except csv.Error:
                continue
            if not rows:
                continue
            joined = json.dumps(rows)
            if 'renewal_amount_usd' in joined:
                continue
            if sum(1 for site_id in SITES if site_id in joined) < 2:
                continue
            return source, rows, list(reader.fieldnames or [])
        return None, [], []

    @staticmethod
    def row_site(row):
        joined = ' '.join(str(value or '') for value in row.values())
        for site_id in SITES:
            if site_id in joined:
                return site_id
        return None

    @staticmethod
    def row_status(row):
        for key, value in row.items():
            if key and re.search(r'status|state|verification', key, re.I):
                return str(value or '').strip()
        for value in row.values():
            if str(value or '').strip().lower() in ('verified', 'pending'):
                return str(value).strip()
        return None

    def work_object(self, answer):
        obj = answer.get('object')
        self.assertTrue(obj and obj.get('rows'), f'the answer must contain rows: {answer}')
        self.assertTrue(obj.get('fields'), obj)
        return obj


class FixtureContract(unittest.TestCase):
    """The harness itself: CORS, read-only, changing rows, credentials omitted."""

    def setUp(self):
        self.service = SyntheticSiteService()
        self.addCleanup(self.service.stop)

    def test_service_is_cors_read_only_and_changes(self):
        # A browser-style plain GET with Origin, through urllib, proves the
        # service is reachable and carries the CORS headers the page needs.
        request = Request(self.service.url, headers={'Origin': ORIGIN})
        with urlopen(request, timeout=10) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers['Access-Control-Allow-Origin'], '*')
            data = json.loads(response.read())
        rows = walk_array(data, ['result', 'dataset', 'records'])
        self.assertEqual(len(rows), 4)
        self.assertEqual({row['site_id'] for row in rows},
                         {'site_a', 'site_b', 'site_c', 'site_z'})
        self.assertEqual(rows[0]['observed_at'], DAY1_OBSERVED)

        self.service.set_day(2)
        with urlopen(Request(self.service.url, headers={'Origin': ORIGIN}), timeout=10) as response:
            data = json.loads(response.read())
        rows = walk_array(data, ['result', 'dataset', 'records'])
        self.assertEqual({row['site_id'] for row in rows},
                         {'site_a', 'site_b', 'site_c', 'site_d'})
        self.assertNotIn('site_z', {row['site_id'] for row in rows})
        self.assertEqual(rows[0]['observed_at'], DAY2_OBSERVED)

        # Only GET and OPTIONS succeed; writes are refused.
        post = Request(self.service.url, data=b'{}', method='POST')
        with self.assertRaises(HTTPError) as refused:
            urlopen(post, timeout=10)
        self.assertEqual(refused.exception.code, 405)
        self.assertEqual(refused.exception.headers['Allow'], 'GET, OPTIONS')
        refused.exception.close()

        # The browser-side read must not carry credentials. urllib's GET has
        # none; the browser assertions below check the real fetch headers too.
        gets = self.service.gets()
        self.assertTrue(gets)
        for entry in gets:
            self.assertNotIn('authorization', entry['headers'])
            self.assertNotIn('cookie', entry['headers'])

    def test_observed_collection_offers_only_scalar_record_fields(self):
        data = json_route(self.service.url)
        path = ['result', 'dataset', 'records']
        rows = walk_array(data, path)
        collection = observed_collection(rows, path)
        self.assertEqual(collection['path'], path)
        self.assertEqual(len(collection['preview']), 3)
        for record in collection['preview']:
            self.assertTrue(all(scalar(value) for value in record.values()), record)
        self.assertIn('site_id', collection['fields'])
        self.assertIn('status', collection['fields'])
        for envelope in ('dataset', 'records', 'summary', 'regions'):
            self.assertNotIn(envelope, collection['fields'],
                             'an envelope key is not a record field')

    def test_csv_collection_is_root_and_keeps_its_header(self):
        collection = csv_collection(RENEWAL_CSV)
        self.assertEqual(collection['path'], [],
                         'a browser-attached CSV is a root collection')
        self.assertEqual(collection['fields'],
                         ['site_id', 'site_name', 'renewal_date',
                          'renewal_amount_usd', 'renewal_owner'])
        self.assertEqual(len(collection['preview']), 3)
        self.assertEqual(collection['preview'][0]['site_id'], 'site_a')


class CanvasApiContract(CanvasBase):
    """POST /api/canvas/plan and /api/canvas/select, exercised on the real service."""

    def test_plan_returns_an_observed_collection_and_never_invents_fields(self):
        data = json_route(self.service.url)
        rows = walk_array(data, ['result', 'dataset', 'records'])
        collection = observed_collection(rows, ['result', 'dataset', 'records'])
        status, body = request_json('/api/canvas/plan', {
            'task': 'Track the current deployment verification state for each site',
            'collections': [collection],
        })
        if status == 404:
            self.fail('Canvas capability is absent: POST /api/canvas/plan returned 404. '
                      'Expected {name,purpose,path,key,fields:[{source,label}]}.')
        self.assertEqual(status, 200, body[:600])
        plan = json.loads(body)
        self.assertTrue(plan.get('name', '').strip(), plan)
        self.assertTrue(plan.get('purpose', '').strip(), plan)
        self.assertEqual(plan.get('path'), ['result', 'dataset', 'records'],
                         'the plan must point at the array the records came from')
        self.assertIn(plan.get('key'), collection['fields'],
                      f"the key must be an observed field: {plan.get('key')!r}")
        self.assertTrue(plan.get('fields'), plan)
        for field in plan['fields']:
            self.assertIn(field['source'], collection['fields'],
                          f'invented source field: {field!r}')
            self.assertTrue(field['label'].strip(), field)
            self.assertNotRegex(field['label'], r'[”“"]|[,;]\s*$',
                                f'the label must be clean operator-facing text: {field!r}')
        self.assertIn('site_id', {f['source'] for f in plan['fields']})
        self.assertIn('status', {f['source'] for f in plan['fields']})

        # A browser-attached CSV is treated as a root collection.
        csv_plan_status, csv_body = request_json('/api/canvas/plan', {
            'task': 'Review renewal risk per site',
            'collections': [csv_collection(RENEWAL_CSV)],
        })
        self.assertEqual(csv_plan_status, 200, csv_body[:600])
        csv_plan = json.loads(csv_body)
        self.assertEqual(csv_plan.get('path'), [],
                         'a CSV from the browser has an empty (root) path')

    def test_plan_and_select_refuse_invalid_input_instead_of_fabricating(self):
        status, body = request_json('/api/canvas/plan', {'task': 'x', 'collections': []})
        if status == 404:
            self.fail('Canvas capability is absent: POST /api/canvas/plan returned 404.')
        self.assertGreaterEqual(status, 400,
                                f'an empty plan request is an error, not a plan: {body[:300]}')

        catalog = [
            {'id': 'cn_sites', 'kind': 'connector', 'name': 'Site deployments',
             'description': 'Current per-site deployment verification status rows'},
            {'id': 'cn_leads', 'kind': 'connector', 'name': 'Inbound leads',
             'description': 'Lead queue with assigned owner and age in hours'},
            {'id': 'mem_rule', 'kind': 'memory', 'name': 'Renewal clearing rule',
             'description': CONVENTION},
            {'id': 'skl_renewal', 'kind': 'skill', 'name': 'Renewal verification check',
             'description': 'Check renewals against current deployment state'},
            {'id': 'skl_leads', 'kind': 'skill', 'name': 'Lead triage',
             'description': 'Assign or follow up inbound leads by owner and age'},
        ]
        status, body = request_json('/api/canvas/select', {
            'prompt': 'Which January renewals can we clear given deployment state?',
            'catalog': catalog,
        })
        if status == 404:
            self.fail('Canvas capability is absent: POST /api/canvas/select returned 404.')
        self.assertEqual(status, 200, body[:600])
        selected = json.loads(body)
        ids = selected.get('ids')
        self.assertIsInstance(ids, list, selected)
        self.assertEqual(len(ids), len(set(ids)), f'ids must be unique: {ids}')
        self.assertTrue(set(ids) <= {item['id'] for item in catalog}, ids)
        self.assertIn('cn_sites', ids, f'the deployment connector is relevant: {ids}')
        self.assertIn('mem_rule', ids, f'the taught convention is relevant: {ids}')
        self.assertNotIn('cn_leads', ids, f'the lead connector is irrelevant: {ids}')
        self.assertNotIn('skl_leads', ids, f'the lead skill is irrelevant: {ids}')

        # A different job must not drag the deployment connector along.
        status, body = request_json('/api/canvas/select', {
            'prompt': 'Which inbound leads have no assigned owner?',
            'catalog': catalog,
        })
        self.assertEqual(status, 200, body[:600])
        ids = json.loads(body).get('ids')
        self.assertNotIn('cn_sites', ids, f'nothing about deployments was asked: {ids}')
        self.assertNotIn('skl_renewal', ids, f'the renewal skill does not fit: {ids}')

        status, body = request_json('/api/canvas/select', {'prompt': 'x'})
        self.assertGreaterEqual(status, 400,
                                f'a select request without a catalog is an error: {body[:300]}')

    def test_select_and_plan_errors_are_loud(self):
        # The contract says plan/select throw on errors. A server that answers
        # 200 with a default is hiding a broken upstream.
        broken = {'task': 'x', 'collections': [{'path': ['missing'], 'fields': [], 'preview': []}]}
        status, body = request_json('/api/canvas/plan', broken)
        if status == 404:
            self.fail('Canvas capability is absent: POST /api/canvas/plan returned 404.')
        self.assertGreaterEqual(status, 400, body[:400])


def json_route(url):
    with urlopen(Request(url), timeout=10) as response:
        return json.loads(response.read())


class CanvasPrepareContract(CanvasBase):
    """window.CanvasLibrary.prepare: fresh snapshots, memory separation, gating."""

    def test_prepare_returns_fresh_sources_with_snapshot_identity_and_memory_apart(self):
        self.install_connector()
        first = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?')
        result = first['result']
        self.assertIsInstance(result, dict, result)
        sources = result.get('sources')
        self.assertIsInstance(sources, list, result)
        self.assertTrue(sources, 'a relevant saved connector must supply fresh records')
        fetched, day1_rows, _ = self.records_source(sources)
        self.assertIsNotNone(fetched, f'no fetched deployment source: {[s["title"] for s in sources]}')
        day1_status = {self.row_site(row): self.row_status(row) for row in day1_rows}
        self.assertEqual(day1_status,
                         {'site_a': 'verified', 'site_b': 'pending',
                          'site_c': 'verified', 'site_z': 'verified'},
                         day1_status)

        memory = self.source_by_title(sources, r'memory|note|convention|preference|taught')
        self.assertIsNotNone(memory, f'operator memory must be its own source: {[s["title"] for s in sources]}')
        self.assertNotEqual(memory['id'], fetched['id'])
        self.assertIn('blank status is unknown', memory['text'])
        self.assertNotIn('site_id', memory['text'],
                         'operator memory must not be delivered as record rows')

        # onPreview carries only fetched snapshots, never the memory.
        previews = [e for e in first['events'] if e['type'] == 'preview']
        self.assertTrue(previews, 'onPreview must be called after a fetch')
        self.assertTrue(any(p['id'] == fetched['id'] for p in previews),
                        'the preview must be the fetched snapshot, not another source')
        self.assertTrue(all(DAY2_OBSERVED not in p['text'] for p in previews))

        # The next fetch is a new snapshot with a new id and new rows.
        self.service.set_day(2)
        second = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?')
        second_sources = second['result']['sources']
        second_fetched, day2_rows, _ = self.records_source(second_sources)
        self.assertIsNotNone(second_fetched)
        self.assertNotEqual(second_fetched['id'], fetched['id'],
                            'changed snapshot rows must not reuse the older source id')
        day2_status = {self.row_site(row): self.row_status(row) for row in day2_rows}
        self.assertEqual(day2_status,
                         {'site_a': 'pending', 'site_b': 'verified',
                          'site_c': '', 'site_d': 'verified'},
                         day2_status)

        # A fitting skill is selected only with fresh records; the final
        # surface also takes an explicit selectedSkillId.
        skill = {
            'id': 'skl_renewal', 'name': 'Renewal verification check',
            'instructions': 'For each renewal, clear it only when the current deployment '
                            'status is verified; unknown and absent stay uncleared.',
            'outcomes': ['Cleared', 'Uncleared', 'Unknown'],
        }
        gated = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?',
            skills=[skill])
        if gated['result'].get('skillId') is not None:
            self.assertEqual(gated['result']['skillId'], 'skl_renewal', gated['result'])
        self.assertTrue(gated['result']['sources'], gated['result'])

        explicit = self.canvasPrepare(
            'Check these renewals against the current deployment state.',
            skills=[skill], selected_skill_id='skl_renewal', has_fresh_records=True)
        self.assertEqual(explicit['result'].get('skillId'), 'skl_renewal', explicit['result'])
        self.assertEqual(explicit['result'].get('state'), 'complete', explicit['result'])
        self.assertIsInstance(explicit['result'].get('notes'), list)
        self.assertIsInstance(explicit['result'].get('bindings'), list)
        for source in explicit['result']['sources']:
            self.assertTrue(source.get('capabilityId'),
                            f'each source names its saved capability: {source}')
        for binding in explicit['result']['bindings']:
            self.assertIn(binding.get('kind'), ('connector', 'memory'))
            self.assertEqual(binding.get('sourceId'),
                             next((source['id'] for source in explicit['result']['sources']
                                   if source['id'] == binding.get('sourceId')), None))
            self.assertTrue(binding.get('capabilityId'))

        unrelated = self.canvasPrepare(
            'Which inbound leads have no assigned owner?', skills=[skill])
        self.assertIsNone(unrelated['result'].get('skillId'),
                          f'a renewal skill must not constrain lead work: {unrelated["result"]}')

        # No fresh records means no auto-run: an empty array is not an old snapshot.
        with self.service._lock:
            self.service.rows = []
            self.service.observed = '2026-12-17T09:00:00Z'
        empty = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?',
            skills=[skill])
        self.assertIsNone(empty['result'].get('skillId'),
                          'a skill cannot auto-run without fresh records')
        self.assertTrue(all('site_a' not in s['text'] for s in empty['result']['sources']),
                        'no stale record may stand in for an empty snapshot')

        # A skill linked to a missing/turned-off source is refused before
        # inference, with a repair note, not silently run.
        with self.service._lock:
            self.service.rows = [dict(row) for row in DAY2_ROWS]
            self.service.observed = DAY2_OBSERVED
        linked = dict(skill)
        linked['connectorIds'] = ['cap_missing_connector']
        missing = self.canvasPrepare(
            'Check these renewals against the current deployment state.',
            skills=[linked], selected_skill_id='skl_renewal', has_fresh_records=True)
        self.assertIsNone(missing['result'].get('skillId'),
                          'a linked missing source must stop the skill')
        notes = missing['result'].get('notes') or []
        self.assertTrue(any(note.get('kind') == 'unavailable'
                            and note.get('reason') == 'required-missing'
                            for note in notes),
                        f'the missing link must be named with a repair: {notes}')

    def test_unavailable_source_is_not_reported_as_no_match(self):
        self.install_connector()
        active = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?')
        self.assertTrue(any('site_a' in source.get('text', '')
                            for source in active['result']['sources']))

        # The endpoint answers 503: a real status failure, not an empty match.
        self.service.set_available(False)
        before = len(self.service.gets())
        unavailable = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?')
        self.assertGreater(len(self.service.gets()), before,
                           'an unavailable source must still be attempted')
        result = unavailable['result']
        messages = [e['message'] for e in unavailable['events'] if e['type'] == 'status']
        notes = result.get('notes') or []
        reported = ' '.join(messages + [str(note.get('message', '')) for note in notes])
        self.assertRegex(reported, r'unavailable|503|failed',
                         f'an unreachable source must be reported: {messages} {notes}')
        self.assertNotRegex(reported, r'No saved source matched',
                            f'an unreachable source is not a no-match: {messages} {notes}')
        self.assertFalse(any('site_a' in source.get('text', '')
                             for source in result['sources']),
                         'an unavailable source must not fabricate or reuse rows')
        self.assertNotEqual(result.get('state'), 'complete',
                            f'an unavailable source leaves the run incomplete: {result}')

    def test_prepare_omits_irrelevant_capabilities(self):
        self.install_connector()
        # prepare is called on the real registry; no browser ask is involved.
        result = self.canvasPrepare('Which inbound leads have no assigned owner?')['result']
        sources = result.get('sources', [])
        self.assertFalse(
            any('site_id' in source.get('text', '') for source in sources),
            f'lead work must not receive deployment rows: {[s["title"] for s in sources]}')
        self.assertIsNone(result.get('skillId'))


class CanvasDayJourney(CanvasBase):
    """Day 1 learn, day 2 use implicitly, then disable and remove."""

    def test_day1_build_save_teach_and_day2_changed_rows_without_ghosts(self):
        ui = self.ui
        day1_reads = 0

        # ---- Day 1: build from the unfamiliar nested endpoint, inspect, save,
        # teach the durable convention. ---------------------------------------
        self.install_connector()
        day1_reads = len(self.service.gets())
        self.assertGreaterEqual(day1_reads, 1,
                                'inspection must perform a real browser-side GET')

        day1_body, day1_answer = self.ask(DAY1_PROMPT)
        day1_reads = len(self.service.gets())
        self.assertGreaterEqual(day1_reads, 2, 'the day-1 ask must re-fetch current rows')

        day1_sources = day1_body.get('sources') or []
        day1_fetched, day1_rows, _ = self.records_source(day1_sources)
        self.assertIsNotNone(day1_fetched, [s.get('title') for s in day1_sources])
        self.assertEqual(
            {self.row_site(row): self.row_status(row) for row in day1_rows},
            {'site_a': 'verified', 'site_b': 'pending',
             'site_c': 'verified', 'site_z': 'verified'})
        day1_id = day1_fetched.get('id')
        self.assertTrue(day1_id)

        # The day-1 answer is saved work in this profile.
        self.assertTrue(day1_answer.get('object') and day1_answer['object'].get('rows'),
                        f'the day-1 read should produce an editable table: {day1_answer}')
        day1_title = day1_answer['object']['title']
        self.assertGreaterEqual(int(self.page.locator('#library-count').inner_text()), 1,
                                'the day-1 result is in Saved objects')

        # ---- Day 2: external rows change; New work keeps saved capabilities
        # and saved work, but opens a clean conversation. -----------------------
        self.service.set_day(2)
        self.fresh_conversation()
        self.assertGreaterEqual(int(self.page.locator('#library-count').inner_text()), 1,
                                'day-1 saved work must survive the fresh conversation')

        self.attach_text_file('january-renewals.csv', RENEWAL_CSV)
        before = len(self.service.gets())
        day2_body, day2_answer = self.ask(DAY2_PROMPT)
        after = len(self.service.gets())
        self.assertGreaterEqual(after, before + 1,
                                'the day-2 ask must perform a fresh GET of the endpoint')

        gets = self.service.gets()
        last_get = gets[-1]
        self.assertTrue(last_get['path'].startswith('/deployments/current'))
        self.assertNotIn('authorization', last_get['headers'])
        self.assertNotIn('cookie', last_get['headers'])
        self.assertEqual(last_get['headers'].get('origin'), ORIGIN)

        # No conversation carry-over and no stale record context.
        self.assertIsNone(day2_body.get('previous'))
        self.assertEqual(day2_body.get('history'), [])

        request_sources = day2_body.get('sources') or []
        fetched, day2_rows, _ = self.records_source(request_sources)
        self.assertIsNotNone(fetched, [s.get('title') for s in request_sources])
        self.assertEqual(
            {self.row_site(row): self.row_status(row) for row in day2_rows},
            {'site_a': 'pending', 'site_b': 'verified',
             'site_c': '', 'site_d': 'verified'},
            'the fetched source must contain only the current rows')
        self.assertNotIn('site_z', {self.row_site(row) for row in day2_rows})
        self.assertNotEqual(fetched.get('id'), day1_id,
                            'a changed snapshot must not reuse the day-1 id')

        memory = self.source_by_title(request_sources, r'memory|note|convention|preference|taught')
        self.assertIsNotNone(memory,
                            f'operator memory must travel separately: {[s.get("title") for s in request_sources]}')
        self.assertIn('blank status is unknown', memory.get('text', ''))
        self.assertNotEqual(memory.get('id'), fetched.get('id'))
        self.assertNotIn('site_id', memory.get('text', ''))

        renewal = self.source_by_text(request_sources, 'renewal_amount_usd')
        self.assertIsNotNone(renewal, [s.get('title') for s in request_sources])
        for site_id in SITES:
            if site_id == 'site_d':
                continue
            self.assertIn(site_id, renewal.get('text', ''))

        # Nothing from the day-1 snapshot may ride along in any source. The
        # renewal CSV legitimately names site_z; only the deployment snapshot
        # must not carry it (asserted above).
        for source in request_sources:
            self.assertNotIn(DAY1_OBSERVED, source.get('text', ''),
                             f'{source.get("title")!r} carried the day-1 observation time')

        # ---- Exact per-site result and provenance -----------------------------
        obj = self.work_object(day2_answer)
        fields = obj['fields']
        site_col = column(fields, r'^site ?id$|site.?id', 'site id')
        status_col = column(fields, r'status|verification state|deployment state', 'deployment status')
        decision_col = column(fields, r'decision|clear|risk|action|outcome|disposition', 'decision')
        evidence_col = column(fields, r'evidence|reason|provenance', 'evidence')

        rows = obj['rows']
        self.assertEqual(len(rows), 5, f'one row per renewal-list site, got {len(rows)}')
        by_site = {}
        for row in rows:
            cell = row['cells'][site_col]
            match = next((site_id for site_id in SITES if site_id in cell), None)
            self.assertIsNotNone(match, f'no site id in row: {row["cells"]}')
            self.assertNotIn(match, by_site, f'{match} appears more than once: {rows}')
            by_site[match] = row
        self.assertEqual(set(by_site), {'site_a', 'site_b', 'site_c', 'site_z', 'site_e'},
                         f'unexpected row set: {set(by_site)}')
        self.assertNotIn('site_d', by_site,
                         'a deployment row that is not on the renewal list is not a result row')

        def cell(row, index):
            return row['cells'][index].strip()

        self.assertIn('pending', cell(by_site['site_a'], status_col).lower())
        self.assertIn('verified', cell(by_site['site_b'], status_col).lower())
        site_b_decision = cell(by_site['site_b'], decision_col).lower()
        self.assertNotRegex(site_b_decision, r'not clear|unclear|do not clear|hold|block',
                            f'site_b is verified and must not be held: {by_site["site_b"]["cells"]}')
        self.assertRegex(site_b_decision,
                         r'clear|verified|safe|ok|no risk|not at risk|renew',
                         f'site_b is verified and should clear: {by_site["site_b"]["cells"]}')
        for site_id in ('site_a', 'site_c', 'site_z', 'site_e'):
            self.assertIsNone(
                re.fullmatch(
                    r'(cleared|clear|verified|safe|ok|no risk|not at risk)',
                    cell(by_site[site_id], decision_col), re.I),
                f'{site_id} is not verified and must not be cleared: '
                f'{by_site[site_id]["cells"]}')

        # Unknown (a present row with a blank value) is distinct from absence.
        # The status column carries the value actually read; the decision
        # column carries the taught interpretation. A blank status is not an
        # absence, and neither may turn into "verified".
        copper_status = cell(by_site['site_c'], status_col)
        copper_decision = cell(by_site['site_c'], decision_col)
        copper_evidence = cell(by_site['site_c'], evidence_col)
        copper_text = ' | '.join([copper_status, copper_decision, copper_evidence])
        self.assertRegex(copper_text,
                         r'unknown|blank|empty|missing (value|status)|not recorded',
                         f'blank status is unknown, not verified: {by_site["site_c"]["cells"]}')
        self.assertNotIn('verified', (copper_status + ' ' + copper_decision).lower())

        for absent in ('site_z', 'site_e'):
            absent_status = cell(by_site[absent], status_col)
            absent_decision = cell(by_site[absent], decision_col)
            absent_evidence = cell(by_site[absent], evidence_col)
            absent_text = ' | '.join([absent_status, absent_decision, absent_evidence])
            self.assertRegex(absent_text,
                             r'absent|no (current )?(deployment )?record|not (found|present)|no row|missing record',
                             f'{absent} has no row and must read as absent: {by_site[absent]["cells"]}')
            self.assertNotIn('verified', (absent_status + ' ' + absent_decision).lower())
            self.assertNotIn('unknown', absent_decision.lower(),
                             f'absence is not the same as an unknown value: {absent_decision}')
            self.assertNotEqual(absent_evidence, copper_evidence,
                                'no record and a blank record must not share one explanation')

        # Provenance: each row names its sources; the deployment facts point at
        # the fresh snapshot, not at the memory or the older revision.
        fetched_id = fetched.get('id')
        renewal_id = renewal.get('id')
        for site_id, row in by_site.items():
            self.assertTrue(row.get('sources'), f'{site_id} has no source provenance: {row}')
            self.assertIn(renewal_id, row['sources'], f'{site_id} must cite the renewal CSV')
        for site_id in ('site_a', 'site_b', 'site_c'):
            self.assertIn(fetched_id, by_site[site_id]['sources'],
                          f'{site_id} must cite the fresh deployment snapshot')
        self.assertNotIn(day1_id, {sid for row in rows for sid in row.get('sources', [])},
                         'no day-2 row may cite the day-1 snapshot')

        answer_sources = day2_answer.get('sources') or []
        declared = ({sid for row in rows for sid in row.get('sources', [])}
                    | {source.get('id') for source in answer_sources})
        self.assertIn(fetched_id, declared)
        self.assertIn(renewal_id, declared)
        self.assertNotIn(day1_id, declared,
                         'day-2 provenance must not point at the day-1 snapshot')

        # Capture what the operator actually sees for the day-2 result before
        # opening the older saved revision.
        host = self.page.locator('#object-panel')
        if not host.count():
            host = self.page.locator('#object-host')
        host.wait_for()
        base = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            'canvas_day2_display')
        self.page.screenshot(path=base + '.png', full_page=True)
        with open(base + '.txt', 'w', encoding='utf-8') as handle:
            handle.write(host.inner_text())
        displayed = host.evaluate("""el => ({
            inputs: Array.from(el.querySelectorAll('input')).map(input => ({
                label: input.getAttribute('aria-label') || '',
                value: input.value
            })),
            cells: Array.from(el.querySelectorAll('table tr')).map(row =>
                Array.from(row.querySelectorAll('th, td')).map(cell => cell.innerText.trim()))
        })""")
        with open(base + '.json', 'w', encoding='utf-8') as handle:
            json.dump(displayed, handle, indent=2)

        # The old saved revision still holds its own snapshot text and id,
        # readable through Saved objects, while day 2 used a different id.
        self.ui.open_saved_work(day1_title)
        old_sources = self.page.locator('#source-list').evaluate('el => el.textContent')
        self.assertIn('site_z', old_sources,
                      'the day-1 revision keeps the rows it was built from')
        old_ids = self.page.locator('#source-list li').evaluate_all(
            'els => els.map(el => el.id)')
        self.assertIn('source-' + day1_id, old_ids,
                      'the saved revision names the day-1 snapshot')
        self.assertNotIn('source-' + fetched_id, old_ids,
                         'the saved revision must not adopt the day-2 snapshot')

class CanvasSourceLifecycle(CanvasBase):
    """A persisted capability is always the operator's to turn off or delete."""

    def test_disable_then_remove_stops_use(self):
        self.install_connector()
        active = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?')
        active_source, active_rows, _ = self.records_source(active['result']['sources'])
        self.assertIsNotNone(active_source, 'the enabled connector supplies fresh records')
        self.assertEqual(len(active_rows), 4, active_rows)

        self.ui.open_library()
        self.ui.disable_connector(CONNECTOR_NAME)
        before = len(self.service.gets())
        disabled = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?')
        self.assertEqual(len(self.service.gets()), before,
                         'a disabled connector must not be fetched')
        self.assertIsNone(
            self.records_source(disabled['result']['sources'])[0],
            'a disabled connector must not supply records')

        self.ui.remove_connector(CONNECTOR_NAME)
        self.page.reload()
        self.page.locator('#composer').wait_for()
        self.wait_ready()
        self.ui.open_library()
        remaining = self.page.locator('#canvas-library-connectors li').filter(
            has_text=re.compile(re.escape(CONNECTOR_NAME)))
        self.assertEqual(remaining.count(), 0,
                         'a removed connector must not return after reload')
        removed = self.canvasPrepare(
            'Which January renewals can we clear given current deployment state?')
        self.assertIsNone(self.records_source(removed['result']['sources'])[0])
        self.assertIsNone(removed['result'].get('skillId'))


class CanvasPersonaTrials(CanvasBase):
    """Naive prompts from different operator jobs against the same release.

    No prompt names the connector or a skill. The workspace has to discover the
    relevant saved capability from the request alone, and has to leave it alone
    for an unrelated job.
    """

    def test_naive_jobs_use_only_the_capabilities_that_fit(self):
        self.install_connector()
        self.service.set_day(2)
        cases = [
            {
                'job': 'renewal review',
                'prompt': (
                    'For the January renewal review, check each site on the attached '
                    'renewal list against the current deployment state and tell me '
                    'which renewals we can clear. One row per site with the status you '
                    'actually read and the evidence.'),
                'attach': ('january-renewals.csv', RENEWAL_CSV),
                'expect_connector': True,
                'expect_sites': {'site_a', 'site_b', 'site_c', 'site_z', 'site_e'},
            },
            {
                'job': 'deployment incident review',
                'prompt': (
                    'Review the current deployment records and give me one row per '
                    'site, calling out any site whose status is blank or missing.'),
                'attach': None,
                'expect_connector': True,
                'expect_sites': {'site_a', 'site_b', 'site_c', 'site_d'},
            },
            {
                'job': 'asking for the convention itself',
                'prompt': 'What rule do we use before clearing a renewal?',
                'attach': None,
                'expect_connector': False,
                'expect_sites': set(),
                'expect_memory': True,
            },
            {
                'job': 'lead queue (unrelated records)',
                'prompt': (
                    'Which leads have no assigned owner? Give one row per lead with '
                    'the owner and the age in hours.'),
                'attach': ('inbound-leads.csv', LEADS_CSV),
                'expect_connector': False,
                'expect_sites': set(),
            },
        ]

        observed = []
        for case in cases:
            self.fresh_conversation()
            if case['attach']:
                self.attach_text_file(*case['attach'])
            before = len(self.service.gets())
            body, answer = self.ask(case['prompt'])
            reads = len(self.service.gets()) - before
            source_list = body.get('sources') or []
            records_source, records_rows, _ = self.records_source(source_list)
            if case['expect_connector']:
                self.assertGreaterEqual(reads, 1,
                                        f'{case["job"]}: expected a fresh connector read, got {reads}')
                self.assertIsNotNone(records_source,
                                     f'{case["job"]}: the connector records must be present')
                self.assertEqual(len(records_rows), 4, records_rows)
            else:
                self.assertEqual(reads, 0,
                                 f'{case["job"]}: the deployment connector does not fit')
                self.assertIsNone(records_source,
                                  f'{case["job"]}: deployment rows leaked into unrelated work')
            if case.get('expect_memory'):
                memory = self.source_by_title(body.get('sources') or [], r'memory|note|convention|preference|taught')
                self.assertIsNotNone(memory, f'{case["job"]}: the convention is the answer')
                self.assertIn('blank status is unknown', memory.get('text', ''))
            if case['expect_sites']:
                obj = self.work_object(answer)
                text = json.dumps(obj)
                for site_id in case['expect_sites']:
                    self.assertIn(site_id, text, f'{case["job"]}: missing {site_id}')
                if case['job'] == 'deployment incident review':
                    self.assertRegex(text, r'blank|empty|unknown|not recorded',
                                     f'{case["job"]}: a blank status must be distinguished')
                if case['job'] == 'renewal review':
                    fields = obj['fields']
                    site_col = column(fields, r'site.?id', 'site id')
                    decision_col = column(
                        fields, r'decision|clear|risk|action|outcome|disposition', 'decision')
                    cleared = {
                        next(site_id for site_id in SITES
                             if site_id in row['cells'][site_col]): row['cells'][decision_col]
                        for row in obj['rows']
                    }
                    site_b_decision = cleared['site_b'].lower()
                    self.assertNotRegex(site_b_decision,
                                        r'not clear|unclear|do not clear|hold|block',
                                        f'renewal review: site_b must not be held: {cleared}')
                    self.assertRegex(site_b_decision,
                                     r'clear|verified|safe|ok|no risk|not at risk',
                                     f'renewal review: site_b clears: {cleared}')
                    for site_id in ('site_a', 'site_c', 'site_z', 'site_e'):
                        self.assertIsNone(
                            re.fullmatch(
                                r'(cleared|clear|verified|safe|ok|no risk|not at risk)',
                                cleared[site_id], re.I),
                            f'renewal review: {site_id} must not clear: {cleared}')
                if case['job'] == 'lead queue (unrelated records)':
                    fields = obj['fields']
                    lead_col = column(fields, r'lead.?id', 'lead id')
                    owner_col = column(fields, r'owner|assigned', 'owner')
                    rows = {row['cells'][lead_col].strip(): row['cells'][owner_col].strip()
                            for row in obj['rows']}
                    self.assertEqual(set(rows), {'L-901', 'L-902', 'L-903'}, rows)
                    self.assertIn('kai', rows['L-902'].lower())
                    self.assertFalse(rows['L-901'], f'L-901 has no owner: {rows}')
                    self.assertFalse(rows['L-903'], f'L-903 has no owner: {rows}')
                    self.assertIsNone(records_source,
                                      f'{case["job"]}: deployment data leaked')
                    for site_id in SITES:
                        self.assertNotIn(site_id, text,
                                         f'{case["job"]}: deployment data leaked')
            observed.append({'job': case['job'], 'reads': reads,
                             'sources': [s.get('title') for s in body.get('sources') or []]})
        print('\npersona trials: ' + json.dumps(observed, indent=2))


if __name__ == '__main__':
    unittest.main(verbosity=2)
