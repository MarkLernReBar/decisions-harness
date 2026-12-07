"""Interface tests for teaching and running an approved skill.

Run with the workspace reachable (default http://127.0.0.1:59560/), Playwright
for Python and Google Chrome installed:

    python3 prototype/skill_interface_test.py
    WORKSPACE_URL=http://127.0.0.1:61234/ python3 prototype/skill_interface_test.py

With no WORKSPACE_URL set, this file starts its own isolated server in a
background thread and serves this prototype folder with a stubbed /api/work.
That server never edits the product backend: it lets the interface be measured
without the inference service, and it records each request so the fresh-context
contract can be asserted. It never sends anything off the machine.
"""
import http.server
import io
import json
import os
import re
import threading
import unittest
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent
FILES = {
    '/': ('workspace.html', 'text/html; charset=utf-8'),
    '/workspace.js': ('workspace.js', 'text/javascript; charset=utf-8'),
    '/workspace.css': ('workspace.css', 'text/css; charset=utf-8'),
    '/skills-client.js': ('skills-client.js', 'text/javascript; charset=utf-8'),
    '/sdk.js': ('sdk.js', 'text/javascript; charset=utf-8'),
    '/first-use.js': ('first-use.js', 'text/javascript; charset=utf-8'),
}
FIELDS = ['Lead', 'Outcome', 'Reason', 'Evidence']
PROPOSAL = {
    'name': 'Ellis expansion triage',
    'instructions': 'Rank each expansion using the approved launch date. Act now when the date is missing or the opportunity is still open. Mark records whose evidence is unknown.',
    'outcomes': ['Act now', 'Needs review', 'No action'],
}
APPLIED_RULE = {
    'name': 'Expansion triage',
    'instructions': 'Work when the open opportunity is No and two active plants are verified; otherwise Hold.',
    'outcomes': ['Work', 'Hold', 'Review'],
}


def work_object(title, rows, sources):
    return {
        'title': title,
        'kind': 'table',
        'fields': FIELDS,
        'rows': [{'cells': cells, 'sources': sources[:1]} for cells in rows],
        'notes': [],
        'blocks': [{'view': 'table', 'title': 'Records', 'fields': FIELDS}],
    }


class StubState:
    def __init__(self):
        self.requests = []
        self.ready = True
        self.fail_drafts = False
        self.lock = threading.Lock()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, status, body, content_type):
        data = body.encode('utf-8') if isinstance(body, str) else body
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/health':
            return self._send(200, json.dumps({'ready': True}), 'application/json')
        entry = FILES.get(path)
        if not entry:
            return self._send(404, 'not in this test server', 'text/plain; charset=utf-8')
        name, kind = entry
        file = ROOT / name
        if not file.exists():
            return self._send(404, name + ' is not in this prototype folder.', 'text/plain; charset=utf-8')
        return self._send(200, file.read_bytes(), kind)

    def do_POST(self):
        if urlparse(self.path).path != '/api/work':
            return self._send(404, 'not found', 'text/plain; charset=utf-8')
        length = int(self.headers.get('content-length') or 0)
        payload = json.loads(self.rfile.read(length) or b'{}')
        with self.server.state.lock:
            self.server.state.requests.append(payload)

        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()

        def emit(event):
            self.wfile.write((json.dumps(event) + '\n').encode('utf-8'))
            self.wfile.flush()

        def close_events():
            try:
                self.wfile.write(b'')
            except OSError:
                pass

        prompt = payload.get('prompt') or ''
        action = payload.get('skillAction') or {}
        sources = payload.get('sources') or []
        source_ids = [s.get('id') for s in sources if isinstance(s, dict)]
        emit({'type': 'status', 'message': 'Reading the supplied material…'})

        if action.get('type') == 'draft':
            if 'FAIL_DRAFT' in prompt or self.server.state.fail_drafts:
                emit({'type': 'error', 'message': 'The local model could not draft a rule.'})
                return close_events()
            if 'WARN_DRAFT' in prompt:
                emit({'type': 'skill-proposal', 'skill': {
                    'name': 'Ellis expansion triage',
                    'instructions': 'Rank each expansion using the approved launch date.',
                    'outcomes': [],
                    'warning': 'Automatic naming failed: add 2–6 outcome labels before saving.',
                }})
                return close_events()
            if 'BAD_DRAFT' in prompt:
                emit({'type': 'skill-proposal', 'skill': {'name': '', 'instructions': '', 'outcomes': ['Only one']}})
                return close_events()
            emit({'type': 'skill-proposal', 'skill': PROPOSAL})
            return close_events()

        if action.get('type') == 'run':
            if 'FAIL_RUN' in prompt:
                emit({'type': 'error', 'message': 'The local model stopped while ranking the packet.'})
                return close_events()
            emit({
                'type': 'answer',
                'text': 'Grove Haulage is actionable; Calder needs evidence before a call.',
                'object': work_object('Fresh expansion triage', [
                    ['Grove Haulage', 'Act now', 'Launch date confirmed; expansion signed', 'Grove'],
                    ['Calder Freight', 'Needs review', 'Launch date unknown', 'Calder'],
                    ['Northwind', 'No action', 'Open opportunity still open', 'Northwind'],
                ], source_ids),
                'citations': source_ids,
                'sources': sources,
            })
            return close_events()

        if 'APPLIED_RULE' in prompt:
            fields = ['Record', 'Outcome', 'Reason', 'Evidence', 'Source']
            emit({
                'type': 'answer',
                'text': 'Applied rule grouping: Work (Test B); Hold (Test A).',
                'object': {
                    'title': 'Expansion triage · result',
                    'kind': 'Rule run',
                    'fields': fields,
                    'rows': [
                        {'cells': ['Test B', 'Work', 'Open opportunity is No and two plants are verified.',
                                   'Test B,No,2', 'Fresh packet'], 'sources': source_ids[:1]},
                        {'cells': ['Test A', 'Hold', 'Open opportunity is No and one plant is verified.',
                                   'Test A,No,1', 'Fresh packet'], 'sources': source_ids[:1]},
                    ],
                    'notes': ['Rule “Expansion triage” applied to 2 fresh records.'],
                    'blocks': [{'view': 'table', 'title': 'Records', 'fields': fields}],
                },
                'citations': source_ids,
                'sources': sources,
                'appliedSkill': APPLIED_RULE,
            })
            return close_events()

        if 'NO_EVIDENCE' in prompt:
            emit({
                'type': 'answer',
                'text': 'Plain grouping.',
                'object': {
                    'title': 'Plain result',
                    'kind': 'table',
                    'fields': ['Lead', 'Outcome', 'Reason'],
                    'rows': [{'cells': ['L-1', 'Act', 'No evidence field in this object.'],
                              'sources': source_ids[:1]}],
                    'notes': [],
                    'blocks': [{'view': 'table', 'title': 'Records', 'fields': ['Lead', 'Outcome', 'Reason']}],
                },
                'citations': source_ids,
                'sources': sources,
            })
            return close_events()

        emit({
            'type': 'answer',
            'text': 'Ellis has two records that need attention.',
            'object': work_object('Ellis expansion triage', [
                ['EL-202', 'Needs review', 'Expansion date missing', 'Ellis'],
                ['EL-208', 'Needs review', 'Open opportunity, no touch', 'Ellis'],
            ], source_ids),
            'citations': source_ids,
            'sources': sources,
        })
        return close_events()


def start_stub():
    state = StubState()
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    server.state = state
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, 'http://127.0.0.1:%d/' % server.server_address[1]


class SkillInterfaceTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        configured = os.environ.get('WORKSPACE_URL')
        cls.stub = None
        if configured:
            cls.url = configured.rstrip('/') + '/'
        else:
            cls.stub, cls.url = start_stub()

    @classmethod
    def tearDownClass(cls):
        if cls.stub:
            cls.stub.shutdown()

    def setUp(self):
        self.driver = sync_playwright().start()
        self.browser = self.driver.chromium.launch(channel='chrome')
        if self.stub:
            with self.stub.state.lock:
                self.stub.state.requests.clear()
                self.stub.state.fail_drafts = False

    def tearDown(self):
        self.browser.close()
        self.driver.stop()

    # -- helpers -----------------------------------------------------

    def requests(self):
        if not self.stub:
            self.skipTest('request-shape assertions need the isolated stub server (unset WORKSPACE_URL)')
        with self.stub.state.lock:
            return list(self.stub.state.requests)

    def page(self):
        page = self.browser.new_page(accept_downloads=True)
        page.set_default_timeout(15000)
        page.goto(self.url)
        return page

    def open_work(self, page, prompt='Triage the Ellis expansion packet.'):
        question = page.get_by_role('textbox', name='Your question')
        question.fill(prompt)
        question.press('Control+Enter')
        page.locator('#object-panel[data-open="true"]').wait_for()
        return page.locator('#object-panel')

    def skills_panel(self, page):
        summary = page.get_by_role('button', name=re.compile(r'^Skills\b'))
        panel = page.locator('.skills-panel')
        if not panel.is_visible():
            summary.click()
        return panel

    def draft_from_panel(self, page, correction='Launch delays come first, and open opportunities are excluded. Unknown dates need evidence.'):
        panel = self.open_work(page)
        page.get_by_role('button', name='Teach a skill…').click()
        dialog = page.get_by_role('dialog', name='Teach a skill')
        dialog.wait_for()
        dialog.get_by_role('textbox', name='Operator correction').fill(correction)
        dialog.get_by_role('button', name='Draft skill').click()
        review = page.get_by_role('dialog', name='Review skill before saving')
        review.wait_for()
        return panel, review

    def save_skill(self, page):
        _, review = self.draft_from_panel(page)
        review.get_by_role('button', name='Save skill').click()
        page.get_by_role('dialog').wait_for(state='hidden')
        return review

    def skill_payload(self):
        skills = [r for r in self.requests() if (r.get('skillAction') or {}).get('type') == 'run']
        self.assertTrue(skills, 'no run request was sent')
        return skills[-1]

    # -- tests -------------------------------------------------------

    def test_skills_entry_is_discoverable_on_a_clean_profile(self):
        page = self.page()
        summary = page.get_by_role('button', name=re.compile(r'^Skills\b'))
        self.assertIn('0', summary.inner_text())
        panel = self.skills_panel(page)
        self.assertTrue(panel.get_by_role('heading', name='Skills', exact=True).is_visible())
        self.assertIn('No skills yet', panel.inner_text())
        self.assertTrue(panel.get_by_role('button', name='Import a skill…').is_visible())
        page.close()

    def test_teach_from_completed_work_reviews_edits_and_saves_explicitly(self):
        page = self.page()
        panel = self.open_work(page, 'Triage Ellis. Keep the record detail.')
        panel.get_by_role('textbox', name='Row 1, Outcome', exact=True).fill('Escalate')

        page.get_by_role('button', name='Teach a skill…').click()
        dialog = page.get_by_role('dialog', name='Teach a skill')
        dialog.wait_for()
        correction = 'Launch delays come first. Open opportunities are not action items. Unknown dates need evidence.'
        dialog.get_by_role('textbox', name='Operator correction').fill(correction)
        dialog.get_by_role('button', name='Draft skill').click()

        review = page.get_by_role('dialog', name='Review skill before saving')
        review.wait_for()
        self.assertIn(correction, review.inner_text())
        self.assertEqual(review.locator('#skill-original-task').inner_text(), 'Triage Ellis. Keep the record detail.')
        name = review.get_by_role('textbox', name='Skill name')
        instructions = review.get_by_role('textbox', name='Instructions')
        self.assertEqual(name.input_value(), PROPOSAL['name'])
        self.assertEqual(instructions.input_value(), PROPOSAL['instructions'])
        values = [review.get_by_role('textbox', name='Outcome %d' % i).input_value() for i in (1, 2, 3)]
        self.assertEqual(values, PROPOSAL['outcomes'])

        draft = [r for r in self.requests() if (r.get('skillAction') or {}).get('type') == 'draft'][-1]
        self.assertEqual(draft['prompt'], correction)
        self.assertEqual(draft['history'], [{'role': 'user', 'content': 'Triage Ellis. Keep the record detail.'}])
        self.assertEqual(draft['previous']['title'], 'Ellis expansion triage')
        self.assertEqual(draft['previous']['rows'][0]['cells'][1], 'Escalate')

        name.fill('Ellis triage rule')
        instructions.fill('Use the approved launch date. Act on duplicated or open records only when evidence is present.')
        review.get_by_role('button', name='Add outcome').click()
        review.get_by_role('textbox', name='Outcome 4').fill('Blocked')
        review.get_by_role('button', name='Move outcome 4 up').click()
        self.assertEqual(review.get_by_role('textbox', name='Outcome 3').input_value(), 'Blocked')

        review.get_by_role('button', name='Save skill').click()
        review.wait_for(state='hidden')
        self.assertIn('1', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())

        stored = json.loads(page.evaluate("() => localStorage.getItem('workspace.v1')"))
        skill = stored['skills'][0]
        self.assertEqual(set(skill), {'id', 'name', 'instructions', 'outcomes', 'disabled', 'createdAt', 'updatedAt'})
        self.assertEqual(skill['name'], 'Ellis triage rule')
        self.assertEqual(skill['outcomes'], ['Act now', 'Needs review', 'Blocked', 'No action'])
        self.assertNotIn('records', skill)
        self.assertNotIn('sources', skill)

        page.reload()
        page.get_by_role('button', name=re.compile(r'^Skills\b')).click()
        panel = page.locator('.skills-panel')
        self.assertIn('Ellis triage rule', panel.inner_text())
        self.assertIn('Blocked', panel.inner_text())
        page.close()

    def test_review_rejects_duplicate_or_empty_outcomes_and_keeps_the_inputs(self):
        page = self.page()
        _, review = self.draft_from_panel(page)
        review.get_by_role('button', name='Add outcome').click()
        review.get_by_role('button', name='Save skill').click()
        status = review.locator('[role="status"]')
        self.assertIn('needs text', status.inner_text())
        self.assertIn('0', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        review.get_by_role('button', name='Remove outcome 4').click()
        review.get_by_role('textbox', name='Outcome 2').fill('Act now')
        review.get_by_role('button', name='Save skill').click()
        self.assertIn('distinct', status.inner_text().lower())
        self.assertIn('0', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        self.assertEqual(review.get_by_role('textbox', name='Skill name').input_value(), PROPOSAL['name'])
        review.get_by_role('textbox', name='Outcome 2').fill('Needs review')
        review.get_by_role('button', name='Save skill').click()
        review.wait_for(state='hidden')
        self.assertIn('1', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        page.close()

    def test_discard_saves_nothing(self):
        page = self.page()
        _, review = self.draft_from_panel(page)
        review.get_by_role('button', name='Discard').click()
        self.assertIn('0', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        stored = json.loads(page.evaluate("() => localStorage.getItem('workspace.v1')"))
        self.assertEqual(stored.get('skills', []), [])
        page.close()

    def test_natural_remember_request_uses_the_review_flow_without_saving(self):
        page = self.page()
        self.open_work(page)
        question = page.get_by_role('textbox', name='Your question')
        question.fill('remember this rule')
        question.press('Control+Enter')
        review = page.get_by_role('dialog', name='Review skill before saving')
        review.wait_for()
        self.assertIn('remember this rule', review.inner_text())
        draft = [r for r in self.requests() if (r.get('skillAction') or {}).get('type') == 'draft'][-1]
        self.assertEqual(draft['prompt'], 'remember this rule')
        self.assertEqual(draft['history'], [{'role': 'user', 'content': 'Triage the Ellis expansion packet.'}])
        self.assertIn('0', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        review.get_by_role('button', name='Discard').click()
        page.close()

    def test_run_selects_nothing_automatically_and_keeps_an_unrelated_draft(self):
        page = self.page()
        self.save_skill(page)
        question = page.get_by_role('textbox', name='Your question')
        question.fill('a draft I have not sent')
        before = len(self.requests())

        panel = self.skills_panel(page)
        panel.get_by_role('button', name='Run Ellis expansion triage').click()
        self.assertEqual(len(self.requests()), before)
        self.assertEqual(question.input_value(), 'a draft I have not sent')
        run = page.get_by_role('region', name='Skill run')
        self.assertTrue(run.is_visible())
        self.assertIn('Ellis expansion triage', run.inner_text())
        self.assertEqual(page.locator('#object-panel').count(), 0)

        run.get_by_role('button', name='Stop using this skill').click()
        page.locator('#object-panel[data-open="true"]').wait_for()
        self.assertEqual(question.input_value(), 'a draft I have not sent')
        self.assertFalse(page.get_by_role('region', name='Skill run').is_visible())
        page.close()

    def test_run_uses_a_fresh_packet_and_returns_an_editable_exportable_object(self):
        page = self.page()
        self.save_skill(page)
        draft = page.get_by_role('textbox', name='Your question').fill('a draft I have not sent')

        self.skills_panel(page).get_by_role('button', name='Run Ellis expansion triage').click()
        page.get_by_role('region', name='Skill run').wait_for()

        page.get_by_role('textbox', name='Your question').fill('')
        page.get_by_role('button', name='Paste', exact=True).click()
        page.get_by_role('textbox', name='Text to add as material').fill(
            'Fresh packet 3 December. FW-11 Grove Haulage, launch 4 December, expansion signed. '
            'FW-12 Calder Freight, launch date unknown. FW-13 Northwind, opportunity still open.'
        )
        page.get_by_role('button', name='Add material').click()
        self.assertIn('1', page.locator('#source-summary').inner_text())

        prompt = 'Which of these expansions should I act on today?'
        page.get_by_role('textbox', name='Your question').fill(prompt)
        page.get_by_role('button', name='Ask', exact=True).click()
        page.locator('#object-panel[data-open="true"]').wait_for()

        payload = self.skill_payload()
        self.assertEqual(payload['prompt'], prompt)
        self.assertEqual(payload['history'], [])
        self.assertIsNone(payload['previous'])
        self.assertEqual(payload['skillAction'], {'type': 'run', 'skill': PROPOSAL})
        self.assertEqual(len(payload['sources']), 1)
        self.assertNotIn('Ellis', json.dumps(payload['sources']))
        self.assertNotIn('EL-202', json.dumps(payload['sources']))
        self.assertIn('Grove Haulage', json.dumps(payload['sources']))

        panel = page.locator('#object-panel')
        self.assertIn('Fresh expansion triage', panel.inner_text())
        self.assertIn('Rule · Ellis expansion triage', panel.inner_text())
        cell = panel.get_by_role('textbox', name='Row 1, Outcome', exact=True)
        cell.fill('Escalate')
        page.reload()
        panel = page.locator('#object-panel[data-open="true"]')
        panel.wait_for()
        self.assertEqual(panel.get_by_role('textbox', name='Row 1, Outcome', exact=True).input_value(), 'Escalate')
        panel.get_by_role('button', name='Save this object as a CSV file').click()
        dialog = page.get_by_role('dialog')
        dialog.wait_for()
        self.assertIn('Lead', dialog.get_by_role('textbox').input_value())
        self.assertIn('Grove Haulage', dialog.get_by_role('textbox').input_value())
        page.keyboard.press('Escape')
        page.close()

    def test_run_states_included_material_and_keeps_it_with_the_set_aside_result(self):
        page = self.page()
        self.save_skill(page)            # leaves the Ellis result open with its own packet
        page.get_by_role('button', name='Paste', exact=True).click()
        page.get_by_role('textbox', name='Text to add as material').fill(
            'PREPARED-ELLIS-MATERIAL EL-88 Lark Forge, launch date missing, signed.'
        )
        page.get_by_role('button', name='Add material').click()

        self.skills_panel(page).get_by_role('button', name='Run Ellis expansion triage').click()
        run = page.get_by_role('region', name='Skill run')
        # With a result open, material prepared for it is set aside, not sent.
        self.assertIn('Attach the fresh packet', run.inner_text())

        page.get_by_role('button', name='Paste', exact=True).click()
        page.get_by_role('textbox', name='Text to add as material').fill(
            'NEW-PACKET FW-11 Grove Haulage, launch 4 December, expansion signed.'
        )
        page.get_by_role('button', name='Add material').click()
        page.get_by_role('textbox', name='Your question').fill('Rank the fresh packet.')
        page.get_by_role('button', name='Ask', exact=True).click()
        page.locator('#object-panel[data-open="true"]').wait_for()
        self.assertFalse(page.get_by_role('region', name='Skill run').is_visible())

        page.locator('#library summary').click()
        page.locator('#library-list').get_by_role('button', name='Ellis expansion triage').first.click()
        page.locator('#object-panel[data-open="true"]').wait_for()
        materials = page.locator('#materials').inner_text()
        self.assertIn('PREPARED-ELLIS-MATERIAL', materials)
        self.assertNotIn('NEW-PACKET', materials)
        page.close()

    def test_save_applied_rule_opens_exact_review_without_a_model_call(self):
        page = self.page()
        self.open_work(page, 'APPLIED_RULE triage this packet.')
        panel = page.locator('#object-panel')
        self.assertIn('Rule · Expansion triage', panel.inner_text())
        before = len(self.requests())

        page.get_by_role('button', name='Save this rule…').click()
        review = page.get_by_role('dialog', name='Review skill before saving')
        review.wait_for()
        self.assertIn('APPLIED RULE', review.inner_text())
        self.assertEqual(len(self.requests()), before)
        self.assertEqual(review.get_by_role('textbox', name='Skill name').input_value(), APPLIED_RULE['name'])
        self.assertEqual(review.get_by_role('textbox', name='Instructions').input_value(), APPLIED_RULE['instructions'])
        values = [review.get_by_role('textbox', name='Outcome %d' % i).input_value() for i in (1, 2, 3)]
        self.assertEqual(values, APPLIED_RULE['outcomes'])

        review.get_by_role('button', name='Save skill').click()
        review.wait_for(state='hidden')
        self.assertEqual(len(self.requests()), before)
        self.assertIn('1', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        stored = json.loads(page.evaluate("() => localStorage.getItem('workspace.v1')"))
        self.assertEqual(stored['skills'][0]['name'], APPLIED_RULE['name'])
        self.assertEqual(stored['skills'][0]['outcomes'], APPLIED_RULE['outcomes'])
        self.assertEqual(page.get_by_role('button', name='Save this rule…').count(), 0)
        page.close()

    def test_editing_outcome_recomputes_rule_summary_across_reload(self):
        page = self.page()
        self.open_work(page, 'APPLIED_RULE triage this packet.')
        self.assertIn('Applied rule grouping', page.locator('#reply-text').inner_text())
        panel = page.locator('#object-panel')
        panel.get_by_role('textbox', name='Row 1, Outcome', exact=True).fill('Review')
        reply = page.locator('#reply-text').inner_text()
        self.assertIn('Review (Test B)', reply)
        self.assertIn('Hold (Test A)', reply)
        self.assertNotIn('Applied rule grouping', reply)
        self.assertTrue(page.locator('#object-panel .chip.edited').is_visible())

        panel.get_by_role('textbox', name='Row 2, Record', exact=True).fill('Test Z')
        self.assertIn('Hold (Test Z)', page.locator('#reply-text').inner_text())

        page.reload()
        page.locator('#object-panel[data-open="true"]').wait_for()
        reply = page.locator('#reply-text').inner_text()
        self.assertIn('Review (Test B)', reply)
        self.assertIn('Hold (Test Z)', reply)
        self.assertTrue(page.locator('#object-panel .chip.edited').is_visible())
        page.close()

    def test_source_link_heading_is_sources_when_an_evidence_field_exists(self):
        page = self.page()
        self.open_work(page, 'APPLIED_RULE triage this packet.')
        headers = page.locator('#object-panel thead th').all_inner_texts()
        self.assertEqual(headers[-1].lower(), 'sources')
        page.close()

    def test_source_link_heading_stays_evidence_without_an_evidence_field(self):
        page = self.page()
        self.open_work(page, 'NO_EVIDENCE plain packet.')
        headers = page.locator('#object-panel thead th').all_inner_texts()
        self.assertEqual(headers[-1].lower(), 'evidence')
        page.close()

    def test_clean_profile_run_states_material_attached_before_selection(self):
        page = self.page()
        rule = json.dumps({
            'format': 'operator-skill',
            'version': 1,
            'skill': {'name': PROPOSAL['name'], 'instructions': PROPOSAL['instructions'], 'outcomes': PROPOSAL['outcomes']},
        }).encode('utf-8')
        page.get_by_role('button', name=re.compile(r'^Skills\b')).click()
        with page.expect_file_chooser() as chooser:
            page.get_by_role('button', name='Import a skill…').click()
        chooser.value.set_files({'name': 'rule.json', 'mimeType': 'application/json', 'buffer': rule})
        review = page.get_by_role('dialog', name='Review skill before saving')
        review.wait_for()
        review.get_by_role('button', name='Save skill').click()
        review.wait_for(state='hidden')

        material = 'PREPARED-CLEAN-PACKET FW-90 Prior Haulage, launch 1 January, expansion signed.'
        page.get_by_role('button', name='Paste', exact=True).click()
        page.get_by_role('textbox', name='Text to add as material').fill(material)
        page.get_by_role('button', name='Add material').click()

        self.skills_panel(page).get_by_role('button', name='Run Ellis expansion triage').click()
        run = page.get_by_role('region', name='Skill run')
        self.assertIn('1 attached item will be sent', run.inner_text())

        page.get_by_role('textbox', name='Your question').fill('Which should I act on today?')
        page.get_by_role('button', name='Ask', exact=True).click()
        page.locator('#object-panel[data-open="true"]').wait_for()
        payload = self.skill_payload()
        self.assertIn('PREPARED-CLEAN-PACKET', json.dumps(payload['sources']))
        self.assertEqual(payload['history'], [])
        self.assertIsNone(payload['previous'])
        page.close()

    def test_failed_run_retains_its_inputs_and_selected_skill(self):
        page = self.page()
        self.save_skill(page)
        self.skills_panel(page).get_by_role('button', name='Run Ellis expansion triage').click()

        page.get_by_role('button', name='Paste', exact=True).click()
        page.get_by_role('textbox', name='Text to add as material').fill('Fresh packet FW-21 Calder Freight, launch unknown.')
        page.get_by_role('button', name='Add material').click()
        prompt = 'FAIL_RUN which should I act on?'
        page.get_by_role('textbox', name='Your question').fill(prompt)
        page.get_by_role('button', name='Ask', exact=True).click()

        page.locator('#banner').wait_for()
        self.assertIn('stopped while ranking', page.locator('#banner').inner_text())
        self.assertEqual(page.get_by_role('textbox', name='Your question').input_value(), prompt)
        self.assertIn('1', page.locator('#source-summary').inner_text())
        self.assertTrue(page.get_by_role('region', name='Skill run').is_visible())
        page.close()

    def test_draft_history_uses_only_the_taught_revision(self):
        page = self.page()
        self.open_work(page, 'First request about Ellis.')
        question = page.get_by_role('textbox', name='Your question')
        question.fill('Second request, with the corrected rule in mind.')
        question.press('Control+Enter')
        page.locator('#object-panel .rev-select').wait_for()

        page.get_by_role('button', name='Teach a skill…').click()
        dialog = page.get_by_role('dialog', name='Teach a skill')
        dialog.get_by_role('textbox', name='Operator correction').fill('Rank the second request by launch delay.')
        dialog.get_by_role('button', name='Draft skill').click()
        page.get_by_role('dialog', name='Review skill before saving').wait_for()

        draft = [r for r in self.requests() if (r.get('skillAction') or {}).get('type') == 'draft'][-1]
        self.assertEqual(draft['history'], [{'role': 'user', 'content': 'Second request, with the corrected rule in mind.'}])
        self.assertNotIn('First request about Ellis.', json.dumps(draft['history']))
        page.close()

    def test_warning_proposal_shows_message_and_requires_labels_before_saving(self):
        page = self.page()
        self.open_work(page)
        page.get_by_role('button', name='Teach a skill…').click()
        dialog = page.get_by_role('dialog', name='Teach a skill')
        dialog.get_by_role('textbox', name='Operator correction').fill('WARN_DRAFT rank by launch delay.')
        dialog.get_by_role('button', name='Draft skill').click()
        review = page.get_by_role('dialog', name='Review skill before saving')
        review.wait_for()
        self.assertIn('Automatic naming failed', review.locator('#skill-warning').inner_text())
        save = review.get_by_role('button', name='Save skill')
        self.assertTrue(save.is_disabled())
        self.assertEqual(review.get_by_role('textbox', name='Outcome 1').input_value(), '')
        review.get_by_role('textbox', name='Outcome 1').fill('Act now')
        self.assertTrue(save.is_disabled())
        review.get_by_role('textbox', name='Outcome 2').fill('Needs review')
        self.assertFalse(save.is_disabled())
        save.click()
        review.wait_for(state='hidden')
        stored = json.loads(page.evaluate("() => localStorage.getItem('workspace.v1')"))
        self.assertEqual(stored['skills'][0]['outcomes'], ['Act now', 'Needs review'])
        page.close()

    def test_cancel_clears_stale_error_state_on_hidden_fields(self):
        page = self.page()
        _, review = self.draft_from_panel(page)
        review.get_by_role('textbox', name='Outcome 2').fill('Act now')
        review.get_by_role('button', name='Save skill').click()
        self.assertEqual(review.get_by_role('textbox', name='Outcome 1').get_attribute('aria-invalid'), 'true')
        review.get_by_role('button', name='Cancel').click()
        review.wait_for(state='hidden')
        values = page.evaluate("() => Array.from(document.querySelectorAll('#skill-outcomes input')).map(i => i.getAttribute('aria-invalid'))")
        self.assertTrue(values)
        self.assertTrue(all(value == 'false' for value in values), values)
        self.assertEqual(page.locator('#skill-name').get_attribute('aria-invalid'), 'false')
        page.close()

    def test_keyboard_reorder_keeps_focus_on_the_outcome_control(self):
        page = self.page()
        _, review = self.draft_from_panel(page)
        down = review.get_by_role('button', name='Move outcome 1 down')
        down.focus()
        page.keyboard.press('Enter')
        focused = page.evaluate("document.activeElement && document.activeElement.getAttribute('aria-label')")
        self.assertEqual(focused, 'Move outcome 2 down')
        self.assertEqual(review.get_by_role('textbox', name='Outcome 1').input_value(), 'Needs review')
        self.assertEqual(review.get_by_role('textbox', name='Outcome 2').input_value(), 'Act now')
        page.close()

    def test_failed_redraft_returns_to_the_reviewed_draft(self):
        if not self.stub:
            self.skipTest('needs the isolated stub server to fail the second draft')
        page = self.page()
        _, review = self.draft_from_panel(page)
        with self.stub.state.lock:
            self.stub.state.fail_drafts = True
        review.get_by_role('button', name='Draft again').click()
        expect(review.locator('#skill-status')).to_contain_text('could not draft')
        self.assertIn('Review skill before saving', review.locator('#skill-dialog-title').inner_text())
        self.assertEqual(review.get_by_role('textbox', name='Skill name').input_value(), PROPOSAL['name'])
        self.assertEqual(review.get_by_role('textbox', name='Outcome 2').input_value(), 'Needs review')
        with self.stub.state.lock:
            self.stub.state.fail_drafts = False
        review.get_by_role('button', name='Draft again').click()
        expect(review.get_by_role('button', name='Save skill')).to_be_visible()
        page.close()

    def test_failed_draft_keeps_the_correction_and_saves_nothing(self):
        page = self.page()
        self.open_work(page)
        page.get_by_role('button', name='Teach a skill…').click()
        dialog = page.get_by_role('dialog', name='Teach a skill')
        dialog.wait_for()
        correction = 'FAIL_DRAFT these records should be ranked by launch delay.'
        dialog.get_by_role('textbox', name='Operator correction').fill(correction)
        dialog.get_by_role('button', name='Draft skill').click()
        status = dialog.locator('#skill-status')
        page.wait_for_function("() => document.querySelector('#skill-status').textContent.includes('could not draft')")
        self.assertIn('could not draft', status.inner_text())
        self.assertEqual(dialog.get_by_role('textbox', name='Operator correction').input_value(), correction)
        self.assertIn('0', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        dialog.get_by_role('button', name='Cancel').click()
        dialog.wait_for(state='hidden')
        self.assertEqual(page.get_by_role('textbox', name='Your question').input_value(), '')
        page.close()

    def test_disable_then_remove_keeps_the_panel_open(self):
        page = self.page()
        self.save_skill(page)
        panel = self.skills_panel(page)
        panel.get_by_role('button', name='Disable Ellis expansion triage').click()
        enable = panel.get_by_role('button', name='Enable Ellis expansion triage')
        expect(enable).to_be_visible()
        focused = page.evaluate("document.activeElement && document.activeElement.getAttribute('aria-label')")
        self.assertEqual(focused, 'Enable Ellis expansion triage')
        panel.get_by_role('button', name='Remove Ellis expansion triage').click()
        confirm = panel.get_by_role('button', name='Confirm remove Ellis expansion triage')
        expect(confirm).to_be_visible()
        confirm.click()
        self.assertIn('0', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        expect(page.locator('#skills-panel')).to_be_visible()
        page.close()

    def test_disable_and_remove_leave_saved_work_intact(self):
        page = self.page()
        self.save_skill(page)
        self.skills_panel(page).get_by_role('button', name='Disable Ellis expansion triage').click()
        run = self.skills_panel(page).get_by_role('button', name='Run Ellis expansion triage')
        self.assertTrue(run.is_disabled())
        self.skills_panel(page).get_by_role('button', name='Enable Ellis expansion triage').click()
        self.assertFalse(self.skills_panel(page).get_by_role('button', name='Run Ellis expansion triage').is_disabled())

        self.skills_panel(page).get_by_role('button', name='Remove Ellis expansion triage').click()
        self.skills_panel(page).get_by_role('button', name='Confirm remove Ellis expansion triage').click()
        self.assertIn('0', page.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        self.assertIn('Ellis expansion triage', page.locator('#object-panel').inner_text())
        page.locator('#library summary').click()
        self.assertIn('Ellis expansion triage', page.locator('#library-list').inner_text())
        page.close()

    def test_export_and_import_preserve_duplicates_in_a_fresh_profile(self):
        page = self.page()
        self.save_skill(page)

        export_panel = self.skills_panel(page)
        export_panel.get_by_role('button', name='Export Ellis expansion triage').click()
        export_dialog = page.get_by_role('dialog')
        export_dialog.wait_for()
        exported = export_dialog.get_by_role('textbox').input_value()
        data = json.loads(exported)
        self.assertEqual(data['format'], 'operator-skill')
        self.assertEqual(data['version'], 1)
        self.assertEqual(set(data['skill']), {'name', 'instructions', 'outcomes'})
        self.assertEqual(data['skill']['outcomes'], PROPOSAL['outcomes'])
        with page.expect_download() as download:
            export_dialog.get_by_role('link').click()
        downloaded = Path(download.value.path()).read_text(encoding='utf-8')
        self.assertEqual(json.loads(downloaded), data)
        page.keyboard.press('Escape')

        fresh = self.browser.new_page(accept_downloads=True)
        fresh.set_default_timeout(15000)
        fresh.goto(self.url)
        import_button = self.skills_panel(fresh).get_by_role('button', name='Import a skill…')
        with fresh.expect_file_chooser() as chooser:
            import_button.click()
        chooser.value.set_files({'name': 'ellis-rule.json', 'mimeType': 'application/json', 'buffer': downloaded.encode('utf-8')})
        review = fresh.get_by_role('dialog', name='Review skill before saving')
        review.wait_for()
        self.assertIn('ellis-rule.json', review.inner_text())
        self.assertEqual(review.get_by_role('textbox', name='Skill name').input_value(), PROPOSAL['name'])
        self.assertEqual(review.get_by_role('textbox', name='Outcome 2').input_value(), 'Needs review')
        review.get_by_role('button', name='Save skill').click()
        review.wait_for(state='hidden')
        self.assertIn('1', fresh.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())

        # Importing the same file again keeps both private copies.
        import_button = self.skills_panel(fresh).get_by_role('button', name='Import a skill…')
        with fresh.expect_file_chooser() as chooser:
            import_button.click()
        chooser.value.set_files({'name': 'ellis-rule.json', 'mimeType': 'application/json', 'buffer': downloaded.encode('utf-8')})
        duplicate = fresh.get_by_role('dialog', name='Review skill before saving')
        duplicate.wait_for()
        duplicate.get_by_role('button', name='Save skill').click()
        duplicate.wait_for(state='hidden')
        panel = self.skills_panel(fresh)
        self.assertIn('2', fresh.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        self.assertEqual(panel.get_by_text('Ellis expansion triage', exact=True).count(), 2)

        # A non-skill JSON file is refused without creating anything.
        import_button = panel.get_by_role('button', name='Import a skill…')
        with fresh.expect_file_chooser() as chooser:
            import_button.click()
        chooser.value.set_files({'name': 'other.json', 'mimeType': 'application/json', 'buffer': b'{"format":"other","version":1}'})
        status = fresh.locator('.skills-panel [role="status"]')
        expect(status).to_contain_text('not an Operator skill export')
        self.assertIn('2', fresh.get_by_role('button', name=re.compile(r'^Skills\b')).inner_text())
        self.assertEqual(fresh.get_by_role('dialog').count(), 0)
        fresh.close()
        page.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
