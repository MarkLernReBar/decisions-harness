// Run from the private copy: node --test prototype/row-decision.test.mjs
//
// The failure this replaces: a compound relational rule was compiled into
// predicates and silently mis-ordered precedence, so a blank owner lost to a
// completed call and joined rows were dropped. These tests hold decideRows to a
// different shape: one bounded label catalog, one tiny choice per entity, and
// facts copied from the caller rather than written by the model.
//
// Unit tests inject a scripted adapter. The acceptance tests at the end run the
// real local Qwen3-4B-Instruct-2507 on the exact two council forms captured in
// docs/design-partners/council-queue-replay-2026-12-04.json (relative to the
// project root) and on the five-entity day-2 renewal request in
// prototype/fixtures/day2-renewal-request.json. Both fixtures are synthetic.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFile, access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {decideRows, explicitLabels, UNKNOWN, MAX_LABELS, ROW_DECISION_VERSION} from './row-decision.mjs';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// Fixtures live with the tests or relative to the project root; no machine or
// thread-storage path is referenced.
const COUNCIL_FILE = new URL('../docs/design-partners/council-queue-replay-2026-12-04.json', import.meta.url);
const DAY2_FILE = new URL('./fixtures/day2-renewal-request.json', import.meta.url);

function parseTable(text) {
  const lines = String(text).trim().split(/\r?\n/);
  const headers = lines[0].split(',').map(value => value.trim());
  return lines.slice(1).filter(Boolean).map(line => {
    const cells = line.split(',');
    const row = {};
    headers.forEach((header, index) => { row[header] = (cells[index] ?? '').trim(); });
    return row;
  });
}

// One source, joined rows: the "separate exports" form of the captured request.
function entitiesFromSources(request) {
  const sources = new Map(request.sources.map(source => [source.id, parseTable(source.text)]));
  const [primaryId, ...relationIds] = [...sources.keys()];
  const primary = sources.get(primaryId);
  const keyOf = row => Object.values(row)[0];
  return primary.map(row => ({
    identity: {[Object.keys(row)[0]]: keyOf(row)},
    record: row,
    refs: [primaryId],
    relations: relationIds.map(sourceId => ({
      // The human source title is what the criteria refer to ("engagement").
      name: request.sources.find(source => source.id === sourceId).title,
      sourceId,
      rows: sources.get(sourceId).filter(candidate => keyOf(candidate) === keyOf(row))
    }))
  }));
}

async function councilForms() {
  const capture = JSON.parse(await readFile(COUNCIL_FILE, 'utf8'));
  const separate = capture.separateExports.request;
  const joined = capture.joinedExport.request;
  return [
    {name: 'separate exports', prompt: separate.prompt, memories: [], entities: entitiesFromSources(separate), expected: capture.expected},
    {
      name: 'joined export',
      prompt: joined.prompt,
      memories: [],
      // The joined form is a single table with the relation already flattened
      // into a column, so every entity has no separate relation.
      entities: parseTable(joined.sources[0].text).map(row => ({
        identity: {'Lead ID': row['Lead ID']},
        record: row,
        refs: [joined.sources[0].id],
        relations: []
      })),
      expected: capture.expected
    }
  ];
}

// The day-2 renewal request exactly as the product received it: the renewal list,
// the deployment snapshot and the operator convention, as three supplied sources.
// The caller (this test) performs the renewal-list-to-deployment join; decideRows
// only decides.
async function renewalCase() {
  const request = JSON.parse(await readFile(DAY2_FILE, 'utf8'));

  // Session ids come from the captured request: src-* is the renewal list,
  // mem-* the operator convention, cnn-* the current deployment snapshot.
  const renewalSource = request.sources.find(source => !source.capabilityId);
  const memorySource = request.sources.find(source => String(source.capabilityId).startsWith('mem-'));
  const deploymentSource = request.sources.find(source => String(source.capabilityId).startsWith('cnn-'));
  assert.ok(renewalSource && memorySource && deploymentSource, 'the fixture names all three sources');

  const renewals = parseTable(renewalSource.text);
  const deployment = parseTable(deploymentSource.text);

  // The fixture is the day-2 case: five renewal sites, four current deployment
  // rows, and a convention that separates blank from absent.
  assert.deepEqual(renewals.map(row => row.site_id), ['site_a', 'site_b', 'site_c', 'site_z', 'site_e']);
  assert.deepEqual(deployment.map(row => [row['Site ID'], row.Status]),
    [['site_a', 'pending'], ['site_b', 'verified'], ['site_c', ''], ['site_d', 'verified']]);
  assert.match(memorySource.text, /blank status is unknown/i);
  assert.match(memorySource.text, /no current deployment row is absent/i);

  return {
    prompt: request.prompt,
    memories: [{name: memorySource.title, text: memorySource.text}],
    sources: {renewal: renewalSource.id, deployment: deploymentSource.id},
    entities: renewals.map(row => ({
      identity: {site_id: row.site_id},
      record: row,
      refs: [renewalSource.id],
      relations: [{
        name: deploymentSource.title,
        sourceId: deploymentSource.id,
        rows: deployment.filter(candidate => candidate['Site ID'] === row.site_id)
      }]
    }))
  };
}

// ---------------------------------------------------------------------------
// Scripted adapter (unit tests only; the product never fabricates a reply)
// ---------------------------------------------------------------------------

function scripted(handler) {
  const calls = [];
  return {
    calls,
    async complete(request) {
      calls.push(request);
      return {content: JSON.stringify(await handler(request, calls.length)), tokens: 0};
    }
  };
}

// The catalog call is JSON; the decision call lays the record out as readable
// lines, so these tests read the lines they need rather than re-parsing JSON.
function catalogPayload(request) {
  return JSON.parse(request.messages.at(-1).content);
}

function identityOf(request) {
  const match = /^Identity\n\s+([^:\n]+): (.*)$/m.exec(request.messages.at(-1).content);
  assert.ok(match, 'the decision request has an identity line');
  return match[2].trim();
}

const CRITERIA = 'Use the labels Assign, Follow up, Covered and show the evidence for each row.';

const SIMPLE_ENTITIES = [
  {identity: {id: 'A-1'}, record: {owner: '', age: 18}, refs: ['crm'], relations: [{name: 'calls', sourceId: 'activity', rows: [{status: 'Completed'}]}]},
  {identity: {id: 'A-2'}, record: {owner: 'Kai', age: 20}, refs: ['crm'], relations: [{name: 'calls', sourceId: 'activity', rows: [{status: 'Scheduled'}]}]},
  {identity: {id: 'A-3'}, record: {owner: 'Mira', age: 6}, refs: ['crm'], relations: []}
];

// ---------------------------------------------------------------------------
// Unit: labels, catalog, and the choice schema
// ---------------------------------------------------------------------------

test('explicit labels are reused verbatim and quoted field names are not labels', () => {
  assert.deepEqual(explicitLabels('Use the labels Assign, Follow up, Covered and show the evidence for each row.'),
    ['Assign', 'Follow up', 'Covered']);
  const withField = 'Read the "Assigned owner" column, then use the labels Assign, Follow up, Covered.';
  assert.deepEqual(explicitLabels(withField), ['Assign', 'Follow up', 'Covered']);
  assert.deepEqual(explicitLabels('The dispositions are Hold, Review.'), ['Hold', 'Review']);
});

test('explicit labels need no catalog call and drive one tiny choice per entity', async () => {
  const choices = {'A-1': 'assign', 'A-2': 'follow-up', 'A-3': 'covered'};
  const call = scripted(request => ({reason: 'Read from the supplied row.', choice: choices[identityOf(request)]}));
  const result = await decideRows({prompt: CRITERIA, entities: SIMPLE_ENTITIES, call});
  assert.deepEqual(result.catalog, [
    {id: 'assign', label: 'Assign'},
    {id: 'follow-up', label: 'Follow up'},
    {id: 'covered', label: 'Covered'}
  ]);
  assert.deepEqual(result.rows.map(row => row.outcome), ['Assign', 'Follow up', 'Covered']);
  assert.equal(call.calls.length, SIMPLE_ENTITIES.length, 'no catalog call is spent when the labels are explicit');
  for (const request of call.calls) {
    assert.deepEqual(request.schema.properties.choice.enum, ['assign', 'follow-up', 'covered', UNKNOWN]);
  }
});

test('a record with no evidence is unknown without a model call', async () => {
  const call = scripted(() => assert.fail('the model must not be asked about an empty record'));
  const result = await decideRows({
    prompt: CRITERIA,
    entities: [{identity: {id: 'EMPTY'}, record: {status: ''}, refs: ['snapshot'], relations: [{name: 'deployment', sourceId: 'deployment', rows: []}]}],
    call
  });
  assert.equal(call.calls.length, 0);
  assert.equal(result.rows[0].unknown, true);
  assert.equal(result.rows[0].outcome, null);
  assert.equal(result.rows[0].outcomeId, null);
  assert.deepEqual(result.rows[0].refs, ['snapshot', 'deployment']);
});

test('the unknown sentinel is never mapped onto a catalog label', async () => {
  const call = scripted(() => ({reason: 'The status cell is blank.', choice: UNKNOWN}));
  const result = await decideRows({
    prompt: CRITERIA,
    entities: [{identity: {id: 'A-9'}, record: {owner: 'Kai', status: ''}, refs: ['s'], relations: []}],
    call
  });
  assert.equal(result.rows[0].unknown, true);
  assert.equal(result.rows[0].outcome, null);
  // The row's reason is assembled, never the model's comparison text.
  assert.doesNotMatch(result.rows[0].reason, /status cell is blank/);
  assert.match(result.rows[0].reason, /No catalog label was supported/);
});

test('facts and refs are copied verbatim from the input, never written by the model', async () => {
  const call = scripted(() => ({reason: 'MODEL-PROSE-MARKER: the model wrote this.', choice: 'covered'}));
  const entities = [{
    identity: {site_id: 'site_b'},
    record: {status: 'verified', amount: 36000},
    refs: ['renewals', 'renewals'],
    relations: [{name: 'deployment', sourceId: 'deployment', rows: [{status: 'verified', observed_at: '2026-12-10T09:00:00Z'}]}]
  }];
  const result = await decideRows({prompt: CRITERIA, entities, call});
  assert.deepEqual(result.rows[0].refs, ['renewals', 'deployment']);
  assert.doesNotMatch(result.rows[0].reason, /MODEL-PROSE-MARKER/, 'model prose never reaches the row');
  assert.match(result.rows[0].reason, /^Covered/, 'the reason starts with the chosen label');
  assert.deepEqual(result.rows[0].facts, [
    {field: 'site_id', value: 'site_b', source: 'renewals', relation: ''},
    {field: 'status', value: 'verified', source: 'renewals', relation: ''},
    {field: 'amount', value: 36000, source: 'renewals', relation: ''},
    {field: 'status', value: 'verified', source: 'deployment', relation: 'deployment'},
    {field: 'observed_at', value: '2026-12-10T09:00:00Z', source: 'deployment', relation: 'deployment'}
  ]);
});

test('a generated catalog is bounded, deduplicated, and keeps model meaning private', async () => {
  const call = scripted(request => {
    if (request.schema.properties.labels) {
      return {
        labels: [
          {label: 'Clear', meaning: 'The record is current.', field: ''},
          {label: 'Not clear', meaning: 'The record is not current.', field: ''},
          {label: 'Unknown', meaning: 'No current row.', field: ''},
          {label: 'clear', meaning: 'duplicate', field: ''}
        ],
        fallback: {label: 'Not clear', meaning: 'The record is not current.', field: ''}
      };
    }
    const allowed = request.schema.properties.choice.enum;
    const wanted = identityOf(request) === 'B-1' ? 'clear' : 'not-clear';
    return {reason: 'Decided from the current row.', choice: allowed.includes(wanted) ? wanted : allowed[0]};
  });
  const result = await decideRows({
    prompt: 'Check each site against its current state and say whether we can clear it.',
    memories: ['Never reuse an earlier snapshot.'],
    entities: [
      {identity: {id: 'B-1'}, record: {status: 'verified'}, refs: ['d'], relations: []},
      {identity: {id: 'B-2'}, record: {status: 'pending'}, refs: ['d'], relations: []}
    ],
    call
  });
  assert.deepEqual(result.catalog, [
    {id: 'clear', label: 'Clear'},
    {id: 'not-clear', label: 'Not clear'},
    {id: 'unknown', label: 'Unknown'}
  ]);
  assert.equal(call.calls.length, 3);
  assert.equal(result.stats.calls, 3);
  assert.equal(result.rows[0].outcome, 'Clear');
  assert.equal(result.rows[1].outcome, 'Not clear');
  const catalogRequest = catalogPayload(call.calls[0]);
  assert.equal(catalogRequest.criteria, 'Check each site against its current state and say whether we can clear it.');
  assert.deepEqual(catalogRequest.saved_conventions, [{name: 'Saved convention 1', text: 'Never reuse an earlier snapshot.'}]);
});

test('an unreadable catalog gets one repair attempt, then a clear failure', async () => {
  let catalogCalls = 0;
  const repairing = scripted(request => {
    if (request.schema.properties.labels) {
      catalogCalls += 1;
      if (catalogCalls === 1) return {labels: 'not-an-array'};
      return {
        labels: [
          {label: 'Ready', meaning: 'r', field: ''},
          {label: 'Blocked', meaning: 'b', field: ''}
        ],
        fallback: {label: '', meaning: '', field: ''}
      };
    }
    return {reason: 'Grounded.', choice: 'ready'};
  });
  const result = await decideRows({
    prompt: 'Say whether each record is ready.',
    entities: [{identity: {id: 'C-1'}, record: {state: 'go'}, refs: ['s'], relations: []}],
    call: repairing
  });
  assert.equal(catalogCalls, 2);
  assert.equal(result.rows[0].outcome, 'Ready');

  const broken = scripted(() => ({labels: 'still-not-an-array'}));
  await assert.rejects(
    decideRows({prompt: 'Say whether each record is ready.', entities: [{identity: {id: 'C-1'}, record: {state: 'go'}}], call: broken}),
    /catalog/i
  );
});

test('a choice outside the catalog is retried once and then rejected', async () => {
  let calls = 0;
  const call = scripted(() => { calls += 1; return {reason: 'x', choice: 'invented-label'}; });
  await assert.rejects(
    decideRows({prompt: CRITERIA, entities: [{identity: {id: 'D-1'}, record: {state: 'go'}, refs: ['s'], relations: []}], call}),
    /outside the catalog/
  );
  assert.equal(calls, 2, 'one repair attempt only');
});

test('a reply cut off at the token limit is repaired once, and the row reason stays assembled', async () => {
  let calls = 0;
  const call = scripted(() => {
    calls += 1;
    if (calls === 1) throw new Error('The model stopped before finishing the reply (length).');
    return {reason: 'MODEL-PROSE-MARKER', choice: 'assign'};
  });
  const result = await decideRows({prompt: CRITERIA, entities: SIMPLE_ENTITIES.slice(0, 1), call});
  assert.equal(calls, 2, 'one repair attempt');
  assert.equal(result.rows[0].outcome, 'Assign');
  assert.doesNotMatch(result.rows[0].reason, /MODEL-PROSE-MARKER/);
  assert.match(result.rows[0].reason, /criterion 1/, 'the reason quotes the operator criterion that assigns the label');
  assert.match(result.rows[0].reason, /age 18/, 'the reason cites the caller\'s facts verbatim');
});

test('malformed identifiers and oversized label lists fail loudly', async () => {
  const call = scripted(() => ({choice: 'x', reason: 'x'}));
  await assert.rejects(decideRows({prompt: CRITERIA, entities: [{record: {id: 'X'}}], call}), /identity/);
  await assert.rejects(decideRows({prompt: CRITERIA, entities: [], call}), /non-empty/);
  await assert.rejects(
    decideRows({
      prompt: 'Use the labels ' + Array.from({length: MAX_LABELS + 1}, (_, index) => 'L' + index).join(', ') + '.',
      entities: [{identity: {id: 'E-1'}, record: {v: 'x'}}],
      call
    }),
    /at most 6/
  );
});

const GROUNDED = 'A blank owner takes precedence: Assign even if the lead has been called. '
  + 'If an owned lead is older than 12 hours and has no completed outbound call in engagement, mark Follow up. '
  + 'Otherwise mark Covered. Use the labels Assign, Follow up, Covered.';

const groundedEntity = (id, owner, age, rows) => ({
  identity: {'Lead ID': id},
  record: {'Assigned owner': owner, 'Age hours': String(age)},
  refs: ['crm'],
  relations: [{name: 'engagement', sourceId: 'activity', rows}]
});

test('a label whose stated clause contradicts the observed field is removed before deciding', async () => {
  const seen = [];
  const call = scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    seen.push(allowed);
    return {reason: 'x', choice: allowed.includes('assign') ? 'assign' : 'covered'};
  });
  const result = await decideRows({
    prompt: GROUNDED,
    entities: [groundedEntity('G-1', 'Kai', 20, [{Activity: 'Outbound call', Status: 'Scheduled'}])],
    call
  });
  assert.equal(result.rows[0].outcome, 'Covered', 'a non-blank owner cannot satisfy the blank-owner clause');
  assert.equal(seen.length, 1, 'the contradicted label is removed before the model is asked');
  assert.equal(seen[0].includes('assign'), false);
  const refused = result.rows[0].rejected.find(check => check.op === 'blank');
  assert.equal(refused.field, 'Assigned owner');
  assert.equal(refused.value, 'Kai');
  assert.equal(refused.holds, false);
  assert.match(refused.clause, /blank owner/i);
});

test('the label-list sentence does not outrank the sentence that assigns the label', async () => {
  const prompt = 'A blank contact takes precedence: Park. '
    + 'If a contact is older than 5 days and has no approval, mark Chase. '
    + 'Otherwise mark Keep. Use the labels Park, Chase, Keep.';
  const call = scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    return {reason: 'x', choice: allowed.includes('park') ? 'park' : 'keep'};
  });
  const result = await decideRows({
    prompt,
    entities: [{identity: {id: 'X-1'}, record: {contact: 'Dana', days: '2'}, refs: ['s'], relations: []}],
    call
  });
  assert.equal(result.rows[0].outcome, 'Keep');
  const refused = result.rows[0].rejected.find(check => check.outcomeId === 'park');
  assert.equal(refused.field, 'contact');
  assert.equal(refused.value, 'Dana');
  assert.equal(refused.holds, false);
  assert.match(result.rows[0].reason, /criterion 3/, 'the reason cites the sentence that assigns Keep');
});

test('onDecision streams each finished row in order, unknown included, without changing the result', async () => {
  const entities = [
    {identity: {id: 'S-1'}, record: {state: 'ready'}, refs: ['a'], relations: []},
    {identity: {id: 'S-2'}, record: {state: ''}, refs: ['b'], relations: []},
    {identity: {id: 'S-3'}, record: {state: 'ready'}, refs: ['c'], relations: []}
  ];
  const enums = [];
  const call = scripted(request => {
    enums.push(request.schema.properties.choice.enum.join(','));
    const allowed = request.schema.properties.choice.enum;
    return {reason: 'x', choice: allowed.includes('assign') ? 'assign' : 'covered'};
  });
  const events = [];
  const streamed = await decideRows({
    prompt: CRITERIA,
    entities,
    call,
    onDecision: (index, decision) => events.push({index, decision})
  });
  // One catalog for the whole run: every decision request offers the same ids.
  assert.equal(new Set(enums).size, 1, 'one catalog is used for all rows');
  assert.deepEqual(events.map(event => event.index), [0, 1, 2], 'one call per input entity, in order');
  assert.deepEqual(events.map(event => event.decision.identity.id), ['S-1', 'S-2', 'S-3']);
  assert.deepEqual(events.map(event => event.decision.unknown), [false, true, false], 'unknown rows stream too');
  assert.equal(events[0].decision, streamed.rows[0], 'the sink receives the returned row object');
  assert.equal(events[2].decision, streamed.rows[2]);

  const plain = await decideRows({prompt: CRITERIA, entities, call: scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    return {reason: 'x', choice: allowed.includes('assign') ? 'assign' : 'covered'};
  })});
  const stable = row => ({
    identity: row.identity, outcome: row.outcome, outcomeId: row.outcomeId, unknown: row.unknown,
    reason: row.reason, refs: row.refs, facts: row.facts, checks: row.checks, rejected: row.rejected
  });
  assert.deepEqual(streamed.rows.map(stable), plain.rows.map(stable), 'streaming does not change the result');
  assert.deepEqual(streamed.catalog, plain.catalog);

  await assert.rejects(
    decideRows({prompt: CRITERIA, entities, call: scripted(() => ({reason: 'x', choice: 'covered'})), onDecision: 'no'}),
    /onDecision must be a function/
  );
});

test('onStart names each record as its decision begins, in schedule order, before that row is published', async () => {
  const entities = [
    {identity: {id: 'S-1'}, record: {state: 'ready'}, refs: ['a'], relations: []},
    {identity: {id: 'S-2'}, record: {state: ''}, refs: ['b'], relations: []},
    {identity: {id: 'S-3'}, record: {state: 'ready'}, refs: ['c'], relations: []}
  ];
  const call = scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    return {reason: 'x', choice: allowed.includes('assign') ? 'assign' : 'covered'};
  });
  const trail = [];
  // A schedule that takes the last waiting record first, the way a steering amendment can.
  const schedule = {pick: pending => pending[pending.length - 1]};
  const result = await decideRows({
    prompt: CRITERIA, entities, call, schedule,
    onStart: index => trail.push('start ' + index),
    onDecision: index => trail.push('done ' + index)
  });
  assert.deepEqual(trail, ['start 2', 'done 2', 'start 1', 'done 1', 'start 0', 'done 0'],
    'every record starts once, in the scheduled order, and is published only after it started');
  assert.equal(result.rows.length, 3);
  // The record with no evidence is decided without a model call, and it still starts first.
  assert.equal(result.rows[1].unknown, true);

  await assert.rejects(
    decideRows({prompt: CRITERIA, entities, call, onStart: 'no'}),
    /onStart must be a function/
  );
});

test('a conditional that contains a status noun and two labels still binds', async () => {
  const prompt = 'If payment status is closed mark Hold, otherwise Review. Use the labels Hold, Review.';
  const call = scripted(request => {
    const body = request.messages.at(-1).content;
    return {reason: 'x', choice: /status: closed/.test(body) ? 'hold' : 'review'};
  });
  const result = await decideRows({
    prompt,
    entities: [
      {identity: {id: 'P-1'}, record: {status: 'closed'}, refs: ['s'], relations: []},
      {identity: {id: 'P-2'}, record: {status: 'open'}, refs: ['s'], relations: []}
    ],
    call
  });
  assert.deepEqual(result.rows.map(row => row.outcome), ['Hold', 'Review']);
  assert.match(result.rows[0].reason, /criterion 1/, 'the conditional sentence is the binding');
  assert.doesNotMatch(result.rows[0].reason, /Use the labels/, 'the label list is not the binding');
});

test('a numeric threshold in the clause is signed against the observed value', async () => {
  const call = scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    if (allowed.includes('follow-up')) return {reason: 'x', choice: 'follow-up'};
    if (allowed.includes('assign')) return {reason: 'x', choice: 'assign'};
    return {reason: 'x', choice: 'covered'};
  });
  const result = await decideRows({
    prompt: GROUNDED,
    entities: [groundedEntity('G-2', 'Mira', 6, [])],
    call
  });
  assert.equal(result.rows[0].outcome, 'Covered', 'age 6 does not satisfy older-than-12');
  const age = result.rows[0].rejected.find(check => check.field === 'Age hours');
  assert.equal(age.value, '6');
  assert.equal(age.threshold, 12);
  assert.equal(age.op, 'greater-than');
  assert.equal(age.holds, false);
});

test('a passing clause keeps its signed values on the row', async () => {
  const call = scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    return {reason: 'x', choice: allowed.includes('follow-up') ? 'follow-up' : 'covered'};
  });
  const result = await decideRows({
    prompt: GROUNDED,
    entities: [groundedEntity('G-3', 'Kai', 20, [{Activity: 'Outbound call', Status: 'Scheduled'}])],
    call
  });
  assert.equal(result.rows[0].outcome, 'Follow up');
  const age = result.rows[0].checks.find(check => check.field === 'Age hours');
  assert.deepEqual({value: age.value, op: age.op, threshold: age.threshold, holds: age.holds},
    {value: '20', op: 'greater-than', threshold: 12, holds: true});
  // A scheduled row states the concept in another word, so literal absence is
  // inconclusive rather than proof; the row carries no absent check.
  assert.equal(result.rows[0].checks.some(check => check.op === 'absent'), false);
});

test('a completed row contradicts "no completed outbound call", so that label is refused', async () => {
  const call = scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    if (allowed.includes('follow-up')) return {reason: 'x', choice: 'follow-up'};
    return {reason: 'x', choice: 'covered'};
  });
  const result = await decideRows({
    prompt: GROUNDED,
    entities: [groundedEntity('G-4', 'Ren', 18, [{Activity: 'Outbound call', Status: 'Completed'}])],
    call
  });
  assert.equal(result.rows[0].outcome, 'Covered');
  const absent = result.rows[0].rejected.find(check => check.op === 'absent');
  assert.equal(absent.holds, false);
  assert.match(absent.field, /completed outbound call/i);
});

const CALL_CRITERIA = 'If a ticket is older than 12 hours and has no completed phone call, mark Follow up. '
  + 'Otherwise mark Covered. Use the labels Follow up, Covered.';

function callCase(activity, state, extra = {}) {
  return {
    identity: {id: 'C-1'},
    record: {'Age hours': '20', ...extra},
    refs: ['crm'],
    relations: [{name: 'engagement', sourceId: 'eng', rows: [{Activity: activity, State: state}]}]
  };
}

async function decideCall(entity, prompt = CALL_CRITERIA) {
  const call = scripted(request => {
    const allowed = request.schema.properties.choice.enum;
    return {reason: 'x', choice: allowed.includes('follow-up') ? 'follow-up' : (allowed[0] ?? 'covered')};
  });
  return decideRows({prompt, entities: [entity], call});
}

test('a completed action is bound to the activity and state on the same row', async () => {
  const done = await decideCall(callCase('Phone', 'Done'));
  assert.equal(done.rows[0].outcome, 'Covered', 'Phone + Done contradicts "no completed phone call"');
  const refused = done.rows[0].rejected.find(check => check.op === 'absent');
  assert.deepEqual({value: refused.value, holds: refused.holds}, {value: 'Phone Done', holds: false});

  const planned = await decideCall(callCase('Phone', 'Planned'));
  assert.equal(planned.rows[0].outcome, 'Follow up', 'Planned never satisfies a completed call');
  assert.equal(planned.rows[0].rejected.some(check => check.op === 'absent'), false);

  const survey = await decideCall(callCase('Phone survey', 'Done'));
  assert.equal(survey.rows[0].outcome, 'Follow up', 'a different activity is not a phone call');
  const email = await decideCall(callCase('Email', 'Done'));
  assert.equal(email.rows[0].outcome, 'Follow up', 'an unrelated activity is not a phone call');
});

test('only a named state field completes an action', async () => {
  const ownerDone = await decideCall(callCase('Phone', 'Planned', {Owner: 'Done'}));
  assert.equal(ownerDone.rows[0].outcome, 'Follow up', 'a "Done" value in a non-state field completes nothing');
  assert.equal(ownerDone.rows[0].rejected.some(check => check.op === 'absent'), false);
});

test('two plausible state columns cannot prove completion by their order', async () => {
  const entity = callCase('Phone', 'Planned');
  entity.relations[0].rows[0] = {'Case status': 'Done', Activity: 'Phone', State: 'Planned', Owner: 'Done'};
  const decision = await decideCall(entity);
  assert.equal(decision.rows[0].rejected.some(check => check.op === 'absent'), false);
});

test('every extra qualifier in the criterion must be present on the row', async () => {
  const prompt = CALL_CRITERIA.replace('no completed phone call', 'no completed outbound phone call');
  const phoneOnly = await decideCall(callCase('Phone', 'Done'), prompt);
  assert.equal(phoneOnly.rows[0].outcome, 'Follow up', 'Phone lacks the outbound qualifier');
  const outbound = await decideCall(callCase('Outbound phone call', 'Done'), prompt);
  assert.equal(outbound.rows[0].outcome, 'Covered');
  assert.equal(outbound.rows[0].rejected.some(check => check.op === 'absent' && check.holds === false), true);
});

test('an aborted request throws instead of answering', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    decideRows({prompt: CRITERIA, entities: [{identity: {id: 'F-1'}, record: {v: 'x'}}], call: scripted(() => ({})), signal: controller.signal}),
    /cancelled/
  );
});

// ---------------------------------------------------------------------------
// Acceptance: real local Qwen3-4B-Instruct-2507
//
// Own isolated llama-server on an ephemeral port with a token minted here. The
// cached binary and weights are the ones the prototype already uses; nothing is
// downloaded and no other server's port, token or credentials are read.
// ---------------------------------------------------------------------------

const MODEL_DIR = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const BINARY = join(MODEL_DIR, 'llama-b12962', 'llama-server');
const WEIGHTS = join(MODEL_DIR, 'answer4.gguf');
const ALIAS = 'Qwen3-4B-Instruct-2507';
const HOST = '127.0.0.1';

async function freezeStamp() {
  const source = await readFile(new URL('./row-decision.mjs', import.meta.url));
  const sha = createHash('sha256').update(source).digest('hex');
  return ROW_DECISION_VERSION + ' sha256=' + sha;
}

async function modelReady() {
  if (process.env.ROW_DECISION_LIVE !== '1') return false;
  for (const path of [BINARY, WEIGHTS]) {
    if (!await access(path).then(() => true, () => false)) return false;
  }
  return true;
}

async function startModel() {
  const probe = createServer();
  await new Promise((ok, bad) => { probe.once('error', bad); probe.listen(0, HOST, ok); });
  const port = probe.address().port;
  await new Promise(ok => probe.close(ok));
  const apiKey = randomUUID();
  const child = spawn(BINARY, [
    '-m', WEIGHTS, '--alias', ALIAS, '--host', HOST, '--port', String(port),
    '--api-key', apiKey, '-c', '4096', '-np', '1'
  ], {stdio: 'ignore'});
  const base = 'http://' + HOST + ':' + port;
  let startupError;
  child.once('error', error => { startupError = error; });
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (startupError || child.exitCode !== null) throw startupError ?? new Error('The local model exited while starting.');
    const health = await fetch(base + '/health', {headers: {Authorization: 'Bearer ' + apiKey}}).catch(() => null);
    if (health?.ok) break;
    if (attempt === 199) throw new Error('The local model did not start in time.');
    await new Promise(ok => setTimeout(ok, 250));
  }

  async function complete({messages, schema, maxTokens}, signal) {
    const response = await fetch(base + '/v1/chat/completions', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey},
      body: JSON.stringify({
        model: ALIAS, messages, temperature: 0, max_tokens: maxTokens,
        response_format: {type: 'json_schema', json_schema: {name: 'row_decision', strict: true, schema}}
      }),
      signal
    });
    if (!response.ok) throw new Error('Inference failed (' + response.status + ') ' + (await response.text()).slice(0, 200));
    const reply = await response.json();
    const choice = reply.choices?.[0];
    if (choice?.finish_reason !== 'stop' || !choice.message?.content?.trim()) {
      throw new Error('The model stopped before finishing the reply (' + choice?.finish_reason + ').');
    }
    return {content: choice.message.content, tokens: reply.usage?.completion_tokens || 0};
  }

  return {
    call: {complete},
    async stop() {
      child.kill('SIGTERM');
      await new Promise(ok => {
        if (child.exitCode !== null) return ok();
        child.once('exit', ok);
        setTimeout(() => { child.kill('SIGKILL'); ok(); }, 3000);
      });
    }
  };
}

function cellsOf(result) {
  return Object.fromEntries(result.rows.map(row => [Object.values(row.identity)[0], row.outcome ?? '(unknown)']));
}

test('acceptance: both captured council forms decide the four expected cells', {timeout: 300000}, async t => {
  if (!await modelReady()) return t.skip('the cached local Qwen weights are not available');
  console.log('[acceptance] frozen ' + await freezeStamp());
  const model = await startModel();
  try {
    const forms = await councilForms();
    for (const form of forms) {
      const started = Date.now();
      const result = await decideRows({prompt: form.prompt, memories: form.memories, entities: form.entities, call: model.call});
      const cells = cellsOf(result);
      console.log('\n[acceptance] council / ' + form.name + ' — ' + (Date.now() - started) + ' ms, '
        + result.stats.calls + ' calls, ' + result.stats.tokens + ' completion tokens');
      console.log('[acceptance] catalog ' + JSON.stringify(result.catalog));
      for (const row of result.rows) {
        console.log('[acceptance]   ' + Object.values(row.identity)[0] + ' | ' + (row.outcome ?? '(unknown)')
          + ' | ' + row.ms + ' ms | ' + row.reason);
        if (row.rejected.length) console.log('[acceptance]     refused ' + JSON.stringify(row.rejected));
      }
      assert.deepEqual(cells, form.expected, form.name + ' cells: ' + JSON.stringify(cells));
      assert.deepEqual(result.catalog.map(entry => entry.label), ['Assign', 'Follow up', 'Covered']);
      assert.equal(result.stats.calls, form.entities.length, 'explicit labels cost no catalog call');

      // Signed, checkable values on both datasets, not just the label text.
      const byLead = new Map(result.rows.map(row => [row.identity['Lead ID'], row]));
      for (const row of result.rows) {
        assert.equal(row.checks.every(check => check.supports), true, row.identity['Lead ID'] + ' checks support the outcome');
        assert.equal(row.rejected.every(check => check.outcomeId !== row.outcomeId), true,
          row.identity['Lead ID'] + ' never rejects the outcome it returned');
      }
      const followUpChecks = byLead.get('L-402').checks;
      const age = followUpChecks.find(check => check.field === 'Age hours');
      assert.deepEqual({value: age.value, op: age.op, threshold: age.threshold, holds: age.holds},
        {value: '20', op: 'greater-than', threshold: 12, holds: true});
      const absence = followUpChecks.find(check => check.op === 'absent');
      if (form.name === 'joined export') {
        assert.equal(absence.holds, true, 'the column states No');
        assert.equal(absence.field, 'Completed outbound call');
        assert.equal(absence.value, 'No');
      } else {
        // A scheduled row states the concept in another word: inconclusive, not proof.
        assert.equal(absence, undefined);
      }
      const assignCheck = byLead.get('L-403').checks.find(check => check.op === 'blank');
      assert.equal(assignCheck.field, 'Assigned owner');
      assert.equal(assignCheck.value, '');
      assert.equal(assignCheck.holds, true, 'L-403 owner is blank');
      const refusedFor404 = byLead.get('L-404').rejected.find(check => check.field === 'Age hours');
      if (refusedFor404) {
        assert.equal(refusedFor404.value, '6');
        assert.equal(refusedFor404.threshold, 12);
        assert.equal(refusedFor404.holds, false);
      }
    }
  } finally {
    await model.stop();
  }
});

test('acceptance: five renewal entities decide against the stated rule', {timeout: 300000}, async t => {
  if (!await modelReady()) return t.skip('the cached local Qwen weights are not available');
  console.log('[acceptance] frozen ' + await freezeStamp());
  const model = await startModel();
  try {
    const renewal = await renewalCase();
    const started = Date.now();
    const result = await decideRows({
      prompt: renewal.prompt, memories: renewal.memories, entities: renewal.entities, call: model.call
    });
    const elapsed = Date.now() - started;
    const cells = cellsOf(result);
    console.log('\n[acceptance] renewal / 5 entities — ' + elapsed + ' ms, ' + result.stats.calls + ' calls, '
      + result.stats.tokens + ' completion tokens');
    console.log('[acceptance] catalog ' + JSON.stringify(result.catalog));
    for (const row of result.rows) {
      const facts = row.facts.filter(fact => fact.field === 'status').map(fact => fact.source + '=' + fact.value);
      console.log('[acceptance]   ' + Object.values(row.identity)[0] + ' | ' + (row.outcome ?? '(unknown)')
        + ' | ' + row.ms + ' ms | status ' + JSON.stringify(facts) + ' | ' + row.reason);
      if (row.rejected.length) console.log('[acceptance]     refused ' + JSON.stringify(row.rejected));
      if (row.checks.length) console.log('[acceptance]     checks ' + JSON.stringify(row.checks));
    }

    const bySite = new Map(result.rows.map(row => [row.identity.site_id, row]));
    const statuses = siteId => bySite.get(siteId).facts
      .filter(fact => fact.source === renewal.sources.deployment && fact.field === 'Status')
      .map(fact => fact.value);

    // The exact day-2 states: pending is pending, verified is verified, blank is
    // blank, and a site with no current row cites no deployment row at all.
    assert.deepEqual(statuses('site_a'), ['pending'], 'site_a must preserve pending, not be flattened to unknown');
    assert.deepEqual(statuses('site_b'), ['verified']);
    assert.deepEqual(statuses('site_c'), ['']);
    assert.deepEqual(statuses('site_z'), []);
    assert.deepEqual(statuses('site_e'), []);

    const positive = bySite.get('site_b');
    assert.equal(positive.unknown, false, 'the verified current row must not be unknown');
    const NEGATIVE = /\b(?:not|cannot|can't|unclear|blocked|unknown|absent|missing)\b/i;
    assert.match(positive.outcome ?? '', /clear/i, 'site_b must carry the clearing label');
    assert.doesNotMatch(positive.outcome ?? '', NEGATIVE, 'site_b must be the positive clearing label');

    for (const notClear of ['site_a', 'site_c', 'site_z', 'site_e']) {
      const row = bySite.get(notClear);
      assert.notEqual(row.outcomeId, positive.outcomeId, notClear + ' must not carry the clearing label');
      assert.equal(row.unknown || !/clear/i.test(row.outcome ?? '') || NEGATIVE.test(row.outcome ?? ''), true,
        notClear + ' must not read as the positive clearing label');
    }
    // Every returned label is checked against typed values, and every row shows
    // the values that decided it.
    for (const row of result.rows) {
      assert.equal(row.checks.every(check => check.supports), true, Object.values(row.identity)[0] + ' checks support the outcome');
      assert.equal(row.rejected.every(check => check.outcomeId !== row.outcomeId), true,
        Object.values(row.identity)[0] + ' never rejects the outcome it returned');
    }
    // The catalog wording varies between runs, but the signed reading of the
    // status must not: site_a's pending value is what refuses the clearing and
    // unknown labels, and site_b's verified value is what supports it.
    const signedPending = bySite.get('site_a').rejected.find(check => check.value === 'pending');
    assert.ok(signedPending, 'site_a is read as pending, never blank or verified');
    assert.equal(signedPending.holds, false);
    const clearedCheck = bySite.get('site_b').checks.find(check => check.op === 'equals');
    if (clearedCheck) {
      assert.deepEqual({value: clearedCheck.value, threshold: clearedCheck.threshold, holds: clearedCheck.holds},
        {value: 'verified', threshold: 'verified', holds: true});
    }
    assert.equal(bySite.get('site_c').checks.some(check => check.op === 'blank' && check.value === '' && check.holds), true);
    assert.equal(bySite.get('site_z').checks.some(check => check.op === 'absent' && check.holds), true);

    // Blank and absent are their own answers, not a pass and not each other's
    // evidence: blank names the blank cell, absent names the missing row.
    const blank = bySite.get('site_c');
    assert.equal(blank.unknown || /unknown|blank/i.test(blank.outcome ?? ''), true,
      'site_c is blank, so it must read unknown; got ' + blank.outcome);
    for (const siteId of ['site_z', 'site_e']) {
      const row = bySite.get(siteId);
      assert.equal(row.unknown || /absent|unknown|missing|no current/i.test(row.outcome ?? ''), true,
        siteId + ' has no current row, so it must read absent/unknown; got ' + row.outcome);
      assert.equal(row.facts.some(fact => fact.source === renewal.sources.deployment), false,
        siteId + ' has no deployment row, so no deployment value may be cited');
    }
    console.log('[acceptance] cells ' + JSON.stringify(cells));
  } finally {
    await model.stop();
  }
});
