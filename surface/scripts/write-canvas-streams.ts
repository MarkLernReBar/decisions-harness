// Writes the Phase 3 canvas fixtures (ADR 0012) into fixtures/streams/ for the development
// replay and canvas_check: the N05 reconciliation, its variants (a figure that rolls after
// its reconciliation, a reconciliation of all causes and none open), the N04 scenario before
// and after the person's change, and a recalculation that marks four months moved.
// Run: node scripts/write-canvas-streams.ts
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {bookConstruction, measureIds, measureStream, planIds, planStream, hireSteps, valuesOf} from '../test/fixtures/measure-plan-stream.ts';
import type {CoreOp} from '../src/contracts/stream.ts';

const OUT_DIR = fileURLToPath(new URL('../fixtures/streams/', import.meta.url));

// Every fixture the canvas check replays, by name.
export function canvasFixtures(): Record<string, CoreOp[]> {
  const written: Record<string, CoreOp[]> = {};
  const put = (name: string, ops: readonly CoreOp[]): void => { written[name] = [...ops]; };

  // The reconciliation as the boundary tests hold it: two figures, three differences (a data
  // error, a definition, an open question), every difference owned.
  put('n05-reconciliation', measureStream());

  // The same job, with the operating book rolling to a new value after the reconciliation:
  // the variance list is behind, so the job stops short of done and says why. The roll: the
  // CRM amount on the Harbor Freight deal was corrected from 50,000 to 55,000.
  const rolled = measureStream().slice(0, -1);
  if (rolled.at(-1)?.op !== 'stage.ended') throw new Error('the measure stream ends with stage.ended');
  const rolledConstruction = bookConstruction().map((step) =>
    step.stepId === 'opp-101' ? {...step, value: 55000}
    : step.stepId === 'book' ? {...step, value: 115000}
    : step);
  put('n05-rolled', [
    ...rolled,
    {
      op: 'figure.settled', regionId: measureIds.regions.figures, key: measureIds.figures.book,
      label: 'Operating book', value: 115000, unit: 'USD', asOf: '2026-11-30', construction: rolledConstruction, by: {kind: 'code'},
    },
    {
      op: 'job.ended', outcome: 'stopped',
      criteria: [
        {criterionId: measureIds.criteria.recomputes, met: true},
        {criterionId: measureIds.criteria.owned, met: true},
      ],
      reason: 'The operating book rolled to 115,000 after the reconciliation, so the variance list no longer stands. Nothing was sent.',
      by: {kind: 'code'},
    },
  ]);

  // The same job, with the third difference given its cause: a reconciliation of all causes
  // and none open, so nothing of the gap rests on an open question.
  put('n05-all-causes', measureStream().map((op) => {
    if (op.op !== 'reconciliation.settled') return op;
    return {
      ...op,
      differences: op.differences.map((difference) => (difference.differenceId === 'line-5-unmatched'
        ? {
          ...difference,
          openQuestion: undefined,
          cause: 'Finance booked a renewal on line 5 that no CRM deal carries; the match is unsettled until RevOps names the deal.',
        }
        : difference)),
    };
  }).map((op) => {
    // The criterion note no longer rests on an open question.
    if (op.op !== 'criterion.checked' || op.criterionId !== measureIds.criteria.owned) return op;
    return {...op, note: '20,000 = 5,000 data error + 20,000 definition - 5,000 renewal with no matching deal'};
  }));

  // The N04 delayed hire, after the person's change: the start moved to February, and the
  // recalculated values mark three months of capacity and Q1.
  put('n04-scenario', planStream());

  // The same job before the person's change: the scenario is set, the request is open, and
  // nothing has been recalculated. The replay holds here.
  const beforeAt = planStream().findIndex((op) => op.op === 'input.requested' && op.requestId === planIds.requests.change);
  if (beforeAt === -1) throw new Error('the plan stream asks the operator for a change');
  put('n04-scenario-before', planStream().slice(0, beforeAt + 1));

  // The same job with the person's change moving the baseline start to March: the
  // recalculated values mark four months of capacity (Jan through Apr), and the two cases
  // come together at the moved start, so the gap closes.
  put('n04-four-months', planStream().map((op): CoreOp => {
    if (op.op === 'scenario.changed' && op.changeId === planIds.change) {
      // The change now sets the baseline alone, so the scenario field goes.
      const {scenario: _dropped, ...change} = op;
      return {...change, baseline: 3};
    }
    if (op.op === 'scenario.recalculated' && op.changeId === planIds.change) {
      return {...op, steps: valuesOf(hireSteps({baseline: 3, scenario: 3}))};
    }
    if (op.op === 'criterion.checked' && op.criterionId === planIds.criteria.recalculates) {
      return {...op, note: 'Setting the baseline start to March recalculated both cases and the gap: Jan through Apr moved onto the ramp, and the cases now agree.'};
    }
    return op;
  }));

  return written;
}

// Writing is the module's own work, so `node scripts/write-canvas-streams.ts` refreshes the
// files; the test imports canvasFixtures() for the same content.
const fixtures = canvasFixtures();
for (const [name, ops] of Object.entries(fixtures)) {
  writeFileSync(OUT_DIR + name + '.ndjson', ops.map((op) => JSON.stringify(op)).join('\n') + '\n');
}
console.log('wrote the Phase 3 canvas fixtures into fixtures/streams/: ' + Object.keys(fixtures).join(', '));
