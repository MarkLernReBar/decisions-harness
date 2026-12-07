// The change jobs' review findings F1, F2, F4, F5, F6 and F7 (batch D1, fix worker d1a): the
// gate stage after the hand-off (F1), the replacement's state (F2), a column write held to the
// Asset schema (F4), the credential restore's states (F5, F6) and the channel the table names
// (F7). Each test fails on the code before its fix.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {checkStream, classifyRun} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import type {Tenant} from '../server/tenant/model.ts';
import {configs, freshTenant, library, runChange, setMaterialCell} from './support/change-run.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, type GateRecord} from '../server/runtime.ts';
import {settleStage} from '../server/criteria.ts';
import {planChange, readbackChange, replayChange} from '../server/engines/change.ts';
import {createSandbox} from '../server/sandbox.ts';
import {libraryProgram} from '../src/contracts/library.ts';

const at = (ops: readonly Op[], test: (op: Op) => boolean): number => ops.findIndex(test);
const gateOf = (ops: readonly Op[]) => ops.find((op): op is Extract<Op, {op: 'gate.requested'}> => op.op === 'gate.requested');
const writtenNothing = (run: {ops: readonly Op[]; session: {sandbox: {changeLog(): readonly unknown[]}}}): void => {
  assert.ok(!run.ops.some((op) => op.op === 'write.applied'), 'no write was applied');
  assert.deepEqual(run.session.sandbox.changeLog(), [], 'the sandbox is unchanged');
};

describe('F1: T10 retires the report after the users are told', () => {
  test('the hand-off and the attestation come before the gate, and the gate and write are in s2', async () => {
    const run = await runChange('T10');
    assert.equal(run.outcome, 'done');
    const handoff = at(run.ops, (op) => op.op === 'handoff.prepared');
    const c2 = at(run.ops, (op) => op.op === 'criterion.checked' && op.criterionId === 'T10.c2');
    const gate = at(run.ops, (op) => op.op === 'gate.requested');
    const applied = at(run.ops, (op) => op.op === 'write.applied');
    const s2 = at(run.ops, (op) => op.op === 'stage.started' && op.stageId === 'T10.s2');
    assert.ok(handoff >= 0 && c2 >= 0 && gate >= 0 && applied >= 0 && s2 >= 0, 'every op is on the stream');
    assert.ok(handoff < gate, 'handoff.prepared comes before gate.requested');
    assert.ok(c2 < gate, 'the c2 criterion.checked comes before gate.requested');
    assert.ok(s2 < gate && gate < applied, 'the gate and the write are in s2');
    assert.equal(gateOf(run.ops)!.stageId, 'T10.s2');
    assert.deepEqual(checkStream(run.ops, {library, stageConfigs: configs}), []);
    assert.equal(classifyRun(run.ops, {library, stageConfigs: configs}).run, 'decision-led');
  });

  test('an attestation of "no" on c2 stops the job before any gate, with nothing written', async () => {
    const run = await runChange('T10', {attest: {'T10.c2': false}});
    assert.equal(run.outcome, 'stopped');
    assert.ok(!run.ops.some((op) => op.op === 'gate.requested'), 'no gate was requested');
    assert.match(run.reason ?? '', /T10\.c2/, 'the reason names the unmet criterion');
    assert.match(run.reason ?? '', /nothing was written/i);
    writtenNothing(run);
  });

  test('a declined gate still stops with nothing written, and the gate is in s2', async () => {
    const run = await runChange('T10', {gate: 'declined'});
    assert.equal(run.outcome, 'stopped');
    assert.equal(gateOf(run.ops)?.stageId, 'T10.s2');
    writtenNothing(run);
  });

  test('the hand-off tells users the replacement by name, read from the records', async () => {
    const run = await runChange('T10');
    const handoff = run.ops.find((op): op is Extract<Op, {op: 'handoff.prepared'}> => op.op === 'handoff.prepared')!;
    const opened = run.ops.find((op): op is Extract<Op, {op: 'region.opened'}> => op.op === 'region.opened' && op.region.regionId === handoff.regionId)!;
    assert.equal(opened.region.kind, 'table', 'the hand-off reads the table of the assets and their replacements');
    assert.ok(opened.region.fields?.includes('Replacement'), 'the table has a Replacement column');
    const rows = run.ops.find((op): op is Extract<Op, {op: 'rows.resolved'}> => op.op === 'rows.resolved' && op.regionId === handoff.regionId)!;
    const names = rows.rows.map((row) => row.cells.join('|')).join('\n');
    assert.match(names, /Pipeline by implementation \(legacy\)/);
    assert.match(names, /Implementation dashboard/);
    assert.ok(!/asset-\d+/.test(names), 'no record id stands in for a name');
  });

  test('a policy without a gate stage keeps its gate in its own stage', async () => {
    const run = await runChange('A09');
    assert.equal(gateOf(run.ops)?.stageId, 'A09.s1');
  });

  test('the contract orders the policy stage, the gate stage and the readback stage', () => {
    const parse = (edit: (copy: StageConfigs) => void): ReturnType<typeof StageConfigs.safeParse> => {
      const copy = structuredClone(configs);
      edit(copy);
      return StageConfigs.safeParse(copy);
    };
    const t10 = (copy: StageConfigs) => copy.T10!.s1!.change as {gate?: string; readback: string};
    assert.equal(t10(configs).gate, 's2', 'T10 gates in s2');
    assert.equal(parse(() => {}).success, true);
    // A gate before the policy stage.
    const early = parse((copy) => { copy.T10!.s2!.change = {...(copy.T10!.s1!.change as object), gate: 's1', readback: 's2'} as never; delete copy.T10!.s1!.change; });
    assert.equal(early.success, false);
    // A readback before the gate.
    const late = parse((copy) => { t10(copy).readback = 's1'; });
    assert.equal(late.success, false);
    // A gate stage that has no configuration.
    const missing = parse((copy) => { t10(copy).gate = 's9'; });
    assert.equal(missing.success, false);
  });
});

describe('F2: T10 accepts only an active replacement', () => {
  test('a material naming the failing dashboard stops before the gate, with nothing written', async () => {
    const built = freshTenant();
    setMaterialCell(built, 'T10', 'Implementation dashboard', 'Routed-lead dashboard (failing)');
    const run = await runChange('T10', {}, built);
    assert.equal(run.outcome, 'stopped');
    assert.match(run.reason ?? '', /The replacement "Routed-lead dashboard \(failing\)" is failed, not active\./);
    assert.ok(!run.ops.some((op) => op.op === 'gate.requested'), 'no gate was requested');
    writtenNothing(run);
  });

  test('the normal T10 run stays done', async () => {
    assert.equal((await runChange('T10')).outcome, 'done');
  });
});

// The id A09's material resumes the first writer at: the first deal closed since the pause.
const firstResumeId = (built: Tenant): string => built.scenarios.find((entry) => entry.jobId === 'A09')!.material[0]!.text.split('\n')[1]!.split(',')[1]!;

describe('F4: a column write is held to the Asset schema', () => {
  test('M12 with region Narnia stops before the gate, naming the field and the value', async () => {
    const built = freshTenant();
    setMaterialCell(built, 'M12', 'emea', 'Narnia');
    const run = await runChange('M12', {}, built);
    assert.equal(run.outcome, 'stopped');
    assert.match(run.reason ?? '', /region/);
    assert.match(run.reason ?? '', /Narnia/);
    assert.ok(!run.ops.some((op) => op.op === 'gate.requested'), 'no gate was requested');
    writtenNothing(run);
  });

  test('A09 with cursor 1001 writes the text "1001", not the number 1001', async () => {
    const built = freshTenant();
    setMaterialCell(built, 'A09', firstResumeId(built), '1001');
    const run = await runChange('A09', {}, built);
    // The gate previews the string; the first resumed batch is read from the records, and no closed
    // deal is called 1001, so A09.c1 is unmet and names it (F3).
    assert.equal(run.outcome, 'failed');
    const c1 = run.ops.find((op) => op.op === 'criterion.checked' && op.criterionId === 'A09.c1');
    assert.ok(c1?.op === 'criterion.checked' && !c1.met && /1001, which is no closed deal/.test(c1.note ?? ''), 'A09.c1 is unmet: ' + JSON.stringify(c1));
    const write = gateOf(run.ops)!.preview.writes.find((entry) => entry.field === 'cursor' && entry.after === '1001');
    assert.ok(write, 'the cursor is written as the string "1001": ' + JSON.stringify(gateOf(run.ops)!.preview.writes.map((entry) => entry.after)));
    assert.equal(typeof write.after, 'string');
  });

  test('A09 with a cursor the Asset schema rejects stops before the gate, naming the field and the value', async () => {
    const built = freshTenant();
    setMaterialCell(built, 'A09', firstResumeId(built), 'x'.repeat(201));
    const run = await runChange('A09', {}, built);
    assert.equal(run.outcome, 'stopped');
    assert.match(run.reason ?? '', /cursor/);
    assert.match(run.reason ?? '', /xxxxxxxxxx/);
    assert.ok(!run.ops.some((op) => op.op === 'gate.requested'), 'no gate was requested');
    writtenNothing(run);
  });
});

describe('F5: A10 restores a credential only from the state the policy names', () => {
  test('a retired credential stops before the gate', async () => {
    const built = freshTenant();
    built.assets.find((asset) => asset.name === 'Lead writeback service account')!.state = 'retired';
    const run = await runChange('A10', {}, built);
    assert.equal(run.outcome, 'stopped');
    assert.match(run.reason ?? '', /Lead writeback service account.*is retired, not failed/);
    writtenNothing(run);
  });

  test('a skipped interrupted item stops before the gate', async () => {
    const built = freshTenant();
    built.workItems.find((item) => item.name === 'Wexley Industries lead writeback')!.state = 'skipped';
    const run = await runChange('A10', {}, built);
    assert.equal(run.outcome, 'stopped');
    assert.match(run.reason ?? '', /Wexley Industries lead writeback.*is skipped, not pending/);
    writtenNothing(run);
  });

  test('the normal run stays done', async () => {
    assert.equal((await runChange('A10')).outcome, 'done');
  });

  test('the contract types the item state and requires the states the restore is from', () => {
    const copy = structuredClone(configs);
    const policy = copy.A10!.s1!.change as unknown as {itemState: string; from?: unknown};
    assert.deepEqual(policy.from, {credential: 'failed', item: 'pending'});
    policy.itemState = 'replaied';
    assert.equal(StageConfigs.safeParse(copy).success, false, 'a typo in the item state is refused');
    const without = structuredClone(configs);
    delete (without.A10!.s1!.change as unknown as {from?: unknown}).from;
    assert.equal(StageConfigs.safeParse(without).success, false, 'the states are required');
  });
});

describe('F6: A10 words each item it left with its own state', () => {
  test('a left item that is skipped is not called pending', async () => {
    const built = freshTenant();
    built.workItems.find((item) => item.name === 'Harlow Fabrication lead writeback')!.state = 'skipped';
    const source = createTenantSource(built);
    const session = new JobSession('job-review', 'cap', {
      tenant: source, tenantId: built.tenantId, library, configs,
      model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
      stream: async function* () {}, now: () => 0,
    });
    const scenario = built.scenarios.find((entry) => entry.jobId === 'A10')!;
    const policy = configs.A10!.s1!.change!;
    const sandbox = createSandbox(source, built.tenantId);
    const plan = planChange({policy, stageId: 'A10.s1', material: scenario.material, request: scenario.request, tenant: source, tenantId: built.tenantId, sandbox});
    const {replay} = replayChange(sandbox, plan);
    sandbox.apply(plan.writeSet);
    const record: GateRecord = {gateId: 'gate-a10-s1', stageId: 'A10.s1', writeSet: plan.writeSet, controls: plan.controls, digest: 'sha256:review', replay, answer: 'approved', applied: plan.writeSet.writes.length, readback: readbackChange(sandbox, plan.writeSet, plan.controls)};
    session.gates.set(record.gateId, record);
    const job = library.find((entry) => entry.jobId === 'A10')!;
    session.write({op: 'job.framed', frame: {jobId: 'job-a10', tenantId: built.tenantId, trigger: job.trigger, request: 'A criteria-level test session.', material: [], libraryJob: 'A10', doneWhen: libraryProgram(job).criteria}, by: {kind: 'code'}} as Op);
    session.write({op: 'program.set', program: {programId: 'program-a10', source: 'library', libraryJob: 'A10', stages: libraryProgram(job).stages}, reason: 'Seeded for the criteria-level test.', by: {kind: 'code'}} as Op);
    session.onOp((op) => {
      if (op.op === 'input.requested' && op.kind === 'fields') {
        queueMicrotask(() => { void session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'Asked.'}))}); });
      }
    });
    await settleStage(session, {stageId: 'A10.s2', checks: ['A10.c2'], shape: 'change'}, configs.A10!.s2!, {criteria: libraryProgram(job).criteria, results: new Map(), session});
    const disposition = session.ops.flatMap((op) => (op.op === 'fields.recorded' ? op.values : [])).find((value) => value.field === 'disposition');
    assert.ok(disposition, 'the disposition was recorded from the records');
    assert.match(disposition.value, /Harlow Fabrication lead writeback.*skipped/);
    assert.ok(!/Left \d+ pending/.test(disposition.value), 'no item is called pending without being pending: ' + disposition.value);
  });
});

describe('F7: E07 holds the table\'s channel to the asset\'s system', () => {
  test('a table naming the channel email-blast stops before the gate, with nothing written', async () => {
    const built = freshTenant();
    setMaterialCell(built, 'E07', 'sequencer', 'email-blast');
    const run = await runChange('E07', {}, built);
    assert.equal(run.outcome, 'stopped');
    assert.match(run.reason ?? '', /email-blast/);
    assert.match(run.reason ?? '', /sequencer/);
    assert.ok(!run.ops.some((op) => op.op === 'gate.requested'), 'no gate was requested');
    writtenNothing(run);
  });

  test('the normal E07 run stays done', async () => {
    assert.equal((await runChange('E07')).outcome, 'done');
  });
});

describe('the stream checker holds the gate to its stage and to the criteria before it', () => {
  const rulesOf = (ops: readonly unknown[]): string[] => checkStream(ops, {library, stageConfigs: configs}).filter((violation) => violation.rule === 'gate-stage').map((violation) => violation.message);

  test('the real T10 streams, approved and declined, are clean', async () => {
    for (const gate of ['approved', 'declined'] as const) {
      const run = await runChange('T10', {gate});
      assert.deepEqual(checkStream(run.ops, {library, stageConfigs: configs}), [], gate);
    }
  });

  test('a stream that gates over an unmet c2 is flagged', async () => {
    const run = await runChange('T10');
    const ops = run.ops.map((op) => (op.op === 'criterion.checked' && op.criterionId === 'T10.c2' ? {...op, met: false} : op));
    const found = rulesOf(ops);
    assert.ok(found.some((message) => /T10\.c2 was checked met/.test(message)), found.join(' | '));
  });

  test('a stream that gates before c2 was checked at all is flagged', async () => {
    const run = await runChange('T10');
    const ops = run.ops.filter((op) => !(op.op === 'criterion.checked' && op.criterionId === 'T10.c2'));
    assert.ok(rulesOf(ops).some((message) => /T10\.c2/.test(message)));
  });

  test('a gate requested in the policy stage, and a write applied there, are flagged', async () => {
    const run = await runChange('T10');
    const early = run.ops.map((op) => (op.op === 'gate.requested' ? {...op, stageId: 'T10.s1'} : op));
    assert.ok(rulesOf(early).some((message) => /requested in T10\.s1; the policy at T10\.s1 gates at T10\.s2/.test(message)));
    // Move the s2 start after the write, so the write sits in s1.
    const startS2 = run.ops.findIndex((op) => op.op === 'stage.started' && op.stageId === 'T10.s2');
    const applied = run.ops.findIndex((op) => op.op === 'write.applied');
    const moved = [...run.ops.slice(0, startS2), ...run.ops.slice(startS2 + 1, applied + 1), run.ops[startS2]!, ...run.ops.slice(applied + 1)];
    assert.ok(rulesOf(moved).some((message) => /A write is applied in T10\.s1/.test(message)));
  });
});

describe('a hand-off reads only a region its stage opens', () => {
  const parse = (edit: (copy: StageConfigs) => void) => {
    const copy = structuredClone(configs);
    edit(copy);
    return StageConfigs.safeParse(copy);
  };
  const messages = (result: ReturnType<typeof StageConfigs.safeParse>): string => (result.success ? '' : result.error.issues.map((issue) => issue.message).join(' | '));

  test('a table from a change stage whose gate is in its own stage is refused, naming the change policy', () => {
    const result = parse((copy) => { copy.A09!.s1!.handoffs = [{criterion: 'c1', recipients: ['the owner'], from: 's1', region: 'table'}]; });
    assert.equal(result.success, false);
    assert.match(messages(result), /A table comes from a change policy only when its gate is in a later stage; A09\.s1/);
    assert.ok(!/define policy\.$/.test(messages(result)));
  });

  test('a write-set from a change stage whose gate is later is refused', () => {
    const result = parse((copy) => { copy.T10!.s1!.handoffs = [{criterion: 'c1', recipients: ['users'], from: 's1', region: 'write-set'}]; });
    assert.equal(result.success, false);
    assert.match(messages(result), /A write-set comes from the stage that requests the gate; the change policy at T10\.s1 gates at T10\.s2/);
  });

  test('T10\'s table hand-off and A05\'s write-set hand-off are accepted', () => {
    assert.equal(parse(() => {}).success, true);
  });
});
