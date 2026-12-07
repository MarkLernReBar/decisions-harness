import test from 'node:test';
import assert from 'node:assert/strict';
import {fieldInventory, readTargetField} from './field-inventory.mjs';
import {keyedRegister} from './review-register.mjs';

// A novel inventory: different company, keys, target and technical fields.
const INVENTORY = {
  id: 'inv-7',
  title: 'Field inventory, May 14',
  text: [
    'Platform is retiring Order.Channel_Code. Data Engineering wants your dependency handoff before they decide what to change. Can you make a work product they can inspect and return with corrections?',
    '',
    'Field inventory, May 14. TOK-901 | Route Planner | Salesforce automation | owner Billing Systems | reads Order.Channel_Code. TOK-902 | pallet_flags | dbt model | owner Data Engineering | reads Vendor.Pallet_Flag only. TOK-903 | remit_report | Finance report | owner Revenue Ops | reads Order.Channel_Code AND Vendor.Pallet_Flag. TOK-904 | Vendor Mirror | third party | owner Alliances | dependency not inspected; no log access. No retirement approved.'
  ].join('\n')
};
const TASK = 'Platform is retiring Order.Channel_Code. Data Engineering wants your dependency handoff before they decide what to change.';

function registerOf(source = INVENTORY) {
  const register = keyedRegister(source);
  assert.ok(register, 'the sample inventory must key cleanly');
  return register;
}

function byKey(result, key) {
  const row = result.rows.find((entry) => entry.cells[0].startsWith(key));
  assert.ok(row, 'missing row ' + key);
  return row.cells;
}

test('a dependency handoff keeps every record, both dotted reads, owners and sources', () => {
  const result = fieldInventory([registerOf()], TASK);
  assert.ok(result);
  assert.equal(result.targetField, 'Order.Channel_Code');
  assert.deepEqual(result.fields, [
    'Dependency', 'Type', 'Reads Order.Channel_Code', 'Also reads', 'If retired', 'Owner', 'Reviewer correction', 'Source row'
  ]);
  assert.equal(result.rows.length, 4);
  assert.ok(result.rows.every((row) => row.cells.length === result.fields.length));
  assert.ok(result.rows.every((row) => row.sources.length === 1 && row.sources[0] === 'inv-7'));

  assert.deepEqual(byKey(result, 'TOK-901').slice(0, 6), [
    'TOK-901 · Route Planner', 'Salesforce automation', 'Yes', 'None stated.', 'Direct dependency; impact unverified', 'Billing Systems'
  ]);
  // One record with BOTH dotted dependencies: the second must not be dropped.
  assert.deepEqual(byKey(result, 'TOK-903').slice(0, 6), [
    'TOK-903 · remit_report', 'Finance report', 'Yes', 'Vendor.Pallet_Flag', 'Direct dependency; impact unverified', 'Revenue Ops'
  ]);
  assert.deepEqual(byKey(result, 'TOK-902').slice(0, 6), [
    'TOK-902 · pallet_flags', 'dbt model', 'No', 'Vendor.Pallet_Flag (only)', 'No direct read recorded', 'Data Engineering'
  ]);
  // No access was recorded: it stays unknown rather than becoming a clean "no".
  assert.deepEqual(byKey(result, 'TOK-904').slice(0, 6), [
    'TOK-904 · Vendor Mirror', 'third party', 'Unknown', 'Not established', 'Unknown', 'Alliances'
  ]);

  // The source row travels with the row for the recipient to inspect.
  assert.match(byKey(result, 'TOK-904')[7], /dependency not inspected; no log access/);
  assert.equal(byKey(result, 'TOK-904')[6], '', 'the reviewer correction starts blank');
});

test('the summary names both fields on the one record that reads them', () => {
  const result = fieldInventory([registerOf()], TASK);
  assert.match(result.reply, /TOK-901 \(Billing Systems\) reads Order\.Channel_Code/);
  assert.match(result.reply, /TOK-903 \(Revenue Ops\) reads Order\.Channel_Code and Vendor\.Pallet_Flag/);
  // A recorded read is not a recorded impact: this inventory states none.
  assert.match(result.reply, /TOK-901 \(Billing Systems\) reads Order\.Channel_Code; impact not stated/);
  assert.doesNotMatch(result.reply, /\bbreaks?\b|unaffected|safe/i);
  assert.match(result.reply, /TOK-902 \(Data Engineering\) does not read Order\.Channel_Code; it reads Vendor\.Pallet_Flag only/);
  assert.match(result.reply, /Not established: TOK-904 \(Alliances\)/);
  assert.match(result.reply, /no retirement is approved/i);
  assert.match(result.notes.join(' '), /TOK-904 \(Alliances\) — dependency not inspected; no log access/);
});

test('approval is never invented when the inventory does not state it', () => {
  const source = {
    id: 'inv-8',
    text: 'Ops is retiring Shipment.Manifest_Code. A handoff is needed.\n\n' +
      'TOK-921 | label_print | service | owner Ops Tooling | reads Shipment.Manifest_Code. ' +
      'TOK-922 | manifest_rollup | report | owner Fulfilment Analytics | reads Order.Channel_Code only.'
  };
  const result = fieldInventory([registerOf(source)], 'Ops is retiring Shipment.Manifest_Code. Draft the dependency handoff.');
  assert.ok(result);
  assert.doesNotMatch(result.reply, /approv|authori[sz]/i);
  assert.doesNotMatch(result.notes.join(' '), /approv|authori[sz]/i);
});

test('a missing read and a partial read list both stay unknown', () => {
  const source = {
    id: 'inv-9',
    text: 'Billing is retiring Invoice.Remittance_Ref. Which dependencies read it?\n\n' +
      'TOK-931 | refund_queue | workflow | owner Billing Systems | reads Order.Channel_Code only. ' +
      'TOK-932 | ledger_export | job | owner Treasury. ' +
      'TOK-933 | remit_digest | report | owner Treasury | reads Vendor.Pallet_Flag. ' +
      'TOK-934 | no_reads | script | owner Docs Platform | reads nothing. ' +
      'TOK-935 | audit_gate | job | owner Compliance | dependency not inspected.Keep the unknowns visible.'
  };
  const result = fieldInventory([registerOf(source)], 'Billing is retiring Invoice.Remittance_Ref. Which dependencies read Invoice.Remittance_Ref?');
  assert.ok(result);
  assert.equal(result.rows.length, 5);
  assert.equal(byKey(result, 'TOK-931')[2], 'No');
  assert.equal(byKey(result, 'TOK-931')[4], 'No direct read recorded');
  // Silence is not a negative read.
  assert.equal(byKey(result, 'TOK-932')[2], 'Unknown');
  assert.equal(byKey(result, 'TOK-932')[4], 'Unknown');
  assert.equal(byKey(result, 'TOK-932')[3], 'Not established');
  // A non-exclusive field list does not prove the target is absent.
  assert.equal(byKey(result, 'TOK-933')[2], 'Unknown');
  assert.match(result.notes.join(' '), /TOK-933 \(Treasury\) — it reads Vendor\.Pallet_Flag but the list is not stated as complete/);
  // An explicit "reads nothing" is a real negative.
  assert.equal(byKey(result, 'TOK-934')[2], 'No');
  assert.equal(byKey(result, 'TOK-934')[3], 'None stated.');
  // A dotted token glued to a pasted sentence is not a read statement.
  assert.equal(byKey(result, 'TOK-935')[3], 'Not established');
  assert.ok(result.rows.every((row) => !row.cells[3].includes('inspected.Keep')));
  assert.doesNotMatch(result.reply, /inspected\.Keep/);
  assert.match(result.notes.join(' '), /Scope is the supplied inventory only/);
});

test('the target comes from the source when the request only asks for the handoff', () => {
  const result = fieldInventory([registerOf()], 'Draft the field-dependency handoff for Data Engineering.');
  assert.ok(result);
  assert.equal(result.targetField, 'Order.Channel_Code');
  assert.match(result.notes.join(' '), /came from the supplied inventory, not the request/);
  assert.equal(fieldInventory([registerOf()]), null, 'no request means no handoff');

  const explicit = fieldInventory([registerOf()], 'Draft the dependency handoff.', {targetField: 'Vendor.Pallet_Flag'});
  assert.ok(explicit);
  assert.equal(explicit.targetField, 'Vendor.Pallet_Flag');
  assert.equal(byKey(explicit, 'TOK-902')[2], 'Yes');
  assert.equal(byKey(explicit, 'TOK-901')[2], 'Unknown', 'a partial read list still does not exclude the field');
});

test('a single-message desk packet resolves the target before its own rows', () => {
  const rows = [
    'REF-17 | Kickoff Flow | Salesforce automation | owner CS Systems | reads Opportunity.Legacy_Status.',
    'REF-18 | health_by_site | dbt model | owner Data Engineering | reads Account.Implementation_State only.',
    'REF-19 | open_deals | Sales report | owner Revenue Analytics | reads Opportunity.Legacy_Status AND Account.Implementation_State.',
    'REF-20 | Partner sync | third party | owner Partnerships | dependency not inspected; no log access. No retirement approved.'
  ].join(' ');
  const packet = 'CS is retiring Opportunity.Legacy_Status. Data Engineering wants a dependency handoff they can inspect and return with corrections. ' + rows + ' REF-19 is the report I am least sure about.';
  const register = keyedRegister({id: 'inline-1', title: 'Pasted desk packet', text: packet});
  assert.ok(register);
  assert.equal(register.items.length, 4, 'the follow-up mention is not a new record');

  // The prompt and the register text are the same string, as in the parent probe.
  const result = fieldInventory([register], packet);
  assert.ok(result, 'the inline packet must not fall through');
  assert.equal(result.targetField, 'Opportunity.Legacy_Status');
  assert.equal(result.rows.length, 4);
  assert.deepEqual(byKey(result, 'REF-19').slice(0, 6), [
    'REF-19 · open_deals', 'Sales report', 'Yes', 'Account.Implementation_State', 'Direct dependency; impact unverified', 'Revenue Analytics'
  ]);
  assert.equal(byKey(result, 'REF-20')[2], 'Unknown');
  assert.equal(byKey(result, 'REF-20')[3], 'Not established');
  assert.deepEqual(result.rows[0].sources, ['inline-1']);

  // Rows-first packet: "retiring <field>" after the records still names the target.
  const reversed = rows + ' CS is retiring Opportunity.Legacy_Status.';
  const reversedRegister = keyedRegister({id: 'inline-2', title: 'Pasted desk packet', text: reversed});
  assert.ok(reversedRegister);
  const reversedResult = fieldInventory([reversedRegister], reversed);
  assert.ok(reversedResult);
  assert.equal(reversedResult.targetField, 'Opportunity.Legacy_Status');
  assert.equal(reversedResult.rows.length, 4);
});

test('unrelated asks and unrelated fields fall through to the general path', () => {
  const registers = [registerOf()];
  assert.equal(fieldInventory(registers, 'Make a table of the routes by owner.'), null);
  assert.equal(fieldInventory(registers, 'Summarize the field inventory as a memo.'), null);
  assert.equal(fieldInventory(registers, 'Which owner handles TOK-903?'), null);
  assert.equal(fieldInventory(registers, 'Retire Invoice.Remittance_Ref. Draft the dependency handoff.'), null);
  const ambiguous = {
    lead: 'Retiring Order.Channel_Code and Vendor.Pallet_Flag.',
    source: 'inv-11',
    items: [
      {key: 'TOK-961', text: 'TOK-961 | one | job | owner Alpha | reads Order.Channel_Code only.', source: 'inv-11'},
      {key: 'TOK-962', text: 'TOK-962 | two | job | owner Beta | reads Vendor.Pallet_Flag only.', source: 'inv-11'}
    ]
  };
  assert.equal(fieldInventory(ambiguous, 'Draft the field-dependency handoff.'), null, 'two lead fields are ambiguous');
  assert.equal(fieldInventory(null, TASK), null);
  assert.equal(fieldInventory([], TASK), null);
});

test('a plain set of records works and keeps each row on its own source', () => {
  const records = [
    {key: 'TOK-941', name: 'Credit Hold Gate', type: 'workflow', owner: 'Collections Ops', reads: ['Invoice.Remittance_Ref'], source: 'sheet-a'},
    {key: 'TOK-942', name: 'Remittance Digest', type: 'report', owner: 'Treasury', reads: ['Invoice.Remittance_Ref', 'Order.Channel_Code'], source: 'sheet-b'},
    {key: 'TOK-943', name: 'Vendor Mirror', type: 'integration', owner: 'Alliances', notes: 'dependency not inspected', source: 'sheet-b'}
  ];
  const result = fieldInventory(records, 'Retire Invoice.Remittance_Ref. Which dependencies read Invoice.Remittance_Ref?');
  assert.ok(result);
  assert.equal(result.targetField, 'Invoice.Remittance_Ref');
  assert.equal(result.rows.length, 3);
  assert.deepEqual(byKey(result, 'TOK-941').slice(2, 5), ['Yes', 'None stated.', 'Direct dependency; impact unverified']);
  assert.deepEqual(byKey(result, 'TOK-942').slice(2, 5), ['Yes', 'Order.Channel_Code', 'Direct dependency; impact unverified']);
  assert.deepEqual(byKey(result, 'TOK-943').slice(2, 5), ['Unknown', 'Not established', 'Unknown']);
  assert.deepEqual(result.rows.map((row) => row.sources), [['sheet-a'], ['sheet-b'], ['sheet-b']]);
});

test('keys and owner attribution survive both keyedRegister and bare record shapes', () => {
  const fromRegister = registerOf();
  assert.deepEqual(fromRegister.items.map((item) => item.key), ['TOK-901', 'TOK-902', 'TOK-903', 'TOK-904']);
  const result = fieldInventory(fromRegister, TASK);
  assert.ok(result, 'a single register object is accepted too');
  assert.deepEqual(result.rows.map((row) => row.cells[5]), ['Billing Systems', 'Data Engineering', 'Revenue Ops', 'Alliances']);
  assert.equal(readTargetField(TASK, [fromRegister]), 'Order.Channel_Code');
});

test('an over-long target keeps the exact field in the summary and notes', () => {
  const target = 'Warehouse.Fulfillment_Priority_Override_Configuration_Flag';
  assert.ok(target.length > 54, 'the header must not fit the 60 character field limit');
  const source = {
    id: 'inv-10',
    text: 'Planning is retiring ' + target + '. Which dependencies read it?\n\n' +
      'TOK-951 | slotter | service | owner Planning Systems | reads ' + target + '. ' +
      'TOK-952 | capacity_view | report | owner Network Ops | reads Shipment.Manifest_Code only. ' +
      'TOK-953 | manifest_notes | job | owner Docs Platform'
  };
  const result = fieldInventory([registerOf(source)], 'Planning is retiring ' + target + '. Which dependencies read ' + target + '?');
  assert.ok(result);
  assert.equal(result.fields[2], 'Reads target field');
  assert.ok(result.fields.every((field) => field.length <= 60));
  assert.match(result.reply, new RegExp(target.replace(/\./g, '\\.')));
  assert.match(result.notes.join(' '), new RegExp(target.replace(/\./g, '\\.')));
});

// ---------------------------------------------------------------------------
// Sentence inventories: snake_case fields and one consumer per sentence.
// ---------------------------------------------------------------------------

// The reported blind case: four consumers stated as ordinary sentences with an
// explicit owner and read, an unqualified snake_case field, and one consumer
// whose mapping was never inspected.
const BLIND = {
  id: 'src-blind',
  title: 'Your message',
  text: 'CS wants to retire onboarding_code. Here is the supplied inventory: ' +
    'Welcome flow reads onboarding_code, owner CS Ops. ' +
    'Billing export reads contract_state only, owner Finance Systems. ' +
    'Weekly rollout report reads onboarding_code and launch_phase, owner Data. ' +
    'Partner bridge has no inspected mapping yet, owner Integrations.'
};

function sentenceRow(result, name) {
  const row = result.rows.find((entry) => entry.cells[0] === name);
  assert.ok(row, 'missing row ' + name);
  return row.cells;
}

test('a snake_case sentence inventory gives one honest row per supplied consumer', () => {
  const result = fieldInventory([BLIND], BLIND.text);
  assert.ok(result, 'the blind case must not fall through to the general path');
  assert.equal(result.targetField, 'onboarding_code');
  assert.equal(result.rows.length, 4, 'one row per supplied consumer, never dropped');
  assert.ok(result.rows.every((row) => row.cells.length === result.fields.length));
  assert.ok(result.rows.every((row) => row.sources.length === 1 && row.sources[0] === 'src-blind'));

  // Two consumers read the field; the second read must not be lost.
  assert.deepEqual(sentenceRow(result, 'Welcome flow').slice(2, 6), ['Yes', 'None stated.', 'Direct dependency; impact unverified', 'CS Ops']);
  assert.deepEqual(sentenceRow(result, 'Weekly rollout report').slice(2, 6), ['Yes', 'launch_phase', 'Direct dependency; impact unverified', 'Data']);
  // An exclusive read of another field is a real negative.
  assert.deepEqual(sentenceRow(result, 'Billing export').slice(2, 6), ['No', 'contract_state (only)', 'No direct read recorded', 'Finance Systems']);
  // Absent inspection is not a negative read.
  assert.deepEqual(sentenceRow(result, 'Partner bridge').slice(2, 6), ['Unknown', 'Not established', 'Unknown', 'Integrations']);

  // Each row carries the exact original sentence for the reviewer.
  assert.equal(sentenceRow(result, 'Billing export')[7], 'Billing export reads contract_state only, owner Finance Systems.');
  assert.equal(sentenceRow(result, 'Partner bridge')[7], 'Partner bridge has no inspected mapping yet, owner Integrations.');
  assert.equal(sentenceRow(result, 'Welcome flow')[7].endsWith('owner CS Ops.'), true);

  assert.match(result.reply, /Welcome flow \(CS Ops\) reads onboarding_code/);
  assert.match(result.reply, /Weekly rollout report \(Data\) reads onboarding_code and launch_phase/);
  assert.match(result.reply, /Billing export \(Finance Systems\) does not read onboarding_code/);
  assert.match(result.reply, /Not established: Partner bridge \(Integrations\)/);
  assert.match(result.notes.join(' '), /Partner bridge \(Integrations\) — Partner bridge has no inspected mapping yet/);
  assert.match(result.notes.join(' '), /Scope is the supplied inventory only/);
});

test('the sentence form never infers removal approval or a clean bill of health', () => {
  const result = fieldInventory([BLIND], BLIND.text);
  const material = [result.reply, ...result.notes, ...result.rows.flatMap((row) => row.cells)].join(' ');
  assert.doesNotMatch(material, /\bapprov\w*|authori[sz]\w*|safe to (?:remove|drop|retire|delete)|clear to remove|confirmed safe|no (?:alternative|dependency)\b/i);
});

test('another job with different snake_case names and line-per-consumer input behaves the same', () => {
  const text = [
    'Revenue Ops is retiring plan_tier before the quarter closes.',
    'Welcome flow reads plan_tier, owner CS Ops',
    'Invoice export reads currency_code only, owner Finance Systems',
    'Renewal board reads plan_tier and seat_count, owner RevOps',
    'Partner bridge has no mapping inspected yet, owner Integrations'
  ].join('\n');
  const result = fieldInventory([{id: 'src-2', title: 'Handoff note', text}], text);
  assert.ok(result);
  assert.equal(result.targetField, 'plan_tier');
  assert.deepEqual(result.rows.map((row) => row.cells[0]), ['Welcome flow', 'Invoice export', 'Renewal board', 'Partner bridge']);
  assert.deepEqual(sentenceRow(result, 'Renewal board').slice(2, 6), ['Yes', 'seat_count', 'Direct dependency; impact unverified', 'RevOps']);
  assert.deepEqual(sentenceRow(result, 'Invoice export').slice(2, 6), ['No', 'currency_code (only)', 'No direct read recorded', 'Finance Systems']);
  assert.equal(sentenceRow(result, 'Partner bridge')[2], 'Unknown');
});

test('a qualified dotted field works in the sentence form and a shorter spelling stays unknown', () => {
  const text = 'Platform is retiring Account.renewal_state. ' +
    'Account sync reads renewal_state only, owner Data Platform. ' +
    'Renewal board reads Account.renewal_state, owner RevOps. ' +
    'Billing run reads currency_code only, owner Finance.';
  const result = fieldInventory([{id: 'src-3', title: 'Inventory', text}], text);
  assert.ok(result);
  assert.equal(result.targetField, 'Account.renewal_state');
  assert.equal(result.rows.length, 3);
  assert.deepEqual(sentenceRow(result, 'Renewal board').slice(2, 5), ['Yes', 'None stated.', 'Direct dependency; impact unverified']);
  // The unqualified spelling is neither a confirmed read nor a clean non-read.
  assert.deepEqual(sentenceRow(result, 'Account sync').slice(2, 5), ['Unknown', 'renewal_state', 'Unknown']);
  assert.match(result.notes.join(' '), /Account sync \(Data Platform\) — it reads renewal_state, which may be Account\.renewal_state under another qualifier/);
  assert.deepEqual(sentenceRow(result, 'Billing run').slice(2, 5), ['No', 'currency_code (only)', 'No direct read recorded']);
});

test('sentence prose without an owner and a read is not an inventory', () => {
  const prose = 'Our owner Sarah reviewed the roadmap. The team owner shared a summary. Make it shorter.';
  assert.equal(fieldInventory([{id: 'src-4', title: 'Note', text: prose}], prose), null);
  // One consumer alone is a sentence, not an inventory.
  const single = 'Ops is retiring renewal_state. Account sync reads Account.renewal_state only, owner Data Platform.';
  assert.equal(fieldInventory([{id: 'src-5', title: 'Note', text: single}], single), null);
  // A field the inventory never mentions is not resolved by guesswork.
  const two = 'Account sync reads Account.renewal_state only, owner Data Platform. Billing run reads currency_code only, owner Finance.';
  assert.equal(fieldInventory([{id: 'src-6', title: 'Note', text: two}], 'Ops is retiring shipping_mode.'), null);
  // No request means no handoff.
  assert.equal(fieldInventory([{id: 'src-7', title: 'Note', text: two}]), null);
});

test('host names, file names and abbreviations are not field names', () => {
  const text = 'Ops is retiring seat_count. ' +
    'Portal reads seat_count, owner Data. ' +
    'Docs sync reads example.com and plan.md only, owner Docs. ' +
    'The sync reads nothing, owner Platform, per the e.g. sample. ' +
    'Archive job has no inspected mapping, owner Platform.';
  const result = fieldInventory([{id: 'src-8', title: 'Note', text}], text);
  assert.ok(result);
  assert.equal(result.targetField, 'seat_count');
  assert.equal(result.rows.length, 4);
  const docs = result.rows.find((row) => row.cells[5] === 'Docs');
  assert.ok(docs);
  // Neither a host nor a file name is promoted into a field read.
  assert.equal(docs.cells[2], 'No');
  assert.equal(docs.cells[3], 'None stated.');
  // The Source row keeps the exact sentence, so the guard applies to the read
  // and owner columns, not to the quotation.
  const readColumns = result.rows.flatMap((row) => row.cells.slice(0, 6)).join(' ');
  assert.doesNotMatch(readColumns, /example\.com|plan\.md|e\.g/);
  assert.equal(docs.cells[5], 'Docs');
  assert.equal(result.rows.find((row) => row.cells[0] === 'The sync').cells[5], 'Platform');
  assert.equal(result.rows.find((row) => row.cells[0] === 'The sync').cells[3], 'None stated.');
  assert.equal(result.rows.find((row) => row.cells[0] === 'Archive job').cells[2], 'Unknown');
  // A host name is never resolved as the field to hand off.
  assert.equal(fieldInventory([{id: 'src-9', title: 'Note', text}], 'Ops is retiring example.com.'), null);
});

test('a stated mapping is a read; an uninspected mapping is not', () => {
  const text = 'CS wants to retire onboarding_code. ' +
    'Welcome flow reads onboarding_code, owner CS Ops. ' +
    'Partner bridge maps onboarding_code to partner_id, owner Integrations. ' +
    'Ledger job reads nothing, owner Finance.';
  const result = fieldInventory([{id: 'src-10', title: 'Note', text}], text);
  assert.ok(result);
  assert.deepEqual(sentenceRow(result, 'Partner bridge').slice(2, 6), ['Yes', 'partner_id', 'Direct dependency; impact unverified', 'Integrations']);
  assert.deepEqual(sentenceRow(result, 'Ledger job').slice(2, 6), ['No', 'None stated.', 'No direct read recorded', 'Finance']);

  // "mapping" as a noun is not a read statement.
  const uninspected = 'CS wants to retire onboarding_code. ' +
    'Welcome flow reads onboarding_code, owner CS Ops. ' +
    'Partner bridge has no inspected mapping yet, owner Integrations.';
  const held = fieldInventory([{id: 'src-11', title: 'Note', text: uninspected}], uninspected);
  assert.ok(held);
  assert.deepEqual(sentenceRow(held, 'Partner bridge').slice(2, 5), ['Unknown', 'Not established', 'Unknown']);
});

test('a recorded read never becomes a recorded impact', () => {
  const result = fieldInventory([BLIND], BLIND.text);
  const impact = result.rows.map((row) => row.cells[4]);
  // Reads-only evidence: neither breakage nor an all-clear may be asserted.
  assert.deepEqual(impact, [
    'Direct dependency; impact unverified',
    'No direct read recorded',
    'Direct dependency; impact unverified',
    'Unknown'
  ]);
  assert.doesNotMatch(impact.join(' '), /\bbreaks?\b|unaffected|safe/i);
  assert.doesNotMatch(result.reply, /\bbreaks?\b|unaffected|safe|no impact/i);
  assert.match(result.reply, /impact not stated/);
});

test('an impact the row states is repeated, and only then', () => {
  const text = 'Ops is retiring seat_count. ' +
    'Ledger job reads seat_count and breaks the nightly export, owner Finance. ' +
    'Portal reads seat_count and is unaffected, owner Data. ' +
    'Audit job reads seat_count; impact unknown, owner Compliance. ' +
    'Digest reads seat_count and does not break, owner Platform.';
  const result = fieldInventory([{id: 'src-12', title: 'Note', text}], text);
  assert.ok(result);
  assert.deepEqual(result.rows.map((row) => row.cells[4]), [
    'Breaks', 'Unaffected', 'Impact unverified', 'Unaffected'
  ]);
  assert.match(result.reply, /Ledger job \(Finance\) reads seat_count and breaks if it is retired/);
  assert.match(result.reply, /Portal \(Data\) reads seat_count and is stated as unaffected/);
  assert.match(result.reply, /Audit job \(Compliance\) reads seat_count; its impact is recorded as unverified/);
  // A negated break is not a break.
  assert.doesNotMatch(result.reply, /Digest.*breaks if it is retired/);

  // A pipe row that states the impact keeps it.
  const pipe = 'Ops is retiring Shipment.Manifest_Code. ' +
    'TOK-971 | label_print | service | owner Ops Tooling | reads Shipment.Manifest_Code; breaks label printing. ' +
    'TOK-972 | manifest_rollup | report | owner Analytics | reads Shipment.Manifest_Code; unaffected.';
  const rows = fieldInventory([registerOf({id: 'inv-12', title: 'Inventory', text: pipe})],
    'Ops is retiring Shipment.Manifest_Code. Draft the dependency handoff.');
  assert.ok(rows);
  assert.deepEqual(rows.rows.map((row) => row.cells[4]), ['Breaks', 'Unaffected']);

  // A structured record can supply the impact directly.
  const records = [
    {key: 'TOK-981', name: 'Credit Hold', type: 'workflow', owner: 'Collections', reads: ['Invoice.Remittance_Ref'], impact: 'breaks the hold queue'},
    {key: 'TOK-982', name: 'Digest', type: 'report', owner: 'Treasury', reads: ['Invoice.Remittance_Ref']}
  ];
  const structured = fieldInventory(records, 'Retire Invoice.Remittance_Ref. Which dependencies read it?');
  assert.ok(structured);
  assert.deepEqual(structured.rows.map((row) => row.cells[4]), ['Breaks', 'Direct dependency; impact unverified']);

  // A missing impact assessment is not an all-clear.
  const unassessed = 'Ops is retiring seat_count. ' +
    'Ledger job reads seat_count; no impact assessment was recorded, owner Finance. ' +
    'Portal reads seat_count; no impact, owner Data.';
  const gap = fieldInventory([{id: 'src-13', title: 'Note', text: unassessed}], unassessed);
  assert.ok(gap);
  assert.deepEqual(gap.rows.map((row) => row.cells[4]), ['Direct dependency; impact unverified', 'Unaffected']);
});
