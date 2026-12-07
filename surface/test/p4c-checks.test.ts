// P4-C findings 2, 3 and 5 on the browser checks: the rules the assert scripts hold every run
// to. A run with no outcome, a stream-error state, an outcome that is not Done, or an animation
// that breaks ADR 0008 fails, and a rerun of a job is a run of its own.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {endProblem, evidenceProblems, jobOfRun, PHASE_RUN_KEYS, runKeyProblems, type RunEvidence} from './browser/evidence.ts';

const clean: RunEvidence = {
  end: {outcome: 'Done · 4 of 4 criteria met', state: 'Done', stateTone: 'ok', errorCards: []},
  expect: 'done',
  motion: {reduced: false, total: 3, byKind: {transition: 3}, violations: []},
  recorded: [],
  consoleErrors: [], pageErrors: [], foreignRequests: [],
};

test('2: a run that reached an outcome with no problems passes', () => {
  assert.deepEqual(evidenceProblems(clean), []);
});

test('2: an empty outcome fails', () => {
  assert.match(endProblem({...clean.end!, outcome: ''}) ?? '', /no outcome reached the canvas/);
  assert.equal(evidenceProblems({...clean, end: {...clean.end!, outcome: ''}}).length, 1);
});

test('2: a run with no end state recorded fails', () => {
  const {end: _end, ...without} = clean;
  assert.match(evidenceProblems(without as RunEvidence)[0]!, /no end state/);
});

test('2: an outcome that is not Done fails, and the stream-error state fails', () => {
  assert.match(endProblem({...clean.end!, outcome: 'Stopped: you declined'}) ?? '', /not Done/);
  assert.match(endProblem({...clean.end!, state: 'Stream error', stateTone: 'error'}) ?? '', /stream-error state/);
  assert.match(endProblem({...clean.end!, errorCards: ['The stream broke']}) ?? '', /error card/);
});

test('2: a deliberate stop is held to stopping, not to Done', () => {
  const stopped = {outcome: 'Stopped: you declined', state: 'Stopped', stateTone: 'neutral', errorCards: []};
  assert.equal(endProblem(stopped, 'stopped'), null);
  assert.match(endProblem(clean.end, 'stopped') ?? '', /expected the job to stop/);
});

test('3: a rerun is a run of its own, and belongs to its library job', () => {
  assert.equal(jobOfRun('N13'), 'N13');
  assert.equal(jobOfRun('N13@reduced'), 'N13');
  assert.equal(jobOfRun('A08@phone'), 'A08');
  assert.equal(jobOfRun('T02-declined'), 'T02');
});

test('5: a reduced-motion run with a violation fails, and a clean one passes', () => {
  const broken: RunEvidence = {...clean, motion: {reduced: true, total: 2, byKind: {waapi: 2}, violations: [{why: 'it animates transform, not only opacity or colour'}]}};
  assert.match(evidenceProblems(broken)[0]!, /ADR 0008.*transform/);
  assert.deepEqual(evidenceProblems({...clean, motion: {reduced: true, total: 2, byKind: {waapi: 2}, violations: []}}), []);
  const {motion: _motion, ...unrecorded} = clean;
  assert.match(evidenceProblems(unrecorded as RunEvidence)[0]!, /no motion/);
});

// ----------------------------------------------------------------------------- round 2: M1

test('M1: a summary that lacks an expected run (a base job or a declared rerun) fails and names it', () => {
  const expected = ['T09', 'N04', 'N04@reduced', 'N05@phone'];
  assert.deepEqual(runKeyProblems(expected, expected), []);
  const missing = runKeyProblems(['T09', 'N04', 'N05@phone'], expected);
  assert.equal(missing.length, 1);
  assert.match(missing[0]!, /N04@reduced/);
  assert.match(missing[0]!, /missing/i);
});

test('M1: a run no one declared fails too, so the check and its assert cannot drift apart', () => {
  const problems = runKeyProblems(['T09', 'T09@reduced'], ['T09']);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /T09@reduced/);
});

test('M1: each phase assert declares its run keys, and they are the keys the committed summaries hold', () => {
  // phase1 and phase4 write git-ignored summaries; phase2 and phase3 commit theirs.
  for (const phase of ['phase2', 'phase3'] as const) {
    const keys = PHASE_RUN_KEYS[phase];
    const summary = JSON.parse(readFileSync(new URL('./browser/' + phase + '-summary.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    assert.deepEqual(Object.keys(summary).sort(), [...keys].sort(), phase);
  }
});

// ----------------------------------------------------------------------------- round 2: M2

const python = (script: string): string => {
  const run = spawnSync('python3', ['-I', '-c', script], {cwd: new URL('./browser/', import.meta.url), encoding: 'utf8'});
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim();
};
const violationsOf = (record: string, reduced: boolean): string[] =>
  JSON.parse(python('import sys,json; sys.path.insert(0,"."); import motion_recorder as m; r=' + record + '; print(json.dumps([v["why"] for v in m.report([r], ' + (reduced ? 'True' : 'False') + ')["violations"]]))'));

const SPIN = '{"kind":"css-animation","name":"spin","target":"div","duration":1000,"delay":0,"iterations":float("inf")}';
const PULSE = '{"kind":"waapi","props":["opacity"],"target":"div","duration":100,"delay":0,"iterations":float("inf")}';
const SLOW_MOVE = '{"kind":"waapi","props":["transform"],"target":"div","duration":400,"delay":0,"iterations":1}';
const QUICK_FADE = '{"kind":"waapi","props":["opacity"],"target":"div","duration":120,"delay":0,"iterations":1}';

test('M2: a CSS @keyframes animation and a repeating animation fail in a normal run, not only a reduced one', () => {
  for (const reduced of [false, true]) {
    assert.match(violationsOf(SPIN, reduced)[0] ?? '', /@keyframes/, 'reduced=' + reduced);
    assert.match(violationsOf(PULSE, reduced)[0] ?? '', /repeats/, 'reduced=' + reduced);
  }
});

test('M2: the property and 150 ms rules stay reduced-only', () => {
  assert.deepEqual(violationsOf(SLOW_MOVE, false), [], 'a 400 ms move is allowed under normal motion');
  assert.match(violationsOf(SLOW_MOVE, true)[0] ?? '', /transform|more than 150/);
  assert.deepEqual(violationsOf(QUICK_FADE, true), []);
});
