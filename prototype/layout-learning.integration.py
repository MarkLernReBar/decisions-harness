#!/usr/bin/env python3
"""Layout learning — integration test against the real workspace page.

Run: python3 prototype/layout-learning.integration.py

What this proves, with the candidate build in a real browser:
  1. Two distinct saved results each get the same layout from an explicit
     view-only turn through /api/work. The workspace glue marks those revisions
     (revision.layoutChoice). The listener's model adapter throws and prints
     GEN-INVOKED, so any generation attempt fails the test: this path must be
     resolved from the prompt and the object's own headers.
  2. A third, newer result with the same field/kind set is offered that layout,
     naming the two earlier results as evidence.
  3. Approve applies the view and stores only the layout in the existing
     canvas-views preference: no cell, name, note or value from any result.
  4. Reload keeps the markers and the saved preference, and does not re-offer.
  5. A separate browser profile proves dismiss: the record keeps
     layoutDismissed, no preference is written, and reload stays quiet.

Synthetic data only. The private listener runs on an ephemeral loopback port; no
generation, no shared service, no external request.

Saved results are seeded through an init script, which is how the page's own
profile looks before the test starts. Seeding through page.evaluate() would be
overwritten: the workspace persists its in-memory state on pagehide, so the
reload after a seed would write the empty state back.
"""
import json
import pathlib
import subprocess
import sys
import threading
import traceback

from playwright.sync_api import sync_playwright

HERE = pathlib.Path(__file__).resolve().parent
CANDIDATE = HERE
SERVER = HERE / "layout-learning.integration.server.mjs"

STORE_KEY = "workspace.v1"
PREFS_KEY = "canvas-views.preferences.v1"
SEEDED_FLAG = "lx-integration-seeded"

FIELDS = ["Load", "Stage", "Amount", "Broker"]
COLUMNS = [{"field": "Amount", "kind": "derived", "basis": "Calculated from the saved inputs."}]

Q3_ROWS = [["Acme Freight", "Quoted", "48000", "Priya Shah"],
           ["Cobalt Health", "Booked", "12000", "Leo Kim"]]
Q4_ROWS = [["Meridian Foods", "Quoted", "27500", "Ana Duarte"],
           ["Keystone Parts", "Booked", "9100", "Tess Ruiz"]]
Q1_ROWS = [["Harborline", "Quoted", "33500", "Tess Ruiz"],
           ["Brightwell", "Booked", "15200", "Ana Duarte"]]
D1_ROWS = [["Cedarline", "Quoted", "41000", "Priya Shah"],
           ["Southgate", "Booked", "8200", "Leo Kim"]]

LEAK_STRINGS = ["Acme Freight", "Cobalt Health", "Meridian Foods", "Keystone Parts",
                "Harborline", "Brightwell", "Cedarline", "Southgate",
                "Priya Shah", "Leo Kim", "Ana Duarte", "Tess Ruiz",
                "Quoted", "Booked", "48000", "12000", "33500", "27500"]
VIEW_PROMPT = "Make this a board grouped by Stage."

# The view turns happen "now", so the open result must carry a later synthetic
# creation stamp for the module's later-than rule. 2026-12-20 is deliberately
# after every revision the browser will write during this run.
NEWER = "2026-12-20T12:00:00.000Z"


def table(rows, title):
    return {
        "title": title,
        "kind": "table",
        "fields": list(FIELDS),
        "columns": [dict(column) for column in COLUMNS],
        "rows": [{"cells": list(row), "sources": []} for row in rows],
        "notes": [],
        "evidence": [],
        "blocks": [],
    }


def record(rec_id, name, at, rows, opted_in=False):
    obj = table(rows, name)
    rev = {"at": at, "prompt": "", "answer": "", "citations": [], "sources": [],
           "notes": [], "edited": False, "object": obj}
    if opted_in:
        rev["layoutChoice"] = True
        obj["viewSpec"] = {"version": 1, "kind": "board", "groupBy": "Stage"}
    return {"id": rec_id, "name": name, "createdAt": at, "updatedAt": at, "draft": "",
            "sources": [], "sample": False, "turns": [], "revisions": [rev], "revisionIndex": 0}


def seed_context(context, records, active):
    """Install saved results the way the profile already holds them.

    The init script runs before any page script, so the workspace's own load()
    reads these results. The flag stops a later reload from re-seeding and
    discarding what the test has just approved or dismissed.
    """
    payload = json.dumps({"version": 1, "records": records, "skills": [],
                          "session": {"activeId": active, "continueId": active,
                                      "sources": [], "turns": [], "prompt": ""}})
    context.add_init_script(
        "if (!localStorage.getItem(%s)) {%s localStorage.setItem(%s, %s);"
        " localStorage.setItem(%s, '1'); }" % (
            json.dumps(SEEDED_FLAG), "", json.dumps(STORE_KEY), json.dumps(payload),
            json.dumps(SEEDED_FLAG)))


def store(page):
    return page.evaluate("() => JSON.parse(localStorage.getItem(%s) || 'null')" % json.dumps(STORE_KEY))


def preferences(page):
    return page.evaluate("() => JSON.parse(localStorage.getItem(%s) || 'null')" % json.dumps(PREFS_KEY))


def revisions_of(data, rec_id):
    for rec in (data or {}).get("records", []):
        if rec["id"] == rec_id:
            return rec["revisions"]
    return []


def record_of(data, rec_id):
    for rec in (data or {}).get("records", []):
        if rec["id"] == rec_id:
            return rec
    return None


def panel_value(page):
    return page.evaluate("() => (document.querySelector('#object-title') || {}).value || ''")


def wait_for(page, script, arg=None, timeout=25000):
    page.wait_for_function(script, arg=arg, timeout=timeout)


def start_listener():
    proc = subprocess.Popen(["node", str(SERVER), str(CANDIDATE)], stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    lines = []
    ready = threading.Event()

    def pump():
        for line in proc.stdout:
            lines.append(line.rstrip())
            if line.startswith("PORT "):
                ready.set()

    threading.Thread(target=pump, daemon=True).start()
    if not ready.wait(20) or proc.poll() is not None:
        proc.terminate()
        raise RuntimeError("listener did not start:\n" + "\n".join(lines))
    port = next(int(line.split()[1]) for line in lines if line.startswith("PORT "))
    return proc, port, lines


def banner_text(page):
    return page.evaluate("""() => {
        const banner = document.querySelector('#banner');
        return banner && !banner.hidden ? banner.textContent.trim() : '';
    }""")


def open_record(page, name):
    page.locator("#library > summary").click()
    page.locator(".library-open", has_text=name).first.click()
    wait_for(page, """(name) => {
        const title = document.querySelector('#object-title');
        return !!title && title.value.includes(name);
    }""", name)


def ask_view(page):
    page.fill("#prompt", VIEW_PROMPT)
    page.click("#ask")


def check(condition, message):
    if not condition:
        raise AssertionError(message)
    print("  ok  " + message)


def phase_approve(page, base):
    print("phase 1 — two genuine view-only turns, then a proposal on a third result")
    page.goto(base + "/", wait_until="domcontentloaded")
    page.wait_for_selector("#object-panel", timeout=25000)
    wait_for(page, """() => (document.querySelector('#object-title') || {}).value === 'Q3 freight review'""")

    # First explicit layout choice, through the real route, with a throwing adapter.
    ask_view(page)
    wait_for(page, """() => {
        const data = JSON.parse(localStorage.getItem('workspace.v1') || 'null');
        const rec = data && data.records.find(item => item.id === 'rec-a1');
        if (!rec || rec.revisions.length < 2) return false;
        const rev = rec.revisions[rec.revisions.length - 1];
        return rev.layoutChoice === true && !!rev.object.viewSpec && rev.object.viewSpec.kind === 'board';
    }""")
    first = revisions_of(store(page), "rec-a1")[-1]
    check(first["object"]["viewSpec"] == {"version": 1, "kind": "board", "groupBy": "Stage"},
          "the first result holds the board the operator asked for")
    check(first["layoutChoice"] is True, "the workspace marked the explicit choice on result 1")
    check(banner_text(page) == "", "no error banner after the view turn")

    # Second distinct result, same explicit choice.
    open_record(page, "Q4 freight review")
    ask_view(page)
    wait_for(page, """() => {
        const data = JSON.parse(localStorage.getItem('workspace.v1') || 'null');
        const rec = data && data.records.find(item => item.id === 'rec-a2');
        if (!rec || rec.revisions.length < 2) return false;
        const rev = rec.revisions[rec.revisions.length - 1];
        return rev.layoutChoice === true && !!rev.object.viewSpec && rev.object.viewSpec.kind === 'board';
    }""")
    check(revisions_of(store(page), "rec-a2")[-1]["layoutChoice"] is True,
          "the workspace marked the explicit choice on result 2")

    # A third, newer result with the same schema: the repeated layout is offered.
    open_record(page, "Q1 freight review")
    page.wait_for_selector(".lx-suggest", timeout=25000)
    offer = page.locator(".lx-suggest").first
    text = offer.inner_text()
    check("Use the same layout here?" in text, "the offer is shown on the newer result")
    check("Q3 freight review" in text and "Q4 freight review" in text,
          "both earlier work names appear as the evidence")
    check("a board grouped by Stage" in text, "the offer names the layout")
    check(not any(value in text for value in LEAK_STRINGS), "the offer shows no cell value")

    # Approve, then inspect exactly what was remembered.
    offer.locator(".lx-use").click()
    wait_for(page, """() => {
        const prefs = JSON.parse(localStorage.getItem('canvas-views.preferences.v1') || 'null');
        return !!prefs && prefs.items && prefs.items.length === 1;
    }""")
    saved = preferences(page)
    item = saved["items"][0]
    check(set(item.keys()) == {"signature", "savedAt", "spec", "fields"},
          "the preference holds only the layout record")
    check(item["spec"] == {"version": 1, "kind": "board", "groupBy": "Stage"},
          "the remembered spec is the layout the operator chose")
    check(item["fields"] == [{"name": "Stage", "kind": "sourced"}],
          "only the field the layout reads is remembered")
    serialised = json.dumps(saved)
    check(not any(value in serialised for value in LEAK_STRINGS),
          "no cell value, name or amount reached the preference")
    approved = revisions_of(store(page), "rec-c1")[-1]
    check(approved.get("layoutChoice") is True and approved["object"].get("viewSpec"),
          "approval marked the third result and kept its view")

    # Reload: markers and preference survive, and nothing is offered again.
    page.reload(wait_until="domcontentloaded")
    wait_for(page, """() => (document.querySelector('#object-title') || {}).value === 'Q1 freight review'""")
    check(page.locator(".lx-suggest").count() == 0, "reload does not re-offer the remembered layout")
    wait_for(page, """() => {
        const title = document.querySelector('#object-panel .cv-title');
        return !!title && title.textContent.includes('Board by Stage');
    }""")
    check(page.locator("#object-panel .cv-title").first.inner_text().startswith("Board by"),
          "the saved preference draws the board after reload")
    data = store(page)
    check(revisions_of(data, "rec-a1")[-1]["layoutChoice"] is True
          and revisions_of(data, "rec-a2")[-1]["layoutChoice"] is True,
          "both explicit choices survive sanitisation")


def phase_dismiss(page, base):
    print("phase 2 — dismiss, persisted per result, quiet after reload")
    page.goto(base + "/", wait_until="domcontentloaded")
    page.wait_for_selector("#object-panel", timeout=25000)
    page.wait_for_selector(".lx-suggest", timeout=25000)
    check("Q3 freight review" in page.locator(".lx-suggest").first.inner_text(),
          "the offer returns for another matching result")

    page.locator(".lx-suggest .lx-dismiss").click()
    wait_for(page, """() => {
        const data = JSON.parse(localStorage.getItem('workspace.v1') || 'null');
        const rec = data && data.records.find(item => item.id === 'rec-d1');
        return !!rec && rec.layoutDismissed === 'board|stage';
    }""")
    check(record_of(store(page), "rec-d1")["layoutDismissed"] == "board|stage",
          "the dismissal is stored on that result")
    check(preferences(page) is None, "a dismissal writes no preference")

    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector("#object-panel", timeout=25000)
    check(page.locator(".lx-suggest").count() == 0, "reload keeps the dismissed result quiet")
    check(record_of(store(page), "rec-d1")["layoutDismissed"] == "board|stage",
          "the dismissal survives sanitisation")
    check(page.locator("#object-panel .cv-title").count() == 0,
          "a dismissed result is still just its table")


def run():
    proc, port, lines = start_listener()
    base = f"http://127.0.0.1:{port}"
    try:
        with sync_playwright() as playwright:
            try:
                browser = playwright.chromium.launch(channel="chrome", headless=True)
            except Exception:
                browser = playwright.chromium.launch(headless=True)
            try:
                approve_history = [record("rec-c1", "Q1 freight review", NEWER, Q1_ROWS),
                                   record("rec-a2", "Q4 freight review", "2026-11-10T09:00:00.000Z", Q4_ROWS),
                                   record("rec-a1", "Q3 freight review", "2026-11-01T09:00:00.000Z", Q3_ROWS)]
                context = browser.new_context()
                seed_context(context, approve_history, "rec-a1")
                phase_approve(context.new_page(), base)
                context.close()

                dismiss_history = [record("rec-d1", "Q1 lane review", NEWER, D1_ROWS),
                                   record("rec-a2", "Q4 freight review", "2026-11-10T09:00:00.000Z", Q4_ROWS, True),
                                   record("rec-a1", "Q3 freight review", "2026-11-01T09:00:00.000Z", Q3_ROWS, True)]
                context = browser.new_context()
                seed_context(context, dismiss_history, "rec-d1")
                phase_dismiss(context.new_page(), base)
                context.close()
            finally:
                browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
    invoked = [line for line in lines if "GEN-INVOKED" in line]
    check(not invoked, "no generation was invoked (the adapter never fired)")


def main():
    try:
        run()
    except Exception:
        traceback.print_exc()
        print("\nFAIL")
        return 1
    print("\nPASS — layout learning, approve and dismiss, against the candidate workspace")
    return 0


if __name__ == "__main__":
    sys.exit(main())
