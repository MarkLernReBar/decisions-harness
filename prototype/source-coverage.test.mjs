// Tests for partial evidence when a linked read is incomplete.
//
// Synthetic data only, no model, no network, no service. Each test pins one behaviour the
// release needs: the typed note boundary, the refusal cases, and the object that is
// delivered when independent work is still available.
//
//   node --test prototype/source-coverage.test.mjs

import {test} from 'node:test';
import assert from 'node:assert/strict';

import {readCoverage, coverageResult, coverageLimits} from './source-coverage.mjs';
import {WorkInputError, limits, parseDelimitedTable, validateWorkObject} from './work-object.mjs';

const invoiceCsv = [
  'Invoice,Amount,Owner',
  'INV-1,120.00,Ana',
  'INV-2,90.50,Bo'
].join('\n');

const inputWith = (...sources) => ({prompt: 'Which invoices are overdue?', sources, history: [], previous: null});
const source = (id = 'ledger', title = 'Open invoices', text = invoiceCsv) => ({id, title, text});

const unavailable = (extra = {}) => ({
  kind: 'unavailable',
  id: 'crm-export',
  reason: 'timeout',
  message: 'The CRM export timed out after 30 seconds.',
  repair: 'Reconnect the CRM connector and read again.',
  ...extra
});

// Every row must cite a snapshot the object can reopen, and every citation must be one of
// those snapshots. Ids are the browser's immutable source ids, passed through untouched.
function assertEvidenceCloses(result) {
  const ids = new Set(result.inlineSources.map((entry) => entry.id));
  assert.deepEqual(result.citations, [...new Set(result.citations)], 'citations are unique');
  for (const id of result.citations) assert.ok(ids.has(id), 'citation ' + id + ' is an inline source');
  for (const row of result.object.rows) {
    assert.ok(row.sources.length, 'every row cites evidence');
    for (const id of row.sources) assert.ok(ids.has(id), 'row source ' + id + ' is an inline source');
  }
  for (const id of ids) assert.match(id, /^[a-zA-Z0-9_-]{1,64}$/);
}

// ---------------------------------------------------------------------------
// readCoverage: the typed summary-note boundary.
// ---------------------------------------------------------------------------

test('readCoverage rejects a note shape it cannot read instead of coercing it', () => {
  const bad = [
    ['a bare string', /Coverage must be a list of notes/],
    [{notes: 'nope'}, /Coverage must be a list of notes/],
    [{notes: [null]}, /is not a record/],
    [{notes: [{message: 'x'}]}, /kind/],
    [{notes: [{kind: 'telepathy', message: 'x'}]}, /kind must be one of/],
    [{notes: [{kind: 'truncated'}]}, /message must be text/],
    [{notes: [{kind: 'truncated', message: null}]}, /message must be text/],
    [{notes: [{kind: 'truncated', message: 'x', id: 7}]}, /id must be text/],
    [{notes: [{kind: 'truncated', message: 'x', reason: []}]}, /reason must be text/],
    [{notes: [{kind: 'truncated', message: 'x', repair: {}}]}, /repair must be text/]
  ];
  for (const [raw, expected] of bad) assert.throws(() => readCoverage(raw), expected);

  let error;
  try { readCoverage([{kind: 'truncated'}]); } catch (thrown) { error = thrown; }
  assert.ok(error instanceof WorkInputError);
  assert.equal(error.status, 400);
});

test('readCoverage refuses more notes than the work object can carry', () => {
  const notes = Array.from({length: coverageLimits.notes + 1}, () => ({kind: 'truncated', message: 'short read'}));
  assert.throws(() => readCoverage(notes), /more than/);
});

test('readCoverage types the notes and decides what blocks a complete report', () => {
  const coverage = readCoverage([
    unavailable(),
    {kind: 'truncated', id: 'account-export', message: 'The export stopped at row 400 of 9,000.'},
    {kind: 'limit', message: 'Only the first 2,000 rows are read.'},
    {kind: 'fields-missing', id: 'invoice-export', message: 'No due date column was returned.'}
  ]);
  assert.equal(coverage.notes.length, 4);
  assert.equal(coverage.notes[0].id, 'crm-export');
  assert.equal(coverage.notes[0].reason, 'timeout');
  assert.equal(coverage.notes[0].repair, 'Reconnect the CRM connector and read again.');
  assert.equal(coverage.blocking, true);
  assert.deepEqual(coverage.counts, {total: 4, unavailable: 1, truncated: 1, limit: 1, fieldsMissing: 1});
  assert.deepEqual(readCoverage(null), {
    notes: [], blocking: false, counts: {total: 0, unavailable: 0, truncated: 0, limit: 0, fieldsMissing: 0}
  });
});

test('a missing field blocks a complete report too, because a rule may depend on it', () => {
  const coverage = readCoverage([{kind: 'fields-missing', id: 'invoice-export', message: 'No due date column was returned.'}]);
  assert.equal(coverage.blocking, true);
  assert.equal(coverage.counts.fieldsMissing, 1);
  const result = coverageResult(inputWith(source()), [{kind: 'fields-missing', id: 'invoice-export', message: 'No due date column was returned.'}]);
  assert.ok(result, 'the usable rows are carried, not refused');
  assert.equal(result.object.rows.length, 2);
  assert.ok(result.object.notes.some((note) => note.startsWith('[fields-missing] ')), 'the exact kind is shown');
});

// ---------------------------------------------------------------------------
// Refusal cases. A route must not run a policy on material that is not there.
// ---------------------------------------------------------------------------

test('a request with no incomplete note is left to the existing path', () => {
  assert.equal(coverageResult(inputWith(source()), []), null);
  assert.equal(coverageResult(inputWith(source()), null), null);
});

test('no usable record row refuses instead of delivering a blank result', () => {
  assert.equal(coverageResult(inputWith(), [unavailable()]), null, 'nothing arrived');
  const proseOnly = source('note', 'Team note', 'The floor is 18 percent. Ask before discounting.');
  assert.equal(coverageResult(inputWith(proseOnly), [unavailable()]), null, 'prose alone cannot decide a record rule');
});

// ---------------------------------------------------------------------------
// Partial delivery.
// ---------------------------------------------------------------------------

test('an unavailable linked read delivers a partial object built from the supplied rows', () => {
  const result = coverageResult(inputWith(source()), [unavailable()]);
  assert.ok(result, 'independent work is carried rather than dropped');
  const object = validateWorkObject(result.object);
  assert.equal(object.kind, 'Partial evidence');
  assert.deepEqual(object.fields, ['Invoice', 'Amount', 'Owner', 'Evidence source']);
  assert.deepEqual(object.rows.map((row) => row.cells), [
    ['INV-1', '120.00', 'Ana', 'Open invoices'],
    ['INV-2', '90.50', 'Bo', 'Open invoices']
  ]);

  assert.ok(result.text.includes('Partial evidence'), 'the text says it is partial');
  assert.ok(result.text.includes('The CRM export timed out after 30 seconds.'), 'the provided message is quoted');
  assert.ok(object.notes.some((note) => note.includes('[unavailable] “crm-export” could not be read: The CRM export timed out after 30 seconds.')));
  assert.ok(object.notes.some((note) => note.includes('Suggested repair: Reconnect the CRM connector and read again.')));
  assert.ok(object.notes.some((note) => note.includes('This object holds all 2 rows present in the supplied sources.')));
  assert.ok(object.notes.some((note) => /No approval, decision or disposition is asserted/.test(note)));

  assertEvidenceCloses(result);
  assert.equal(result.inlineSources.length, 1);
  assert.equal(result.inlineSources[0].id, 'ledger', 'the immutable source id is preserved');
  assert.equal(result.inlineSources[0].text, invoiceCsv, 'the current source snapshot is preserved exactly');
  assert.deepEqual(result.inlineSources[0].title, 'Open invoices');
});

test('a source title is used when a note names that source', () => {
  const result = coverageResult(inputWith(source()), [unavailable({id: 'ledger'})]);
  assert.ok(result.text.includes('[unavailable] “Open invoices” could not be read'));
});

test('a truncated snapshot quotes the provided shown-of-total message and keeps every supplied row', () => {
  const rows = Array.from({length: 900}, (_, index) => 'ACC-' + (index + 1) + ',Region ' + (index % 7) + ',' + (index + 1) * 10);
  const text = ['Account,Region,Amount', ...rows].join('\n');
  const result = coverageResult(inputWith(source('export', 'Account export', text)), [{
    kind: 'truncated',
    id: 'account-export',
    message: 'Showing 400 of 9,000 rows.',
    repair: 'Read the export again for the remaining rows.'
  }]);

  assert.ok(result);
  assert.equal(result.object.rows.length, limits.rows, 'the work-object row limit is exact');
  assert.equal(result.object.rows[0].cells[0], 'ACC-1');
  assert.equal(result.object.rows.at(-1).cells[0], 'ACC-' + limits.rows);
  assert.ok(result.object.notes.some((note) => note.includes('[truncated] “account-export” was truncated: Showing 400 of 9,000 rows.')));
  assert.ok(result.object.notes.some((note) => note.includes('This object holds 400 of 900 rows present in the supplied sources; the 400-row work-object limit')));

  const inline = result.inlineSources.find((entry) => entry.title === 'Account export');
  assert.ok(inline, 'the original read is retained');
  assert.equal(inline.text, text, 'the full read is inline, not the capped copy');
  const reopened = parseDelimitedTable(inline);
  assert.equal(reopened.rows.length, 900, 'the full read still parses back to every supplied row');
  assert.equal(reopened.rows.at(-1).cells[0], 'ACC-900');
  assertEvidenceCloses(result);
});

test('a read limit note is reported without pretending the rows are complete', () => {
  const result = coverageResult(inputWith(source()), [{kind: 'limit', id: 'crm-export', message: 'Only the first 2,000 rows are read.'}]);
  assert.ok(result);
  assert.ok(result.object.notes.some((note) => note.includes('[limit] “crm-export” reached its read limit: Only the first 2,000 rows are read.')));
  assert.ok(result.object.notes.some((note) => note.includes('Only the rows that arrived are shown.')));
});

test('a field gap is reported and left blank, never filled in', () => {
  const result = coverageResult(inputWith(source()), [
    unavailable(),
    {kind: 'fields-missing', id: 'ledger', message: 'No due date column was returned.'}
  ]);
  assert.ok(result);
  assert.ok(result.object.notes.some((note) => note.includes('[fields-missing] “Open invoices” does not carry every field the request needs: No due date column was returned. Those cells are blank.')));
  assert.ok(!result.object.fields.includes('Due date'), 'no field is invented for the gap');
  assert.ok(result.object.rows.every((row) => row.cells.every((cell) => cell.length > 0 || cell === '')), 'nothing fabricated');
});

test('a field gap displays the source column coverage beside the usable rows', () => {
  const result = coverageResult(inputWith(source()), [{
    kind: 'fields-missing',
    id: 'crm-export',
    message: 'No due date column was returned.',
    repair: 'Ask the connector owner to expose the due date field.'
  }]);
  assert.ok(result);
  assert.ok(result.object.notes.some((note) => note.includes('Column coverage — “Open invoices”: Invoice, Amount, Owner.')));
  assert.ok(result.object.notes.some((note) => note.includes('Suggested repair: Ask the connector owner to expose the due date field.')));
  assert.deepEqual(result.object.rows[0].cells, ['INV-1', '120.00', 'Ana', 'Open invoices'], 'the usable rows are preserved');
  assert.deepEqual(result.object.notes.filter((note) => note.startsWith('Column coverage — ')).length, 1, 'one column-coverage line, not one per row');
});

test('two exports that name the same column share one field', () => {
  const result = coverageResult(inputWith(
    source('a', 'First export', 'Account,Amount\nAcme,10'),
    source('b', 'Second export', 'account,Region\nBramwell,EMEA')
  ), [unavailable()]);
  assert.ok(result);
  assert.deepEqual(result.object.fields, ['Account', 'Amount', 'Region', 'Evidence source']);
  assert.deepEqual(result.object.rows.map((row) => row.cells), [
    ['Acme', '10', '', 'First export'],
    ['Bramwell', '', 'EMEA', 'Second export']
  ]);
});

test('prose is shown as exact excerpts beside the record rows', () => {
  const note = 'Pricing note. The discount floor for Q3 is 18 percent. Ask before offering anything lower. '
    + 'Enterprise renewals need finance review before the quote leaves.';
  const result = coverageResult(inputWith(source(), source('note-1', 'My pricing note', note)), [unavailable()]);
  assert.ok(result);
  const excerptField = result.object.fields.indexOf('Source excerpt');
  const sourceField = result.object.fields.indexOf('Evidence source');
  assert.ok(excerptField >= 0, 'prose adds an excerpt column');
  const excerptRow = result.object.rows.find((row) => row.cells[excerptField]);
  assert.equal(excerptRow.cells[excerptField], note.trim(), 'the excerpt is the source text itself');
  assert.ok(note.includes(excerptRow.cells[excerptField]));
  assert.equal(excerptRow.cells[sourceField], 'My pricing note');
  const recordRow = result.object.rows.find((row) => row.cells[sourceField] === 'Open invoices');
  assert.equal(recordRow.cells[excerptField], '', 'a record row has no prose excerpt');
  assert.equal(recordRow.cells[0], 'INV-1');
  assertEvidenceCloses(result);
});

test('a caller-supplied source kind is kept beside the title', () => {
  const result = coverageResult({...inputWith(), sources: [{...source('note-1', 'My pricing note', 'The floor is 18 percent.'), kind: 'memory'}, source()]}, [unavailable()]);
  const sourceField = result.object.fields.indexOf('Evidence source');
  assert.ok(result.object.rows.some((row) => row.cells[sourceField] === 'My pricing note (memory)'));
  assert.ok(result.object.rows.some((row) => row.cells[sourceField] === 'Open invoices'));
});

test('no cell asserts an approval or a decision the sources do not state', () => {
  const result = coverageResult(inputWith(source()), [unavailable()]);
  const text = [invoiceCsv, 'Open invoices', 'The CRM export timed out after 30 seconds.'].join('\n');
  for (const row of result.object.rows) {
    for (const cell of row.cells) {
      assert.ok(!/approv|authori[sz]|sign[- ]?off|decision|decided|cleared/i.test(cell), 'no unsupported ' + cell);
      if (cell) assert.ok(text.includes(cell), 'cell “' + cell + '” is copied from a source');
    }
  }
});

test('the object is validated by the shared validator, not by this module', () => {
  const result = coverageResult(inputWith(source()), [unavailable()]);
  assert.deepEqual(validateWorkObject(result.object), result.object);
  assert.ok(result.object.notes.length <= limits.notes);
  for (const note of result.object.notes) assert.ok(note.length <= limits.note, 'note fits the shared limit');
});

test('an over-long cell is clipped and reported, while the inline source keeps its value', () => {
  const long = 'x'.repeat(1500);
  const result = coverageResult(inputWith(source('ledger', 'Open invoices', 'Invoice,Note\nINV-1,' + long)), [unavailable()]);
  assert.ok(result);
  assert.equal(result.object.rows[0].cells[1].length, limits.cell);
  assert.ok(result.object.notes.some((note) => note.includes('longer than 1000 characters and are clipped')));
  assert.ok(result.inlineSources[0].text.includes(long), 'the inline snapshot keeps the full value');
});

test('rows with more cells than column names are reported, and the full read keeps them', () => {
  const text = 'Invoice,Amount\nINV-1,120\nINV-2,90\nINV-3,45,unexpected';
  const result = coverageResult(inputWith(source('ledger', 'Open invoices', text)), [unavailable()]);
  assert.equal(result.object.rows.length, 3);
  assert.deepEqual(result.object.rows.at(-1).cells, ['INV-3', '45', 'Open invoices']);
  assert.ok(result.object.notes.some((note) => note.includes('had more cells than their column names')));
  assert.ok(result.inlineSources[0].text.includes('unexpected'), 'the extra cell is retained in the inline read');
});

test('the return shape is exactly the link shape', () => {
  const result = coverageResult(inputWith(source()), [unavailable()]);
  assert.deepEqual(Object.keys(result).sort(), ['citations', 'inlineSources', 'object', 'text']);
});

test('the row budget names each source that lost rows to it', () => {
  const first = ['A,B', ...Array.from({length: 300}, (_, index) => 'a' + index + ',b' + index)].join('\n');
  const second = ['A,B', ...Array.from({length: 300}, (_, index) => 'c' + index + ',d' + index)].join('\n');
  const result = coverageResult(inputWith(source('one', 'First export', first), source('two', 'Second export', second)), [unavailable()]);
  assert.equal(result.object.rows.length, limits.rows);
  assert.ok(!result.object.notes.some((note) => note.includes('“First export” supplied')), 'a source that lost nothing is not named');
  assert.ok(result.object.notes.some((note) => note.includes('“Second export” supplied 300 rows and 100 are shown')));
  assert.ok(result.object.notes.some((note) => note.includes('This object holds 400 of 600 rows present in the supplied sources')));
  assert.equal(result.object.rows.at(-1).cells[0], 'c99', 'the budget carries exactly 400 rows');
});

test('coverageResult does not mutate the request or the notes', () => {
  const input = inputWith(source());
  const notes = [unavailable()];
  const inputCopy = structuredClone(input);
  const notesCopy = structuredClone(notes);
  coverageResult(input, notes);
  assert.deepEqual(input, inputCopy);
  assert.deepEqual(notes, notesCopy);
});

test('an earlier object is not silently carried into a partial result', () => {
  const input = {
    ...inputWith(source()),
    previous: {title: 'Old review', kind: 'review', fields: ['A'], rows: [{cells: ['x']}], notes: [], blocks: [{view: 'table', title: 'Old review', fields: ['A']}]}
  };
  const result = coverageResult(input, [unavailable()]);
  assert.equal(result.object.rows.length, 2, 'only the current sources are projected');
  assert.ok(result.object.notes.some((note) => note.includes('An earlier object was not carried')));
});

test('a silent failure is reported as silent, not as complete', () => {
  const result = coverageResult(inputWith(source()), [{kind: 'unavailable', id: 'crm-export', message: ''}]);
  assert.ok(result.text.includes('no message was provided'));
  assert.ok(result.object.notes.some((note) => note.includes('[unavailable]') && note.includes('no message was provided')));
  assert.ok(result.object.notes.some((note) => note.includes('Its rows are not in this object.')));
});
