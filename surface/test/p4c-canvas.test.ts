// P4-C review findings 4, 6, 7, 8 and the three Notes on the canvas: what the store reads and
// the words the regions draw from it. Each test failed on the code before its fix.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {
  alertHistoryView, apply, casesForRegion, comparisonReplay, initialJobState, replaysInRegion, teachingsForRegion, type JobState,
} from '../src/stream/store.ts';
import type {CoreOp} from '../src/contracts/stream.ts';
import {firingWords, stageDisplayState, teachingHeadline, claimResultWords} from '../src/canvas/labels.ts';
import {a08Ids, a08Stream, n09Ids, n09Stream, n13Cases, n13Ids, n13Stream} from './fixtures/define-monitor-communicate-stream.ts';

const recorded = (name: string): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/phase4/' + name, import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as CoreOp);

const fold = (ops: Iterable<CoreOp>): JobState => {
  let state = initialJobState;
  for (const op of ops) state = apply(state, op);
  return state;
};

// ----------------------------------------------------------------------------- finding 4

test('4: a cases region shows only the classifications that arrived in it, each with its definition version', () => {
  const state = fold(n09Stream());
  assert.equal(state.error, null);
  const classified = (regionId: string): string[] =>
    state.classifications.filter((entry) => entry.regionId === regionId).flatMap((entry) => entry.op.cases.map((one) => one.caseId));
  for (const regionId of [n09Ids.regions.cases, n09Ids.regions.revisedCases]) {
    const shown = casesForRegion(state, regionId).flatMap((view) => view.cases.map((entry) => entry.caseId));
    assert.deepEqual(shown.slice().sort(), classified(regionId).slice().sort(), regionId + ' shows its own classifications, no more and no fewer');
  }
  assert.notDeepEqual(classified(n09Ids.regions.cases), classified(n09Ids.regions.revisedCases), 'the two regions carry different cases');
});

test('4: a classification made under an earlier definition version stays visible, marked with its version', () => {
  const state = fold(recorded('definition-again.ndjson'));
  assert.equal(state.error, null);
  const first = casesForRegion(state, 'worked-cases');
  assert.equal(first.length, 1);
  assert.equal(state.error, null);
  assert.equal(first[0]!.total, 5, 'the five cases classified under version 1 do not vanish when the definition is set again');
  assert.ok(first[0]!.cases.every((entry) => entry.definitionVersion === 1));
  assert.equal(first[0]!.version, 2, 'the pane still names the latest version of the definition');
  const second = casesForRegion(state, 'more-cases');
  assert.equal(second[0]!.total, 6, 'the six cases of the second region');
  assert.ok(second[0]!.cases.every((entry) => entry.definitionVersion === 2));
  // A class the latest version no longer names still draws its cases.
  assert.equal(first[0]!.groups.filter((group) => group.kind === 'class').flatMap((group) => group.cases).length, 5);
});

test('4: a class the later definition dropped still shows the cases made under it', () => {
  const dropped = recorded('definition-again.ndjson').map((op) => (op.op === 'definition.set' && op.regionId === 'definition-again'
    ? {...op, classes: op.classes.filter((rule) => rule.classId !== 'new-logo')} : op));
  const state = fold(dropped);
  assert.equal(state.error, null);
  const view = casesForRegion(state, 'worked-cases')[0]!;
  const classCases = view.groups.filter((group) => group.kind === 'class').flatMap((group) => group.cases);
  assert.equal(classCases.length, 5, 'all five cases are in a class group');
  const orphan = view.groups.find((group) => group.kind === 'class' && group.key === 'new-logo')!;
  assert.deepEqual(orphan.cases.map((entry) => entry.caseId), ['alder']);
});

// ----------------------------------------------------------------------------- finding 6

// N13's teaching check re-asked about Tulsa, one of the agreed examples: the operator's answer is
// right, and the case is not unseen.
const seenCaseStream = (): CoreOp[] => {
  const {classId: _classId, ...tulsa} = n13Cases()[2]!;
  return n13Stream().map((op) => {
    if (op.op === 'input.requested') return {...op, case: tulsa};
    if (op.op === 'fields.recorded') return {...op, subject: tulsa.caseId};
    if (op.op === 'teaching.checked') return {...op, cases: [{...tulsa, classId: 'expansion', answer: {classId: 'expansion', requestId: n13Ids.request}}]};
    return op;
  });
};

test('6: a right answer on a case that is one of the agreed examples reads as a seen case, not a wrong answer', () => {
  const state = fold(seenCaseStream());
  assert.equal(state.error, null);
  const [view] = teachingsForRegion(state, n13Ids.regions.teaching);
  assert.ok(view);
  assert.equal(view.answersRight, true);
  assert.equal(view.allUnseen, false);
  assert.equal(view.verdict, 'seen-case');
  const headline = teachingHeadline(view);
  assert.match(headline, /every answer agreed with the definition/i);
  assert.match(headline, /tulsa/);
  assert.doesNotMatch(headline, /did not classify/i);
});

test('6: a wrong answer on an unseen case reads as a wrong answer', () => {
  const [view] = teachingsForRegion(fold(recorded('teach-fail.ndjson')), n13Ids.regions.teaching);
  assert.equal(view!.answersRight, false);
  assert.equal(view!.allUnseen, true);
  assert.equal(view!.verdict, 'wrong-answer');
  assert.match(teachingHeadline(view!), /did not classify/i);
});

test('6: a passing check needs right answers and unseen cases, and says so', () => {
  const [view] = teachingsForRegion(fold(n13Stream()), n13Ids.regions.teaching);
  assert.equal(view!.verdict, 'passes');
  assert.match(teachingHeadline(view!), /classified every case as the definition does, and every case was unseen/i);
});

// ----------------------------------------------------------------------------- finding 7

test('7: a version that has no replay yet is not said to stay quiet through a failure', () => {
  const ops = a08Stream();
  const cut = ops.findIndex((op) => op.op === 'check.replayed' && op.regionId === a08Ids.regions.adjustedHistory);
  assert.ok(cut > 0);
  // Everything up to the second check.set, before its replay; the region is opened so the first replay shows.
  const secondSet = ops.findIndex((op, at) => at > ops.findIndex((o) => o.op === 'check.set') && op.op === 'check.set');
  const state = fold(ops.slice(0, secondSet + 1));
  assert.equal(state.error, null);
  const view = alertHistoryView(state, a08Ids.regions.currentHistory)!;
  const unreplayed = view.firings.find((firing) => firing.version === 2)!;
  assert.equal(unreplayed.firesInEveryRun, null);
  assert.equal(unreplayed.replayed, false);
  assert.match(firingWords(unreplayed), /not replayed yet/);
  assert.doesNotMatch(firingWords(unreplayed), /stays quiet/);
  const replayed = view.firings.find((firing) => firing.version === 1)!;
  assert.equal(replayed.replayed, true);
  assert.notEqual(replayed.firesInEveryRun, null);
});

test('7: a replayed version says whether it fires within every failure', () => {
  const view = alertHistoryView(fold(a08Stream()), a08Ids.regions.currentHistory)!;
  const [one, two] = view.firings;
  assert.equal(two!.firesInEveryRun, true);
  assert.match(firingWords(two!), /fires within every failure/);
  assert.equal(one!.replayed, true);
});

// ----------------------------------------------------------------------------- finding 8

test('8: a stage that ended failed is drawn failed, not pending', () => {
  assert.equal(stageDisplayState({started: true, outcome: 'failed'}), 'failed');
  assert.equal(stageDisplayState({started: true, outcome: 'complete'}), 'done');
  assert.equal(stageDisplayState({started: true, outcome: 'active'}), 'active');
  assert.equal(stageDisplayState({started: true, outcome: 'stopped'}), 'stopped');
  assert.equal(stageDisplayState(undefined), 'pending');
  assert.equal(stageDisplayState({started: false, outcome: 'active'}), 'pending');
});

test('8: the stylesheet gives a failed stage its own mark and tone', () => {
  const css = readFileSync(new URL('../src/canvas/canvas.css', import.meta.url), 'utf8');
  assert.match(css, /\.stage\[data-state='failed'\]\s*\{[^}]*--error-text/);
  assert.match(css, /\.stage\[data-state='failed'\] \.mark\s*\{[^}]*--error-text/);
});

// ----------------------------------------------------------------------------- Notes

test('note: a sentence with no claims.checked entry reads "not checked", not "not supported"', () => {
  assert.equal(claimResultWords(true), 'supported');
  assert.equal(claimResultWords(false), 'not supported');
  assert.equal(claimResultWords(undefined), 'not checked');
});

test('note: two replays in one region are both read, in stream order', () => {
  const ops = a08Stream();
  const at = ops.findIndex((op) => op.op === 'check.replayed');
  const replay = ops[at]! as Extract<CoreOp, {op: 'check.replayed'}>;
  const state = fold([...ops.slice(0, at + 1), replay, ...ops.slice(at + 1)]);
  assert.equal(state.error, null);
  const inRegion = replaysInRegion(state, replay.regionId);
  assert.equal(inRegion.length, 2);
  const second = alertHistoryView(state, replay.regionId, inRegion[1]);
  assert.ok(second);
  assert.equal(second.observations.length, replay.observations.length);
});

// ----------------------------------------------------------------------------- round 2: L3

test('L3: the comparison of what each page was sits under the replay of the check\'s current version, not the first replay', () => {
  const ops = a08Stream();
  const replays = ops.filter((op): op is Extract<CoreOp, {op: 'check.replayed'}> => op.op === 'check.replayed');
  assert.equal(replays.length, 2);
  // Both replays arrive in one region: version 1 first, then version 2 (the current one).
  const state = fold(ops.map((op) => (op.op === 'check.replayed' && op.regionId === a08Ids.regions.adjustedHistory ? {...op, regionId: a08Ids.regions.currentHistory} : op)));
  assert.equal(state.error, null);
  const inRegion = replaysInRegion(state, a08Ids.regions.currentHistory);
  assert.deepEqual(inRegion.map((replay) => replay.checkVersion), [1, 2]);
  const target = comparisonReplay(state, a08Ids.regions.currentHistory);
  assert.ok(target);
  assert.equal(target, inRegion[1]);
  assert.equal(target.checkVersion, 2);
});

test('L3: a region with one replay carries the comparison on it, and one with none carries it nowhere', () => {
  const state = fold(a08Stream());
  assert.equal(comparisonReplay(state, a08Ids.regions.currentHistory)!.checkVersion, 1);
  assert.equal(comparisonReplay(state, a08Ids.regions.adjustedHistory)!.checkVersion, 2);
  assert.equal(comparisonReplay(state, 'no-such-region'), null);
});
