// Intake's ask: when the decision model cannot separate the nearest library jobs, the operator
// chooses among them. The route answers POST /api/jobs with 300 and this body, and the client
// shows it as a choice card. The re-post names the choice with `chosenFrom`, the candidates'
// ids exactly as offered (docs/operator-surface-runtime.md, "How a job runs", step 1).
import {z} from 'zod';
import {LibraryJobId} from './stream.ts';

export const IntakeCandidate = z.strictObject({
  jobId: LibraryJobId,
  title: z.string().min(1).max(200),
  triggerText: z.string().min(1).max(1000),
  // The reranker's probability for the job, and its log-odds, so the card can show the scores.
  score: z.number().min(0).max(1),
  logOdds: z.number().finite(),
});

export type IntakeCandidate = z.infer<typeof IntakeCandidate>;

export const IntakeChoice = z.strictObject({
  request: z.string().min(1).max(20000),
  // Why intake asks, in words, with the scores. Clipped to the contract's line limit.
  reason: z.string().min(1).max(600),
  // The jobs the model cannot separate from the top match, best first, at most three.
  candidates: z.array(IntakeCandidate).min(1).max(3),
});

export type IntakeChoice = z.infer<typeof IntakeChoice>;

// The candidates' ids as the choice offered them, in order. The re-post sends them back so the
// runtime can hold the operator to the choice it actually offered.
export const ChosenFrom = z.array(LibraryJobId).min(1).max(3);
