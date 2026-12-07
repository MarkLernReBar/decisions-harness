// The values a job recorded (fields.recorded): in the stage they were recorded in, one block per
// record set, with the criterion it settles, the field and its value, the records each value
// comes from, and who gave it. The canvas shows what the stream carries; it never records a value.
import {useLayoutEffect, useRef} from 'react';
import type {RecordedView} from '../../stream/store.ts';
import {recordedWho} from '../labels.ts';
import {fadeIn} from '../motion.ts';
import {ReceiptList} from './Phase4Bits.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';

export function RecordedBlock({view}: {view: RecordedView}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) fadeIn(ref.current);
  }, []);
  return (
    <section
      ref={ref}
      className="card recorded"
      data-recorded={view.index}
      data-recorded-stage={view.stageId}
      data-subject={view.subject}
      data-criterion={view.criterionId ?? ''}
      data-by={view.by.kind}
    >
      <p className="k">Recorded · {view.subject}</p>
      <p className="recorded-meta">
        <span className="recorded-who">{recordedWho(view.by)}</span>
        {view.stageTitle ? <span className="recorded-stage"> · {view.stageTitle}</span> : null}
        {view.criterionText ? <span className="recorded-criterion"> · settles: {view.criterionText}</span> : null}
      </p>
      <dl className="recorded-values">
        {view.values.map((value) => (
          <div
            key={value.field}
            className="recorded-value"
            data-field={value.field}
            {...evidenceAttributes({kind: 'recorded', index: view.index, field: value.field}, view.subject + ', ' + value.field + ': ' + value.value, view.by)}
          >
            <dt>{value.field}</dt>
            <dd>
              <span className="recorded-text">{value.value}</span>
              <ReceiptList receipts={value.receipts} />
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
