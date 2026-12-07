// Rewind's line of steps (ADR 0019), checked against every recorded stream: the strip's segments
// cover every step once, by the producer that made it; every step has a plain caption made only
// of what its operation carries; the marks fall on the steps they name; and a point on the strip
// and a position round-trip.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import type {CoreOp, Producer} from '../src/contracts/stream.ts';
import {JobStore, type RunStep} from '../src/stream/store.ts';
import {validateLine} from '../src/stream/client.ts';
import {PROVENANCES, provenanceOf, type Provenance} from '../src/canvas/provenance.ts';
import {beforeOf, captionOf, fractionOf, markerAfter, markerBefore, markersOf, positionAt, segmentsOf} from '../src/canvas/rewind/rewind.ts';

const ROOT = fileURLToPath(new URL('../fixtures/streams/', import.meta.url));

const streams = (dir: string): string[] =>
  readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? streams(path) : path.endsWith('.ndjson') ? [path] : [];
  });

const stepsOf = (path: string): readonly RunStep[] => {
  const store = new JobStore();
  readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
    const result = validateLine(line, index + 1);
    assert.ok(result.ok, path + ':' + (index + 1) + ' is not a valid op');
    if (result.op) store.dispatch(result.op);
  });
  return store.getSteps();
};

const runs = streams(ROOT).map((path) => ({name: path.slice(ROOT.length), steps: stepsOf(path)}));

test('the strip covers every step once, each segment by the producer of every step in it', () => {
  for (const {name, steps} of runs) {
    const segments = segmentsOf(steps);
    let next = 1;
    segments.forEach((segment, index) => {
      assert.equal(segment.from, next, name + ': segment ' + index + ' starts where the last ended');
      assert.ok(segment.to >= segment.from, name + ': segment ' + index + ' is not empty');
      for (let at = segment.from; at <= segment.to; at += 1) {
        assert.equal(provenanceOf(steps[at - 1]!.op.by), segment.word, name + ' step ' + at);
      }
      if (index > 0) assert.notEqual(segments[index - 1]!.word, segment.word, name + ': neighbouring segments differ');
      next = segment.to + 1;
    });
    assert.equal(next, steps.length + 1, name + ': the last segment ends at the last step');
  }
});

test('every step has a plain caption made of what its operation carries', () => {
  const kinds = new Set<string>();
  for (const {name, steps} of runs) {
    steps.forEach((step, index) => {
      const caption = captionOf(step, beforeOf(steps, index));
      assert.ok(caption.trim().length > 0, name + ' step ' + (index + 1) + ' (' + step.op.op + ') has no caption');
      assert.doesNotMatch(caption, /undefined|null|NaN|\[object/, name + ' step ' + (index + 1) + ': ' + caption);
      kinds.add(step.op.op);
    });
  }
  // The recorded streams exercise most operation kinds; an empty walk proves nothing.
  assert.ok(kinds.size >= 30, 'captioned only ' + kinds.size + ' operation kinds');
});

// A stage's caption names it by its number in the program as it stood: the program's stages in
// order, with an amendment's stages after the stage it names. Each row is read by hand from the
// stream. The planted stream moves T06's amendment to after T02's first stage, before its second
// starts, so every number after the insertion moves.
const stageSteps = (ops: readonly CoreOp[]): readonly RunStep[] => {
  const store = new JobStore();
  for (const op of ops) store.dispatch(op);
  assert.equal(store.state.error, null);
  return store.getSteps();
};
const opsOf = (name: string): CoreOp[] =>
  readFileSync(join(ROOT, name), 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as CoreOp);
const amendedEarly = (): CoreOp[] => {
  const ops = opsOf('sample-t02-t06.ndjson');
  const amendment = ops.find((op) => op.op === 'program.amended')!;
  const rest = ops.filter((op) => op !== amendment);
  const at = rest.findIndex((op) => op.op === 'stage.started' && op.stageId === 'T02.s2');
  return [...rest.slice(0, at), {...amendment, after: 'T02.s1'}, ...rest.slice(at)];
};

const STAGE_CAPTIONS: Array<{stream: string; op: 'stage.started' | 'stage.carried' | 'stage.ended'; stageId: string; caption: string}> = [
  {stream: 'sample', op: 'stage.started', stageId: 'T02.s1', caption: 'Started stage 1: Match the supplied list against customers, deals and touches'},
  {stream: 'sample', op: 'stage.ended', stageId: 'T02.s2', caption: 'Stage 2 finished'},
  {stream: 'sample', op: 'stage.started', stageId: 'T06.s1', caption: 'Started stage 3: Trace the customer\'s example through history and hierarchy'},
  {stream: 'sample', op: 'stage.carried', stageId: 'T06.s3', caption: 'Carried 3 items from stage 4 into stage 5'},
  {stream: 'sample', op: 'stage.ended', stageId: 'T06.s3', caption: 'Stage 5 finished'},
  {stream: 'decline', op: 'stage.ended', stageId: 'T06.s3', caption: 'Stage 5 stopped'},
  {stream: 'amended early', op: 'stage.started', stageId: 'T02.s2', caption: 'Started stage 5: Name the exclusions, holds and unchecked rows'},
  {stream: 'amended early', op: 'stage.ended', stageId: 'T02.s2', caption: 'Stage 5 finished'},
  {stream: 'amended early', op: 'stage.started', stageId: 'T06.s1', caption: 'Started stage 2: Trace the customer\'s example through history and hierarchy'},
  {stream: 'amended early', op: 'stage.carried', stageId: 'T06.s3', caption: 'Carried 3 items from stage 3 into stage 4'},
];

test('a stage step\'s caption names the stage by its number in the program as it stood', () => {
  const streams: Record<string, readonly RunStep[]> = {
    sample: stageSteps(opsOf('sample-t02-t06.ndjson')),
    decline: stageSteps(opsOf('change-decline.ndjson')),
    'amended early': stageSteps(amendedEarly()),
  };
  for (const row of STAGE_CAPTIONS) {
    const steps = streams[row.stream]!;
    const index = steps.findIndex(({op}) => op.op === row.op && op.stageId === row.stageId);
    assert.ok(index >= 0, row.stream + ': no ' + row.op + ' of ' + row.stageId);
    assert.equal(captionOf(steps[index]!, beforeOf(steps, index)), row.caption, row.stream + ': ' + row.op + ' ' + row.stageId);
  }
});

// The caption sentence and the producer word for one step of each kind, written by hand from the
// operation itself (the browser check compares the page with captionOf, so the words are pinned
// here). `op` guards the step number against a re-recorded stream.
const CAPTIONS: Array<{stream: 'sample' | 'decline'; at: number; op: CoreOp['op']; word: string; caption: string}> = [
  {stream: 'sample', at: 1, op: 'job.framed', word: 'read', caption: 'Took the job, with 4 done-when criteria'},
  {stream: 'sample', at: 2, op: 'program.set', word: 'decided', caption: 'Planned 2 stages'},
  {stream: 'sample', at: 4, op: 'region.opened', word: 'computed', caption: 'Opened Screen · 24 registrants'},
  {stream: 'sample', at: 5, op: 'progress', word: 'computed', caption: 'Worked 0 of 24 records in Screen · 24 registrants'},
  {stream: 'sample', at: 6, op: 'rows.resolved', word: 'decided', caption: 'Decided Alder Freight: send'},
  {stream: 'sample', at: 53, op: 'criterion.checked', word: 'computed', caption: 'Met: Counts reconcile to the supplied list.'},
  {stream: 'sample', at: 57, op: 'handoff.prepared', word: 'computed', caption: 'Prepared a hand-off to the sender'},
  {stream: 'sample', at: 59, op: 'input.requested', word: 'computed', caption: 'Asked you: Return the exclusions, holds and unchecked records to the sender, then confirm the sender has them.'},
  {stream: 'sample', at: 65, op: 'event.placed', word: 'read', caption: '2024–2025: Brightwell, Ironvale and Saltmarsh become customers'},
  {stream: 'sample', at: 70, op: 'divergence.marked', word: 'decided', caption: 'Marked where it diverged: The rule never reads customer status, so customers and prospects take the same path from here.'},
  {stream: 'sample', at: 74, op: 'narrative.delta', word: 'written', caption: 'Writing Why it happened'},
  {stream: 'sample', at: 128, op: 'rows.resolved', word: 'computed', caption: 'Resolved Brightwell Foods: withhold'},
  {stream: 'sample', at: 141, op: 'gate.requested', word: 'computed', caption: 'Asked for your approval: Remove 3 enrollments and add a customer check to the rule'},
  {stream: 'sample', at: 143, op: 'gate.answered', word: 'you', caption: 'You approved the change'},
  {stream: 'sample', at: 144, op: 'write.applied', word: 'computed', caption: 'Applied 4 writes'},
  {stream: 'sample', at: 145, op: 'readback.checked', word: 'computed', caption: 'Read back 4 values: every one matches'},
  {stream: 'sample', at: 154, op: 'job.ended', word: 'computed', caption: 'Done: all 13 criteria met'},
  {stream: 'decline', at: 142, op: 'gate.answered', word: 'you', caption: 'You declined the change'},
  {stream: 'decline', at: 144, op: 'job.ended', word: 'you', caption: 'Ended stopped: Stopped before the change. Work completed so far is kept; nothing was written.'},
];

test('a step\'s caption and producer word say what its operation carries, in the canvas\'s words', () => {
  const streams = {sample: stageSteps(opsOf('sample-t02-t06.ndjson')), decline: stageSteps(opsOf('change-decline.ndjson'))};
  for (const row of CAPTIONS) {
    const steps = streams[row.stream];
    const step = steps[row.at - 1];
    assert.equal(step?.op.op, row.op, row.stream + ' step ' + row.at + ' is a ' + row.op);
    assert.equal(captionOf(step!, beforeOf(steps, row.at - 1)), row.caption, row.stream + ' step ' + row.at);
    assert.equal(provenanceOf(step!.op.by), row.word, row.stream + ' step ' + row.at + ' producer');
  }
});

test('each producer kind has its own word', () => {
  const words: Array<[Producer['kind'], Provenance]> = [
    ['code', 'computed'], ['extraction', 'read'], ['decision', 'decided'], ['generation', 'written'], ['operator', 'you'],
  ];
  for (const [kind, word] of words) assert.equal(provenanceOf({kind}), word, kind);
  assert.deepEqual([...PROVENANCES].sort(), words.map(([, word]) => word).sort(), 'one word per kind, and no other');
});

test('the marks fall on the steps they name', () => {
  for (const {name, steps} of runs) {
    const markers = markersOf(steps);
    const count = (kind: string) => steps.filter((step) => step.op.op === kind).length;
    assert.equal(markers.filter((marker) => marker.kind === 'stage').length, count('stage.started'), name + ': one mark per stage start');
    assert.equal(markers.filter((marker) => marker.kind === 'end').length, count('job.ended'), name + ': one mark per end');
    assert.equal(markers.filter((marker) => marker.kind === 'ask').length, count('gate.requested') + count('input.requested'), name + ': one mark per question');
    assert.equal(markers.filter((marker) => marker.kind === 'met' || marker.kind === 'unmet').length, count('criterion.checked'), name + ': one mark per check');
    markers.forEach((marker, index) => {
      assert.ok(marker.at >= 1 && marker.at <= steps.length, name + ': mark ' + index + ' is on the strip');
      if (index > 0) assert.ok(marker.at > markers[index - 1]!.at, name + ': marks in step order');
      const op = steps[marker.at - 1]!.op;
      if (marker.kind === 'stage') {
        assert.equal(op.op, 'stage.started');
        assert.ok(marker.stage! >= 1, name + ': the stage is numbered');
      }
      if (marker.kind === 'met' || marker.kind === 'unmet') assert.equal(op.op === 'criterion.checked' && op.met, marker.kind === 'met');
    });
  }
});

test('a point on the strip and a position round-trip, and the marks are found either side', () => {
  for (const count of [1, 2, 7, 318]) {
    for (let position = 1; position <= count; position += 1) {
      assert.equal(positionAt(fractionOf(position, count), count), position, count + ' steps, position ' + position);
    }
    assert.equal(positionAt(0, count), 1);
    assert.equal(positionAt(1, count), count);
    assert.equal(positionAt(-3, count), 1, 'left of the strip is its first step');
    assert.equal(positionAt(4, count), count, 'right of the strip is now');
  }
  const {steps} = runs.find((run) => markersOf(run.steps).length >= 3)!;
  const markers = markersOf(steps);
  const middle = markers[1]!;
  assert.equal(markerBefore(markers, middle.at), markers[0]);
  assert.equal(markerAfter(markers, middle.at), markers[2]);
  assert.equal(markerBefore(markers, markers[0]!.at), null);
  assert.equal(markerAfter(markers, markers.at(-1)!.at), null);
});
