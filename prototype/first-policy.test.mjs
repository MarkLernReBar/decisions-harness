// Run from the project root: node --test prototype/first-policy.test.mjs
//
// The failure: an operator pasted an approved policy plus the fresh export into the
// ordinary composer, and general composition invented the usage count and read the
// open-opportunity exclusion backwards.
//
// This module owns recognition and the operator's words. Every decision belongs to
// runSkill and skill-table.mjs, so the boundary tests inject a recording executor and
// assert exactly what is handed over and what comes back unchanged. One test at the end
// runs the real default path, on the captured case that failed.
import test from 'node:test';
import assert from 'node:assert/strict';

import {applyStatedPolicy} from './first-policy.mjs';
import {parseDelimitedTable} from './work-object.mjs';

const POLICY = 'Work when verified active usage is in at least two plants. Hold when an open opportunity exists '
  + 'even if usage qualifies. Send incomplete usage or opportunity data for review. Site count alone does not '
  + 'establish active usage.';
const HANDOFF = 'Give me something my SDR can act on, as a Slack-sized version.';
const ROWS = [
  'Account,Total sites,Plants with verified active usage,Open opportunity',
  'Plover Grove,9,1,No',
  'East Vale,5,3,Yes',
  'Alder Ridge,3,2,No',
  'Harrow Bay,7,,No'
];
const ELLIS = [POLICY, HANDOFF, '', 'Today (new packet):', ...ROWS].join('\n');
const asTsv = (prompt) => prompt.split('\n')
  .map((line) => (/^(?:Account|Plover Grove|East Vale|Alder Ridge|Harrow Bay),/.test(line) ? line.replace(/,/g, '\t') : line))
  .join('\n');
const request = (prompt, sources = [], extra = {}) => ({prompt, sources, history: [], previous: null, ...extra});

// The executor runSkill returns; a boundary test only checks that it passes through.
const engineResult = () => ({
  text: 'Applied “Work / Hold / Review policy” to 4 fresh records.',
  object: {
    title: 'Work / Hold / Review policy · result',
    kind: 'Rule run',
    fields: ['Record', 'Outcome'],
    rows: [{cells: ['East Vale', 'Work'], sources: ['message']}],
    notes: []
  },
  citations: ['message'],
  inlineSources: [
    {id: 'rule-0123456789abcdef', title: 'Approved rule · Work / Hold / Review policy', text: 'the policy'},
    {id: 'ev-0123456789abcdef', title: 'East Vale · Today (new packet)', text: 'East Vale,5,3,Yes', parentId: 'message'}
  ]
});

function recorder(result = engineResult()) {
  const calls = [];
  return {
    calls,
    run: async (args) => { calls.push(args); return result; }
  };
}

const model = (handler) => ({complete: async () => handler()});

// ---------------------------------------------------------------------------
// What the module hands to the executor.
// ---------------------------------------------------------------------------

test('the operator\'s whole policy and their own labels go to the rule engine', async () => {
  const {calls, run} = recorder();
  const input = request(ELLIS);
  await applyStatedPolicy({input, run, call: model(() => null)});

  assert.equal(calls.length, 1);
  const [{skill, input: runInput}] = calls;
  assert.equal(skill.instructions, POLICY, 'the policy paragraph is verbatim, without the request or the export');
  assert.deepEqual(skill.outcomes, ['Work', 'Hold', 'Review'], 'labels are the operator\'s words in their order');
  assert.equal(skill.name, 'Work / Hold / Review policy');
  assert.equal(runInput.prompt, ELLIS);
  assert.deepEqual(runInput.sources, [{id: 'message', title: 'Today (new packet)', text: ROWS.join('\n')}],
    'the packet is the pasted cells, whole');
  assert.equal(runInput.previous, null);
  assert.deepEqual(runInput.history, [], 'no conversation is evidence for a policy run');
});

test('an attached export is passed as it was attached, and no parent is invented', async () => {
  const source = {id: 'packet', title: 'Fresh packet', text: ROWS.join('\n')};
  const {calls, run} = recorder();
  await applyStatedPolicy({input: request(POLICY, [source]), run, call: model(() => null)});
  assert.deepEqual(calls[0].input.sources, [source]);
  assert.deepEqual(calls[0].skill.outcomes, ['Work', 'Hold', 'Review']);
});

test('a TSV paste keeps its cells and dates; a quoted comma stays one cell', async () => {
  const tsv = [POLICY, '', 'Fresh packet:', ROWS[0].replace(/,/g, '\t'), 'Alder Ridge\t3\t2\tNo'].join('\n');
  const first = recorder();
  await applyStatedPolicy({input: request(tsv), run: first.run, call: model(() => null)});
  const pasted = first.calls[0].input.sources[0];
  assert.equal(pasted.title, 'Fresh packet');
  assert.deepEqual(parseDelimitedTable(pasted).rows.map((row) => row.cells),
    [['Alder Ridge', '3', '2', 'No']]);

  const quoted = [POLICY, '', 'Trial export:',
    'Account,Total sites,Plants with verified active usage,Open opportunity',
    '"Acme, Inc.",4,2,No', 'East Vale,5,3,Yes'].join('\n');
  const second = recorder();
  await applyStatedPolicy({input: request(quoted), run: second.run, call: model(() => null)});
  const table = parseDelimitedTable(second.calls[0].input.sources[0]);
  assert.equal(table.rows[0].cells[0], 'Acme, Inc.', 'a comma inside quotes is not a column');
});

// ---------------------------------------------------------------------------
// What comes back: the executor's result, plus the material it read.
// ---------------------------------------------------------------------------

test('the executor\'s result is returned unchanged, with the pasted source it cites', async () => {
  const engine = engineResult();
  const result = await applyStatedPolicy({input: request(ELLIS), run: recorder(engine).run, call: model(() => null)});

  assert.equal(result.object, engine.object, 'the object is the engine\'s own, never rewritten here');
  assert.equal(result.text, engine.text, 'the reply is the engine\'s grouped worklist, with nothing appended');
  assert.doesNotMatch(result.text, /For my SDR|Requested handoff/i, 'the request is not echoed back as a handoff');
  assert.deepEqual(result.citations, ['message']);

  const [parent] = result.inlineSources;
  assert.deepEqual(parent, {id: 'message', title: 'Today (new packet)', text: ROWS.join('\n')},
    'the source the row excerpts point at travels with them');
  assert.deepEqual(result.inlineSources.slice(1), engine.inlineSources, 'and the engine\'s own sources are untouched');
  assert.equal(parseDelimitedTable(parent).rows.length, 4, 'the parent reopens as the same export');
});

test('the run is one-off: status events only, no skill proposal, no saved skill', async () => {
  const events = [];
  const {calls, run} = recorder();
  const result = await applyStatedPolicy({
    input: request(ELLIS), run, call: model(() => null),
    emit: (event) => events.push(event)
  });
  assert.deepEqual(events, [{type: 'status', message: 'Reading the stated policy…'}]);
  assert.equal(result.skill, undefined);
  // What already ran is returned for review, and it is the same rule the engine got.
  assert.equal(result.appliedSkill, calls[0].skill, 'the reviewed rule is the rule that decided these rows');
  assert.deepEqual(result.appliedSkill, {
    name: 'Work / Hold / Review policy',
    instructions: POLICY,
    outcomes: ['Work', 'Hold', 'Review']
  });
  assert.ok(!('savedAt' in result) && !('skillId' in result), 'nothing is persisted by this module');
});

test('a cancelled request never reaches the executor', async () => {
  const controller = new AbortController();
  controller.abort();
  const {calls, run} = recorder();
  await assert.rejects(
    () => applyStatedPolicy({input: request(ELLIS), run, call: model(() => null), signal: controller.signal}),
    (error) => error.name === 'AbortError'
  );
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------------------
// Ordinary requests stay ordinary; a missing label is asked for, not invented.
// ---------------------------------------------------------------------------

test('nothing that is not an explicit stated policy over a packet becomes a run', async () => {
  const {calls, run} = recorder();
  const rows = ROWS.join('\n');
  const cases = [
    request('Compare these rows and tell me which account to call first.', [{id: 'packet', title: 'Packet', text: rows}]),
    request(POLICY),
    request(POLICY, [{id: 'note', title: 'Note', text: 'Alder Ridge is good.'}]),
    request(ELLIS, [], {previous: {title: 'T', kind: 'K', fields: ['A'], rows: [], notes: []}}),
    null
  ];
  for (const input of cases) {
    assert.equal(await applyStatedPolicy({input, run, call: model(() => null)}), null);
  }
  assert.equal(calls.length, 0, 'an ordinary request never reaches the rule engine');
});

test('a loosely worded policy is selected once, and an invented label is refused', async () => {
  const tsv = ['Our approved policy: an incomplete record goes to review, and a record already in an open opportunity is escalated.',
    '', 'Fresh packet:', 'Account\tUsage', 'Alder Ridge\t2', 'Harrow Bay\t'].join('\n');
  const selection = (labels) => model(() => ({content: JSON.stringify({
    labels,
    clauses: ['an incomplete record goes to review', 'a record already in an open opportunity is escalated']
  })}));

  const accepted = recorder();
  await applyStatedPolicy({input: request(tsv), run: accepted.run, call: selection(['Review', 'Escalate'])});
  assert.deepEqual(accepted.calls[0].skill.outcomes, ['Review', 'Escalate']);
  assert.equal(accepted.calls[0].skill.instructions,
    'Our approved policy: an incomplete record goes to review, and a record already in an open opportunity is escalated.',
    'the operator\'s own sentence is kept whole; only the labels came from selection');

  const refused = recorder();
  const result = await applyStatedPolicy({input: request(tsv), run: refused.run, call: selection(['Review', 'Reject'])});
  assert.equal(refused.calls.length, 0, 'a label the operator never wrote cannot become an outcome');
  assert.equal(result.object, null);
  assert.match(result.text, /one outcome \(“Review”\)/);
  assert.match(result.text, /Nothing was run and nothing was saved/);
});

test('request framing is never an outcome, including the verb that names the job', async () => {
  const prompt = [
    'Triage this expansion packet for my SDR using sales leadership\u2019s approved rules, applied in this order.',
    'Rule A: open opportunity is yes -> HOLD.',
    'Rule B: otherwise, verified active plants at least two -> WORK.',
    'Rule C: verified active plants unknown -> REVIEW.',
    '', 'Trial export:',
    'Account,Total sites,Verified active plants,Open opportunity',
    'Plover Grove,14,1,No', 'East Vale,9,4,Yes', 'Harrow Bay,11,,No'
  ].join('\n');
  const {calls, run} = recorder();
  await applyStatedPolicy({input: request(prompt), run, call: model(() => null)});
  assert.deepEqual(calls[0].skill.outcomes, ['Hold', 'Work', 'Review'],
    'the framing verb names the job, and only the rule clauses name outcomes');
  assert.doesNotMatch(calls[0].skill.instructions, /Triage this expansion packet/);
  assert.match(calls[0].skill.instructions, /^Rule A: open opportunity is yes -> HOLD\./,
    'the policy the person wrote is kept verbatim and whole');
});

// ---------------------------------------------------------------------------
// One integrated run on the captured case, through the real default executor.
// ---------------------------------------------------------------------------

test('the reported case, end to end through runSkill and the real compiler', async () => {
  const captured = {prompt: "Use this approved policy.\nAn open opportunity always takes precedence: Hold even if usage is missing. Otherwise Review if either verified active plants or the open opportunity field is unknown. If open opportunity is No, Work when verified active plants is at least two, otherwise Hold. Total sites do not establish usage.\n\nTrial export:\nAccount,Total sites,Verified active plants,Open opportunity\nPlover Grove,14,1,No\nAlder Ridge,3,2,No\nEast Vale,9,4,Yes\nHarrow Bay,11,,No\nCedar Inlet,6,3,\nFen Crossing,12,,Yes\n\nFor my SDR, give one decision and reason per account and a short handoff I can paste into Slack.", previous: null, history: [], sources: []};
  const clauses = [];
  let compiled = 0;
  const call = {
    async complete({messages}) {
      const content = messages.map((message) => message.content).join('\n');
      if (/select the decision labels/.test(content)) return {content: '{"labels":[],"clauses":[]}'};
      assert.match(content, /compile one operator-approved decision rule/);
      compiled += 1;
      const block = content.split('Numbered clauses. Use the index; the exact text is read from here, so do not repeat it:\n')[1]
        .split('\nReturn an ordered rule list')[0];
      const numbered = [...block.matchAll(/^(\d+): (.*)$/gm)].map((match) => ({index: Number(match[1]), text: match[2]}));
      clauses.push(...numbered.map((entry) => entry.text));
      const clause = (needle) => {
        const hit = numbered.find((entry) => entry.text.toLowerCase().includes(needle.toLowerCase()));
        assert.ok(hit, 'no clause contains: ' + needle);
        return hit.index;
      };
      return {content: JSON.stringify({
        rules: [
          {clause: clause('open opportunity always takes precedence'), match: 'all', outcome: 'Hold', conditions: [{field: 3, op: 'eq', value: 'Yes'}]},
          {clause: clause('Otherwise Review if either'), match: 'any', outcome: 'Review', conditions: [{field: 2, op: 'missing', value: ''}, {field: 3, op: 'missing', value: ''}]},
          {clause: clause('otherwise Hold'), match: 'all', outcome: 'Work', conditions: [{field: 3, op: 'eq', value: 'No'}, {field: 2, op: 'gte', value: '2'}]},
          {clause: clause('otherwise Hold'), match: 'all', outcome: 'Hold', conditions: [{field: 3, op: 'eq', value: 'No'}]}
        ],
        exclusions: [{clause: clause('Total sites do not establish'), fields: [1]}],
        unrepresented: []
      })};
    }
  };

  const result = await applyStatedPolicy({input: captured, call});
  assert.equal(compiled, 1);
  assert.deepEqual(clauses, [
    'An open opportunity always takes precedence: Hold even if usage is missing.',
    'Otherwise Review if either verified active plants or the open opportunity field is unknown.',
    'If open opportunity is No, Work when verified active plants is at least two, otherwise Hold.',
    'Total sites do not establish usage.'
  ], 'every clause survives, including the exception, and the request around it is trimmed');

  const outcome = result.object.fields.indexOf('Outcome');
  const record = result.object.fields.indexOf('Record');
  assert.deepEqual(Object.fromEntries(result.object.rows.map((row) => [row.cells[record], row.cells[outcome]])), {
    'East Vale': 'Hold', 'Fen Crossing': 'Hold', 'Plover Grove': 'Hold',
    'Harrow Bay': 'Review', 'Cedar Inlet': 'Review', 'Alder Ridge': 'Work'
  });
  const cells = (name) => result.object.rows.find((row) => row.cells[record] === name).cells;
  assert.doesNotMatch(cells('Cedar Inlet')[2], /\b(?:one|two|three|\d+)\s+plants?\b/i, 'a blank field never becomes a count');
  // The summary is a copyable handoff by itself: each outcome with the accounts it covers.
  assert.match(result.text, /Hold \(Plover Grove, East Vale, Fen Crossing\)/);
  assert.match(result.text, /Review \(Harrow Bay, Cedar Inlet\)/);
  assert.match(result.text, /Work \(Alder Ridge\)/);
  assert.doesNotMatch(result.text, /For my SDR|Requested handoff/i, 'the instruction is not repeated as a handoff');
});
