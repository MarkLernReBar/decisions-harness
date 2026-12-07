// The store keeps who made each item and the records each check rests on (ADR 0018): the
// producer of every row, event and cause, and the producer and evidence of every criterion
// check, exactly as the op that placed it carried them. Checked against every recorded stream,
// with the expectation built from the ops independently of the store.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {apply, initialJobState, regionMakers, type JobState} from '../src/stream/store.ts';
import {validateLine} from '../src/stream/client.ts';
import type {CoreOp, Producer, Receipt} from '../src/contracts/stream.ts';

const ROOT = fileURLToPath(new URL('../fixtures/streams/', import.meta.url));

const streams = (dir: string): string[] =>
  readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? streams(path) : path.endsWith('.ndjson') ? [path] : [];
  });

const opsOf = (path: string): CoreOp[] =>
  readFileSync(path, 'utf8').split('\n').flatMap((line, index) => {
    const result = validateLine(line, index + 1);
    assert.ok(result.ok, path + ':' + (index + 1) + ' is not a valid op');
    return result.op ? [result.op] : [];
  });

interface Expected {
  // regionId -> the producer at each row place, keyed the way the store places a row.
  rows: Map<string, Map<string, Producer>>;
  events: Map<string, Map<string, Producer>>;
  causes: Map<string, Map<string, Producer>>;
  checked: Map<string, {by: Producer; evidence: Receipt[]}>;
}

const expectedOf = (ops: readonly CoreOp[]): Expected => {
  const expected: Expected = {rows: new Map(), events: new Map(), causes: new Map(), checked: new Map()};
  const of = (map: Map<string, Map<string, Producer>>, regionId: string) => {
    if (!map.has(regionId)) map.set(regionId, new Map());
    return map.get(regionId)!;
  };
  for (const op of ops) {
    if (op.op === 'rows.resolved') {
      for (const row of op.rows) of(expected.rows, op.regionId).set(row.index !== undefined ? 'index:' + row.index : 'key:' + row.key, op.by);
    } else if (op.op === 'event.placed') {
      of(expected.events, op.regionId).set(op.event.eventId, op.by);
    } else if (op.op === 'causes.ranked') {
      expected.causes.set(op.regionId, new Map(op.causes.map((cause) => [cause.causeId, op.by])));
    } else if (op.op === 'criterion.checked') {
      expected.checked.set(op.criterionId, {by: op.by, evidence: op.evidence});
    }
  }
  return expected;
};

const fold = (ops: readonly CoreOp[]): JobState => ops.reduce(apply, initialJobState);

test('every row, event, cause and criterion check keeps the producer and evidence of the op that placed it', () => {
  const totals = {streams: 0, rows: 0, events: 0, causes: 0, checked: 0, evidence: 0};
  for (const path of streams(ROOT)) {
    const ops = opsOf(path);
    const state = fold(ops);
    const name = path.slice(ROOT.length);
    assert.equal(state.error, null, name + ' folds without an error');
    const expected = expectedOf(ops);
    totals.streams += 1;
    for (const region of state.regions) {
      const id = region.spec.regionId;
      assert.equal(region.rowBy.length, region.rows.length, name + ' ' + id + ': one producer per row');
      region.rows.forEach((row, at) => {
        const place = row.index !== undefined ? 'index:' + row.index : 'key:' + row.key;
        assert.deepEqual(region.rowBy[at], expected.rows.get(id)?.get(place), name + ' ' + id + ' row ' + place);
        totals.rows += 1;
      });
      assert.deepEqual(Object.keys(region.eventBy).sort(), region.events.map((event) => event.eventId).sort(), name + ' ' + id + ': one producer per event');
      for (const event of region.events) {
        assert.deepEqual(region.eventBy[event.eventId], expected.events.get(id)?.get(event.eventId), name + ' ' + id + ' event ' + event.eventId);
        totals.events += 1;
      }
      assert.deepEqual(Object.keys(region.causeBy).sort(), region.causes.map((cause) => cause.causeId).sort(), name + ' ' + id + ': one producer per cause');
      for (const cause of region.causes) {
        assert.deepEqual(region.causeBy[cause.causeId], expected.causes.get(id)?.get(cause.causeId), name + ' ' + id + ' cause ' + cause.causeId);
        totals.causes += 1;
      }
    }
    assert.deepEqual(Object.keys(state.checked).sort(), [...expected.checked.keys()].sort(), name + ': every checked criterion is kept');
    for (const [criterionId, check] of Object.entries(state.checked)) {
      assert.deepEqual(check.by, expected.checked.get(criterionId)!.by, name + ' ' + criterionId + ': who checked it');
      assert.deepEqual(check.evidence, expected.checked.get(criterionId)!.evidence, name + ' ' + criterionId + ': what it rests on');
      totals.checked += 1;
      totals.evidence += check.evidence.length;
    }
  }
  // The recorded streams exercise every kind this test covers; an empty walk proves nothing.
  assert.ok(totals.streams > 0, 'walked no recorded streams');
  for (const kind of ['rows', 'events', 'causes', 'checked', 'evidence'] as const) assert.ok(totals[kind] > 0, 'saw no ' + kind);
});

test('a row resolved again at the same place takes the producer of the op that resolved it again', () => {
  // The store places a row by its index; the second resolution replaces the row and its producer.
  const indexed = (op: CoreOp): op is Extract<CoreOp, {op: 'rows.resolved'}> => op.op === 'rows.resolved' && op.rows.some((row) => row.index !== undefined);
  const ops = streams(ROOT).map(opsOf).find((candidate) => candidate.some(indexed));
  assert.ok(ops, 'a recorded stream resolves indexed rows');
  const resolved = ops.filter(indexed);
  const first = resolved[0]!;
  const row = first.rows.find((candidate) => candidate.index !== undefined)!;
  const again: CoreOp = {...first, rows: [row], by: first.by.kind === 'code' ? {kind: 'decision', model: 'a-second-model'} : {kind: 'code'}} as CoreOp;
  const upTo = ops.indexOf(first) + 1;
  const before = fold(ops.slice(0, upTo));
  const after = apply(before, again);
  assert.equal(after.error, null);
  const region = after.regions.find((candidate) => candidate.spec.regionId === first.regionId)!;
  const at = region.rows.findIndex((candidate) => candidate.index === row.index);
  assert.equal(region.rows.length, before.regions.find((candidate) => candidate.spec.regionId === first.regionId)!.rows.length, 'the row is replaced, not added');
  assert.deepEqual(region.rowBy[at], (again as {by: Producer}).by);
});

// Who made what each region shows, from the operations alone: every operation that puts something
// in a region, under the region it lands in, read from the operation itself. Rows, events and
// causes come from expectedOf (a row resolved again, or causes ranked again, keep only the latest
// maker); a figure settled again replaces its earlier value; everything else adds its maker.
const SCENARIO_KINDS = ['scenario-inputs', 'scenario-series', 'gap'];
const makersFromOps = (ops: readonly CoreOp[]): Map<string, Producer[]> => {
  const expected = expectedOf(ops);
  const out = new Map<string, Producer[]>();
  const add = (regionId: string | undefined, by: Producer): void => {
    if (regionId !== undefined) out.set(regionId, [...(out.get(regionId) ?? []), by]);
  };
  for (const [regionId, items] of [...expected.rows, ...expected.events, ...expected.causes]) for (const by of items.values()) add(regionId, by);
  const opened: Array<{regionId: string; kind: string; stageId: string | null}> = [];
  const inStage = (stageId: string | null | undefined, kinds: readonly string[]): string[] =>
    opened.filter((region) => region.stageId === stageId && kinds.includes(region.kind)).map((region) => region.regionId);
  const gates = new Map<string, string>();
  const drafts = new Map<string, string>();
  const scenarios = new Map<string, string>();
  const figures = new Map<string, {regionId: string; by: Producer}>();
  const facts = new Set<string>();
  let stage: string | null = null;
  for (const op of ops) {
    switch (op.op) {
      case 'region.opened': opened.push({regionId: op.region.regionId, kind: op.region.kind, stageId: op.stageId ?? null}); break;
      case 'stage.started': stage = op.stageId; break;
      case 'divergence.marked': case 'reconciliation.settled': case 'definition.set': case 'cases.classified':
      case 'teaching.checked': case 'check.set': case 'check.replayed': case 'narrative.delta': case 'narrative.done':
        add(op.regionId, op.by); break;
      case 'draft.written': drafts.set(op.draftId, op.regionId); add(op.regionId, op.by); break;
      case 'claims.checked': add(drafts.get(op.draftId), op.by); break;
      case 'facts.settled':
        if (op.facts.some((fact) => !facts.has(fact.factId))) add(op.regionId, op.by);
        for (const fact of op.facts) facts.add(fact.factId);
        break;
      case 'figure.settled': figures.set(op.key, {regionId: op.regionId, by: op.by}); break;
      case 'gate.requested': {
        const [regionId] = inStage(op.stageId, ['write-set']);
        if (regionId) gates.set(op.gateId, regionId);
        add(regionId, op.by);
        break;
      }
      case 'gate.answered': add(gates.get(op.gateId), op.by); break;
      case 'readback.checked': add(inStage(stage, ['readback'])[0] ?? gates.get(op.gateId), op.by); break;
      case 'scenario.set': scenarios.set(op.scenarioId, op.stageId); for (const id of inStage(op.stageId, SCENARIO_KINDS)) add(id, op.by); break;
      case 'scenario.changed': case 'scenario.recalculated': for (const id of inStage(scenarios.get(op.scenarioId), SCENARIO_KINDS)) add(id, op.by); break;
      default: break;
    }
  }
  for (const {regionId, by} of figures.values()) add(regionId, by);
  return out;
};

test('a region header names who made what it shows, every kind of region, as the operations say', () => {
  // Regression (review F2): the by-line read only rows, events, causes and the readback, and fell
  // back to the operation that opened the region; a definition the extraction model set, a draft
  // the generation model wrote or a check, reconciliation or teaching check another producer made
  // all read "computed". The old version of this test restated the store's own expression.
  const key = (by: Producer) => by.kind + '|' + (by.model ?? '');
  const compared = new Map<string, number>();
  let notOpener = 0;
  let empty = 0;
  for (const path of streams(ROOT)) {
    const ops = opsOf(path);
    const state = fold(ops);
    const name = path.slice(ROOT.length);
    const fromOps = makersFromOps(ops);
    for (const region of state.regions) {
      const id = region.spec.regionId;
      const want = fromOps.get(id);
      const shown = regionMakers(state, region);
      if (!want) {
        // Nothing filled it yet: the header names whoever touched it last, as the operations say.
        const last = ops.findLast((op) => (op.op === 'region.opened' ? op.region.regionId : 'regionId' in op ? op.regionId : undefined) === id)!;
        assert.deepEqual(shown.map(key), [key(last.by)], name + ' ' + id + ' (' + region.spec.kind + '): an empty region names who touched it last');
        empty += 1;
        continue;
      }
      assert.deepEqual(new Set(shown.map(key)), new Set(want.map(key)), name + ' ' + id + ' (' + region.spec.kind + '): who made what it shows');
      assert.equal(new Set(shown.map(key)).size, shown.length, name + ' ' + id + ': each maker once');
      compared.set(region.spec.kind, (compared.get(region.spec.kind) ?? 0) + 1);
      const opener = ops.find((op) => op.op === 'region.opened' && op.region.regionId === id)!;
      if (!want.some((by) => key(by) === key(opener.by))) notOpener += 1;
    }
  }
  // Every kind the review found misnamed, and the kinds the old by-line already read, are walked;
  // and regions whose makers do not include their opener exist, so a fallback to it would fail.
  for (const kind of ['ledger', 'timeline', 'definition', 'check', 'draft', 'reconciliation', 'teaching-check', 'write-set', 'narrative']) {
    assert.ok((compared.get(kind) ?? 0) > 0, 'no recorded region of kind ' + kind + ' was compared');
  }
  assert.ok(notOpener > 0, 'no region whose makers leave out its opener');
  assert.ok(empty > 0, 'no region was compared before anything filled it');
});
