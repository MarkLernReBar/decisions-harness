// The definition region (ADR 0013): the rule as a person reads it — the subject, the typed
// fields, each class with its condition in words, the class that takes the rest, the situations
// the cases must cover, and the records the rule comes from. A definition set again shows its
// version and what changed. It draws the stream's values; it never classifies.
import type {JobState, RegionState} from '../../stream/store.ts';
import {definitionsForRegion} from '../../stream/store.ts';
import {enter, enterStaggered} from '../motion.ts';
import {useLayoutEffect, useRef} from 'react';
import type {DefinitionView} from '../../stream/store.ts';
import type {FieldWords} from '../condition-words.ts';
import {conditionWords} from '../condition-words.ts';
import {RegionShell} from './RegionShell.tsx';
import {ReceiptList} from './Phase4Bits.tsx';

const joinList = (items: readonly string[]): string => items.join(', ');

export function changeWords(change: NonNullable<DefinitionView['change']>): string {
  const parts: string[] = [];
  if (change.addedClasses.length) parts.push('classes added: ' + joinList(change.addedClasses));
  if (change.removedClasses.length) parts.push('classes removed: ' + joinList(change.removedClasses));
  if (change.addedFields.length) parts.push('fields added: ' + joinList(change.addedFields));
  if (change.removedFields.length) parts.push('fields removed: ' + joinList(change.removedFields));
  if (change.addedCovers.length) parts.push('situations added: ' + joinList(change.addedCovers));
  if (change.removedCovers.length) parts.push('situations removed: ' + joinList(change.removedCovers));
  if (!parts.length && (change.fields || change.classes || change.covers)) parts.push('its conditions changed');
  return parts.join(' · ');
}

export function DefinitionRegion({region, job}: {region: RegionState; job: JobState}) {
  const views = definitionsForRegion(job, region.spec.regionId);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current);
  }, []);
  return (
    <RegionShell region={region}>
      <div ref={ref} className="phase4-panes">
        {views.map((view) => <DefinitionPane key={view.definitionId} view={view} />)}
      </div>
    </RegionShell>
  );
}

function DefinitionPane({view}: {view: DefinitionView}) {
  const labelOf: FieldWords = (field) => view.fields.find((candidate) => candidate.field === field)?.label ?? field;
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enterStaggered(ref.current, 0);
  }, []);
  return (
    <article ref={ref} className="phase4-pane definition" data-definition={view.definitionId} data-version={view.version}>
      <p className="phase4-subject">{view.subject}</p>
      <p className="phase4-version" data-version={view.version} data-version-count={view.versionCount}>
        Version {view.version} of {view.versionCount}
        {view.versionCount > 1 ? ' · set again' : ' · the first version'}
      </p>
      {view.change ? (
        <p className="phase4-change" data-change={changeWords(view.change)}>Changed: {changeWords(view.change) || 'nothing the canvas can name'}</p>
      ) : null}
      <p className="phase4-k">Fields</p>
      <ul className="phase4-fields">
        {view.fields.map((field) => (
          <li key={field.field} className="phase4-field" data-field={field.field}>
            <span className="phase4-field-label">{field.label}</span>
            <span className="phase4-field-type">{field.type}{field.unit ? ' · ' + field.unit : ''}</span>
          </li>
        ))}
      </ul>
      <p className="phase4-k">Classes</p>
      <ol className="phase4-classes">
        {view.classes.map((rule) => (
          <li key={rule.classId} className="phase4-class" data-class={rule.classId}>
            <span className="phase4-class-label">{rule.label}</span>
            <span className="phase4-when">
              {rule.when ? conditionWords(rule.when, labelOf) : 'takes every case no other class takes'}
            </span>
          </li>
        ))}
      </ol>
      {view.covers.length ? (
        <>
          <p className="phase4-k">Situations the cases must cover</p>
          <ul className="phase4-covers">
            {view.covers.map((situation) => (
              <li key={situation.name} className="phase4-cover" data-cover={situation.name}>
                <span className="phase4-cover-name">{situation.name}</span>
                <span className="phase4-when">{conditionWords(situation.when, labelOf)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="phase4-k">Where the rule comes from</p>
      <ReceiptList receipts={view.receipts} />
    </article>
  );
}
