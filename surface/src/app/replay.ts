// The development replay: fetches the recorded sample stream and feeds it through the
// same client and store a live stream would use.
//
// REPLAY PACING is a stand-in for the harness's own timing; only this development replay
// uses it, and it is named that way because it must never be confused with harness
// behaviour. These timers drive the delivery of data, never motion: every animation on
// the canvas is started by the operation that arrives (ADR 0008).
import type {CoreOp} from '../contracts/stream.ts';
import {readNdjson} from '../stream/client.ts';
import {findGate, findRequest, pendingGate, type JobState, type JobStore} from '../stream/store.ts';
import {OPERATOR} from '../canvas/labels.ts';

export type ReplayPhase = 'idle' | 'running' | 'paused' | 'holding' | 'ended';

// The person stops a replay: the stage they are in stops, then the job, with what each
// criterion stood at. The work done so far is kept.
export function stoppedOps(state: JobState, reason: string, stageId: string): CoreOp[] {
  return [
    {op: 'stage.ended', stageId, outcome: 'stopped', by: OPERATOR},
    {
      op: 'job.ended',
      outcome: 'stopped',
      criteria: state.criteria.map((criterion) => ({criterionId: criterion.id, met: state.checked[criterion.id]?.met === true})),
      reason,
      by: OPERATOR,
    },
  ];
}

// The person declines the pending gate during a replay. A live run records the same ops: their
// answer, in their own name with the action's digest (the route), then the stop (the runtime).
export function declinedGateOps(state: JobState, reason: string): CoreOp[] {
  const gate = pendingGate(state);
  if (!gate || state.currentStageId === null) return [];
  return [
    {op: 'gate.answered', gateId: gate.requested.gateId, answer: 'declined', digest: gate.requested.action.digest, by: OPERATOR},
    ...stoppedOps(state, reason, state.currentStageId),
  ];
}

const REPLAY_PACING_MS: Partial<Record<CoreOp['op'], number>> = {
  'job.framed': 420,
  'criteria.confirmed': 320,
  'program.set': 420,
  'program.amended': 520,
  'program.confirmed': 320,
  'stage.started': 420,
  status: 320,
  'region.opened': 420,
  progress: 105,
  'rows.resolved': 105,
  'event.placed': 300,
  'divergence.marked': 340,
  'causes.ranked': 320,
  'figure.settled': 320,
  'reconciliation.settled': 320,
  'scenario.set': 420,
  'scenario.changed': 300,
  'scenario.recalculated': 320,
  'narrative.delta': 22,
  'narrative.done': 240,
  'controls.offered': 320,
  'controls.applied': 320,
  'gate.requested': 420,
  'gate.answered': 300,
  'input.requested': 420,
  'fields.recorded': 300,
  'handoff.prepared': 320,
  'write.applied': 700,
  'readback.checked': 420,
  'criterion.checked': 280,
  'stage.ended': 360,
  'job.ended': 420,
};

const DEFAULT_PACING_MS = 320;

// The recorded fixture arrives as text; it is served to the client as a chunked body so
// the incremental reader is exercised exactly as a live harness body would be.
function responseFromText(text: string): Response {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const chunk = 512;
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        controller.enqueue(bytes.subarray(offset, Math.min(offset + chunk, bytes.length)));
      }
      controller.close();
    },
  });
  return new Response(body);
}

export interface ReplayController {
  start(): void;
  pause(): void;
  resume(): void;
  // Called after the operator answers a gate or request the replay held on.
  resumeAfterAnswer(): void;
  stop(): void;
}

export function createReplayController(options: {
  store: JobStore;
  text: string;
  onPhase: (phase: ReplayPhase) => void;
  // Multiplies every pacing delay. Tests run at 0 so a whole stream replays quickly;
  // the browser always runs at 1, the harness's stand-in timing.
  pacingScale?: number;
}): ReplayController {
  const {store, text, onPhase} = options;
  const scale = options.pacingScale ?? 1;
  const paced = (ms: number): number => Math.round(ms * scale);
  let phase: ReplayPhase = 'idle';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queue: CoreOp[] = [];
  let stopped = false;

  const setPhase = (next: ReplayPhase): void => {
    phase = next;
    onPhase(next);
  };

  const schedule = (ms: number): void => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(tick, paced(ms));
  };

  function tick(): void {
    timer = null;
    if (phase !== 'running') return;
    const op = queue.shift();
    if (!op) {
      timer = setTimeout(tick, paced(16)); // waiting for the reader to catch up
      return;
    }
    if (op.op === 'gate.requested' || op.op === 'input.requested') {
      // A scenario request the recorded stream already answers flows through: the person's
      // own change is in the stream (ADR 0012), and a replay cannot re-send it — editing is
      // a live-run affordance. Every other hold waits for the operator.
      const answeredInStream = op.op === 'input.requested' && op.kind === 'scenario'
        && queue.some((candidate) => candidate.op === 'scenario.changed' && candidate.requestId === op.requestId);
      store.dispatch(op);
      if (answeredInStream) {
        schedule(paced(REPLAY_PACING_MS[op.op] ?? DEFAULT_PACING_MS));
        return;
      }
      setPhase('holding'); // the replay holds until the operator answers
      return;
    }
    if (op.op === 'gate.answered' && findGate(store.state, op.gateId)?.answer) {
      // The operator answered the gate live; the recorded copy of that same answer is
      // redundant, so it is skipped rather than answered twice.
      schedule(paced(REPLAY_PACING_MS[op.op] ?? DEFAULT_PACING_MS));
      return;
    }
    if (
      (op.op === 'criterion.checked' || op.op === 'fields.recorded')
      && op.requestId !== undefined
      && findRequest(store.state, op.requestId)?.answer
    ) {
      // The operator answered the request live; the recorded copy of that same answer is
      // redundant, so it is skipped rather than answered twice.
      schedule(paced(REPLAY_PACING_MS[op.op] ?? DEFAULT_PACING_MS));
      return;
    }
    store.dispatch(op);
    if (store.state.error || store.state.ended) {
      setPhase('ended');
      return;
    }
    schedule(paced(REPLAY_PACING_MS[op.op] ?? DEFAULT_PACING_MS));
  }

  return {
    start() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      stopped = false;
      queue = [];
      store.reset();
      setPhase('running');
      void readNdjson(responseFromText(text).body!, (result) => {
        if (stopped) return;
        if (result.ok) {
          if (result.op) queue.push(result.op);
        } else {
          store.fail(result.error);
          setPhase('ended');
        }
      });
      tick();
    },
    pause() {
      if (phase !== 'running') return;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      setPhase('paused');
    },
    resume() {
      if (phase !== 'paused') return;
      setPhase('running');
      tick();
    },
    resumeAfterAnswer() {
      if (phase !== 'holding') return;
      setPhase('running');
      schedule(paced(REPLAY_PACING_MS['gate.answered'] ?? DEFAULT_PACING_MS));
    },
    stop() {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      setPhase('ended');
    },
  };
}
