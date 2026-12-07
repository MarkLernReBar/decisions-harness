// The job library: one approved program and its done-when criteria for each design-partner
// job (docs/design-partners/operator-jobs-to-be-done.csv). A decision model selects among
// these programs; it never writes one. A job outside the library gets a proposed program
// that a person confirms before it runs.
import {z} from 'zod';
import {CHECKED_BY, Criterion, Id, LibraryJobId, Shape, TRIGGERS, type Stage} from './stream.ts';

export const PERSONAS = ['Tess', 'Nadia', 'Mateo', 'Asha', 'Ellis'] as const;
const PREFIX: Record<(typeof PERSONAS)[number], string> = {Tess: 'T', Nadia: 'N', Mateo: 'M', Asha: 'A', Ellis: 'E'};

export const LibraryStage = z.strictObject({
  stageId: Id,
  shape: Shape,
  title: z.string().min(1).max(200),
  // The criteria this stage checks, by id. Every criterion is checked by exactly one stage.
  checks: z.array(Id).max(12),
});

// Where a partner criterion comes from in the partner's own row: a verbatim clause of its
// "Done when", or of its "Handoff and authority" when the done-when rests on a person's act.
export const CriterionAnchor = z.strictObject({
  criterionId: Id,
  from: z.enum(['doneWhen', 'handoff']),
  clause: z.string().min(1).max(1000),
});

export const LibraryJob = z.strictObject({
  jobId: LibraryJobId,
  persona: z.enum(PERSONAS),
  title: z.string().min(1).max(200),
  trigger: z.enum(TRIGGERS),
  // The design partner's words, verbatim from the CSV.
  triggerText: z.string().min(1).max(1000),
  workText: z.string().min(1).max(1000),
  handoffText: z.string().min(1).max(1000),
  doneWhenText: z.string().min(1).max(1000),
  // From operator-job-shapes.csv: the main shape first, then every shape at probability 0.15
  // or more, and whether the classifier accepted the main shape on its own.
  shapes: z.array(Shape).min(1).max(3),
  classification: z.enum(['auto', 'review']),
  // Why the program's shapes differ from the classifier's, when they do.
  shapeNote: z.string().min(1).max(600).optional(),
  stages: z.array(LibraryStage).min(1).max(6),
  criteria: z.array(Criterion).min(1).max(12),
  // One anchor for each criterion the partner stated; a shape's own check has none.
  anchors: z.array(CriterionAnchor).min(1).max(12),
}).superRefine((job, ctx) => {
  if (!job.jobId.startsWith(PREFIX[job.persona])) {
    ctx.addIssue({code: 'custom', path: ['jobId'], message: job.jobId + ' does not belong to ' + job.persona + '.'});
  }
  const mainShape = job.shapes[0];
  if (mainShape && !job.stages.some((stage) => stage.shape === mainShape)) {
    ctx.addIssue({code: 'custom', path: ['stages'], message: 'The program has no ' + mainShape + ' stage, the job\'s main shape.'});
  }
  const stageIds = new Set<string>();
  for (const [index, stage] of job.stages.entries()) {
    if (stageIds.has(stage.stageId)) ctx.addIssue({code: 'custom', path: ['stages', index, 'stageId'], message: 'Duplicate stage ' + stage.stageId + '.'});
    stageIds.add(stage.stageId);
  }
  const criterionIds = new Set<string>();
  for (const [index, criterion] of job.criteria.entries()) {
    if (criterionIds.has(criterion.id)) ctx.addIssue({code: 'custom', path: ['criteria', index, 'id'], message: 'Duplicate criterion ' + criterion.id + '.'});
    criterionIds.add(criterion.id);
    if (criterion.source !== 'library') {
      ctx.addIssue({code: 'custom', path: ['criteria', index, 'source'], message: 'A criterion in the library has source library.'});
    }
    const anchored = job.anchors.filter((anchor) => anchor.criterionId === criterion.id).length;
    if (criterion.basis === 'partner' && anchored !== 1) {
      ctx.addIssue({code: 'custom', path: ['criteria', index], message: criterion.id + ' is the partner\'s and needs exactly one anchor in the partner\'s words; it has ' + anchored + '.'});
    }
    if (criterion.basis === 'shape' && anchored !== 0) {
      ctx.addIssue({code: 'custom', path: ['criteria', index], message: criterion.id + ' is its shape\'s own check and carries no anchor.'});
    }
    const checkers = job.stages.filter((stage) => stage.checks.includes(criterion.id));
    if (checkers.length !== 1) {
      ctx.addIssue({code: 'custom', path: ['criteria', index], message: criterion.id + ' is checked by ' + checkers.length + ' stages; it needs exactly one.'});
    } else if (checkers[0] && checkers[0].shape !== criterion.shape) {
      ctx.addIssue({code: 'custom', path: ['criteria', index, 'shape'], message: criterion.id + ' is a ' + criterion.shape + ' check on a ' + checkers[0].shape + ' stage.'});
    }
  }
  for (const [index, anchor] of job.anchors.entries()) {
    if (!criterionIds.has(anchor.criterionId)) ctx.addIssue({code: 'custom', path: ['anchors', index, 'criterionId'], message: 'No criterion ' + anchor.criterionId + '.'});
    const text = anchor.from === 'doneWhen' ? job.doneWhenText : job.handoffText;
    if (!text.includes(anchor.clause)) {
      ctx.addIssue({code: 'custom', path: ['anchors', index, 'clause'], message: anchor.criterionId + '\'s clause is not in the partner\'s ' + (anchor.from === 'doneWhen' ? '"Done when"' : '"Handoff and authority"') + ': ' + anchor.clause});
    }
  }
  for (const [index, stage] of job.stages.entries()) {
    for (const id of stage.checks) {
      if (!criterionIds.has(id)) ctx.addIssue({code: 'custom', path: ['stages', index, 'checks'], message: 'No criterion ' + id + '.'});
    }
  }
  // A job a person could close by attesting alone would pass on a click; at least one
  // criterion must be one code checks.
  if (!job.criteria.some((criterion) => !(CHECKED_BY[criterion.check.kind] as readonly string[]).includes('operator'))) {
    ctx.addIssue({code: 'custom', path: ['criteria'], message: 'At least one criterion must be checked by code.'});
  }
});

export const JobLibrary = z.array(LibraryJob).superRefine((jobs, ctx) => {
  const seen = new Set<string>();
  for (const [index, job] of jobs.entries()) {
    if (seen.has(job.jobId)) ctx.addIssue({code: 'custom', path: [index, 'jobId'], message: 'Duplicate job ' + job.jobId + '.'});
    seen.add(job.jobId);
  }
});

export type CriterionAnchor = z.infer<typeof CriterionAnchor>;
export type LibraryStage = z.infer<typeof LibraryStage>;
export type LibraryJob = z.infer<typeof LibraryJob>;
export type JobLibrary = z.infer<typeof JobLibrary>;

// A library job's stages and criteria as a running job carries them. Each id is prefixed with
// the job id ("T06.c2", "T06.s3"), so jobs chained in one run cannot collide, and the boundary
// check can compare every library criterion with the library.
export function libraryProgram(job: LibraryJob): {stages: Stage[]; criteria: Criterion[]} {
  const id = (local: string) => job.jobId + '.' + local;
  return {
    stages: job.stages.map((stage) => ({stageId: id(stage.stageId), shape: stage.shape, title: stage.title, regions: [], checks: stage.checks.map(id)})),
    criteria: job.criteria.map((criterion) => ({...criterion, id: id(criterion.id)})),
  };
}
