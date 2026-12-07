// The job's named end state: done against its criteria, or stopped, failed or refused
// with the reason. It sits at the end of the flow, after the last block the stream added.
import {useLayoutEffect, useRef} from 'react';
import type {JobState} from '../../stream/store.ts';
import {fadeIn} from '../motion.ts';

export function OutcomeLine({job}: {job: JobState}) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (ref.current) fadeIn(ref.current);
  }, []);
  const ended = job.ended!;
  const tone = ended.outcome;
  const text = ended.outcome === 'done'
    ? `Done. All ${job.criteria.length} criteria are met.`
    : ended.reason ?? ended.outcome;
  return (
    <p ref={ref} className="outcome" data-tone={tone}>{text}</p>
  );
}
