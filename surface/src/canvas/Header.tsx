// The request card (request, material, Run and Pause) and the job header: serif title,
// state, the program as its stages in order (each named by its title, with its shape), the
// "why" line with its producer, and the Done-when checklist.
import {useLayoutEffect, useMemo, useRef, type ReactNode} from 'react';
import type {Stage} from '../contracts/stream.ts';
import {criteriaStatus, type CarriedPartState, type JobState, type StageState} from '../stream/store.ts';
import {carriedIn, enter, roll, slideIn} from './motion.ts';
import {carriedWords} from './carried.ts';
import {jobStateLine, stageDisplayState, stageLabel} from './labels.ts';
import {CheckIcon, CrossIcon} from './icons.tsx';
import {libraryEntry} from './library.ts';
import {evidenceAttributes} from './evidence/tag.ts';
import {producerCounts} from './proof/proof.ts';
import {PROVENANCES, PROVENANCE_MEANING} from './provenance.ts';

export function RequestCard({state, name, replayAvailable, phase, onRun, onPause, rewind}: {
  state: JobState;
  // The recorded stream's name, as the page address gives it.
  name: string;
  replayAvailable: boolean;
  phase: 'idle' | 'running' | 'paused' | 'holding' | 'ended';
  onRun: () => void;
  onPause: () => void;
  // The rewind strip (ADR 0019), shown beside the controls once the job is framed.
  rewind?: ReactNode;
}) {
  const frame = state.frame;
  // Before the job is framed the bar says what will play; once it is, the spine carries the
  // request and the bar keeps the controls and the rewind strip. The controls stay the same
  // elements across the change, so a focused Run button keeps its focus.
  return (
    <section className="replay-bar" aria-labelledby="reqLabel" data-framed={frame ? 'true' : 'false'}>
      {frame && rewind ? (
        <>
          <h2 className="sr" id="reqLabel">Replay of {libraryEntry(name)?.title ?? name}</h2>
          {rewind}
        </>
      ) : (
        <div className="replay-what">
          <p className="replay-name" id="reqLabel">{libraryEntry(name)?.title ?? 'Recorded run · ' + name}</p>
          {libraryEntry(name) ? <p className="replay-done">Done when {lowerFirst(libraryEntry(name)!.doneWhenText)}</p> : null}
          {frame ? null : (
            <p className="req">
              {replayAvailable
                ? 'Plays a recorded stream on this page. No model is called and nothing reaches your records.'
                : 'Loading the recorded stream…'}
            </p>
          )}
        </div>
      )}
      {replayAvailable ? (
        <span className="controls">
          <button type="button" id="pause" onClick={onPause} disabled={phase !== 'running' && phase !== 'paused'}>
            {phase === 'paused' ? 'Resume' : 'Pause'}
          </button>
          <button type="button" id="run" className="primary" onClick={onRun} disabled={phase === 'running' || phase === 'paused' || phase === 'holding'}>
            {phase === 'ended' ? 'Replay' : 'Run'}
          </button>
        </span>
      ) : null}
    </section>
  );
}

// The spine's job block: the title, its state, the request and its material, then the
// contract (Done when) and the program. The markup the checks read stays as it was: #job,
// .state with its tone, one .criterion per criterion with its .box, one .stage per stage.
export function JobHeader({state, children}: {state: JobState; children?: ReactNode}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (ref.current) enter(ref.current, 6);
  }, []);
  const line = jobStateLine(state);
  const frame = state.frame!;
  const refused = state.ended?.outcome === 'refused';
  const status = criteriaStatus(state);
  const met = status.filter((entry) => entry.met === true).length;
  const done = state.stages.filter((stage) => stageDisplayState(state.stageState[stage.stageId]) === 'done').length;
  return (
    <section ref={ref} className="spine-job" id="job" aria-labelledby="jobTitle">
      <h2 className="job-title" id="jobTitle">{titleOf(state)}</h2>
      <p className="job-line">
        <span className="state" data-tone={line.tone ?? undefined}>{line.text}</span>
        {frame.libraryJob ? <span className="job-id" title="Library job">{frame.libraryJob}</span> : null}
      </p>
      {children}
      <div className="job-frame">
        <p className="req">{frame.request}</p>
        {frame.material.length ? (
          <div className="bar">
            {frame.material.map((item) => (
              <span key={item.id} className="file">{item.title}{item.rows ? ` · ${item.rows} rows` : ''}</span>
            ))}
          </div>
        ) : null}
      </div>
      {refused ? (
        <div className="refusal" data-refused="true">
          <p className="refusal-head">No library job fits this request.</p>
          <p className="refusal-reason">{state.ended?.reason}</p>
        </div>
      ) : (
        <>
          <div className="spine-block" data-block="contract">
            <p className="spine-label">
              <span className="k criteria-k">Done when</span>
              <span className="spine-count" aria-label={`${met} of ${status.length} criteria met`}>
                <RollingCount value={met} /> of {status.length}
              </span>
            </p>
            <ul className="criteria">
              {status.map(({criterion, met}) => (
                <li
                  key={criterion.id}
                  className="criterion"
                  data-met={met === true ? 'true' : 'false'}
                  data-basis={criterion.basis}
                  data-criterion-id={criterion.id}
                  // A checked criterion opens who checked it and the evidence it cited.
                  {...(state.checked[criterion.id]
                    ? evidenceAttributes({kind: 'criterion', criterionId: criterion.id}, criterion.text + ', ' + (met === true ? 'met' : 'not met'), state.checked[criterion.id]!.by)
                    : {})}
                >
                  <span className="box"><CheckIcon /></span>
                  <span className="criterion-body">
                    {criterion.text}
                    {criterion.basis ? <span className="basis">{criterion.basis === 'partner' ? 'stated by the partner' : 'required by this shape'}</span> : null}
                    {state.checked[criterion.id]?.note ? <span className="note">{state.checked[criterion.id]!.note}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="spine-block" data-block="program">
            <p className="spine-label">
              <span className="k">Program</span>
              <span className="spine-count">{done} of {state.stages.length}</span>
            </p>
            <ol className="program" aria-label="Program">
              {state.stages.map((stage, index) => (
                <ProgramStage
                  key={stage.stageId}
                  stage={stage}
                  index={index}
                  stageState={state.stageState[stage.stageId]}
                  first={index === 0}
                  titles={Object.fromEntries(state.stages.map((candidate) => [candidate.stageId, candidate.title]))}
                />
              ))}
            </ol>
            {state.amendments.map((amendment, index) => (
              <p key={index + ':' + amendment.reason} className="why">
                {amendment.reason}
                <span className="by">added by {producerWords(amendment.by)}</span>
              </p>
            ))}
          </div>
          <ProvenanceMeter state={state} />
        </>
      )}
    </section>
  );
}

// A count in the spine rolls to its new number when it changes (ADR 0008 roll).
function RollingCount({value}: {value: number}) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useLayoutEffect(() => {
    if (last.current !== value && ref.current) roll(ref.current);
    last.current = value;
  }, [value]);
  return <span ref={ref} className="roll">{value}</span>;
}

function ProgramStage({stage, index, stageState, first, titles}: {stage: Stage; index: number; stageState: StageState | undefined; first: boolean; titles: Record<string, string>}) {
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (!first && ref.current) slideIn(ref.current);
  }, []);
  const state = stageDisplayState(stageState);
  const carried = stageState?.carried ?? [];
  // A program can run two stages of one shape (a match, then the exclusions it names), so a
  // stage is named by its title; the shape is the small label beside it. A part the stage carried
  // (ADR 0015) sits under the title, named by the source stage's own title.
  return (
    <li ref={ref} className="stage" data-stage={stage.stageId} data-state={state} aria-current={state === 'active' ? 'step' : undefined}>
      <span className="mark" aria-hidden="true">{state === 'done' ? <CheckIcon /> : state === 'failed' || state === 'stopped' ? <CrossIcon /> : <span className="mark-num">{index + 1}</span>}</span>
      <span className="stage-title">{stage.title}</span>
      <span className="shape">{stageLabel(stage.shape)}</span>
      {carried.length ? (
        <ul className="carried-list">
          {carried.map((part) => (
            <CarriedLine key={part.as} part={part} source={titles[part.from] ?? part.from} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function CarriedLine({part, source}: {part: CarriedPartState; source: string}) {
  const ref = useRef<HTMLLIElement>(null);
  const entered = useRef(false);
  useLayoutEffect(() => {
    // The line enters once, when its op arrives: a redraw keeps the same node and does not play
    // it again.
    if (entered.current || !ref.current) return;
    entered.current = true;
    carriedIn(ref.current);
  }, []);
  return (
    <li
      ref={ref}
      className="carried"
      data-carried-as={part.as}
      data-carried-take={part.take.kind}
      data-carried-from={part.from}
      data-carried-count={part.items.length}
    >
      {carriedWords(part, source)}
    </li>
  );
}

function producerWords(by: {kind: string; model?: string}): string {
  if (by.kind === 'operator') return 'the operator';
  if (by.kind === 'generation') return `the ${by.model ?? 'generation'} model`;
  if (by.kind === 'decision') return 'the decision model';
  if (by.kind === 'extraction') return 'the extraction model';
  return 'code';
}

// A job is titled by its library job when the frame names one, else by the request's first
// sentence.
export function titleOf(state: JobState): string {
  const frame = state.frame!;
  return libraryEntry(frame.libraryJob)?.title ?? jobTitle(frame.request);
}

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

// The job title is the request's first sentence, trimmed of its full stop.
export function jobTitle(request: string): string {
  return request.split(/(?<=[.!?])\s/, 1)[0]!.replace(/[.!?]$/, '');
}

// Who made the job's values so far (DESIGN.md "Provenance view"): one bar, one count per
// producer, the same items the proof sheet counts. It is the legend for the provenance view.
function ProvenanceMeter({state}: {state: JobState}) {
  const counts = useMemo(() => producerCounts(state), [state]);
  const made = PROVENANCES.filter((word) => counts[word] > 0);
  const total = made.reduce((sum, word) => sum + counts[word], 0);
  if (total === 0) return null;
  return (
    <div className="spine-block" data-block="provenance">
      <p className="spine-label">
        <span className="k">Who made it</span>
        <span className="spine-count">{total} {total === 1 ? 'value' : 'values'}</span>
      </p>
      <div className="pmeter" role="img" aria-label={made.map((word) => word + ' ' + counts[word]).join(', ')}>
        {made.map((word) => <span key={word} className="pmeter-seg" data-p={word} style={{flexGrow: counts[word]}} />)}
      </div>
      <ul className="pmeter-legend">
        {made.map((word) => (
          <li key={word} title={PROVENANCE_MEANING[word]}>
            <span className="pmark" data-p={word} aria-hidden="true" />
            <span className="pmeter-word">{word}</span>
            <span className="pmeter-count">{counts[word]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

