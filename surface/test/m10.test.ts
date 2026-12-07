// M10 end to end (ADR 0015): a define stage sets the temporary coverage window and classifies the
// absent rep's records, and a change routes the covered records to the covering person. The staged
// truth is written by hand from the records the scenario placed.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs, type CarriedPart} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {planChange} from '../server/engines/change.ts';
import {createSandbox} from '../server/sandbox.ts';
import {checkStagedPhase4, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'M10')!;
const job = library.find((entry) => entry.jobId === 'M10')!;

async function runM10(): Promise<RunResult> {
  const session = new JobSession('job-m10-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'gate.requested') setImmediate(() => session.answer({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest}));
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'M10',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}

describe('M10 · Arrange temporary coverage', () => {
  test('the job ends done, every stage equals its truth and the carries equal theirs', async () => {
    const result = await runM10();
    const failures: Failure[] = [];
    checkStagedPhase4(ctx, 'M10', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(checkStream(result.ops, {library, stageConfigs}), [], 'checkStream is clean');
  });

  test('the change routes only the covered record to the covering person', async () => {
    const result = await runM10();
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    assert.equal(gate.preview.writes.length, 1);
    const write = gate.preview.writes[0]!;
    assert.deepEqual({object: write.object, field: write.field, after: write.after}, {object: 'opportunity', field: 'ownerUserId', after: write.after});
    assert.ok((gate.controls ?? []).length === 1, 'the record outside the window is held as a control');
  });

  test('a carried target that cites no record of its object stops the stage', () => {
    const policy = stageConfigs.M10!.s2!.change!;
    const carried = new Map<string, CarriedPart>([['targets', {as: 'targets', from: 's1', take: {kind: 'cases', classes: ['covered']}, items: [{itemId: 'no-record', receipts: [{sourceId: 'tenant', recordId: 'not-an-opportunity'}]}]}]]);
    assert.throws(
      () => planChange({policy, stageId: 'M10.s2', material: scenario.material, request: scenario.request, tenant: source, tenantId: tenant.tenantId, sandbox: createSandbox(source, tenant.tenantId), carried}),
      /cites 0 opportunity records among its receipts/,
    );
  });
});
