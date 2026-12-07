// The recorded /api/work corpus and what each stream is expected to classify as.
//
// `producer` is the answer's producer when the caller knows the route that made it; when it
// is absent the route is unknown and the adapter must fall back to the unattributed
// generative producer. `expected` is read from the stream itself, independently of
// classifyRun: a stream is mixed when some operation a generative model may not produce
// carries a generative producer (a decided ledger's rows, a model-mapped snapshot or relational
// plan, or an attributed/unattributed answer), and decision-led otherwise (a rule result, a rule
// draft, or an error alone; a copied snapshot's mapping call makes it mixed). See INDEX.md beside
// the fixtures for each file's origin.
import type {Producer} from '../../src/contracts/stream.ts';

const MODEL = 'Qwen3-4B-Instruct-2507';
const CODE: Producer = {kind: 'code'};
const gen = (purpose: string): Producer => ({kind: 'generation', model: MODEL, purpose});

export type RunClass = 'decision-led' | 'mixed';

export interface CorpusEntry {
  file: string;
  route: string;
  producer?: Producer;
  expected: RunClass;
}

// file, route, answer producer (null: unknown route), expected classification.
const ENTRIES: ReadonlyArray<readonly [string, string, Producer | null, RunClass]> = [
  ['canvas-snapshot.ndjson', 'work-object-composer (from statuses)', null, 'mixed'],
  ['fresh-board.ndjson', 'work-object-composer', gen('composition'), 'mixed'],
  ['fresh-error.ndjson', 'request-validation', null, 'decision-led'],
  ['fresh-first-turn.ndjson', 'first-turn', gen('intake-classification'), 'mixed'],
  ['fresh-memo.ndjson', 'small-composer', gen('small-composition'), 'mixed'],
  ['fresh-partial.ndjson', 'coverage-partial', CODE, 'decision-led'],
  ['fresh-purchasing.ndjson', 'compose-tool', gen('tool-composition'), 'mixed'],
  ['fresh-quote-tool.ndjson', 'compose-tool', gen('tool-composition'), 'mixed'],
  ['fresh-relational-steer.ndjson', 'relational-work', gen('row-disposition'), 'mixed'],
  ['fresh-sample-hire.ndjson', 'small-composer', gen('small-composition'), 'mixed'],
  ['fresh-sample-launch.ndjson', 'small-composer', gen('small-composition'), 'mixed'],
  ['fresh-sample-triage.ndjson', 'register-result', CODE, 'decision-led'],
  ['fresh-skill-draft.ndjson', 'skill-draft', null, 'decision-led'],
  ['fresh-skill-run.ndjson', 'skill-run', gen('row-disposition'), 'mixed'],
  ['fresh-snapshot.ndjson', 'connector-display', gen('column-mapping'), 'mixed'],
  ['fresh-stated-policy.ndjson', 'work-object-composer', gen('composition'), 'mixed'],
  ['fresh-view.ndjson', 'design-view (layout only)', CODE, 'decision-led'],
  ['root-output-live-03_.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['root-output-live-06_.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-canvas-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-canvas-01.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-canvas-02.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-canvas-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-canvas-04.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-canvas-05.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-skill-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-skill-01.ndjson', 'skill-draft', null, 'decision-led'],
  ['run2-skill-02.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-skill-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run2-skill-05.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-canvas-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-canvas-01.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-canvas-02.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-canvas-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-canvas-04.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-canvas-05.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-live-03_.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-live-06_.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-skill-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-skill-02.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-skill-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run3-skill-05.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-canvas-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-canvas-01.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-canvas-02.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-canvas-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-canvas-04.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-canvas-05.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-live-03_.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-live-06_.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-skill-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-skill-02.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-skill-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['run4-skill-05.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['six-leads.ndjson', 'relational-work', null, 'mixed'],
  ['steer-run.ndjson', 'relational-work', null, 'mixed'],
  ['suites-canvas-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-canvas-01.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-canvas-02.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-canvas-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-canvas-04.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-canvas-05.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-skill-00.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-skill-01.ndjson', 'unknown (terminal only)', null, 'mixed'],
  ['suites-skill-02.ndjson', 'skill-draft', null, 'decision-led'],
  ['suites-skill-03.ndjson', 'unknown (terminal only)', null, 'mixed'],
];

export const CORPUS: readonly CorpusEntry[] = ENTRIES.map(([file, route, producer, expected]) => ({
  file,
  route,
  ...(producer ? {producer} : {}),
  expected,
}));
