// Writes the Phase 4 define, monitor and communicate replay streams into
// fixtures/streams/phase4/, one file per canvas path (ADR 0013). Run:
//   node scripts/write-phase4-streams.ts
//
// The four base streams are the fixtures the contract tests hold to the ADR. The variants bend
// one value each to show the canvas a state the base does not: a colleague's wrong class that
// stands, the same wrong class made good by a revised rule, a check that misses its failure, a
// draft rewritten with a sentence left out, and a claims check with one sentence unsupported.
// Every file passes checkStream, so the canvas replay is a valid stream.
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {CoreOp, Receipt} from '../src/contracts/stream.ts';
import {
  a08Ids, a08Stream, ADJUSTED_FIRED, a08Observations,
  e06Ids, e06SentencesA, e06Stream,
  n09Stream,
  n13Cases, n13Ids, n13Stream,
} from '../test/fixtures/define-monitor-communicate-stream.ts';
import {producers} from '../test/fixtures/sample-stream.ts';

const OUT_DIR = fileURLToPath(new URL('../fixtures/streams/phase4/', import.meta.url));
const {code, operator} = producers;

const clone = (ops: readonly CoreOp[]): CoreOp[] => JSON.parse(JSON.stringify(ops)) as CoreOp[];
const crm = (recordId: string, field?: string): Receipt => ({sourceId: 'crm', recordId, ...(field ? {field} : {})});
const at = (ops: readonly CoreOp[], name: CoreOp['op'], predicate: (op: CoreOp) => boolean = () => true): number => {
  const index = ops.findIndex((op) => op.op === name && predicate(op));
  if (index === -1) throw new Error('no ' + name + ' matching in the stream');
  return index;
};
const withCriteria = (met: Record<string, boolean>): Array<{criterionId: string; met: boolean}> =>
  Object.entries(met).map(([criterionId, value]) => ({criterionId, met: value}));

// ---------------------------------------------------------------- variant a: a wrong class stands
function teachFailStream(): CoreOp[] {
  const ops = clone(n13Stream());
  for (const op of ops) {
    if (op.op === 'fields.recorded' && op.requestId === n13Ids.request) op.values = [{field: 'class', value: 'renewal', receipts: []}];
    if (op.op === 'teaching.checked') op.cases = op.cases.map((entry) => ({...entry, answer: {classId: 'renewal', requestId: n13Ids.request}}));
    if (op.op === 'criterion.checked' && op.criterionId === n13Ids.criteria.teaching) {
      op.met = false;
      op.note = 'The colleague classified Birch Mills Plant Ogden as a renewal; the definition gives expansion, so the check stands until the rule or its examples change.';
    }
  }
  const ended = ops[at(ops, 'job.ended')]!;
  if (ended.op !== 'job.ended') throw new Error('unreachable');
  ended.outcome = 'stopped';
  ended.reason = 'Stopped: the teaching check failed and stands until the definition or its examples change.';
  ended.criteria = withCriteria({[n13Ids.criteria.classified]: true, [n13Ids.criteria.teaching]: false, [n13Ids.criteria.claims]: true, [n13Ids.criteria.sent]: true});
  return ops;
}

// ------------------------------------------------- variant b: the rule revised, the check good
function definitionAgainStream(): CoreOp[] {
  const base = n13Stream();
  const definitionOp = base[at(base, 'definition.set')]!;
  if (definitionOp.op !== 'definition.set') throw new Error('unreachable');
  const ops = clone(base);
  for (const op of ops) {
    if (op.op === 'fields.recorded' && op.requestId === n13Ids.request) op.values = [{field: 'class', value: 'renewal', receipts: []}];
    if (op.op === 'teaching.checked') op.cases = op.cases.map((entry) => ({...entry, answer: {classId: 'renewal', requestId: n13Ids.request}}));
    if (op.op === 'criterion.checked' && op.criterionId === n13Ids.criteria.teaching) {
      op.met = false;
      op.note = 'The colleague classified Birch Mills Plant Ogden as a renewal; the definition gives expansion.';
    }
  }
  const northwind = {
    caseId: 'northwind', label: 'Northwind Enterprises moved accounts mid-month',
    facts: {accountLevel: 'enterprise', ownContract: false, parentContract: false, seatsAdded: 0, transferredMidMonth: true},
    receipts: [crm('opp-n13-northwind')], classId: 'enterprise-plan',
  };
  const maple = {
    caseId: 'maple', label: 'Maple Plant Fresno, 8 seats, under Maple\'s contract',
    facts: {accountLevel: 'plant', ownContract: false, parentContract: true, seatsAdded: 8, transferredMidMonth: false},
    receipts: [crm('opp-n13-maple'), crm('acc-maple')], classId: 'expansion',
  };
  const revised: CoreOp[] = [
    {op: 'region.opened', stageId: n13Ids.stages.teach, region: {regionId: 'definition-again', kind: 'definition', title: 'Booking type, set again with a new class'}, by: code},
    {
      ...definitionOp,
      regionId: 'definition-again',
      classes: [...definitionOp.classes, {classId: 'enterprise-plan', label: 'Enterprise plan: an enterprise account moved mid-month', when: {field: 'accountLevel', op: 'eq', value: 'enterprise'}}],
    },
    {op: 'region.opened', stageId: n13Ids.stages.teach, region: {regionId: 'more-cases', kind: 'cases', title: 'Cases classified again'}, by: code},
    {op: 'cases.classified', regionId: 'more-cases', definitionId: n13Ids.definition, cases: [...n13Cases(), northwind], by: code},
    {
      op: 'input.requested', requestId: 'ask-classify-2', stageId: n13Ids.stages.teach, criterionId: n13Ids.criteria.teaching, kind: 'classify',
      prompt: 'Using the worked cases, which booking type is this deal?', definitionId: n13Ids.definition,
      case: {caseId: maple.caseId, label: maple.label, facts: maple.facts, receipts: maple.receipts}, by: code,
    },
    {op: 'fields.recorded', stageId: n13Ids.stages.teach, subject: 'maple', values: [{field: 'class', value: 'expansion', receipts: []}], requestId: 'ask-classify-2', by: operator},
    {op: 'teaching.checked', regionId: n13Ids.regions.teaching, definitionId: n13Ids.definition, cases: [{caseId: maple.caseId, label: maple.label, facts: maple.facts, receipts: maple.receipts, classId: maple.classId, answer: {classId: 'expansion', requestId: 'ask-classify-2'}}], by: code},
    {op: 'criterion.checked', criterionId: n13Ids.criteria.teaching, met: true, evidence: [crm('opp-n13-maple')], note: 'The rule now names enterprise mid-month moves, and the colleague classified the plant under its parent as an expansion.', by: code},
  ];
  const teachingCheck = at(ops, 'criterion.checked', (op) => op.op === 'criterion.checked' && op.criterionId === n13Ids.criteria.teaching);
  ops.splice(teachingCheck + 1, 0, ...revised);
  return ops;
}

// ---------------------------------------------------- variant c: a check that misses the failure
function checkMissesStream(): CoreOp[] {
  const ops = clone(a08Stream());
  for (const op of ops) {
    if (op.op === 'check.set' && op.regionId === a08Ids.regions.adjusted) op.persistence = 4;
    if (op.op === 'check.replayed' && op.regionId === a08Ids.regions.adjustedHistory) op.observations = a08Observations(ADJUSTED_FIRED.map(() => false));
    if (op.op === 'criterion.checked' && op.criterionId === a08Ids.criteria.fires) {
      op.met = false;
      op.note = 'The adjusted check waits four hours, longer than the outage, so it misses the failure.';
    }
  }
  const ended = ops[at(ops, 'job.ended')]!;
  if (ended.op !== 'job.ended') throw new Error('unreachable');
  ended.outcome = 'stopped';
  ended.reason = 'Stopped: the adjusted check waits longer than the failure it must catch.';
  ended.criteria = withCriteria({[a08Ids.criteria.fires]: false, [a08Ids.criteria.quiet]: true});
  return ops;
}

// ------------------------------------------- variant d: a rewrite, one sentence left out
function draftRewrittenStream(): CoreOp[] {
  const base = e06Stream();
  const ops = clone(base);
  const rewrite: CoreOp[] = [
    {op: 'draft.written', regionId: e06Ids.regions.drafts, draftId: e06Ids.drafts.a, title: 'Usage review before renewal', audience: ['the rep'], sentences: e06SentencesA().slice(0, 1), by: producers.prose},
    {op: 'claims.checked', draftId: e06Ids.drafts.a, sentences: [{index: 0, supported: true}], by: producers.decision},
  ];
  const secondClaims = at(ops, 'claims.checked', (op) => op.op === 'claims.checked' && op.draftId === e06Ids.drafts.b);
  ops.splice(secondClaims + 1, 0, ...rewrite);
  return ops;
}

// ---------------------------------------- variant e: one sentence's claim unsupported
function claimsUnsupportedStream(): CoreOp[] {
  const ops = clone(e06Stream());
  for (const op of ops) {
    if (op.op === 'claims.checked' && op.draftId === e06Ids.drafts.a) {
      op.sentences = op.sentences.map((sentence) => (sentence.index === 1 ? {...sentence, supported: false} : sentence));
    }
    if (op.op === 'criterion.checked' && op.criterionId === e06Ids.criteria.claims) {
      op.met = false;
      op.note = 'Sentence 1 of version A says what the fact it cites does not support.';
    }
  }
  const ended = ops[at(ops, 'job.ended')]!;
  if (ended.op !== 'job.ended') throw new Error('unreachable');
  ended.outcome = 'stopped';
  ended.reason = 'Stopped: one sentence says what the facts it cites do not support.';
  ended.criteria = withCriteria({[e06Ids.criteria.hypothesis]: true, [e06Ids.criteria.handoff]: true, [e06Ids.criteria.cleared]: true, [e06Ids.criteria.claims]: false, [e06Ids.criteria.sent]: true});
  return ops;
}

// ------------------------------------- variant f: a comparison row that is unexplained
// The runtime resolves what each page the current check fires really was: real, noise, or
// unexplained (a page inside the opening hours outside every incident, backed by no record).
// This fixture plants one of each on the current check's alert-history region, so the canvas
// renders the disposition even though the live A08 run has none.
function a08UnexplainedStream(): CoreOp[] {
  const ops = clone(a08Stream());
  const replayAt = at(ops, 'check.replayed', (op) => op.op === 'check.replayed' && op.regionId === a08Ids.regions.currentHistory);
  const incident = {sourceId: 'incidents', recordId: 'INC-412', excerpt: 'Upstream lead feed stopped 09:00-12:00 on Friday 27 November; fixed by restarting the connector.'};
  const holiday = {sourceId: 'holiday-calendar', recordId: '2026-11-26', excerpt: 'Thanksgiving: offices closed, no inbound leads expected.'};
  const comparison: CoreOp = {
    op: 'rows.resolved', regionId: a08Ids.regions.currentHistory,
    rows: [
      {index: 0, key: '2026-11-26T10:00-05:00', cells: ['2026-11-26T10:00-05:00', '0', 'noise'], sources: ['holiday-calendar'], disposition: 'noise', reason: 'Expected quiet: Thanksgiving.', receipts: [holiday]},
      {index: 1, key: '2026-11-27T09:00-05:00', cells: ['2026-11-27T09:00-05:00', '0', 'real'], sources: ['incidents'], disposition: 'real', reason: 'Inside incident INC-412.', receipts: [incident]},
      {index: 2, key: '2026-11-27T12:30-05:00', cells: ['2026-11-27T12:30-05:00', '0', 'unexplained'], sources: [], disposition: 'unexplained', reason: 'No record makes this page expected: it is inside the business hours and outside every incident.', receipts: []},
    ],
    processed: 3, total: 3, by: code,
  };
  ops.splice(replayAt + 1, 0, comparison);
  return ops;
}

const text = (ops: readonly CoreOp[]): string => ops.map((op) => JSON.stringify(op)).join('\n') + '\n';

// The files the generator writes, in the order the canvas path list reads them.
export const PHASE4_STREAM_FILES: Record<string, string> = {
  'N13.ndjson': text(n13Stream()),
  'N09.ndjson': text(n09Stream()),
  'A08.ndjson': text(a08Stream()),
  'E06.ndjson': text(e06Stream()),
  'teach-fail.ndjson': text(teachFailStream()),
  'definition-again.ndjson': text(definitionAgainStream()),
  'check-misses.ndjson': text(checkMissesStream()),
  'draft-rewritten.ndjson': text(draftRewrittenStream()),
  'claims-unsupported.ndjson': text(claimsUnsupportedStream()),
  'a08-unexplained.ndjson': text(a08UnexplainedStream()),
};

export function writePhase4Streams(): void {
  for (const [name, body] of Object.entries(PHASE4_STREAM_FILES)) {
    writeFileSync(OUT_DIR + name, body);
    console.log(name, body.trimEnd().split('\n').length, 'operations');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writePhase4Streams();
