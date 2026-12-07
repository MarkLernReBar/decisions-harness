// The define stage's table rows against the scenario's hand-written truth (review F1, F4).
// N03's ruling terms and T03's consumers are written to a table region by code; this holds each
// region to the truth the scenario placed, row by row, and shows the check catches a wrong term.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {JobLibrary} from '../src/contracts/library.ts';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {checkPhase4} from './acceptance/phase4.ts';
import type {Failure, HarnessContext} from './acceptance/harness.ts';

const library = JobLibrary.parse(JSON.parse(readFileSync(new URL('../library/jobs.json', import.meta.url), 'utf8')));
const stageConfigs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);

const streamOf = (jobId: string): Op[] =>
  readFileSync(new URL('./acceptance/streams/' + jobId + '.ndjson', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Op);

const ctx: HarnessContext = {origin: 'http://127.0.0.1:0', tenant, library, stageConfigs};

// The failures the rows check itself reports: a wrong region, row, cell or receipt, or a table no
// hand-off carries.
const rowFailures = (failures: readonly Failure[]): Failure[] => failures.filter((failure) => /region |^row |^no hand-off carries region /.test(failure.what));

for (const jobId of ['N03', 'T03']) {
  test(jobId + 's table region reads as the hand-written truth', () => {
    const failures: Failure[] = [];
    checkPhase4(ctx, jobId, {ops: streamOf(jobId), asked: []}, failures);
    assert.deepEqual(rowFailures(failures), [], jobId + ' rows match the truth');
  });

  test(jobId + 's rows check catches a wrong term (failing first)', () => {
    const scenario = tenant.scenarios.find((entry) => entry.jobId === jobId)!;
    const truth = scenario.groundTruth as {rows: {regionId: string; key: string; cells: string[]; receipts: {sourceId: string; recordId: string; field?: string}[]}[]};
    assert.ok(truth.rows.length, jobId + ' places table rows');
    // Change one term's value, as a scenario that had worked the truth wrongly would.
    const corrupted = {...scenario, groundTruth: {...scenario.groundTruth, rows: truth.rows.map((row, at) => (at === 0 ? {...row, cells: [row.cells[0]!, 'a value no record states']} : row))}};
    const wrongTenant = {...tenant, scenarios: tenant.scenarios.map((entry) => (entry.jobId === jobId ? corrupted : entry))};
    const failures: Failure[] = [];
    checkPhase4({...ctx, tenant: wrongTenant}, jobId, {ops: streamOf(jobId), asked: []}, failures);
    const rows = rowFailures(failures);
    assert.ok(rows.some((failure) => failure.what.includes(truth.rows[0]!.key)), jobId + ' reports the wrong row: ' + JSON.stringify(rows));
  });
}
