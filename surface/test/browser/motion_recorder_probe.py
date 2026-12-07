"""Proves the motion recorder in a real Chromium: it sees every kind of animation ADR 0008 is held
against, and its verdict fails the ones the ADR bans in every run.

Run (browser check, so through the heavy lock):  python3 test/browser/motion_recorder_probe.py
"""
from __future__ import annotations

import sys

from playwright.sync_api import sync_playwright

import motion_recorder as motion

PAGE = """
<style>
  @keyframes spin { to { transform: rotate(360deg); } }
  @keyframes fade { from { opacity: 0 } to { opacity: 1 } }
  #spin { animation: spin 1s linear infinite; }
  #late { animation: fade 100ms 60s 1; }
  #ease { transition: opacity 100ms; }
</style>
<div id="spin">spin</div><div id="late">late</div><div id="pulse">pulse</div>
<div id="built">built</div><div id="ease">ease</div>
"""

SCRIPT = """() => {
  document.getElementById('pulse').animate([{opacity: 0}, {opacity: 1}], {duration: 100, iterations: Infinity});
  new Animation(new KeyframeEffect(document.getElementById('built'), [{transform: 'translateX(0)'}, {transform: 'translateX(40px)'}], {duration: 400})).play();
  const ease = document.getElementById('ease');
  getComputedStyle(ease).opacity;
  ease.style.opacity = '0.2';
}"""


def main() -> int:
    problems: list[str] = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='chrome', headless=True)
        context = browser.new_context()
        motion.install(context)
        page = context.new_page()
        # A real navigation: document.open() (what set_content does) removes the document's listeners.
        page.route('http://probe.test/', lambda route: route.fulfill(body=PAGE, content_type='text/html'))
        page.goto('http://probe.test/')
        page.evaluate(SCRIPT)
        page.wait_for_timeout(300)
        records = motion.read_checked(page)
        again = motion.read_checked(page)
        browser.close()
    if len(again) != len(records):
        problems.append('a second read changed the log: ' + str(len(records)) + ' then ' + str(len(again)))

    def has(kind: str, **want) -> bool:
        return any(item['kind'] == kind and all(item.get(key) == value for key, value in want.items()) for item in records)

    if not has('css-animation', name='spin'):
        problems.append('the infinite CSS spin was not recorded')
    if not has('css-animation', name='fade'):
        problems.append('the CSS animation still in its 60 s delay was not recorded (animationstart has not fired for it)')
    if not any(item['kind'] == 'waapi' and item.get('props') == ['opacity'] and item['iterations'] == 'Infinity' for item in records):
        problems.append('the infinite el.animate opacity was not recorded')
    if not any(item['kind'] == 'waapi' and item.get('props') == ['transform'] and item['duration'] == 400 for item in records):
        problems.append('new Animation(new KeyframeEffect(...)).play() was not recorded')
    if not has('transition', prop='opacity'):
        problems.append('the opacity transition was not recorded')
    names = [item.get('name') for item in records if item['kind'] == 'css-animation']
    if names.count('spin') != 1 or names.count('fade') != 1:
        problems.append('an animation was recorded more than once: ' + str(names))

    normal = motion.violations(records, reduced=False)
    why = ' | '.join(item['why'] for item in normal)
    for needle in ('@keyframes', 'repeats'):
        if needle not in why:
            problems.append('a normal run does not fail on ' + needle + ': ' + why)
    if any('transform' in item['why'] or 'more than 150' in item['why'] for item in normal):
        problems.append('a normal run was held to the reduced-motion property or 150 ms rule: ' + why)
    reduced = motion.violations(records, reduced=True)
    if not any('transform' in item['why'] for item in reduced):
        problems.append('a reduced run does not fail on the 400 ms transform animation')

    print(str(len(records)) + ' records; ' + str(len(normal)) + ' violations in a normal run, ' + str(len(reduced)) + ' under reduced motion')
    for item in records:
        print('  ' + item['kind'] + ' ' + str(item.get('name') or item.get('prop') or item.get('props')) + ' ' + str(item.get('duration')) + 'ms x' + str(item.get('iterations')))
    if problems:
        for problem in problems:
            print('FAIL ' + problem)
        print('MOTION PROBE: FAIL')
        return 1
    print('MOTION PROBE: PASS')
    return 0


if __name__ == '__main__':
    sys.exit(main())
