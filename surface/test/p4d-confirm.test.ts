// The D4 confirm review's new findings (review/d4/confirm.md N1 and N2): each value the run reads
// must be what exactly one record states, or the stage stops with the reason.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {describe, test} from 'node:test';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, type RuntimeDeps} from '../server/runtime.ts';
import {RERANKER_MODEL} from '../server/decisions.ts';
import {runDefineStage} from '../server/engines/define.ts';
import {runRecordedReplayStage} from '../server/engines/monitor.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import type {Tenant} from '../server/tenant/model.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));

const sessionOn = (tenant: Tenant): JobSession => {
  const deps: RuntimeDeps = {
    tenant: createTenantSource(tenant), tenantId: PHASE1_TENANT, library, configs,
    model: {probability: async () => ({probability: 0.99, model: RERANKER_MODEL}), rank: async () => []},
    stream: async function* () {}, generate: async () => ({value: {sentences: []}, tokens: 0}), now: () => 0,
  };
  return new JobSession('confirm-review', 'cap', deps);
};
const scenarioOf = (tenant: Tenant, jobId: string) => tenant.scenarios.find((entry) => entry.jobId === jobId)!;
const materialOf = (tenant: Tenant, jobId: string) => scenarioOf(tenant, jobId).material.map((item) => ({id: item.id, title: item.title, text: item.text}));

describe('the D4 confirm review', () => {
  test('N1: a rep with two quota records stops the define stage instead of reading the last one placed', () => {
    const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    assert.equal(tenant.repQuotas.length, 1, 'the tenant places one quota record, for N08\'s rep');
    const placed = tenant.repQuotas[0]!;
    // An earlier period's record for the same rep, placed after the current one.
    tenant.repQuotas.push({...placed, id: 'rq-earlier-period', period: 'FY26 Q4', startsOn: '2026-07-01'});
    const policy = configs.N08!.s1!.define!;
    const scenario = scenarioOf(tenant, 'N08');
    assert.throws(
      () => runDefineStage(sessionOn(tenant), 'N08.s1', policy, createTenantSource(tenant), PHASE1_TENANT, scenario.request, materialOf(tenant, 'N08')),
      /has 2 quota records/,
    );
  });

  test('N2: a recorded run that states a measure as null stops the replay, as a missing measure does', () => {
    const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
    const config = configs.A13!.s1!.monitor!;
    assert.equal(config.kind, 'recorded-replay');
    if (config.kind !== 'recorded-replay') return;
    const measure = config.observations.measures[0]!.recordField;
    const run = tenant.checkRuns.find((entry) => entry.values.some((value) => value.field === measure));
    assert.ok(run, 'A13 places a run that states ' + measure);
    run.values = run.values.map((value) => (value.field === measure ? {...value, value: null} : value));
    const scenario = scenarioOf(tenant, 'A13');
    assert.throws(
      () => runRecordedReplayStage(sessionOn(tenant), 'A13.s1', config, createTenantSource(tenant), PHASE1_TENANT, scenario.request, materialOf(tenant, 'A13')),
      new RegExp('Run ' + run.id + ' does not state ' + measure),
    );
  });

});
