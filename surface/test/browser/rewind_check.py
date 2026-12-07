"""Rewind check (ADR 0019): the page shows the run as it stood at any step.

The recorded stream is folded with the store, apart from the page (rewind_expect.ts): at every
step, the criteria met and their count, the regions drawn, whether the job has ended, and the
strip's caption sentence and producer word; the steps the strip's marks fall on; and the holds a
replay stops at, in order. The check replays the stream in a real browser, rewinds it with
the slider's keys and a pointer drag, and at every mark compares what the page shows with the fold.
While rewound the flow and the spine are inert, nothing starts an animation, and the view stays
put while later steps arrive; Now puts back exactly the page it left. Under reduced motion every
animation keeps ADR 0008, and at 390 px nothing runs past the right edge.

Paths:
  exact    A08 played to its end, then Home, every mark with Shift + Right, two drags, a hover, End
           and Now; each position compared with the fold.
  live     A08 rewound while it plays: the view stays at its step as the strip grows; Now follows.
  hold     T10 rewound at each hold, in the stream's order: the question is not in the past and
           cannot be answered there; back at now it is answered and the job runs to its end.
  reduced  `exact`'s rewinds under reduced motion; every recorded animation keeps ADR 0008.
  phone    A08 at 390 px in dark: a drag, the fold at the step it lands on, no overflow.

CHECK_PATH=<path> runs one. Every path must run with zero console errors, warnings or page errors.
The canvas is served by `vite preview` (base /surface/) on a free port (BROWSER_PORTS honoured).
Screenshots land in test/browser/shots/.
"""
import json
import math
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

import job_runner as jr
import motion_recorder as motion

SURFACE = Path(__file__).resolve().parents[2]
SHOTS = Path(__file__).parent / 'shots'
ONLY = os.environ.get('CHECK_PATH') or None
SNAP_PX = 6  # Transport.tsx: a press within 6 px of a mark lands on the mark

STREAMS = {
    'A08': SURFACE / 'fixtures/streams/phase4/A08.ndjson',
    'T10': SURFACE / 'fixtures/streams/library/T10.ndjson',
}


def expected(name: str) -> dict:
    out = subprocess.run(['node', 'test/browser/rewind_expect.ts', str(STREAMS[name])],
                         cwd=SURFACE, check=True, capture_output=True, text=True).stdout
    return json.loads(out)


# What the page shows, read the way the checks read it elsewhere: the spine's count of criteria met,
# the ticks drawn, the regions in the flow, the outcome line, and the slider's own values.
# A hold the operator can answer now: a gate's approve button, or a question card not yet answered.
HOLDS = '[data-region] button[data-gate="approve"]:not([disabled]), [data-request]:not(.answered)'

STATE_JS = r"""() => {
  const HOLDS = '""" + HOLDS.replace("'", "\\'") + r"""';
  const track = document.querySelector('.transport-track');
  const count = document.querySelector('.spine-count[aria-label$="criteria met"]');
  const parts = /^(\d+) of (\d+) criteria met$/.exec(count ? count.getAttribute('aria-label') : '');
  const canvas = document.querySelector('.canvas');
  const flow = document.querySelector('.flow');
  const spine = document.querySelector('.spine');
  return {
    at: track ? Number(track.getAttribute('aria-valuenow')) : null,
    count: track ? Number(track.getAttribute('aria-valuemax')) : null,
    met: parts ? Number(parts[1]) : null,
    criteria: parts ? Number(parts[2]) : null,
    ticks: document.querySelectorAll('.criterion[data-met="true"]').length,
    regions: new Set([...document.querySelectorAll('.flow [data-region]')].map((el) => el.dataset.region)).size,
    ended: document.querySelector('.outcome') !== null,
    holds: document.querySelectorAll(HOLDS).length,
    rewound: canvas ? canvas.getAttribute('data-rewound') === 'true' : false,
    still: canvas ? canvas.getAttribute('data-still') === 'true' : false,
    flowInert: flow ? flow.inert === true : null,
    spineInert: spine ? spine.inert === true : null,
    caption: (document.querySelector('.transport-caption:not([data-peek])') || {}).textContent || '',
    captionText: (document.querySelector('.transport-caption:not([data-peek]) .transport-text') || {}).textContent || '',
    captionWord: (document.querySelector('.transport-caption:not([data-peek]) .transport-by') || {}).textContent || '',
    peek: (document.querySelector('.transport-caption[data-peek]') || {}).textContent || '',
    peekText: (document.querySelector('.transport-caption[data-peek] .transport-text') || {}).textContent || '',
    flowText: flow ? flow.innerText : '',
    spineText: spine ? spine.innerText : '',
  };
}"""


def wait_server(url: str, deadline_s: float = 30) -> None:
    end = time.time() + deadline_s
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status == 200:
                    return
        except Exception:
            time.sleep(0.2)
    raise RuntimeError('vite preview did not come up')


def answer_one(page) -> str | None:
    """Answer the first open hold as a reviewer would: a gate is approved, an attestation
    confirmed, a classification given its first class, a field filled in. Returns what it answered."""
    gate = page.locator('[data-region] button[data-gate="approve"]:not([disabled])')
    if gate.count():
        gate.first.click()
        return 'gate'
    open_cards = page.locator('[data-request]:not(.answered)')
    if open_cards.count():
        card = open_cards.first
        kind = card.get_attribute('data-kind') or ''
        if kind == 'classify':
            card.locator('button[data-answer="classify"]').first.click()
        else:
            for index in range(card.locator('input').count()):
                card.locator('input').nth(index).fill('Recorded in review')
            card.locator('button[data-answer="confirm"]').click()
        return kind or 'request'
    return None


def drive(page, deadline_s: float = 120) -> str:
    """Play the replay to its end, answering every hold."""
    end = time.time() + deadline_s
    while time.time() < end:
        if page.locator('.outcome').count():
            return 'ended'
        if answer_one(page) is None:
            page.wait_for_timeout(200)
    return 'timeout'


def wait_at(page, position: int) -> None:
    """Wait until the slider stands at `position`; at now, also until the page has settled (it
    stays still for the one commit that returns it, then clears data-still)."""
    page.wait_for_function(
        """(n) => {
          const track = document.querySelector('.transport-track');
          if (track?.getAttribute('aria-valuenow') !== String(n)) return false;
          return n < Number(track.getAttribute('aria-valuemax')) || !document.querySelector('.canvas[data-still]');
        }""",
        arg=position, timeout=4000)


# Counts the page's scrollIntoView calls from now on (installed once per page).
JUMPS_JS = """() => {
  if (!window.__jumps) {
    window.__jumps = {n: 0};
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...args) { window.__jumps.n += 1; return original.apply(this, args); };
  }
  window.__jumps.n = 0;
}"""


def track_focused(page) -> bool:
    return page.evaluate("() => document.activeElement?.classList.contains('transport-track') === true")


def land(x: float, width: float, count: int, marks: list) -> int:
    """The step a press at x px along the strip lands on, as Transport.tsx computes it: the nearest
    mark within SNAP_PX (of two at the same distance, the later), else the step under the pointer."""
    near, nearest = None, SNAP_PX
    for mark in marks:
        distance = abs((mark['at'] - 0.5) / count * width - x)
        if distance <= nearest:
            near, nearest = mark['at'], distance
    if near is not None:
        return near
    return min(count, max(1, math.ceil(min(1.0, max(0.0, x / width)) * count)))


class Run:
    """One path's page, its expectations and its problems."""

    def __init__(self, browser, base, name, replay, width=1280, height=900, dark=False, reduced=False):
        self.name = name
        self.want = expected(replay)
        self.context = browser.new_context(viewport={'width': width, 'height': height},
                                           color_scheme='dark' if dark else 'light',
                                           reduced_motion='reduce' if reduced else 'no-preference')
        motion.install(self.context)
        self.page = self.context.new_page()
        self.errors = []
        self.page.on('pageerror', lambda e: self.errors.append('pageerror: ' + str(e)))
        self.page.on('console', lambda m: self.errors.append('console.' + m.type + ': ' + m.text)
                     if m.type in ('error', 'warning') else None)
        self.problems = []
        self.seen = {}
        self.page.goto(base + '?replay=' + replay)
        self.page.wait_for_selector('#run:not([disabled])', timeout=20000)

    def state(self) -> dict:
        return self.page.evaluate(STATE_JS)

    def fail(self, text: str) -> None:
        self.problems.append(text)

    def compare(self, where: str, position: int) -> dict:
        """The page at `position` against the fold's step `position`."""
        seen = self.state()
        want = self.want['positions'][position - 1]
        count = seen['count']  # the strip as it stands: mid-run it is still growing
        if seen['at'] != position:
            self.fail(f'{where}: the slider says step {seen["at"]}, not {position}')
        for key in ('met', 'criteria', 'regions', 'ended'):
            if seen[key] != want[key]:
                self.fail(f'{where} (step {position}): {key} is {seen[key]}, the fold says {want[key]}')
        if seen['ticks'] != want['met']:
            self.fail(f'{where} (step {position}): {seen["ticks"]} ticks drawn for {want["met"]} criteria met')
        if seen['captionText'] != want['caption']:
            self.fail(f'{where} (step {position}): the caption says "{seen["captionText"][:80]}", the fold "{want["caption"][:80]}"')
        if seen['captionWord'] != want['word']:
            self.fail(f'{where} (step {position}): the caption names "{seen["captionWord"]}" as its maker, the fold "{want["word"]}"')
        past = position < count
        if seen['rewound'] != past or seen['still'] != past:
            self.fail(f'{where} (step {position}): rewound={seen["rewound"]} still={seen["still"]}, expected {past}')
        if seen['flowInert'] != past or seen['spineInert'] != past:
            self.fail(f'{where} (step {position}): the flow inert={seen["flowInert"]}, the spine inert={seen["spineInert"]}; expected {past}')
        if past and not seen['caption'].startswith(f'Step {position} of {count}'):
            self.fail(f'{where}: the caption reads "{seen["caption"][:80]}", not "Step {position} of {count} ..."')
        return seen

    def keys(self, *names: str) -> None:
        self.page.locator('.transport-track').focus()
        for name in names:
            self.page.keyboard.press(name)

    def track_box(self) -> dict:
        return self.page.locator('.transport-track').bounding_box()

    def drag(self, start: float, path: list) -> tuple:
        """Press at `start` of the strip's width, move through `path`, release; returns where the
        pointer was released, in px along the strip, and the strip's width."""
        box = self.track_box()
        y = box['y'] + 24
        self.page.mouse.move(box['x'] + box['width'] * start, y)
        self.page.mouse.down()
        for fraction in path:
            self.page.mouse.move(box['x'] + box['width'] * fraction, y, steps=4)
        self.page.mouse.up()
        return box['width'] * path[-1], box['width']

    def motion_log(self) -> list:
        return motion.read_checked(self.page)

    def finish(self) -> dict:
        records = self.motion_log()
        keyframes = [item for item in records if item['kind'] == 'css-animation']
        if keyframes:
            self.fail(f'{len(keyframes)} CSS @keyframes animations (ADR 0008 allows none): {keyframes[:2]}')
        if self.errors:
            self.fail('console or page errors: ' + '; '.join(self.errors[:4]))
        self.context.close()
        return {'problems': self.problems, **self.seen}


def play_to_end(path: Run) -> dict:
    path.page.click('#run')
    status = drive(path.page)
    if status != 'ended':
        path.fail('the replay did not reach its end: ' + status)
    path.page.wait_for_selector('#run:not([disabled])', timeout=10000)
    path.page.wait_for_timeout(1500)  # every entrance animation has finished
    end = path.state()
    count = path.want['count']
    if end['count'] != count:
        path.fail(f'the strip has {end["count"]} steps, the fold {count}')
    path.compare('at the end', count)
    return end


def rewind_round(path: Run, end: dict, shots: str | None = None) -> None:
    """Home, every mark, a step back and forward, two drags, a hover, End, then Now from a mark;
    nothing animates throughout and Now puts back the page it left."""
    page = path.page
    count = path.want['count']
    marks = path.want['marks']
    before = len(path.motion_log())

    path.keys('Home')
    wait_at(page, 1)
    path.compare('Home', 1)
    if shots:
        page.screenshot(path=str(SHOTS / f'{shots}-home.png'))
    for index, mark in enumerate(marks):
        path.keys('Shift+ArrowRight')
        wait_at(page, mark['at'])
        path.compare(f'mark {index + 1} ({mark["kind"]})', mark['at'])
        if shots and index == 1:
            page.screenshot(path=str(SHOTS / f'{shots}-mark.png'))
    path.keys('Shift+ArrowLeft', 'ArrowLeft')
    back = marks[-2]['at'] - 1 if len(marks) >= 2 else count - 1
    wait_at(page, back)
    path.compare('a mark back, then a step back', back)
    path.keys('ArrowRight')
    wait_at(page, back + 1)
    path.compare('a step forward', back + 1)

    for start, through in ((0.5, [0.4, 0.23]), (0.1, [0.35, 0.61])):
        x, width = path.drag(start, through)
        landed = land(x, width, count, marks)
        wait_at(page, landed)
        path.compare(f'a drag released at {through[-1]:.2f} of the strip', landed)
    if shots:
        page.screenshot(path=str(SHOTS / f'{shots}-drag.png'))

    held = path.state()['at']
    box = path.track_box()
    page.mouse.move(box['x'] + box['width'] * 0.85, box['y'] + 24)
    page.wait_for_timeout(150)
    peeked = path.state()
    peek_at = land(box['width'] * 0.85, box['width'], count, marks)
    if peeked['at'] != held:
        path.fail(f'a hover moved the slider from step {held} to {peeked["at"]}')
    if not peeked['peek'].startswith(f'Step {peek_at} of {count}'):
        path.fail(f'a hover over step {peek_at} previews "{peeked["peek"][:60]}"')
    elif peeked['peekText'] != path.want['positions'][peek_at - 1]['caption']:
        path.fail(f'a hover over step {peek_at} previews "{peeked["peekText"][:60]}", the fold says "{path.want["positions"][peek_at - 1]["caption"][:60]}"')
    page.mouse.move(box['x'] + box['width'] * 0.5, box['y'] - 120)

    path.keys('End')
    wait_at(page, count)
    seen = path.compare('End', count)
    if seen['flowText'] != end['flowText'] or seen['spineText'] != end['spineText']:
        path.fail('End does not put back the page as it stood at the end')

    path.keys('Home', 'Shift+ArrowRight')
    wait_at(page, marks[0]['at'])
    page.locator('.transport-back').click()
    wait_at(page, count)
    if not track_focused(page):
        path.fail('after Now the focus is not on the strip')
    seen = path.compare('Now', count)
    if seen['flowText'] != end['flowText'] or seen['spineText'] != end['spineText']:
        path.fail('Now does not put back the page as it stood at the end')
    if not seen['caption'].startswith(f'End · step {count}'):
        path.fail(f'back at now the caption reads "{seen["caption"][:60]}"')

    page.wait_for_timeout(400)
    # Nothing moves while rewound: no script animation and no CSS transition (a progress fill or a
    # tick easing between two past states is motion too).
    started = path.motion_log()[before:]
    moved = [item for item in started if item['kind'] in ('waapi', 'transition')]
    if moved:
        path.fail(f'{len(moved)} animations or transitions started while rewinding (none may): {moved[:3]}')
    path.seen['animationsWhileRewinding'] = len(moved)


def path_exact(browser, base) -> dict:
    path = Run(browser, base, 'exact', 'A08')
    end = play_to_end(path)
    path.page.screenshot(path=str(SHOTS / 'rewind-a08-end-1280.png'))
    rewind_round(path, end, shots='rewind-a08-1280')
    path.seen['marks'] = len(path.want['marks'])
    path.seen['steps'] = path.want['count']
    return path.finish()


def path_live(browser, base) -> dict:
    """Rewound while the replay plays: the page keeps the step it was rewound to as later steps
    arrive; Now follows the run again, and the run still reaches its end."""
    path = Run(browser, base, 'live', 'A08')
    page = path.page
    count = path.want['count']
    page.click('#run')
    page.wait_for_function("() => Number(document.querySelector('.transport-track')?.getAttribute('aria-valuemax')) >= 5",
                           timeout=30000)
    path.keys('Home')
    wait_at(page, 1)
    first = path.compare('rewound while playing', 1)
    page.wait_for_function("() => Number(document.querySelector('.transport-track')?.getAttribute('aria-valuemax')) >= 12",
                           timeout=30000)
    later = path.state()
    if later['at'] != 1 or later['flowText'] != first['flowText'] or later['spineText'] != first['spineText']:
        path.fail('the rewound page changed while later steps arrived')
    if not later['rewound'] or not later['flowInert']:
        path.fail('the page left the past on its own while steps arrived')
    path.seen['stepsArrivedWhileRewound'] = later['count'] - first['count']
    page.locator('.transport-back').click()
    page.wait_for_function("() => document.querySelector('.canvas').getAttribute('data-rewound') !== 'true'", timeout=4000)
    following = path.state()
    if following['at'] != following['count']:
        path.fail(f'Now shows step {following["at"]} of {following["count"]}, not the newest')
    status = drive(page)
    if status != 'ended':
        path.fail('after Now the replay did not reach its end: ' + status)
    page.wait_for_selector('#run:not([disabled])', timeout=10000)
    path.compare('the end, after rewinding while playing', count)
    return path.finish()


def path_hold(browser, base) -> dict:
    """Rewound while the replay waits for the operator, at every hold the stream asks, in its order:
    no hold is drawn at step 1 and nothing in the past can be pressed; back at now the hold is there
    again, is answered, and the job runs to its end."""
    path = Run(browser, base, 'hold', 'T10')
    page = path.page
    holds = path.want['holds']
    if len(holds) < 2:
        path.fail(f'T10 should ask at least two holds; the stream asks {holds}')
    page.click('#run')
    answered = []
    for _ in holds:
        page.wait_for_selector(HOLDS, timeout=60000)
        page.wait_for_timeout(300)
        holding = path.state()
        if page.locator('.topbar-turn').count() != 1:
            path.fail('at a hold the top bar does not offer Your turn')
        path.keys('Home')
        wait_at(page, 1)
        past = path.compare(f'rewound while the run waits (hold {len(answered) + 1})', 1)
        if past['holds'] != 0:
            path.fail(f'{past["holds"]} holds are drawn at step 1, before any was asked')
        if page.locator('.transport-back[data-waiting="true"]').count() != 1:
            path.fail('Now does not say the run waits for the person while it does')
        path.keys('End')
        wait_at(page, holding['count'])
        back = path.state()
        if back['rewound'] or back['flowInert'] or back['flowText'] != holding['flowText']:
            path.fail('End does not put back the page that was waiting for an answer')
        if back['holds'] == 0:
            path.fail('the open hold is gone after returning to now')
        page.keyboard.press('y')
        page.wait_for_timeout(150)
        if track_focused(page):
            path.fail('at now Y does not take the person to the hold')
        answered.append(answer_one(page))
    path.seen['answered'] = answered
    if answered != holds:
        path.fail(f'the replay should hold at {holds}, in that order; answered {answered}')
    status = drive(page)
    if status != 'ended':
        path.fail('the run did not reach its end after the rewinds: ' + status)
    page.wait_for_selector('#run:not([disabled])', timeout=10000)
    page.wait_for_timeout(1200)
    end = path.state()
    path.seen['steps'] = end['count']
    path.keys('Home')
    wait_at(page, 1)
    path.compare('Home after the answered run', 1)
    # At each step where the run asked, the past shows the question as it stood: drawn, inert and
    # nobody's turn. The top bar offers nothing, Y does nothing, and Now does not say the run waits.
    asks = 0
    for mark in path.want['marks']:
        path.keys('Shift+ArrowRight')
        wait_at(page, mark['at'])
        if mark['kind'] != 'ask':
            continue
        asks += 1
        seen = path.compare(f'the run as it stood when it asked (step {mark["at"]})', mark['at'])
        if seen['holds'] == 0:
            path.fail(f'step {mark["at"]} asked, but its question is not drawn there')
        if page.locator('.topbar-turn').count():
            path.fail(f'Your turn is offered in the top bar at step {mark["at"]}, in the past')
        if page.locator('.transport-back[data-waiting="true"]').count():
            path.fail(f'Now says the run waits for the person at step {mark["at"]}, after it ended')
        # Y takes the person to the hold with scrollIntoView (Cockpit.tsx jumpTo); in the past it may not.
        page.evaluate(JUMPS_JS)
        page.keyboard.press('y')
        page.wait_for_timeout(150)
        if page.evaluate('() => window.__jumps.n') or not track_focused(page) or path.state()['at'] != mark['at']:
            path.fail(f'Y acted at step {mark["at"]}, in the past')
    if asks < len(holds):
        path.fail(f'{asks} ask marks for the {len(holds)} holds the replay stopped at')
    path.seen['asksRewound'] = asks
    path.keys('End')
    wait_at(page, end['count'])
    if path.state()['flowText'] != end['flowText']:
        path.fail('End does not put back the answered run as it ended')
    return path.finish()


def path_reduced(browser, base) -> dict:
    path = Run(browser, base, 'reduced', 'A08', reduced=True)
    end = play_to_end(path)
    rewind_round(path, end)
    report = motion.report(path.motion_log(), True)
    if report['violations']:
        path.fail(f'{len(report["violations"])} ADR 0008 violations under reduced motion: {report["violations"][:3]}')
    path.seen['motion'] = report
    return path.finish()


def path_phone(browser, base) -> dict:
    path = Run(browser, base, 'phone', 'A08', width=390, height=844, dark=True)
    page = path.page
    end = play_to_end(path)
    page.screenshot(path=str(SHOTS / 'rewind-a08-end-390-dark.png'))
    count = path.want['count']
    x, width = path.drag(0.5, [0.45, 0.37])
    landed = land(x, width, count, path.want['marks'])
    wait_at(page, landed)
    path.compare('a drag on the phone', landed)
    page.screenshot(path=str(SHOTS / 'rewind-a08-drag-390-dark.png'))
    overhang = jr.widest_overhang(page)
    if overhang > 1 or jr.has_horizontal_scroll(page):
        path.fail(f'at 390 px the page runs {overhang:.1f} px past the right edge')
    box = path.track_box()
    if box['x'] < 0 or box['x'] + box['width'] > 390:
        path.fail(f'the strip runs from {box["x"]:.0f} to {box["x"] + box["width"]:.0f} px on a 390 px screen')
    page.locator('.transport-back').click()
    wait_at(page, count)
    if path.state()['flowText'] != end['flowText']:
        path.fail('Now does not put back the page as it stood at the end')
    return path.finish()


PATHS = {'exact': path_exact, 'live': path_live, 'hold': path_hold, 'reduced': path_reduced, 'phone': path_phone}


def main() -> int:
    SHOTS.mkdir(exist_ok=True)
    subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
    port = jr.pick_port()
    preview = subprocess.Popen(['npx', 'vite', 'preview', '--host', '127.0.0.1', '--port', str(port), '--strictPort'],
                               cwd=SURFACE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    base = f'http://127.0.0.1:{port}/surface/'
    results = {}
    try:
        wait_server(base)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', headless=True)
            for name, run in PATHS.items():
                if ONLY and name != ONLY:
                    continue
                try:
                    results[name] = run(browser, base)
                except Exception as error:  # a path that throws fails with its reason, the others still run
                    results[name] = {'problems': [f'{type(error).__name__}: {str(error)[:400]}']}
            browser.close()
    finally:
        preview.terminate()
        preview.wait(timeout=10)
    failing = [name for name, seen in results.items() if seen['problems']]
    print(json.dumps(results, indent=1, default=str))
    print(f'rewind check: {len(results)} paths, {len(failing)} failing' + (': ' + ', '.join(failing) if failing else ''))
    return 1 if failing or not results else 0


if __name__ == '__main__':
    sys.exit(main())
