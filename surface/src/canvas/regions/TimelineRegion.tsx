// The timeline: the named subjects carried in from the ledger, events placed one at a
// time over their reserved skeletons, and the first-divergence marker.
import {useLayoutEffect, useRef} from 'react';
import type {Producer, TimelineEvent} from '../../contracts/stream.ts';
import type {RegionState, StageState} from '../../stream/store.ts';
import {carry, enter, slideIn} from '../motion.ts';
import {RegionShell} from './RegionShell.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';

export function TimelineRegion({region, stageState}: {region: RegionState; stageState: StageState | undefined}) {
  const spec = region.spec;
  const expected = spec.kind === 'timeline' ? spec.extent?.items ?? null : null;
  const count = Math.max(expected ?? 0, region.events.length);

  const subjectsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The names are carried from their ledger rows: each chip is already in its new
    // place, the animation only covers the distance from the row it came from.
    if (!subjectsRef.current) return;
    for (const chip of subjectsRef.current.querySelectorAll<HTMLElement>('.subject')) {
      const key = chip.getAttribute('data-subject') ?? '';
      const source = document.querySelector(`[data-region-kind="ledger"] [data-row-key="${CSS.escape(key)}"] .name`);
      carry(chip, source?.getBoundingClientRect());
    }
    // Only when the subjects first arrive; later producers touching the region do not
    // replay the carry.
  }, [region.spec.regionId]);

  const stageStatus = stageState?.statusText ?? 'Reading the sources';
  const status = stageState?.outcome === 'complete' && expected !== null
    ? `Read ${region.events.length} of ${expected} events`
    : `${stageStatus} · ${region.events.length} of ${count} events`;

  return (
    <RegionShell region={region}>
      <div ref={subjectsRef} className="subjects">
        {spec.kind === 'timeline'
          ? spec.subjects.map((subject) => (
            <span key={subject} className="subject" data-subject={subject}>{subject}</span>
          ))
          : null}
      </div>
      <p className="status">{status}</p>
      <ol className="timeline">
        {Array.from({length: count}, (_, index) => {
          const event = index < region.events.length ? region.events[index] ?? null : null;
          return <TimelineRow key={event?.eventId ?? index} event={event} by={event ? region.eventBy[event.eventId] : undefined} divergence={region.divergence} regionId={region.spec.regionId} />;
        })}
      </ol>
    </RegionShell>
  );
}

function TimelineRow({event, by, divergence, regionId}: {event: TimelineEvent | null; by: Producer | undefined; divergence: RegionState['divergence']; regionId: string}) {
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (!event) return;
    if (ref.current) slideIn(ref.current);
  }, [event]);

  if (!event) {
    return (
      <li ref={ref} className="event" data-empty="true">
        <div className="event-meta" />
        <div className="event-text" />
      </li>
    );
  }

  const marked = divergence?.eventId === event.eventId;
  return (
    <li
      ref={ref}
      className="event"
      id={`event-${event.eventId}`}
      data-event-id={event.eventId}
      data-divergence={marked ? 'true' : 'false'}
      {...evidenceAttributes({kind: 'event', regionId, eventId: event.eventId}, event.when + ', ' + event.source + (marked ? ', first divergence' : ''), by)}
    >
      <div className="event-meta">{event.when} · {event.source}</div>
      <div className="event-text">{event.text}</div>
      {marked ? <DivergenceNote note={divergence!.note} /> : null}
    </li>
  );
}

function DivergenceNote({note}: {note: string}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current, 4, 220);
  }, []);
  return <div ref={ref} className="divergence">First divergence: {note}</div>;
}
