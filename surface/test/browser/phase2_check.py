"""Phase 2 acceptance in a browser (briefs/p2-canvas.md, item 6).

For each of the four change jobs (T05, A05, A15, A11): a fresh browser at /surface/ types
the scenario's request, attaches its material, sends it through the composer, answers what
the job asks, approves the gate (or declines, on the decline path), and waits for the end.
The script captures each job's NDJSON response and the browser's own evidence — including
what the canvas shows for the write set, the controls and the readback — then checks the
streams with the Phase 2 harness (checkJob, checkStream, classifyRun) via phase2_assert.ts.

Before you run this: it starts live.mjs, which launches two llama-servers of several GB.
Check memory first (the bb ballast_status tool): start only when it reports HEALTHY with
at least 6 GB of headroom, run one live.mjs at a time, and stop it when done.

Run with:
  node surface/test/browser/phase2_scenarios.ts   # once, or after the tenant changes
  python3 surface/test/browser/phase2_check.py
"""
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

import job_runner as jr
import motion_recorder as motion
from choice_card import answer_choice_card, choice_card_up

ROOT = Path(__file__).resolve().parents[3]
SURFACE = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
SHOTS = HERE / 'shots'
STREAMS = HERE / 'phase2-streams'
FORBIDDEN_PORTS = set(range(59560, 59564))

# live.mjs uses PORT in 59646-59660 only (the brief's allocation for this slice).
PORT_RANGE = jr.port_range(range(59646, 59661))

JOBS = ['T05', 'A05', 'A15', 'A11']
REDUCED_JOB = 'A05'
PHONE_DARK_JOB = 'A11'



def main():
    scenarios = {entry['jobId']: entry for entry in json.loads((HERE / 'phase2-scenarios.json').read_text())}
    port = jr.free_port(PORT_RANGE)
    child = jr.start_live(ROOT, port)
    origin = f'http://127.0.0.1:{port}'
    summary: dict[str, dict] = {}
    try:
        jr.wait_for_health(origin + '/health', child)
        subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
        streams_dir = SURFACE / 'test' / 'browser' / 'phase2-streams'
        streams_dir.mkdir(parents=True, exist_ok=True)
        # The recordings must be this run's: drop anything an earlier run left.
        for stale in streams_dir.glob('*.ndjson'):
            stale.unlink()
        STREAMS.mkdir(parents=True, exist_ok=True)

        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', headless=True)

            def run_job(job_id, width=1280, height=900, dark=False, reduced=False, tag=None, decline=False):
                key = jr.run_key(job_id, tag) + ('-declined' if decline else '')
                context = jr.new_run_context(browser, width, height, dark, reduced)
                page = context.new_page()
                capture = jr.Capture().install(page, origin)
                console_errors = capture.console_errors
                page_errors = capture.page_errors
                foreign = capture.foreign
                jr.open_surface(page, origin)
                scenario = scenarios[job_id]
                jr.attach_material(page, scenario, STREAMS / ('files-' + job_id))
                operator = scenario.get('operator') or {'attest': [], 'fields': {}}
                gate_decision = scenario.get('gate') or 'approved'
                if decline:
                    gate_decision = 'declined'

                page.click('[data-composer="send"]')

                deadline = time.time() + 900
                answered = set()
                gates_answered = set()
                state = {'edited': False}
                overflow_samples = []
                gate_evidence: dict = {}
                while time.time() < deadline:
                    if page.locator('.outcome').count() > 0:
                        break
                    # Intake asks: the person picks the scenario's own job and the re-post
                    # runs. A card that does not offer it fails the job.
                    if choice_card_up(page):
                        try:
                            answer_choice_card(page, job_id, timeout=2000)
                        except AssertionError as refusal:
                            console_errors.append(str(refusal))
                            break
                        time.sleep(0.5)
                        continue
                    # The operator answers what the job asks, by criterion and field name.
                    for request_id in jr.open_request_ids(page):
                        if request_id in answered:
                            continue
                        answered.add(request_id)
                        jr.answer_request(page, request_id, scenario, console_errors.append, state)
                        time.sleep(0.5)
                    # The gate: answer once, with the scenario's decision.
                    for gate_region in page.evaluate(
                        """() => [...document.querySelectorAll('[data-region] button[data-gate="approve"], [data-region] button[data-gate="decline"]')]
                                 .map(b => b.closest('[data-region]').dataset.region)"""):
                        if gate_region in gates_answered:
                            continue
                        gates_answered.add(gate_region)
                        # What the canvas shows for the change, read before answering:
                        # the preview, the controls, the replay line, the gate's action,
                        # the way back, and the readback arrives later.
                        gate_evidence = {
                            'writes': page.evaluate(
                                "(region) => [...document.querySelectorAll('[data-region=' + JSON.stringify(region) + '] .writes[data-writes] .write')].map(el => ({"
                                "place: el.dataset.place, text: el.innerText.split(String.fromCharCode(10)).join(' ')}))",
                                gate_region),
                            'controls': page.evaluate(
                                "() => {const el = document.querySelector('[data-controls]');"
                                "return el ? {count: el.dataset.controls,"
                                " rows: [...el.querySelectorAll('.write')].map(w => w.dataset.control)} : null;}"),
                            'replay': page.evaluate(
                                "() => document.querySelector('.checkline[data-replay]')?.innerText ?? ''"),
                            'gate': page.evaluate(
                                "() => document.querySelector('.gate')?.innerText.split(String.fromCharCode(10)).join(' ') ?? ''"),
                        }
                        decision = 'approve' if gate_decision == 'approved' else 'decline'
                        jr.answer_gate(page, gate_region, decision)
                        time.sleep(0.5)
                    if width <= 420:
                        overflow_samples.append(page.evaluate(
                            "() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))"))
                        if overflow_samples[-1] > 2:
                            widest = page.evaluate(
                                "() => [...document.querySelectorAll('.canvas *')].filter(el => el.children.length === 0)"
                                ".map(el => ({cls: el.className && el.className.toString().slice(0, 40), right: el.getBoundingClientRect().right, tag: el.tagName, text: (el.textContent || '').slice(0, 60)}))"
                                ".sort((a, b) => b.right - a.right).slice(0, 6)")
                            console_errors.append('overflow sample: ' + json.dumps(widest))
                    time.sleep(0.4)

                page.screenshot(path=str(SHOTS / f'phase2-{key.replace("@", "-")}.png'), full_page=True)
                # What the canvas shows at the end: visible ticks; and, when the gate was
                # approved, the readback block's own words.
                criteria_shown = page.evaluate("""() => [...document.querySelectorAll('.criterion[data-met="true"]')]
                    .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0
                        && el.querySelector('.box svg')
                        && getComputedStyle(el.querySelector('.box svg')).opacity === '1').length""")
                readback = {}
                if page.locator('.readback').count():
                    readback = {
                        'text': page.evaluate("() => document.querySelector('.readback .checkline')?.innerText.split(String.fromCharCode(10)).join(' ') ?? ''"),
                        'places': page.evaluate("() => document.querySelector('.readback-places')?.innerText ?? ''"),
                        'attr': page.evaluate("() => document.querySelector('.readback')?.dataset.readback ?? 'absent'"),
                        'writes': page.evaluate(
                            "() => [...document.querySelectorAll('.readback .write')].map(w => w.dataset.difference)"),
                    }
                if page.locator('.wayback-writes').count():
                    gate_evidence['wayback'] = page.evaluate(
                        "() => ({places: document.querySelector('.wayback-writes').dataset.waybackWrites,"
                        " text: document.querySelector('.wayback-writes').innerText.split(String.fromCharCode(10)).join(' ')})")
                # The body is read after the job ends, not inside the response handler.
                captured = capture.body
                (streams_dir / (key + '.ndjson')).write_text(captured)
                summary[key] = {
                    'end': jr.read_end_state(page),
                    'recorded': jr.read_recorded(page),
                    # The decline path ends stopped by design; every other run ends Done.
                    'expect': 'stopped' if decline else 'done',
                    'motion': motion.report(motion.read_checked(page), reduced),
                    'criteriaShown': criteria_shown,
                    'gate': gate_evidence,
                    'readback': readback,
                    'consoleErrors': console_errors,
                    'pageErrors': page_errors,
                    'foreignRequests': foreign,
                    'overflow': max(overflow_samples) if overflow_samples else 0,
                }

                context.close()

            for job_id in JOBS:
                run_job(job_id)
            # The decline path for every job: the operator declines at the gate, the job
            # ends stopped, and nothing is written or read back.
            for job_id in JOBS:
                run_job(job_id, decline=True)
            run_job(REDUCED_JOB, reduced=True, tag='reduced')
            run_job(PHONE_DARK_JOB, width=390, height=844, dark=True, tag='phone')
            browser.close()
    finally:
        child.terminate()
        child.wait(timeout=30)

    summary_path = SURFACE / 'test' / 'browser' / 'phase2-summary.json'
    summary_path.write_text(json.dumps(summary, indent=1) + '\n')

    result = subprocess.run(
        ['node', '--experimental-strip-types', 'test/browser/phase2_assert.ts',
         str(SURFACE / 'test' / 'browser' / 'phase2-streams'), str(summary_path)],
        cwd=str(SURFACE), capture_output=True, text=True,
    )
    print(result.stdout, end='')
    if result.stderr:
        print(result.stderr, end='')

    print(motion.totals(summary))
    failed = []
    for job_id, seen in summary.items():
        failed.extend(jr.common_problems(job_id, seen))
        if seen['readback'] and seen['readback'].get('attr') == 'mismatch':
            failed.append(job_id + ' (readback)')
        if seen['gate'] and seen['gate'].get('replay', '').startswith('Replayed') is False and seen['gate'].get('replay') == '':
            failed.append(job_id + ' (no replay line)')
    if result.returncode != 0:
        failed.append('streams')
    ok = not failed
    print('PHASE2 CHECK:', 'PASS' if ok else 'FAIL ' + ', '.join(sorted(set(failed))))
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
