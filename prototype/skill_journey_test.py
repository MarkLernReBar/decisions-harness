"""End-to-end Skills journey: teach a correction, approve it, reload, reuse on unseen records,
then export the approved rule and import it into a second fresh profile.

Real Chrome, real local model service, no mocks. Nothing is sent anywhere: the workspace
has no connectors, and this file only drives the local page.

Run with the integrated workspace service up:

    python3 prototype/skill_journey_test.py

Point at another instance with WORKSPACE_URL=http://127.0.0.1:PORT.

Every Skills control is resolved through Ui below, using the accessible names the UI
owner published. When the integrated UI lands, adapt that one class.
"""
import csv
import io
import json
import os
import re
import unittest

from playwright.sync_api import sync_playwright

ORIGIN = os.environ.get('WORKSPACE_URL', 'http://127.0.0.1:59560').rstrip('/')
MODEL_TIMEOUT = 200_000
# Optional JSONL of every request and terminal event, for reporting a failure with its rows.
EVIDENCE = os.environ.get('SKILL_JOURNEY_EVIDENCE')

# Synthetic B2B trial packets. No real customer, account or person appears here.
TEACH_PACKET = """Trial triage, week of 2026-12-01.
TR-101 | Northwind Logistics | day 9 of 14 | activation call not booked | open opportunity: none
TR-102 | Cobalt Health | day 12 of 14 | activation call held 2026-11-28 | open opportunity: OP-5512
TR-103 | Harborline Foods | day 5 of 14 | activation call not booked | open opportunity: none
TR-104 | Meridian Supply | day 13 of 14 | activation call not booked | open opportunity: OP-5588"""

TEACH_PROMPT = (
    'Triage these B2B trial accounts for the weekly risk call. A trial needs attention when '
    'its activation call is not booked and it has no open opportunity. Exclude any account '
    'with an open opportunity. If the record does not say whether an opportunity is open, '
    'mark it unknown instead of guessing. For every account give the outcome, a one-line '
    'reason, and quote the record as evidence.'
)

# The operator's own correction wording, shown back on the review screen.
CORRECTION = (
    'Exclude any trial that already has an open opportunity, and mark a record that does '
    'not say whether an opportunity is open as unknown instead of guessing.'
)

# A cell the operator corrects before teaching, so the draft carries a corrected object.
CELL_EDIT = 'Open opportunity OP-5588; exclude from the risk list.'

UNSEEN_PACKET = """Trial triage, week of 2026-12-08.
TR-201 | Alder Creek Outfitters | day 11 of 14 | activation call not booked | open opportunity: none
TR-202 | Bluefin Analytics | day 13 of 14 | activation call not booked | open opportunity: none
TR-203 | Copperline Studio | day 6 of 14 | activation call not booked | open opportunity: none
TR-204 | Dovetail Interiors | day 10 of 14 | activation call not booked | open opportunity: OP-6104
TR-205 | Elmwood Robotics | day 8 of 14 | activation call not booked | open opportunity: not recorded"""

RUN_PROMPT = "Triage this week's trial packet with the approved rule."

APPROVED_NAME = 'Trial risk triage'
APPROVED_FIRST_OUTCOME = 'Needs attention now'
OPERATOR_NOTE = 'Operator checked billing; escalate today.'

# A smaller packet for the handoff test, so the portable rule is taught once and exported.
HANDOFF_PACKET = """Trial triage, week of 2026-12-01.
TR-301 | Juniper Works | day 10 of 14 | activation call not booked | open opportunity: none
TR-302 | Kestrel Labs | day 12 of 14 | activation call not booked | open opportunity: OP-7001"""

HANDOFF_NAME = 'Trial risk triage portable'


def column(fields, pattern):
    for index, name in enumerate(fields):
        if re.search(pattern, name, re.I):
            return index
    raise AssertionError(f'No field matching {pattern!r} in {fields}')


def skill_problems(skill):
    problems = []
    name = skill.get('name')
    instructions = skill.get('instructions')
    outcomes = skill.get('outcomes')
    if not isinstance(name, str) or not name.strip() or len(name) > 80:
        problems.append(f'name must be 1-80 chars: {name!r}')
    if not isinstance(instructions, str) or not instructions.strip() or len(instructions) > 2000:
        problems.append('instructions must be 1-2000 chars')
    if not isinstance(outcomes, list) or not 2 <= len(outcomes) <= 6:
        problems.append(f'outcomes must be 2-6 labels: {outcomes!r}')
    else:
        if any(not isinstance(o, str) or not o.strip() or len(o) > 60 for o in outcomes):
            problems.append(f'each outcome must be 1-60 chars: {outcomes!r}')
        if len(set(outcomes)) != len(outcomes):
            problems.append(f'outcomes must be distinct: {outcomes!r}')
    return problems


def submit(page, action, terminal=('answer',), timeout=MODEL_TIMEOUT):
    """Drive one /api/work stream and return (request body, terminal event, all events)."""
    with page.expect_response(lambda r: r.url.endswith('/api/work'), timeout=timeout) as response:
        action()
    lines = [line for line in response.value.text().strip().splitlines() if line.strip()]
    events = [json.loads(line) for line in lines]
    if not events:
        raise AssertionError('The stream ended with no events.')
    last = events[-1]
    body = response.value.request.post_data_json
    if EVIDENCE:
        with open(EVIDENCE, 'a', encoding='utf-8') as log:
            log.write(json.dumps({'request': body, 'terminal': last}) + '\n')
    if last.get('type') not in terminal:
        raise AssertionError(f'Expected {terminal}, got {last.get("type")}: {last}')
    return body, last, events


def attach(page, text):
    page.get_by_role('button', name=re.compile(r'^Paste$', re.I)).click()
    page.get_by_role('textbox', name=re.compile(r'Text to add as material', re.I)).fill(text)
    page.get_by_role('button', name=re.compile(r'^Add material$', re.I)).click()
    page.locator('#source-summary').filter(has_text='1 item attached').wait_for()


def export_csv(page):
    page.get_by_role('button', name='Save this object as a CSV file', exact=True).click()
    dialog = page.locator('#copy-dialog')
    dialog.wait_for()
    with page.expect_download() as download:
        dialog.locator('a[download]').click()
    page.keyboard.press('Escape')
    dialog.wait_for(state='hidden')
    text = download.value.path().read_text(encoding='utf-8-sig')
    return list(csv.DictReader(io.StringIO(text)))


class Ui:
    """The accessible-name contract for the Skills journey. Adapt only this class."""

    def __init__(self, page):
        self.page = page

    def skills_entry(self):
        entry = self.page.get_by_role('button', name=re.compile(r'^Skills\b', re.I))
        if not entry.count():
            raise AssertionError('No Skills entry in the topbar.')
        return entry.first

    def skills_count(self):
        return self.page.locator('#skills-count').inner_text().strip()

    def open_skills(self):
        if not self.page.locator('#skills-panel').is_visible():
            self.skills_entry().click()
        return self.page.locator('#skills-panel')

    def skill_row(self, name):
        return self.page.locator('li.skill-item').filter(
            has_text=re.compile(re.escape(name))).first

    def run_button(self, name):
        return self.page.get_by_role('button', name=f'Run {name}', exact=True)

    def disable_button(self, name):
        return self.page.get_by_role('button', name=f'Disable {name}', exact=True)

    def remove_button(self, name):
        return self.page.get_by_role('button', name=f'Remove {name}', exact=True)

    def export_button(self, name):
        return self.page.get_by_role('button', name=f'Export {name}', exact=True)

    def teach_button(self):
        button = self.page.locator('#teach-skill')
        if button.count():
            return button.first
        button = self.page.get_by_role('button', name=re.compile(r'Teach a skill', re.I))
        if not button.count():
            raise AssertionError('No Teach a skill control in the open result.')
        return button.first

    def dialog(self):
        return self.page.locator('#skill-dialog')

    def import_origin(self, dialog):
        label = dialog.locator('#skill-origin-label')
        original = dialog.locator('#skill-original')
        if label.count() and original.count():
            return (label.inner_text() + ' ' + original.inner_text()).strip()
        return dialog.locator('#skill-origin').inner_text()

    def prompt(self):
        return self.page.get_by_role('textbox', name=re.compile(r'^Your question$', re.I))

    def submit_button(self):
        composer = self.page.locator('#composer')
        for name in (re.compile(r'^Ask$', re.I), re.compile(r'^Run skill$', re.I)):
            button = composer.get_by_role('button', name=name)
            if button.count():
                return button.first
        raise AssertionError('No submit control in the composer.')


class SkillJourney(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.driver = sync_playwright().start()
        cls.browser = cls.driver.chromium.launch(channel='chrome')

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.driver.stop()

    def setUp(self):
        self.page = self.browser.new_page(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
        self.addCleanup(self.page.close)
        self.page.set_default_timeout(20_000)
        self.page.goto(ORIGIN)
        self.ui = Ui(self.page)

    def test_skills_entry_is_discoverable_on_a_clean_profile(self):
        ui = self.ui
        self.assertTrue(ui.skills_entry().is_visible())
        self.assertEqual(ui.skills_count(), '0')
        ui.skills_entry().click()
        panel = self.page.locator('#skills-panel')
        panel.wait_for()
        self.assertIn('No skills yet', panel.inner_text())
        self.assertTrue(panel.get_by_role('button', name=re.compile(r'Import a skill', re.I)).is_visible())

    def test_teach_approve_reload_and_reuse_on_unseen_packet(self):
        page, ui = self.page, self.ui
        requests = []
        page.on('request', lambda r: requests.append(r.url) if r.url.endswith('/api/work') else None)

        # 1. A first triage the operator can correct.
        attach(page, TEACH_PACKET)
        ui.prompt().fill(TEACH_PROMPT)
        _, answer, _ = submit(page, lambda: ui.submit_button().click())
        obj = answer['object']
        self.assertTrue(obj and obj['rows'], answer)
        fields = obj['fields']
        record_col = column(fields, r'record|account|trial')
        reason_col = column(fields, r'reason|why')

        corrected = next(r for r in obj['rows'] if 'TR-104' in r['cells'][record_col])
        index = obj['rows'].index(corrected)
        cell = page.get_by_role('textbox', name=f'Row {index + 1}, {fields[reason_col]}', exact=True)
        cell.fill(CELL_EDIT)
        cell.press('Tab')

        # 2. Teach from the corrected result: a proposal, never an automatic save.
        ui.teach_button().click()
        dialog = ui.dialog()
        dialog.wait_for()
        dialog.locator('#skill-correction').fill(CORRECTION)
        body, proposal, _ = submit(
            page,
            lambda: dialog.locator('#skill-draft').click(),
            terminal=('skill-proposal',),
        )
        self.assertEqual(body['skillAction']['type'], 'draft')
        self.assertEqual(body['prompt'], CORRECTION)
        self.assertEqual(body['history'], [{'role': 'user', 'content': TEACH_PROMPT}],
                         'the draft must carry only the request that produced the taught revision')
        self.assertIsNotNone(body['previous'])
        self.assertIn(CELL_EDIT, json.dumps(body['previous']))
        skill = proposal['skill']
        self.assertEqual(skill_problems(skill), [])
        self.assertEqual(ui.skills_count(), '0', 'the proposal must not be saved automatically')

        # 3. Inspect the proposal, then approve it explicitly.
        page.get_by_text(re.compile(r'Review skill before saving', re.I)).wait_for()
        self.assertIn(TEACH_PROMPT, dialog.locator('#skill-original-task').inner_text())
        self.assertIn(CORRECTION, dialog.locator('#skill-original').inner_text())
        name_input = dialog.locator('#skill-name')
        instructions = dialog.locator('#skill-instructions')
        outcomes = dialog.get_by_label(re.compile(r'^Outcome \d+$', re.I))
        self.assertEqual(name_input.input_value(), skill['name'])
        self.assertEqual(instructions.input_value(), skill['instructions'])
        self.assertEqual([i.input_value() for i in outcomes.all()], skill['outcomes'])
        name_input.fill(APPROVED_NAME)
        outcomes.first.fill(APPROVED_FIRST_OUTCOME)
        outcomes.first.press('Tab')
        approved_outcomes = [i.input_value() for i in outcomes.all()]
        self.assertTrue(any(re.search(r'unknown|need evidence|uncertain|review', o, re.I)
                            for o in approved_outcomes),
                        f'the approved rule must name the unknown state the correction asked for: '
                        f'{approved_outcomes}')
        dialog.locator('#skill-save').click()
        self.assertEqual(ui.skills_count(), '1')

        # 4. Reload: the approved rule lives in this browser profile.
        page.reload()
        ui.open_skills()
        ui.skill_row(APPROVED_NAME).wait_for()
        self.assertEqual(ui.skills_count(), '1')

        # 5. Selecting Run sends no request and sets the open result aside.
        requests.clear()
        ui.run_button(APPROVED_NAME).click()
        page.get_by_text(re.compile(r'Running skill: ' + re.escape(APPROVED_NAME), re.I)).wait_for()
        page.wait_for_timeout(400)
        self.assertEqual(requests, [])

        # 6. Run on an unseen packet: fresh sources only, no previous object, no history.
        attach(page, UNSEEN_PACKET)
        ui.prompt().fill(RUN_PROMPT)
        body, answer, _ = submit(page, lambda: ui.submit_button().click())
        self.assertEqual(body['skillAction']['type'], 'run')
        self.assertEqual(body['skillAction']['skill']['name'], APPROVED_NAME)
        self.assertEqual(body['skillAction']['skill']['outcomes'][0], APPROVED_FIRST_OUTCOME)
        self.assertIsNone(body['previous'])
        self.assertEqual(body['history'], [])
        self.assertEqual(len(body['sources']), 1)
        self.assertIn('TR-201', body['sources'][0]['text'])
        sent = json.dumps(body)
        for old in ('Northwind', 'Cobalt', 'Harborline', 'Meridian', 'TR-10'):
            self.assertNotIn(old, sent, f'the run request carried {old!r} from the taught packet')

        # 7. The run result is an ordinary, traceable work object.
        obj = answer['object']
        self.assertTrue(obj and obj['rows'], answer)
        self.assertIn('sources', answer)
        self.assertIn('citations', answer)
        page.get_by_text(re.compile(r'Rule · ' + re.escape(APPROVED_NAME))).wait_for()
        fields = obj['fields']
        record_col = column(fields, r'record|account|trial')
        outcome_col = column(fields, r'outcome|status|decision')
        reason_col = column(fields, r'reason|why')
        evidence_col = column(fields, r'evidence|source')

        def find(record_id):
            return next(r for r in obj['rows'] if record_id in r['cells'][record_col])

        actionable = [rid for rid in ('TR-201', 'TR-202', 'TR-203')
                      if find(rid)['cells'][outcome_col] == APPROVED_FIRST_OUTCOME]
        self.assertEqual(actionable, ['TR-201', 'TR-202', 'TR-203'],
                         f'three actionable trials expected, got {actionable}')

        exclude_label = next(o for o in approved_outcomes if re.search(r'exclud', o, re.I))
        unknown_label = next(o for o in approved_outcomes
                             if re.search(r'unknown|need evidence|uncertain|review', o, re.I))

        excluded = find('TR-204')
        self.assertEqual(excluded['cells'][outcome_col], exclude_label,
                         f'the open-opportunity record must take the exclusion outcome: {excluded["cells"]}')
        self.assertRegex(excluded['cells'][reason_col] + ' ' + excluded['cells'][evidence_col],
                         r'open opportunity|OP-6104')

        unknown = find('TR-205')
        self.assertEqual(unknown['cells'][outcome_col], unknown_label,
                         f'the unknown record must take the unknown outcome: {unknown["cells"]}')
        self.assertRegex(unknown['cells'][reason_col] + ' ' + unknown['cells'][evidence_col],
                         r'unknown|not recorded|need evidence')

        order = [r['cells'][record_col] for r in obj['rows']]
        actionable_positions = [i for i, cell_text in enumerate(order)
                                if any(rid in cell_text for rid in ('TR-201', 'TR-202', 'TR-203'))]
        other_positions = [i for i, cell_text in enumerate(order)
                           if any(rid in cell_text for rid in ('TR-204', 'TR-205'))]
        self.assertLess(max(actionable_positions), min(other_positions),
                        f'actionable rows must sort first: {order}')

        for rid in ('TR-201', 'TR-202', 'TR-203'):
            row = find(rid)
            self.assertIn('activation call not booked', row['cells'][evidence_col],
                          f'the actionable evidence must show the activation-call fact: {row["cells"]}')
            self.assertIn(row['cells'][evidence_col], UNSEEN_PACKET,
                          'evidence must be a verbatim quote from the fresh packet')

        # 8. The result is editable, and the CSV carries reason and evidence.
        index = obj['rows'].index(find('TR-202'))
        note = page.get_by_role('textbox', name=f'Row {index + 1}, {fields[reason_col]}', exact=True)
        note.fill(OPERATOR_NOTE)
        note.press('Tab')
        exported = export_csv(page)
        row = next(r for r in exported if 'TR-202' in r[fields[record_col]])
        self.assertIn(OPERATOR_NOTE, row[fields[reason_col]])
        self.assertTrue(row[fields[evidence_col]].strip())

        # 9. Disable, then remove the rule. The saved result survives both.
        ui.open_skills()
        ui.disable_button(APPROVED_NAME).click()
        run = ui.run_button(APPROVED_NAME)
        self.assertTrue(run.count() == 0 or run.first.is_disabled(),
                        'a disabled rule must not be runnable')
        ui.remove_button(APPROVED_NAME).click()
        page.get_by_role('button', name=f'Confirm remove {APPROVED_NAME}', exact=True).click()
        self.assertEqual(ui.skills_count(), '0')

        page.reload()
        ui.open_skills()
        self.assertEqual(ui.skills_count(), '0')
        page.locator('#library summary').click()
        page.get_by_role('button', name=re.compile(re.escape(obj['title']))).first.click()
        page.locator('#object-panel[data-open="true"]').wait_for()
        self.assertIn('TR-202', page.locator('#object-panel input').evaluate_all(
            'es => es.map(e => e.value).join(" ")'))
        page.get_by_text(re.compile(r'Rule · ' + re.escape(APPROVED_NAME))).wait_for()
        note = page.get_by_role('textbox', name=f'Row {index + 1}, {fields[reason_col]}', exact=True)
        self.assertIn(OPERATOR_NOTE, note.input_value())

    def test_portable_skill_handoff_between_profiles(self):
        page, ui = self.page, self.ui

        # 1. Profile A: teach and approve a rule.
        attach(page, HANDOFF_PACKET)
        ui.prompt().fill(TEACH_PROMPT)
        _, answer, _ = submit(page, lambda: ui.submit_button().click())
        self.assertTrue(answer['object'] and answer['object']['rows'], answer)
        ui.teach_button().click()
        dialog = ui.dialog()
        dialog.wait_for()
        dialog.locator('#skill-correction').fill(CORRECTION)
        _, proposal, _ = submit(
            page,
            lambda: dialog.locator('#skill-draft').click(),
            terminal=('skill-proposal',),
        )
        skill = proposal['skill']
        self.assertEqual(skill_problems(skill), [])
        page.get_by_text(re.compile(r'Review skill before saving', re.I)).wait_for()
        dialog.locator('#skill-name').fill(HANDOFF_NAME)
        dialog.locator('#skill-save').click()
        self.assertEqual(ui.skills_count(), '1')

        # 2. Export: the file carries the rule definition and a version, nothing else.
        ui.open_skills()
        ui.export_button(HANDOFF_NAME).click()
        export_dialog = page.get_by_role('dialog').filter(
            has=page.get_by_role('link', name=re.compile(r'^Download .+\.json$', re.I)))
        export_dialog.wait_for()
        with page.expect_download() as download:
            export_dialog.get_by_role('link', name=re.compile(r'^Download .+\.json$', re.I)).click()
        filename = download.value.suggested_filename
        self.assertTrue(filename.endswith('.json'), filename)
        raw = download.value.path().read_bytes()
        payload = json.loads(raw)
        self.assertEqual(set(payload), {'format', 'version', 'skill'},
                         f'the export must carry only the rule and a version: {sorted(payload)}')
        self.assertEqual(payload['format'], 'operator-skill')
        self.assertEqual(payload['version'], 1)
        self.assertEqual(set(payload['skill']), {'name', 'instructions', 'outcomes'})
        self.assertEqual(payload['skill']['name'], HANDOFF_NAME)
        self.assertEqual(payload['skill']['outcomes'], skill['outcomes'])
        self.assertEqual(payload['skill']['instructions'], skill['instructions'])
        exported = json.dumps(payload)
        for old in ('Juniper', 'Kestrel', 'TR-30', 'sources', 'object', 'history', 'previous'):
            self.assertNotIn(old, exported, f'the export carried {old!r}')

        # 3. Profile B: a fresh browser profile imports the file and previews it.
        context = self.browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
        self.addCleanup(context.close)
        second = context.new_page()
        second.set_default_timeout(20_000)
        second.goto(ORIGIN)
        other = Ui(second)
        self.assertEqual(other.skills_count(), '0')
        other.open_skills()
        second.locator('#skill-file').set_input_files({
            'name': filename,
            'mimeType': 'application/json',
            'buffer': raw,
        })
        review = second.locator('#skill-dialog')
        review.wait_for()
        second.get_by_text(re.compile(r'Review skill before saving', re.I)).wait_for()
        self.assertIn(filename, other.import_origin(review))
        self.assertEqual(review.locator('#skill-name').input_value(), HANDOFF_NAME)
        self.assertEqual(review.locator('#skill-instructions').input_value(), skill['instructions'])
        self.assertEqual([i.input_value() for i in review.get_by_label(re.compile(r'^Outcome \d+$', re.I)).all()],
                         skill['outcomes'])
        # Nothing is saved or runnable before the explicit approval.
        self.assertEqual(other.skills_count(), '0')
        self.assertEqual(other.run_button(HANDOFF_NAME).count(), 0)

        review.locator('#skill-save').click()
        self.assertEqual(other.skills_count(), '1')

        # 4. The imported rule runs normally on a fresh packet.
        other.open_skills()
        other.run_button(HANDOFF_NAME).click()
        second.get_by_text(re.compile(r'Running skill: ' + re.escape(HANDOFF_NAME), re.I)).wait_for()
        attach(second, UNSEEN_PACKET)
        other.prompt().fill(RUN_PROMPT)
        body, result, _ = submit(second, lambda: other.submit_button().click())
        self.assertEqual(body['skillAction']['type'], 'run')
        self.assertEqual(body['skillAction']['skill']['name'], HANDOFF_NAME)
        self.assertEqual(body['skillAction']['skill']['outcomes'], skill['outcomes'])
        self.assertIsNone(body['previous'])
        self.assertEqual(body['history'], [])
        self.assertEqual(len(body['sources']), 1)
        self.assertIn('TR-201', body['sources'][0]['text'])
        obj = result['object']
        self.assertTrue(obj and obj['rows'], result)
        fields = obj['fields']
        record_col = column(fields, r'record|account|trial')
        outcome_col = column(fields, r'outcome|status|decision')
        actionable = [r for r in obj['rows']
                      if r['cells'][outcome_col] == skill['outcomes'][0]]
        self.assertGreaterEqual(len(actionable), 3, f'expected three actionable rows: {obj["rows"]}')
        excluded = next(r for r in obj['rows'] if 'TR-204' in r['cells'][record_col])
        self.assertNotEqual(excluded['cells'][outcome_col], skill['outcomes'][0])
        unknown = next(r for r in obj['rows'] if 'TR-205' in r['cells'][record_col])
        self.assertNotEqual(unknown['cells'][outcome_col], skill['outcomes'][0])


if __name__ == '__main__':
    unittest.main()
