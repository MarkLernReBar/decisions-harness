// What the rewind check expects the page to show at each step of a recorded stream (ADR 0019),
// folded here with the store, apart from the page. Per position: the criteria met and their count,
// the regions the flow draws, whether the job has ended, the strip's caption sentence and its
// producer word. Also: where the strip's marks are, and the holds a replay of the stream stops at,
// in the stream's order.
// Usage: node test/browser/rewind_expect.ts <stream.ndjson>  (prints JSON)
import {readFileSync} from 'node:fs';
import type {CoreOp} from '../../src/contracts/stream.ts';
import {criteriaStatus, JobStore} from '../../src/stream/store.ts';
import {validateLine} from '../../src/stream/client.ts';
import {provenanceOf} from '../../src/canvas/provenance.ts';
import {beforeOf, captionOf, markersOf} from '../../src/canvas/rewind/rewind.ts';

const path = process.argv[2];
if (!path) throw new Error('usage: node rewind_expect.ts <stream.ndjson>');
const store = new JobStore();
const ops: CoreOp[] = [];
readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
  const result = validateLine(line, index + 1);
  if (!result.ok) throw new Error(path + ':' + (index + 1) + ' is not a valid op');
  if (result.op) {
    ops.push(result.op);
    store.dispatch(result.op);
  }
});
const steps = store.getSteps();
const positions = steps.map((step, index) => {
  const {state} = step;
  const status = criteriaStatus(state);
  return {
    at: index + 1,
    met: status.filter((entry) => entry.met === true).length,
    criteria: status.length,
    regions: new Set(state.flow.flatMap((entry) => (entry.kind === 'region' ? [entry.regionId] : []))).size,
    ended: state.ended !== null,
    caption: captionOf(step, beforeOf(steps, index)),
    word: provenanceOf(step.op.by),
  };
});
// The replay holds at every gate and every request, except a scenario request the stream already
// answers with the person's own change (replay.ts); `gate`, or the request's kind, in stream order.
const holds = ops.flatMap((op, index): string[] => {
  if (op.op === 'gate.requested') return ['gate'];
  if (op.op !== 'input.requested') return [];
  const answeredInStream = op.kind === 'scenario'
    && ops.slice(index + 1).some((later) => later.op === 'scenario.changed' && later.requestId === op.requestId);
  return answeredInStream ? [] : [op.kind];
});
console.log(JSON.stringify({count: steps.length, marks: markersOf(steps).map(({at, kind}) => ({at, kind})), positions, holds}));
