import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {premisesOf as serverPremises, mutedClosure as serverClosure} from './decision-replay.mjs';

const require = createRequire(import.meta.url);

// The browser script is a classic script. Under CommonJS its pure core is exported.
// Registration is tested separately with a registry stub installed before loading it.
const lens = require('./decision-lens.js');

// The trial cohort: an otherwise eligible account with nine seats sits just outside a
// ten-seat threshold; one account has no seat count at all.
const cohortObject = {
  title: 'Trial cohort',
  kind: 'Worklist',
  fields: ['Account', 'Seats', 'Region'],
  rows: [
    {cells: ['Acme', '12', 'North'], sources: []},
    {cells: ['Birch', '9', 'North'], sources: []},
    {cells: ['Cedar', '', 'North'], sources: []},
    {cells: ['Delta', 'n/a', 'North'], sources: []},
    {cells: ['Ember', '4', 'South'], sources: []},
    {cells: ['Fern', '15', 'South'], sources: []},
    {cells: ['Gale', '', 'South'], sources: []}
  ],
  notes: [],
  blocks: []
};

function seats(op, value) {
  return {id: 'seats', field: 'Seats', op, value, source: 'operator'};
}
function region(value) {
  return {id: 'region', field: 'Region', op: 'eq', value, source: 'operator'};
}

test('an account with nine seats is a near miss of a ten-seat threshold; its missing neighbour is unknown', () => {
  const result = lens.evaluateCohort(cohortObject, [seats('gte', 10)]);
  const status = Object.fromEntries(result.rows.map(r => [r.label, r.status]));
  assert.equal(status.Birch, 'near', 'nine seats misses exactly the seat condition');
  assert.equal(status.Acme, 'included');
  assert.equal(status.Cedar, 'unknown', 'a blank seat count is unknown, never a failure');
  assert.equal(status.Delta, 'unknown', 'an unreadable seat count is unknown');
  assert.equal(status.Fern, 'included');
  assert.deepEqual(result.rows.find(r => r.label === 'Cedar').unknown, ['seats']);
  assert.deepEqual(result.rows.find(r => r.label === 'Birch').failed, ['seats']);
});

test('lowering the threshold to nine admits only the qualifying records and keeps blanks unknown', () => {
  const result = lens.evaluateCohort(cohortObject, [seats('gte', 9)]);
  const included = result.rows.filter(r => r.status === 'included').map(r => r.label);
  assert.deepEqual(included, ['Acme', 'Birch', 'Fern']);
  assert.equal(result.rows.find(r => r.label === 'Ember').status, 'near', 'four seats still misses a nine-seat threshold');
});

test('the threshold is a typed number: four seats fails a nine-seat threshold, and a blank never passes', () => {
  const result = lens.evaluateCohort(cohortObject, [seats('gte', 9)]);
  const ember = result.rows.find(r => r.label === 'Ember');
  assert.equal(ember.status, 'near', 'Ember fails the seat test only (its region is South, not in this cohort)');
  assert.equal(result.rows.find(r => r.label === 'Gale').status, 'unknown');
});

test('two failed conditions exclude a row; one failed condition makes it a near miss ranked by that condition', () => {
  const result = lens.evaluateCohort(cohortObject, [seats('gte', 10), region('North')]);
  const status = Object.fromEntries(result.rows.map(r => [r.label, r.status]));
  assert.equal(status.Ember, 'excluded', 'four seats and the wrong region both fail');
  assert.equal(status.Fern, 'near', 'the wrong region alone is one miss');
  assert.equal(status.Birch, 'near', 'nine seats alone is one miss');
  assert.equal(status.Cedar, 'unknown');
  assert.equal(status.Gale, 'near', 'Gale fails the region test; its missing seats do not change that');
  assert.deepEqual(result.ranked.near.map(r => r.label), ['Birch', 'Fern', 'Gale'], 'seat misses first, then region misses');
});

test('near misses for one condition are ordered by how close they are to the threshold', () => {
  const object = {...cohortObject, rows: [
    {cells: ['Far', '2', 'x'], sources: []},
    {cells: ['Close', '9', 'x'], sources: []},
    {cells: ['Mid', '6', 'x'], sources: []}
  ], fields: cohortObject.fields};
  const result = lens.evaluateCohort(object, [seats('gte', 10)]);
  assert.deepEqual(result.ranked.near.map(r => r.label), ['Close', 'Mid', 'Far']);
});

test('a blank or unreadable cell in a text comparison is unknown; a yes/no test with "Maybe" is unknown', () => {
  const rows = [
    {cells: ['A', 'Yes'], sources: []},
    {cells: ['B', 'no'], sources: []},
    {cells: ['C', 'Maybe'], sources: []},
    {cells: ['D', ''], sources: []}
  ];
  const object = {fields: ['Account', 'Churn risk'], rows, notes: [], blocks: [], title: 't', kind: 'k'};
  const condition = {id: 'r', field: 'Churn risk', op: 'eq', value: 'yes', source: 'operator'};
  const result = lens.evaluateCohort(object, [condition]);
  assert.deepEqual(result.rows.map(r => r.status), ['included', 'near', 'unknown', 'unknown']);
});

test('present and missing are decided by the cell alone and never produce unknown', () => {
  const object = {fields: ['Account', 'Owner'], rows: [
    {cells: ['A', 'May'], sources: []},
    {cells: ['B', ''], sources: []}
  ], notes: [], blocks: [], title: 't', kind: 'k'};
  const result = lens.evaluateCohort(object, [
    {id: 'p', field: 'Owner', op: 'present', value: '', source: 'operator'}
  ]);
  assert.deepEqual(result.rows.map(r => r.status), ['included', 'near']);
  const blank = lens.evaluateCohort(object, [
    {id: 'm', field: 'Owner', op: 'missing', value: '', source: 'operator'}
  ]);
  assert.deepEqual(blank.rows.map(r => r.status), ['near', 'included']);
});

test('a condition on a column the result does not have is unknown for every row, not an exclusion', () => {
  const result = lens.evaluateCohort(cohortObject, [{id: 'x', field: 'Renewal date', op: 'present', value: '', source: 'operator'}]);
  assert.ok(result.rows.every(r => r.status === 'unknown'));
  assert.match(result.rows[0].results[0].detail, /not a column/);
});

test('with no condition, rows are unevaluated rather than all included', () => {
  const result = lens.evaluateCohort(cohortObject, []);
  assert.equal(result.counts.unevaluated, cohortObject.rows.length);
  assert.equal(result.counts.included, 0);
});

test('stored conditions that are malformed are dropped, not evaluated', () => {
  const kept = lens.cleanConditions([
    {id: 'ok', field: 'Seats', op: 'gte', value: '10'},
    {id: 'nan', field: 'Seats', op: 'gte', value: 'ten'},
    {id: 'op', field: 'Seats', op: 'between', value: 10},
    {id: 'empty', field: 'Region', op: 'eq', value: '   '},
    {id: 'nofield', op: 'eq', value: 'x'},
    null
  ]);
  assert.deepEqual(kept.map(c => c.id), ['ok']);
  assert.equal(kept[0].value, 10);
});

test('numbers read like the rule compiler: currency and separators parse, words do not', () => {
  assert.equal(lens.parseNumber('$1,200'), 1200);
  assert.equal(lens.parseNumber(' 9 '), 9);
  assert.equal(lens.parseNumber('nine'), null);
  assert.equal(lens.parseNumber(''), null);
  assert.equal(lens.booleanValue('Yes'), true);
  assert.equal(lens.booleanValue('Maybe'), null);
});

test('a numeric column is detected from most of its filled cells, and its span bounds the slider', () => {
  assert.equal(lens.columnKind(cohortObject.rows, 1), 'numeric', 'two unreadable values in seven still leave a numeric column');
  const span = lens.numericSpan(cohortObject, 'Seats');
  assert.equal(span.min, 4);
  assert.equal(span.max, 15);
});

test('a rule clause becomes a cohort only when every condition reads cleanly; an any-of clause is not a single edge', () => {
  const headers = ['Account', 'Seats', 'Region'];
  const table = {
    headers,
    rules: [
      {outcome: 'Prioritize', match: 'all', quote: 'Prioritize at least ten seats in the north.',
        when: [{field: 1, op: 'gte', value: 10}, {field: 2, op: 'eq', value: 'North'}]},
      {outcome: 'Review', match: 'any', quote: 'Review if seats or region are missing.',
        when: [{field: 1, op: 'missing', value: ''}, {field: 2, op: 'missing', value: ''}]},
      {outcome: 'Hold', match: 'all', quote: 'Hold a broken clause.', when: [{field: 9, op: 'gte', value: 1}]}
    ]
  };
  const clauses = lens.clausesFromTable(table, headers, {});
  assert.deepEqual(clauses.map(c => c.id), ['clause-1']);
  assert.deepEqual(clauses[0].conditions.map(c => [c.field, c.op, c.value, c.source]), [
    ['Seats', 'gte', 10, 'rule'],
    ['Region', 'eq', 'North', 'rule']
  ]);
  const result = lens.evaluateCohort(cohortObject, clauses[0].conditions);
  assert.equal(result.rows.find(r => r.label === 'Acme').status, 'included');
  assert.equal(result.rows.find(r => r.label === 'Birch').status, 'near');
});

test('the outcome column is the named one, or the column whose cells are the rule outcomes', () => {
  const object = {fields: ['Record', 'Verdict', 'Note'], rows: [
    {cells: ['A', 'Prioritize', 'Hold this word'], sources: []},
    {cells: ['B', 'Hold', 'x'], sources: []}
  ]};
  assert.equal(lens.outcomeFieldIndex(object, ['Prioritize', 'Hold']), 1);
  const named = {fields: ['Record', 'Outcome', 'Verdict'], rows: object.rows.map(r => ({...r, cells: [r.cells[0], r.cells[1], r.cells[1]]}))};
  assert.equal(lens.outcomeFieldIndex(named, ['Prioritize', 'Hold']), 1);
});

// ---------------------------------------------------------------------------
// Parity with the server's premise logic: the browser shows the same evidence
// readers that decision-replay.mjs recomputes against.
// ---------------------------------------------------------------------------

const challengeSources = [
  {id: 'rl1', title: 'Rule', text: 'Rule text.\n\nApproved outcomes, in priority order: Prioritize | Hold', origin: 'reply'},
  {id: 'pk1', title: 'Q3 notes', text: 'Hiring: 3 roles.\nPipeline: 2 renewals.', origin: 'file'},
  {id: 'ex-hiring', title: 'Hiring · Acme', text: 'Hiring: 3 roles.', origin: 'row', parentId: 'pk1'},
  {id: 'ex-pipe', title: 'Pipeline · Acme', text: 'Pipeline: 2 renewals.', origin: 'row', parentId: 'pk1'}
];
const challengeRows = [
  {cells: ['Acme', 'Prioritize', 'x', 'y', 'Packet'], sources: ['pk1', 'ex-hiring', 'ex-pipe', 'rl1']},
  {cells: ['Birch', 'Hold', 'x', 'y', 'Packet'], sources: ['pk1', 'rl1']}
];

test('the browser and the server agree which evidence each claim reads', () => {
  for (const row of challengeRows) {
    assert.deepEqual(lens.premisesOf(row, challengeSources).map(s => s.id).sort(),
      serverPremises(row, challengeSources).map(s => s.id).sort());
  }
  assert.deepEqual(Object.keys(lens.mutedClosure(challengeSources, ['pk1'])).sort(), [...serverClosure(challengeSources, ['pk1'])].sort());
});

test('evidence readers name the claims that read each piece of evidence', () => {
  const object = {fields: ['Record', 'Outcome', 'Reason', 'Evidence', 'Source'], rows: challengeRows, title: 't', kind: 'k', notes: [], blocks: []};
  const readers = lens.evidenceReaders(object, challengeSources);
  const byId = Object.fromEntries(readers.map(r => [r.source.id, r.rows.map(x => x.label)]));
  assert.deepEqual(byId['ex-hiring'], ['Acme']);
  assert.deepEqual(byId['ex-pipe'], ['Acme']);
  assert.deepEqual(byId['pk1'], ['Birch'], 'a packet read only through its excerpts is not listed as evidence in its own right');
});

// ---------------------------------------------------------------------------
// Registration: the two interactions are registered once, with the contract the
// canvas host expects.
// ---------------------------------------------------------------------------

test('both interactions register with id, title, available and render', () => {
  const registered = [];
  globalThis.CanvasInteractions = {register(item) { registered.push(item); }};
  delete require.cache[require.resolve('./decision-lens.js')];
  try {
    require('./decision-lens.js');
  } finally {
    delete globalThis.CanvasInteractions;
  }
  assert.deepEqual(registered.map(r => r.id), ['decision-lens', 'decision-challenge']);
  for (const item of registered) {
    assert.equal(typeof item.title, 'string');
    assert.equal(typeof item.available, 'function');
    assert.equal(typeof item.render, 'function');
  }
});

test('the cohort is offered for any result with rows and fields', () => {
  const cohort = lens.cohortInteraction;
  assert.equal(cohort.available({rev: {object: cohortObject}}), true);
  assert.equal(cohort.available({rev: {object: {...cohortObject, rows: []}}}), false);
});

const expansionObject = {
  title: 'Expansion', kind: 'Rule run', fields: ['Record', 'Outcome', 'Reason', 'Evidence', 'Source'],
  rows: [{cells: ['Acme', 'Prioritize', 'x', 'y', 'Packet'], sources: ['pk1', 'ex1', 'rl1']}],
  notes: [], blocks: []
};
const expansionSources = [
  {id: 'rl1', title: 'Rule', text: 'Rule.\n\nApproved outcomes, in priority order: Prioritize | Hold', origin: 'reply'},
  {id: 'pk1', title: 'Notes', text: 'Acme hiring.', origin: 'file'},
  {id: 'ex1', title: 'Acme', text: 'Acme hiring.', origin: 'row', parentId: 'pk1'}
];
const expansionRule = {name: 'Expansion triage', instructions: 'Prioritize expansions.', outcomes: ['Prioritize', 'Hold']};

test('a raw table with no decision is not offered a challenge, even though its rows cite sources', () => {
  const crm = {
    title: 'CRM deals', kind: 'Table', fields: ['Deal ID', 'Name', 'Stage', 'Amount'],
    rows: [{cells: ['D-1', 'Northwind', 'Proposal', '48000'], sources: ['crm']}, {cells: ['D-2', 'Vantage', 'Negotiation', '51000'], sources: ['crm']}],
    notes: [], blocks: []
  };
  const rev = {object: crm, sources: [{id: 'crm', title: 'CRM', text: 'deals', origin: 'file'}], interactions: {}};
  assert.equal(lens.challengeInteraction.available({rev, skills: [expansionRule]}), false);
});

test('a challenge needs a rule the result holds or a saved rule that covers its outcome labels', () => {
  const challenge = lens.challengeInteraction;
  const withRule = {object: expansionObject, sources: expansionSources, skill: expansionRule};
  assert.equal(challenge.available({rev: withRule, skills: []}), true);
  const unlabelled = {object: expansionObject, sources: expansionSources};
  assert.equal(challenge.available({rev: unlabelled, skills: []}), false, 'no rule to hold fixed');
  assert.equal(challenge.available({rev: unlabelled, skills: [expansionRule]}), true, 'a covering saved rule is selectable');
  const unrelated = {name: 'Other', instructions: 'x', outcomes: ['Escalate', 'Clear']};
  assert.equal(challenge.available({rev: unlabelled, skills: [unrelated]}), false, 'a rule without these outcomes does not qualify');
});

test('a challenge with no cited evidence is not offered', () => {
  const rev = {object: {...expansionObject, rows: [{cells: ['Acme', 'Prioritize', 'x', 'y', 'Packet'], sources: []}]}, sources: expansionSources, skill: expansionRule};
  assert.equal(lens.challengeInteraction.available({rev, skills: []}), false);
});

// ---------------------------------------------------------------------------
// Population from a saved source. The displayed result is already filtered to the
// qualifying account; the saved source still holds the rest. The lens must show them.
// ---------------------------------------------------------------------------

const core = require('./canvas-library.js').core;

const trialCsv = [
  'Account,Seats,Region',
  'Acme,10,North',
  'Birch,9,North',
  'Cedar,,North',
  'Delta,n/a,North',
  'Ember,4,South',
  'Fern,15,North'
].join('\n');

const filteredObject = {
  title: 'Trial cohort (filtered)', kind: 'Worklist', fields: ['Account', 'Seats', 'Region'],
  rows: [{cells: ['Acme', '10', 'North'], sources: ['trial']}],
  notes: [], blocks: []
};
const trialSource = {id: 'trial', title: 'Trial accounts', text: trialCsv, origin: 'file'};
const seatsAtLeastTen = {id: 'seats', field: 'Seats', op: 'gte', value: 10, source: 'operator'};

test('the result-only path cannot see the nine-seat account that the filtered result omitted', () => {
  const result = lens.evaluateCohort(filteredObject, [seatsAtLeastTen]);
  assert.deepEqual(result.rows.map(r => r.label), ['Acme']);
});

test('the saved source supplies the omitted records: the nine-seat account is a near miss outside the result', () => {
  const read = lens.readSourceTable(core, trialSource);
  assert.equal(read.ok, true);
  assert.equal(read.receipt.inSource, 6);
  assert.equal(read.receipt.read, 6);
  assert.equal(read.receipt.truncated, false);
  const mapping = lens.effectiveMapping(filteredObject.fields, read.headers, null);
  const population = lens.populationFor(filteredObject, [seatsAtLeastTen], read, mapping);
  assert.equal(population.compatible, true);
  const byLabel = Object.fromEntries(population.evaluation.rows.map(r => [r.label, r]));
  assert.equal(byLabel.Birch.status, 'near');
  assert.equal(byLabel.Birch.inResult, false, 'Birch is not in the displayed result');
  assert.equal(byLabel.Acme.status, 'included');
  assert.equal(byLabel.Acme.inResult, true);
  assert.equal(byLabel.Cedar.status, 'unknown', 'a blank seat count stays unknown');
  assert.equal(byLabel.Delta.status, 'unknown', 'an unreadable seat count stays unknown');
  assert.equal(byLabel.Ember.status, 'near');
  assert.equal(population.evaluation.ranked.near[0].label, 'Birch', 'nearest miss first');
});

test('every record in the population comes from the source itself: nothing is invented', () => {
  const read = lens.readSourceTable(core, trialSource);
  const mapping = lens.effectiveMapping(filteredObject.fields, read.headers, null);
  const population = lens.populationFor(filteredObject, [seatsAtLeastTen], read, mapping);
  const labels = population.evaluation.rows.map(r => r.label).sort();
  assert.deepEqual(labels, ['Acme', 'Birch', 'Cedar', 'Delta', 'Ember', 'Fern']);
  assert.equal(population.evaluation.rows.length, read.receipt.inSource);
});

test('a source whose column names differ is incompatible until the operator reviews a mapping', () => {
  const renamed = {...trialSource, text: trialCsv.replace('Seats', 'Seat count')};
  const read = lens.readSourceTable(core, renamed);
  const automatic = lens.effectiveMapping(filteredObject.fields, read.headers, null);
  assert.equal(automatic.Seats, '', 'no exact label match, so nothing is guessed');
  const refused = lens.populationFor(filteredObject, [seatsAtLeastTen], read, automatic);
  assert.equal(refused.compatible, false);
  assert.deepEqual(refused.missing, ['Seats']);
  const reviewed = lens.effectiveMapping(filteredObject.fields, read.headers, {Seats: 'Seat count'});
  const accepted = lens.populationFor(filteredObject, [seatsAtLeastTen], read, reviewed);
  assert.equal(accepted.compatible, true);
  assert.equal(accepted.evaluation.rows.find(r => r.label === 'Birch').status, 'near');
});

test('a reviewed mapping that names a column the source lacks is ignored, not trusted', () => {
  const read = lens.readSourceTable(core, trialSource);
  const mapping = lens.effectiveMapping(filteredObject.fields, read.headers, {Seats: 'Not a column'});
  assert.equal(mapping.Seats, 'Seats');
});

test('a repeated identifier in the source cannot say which record it is, so it is unknown, not included', () => {
  const duplicated = {...trialSource, text: trialCsv + '\nBirch,12,North'};
  const read = lens.readSourceTable(core, duplicated);
  const mapping = lens.effectiveMapping(filteredObject.fields, read.headers, null);
  const population = lens.populationFor(filteredObject, [seatsAtLeastTen], read, mapping);
  const birches = population.evaluation.rows.filter(r => r.label === 'Birch');
  assert.equal(birches.length, 2);
  assert.ok(birches.every(r => r.status === 'unknown' && r.duplicate));
});

test('a plain-text source is not a population, and says why', () => {
  const read = lens.readSourceTable(core, {id: 'note', title: 'Note', text: 'Birch has nine seats. Acme has ten.'});
  assert.equal(read.ok, false);
  assert.match(read.reason, /Not a delimited table|not readable|no data rows|header/i);
});

test('candidate sources come from the result and its earlier revisions, skip excerpts and the rule, and keep completeness', () => {
  const excerpt = {id: 'ex', title: 'Excerpt', text: 'Birch,9,North', origin: 'row', parentId: 'trial'};
  const rule = {id: 'rl', title: 'Rule', text: 'Rule.\n\nApproved outcomes, in priority order: Work | Hold', origin: 'reply'};
  const earlier = {sources: [trialSource, rule]};
  const current = {sources: [excerpt, trialSource]};
  const record = {revisions: [earlier, current]};
  const candidates = lens.candidateSources(core, record, current);
  assert.deepEqual(candidates.map(c => c.id), ['trial']);
  assert.equal(candidates[0].table.receipt.read, 6);
});

test('a source longer than the reader holds is marked truncated, never silently complete', () => {
  const lines = ['Account,Seats'];
  for (let i = 1; i <= 5001; i += 1) lines.push('A' + i + ',' + i);
  const read = lens.readSourceTable(core, {id: 'big', title: 'Big', text: lines.join('\n')});
  assert.equal(read.ok, true);
  assert.equal(read.receipt.inSource, 5001);
  assert.equal(read.receipt.read, 5000);
  assert.equal(read.receipt.truncated, true);
});
