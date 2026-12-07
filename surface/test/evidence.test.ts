// The evidence inspector's data (ADR 0018): every target the canvas can open, folded from real
// recorded streams. Each assertion reads the raw ops, not the store, for what the view must say.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {test} from 'node:test';
import type {CoreOp, Producer, Receipt} from '../src/contracts/stream.ts';
import {apply, initialJobState, type JobState} from '../src/stream/store.ts';
import {provenanceOf} from '../src/canvas/provenance.ts';
import {
  decodeTarget, encodeTarget, evidenceDecision, evidenceGroup, evidenceOf, evidenceTargets, markExcerpt,
  listingOf, nextWithSameDecision, placeName, sameTarget, sourceTitle, stepTarget, type EvidenceTarget, type EvidenceView,
} from '../src/canvas/evidence/evidence.ts';

const STREAMS = [
  'phase1/T01', 'phase1/M04', 'library/T07', 'library/M11', 'library/E07', 'library/T10',
  'phase4/E06', 'phase4/A08', 'phase2/A05',
] as const;

const opsOf = (name: string): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/' + name + '.ndjson', import.meta.url), 'utf8')
    .split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line) as CoreOp);

const fold = (ops: readonly CoreOp[]): JobState => {
  let state = initialJobState;
  for (const op of ops) state = apply(state, op);
  assert.equal(state.error, null, 'the stream folds without an error');
  return state;
};

const folded = new Map<string, {ops: CoreOp[]; state: JobState}>(STREAMS.map((name): [string, {ops: CoreOp[]; state: JobState}] => {
  const ops = opsOf(name);
  return [name, {ops, state: fold(ops)}];
}));

const withProducer = (by: Producer) => by;

// What the op that made a target says, read from the raw ops: its receipts and its own producer.
interface Expected {
  receipts: Receipt[];
  by: Producer;
}

function expectedOf(ops: readonly CoreOp[], target: EvidenceTarget): Expected {
  switch (target.kind) {
    case 'row': {
      // The row's place is its slot index ('i3') or its key ('kName').
      const rows = ops.flatMap((op) => (op.op === 'rows.resolved' && op.regionId === target.regionId ? op.rows.map((row) => ({row, by: op.by})) : []));
      const at = target.place.startsWith('i') ? rows.filter(({row}) => row.index === Number(target.place.slice(1))) : rows.filter(({row}) => row.index === undefined && row.key === target.place.slice(1));
      const last = at[at.length - 1];
      assert.ok(last, 'a row for ' + target.place);
      return {receipts: last.row.receipts ?? [], by: last.by};
    }
    case 'recorded': {
      const op = ops.filter((candidate) => candidate.op === 'fields.recorded')[target.index];
      assert.ok(op && op.op === 'fields.recorded');
      const value = op.values.find((candidate) => candidate.field === target.field)!;
      return {receipts: value.receipts, by: op.by};
    }
    case 'cause': {
      const ranked = ops.filter((op) => op.op === 'causes.ranked' && op.regionId === target.regionId).at(-1)!;
      assert.equal(ranked.op, 'causes.ranked');
      return {receipts: ranked.causes.find((cause) => cause.causeId === target.causeId)!.receipts, by: ranked.by};
    }
    case 'event': {
      const placed = ops.find((op) => op.op === 'event.placed' && op.regionId === target.regionId && op.event.eventId === target.eventId)!;
      assert.equal(placed.op, 'event.placed');
      return {receipts: placed.event.receipts, by: placed.by};
    }
    case 'criterion': {
      const checked = ops.filter((op) => op.op === 'criterion.checked' && op.criterionId === target.criterionId).at(-1)!;
      assert.equal(checked.op, 'criterion.checked');
      return {receipts: checked.evidence, by: checked.by};
    }
    case 'write': {
      const gate = ops.find((op) => op.op === 'gate.requested')!;
      assert.equal(gate.op, 'gate.requested');
      return {receipts: [], by: gate.by};
    }
    case 'readback': {
      // These streams read back once each, so the read-back is that op's.
      const readbacks = ops.filter((op) => op.op === 'readback.checked');
      assert.equal(readbacks.length, 1, 'one read-back in the stream');
      return {receipts: [], by: readbacks[0]!.by};
    }
    case 'case': {
      const op = ops.filter((candidate) => candidate.op === 'cases.classified' && candidate.regionId === target.regionId && candidate.definitionId === target.definitionId).at(-1)!;
      assert.equal(op.op, 'cases.classified');
      return {receipts: op.cases.find((one) => one.caseId === target.caseId)!.receipts, by: op.by};
    }
    case 'claim': {
      const draft = ops.filter((op) => op.op === 'draft.written' && op.draftId === target.draftId).at(-1)!;
      assert.equal(draft.op, 'draft.written');
      const claims = ops.filter((op) => op.op === 'claims.checked' && op.draftId === target.draftId).at(-1)!;
      assert.equal(claims.op, 'claims.checked');
      const facts = ops.flatMap((op) => (op.op === 'facts.settled' ? op.facts : []));
      const receipts = draft.sentences[target.index]!.cites.flatMap((id) => facts.find((fact) => fact.factId === id)?.receipts ?? []);
      return {receipts, by: claims.by};
    }
    case 'fact': {
      const op = ops.find((candidate) => candidate.op === 'facts.settled' && candidate.facts.some((fact) => fact.factId === target.factId))!;
      assert.equal(op.op, 'facts.settled');
      return {receipts: op.facts.find((fact) => fact.factId === target.factId)!.receipts, by: op.by};
    }
    case 'figure': {
      const op = ops.filter((candidate) => candidate.op === 'figure.settled' && candidate.key === target.key).at(-1)!;
      assert.equal(op.op, 'figure.settled');
      return {receipts: op.construction.flatMap((step) => step.receipts), by: op.by};
    }
  }
}

// ----------------------------------------------------------------------------------- the data

test('the streams give targets of the kinds the spec names (so the assertions below are not vacuous)', () => {
  const kinds = new Set<string>();
  for (const {state} of folded.values()) for (const target of evidenceTargets(state)) kinds.add(target.kind);
  for (const kind of ['row', 'recorded', 'cause', 'event', 'criterion', 'write', 'readback', 'case', 'claim', 'fact', 'figure']) {
    // case and figure are not in these nine streams' shapes: the measure and define kinds come
    // from the generated fixtures below.
    if (kind === 'case' || kind === 'figure') continue;
    assert.ok(kinds.has(kind), 'no stream gave a ' + kind + ' target; got ' + [...kinds].join(', '));
  }
});

test('for every target: receipts deep-equal the op\'s, the producer is the op\'s, alsoCitedBy is symmetric', () => {
  let checked = 0;
  for (const [name, {ops, state}] of folded) {
    const targets = evidenceTargets(state);
    const keys = targets.map(encodeTarget);
    assert.equal(new Set(keys).size, keys.length, name + ': targets are unique');
    const views = new Map<string, EvidenceView>();
    for (const target of targets) {
      const view = evidenceOf(state, target);
      assert.ok(view, name + ': ' + encodeTarget(target) + ' has a view');
      views.set(encodeTarget(target), view);
      const expected = expectedOf(ops, target);
      assert.deepEqual(view.receipts, expected.receipts, name + ': receipts of ' + encodeTarget(target));
      assert.deepEqual(view.producer?.by, withProducer(expected.by), name + ': producer of ' + encodeTarget(target));
      assert.equal(view.producer?.word, provenanceOf(expected.by));
      assert.ok(!view.gaps.some((gap) => gap.about === 'producer'), name + ': ' + encodeTarget(target) + ' names its own producer');
      if (view.receipts.length === 0) assert.ok(view.gaps.some((gap) => gap.about === 'receipts'), name + ': a target with no receipts says so');
      else assert.ok(!view.gaps.some((gap) => gap.about === 'receipts'), name + ': a target with receipts claims no gap');
      checked += 1;
    }
    for (const [key, view] of views) {
      for (const other of view.alsoCitedBy) {
        const back = views.get(encodeTarget(other))!;
        assert.ok(back.alsoCitedBy.some((target) => encodeTarget(target) === key), name + ': ' + key + ' cites with ' + encodeTarget(other) + ', so it cites with ' + key);
        assert.notEqual(encodeTarget(other), key, 'a target is not cited by itself');
      }
      // Every shared record is a record both cite.
      for (const other of view.alsoCitedBy) {
        const ours = new Set(view.receipts.flatMap((receipt) => (receipt.recordId === undefined ? [] : [receipt.sourceId + '\u0000' + receipt.recordId])));
        const theirs = views.get(encodeTarget(other))!.receipts.some((receipt) => receipt.recordId !== undefined && ours.has(receipt.sourceId + '\u0000' + receipt.recordId));
        assert.ok(theirs, name + ': ' + encodeTarget(other) + ' shares a record with ' + key);
      }
    }
  }
  assert.ok(checked > 40, 'checked ' + checked + ' targets');
});

test('some target is cited by another (the symmetry check has something to bite on)', () => {
  const pairs = [...folded.values()].flatMap(({state}) => evidenceTargets(state).map((target) => evidenceOf(state, target)!).filter((view) => view.alsoCitedBy.length));
  assert.ok(pairs.length > 0);
});

test('a write and a read-back say what the stream does not carry; a criterion names who checked it and its evidence', () => {
  const {ops, state} = folded.get('library/E07')!;
  const write = evidenceTargets(state).find((target) => target.kind === 'write')!;
  const view = evidenceOf(state, write)!;
  assert.deepEqual(view.receipts, []);
  assert.match(view.gaps.find((gap) => gap.about === 'receipts')!.text, /carries no receipts/);
  assert.deepEqual(view.producer?.by, ops.find((op) => op.op === 'gate.requested')!.by);
  assert.match(view.value ?? '', / → /);
  assert.ok(view.reason, 'the write says why: the action\'s summary');
  const readback = evidenceTargets(state).find((target) => target.kind === 'readback')!;
  assert.equal(evidenceOf(state, readback)!.decision, 'matches');
  const criterion = evidenceTargets(state).find((target) => target.kind === 'criterion')!;
  const criterionView = evidenceOf(state, criterion)!;
  const checkedOp = ops.filter((op) => op.op === 'criterion.checked' && criterion.kind === 'criterion' && op.criterionId === criterion.criterionId).at(-1)!;
  assert.equal(checkedOp.op, 'criterion.checked');
  assert.deepEqual(criterionView.producer?.by, checkedOp.by, 'a criterion names who checked it');
  assert.deepEqual(criterionView.receipts, checkedOp.evidence, 'and the evidence its check cited');
  assert.deepEqual(criterionView.criterion?.id, criterion.kind === 'criterion' ? criterion.criterionId : '');
});

test('the criterion a recorded value serves is only the one the stream names', () => {
  const {state, ops} = folded.get('phase1/T01')!;
  const recorded = evidenceTargets(state).filter((target) => target.kind === 'recorded');
  assert.ok(recorded.length > 0);
  const asked = ops.filter((op) => op.op === 'input.requested');
  for (const target of recorded) {
    const view = evidenceOf(state, target)!;
    if (view.criterion === null) continue;
    const named = state.criteria.some((criterion) => criterion.id === view.criterion!.id);
    assert.ok(named, 'the criterion exists');
    assert.ok(asked.some((op) => op.op === 'input.requested' && op.criterionId === view.criterion!.id) || state.criteria.some((criterion) => criterion.check.kind === 'fields-recorded' && criterion.id === view.criterion!.id));
  }
  // Rows and events do not say which criterion they serve; the view does not guess one.
  for (const target of evidenceTargets(folded.get('phase1/M04')!.state)) {
    if (target.kind === 'row' || target.kind === 'event') assert.equal(evidenceOf(folded.get('phase1/M04')!.state, target)!.criterion, null);
  }
});

test('a draft claim carries the receipts of the facts its sentence cites, and a brief fact its own', () => {
  const {state} = folded.get('phase4/E06')!;
  const claims = evidenceTargets(state).filter((target) => target.kind === 'claim');
  const facts = evidenceTargets(state).filter((target) => target.kind === 'fact');
  assert.ok(claims.length > 0 && facts.length > 0);
  const claim = evidenceOf(state, claims[0]!)!;
  assert.ok(['supported', 'not supported'].includes(claim.decision ?? ''));
  assert.ok(claim.producer?.by.kind === 'decision', 'a decision model checked the claim');
  assert.equal(evidenceOf(state, facts[0]!)!.kindLabel, 'Brief fact');
});

test('the define, measure and monitor kinds: cases, figures and a monitor stream fold into targets', () => {
  const state = fold(opsOf('phase4/N13'));
  const cases = evidenceTargets(state).filter((target) => target.kind === 'case');
  assert.ok(cases.length > 0, 'N13 classifies cases');
  const ops = opsOf('phase4/N13');
  for (const target of cases) {
    const view = evidenceOf(state, target)!;
    const expected = expectedOf(ops, target);
    assert.deepEqual(view.receipts, expected.receipts);
    assert.deepEqual(view.producer?.by, expected.by);
    assert.ok(view.decision, 'a case names its class');
  }
  const measured = fold(opsOf('phase3/N05'));
  const figures = evidenceTargets(measured).filter((target) => target.kind === 'figure');
  assert.ok(figures.length > 0, 'N05 settles figures');
  const measuredOps = opsOf('phase3/N05');
  for (const target of figures) {
    const view = evidenceOf(measured, target)!;
    const expected = expectedOf(measuredOps, target);
    assert.deepEqual(view.receipts, expected.receipts);
    assert.deepEqual(view.producer?.by, expected.by);
  }
});

// ------------------------------------------------------------------------------------- targets

test('encodeTarget and decodeTarget round-trip every kind, with characters that need escaping', () => {
  const awkward = 'a/b c|d:é%2F?#=&';
  const samples: EvidenceTarget[] = [
    {kind: 'row', regionId: awkward, place: 'i3'},
    {kind: 'recorded', index: 0, field: awkward},
    {kind: 'cause', regionId: 'causes', causeId: awkward},
    {kind: 'event', regionId: 'timeline', eventId: awkward},
    {kind: 'criterion', criterionId: awkward},
    {kind: 'write', regionId: 'writes', object: 'Lead', recordId: awkward, field: 'Owner'},
    {kind: 'readback', regionId: 'writes'},
    {kind: 'case', regionId: 'cases', definitionId: 'd', version: 12, caseId: awkward},
    {kind: 'claim', regionId: 'draft', draftId: 'd', index: 7},
    {kind: 'fact', factId: awkward},
    {kind: 'figure', key: awkward},
  ];
  for (const target of samples) {
    const text = encodeTarget(target);
    assert.ok(!/[\s"<>]/.test(text) || text.includes('%'), 'safe in an attribute: ' + text);
    assert.deepEqual(decodeTarget(text), target);
  }
  // Every target the streams give round-trips too.
  for (const {state} of folded.values()) for (const target of evidenceTargets(state)) assert.deepEqual(decodeTarget(encodeTarget(target)), target);
});

test('decodeTarget refuses what is not a target', () => {
  for (const bad of ['', 'row', 'row/a', 'row/a/b/c', 'nonsense/a', 'recorded/x/field', 'recorded/-1/f', 'recorded/01/f', 'case/r/d/1.5/c', 'claim/r/d/NaN', 'fact/%E0%A4%A', 'criterion//x']) {
    assert.equal(decodeTarget(bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(decodeTarget('criterion/'), {kind: 'criterion', criterionId: ''}, 'an empty id decodes; ids are not empty in the contract, and nothing resolves it');
});

// --------------------------------------------------------------------------------------- keys

const ledger = (name: string) => {
  const {state} = folded.get(name)!;
  const rows = evidenceTargets(state).filter((target) => target.kind === 'row');
  return {state, rows};
};

test('↑ and ↓ move to the previous and next target of the same region, and stay at the ends', () => {
  const {state, rows} = ledger('library/T07');
  assert.ok(rows.length >= 3);
  const order = evidenceTargets(state);
  assert.ok(sameTarget(stepTarget(state, order, rows[0]!, 1), rows[1]!));
  assert.ok(sameTarget(stepTarget(state, order, rows[1]!, -1), rows[0]!));
  assert.ok(sameTarget(stepTarget(state, order, rows[0]!, -1), rows[0]!), 'up from the first row stays');
  assert.ok(sameTarget(stepTarget(state, order, rows.at(-1)!, 1), rows.at(-1)!), 'down from the last row stays');
  // Never leaves the region: from the last row of the ledger, down does not land on a criterion or a recorded value.
  const group = evidenceGroup(state, rows[0]!);
  assert.equal(evidenceGroup(state, stepTarget(state, order, rows[2]!, 1)), group);
});

test('↑ and ↓ follow the order they are given, so the canvas\'s own order (the elements on screen) wins', () => {
  const {state, rows} = ledger('library/T07');
  const reversed = [...rows].reverse();
  assert.ok(sameTarget(stepTarget(state, reversed, rows[1]!, 1), rows[0]!));
  // A target that is not on screen is skipped, because the caller passes only what is.
  const without = rows.filter((_, at) => at !== 1);
  assert.ok(sameTarget(stepTarget(state, without, rows[0]!, 1), rows[2]!));
});

test('N goes to the next target in the region with the same decision, wraps, and stays when there is no other', () => {
  const {state, rows} = ledger('phase1/M04');
  const order = evidenceTargets(state);
  const byDecision = new Map<string, EvidenceTarget[]>();
  for (const row of rows) {
    const decision = evidenceDecision(state, row);
    if (decision !== null) byDecision.set(decision, [...(byDecision.get(decision) ?? []), row]);
  }
  const sharing = [...byDecision.values()].find((list) => list.length >= 2);
  assert.ok(sharing, 'a ledger with two rows of one decision');
  assert.ok(sameTarget(nextWithSameDecision(state, order, sharing[0]!), sharing[1]!));
  assert.ok(sameTarget(nextWithSameDecision(state, order, sharing.at(-1)!), sharing[0]!), 'wraps to the first');
  const alone = [...byDecision.values()].find((list) => list.length === 1);
  if (alone) assert.ok(sameTarget(nextWithSameDecision(state, order, alone[0]!), alone[0]!), 'a decision no other row shares stays');
  // Rows decided differently are skipped.
  for (const target of sharing) assert.equal(evidenceDecision(state, nextWithSameDecision(state, order, target)), evidenceDecision(state, target));
  // A target with no decision does not move.
  const event = evidenceTargets(folded.get('phase1/T01')!.state).find((target) => target.kind === 'event')!;
  const t01 = folded.get('phase1/T01')!.state;
  assert.equal(evidenceDecision(t01, event), null);
  assert.ok(sameTarget(nextWithSameDecision(t01, evidenceTargets(t01), event), event));
});

// ----------------------------------------------------------------------------- source and excerpt

test('a source id that names a material shows the material\'s title; one that does not shows nothing', () => {
  for (const {state} of folded.values()) {
    for (const material of state.frame?.material ?? []) assert.equal(sourceTitle(state, material.id), material.title);
    assert.equal(sourceTitle(state, 'no-such-source'), null);
  }
  assert.ok([...folded.values()].some(({state}) => (state.frame?.material.length ?? 0) > 0), 'some stream has material');
});

test('markExcerpt marks the value wherever the excerpt holds it, and changes no text', () => {
  const excerpt = 'Owner: Dana Reyes (dana reyes) since 2026';
  const parts = markExcerpt(excerpt, [undefined, 'Dana Reyes']);
  assert.equal(parts.map((part) => part.text).join(''), excerpt);
  assert.deepEqual(parts.filter((part) => part.marked).map((part) => part.text), ['Dana Reyes', 'dana reyes']);
  assert.deepEqual(markExcerpt(excerpt, ['Pat Lee', '']), [{text: excerpt, marked: false}], 'no value in the excerpt, nothing marked');
  assert.deepEqual(markExcerpt('42', ['42']), [{text: '42', marked: true}]);
  assert.deepEqual(markExcerpt('abc', ['b'])[1], {text: 'b', marked: true});
});

// Regression: on the sample's Alder Freight row, "Also cited by" listed "Ledger row Alder Freight":
// the same record in stage 4's fixed-rule screen, drawn exactly like the row it was listed on, so
// it read as the row citing itself. What the inspector draws for an item is its kind, its title
// and its place; an entry under "Also cited by" never reads the same as the item it is listed on.
const drawn = (state: JobState, target: EvidenceTarget): string => {
  const listing = listingOf(state, target)!;
  return [listing.kind, listing.title, listing.value ?? '', listing.place ?? ''].join(' | ');
};

// Every recorded stream that folds without an error (the deliberate negatives that fail are not
// a canvas the inspector opens on).
const everyStream = (dir = ''): string[] =>
  readdirSync(new URL('../fixtures/streams/' + dir, import.meta.url), {withFileTypes: true}).flatMap((entry) =>
    entry.isDirectory() ? everyStream(dir + entry.name + '/') : entry.name.endsWith('.ndjson') ? [dir + entry.name.replace(/\.ndjson$/, '')] : []);

test('an item under "Also cited by" never reads the same as the item it is listed on', () => {
  let pairs = 0;
  let streams = 0;
  for (const name of everyStream()) {
    let state = initialJobState;
    for (const op of opsOf(name)) state = apply(state, op);
    if (state.error !== null) continue;
    streams += 1;
    for (const target of evidenceTargets(state)) {
      for (const other of evidenceOf(state, target)!.alsoCitedBy) {
        assert.notEqual(drawn(state, other), drawn(state, target), name + ': ' + encodeTarget(target) + ' lists ' + encodeTarget(other) + ' under the same words');
        pairs += 1;
      }
    }
  }
  assert.ok(streams > 80, 'folded ' + streams + ' streams');
  assert.ok(pairs > 0, 'some item is cited by another');
});

test('a place is the stage\'s number and the card\'s heading, or the contract for a criterion', () => {
  const state = fold(opsOf('sample-t02-t06'));
  const alder = evidenceTargets(state).filter((target) => evidenceOf(state, target)!.title === 'Alder Freight');
  assert.deepEqual(alder.map((target) => placeName(state, target)), [
    'Stage 1: Screen · 24 registrants',
    'Stage 4: Fixed rule · known failures and prospects',
  ]);
  const criterion = evidenceTargets(state).find((target) => target.kind === 'criterion')!;
  assert.equal(placeName(state, criterion), 'Done when');
  const t10 = fold(opsOf('library/T10'));
  const recorded = evidenceTargets(t10).find((target) => target.kind === 'recorded');
  if (recorded) assert.match(placeName(t10, recorded) ?? '', /^Stage \d+: Recorded · /);
});

test('two rows of one ledger with the same record are titled by the stream\'s keys; a unique one by its record', () => {
  const e03 = fold(opsOf('phase1/E03'));
  const cinderfell = evidenceTargets(e03).map((target) => evidenceOf(e03, target)!).filter((view) => view.title.startsWith('Cinderfell Fabrication'));
  assert.deepEqual(cinderfell.map((view) => view.title), ['Cinderfell Fabrication (line 2)', 'Cinderfell Fabrication (line 18)']);
  const cited = cinderfell[0]!.alsoCitedBy.map((target) => evidenceOf(e03, target)!.title);
  assert.ok(cited.includes('Cinderfell Fabrication (line 18)'), 'line 2 lists line 18 by its key: ' + cited.join(', '));
  assert.ok(!cited.includes('Cinderfell Fabrication'), 'no entry reads as the row it is listed on');
  const sample = fold(opsOf('sample-t02-t06'));
  assert.ok(evidenceTargets(sample).some((target) => evidenceOf(sample, target)!.title === 'Alder Freight'), 'a record that appears once in its ledger keeps its own name');
});

test('a recorded value is listed with its value: answers to one question are named by what they say', () => {
  const t07 = fold(opsOf('library/T07'));
  const answers = evidenceTargets(t07).filter((target) => target.kind === 'recorded' && target.field === 'person');
  const listed = answers.map((target) => listingOf(t07, target)!);
  assert.ok(listed.length >= 2, 'T07 records an owner for more than one exception');
  assert.equal(new Set(listed.map((listing) => listing.title)).size, 1, 'they share their question and field');
  assert.equal(new Set(listed.map((listing) => listing.value)).size, listed.length, 'and each is named by its own value');
  const row = evidenceTargets(t07).find((target) => target.kind === 'row');
  if (row) assert.equal(listingOf(t07, row)!.value, null, 'a row is named by its record and place alone');
});
