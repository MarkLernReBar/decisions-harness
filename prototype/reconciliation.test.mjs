// Reconciliation — focused tests. Run: node --test prototype/reconciliation.test.mjs
//
// The fixture is an ordinary month-end tie: a CRM export of closed-won deals and a
// finance export of bookings, both for June 2026 in USD. It contains exactly the
// three cases the acceptance criterion names — one duplicate deal id, one booking
// that landed in the next period, and one invoice with no CRM deal — plus two
// ordinary matched keys. Nothing here simulates a model: the module has no model
// path, and the connector text is parsed by the workspace's real reader.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('./reconciliation.js', import.meta.url), 'utf8');
const librarySource = readFileSync(new URL('./canvas-library.js', import.meta.url), 'utf8');

function loadReconciliation(extra) {
  const realm = Object.assign({}, extra);
  const moduleShim = {exports: {}};
  const factory = new Function('window', 'module', source + '\nreturn module.exports;');
  const api = factory(realm, moduleShim);
  return {api, realm};
}

// The workspace's own reader is loaded into the same realm, so a connector read is
// interpreted by the code the page uses rather than by a fake.
const realm = {};
const libraryShim = {exports: {}};
new Function('window', 'module', librarySource + '\nreturn module.exports;')(realm, libraryShim);
const R = loadReconciliation(realm).api;

/* ------------------------------------------------------------------ fixture */

const JUNE = {currency: 'USD', period: {start: '2026-06-01', end: '2026-06-30'}, grain: 'row'};

function objectOf(title, fields, rows) {
  return {
    title,
    fields,
    rows: rows.map(cells => ({cells, sources: ['s1']}))
  };
}

function recordOf(id, name, object, at) {
  return {
    id,
    name,
    createdAt: '2026-07-01T09:00:00.000Z',
    updatedAt: at || '2026-07-01T09:00:00.000Z',
    revisions: [{at: at || '2026-07-01T09:00:00.000Z', object, sources: []}],
    revisionIndex: 0
  };
}

function crmRecord(at) {
  return recordOf('rec-crm', 'CRM closed won', objectOf(
    'CRM closed won',
    ['Deal ID', 'Deal name', 'Close date', 'Won amount'],
    [
      ['D-100', 'Northwind renewal', '2026-06-18', '48,000.00'],
      ['D-200', 'Vantage rollout', '2026-06-27', '51,000.00'],
      ['D-300', 'Harborline pilot', '2026-06-30', '12,000.00'],
      ['D-500', 'Cobalt add-on', '2026-06-05', '2,000.00'],
      ['D-500', 'Cobalt support', '2026-06-05', '1,000.00']
    ]
  ), at);
}

function financeRecord(at) {
  return recordOf('rec-fin', 'Finance bookings', objectOf(
    'Finance bookings',
    ['Invoice ref', 'Booking date', 'Booked amount'],
    [
      ['D-100', '2026-06-18', '48,000.00'],
      ['D-200', '2026-07-02', '51,000.00'],
      ['D-600', '2026-06-25', '7,250.00'],
      ['D-500', '2026-06-05', '2,000.00'],
      ['D-500', '2026-06-05', '1,000.00']
    ]
  ), at);
}

function tieOf(overrides) {
  const tie = R.emptyTie('Closed won against bookings');
  tie.a = {
    role: 'a', label: 'Closed won', recordId: 'rec-crm', connectionId: '', capabilityId: '',
    revisionIndex: null, objectTitle: 'CRM closed won',
    fields: {key: 'Deal ID', amount: 'Won amount', date: 'Close date'}
  };
  tie.b = {
    role: 'b', label: 'Bookings', recordId: 'rec-fin', connectionId: '', capabilityId: '',
    revisionIndex: null, objectTitle: 'Finance bookings',
    fields: {key: 'Invoice ref', amount: 'Booked amount', date: 'Booking date'}
  };
  tie.settings = R.normalizeSettings(JUNE);
  return Object.assign(tie, overrides || {});
}

function compareTie(tie) {
  const objects = {
    'rec-crm': crmRecord().revisions[0].object,
    'rec-fin': financeRecord().revisions[0].object
  };
  const a = tie.a ? {label: tie.a.label, object: objects[tie.a.recordId], fields: tie.a.fields} : null;
  const b = tie.b ? {label: tie.b.label, object: objects[tie.b.recordId], fields: tie.b.fields} : null;
  return R.compare({a, b, settings: tie.settings, decisions: tie.decisions});
}

function groupOf(result, key) {
  return result.groups.filter(group => group.key === key)[0] || null;
}

/* ------------------------------------------------------------------ money/dates */

test('money and date cells are read strictly, with real missing states', () => {
  assert.equal(R.parseMoney('48,000.00').cents, 4800000);
  assert.equal(R.parseMoney('$1,234.50').cents, 123450);
  assert.equal(R.parseMoney('(1,200.00)').cents, -120000);
  assert.equal(R.parseMoney('1250-').cents, -125000);
  assert.equal(R.parseMoney('\u20ac900').symbol, '\u20ac');
  assert.equal(R.parseMoney('tbd').ok, false);
  assert.equal(R.parseMoney('').reason, 'blank');
  assert.equal(R.parseMoney('1.2.3').ok, false);
  assert.equal(R.parseMoney('(100)-').ok, false, 'two signs is not a number');

  assert.equal(R.parseDate('2026-06-18'), '2026-06-18');
  assert.equal(R.parseDate('2026-06-18T00:00:00Z'), '2026-06-18');
  assert.equal(R.parseDate('6/18/2026'), '2026-06-18');
  assert.equal(R.parseDate('2026-02-30'), null, 'a day that does not exist');
  assert.equal(R.parseDate('June 18, 2026'), null);
  assert.equal(R.parseDate(''), null);

  assert.equal(R.formatCents(4800000, 'USD'), '$48,000.00');
  assert.equal(R.formatCents(-725000, 'USD'), '\u2212$7,250.00');
  assert.equal(R.formatCents(null, 'USD'), '\u2014');
});

test('field defaults come from the data shape, not from column names', () => {
  const crm = crmRecord();
  const picked = R.guessFields(crm.revisions[0].object);
  assert.equal(picked.amount, 'Won amount');
  assert.equal(picked.date, 'Close date');
  assert.equal(picked.key, 'Deal ID');

  const finance = financeRecord();
  const pickedFinance = R.guessFields(finance.revisions[0].object);
  assert.equal(pickedFinance.amount, 'Booked amount');
  assert.equal(pickedFinance.date, 'Booking date');
  assert.equal(pickedFinance.key, 'Invoice ref');
});

/* --------------------------------------------------------------- the tie */

test('the tie opens into matched, timing, unmatched, and keeps duplicate ids apart', () => {
  const result = compareTie(tieOf());
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.issues, []);
  assert.equal(result.summary.aTotal, 11400000, 'CRM June total');
  assert.equal(result.summary.bTotal, 5825000, 'finance June total');
  assert.equal(result.summary.gap, 5575000);
  assert.equal(result.summary.check, true);
  assert.equal(result.coverage.check, true);

  const matched = groupOf(result, 'D-100');
  assert.equal(matched.status, 'matched');

  const timing = groupOf(result, 'D-200');
  assert.equal(timing.status, 'timing');
  assert.equal(timing.aIn, 5100000);
  assert.equal(timing.bIn, 0);
  assert.equal(timing.delta, 5100000);
  assert.equal(timing.pairs[0].bDate, '2026-07-02');

  const missingFromB = groupOf(result, 'D-300');
  assert.equal(missingFromB.status, 'unmatched_a');
  assert.equal(missingFromB.delta, 1200000);

  const missingFromA = groupOf(result, 'D-600');
  assert.equal(missingFromA.status, 'unmatched_b');
  assert.equal(missingFromA.delta, -725000);

  const duplicate = groupOf(result, 'D-500');
  assert.equal(duplicate.status, 'matched');
  assert.equal(duplicate.a.length, 2, 'both duplicate lines are kept');
  assert.equal(duplicate.b.length, 2);
  assert.equal(duplicate.pairs.length, 2);
  assert.equal(duplicate.delta, 0);

  assert.equal(result.summary.matched, 5100000);
  assert.equal(result.summary.timing, 5100000);
  assert.equal(result.summary.unmatchedA, 1200000);
  assert.equal(result.summary.unmatchedB, -725000);
  assert.equal(result.summary.unresolved, 1200000 + 725000, 'timing is explained, not unresolved');
  assert.equal(result.summary.counts.matched, 3, 'D-100 plus both D-500 lines; D-200 is timing');

  const contributionSum = result.groups.reduce((sum, group) => sum + group.delta, 0);
  assert.equal(contributionSum, result.summary.gap, 'groups add back to the gap');
});

test('a key that appears twice on one side is not collapsed into one line', () => {
  const tie = tieOf();
  // Finance has one extra Cobalt line that the CRM does not have.
  const fin = financeRecord();
  fin.revisions[0].object.rows.push({cells: ['D-500', '2026-06-20', '750.00'], sources: []});
  const result = R.compare({
    a: {label: 'Closed won', object: crmRecord().revisions[0].object, fields: tie.a.fields},
    b: {label: 'Bookings', object: fin.revisions[0].object, fields: tie.b.fields},
    settings: tie.settings
  });
  const duplicate = groupOf(result, 'D-500');
  assert.equal(duplicate.a.length, 2);
  assert.equal(duplicate.b.length, 3);
  assert.equal(duplicate.pairs.length, 2, 'the two equal amounts pair; the extra line stays');
  assert.equal(duplicate.status, 'unmatched_b');
  assert.equal(duplicate.delta, -75000);
  assert.equal(result.summary.unresolved, 1200000 + 725000 + 75000);
});

test('two lines on each side with no exact pair are ambiguous, and a pinned pair narrows it', () => {
  const objectA = objectOf('Ledger A', ['Key', 'When', 'Amount'], [
    ['X-1', '2026-06-10', '1,000.00'],
    ['X-1', '2026-06-10', '2,000.00']
  ]);
  const objectB = objectOf('Ledger B', ['Ref', 'When', 'Amount'], [
    ['X-1', '2026-06-11', '1,500.00'],
    ['X-1', '2026-06-11', '2,500.00']
  ]);
  const settings = R.normalizeSettings(JUNE);
  const first = R.compare({
    a: {label: 'A', object: objectA, fields: {key: 'Key', amount: 'Amount', date: 'When'}},
    b: {label: 'B', object: objectB, fields: {key: 'Ref', amount: 'Amount', date: 'When'}},
    settings
  });
  const group = first.groups[0];
  assert.equal(group.status, 'ambiguous');
  assert.equal(group.aIn, 300000);
  assert.equal(group.bIn, 400000);
  assert.equal(group.delta, -100000);
  assert.equal(first.summary.unresolved, 100000);

  const tie = tieOf();
  const pinned = R.withDecision(tie, group, {action: 'unresolved', pairs: [{a: 0, b: 0}]});
  const second = R.compare({
    a: {label: 'A', object: objectA, fields: {key: 'Key', amount: 'Amount', date: 'When'}},
    b: {label: 'B', object: objectB, fields: {key: 'Ref', amount: 'Amount', date: 'When'}},
    settings,
    decisions: pinned.decisions
  });
  assert.equal(second.groups[0].status, 'amount_mismatch');
  assert.equal(second.groups[0].pairs.length, 1, 'the pinned pair is kept');
  assert.equal(second.groups[0].pairs[0].pinned, true);
  assert.equal(second.groups[0].restA.length, 1);
  assert.equal(second.groups[0].restB.length, 1);
  assert.equal(second.groups[0].delta, -100000, 'pinning a pair does not change the money');
  assert.equal(second.summary.gap, first.summary.gap);
});

/* --------------------------------------------------- fixing one input */

test('fixing the finance date narrows the gap by exactly the timing amount', () => {
  const before = compareTie(tieOf());
  assert.equal(before.summary.gap, 5575000);
  assert.equal(groupOf(before, 'D-200').status, 'timing');
  const timingCents = groupOf(before, 'D-200').delta;
  assert.equal(timingCents, 5100000);

  const fixed = financeRecord();
  fixed.revisions[0].object.rows[1] = {cells: ['D-200', '2026-06-27', '51,000.00'], sources: []};
  const tie = tieOf();
  const after = R.compare({
    a: {label: 'Closed won', object: crmRecord().revisions[0].object, fields: tie.a.fields},
    b: {label: 'Bookings', object: fixed.revisions[0].object, fields: tie.b.fields},
    settings: tie.settings
  });
  assert.equal(groupOf(after, 'D-200').status, 'matched');
  assert.equal(after.summary.gap, before.summary.gap - timingCents);
  assert.equal(after.summary.gap, 475000);
  assert.equal(after.summary.check, true);
});

test('widening the reviewed period narrows the same gap by the same amount, with no new request', () => {
  const before = compareTie(tieOf());
  const tie = tieOf();
  const widened = Object.assign({}, tie, {
    settings: R.normalizeSettings({currency: 'USD', period: {start: '2026-06-01', end: '2026-07-02'}, grain: 'row'})
  });
  const after = compareTie(widened);
  assert.equal(groupOf(after, 'D-200').status, 'matched');
  assert.equal(after.summary.gap, before.summary.gap - 5100000);
  assert.equal(after.summary.bTotal, before.summary.bTotal + 5100000);
});

test('accepting a difference moves dollars from unresolved to accepted and changes no amount', () => {
  const tie = tieOf();
  const before = compareTie(tie);
  const group = groupOf(before, 'D-600');
  const acceptedTie = R.withDecision(tie, group, {action: 'accept', note: 'Invoice raised in July for a June deal'});
  const after = compareTie(acceptedTie);
  assert.equal(after.summary.gap, before.summary.gap);
  assert.equal(after.summary.unresolved, before.summary.unresolved - 725000);
  assert.equal(after.summary.accepted, 725000);
  assert.equal(groupOf(after, 'D-600').review.action, 'accept');
  assert.equal(groupOf(after, 'D-600').review.note, 'Invoice raised in July for a June deal');

  const cleared = R.clearDecision(acceptedTie, 'D-600');
  assert.equal(compareTie(cleared).summary.unresolved, before.summary.unresolved);
});

test('a reviewed $1 gap cannot accept a later $10,000 gap on the same key', () => {
  const a = objectOf('A', ['Key', 'When', 'Amount'], [['K1', '2026-06-18', '100.00']]);
  const b = objectOf('B', ['Key', 'When', 'Amount'], [['K1', '2026-06-18', '99.00']]);
  const fields = {key: 'Key', amount: 'Amount', date: 'When'};
  const input = {a: {object: a, fields}, b: {object: b, fields}, settings: JUNE};
  const accepted = R.withDecision(tieOf(), R.compare(input).groups[0], {action: 'accept'});
  input.decisions = R.normalizeTie(JSON.parse(JSON.stringify(accepted))).decisions;
  const reviewed = R.compare(input);
  assert.equal(reviewed.summary.accepted, 100);
  assert.equal(reviewed.summary.unresolved, 0);
  assert.equal(reviewed.summary.needsReview, 0);
  b.rows[0].cells[2] = '-9900.00';
  const changed = R.compare(input);
  assert.equal(changed.summary.gap, 1000000);
  assert.equal(changed.summary.accepted, 0);
  assert.equal(changed.summary.unresolved, 1000000);
  assert.equal(changed.summary.needsReview, 1);
  assert.equal(changed.groups[0].review, null);
  assert.ok(changed.groups[0].issues.some(issue => issue.code === 'stale_decision'));
});

test('review receipts bind line values, definitions, period, currency, grain and read identity', () => {
  const base = {
    a: {object: objectOf('A', ['Key', 'When', 'Amount', 'Other'], [['K1', '2026-06-18', '100', '100']]),
      fields: {key: 'Key', amount: 'Amount', date: 'When'}, read: {recordId: 'a', revisionIndex: 0}},
    b: {object: objectOf('B', ['Key', 'When', 'Amount'], [['K1', '2026-06-18', '99']]),
      fields: {key: 'Key', amount: 'Amount', date: 'When'}, read: {connectionId: 'b', capabilityId: 'cap-b', readReceipt: 'read-1'}},
    settings: JUNE
  };
  const accepted = R.withDecision(tieOf(), R.compare(base).groups[0], {action: 'accept'});
  const changes = [
    ['same gap, different amounts', i => { i.a.object.rows[0].cells[2] = '200'; i.b.object.rows[0].cells[2] = '199'; }],
    ['date', i => { i.a.object.rows[0].cells[1] = '2026-06-19'; }],
    ['period', i => { i.settings.period.end = '2026-07-01'; }],
    ['currency', i => { i.settings.currency = 'EUR'; }],
    ['grain', i => { i.settings.grain = 'key'; }],
    ['mapping', i => { i.a.fields.amount = 'Other'; }],
    ['revision', i => { i.a.read.revisionIndex = 1; }],
    ['record', i => { i.a.read.recordId = 'different'; }],
    ['read receipt', i => { i.b.read.readReceipt = 'read-2'; }],
    ['connection', i => { i.b.read.connectionId = 'different'; }],
    ['source', i => { i.a.object.rows[0].sources = ['different']; }],
    ['duplicate line set', i => { i.a.object.rows.push({cells: ['K1', '2026-06-18', '0', '0'], sources: ['s1']}); }]
  ];
  for (const [name, change] of changes) {
    const input = structuredClone({...base, decisions: accepted.decisions});
    change(input);
    const result = R.compare(input);
    assert.equal(result.summary.accepted, 0, name);
    assert.equal(result.summary.unresolved, 100, name);
    assert.equal(result.summary.needsReview, 1, name);
    assert.ok(result.groups[0].issues.some(issue => issue.code === 'stale_decision'), name);
  }
  const legacy = R.compare({...base, decisions: [{key: 'K1', action: 'accept'}]});
  assert.equal(legacy.summary.accepted, 0, 'legacy decisions have no reviewed evidence');
  assert.equal(legacy.summary.unresolved, 100);
});

test('pinned duplicate pairs cannot move onto changed line values', () => {
  const fields = {key: 'Key', amount: 'Amount', date: 'When'};
  const input = {
    a: {object: objectOf('A', ['Key', 'When', 'Amount'], [['K1', '2026-06-18', '100'], ['K1', '2026-06-18', '200']]), fields},
    b: {object: objectOf('B', ['Key', 'When', 'Amount'], [['K1', '2026-06-18', '99'], ['K1', '2026-06-18', '199']]), fields},
    settings: JUNE
  };
  input.decisions = R.withDecision(tieOf(), R.compare(input).groups[0], {action: 'unresolved', pairs: [{a: 0, b: 0}]}).decisions;
  assert.equal(R.compare(input).groups[0].pairs[0].pinned, true);
  input.b.object.rows.reverse();
  const changed = R.compare(input);
  assert.equal(changed.groups[0].pairs.length, 0);
  assert.equal(changed.groups[0].status, 'ambiguous');
  assert.equal(changed.summary.unresolved, 200);
});

/* ------------------------------------------------------- missing states */

test('a saved side that is gone is reported, never treated as zero', () => {
  const tie = tieOf();
  const result = R.compare({
    a: {label: 'Closed won', object: crmRecord().revisions[0].object, fields: tie.a.fields},
    b: null,
    settings: tie.settings
  });
  assert.equal(result.status, 'blocked');
  assert.equal(result.issues[0].code, 'missing_source');
  assert.match(result.issues[0].message, /side B/i);
  assert.equal(result.groups.length, 0);
});

test('a field that left the object is a blocked tie with the field named', () => {
  const tie = tieOf();
  const result = R.compare({
    a: {label: 'Closed won', object: crmRecord().revisions[0].object, fields: {key: 'Deal ID', amount: 'Won amount', date: 'Close date'}},
    b: {label: 'Bookings', object: financeRecord().revisions[0].object, fields: {key: 'Invoice ref', amount: 'Booked amount', date: 'Gone date'}},
    settings: tie.settings
  });
  assert.equal(result.status, 'blocked');
  const issue = result.issues.filter(item => item.code === 'missing_field')[0];
  assert.equal(issue.field, 'date');
  assert.match(issue.message, /no longer in this object/);
});

test('a blank key and an unreadable amount are explicit, not dropped', () => {
  const objectA = objectOf('A', ['Key', 'When', 'Amount'], [
    ['K-1', '2026-06-02', '100.00'],
    ['', '2026-06-03', '25.00']
  ]);
  const objectB = objectOf('B', ['Ref', 'When', 'Amount'], [
    ['K-1', '2026-06-02', '100.00'],
    ['K-2', '2026-06-04', 'tbd']
  ]);
  const result = R.compare({
    a: {label: 'A', object: objectA, fields: {key: 'Key', amount: 'Amount', date: 'When'}},
    b: {label: 'B', object: objectB, fields: {key: 'Ref', amount: 'Amount', date: 'When'}},
    settings: R.normalizeSettings(JUNE)
  });
  const noKey = result.groups.filter(group => group.status === 'missing_key')[0];
  assert.ok(noKey, 'the blank key line is its own group');
  assert.equal(noKey.delta, 2500);
  assert.equal(result.summary.missingKey, 2500);

  const unreadKey = groupOf(result, 'K-2');
  assert.equal(unreadKey.status, 'unmatched_b');
  assert.equal(unreadKey.issues[0].code, 'bad_amount');
  assert.equal(result.summary.unread.b, 1);
  assert.equal(result.summary.bTotal, 10000, 'the unreadable line is not invented into the total');
  assert.match(result.summary.line, /unreadable amount/);
  assert.equal(result.summary.gap, 10000 - 10000 + 2500);
});

test('currency symbols that disagree stop the gap being reported', () => {
  const objectB = objectOf('B', ['Ref', 'When', 'Amount'], [
    ['D-100', '2026-06-18', '\u20ac48,000.00']
  ]);
  const tie = tieOf();
  const result = R.compare({
    a: {label: 'Closed won', object: crmRecord().revisions[0].object, fields: tie.a.fields},
    b: {label: 'B', object: objectB, fields: {key: 'Ref', amount: 'Amount', date: 'When'}},
    settings: tie.settings
  });
  assert.equal(result.status, 'currency');
  assert.equal(result.comparable, false);
  assert.equal(result.currency.mismatch, true);
  assert.deepEqual(result.currency.seen.b, ['\u20ac']);
  const issue = result.issues.filter(item => item.code === 'currency_mismatch')[0];
  assert.match(issue.message, /left unresolved until the currency is reviewed/);
  const group = groupOf(result, 'D-100');
  assert.equal(group.status, 'currency_mismatch');
  assert.ok(result.summary.unresolved >= 4800000);
});

/* ----------------------------------------------------- persistence */

test('a saved tie keeps definitions, keys and a receipt — never the rows', () => {
  const tie = tieOf();
  const input = {
    a: {label: 'Closed won', object: crmRecord().revisions[0].object, fields: tie.a.fields, read: {recordId: 'rec-crm', revisionIndex: 0, title: 'CRM closed won', at: '2026-07-01T09:00:00.000Z'}},
    b: {label: 'Bookings', object: financeRecord().revisions[0].object, fields: tie.b.fields, read: {recordId: 'rec-fin', revisionIndex: 0, title: 'Finance bookings', at: '2026-07-02T09:00:00.000Z'}},
    settings: tie.settings,
    decisions: []
  };
  tie.decisions = R.withDecision(tie, groupOf(R.compare(input), 'D-600'), {action: 'accept', note: 'raised in July'}).decisions;
  const run = R.compare({...input, decisions: tie.decisions});
  tie.receipt = R.receiptOf(run, tie);
  const stored = JSON.stringify(tie);

  assert.match(stored, /rec-crm/);
  assert.match(stored, /Invoice ref/);
  assert.match(stored, /raised in July/);
  assert.doesNotMatch(stored, /Northwind/, 'no source cells are stored');
  assert.doesNotMatch(stored, /48,000/, 'no source amounts are stored');
  assert.equal(tie.receipt.cents.gap, 5575000);
  assert.equal(tie.receipt.reads.length, 2);
  assert.equal(tie.receipt.check, true);

  const reopened = R.normalizeTie(JSON.parse(stored));
  assert.equal(reopened.decisions.length, 1);
  assert.equal(reopened.decisions[0].action, 'accept');
  assert.equal(reopened.receipt.cents.gap, 5575000);
  assert.deepEqual(reopened.settings.period, {start: '2026-06-01', end: '2026-06-30'});

  // A damaged or hand-edited entry can only become a smaller valid tie.
  const damaged = R.normalizeTie({a: {recordId: 'rec-crm'}, b: {recordId: 'rec-fin'}, decisions: {'D-600': 'accept'}});
  assert.deepEqual(damaged.decisions, []);
  assert.equal(damaged.receipt, null);
  assert.equal(R.normalizeTie({a: {}}, null, null), null);
});

function run0() {
  const tie = tieOf();
  return R.compare({
    a: {label: 'Closed won', object: crmRecord().revisions[0].object, fields: tie.a.fields},
    b: {label: 'Bookings', object: financeRecord().revisions[0].object, fields: tie.b.fields},
    settings: tie.settings
  });
}

function contextOf(records, activeId) {
  const record = records.filter(item => item.id === activeId)[0];
  const persisted = [];
  const written = [];
  const ctx = {
    record,
    rev: record.revisions[0],
    object: record.revisions[0].object,
    records,
    editable: true,
    skills: [],
    persist() { persisted.push(true); },
    refresh() {},
    openRecord() {},
    setPrompt(value) { written.push(value); },
    readConnections() { return []; },
    saveConnectionMapping() {}
  };
  return {ctx, persisted, written};
}

test('opening the tie binds two saved measures and reopening reads the latest revision', () => {
  const crm = crmRecord();
  const fin = financeRecord();
  const {ctx} = contextOf([crm, fin], 'rec-fin');
  const tie = R.ensureTie(ctx);
  tie.settings = R.normalizeSettings(JUNE);
  assert.equal(tie.a.recordId, 'rec-fin', 'the open object is side A');
  assert.equal(tie.b.recordId, 'rec-crm');
  assert.equal(tie.a.fields.key, 'Invoice ref');
  assert.equal(tie.b.fields.amount, 'Won amount');
  assert.equal(tie.settings.grain, 'row');

  const first = R.compareForCtx(ctx, tie);
  assert.equal(first.result.summary.gap, -5575000);

  // The source gets a second, corrected revision; the tie was not pinned.
  fin.revisions.push({
    at: '2026-07-03T09:00:00.000Z',
    object: objectOf('Finance bookings', ['Invoice ref', 'Booking date', 'Booked amount'], [
      ['D-100', '2026-06-18', '48,000.00'],
      ['D-200', '2026-06-27', '51,000.00'],
      ['D-600', '2026-06-25', '7,250.00'],
      ['D-500', '2026-06-05', '2,000.00'],
      ['D-500', '2026-06-05', '1,000.00']
    ])
  });
  ctx.rev = fin.revisions[1];
  R.writeTie(ctx, tie);
  const second = R.compareForCtx(ctx, R.readTie(ctx));
  assert.equal(second.result.summary.gap, -475000, 'reopening re-reads the latest revision');
  assert.equal(second.reads.a.revisionIndex, 1);

  // Pinning the old revision keeps the old comparison available.
  const pinned = R.normalizeTie(JSON.parse(JSON.stringify(tie)));
  pinned.a.revisionIndex = 0;
  const third = R.compareForCtx(ctx, pinned);
  assert.equal(third.result.summary.gap, -5575000);
  assert.equal(third.reads.a.revisionIndex, 0);
});

test('editing a reviewed field reruns the tie and keeps the receipt on the revision', () => {
  const crm = crmRecord();
  const fin = financeRecord();
  const {ctx, persisted} = contextOf([crm, fin], 'rec-fin');
  const tie = R.ensureTie(ctx);
  tie.settings = R.normalizeSettings(JUNE);
  R.writeTie(ctx, tie);
  const before = R.compareForCtx(ctx, tie).result.summary.gap;
  fin.revisions[0].object.rows[1].cells[1] = '2026-06-27';
  R.onEdit(ctx, {rowIndex: 1, field: 'Booking date', before: '2026-07-02', after: '2026-06-27'});
  assert.ok(persisted.length > 0);
  const run = R.compareForCtx(ctx, R.readTie(ctx));
  assert.equal(run.result.summary.gap, -475000);
  assert.equal(run.result.summary.gap - before, 5100000, 'the date fix narrows exactly the timing amount');
  assert.equal(R.readReceipt(ctx.rev).cents.gap, -475000);
  assert.equal(R.readReceipt(ctx.rev).comparable, true);

  // An edit to a field the tie does not review changes nothing about the receipt.
  const previousReceipt = R.readReceipt(ctx.rev).cents.gap;
  R.onEdit(ctx, {rowIndex: 0, field: 'Deal name', before: 'x', after: 'y'});
  assert.equal(R.readReceipt(ctx.rev).cents.gap, previousReceipt);
});

test('a new revision of a bound source updates the tie receipt through onRevision', () => {
  const crm = crmRecord();
  const fin = financeRecord();
  const {ctx} = contextOf([crm, fin], 'rec-fin');
  const tie = R.ensureTie(ctx);
  tie.settings = R.normalizeSettings(JUNE);
  R.writeTie(ctx, tie);
  R.onRevision(ctx);
  assert.equal(R.readReceipt(ctx.rev).cents.gap, -5575000);
  fin.revisions.push({
    at: '2026-07-04T09:00:00.000Z',
    object: objectOf('Finance bookings', ['Invoice ref', 'Booking date', 'Booked amount'], [
      ['D-100', '2026-06-18', '48,000.00'],
      ['D-300', '2026-06-30', '12,000.00']
    ])
  });
  ctx.rev = fin.revisions[1];
  R.onRevision(ctx, fin.revisions[0]);
  assert.equal(R.readReceipt(ctx.rev).cents.gap, 6000000 - 11400000);
});

test('scopeRequest attaches the reviewed definitions and leaves the request intact', () => {
  const crm = crmRecord();
  const fin = financeRecord();
  const {ctx} = contextOf([crm, fin], 'rec-fin');
  const tie = R.ensureTie(ctx);
  tie.settings = R.normalizeSettings(JUNE);
  R.writeTie(ctx, tie);
  const payload = {prompt: 'Why is the gap still open?', sources: []};
  const scoped = R.scopeRequest(ctx, payload);
  assert.equal(scoped.prompt, payload.prompt);
  assert.equal(scoped.reconciliation.sides.length, 2);
  assert.equal(scoped.reconciliation.sides[0].fields.amount, 'Booked amount');
  assert.equal(scoped.reconciliation.receipt.gap, -5575000);
  const again = R.scopeRequest(ctx, scoped);
  assert.equal(again.reconciliation, scoped.reconciliation, 'an existing block is not overwritten');
});

/* ------------------------------------------------- connection library */

test('a bound connector is read again through the host hook, not from old rows', async () => {
  R.resetLive();
  const csv = [
    'Invoice ref,Booking date,Booked amount',
    'D-100,2026-06-18,48000.00',
    'D-200,2026-06-27,51000.00'
  ].join('\n');
  const calls = [];
  const readConnector = (capabilityId, options) => {
    calls.push({capabilityId, options});
    return Promise.resolve({
      source: {
        id: 'read-42', title: 'Finance bookings', text: csv,
        capabilityId, readReceipt: 'read-42'
      },
      notes: []
    });
  };
  const tie = tieOf();
  tie.b = {
    role: 'b', label: 'Bookings', recordId: '', connectionId: 'cnx-abc', capabilityId: 'cap-fin',
    revisionIndex: null, objectTitle: 'Finance bookings',
    fields: {key: '', amount: '', date: ''}
  };
  const crm = crmRecord();
  const {ctx} = contextOf([crm], 'rec-crm');
  ctx.readConnector = readConnector;
  ctx.readConnections = () => [{id: 'cnx-abc', name: 'Finance bookings', capabilityId: 'cap-fin'}];
  ctx.CanvasLibraryFallback = null;

  // Without a read this open, the tie refuses rather than reusing older rows.
  const before = R.compareForCtx(ctx, tie);
  assert.equal(before.result.status, 'blocked');
  assert.ok(before.result.issues.some(issue => issue.code === 'needs_read'));

  let done = false;
  await new Promise(resolve => {
    R.requestReads(ctx, tie, 7, () => { done = true; resolve(); });
  });
  assert.ok(done);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].capabilityId, 'cap-fin');
  assert.equal(calls[0].options.connectionId, 'cnx-abc');

  const after = R.compareForCtx(ctx, tie);
  assert.equal(after.result.status, 'ready', JSON.stringify(after.result.issues));
  assert.equal(after.reads.b.connectionId, 'cnx-abc');
  assert.equal(after.reads.b.readReceipt, 'read-42');
  assert.equal(after.result.summary.bTotal, 9900000);
  assert.equal(after.result.summary.check, true);

  // The connector's fields were guessed from the parsed table and offered for review.
  assert.equal(tie.b.fields.amount, 'Booked amount');
  assert.equal(tie.b.fields.key, 'Invoice ref');

  // A later open re-reads: the same token does not, a new token does.
  R.requestReads(ctx, tie, 7, () => assert.fail('cached reads must not trigger another render'));
  await Promise.resolve();
  assert.equal(calls.length, 1, 'one read per open');
  await new Promise(resolve => R.requestReads(ctx, tie, 8, resolve));
  assert.equal(calls.length, 2, 'reopening reads again');
});

function realReceiptTie() {
  const crm = crmRecord();
  crm.revisions[0].object.rows = [{cells: ['K1', 'Renewal', '2026-06-18', '100.00'], sources: ['s1']}];
  const {ctx} = contextOf([crm], 'rec-crm');
  const tie = tieOf();
  tie.b = {...tie.b, recordId: '', connectionId: 'cnx-fin', capabilityId: 'cap-fin'};
  const response = {
    ok: true,
    source: {
      id: 'snapshot-fin-1', capabilityId: 'cap-fin', title: 'Finance bookings',
      text: 'Invoice ref,Booking date,Booked amount\nK1,2026-06-18,99.00',
      readReceipt: {keyField: 'Invoice ref', complete: true, shown: 1, total: 1, observedAt: '2026-07-01T12:00:00.000Z'}
    },
    notes: []
  };
  ctx.readConnections = () => [{id: 'cnx-fin', name: 'Finance bookings', capabilityId: 'cap-fin'}];
  ctx.readConnector = async () => structuredClone(response);
  return {ctx, tie, response};
}

test('real host receipt uses source.id and observedAt; a new snapshot invalidates the prior accept', async () => {
  R.resetLive();
  const {ctx, tie, response} = realReceiptTie();
  await new Promise(resolve => R.requestReads(ctx, tie, 71, resolve));
  const first = R.compareForCtx(ctx, tie);
  assert.equal(first.result.status, 'ready');
  assert.equal(first.reads.b.readReceipt, 'snapshot-fin-1');
  assert.equal(first.reads.b.at, '2026-07-01T12:00:00.000Z');
  const accepted = R.withDecision(tie, first.result.groups[0], {action: 'accept'});
  R.writeTie(ctx, accepted);
  const reopened = R.readTie(ctx);
  assert.equal(R.compareForCtx(ctx, reopened).result.summary.accepted, 100);
  const receipt = R.receiptOf(first.result, reopened);
  assert.equal(receipt.reads[1].readReceipt, 'snapshot-fin-1');
  assert.equal(receipt.reads[1].at, '2026-07-01T12:00:00.000Z');
  response.source.id = 'snapshot-fin-2'; // Identical rows and timestamp, different permitted read.
  await new Promise(resolve => R.requestReads(ctx, reopened, 72, resolve));
  const second = R.compareForCtx(ctx, reopened);
  assert.equal(second.result.summary.gap, 100);
  assert.equal(second.result.summary.accepted, 0);
  assert.equal(second.result.summary.unresolved, 100);
  assert.equal(second.result.summary.needsReview, 1);
  assert.equal(second.reads.b.readReceipt, 'snapshot-fin-2');
  assert.ok(second.result.groups[0].issues.some(issue => issue.code === 'stale_decision'));
  assert.equal(receipt.reads[1].readReceipt, 'snapshot-fin-1', 'the old receipt retains its read identity');
});

test('partial connector refresh and wrong capability cannot reuse a prior complete read', async () => {
  for (const [reason, change] of [
    [/incomplete/, r => { r.source.readReceipt.complete = false; }],
    [/incomplete/, r => { r.source.readReceipt.total = 2; }],
    [/identity does not match/, r => { r.source.capabilityId = 'other-capability'; }],
    [/refused/, r => { r.ok = false; }],
    [/no snapshot identity/, r => { delete r.source.id; }]
  ]) {
    R.resetLive();
    const {ctx, tie, response} = realReceiptTie();
    await new Promise(resolve => R.requestReads(ctx, tie, 81, resolve));
    assert.equal(R.compareForCtx(ctx, tie).result.status, 'ready');
    change(response);
    await new Promise(resolve => R.requestReads(ctx, tie, 82, resolve));
    const refreshed = R.compareForCtx(ctx, tie);
    assert.equal(refreshed.result.status, 'blocked');
    assert.equal(refreshed.result.groups.length, 0, 'no old or partial rows compared');
    assert.equal(refreshed.reads.b, null);
    assert.match(refreshed.result.issues.find(issue => issue.code === 'read_failed').message, reason);
  }
});

test('legacy string receipts remain readable and actual source identity takes precedence', async () => {
  const {ctx, tie, response} = realReceiptTie();
  response.source.readReceipt = 'legacy-read';
  const identified = await R.readConnectionSide(ctx, tie.b);
  assert.equal(identified.ok, true);
  assert.equal(identified.read.readReceipt, 'snapshot-fin-1');
  delete response.source.id;
  const legacy = await R.readConnectionSide(ctx, tie.b);
  assert.equal(legacy.ok, true);
  assert.equal(legacy.read.readReceipt, 'legacy-read');
});

test('a connector that cannot be read leaves the tie unresolved with the reason', async () => {
  R.resetLive();
  const tie = tieOf();
  tie.b = {
    role: 'b', label: 'Bookings', recordId: '', connectionId: 'cnx-gone', capabilityId: 'cap-gone',
    revisionIndex: null, objectTitle: 'Finance bookings', fields: {key: '', amount: '', date: ''}
  };
  const {ctx} = contextOf([crmRecord()], 'rec-crm');
  ctx.readConnections = () => [{id: 'cnx-gone', name: 'Finance bookings', capabilityId: 'cap-gone'}];
  ctx.readConnector = () => Promise.reject(new Error('the grant was revoked'));
  await new Promise(resolve => R.requestReads(ctx, tie, 11, resolve));
  const run = R.compareForCtx(ctx, tie);
  assert.equal(run.result.status, 'blocked');
  const issue = run.result.issues.filter(item => item.code === 'read_failed')[0];
  assert.match(issue.message, /grant was revoked/);
});

test('without a host read the surface prepares the request instead of pretending', async () => {
  R.resetLive();
  const tie = tieOf();
  tie.b = {
    role: 'b', label: 'Bookings', recordId: '', connectionId: 'cnx-abc', capabilityId: 'cap-fin',
    revisionIndex: null, objectTitle: 'Finance bookings', fields: {key: '', amount: '', date: ''}
  };
  const crm = crmRecord();
  const {ctx, written} = contextOf([crm], 'rec-crm');
  ctx.readConnections = () => [{id: 'cnx-abc', name: 'Finance bookings', capabilityId: 'cap-fin'}];
  await new Promise(resolve => R.requestReads(ctx, tie, 13, resolve));
  assert.equal(written.length, 1);
  assert.match(written[0], /Read Finance bookings again/);
  const run = R.compareForCtx(ctx, tie);
  assert.equal(run.result.status, 'blocked');
  assert.ok(run.result.issues.some(item => /prepared|question field|no connector read/i.test(item.message) || item.code === 'read_failed'));
});

test('the connector text reader refuses text that is not records', () => {
  const parsed = R.tableFromText('Key,When,Amount\nK-1,2026-06-02,10.00', 'Live');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.object.fields, ['Key', 'When', 'Amount']);
  assert.equal(parsed.object.rows[0].cells[2], '10.00');
  const json = R.tableFromText('{"rows":[{"id":"K-1","amount":10}]}', 'Live');
  assert.equal(json.ok, true);
  assert.equal(json.object.rows[0].cells[1], '10');
  const junk = R.tableFromText('{"message":"no records here"}', 'Live');
  assert.equal(junk.ok, false);
  assert.match(junk.message, /record|collection/i);
});

/* ------------------------------------------------------------- wiring */

test('the feature registers one interaction with the shared registry', () => {
  const registered = [];
  const {api, realm} = loadReconciliation({
    CanvasInteractions: {
      register(feature) { registered.push(feature); },
      button(label, onclick) {
        const wrapper = {el: {nodeType: 1, label, onclick, setAttribute() {}}, label};
        return wrapper;
      },
      select() { return null; }
    }
  });
  assert.equal(registered.length, 1);
  const feature = registered[0];
  assert.equal(feature.id, 'reconciliation');
  assert.equal(feature.title, 'Reconcile two measures');
  for (const hook of ['available', 'render', 'onEdit', 'onRevision', 'decorate', 'scopeRequest']) {
    assert.equal(typeof feature[hook], 'function', hook + ' hook');
  }
  assert.equal(api.feature, feature);
  assert.equal(realm.CanvasReconciliation, api);

  // Availability needs two sources: one saved result alone is not a tie.
  const one = {record: {id: 'a'}, records: [{id: 'a', name: 'A', revisions: [{object: objectOf('A', ['K'], [['1']])}]}]};
  assert.equal(feature.available(one), false);
  const two = {record: {id: 'a'}, records: [
    {id: 'a', name: 'A', revisions: [{object: objectOf('A', ['K'], [['1']])}]},
    {id: 'b', name: 'B', revisions: [{object: objectOf('B', ['K'], [['1']])}]}
  ]};
  assert.equal(feature.available(two), true);
  assert.equal(feature.available({record: null, records: []}), false);
});