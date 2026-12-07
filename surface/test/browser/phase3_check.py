"""Phase 3 acceptance in a browser (docs/operator-surface-runtime.md, "Acceptance"), for the
measure and plan jobs (ADR 0012).

For each of the seven Phase 3 jobs: a fresh browser at /surface/ types the scenario's
request, attaches its material as files, sends it through the composer, answers what the
job asks through the canvas controls — and for a plan job, changes the input the operator
script names in the canvas's scenario-inputs region and watches both cases and the gap
recalculate from the runtime's answer. The script captures each job's NDJSON response and
the browser's own evidence (figures, differences, cases, gaps), then checks the streams
with the Phase 3 harness (checkJob, checkStream, classifyRun) via phase3_assert.ts.

Before you run this: it starts live.mjs, which launches two llama-servers of several GB.
Check memory first (the bb ballast_status tool): start only when it reports HEALTHY with
at least 6 GB of headroom, run one live.mjs at a time, and stop it when done.

Run with:
  node surface/test/browser/phase3_scenarios.ts   # once, or after the tenant changes
  python3 surface/test/browser/phase3_check.py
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

ROOT = Path(__file__).resolve().parents[3]
SURFACE = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
SHOTS = HERE / 'shots'
STREAMS = HERE / 'phase3-streams'
FORBIDDEN_PORTS = set(range(59560, 59564))

PORT_RANGE = jr.port_range(range(59676, 59691))
JOBS = ['T09', 'N02', 'N05', 'E08', 'N04', 'N10', 'M14']
REDUCED_JOB = 'N04'
PHONE_DARK_JOB = 'N05'



def main():
    scenarios = {entry['jobId']: entry for entry in json.loads((HERE / 'phase3-scenarios.json').read_text())}
    port = jr.free_port(PORT_RANGE)
    child = jr.start_live(ROOT, port)
    origin = f'http://127.0.0.1:{port}'
    summary: dict[str, dict] = {}
    try:
        jr.wait_for_health(origin + '/health', child)
        subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
        streams_dir = SURFACE / 'test' / 'browser' / 'phase3-streams'
        streams_dir.mkdir(parents=True, exist_ok=True)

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
                change = scenario.get('change')

                page.click('[data-composer="send"]')

                deadline = time.time() + 900
                answered = set()
                state = {'edited': False}
                overflow_samples = []
                while time.time() < deadline:
                    if page.locator('.outcome').count() > 0:
                        break
                    for request_id in jr.open_request_ids(page):
                        if request_id in answered:
                            continue
                        answered.add(request_id)
                        jr.answer_request(page, request_id, scenario, console_errors.append, state)
                        time.sleep(0.5)
                    if width <= 420:
                        overflow_samples.append(page.evaluate(
                            "() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))"))
                    time.sleep(0.4)

                page.screenshot(path=str(SHOTS / f'phase3-{key.replace("@", "-")}.png'), full_page=True)
                # What the canvas shows at the end: visible ticks, and the measure and plan
                # values a reader sees.
                criteria_shown = page.evaluate("""() => [...document.querySelectorAll('.criterion[data-met="true"]')]
                    .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0
                        && el.querySelector('.box svg')
                        && getComputedStyle(el.querySelector('.box svg')).opacity === '1').length""")
                figures = page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-figure]')].map(el => [el.dataset.figure, {
                    value: el.querySelector('.figure-amount')?.innerText ?? '',
                    asOf: el.querySelector('.figure-asof')?.innerText ?? '',
                }]))""")
                recons = page.evaluate("""() => [...document.querySelectorAll('[data-region-kind="reconciliation"]')].map(region => {
                    const el = region.querySelector('[data-recon]');
                    return {
                        id: el?.dataset.recon ?? '', gap: el?.dataset.gap ?? '',
                        differences: [...region.querySelectorAll('.difference')].map(d => ({
                            amount: d.querySelector('.difference-amount')?.dataset.amount ?? '',
                            kind: d.dataset.kind,
                            owner: (d.querySelector('.difference-owner')?.innerText ?? '').replace(/^Owner: /, ''),
                        })),
                    };
                })""")
                series = page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-series]')].map(el => [el.dataset.series,
                    [...el.querySelectorAll('tbody tr')].map(tr => ({
                        period: tr.cells[0]?.innerText ?? '',
                        baseline: tr.cells[1]?.innerText ?? '',
                        scenario: tr.cells[2]?.innerText ?? '',
                    }))]))""")
                gaps = page.evaluate("""() => Object.fromEntries([...document.querySelectorAll('[data-gap-series]')].map(el => [el.dataset.gapSeries,
                    [...el.querySelectorAll('tbody tr')].map(tr => ({
                        period: tr.dataset.period ?? '',
                        gap: tr.querySelector('.gap-value')?.dataset.gap ?? '',
                        moved: tr.dataset.moved ?? 'false',
                    }))]))""")
                # The plan edit's own evidence: the changed input shows the new value, and
                # the periods that moved are marked.
                scenario_shown = None
                if change:
                    case = 'scenario' if 'scenario' in change else 'baseline'
                    scenario_shown = page.evaluate(
                        f"""() => document.querySelector('.scenario-input[data-step="{change['stepId']}"] .scenario-value[data-case="{case}"]')?.innerText ?? null""")
                moved_marks = sum(
                    sum(1 for row in rows if row['moved'] == 'true') for rows in gaps.values())
                # The body is read after the job ends, not inside the response handler.
                captured = capture.body
                (streams_dir / (key + '.ndjson')).write_text(captured)
                summary[key] = {
                    'end': jr.read_end_state(page),
                    'recorded': jr.read_recorded(page),
                    'expect': 'done',
                    'motion': motion.report(motion.read_checked(page), reduced),
                    'criteriaShown': criteria_shown,
                    'figures': figures,
                    'recons': recons,
                    'series': series,
                    'gaps': gaps,
                    'scenarioShown': scenario_shown,
                    'movedMarks': moved_marks,
                    'edited': state['edited'],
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

    summary_path = SURFACE / 'test' / 'browser' / 'phase3-summary.json'
    summary_path.write_text(json.dumps(summary, indent=1) + '\n')

    result = subprocess.run(
        ['node', '--experimental-strip-types', 'test/browser/phase3_assert.ts',
         str(SURFACE / 'test' / 'browser' / 'phase3-streams'), str(summary_path)],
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
    print('PHASE3 CHECK:', 'PASS' if ok else 'FAIL ' + ', '.join(sorted(set(failed))))
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
