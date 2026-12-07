"""Shared job driving for the browser checks.

The four phase checks (phase1_check.py to phase4_check.py) and the all-jobs check reach a
library job the same way: start one live.mjs, open a fresh browser at /surface/, type the
scenario's request and attach its material, answer intake's choice card and every card the job
asks from the scenario's operator answers, and capture the job's own NDJSON stream. This module
is that shared code; each check keeps its own evidence, motion sampling and deeper assertions.

Nothing here routes, rewrites or intercepts a request.
"""
import json
import os
import socket
import subprocess
import time
from pathlib import Path

import motion_recorder as motion
from choice_card import answer_choice_card, choice_card_up

FORBIDDEN_PORTS = set(range(59560, 59564))


def ensure_phase1_scenarios() -> None:
    """phase1-scenarios.json is generated and git ignores it, so a fresh checkout does not have
    it. Generate it, as the Phase 1 check's own instructions say, rather than run without those
    eight jobs. The Phase 1 and all-jobs checks both read it."""
    here = Path(__file__).parent
    target = here / 'phase1-scenarios.json'
    if target.exists():
        return
    subprocess.run(['node', 'test/browser/phase1_scenarios.ts'], cwd=here.parents[1], check=True, capture_output=True)
    if not target.exists():
        raise SystemExit('node test/browser/phase1_scenarios.ts did not write ' + target.name)


def port_range(default):
    """The ports a check may bind: BROWSER_PORTS=<first>-<last> keeps a run inside its caller's
    own range; without it, the check's own range."""
    spec = os.environ.get('BROWSER_PORTS', '').strip()
    if not spec:
        return default
    first, last = (int(part) for part in spec.split('-'))
    return range(first, last + 1)


def run_key(job_id: str, tag: str | None = None) -> str:
    """The key one run of a job is kept under. A rerun of the same job (reduced motion, a phone
    viewport) has its own key, `<job>@reduced`, `<job>@phone`: its own stream file and summary
    entry, so no run overwrites another."""
    return job_id if tag is None else job_id + '@' + tag


def job_of(key: str) -> str:
    """The library job a run key belongs to."""
    return key.split('@')[0].removesuffix('-declined')


def free_port(port_range, forbidden=FORBIDDEN_PORTS):
    """The first free port in `port_range`, never one reserved."""
    for port in port_range:
        if port in forbidden:
            continue
        with socket.socket() as probe:
            try:
                probe.bind(('127.0.0.1', port))
            except OSError:
                continue
        return port
    raise RuntimeError('no free port in ' + str(port_range[0]) + '-' + str(port_range[-1]))


def pick_port() -> int:
    """A free port for a check that has no range of its own: inside BROWSER_PORTS when it is set,
    otherwise any free port outside the reserved ones."""
    if os.environ.get('BROWSER_PORTS', '').strip():
        return free_port(port_range(None))
    for _ in range(50):
        with socket.socket() as probe:
            probe.bind(('127.0.0.1', 0))
            port = probe.getsockname()[1]
        if port not in FORBIDDEN_PORTS:
            return port
    raise RuntimeError('no free port outside the reserved range')


def start_live(root, port):
    """Start one live.mjs at `root` on `port`; the caller stops it by this handle."""
    return subprocess.Popen(
        ['node', 'prototype/live.mjs'],
        cwd=str(root), env={**os.environ, 'PORT': str(port)},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


def wait_for_health(url, child, deadline_s=240):
    import urllib.request
    end = time.time() + deadline_s
    log = ''
    while time.time() < end:
        if child.poll() is not None:
            raise RuntimeError('live.mjs exited: ' + log[-800:])
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status == 200:
                    return
        except Exception:
            time.sleep(0.5)
    raise RuntimeError('live.mjs did not become ready')


def scenario_files(scenario, workdir: Path) -> list:
    """Write the scenario's material as files the composer accepts, and return their paths."""
    workdir.mkdir(parents=True, exist_ok=True)
    paths = []
    for item in scenario['material']:
        path = workdir / (item['id'] + '.txt')
        path.write_text(item['text'])
        paths.append(path)
    return paths


def new_run_context(browser, width=1280, height=900, dark=False, reduced=False):
    """One fresh browser context for one run, with the motion recorder installed (ADR 0008)."""
    context = browser.new_context(
        viewport={'width': width, 'height': height},
        color_scheme='dark' if dark else 'light',
        reduced_motion='reduce' if reduced else 'no-preference',
    )
    motion.install(context)
    return context


def read_end_state(page) -> dict:
    """What the canvas says at the end of a run: the outcome line, the job state line and its
    tone (a rejected op draws "Stream error"), and any error card."""
    return page.evaluate("""() => ({
        outcome: document.querySelector('.outcome')?.innerText.trim() ?? '',
        state: document.querySelector('#job .state')?.textContent.trim() ?? '',
        stateTone: document.querySelector('#job .state')?.dataset.tone ?? '',
        errorCards: [...document.querySelectorAll('.error-card')].map(el => el.innerText.slice(0, 200).replace(/\\s+/g, ' ')),
    })""")


def read_recorded(page) -> list:
    """Every value set the canvas drew under "Recorded", with its stage, subject, producer and
    the criterion it is attached to, and each value's receipts (source, record, field, excerpt):
    what a fields.recorded op put on the page."""
    return page.evaluate("""() => [...document.querySelectorAll('.recorded[data-recorded]')].map(el => ({
        stage: el.dataset.recordedStage ?? '', subject: el.dataset.subject ?? '', by: el.dataset.by ?? '',
        criterion: el.dataset.criterion ?? '',
        values: [...el.querySelectorAll('.recorded-value')].map(v => ({
            field: v.dataset.field ?? '', value: v.querySelector('.recorded-text')?.textContent ?? '',
            receipts: [...v.querySelectorAll('.phase4-receipt')].map(r => [
                r.querySelector('.phase4-receipt-source')?.textContent ?? '',
                r.querySelector('.phase4-receipt-record')?.textContent ?? '',
                r.querySelector('.phase4-receipt-field')?.textContent ?? '',
                (r.querySelector('.phase4-receipt-excerpt')?.textContent ?? '').replace(/^\u201c/, '').replace(/\u201d$/, ''),
            ].join('\u2502')),
        })),
    }))""")


def end_problem(end: dict, expect: str = 'done') -> str | None:
    """Why a run's end state is not the one the check expects, or None.

    A run that ends with no outcome (the deadline passed, or the outcome line was never drawn),
    with the stream-error state, or with an outcome other than the expected one fails. A job
    that ends stopped, refused or empty is never a pass; the deliberate negative path expects
    'stopped' and says so.
    """
    if end.get('stateTone') == 'error' and end.get('state') == 'Stream error':
        return 'the canvas shows the stream-error state'
    if end.get('errorCards'):
        return 'the canvas shows an error card: ' + end['errorCards'][0]
    outcome = end.get('outcome') or ''
    if not outcome:
        return 'no outcome reached the canvas'
    if expect == 'done':
        if not outcome.startswith('Done'):
            return 'the outcome is not Done: ' + outcome[:80]
    elif outcome.startswith('Done'):
        return 'the outcome is Done, where the check expected the job to stop'
    return None


def common_problems(key: str, seen: dict) -> list[str]:
    """The failures every check holds a run to, from the run's summary entry: the browser's own
    errors, the end state, the motion recorder's verdict and the 390 px overflow."""
    problems = []
    if seen.get('consoleErrors') or seen.get('pageErrors') or seen.get('foreignRequests'):
        problems.append(key + ' (clean)')
    end = seen.get('end')
    if end is None:
        problems.append(key + ' (no end state recorded)')
    else:
        why = end_problem(end, seen.get('expect', 'done'))
        if why:
            problems.append(key + ' (' + why + ')')
    recorded = seen.get('motion')
    if recorded is None:
        problems.append(key + ' (no motion recorded)')
    elif recorded['violations']:
        problems.append(key + ' (motion: ' + recorded['violations'][0]['why'] + ')')
    if seen.get('overflow'):
        problems.append(key + ' (overflow)')
    return problems


def open_surface(page, origin):
    page.goto(origin + '/surface/')
    page.wait_for_selector('[data-composer="send"]')


def attach_material(page, scenario, workdir: Path):
    for path in scenario_files(scenario, workdir):
        page.set_input_files('input[type="file"]', str(path))
    page.fill('textarea[aria-label="Request"]', scenario['request'])


class Capture:
    """The browser's own evidence: console and page errors, requests that left the origin, and
    the job's NDJSON responses. Install before the page navigates; `body` reads the stream after
    the job ends."""

    def __init__(self):
        self.console_errors = []
        self.page_errors = []
        self.foreign = []
        self.responses = []

    def install(self, page, origin):
        page.on('console', lambda m: self.console_errors.append('console.' + m.type + ': ' + m.text)
                if m.type in ('error', 'warning') else None)
        page.on('pageerror', lambda e: self.page_errors.append(str(e)))
        page.on('request', lambda request: self.foreign.append(request.url)
                if request.url.startswith('http') and not request.url.startswith(origin + '/') else None)
        page.on('response', lambda response: self.responses.append(response)
                if response.request.method == 'POST' and response.status == 200
                and response.url.startswith(origin + '/api/jobs')
                and not response.url.rstrip('/').endswith('/answer')
                and 'ndjson' in (response.headers.get('content-type') or '') else None)
        return self

    @property
    def body(self) -> str:
        return self.responses[0].text() if self.responses else ''

    def failed(self) -> bool:
        return bool(self.console_errors or self.page_errors or self.foreign)


def open_request_ids(page) -> list:
    """The cards on the page with no answer yet (a scenario card's pointer stays open until the
    change it points at is sent)."""
    return page.evaluate("() => [...document.querySelectorAll('[data-request]:not(.answered)')].map(el => el.dataset.request)")


def request_kind(page, request_id: str) -> str:
    return page.evaluate(f"() => document.querySelector('[data-request=\"{request_id}\"]')?.dataset.kind ?? ''")


def request_criterion(page, request_id: str) -> str:
    return page.evaluate(f"() => document.querySelector('[data-request=\"{request_id}\"]')?.dataset.criterion ?? ''")


def request_fields(page, request_id: str) -> list:
    return page.evaluate(
        f"() => [...document.querySelectorAll('[data-request=\"{request_id}\"] input')].map(i => i.getAttribute('aria-label'))")


def answer_request(page, request_id: str, scenario: dict, error, state: dict) -> str:
    """Answer one open card from the scenario's operator answers, as a person would.

    Returns the card's kind. A card the scenario has no answer for is recorded through `error`
    and never skipped silently. `state['edited']` remembers a plan job's one change so a second
    scenario card is told apart.
    """
    operator = scenario.get('operator') or {}
    kind = request_kind(page, request_id)
    criterion = request_criterion(page, request_id)
    if kind == 'fields':
        values = (operator.get('fields') or {}).get(criterion, {})
        for field in request_fields(page, request_id):
            value = values.get(field)
            if value is None:
                error('no scenario value for ' + str(criterion) + ' / ' + str(field))
                value = 'not expected'
            page.fill(f'[data-request="{request_id}"] input[aria-label="{field}"]', value)
        page.click(f'[data-request="{request_id}"] button[data-answer="confirm"]')
        return kind
    if kind == 'classify':
        class_id = (operator.get('classify') or {}).get(criterion)
        if class_id is None:
            error('no scenario class for ' + str(criterion))
            return kind
        selector = f'[data-request="{request_id}"] button[data-answer="classify"][data-class="{class_id}"]'
        if page.locator(selector).count() == 0:
            error('the classify card offers no class ' + class_id + ' for ' + str(criterion))
            return kind
        page.click(selector)
        return kind
    if kind == 'scenario':
        change = scenario.get('change') or operator.get('scenario')
        if not change:
            error('a scenario card the scenario has no change for: ' + request_id)
            return kind
        if state.get('edited'):
            error('a second scenario card: ' + request_id)
            return kind
        state['edited'] = True
        for case in ('baseline', 'scenario'):
            if case in change:
                page.fill(f'[data-step="{change["stepId"]}"] input[data-case="{case}"]', str(change[case]))
        page.click(f'button[data-send="{change["stepId"]}"]')
        return kind
    # attest is the remaining kind.
    if criterion not in (operator.get('attest') or []):
        error('an attestation the scenario did not expect: ' + str(criterion))
        return kind
    page.click(f'[data-request="{request_id}"] button[data-answer="confirm"]')
    return kind


def gate_regions(page) -> list:
    return page.evaluate(
        """() => [...document.querySelectorAll('[data-region] button[data-gate="approve"], [data-region] button[data-gate="decline"]')]
                 .map(b => b.closest('[data-region]').dataset.region)""")


def answer_gate(page, region: str, decision: str = 'approve'):
    page.click(f'[data-region="{region}"] button[data-gate="{decision}"]')


def visible_met_count(page) -> int:
    return page.evaluate("""() => [...document.querySelectorAll('.criterion[data-met="true"]')]
        .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0
            && el.querySelector('.box svg')
            && getComputedStyle(el.querySelector('.box svg')).opacity === '1').length""")


def criteria_total(page) -> int:
    return page.locator('.criterion').count()


def widest_overhang(page) -> float:
    return page.evaluate("() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")


def has_horizontal_scroll(page) -> bool:
    return page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
