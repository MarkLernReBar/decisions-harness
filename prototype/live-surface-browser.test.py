#!/usr/bin/env python3
"""Real-browser check for the temporary in-flight panel.

Run with: python3 prototype/live-surface-browser.test.py
Local Chromium only; no server, no network, no model call. It loads the same
CSS and script the page will load, drives the panel through its public handle
in a real layout engine, and checks what the node test's document double
cannot see: overflow, focus, computed styles, reduced motion and the console.
"""
import pathlib
import sys

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
CSS = HERE / "live-surface.css"
JS = HERE / "live-surface.js"
# Screenshots stay beside this run's notes, not in the prototype folder.
SHOT = HERE.parent / "live-surface-browser.png"

HTML = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live surface check</title></head>
<body><main style="max-width:760px;margin:0 auto;padding:24px 16px">
<h1 style="font-size:20px">Canvas</h1>
<p id="result">The finished result belongs to the page, not to this panel.</p>
<div id="canvas-progress" hidden></div>
</main></body></html>"""

SOURCE_TEXT = (
    "Fictional inbound review. First meaningful contact is due within 12 hours. "
    "L-118 Bramwell owner Pat age 2h no touch. L-121 Cedar & Fir owner Jo age 17h no touch."
)

problems = []


def check(label, condition, detail=""):
    if condition:
        print(f"PASS  {label}")
    else:
        problems.append(f"{label}{' — ' + detail if detail else ''}")
        print(f"FAIL  {label}{' — ' + detail if detail else ''}")


def main():
    with sync_playwright() as playwright:
        # Use the browser this Mac already has; no download and no network.
        browser = playwright.chromium.launch(channel="chrome")
        page = browser.new_page(viewport={"width": 1024, "height": 900})
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)
        page.set_content(HTML)
        page.add_style_tag(path=str(CSS))
        page.add_script_tag(path=str(JS))
        check("LiveSurface is registered on window", page.evaluate("typeof window.LiveSurface.start") == "function")

        page.evaluate(
            """(sourceText) => {
              window.steered = [];
              window.surface = window.LiveSurface.start({
                onSteer(instruction) { window.steered.push(instruction); return Promise.resolve(); }
              });
              window.surface.status('Reading the records you attached…');
              window.surface.status('Searching saved connectors…');
              window.surface.source({ id: 'snap-a', kind: 'record', title: 'Inbound leads export',
                                      text: sourceText });
              window.surface.source({ id: 'mem-1', kind: 'memory', title: 'Operator memory · Friday review',
                                      text: 'Prioritise slipped launches after a date change.' });
              window.surface.preview({
                type: 'work-preview', title: 'Exceptions today', fields: ['Account', 'Owner'],
                rows: [
                  { cells: ['Bramwell', 'Pat'], sources: ['snap-a', 'mem-1'] },
                  { cells: ['Cedar and Fir'], sources: ['snap-a'] }
                ]
              });
            }""",
            SOURCE_TEXT,
        )

        panel = page.locator("[data-live-surface]")
        check("panel is drawn inside the page's own mount", page.locator("#canvas-progress [data-live-surface]").count() == 1)
        check(
            "a hidden mount is revealed so the panel is actually seen",
            page.locator("[data-live-surface]").is_visible()
            and page.evaluate("document.getElementById('canvas-progress').hasAttribute('hidden')") is False,
        )
        check("phase status is visible", page.locator(".ls-status").inner_text() == "Searching saved connectors…")
        check("earlier phase is kept", page.locator(".ls-phases .ls-phase").count() == 1)
        check("both records are listed", page.locator(".ls-source").count() == 2)
        check(
            "record snippet is readable without a click",
            "Inbound leads export" in page.locator(".ls-source").first.inner_text()
            and "First meaningful contact" in page.locator(".ls-source").first.inner_text(),
        )
        check("record body is collapsed at first", page.locator(".ls-details").first.get_attribute("open") is None)
        check("the record excerpt exists as text", "L-121" in page.locator(".ls-source-text").first.text_content())
        check("preview rows count is two", page.locator(".ls-table tbody tr").count() == 2)

        # The accessibility tree sees a live status region, a list of records and a named table.
        aria = page.locator("[data-live-surface]").aria_snapshot()
        check("status region is in the accessibility tree", "- status:" in aria, aria[:400])
        check("records are a list in the accessibility tree", "- listitem" in aria or "list" in aria)
        check("the preview table is named", "table" in aria.lower() and "Exceptions today" in aria)

        # Keyboard: open the first record with Enter, not a mouse.
        page.locator(".ls-details summary").first.focus()
        page.keyboard.press("Enter")
        check("a record opens from the keyboard", page.locator(".ls-details").first.get_attribute("open") is not None)

        # Focus survives a later preview update.
        page.locator(".ls-table-scroll").focus()
        check("scroll region is focusable", page.evaluate("document.activeElement.className") == "ls-table-scroll")
        page.evaluate(
            """() => window.surface.preview({
                 type: 'work-preview', title: 'Exceptions today', fields: ['Account', 'Owner'],
                 rows: [{ cells: ['Dovetail', 'Jo'], sources: ['snap-a', 'snap-z'] }] })"""
        )
        check("focus stays on the scroll region after new rows", page.evaluate("document.activeElement.className") == "ls-table-scroll")
        check("rows were replaced, not appended", page.locator(".ls-table tbody tr").count() == 1)
        check("unresolved chip keeps the source id it was given", page.locator(".ls-chip").last.inner_text() == "snap-z")
        check("resolved chip keeps the record title", page.locator(".ls-chip").first.inner_text() == "Inbound leads export")

        # A cumulative update: same rows, the run's own counts. The row node must survive,
        # focus stays put, and the caption separates rows shown from processed and total.
        page.evaluate("window.__firstCell = document.querySelector('.ls-table td')")
        page.evaluate(
            """() => window.surface.preview({
                 type: 'work-preview', title: 'Exceptions today', fields: ['Account', 'Owner'],
                 rows: [{ cells: ['Dovetail', 'Jo'], sources: ['snap-a', 'snap-z'] }],
                 processed: 137, total: 400 })"""
        )
        note = page.locator(".ls-row-note").inner_text()
        check(
            "the caption separates shown rows from processed and total",
            note == "Showing 1 of 137 processed (400 total).",
            note,
        )
        check(
            "a counts-only update keeps the row the reader was on",
            page.evaluate("window.__firstCell === document.querySelector('.ls-table td')") is True,
        )
        check("the reader's focus is untouched by the count update", page.evaluate("document.activeElement.className") == "ls-table-scroll")
        check(
            "the counts are described by the table they belong to",
            page.evaluate("document.querySelector('.ls-table-scroll').getAttribute('aria-describedby')")
            == page.evaluate("document.querySelector('.ls-row-note').id"),
        )

        # Direction change through the real control.
        page.fill(".ls-steer-input", "Narrow to west region")
        page.click(".ls-steer-send")
        check(
            "the change reaches onSteer exactly once",
            page.evaluate("window.steered") == ["Narrow to west region"],
        )
        check("the panel says it is changing direction", page.locator(".ls-status").inner_text() == "Changing direction…")
        check("the control is usable again after the change settles", page.locator(".ls-steer-send").is_enabled())

        # No page overflow at desktop width.
        overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check("panel adds no horizontal page overflow at 1024px", overflow == 0, f"{overflow}px")

        # Collapse the record again so the screenshot shows the resting state.
        page.evaluate("document.querySelectorAll('.ls-details').forEach(node => node.open = false)")
        page.screenshot(path=str(SHOT), full_page=True)

        # Mobile layout.
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(50)
        overflow = page.evaluate("document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check("panel adds no horizontal overflow at 390px", overflow == 0, f"{overflow}px")
        font_size = page.evaluate("getComputedStyle(document.querySelector('.ls-steer-input')).fontSize")
        check("the text box does not trigger iOS zoom (16px)", font_size == "16px", font_size)
        height = page.evaluate("document.querySelector('.ls-steer-send').getBoundingClientRect().height")
        check("the send button is a 44px touch target", height >= 44, f"{height}px")
        shot_mobile = HERE.parent / "live-surface-browser-mobile.png"
        page.screenshot(path=str(shot_mobile), full_page=True)

        # Reduced motion: nothing moves (docs/adr/0008-live-ledger-motion.md). The panel itself
        # neither animates nor eases; inside it only opacity and colour may change, in 150ms or less.
        page.emulate_media(reduced_motion="reduce")
        motion = page.evaluate(
            """() => {
                 const node = document.querySelector('[data-live-surface]');
                 const style = getComputedStyle(node);
                 return [style.animationName, style.transitionDuration, style.scrollBehavior];
               }""",
            SOURCE_TEXT,
        )
        check("reduced motion leaves no animation", motion[0] == "none", str(motion))
        check("reduced motion leaves no transition", motion[1] in ("0s", "0s, 0s", ""), str(motion))
        loose = page.evaluate(
            """() => Array.from(document.querySelectorAll('[data-live-surface] *')).filter(node => {
                 const style = getComputedStyle(node);
                 const seconds = style.transitionDuration.split(',').map(value => parseFloat(value));
                 const moving = style.transitionProperty.split(',').map(value => value.trim())
                   .filter(name => !['opacity', 'color', 'background-color'].includes(name));
                 return style.animationName !== 'none' || seconds.some(value => value > 0.15)
                   || (seconds.some(value => value > 0) && moving.length > 0);
               }).map(node => String(node.className || node.tagName))"""
        )
        check("reduced motion leaves only short fades inside the panel", loose == [], str(loose[:5]))

        # Finish removes the temporary surface and leaves the page's result alone.
        page.emulate_media(reduced_motion="no-preference")
        page.evaluate("window.surface.finish()")
        check("finish removes the temporary panel", page.locator("[data-live-surface]").count() == 0)
        check("the mount is left in place for the next run", page.locator("#canvas-progress").count() == 1)
        check(
            "an empty mount is hidden again",
            page.evaluate("document.getElementById('canvas-progress').hasAttribute('hidden')") is True,
        )
        check("the page's result is untouched", "finished result" in page.locator("#result").inner_text())
        page.evaluate("window.surface.status('late event')")
        check("a late event after finish draws nothing", page.locator("[data-live-surface]").count() == 0)

        # Stop on a ledger: the decided row stays, the rest read "Not reached" under one hatch
        # painted on the row, so its stripes run unbroken across the column edges.
        page.evaluate(
            """() => {
              window.surface = window.LiveSurface.start({});
              const base = { type: 'work-preview', title: 'Worklist', fields: ['Lead ID', 'Owner', 'Outcome'], total: 3 };
              window.surface.preview({ ...base, stage: 'plan', processed: 0, rows: [],
                decisionFields: { record: 'Lead ID', outcome: 'Outcome' },
                slots: [{ index: 0, key: 'L-1', cells: ['L-1', 'Ren', ''] },
                        { index: 1, key: 'L-2', cells: ['L-2', '', ''] },
                        { index: 2, key: 'L-3', cells: ['L-3', 'Kai', ''] }] });
              window.surface.preview({ ...base, stage: 'deciding', processed: 0, rows: [], deciding: { index: 0, key: 'L-1' } });
              window.surface.preview({ ...base, stage: 'rows', processed: 1,
                rows: [{ index: 0, key: 'L-1', cells: ['L-1', 'Ren', 'Covered'], sources: [] }],
                tally: [{ outcome: 'Covered', count: 1 }] });
              window.surface.stop();
            }"""
        )
        states = page.locator(".ls-lrow").evaluate_all("rows => rows.map(row => row.getAttribute('data-state'))")
        check("stop keeps the decided row and marks the rest not reached", states == ["decided", "not-reached", "not-reached"], str(states))
        hatch = page.locator('.ls-lrow[data-state="not-reached"]').first.evaluate(
            "row => [getComputedStyle(row).backgroundImage, getComputedStyle(row.cells[1]).backgroundImage]")
        check("the hatch is one pattern on the row, not one per cell",
              "repeating-linear-gradient" in hatch[0] and hatch[1] == "none", str(hatch))
        check("the stopped message counts what was decided",
              page.locator(".ls-status").inner_text() == "Stopped after 1 of 3 records was decided. These rows were not saved.",
              page.locator(".ls-status").inner_text())
        page.get_by_role("button", name="Dismiss").click()
        check("dismiss removes the stopped panel", page.locator("[data-live-surface]").count() == 0)

        # Reduced motion covers what the script animates too, not only the stylesheet: every
        # animation a ledger run starts is an opacity or colour fade of 150ms or less.
        page.emulate_media(reduced_motion="reduce")
        played = page.evaluate(
            """() => {
              const played = [];
              const animate = Element.prototype.animate;
              Element.prototype.animate = function (frames, timing) {
                const list = Array.isArray(frames) ? frames : [frames];
                const props = [...new Set(list.flatMap((frame) => Object.keys(frame || {})))]
                  .filter((name) => !['offset', 'easing', 'composite'].includes(name));
                const duration = typeof timing === 'number' ? timing : (timing && timing.duration) || 0;
                const delay = (timing && typeof timing === 'object' && timing.delay) || 0;
                played.push({ node: String(this.className || this.tagName), props, duration, delay });
                return animate.call(this, frames, timing);
              };
              const surface = window.LiveSurface.start({ onSteer() {} });
              const base = { type: 'work-preview', title: 'Worklist', fields: ['Lead ID', 'Owner', 'Outcome'], total: 4 };
              surface.preview({ ...base, stage: 'plan', processed: 0, rows: [],
                decisionFields: { record: 'Lead ID', outcome: 'Outcome' },
                slots: [0, 1, 2, 3].map((i) => ({ index: i, key: 'L-' + i, cells: ['L-' + i, 'Owner ' + i, ''] })) });
              surface.preview({ ...base, stage: 'deciding', processed: 0, rows: [], deciding: { index: 0, key: 'L-0' }, tally: [] });
              surface.preview({ ...base, stage: 'rows', processed: 1,
                rows: [{ index: 0, key: 'L-0', cells: ['L-0', 'Owner 0', 'Covered'], sources: [] }],
                tally: [{ outcome: 'Covered', count: 1 }] });
              surface.preview({ ...base, stage: 'deciding', processed: 1, rows: [], deciding: { index: 1, key: 'L-1' },
                tally: [{ outcome: 'Covered', count: 1 }] });
              surface.amend({ type: 'amendment', order: [{ index: 3, id: 'L-3' }, { index: 2, id: 'L-2' }] });
              surface.preview({ ...base, stage: 'deciding', processed: 2, rows: [], deciding: { index: 3, key: 'L-3' },
                tally: [{ outcome: 'Covered', count: 2 }] });
              surface.preview({ ...base, stage: 'rows', processed: 2,
                rows: [{ index: 0, key: 'L-0', cells: ['L-0', 'Owner 0', 'Covered'], sources: [] },
                       { index: 1, key: 'L-1', cells: ['L-1', 'Owner 1', 'Follow up'], sources: [] }],
                tally: [{ outcome: 'Covered', count: 1 }, { outcome: 'Follow up', count: 1 }] });
              surface.stop();
              Element.prototype.animate = animate;
              return played;
            }"""
        )
        moving = [entry for entry in played
                  if entry["duration"] > 150 or entry["delay"] > 0
                  or any(prop not in ("opacity", "color", "backgroundColor") for prop in entry["props"])]
        check("reduced motion: the ledger's scripted animations are short fades", played != [] and moving == [],
              f"{len(played)} played; {moving[:4]}")
        page.get_by_role("button", name="Dismiss").click()
        page.emulate_media(reduced_motion="no-preference")

        check("no console or page errors", not errors, "; ".join(errors))
        browser.close()

    print(f"\n{len(problems)} problem(s)")
    for problem in problems:
        print(" -", problem)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
