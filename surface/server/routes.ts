// The job routes: POST /api/jobs and POST /api/jobs/answer (docs/operator-surface-runtime.md,
// "The route"). live.mjs loads this module with a dynamic import on the first /api/jobs
// request, so today's workspace keeps working without the surface installed.
//
// The route answers NDJSON, one operation per line, every line validated with Op before it is
// written. The job's capability is issued once, in a response header, and is the only way to
// answer the job; a saved stream cannot steer a run.
import type {IncomingMessage, ServerResponse} from 'node:http';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {JobLibrary, type LibraryJob} from '../src/contracts/library.ts';
import {StageConfigs, type StageConfigs as Configs} from '../src/contracts/stage-config.ts';
import {rerankerModel, type DecisionModel, type RerankCall} from './decisions.ts';
import {JobInputError, JobSession, clip, resolveIntake, runJob, validateJobRequest, type RuntimeDeps} from './runtime.ts';
import {buildTenant} from './tenant/world.ts';
import {createTenantSource} from './tenant/source.ts';
import type {TenantSource} from './tenant/source.ts';

export const PHASE1_SEED = 'phase-1';
export const PHASE1_TENANT = 'tenant-a';

export interface ModelCall extends RerankCall {
  stream?(input: {messages: {role: 'system' | 'user' | 'assistant'; content: string}[]; maxTokens: number}, signal?: AbortSignal): AsyncIterable<string>;
  complete?(input: {messages: {role: string; content: string}[]; schema: unknown; maxTokens: number}, signal?: AbortSignal): Promise<{content: string; tokens: number}>;
  // Structured generation for a Phase 4 draft (ADR 0013). live.mjs supplies it from the local
  // answer model against a JSON schema; a test supplies a stub.
  generate?(input: {messages: {role: 'system' | 'user' | 'assistant'; content: string}[]; schema: unknown; maxTokens: number}, signal?: AbortSignal): Promise<{value: unknown; tokens: number}>;
}

export interface JobsState {
  call: ModelCall;
  ready: boolean;
  authority?: string;
  library?: readonly LibraryJob[];
  configs?: Configs;
  tenant?: TenantSource;
  tenantId?: string;
  model?: DecisionModel;
  stream?: RuntimeDeps['stream'];
}

let cachedLibrary: readonly LibraryJob[] | null = null;
let cachedConfigs: Configs | null = null;
let cachedTenant: TenantSource | null = null;

const loadLibrary = (state: JobsState): readonly LibraryJob[] =>
  state.library ?? (cachedLibrary ??= JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8'))));
const loadConfigs = (state: JobsState): Configs =>
  state.configs ?? (cachedConfigs ??= StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8'))));
const loadTenant = (state: JobsState): TenantSource =>
  state.tenant ?? (cachedTenant ??= createTenantSource(buildTenant(PHASE1_SEED, PHASE1_TENANT)));

// The explanation model, streamed. If the model call has no streaming method, one completion
// is emitted as a single chunk rather than losing the explanation.
function streamFor(state: JobsState): RuntimeDeps['stream'] {
  if (state.stream) return state.stream;
  return async function* (input, signal) {
    if (state.call.stream) {
      yield* state.call.stream(input, signal);
      return;
    }
    if (state.call.complete) {
      const schema = {type: 'object', properties: {text: {type: 'string'}}, required: ['text'], additionalProperties: false};
      const result = await state.call.complete({messages: input.messages, schema, maxTokens: input.maxTokens}, signal);
      const parsed = JSON.parse(result.content) as {text?: unknown};
      if (typeof parsed.text === 'string') yield parsed.text;
      return;
    }
    throw new JobInputError('The local models cannot write the explanation.', 503);
  };
}

export function depsFor(state: JobsState): RuntimeDeps {
  const tenant = loadTenant(state);
  return {
    tenant,
    tenantId: state.tenantId ?? PHASE1_TENANT,
    library: loadLibrary(state),
    configs: loadConfigs(state),
    model: state.model ?? rerankerModel(state.call),
    stream: streamFor(state),
    generate: generateFor(state),
    now: () => Date.now(),
  };
}

// Structured generation, from the same local answer model a draft is written with. A call that
// carries `generate` is used as it is; otherwise `complete` (a JSON-schema completion) is
// wrapped, so the runtime always has one shape to call.
function generateFor(state: JobsState): RuntimeDeps['generate'] {
  const call = state.call;
  return async (input, signal) => {
    if (call.generate) return call.generate(input, signal);
    if (call.complete) {
      const result = await call.complete({messages: input.messages, schema: input.schema, maxTokens: input.maxTokens}, signal);
      const value: unknown = JSON.parse(result.content);
      return {value, tokens: result.tokens};
    }
    throw new JobInputError('The local models cannot write a draft.', 503);
  };
}

// Open jobs by capability. A finished job is removed, so its capability cannot answer it again.
const sessions = new Map<string, JobSession>();

const readBody = async (req: IncomingMessage, limit: number): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new JobInputError('The request is larger than this route accepts.', 413);
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new JobInputError('Supply a valid JSON object.');
  }
};

const sameOrigin = (req: IncomingMessage, state: JobsState): boolean => {
  const authority = state.authority ?? '';
  return req.headers.host === authority && req.headers.origin === 'http://' + authority && req.headers['content-type'] === 'application/json';
};

export async function handleJobs(req: IncomingMessage, res: ServerResponse, state: JobsState): Promise<void> {
  if (!sameOrigin(req, state)) {
    res.writeHead(403);
    res.end();
    return;
  }
  let body: unknown;
  try {
    body = await readBody(req, 262144);
  } catch (error) {
    res.writeHead(error instanceof JobInputError ? error.status : 400, {'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify({error: error instanceof Error ? error.message : 'Bad request.'}));
    return;
  }
  if (!state.ready) {
    res.writeHead(503, {'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify({error: 'Local models are starting.'}));
    return;
  }
  // Everything that can fail before the frame is an HTTP error with {error} and no stream
  // (review M-B): a bad body, an unknown library job, a job with no stage configuration, and a
  // model that cannot be reached. Once the stream opens with 200, its first operation is
  // job.framed and its last is job.ended on every path.
  let request;
  let intake;
  let deps;
  try {
    request = validateJobRequest(body);
    deps = depsFor(state);
    intake = await resolveIntake(deps, request);
    // When intake asks, no stream opens and no job starts: the operator chooses among the
    // candidates, and the re-post runs the job (docs/operator-surface-runtime.md, step 1).
    if (intake.ask) {
      res.writeHead(300, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify(intake.ask));
      return;
    }
    // A refused job runs nothing, so it needs no stage configuration; only a job that will run
    // must have one.
    if (!intake.refused && !deps.configs[intake.job.jobId]) throw new JobInputError('No stage configuration for library job ' + intake.job.jobId + '.', 500);
  } catch (error) {
    res.writeHead(error instanceof JobInputError ? error.status : 400, {'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify({error: error instanceof Error ? error.message : 'Bad request.'}));
    return;
  }

  const capability = randomUUID();
  const session = new JobSession('job-' + intake.job.jobId.toLowerCase() + '-' + capability.slice(0, 8), capability, deps);
  sessions.set(capability, session);
  res.writeHead(200, {'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Job-Capability': capability});
  session.onOp((op) => {
    if (!res.destroyed && res.writable) res.write(JSON.stringify(op) + '\n');
  });
  try {
    await runJob(session, request, intake);
  } catch (error) {
    // A failure after the frame ends the job as failed, with the reason clipped to the
    // contract's line limit so the fallback write cannot itself fail (review M-A).
    const message = error instanceof Error ? error.message : 'The job failed.';
    if (session.ops.some((op) => op.op === 'job.framed') && !session.ended) {
      session.write({op: 'job.ended', outcome: 'failed', criteria: [], reason: clip(message), by: {kind: 'code'}} as never);
    }
  } finally {
    sessions.delete(capability);
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

export async function handleJobAnswer(req: IncomingMessage, res: ServerResponse, state: JobsState): Promise<void> {
  if (!sameOrigin(req, state)) {
    res.writeHead(403);
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  try {
    const body = (await readBody(req, 8192)) as {kind?: unknown; reason?: unknown};
    const session = sessions.get(String(req.headers['x-job-capability'] ?? ''));
    if (!session) throw new JobInputError('No active job matches this capability.', 404);
    if (body.kind === 'stop') {
      session.stop(typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 600) : 'The operator stopped the job.');
      res.end(JSON.stringify({stopped: true}));
      return;
    }
    if (typeof body.kind !== 'string') throw new JobInputError('Name the kind of answer.', 422);
    const written = session.answer(body as never);
    res.end(JSON.stringify({accepted: true, op: written.op}));
  } catch (error) {
    res.statusCode = error instanceof JobInputError ? error.status : 400;
    res.end(JSON.stringify({error: error instanceof Error ? error.message : 'The answer could not be applied.'}));
  }
}

// For tests: how many jobs are open.
export const openJobs = (): number => sessions.size;
