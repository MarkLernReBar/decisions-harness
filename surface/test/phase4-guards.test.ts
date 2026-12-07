// The guards the Phase 4 engines stop on, rather than silently filling a gap (brief rule 3): a
// case field that reads a list, a tenant with no as-of instant, a receipt with no record id, an
// alert the request does not name, and an alert with more than one runbook. Each test fails
// without the guard it names.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {CaseFieldRule, DefinePolicy} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, type RuntimeDeps} from '../server/runtime.ts';
import {readCase, recordIdsOf} from '../server/engines/define.ts';
import {runMonitorStage} from '../server/engines/monitor.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = createTenantSource(buildTenant('phase-1', 'tenant-a'));
const tenantId = 'tenant-a';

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

const rule = (read: CaseFieldRule['read']): CaseFieldRule => ({field: 'probe', label: 'Probe', type: 'flag', read});
const policyOf = (fields: CaseFieldRule[]): DefinePolicy => ({
  kind: 'field-definition', definitionId: 'probe', subject: 'probe',
  source: {kind: 'tenant-record', collection: 'signed-definitions', matchOn: 'subject'},
  object: 'account', field: 'domain', fields,
  cases: {record: 'account', idField: 'id', labelField: 'name', cover: 'every-class', maxCases: 5},
  writersFrom: 'field-writers', consumersFrom: 'field-consumers',
}) as unknown as DefinePolicy;

describe('the Phase 4 engine guards', () => {
  test('a case field that reads a list stops instead of taking the first element', () => {
    const account = tenant.accounts(tenantId).find((entry) => entry.plantLocations.length > 0) ?? tenant.accounts(tenantId)[0]!;
    const policy = policyOf([{field: 'plants', label: 'Plant locations', type: 'number', read: {kind: 'record-field', record: 'account', field: 'plantLocations'}}]);
    assert.throws(() => readCase(policy, account, tenant, tenantId), /which is a list/);
  });

  test('a derived read on a tenant with no as-of instant stops instead of comparing against a made-up date', () => {
    const account = tenant.accounts(tenantId)[0]!;
    const noClock = {...tenant, asOf: () => null};
    const policy = policyOf([{field: 'ownContract', label: 'Has a contract', type: 'flag', read: {kind: 'derived', rule: 'has-active-contract'}}]);
    assert.throws(() => readCase(policy, account, noClock, tenantId), /no as-of instant/);
  });

  test('a receipt with no record id stops instead of citing an empty string', () => {
    assert.throws(() => recordIdsOf([{sourceId: 'tenant'}]), /record id/);
    assert.deepEqual(recordIdsOf([{sourceId: 'tenant', recordId: 'acct-1'}]), ['acct-1']);
  });

  test('a monitor stage whose request names no alert stops with the reason', () => {
    const session = new JobSession('guard-no-alert', 'cap', deps());
    const policy = configs['A01']!.s1!.monitor!;
    assert.throws(() => runMonitorStage(session, 'A01.s1', policy, tenant, tenantId, 'nothing here names a check', [], false), /not exactly one configuration/);
  });

  test('an adjusted monitor stage whose tenant has no opening-hours record stops with the reason', () => {
    const session = new JobSession('guard-hours', 'cap', deps());
    const policy = configs['A08']!.s2!.monitor!;
    const noHours = {...tenant, businessHours: () => []};
    const request = 'The lead feed alert paged on-call twice over the holiday and once for the real outage. Make it fire on outages only.';
    assert.throws(() => runMonitorStage(session, 'A08.s2', policy, noHours, tenantId, request, [], true), /opening-hours record is missing/);
  });

  test('a monitor stage whose day has no calendar entry stops instead of recording a value no record states', () => {
    const session = new JobSession('guard-day', 'cap', deps());
    const policy = configs['A01']!.s1!.monitor!;
    const noCalendar = {...tenant, calendarEntry: () => null};
    const request = 'The SDR queue feed has loaded nothing since last night.';
    assert.throws(() => runMonitorStage(session, 'A01.s1', policy, noCalendar, tenantId, request, [], false), /do not state businessHours/);
  });
});
