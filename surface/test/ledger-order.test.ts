// The browser acceptance lists a stream's ledger rows in the order the canvas lists them
// (canvas review r3, L2). Both read the same rules from the stream, separately: the store to
// draw the ledger, test/browser/ledger-order.ts to check what was drawn.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {apply, findRegion, initialJobState, ledgerRows, type JobState} from '../src/stream/store.ts';
import {ledgerDispositions} from './browser/ledger-order.ts';
import {producers, sampleStream} from './fixtures/sample-stream.ts';

type Op = Parameters<typeof apply>[1];
const fold = (ops: Iterable<Op>): JobState => {
  let state = initialJobState;
  for (const op of ops) state = apply(state, op);
  return state;
};

// The sample up to its first stage, so the test's own ledgers have a stage to open in.
const sample = sampleStream();
const started = sample.findIndex((op) => op.op === 'stage.started');
const stageId = (sample[started] as Extract<Op, {op: 'stage.started'}>).stageId;
const base = (): Op[] => sample.slice(0, started + 1);

const opened = (regionId: string, total: number, slots?: Array<{index: number; key: string}>): Op => ({
  op: 'region.opened', stageId,
  region: {
    regionId, kind: 'ledger', title: 'Rows', fields: ['Company', 'Disposition', 'Reason'], total,
    ...(slots ? {slots: slots.map((slot) => ({...slot, cells: [slot.key, '', '']}))} : {}),
  },
  by: producers.code,
});
const resolved = (regionId: string, rows: Array<{index?: number; key: string; disposition: string}>): Op => ({
  op: 'rows.resolved', regionId,
  rows: rows.map((row) => ({...row, cells: [row.key, row.disposition, ''], sources: ['webinar-registrants']})),
  by: producers.decision,
});
// What the canvas lists: every row it shows with a decision, in its order.
const shown = (ops: Op[], regionId: string): string[] => {
  const state = fold(ops);
  assert.equal(state.error, null);
  return ledgerRows(findRegion(state, regionId)!).flatMap((row) => (row.resolved ? [row.resolved.disposition ?? ''] : []));
};
const agree = (ops: Op[], regionId: string, expected: string[]): void => {
  assert.deepEqual(shown(ops, regionId), expected, 'the canvas');
  assert.deepEqual(ledgerDispositions(ops as Parameters<typeof ledgerDispositions>[0])[regionId], expected, 'the acceptance');
};

test('a ledger mixing rows with and without an index lists them in one order on both sides', () => {
  const ops = [...base(), opened('mixed', 2), resolved('mixed', [{index: 1, key: 'Brightwell Foods', disposition: 'send'}, {key: 'Alder Freight', disposition: 'hold'}])];
  agree(ops, 'mixed', ['hold', 'send']);
});

test('a row resolved again keeps its place; a repeat at another index is its own row', () => {
  const ops = [
    ...base(), opened('again', 3),
    resolved('again', [{index: 2, key: 'Dunmore Tooling', disposition: 'send'}, {index: 0, key: 'Alder Freight', disposition: 'hold'}]),
    resolved('again', [{index: 2, key: 'Dunmore Tooling', disposition: 'exclude'}, {index: 1, key: 'Alder Freight', disposition: 'send'}]),
  ];
  agree(ops, 'again', ['hold', 'send', 'exclude']);
});

test('a ledger that declared its rows lists them in its slots\' order, and then any row no slot names', () => {
  const ops = [
    ...base(),
    opened('slotted', 4, [{index: 2, key: 'Dunmore Tooling'}, {index: 0, key: 'Alder Freight'}, {index: 1, key: 'Brightwell Foods'}]),
    resolved('slotted', [
      {index: 0, key: 'Alder Freight', disposition: 'send'}, {index: 1, key: 'Brightwell Foods', disposition: 'hold'},
      {index: 3, key: 'Corran Mills', disposition: 'withhold'}, {index: 2, key: 'Dunmore Tooling', disposition: 'exclude'},
    ]),
  ];
  agree(ops, 'slotted', ['exclude', 'send', 'hold', 'withhold']);
});
