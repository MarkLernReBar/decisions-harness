// What stands behind a value on the canvas: who made it, the criterion it serves, why, and the
// records it came from (ADR 0018, DESIGN.md "Evidence inspector"). Pure: it reads a JobState and
// returns plain data. It never invents a producer, a receipt or a criterion. When the store does
// not keep one, the view says exactly what is missing in `gaps`.
//
// Every producer shown is the item's own: the `by` of the op that made it, as the store keeps it
// (rows, events and causes beside their region, a check with its evidence, a read-back with its
// values). A receipt the stream does not give is a gap, said in words.
import type {Producer, Receipt} from '../../contracts/stream.ts';
import {
  figuresOfRegion, ledgerRows, recordedViews, draftsForRegion, factsForRegion,
  type JobState, type RegionState,
} from '../../stream/store.ts';
import {provenanceOf, type Provenance} from '../provenance.ts';

// ------------------------------------------------------------------------------------ targets

export type EvidenceTarget =
  | {kind: 'row'; regionId: string; place: string}
  | {kind: 'recorded'; index: number; field: string}
  | {kind: 'cause'; regionId: string; causeId: string}
  | {kind: 'event'; regionId: string; eventId: string}
  | {kind: 'criterion'; criterionId: string}
  | {kind: 'write'; regionId: string; object: string; recordId: string; field: string}
  | {kind: 'readback'; regionId: string}
  | {kind: 'case'; regionId: string; definitionId: string; version: number; caseId: string}
  | {kind: 'claim'; regionId: string; draftId: string; index: number}
  | {kind: 'fact'; factId: string}
  | {kind: 'figure'; key: string};

export type EvidenceKind = EvidenceTarget['kind'];

const SEPARATOR = '/';
const part = (value: string | number): string => encodeURIComponent(String(value));

// The value of a `data-evidence` attribute. Every part is percent-encoded, so the separator
// never appears inside one.
export function encodeTarget(target: EvidenceTarget): string {
  switch (target.kind) {
    case 'row': return [target.kind, part(target.regionId), part(target.place)].join(SEPARATOR);
    case 'recorded': return [target.kind, part(target.index), part(target.field)].join(SEPARATOR);
    case 'cause': return [target.kind, part(target.regionId), part(target.causeId)].join(SEPARATOR);
    case 'event': return [target.kind, part(target.regionId), part(target.eventId)].join(SEPARATOR);
    case 'criterion': return [target.kind, part(target.criterionId)].join(SEPARATOR);
    case 'write': return [target.kind, part(target.regionId), part(target.object), part(target.recordId), part(target.field)].join(SEPARATOR);
    case 'readback': return [target.kind, part(target.regionId)].join(SEPARATOR);
    case 'case': return [target.kind, part(target.regionId), part(target.definitionId), part(target.version), part(target.caseId)].join(SEPARATOR);
    case 'claim': return [target.kind, part(target.regionId), part(target.draftId), part(target.index)].join(SEPARATOR);
    case 'fact': return [target.kind, part(target.factId)].join(SEPARATOR);
    case 'figure': return [target.kind, part(target.key)].join(SEPARATOR);
  }
}

const whole = (text: string): number | null => (/^(0|[1-9]\d*)$/.test(text) ? Number(text) : null);

// The target a `data-evidence` string names, or null when the string is not one (an unknown kind,
// the wrong number of parts, a part that does not decode, a count that is not a whole number).
export function decodeTarget(text: string): EvidenceTarget | null {
  const parts = text.split(SEPARATOR);
  let decoded: string[];
  try {
    decoded = parts.map((piece) => decodeURIComponent(piece));
  } catch {
    return null;
  }
  const [kind, a, b, c, d] = decoded;
  const arity = decoded.length - 1;
  switch (kind) {
    case 'row': return arity === 2 ? {kind, regionId: a!, place: b!} : null;
    case 'recorded': {
      const index = whole(a ?? '');
      return arity === 2 && index !== null ? {kind, index, field: b!} : null;
    }
    case 'cause': return arity === 2 ? {kind, regionId: a!, causeId: b!} : null;
    case 'event': return arity === 2 ? {kind, regionId: a!, eventId: b!} : null;
    case 'criterion': return arity === 1 ? {kind, criterionId: a!} : null;
    case 'write': return arity === 4 ? {kind, regionId: a!, object: b!, recordId: c!, field: d!} : null;
    case 'readback': return arity === 1 ? {kind, regionId: a!} : null;
    case 'case': {
      const version = whole(c ?? '');
      return arity === 4 && version !== null ? {kind, regionId: a!, definitionId: b!, version, caseId: d!} : null;
    }
    case 'claim': {
      const index = whole(c ?? '');
      return arity === 3 && index !== null ? {kind, regionId: a!, draftId: b!, index} : null;
    }
    case 'fact': return arity === 1 ? {kind, factId: a!} : null;
    case 'figure': return arity === 1 ? {kind, key: a!} : null;
    default: return null;
  }
}

export const sameTarget = (a: EvidenceTarget, b: EvidenceTarget): boolean => encodeTarget(a) === encodeTarget(b);

// ---------------------------------------------------------------------------------------- views

export interface EvidenceProducer {
  by: Producer;
  word: Provenance;
}

// Something the state does not carry, said exactly.
export interface EvidenceGap {
  about: 'receipts' | 'producer' | 'criterion';
  text: string;
}

export interface EvidenceView {
  target: EvidenceTarget;
  kindLabel: string;
  title: string;
  value: string | null;
  decision: string | null;
  producer: EvidenceProducer | null;
  // Only when the stream says which criterion this serves (a request names it; a fields-recorded
  // check names its subject and fields). Never guessed.
  criterion: {id: string; text: string} | null;
  reason: string | null;
  receipts: Receipt[];
  // Other targets citing a record this one cites, in canvas order. A record is its source and
  // its record id: two sources can number their records alike.
  alsoCitedBy: EvidenceTarget[];
  gaps: EvidenceGap[];
  // Values to mark in a receipt's excerpt: by the receipt's field, then this target's own value.
  fieldValues: Record<string, string>;
  ownValue: string | null;
}

interface Entry {
  target: EvidenceTarget;
  key: string;
  group: string;
  decision: string | null;
  view: Omit<EvidenceView, 'alsoCitedBy'>;
  records: string[];
}

interface EvidenceIndex {
  entries: Map<string, Entry>;
  citedBy: Map<string, EvidenceTarget[]>;
}

const KIND_LABELS: Record<EvidenceKind, string> = {
  row: 'Ledger row',
  recorded: 'Recorded value',
  cause: 'Ranked cause',
  event: 'Timeline event',
  criterion: 'Criterion',
  write: 'Write',
  readback: 'Read-back',
  case: 'Classified case',
  claim: 'Draft claim',
  fact: 'Brief fact',
  figure: 'Figure',
};

const scalarWords = (value: string | number | boolean | null): string => (typeof value === 'string' ? value : JSON.stringify(value));

const recordKey = (receipt: Receipt): string | null => (receipt.recordId === undefined ? null : receipt.sourceId + '\u0000' + receipt.recordId);

const NO_RECEIPTS = 'The stream gives this no receipts.';

interface Draft {
  target: EvidenceTarget;
  group: string;
  title: string;
  value: string | null;
  decision?: string | null;
  producer: EvidenceProducer | null;
  criterion?: {id: string; text: string} | null;
  reason?: string | null;
  receipts: readonly Receipt[];
  fieldValues?: Record<string, string>;
  ownValue?: string | null;
  gaps?: EvidenceGap[];
}

const opProducer = (by: Producer): EvidenceProducer => ({by, word: provenanceOf(by)});

function buildIndex(state: JobState): EvidenceIndex {
  const entries = new Map<string, Entry>();
  const add = (draft: Draft): void => {
    const gaps: EvidenceGap[] = [...(draft.gaps ?? [])];
    if (draft.receipts.length === 0 && !gaps.some((gap) => gap.about === 'receipts')) gaps.push({about: 'receipts', text: NO_RECEIPTS});
    if (draft.producer === null && !gaps.some((gap) => gap.about === 'producer')) gaps.push({about: 'producer', text: 'The state does not say who made this.'});
    const key = encodeTarget(draft.target);
    entries.set(key, {
      target: draft.target,
      key,
      group: draft.group,
      decision: draft.decision ?? null,
      records: [...new Set(draft.receipts.flatMap((receipt) => recordKey(receipt) ?? []))],
      view: {
        target: draft.target,
        kindLabel: KIND_LABELS[draft.target.kind],
        title: draft.title,
        value: draft.value,
        decision: draft.decision ?? null,
        producer: draft.producer,
        criterion: draft.criterion ?? null,
        reason: draft.reason ?? null,
        receipts: draft.receipts.map((receipt) => ({...receipt})),
        gaps,
        fieldValues: draft.fieldValues ?? {},
        ownValue: draft.ownValue ?? null,
      },
    });
  };

  // The contract: what the job must show, in the spine, before the work.
  for (const criterion of state.criteria) {
    const checked = state.checked[criterion.id];
    if (checked === undefined) continue;
    add({
      target: {kind: 'criterion', criterionId: criterion.id},
      group: 'criteria',
      title: criterion.text,
      value: checked.met ? 'Met' : 'Not met',
      decision: checked.met ? 'met' : 'not met',
      producer: opProducer(checked.by),
      criterion: {id: criterion.id, text: criterion.text},
      reason: checked.note ?? null,
      receipts: checked.evidence,
    });
  }

  const recorded = recordedViews(state);
  const regionOf = (id: string): RegionState | undefined => state.regions.find((region) => region.spec.regionId === id);

  for (const flow of state.flow) {
    if (flow.kind === 'recorded') {
      const view = recorded[flow.index];
      if (!view) continue;
      const op = state.recorded[flow.index]!;
      for (const value of view.values) {
        add({
          target: {kind: 'recorded', index: flow.index, field: value.field},
          group: 'recorded:' + flow.index,
          title: view.subject + ' · ' + value.field,
          value: value.value,
          producer: opProducer(op.by),
          criterion: view.criterionId !== null && view.criterionText !== null ? {id: view.criterionId, text: view.criterionText} : null,
          receipts: value.receipts,
          fieldValues: {[value.field]: value.value},
          ownValue: value.value,
        });
      }
      continue;
    }
    if (flow.kind !== 'region') continue;
    const region = regionOf(flow.regionId);
    if (!region) continue;
    const regionId = region.spec.regionId;
    const kind = region.spec.kind;

    if (kind === 'ledger') {
      const rows = ledgerRows(region);
      // A row is titled by its record cell. When two rows of one ledger share it (two contacts at
      // one company), each takes the stream's own key for it, which names them apart.
      const recordOf = (row: (typeof rows)[number]): string => row.cells[0] || row.key;
      const shared = new Map<string, number>();
      for (const row of rows) shared.set(recordOf(row), (shared.get(recordOf(row)) ?? 0) + 1);
      for (const row of rows) {
        if (row.resolved === null) continue;
        add({
          target: {kind: 'row', regionId, place: row.place},
          group: regionId,
          title: shared.get(recordOf(row))! > 1 ? row.key : recordOf(row),
          // The decided label and the reason also sit in the cells; the view says each once.
          value: row.cells.slice(1).filter((cell) => cell !== row.resolved!.disposition && cell !== row.resolved!.reason && cell !== '').join(' · ') || null,
          decision: row.resolved.disposition ?? null,
          // ledgerRows hands back the store's own row, so its place in rows names its producer.
          producer: opProducer(region.rowBy[region.rows.indexOf(row.resolved)]!),
          reason: row.resolved.reason ?? null,
          receipts: row.resolved.receipts ?? [],
          ownValue: row.cells[0] || row.key,
        });
      }
    } else if (kind === 'timeline') {
      for (const event of region.events) {
        const marked = region.divergence?.eventId === event.eventId;
        add({
          target: {kind: 'event', regionId, eventId: event.eventId},
          group: regionId,
          title: event.when + ' · ' + event.source,
          value: event.text,
          decision: marked ? 'first divergence' : null,
          producer: opProducer(region.eventBy[event.eventId]!),
          reason: marked ? region.divergence!.note : null,
          receipts: event.receipts,
        });
      }
    } else if (kind === 'causes') {
      region.causes.forEach((cause, at) => {
        add({
          target: {kind: 'cause', regionId, causeId: cause.causeId},
          group: regionId,
          title: 'Cause ' + (at + 1) + (cause.probability !== undefined ? ' · ' + Math.round(cause.probability * 100) + '%' : ''),
          value: cause.text,
          producer: opProducer(region.causeBy[cause.causeId]!),
          receipts: cause.receipts,
        });
      });
    } else if (kind === 'figure') {
      for (const figure of figuresOfRegion(state, regionId)) {
        const value = String(figure.value) + (figure.unit ? ' ' + figure.unit : '');
        add({
          target: {kind: 'figure', key: figure.key},
          group: regionId,
          title: figure.label,
          value,
          producer: opProducer(figure.by),
          reason: figure.previousValue !== null ? 'Rolled from ' + figure.previousValue + ' when its records changed.' : null,
          receipts: figure.construction.flatMap((step) => step.receipts),
          ownValue: String(figure.value),
        });
      }
    } else if (kind === 'brief') {
      for (const entry of factsForRegion(state, regionId)) {
        add({
          target: {kind: 'fact', factId: entry.fact.factId},
          group: regionId,
          title: 'Fact ' + entry.fact.factId,
          value: entry.fact.text,
          producer: opProducer(entry.by),
          receipts: entry.fact.receipts,
        });
      }
    } else if (kind === 'draft') {
      for (const draft of draftsForRegion(state, regionId)) {
        const claims = draft.claims;
        if (!claims) continue;
        const supported = new Map(claims.op.sentences.map((sentence) => [sentence.index, sentence.supported] as const));
        draft.latest.op.sentences.forEach((sentence, index) => {
          const verdict = supported.get(index);
          if (verdict === undefined) return;
          const gaps: EvidenceGap[] = [];
          const receipts: Receipt[] = [];
          if (!sentence.cites.length) gaps.push({about: 'receipts', text: 'This sentence cites no fact, so it has no receipts.'});
          for (const factId of sentence.cites) {
            const fact = state.facts[factId];
            if (fact) receipts.push(...fact.fact.receipts);
            else gaps.push({about: 'receipts', text: 'Fact ' + factId + ' was never settled, so it has no receipts.'});
          }
          add({
            target: {kind: 'claim', regionId, draftId: draft.draftId, index},
            group: regionId,
            title: 'Sentence ' + (index + 1) + ' of ' + draft.latest.op.title,
            value: sentence.text,
            decision: verdict ? 'supported' : 'not supported',
            producer: opProducer(claims.by),
            reason: sentence.cites.length ? 'Checked against the facts it cites: ' + sentence.cites.join(', ') + '.' : null,
            receipts,
            gaps,
          });
        });
      }
    } else if (kind === 'cases') {
      for (const classified of state.classifications) {
        if (classified.regionId !== regionId) continue;
        for (const one of classified.op.cases) {
          add({
            target: {kind: 'case', regionId, definitionId: classified.op.definitionId, version: classified.definitionVersion, caseId: one.caseId},
            group: regionId,
            title: one.label,
            value: Object.entries(one.facts).map(([field, fact]) => field + ': ' + String(fact)).join(' · ') || null,
            decision: one.classId,
            producer: opProducer(classified.by),
            reason: 'Classified under version ' + classified.definitionVersion + ' of definition ' + classified.op.definitionId + '.',
            receipts: one.receipts,
            fieldValues: Object.fromEntries(Object.entries(one.facts).filter(([, fact]) => fact !== null && fact !== '').map(([field, fact]) => [field, String(fact)])),
          });
        }
      }
    } else if (kind === 'write-set') {
      if (region.gate) {
        const gate = region.gate;
        const answer = gate.answer?.answer ?? 'awaiting approval';
        for (const write of gate.requested.preview.writes) {
          add({
            target: {kind: 'write', regionId, object: write.object, recordId: write.recordId, field: write.field},
            group: regionId,
            title: write.object + '.' + write.field + ' · ' + write.recordId,
            value: scalarWords(write.before) + ' → ' + scalarWords(write.after),
            decision: answer,
            producer: opProducer(gate.requested.by),
            reason: gate.requested.action.summary,
            receipts: [],
            fieldValues: {[write.field]: scalarWords(write.after)},
            ownValue: scalarWords(write.after),
            gaps: [{about: 'receipts', text: 'A write carries no receipts in the stream: it names the place, the value before and the value after.'}],
          });
        }
      }
      if (region.readback && region.readback.stageId === region.stageId) addReadback(add, region);
    }
    if (kind === 'readback' && region.readback) addReadback(add, region);
  }

  const citedBy = new Map<string, EvidenceTarget[]>();
  const holders = new Map<string, string[]>();
  for (const entry of entries.values()) for (const record of entry.records) holders.set(record, [...(holders.get(record) ?? []), entry.key]);
  const order = new Map([...entries.keys()].map((key, at) => [key, at] as const));
  for (const entry of entries.values()) {
    const others = new Set<string>();
    for (const record of entry.records) for (const key of holders.get(record) ?? []) if (key !== entry.key) others.add(key);
    citedBy.set(entry.key, [...others].sort((a, b) => order.get(a)! - order.get(b)!).map((key) => entries.get(key)!.target));
  }
  return {entries, citedBy};
}

function addReadback(add: (draft: Draft) => void, region: RegionState): void {
  const readback = region.readback!;
  add({
    target: {kind: 'readback', regionId: region.spec.regionId},
    group: region.spec.regionId,
    title: 'Read back from the destination',
    value: readback.checked + ' places checked · ' + readback.differences.length + (readback.differences.length === 1 ? ' difference' : ' differences'),
    decision: readback.matches ? 'matches' : 'does not match',
    producer: opProducer(readback.by),
    reason: null,
    receipts: [],
    gaps: [{about: 'receipts', text: 'A read-back carries no receipts in the stream: it carries the values it read and the differences.'}],
  });
}

const cache = new WeakMap<JobState, EvidenceIndex>();
const indexOf = (state: JobState): EvidenceIndex => {
  let index = cache.get(state);
  if (!index) {
    index = buildIndex(state);
    cache.set(state, index);
  }
  return index;
};

// ---------------------------------------------------------------------------------- selectors

// Every inspectable thing, in canvas order: the contract first, then the flow as the stream
// opened it.
export function evidenceTargets(state: JobState): EvidenceTarget[] {
  return [...indexOf(state).entries.values()].map((entry) => entry.target);
}

// Where a target sits on the canvas, in the canvas's own words: the stage's number and the heading
// of the card it is in ("Stage 4: Fixed rule · known failures and prospects"), or "Done when" for a
// criterion of the contract. One record can sit in two cards under the same title (a registrant in
// the first screen and in the fixed rule's screen); the place tells them apart, in the inspector
// and in its "Also cited by" list. Null when the state does not say where.
export function placeName(state: JobState, target: EvidenceTarget): string | null {
  const inStage = (stageId: string | null, heading: string): string => {
    const at = stageId === null ? -1 : state.stages.findIndex((stage) => stage.stageId === stageId);
    return at >= 0 ? 'Stage ' + (at + 1) + ': ' + heading : heading;
  };
  if (target.kind === 'criterion') return 'Done when';
  if (target.kind === 'recorded') {
    const view = recordedViews(state)[target.index];
    return view ? inStage(view.stageId, 'Recorded · ' + view.subject) : null;
  }
  const group = indexOf(state).entries.get(encodeTarget(target))?.group;
  const region = group === undefined ? undefined : state.regions.find((candidate) => candidate.spec.regionId === group);
  return region ? inStage(region.stageId, region.spec.title) : null;
}

// How an item reads in a list of items (the inspector's "Also cited by"): its kind, its title, its
// place, and for a recorded value the value too. A recorded value is titled by its question and
// field, which every answer to that question shares (one answer per exception), so its value is
// what names it.
export interface Listing {
  kind: string;
  title: string;
  value: string | null;
  place: string | null;
}

export function listingOf(state: JobState, target: EvidenceTarget): Listing | null {
  const view = evidenceOf(state, target);
  if (!view) return null;
  return {kind: view.kindLabel, title: view.title, value: target.kind === 'recorded' ? view.value : null, place: placeName(state, target)};
}

export function evidenceOf(state: JobState, target: EvidenceTarget): EvidenceView | null {
  const index = indexOf(state);
  const key = encodeTarget(target);
  const entry = index.entries.get(key);
  if (!entry) return null;
  return {...entry.view, alsoCitedBy: index.citedBy.get(key) ?? []};
}

// The producer of the item itself. What a region tags `data-by` with.
export function exactProducerOf(state: JobState, target: EvidenceTarget): Producer | undefined {
  return indexOf(state).entries.get(encodeTarget(target))?.view.producer?.by;
}

// The group a target belongs to for the keys: its region, or the block or list it sits in.
export const evidenceGroup = (state: JobState, target: EvidenceTarget): string | null =>
  indexOf(state).entries.get(encodeTarget(target))?.group ?? null;

// The decision N follows: a row's outcome, a case's class, a claim's verdict, a write's answer.
export const evidenceDecision = (state: JobState, target: EvidenceTarget): string | null =>
  indexOf(state).entries.get(encodeTarget(target))?.decision ?? null;

// ↑ (-1) and ↓ (1): the previous or next target of `order` in the same group as `from`. At the
// end of the group it stays where it is.
export function stepTarget(state: JobState, order: readonly EvidenceTarget[], from: EvidenceTarget, step: -1 | 1): EvidenceTarget {
  const group = evidenceGroup(state, from);
  const same = order.filter((target) => evidenceGroup(state, target) === group);
  const at = same.findIndex((target) => sameTarget(target, from));
  if (at === -1) return from;
  return same[at + step] ?? from;
}

// N: the next target in the same group with the same decision, wrapping to the first. With no
// decision, or no other target that shares it, it stays where it is.
export function nextWithSameDecision(state: JobState, order: readonly EvidenceTarget[], from: EvidenceTarget): EvidenceTarget {
  const decision = evidenceDecision(state, from);
  if (decision === null) return from;
  const group = evidenceGroup(state, from);
  const same = order.filter((target) => evidenceGroup(state, target) === group && evidenceDecision(state, target) === decision);
  const at = same.findIndex((target) => sameTarget(target, from));
  if (at === -1 || same.length < 2) return from;
  return same[(at + 1) % same.length]!;
}

// The material a source id names, when the job's frame lists it.
export const sourceTitle = (state: JobState, sourceId: string): string | null =>
  state.frame?.material.find((material) => material.id === sourceId)?.title ?? null;

// An excerpt split so the cited value can be marked. The first non-empty candidate found in the
// excerpt (ignoring case) is marked wherever it occurs; the text is never changed.
export interface ExcerptPart {
  text: string;
  marked: boolean;
}

export function markExcerpt(excerpt: string, candidates: ReadonlyArray<string | null | undefined>): ExcerptPart[] {
  const lower = excerpt.toLowerCase();
  for (const candidate of candidates) {
    if (!candidate) continue;
    const needle = candidate.toLowerCase();
    // Lower-casing can change a string's length (some letters); then the offsets would drift.
    if (lower.length !== excerpt.length || !lower.includes(needle)) continue;
    const parts: ExcerptPart[] = [];
    let from = 0;
    for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
      if (at > from) parts.push({text: excerpt.slice(from, at), marked: false});
      parts.push({text: excerpt.slice(at, at + needle.length), marked: true});
      from = at + needle.length;
    }
    if (from < excerpt.length) parts.push({text: excerpt.slice(from), marked: false});
    return parts;
  }
  return [{text: excerpt, marked: false}];
}
