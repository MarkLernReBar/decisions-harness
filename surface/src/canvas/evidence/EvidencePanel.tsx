// The evidence inspector (DESIGN.md "Evidence inspector"): who made the selected value, the
// criterion it serves, the decision and reason, and every receipt with its excerpt.
//
// At 700 px and wider it is a drawer fixed to the right edge; under 700 px a bottom sheet with a
// handle. A closed inspector is not rendered at all, so nothing waits off-screen.
import {useLayoutEffect, useRef, useSyncExternalStore, type PointerEvent as ReactPointerEvent} from 'react';
import type {JobState} from '../../stream/store.ts';
import {CrossIcon} from '../icons.tsx';
import {EASE_OUT, panelIn, reducedMotion, sheetIn, still} from '../motion.ts';
import type {Receipt} from '../../contracts/stream.ts';
import {listingOf, markExcerpt, placeName, sourceTitle, type EvidenceTarget, type EvidenceView} from './evidence.ts';
import type {Evidence, ProvenanceView} from './useEvidence.ts';
import './evidence.css';

// Pulling the sheet down this far, or faster than this, closes it (ADR 0008).
export const SHEET_CLOSE_DISTANCE = 110;
export const SHEET_CLOSE_VELOCITY = 0.11;

const PHONE = '(max-width: 699.98px)';
const phoneQuery = typeof matchMedia === 'function' ? matchMedia(PHONE) : null;
const subscribePhone = (notify: () => void): (() => void) => {
  phoneQuery?.addEventListener('change', notify);
  return () => phoneQuery?.removeEventListener('change', notify);
};
const isPhone = (): boolean => phoneQuery?.matches ?? false;

export function ProvenanceToggle({view}: {view: ProvenanceView}) {
  return (
    <button type="button" className="provenance-toggle" aria-pressed={view.on} onClick={view.toggle}>
      Provenance <kbd aria-hidden="true">P</kbd>
    </button>
  );
}

export function EvidencePanel({evidence, state}: {evidence: Evidence; state: JobState}) {
  if (!evidence.view) return null;
  return <Inspector view={evidence.view} state={state} onClose={evidence.close} onSelect={evidence.select} />;
}

function Inspector({view, state, onClose, onSelect}: {
  view: EvidenceView;
  state: JobState;
  onClose: () => void;
  onSelect: (target: EvidenceTarget) => void;
}) {
  const phone = useSyncExternalStore(subscribePhone, isPhone, () => false);
  const ref = useRef<HTMLElement>(null);

  // It enters once, when it opens; moving to another target does not replay the entrance.
  useLayoutEffect(() => {
    if (!ref.current) return;
    if (phone) sheetIn(ref.current);
    else panelIn(ref.current);
  }, [phone]);

  const drag = useSheetDrag(ref, onClose);
  const producer = view.producer;
  const gaps = view.gaps;
  const place = placeName(state, view.target);

  return (
    <aside ref={ref} className="inspector" data-inspector data-presentation={phone ? 'sheet' : 'drawer'} data-evidence-kind={view.target.kind} aria-label="Evidence">
      {phone ? <div className="inspector-handle" data-handle aria-hidden="true" {...drag}><span /></div> : null}
      <header className="inspector-head" {...(phone ? drag : {})}>
        <p className="inspector-kind">{view.kindLabel}</p>
        <button type="button" className="inspector-close" aria-label="Close evidence" onClick={onClose}><CrossIcon /></button>
      </header>
      <div className="inspector-body">
        <h2 className="inspector-title">{view.title}</h2>
        {place !== null ? <p className="inspector-place" data-field="place">{place}</p> : null}
        {view.value !== null ? <p className="inspector-value" data-field="value">{view.value}</p> : null}
        {view.decision !== null ? <p className="inspector-decision" data-field="decision"><span>Decision</span> {view.decision}</p> : null}
        {view.reason !== null ? <p className="inspector-reason" data-field="reason"><span>Why</span> {view.reason}</p> : null}

        <dl className="inspector-facts">
          <div data-field="producer">
            <dt>Made by</dt>
            <dd>
              {producer ? (
                <>
                  <span className="pmark" data-p={producer.word} aria-hidden="true" />
                  <span className="inspector-word">{producer.word}</span>
                  {producer.by.model ? <span className="inspector-by">{producer.by.model}</span> : null}
                  {producer.by.purpose ? <span className="inspector-by">{producer.by.purpose}</span> : null}
                </>
              ) : <span className="inspector-missing">not in the state</span>}
            </dd>
          </div>
          <div data-field="criterion">
            <dt>Serves</dt>
            <dd>{view.criterion ? view.criterion.text : <span className="inspector-missing">the stream does not say</span>}</dd>
          </div>
        </dl>

        <section className="inspector-receipts" aria-label="Receipts" data-receipts={view.receipts.length}>
          <h3>{view.receipts.length} {view.receipts.length === 1 ? 'receipt' : 'receipts'}</h3>
          {view.receipts.length ? (
            <ol>
              {view.receipts.map((receipt, at) => <ReceiptItem key={at} receipt={receipt} view={view} state={state} />)}
            </ol>
          ) : null}
        </section>

        {view.alsoCitedBy.length ? (
          <section className="inspector-cited" aria-label="Also cited by" data-cited={view.alsoCitedBy.length}>
            <h3>Also cited by</h3>
            <ul>
              {view.alsoCitedBy.map((target) => <CitedBy key={JSON.stringify(target)} target={target} state={state} onSelect={onSelect} />)}
            </ul>
          </section>
        ) : null}

        {gaps.length ? (
          <ul className="inspector-gaps" aria-label="What the state does not carry">
            {gaps.map((gap, at) => <li key={at} data-about={gap.about}>{gap.text}</li>)}
          </ul>
        ) : null}
      </div>
    </aside>
  );
}

function ReceiptItem({receipt, view, state}: {receipt: Receipt; view: EvidenceView; state: JobState}) {
  const title = sourceTitle(state, receipt.sourceId);
  const marks = [receipt.field !== undefined ? view.fieldValues[receipt.field] : undefined, view.ownValue];
  return (
    <li className="receipt">
      <p className="receipt-source">
        {title !== null ? <span className="receipt-title">{title}</span> : null}
        <code>{receipt.sourceId}</code>
      </p>
      {receipt.recordId !== undefined || receipt.field !== undefined ? (
        <p className="receipt-place">
          {receipt.recordId !== undefined ? <code data-part="record">{receipt.recordId}</code> : null}
          {receipt.field !== undefined ? <code data-part="field">{receipt.field}</code> : null}
        </p>
      ) : null}
      {receipt.excerpt !== undefined ? (
        <p className="receipt-excerpt">
          {markExcerpt(receipt.excerpt, marks).map((part, at) => (part.marked ? <mark key={at}>{part.text}</mark> : part.text))}
        </p>
      ) : null}
    </li>
  );
}

function CitedBy({target, state, onSelect}: {target: EvidenceTarget; state: JobState; onSelect: (target: EvidenceTarget) => void}) {
  const other = listingOf(state, target);
  if (!other) return null;
  return (
    <li>
      <button type="button" onClick={() => onSelect(target)}>
        <span className="cited-kind">{other.kind}</span> {other.title}
        {other.value !== null ? <span className="cited-value">{other.value}</span> : null}
        {other.place !== null ? <span className="cited-place">{other.place}</span> : null}
      </button>
    </li>
  );
}

// The sheet follows the finger from its handle or header. One pointer drags it: a second touch is
// ignored while the first is down. Released past 110 px, or faster than 0.11 px/ms, it closes;
// otherwise it goes back.
function useSheetDrag(ref: {current: HTMLElement | null}, onClose: () => void) {
  const drag = useRef<{id: number; startY: number; lastY: number; lastT: number; velocity: number} | null>(null);

  const settle = (from: number): void => {
    const node = ref.current;
    if (!node) return;
    node.style.transform = '';
    if (from > 0 && !reducedMotion() && !still(node) && typeof node.animate === 'function') {
      node.animate([{transform: `translateY(${from}px)`}, {transform: 'none'}], {duration: 200, easing: EASE_OUT});
    }
  };

  return {
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      if (drag.current !== null) return;
      if (event.target instanceof Element && event.target.closest('button')) return;
      drag.current = {id: event.pointerId, startY: event.clientY, lastY: event.clientY, lastT: event.timeStamp, velocity: 0};
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: ReactPointerEvent<HTMLElement>) {
      const current = drag.current;
      if (!current || event.pointerId !== current.id) return;
      const dt = event.timeStamp - current.lastT;
      if (dt > 0) current.velocity = (event.clientY - current.lastY) / dt;
      current.lastY = event.clientY;
      current.lastT = event.timeStamp;
      if (ref.current) ref.current.style.transform = `translateY(${Math.max(0, event.clientY - current.startY)}px)`;
    },
    onPointerUp(event: ReactPointerEvent<HTMLElement>) {
      const current = drag.current;
      if (!current || event.pointerId !== current.id) return;
      drag.current = null;
      const distance = Math.max(0, event.clientY - current.startY);
      // A pause before letting go is not a flick: the speed counts only if it is recent.
      const flick = event.timeStamp - current.lastT <= 100 && current.velocity > SHEET_CLOSE_VELOCITY;
      if (distance >= SHEET_CLOSE_DISTANCE || (distance > 0 && flick)) onClose();
      else settle(distance);
    },
    onPointerCancel(event: ReactPointerEvent<HTMLElement>) {
      const current = drag.current;
      if (!current || event.pointerId !== current.id) return;
      drag.current = null;
      settle(Math.max(0, event.clientY - current.startY));
    },
  };
}
