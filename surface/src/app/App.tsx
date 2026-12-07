// The canvas application: the store, the composer (live mode), the development replay of
// recorded streams, and the flow the job assembles — regions, hand-offs, the operator's
// requests and the named end state.
//
// Live is the default at /surface/. `?replay=sample` replays the sample; `?replay=<JOB>`
// replays a recorded Phase 1 stream and answers locally, as the sample does.
import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {AssistantRuntimeProvider, useExternalStoreRuntime} from '@assistant-ui/react';
import sampleStreamText from '../../fixtures/streams/sample-t02-t06.ndjson?raw';
const phase1Streams = import.meta.glob('../../fixtures/streams/phase1/*.ndjson', {query: '?raw', import: 'default', eager: true}) as Record<string, string>;
// The Phase 4 define, monitor and communicate replay streams, in their own folder so the
// concurrent canvas slices do not touch the same glob block.
const phase4Streams = import.meta.glob('../../fixtures/streams/phase4/*.ndjson', {query: '?raw', import: 'default', eager: true}) as Record<string, string>;
// The canvas's own fixtures sit beside the sample (the refused stream, and any later one).
const canvasStreams = import.meta.glob('../../fixtures/streams/*.ndjson', {query: '?raw', import: 'default', eager: true}) as Record<string, string>;
// Every other recorded job (the library batches, Phase 2 and Phase 3) loads only when a replay
// names it, so the page does not carry a megabyte of streams it does not play.
const lazyStreams = import.meta.glob(
  ['../../fixtures/streams/library/*.ndjson', '../../fixtures/streams/phase2/*.ndjson', '../../fixtures/streams/phase3/*.ndjson'],
  {query: '?raw', import: 'default'},
) as Record<string, () => Promise<string>>;
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).replace(/\.ndjson$/, '');
// The library jobs this page can replay: every recorded stream named by a job id.
const RECORDED: ReadonlySet<string> = new Set(
  [...Object.keys(phase1Streams), ...Object.keys(phase4Streams), ...Object.keys(canvasStreams), ...Object.keys(lazyStreams)].map(nameOf),
);
const lazyStream = (name: string): (() => Promise<string>) | null =>
  Object.entries(lazyStreams).find(([path]) => nameOf(path) === name)?.[1] ?? null;
import {
  JobStore, findRegion, ledgerRows, openRequests, pendingGate, recordedViews,
  type InputRequestedOp, type JobState, type RegionState, type StageState,
} from '../stream/store.ts';
import {createLiveClient, type AnswerBody, type StartResult} from '../stream/live.ts';
import type {IntakeChoice} from '../contracts/intake.ts';
import {ChoiceCard} from './ChoiceCard.tsx';
import {createReplayController, declinedGateOps, stoppedOps, type ReplayPhase} from './replay.ts';
import {OPERATOR} from '../canvas/labels.ts';
import {JobHeader, RequestCard} from '../canvas/Header.tsx';
import {StageSection, TopBar, YourTurn, flowRuns, useTheme} from '../canvas/Cockpit.tsx';
import {turnItems} from '../canvas/turn.ts';
import {JobView} from '../canvas/jobView.ts';
import {StartLibrary} from '../canvas/Start.tsx';
import {Composer} from './Composer.tsx';
import {readAttachment, type MaterialInput as Attachment, REQUEST_LIMIT} from './attachments.ts';
import {LedgerRegion, rowDomId} from '../canvas/regions/LedgerRegion.tsx';
import {FigureRegion} from '../canvas/regions/FigureRegion.tsx';
import {ReconciliationRegion} from '../canvas/regions/ReconciliationRegion.tsx';
import {ScenarioInputsRegion, type ScenarioChangeBody} from '../canvas/regions/ScenarioInputs.tsx';
import {ScenarioSeriesRegion} from '../canvas/regions/ScenarioSeries.tsx';
import {GapRegion} from '../canvas/regions/GapRegion.tsx';
import {TimelineRegion} from '../canvas/regions/TimelineRegion.tsx';
import {NarrativeRegion} from '../canvas/regions/NarrativeRegion.tsx';
import {CausesRegion} from '../canvas/regions/CausesRegion.tsx';
import {WriteSetRegion} from '../canvas/regions/WriteSetRegion.tsx';
import {UnknownRegion} from '../canvas/regions/UnknownRegion.tsx';
import {TableRegion} from '../canvas/regions/TableRegion.tsx';
import {ReadbackRegion} from '../canvas/regions/ReadbackRegion.tsx';
import {HandoffBlock} from '../canvas/regions/HandoffBlock.tsx';
import {RecordedBlock} from '../canvas/regions/RecordedBlock.tsx';
import {RequestFlow} from '../canvas/regions/RequestCard.tsx';
import {OutcomeLine} from '../canvas/regions/OutcomeLine.tsx';
import {ProofSheet} from '../canvas/proof/ProofSheet.tsx';
import {hasEnded} from '../canvas/proof/proof.ts';
import {DefinitionRegion} from '../canvas/regions/DefinitionRegion.tsx';
import {CasesRegion} from '../canvas/regions/CasesRegion.tsx';
import {TeachingCheckRegion} from '../canvas/regions/TeachingCheckRegion.tsx';
import {CheckRegion} from '../canvas/regions/CheckRegion.tsx';
import {AlertHistoryRegion} from '../canvas/regions/AlertHistoryRegion.tsx';
import {BriefRegion} from '../canvas/regions/BriefRegion.tsx';
import {DraftRegion} from '../canvas/regions/DraftRegion.tsx';
import {StatusRegion} from '../canvas/regions/StatusRegion.tsx';
import {AlertIcon} from '../canvas/icons.tsx';
import {EvidencePanel, ProvenanceToggle} from '../canvas/evidence/EvidencePanel.tsx';
import {useEvidence, useProvenanceView} from '../canvas/evidence/useEvidence.ts';
import {Transport} from '../canvas/rewind/Transport.tsx';
import {placeOf} from '../canvas/rewind/rewind.ts';

const phase1Fixture = (job: string): string | null => {
  const entry = Object.entries({...canvasStreams, ...phase1Streams, ...phase4Streams}).find(([path]) => path.endsWith('/' + job + '.ndjson'));
  return entry?.[1] ?? null;
};

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  files?: string[];
}

export function App() {
  const [store, setStore] = useState(() => new JobStore());
  const state = useSyncExternalStore(store.subscribe, store.getState);
  // evidence inspector (ADR 0018)
  const evidence = useEvidence(state);
  const provenance = useProvenanceView(evidence.root);

  // Rewind (ADR 0019): every step the store applied, and the one on screen. `at` null follows
  // the run as it is; a number shows the run as it stood after that many steps. While rewound
  // the page draws that step's state, read-only, and nothing on it moves (`data-still`); the
  // answers, the gates and the replay keep working on the run as it is.
  const steps = store.getSteps();
  const [at, setAt] = useState<number | null>(null);
  const [settling, setSettling] = useState(false);
  const rewound = at !== null && at < steps.length;
  const view = rewound ? steps[at - 1]!.state : state;
  const seek = useCallback((position: number | null) => {
    // Back to now: the regions that come back appear as they are, without their entrances.
    if (position === null) setSettling(true);
    setAt(position);
  }, []);
  useEffect(() => {
    if (settling) setSettling(false);
  }, [settling]);
  // A new run starts at now.
  useEffect(() => {
    if (steps.length === 0 && at !== null) setAt(null);
  }, [steps.length, at]);
  // The inspector reads the run as it is, so it closes while the page shows an earlier step.
  const {close: closeEvidence} = evidence;
  useEffect(() => {
    if (rewound) closeEvidence();
  }, [rewound, closeEvidence]);
  // The page follows the step on screen to the place it happened, when that place is drawn.
  const shownOp = rewound ? steps[at - 1]!.op : null;
  useEffect(() => {
    if (!shownOp) return;
    const place = placeOf(shownOp, view);
    const node = place ? evidence.root?.querySelector(place) : null;
    node?.scrollIntoView({block: 'nearest', behavior: 'instant'});
  }, [shownOp, view, evidence.root]);
  const replayParam = new URLSearchParams(window.location.search).get('replay');
  const eagerText = replayParam === 'sample' ? sampleStreamText : replayParam ? phase1Fixture(replayParam) : null;
  const loadStream = replayParam !== null && eagerText === null ? lazyStream(replayParam) : null;
  const [loaded, setLoaded] = useState<{text: string} | {error: string} | null>(null);
  useEffect(() => {
    if (!loadStream) return;
    let current = true;
    loadStream().then(
      (text) => { if (current) setLoaded({text}); },
      (error: unknown) => { if (current) setLoaded({error: error instanceof Error ? error.message : String(error)}); },
    );
    return () => { current = false; };
  }, [loadStream]);
  const replayText = eagerText ?? (loaded && 'text' in loaded ? loaded.text : null);
  // A replay parameter that names no recorded stream is a visible error, not a silent
  // fall-through to live mode (F12). The card names the streams there are.
  const replayUnknown = replayParam !== null && eagerText === null && loadStream === null;
  const replayNames = ['sample', ...[...Object.keys({...canvasStreams, ...phase1Streams, ...phase4Streams}), ...Object.keys(lazyStreams)].map(nameOf)];
  // A named replay is replay mode from the first frame, while its stream loads too: the page
  // never shows the live composer for a replay address.
  const mode: 'live' | 'replay' = replayParam !== null ? 'replay' : 'live';
  const [theme, nextTheme] = useTheme();

  const [phase, setPhase] = useState<ReplayPhase>('idle');
  const replay = useMemo(
    () => (mode === 'replay' && replayText ? createReplayController({store, text: replayText, onPhase: setPhase}) : null),
    [mode, replayText, store],
  );

  // --- live mode ---------------------------------------------------------------
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [running, setRunning] = useState(false);
  // The choice intake offered, with the material the re-post needs. While it is set, no job
  // runs and the composer waits for the operator's answer (docs/operator-surface-runtime.md).
  const [choice, setChoice] = useState<{choice: IntakeChoice; material: Attachment[]} | null>(null);
  const [material, setMaterial] = useState<Attachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [answerErrors, setAnswerErrors] = useState<Record<string, string>>({});
  const [answering, setAnswering] = useState<Record<string, boolean>>({});
  const live = useMemo(() => createLiveClient({store}), [store]);

  // A hidden tab holds the replay, like the sketch does.
  useEffect(() => {
    const onHide = () => {
      if (document.hidden && phase === 'running') replay?.pause();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [phase, replay]);

  const replayControls = mode === 'replay' && replay !== null;
  // A run starts with no answer in flight and no refusal on a card: a request or gate id the
  // new run asks again must not inherit the flag of an answer whose echo never came, nor the
  // refusal of an answer that is still in flight. Each run has its own number, so a result
  // that arrives after its run was replaced is dropped.
  const runNumber = useRef(0);
  const clearAnswers = (): void => {
    runNumber.current += 1;
    setAnswering({});
    setAnswerErrors({});
  };
  // Try again goes through the same running gate as Send (F2): the composer is disabled
  // and no second job can start over the retried stream.
  const retry = async (): Promise<void> => {
    setRunning(true);
    clearAnswers();
    try {
      await live.retry();
    } finally {
      setRunning(false);
    }
  };
  const run = () => {
    setAt(null);
    replay?.start();
  };
  const pause = () => {
    if (phase === 'running') replay?.pause();
    else if (phase === 'paused') replay?.resume();
  };

  const stopBefore = (reason: string, stageId: string): void => {
    for (const op of stoppedOps(state, reason, stageId)) store.dispatch(op);
    replay?.stop();
  };

  // Posts one operator answer to the route, tracks its flight, and keeps the route's error
  // on the card that asked for it. The canvas never writes the answer itself in live mode.
  const answerThroughRoute = async (key: string, body: AnswerBody): Promise<boolean> => {
    const askedIn = runNumber.current;
    setAnswering((current) => ({...current, [key]: true}));
    const result = await live.answer(body);
    // The run that asked is gone: its result speaks for no card on this canvas.
    if (runNumber.current !== askedIn) return false;
    if (!result.ok) {
      // The route refused: the card stays open with the refusal, and its controls return.
      setAnswering((current) => {
        const next = {...current};
        delete next[key];
        return next;
      });
      setAnswerErrors((current) => ({...current, [key]: result.error}));
      return false;
    }
    // Accepted: the controls stay off until the stream carries the answer back (F3); the
    // effect below clears the flag when the echo arrives.
    return true;
  };

  // The stream echoed an answer: release that answer's controls.
  useEffect(() => {
    setAnswering((current) => {
      let changed = false;
      const next = {...current};
      for (const key of Object.keys(current)) {
        if (!current[key]) continue;
        if (key.startsWith('request:')) {
          const requestId = key.slice('request:'.length);
          if (state.requests.find((request) => request.requested.requestId === requestId)?.answer) {
            delete next[key];
            changed = true;
          }
        }
        if (key.startsWith('gate:')) {
          const gateId = key.slice('gate:'.length);
          if (state.regions.some((region) => region.gate?.requested.gateId === gateId && region.gate?.answer)) {
            delete next[key];
            changed = true;
          }
        }
      }
      return changed ? next : current;
    });
  }, [state]);

  // The person's change to one input of a scenario, posted exactly as entered and answered
  // only through the route; the recalculated values arrive on the stream (ADR 0012).
  const changeScenario = async (requestId: string, scenarioId: string, body: ScenarioChangeBody) => {
    await answerThroughRoute('request:' + requestId, {kind: 'scenario', requestId, scenarioId, ...body});
  };

  const decline = async () => {
    const gate = pendingGate(state);
    const stageId = state.currentStageId;
    if (!gate) return;
    if (mode === 'live') {
      await answerThroughRoute('gate:' + gate.requested.gateId, {kind: 'gate', gateId: gate.requested.gateId, answer: 'declined', digest: gate.requested.action.digest});
      return;
    }
    if (stageId === null) return;
    // The decline is the operator's answer, recorded before the stop, as a live run records it.
    for (const op of declinedGateOps(state, 'Stopped before the change. Work completed so far is kept; nothing was written.')) store.dispatch(op);
    replay?.stop();
  };

  const approve = async () => {
    const gate = pendingGate(state);
    if (!gate) return;
    if (mode === 'live') {
      await answerThroughRoute('gate:' + gate.requested.gateId, {kind: 'gate', gateId: gate.requested.gateId, answer: 'approved', digest: gate.requested.action.digest});
      return;
    }
    // The operator's answer is an operation like any other, by `operator`, carrying the
    // digest of the exact action it approves.
    store.dispatch({
      op: 'gate.answered',
      gateId: gate.requested.gateId,
      answer: 'approved',
      digest: gate.requested.action.digest,
      by: OPERATOR,
    });
    replay?.resumeAfterAnswer();
  };

  const confirmRequest = async (request: InputRequestedOp, note: string) => {
    if (mode === 'live') {
      await answerThroughRoute('request:' + request.requestId, {
        kind: 'attest', requestId: request.requestId, met: true,
        ...(note.trim() ? {note: note.trim()} : {}),
      });
      return;
    }
    store.dispatch({
      op: 'criterion.checked',
      criterionId: request.criterionId,
      met: true,
      evidence: [],
      ...(note.trim() ? {note: note.trim()} : {}),
      requestId: request.requestId,
      by: OPERATOR,
    });
    replay?.resumeAfterAnswer();
  };

  const classifyRequest = async (request: InputRequestedOp, classId: string) => {
    if (mode === 'live') {
      await answerThroughRoute('request:' + request.requestId, {kind: 'classify', requestId: request.requestId, classId});
      return;
    }
    store.dispatch({
      op: 'fields.recorded',
      stageId: request.stageId,
      subject: request.case?.caseId ?? '',
      values: [{field: 'class', value: classId, receipts: []}],
      requestId: request.requestId,
      by: OPERATOR,
    });
    replay?.resumeAfterAnswer();
  };

  const recordFields = async (request: InputRequestedOp, values: Array<{field: string; value: string}>) => {
    const criterion = state.criteria.find((candidate) => candidate.id === request.criterionId);
    if (!criterion || criterion.check.kind !== 'fields-recorded') return;
    if (mode === 'live') {
      await answerThroughRoute('request:' + request.requestId, {kind: 'fields', requestId: request.requestId, values});
      return;
    }
    store.dispatch({
      op: 'fields.recorded',
      stageId: request.stageId,
      subject: criterion.check.subject,
      values: values.map((value) => ({...value, receipts: []})),
      requestId: request.requestId,
      by: OPERATOR,
    });
    replay?.resumeAfterAnswer();
  };

  const notYet = async (request: InputRequestedOp) => {
    const criterion = state.criteria.find((candidate) => candidate.id === request.criterionId);
    if (!criterion) return;
    if (mode === 'live') {
      await answerThroughRoute('request:' + request.requestId, {kind: 'stop', reason: 'Stopped: not confirmed — ' + criterion.text});
      return;
    }
    stopBefore(`Stopped: not confirmed — ${criterion.text}`, request.stageId);
  };

  const attach = async (files: FileList) => {
    setAttachError(null);
    let current = material;
    let error: string | null = null;
    for (const file of Array.from(files)) {
      const result = await readAttachment(file, current);
      if (result.ok) current = [...current, result.material];
      else error = result.error.message;
    }
    if (current !== material) setMaterial(current);
    setAttachError(error);
  };

  const removeAttachment = (id: string) => {
    setMaterial((current) => current.filter((item) => item.id !== id));
  };

  // The operator chose a candidate: re-post the request with that job and the ids exactly as
  // offered, so the runtime holds it to the choice it made. The card closes and the job runs.
  const chooseJob = async (jobId: string): Promise<void> => {
    const pending = choice;
    if (!pending) return;
    setChoice(null);
    setRunning(true);
    clearAnswers();
    try {
      store.reset();
      await live.start(pending.choice.request, pending.material, jobId, pending.choice.candidates.map((candidate) => candidate.jobId));
    } finally {
      setRunning(false);
    }
    setMessages((current) => [...current, {id: 'out-' + Date.now(), role: 'assistant', text: outcomeText()}]);
  };

  // None of these: nothing starts, and the request and its files go back to the composer.
  const noneOfThese = (): void => {
    const pending = choice;
    if (!pending) return;
    setMaterial(pending.material);
    setChoice(null);
  };

  const outcomeText = (): string => {
    const ended = store.getState().ended;
    if (ended) {
      return ended.outcome === 'done'
        ? 'Done. All ' + store.getState().criteria.length + ' criteria are met.'
        : ended.reason ?? 'The job ended ' + ended.outcome + '.';
    }
    return store.getState().error?.message ?? 'The job stopped without an end state.';
  };

  // The composer's external-store adapter: the surface owns its state, the runtime gates
  // typing and sending while a job runs, and a send starts the job through the route.
  const runtime = useExternalStoreRuntime({
    messages,
    isRunning: running,
    isDisabled: running,
    setMessages: (next) => setMessages(next as ChatMessage[]),
    convertMessage: (message) => ({
      role: message.role,
      content: message.text,
      id: message.id,
      ...(message.files?.length
        ? {
            attachments: message.files.map((title, index) => ({
              id: message.id + '-' + index,
              name: title,
              type: 'document' as const,
              status: {type: 'complete' as const},
              content: [{type: 'text' as const, text: title}],
            })),
          }
        : {}),
    }),
    onNew: async (append) => {
      const text = append.content
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('')
        .slice(0, REQUEST_LIMIT)
        .trim();
      if (!text) return;
      const files = material;
      setMaterial([]);
      setAttachError(null);
      setMessages((current) => [
        ...current,
        {id: 'req-' + Date.now(), role: 'user', text, ...(files.length ? {files: files.map((item) => item.title)} : {})},
      ]);
      // The running gate holds for the whole run, however it ends (F1, F2).
      setRunning(true);
      clearAnswers();
      let result: StartResult;
      try {
        store.reset();
        result = await live.start(text, files);
      } finally {
        setRunning(false);
      }
      // Intake asks: the card is the response, and no job started, so there is no outcome line.
      if (!result.ok && 'choice' in result) {
        setChoice({choice: result.choice, material: files});
        return;
      }
      setMessages((current) => [...current, {id: 'out-' + Date.now(), role: 'assistant', text: outcomeText()}]);
    },
  });

  // A hand-off a request follows: only when its stage prepared exactly one hand-off before
  // the request (H1 — the stream names no relation, so two would be a guess).
  const followedHandoff = (request: InputRequestedOp) => {
    const requestIndex = view.flow.findIndex((entry) => entry.kind === 'request' && entry.requestId === request.requestId);
    const handoffIds = view.flow
      .slice(0, Math.max(0, requestIndex))
      .filter((entry) => entry.kind === 'handoff')
      .map((entry) => (entry.kind === 'handoff' ? entry.handoffId : ''))
      .filter((handoffId) => view.handoffs.find((handoff) => handoff.handoffId === handoffId)?.stageId === request.stageId);
    if (handoffIds.length !== 1) return null;
    return view.handoffs.find((handoff) => handoff.handoffId === handoffIds[0]) ?? null;
  };

  // A hand-off part that names a write-set region hands the stage's change over whole:
  // the writes previewed at that stage's gate (ADR 0011).
  const writeSetOf = (job: JobState, handoff: {regionId?: string; stageId: string}): {gateId: string; writes: number} | null => {
    if (handoff.regionId === undefined) return null;
    const region = findRegion(job, handoff.regionId);
    if (region?.spec.kind !== 'write-set' || !region.gate) return null;
    return {gateId: region.gate.requested.gateId, writes: region.gate.requested.preview.writes.length};
  };

  // A cited id links to the event or row it names, when one is on the canvas: a cited key
  // goes to the first ledger row that carries it.
  const targetOf = (id: string): string | null => {
    for (const region of view.regions) {
      if (region.events.some((event) => event.eventId === id)) return '#event-' + id;
      if (region.spec.kind !== 'ledger') continue;
      const row = ledgerRows(region).find((candidate) => candidate.key === id && candidate.resolved !== null);
      if (row) return '#' + rowDomId(region.spec.regionId, row.place);
    }
    return null;
  };

  const answerPending = openRequests(state).length > 0;
  const gatePending = pendingGate(state) !== undefined;

  if (replayUnknown || (loaded && 'error' in loaded)) {
    return (
      <main className="canvas" data-layout="cockpit" data-has-job="false" data-theme={theme === 'system' ? undefined : theme}>
        <TopBar state={state} where={'Replay · ' + replayParam} theme={theme} onTheme={nextTheme} />
        <div className="work">
          <section className="card error-card" role="alert">
            {loaded && 'error' in loaded ? (
              <>
                <p className="headline">The recorded stream “{replayParam}” did not load</p>
                <p>{loaded.error}</p>
              </>
            ) : (
              <>
                <p className="headline">No recorded stream named “{replayParam}”</p>
                <p>
                  The recorded streams are {replayNames.join(', ')}. Open <code>/surface/?replay=sample</code> for the
                  sample.
                </p>
              </>
            )}
          </section>
        </div>
      </main>
    );
  }

  // A runtime job may prepare more than one hand-off under the same id, one per region (T03
  // prepares the definition and the cases for the same people). Each flow entry takes the next
  // hand-off of its id, so both are shown and neither is rendered twice.
  const handoffOccurrence = new Map<string, number>();
  const renderEntry = (entry: JobState['flow'][number]) => {
    switch (entry.kind) {
      case 'region': {
        const region = findRegion(view, entry.regionId);
        if (!region) return null;
        return (
          <RegionSwitch
            key={`region-${entry.regionId}`}
            region={region}
            stageState={region.stageId ? view.stageState[region.stageId] : undefined}
            state={view}
            onApprove={approve}
            onDecline={decline}
            targetOf={targetOf}
            answering={answering}
            answerErrors={answerErrors}
            live={mode === 'live'}
            onScenarioChange={(requestId, scenarioId, body) => void changeScenario(requestId, scenarioId, body)}
          />
        );
      }
      case 'handoff': {
        const occurrence = handoffOccurrence.get(entry.handoffId) ?? 0;
        handoffOccurrence.set(entry.handoffId, occurrence + 1);
        const handoff = view.handoffs.filter((candidate) => candidate.handoffId === entry.handoffId)[occurrence];
        if (!handoff) return null;
        return (
          <HandoffBlock
            key={`handoff-${entry.handoffId}-${occurrence}`}
            handoff={handoff}
            stageTitle={view.stages.find((stage) => stage.stageId === handoff.stageId)?.title ?? null}
            regionTitle={handoff.regionId ? findRegion(view, handoff.regionId)?.spec.title ?? null : null}
            writeSet={writeSetOf(view, handoff)}
          />
        );
      }
      case 'recorded': {
        const recorded = recordedViews(view)[entry.index];
        return recorded ? <RecordedBlock key={`recorded-${entry.index}`} view={recorded} /> : null;
      }
      case 'request': {
        const request = view.requests.find((candidate) => candidate.requested.requestId === entry.requestId);
        if (!request) return null;
        const key = 'request:' + request.requested.requestId;
        return (
          <RequestFlow
            key={`request-${entry.requestId}`}
            request={request}
            criteria={view.criteria}
            stages={view.stages}
            followed={followedHandoff(request.requested)}
            job={view}
            answering={answering[key] === true}
            answerError={answerErrors[key] ?? null}
            onConfirm={(note) => void confirmRequest(request.requested, note)}
            onRecord={(values) => void recordFields(request.requested, values)}
            onClassify={(classId) => void classifyRequest(request.requested, classId)}
            onNotYet={() => void notYet(request.requested)}
          />
        );
      }
    }
  };

  const hasJob = state.frame !== null;
  const where = mode === 'live' ? 'Live' : 'Replay · ' + replayParam;
  const starting = mode === 'live' && !hasJob;
  const transport = hasJob && steps.length > 0 ? (
    <Transport
      steps={steps}
      at={at}
      live={mode === 'live' ? running && state.ended === null : phase === 'running' || phase === 'paused' || phase === 'holding'}
      waiting={turnItems(state).length > 0}
      onSeek={seek}
    />
  ) : null;

  const canvas = (
    <main
      ref={evidence.rootRef}
      className="canvas"
      data-layout="cockpit"
      data-has-job={hasJob ? 'true' : 'false'}
      data-theme={theme === 'system' ? undefined : theme}
      data-inspecting={evidence.view ? 'true' : 'false'}
      data-rewound={rewound ? 'true' : undefined}
      data-still={rewound || settling ? 'true' : undefined}
    >
      <TopBar state={view} where={where} theme={theme} onTheme={nextTheme} rewound={rewound} tools={hasJob ? <ProvenanceToggle view={provenance} /> : null} />
      {hasJob ? (
        <aside className="spine" aria-label="The job" inert={rewound}>
          {view.frame ? (
            <JobHeader state={view}>
              <YourTurn state={view} rewound={rewound} />
            </JobHeader>
          ) : null}
        </aside>
      ) : null}
      <div className="work">
        {mode === 'live' ? (
          <div className={starting ? 'start' : 'composer-dock'}>
            {starting ? (
              <header className="start-head">
                <h1 className="start-title">What should run?</h1>
                <p className="start-lede">
                  Describe the job in your words. It runs against your records, shows who decided each value and the
                  record behind it, asks before anything is written, and sends nothing.
                </p>
              </header>
            ) : null}
            <Composer material={material} attachError={attachError} blocked={choice !== null} onAttach={(files) => void attach(files)} onRemove={removeAttachment} />
            {choice ? <ChoiceCard choice={choice.choice} busy={running} onChoose={chooseJob} onNone={noneOfThese} /> : null}
            {starting && !choice ? <StartLibrary recorded={RECORDED} /> : null}
          </div>
        ) : (
          <RequestCard state={state} name={replayParam ?? ''} replayAvailable={replayControls} phase={phase} onRun={run} onPause={pause} rewind={transport} />
        )}
        {mode === 'live' && transport ? <div className="transport-dock">{transport}</div> : null}
        {view.error ? <ErrorCard error={view.error} onRetry={mode === 'live' && view.error.retryable && !running ? () => void retry() : null} /> : null}
        <JobView value={view}>
          <div className="flow" inert={rewound}>
            {flowRuns(view).map((flowRun, index) => (
              <StageSection key={`${flowRun.stageId ?? 'work'}-${index}`} state={view} run={flowRun}>
                {flowRun.entries.map(({entry}) => renderEntry(entry))}
              </StageSection>
            ))}
          </div>
        </JobView>
        {view.ended ? <OutcomeLine job={view} /> : null}
        {hasEnded(view) ? <ProofSheet job={view} /> : null}
        <p className="replay-note" data-note="canvas">
          Every change on screen is an operation from the stream, labelled decided, computed, read, written or you.
        </p>
      </div>
      <p className="sr" role="status" aria-live="polite">
        {state.error
          ? 'The stream has an error. The job stopped here.'
          : state.ended
          ? (state.ended.outcome === 'done' ? 'Job done' : state.ended.reason ?? 'Job stopped')
          : gatePending && answerPending
            ? 'Waiting for your approval and your answer'
            : gatePending
              ? 'Waiting for your approval'
              : answerPending
                ? 'Waiting for your answer'
                : state.regions.some((r) => r.readback !== null)
                  ? 'Change applied and read back'
                  : ''}
      </p>
      {/* evidence inspector (ADR 0018) */}
      <EvidencePanel evidence={evidence} state={state} />
    </main>
  );

  if (mode === 'replay') return canvas;
  return <AssistantRuntimeProvider runtime={runtime}>{canvas}</AssistantRuntimeProvider>;
}

function RegionSwitch({region, stageState, state, onApprove, onDecline, targetOf, answering, answerErrors, live, onScenarioChange}: {
  region: RegionState;
  stageState: StageState | undefined;
  state: JobState;
  onApprove: () => void | Promise<void>;
  onDecline: () => void | Promise<void>;
  targetOf: (id: string) => string | null;
  answering: Record<string, boolean>;
  answerErrors: Record<string, string>;
  live: boolean;
  onScenarioChange: (requestId: string, scenarioId: string, body: ScenarioChangeBody) => void;
}) {
  switch (region.spec.kind) {
    case 'figure':
      return <FigureRegion state={state} region={region} />;
    case 'reconciliation':
      return <ReconciliationRegion state={state} region={region} />;
    case 'scenario-inputs':
      return (
        <ScenarioInputsRegion
          state={state}
          region={region}
          editable={live}
          answering={answering}
          answerErrors={answerErrors}
          onChange={onScenarioChange}
        />
      );
    case 'scenario-series':
      return <ScenarioSeriesRegion state={state} region={region} />;
    case 'gap':
      return <GapRegion state={state} region={region} />;
    case 'ledger':
      return <LedgerRegion region={region} stageState={stageState} />;
    case 'timeline':
      return <TimelineRegion region={region} stageState={stageState} />;
    case 'narrative':
      return <NarrativeRegion region={region} targetOf={targetOf} />;
    case 'causes':
      return <CausesRegion region={region} />;
    case 'table':
      return <TableRegion region={region} stageState={stageState} />;
    case 'readback': {
      const gateState = region.readback
        ? (state.regions.map((candidate) => candidate.gate).find((gate) => gate?.requested.gateId === region.readback!.gateId) ?? null)
        : null;
      return <ReadbackRegion region={region} gate={gateState} />;
    }
    case 'definition':
      return <DefinitionRegion region={region} job={state} />;
    case 'cases':
      return <CasesRegion region={region} job={state} />;
    case 'teaching-check':
      return <TeachingCheckRegion region={region} job={state} />;
    case 'check':
      return <CheckRegion region={region} job={state} />;
    case 'alert-history':
      return <AlertHistoryRegion region={region} job={state} />;
    case 'brief':
      return <BriefRegion region={region} job={state} />;
    case 'draft':
      return <DraftRegion region={region} job={state} />;
    case 'consumers':
    case 'next-batch':
      return <StatusRegion region={region} stageState={stageState} />;
    case 'write-set':
      return (
        <WriteSetRegion
          region={region}
          stageState={stageState}
          job={state}
          onApprove={onApprove}
          onDecline={onDecline}
          answering={answering['gate:' + region.gate?.requested.gateId] === true}
          answerError={region.gate ? answerErrors['gate:' + region.gate.requested.gateId] ?? null : null}
        />
      );
    default:
      return <UnknownRegion region={region} />;
  }
}

function ErrorCard({error, onRetry}: {error: {message: string; line?: number; retryable?: boolean}; onRetry: (() => void) | null}) {
  return (
    <section className="card error-card" role="alert">
      <p className="headline">Job error{error.line !== undefined ? ` at line ${error.line}` : ''}</p>
      <p>{error.message}</p>
      {onRetry ? <button type="button" className="primary" data-retry onClick={onRetry}>Try again</button> : null}
      <p className="replay-note">The job stops here; nothing on the canvas is silently dropped or guessed.</p>
    </section>
  );
}
