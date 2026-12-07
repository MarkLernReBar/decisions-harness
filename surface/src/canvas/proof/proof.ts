// The proof sheet's content (ADR 0018), as plain data. No React, no DOM: ProofSheet draws it and
// proofMarkdown writes the same content as text, so the two cannot disagree.
//
// Everything here is read from the job state, which keeps the producer of every item (the `by`
// of the op that made it) and each check's evidence. A value the state does not hold is never
// filled in. The time taken is not shown: no op carries a timestamp (`at` exists only on a
// timeline event, which is the record's time, and the runtime sends no `stage.ended.ms`).
// `proofItems` is the one place that lists value-bearing things.
import type {Criterion, Producer, Receipt} from '../../contracts/stream.ts';
import {placeWords} from '../../contracts/stream.ts';
import {
  changeViews, findRegion, metCriteriaCount,
  type CheckedCriterion, type HandoffPreparedOp, type JobEndState, type JobState, type RegionState,
} from '../../stream/store.ts';
import {provenanceOf, PROVENANCES, type Provenance} from '../provenance.ts';

// A state whose job has ended: the only state a proof sheet is made from.
export type EndedJob = JobState & {ended: JobEndState};
export const hasEnded = (state: JobState): state is EndedJob => state.ended !== null;

export type Outcome = JobEndState['outcome'];
export type ScalarText = string | number | boolean | null;

// ----------------------------------------------------------------------------------- items

export type ProofItemKind =
  | 'row' | 'recorded' | 'cause' | 'event' | 'criterion' | 'write' | 'readback' | 'case' | 'claim' | 'fact'
  | 'figure' | 'handoff' | 'gate' | 'gate-answer' | 'request-answer' | 'definition' | 'draft' | 'check'
  | 'replay' | 'reconciliation' | 'scenario-change';

// How the producer of an item is known: the op's own `by` the store kept (`op`), or the only
// producer the contract lets give that answer or write (`contract`).
export type ProducerBasis = 'op' | 'contract';

export interface ProofItem {
  id: string;
  kind: ProofItemKind;
  label: string;
  by: Producer;
  provenance: Provenance;
  basis: ProducerBasis;
  stageId?: string;
  regionId?: string;
  criterionId?: string;
}

const CODE: Producer = {kind: 'code'};
const OPERATOR: Producer = {kind: 'operator'};

const clip = (text: string, length = 90): string => (text.length > length ? text.slice(0, length - 1) + '…' : text);

export function proofItems(state: JobState): ProofItem[] {
  const items: ProofItem[] = [];
  const add = (item: Omit<ProofItem, 'provenance' | 'basis'> & {basis?: ProducerBasis}): void => {
    items.push({...item, basis: item.basis ?? 'op', provenance: provenanceOf(item.by)});
  };

  for (const region of state.regions) {
    const regionId = region.spec.regionId;
    const stage = region.stageId ?? undefined;
    region.rows.forEach((row, position) => {
      // A row carries a disposition when it was decided rather than copied.
      if (row.disposition === undefined) return;
      add({id: `row:${regionId}:${row.index ?? row.key ?? position}`, kind: 'row', label: `${row.key ?? 'row ' + (row.index ?? position)} → ${row.disposition}`, by: region.rowBy[position]!, regionId, ...(stage ? {stageId: stage} : {})});
    });
    for (const event of region.events) add({id: `event:${event.eventId}`, kind: 'event', label: clip(event.text), by: region.eventBy[event.eventId]!, regionId, ...(stage ? {stageId: stage} : {})});
    for (const cause of region.causes) add({id: `cause:${cause.causeId}`, kind: 'cause', label: clip(cause.text), by: region.causeBy[cause.causeId]!, regionId, ...(stage ? {stageId: stage} : {})});
    if (region.gate) {
      const {requested, answer} = region.gate;
      add({id: `gate:${requested.gateId}`, kind: 'gate', label: clip(requested.action.summary), by: requested.by, regionId, stageId: requested.stageId});
      // The reducer holds a gate's answer to the operator, so no other producer can have given it.
      if (answer) add({id: `gate-answer:${requested.gateId}`, kind: 'gate-answer', label: `${answer.answer}: ${clip(requested.action.summary, 70)}`, by: OPERATOR, basis: 'contract', regionId, stageId: requested.stageId});
      // write.applied comes from code and from nothing else (boundary.ts); the store does not keep its op.
      if (region.applied !== null) add({id: `write:${requested.gateId}`, kind: 'write', label: `${region.applied} applied: ${clip(requested.action.summary, 70)}`, by: CODE, basis: 'contract', regionId, stageId: requested.stageId});
      if (region.readback) add({id: `readback:${requested.gateId}`, kind: 'readback', label: region.readback.matches ? `read back, matches (${region.readback.checked} checked)` : `read back, differs (${region.readback.differences.length})`, by: region.readback.by, regionId, stageId: region.readback.stageId ?? requested.stageId});
    }
  }

  state.recorded.forEach((op, index) => {
    for (const value of op.values) {
      add({id: `recorded:${index}:${value.field}`, kind: 'recorded', label: `${op.subject} · ${value.field}: ${clip(value.value, 60)}`, by: op.by, stageId: op.stageId});
    }
  });

  for (const criterion of state.criteria) {
    const entry: CheckedCriterion | undefined = state.checked[criterion.id];
    if (!entry) continue;
    add({id: `criterion:${criterion.id}`, kind: 'criterion', label: `${criterion.text} (${entry.met ? 'met' : 'not met'})`, by: entry.by, criterionId: criterion.id});
  }

  for (const request of state.requests) {
    if (!request.answer) continue;
    // Every answer to a request is the operator's (the reducer requires it).
    const answer = request.answer;
    const what = answer.kind === 'attest' ? (answer.met ? 'confirmed' : 'declined')
      : answer.values?.map((value) => `${value.field}: ${clip(value.value, 40)}`).join(', ') ?? answer.kind;
    add({id: `request-answer:${request.requested.requestId}`, kind: 'request-answer', label: `${clip(request.requested.prompt, 60)} → ${what}`, by: OPERATOR, basis: 'contract', stageId: request.requested.stageId, criterionId: request.requested.criterionId});
  }

  for (const figure of Object.values(state.figures)) {
    add({id: `figure:${figure.key}`, kind: 'figure', label: `${figure.label}: ${figure.value}${figure.unit ? ' ' + figure.unit : ''}`, by: figure.by, regionId: figure.regionId});
  }
  for (const reconciliation of Object.values(state.reconciliations)) {
    add({id: `reconciliation:${reconciliation.reconciliationId}`, kind: 'reconciliation', label: reconciliation.label, by: reconciliation.by, regionId: reconciliation.regionId});
  }
  for (const scenario of Object.values(state.scenarios)) {
    for (const change of scenario.changes) {
      add({id: `scenario-change:${change.changeId}`, kind: 'scenario-change', label: `${scenario.label}: ${change.stepId} → ${change.scenario ?? 'unset'}`, by: change.by, stageId: scenario.stageId});
    }
  }

  for (const definition of Object.values(state.definitions)) {
    for (const version of definition.versions) {
      add({id: `definition:${definition.definitionId}:${version.version}`, kind: 'definition', label: `${definition.definitionId} version ${version.version}`, by: version.by, regionId: version.regionId});
    }
  }
  for (const entry of state.classifications) {
    for (const classified of entry.op.cases) {
      add({id: `case:${entry.op.definitionId}:${entry.definitionVersion}:${classified.caseId}`, kind: 'case', label: `${classified.label} → ${classified.classId}`, by: entry.by, regionId: entry.regionId});
    }
  }
  for (const teaching of state.teachings) {
    for (const taught of teaching.op.cases) {
      add({id: `case:${teaching.op.definitionId}:taught:${taught.caseId}`, kind: 'case', label: `${taught.label} → ${taught.answer.classId} (colleague)`, by: teaching.by, regionId: teaching.regionId});
    }
  }
  for (const check of Object.values(state.checks)) {
    for (const version of check.versions) {
      add({id: `check:${check.checkId}:${version.version}`, kind: 'check', label: `${check.checkId} version ${version.version}`, by: version.by, regionId: version.regionId});
    }
  }
  state.replays.forEach((replay, index) => {
    add({id: `replay:${replay.op.checkId}:${index}`, kind: 'replay', label: `${replay.op.checkId} version ${replay.checkVersion} replayed`, by: replay.by, regionId: replay.regionId});
  });
  for (const fact of Object.values(state.facts)) {
    add({id: `fact:${fact.fact.factId}`, kind: 'fact', label: clip(fact.fact.text), by: fact.by, regionId: fact.regionId});
  }
  for (const draft of Object.values(state.drafts)) {
    for (const version of draft.versions) {
      add({id: `draft:${draft.draftId}:${version.version}`, kind: 'draft', label: `${version.op.title} version ${version.version}`, by: version.by, regionId: version.regionId});
    }
  }
  for (const claims of state.claims) {
    for (const sentence of claims.op.sentences) {
      add({id: `claim:${claims.op.draftId}:${claims.draftVersion}:${sentence.index}`, kind: 'claim', label: `${claims.op.draftId} sentence ${sentence.index + 1}: ${sentence.supported ? 'supported' : 'not supported'}`, by: claims.by});
    }
  }

  state.handoffs.forEach((handoff, index) => {
    add({id: `handoff:${handoff.handoffId}:${index}`, kind: 'handoff', label: `for ${handoff.recipients.join(', ')}`, by: handoff.by, stageId: handoff.stageId});
  });

  return items;
}

export type ProducerCounts = Record<Provenance, number>;

const countProducers = (items: readonly ProofItem[]): ProducerCounts => {
  const counts: ProducerCounts = {computed: 0, read: 0, decided: 0, written: 0, you: 0};
  for (const item of items) counts[item.provenance] += 1;
  return counts;
};

// Who has made the job's values so far, while it runs and after: the spine's meter and the
// sheet's bar count the same items.
export const producerCounts = (state: JobState): ProducerCounts => countProducers(proofItems(state));

// ------------------------------------------------------------------------------- the view

export type CriterionStatus = 'met' | 'not-met' | 'not-reached';

export interface ProofCriterion {
  id: string;
  text: string;
  basis: 'partner' | 'shape' | null;
  source: Criterion['source'];
  status: CriterionStatus;
  met: boolean | null;
  // Null: not checked.
  checkedBy: Provenance | null;
  evidence: Receipt[] | null;
  note: string | null;
}

export type StageEnd = 'complete' | 'stopped' | 'failed' | 'unfinished' | 'not-reached';

export interface ProofStage {
  stageId: string;
  title: string;
  shape: string;
  end: StageEnd;
}

export type ChangeReadback = 'found' | 'differs' | 'not-read' | 'no-readback';

export interface ProofChange {
  place: string;
  before: ScalarText;
  after: ScalarText;
  readback: ChangeReadback;
}

export interface ProofWrite {
  gateId: string;
  regionId: string;
  summary: string;
  destination: string;
  applied: number;
  changes: ProofChange[];
  readback: {matches: boolean; checked: number; differences: number} | null;
}

export interface ProofGate {
  gateId: string;
  summary: string;
  destination: string;
  status: 'approved' | 'declined' | 'unanswered';
  // Only an operator answers a gate.
  answeredBy: Provenance | null;
  applied: boolean;
}

export interface ProofHandoff {
  handoffId: string;
  stageTitle: string | null;
  recipients: string[];
  summary: string;
  carries: string;
  // The harness prepares a hand-off and never sends it (ADR 0013): no op says otherwise.
  sent: false;
}

export interface ProofKept {
  kind: ProofItemKind;
  count: number;
  text: string;
}

export interface ProofStop {
  reason: string | null;
  criteriaNotReached: ProofCriterion[];
  criteriaNotMet: ProofCriterion[];
  stagesNotReached: ProofStage[];
  stagesUnfinished: ProofStage[];
  kept: ProofKept[];
}

export interface ProofView {
  jobId: string;
  asked: string;
  libraryJob: string | null;
  outcome: Outcome;
  reason: string | null;
  met: number;
  total: number;
  // "6 of 6 criteria met", "Stopped · 3 of 6 criteria met".
  headline: string;
  criteria: ProofCriterion[];
  stages: ProofStage[];
  items: ProofItem[];
  producerCounts: ProducerCounts;
  writes: ProofWrite[];
  nothingWritten: boolean;
  gates: ProofGate[];
  handoffs: ProofHandoff[];
  // Null for a job that is done.
  stop: ProofStop | null;
}

const OUTCOME_WORD: Record<Outcome, string> = {done: 'Done', stopped: 'Stopped', failed: 'Failed', refused: 'Refused'};
export const outcomeWord = (outcome: Outcome): string => OUTCOME_WORD[outcome];

export const receiptId = (receipt: Receipt): string => (receipt.recordId ? `${receipt.sourceId}:${receipt.recordId}` : receipt.sourceId);

const plural = (count: number, one: string, many = one + 's'): string => `${count} ${count === 1 ? one : many}`;

const criterionOf = (state: JobState, criterion: Criterion): ProofCriterion => {
  const entry: CheckedCriterion | undefined = state.checked[criterion.id];
  return {
    id: criterion.id,
    text: criterion.text,
    basis: criterion.basis ?? null,
    source: criterion.source,
    status: entry === undefined ? 'not-reached' : entry.met ? 'met' : 'not-met',
    met: entry === undefined ? null : entry.met,
    checkedBy: entry === undefined ? null : provenanceOf(entry.by),
    evidence: entry === undefined ? null : [...entry.evidence],
    note: entry?.note ?? null,
  };
};

const stageOf = (state: JobState, stage: JobState['stages'][number]): ProofStage => {
  const progress = state.stageState[stage.stageId];
  const end: StageEnd = progress === undefined || !progress.started ? 'not-reached'
    : progress.outcome === 'active' ? 'unfinished'
    : progress.outcome;
  return {stageId: stage.stageId, title: stage.title, shape: stage.shape, end};
};

const writesOf = (state: JobState): ProofWrite[] => {
  const writes: ProofWrite[] = [];
  for (const region of state.regions) {
    if (!region.gate || region.applied === null) continue;
    const {requested} = region.gate;
    const views = changeViews(region.gate, region.readback).writes;
    writes.push({
      gateId: requested.gateId,
      regionId: region.spec.regionId,
      summary: requested.action.summary,
      destination: requested.action.destination,
      applied: region.applied,
      changes: views.map((view): ProofChange => ({
        place: placeWords(view.write),
        before: view.write.before,
        after: view.write.after,
        readback: region.readback === null ? 'no-readback' : view.readbackOk === null ? 'not-read' : view.readbackOk ? 'found' : 'differs',
      })),
      readback: region.readback ? {matches: region.readback.matches, checked: region.readback.checked, differences: region.readback.differences.length} : null,
    });
  }
  return writes;
};

const gatesOf = (state: JobState): ProofGate[] =>
  state.regions.flatMap((region: RegionState) => (region.gate ? [region.gate] : [])).map((gate) => ({
    gateId: gate.requested.gateId,
    summary: gate.requested.action.summary,
    destination: gate.requested.action.destination,
    status: gate.answer?.answer ?? 'unanswered',
    answeredBy: gate.answer ? provenanceOf(OPERATOR) : null,
    applied: state.regions.some((region) => region.gate?.requested.gateId === gate.requested.gateId && region.applied !== null),
  }));

const carriesOf = (state: JobState, handoff: HandoffPreparedOp): string => {
  const parts: string[] = [];
  if (handoff.regionId !== undefined) parts.push(findRegion(state, handoff.regionId)?.spec.title ?? handoff.regionId);
  if (handoff.keys !== undefined) {
    parts.push(`${plural(handoff.keys.length, 'row')} selected by outcome ${(handoff.outcomes ?? []).join(', ')}`);
  } else if (handoff.emptyBecause !== undefined) {
    parts.push(`nothing to hand over: ${handoff.emptyBecause}`);
  }
  return parts.join(' · ');
};

const handoffsOf = (state: JobState): ProofHandoff[] =>
  state.handoffs.map((handoff) => ({
    handoffId: handoff.handoffId,
    stageTitle: state.stages.find((stage) => stage.stageId === handoff.stageId)?.title ?? null,
    recipients: [...handoff.recipients],
    summary: handoff.summary,
    carries: carriesOf(state, handoff),
    sent: false,
  }));

const KEPT_NOUN: Partial<Record<ProofItemKind, [string, string]>> = {
  row: ['row decided', 'rows decided'],
  recorded: ['value recorded', 'values recorded'],
  cause: ['cause ranked', 'causes ranked'],
  event: ['event placed', 'events placed'],
  case: ['case classified', 'cases classified'],
  claim: ['claim checked', 'claims checked'],
  fact: ['fact settled', 'facts settled'],
  figure: ['figure settled', 'figures settled'],
  reconciliation: ['reconciliation', 'reconciliations'],
  definition: ['definition version', 'definition versions'],
  draft: ['draft version', 'draft versions'],
  check: ['check version', 'check versions'],
  handoff: ['hand-off prepared, not sent', 'hand-offs prepared, not sent'],
};

const keptOf = (items: readonly ProofItem[]): ProofKept[] => {
  const kept: ProofKept[] = [];
  for (const [kind, [one, many]] of Object.entries(KEPT_NOUN) as Array<[ProofItemKind, [string, string]]>) {
    const count = items.filter((item) => item.kind === kind).length;
    if (count > 0) kept.push({kind, count, text: `${count} ${count === 1 ? one : many}`});
  }
  return kept;
};

export function proofOf(state: EndedJob): ProofView {
  const ended = state.ended;
  const criteria = state.criteria.map((criterion) => criterionOf(state, criterion));
  const stages = state.stages.map((stage) => stageOf(state, stage));
  const items = proofItems(state);
  const writes = writesOf(state);
  const met = metCriteriaCount(state);
  const total = state.criteria.length;
  const count = `${met} of ${total} criteria met`;
  return {
    jobId: state.frame?.jobId ?? '',
    asked: state.frame?.request ?? '',
    libraryJob: state.frame?.libraryJob ?? null,
    outcome: ended.outcome,
    reason: ended.reason ?? null,
    met,
    total,
    headline: ended.outcome === 'done' ? count : `${outcomeWord(ended.outcome)} · ${count}`,
    criteria,
    stages,
    items,
    producerCounts: countProducers(items),
    writes,
    nothingWritten: writes.length === 0,
    gates: gatesOf(state),
    handoffs: handoffsOf(state),
    stop: ended.outcome === 'done' ? null : {
      reason: ended.reason ?? null,
      criteriaNotReached: criteria.filter((criterion) => criterion.status === 'not-reached'),
      criteriaNotMet: criteria.filter((criterion) => criterion.status === 'not-met'),
      stagesNotReached: stages.filter((stage) => stage.end === 'not-reached'),
      stagesUnfinished: stages.filter((stage) => stage.end === 'unfinished'),
      kept: keptOf(items),
    },
  };
}

// ------------------------------------------------------------------------------ Markdown

const STAGE_END_WORDS: Record<StageEnd, string> = {
  complete: 'complete', stopped: 'stopped', failed: 'failed', unfinished: 'unfinished', 'not-reached': 'not reached',
};
export const stageEndWords = (end: StageEnd): string => STAGE_END_WORDS[end];

const READBACK_WORDS: Record<ChangeReadback, string> = {
  found: 'found on read-back', differs: 'read-back differs', 'not-read': 'read-back did not read it', 'no-readback': 'no read-back',
};
export const readbackWords = (readback: ChangeReadback): string => READBACK_WORDS[readback];

export const scalarText = (value: ScalarText): string => (typeof value === 'string' ? JSON.stringify(value) : String(value));

export function proofMarkdown(view: ProofView): string {
  const lines: string[] = [];
  lines.push(`# Proof sheet: ${view.headline}`, '');
  if (view.asked) lines.push(`**Asked:** ${view.asked}`, '');
  if (view.reason) lines.push(`**${outcomeWord(view.outcome)}:** ${view.reason}`, '');

  lines.push(`## Criteria (${view.met} of ${view.total} met)`, '');
  for (const criterion of view.criteria) {
    const box = criterion.status === 'met' ? '[x]' : '[ ]';
    const bits: string[] = [];
    if (criterion.status === 'not-reached') bits.push('not reached');
    else if (criterion.status === 'not-met') bits.push('checked, not met');
    if (criterion.checkedBy) bits.push(`checked by ${criterion.checkedBy}`);
    if (criterion.evidence !== null) {
      bits.push(criterion.evidence.length === 0 ? 'no evidence receipts' : `evidence: ${criterion.evidence.map((receipt) => '`' + receiptId(receipt) + '`').join(', ')}`);
    }
    if (criterion.note) bits.push(`note: ${criterion.note}`);
    lines.push(`- ${box} ${criterion.text} (${criterion.id}) — ${bits.join('; ')}`);
  }
  lines.push('');

  if (view.stages.length) {
    lines.push('## Stages', '');
    for (const stage of view.stages) lines.push(`- ${stage.title} (${stage.shape}): ${stageEndWords(stage.end)}`);
    lines.push('');
  }

  lines.push(`## Who made it (${view.items.length} items)`, '');
  for (const word of PROVENANCES) if (view.producerCounts[word] > 0) lines.push(`- ${word}: ${view.producerCounts[word]}`);
  lines.push('');

  lines.push('## Writes', '');
  if (view.writes.length === 0) lines.push('Nothing was written.');
  for (const write of view.writes) {
    lines.push(`- ${write.summary} → ${write.destination} (gate ${write.gateId}, ${plural(write.applied, 'write')} applied)`);
    if (write.readback) lines.push(`  - Read-back: ${write.readback.matches ? 'matches' : 'differs'}, ${write.readback.checked} checked${write.readback.differences ? `, ${plural(write.readback.differences, 'difference')}` : ''}`);
    else lines.push('  - No read-back came back.');
    for (const change of write.changes) lines.push(`  - ${change.place}: ${scalarText(change.before)} → ${scalarText(change.after)} (${readbackWords(change.readback)})`);
  }
  lines.push('');

  if (view.gates.length) {
    lines.push('## Gates', '');
    for (const gate of view.gates) {
      const who = gate.answeredBy ? ` by ${gate.answeredBy}` : '';
      lines.push(`- ${gate.summary} → ${gate.destination}: ${gate.status}${who}${gate.status === 'approved' && !gate.applied ? ' (no write applied)' : ''}`);
    }
    lines.push('');
  }

  lines.push('## Hand-offs', '');
  if (view.handoffs.length === 0) lines.push('None prepared.');
  for (const handoff of view.handoffs) {
    lines.push(`- For ${handoff.recipients.join(', ')} — not sent. ${handoff.summary}${handoff.carries ? ` (${handoff.carries})` : ''}`);
  }
  lines.push('');

  if (view.stop) {
    lines.push(`## ${outcomeWord(view.outcome)}: what was not reached and what was kept`, '');
    if (view.stop.reason) lines.push(`Reason: ${view.stop.reason}`, '');
    if (view.stop.criteriaNotReached.length) {
      lines.push('Criteria not reached:');
      for (const criterion of view.stop.criteriaNotReached) lines.push(`- ${criterion.text} (${criterion.id})`);
      lines.push('');
    }
    if (view.stop.criteriaNotMet.length) {
      lines.push('Criteria checked and not met:');
      for (const criterion of view.stop.criteriaNotMet) lines.push(`- ${criterion.text} (${criterion.id})`);
      lines.push('');
    }
    if (view.stop.stagesNotReached.length) {
      lines.push('Stages not reached:');
      for (const stage of view.stop.stagesNotReached) lines.push(`- ${stage.title}`);
      lines.push('');
    }
    if (view.stop.stagesUnfinished.length) {
      lines.push('Stages unfinished:');
      for (const stage of view.stop.stagesUnfinished) lines.push(`- ${stage.title}`);
      lines.push('');
    }
    lines.push('Kept:');
    if (view.stop.kept.length === 0) lines.push('- No decided values, records or hand-offs were kept.');
    for (const kept of view.stop.kept) lines.push(`- ${kept.text}`);
    lines.push(view.nothingWritten ? '- Nothing was written.' : `- ${plural(view.writes.length, 'write')} applied, listed above.`);
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}
