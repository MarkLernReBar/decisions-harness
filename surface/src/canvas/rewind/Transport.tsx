// Rewind (ADR 0019): the run as a strip of steps, each in the hue of who made it, with the
// stages, the questions, the answers, the checks and the end marked above it. Drag or click the
// strip, or use the keys on it, to show the run as it stood after any step; Now returns to the
// run as it is. The strip moves nothing by itself: no motion, no timers.
import {useMemo, useRef, useState, type KeyboardEvent, type PointerEvent} from 'react';
import type {RunStep} from '../../stream/store.ts';
import {provenanceOf, PROVENANCE_MEANING} from '../provenance.ts';
import {beforeOf, captionOf, fractionOf, markerAfter, markerBefore, markersOf, positionAt, segmentsOf} from './rewind.ts';
import './rewind.css';

// A pointer this close to a mark (in px) lands on the mark's step.
const SNAP_PX = 6;

interface Point {
  position: number;
  x: number;
  width: number;
}

export function Transport({steps, at, live, waiting, onSeek}: {
  steps: readonly RunStep[];
  // The position shown; null follows the run as it is.
  at: number | null;
  // Steps are still arriving: a live run, or a replay that has not ended.
  live: boolean;
  // The run as it is now waits for the person (a gate or a request): Now says so while rewound.
  waiting: boolean;
  onSeek: (position: number | null) => void;
}) {
  const count = steps.length;
  const position = at === null ? count : Math.max(1, Math.min(at, count));
  const rewound = position < count;
  const segments = useMemo(() => segmentsOf(steps), [steps]);
  const markers = useMemo(() => markersOf(steps), [steps]);
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [peek, setPeek] = useState<Point | null>(null);

  const step = steps[position - 1];
  if (!step) return null;
  const caption = captionOf(step, beforeOf(steps, position - 1));
  const word = provenanceOf(step.op.by);

  const seek = (next: number): void => onSeek(next >= count ? null : Math.max(1, next));

  const pointAt = (event: PointerEvent<HTMLDivElement>): Point => {
    const rect = trackRef.current!.getBoundingClientRect();
    const x = event.clientX - rect.left;
    // The nearest mark within SNAP_PX, when one is.
    let near: (typeof markers)[number] | null = null;
    let nearest = SNAP_PX;
    for (const marker of markers) {
      const distance = Math.abs(fractionOf(marker.at, count) * rect.width - x);
      if (distance <= nearest) {
        near = marker;
        nearest = distance;
      }
    }
    return {position: near ? near.at : positionAt(x / rect.width, count), x, width: rect.width};
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || dragging) return; // one pointer drags; a second touch is ignored
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({preventScroll: true});
    setDragging(true);
    setPeek(null);
    seek(pointAt(event).position);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const point = pointAt(event);
    if (dragging) {
      if (point.position !== position) seek(point.position);
    } else if (event.pointerType === 'mouse') {
      setPeek(point);
    }
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
  };

  // The slider's keys (WAI-ARIA): arrows step, Shift + arrow goes to the mark before or after,
  // Page keys move a tenth of the run, Home goes to the first step and End to now.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const page = Math.max(1, Math.round(count / 10));
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        next = event.shiftKey ? (markerBefore(markers, position)?.at ?? 1) : position - 1;
        break;
      case 'ArrowRight':
      case 'ArrowUp':
        next = event.shiftKey ? (markerAfter(markers, position)?.at ?? count) : position + 1;
        break;
      case 'PageDown':
        next = position - page;
        break;
      case 'PageUp':
        next = position + page;
        break;
      case 'Home':
        next = 1;
        break;
      case 'End':
        next = count;
        break;
      default:
        return;
    }
    event.preventDefault();
    seek(Math.min(count, Math.max(1, next)));
  };

  const peekStep = peek ? steps[peek.position - 1] : undefined;
  const peekWord = peekStep ? provenanceOf(peekStep.op.by) : null;
  const percent = (value: number): string => (value * 100).toFixed(3) + '%';

  return (
    <div className="transport" data-rewound={rewound ? 'true' : 'false'} data-dragging={dragging ? 'true' : undefined}>
      <div
        ref={trackRef}
        className="transport-track"
        role="slider"
        tabIndex={0}
        aria-label="Rewind the run"
        aria-valuemin={1}
        aria-valuemax={count}
        aria-valuenow={position}
        aria-valuetext={'Step ' + position + ' of ' + count + (rewound ? '' : ', now') + ': ' + caption}
        aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Home End"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={() => setPeek(null)}
        onKeyDown={onKeyDown}
      >
        <span className="transport-marks" aria-hidden="true">
          {markers.map((marker) => (
            <span
              key={marker.at + marker.kind}
              className="tmark"
              data-kind={marker.kind}
              data-p={marker.word}
              data-past={marker.at <= position ? 'true' : 'false'}
              style={{left: percent(fractionOf(marker.at, count))}}
            >
              {marker.kind === 'stage' ? marker.stage : null}
            </span>
          ))}
        </span>
        <span className="transport-strip" aria-hidden="true">
          <svg viewBox={'0 0 ' + count + ' 1'} preserveAspectRatio="none" focusable="false">
            {segments.map((segment) => (
              <rect key={segment.from} x={segment.from - 1} y={0} width={segment.to - segment.from + 1} height={1} data-p={segment.word} />
            ))}
            {rewound ? <rect className="transport-ahead" x={position} y={0} width={count - position} height={1} /> : null}
          </svg>
        </span>
        <span className="transport-head" aria-hidden="true" style={{left: percent(fractionOf(position, count))}} />
        {peek && !dragging ? <span className="transport-ghost" aria-hidden="true" style={{left: percent(fractionOf(peek.position, count))}} /> : null}
      </div>
      <span className="transport-now">
        {rewound ? (
          <button
            type="button"
            className="transport-back"
            data-waiting={waiting ? 'true' : undefined}
            aria-label={waiting ? 'Now: the run is waiting for you' : undefined}
            title={waiting ? 'The run is waiting for you' : undefined}
            onClick={() => {
              // The button leaves with the past; the strip keeps the focus the person was using.
              trackRef.current?.focus({preventScroll: true});
              onSeek(null);
            }}
          >
            {waiting ? (
              <span className="pmark" data-p="you" aria-hidden="true" />
            ) : (
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M3.5 8h8.5M8.5 4.5 12 8l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
            Now
          </button>
        ) : live ? (
          <span className="transport-live"><span className="transport-live-dot" aria-hidden="true" />Live</span>
        ) : null}
      </span>
      {peekStep && peekWord && !dragging ? (
        <p className="transport-caption" data-peek="true" aria-hidden="true">
          <span className="transport-step">Step {peek!.position} of {count}</span>
          <span className="transport-by">
            <span className="pmark" data-p={peekWord} />
            {peekWord}
          </span>
          <span className="transport-text">{captionOf(peekStep, beforeOf(steps, peek!.position - 1))}</span>
        </p>
      ) : (
        <p className="transport-caption" title={caption}>
          <span className="transport-step">
            {rewound ? 'Step ' + position + ' of ' + count : (live ? 'Now · step ' : 'End · step ') + count}
          </span>
          <span className="transport-by" title={PROVENANCE_MEANING[word]}>
            <span className="pmark" data-p={word} aria-hidden="true" />
            {word}
          </span>
          <span className="transport-text">{caption}</span>
        </p>
      )}
    </div>
  );
}
