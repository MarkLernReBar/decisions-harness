// F3: four change criteria name records beyond the asset the change writes, and each is now met
// only by reading those records from the sandbox after the write (E12.c2 the previously affected
// cohort, A09.c1 the first resumed batch, M12.c1 the real records, E07.c1 the intended records).
// Each job's normal run ends done with its records listed on the stage that checks the criterion
// and cited by the criterion. A planted negative per job changes one material value or one record
// and shows the criterion unmet, with the ids at fault, while the gate's own readback still matches
// (which is why the criterion was met before: it read only the asset).
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {checkStream} from '../src/contracts/boundary.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {buildTenant} from '../server/tenant/world.ts';
import type {Tenant} from '../server/tenant/model.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, runJob} from '../server/runtime.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));

const fresh = (): Tenant => buildTenant('phase-1', 'tenant-a');

interface Run {
  ops: Op[];
  outcome: string;
  reason?: string;
}

async function runOn(jobId: string, built: Tenant, override: StageConfigs = configs): Promise<Run> {
  const scenario = built.scenarios.find((entry) => entry.jobId === jobId)!;
  const job = library.find((entry) => entry.jobId === jobId)!;
  const session = new JobSession('job-' + jobId, 'cap', {
    tenant: createTenantSource(built), tenantId: built.tenantId, library, configs: override,
    model: {probability: async () => ({probability: 0, model: 'stub'}), rank: async () => []},
    stream: async function* () {},
    now: () => 0,
  });
  session.onOp((op) => {
    if (op.op === 'gate.requested') {
      queueMicrotask(() => { void session.answer({kind: 'gate', gateId: op.gateId, answer: 'approved', digest: op.action.digest}); });
    } else if (op.op === 'input.requested' && op.kind === 'attest') {
      queueMicrotask(() => { void session.answer({kind: 'attest', requestId: op.requestId, met: true, note: 'Answered in the test.'}); });
    } else if (op.op === 'input.requested' && op.kind === 'fields') {
      queueMicrotask(() => { void session.answer({kind: 'fields', requestId: op.requestId, values: (op.fields ?? []).map((field) => ({field, value: 'The records support this value.'})) }); });
    }
  });
  const result = await runJob(session, {
    request: scenario.request,
    material: scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text})),
    libraryJob: jobId,
  }, {job, match: null, nearest: [], refused: false});
  return {ops: session.ops, outcome: result.outcome, reason: result.reason};
}

const checked = (run: Run, criterionId: string) => {
  const op = run.ops.find((entry): entry is Extract<Op, {op: 'criterion.checked'}> => entry.op === 'criterion.checked' && entry.criterionId === criterionId);
  assert.ok(op, criterionId + ' was checked');
  return op;
};

// The records region the stage that checks the criterion opens, with every receipt its rows cite.
const regionOf = (run: Run, stageId: string) => {
  const opened = run.ops.find((op): op is Extract<Op, {op: 'region.opened'}> => op.op === 'region.opened' && op.stageId === stageId && op.region.regionId === stageId + '-records');
  const rows = run.ops.filter((op): op is Extract<Op, {op: 'rows.resolved'}> => op.op === 'rows.resolved' && op.regionId === stageId + '-records').flatMap((op) => op.rows);
  return {opened, rows, receipts: new Set(rows.flatMap((row) => (row.receipts ?? []).flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : []))))};
};

const cell = (built: Tenant, jobId: string, text: string, replacement: string): void => {
  const material = built.scenarios.find((entry) => entry.jobId === jobId)!.material[0]!;
  assert.ok(material.text.includes(text), jobId + ' material holds ' + text);
  material.text = material.text.replace(text, replacement);
};

const truthReads = (built: Tenant, jobId: string, criterionId: string): readonly string[] => {
  const truth = built.scenarios.find((entry) => entry.jobId === jobId)!.groundTruth;
  assert.equal(truth.shape, 'change');
  if (truth.shape !== 'change') return [];
  return truth.reads!.find((entry) => entry.criterionId === criterionId)!.recordIds;
};

const REGIONS: Record<string, string> = {E12: 'E12.s2', A09: 'A09.s1', M12: 'M12.s2', E07: 'E07.s2'};
const CRITERIA: Record<string, string> = {E12: 'E12.c2', A09: 'A09.c1', M12: 'M12.c1', E07: 'E07.c1'};

describe('four change criteria read the records they name (F3)', () => {
  for (const jobId of ['E12', 'A09', 'M12', 'E07']) {
    test(jobId + ' normal run: done, the records are listed and the criterion cites them', async () => {
      const built = fresh();
      const run = await runOn(jobId, built);
      assert.equal(run.outcome, 'done', jobId + ' ended ' + run.outcome + ' ' + (run.reason ?? ''));
      const criterion = checked(run, CRITERIA[jobId]!);
      assert.equal(criterion.met, true, criterion.note);
      assert.deepEqual(checkStream(run.ops, {library, stageConfigs: configs}), []);
      const region = regionOf(run, REGIONS[jobId]!);
      assert.ok(region.opened && region.rows.length > 0, jobId + ' opened a records region on ' + REGIONS[jobId]);
      const cited = new Set(criterion.evidence.flatMap((receipt) => (receipt.recordId ? [receipt.recordId] : [])));
      for (const id of truthReads(built, jobId, CRITERIA[jobId]!.split('.')[1]!)) {
        assert.ok(region.receipts.has(id), jobId + ' lists ' + id + ' in its region');
        assert.ok(cited.has(id), jobId + ' cites ' + id + ' as evidence');
      }
      // The criterion cites the records, not only the gate.
      assert.ok(criterion.evidence.some((receipt) => receipt.sourceId === 'tenant'), jobId + ' cites a tenant record');
    });
  }

  test('E12: re-checking from past the first stale row leaves the cohort unchecked, and names that row', async () => {
    const built = fresh();
    const cohort = built.priorCohorts.find((entry) => entry.name === 'Trial cohort')!;
    const members = [...cohort.memberAccountIds].sort();
    const stale = members[3]!;
    // The material re-checks from the member after the stale one.
    cell(built, 'E12', stale, members[4]!);
    const run = await runOn('E12', built);
    const c1 = checked(run, 'E12.c1');
    assert.equal(c1.met, true, 'the gate reads the written refresh back, so c1 stays met');
    const c2 = checked(run, 'E12.c2');
    assert.equal(c2.met, false, 'E12.c2 must not be met: ' + c2.note);
    assert.match(c2.note ?? '', new RegExp(stale + ' \\(stale\\)'), 'the note names the stale member');
    assert.ok(c2.evidence.some((receipt) => receipt.recordId === stale), 'the evidence cites the stale member');
    assert.equal(run.outcome, 'failed');
    assert.match(run.reason ?? '', /E12\.c2/);
    assert.deepEqual(checkStream(run.ops, {library, stageConfigs: configs}), []);
  });

  test('E12: a member whose row is missing and sits before the cursor is named as missing', async () => {
    const built = fresh();
    const cohort = built.priorCohorts.find((entry) => entry.name === 'Trial cohort')!;
    const members = [...cohort.memberAccountIds].sort();
    // The first member loses its row, so it is affected and sits before the stale one.
    const missing = members[0]!;
    built.cohortMemberships.splice(built.cohortMemberships.findIndex((row) => row.cohortId === cohort.id && row.accountId === missing), 1);
    const run = await runOn('E12', built);
    const c2 = checked(run, 'E12.c2');
    assert.equal(c2.met, false, c2.note);
    assert.match(c2.note ?? '', new RegExp(missing + ' \\(missing\\)'));
  });

  test('A09: a cursor that skips deals closed during the pause leaves them unreached, and names them', async () => {
    const built = fresh();
    // The material resumes the close sync at the first deal closed since the pause; resume it at
    // the last one instead, so every deal before it is skipped.
    const first = built.scenarios.find((entry) => entry.jobId === 'A09')!.material[0]!.text.split('\n')[1]!.split(',')[1]!;
    const last = 'opp-a09-ns-05';
    cell(built, 'A09', first, last);
    const run = await runOn('A09', built);
    const c1 = checked(run, 'A09.c1');
    assert.equal(c1.met, false, 'A09.c1 must not be met: ' + c1.note);
    assert.match(c1.note ?? '', new RegExp('resumes at ' + last + ' and never reaches \\d+ deal\\(s\\) closed since the pause: ' + first));
    assert.ok(c1.evidence.some((receipt) => receipt.recordId === first));
    assert.equal(run.outcome, 'failed');
    assert.deepEqual(checkStream(run.ops, {library, stageConfigs: configs}), []);
  });

  test('A09: a cursor that repeats a deal sent before the pause reaches it twice, and names it', async () => {
    const built = fresh();
    const sentBefore = 'opp-a09-ns-02';
    const firstSince = built.scenarios.find((entry) => entry.jobId === 'A09')!.material[0]!.text.split('\n')[1]!.split(',')[1]!;
    cell(built, 'A09', firstSince, sentBefore);
    const run = await runOn('A09', built);
    const c1 = checked(run, 'A09.c1');
    assert.equal(c1.met, false, 'A09.c1 must not be met: ' + c1.note);
    assert.match(c1.note ?? '', new RegExp('already sent before the pause: ' + sentBefore));
    assert.ok(c1.evidence.some((receipt) => receipt.recordId === sentBefore));
  });

  test('M12: a pilot written to a region whose leads do not follow the rule is unmet, naming them', async () => {
    const built = fresh();
    cell(built, 'M12', 'emea', 'apac');
    const run = await runOn('M12', built);
    const c1 = checked(run, 'M12.c1');
    assert.equal(c1.met, false, 'M12.c1 must not be met: ' + c1.note);
    assert.match(c1.note ?? '', /lead-m12-apac-01/);
    assert.match(c1.note ?? '', /lead-m12-apac-02/);
    // The pilot rep works in EMEA, so the rule cannot be followed by a rep in APAC either.
    assert.match(c1.note ?? '', /works in emea, not in apac/);
    assert.ok(c1.evidence.some((receipt) => receipt.recordId === 'lead-m12-apac-01'));
    assert.equal(run.outcome, 'failed');
    assert.deepEqual(checkStream(run.ops, {library, stageConfigs: configs}), []);
  });

  test('M12: one lead in the pilot region owned by someone other than the pilot rep is named', async () => {
    const built = fresh();
    const lead = built.leads.find((entry) => entry.id === 'lead-m12-emea-02')!;
    lead.ownerUserId = null;
    const run = await runOn('M12', built);
    const c1 = checked(run, 'M12.c1');
    assert.equal(c1.met, false, c1.note);
    assert.match(c1.note ?? '', /1 of 3 lead\(s\) since the approval do not follow Inbound acceptance pilot/);
    assert.match(c1.note ?? '', /lead-m12-emea-02/);
    assert.doesNotMatch(c1.note ?? '', /lead-m12-emea-01/);
  });

  test('E07: an audience member who may be contacted and holds no enrollment is named', async () => {
    const built = fresh();
    const removed = built.enrollments.find((entry) => entry.id === 'enr-e07-02')!;
    built.enrollments.splice(built.enrollments.indexOf(removed), 1);
    const run = await runOn('E07', built);
    const c1 = checked(run, 'E07.c1');
    assert.equal(c1.met, false, 'E07.c1 must not be met: ' + c1.note);
    assert.match(c1.note ?? '', new RegExp('hold no active enrollment in Maintenance signal play: ' + removed.accountId));
    assert.ok(c1.evidence.some((receipt) => receipt.recordId === removed.accountId));
    assert.equal(run.outcome, 'failed');
    assert.deepEqual(checkStream(run.ops, {library, stageConfigs: configs}), []);
  });

  test('E07: a record that may not be contacted and is already active in the play is named', async () => {
    const built = fresh();
    const staged = built.enrollments.find((entry) => entry.id === 'enr-e07-01')!;
    staged.status = 'active';
    built.accounts.find((account) => account.id === staged.accountId)!.doNotContact = true;
    const run = await runOn('E07', built);
    const c1 = checked(run, 'E07.c1');
    assert.equal(c1.met, false, c1.note);
    assert.match(c1.note ?? '', new RegExp('may not be contacted hold an enrollment in Maintenance signal play: ' + staged.accountId));
  });

  test('E07: a launch that writes a version other than the one above the approved version is unmet, naming the play', async () => {
    const built = fresh();
    const altered = structuredClone(configs);
    const writes = altered.E07!.s2!.change!;
    assert.equal(writes.kind, 'asset-transition');
    if (writes.kind !== 'asset-transition') return;
    writes.writes = writes.writes.map((write) => (write.field === 'version' ? {field: 'version', from: 'constant' as const, value: 9} : write));
    const run = await runOn('E07', built, altered);
    const c1 = checked(run, 'E07.c1');
    assert.equal(c1.met, false, 'E07.c1 must not be met: ' + c1.note);
    assert.match(c1.note ?? '', /Maintenance signal play reads back version 9, not the one above the approved version 7/);
  });

  test('a job whose criterion names only the written asset is unchanged: A14 still settles from the gate', async () => {
    const built = fresh();
    const run = await runOn('A14', built);
    const readback = run.ops.filter((op): op is Extract<Op, {op: 'criterion.checked'}> => op.op === 'criterion.checked' && op.criterionId.startsWith('A14.') && /readback|c1/.test(op.criterionId));
    assert.ok(readback.length > 0 && readback.every((op) => op.met));
    assert.ok(!run.ops.some((op) => op.op === 'region.opened' && op.region.regionId.endsWith('-records')), 'A14 reads no records region');
  });
});

// Round 2: each criterion's read rests on facts the records state, and the job writes what the
// criterion says it reads (the confirm review's N1 to N9).
const gateWrites = (run: Run) => {
  const requested = run.ops.find((op): op is Extract<Op, {op: 'gate.requested'}> => op.op === 'gate.requested');
  assert.ok(requested, 'the run requested a gate');
  return requested.preview.writes;
};

const withoutCompanions = (jobId: string): StageConfigs => {
  const altered = structuredClone(configs);
  for (const config of Object.values(altered[jobId]!)) {
    if (config.change && config.change.kind === 'asset-transition') delete (config.change as {companions?: unknown}).companions;
  }
  return altered;
};

const assetNamed = (built: Tenant, name: string) => built.assets.find((entry) => entry.name === name)! as typeof built.assets[number] & {pausedAt?: string; approvedAt?: string; cohortId?: string};

describe('round 2: the job writes what the criterion reads (N1, N2)', () => {
  test('N1: the M12 gate writes the pilot rule active, and the criterion reads it active', async () => {
    const run = await runOn('M12', fresh());
    assert.equal(run.outcome, 'done', run.reason ?? '');
    const rule = gateWrites(run).find((write) => write.object === 'routing-rule');
    assert.deepEqual(rule && [rule.recordId, rule.field, rule.before, rule.after], ['rule-m12-pilot', 'active', false, true]);
    assert.match(checked(run, 'M12.c1').note ?? '', /rule-m12-pilot|Inbound acceptance pilot is active/);
  });

  test('N1: a pilot whose rule stays inactive is unmet, naming the rule', async () => {
    const run = await runOn('M12', fresh(), withoutCompanions('M12'));
    const c1 = checked(run, 'M12.c1');
    assert.equal(c1.met, false, 'M12.c1 must not be met while the rule is inactive: ' + c1.note);
    assert.match(c1.note ?? '', /Inbound acceptance pilot is not active/);
    assert.ok(c1.evidence.some((receipt) => receipt.recordId === 'rule-m12-pilot'));
  });

  test('N2: the E07 gate writes each contactable member\'s enrollment active, and the read counts only those', async () => {
    const built = fresh();
    const run = await runOn('E07', built);
    assert.equal(run.outcome, 'done', run.reason ?? '');
    const writes = gateWrites(run).filter((write) => write.object === 'enrollment');
    assert.deepEqual(writes.map((write) => write.recordId).sort(), ['enr-e07-01', 'enr-e07-02', 'enr-e07-03', 'enr-e07-04', 'enr-e07-05']);
    assert.ok(writes.every((write) => write.field === 'status' && write.before === 'paused' && write.after === 'active'));
  });

  test('N2: a launch that leaves the enrollments paused is unmet, naming them', async () => {
    const run = await runOn('E07', fresh(), withoutCompanions('E07'));
    const c1 = checked(run, 'E07.c1');
    assert.equal(c1.met, false, 'E07.c1 must not be met while every enrollment is paused: ' + c1.note);
    assert.match(c1.note ?? '', /5 intended record\(s\) hold no active enrollment in Maintenance signal play/);
    assert.ok(c1.evidence.some((receipt) => receipt.recordId === 'enr-e07-01'));
  });
});

describe('round 2: the companion writes (N1, N2) stop honestly and preview in full', () => {
  test('a member who may not be contacted keeps a paused enrollment: the launch does not write it', async () => {
    const built = fresh();
    const barred = built.enrollments.find((entry) => entry.id === 'enr-e07-03')!;
    built.accounts.find((account) => account.id === barred.accountId)!.doNotContact = true;
    const run = await runOn('E07', built);
    assert.deepEqual(gateWrites(run).filter((write) => write.object === 'enrollment').map((write) => write.recordId).sort(), ['enr-e07-01', 'enr-e07-02', 'enr-e07-04', 'enr-e07-05']);
    assert.equal(checked(run, 'E07.c1').met, true, checked(run, 'E07.c1').note);
  });

  test('a pilot whose rule is already active stops before the gate, naming the rule', async () => {
    const built = fresh();
    built.routingRules.find((rule) => rule.id === 'rule-m12-pilot')!.active = true;
    const run = await runOn('M12', built);
    assert.notEqual(run.outcome, 'done');
    assert.match(JSON.stringify(run.ops), /routing rule \\"Inbound acceptance pilot\\" is already active/, 'the stream says why it stopped');
    assert.ok(!run.ops.some((op) => op.op === 'write.applied'), 'nothing was written');
  });

  test('the gate previews the companion records in their own table', async () => {
    const run = await runOn('E07', fresh());
    const opened = run.ops.find((op): op is Extract<Op, {op: 'region.opened'}> => op.op === 'region.opened' && op.region.title === 'The enrollments the launch moves into the play');
    assert.ok(opened, 'the enrollments table is shown before the gate');
    assert.ok(run.ops.findIndex((op) => op === opened) < run.ops.findIndex((op) => op.op === 'gate.requested'));
  });

  test('an unknown companion kind, or none, is refused by the contract', () => {
    const e07 = structuredClone(configs.E07!);
    (e07.s2!.change as {companions?: unknown}).companions = ['everything'];
    assert.ok(!StageConfigs.safeParse({E07: e07}).success);
    (e07.s2!.change as {companions?: unknown}).companions = [];
    assert.ok(!StageConfigs.safeParse({E07: e07}).success, 'an empty list says nothing');
  });
});

describe('round 2: the read rests on facts the records state (N3 to N8)', () => {
  test('N3: the pause is the writer\'s pausedAt, so an unrelated update changes nothing', async () => {
    const built = fresh();
    assetNamed(built, 'Close sync to Finance').updatedAt = '2026-12-03T09:00:00.000Z';
    const run = await runOn('A09', built);
    assert.equal(checked(run, 'A09.c1').met, true, checked(run, 'A09.c1').note);
    assert.equal(run.outcome, 'done', run.reason ?? '');
  });

  test('N3: a writer that records no pause time is unmet, not read from its last update', async () => {
    const built = fresh();
    delete assetNamed(built, 'Close sync to Finance').pausedAt;
    const run = await runOn('A09', built);
    const c1 = checked(run, 'A09.c1');
    assert.equal(c1.met, false, c1.note);
    assert.match(c1.note ?? '', /Close sync to Finance records no time it was paused/);
  });

  test('N7: the region and the note claim every deal closed since the pause, and no batch', async () => {
    const run = await runOn('A09', fresh());
    const region = regionOf(run, 'A09.s1');
    assert.match(region.opened!.region.title ?? '', /closed since the pause/);
    assert.doesNotMatch(region.opened!.region.title ?? '', /batch/i);
    const c1 = checked(run, 'A09.c1');
    assert.match(c1.note ?? '', /every deal closed since the pause/);
    assert.doesNotMatch(c1.note ?? '', /batch/i);
  });

  test('N4: the approval is the pilot\'s approvedAt, so an unrelated update changes nothing', async () => {
    const built = fresh();
    assetNamed(built, 'Inbound acceptance pilot').updatedAt = '2026-12-05T09:00:00.000Z';
    const run = await runOn('M12', built);
    assert.equal(checked(run, 'M12.c1').met, true, checked(run, 'M12.c1').note);
  });

  test('N4: a pilot approved after every lead has no first batch, and a pilot with no approval is unmet', async () => {
    const late = fresh();
    assetNamed(late, 'Inbound acceptance pilot').approvedAt = '2026-12-05T09:00:00.000Z';
    const lateRun = await runOn('M12', late);
    assert.equal(checked(lateRun, 'M12.c1').met, false);
    assert.match(checked(lateRun, 'M12.c1').note ?? '', /No lead the rule matches arrived in emea since Inbound acceptance pilot was approved/);
    const none = fresh();
    delete assetNamed(none, 'Inbound acceptance pilot').approvedAt;
    const noneRun = await runOn('M12', none);
    assert.equal(checked(noneRun, 'M12.c1').met, false);
    assert.match(checked(noneRun, 'M12.c1').note ?? '', /Inbound acceptance pilot records no time it was approved/);
  });

  test('N5: the cohort is the refresh\'s cohortId, whatever field the refresh writes', async () => {
    const built = fresh();
    assetNamed(built, 'Trial cohort refresh').field = 'email_status';
    const run = await runOn('E12', built);
    assert.equal(checked(run, 'E12.c2').met, true, checked(run, 'E12.c2').note);
    const none = fresh();
    delete assetNamed(none, 'Trial cohort refresh').cohortId;
    const noneRun = await runOn('E12', none);
    assert.equal(checked(noneRun, 'E12.c2').met, false);
    assert.match(checked(noneRun, 'E12.c2').note ?? '', /Trial cohort refresh names no cohort it builds/);
  });

  test('N5: the E07 audience is the play\'s cohortId, whatever field the play writes', async () => {
    const built = fresh();
    assetNamed(built, 'Maintenance signal play').field = 'channel';
    const run = await runOn('E07', built);
    assert.equal(checked(run, 'E07.c1').met, true, checked(run, 'E07.c1').note);
  });

  test('N6: moving the cohort\'s createdAt changes no verdict; its freshSince does', async () => {
    const built = fresh();
    const cohort = built.priorCohorts.find((entry) => entry.id === 'cohort-e12-trial')!;
    const members = [...cohort.memberAccountIds].sort();
    cell(built, 'E12', members[3]!, members[4]!);
    cohort.createdAt = '2026-10-01T00:00:00.000Z';
    const run = await runOn('E12', built);
    assert.equal(checked(run, 'E12.c2').met, false, 'the stale row is still before the cursor: ' + checked(run, 'E12.c2').note);
    assert.match(checked(run, 'E12.c2').note ?? '', new RegExp(members[3]! + ' \\(stale\\)'));
    (cohort as {freshSince?: string}).freshSince = '2026-10-01T00:00:00.000Z';
    const earlier = await runOn('E12', built);
    assert.equal(checked(earlier, 'E12.c2').met, true, 'with the expected time moved earlier the row is fresh: ' + checked(earlier, 'E12.c2').note);
  });

  test('N6: a cohort that states no expected time or no walk order is unmet', async () => {
    const noTime = fresh();
    delete (noTime.priorCohorts.find((entry) => entry.id === 'cohort-e12-trial') as {freshSince?: string}).freshSince;
    const timeRun = await runOn('E12', noTime);
    assert.equal(checked(timeRun, 'E12.c2').met, false);
    assert.match(checked(timeRun, 'E12.c2').note ?? '', /states no time its rows must be built after/);
    const noOrder = fresh();
    delete (noOrder.priorCohorts.find((entry) => entry.id === 'cohort-e12-trial') as {walkOrder?: string}).walkOrder;
    const orderRun = await runOn('E12', noOrder);
    assert.equal(checked(orderRun, 'E12.c2').met, false);
    assert.match(checked(orderRun, 'E12.c2').note ?? '', /states no order it is walked in/);
  });

  test('N8: an account with two rows in the cohort is named, the stale one is not ignored', async () => {
    const built = fresh();
    const cohort = built.priorCohorts.find((entry) => entry.id === 'cohort-e12-trial')!;
    const stale = built.cohortMemberships.find((row) => row.id === 'mem-e12-04')!;
    built.cohortMemberships.splice(built.cohortMemberships.indexOf(stale), 0, {...stale, id: 'mem-e12-dup', builtAt: '2026-12-04T09:00:00.000Z', cohortId: cohort.id});
    const run = await runOn('E12', built);
    const c2 = checked(run, 'E12.c2');
    assert.equal(c2.met, false, c2.note);
    assert.match(c2.note ?? '', new RegExp('hold more than one row in "Trial cohort": ' + stale.accountId));
    assert.ok(c2.evidence.some((receipt) => receipt.recordId === 'mem-e12-dup'));
  });
});

describe('round 2: the criterion a read answers is named by its job (N9)', () => {
  test('N9: a records read that names no criterion of its stage stops the job instead of passing from the gate', async () => {
    const altered = structuredClone(configs);
    altered.E12!.s2!.records!.criterion = 'c9';
    await assert.rejects(() => runOn('E12', fresh(), altered), /E12\.c9/);
  });
});

describe('the records read is a contract (F3)', () => {
  test('a records read is valid only on a change stage at or after the readback', () => {
    const e12 = configs.E12!;
    const wrongShape = StageConfigs.safeParse({E12: {...e12, s2: {shape: 'screen', records: e12.s2!.records}}});
    assert.ok(!wrongShape.success && wrongShape.error.issues.some((issue) => /reads no records after a write/.test(issue.message)));
    const early = StageConfigs.safeParse({E12: {s1: {...e12.s1!, records: e12.s2!.records}, s2: {shape: 'change'}}});
    assert.ok(early.success, 'a read on the gate stage that also reads back is allowed');
    const e07 = configs.E07!;
    const beforeReadback = StageConfigs.safeParse({E07: {s1: {shape: 'change', records: e07.s2!.records}, s2: e07.s2}});
    assert.ok(!beforeReadback.success && beforeReadback.error.issues.some((issue) => /before the write is read back/.test(issue.message)), 'a read before the readback is refused');
    const noPolicy = StageConfigs.safeParse({E12: {s1: {shape: 'change'}, s2: e12.s2}});
    assert.ok(!noPolicy.success && noPolicy.error.issues.some((issue) => /has no change policy/.test(issue.message)));
  });

  test('an unknown kind or a value in a kind is refused', () => {
    const e12 = configs.E12!;
    const kind = StageConfigs.safeParse({E12: {...e12, s2: {shape: 'change', records: {criterion: 'c2', read: {kind: 'anything'}}}}});
    assert.ok(!kind.success);
    const value = StageConfigs.safeParse({E12: {...e12, s2: {shape: 'change', records: {criterion: 'c2', read: {kind: 'cohort-recheck', from: 'acct-1'}}}}});
    assert.ok(!value.success, 'a kind carries no value');
  });

  test('every records read names a readback-matches criterion of its job, on the stage that checks it', () => {
    for (const [jobId, stages] of Object.entries(configs)) {
      const job = library.find((entry) => entry.jobId === jobId)!;
      for (const [stageId, config] of Object.entries(stages)) {
        if (!config.records) continue;
        const criterion = job.criteria.find((entry) => entry.id === config.records!.criterion);
        assert.ok(criterion, jobId + '.' + stageId + ' names criterion ' + config.records.criterion);
        assert.equal(criterion.check.kind, 'readback-matches');
        const stage = job.stages.find((entry) => entry.stageId === stageId)!;
        assert.ok(stage.checks.includes(criterion.id), jobId + '.' + stageId + ' checks ' + criterion.id);
      }
    }
  });
});
