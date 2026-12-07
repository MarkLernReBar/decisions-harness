"""Canvas library acceptance: the real dialog, real browser, real local model.

Synthetic trial-packet data only. Nothing leaves this machine:

  * the page, the saved endpoints and /api/canvas/{plan,select} are served by a
    tiny harness on loopback;
  * plan and select are decided by the local Qwen3-4B checkpoint already cached
    under ~/Library/Caches/DecisionsHarness/inference, started here on its own
    port and stopped at the end. No live.mjs instance is touched.

Run:  python3 prototype/canvas-library.test.py
Skip is explicit if the model files are absent (the reason is printed).

Contracts exercised: window.CanvasLibrary.init/prepare/openBuild/proposeMemory,
POST /api/canvas/plan and /api/canvas/select shapes, source id prefixes cnx-/mem-,
schema validation, unavailable vs no-match, memory as its own source, use-once.
"""
import json
import os
import re
import secrets
import socket
import subprocess
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.expanduser('~/Library/Caches/DecisionsHarness/inference')
BINARY = os.path.join(CACHE, 'llama-b12962', 'llama-server')
MODEL = os.path.join(CACHE, 'answer4.gguf')
MODEL_NAME = 'Qwen3-4B-Instruct-2507'
MODEL_TIMEOUT = 180

HARNESS = {'requests': [], 'plan_fail': False, 'select_none': False, 'select_drop': 0,
           'sandbox_requests': 0, 'sandbox_cookie_seen': False, 'plain_cookie_seen': False}

# The sandbox session is path-scoped and HttpOnly. The value is generated per run
# and never printed: the browser only proves that it sends it (or does not).
SANDBOX_COOKIE = 'crm_sandbox_session'
SANDBOX_SESSION = secrets.token_hex(16)
SANDBOX_DEALS = [
    {'deal_id': 'D-101', 'deal_name': 'Northwind renewal', 'stage': 'Proposal', 'amount_usd': 48000},
    {'deal_id': 'D-102', 'deal_name': 'Cobalt expansion', 'stage': 'Negotiation', 'amount_usd': 12000},
    {'deal_id': 'D-103', 'deal_name': 'Harborline pilot', 'stage': 'Discovery', 'amount_usd': 9000},
]


def free_port():
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        return probe.getsockname()[1]


# ---------------------------------------------------------------- synthetic data

def trial_rows(offset=0):
    owners = ['Priya Shah', 'Leo Kim', 'Marta Silva']
    states = ['activation call booked', 'activation call not booked']
    rows = []
    for index in range(24):
        number = offset + index
        rows.append({
            'id': 'TR-%03d' % (100 + number),
            'account': ['Northwind Logistics', 'Cobalt Health', 'Harborline Foods',
                        'Meridian Supply', 'Alder Creek Outfitters'][number % 5]
                       + (' %d' % number if offset else ''),
            'owner': owners[number % 3],
            'day_of_trial': (number % 13) + 1,
            'activation_call': states[number % 2],
            'open_opportunity': '' if number % 3 else 'OP-55%02d' % (number % 40),
            'arr_usd': 6000 + number * 500,
        })
    return rows


ROWS = {'phase': 0}


def current_rows():
    rows = trial_rows()
    if ROWS['phase']:
        rows[0] = dict(rows[0], activation_call='activation call booked', owner='Dana Okafor')
    return rows


LARGE_ROWS = [
    {'id': 'LR-%04d' % index, 'account': 'Account %04d with a long trading name' % index,
     'owner': 'Priya Shah', 'amount_usd': 1000 + index}
    for index in range(3000)
]


# ------------------------------------------------------------------- model calls

class Model:
    def __init__(self, port, key):
        self.port = port
        self.key = key

    def complete(self, messages, schema, max_tokens=700):
        body = json.dumps({
            'model': MODEL_NAME,
            'messages': messages,
            'temperature': 0,
            'max_tokens': max_tokens,
            'response_format': {'type': 'json_schema',
                                'json_schema': {'name': 'canvas', 'strict': True, 'schema': schema}},
        }).encode()
        request = urllib.request.Request(
            'http://127.0.0.1:%d/v1/chat/completions' % self.port,
            data=body,
            headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + self.key},
            method='POST')
        with urllib.request.urlopen(request, timeout=120) as response:
            data = json.loads(response.read())
        choice = data['choices'][0]
        if choice.get('finish_reason') != 'stop':
            raise RuntimeError('model stopped before finishing')
        content = choice['message']['content'].strip()
        return json.loads(content)

    def plan(self, payload):
        collections = payload['collections']
        prompt = (
            'You map a saved data source for an operator workspace.\n'
            'Task the operator gave: %s\n'
            'Candidate record collections: %s\n'
            'Choose exactly one collection. Return its path exactly as given. '
            'Name the source in at most 8 words. Purpose is one sentence about the question it answers. '
            'The key is the field that identifies one row. '
            'Map only the fields a reader needs for the task, with short human labels.'
        ) % (payload.get('task') or '(none)', json.dumps(collections))
        schema = {
            'type': 'object',
            'properties': {
                'name': {'type': 'string'},
                'purpose': {'type': 'string'},
                'path': {'type': 'array', 'items': {'type': 'string'}},
                'key': {'type': 'string'},
                'fields': {'type': 'array', 'items': {
                    'type': 'object',
                    'properties': {'source': {'type': 'string'}, 'label': {'type': 'string'}},
                    'required': ['source', 'label'], 'additionalProperties': False}},
            },
            'required': ['name', 'purpose', 'path', 'key', 'fields'],
            'additionalProperties': False,
        }
        return self.complete([{'role': 'system', 'content': 'You answer with JSON only.'},
                              {'role': 'user', 'content': prompt}], schema)

    def select(self, payload):
        catalog = payload['catalog']
        if not catalog:
            return {'ids': []}
        prompt = (
            'Saved items the operator keeps in this browser:\n%s\n\n'
            'The operator asked: %s\n\n'
            'Return the ids of every saved item that would help answer that request. '
            'Include a saved source (kind connector) when its records are the material the request needs, '
            'even when its name differs from the wording of the request. '
            'Include a saved memory when the operator\'s note bears on the request. '
            'Include a saved skill only when its instructions describe the decision the request asks for. '
            'Return an empty list when nothing is relevant. Never invent an id.'
        ) % (json.dumps(catalog), payload['prompt'])
        schema = {
            'type': 'object',
            'properties': {'ids': {'type': 'array', 'maxItems': 6,
                                   'items': {'type': 'string', 'enum': [item['id'] for item in catalog]}}},
            'required': ['ids'],
            'additionalProperties': False,
        }
        return self.complete([{'role': 'system', 'content': 'You answer with JSON only.'},
                              {'role': 'user', 'content': prompt}], schema, max_tokens=200)


# ---------------------------------------------------------------------- harness

class Handler(BaseHTTPRequestHandler):
    server_version = 'canvas-harness/1'

    def log_message(self, *args):
        pass

    def send(self, status, body, content_type='application/json', headers=None):
        raw = body if isinstance(body, bytes) else body.encode()
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-store')
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(raw)

    def sandbox_authorized(self):
        for part in (self.headers.get('Cookie') or '').split(';'):
            name, _, value = part.strip().partition('=')
            if name == SANDBOX_COOKIE and value == SANDBOX_SESSION:
                return True
        return False

    def do_GET(self):
        path = self.path.split('?')[0]
        if path == '/':
            return self.send(200, PAGE, 'text/html; charset=utf-8')
        if path == '/canvas-library.js':
            with open(os.path.join(HERE, 'canvas-library.js'), 'rb') as handle:
                return self.send(200, handle.read(), 'text/javascript; charset=utf-8')
        if path == '/canvas-library.css':
            with open(os.path.join(HERE, 'canvas-library.css'), 'rb') as handle:
                return self.send(200, handle.read(), 'text/css; charset=utf-8')
        if path == '/crm-sandbox':
            return self.send(200, SANDBOX_PAGE, 'text/html; charset=utf-8')
        if path == '/api/crm-sandbox/status':
            return self.send(200, json.dumps({'authorized': self.sandbox_authorized()}))
        if path == '/api/crm-sandbox/deals':
            HARNESS['sandbox_requests'] += 1
            HARNESS['sandbox_cookie_seen'] = self.sandbox_authorized()
            if not self.sandbox_authorized():
                return self.send(401, json.dumps({'error': 'Open the CRM sandbox and authorize read access to reconnect your saved source.'}))
            return self.send(200, json.dumps(SANDBOX_DEALS))
        if path == '/data/deals.json':
            HARNESS['plain_cookie_seen'] = bool(self.headers.get('Cookie'))
            return self.send(200, json.dumps(current_rows()))
        if path == '/data/envelope.json':
            return self.send(200, json.dumps({'meta': {'page': 1}, 'payload': {'records': current_rows()}}))
        if path == '/data/large.json':
            return self.send(200, json.dumps(LARGE_ROWS))
        if path == '/data/empty.json':
            return self.send(200, json.dumps({'payload': {'records': []}}))
        if path == '/data/paged.json':
            return self.send(200, json.dumps({'payload': {'records': current_rows()}, 'has_more': True}))
        if path == '/data/dupes.json':
            rows = current_rows()
            return self.send(200, json.dumps(rows + [dict(rows[0], account='Twin account')]))
        if path == '/data/openapi-locked.json':
            return self.send(200, json.dumps({
                'openapi': '3.1.0',
                'paths': {'/locked/items': {'get': {
                    'operationId': 'listLocked',
                    'security': [{'bearer': []}],
                    'parameters': [{'name': 'page', 'in': 'query', 'type': 'integer'}],
                }}},
            }))
        if path == '/data/openapi-broken.json':
            return self.send(200, json.dumps({
                'openapi': '3.1.0',
                'paths': {'/data/broken.json': {'get': {'operationId': 'listBroken'}}},
            }))
        if path == '/data/broken.json':
            return self.send(500, json.dumps({'error': 'upstream failed'}))
        if path == '/data/openapi.json':
            return self.send(200, json.dumps({
                'openapi': '3.1.0',
                'paths': {'/data/v1/trials': {'get': {'operationId': 'listTrials'}}},
            }))
        if path == '/data/v1/trials':
            return self.send(200, json.dumps(current_rows()))
        if path == '/data/drift.json':
            return self.send(200, json.dumps([{'account': row['account'], 'owner': row['owner']} for row in current_rows()]))
        if path == '/data/table.csv':
            lines = ['id,account,owner,activation_call']
            lines += ['%s,%s,%s,%s' % (row['id'], row['account'], row['owner'], row['activation_call'])
                      for row in current_rows()[:6]]
            return self.send(200, '\r\n'.join(lines) + '\r\n', 'text/csv; charset=utf-8')
        return self.send(404, json.dumps({'error': 'not found'}))

    def do_POST(self):
        path = self.path.split('?')[0]
        length = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(length)
        if path == '/control/advance':
            ROWS['phase'] = 1
            return self.send(200, json.dumps({'phase': 1}))
        if path == '/control/reset':
            ROWS['phase'] = 0
            HARNESS['requests'].clear()
            HARNESS['plan_fail'] = False
            HARNESS['select_none'] = False
            HARNESS['select_drop'] = 0
            return self.send(200, json.dumps({'phase': 0}))
        if path == '/control/select-drop':
            HARNESS['select_drop'] = 2
            return self.send(200, json.dumps({'select_drop': 2}))
        if path == '/control/plan-fail':
            HARNESS['plan_fail'] = True
            return self.send(200, json.dumps({'plan_fail': True}))
        if path == '/control/select-none':
            HARNESS['select_none'] = True
            return self.send(200, json.dumps({'select_none': True}))
        if path == '/api/crm-sandbox/authorize':
            return self.send(200, json.dumps({'authorized': True}), headers={
                'Set-Cookie': '%s=%s; Path=/api/crm-sandbox; HttpOnly; SameSite=Strict' % (SANDBOX_COOKIE, SANDBOX_SESSION)})
        if path == '/api/crm-sandbox/revoke':
            return self.send(200, json.dumps({'authorized': False}), headers={
                'Set-Cookie': '%s=; Path=/api/crm-sandbox; Max-Age=0; HttpOnly; SameSite=Strict' % SANDBOX_COOKIE})
        if path not in ('/api/canvas/plan', '/api/canvas/select'):
            return self.send(404, json.dumps({'error': 'not found'}))
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            return self.send(400, json.dumps({'error': 'bad json'}))
        HARNESS['requests'].append({'path': path, 'body': payload})
        if path == '/api/canvas/select' and HARNESS['select_drop'] > 0:
            # Transport-level failure: close the socket with no response, twice.
            HARNESS['select_drop'] -= 1
            self.close_connection = True
            try:
                self.connection.close()
            except OSError:
                pass
            return
        try:
            if path == '/api/canvas/plan':
                if HARNESS['plan_fail']:
                    raise RuntimeError('the planning model is unavailable')
                result = self.server.model.plan(payload)
                if 'path' not in result or 'key' not in result:
                    raise RuntimeError('model returned no plan')
            else:
                # Route-level stub for the no-match branch: no model call is made.
                result = {'ids': []} if HARNESS['select_none'] else self.server.model.select(payload)
                if not isinstance(result.get('ids'), list):
                    raise RuntimeError('model returned no id list')
        except Exception as error:                        # noqa: BLE001 - reported to the caller
            return self.send(502, json.dumps({'error': str(error)}))
        return self.send(200, json.dumps(result))


PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Canvas library acceptance</title>
<link rel="stylesheet" href="/canvas-library.css">
<script src="/canvas-library.js"></script>
</head><body>
<header>
  <button type="button" class="btn" id="canvas-library">Sources &amp; memory</button>
  <button type="button" id="elsewhere">Elsewhere</button>
</header>
<main><p>Fixture page for the canvas library dialog.</p></main>
<script>window.CanvasLibrary.init();</script>
</body></html>
"""

SANDBOX_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>CRM sandbox</title>
</head><body>
<main>
  <h1>CRM sandbox</h1>
  <p id="access" role="status">Checking access…</p>
  <button id="authorize" type="button">Authorize read access</button>
  <button id="revoke" type="button">Revoke read access</button>
</main>
<script>
async function state() {
  const response = await fetch('/api/crm-sandbox/status', {credentials: 'same-origin', cache: 'no-store', redirect: 'error'});
  const body = await response.json();
  document.getElementById('access').textContent = body.authorized ? 'Read access enabled' : 'Read access off';
}
for (const [id, action] of [['authorize', 'authorize'], ['revoke', 'revoke']]) {
  document.getElementById(id).addEventListener('click', async () => {
    await fetch('/api/crm-sandbox/' + action, {method: 'POST', credentials: 'same-origin',
      headers: {'Content-Type': 'application/json'}, body: '{}', cache: 'no-store', redirect: 'error'});
    await state();
  });
}
state();
</script>
</body></html>
"""


def start_model():
    port = free_port()
    key = 'canvas-acceptance-key'
    process = subprocess.Popen(
        [BINARY, '-m', MODEL, '--alias', MODEL_NAME, '--host', '127.0.0.1',
         '--port', str(port), '--api-key', key, '-c', '4096', '-np', '1'],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.time() + MODEL_TIMEOUT
    while time.time() < deadline:
        if process.poll() is not None:
            raise RuntimeError('the local model process exited during startup')
        try:
            request = urllib.request.Request('http://127.0.0.1:%d/health' % port,
                                             headers={'Authorization': 'Bearer ' + key})
            with urllib.request.urlopen(request, timeout=2) as response:
                if response.status == 200:
                    return process, port, key
        except (urllib.error.URLError, OSError):
            pass
        time.sleep(0.3)
    process.terminate()
    raise RuntimeError('the local model did not become ready in time')


class CanvasLibraryAcceptance(unittest.TestCase):
    model_process = None
    model = None

    @classmethod
    def setUpClass(cls):
        if not (os.path.exists(BINARY) and os.path.exists(MODEL)):
            raise unittest.SkipTest('local llama.cpp checkpoint is not cached; cannot run the acceptance test')
        cls.model_process, port, key = start_model()
        cls.model = Model(port, key)
        cls.server = ThreadingHTTPServer(('127.0.0.1', free_port()), Handler)
        cls.server.model = cls.model
        cls.origin = 'http://127.0.0.1:%d' % cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        if getattr(cls, 'browser', None):
            cls.browser.close()
        if getattr(cls, 'driver', None):
            cls.driver.stop()
        if getattr(cls, 'server', None):
            cls.server.shutdown()
            cls.server.server_close()
        if getattr(cls, 'model_process', None):
            cls.model_process.terminate()
            try:
                cls.model_process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                cls.model_process.kill()

    # ------------------------------------------------------------- helpers

    def setUp(self):
        ROWS['phase'] = 0
        HARNESS['requests'].clear()
        HARNESS['plan_fail'] = False
        HARNESS['select_none'] = False
        HARNESS['select_drop'] = 0
        HARNESS['sandbox_requests'] = 0
        HARNESS['sandbox_cookie_seen'] = False
        HARNESS['plain_cookie_seen'] = False

    def authorize_sandbox(self, page):
        page.goto(self.origin + '/crm-sandbox')
        page.wait_for_function("() => document.getElementById('access').textContent !== 'Checking access…'", timeout=15000)
        page.click('#authorize')
        page.wait_for_function("() => document.getElementById('access').textContent === 'Read access enabled'", timeout=15000)

    def open_dialog(self, page):
        if not page.locator('#canvas-library-dialog').count() or not page.locator('#canvas-library-dialog').is_visible():
            page.click('#canvas-library')
        page.wait_for_selector('#canvas-library-dialog[open]')

    def open_page(self):
        context = self.browser.new_context()
        page = context.new_page()
        page.goto(self.origin + '/')
        return context, page

    def seed(self, page, connectors=None, memories=None):
        library = {'version': 1, 'connectors': connectors or [], 'memories': memories or []}
        page.evaluate("library => localStorage.setItem('operator.canvas.library.v1', JSON.stringify(library))", library)
        page.reload()
        page.wait_for_function("window.CanvasLibrary && document.getElementById('canvas-library')")

    def stored(self, page):
        return page.evaluate("() => JSON.parse(localStorage.getItem('operator.canvas.library.v1') || '{}')")

    def prepare(self, page, prompt, skills=None, skill_id=None, has_fresh_records=False,
                required_connector_ids=None, reserved_source_count=0, reserved_text_chars=0):
        return page.evaluate(
            """async args => {
                const previews = [], statuses = [];
                const input = {
                    prompt: args.prompt,
                    skills: args.skills || [],
                    onStatus: message => statuses.push(message),
                    onPreview: source => previews.push(source)
                };
                if (args.skillId) input.selectedSkillId = args.skillId;
                if (args.hasFreshRecords) input.hasFreshRecords = true;
                if (args.requiredConnectorIds) input.requiredConnectorIds = args.requiredConnectorIds;
                if (args.reservedSourceCount) input.reservedSourceCount = args.reservedSourceCount;
                if (args.reservedTextChars) input.reservedTextChars = args.reservedTextChars;
                const result = await window.CanvasLibrary.prepare(input);
                return {sources: result.sources, skillId: result.skillId || null,
                        state: result.state || null, notes: result.notes || [],
                        bindings: result.bindings || [], statuses, previews};
            }""",
            {'prompt': prompt, 'skills': skills or [], 'skillId': skill_id,
             'hasFreshRecords': has_fresh_records,
             'requiredConnectorIds': required_connector_ids or [],
             'reservedSourceCount': reserved_source_count,
             'reservedTextChars': reserved_text_chars})

    def connector(self, **overrides):
        entry = {
            'id': 'cnx-acceptance',
            'kind': 'connector',
            'name': 'Trial packet',
            'purpose': 'Which trials need attention on the risk call',
            'semantics': 'One row is a trial account for one week.',
            'url': self.origin + '/data/deals.json',
            'path': [],
            'key': 'id',
            'fields': [
                {'source': 'id', 'label': 'Trial'},
                {'source': 'account', 'label': 'Account'},
                {'source': 'owner', 'label': 'Owner'},
                {'source': 'activation_call', 'label': 'Activation call'},
                {'source': 'open_opportunity', 'label': 'Open opportunity'},
            ],
            'disabled': False,
            'useOnce': False,
            'createdAt': '2026-12-01T00:00:00.000Z',
            'updatedAt': '2026-12-01T00:00:00.000Z',
        }
        entry.update(overrides)
        return entry

    def skill(self):
        return {'id': 'skl-triage', 'name': 'Trial risk triage',
                'instructions': 'A trial needs attention when its activation call is not booked and it has no open opportunity. Mark a record unknown when a field is missing.',
                'outcomes': ['Needs attention now', 'Unknown', 'On track']}

    def add_source_through_ui(self, page, url, task, expect_rows=24):
        self.open_dialog(page)
        page.click('#canvas-library-add')
        page.get_by_label('Endpoint URL').fill(url)
        page.get_by_label('What it is for').fill(task)
        page.click('#canvas-library-fetch')
        page.wait_for_selector('#canvas-library-preview table', timeout=120000)
        headline = page.locator('#canvas-library-preview .cl-hint').first.inner_text()
        self.assertRegex(headline, r'\b%d records?\b' % expect_rows)
        page.wait_for_function("document.getElementById('canvas-library-name').value.trim().length > 0", timeout=120000)
        preview = page.evaluate(
            "() => Array.from(document.querySelectorAll('#canvas-library-preview tbody tr')).map("
            "row => Array.from(row.cells).map(cell => cell.textContent).join('|'))"
            ".join(String.fromCharCode(10))")
        self.last_preview = preview
        page.click('#canvas-library-save')
        return headline

    # --------------------------------------------------------------- tests

    def test_a_source_is_fetched_previewed_named_by_the_model_and_saved_on_approval(self):
        context, page = self.open_page()
        try:
            self.add_source_through_ui(page, self.origin + '/data/deals.json',
                                       'Triage the weekly trial packet for the risk call.')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            # The preview showed the real response, not a fixture heading.
            preview_values = self.last_preview
            self.assertIn('Northwind Logistics', preview_values)
            self.assertRegex(preview_values, r'TR-\d{3}')

            saved = self.stored(page)['connectors'][0]
            self.assertEqual(saved['url'], self.origin + '/data/deals.json')
            self.assertEqual(saved['path'], [])
            self.assertTrue(saved['name'].strip(), 'the plan names the source')
            self.assertIn(saved['key'], [field['source'] for field in saved['fields']] +
                          ['id', 'account', 'owner', 'activation_call', 'open_opportunity'])
            self.assertTrue(saved['fields'], 'at least one field is mapped')
            self.assertFalse(saved['disabled'])
            self.assertEqual(saved['mapping'], 'plan', 'a working plan is what names an agent-authored source')

            page.click('#canvas-library-close')
            page.wait_for_selector('#canvas-library-dialog[open]', state='detached')
            self.assertEqual(page.evaluate("document.activeElement.id"), 'canvas-library')
            self.assertEqual(page.evaluate("document.getElementById('canvas-library').dataset.count"), '1')
        finally:
            context.close()

    def test_the_plan_endpoint_receives_only_observed_collections(self):
        context, page = self.open_page()
        try:
            HARNESS['requests'].clear()
            self.add_source_through_ui(page, self.origin + '/data/envelope.json',
                                       'Which trials need attention this week?')
            plans = [item for item in HARNESS['requests'] if item['path'] == '/api/canvas/plan']
            self.assertEqual(len(plans), 1)
            body = plans[0]['body']
            self.assertEqual(body['collections'][0]['path'], ['payload', 'records'])
            self.assertIn('account', body['collections'][0]['fields'])
            self.assertLessEqual(len(body['collections'][0]['preview']), 4)
            self.assertNotIn('meta', json.dumps(body['collections'][0]['fields']))
            saved = self.stored(page)['connectors'][0]
            self.assertEqual(saved['path'], ['payload', 'records'])
        finally:
            context.close()

    def test_prepare_re_reads_the_endpoint_and_never_reuses_an_earlier_snapshot(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector()])
            first = self.prepare(page, "Triage this week's trial packet for the risk call.",
                                 skills=[self.skill()])
            self.assertEqual(len(first['sources']), 1, first['notes'])
            source = first['sources'][0]
            self.assertRegex(source['id'], r'^cnx-[0-9a-f]{8}-')
            self.assertIn('Northwind Logistics', source['text'])
            self.assertIn('Priya Shah', source['text'])
            self.assertTrue(source['text'].startswith('Trial,Account,Owner,Activation call,Open opportunity'))
            self.assertEqual(first['skillId'], 'skl-triage')
            self.assertEqual(len(first['previews']), 1)
            self.assertEqual(first['previews'][0]['id'], source['id'])
            self.assertFalse(any(note['kind'] == 'no-match' for note in first['notes']), first['notes'])
            self.assertEqual(first['bindings'][0]['capabilityId'], 'cnx-acceptance')
            self.assertEqual(first['bindings'][0]['kind'], 'connector')
            self.assertEqual(first['bindings'][0]['sourceId'], source['id'])
            self.assertEqual(source['capabilityId'], 'cnx-acceptance')

            request = urllib.request.Request(self.origin + '/control/advance', data=b'', method='POST')
            urllib.request.urlopen(request, timeout=10).read()

            second = self.prepare(page, "Triage this week's trial packet for the risk call.",
                                  skills=[self.skill()])
            self.assertNotEqual(second['sources'][0]['id'], source['id'])
            self.assertIn('Dana Okafor', second['sources'][0]['text'])
            self.assertNotIn('Priya Shah\n', second['sources'][0]['text'].split('\n')[1])
            self.assertEqual(second['skillId'], 'skl-triage')
        finally:
            context.close()

    def test_an_unreachable_endpoint_is_unavailable_not_an_empty_match(self):
        context, page = self.open_page()
        try:
            dead = 'http://127.0.0.1:%d/data/deals.json' % free_port()
            self.seed(page, connectors=[self.connector(url=dead)])
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(result['sources'], [])
            kinds = [note['kind'] for note in result['notes']]
            self.assertIn('unavailable', kinds)
            self.assertNotIn('no-match', kinds)
            messages = ' '.join(result['statuses'])
            self.assertIn('unavailable', messages)
            self.assertIn('CORS', ' '.join(note['message'] for note in result['notes']))
            self.assertNotIn('No saved source matched', messages)
            self.assertEqual(result['skillId'], None)
        finally:
            context.close()

    def test_a_moved_identity_field_is_a_schema_change(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector(url=self.origin + '/data/drift.json')])
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(result['sources'], [])
            joined = ' '.join(note['message'] for note in result['notes'])
            self.assertRegex(joined, r'identity field "id" is missing')
            self.assertNotIn('no-match', [note['kind'] for note in result['notes']])
        finally:
            context.close()

    def test_an_empty_saved_location_is_reported_as_empty(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector(
                url=self.origin + '/data/empty.json', path=['payload', 'records'])])
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(result['sources'], [])
            self.assertIn('empty', ' '.join(note['message'] for note in result['notes']))
        finally:
            context.close()

    def test_no_relevant_saved_item_reports_no_match(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector()])
            # Route-level stub: the selector returns no ids, so the no-match branch
            # is exercised without depending on this model's mood.
            urllib.request.urlopen(urllib.request.Request(
                self.origin + '/control/select-none', data=b'', method='POST'), timeout=10).read()
            result = self.prepare(page, 'Draft a hiring plan for a support engineer next quarter.')
            self.assertEqual(result['sources'], [])
            self.assertEqual(result['notes'][0]['kind'], 'no-match')
            self.assertIn('No saved source matched this request.', result['statuses'])
            self.assertTrue(result['notes'][0]['repair'])
        finally:
            context.close()

    def test_memory_is_editable_and_travels_as_its_own_source(self):
        context, page = self.open_page()
        try:
            self.open_dialog(page)
            page.click('#canvas-library-memory-add')
            memory = page.locator('#canvas-library-memory-draft')
            memory.get_by_label('Note name', exact=True).fill('Owner policy')
            memory.get_by_label('Note', exact=True).fill('Priya Shah owns every renewal; escalate to her, never to Leo Kim.')
            page.click('#canvas-library-memory-save')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            self.assertEqual(self.stored(page)['memories'][0]['name'], 'Owner policy')

            HARNESS['requests'].clear()
            result = self.prepare(page, 'Who owns renewals, and who should I escalate to?')
            catalog = HARNESS['requests'][0]['body']['catalog']
            memory_entries = [entry for entry in catalog if entry['kind'] == 'memory']
            self.assertEqual(memory_entries[0]['description'], 'Operator memory · Priya Shah owns every renewal; escalate to her, never to Leo Kim.')
            self.assertTrue(all(source['id'].startswith('mem-') for source in result['sources']))
            if result['sources']:
                self.assertEqual(result['sources'][0]['title'], 'Memory · Owner policy')
                self.assertIn('never to Leo Kim', result['sources'][0]['text'])
                self.assertEqual(result['previews'], [])

            self.open_dialog(page)
            page.get_by_role('button', name='Disable Owner policy').click()
            self.assertTrue(self.stored(page)['memories'][0]['disabled'])
            HARNESS['requests'].clear()
            self.prepare(page, 'Who owns renewals?')
            self.assertEqual(HARNESS['requests'], [], 'a disabled memory is not even offered')

            page.get_by_role('button', name='Enable Owner policy').click()
            page.get_by_role('button', name='Remove Owner policy').click()
            self.assertEqual(self.stored(page)['memories'], [])
        finally:
            context.close()

    def test_a_use_once_source_is_turned_off_after_it_was_used(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector()])
            self.open_dialog(page)
            page.get_by_role('button', name='Use once Trial packet').click()
            self.assertTrue(self.stored(page)['connectors'][0]['useOnce'])
            page.click('#canvas-library-close')
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(len(result['sources']), 1)
            saved = self.stored(page)['connectors'][0]
            self.assertTrue(saved['disabled'])
            self.assertFalse(saved['useOnce'])
            self.assertTrue(any(note['kind'] == 'used-once' for note in result['notes']))
        finally:
            context.close()

    def test_open_build_prefills_fetches_and_still_needs_approval(self):
        context, page = self.open_page()
        try:
            opened = page.evaluate("url => window.CanvasLibrary.openBuild({url, task: 'Which trials need attention?'})",
                                   self.origin + '/data/deals.json')
            self.assertTrue(opened)
            page.wait_for_selector('#canvas-library-dialog[open]')
            self.assertEqual(page.get_by_label('Endpoint URL').input_value(), self.origin + '/data/deals.json')
            self.assertEqual(page.get_by_label('What it is for').input_value(), 'Which trials need attention?')
            page.wait_for_selector('#canvas-library-preview table', timeout=120000)
            self.assertEqual(self.stored(page).get('connectors', []), [], 'nothing is saved before approval')
            page.click('#canvas-library-save')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            self.assertEqual(len(self.stored(page)['connectors']), 1)

            page.evaluate("() => window.CanvasLibrary.openBuild({url: 'http://example.test/rows'})")
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.includes('Plain http')")
            page.click('#canvas-library-cancel')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent === 'Nothing was saved.'")
            self.assertTrue(page.locator('#canvas-library-draft').is_hidden())
        finally:
            context.close()

    def test_propose_memory_prefills_an_editable_note(self):
        context, page = self.open_page()
        try:
            opened = page.evaluate("() => window.CanvasLibrary.proposeMemory({text: 'Escalate renewals to Priya Shah. Never route them to Leo Kim.'})")
            self.assertTrue(opened)
            page.wait_for_selector('#canvas-library-dialog[open]')
            memory = page.locator('#canvas-library-memory-draft')
            self.assertEqual(memory.get_by_label('Note', exact=True).input_value(),
                             'Escalate renewals to Priya Shah. Never route them to Leo Kim.')
            self.assertTrue(memory.get_by_label('Note name', exact=True).input_value())
            self.assertEqual(self.stored(page).get('memories', []), [])
            page.click('#canvas-library-memory-save')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            self.assertIn('Escalate renewals', self.stored(page)['memories'][0]['text'])
        finally:
            context.close()

    def test_unsafe_addresses_are_refused_before_any_fetch(self):
        context, page = self.open_page()
        try:
            page.click('#canvas-library')
            page.wait_for_selector('#canvas-library-dialog[open]')
            page.click('#canvas-library-add')
            for address, expected in [
                ('http://example.test/rows', 'Plain http is only allowed'),
                ('javascript:alert(1)', 'Use https'),
                ('https://user:secret@example.test/rows', 'never sends credentials'),
                ('https://example.test/rows?access_token=abc', 'must not store a secret'),
                ('file:///etc/passwd', 'Use https'),
            ]:
                page.get_by_label('Endpoint URL').fill(address)
                page.click('#canvas-library-fetch')
                page.wait_for_function(
                    "expected => document.getElementById('canvas-library-status').textContent.includes(expected)",
                    arg=expected)
                self.assertTrue(page.locator('#canvas-library-preview').is_hidden())
            self.assertEqual(self.stored(page).get('connectors', []), [])
        finally:
            context.close()

    def test_a_large_snapshot_is_labelled_partial_and_stays_inside_the_source_budget(self):
        context, page = self.open_page()
        try:
            self.add_source_through_ui(page, self.origin + '/data/large.json',
                                       'Which accounts are open this quarter?', expect_rows=3000)
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            page.click('#canvas-library-close')
            result = self.prepare(page, 'Which accounts are open this quarter?')
            source = result['sources'][0]
            self.assertLessEqual(len(source['text']), 40000)
            self.assertRegex(source['title'], r'\d+ of 3000 rows$')
            self.assertTrue(any(note['kind'] == 'truncated' for note in result['notes']))
        finally:
            context.close()

    def test_csv_snapshot_from_an_endpoint_is_root_and_quoted_on_the_way_out(self):
        context, page = self.open_page()
        try:
            self.add_source_through_ui(page, self.origin + '/data/table.csv',
                                       'Which trials have no activation call booked?', expect_rows=6)
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            saved = self.stored(page)['connectors'][0]
            self.assertEqual(saved['path'], [])
            page.click('#canvas-library-close')
            result = self.prepare(page, 'Which trials have no activation call booked?')
            self.assertEqual(len(result['sources']), 1)
            self.assertTrue(result['sources'][0]['id'].startswith('cnx-'))
        finally:
            context.close()

    def test_the_dialog_is_accessible_and_escape_returns_focus(self):
        context, page = self.open_page()
        try:
            launcher = page.locator('#canvas-library')
            self.assertEqual(launcher.get_attribute('aria-haspopup'), 'dialog')
            self.assertEqual(launcher.get_attribute('aria-controls'), 'canvas-library-dialog')
            launcher.click()
            dialog = page.get_by_role('dialog', name='Sources and memory')
            self.assertTrue(dialog.is_visible())
            self.assertIsNotNone(dialog.get_attribute('open'))
            page.click('#canvas-library-add')
            draft = page.locator('#canvas-library-draft')
            for label in ['Endpoint URL', 'What it is for', 'Source name', 'Purpose',
                          'What the records mean', 'Identity field']:
                self.assertEqual(draft.get_by_label(label, exact=True).count(), 1, label)
            self.assertEqual(page.get_by_role('button', name='Cancel', exact=True).count() >= 1, True)
            self.assertEqual(page.get_by_role('button', name='Save source', exact=True).count(), 1)
            page.keyboard.press('Escape')
            page.wait_for_selector('#canvas-library-dialog[open]', state='detached')
            self.assertEqual(page.evaluate("document.activeElement.id"), 'canvas-library')
        finally:
            context.close()

    def test_a_saved_skill_never_overrides_an_explicit_choice(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector()])
            other = {'id': 'skl-brief', 'name': 'Renewal brief', 'instructions': 'Draft a renewal brief.', 'outcomes': ['Go', 'No go']}
            result = self.prepare(page, 'Run the renewal brief for this packet',
                                  skills=[self.skill(), other], skill_id='skl-brief',
                                  has_fresh_records=True)
            self.assertEqual(result['skillId'], 'skl-brief')
            self.assertTrue(all(source['id'].startswith(('cnx-', 'mem-')) for source in result['sources']))
        finally:
            context.close()


    def test_a_linked_skill_does_not_run_when_its_source_is_off(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector(disabled=True)])
            result = self.prepare(page, 'Triage the packet with the saved rule',
                                  skills=[self.skill()], skill_id='skl-triage',
                                  required_connector_ids=['cnx-acceptance'])
            self.assertEqual(result['sources'], [])
            self.assertIsNone(result['skillId'])
            self.assertEqual(result['state'], 'incomplete')
            self.assertEqual(result['notes'][0]['reason'], 'required-missing')
            self.assertIn('turned off', result['notes'][0]['message'])
            self.assertIn('unavailable', (' '.join(result['statuses']) + ' ' + result['notes'][0]['message']).lower())
        finally:
            context.close()

    def test_a_dropped_selector_connection_does_not_kill_day_two(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector()])
            urllib.request.urlopen(urllib.request.Request(
                self.origin + '/control/select-drop', data=b'', method='POST'), timeout=10).read()
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(result['sources'], [])
            self.assertEqual(result['state'], 'incomplete')
            note = result['notes'][0]
            self.assertEqual(note['reason'], 'network')
            self.assertIn('could not be reached', note['message'])
            self.assertTrue(note['repair'])
            # The page is still alive and a later request works normally.
            self.assertTrue(page.evaluate("Boolean(window.CanvasLibrary)"))
            again = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(len(again['sources']), 1)
            self.assertEqual(again['state'], 'complete')
        finally:
            context.close()

    def test_attached_sources_consume_run_slots_and_never_overflow_the_protocol(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector()])
            # 16 records are already attached, so a linked source cannot be added.
            result = self.prepare(page, 'Triage the packet with the saved rule',
                                  skills=[self.skill()], skill_id='skl-triage',
                                  required_connector_ids=['cnx-acceptance'],
                                  reserved_source_count=16)
            self.assertEqual(result['sources'], [])
            self.assertEqual(result['state'], 'incomplete')
            dropped = [note for note in result['notes'] if note['kind'] == 'limit']
            self.assertEqual(len(dropped), 1, result['notes'])
            self.assertEqual(dropped[0]['reason'], 'capacity')
            self.assertEqual(dropped[0]['id'], 'cnx-acceptance')
            self.assertIn('16 attached sources', dropped[0]['message'])
            self.assertTrue(dropped[0]['repair'])
            # The run is still usable: relax the reservation and it reads again.
            again = self.prepare(page, 'Triage the packet with the saved rule',
                                 skills=[self.skill()], skill_id='skl-triage',
                                 required_connector_ids=['cnx-acceptance'],
                                 reserved_source_count=2)
            self.assertEqual(len(again['sources']), 1)
        finally:
            context.close()

    def test_a_partial_page_cannot_be_saved_and_says_how_to_repair_it(self):
        context, page = self.open_page()
        try:
            self.open_dialog(page)
            page.click('#canvas-library-add')
            page.get_by_label('Endpoint URL').fill(self.origin + '/data/paged.json')
            page.get_by_label('What it is for').fill('Which trials need attention?')
            page.click('#canvas-library-fetch')
            page.wait_for_selector('#canvas-library-preview table', timeout=120000)
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.includes('more rows exist')")
            self.assertTrue(page.locator('#canvas-library-save').is_disabled())
            status = page.locator('#canvas-library-status').inner_text()
            self.assertIn('has_more', status)
            self.assertIn('returns every row in one response', status)
            self.assertEqual(self.stored(page).get('connectors', []), [])
        finally:
            context.close()

    def test_duplicate_identity_fails_closed_before_inference(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector(url=self.origin + '/data/dupes.json')])
            HARNESS['requests'].clear()
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(result['sources'], [])
            self.assertEqual(result['state'], 'incomplete')
            note = result['notes'][0]
            self.assertEqual(note['reason'], 'duplicate-key')
            self.assertIn('TR-100', note['message'])
            self.assertIn('unique per row', note['repair'])
            # The model was asked to choose a source, but no inference ran on rows.
            self.assertEqual(result['skillId'], None)
        finally:
            context.close()

    def test_a_failed_plan_is_labelled_manual_setup_and_saved_as_such(self):
        context, page = self.open_page()
        try:
            urllib.request.urlopen(urllib.request.Request(
                self.origin + '/control/plan-fail', data=b'', method='POST'), timeout=10).read()
            self.open_dialog(page)
            page.click('#canvas-library-add')
            page.get_by_label('Endpoint URL').fill(self.origin + '/data/deals.json')
            page.get_by_label('What it is for').fill('Which trials need attention?')
            page.click('#canvas-library-fetch')
            page.wait_for_selector('#canvas-library-preview table', timeout=120000)
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.includes('Manual setup')")
            status = page.locator('#canvas-library-status').inner_text()
            self.assertIn('could not plan this source', status)
            note = page.locator('#canvas-library-plan-note').inner_text()
            self.assertIn('Manual setup', note)
            self.assertIn('not chosen for you', note)
            page.click('#canvas-library-save')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            saved = self.stored(page)['connectors'][0]
            self.assertEqual(saved['mapping'], 'manual')
            self.assertIn('mapped by hand', page.locator('#canvas-library-connectors').inner_text())
            urllib.request.urlopen(urllib.request.Request(
                self.origin + '/control/reset', data=b'', method='POST'), timeout=10).read()
        finally:
            context.close()

    def test_a_private_local_export_is_saved_and_refreshed_without_the_network(self):
        script = """
            window.CANVAS_FILE_STATE = {
              permission: 'granted',
              reads: [], forgets: [], regrants: 0,
              rows: [
                {id: 'T-1', account: 'Northwind Logistics', owner: 'Priya Shah', day_of_trial: 3},
                {id: 'T-2', account: 'Cobalt Health', owner: 'Leo Kim', day_of_trial: 9},
                {id: 'T-3', account: 'Harborline Foods', owner: 'Marta Silva', day_of_trial: 12}
              ]
            };
            const localFile = {
              supported() { return true; },
              async pick() {
                return {id: 'fsrc-0123456789abcdef0123', name: 'trials.json', size: 900, lastModified: 1};
              },
              async read(id) {
                window.CANVAS_FILE_STATE.reads.push(id);
                if (window.CANVAS_FILE_STATE.permission !== 'granted') {
                  const error = new Error('This page no longer has permission to read "trials.json".');
                  error.name = 'CanvasFileSourceError';
                  error.code = 'needs-permission';
                  error.action = 'Reopen permission';
                  throw error;
                }
                return {
                  text: JSON.stringify(window.CANVAS_FILE_STATE.rows),
                  name: 'trials.json', size: 900, lastModified: 1, contentType: 'application/json'
                };
              },
              async regrant(id) {
                window.CANVAS_FILE_STATE.regrants += 1;
                window.CANVAS_FILE_STATE.permission = 'granted';
                return {permission: 'granted'};
              },
              async permissionState() { return window.CANVAS_FILE_STATE.permission; },
              async forget(id) { window.CANVAS_FILE_STATE.forgets.push(id); return true; }
            };
            window.CanvasLocalFile = localFile;
            window.CanvasFileSource = localFile;
        """
        context = self.browser.new_context()
        page = context.new_page()
        page.add_init_script(script)
        try:
            page.goto(self.origin + '/')
            page.wait_for_function("window.CanvasLibrary && window.CanvasLocalFile")
            HARNESS['requests'].clear()
            self.open_dialog(page)
            page.click('#canvas-library-add')
            page.click('#canvas-library-kind-file')
            self.assertTrue(page.locator('#canvas-library-file-row').is_visible())
            self.assertTrue(page.locator('#canvas-library-url-row').is_hidden())
            page.get_by_label('What it is for').fill('Which trials need attention this week?')
            page.click('#canvas-library-file-pick')
            page.wait_for_selector('#canvas-library-preview table', timeout=120000)
            preview = page.evaluate(
                "() => Array.from(document.querySelectorAll('#canvas-library-preview tbody tr')).map("
                "row => Array.from(row.cells).map(cell => cell.textContent).join('|'))"
                ".join(String.fromCharCode(10))")
            self.assertIn('Northwind Logistics', preview)
            page.wait_for_function("document.getElementById('canvas-library-name').value.trim().length > 0", timeout=120000)
            self.assertIn('trials.json', page.locator('#canvas-library-file-name').inner_text())
            # The local read goes through the same planning route as an endpoint.
            plan_requests = [item for item in HARNESS['requests'] if item['path'] == '/api/canvas/plan']
            self.assertEqual(len(plan_requests), 1)
            self.assertIn('account', plan_requests[0]['body']['collections'][0]['fields'])
            page.click('#canvas-library-save')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            saved = self.stored(page)['connectors'][0]
            self.assertEqual(saved['kind'], 'file')
            self.assertEqual(saved['locator'], 'fsrc-0123456789abcdef0123')
            self.assertEqual(saved['url'], '')
            self.assertNotIn('provenance', saved)
            self.assertNotIn('lastModified', saved)
            listing = page.locator('#canvas-library-connectors').inner_text()
            self.assertIn('local file trials.json', listing)
            self.assertIn('Read locally each run', listing)

            # Reload, read fresh rows, never the network.
            page.reload()
            page.wait_for_function("window.CanvasLibrary && window.CanvasLocalFile")
            first = self.prepare(page, 'Which trials need attention this week?')
            self.assertEqual(len(first['sources']), 1)
            self.assertIn('Northwind Logistics', first['sources'][0]['text'])
            reads_after_first = page.evaluate("() => window.CANVAS_FILE_STATE.reads.length")

            page.evaluate("""() => {
                window.CANVAS_FILE_STATE.rows = [
                  {id: 'T-9', account: 'Dana Okafor Logistics', owner: 'Dana Okafor', day_of_trial: 1}
                ];
            }""")
            second = self.prepare(page, 'Which trials need attention this week?')
            self.assertIn('Dana Okafor', second['sources'][0]['text'])
            self.assertNotEqual(second['sources'][0]['id'], first['sources'][0]['id'])
            self.assertGreater(page.evaluate("() => window.CANVAS_FILE_STATE.reads.length"), reads_after_first)

            # Lost permission becomes an actionable note, not a silent empty source.
            page.evaluate("() => { window.CANVAS_FILE_STATE.permission = 'prompt'; }")
            denied = self.prepare(page, 'Which trials need attention this week?')
            self.assertEqual(denied['sources'], [])
            note = denied['notes'][0]
            self.assertEqual(note['reason'], 'needs-permission')
            self.assertEqual(note['action'], 'Reopen permission')
            self.assertIn('Reopen permission', note['repair'])
            self.assertEqual(self.stored(page)['connectors'][0]['locator'], 'fsrc-0123456789abcdef0123',
                             'the source is kept for a retry')
            self.open_dialog(page)
            page.get_by_role('button', name='Reopen permission for ' + saved['name']).click()
            page.wait_for_function("window.CANVAS_FILE_STATE.regrants > 0")
            again = self.prepare(page, 'Which trials need attention this week?')
            self.assertEqual(len(again['sources']), 1)

            # Removing the source releases the handle.
            self.open_dialog(page)
            page.get_by_role('button', name='Remove ' + saved['name']).click()
            page.wait_for_function("window.CANVAS_FILE_STATE.forgets.length > 0")
            self.assertEqual(self.stored(page)['connectors'], [])
        finally:
            context.close()

    def test_lineage_survives_reload_and_is_cleared_by_a_manual_endpoint_change(self):
        context = self.browser.new_context()
        page = context.new_page()
        page.add_init_script("""
            window.CanvasAPI = {
              async resolve(input) {
                if (!input.document || !input.document.openapi) return null;
                return {url: '/data/v1/trials', operation: 'GET /data/v1/trials — List trials'};
              }
            };
        """)
        try:
            page.goto(self.origin + '/')
            page.wait_for_function("window.CanvasLibrary && window.CanvasAPI")
            self.add_source_through_ui(page, self.origin + '/data/openapi.json',
                                       'Triage the weekly trial packet for the risk call.')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            saved = self.stored(page)['connectors'][0]
            self.assertEqual(saved['url'], self.origin + '/data/v1/trials')
            self.assertEqual(saved['provenance']['descriptionUrl'], self.origin + '/data/openapi.json')
            self.assertEqual(saved['provenance']['operation'], 'GET /data/v1/trials — List trials')
            listing = page.locator('#canvas-library-connectors').inner_text()
            self.assertIn('Via GET /data/v1/trials — List trials from ' + self.origin + '/data/openapi.json', listing)

            # Save, then reload the whole page: lineage is part of the local definition.
            page.reload()
            page.wait_for_function("window.CanvasLibrary")
            self.open_dialog(page)
            listing = page.locator('#canvas-library-connectors').inner_text()
            self.assertIn('GET /data/v1/trials — List trials', listing)
            self.assertIn(self.origin + '/data/openapi.json', listing)

            page.get_by_role('button', name='Edit ' + saved['name']).click()
            provenance = page.locator('#canvas-library-provenance')
            self.assertTrue(provenance.is_visible())
            self.assertIn('GET /data/v1/trials — List trials', provenance.inner_text())
            self.assertIn(self.origin + '/data/openapi.json', provenance.inner_text())
            self.assertIn('clears this lineage', provenance.inner_text())

            # Point it at a plain data address by hand: the old lineage must not survive.
            page.get_by_label('Endpoint URL').fill(self.origin + '/data/deals.json')
            page.click('#canvas-library-fetch')
            # An edit draft already holds the old name, so wait for the read itself.
            page.wait_for_function(
                "() => /^(Read \\d+ records|Manual setup)/.test(document.getElementById('canvas-library-status').textContent)",
                timeout=120000)
            self.assertTrue(provenance.is_hidden())
            page.click('#canvas-library-save')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            changed = self.stored(page)['connectors'][0]
            self.assertEqual(changed['url'], self.origin + '/data/deals.json')
            self.assertNotIn('provenance', changed)
            self.assertNotIn('Via ', page.locator('#canvas-library-connectors').inner_text())

            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(len(result['sources']), 1)
            self.assertNotIn('openapi.json', result['sources'][0]['text'])
        finally:
            context.close()

    def test_an_openapi_description_resolves_to_the_data_endpoint_and_is_saved_that_way(self):
        context = self.browser.new_context()
        page = context.new_page()
        page.add_init_script("""
            window.CanvasAPI = {
              calls: [],
              async resolve(input) {
                this.calls.push({url: input.url, task: input.task, openapi: Boolean(input.document && input.document.openapi)});
                if (!input.document || !input.document.openapi) return null;
                return {url: '/data/v1/trials', operation: 'listTrials'};
              }
            };
        """)
        try:
            page.goto(self.origin + '/')
            page.wait_for_function("window.CanvasLibrary && window.CanvasAPI")
            self.open_dialog(page)
            page.click('#canvas-library-add')
            page.get_by_label('Endpoint URL').fill(self.origin + '/data/openapi.json')
            page.get_by_label('What it is for').fill('Triage the weekly trial packet for the risk call.')
            page.click('#canvas-library-fetch')
            page.wait_for_selector('#canvas-library-preview table', timeout=120000)
            page.wait_for_function("document.getElementById('canvas-library-name').value.trim().length > 0", timeout=120000)
            plan_note = page.evaluate("document.getElementById('canvas-library-plan-note').textContent")
            self.assertIn('via listTrials', plan_note)
            self.assertEqual(page.get_by_label('Endpoint URL').input_value(), self.origin + '/data/v1/trials')
            page.click('#canvas-library-save')
            page.wait_for_function("document.getElementById('canvas-library-status').textContent.startsWith('Saved')")
            saved = self.stored(page)['connectors'][0]
            self.assertEqual(saved['url'], self.origin + '/data/v1/trials')
            resolved = page.evaluate("() => window.CanvasAPI.calls")
            self.assertEqual(resolved[0]['url'], self.origin + '/data/openapi.json')
            self.assertTrue(resolved[0]['openapi'])
            page.click('#canvas-library-close')
            # The saved address is data, so a later run reads it directly and still gets rows.
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(len(result['sources']), 1)
            self.assertIn('TR-100', result['sources'][0]['text'])
            self.assertTrue(result['sources'][0]['id'].startswith('cnx-'))
        finally:
            context.close()

    def _description_context(self, script):
        context = self.browser.new_context()
        page = context.new_page()
        page.add_init_script(script)
        page.goto(self.origin + '/')
        page.wait_for_function("window.CanvasLibrary && window.CanvasAPI")
        return context, page

    def _fetch_description(self, page, address):
        self.open_dialog(page)
        page.click('#canvas-library-add')
        page.get_by_label('Endpoint URL').fill(self.origin + address)
        page.get_by_label('What it is for').fill('Which items do we have on file?')
        page.click('#canvas-library-fetch')
        page.wait_for_function("document.getElementById('canvas-library-status').textContent.includes('Used the address you entered')",
                               timeout=120000)

    def test_a_description_with_no_usable_read_is_refused_with_its_reason(self):
        script = """
            window.CanvasAPI = {
              async resolve(input) {
                if (!input.document || !input.document.openapi) return null;
                if (input.document.paths && input.document.paths['/locked/items']) {
                  const error = new Error('This API description documents no read operation this page can call anonymously on its own origin.');
                  error.name = 'CanvasAPIUnsupported';
                  error.reason = 'unsupported';
                  error.rejected = [{id: 'listLocked', reason: 'authenticated'}];
                  throw error;
                }
                return null;
              }
            };
        """
        context, page = self._description_context(script)
        try:
            self._fetch_description(page, '/data/openapi-locked.json')
            note = page.locator('#canvas-library-plan-note').inner_text()
            self.assertIn('Used the address you entered', note)
            self.assertIn('documents no read operation', note)
            self.assertTrue(page.locator('#canvas-library-save').is_disabled())
            self.assertEqual(page.locator('#canvas-library-preview table').count(), 0,
                             'a description is not shown as a records table')
            self.assertEqual(page.get_by_label('Endpoint URL').input_value(),
                             self.origin + '/data/openapi-locked.json')
            self.assertEqual(self.stored(page).get('connectors', []), [])
        finally:
            context.close()

    def test_a_resolved_read_that_fails_is_refused_not_saved_over_the_description(self):
        script = """
            window.CanvasAPI = {
              async resolve(input) {
                if (!input.document || !input.document.openapi) return null;
                if (input.document.paths && input.document.paths['/data/broken.json']) {
                  return {url: '/data/broken.json', operation: 'GET /data/broken.json — List broken items'};
                }
                return null;
              }
            };
        """
        context, page = self._description_context(script)
        try:
            self._fetch_description(page, '/data/openapi-broken.json')
            note = page.locator('#canvas-library-plan-note').inner_text()
            self.assertIn('could not be read', note)
            self.assertIn('500', note)
            self.assertNotIn('500..', note)
            self.assertTrue(page.locator('#canvas-library-save').is_disabled())
            self.assertEqual(page.locator('#canvas-library-preview table').count(), 0)
            self.assertEqual(self.stored(page).get('connectors', []), [])
        finally:
            context.close()

    def test_direct_data_urls_still_work_without_the_api_submodule(self):
        context, page = self.open_page()
        try:
            self.seed(page, connectors=[self.connector()])
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(len(result['sources']), 1)
            self.assertFalse(any(note['kind'] == 'resolved' for note in result['notes']))
        finally:
            context.close()

    def test_a_selected_skill_runs_on_caller_attached_records(self):
        context, page = self.open_page()
        try:
            self.seed(page)
            attached = self.prepare(page, "Triage this week's trial packet for the risk call.",
                                    skills=[self.skill()], has_fresh_records=True)
            self.assertEqual(attached['skillId'], 'skl-triage')
            self.assertEqual(attached['sources'], [])
            stale = self.prepare(page, "Triage this week's trial packet for the risk call.",
                                  skills=[self.skill()])
            self.assertIsNone(stale['skillId'])
            self.assertTrue(any(note['kind'] == 'skill-skipped' for note in stale['notes']))
        finally:
            context.close()

    # ---------------------------------------------------------- crm sandbox

    def sandbox_url(self):
        return self.origin + '/api/crm-sandbox/deals'

    def test_the_sandbox_link_and_hash_open_the_ordinary_builder_without_saving(self):
        context, page = self.open_page()
        try:
            self.open_dialog(page)
            link = page.locator('#canvas-library-sandbox-link')
            self.assertTrue(link.is_visible())
            self.assertEqual(link.inner_text().strip(), 'Try CRM sandbox')
            self.assertEqual(link.get_attribute('href'), '/crm-sandbox')
            page.click('#canvas-library-close')

            page.goto(self.origin + '/#connect-crm-sandbox')
            page.wait_for_selector('#canvas-library-dialog[open]', timeout=15000)
            self.assertEqual(page.get_by_label('Endpoint URL').input_value(), self.sandbox_url())
            self.assertEqual(page.get_by_label('What it is for').input_value(),
                             'Track deals by stage and amount')
            self.assertEqual(page.evaluate('location.hash'), '', 'the hash is consumed once')

            page.wait_for_function(
                "() => /authorize read access/i.test(document.getElementById('canvas-library-status').textContent)",
                timeout=30000)
            status = page.locator('#canvas-library-status').inner_text()
            self.assertIn('/crm-sandbox', status)
            self.assertIn('reconnect', status.lower())
            self.assertTrue(page.locator('#canvas-library-sandbox-auth').is_visible())
            self.assertEqual(page.locator('#canvas-library-sandbox-auth-link').get_attribute('href'), '/crm-sandbox')
            self.assertTrue(page.locator('#canvas-library-preview').is_hidden())
            self.assertEqual(self.stored(page).get('connectors', []), [], 'a 401 saves nothing')
        finally:
            context.close()

    def test_authorized_sandbox_is_previewed_saved_reread_and_reopened_in_place(self):
        context, page = self.open_page()
        try:
            self.authorize_sandbox(page)
            page.goto(self.origin + '/#connect-crm-sandbox')
            page.wait_for_selector('#canvas-library-dialog[open]', timeout=15000)
            page.wait_for_selector('#canvas-library-preview table', timeout=180000)
            self.assertTrue(HARNESS['sandbox_cookie_seen'], 'the exact sandbox read carries the session')
            preview = page.locator('#canvas-library-preview').inner_text()
            self.assertIn('Northwind renewal', preview)
            self.assertIn('stage', preview.lower())

            page.wait_for_function("() => document.getElementById('canvas-library-name').value.trim().length > 0", timeout=180000)
            page.click('#canvas-library-save')
            page.wait_for_function("() => document.getElementById('canvas-library-status').textContent.startsWith('Saved')", timeout=30000)
            saved = self.stored(page)['connectors']
            self.assertEqual(len(saved), 1)
            self.assertEqual(saved[0]['url'], self.sandbox_url())
            self.assertNotIn('token', json.dumps(saved).lower())

            result = self.prepare(page, 'Track deals by stage and amount')
            self.assertEqual(len(result['sources']), 1)
            self.assertIn('stage', result['sources'][0]['text'].lower())
            self.assertIn('amount', result['sources'][0]['text'].lower())

            # Reopening the hash recovers the saved row: no plan, no edit, no save.
            plans_before = len(HARNESS['requests'])
            sandbox_before = HARNESS['sandbox_requests']
            page.goto(self.origin + '/#connect-crm-sandbox')
            page.wait_for_selector('#canvas-library-dialog[open]', timeout=15000)
            page.wait_for_function(
                "() => document.getElementById('canvas-library-status').textContent === 'Your CRM sandbox source is saved. Run it again to read the latest deals.'",
                timeout=15000)
            self.assertTrue(page.locator('#canvas-library-draft').is_hidden())
            self.assertIn(saved[0]['name'], page.locator('#canvas-library-connectors').inner_text())
            self.assertEqual(len(HARNESS['requests']), plans_before, 'reconnecting does not re-plan')
            self.assertEqual(HARNESS['sandbox_requests'], sandbox_before, 'reconnecting does not refetch')
            again = self.stored(page)['connectors']
            self.assertEqual(len(again), 1, 'reopening never adds a duplicate')
            self.assertEqual(again[0]['id'], saved[0]['id'])
            self.assertEqual(again[0]['name'], saved[0]['name'])
            self.assertEqual(again[0]['semantics'], saved[0]['semantics'])
            self.assertEqual(again[0]['fields'], saved[0]['fields'])
        finally:
            context.close()

    def test_editing_a_markerless_sandbox_url_preserves_anonymous_access(self):
        context, page = self.open_page()
        self.addCleanup(context.close)
        self.authorize_sandbox(page)
        page.goto(self.origin + '/')
        self.seed(page, connectors=[self.connector(url=self.sandbox_url())])
        page.click('#canvas-library')
        page.get_by_role('button', name='Edit Trial packet').click()
        with page.expect_response(lambda r: r.url == self.sandbox_url()) as read:
            page.click('#canvas-library-fetch')
        self.assertEqual(read.value.status, 401)
        self.assertFalse(HARNESS['sandbox_cookie_seen'])

    def test_a_plain_endpoint_never_receives_the_sandbox_session(self):
        context, page = self.open_page()
        try:
            self.authorize_sandbox(page)
            page.goto(self.origin + '/')
            self.seed(page, connectors=[self.connector()])
            result = self.prepare(page, 'Which trials need attention on the risk call?')
            self.assertEqual(len(result['sources']), 1)
            self.assertFalse(HARNESS['plain_cookie_seen'],
                             'a non-sandbox read is still anonymous')
        finally:
            context.close()

if __name__ == '__main__':
    unittest.main(verbosity=2)
