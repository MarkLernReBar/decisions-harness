// Run from the project root: node --test prototype/period-shift.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PeriodShiftError,
  applyPeriodShift,
  carryPeriodShift,
  composePeriodShift,
  getPeriodShiftOptions,
  periodShiftOptionLabel,
  readPeriodShift,
  revisePeriodShift,
  validatePeriodShift
} from './period-shift.mjs';
import {parseWorkRequest, validateWorkObject} from './work-object.mjs';
import {composeSmall} from './compose-small.mjs';
import {recalculate} from './calculations.mjs';

// Verbatim copy of staffing-request.txt (the message typed at the desk).
const REQUEST = 'Kira in Sales needs a one-screen staffing scenario for the capacity call: compare rep J-14 (West) signed plan vs the delayed-start scenario, by month, with the total gap. Make it reusable if HR changes the start again. Signed plan productive capacity: January $0, February $20,000, March $40,000. Delayed start: January $0, February $0, March $20,000. Capacity = expected new-bookings capacity, not actual bookings. Both USD. HR has not committed the revised start. Show each month with both scenarios and the monthly gap, the total gap, and one line naming who owns the start date and what decision is pending.';

// Verbatim copy of the "Model a delayed hire" sample packet and request in the
// sibling first-run-interface/prototype/first-use.js.
const PACKET_REQUEST = 'Compare the signed plan and the delayed-start scenario for rep J-14 by month. Show each month in both scenarios, the monthly gap, and the total gap. Capacity means expected new-bookings capacity, not actual bookings. These are fictional USD figures. Name who owns the start date and what decision is pending.';
const PACKET = [
  'Fictional staffing review — Rep J-14 (West).',
  'Signed plan, expected new-bookings capacity, USD by month: January 0; February 20000; March 40000.',
  'Delayed start, expected new-bookings capacity, USD by month: January 0; February 0; March 20000.',
  'Capacity means expected new-bookings capacity, not actual bookings.',
  'HR owns the revised start date. The decision is still pending.'
].join('\n');

// Verbatim copy of the fresh desk wording in first-visit-baseline-nadia/desk.txt.
const DESK = 'Kira needs a staffing capacity comparison to take to the capacity call. The note below is your only source. Get something she can reuse, and then try it with HR moving the proposed start by one more month. Report both the original and changed totals and what you physically had to do.\n\nSigned plan for J-14 (West): January $0, February $20,000, March $40,000. Delayed-start case: January $0, February $0, March $20,000. Both figures are expected productive capacity in USD. HR has not committed the start; these are scenarios, not bookings.';

const only = (text, id = 'message', title = 'Your request') => [{id, title, text}];
const request = () => composePeriodShift({material: only(REQUEST), prompt: REQUEST});
const column = (object, field) => object.rows.map((row) => row.cells[object.fields.indexOf(field)]);

test('the exact staffing request: a monthly pair, the proved delay and the total gap', () => {
  const result = request();
  assert.ok(result, 'the request should compose');
  const object = result.object;
  assert.deepEqual(object.fields, ['Month', 'Signed plan productive capacity', 'Delayed start', 'Gap']);
  assert.deepEqual(object.periodShift, {
    mode: 'linked',
    periodField: 'Month',
    planField: 'Signed plan productive capacity',
    scenarioField: 'Delayed start',
    offset: 1,
    // The supplied figures are the baseline a counterfactual has to be able to restore.
    observedOffset: 1,
    baseline: ['$0', '$0', '$20,000']
  });
  assert.deepEqual(object.rows.map((row) => row.cells), [
    ['January', '$0', '$0', '$0'],
    ['February', '$20,000', '$0', '$20000'],
    ['March', '$40,000', '$20,000', '$20000'],
    ['Total', '$60000', '$20000', '$40000']
  ]);
  assert.deepEqual(column(object, 'Month'), ['January', 'February', 'March', 'Total']);
  // Supplied scope and ownership sentences travel with the object, not just the reply.
  assert.ok(object.notes.includes('Capacity = expected new-bookings capacity, not actual bookings.'), object.notes.join(' | '));
  assert.ok(object.notes.includes('HR has not committed the revised start.'), object.notes.join(' | '));
  // The reply names the pending decision without restating an amount.
  assert.match(result.reply, /HR has not committed the revised start\.$/);
  assert.doesNotMatch(result.reply, /\d/);
  assert.deepEqual(result.citations, ['message']);
});

test('the three-line sample packet composes with the packet as its source', () => {
  const result = composePeriodShift({material: [{id: 'job', text: PACKET}], prompt: PACKET_REQUEST});
  assert.ok(result);
  assert.deepEqual(result.object.fields, ['Month', 'Signed plan', 'Delayed start', 'Gap']);
  assert.deepEqual(result.object.rows.map((row) => row.cells), [
    ['January', '0', '0', '0'],
    ['February', '20000', '0', '20000'],
    ['March', '40000', '20000', '20000'],
    ['Total', '60000', '20000', '40000']
  ]);
  assert.equal(result.object.periodShift.offset, 1);
  // Bare figures with a stated currency: the unit is named, never invented as a symbol.
  assert.match(result.object.notes.join(' '), /stated in USD/);
  assert.ok(result.object.notes.includes('Capacity means expected new-bookings capacity, not actual bookings.'));
  assert.ok(result.object.notes.includes('HR owns the revised start date. The decision is still pending.'));
  assert.match(result.reply, /HR owns the revised start date\. The decision is still pending\.$/);
  assert.deepEqual(result.citations, ['job']);
});

test('the fresh desk wording keeps its own labels and pending decision', () => {
  const result = composePeriodShift({material: only(DESK), prompt: DESK});
  assert.ok(result);
  assert.deepEqual(result.object.fields, ['Month', 'Signed plan', 'Delayed-start', 'Gap']);
  assert.equal(result.object.periodShift.offset, 1);
  assert.equal(result.object.rows.at(-1).cells[3], '$40000');
  // The desk wording asks for one more month, so both totals are reported and the base
  // object keeps the offset the supplied profiles prove.
  assert.match(result.reply, /\$40000 at 1 month and \$60000 at 2 months/);
  assert.ok(result.object.notes.includes('these are scenarios, not bookings.'), result.object.notes.join(' | '));
  assert.ok(result.object.notes.includes('HR has not committed the start.'), result.object.notes.join(' | '));
  assert.match(result.reply, /HR has not committed the start\.$/);
  assert.doesNotMatch(result.reply, /[;,]\s*$/);
});

test('a different rep and a spreadsheet attachment: the same arithmetic, new data', () => {
  const sheet = [
    'Month,Committed plan,If the start slips',
    'September,12000,0',
    'October,12000,12000',
    'November,12000,12000'
  ].join('\n');
  const result = composePeriodShift({
    material: [{id: 'sheet', title: 'Capacity sheet', text: sheet}],
    prompt: 'Compare the committed plan with the slipped start by month and give the total gap.'
  });
  assert.ok(result);
  assert.deepEqual(result.object.fields, ['Month', 'Committed plan', 'If the start slips', 'Gap']);
  assert.equal(result.object.periodShift.offset, 1);
  assert.deepEqual(column(result.object, 'Month'), ['September', 'October', 'November', 'Total']);
  assert.equal(result.object.rows.at(-1).cells[3], '12000');
  // The horizon is the sheet's three months; the control offers no month beyond it.
  assert.deepEqual(getPeriodShiftOptions(result.object), [0, 1, 2, 3]);
  assert.equal(applyPeriodShift(result.object, 2).rows.at(-1).cells[3], '24000');
});

test('ambiguous or incomplete series never introduce a shift', () => {
  const cases = {
    'three profiles': 'Signed plan: April $0, May $6,000, June $9,000. Delayed start: April $0, May $0, June $6,000. Revised start: April $0, May $0, June $0.',
    'a missing month': 'Signed plan: April $0, June $9,000. Delayed start: April $0, June $0.',
    'an unknown month': 'Signed plan: April $0, May TBD, June $9,000. Delayed start: April $0, May $0, June $6,000.',
    'a shorter delayed horizon': 'Signed plan: April $0, May $6,000, June $9,000. Delayed start: April $0, May $0.',
    'two identical profiles': 'Signed plan: April $0, May $6,000, June $9,000. Delayed start: April $0, May $6,000, June $9,000.',
    'mixed units': 'Signed plan: April $0, May $6,000, June $9,000. Delayed start: April 0, May 0, June 6,000.',
    'a projected value': 'Signed plan: April $0, May $6,000, June $9,000. Delayed start: April $0, May $0, June $6,000 projected.',
    'months out of order': 'Signed plan: April $0, June $9,000, May $6,000. Delayed start: April $0, May $0, June $6,000.'
  };
  for (const [name, text] of Object.entries(cases)) {
    assert.equal(
      composePeriodShift({material: only(text), prompt: 'Compare the plan with the delayed start, monthly gap and total.'}),
      null,
      name
    );
  }
  // The figures alone are not a request for a comparison.
  assert.equal(
    composePeriodShift({material: only('Signed plan: April $0, May $6,000, June $9,000. Delayed start: April $0, May $0, June $6,000.'), prompt: 'Summarise this for the board pack.'}),
    null
  );
});

test('applying an offset rewrites only the delayed column and keeps every source value', () => {
  const object = request().object;
  const shifted = applyPeriodShift(object, 2);
  assert.notEqual(shifted, object);
  assert.deepEqual(column(object, 'Delayed start'), ['$0', '$0', '$20,000', '$20000']);
  assert.deepEqual(column(shifted, 'Delayed start'), ['$0', '$0', '$0', '$0']);
  assert.deepEqual(column(shifted, 'Signed plan productive capacity'), column(object, 'Signed plan productive capacity'));
  assert.deepEqual(column(shifted, 'Month'), column(object, 'Month'));
  assert.deepEqual(shifted.rows.map((row) => row.sources), object.rows.map((row) => row.sources));
  assert.deepEqual(shifted.notes, object.notes);
  assert.equal(shifted.periodShift.offset, 2);
  assert.equal(shifted.rows.at(-1).cells[3], '$60000');
  // The example's three states.
  assert.equal(applyPeriodShift(object, 0).rows.at(-1).cells[3], '$0');
  assert.equal(applyPeriodShift(object, 1).rows.at(-1).cells[3], '$40000');
});

test('the control reads its state from the object and rejects unusable offsets', () => {
  const object = request().object;
  assert.deepEqual(readPeriodShift(object), {
    hasShift: true,
    linked: true,
    mode: 'linked',
    offset: 1,
    observedOffset: 1,
    restorable: true,
    periodField: 'Month',
    planField: 'Signed plan productive capacity',
    scenarioField: 'Delayed start',
    reason: ''
  });
  assert.deepEqual(getPeriodShiftOptions(object), [0, 1, 2, 3]);
  assert.throws(() => applyPeriodShift(object, 4), (error) => error instanceof PeriodShiftError && error.code === 'OUT_OF_RANGE');
  assert.throws(() => applyPeriodShift(object, -1), (error) => error.code === 'INVALID_OFFSET');
  assert.throws(() => applyPeriodShift(object, 1.5), (error) => error.code === 'INVALID_OFFSET');
  assert.throws(() => applyPeriodShift({...object, periodShift: undefined}, 1), (error) => error.code === 'NOT_LINKED');
  assert.deepEqual(getPeriodShiftOptions({title: 'plain', fields: ['a'], rows: [{cells: ['1'], sources: []}]}), []);

  // A month label that no longer follows the row above would change what the offset means.
  const reordered = structuredClone(object);
  reordered.rows[1].cells[0] = 'May';
  assert.throws(() => applyPeriodShift(reordered, 1), (error) => error.code === 'UNORDERED_PERIODS');
  // A plan cell that is no longer a number cannot be shifted.
  const broken = structuredClone(object);
  broken.rows[1].cells[1] = 'n/a';
  assert.throws(() => applyPeriodShift(broken, 1), (error) => error.code === 'USABLE_PLAN');
});

test('custom mode keeps a hand-entered delayed column and turns the control off', () => {
  const object = request().object;
  const custom = structuredClone(object);
  custom.periodShift.mode = 'custom';
  custom.rows[2].cells[2] = '$25,000';
  const computed = recalculate(custom);
  assert.equal(computed.rows.at(-1).cells[3], '$35000');
  assert.equal(readPeriodShift(computed).linked, false);
  assert.deepEqual(getPeriodShiftOptions(computed), []);
  assert.throws(() => applyPeriodShift(computed, 2), (error) => error.code === 'NOT_LINKED');

  const relinked = applyPeriodShift({...computed, periodShift: {...computed.periodShift, mode: 'linked'}}, 1);
  assert.equal(relinked.rows[2].cells[2], '$20,000');
  assert.equal(relinked.rows.at(-1).cells[3], '$40000');
});

test('the input boundary enforces the assumption metadata', () => {
  const base = {
    title: 'Monthly comparison',
    kind: 'Period comparison',
    fields: ['Month', 'Plan', 'Delayed', 'Gap'],
    rows: [
      {cells: ['January', '10', '0', ''], sources: ['s1']},
      {cells: ['February', '20', '10', ''], sources: ['s1']}
    ],
    columns: [{field: 'Month', kind: 'sourced'}, {field: 'Plan', kind: 'sourced'}, {field: 'Delayed', kind: 'derived'}, {field: 'Gap', kind: 'derived'}],
    periodShift: {mode: 'linked', periodField: 'Month', planField: 'Plan', scenarioField: 'Delayed', offset: 1}
  };
  const accepted = validateWorkObject(base);
  assert.deepEqual(accepted.periodShift, {
    mode: 'linked', periodField: 'Month', planField: 'Plan', scenarioField: 'Delayed', offset: 1,
    observedOffset: null, baseline: null
  });
  assert.deepEqual(validatePeriodShift(accepted.periodShift, accepted), accepted.periodShift);

  const rejected = (patch, pattern) => {
    assert.throws(() => validateWorkObject({...base, periodShift: {...base.periodShift, ...patch}}), pattern);
  };
  rejected({offset: 9}, /outside the 2-month horizon/);
  rejected({offset: '1'}, /whole number of months/);
  rejected({planField: 'Nope'}, /not a field/);
  rejected({mode: 'manual'}, /"linked" or "custom"/);
  rejected({periodField: 'Plan', planField: 'Plan'}, /three different fields/);

  // A formula in the delayed column's month rows would have two writers.
  const withFormula = {
    ...base,
    formulas: [{row: 0, field: 'Delayed', op: 'difference', refs: [{row: 0, field: 'Plan'}, {row: 1, field: 'Plan'}]}]
  };
  assert.throws(() => validateWorkObject(withFormula), /both a formula and the period assumption/);

  // The same rule applies to a saved object offered as the previous object.
  assert.throws(
    () => parseWorkRequest({prompt: 'change the start', previous: {...base, periodShift: {...base.periodShift, offset: 9}}}),
    /period shift/
  );
});

// ---------------------------------------------------------------------------
// Composer integration
// ---------------------------------------------------------------------------

function modelCall(reply) {
  const calls = {rerank: 0, complete: 0};
  return {
    calls,
    async rerank({documents}) {
      calls.rerank += 1;
      return documents.map((_, index) => ({index}));
    },
    async complete() {
      calls.complete += 1;
      return {content: JSON.stringify(reply)};
    }
  };
}

test('the composer takes the arithmetic path without calling the model, and leaves other work to it', async () => {
  const never = {
    async rerank() { throw new Error('the model must not be called'); },
    async complete() { throw new Error('the model must not be called'); }
  };
  const emitted = [];
  const direct = await composeSmall({
    input: parseWorkRequest({prompt: REQUEST}),
    call: never,
    emit: (event) => emitted.push(event),
    signal: undefined,
    validate: validateWorkObject
  });
  assert.equal(direct.object.periodShift.offset, 1);
  assert.equal(direct.object.rows.at(-1).cells[3], '$40000');
  assert.deepEqual(emitted.map((event) => event.type), ['status']);

  const call = modelCall({
    mode: 'object',
    title: 'Name order',
    kind: 'List',
    fields: ['Name'],
    rows: [{cells: ['Ada'], sources: ['data']}, {cells: ['Bo'], sources: ['data']}],
    blocks: [{view: 'table', title: 'Names', fields: ['Name']}],
    differences: [],
    totalFields: [],
    notes: [],
    citations: ['data'],
    reply: 'Names sorted.'
  });
  const ordinary = await composeSmall({
    input: parseWorkRequest({prompt: 'Alphabetize these account names.', sources: [{id: 'data', title: 'Accounts', text: 'Ada, Bo'}]}),
    call,
    emit: () => {},
    signal: undefined,
    validate: validateWorkObject
  });
  assert.equal(ordinary.object.title, 'Name order');
  assert.equal(ordinary.object.periodShift, undefined);
  assert.equal(call.calls.complete, 1);
});

test('a revision keeps the offset only when it asks for one and leaves the figures alone', () => {
  const previous = request().object;

  // One more month, unchanged figures: the stored delay moves to 2.
  const later = carryPeriodShift(previous, structuredClone(previous), 'move the proposed start by one more month');
  assert.equal(later.periodShift.offset, 2);
  assert.equal(later.rows.at(-1).cells[3], '$60000');

  // No stated delay and nothing rewritten: the stored offset is kept.
  const unchanged = carryPeriodShift(previous, structuredClone(previous), 'keep this view');
  assert.equal(unchanged.periodShift.offset, 1);

  // A delayed column the model rewrote, with no delay asked for, is not silently replaced.
  const rewritten = structuredClone(previous);
  rewritten.rows[2].cells[2] = '$25,000';
  assert.equal(carryPeriodShift(previous, rewritten, 'add a note that the plan is uncommitted'), null);

  // A rewritten plan starts a different comparison.
  const replanned = structuredClone(previous);
  replanned.rows[2].cells[1] = '$50,000';
  assert.equal(carryPeriodShift(previous, replanned, 'make March $50,000'), null);

  // An explicit ask beyond the horizon is refused, not clamped to a different delay.
  assert.equal(carryPeriodShift(previous, structuredClone(previous), 'the start slips five months'), null);

  // A revision that lost the formula graph gets the object's own graph back.
  const bare = structuredClone(previous);
  delete bare.formulas;
  const recalculated = carryPeriodShift(previous, bare, 'the start slips two months');
  assert.equal(recalculated.periodShift.offset, 2);
  assert.equal(recalculated.rows.at(-1).cells[3], '$60000');
});
// ---------------------------------------------------------------------------
// A delay-only conversational revision, on periods and names the fixtures do not use
// ---------------------------------------------------------------------------

const LATER_PACKET = [
  'Committed plan for R-42: July 0, August 9000, September 18000.',
  'Slipped start for R-42: July 0, August 0, September 9000.',
  'These are scenarios, not bookings.',
  'Ops owns the revised start. The decision is still pending.'
].join('\n');
const LATER_REQUEST = 'Compare the committed plan with the slipped start by month and give the total gap. These are scenarios, not bookings. Name who owns the start date and what decision is pending.';
const laterBase = () => composePeriodShift({material: [{id: 'later', title: 'R-42 plan', text: LATER_PACKET}], prompt: LATER_REQUEST}).object;

test('a further month asked for in the first request reports the alternative and keeps the base', () => {
  const result = composePeriodShift({
    material: [{id: 'later', title: 'R-42 plan', text: LATER_PACKET}],
    prompt: LATER_REQUEST + ' If the start moves one more month, report both totals.'
  });
  assert.ok(result);
  // The base the supplied profiles prove is kept in the object.
  assert.equal(result.object.periodShift.offset, 1);
  assert.equal(result.object.rows.at(-1).cells[3], '18000');
  // Both totals are reported for the supplied months, and no month is invented.
  assert.match(result.reply, /18000 at 1 month and 27000 at 2 months/);
  assert.doesNotMatch(result.reply, /October/);
});

test('a delay-only revision is applied to the prior object before any generation', () => {
  const base = laterBase();
  const prompt = 'Now Ops is considering moving the proposed start by one more month than the slipped case. Keep the existing rows and show the updated Committed plan, Slipped start, Gap and totals for that third scenario, plus the October figure if it falls outside the three months.';
  const revised = revisePeriodShift(base, {prompt, sources: []});
  assert.ok(revised, 'a delay-only revision should be applied deterministically');
  const object = revised.object;
  assert.equal(object.periodShift.offset, 2);
  assert.deepEqual(object.fields, base.fields);
  assert.equal(object.title, base.title);
  assert.equal(object.kind, base.kind);
  assert.deepEqual(object.rows.map((row) => row.cells[0]), ['July', 'August', 'September', 'Total']);
  // Source values and facts are kept; only the delayed column, gaps and totals move.
  assert.deepEqual(column(object, 'Committed plan'), column(base, 'Committed plan'));
  assert.deepEqual(object.rows.map((row) => row.sources), base.rows.map((row) => row.sources));
  assert.deepEqual(object.notes, base.notes);
  assert.ok(object.notes.includes('These are scenarios, not bookings.'));
  assert.ok(object.notes.includes('Ops owns the revised start. The decision is still pending.'));
  assert.deepEqual(column(object, 'Slipped start'), ['0', '0', '0', '0']);
  assert.equal(object.rows.at(-1).cells[3], '27000');
  // Only the supplied months are reported; the unprovided month is acknowledged.
  assert.match(revised.reply, /27000/);
  assert.match(revised.reply, /October is outside the supplied months, so no figure is given for it\./);
  assert.doesNotMatch(revised.reply, /starts (?:in|on)\b/i);
});

test('anything mixed with the delay stays on the ordinary path', () => {
  const base = laterBase();
  const deliver = (prompt, sources = []) => revisePeriodShift(base, {prompt, sources});
  assert.equal(deliver('Move the start one more month and add a percentage column.'), null);
  assert.equal(deliver('Move the start one more month and show October at 15000.'), null);
  assert.equal(deliver('Rename Slipped start to Revised start and move it one more month.'), null);
  assert.equal(deliver('Explain why the gap grows if the start slips one more month.'), null);
  assert.equal(deliver('Move the proposed start by one more month.', [{id: 'newdoc', title: 'New plan', text: 'July 0' }]), null);
  assert.equal(deliver('Move the start five months later.'), null);
  // A request with no stated delay is not a revision of the assumption.
  assert.equal(deliver('Keep this view.'), null);
  // Custom mode is a hand-entered column and is never overwritten by an assumption.
  const custom = structuredClone(base);
  custom.periodShift.mode = 'custom';
  assert.equal(revisePeriodShift(custom, {prompt: 'Move the start one more month.', sources: []}), null);
});

test('the route applies the revision without the model', async () => {
  const {createServer} = await import('node:http');
  const {requestListener} = await import('./live.mjs');
  const state = {
    ready: {rank: 'http://127.0.0.1:1', answer: 'http://127.0.0.1:1'},
    get authority() { return '127.0.0.1:' + server.address().port; },
    error: null,
    call: {
      async rerank() { throw new Error('the model must not be called'); },
      async complete() { throw new Error('the model must not be called'); }
    }
  };
  const server = createServer(requestListener(state));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const post = async (body) => {
      const response = await fetch(origin + '/api/work', {
        method: 'POST',
        headers: {Origin: origin, 'Content-Type': 'application/json'},
        body: JSON.stringify(body)
      });
      const events = (await response.text()).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
      return {status: response.status, answer: events.find((event) => event.type === 'answer'), error: events.find((event) => event.type === 'error')};
    };

    const first = await post({prompt: LATER_REQUEST, sources: [{id: 'later', title: 'R-42 plan', text: LATER_PACKET}]});
    assert.equal(first.status, 200);
    assert.equal(first.error, undefined);
    assert.equal(first.answer.object.periodShift.offset, 1);
    assert.equal(first.answer.object.rows.at(-1).cells[3], '18000');

    const second = await post({
      prompt: 'Move the proposed start by one more month than the slipped case and show the October figure if it goes past the three months.',
      previous: first.answer.object
    });
    assert.equal(second.status, 200);
    assert.equal(second.error, undefined);
    assert.equal(second.answer.object.periodShift.offset, 2);
    assert.deepEqual(second.answer.object.rows.map((row) => row.cells[0]), ['July', 'August', 'September', 'Total']);
    assert.equal(second.answer.object.rows.at(-1).cells[3], '27000');
    assert.ok(second.answer.object.notes.includes('These are scenarios, not bookings.'));
    assert.match(second.answer.text, /October is outside the supplied months/);
    assert.deepEqual(second.answer.citations, ['later']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the same figures in an attachment and the prompt are one reading, not a third series', () => {
  const sheet = [
    'Signed plan, expected new-bookings capacity, USD by month: January 0; February 20000; March 40000.',
    'Delayed start, expected new-bookings capacity, USD by month: January 0; February 0; March 20000.'
  ].join('\n');
  const prompt = 'Compare rep R-42 signed plan productive capacity against the delayed start, by month, with the total gap. Signed plan productive capacity: January 0, February 20000, March 40000. Delayed start: January 0, February 0, March 20000.';
  const result = composePeriodShift({
    material: [{id: 'sheet', title: 'Capacity sheet', text: sheet}, {id: 'message', title: 'Your request', text: prompt}],
    prompt
  });
  assert.ok(result, 'a repeated profile must not hide the comparison');
  assert.equal(result.object.periodShift.offset, 1);
  assert.deepEqual(result.object.fields, ['Month', 'Signed plan', 'Delayed start', 'Gap']);
  assert.deepEqual(result.object.rows.map((row) => row.cells), [
    ['January', '0', '0', '0'],
    ['February', '20000', '0', '20000'],
    ['March', '40000', '20000', '20000'],
    ['Total', '60000', '20000', '40000']
  ]);
  assert.deepEqual(result.citations, ['sheet']);
});

test('a repeated profile is only merged when months, values, unit and role agree', () => {
  const ask = 'Compare by month and give the gap.';
  // Opposing role labels on the same figures: not one reading, and no provenance for a delay.
  assert.equal(composePeriodShift({
    material: only('Signed plan: January 0, February 20000, March 40000. Delayed start: January 0, February 0, March 20000. Delayed start: January 0, February 20000, March 40000.'),
    prompt: ask
  }), null);
  // The same numbers in two currencies are two readings, so the pair stays ambiguous.
  assert.equal(composePeriodShift({
    material: only('Signed plan: January 0, February 20000, March 40000. Committed plan: January $0, February $20000, March $40000. Delayed start: January 0, February 0, March 20000.'),
    prompt: ask
  }), null);
  // Two distinct plan-labelled scenarios are not a plan and a delay, even when the
  // figures happen to line up.
  assert.equal(composePeriodShift({
    material: only('Signed plan: January 0, February 20000, March 40000. Planned capacity: January 0, February 0, March 20000.'),
    prompt: ask
  }), null);
  // A neutral label may merge with a directional one: the directional side wins.
  const merged = composePeriodShift({
    material: only('Original: January 0, February 20000, March 40000. Delayed start: January 0, February 0, March 20000. Signed plan: January 0, February 20000, March 40000.'),
    prompt: ask
  });
  assert.ok(merged);
  assert.equal(merged.object.periodShift.planField, 'Original');
  assert.equal(merged.object.periodShift.offset, 1);
});

test('notes never claim the start-date switch drives hand-entered custom values', () => {
  const object = request().object;
  const switchClaim = /start date moves|months-later|follows the plan|moves the delayed/i;
  assert.doesNotMatch(object.notes.join(' '), switchClaim);
  assert.match(object.notes.join(' '), /plan minus the delayed column for the same month/);

  const custom = structuredClone(object);
  custom.periodShift.mode = 'custom';
  custom.rows[1].cells[2] = '$4,000';
  const computed = recalculate(custom);
  // The notes are what the export carries: the supplied facts stay, the claim does not.
  assert.doesNotMatch(computed.notes.join(' '), switchClaim);
  assert.doesNotMatch(JSON.stringify(computed), /start date moves|the delayed column follows/i);
  assert.ok(computed.notes.includes('Capacity = expected new-bookings capacity, not actual bookings.'));
  assert.ok(computed.notes.includes('HR has not committed the revised start.'));
  assert.match(readPeriodShift(computed).reason, /entered by hand/);
  // Applying an offset keeps the same notes.
  const shifted = applyPeriodShift(object, 2);
  assert.deepEqual(shifted.notes, object.notes);
  assert.doesNotMatch(shifted.notes.join(' '), switchClaim);
});

// The capacity-review figures: monthly incremental capacity dollars, signed against
// delayed. The delayed column is the plan one month later, which is what makes a
// months-later control legitimate — and what lets it be undone.
const CAPACITY = [
  'Capacity comparison, monthly incremental capacity in USD. Compare signed against delayed by month, with the gap and the total.',
  'Signed plan: January 10000, February 30000, March 50000.',
  'Delayed start: January 0, February 10000, March 30000.'
].join('\n');
const capacity = () => composePeriodShift({material: only(CAPACITY), prompt: CAPACITY});

test('the capacity-review figures: exact months, exact total, cumulative as the last row', () => {
  const result = capacity();
  assert.ok(result, 'the capacity request should compose');
  const object = result.object;
  assert.deepEqual(object.rows.map((row) => row.cells), [
    ['January', '10000', '0', '10000'],
    ['February', '30000', '10000', '20000'],
    ['March', '50000', '30000', '20000'],
    ['Total', '90000', '40000', '50000']
  ]);
  // The supplied delayed column is the proved baseline, not a counterfactual.
  const info = readPeriodShift(object);
  assert.equal(info.observedOffset, 1);
  assert.equal(info.restorable, true);
  assert.equal(periodShiftOptionLabel(object, 1), 'As supplied — 1 month after the plan');
  assert.equal(periodShiftOptionLabel(object, 0), 'Calculated — no delay');
});

test('moving the control away and back restores the supplied figures exactly', () => {
  const object = capacity().object;
  const supplied = structuredClone(object.rows);

  const noDelay = applyPeriodShift(object, 0);
  assert.deepEqual(column(noDelay, 'Delayed start'), ['10000', '30000', '50000', '90000']);
  assert.deepEqual(column(noDelay, 'Gap'), ['0', '0', '0', '0']);

  const restored = applyPeriodShift(noDelay, readPeriodShift(object).observedOffset);
  assert.deepEqual(restored.rows, supplied);
  // The baseline survives the round trip, so it can be restored again.
  assert.deepEqual(applyPeriodShift(applyPeriodShift(restored, 2), 1).rows, supplied);
});

test('a delayed column that no whole-month shift reproduces offers no control', () => {
  const fields = ['Month', 'Plan', 'Delayed', 'Gap'];
  const object = {
    title: 'Hand-shaped comparison',
    kind: 'Period comparison',
    fields,
    rows: [
      {cells: ['January', '10', '5', ''], sources: ['s']},
      {cells: ['February', '20', '15', ''], sources: ['s']}
    ],
    periodShift: {mode: 'linked', periodField: 'Month', planField: 'Plan', scenarioField: 'Delayed', offset: 1}
  };
  const info = readPeriodShift(object);
  assert.equal(info.hasShift, true);
  assert.equal(info.linked, false);
  assert.match(info.reason, /no months-later control is offered/);
  assert.deepEqual(getPeriodShiftOptions(object), []);
  assert.throws(() => applyPeriodShift(object, 0), (error) => error.code === 'OBSERVED_BASELINE_UNPROVEN');
});

test('an object saved before the baseline was recorded is gated on the same proof', () => {
  const fields = ['Month', 'Plan', 'Delayed'];
  const fitting = {
    fields,
    rows: [
      {cells: ['January', '10', '0'], sources: ['s']},
      {cells: ['February', '20', '10'], sources: ['s']}
    ],
    periodShift: {mode: 'linked', periodField: 'Month', planField: 'Plan', scenarioField: 'Delayed', offset: 1}
  };
  assert.equal(readPeriodShift(fitting).observedOffset, 1);
  assert.deepEqual(getPeriodShiftOptions(fitting), [0, 1, 2]);
  // Two offsets that both fit leave the start ambiguous, so nothing is offered.
  const ambiguous = structuredClone(fitting);
  ambiguous.rows = [
    {cells: ['January', '0', '0'], sources: ['s']},
    {cells: ['February', '0', '0'], sources: ['s']}
  ];
  assert.equal(readPeriodShift(ambiguous).linked, false);
  assert.deepEqual(getPeriodShiftOptions(ambiguous), []);
});

test('a delay-only revision keeps the supplied baseline restorable', () => {
  const object = capacity().object;
  const revised = revisePeriodShift(object, {prompt: 'Move the start one more month later.'});
  assert.ok(revised, 'the delay-only revision should apply');
  assert.equal(readPeriodShift(revised.object).offset, 2);
  assert.deepEqual(applyPeriodShift(revised.object, 1).rows, object.rows);
});

// Re-importing an export must land on the same figures: the export carries the gap and
// the total row, which this module writes itself, so reading them back must not add a
// third profile or a fourth month.
test('a pasted export with a gap column and a total row round-trips to the same figures', () => {
  const first = capacity().object;
  const csv = ['Month,Signed plan,Delayed start,Gap', ...first.rows.map((row) => row.cells.join(','))].join('\n');
  const again = composePeriodShift({material: only(csv), prompt: 'Compare signed plan against delayed start by month, with the gap and the total.'});

  assert.ok(again, 'the export should read back');
  assert.deepEqual(again.object.fields, ['Month', 'Signed plan', 'Delayed start', 'Gap']);
  assert.deepEqual(again.object.rows.map((row) => row.cells), first.rows.map((row) => row.cells));
  // The control reads the same proved baseline, and sitting on it changes nothing.
  assert.equal(readPeriodShift(again.object).observedOffset, 1);
  assert.deepEqual(applyPeriodShift(again.object, 1).rows, again.object.rows);
});

test('a pasted export with running columns keeps the two monthly profiles', () => {
  const csv = [
    'Month,Signed plan,Delayed start,Gap,Signed to date,Delayed to date,Gap to date',
    'January,10000,0,10000,10000,0,10000',
    'February,30000,10000,20000,40000,10000,30000',
    'March,50000,30000,20000,90000,40000,50000',
    'Total,90000,40000,50000,90000,40000,50000'
  ].join('\n');
  const again = composePeriodShift({material: only(csv), prompt: 'Compare signed plan against delayed start by month, with the gap and the total.'});

  assert.ok(again, 'the export should read back');
  assert.deepEqual(again.object.fields, ['Month', 'Signed plan', 'Delayed start', 'Gap']);
  assert.deepEqual(again.object.rows.map((row) => row.cells), [
    ['January', '10000', '0', '10000'],
    ['February', '30000', '10000', '20000'],
    ['March', '50000', '30000', '20000'],
    ['Total', '90000', '40000', '50000']
  ]);
});

// The fourth-release request: the operator asks for a monthly *and* cumulative view of a
// pasted CSV. Both live in one object, the supplied monthly figures stay visible, and the
// totals are the monthly sums with each running column ending at its last row.
const RELEASE_PROMPT = 'Make an editable monthly and cumulative capacity comparison in dollars from January to March. Show the signed and delayed totals and gap. Keep the monthly input amounts visible.';
const RELEASE_CSV = [
  'Month,Signed capacity USD,Delayed capacity USD',
  'January,10000,0',
  'February,30000,10000',
  'March,50000,30000'
].join('\n');
const release = () => composePeriodShift({material: only(RELEASE_CSV), prompt: RELEASE_PROMPT});

test('the release request: monthly inputs and running columns in one object', () => {
  const result = release();
  assert.ok(result, 'the release request should compose');
  const object = result.object;
  assert.deepEqual(object.fields, [
    'Month', 'Signed capacity USD', 'Delayed capacity USD', 'Gap',
    'Signed capacity USD to date', 'Delayed capacity USD to date'
  ]);
  assert.deepEqual(object.rows.map((row) => row.cells), [
    ['January', '10000', '0', '10000', '10000', '0'],
    ['February', '30000', '10000', '20000', '40000', '10000'],
    ['March', '50000', '30000', '20000', '90000', '40000'],
    ['Total', '90000', '40000', '50000', '90000', '40000']
  ]);
  // The monthly inputs are the values the operator supplied, and are still editable.
  assert.deepEqual(column(object, 'Signed capacity USD').slice(0, 3), ['10000', '30000', '50000']);
  const sourced = object.columns.find((entry) => entry.field === 'Month');
  assert.equal(sourced.kind, 'sourced');
  // The running columns are calculated, and the table view shows them.
  const running = object.columns.filter((entry) => /to date$/i.test(entry.field));
  assert.deepEqual(running.map((entry) => entry.kind), ['derived', 'derived']);
  assert.ok(object.blocks[0].fields.includes('Signed capacity USD to date'));
  assert.ok(object.notes.some((note) => /repeat the monthly figures/.test(note)));
});

test('the same request without the cumulative ask keeps the four columns', () => {
  const plain = 'Make an editable capacity comparison in dollars from January to March. Show the signed and delayed totals and gap. Keep the monthly input amounts visible.';
  const result = composePeriodShift({material: only(RELEASE_CSV), prompt: plain});
  assert.deepEqual(result.object.fields, ['Month', 'Signed capacity USD', 'Delayed capacity USD', 'Gap']);
  assert.deepEqual(result.object.rows.at(-1).cells, ['Total', '90000', '40000', '50000']);
});

test('a delay change moves the running columns with the monthly ones', () => {
  const object = release().object;
  const noDelay = applyPeriodShift(object, 0);
  assert.deepEqual(column(noDelay, 'Delayed capacity USD to date'),
    ['10000', '40000', '90000', '90000']);
  const restored = applyPeriodShift(noDelay, 1);
  assert.deepEqual(restored.rows, object.rows);
});

test('a revision of the release object keeps its running columns', () => {
  const object = release().object;
  const revised = revisePeriodShift(object, {prompt: 'Move the start one more month later.'});
  assert.ok(revised, 'the delay-only revision should apply');
  assert.deepEqual(revised.object.fields, object.fields);
  assert.deepEqual(column(revised.object, 'Delayed capacity USD to date'),
    ['0', '0', '10000', '10000']);
});

test('the CSV pasted after the request is read the same way as an attachment', () => {
  // Normal entry: the operator types the request and pastes the rows into the same box.
  const pasted = RELEASE_PROMPT + '\n\n' + RELEASE_CSV;
  const result = composePeriodShift({material: only(pasted), prompt: pasted});
  assert.ok(result, 'the pasted request should compose deterministically');
  assert.deepEqual(result.object.fields, release().object.fields);
  assert.deepEqual(result.object.rows, release().object.rows);
  assert.equal(readPeriodShift(result.object).observedOffset, 1);
});
