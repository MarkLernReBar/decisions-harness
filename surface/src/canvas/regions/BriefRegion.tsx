// The brief region (ADR 0013): the facts a communication may state, each in words with the
// records it comes from. The canvas shows what the stream settled; it never settles a fact.
import type {JobState, RegionState} from '../../stream/store.ts';
import {factsForRegion} from '../../stream/store.ts';
import {RegionShell} from './RegionShell.tsx';
import {ReceiptList} from './Phase4Bits.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';

export function BriefRegion({region, job}: {region: RegionState; job: JobState}) {
  const facts = factsForRegion(job, region.spec.regionId);
  return (
    <RegionShell region={region}>
      <ul className="brief-facts" data-facts={facts.length}>
        {facts.map((entry) => (
          <li
            key={entry.fact.factId}
            className="brief-fact"
            data-fact={entry.fact.factId}
            {...evidenceAttributes({kind: 'fact', factId: entry.fact.factId}, 'Fact: ' + entry.fact.text, entry.by)}
          >
            <p className="brief-text">{entry.fact.text}</p>
            <ReceiptList receipts={entry.fact.receipts} />
          </li>
        ))}
      </ul>
      {facts.length === 0 ? <p className="region-notice">No facts have been settled in this region yet.</p> : null}
    </RegionShell>
  );
}
