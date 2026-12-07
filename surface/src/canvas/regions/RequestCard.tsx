// The operator's request: to attest a statement only a person can confirm, or to give
// values only a person knows. It shows in the stage that asked, where a gate card
// appears, and once answered it collapses, as an answered gate does — keeping what was
// asked above the answer.
import {useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import type {Criterion, Stage} from '../../contracts/stream.ts';
import {definitionView, type HandoffPreparedOp, type JobState, type RequestState} from '../../stream/store.ts';
import {enter, fadeIn} from '../motion.ts';
import {joinRecipients} from './HandoffBlock.tsx';
import {FactsByField} from './Phase4Bits.tsx';
import {conditionWords, type FieldWords} from '../condition-words.ts';
import type {Condition} from '../../contracts/predicate.ts';

export function RequestFlow({request, criteria, stages, followed, job, answering, answerError, onConfirm, onRecord, onClassify, onNotYet}: {
  request: RequestState;
  criteria: readonly Criterion[];
  stages: readonly Stage[];
  // The hand-off the stream shows this request following: only when its stage prepared
  // exactly one hand-off before the request (H1 — the stream names no relation, so two
  // hand-offs in a stage would be a guess).
  followed: HandoffPreparedOp | null;
  job: JobState;
  // The answer is in flight through the route; the card's controls are off while it is.
  answering: boolean;
  // The route refused the answer; the card stays open and says why.
  answerError: string | null;
  onConfirm: (note: string) => void;
  onRecord: (values: Array<{field: string; value: string}>) => void;
  onClassify: (classId: string) => void;
  onNotYet: () => void;
}) {
  const requested = request.requested;
  const criterion = criteria.find((candidate) => candidate.id === requested.criterionId);
  if (!criterion) return null;
  if (request.answer) {
    return <AnsweredRequest request={request} criterion={criterion} followed={followed} stages={stages} />;
  }
  if (job.ended) {
    // The job ended without an answer. If the operator stopped it, they said so; if the
    // harness ended it, the reason is nobody's answer (M1).
    return <EndedWithoutAnswer request={request} criterion={criterion} followed={followed} stages={stages} job={job} />;
  }
  if (requested.kind === 'attest') {
    return (
      <AttestRequest request={request} criterion={criterion} followed={followed} stages={stages} job={job} answering={answering} answerError={answerError} onConfirm={onConfirm} onNotYet={onNotYet} />
    );
  }
  if (requested.kind === 'classify') {
    return (
      <ClassifyRequest request={request} criterion={criterion} followed={followed} stages={stages} job={job} answering={answering} answerError={answerError} onClassify={onClassify} onNotYet={onNotYet} />
    );
  }
  if (requested.kind === 'scenario') {
    // The change itself is sent in the stage's scenario-inputs region, where the values are;
    // the card says where, and shows its refusal there too.
    const inputs = job.regions.find((region) => region.stageId === requested.stageId && region.spec.kind === 'scenario-inputs');
    return (
      <RequestBody request={request} criterion={criterion} followed={followed} stages={stages} job={job} answering={answering} answerError={answerError}>
        <p className="request-line" data-pointer="true">
          {inputs
            ? <>Change the value in <a href={`#region-${inputs.spec.regionId}`}>{inputs.spec.title}</a> below.</>
            : 'Change the value in this stage’s inputs region below.'}
        </p>
      </RequestBody>
    );
  }
  return <FieldsRequest request={request} criterion={criterion} followed={followed} stages={stages} job={job} answering={answering} answerError={answerError} onRecord={onRecord} onNotYet={onNotYet} />;
}

function stageTitle(stages: readonly Stage[], stageId: string): string | null {
  return stages.find((stage) => stage.stageId === stageId)?.title ?? null;
}

// What the end of the job means for an unanswered card: the operator's own stop, or the
// harness's, which is nobody's answer (M1).
function endLine(job: JobState): string {
  if (job.ended?.by.kind === 'operator') return 'not confirmed · you';
  return 'not answered';
}

function AnsweredRequest({request, criterion, followed, stages}: {
  request: RequestState;
  criterion: Criterion;
  followed: HandoffPreparedOp | null;
  stages: readonly Stage[];
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) fadeIn(ref.current, 200);
  }, []);
  const answer = request.answer!;
  // A met:false answer is not a confirmation; the criterion stays unticked and the line
  // says so (L7).
  const line = answer.kind === 'attest' && answer.met === false
    ? 'not confirmed · you'
    : answer.kind === 'scenario'
      ? 'changed · you'
      : (answer.kind === 'attest' ? 'confirmed · you' : 'recorded · you')
      + (answer.note ? ` · ${answer.note}` : '')
      + (answer.values ? answer.values.map((value) => ` · ${value.field}: ${value.value}`).join('') : '');
  return (
    <section ref={ref} className="card request answered" data-request={request.requested.requestId}>
      <div className="request-head">
        <p className="request-criterion">{criterion.text}</p>
        <span className="stage-ref">in {stageTitle(stages, request.requested.stageId) ?? 'its stage'}</span>
      </div>
      <p className="request-prompt">{request.requested.prompt}</p>
      {followed ? <FollowsHandoff handoff={followed} /> : null}
      <p className="request-line">{line}</p>
    </section>
  );
}

function EndedWithoutAnswer({request, criterion, followed, stages, job}: {
  request: RequestState;
  criterion: Criterion;
  followed: HandoffPreparedOp | null;
  stages: readonly Stage[];
  job: JobState;
}) {
  return (
    <section className="card request answered stopped" data-request={request.requested.requestId}>
      <div className="request-head">
        <p className="request-criterion">{criterion.text}</p>
        <span className="stage-ref">in {stageTitle(stages, request.requested.stageId) ?? 'its stage'}</span>
      </div>
      <p className="request-prompt">{request.requested.prompt}</p>
      {followed ? <FollowsHandoff handoff={followed} /> : null}
      <p className="request-line">{endLine(job)}</p>
    </section>
  );
}

function FollowsHandoff({handoff}: {handoff: HandoffPreparedOp}) {
  return (
    <p className="request-follows">
      Follows the hand-off prepared for {joinRecipients(handoff.recipients)}: {handoff.summary}
    </p>
  );
}

function RequestBody({request, criterion, followed, stages, job, answering, answerError, children}: {
  request: RequestState;
  criterion: Criterion;
  followed: HandoffPreparedOp | null;
  stages: readonly Stage[];
  job: JobState;
  answering: boolean;
  answerError: string | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current, 6, 240);
  }, []);
  // A stream error stopped the job; the controls would do nothing (M7).
  const blocked = job.error !== null;
  return (
    <section
      ref={ref}
      className="card request"
      data-request={request.requested.requestId}
      data-criterion={request.requested.criterionId}
      data-kind={request.requested.kind}
    >
      <div className="request-head">
        <p className="request-criterion">{criterion.text}</p>
        <span className="stage-ref">in {stageTitle(stages, request.requested.stageId) ?? 'its stage'}</span>
      </div>
      <p className="request-prompt">{request.requested.prompt}</p>
      {followed ? <FollowsHandoff handoff={followed} /> : null}
      {children}
      {answerError ? <p className="request-refused" role="alert">{answerError}</p> : null}
      {blocked ? <p className="request-blocked">The stream has an error. The job stopped here, so these controls are off.</p> : null}
    </section>
  );
}

function AttestRequest({request, criterion, followed, stages, job, answering, answerError, onConfirm, onNotYet}: {
  request: RequestState;
  criterion: Criterion;
  followed: HandoffPreparedOp | null;
  stages: readonly Stage[];
  job: JobState;
  answering: boolean;
  answerError: string | null;
  onConfirm: (note: string) => void;
  onNotYet: () => void;
}) {
  const [note, setNote] = useState('');
  const blocked = job.error !== null;
  const disabled = blocked || answering;
  return (
    <RequestBody request={request} criterion={criterion} followed={followed} stages={stages} job={job} answering={answering} answerError={answerError}>
      <label className="request-field">
        <span>Note (optional)</span>
        <input
          value={note}
          disabled={blocked}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <div className="gate-actions">
        <button type="button" className="primary" data-answer="confirm" disabled={disabled} onClick={() => onConfirm(note)}>Confirm</button>
        <button type="button" data-answer="not-yet" disabled={disabled} onClick={onNotYet}>Not yet</button>
      </div>
    </RequestBody>
  );
}

function FieldsRequest({request, criterion, followed, stages, job, answering, answerError, onRecord, onNotYet}: {
  request: RequestState;
  criterion: Criterion;
  followed: HandoffPreparedOp | null;
  stages: readonly Stage[];
  job: JobState;
  answering: boolean;
  answerError: string | null;
  onRecord: (values: Array<{field: string; value: string}>) => void;
  onNotYet: () => void;
}) {
  const fields = request.requested.fields ?? [];
  const [values, setValues] = useState<Record<string, string>>({});
  const blocked = job.error !== null;
  const disabled = blocked || answering;
  const complete = fields.every((field) => (values[field] ?? '').trim() !== '');
  return (
    <RequestBody request={request} criterion={criterion} followed={followed} stages={stages} job={job} answering={answering} answerError={answerError}>
      <div className="request-fields">
        {fields.map((field) => (
          <label key={field} className="request-field">
            <span>{field}</span>
            <input
              aria-label={field}
              disabled={blocked}
              value={values[field] ?? ''}
              onChange={(event) => setValues((current) => ({...current, [field]: event.target.value}))}
            />
          </label>
        ))}
      </div>
      <div className="gate-actions">
        <button
          type="button"
          className="primary"
          data-answer="confirm"
          disabled={!complete || disabled}
          onClick={() => onRecord(fields.map((field) => ({field, value: values[field]!.trim()})))}
        >
          Record
        </button>
        <button type="button" data-answer="not-yet" disabled={disabled} onClick={onNotYet}>Not yet</button>
      </div>
    </RequestBody>
  );
}

// A classify request: the definition, the case's facts and the classes the definition states.
// The operator answers with one of them, and the card sends exactly
// {kind: 'classify', requestId, classId}. The runtime's refusal shows inline, and the card is
// off while the answer is in flight.
function ClassifyRequest({request, criterion, followed, stages, job, answering, answerError, onClassify, onNotYet}: {
  request: RequestState;
  criterion: Criterion;
  followed: HandoffPreparedOp | null;
  stages: readonly Stage[];
  job: JobState;
  answering: boolean;
  answerError: string | null;
  onClassify: (classId: string) => void;
  onNotYet: () => void;
}) {
  const requested = request.requested;
  const view = definitionView(job, requested.definitionId ?? '');
  const classes: Array<{classId: string; label: string; when?: Condition}> = view
    ? view.classes.map((rule) => ({classId: rule.classId, label: rule.label, ...(rule.when ? {when: rule.when} : {})}))
    : (request.classes ?? []).map((classId) => ({classId, label: classId}));
  const fields = view?.fields ?? [];
  const labelOf: FieldWords = (field) => fields.find((candidate) => candidate.field === field)?.label ?? field;
  const blocked = job.error !== null;
  const disabled = blocked || answering;
  return (
    <RequestBody request={request} criterion={criterion} followed={followed} stages={stages} job={job} answering={answering} answerError={answerError}>
      <div className="classify-body" data-definition={requested.definitionId}>
        <p className="classify-subject">{view?.subject ?? requested.definitionId}</p>
        <p className="phase4-k">The case</p>
        <p className="classify-case">{requested.case?.label ?? 'the case the request named'}</p>
        <FactsByField facts={requested.case?.facts ?? {}} fields={fields} />
        <p className="phase4-k">Classes</p>
        <ol className="classify-classes">
          {classes.map((rule) => (
            <li key={rule.classId} className="classify-class" data-class={rule.classId}>
              <span className="classify-class-label">{rule.label}</span>
              {rule.when ? <span className="phase4-when">{conditionWords(rule.when, labelOf)}</span> : <span className="phase4-when">takes every case no other class takes</span>}
            </li>
          ))}
        </ol>
      </div>
      <div className="gate-actions">
        {classes.map((rule) => (
          <button key={rule.classId} type="button" className="primary" data-answer="classify" data-class={rule.classId} disabled={disabled} onClick={() => onClassify(rule.classId)}>
            {rule.label}
          </button>
        ))}
        <button type="button" data-answer="not-yet" disabled={disabled} onClick={onNotYet}>Not yet</button>
      </div>
    </RequestBody>
  );
}
