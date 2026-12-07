// The criteria checks that must be able to fail, and the value code cannot establish (brief
// item 5): a field the records do not settle is asked of the operator, never written as a
// value that says nothing.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JobLibrary, libraryProgram} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {fieldValueFromRecords, settleStage, type StageState} from '../server/criteria.ts';
import {JobSession, type GateRecord, type RuntimeDeps} from '../server/runtime.ts';
import type {TraceResult} from '../server/engines/investigate.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = createTenantSource(buildTenant('phase-1', 'tenant-a'));

// A trace whose diverging event carries no field, so the records do not show which value the
// event wrote.
const fieldlessTrace: TraceResult = {
  subject: {kind: 'account', id: 'acct-1', name: 'Calderbrook Precision'},
  events: [
    {eventId: 'act-1', recordKind: 'activity', when: '2026-11-01T08:00:00.000Z', source: 'marketing', text: 'The event arrived.', step: 'event-received', receipts: [{sourceId: 'marketing', recordId: 'act-1'}], detail: {}},
    {eventId: 'act-2', recordKind: 'activity', when: '2026-11-01T09:00:00.000Z', source: 'marketing', text: 'A second event.', step: 'other', receipts: [{sourceId: 'marketing', recordId: 'act-2'}], detail: {}},
  ],
  divergence: {eventId: 'act-2', step: 'identity-mapped', whyFirst: 'Planted with the scenario.', expectedEventIds: ['act-1']},
  ruleId: null,
  decidingRecordIds: ['act-2'],
  cause: {causeId: 'cause-act-2', text: 'The expected step "identity-mapped" never happened.', receipts: [{sourceId: 'tenant', recordId: 'act-2'}], recordIds: ['act-2']},
};

const deps = (): RuntimeDeps => ({
  tenant,
  tenantId: 'tenant-a',
  library,
  configs,
  model: {async probability() { return {probability: 0.99, model: 'stub'}; }, async rank() { return []; }},
  stream: async function* () { yield 'prose'; },
  generate: async () => ({value: {}, tokens: 0}),
  now: () => Date.now(),
});

describe('a field value code cannot establish', () => {
  test('is not a value: the helper returns null', () => {
    assert.equal(fieldValueFromRecords('next-action-affected', fieldlessTrace, undefined), null);
  });

  test('is asked of the operator, never written as "Unknown"', async () => {
    const job = library.find((entry) => entry.jobId === 'A04')!;
    const program = libraryProgram(job);
    const session = new JobSession('job-a04-test', 'cap-test', deps());
    // A running job always has its frame and program; the operator's answer is bound to them.
    session.write({op: 'job.framed', frame: {jobId: 'job-a04-test', tenantId: 'tenant-a', trigger: 'request', request: 'Why does Calderbrook Precision show lifecycle customer?', material: [], libraryJob: 'A04', doneWhen: program.criteria}, by: {kind: 'code'}});
    session.write({op: 'program.set', program: {programId: 'program-a04', source: 'library', libraryJob: 'A04', stages: program.stages}, reason: 'test', by: {kind: 'decision', model: 'stub'}});
    session.traces.set('A04.s1', fieldlessTrace);
    const state: StageState = {criteria: program.criteria, results: new Map(), session};
    const settling = settleStage(session, {stageId: 'A04.s2', checks: ['A04.c2'], shape: 'investigate'}, configs.A04!.s2!, state);
    // The runtime asked for the value rather than recording one.
    const asked = session.ops.find((op) => op.op === 'input.requested');
    assert.ok(asked && asked.op === 'input.requested' && asked.kind === 'fields', 'the runtime asks the operator');
    assert.equal(asked.fields?.length, 1);
    assert.equal(asked.fields?.[0], "affects the recipient's next action");
    assert.ok(!session.ops.some((op) => op.op === 'fields.recorded' && op.values.some((value) => value.value.includes('Unknown'))), 'no value says nothing');
    // The operator answers, and only then is the criterion met.
    session.answer({kind: 'fields', requestId: asked.requestId, values: [{field: asked.fields![0]!, value: 'Yes — the account still carries it.'}]});
    await settling;
    assert.equal(state.results.get('A04.c2'), true);
    const checked = session.ops.find((op) => op.op === 'criterion.checked' && op.criterionId === 'A04.c2');
    assert.ok(checked && checked.op === 'criterion.checked' && checked.met);
  });
});

describe('the change criteria', () => {
  test('a declined gate does not meet preview-replay-agree (review L2)', async () => {
    const job = library.find((entry) => entry.jobId === 'T05')!;
    const program = libraryProgram(job);
    const session = new JobSession('job-t05-test', 'cap-test', deps());
    session.write({op: 'job.framed', frame: {jobId: 'job-t05-test', tenantId: 'tenant-a', trigger: 'request', request: 'Fix the rule.', material: [], libraryJob: 'T05', doneWhen: program.criteria}, by: {kind: 'code'}});
    session.write({op: 'program.set', program: {programId: 'program-t05', source: 'library', libraryJob: 'T05', stages: program.stages}, reason: 'test', by: {kind: 'code'}});
    const gate: GateRecord = {
      gateId: 'gate-T05.s1', stageId: 'T05.s1',
      writeSet: {writes: [{object: 'account', recordId: 'acct-1', field: 'ownerUserId', before: 'u1', after: 'u2'}]},
      controls: [], digest: 'sha256:' + '0'.repeat(64),
      replay: {agrees: true, replayed: 1, differences: []},
      answer: 'declined', applied: 0, readback: null,
    };
    session.gates.set(gate.gateId, gate);
    const state: StageState = {criteria: program.criteria, results: new Map(), session};
    await settleStage(session, {stageId: 'T05.s1', checks: ['T05.c1'], shape: 'change'}, configs.T05!.s1!, state);
    assert.equal(state.results.get('T05.c1'), false, 'a declined gate does not stand behind preview-replay-agree');
  });

  test('the change criteria carry no unused gate helper (review Low-4)', () => {
    // L2 moved change-preview-replay to the gates that wrote, leaving `answeredGates` with no
    // caller. Dead code hides the criteria's real inputs, so it stays gone.
    const source = readFileSync(new URL('../server/criteria.ts', import.meta.url), 'utf8');
    assert.ok(!source.includes('answeredGates'), 'the criteria module names no answeredGates');
  });
});
