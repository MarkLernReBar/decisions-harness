// Rewind (ADR 0019): the run as a line of steps, one per operation the store applied. A position
// counts the steps applied, so position 1 is the run after its first step and the step count is
// now. Pure: the strip's segments, the marks on it, and one plain sentence per step, all read
// from the operations and the state each one made. Nothing here is invented: a caption only
// names what its operation carries.
import type {CoreOp} from '../../contracts/stream.ts';
import {findRegion, initialJobState, type JobState, type RunStep} from '../../stream/store.ts';
import {provenanceOf, type Provenance} from '../provenance.ts';

// A run of consecutive steps by the same kind of producer, from and to as positions.
export interface Segment {
  from: number;
  to: number;
  word: Provenance;
}

export const segmentsOf = (steps: readonly RunStep[]): Segment[] => {
  const segments: Segment[] = [];
  steps.forEach((step, index) => {
    const word = provenanceOf(step.op.by);
    const last = segments.at(-1);
    if (last && last.word === word) last.to = index + 1;
    else segments.push({from: index + 1, to: index + 1, word});
  });
  return segments;
};

// The steps worth finding on the strip: where each stage starts, where the run asked the
// person, where they answered, each criterion check, and the end.
export type MarkerKind = 'stage' | 'ask' | 'answer' | 'met' | 'unmet' | 'end';

export interface Marker {
  at: number;
  kind: MarkerKind;
  word: Provenance;
  // The stage's number, for a stage marker.
  stage?: number;
}

export const markersOf = (steps: readonly RunStep[]): Marker[] =>
  steps.flatMap((step, index): Marker[] => {
    const {op, state} = step;
    const at = index + 1;
    const word = provenanceOf(op.by);
    switch (op.op) {
      case 'stage.started': {
        const stage = stageNumber(state, op.stageId);
        return [{at, kind: 'stage', word, stage}];
      }
      case 'gate.requested':
      case 'input.requested':
        return [{at, kind: 'ask', word}];
      case 'gate.answered':
        return [{at, kind: 'answer', word}];
      case 'fields.recorded':
        return op.by.kind === 'operator' ? [{at, kind: 'answer', word}] : [];
      case 'criterion.checked':
        return [{at, kind: op.met ? 'met' : 'unmet', word}];
      case 'job.ended':
        return [{at, kind: 'end', word}];
      default:
        return [];
    }
  });

// The state a step was applied to.
export const beforeOf = (steps: readonly RunStep[], index: number): JobState =>
  index === 0 ? initialJobState : steps[index - 1]!.state;

// The marker before or after a position; null at either end.
export const markerBefore = (markers: readonly Marker[], position: number): Marker | null =>
  markers.findLast((marker) => marker.at < position) ?? null;
export const markerAfter = (markers: readonly Marker[], position: number): Marker | null =>
  markers.find((marker) => marker.at > position) ?? null;

// The position a point on the strip names: the strip is cut into one equal slot per step.
export const positionAt = (fraction: number, count: number): number =>
  Math.min(count, Math.max(1, Math.ceil(Math.min(1, Math.max(0, fraction)) * count)));

// The centre of a position's slot, as a fraction of the strip.
export const fractionOf = (position: number, count: number): number => (position - 0.5) / count;

const plural = (n: number, one: string, many = one + 's'): string => n + ' ' + (n === 1 ? one : many);

const stageNumber = (state: JobState, stageId: string): number =>
  state.stages.findIndex((stage) => stage.stageId === stageId) + 1;

const stageTitle = (state: JobState, stageId: string): string =>
  state.stages.find((stage) => stage.stageId === stageId)?.title ?? stageId;

const regionTitle = (state: JobState, regionId: string): string => findRegion(state, regionId)?.spec.title ?? regionId;

const criterionText = (state: JobState, criterionId: string): string =>
  state.criteria.find((criterion) => criterion.id === criterionId)?.text ?? criterionId;

const VERB: Record<Provenance, string> = {
  computed: 'Resolved',
  read: 'Read',
  decided: 'Decided',
  written: 'Wrote',
  you: 'You resolved',
};

const OUTCOME_WORD = {complete: 'finished', stopped: 'stopped', failed: 'failed'} as const;

// One plain sentence for a step: what its operation did, in the words the operation carries.
export function captionOf(step: RunStep, before: JobState): string {
  const {op, state} = step;
  const word = provenanceOf(op.by);
  switch (op.op) {
    case 'job.framed':
      return 'Took the job, with ' + plural(op.frame.doneWhen.length, 'done-when criterion', 'done-when criteria');
    case 'criteria.confirmed':
      return 'Confirmed ' + plural(op.criteria.length, 'criterion', 'criteria');
    case 'program.set':
      return 'Planned ' + plural(op.program.stages.length, 'stage');
    case 'program.amended':
      return 'Changed the plan: ' + op.reason;
    case 'program.confirmed':
      return 'Confirmed the plan';
    case 'stage.started':
      return 'Started stage ' + stageNumber(state, op.stageId) + ': ' + stageTitle(state, op.stageId);
    case 'stage.carried':
      return 'Carried ' + plural(op.items.length, 'item') + ' from stage ' + stageNumber(state, op.from) + ' into stage ' + stageNumber(state, op.stageId);
    case 'status':
      return op.text;
    case 'region.opened':
      return 'Opened ' + op.region.title;
    case 'progress':
      return 'Worked ' + op.done + (op.total !== undefined ? ' of ' + op.total : '') + ' ' + op.unit + ' in ' + regionTitle(state, op.regionId);
    case 'rows.resolved': {
      const [row] = op.rows;
      if (op.rows.length === 1 && row) {
        const name = row.cells[0] ?? row.key ?? 'a row';
        return VERB[word] + ' ' + name + (row.disposition ? ': ' + row.disposition : '');
      }
      return VERB[word] + ' ' + plural(op.rows.length, 'row') + ' in ' + regionTitle(state, op.regionId);
    }
    case 'event.placed':
      return op.event.when + ': ' + op.event.text;
    case 'divergence.marked':
      return 'Marked where it diverged: ' + op.note;
    case 'causes.ranked':
      return 'Ranked ' + plural(op.causes.length, 'cause') + '; first: ' + op.causes[0]!.text;
    case 'figure.settled':
      return op.label + ': ' + op.value.toLocaleString('en-US') + (op.unit ? ' ' + op.unit : '');
    case 'reconciliation.settled':
      return op.label + ': ' + (op.differences.length === 0 ? 'no differences' : plural(op.differences.length, 'difference'));
    case 'scenario.set':
      return 'Set the scenario: ' + op.label;
    case 'scenario.changed':
      return 'Changed ' + op.stepId + ' in the scenario';
    case 'scenario.recalculated':
      return 'Recalculated ' + plural(op.steps.length, 'step') + ' of the scenario';
    case 'definition.set':
      return 'Defined ' + op.subject + ' in ' + plural(op.classes.length, 'class', 'classes');
    case 'cases.classified':
      return 'Classified ' + plural(op.cases.length, 'case');
    case 'teaching.checked':
      return 'Checked the definition against ' + plural(op.cases.length, 'taught case');
    case 'check.set':
      return 'Set the check: ' + op.subject;
    case 'check.replayed':
      return 'Replayed the check over ' + plural(op.observations.length, 'observation');
    case 'facts.settled':
      return 'Settled ' + plural(op.facts.length, 'fact');
    case 'draft.written':
      return 'Wrote ' + op.title;
    case 'claims.checked': {
      const supported = op.sentences.filter((sentence) => sentence.supported).length;
      return 'Checked ' + plural(op.sentences.length, 'claim') + ': ' + supported + ' supported';
    }
    case 'narrative.delta':
      return 'Writing ' + regionTitle(state, op.regionId);
    case 'narrative.done':
      return 'Finished writing ' + regionTitle(state, op.regionId);
    case 'controls.offered':
      return 'Offered ' + plural(op.controls.length, 'way') + ' to steer the run';
    case 'controls.applied':
      return 'Applied ' + op.label;
    case 'gate.requested':
      return 'Asked for your approval: ' + op.action.summary;
    case 'gate.answered':
      return (op.by.kind === 'operator' ? 'You ' : '') + op.answer + ' the change';
    case 'write.applied':
      return 'Applied ' + plural(op.applied, 'write');
    case 'readback.checked':
      return 'Read back ' + plural(op.checked, 'value') + ': ' + (op.matches ? 'every one matches' : plural(op.differences.length, 'difference'));
    case 'criterion.checked':
      return (op.met ? 'Met: ' : 'Not met: ') + criterionText(state, op.criterionId);
    case 'input.requested':
      return 'Asked you: ' + op.prompt;
    case 'fields.recorded':
      return (op.by.kind === 'operator' ? 'You recorded ' : 'Recorded ') + op.values.map((value) => value.field).join(', ') + ' for ' + op.subject;
    case 'handoff.prepared':
      return 'Prepared a hand-off to ' + op.recipients.join(', ');
    case 'stage.ended':
      return 'Stage ' + stageNumber(before, op.stageId) + ' ' + OUTCOME_WORD[op.outcome] + (op.reason ? ': ' + op.reason : '');
    case 'job.ended':
      return op.outcome === 'done'
        ? 'Done: all ' + plural(op.criteria.length, 'criterion', 'criteria') + ' met'
        : 'Ended ' + op.outcome + ': ' + op.reason;
    default:
      return unreachable(op);
  }
}

// Where on the page a step happened, as a selector (ids are letters, digits and . _ : -), or
// null for a step with no place of its own: the frame, the plan, the end of the job.
export function placeOf(op: CoreOp, state: JobState): string | null {
  const region = (regionId: string): string => '[data-region="' + regionId + '"]';
  switch (op.op) {
    case 'stage.started':
    case 'stage.ended':
    case 'stage.carried':
      return '[data-section-stage="' + op.stageId + '"]';
    case 'status':
      return op.stageId !== undefined ? '[data-section-stage="' + op.stageId + '"]' : null;
    case 'region.opened':
      return region(op.region.regionId);
    case 'progress':
    case 'rows.resolved':
    case 'event.placed':
    case 'divergence.marked':
    case 'causes.ranked':
    case 'figure.settled':
    case 'reconciliation.settled':
    case 'definition.set':
    case 'cases.classified':
    case 'teaching.checked':
    case 'check.set':
    case 'check.replayed':
    case 'facts.settled':
    case 'draft.written':
    case 'narrative.delta':
    case 'narrative.done':
      return region(op.regionId);
    case 'gate.requested':
    case 'gate.answered':
    case 'write.applied': {
      const gated = state.regions.find((candidate) => candidate.gate?.requested.gateId === op.gateId);
      return gated ? region(gated.spec.regionId) : null;
    }
    case 'readback.checked': {
      const read = state.regions.find((candidate) => candidate.readback?.gateId === op.gateId)
        ?? state.regions.find((candidate) => candidate.gate?.requested.gateId === op.gateId);
      return read ? region(read.spec.regionId) : null;
    }
    case 'input.requested':
      return '[data-request="' + op.requestId + '"]';
    case 'fields.recorded':
    case 'criterion.checked':
      return op.requestId !== undefined ? '[data-request="' + op.requestId + '"]' : null;
    case 'handoff.prepared':
      return '[data-handoff="' + op.handoffId + '"]';
    case 'job.ended':
      return '.outcome';
    default:
      return null;
  }
}

const unreachable = (op: never): never => {
  throw new Error('No caption for the operation ' + (op as CoreOp).op);
};
