// T06 end to end (ADR 0015, the pilot): a job of three shapes joined by what a later stage
// carries. The investigation traces the customer's example to the divergence that let the
// outreach start; the screen holds the known failures back and keeps the new prospects eligible;
// the change suppresses exactly the enrollments the screen held back and holds the rest. The
// staged truth is written by hand from the records the scenario placed.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob} from '../server/runtime.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {checkStaged, type Failure, type HarnessContext, type RunResult} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const source = createTenantSource(tenant);
const ctx: HarnessContext = {origin: 'http://in-process', tenant, library, stageConfigs};
const scenario = tenant.scenarios.find((entry) => entry.jobId === 'T06')!;
const job = library.find((entry) => entry.jobId === 'T06')!;

// Run T06 in process with a stub decision model, playing the operator: approve the gate and
// attest the statement only a person can confirm. Nothing is sent.
async function runT06(): Promise<RunResult> {
  const session = new JobSession('job-t06-test', 'cap', {
    tenant: source, tenantId: tenant.tenantId, library, configs: stageConfigs,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'gate.requested') setImmediate(() => session.answer({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest}));
    if (op.op === 'input.requested' && op.kind === 'attest') setImmediate(() => session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Sales and CS have the correction.'}));
  });
  await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: 'T06',
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops as Op[], asked: []};
}


// The record a carried row is about (its enrollment) and an account the same row also cites:
// the checker cannot tell the two apart (ADR 0015, "what the checker cannot hold").
const citedOf = (result: RunResult) => {
  const carried = result.ops.find((op) => op.op === 'stage.carried' && op.as === 'targets');
  if (!carried || carried.op !== 'stage.carried') throw new Error('no carried targets');
  const receipts = carried.items[0]!.receipts.map((receipt) => receipt.recordId ?? '');
  return {
    account: receipts.find((id) => id.startsWith('acct-'))!,
    enrollment: receipts.find((id) => id.startsWith('enr-'))!,
  };
};

const rulesOf = (ops: readonly Op[]): string[] =>
  [...new Set(checkStream(ops, {library, stageConfigs}).map((violation) => violation.rule))].sort();

describe('T06 · Contain outreach to an existing customer', () => {
  test('the job ends done, every stage equals its truth and the carries equal theirs', async () => {
    const result = await runT06();
    const failures: Failure[] = [];
    checkStaged(ctx, 'T06', result, failures, {requireDecisionMatch: false});
    assert.deepEqual(failures, []);
    const ended = result.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.equal(ended.outcome, 'done');
    assert.ok(ended.criteria.every((criterion) => criterion.met), 'every criterion is met');
    assert.deepEqual(rulesOf(result.ops), [], 'checkStream is clean, carry-matches-source included');
    // The stream shows what the change took from the screen, and the screen held the example back.
    const carried = result.ops.filter((op) => op.op === 'stage.carried');
    assert.deepEqual(carried.map((op) => (op.op === 'stage.carried' ? op.as : '')), ['targets', 'controls']);
    const rows = result.ops.filter((op) => op.op === 'rows.resolved').flatMap((op) => (op.op === 'rows.resolved' ? op.rows : []));
    const example = rows.find((row) => row.key === 'Wrenfield Fabrication — Sandusky');
    assert.equal(example?.disposition, 'withhold', 'the example registrant is held back');
  });

  test('the change writes exactly the enrollments the screen held back', async () => {
    const result = await runT06();
    const gate = result.ops.find((op) => op.op === 'gate.requested');
    assert.ok(gate && gate.op === 'gate.requested');
    if (gate?.op !== 'gate.requested') return;
    const writes = gate.preview.writes;
    assert.equal(writes.length, 2, 'two held-back registrants, two writes');
    assert.ok(writes.every((write) => write.object === 'enrollment' && write.field === 'status' && write.after === 'removed'));
    const controls = gate.controls ?? [];
    assert.equal(controls.length, 1, 'the one registrant the screen kept eligible is held');
    assert.ok(controls.every((control) => control.object === 'enrollment' && control.field === 'status' && control.value === 'active'));
  });

  test('a stream whose change writes a registrant the screen kept eligible fails carry-matches-source', async () => {
    const result = await runT06();
    // The control's enrollment is written as well as the targets'.
    const mutated = result.ops.map((op) => {
      if (op.op !== 'gate.requested') return op;
      const control = (op.controls ?? [])[0]!;
      const written = {object: 'enrollment', recordId: control.recordId, field: 'status', before: 'active', after: 'removed'} as const;
      return {
        ...op,
        // The control's own enrollment is written too, so the gate no longer declares it as a control.
        preview: {writes: [...op.preview.writes, written]},
        wayBackWrites: {writes: [...(op.wayBackWrites?.writes ?? []), {object: written.object, recordId: written.recordId, field: written.field, before: written.after, after: written.before}]},
        controls: (op.controls ?? []).filter((entry) => entry.recordId !== control.recordId),
      };
    });
    const rules = [...new Set(checkStream(mutated, {library, stageConfigs}).map((violation) => violation.rule))];
    assert.ok(rules.includes('carry-matches-source'), rules.join(','));
    const message = checkStream(mutated, {library, stageConfigs}).find((violation) => violation.rule === 'carry-matches-source')!.message;
    assert.match(message, /which no carried target cites/);
  });

  test('a stream whose carry leaves out a held-back row fails carry-matches-source', async () => {
    const result = await runT06();
    // The second held-back registrant is missing from what the change carried.
    const mutated = result.ops.map((op) => {
      if (op.op !== 'stage.carried' || op.as !== 'targets') return op;
      return {...op, items: op.items.slice(0, 1)};
    });
    const found = checkStream(mutated, {library, stageConfigs}).filter((violation) => violation.rule === 'carry-matches-source');
    assert.ok(found.some((violation) => /Wrenfield Industrial.*out of part targets/.test(violation.message)), found.map((violation) => violation.message).join(' | '));
  });

  test('a write on a record a target cites but is not about is refused by the staged truth', async () => {
    // The reviewer's probe: the first gate write moves from the enrollment the row is about to
    // the account the row also cites. The stream rule cannot tell the two apart (ADR 0015,
    // "what the checker cannot hold"); the staged truth's writes hold it.
    const result = await runT06();
    const moved = result.ops.map((op) => {
      if (op.op !== 'gate.requested') return op;
      const first = op.preview.writes[0]!;
      const to = {object: 'enrollment', recordId: citedOf(result).account, field: 'status', before: 'active', after: 'removed'};
      return {
        ...op,
        preview: {writes: [to, ...op.preview.writes.slice(1)]},
        wayBackWrites: {writes: [{...to, before: to.after, after: to.before}, ...(op.wayBackWrites?.writes ?? []).slice(1)]},
      };
    });
    const carried = checkStream(moved, {library, stageConfigs}).filter((violation) => violation.rule === 'carry-matches-source');
    assert.deepEqual(carried.map((violation) => violation.message), [], 'the stream rule cannot tell a target\'s member from another record it cites');
    const failures: Failure[] = [];
    checkStaged(ctx, 'T06', {ops: moved, asked: []}, failures, {requireDecisionMatch: false});
    assert.ok(failures.some((failure) => /the preview does not write enrollment/.test(failure.what)), failures.map((failure) => failure.what).join(' | '));
  });

  test('a target written on two records is refused by carry-matches-source', async () => {
    const result = await runT06();
    const doubled = result.ops.map((op) => {
      if (op.op !== 'gate.requested') return op;
      const also = {object: 'enrollment', recordId: citedOf(result).account, field: 'status', before: 'active', after: 'removed'};
      return {
        ...op,
        preview: {writes: [...op.preview.writes, also]},
        wayBackWrites: {writes: [...(op.wayBackWrites?.writes ?? []), {...also, before: also.after, after: also.before}]},
      };
    });
    const carried = checkStream(doubled, {library, stageConfigs}).filter((violation) => violation.rule === 'carry-matches-source');
    assert.ok(carried.some((violation) => /writes carried target .* on 2 records/.test(violation.message)), carried.map((violation) => violation.message).join(' | '));
  });

  test('a write on an object the targets do not name is refused by carry-matches-source', async () => {
    const result = await runT06();
    const elsewhere = result.ops.map((op) => {
      if (op.op !== 'gate.requested') return op;
      const first = op.preview.writes[0]!;
      const to = {...first, object: 'account'};
      return {
        ...op,
        preview: {writes: [to, ...op.preview.writes.slice(1)]},
        wayBackWrites: {writes: [{...to, before: to.after, after: to.before}, ...(op.wayBackWrites?.writes ?? []).slice(1)]},
      };
    });
    const carried = checkStream(elsewhere, {library, stageConfigs}).filter((violation) => violation.rule === 'carry-matches-source');
    assert.ok(carried.some((violation) => /is not a enrollment place/.test(violation.message)), carried.map((violation) => violation.message).join(' | '));
  });

  test('an empty selection stops the job with the stage, the part and the take', async () => {
    // The screen holds nothing back, so the change has nothing to carry: the job stops.
    const wide = JSON.parse(JSON.stringify(stageConfigs)) as typeof stageConfigs;
    wide.T06!.s3!.carry = [
      {as: 'targets', from: 's2', take: {kind: 'rows', dispositions: ['send']}},
      {as: 'controls', from: 's2', take: {kind: 'rows', dispositions: ['exclude']}},
    ];
    const session = new JobSession('job-t06-empty', 'cap', {
      tenant: source, tenantId: tenant.tenantId, library, configs: wide,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {},
      now: () => 0,
    });
    session.onOp((op) => {
      if (op.op === 'gate.requested') setImmediate(() => session.answer({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest}));
      if (op.op === 'input.requested' && op.kind === 'attest') setImmediate(() => session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered.'}));
    });
    const result = await runJob(session, {
      request: scenario.request,
      material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
      libraryJob: 'T06',
    }, {job, match: null, nearest: [], refused: false});
    assert.equal(result.outcome, 'stopped');
    const ended = session.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended');
    if (ended?.op !== 'job.ended') return;
    assert.match(String(ended.reason), /Stage s3 took no rows with disposition exclude from s2/);
    assert.ok(!session.ops.some((op) => op.op === 'gate.requested'), 'nothing was previewed');
  });
});