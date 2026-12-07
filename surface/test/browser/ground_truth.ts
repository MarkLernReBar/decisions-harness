// The ground-truth check a job's stream is held to, the same one the live acceptance suite runs
// for that job (test/acceptance/*.ts): the scenario's hand-written truth compared with the
// operations the run wrote. A browser check that only proves the stream is well formed cannot say
// a job that ended done wrote the right rows; this does.
//
//   staged truth                          checkStagedPhase4 (each stage's truth and each carry,
//                                         and the Phase 4 truth of a define, monitor or
//                                         communicate stage)
//   define, monitor or communicate truth  checkJob and checkPhase4Truth
//   any other shape the harness checks    checkJob
//
// A job whose scenario has no truth, or a shape the harness has no check for, is reported
// `none`: the summary lists it as having no ground-truth check and never counts it as checked.
import type {Op} from '../../src/contracts/bridge.ts';
import {
  checkJob, checkPhase4Truth, checkStagedPhase4, type Failure, type HarnessContext,
} from '../acceptance/harness.ts';

// Shapes checkShapeTruth, checkStaged or checkPhase4Truth hold a run to.
const CHECKED_SHAPES = new Set(['screen', 'investigate', 'change', 'measure', 'plan', 'measure-plan', 'define', 'monitor', 'communicate', 'staged']);

export type GroundTruthResult = {checked: true; shape: string} | {checked: false; reason: string};

export function checkGroundTruth(ctx: HarnessContext, jobId: string, ops: readonly Op[], failures: Failure[]): GroundTruthResult {
  const scenario = ctx.tenant.scenarios.find((entry) => entry.jobId === jobId);
  if (!scenario) return {checked: false, reason: 'the tenant has no scenario for ' + jobId};
  const truth = scenario.groundTruth;
  if (!CHECKED_SHAPES.has(truth.shape)) return {checked: false, reason: 'the harness has no check for the ' + truth.shape + ' shape'};
  const result = {ops: [...ops], asked: []};
  if (truth.shape === 'staged') {
    checkStagedPhase4(ctx, jobId, result, failures, {requireDecisionMatch: false});
  } else {
    checkJob(ctx, jobId, result, failures, {requireDecisionMatch: false});
    if (truth.shape === 'define' || truth.shape === 'monitor' || truth.shape === 'communicate') {
      checkPhase4Truth(jobId, truth, ops, (what) => failures.push({job: jobId, what}));
    }
  }
  return {checked: true, shape: truth.shape};
}
