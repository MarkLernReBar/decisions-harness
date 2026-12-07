"""Canvas check: approve (both requests and the gate, with a pause check), decline,
not-yet, T01's fields form, 390px dark, reduced motion, hand-offs and criteria basis.

The canvas is served by `vite preview` (base /surface/) on a free port. Screenshots land
in test/browser/shots/. Every path must run with zero console errors or page errors.
Every reduced-motion path reads the recorder's log of every animation the page started and fails
on any that is not an opacity or colour change of 150 ms or less (ADR 0008).

CHECK_PATH=approve|decline|not-yet|refused|unknown|t01|reduced|change-* runs a single path, for planted-break
demonstrations; unset runs all of them. The change paths run the fixtures the generator
wrote (scripts/write-change-streams.ts).
"""
import json
import re
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

import job_runner as jr
import motion_recorder as motion

SURFACE = Path(__file__).resolve().parents[2]
SHOTS = Path(__file__).parent / 'shots'
FORBIDDEN_PORTS = set(range(59560, 59564))
ONLY = os.environ.get('CHECK_PATH') or None

# The motion recorder (motion_recorder.py) is installed on every context as an init script and
# records every animation the page starts. Under reduced motion every record must be an opacity
# or colour change of 150 ms or less, once, with no CSS keyframes (ADR 0008).

results = {}

# The change fixtures the generator writes; each replays the sample job with its T06 gate
# modified, so the canvas shows the values, not the stream's booleans.
# The Phase 4 define, monitor and communicate replays (fixtures/streams/phase4/). Each path
# answers the requests the replay holds on, then reads the regions the stream fills.
PHASE4_PATHS = {
    'phase4-n13': dict(replay='N13', answers=[('ask-classify', 'classify', 'expansion')]),
    'phase4-n09': dict(replay='N09', answers=[('ask-classify', 'classify', 'recalculated')]),
    'phase4-a08': dict(replay='A08', shot='phase4-a08-1280.png'),
    'phase4-a08-phone': dict(replay='A08', width=390, height=844, dark=True, shot='phase4-a08-390-dark.png', overflow=True),
    'phase4-e06': dict(replay='E06', answers=[('ask-cleared', 'confirm', None)], shot='phase4-e06-1280.png'),
    'phase4-e06-phone': dict(replay='E06', answers=[('ask-cleared', 'confirm', None)], width=390, height=844, dark=True, shot='phase4-e06-390-dark.png', overflow=True),
    'phase4-classify': dict(replay='N13', pending='ask-classify', shot='phase4-classify-1280.png'),
    'phase4-classify-phone': dict(replay='N13', pending='ask-classify', width=390, height=844, dark=True, shot='phase4-classify-390-dark.png', overflow=True),
    'phase4-teach-fail': dict(replay='teach-fail', answers=[('ask-classify', 'classify', 'renewal')]),
    'phase4-definition-again': dict(replay='definition-again', answers=[('ask-classify', 'classify', 'renewal'), ('ask-classify-2', 'classify', 'expansion')]),
    'phase4-check-misses': dict(replay='check-misses'),
    'phase4-a08-unexplained': dict(replay='a08-unexplained'),
    'phase4-draft-rewritten': dict(replay='draft-rewritten', answers=[('ask-cleared', 'confirm', None)]),
    'phase4-claims-unsupported': dict(replay='claims-unsupported', answers=[('ask-cleared', 'confirm', None)]),
    'phase4-reduced': dict(replay='N13', answers=[('ask-classify', 'classify', 'expansion')], reduced=True),
    'phase4-a08-reduced': dict(replay='A08', reduced=True),
    'phase4-e06-reduced': dict(replay='E06', answers=[('ask-cleared', 'confirm', None)], reduced=True),
    'phase4-n09-reduced': dict(replay='N09', answers=[('ask-classify', 'classify', 'recalculated')], reduced=True),
}

CHANGE_PATHS = {
    # replay name -> (what to answer, what to assert)
    'change-clean': 'approve',
    'change-decline': 'decline',
    'change-replay-disagrees': 'approve',
    'change-readback-misses': 'approve',
    'change-control-changed': 'approve',
    'change-outside': 'approve',
    'change-readback-later': 'approve',
    'change-log-omits-write': 'approve',
}


def is_dark(bg) -> bool:
    """The canvas background is a dark paper: every channel of its computed rgb is under 60.
    (Before ADR 0018 the check compared with the light paper's first channel, 243; the cockpit's
    light paper is rgb(244, 243, 236), so that comparison would pass a light page.)"""
    match = re.match(r'rgba?\((\d+),\s*(\d+),\s*(\d+)', bg or '')
    return bool(match) and max(int(match.group(i)) for i in (1, 2, 3)) < 60


def free_port():
    return jr.pick_port()


def wait_for_server(url, deadline_s=30):
    import urllib.request
    end = time.time() + deadline_s
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status == 200:
                    return
        except Exception:
            time.sleep(0.2)
    raise RuntimeError('vite preview did not come up')


LEDGER_SENDS = "() => document.querySelectorAll('[data-region=\"ledger\"] .chip[data-tone=\"clear\"]').length >= {}"

# A criterion's basis, read the way a reader does: from visible tag text, not attributes.
BASIS_JS = """() => {
    const tags = [...document.querySelectorAll('.criterion .basis')].filter(t => t.offsetWidth > 0 && t.offsetHeight > 0);
    const text = tags.map(t => t.innerText.trim().toLowerCase());
    return {total: tags.length,
            partner: text.filter(t => t === 'stated by the partner').length,
            shape: text.filter(t => t === 'required by this shape').length};
}"""

with sync_playwright() as p:
    subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
    port = free_port()
    preview = subprocess.Popen(
        ['npx', 'vite', 'preview', '--host', '127.0.0.1', '--port', str(port), '--strictPort'],
        cwd=SURFACE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base = f'http://127.0.0.1:{port}/surface/'
    try:
        wait_for_server(f'http://127.0.0.1:{port}/surface/')
        browser = p.chromium.launch(channel='chrome', headless=True)

        def open_page(name, width, height, replay='sample', dark=False, reduced=False):
            context = browser.new_context(
                viewport={'width': width, 'height': height},
                color_scheme='dark' if dark else 'light',
                reduced_motion='reduce' if reduced else 'no-preference',
            )
            motion.install(context)
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
            page.on('console', lambda m: errors.append('console.' + m.type + ': ' + m.text)
                    if m.type in ('error', 'warning') else None)
            page.goto(base + '?replay=' + replay)
            page.wait_for_selector('#run:not([disabled])')
            return context, page, errors

        def motion_report(page, reduced):
            # What the recorder saw on this page, and under reduced motion every ADR 0008 violation.
            return motion.report(motion.read_checked(page), reduced)

        def met(page):
            # The tick the reader sees: a rendered criterion whose check icon is drawn at
            # full opacity, not the data-met attribute.
            return page.evaluate("""() => [...document.querySelectorAll('.criterion[data-met="true"]')]
                .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0
                    && el.querySelector('.box svg')
                    && getComputedStyle(el.querySelector('.box svg')).opacity === '1')
                .length""")

        def reconciles(page):
            return page.evaluate("""() => [...document.querySelectorAll('.reconciles')]
                .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0
                    && el.innerText.includes('Reconciles')).length""")

        def chips_of(page, region):
            # The chip labels a reader sees, with their raw dispositions, per ledger: a chip
            # that is not rendered, hidden or drawn below full opacity reads as no label.
            return page.evaluate(
                f"""() => [...document.querySelectorAll('[data-region="{region}"] .row')].map(row => {{
                    const chip = row.querySelector('.chip');
                    const style = chip ? getComputedStyle(chip) : null;
                    const seen = chip && chip.offsetWidth > 0 && chip.offsetHeight > 0
                        && style.opacity === '1' && style.visibility !== 'hidden';
                    return {{label: seen ? chip.innerText : '', raw: chip?.dataset.disposition ?? ''}};
                }})""" )

        def tally(page, region):
            return page.evaluate(
                f"() => [...document.querySelectorAll('[data-region=\"{region}\"] .tally .num')].map(n => n.textContent)")

        def confirm_request(page, request_id, timeout=60000):
            page.wait_for_selector(f'[data-request="{request_id}"] button[data-answer="confirm"]', timeout=timeout)
            page.click(f'[data-request="{request_id}"] button[data-answer="confirm"]')

        def visible(page, selector):
            # What a reader sees: wait for the element to be visibly rendered, then read
            # its rendered text. A display:none element never becomes visible, so the
            # assertion fails instead of reading through the hidden markup.
            locator = page.locator(selector)
            locator.wait_for(state='visible', timeout=10000)
            return locator.inner_text()


        # 6. The change variants: the same story and rules as the approve path, run against
        #    gates whose values were bent on purpose. The canvas must show what the values
        #    say, not the stream's booleans.
        for replay in ([ONLY] if ONLY in CHANGE_PATHS else (list(CHANGE_PATHS) if ONLY is None else [])):
            context, page, errors = open_page(replay, 1280, 900, replay=replay)
            page.click('#run')
            # The change fixtures carry T02's attestation before the gate and T06's after
            # it: the replay holds on ask-sender, then on the gate, then on ask-correction.
            try:
                confirm_request(page, 'ask-sender', timeout=30000)
                page.wait_for_selector('[data-region="writes"] [data-gate-id]', timeout=120000)
            except Exception as error:
                results[replay] = dict(
                    setup_failed=True, setup_error=str(error)[:200],
                    page_text=page.locator('body').inner_text()[:400].replace(chr(10), ' | '),
                    errors=errors,
                )
                context.close()
                continue
            time.sleep(0.5)
            page.screenshot(path=str(SHOTS / f'{replay}-gate.png'), full_page=True)
            # What the operator reads before answering: the preview, the controls, the
            # replay line and the gate's exact action with its digest.
            preview_text = visible(page, '[data-region="writes"] .writes[data-writes]')
            controls_count = page.evaluate("() => document.querySelector('[data-controls]')?.dataset.controls ?? '0'")
            replay_line = visible(page, '[data-region="writes"] .checkline')
            gate_text = visible(page, '[data-region="writes"] .gate')
            digest_shown = page.evaluate("() => (document.querySelector('.gate .by')?.textContent ?? '').includes('sha256:')")
            wayback_writes = page.evaluate(
                "() => {const el = document.querySelector('.wayback-writes');"
                "return el ? {places: el.dataset.waybackWrites, text: el.innerText.split(String.fromCharCode(10)).join(' ')} : null;}")
            if replay == 'change-decline':
                page.click('button[data-gate="decline"]')
                page.wait_for_selector('text=Stopped before the change >> visible=true', timeout=20000)
                nothing_written = page.evaluate(
                    "() => document.body.innerText.includes('nothing was written')")
                readback_shown = page.locator('.readback').count()
                page.screenshot(path=str(SHOTS / f'{replay}-stopped.png'), full_page=True)
                state_text = page.locator('.state').text_content()
                results[replay] = dict(
                    preview=preview_text[:200], controls_count=controls_count, replay_line=replay_line[:200],
                    gate_text=gate_text[:200], digest_shown=digest_shown, nothing_written=nothing_written,
                    readback_shown=readback_shown, state=state_text, met=met(page), errors=errors,
                    wayback_writes=wayback_writes,
                )
            else:
                try:
                    page.click('button[data-gate="approve"]')
                    # After the gate the replay holds on T06's attestation (in every
                    # variant), then the readback lands — in the write-set region or, in
                    # the later-stage variant, in its own stage's readback region.
                    confirm_request(page, 'ask-correction', timeout=120000)
                    page.wait_for_selector('.readback', timeout=30000)
                    page.wait_for_selector('.outcome', timeout=30000)
                    time.sleep(0.5)
                    readback_text = visible(page, '.readback .checkline')
                    readback_places = ''
                    if page.locator('.readback-places').count():
                        readback_places = visible(page, '.readback-places')
                    readback_attr = page.evaluate("() => document.querySelector('.readback')?.dataset.readback ?? 'absent'")
                    replay_attr = page.evaluate("() => document.querySelector('.checkline[data-replay]')?.dataset.replay ?? 'absent'")
                    met_after = met(page)
                    done = page.locator('.outcome').inner_text() if page.locator('.outcome').count() else ''
                    results[replay] = dict(
                        preview=preview_text[:200], controls_count=controls_count, replay_line=replay_line[:300],
                        gate_text=gate_text[:200], digest_shown=digest_shown, readback_text=readback_text[:400],
                        readback_places=readback_places,
                        readback_attr=readback_attr, replay_attr=replay_attr, met=met_after, outcome=done,
                        wayback_writes=wayback_writes, errors=errors,
                    )
                except Exception as error:
                    results[replay] = dict(
                        post_failed=True, post_error=str(error)[:200],
                        page_text=page.locator('body').inner_text()[:500].replace(chr(10), ' | '),
                        preview=preview_text[:200], controls_count=controls_count,
                        replay_line=replay_line[:200], gate_text=gate_text[:200],
                        digest_shown=digest_shown, errors=errors,
                    )
                page.screenshot(path=str(SHOTS / f'{replay}-readback.png'), full_page=True)
            context.close()

        if ONLY is None or ONLY == 'approve':
            # 1. Approve path, desktop light: both attest requests and the gate, with a pause
            #    check mid-run. Hand-offs, the record link and the basis are asserted here.
            context, page, errors = open_page('approve', 1280, 900)
            page.click('#run')
            page.wait_for_function(LEDGER_SENDS.format(6), timeout=30000)
            page.screenshot(path=str(SHOTS / 'mid-run.png'), full_page=True)
            page.click('#pause')
            status_before = page.locator('[data-region="ledger"] .status').text_content()
            time.sleep(0.9)
            status_after = page.locator('[data-region="ledger"] .status').text_content()
            paused_ok = status_before == status_after and page.locator('#pause').text_content() == 'Resume'
            page.click('#pause')  # resume

            # T02's attest request: the criterion, the prompt and the hand-off it follows.
            page.wait_for_selector('[data-request="ask-sender"] button[data-answer="confirm"]', timeout=60000)
            time.sleep(0.5)  # let the card's entrance finish before the shot
            request_text = visible(page, '[data-request="ask-sender"]')
            page.screenshot(path=str(SHOTS / 'request-card.png'), full_page=True)
            page.click('[data-request="ask-sender"] button[data-answer="confirm"]')
            page.wait_for_selector('[data-request="ask-sender"] .request-line', timeout=10000)
            answered_line = visible(page, '[data-request="ask-sender"] .request-line')
            answered_context = visible(page, '[data-request="ask-sender"]')
            time.sleep(0.5)
            page.screenshot(path=str(SHOTS / 'request-answered.png'), full_page=True)

            withhold = visible(page, '[data-handoff="withhold-list"]')
            page.screenshot(path=str(SHOTS / 'handoff.png'), full_page=True)

            page.wait_for_selector('button[data-gate="approve"]', timeout=60000)
            met_at_gate = met(page)
            gate_tally = tally(page, 'ledger')
            ledger_status = visible(page, '[data-region="ledger"] .status')
            fix_status = visible(page, '[data-region="fix-check"] .status')
            reconciles_visible = reconciles(page) == 2
            ledger_chips = chips_of(page, 'ledger')
            page.screenshot(path=str(SHOTS / 'gate.png'), full_page=True)
            page.click('button[data-gate="approve"]')

            # T06's attest request, after the gate.
            confirm_request(page, 'ask-correction')
            page.wait_for_selector('text=Done · 13 of 13 criteria met >> visible=true', timeout=20000)
            met_done = met(page)
            basis = page.evaluate(BASIS_JS)
            affected = visible(page, '[data-handoff="affected"]')
            outcome = visible(page, '.outcome')
            readback = visible(page, '[data-region="writes"] [data-readback] .checkline')
            fix_chips = chips_of(page, 'fix-check')
            link_resolves = page.evaluate(
                "() => {const a = document.querySelector('[data-handoff=\"withhold-list\"] a[href^=\"#region-\"]');"
                "if (!a) return false; const id = a.getAttribute('href').slice(1); return document.getElementById(id) !== null;}")
            page.screenshot(path=str(SHOTS / 'done.png'), full_page=True)
            results['approve'] = dict(
                paused_ok=paused_ok, request_text=request_text, answered_line=answered_line,
                answered_context=answered_context, withhold=withhold, affected=affected,
                gate_tally=gate_tally, met_at_gate=met_at_gate, met_done=met_done, basis=basis,
                ledger_status=ledger_status, fix_status=fix_status, reconciles_visible=reconciles_visible,
                outcome=outcome, readback=readback, link_resolves=link_resolves,
                ledger_chips=ledger_chips, fix_chips=fix_chips, errors=errors,
            )
            context.close()

        if ONLY is None or ONLY == 'decline':
            # 2. Decline path, 390 px, dark: confirm T02's request, then decline the gate.
            #    Overflow is measured with the request card open, before it collapses.
            context, page, errors = open_page('decline', 390, 844, dark=True)
            canvas_bg = page.evaluate("() => getComputedStyle(document.querySelector('.canvas')).backgroundColor")
            page.click('#run')
            page.wait_for_function(LEDGER_SENDS.format(4), timeout=30000)
            page.wait_for_selector('[data-request="ask-sender"] button[data-answer="confirm"]', timeout=60000)
            time.sleep(0.5)
            page.screenshot(path=str(SHOTS / 'request-card-phone.png'), full_page=True)
            overflow_open_card = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
            widest = page.evaluate(
                "() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")
            page.click('[data-request="ask-sender"] button[data-answer="confirm"]')
            page.wait_for_selector('[data-request="ask-sender"] .request-line', timeout=10000)
            answered_phone = visible(page, '[data-request="ask-sender"] .request-line')
            answered_context_phone = visible(page, '[data-request="ask-sender"]')
            time.sleep(0.5)
            page.screenshot(path=str(SHOTS / 'request-answered-phone.png'), full_page=True)
            withhold_phone = visible(page, '[data-handoff="withhold-list"]')
            page.screenshot(path=str(SHOTS / 'handoff-phone.png'), full_page=True)
            page.wait_for_selector('button[data-gate="decline"]', timeout=60000)
            page.click('button[data-gate="decline"]')
            page.wait_for_selector('text=Stopped before the change >> visible=true', timeout=10000)
            rows_kept = page.locator('[data-region="ledger"] .row').count()
            narrative_kept = page.locator('.written p').first.text_content()
            state_text = page.locator('.state').text_content()
            page.screenshot(path=str(SHOTS / 'stopped.png'), full_page=True)
            results['decline'] = dict(
                canvas_bg=canvas_bg, state=state_text, met=met(page), rows_kept=rows_kept,
                narrative_kept=narrative_kept.strip().endswith('Dec 10.'), answered_phone=answered_phone,
                answered_context_phone=answered_context_phone, withhold_phone=withhold_phone,
                overflow_open_card=overflow_open_card, widest_overhang=widest, errors=errors,
            )
            context.close()

        if ONLY is None or ONLY == 'not-yet':
            # 3. Not-yet path, desktop light: T02's request answered with Not yet stops the
            #    job before any gate ever appears. The line is not pinned to a wording; the
            #    assertion is that the operator did not confirm.
            context, page, errors = open_page('not-yet', 1280, 900)
            page.click('#run')
            page.wait_for_selector('[data-request="ask-sender"] button[data-answer="not-yet"]', timeout=60000)
            page.click('[data-request="ask-sender"] button[data-answer="not-yet"]')
            page.wait_for_selector('text=Stopped: not confirmed >> visible=true', timeout=10000)
            state_text = page.locator('.state').text_content()
            rows_kept = page.locator('[data-region="ledger"] .row').count()
            outcome = visible(page, '.outcome')
            request_line = visible(page, '[data-request="ask-sender"] .request-line')
            gates_shown = page.locator('button[data-gate="approve"]').count()
            page.screenshot(path=str(SHOTS / 'not-yet.png'), full_page=True)
            results['not-yet'] = dict(
                state=state_text, met=met(page), rows_kept=rows_kept, outcome=outcome,
                request_line=request_line, gates_shown=gates_shown, errors=errors,
            )
            context.close()

        if ONLY is None or ONLY == 'refused':
            # 4. A refused job: the request, the sentence and the reason with the three
            #    nearest jobs — and no criteria list and no stage list, because those
            #    criteria are the nearest job's, not this request's.
            context, page, errors = open_page('refused', 1280, 900, replay='refused-t02')
            page.click('#run')
            page.wait_for_selector('[data-refused="true"]', timeout=15000)
            time.sleep(0.4)
            refusal = visible(page, '[data-refused="true"]')
            state_text = page.locator('.state').text_content()
            criteria_shown = page.locator('.criterion').count()
            stages_shown = page.locator('.stage').count()
            request_text = visible(page, '.req')
            page.screenshot(path=str(SHOTS / 'refused.png'), full_page=True)
            results['refused'] = dict(
                state=state_text, refusal=refusal, criteria_shown=criteria_shown,
                stages_shown=stages_shown, request_text=request_text[:80], errors=errors,
            )
            context.close()

        if ONLY is None or ONLY == 'unknown':
            # 5. A replay that names no recorded stream: an alert that names it and the
            #    streams there are, never a silent fall-through to live mode (F12).
            context = browser.new_context(viewport={'width': 1280, 'height': 900})
            page = context.new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
            page.on('console', lambda m: errors.append('console.' + m.type + ': ' + m.text)
                    if m.type in ('error', 'warning') else None)
            page.goto(base + '?replay=no-such-stream')
            page.wait_for_selector('[role="alert"]', timeout=15000)
            results['unknown'] = dict(
                alert=visible(page, '[role="alert"]'),
                composer=page.locator('textarea[aria-label="Request"]').count(),
                errors=errors,
            )
            context.close()

        if ONLY is None or ONLY == 't01':
            # 4. T01, the fields form: the replay holds on the fields request, the operator
            #    gives the fix date, and the job runs to done.
            context, page, errors = open_page('t01', 1280, 900, replay='T01')
            page.click('#run')
            page.wait_for_selector('[data-request="attest-T01.c1"] button[data-answer="confirm"]', timeout=60000)
            page.click('[data-request="attest-T01.c1"] button[data-answer="confirm"]')
            page.wait_for_selector('[data-request="fields-T01.c2"] input', timeout=60000)
            time.sleep(0.4)
            page.screenshot(path=str(SHOTS / 'fields-card.png'), full_page=True)
            page.fill('[data-request="fields-T01.c2"] input', '2026-11-16')
            page.click('[data-request="fields-T01.c2"] button[data-answer="confirm"]')
            page.wait_for_selector('text=Done · 4 of 4 criteria met >> visible=true', timeout=20000)
            fields_line = visible(page, '[data-request="fields-T01.c2"] .request-line')
            page.screenshot(path=str(SHOTS / 't01-done.png'), full_page=True)
            results['t01'] = dict(met=met(page), fields_line=fields_line, errors=errors)
            context.close()

        if ONLY is None or ONLY == 'reduced':
            # 5. Reduced motion: answer both requests and the gate; list every animation;
            #    only opacity/colour at 150 ms or less. An animation whose keyframes cannot
            #    be read is a violation, not a pass.
            context, page, errors = open_page('reduced', 760, 900, reduced=True)
            page.click('#run')
            deadline = time.time() + 120
            while time.time() < deadline:
                if page.locator('.outcome').count() > 0:
                    break
                if page.locator('[data-request="ask-sender"] button[data-answer="confirm"]').count() > 0:
                    page.click('[data-request="ask-sender"] button[data-answer="confirm"]')
                if page.locator('[data-request="ask-correction"] button[data-answer="confirm"]').count() > 0:
                    page.click('[data-request="ask-correction"] button[data-answer="confirm"]')
                if page.locator('button[data-gate="approve"]').count() > 0:
                    page.click('button[data-gate="approve"]')
                time.sleep(0.15)
            story = page.locator('.written p').first.text_content()
            recorded = motion_report(page, True)
            results['reduced'] = dict(
                motion=recorded, violations=recorded['violations'],
                story_complete=story.strip().endswith('Dec 10.'), met=met(page), errors=errors,
            )
            context.close()
        def phase4_story(page):
            # What the reader sees, read from the rendered regions: versions, classes, cases and
            # their groups, teaching results, replays and firings, the one comparison of the two
            # versions, facts, drafts and claims, and the plain "Prepared, not sent" line.
            return page.evaluate("""() => {
              const hist = document.querySelector('.alert-history');
              const wraps = [...document.querySelectorAll('.alert-history .alert-tablewrap')];
              const rows = hist ? [...hist.querySelectorAll('tr.alert-row')] : [];
              return {
              definitions: [...document.querySelectorAll('.definition')].map(el => ({
                id: el.dataset.definition, version: el.dataset.version,
                versionText: el.querySelector('.phase4-version')?.textContent?.trim() ?? '',
                classes: [...el.querySelectorAll('.phase4-class')].map(c => c.dataset.class),
                covers: [...el.querySelectorAll('.phase4-cover')].map(c => c.dataset.cover),
                change: el.querySelector('.phase4-change')?.textContent?.trim() ?? ''
              })),
              caseGroups: [...document.querySelectorAll('.case-group')].map(el => ({
                key: el.dataset.group, kind: el.dataset.groupKind,
                cases: el.querySelectorAll('.case').length, own: el.querySelectorAll('.case[data-own-record="true"]').length
              })),
              teachings: [...document.querySelectorAll('.teaching')].map(el => ({
                result: el.dataset.result, stands: el.dataset.stands,
                stale: el.dataset.stale, superseded: el.dataset.superseded,
                cases: [...el.querySelectorAll('.teaching-case')].map(c => ({
                  case: c.dataset.case, unseen: c.dataset.unseen, correct: c.dataset.correct,
                  answer: c.querySelector('.teaching-answer')?.dataset.answer
                }))
              })),
              checks: [...document.querySelectorAll('.check')].map(el => ({check: el.dataset.check, version: el.dataset.version})),
              alertRows: rows.length,
              alertRuns: hist ? hist.querySelectorAll('.alert-run-head').length : 0,
              firings: [...(hist || document).querySelectorAll('.alert-firing')].map(el => ({
                version: el.dataset.version, every: el.dataset.firesInEveryRun, outside: el.dataset.firesOutside
              })),
              alertCompareTables: document.querySelectorAll('.alert-compare-table').length,
              alertCompareRows: document.querySelectorAll('.alert-compare-table tr.alert-row').length,
              alertDispositions: [...document.querySelectorAll('.alert-comparison-row')].map(el => ({
                key: el.dataset.observation, disposition: el.dataset.disposition, records: el.dataset.records
              })),
              alertHScroll: wraps.some(w => w.scrollWidth > w.clientWidth + 1),
              alertMaxRowHeight: rows.length ? Math.max(0, ...rows.map(r => r.getBoundingClientRect().height)) : 0,
              facts: document.querySelectorAll('.brief-fact').length,
              drafts: [...document.querySelectorAll('.draft')].map(el => ({
                draft: el.dataset.draft, version: el.dataset.version, variantOf: el.dataset.variantOf,
                claims: el.dataset.claims, sentences: el.querySelectorAll('.draft-sentence').length,
                leftOut: el.querySelectorAll('.draft-sentence[data-change="left-out"]').length,
                rewritten: el.querySelectorAll('.draft-sentence[data-change="rewritten"]').length,
                unsupported: el.querySelectorAll('.claim[data-supported="false"]').length
              })),
              difference: document.querySelector('.draft-varies')?.dataset.difference ?? '',
              notSent: [...document.querySelectorAll('.not-sent')].map(el => el.textContent.trim()),
              sendControls: document.querySelectorAll('[data-send]').length
              };
            }""")

        def sample_animated(page, seen):
            # Which Phase 4 blocks the ADR 0008 motion reached: a case row, a teaching pane or a
            # draft pane animating is the motion those regions call for.
            for cls in page.evaluate("""() => (document.getAnimations() || []).map(a => {
                const t = a.effect && a.effect.target;
                return t && typeof t.className === 'string' ? t.className : '';
            })"""):
                for token in ('case', 'teaching', 'draft'):
                    if token in cls:
                        seen[token] = True

        if ONLY is None or ONLY in PHASE4_PATHS:
            for name in ([ONLY] if ONLY in PHASE4_PATHS else list(PHASE4_PATHS)):
                config = PHASE4_PATHS[name]
                context, page, errors = open_page(
                    name, config.get('width', 1280), config.get('height', 900), replay=config['replay'],
                    dark=config.get('dark', False), reduced=config.get('reduced', False))
                canvas_bg = page.evaluate("() => getComputedStyle(document.querySelector('.canvas')).backgroundColor") if config.get('dark') else None
                animated = {}
                page.click('#run')
                # Poll so the motion each region calls for is observed while it runs, answering
                # the requests the replay holds on as they appear.
                answers = list(config.get('answers', []))
                next_answer = 0
                deadline = time.time() + 150
                while time.time() < deadline:
                    sample_animated(page, animated)
                    if config.get('pending'):
                        if page.locator(f'[data-request="{config["pending"]}"]').count() > 0:
                            break
                    elif page.locator('.outcome').count() > 0:
                        break
                    if next_answer < len(answers):
                        request_id, kind, value = answers[next_answer]
                        if kind == 'classify':
                            selector = f'[data-request="{request_id}"] button[data-answer="classify"][data-class="{value}"]'
                        else:
                            selector = f'[data-request="{request_id}"] button[data-answer="confirm"]'
                        if page.locator(selector).count() > 0:
                            page.click(selector)
                            next_answer += 1
                    time.sleep(0.1)
                if config.get('pending'):
                    time.sleep(0.5)
                    overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth") if config.get('overflow') else None
                    widest = page.evaluate("() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")
                    card_text = page.locator(f'[data-request="{config["pending"]}"]').inner_text()
                    if config.get('shot'):
                        page.screenshot(path=str(SHOTS / config['shot']), full_page=True)
                    results[name] = dict(story=phase4_story(page), card_text=card_text, animated=animated, overflow=overflow, widest=widest, canvas_bg=canvas_bg, motion=motion_report(page, config.get('reduced', False)), errors=errors)
                    context.close()
                    continue
                page.wait_for_selector('.outcome', timeout=90000)
                time.sleep(0.4)
                overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth") if config.get('overflow') else None
                widest = page.evaluate("() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")
                if config.get('shot'):
                    page.screenshot(path=str(SHOTS / config['shot']), full_page=True)
                results[name] = dict(
                    story=phase4_story(page), animated=animated, outcome=page.locator('.outcome').inner_text(), met=met(page),
                    overflow=overflow, widest=widest, canvas_bg=canvas_bg, motion=motion_report(page, config.get('reduced', False)), errors=errors)
                context.close()


        # 8. The Phase 3 canvas fixtures (ADR 0012): the figure, reconciliation and scenario
        #    regions, drawn from the streams scripts/write-canvas-streams.ts wrote. Same story
        #    and console rules as every path above, plus reduced motion on a plan path and
        #    390px dark on a measure and a plan path.
        P3_PATHS = ['n05-reconciliation', 'n05-rolled', 'n05-all-causes', 'n04-scenario', 'n04-four-months']

        def p3_recon(page):
            return page.evaluate("""() => { const el = document.querySelector('[data-recon]');
                if (!el) return null;
                return {gap: el.dataset.gap,
                        behind: (document.querySelector('.recon-behind')?.dataset.behind ?? null),
                        behindText: (document.querySelector('.recon-behind')?.innerText ?? '').replace(/\\s+/g, ' '),
                        openLine: (document.querySelector('.recon-open')?.dataset.openAmount ?? null),
                        openText: (document.querySelector('.recon-open')?.innerText ?? '').replace(/\\s+/g, ' '),
                        tally: (document.querySelector('.recon-tally')?.innerText ?? '').replace(/\\s+/g, ' '),
                        differences: [...document.querySelectorAll('.difference')].map(d => ({
                            amount: d.querySelector('.difference-amount')?.dataset.amount ?? '',
                            kind: d.dataset.kind,
                            open: d.dataset.open,
                            owner: (d.querySelector('.difference-owner')?.innerText ?? '').replace(/^Owner: /, ''),
                        }))}; }""")

        def p3_figures(page):
            return page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-figure]')].map(el => [el.dataset.figure, {
                value: el.querySelector('.figure-amount')?.innerText ?? '',
                asOf: el.querySelector('.figure-asof')?.innerText ?? '',
                rolled: (el.querySelector('.figure-rolled')?.innerText ?? '').replace(/\\s+/g, ' '),
            }]))""")

        def p3_gap_moved(page, series):
            return page.evaluate(
                f"() => [...document.querySelectorAll('[data-gap-series=\"{series}\"] tr[data-moved=\"true\"]')].length")

        for name in [n for n in P3_PATHS if ONLY is None or ONLY == n]:
            context, page, errors = open_page(name, 1280, 900, replay=name)
            page.click('#run')
            if name.startswith('n04'):
                # The replay holds on the attestation that follows the change; the operator
                # answers it, and the recorded copy is skipped.
                page.wait_for_selector('[data-request="ask-explain"] button[data-answer="confirm"]', timeout=60000)
                page.click('[data-request="ask-explain"] button[data-answer="confirm"]')
            page.wait_for_selector('.outcome', timeout=90000)
            time.sleep(0.4)
            page.screenshot(path=str(SHOTS / f'p3-{name}.png'), full_page=True)
            entry = dict(errors=errors, state=page.locator('.state').text_content(),
                         figures=p3_figures(page), recon=p3_recon(page))
            if name.startswith('n04'):
                entry['cases'] = visible(page, '[data-region-kind="scenario-inputs"] .scenario-cases')
                entry['start_differs'] = page.evaluate(
                    "() => document.querySelector('.scenario-input[data-step=\"start\"]')?.dataset.differs ?? 'absent'")
                entry['capacity_moved'] = p3_gap_moved(page, 'capacity')
                entry['quarters_moved'] = p3_gap_moved(page, 'quarters')
                entry['gap_q1'] = page.evaluate(
                    "() => document.querySelector('[data-gap-series=\"quarters\"] tr[data-period=\"Q1\"] .gap-value')?.dataset.gap ?? 'absent'")
            if name == 'n05-reconciliation':
                # The construction a person can open: closed by default, then five steps.
                page.click('[data-figure="operating-book"] .construction-toggle')
                entry['construction_rows'] = page.evaluate(
                    "() => document.querySelectorAll('[data-figure=\"operating-book\"] .construction-table tbody tr').length")
                page.screenshot(path=str(SHOTS / f'p3-{name}-construction.png'), full_page=True)
            results[name] = entry
            context.close()

        if ONLY is None or ONLY == 'n04-scenario-before':
            # The scenario before the person's change: the replay holds on the scenario
            # request, the two cases are shown, and the changed input is marked.
            context, page, errors = open_page('n04-scenario-before', 1280, 900, replay='n04-scenario-before')
            page.click('#run')
            page.wait_for_selector('[data-region-kind="scenario-inputs"]', timeout=60000)
            page.wait_for_selector('[data-request] ', timeout=60000)
            time.sleep(0.4)
            page.screenshot(path=str(SHOTS / 'p3-n04-before.png'), full_page=True)
            results['n04-scenario-before'] = dict(
                errors=errors,
                cases=visible(page, '[data-region-kind="scenario-inputs"] .scenario-cases'),
                start_differs=page.evaluate(
                    "() => document.querySelector('.scenario-input[data-step=\"start\"]')?.dataset.differs ?? 'absent'"),
                editable_inputs=page.evaluate(
                    "() => document.querySelectorAll('.scenario-input input').length"),
                constants=page.evaluate(
                    "() => document.querySelector('[data-constants]')?.dataset.constants ?? 'absent'"),
                request_card=visible(page, '[data-request] .request-line').replace('\n', ' '),
                outcome=page.locator('.outcome').count(),
            )
            context.close()

        if ONLY is None or ONLY == 'n05-reconciliation':
            # Reduced motion on the measure path: the reconciliation draws with no motion
            # violations, and 390px dark draws without horizontal overflow.
            context, page, errors = open_page('n05-reconciliation', 760, 900, replay='n05-reconciliation', reduced=True)
            page.click('#run')
            deadline = time.time() + 90
            while time.time() < deadline:
                if page.locator('.outcome').count() > 0:
                    break
                time.sleep(0.15)
            recorded = motion_report(page, True)
            results['n05-reduced'] = dict(motion=recorded, violations=recorded['violations'], errors=errors, figures=p3_figures(page), recon=p3_recon(page))
            context.close()

            context, page, errors = open_page('n05-reconciliation', 390, 844, replay='n05-reconciliation', dark=True)
            page.click('#run')
            page.wait_for_selector('.outcome', timeout=90000)
            time.sleep(0.4)
            canvas_bg = page.evaluate("() => getComputedStyle(document.querySelector('.canvas')).backgroundColor")
            overflow = page.evaluate("() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")
            page.screenshot(path=str(SHOTS / 'p3-n05-phone-dark.png'), full_page=True)
            results['n05-phone-dark'] = dict(canvas_bg=canvas_bg, overflow=overflow, errors=errors,
                                             figures=p3_figures(page), recon=p3_recon(page))
            context.close()

            context, page, errors = open_page('n04-scenario', 390, 844, replay='n04-scenario', dark=True)
            page.click('#run')
            page.wait_for_selector('[data-request="ask-explain"] button[data-answer="confirm"]', timeout=60000)
            page.click('[data-request="ask-explain"] button[data-answer="confirm"]')
            page.wait_for_selector('.outcome', timeout=90000)
            time.sleep(0.4)
            overflow = page.evaluate("() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")
            page.screenshot(path=str(SHOTS / 'p3-n04-phone-dark.png'), full_page=True)
            results['n04-phone-dark'] = dict(overflow=overflow, errors=errors,
                                             capacity_moved=p3_gap_moved(page, 'capacity'),
                                             start_differs=page.evaluate(
                                                 "() => document.querySelector('.scenario-input[data-step=\"start\"]')?.dataset.differs ?? 'absent'"))
            context.close()

        # ADR 0015: a later stage carries an earlier stage's settled result. The fixture carries
        # one part of every take kind, so each take's words are checked even though no recorded
        # job carries them yet.
        def carry_lines(page):
            return page.evaluate("""() => [...document.querySelectorAll('.carried')].map(el => ({
                as: el.dataset.carriedAs ?? '', take: el.dataset.carriedTake ?? '',
                from: el.dataset.carriedFrom ?? '', count: Number(el.dataset.carriedCount ?? '0'),
                text: (el.textContent ?? '').trim(),
                stage: el.closest('.stage')?.dataset.stage ?? '',
            }))""")

        def carried_animations(page):
            return page.evaluate("""() => document.getAnimations().filter(a => a.effect && a.effect.target
                && a.effect.target.classList && a.effect.target.classList.contains('carried')).length""")

        if ONLY is None or ONLY == 'carry-kinds':
            context, page, errors = open_page('carry-kinds', 1280, 900, replay='carry-kinds')
            page.click('#run')
            page.wait_for_selector('.outcome', timeout=90000)
            time.sleep(0.4)
            page.screenshot(path=str(SHOTS / 'carry-kinds-1280.png'), full_page=True)
            results['carry-kinds'] = dict(lines=carry_lines(page), errors=errors)
            context.close()

        if ONLY is None or ONLY == 'carry-kinds-reduced':
            context, page, errors = open_page('carry-kinds-reduced', 760, 900, replay='carry-kinds', reduced=True)
            page.click('#run')
            deadline = time.time() + 60
            while time.time() < deadline:
                if page.locator('.carried').count() >= 6:
                    break
                time.sleep(0.05)
            time.sleep(0.4)
            recorded = motion_report(page, True)
            results['carry-kinds-reduced'] = dict(motion=recorded, violations=recorded['violations'], lines=carry_lines(page), errors=errors)
            context.close()

        if ONLY is None or ONLY == 'carry-kinds-noreplay':
            context, page, errors = open_page('carry-kinds-noreplay', 1280, 900, replay='carry-kinds')
            page.click('#run')
            page.wait_for_selector('.carried', timeout=90000)
            # Let the entrance pass, then let the stream's later ops redraw the canvas: the line
            # keeps its node, so its entrance must not start again.
            deadline = time.time() + 3
            while time.time() < deadline and carried_animations(page):
                time.sleep(0.05)
            page.wait_for_selector('.outcome', timeout=90000)
            replayed = 0
            end = time.time() + 1.2
            while time.time() < end:
                replayed = max(replayed, carried_animations(page))
                time.sleep(0.05)
            results['carry-kinds-noreplay'] = dict(replayed=replayed, lines=carry_lines(page), errors=errors)
            context.close()

        if ONLY is None or ONLY == 'carry-kinds-phone':
            context, page, errors = open_page('carry-kinds-phone', 390, 844, replay='carry-kinds', dark=True)
            page.click('#run')
            page.wait_for_selector('.outcome', timeout=90000)
            time.sleep(0.4)
            overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth")
            widest = page.evaluate("() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")
            inside = page.evaluate("""() => [...document.querySelectorAll('.carried')].every(el => {
                const stage = el.closest('.stage'); const item = el.getBoundingClientRect(); const box = stage.getBoundingClientRect();
                return item.right <= box.right + 0.5 && item.left >= box.left - 0.5; })""")
            page.screenshot(path=str(SHOTS / 'carry-kinds-390-dark.png'), full_page=True)
            results['carry-kinds-phone'] = dict(overflow=overflow, widest=widest, inside=inside, lines=carry_lines(page), errors=errors)
            context.close()
        browser.close()
    finally:
        preview.terminate()
        preview.wait(timeout=10)

# What each path must show, besides running without errors.
expected = {
    'approve': lambda r: (
        r['paused_ok'] and r['met_done'] == 13 and r['met_at_gate'] == 7 and r['reconciles_visible']
        and r['basis'] == {'total': 13, 'partner': 8, 'shape': 5}
        and r['link_resolves'] is True
        and r['ledger_status'] == "Screened 24 of 24 · 3 Withhold, 2 Hold, 17 Send, 2 Can't check"
        and all(chip['label'] == 'Waiting' or chip['label'] == chip['raw'].replace('-', ' ').capitalize() for chip in r['ledger_chips'])
        and sum(1 for chip in r['ledger_chips'] if chip['raw'] == "can't check") == 2
        and r['fix_status'] == 'Screened 6 of 6 · 3 Send, 3 Withhold'
        and all(chip['label'] == chip['raw'].replace('-', ' ').capitalize() for chip in r['fix_chips'])
        and r['outcome'].startswith('Done')
        and 'The sender has the exclusions, holds and unchecked records.' in r['request_text']
        and 'Return the exclusions, holds and unchecked records' in r['request_text']
        and 'prepared for the sender' in r['request_text']
        and r['answered_line'].startswith('confirmed · you')
        and 'The sender has the exclusions' in r['answered_context']  # the answered card keeps what was answered
        and 'Prepared for the sender' in r['withhold'] and 'Not sent' in r['withhold']
        and "exclude, withhold, hold, reassign, can't check · 7 records" in r['withhold'].replace('\n', ' ').replace('  ', ' ')
        and 'Prepared for Sales and CS' in r['affected'] and 'Not sent' in r['affected']
        and 'withhold · 3 records' in r['affected'].replace('\n', ' ')
    ),
    'decline': lambda r: (
        r['state'].startswith('Stopped') and r['rows_kept'] == 24 and r['narrative_kept'] and r['met'] == 7
        and r['overflow_open_card'] is False and r['widest_overhang'] <= 0.5
        and is_dark(r['canvas_bg'])  # dark, not the light paper
        and r['answered_phone'].startswith('confirmed · you')
        and 'The sender has the exclusions' in r['answered_context_phone']
        and 'Prepared for the sender' in r['withhold_phone'] and '7 records' in r['withhold_phone']
    ),
    'not-yet': lambda r: (
        r['state'].startswith('Stopped') and r['met'] == 3 and r['rows_kept'] == 24
        and r['gates_shown'] == 0
        and r['outcome'].startswith('Stopped: not confirmed')
        and not r['request_line'].startswith('confirmed')  # the operator did not confirm; wording is not pinned
    ),
    'refused': lambda r: (
        r['refusal'].startswith('No library job fits this request.')
        and 'Nearest:' in r['refusal'] and '—' in r['refusal']
        and r['criteria_shown'] == 0 and r['stages_shown'] == 0
        and r['state'].startswith('Refused')
    ),
    'unknown': lambda r: (
        'no-such-stream' in r['alert'] and 'refused-t02' in r['alert'] and 'T02' in r['alert']
        and 'sample' in r['alert'] and r['composer'] == 0
    ),
    't01': lambda r: r['met'] == 4 and r['fields_line'].startswith('recorded · you') and '2026-11-16' in r['fields_line'],
    'reduced': lambda r: r['violations'] == [] and r['motion']['total'] >= 1 and r['story_complete'] and r['met'] == 13,
}
expected['n05-reconciliation'] = lambda r: (
    r['figures']['operating-book']['value'] == '110,000' and r['figures']['finance-close']['value'] == '90,000'
    and 'as of 2026-11-30' in r['figures']['operating-book']['asOf']
    and r['recon']['gap'] == '20000'
    and [d['amount'] for d in r['recon']['differences']] == ['5000', '20000', '-5000']
    and sorted(d['kind'] for d in r['recon']['differences']) == ['data-error', 'definition', 'unclassified']
    and r['recon']['differences'][2]['open'] == 'true'
    and all(d['owner'] for d in r['recon']['differences'])
    and 'They account for the whole gap' in r['recon']['tally']
    and r['recon']['openLine'] == '-5000'
    and '5,000 of the gap rests on an open question' in r['recon']['openText']
    and r['construction_rows'] == 5
    and not r['errors'])
expected['n05-rolled'] = lambda r: (
    r['figures']['operating-book']['value'] == '115,000'
    and 'Was 110,000' in r['figures']['operating-book']['rolled']
    and r['recon']['behind'] == 'value'
    and '110,000' in r['recon']['behindText'] and '115,000' in r['recon']['behindText']
    and 'behind' in r['recon']['behindText']
    and 'operating book rolled' in r['state'].lower()
    and not r['errors'])
expected['n05-all-causes'] = lambda r: (
    r['recon']['gap'] == '20000' and r['recon']['behind'] is None
    and all(d['open'] == 'false' for d in r['recon']['differences'])
    and r['recon']['openLine'] is None
    and 'They account for the whole gap' in r['recon']['tally']
    and not r['errors'])
expected['n04-scenario'] = lambda r: (
    'Submitted plan' in r['cases'] and 'Start moved' in r['cases']
    and r['start_differs'] == 'true'
    and r['capacity_moved'] == 3 and r['quarters_moved'] == 2
    and r['gap_q1'] == '-100'
    and not r['errors'])
expected['n04-scenario-before'] = lambda r: (
    'Submitted plan' in r['cases'] and 'Start moved' in r['cases']
    and r['start_differs'] == 'true'
    and r['editable_inputs'] == 0  # replay is read-only: changes are sent through the live client
    and r['constants'] != 'absent'
    and 'below' in r['request_card']
    and r['outcome'] == 0
    and not r['errors'])
expected['n04-four-months'] = lambda r: (
    r['capacity_moved'] == 4 and r['quarters_moved'] == 2
    and r['gap_q1'] == '0'
    and r['start_differs'] == 'false'
    and not r['errors'])
expected['n05-reduced'] = lambda r: (
    r['violations'] == [] and r['motion']['total'] >= 1 and not r['errors']
    and r['figures']['operating-book']['value'] == '110,000'
    and r['recon']['gap'] == '20000')
expected['n05-phone-dark'] = lambda r: (
    r['overflow'] <= 0.5 and is_dark(r['canvas_bg'])
    and r['figures']['operating-book']['value'] == '110,000'
    and r['recon']['gap'] == '20000' and not r['errors'])
expected['n04-phone-dark'] = lambda r: (
    r['overflow'] <= 0.5 and r['capacity_moved'] == 3 and r['start_differs'] == 'true' and not r['errors'])
expected['change-clean'] = lambda r: (
    r['digest_shown'] and r['controls_count'] == '21'
    and r['wayback_writes'] is not None and r['wayback_writes']['places'] == '4'
    and 'the way back' in r['wayback_writes']['text'].lower()
    and 'enrollment.status: removed ← active' in r['wayback_writes']['text'].replace(chr(10), ' ')
    and r['replay_attr'] == 'clean' and r['readback_attr'] == 'clean'
    and '4 of 4 writes hold their new value' in r['readback_text']
    and '21 of 21 controls keep their value' in r['readback_text']
    and 'nothing outside the write set' in r['readback_text']
    and r['outcome'].startswith('Done'))
expected['change-decline'] = lambda r: (
    r['digest_shown'] and r['nothing_written'] is True and r['readback_shown'] == 0
    and r['state'].startswith('Stopped'))
expected['change-replay-disagrees'] = lambda r: (
    r['replay_attr'] == 'mismatch' and r['readback_attr'] == 'clean'
    and 'the copy does not hold removed at enr-9 · enrollment.status' in r['replay_line']
    and 'The stream says preview and replay agree; the values say they do not.' in r['replay_line'])
expected['change-readback-misses'] = lambda r: (
    r['readback_attr'] == 'mismatch'
    and '3 of 4 writes hold their new value' in r['readback_text']
    and 'the change log does not show the write at enr-19 · enrollment.status, so it cannot show what else changed' in (r['readback_text'] + ' ' + r.get('readback_places', '')))
expected['change-control-changed'] = lambda r: (
    r['readback_attr'] == 'mismatch'
    and '20 of 21 controls keep their value' in r['readback_text']
    and 'enr-1 · enrollment.status no longer holds active' in (r['readback_text'] + ' ' + r.get('readback_places', '')))
expected['change-outside'] = lambda r: (
    r['replay_attr'] == 'mismatch' and r['readback_attr'] == 'mismatch'
    and 'the change log shows changes outside the write set' in r['readback_text']
    and 'change log shows enr-3 · enrollment.created_at changed, outside the write set' in r['replay_line']
    and 'the change log shows enr-3 · enrollment.created_at changed, outside the write set' in (r['readback_text'] + ' ' + r.get('readback_places', '')))
expected['change-readback-later'] = lambda r: (
    # The readback shows in its own stage's region, not only in the gate's.
    r['digest_shown'] and r['readback_attr'] == 'clean'
    and '4 of 4 writes hold their new value' in r['readback_text'])
expected['change-log-omits-write'] = lambda r: (
    r['readback_attr'] == 'mismatch'
    and 'the change log does not show the write at enr-9 · enrollment.status, so it cannot show what else changed'
        in (r['readback_text'] + ' ' + r.get('readback_places', '')))

expected['phase4-n13'] = lambda r: (
    r['outcome'].startswith('Done') and r['met'] == 4 and not r['errors']
    and r['story']['definitions'] and r['story']['definitions'][0]['version'] == '1'
    and len(r['story']['caseGroups']) == 7
    and all(group['own'] >= 1 for group in r['story']['caseGroups'])
    and len(r['story']['teachings']) == 1
    and r['story']['teachings'][0]['result'] == 'pass' and r['story']['teachings'][0]['stands'] == 'false'
    and r['story']['teachings'][0]['cases'] == [{'case': 'birch', 'unseen': 'true', 'correct': 'true', 'answer': 'expansion'}]
    and r['animated'].get('case') is True and r['animated'].get('teaching') is True
    and r['story']['notSent'] and 'Prepared, not sent.' in r['story']['notSent'][0]
    and r['story']['sendControls'] == 0
)
# N09 reads the answers the next cases got, finds the same wrong answer twice, revises its
# examples and prepares the post again, then checks a colleague on an unseen case: the first check
# shows what it found and no longer stands; the check after the revision passes.
expected['phase4-n09'] = lambda r: (
    r['outcome'].startswith('Done') and r['met'] == 4 and not r['errors']
    and r['story']['facts'] == 5 and len(r['story']['drafts']) == 2
    and all(draft['claims'] == 'checked' for draft in r['story']['drafts'])
    and [t['result'] for t in r['story']['teachings']] == ['fail', 'pass']
    and r['story']['teachings'][0]['stands'] == 'false' and r['story']['teachings'][0]['stale'] == 'true'
    and r['story']['teachings'][1]['stale'] == 'false'
    and r['story']['teachings'][1]['cases'] == [{'case': 'fern', 'unseen': 'true', 'correct': 'true', 'answer': 'recalculated'}]
    and r['story']['sendControls'] == 0
)
expected['phase4-a08'] = lambda r: (
    r['outcome'].startswith('Done') and r['met'] == 2 and not r['errors']
    and r['story']['alertRows'] == 29 and r['story']['alertRuns'] == 1
    and r['story']['alertCompareTables'] == 1 and r['story']['alertCompareRows'] == 7
    and r['story']['alertHScroll'] is False and r['story']['alertMaxRowHeight'] < 60
    and len(r['story']['firings']) == 2
    and r['story']['firings'][1]['every'] == 'true' and r['story']['firings'][1]['outside'] == '0'
    and r['story']['firings'][0]['every'] == 'true' and int(r['story']['firings'][0]['outside']) > 0
)
expected['phase4-a08-phone'] = lambda r: (
    r['overflow'] is False and r['story']['alertRows'] == 29 and r['story']['alertCompareTables'] == 1
    and is_dark(r['canvas_bg']) and not r['errors']
)
expected['phase4-e06'] = lambda r: (
    r['outcome'].startswith('Done') and r['met'] == 5 and not r['errors']
    and r['story']['facts'] == 3 and len(r['story']['drafts']) == 2
    and any(draft['variantOf'] == 'version-a' for draft in r['story']['drafts'])
    and all(draft['claims'] == 'checked' for draft in r['story']['drafts'])
    and r['animated'].get('draft') is True
    and 'the title is rewritten' in r['story']['difference']
    and 'sentence 0 is rewritten' in r['story']['difference']
    and r['story']['sendControls'] == 0
)
expected['phase4-e06-phone'] = lambda r: (
    r['overflow'] is False and len(r['story']['drafts']) == 2 and not r['errors']
)
expected['phase4-classify'] = lambda r: (
    'The booking type' in r['card_text'] and 'Birch Mills Plant Ogden' in r['card_text']
    and 'Expansion' in r['card_text'] and 'Renewal' in r['card_text']
    and r['story']['sendControls'] == 0 and not r['errors']
)
expected['phase4-classify-phone'] = lambda r: (
    r['overflow'] is False and 'birch' in r['card_text'].lower()
    and is_dark(r['canvas_bg']) and not r['errors']
)
expected['phase4-teach-fail'] = lambda r: (
    r['outcome'].startswith('Stopped') and r['met'] == 3 and not r['errors']
    and r['story']['teachings'][0]['result'] == 'fail' and r['story']['teachings'][0]['stands'] == 'true'
    and r['story']['teachings'][0]['cases'][0]['correct'] == 'false'
)
expected['phase4-definition-again'] = lambda r: (
    r['outcome'].startswith('Done') and r['met'] == 4 and not r['errors']
    and r['story']['definitions'][0]['version'] == '2'
    and 'Version 2 of 2' in r['story']['definitions'][0]['versionText']
    and 'enterprise-plan' in r['story']['definitions'][0]['classes']
    and 'enterprise-plan' in r['story']['definitions'][0]['change']
    and len(r['story']['teachings']) == 2
    and r['story']['teachings'][0]['result'] == 'fail' and r['story']['teachings'][0]['stands'] == 'false'
    and r['story']['teachings'][1]['result'] == 'pass'
)
expected['phase4-check-misses'] = lambda r: (
    r['outcome'].startswith('Stopped') and r['met'] == 1 and not r['errors']
    and r['story']['alertRows'] == 29 and r['story']['alertRuns'] == 1
    and r['story']['alertCompareTables'] == 1
    and r['story']['firings'][1]['every'] == 'false'
)
# The current check's comparison rows: real, noise, and one page no record explains. The
# unexplained page is rendered with its disposition and no record.
expected['phase4-a08-unexplained'] = lambda r: (
    r['outcome'].startswith('Done') and r['met'] == 2 and not r['errors']
    and r['story']['alertCompareTables'] == 1
    and [row['disposition'] for row in r['story']['alertDispositions']] == ['noise', 'real', 'unexplained']
    and r['story']['alertDispositions'][2]['key'] == '2026-11-27T12:30-05:00'
    and r['story']['alertDispositions'][2]['records'] == '0'
    and r['story']['alertDispositions'][0]['records'] == '1'
)
expected['phase4-draft-rewritten'] = lambda r: (
    r['outcome'].startswith('Done') and r['met'] == 5 and not r['errors']
    and any(draft['leftOut'] == 1 for draft in r['story']['drafts'])
    and r['story']['sendControls'] == 0
)
expected['phase4-claims-unsupported'] = lambda r: (
    r['outcome'].startswith('Stopped') and r['met'] == 4 and not r['errors']
    and any(draft['unsupported'] == 1 for draft in r['story']['drafts'])
)
expected['phase4-reduced'] = lambda r: (
    r['motion']['violations'] == [] and r['motion']['total'] >= 1
    and r['outcome'].startswith('Done') and r['met'] == 4 and not r['errors']
)
# Reduced motion on the regions N13 does not draw: the alert history, the draft and brief, and N09's
# stale check beside its re-check.
expected['phase4-a08-reduced'] = lambda r: (
    r['motion']['violations'] == [] and r['motion']['total'] >= 1
    and r['outcome'].startswith('Done') and r['met'] == 2 and not r['errors']
    and r['story']['alertRows'] == 29 and r['story']['alertCompareRows'] == 7
)
expected['phase4-e06-reduced'] = lambda r: (
    r['motion']['violations'] == [] and r['motion']['total'] >= 1
    and r['outcome'].startswith('Done') and r['met'] == 5 and not r['errors']
    and len(r['story']['drafts']) == 2 and r['story']['sendControls'] == 0
)
expected['phase4-n09-reduced'] = lambda r: (
    r['motion']['violations'] == [] and r['motion']['total'] >= 1
    and r['outcome'].startswith('Done') and not r['errors'] and len(r['story']['teachings']) >= 2
)

# ADR 0015: the words for every take kind, from the fixture that carries one of each. The source
# is the source stage's own title; the count is the items' count.
CARRY_WORDS = {
    'held': 'Took 2 rows marked Withhold or Hold by Screen the registrants',
    'types': 'Took 4 cases classed renewal or expansion by Define the booking types',
    'rule': 'Took the 1 account the top cause in Trace the cause cites',
    'metrics': 'Took pipeline and quota from Measure the pipeline',
    'quarters': 'Took 3 plan steps from Plan the quarters',
    'applied': 'Took 5 confirmed writes from Apply the suppression',
    'published': 'Took 7 values read back by Apply the suppression',
}
CARRY_TAKES = {'held': 'rows', 'types': 'cases', 'rule': 'cause', 'metrics': 'figures', 'quarters': 'steps', 'applied': 'writes', 'published': 'readback'}
CARRY_FROM = {'held': 'CK.s1', 'types': 'CK.s2', 'rule': 'CK.s3', 'metrics': 'CK.s4', 'quarters': 'CK.s5', 'applied': 'CK.s6', 'published': 'CK.s6'}
CARRY_COUNTS = {'held': 2, 'types': 4, 'rule': 1, 'metrics': 2, 'quarters': 3, 'applied': 5, 'published': 7}

def carry_ok(lines):
    by_as = {line['as']: line for line in lines}
    if set(by_as) != set(CARRY_WORDS):
        return False
    for as_name, words in CARRY_WORDS.items():
        line = by_as[as_name]
        if line['take'] != CARRY_TAKES[as_name] or line['from'] != CARRY_FROM[as_name]:
            return False
        if line['count'] != CARRY_COUNTS[as_name] or line['stage'] != 'CK.s7':
            return False
        if line['text'] != words:
            return False
    return True

expected['carry-kinds'] = lambda r: carry_ok(r['lines']) and not r['errors']
expected['carry-kinds-reduced'] = lambda r: r['violations'] == [] and r['motion']['total'] >= 1 and carry_ok(r['lines']) and not r['errors']
expected['carry-kinds-noreplay'] = lambda r: r['replayed'] == 0 and carry_ok(r['lines']) and not r['errors']
expected['carry-kinds-phone'] = lambda r: (
    r['overflow'] is False and r['inside'] is True and carry_ok(r['lines']) and not r['errors']
)

paths = [name for name in expected if ONLY is None or name == ONLY]
failed = sorted(name for name in paths if (
    name not in results
    or results[name].get('setup_failed')
    or results[name]['errors']
    or not expected[name](results[name])))
ok = not failed
print(json.dumps(results, indent=1))
print('CANVAS CHECK:', 'PASS' if ok else 'FAIL ' + ', '.join(failed))
sys.exit(0 if ok else 1)
