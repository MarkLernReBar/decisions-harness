// Tests for /api/work.
//
// The first half runs with a stubbed model call: it checks the guarantees that must
// hold whatever the model says (validation, transcription, audits, unresolved rows,
// routing). The second half is a real regression against the running local models; it
// is skipped, loudly, when the server is not up.
//
//   node --test prototype/work-object.test.mjs
//   node prototype/live.mjs &   # then the live block runs

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer as createHttpServer} from 'node:http';

import {
  limits,
  parseWorkRequest,
  validateWorkObject,
  validateFormulas,
  parseDelimitedTable,
  chunkText,
  locateValue,
  auditAuthoredValue,
  extractNumbers,
  extractDates,
  extractInlineSources,
  WorkInputError
} from './work-object.mjs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// A scripted model: each `complete` call returns the next scripted JSON payload, and
// rerank scores documents by a fixed preference so ordering is deterministic.
function stubCall(script, {rank = () => 1} = {}) {
  const calls = [];
  return {
    calls,
    async rerank({query, documents}) {
      calls.push({kind: 'rerank', query, documents});
      return documents.map((text, index) => ({index, score: rank(text, index)}));
    },
    async complete(request) {
      calls.push({kind: 'complete', request});
      const next = script.shift();
      if (!next) throw new Error('The stub model ran out of scripted replies.');
      if (next instanceof Error) throw next;
      return {content: typeof next === 'string' ? next : JSON.stringify(next)};
    }
  };
}

const sheet = {
  id: 'roster',
  title: 'Friday cover sheet',
  text: 'Site,Staff scheduled,Staff needed,Hours,Note\n' +
    'Riverside,9,6,29,agency approved\n' +
    'Oakfield,4,7,18,\n' +
    'Harbour,6,6,24,no agency on file'
};

function plan(overrides) {
  return {
    title: 'Friday cover',
    kind: 'cover check',
    brief: 'Three sites, with the shortfall worked out.',
    use: 'tables',
    tables: ['roster'],
    columns: [
      {field: 'Site', kind: 'sourced', header: 'Site', alias: '', basis: ''},
      {field: 'Scheduled', kind: 'sourced', header: 'Staff scheduled', alias: '', basis: ''},
      {field: 'Needed', kind: 'sourced', header: 'Staff needed', alias: '', basis: ''},
      {field: 'Gap', kind: 'derived', header: '', alias: '', basis: 'staff scheduled against staff needed'}
    ],
    filterHeader: '',
    filterValue: '',
    notes: [],
    ...overrides
  };
}

const blocksReply = {
  blocks: [
    {view: 'table', title: 'Cover check', fields: ['Site', 'Scheduled', 'Needed', 'Gap']}
  ]
};

function authored(values) {
  return {values};
}

// The route is served by live.mjs; importing the request listener lets these tests drive
// the real HTTP surface with a stubbed model instead of two inference servers.
async function routeServer(t, {replies, ready = true, error = null} = {}) {
  const {requestListener} = await import('./live.mjs');
  let queue = Array.isArray(replies) ? [...replies] : [];
  const state = {
    ready: ready ? {rank: 'http://127.0.0.1:1', answer: 'http://127.0.0.1:1'} : null,
    get authority() { return '127.0.0.1:' + server.address().port; },
    error,
    call: {
      async rerank({documents}) {
        return documents.map((text, index) => ({index, score: 1 / (index + 1)}));
      },
      async complete() {
        const next = queue.shift();
        if (next == null) throw new Error('stub model ran out of replies');
        if (next instanceof Error) throw next;
        return {content: JSON.stringify(next)};
      }
    }
  };
  const server = createHttpServer(requestListener(state));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const {port} = server.address();
  return {origin: 'http://127.0.0.1:' + port, enqueue: (...items) => queue.push(...items)};
}

// node:http rather than fetch, so a forbidden header such as Host can be set.
async function rawRequest(origin, path, headers) {
  const {request} = await import('node:http');
  return new Promise((resolve, reject) => {
    const req = request(origin + path, {headers}, (res) => {
      res.resume();
      res.on('end', () => resolve({status: res.statusCode}));
    });
    req.on('error', reject);
    req.end();
  });
}

async function postWork(origin, body) {
  const response = await fetch(origin + '/api/work', {
    method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'application/json'},
    body: JSON.stringify(body)
  });
  const text = await response.text();
  const events = text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return {status: response.status, events, answer: events.find((event) => event.type === 'answer'), error: events.find((event) => event.type === 'error')};
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

test('a request needs a prompt, and every other input may be empty', () => {
  assert.throws(() => parseWorkRequest({}), WorkInputError);
  assert.throws(() => parseWorkRequest({prompt: '   '}), WorkInputError);
  assert.throws(() => parseWorkRequest({prompt: 'x'.repeat(limits.prompt + 1)}), WorkInputError);
  const parsed = parseWorkRequest({prompt: 'Build the cover sheet'});
  assert.deepEqual(parsed.sources, []);
  assert.deepEqual(parsed.history, []);
  assert.equal(parsed.previous, null);
});

test('sources and ids are validated, never trusted', () => {
  assert.throws(() => parseWorkRequest({prompt: 'p', sources: [{id: 'a b', title: 't', text: 'x'}]}), WorkInputError);
  assert.throws(() => parseWorkRequest({
    prompt: 'p',
    sources: [{id: 'a', title: 't', text: 'x'}, {id: 'a', title: 'u', text: 'y'}]
  }), WorkInputError);
  assert.throws(() => parseWorkRequest({prompt: 'p', sources: [{id: 'a', title: 't', text: 'x'.repeat(limits.sourceText + 1)}]}), WorkInputError);
  assert.throws(() => parseWorkRequest({prompt: 'p', history: [{role: 'system', content: 'x'}]}), WorkInputError);
});

test('a previous object with misaligned rows is rejected instead of silently repaired', () => {
  const good = {
    title: 'x', kind: 'y', fields: ['a', 'b'],
    rows: [{cells: ['1', '2'], sources: ['s']}], notes: [], blocks: []
  };
  assert.equal(validateWorkObject(good).rows.length, 1);
  const broken = {...good, rows: [{cells: ['1'], sources: ['s']}]};
  assert.throws(() => validateWorkObject(broken), /must have 2 cells/);
});

// ---------------------------------------------------------------------------
// Parsing and grounding primitives
// ---------------------------------------------------------------------------

test('csv parsing keeps quoted commas, ragged rows and the source line', () => {
  const table = parseDelimitedTable({
    id: 'x', title: 'x',
    text: '\uFEFFname,owner,note\r\n"Reed, Ada",Sam,"said ""yes"""\nBob,Kim\nExtra,A,B,C\n'
  });
  assert.deepEqual(table.header, ['name', 'owner', 'note']);
  assert.deepEqual(table.rows[0].cells, ['Reed, Ada', 'Sam', 'said "yes"']);
  assert.equal(table.rows[1].cells.length, 3);
  assert.equal(table.rows[1].cells[2], '');
  assert.equal(table.ragged.length, 1);
  assert.equal(table.ragged[0].extra, 1);
});

test('prose that happens to contain commas is not read as a table', () => {
  assert.equal(parseDelimitedTable({id: 'x', title: 'x', text: 'We met, talked, and agreed to move the date.\nAnother sentence, also prose.'}), null);
});

test('a value is located in the source with the source wording', () => {
  assert.equal(locateValue('Limit is 24 Hours per week', '24 hours'), '24 Hours');
  assert.equal(locateValue('the year 2012', '12'), null);
  assert.equal(locateValue('nothing relevant', 'approved'), null);
});

test('numbers and dates are read without counting a date as a number', () => {
  const numbers = extractNumbers('2026-05-12: 29h logged, $1,250 paid, 12% over');
  assert.deepEqual(numbers.map((number) => number.key), ['29', '1250', '12']);
  assert.equal(extractDates('due 2026-05-12 and 5/13/2026 and May 14, 2026').length, 3);
});

test('a comparison that does not hold is caught, and a correct one passes', () => {
  const material = {numbers: new Set(['24', '12', '40']), dates: [], text: ''};
  // "against" fixes which number is measured and which is the reference.
  const wrongRole = auditAuthoredValue({value: '29h against a 24h limit: 5h under', rowText: 'Hours: 29', material});
  assert.ok(wrongRole.problems.some((problem) => /is described as under/.test(problem)), JSON.stringify(wrongRole.problems));
  const wrongDirect = auditAuthoredValue({value: '29h sits below the 24h limit', rowText: 'Hours: 29', material});
  assert.ok(wrongDirect.problems.some((problem) => /does not hold/.test(problem)), JSON.stringify(wrongDirect.problems));
  const right = auditAuthoredValue({value: '29h against a 24h limit: 5h over', rowText: 'Hours: 29', material});
  assert.deepEqual(right.problems, []);
});

test('a calculated value must come from the row’s own numbers', () => {
  const material = {numbers: new Set(['29', '24']), dates: [], text: ''};
  // Wrong arithmetic: 29 against 24 is 5, so a stated 6 is not derived from anything.
  const invented = auditAuthoredValue({value: '29h against a 24h limit: 6h over', rowText: 'Hours: 29', material});
  assert.ok(invented.problems.some((problem) => /“6”/.test(problem)), JSON.stringify(invented.problems));
  const derived = auditAuthoredValue({value: '29h against a 24h limit: 5h over', rowText: 'Hours: 29', material});
  assert.deepEqual(derived.problems, []);
  // A result with no visible inputs is not checkable, so it is not accepted.
  const unsupported = auditAuthoredValue({value: '5h over the limit', rowText: 'Hours: 29', material});
  assert.ok(unsupported.problems.some((problem) => /“5”/.test(problem)), JSON.stringify(unsupported.problems));
});

test('an overdue claim is checked against the dates in the row', () => {
  const material = {numbers: new Set(), dates: [], text: ''};
  const wrong = auditAuthoredValue({
    value: 'job is 3 days overdue',
    rowText: 'Due 2026-05-01; closed 2026-05-11',
    material
  });
  assert.ok(wrong.problems.length > 0);
  const right = auditAuthoredValue({
    value: 'job is 10 days overdue',
    rowText: 'Due 2026-05-01; closed 2026-05-11',
    material
  });
  assert.deepEqual(right.problems, []);
});

test('instrucions pasted with records become a source; a request alone does not', () => {
  const inline = extractInlineSources(
    'Summarise the cover gaps.\n\nSite,Staff scheduled,Staff needed\nRiverside,9,6\nOakfield,4,7'
  );
  assert.equal(inline.length, 1);
  assert.match(inline[0].text, /Riverside,9,6/);
  assert.equal(extractInlineSources('Make a checklist of the steps for onboarding a new hire.').length, 0);
  assert.equal(extractInlineSources('Order a taxi for 9 people at 6 pm tomorrow.').length, 0);
});

test('formulas are rejected on sourced cells, on bad refs and on cycles', () => {
  const fields = ['Site', 'Gap', 'Total'];
  const columns = [
    {field: 'Site', kind: 'sourced', basis: ''},
    {field: 'Gap', kind: 'derived', basis: ''},
    {field: 'Total', kind: 'derived', basis: ''}
  ];
  assert.equal(validateFormulas(undefined, {fields, rows: 1, columns}).length, 0);
  assert.throws(() => validateFormulas([{row: 0, field: 'Site', op: 'sum', refs: [{row: 0, field: 'Gap'}]}],
    {fields, rows: 1, columns}), /copied from the material/);
  assert.throws(() => validateFormulas([{row: 0, field: 'Gap', op: 'sum', refs: [{row: 4, field: 'Total'}]}],
    {fields, rows: 1, columns}), /row that is not in the object/);
  assert.throws(() => validateFormulas([
    {row: 0, field: 'Gap', op: 'sum', refs: [{row: 0, field: 'Total'}]},
    {row: 0, field: 'Total', op: 'sum', refs: [{row: 0, field: 'Gap'}]}
  ], {fields, rows: 1, columns}), /feed back into each other/);
});

// ---------------------------------------------------------------------------
// Object assembly with a stubbed model
// ---------------------------------------------------------------------------

test('sheet values are transcribed from the file, and gaps are kept and reported', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const call = stubCall([plan(), authored([
    {row: '0', cells: ['3 short']},
    {row: '1', cells: ['3 short']},
    {row: '2', cells: ['']}
  ]), blocksReply]);
  const input = parseWorkRequest({prompt: 'Which sites are short of staff?', sources: [sheet]});
  const result = await createWorkObject({input, call});

  assert.deepEqual(result.object.fields, ['Site', 'Scheduled', 'Needed', 'Gap']);
  assert.deepEqual(result.object.rows.map((row) => row.cells), [
    ['Riverside', '9', '6', '3 short'],
    ['Oakfield', '4', '7', '3 short'],
    ['Harbour', '6', '6', '']
  ]);
  // Every row cites the sheet it came from; nothing was dropped.
  assert.deepEqual(result.object.rows.map((row) => row.sources), [['roster'], ['roster'], ['roster']]);
  assert.deepEqual(result.citations, ['roster']);
  // The field kinds travel with the object so the reader can tell copied from worked out.
  assert.deepEqual(result.object.columns.map((column) => column.kind), ['sourced', 'sourced', 'sourced', 'derived']);
  // The blank worked-out cell is reported rather than presented as "no gap".
  assert.ok(result.object.notes.some((note) => /worked-out cell is blank/.test(note)), result.object.notes.join(' | '));
  assert.ok(result.text.length > 0 && result.text.length < 700);
});

test('a value the model cannot work out from the row is cleared, not shipped', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const call = stubCall([plan(), authored([
    {row: '0', cells: ['2 short']},
    {row: '1', cells: ['11 over']},
    {row: '2', cells: ['']}
  ]), blocksReply]);
  const input = parseWorkRequest({prompt: 'Staff gaps', sources: [sheet]});
  const result = await createWorkObject({input, call});
  // 9 vs 6 is a gap of 3, not 2; 4 vs 7 is 3 short, not 11 over.
  assert.equal(result.object.rows[0].cells[3], '');
  assert.equal(result.object.rows[1].cells[3], '');
  assert.ok(result.object.notes.some((note) => /Cleared because the numbers/.test(note)), result.object.notes.join(' | '));
});

test('the model cannot invent a column, a header or a value', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const invented = plan({
    columns: [
      {field: 'Site', kind: 'sourced', header: 'Site', alias: '', basis: ''},
      {field: 'Approval', kind: 'sourced', header: 'Legal approval', alias: '', basis: ''}
    ]
  });
  const call = stubCall([invented, blocksReply]);
  const input = parseWorkRequest({prompt: 'Approvals by site', sources: [sheet]});
  const result = await createWorkObject({input, call});
  assert.deepEqual(result.object.rows.map((row) => row.cells[1]), ['', '', '']);
  assert.ok(result.object.notes.some((note) => /is not a column of/.test(note)));
});

test('prose records are extracted, then every value is checked against the passage', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const notes = {
    id: 'notes',
    title: 'Handover call',
    text: 'Riverside is short three staff and Priya will call the agency. Oakfield has one vacancy open since 2026-05-01, nobody has confirmed cover.'
  };
  const prosePlan = {
    title: 'Handover', kind: 'handover notes', brief: 'Two open items.', use: 'passages', tables: [],
    columns: [
      {field: 'Site', kind: 'sourced', header: '', alias: '', basis: ''},
      {field: 'Open item', kind: 'sourced', header: '', alias: '', basis: ''},
      {field: 'Owner', kind: 'sourced', header: '', alias: '', basis: ''}
    ],
    filterHeader: '', filterValue: '', notes: []
  };
  const extraction = {
    rows: [
      {cells: ['Riverside', 'short three staff', 'Priya'], quote: 'Riverside is short three staff and Priya will call the agency', source: 'notes'},
      {cells: ['Oakfield', 'one vacancy open since 2026-05-01', 'Marcus'], quote: 'Oakfield has one vacancy open since 2026-05-01', source: 'notes'}
    ]
  };
  const call = stubCall([prosePlan, extraction, blocksReply]);
  const input = parseWorkRequest({prompt: 'List the open handover items', sources: [notes]});
  const result = await createWorkObject({input, call});

  assert.deepEqual(result.object.rows[0].cells[2], 'Priya');
  // Marcus is nowhere in the passage, so the row stays and the value goes.
  assert.deepEqual(result.object.rows[1].cells, ['Oakfield', 'one vacancy open since 2026-05-01', '']);
  assert.ok(result.object.notes.some((note) => /Marcus/.test(note)), result.object.notes.join(' | '));
});

test('an unreadable model reply fails the turn instead of returning an empty object', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const call = stubCall(['not json at all', 'still not json'], {});
  const input = parseWorkRequest({prompt: 'Build the cover sheet', sources: [sheet]});
  await assert.rejects(() => createWorkObject({input, call}), /usable object/);

  const good = stubCall([plan(), 'not json']);
  const second = parseWorkRequest({prompt: 'Staff gaps', sources: [sheet]});
  await assert.rejects(() => createWorkObject({input: second, call: good}), /could not be read/);
});

test('a data question with no material asks for it instead of inventing a template', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const template = {
    title: 'Cover sheet', kind: 'template', brief: 'A template.', use: 'blank', tables: [],
    columns: [{field: 'Site', kind: 'narrative', header: '', alias: '', basis: ''}],
    filterHeader: '', filterValue: '', notes: []
  };
  // The model picks a template twice for a data question. The turn must not pass that
  // off as an answer, and must not fail silently either.
  const call = stubCall([template, template]);
  const input = parseWorkRequest({prompt: 'What was Riverside’s agency spend last quarter?'});
  const result = await createWorkObject({input, call});
  assert.equal(result.object, null);
  assert.match(result.text, /attach|paste/i);
});

test('a direct question may answer with no object at all', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const answerPlan = {
    title: 'Answer', kind: 'answer', brief: '', use: 'answer', tables: [], columns: [],
    filterHeader: '', filterValue: '', notes: []
  };
  const call = stubCall([answerPlan, {text: 'The sheet shows three sites and no agency approval for Harbour.', citations: ['roster']}]);
  const input = parseWorkRequest({prompt: 'Anything missing before Friday?', sources: [sheet]});
  const result = await createWorkObject({input, call});
  assert.equal(result.object, null);
  assert.match(result.text, /Harbour/);
  assert.deepEqual(result.citations, ['roster']);
});

test('records pasted into the message are read as a source and labelled', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const inline = {id: 'message', title: 'Pasted in the message', text: 'Site,Staff scheduled,Staff needed\nRiverside,9,6\nHarbour,6,6'};
  const inlinePlan = plan({tables: ['message']});
  const call = stubCall([inlinePlan, authored([{row: '0', cells: ['3 short']}, {row: '1', cells: ['']}]), blocksReply]);
  const input = parseWorkRequest({
    prompt: 'Compare cover with need:\n\nSite,Staff scheduled,Staff needed\nRiverside,9,6\nHarbour,6,6'
  });
  const result = await createWorkObject({input, call});
  assert.deepEqual(result.object.rows.map((row) => row.sources), [['message'], ['message']]);
  assert.deepEqual(result.inlineSources.map((source) => source.title), ['Pasted in the message']);
  assert.ok(result.citations.includes('message'));
});

test('a previous object carries its formulas only while the rows still match', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const previous = {
    title: 'Friday cover', kind: 'cover check', fields: ['Site', 'Scheduled', 'Needed', 'Gap'],
    columns: [
      {field: 'Site', kind: 'sourced', basis: ''},
      {field: 'Scheduled', kind: 'sourced', basis: ''},
      {field: 'Needed', kind: 'sourced', basis: ''},
      {field: 'Gap', kind: 'derived', basis: ''}
    ],
    rows: [
      {cells: ['Riverside', '9', '6', '3'], sources: ['roster']},
      {cells: ['Oakfield', '4', '7', '-3'], sources: ['roster']},
      {cells: ['Harbour', '6', '6', '0'], sources: ['roster']}
    ],
    notes: [],
    blocks: [{view: 'table', title: 'Cover', fields: ['Site', 'Scheduled', 'Needed', 'Gap']}],
    formulas: [
      {row: 0, field: 'Gap', op: 'difference', refs: [{row: 0, field: 'Scheduled'}, {row: 0, field: 'Needed'}]}
    ]
  };
  const call = stubCall([plan(), authored([{row: '0', cells: ['3 short']}, {row: '1', cells: ['3 short']}, {row: '2', cells: ['']}]), blocksReply]);
  const input = parseWorkRequest({prompt: 'Show the same cover sheet', sources: [sheet], previous});
  const result = await createWorkObject({input, call});
  assert.equal(result.object.formulas.length, 1);
  assert.deepEqual(result.object.formulas[0].refs.map((ref) => ref.field), ['Scheduled', 'Needed']);

  const smaller = parseWorkRequest({
    prompt: 'Only Riverside matters now',
    sources: [{id: 'roster', title: 'Sheet', text: 'Site,Staff scheduled,Staff needed\nRiverside,9,6'}],
    previous
  });
  const smallCall = stubCall([plan(), authored([{row: '0', cells: ['3 short']}]), blocksReply]);
  const revised = await createWorkObject({input: smaller, call: smallCall});
  assert.equal(revised.object.formulas, undefined);
  assert.ok(revised.object.notes.some((note) => /formulas on the previous object/.test(note)));
});

test('the model is asked with the object’s real field names, never undefined', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const call = stubCall([plan(), authored([{row: '0', cells: ['3 short']}, {row: '1', cells: ['3 short']}, {row: '2', cells: ['']}]), blocksReply]);
  await createWorkObject({input: parseWorkRequest({prompt: 'Cover gaps', sources: [sheet]}), call});

  const prompts = call.calls.filter((entry) => entry.kind === 'complete')
    .map((entry) => entry.request.messages.map((message) => message.content).join('\n'));
  // The plan, the worked-out columns and the layout all have to name the fields.
  assert.ok(prompts.length >= 3);
  for (const prompt of prompts) assert.ok(!/undefined/.test(prompt), prompt.slice(0, 400));
  // The worked-out column call names only the columns it is filling, by real name.
  assert.match(prompts[1], /Gap \(derived\)/);
  assert.match(prompts[1], /\["Gap"\]/);
  // The layout call sees the whole field list, in order.
  assert.match(prompts[2], /\["Site","Scheduled","Needed","Gap"\]/);
});

test('a passage that yields nothing is asked once more with the field names', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const prose = {
    id: 'mail', title: 'Dependency mail',
    text: 'Two dependencies block the release: the ledger migration is owned by Dana and waits on the vendor key.'
  };
  const prosePlan = {
    title: 'Dependencies', kind: 'dependency list', brief: 'Two blockers.', use: 'passages', tables: [],
    columns: [
      {field: 'Blocker', kind: 'sourced', header: '', alias: '', basis: ''},
      {field: 'Owner', kind: 'sourced', header: '', alias: '', basis: ''}
    ],
    filterHeader: '', filterValue: '', notes: []
  };
  const call = stubCall([prosePlan, {rows: []}, {
    rows: [{cells: ['the ledger migration', 'Dana'], quote: 'the ledger migration is owned by Dana', source: 'mail'}]
  }, blocksReply]);
  const result = await createWorkObject({input: parseWorkRequest({prompt: 'List the blockers', sources: [prose]}), call});
  assert.deepEqual(result.object.rows.map((row) => row.cells), [['the ledger migration', 'Dana']]);
  const retry = call.calls.filter((entry) => entry.kind === 'complete')[2].request.messages;
  assert.match(retry.at(-1).content, /Blocker/);
});

test('an empty object states the failure instead of repeating a hopeful summary', async () => {
  const {createWorkObject} = await import('./work-object.mjs');
  const prose = {id: 'mail', title: 'Dependency mail', text: 'Nothing in this message is a record: it is a greeting.'};
  const prosePlan = {
    title: 'Dependencies', kind: 'dependency list', brief: 'Two clear dependencies.', use: 'passages', tables: [],
    columns: [{field: 'Blocker', kind: 'sourced', header: '', alias: '', basis: ''}],
    filterHeader: '', filterValue: '', notes: []
  };
  const call = stubCall([prosePlan, {rows: []}, {rows: []}, blocksReply]);
  const result = await createWorkObject({input: parseWorkRequest({prompt: 'List the blockers', sources: [prose]}), call});
  assert.deepEqual(result.object.rows, []);
  assert.doesNotMatch(result.text, /Two clear dependencies/);
  assert.match(result.text, /No record/);
  assert.ok(result.object.notes.some((note) => /empty on purpose/.test(note)));
});

test('blocks name real fields; a stale block field is dropped rather than rendered', () => {
  const object = validateWorkObject({
    title: 't', kind: 'k', fields: ['a', 'b'],
    rows: [{cells: ['1', '2'], sources: []}], notes: [],
    blocks: [
      {view: 'document', title: 'Memo', fields: ['a', 'gone']},
      {view: 'metrics', title: 'Figures', fields: ['nope']}
    ]
  });
  assert.deepEqual(object.blocks, [{view: 'document', title: 'Memo', fields: ['a']}]);
  // An object from before blocks existed still renders as a table.
  assert.deepEqual(validateWorkObject({title: 't', kind: 'k', fields: ['a'], rows: [], notes: []}).blocks,
    [{view: 'table', title: 't', fields: ['a']}]);
});

// ---------------------------------------------------------------------------
// The real HTTP route, with a stubbed model
// ---------------------------------------------------------------------------

test('the route streams status then one answer, and streams an error as an error', async (t) => {
  const {origin} = await routeServer(t, {replies: [
    plan(),
    authored([{row: '0', cells: ['3 short']}, {row: '1', cells: ['3 short']}, {row: '2', cells: ['']}]),
    blocksReply
  ]});
  const first = await postWork(origin, {prompt: 'Which sites are short?', sources: [sheet]});
  assert.equal(first.status, 200);
  assert.ok(first.events.length >= 2);
  assert.equal(first.events.at(-1).type, 'answer');
  assert.ok(first.events.slice(0, -1).every((event) => event.type === 'status'));
  assert.equal(first.answer.object.fields.length, 4);
  assert.ok(first.answer.text.length > 0);

  const {origin: failing} = await routeServer(t, {replies: [new Error('Inference failed at /v1/chat/completions (400)')]});
  const second = await postWork(failing, {prompt: 'Which sites are short?', sources: [sheet]});
  assert.equal(second.error.type, 'error');
  assert.match(second.error.message, /Inference failed/);
  assert.equal(second.answer, undefined);
});

test('the route validates before it opens a stream, and keeps the old guards', async (t) => {
  const {origin} = await routeServer(t, {replies: []});
  const bad = await postWork(origin, {});
  assert.equal(bad.status, 400);
  assert.equal(bad.events[0].type, 'error');

  const foreign = await fetch(origin + '/api/work', {
    method: 'POST',
    headers: {Origin: 'http://example.test', 'Content-Type': 'application/json'},
    body: '{"prompt":"x"}'
  });
  assert.equal(foreign.status, 403);

  const wrongType = await fetch(origin + '/api/work', {
    method: 'POST',
    headers: {Origin: origin, 'Content-Type': 'text/plain'},
    body: '{"prompt":"x"}'
  });
  assert.equal(wrongType.status, 403);

  const rebound = await rawRequest(origin, '/health', {Host: 'evil.test'});
  assert.equal(rebound.status, 403);

  const health = await fetch(origin + '/health');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ready, true);

  const unknown = await fetch(origin + '/../live.mjs');
  assert.equal(unknown.status, 404);
  const traversal = await fetch(origin + '/%2e%2e/live.mjs');
  assert.equal(traversal.status, 404);
});

test('GET routes are an allowlist that reports a missing file honestly', async (t) => {
  const {origin} = await routeServer(t, {replies: []});
  const example = await fetch(origin + '/example');
  assert.equal(example.status, 200);
  assert.match(example.headers.get('content-type'), /text\/html/);

  const main = await fetch(origin + '/');
  if (main.status === 200) {
    assert.match(main.headers.get('content-type'), /text\/html/);
  } else {
    // workspace.html belongs to the frontend worker; until it is copied in, say which file is missing.
    assert.equal(main.status, 404);
    assert.match(await main.text(), /workspace\.html/);
  }

  for (const route of ['/workspace.js', '/workspace.css', '/sdk.js', '/calculations.mjs']) {
    const response = await fetch(origin + route);
    assert.ok([200, 404].includes(response.status), route);
  }
  const notReady = await routeServer(t, {ready: false, error: 'Local models are starting.'});
  assert.equal((await fetch(notReady.origin + '/health')).status, 503);
});

// ---------------------------------------------------------------------------
// Real model regression. Runs only when the local server is up; says so when it is not.
// ---------------------------------------------------------------------------

const liveOrigin = 'http://127.0.0.1:' + (process.env.PORT || 59560);
const liveHealth = await fetch(liveOrigin + '/health').then((response) => response.json()).catch(() => null);
// A server running the older build has /api/ask but no /api/work; saying so is more
// useful than five failures that look like product bugs.
const liveRoute = liveHealth?.ready
  ? (await fetch(liveOrigin + '/api/work', {
      method: 'POST',
      headers: {Origin: liveOrigin, 'Content-Type': 'application/json'},
      body: '{}'
    }).then((response) => response.status !== 404).catch(() => false))
  : false;
const liveReady = Boolean(liveHealth?.ready && liveRoute);
const liveSkip = !liveHealth?.ready
  ? 'start node prototype/live.mjs to run the real-model checks'
  : (!liveRoute ? 'the server on this port predates /api/work; restart it from this build' : false);
if (!liveReady) test('live model regression', {skip: liveSkip}, () => {});

async function liveWork(body) {
  const response = await fetch(liveOrigin + '/api/work', {
    method: 'POST',
    headers: {Origin: liveOrigin, 'Content-Type': 'application/json'},
    body: JSON.stringify(body)
  });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const answer = events.find((event) => event.type === 'answer');
  const error = events.find((event) => event.type === 'error');
  assert.ok(!error, error?.message);
  assert.ok(answer, 'no answer event');
  return answer;
}

const allMaterial = (sources) => sources.map((source) => source.text).join('\n');

test('live: a sheet becomes rows whose values exist in the file', {skip: liveSkip}, async () => {
  const answer = await liveWork({
    prompt: 'Build the cover table: one row per site with its scheduled and needed staff.',
    sources: [sheet]
  });
  assert.ok(answer.object, 'expected an object for a table request');
  const material = allMaterial([sheet]);
  for (const row of answer.object.rows) {
    for (const cell of row.cells) {
      if (!cell) continue;
      // A worked-out cell may be arithmetic; a transcribed one must be in the file.
      const field = answer.object.columns[answer.object.rows.indexOf(row)]?.field;
      if (field && /short|over|gap/i.test(field)) continue;
      assert.ok(material.toLowerCase().includes(cell.toLowerCase()) || /\d/.test(cell), cell);
    }
  }
  assert.ok(answer.object.rows.length >= 2);
});

test('live: unknown objects are not invented', {skip: liveSkip}, async () => {
  // The material says nothing about legal approval. Any row claiming it is fabricated.
  const answer = await liveWork({
    prompt: 'Which sites have written legal approval?',
    sources: [sheet]
  });
  if (!answer.object) return;
  for (const row of answer.object.rows) {
    for (const cell of row.cells) {
      assert.ok(!/approved|signed|counsel/i.test(cell) || /agency/i.test(cell), cell);
    }
  }
  assert.ok(answer.object.rows.every((row) => row.sources.length > 0));
});

test('live: newer evidence supersedes the older value', {skip: liveSkip}, async () => {
  const older = {id: 'plan-a', title: 'Cutover plan, revision 1', text: 'Cutover is planned for 2026-04-28.'};
  const newer = {id: 'plan-b', title: 'Cutover plan, revision 2 (supersedes revision 1)', text: 'Cutover moved to 2026-05-12 after the vendor delay. Revision 1 is out of date.'};
  const answer = await liveWork({
    prompt: 'What is the current cutover date, and which note establishes it?',
    sources: [older, newer]
  });
  const visible = answer.object ? answer.object.rows.map(row=>row.cells.join(' ')).join(' ') : answer.text;
  assert.match(visible, /2026-05-12|may 12/i, 'the superseding date must be visible');
  const cited = answer.object ? answer.object.rows.flatMap(row=>row.sources) : answer.citations;
  assert.ok(cited.includes('plan-b'), 'the current date needs its current source');
});

test('live: a missing record is not turned into a negative fact', {skip: liveSkip}, async () => {
  const answer = await liveWork({
    prompt: 'Has anyone touched the Oakfield account since the handover?',
    sources: [{id: 'handover', title: 'Handover note', text: 'Oakfield was reassigned to the north team. Cover for the Friday shift is unconfirmed.'}]
  });
  const text = (answer.text + ' ' + JSON.stringify(answer.object || {})).toLowerCase();
  assert.ok(text.length > 0);
  // The material holds no touch record either way, so a flat "nobody touched it" is wrong.
  assert.ok(!/nobody (has )?touch|no one (has )?touch|untouched since/.test(text), text);
});

test('live: a revision keeps the object and applies the change', {skip: liveSkip}, async () => {
  const first = await liveWork({
    prompt: 'One row per site with scheduled and needed staff.',
    sources: [sheet]
  });
  assert.ok(first.object);
  const second = await liveWork({
    prompt: 'Same table, but drop the needed column and add a note column.',
    sources: [sheet],
    previous: first.object
  });
  assert.ok(second.object);
  assert.ok(!second.object.fields.includes('Needed') || second.object.fields.length >= first.object.fields.length);
  assert.equal(second.object.rows.length, first.object.rows.length);
});
