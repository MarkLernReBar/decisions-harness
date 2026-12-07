// What every browser check records about one run, and the rules each assert script holds it to.
// The Python driver (job_runner.py) writes the same fields into each summary entry; a run's key
// is the job id, or `<job>@reduced`, `<job>@phone` for a rerun of the same job, or
// `<job>-declined` for the deliberate decline path, so no run overwrites another.
//
// A run whose canvas shows no outcome (the deadline passed), shows the stream-error state, or
// ends with an outcome other than the expected one fails here, however clean its stream is. A run
// under reduced motion fails on any recorded animation that breaks ADR 0008.

export interface EndEvidence {
  outcome: string;
  state: string;
  stateTone: string;
  errorCards: string[];
}

export interface MotionEvidence {
  reduced: boolean;
  total: number;
  byKind: Record<string, number>;
  violations: Array<{why: string}>;
}

// A value set the canvas drew under "Recorded" (RecordedBlock): the stage, the subject, who gave
// it, the criterion it is attached to, and each field with the text shown.
export interface RecordedEvidence {
  stage: string;
  subject: string;
  by: string;
  criterion: string;
  values: Array<{field: string; value: string; receipts: string[]}>;
}

export interface RunEvidence {
  end?: EndEvidence;
  recorded?: RecordedEvidence[];
  expect?: 'done' | 'stopped';
  motion?: MotionEvidence;
  consoleErrors: string[];
  pageErrors: string[];
  foreignRequests: string[];
  overflow?: number;
}

// The runs each phase check makes: every base job and each declared rerun. The asserts require
// exactly these keys, so a rerun that never ran, or one nobody declared, fails by name (as
// all_jobs_check.check_job_set does for the library's jobs). The Python drivers declare the same
// runs; a driver and an assert that disagree fail here.
export const PHASE_RUN_KEYS = {
  phase1: ['T02', 'T08', 'M01', 'E03', 'T01', 'A04', 'M04', 'M08', 'T02@reduced', 'T08@phone'],
  phase2: ['T05', 'A05', 'A15', 'A11', 'T05-declined', 'A05-declined', 'A15-declined', 'A11-declined', 'A05@reduced', 'A11@phone'],
  phase3: ['T09', 'N02', 'N05', 'E08', 'N04', 'N10', 'M14', 'N04@reduced', 'N05@phone'],
  phase4: ['N13', 'A08', 'A01', 'T03', 'N03', 'E06', 'T17', 'N09', 'N13@reduced', 'A08@reduced', 'E06@reduced', 'A08@phone'],
} as const satisfies Record<string, readonly string[]>;

export const runKeyProblems = (present: readonly string[], expected: readonly string[]): string[] => {
  const problems: string[] = [];
  const missing = expected.filter((key) => !present.includes(key));
  const unexpected = present.filter((key) => !expected.includes(key));
  if (missing.length) problems.push('the summary is missing the run' + (missing.length === 1 ? ' ' : 's ') + missing.join(', '));
  if (unexpected.length) problems.push('the summary holds ' + (unexpected.length === 1 ? 'a run' : 'runs') + ' no one declared: ' + unexpected.join(', '));
  return problems;
};

// The library job a run key belongs to.
export const jobOfRun = (key: string): string => (key.split('@')[0] ?? key).replace(/-declined$/, '');

export const endProblem = (end: EndEvidence | undefined, expect: 'done' | 'stopped' = 'done'): string | null => {
  if (!end) return 'the check recorded no end state for this run';
  if (end.stateTone === 'error' && end.state === 'Stream error') return 'the canvas shows the stream-error state';
  if (end.errorCards.length) return 'the canvas shows an error card: ' + end.errorCards[0];
  if (!end.outcome) return 'no outcome reached the canvas';
  if (expect === 'done' && !end.outcome.startsWith('Done')) return 'the outcome is not Done: ' + end.outcome.slice(0, 80);
  if (expect === 'stopped' && end.outcome.startsWith('Done')) return 'the outcome is Done, where the check expected the job to stop';
  return null;
};

// The browser's own evidence for one run: console, page errors, requests that left the origin,
// the canvas's end state, the motion recorder's verdict.
export const evidenceProblems = (seen: RunEvidence): string[] => {
  const problems: string[] = [];
  if (seen.consoleErrors.length) problems.push('console errors: ' + seen.consoleErrors.join(' | '));
  if (seen.pageErrors.length) problems.push('page errors: ' + seen.pageErrors.join(' | '));
  if (seen.foreignRequests.length) problems.push('requests left the origin: ' + seen.foreignRequests.join(' | '));
  const end = endProblem(seen.end, seen.expect ?? 'done');
  if (end) problems.push(end);
  if (!seen.motion) problems.push('the check recorded no motion for this run');
  else if (seen.motion.violations.length) {
    problems.push('motion breaks ADR 0008: ' + seen.motion.violations.slice(0, 3).map((violation) => violation.why).join('; '));
  }
  return problems;
};

// Every value a job's code or operator recorded (fields.recorded) is on the page, in the stage it
// was recorded in, under the criterion it settles and labelled by who gave it, and the page shows
// no value the stream does not hold. A classification answers its card (a `class` value for a
// classify request) and is not a recorded value.
type StreamOp = {op: string} & Record<string, unknown>;
interface RecordedStreamOp {
  op: 'fields.recorded';
  stageId: string;
  subject: string;
  values: Array<{field: string; value: string; receipts: Array<{sourceId: string; recordId?: string; field?: string; excerpt?: string}>}>;
  requestId?: string;
  by: {kind: string};
}
interface CriterionOp {
  id: string;
  check: {kind: string; subject?: string; fields?: string[]};
}

export const recordedProblems = (ops: ReadonlyArray<StreamOp>, shown: RecordedEvidence[] | undefined): string[] => {
  if (!shown) return ['the check recorded no "Recorded" evidence for this run'];
  const frame = ops.find((op) => op.op === 'job.framed') as {frame: {doneWhen: CriterionOp[]}} | undefined;
  const criteria = frame?.frame.doneWhen ?? [];
  const requests = new Map<string, {kind: string; criterionId: string}>();
  for (const op of ops) if (op.op === 'input.requested') requests.set(String(op.requestId), {kind: String(op.kind), criterionId: String(op.criterionId)});
  const wanted: string[] = [];
  for (const op of ops) {
    if (op.op !== 'fields.recorded') continue;
    const recorded = op as unknown as RecordedStreamOp;
    const request = recorded.requestId === undefined ? undefined : requests.get(recorded.requestId);
    if (request?.kind === 'classify') continue;
    const fields = new Set(recorded.values.map((value) => value.field));
    // A value with no request attaches to a criterion only when exactly one names its subject and a field.
    const matching = criteria.filter((candidate) => candidate.check.kind === 'fields-recorded' && candidate.check.subject === recorded.subject
      && (candidate.check.fields ?? []).some((field) => fields.has(field)));
    const criterion = request
      ? criteria.find((candidate) => candidate.id === request.criterionId)
      : matching.length === 1 ? matching[0] : undefined;
    for (const value of recorded.values) {
      const receipts = value.receipts.map((receipt) => [receipt.sourceId, receipt.recordId ?? '', receipt.field ?? '', receipt.excerpt ?? ''].join('\u2502')).join('\u241e');
      wanted.push([recorded.stageId, recorded.subject, recorded.by.kind, criterion?.id ?? '', value.field, value.value, receipts].join('\u241f'));
    }
  }
  const drawn = shown.flatMap((block) => block.values.map((value) => [block.stage, block.subject, block.by, block.criterion, value.field, value.value, value.receipts.join('\u241e')].join('\u241f')));
  const left = new Map<string, number>();
  for (const item of wanted) left.set(item, (left.get(item) ?? 0) + 1);
  const extra: string[] = [];
  for (const item of drawn) {
    const count = left.get(item) ?? 0;
    if (count > 0) left.set(item, count - 1);
    else extra.push(item);
  }
  const missing = [...left.entries()].flatMap(([item, count]) => Array.from({length: count}, () => item));
  const words = (item: string): string => item.split('\u241f').slice(0, 6).join(' / ') + ' (receipts: ' + (item.split('\u241f').slice(6).join('/').split('\u241e').join('; ') || 'none') + ')';
  const problems: string[] = [];
  if (missing.length) problems.push('the stream records [' + missing.map(words).join(' | ') + '], which the canvas does not draw in its stage');
  if (extra.length) problems.push('the canvas draws [' + extra.map(words).join(' | ') + '], which the stream does not record');
  return problems;
};
