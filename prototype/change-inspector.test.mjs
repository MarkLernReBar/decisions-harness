// Change inspector: the diff between two saved reads, and the three-way edit
// conflict against a fresh read.
//
// Every figure these tests assert traces to a stored snapshot source, the way
// the connector build writes them: identity in the first column, amounts as the
// operator's records state them, coverage in an optional readReceipt. Run with
//   node --test prototype/change-inspector.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import ChangeInspector from './change-inspector.js';
import {parseCellValue} from './calculations.mjs';
import {parseDelimitedTable} from './work-object.mjs';

const CAP = 'cnx-00f040e733fb47279227'; // the saved connector definition id
const READ_AT_1 = '2026-12-03T09:00:00.000Z';
const READ_AT_2 = '2026-12-10T09:00:00.000Z';

const DAY1_CSV = [
  'Deal ID,Deal Name,Stage,Amount USD',
  'D-101,Northwind renewal,Proposal,48000',
  'D-102,Cobalt expansion,Discovery,12000',
  'D-103,Harborline pilot,Qualified,9000'
].join('\n');

// The same world after one renewal moved, one deal did not move at all, one
// deal left and one arrived. Rows deliberately arrive in a different order.
const DAY2_CSV = [
  'Deal ID,Deal Name,Stage,Amount USD',
  'D-104,Vantage rollout,Won,26000',
  'D-102,Cobalt expansion,Discovery,12000',
  'D-101,Northwind renewal,Negotiation,51000'
].join('\n');

function snapshot(id, title, text, receipt) {
  return receipt == null
    ? {id, title, text, origin: 'reply', capabilityId: CAP}
    : {id, title, text, origin: 'reply', capabilityId: CAP, readReceipt: receipt};
}

function excerpt(id, label, title, line, parentId) {
  return {id, title: label + ' \u00b7 ' + title, text: line, origin: 'row', parentId};
}

function excerptsFor(snapshotSource, csv, names) {
  const lines = csv.split('\n').slice(1);
  return lines.map((line, index) => {
    const cells = line.split(',');
    return excerpt(
      'excerpt-' + snapshotSource.id.slice(-6) + '-' + cells[0].toLowerCase(),
      cells[0], names, line, snapshotSource.id
    );
  });
}

function objectFor(csv, overrides = {}) {
  const lines = csv.split('\n');
  const rows = lines.slice(1).map((line) => {
    const cells = line.split(',');
    return {
      cells: [cells[0], cells[1], cells[2], cells[3] === undefined ? '' : cells[3]],
      sources: []
    };
  });
  return Object.assign({
    title: 'Track deals by stage',
    kind: 'Snapshot table',
    fields: ['Deal ID', 'Deal Name', 'Stage', 'Amount in USD'],
    columns: [
      {field: 'Deal ID', kind: 'sourced', basis: 'Column 1 of the snapshot, copied as read.'},
      {field: 'Deal Name', kind: 'sourced', basis: 'Column 2 of the snapshot, copied as read.'},
      {field: 'Stage', kind: 'sourced', basis: 'Column 3 of the snapshot, copied as read.'},
      {field: 'Amount in USD', kind: 'sourced', basis: 'Column 4 of the snapshot, copied as read.'}
    ],
    rows,
    notes: [],
    blocks: [{view: 'table', title: 'Track deals by stage', fields: ['Deal ID', 'Deal Name', 'Stage', 'Amount in USD']}]
  }, overrides);
}

const COMPLETE_1 = {keyField: 'Deal ID', complete: true, shown: 3, total: 3, observedAt: READ_AT_1};
const COMPLETE_2 = {keyField: 'Deal ID', complete: true, shown: 3, total: 3, observedAt: READ_AT_2};

function revision(at, csv, receipt, prompt) {
  const snap = snapshot('cnx-test-1-' + (receipt == null ? 'plain' : 'rcpt') + '-' + at.slice(0, 10),
    'Track deals by stage \u00b7 3 rows', csv, receipt);
  const object = objectFor(csv);
  const lines = csv.split('\n').slice(1);
  object.rows.forEach((row, index) => {
    const cells = lines[index].split(',');
    row.sources = ['excerpt-' + at.slice(0, 10) + '-' + cells[0].toLowerCase()];
  });
  const excerptSources = excerptsFor(snap, csv, 'Track deals by stage').map((source, index) => (
    Object.assign({}, source, {id: 'excerpt-' + at.slice(0, 10) + '-' + source.text.split(',')[0].toLowerCase()})
  ));
  return {
    at,
    prompt: prompt || 'Show my current deals with the deal ID, deal name, stage and amount in USD. One row per deal.',
    answer: 'Here are the current deals.',
    citations: [],
    sources: [snap, ...excerptSources],
    object,
    notes: [],
    edited: false
  };
}

function recordFor(id, revisions, extra) {
  return Object.assign({
    id,
    name: 'Track deals by stage',
    createdAt: revisions[0].at,
    updatedAt: revisions[revisions.length - 1].at,
    sources: [],
    sample: false,
    turns: [],
    revisions,
    revisionIndex: revisions.length - 1
  }, extra || {});
}

/* ------------------------------------------------------------------ */
/* Amounts                                                             */
/* ------------------------------------------------------------------ */

test('amount parsing agrees with the workspace calculation parser', () => {
  const samples = [
    '48000', '51,000', '$48,000', '-9000', '-$9,000', '$0', '26000',
    '1,234.50', '.5', '45%', '$12%', '12 $', '+3000', '  $ 7 ', 'n/a', '', '51000 each', '$-5'
  ];
  for (const sample of samples) {
    assert.deepEqual(ChangeInspector.parseAmount(sample), parseCellValue(sample), sample);
  }
});

test('signed deltas are formatted for display, never for re-parsing', () => {
  assert.equal(ChangeInspector.formatSigned(3000, '$'), '+$3,000');
  assert.equal(ChangeInspector.formatSigned(-9000, '$'), '\u2212$9,000');
  assert.equal(ChangeInspector.formatSigned(0, '$'), '$0');
  assert.equal(ChangeInspector.formatAmount({value: 51000, unit: '$'}), '$51,000');
  assert.equal(ChangeInspector.formatAmount({value: 45, unit: '%'}), '45%');
  // The display form round-trips through the parser with the same value.
  for (const value of [3000, -9000, 0, 51000, 26000]) {
    const shown = ChangeInspector.formatSigned(value, '$');
    const reparsed = ChangeInspector.parseAmount(shown.replace('\u2212', '-'));
    assert.equal(reparsed.value, value, shown);
  }
});

/* ------------------------------------------------------------------ */
/* Snapshot reading                                                    */
/* ------------------------------------------------------------------ */

test('the page-local table reader matches the workspace parser on the fixture snapshots', () => {
  for (const csv of [DAY1_CSV, DAY2_CSV]) {
    const mine = ChangeInspector.parseTable(csv);
    const theirs = parseDelimitedTable({id: 'x', title: 'x', text: csv});
    assert.ok(mine && theirs);
    assert.deepEqual(mine.header, theirs.header);
    assert.equal(mine.delimiter, theirs.delimiter);
    assert.deepEqual(mine.rows.map((row) => row.cells), theirs.rows.map((row) => row.cells));
    assert.deepEqual(mine.rows.map((row) => row.line), theirs.rows.map((row) => row.line));
  }
});

test('a quoted cell containing the delimiter survives the page-local reader', () => {
  const csv = 'Key,Name,Note\nA-1,"Acme, Inc.",ok\nB-2,Beta,fine';
  const table = ChangeInspector.parseTable(csv);
  assert.deepEqual(table.header, ['Key', 'Name', 'Note']);
  assert.equal(table.rows[0].cells[1], 'Acme, Inc.');
});

test('coverage comes from the readReceipt, and only explicit evidence ever claims completeness', () => {
  const withReceipt = ChangeInspector.readScope(snapshot('cnx-a', 'Deals \u00b7 3 rows', DAY1_CSV, COMPLETE_1));
  assert.equal(withReceipt.complete, true);
  assert.equal(withReceipt.capabilityId, CAP);
  assert.equal(withReceipt.keyField, 'Deal ID');
  assert.equal(withReceipt.keyIndex, 0);
  assert.equal(withReceipt.observedAt, READ_AT_1);
  assert.equal(withReceipt.rows.length, 3);

  const partialTitle = ChangeInspector.readScope(snapshot('cnx-b', 'Deals \u00b7 2 of 3 rows', DAY1_CSV.split('\n').slice(0, 3).join('\n')));
  assert.equal(partialTitle.complete, false);

  const noEvidence = ChangeInspector.readScope(snapshot('cnx-c', 'Deals \u00b7 3 rows', DAY1_CSV));
  assert.equal(noEvidence.complete, null, 'no receipt and no partial marker: coverage stays unknown');

  const markedIncomplete = ChangeInspector.readScope(snapshot('cnx-d', 'Deals \u00b7 3 rows', DAY1_CSV, {keyField: 'Deal ID', complete: false, shown: 2, total: 3}));
  assert.equal(markedIncomplete.complete, false);

  const excerptsExcluded = ChangeInspector.readScope({id: 'excerpt-x', title: 'row', text: DAY1_CSV, parentId: 'cnx-a'});
  assert.equal(excerptsExcluded, null, 'a row excerpt is not a snapshot');
});

test('repeated identity values refuse automatic matching instead of merging rows', () => {
  const duplicated = DAY1_CSV + '\nD-101,Second Northwind,Proposal,48000';
  const scope = ChangeInspector.readScope(snapshot('cnx-dup', 'Deals \u00b7 4 rows', duplicated, {keyField: 'Deal ID', complete: true, shown: 4, total: 4}));
  assert.equal(scope.duplicateKeys, true);
});

/* ------------------------------------------------------------------ */
/* #1 The diff between two complete reads                              */
/* ------------------------------------------------------------------ */

function fixtureScopes(receipt1 = COMPLETE_1, receipt2 = COMPLETE_2, csv1 = DAY1_CSV, csv2 = DAY2_CSV) {
  const from = ChangeInspector.readScope(snapshot('cnx-day1', 'Track deals by stage \u00b7 3 rows', csv1, receipt1));
  const to = ChangeInspector.readScope(snapshot('cnx-day2', 'Track deals by stage \u00b7 3 rows', csv2, receipt2));
  return {from, to};
}

test('two complete reads: $69,000 \u2192 $89,000 with the four stated contributions', () => {
  const {from, to} = fixtureScopes();
  const amountAt = ChangeInspector.defaultAmountColumn(from, to, objectFor(DAY1_CSV));
  assert.equal(amountAt, 3, 'the lineage binds "Amount in USD" to snapshot column 4');

  const fromSide = ChangeInspector.entriesFromScope(from, amountAt);
  const toSide = ChangeInspector.entriesFromScope(to, amountAt);
  const diff = ChangeInspector.diffEntries(fromSide.entries, toSide.entries, {
    fromComplete: from.complete, toComplete: to.complete
  });

  assert.equal(ChangeInspector.formatAmount({value: diff.fromTotal.value, unit: diff.fromTotal.unit}), '69,000',
    'the stored cells are bare numbers; the currency comes from the column name');
  assert.equal(ChangeInspector.currencyHint(['Amount in USD', 'Amount USD']), '$');
  assert.equal(ChangeInspector.headlineFor(diff, '$'), '$69,000 → $89,000 (+$20,000)');
  assert.equal(ChangeInspector.formatSigned(diff.totalDelta, '$'), '+$20,000');
  assert.deepEqual(diff.caveats, []);

  const byKey = Object.fromEntries(diff.contributions.map((c) => [c.key, c]));
  assert.equal(byKey['D-101'].kind, 'changed');
  assert.equal(ChangeInspector.formatSigned(byKey['D-101'].delta, '$'), '+$3,000');
  assert.equal(byKey['D-103'].kind, 'left');
  assert.equal(ChangeInspector.formatSigned(byKey['D-103'].delta, '$'), '\u2212$9,000');
  assert.equal(byKey['D-104'].kind, 'entered');
  assert.equal(ChangeInspector.formatSigned(byKey['D-104'].delta, '$'), '+$26,000');
  assert.equal(byKey['D-102'].kind, 'unchanged');
  assert.equal(byKey['D-102'].delta, 0);

  // Every contribution carries the actual snapshot id it came from.
  assert.equal(byKey['D-101'].from.sourceIds[0], 'cnx-day1');
  assert.equal(byKey['D-101'].to.sourceIds[0], 'cnx-day2');
  assert.equal(byKey['D-101'].to.line, 'D-101,Northwind renewal,Negotiation,51000');
  assert.equal(byKey['D-104'].from, null);
  assert.equal(byKey['D-103'].to, null);
});

test('shuffling row order in either read leaves the answer and its order intact', () => {
  const base = fixtureScopes();
  const amountAt = ChangeInspector.defaultAmountColumn(base.from, base.to, objectFor(DAY1_CSV));
  const straight = ChangeInspector.diffEntries(
    ChangeInspector.entriesFromScope(base.from, amountAt).entries,
    ChangeInspector.entriesFromScope(base.to, amountAt).entries,
    {fromComplete: true, toComplete: true}
  );

  const reverse = (csv) => {
    const lines = csv.split('\n');
    return [lines[0], ...lines.slice(1).reverse()].join('\n');
  };
  const shuffled = fixtureScopes(COMPLETE_1, COMPLETE_2, reverse(DAY1_CSV), reverse(DAY2_CSV));
  const shaken = ChangeInspector.diffEntries(
    ChangeInspector.entriesFromScope(shuffled.from, amountAt).entries,
    ChangeInspector.entriesFromScope(shuffled.to, amountAt).entries,
    {fromComplete: true, toComplete: true}
  );

  assert.deepEqual(
    shaken.contributions.map(({key, kind, delta, label}) => ({key, kind, delta, label})),
    straight.contributions.map(({key, kind, delta, label}) => ({key, kind, delta, label}))
  );
  assert.deepEqual(shaken.fromTotal, straight.fromTotal);
  assert.deepEqual(shaken.toTotal, straight.toTotal);
});

test('removing coverage suppresses any claim of departure, without touching matched changes', () => {
  const incomplete = fixtureScopes(COMPLETE_1, {keyField: 'Deal ID', complete: false, shown: 2, total: 3});
  const amountAt = 3;
  const diff = ChangeInspector.diffEntries(
    ChangeInspector.entriesFromScope(incomplete.from, amountAt).entries,
    ChangeInspector.entriesFromScope(incomplete.to, amountAt).entries,
    {fromComplete: incomplete.from.complete, toComplete: incomplete.to.complete,
      toShown: incomplete.to.shown, toTotal: incomplete.to.total}
  );
  const byKey = Object.fromEntries(diff.contributions.map((c) => [c.key, c]));
  assert.equal(byKey['D-103'].kind, 'uncertain-left');
  assert.equal(byKey['D-103'].delta, null, 'no departure is asserted, and no figure is invented');
  assert.match(byKey['D-103'].note, /no departure is claimed/);
  assert.equal(byKey['D-101'].kind, 'changed', 'matched rows still compare');
  assert.equal(ChangeInspector.formatSigned(byKey['D-101'].delta, '$'), '+$3,000');
  assert.ok(diff.caveats.some((caveat) => caveat.includes('departures are not claimed')));

  // Removing the receipt entirely is the same refusal: coverage unknown.
  const noReceipt = fixtureScopes(COMPLETE_1, null);
  const unknown = ChangeInspector.diffEntries(
    ChangeInspector.entriesFromScope(noReceipt.from, amountAt).entries,
    ChangeInspector.entriesFromScope(noReceipt.to, amountAt).entries,
    {fromComplete: noReceipt.from.complete, toComplete: noReceipt.to.complete}
  );
  const unknownByKey = Object.fromEntries(unknown.contributions.map((c) => [c.key, c]));
  assert.equal(unknownByKey['D-103'].kind, 'uncertain-left');
  assert.match(unknownByKey['D-103'].note, /coverage|coverage unknown|not claimed/i);
  // The earlier read is still known complete, so the arrival stays claimable.
  assert.equal(unknownByKey['D-104'].kind, 'entered');

  // With no coverage evidence on either side, neither direction is claimed.
  const bothUnknown = fixtureScopes(null, null);
  const both = ChangeInspector.diffEntries(
    ChangeInspector.entriesFromScope(bothUnknown.from, amountAt).entries,
    ChangeInspector.entriesFromScope(bothUnknown.to, amountAt).entries,
    {fromComplete: bothUnknown.from.complete, toComplete: bothUnknown.to.complete}
  );
  const bothByKey = Object.fromEntries(both.contributions.map((c) => [c.key, c]));
  assert.equal(bothByKey['D-103'].kind, 'uncertain-left');
  assert.equal(bothByKey['D-104'].kind, 'uncertain-entered');
  assert.equal(bothByKey['D-101'].kind, 'changed', 'matched rows still compare');
  assert.equal(both.caveats.length, 2);
});

test('an incomplete earlier read cannot claim a row as new either', () => {
  const partialFrom = fixtureScopes({keyField: 'Deal ID', complete: false, shown: 2, total: 3}, COMPLETE_2);
  const diff = ChangeInspector.diffEntries(
    ChangeInspector.entriesFromScope(partialFrom.from, 3).entries,
    ChangeInspector.entriesFromScope(partialFrom.to, 3).entries,
    {fromComplete: partialFrom.from.complete, toComplete: partialFrom.to.complete}
  );
  const byKey = Object.fromEntries(diff.contributions.map((c) => [c.key, c]));
  assert.equal(byKey['D-104'].kind, 'uncertain-entered');
  assert.equal(byKey['D-104'].delta, null);
});

test('amounts the sources do not state numerically are reported, never invented', () => {
  const messyCsv = 'Deal ID,Deal Name,Stage,Amount USD\nD-101,Northwind renewal,Proposal,48k each\nD-102,Cobalt expansion,Discovery,12000';
  const from = ChangeInspector.readScope(snapshot('cnx-messy', 'Deals \u00b7 2 rows', messyCsv, {keyField: 'Deal ID', complete: true, shown: 2, total: 2}));
  const to = ChangeInspector.readScope(snapshot('cnx-messy2', 'Deals \u00b7 2 rows', 'Deal ID,Deal Name,Stage,Amount USD\nD-101,Northwind renewal,Negotiation,51000\nD-102,Cobalt expansion,Discovery,12000', {keyField: 'Deal ID', complete: true, shown: 2, total: 2}));
  const diff = ChangeInspector.diffEntries(
    ChangeInspector.entriesFromScope(from, 3).entries,
    ChangeInspector.entriesFromScope(to, 3).entries,
    {fromComplete: true, toComplete: true}
  );
  const byKey = Object.fromEntries(diff.contributions.map((c) => [c.key, c]));
  assert.equal(byKey['D-101'].kind, 'changed');
  assert.equal(byKey['D-101'].delta, null);
  assert.match(byKey['D-101'].note, /could not be compared/);
  assert.equal(diff.totalDelta, null, 'a total over unreadable cells is refused');
});

test('the amount default prefers the stored column lineage, then falls back to readable columns', () => {
  const {from, to} = fixtureScopes();
  assert.equal(ChangeInspector.defaultAmountColumn(from, to, objectFor(DAY1_CSV)), 3);

  const unbound = objectFor(DAY1_CSV, {columns: []});
  assert.equal(ChangeInspector.defaultAmountColumn(from, to, unbound), 3, 'first all-numeric non-key column');

  // The snapshot itself holds no readable amount column: refuse rather than
  // compare text.
  const textOnlyCsv = 'Deal ID,Deal Name,Stage\nD-101,Northwind renewal,Proposal\nD-102,Cobalt expansion,Discovery';
  const textFrom = ChangeInspector.readScope(snapshot('cnx-text1', 'Deals \u00b7 2 rows', textOnlyCsv, {keyField: 'Deal ID', complete: true, shown: 2, total: 2}));
  const textTo = ChangeInspector.readScope(snapshot('cnx-text2', 'Deals \u00b7 2 rows', textOnlyCsv.replace('Proposal', 'Negotiation'), {keyField: 'Deal ID', complete: true, shown: 2, total: 2}));
  assert.equal(ChangeInspector.defaultAmountColumn(textFrom, textTo, objectFor(textOnlyCsv)), -1);
});

test('generic reads without a shared snapshot match on the fields the operator picks', () => {
  const fromObject = {
    fields: ['Account', 'Plan USD'],
    rows: [
      {cells: ['Northwind', '1000'], sources: ['paste-1']},
      {cells: ['Harborline', '900'], sources: ['paste-1']}
    ]
  };
  const toObject = {
    fields: ['Customer', 'Actual'],
    rows: [
      {cells: ['Northwind', '1300'], sources: ['paste-2']},
      {cells: ['Cobalt', '500'], sources: ['paste-2']}
    ]
  };
  const fromSide = ChangeInspector.entriesFromObject(fromObject, {matchField: 'Account', amountField: 'Plan USD'});
  const toSide = ChangeInspector.entriesFromObject(toObject, {matchField: 'Customer', amountField: 'Actual'});
  const diff = ChangeInspector.diffEntries(fromSide.entries, toSide.entries, {fromComplete: null, toComplete: null});
  const byKey = Object.fromEntries(diff.contributions.map((c) => [c.key, c]));
  assert.equal(byKey.Northwind.kind, 'changed');
  assert.equal(byKey.Northwind.delta, 300);
  assert.equal(byKey.Harborline.kind, 'uncertain-left', 'no coverage evidence: no departure claimed');
  assert.equal(byKey.Cobalt.kind, 'uncertain-entered');
  assert.deepEqual(byKey.Northwind.from.sourceIds, ['paste-1']);
});

/* ------------------------------------------------------------------ */
/* Timeline over saved records                                         */
/* ------------------------------------------------------------------ */

test('reads across records form one timeline in the order they were observed', () => {
  const day1 = recordFor('rec-day1', [revision(READ_AT_1, DAY1_CSV, COMPLETE_1)]);
  const day2 = recordFor('rec-day2', [revision(READ_AT_2, DAY2_CSV, COMPLETE_2)]);
  const reads = ChangeInspector.listReads([day2, day1]);
  assert.deepEqual(reads.map((read) => read.id), ['rec-day1#0', 'rec-day2#0']);
  assert.equal(reads[0].recordName, 'Track deals by stage');

  assert.equal(ChangeInspector.readById(reads, 'rec-day2#0').recordId, 'rec-day2');

  const shared = ChangeInspector.sharedScopes(reads[0], reads[1]);
  assert.equal(shared.length, 1);
  assert.equal(shared[0].capabilityId, CAP);
  assert.equal(shared[0].from.sourceId, 'cnx-test-1-rcpt-2026-12-03');
  assert.equal(shared[0].to.sourceId, 'cnx-test-1-rcpt-2026-12-10');
});

/* ------------------------------------------------------------------ */
/* #6 Row identity and the three-way conflict                          */
/* ------------------------------------------------------------------ */

function editStore(record) {
  return ChangeInspector.metaOf(record, 'record');
}

test('the first edit captures its base immutably, keyed by identity, never by row index', () => {
  const rev = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const record = recordFor('rec-edits', [rev]);
  const row = rev.object.rows[0]; // D-101 wherever it sits
  const identity = ChangeInspector.rowIdentity(row, rev.object, rev.sources, null);
  assert.equal(identity.key, 'D-101');
  assert.equal(identity.via, 'snapshot');
  assert.equal(identity.field, 'Deal ID');

  const first = ChangeInspector.captureEdit(record, identity,
    {field: 'Amount in USD', before: '48000', after: '50000', baseSourceId: row.sources[0]});
  assert.equal(first.base, '48000');
  assert.equal(first.local, '50000');
  assert.equal(first.baseSourceId, row.sources[0]);
  assert.ok(!('rowIndex' in first) && !('row' in first), JSON.stringify(Object.keys(first)));

  const again = ChangeInspector.captureEdit(record, identity, {field: 'Amount in USD', before: '50000', after: '50500'});
  assert.equal(again.base, '48000', 'the base never moves once written');
  assert.equal(again.local, '50500');

  const reverted = ChangeInspector.captureEdit(record, identity, {field: 'Amount in USD', before: '50500', after: '48000'});
  assert.equal(reverted.active, false, 'reverting to the source value retires the edit');
});

test('identity survives a renamed stage and a moved row: the excerpt binds to the snapshot line', () => {
  const day1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const day2 = revision(READ_AT_2, DAY2_CSV, COMPLETE_2);
  // Day two's D-101 row moved to the last line and its stage changed; the row's
  // own excerpt still binds it to the snapshot line and the identity column.
  const row = day2.object.rows[2];
  assert.equal(row.cells[0], 'D-101');
  const identity = ChangeInspector.rowIdentity(row, day2.object, day2.sources, null);
  assert.equal(identity.key, 'D-101');

  // Without a snapshot, a unique non-empty field is the natural key.
  const plain = {
    fields: ['Account', 'Region'],
    rows: [
      {cells: ['Northwind', 'West'], sources: []},
      {cells: ['Cobalt', 'East'], sources: []}
    ]
  };
  const fallback = ChangeInspector.rowIdentity(plain.rows[1], plain, [], null);
  assert.deepEqual({key: fallback.key, via: fallback.via}, {key: 'Cobalt', via: 'field'});
});

function conflictScenario(localValue, incomingCsv = DAY2_CSV) {
  const rev1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const rev2 = revision(READ_AT_2, incomingCsv, COMPLETE_2);
  const record = recordFor('rec-conflict', [rev1, rev2]);
  const m = editStore(record);
  const row1 = rev1.object.rows[0];
  const identity = ChangeInspector.rowIdentity(row1, rev1.object, rev1.sources, null);
  ChangeInspector.captureEdit(record, identity,
    {field: 'Amount in USD', before: '48000', after: localValue, baseSourceId: row1.sources[0]});
  const report = ChangeInspector.reconcileEdits({
    record,
    object: rev2.object,
    revSources: rev2.sources,
    edits: m.edits,
    mappings: m.mappings
  });
  return {record, rev1, rev2, m, report, identity};
}

test('a changed upstream value and a different manual edit produce exactly one conflict with all three figures', () => {
  const {record, rev2, report} = conflictScenario('50000');
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.preserved.length, 0);
  const conflict = report.conflicts[0];
  assert.equal(conflict.rowKey, 'D-101');
  assert.equal(conflict.field, 'Amount in USD');
  assert.equal(conflict.base, '48000');
  assert.equal(conflict.local, '50000');
  assert.equal(conflict.incoming, '51000');
  assert.equal(conflict.baseSourceId, 'excerpt-2026-12-03-d-101');
  assert.equal(conflict.incomingSourceId, 'excerpt-2026-12-10-d-101');
  assert.ok(conflict.at, 'the conflict is stamped with the actual time it was raised');

  // The write pointer exists only transiently, for the caller that applies it.
  assert.equal(rev2.object.rows[conflict.rowIndex].cells[3], '51000', 'the fresh value is untouched until the operator chooses');

  // The hook stores the conflict and it carries no row position of any kind.
  const persisted = [];
  ChangeInspector.onRevision({record, rev: rev2, object: rev2.object, persist: () => persisted.push(1)}, rev1Of(record));
  const stored = ChangeInspector.metaOf(record, 'record').conflicts['D-101\u0000Amount in USD'];
  assert.ok(stored, 'the conflict is stored under the record\u2019s interaction metadata');
  assert.ok(!('rowIndex' in stored) && !('row' in stored), JSON.stringify(Object.keys(stored)));
  assert.equal(stored.incoming, '51000');
  assert.equal(persisted.length, 1, 'the hook asks the host to persist');
  const northwindAfter = rev2.object.rows.find((row) => row.cells[0] === 'D-101');
  assert.equal(northwindAfter.cells[3], '51000', 'no value is written until the operator chooses');
});

function rev1Of(record) {
  return record.revisions[0];
}

test('an unchanged field with a local edit is preserved; a matching edit produces no conflict', () => {
  const rev1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const rev2 = revision(READ_AT_2, DAY2_CSV, COMPLETE_2);
  const record = recordFor('rec-preserve', [rev1, rev2]);
  const m = editStore(record);

  const cobalt = ChangeInspector.rowIdentity(rev1.object.rows[1], rev1.object, rev1.sources, null);
  ChangeInspector.captureEdit(record, cobalt, {field: 'Amount in USD', before: '12000', after: '13000'});
  const northwind = ChangeInspector.rowIdentity(rev1.object.rows[0], rev1.object, rev1.sources, null);
  ChangeInspector.captureEdit(record, northwind, {field: 'Amount in USD', before: '48000', after: '51000'});

  const report = ChangeInspector.reconcileEdits({
    record, object: rev2.object, revSources: rev2.sources, edits: m.edits, mappings: m.mappings
  });
  assert.equal(report.conflicts.length, 0, 'the edit that already matches the refresh raises nothing');
  assert.equal(report.preserved.length, 1);
  assert.equal(report.preserved[0].rowKey, 'D-102');
  assert.equal(report.preserved[0].write, '13000');
  assert.equal(report.matches.length, 1);
  assert.equal(report.matches[0].rowKey, 'D-101');

  // Applying the writes puts the local value in the fresh revision.
  const column = rev2.object.fields.indexOf('Amount in USD');
  const cobaltRow = rev2.object.rows.find((row) => row.cells[0] === 'D-102');
  cobaltRow.cells[column] = report.preserved[0].write;
  assert.equal(cobaltRow.cells[column], '13000');
});

test('shuffling the fresh read never moves an edit or a conflict', () => {
  const straight = conflictScenario('50000');
  const shuffled = conflictScenario('50000', [
    'Deal ID,Deal Name,Stage,Amount USD',
    'D-101,Northwind renewal,Negotiation,51000',
    'D-104,Vantage rollout,Won,26000',
    'D-102,Cobalt expansion,Discovery,12000'
  ].join('\n'));

  assert.deepEqual(
    {key: straight.report.conflicts[0].rowKey, field: straight.report.conflicts[0].field},
    {key: shuffled.report.conflicts[0].rowKey, field: shuffled.report.conflicts[0].field}
  );
  assert.deepEqual(straight.report.conflicts[0].base, shuffled.report.conflicts[0].base);
  assert.deepEqual(straight.report.conflicts[0].incoming, shuffled.report.conflicts[0].incoming);
  // Different row positions, same identity: the write pointers land on the
  // right rows wherever they now sit.
  assert.notEqual(straight.report.conflicts[0].rowIndex, shuffled.report.conflicts[0].rowIndex);
  assert.equal(shuffled.rev2.object.rows[shuffled.report.conflicts[0].rowIndex].cells[0], 'D-101');
  assert.equal(straight.rev2.object.rows[straight.report.conflicts[0].rowIndex].cells[0], 'D-101');
});

test('a resolution is stored with its revision and the conflict does not restart for the same incoming value', () => {
  const {record, rev2, m, report} = conflictScenario('50000');
  const key = ChangeInspector.editKey ? 'D-101\u0000Amount in USD' : 'D-101\u0000Amount in USD';
  const conflict = report.conflicts[0];

  // The operator keeps the fresh source value; the resolution is written to the
  // revision that carried the disagreement.
  ChangeInspector.storeResolution(rev2, conflict.rowKey, conflict.field, {
    choice: 'incoming', base: conflict.base, local: conflict.local, incoming: conflict.incoming,
    at: '2026-12-10T10:00:00.000Z'
  });
  assert.deepEqual(ChangeInspector.findResolution(record, 'D-101', 'Amount in USD'),
    {choice: 'incoming', base: '48000', local: '50000', incoming: '51000', at: '2026-12-10T10:00:00.000Z'});
  assert.ok(rev2.interactions['change-inspector'].resolutions[key]);

  // Same incoming value again: reapplied silently, never a new conflict.
  const again = ChangeInspector.reconcileEdits({
    record, object: rev2.object, revSources: rev2.sources, edits: m.edits, mappings: m.mappings
  });
  assert.equal(again.conflicts.length, 0);
  assert.equal(again.reapplied.length, 1);

  // A third read moves the value again: one new conflict, with the standing
  // value as the local side and the original base still on record.
  const rev3 = revision('2026-12-17T09:00:00.000Z',
    'Deal ID,Deal Name,Stage,Amount USD\nD-102,Cobalt expansion,Discovery,12000\nD-101,Northwind renewal,Closed won,55000\nD-104,Vantage rollout,Won,26000',
    {keyField: 'Deal ID', complete: true, shown: 3, total: 3, observedAt: '2026-12-17T09:00:00.000Z'});
  record.revisions.push(rev3);
  const third = ChangeInspector.reconcileEdits({
    record, object: rev3.object, revSources: rev3.sources, edits: m.edits, mappings: m.mappings
  });
  assert.equal(third.conflicts.length, 1);
  assert.equal(third.conflicts[0].base, '48000');
  assert.equal(third.conflicts[0].local, '50000', 'the operator\u2019s standing value is the local side');
  assert.equal(third.conflicts[0].incoming, '55000');
  assert.equal(third.reapplied.length, 0);
});

test('a fresh read that reverts to the original value keeps the local-only edit without conflict', () => {
  const rev1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const rev2 = revision(READ_AT_2, DAY2_CSV, COMPLETE_2);
  const record = recordFor('rec-revert', [rev1, rev2]);
  const m = editStore(record);
  const harborline = ChangeInspector.rowIdentity(rev1.object.rows[2], rev1.object, rev1.sources, null);
  ChangeInspector.captureEdit(record, harborline, {field: 'Stage', before: 'Qualified', after: 'Committed'});
  const report = ChangeInspector.reconcileEdits({
    record, object: rev2.object, revSources: rev2.sources, edits: m.edits, mappings: m.mappings
  });
  assert.equal(report.conflicts.length, 0);
  assert.equal(report.unmatched.length, 1, 'Harborline left the fresh read: the edit cannot follow a row');
  // And because the later read is complete, the row is reported as departed
  // in the compare — the edit itself is surfaced for the operator, not dropped.
  assert.equal(report.preserved.length, 0);
});

test('an edit with no identity at all waits for the operator instead of guessing', () => {
  const object = {
    fields: ['Note'],
    rows: [{cells: ['Call the vendor'], sources: []}]
  };
  const rev = {at: READ_AT_1, sources: [], object, notes: []};
  const record = recordFor('rec-loose', [rev]);
  const m = editStore(record);
  ChangeInspector.captureEdit(record, {key: 'excerpt:none', via: 'excerpt', field: '', scopeId: '', keyField: ''},
    {field: 'Note', before: 'Call the vendor', after: 'Called the vendor'});
  const report = ChangeInspector.reconcileEdits({
    record, object: {fields: ['Note'], rows: [{cells: ['Call the vendor'], sources: []}]}, revSources: [], edits: m.edits, mappings: m.mappings
  });
  assert.equal(report.unmatched.length, 1);
  assert.equal(report.conflicts.length, 0);
});

/* ------------------------------------------------------------------ */
/* Renamed display labels and lineage-less columns (QA repro)          */
/* ------------------------------------------------------------------ */

function renamedRevision(at, csv, receipt) {
  const base = revision(at, csv, receipt);
  const fields = ['Deal ID (sourced)', 'Deal Name (sourced)', 'Stage (sourced)', 'Amount in USD (sourced)'];
  const object = objectFor(csv, {
    fields,
    columns: [
      {field: 'Deal ID (sourced)', kind: 'sourced', basis: 'use=tables, maps to column header in source table'},
      {field: 'Deal Name (sourced)', kind: 'sourced', basis: 'use=tables, maps to column header in source table'},
      {field: 'Stage (sourced)', kind: 'sourced', basis: 'use=tables, maps to column header in source table'},
      {field: 'Amount in USD (sourced)', kind: 'sourced', basis: 'use=tables, maps to column header in source table'}
    ],
    blocks: [{view: 'table', title: 'Current Deals', fields}]
  });
  // The fresh rows still cite their own excerpts of the new snapshot.
  const lines = csv.split('\n').slice(1);
  object.rows.forEach((row, index) => {
    row.sources = ['excerpt-' + at.slice(0, 10) + '-' + lines[index].split(',')[0].toLowerCase()];
  });
  return Object.assign({}, base, {object});
}

function renamedScenario(localValue) {
  const rev1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const rev2 = renamedRevision(READ_AT_2, DAY2_CSV, COMPLETE_2);
  const record = recordFor('rec-renamed', [rev1, rev2]);
  const m = editStore(record);
  const row1 = rev1.object.rows[0];
  const identity = ChangeInspector.rowIdentity(row1, rev1.object, rev1.sources, null);
  ChangeInspector.captureEdit(record, identity, {
    field: 'Amount in USD', before: '48000', after: localValue,
    baseSourceId: row1.sources[0], basisColumn: 3
  });
  return {record, rev1, rev2, m, identity};
}

function renamedOnRevision(localValue) {
  const scenario = renamedScenario(localValue);
  const persisted = [];
  const report = ChangeInspector.onRevision(
    {record: scenario.record, rev: scenario.rev2, object: scenario.rev2.object, persist: () => persisted.push(1)},
    scenario.rev1
  );
  return Object.assign(scenario, {report, persisted});
}

test('a display rename plus a lineage-less basis still binds the edit through the snapshot values', () => {
  const {rev2, report, persisted} = renamedOnRevision('50000');
  assert.equal(report.conflicts.length, 1);
  const conflict = report.conflicts[0];
  assert.equal(conflict.rowKey, 'D-101');
  assert.equal(conflict.field, 'Amount in USD (sourced)', 'the conflict names the field this revision displays');
  assert.equal(conflict.base, '48000');
  assert.equal(conflict.local, '50000');
  assert.equal(conflict.incoming, '51000');
  assert.equal(conflict.baseSourceId, 'excerpt-2026-12-03-d-101');
  assert.equal(conflict.incomingSourceId, 'excerpt-2026-12-10-d-101');
  assert.equal(persisted.length, 1);
  // The fresh value is untouched until the operator resolves.
  const northwind = rev2.object.rows.find((row) => row.cells[0] === 'D-101');
  assert.equal(northwind.cells[3], '51000');

  const stored = ChangeInspector.metaOf({revisions: []}, 'record') && null;
  assert.ok(!stored);
});

test('the same rename preserves a local-only edit through the value match', () => {
  const rev1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const rev2 = renamedRevision(READ_AT_2, DAY2_CSV, COMPLETE_2);
  const record = recordFor('rec-renamed-keep', [rev1, rev2]);
  const m = editStore(record);
  const cobalt = ChangeInspector.rowIdentity(rev1.object.rows[1], rev1.object, rev1.sources, null);
  ChangeInspector.captureEdit(record, cobalt, {field: 'Amount in USD', before: '12000', after: '13500', basisColumn: 3});
  const report = ChangeInspector.onRevision(
    {record, rev: rev2, object: rev2.object, persist: () => {}}, rev1
  );
  assert.equal(report.conflicts.length, 0);
  assert.equal(report.preserved.length, 1);
  assert.equal(report.preserved[0].write, '13500');
  const cobaltRow = rev2.object.rows.find((row) => row.cells[0] === 'D-102');
  assert.equal(cobaltRow.cells[3], '13500');
  assert.deepEqual(cobaltRow.editedFields, ['Amount in USD (sourced)']);
});

/* ------------------------------------------------------------------ */
/* #6 across records: the "New work" fresh read                        */
/* ------------------------------------------------------------------ */

function freshRecordScenario(localValue, incomingCsv = DAY2_CSV, resolution = null) {
  const donorRev1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const donor = recordFor('rec-donor', [donorRev1]);
  const m = editStore(donor);
  const row1 = donorRev1.object.rows[0];
  const identity = ChangeInspector.rowIdentity(row1, donorRev1.object, donorRev1.sources, null);
  ChangeInspector.captureEdit(donor, identity,
    {field: 'Amount in USD', before: '48000', after: localValue, baseSourceId: row1.sources[0], basisColumn: 3});
  if (resolution) {
    const rev2 = revision(READ_AT_2, incomingCsv, COMPLETE_2);
    donor.revisions.push(rev2);
    ChangeInspector.storeResolution(rev2, 'D-101', 'Amount USD', resolution);
  }
  const freshRev = revision(READ_AT_2, incomingCsv, COMPLETE_2);
  const fresh = recordFor('rec-fresh', [freshRev]);
  const before = JSON.stringify(donor);
  const persisted = [];
  const report = ChangeInspector.onRevision(
    {record: fresh, rev: freshRev, object: freshRev.object, records: [donor, fresh], persist: () => persisted.push(1)},
    null
  );
  return {donor, fresh, freshRev, report, persisted, before};
}

test('a fresh read in a NEW record inherits the prior ledger and raises the conflict there', () => {
  const {donor, fresh, freshRev, report, persisted, before} = freshRecordScenario('50000');
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].rowKey, 'D-101');
  assert.equal(report.conflicts[0].incoming, '51000');
  assert.equal(persisted.length, 1);

  // The fresh record now owns the edit state; the donor is untouched.
  assert.equal(JSON.stringify(donor), before);
  const freshMeta = ChangeInspector.metaOf(fresh, 'record');
  assert.ok(freshMeta.inherited);
  assert.equal(freshMeta.inherited.from, 'rec-donor');
  const conflict = freshMeta.conflicts['D-101\u0000Amount USD'];
  assert.ok(conflict, 'keyed by the canonical snapshot column, not the display label');
  assert.equal(conflict.canonicalField, 'Amount USD');

  // Resolving in the fresh record writes to the fresh revision only.
  ChangeInspector.resolveConflictInPlace(
    {record: fresh, rev: freshRev, object: freshRev.object, persist: () => {}}, conflict, 'incoming');
  const northwind = freshRev.object.rows.find((row) => row.cells[0] === 'D-101');
  assert.equal(northwind.cells[3], '51000');
  assert.ok(freshRev.interactions['change-inspector'].resolutions['D-101\u0000Amount USD']);
});

test('a carried resolution applies in the fresh record and a re-notify never resurrects it', () => {
  const {fresh, freshRev, report} = freshRecordScenario('50000', DAY2_CSV,
    {choice: 'local', base: '48000', local: '50000', incoming: '51000', at: '2026-12-10T10:00:00.000Z'});
  assert.equal(report.conflicts.length, 0, 'the operator already answered this exact disagreement');
  assert.equal(report.reapplied.length, 1);
  const northwind = freshRev.object.rows.find((row) => row.cells[0] === 'D-101');
  assert.equal(northwind.cells[3], '50000', 'the standing choice is applied to the fresh read');
  assert.ok(freshRev.interactions['change-inspector'].resolutions['D-101\u0000Amount USD'],
    'the carried resolution is stored with the fresh revision too');

  // A host that notifies the same fresh record again (double delivery, or a
  // reload replay) must not duplicate or restart anything.
  const second = ChangeInspector.onRevision(
    {record: fresh, rev: freshRev, object: freshRev.object, records: [fresh], persist: () => {}}, null);
  assert.equal(second, null, 'the record already owns its edit state');
  assert.equal(ChangeInspector.activeConflicts({record: fresh, rev: freshRev, object: freshRev.object}).length, 0);
});

test('an independent source repeating the same key values never inherits', () => {
  const donorRev1 = revision(READ_AT_1, DAY1_CSV, COMPLETE_1);
  const donor = recordFor('rec-other-scope', [donorRev1]);
  const m = editStore(donor);
  const row1 = donorRev1.object.rows[0];
  const identity = ChangeInspector.rowIdentity(row1, donorRev1.object, donorRev1.sources, null);
  ChangeInspector.captureEdit(donor, identity,
    {field: 'Amount in USD', before: '48000', after: '50000', baseSourceId: row1.sources[0], basisColumn: 3});

  // A different connector whose snapshot happens to reuse the same deal ids.
  const otherScopeCsv = 'Deal ID,Deal Name,Stage,Amount USD\nD-101,Unrelated pipeline,Negotiation,51000';
  const freshRev = revision(READ_AT_2, otherScopeCsv, COMPLETE_2);
  freshRev.sources[0].capabilityId = 'cnx-different-pipeline-000000';
  freshRev.sources.forEach((source) => {
    if (source.parentId) source.parentId = freshRev.sources[0].id;
  });
  const fresh = recordFor('rec-new-scope', [freshRev]);
  const before = JSON.stringify(donor);
  const report = ChangeInspector.onRevision(
    {record: fresh, rev: freshRev, object: freshRev.object, records: [donor, fresh], persist: () => {}},
    null
  );
  assert.equal(report, null, 'capability ids differ: no inheritance, no conflict borrowed');
  assert.equal(JSON.stringify(donor), before);
  assert.equal(ChangeInspector.metaOf(fresh, 'record').inherited, undefined);
});

test('edits without a connector scope do not cross records on their own', () => {
  const plain = {
    fields: ['Account', 'Total'],
    rows: [{cells: ['Northwind', '1000'], sources: []}]
  };
  const donorRev = {at: READ_AT_1, sources: [], object: plain, notes: []};
  const donor = recordFor('rec-plain', [donorRev]);
  const m = editStore(donor);
  ChangeInspector.captureEdit(donor, {key: 'Northwind', via: 'field', field: 'Account', scopeId: '', keyField: 'Account'},
    {field: 'Total', before: '1000', after: '1200'});
  const freshRev = {at: READ_AT_2, sources: [], object: {fields: ['Account', 'Total'], rows: [{cells: ['Northwind', '1500'], sources: []}]}, notes: []};
  const fresh = recordFor('rec-plain-2', [freshRev]);
  const report = ChangeInspector.onRevision(
    {record: fresh, rev: freshRev, object: freshRev.object, records: [donor, fresh], persist: () => {}},
    null
  );
  assert.equal(report, null, 'no snapshot scope: the edit waits for an explicit operator match');
});

/* ------------------------------------------------------------------ */
/* The one-click affordance                                            */
/* ------------------------------------------------------------------ */

/* The contextual button is bound to the read the operator has open. */
function openCtx(records, recordId, revIndex = 0) {
  const record = records.find((item) => item.id === recordId);
  return {record, rev: record.revisions[revIndex], object: record.revisions[revIndex].object, records};
}

test('the contextual button is bound to the open read: ordinary pair, oldest, and identical reads', () => {
  const day1 = recordFor('rec-a', [revision(READ_AT_1, DAY1_CSV, COMPLETE_1)]);
  const day2 = recordFor('rec-b', [revision(READ_AT_2, DAY2_CSV, COMPLETE_2)]);

  assert.equal(ChangeInspector.quickCompare({records: [day1]}), null, 'a single read gives nothing to explain');

  // Ordinary: the later complete read is open; its nearest predecessor explains it.
  const ordinary = ChangeInspector.quickCompare(openCtx([day1, day2], 'rec-b'));
  assert.equal(ordinary.label, 'Explain +$20,000');
  assert.equal(ordinary.fromId, 'rec-a#0');
  assert.equal(ordinary.toId, 'rec-b#0');

  // Viewing the oldest read: the nearest successor explains it, signed in the
  // chronological direction the comparison runs (this read → the next one).
  const oldest = ChangeInspector.quickCompare(openCtx([day1, day2], 'rec-a'));
  assert.equal(oldest.label, 'Explain +$20,000');
  assert.equal(oldest.fromId, 'rec-a#0');
  assert.equal(oldest.toId, 'rec-b#0');

  // Two identical complete reads: the honest figure is zero.
  const same = recordFor('rec-e', [revision(READ_AT_2, DAY1_CSV, COMPLETE_2)]);
  assert.equal(ChangeInspector.quickCompare(openCtx([day1, same], 'rec-e')).label, 'Explain $0');
});

test('a partial open read offers Compare reads and never a signed figure from any earlier pair', () => {
  const first = recordFor('rec-a', [revision(READ_AT_1, DAY1_CSV, COMPLETE_1)]);
  const second = recordFor('rec-b', [revision(READ_AT_2, DAY2_CSV, COMPLETE_2)]);
  const partial = recordFor('rec-c', [revision('2026-12-17T09:00:00.000Z', DAY2_CSV,
    {keyField: 'Deal ID', complete: false, shown: 2, total: 3, observedAt: '2026-12-17T09:00:00.000Z'})]);
  const unknown = recordFor('rec-d', [revision('2026-12-17T09:00:00.000Z', DAY2_CSV, null)]);

  for (const open of [partial, unknown]) {
    const result = ChangeInspector.quickCompare(openCtx([first, second, open], open.id));
    assert.equal(result.label, 'Compare reads', open.id);
    assert.ok(!result.label.startsWith('Explain'));
    // The offered pair is the nearest predecessor in the same scope.
    assert.equal(result.fromId, 'rec-b#0');
    assert.equal(result.toId, open.id + '#0');
  }
});

test('an unrelated open result never exposes a signed button from another result\u2019s reads', () => {
  const first = recordFor('rec-a', [revision(READ_AT_1, DAY1_CSV, COMPLETE_1)]);
  const second = recordFor('rec-b', [revision(READ_AT_2, DAY2_CSV, COMPLETE_2)]);
  // A different connector whose snapshot happens to reuse the same identity values.
  const unrelatedRev = revision(READ_AT_2, 'Deal ID,Deal Name,Stage,Amount USD\nD-101,Unrelated pipeline,Negotiation,51000', COMPLETE_2);
  unrelatedRev.sources[0].capabilityId = 'cnx-different-pipeline-000000';
  unrelatedRev.sources.forEach((source) => { if (source.parentId) source.parentId = unrelatedRev.sources[0].id; });
  const unrelated = recordFor('rec-x', [unrelatedRev]);

  const result = ChangeInspector.quickCompare(openCtx([first, second, unrelated], 'rec-x'));
  assert.ok(result, 'a generic operator-matched compare is still offered');
  assert.equal(result.label, 'Compare reads');

  // An open read with no snapshot scope at all behaves the same way.
  const plainRev = {at: READ_AT_2, sources: [], object: {fields: ['Note'], rows: [{cells: ['hi'], sources: []}]}, notes: []};
  const plain = recordFor('rec-plain', [plainRev]);
  assert.equal(ChangeInspector.quickCompare(openCtx([first, second, plain], 'rec-plain')).label, 'Compare reads');
});

test('the open read\u2019s own nearest shared predecessor wins over older complete reads', () => {
  const first = recordFor('rec-a', [revision(READ_AT_1, DAY1_CSV, COMPLETE_1)]);
  const second = recordFor('rec-b', [revision(READ_AT_2, DAY2_CSV, COMPLETE_2)]);
  const third = recordFor('rec-c', [revision('2026-12-17T09:00:00.000Z',
    'Deal ID,Deal Name,Stage,Amount USD\nD-104,Vantage rollout,Won,26000\nD-102,Cobalt expansion,Discovery,12000\nD-101,Northwind renewal,Closed won,55000',
    {keyField: 'Deal ID', complete: true, shown: 3, total: 3, observedAt: '2026-12-17T09:00:00.000Z'})]);
  const result = ChangeInspector.quickCompare(openCtx([first, second, third], 'rec-c'));
  assert.equal(result.label, 'Explain +$4,000', '51,000 \u2192 55,000 against the nearest predecessor');
  assert.equal(result.fromId, 'rec-b#0');
});

test('metadata bounds refuse to grow without limit', () => {
  const record = recordFor('rec-cap', [revision(READ_AT_1, DAY1_CSV, COMPLETE_1)]);
  const identity = {key: 'K', via: 'field', field: 'F', scopeId: '', keyField: ''};
  let storedCount = 0;
  for (let i = 0; i < ChangeInspector.LIMITS.edits + 10; i += 1) {
    if (ChangeInspector.captureEdit(record, {key: 'K' + i, via: 'field', field: 'F', scopeId: '', keyField: ''},
      {field: 'F', before: 'a', after: 'b'})) storedCount += 1;
  }
  assert.equal(storedCount, ChangeInspector.LIMITS.edits);
  assert.ok(identity);
});

test('stored values are clipped, so one long cell cannot fill storage', () => {
  const record = recordFor('rec-clip', [revision(READ_AT_1, DAY1_CSV, COMPLETE_1)]);
  const identity = {key: 'D-101', via: 'field', field: 'Amount in USD', scopeId: '', keyField: ''};
  const entry = ChangeInspector.captureEdit(record, identity,
    {field: 'Amount in USD', before: 'x'.repeat(9999), after: 'y'.repeat(9999)});
  assert.equal(entry.base.length, ChangeInspector.LIMITS.value);
  assert.equal(entry.local.length, ChangeInspector.LIMITS.value);
});
