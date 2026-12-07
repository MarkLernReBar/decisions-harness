// The draft region (ADR 0013): the title, the audience and the sentences, each with the facts it
// cites (opened to their words and records); every version, with the sentences a later version
// rewrote or left out; a variant beside the draft it varies, with the difference named; and the
// claims check of the latest version, sentence by sentence. A draft is prepared, never sent, and
// there is no send control here.
import {useLayoutEffect, useRef} from 'react';
import type {DraftView, JobState, RegionState} from '../../stream/store.ts';
import {draftsForRegion, factById} from '../../stream/store.ts';
import {enterStaggered} from '../motion.ts';
import {claimResultWords} from '../labels.ts';
import {RegionShell} from './RegionShell.tsx';
import {ReceiptList} from './Phase4Bits.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';

export function DraftRegion({region, job}: {region: RegionState; job: JobState}) {
  const views = draftsForRegion(job, region.spec.regionId);
  return (
    <RegionShell region={region}>
      <p className="not-sent" data-not-sent="true">Prepared, not sent.</p>
      <div className="phase4-panes">
        {views.map((view) => (
          <DraftPane key={view.draftId} view={view} job={job} regionId={region.spec.regionId} base={view.variantOf ? views.find((candidate) => candidate.draftId === view.variantOf) ?? null : null} />
        ))}
      </div>
    </RegionShell>
  );
}

function DraftPane({view, job, base, regionId}: {view: DraftView; job: JobState; base: DraftView | null; regionId: string}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enterStaggered(ref.current, 0);
  }, []);
  const latest = view.latest.op;
  const claims = view.claims;
  const claimsByIndex = new Map<number, boolean>((claims?.op.sentences ?? []).map((sentence) => [sentence.index, sentence.supported]));
  const difference = base ? differenceWords(base.latest.op, latest) : '';
  return (
    <article
      ref={ref}
      className="phase4-pane draft"
      data-draft={view.draftId}
      data-version={view.latest.version}
      data-variant-of={view.variantOf ?? ''}
      data-claims={claims ? 'checked' : 'none'}
    >
      <p className="draft-title" data-title={latest.title}>{latest.title}</p>
      <p className="draft-audience" data-audience={latest.audience.join(', ')}>For {latest.audience.join(', ')}</p>
      {base ? <p className="draft-varies" data-difference={difference}>Varies {base.latest.op.title}: {difference}</p> : null}
      <p className="phase4-k">Versions</p>
      <ol className="draft-versions">
        {view.versions.map((version) => (
          <li key={version.version} className="draft-version" data-version={version.version}>
            <p className="draft-version-head">
              Version {version.version}{version.version === view.latest.version ? ' · the latest' : ''}
            </p>
            <ol className="draft-sentences">
              {version.op.sentences.map((sentence, index) => {
                const change = view.changes.find((candidate) => candidate.version > version.version && candidate.index === index);
                return (
                  <li key={index} className="draft-sentence" data-sentence-index={index} data-change={change ? change.kind : ''}>
                    <p className="draft-sentence-text">{sentence.text}</p>
                    <p className="draft-cites">
                      {sentence.cites.length
                        ? sentence.cites.map((factId) => (
                          <FactCite key={factId} factId={factId} job={job} />
                        ))
                        : <span className="draft-uncited">cites no fact</span>}
                    </p>
                    {change ? <p className="draft-change-note">{change.kind === 'left-out' ? 'Left out of version ' + change.version : 'Rewritten in version ' + change.version}</p> : null}
                  </li>
                );
              })}
            </ol>
          </li>
        ))}
      </ol>
      <p className="phase4-k">Claims check of version {view.latest.version}</p>
      {claims ? (
        <ol className="claims-list" data-claims-count={claims.op.sentences.length}>
          {latest.sentences.map((sentence, index) => (
            <li
              key={index}
              className="claim"
              data-sentence-index={index}
              data-supported={claimsByIndex.has(index) ? (claimsByIndex.get(index) ? 'true' : 'false') : 'unchecked'}
              // A sentence the claims check did not reach has no verdict to inspect.
              {...(claimsByIndex.has(index)
                ? evidenceAttributes({kind: 'claim', regionId, draftId: view.draftId, index}, 'Sentence ' + (index + 1) + ', ' + (claimsByIndex.get(index) ? 'supported' : 'not supported') + ': ' + sentence.text, claims!.by)
                : {})}
            >
              <span className="claim-text">{sentence.text}</span>
              <span className="claim-result">{claimResultWords(claimsByIndex.get(index))}</span>
            </li>
          ))}
        </ol>
      ) : <p className="region-notice">No claims check of the latest version has arrived yet.</p>}
      <p className="not-sent" data-not-sent="true">Prepared, not sent. Sending needs its own authorization.</p>
    </article>
  );
}

function FactCite({factId, job}: {factId: string; job: JobState}) {
  const entry = factById(job, factId);
  return (
    <details className="cited-fact" data-fact={factId}>
      <summary>{entry ? entry.fact.text : 'fact ' + factId}</summary>
      {entry ? <ReceiptList receipts={entry.fact.receipts} /> : <p className="region-notice">No fact {factId} was settled.</p>}
    </details>
  );
}

// The one difference between a variant and the draft it varies: the title, the audience and the
// sentences that differ or were added or left out. It compares the stream's own values.
function differenceWords(base: {title: string; audience: ReadonlyArray<string>; sentences: ReadonlyArray<{text: string}>}, variant: {title: string; audience: ReadonlyArray<string>; sentences: ReadonlyArray<{text: string}>}): string {
  const parts: string[] = [];
  if (base.title !== variant.title) parts.push('the title is rewritten');
  if (base.audience.join(', ') !== variant.audience.join(', ')) parts.push('the audience changes');
  const count = Math.max(base.sentences.length, variant.sentences.length);
  for (let index = 0; index < count; index += 1) {
    const before = base.sentences[index]?.text;
    const after = variant.sentences[index]?.text;
    if (before === after) continue;
    if (before === undefined) parts.push('sentence ' + index + ' is added');
    else if (after === undefined) parts.push('sentence ' + index + ' is left out');
    else parts.push('sentence ' + index + ' is rewritten');
  }
  return parts.length ? parts.join('; ') : 'no sentence differs';
}
