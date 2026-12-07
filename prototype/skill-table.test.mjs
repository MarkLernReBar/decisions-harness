import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {access} from 'node:fs/promises';
import {setTimeout as pause} from 'node:timers/promises';
import {
  compileDecisionTable,
  evaluateDecisionTable,
  describeDecisionTable,
  explainDecisionGap
} from './skill-table.mjs';

// ---------------------------------------------------------------------------
// Three approved policies. None shares a field name, threshold or outcome label
// with the others. The first and second are the two the live probe must compile.
// ---------------------------------------------------------------------------

const expansionSkill = {
  name: 'Expansion triage',
  instructions: 'An open opportunity always takes precedence: Hold even if usage is missing. ' +
    'Otherwise Review if either verified active plants or the open opportunity field is unknown. ' +
    'If open opportunity is No, Work when verified active plants is at least two, otherwise Hold. ' +
    'Total sites do not establish usage.',
  outcomes: ['Work', 'Hold', 'Review']
};
const expansionHeaders = ['Account', 'Total sites', 'Verified active plants', 'Open opportunity'];
const expansionRows = [
  {cells: ['Test A', '14', '1', 'No'], outcome: 'Hold'},
  {cells: ['Test B', '3', '2', 'No'], outcome: 'Work'},
  {cells: ['Test C', '9', '4', 'Yes'], outcome: 'Hold'},
  {cells: ['Test D', '11', '', 'No'], outcome: 'Review'},
  {cells: ['Test E', '6', '3', ''], outcome: 'Review'},
  {cells: ['Test F', '12', '', 'Yes'], outcome: 'Hold'}
];

const invoiceSkill = {
  name: 'Invoice follow-up',
  instructions: 'If a dispute is open, send to Escalate regardless of the balance. ' +
    'Otherwise, if the outstanding balance or dispute flag is missing, choose Review. ' +
    'If the dispute flag is No and the outstanding balance is more than 500 dollars, choose Collect. ' +
    'All other complete records are Clear.',
  outcomes: ['Escalate', 'Collect', 'Clear', 'Review']
};
const invoiceHeaders = ['Invoice', 'Outstanding balance', 'Dispute open'];
const invoiceRows = [
  {cells: ['Q-121', '0', 'No'], outcome: 'Clear'},
  {cells: ['Q-122', '500', 'No'], outcome: 'Clear'},
  {cells: ['Q-123', '501', 'No'], outcome: 'Collect'},
  {cells: ['Q-124', '', 'Yes'], outcome: 'Escalate'},
  {cells: ['Q-125', '', 'No'], outcome: 'Review'}
];

const renewalSkill = {
  name: 'Renewal watch',
  instructions: 'An open incident always blocks renewal, even when the risk score is low. ' +
    'Otherwise Review when the renewal date is missing. ' +
    'When the risk score is at least 7, Escalate. ' +
    'When the risk score is zero or more, Monitor.',
  outcomes: ['Monitor', 'Review', 'Escalate', 'Block']
};
const renewalHeaders = ['Supplier', 'Open incidents', 'Risk score', 'Renewal date'];
const renewalRows = [
  {cells: ['Supplier A', '1', '2', '2027-01-10'], outcome: 'Block'},
  {cells: ['Supplier B', '0', '9', '2027-02-01'], outcome: 'Escalate'},
  {cells: ['Supplier C', '0', '3', ''], outcome: 'Review'},
  {cells: ['Supplier D', '0', '5', '2027-03-01'], outcome: 'Monitor'},
  {cells: ['Supplier E', '0', '0', '2027-04-01'], outcome: 'Monitor'},
  {cells: ['Supplier F', '0', '', '2027-05-01'], outcome: null},
  {cells: ['Supplier G', '', '2', '2027-06-01'], outcome: 'Monitor'},
  {cells: ['Supplier H', '0', 'n/a', '2027-07-01'], outcome: null},
  {cells: ['Supplier I', '0', '-1', '2027-08-01'], outcome: null}
];

const semicolonSkill = {
  name: 'Plant usage policy',
  instructions: 'Policy from sales leadership: work the account if it has verified active usage in at least two plants; ' +
    'hold an account with an existing open opportunity even if usage qualifies; ' +
    'send incomplete usage or open-opportunity data for review. ' +
    'Site count alone does not establish active usage.',
  outcomes: ['Work', 'Hold', 'Review']
};
const semicolonHeaders = ['Account', 'Total sites', 'Verified active plants', 'Open opportunity'];
const semicolonRows = [
  {cells: ['Alpha', '99', '5', 'Yes'], outcome: 'Hold'},
  {cells: ['Bravo', '99', '2', 'No'], outcome: 'Work'},
  {cells: ['Charlie', '99', '1', 'No'], outcome: null},
  {cells: ['Delta', '99', '', 'No'], outcome: 'Review'},
  {cells: ['Echo', '99', '3', ''], outcome: 'Review'},
  {cells: ['Foxtrot', '99', '1', ''], outcome: 'Review'}
];

// Compilations in the wire shape: clause indices, match mode, conditions. No clause
// text is written by the model; the module retrieves it from the approved rule.
const expansionCompilation = {
  rules: [
    {clause: 0, match: 'all', outcome: 'Hold', conditions: [{field: 3, op: 'eq', value: 'Yes'}]},
    {clause: 1, match: 'any', outcome: 'Review', conditions: [{field: 2, op: 'missing', value: ''}, {field: 3, op: 'missing', value: ''}]},
    {clause: 2, match: 'all', outcome: 'Work', conditions: [{field: 3, op: 'eq', value: 'No'}, {field: 2, op: 'gte', value: '2'}]},
    {clause: 2, match: 'all', outcome: 'Hold', conditions: [{field: 3, op: 'eq', value: 'No'}]}
  ],
  exclusions: [{clause: 3, fields: [1]}],
  unrepresented: []
};

const invoiceCompilation = {
  rules: [
    {clause: 0, match: 'all', outcome: 'Escalate', conditions: [{field: 2, op: 'eq', value: 'Yes'}]},
    {clause: 1, match: 'any', outcome: 'Review', conditions: [{field: 1, op: 'missing', value: ''}, {field: 2, op: 'missing', value: ''}]},
    {clause: 2, match: 'all', outcome: 'Collect', conditions: [{field: 2, op: 'eq', value: 'No'}, {field: 1, op: 'gt', value: '500'}]},
    {clause: 3, match: 'all', outcome: 'Clear', conditions: []}
  ],
  exclusions: [],
  unrepresented: []
};

const semicolonCompilation = {
  rules: [
    {clause: 1, match: 'all', outcome: 'Hold', conditions: [{field: 3, op: 'eq', value: 'Yes'}]},
    {clause: 2, match: 'any', outcome: 'Review', conditions: [{field: 2, op: 'missing', value: ''}, {field: 3, op: 'missing', value: ''}]},
    {clause: 0, match: 'all', outcome: 'Work', conditions: [{field: 2, op: 'gte', value: '2'}]}
  ],
  exclusions: [{clause: 3, fields: [1]}],
  unrepresented: []
};

const renewalCompilation = {
  rules: [
    {clause: 0, match: 'all', outcome: 'Block', conditions: [{field: 1, op: 'gte', value: '1'}]},
    {clause: 1, match: 'all', outcome: 'Review', conditions: [{field: 3, op: 'missing', value: ''}]},
    {clause: 2, match: 'all', outcome: 'Escalate', conditions: [{field: 2, op: 'gte', value: '7'}]},
    {clause: 3, match: 'all', outcome: 'Monitor', conditions: [{field: 2, op: 'gte', value: '0'}]}
  ],
  exclusions: [],
  unrepresented: []
};

function stubCall(replies) {
  const calls = [];
  return {
    calls,
    async complete(request, signal) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), {name: 'AbortError'});
      calls.push(request);
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      if (reply instanceof Error) throw reply;
      return {content: typeof reply === 'string' ? reply : JSON.stringify(reply), tokens: 1};
    }
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

async function compileFixture(skill, headers, payload) {
  const table = await compileDecisionTable({skill, headers, call: stubCall([payload])});
  assert.ok(table, 'expected a compiled table');
  return table;
}

// ---------------------------------------------------------------------------
// Evaluation is deterministic and takes no model call.
// ---------------------------------------------------------------------------

test('the approved expansion rule decides all six records', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  for (const {cells, outcome} of expansionRows) {
    const result = evaluateDecisionTable(table, cells);
    if (outcome === null) assert.equal(result, null, cells[0]);
    else assert.equal(result?.outcome, outcome, cells[0]);
  }
});

test('the invoice rule decides the five fresh records', async () => {
  const table = await compileFixture(invoiceSkill, invoiceHeaders, invoiceCompilation);
  for (const {cells, outcome} of invoiceRows) {
    const result = evaluateDecisionTable(table, cells);
    if (outcome === null) assert.equal(result, null, cells[0]);
    else assert.equal(result?.outcome, outcome, cells[0]);
  }
});

test('semicolon prose becomes independent clauses, preserving precedence and origin', async () => {
  const call = stubCall([semicolonCompilation]);
  const table = await compileDecisionTable({skill: semicolonSkill, headers: semicolonHeaders, call});
  assert.ok(table);
  assert.equal(call.calls.length, 1);
  // Approved precedence is the rule order, not the order the clauses were written.
  assert.deepEqual(table.rules.map((rule) => rule.outcome), ['Hold', 'Review', 'Work']);
  assert.deepEqual(table.rules.map((rule) => rule.clause), [1, 2, 0]);
  // Segmentation keeps the origin and the exact words of each clause.
  assert.ok(table.rules[2].quote.startsWith('Policy from sales leadership:'));
  assert.equal(table.rules[0].quote, 'hold an account with an existing open opportunity even if usage qualifies');
  assert.equal(table.notUsed[0].quote, 'Site count alone does not establish active usage.');
  assert.ok(table.rules.every((rule) => semicolonSkill.instructions.includes(rule.quote)));
  // No implicit default and no rewritten outcomes.
  assert.ok(table.rules.every((rule) => rule.when.length > 0));
  assert.deepEqual(table.outcomes, semicolonSkill.outcomes);
  for (const {cells, outcome} of semicolonRows) {
    const result = evaluateDecisionTable(table, cells);
    if (outcome === null) assert.equal(result, null, cells[0]);
    else assert.equal(result?.outcome, outcome, cells[0]);
  }
  assert.equal(evaluateDecisionTable(table, ['Charlie', '9999', '1', 'No']), null, 'site count alone establishes nothing');
});

test('exclusion inflections are recognized in the third person', async () => {
  const skill = {
    name: 'Usage boundary',
    instructions: 'Review when usage is unknown. Total sites never establishes active usage.',
    outcomes: ['Review', 'Work']
  };
  const headers = ['Account', 'Total sites', 'Usage'];
  const good = {
    rules: [{clause: 0, match: 'all', outcome: 'Review', conditions: [{field: 2, op: 'missing', value: ''}]}],
    exclusions: [{clause: 1, fields: [1]}],
    unrepresented: []
  };
  const table = await compileFixture(skill, headers, good);
  assert.equal(table.notUsed[0].quote, 'Total sites never establishes active usage.');
  const bad = {...good, rules: [...good.rules, {clause: 1, match: 'all', outcome: 'Work', conditions: [{field: 1, op: 'present', value: ''}]}], exclusions: []};
  await assert.rejects(
    () => compileDecisionTable({skill, headers, call: stubCall([bad])}),
    /exclusion/i
  );
});

test('the third policy with unrelated field names decides its records', async () => {
  const table = await compileFixture(renewalSkill, renewalHeaders, renewalCompilation);
  for (const {cells, outcome} of renewalRows) {
    const result = evaluateDecisionTable(table, cells);
    if (outcome === null) assert.equal(result, null, cells[0]);
    else assert.equal(result?.outcome, outcome, cells[0]);
  }
});

test('an approved outcome label is never rewritten or invented', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  for (const {cells} of expansionRows) {
    const result = evaluateDecisionTable(table, cells);
    if (result) assert.ok(expansionSkill.outcomes.includes(result.outcome));
  }
});

test('presentation order of outcomes is independent of branch precedence', async () => {
  const straight = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  const reversed = await compileDecisionTable({
    skill: {...expansionSkill, outcomes: ['Review', 'Hold', 'Work']},
    headers: expansionHeaders,
    call: stubCall([expansionCompilation])
  });
  assert.equal(straight.rules[0].outcome, 'Hold');
  assert.equal(straight.outcomes[0], 'Work', 'supplied order is kept for presentation');
  assert.deepEqual(reversed.outcomes, ['Review', 'Hold', 'Work']);
  for (const {cells} of expansionRows) {
    assert.deepEqual(evaluateDecisionTable(reversed, cells), evaluateDecisionTable(straight, cells), cells[0]);
  }
});

test('match any compiles "either missing" without joining alternatives with and', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  const plantsMissing = evaluateDecisionTable(table, ['Test D', '11', '', 'No']);
  assert.equal(plantsMissing.outcome, 'Review');
  assert.deepEqual(plantsMissing.evidence, [{column: 'Verified active plants', value: null, op: 'missing', expected: 'missing'}]);
  const opportunityMissing = evaluateDecisionTable(table, ['Test E', '6', '3', '']);
  assert.equal(opportunityMissing.outcome, 'Review');
  assert.deepEqual(opportunityMissing.evidence, [{column: 'Open opportunity', value: null, op: 'missing', expected: 'missing'}]);
});

test('missing is not zero and zero is not missing', async () => {
  const table = await compileFixture(renewalSkill, renewalHeaders, renewalCompilation);
  const zero = evaluateDecisionTable(table, ['Supplier E', '0', '0', '2027-04-01']);
  assert.equal(zero.outcome, 'Monitor');
  assert.deepEqual(zero.evidence.at(-1), {column: 'Risk score', value: '0', op: 'gte', expected: '0'});
  assert.equal(evaluateDecisionTable(table, ['Supplier F', '0', '', '2027-05-01']), null);
  assert.match(explainDecisionGap(table, ['Supplier F', '0', '', '2027-05-01']), /Risk score is missing/);
});

test('missing and unreadable numeric cells never satisfy a numeric threshold', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  assert.equal(evaluateDecisionTable(table, ['Test D', '11', '', 'No']).outcome, 'Review');
  // "many" does not establish "at least two", so the rule's otherwise Hold applies.
  assert.equal(evaluateDecisionTable(table, ['Test X', '11', 'many', 'No']).outcome, 'Hold');
  const renewal = await compileFixture(renewalSkill, renewalHeaders, renewalCompilation);
  assert.equal(evaluateDecisionTable(renewal, ['Supplier H', '0', 'n/a', '2027-07-01']), null);
  assert.match(explainDecisionGap(renewal, ['Supplier H', '0', 'n/a', '2027-07-01']), /Risk score .*not a number/);
});

test('closed yes/no semantics: neq Yes is No only for a known boolean', async () => {
  const skill = {name: 'Boolean guard', instructions: 'Hold when the flag is not Yes.', outcomes: ['Hold', 'Work']};
  const payload = {
    rules: [{clause: 0, match: 'all', outcome: 'Hold', conditions: [{field: 1, op: 'neq', value: 'Yes'}]}],
    exclusions: [],
    unrepresented: []
  };
  const table = await compileFixture(skill, ['Account', 'Flag'], payload);
  assert.equal(evaluateDecisionTable(table, ['A', 'No']).outcome, 'Hold');
  assert.equal(evaluateDecisionTable(table, ['A', 'false']).outcome, 'Hold');
  assert.equal(evaluateDecisionTable(table, ['A', 'Yes']), null);
  assert.equal(evaluateDecisionTable(table, ['A', 'Maybe']), null, 'unknown is not "not Yes"');
  assert.equal(evaluateDecisionTable(table, ['A', '']), null);
  assert.deepEqual(evaluateDecisionTable(table, ['A', 'No']).evidence, [{column: 'Flag', value: 'No', op: 'neq', expected: 'Yes'}]);
});

test('text neq still matches any other present value', async () => {
  const skill = {name: 'Text guard', instructions: 'Hold when the status is not Open.', outcomes: ['Hold', 'Work']};
  const payload = {
    rules: [{clause: 0, match: 'all', outcome: 'Hold', conditions: [{field: 1, op: 'neq', value: 'Open'}]}],
    exclusions: [],
    unrepresented: []
  };
  const table = await compileFixture(skill, ['Account', 'Status'], payload);
  assert.equal(evaluateDecisionTable(table, ['A', 'Closed']).outcome, 'Hold');
  assert.equal(evaluateDecisionTable(table, ['A', 'Maybe']).outcome, 'Hold');
  assert.equal(evaluateDecisionTable(table, ['A', 'Open']), null);
});

test('an unknown field value that no clause covers returns null', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  assert.equal(evaluateDecisionTable(table, ['Test Z', '11', '3', 'Maybe']), null);
  const gap = explainDecisionGap(table, ['Test Z', '11', '3', 'Maybe']);
  assert.match(gap, /no approved clause/i);
  assert.match(gap, /Open opportunity/);
});

test('short rows treat absent trailing cells as missing, and long rows are rejected', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  assert.equal(evaluateDecisionTable(table, ['Test E', '6', '3']).outcome, 'Review');
  assert.throws(() => evaluateDecisionTable(table, ['a', 'b', 'c', 'd', 'e']), /more cells/i);
  assert.throws(() => evaluateDecisionTable(table, 'not-a-row'), /array/i);
});

test('equality ignores case and surrounding whitespace, but not absence', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  assert.equal(evaluateDecisionTable(table, ['Test C', '9', '4', ' yes ']).outcome, 'Hold');
  assert.equal(evaluateDecisionTable(table, ['Test C', '9', '4', '']).outcome, 'Review');
});

test('the result names the real fields, values and clause and carries verbatim evidence', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  const result = evaluateDecisionTable(table, ['Test B', '3', '2', 'No']);
  assert.equal(result.outcome, 'Work');
  assert.match(result.reason, /Open opportunity/);
  assert.match(result.reason, /"No"/);
  assert.match(result.reason, /Verified active plants/);
  assert.match(result.reason, /at least 2/);
  assert.match(result.reason, /Work when verified active plants is at least two/);
  assert.deepEqual(result.evidence, [
    {column: 'Open opportunity', value: 'No', op: 'eq', expected: 'No'},
    {column: 'Verified active plants', value: '2', op: 'gte', expected: '2'}
  ]);
  const review = evaluateDecisionTable(table, ['Test E', '6', '3', '']);
  assert.match(review.reason, /Open opportunity is missing/);
  assert.deepEqual(review.evidence, [{column: 'Open opportunity', value: null, op: 'missing', expected: 'missing'}]);
});

test('a final catch-all clause is reported as a fallback with no invented evidence', async () => {
  const table = await compileFixture(invoiceSkill, invoiceHeaders, invoiceCompilation);
  const result = evaluateDecisionTable(table, ['Q-121', '0', 'No']);
  assert.equal(result.outcome, 'Clear');
  assert.deepEqual(result.evidence, []);
  assert.match(result.reason, /fallback clause/);
});

test('evaluation mutates neither the table nor the cells', async () => {
  const table = deepFreeze(await compileFixture(expansionSkill, expansionHeaders, expansionCompilation));
  const cells = Object.freeze(['Test B', '3', '2', 'No']);
  assert.doesNotThrow(() => evaluateDecisionTable(table, cells));
});

test('the source never evaluates rule text or values as code', async () => {
  const source = await readFile(new URL('./skill-table.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\beval\s*\(/);
  assert.doesNotMatch(source, /\bnew\s+Function\s*\(/);
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  assert.equal(evaluateDecisionTable(table, ['Test Z', '1', '1', 'process.exit(1)']), null);
});

// ---------------------------------------------------------------------------
// Compilation: one strict-schema model call against labels only, selecting clauses.
// ---------------------------------------------------------------------------

test('compilation is one call that selects clause indices and sees no record data', async () => {
  const call = stubCall([expansionCompilation]);
  const table = await compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call});
  assert.equal(call.calls.length, 1);
  const request = call.calls[0];
  assert.equal(request.schema.type, 'object');
  const sent = JSON.stringify(request.messages);
  for (const header of expansionHeaders) assert.ok(sent.includes(header), header);
  assert.ok(sent.includes('0: An open opportunity always takes precedence'));
  assert.ok(sent.includes('3: Total sites do not establish usage.'));
  // Code retrieves the exact clause text; the model only returned an index.
  assert.equal(table.rules[0].quote, 'An open opportunity always takes precedence: Hold even if usage is missing.');
  assert.equal(table.notUsed[0].quote, 'Total sites do not establish usage.');
  // No account names and no cell values beyond words already in the labels or rule.
  const labelsOnly = (expansionHeaders.join(' ') + ' ' + expansionSkill.instructions).toLowerCase();
  for (const {cells} of expansionRows) {
    assert.ok(!sent.includes(cells[0]), 'sent account name ' + cells[0]);
    for (const value of cells.slice(1)) {
      if (value.length > 1 && !labelsOnly.includes(value.toLowerCase())) {
        assert.ok(!sent.includes(value), 'sent row value ' + value);
      }
    }
  }
  assert.ok(!sent.includes('New trials.csv'));
  assert.ok(request.maxTokens > 0);
});

test('a rejected compilation is retried once with the exact problem, then succeeds', async () => {
  const broken = {
    ...expansionCompilation,
    rules: [...expansionCompilation.rules, {clause: 0, match: 'all', outcome: 'Review', conditions: [{field: 9, op: 'eq', value: 'No'}]}]
  };
  const call = stubCall([broken, expansionCompilation]);
  const table = await compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call});
  assert.ok(table);
  assert.equal(call.calls.length, 2);
  assert.match(JSON.stringify(call.calls[1].messages), /field index 9/);
});

test('bad model output is reported, never turned into a partial rule', async () => {
  const badRule = (change) => ({...expansionCompilation, rules: [{...expansionCompilation.rules[0], ...change}, ...expansionCompilation.rules.slice(1)]});
  const cases = [
    [badRule({conditions: [{field: 9, op: 'eq', value: 'Yes'}]}), /field index 9/],
    [badRule({conditions: [{field: 3, op: 'contains', value: 'Yes'}]}), /operator/],
    [badRule({conditions: [{field: 2, op: 'gte', value: 'two'}]}), /threshold/],
    [badRule({outcome: 'Escalate'}), /outcome/],
    [badRule({conditions: [{field: 3, op: 'eq', value: ''}]}), /value/],
    [badRule({match: 'either'}), /match/],
    [badRule({clause: 9}), /clause index 9/]
  ];
  for (const [payload, pattern] of cases) {
    const call = stubCall([payload]);
    await assert.rejects(() => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}), pattern);
    assert.equal(call.calls.length, 2, 'one corrective retry only');
  }
});

test('a clause with an "otherwise" branch must compile that branch', async () => {
  const payload = {...expansionCompilation, rules: expansionCompilation.rules.slice(0, -1)};
  const call = stubCall([payload]);
  await assert.rejects(
    () => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}),
    /otherwise Hold/i
  );
});

test('a numeric threshold expressed as two or more stays a single predicate', async () => {
  const skill = {...expansionSkill, instructions: expansionSkill.instructions.replace('at least two', 'two or more')};
  const table = await compileFixture(skill, expansionHeaders, expansionCompilation);
  for (const {cells, outcome} of expansionRows) assert.equal(evaluateDecisionTable(table, cells)?.outcome, outcome);
});

test('a clause that joins alternatives with or cannot use match all', async () => {
  const payload = {
    ...invoiceCompilation,
    rules: invoiceCompilation.rules.map((rule) => rule.clause === 1 ? {...rule, match: 'all'} : rule)
  };
  const call = stubCall([payload]);
  await assert.rejects(
    () => compileDecisionTable({skill: invoiceSkill, headers: invoiceHeaders, call}),
    /or.*any|any.*or/i
  );
});

test('unreadable JSON is retried, then reported honestly', async () => {
  const call = stubCall(['{"rules": [', 'not json either']);
  await assert.rejects(() => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}), /read|JSON/i);
  assert.equal(call.calls.length, 2);
});

test('a genuinely unsuitable clause returns null rather than a partial hard rule', async () => {
  const skill = {name: 'Health', instructions: 'Review when the account feels healthy.', outcomes: ['Hold', 'Review']};
  const payload = {rules: [], exclusions: [], unrepresented: [0]};
  assert.equal(await compileDecisionTable({skill, headers: ['Account', 'Usage'], call: stubCall([payload])}), null);
});

test('a clause listed as unrepresented cannot also be used by a rule', async () => {
  const payload = {...expansionCompilation, unrepresented: [0]};
  const call = stubCall([payload]);
  await assert.rejects(
    () => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}),
    /unrepresented/i
  );
});

test('every clause must be represented by a rule, exclusion or unrepresented entry', async () => {
  const payload = {...expansionCompilation, exclusions: []};
  const call = stubCall([payload]);
  await assert.rejects(
    () => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}),
    /not represented/i
  );
});

test('a named field that no rule uses fails the compilation', async () => {
  const skill = {name: 'Regional hold', instructions: 'Always Hold when the region is unknown.', outcomes: ['Hold', 'Work']};
  const payload = {
    rules: [{clause: 0, match: 'all', outcome: 'Hold', conditions: [{field: 1, op: 'missing', value: ''}]}],
    exclusions: [],
    unrepresented: []
  };
  const call = stubCall([payload]);
  await assert.rejects(
    () => compileDecisionTable({skill, headers: ['Account', 'Usage', 'Region'], call}),
    /Region/
  );
});

test('a field cannot be both used in a condition and declared irrelevant', async () => {
  const payload = {...expansionCompilation, exclusions: [{clause: 3, fields: [2]}]};
  const call = stubCall([payload]);
  await assert.rejects(
    () => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}),
    /both used|declared/i
  );
});

test('a clause cannot be both a rule and an exclusion', async () => {
  const payload = {...expansionCompilation, exclusions: [{clause: 0, fields: [3]}]};
  const call = stubCall([payload]);
  await assert.rejects(
    () => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}),
    /exclusion/i
  );
});

test('the compiler refuses malformed inputs before calling the model', async () => {
  const cases = [
    [{skill: {...expansionSkill, outcomes: ['Work']}, headers: expansionHeaders}, /2–6|outcomes/i],
    [{skill: {...expansionSkill, outcomes: ['Work', 'Work']}, headers: expansionHeaders}, /distinct/i],
    [{skill: {...expansionSkill, name: 'x'.repeat(81)}, headers: expansionHeaders}, /80/],
    [{skill: {...expansionSkill, instructions: 'x'.repeat(2001)}, headers: expansionHeaders}, /2000/],
    [{skill: expansionSkill, headers: ['Account', 'Account']}, /duplicate/i]
  ];
  for (const [input, pattern] of cases) {
    const call = stubCall([expansionCompilation]);
    await assert.rejects(() => compileDecisionTable({...input, call}), pattern);
    assert.equal(call.calls.length, 0);
  }
});

test('an aborted request is rethrown and never retried', async () => {
  const call = stubCall([Object.assign(new Error('aborted'), {name: 'AbortError'})]);
  await assert.rejects(
    () => compileDecisionTable({skill: expansionSkill, headers: expansionHeaders, call}),
    /aborted/
  );
  assert.equal(call.calls.length, 1);
});

// ---------------------------------------------------------------------------
// Description: generated from the validated conditions, in precedence order.
// ---------------------------------------------------------------------------

test('describeDecisionTable renders the validated clauses in precedence order', async () => {
  const table = await compileFixture(expansionSkill, expansionHeaders, expansionCompilation);
  const lines = describeDecisionTable(table);
  assert.deepEqual(lines, table.description);
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^1\./);
  assert.match(lines[0], /Open opportunity is "Yes"/);
  assert.match(lines[0], /Hold/);
  assert.match(lines[0], /always takes precedence/);
  assert.match(lines[1], /When any of Verified active plants is missing or Open opportunity is missing/);
  assert.match(lines[2], /Verified active plants is at least 2/);
  assert.ok(lines.some((line) => /Not used/.test(line) && /Total sites/.test(line)));
  assert.ok(lines.every((line) => !/Escalate/.test(line)));
});

test('the invoice policy describes its ordered branches including the fallback', async () => {
  const table = await compileFixture(invoiceSkill, invoiceHeaders, invoiceCompilation);
  const lines = describeDecisionTable(table);
  assert.equal(lines.filter((line) => /^[0-9]+\./.test(line)).length, 4);
  assert.match(lines[0], /Dispute open is "Yes"/);
  assert.match(lines[1], /When any of Outstanding balance is missing or Dispute open is missing/);
  assert.match(lines[2], /Outstanding balance is more than 500/);
  assert.match(lines[3], /^4\. Fallback → Clear/);
});

// ---------------------------------------------------------------------------
// Real local run. Opt in with SKILL_TABLE_LIVE=1. A dedicated loopback model is
// started with a token generated here; no other service is touched.
// ---------------------------------------------------------------------------

const live = process.env.SKILL_TABLE_LIVE === '1';
const inference = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(inference, 'llama-b12962', 'llama-server');
const model = join(inference, 'answer4.gguf');

async function freePort() {
  const probe = createServer();
  await new Promise((ok, fail) => { probe.once('error', fail); probe.listen(0, '127.0.0.1', ok); });
  const port = probe.address().port;
  await new Promise((ok) => probe.close(ok));
  return port;
}

async function startModel() {
  await access(binary);
  await access(model);
  const port = await freePort();
  const token = randomUUID();
  const child = spawn(binary, [
    '-m', model, '--alias', 'Qwen3-4B-Instruct-2507', '--host', '127.0.0.1', '--port', String(port),
    '--api-key', token, '-c', '4096', '-np', '1'
  ], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 480; attempt += 1) {
    if (child.exitCode !== null) throw new Error('local model failed to start');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer ' + token}}).catch(() => null);
    if (response?.ok) {
      return {
        async complete({messages, schema, maxTokens}, signal) {
          const response = await fetch(base + '/v1/chat/completions', {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
            body: JSON.stringify({
              model: 'Qwen3-4B-Instruct-2507',
              messages,
              temperature: 0,
              max_tokens: maxTokens,
              response_format: {type: 'json_schema', json_schema: {name: 'decision_table', strict: true, schema}}
            }),
            signal
          });
          if (!response.ok) throw new Error('local inference failed (' + response.status + ')');
          const body = await response.json();
          const choice = body.choices?.[0];
          if (choice?.finish_reason !== 'stop' || !choice.message?.content?.trim()) {
            throw new Error('the local model stopped before finishing the compilation');
          }
          return {content: choice.message.content, tokens: body.usage?.completion_tokens || 0};
        },
        stop() {
          child.kill('SIGTERM');
        }
      };
    }
    await pause(250);
  }
  child.kill('SIGTERM');
  throw new Error('local model startup timed out');
}

test('live: the local model compiles the approved policies', {skip: !live, timeout: 300000}, async () => {
  const local = await startModel();
  try {
    for (const [skill, headers, rows] of [
      [expansionSkill, expansionHeaders, expansionRows],
      [invoiceSkill, invoiceHeaders, invoiceRows],
      [renewalSkill, renewalHeaders, renewalRows]
    ]) {
      const table = await compileDecisionTable({skill, headers, call: local});
      assert.ok(table, 'the local model declined an expressible rule: ' + skill.name);
      for (const {cells, outcome} of rows) {
        const result = evaluateDecisionTable(table, cells);
        if (outcome === null) assert.equal(result, null, skill.name + ' ' + cells[0]);
        else assert.equal(result?.outcome, outcome, skill.name + ' ' + cells[0] + ' → ' + JSON.stringify(result));
      }
    }
  } finally {
    local.stop();
  }
});
