// A hand-off: a result made ready for the people the job names. The harness prepares and
// never sends, so the block says so plainly.
import {useLayoutEffect, useRef} from 'react';
import type {HandoffPreparedOp} from '../../stream/store.ts';
import {producerLabel} from '../labels.ts';
import {enter} from '../motion.ts';

export const joinRecipients = (recipients: readonly string[]): string => {
  if (recipients.length <= 1) return recipients[0] ?? '';
  if (recipients.length === 2) return `${recipients[0]} and ${recipients[1]}`;
  return `${recipients.slice(0, -1).join(', ')} and ${recipients.at(-1)}`;
};

export function HandoffBlock({handoff, stageTitle, regionTitle, writeSet}: {handoff: HandoffPreparedOp; stageTitle: string | null; regionTitle: string | null; writeSet: {gateId: string; writes: number} | null}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current, 4, 220);
  }, []);
  // What it hands over, in words: the outcomes it selects with their record count, the
  // stage's write set whole, the whole named region, or the reason there is nothing.
  const detail = writeSet !== null && handoff.regionId !== undefined
    ? (
      <span>
        the write set previewed at gate {writeSet.gateId} · {writeSet.writes} {writeSet.writes === 1 ? 'write' : 'writes'} ·{' '}
        <a href={`#region-${handoff.regionId}`}>{regionTitle ?? 'the write set'}</a>
      </span>
    )
    : handoff.keys !== undefined && handoff.regionId !== undefined
    ? (
      <>
        {handoff.outcomes?.length ? (
          <span className="handoff-outcomes">
            {handoff.outcomes.map((outcome, index) => (
              <span key={outcome}>
                {index > 0 ? ', ' : ''}
                {outcome}
              </span>
            ))}
          </span>
        ) : null}
        {' · '}
        <a href={`#region-${handoff.regionId}`}>
          {handoff.keys.length} {handoff.keys.length === 1 ? 'record' : 'records'}
        </a>
      </>
    )
    : handoff.emptyBecause !== undefined
      ? <span>{handoff.emptyBecause}</span>
      : regionTitle !== null ? <span>the whole region: {regionTitle}</span> : null;
  return (
    <section ref={ref} className="card handoff" data-handoff={handoff.handoffId}>
      <div className="handoff-head">
        <p className="handoff-title">Prepared for {joinRecipients(handoff.recipients)}</p>
        <span className="stage-ref">{stageTitle ? 'in ' + stageTitle : null}</span>
        <span className="by">{producerLabel(handoff.by)}</span>
      </div>
      <p className="handoff-summary">{handoff.summary}</p>
      {detail !== null ? <p className="handoff-detail">{detail}</p> : null}
      <p className="handoff-note">Not sent</p>
    </section>
  );
}
