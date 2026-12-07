// The stream half of the Phase 2 browser acceptance (phase2_check.py captures the streams
// and the browser evidence; this script checks them with the Phase 2 harness, value by
// value against the job's own stream).
// Run: node surface/test/browser/phase2_assert.ts <streams-dir> <summary.json>
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkStream, classifyRun} from '../../src/contracts/boundary.ts';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import {placeKey, placeWords, type ReadValue} from '../../src/contracts/stream.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../../server/routes.ts';
import {checkJob, type Failure, type HarnessContext, type RunResult} from '../acceptance/harness.ts';
import {evidenceProblems, jobOfRun, PHASE_RUN_KEYS, recordedProblems, runKeyProblems, type RunEvidence} from './evidence.ts';

const [streamsDirArg, summaryArg] = process.argv.slice(2);
if (!streamsDirArg || !summaryArg) throw new Error('usage: phase2_assert.ts <streams-dir> <summary.json>');

interface GateEvidence {
  writes?: Array<{place: string; text: string}>;
  controls?: {count: string; rows: string[]} | null;
  replay?: string;
  gate?: string;
  wayback?: {places: string; text: string} | null;
}
interface ReadbackEvidence {
  text?: string;
  places?: string;
  attr?: string;
  writes?: Array<string | undefined>;
}
interface Seen extends RunEvidence {
  criteriaShown: number;
  gate: GateEvidence;
  readback: ReadbackEvidence;
  overflow: number;
}
const summary = JSON.parse(readFileSync(summaryArg, 'utf8')) as Record<string, Seen>;

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const ctx: HarnessContext = {origin: 'http://browser', tenant, library, stageConfigs};

const failures: Failure[] = [];
for (const what of runKeyProblems(Object.keys(summary), PHASE_RUN_KEYS.phase2)) failures.push({job: 'summary', what});
const table: Array<{job: string; path: string; outcome: string; writes: string; controls: string; readback: string; gate: string; criteria: string; console: number; foreign: number}> = [];
for (const key of Object.keys(summary)) {
  const jobId = jobOfRun(key);
  const declined = key.endsWith('-declined');
  const text = readFileSync(streamsDirArg + '/' + key + '.ndjson', 'utf8');
  const ops = text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  const result: RunResult = {ops, asked: []};
  // The decline stream is not held to the approve path's truth (it ends stopped by design);
  // its stream rules still run with the checker.
  if (!declined) checkJob(ctx, jobId, result, failures);
  const violations = checkStream(ops, {library, stageConfigs});
  if (violations.length) failures.push({job: key, what: 'checkStream: ' + violations.slice(0, 3).map((v) => v.rule).join(',')});
  const run = classifyRun(ops, {library, stageConfigs});
  if (!declined && run.run !== 'decision-led') failures.push({job: key, what: 'classifyRun is ' + run.run});

  const seen = summary[key]!;
  for (const what of evidenceProblems(seen)) failures.push({job: key, what});
  for (const what of recordedProblems(ops, seen.recorded)) failures.push({job: key, what});

  const ended = ops.at(-1);
  const metInStream = ended && ended.op === 'job.ended'
    ? ended.criteria.filter((criterion: {met: boolean}) => criterion.met).length
    : 0;
  if (metInStream !== seen.criteriaShown) {
    failures.push({job: key, what: 'the canvas shows ' + seen.criteriaShown + ' met criteria, the stream says ' + metInStream});
  }

  const gate = ops.find((op) => op.op === 'gate.requested');
  const readbackOp = ops.find((op) => op.op === 'readback.checked');
  type PreviewWrite = {recordId: string; object: string; field: string; before: string | number | boolean | null; after: string | number | boolean | null};
  type ControlValue = {recordId: string; object: string; field: string; value: string | number | boolean | null; why: string};
  type FieldPlace = {recordId: string; object: string; field: string};
  const previewWrites: PreviewWrite[] = gate && gate.op === 'gate.requested' ? gate.preview.writes : [];
  const controls: ControlValue[] = gate && gate.op === 'gate.requested' ? gate.controls ?? [] : [];
  const reads: ReadValue[] = readbackOp && readbackOp.op === 'readback.checked' ? readbackOp.read ?? [] : [];
  const changed: FieldPlace[] = readbackOp && readbackOp.op === 'readback.checked' ? readbackOp.changed ?? [] : [];
  const replay = gate && gate.op === 'gate.requested' ? gate.replay : null;
  const wayBackWrites: Array<FieldPlace & {before: unknown; after: unknown}> | null =
    gate && gate.op === 'gate.requested' ? gate.wayBackWrites?.writes ?? null : null;

  // What the canvas shows for each write equals the stream: place, before → after, the
  // value the replay read, the value the readback read.
  const shownPlaces = new Set((seen.gate.writes ?? []).map((write) => write.place));
  for (const write of previewWrites) {
    const place = `${write.object} ${write.recordId} ${write.field}`;
    if (!shownPlaces.has(place)) failures.push({job: key, what: 'the write set does not show ' + placeWords(write)});
  }
  for (const shown of seen.gate.writes ?? []) {
    const found = previewWrites.find((write) => `${write.object} ${write.recordId} ${write.field}` === shown.place);
    if (!found) failures.push({job: key, what: 'the canvas shows a write the stream does not: ' + shown.place});
    else {
      const words = `${found.object}.${found.field}: ${JSON.stringify(found.before)} → ${JSON.stringify(found.after)}`.replace(/"/g, '');
      if (!shown.text.includes(words)) {
        failures.push({job: key, what: 'the write set shows "' + shown.text + '", the stream writes ' + words});
      }
    }
  }
  if (seen.gate.writes && seen.gate.writes.length !== previewWrites.length) {
    failures.push({job: key, what: 'the canvas shows ' + seen.gate.writes.length + ' writes, the stream previews ' + previewWrites.length});
  }

  // The controls shown equal the stream's, and the count is always visible.
  if (controls.length) {
    if (!seen.gate.controls) failures.push({job: key, what: 'the canvas shows no controls block'});
    else {
      if (seen.gate.controls.count !== String(controls.length)) {
        failures.push({job: key, what: 'the canvas counts ' + seen.gate.controls.count + ' controls, the stream declares ' + controls.length});
      }
      for (const control of controls) {
        const place = `${control.object} ${control.recordId} ${control.field}`;
        if (!seen.gate.controls.rows.includes(place)) failures.push({job: key, what: 'the controls block does not show ' + placeWords(control)});
      }
    }
  }

  // The replay line says what the values say.
  if (replay && seen.gate.replay) {
    const agrees = replay.agrees;
    if (agrees && !seen.gate.replay.includes('Every write reads its new value')) {
      failures.push({job: key, what: 'the replay line does not read as agreeing: ' + seen.gate.replay.slice(0, 160)});
    }
    if (!agrees && !seen.gate.replay.includes('But ')) {
      failures.push({job: key, what: 'a disagreeing replay is not shown as one'});
    }
  }

  // The way back as writes, when the gate carries them.
  if (wayBackWrites && !seen.gate.wayback) {
    failures.push({job: key, what: 'the gate carries wayBackWrites and the canvas shows none'});
  }
  if (wayBackWrites && seen.gate.wayback && seen.gate.wayback.places !== String(wayBackWrites.length)) {
    failures.push({job: key, what: 'the canvas shows ' + seen.gate.wayback.places + ' way-back writes, the gate carries ' + wayBackWrites.length});
  }

  // The readback block reads the readback's values: how many writes hold their new value
  // out of the write set's size, how many controls kept, and the log's verdict.
  if (declined) {
    if (seen.readback.attr && seen.readback.attr !== 'absent') failures.push({job: key, what: 'a declined job shows a readback'});
  } else if (readbackOp && seen.readback.text) {
    if (readbackOp && seen.readback.attr !== (readbackOp!.matches
      && previewWrites.every((write) => reads.some((entry) => placeKey(entry) === placeKey(write) && entry.value === write.after))
      && controls.every((control) => reads.some((entry) => placeKey(entry) === placeKey(control) && entry.value === control.value))
      && changed.every((place) => previewWrites.some((write) => placeKey(write) === placeKey(place)))
      && previewWrites.every((write) => changed.some((place) => placeKey(place) === placeKey(write)))
      ? 'clean' : 'mismatch')) {
      failures.push({job: key, what: 'the readback shows ' + seen.readback.attr + ' where the values say otherwise'});
    }
    const holds = reads.filter((entry) => previewWrites.some((write) => placeKey(write) === placeKey(entry) && entry.value === write.after)).length;
    const kept = controls.filter((control) => reads.some((entry) => placeKey(entry) === placeKey(control) && entry.value === control.value)).length;
    if (!seen.readback.text!.includes(`${holds} of ${previewWrites.length} writes hold their new value`)) {
      failures.push({job: key, what: 'the readback line does not say ' + holds + ' of ' + previewWrites.length + ' writes hold their new value: ' + seen.readback.text!.slice(0, 160)});
    }
    if (!seen.readback.text!.includes(`${kept} of ${controls.length} controls keep their value`)) {
      failures.push({job: key, what: 'the readback line does not say ' + kept + ' of ' + controls.length + ' controls keep their value'});
    }
    // The log's verdict on the canvas equals the log's own content.
    const outside = changed.filter((place) => !previewWrites.some((write) => placeKey(write) === placeKey(place)));
    const logWords = outside.length === 0
      ? 'the change log shows nothing outside the write set'
      : 'the change log shows changes outside the write set';
    if (!seen.readback.text!.includes(logWords)) {
      failures.push({job: key, what: 'the readback line does not say "' + logWords + '"'});
    }
    // Each place that failed is named.
    if (seen.readback.attr === 'mismatch' && !seen.readback.places) {
      failures.push({job: key, what: 'a mismatching readback names no places'});
    }
  }

  const outcome = ended && ended.op === 'job.ended' ? ended.outcome : 'no end';
  if (declined && outcome !== 'stopped') failures.push({job: key, what: 'a declined job ended ' + outcome});
  if (!declined && outcome !== 'done') failures.push({job: key, what: 'the approve path ended ' + outcome});

  table.push({
    job: key, path: declined ? 'decline' : 'approve', outcome,
    writes: String(previewWrites.length),
    controls: String(controls.length),
    readback: readbackOp ? (readbackOp!.matches ? 'matches' : 'differs') : 'none',
    gate: gate ? 'asked' : 'none',
    criteria: metInStream + ' met / shown ' + seen.criteriaShown,
    console: seen.consoleErrors.length + seen.pageErrors.length,
    foreign: seen.foreignRequests.length,
  });
}

const header = ['job', 'path', 'outcome', 'writes', 'controls', 'readback', 'gate', 'criteria', 'console', 'foreign'];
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
  console.log('All four change jobs: the canvas shows the writes, the controls, the replay and the readback from the stream\'s own values, and the streams are clean and decision-led.');
}
