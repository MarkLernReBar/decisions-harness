import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseReplayRequest,
  challengePlan,
  mutedClosure,
  premisesOf,
  replayChallenge,
  handleReplay
} from './decision-replay.mjs';
import {NEED_EVIDENCE} from './skills.mjs';
import {WorkInputError} from './work-object.mjs';

// A rule-run result in the shape runSkill produces: the packet is a source, each
// excerpt is a piece of it, and every row cites packet, excerpt and the rule identity.
const RULE_TEXT = 'Prioritize an expansion when hiring signals are open. Otherwise Hold.\n\n' +
  'Approved outcomes, in priority order: Prioritize | Hold';
const rule = {
  name: 'Expansion triage',
  instructions: 'Prioritize an expansion when hiring signals are open. Otherwise Hold.',
  outcomes: ['Prioritize', 'Hold']
};

function fixture() {
  return {
    object: {
      title: 'Expansion review',
      kind: 'Rule run',
      fields: ['Record', 'Outcome', 'Reason', 'Evidence', 'Source'],
      rows: [
        {cells: ['Acme', 'Prioritize', 'Open hiring signals.', 'Hiring: 3 open backend roles.', 'Packet'],
          sources: ['pk1', 'ex-hiring', 'ex-pipe', 'rl1']},
        {cells: ['Birch', 'Hold', 'No open hiring signal.', 'Pipeline: no renewals at risk.', 'Packet'],
          sources: ['pk1', 'ex-birch', 'rl1']},
        {cells: ['Cedar', 'Hold', 'No signal.', 'Notes only.', 'Packet'], sources: ['pk2', 'ex-cedar', 'rl1']}
      ],
      notes: [],
      blocks: []
    },
    sources: [
      {id: 'rl1', title: 'Approved rule · Expansion triage', text: RULE_TEXT, origin: 'reply'},
      {id: 'pk1', title: 'Q3 notes', text: 'Hiring: 3 open backend roles.\nPipeline: 2 renewals.', origin: 'file'},
      {id: 'ex-hiring', title: 'Hiring signal · Acme', text: 'Hiring: 3 open backend roles.', origin: 'row', parentId: 'pk1'},
      {id: 'ex-pipe', title: 'Pipeline · Acme', text: 'Pipeline: 2 renewals.', origin: 'row', parentId: 'pk1'},
      {id: 'ex-birch', title: 'Pipeline · Birch', text: 'Pipeline: no renewals at risk.', origin: 'row', parentId: 'pk1'},
      {id: 'pk2', title: 'Interview notes', text: 'Notes only.', origin: 'file'},
      {id: 'ex-cedar', title: 'Notes · Cedar', text: 'Notes only.', origin: 'row', parentId: 'pk2'}
    ]
  };
}

function request(extra = {}) {
  const f = fixture();
  return {action: 'challenge', object: f.object, sources: f.sources, rule, muted: [], ...extra};
}

// A scripted model adapter. Each reply is a JSON object (or an Error); every prompt is
// recorded so a test can prove what the model was and was not shown.
function scripted(replies) {
  const calls = [];
  return {
    calls,
    async complete(request) {
      calls.push(request);
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      if (reply instanceof Error) throw reply;
      return {content: typeof reply === 'string' ? reply : JSON.stringify(reply), tokens: 1};
    }
  };
}

function promptText(call) {
  return call.messages.map(message => message.content).join('\n');
}

// ---------------------------------------------------------------------------
// Request validation
// ---------------------------------------------------------------------------

test('a challenge must name evidence that exists in the result and never the held rule', () => {
  const f = fixture();
  const base = {action: 'challenge', object: f.object, sources: f.sources, rule};
  assert.throws(() => parseReplayRequest({...base, muted: ['not-there']}), WorkInputError);
  assert.throws(() => parseReplayRequest({...base, muted: ['rl1']}), /held fixed/);
  assert.throws(() => parseReplayRequest({...base, action: 'rewrite'}), WorkInputError);
  assert.throws(() => parseReplayRequest({...base, sources: [{id: 'bad id', title: 'x', text: 'y'}]}), WorkInputError);
  const ok = parseReplayRequest({...base, muted: ['ex-hiring', 'ex-hiring']});
  assert.deepEqual(ok.muted, ['ex-hiring']);
  assert.deepEqual(ok.rule.outcomes, ['Prioritize', 'Hold']);
});

test('the request rejects an object that is not a valid work result', () => {
  const f = fixture();
  assert.throws(() => parseReplayRequest({action: 'challenge', object: {title: 'x'}, sources: f.sources, rule, muted: []}), WorkInputError);
});

// ---------------------------------------------------------------------------
// Dependency: only the claims that read muted evidence are touched.
// ---------------------------------------------------------------------------

test('muting evidence that no claim reads touches nothing', () => {
  const f = fixture();
  const plan = challengePlan({object: f.object, sources: f.sources, muted: ['ex-pipe'], outcomes: rule.outcomes});
  // Acme reads ex-pipe, so only that one row is a dependent; the others are untouched.
  assert.deepEqual(plan.dependents.map(d => d.label), ['Acme']);
  assert.equal(plan.unaffected, 2);
  const none = challengePlan({object: f.object, sources: f.sources, muted: ['ex-birch'], outcomes: rule.outcomes});
  assert.deepEqual(none.dependents.map(d => d.label), ['Birch']);
  const untouched = challengePlan({object: f.object, sources: f.sources, muted: [], outcomes: rule.outcomes});
  assert.equal(untouched.dependents.length, 0);
  assert.equal(untouched.unaffected, 3);
});

test('a packet covered by its own excerpt is not a premise; muting the packet mutes its excerpts', () => {
  const f = fixture();
  const premises = premisesOf(f.object.rows[0], f.sources).map(p => p.id);
  assert.deepEqual(premises.sort(), ['ex-hiring', 'ex-pipe']);
  const closure = [...mutedClosure(f.sources, ['pk1'])].sort();
  assert.deepEqual(closure, ['ex-birch', 'ex-hiring', 'ex-pipe', 'pk1']);
});

test('the rule identity is never a premise', () => {
  const f = fixture();
  for (const row of f.object.rows) {
    assert.ok(!premisesOf(row, f.sources).some(p => p.id === 'rl1'));
  }
});

// ---------------------------------------------------------------------------
// Recomputation
// ---------------------------------------------------------------------------

test('muting the decisive premise re-decides from the remaining premise only and changes the outcome', async () => {
  const call = scripted([{outcome: 'Hold', reason: 'No hiring signal remains; only pipeline evidence is left.', need: ''}]);
  const reply = await replayChallenge({input: parseReplayRequest(request({muted: ['ex-hiring']})), call});
  assert.equal(call.calls.length, 1, 'only the affected claim is sent to the model');
  const prompt = promptText(call.calls[0]);
  assert.ok(prompt.includes('Pipeline: 2 renewals.'), 'the remaining premise is shown');
  assert.ok(!prompt.includes('Hiring: 3 open backend roles.'), 'the muted premise is never shown to the model');
  assert.equal(reply.results.length, 1);
  assert.equal(reply.results[0].label, 'Acme');
  assert.equal(reply.results[0].before, 'Prioritize');
  assert.equal(reply.results[0].after, 'Hold');
  assert.equal(reply.results[0].status, 'changes');
  assert.equal(reply.unaffected, 2);
});

test('muting evidence that no claim reads recomputes nothing and calls no model', async () => {
  const call = scripted([{outcome: 'Hold', reason: 'x', need: ''}]);
  const f = fixture();
  // A packet with no decision reading it: nothing is cited, so nothing is recomputed.
  f.sources.push({id: 'orphan', title: 'Unused note', text: 'Unrelated.', origin: 'file'});
  const reply = await replayChallenge({input: parseReplayRequest({action: 'challenge', object: f.object, sources: f.sources, rule, muted: ['orphan']}), call});
  assert.equal(call.calls.length, 0);
  assert.deepEqual(reply.results, []);
  assert.equal(reply.unaffected, 3);
});

test('muting a premise a claim does not need leaves that claim at its outcome (the model may not drop support it still has)', async () => {
  const call = scripted([{outcome: 'Prioritize', reason: 'Open hiring signals still support the priority.', need: ''}]);
  const reply = await replayChallenge({input: parseReplayRequest(request({muted: ['ex-pipe']})), call});
  assert.equal(call.calls.length, 1);
  assert.ok(!promptText(call.calls[0]).includes('Pipeline: 2 renewals.'));
  assert.deepEqual(reply.results.map(r => r.status), ['stays']);
});

test('a claim whose every premise is muted becomes unknown without a model call or substitute evidence', async () => {
  const call = scripted([{outcome: 'Hold', reason: 'invented', need: ''}]);
  const reply = await replayChallenge({input: parseReplayRequest(request({muted: ['pk2']})), call});
  assert.equal(call.calls.length, 0, 'no evidence is left, so the model is not asked to decide');
  const cedar = reply.results.find(r => r.label === 'Cedar');
  assert.equal(cedar.after, NEED_EVIDENCE);
  assert.equal(cedar.status, 'unknown');
  assert.ok(cedar.need.includes('Notes'));
});

test('a model answer that stays on the original outcome is reported as stays, not as a change', async () => {
  const call = scripted([{outcome: 'Prioritize', reason: 'Pipeline evidence still supports a priority.', need: ''}]);
  const reply = await replayChallenge({input: parseReplayRequest(request({muted: ['ex-hiring']})), call});
  assert.equal(reply.results[0].status, 'stays');
});

test('a reason that cites a value the remaining evidence does not state is kept for review, never believed', async () => {
  const call = scripted([{outcome: 'Prioritize', reason: 'Seven open renewals justify the priority.', need: ''}]);
  const reply = await replayChallenge({input: parseReplayRequest(request({muted: ['ex-hiring']})), call});
  assert.equal(reply.results[0].after, NEED_EVIDENCE);
  assert.equal(reply.results[0].status, 'unknown');
  assert.match(reply.results[0].warning, /7|Seven|seven/);
});

test('an outcome outside the approved labels is refused', async () => {
  const call = scripted([{outcome: 'Escalate', reason: 'x', need: ''}]);
  await assert.rejects(
    replayChallenge({input: parseReplayRequest(request({muted: ['ex-hiring']})), call}),
    /not an approved outcome/
  );
});

test('restoring every premise (no muted ids) sends nothing to the model', async () => {
  const call = scripted([{outcome: 'Hold', reason: 'x', need: ''}]);
  const reply = await replayChallenge({input: parseReplayRequest(request()), call});
  assert.equal(call.calls.length, 0);
  assert.deepEqual(reply.results, []);
  assert.equal(reply.unaffected, 3);
});

test('a missing model adapter is refused before any claim is recomputed', async () => {
  await assert.rejects(replayChallenge({input: parseReplayRequest(request({muted: ['ex-hiring']})), call: null}), WorkInputError);
});

// ---------------------------------------------------------------------------
// Compiled conditions for the cohort lens
// ---------------------------------------------------------------------------

test('the compile action returns the approved rule compiler output over the given columns', async () => {
  const headers = ['Invoice', 'Outstanding balance', 'Dispute open'];
  const payload = {
    rules: [
      {clause: 0, match: 'all', outcome: 'Escalate', conditions: [{field: 2, op: 'eq', value: 'Yes'}]},
      {clause: 1, match: 'any', outcome: 'Review', conditions: [{field: 1, op: 'missing', value: ''}, {field: 2, op: 'missing', value: ''}]},
      {clause: 2, match: 'all', outcome: 'Collect', conditions: [{field: 2, op: 'eq', value: 'No'}, {field: 1, op: 'gt', value: '500'}]},
      {clause: 3, match: 'all', outcome: 'Clear', conditions: []}
    ],
    exclusions: [],
    unrepresented: []
  };
  const invoiceRule = {
    name: 'Invoice follow-up',
    instructions: 'If a dispute is open, send to Escalate regardless of the balance. ' +
      'Otherwise, if the outstanding balance or dispute flag is missing, choose Review. ' +
      'If the dispute flag is No and the outstanding balance is more than 500 dollars, choose Collect. ' +
      'All other complete records are Clear.',
    outcomes: ['Escalate', 'Collect', 'Clear', 'Review']
  };
  const call = scripted([payload]);
  const reply = await handleReplay({body: {action: 'compile', rule: invoiceRule, headers}, call});
  assert.equal(call.calls.length, 1);
  assert.equal(reply.table.headers.length, 3);
  const collect = reply.table.rules.find(r => r.outcome === 'Collect');
  assert.equal(collect.when[1].field, 1);
  assert.equal(collect.when[1].op, 'gt');
  assert.ok(reply.description.length >= 2);
});

test('compile refuses a request without column labels', async () => {
  await assert.rejects(handleReplay({body: {action: 'compile', rule, headers: []}, call: scripted([{}])}), WorkInputError);
});
