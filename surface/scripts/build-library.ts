// Builds surface/library/jobs.json: the verbatim fields copied from the design-partner CSVs
// by code, merged with the authored judgment in surface/library/authored.json, validated
// with JobLibrary and written sorted by job id.
// Run: node scripts/build-library.ts
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {JobLibrary, PERSONAS, type LibraryJob, type LibraryStage} from '../src/contracts/library.ts';
import type {CheckKind, Criterion, Shape} from '../src/contracts/stream.ts';

// ---------------------------------------------------------------------------- csv reader
// A reader for this file format: comma-separated fields, fields optionally double-quoted,
// "" inside a quoted field meaning one literal quote, commas and newlines kept inside
// quotes. Written here rather than adding a dependency for two small files.

export type CsvTable = {columns: string[]; rows: Record<string, string>[]};

export const parseCsv = (text: string): CsvTable => {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let index = 0;
  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  while (index < text.length) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
      index += 1;
      continue;
    }
    if (char === ',') {
      endField();
      index += 1;
      continue;
    }
    if (char === '\n') {
      endRow();
      index += 1;
      continue;
    }
    if (char === '\r') {
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (quoted) throw new Error('The CSV ends inside a quoted field.');
  if (field !== '' || row.length) endRow();
  const [columns, ...body] = rows;
  if (!columns) throw new Error('The CSV is empty.');
  return {
    columns,
    rows: body.map((cells) => Object.fromEntries(columns.map((name, at) => [name, cells[at] ?? '']))),
  };
};

// ------------------------------------------------------------------------------- sources

const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export const JOBS_CSV = from('../../docs/design-partners/operator-jobs-to-be-done.csv');
export const SHAPES_CSV = from('../../docs/design-partners/operator-job-shapes.csv');
export const AUTHORED_PATH = from('../library/authored.json');
export const JOBS_PATH = from('../library/jobs.json');

// A partner criterion as authored: the criterion, and the clause of the partner's row it
// stands for, verbatim. The clause comes from "Done when" unless `from` says "handoff".
export type AuthoredCriterion = Omit<Criterion, 'basis'> & {clause: string; from?: 'handoff'};
// A stage as authored. `shapeChecks` marks the stage of its shape that carries the shape's own
// checks, where that shape's work ends; without it, the shape's last stage carries them.
export type AuthoredStage = LibraryStage & {shapeChecks?: true};
export type AuthoredJob = Pick<LibraryJob, 'jobId' | 'trigger'> & {stages: AuthoredStage[]; criteria: AuthoredCriterion[]; shapeNote?: string};

// authored.json holds judgment only; anything verbatim comes from the CSVs.
const AUTHORED_JOB_KEYS = new Set(['jobId', 'trigger', 'stages', 'criteria', 'shapeNote']);
const AUTHORED_CRITERION_KEYS = new Set(['id', 'text', 'clause', 'from', 'shape', 'check', 'source']);
const AUTHORED_STAGE_KEYS = new Set(['stageId', 'shape', 'title', 'checks', 'shapeChecks']);
const onlyKeys = (value: object, allowed: Set<string>, where: string) => {
  const extra = Object.keys(value).filter((key) => !allowed.has(key));
  if (extra.length) throw new Error(where + ': authored.json may not carry ' + extra.join(', ') + '.');
};

const cell = (row: Record<string, string>, column: string, jobId: string): string => {
  const value = row[column];
  if (value === undefined || value === '') throw new Error(jobId + ': the CSV has no ' + column + '.');
  return value;
};

const sameSet = (a: Set<string>, b: Set<string>): boolean => a.size === b.size && [...a].every((item) => b.has(item));

// ---------------------------------------------------------------------------- shape checks
// Every shape a program runs brings the check that shape is done by (the "Done-when check"
// column of the shape table in docs/universal-operator-surface.md), unless the partner's own
// criteria already run it. The teaching check stays with the jobs whose partner asks for it.
// The criterion is checked by the stage of that shape where its work ends: the stage authored
// with `shapeChecks`, or else the program's last stage of that shape. Its id is its check kind,
// so in a job the ids read "T06.readback-matches".

type ShapeCheckKind = Exclude<CheckKind, 'fields-recorded' | 'handoff-prepared' | 'operator-attests' | 'teaching-check'>;

export const SHAPE_DONE: Record<Shape, ReadonlyArray<{kind: ShapeCheckKind; text: string}>> = {
  screen: [
    {kind: 'counts-reconcile', text: "The supplied count equals the sum of dispositions, including can't check."},
    {kind: 'rows-reasoned', text: 'Every row that is not plainly cleared has a reason and its receipts.'},
  ],
  investigate: [{kind: 'cause-cited', text: 'A cause decided from the records cites the divergence event and its sources.'}],
  measure: [
    {kind: 'figure-recomputes', text: 'The figure recomputes from its construction.'},
    {kind: 'differences-owned', text: 'Every difference has an amount, a cause and an owner.'},
  ],
  plan: [{kind: 'scenario-recalculates', text: 'Changing one input recalculates both cases and the gap.'}],
  define: [{kind: 'cases-classified', text: 'Every case classifies as the definition states.'}],
  change: [
    {kind: 'preview-replay-agree', text: 'Preview and replay agree.'},
    {kind: 'readback-matches', text: 'The destination readback matches the write set.'},
    {kind: 'controls-unchanged', text: 'Values outside the write set are unchanged.'},
    {kind: 'exact-action-approved', text: 'No write happened without approval of its exact action.'},
  ],
  monitor: [
    {kind: 'fires-on-failure', text: 'The check fires on the replayed failure.'},
    {kind: 'quiet-on-variation', text: 'The check stays quiet on expected variation.'},
  ],
  communicate: [
    {kind: 'claims-receipted', text: 'Every claim carries a receipt.'},
    {kind: 'nothing-sent', text: 'Nothing was sent or published.'},
  ],
};

export const withShapeChecks = (job: {stages: readonly AuthoredStage[]; criteria: readonly Criterion[]}): Pick<LibraryJob, 'stages' | 'criteria'> => {
  const kinds = new Set<CheckKind>(job.criteria.map((criterion) => criterion.check.kind));
  const checks = new Map(job.stages.map((stage) => [stage.stageId, [...stage.checks]]));
  const added: Criterion[] = [];
  for (const shape of new Set(job.stages.map((stage) => stage.shape))) {
    const carrier = job.stages.find((stage) => stage.shape === shape && stage.shapeChecks)
      ?? job.stages.findLast((stage) => stage.shape === shape)!;
    for (const {kind, text} of SHAPE_DONE[shape]) {
      if (kinds.has(kind)) continue;
      added.push({id: kind, text, shape, check: {kind}, source: 'library', basis: 'shape'});
      checks.get(carrier.stageId)!.push(kind);
    }
  }
  return {
    stages: job.stages.map(({shapeChecks: _shapeChecks, ...stage}) => ({...stage, checks: checks.get(stage.stageId)!})),
    criteria: [...job.criteria, ...added],
  };
};

// ------------------------------------------------------------------------------- the build

export const readAuthored = (): AuthoredJob[] => JSON.parse(readFileSync(AUTHORED_PATH, 'utf8')) as AuthoredJob[];

// `authored` defaults to authored.json; a test passes its own to see what the build refuses.
export const buildLibrary = (authored: readonly AuthoredJob[] = readAuthored()): LibraryJob[] => {
  const jobs = parseCsv(readFileSync(JOBS_CSV, 'utf8'));
  const shapes = parseCsv(readFileSync(SHAPES_CSV, 'utf8'));

  const shapeRowById = new Map(shapes.rows.map((row) => [row['job_id'] ?? '', row]));
  const authoredById = new Map<string, AuthoredJob>();
  for (const job of authored) {
    if (authoredById.has(job.jobId)) throw new Error('Duplicate authored entry ' + job.jobId + '.');
    onlyKeys(job, AUTHORED_JOB_KEYS, job.jobId);
    for (const criterion of job.criteria) onlyKeys(criterion, AUTHORED_CRITERION_KEYS, job.jobId + '.' + criterion.id);
    for (const stage of job.stages) onlyKeys(stage, AUTHORED_STAGE_KEYS, job.jobId + '.' + stage.stageId);
    for (const shape of new Set(job.stages.map((stage) => stage.shape))) {
      if (job.stages.filter((stage) => stage.shape === shape && stage.shapeChecks).length > 1) {
        throw new Error(job.jobId + ': two ' + shape + ' stages carry the shape\'s own checks.');
      }
    }
    authoredById.set(job.jobId, job);
  }

  const built: LibraryJob[] = [];
  const csvIds = new Set<string>();
  for (const row of jobs.rows) {
    const jobId = cell(row, 'Job ID', '?');
    csvIds.add(jobId);
    const shapeRow = shapeRowById.get(jobId);
    if (!shapeRow) throw new Error(jobId + ': no row in operator-job-shapes.csv.');
    const authoredJob = authoredById.get(jobId);
    if (!authoredJob) throw new Error(jobId + ': no entry in authored.json.');

    const persona = cell(row, 'Persona', jobId).split(' ')[0]!;
    if (!(PERSONAS as readonly string[]).includes(persona)) throw new Error(jobId + ': unknown persona ' + persona + '.');

    // The shapes CSV lists shapes_involved in descending probability with the main shape
    // first; per-shape probabilities are not published, so that order is kept.
    const involved = cell(shapeRow, 'shapes_involved', jobId).split(' + ');
    const mainShape = cell(shapeRow, 'shape', jobId);
    const jobShapes = [mainShape, ...involved.filter((shape) => shape !== mainShape)];
    if (jobShapes.length > 3) throw new Error(jobId + ': more than three shapes.');
    if (jobShapes[0] !== mainShape) throw new Error(jobId + ': the main shape is not first.');

    const programShapes = new Set(authoredJob.stages.map((stage) => stage.shape));
    const classifierShapes = new Set(involved);
    const shapesAgree = sameSet(programShapes, classifierShapes);
    if (shapesAgree && authoredJob.shapeNote) throw new Error(jobId + ': a shapeNote, but the program matches the classifier.');
    if (!shapesAgree && !authoredJob.shapeNote) throw new Error(jobId + ': the program and the classifier disagree on shapes, with no shapeNote.');

    const partnerCriteria: Criterion[] = authoredJob.criteria.map(({clause: _clause, from: _from, ...criterion}) => ({...criterion, basis: 'partner'}));
    const anchors = authoredJob.criteria.map((criterion) => ({criterionId: criterion.id, from: criterion.from === 'handoff' ? 'handoff' as const : 'doneWhen' as const, clause: criterion.clause}));
    built.push({
      jobId,
      persona: persona as LibraryJob['persona'],
      title: cell(row, 'Job to be done', jobId),
      trigger: authoredJob.trigger,
      triggerText: cell(row, 'Trigger', jobId),
      workText: cell(row, 'Work and evidence', jobId),
      handoffText: cell(row, 'Handoff and authority', jobId),
      doneWhenText: cell(row, 'Done when', jobId),
      shapes: jobShapes as Shape[],
      classification: cell(shapeRow, 'classifier', jobId) as LibraryJob['classification'],
      ...(authoredJob.shapeNote ? {shapeNote: authoredJob.shapeNote} : {}),
      ...withShapeChecks({stages: authoredJob.stages, criteria: partnerCriteria}),
      anchors,
    });
  }
  for (const jobId of authoredById.keys()) {
    if (!csvIds.has(jobId)) throw new Error(jobId + ': in authored.json but not in the CSV.');
  }
  if (built.length !== 77) throw new Error('Expected 77 jobs, found ' + built.length + '.');

  built.sort((left, right) => (left.jobId < right.jobId ? -1 : left.jobId > right.jobId ? 1 : 0));
  return JobLibrary.parse(built);
};

export const jobsJsonText = (): string => JSON.stringify(buildLibrary(), null, 2) + '\n';

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(JOBS_PATH, jobsJsonText());
