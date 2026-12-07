// The teaching-check region (ADR 0013): each case with the class the definition gives it, the
// colleague's answer and where it came from, and whether the case was unseen. A failed check says
// plainly that it stands until the rule or its examples change. The canvas shows the classes and
// answers the stream states; it never judges them.
import {useLayoutEffect, useRef} from 'react';
import type {JobState, RegionState, TeachingView} from '../../stream/store.ts';
import {definitionView, teachingsForRegion} from '../../stream/store.ts';
import {enterStaggered} from '../motion.ts';
import {teachingHeadline} from '../labels.ts';
import {RegionShell} from './RegionShell.tsx';
import {FactsByField, ReceiptList} from './Phase4Bits.tsx';
import type {FieldSpec} from '../../contracts/stream.ts';

export function TeachingCheckRegion({region, job}: {region: RegionState; job: JobState}) {
  const views = teachingsForRegion(job, region.spec.regionId);
  return (
    <RegionShell region={region}>
      <div className="phase4-panes">
        {views.map((view, index) => (
          <TeachingPane
            key={view.teaching.op.regionId + ':' + index}
            view={view}
            fields={definitionView(job, view.definitionId)?.fields ?? []}
          />
        ))}
      </div>
    </RegionShell>
  );
}

function TeachingPane({view, fields}: {view: TeachingView; fields: ReadonlyArray<FieldSpec>}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enterStaggered(ref.current, 0);
  }, []);
  const passed = view.verdict === 'passes';
  const passage = passed
    ? 'Every case was unseen and answered as the definition does.'
    : view.stale
      ? 'Made before the examples were revised: this check no longer reads what a colleague is taught.'
      : view.stands
        ? 'This check stands until the rule or its examples change.'
        : view.superseded
          ? 'The definition was set again after this check; a fresh check is needed.'
          : 'The rule changed after this check; a fresh check is needed.';
  return (
    <article
      ref={ref}
      className="phase4-pane teaching"
      data-teaching-check={view.definitionId}
      data-version={view.definitionVersion}
      data-result={passed ? 'pass' : 'fail'}
      data-verdict={view.verdict}
      data-answers-right={view.answersRight ? 'true' : 'false'}
      data-all-unseen={view.allUnseen ? 'true' : 'false'}
      data-stands={view.stands ? 'true' : 'false'}
      data-stale={view.stale ? 'true' : 'false'}
      data-superseded={view.superseded ? 'true' : 'false'}
    >
      <p className="phase4-subject">{view.definitionId} · version {view.definitionVersion}{view.isLatest ? ' (latest)' : ''}</p>
      <p className="teaching-result" data-tone={passed ? 'pass' : 'fail'}>{teachingHeadline(view)}</p>
      {view.stale ? <p className="teaching-stale" data-stale="true">Made before the examples were revised · kept for the record</p> : null}
      <p className="teaching-passage">{passage}</p>
      <ol className="teaching-cases">
        {view.cases.map((entry, index) => (
          <li key={entry.caseId + ':' + index} className="teaching-case" data-case={entry.caseId} data-unseen={entry.unseen ? 'true' : 'false'} data-correct={entry.correct ? 'true' : 'false'}>
            <p className="teaching-case-head">
              <span className="case-name">{entry.label}</span>
              <span className="teaching-class" data-class={entry.classId}>definition: {entry.classId}</span>
              <span className="teaching-answer" data-answer={entry.answerClassId}>answer: {entry.answerClassId}</span>
              <span className="teaching-actor">{entry.answeredBy ?? (entry.requestId ? 'the operator, at request ' + entry.requestId : 'from the records')}</span>
              <span className="teaching-unseen">{entry.unseen ? 'unseen' : 'seen among the examples'}</span>
            </p>
            <FactsByField facts={entry.facts} fields={fields} />
            {entry.receipts.length ? <ReceiptList receipts={entry.receipts} /> : null}
            {entry.finding ? <p className="teaching-finding">{entry.finding}</p> : null}
          </li>
        ))}
      </ol>
    </article>
  );
}
