#!/usr/bin/env python3
"""End-to-end check of the live surface inside the integrated candidate.

Precondition: the candidate server is running with its real local models
(default http://127.0.0.1:59560; set LIVE_CANDIDATE to override).

Run: python3 prototype/live-surface-integrated.test.py

It drives a clean Chrome session through the real page: attach a synthetic CSV,
ask a question the local generator answers, steer once while the panel shows the
attached record, let the revised run finish, then reopen the saved object from
the library. Both /api/work streams are read as evidence, so "the request was
aborted and re-sent with the same original inputs" is observed rather than
inferred. Only the public page is used; no production file is modified.

The printed observations (timings, phases, whether a row preview ever arrived)
are the numbers reported to the integration owner.
"""
import csv
import json
import os
import pathlib
import sys
import tempfile
import time
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ORIGIN = os.environ.get("LIVE_CANDIDATE", "http://127.0.0.1:59560").rstrip("/")
ACCOUNTS = [
    ["Bramwell", "Pat", "2", "none", "inbound form"],
    ["Cedar and Fir", "Jo", "17", "none", "pricing page twice"],
    ["Dovetail", "Pat", "26", "email hour 3", "asked for the security doc"],
    ["Evergreen", "unassigned", "31", "none", "region missing"],
    ["Foxglove", "Jo", "4", "call hour 1", "ready to book"],
    ["Gorse", "Pat", "52", "email hour 2", "went quiet"],
]
ASK = "Which two accounts need action first, and why? Answer in three sentences."
STEER = "Prioritise the accounts nobody has touched, and name the riskiest one."
RUN_DEADLINE = 420

failures = []


def check(label, condition, detail=""):
    if condition:
        print(f"PASS  {label}")
    else:
        failures.append(f"{label}{' — ' + detail if detail else ''}")
        print(f"FAIL  {label}{' — ' + detail if detail else ''}")


def write_fixture(directory):
    path = pathlib.Path(directory) / "accounts.csv"
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["account", "owner", "age_hours", "last_touch", "notes"])
        writer.writerows(ACCOUNTS)
    return path


def read_events(response):
    """The stream this page received. An aborted response has no readable body."""
    try:
        body = response.text()
    except Exception:
        return []
    events = []
    for line in body.splitlines():
        if line.strip():
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return events


def main():
    with tempfile.TemporaryDirectory() as workspace:
        fixture = write_fixture(workspace)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel="chrome")
            context = browser.new_context(viewport={"width": 1200, "height": 950})
            page = context.new_page()
            diagnostics = []
            streams = []
            answer_text = ""
            page.on("pageerror", lambda error: diagnostics.append("pageerror: " + str(error)))
            page.on("console", lambda message: diagnostics.append("console: " + message.text) if message.type == "error" else None)

            def on_response(response):
                if urlparse(response.url).path != "/api/work":
                    return
                streams.append({"post": response.request.post_data or "", "events": read_events(response)})

            page.on("response", on_response)
            page.goto(ORIGIN + "/", wait_until="domcontentloaded")
            try:
                health = page.request.get(ORIGIN + "/health", timeout=5000).json()
            except Exception:
                health = {}
            if health.get("ready") is not True:
                print(f"SKIP  the candidate at {ORIGIN} is not ready; start it with node prototype/live.mjs")
                browser.close()
                return 3

            page.wait_for_selector("#prompt", timeout=15000)
            check("the page loads in a clean session", page.title() == "Operator", page.title())
            check("the live surface module is served", page.evaluate("typeof window.LiveSurface?.start") == "function")
            check("the page's mount starts hidden", page.evaluate("document.getElementById('canvas-progress').hasAttribute('hidden')") is True)
            stage_before = page.locator("#work").inner_text()

            page.set_input_files("#file", str(fixture))
            page.wait_for_function("() => /item|items/.test(document.getElementById('source-summary').textContent)", timeout=15000)
            page.fill("#prompt", ASK)
            started = time.time()
            page.click("#ask")
            page.wait_for_selector("[data-live-surface]", timeout=20000)
            panel_ms = round((time.time() - started) * 1000)
            first_id = page.locator("[data-live-surface]").first.get_attribute("data-live-surface")

            check("the panel appears as soon as the run is sent", panel_ms < 2000, f"{panel_ms} ms")
            check("the panel reveals the page's hidden mount", page.evaluate("document.getElementById('canvas-progress').hasAttribute('hidden')") is False)
            check(
                "the attached record is inspectable immediately",
                page.locator(".ls-source").count() == 1 and page.locator(".ls-source-title").first.inner_text() == "accounts.csv",
                f"{page.locator('.ls-source-title').all_inner_texts()}",
            )
            check("the record excerpt is real text from the file", "Bramwell" in page.locator(".ls-source-text").first.text_content())
            row_preview_seen = page.locator(".ls-preview").count() > 0 and page.locator(".ls-preview").is_visible()

            phases, phase_times = [], []
            status_one = page.locator(".ls-status").inner_text()
            check("a phase status is shown", bool(status_one.strip()), status_one)
            if status_one.strip():
                phases.append(status_one)
                phase_times.append(round(time.time() - started, 1))

            # Steer while the source preview is on screen and the run is still going.
            check("the run is still in flight when the steer is sent", page.locator("[data-live-surface]").count() == 1)
            check("a direction-change control is offered", page.locator(".ls-steer-input").count() == 1)
            page.fill(".ls-steer-input", STEER)
            steered = time.time()
            page.click(".ls-steer-send")
            check("the change is accepted without an error", page.locator(".ls-steer-error").inner_text().strip() == "", page.locator(".ls-steer-error").inner_text())
            page.wait_for_selector(f'[data-live-surface]:not([data-live-surface="{first_id}"])', timeout=30000)
            replaced_ms = round((time.time() - steered) * 1000)
            check("the revised request starts its own run", page.locator("[data-live-surface]").count() == 1, f"replaced in {replaced_ms} ms")
            check("the first run's panel is gone", page.locator(f'[data-live-surface="{first_id}"]').count() == 0)
            check(
                "the revised run carries the same original record",
                page.locator(".ls-source-title").first.inner_text() == "accounts.csv",
                f"{page.locator('.ls-source-title').all_inner_texts()}",
            )

            while page.locator("[data-live-surface]").count() > 0 and time.time() - steered < RUN_DEADLINE:
                try:
                    current = page.locator(".ls-status").inner_text()
                except Exception:
                    current = ""
                if current.strip() and (not phases or phases[-1] != current):
                    phases.append(current)
                    phase_times.append(round(time.time() - started, 1))
                if not row_preview_seen and page.locator(".ls-preview").count() > 0 and page.locator(".ls-preview").is_visible():
                    row_preview_seen = True
                page.wait_for_timeout(300)
            run_seconds = round(time.time() - steered, 1)

            check("the panel is removed when the run ends", page.locator("[data-live-surface]").count() == 0, f"after {run_seconds}s")
            check("the empty mount goes back to hidden", page.evaluate("document.getElementById('canvas-progress').hasAttribute('hidden')") is True)
            banner = page.locator("#banner")
            banner_text = banner.inner_text().strip() if banner.is_visible() else ""
            check("the run reports no operator-facing error", not banner_text, banner_text[:220])

            object_ready = False
            try:
                page.wait_for_function("() => document.getElementById('work').innerText.trim().length > 40", timeout=15000)
                object_ready = True
            except Exception:
                object_ready = False
            finished_text = page.locator("#work").inner_text()
            check(
                "the finished object is on the page",
                object_ready,
                (banner_text or "no object and no error message")[:220],
            )
            if object_ready:
                # The visible view may be the generated summary rather than the cells,
                # so the object itself is what proves it was built from the records.
                object_rows = []
                for stream in streams:
                    for event in stream["events"]:
                        rows = (event.get("object") or {}).get("rows") if event.get("type") == "answer" else None
                        if rows:
                            object_rows = rows
                cells = " ".join(" ".join(row.get("cells") or []) for row in object_rows if isinstance(row, dict))
                named = [row[0] for row in ACCOUNTS if row[0] in cells]
                check("the generated object is built from the attached records", len(named) >= 1, f"{len(object_rows)} rows, {named}")
            check("the saved library holds exactly the revised run", page.locator("#library-count").inner_text() == "1", page.locator("#library-count").inner_text())

            # Evidence from the two streams, not from the page's own claims.
            check("exactly two work requests reached the service", len(streams) == 2, f"{len(streams)} requests")
            if len(streams) >= 2:
                second_post = json.loads(streams[1]["post"] or "{}")
                check("the revised request carries the change", STEER in (second_post.get("prompt") or ""), (second_post.get("prompt") or "")[:200])
                check("the revised request keeps the original ask", ASK in (second_post.get("prompt") or ""))
                attached = [source.get("title") for source in (second_post.get("sources") or [])]
                check("the revised request keeps the same original input", attached == ["accounts.csv"], f"{attached}")
                types = [event.get("type") for event in streams[1]["events"]]
                check("the revised run is answered by the real generator", "answer" in types, f"{types}")
                answered = [event for event in streams[1]["events"] if event.get("type") == "answer"]
                if answered:
                    answer_text = answered[-1].get("text") or ""
                    check("the generated answer is not empty or placeholder", len(answer_text) > 20, answer_text[:160])
                    check("the generated answer cites the attached record", bool(answered[-1].get("citations")), f"{answered[-1].get('citations')}")
                    print(f"\n  generated answer: {answer_text[:220]}")

            if not object_ready:
                print("  reopen checks skipped: the revised run produced no object to reopen")
            # Reopen the saved object after clearing the stage. The object is tracked
            # by a marker from the answered stream, so "cleared" and "reopened" mean
            # the saved work is on or off the stage, not that some empty text appeared.
            marker = (answer_text or "").strip()[:70]
            if not object_ready:
                marker = ""
            if object_ready:
                check("the answered text is what the stage shows", bool(marker) and marker in finished_text, f"{finished_text[:160]!r}")
            new_work = page.locator("#canvas-new-work")
            if object_ready and new_work.is_visible():
                new_work.click()
                page.wait_for_function(
                    "(marker) => !document.getElementById('work').innerText.includes(marker)",
                    arg=marker,
                    timeout=15000,
                )
            if object_ready:
                check("the saved object leaves the stage before reopening", marker not in page.locator("#work").inner_text())
                page.locator("#library summary").click()
                page.locator("#library-list .library-open").first.click()
                page.wait_for_function(
                    "(marker) => document.getElementById('work').innerText.includes(marker)",
                    arg=marker,
                    timeout=15000,
                )
                reopened = page.locator("#work").inner_text()

                def words(value):
                    return {word for word in value.lower().split() if len(word) > 4}

                before, after = words(finished_text), words(reopened)
                shared = len(before & after) / max(1, len(before))
                check(
                    "the reopened object shows the same saved content",
                    bool(after) and (marker in reopened or shared >= 0.6),
                    f"{len(reopened)} chars, {shared:.0%} of the words shared",
                )
                print(f"  stage after the run: {finished_text[:180]!r}")
                print(f"  stage after reopen:  {reopened[:180]!r}")
            check("reopening starts no new run", page.locator("[data-live-surface]").count() == 0)
            check("the library still holds one object", page.locator("#library-count").inner_text() == "1", page.locator("#library-count").inner_text())
            check("no console or page errors", not diagnostics, "; ".join(diagnostics[:3]))

            print("\nObserved")
            print(f"  panel to source preview      {panel_ms} ms")
            print(f"  steer to the new run's panel {replaced_ms} ms")
            print(f"  revised run to finish        {run_seconds} s")
            print(f"  phases: {len(phases)}")
            for label, at in zip(phases, phase_times):
                print(f"    {at:>6.1f}s  {label}")
            print(f"  row preview (work-preview)   {'shown' if row_preview_seen else 'never produced by the integrated server'}")
            print(f"  work requests observed       {len(streams)}")
            for index, stream in enumerate(streams):
                kinds = [event.get("type") for event in stream["events"]]
                print(f"    request {index + 1}: {kinds}")
                for event in stream["events"]:
                    if event.get("type") == "error":
                        print(f"      error: {event.get('message')}")
            if banner_text:
                print(f"  operator-facing message      {banner_text[:200]}")
            browser.close()

    print(f"\n{len(failures)} problem(s)")
    for failure in failures:
        print("  -", failure)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
