// The proof sheet's content (src/canvas/proof/proof.ts), over real recorded streams folded
// through JobStore. Expected values are counted from the raw ops of each stream, not from the
// view under test.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import type {CoreOp} from '../src/contracts/stream.ts';
import {metCriteriaCount, JobStore} from '../src/stream/store.ts';
import {PROVENANCES, provenanceOf} from '../src/canvas/provenance.ts';
import {hasEnded, producerCounts, proofItems, proofMarkdown, proofOf, receiptId} from '../src/canvas/proof/proof.ts';

const opsOf = (path: string): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/' + path, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as CoreOp);

const fold = (path: string) => {
  const store = new JobStore();
  for (const op of opsOf(path)) store.dispatch(op);
  const state = store.state;
  assert.equal(state.error, null, path + ' folds without an error');
  assert.ok(hasEnded(state), path + ' ends');
  return {state, view: proofOf(state), ops: opsOf(path)};
};

const STREAMS = [
  'library/T10.ndjson', 'library/M11.ndjson', 'phase1/T01.ndjson', 'change-decline.ndjson',
  'refused-t02.ndjson', 'phase4/E06.ndjson', 'phase2/A05.ndjson',
] as const;

const count = (ops: CoreOp[], name: CoreOp['op']): number => ops.filter((op) => op.op === name).length;

test('the criteria, their met flags and the count equal the state\'s', () => {
  for (const path of STREAMS) {
    const {state, view} = fold(path);
    assert.deepEqual(view.criteria.map((criterion) => criterion.id), state.criteria.map((criterion) => criterion.id), path);
    for (const criterion of view.criteria) {
      const checked = state.checked[criterion.id];
      assert.equal(criterion.met, checked === undefined ? null : checked.met, path + ' ' + criterion.id);
      assert.equal(criterion.text, state.criteria.find((candidate) => candidate.id === criterion.id)!.text);
    }
    assert.equal(view.met, metCriteriaCount(state), path);
    assert.equal(view.total, state.criteria.length, path);
    assert.equal(view.outcome, state.ended!.outcome, path);
  }
});

test('producerCounts sums to items.length and each count equals a hand count of that producer\'s items', () => {
  for (const path of STREAMS) {
    const {state, view} = fold(path);
    assert.deepEqual(view.items, proofItems(state), path + ': the view lists the items proofItems lists');
    const sum = Object.values(view.producerCounts).reduce((total, each) => total + each, 0);
    assert.equal(sum, view.items.length, path);
    for (const word of PROVENANCES) {
      assert.equal(view.producerCounts[word], view.items.filter((item) => item.provenance === word).length, path + ' ' + word);
    }
    assert.equal(new Set(view.items.map((item) => item.id)).size, view.items.length, path + ': item ids are unique');
  }
});

test('items name the producer the raw ops name', () => {
  // E06: three facts, two drafts (the second a variant), two claims checks, one recorded value.
  const e06 = fold('phase4/E06.ndjson');
  const raw = e06.ops;
  const byOf = (name: CoreOp['op']) => raw.filter((op) => op.op === name).map((op) => (op as {by: {kind: string}}).by.kind);
  const factItems = e06.view.items.filter((item) => item.kind === 'fact');
  assert.equal(factItems.length, raw.filter((op) => op.op === 'facts.settled').reduce((total, op) => total + (op as Extract<CoreOp, {op: 'facts.settled'}>).facts.length, 0));
  assert.deepEqual([...new Set(factItems.map((item) => item.by!.kind))], [...new Set(byOf('facts.settled'))]);
  const claimItems = e06.view.items.filter((item) => item.kind === 'claim');
  assert.equal(claimItems.length, raw.filter((op) => op.op === 'claims.checked').reduce((total, op) => total + (op as Extract<CoreOp, {op: 'claims.checked'}>).sentences.length, 0));
  assert.ok(claimItems.every((item) => item.provenance === 'decided'), 'a claims check is a decision');
  assert.equal(e06.view.items.filter((item) => item.kind === 'handoff').length, count(raw, 'handoff.prepared'));
  assert.equal(e06.view.items.filter((item) => item.kind === 'recorded').length, raw.filter((op) => op.op === 'fields.recorded').reduce((total, op) => total + (op as Extract<CoreOp, {op: 'fields.recorded'}>).values.length, 0));

  // T10: a gate approved by the operator, one write and one read-back, both from code.
  const t10 = fold('library/T10.ndjson');
  const gateAnswer = t10.view.items.find((item) => item.kind === 'gate-answer')!;
  assert.equal(gateAnswer.provenance, 'you');
  assert.equal(t10.view.items.find((item) => item.kind === 'write')!.provenance, 'computed');
  assert.equal(t10.view.items.find((item) => item.kind === 'readback')!.provenance, 'computed');
  const attested = t10.view.criteria.find((criterion) => criterion.id === 'T10.c2')!;
  assert.equal(attested.checkedBy, 'you', 'an attested criterion is checked by the operator');
  assert.equal(t10.view.criteria.find((criterion) => criterion.id === 'T10.c1')!.checkedBy, 'computed');

  // Rows, events and causes name the producer of the op that placed each of them.
  const decline = fold('change-decline.ndjson');
  const rowItems = decline.view.items.filter((item) => item.kind === 'row');
  assert.ok(rowItems.length > 0);
  for (const item of rowItems) {
    const [, regionId, place] = item.id.split(':');
    const placing = decline.ops.filter((op): op is Extract<CoreOp, {op: 'rows.resolved'}> =>
      op.op === 'rows.resolved' && op.regionId === regionId && op.rows.some((row) => String(row.index ?? row.key) === place)).at(-1)!;
    assert.ok(placing, item.id + ' was resolved by an op');
    assert.deepEqual(item.by, placing.by, item.id);
    assert.equal(item.basis, 'op');
  }
  for (const item of decline.view.items.filter((candidate) => candidate.kind === 'event')) {
    const placed = decline.ops.find((op): op is Extract<CoreOp, {op: 'event.placed'}> => op.op === 'event.placed' && 'event:' + op.event.eventId === item.id)!;
    assert.deepEqual(item.by, placed.by, item.id);
  }
  for (const item of decline.view.items.filter((candidate) => candidate.kind === 'cause')) {
    const ranked = decline.ops.filter((op): op is Extract<CoreOp, {op: 'causes.ranked'}> => op.op === 'causes.ranked' && op.causes.some((cause) => 'cause:' + cause.causeId === item.id)).at(-1)!;
    assert.deepEqual(item.by, ranked.by, item.id);
  }
});

test('every write.applied appears with its read-back result', () => {
  for (const path of STREAMS) {
    const {view, ops} = fold(path);
    const applied = ops.filter((op): op is Extract<CoreOp, {op: 'write.applied'}> => op.op === 'write.applied');
    assert.equal(view.writes.length, applied.length, path);
    for (const write of applied) {
      const shown = view.writes.find((candidate) => candidate.gateId === write.gateId);
      assert.ok(shown, path + ' lists the write of ' + write.gateId);
      assert.equal(shown.applied, write.applied);
      const readback = ops.find((op): op is Extract<CoreOp, {op: 'readback.checked'}> => op.op === 'readback.checked' && op.gateId === write.gateId);
      if (readback) {
        assert.deepEqual(shown.readback, {matches: readback.matches, checked: readback.checked, differences: readback.differences.length});
        assert.ok(shown.changes.every((change) => change.readback === 'found'), 'every change is found on read-back in ' + path);
      }
    }
  }
  const t10 = fold('library/T10.ndjson');
  assert.equal(t10.view.writes[0]!.readback?.matches, true);
  assert.ok(t10.view.writes[0]!.changes.length >= 1);
  assert.match(proofMarkdown(t10.view), /found on read-back/);
});

test('a read-back that differs from a write is shown as differing', () => {
  const {view} = fold('change-readback-misses.ndjson');
  assert.ok(view.writes.length >= 1);
  const changes = view.writes.flatMap((write) => write.changes);
  assert.ok(changes.some((change) => change.readback !== 'found'), 'a change that read-back did not find is not shown as found');
  assert.match(proofMarkdown(view), /read-back (differs|did not read it)/);
});

test('every hand-off appears, and none is shown as sent', () => {
  for (const path of STREAMS) {
    const {view, ops} = fold(path);
    const prepared = ops.filter((op): op is Extract<CoreOp, {op: 'handoff.prepared'}> => op.op === 'handoff.prepared');
    assert.equal(view.handoffs.length, prepared.length, path);
    prepared.forEach((handoff, index) => {
      assert.deepEqual(view.handoffs[index]!.recipients, handoff.recipients, path);
      assert.equal(view.handoffs[index]!.sent, false);
    });
    const markdown = proofMarkdown(view);
    const notSentLines = markdown.split('\n').filter((line) => /not sent/i.test(line) && line.startsWith('- For '));
    assert.equal(notSentLines.length, prepared.length, path + ': a "not sent" line per hand-off');
  }
  assert.equal(fold('library/M11.ndjson').view.handoffs.length, 2);
});

test('a stopped job is never headed Done, and its unmet criteria are listed as not reached', () => {
  const {state, view} = fold('change-decline.ndjson');
  assert.equal(view.outcome, 'stopped');
  assert.match(view.headline, /^Stopped · \d+ of \d+ criteria met$/);
  assert.doesNotMatch(view.headline, /done/i);
  assert.doesNotMatch(proofMarkdown(view).split('\n')[0]!, /done/i);
  const unmet = state.criteria.filter((criterion) => state.checked[criterion.id]?.met !== true).map((criterion) => criterion.id);
  assert.ok(unmet.length > 0, 'the stopped job has unmet criteria');
  assert.deepEqual(view.stop!.criteriaNotReached.map((criterion) => criterion.id), unmet);
  assert.equal(view.stop!.reason, state.ended!.reason);
  // The declined gate's change stage stopped; no stage is claimed complete that did not run.
  assert.ok(view.stages.some((stage) => stage.end === 'stopped'));
  assert.equal(view.gates.length, 1);
  assert.equal(view.gates[0]!.status, 'declined');
  assert.equal(view.gates[0]!.answeredBy, 'you');
  const markdown = proofMarkdown(view);
  for (const id of unmet) assert.match(markdown, new RegExp('- \\[ \\] .*\\(' + id.replace(/\./g, '\\.') + '\\) — not reached'));
  assert.match(markdown, /Criteria not reached:/);
  // What was kept is listed from the state, never invented.
  const decided = view.stop!.kept.find((kept) => kept.kind === 'row');
  assert.ok(decided && decided.count === state.regions.flatMap((region) => region.rows).filter((row) => row.disposition !== undefined).length);
});

test('a job that stops after a criterion was checked and found unmet says so, not "not reached"', () => {
  const store = new JobStore();
  const ops = opsOf('library/T10.ndjson');
  for (const op of ops) {
    if (op.op === 'job.ended') continue;
    store.dispatch(op.op === 'criterion.checked' && op.criterionId === 'T10.c1' ? {...op, met: false} : op);
  }
  store.dispatch({op: 'job.ended', outcome: 'stopped', criteria: [], reason: 'Stopped for the test.', by: {kind: 'operator'}});
  assert.ok(hasEnded(store.state));
  const view = proofOf(store.state);
  assert.equal(view.criteria.find((criterion) => criterion.id === 'T10.c1')!.status, 'not-met');
  assert.deepEqual(view.stop!.criteriaNotMet.map((criterion) => criterion.id), ['T10.c1']);
  assert.ok(!view.stop!.criteriaNotReached.some((criterion) => criterion.id === 'T10.c1'));
  assert.equal(view.met, view.total - 1);
});

test('"Nothing was written" appears only when no write.applied exists', () => {
  for (const path of STREAMS) {
    const {view, ops} = fold(path);
    const written = count(ops, 'write.applied') > 0;
    assert.equal(view.nothingWritten, !written, path);
    const markdown = proofMarkdown(view);
    assert.equal(/Nothing was written/.test(markdown), !written, path + ': the Markdown says it only when nothing was written');
  }
  // Declined gate: no write applied, the sheet says nothing was written and lists the gate.
  assert.equal(fold('change-decline.ndjson').view.nothingWritten, true);
  assert.equal(fold('library/T10.ndjson').view.nothingWritten, false);
});

test('the refusal shows its reason and reaches no stage', () => {
  const {state, view} = fold('refused-t02.ndjson');
  assert.equal(view.outcome, 'refused');
  assert.ok(state.ended!.reason && state.ended!.reason.length > 20);
  assert.equal(view.reason, state.ended!.reason);
  assert.match(view.headline, /^Refused · 0 of \d+ criteria met$/);
  assert.equal(view.stop!.reason, state.ended!.reason);
  assert.equal(view.stop!.criteriaNotReached.length, view.total);
  assert.equal(view.items.length, 0);
  assert.equal(view.nothingWritten, true);
  const markdown = proofMarkdown(view);
  assert.ok(markdown.includes(state.ended!.reason!));
  assert.match(markdown, /No decided values, records or hand-offs were kept/);
});

test('proofMarkdown holds every criterion\'s text, its id and a checklist mark', () => {
  for (const path of STREAMS) {
    const {view} = fold(path);
    const markdown = proofMarkdown(view);
    for (const criterion of view.criteria) {
      assert.ok(markdown.includes(criterion.text), path + ' holds ' + criterion.id);
      assert.ok(markdown.includes(`- ${criterion.status === 'met' ? '[x]' : '[ ]'} ${criterion.text} (${criterion.id})`), path + ' checklist ' + criterion.id);
    }
    assert.ok(markdown.includes(view.headline));
    assert.match(markdown, /^# Proof sheet: /);
  }
});

test('the claims job lists its claims, and the draft is not described as sent', () => {
  const {view, ops} = fold('phase4/E06.ndjson');
  const sentences = ops.filter((op): op is Extract<CoreOp, {op: 'claims.checked'}> => op.op === 'claims.checked').reduce((total, op) => total + op.sentences.length, 0);
  assert.equal(view.items.filter((item) => item.kind === 'claim').length, sentences);
  assert.ok(view.producerCounts.decided >= sentences);
  assert.ok(view.handoffs.every((handoff) => !handoff.sent));
});

test('the gated change lists its gate, its answer and its write', () => {
  const {view} = fold('phase2/A05.ndjson');
  assert.equal(view.gates.length, 1);
  assert.equal(view.gates[0]!.status, 'approved');
  assert.equal(view.gates[0]!.applied, true);
  assert.equal(view.writes.length, 1);
  assert.equal(view.writes[0]!.gateId, view.gates[0]!.gateId);
  assert.match(proofMarkdown(view), /## Gates/);
});

test('no time taken is shown: no op carries a timestamp', () => {
  for (const path of STREAMS) {
    const {view, ops} = fold(path);
    assert.equal(ops.some((op) => 'at' in op), false, path + ': no op has an `at`');
    assert.equal('elapsedMs' in view || 'timeTaken' in view, false);
    assert.doesNotMatch(proofMarkdown(view), /time taken|elapsed/i);
  }
});

test('each check names who checked it and the evidence it cited, as the criterion.checked op gave them', () => {
  let cited = 0;
  for (const path of STREAMS) {
    const {view, ops} = fold(path);
    const markdown = proofMarkdown(view);
    for (const criterion of view.criteria) {
      const checked = ops.filter((op): op is Extract<CoreOp, {op: 'criterion.checked'}> => op.op === 'criterion.checked' && op.criterionId === criterion.id).at(-1);
      if (!checked) {
        assert.equal(criterion.checkedBy, null, path + ' ' + criterion.id + ' was never checked');
        assert.equal(criterion.evidence, null);
        continue;
      }
      assert.equal(criterion.checkedBy, provenanceOf(checked.by), path + ' ' + criterion.id);
      assert.deepEqual(criterion.evidence, checked.evidence, path + ' ' + criterion.id);
      for (const receipt of checked.evidence) assert.ok(markdown.includes('`' + receiptId(receipt) + '`'), path + ' ' + criterion.id + ' cites ' + receiptId(receipt));
      cited += checked.evidence.length;
    }
  }
  assert.ok(cited > 0, 'the streams cite evidence, so the comparison has something to bite on');
});

test('the spine meter counts the same items as the sheet, and counts while the job runs', () => {
  for (const path of STREAMS) {
    const {state, view} = fold(path);
    assert.deepEqual(producerCounts(state), view.producerCounts, path);
  }
  const ops = opsOf('library/T10.ndjson');
  const store = new JobStore();
  for (const op of ops.slice(0, Math.floor(ops.length / 2))) store.dispatch(op);
  assert.equal(store.state.ended, null, 'halfway, the job is still running');
  const counts = producerCounts(store.state);
  const total = Object.values(counts).reduce((sum, each) => sum + each, 0);
  assert.ok(total > 0, 'halfway, some values are made');
  assert.equal(total, proofItems(store.state).length);
});

