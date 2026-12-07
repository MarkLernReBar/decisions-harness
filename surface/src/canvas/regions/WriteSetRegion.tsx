// The write-set region: what will change, what must not change, what the replay on the
// copy read, the exact action the operator approves with its way back, and what the
// readback read at the destination. Every line is computed from the stream's own values
// (ADR 0011): when a claim and its values disagree, the values win and the disagreement
// is shown.
import {useLayoutEffect, useRef, useState} from 'react';
import type {ScalarValue} from '../../stream/store.ts';
import {changeViews, type JobState, type RegionState, type StageState} from '../../stream/store.ts';
import {placeKey} from '../../contracts/stream.ts';
import {enter, fadeIn} from '../motion.ts';
import {CheckIcon, AlertIcon} from '../icons.tsx';
import {RegionShell} from './RegionShell.tsx';
import {evidenceAttributes} from '../evidence/tag.ts';

const CONTROLS_SHOWN = 5;

const valueWords = (value: ScalarValue): string => (typeof value === 'string' ? value : JSON.stringify(value));

const placeWords = (place: {recordId: string; object: string; field: string}): string =>
  `${place.recordId} · ${place.object}.${place.field}`;

const placesWords = (places: Array<{recordId: string; object: string; field: string}>): string =>
  places.map(placeWords).join('; ');

export function WriteSetRegion({region, stageState, job, onApprove, onDecline, answering, answerError}: {
  region: RegionState;
  stageState: StageState | undefined;
  job: JobState;
  onApprove: () => void | Promise<void>;
  onDecline: () => void | Promise<void>;
  answering: boolean;
  answerError: string | null;
}) {
  const gate = region.gate;
  const extentRows = region.spec.kind === 'write-set' ? region.spec.extent?.rows ?? null : null;
  const answer = gate?.answer ?? null;
  const blocked = job.error !== null;
  const awaiting = gate !== null && answer === null && !job.ended && !blocked;

  return (
    <RegionShell region={region}>
      {!gate && stageState?.statusText ? <p className="status">{stageState.statusText}</p> : null}
      <div style={extentRows !== null && !gate ? {minHeight: extentRows * 38} : undefined}>
        {gate ? <Preview gate={gate} regionId={region.spec.regionId} /> : region.preview ? <PreviewPlain region={region} /> : null}
      </div>
      {gate ? <ControlsBlock gate={gate} /> : null}
      {gate ? <ReplayLine gate={gate} /> : null}
      {gate ? (
        <GateCard gate={gate} job={job} answering={answering} answerError={answerError} awaiting={awaiting} onApprove={onApprove} onDecline={onDecline} />
      ) : null}
      {region.readback && region.readback.stageId === region.stageId ? <ReadbackBlock region={region} gate={gate} /> : null}
    </RegionShell>
  );
}

function PreviewPlain({region}: {region: RegionState}) {
  return <ul className="writes">{region.preview!.writes.map((write) => <li key={placeKey(write)} className="write"><span>{write.recordId}</span><span className="detail">{write.object}.{write.field}: {valueWords(write.before)} → {valueWords(write.after)}</span></li>)}</ul>;
}


function Preview({gate, regionId}: {gate: NonNullable<RegionState['gate']>; regionId: string}) {
  const views = changeViews(gate, null);
  return (
    <ul className="writes" data-writes={views.writes.length}>
      {views.writes.map((view) => (
        <li
          key={placeKey(view.write)}
          className="write"
          data-place={`${view.write.object} ${view.write.recordId} ${view.write.field}`}
          {...evidenceAttributes(
            {kind: 'write', regionId, object: view.write.object, recordId: view.write.recordId, field: view.write.field},
            `${view.write.recordId} ${view.write.object}.${view.write.field}: ${valueWords(view.write.before)} to ${valueWords(view.write.after)}`,
            gate.requested.by,
          )}
        >
          <span>{view.write.recordId}</span>
          <span className="detail">
            {view.write.object}.{view.write.field}: {valueWords(view.write.before)} → {valueWords(view.write.after)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ControlsBlock({gate}: {gate: NonNullable<RegionState['gate']>}) {
  const controls = gate.requested.controls ?? [];
  const [expanded, setExpanded] = useState(false);
  if (!controls.length) return null;
  const shown = expanded ? controls : controls.slice(0, CONTROLS_SHOWN);
  return (
    <div className="controls" data-controls={controls.length}>
      <p className="status">
        Must not change — {controls.length} {controls.length === 1 ? 'value' : 'values'} outside the write set
      </p>
      <ul className="writes">
        {shown.map((control) => (
          <li key={placeKey(control)} className="write" data-control={`${control.object} ${control.recordId} ${control.field}`}>
            <span>{control.recordId}</span>
            <span className="detail" title={control.why}>
              {control.object}.{control.field} stays {valueWords(control.value)} — {control.why}
            </span>
          </li>
        ))}
      </ul>
      {controls.length > CONTROLS_SHOWN ? (
        <button type="button" className="controls-toggle" data-expanded={expanded ? 'true' : 'false'} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Show fewer' : `Show all ${controls.length}`}
        </button>
      ) : null}
    </div>
  );
}

function ReplayLine({gate}: {gate: NonNullable<RegionState['gate']>}) {
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current, 4, 220);
  }, []);
  const views = changeViews(gate, null);
  const replay = gate.requested.replay;
  const problems: string[] = [];
  if (views.writes.some((view) => view.replayOk === false)) {
    problems.push('the copy does not hold ' + views.writes.filter((view) => view.replayOk === false).map((view) => `${valueWords(view.write.after)} at ${placeWords(view.write)}`).join(', '));
  }
  if (views.controls.some((view) => view.replayOk === false)) {
    problems.push(views.controls.filter((view) => view.replayOk === false).map((view) => `${placeWords(view.control)} no longer holds ${valueWords(view.control.value)}`).join(', '));
  }
  if (views.replayNotRead.length) {
    problems.push('no value was read at ' + placesWords(views.replayNotRead));
  }
  if (!views.replayHasLog) {
    problems.push('the change log was not read');
  } else if (views.replayLogOmitted.length) {
    problems.push("the copy's change log does not show the write at " + placesWords(views.replayLogOmitted) + ', so it cannot show what else changed');
  }
  if (views.replayChangedOutside.length) {
    problems.push("the copy's change log shows " + placesWords(views.replayChangedOutside) + ' changed, outside the write set');
  }
  const clean = problems.length === 0;
  const claimContradicted = replay.agrees === true && views.replayAgreesFromValues === false;
  return (
    <p ref={ref} className="checkline" data-tone={clean ? undefined : 'mismatch'} data-replay={clean ? 'clean' : 'mismatch'}>
      {clean ? <CheckIcon /> : <AlertIcon />}
      <span>
        Replayed {replay.replayed} records on the copy.{' '}
        {clean
          ? `Every write reads its new value (${views.writes.length} of ${views.writes.length}); every control keeps its value (${views.controls.length} of ${views.controls.length}); nothing outside the write set changed.`
          : 'But ' + problems.join('; and ') + '.'}
        {claimContradicted ? ' The stream says preview and replay agree; the values say they do not.' : ''}
        {!clean && replay.agrees === false && !claimContradicted ? ' The stream says preview and replay disagree.' : ''}
      </span>
    </p>
  );
}

function GateCard({gate, job, answering, answerError, awaiting, onApprove, onDecline}: {
  gate: NonNullable<RegionState['gate']>;
  job: JobState;
  answering: boolean;
  answerError: string | null;
  awaiting: boolean;
  onApprove: () => void | Promise<void>;
  onDecline: () => void | Promise<void>;
}) {
  const action = gate.requested.action;
  // A short form of the digest the operator approves: the first 16 hex characters, which
  // is what the answer carries.
  const shortDigest = action.digest.slice('sha256:'.length, 'sha256:'.length + 16) + '…';
  return (
    <div className="gate" data-gate-id={action.actionId}>
      <p>Apply this in {action.destination}? {action.summary}.</p>
      {gate.requested.wayBackWrites ? (
        <div className="wayback-writes" data-wayback-writes={gate.requested.wayBackWrites.writes.length}>
          <p className="status">The way back — each place returns to the value it held:</p>
          <ul className="writes">
            {gate.requested.wayBackWrites.writes.map((undo) => (
              <li key={placeKey(undo)} className="write" data-wayback-place={`${undo.object} ${undo.recordId} ${undo.field}`}>
                <span>{undo.recordId}</span>
                <span className="detail">
                  {undo.object}.{undo.field}: {valueWords(undo.before)} ← {valueWords(undo.after)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="wayback">{gate.requested.wayBack}</p>
      <p className="by">exact action {action.actionId} · sha256:{shortDigest}</p>
      {awaiting ? (
        <div className="gate-actions">
          <button type="button" className="primary" data-gate="approve" disabled={answering} onClick={onApprove}>Approve in sandbox</button>
          <button type="button" data-gate="decline" disabled={answering} onClick={onDecline}>Not now</button>
        </div>
      ) : gate.answer ? (
        <p className="by">{gate.answer.answer === 'approved' ? 'approved' : 'declined'} · you</p>
      ) : (
        // The job ended with the gate unanswered. Only the operator's own stop reads
        // as theirs; a harness-side end is nobody's answer (M1).
        <p className="by">{job.ended?.by.kind === 'operator' ? 'stopped · you' : 'stopped'}</p>
      )}
      {answerError ? <p className="request-refused" role="alert">{answerError}</p> : null}
      {job.error !== null ? <p className="request-blocked">The stream has an error. The job stopped here, so these controls are off.</p> : null}
    </div>
  );
}

function ReadbackBlock({region, gate}: {region: RegionState; gate: NonNullable<RegionState['gate']> | null}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) fadeIn(ref.current, 200);
  }, []);
  const readback = region.readback!;
  // The values the readback compares against come from the gate it names, wherever that
  // gate sits; a later-stage readback region has no gate of its own and shows the same
  // line without the destination's name.
  const views = gate ? changeViews(gate, readback) : null;
  const destination = gate?.requested.action.destination ?? 'the sandbox';
  const problems: string[] = [];
  const writeCount = views?.writes.length ?? 0;
  const controlCount = views?.controls.length ?? 0;
  const writesHeld = views ? views.writes.filter((view) => view.readbackOk === true).length : 0;
  const controlsKept = views ? views.controls.filter((view) => view.readbackOk === true).length : 0;
  if (views) {
    if (views.writes.some((view) => view.readbackOk === false)) {
      problems.push(views.writes.filter((view) => view.readbackOk === false).map((view) => `${placeWords(view.write)} does not hold ${valueWords(view.write.after)} (it holds ${view.readbackValue === undefined ? 'nothing' : valueWords(view.readbackValue)})`).join(', '));
    }
    if (views.controls.some((view) => view.readbackOk === false)) {
      problems.push(views.controls.filter((view) => view.readbackOk === false).map((view) => `${placeWords(view.control)} no longer holds ${valueWords(view.control.value)}`).join(', '));
    }
    if (views.readbackNotRead.length) {
      problems.push('no value was read at ' + placesWords(views.readbackNotRead));
    }
    if (!views.readbackHasLog) {
      problems.push('the change log was not read');
    } else if (views.readbackLogOmitted.length) {
      problems.push("the change log does not show the write at " + placesWords(views.readbackLogOmitted) + ', so it cannot show what else changed');
    }
    if (views.readbackChangedOutside.length) {
      problems.push('the change log shows ' + placesWords(views.readbackChangedOutside) + ' changed, outside the write set');
    }
  } else {
    problems.push('the stream names no write set for this readback');
  }
  const clean = problems.length === 0;
  const claimContradicted = views !== null && readback.matches === true && views.readbackMatchesFromValues === false;
  return (
    <div
      ref={ref}
      className="readback"
      data-readback={clean ? 'clean' : 'mismatch'}
      {...evidenceAttributes({kind: 'readback', regionId: region.spec.regionId}, 'Read-back from ' + destination, readback.by)}
    >
      <p className="checkline" data-tone={clean ? undefined : 'mismatch'}>
        {clean ? <CheckIcon /> : <AlertIcon />}
        <span>
          Read back from {destination}: {writeCount ? `${writesHeld} of ${writeCount}` : 'no'}{' '}
          {writeCount === 1 ? 'write' : 'writes'} hold their new value; {controlCount ? `${controlsKept} of ${controlCount}` : 'no'} controls
          keep their value; {views === null || !views.readbackHasLog
            ? 'the change log was not read'
            : views.readbackChangedOutside.length > 0
              ? 'the change log shows changes outside the write set'
              : views.readbackLogOmitted.length > 0
                ? 'the change log does not show every write'
                : 'the change log shows nothing outside the write set'}.
          {claimContradicted ? ' The stream says the readback matches; the values say it does not.' : ''}
        </span>
      </p>
      {!clean ? (
        <p className="readback-places">Where the values disagree: {problems.join('; ')}.</p>
      ) : null}
      {readback.differences.length && !clean ? (
        <ul className="writes">
          {readback.differences.map((difference, index) => (
            <li key={index} className="write" data-difference={`${difference.object} ${difference.recordId} ${difference.field}`}>
              <span>{difference.recordId}</span>
              <span className="detail">{difference.object}.{difference.field}: expected {valueWords(difference.expected)}, read {valueWords(difference.actual)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

// A change claim's own line, used when the readback lands in a later stage's readback
// region: same values, same wording, no gate card.
export function ReadbackOnly({region, gate}: {region: RegionState; gate: NonNullable<RegionState['gate']> | null}) {
  return <ReadbackBlock region={region} gate={gate} />;
}
