// The proof sheet (ADR 0018): what was asked, what is now true and how we know, who decided what,
// what was written and read back, what was prepared and not sent, and on a stop, what was kept.
// The content is proofOf(job); this file only draws it. Class names are proof-* so the browser
// checks that count `.outcome`, `.criterion`, `.handoff`, `.write` and the rest are not affected.
import {useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import type {Provenance} from '../provenance.ts';
import {PROVENANCES} from '../provenance.ts';
import {enter, enterStaggered, reducedMotion, still} from '../motion.ts';
import {RollingNumber} from '../regions/RollingNumber.tsx';
import {
  outcomeWord, proofMarkdown, proofOf, readbackWords, receiptId, scalarText, stageEndWords,
  type EndedJob, type ProofCriterion, type ProofStage, type ProofView,
} from './proof.ts';
import './proof.css';

type CopyState = {kind: 'idle'} | {kind: 'copied'} | {kind: 'failed'; reason: string};

const STAGGER_MS = 60;

function Mark({word}: {word: Provenance}) {
  return <span className="pmark" data-p={word} aria-hidden="true" />;
}

function StatusGlyph({status}: {status: ProofCriterion['status']}) {
  return (
    <span className="proof-mark" data-status={status} aria-hidden="true">
      {status === 'met' ? (
        <svg viewBox="0 0 16 16" width="14" height="14"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      ) : status === 'not-met' ? (
        <svg viewBox="0 0 16 16" width="14" height="14"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
      ) : null}
    </span>
  );
}

const STATUS_WORDS: Record<ProofCriterion['status'], string> = {met: 'Met', 'not-met': 'Checked, not met', 'not-reached': 'Not reached'};

function CriterionRow({criterion}: {criterion: ProofCriterion}) {
  return (
    <li className="proof-check" data-status={criterion.status} data-proof-criterion={criterion.id}>
      <StatusGlyph status={criterion.status} />
      <div className="proof-check-body">
        <p className="proof-check-text">{criterion.text}</p>
        <p className="proof-meta">
          <span className="proof-status-word" data-status={criterion.status}>{STATUS_WORDS[criterion.status]}</span>
          {criterion.checkedBy ? (
            <span className="proof-by">
              <Mark word={criterion.checkedBy} /> checked by {criterion.checkedBy}
            </span>
          ) : null}
          {criterion.basis ? <span className="proof-basis">{criterion.basis === 'partner' ? 'stated by the partner' : 'required by the job shape'}</span> : null}
        </p>
        {criterion.evidence !== null && criterion.evidence.length > 0 ? (
          <ul className="proof-chips" aria-label={'Evidence for ' + criterion.id}>
            {criterion.evidence.map((receipt, index) => (
              <li key={index} className="proof-chip" title={[receipt.field, receipt.excerpt].filter(Boolean).join(': ') || undefined}>{receiptId(receipt)}</li>
            ))}
          </ul>
        ) : criterion.evidence !== null && criterion.status !== 'not-reached' ? (
          <p className="proof-note">No evidence receipts came with this check.</p>
        ) : null}
        {criterion.note ? <p className="proof-note">{criterion.note}</p> : null}
      </div>
    </li>
  );
}

function StageRow({stage}: {stage: ProofStage}) {
  return (
    <li className="proof-stage" data-end={stage.end}>
      <span className="proof-stage-title">{stage.title}</span>
      <span className="proof-stage-meta">{stage.shape} · {stage.end === 'not-reached' ? 'Not reached' : stageEndWords(stage.end)}</span>
    </li>
  );
}

function Block({name, label, children}: {name: string; label: string; children: ReactNode}) {
  return (
    <div className="proof-block" data-proof-block={name}>
      <h3 className="proof-label">{label}</h3>
      {children}
    </div>
  );
}

export function ProofSheet({job}: {job: EndedJob}) {
  const view: ProofView = useMemo(() => proofOf(job), [job]);
  const ref = useRef<HTMLElement>(null);
  const copiedRef = useRef<HTMLSpanElement>(null);
  const [copy, setCopy] = useState<CopyState>({kind: 'idle'});

  // The sheet enters once, and its blocks follow it in order, 60 ms apart (ADR 0008).
  useLayoutEffect(() => {
    const sheet = ref.current;
    if (!sheet) return;
    enter(sheet);
    sheet.querySelectorAll('[data-proof-block]').forEach((block, index) => enterStaggered(block, (index + 1) * STAGGER_MS));
  }, []);

  const copyNow = async (): Promise<void> => {
    try {
      if (!navigator.clipboard) throw new Error('this browser gives the page no clipboard');
      await navigator.clipboard.writeText(proofMarkdown(view));
      setCopy({kind: 'copied'});
    } catch (error) {
      setCopy({kind: 'failed', reason: error instanceof Error ? error.message : String(error)});
    }
  };

  // "Copied" stays 1.5 s, then fades out over 150 ms: one WAAPI fade started by the copy, with the
  // delay holding the label at full opacity. Under reduced motion, and while the page shows an
  // earlier step (data-still, ADR 0019), nothing is scheduled; the label stays until the button
  // loses focus.
  useEffect(() => {
    const label = copiedRef.current;
    if (copy.kind !== 'copied' || !label || reducedMotion() || still(label) || typeof label.animate !== 'function') return;
    const fade = label.animate([{opacity: 1}, {opacity: 0}], {delay: 1500, duration: 150, easing: 'linear', fill: 'both'});
    fade.onfinish = () => setCopy({kind: 'idle'});
    return () => fade.cancel();
  }, [copy]);

  const stopped = view.outcome !== 'done';
  const stop = view.stop;
  const total = view.items.length;
  const segments = PROVENANCES.map((word) => ({key: word, count: view.producerCounts[word]})).filter((segment) => segment.count > 0);

  return (
    <section
      ref={ref}
      className="proof"
      data-proof=""
      data-proof-outcome={view.outcome}
      data-proof-met={view.met}
      data-proof-total={view.total}
      aria-label="Proof sheet"
    >
      <header className="proof-head">
        <h2 className="proof-headline">
          {stopped ? <span className="proof-headline-word">{outcomeWord(view.outcome)} · </span> : null}
          <RollingNumber value={view.met} className="proof-num" /> of <RollingNumber value={view.total} className="proof-num" /> criteria met
        </h2>
        {view.reason ? <p className="proof-reason">{view.reason}</p> : null}
        {view.asked ? <p className="proof-asked"><span className="proof-asked-label">Asked</span> {view.asked}</p> : null}
        <div className="proof-actions">
          <button type="button" className="proof-copy" data-proof-copy="" onClick={() => void copyNow()} onBlur={() => setCopy((current) => (current.kind === 'copied' ? {kind: 'idle'} : current))}>Copy as Markdown</button>
          <span className="proof-copy-status" role="status" aria-live="polite">
            {copy.kind === 'copied' ? <span ref={copiedRef} className="proof-copied">Copied</span> : null}
          </span>
        </div>
        {copy.kind === 'failed' ? <p className="proof-copy-error" role="alert">Copy failed: {copy.reason}</p> : null}
      </header>

      <Block name="who" label={`Who made it · ${total} ${total === 1 ? 'item' : 'items'}`}>
        {total === 0 ? <p className="proof-note">The job made no values to attribute.</p> : (
          <>
            <div className="proof-bar" role="img" aria-label={segments.map((segment) => `${segment.key} ${segment.count}`).join(', ')}>
              {segments.map((segment) => (
                <span key={segment.key} className="proof-seg" data-seg={segment.key} style={{flexGrow: segment.count}} />
              ))}
            </div>
            <ul className="proof-legend">
              {segments.map((segment) => (
                <li key={segment.key} className="proof-key">
                  <Mark word={segment.key} />
                  <span>{segment.key}</span> <b>{segment.count}</b>
                </li>
              ))}
            </ul>
          </>
        )}
      </Block>

      <Block name="criteria" label={`What is now true · ${view.met} of ${view.total} criteria`}>
        <ul className="proof-checks">
          {view.criteria.map((criterion) => <CriterionRow key={criterion.id} criterion={criterion} />)}
        </ul>
      </Block>

      {view.stages.length > 0 ? (
        <Block name="stages" label="Stages">
          <ul className="proof-stages">
            {view.stages.map((stage) => <StageRow key={stage.stageId} stage={stage} />)}
          </ul>
        </Block>
      ) : null}

      <Block name="writes" label="Writes and read-back">
        {view.writes.length === 0 ? <p className="proof-plain">Nothing was written.</p> : (
          <ul className="proof-items">
            {view.writes.map((write) => (
              <li key={write.gateId} className="proof-item" data-proof-write={write.gateId}>
                <p className="proof-item-title">{write.summary}</p>
                <p className="proof-meta"><span className="proof-mono">{write.destination}</span><span>{write.applied} applied</span></p>
                <p className="proof-readback" data-ok={write.readback === null ? 'none' : write.readback.matches}>
                  {write.readback === null
                    ? 'No read-back came back.'
                    : `Read back: ${write.readback.matches ? 'matches' : 'differs'} · ${write.readback.checked} checked${write.readback.differences ? ` · ${write.readback.differences} differ` : ''}`}
                </p>
                <ul className="proof-changes">
                  {write.changes.map((change) => (
                    <li key={change.place} className="proof-change" data-found={change.readback}>
                      <span className="proof-mono">{change.place}</span>
                      <span className="proof-delta"><span className="proof-mono">{scalarText(change.before)}</span> → <span className="proof-mono">{scalarText(change.after)}</span></span>
                      <span className="proof-found">{readbackWords(change.readback)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block name="handoffs" label="Hand-offs">
        {view.handoffs.length === 0 ? <p className="proof-plain">None prepared.</p> : (
          <ul className="proof-items">
            {view.handoffs.map((handoff, index) => (
              <li key={handoff.handoffId + index} className="proof-item">
                <p className="proof-item-title">
                  For {handoff.recipients.join(', ')}
                  <span className="proof-seal" data-proof-seal="">Not sent</span>
                </p>
                <p className="proof-plain">{handoff.summary}</p>
                {handoff.carries ? <p className="proof-meta"><span>{handoff.carries}</span></p> : null}
              </li>
            ))}
          </ul>
        )}
      </Block>

      {view.gates.length > 0 ? (
        <Block name="gates" label="Approvals">
          <ul className="proof-items">
            {view.gates.map((gate) => (
              <li key={gate.gateId} className="proof-item" data-proof-gate={gate.status}>
                <p className="proof-item-title">{gate.summary}</p>
                <p className="proof-meta">
                  <span className="proof-mono">{gate.destination}</span>
                  <span>
                    {gate.status === 'unanswered' ? 'Not answered' : gate.status === 'approved' ? 'Approved' : 'Declined'}
                    {gate.answeredBy ? <> by <Mark word={gate.answeredBy} /> {gate.answeredBy}</> : null}
                    {gate.status === 'approved' && !gate.applied ? ' · no write applied' : ''}
                  </span>
                </p>
              </li>
            ))}
          </ul>
        </Block>
      ) : null}

      {stop ? (
        <Block name="stop" label={`${outcomeWord(view.outcome)}: what was kept`}>
          {stop.kept.length === 0 ? <p className="proof-plain">No decided values, records or hand-offs were kept.</p> : (
            <ul className="proof-kept">
              {stop.kept.map((kept) => <li key={kept.kind}>{kept.text}</li>)}
            </ul>
          )}
          <p className="proof-plain">
            {view.nothingWritten ? 'Nothing was written.' : `${view.writes.length === 1 ? '1 write' : view.writes.length + ' writes'} applied, listed above.`}
          </p>
          {stop.criteriaNotReached.length > 0 || stop.stagesNotReached.length > 0 ? (
            <p className="proof-note">
              Not reached: {[
                stop.criteriaNotReached.length ? `${stop.criteriaNotReached.length} ${stop.criteriaNotReached.length === 1 ? 'criterion' : 'criteria'}` : '',
                stop.stagesNotReached.length ? `${stop.stagesNotReached.length} ${stop.stagesNotReached.length === 1 ? 'stage' : 'stages'}` : '',
              ].filter(Boolean).join(' and ')}.
            </p>
          ) : null}
        </Block>
      ) : null}
    </section>
  );
}
