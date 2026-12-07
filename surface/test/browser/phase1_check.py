"""Phase 1 acceptance in a browser (docs/operator-surface-runtime.md, "Acceptance").

For each of the eight Phase 1 jobs: a fresh browser at /surface/ types the scenario's
request, attaches its material as files, sends it through the composer, answers what the
job asks through the canvas controls, and waits for the end. The script captures each
job's NDJSON response and the browser's own evidence, then checks the streams with the
Phase 1 harness (checkJob, checkStream, classifyRun) via phase1_assert.ts.

Before you run this: it starts live.mjs, which launches two llama-servers of several GB.
Check memory first (the bb ballast_status tool): start only when it reports HEALTHY with
at least 6 GB of headroom, run one live.mjs at a time, and stop it when done.

Run with:
  node surface/test/browser/phase1_scenarios.ts   # once, or after the tenant changes
  python3 surface/test/browser/phase1_check.py

It needs the runtime's library match, so a request without libraryJob is accepted. When intake
cannot tell the nearest jobs apart it answers 300 with a choice card; the operator picks the
scenario's own job, because the person knows what they asked for (choice_card.answer_choice_card),
and the re-post runs it.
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
STREAMS = HERE / 'phase1-streams'


PORT_RANGE = jr.port_range(range(59601, 59661))
# Jobs whose dispositions the canvas must show; the answer table comes from the harness.
JOBS = ['T02', 'T08', 'M01', 'E03', 'T01', 'A04', 'M04', 'M08']
REDUCED_JOB = 'T02'
PHONE_DARK_JOB = 'T08'



def main():
    jr.ensure_phase1_scenarios()
    scenarios = {entry['jobId']: entry for entry in json.loads((HERE / 'phase1-scenarios.json').read_text())}
    port = jr.free_port(PORT_RANGE)
    child = jr.start_live(ROOT, port)
    origin = f'http://127.0.0.1:{port}'
    summary: dict[str, dict] = {}
    try:
        jr.wait_for_health(origin + '/health', child)
        subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
        streams_dir = SURFACE / 'test' / 'browser' / 'phase1-streams'
        streams_dir.mkdir(parents=True, exist_ok=True)
        STREAMS.mkdir(parents=True, exist_ok=True)

        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', headless=True)

            def run_job(job_id, width=1280, height=900, dark=False, reduced=False, tag=None):
                key = jr.run_key(job_id, tag)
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

                page.click('[data-composer="send"]')

                deadline = time.time() + 600
                answered = set()
                overflow_samples = []
                while time.time() < deadline:
                    if page.locator('.outcome').count() > 0:
                        break
                    # Intake asks: the person picks the scenario's own job and the re-post runs.
                    if choice_card_up(page):
                        try:
                            answer_choice_card(page, job_id, timeout=2000)
                        except AssertionError as refusal:
                            console_errors.append(str(refusal))
                            break
                        time.sleep(0.5)
                        continue
                    for request_id in jr.open_request_ids(page):
                        if request_id in answered:
                            continue
                        answered.add(request_id)
                        jr.answer_request(page, request_id, scenario, console_errors.append, {})
                        time.sleep(0.5)
                    for gate_id in jr.gate_regions(page):
                        jr.answer_gate(page, gate_id, 'approve')
                    if width <= 420:
                        # The largest overhang over every sample, not the last one.
                        overflow_samples.append(page.evaluate(
                            "() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))"))
                    time.sleep(0.4)

                page.screenshot(path=str(SHOTS / f'phase1-{key.replace("@", "-")}.png'), full_page=True)
                # What the canvas shows at the end: visible ticks, visible chips.
                criteria_shown = page.evaluate("""() => [...document.querySelectorAll('.criterion[data-met="true"]')]
                    .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0
                        && el.querySelector('.box svg')
                        && getComputedStyle(el.querySelector('.box svg')).opacity === '1').length""")
                dispositions = page.evaluate("""() => {
                    const out = {};
                    for (const region of document.querySelectorAll('[data-region-kind="ledger"]')) {
                        const id = 'region:' + region.dataset.region;
                        out[id] = [...region.querySelectorAll('.row')].filter(r => r.offsetWidth > 0)
                            .map(r => r.querySelector('.chip')?.innerText.trim() ?? '');
                    }
                    return out;
                }""")
                # The body is read after the job ends, not inside the response handler.
                captured = capture.body
                (streams_dir / (key + '.ndjson')).write_text(captured)
                summary[key] = {
                    'end': jr.read_end_state(page),
                    'recorded': jr.read_recorded(page),
                    'expect': 'done',
                    'motion': motion.report(motion.read_checked(page), reduced),
                    'criteriaShown': criteria_shown,
                    'dispositions': dispositions,
                    'consoleErrors': console_errors,
                    'pageErrors': page_errors,
                    'foreignRequests': foreign,
                    'overflow': max(overflow_samples) if overflow_samples else 0,
                }

                context.close()

            for job_id in JOBS:
                run_job(job_id)
            run_job(REDUCED_JOB, reduced=True, tag='reduced')
            run_job(PHONE_DARK_JOB, width=390, height=844, dark=True, tag='phone')
            browser.close()
    finally:
        child.terminate()
        child.wait(timeout=30)

    summary_path = SURFACE / 'test' / 'browser' / 'phase1-summary.json'
    summary_path.write_text(json.dumps(summary, indent=1) + '\n')

    result = subprocess.run(
        ['node', '--experimental-strip-types', 'test/browser/phase1_assert.ts',
         str(SURFACE / 'test' / 'browser' / 'phase1-streams'), str(summary_path)],
        cwd=str(SURFACE), capture_output=True, text=True,
    )
    print(result.stdout, end='')
    if result.stderr:
        print(result.stderr, end='')

    print(motion.totals(summary))
    failed = []
    for key, seen in summary.items():
        failed.extend(jr.common_problems(key, seen))
    if result.returncode != 0:
        failed.append('streams')
    ok = not failed
    print('PHASE1 CHECK:', 'PASS' if ok else 'FAIL ' + ', '.join(sorted(set(failed))))
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
