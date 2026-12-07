// The P4-D change jobs (batch D1), end to end: the policy previews the scenario's planted write
// set and controls, the operator approves the exact action at the gate, the sandbox readback
// matches, and the job ends done with every criterion met. Each job is also run with the gate
// declined: it stops and writes nothing.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {JobLibrary, libraryProgram} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import {placeKey} from '../src/contracts/stream.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob, type GateRecord} from '../server/runtime.ts';
import {settleStage} from '../server/criteria.ts';
import {planChange, readbackChange, replayChange, type ReadbackResult} from '../server/engines/change.ts';
import {createSandbox} from '../server/sandbox.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant('phase-1', 'tenant-a');
const source = createTenantSource(tenant);

// The P4-D jobs of this batch.
const D1_JOBS = ['A09', 'T10', 'A10', 'E12', 'E07', 'A14', 'M12'];

interface Answer {
  gate?: 'approved' | 'declined';
  // A criterion's attestation by its full id (T10.c2): true is met, false is not. A criterion not
  // named is answered met.
  attest?: Readonly<Record<string, boolean>>;
  fields?: Record<string, Record<string, string>>;
}

async function runJobOnce(jobId: string, answer: Answer = {}, override: StageConfigs = configs, built = tenant): Promise<{ops: Op[]; outcome: string; reason?: string}> {
  const scenario = built.scenarios.find((entry) => entry.jobId === jobId);
  assert.ok(scenario, 'the tenant places scenario ' + jobId);
  const job = library.find((entry) => entry.jobId === jobId)!;
  const session = new JobSession('job-' + jobId, 'cap', {
    tenant: built === tenant ? source : createTenantSource(built), tenantId: built.tenantId, library, configs: override,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'gate.requested') {
      queueMicrotask(() => { void session.answer({kind: 'gate', gateId: op.gateId, answer: answer.gate ?? 'approved', digest: op.action.digest}); });
    } else if (op.op === 'input.requested' && op.kind === 'attest') {
      queueMicrotask(() => { void session.answer({kind: 'attest', requestId: op.requestId, met: answer.attest?.[op.criterionId] ?? true, note: 'Answered in the test.'}); });
    } else if (op.op === 'input.requested' && op.kind === 'fields') {
      const values = answer.fields?.[op.criterionId] ?? {};
      queueMicrotask(() => {
        void session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: values[field] ?? 'The records support this value.'}))});
      });
    }
  });
  const result = await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: jobId,
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops, outcome: result.outcome, reason: result.reason};
}

// A session for the criteria-level tests: no release run, just the tenant and the configs.
function testSession(built = tenant): JobSession {
  return new JobSession('job-review', 'cap', {
    tenant: built === tenant ? source : createTenantSource(built), tenantId: built.tenantId, library, configs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {}, now: () => 0,
  });
}

// The gate record a real run would hold for a job, built from its own policy and records.
function gateFor(jobId: string, gateId: string, built = tenant, doctor?: (back: ReadbackResult) => ReadbackResult): GateRecord {
  const scenario = built.scenarios.find((entry) => entry.jobId === jobId)!;
  const builtSource = built === tenant ? source : createTenantSource(built);
  const gateStage = Object.entries(configs[jobId]!).find(([, config]) => config.change !== undefined)![0];
  const policy = configs[jobId]![gateStage]!.change!;
  const sandbox = createSandbox(builtSource, built.tenantId);
  const plan = planChange({policy, stageId: jobId + '.' + gateStage, material: scenario.material, request: scenario.request, tenant: builtSource, tenantId: built.tenantId, sandbox});
  const {replay} = replayChange(sandbox, plan);
  sandbox.apply(plan.writeSet);
  const back = readbackChange(sandbox, plan.writeSet, plan.controls);
  return {gateId, stageId: jobId + '.' + gateStage, writeSet: plan.writeSet, controls: plan.controls, digest: 'sha256:review', replay, answer: 'approved', applied: plan.writeSet.writes.length, readback: doctor ? doctor(back) : back};
}

// A test session carries no frame or program on its own, and the answer route reads both to
// name the subject and the stage of a value it records. Seed them, as a real run does.
function seedFrame(session: JobSession, jobId: string): void {
  const job = library.find((entry) => entry.jobId === jobId)!;
  const program = libraryProgram(job);
  session.write({op: 'job.framed', frame: {jobId: 'job-' + jobId.toLowerCase(), tenantId: session.deps.tenantId, trigger: job.trigger, request: 'A criteria-level test session.', material: [], libraryJob: jobId, doneWhen: program.criteria}, by: {kind: 'code'}} as Op);
  session.write({op: 'program.set', program: {programId: 'program-' + jobId.toLowerCase(), source: 'library', libraryJob: jobId, stages: program.stages}, reason: 'Seeded for the criteria-level test.', by: {kind: 'code'}} as Op);
}

// Settle one criterion against the session's own gates, answering a value the run asks for.
async function settleCriterion(session: JobSession, jobId: string, criterionId: string, stageId: string): Promise<void> {
  seedFrame(session, jobId);
  session.onOp((op) => {
    if (op.op === 'input.requested' && op.kind === 'fields') {
      queueMicrotask(() => { void session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'Asked because the run cannot show it.'}))}); });
    }
  });
  const job = library.find((entry) => entry.jobId === jobId)!;
  await settleStage(session, {stageId: jobId + '.' + stageId, checks: [criterionId], shape: 'change'}, configs[jobId]![stageId]!, {criteria: libraryProgram(job).criteria, results: new Map(), session});
}

function assertChangeTruth(jobId: string, ops: readonly Op[]): void {
  const truth = tenant.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  assert.equal(truth.shape, 'change');
  if (truth.shape !== 'change') return;
  const gate = ops.find((op): op is Extract<Op, {op: 'gate.requested'}> => op.op === 'gate.requested');
  assert.ok(gate, jobId + ' requested a gate');
  const planned = new Map(gate.preview.writes.map((write) => [placeKey(write), write]));
  assert.equal(planned.size, truth.writes.length, jobId + ' writes the truth\'s places');
  for (const write of truth.writes) {
    const found = planned.get(placeKey(write));
    assert.ok(found, jobId + ' writes ' + write.object + ' ' + write.recordId + ' ' + write.field);
    assert.equal(found.before, write.before, jobId + ' before at ' + write.field);
    assert.equal(found.after, write.after, jobId + ' after at ' + write.field);
  }
  // The controls are exactly the job's own records, in both directions: no other scenario's
  // asset or consumer may leak into this job's control list.
  const controlled = new Set((gate.controls ?? []).map(placeKey));
  assert.equal(controlled.size, truth.controls.length, jobId + ' controls ' + [...controlled].join(', '));
  for (const control of truth.controls) assert.ok(controlled.has(placeKey(control)), jobId + ' controls ' + control.object + ' ' + control.recordId + ' ' + control.field);
  for (const key of controlled) assert.ok(truth.controls.some((control) => placeKey(control) === key), jobId + ' has an undeclared control ' + key);
  const back = ops.find((op): op is Extract<Op, {op: 'readback.checked'}> => op.op === 'readback.checked');
  assert.ok(back?.matches, jobId + ' read back: ' + JSON.stringify(back?.differences));
}

function assertDoneAndClean(jobId: string, ops: readonly Op[], outcome: string): void {
  assert.equal(outcome, 'done', jobId + ' ended ' + outcome);
  const ended = ops.at(-1);
  assert.ok(ended?.op === 'job.ended', jobId + ' ends with job.ended');
  assert.ok(ended.criteria.length > 0 && ended.criteria.every((criterion) => criterion.met), jobId + ' every criterion met: ' + JSON.stringify(ended.criteria.filter((c) => !c.met)));
  assert.deepEqual(checkStream(ops, {library, stageConfigs: configs}), []);
  assert.equal(classifyRun(ops, {library, stageConfigs: configs}).run, 'decision-led', jobId + ' is decision-led');
}

describe('the P4-D change jobs', () => {
  for (const jobId of D1_JOBS) {
    test(jobId + ' previews the truth, writes after its gate and reads back', async () => {
      const {ops, outcome} = await runJobOnce(jobId);
      assertDoneAndClean(jobId, ops, outcome);
      assertChangeTruth(jobId, ops);
    });

    test(jobId + ' stops with nothing written when the gate is declined', async () => {
      const {ops, outcome} = await runJobOnce(jobId, {gate: 'declined'});
      assert.equal(outcome, 'stopped', jobId + ' is stopped');
      assert.ok(!ops.some((op) => op.op === 'write.applied'), jobId + ' wrote nothing');
      assert.ok(!ops.some((op) => op.op === 'readback.checked'), jobId + ' read nothing back');
    });
  }

  test('A10 establishes the interrupted-work account from the run, not from a planted field', async () => {
    // The work items hold only the error, when it failed and the record it was writing. The run
    // words the disposition and the evidence from its own write, its readback and those records.
    const items = tenant.workItems;
    assert.ok(items.length >= 2, 'the tenant places the interrupted work');
    for (const item of items) {
      assert.ok(!Object.hasOwn(item, 'disposition') && !Object.hasOwn(item, 'evidence'), 'a work item holds no outcome');
    }
    const {ops, outcome} = await runJobOnce('A10');
    assert.equal(outcome, 'done');
    const values = ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    const disposition = values.find((value) => value.field === 'disposition')!;
    const evidence = values.find((value) => value.field === 'evidence')!;
    assert.ok(disposition && evidence, 'both fields were recorded');
    assert.ok(disposition.value.includes(items[0]!.recordId), 'the disposition names the interrupted record');
    assert.ok(evidence.value.includes('HTTP 401'), 'the evidence names the failure the item recorded');
    const itemIds = new Set(items.map((item) => item.id));
    for (const value of [disposition, evidence]) {
      assert.ok(value.receipts.some((receipt) => receipt.recordId !== undefined && itemIds.has(receipt.recordId)), value.field + ' cites the interrupted work');
    }
  });

  test('an interrupted-work account that does not fit is asked, not cut (rule 5)', async () => {
    // The failure errors make the evidence value longer than the field's own limit. The run
    // asks the operator for it instead of silently truncating the account.
    const long = buildTenant('phase-1', 'tenant-a');
    for (const item of long.workItems) item.error = 'E'.repeat(600);
    const {ops, outcome} = await runJobOnce('A10', {}, configs, long);
    assert.equal(outcome, 'done');
    assert.ok(ops.some((op) => op.op === 'input.requested' && op.kind === 'fields' && op.criterionId === 'A10.c2'), 'the runtime asked for the value it could not fit');
    for (const op of ops) {
      if (op.op !== 'fields.recorded') continue;
      for (const value of op.values) assert.ok(value.value.length < 600, 'no value is cut to the field limit');
    }
  });

  test('the second credential is named for the system its record states (round 2)', () => {
    // The sibling credential shares the record's system; its name must say so, not name a
    // different export it does not belong to.
    const credential = tenant.assets.find((asset) => asset.name === 'Lead writeback service account')!;
    const siblings = tenant.assets.filter((asset) => asset.id !== credential.id && asset.kind === 'credential' && asset.system === credential.system);
    assert.equal(siblings.length, 1, 'one sibling credential in the same system');
    assert.ok(siblings[0]!.name.toLowerCase().includes('lead writeback'), 'the sibling names the integration its system states');
  });

  test('A10 asks when more than one gate writes the interrupted work (round 2)', async () => {
    // Two gates writing the interrupted work: the run does not pick the first, it asks.
    const session = testSession();
    session.gates.set('gate-a10-1', gateFor('A10', 'gate-a10-1'));
    session.gates.set('gate-a10-2', gateFor('A10', 'gate-a10-2'));
    await settleCriterion(session, 'A10', 'A10.c2', 's2');
    assert.ok(session.ops.some((op) => op.op === 'input.requested' && op.kind === 'fields' && op.criterionId === 'A10.c2'), 'the field was asked');
  });

  test('E07 asks when more than one gate writes the play (round 2)', async () => {
    const session = testSession();
    session.gates.set('gate-e07-1', gateFor('E07', 'gate-e07-1'));
    session.gates.set('gate-e07-2', gateFor('E07', 'gate-e07-2'));
    await settleCriterion(session, 'E07', 'E07.c2', 's2');
    assert.ok(session.ops.some((op) => op.op === 'input.requested' && op.kind === 'fields' && op.criterionId === 'E07.c2'), 'the field was asked');
  });

  test('A10 does not claim a readback that does not show the item (round 2)', async () => {
    const session = testSession();
    const full = gateFor('A10', 'gate-a10-review');
    const read = full.readback!.read.filter((entry) => entry.object !== 'work-item');
    session.gates.set('gate-a10-review', {...full, readback: {...full.readback!, read}});
    await settleCriterion(session, 'A10', 'A10.c2', 's2');
    const values = session.ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    assert.ok(!values.some((value) => value.value.includes('The readback read')), 'no claim about a readback that does not show the item');
    assert.ok(session.ops.some((op) => op.op === 'input.requested' && op.kind === 'fields' && op.criterionId === 'A10.c2'), 'the field was asked');
  });

  test('A10 does not claim a readback that shows a different value (round 2)', async () => {
    const session = testSession();
    const full = gateFor('A10', 'gate-a10-review');
    const read = full.readback!.read.map((entry) => (entry.object === 'work-item' ? {...entry, value: 'pending'} : entry));
    session.gates.set('gate-a10-review', {...full, readback: {...full.readback!, read}});
    await settleCriterion(session, 'A10', 'A10.c2', 's2');
    const values = session.ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : []));
    assert.ok(!values.some((value) => value.value.includes('The readback read')), 'no claim when the readback shows a different value');
    assert.ok(session.ops.some((op) => op.op === 'input.requested' && op.kind === 'fields'), 'the field was asked');
  });

  test('E07 phrases the launched version from the readback, citing the asset (rule 4)', async () => {
    const {ops, outcome} = await runJobOnce('E07');
    assert.equal(outcome, 'done');
    const value = ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : [])).find((entry) => entry.field === 'the version each record received');
    assert.ok(value, 'the version is recorded');
    assert.ok(!value.value.includes('Every record'), 'the value does not claim more than the readback shows');
    assert.ok(value.value.toLowerCase().includes('readback'), 'the value is phrased from the readback');
    const play = tenant.assets.find((asset) => asset.name === 'Maintenance signal play')!;
    const readback = ops.find((op) => op.op === 'readback.checked');
    const read = readback?.op === 'readback.checked' ? (readback.read ?? []).find((entry) => entry.recordId === play.id && entry.field === 'version') : undefined;
    assert.ok(read, 'the readback read the play version');
    assert.ok(value.value.includes(String(read.value)), 'the value names the readback version');
    assert.ok(value.receipts.some((receipt) => receipt.sourceId === 'tenant' && receipt.recordId === play.id), 'the receipt cites the asset it read');
  });

  test('a material name that matches two assets stops the stage (rule 3)', () => {
    // A second asset with the same name: the run must not let the first match win. It stops
    // with its reason instead of changing an asset the material did not single out.
    const other = buildTenant('phase-1', 'tenant-a');
    const scenario = other.scenarios.find((entry) => entry.jobId === 'A09')!;
    const original = other.assets.find((entry) => entry.name === 'Close sync to Finance')!;
    other.assets.push({...original, id: 'asset-duplicate'});
    const otherSource = createTenantSource(other);
    const policy = configs.A09!.s1!.change as Extract<StageConfigs['A09']['s1']['change'], {kind: 'asset-transition'}>;
    assert.throws(
      () => planChange({policy, stageId: 'A09.s1', material: scenario.material, request: scenario.request, tenant: otherSource, tenantId: other.tenantId, sandbox: createSandbox(otherSource, other.tenantId)}),
      /matches 2 assets/,
    );
  });

  test('an interrupted item is scoped to its credential before its name (rule 3)', () => {
    // Another credential's item with the same name, placed first in the collection: the run
    // must scope by the credential it is restoring, so the other item is never a candidate.
    const other = buildTenant('phase-1', 'tenant-a');
    const scenario = other.scenarios.find((entry) => entry.jobId === 'A10')!;
    const otherCredential = other.assets.find((entry) => entry.name === 'Lead writeback service account (EMEA)')!;
    const stranded = other.workItems.find((entry) => entry.name === 'Wexley Industries lead writeback')!;
    other.workItems.unshift({...stranded, id: 'witem-other', integrationId: otherCredential.id});
    const otherSource = createTenantSource(other);
    const policy = configs.A10!.s1!.change as Extract<StageConfigs['A10']['s1']['change'], {kind: 'credential-restore'}>;
    const plan = planChange({policy, stageId: 'A10.s1', material: scenario.material, request: scenario.request, tenant: otherSource, tenantId: other.tenantId, sandbox: createSandbox(otherSource, other.tenantId)});
    const write = plan.writeSet.writes.find((entry) => entry.object === 'work-item');
    assert.equal(write?.recordId, stranded.id, "the credential's own item is written");
  });

  test('asset-transition stops when the record is not in the state the policy requires', async () => {
    // A guard, not a silent fallback: the paused writers do not match a policy that requires
    // them active, so the stage stops with its reason and nothing is previewed.
    const broken = structuredClone(configs);
    (broken.A09!.s1!.change as Extract<StageConfigs['A09']['s1']['change'], {kind: 'asset-transition'}>).select.state = 'active';
    const {ops, outcome} = await runJobOnce('A09', {}, broken);
    const ended = ops.at(-1);
    assert.equal(outcome, 'stopped');
    assert.match(String(ended?.op === 'job.ended' ? ended.reason : ''), /is paused, not active/);
    assert.ok(!ops.some((op) => op.op === 'gate.requested'), 'nothing was previewed');
  });

  test('asset-transition stops when the replacement is not the kind the policy names', async () => {
    // T10 retires a report only onto a dashboard. A report named as its replacement stops the
    // stage; the change never runs with a replacement the policy did not authorize.
    const broken = structuredClone(configs);
    const policy = broken.T10!.s1!.change as Extract<StageConfigs['T10']['s1']['change'], {kind: 'asset-transition'}>;
    policy.replacementKind = 'report';
    const {ops, outcome} = await runJobOnce('T10', {attest: {'T10.c2': true}}, broken);
    const ended = ops.at(-1);
    assert.equal(outcome, 'stopped');
    assert.match(String(ended?.op === 'job.ended' ? ended.reason : ''), /is a dashboard, not a report/);
    assert.ok(!ops.some((op) => op.op === 'gate.requested'), 'nothing was previewed');
  });
});
