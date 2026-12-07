// The stream half of the Phase 4 browser acceptance (test/browser/phase4_check.py captures the
// streams and the canvas evidence; this script checks them with the Phase 4 harness and compares
// what the canvas showed with what the stream holds). Every class, firing, fact, sentence and
// claims result the canvas shows must be the stream's, and the hand-offs and "Prepared, not sent"
// lines must be there.
// Run: node surface/test/browser/phase4_assert.ts <streams-dir> <summary.json>
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkStream, classifyRun} from '../../src/contracts/boundary.ts';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {type Failure, type HarnessContext, type RunResult} from '../acceptance/harness.ts';
import {checkGroundTruth} from './ground_truth.ts';
import type {Op} from '../../src/contracts/bridge.ts';
import {alertHistoryView, apply, initialJobState, teachingViews, type JobState} from '../../src/stream/store.ts';
import {teachingHeadline} from '../../src/canvas/labels.ts';
import {evidenceProblems, jobOfRun, PHASE_RUN_KEYS, recordedProblems, runKeyProblems, type RunEvidence} from './evidence.ts';

const [streamsDirArg, summaryArg] = process.argv.slice(2);
if (!streamsDirArg || !summaryArg) throw new Error('usage: phase4_assert.ts <streams-dir> <summary.json>');

interface CanvasEvidence {
  criteriaShown: number;
  definitions: Array<{region: string; id: string; version: string; classes: string[]; fields: string[]}>;
  caseRegions: Array<{region: string; cases: Array<{case: string; class: string; version: string}>}>;
  teachings: Array<{
    definition: string; version: string; result: string; stands: string; stale: string; superseded: string;
    verdict: string; answersRight: string; allUnseen: string; headline: string;
    cases: Array<{case: string; class: string; unseen: string; correct: string; answer: string}>;
  }>;
  checks: Array<{region: string; check: string; version: string; persistence: string}>;
  alerts: Array<{
    region: string; check: string; version: string;
    firings: Array<{version: string; every: string; replayed: string; outside: string}>;
    rows: Array<{key: string; truth: string; fires: string}>;
    compare: Array<{key: string; earlier: string; latest: string}>;
    comparisons: Array<{key: string; disposition: string; records: string}>;
  }>;
  briefs: Array<{region: string; facts: Array<{id: string; text: string}>}>;
  drafts: Array<{draft: string; version: string; sentences: string[]; claims: Array<{index: number; supported: string; words: string}>}>;
  handoffs: Array<{id: string; text: string}>;
  notSent: string[];
  sendControls: number;
  openRequests: number;
  answeredRequests: string[];
}
interface Summary extends RunEvidence {
  canvas: CanvasEvidence;
  choiceAnswered?: boolean;
}

const summary = JSON.parse(readFileSync(summaryArg, 'utf8')) as Record<string, Summary>;
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const ctx: HarnessContext = {origin: 'http://browser', tenant, library, stageConfigs};

type Ops = RunResult['ops'];
const parse = (text: string): Ops => text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as Ops[number]);
const latestBy = <N extends Op['op']>(ops: Ops, name: N, key: (op: Extract<Op, {op: N}>) => string): Array<Extract<Op, {op: N}>> => {
  const map = new Map<string, Extract<Op, {op: N}>>();
  for (const op of ops) {
    if (op.op !== name) continue;
    const typed = op as Extract<Op, {op: N}>;
    map.set(key(typed), typed);
  }
  return [...map.values()];
};
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const failures: Failure[] = [];
for (const what of runKeyProblems(Object.keys(summary), PHASE_RUN_KEYS.phase4)) failures.push({job: 'summary', what});
const table: Array<{job: string; shape: string; outcome: string; criteria: string; classes: string; firings: string; facts: string; drafts: string; console: string}> = [];

// The canvas's own reading of a stream: every op folded through the store.
const foldOps = (ops: Ops): JobState => ops.reduce((state, op) => apply(state, op as unknown as Parameters<typeof apply>[1]), initialJobState);

// A shown list against the stream's list, in both directions with duplicates counted: what the
// stream holds and the canvas does not show, and what the canvas shows and the stream does not hold.
const listDifference = (shown: readonly string[], wanted: readonly string[]): {missing: string[]; extra: string[]} => {
  const left = new Map<string, number>();
  for (const item of wanted) left.set(item, (left.get(item) ?? 0) + 1);
  const extra: string[] = [];
  for (const item of shown) {
    const count = left.get(item) ?? 0;
    if (count > 0) left.set(item, count - 1);
    else extra.push(item);
  }
  const missing = [...left.entries()].flatMap(([item, count]) => Array.from({length: count}, () => item));
  return {missing, extra};
};

for (const key of Object.keys(summary)) {
  // A rerun of a job (reduced motion, a phone viewport) is its own run with its own stream.
  const jobId = jobOfRun(key);
  const seen = summary[key]!;
  const canvas = seen.canvas;
  const ops = parse(readFileSync(streamsDirArg + '/' + key + '.ndjson', 'utf8'));
  const fail = (what: string) => failures.push({job: key, what});
  const sameLists = (what: string, shown: readonly string[], wanted: readonly string[]): void => {
    const {missing, extra} = listDifference(shown, wanted);
    if (missing.length) fail(what + ': the stream holds [' + missing.join(', ') + '] and the canvas does not show it');
    if (extra.length) fail(what + ': the canvas shows [' + extra.join(', ') + '], which the stream does not hold');
  };

  // The harness: frame, intake match, done, every criterion met, boundary, decision-led. The
  // check types the request and answers intake's choice card through the UI, so the frame's
  // libraryJob must be the job the scenario named.
  // It also holds a define, monitor or communicate job to its scenario's truth (classes, firings,
  // facts), as the live Phase 4 suite does.
  const before = failures.length;
  const truth = checkGroundTruth(ctx, jobId, ops, failures);
  for (const failure of failures.slice(before)) failure.job = key;
  if (!truth.checked) fail('no ground-truth check for ' + jobId + ': ' + truth.reason);

  const ended = ops.at(-1);
  const met = ended && ended.op === 'job.ended' ? ended.criteria.filter((criterion) => criterion.met).length : 0;
  if (met !== canvas.criteriaShown) fail('the canvas shows ' + canvas.criteriaShown + ' met criteria, the stream says ' + met);
  const state = foldOps(ops);
  if (state.error) fail('the store rejected the stream: ' + state.error.message);

  // Definitions, in both directions: one per region that set it, at the version the stream's
  // count gives, with the fields and classes of its latest set.
  const definitionSets = ops.filter((op) => op.op === 'definition.set');
  const definitionPairs = [...new Set(definitionSets.map((op) => (op.op === 'definition.set' ? op.regionId + '|' + op.definitionId : '')))];
  sameLists('definitions', canvas.definitions.map((entry) => entry.region + '|' + entry.id), definitionPairs);
  for (const definition of latestBy(ops, 'definition.set', (op) => op.definitionId)) {
    const versions = definitionSets.filter((op) => op.op === 'definition.set' && op.definitionId === definition.definitionId).length;
    for (const shown of canvas.definitions.filter((candidate) => candidate.id === definition.definitionId)) {
      if (!same(shown.classes, definition.classes.map((rule) => rule.classId))) fail('definition ' + definition.definitionId + ' shows classes [' + shown.classes.join(',') + '], the stream says [' + definition.classes.map((rule) => rule.classId).join(',') + ']');
      if (!same(shown.fields, definition.fields.map((field) => field.field))) fail('definition ' + definition.definitionId + ' shows fields [' + shown.fields.join(',') + '], the stream says [' + definition.fields.map((field) => field.field).join(',') + ']');
      if (Number(shown.version) !== versions) fail('definition ' + definition.definitionId + ' shows version ' + shown.version + ', the stream sets it ' + versions + ' time(s)');
    }
  }

  // Every cases region shows the cases that arrived in it, each at the definition version it was
  // made under, with the class the stream gives it: the full list in both directions, no
  // duplicates, and no case from another region.
  const setSoFar = new Map<string, number>();
  const classified = new Map<string, string[]>();
  const caseRegionIds = ops.flatMap((op) => (op.op === 'region.opened' && op.region.kind === 'cases' ? [op.region.regionId] : []));
  for (const regionId of caseRegionIds) classified.set(regionId, []);
  for (const op of ops) {
    if (op.op === 'definition.set') setSoFar.set(op.definitionId, (setSoFar.get(op.definitionId) ?? 0) + 1);
    if (op.op === 'cases.classified') {
      const list = classified.get(op.regionId) ?? [];
      for (const entry of op.cases) list.push(entry.caseId + '|' + entry.classId + '|' + (setSoFar.get(op.definitionId) ?? 0));
      classified.set(op.regionId, list);
    }
  }
  sameLists('cases regions', canvas.caseRegions.map((region) => region.region), caseRegionIds);
  for (const region of canvas.caseRegions) {
    sameLists('cases region ' + region.region, region.cases.map((entry) => entry.case + '|' + entry.class + '|' + entry.version), classified.get(region.region) ?? []);
  }
  const casesStream = [...classified.values()].reduce((total, list) => total + list.length, 0);
  const casesShown = canvas.caseRegions.reduce((total, region) => total + region.cases.length, 0);

  // Every teaching check, pane by pane in stream order. `correct` is read from the stream's own
  // answer against the class it records; `unseen` and the verdict are the store's reading of the
  // case against the agreed examples (contracts/teaching.ts), so a case that is one of the
  // examples is shown seen even when its answer is right. A check passes only when every answer
  // is right and every case unseen, and the pane's headline says which part failed. A check made
  // before the examples were revised is stale; the check after the revision stands.
  const teachings = ops.filter((op) => op.op === 'teaching.checked');
  const views = teachingViews(state);
  if (teachings.length !== canvas.teachings.length) fail('the canvas shows ' + canvas.teachings.length + ' teaching checks, the stream wrote ' + teachings.length);
  teachings.forEach((op, index) => {
    if (op.op !== 'teaching.checked') return;
    const pane = canvas.teachings[index];
    const view = views[index];
    if (!pane || !view) { fail('no teaching pane for check ' + index); return; }
    const answersRight = op.cases.every((entry) => entry.answer.classId === entry.classId);
    const allUnseen = view.cases.every((entry) => entry.unseen);
    if (pane.answersRight !== String(answersRight)) fail('teaching check ' + index + ' shows answersRight=' + pane.answersRight + ', the stream\'s answers say ' + answersRight);
    if (pane.allUnseen !== String(allUnseen)) fail('teaching check ' + index + ' shows allUnseen=' + pane.allUnseen + ', the examples say ' + allUnseen);
    if (pane.result !== (answersRight && allUnseen ? 'pass' : 'fail')) fail('teaching check ' + index + ' shows result ' + pane.result + ', the answers are ' + (answersRight ? 'right' : 'wrong') + ' and the cases ' + (allUnseen ? 'unseen' : 'not all unseen'));
    if (pane.headline !== teachingHeadline(view)) fail('teaching check ' + index + ' headline is “' + pane.headline + '”, the answers and cases say “' + teachingHeadline(view) + '”');
    if (!answersRight && allUnseen && !/did not classify/.test(pane.headline)) fail('teaching check ' + index + ' has a wrong answer, but its headline does not say so');
    if (answersRight && !allUnseen && /did not classify/.test(pane.headline)) fail('teaching check ' + index + ' has every answer right, but its headline says the colleague misclassified');
    if (op.cases.length !== pane.cases.length) { fail('teaching check ' + index + ' shows ' + pane.cases.length + ' cases, the stream writes ' + op.cases.length); return; }
    op.cases.forEach((entry, at) => {
      const shown = pane.cases[at]!;
      if (shown.case !== entry.caseId) fail('teaching check ' + index + ' case ' + at + ' is ' + shown.case + ', the stream writes ' + entry.caseId);
      if (shown.class !== entry.classId) fail('case ' + entry.caseId + ' is shown as ' + shown.class + ', the definition gives ' + entry.classId);
      if (shown.answer !== entry.answer.classId) fail('case ' + entry.caseId + ' shows answer ' + shown.answer + ', the stream records ' + entry.answer.classId);
      const correct = entry.answer.classId === entry.classId;
      if (shown.correct !== String(correct)) fail('case ' + entry.caseId + ' is shown correct=' + shown.correct + ', its answer ' + entry.answer.classId + (correct ? ' agrees with' : ' differs from') + ' the definition\'s ' + entry.classId);
      const unseen = view.cases[at]!.unseen;
      if (shown.unseen !== String(unseen)) fail('case ' + entry.caseId + ' is shown unseen=' + shown.unseen + ', the examples say ' + unseen);
    });
  });
  // N09: the first check was made before the examples were revised and no longer reads what a
  // colleague is taught; the check after the revision is the one that stands.
  if (jobId === 'N09') {
    if (canvas.teachings.length < 2) fail('N09 shows ' + canvas.teachings.length + ' teaching checks, not the stale first check and its re-check');
    else {
      if (canvas.teachings[0]!.stale !== 'true') fail('the first N09 teaching check is not shown stale');
      if (canvas.teachings[0]!.stands !== 'false') fail('the stale first N09 teaching check is shown as standing');
      if (canvas.teachings[canvas.teachings.length - 1]!.stale !== 'false') fail('the last N09 teaching check is shown stale');
      if (canvas.teachings[canvas.teachings.length - 1]!.result !== 'pass') fail('the last N09 teaching check did not pass');
    }
  }

  // Checks, in both directions: one per region that set it, with the persistence of its latest set.
  const checkSets = ops.filter((op) => op.op === 'check.set');
  sameLists('checks', canvas.checks.map((entry) => entry.region + '|' + entry.check),
    [...new Set(checkSets.map((op) => (op.op === 'check.set' ? op.regionId + '|' + op.checkId : '')))]);
  for (const check of latestBy(ops, 'check.set', (op) => op.checkId)) {
    const versions = checkSets.filter((op) => op.op === 'check.set' && op.checkId === check.checkId).length;
    for (const shown of canvas.checks.filter((candidate) => candidate.check === check.checkId)) {
      if (Number(shown.persistence) !== check.persistence) fail('check ' + check.checkId + ' shows persistence ' + shown.persistence + ', the stream says ' + check.persistence);
      if (Number(shown.version) !== versions) fail('check ' + check.checkId + ' shows version ' + shown.version + ', the stream sets it ' + versions + ' time(s)');
    }
  }

  // Every replay's firings in series order, and exactly the alert regions the stream replayed in:
  // an extra pane fails as a missing one does.
  const versionsSoFar = new Map<string, number>();
  const replays: Array<{regionId: string; checkId: string; version: number; observations: Array<{key: string; fired: boolean}>}> = [];
  for (const op of ops) {
    if (op.op === 'check.set') versionsSoFar.set(op.checkId, (versionsSoFar.get(op.checkId) ?? 0) + 1);
    if (op.op === 'check.replayed') replays.push({regionId: op.regionId, checkId: op.checkId, version: versionsSoFar.get(op.checkId) ?? 1, observations: op.observations.map((observation) => ({key: observation.key, fired: observation.fired}))});
  }
  sameLists('alert histories', canvas.alerts.map((entry) => entry.region + '|' + entry.check + '|v' + entry.version),
    replays.map((replay) => replay.regionId + '|' + replay.checkId + '|v' + replay.version));
  for (const replay of replays) {
    const shown = canvas.alerts.find((candidate) => candidate.region === replay.regionId && candidate.check === replay.checkId && Number(candidate.version) === replay.version);
    if (!shown) continue;
    const wanted = replay.observations.map((observation) => ({key: observation.key, fires: observation.fired ? 'fires' : 'quiet'}));
    const seenRows = shown.rows.map((row) => ({key: row.key, fires: row.fires}));
    if (!same(seenRows, wanted)) fail('the replay of ' + replay.checkId + ' v' + replay.version + ' shows ' + seenRows.length + ' rows that differ from the stream\'s ' + wanted.length);
    // The firing lines: one per version of the check, "replayed" only for a version the stream replayed.
    const view = alertHistoryView(state, replay.regionId, state.replays.find((entry) => entry.regionId === replay.regionId && entry.op.checkId === replay.checkId && entry.checkVersion === replay.version));
    const wantedFirings = (view?.firings ?? []).map((firing) => ({
      version: String(firing.version),
      replayed: String(replays.some((other) => other.checkId === replay.checkId && other.version === firing.version)),
      every: firing.firesInEveryRun === null ? 'unknown' : String(firing.firesInEveryRun),
    }));
    const shownFirings = shown.firings.map((firing) => ({version: firing.version, replayed: firing.replayed, every: firing.every}));
    if (!same(shownFirings, wantedFirings)) fail('the firing lines of ' + replay.checkId + ' v' + replay.version + ' show ' + JSON.stringify(shownFirings) + ', the stream reads ' + JSON.stringify(wantedFirings));
    for (const firing of shown.firings) {
      if (firing.replayed === 'false' && firing.every !== 'unknown') fail('the firing line of ' + replay.checkId + ' v' + firing.version + ' says whether it fires within a failure, but the stream has not replayed that version');
    }
  }

  // The comparison of two versions: exactly the hours they disagree on, each with its earlier and
  // latest value, in the latest replay's order.
  const wantedCompare: string[] = [];
  for (const checkId of new Set(replays.map((replay) => replay.checkId))) {
    const mine = replays.filter((replay) => replay.checkId === checkId);
    if (new Set(mine.map((replay) => replay.version)).size < 2) continue;
    const earlier = mine[0]!;
    const latest = mine[mine.length - 1]!;
    const byKey = new Map(earlier.observations.map((observation) => [observation.key, observation.fired]));
    for (const observation of latest.observations) {
      const was = byKey.get(observation.key);
      if (was !== undefined && was !== observation.fired) wantedCompare.push(observation.key + '|' + (was ? 'fires' : 'quiet') + '|' + (observation.fired ? 'fires' : 'quiet'));
    }
  }
  const shownCompare = canvas.alerts.flatMap((region) => region.compare).map((row) => row.key + '|' + row.earlier + '|' + row.latest);
  if (!same(shownCompare, wantedCompare)) fail('the comparison shows [' + shownCompare.join(', ') + '], the stream\'s two versions differ as [' + wantedCompare.join(', ') + ']');

  // Every comparison row the runtime resolves (what each page the current check fires really was)
  // is shown with its disposition and its record count — an unexplained row is shown with no
  // record — and the canvas shows no other.
  const alertRegions = new Set(ops.flatMap((op) => op.op === 'region.opened' && op.region.kind === 'alert-history' ? [op.region.regionId] : []));
  const comparisonRows = ops.filter((op) => op.op === 'rows.resolved' && alertRegions.has(op.regionId)).flatMap((op) => op.op === 'rows.resolved' ? op.rows.map((row) => ({key: row.key ?? '', disposition: row.disposition ?? 'none', records: (row.receipts ?? []).length})) : []);
  sameLists('comparison rows', canvas.alerts.flatMap((region) => region.comparisons).map((row) => row.key + '|' + row.disposition + '|' + row.records),
    comparisonRows.map((row) => row.key + '|' + row.disposition + '|' + row.records));
  // They sit under the replay made on the check's current version in their region (the highest
  // version replayed there), and under no other replay of the region.
  for (const regionId of alertRegions) {
    const wantedHere = ops.filter((op) => op.op === 'rows.resolved' && op.regionId === regionId).reduce((total, op) => total + (op.op === 'rows.resolved' ? op.rows.length : 0), 0);
    const here = canvas.alerts.filter((candidate) => candidate.region === regionId);
    const current = Math.max(...replays.filter((replay) => replay.regionId === regionId).map((replay) => replay.version));
    for (const entry of here) {
      const isCurrent = Number(entry.version) === current;
      if (!isCurrent && entry.comparisons.length) fail('the comparison of what each page was sits under the replay of ' + entry.check + ' v' + entry.version + ' in ' + regionId + ', and the current version replayed there is v' + current);
      if (isCurrent && entry.comparisons.length !== wantedHere) fail('the replay of ' + entry.check + ' v' + entry.version + ' (the current version in ' + regionId + ') shows ' + entry.comparisons.length + ' comparison rows, the stream resolves ' + wantedHere);
    }
  }

  // Every settled fact in words, per brief region and in the order the stream settled it. A fact
  // id the stream settles again is not a second fact.
  const briefRegions = ops.flatMap((op) => (op.op === 'region.opened' && op.region.kind === 'brief' ? [op.region.regionId] : []));
  const factsByRegion = new Map<string, Array<{id: string; text: string}>>(briefRegions.map((regionId) => [regionId, []]));
  const settledIds = new Set<string>();
  for (const op of ops) {
    if (op.op !== 'facts.settled') continue;
    for (const fact of op.facts) {
      if (settledIds.has(fact.factId)) continue;
      settledIds.add(fact.factId);
      factsByRegion.get(op.regionId)?.push({id: fact.factId, text: fact.text});
    }
  }
  sameLists('brief regions', canvas.briefs.map((entry) => entry.region), briefRegions);
  for (const brief of canvas.briefs) {
    const wanted = factsByRegion.get(brief.region) ?? [];
    if (!same(brief.facts, wanted)) fail('brief ' + brief.region + ' shows facts [' + brief.facts.map((fact) => fact.text).join(' | ') + '], the stream settled [' + wanted.map((fact) => fact.text).join(' | ') + ']');
  }
  const factCount = [...factsByRegion.values()].reduce((total, list) => total + list.length, 0);

  // Every draft's latest sentences and claims results, and exactly the drafts the stream wrote.
  const drafts = latestBy(ops, 'draft.written', (op) => op.draftId);
  sameLists('drafts', canvas.drafts.map((entry) => entry.draft), drafts.map((draft) => draft.draftId));
  const draftVersions = new Map<string, number>();
  const claims = new Map<string, Array<{index: number; supported: boolean}>>();
  for (const op of ops) {
    if (op.op === 'draft.written') draftVersions.set(op.draftId, (draftVersions.get(op.draftId) ?? 0) + 1);
    // A claims check belongs to the version of the draft it arrived after; only the latest version's counts.
    if (op.op === 'claims.checked') claims.set(op.draftId + '@' + (draftVersions.get(op.draftId) ?? 0), op.sentences);
  }
  for (const draft of drafts) {
    const shown = canvas.drafts.find((candidate) => candidate.draft === draft.draftId);
    if (!shown) { fail('no draft region for ' + draft.draftId); continue; }
    if (!same(shown.sentences, draft.sentences.map((sentence) => sentence.text))) fail('draft ' + draft.draftId + ' shows ' + shown.sentences.length + ' sentences, the stream wrote ' + draft.sentences.length);
    const version = draftVersions.get(draft.draftId) ?? 0;
    if (Number(shown.version) !== version) fail('draft ' + draft.draftId + ' shows version ' + shown.version + ', the stream wrote ' + version);
    const checked = claims.get(draft.draftId + '@' + version);
    // A sentence the claims check has no entry for is shown as not checked; none is shown for a draft with no check.
    const wanted = checked === undefined ? [] : draft.sentences.map((_sentence, index) => {
      const entry = checked.find((candidate) => candidate.index === index);
      return {index, supported: entry === undefined ? 'unchecked' : entry.supported ? 'true' : 'false'};
    });
    const seenClaims = shown.claims.slice().sort((a, b) => a.index - b.index).map((entry) => ({index: entry.index, supported: entry.supported}));
    if (!same(seenClaims, wanted)) fail('draft ' + draft.draftId + ' shows claims [' + seenClaims.map((entry) => entry.index + ':' + entry.supported).join(',') + '], the stream says [' + wanted.map((entry) => entry.index + ':' + entry.supported).join(',') + ']');
    for (const entry of shown.claims) {
      const words = entry.supported === 'true' ? 'supported' : entry.supported === 'false' ? 'not supported' : 'not checked';
      if (entry.words !== words) fail('draft ' + draft.draftId + ' sentence ' + entry.index + ' reads “' + entry.words + '”, its result is ' + entry.supported);
    }
  }

  // Every hand-off, for the people the stream names, and no other.
  const handoffs = ops.filter((op) => op.op === 'handoff.prepared');
  sameLists('hand-offs', canvas.handoffs.map((entry) => entry.id), handoffs.map((handoff) => (handoff.op === 'handoff.prepared' ? handoff.handoffId : '')));
  for (const handoff of handoffs) {
    const shown = canvas.handoffs.find((candidate) => candidate.id === handoff.handoffId && candidate.text.includes(handoff.recipients[0]!));
    if (!shown) { fail('no hand-off shown for ' + handoff.handoffId + ' (' + handoff.recipients.join(', ') + ')'); continue; }
    for (const recipient of handoff.recipients) if (!shown.text.includes(recipient)) fail('the hand-off ' + handoff.handoffId + ' does not name ' + recipient);
    if (!shown.text.includes('Not sent')) fail('the hand-off ' + handoff.handoffId + ' does not say it was not sent');
  }

  // A communication is prepared, never sent, and there is no send control.
  const communicates = ops.some((op) => op.op === 'draft.written' || op.op === 'facts.settled');
  if (communicates && !canvas.notSent.some((line) => line.startsWith('Prepared, not sent'))) fail('the canvas does not say "Prepared, not sent"');
  if (canvas.sendControls !== 0) fail('the canvas has ' + canvas.sendControls + ' send control(s)');

  // Every request was answered through the card (a classification with the one field `class`, a
  // field set, or an attestation), and no card is left open.
  for (const op of ops) {
    if (op.op !== 'input.requested') continue;
    const answered = ops.some((candidate) => candidate.op === 'fields.recorded' && candidate.requestId === op.requestId && candidate.by.kind === 'operator')
      || ops.some((candidate) => candidate.op === 'criterion.checked' && candidate.requestId === op.requestId && candidate.by.kind === 'operator');
    if (!answered) fail('request ' + op.requestId + ' (' + op.kind + ') was not answered through the card');
  }
  if (canvas.openRequests !== 0) fail('the canvas still shows ' + canvas.openRequests + ' open request(s)');

  // The browser's own evidence: console, page errors, foreign requests, the canvas's end state
  // (a run with no outcome, a stream-error state or an outcome other than Done fails) and the
  // motion recorder's verdict.
  for (const what of evidenceProblems(seen)) fail(what);
  for (const what of recordedProblems(ops, seen.recorded)) fail(what);
  if (seen.overflow) fail('horizontal overflow at 390px: ' + seen.overflow);

  const run = classifyRun(ops, {library, stageConfigs});
  if (run.run !== 'decision-led') fail('classifyRun is ' + run.run);
  const violations = checkStream(ops, {library, stageConfigs});
  if (violations.length) fail('checkStream: ' + violations.slice(0, 3).map((violation) => violation.rule).join(','));
  const shape = tenant.scenarios.find((entry) => entry.jobId === jobId)?.groundTruth.shape ?? '—';
  table.push({
    job: key,
    shape,
    outcome: ended && ended.op === 'job.ended' ? ended.outcome : 'no end',
    criteria: met + ' met / shown ' + canvas.criteriaShown,
    classes: casesStream + ' / ' + casesShown,
    firings: replays.reduce((total, replay) => total + replay.observations.length, 0) + ' / ' + canvas.alerts.reduce((total, region) => total + region.rows.length, 0),
    facts: factCount + ' / ' + canvas.briefs.reduce((total, brief) => total + brief.facts.length, 0),
    drafts: drafts.length + ' / ' + canvas.drafts.length,
    console: (seen.consoleErrors.length + seen.pageErrors.length) + '/' + seen.foreignRequests.length,
  });
}

const header = ['job', 'shape', 'outcome', 'criteria', 'cases stream/shown', 'firings stream/shown', 'facts stream/shown', 'drafts stream/shown', 'console/foreign'];
const widths = header.map((name, index) => Math.max(name.length, ...table.map((row) => String(Object.values(row)[index]).length)));
const line = (cells: string[]) => cells.map((cell, index) => cell.padEnd(widths[index]!)).join('  ');
console.log(line(header));
console.log(widths.map((width) => '-'.repeat(width)).join('  '));
for (const row of table) console.log(line(Object.values(row).map(String)));

if (failures.length) {
  console.error('FAILURES');
  for (const failure of failures) console.error('  ' + failure.job + ': ' + failure.what);
  process.exitCode = 1;
} else {
  console.log('All eight Phase 4 jobs, and each rerun: done with every criterion met, clean, decision-led, and the canvas showed every class, firing, fact, sentence and claims result the stream holds, and nothing else.');
}
assert.ok(table.length > 0);
