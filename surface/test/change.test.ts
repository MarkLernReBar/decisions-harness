// The change engine, driven by the stage config and the tenant (ADR 0011): the preview equals
// the scenario's planted truth, the replay agrees on a copy, the write applies whole, and the
// readback reads every write's new value and every control unchanged. The digest covers a pinned
// canonical form.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {placeKey} from '../src/contracts/stream.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {createSandbox, type Sandbox} from '../server/sandbox.ts';
import type {TenantSource} from '../server/tenant/source.ts';
import type {FieldConsumer, FieldMetadata} from '../server/tenant/model.ts';
import {canonicalWriteSet, digestOf, planChange, readbackChange, replayChange} from '../server/engines/change.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import type {WriteSet} from '../src/contracts/stream.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant('phase-1', 'tenant-a');
const source = createTenantSource(tenant);
const CHANGE_JOBS = ['T05', 'A05', 'A15', 'A11'];

describe('the change engine', () => {
  for (const jobId of CHANGE_JOBS) {
    test(jobId + ' previews the planted write set and controls, replays and reads back', () => {
      const job = library.find((entry) => entry.jobId === jobId)!;
      const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
      const truth = scenario.groundTruth;
      assert.equal(truth.shape, 'change');
      if (truth.shape !== 'change') return;
      const gateStage = job.stages.find((stage) => configs[jobId]![stage.stageId]!.change)!;
      const policy = configs[jobId]![gateStage.stageId]!.change!;
      const sandbox = createSandbox(source, tenant.tenantId);
      const plan = planChange({policy, stageId: gateStage.stageId, material: scenario.material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox});

      // The preview is the planted truth, write for write.
      const planned = new Map(plan.writeSet.writes.map((write) => [placeKey(write), write]));
      assert.equal(planned.size, truth.writes.length, jobId + ' writes');
      for (const write of truth.writes) {
        const found = planned.get(write.object + '\u0000' + write.recordId + '\u0000' + write.field);
        assert.ok(found, jobId + ' writes ' + write.object + ' ' + write.recordId + ' ' + write.field);
        assert.equal(found.before, write.before, jobId + ' before at ' + write.field);
        assert.equal(found.after, write.after, jobId + ' after at ' + write.field);
      }
      const controlled = new Set(plan.controls.map(placeKey));
      for (const control of truth.controls) {
        assert.ok(controlled.has(control.object + '\u0000' + control.recordId + '\u0000' + control.field), jobId + ' controls ' + control.object + ' ' + control.recordId + ' ' + control.field);
      }
      assert.ok(plan.controls.every((control) => !planned.has(placeKey(control))), jobId + ' declares no control at a written place');

      // The replay on a copy agrees; the way back is the exact inverse.
      const {replay, wayBackWrites} = replayChange(sandbox, plan);
      assert.ok(replay.agrees, jobId + ' replay: ' + JSON.stringify(replay.differences));
      assert.equal(replay.changed!.length, plan.writeSet.writes.length);
      assert.equal(wayBackWrites.writes.length, plan.writeSet.writes.length);

      // The write applies whole, and the readback reads every write and control.
      assert.deepEqual(sandbox.apply(plan.writeSet), {applied: plan.writeSet.writes.length});
      const back = readbackChange(sandbox, plan.writeSet, plan.controls);
      assert.ok(back.matches, jobId + ' readback: ' + JSON.stringify(back.differences));
      assert.equal(back.checked, plan.writeSet.writes.length);
      // The base tenant is untouched: no written field holds its new value.
      for (const write of truth.writes) {
        const record = write.object === 'account' ? source.accountById(tenant.tenantId, write.recordId) : null;
        if (record) assert.notEqual((record as unknown as Record<string, unknown>)[write.field], write.after, jobId + ' left the base tenant alone at ' + write.field);
      }
    });
  }

  test('the field-flag control takes its field from the records (review L1)', () => {
    // A tenant whose intended field is not the one A11's config once hard-coded.
    const intended: FieldMetadata = {id: 'fmd-intended', tenantId: 't', object: 'account', field: 'lifecycle', readOnly: false, intendedField: null};
    const old: FieldMetadata = {id: 'fmd-old', tenantId: 't', object: 'account', field: 'status', readOnly: false, intendedField: 'lifecycle'};
    const report: FieldConsumer = {id: 'fc-report', tenantId: 't', kind: 'report', name: 'Pipeline by status', object: 'account', field: 'status', ownerLabel: 'CS'};
    const source = {
      tenantId: 't',
      fieldMetadata: () => [old, intended],
      fieldMetadataOf: (_tenantId: string, object: string, field: string) => [old, intended].find((entry) => entry.object === object && entry.field === field) ?? null,
      fieldConsumers: () => [report],
      fieldConsumersOf: (_tenantId: string, object: string, field: string) => [report].filter((entry) => entry.object === object && entry.field === field),
      accounts: () => [],
    } as unknown as TenantSource;
    const sandbox = createSandbox(source, 't');
    const plan = planChange({policy: configs.A11!.s2!.change!, stageId: 'A11.s2', material: [], request: 'Retire account.status.', tenant: source, tenantId: 't', sandbox});
    const control = plan.controls.find((entry) => entry.object === 'field-metadata');
    assert.ok(control, 'the intended field is a control');
    assert.equal(control.recordId, intended.id, 'the control sits on the intended field, not a hard-coded one');
  });

  test('a field-flag control the config names is never dropped silently (review Low-1)', () => {
    // A11's shape, with the retired field ('status') and its intended field ('lifecycle') in
    // the records, so the change itself builds. The declared field-flag control then names either
    // a field the metadata does not hold, or the very place the change writes.
    const intended: FieldMetadata = {id: 'fmd-intended', tenantId: 't', object: 'account', field: 'lifecycle', readOnly: false, intendedField: null};
    const old: FieldMetadata = {id: 'fmd-old', tenantId: 't', object: 'account', field: 'status', readOnly: false, intendedField: 'lifecycle'};
    const report: FieldConsumer = {id: 'fc-report', tenantId: 't', kind: 'report', name: 'Pipeline by status', object: 'account', field: 'status', ownerLabel: 'CS'};
    const watched = {
      tenantId: 't',
      fieldMetadata: () => [old, intended],
      fieldMetadataOf: (_tenantId: string, object: string, field: string) => [old, intended].find((entry) => entry.object === object && entry.field === field) ?? null,
      fieldConsumers: () => [report],
      fieldConsumersOf: (_tenantId: string, object: string, field: string) => [report].filter((entry) => entry.object === object && entry.field === field),
      accounts: () => [],
    } as unknown as TenantSource;
    const base = configs.A11!.s2!.change!;

    // The field the control names has no metadata record: the declared control would vanish.
    const fieldless = {...base, controls: [{kind: 'field-flag' as const, object: 'account', field: 'noSuchField', why: 'The intended field stays writable.'}]};
    assert.throws(
      () => planChange({policy: fieldless, stageId: 'A11.s2', material: [], request: 'Retire account.status.', tenant: watched, tenantId: 't', sandbox: createSandbox(watched, 't')}),
      /has no metadata record/,
      'a field the metadata does not hold stops the stage',
    );

    // The control aimed at the retired field: its metadata readOnly is a place the change writes.
    const written = {...base, controls: [{kind: 'field-flag' as const, object: 'account', field: 'status', why: 'The intended field stays writable.'}]};
    assert.throws(
      () => planChange({policy: written, stageId: 'A11.s2', material: [], request: 'Retire account.status.', tenant: watched, tenantId: 't', sandbox: createSandbox(watched, 't')}),
      /a place the change itself writes/,
      'a control at a written place stops the stage',
    );
  });

  test('a read of a different type is a difference (review L3)', () => {
    const writeSet: WriteSet = {writes: [{object: 'account', recordId: 'acct-1', field: 'implementation', before: '1', after: 1}]};
    const stub = {
      tenantId: 't',
      source,
      read: (places: readonly {object: string; recordId: string; field: string}[]) => places.map((place) => ({...place, value: '1'})),
      apply: () => ({applied: 0}),
      changeLog: () => [{object: 'account', recordId: 'acct-1', field: 'implementation'}],
      copy() { return this; },
    } as unknown as Sandbox;
    const back = readbackChange(stub, writeSet, []);
    assert.equal(back.matches, false, 'a read of "1" is not the written 1');
    assert.equal(back.differences.length, 1, 'one difference');
  });

  test('a place the readback omits is a difference, not a match (review Low-3)', () => {
    // The write's new value is null, and the sandbox never returns the place. The boundary's
    // compareRead calls that unproved; the engine must not read the omission as a match.
    const writeSet: WriteSet = {writes: [{object: 'account', recordId: 'acct-1', field: 'implementation', before: 'x', after: null}]};
    const stub = {
      tenantId: 't',
      read: () => [],
      apply: () => ({applied: 0}),
      changeLog: () => [{object: 'account', recordId: 'acct-1', field: 'implementation'}],
      copy() { return this; },
    } as unknown as Sandbox;
    const back = readbackChange(stub, writeSet, []);
    assert.equal(back.matches, false, 'an omitted place is a difference');
    assert.equal(back.differences.length, 1, 'one difference');
    assert.equal(back.differences[0]!.field, 'implementation');
  });

  test('the digest covers a pinned canonical form', () => {
    const writeSet: WriteSet = {
      writes: [
        {object: 'account', recordId: 'acct-1', field: 'ownerUserId', before: 'u1', after: 'u2'},
        {object: 'routing-rule', recordId: 'rule-1', field: 'condition', before: 'a', after: 'b'},
      ],
    };
    // The canonical form: each write as its place and its two values, sorted, joined by newlines.
    assert.equal(canonicalWriteSet(writeSet), [
      'account\u0000acct-1\u0000ownerUserId\u0000"u1"\u0000"u2"',
      'routing-rule\u0000rule-1\u0000condition\u0000"a"\u0000"b"',
    ].join('\n'));
    // The order of the writes does not change the digest.
    assert.equal(digestOf(writeSet), digestOf({writes: [...writeSet.writes].reverse()}));
    assert.match(digestOf(writeSet), /^sha256:[0-9a-f]{64}$/);
  });

  test('the replay and the readback refuse a change outside the write set', () => {
    const jobId = 'T05';
    const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
    const job = library.find((entry) => entry.jobId === jobId)!;
    const gateStage = job.stages.find((stage) => configs[jobId]![stage.stageId]!.change)!;
    const sandbox = createSandbox(source, tenant.tenantId);
    const plan = planChange({policy: configs[jobId]![gateStage.stageId]!.change!, stageId: gateStage.stageId, material: scenario.material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox});
    // A place outside the write set changed after the readback: the change log shows it.
    const control = plan.controls[0]!;
    sandbox.apply({writes: [{object: control.object, recordId: control.recordId, field: control.field, before: control.value, after: 'moved'}]});
    const back = readbackChange(sandbox, plan.writeSet, plan.controls);
    assert.equal(back.matches, false, 'a control that moved is a difference');
  });

  test('a field-flag misconfiguration stops the A11 stage with its reason (review Low-1)', async () => {
    const job = library.find((entry) => entry.jobId === 'A11')!;
    const scenario = tenant.scenarios.find((entry) => entry.jobId === 'A11')!;
    // A11's own config, with the field-flag control aimed at a field the metadata does not hold.
    const broken = JSON.parse(JSON.stringify(configs)) as typeof configs;
    (broken.A11!.s2!.change as {controls: unknown[]}).controls = [{kind: 'field-flag', object: 'account', field: 'noSuchField', why: 'The intended field stays writable.'}];
    const session = new JobSession('job-a11-broken', 'cap', {
      tenant: source, tenantId: tenant.tenantId, library, configs: broken,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {}, now: () => 0,
    });
    await runJob(session, {request: scenario.request, material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})), libraryJob: 'A11'}, {job, match: null, nearest: [], refused: false});
    const ended = session.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended', 'the job ends with job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'stopped', 'the stage stops rather than running with fewer controls');
    assert.ok((ended.reason ?? '').includes('has no metadata record'), 'the stop names its reason: ' + String(ended.reason));
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'nothing was previewed');
  });
});
