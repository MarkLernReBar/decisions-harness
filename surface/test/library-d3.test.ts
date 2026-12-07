// P4-D batch D3: the six investigate and screen library jobs, end to end on the tenant.
//
// Each engine is checked against the scenario's hand-written truth (the ledger's dispositions,
// the first divergence and its step), then the whole job runs through runJob with the operator
// playing only the requests the job's own words authorize. A job must end done with every
// criterion met, checkStream must be clean and classifyRun decision-led, no gate may be answered,
// and the fields code established must carry the facts the truth names.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {InvestigateTrace, StageConfig, StageConfigs} from '../src/contracts/stage-config.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {JobLibrary, libraryProgram} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {screenExceptions, screenFieldValue, screenRows, type ScreenStageResult} from '../server/engines/screen.ts';
import {runTrace, traceFieldGap, traceFieldValue, type TraceResult} from '../server/engines/investigate.ts';
import type {Receipt} from '../src/contracts/stream.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import {settleStage, type StageState} from '../server/criteria.ts';
import {RERANKER_MODEL, type DecisionModel} from '../server/decisions.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);

const JOBS = ['M03', 'T15', 'E11', 'M05', 'M11', 'T07'] as const;
const INVESTIGATE = ['M03', 'T15', 'E11', 'M05', 'M11'] as const;
const SCREEN = ['T07'] as const;

const scenarioOf = (jobId: string) => tenant.scenarios.find((scenario) => scenario.jobId === jobId)!;
const materialOf = (jobId: string) => scenarioOf(jobId).material.map((item) => ({id: item.id, title: item.title, text: item.text}));
const configsOf = (jobId: string) => configs[jobId]!;
const stageWithScreen = (jobId: string) => Object.entries(configsOf(jobId)).find(([, config]) => config.screen)!;
const stageWithTrace = (jobId: string) => Object.entries(configsOf(jobId)).find(([, config]) => config.investigate)!;

// A decision model. D3's jobs settle identity by code (a domain key), so the model is only ever
// asked to rule a near name out; none of these scenarios place one.
const model: DecisionModel = {probability: async () => ({probability: 0.99, model: RERANKER_MODEL}), rank: async () => []};

// The facts the scenario's records establish, read off the records by hand. Each is a phrase the
// value code writes must carry; the full sentence is the engine's to phrase.
const FIELD_FACTS: Record<string, {subject: string; facts: Record<string, string>}> = {
  T15: {
    subject: 'the observation',
    facts: {
      'the screen the rep uses': 'outreach',
      'the assumption the observation confirmed or overturned': 'Overturned',
    },
  },
  E11: {
    subject: 'the readout',
    // Updated by hand when the values changed: the comparison is the readout's own figures with
    // the bounce record, and the removal is what the readout should state instead.
    facts: {
      'the invalid reply-rate comparison': 'the readout counts 412 bounced',
      'its removal': 'its stated denominator is the 3100 sent',
    },
  },
  M05: {
    subject: 'the acceptance review',
    facts: {
      'recorded compliance': 'Recorded compliance:',
      'leads actually worked': 'No call, email or meeting followed the acceptance',
    },
  },
  T07: {
    subject: 'each recurring or consequential exception',
    facts: {
      person: 'Priya Natarajan',
      'next action': 'APAC coverage owner',
    },
  },
};

// What a field's value must not carry (L3): a phrase test passes on any value that contains the
// phrase, so each field also names what a wrong value would say.
const FIELD_ABSENT: Record<string, Record<string, RegExp>> = {
  T15: {
    'the assumption the observation confirmed or overturned': /the record shows the rep used outreach instead/,
    // The rep used the sequencer; a value naming the CRM would be the screen the process assumed.
    'the screen the rep uses': /salesforce/i,
  },
  E11: {
    'its removal': /over the 2688 delivered, not the/,
    // The comparison is over the sent; a value that calls the delivered its denominator is wrong.
    'the invalid reply-rate comparison': /denominator is the (2688|delivered)|figures do not reconcile/,
  },
  M05: {
    'leads actually worked': /Reopened the lead|Reviewed the batch|The Accept step was cleared|The work after the acceptance/,
    // The acceptance is the click; the batch note, the page view and the review are not it.
    'recorded compliance': /cleared for 63 leads|Reopened the lead|Reviewed the batch/,
  },
};

describe('the D3 investigate jobs find the divergence the hand-written truth names', () => {
  for (const jobId of INVESTIGATE) {
    test(jobId + ' marks the planted divergence and the step it left unmet', () => {
      const scenario = scenarioOf(jobId);
      const truth = scenario.groundTruth;
      assert.equal(truth.shape, 'investigate');
      if (truth.shape !== 'investigate') return;
      const result = runTrace({trace: stageWithTrace(jobId)[1].investigate!, material: materialOf(jobId), request: scenario.request, tenant: source, tenantId: PHASE1_TENANT});
      const wanted = truth.timeline.find((step) => step.eventId === truth.firstDivergence.eventId)!;
      assert.ok(result.divergence, jobId + ' marks a divergence');
      assert.equal(result.divergence!.eventId, wanted.sourceRecordId, jobId + ' divergence record');
      assert.equal(result.divergence!.step, truth.firstDivergence.step, jobId + ' unmet step');
      assert.ok(result.cause, jobId + ' decides a cause from the records');
      // Every record the hand-written truth rests the cause on, not any one of them (L3).
      for (const recordId of truth.causeRecordIds) assert.ok(result.cause!.recordIds.includes(recordId), jobId + ' cause cites the planted record ' + recordId + ': ' + result.cause!.recordIds.join(', '));
    });
  }
});

// A ledger the test builds by hand, so the unowned-row count is exactly what the test states.
const ledgerOf = (rows: {checks: string[]; decidingRecordIds: string[]}[]): ScreenStageResult => ({
  materialId: 'test-material', total: rows.length, fields: [], outcomes: [], tally: [],
  rows: rows.map((row, index) => ({
    index, key: 'row-' + index, cells: [], sources: [], disposition: 'escalate', reason: 'test',
    receipts: [], by: {kind: 'code'}, checks: row.checks as never, decidingRecordIds: row.decidingRecordIds, identity: 'settled',
  })),
});

describe('a value cites every receipt the event carries, or is not established', () => {
  test('two receipts are both cited, and none means the field cannot be established', () => {
    const scenario = scenarioOf('T15');
    const trace = runTrace({trace: stageWithTrace('T15')[1].investigate!, material: materialOf('T15'), request: scenario.request, tenant: source, tenantId: PHASE1_TENANT});
    const withReceipts = (receipts: Receipt[]): TraceResult => ({
      ...trace,
      events: trace.events.map((entry) => (entry.eventId === trace.divergence!.eventId ? {...entry, receipts} : entry)),
    });
    assert.equal(traceFieldValue('divergence-screen', withReceipts([])), null, 'an event with no receipt establishes nothing');
    const two = traceFieldValue('divergence-screen', withReceipts([{sourceId: 'a', recordId: 'a'}, {sourceId: 'b', recordId: 'b'}]));
    assert.ok(two);
    assert.deepEqual(two!.receipts.map((receipt) => receipt.recordId), ['a', 'b'], 'every receipt the event carries is cited');
  });
});

describe('the source is taken from the records, not from the engine', () => {
  test('the screen the rep used is the source the event carries', () => {
    const scenario = scenarioOf('T15');
    const trace = runTrace({trace: stageWithTrace('T15')[1].investigate!, material: materialOf('T15'), request: scenario.request, tenant: source, tenantId: PHASE1_TENANT});
    const found = traceFieldValue('divergence-screen', trace);
    assert.ok(found);
    assert.match(found!.value, /\boutreach\b/, 'the source as recorded: ' + found!.value);
    assert.doesNotMatch(found!.value, /Outreach/, 'no engine-side display name');
  });
});

describe('no clause the records do not support', () => {
  test('the invalid comparison states what the readout and the bounce record show', () => {
    const scenario = scenarioOf('E11');
    const material = materialOf('E11');
    const trace = runTrace({trace: stageWithTrace('E11')[1].investigate!, material, request: scenario.request, tenant: source, tenantId: PHASE1_TENANT});
    const bounce = trace.events.find((entry) => entry.step === 'bounced')!;
    const found = traceFieldValue('invalid-comparison', trace, undefined, material, 'readout');
    assert.ok(found, 'the readout and the bounce record establish the comparison');
    assert.match(found!.value, /3100/, 'the denominator the readout states');
    assert.match(found!.value, /412/, 'the bounced count the readout states');
    assert.match(found!.value, /dana@ravensmeretooling\.example/, 'the address the bounce record names');
    assert.doesNotMatch(found!.value, /is not a reply the rate can use/, 'no reasoning the records do not state');
    assert.ok(found!.receipts.some((receipt) => receipt.recordId === 'E11-material-readout'), 'the readout is a receipt');
    assert.ok(found!.receipts.some((receipt) => receipt.recordId === bounce.eventId), 'the bounce record is a receipt');
  });

  test('the escalation action claims no recurrence the records do not state', async () => {
    const result = await screenRows({policy: stageWithScreen('T07')[1].screen!, material: materialOf('T07'), tenant: source, tenantId: PHASE1_TENANT, model});
    const reading = screenExceptions(result, configsOf('T07').s2!.exceptions!, source, PHASE1_TENANT, []);
    const unowned = reading.entries.find((entry) => entry.row.checks.includes('owner-unowned'))!;
    assert.doesNotMatch(unowned.action.value, /recurs on every import/, 'no recurrence no record states: ' + unowned.action.value);
    assert.match(unowned.action.value, /APAC coverage owner/, 'the rule the row names');
    assert.equal(unowned.recurrence, null, 'no material, so no recurrence is cited');
    assert.equal(reading.recurrenceNotStated, true);
  });
});

describe('the unowned check cites the one rule that assigns the account', () => {
  test('two active region-owner rules over the same unowned account stop the screen', async () => {
    // A second APAC region-owner rule with no condition of its own covers Cedarline Works too, so
    // the screen cannot say which rule assigns it; before the fix it cited the first one.
    const twice = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const apac = twice.routingRules.find((rule) => rule.name === 'APAC coverage owner')!;
    twice.routingRules.push({...apac, id: 'rule-apac-second', name: 'APAC partner coverage'});
    await assert.rejects(
      screenRows({policy: stageWithScreen('T07')[1].screen!, material: materialOf('T07'), tenant: createTenantSource(twice), tenantId: PHASE1_TENANT, model}),
      /Cedarline Works falls under 2 region-owner routing rules \("APAC coverage owner", "APAC partner coverage"\)/,
    );
  });

  test('a rule whose stated values do not hold on the account does not assign it', async () => {
    // The same second rule, limited by its values to another parent, leaves the one rule standing.
    const scoped = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const apac = scoped.routingRules.find((rule) => rule.name === 'APAC coverage owner')!;
    scoped.routingRules.push({...apac, id: 'rule-apac-scoped', name: 'APAC plants of another parent', match: [{field: 'parentId', value: 'acct-not-this-parent'}]});
    const result = await screenRows({policy: stageWithScreen('T07')[1].screen!, material: materialOf('T07'), tenant: createTenantSource(scoped), tenantId: PHASE1_TENANT, model});
    const row = result.rows.find((candidate) => candidate.checks.includes('owner-unowned'))!;
    assert.match(row.reason, /APAC coverage owner/);
  });
});

describe('a screen-exceptions fill reads exactly one screen', () => {
  test('two screens in the session establish nothing, so the operator is asked', async () => {
    const job = library.find((entry) => entry.jobId === 'T07')!;
    const program = libraryProgram(job);
    const session = new JobSession('job-t07-screens', 'cap-d3', {
      tenant: source, tenantId: PHASE1_TENANT, library, configs, model,
      stream: async function* () {}, now: () => 0,
    });
    session.write({op: 'job.framed', frame: {jobId: 'job-t07-screens', tenantId: PHASE1_TENANT, trigger: 'alert', request: 'Work the exception queue.', material: [], libraryJob: 'T07', doneWhen: program.criteria}, by: {kind: 'code'}});
    session.write({op: 'program.set', program: {programId: 'program-t07', source: 'library', libraryJob: 'T07', stages: program.stages}, reason: 'test', by: {kind: 'code'}});
    // Two ledgers ran, and the first one holds an unowned row: a positional read would use it.
    const rule = source.routingRules(PHASE1_TENANT).find((candidate) => candidate.name === 'APAC coverage owner')!;
    session.screens.set('T07.s1', ledgerOf([{checks: ['owner-unowned'], decidingRecordIds: [rule.id]}]));
    session.screens.set('T07.s9', ledgerOf([]));
    const state: StageState = {criteria: program.criteria, results: new Map(), session};
    const settling = settleStage(session, {stageId: 'T07.s2', checks: ['T07.c2'], shape: 'screen'}, configs.T07!.s2!, state);
    const asked = session.ops.find((op) => op.op === 'input.requested');
    assert.ok(asked && asked.op === 'input.requested' && asked.kind === 'fields', 'the operator is asked when two screens ran');
    assert.ok(!session.ops.some((op) => op.op === 'fields.recorded'), 'nothing is recorded from a screen the config did not name');
    session.answer({kind: 'fields', requestId: asked.requestId, values: (asked.fields ?? []).map((field) => ({field, value: 'Given in the test.'}))});
    await settling;
  });
});

describe('the exceptions read every consequential row, never the first of several', () => {
  test('two unowned rows under different rules each get their own rule\'s owner', () => {
    const rules = source.routingRules(PHASE1_TENANT).filter((rule) => rule.assigns.kind === 'region-owner');
    const first = rules[0];
    const second = rules[1];
    assert.ok(first && second, 'the tenant has two regional-owner rules');
    const both = ledgerOf([
      {checks: ['owner-unowned'], decidingRecordIds: [first.id]},
      {checks: ['owner-unowned'], decidingRecordIds: [second.id]},
    ]);
    const reading = screenExceptions(both, configsOf('T07').s2!.exceptions!, source, PHASE1_TENANT, []);
    assert.deepEqual(reading.entries.map((entry) => entry.person?.name), [source.userById(PHASE1_TENANT, first.ownerUserId)!.name, source.userById(PHASE1_TENANT, second.ownerUserId)!.name]);
  });
});

describe('L1: the recurrence follows the check the rule names, not the disposition alone', () => {
  test('a row with the recurring disposition from another check is not credited with the recurrence', () => {
    const rule = configsOf('T07').s2!.exceptions!;
    const note = [{id: 'T07-material-note', title: 'Standing check note', text: 'The unowned ones come back every morning.'}];
    const rules = source.routingRules(PHASE1_TENANT).filter((entry) => entry.assigns.kind === 'region-owner');
    const own = ledgerOf([{checks: ['owner-unowned'], decidingRecordIds: [rules[0]!.id]}]);
    const other = ledgerOf([{checks: ['owner-departed'], decidingRecordIds: [rules[0]!.id]}]);
    assert.ok(screenExceptions(own, rule, source, PHASE1_TENANT, note).entries[0]!.recurrence, 'the named check recurs');
    // Same disposition (escalate), a different check: no recurrence.
    assert.equal(screenExceptions(other, rule, source, PHASE1_TENANT, note).entries[0]!.recurrence, null);
  });
});

describe('the E11 removal is worked from the readout, not a canned sentence', () => {
  test('a readout the records hold gives the correction; without one the field cannot be established', () => {
    const scenario = scenarioOf('E11');
    const material = materialOf('E11');
    const trace = runTrace({trace: stageWithTrace('E11')[1].investigate!, material, request: scenario.request, tenant: source, tenantId: PHASE1_TENANT});
    const found = traceFieldValue('comparison-removal', trace, undefined, material, 'readout');
    assert.ok(found, 'the readout establishes the correction');
    assert.match(found!.value, /Remove the comparison/, 'the removal is the comparison\'s removal: ' + found!.value);
    assert.match(found!.value, /its stated denominator is the 3100 sent/, 'the removal names the denominator the readout states');
    assert.doesNotMatch(found!.value, /reply rate over the 2688 delivered/, 'no replacement the criterion does not ask for');
    assert.doesNotMatch(found!.value, /removed from the readout/, 'never the old canned sentence');
    assert.ok(found!.receipts.some((receipt) => receipt.recordId === 'E11-material-readout'), 'the readout is a receipt');
    // No readout material, and a role no material carries: nothing is established.
    assert.equal(traceFieldValue('comparison-removal', trace, undefined, material, 'a-role-no-material-carries'), null);
    assert.equal(traceFieldValue('comparison-removal', trace, undefined, undefined, 'readout'), null);
  });
});

describe('the D3 screen job gives every row the disposition the hand-written truth states', () => {
  for (const jobId of SCREEN) {
    test(jobId + ' dispositions every exception and reconciles its ledger', async () => {
      const scenario = scenarioOf(jobId);
      const truth = scenario.groundTruth;
      assert.equal(truth.shape, 'screen');
      if (truth.shape !== 'screen') return;
      const result = await screenRows({policy: stageWithScreen(jobId)[1].screen!, material: materialOf(jobId), tenant: source, tenantId: PHASE1_TENANT, model});
      assert.equal(result.rows.length, truth.candidates.length, jobId + ' resolves every row');
      truth.candidates.forEach((candidate, index) => {
        assert.ok(result.rows[index]!.key.startsWith(candidate.subject), jobId + ' row ' + index + ' is ' + result.rows[index]!.key);
        assert.equal(result.rows[index]!.disposition, candidate.disposition, jobId + ' ' + candidate.subject);
      });
      assert.equal(result.tally.reduce((total, entry) => total + entry.count, 0), result.total, jobId + ' reconciles');
      assert.ok(result.rows.every((row) => row.reason.trim().length > 0 && row.receipts.length > 0), jobId + ' leaves every row reasoned and receipted');
    });
  }
});

describe('the D3 jobs end to end', () => {
  for (const jobId of JOBS) {
    test(jobId + ' runs done, decision-led, with every criterion met and the hand-written facts recorded', async () => {
      const scenario = scenarioOf(jobId);
      const job = library.find((entry) => entry.jobId === jobId)!;
      const session = new JobSession('job-' + jobId.toLowerCase() + '-d3-test', 'cap-d3', {
        tenant: source, tenantId: PHASE1_TENANT, library, configs, model,
        stream: async function* () {}, now: () => 0,
      });
      // The operator's own criteria, from the library: only the attestations these jobs ask for.
      const attest = new Set(job.criteria.filter((criterion) => criterion.check.kind === 'operator-attests').map((criterion) => jobId + '.' + criterion.id));
      const asked: string[] = [];
      const errors: unknown[] = [];
      session.onOp((op) => {
        if (op.op !== 'input.requested') return;
        asked.push(op.criterionId);
        queueMicrotask(() => {
          try {
            if (op.kind === 'attest') {
              assert.ok(attest.has(op.criterionId), jobId + ' asked for an attestation its own words do not name: ' + op.criterionId);
              session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the D3 test.'} as never);
            } else if (op.kind === 'fields') {
              throw new Error(jobId + ' asked the operator for ' + (op.fields ?? []).join(', ') + ', which code establishes from the records.');
            } else {
              throw new Error(jobId + ' asked for a ' + op.kind + ' request.');
            }
          } catch (error) { errors.push(error); }
        });
      });
      const result = await runJob(session, {request: scenario.request, material: materialOf(jobId), libraryJob: jobId}, {job, match: null, nearest: [], refused: false});
      assert.deepEqual(errors, [], jobId + ' the operator answered every request');
      assert.equal(result.outcome, 'done', jobId + ' ends done: ' + String(result.reason));
      const ended = session.ops.at(-1)!;
      assert.ok(ended.op === 'job.ended' && ended.criteria.every((criterion) => criterion.met), jobId + ' every criterion is met');
      assert.deepEqual(checkStream(session.ops, {library, stageConfigs: configs}), [], jobId + ' stream is clean');
      assert.equal(classifyRun(session.ops, {library, stageConfigs: configs}).run, 'decision-led', jobId + ' is decision-led');
      assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), jobId + ' asks for no gate');
      // The fields code established carry the hand-written facts.
      const facts = FIELD_FACTS[jobId];
      if (facts) {
        const recorded = session.recorded.filter((entry) => entry.subject === facts.subject);
        for (const [field, phrase] of Object.entries(facts.facts)) {
          const value = recorded.find((entry) => entry.field === field);
          assert.ok(value, jobId + ' records ' + field + ' for ' + facts.subject);
          assert.match(value!.value, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), jobId + ' ' + field + ' carries "' + phrase + '": ' + value!.value);
          assert.equal(value!.byOperator, false, jobId + ' ' + field + ' is established by code, not the operator');
          const absent = FIELD_ABSENT[jobId]?.[field];
          if (absent) assert.doesNotMatch(value!.value, absent, jobId + ' ' + field + ' states what the records do not support: ' + value!.value);
        }
      }
    });
  }
});

// ---------------------------------------------------------------------------------------------
// The review's findings on the trace engine (H1-H3, M1-M3, L1-L3). Each test reproduces the
// reviewer's probe on a clone of the tenant, so it fails on the code before the fix.

const cloneTenant = () => structuredClone(tenant);
const sourceOf = (value: typeof tenant) => createTenantSource(value);
const traceOn = (jobId: string, value: typeof tenant = tenant, material = materialOf(jobId)) =>
  runTrace({trace: stageWithTrace(jobId)[1].investigate!, material, request: scenarioOf(jobId).request, tenant: sourceOf(value), tenantId: PHASE1_TENANT});
const investigateTruthOf = (jobId: string) => {
  const truth = scenarioOf(jobId).groundTruth;
  assert.equal(truth.shape, 'investigate');
  if (truth.shape !== 'investigate') throw new Error('not an investigate truth');
  return truth;
};
const timelineRecord = (jobId: string, eventId: string): string => investigateTruthOf(jobId).timeline.find((step) => step.eventId === eventId)!.sourceRecordId;
const leadOf = (value: typeof tenant, company: string) => value.leads.find((lead) => lead.company === company)!;

describe('H3: the walk stops when the path is complete and marks a path that stops short', () => {
  test('M03 with an owner assigned instead of the requeue ends the path cleanly: no divergence, no cause', () => {
    const t = cloneTenant();
    const lead = leadOf(t, 'Halbrook Fabrication');
    const requeue = t.fieldHistory.find((entry) => entry.recordId === lead.id && entry.newValue === 'overflow')!;
    Object.assign(requeue, {field: 'ownerId', oldValue: null, newValue: t.users[0]!.id, changedBy: {kind: 'user', userId: t.users[0]!.id}});
    const result = traceOn('M03', t);
    assert.deepEqual(result.events.map((event) => event.step), ['raised', 'queued', 'assigned', 'worked', 'logged']);
    assert.equal(result.divergence, null, 'all four expected steps were met in order; the later note is not a divergence');
    assert.equal(result.cause, null);
  });

  test('T15 with the email after the stage update ends the path cleanly', () => {
    const t = cloneTenant();
    const account = t.accounts.find((entry) => entry.name === 'Pellham Instruments')!;
    const email = t.activities.find((entry) => entry.aboutId === account.id && entry.type === 'email')!;
    email.when = '2026-12-30T12:00:00.000Z';
    const result = traceOn('T15', t);
    assert.deepEqual(result.events.map((event) => event.step).slice(0, 3), ['opened', 'logged', 'updated']);
    assert.equal(result.divergence, null, 'a trailing event is never its own expected step');
  });

  test('M03 whose lead stops at the queue marks the last event read with the step expected next', () => {
    const t = cloneTenant();
    const lead = leadOf(t, 'Halbrook Fabrication');
    t.fieldHistory = t.fieldHistory.filter((entry) => !(entry.recordId === lead.id && entry.newValue === 'overflow'));
    t.activities = t.activities.filter((entry) => !(entry.aboutId === lead.id && (entry.type === 'email' || entry.type === 'note')));
    // The queue change is the import's, so the last event names no rule (the tenant holds two rules
    // called "Inbound to North America", which L2 stops on).
    t.fieldHistory.find((entry) => entry.recordId === lead.id && entry.field === 'queue')!.changedBy = {kind: 'integration', name: 'import'};
    const result = traceOn('M03', t);
    assert.deepEqual(result.events.map((event) => event.step), ['raised', 'queued']);
    const last = result.events.at(-1)!;
    assert.ok(result.divergence, 'a path that stops short is a finding, not no finding');
    assert.equal(result.divergence!.eventId, last.eventId, 'the divergence is the last event read');
    assert.equal(result.divergence!.step, 'assigned', 'the step expected next');
    assert.match(result.divergence!.whyFirst, /no event of "assigned" follows this event/);
    assert.ok(result.cause, 'the stalled path has a cause');
    assert.deepEqual(result.cause!.recordIds.filter((id) => id === last.eventId), [last.eventId], 'the cause cites the last event');
    assert.match(result.cause!.text, /nothing of the expected step "assigned"/);
    assert.doesNotMatch(result.cause!.text, /never happened/, 'the records end here; the step is not claimed to be absent from them');
    assert.doesNotMatch(result.cause!.text, /left the path/, 'the records ended; nothing left the path: ' + result.cause!.text);
  });

  test('E05 still marks its source page: the config names the step that leaves a complete path', () => {
    const result = traceOn('E05');
    const staged = scenarioOf('E05').groundTruth;
    assert.equal(staged.shape, 'staged');
    if (staged.shape !== 'staged') return;
    const truth = staged.stages[0]!.truth;
    assert.ok(truth && truth.shape === 'investigate');
    if (!truth || truth.shape !== 'investigate') return;
    assert.ok(result.divergence);
    assert.equal(result.divergence!.eventId, truth.firstDivergence.eventId);
    assert.equal(result.divergence!.step, 'source-page');
    assert.equal(result.divergence!.kind, 'off-path');
    assert.match(result.divergence!.whyFirst, /"source-page" is a step that leaves it/);
    assert.doesNotMatch(result.cause!.text, /never happened/, 'the source page happened; it is the event itself');
    assert.doesNotMatch(result.cause!.text + ' ' + result.divergence!.whyFirst, /configuration|marks/, 'plain words, no config vocabulary: ' + result.cause!.text);
    assert.match(result.cause!.text, /The path was already complete before this event; a "source-page" .* after it is off the path\./);
  });

  test('a step the config names as leaving the path must be a step it places, and not an expected one', () => {
    const trace = stageWithTrace('E05')[1].investigate!;
    assert.ok(InvestigateTrace.safeParse({...trace, offPath: ['source-page']}).success);
    assert.ok(!InvestigateTrace.safeParse({...trace, offPath: ['no-such-step']}).success, 'an unplaced step');
    assert.ok(!InvestigateTrace.safeParse({...trace, offPath: ['filing']}).success, 'an expected step');
  });
});

describe('H2: "never happened" only when no later event has the step', () => {
  test('T15: the Salesforce note came after the email, so the cause says it happened later and cites both records', () => {
    const result = traceOn('T15');
    const emailed = timelineRecord('T15', 'T15-e2');
    const logged = timelineRecord('T15', 'T15-e3');
    assert.equal(result.divergence!.eventId, emailed);
    assert.match(result.cause!.text, new RegExp('happened later, at ' + logged + ', after ' + emailed));
    assert.doesNotMatch(result.cause!.text, /never happened/);
    assert.ok(result.cause!.recordIds.includes(emailed) && result.cause!.recordIds.includes(logged), 'both records are cited: ' + result.cause!.recordIds.join(', '));
  });

  test('M11: the registration came after the rep contact, so the cause says it happened later and cites both records', () => {
    const result = traceOn('M11');
    const contacted = timelineRecord('M11', 'M11-e2');
    const registered = timelineRecord('M11', 'M11-e3');
    assert.equal(result.divergence!.eventId, contacted);
    assert.match(result.cause!.text, new RegExp('happened later, at ' + registered + ', after ' + contacted));
    assert.doesNotMatch(result.cause!.text, /never happened/);
    assert.ok(result.cause!.recordIds.includes(contacted) && result.cause!.recordIds.includes(registered));
  });

  test('M03: no assignment follows the requeue, so the cause still says it never happened', () => {
    const result = traceOn('M03');
    assert.match(result.cause!.text, /The expected step "assigned" .* never happened/);
    assert.doesNotMatch(result.cause!.text, /happened later/);
  });
});

describe('H1: M05 "leads actually worked" counts only work', () => {
  const value = (t = tenant, material = materialOf('M05')) => traceFieldValue('leads-actually-worked', traceOn('M05', t, material), 'accepted', material, 'acceptance', {step: 'worked', report: {total: 'Leads accepted', worked: 'Leads with a call, email or meeting'}});

  test('with no call, email or meeting after the acceptance, no note, page view or review is listed as work', () => {
    const result = traceOn('M05');
    const found = value();
    assert.ok(found);
    assert.match(found!.value, /^No call, email or meeting followed the acceptance/);
    const accepted = result.events.find((event) => event.step === 'accepted')!;
    for (const event of result.events.filter((entry) => entry.step !== 'worked' && Date.parse(entry.when) > Date.parse(accepted.when))) {
      assert.ok(!found!.value.includes(event.text), 'a record that is not work is not listed as work: ' + event.text);
    }
    const ids = found!.receipts.map((receipt) => receipt.recordId);
    assert.ok(ids.includes(accepted.eventId), 'the acceptance is cited');
    assert.ok(ids.includes(result.events.at(-1)!.eventId), 'the last event read is cited');
  });

  test('the acceptance report states how many leads were worked, and the report is the receipt', () => {
    const found = value();
    assert.match(found!.value, /5 of 63 leads/, found!.value);
    assert.match(found!.value, /acceptance of Tarnbrook Fabrication \(/, 'the lead is named in its own sentence: ' + found!.value);
    assert.match(found!.value, /\. For the whole batch, the Accept-step acceptance report states 5 of 63 leads worked/, 'the batch figure is its own sentence: ' + found!.value);
    assert.ok(found!.receipts.some((receipt) => receipt.recordId === 'M05-material-acceptance'));
  });

  test('a real email after the acceptance is listed as work and the notes around it are not', () => {
    const t = cloneTenant();
    const lead = leadOf(t, 'Tarnbrook Fabrication');
    const template = t.activities.find((entry) => entry.aboutId === lead.id && entry.type === 'note')!;
    t.activities.push({...template, id: 'act-test-worked', type: 'email', system: 'outreach', when: '2026-11-05T09:30:00.000Z', detail: 'Emailed the capacity quote to the lead.'});
    const result = traceOn('M05', t);
    const found = traceFieldValue('leads-actually-worked', result, 'accepted', materialOf('M05'), 'acceptance', {step: 'worked', report: {total: 'Leads accepted', worked: 'Leads with a call, email or meeting'}});
    assert.ok(found);
    assert.match(found!.value, /Emailed the capacity quote to the lead\./);
    assert.doesNotMatch(found!.value, /Reopened the lead|Reviewed the batch|The Accept step was cleared/);
    assert.ok(found!.receipts.some((receipt) => receipt.recordId === 'act-test-worked'));
  });

  test('a finding with no worked step named establishes nothing', () => {
    assert.equal(traceFieldValue('leads-actually-worked', traceOn('M05'), 'accepted', materialOf('M05'), 'acceptance'), null);
  });
});

describe('M1: T15 "confirmed or overturned" is computed from the observed order', () => {
  const assumption = (t = tenant) => traceFieldValue('divergence-assumption', traceOn('T15', t), 'accepted');

  test('the recorded order is compared with the process: the log came before the stage update, the email came between the open and the log', () => {
    const emailed = timelineRecord('T15', 'T15-e2');
    const logged = timelineRecord('T15', 'T15-e3');
    const found = assumption();
    assert.ok(found);
    assert.match(found!.value, /^Overturned/);
    assert.match(found!.value, new RegExp('"logged" \\(' + logged + '\\) came before "updated"'), 'what held: ' + found!.value);
    assert.match(found!.value, new RegExp('"emailed" from outreach \\(' + emailed + '\\) came between "opened"'), 'what differed: ' + found!.value);
    assert.ok(found!.receipts.some((receipt) => receipt.recordId === emailed) && found!.receipts.some((receipt) => receipt.recordId === logged));
  });

  test('a rep who follows the process in its stated order is Confirmed', () => {
    const t = cloneTenant();
    const account = t.accounts.find((entry) => entry.name === 'Pellham Instruments')!;
    const email = t.activities.find((entry) => entry.aboutId === account.id && entry.type === 'email')!;
    email.when = '2026-12-30T12:00:00.000Z';
    const result = traceOn('T15', t);
    const found = traceFieldValue('divergence-assumption', result);
    assert.ok(found, 'a confirmation can be established');
    assert.match(found!.value, /^Confirmed/);
    for (const step of ['opened', 'logged', 'updated']) assert.match(found!.value, new RegExp('"' + step + '"'));
    assert.doesNotMatch(found!.value, /Overturned/);
  });

  test('a stage update before the log overturns the process, and the value says which pair is reversed', () => {
    const t = cloneTenant();
    const account = t.accounts.find((entry) => entry.name === 'Pellham Instruments')!;
    const note = t.activities.find((entry) => entry.aboutId === account.id && entry.type === 'note')!;
    note.when = '2026-12-30T12:00:00.000Z';
    const found = traceFieldValue('divergence-assumption', traceOn('T15', t));
    assert.ok(found);
    assert.match(found!.value, /^Overturned/);
    assert.match(found!.value, /"logged" .* came after "updated"/, found!.value);
  });
});

describe('M2: E11 states the comparison is invalid only when the readout shows it', () => {
  const readoutWith = (comparison: string, figures = 'sent: 3100\ndelivered: 2688\nbounced: 412\nreplies: 4\n') =>
    materialOf('E11').map((item) => (item.id === 'E11-material-readout' ? {...item, text: figures + 'comparison: ' + comparison + '\n'} : item));
  const both = (material: ReturnType<typeof readoutWith>) => {
    const trace = traceOn('E11', tenant, material);
    return [traceFieldValue('invalid-comparison', trace, undefined, material, 'readout'), traceFieldValue('comparison-removal', trace, undefined, material, 'readout')] as const;
  };

  test('a comparison over the sent is invalid and its removal is stated on that denominator', () => {
    const [invalid, removal] = both(readoutWith('4 / 3100 = 0.13%, against 1.1% for the September play'));
    assert.match(invalid!.value, /denominator is the 3100 sent/);
    assert.match(removal!.value, /^Remove the comparison "4 \/ 3100 = 0\.13%, against 1\.1% for the September play" from the readout/);
    assert.match(removal!.value, /its stated denominator is the 3100 sent/);
  });

  test('a comparison already over the delivered is not called invalid: the operator is asked', () => {
    const [invalid, removal] = both(readoutWith('4 / 2688 = 0.15%, against 1.1% for the September play'));
    assert.equal(invalid, null);
    assert.equal(removal, null);
  });

  test('a readout whose figures do not reconcile but whose comparison is over the delivered is a question, not a verdict', () => {
    const material = readoutWith('4 / 1000 = 0.40%, against 1.1% for the September play', 'sent: 3100\ndelivered: 1000\nbounced: 5\nreplies: 4\n');
    const [invalid, removal] = both(material);
    assert.equal(invalid, null, 'a figure mismatch does not show the comparison is wrong');
    assert.equal(removal, null);
    const trace = traceOn('E11', tenant, material);
    for (const finding of ['invalid-comparison', 'comparison-removal'] as const) {
      const question = traceFieldGap(finding, trace, undefined, material, 'readout');
      assert.match(question ?? '', /3100 sent less 5 bounced is 3095, not the 1000 delivered/, 'the question states the mismatch: ' + question);
    }
  });

  test('a comparison over the sent is invalid whether or not the figures reconcile', () => {
    const [invalid] = both(readoutWith('4 / 3100 = 0.13%, against 1.1% for the September play', 'sent: 3100\ndelivered: 1000\nbounced: 5\nreplies: 4\n'));
    assert.match(invalid!.value, /denominator is the 3100 sent/);
    assert.doesNotMatch(invalid!.value, /do not reconcile/, 'the verdict rests on the denominator alone');
  });

  test('a readout with no comparison line establishes nothing', () => {
    const material = materialOf('E11').map((item) => (item.id === 'E11-material-readout' ? {...item, text: 'sent: 3100\ndelivered: 2688\nbounced: 412\n'} : item));
    const trace = traceOn('E11', tenant, material);
    assert.equal(traceFieldValue('invalid-comparison', trace, undefined, material, 'readout'), null);
    assert.equal(traceFieldValue('comparison-removal', trace, undefined, material, 'readout'), null);
  });
});

describe('M3: a subject is the one record that matches, never the first of several', () => {
  test('a second lead with the same company stops the trace with the count, wherever it sits', () => {
    for (const where of ['before', 'after'] as const) {
      const t = cloneTenant();
      const lead = leadOf(t, 'Halbrook Fabrication');
      const duplicate = {...lead, id: 'lead-test-duplicate'};
      t.leads = where === 'before' ? [duplicate, ...t.leads] : [...t.leads, duplicate];
      assert.throws(() => traceOn('M03', t), /The lead "Halbrook Fabrication" matches 2 leads; exactly one must\./, where);
    }
  });

  test('a second account with the same name stops the trace with the count', () => {
    const t = cloneTenant();
    const account = t.accounts.find((entry) => entry.name === 'Pellham Instruments')!;
    t.accounts.push({...account, id: 'acct-test-duplicate'});
    assert.throws(() => traceOn('T15', t), /The account "Pellham Instruments" matches 2 accounts; exactly one must\./);
  });
});

describe('L1: E11 cites the bounce beside the cause', () => {
  test('the cause cites the send, the bounce and no other record', () => {
    const result = traceOn('E11');
    const sent = timelineRecord('E11', 'E11-e3');
    const bounced = timelineRecord('E11', 'E11-e4');
    assert.ok(result.cause!.recordIds.includes(sent) && result.cause!.recordIds.includes(bounced), result.cause!.recordIds.join(', '));
    assert.equal(result.cause!.receipts.filter((receipt) => receipt.recordId === bounced).length, 1, 'the bounce is cited once');
  });
});

describe('L2: a rule is found by one name, or the trace stops', () => {
  test('two rules share a name and only one has stated values that hold on the changed record: that rule is cited', () => {
    // T01's plant was routed by "Plant routing by billing location"; T05 holds a second rule of that
    // name limited to another parent, so it cannot have made this change.
    const same = tenant.routingRules.filter((rule) => rule.name === 'Plant routing by billing location');
    assert.equal(same.length, 2, 'the tenant holds two rules of that name');
    const unlimited = same.find((rule) => rule.match === undefined)!;
    const result = traceOn('T01');
    assert.equal(result.ruleId, unlimited.id);
    assert.ok(result.cause!.recordIds.includes(unlimited.id));
    assert.ok(!result.cause!.recordIds.includes(same.find((rule) => rule !== unlimited)!.id));
  });

  test('a second rule with the diverging rule\'s name stops the trace with the count', () => {
    const t = cloneTenant();
    const rule = t.routingRules.find((entry) => entry.name === 'Overflow catch-all')!;
    t.routingRules.push({...rule, id: 'rule-test-duplicate'});
    assert.throws(() => traceOn('M03', t), /The rule "Overflow catch-all" matches 2 routing rules; exactly one must\./);
  });

  test('a duplicate name on a rule that did not cause the divergence does not stop it, and the cause cites the one rule that did', () => {
    // "Inbound to North America" is held twice in the tenant, and M03's first queue change names it.
    assert.ok(tenant.routingRules.filter((rule) => rule.name === 'Inbound to North America').length > 1, 'the tenant holds the duplicate name');
    const result = traceOn('M03');
    const overflow = tenant.routingRules.find((rule) => rule.name === 'Overflow catch-all')!;
    assert.equal(result.ruleId, overflow.id);
    assert.ok(result.cause!.recordIds.includes(overflow.id));
  });
});

// ---------------------------------------------------------------------------------------------
// Round 2: the confirm review's findings on the fixes.

describe('the phase 1 replay fixtures carry the causes the engine now decides', () => {
  for (const jobId of ['T01', 'A04', 'M04', 'M08']) {
    test(jobId + ' fixture cause equals the trace\'s cause', () => {
      const ops = readFileSync(new URL('../fixtures/streams/phase1/' + jobId + '.ndjson', import.meta.url), 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
      const ranked = ops.find((op) => op.op === 'causes.ranked');
      assert.ok(ranked, jobId + ' records a cause');
      const result = traceOn(jobId);
      assert.equal(ranked.causes[0].text, result.cause!.text);
      assert.deepEqual(ranked.causes[0].receipts.map((receipt: Receipt) => receipt.recordId), result.cause!.receipts.map((receipt) => receipt.recordId));
    });
  }
});

describe('M1 round 2: the verdict comes from the order of the stated steps', () => {
  const withoutEmail = () => {
    const t = cloneTenant();
    const account = t.accounts.find((entry) => entry.name === 'Pellham Instruments')!;
    t.activities = t.activities.filter((entry) => !(entry.aboutId === account.id && entry.type === 'email'));
    return {t, account};
  };

  test('a second page view between "opened" and "logged" leaves the stated order intact: Confirmed, and the page view is cited', () => {
    const {t, account} = withoutEmail();
    const opened = t.activities.find((entry) => entry.aboutId === account.id && entry.type === 'page-view')!;
    t.activities.push({...opened, id: 'act-test-pageview', when: '2026-10-30T19:30:00.000Z', detail: 'Looked at the account again.'});
    const found = traceFieldValue('divergence-assumption', traceOn('T15', t));
    assert.ok(found);
    assert.match(found!.value, /^Confirmed/, found!.value);
    assert.doesNotMatch(found!.value, /Overturned/);
    assert.ok(found!.receipts.some((receipt) => receipt.recordId === 'act-test-pageview'), 'the record between the stated steps is cited');
  });

  test('a stated step with no record gives no verdict, and the question says what is missing', () => {
    const {t} = withoutEmail();
    const account = t.accounts.find((entry) => entry.name === 'Pellham Instruments')!;
    t.fieldHistory = t.fieldHistory.filter((entry) => !(entry.recordId === account.id && entry.field === 'stage'));
    t.activities = t.activities.filter((entry) => !(entry.aboutId === account.id && entry.type === 'call'));
    const result = traceOn('T15', t);
    assert.deepEqual(result.events.map((event) => event.step), ['opened', 'logged']);
    assert.equal(traceFieldValue('divergence-assumption', result), null, 'no verdict on an order the records do not complete');
    const question = traceFieldGap('divergence-assumption', result);
    assert.match(question ?? '', /"updated"/, 'the question names the missing step: ' + question);
    assert.match(question ?? '', /no record/);
  });

  test('T15\'s own run is still Overturned: the email is a step the config places and the process does not state', () => {
    const found = traceFieldValue('divergence-assumption', traceOn('T15'));
    assert.match(found!.value, /^Overturned/);
  });
});

describe('H2 round 2: the transform branch looks for a later event too', () => {
  test('A04: identity-mapped follows the transform, so the cause says it happened later and cites both', () => {
    const result = traceOn('A04');
    assert.equal(result.divergence!.eventId, 'tx-00301');
    assert.match(result.cause!.text, /happened later, at idmap-00301, after tx-00301/);
    assert.ok(result.cause!.recordIds.includes('tx-00301') && result.cause!.recordIds.includes('idmap-00301'));
  });

  test('A04 with an expected step no record carries says it never happened', () => {
    const base = InvestigateTrace.parse(stageWithTrace('A04')[1].investigate);
    const trace = {
      ...base,
      expectedPath: ['event-received', 'approved', 'transformed'],
      steps: [...base.steps, {step: 'approved', source: 'activity' as const, type: 'call' as const}],
    };
    const result = runTrace({trace, material: materialOf('A04'), request: scenarioOf('A04').request, tenant: source, tenantId: PHASE1_TENANT});
    assert.ok(result.cause!.text.includes('The transform'), 'the divergence is a transform: ' + result.cause!.text);
    assert.match(result.cause!.text, /"approved" .* never happened/);
    assert.doesNotMatch(result.cause!.text, /later/);
  });
});

describe('L2 round 2: a rule is narrowed only on values that held when it fired', () => {
  test('a candidate whose match field changed after the rule fired stays a candidate, so the trace stops', () => {
    const t = cloneTenant();
    const rule = t.routingRules.find((entry) => entry.id === 'rule-00008')!;
    t.routingRules.push({...rule, id: 'rule-test-na', match: [{field: 'region', value: 'north-america'}]});
    const change = t.fieldHistory.find((entry) => entry.id === 'fh-00403')!;
    const account = t.accounts.find((entry) => entry.id === change.recordId)!;
    // The region moved after the change; its value today is not the value when the rule fired.
    const template = t.fieldHistory.find((entry) => entry.id === 'fh-00403')!;
    t.fieldHistory.push({...template, id: 'fh-test-region', field: 'region', oldValue: 'north-america', newValue: 'emea', at: '2026-12-01T09:00:00.000Z', changedBy: {kind: 'integration', name: 'territory-sync'}});
    account.region = 'emea';
    assert.throws(() => traceOn('T01', t), /The rule "Plant routing by billing location" matches 2 routing rules; exactly one must\./);
  });

  test('a candidate whose match field never changed and does not hold is still excluded', () => {
    const t = cloneTenant();
    const rule = t.routingRules.find((entry) => entry.id === 'rule-00008')!;
    t.routingRules.push({...rule, id: 'rule-test-fr', match: [{field: 'region', value: 'no-such-region'}]});
    assert.equal(traceOn('T01', t).ruleId, 'rule-00008');
  });
});

describe('work.step round 2: the stage refuses a work step the trace does not place', () => {
  const m05 = () => structuredClone(configs.M05!.s1!) as unknown as {fields: {fills: {work?: {step: string}}[]}[]};
  test('a misspelled work step is refused, the real one is accepted', () => {
    assert.ok(StageConfig.safeParse(m05()).success);
    const bad = m05();
    bad.fields[0]!.fills[1]!.work!.step = 'workd';
    const parsed = StageConfig.safeParse(bad);
    assert.ok(!parsed.success);
    assert.match(JSON.stringify(parsed.error?.issues), /workd/);
  });
});
