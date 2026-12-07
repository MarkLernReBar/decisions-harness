// Derives the change variants of the sample's T06 gate into fixtures/streams/, one file
// per canvas path (ADR 0011). Run: node scripts/write-change-streams.ts
//
// Each variant is the whole sample job with its gate section modified, so the canvas
// replays a complete job. The clean approve passes checkStream; the failing variants
// carry contradicted claims on purpose — that is what the canvas must show from the
// values.
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import type {CoreOp} from '../src/contracts/stream.ts';
import {sampleStream, ids, digestOf, producers} from '../test/fixtures/sample-stream.ts';

const OUT_DIR = fileURLToPath(new URL('../fixtures/streams/', import.meta.url));

const clone = (ops: readonly CoreOp[]): CoreOp[] => JSON.parse(JSON.stringify(ops)) as CoreOp[];
const write = (name: string, ops: readonly CoreOp[]): void => {
  const text = ops.map((op) => JSON.stringify(op)).join('\n') + '\n';
  writeFileSync(OUT_DIR + name, text);
  console.log(name, ops.length, 'operations');
};

const gateOf = (ops: CoreOp[]): Extract<CoreOp, {op: 'gate.requested'}> => {
  const gate = ops.find((op) => op.op === 'gate.requested');
  if (!gate || gate.op !== 'gate.requested') throw new Error('the sample has no gate');
  return gate;
};

const writePlace = (gate: Extract<CoreOp, {op: 'gate.requested'}>, recordId: string) =>
  gate.preview.writes.find((write) => write.recordId === recordId);

// A clean approve: the sample as it stands.
const clean = clone(sampleStream());
write('change-clean.ndjson', clean);

// A decline: the operator declines the exact action; nothing is written and the job ends
// stopped with the partial work kept.
const decline = clone(sampleStream());
{
  const gateIndex = decline.findIndex((op) => op.op === 'gate.requested');
  decline.splice(gateIndex + 1, decline.length - gateIndex - 1);
  const gate = gateOf(decline);
  decline.push({op: 'gate.answered', gateId: gate.gateId, answer: 'declined', digest: gate.action.digest, by: producers.operator});
  decline.push({op: 'stage.ended', stageId: ids.stages.change, outcome: 'stopped', by: producers.operator});
  const stoppedAt = decline.filter((op) => op.op === 'criterion.checked').map((op) => ({criterionId: op.criterionId, met: op.met}));
  decline.push({
    op: 'job.ended',
    outcome: 'stopped',
    criteria: stoppedAt,
    reason: 'Stopped before the change. Work completed so far is kept; nothing was written.',
    by: producers.operator,
  });
}
write('change-decline.ndjson', decline);

// A replay that disagrees: on the copy, one write never landed, while the stream still
// says preview and replay agree. The values contradict the claim.
const replayDisagrees = clone(sampleStream());
{
  const gate = gateOf(replayDisagrees);
  const write = writePlace(gate, 'enr-9')!;
  const read = gate.replay.read!.find((value) => value.recordId === write.recordId && value.field === write.field)!;
  read.value = write.before; // the copy still holds the old value at this place
}
write('change-replay-disagrees.ndjson', replayDisagrees);

// A readback that misses a write: the sandbox read one write short, and its change log
// omits the same place, while the stream says the readback matches.
const readbackMisses = clone(sampleStream());
{
  const gate = gateOf(readbackMisses);
  const write = writePlace(gate, 'enr-19')!;
  const readback = readbackMisses.find((op) => op.op === 'readback.checked');
  if (!readback || readback.op !== 'readback.checked') throw new Error('no readback');
  readback.read = readback.read!.filter((value) => !(value.recordId === write.recordId && value.field === write.field));
  readback.changed = readback.changed!.filter((place) => !(place.recordId === write.recordId && place.field === write.field));
  readback.checked = gate.preview.writes.length - 1;
}
write('change-readback-misses.ndjson', readbackMisses);

// A control that changed: a trigger wrote over a declared control in the sandbox.
const controlChanged = clone(sampleStream());
{
  const gate = gateOf(controlChanged);
  const control = gate.controls![0]!;
  const readback = controlChanged.find((op) => op.op === 'readback.checked');
  if (!readback || readback.op !== 'readback.checked') throw new Error('no readback');
  const value = readback.read!.find((entry) => entry.recordId === control.recordId && entry.field === control.field)!;
  value.value = 'removed'; // the control's place no longer holds its declared value
  if (!readback.changed!.some((place) => place.recordId === control.recordId && place.field === control.field)) {
    readback.changed!.push({recordId: control.recordId, object: control.object, field: control.field});
  }
}
write('change-control-changed.ndjson', controlChanged);

// A change outside the write set: the destination's own change log shows a place the
// write set never touched.
const outside = clone(sampleStream());
{
  const gate = gateOf(outside);
  const control = gate.controls![1]!;
  const extra = {recordId: control.recordId, object: control.object, field: 'created_at'};
  const replay = outside.find((op) => op.op === 'gate.requested');
  if (!replay || replay.op !== 'gate.requested') throw new Error('no gate');
  replay.replay.changed!.push(extra);
  const readback = outside.find((op) => op.op === 'readback.checked');
  if (!readback || readback.op !== 'readback.checked') throw new Error('no readback');
  readback.changed!.push(extra);
  readback.read!.push({...extra, value: '2026-12-02T09:14:00Z'});
}
write('change-outside.ndjson', outside);

// A readback in a later stage: the change stage ships, and the readback lands in its own
// stage, whose readback region shows it (A15's shape).
const laterStage = clone(sampleStream());
{
  const stage = {
    stageId: 'T06.s4', shape: 'change' as const, title: 'Read the writes back at the sandbox',
    regions: [], checks: [ids.criteria.readback],
  };
  const amendIndex = laterStage.findIndex((op) => op.op === 'program.amended');
  laterStage.splice(amendIndex + 1, 0, {
    op: 'program.amended',
    amendmentId: 'amend-readback',
    after: ids.stages.change,
    source: 'library',
    libraryJob: 'T06',
    stages: [stage],
    criteria: [],
    reason: 'The writes are read back in their own stage.',
    by: producers.decision,
  });
  const readbackIndex = laterStage.findIndex((op) => op.op === 'readback.checked');
  laterStage.splice(
    readbackIndex,
    0,
    {op: 'stage.ended', stageId: ids.stages.change, outcome: 'complete', by: producers.code},
    {op: 'stage.started', stageId: 'T06.s4', status: 'Reading the writes back at crm-sandbox/tenant-sample', by: producers.code},
    {
      op: 'region.opened', stageId: 'T06.s4',
      region: {regionId: 'readback', kind: 'readback', title: 'Read back at crm-sandbox/tenant-sample'},
      by: producers.code,
    },
  );
  // The readback that follows now arrives while s4 is the running stage; the criterion is
  // checked after it, and the change stage's earlier completion is already recorded.
  const criterionIndex = laterStage.findIndex((op) => op.op === 'criterion.checked' && op.criterionId === ids.criteria.readback);
  if (criterionIndex < readbackIndex) throw new Error('the readback criterion is not after the readback');
}
write('change-readback-later.ndjson', laterStage);

void digestOf;

// A variant whose change log omits a write while still reading it: the canvas must name
// the write the log does not show, and the checker flags the log (ADR 0011 review M1).
{
  const logOmits = clone(sampleStream());
  const gate = gateOf(logOmits);
  const omitted = writePlace(gate, 'enr-9')!;
  const readback = logOmits.find((op) => op.op === 'readback.checked');
  if (!readback || readback.op !== 'readback.checked') throw new Error('no readback');
  readback.changed = readback.changed!.filter((place) => !(place.recordId === omitted.recordId && place.field === omitted.field));
  // The read still holds the new value: only the log is short.
  write('change-log-omits-write.ndjson', logOmits);
}
