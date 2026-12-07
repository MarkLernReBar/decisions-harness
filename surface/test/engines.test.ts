// The screen and investigate engines, driven only by the stage configuration and the tenant.
// The dispositions and the first divergence are checked against the tenant's own ground truth.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {JobLibrary} from '../src/contracts/library.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {screenRows, type JobMaterial} from '../server/engines/screen.ts';
import {runTrace} from '../server/engines/investigate.ts';
import {RERANKER_MODEL, type DecisionModel} from '../server/decisions.ts';

const SEED = 'phase-1';
const TENANT = 'tenant-a';
const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(SEED, TENANT);
const source = createTenantSource(tenant);

// A decision model that always answers the same probability. At 0.99 a near name is in the
// band, so the row is can't check; above the upper bar it settles; below the lower bar it is a
// checked non-match.
const modelAt = (probability: number): DecisionModel => ({
  async probability() {
    return {probability, model: RERANKER_MODEL};
  },
  async rank() {
    return [];
  },
});

const materialOf = (jobId: string): JobMaterial[] => {
  const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
  return scenario.material.map((item) => ({id: item.id, title: item.title, text: item.text}));
};

const ledgerPolicy = (jobId: string) => {
  const job = library.find((entry) => entry.jobId === jobId)!;
  const stage = job.stages.find((entry) => configs[jobId]![entry.stageId]!.screen)!;
  return configs[jobId]![stage.stageId]!.screen!;
};

const traceOf = (jobId: string) => {
  const job = library.find((entry) => entry.jobId === jobId)!;
  const stage = job.stages.find((entry) => configs[jobId]![entry.stageId]!.investigate)!;
  return configs[jobId]![stage.stageId]!.investigate!;
};

const scenarioOf = (jobId: string) => tenant.scenarios.find((entry) => entry.jobId === jobId)!;

describe('the screen engine', () => {
  for (const jobId of ['T02', 'T08', 'M01', 'E03']) {
    test(jobId + ' gives every row the disposition the ground truth states', async () => {
      const result = await screenRows({policy: ledgerPolicy(jobId), material: materialOf(jobId), tenant: source, tenantId: TENANT, model: modelAt(0.99)});
      const truth = scenarioOf(jobId).groundTruth;
      assert.equal(truth.shape, 'screen');
      if (truth.shape !== 'screen') return;
      assert.equal(result.rows.length, truth.candidates.length);
      truth.candidates.forEach((candidate, index) => {
        const row = result.rows[index]!;
        // A repeated name takes its line, so the key starts with the subject.
        assert.ok(row.key.startsWith(candidate.subject), jobId + ' row ' + index + ' is ' + row.key);
        assert.equal(row.disposition, candidate.disposition, jobId + ' ' + candidate.subject);
      });
      const sum = result.tally.reduce((total, entry) => total + entry.count, 0);
      assert.equal(sum, result.total, jobId + ' reconciles');
      assert.ok(result.rows.every((row) => row.reason.trim().length > 0 && row.receipts.length > 0), jobId + ' leaves every row reasoned and receipted');
    });
  }

  test('a near name the decision cannot settle is can\'t check, with both records named', async () => {
    const result = await screenRows({policy: ledgerPolicy('T02'), material: materialOf('T02'), tenant: source, tenantId: TENANT, model: modelAt(0.9943)});
    const row = result.rows.find((entry) => entry.key === 'Meridianvale Works')!;
    assert.equal(row.disposition, "can't check");
    assert.match(row.reason, /Meridianvale Group/);
    assert.ok(row.decidingRecordIds.length > 0, 'the near record is named');
  });

  test('the model never settles a near name to the account, whatever it scores', async () => {
    // Identity is code's to settle (review M-E, A6): even a 0.9999 shared-word score leaves the
    // row can't check, so a near name can never take the account's disposition.
    const result = await screenRows({policy: ledgerPolicy('T02'), material: materialOf('T02'), tenant: source, tenantId: TENANT, model: modelAt(0.9999)});
    const row = result.rows.find((entry) => entry.key === 'Meridianvale Works')!;
    assert.equal(row.disposition, "can't check");
    assert.ok(row.receipts.some((receipt) => receipt.sourceId === 'Qwen3-Reranker-0.6B'), 'the comparison is receipted with the model');
  });

  test('an identical name is settled by code, not by the model', async () => {
    const result = await screenRows({policy: ledgerPolicy('T02'), material: materialOf('T02'), tenant: source, tenantId: TENANT, model: modelAt(0.0028)});
    // T02-15 Cloverfield Alloys has no domain and an identical name on file; the model scoring
    // it 'different' must not override the code join.
    assert.equal(result.rows.find((entry) => entry.key === 'Cloverfield Alloys')!.disposition, 'send');
  });

  test('below the lower bar the near name is a checked non-match and takes the fallback', async () => {
    const result = await screenRows({policy: ledgerPolicy('T02'), material: materialOf('T02'), tenant: source, tenantId: TENANT, model: modelAt(0.0028)});
    const row = result.rows.find((entry) => entry.key === 'Meridianvale Works')!;
    assert.equal(row.disposition, 'send');
  });

  // Review of round 7, R4: a row whose outcome the decision model decided was written as code's.
  test('a row whose outcome the decision model decided is the decision\'s; the rest are code\'s', async () => {
    const ruled = await screenRows({policy: ledgerPolicy('T02'), material: materialOf('T02'), tenant: source, tenantId: TENANT, model: modelAt(0.0028)});
    assert.deepEqual(ruled.rows.find((entry) => entry.key === 'Meridianvale Works')!.by, {kind: 'decision', model: 'Qwen3-Reranker-0.6B'});
    assert.deepEqual(ruled.rows.find((entry) => entry.key === 'Cloverfield Alloys')!.by, {kind: 'code'});
    // A pair the model could not settle is can't check by code's rule, not the model's.
    const unsettled = await screenRows({policy: ledgerPolicy('T02'), material: materialOf('T02'), tenant: source, tenantId: TENANT, model: modelAt(0.9943)});
    assert.deepEqual(unsettled.rows.find((entry) => entry.key === 'Meridianvale Works')!.by, {kind: 'code'});
  });

  test('the ledger counts every record the material holds, a blank one included (review H2)', async () => {
    // The review's probe: the 20-row list with one record blanked. The ledger must total 20 and
    // carry the blank record as a row, can't check — not silently resolve 19.
    const list = materialOf('T02').find((item) => item.id === 'T02-material-list')!;
    const lines = list.text.split('\n');
    lines[5] = ',,';
    const material = materialOf('T02').map((item) => (item.id === list.id ? {...item, text: lines.join('\n')} : item));
    const result = await screenRows({policy: ledgerPolicy('T02'), material, tenant: source, tenantId: TENANT, model: modelAt(0.99)});
    assert.equal(result.total, 20);
    assert.equal(result.rows.length, 20);
    const empty = result.rows.find((row) => /empty record/.test(row.key))!;
    assert.equal(empty.disposition, "can't check");
    assert.match(empty.reason, /The record is empty \(line 6\)\./);
    assert.ok(empty.receipts.length > 0, 'the blank record carries its receipt');
    assert.equal(result.tally.reduce((total, entry) => total + entry.count, 0), result.total);
  });

  test('a suppression keyed by domain excludes a company with no CRM account (review L6)', async () => {
    // 'Competitors and consultants' suppresses meridianconsulting.example, which no account
    // holds; the check runs before the identity gate, as T02's truth does.
    assert.equal(source.accountsByDomain(TENANT, 'meridianconsulting.example').length, 0);
    const material: JobMaterial[] = [{id: 'planted', title: 'planted list', text: 'company,domain,city\nMeridian Consulting,meridianconsulting.example,Toledo\n'}];
    const result = await screenRows({policy: ledgerPolicy('T02'), material, tenant: source, tenantId: TENANT, model: modelAt(0.99)});
    assert.equal(result.rows[0]!.disposition, 'exclude');
    assert.match(result.rows[0]!.reason, /suppression list/);
  });

  test('a recent-touch window is measured from the tenant\'s own clock', async () => {
    const result = await screenRows({policy: ledgerPolicy('T02'), material: materialOf('T02'), tenant: source, tenantId: TENANT, model: modelAt(0.99)});
    assert.equal(result.rows.find((entry) => entry.key === 'Sablerock Components')!.disposition, 'hold', 'touched 12 days ago');
    assert.equal(result.rows.find((entry) => entry.key === 'Stonebrook Fabrication')!.disposition, 'send', 'touched 200 days ago');
  });
});

describe('the investigate engine', () => {
  for (const jobId of ['T01', 'A04', 'M04', 'M08']) {
    test(jobId + ' finds the first divergence the ground truth names', () => {
      const scenario = scenarioOf(jobId);
      const result = runTrace({trace: traceOf(jobId), material: materialOf(jobId), request: scenario.request, tenant: source, tenantId: TENANT});
      const truth = scenario.groundTruth;
      assert.equal(truth.shape, 'investigate');
      if (truth.shape !== 'investigate') return;
      const wanted = truth.timeline.find((step) => step.eventId === truth.firstDivergence.eventId)!;
      assert.ok(result.divergence, jobId + ' marks a divergence');
      assert.equal(result.divergence!.eventId, wanted.sourceRecordId, jobId + ' divergence record');
      assert.equal(result.divergence!.step, truth.firstDivergence.step, jobId + ' unmet step');
    });
  }

  test('T01 names the routing rule the divergence rests on', () => {
    const scenario = scenarioOf('T01');
    const result = runTrace({trace: traceOf('T01'), material: materialOf('T01'), request: scenario.request, tenant: source, tenantId: TENANT});
    assert.ok(result.ruleId, 'the divergence rule is named');
    const rule = tenant.routingRules.find((entry) => entry.id === result.ruleId)!;
    assert.match(rule.name, /billing location/);
    assert.ok(result.decidingRecordIds.includes(rule.id));
  });

  test('M08 expects a plant check that never happens', () => {
    const scenario = scenarioOf('M08');
    const result = runTrace({trace: traceOf('M08'), material: materialOf('M08'), request: scenario.request, tenant: source, tenantId: TENANT});
    assert.equal(result.divergence!.step, 'plant-checked');
    assert.ok(!result.events.some((event) => event.step === 'plant-checked'), 'no record satisfies the expected plant check');
  });
});
