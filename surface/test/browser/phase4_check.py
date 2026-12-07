"""Phase 4 acceptance in a browser (docs/adr/0013-classify-fire-and-cite-by-stated-rules.md).

For each of the eight define, monitor and communicate jobs: a fresh browser at /surface/ types
the scenario's request, attaches its material as files, sends it through the composer, answers
what the job asks through the canvas controls (N13's colleague classifies the unseen case; the
jobs that ask for an attestation get one), and waits for the end. The script captures each
job's NDJSON response and the browser's own evidence — criteria, definitions, cases, teaching
checks, checks, replays, facts, drafts, claims and hand-offs — then checks the streams with the
Phase 4 harness (checkJob, checkStream, classifyRun) via phase4_assert.ts, and compares what the
canvas showed with what the stream holds.

Before you run this: it starts live.mjs, which launches two llama-servers of several GB.
Check memory first (the bb ballast_status tool): start only when it reports HEALTHY with at
least 6 GB of headroom, run one live.mjs at a time, and stop it when done.

Run with:
  node surface/test/browser/phase4_scenarios.ts   # once, or after the tenant changes
  python3 surface/test/browser/phase4_check.py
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
STREAMS = HERE / 'phase4-streams'
PORT_RANGE = jr.port_range(range(59706, 59721))
JOBS = ['N13', 'A08', 'A01', 'T03', 'N03', 'E06', 'T17', 'N09']
# Reduced-motion reruns (ADR 0008): N13 draws the definition, cases and teaching check, A08 the
# alert history and E06 the draft and brief. Each rerun is its own run and its own stream.
REDUCED_JOBS = ['N13', 'A08', 'E06']
PHONE_DARK_JOB = 'A08'
ONLY = os.environ.get('PHASE4_ONLY') or None

# A card the check photographs before answering it: E06's hypothesis is the operator's.
CARD_SHOTS = {'E06': ('E06.c1', 'phase4-E06-hypothesis.png')}
# Regions the check photographs on their own, so each is readable on its own.
REGION_SHOTS = {
    'N09': [('N09.s2-watch', 'phase4-N09-stale.png'), ('N09.s2-recheck', 'phase4-N09-recheck.png')],
    'N03': [('N03.s1-table', 'phase4-N03-table.png')],
    'T03': [('T03.s1-consumers', 'phase4-T03-consumers.png')],
}


def main():
    scenarios = {entry['jobId']: entry for entry in json.loads((HERE / 'phase4-scenarios.json').read_text())}
    port = jr.free_port(PORT_RANGE)
    child = jr.start_live(ROOT, port)
    origin = f'http://127.0.0.1:{port}'
    summary: dict[str, dict] = {}
    try:
        jr.wait_for_health(origin + '/health', child)
        subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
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
                operator = scenario.get('operator') or {'attest': [], 'fields': {}, 'classify': {}}

                page.click('[data-composer="send"]')

                deadline = time.time() + 600
                answered = set()
                overflow_samples = []
                choice_answered = False
                card_shot_done = False
                while time.time() < deadline:
                    if page.locator('.outcome').count() > 0:
                        break
                    # Intake may ask which library job this is (ADR 0014). The person answers the
                    # card with the job the scenario names; a job the card does not offer, or a
                    # refusal, is a failed run.
                    if not choice_answered and choice_card_up(page):
                        try:
                            answer_choice_card(page, job_id, timeout=2000)
                            choice_answered = True
                        except AssertionError as error:
                            console_errors.append('intake: ' + str(error))
                            break
                        time.sleep(0.4)
                        continue
                    if page.locator('.error-card').count() > 0:
                        console_errors.append('intake refused the job: ' + page.locator('.error-card').inner_text()[:200].replace(chr(10), ' '))
                        break
                    for request_id in jr.open_request_ids(page):
                        if request_id in answered:
                            continue
                        answered.add(request_id)
                        criterion_id = jr.request_criterion(page, request_id)
                        if tag is None and not card_shot_done and job_id in CARD_SHOTS and criterion_id == CARD_SHOTS[job_id][0]:
                            page.screenshot(path=str(SHOTS / CARD_SHOTS[job_id][1]), full_page=True)
                            card_shot_done = True
                        jr.answer_request(page, request_id, scenario, console_errors.append, {})
                        time.sleep(0.4)
                    if width <= 420:
                        overflow_samples.append(page.evaluate(
                            "() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))"))
                    time.sleep(0.3)

                page.screenshot(path=str(SHOTS / f'phase4-{key.replace("@", "-")}.png'), full_page=True)
                for region_id, shot_name in (REGION_SHOTS.get(job_id, []) if tag is None else []):
                    try:
                        page.locator(f'[data-region="{region_id}"]').screenshot(path=str(SHOTS / shot_name))
                    except Exception as error:
                        console_errors.append('region screenshot ' + region_id + ': ' + str(error)[:120])
                evidence = page.evaluate("""() => {
                    const text = (el) => (el ? el.textContent.trim() : '');
                    const criteriaShown = [...document.querySelectorAll('.criterion[data-met="true"]')]
                        .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0
                            && el.querySelector('.box svg')
                            && getComputedStyle(el.querySelector('.box svg')).opacity === '1').length;
                    return {
                        criteriaShown,
                        definitions: [...document.querySelectorAll('.definition')].map(el => ({
                            region: el.closest('[data-region]')?.dataset.region ?? '',
                            id: el.dataset.definition, version: el.dataset.version,
                            classes: [...el.querySelectorAll('.phase4-class')].map(c => c.dataset.class),
                            fields: [...el.querySelectorAll('.phase4-field')].map(f => f.dataset.field),
                        })),
                        // Each classified case once, in its class group (a situation group lists
                        // the same case again), with the definition version it was made under.
                        caseRegions: [...document.querySelectorAll('[data-region-kind="cases"]')].map(region => ({
                            region: region.dataset.region,
                            cases: [...region.querySelectorAll('.case-group[data-group-kind="class"] .case[data-case]')].map(el => ({
                                case: el.dataset.case, class: el.dataset.class, version: el.dataset.definitionVersion,
                            })),
                        })),
                        teachings: [...document.querySelectorAll('.teaching')].map(el => ({
                            definition: el.dataset.teachingCheck, version: el.dataset.version,
                            result: el.dataset.result, stands: el.dataset.stands,
                            verdict: el.dataset.verdict, answersRight: el.dataset.answersRight, allUnseen: el.dataset.allUnseen,
                            headline: el.querySelector('.teaching-result')?.textContent.trim() ?? '',
                            stale: el.dataset.stale, superseded: el.dataset.superseded,
                            cases: [...el.querySelectorAll('.teaching-case')].map(c => ({
                                case: c.dataset.case, class: c.querySelector('.teaching-class')?.dataset.class ?? '',
                                unseen: c.dataset.unseen, correct: c.dataset.correct,
                                answer: c.querySelector('.teaching-answer')?.dataset.answer ?? '',
                            })),
                        })),
                        checks: [...document.querySelectorAll('.check')].map(el => ({
                            region: el.closest('[data-region]')?.dataset.region ?? '',
                            check: el.dataset.check, version: el.dataset.version,
                            persistence: el.querySelector('.check-persistence')?.dataset.persistence ?? '',
                        })),
                        alerts: [...document.querySelectorAll('.alert-history')].map(hist => ({
                            region: hist.closest('[data-region]')?.dataset.region ?? '',
                            check: hist.dataset.check, version: hist.dataset.version,
                            firings: [...hist.querySelectorAll('.alert-firing')].map(f => ({
                                version: f.dataset.version, every: f.dataset.firesInEveryRun, replayed: f.dataset.replayed, outside: f.dataset.firesOutside,
                            })),
                            rows: [...hist.querySelectorAll('.alert-table:not(.alert-compare-table) tr.alert-row')].map(r => ({
                                key: r.dataset.observation, truth: r.dataset.truth, fires: r.dataset.fires,
                            })),
                            compare: [...hist.querySelectorAll('.alert-compare-table tr.alert-row')].map(r => ({
                                key: r.dataset.observation, earlier: r.dataset.earlier, latest: r.dataset.latest,
                            })),
                            comparisons: [...hist.querySelectorAll('.alert-comparison-row')].map(r => ({
                                key: r.dataset.observation, disposition: r.dataset.disposition, records: r.dataset.records,
                            })),
                        })),
                        briefs: [...document.querySelectorAll('[data-region-kind="brief"]')].map(region => ({
                            region: region.dataset.region,
                            facts: [...region.querySelectorAll('.brief-fact')].map(el => ({id: el.dataset.fact, text: text(el.querySelector('.brief-text'))})),
                        })),
                        drafts: [...document.querySelectorAll('.draft')].map(el => {
                            const version = el.dataset.version;
                            const block = el.querySelector('.draft-version[data-version="' + version + '"]');
                            return {
                                draft: el.dataset.draft, version,
                                sentences: [...(block ? block.querySelectorAll('.draft-sentence-text') : [])].map(text),
                                claims: [...el.querySelectorAll('.claim')].map(c => ({
                                    index: Number(c.dataset.sentenceIndex), supported: c.dataset.supported,
                                    words: c.querySelector('.claim-result')?.textContent.trim() ?? '',
                                })),
                            };
                        }),
                        handoffs: [...document.querySelectorAll('.handoff')].map(el => ({id: el.dataset.handoff, text: el.innerText})),
                        notSent: [...document.querySelectorAll('.not-sent')].map(text),
                        sendControls: document.querySelectorAll('[data-send]').length,
                        openRequests: document.querySelectorAll('[data-request]:not(.answered)').length,
                        answeredRequests: [...document.querySelectorAll('.request.answered')].map(el => el.dataset.request),
                    };
                }""")
                captured = capture.body
                (STREAMS / (key + '.ndjson')).write_text(captured)
                summary[key] = {
                    'end': jr.read_end_state(page),
                    'recorded': jr.read_recorded(page),
                    'expect': 'done',
                    'motion': motion.report(motion.read_checked(page), reduced),
                    'canvas': evidence,
                    'choiceAnswered': choice_answered,
                    'consoleErrors': console_errors,
                    'pageErrors': page_errors,
                    'foreignRequests': foreign,
                    'overflow': max(overflow_samples) if overflow_samples else 0,
                }
                context.close()

            for job_id in ([ONLY] if ONLY in JOBS else JOBS):
                run_job(job_id)
            if ONLY is None:
                for reduced_job in REDUCED_JOBS:
                    run_job(reduced_job, reduced=True, tag='reduced')
                run_job(PHONE_DARK_JOB, width=390, height=844, dark=True, tag='phone')
            browser.close()
    finally:
        child.terminate()
        child.wait(timeout=30)

    (HERE / 'phase4-summary.json').write_text(json.dumps(summary, indent=1) + '\n')
    result = subprocess.run(
        ['node', 'test/browser/phase4_assert.ts', str(STREAMS), str(HERE / 'phase4-summary.json')],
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
    print('PHASE4 CHECK:', 'PASS' if ok else 'FAIL ' + ', '.join(sorted(set(failed))))
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
