// Run from the project root: node --test prototype/relational-work.test.mjs
//
// The failure: a manager attached a CRM export and a separately ordered engagement log
// and asked for one worklist row per lead. The ordinary path transcribed both tables side
// by side — seven rows for four leads — and on a prejoined export it returned one of four
// rows behind a filter nobody requested.
//
// This file tests THIS module only. The row-decision boundary is injected, so the unit
// tests assert exactly what relational-work hands over (one normalized entity per output
// row, every primary column and every joined fact) and exactly what it publishes. They do
// not carry a second implementation of decideRows, and they do not depend on the wording
// of its schema. The last group drives the real route and a real local model over HTTP,
// which is the integration check; it runs only when RELATIONS_HTTP names a live service.
import test from 'node:test';
import assert from 'node:assert/strict';

import {relationalWork, __test} from './relational-work.mjs';
import {validateWorkObject} from './work-object.mjs';

// ---------------------------------------------------------------------------
// Fixtures. Synthetic, and not the ones the module was written against.
// ---------------------------------------------------------------------------

const COUNCIL_PROMPT = 'For my inbound queue review, give Sara one worklist row per lead ID. The CRM export and '
  + 'the engagement export are complete for this period. Match them by Lead ID. Read the assigned owner from CRM. '
  + 'A blank owner takes precedence: Assign even if the lead has been called. If an owned lead is older than 12 '
  + 'hours and has no completed outbound call in engagement, mark Follow up. Otherwise mark Covered. The CRM '
  + 'first-touch field can lag. Use the labels Assign, Follow up, Covered and show the evidence for each row.';

const CRM = {
  id: 'crm',
  title: 'crm-queue.csv',
  text: 'Lead ID,Account,Assigned owner,Age hours,CRM first touch\n'
    + 'L-401,Copper Finch,Ren,18,\nL-402,Blue Quarry,Kai,20,\nL-403,Indigo Glass,,19,\nL-404,Ochre Loom,Mira,6,'
};
const ACTIVITY = {
  id: 'activity',
  title: 'engagement.csv',
  text: 'Lead ID,Activity,Status\nL-403,Outbound call,Completed\nL-402,Outbound call,Scheduled\nL-401,Outbound call,Completed'
};
const COUNCIL_SHAPE = {
  name: 'Inbound Queue Worklist',
  entity: 'lead',
  primary: {table: 'crm-queue', key: 'Lead ID'},
  join: [{table: 'engagement', as: 'collection', key: 'Lead ID'}],
  copy: [
    {label: 'Lead ID', table: 'crm-queue', column: 'Lead ID'},
    {label: 'Account', table: 'crm-queue', column: 'Account'},
    {label: 'Assigned owner', table: 'crm-queue', column: 'Assigned owner'},
    {label: 'Age hours', table: 'crm-queue', column: 'Age hours'}
  ]
};
const COUNCIL_LABELS = ['Assign', 'Follow up', 'Covered'];
const COUNCIL_OUTCOMES = {'L-401': 'Covered', 'L-402': 'Follow up', 'L-403': 'Assign', 'L-404': 'Covered'};

const PREJOINED = {
  id: 'reconciled',
  title: 'queue-with-engagement.csv',
  text: 'Lead ID,Account,Assigned owner,Age hours,Completed outbound call\n'
    + 'L-401,Copper Finch,Ren,18,Yes\nL-402,Blue Quarry,Kai,20,No\nL-403,Indigo Glass,,19,Yes\nL-404,Ochre Loom,Mira,6,No'
};
const PREJOINED_PROMPT = 'For my inbound queue review, give Sara one worklist row per lead ID. This complete queue '
  + 'export has one row per lead, with the CRM owner and a Completed outbound call column from engagement. Read '
  + 'the assigned owner from the row. A blank owner takes precedence: Assign even if the lead has been called. '
  + 'If an owned lead is older than 12 hours and has no completed outbound call in engagement, mark Follow up. '
  + 'Otherwise mark Covered. The CRM first-touch field can lag. Use the labels Assign, Follow up, Covered and '
  + 'show the evidence for each row.';
const PREJOINED_SHAPE = {
  name: 'Inbound Queue Worklist for Sara',
  entity: 'lead',
  primary: {table: 'queue-with-engagement', key: 'Lead ID'},
  join: [],
  copy: [
    {label: 'Lead ID', table: 'queue-with-engagement', column: 'Lead ID'},
    {label: 'Account', table: 'queue-with-engagement', column: 'Account'},
    {label: 'Assigned owner', table: 'queue-with-engagement', column: 'Assigned owner'},
    {label: 'Age hours', table: 'queue-with-engagement', column: 'Age hours'},
    {label: 'Completed outbound call', table: 'queue-with-engagement', column: 'Completed outbound call'}
  ]
};

const TICKET_PROMPT = 'For the support queue, give me one row per ticket. The ticket export and the touch log are '
  + 'separate; join them on Ticket. Read the owner from the export. A blank owner means Route, even when the '
  + 'ticket has already been closed. If an owned ticket has been queued more than 7 days and the touch log has no '
  + 'closed call, mark Follow up. Otherwise mark Clear. Use the labels Route, Follow up, Clear and show the '
  + 'evidence for each row.';
const TICKETS = {
  id: 'tickets',
  title: 'ticket-export.csv',
  text: 'Ticket,Requester,Owner,Queued days\nT-9,Ada Ruiz,,4\nT-2,Bruno Sato,Ivy,9\nT-7,Chen Wu,Jon,15\nT-4,Dara Okoye,Lee,20'
};
const TOUCHES = {
  id: 'touches',
  title: 'touch-log.csv',
  text: 'Ticket,Touch,State\nT-2,Email,Closed\nT-7,Email,Queued\nT-7,Call,Closed\nT-2,Call,Closed'
};
const TICKET_SHAPE = {
  name: 'Support queue',
  entity: 'ticket',
  primary: {table: 'ticket-export', key: 'Ticket'},
  join: [{table: 'touch-log', as: 'collection', key: 'Ticket'}],
  copy: [
    {label: 'Ticket', table: 'ticket-export', column: 'Ticket'},
    {label: 'Requester', table: 'ticket-export', column: 'Requester'},
    {label: 'Owner', table: 'ticket-export', column: 'Owner'},
    {label: 'Queued days', table: 'ticket-export', column: 'Queued days'}
  ]
};
const TICKET_OUTCOMES = {'T-9': 'Route', 'T-2': 'Clear', 'T-7': 'Clear', 'T-4': 'Follow up'};

// The reported renewal run, verbatim in shape: a fresh renewal list, a changed deployment
// snapshot, and the operator's saved clearing convention.
const RENEWAL_PROMPT = 'For the January renewal review, check each site on the attached renewal list against the '
  + 'current deployment state and tell me which renewals we can clear. One row per site on the renewal list, '
  + 'with the deployment status you actually read, the decision, and the evidence. Mark records whose state is '
  + 'unknown or not present.';
const RENEWALS = {
  id: 'src-renewals',
  title: 'january-renewals.csv',
  text: 'site_id,site_name,renewal_date,renewal_amount_usd,renewal_owner\n'
    + 'site_a,Alder Creek Outfitters,2027-01-15,48000,Ren Ito\n'
    + 'site_b,Blue Quarry Analytics,2027-01-20,36000,Kai Mercer\n'
    + 'site_c,Copperline Studio,2027-01-22,24000,Sam Okafor\n'
    + 'site_z,Zephyr Yard Works,2027-01-25,18000,Ren Ito\n'
    + 'site_e,Elmwood Robotics,2027-01-28,12000,Kai Mercer'
};
const DEPLOYMENTS = {
  id: 'cnx-deploy',
  title: 'Current site deployment status · 4 rows',
  text: 'Site ID,Site Name,Region,Environment,Status,Deployed at\n'
    + 'site_a,Alder Creek Outfitters,us-east,production,pending,2026-12-10\n'
    + 'site_b,Blue Quarry Analytics,us-east,production,verified,2026-12-10\n'
    + 'site_c,Copperline Studio,us-east,production,,2026-12-10\n'
    + 'site_d,Dovetail Interiors,us-east,production,verified,2026-12-10'
};
const CONVENTION = {
  id: 'mem-convention',
  title: 'Memory · Renewal clearing convention',
  text: 'A site is verified only when its current deployment row has status exactly "verified" and the same site '
    + 'identity. A row with a blank status is unknown, not verified. A site with no current deployment row is '
    + 'absent, not verified. Never reuse a status from an earlier snapshot.'
};
const DEPLOY_HANDLE = __test.handleFor(DEPLOYMENTS.title);
const RENEWAL_SHAPE = {
  name: 'January Renewal Review',
  entity: 'site',
  primary: {table: 'january-renewals', key: 'site_id'},
  join: [{table: DEPLOY_HANDLE, as: 'lookup', key: 'Site ID'}],
  copy: [
    {label: 'site_id', table: 'january-renewals', column: 'site_id'},
    {label: 'renewal_date', table: 'january-renewals', column: 'renewal_date'},
    {label: 'deployment status', table: DEPLOY_HANDLE, column: 'Status'}
  ]
};
const RENEWAL_LABELS = ['Clear'];
const RENEWAL_OUTCOMES = {site_b: 'Clear'};

// ---------------------------------------------------------------------------
// Stubs. The shape reply is this module's own inference; the decision boundary is
// injected, and records exactly what it was handed.
// ---------------------------------------------------------------------------

function stubShape(shape) {
  const calls = [];
  const shapes = Array.isArray(shape) ? [...shape] : [shape];
  return {
    calls,
    async complete(args, signal) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), {name: 'AbortError'});
      calls.push(args);
      if (!args.schema?.properties?.copy) throw new Error('unexpected inference shape: ' + Object.keys(args.schema?.properties ?? {}).join(','));
      const index = calls.length - 1;
      return {content: JSON.stringify(shapes[Math.min(index, shapes.length - 1)])};
    }
  };
}

// The row-decision boundary this module calls. It returns the same public shape the
// canonical implementation does, and keeps what it was given.
function boundary({labels = [], outcomes = {}, fail = false} = {}) {
  const calls = [];
  const decide = async ({prompt, memories, entities, signal}) => {
    if (signal?.aborted) throw Object.assign(new Error('aborted'), {name: 'AbortError'});
    calls.push({prompt, memories, entities});
    if (fail) throw new Error('the decision boundary failed');
    return {
      catalog: labels.map((label) => ({id: 'label-' + label.toLowerCase().replace(/\s+/g, '-'), label})),
      rows: entities.map((entity) => {
        const key = Object.values(entity.identity)[0];
        const outcome = outcomes[key];
        const decided = outcome && outcome !== 'unknown';
        return {
          identity: entity.identity,
          outcome: decided ? outcome : null,
          outcomeId: decided ? 'label-' + outcome.toLowerCase().replace(/\s+/g, '-') : null,
          unknown: !decided,
          reason: decided ? 'the joined record decides it' : 'the joined record does not decide it',
          refs: entity.refs,
          facts: [],
          ms: 1
        };
      })
    };
  };
  return {calls, decide};
}

const request = (prompt, sources) => ({prompt, sources, history: [], previous: null});
const run = (prompt, sources, call, decide, extra = {}) =>
  relationalWork({input: request(prompt, sources), call, decide, emit: () => {}, ...extra});
const cell = (result, field) => result.object.rows.map((row) => row.cells[result.object.fields.indexOf(field)]);
const values = (result, field) => cell(result, field);

// ---------------------------------------------------------------------------
// Scope: this module must not take over an ordinary request.
// ---------------------------------------------------------------------------

test('an ordinary single-source request is not a reconciliation', async () => {
  const call = stubShape(COUNCIL_SHAPE);
  const {decide, calls} = boundary({labels: COUNCIL_LABELS});
  const results = await Promise.all([
    run('What changed in the Acme brief?', [CRM], call, decide),
    run('Summarise these leads', [CRM], call, decide),
    run('One row per lead for the queue', [CRM], call, decide),
    // A plain display of one connector is composition, not reconciliation.
    run('Show the current deployment status for each site. One row per site with its site id, status and the '
      + 'observation time you actually read.', [DEPLOYMENTS], call, decide)
  ]);
  assert.deepEqual(results, [null, null, null, null]);
  assert.equal(call.calls.length, 0, 'no inference is spent outside scope');
  assert.equal(calls.length, 0, 'the decision boundary is never reached');
});

test('a stated policy over one source is left to the policy engine', async () => {
  const prompt = 'Approved policy: work when usage is in two plants, hold when an open opportunity exists. '
    + 'Give me one row per account with a label.';
  assert.equal(await run(prompt, [CRM], stubShape(COUNCIL_SHAPE), boundary().decide), null);
});

test('a revision and a source-free request are not taken over', async () => {
  assert.equal(await relationalWork({
    input: {prompt: COUNCIL_PROMPT, sources: [CRM, ACTIVITY], history: [], previous: {title: 'x'}},
    call: stubShape(COUNCIL_SHAPE), decide: boundary().decide
  }), null);
  assert.equal(await run(COUNCIL_PROMPT, [], stubShape(COUNCIL_SHAPE), boundary().decide), null);
});

test('two structured sources with a join request are in scope, prose is not a table', () => {
  const scope = __test.scopeOf({prompt: COUNCIL_PROMPT, sources: [CRM, ACTIVITY], history: [], previous: null});
  assert.ok(scope);
  assert.deepEqual(scope.tables.map((table) => table.handle), ['crm-queue', 'engagement']);
  assert.equal(scope.notes.length, 0);
  const withNote = __test.scopeOf({
    prompt: COUNCIL_PROMPT,
    sources: [CRM, ACTIVITY, {id: 'memo', title: 'Operator memory · queue words', text: 'A call means one attempt.'}],
    history: [],
    previous: null
  });
  assert.equal(withNote.tables.length, 2);
  assert.equal(withNote.notes.length, 1);
});

// ---------------------------------------------------------------------------
// The boundary: exactly what is handed to the decision, and what comes back out.
// ---------------------------------------------------------------------------

test('an injected decision receives one normalized entity per output row', async () => {
  const {decide, calls} = boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES});
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide);
  assert.ok(result);
  assert.equal(calls.length, 1, 'the whole worklist is decided in one boundary call');
  const entities = calls[0].entities;
  assert.equal(entities.length, 4);
  assert.deepEqual(entities.map((entity) => entity.identity), [
    {'Lead ID': 'L-401'}, {'Lead ID': 'L-402'}, {'Lead ID': 'L-403'}, {'Lead ID': 'L-404'}
  ]);
  // Every original primary column travels, even the ones the display does not show.
  assert.deepEqual(entities[1].record, {
    'Lead ID': 'L-402', Account: 'Blue Quarry', 'Assigned owner': 'Kai', 'Age hours': '20', 'CRM first touch': ''
  });
  assert.deepEqual(entities[2].record['Assigned owner'], '', 'a blank stays a blank, not a rewrite');
  assert.deepEqual(entities.map((entity) => entity.refs), [['crm'], ['crm'], ['crm'], ['crm']]);
  // Joined rows are passed as they stand, with every column, and an unmatched key as [].
  assert.deepEqual(entities[0].relations, [{
    name: 'engagement.csv', sourceId: 'activity',
    rows: [{'Lead ID': 'L-401', Activity: 'Outbound call', Status: 'Completed'}]
  }]);
  assert.deepEqual(entities[3].relations[0].rows, [], 'a missing related record is an empty relation, not an omission');
  assert.match(calls[0].prompt, /one worklist row per lead ID/);
  assert.deepEqual(result.object.decisionFields, {record: 'Lead ID', outcome: 'Label'});
  // The public rows use the labels the boundary returned.
  assert.deepEqual(values(result, 'Label'), ['Covered', 'Follow up', 'Assign', 'Covered']);
});

test('a single joined export hands over its own row as record and no relations', async () => {
  const {decide, calls} = boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES});
  const result = await run(PREJOINED_PROMPT, [PREJOINED], stubShape(PREJOINED_SHAPE), decide);
  assert.ok(result);
  assert.deepEqual(calls[0].entities[0].relations, []);
  assert.deepEqual(calls[0].entities[0].record, {
    'Lead ID': 'L-401', Account: 'Copper Finch', 'Assigned owner': 'Ren', 'Age hours': '18',
    'Completed outbound call': 'Yes'
  });
  assert.equal(result.object.rows.length, 4, 'one of four rows was the bug');
  assert.deepEqual(values(result, 'Label'), ['Covered', 'Follow up', 'Assign', 'Covered']);
});

test('a decision that answers with no label leaves the row undecided, never a pass', async () => {
  const {decide} = boundary({labels: ['Assign', 'Follow up', 'Covered'], outcomes: {'L-403': 'Assign'}});
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide);
  assert.deepEqual(values(result, 'Label'), ['', '', 'Assign', '']);
  const notes = result.object.notes.join(' ');
  assert.match(notes, /3 rows are undecided/);
  assert.match(notes, /Nothing was forced into a pass label/);
});

test('an explicitly decided Unknown is a recorded label', async () => {
  const {decide} = boundary({labels: ['Unknown', 'Covered'], outcomes: {'L-403': 'Unknown'}});
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide);
  assert.deepEqual(values(result, 'Label'), ['', '', 'Unknown', '']);
});

test('a decision boundary that fails stops the run instead of publishing a blank worklist', async () => {
  const {decide} = boundary({fail: true});
  await assert.rejects(run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide),
    /the decision boundary failed/);
});

// ---------------------------------------------------------------------------
// The reported cases, end to end inside this module.
// ---------------------------------------------------------------------------

test('separate exports produce one row per lead with the operator\'s labels', async () => {
  const {decide} = boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES});
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide);
  assert.ok(result);
  assert.equal(result.object.rows.length, 4, 'four leads, not seven rows');
  assert.deepEqual(values(result, 'Lead ID'), ['L-401', 'L-402', 'L-403', 'L-404']);
  assert.equal(result.object.fields.includes('Activity'), false, 'the activity rows are evidence, not rows');
  for (const row of result.object.rows) {
    assert.ok(row.sources.includes('crm'));
    assert.ok(row.sources.some((id) => id.startsWith('rel-')));
  }
  assert.ok(result.citations.includes('crm') && result.citations.includes('activity'));
  const plan = result.inlineSources[0];
  assert.match(plan.title, /^Applied join/);
  assert.match(plan.text, /One row per lead/);
  const excerpts = result.inlineSources.slice(1);
  assert.equal(excerpts.length, 4);
  assert.ok(excerpts.every((source) => source.parentId === 'crm'));
  assert.ok(excerpts.some((source) => /Outbound call/.test(source.text)));
  assert.doesNotThrow(() => validateWorkObject(result.object));
  assert.doesNotMatch(result.object.notes.join(' '), /not shown|filter|hidden|omitted/i);
  assert.match(result.text, /Covered \(L-401, L-404\)/);
});

test('a different domain, key name and label set needs no new code', async () => {
  const {decide} = boundary({labels: ['Route', 'Follow up', 'Clear'], outcomes: TICKET_OUTCOMES});
  const result = await run(TICKET_PROMPT, [TICKETS, TOUCHES], stubShape(TICKET_SHAPE), decide);
  assert.ok(result);
  assert.deepEqual(values(result, 'Ticket'), ['T-9', 'T-2', 'T-7', 'T-4']);
  assert.deepEqual(values(result, 'Label'), ['Route', 'Clear', 'Clear', 'Follow up']);
  assert.equal(result.object.title, 'Support queue');
  assert.match(result.object.notes.join(' '), /no row in “touch-log.csv”/);
});

test('the renewal run keeps the status it read and shows missing state as requested', async () => {
  const {decide, calls} = boundary({labels: RENEWAL_LABELS, outcomes: RENEWAL_OUTCOMES});
  const result = await run(RENEWAL_PROMPT, [RENEWALS, DEPLOYMENTS, CONVENTION], stubShape(RENEWAL_SHAPE), decide);
  assert.ok(result);
  assert.deepEqual(values(result, 'site_id'), ['site_a', 'site_b', 'site_c', 'site_z', 'site_e']);
  // A value that is there is copied verbatim; a matched row with a blank value and a
  // missing row are two different facts, and the operator asked for both to be marked.
  assert.deepEqual(values(result, 'deployment status'), ['pending', 'verified',
    'Unknown (blank in source)', 'Absent (no matching record)', 'Absent (no matching record)']);
  assert.deepEqual(values(result, 'Decision'), ['', 'Clear', '', '', '']);
  assert.equal(result.object.fields.includes('site_d'), false);
  // The raw blank and the raw values stay in the evidence and in the snapshot.
  const evidence = result.inlineSources.map((source) => source.text).join('\n');
  assert.match(evidence, /Status: \(blank\)/);
  assert.match(evidence, /Status: pending/);
  assert.match(evidence, /no matching record/);
  const notes = result.object.notes.join(' ');
  assert.match(notes, /2 of 5 entities have no row/);
  assert.match(notes, /The row evidence and the source snapshot keep the raw value/);
  assert.ok(result.citations.includes('mem-convention'));
  // The decision saw the whole primary row and the joined facts, verbatim.
  assert.equal(calls[0].entities.length, 5);
  assert.deepEqual(calls[0].entities[2].relations[0].rows[0].Status, '');
  assert.deepEqual(calls[0].entities[3].relations[0].rows, []);
  assert.deepEqual(calls[0].memories, [{name: 'Memory · Renewal clearing convention', text: CONVENTION.text}]);
});

// ---------------------------------------------------------------------------
// Missing joined data, generic: a different domain and a different foreign field.
// ---------------------------------------------------------------------------

const ASSETS = {
  id: 'assets',
  title: 'asset-register.csv',
  text: 'asset_ref,owner,installed_on\nA-1,Ada Ruiz,2024-05-02\nA-2,Bruno Sato,2023-11-19\nA-3,Chen Wu,2025-01-08'
};
const AUDIT = {
  id: 'audit',
  title: 'audit-connector.csv',
  text: 'asset_ref,next_service_window,audit_state\nA-1,,attested\nA-2,Q3-2027,attested\nA-4,Q1-2028,attested'
};
const ASSET_SHAPE = {
  name: 'Asset review',
  entity: 'asset',
  primary: {table: 'asset-register', key: 'asset_ref'},
  join: [{table: 'audit-connector', as: 'lookup', key: 'asset_ref'}],
  copy: [
    {label: 'Asset', table: 'asset-register', column: 'asset_ref'},
    {label: 'Owner', table: 'asset-register', column: 'owner'},
    {label: 'Next service window', table: 'audit-connector', column: 'next_service_window'},
    {label: 'Audit state', table: 'audit-connector', column: 'audit_state'}
  ]
};
const ASSET_PROMPT = 'One row per asset on the register, matched to the audit connector on asset_ref. Read the owner '
  + 'from the register and add the next service window and audit state from the connector. Mark records whose value '
  + 'is unknown or missing. Use the labels Ready and Hold for each asset.';

test('a blank joined value and a missing joined row are marked as different things', async () => {
  const {decide} = boundary({labels: ['Ready', 'Hold'], outcomes: {'A-1': 'Ready', 'A-2': 'Ready', 'A-3': 'Hold'}});
  const result = await run(ASSET_PROMPT, [ASSETS, AUDIT], stubShape(ASSET_SHAPE), decide);
  assert.ok(result);
  assert.deepEqual(values(result, 'Next service window'),
    ['Unknown (blank in source)', 'Q3-2027', 'Absent (no matching record)']);
  assert.deepEqual(values(result, 'Audit state'), ['attested', 'attested', 'Absent (no matching record)']);
  const notes = result.object.notes.join(' ');
  assert.match(notes, /Unknown \(blank in source\)/);
  assert.match(notes, /Absent \(no matching record\)/);
  // The raw blank and the absence stay in the evidence.
  assert.match(result.inlineSources.find((source) => /^A-1 ·/.test(source.title)).text, /next_service_window: \(blank\)/);
  assert.match(result.inlineSources.find((source) => /^A-3 ·/.test(source.title)).text, /no matching record/);
  // The snapshot itself is untouched.
  assert.match(AUDIT.text, /A-1,,attested/);
});

test('nothing is marked when the operator never asked for missing state', async () => {
  const quiet = 'One row per asset on the register, matched to the audit connector on asset_ref. Read the owner and '
    + 'add the next service window from the connector.';
  const result = await run(quiet, [ASSETS, AUDIT], stubShape(ASSET_SHAPE), boundary().decide);
  assert.ok(result);
  assert.deepEqual(values(result, 'Next service window'), ['', 'Q3-2027', '']);
  assert.doesNotMatch(result.object.notes.join(' '), /blank in source/);
});

// ---------------------------------------------------------------------------
// Identity, joins, caps and streaming.
// ---------------------------------------------------------------------------

test('a key column with another name still joins, and copies mapped fields', async () => {
  const shape = {...RENEWAL_SHAPE, copy: [RENEWAL_SHAPE.copy[0], RENEWAL_SHAPE.copy[2]]};
  const result = await run('One row per site for the renewal review; match the renewal export and the deployment '
    + 'connector export on site and add the deployment status.', [RENEWALS, DEPLOYMENTS], stubShape(shape), boundary().decide);
  assert.ok(result);
  assert.deepEqual(values(result, 'deployment status'), ['pending', 'verified', '', '', '']);
  assert.equal(result.object.fields.includes('Decision'), false, 'no decision was asked for, so none was added');
});

test('keys that differ only in case are different entities, not one merged record', async () => {
  const primary = {id: 'renewals', title: 'january-renewals.csv', text: 'site_id,region\nS-12,West\ns-12,South'};
  const shape = {
    name: 'Sites', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'},
    join: [{table: DEPLOY_HANDLE, as: 'lookup', key: 'Site ID'}],
    copy: [
      {label: 'site_id', table: 'january-renewals', column: 'site_id'},
      {label: 'status', table: DEPLOY_HANDLE, column: 'Status'}
    ]
  };
  const result = await run('One row per site for the renewal review; match the renewal export and the deployment '
    + 'connector export on site and add the deployment status.', [primary, DEPLOYMENTS], stubShape(shape), boundary().decide);
  assert.deepEqual(values(result, 'site_id'), ['S-12', 's-12']);
  assert.doesNotMatch(result.object.notes.join(' '), /repeated key/);
});

test('a folded near-match is used only when it identifies one record on each side', async () => {
  const primary = {id: 'renewals', title: 'january-renewals.csv', text: 'site_id,region\nS-01,West'};
  const near = {id: 'deploy', title: 'deployment-connector.csv', text: 'Site ID,Status\ns-01,verified'};
  const shape = {
    name: 'Sites', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'},
    join: [{table: 'deployment-connector', as: 'lookup', key: 'Site ID'}],
    copy: [
      {label: 'site_id', table: 'january-renewals', column: 'site_id'},
      {label: 'status', table: 'deployment-connector', column: 'Status'}
    ]
  };
  const result = await run('One row per site for the renewal review; match the renewal export and the deployment '
    + 'connector export on site and add the deployment status.', [primary, near], stubShape(shape), boundary().decide);
  assert.deepEqual(values(result, 'status'), ['verified']);
  assert.match(result.inlineSources.find((source) => /S-01/.test(source.title)).text,
    /matched S-01 to s-01 by case-insensitive form; the exact text differs/);
});

test('when one form covers two identifiers the join is unknown with evidence, not guessed', async () => {
  const primary = {id: 'renewals', title: 'january-renewals.csv', text: 'site_id,region\nS-12,West\ns-12,South'};
  const ambiguous = {id: 'deploy', title: 'deployment-connector.csv', text: 'Site ID,Status\nS-12,Live'};
  const shape = {
    name: 'Sites', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'},
    join: [{table: 'deployment-connector', as: 'lookup', key: 'Site ID'}],
    copy: [
      {label: 'site_id', table: 'january-renewals', column: 'site_id'},
      {label: 'status', table: 'deployment-connector', column: 'Status'}
    ]
  };
  const result = await run('One row per site for the renewal review; match the renewal export and the deployment '
    + 'connector export on site and add the deployment status.', [primary, ambiguous], stubShape(shape), boundary().decide);
  assert.deepEqual(values(result, 'status'), ['Live', '']);
  const notes = result.object.notes.join(' ');
  assert.match(notes, /collapse to the same case-insensitive form/);
  assert.match(notes, /“S-12” vs “s-12”/);
  assert.match(result.inlineSources.find((source) => /^s-12 ·/.test(source.title)).text, /is unknown, so this table was not used/);
});

test('duplicate keys in the export are merged into one row each', async () => {
  const duplicated = {
    id: 'dup', title: 'duplicated.csv',
    text: 'Site ID,Site,Region\nS-01,Ridge Plant,West\nS-01,Ridge Plant,\nS-02,Vale Works,South'
  };
  const shape = {
    name: 'Sites', entity: 'site',
    primary: {table: 'duplicated', key: 'Site ID'}, join: [],
    copy: [
      {label: 'Site ID', table: 'duplicated', column: 'Site ID'},
      {label: 'Region', table: 'duplicated', column: 'Region'}
    ]
  };
  const result = await run('One row per site in the site sheet. Use the labels Check and Clear to mark each site.',
    [duplicated], stubShape(shape), boundary({labels: ['Check', 'Clear']}).decide);
  assert.equal(result.object.rows.length, 2);
  assert.deepEqual(values(result, 'Region'), ['West', 'South']);
  assert.match(result.object.notes.join(' '), /1 repeated key/);
});

test('a row with no key value is kept as its own row and says so', async () => {
  const primary = {
    id: 'crm', title: 'crm-queue.csv',
    text: 'Lead ID,Account,Assigned owner,Age hours\nL-401,Copper Finch,Ren,18\n,Blue Quarry,Kai,20\nL-404,Ochre Loom,Mira,6'
  };
  const {decide, calls} = boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES});
  const result = await run(COUNCIL_PROMPT, [primary, ACTIVITY], stubShape(COUNCIL_SHAPE), decide);
  assert.equal(result.object.rows.length, 3, 'the keyless row is not dropped');
  assert.deepEqual(values(result, 'Account'), ['Copper Finch', 'Blue Quarry', 'Ochre Loom']);
  assert.equal(calls[0].entities.length, 3);
  assert.deepEqual(calls[0].entities[1].identity, {'Lead ID': ''});
  assert.deepEqual(calls[0].entities[1].relations[0].rows, []);
  assert.match(result.object.notes.join(' '), /has no key value/);
  assert.match(result.inlineSources.find((source) => /row 3/.test(source.title)).text,
    /no related record can be matched to this row/);
});

test('a page-limited export is never presented as the whole set', async () => {
  const paged = {
    id: 'snap', title: 'deployment-snapshot.json',
    text: JSON.stringify({page: 1, page_size: 2, total_count: 120,
      records: [{site_id: 'site_a', Status: 'pending'}, {site_id: 'site_b', Status: 'verified'}]})
  };
  const shape = {
    name: 'Renewal review', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'},
    join: [{table: 'deployment-snapshot', as: 'lookup', key: 'site_id'}],
    copy: [
      {label: 'site_id', table: 'january-renewals', column: 'site_id'},
      {label: 'status', table: 'deployment-snapshot', column: 'Status'}
    ]
  };
  const result = await run('One row per site for the renewal review; match the renewal export and the deployment '
    + 'snapshot on site and add the deployment status.', [RENEWALS, paged], stubShape(shape), boundary().decide);
  assert.match(result.object.notes.join(' '), /not the whole set: the file states a total of 120/);
  assert.equal(__test.pageLimit('Page 1 of 7'), 'the file states page 1 of 7');
  assert.equal(__test.pageLimit('Showing 100 of 2,341 records'), 'the file states it shows 100 of 2,341');
  assert.equal(__test.pageLimit('Lead ID,Account\nL-1,Copper Finch'), null);
});

test('prose alone is never parsed into records', async () => {
  const prose = {id: 'memo', title: 'Operator memory · sites',
    text: 'Ridge Plant is deployed. Vale Works is staged. Harrow Mill has no tracker entry.'};
  assert.equal(await run(RENEWAL_PROMPT, [prose], stubShape(RENEWAL_SHAPE), boundary().decide), null);
});

test('a shape that names a column that does not exist is corrected once', async () => {
  const broken = JSON.parse(JSON.stringify(COUNCIL_SHAPE));
  broken.copy[2].column = 'Owner name';
  const call = stubShape([broken, COUNCIL_SHAPE]);
  const {decide} = boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES});
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], call, decide);
  assert.equal(call.calls.length, 2);
  assert.match(call.calls[1].messages.at(-1).content, /copy column "Assigned owner" reads column "Owner name"/);
  assert.deepEqual(values(result, 'Label'), ['Covered', 'Follow up', 'Assign', 'Covered']);
});

test('key columns that meet no records are corrected instead of delivered as blanks', async () => {
  const wrongKey = JSON.parse(JSON.stringify(COUNCIL_SHAPE));
  wrongKey.join[0].key = 'Status';
  const call = stubShape([wrongKey, COUNCIL_SHAPE]);
  const {decide} = boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES});
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], call, decide);
  assert.match(call.calls[1].messages.at(-1).content, /shares no value/);
  assert.deepEqual(values(result, 'Label'), ['Covered', 'Follow up', 'Assign', 'Covered']);
});

test('a shape that cannot be compiled throws instead of quietly returning nothing', async () => {
  const broken = {...COUNCIL_SHAPE, primary: {table: 'no-such-table', key: 'Lead ID'}};
  await assert.rejects(run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(broken), boundary().decide),
    /worklist shape could not be compiled/);
});

test('the first decided row is published before the next one is decided', async () => {
  const log = [];
  const decide = async ({entities, onDecision}) => {
    const rows = entities.map((entity) => ({
      identity: entity.identity, outcome: 'Covered', outcomeId: 'label-covered', unknown: false,
      reason: 'the joined record decides it', refs: entity.refs, facts: [], ms: 1
    }));
    onDecision(0, rows[0]);
    // The first row is already on the stream while the second inference has not run.
    await new Promise((resolve) => setImmediate(resolve));
    for (let index = 1; index < rows.length; index += 1) {
      onDecision(index, rows[index]);
      await new Promise((resolve) => setImmediate(resolve));
    }
    return {catalog: [{id: 'label-covered', label: 'Covered'}], rows};
  };
  const events = [];
  const streamed = [];
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide, {emit: (event) => {
    if (event.type === 'work-preview' && event.stage === 'rows') streamed.push(event);
    events.push(event);
  }});
  assert.equal(streamed.length, 4, 'one event per decided row');
  assert.equal(streamed[0].rows.length, 1, 'the first row is visible on its own');
  assert.deepEqual(streamed[0].rows[0].cells[0], 'L-401');
  assert.equal(streamed[0].processed, 1);
  assert.equal(streamed[0].total, 4);
  // The consumer replaces the preview, so every event carries the whole prefix.
  for (const [index, event] of streamed.entries()) {
    assert.equal(event.rows.length, index + 1, 'the prefix only grows');
    assert.deepEqual(event.rows[0].cells[0], 'L-401', 'the newest packet keeps the earlier rows');
    assert.equal(event.processed, index + 1);
  }
  assert.deepEqual(streamed.at(-1).rows.map((row) => row.cells[0]), ['L-401', 'L-402', 'L-403', 'L-404']);
  assert.equal(result.object.rows.length, 4, 'the answer still holds every row');
  log.push('done');
  // No preview is re-emitted after the decision phase.
  const rowsEvents = events.filter((event) => event.type === 'work-preview' && event.stage === 'rows');
  assert.equal(rowsEvents.length, streamed.length);
});

test('the plan names the waiting records, each start is announced, and rows carry a whole-run tally', async () => {
  const OUTCOMES = {'L-401': 'Covered', 'L-402': 'Follow up', 'L-403': null, 'L-404': 'Covered'};
  const order = [3, 0, 1, 2];
  const decide = async ({entities, onStart, onDecision}) => {
    const answers = entities.map((entity) => {
      const outcome = OUTCOMES[Object.values(entity.identity)[0]];
      return {
        identity: entity.identity, outcome, outcomeId: outcome ? 'label-' + outcome : null, unknown: !outcome,
        reason: 'the joined record decides it', refs: entity.refs, facts: [], ms: 1
      };
    });
    // A steered order: the last record first, then the rest as exported.
    for (const index of order) {
      onStart(index);
      onDecision(index, answers[index]);
    }
    return {catalog: COUNCIL_LABELS.map((label) => ({id: 'label-' + label, label})), rows: answers};
  };
  const events = [];
  await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide, {emit: (event) => events.push(event)});

  const plan = events.find((event) => event.type === 'work-preview' && event.stage === 'plan');
  assert.deepEqual(plan.rows, [], 'the plan is still not a row');
  assert.deepEqual(plan.decisionFields, {record: 'Lead ID', outcome: 'Label'});
  assert.deepEqual(plan.slots.map((slot) => [slot.index, slot.key]), [[0, 'L-401'], [1, 'L-402'], [2, 'L-403'], [3, 'L-404']]);
  assert.deepEqual(plan.slots[2].cells, ['L-403', 'Indigo Glass', '', '19', ''],
    'a slot holds the copied cells as they stand and an empty decided column');
  assert.equal(plan.slots.some((slot) => slot.cells[plan.fields.indexOf('Label')] !== ''), false, 'nothing is pre-decided');

  const previews = events.filter((event) => event.type === 'work-preview' && event.stage !== 'plan');
  const starts = previews.filter((event) => event.stage === 'deciding');
  assert.deepEqual(starts.map((event) => event.deciding), order.map((index) => ({index, key: 'L-40' + (index + 1)})));
  for (const start of starts) {
    assert.deepEqual(start.rows, [], 'a start carries no row');
    const at = previews.indexOf(start);
    const published = previews.findIndex((event) => event.stage === 'rows'
      && event.rows.some((row) => row.index === start.deciding.index));
    assert.ok(published > at, 'record ' + start.deciding.key + ' starts before it is published');
    assert.equal(start.processed, starts.indexOf(start), 'processed counts only records that finished before this one');
  }

  const last = previews.filter((event) => event.stage === 'rows').at(-1);
  const counts = Object.fromEntries(last.tally.map((entry) => [String(entry.outcome), entry.count]));
  assert.deepEqual(counts, {Covered: 2, 'Follow up': 1, null: 1}, 'an undecided row is counted as null, never as a label');
  assert.equal(last.tally.reduce((sum, entry) => sum + entry.count, 0), last.processed);
});

test('a 41-row packet decides all 41 with one catalog, streaming a bounded prefix', async () => {
  const rows = ['site_id,site_name'];
  for (let index = 1; index <= 41; index += 1) rows.push('site_' + index + ',Site ' + index);
  const big = {id: 'renewals', title: 'january-renewals.csv', text: rows.join('\n')};
  const shape = {
    name: 'Renewal review', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'}, join: [],
    copy: [{label: 'site_id', table: 'january-renewals', column: 'site_id'}]
  };
  const events = [];
  const catalogs = [];
  const decide = async ({entities, onDecision}) => {
    catalogs.push(['Clear']);
    const answers = entities.map((entity) => ({
      identity: entity.identity, outcome: 'Clear', outcomeId: 'label-clear', unknown: false,
      reason: 'the joined record decides it', refs: entity.refs, facts: [], ms: 1
    }));
    for (const [index, answer] of answers.entries()) onDecision(index, answer);
    return {catalog: [{id: 'label-clear', label: 'Clear'}], rows: answers};
  };
  const result = await run(RENEWAL_PROMPT, [big], stubShape(shape), decide, {emit: (event) => events.push(event)});
  assert.equal(result.object.rows.length, 41);
  assert.equal(values(result, 'Decision').filter((value) => value === 'Clear').length, 41, 'every row is decided');
  assert.doesNotMatch(result.object.notes.join(' '), /blank for the other|At most .* rows are decided/);
  assert.equal(catalogs.length, 1, 'one boundary call, so one catalog for the packet');
  const previews = events.filter((event) => event.type === 'work-preview' && event.stage === 'rows');
  assert.ok(previews.length >= 9, 'rows arrive while the packet is still being decided');
  assert.equal(previews[0].rows.length, 1, 'the first row is published immediately');
  // Cumulative and bounded: the prefix grows to the render cap and stays there.
  assert.ok(previews.every((preview) => preview.rows.length <= 40));
  assert.equal(previews.at(-1).rows.length, 40);
  assert.equal(previews.at(-1).processed, 41);
  assert.equal(previews.at(-1).total, 41);
  assert.equal(previews.at(-1).rows[0].cells[0], 'site_1', 'the newest packet retains earlier visible rows');
  assert.equal(previews.some((preview) => preview.text !== undefined), false, 'a preview is never the answer');
});

test('on a long run every row that joins the visible prefix is published before the next record starts', async () => {
  const rows = ['site_id,site_name'];
  for (let index = 1; index <= 45; index += 1) rows.push('site_' + index + ',Site ' + index);
  const big = {id: 'renewals', title: 'january-renewals.csv', text: rows.join('\n')};
  const shape = {
    name: 'Renewal review', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'}, join: [],
    copy: [{label: 'site_id', table: 'january-renewals', column: 'site_id'}]
  };
  const decide = async ({entities, onStart, onDecision}) => {
    const answers = entities.map((entity, index) => ({
      identity: entity.identity, outcome: index % 3 ? 'Clear' : 'Hold', outcomeId: index % 3 ? 'label-clear' : 'label-hold',
      unknown: false, reason: 'the joined record decides it', refs: entity.refs, facts: [], ms: 1
    }));
    for (const [index, answer] of answers.entries()) {
      onStart(index);
      onDecision(index, answer);
    }
    return {catalog: [{id: 'label-clear', label: 'Clear'}, {id: 'label-hold', label: 'Hold'}], rows: answers};
  };
  const events = [];
  await run(RENEWAL_PROMPT, [big], stubShape(shape), decide, {emit: (event) => events.push(event)});
  const previews = events.filter((event) => event.type === 'work-preview' && (event.stage === 'rows' || event.stage === 'deciding'));
  const starts = previews.filter((event) => event.stage === 'deciding');
  assert.equal(starts.length, 45);
  for (const [k, start] of starts.entries()) {
    if (k === 0) continue;
    const before = previews.slice(0, previews.indexOf(start)).filter((event) => event.stage === 'rows');
    const shown = new Set(before.flatMap((event) => event.rows.map((row) => row.index)));
    if (k <= 40) assert.ok(shown.has(k - 1), 'record ' + (k - 1) + ' is on the stream before record ' + k + ' starts');
    const total = start.tally.reduce((sum, entry) => sum + entry.count, 0);
    assert.equal(total, start.processed, 'the tally on a start counts every record decided so far');
  }
  const last = previews.filter((event) => event.stage === 'rows').at(-1);
  assert.equal(last.rows.length, 40, 'the prefix stays bounded');
  assert.equal(last.processed, 45);
});

test('a person can cancel while rows are still streaming', async () => {
  const rows = ['site_id,site_name'];
  for (let index = 1; index <= 41; index += 1) rows.push('site_' + index + ',Site ' + index);
  const big = {id: 'renewals', title: 'january-renewals.csv', text: rows.join('\n')};
  const shape = {
    name: 'Renewal review', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'}, join: [],
    copy: [{label: 'site_id', table: 'january-renewals', column: 'site_id'}]
  };
  const controller = new AbortController();
  let visible = 0;
  const decide = async ({entities, onDecision, signal}) => {
    for (const [index, entity] of entities.entries()) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), {name: 'AbortError'});
      onDecision(index, {identity: entity.identity, outcome: 'Clear', unknown: false, refs: entity.refs, facts: [], ms: 1});
      await new Promise((resolve) => setImmediate(resolve));
    }
    return {catalog: [{id: 'label-clear', label: 'Clear'}],
      rows: entities.map((entity) => ({identity: entity.identity, outcome: 'Clear', unknown: false, refs: entity.refs, facts: [], ms: 1}))};
  };
  const error = await run(RENEWAL_PROMPT, [big], stubShape(shape), decide, {
    signal: controller.signal,
    emit: (event) => {
      if (event.type !== 'work-preview' || event.stage !== 'rows') return;
      visible = event.rows.length;
      if (visible >= 10) controller.abort();
    }
  }).then(() => null, (caught) => caught);
  assert.equal(error.name, 'AbortError', 'a cancelled packet does not publish an answer');
  assert.ok(visible >= 10 && visible < 41, 'rows were visible before the cancel, and not all of them');
});

test('a pasted header with a title prefix still binds the requested column', async () => {
  // The header line as a browser pastes it: the extract's own title, then the columns.
  const pasted = {
    id: 'crm-paste',
    title: 'CRM extract — Ticket,Owner,Age hours',
    text: 'CRM extract — Ticket,Owner,Age hours\nT11,Jen,22\nT12,Ali,17\nT13,,4\nT14,Dev,5'
  };
  const joined = {
    id: 'eng-paste',
    title: 'Engagement extract — Ticket,Activity,State',
    text: 'Engagement extract — Ticket,Activity,State\nT12,Phone,Planned\nT11,Phone,Done'
  };
  const prompt = 'Sara asks who needs attention. Work from the two separate copied extracts attached. Rules: '
    + 'unassigned means Assign first; an assigned ticket older than 12 hours without a completed phone call needs '
    + 'Follow up; otherwise Covered. Sara wants one decision per ticket.';
  const primaryHandle = __test.handleFor(pasted.title);
  const joinedHandle = __test.handleFor(joined.title);
  const shape = {
    name: 'Ticket attention',
    entity: 'ticket',
    primary: {table: primaryHandle, key: 'Ticket'},
    join: [{table: joinedHandle, as: 'collection', key: 'Ticket'}],
    copy: [
      {label: 'Ticket', table: primaryHandle, column: 'Ticket'},
      {label: 'Owner', table: primaryHandle, column: 'Owner'},
      {label: 'Age hours', table: primaryHandle, column: 'Age hours'}
    ]
  };
  const {decide, calls} = boundary({labels: ['Assign', 'Follow up', 'Covered'],
    outcomes: {'T11': 'Covered', 'T12': 'Follow up', 'T13': 'Assign', 'T14': 'Covered'}});
  const result = await run(prompt, [pasted, joined], stubShape(shape), decide);
  assert.ok(result, 'the prefixed header still reads as a table');
  assert.deepEqual(values(result, 'Ticket'), ['T11', 'T12', 'T13', 'T14']);
  // The operator asked for "one decision per ticket", so that is the column's name.
  assert.deepEqual(values(result, 'Decision'), ['Covered', 'Follow up', 'Assign', 'Covered']);
  assert.deepEqual(calls[0].entities[1].relations[0].rows,
    [{'Engagement extract — Ticket': 'T12', Activity: 'Phone', State: 'Planned'}]);
});

test('a worklist larger than a work object is labelled, never silently cut', async () => {
  const rows = ['site_id,site_name'];
  for (let index = 1; index <= 402; index += 1) rows.push('site_' + index + ',Site ' + index);
  const big = {id: 'renewals', title: 'january-renewals.csv', text: rows.join('\n')};
  const shape = {
    name: 'Renewal review', entity: 'site',
    primary: {table: 'january-renewals', key: 'site_id'}, join: [],
    copy: [{label: 'site_id', table: 'january-renewals', column: 'site_id'}]
  };
  const result = await run('One row per site for the renewal review, and tell me which sites we can clear.',
    [big], stubShape(shape), boundary().decide);
  assert.equal(result.object.rows.length, 400);
  assert.match(result.object.notes.join(' '), /2 of 402 entities are not shown/);
});

test('an abort stops before the shape is asked for, and mid-run after the preview', async () => {
  const controller = new AbortController();
  controller.abort();
  const call = stubShape(COUNCIL_SHAPE);
  await assert.rejects(relationalWork({
    input: request(COUNCIL_PROMPT, [CRM, ACTIVITY]), call, decide: boundary().decide, signal: controller.signal
  }), (error) => error.name === 'AbortError');
  assert.equal(call.calls.length, 0);

  const running = new AbortController();
  const events = [];
  const error = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), boundary().decide, {
    signal: running.signal,
    emit: (event) => {
      events.push(event);
      if (event.type === 'work-preview' && event.stage === 'plan') running.abort();
    }
  }).then(() => null, (caught) => caught);
  assert.equal(error.name, 'AbortError');
  assert.equal(events.some((event) => event.stage === 'rows'), false, 'nothing was published after the cancel');
});

test('a work preview arrives early, is batched, and is never the answer', async () => {
  const events = [];
  const result = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE),
    boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES}).decide, {emit: (event) => events.push(event)});
  const previews = events.filter((event) => event.type === 'work-preview');
  assert.ok(previews.length >= 2);
  assert.equal(previews[0].stage, 'plan');
  assert.deepEqual(previews[0].fields, ['Lead ID', 'Account', 'Assigned owner', 'Age hours', 'Label', 'Evidence']);
  assert.equal(previews[0].total, 4);
  assert.deepEqual(previews[0].rows, []);
  for (const preview of previews) {
    assert.equal(preview.text, undefined);
    assert.equal(preview.object, undefined);
  }
  const rowPreviews = previews.filter((preview) => preview.stage === 'rows');
  assert.equal(rowPreviews.reduce((total, preview) => total + preview.rows.length, 0), 4);
  assert.deepEqual(result.object.rows.map((row) => row.cells[0]), ['L-401', 'L-402', 'L-403', 'L-404']);
});

test('evidence is written into the row only when the operator asked for it', async () => {
  const withEvidence = await run(PREJOINED_PROMPT, [PREJOINED], stubShape(PREJOINED_SHAPE),
    boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES}).decide);
  assert.ok(withEvidence.object.fields.includes('Evidence'));
  const evidence = values(withEvidence, 'Evidence');
  assert.match(evidence[0], /Assigned owner Ren/);
  assert.match(evidence[0], /Decided “Covered”/);
  const withoutCue = await run('One row per lead from the crm queue and the engagement log, joined on Lead ID, '
    + 'and give each a decision from Assign, Follow up, Covered.', [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE),
    boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES}).decide);
  assert.equal(withoutCue.object.fields.includes('Evidence'), false);
});

test('a source id follows the record, so an older snapshot cannot collide with a newer one', async () => {
  const ids = (result) => result.inlineSources.map((source) => source.id);
  const decide = () => boundary({labels: COUNCIL_LABELS, outcomes: COUNCIL_OUTCOMES}).decide;
  const first = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide());
  const again = await run(COUNCIL_PROMPT, [CRM, ACTIVITY], stubShape(COUNCIL_SHAPE), decide());
  assert.deepEqual(ids(again), ids(first));
  assert.equal(new Set(ids(first)).size, ids(first).length, 'no two sources share an id');
  const changed = {...ACTIVITY, text: ACTIVITY.text.replace('L-402,Outbound call,Scheduled', 'L-402,Outbound call,Completed')};
  const second = await run(COUNCIL_PROMPT, [CRM, changed], stubShape(COUNCIL_SHAPE), decide());
  const changedIds = ids(second).filter((id) => !ids(first).includes(id));
  assert.ok(changedIds.length >= 1, 'the changed record gets a new id');
});

// ---------------------------------------------------------------------------
// Integration: the real route and a real local model over HTTP. Not a second
// implementation of the decision module — the service owns that. Runs only when
// RELATIONS_HTTP names a live workspace, e.g. RELATIONS_HTTP=http://127.0.0.1:59582
// ---------------------------------------------------------------------------

const HTTP = process.env.RELATIONS_HTTP;

if (HTTP) {
  async function postWork(prompt, sources) {
    const origin = new URL(HTTP).origin;
    const response = await fetch(origin + '/api/work', {
      method: 'POST',
      headers: {Origin: origin, 'Content-Type': 'application/json'},
      body: JSON.stringify({prompt, sources, history: [], previous: null})
    });
    const text = (await response.text()).trim();
    const events = text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const answer = events.find((event) => event.type === 'answer');
    if (!answer) throw new Error('the route returned no answer: ' + text.slice(0, 400));
    return answer;
  }
  const fields = (answer) => answer.object.fields;
  const cells = (answer, field) => answer.object.rows.map((row) => row.cells[fields(answer).indexOf(field)]);

  test('live: separate exports give one row per lead with the stated labels', {timeout: 600000}, async () => {
    const answer = await postWork(COUNCIL_PROMPT, [CRM, ACTIVITY]);
    assert.equal(answer.object.rows.length, 4);
    assert.deepEqual(cells(answer, 'Lead ID'), ['L-401', 'L-402', 'L-403', 'L-404']);
    const label = fields(answer).find((field) => /label|decision|outcome/i.test(field));
    assert.ok(label, 'a decided column was planned: ' + JSON.stringify(fields(answer)));
    assert.deepEqual(cells(answer, label), ['Covered', 'Follow up', 'Assign', 'Covered']);
    assert.doesNotMatch(answer.object.notes.join(' '), /not shown|hidden|filter/i);
  });

  test('live: the prejoined export keeps all four rows', {timeout: 600000}, async () => {
    const answer = await postWork(PREJOINED_PROMPT, [PREJOINED]);
    assert.equal(answer.object.rows.length, 4);
    const label = fields(answer).find((field) => /label|decision|outcome/i.test(field));
    assert.ok(label, 'a decided column was planned: ' + JSON.stringify(fields(answer)));
    assert.deepEqual(cells(answer, label), ['Covered', 'Follow up', 'Assign', 'Covered']);
  });

  test('live: the renewal run shows missing state and never clears a pending site', {timeout: 600000}, async () => {
    const answer = await postWork(RENEWAL_PROMPT, [RENEWALS, DEPLOYMENTS, CONVENTION]);
    assert.deepEqual(cells(answer, 'site_id'), ['site_a', 'site_b', 'site_c', 'site_z', 'site_e']);
    const status = fields(answer).find((field) => /deploy/i.test(field) && /status/i.test(field));
    assert.ok(status, 'the connector status was copied: ' + JSON.stringify(fields(answer)));
    assert.deepEqual(cells(answer, status), ['pending', 'verified',
      'Unknown (blank in source)', 'Absent (no matching record)', 'Absent (no matching record)']);
    const decision = fields(answer).find((field) => /decision|label|outcome/i.test(field));
    assert.ok(decision, 'a decided column was planned: ' + JSON.stringify(fields(answer)));
    const decided = cells(answer, decision);
    assert.match(String(decided[1] ?? ''), /clear/i, 'site_b is verified and can be cleared');
    assert.doesNotMatch(String(decided[0] ?? ''), /clear/i, 'site_a is pending, so it is not cleared');
    assert.equal(fields(answer).includes('site_d'), false, 'site_d is not on the renewal list');
  });
}
