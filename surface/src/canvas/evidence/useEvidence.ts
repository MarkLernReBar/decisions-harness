// The inspector's selection and its keys, and the provenance view's switch (ADR 0018).
//
// One delegated `click` and one delegated `keydown` listener sit on the canvas root; the tagged
// elements (`data-evidence`) carry no handlers of their own. The keys the inspector takes are
// Enter (open the focused element), ↑ ↓ (previous or next target in the same region), N (next
// target with the same decision) and Esc (close). It leaves every key alone inside an input, a
// textarea, a select or a button, and it binds nothing that answers a gate or a request.
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {JobState} from '../../stream/store.ts';
import {
  decodeTarget, encodeTarget, evidenceOf, nextWithSameDecision, stepTarget,
  type EvidenceTarget, type EvidenceView,
} from './evidence.ts';

// Elements whose own clicks and keys are theirs: a click on one is not a request to inspect. A
// slider (the rewind strip, ADR 0019) owns its arrow keys.
const OWN_KEYS = 'input, textarea, select, button, [role="slider"], [contenteditable=""], [contenteditable="true"]';
const OWN_CLICKS = OWN_KEYS + ', a, summary, label';
const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

const attribute = (key: string): string => '[data-evidence="' + CSS.escape(key) + '"]';

// The targets on screen, in the order the elements are in the page, each once.
function targetsOnScreen(root: HTMLElement): EvidenceTarget[] {
  const seen = new Set<string>();
  const targets: EvidenceTarget[] = [];
  for (const element of root.querySelectorAll<HTMLElement>('[data-evidence]')) {
    if (element.getClientRects().length === 0) continue;
    const key = element.getAttribute('data-evidence') ?? '';
    const target = decodeTarget(key);
    if (!target || seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
  }
  return targets;
}

function elementOf(root: HTMLElement, key: string): HTMLElement | null {
  const all = root.querySelectorAll<HTMLElement>(attribute(key));
  for (const element of all) if (element.getClientRects().length > 0) return element;
  return all[0] ?? null;
}

export interface Evidence {
  // Attach to the canvas root: `<main className="canvas" ref={evidence.rootRef}>`.
  rootRef: (element: HTMLElement | null) => void;
  root: HTMLElement | null;
  selected: EvidenceTarget | null;
  // The selected target's evidence; null when nothing is selected or the selection left the canvas.
  view: EvidenceView | null;
  select: (target: EvidenceTarget) => void;
  close: () => void;
}

export function useEvidence(state: JobState): Evidence {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = useMemo(() => (selectedKey === null ? null : decodeTarget(selectedKey)), [selectedKey]);
  const view = useMemo(() => (selected === null ? null : evidenceOf(state, selected)), [state, selected]);

  // The listeners read the latest state and selection without being attached again.
  const latest = useRef({state, selectedKey: selectedKey as string | null, open: view !== null});
  latest.current = {state, selectedKey, open: view !== null};

  // The selection left the canvas (a new job started): nothing is selected any more.
  useEffect(() => {
    if (selectedKey !== null && view === null) setSelectedKey(null);
  }, [selectedKey, view]);

  // Following an "Also cited by" entry. The entry's button leaves the list as the inspector
  // redraws, so focus goes to the newly selected element, as it does for ↑ ↓ and N: the keys
  // listen on the canvas, and with focus left on the page body Esc would no longer close.
  const select = useCallback((target: EvidenceTarget) => {
    const key = encodeTarget(target);
    setSelectedKey(key);
    const element = root ? elementOf(root, key) : null;
    element?.focus({preventScroll: true});
    element?.scrollIntoView({block: 'nearest', behavior: 'instant'});
  }, [root]);

  const close = useCallback(() => {
    const key = latest.current.selectedKey;
    // Focus goes back to the selected element before the panel, which may hold it, is removed.
    if (root && key !== null) elementOf(root, key)?.focus({preventScroll: true});
    setSelectedKey(null);
  }, [root]);

  // The selected element keeps `data-selected` (a 2 px outline) while the inspector is open. It
  // is set on the page rather than in each region, so a region that redraws keeps it.
  useLayoutEffect(() => {
    if (!root) return;
    for (const element of root.querySelectorAll('[data-selected]')) {
      if (selectedKey === null || element.getAttribute('data-evidence') !== selectedKey) element.removeAttribute('data-selected');
    }
    if (selectedKey === null || view === null) return;
    for (const element of root.querySelectorAll(attribute(selectedKey))) element.setAttribute('data-selected', 'true');
  });

  useEffect(() => {
    if (!root) return;
    // A click on the page, not on a control, is focus enough for the keys to reach the root.
    if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');

    const move = (target: EvidenceTarget, from: EvidenceTarget): void => {
      if (target === from) return;
      const key = encodeTarget(target);
      setSelectedKey(key);
      const element = elementOf(root, key);
      element?.focus({preventScroll: true});
      element?.scrollIntoView({block: 'nearest', behavior: 'instant'});
    };

    const onClick = (event: MouseEvent): void => {
      if (!(event.target instanceof Element)) return;
      if (event.target.closest(OWN_CLICKS)) return;
      const holder = event.target.closest<HTMLElement>('[data-evidence]');
      if (!holder || !root.contains(holder)) return;
      const target = decodeTarget(holder.getAttribute('data-evidence') ?? '');
      if (target) setSelectedKey(encodeTarget(target));
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!(event.target instanceof Element)) return;
      const inside = event.target.closest(OWN_KEYS) !== null;
      const {state: current, selectedKey: key, open} = latest.current;

      // Esc closes the inspector, from the inspector's own buttons too.
      if (event.key === 'Escape') {
        if (!open || (inside && event.target.closest('[data-inspector]') === null)) return;
        event.preventDefault();
        close();
        return;
      }
      if (inside) return;

      if (event.key === 'Enter') {
        const holder = event.target.closest<HTMLElement>('[data-evidence]');
        if (!holder || !root.contains(holder)) return;
        const target = decodeTarget(holder.getAttribute('data-evidence') ?? '');
        if (!target) return;
        event.preventDefault();
        setSelectedKey(encodeTarget(target));
        return;
      }

      // The three keys that move through the inspected targets need one open.
      if (!open || key === null) return;
      const from = decodeTarget(key);
      if (!from) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        move(stepTarget(current, targetsOnScreen(root), from, event.key === 'ArrowDown' ? 1 : -1), from);
      } else if (event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        move(nextWithSameDecision(current, targetsOnScreen(root), from), from);
      }
    };

    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeyDown);
    return () => {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKeyDown);
    };
  }, [root, close]);

  return {rootRef: setRoot, root, selected: view === null ? null : selected, view, select, close};
}

// ------------------------------------------------------------------------------ provenance view

export interface ProvenanceView {
  on: boolean;
  toggle: () => void;
}

// The provenance view: `data-provenance="on"` on the canvas root tints every value by who made
// it (evidence.css). Off is the default; P switches it.
export function useProvenanceView(root: HTMLElement | null): ProvenanceView {
  const [on, setOn] = useState(false);
  const toggle = useCallback(() => setOn((value) => !value), []);

  useLayoutEffect(() => {
    if (!root) return;
    if (on) root.setAttribute('data-provenance', 'on');
    else root.removeAttribute('data-provenance');
  }, [root, on]);

  // P works wherever focus is on the page, including nowhere (the body) and on a button, as Y
  // does; only typing keeps it.
  useEffect(() => {
    if (!root) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key !== 'p' && event.key !== 'P') return;
      if (!(event.target instanceof Element)) return;
      if (event.target !== document.body && !root.contains(event.target)) return;
      if (event.target.closest(TYPING)) return;
      event.preventDefault();
      setOn((value) => !value);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [root]);

  return {on, toggle};
}
