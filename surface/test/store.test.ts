// The store over the sample stream: rows, the tally equation, criteria, the narrative,
// the stopped path, and the two error states (an invalid line, a dangling reference).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {
  alertHistoryView, apply, casesView, changeViews, checkView, definitionView, draftView, factsForRegion, findRegion, findGate,
  findRequest, initialJobState, ledgerRows, metCriteriaCount, openRequests, pendingGate, tallyEquation, teachingsForRegion, type JobState,
} from '../src/stream/store.ts';
import {readNdjson, validateLine} from '../src/stream/client.ts';
import {ids, sampleStream, producers} from './fixtures/sample-stream.ts';
import {a08Ids, a08Stream, e06Ids, e06Stream, n09Ids, n09Stream, n13Ids, n13Stream} from './fixtures/define-monitor-communicate-stream.ts';
import type {CoreOp} from '../src/contracts/stream.ts';

// A generated Phase 4 variant, read as the canvas replays it.
const recorded = (name: string): CoreOp[] =>
  readFileSync(new URL('../fixtures/streams/phase4/' + name, import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as CoreOp);

const fold = (ops: Iterable<Parameters<typeof apply>[1]>): JobState => {
  let state = initialJobState;
  for (const op of ops) state = apply(state, op);
  return state;
};

test('the sample stream yields 24 resolved ledger rows in slot order', () => {
  const state = fold(sampleStream());
  const region = findRegion(state, 'ledger')!;
  assert.equal(region.rows.length, 24);
  const rows = ledgerRows(region);
  assert.equal(rows[0]!.key, 'Alder Freight');
  assert.equal(rows[23]!.key, 'Zephyr Instruments');
  assert.ok(rows.every((row) => row.resolved !== null));
  assert.equal(region.done, 24);
});

const counts = (equation: ReturnType<typeof tallyEquation>) =>
  Object.fromEntries([...equation.outcomes.map((outcome) => [outcome.label, outcome.count] as const), ['waiting', equation.waiting] as const]);

test('the tally reconciles over the ledger\'s own outcomes: 24 supplied = 17 send + 3 withhold + 2 hold + 2 can\'t check + 0 waiting', () => {
  const state = fold(sampleStream());
  const equation = tallyEquation(findRegion(state, 'ledger')!);
  assert.equal(equation.supplied, 24);
  assert.deepEqual(counts(equation), {exclude: 0, withhold: 3, hold: 2, reassign: 0, send: 17, "can't check": 2, waiting: 0});
  assert.deepEqual(equation.outcomes.map((outcome) => outcome.tone), ['hold', 'hold', 'hold', 'hold', 'clear', 'unknown']);
  assert.equal(equation.reconciles, true);
  // A second ledger with other outcomes reconciles on its own labels.
  const fix = tallyEquation(findRegion(state, 'fix-check')!);
  assert.deepEqual(counts(fix), {send: 3, withhold: 3, waiting: 0});
  assert.equal(fix.reconciles, true);
});

test('an outcome the ledger did not declare is counted with a neutral tone', () => {
  const ops = sampleStream();
  const first = ops.findIndex((op) => op.op === 'rows.resolved');
  const resolved = ops[first] as Extract<(typeof ops)[number], {op: 'rows.resolved'}>;
  ops[first] = {...resolved, rows: resolved.rows.map((row) => ({...row, disposition: 'Escalate'}))};
  const equation = tallyEquation(findRegion(fold(ops), 'ledger')!);
  assert.deepEqual(equation.outcomes.at(-1), {label: 'Escalate', count: 1, tone: 'decided'});
  assert.equal(equation.reconciles, true);
});

test('mid-stream the equation still balances, with waiting rows carrying the rest', () => {
  const ops = sampleStream();
  // After the sixth row is resolved (through Fairhaven Metals): 3 send, 1 withhold, 1 hold,
  // 1 can't check, 18 waiting.
  const cut = ops.findIndex((op) => op.op === 'rows.resolved' && op.rows[0]!.key === 'Fairhaven Metals');
  assert.ok(cut !== -1);
  const state = fold(ops.slice(0, cut + 1));
  const equation = tallyEquation(findRegion(state, 'ledger')!);
  assert.deepEqual(counts(equation), {exclude: 0, withhold: 1, hold: 1, reassign: 0, send: 3, "can't check": 1, waiting: 18});
  assert.equal(equation.reconciles, true);
});

test('every criterion of T02 and T06 is met and the job ends done', () => {
  const state = fold(sampleStream());
  assert.equal(state.criteria.length, 13);
  assert.equal(metCriteriaCount(state), 13);
  assert.equal(state.ended?.outcome, 'done');
  assert.equal(state.ended?.criteria.filter((result) => result.met).length, 13);
  assert.deepEqual(state.handoffs.map((handoff) => handoff.recipients), [['the sender'], ['Sales', 'CS']]);
  assert.ok(state.criteria.every((criterion) => state.checked[criterion.id]?.met === true));
});

test('the narrative region equals the concatenated deltas', () => {
  const ops = sampleStream();
  const state = fold(ops);
  const deltas = ops.filter((op) => op.op === 'narrative.delta' && op.regionId === 'why');
  const region = findRegion(state, 'why')!;
  const explanation = region.narrative.find((field) => field.field === 'explanation')!;
  assert.equal(explanation.text, deltas.map((delta) => (delta as {text: string}).text).join(''));
  assert.equal(explanation.done, true);
  assert.equal(explanation.model, 'Qwen3-4B-Instruct-2507');
  assert.deepEqual(explanation.cites, ['ev-3', 'ev-2', 'ev-4', 'ev-5']);
});

test('the operator can stop at the gate: the named stopped state keeps the partial work', () => {
  const ops = sampleStream();
  const atGate = ops.findIndex((op) => op.op === 'gate.requested');
  let state = fold(ops.slice(0, atGate + 1));
  assert.ok(pendingGate(state));
  const digest = findGate(state, 'gate-1')!.requested.action.digest;
  state = apply(state, {op: 'stage.ended', stageId: ids.stages.change, outcome: 'stopped', by: producers.operator});
  state = apply(state, {
    op: 'job.ended',
    outcome: 'stopped',
    criteria: state.criteria.map((criterion) => ({criterionId: criterion.id, met: state.checked[criterion.id]?.met === true})),
    reason: 'Stopped before the change. Work completed so far is kept; nothing was written.',
    by: producers.operator,
  });
  assert.equal(state.ended?.outcome, 'stopped');
  assert.match(state.ended!.reason!, /^Stopped before the change/);
  // The screen and the investigation are kept: all 24 rows, the timeline and the prose.
  assert.equal(findRegion(state, 'ledger')!.rows.length, 24);
  assert.equal(findRegion(state, 'timeline')!.events.length, 5);
  assert.equal(findRegion(state, 'why')!.narrative[0]!.text.length > 100, true);
  // The gate was never answered and nothing was applied.
  assert.equal(findGate(state, 'gate-1')!.answer, null);
  assert.equal(findRegion(state, 'writes')!.applied, null);
  // Every criterion of the screen, the trace and the fix check was met before the gate; the
  // change's four are checked after it, so the stopped job keeps 7 of 11 met.
  assert.equal(state.criteria.filter((criterion) => state.checked[criterion.id]?.met === true).length, 7);
});

test('an invalid line is an error naming the line and the schema issue, never skipped', async () => {
  const valid = JSON.stringify(sampleStream()[0]);
  const body = new Response(
    new Blob([valid + '\n' + '{"op":"job.halved","by":{"kind":"code"}}\n' + valid + '\n']),
  ).body!;
  const results: ReturnType<typeof validateLine>[] = [];
  await readNdjson(body, (result) => results.push(result));
  assert.equal(results.length, 3);
  assert.equal(results[0]!.ok, true);
  const bad = results[1];
  assert.ok(bad && !bad.ok);
  if (!bad.ok) {
    assert.equal(bad.error.line, 2);
    assert.match(bad.error.message, /op/);
  }
  assert.equal(results[2]!.ok, true, 'the reader keeps reading; the store stops applying');
  // Through the store: the error state holds and later operations are not applied.
  let state = initialJobState;
  for (const result of results) {
    if (result.ok && result.op) state = apply(state, result.op);
    else if (!result.ok) state = {...state, error: result.error};
  }
  assert.match(state.error!.message, /op/);
  assert.equal(state.error!.line, 2);
  assert.equal(findRegion(state, 'ledger'), undefined, 'later valid lines are not applied after the error');
});

test('an operation that refers to something that does not exist is an error state', () => {
  // rows.resolved for a region that was never opened.
  const early = sampleStream().slice(0, 1); // job.framed only
  const state = fold([
    ...early,
    {
      op: 'rows.resolved',
      regionId: 'ghost-region',
      rows: [{key: 'Alder Freight', cells: ['Alder Freight', 'Send', 'ok'], sources: ['webinar-registrants'], disposition: 'Send'}],
      by: producers.decision,
    },
  ]);
  assert.match(state.error!.message, /region "ghost-region" was never opened/);

  // divergence.marked naming an event that was never placed.
  const ops = sampleStream();
  const afterTimeline = ops.findIndex((op) => op.op === 'region.opened' && op.region.regionId === 'timeline');
  const broken = fold(ops.slice(0, afterTimeline + 1));
  const withDivergence = apply(broken, {
    op: 'divergence.marked',
    regionId: 'timeline',
    eventId: 'ev-99',
    note: 'nothing',
    by: producers.decision,
  });
  assert.match(withDivergence.error!.message, /event "ev-99", which was never placed/);

  // a stage the program never set
  const withStage = apply(fold(sampleStream().slice(0, 2)), {op: 'stage.started', stageId: 'measure', status: 'x', by: producers.code});
  assert.match(withStage.error!.message, /stage "measure" was never set/);

  // a criterion that does not exist
  const withCriterion = apply(fold(sampleStream().slice(0, 1)), {
    op: 'criterion.checked',
    criterionId: 'c-ghost',
    met: true,
    evidence: [],
    by: producers.code,
  });
  assert.match(withCriterion.error!.message, /criterion "c-ghost" does not exist/);
});

test('the fixture file replays through the client into the same state as the generator', async () => {
  const text = readFileSync(new URL('../fixtures/streams/sample-t02-t06.ndjson', import.meta.url), 'utf8');
  const ops: Parameters<typeof apply>[1][] = [];
  await readNdjson(new Response(new Blob([text])).body!, (result) => {
    assert.equal(result.ok, true, 'every line of the replay fixture is valid');
    if (result.ok && result.op) ops.push(result.op);
  });
  assert.deepEqual(ops, sampleStream());
});

// ------------------------------------------------------------------ requests (ADR 0010)

test('an attest request stays open until the operator answers it, and answers only once', () => {
  const ops = sampleStream();
  const atRequest = ops.findIndex((op) => op.op === 'input.requested' && op.requestId === ids.requests.sender);
  assert.ok(atRequest !== -1);
  let state = fold(ops.slice(0, atRequest + 1));
  assert.equal(openRequests(state).length, 1);
  const request = findRequest(state, ids.requests.sender)!.requested;
  assert.equal(request.kind, 'attest');
  // The request asks about an operator-attests criterion and follows a hand-off in its stage.
  assert.ok(state.criteria.some((c) => c.id === request.criterionId && c.check.kind === 'operator-attests'));
  assert.ok(state.handoffs.some((handoff) => handoff.stageId === request.stageId));

  state = apply(state, {
    op: 'criterion.checked',
    criterionId: ids.criteria.senderHas,
    met: true,
    evidence: [],
    note: 'Returned to the sender in the campaign thread.',
    requestId: ids.requests.sender,
    by: producers.operator,
  });
  assert.equal(openRequests(state).length, 0);
  assert.equal(state.checked[ids.criteria.senderHas]?.met, true);
  assert.equal(findRequest(state, ids.requests.sender)?.answer?.kind, 'attest');
  assert.equal(findRequest(state, ids.requests.sender)?.answer?.note, 'Returned to the sender in the campaign thread.');

  // A second answer to the same request is an error state.
  const twice = apply(state, {
    op: 'criterion.checked', criterionId: ids.criteria.senderHas, met: true, evidence: [],
    requestId: ids.requests.sender, by: producers.operator,
  });
  assert.match(twice.error!.message, /already answered/);

  // So is an answer in someone else's name.
  const fresh = fold(ops.slice(0, atRequest + 1));
  const borrowed = apply(fresh, {
    op: 'criterion.checked', criterionId: ids.criteria.senderHas, met: true, evidence: [],
    requestId: ids.requests.sender, by: producers.code,
  });
  assert.match(borrowed.error!.message, /by the operator/);

  // And an answer naming a different criterion than the request asked about.
  const mismatched = apply(fresh, {
    op: 'criterion.checked', criterionId: ids.criteria.reasons, met: true, evidence: [],
    requestId: ids.requests.sender, by: producers.operator,
  });
  assert.match(mismatched.error!.message, /different criterion/);
});

test('a request for fields is answered with fields.recorded, naming the asked subject and only asked fields', () => {
  const ops = sampleStream();
  const amendIndex = ops.findIndex((op) => op.op === 'program.amended');
  assert.ok(amendIndex !== -1);
  let state = fold(ops.slice(0, amendIndex + 1));
  // A library job whose done-when asks for a value only a person knows.
  state = apply(state, {
    op: 'program.amended',
    amendmentId: 'amend-fields',
    after: 'T06.s1',
    source: 'library',
    stages: [{stageId: 'T01.s1', shape: 'communicate', title: 'Tell the managers what changed', regions: [], checks: ['T01.c1']}],
    criteria: [{
      id: 'T01.c1', text: 'The recipient can act on what they receive.', shape: 'communicate',
      check: {kind: 'fields-recorded', subject: 'the cause', fields: ['Fix date']}, source: 'library', basis: 'shape',
    }],
    reason: 'The managers need the cause before they can act.',
    by: producers.decision,
  });
  state = apply(state, {op: 'stage.started', stageId: 'T01.s1', status: 'Asking for the value', by: producers.code});
  state = apply(state, {
    op: 'input.requested', requestId: 'ask-fix-date', stageId: 'T01.s1', criterionId: 'T01.c1',
    kind: 'fields', prompt: 'What date will the cause be fixed?', fields: ['Fix date'], by: producers.code,
  });
  assert.equal(openRequests(state).length, 1);

  // A value for a field nobody asked for is an error state.
  const unasked = apply(state, {
    op: 'fields.recorded', stageId: 'T01.s1', subject: 'the cause', requestId: 'ask-fix-date',
    values: [{field: 'Owner', value: 'CS team', receipts: []}], by: producers.operator,
  });
  assert.match(unasked.error!.message, /field "Owner" was not asked/);

  // So is a subject other than the one the criterion checks.
  let other = fold(ops.slice(0, amendIndex + 1));
  other = apply(other, {
    op: 'program.amended',
    amendmentId: 'amend-fields', after: 'T06.s1', source: 'library',
    stages: [{stageId: 'T01.s1', shape: 'communicate', title: 'Tell the managers what changed', regions: [], checks: ['T01.c1']}],
    criteria: [{
      id: 'T01.c1', text: 'The recipient can act on what they receive.', shape: 'communicate',
      check: {kind: 'fields-recorded', subject: 'the cause', fields: ['Fix date']}, source: 'library', basis: 'shape',
    }],
    reason: 'The managers need the cause before they can act.',
    by: producers.decision,
  });
  other = apply(other, {op: 'stage.started', stageId: 'T01.s1', status: 'Asking for the value', by: producers.code});
  other = apply(other, {
    op: 'input.requested', requestId: 'ask-fix-date', stageId: 'T01.s1', criterionId: 'T01.c1',
    kind: 'fields', prompt: 'What date will the cause be fixed?', fields: ['Fix date'], by: producers.code,
  });
  const wrongSubject = apply(other, {
    op: 'fields.recorded', stageId: 'T01.s1', subject: 'the timeline', requestId: 'ask-fix-date',
    values: [{field: 'Fix date', value: 'Dec 9', receipts: []}], by: producers.operator,
  });
  assert.match(wrongSubject.error!.message, /is not the asked subject/);

  // The operator's answer records every asked value.
  state = apply(state, {
    op: 'fields.recorded', stageId: 'T01.s1', subject: 'the cause', requestId: 'ask-fix-date',
    values: [{field: 'Fix date', value: 'Dec 9', receipts: []}], by: producers.operator,
  });
  assert.equal(openRequests(state).length, 0);
  assert.equal(state.recorded.at(-1)?.requestId, 'ask-fix-date');
  assert.deepEqual(findRequest(state, 'ask-fix-date')?.answer?.values, [{field: 'Fix date', value: 'Dec 9'}]);

  // Answering the same request twice is an error state.
  const twice = apply(state, {
    op: 'fields.recorded', stageId: 'T01.s1', subject: 'the cause', requestId: 'ask-fix-date',
    values: [{field: 'Fix date', value: 'Dec 10', receipts: []}], by: producers.operator,
  });
  assert.match(twice.error!.message, /already answered/);
});

test('a request answered after the job stopped is an error state, and the stop keeps the work', () => {
  const ops = sampleStream();
  const atRequest = ops.findIndex((op) => op.op === 'input.requested' && op.requestId === ids.requests.sender);
  let state = fold(ops.slice(0, atRequest + 1));
  state = apply(state, {op: 'stage.ended', stageId: 'T02.s2', outcome: 'stopped', by: producers.operator});
  state = apply(state, {
    op: 'job.ended',
    outcome: 'stopped',
    criteria: state.criteria.map((criterion) => ({criterionId: criterion.id, met: state.checked[criterion.id]?.met === true})),
    reason: 'Stopped: not confirmed — The sender has the exclusions, holds and unchecked records.',
    by: producers.operator,
  });
  assert.equal(state.ended?.outcome, 'stopped');
  // The ledger, the hand-off and the open request are all kept.
  assert.equal(findRegion(state, 'ledger')!.rows.length, 24);
  assert.equal(state.handoffs.length, 1);
  assert.equal(openRequests(state).length, 1);
  const late = apply(state, {
    op: 'criterion.checked', criterionId: ids.criteria.senderHas, met: true, evidence: [],
    requestId: ids.requests.sender, by: producers.operator,
  });
  assert.match(late.error!.message, /the job has ended/);
});

// ---------------------------------------------------- request shape (review mutations)

// Each of these fails on the mutation it guards: dropping the rule leaves the store
// silent, the assertion fails, and the mutation is caught.

test('a request may only ask about a criterion its own kind can answer', () => {
  const ops = sampleStream();
  const atName = ops.findIndex((op) => op.op === 'stage.started' && op.stageId === ids.stages.name);
  let state = fold(ops.slice(0, atName + 1));
  // A rows-reasoned criterion cannot be attested; a handoff-prepared criterion cannot
  // take a fields request.
  state = apply(state, {
    op: 'input.requested', requestId: 'ask-rows', stageId: ids.stages.name, criterionId: ids.criteria.reasons,
    kind: 'attest', prompt: 'x', by: producers.code,
  });
  assert.match(state.error!.message, /whose check is rows-reasoned, not operator-attests/);

  let other = fold(ops.slice(0, atName + 1));
  other = apply(other, {
    op: 'input.requested', requestId: 'ask-handoff', stageId: ids.stages.name, criterionId: ids.criteria.sender,
    kind: 'fields', prompt: 'x', fields: ['owner'], by: producers.code,
  });
  assert.match(other.error!.message, /whose check is handoff-prepared, not fields-recorded/);
});

test('a request may only ask for fields the criterion records, in a stage that has started', () => {
  const ops = sampleStream();
  const amendIndex = ops.findIndex((op) => op.op === 'program.amended');
  let state = fold(ops.slice(0, amendIndex + 1));
  state = apply(state, {
    op: 'program.amended',
    amendmentId: 'amend-one', after: 'T06.s1', source: 'library',
    stages: [{stageId: 'T01.s1', shape: 'communicate', title: 'Tell the managers', regions: [], checks: ['T01.c1']}],
    criteria: [
      {id: 'T01.c1', text: 'The first.', shape: 'communicate', check: {kind: 'fields-recorded', subject: 'the cause', fields: ['owner']}, source: 'library', basis: 'shape'},
    ],
    reason: 'One ask.',
    by: producers.decision,
  });
  state = apply(state, {op: 'stage.started', stageId: 'T01.s1', status: 'Asking', by: producers.code});
  state = apply(state, {
    op: 'input.requested', requestId: 'ask-unrecorded', stageId: 'T01.s1', criterionId: 'T01.c1',
    kind: 'fields', prompt: 'x', fields: ['tolerance'], by: producers.code,
  });
  assert.match(state.error!.message, /does not record tolerance/);

  // The same request before its stage started is an error too.
  let early = fold(ops.slice(0, amendIndex + 1));
  early = apply(early, {
    op: 'program.amended',
    amendmentId: 'amend-one', after: 'T06.s1', source: 'library',
    stages: [{stageId: 'T01.s1', shape: 'communicate', title: 'Tell the managers', regions: [], checks: ['T01.c1']}],
    criteria: [
      {id: 'T01.c1', text: 'The first.', shape: 'communicate', check: {kind: 'fields-recorded', subject: 'the cause', fields: ['owner']}, source: 'library', basis: 'shape'},
    ],
    reason: 'One ask.',
    by: producers.decision,
  });
  early = apply(early, {
    op: 'input.requested', requestId: 'ask-early', stageId: 'T01.s1', criterionId: 'T01.c1',
    kind: 'fields', prompt: 'x', fields: ['owner'], by: producers.code,
  });
  assert.match(early.error!.message, /has not started/);
});

test('no request id is asked twice', () => {
  const ops = sampleStream();
  const atRequest = ops.findIndex((op) => op.op === 'input.requested');
  let state = fold(ops.slice(0, atRequest + 1));
  state = apply(state, {
    op: 'input.requested', requestId: ids.requests.sender, stageId: ids.stages.name, criterionId: ids.criteria.senderHas,
    kind: 'attest', prompt: 'again', by: producers.code,
  });
  assert.match(state.error!.message, /was made twice/);
});

test('answering one request leaves the others open: the answer lands on its own request', () => {
  const ops = sampleStream();
  const amendIndex = ops.findIndex((op) => op.op === 'program.amended');
  let state = fold(ops.slice(0, amendIndex + 1));
  state = apply(state, {
    op: 'program.amended',
    amendmentId: 'amend-two', after: 'T06.s1', source: 'library',
    stages: [{stageId: 'T01.s1', shape: 'communicate', title: 'Tell the managers', regions: [], checks: ['T01.c1', 'T01.c2']}],
    criteria: [
      {id: 'T01.c1', text: 'The first.', shape: 'communicate', check: {kind: 'fields-recorded', subject: 'the cause', fields: ['owner']}, source: 'library', basis: 'shape'},
      {id: 'T01.c2', text: 'The second.', shape: 'communicate', check: {kind: 'fields-recorded', subject: 'the fix', fields: ['fix date']}, source: 'library', basis: 'shape'},
    ],
    reason: 'Two asks, one stage.',
    by: producers.decision,
  });
  state = apply(state, {op: 'stage.started', stageId: 'T01.s1', status: 'Asking', by: producers.code});
  state = apply(state, {op: 'input.requested', requestId: 'ask-1', stageId: 'T01.s1', criterionId: 'T01.c1', kind: 'fields', prompt: 'a', fields: ['owner'], by: producers.code});
  state = apply(state, {op: 'input.requested', requestId: 'ask-2', stageId: 'T01.s1', criterionId: 'T01.c2', kind: 'fields', prompt: 'b', fields: ['fix date'], by: producers.code});
  assert.equal(openRequests(state).length, 2);
  state = apply(state, {
    op: 'fields.recorded', stageId: 'T01.s1', subject: 'the cause', requestId: 'ask-1',
    values: [{field: 'owner', value: 'Asha Benjamin', receipts: []}], by: producers.operator,
  });
  assert.equal(openRequests(state).length, 1, 'the answer answers only its own request');
  assert.equal(findRequest(state, 'ask-1')?.answer?.values?.[0]?.value, 'Asha Benjamin');
  assert.equal(findRequest(state, 'ask-2')?.answer, null);
});

test('a gate is answered in the operator\'s own name, so "approved · you" stays truthful', () => {
  const ops = sampleStream();
  const atGate = ops.findIndex((op) => op.op === 'gate.requested');
  let state = fold(ops.slice(0, atGate + 1));
  const digest = findGate(state, 'gate-1')!.requested.action.digest;
  state = apply(state, {op: 'gate.answered', gateId: 'gate-1', answer: 'approved', digest, by: producers.code});
  assert.match(state.error!.message, /answered by the operator/);
});

// ------------------------------------------------------------------- rows by index

const ledgerOpened = (ops: ReturnType<typeof sampleStream>) =>
  ops.slice(0, ops.findIndex((op) => op.op === 'region.opened' && op.region.regionId === 'ledger') + 1);

const resolveRows = (state: JobState, rows: Array<{index: number; key: string; disposition: string}>, by = producers.decision) =>
  apply(state, {
    op: 'rows.resolved',
    regionId: 'ledger',
    rows: rows.map((row) => ({...row, cells: [row.key, row.disposition, ''], sources: ['webinar-registrants']})),
    by,
  });

test('a repeat appearance keeps its own row: same key, different index, two rows', () => {
  const ops = ledgerOpened(sampleStream());
  let state = fold(ops);
  state = resolveRows(state, [
    {index: 0, key: 'Meridianvale Works', disposition: 'not a customer'},
    {index: 12, key: 'Meridianvale Works', disposition: 'missed work'},
  ]);
  const region = findRegion(state, 'ledger')!;
  assert.equal(region.rows.length, 2, 'two rows, not one');
  assert.deepEqual(region.rows.map((row) => row.index).sort(), [0, 12]);
  assert.deepEqual(region.rows.map((row) => row.disposition).sort(), ['missed work', 'not a customer']);
});

test('a row resolved again at the same index replaces itself whole', () => {
  const ops = ledgerOpened(sampleStream());
  let state = fold(ops);
  state = resolveRows(state, [{index: 3, key: 'Dunmore Tooling', disposition: 'send'}]);
  state = resolveRows(state, [{index: 3, key: 'Meridianvale Works', disposition: 'not a customer'}]);
  const region = findRegion(state, 'ledger')!;
  assert.equal(region.rows.length, 1, 'the same index is one row, replaced');
  const row = region.rows[0]!;
  assert.equal(row.index, 3);
  assert.equal(row.key, 'Meridianvale Works');
  assert.equal(row.disposition, 'not a customer');
  assert.deepEqual(row.cells, ['Meridianvale Works', 'not a customer', ''], 'the row is replaced whole, not merged by key');
});

test('the ledger pairs slots with resolved rows by index, not by key', () => {
  const ops = ledgerOpened(sampleStream());
  let state = fold(ops);
  // Two different companies at two indices; the slot order must stay the ledger's.
  state = resolveRows(state, [
    {index: 1, key: 'Brightwell Foods', disposition: 'withhold'},
    {index: 8, key: 'Ironvale Castings', disposition: 'withhold'},
  ]);
  const rows = ledgerRows(findRegion(state, 'ledger')!);
  assert.equal(rows[0]!.resolved, null, 'row 0 was never resolved');
  assert.equal(rows[1]!.resolved?.disposition, 'withhold');
  assert.equal(rows[8]!.resolved?.disposition, 'withhold');
});

// F8: the two mutation-coverage gaps the review found.

test('an answer that leaves one of two asked fields out is an error', () => {
  const ops = sampleStream();
  const amendIndex = ops.findIndex((op) => op.op === 'program.amended');
  let state = fold(ops.slice(0, amendIndex + 1));
  state = apply(state, {
    op: 'program.amended',
    amendmentId: 'amend-two-fields', after: 'T06.s1', source: 'library',
    stages: [{stageId: 'T01.s1', shape: 'communicate', title: 'Tell the managers', regions: [], checks: ['T01.c1']}],
    criteria: [
      {id: 'T01.c1', text: 'The interruption is recorded.', shape: 'communicate',
       check: {kind: 'fields-recorded', subject: 'the interruption', fields: ['which branch held', 'its evidence']}, source: 'library', basis: 'shape'},
    ],
    reason: 'One ask, two fields.',
    by: producers.decision,
  });
  state = apply(state, {op: 'stage.started', stageId: 'T01.s1', status: 'Asking', by: producers.code});
  state = apply(state, {
    op: 'input.requested', requestId: 'ask-branch', stageId: 'T01.s1', criterionId: 'T01.c1',
    kind: 'fields', prompt: 'Both, please.', fields: ['which branch held', 'its evidence'], by: producers.code,
  });
  state = apply(state, {
    op: 'fields.recorded', stageId: 'T01.s1', subject: 'the interruption', requestId: 'ask-branch',
    values: [{field: 'which branch held', value: 'reproducible', receipts: []}], by: producers.operator,
  });
  assert.match(state.error!.message, /its evidence.*missing/);
  assert.equal(openRequests(state).length, 1, 'the request stays open');
});

test('job.ended carries its producer through the fold', () => {
  const ops = sampleStream();
  // The sample's own end is code's.
  let state = fold(ops);
  assert.equal(state.ended?.by.kind, 'code');
  // The operator's stop stays the operator's: endLine reads it.
  const atRequest = ops.findIndex((op) => op.op === 'input.requested');
  state = fold(ops.slice(0, atRequest + 1));
  state = apply(state, {op: 'stage.ended', stageId: ids.stages.name, outcome: 'stopped', by: producers.operator});
  state = apply(state, {
    op: 'job.ended', outcome: 'stopped', reason: 'Stopped: not confirmed — x',
    criteria: [], by: producers.operator,
  });
  assert.equal(state.ended?.by.kind, 'operator');
});

test('every ledger row has its own place: a repeat by its index, an index-less row by its key', () => {
  const ops = ledgerOpened(sampleStream());
  let state = fold(ops);
  state = resolveRows(state, [
    {index: 0, key: 'Meridianvale Works', disposition: 'not a customer'},
    {index: 12, key: 'Meridianvale Works', disposition: 'missed work'},
  ]);
  const slotted = ledgerRows(findRegion(state, 'ledger')!);
  assert.equal(new Set(slotted.map((row) => row.place)).size, slotted.length, 'one place per slot, repeats included');
  assert.notEqual(slotted[0]!.place, slotted[12]!.place);

  // A ledger that declares no slots and whose rows carry no index: each row is its key.
  state = apply(state, {
    op: 'region.opened', stageId: 'T02.s1',
    region: {regionId: 'unindexed', kind: 'ledger', title: 'Rows without an index', fields: ['Company', 'Disposition', 'Reason'], total: 3},
    by: producers.code,
  });
  state = apply(state, {
    op: 'rows.resolved', regionId: 'unindexed',
    rows: ['Alder Freight', 'Brightwell Foods', 'Dunmore Tooling'].map((key) => ({key, disposition: 'send', cells: [key, 'send', ''], sources: ['webinar-registrants']})),
    by: producers.code,
  });
  assert.equal(state.error, null);
  const unindexed = ledgerRows(findRegion(state, 'unindexed')!);
  assert.equal(unindexed.length, 3);
  assert.deepEqual(unindexed.map((row) => row.place), ['kAlder Freight', 'kBrightwell Foods', 'kDunmore Tooling'],
    'three rows, three places: the canvas keys and links them apart');
});

test('a row without an index in a ledger that declared its rows is an error, not a hidden row', () => {
  const ops = ledgerOpened(sampleStream());
  let state = fold(ops);
  state = apply(state, {
    op: 'rows.resolved', regionId: 'ledger',
    rows: [{key: 'Alder Freight', disposition: 'send', cells: ['Alder Freight', 'send', ''], sources: ['webinar-registrants']}],
    by: producers.decision,
  });
  assert.match(state.error!.message, /row "Alder Freight" of ledger "ledger" names no index, though the ledger declared its rows/);
  assert.equal(findRegion(state, 'ledger')!.rows.length, 0, 'the row is not counted');
});

// ---------------------------------------------------- Phase 4: definitions, checks and drafts

test('the define, monitor and communicate streams fold without an error', () => {
  for (const [name, stream] of [['N13', n13Stream], ['N09', n09Stream], ['A08', a08Stream], ['E06', e06Stream]] as const) {
    const state = fold(stream());
    assert.equal(state.error, null, name + ': ' + state.error?.message);
    assert.equal(state.ended?.outcome, 'done', name);
  }
});

test('a classify request asks about a teaching check, and the operator answers it once with the class of its case', () => {
  const ops = n13Stream();
  const at = ops.findIndex((op) => op.op === 'input.requested' && op.kind === 'classify');
  const answerAt = ops.findIndex((op) => op.op === 'fields.recorded' && op.requestId === n13Ids.request);
  assert.ok(at !== -1 && answerAt > at);
  const asked = fold(ops.slice(0, answerAt));
  assert.equal(asked.error, null);
  assert.deepEqual(openRequests(asked).map((request) => request.requested.requestId), [n13Ids.request]);
  const answer = ops[answerAt]!;
  assert.ok(answer.op === 'fields.recorded');

  const answered = apply(asked, answer);
  assert.equal(answered.error, null);
  assert.deepEqual(findRequest(answered, n13Ids.request)?.answer, {kind: 'classify', values: [{field: 'class', value: 'expansion'}]});
  assert.equal(openRequests(answered).length, 0);
  assert.equal(answered.recorded.length, asked.recorded.length, 'a classification is the request\'s answer, not a value the job records');

  assert.match(apply(answered, answer).error!.message, /already answered/);
  assert.match(apply(asked, {...answer, by: producers.code}).error!.message, /by the operator/);
  assert.match(apply(asked, {...answer, subject: 'tulsa'}).error!.message, /asks for the class of case "birch" alone/);
  assert.match(apply(asked, {...answer, values: [{field: 'type', value: 'expansion', receipts: []}]}).error!.message, /asks for the class of case "birch" alone/);
  assert.match(apply(asked, {...answer, values: [...answer.values, {field: 'class', value: 'renewal', receipts: []}]}).error!.message, /asks for the class of case "birch" alone/);

  const request = ops[at]!;
  assert.ok(request.op === 'input.requested');
  const before = fold(ops.slice(0, at));
  assert.match(apply(before, {...request, criterionId: n13Ids.criteria.claims}).error!.message, /a classify request asks about a criterion whose check is claims-receipted, not teaching-check/);
});

test('a definition, a check or a draft names a region of the kind that shows it', () => {
  const misplaced = (ops: ReturnType<typeof n13Stream>, name: string, regionId: string) => {
    const at = ops.findIndex((op) => op.op === name);
    assert.ok(at !== -1, name);
    return fold([...ops.slice(0, at), {...ops[at]!, regionId} as (typeof ops)[number]]).error?.message;
  };
  assert.match(misplaced(n13Stream(), 'definition.set', n13Ids.regions.cases)!, /region "worked-cases" is a cases, not a definition/);
  assert.match(misplaced(n13Stream(), 'cases.classified', n13Ids.regions.definition)!, /region "booking-type-definition" is a definition, not a cases/);
  assert.match(misplaced(n13Stream(), 'teaching.checked', n13Ids.regions.cases)!, /region "worked-cases" is a cases, not a teaching-check/);
  assert.match(misplaced(a08Stream(), 'check.set', 'current-history')!, /region "current-history" is a alert-history, not a check/);
  assert.match(misplaced(a08Stream(), 'check.replayed', 'current-alert')!, /region "current-alert" is a check, not a alert-history/);
  assert.match(misplaced(e06Stream(), 'facts.settled', e06Ids.regions.drafts)!, /region "versions" is a draft, not a brief/);
  assert.match(misplaced(e06Stream(), 'draft.written', e06Ids.regions.brief)!, /region "angle-facts" is a brief, not a draft/);
  assert.match(misplaced(e06Stream(), 'draft.written', 'nowhere')!, /region "nowhere" was never opened/);
});

// ---------------------------------------------------- change views from the values (ADR 0011)

const gateViews = (state: JobState) => {
  const region = findRegion(state, 'writes')!;
  return changeViews(region.gate!, region.readback);
};

const setGateOps = (ops: ReturnType<typeof sampleStream>, mutate: (gate: Extract<ReturnType<typeof sampleStream>[number], {op: 'gate.requested'}>) => void): ReturnType<typeof sampleStream> => {
  const clone = JSON.parse(JSON.stringify(ops)) as ReturnType<typeof sampleStream>;
  for (const op of clone) {
    if (op.op === 'gate.requested') mutate(op);
  }
  return clone;
};

const setReplayRead = (ops: ReturnType<typeof sampleStream>, mutate: (read: RawValue[]) => void): ReturnType<typeof sampleStream> => {
  const clone = JSON.parse(JSON.stringify(ops)) as ReturnType<typeof sampleStream>;
  for (const op of clone) {
    if (op.op === 'gate.requested') mutate(op.replay.read as RawValue[]);
  }
  return clone;
};

type RawValue = {recordId: string; object: string; field: string; value: string | number | boolean | null};
const setReadback = (ops: ReturnType<typeof sampleStream>, mutate: (read: RawValue[]) => void): ReturnType<typeof sampleStream> => {
  const clone = JSON.parse(JSON.stringify(ops)) as ReturnType<typeof sampleStream>;
  for (const op of clone) {
    if (op.op === 'readback.checked') mutate(op.read as RawValue[]);
  }
  return clone;
};

test('the views read every write and control from the replay and the readback', () => {
  const state = fold(sampleStream());
  const views = gateViews(state);
  assert.equal(views.writes.length, 4);
  assert.ok(views.writes.every((view) => view.replayOk === true && view.readbackOk === true),
    "the replay and the readback read every write's new value");
  const first = views.writes[0]!;
  assert.equal(first.write.before, 'active');
  assert.equal(first.write.after, 'removed');
  assert.equal(first.readbackValue, 'removed');
  assert.equal(views.controls.length, 21);
  assert.ok(views.controls.every((view) => view.replayOk === true && view.readbackOk === true),
    'every control kept its value in the replay and the readback');
  assert.deepEqual(views.replayChangedOutside, []);
  assert.deepEqual(views.readbackChangedOutside, []);
  assert.deepEqual(views.replayNotRead, []);
  assert.deepEqual(views.readbackNotRead, []);
  assert.deepEqual(views.replayLogOmitted, []);
  assert.equal(views.replayAgreesFromValues, true);
  assert.equal(views.readbackMatchesFromValues, true);
});

test("when the replay's own values disagree with agrees, the views name the place", () => {
  const ops = setReplayRead(sampleStream(), (read) => {
    for (const value of read) {
      if (value.recordId === 'enr-9') value.value = 'active'; // the write never landed on the copy
    }
  });
  const state = fold(ops);
  const views = gateViews(state);
  const missed = views.writes.find((view) => view.write.recordId === 'enr-9')!;
  assert.equal(missed.replayOk, false, 'the replay did not read the new value at enr-9');
  assert.equal(missed.replayValue, 'active');
  assert.equal(views.replayAgreesFromValues, false, "the values contradict the replay's agrees");
  assert.ok(views.replayChangedOutside.length === 0);
});

test('a control that changed reads so in the readback', () => {
  const ops = setReadback(sampleStream(), (read) => {
    for (const value of read) {
      if (value.recordId === 'enr-1') value.value = 'removed'; // a trigger changed a control
    }
  });
  const views = gateViews(fold(ops));
  const changed = views.controls.find((view) => view.control.recordId === 'enr-1')!;
  assert.equal(changed.readbackOk, false, 'the control did not keep its value');
  assert.equal(changed.readbackValue, 'removed');
  assert.equal(changed.control.why, 'A registrant who is not a customer stays enrolled.');
  assert.equal(views.readbackMatchesFromValues, false, 'a changed control contradicts the readback\'s values too');
});

test('a change outside the write set is named, and a write the log omits is named', () => {
  let state = fold(setGateOps(sampleStream(), (gate) => {
    gate.replay.changed!.push({recordId: 'enr-1', object: 'enrollment', field: 'created_at'});
  }));
  let views = gateViews(state);
  assert.deepEqual(views.replayChangedOutside, [{recordId: 'enr-1', object: 'enrollment', field: 'created_at'}],
    'the change log shows a place outside the write set');

  state = fold(setGateOps(sampleStream(), (gate) => {
    gate.replay.changed = gate.replay.changed!.slice(1); // drop one write from the log
  }));
  views = gateViews(state);
  assert.deepEqual(views.replayLogOmitted, [{recordId: 'enr-2', object: 'enrollment', field: 'status'}],
    'the log omits an applied write');
  assert.equal(views.replayHasLog, true);
});

test('no change log in the stream: the log is "not read", not every write "missing"', () => {
  const state = fold(setGateOps(sampleStream(), (gate) => {
    delete gate.replay.changed;
  }));
  const views = gateViews(state);
  assert.equal(views.replayHasLog, false);
  assert.deepEqual(views.replayLogOmitted, [], 'no log came, so no write is "missing from the log"');
  assert.equal(views.replayAgreesFromValues, false, 'the checker cannot clear the change-log part without a log');
  assert.ok(views.replayNotRead.length === 0, 'the values were read everywhere; only the log is missing');
});

test('reading extra places is not a disagreement', () => {
  const state = fold(setGateOps(sampleStream(), (gate) => {
    gate.replay.read!.push({recordId: 'enr-1', object: 'enrollment', field: 'status', value: 'active'});
  }));
  const views = gateViews(state);
  assert.equal(views.replayAgreesFromValues, true, 'extra reads do not contradict');
});

test('a write missing from read is "not read" even when the log shows it', () => {
  const ops = setGateOps(sampleStream(), (gate) => {
    // remove enr-9 from read; the change log still shows it
    gate.replay.read = gate.replay.read!.filter((value) => value.recordId !== 'enr-9');
  });
  const views = gateViews(fold(ops));
  assert.deepEqual(views.replayNotRead, [{recordId: 'enr-9', object: 'enrollment', field: 'status'}],
    'no value was read at the write');
  assert.deepEqual(views.replayLogOmitted, [], 'the log still shows it');
  assert.equal(views.replayAgreesFromValues, false);
});

test('a readback keeps the stage it arrived in', () => {
  const state = fold(sampleStream());
  const region = findRegion(state, 'writes')!;
  assert.equal(region.readback!.stageId, ids.stages.change);
});


// The readback's agreement reads the readback's own values, not the replay's.
test('a readback that misreads a write contradicts matches, even when the replay agreed', () => {
  const ops = JSON.parse(JSON.stringify(sampleStream())) as ReturnType<typeof sampleStream>;
  const readbackOp = ops.find((op) => op.op === 'readback.checked');
  const gateOp = ops.find((op) => op.op === 'gate.requested');
  const target = gateOp!.preview.writes[0]!;
  const value = readbackOp!.read!.find((entry) => entry.recordId === target.recordId && entry.object === target.object && entry.field === target.field)!;
  value.value = 'not-' + String(target.after);
  const views = gateViews(fold(ops));
  const misread = views.writes.find((view) => view.write.recordId === target.recordId)!;
  assert.equal(misread.readbackOk, false, 'the readback does not hold the new value');
  assert.equal(misread.replayOk, true, 'the replay did agree');
  assert.equal(views.readbackMatchesFromValues, false, 'the values contradict the readback\'s matches');
  assert.equal(views.replayAgreesFromValues, true);
});

test('a gate that declared no controls: the values cannot show the controls kept', () => {
  const state = fold(setGateOps(sampleStream(), (gate) => {
    gate.controls = undefined;
  }));
  const views = gateViews(state);
  assert.equal(views.controls.length, 0);
  assert.equal(views.replayAgreesFromValues, false, 'no declared controls, no evidence they kept');
  assert.equal(views.readbackMatchesFromValues, false);
});

// ------------------------------------------------ Phase 4: the views the canvas reads

test('the definition view keeps the fields, classes, covers, receipts and version', () => {
  const view = definitionView(fold(n13Stream()), n13Ids.definition)!;
  assert.equal(view.subject, 'The booking type of a closed opportunity');
  assert.deepEqual(view.fields.map((field) => field.field), ['accountLevel', 'ownContract', 'parentContract', 'seatsAdded', 'transferredMidMonth']);
  assert.equal(view.classes.length, 4);
  assert.equal(view.classes.at(-1)!.when, undefined, 'one class takes the rest');
  assert.deepEqual(view.covers.map((situation) => situation.name), ['a parent account', 'a plant', 'a mid-month transfer']);
  assert.equal(view.version, 1);
  assert.equal(view.versionCount, 1);
  assert.equal(view.change, null);
  assert.ok(view.receipts.length >= 1);
});

test('a definition set again shows a new version and the class it added', () => {
  const state = fold(recorded('definition-again.ndjson'));
  const view = definitionView(state, n13Ids.definition)!;
  assert.equal(view.version, 2);
  assert.equal(view.versionCount, 2);
  assert.deepEqual(view.change!.addedClasses, ['enterprise-plan']);
  assert.ok(view.classes.some((rule) => rule.classId === 'enterprise-plan'));
});

test('the cases view groups by class and by covered situation, with a record of its own in each', () => {
  const view = casesView(fold(n13Stream()), n13Ids.definition)!;
  assert.equal(view.total, 5);
  const classGroups = view.groups.filter((group) => group.kind === 'class');
  const situationGroups = view.groups.filter((group) => group.kind === 'situation');
  assert.equal(classGroups.length, 4);
  assert.equal(situationGroups.length, 3);
  for (const group of view.groups) {
    assert.ok(group.cases.length >= 1, group.key + ' has a case');
    assert.ok(group.ownRecordCount >= 1, group.key + ' has a case on a record of its own');
  }
  // After the rule is set again, each region keeps its own cases: the first region's five stay
  // (made under version 1) and the second region's six are the new version's.
  const state = fold(recorded('definition-again.ndjson'));
  const kept = casesView(state, n13Ids.definition, 'worked-cases')!;
  assert.equal(kept.version, 2);
  assert.equal(kept.total, 5);
  assert.ok(kept.cases.every((entry) => entry.definitionVersion === 1 && entry.underEarlierVersion));
  const again = casesView(state, n13Ids.definition, 'more-cases')!;
  assert.equal(again.version, 2);
  assert.equal(again.total, 6);
  assert.ok(again.cases.every((entry) => entry.definitionVersion === 2 && !entry.underEarlierVersion));
});

test('a teaching check shows each case unseen, the class and the answer, and whether it stands', () => {
  const passed = teachingsForRegion(fold(n13Stream()), n13Ids.regions.teaching);
  assert.equal(passed.length, 1);
  assert.equal(passed[0]!.finding, null);
  assert.equal(passed[0]!.stands, false);
  assert.equal(passed[0]!.cases[0]!.unseen, true);
  assert.equal(passed[0]!.cases[0]!.correct, true);
  assert.equal(passed[0]!.cases[0]!.answerClassId, 'expansion');

  const failed = teachingsForRegion(fold(recorded('teach-fail.ndjson')), n13Ids.regions.teaching);
  assert.equal(failed[0]!.finding !== null, true);
  assert.equal(failed[0]!.stands, true, 'nothing revised it, so the failed check stands');
  assert.equal(failed[0]!.cases[0]!.correct, false);

  const revised = teachingsForRegion(fold(recorded('definition-again.ndjson')), n13Ids.regions.teaching);
  assert.equal(revised.length, 2);
  assert.equal(revised[0]!.finding !== null, true);
  assert.equal(revised[0]!.stands, false, 'the rule changed, so the failed check no longer stands');
  assert.equal(revised[1]!.finding, null);
});

test('a check set again shows both versions, and both replays fire over the same hours', () => {
  const state = fold(a08Stream());
  const check = checkView(state, a08Ids.check)!;
  assert.equal(check.versionCount, 2);
  assert.equal(check.version, 2);
  assert.equal(check.persistence, 2);
  assert.equal(check.previous!.persistence, 1);
  assert.equal(check.series.kind, 'times');

  const history = alertHistoryView(state, a08Ids.regions.currentHistory)!;
  assert.equal(history.checkId, a08Ids.check);
  assert.equal(history.observations.length, 29);
  assert.equal(history.versions.length, 2);
  assert.equal(history.runs.length, 1, 'the outage is one failure run');
  const outage = history.observations.find((observation) => observation.truth === 'failure')!;
  assert.equal(outage.run, 0);
  assert.equal(outage.fires.length, 2, 'one firing column per version');
  const adjusted = history.firings.find((firing) => firing.version === 2)!;
  assert.equal(adjusted.firesInEveryRun, true);
  assert.deepEqual(adjusted.firesOutside, []);
  const current = history.firings.find((firing) => firing.version === 1)!;
  assert.ok(current.firesOutside.length > 0, 'the noisy alert fires on the holiday and overnight');
});

test('a replay that misses the failure reads so in its own version', () => {
  const state = fold(recorded('check-misses.ndjson'));
  const history = alertHistoryView(state, a08Ids.regions.adjustedHistory)!;
  const latest = history.firings.find((firing) => firing.version === 2)!;
  assert.equal(latest.firesInEveryRun, false);
  assert.ok(history.observations.every((observation) => observation.fires.find((firing) => firing.version === 2)!.fired === false));
});

test('the brief holds the settled facts in words, each with its records', () => {
  const facts = factsForRegion(fold(n09Stream()), n09Ids.regions.brief);
  assert.equal(facts.length, 3);
  assert.ok(facts.every((entry) => entry.fact.receipts.length >= 1));
  assert.equal(facts[0]!.fact.factId, 'effective');
});

test('a draft view keeps every version, the variant it varies and the claims of the latest', () => {
  const state = fold(e06Stream());
  const a = draftView(state, e06Ids.drafts.a)!;
  assert.equal(a.variantOf, null);
  assert.equal(a.versions.length, 1);
  assert.deepEqual(a.claims!.op.sentences.map((sentence) => sentence.supported), [true, true]);
  const b = draftView(state, e06Ids.drafts.b)!;
  assert.equal(b.variantOf, e06Ids.drafts.a);
});

test('a rewritten draft names the sentence left out, and an unsupported claim reads so', () => {
  const rewritten = draftView(fold(recorded('draft-rewritten.ndjson')), e06Ids.drafts.a)!;
  assert.equal(rewritten.versions.length, 2);
  const leftOut = rewritten.changes.find((change) => change.kind === 'left-out')!;
  assert.equal(leftOut.index, 1);
  assert.equal(leftOut.version, 2);

  const unsupported = draftView(fold(recorded('claims-unsupported.ndjson')), e06Ids.drafts.a)!;
  assert.equal(unsupported.claims!.op.sentences[1]!.supported, false);
});

// ------------------------------------------------------------------ Phase 3: measure and plan
//
// The store keeps what ADR 0012's operations carry: figures latest by key, reconciliations,
// and scenarios with every change and recalculation. Its views compare only values the
// stream holds; they compute nothing.
import {describe} from 'node:test';
import {
  explainedAmount, figuresOfRegion, movedSteps, openAmount, reconciliationOfRegion,
  reconciliationStanding, scenarioOfStage, scenarioValues,
} from '../src/stream/store.ts';
import {bookConstruction, measureIds, measureStream, planIds, planStream, valuesOf} from './fixtures/measure-plan-stream.ts';

describe('the measure and plan views', () => {
  test('each figure is kept latest by key, with its construction and asOf, in the order it settled', () => {
    const state = fold(measureStream());
    assert.deepEqual(Object.keys(state.figures).sort(), ['finance-close', 'operating-book']);
    const book = state.figures['operating-book']!;
    assert.equal(book.value, 110000);
    assert.equal(book.asOf, '2026-11-30');
    assert.equal(book.unit, 'USD');
    assert.equal(book.construction.length, 5);
    assert.equal(book.previousValue, null);
    assert.deepEqual(figuresOfRegion(state, measureIds.regions.figures).map((figure) => figure.key), ['operating-book', 'finance-close']);
    assert.equal(figuresOfRegion(state, 'no-such-region').length, 0);
  });

  test('a figure settled again under the same key replaces the earlier one and keeps what it replaced', () => {
    const ops = measureStream().slice(0, -1);
    const rolled = [
      ...ops,
      {op: 'figure.settled', regionId: measureIds.regions.figures, key: measureIds.figures.book, label: 'Operating book', value: 115000, unit: 'USD', asOf: '2026-11-30', construction: bookConstruction(), by: {kind: 'code'}},
    ] as ReturnType<typeof measureStream>;
    const state = fold(rolled);
    const book = state.figures[measureIds.figures.book]!;
    assert.equal(book.value, 115000);
    assert.equal(book.previousValue, 110000, 'the value the figure rolled from is kept');
    assert.notEqual(book.previousConstruction, null);
  });

  test('a reconciliation is kept with its differences, and its amounts are compared against the gap', () => {
    const state = fold(measureStream());
    const reconciliation = state.reconciliations[measureIds.reconciliation]!;
    assert.equal(reconciliation.left.value, 110000);
    assert.equal(reconciliation.right.value, 90000);
    assert.equal(reconciliation.differences.length, 3);
    assert.equal(explainedAmount(reconciliation), 20000);
    assert.equal(openAmount(reconciliation), -5000, 'the one open question holds -5,000 of the gap');
  });

  test('a reconciliation stands while its figures hold the values and constructions it reconciled', () => {
    const state = fold(measureStream());
    const reconciliation = reconciliationOfRegion(state, measureIds.regions.variance)!;
    const standing = reconciliationStanding(state, reconciliation)!;
    assert.equal(standing.valueStands, true);
    assert.equal(standing.constructionStands, true);

    // The figure rolls to a new value: the reconciliation no longer holds.
    const rolled = fold(measureStream().slice(0, -1).concat([
      {op: 'figure.settled', regionId: measureIds.regions.figures, key: measureIds.figures.book, label: 'Operating book', value: 115000, unit: 'USD', asOf: '2026-11-30', construction: bookConstruction(), by: {kind: 'code'}} as ReturnType<typeof measureStream>[number],
    ]));
    const rolledStanding = reconciliationStanding(rolled, reconciliationOfRegion(rolled, measureIds.regions.variance)!)!;
    assert.equal(rolledStanding.valueStands, false);
    assert.equal(rolledStanding.constructionStands, false, 'the roll replaced the construction too');

    // The figure is rebuilt to the same value from other records: the value stands, the construction does not.
    const rebuiltOps = measureStream().slice(0, -1);
    const rebuilt = fold(rebuiltOps.concat([
      {op: 'figure.settled', regionId: measureIds.regions.figures, key: measureIds.figures.book, label: 'Operating book', value: 110000, unit: 'USD', asOf: '2026-11-30', construction: bookConstruction(), by: {kind: 'code'}} as ReturnType<typeof measureStream>[number],
    ]));
    const rebuiltStanding = reconciliationStanding(rebuilt, reconciliationOfRegion(rebuilt, measureIds.regions.variance)!)!;
    assert.equal(rebuiltStanding.valueStands, true);
    assert.equal(rebuiltStanding.constructionStands, false, 'a new array is a rebuild, even at the same value');
  });

  test('a scenario is kept with both cases, its series, its change and its recalculation', () => {
    const state = fold(planStream());
    const scenario = state.scenarios[planIds.scenario]!;
    assert.equal(scenario.stageId, planIds.stages.model);
    assert.equal(scenario.steps.length, 39);
    assert.equal(scenario.series.length, 2);
    assert.equal(scenario.changes.length, 1);
    assert.equal(scenario.changes[0]!.stepId, 'start');
    assert.equal(scenario.changes[0]!.scenario, 2);
    assert.equal(scenario.recalculated.length, 1);
    // The change answers the request the job asked, in the operator's own name.
    const request = findRequest(state, planIds.requests.change)!;
    assert.deepEqual(request.answer, {kind: 'scenario'});
  });

  test('the latest values are the recalculation after a change, and the set before one', () => {
    const before = fold(planStream().filter((op) => op.op !== 'scenario.changed' && op.op !== 'scenario.recalculated'));
    const beforeScenario = scenarioOfStage(before, planIds.stages.model)!;
    assert.equal(beforeScenario.recalculated.length, 0);
    assert.deepEqual(scenarioValues(beforeScenario), beforeScenario.steps.map(({stepId, baseline, scenario, gap}) => ({stepId, baseline, scenario, gap})));

    const after = fold(planStream());
    const scenario = scenarioOfStage(after, planIds.stages.model)!;
    const values = scenarioValues(scenario);
    const start = values.find((value) => value.stepId === 'start')!;
    assert.deepEqual([start.baseline, start.scenario, start.gap], [1, 2, 1], 'the recalculation carries the changed input');
    const q1 = values.find((value) => value.stepId === 'q1')!;
    assert.deepEqual([q1.baseline, q1.scenario, q1.gap], [175, 75, -100]);
  });

  test('the steps the last change moved are the ones whose values differ from before it', () => {
    const state = fold(planStream());
    const scenario = state.scenarios[planIds.scenario]!;
    const moved = movedSteps(scenario);
    assert.equal(moved.has('start'), true);
    // The start moved to February: the scenario's Feb, Mar and Apr moved onto the ramp;
    // Jan was already at 0, and May and Jun held. Q2's total held with them.
    for (const month of ['cap2', 'cap3', 'cap4']) assert.equal(moved.has(month), true, month + ' moved');
    for (const month of ['cap1', 'cap5', 'cap6']) assert.equal(moved.has(month), false, month + ' held');
    assert.equal(moved.has('q1'), true);
    assert.equal(moved.has('q2'), true, 'Q2 was 250 at the set, and 300 at the recalculation');
    // Before any recalculation, nothing has moved.
    const before = fold(planStream().filter((op) => op.op !== 'scenario.changed' && op.op !== 'scenario.recalculated'));
    assert.equal(movedSteps(before.scenarios[planIds.scenario]!).size, 0);
  });

  test('the plan errors name what the measure and plan operations got wrong', () => {
    // A reconciliation whose figures were never settled.
    const unsettled = fold(measureStream().filter((op) => !(op.op === 'figure.settled' && op.key === measureIds.figures.close)));
    assert.match(unsettled.error!.message, /reconciles figure "finance-close", which was not settled/);
    // A change the scenario has no record of.
    const ghost = fold(planStream().slice(0, -1).concat([
      {op: 'scenario.recalculated', scenarioId: planIds.scenario, changeId: 'ghost', steps: valuesOf(planStream().find((op) => op.op === 'scenario.set')!.steps), by: {kind: 'code'}} as ReturnType<typeof planStream>[number],
    ]));
    assert.match(ghost.error!.message, /no record of/);
    // A change made twice under one id.
    const twice = fold(planStream().slice(0, -1).concat([
      planStream().find((op) => op.op === 'scenario.changed')!,
    ]));
    assert.match(twice.error!.message, /was made twice/);
  });
});

test('a stage records what it carried from an earlier stage (ADR 0015)', () => {
  const by = {kind: 'code' as const};
  const state = fold([
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-t06-store', tenantId: 'tenant-a', trigger: 'message', request: 'Contain the outreach.', material: [],
        libraryJob: 'T06',
        doneWhen: [{id: 'T06.c1', text: 'Every record the fixed rule holds back has its reason and receipts.', shape: 'screen', check: {kind: 'rows-reasoned'}, source: 'library', basis: 'partner'}],
      },
      by,
    },
    {
      op: 'program.set',
      program: {
        programId: 'program-t06', source: 'library', libraryJob: 'T06',
        stages: [
          {stageId: 'T06.s2', shape: 'screen', title: 'Screen the registrants', regions: [], checks: []},
          {stageId: 'T06.s3', shape: 'change', title: 'Suppress the outreach', regions: [], checks: []},
        ],
      },
      reason: 'The operator chose library job T06.',
      by,
    },
    {op: 'stage.started', stageId: 'T06.s3', status: 'Suppress the outreach', by},
    {
      op: 'stage.carried', stageId: 'T06.s3', as: 'targets', from: 'T06.s2',
      take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'Wrenfield Fabrication — Sandusky', value: 'withhold', receipts: [{sourceId: 'tenant', recordId: 'enr-1'}]}],
      by,
    },
    {
      op: 'stage.carried', stageId: 'T06.s3', as: 'controls', from: 'T06.s2',
      take: {kind: 'rows', dispositions: ['send']}, items: [{itemId: 'Wrenfield Machining', value: 'send', receipts: [{sourceId: 'tenant', recordId: 'enr-2'}]}],
      by,
    },
  ]);
  const carried = state.stageState['T06.s3']!.carried;
  assert.equal(carried.length, 2, 'two parts were carried into the stage');
  assert.deepEqual(carried.map((part) => part.as), ['targets', 'controls']);
  assert.equal(carried[0]!.from, 'T06.s2');
  assert.deepEqual(carried[0]!.items.map((item) => [item.itemId, item.value]), [['Wrenfield Fabrication — Sandusky', 'withhold']]);
  assert.deepEqual(carried[1]!.items.map((item) => item.receipts.map((receipt) => receipt.recordId)), [['enr-2']]);
  // Nothing is carried into a stage that has not started, and a part is carried once: the store
  // holds both as an error state rather than ignoring the operation.
  const beforeStart = fold([
    {
      op: 'job.framed',
      frame: {
        jobId: 'job-t06-before', tenantId: 'tenant-a', trigger: 'message', request: 'Contain the outreach.', material: [],
        libraryJob: 'T06',
        doneWhen: [{id: 'T06.c1', text: 'Every record the fixed rule holds back has its reason and receipts.', shape: 'screen', check: {kind: 'rows-reasoned'}, source: 'library', basis: 'partner'}],
      },
      by,
    },
    {
      op: 'program.set',
      program: {
        programId: 'program-t06', source: 'library', libraryJob: 'T06',
        stages: [{stageId: 'T06.s3', shape: 'change', title: 'Suppress the outreach', regions: [], checks: []}],
      },
      reason: 'The operator chose library job T06.',
      by,
    },
    {op: 'stage.carried', stageId: 'T06.s3', as: 'targets', from: 'T06.s2', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'a', receipts: []}], by},
  ]);
  assert.match(beforeStart.error?.message ?? '', /has not started/);
  const twice = fold([
    ...[
      {
        op: 'job.framed' as const,
        frame: {
          jobId: 'job-t06-twice', tenantId: 'tenant-a', trigger: 'message' as const, request: 'Contain the outreach.', material: [],
          libraryJob: 'T06',
          doneWhen: [{id: 'T06.c1', text: 'Every record the fixed rule holds back has its reason and receipts.', shape: 'screen' as const, check: {kind: 'rows-reasoned' as const}, source: 'library' as const, basis: 'partner' as const}],
        },
        by,
      },
      {
        op: 'program.set' as const,
        program: {
          programId: 'program-t06', source: 'library' as const, libraryJob: 'T06',
          stages: [{stageId: 'T06.s3', shape: 'change' as const, title: 'Suppress the outreach', regions: [], checks: []}],
        },
        reason: 'The operator chose library job T06.',
        by,
      },
      {op: 'stage.started' as const, stageId: 'T06.s3', status: 'Suppress the outreach', by},
    ],
    {op: 'stage.carried', stageId: 'T06.s3', as: 'targets', from: 'T06.s2', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'a', receipts: []}], by},
    {op: 'stage.carried', stageId: 'T06.s3', as: 'targets', from: 'T06.s2', take: {kind: 'rows', dispositions: ['withhold']}, items: [{itemId: 'b', receipts: []}], by},
  ]);
  assert.match(twice.error?.message ?? '', /already carried "targets"/);
  assert.equal(state.error, null);
});
