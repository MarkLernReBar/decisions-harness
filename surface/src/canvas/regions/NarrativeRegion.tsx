// The narrative: generated prose written word by word on its own tinted ground, labelled
// with the model that wrote it. Only generated prose arrives word by word.
//
// Citations: a delta's cites name the events or rows the prose rests on, but a link is
// drawn only when the id itself appears in the text — the prose may not claim a count its
// own words do not support, so no "sources cited" byline.
import {useLayoutEffect, useRef} from 'react';
import type {NarrativeFieldState, RegionState} from '../../stream/store.ts';
import {enter} from '../motion.ts';
import {RegionShell} from './RegionShell.tsx';

// Splits the prose so a cited id that appears verbatim becomes a link to what it names;
// every other word is plain text.
function proseParts(text: string, cited: ReadonlySet<string>, targetOf: (id: string) => string | null): Array<string | {id: string; href: string}> {
  const parts: Array<string | {id: string; href: string}> = [];
  const pattern = /[A-Za-z0-9][A-Za-z0-9._:-]*/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const id = match[0];
    if (!cited.has(id)) continue;
    const href = targetOf(id);
    if (href === null) continue;
    if (match.index! > last) parts.push(text.slice(last, match.index));
    parts.push({id, href});
    last = match.index! + id.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function NarrativeRegion({region, targetOf}: {region: RegionState; targetOf: (id: string) => string | null}) {
  return (
    <RegionShell region={region}>
      {region.narrative.map((field) => (
        <NarrativeBlock key={field.field} region={region} field={field} targetOf={targetOf} />
      ))}
    </RegionShell>
  );
}

function NarrativeBlock({region, field, targetOf}: {
  region: RegionState;
  field: NarrativeFieldState;
  targetOf: (id: string) => string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current, 6, 240);
  }, []);
  // The region's head already names it and the model that wrote it, so a single field shows
  // only what the head does not.
  const several = region.narrative.length > 1;
  const label = several ? field.field.charAt(0).toUpperCase() + field.field.slice(1) : null;
  const byline = several && field.model ? 'written · ' + field.model : null;
  const cited = new Set(field.cites);
  const parts = proseParts(field.text, cited, targetOf);
  return (
    <div ref={ref} className="written" data-field={field.field}>
      {label || byline ? (
        <div className="written-head">
          {label ? <span className="k">{label}</span> : null}
          {byline ? <span className="by">{byline}</span> : null}
        </div>
      ) : null}
      <p>
        {parts.map((part, index) =>
          typeof part === 'string'
            ? <span key={index}>{part}</span>
            : <a key={index} href={part.href} className="prose-cite" data-cite={part.id}>{part.id}</a>,
        )}
        {!field.done && <span className="caret" aria-hidden="true" />}
      </p>
    </div>
  );
}
