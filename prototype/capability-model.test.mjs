// Capability model checks.
//
//   node --test prototype/capability-model.test.mjs
//
// Every decision here is injected, so these run without a model and pin the parts the
// model is not allowed to decide: which paths, keys and fields a plan may name, which
// saved ids a request may receive, and that labels come from observed keys rather than
// model prose. The live suite runs the same acceptance fixtures through the real local
// Qwen3-4B with the same finish_reason rule the service applies, and only starts with:
//
//   CAPABILITY_LIVE=1 node --test prototype/capability-model.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {access} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {planCapability, selectCapabilities, CapabilityInputError} from './capability-model.mjs';

// ---------------------------------------------------------------------------
// Injected model
// ---------------------------------------------------------------------------

function stub(replies, {rerank} = {}) {
  const calls = {complete: [], rerank: [], signals: []};
  const queue = [...replies];
  const call = {
    async complete(request, signal) {
      calls.complete.push(request);
      calls.signals.push(signal);
      if (!queue.length) throw new Error('unexpected model call');
      const reply = queue.shift();
      if (reply instanceof Error) throw reply;
      return {content: typeof reply === 'string' ? reply : JSON.stringify(reply)};
    }
  };
  if (rerank) {
    call.rerank = async (request, signal) => {
      calls.rerank.push(request);
      calls.signals.push(signal);
      return rerank(request);
    };
  }
  return {call, calls};
}

const applies = (...ids) => ({applicable: ids.map((id) => ({id, applies: true}))});
const nothingApplies = {applicable: []};

async function rejectsInput(promise) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof CapabilityInputError, 'expected a CapabilityInputError, got ' + error.name);
    assert.equal(error.status, 400);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Collections: three jobs with unrelated shapes
// ---------------------------------------------------------------------------

const ticketExport = {
  path: ['support', 'tickets'],
  fields: ['ticketId', 'subject', 'priority', 'openedAt', 'requester', 'meta', 'tags', 'note'],
  preview: [
    {ticketId: 'TCK-8841', subject: 'Duplicate charge on renewal invoice', priority: 'high', openedAt: '2026-02-11', requester: 'A. Okafor', meta: {queue: 'billing'}, tags: ['invoice'], note: null},
    {ticketId: 'TCK-8842', subject: 'Cannot export the roster', priority: 'normal', openedAt: '2026-02-11', requester: 'J. Lind', meta: {queue: 'product'}, tags: ['export'], note: null},
    {ticketId: 'TCK-8843', subject: 'Seat count looks wrong', priority: 'low', openedAt: '2026-02-12', requester: 'M. Duarte', meta: {queue: 'billing'}, tags: ['seats'], note: null},
    {ticketId: 'TCK-8844', subject: 'Invite never arrived', priority: 'high', openedAt: '2026-02-12', requester: 'P. Nowak', meta: {queue: 'identity'}, tags: ['invite'], note: null},
    {ticketId: 'TCK-8845', subject: 'Timezone shows the wrong day', priority: 'normal', openedAt: '2026-02-13', requester: 'S. Ali', meta: {queue: 'product'}, tags: ['time'], note: null},
    {ticketId: 'TCK-8846', subject: 'Report total does not match rows', priority: 'high', openedAt: '2026-02-13', requester: 'R. Meyer', meta: {queue: 'reporting'}, tags: ['report'], note: null}
  ]
};

const vendorExport = {
  path: ['finance', 'vendors'],
  fields: ['vendorId', 'vendorName', 'renewalDate', 'annualSpend'],
  preview: [
    {vendorId: 'V-201', vendorName: 'Northline Freight', renewalDate: '2026-05-01', annualSpend: 18200},
    {vendorId: 'V-202', vendorName: 'Cedar Print', renewalDate: '2026-07-15', annualSpend: 4400},
    {vendorId: 'V-203', vendorName: 'Harbour Labs', renewalDate: '2026-09-30', annualSpend: 9700}
  ]
};

const shiftExport = {
  path: ['ops', 'shifts'],
  fields: ['shiftRef', 'person', 'startsAt', 'hours', 'site'],
  preview: [
    {shiftRef: 'SH-31', person: 'K. Ivers', startsAt: '2026-02-16T06:00', hours: 8, site: 'Dock 4'},
    {shiftRef: 'SH-32', person: 'L. Barros', startsAt: '2026-02-16T14:00', hours: 8, site: 'Dock 4'},
    {shiftRef: 'SH-33', person: 'K. Ivers', startsAt: '2026-02-17T06:00', hours: 6, site: 'Yard 2'}
  ]
};

// The acceptance fixture: a 4-row deployment payload, 8 observed fields.
const DEPLOY_TASK = 'Track the current deployment verification status for each site';
const deployRows = [
  ['site_a', 'verified', '2026.11.3'],
  ['site_b', 'pending', '2026.11.2'],
  ['site_c', 'verified', '2026.11.3'],
  ['site_z', 'verified', '2026.11.1']
].map(([siteId, status, release]) => ({
  site_id: siteId,
  site_name: 'Site ' + siteId,
  region: 'us-east',
  environment: 'production',
  status,
  deployed_at: '2026-12-03',
  observed_at: '2026-12-03T09:00:00Z',
  release
}));

const deployCollection = {
  path: ['result', 'dataset', 'records'],
  fields: ['site_id', 'site_name', 'region', 'environment', 'status', 'deployed_at', 'observed_at', 'release'],
  preview: deployRows
};

const ticketPlan = {
  name: 'Support ticket triage',
  purpose: 'Use this when a support export needs a triage queue by priority and requester.',
  key: 'ticketId',
  fields: ['ticketId', 'subject', 'priority', 'requester']
};

const planInput = (collections, task = 'Build a triage queue of open support tickets with priority and requester.') => ({task, collections});

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

test('a plan copies the chosen collection path and only observed field sources', async () => {
  const {call, calls} = stub([{collection: 0}, ticketPlan]);
  const plan = await planCapability({input: planInput([ticketExport, vendorExport]), call});

  assert.deepEqual(Object.keys(plan).sort(), ['fields', 'key', 'name', 'path', 'purpose']);
  assert.deepEqual(plan.path, ['support', 'tickets']);
  assert.equal(plan.key, 'ticketId');
  assert.equal(plan.name, 'Support ticket triage');
  assert.ok(plan.purpose.length > 20);

  const observed = new Set(['ticketId', 'subject', 'priority', 'openedAt', 'requester']);
  for (const field of plan.fields) {
    assert.ok(observed.has(field.source), field.source + ' is not an observed scalar key');
    assert.match(field.label, /^[A-Za-z0-9 ()]+$/, 'a label must be readable text');
  }
  assert.equal(new Set(plan.fields.map((field) => field.label)).size, plan.fields.length);
  assert.equal(calls.complete.length, 2, 'one collection decision and one plan');
  assert.deepEqual(calls.complete[1].schema.properties.key.enum, [...observed], 'the grammar offers only observed keys');
  assert.ok(!calls.complete[1].schema.properties.key.enum.includes('meta'));
  assert.ok(!calls.complete[1].schema.properties.key.enum.includes('tags'));
});

test('the plan reply carries field names, not free-form labels', async () => {
  const {call, calls} = stub([ticketPlan]);
  await planCapability({input: planInput([ticketExport]), call});
  const schema = calls.complete[0].schema;
  assert.equal(schema.properties.fields.items.type, 'string', 'fields are names, never label objects');
  assert.deepEqual(schema.properties.fields.items.enum, schema.properties.key.enum);
  assert.equal(schema.properties.fields.maxItems, 6, 'the plan asks for a bounded field list');
});

test('a label object is refused, so free-form label text cannot enter a plan', async () => {
  const labelled = {...ticketPlan, fields: [{source: 'ticketId', label: 'Ticket'}, {source: 'priority', label: 'Priority'}]};
  const refused = stub([labelled, labelled]);
  await assert.rejects(
    planCapability({input: planInput([ticketExport]), call: refused.call}),
    /did not return a usable result: fields must name the supplied field names/i
  );
});

test('labels are derived from keys, unique and punctuation-free', async () => {
  const awkward = {
    path: ['awkward'],
    fields: ['site_id', 'siteID', 'status”', 'note,'],
    preview: [
      {site_id: 'a-1', siteID: 'A1', 'status”': 'verified', 'note,': 'first'},
      {site_id: 'a-2', siteID: 'A2', 'status”': 'pending', 'note,': 'second'}
    ]
  };
  const {call} = stub([{
    name: 'Awkward key check',
    purpose: 'Use this when the export has awkward key names.',
    key: 'site_id',
    fields: ['siteID', 'site_id', 'status”', 'note,']
  }]);
  const plan = await planCapability({input: planInput([awkward], 'Check awkward key names.'), call});
  assert.deepEqual(plan.fields.map((field) => field.label), ['Site ID', 'Site ID (2)', 'Status', 'Note']);
  for (const field of plan.fields) assert.doesNotMatch(field.label, /["'“”,;{}[\]]/);
});

test('the identity field is mapped even when the model leaves it out', async () => {
  const {call} = stub([{...ticketPlan, fields: ['subject', 'priority']}]);
  const plan = await planCapability({input: planInput([ticketExport]), call});
  assert.equal(plan.key, 'ticketId');
  assert.equal(plan.fields[0].source, 'ticketId');
  assert.deepEqual(plan.fields.map((field) => field.source), ['ticketId', 'subject', 'priority']);
});

test('nested objects, arrays and null are never offered as plan fields', async () => {
  const {call, calls} = stub([ticketPlan]);
  await planCapability({input: planInput([ticketExport]), call});
  assert.deepEqual(calls.complete[0].schema.properties.key.enum, ['ticketId', 'subject', 'priority', 'openedAt', 'requester']);
});

test('a chosen key that repeats across records is replaced by a stable identifier', async () => {
  const {call} = stub([{...ticketPlan, key: 'priority', fields: ['priority', 'openedAt']}]);
  const plan = await planCapability({input: planInput([ticketExport]), call});
  assert.equal(plan.key, 'ticketId', 'priority repeats, so it cannot identify a row');
  assert.ok(plan.fields.some((field) => field.source === 'ticketId'));
});

test('an invented collection index is repaired once and then refused', async () => {
  const repaired = stub([{collection: 7}, {collection: 1}, {
    name: 'Vendor renewal calendar',
    purpose: 'Use this when a vendor export needs renewals dated.',
    key: 'vendorId',
    fields: ['vendorId', 'renewalDate']
  }]);
  const plan = await planCapability({input: planInput([ticketExport, vendorExport], 'Date the vendor renewals.'), call: repaired.call});
  assert.deepEqual(plan.path, ['finance', 'vendors']);
  assert.equal(repaired.calls.complete.length, 3);
  assert.match(repaired.calls.complete[1].messages.at(-1).content, /rejected: collection must be one of the supplied indices/i);

  const refused = stub([{collection: 7}, {collection: 9}]);
  await assert.rejects(
    planCapability({input: planInput([ticketExport, vendorExport]), call: refused.call}),
    /did not return a usable result: collection must be one of the supplied indices/i
  );
});

test('an invented field source is dropped, and a plan with no real field is refused', async () => {
  const {call} = stub([{...ticketPlan, fields: ['ticketId', 'ghostField', 'priority']}]);
  const plan = await planCapability({input: planInput([ticketExport]), call});
  assert.deepEqual(plan.fields.map((field) => field.source), ['ticketId', 'priority']);

  const refused = stub([{...ticketPlan, fields: ['ghostField']}, {...ticketPlan, fields: ['ghostField']}]);
  await assert.rejects(
    planCapability({input: planInput([ticketExport]), call: refused.call}),
    /did not return a usable result: fields must name the supplied field names/i
  );
});

test('an invented key is refused rather than copied', async () => {
  const invented = {...ticketPlan, key: 'madeUpKey'};
  const {call} = stub([invented, invented]);
  await assert.rejects(
    planCapability({input: planInput([ticketExport]), call}),
    /did not return a usable result: key must be one of the supplied field names/i
  );
});

test('a root collection keeps the empty path that a browser CSV maps to', async () => {
  const root = {
    path: [],
    fields: ['orderRef', 'customer', 'amount'],
    preview: [
      {orderRef: 'R-9001', customer: 'Wren Ltd', amount: '1200.00'},
      {orderRef: 'R-9002', customer: 'Tarn Co', amount: '480.50'}
    ]
  };
  const {call, calls} = stub([{
    name: 'Order value review',
    purpose: 'Use this when an order export needs values checked per customer.',
    key: 'orderRef',
    fields: ['orderRef', 'amount']
  }]);
  const plan = await planCapability({input: planInput([root], 'Review order values by customer.'), call});
  assert.deepEqual(plan.path, []);
  assert.equal(calls.complete[0].messages[1].content.includes('"path":[]'), true);
});

test('numbers and booleans stay fields and key-shaped names become readable labels', async () => {
  const stock = {
    path: ['inventory'],
    fields: ['sku', 'unitsOnHand', 'isActive'],
    preview: [
      {sku: 'K-9', unitsOnHand: 12, isActive: true},
      {sku: 'K-10', unitsOnHand: 0, isActive: false},
      {sku: 'K-11', unitsOnHand: 4, isActive: true}
    ]
  };
  const {call} = stub([{
    name: 'Stock check by SKU',
    purpose: 'Use this when a stock export needs an availability check.',
    key: 'sku',
    fields: ['sku', 'unitsOnHand', 'isActive']
  }]);
  const plan = await planCapability({input: planInput([stock], 'Check stock by SKU.'), call});
  assert.equal(plan.key, 'sku');
  assert.deepEqual(plan.fields.map((field) => field.label), ['SKU', 'Units on Hand', 'Is Active']);
});

test('over-long name and purpose are clipped, and fields stop at six', async () => {
  const wide = {
    path: ['wide'],
    fields: ['code', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'],
    preview: [
      {code: 'W-1', f1: 'a', f2: 'b', f3: 'c', f4: 'd', f5: 'e', f6: 'f', f7: 'g', f8: 'h'},
      {code: 'W-2', f1: 'i', f2: 'j', f3: 'k', f4: 'l', f5: 'm', f6: 'n', f7: 'o', f8: 'p'}
    ]
  };
  const {call} = stub([{
    name: 'x'.repeat(200),
    purpose: 'y'.repeat(600),
    key: 'code',
    fields: ['code', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8']
  }]);
  const plan = await planCapability({input: planInput([wide], 'Review every column of the wide export.'), call});
  assert.equal(plan.name.length, 80);
  assert.equal(plan.purpose.length, 400);
  assert.deepEqual(plan.fields.map((field) => field.source), ['code', 'f1', 'f2', 'f3', 'f4', 'f5']);
});

test('an export whose values are all empty still yields an observed plan', async () => {
  const blankValues = {path: ['blank'], fields: ['id', 'note'], preview: [{id: '', note: ''}, {id: '', note: ''}]};
  const {call} = stub([{name: 'Blank export check', purpose: 'Use this when an export arrives without values.', key: 'id', fields: ['id']}]);
  const plan = await planCapability({input: planInput([blankValues], 'Check the blank export.'), call});
  assert.deepEqual(plan.path, ['blank']);
  assert.equal(plan.key, 'id');
  assert.deepEqual(plan.fields.map((field) => field.source), ['id']);
});

test('the observed records decide the offered fields, not the declared field list', async () => {
  const declared = {...ticketExport, fields: ['ticketId', 'ghostDeclared']};
  const {call, calls} = stub([ticketPlan]);
  await planCapability({input: planInput([declared]), call});
  const offered = calls.complete[0].schema.properties.key.enum;
  assert.ok(offered.includes('subject'), 'an observed field was withheld');
  assert.ok(!offered.includes('ghostDeclared'), 'a field no record shows was offered');
});

test('a long collection list is shortlisted by the local reranker before the decision', async () => {
  const collections = [ticketExport, vendorExport, shiftExport,
    {path: ['hr', 'candidates'], fields: ['candidateRef', 'stage'], preview: [{candidateRef: 'C-1', stage: 'Screen'}, {candidateRef: 'C-2', stage: 'Offer'}]},
    {path: ['finance', 'invoices'], fields: ['invoiceNo', 'balance'], preview: [{invoiceNo: 'I-7', balance: 900}, {invoiceNo: 'I-8', balance: 120}]},
    {path: ['ops', 'incidents'], fields: ['incidentRef', 'severity'], preview: [{incidentRef: 'INC-4', severity: 'major'}, {incidentRef: 'INC-5', severity: 'minor'}]}
  ];
  const {call, calls} = stub([{collection: 4}, {
    name: 'Invoice balance review',
    purpose: 'Use this when an invoice export needs outstanding balances reviewed.',
    key: 'invoiceNo',
    fields: ['invoiceNo', 'balance']
  }], {rerank: () => [0, 1, 2, 3, 4, 5].map((index) => ({index, score: index === 4 ? 0.9 : 0.1}))});

  const plan = await planCapability({input: planInput(collections, 'Review the outstanding invoice balances.'), call});
  assert.deepEqual(plan.path, ['finance', 'invoices']);
  assert.equal(calls.rerank.length, 1);
  assert.equal(calls.rerank[0].documents.length, 6);
  const offered = calls.complete[0].schema.properties.collection.enum;
  assert.equal(offered.length, 4, 'the decision sees a bounded shortlist');
  assert.ok(offered.includes(4));
});

test('the only plannable collection needs no model choice', async () => {
  const blank = {path: ['empty'], fields: [], preview: []};
  const unread = {...vendorExport, preview: []};
  const {call, calls} = stub([ticketPlan]);
  const plan = await planCapability({input: planInput([blank, ticketExport, unread]), call});
  assert.deepEqual(plan.path, ['support', 'tickets']);
  assert.equal(calls.complete.length, 1, 'no decision call when only one collection can be planned');
});

test('two plans in a row do not carry state from the first', async () => {
  const first = stub([ticketPlan]);
  const firstPlan = await planCapability({input: planInput([ticketExport]), call: first.call});
  const second = stub([{collection: 0}, {
    name: 'Shift cover review',
    purpose: 'Use this when a shift export needs cover gaps reviewed.',
    key: 'shiftRef',
    fields: ['shiftRef', 'site']
  }]);
  const secondPlan = await planCapability({input: planInput([shiftExport, ticketExport], 'Review shift cover gaps by site.'), call: second.call});

  assert.deepEqual(firstPlan.path, ['support', 'tickets']);
  assert.deepEqual(secondPlan.path, ['ops', 'shifts']);
  assert.equal(secondPlan.key, 'shiftRef');
  assert.ok(!secondPlan.fields.some((field) => field.source === 'ticketId'));
});

test('planning refuses a bad body instead of guessing', async () => {
  const {call} = stub([]);
  await rejectsInput(planCapability({input: null, call}));
  await rejectsInput(planCapability({input: {}, call}));
  await rejectsInput(planCapability({input: {task: '   ', collections: [ticketExport]}, call}));
  await rejectsInput(planCapability({input: {task: 'x'.repeat(4001), collections: [ticketExport]}, call}));
  await rejectsInput(planCapability({input: {task: 'do it', collections: []}, call}));
  await rejectsInput(planCapability({input: {task: 'do it', collections: Array.from({length: 25}, () => ticketExport)}, call}));
  await rejectsInput(planCapability({input: {task: 'do it', collections: [{path: 'support', fields: [], preview: []}]}, call}));
  await rejectsInput(planCapability({input: {task: 'do it', collections: [{path: ['x'], fields: [], preview: ['not a record']}]}, call}));
  await rejectsInput(planCapability({input: {task: 'do it', collections: [{path: [''], fields: [], preview: []}]}, call}));
  await rejectsInput(planCapability({input: {task: 'do it', collections: [{path: ['x'], fields: [7], preview: []}]}, call}));
  await rejectsInput(planCapability({input: {task: 'do it', collections: [{path: ['x'], fields: ['a'], preview: []}]}, call}));
  assert.ok(true);
});

test('a missing adapter and an aborted request are errors, not plans', async () => {
  await assert.rejects(planCapability({input: planInput([ticketExport])}), TypeError);
  const controller = new AbortController();
  controller.abort();
  const {call, calls} = stub([ticketPlan]);
  await assert.rejects(planCapability({input: planInput([ticketExport]), call, signal: controller.signal}), {name: 'AbortError'});
  assert.equal(calls.complete.length, 0);
});

test('a model failure surfaces as a failure', async () => {
  const {call} = stub([new Error('The model stopped before finishing its draft.')]);
  await assert.rejects(planCapability({input: planInput([ticketExport]), call}), /stopped before finishing/i);
});

// ---------------------------------------------------------------------------
// Discovery: the acceptance catalog
// ---------------------------------------------------------------------------

const CONVENTION = 'A site is verified only when its current deployment row has status exactly '
  + '"verified" and the same site identity. A row with a blank status is unknown, not verified. '
  + 'A site with no current deployment row is absent, not verified. Never reuse a status from an earlier snapshot.';

const acceptanceCatalog = [
  {id: 'cn_sites', kind: 'connector', name: 'Current site deployment status', description: 'Current per-site deployment verification status rows'},
  {id: 'cn_leads', kind: 'connector', name: 'Inbound leads', description: 'Lead queue with assigned owner and age in hours'},
  {id: 'mem_rule', kind: 'memory', name: 'Renewal clearing convention', description: CONVENTION},
  {id: 'skl_renewal', kind: 'skill', name: 'Renewal verification check', description: 'Check renewals against current deployment state'},
  {id: 'skl_leads', kind: 'skill', name: 'Lead triage', description: 'Assign or follow up inbound leads by owner and age'}
];

const renewalPrompt = 'Which January renewals can we clear given deployment state?';
const leadsPrompt = 'Which inbound leads have no assigned owner?';

test('an empty catalog returns no ids and never calls the model', async () => {
  const {call, calls} = stub([]);
  const result = await selectCapabilities({input: {prompt: renewalPrompt, catalog: []}, call});
  assert.deepEqual(result, {ids: []});
  assert.equal(calls.complete.length, 0);
});

test('each kind is judged per item, so the connector and the taught rule both come back', async () => {
  const {call, calls} = stub([applies('cn_sites'), applies('skl_renewal'), applies('mem_rule')]);
  const result = await selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call});

  assert.deepEqual(result.ids, ['cn_sites', 'mem_rule', 'skl_renewal']);
  assert.equal(calls.complete.length, 3, 'one bounded pass per kind, no global pick');
  assert.deepEqual(calls.complete[0].schema.properties.applicable.items.properties.id.enum, ['cn_sites', 'cn_leads']);
  assert.deepEqual(calls.complete[1].schema.properties.applicable.items.properties.id.enum, ['skl_renewal', 'skl_leads']);
  assert.deepEqual(calls.complete[2].schema.properties.applicable.items.properties.id.enum, ['mem_rule']);

  const memoryRequest = JSON.parse(calls.complete[2].messages[1].content);
  assert.equal(memoryRequest.chosen.length, 2, 'the rule is judged with the chosen capabilities in view');
  assert.ok(memoryRequest.chosen.some((entry) => entry.name === 'Current site deployment status'));
  assert.match(memoryRequest.memories[0].description, /blank status is unknown/i);
  assert.match(calls.complete[0].messages[0].content, /different kind of object/i);
  assert.match(calls.complete[1].messages[0].content, /same job the skill performs/i);
  assert.match(calls.complete[2].messages[0].content, /interpret a value or which records count/i);
});

test('a job about another object keeps its exclusions', async () => {
  const {call} = stub([applies('cn_leads'), applies('skl_leads'), nothingApplies]);
  const result = await selectCapabilities({input: {prompt: leadsPrompt, catalog: acceptanceCatalog}, call});
  assert.deepEqual(result.ids, ['cn_leads', 'skl_leads']);
});

test('a rule that does not change this job is not carried over', async () => {
  // The acceptance's second select: nothing about deployments was asked, so the site
  // rule must not ride along on the lead prompt.
  const {call, calls} = stub([applies('cn_leads'), applies('skl_leads'), nothingApplies]);
  await selectCapabilities({input: {prompt: leadsPrompt, catalog: acceptanceCatalog}, call});
  assert.equal(calls.complete.length, 3);
});

test('a catalog without memories is one pass, not three', async () => {
  const connectors = acceptanceCatalog.filter((entry) => entry.kind === 'connector');
  const {call, calls} = stub([applies('cn_sites')]);
  const result = await selectCapabilities({input: {prompt: renewalPrompt, catalog: connectors}, call});
  assert.deepEqual(result.ids, ['cn_sites']);
  assert.equal(calls.complete.length, 1);
});

test('an id that was not supplied is dropped rather than returned', async () => {
  const {call} = stub([applies('cn_sites', 'ghost-skill'), nothingApplies, nothingApplies]);
  const result = await selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call});
  assert.deepEqual(result.ids, ['cn_sites']);
});

test('a malformed reply gets one repair, then a refusal', async () => {
  const repaired = stub(['not json', applies('cn_sites'), nothingApplies, nothingApplies]);
  const result = await selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call: repaired.call});
  assert.deepEqual(result.ids, ['cn_sites']);
  assert.equal(repaired.calls.complete.length, 4);
  assert.match(repaired.calls.complete[1].messages.at(-1).content, /rejected: the reply was not valid JSON/i);

  const refused = stub(['not json', 'still not json']);
  await assert.rejects(
    selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call: refused.call}),
    /did not return a usable result: the reply was not valid JSON/i
  );
});

test('discovery never carries ids over from an earlier catalog', async () => {
  const first = stub([applies('cn_sites'), applies('skl_renewal'), applies('mem_rule')]);
  const firstResult = await selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call: first.call});
  assert.deepEqual(firstResult.ids, ['cn_sites', 'mem_rule', 'skl_renewal']);

  const narrowed = [{id: 'payroll-export', kind: 'connector', name: 'Payroll export', description: 'Read monthly payroll runs and headcount.'}];
  const second = stub([nothingApplies]);
  const secondResult = await selectCapabilities({input: {prompt: renewalPrompt, catalog: narrowed}, call: second.call});
  assert.deepEqual(secondResult.ids, []);
  assert.deepEqual(second.calls.complete[0].schema.properties.applicable.items.properties.id.enum, ['payroll-export']);
});

test('every saved item is judged, in bounded chunks, including a late one', async () => {
  const wide = Array.from({length: 25}, (_, index) => ({
    id: 'item-' + index,
    kind: 'connector',
    name: 'Archive extract ' + index,
    description: 'An unrelated archive extract.'
  }));
  const {call, calls} = stub([nothingApplies, nothingApplies, applies('item-24')]);
  const result = await selectCapabilities({input: {prompt: 'Renewal risk list: which renewals expire soonest?', catalog: wide}, call});
  assert.deepEqual(result.ids, ['item-24']);
  assert.deepEqual(calls.complete.map((request) => request.schema.properties.applicable.items.properties.id.enum.length), [10, 10, 5]);
  const seen = calls.complete.flatMap((request) => request.schema.properties.applicable.items.properties.id.enum);
  assert.equal(new Set(seen).size, 25, 'no saved item is silently skipped');
});

test('discovery does not require the reranker', async () => {
  const {call, calls} = stub([applies('skl_renewal')], {rerank: () => { throw new Error('rerank must not be needed'); }});
  const result = await selectCapabilities({
    input: {prompt: renewalPrompt, catalog: acceptanceCatalog.filter((entry) => entry.kind === 'skill')},
    call
  });
  assert.deepEqual(result.ids, ['skl_renewal']);
  assert.equal(calls.rerank.length, 0);
});

test('discovery refuses a bad body instead of guessing', async () => {
  const {call} = stub([]);
  await rejectsInput(selectCapabilities({input: null, call}));
  await rejectsInput(selectCapabilities({input: {prompt: '   ', catalog: []}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'x'.repeat(4001), catalog: []}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'do it', catalog: 'nope'}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'do it', catalog: [null]}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'do it', catalog: [{id: 'a', kind: 'template', name: 'A', description: ''}]}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'do it', catalog: [{id: '', kind: 'skill', name: 'A', description: ''}]}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'do it', catalog: [{id: 'a', kind: 'skill', name: 'A', description: ''}, {id: 'a', kind: 'memory', name: 'B', description: ''}]}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'do it', catalog: [{id: 'a', kind: 'skill', name: '', description: ''}]}, call}));
  await rejectsInput(selectCapabilities({input: {prompt: 'do it', catalog: Array.from({length: 65}, (_, index) => ({id: 'i' + index, kind: 'memory', name: 'M' + index, description: ''}))}, call}));
});

test('discovery rejects an aborted request and a missing adapter', async () => {
  await assert.rejects(selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}}), TypeError);
  const controller = new AbortController();
  controller.abort();
  const {call, calls} = stub([applies('cn_sites')]);
  await assert.rejects(selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call, signal: controller.signal}), {name: 'AbortError'});
  assert.equal(calls.complete.length, 0);
});

test('both decisions pass the caller signal to the model', async () => {
  const controller = new AbortController();
  const plan = stub([ticketPlan]);
  await planCapability({input: planInput([ticketExport]), call: plan.call, signal: controller.signal});
  assert.equal(plan.calls.signals.at(-1), controller.signal);

  const select = stub([applies('cn_sites'), nothingApplies, nothingApplies]);
  await selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call: select.call, signal: controller.signal});
  assert.equal(select.calls.signals.at(-1), controller.signal);
});

test('the module keeps no state and reaches no store', async () => {
  const source = await readFile(new URL('./capability-model.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /node:fs|node:path|writeFile|readFile|localStorage|indexedDB/);
  assert.doesNotMatch(source, /globalThis\.|process\.env/);
});

// ---------------------------------------------------------------------------
// Live: the real local Qwen3-4B on the acceptance fixture. CAPABILITY_LIVE=1.
// ---------------------------------------------------------------------------

const live = process.env.CAPABILITY_LIVE === '1';
const cache = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = process.env.CAPABILITY_LLAMA || join(cache, 'llama-b12962', 'llama-server');
const gguf = process.env.CAPABILITY_GGUF || join(cache, 'answer4.gguf');
const alias = 'Qwen3-4B-Instruct-2507';

async function freePort() {
  const probe = createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const {port} = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startLocal() {
  await access(binary);
  await access(gguf);
  const port = await freePort();
  const token = randomUUID();
  const child = spawn(binary, ['-m', gguf, '--alias', alias, '--host', '127.0.0.1',
    '--port', String(port), '--api-key', token, '-c', '4096', '-np', '1'], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (child.exitCode !== null) throw Error('the local model exited before it was ready');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer ' + token}}).catch(() => null);
    if (response?.ok) return {base, token, child};
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  child.kill();
  throw Error('the local model did not start in time');
}

// Mirrors the service adapter, including the finish_reason rule: a truncated reply is a
// failure, never a plan with fewer fields than the model intended.
function liveCall({base, token}, usage = []) {
  return {
    async complete({messages, schema, maxTokens}, signal) {
      const response = await fetch(base + '/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
        body: JSON.stringify({
          model: alias,
          messages,
          temperature: 0,
          max_tokens: maxTokens,
          response_format: {type: 'json_schema', json_schema: {name: 'capability', strict: true, schema}}
        }),
        signal
      });
      if (!response.ok) throw Error('inference failed (' + response.status + '): ' + (await response.text()).slice(0, 200));
      const body = await response.json();
      const choice = body.choices?.[0];
      usage.push({maxTokens, completion: body.usage?.completion_tokens, finish: choice?.finish_reason});
      if (choice?.finish_reason !== 'stop' || !choice?.message?.content?.trim()) {
        throw Error('The model stopped before finishing its draft.');
      }
      return {content: choice.message.content};
    }
  };
}

const observedLabels = (fields) => fields.map((field) => field.label);
const readable = /^[A-Za-z0-9 ()]+$/;

test('live: the acceptance plan succeeds on the real 4-row payload and names only observed fields', {skip: !live, timeout: 200000}, async () => {
  const local = await startLocal();
  const usage = [];
  try {
    const plan = await planCapability({
      input: {
        task: DEPLOY_TASK,
        collections: [
          deployCollection,
          {path: ['result', 'dataset', 'regions'], fields: ['region', 'sites'], preview: [{region: 'us-east', sites: 4}, {region: 'us-west', sites: 2}]},
          {path: ['result', 'dataset', 'summary'], fields: ['generated_at', 'count'], preview: [{generated_at: '2026-12-03T09:00:00Z', count: 4}]}
        ]
      },
      call: liveCall(local, usage)
    });

    assert.deepEqual(plan.path, ['result', 'dataset', 'records']);
    assert.equal(plan.key, 'site_id', 'the observed site identity is the key');
    assert.ok(plan.fields.length >= 2 && plan.fields.length <= 6, 'bounded field list: ' + JSON.stringify(plan.fields));
    const sources = new Set(plan.fields.map((field) => field.source));
    assert.ok(sources.has('site_id') && sources.has('status'), 'identity and status are mapped');
    for (const field of plan.fields) {
      assert.ok(deployCollection.fields.includes(field.source), 'invented source: ' + field.source);
      assert.match(field.label, readable, 'unreadable label: ' + JSON.stringify(field.label));
    }
    assert.equal(new Set(observedLabels(plan.fields)).size, plan.fields.length);
    console.log('live plan:', JSON.stringify(plan));
    console.log('live plan calls:', JSON.stringify(usage));
  } finally {
    local.child.kill();
  }
});

test('live: the acceptance plan also succeeds with a nine-field payload', {skip: !live, timeout: 200000}, async () => {
  const local = await startLocal();
  const usage = [];
  try {
    const wide = {
      ...deployCollection,
      fields: [...deployCollection.fields, 'verification_state'],
      preview: deployRows.map((row) => ({...row, verification_state: row.status}))
    };
    const plan = await planCapability({input: {task: DEPLOY_TASK, collections: [wide]}, call: liveCall(local, usage)});
    assert.deepEqual(plan.path, ['result', 'dataset', 'records']);
    assert.ok(plan.fields.every((field) => wide.fields.includes(field.source)));
    console.log('live plan (9 fields):', JSON.stringify(plan), JSON.stringify(usage));
  } finally {
    local.child.kill();
  }
});

test('live: three consecutive plans on the reported 3-row, 8-field payload all complete', {skip: !live, timeout: 200000}, async () => {
  const local = await startLocal();
  const usage = [];
  const three = {...deployCollection, preview: deployRows.slice(0, 3)};
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const plan = await planCapability({input: {task: DEPLOY_TASK, collections: [three]}, call: liveCall(local, usage)});
      assert.deepEqual(plan.path, ['result', 'dataset', 'records']);
      assert.equal(plan.key, 'site_id');
      assert.ok(plan.fields.some((field) => field.source === 'status'));
      assert.ok(plan.fields.every((field) => three.fields.includes(field.source)));
      assert.ok(plan.fields.every((field) => readable.test(field.label)));
    }
    console.log('live plan (3 rows x 8 fields, 3 runs):', JSON.stringify(usage));
  } finally {
    local.child.kill();
  }
});

test('live: the acceptance CSV root collection plans with an empty path', {skip: !live, timeout: 200000}, async () => {
  const local = await startLocal();
  const usage = [];
  try {
    const plan = await planCapability({
      input: {
        task: 'Review renewal risk per site',
        collections: [{
          path: [],
          fields: ['site_id', 'site_name', 'renewal_date', 'renewal_amount_usd', 'renewal_owner'],
          preview: [
            {site_id: 'site_a', site_name: 'Alder Creek Outfitters', renewal_date: '2027-01-15', renewal_amount_usd: '48000', renewal_owner: 'Ren Ito'},
            {site_id: 'site_b', site_name: 'Blue Quarry Analytics', renewal_date: '2027-01-20', renewal_amount_usd: '36000', renewal_owner: 'Kai Mercer'},
            {site_id: 'site_c', site_name: 'Copperline Studio', renewal_date: '2027-01-22', renewal_amount_usd: '24000', renewal_owner: 'Sam Okafor'}
          ]
        }]
      },
      call: liveCall(local, usage)
    });
    assert.deepEqual(plan.path, [], 'a CSV from the browser has an empty (root) path');
    assert.equal(plan.key, 'site_id');
    assert.ok(plan.fields.some((field) => field.source === 'renewal_date'));
    assert.ok(plan.fields.every((field) => readable.test(field.label)));
    console.log('live plan (CSV root):', JSON.stringify(plan), JSON.stringify(usage));
  } finally {
    local.child.kill();
  }
});

test('live: the acceptance renewals request retrieves the connector and the taught rule', {skip: !live, timeout: 200000}, async () => {
  const local = await startLocal();
  const usage = [];
  try {
    const result = await selectCapabilities({input: {prompt: renewalPrompt, catalog: acceptanceCatalog}, call: liveCall(local, usage)});
    assert.ok(result.ids.includes('cn_sites'), 'the deployment connector is relevant: ' + JSON.stringify(result.ids));
    assert.ok(result.ids.includes('mem_rule'), 'the taught clearing rule is relevant: ' + JSON.stringify(result.ids));
    assert.ok(!result.ids.includes('cn_leads'), 'the lead connector is irrelevant: ' + JSON.stringify(result.ids));
    assert.ok(!result.ids.includes('skl_leads'), 'the lead skill is irrelevant: ' + JSON.stringify(result.ids));
    assert.equal(new Set(result.ids).size, result.ids.length);
    for (const id of result.ids) assert.ok(acceptanceCatalog.some((entry) => entry.id === id));
    console.log('live select (renewals):', JSON.stringify(result.ids), JSON.stringify(usage));
  } finally {
    local.child.kill();
  }
});

test('live: the acceptance lead request keeps the site connector and rule out', {skip: !live, timeout: 200000}, async () => {
  const local = await startLocal();
  const usage = [];
  try {
    const result = await selectCapabilities({input: {prompt: leadsPrompt, catalog: acceptanceCatalog}, call: liveCall(local, usage)});
    assert.ok(result.ids.includes('cn_leads'), 'the lead connector is relevant: ' + JSON.stringify(result.ids));
    assert.ok(!result.ids.includes('cn_sites'), 'nothing about deployments was asked: ' + JSON.stringify(result.ids));
    assert.ok(!result.ids.includes('skl_renewal'), 'the renewal skill does not fit: ' + JSON.stringify(result.ids));
    assert.ok(!result.ids.includes('mem_rule'), 'the deployment rule does not fit: ' + JSON.stringify(result.ids));
    console.log('live select (leads):', JSON.stringify(result.ids), JSON.stringify(usage));
  } finally {
    local.child.kill();
  }
});
