"""One browser check for every built job.

It loads every test/browser/*-scenarios.json, starts one fresh live.mjs, and runs each job in
its own fresh browser at /surface/, as a person would: type the request and attach the material,
answer intake's choice card (ADR 0014) with the scenario's job, and answer every card the job
asks from the scenario's operator answers — fields, attestations, classify cards, a plan job's
changed input, and the gate, approved. Nothing routes, rewrites or intercepts a request. A
refusal, or a run of another job, fails that job.

Per job it records the stream, the visible criteria, the console and foreign requests, and a
390 px dark screenshot with no horizontal scroll. The streams are checked by all_jobs_assert.ts
(checkStream, classifyRun, done, every criterion shown).

Before you run this: it starts live.mjs, which launches two llama-servers of several GB. Check
memory first (the bb ballast_status tool): start only when it reports HEALTHY with at least 6 GB
of headroom, run one live.mjs at a time, and stop it when done.

A full run must run exactly the jobs in library/jobs.json: phase1-scenarios.json is generated
(node test/browser/phase1_scenarios.ts, a file git ignores) when it is absent, and a job set that
is not the library's fails before anything starts. A run limited by ALL_JOBS_ONLY prints
`PARTIAL (N of M jobs)`, never a bare PASS.

Each job's canvas must end with an outcome that starts with "Done" and no stream-error state; a
job with no outcome at the deadline fails. The summary records whether intake's choice card was
answered for each job, and which jobs have a ground-truth check (all_jobs_assert.ts runs, for
each, the check the live acceptance suite runs).

Run with:
  python3 test/browser/all_jobs_check.py
  ALL_JOBS_ONLY=T02,A05 python3 test/browser/all_jobs_check.py
"""
import json
import os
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
SHOTS = HERE / 'shots' / 'all-jobs'
STREAMS = HERE / 'all-jobs-streams'
PORT_RANGE = jr.port_range(range(59706, 59721))
LIBRARY = SURFACE / 'library' / 'jobs.json'

ONLY = [job.strip() for job in os.environ.get('ALL_JOBS_ONLY', '').split(',') if job.strip()]


def library_job_ids() -> list[str]:
    return [entry['jobId'] for entry in json.loads(LIBRARY.read_text())]


def check_job_set(order: list[str]) -> None:
    """A full run must run exactly the library's jobs: a missing scenario file or an unknown job is
    a failure before anything starts, not a smaller PASS."""
    wanted = library_job_ids()
    missing = sorted(set(wanted) - set(order))
    extra = sorted(set(order) - set(wanted))
    if missing or extra:
        raise SystemExit('ALL JOBS CHECK: FAIL the scenario files hold ' + str(len(order)) + ' jobs, the library ' + str(len(wanted))
                         + (' · no scenario for ' + ', '.join(missing) if missing else '')
                         + (' · not in the library: ' + ', '.join(extra) if extra else ''))


def load_scenarios():
    """Every scenario file's jobs, in file order. A job in two files is an error."""
    by_id: dict[str, dict] = {}
    order: list[str] = []
    for path in sorted(HERE.glob('*-scenarios.json')):
        for entry in json.loads(path.read_text()):
            job_id = entry['jobId']
            if job_id in by_id:
                raise SystemExit('job ' + job_id + ' is in both ' + by_id[job_id]['source'] + ' and ' + path.name)
            entry['source'] = path.name
            by_id[job_id] = entry
            order.append(job_id)
    return by_id, order


def main():
    jr.ensure_phase1_scenarios()
    scenarios, order = load_scenarios()
    library_total = len(library_job_ids())
    if not ONLY:
        check_job_set(order)
    if ONLY:
        missing = [job for job in ONLY if job not in scenarios]
        if missing:
            raise SystemExit('ALL_JOBS_ONLY names jobs no scenario file holds: ' + ', '.join(missing))
        order = [job for job in order if job in ONLY]
    print(str(len(order)) + ' of ' + str(library_total) + ' library jobs from ' + str(len({scenarios[job]['source'] for job in order})) + ' scenario files')

    port = jr.free_port(PORT_RANGE)
    child = jr.start_live(ROOT, port)
    origin = f'http://127.0.0.1:{port}'
    summary: dict[str, dict] = {}
    try:
        jr.wait_for_health(origin + '/health', child)
        subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
        STREAMS.mkdir(parents=True, exist_ok=True)
        SHOTS.mkdir(parents=True, exist_ok=True)
        for stale in STREAMS.glob('*.ndjson'):
            stale.unlink()

        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', headless=True)

            def run_job(job_id):
                scenario = scenarios[job_id]
                context = jr.new_run_context(browser)
                page = context.new_page()
                capture = jr.Capture().install(page, origin)
                jr.open_surface(page, origin)
                jr.attach_material(page, scenario, STREAMS / ('files-' + job_id))
                state = {'edited': False}
                answered = set()
                gates_answered = set()
                intake_problem = None
                choice_answered = False

                page.click('[data-composer="send"]')
                deadline = time.time() + 900
                while time.time() < deadline:
                    if page.locator('.outcome').count() > 0:
                        break
                    if jr.choice_card_up(page):
                        try:
                            jr.answer_choice_card(page, job_id, timeout=2000)
                            choice_answered = True
                        except AssertionError as refusal:
                            intake_problem = str(refusal)
                            break
                        time.sleep(0.5)
                        continue
                    if page.locator('.error-card').count() > 0:
                        intake_problem = 'refused: ' + page.locator('.error-card').inner_text()[:240].replace('\n', ' ')
                        break
                    for request_id in jr.open_request_ids(page):
                        if request_id in answered:
                            continue
                        answered.add(request_id)
                        jr.answer_request(page, request_id, scenario, capture.console_errors.append, state)
                        time.sleep(0.4)
                    for region in jr.gate_regions(page):
                        if region in gates_answered:
                            continue
                        gates_answered.add(region)
                        jr.answer_gate(page, region, 'approve')
                        time.sleep(0.4)
                    time.sleep(0.3)

                end = jr.read_end_state(page)
                outcome = end['outcome']
                # The last tick fades in after the criterion is marked; read it once it is drawn.
                criteria_shown = jr.visible_met_count(page)
                settle = time.time() + 3
                while criteria_shown == 0 and page.locator('.criterion[data-met="true"]').count() > 0 and time.time() < settle:
                    time.sleep(0.15)
                    criteria_shown = jr.visible_met_count(page)
                criteria_total = jr.criteria_total(page)
                # Every part the stream carried, as the stage shows it (ADR 0015).
                carried = page.evaluate("""() => [...document.querySelectorAll('.stage')].map(stage => ({
                    stage: stage.dataset.stage ?? '',
                    lines: [...stage.querySelectorAll('.carried')].map(line => ({
                        as: line.dataset.carriedAs ?? '', take: line.dataset.carriedTake ?? '',
                        from: line.dataset.carriedFrom ?? '', count: Number(line.dataset.carriedCount ?? '0'),
                        text: (line.textContent ?? '').trim(),
                    })),
                })).filter(entry => entry.lines.length > 0)""")
                page.screenshot(path=str(SHOTS / (job_id + '-desktop.png')), full_page=True)
                for index, entry in enumerate(carried):
                    try:
                        page.locator(f'[data-stage="{entry["stage"]}"]').screenshot(path=str(SHOTS / f'{job_id}-carried-{index}-1280-light.png'))
                    except Exception as error:
                        capture.console_errors.append('carried screenshot ' + str(error)[:120])
                # The same page at 390 px, dark: no horizontal scroll, one screenshot.
                page.emulate_media(color_scheme='dark')
                page.set_viewport_size({'width': 390, 'height': 844})
                time.sleep(0.6)
                overflow = jr.has_horizontal_scroll(page)
                widest = jr.widest_overhang(page)
                page.screenshot(path=str(SHOTS / (job_id + '.png')), full_page=True)
                for index, entry in enumerate(carried):
                    try:
                        page.locator(f'[data-stage="{entry["stage"]}"]').screenshot(path=str(SHOTS / f'{job_id}-carried-{index}-390-dark.png'))
                    except Exception as error:
                        capture.console_errors.append('carried screenshot ' + str(error)[:120])
                captured = capture.body
                (STREAMS / (job_id + '.ndjson')).write_text(captured)
                summary[job_id] = {
                    'source': scenario['source'],
                    'shape': scenario.get('shape'),
                    'outcome': outcome,
                    'end': end,
                    'recorded': jr.read_recorded(page),
                    'expect': 'done',
                    'choiceAnswered': choice_answered,
                    'motion': motion.report(motion.read_checked(page), False),
                    'criteriaShown': criteria_shown,
                    'criteriaTotal': criteria_total,
                    'carried': carried,
                    'edited': state['edited'],
                    'intakeProblem': intake_problem,
                    'overflow': overflow,
                    'widest': widest,
                    'streamBytes': len(captured),
                    'consoleErrors': capture.console_errors,
                    'pageErrors': capture.page_errors,
                    'foreignRequests': capture.foreign,
                }
                context.close()

            for job_id in order:
                run_job(job_id)
                seen = summary[job_id]
                print('  ' + job_id.ljust(5) + ' ' + (seen['shape'] or '—').ljust(13) + ' ' + (seen['outcome'] or 'no end').ljust(8)
                      + ' met ' + str(seen['criteriaShown']) + '/' + str(seen['criteriaTotal'])
                      + ' console ' + str(len(seen['consoleErrors']) + len(seen['pageErrors']))
                      + ' foreign ' + str(len(seen['foreignRequests']))
                      + (' overflow' if seen['overflow'] else ''))
            browser.close()
    finally:
        child.terminate()
        child.wait(timeout=30)

    (HERE / 'all-jobs-summary.json').write_text(json.dumps(summary, indent=1) + '\n')
    result = subprocess.run(
        ['node', '--experimental-strip-types', 'test/browser/all_jobs_assert.ts', str(STREAMS), str(HERE / 'all-jobs-summary.json')],
        cwd=str(SURFACE), capture_output=True, text=True,
    )
    print(result.stdout, end='')
    if result.stderr:
        print(result.stderr, end='')

    # The assert adds what it found (the ground-truth check of each job) to the summary.
    summary = json.loads((HERE / 'all-jobs-summary.json').read_text())
    failed = []
    for job_id, seen in summary.items():
        if seen['intakeProblem']:
            failed.append(job_id + ' (intake: ' + seen['intakeProblem'][:80] + ')')
        failed.extend(jr.common_problems(job_id, seen))
    if result.returncode != 0:
        failed.append('streams')
    ok = not failed
    truth_checked = [job for job, seen in summary.items() if (seen.get('groundTruth') or {}).get('checked')]
    truth_none = [job for job in summary if job not in truth_checked]
    choices = sum(1 for seen in summary.values() if seen.get('choiceAnswered'))
    print('choice card answered on ' + str(choices) + ' of ' + str(len(summary)) + ' jobs')
    print('ground truth checked for ' + str(len(truth_checked)) + ' of ' + str(len(summary)) + ' jobs'
          + ('; no ground-truth check for ' + ', '.join(truth_none) if truth_none else ''))
    print(motion.totals(summary))
    partial = len(summary) != library_total
    if not ok:
        print('ALL JOBS CHECK: FAIL ' + ', '.join(sorted(set(failed))))
    elif partial:
        print('ALL JOBS CHECK: PARTIAL (' + str(len(summary)) + ' of ' + str(library_total) + ' jobs): every selected job passed; this is not the acceptance run')
    else:
        print('ALL JOBS CHECK: PASS (' + str(len(summary)) + ' jobs)')
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
