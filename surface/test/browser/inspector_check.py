"""Inspector check (ADR 0018, DESIGN.md "Evidence inspector"): an item's place, and "Also cited by".

The inspector names where the open item sits, and every other item citing one of its records,
each with its place. No entry reads the same as the item it is listed on. The expectations are
written by hand from the recorded streams, not read from the code under test.

Paths:
  cited  The sample played to its end. Alder Freight's row in the first screen is also cited by
         its row in the fixed rule's screen (stage 4). Each place is drawn; following the entry
         moves the inspector, the selection and focus to stage 4's row, which lists stage 1's
         back; Esc then closes the inspector.
  keyed  E03 played to its end. Two contacts at Cinderfell Fabrication are two rows of one
         ledger: each is titled by the stream's key for it ("(line 2)", "(line 18)").
  recorded  T07 played to its end. The owner recorded for each exception answers one question
         under one title; each answer listed under "Also cited by" shows its own value.

CHECK_PATH=<path> runs one. CHECK_BASE=<url of /surface/> checks a running server instead of
building and serving this checkout with `vite preview` (BROWSER_PORTS honoured). Every path must
run with zero console errors, warnings or page errors.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

import job_runner as jr

SURFACE = Path(__file__).resolve().parents[2]
ONLY = os.environ.get('CHECK_PATH', '').strip()
BASE = os.environ.get('CHECK_BASE', '').strip()

# What the inspector draws for one item: its kind, its title and its place.
DRAWN_JS = """(root) => {
  const text = (node) => (node ? node.textContent.trim() : '');
  const inspector = document.querySelector('[data-inspector]');
  if (!inspector) return null;
  return {
    kind: text(inspector.querySelector('.inspector-kind')),
    title: text(inspector.querySelector('.inspector-title')),
    place: text(inspector.querySelector('.inspector-place')),
    // A recorded value is listed with its value (evidence.ts listingOf); other items are not.
    value: inspector.getAttribute('data-evidence-kind') === 'recorded' ? text(inspector.querySelector('.inspector-value')) : '',
    cited: [...inspector.querySelectorAll('.inspector-cited li button')].map((button) => ({
      kind: text(button.querySelector('.cited-kind')),
      value: text(button.querySelector('.cited-value')),
      place: text(button.querySelector('.cited-place')),
      title: [...button.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join('').trim(),
    })),
    selected: [...document.querySelectorAll('[data-selected]')].map((node) => node.getAttribute('data-evidence')),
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
    raise RuntimeError('the canvas server did not come up')


def answer_one(page) -> bool:
    gate = page.locator('[data-region] button[data-gate="approve"]:not([disabled])')
    if gate.count():
        gate.first.click()
        return True
    cards = page.locator('[data-request]:not(.answered)')
    if cards.count():
        card = cards.first
        if (card.get_attribute('data-kind') or '') == 'classify':
            card.locator('button[data-answer="classify"]').first.click()
        else:
            for index in range(card.locator('input').count()):
                card.locator('input').nth(index).fill('Recorded in review')
            card.locator('button[data-answer="confirm"]').click()
        return True
    return False


class Run:
    def __init__(self, browser, base: str, job: str):
        self.context = browser.new_context(viewport={'width': 1440, 'height': 900})
        self.page = self.context.new_page()
        self.errors: list[str] = []
        self.problems: list[str] = []
        self.page.on('pageerror', lambda e: self.errors.append('pageerror: ' + str(e)))
        self.page.on('console', lambda m: self.errors.append('console.' + m.type + ': ' + m.text)
                     if m.type in ('error', 'warning') else None)
        self.page.goto(base + '?replay=' + job)
        self.page.wait_for_selector('#run:not([disabled])', timeout=30000)
        self.page.click('#run')
        end = time.time() + 150
        while time.time() < end and not self.page.locator('.outcome').count():
            if not answer_one(self.page):
                self.page.wait_for_timeout(200)
        if not self.page.locator('.outcome').count():
            raise RuntimeError(job + ' did not reach its end')

    def fail(self, what: str) -> None:
        self.problems.append(what)

    def open(self, key: str) -> dict:
        element = self.page.locator(f'[data-evidence="{key}"]').first
        element.scroll_into_view_if_needed()
        element.click()
        self.page.wait_for_selector('[data-inspector]')
        return self.page.evaluate(DRAWN_JS)

    def same_words(self, drawn: dict) -> None:
        mine = (drawn['kind'], drawn['title'], drawn['value'], drawn['place'])
        for entry in drawn['cited']:
            if (entry['kind'], entry['title'], entry['value'], entry['place']) == mine:
                self.fail(f'"Also cited by" lists an entry that reads as the item itself: {mine}')

    def close(self) -> dict:
        if self.errors:
            self.fail('console or page errors: ' + '; '.join(self.errors[:4]))
        self.context.close()
        return {'problems': self.problems}


def path_cited(browser, base: str) -> dict:
    run = Run(browser, base, 'sample')
    first = run.open('row/ledger/i0')
    want = {'kind': 'Ledger row', 'title': 'Alder Freight', 'place': 'Stage 1: Screen · 24 registrants'}
    for field, value in want.items():
        if first[field] != value:
            run.fail(f'stage 1 row: {field} is {first[field]!r}, want {value!r}')
    stage4 = [entry for entry in first['cited'] if entry['title'] == 'Alder Freight']
    placed = [entry['place'] for entry in stage4] == ['Stage 4: Fixed rule · known failures and prospects']
    if not placed:
        run.fail(f'stage 1 row lists Alder Freight elsewhere as {stage4!r}, want one entry placed in stage 4')
    run.same_words(first)
    if placed:
        run.page.locator('.inspector-cited li button', has_text='Stage 4').first.click()
        run.page.wait_for_function("() => document.querySelector('.inspector-place')?.textContent.startsWith('Stage 4')", timeout=5000)
        moved = run.page.evaluate(DRAWN_JS)
        if moved['place'] != 'Stage 4: Fixed rule · known failures and prospects' or moved['title'] != 'Alder Freight':
            run.fail(f'following the entry opened {moved["title"]!r} at {moved["place"]!r}')
        if moved['selected'] != ['row/fix-check/i3']:
            run.fail(f'following the entry selected {moved["selected"]!r}, want stage 4\'s row')
        focused = run.page.evaluate("() => document.activeElement?.getAttribute('data-evidence') ?? document.activeElement?.tagName")
        if focused != 'row/fix-check/i3':
            run.fail(f'following the entry left focus on {focused!r}, want stage 4\'s row (the keys listen on the canvas)')
        back = [entry['place'] for entry in moved['cited'] if entry['title'] == 'Alder Freight']
        if back != ['Stage 1: Screen · 24 registrants']:
            run.fail(f'stage 4 row lists Alder Freight elsewhere as {back!r}, want stage 1')
        run.same_words(moved)
    run.page.keyboard.press('Escape')
    run.page.wait_for_timeout(300)
    if run.page.locator('[data-inspector]').count():
        run.fail('Esc left the inspector open')
    return run.close()


def path_keyed(browser, base: str) -> dict:
    run = Run(browser, base, 'E03')
    first = run.open('row/E03.s1-ledger/i0')
    if first['title'] != 'Cinderfell Fabrication (line 2)':
        run.fail(f'line 2 is titled {first["title"]!r}')
    if not first['place'].startswith('Stage 1: '):
        run.fail(f'line 2 is placed at {first["place"]!r}')
    titles = [entry['title'] for entry in first['cited']]
    if 'Cinderfell Fabrication (line 18)' not in titles:
        run.fail(f'line 2 does not list line 18 by its key: {titles!r}')
    run.same_words(first)
    second = run.open('row/E03.s1-ledger/i16')
    if second['title'] != 'Cinderfell Fabrication (line 18)':
        run.fail(f'line 18 is titled {second["title"]!r}')
    run.same_words(second)
    return run.close()


def path_recorded(browser, base: str) -> dict:
    run = Run(browser, base, 'T07')
    keys = run.page.evaluate("""() => [...new Set([...document.querySelectorAll('[data-evidence^="recorded/"][data-evidence$="/person"]')]
      .map((node) => node.getAttribute('data-evidence')))]""")
    if len(keys) < 2:
        run.fail(f'T07 drew {len(keys)} recorded owners, want one per exception (two or more)')
        return run.close()
    drawn = run.open(keys[1])
    answers = [entry for entry in drawn['cited'] if entry['kind'] == 'Recorded value' and entry['title'] == drawn['title']]
    if not answers:
        run.fail(f'{keys[1]} lists no other answer to its question: {drawn["cited"]!r}')
    for entry in answers:
        if not entry['value'] or entry['value'] == drawn['value']:
            run.fail(f'an answer to the same question is listed as {entry!r}, beside {drawn["value"]!r}')
    run.same_words(drawn)
    return run.close()


PATHS = {'cited': path_cited, 'keyed': path_keyed, 'recorded': path_recorded}


def main() -> int:
    preview = None
    base = BASE
    if not base:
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
        if preview:
            preview.terminate()
            preview.wait(timeout=10)
    failing = [name for name, seen in results.items() if seen['problems']]
    print(json.dumps(results, indent=1))
    print(f'inspector check: {len(results)} paths, {len(failing)} failing' + (': ' + ', '.join(failing) if failing else ''))
    return 1 if failing or not results else 0


if __name__ == '__main__':
    sys.exit(main())
