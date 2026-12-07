// The dispositions a stream resolved in each ledger, in the order the canvas lists its rows
// (src/stream/store.ts, ledgerRows), so the browser acceptance compares like with like. It
// reads the stream's own operations, not the store, so a canvas that drops or misplaces a
// row still fails the comparison.
// - A row's place is its index, or its key when it has none. A row resolved again at its
//   place replaces itself where it first stood.
// - A ledger that declared its rows lists them in its slots' order; a resolved row at an
//   index no slot names follows, by index, so a canvas that hides it fails.
// - Any other ledger lists its rows by index, a row with no index at 0, ties in the order
//   they first arrived.
interface StreamRow {
  index?: number;
  key?: string;
  disposition?: string;
}
interface StreamOp {
  op: string;
  regionId?: string;
  region?: {regionId: string; kind: string; slots?: ReadonlyArray<{index: number}>};
  rows?: ReadonlyArray<StreamRow>;
}

export function ledgerDispositions(ops: ReadonlyArray<StreamOp>): Record<string, string[]> {
  const slotOrder = new Map<string, number[]>();
  const placed = new Map<string, Map<string, StreamRow>>();
  for (const op of ops) {
    if (op.op === 'region.opened' && op.region?.kind === 'ledger' && op.region.slots?.length) {
      slotOrder.set(op.region.regionId, op.region.slots.map((slot) => slot.index));
    }
    if (op.op !== 'rows.resolved' || op.regionId === undefined) continue;
    const rows = placed.get(op.regionId) ?? new Map<string, StreamRow>();
    placed.set(op.regionId, rows);
    for (const row of op.rows ?? []) rows.set(row.index !== undefined ? 'i' + row.index : 'k' + (row.key ?? ''), row);
  }
  return Object.fromEntries([...placed].map(([regionId, rows]) => {
    const slots = slotOrder.get(regionId);
    let listed: StreamRow[];
    if (slots) {
      const inSlots = new Set(slots);
      listed = [
        ...slots.flatMap((index) => rows.get('i' + index) ?? []),
        ...[...rows.values()].filter((row) => row.index === undefined || !inSlots.has(row.index)).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)),
      ];
    } else {
      listed = [...rows.values()].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    }
    return [regionId, listed.map((row) => row.disposition ?? '')];
  }));
}
