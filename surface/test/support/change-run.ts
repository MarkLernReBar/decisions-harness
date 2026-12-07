// A change job run end to end in process, with the operator's answers scripted per request: the
// gate approved or declined, and each attestation answered as given. Shared by the change-gate
// tests; it binds no port and starts no model.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JobLibrary} from '../../src/contracts/library.ts';
import {StageConfigs} from '../../src/contracts/stage-config.ts';
import type {Op} from '../../src/contracts/bridge.ts';
import {buildTenant} from '../../server/tenant/world.ts';
import type {Tenant} from '../../server/tenant/model.ts';
import {createTenantSource} from '../../server/tenant/source.ts';
import {JobSession, runJob} from '../../server/runtime.ts';

export const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../../library/jobs.json', import.meta.url), 'utf8')));
export const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../../library/stage-configs.json', import.meta.url), 'utf8')));

export interface ChangeAnswers {
  gate?: 'approved' | 'declined';
  // A criterion's attestation, by its full id (T10.c2): true is met, false is not. A criterion
  // not named is answered met.
  attest?: Readonly<Record<string, boolean>>;
}

export interface ChangeRun {
  ops: Op[];
  outcome: string;
  reason?: string;
  session: JobSession;
}

// The scenario's material is the tenant's own: a test that plants a different cell edits the
// built tenant's scenario before the run.
export function freshTenant(): Tenant {
  return buildTenant('phase-1', 'tenant-a');
}

export function setMaterialCell(tenant: Tenant, jobId: string, from: string, to: string): void {
  const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  const item = scenario.material.find((entry) => entry.text.includes(from));
  assert.ok(item, jobId + ' material holds ' + from);
  const index = scenario.material.indexOf(item);
  scenario.material[index] = {...item, text: item.text.replace(from, to)};
}

export async function runChange(jobId: string, answers: ChangeAnswers = {}, built: Tenant = freshTenant(), override: StageConfigs = configs): Promise<ChangeRun> {
  const scenario = built.scenarios.find((entry) => entry.jobId === jobId);
  assert.ok(scenario, 'the tenant places scenario ' + jobId);
  const job = library.find((entry) => entry.jobId === jobId)!;
  const session = new JobSession('job-' + jobId, 'cap', {
    tenant: createTenantSource(built), tenantId: built.tenantId, library, configs: override,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'gate.requested') {
      queueMicrotask(() => { void session.answer({kind: 'gate', gateId: op.gateId, answer: answers.gate ?? 'approved', digest: op.action.digest}); });
    } else if (op.op === 'input.requested' && op.kind === 'attest') {
      const met = answers.attest?.[op.criterionId] ?? true;
      queueMicrotask(() => { void session.answer({kind: 'attest', requestId: op.requestId, met, note: 'Answered in the test.'}); });
    } else if (op.op === 'input.requested' && op.kind === 'fields') {
      queueMicrotask(() => {
        void session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'The records support this value.'}))});
      });
    }
  });
  const result = await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: jobId,
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], outcome: result.outcome, reason: session.stopReason ?? result.reason, session};
}

export const indexOfOp = (ops: readonly Op[], test: (op: Op) => boolean): number => ops.findIndex(test);
