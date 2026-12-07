// The live client: starts a job through POST /api/jobs, streams its operations into the
// store as they arrive, and posts the operator's answers through POST /api/jobs/answer.
// The canvas never writes an answer itself in live mode; the runtime writes each accepted
// answer into the stream as an operator operation, and the canvas shows it when the
// stream carries it back.
import {readNdjson} from './client.ts';
import {IntakeChoice} from '../contracts/intake.ts';
import {type JobStore} from './store.ts';

export interface MaterialInput {
  id: string;
  title: string;
  text: string;
}

export type AnswerBody =
  | {kind: 'attest'; requestId: string; met: boolean; note?: string}
  | {kind: 'fields'; requestId: string; values: Array<{field: string; value: string}>}
  // A person's classification of a case, as the server records it: the one field `class`.
  | {kind: 'classify'; requestId: string; classId: string}
  // The person's change to one input of a scenario, in the baseline, the scenario or both
  // (ADR 0012). The runtime writes scenario.changed, then scenario.recalculated.
  | {kind: 'scenario'; requestId: string; scenarioId: string; stepId: string; baseline?: number; scenario?: number}
  | {kind: 'stop'; reason: string}
  | {kind: 'gate'; gateId: string; answer: 'approved' | 'declined'; digest: string};

// A start either runs (ok), fails, or — when intake asks — returns the choice the route offered,
// with no job started. The composer shows the choice and re-posts with `chosenFrom`.
export type StartResult =
  | {ok: true}
  | {ok: false; retryable: boolean}
  | {ok: false; retryable: false; choice: IntakeChoice};

export type AnswerResult = {ok: true} | {ok: false; error: string};

export interface LiveClient {
  // Starts the job and consumes its stream. Resolves when the stream ends, or returns the choice
  // when intake asks instead of running one.
  start(request: string, material: MaterialInput[], libraryJob?: string, chosenFrom?: readonly string[]): Promise<StartResult>;
  // Starts the same request again (a 503: the models were still starting).
  retry(): Promise<StartResult>;
  // Posts one operator answer; the canvas shows the result when the stream carries it back.
  answer(body: AnswerBody): Promise<AnswerResult>;
}

export function createLiveClient(options: {store: JobStore; fetchImpl?: typeof fetch}): LiveClient {
  const doFetch = options.fetchImpl ?? fetch.bind(globalThis);
  const {store} = options;
  // The capability is the run's own secret for /api/jobs/answer. It is kept in memory
  // only: never in storage, never in a URL.
  let capability: string | null = null;
  let lastStart: {request: string; material: MaterialInput[]; libraryJob?: string; chosenFrom?: readonly string[]} | null = null;

  async function start(request: string, material: MaterialInput[], libraryJob?: string, chosenFrom?: readonly string[]): Promise<StartResult> {
    lastStart = {request, material, ...(libraryJob ? {libraryJob} : {}), ...(chosenFrom ? {chosenFrom} : {})};
    let response: Response;
    try {
      response = await doFetch('/api/jobs', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({request, material, ...(libraryJob ? {libraryJob} : {}), ...(chosenFrom ? {chosenFrom} : {})}),
      });
    } catch (cause) {
      store.fail({message: 'The job stream could not be reached: ' + (cause instanceof Error ? cause.message : String(cause)), retryable: true});
      return {ok: false, retryable: true};
    }
    // Intake asks: 300 with the choice, and no stream. The composer shows it; the re-post runs
    // the chosen job.
    if (response.status === 300) {
      const payload = await response.json().catch(() => null);
      const parsed = IntakeChoice.safeParse(payload);
      if (!parsed.success) {
        store.fail({message: 'The route offered a choice this surface cannot read.'});
        return {ok: false, retryable: false};
      }
      return {ok: false, retryable: false, choice: parsed.data};
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as {error?: unknown} | null;
      const message = typeof payload?.error === 'string' ? payload.error : 'The route answered ' + response.status + '.';
      store.fail({message, ...(response.status === 503 ? {retryable: true} : {})});
      return {ok: false, retryable: response.status === 503};
    }
    capability = response.headers.get('X-Job-Capability');
    if (response.body === null) {
      store.fail({message: 'The route opened no stream.'});
      return {ok: false, retryable: false};
    }
    try {
      await consume(response.body);
    } catch (cause) {
      // A network failure during the stream: the job's work so far stays on the canvas,
      // the failure is shown, and trying again can help.
      store.fail({message: 'The stream was interrupted: ' + (cause instanceof Error ? cause.message : String(cause)), retryable: true});
      return {ok: false, retryable: true};
    }
    if (!store.state.error && !store.state.ended) {
      store.fail({message: 'The stream ended before the job did.'});
    }
    return {ok: true};
  }

  async function consume(body: ReadableStream<Uint8Array>): Promise<void> {
    await readNdjson(body, (result) => {
      if (result.ok) {
        if (result.op) store.dispatch(result.op);
        return;
      }
      // A body line {"error": …} is the route's own error before (or instead of) the
      // frame; it is the job's error, not a schema complaint.
      try {
        const parsed = JSON.parse(result.raw) as {error?: unknown};
        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          store.fail({message: parsed.error});
          return;
        }
      } catch {
        // not JSON: fall through to the schema error below
      }
      store.fail(result.error);
    });
  }

  return {
    start,
    async retry() {
      if (!lastStart) return {ok: false, retryable: false};
      store.reset();
      return start(lastStart.request, lastStart.material, lastStart.libraryJob, lastStart.chosenFrom);
    },
    async answer(body: AnswerBody): Promise<AnswerResult> {
      if (!capability) return {ok: false, error: 'The job holds no capability, so the answer cannot be sent.'};
      try {
        const response = await doFetch('/api/jobs/answer', {
          method: 'POST',
          headers: {'Content-Type': 'application/json', 'X-Job-Capability': capability},
          body: JSON.stringify(body),
        });
        if (response.ok) return {ok: true};
        const payload = await response.json().catch(() => null) as {error?: unknown} | null;
        return {
          ok: false,
          error: typeof payload?.error === 'string' ? payload.error : 'The answer was refused (' + response.status + ').',
        };
      } catch (cause) {
        return {ok: false, error: 'The answer could not be sent: ' + (cause instanceof Error ? cause.message : String(cause))};
      }
    },
  };
}
