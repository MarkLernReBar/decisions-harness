// Labels the canvas shows for producers, stages and the job's overall state. The
// vocabulary is the harness's: decided (decision model), computed (code), read
// (extraction), written (generation, with its model), you (operator).
import type {Producer} from '../contracts/stream.ts';
import {openRequests, type AlertVersionFiringView, type JobState, type StageState, type TeachingView, metCriteriaCount, pendingGate} from '../stream/store.ts';

export function producerLabel(by: Producer): string {
  switch (by.kind) {
    case 'decision':
      return 'decided · ' + (by.model ?? 'the decision model');
    case 'extraction':
      return 'read · ' + (by.model ?? 'the extraction model');
    case 'code':
      return 'computed';
    case 'generation':
      return 'written · ' + (by.model ?? 'the generation model');
    case 'operator':
      return 'you';
  }
}

export const stageLabel = (shape: string): string => shape.charAt(0).toUpperCase() + shape.slice(1);

// A person answering a gate, or stopping a job, acts on the stream as an operator.
export const OPERATOR: Producer = {kind: 'operator'};

const firstSentence = (text: string): string => {
  const sentence = text.split(/(?<=[.!?])\s/, 1)[0] ?? text;
  return sentence.replace(/[.!?]$/, '');
};

export interface JobStateLine {
  text: string;
  tone?: 'done' | 'stopped' | 'error';
}

export function jobStateLine(state: JobState): JobStateLine {
  if (state.error) return {text: 'Stream error', tone: 'error'};
  if (!state.frame) return {text: ''};
  if (state.ended) {
    const tone = state.ended.outcome === 'done' ? 'done'
      : state.ended.outcome === 'stopped' ? 'stopped'
      : 'error';
    if (state.ended.outcome === 'done') {
      return {
        text: `Done · ${metCriteriaCount(state)} of ${state.criteria.length} criteria met`,
        tone: 'done',
      };
    }
    if (state.ended.outcome === 'refused') return {text: 'Refused', tone};
    return {text: firstSentence(state.ended.reason ?? 'Stopped'), tone};
  }
  if (pendingGate(state)) return {text: 'Waiting for your approval'};
  if (openRequests(state).length > 0) return {text: 'Waiting for your answer'};
  const applying = state.regions.some((region) => region.gate?.answer?.answer === 'approved' && region.readback === null);
  if (applying) return {text: 'Applying in sandbox'};
  return {text: 'Working'};
}

// A number a person reads on the canvas: thousands separators, and fractions shown to
// four places without trailing zeros (a ramp of 0.25 stays 0.25; 110000 reads 110,000).
export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-US', {maximumFractionDigits: 4}).format(value);
}

// The same number, signed: the gap's direction is in the sign, so it is shown.
export function formatSigned(value: number): string {
  return (value > 0 ? '+' : '') + formatNumber(value);
}

// The state a stage line is drawn in. A stage that ended failed has its own state: it is not
// pending, and its mark says so.
export type StageDisplayState = 'pending' | 'active' | 'done' | 'stopped' | 'failed';

export function stageDisplayState(stageState: Pick<StageState, 'started' | 'outcome'> | undefined): StageDisplayState {
  if (stageState?.started !== true) return 'pending';
  switch (stageState.outcome) {
    case 'complete': return 'done';
    case 'active': return 'active';
    case 'stopped': return 'stopped';
    case 'failed': return 'failed';
    default: return 'pending';
  }
}

// The headline of a teaching check, taken from the answers and from whether each case was unseen:
// a pass needs both, and a failed check says which part failed.
export function teachingHeadline(view: Pick<TeachingView, 'verdict' | 'cases'>): string {
  switch (view.verdict) {
    case 'passes':
      return 'The colleague classified every case as the definition does, and every case was unseen.';
    case 'wrong-answer':
      return 'The colleague did not classify every case as the definition does.';
    case 'seen-case': {
      const seen = view.cases.find((entry) => !entry.unseen)?.finding ?? 'a case was not unseen';
      return 'Every answer agreed with the definition, but ' + seen + '.';
    }
    case 'both': {
      const seen = view.cases.find((entry) => !entry.unseen)?.finding ?? 'a case was not unseen';
      return 'The colleague did not classify every case as the definition does, and ' + seen + '.';
    }
  }
}

// What one version of a check says about the failures in its replay. A version with no replay
// says so, and says nothing else.
export function firingWords(firing: Pick<AlertVersionFiringView, 'version' | 'replayed' | 'firesInEveryRun' | 'firesOutside'>): string {
  if (!firing.replayed) return 'Version ' + firing.version + ': not replayed yet';
  const outside = firing.firesOutside.length ? ' · fires outside a failure at ' + firing.firesOutside.length + ' hours' : ' · fires nowhere outside a failure';
  if (firing.firesInEveryRun === null) return 'Version ' + firing.version + ': the replay holds no failure' + outside;
  return 'Version ' + firing.version + ': ' + (firing.firesInEveryRun ? 'fires within every failure' : 'stays quiet through a failure') + outside;
}

// A sentence's claims result; a sentence the claims check has no entry for was not checked.
export function claimResultWords(supported: boolean | undefined): string {
  return supported === undefined ? 'not checked' : supported ? 'supported' : 'not supported';
}

// Who gave a recorded value: code from the records, or the person who typed it.
export const recordedWho = (by: Producer): string => producerLabel(by);
