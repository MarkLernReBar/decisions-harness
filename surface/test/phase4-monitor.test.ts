// The monitor engine's findings from the P4-B fix round: A08's adjusted rule is derived in code
// from the comparison, not a config literal (R-F19, R-F3); business hours are a record, an hour
// with no calendar entry is null, and an open incident runs to the tenant's clock (M-F3, R-F14);
// and one incident labels an hour (R-F21b). Each test fails without the guard it names.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {checkStream} from '../src/contracts/boundary.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {Facts} from '../src/contracts/predicate.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import {JobSession, runJob, type Intake, type RuntimeDeps} from '../server/runtime.ts';
import {businessHourOf, deriveAdjustedRule, runMonitorStage, truthOf} from '../server/engines/monitor.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const built = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const tenant = createTenantSource(built);
const tenantId = PHASE1_TENANT;
const request = 'The lead feed alert paged on-call twice over the holiday and once for the real outage. Make it fire on outages only.';

const deps = (): RuntimeDeps => ({
  tenant,
  tenantId,
  library: [],
  configs,
  model: {async probability() { return {probability: 0.99, model: 'stub'}; }, async rank() { return []; }},
  stream: async function* () { yield 'prose'; },
  generate: async () => ({value: {}, tokens: 0}),
  now: () => Date.now(),
});

// A08 runs its history stage (the check as it is, with the comparison) and then its adjust stage
// (the derived rule).
const runAdjusted = (source = tenant) => {
  const session = new JobSession('monitor-test', 'cap', deps());
  runMonitorStage(session, 'A08.s1', configs['A08']!.s1!.monitor!, source, tenantId, request, [], false);
  return {session, result: runMonitorStage(session, 'A08.s2', configs['A08']!.s2!.monitor!, source, tenantId, request, [], true)};
};

describe('A08 derives its adjusted rule from the comparison', () => {
  test('the derived rule is the alert condition plus business hours, at the smallest persistence', () => {
    const {session, result} = runAdjusted();
    const check = [...session.ops].reverse().find((op) => op.op === 'check.set')!;
    assert.ok(check.op === 'check.set');
    assert.deepEqual(check.fires, {all: [{field: 'rows', op: 'eq', value: 0}, {field: 'businessHours', op: 'eq', value: true}]});
    assert.equal(check.persistence, 1, 'the outage hours are all business hours, so one empty hour is enough');
    assert.deepEqual(result.fired, result.observations.map((observation) => observation.fired));
    assert.deepEqual(result.observations.filter((observation) => observation.fired).map((observation) => observation.key), [
      '2026-10-27T09:00:00-04:00', '2026-10-27T10:00:00-04:00', '2026-10-27T11:00:00-04:00',
    ]);
  });

  test('the receipts cite exactly the records the derivation read, and not the runbook', () => {
    const {session} = runAdjusted();
    const check = [...session.ops].reverse().find((op) => op.op === 'check.set')!;
    assert.ok(check.op === 'check.set');
    const sources = new Set(check.receipts.map((receipt) => receipt.sourceId));
    assert.deepEqual([...sources].sort(), ['alert-configs', 'business-calendar', 'business-hours', 'incidents']);
    assert.equal(check.receipts.some((receipt) => receipt.sourceId === 'runbooks'), false, 'the derivation does not read the runbook');
  });

  test('a longer noise run raises the persistence', () => {
    const series = {kind: 'times' as const, every: {count: 1, unit: 'hour' as const}};
    const withNoise = (rows: readonly number[], truth: readonly ('failure' | 'variation' | 'normal')[]) => ({
      series,
      observations: rows.map((rows, _at) => ({values: {rows, businessHours: true} as Facts, truth: truth[_at]!})),
    });
    // An isolated empty hour outside any incident, then a two-hour incident.
    const noisy = withNoise([0, 5, 5, 0, 0, 5], ['normal', 'normal', 'normal', 'failure', 'failure', 'normal']);
    const derived = deriveAdjustedRule({field: 'rows', op: 'eq', value: 0}, series, noisy.observations);
    assert.ok(!('reason' in derived) && derived.persistence === 2, 'the noise forces the persistence above one');
    // Without the isolated empty hour the smallest persistence is one.
    const quiet = withNoise([5, 5, 5, 0, 0, 5], ['normal', 'normal', 'normal', 'failure', 'failure', 'normal']);
    const plain = deriveAdjustedRule({field: 'rows', op: 'eq', value: 0}, series, quiet.observations);
    assert.ok(!('reason' in plain) && plain.persistence === 1);
  });

  test('changing the opening hours moves the hours the derived check watches', () => {
    const opening = tenant.businessHours(tenantId)[0]!;
    const opensAtTen = {...tenant, businessHours: () => [{...opening, weekly: opening.weekly.map((day) => ({...day, opens: '10:00', closes: '12:00'}))}]};
    const {result} = runAdjusted(opensAtTen);
    assert.deepEqual(result.observations.filter((observation) => observation.fired).map((observation) => observation.key), [
      '2026-10-27T10:00:00-04:00', '2026-10-27T11:00:00-04:00',
    ]);
  });

  test('no rule that catches every incident and silences the noise stops the stage', () => {
    const opening = tenant.businessHours(tenantId)[0]!;
    // Open only 06:00-08:00: the outage's hours are outside the opening hours, so no rule can fire.
    const early = {...tenant, businessHours: () => [{...opening, weekly: opening.weekly.map((day) => ({...day, opens: '06:00', closes: '08:00'}))}]};
    const session = new JobSession('monitor-no-rule', 'cap', deps());
    assert.throws(() => runMonitorStage(session, 'A08.s2', configs['A08']!.s2!.monitor!, early, tenantId, request, [], true), /No adjusted rule/);
  });

  test('item 2: a page inside the opening hours with no incident is unexplained, and no rule silences it', () => {
    // The working day loads nothing from 13:00 to 16:00, outside the outage and inside the opening
    // hours; the run is longer than the outage, so no persistence silences it and catches the
    // outage at once.
    const emptyHours = new Set(['13:00', '14:00', '15:00', '16:00']);
    const workday = {...built, alertLoads: built.alertLoads.map((load) => load.destination === 'lead-feed' && load.hour.startsWith('2026-10-27') && emptyHours.has(load.hour.slice(11, 16)) ? {...load, rows: 0} : load)};
    const source = createTenantSource(workday);
    const session = new JobSession('monitor-unexplained', 'cap', deps());
    runMonitorStage(session, 'A08.s1', configs['A08']!.s1!.monitor!, source, tenantId, request, [], false);
    const comparison = session.ops.find((op) => op.op === 'rows.resolved' && op.rows.length > 0)!;
    assert.ok(comparison.op === 'rows.resolved');
    const page = comparison.rows.find((row) => row.key === '2026-10-27T15:00:00-04:00');
    assert.ok(page, 'the 15:00 page is in the comparison');
    assert.equal(page.disposition, 'unexplained', 'no record makes the page expected');
    assert.deepEqual(page.receipts, [], 'an unexplained page cites no record');
    // The derivation has no rule that silences an empty business hour outside an incident.
    assert.throws(() => runMonitorStage(session, 'A08.s2', configs['A08']!.s2!.monitor!, source, tenantId, request, [], true), /No adjusted rule/);
  });

  test('the comparison is on the stream: every page the current check fires is real or noise with its receipt', () => {
    const {session} = runAdjusted();
    const comparison = session.ops.find((op) => op.op === 'rows.resolved' && op.rows.length > 0)!;
    assert.ok(comparison.op === 'rows.resolved');
    assert.equal(comparison.rows.length, 27, 'the current check fires 27 times');
    for (const row of comparison.rows) {
      assert.ok(row.disposition === 'real' || row.disposition === 'noise');
      assert.ok((row.receipts ?? []).length > 0, row.key + ' cites the record that makes it real or noise');
    }
    const real = comparison.rows.filter((row) => row.disposition === 'real');
    assert.equal(real.length, 3);
    assert.ok(real.every((row) => (row.receipts ?? []).some((receipt) => receipt.sourceId === 'incidents')));
    const noise = comparison.rows.filter((row) => row.disposition === 'noise');
    assert.equal(noise.length, 24);
    assert.ok(noise.every((row) => (row.receipts ?? []).some((receipt) => receipt.sourceId === 'business-calendar' || receipt.sourceId === 'business-hours')));
  });
});

describe('negative 2: a check that misses its failure is a real run', () => {
  test('A01 with an alert that waits longer than the outage ends stopped with the runtime reason', async () => {
    const job = library.find((entry) => entry.jobId === 'A01')!;
    const scenario = built.scenarios.find((entry) => entry.jobId === 'A01')!;
    const longWait = createTenantSource({...built, alertConfigs: built.alertConfigs.map((config) => config.id === 'alert-sdr-queue' ? {...config, persistence: 20} : config)});
    const session = new JobSession('negative-2', 'cap', {...deps(), tenant: longWait});
    const intake: Intake = {job, match: null, nearest: [], refused: false};
    const result = await runJob(session, {request: scenario.request, material: scenario.material, libraryJob: 'A01'}, intake);
    assert.equal(result.outcome, 'stopped', 'the miss stops the job');
    const ended = session.ops.at(-1);
    assert.ok(ended && ended.op === 'job.ended' && ended.outcome === 'stopped');
    assert.match(String(ended.reason ?? ''), /The check stays quiet through the failure at 2026-10-28T20:00:00-04:00/);
    const fires = session.ops.filter((op) => op.op === 'criterion.checked' && op.criterionId === 'A01.fires-on-failure').at(-1);
    assert.ok(fires && fires.op === 'criterion.checked');
    assert.equal(fires.met, false);
    assert.match(fires.note ?? '', /stays quiet through the failure/);
    assert.deepEqual(checkStream(session.ops, {library, stageConfigs: configs}), []);
  });
});

describe('business hours and open incidents are read from the records', () => {
  test('an hour inside the opening hours on a business day is a business hour; a closed day is not', () => {
    assert.equal(businessHourOf(tenant, tenantId, '2026-10-27T10:00:00-04:00'), true);
    assert.equal(businessHourOf(tenant, tenantId, '2026-10-27T08:00:00-04:00'), false);
    assert.equal(businessHourOf(tenant, tenantId, '2026-10-26T10:00:00-04:00'), false, 'the holiday is not a business day');
  });

  test('item 1: an instant written in UTC is read in the opening-hours time zone, not its written offset', () => {
    const entry = {id: 'cal-nov', tenantId, date: '2026-11-05', kind: 'business' as const, label: 'Ordinary working day.', expectedLoads: true};
    const stubbed = {...tenant, calendarEntry: (id: string, date: string) => date === '2026-11-05' ? entry : tenant.calendarEntry(id, date)};
    // New York is on standard time from 2026-11-01, so 14:00Z is 09:00 and 13:00Z is 08:00.
    assert.equal(businessHourOf(stubbed, tenantId, '2026-11-05T14:00:00Z'), true, '14:00Z is 09:00 New York');
    assert.equal(businessHourOf(stubbed, tenantId, '2026-11-05T13:00:00Z'), false, '13:00Z is 08:00 New York, before opening');
    assert.equal(businessHourOf(stubbed, tenantId, '2026-11-05T22:00:00Z'), false, '22:00Z is 17:00 New York, at closing');
  });

  test('a day with no calendar entry has no business-hours value, rather than a recorded false', () => {
    assert.equal(businessHourOf(tenant, tenantId, '2026-10-30T10:00:00-04:00'), null);
  });

  test('an incident with no end runs to the tenant clock, and not an invented 24 hours', () => {
    const open = {
      id: 'inc-open', tenantId, feed: 'lead-feed', startedAt: '2026-10-25T09:00:00-04:00', endedAt: null, kind: 'outage' as const,
      summary: 'Still open.', ownerUserId: null, recordedAt: '2026-10-25T09:05:00-04:00',
    };
    const stubbed = {...tenant, incidentsOf: () => [open]};
    // 36 hours after it began, before the tenant clock: still failing.
    assert.equal(truthOf(stubbed, tenantId, 'lead-feed', '2026-10-27T09:00:00-04:00').truth, 'failure');
    // After the tenant clock: not covered.
    assert.equal(truthOf(stubbed, tenantId, 'lead-feed', '2026-11-03T09:00:00-05:00').truth, 'normal');
  });

  test('two incidents covering one hour stop the stage, rather than taking the first', () => {
    const incident = (id: string) => ({id, tenantId, feed: 'lead-feed', startedAt: '2026-10-27T09:00:00-04:00', endedAt: '2026-10-27T12:00:00-04:00', kind: 'outage' as const, summary: 'x', ownerUserId: null, recordedAt: '2026-10-27T12:05:00-04:00'});
    const stubbed = {...tenant, incidentsOf: () => [incident('inc-a'), incident('inc-b')]};
    assert.throws(() => truthOf(stubbed, tenantId, 'lead-feed', '2026-10-27T10:00:00-04:00'), /exactly one incident labels an hour/);
  });

  test('an interruption covered by two incidents stops, rather than taking the first owner', () => {
    const first = {id: 'inc-a', tenantId, feed: 'sdr-queue-feed', startedAt: '2026-10-28T20:00:00-04:00', endedAt: '2026-10-29T04:00:00-04:00', kind: 'outage' as const, summary: 'a', ownerUserId: null, recordedAt: '2026-10-29T04:05:00-04:00'};
    const second = {id: 'inc-b', tenantId, feed: 'sdr-queue-feed', startedAt: '2026-10-29T04:00:00-04:00', endedAt: '2026-10-29T12:00:00-04:00', kind: 'outage' as const, summary: 'b', ownerUserId: null, recordedAt: '2026-10-29T12:05:00-04:00'};
    const stubbed = {...tenant, incidentsOf: () => [first, second]};
    const session = new JobSession('monitor-two-incidents', 'cap', deps());
    const a01 = 'The SDR queue feed has loaded nothing since last night.';
    assert.throws(() => runMonitorStage(session, 'A01.s1', configs['A01']!.s1!.monitor!, stubbed, tenantId, a01, [], false), /exactly one incident owns it/);
  });
});
