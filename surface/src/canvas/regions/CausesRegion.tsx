// The ranked causes of an investigate stage: what happened, ranked, each carrying the
// sources that back it. Code decides the cause; the explanation beside it is the model's
// prose about that cause, so the by-line names each block's producer.
import {useLayoutEffect, useRef} from 'react';
import type {Producer} from '../../contracts/stream.ts';
import type {RegionState} from '../../stream/store.ts';
import {producerLabel} from '../labels.ts';
import {fadeIn} from '../motion.ts';
import {RegionShell} from './RegionShell.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';

export function CausesRegion({region}: {region: RegionState}) {
  return (
    <RegionShell region={region}>
      {region.causes.length ? (
        <ol className="causes">
          {region.causes.map((cause, index) => (
            <Cause key={cause.causeId} cause={cause} by={region.causeBy[cause.causeId]} rank={index + 1} regionId={region.spec.regionId} />
          ))}
        </ol>
      ) : (
        <p className="status">Reading the causes…</p>
      )}
    </RegionShell>
  );
}

function Cause({cause, by, rank, regionId}: {cause: RegionState['causes'][number]; by: Producer | undefined; rank: number; regionId: string}) {
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (ref.current) fadeIn(ref.current);
  }, []);
  return (
    <li ref={ref} className="cause" {...evidenceAttributes({kind: 'cause', regionId, causeId: cause.causeId}, 'Cause ' + rank + ': ' + cause.text, by)}>
      <p className="cause-text">
        <span className="cause-rank">{rank}</span> {cause.text}
        {cause.probability !== undefined ? <span className="cause-likelihood"> · {Math.round(cause.probability * 100)}%</span> : null}
      </p>
      {cause.receipts.length ? (
        <p className="cause-receipts">
          {cause.receipts.map((receipt, index) => (
            <span key={index} className="cause-receipt">
              {receipt.sourceId}
              {receipt.recordId ? ' · ' + receipt.recordId : ''}
            </span>
          ))}
        </p>
      ) : null}
    </li>
  );
}
