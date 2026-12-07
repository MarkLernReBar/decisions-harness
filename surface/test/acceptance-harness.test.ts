// The acceptance harness compares the stream with the planted truth; its own matching must not
// pass a row for a record it is not.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {checkShapeTruth, keyIsSubject} from './acceptance/harness.ts';
import type {Op} from '../src/contracts/bridge.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {PHASE1_SEED, PHASE1_TENANT} from '../server/routes.ts';

// Review of round 7, R3: a truncated key matched a longer subject, in either direction.
test('a row key is the truth\'s subject, or the subject with its line when the name repeats', () => {
  assert.equal(keyIsSubject('Tollgate Fabrication', 'Tollgate Fabrication'), true);
  assert.equal(keyIsSubject('Tollgate Fabrication (line 7)', 'Tollgate Fabrication'), true);
  assert.equal(keyIsSubject('Tol', 'Tollgate Fabrication'), false);
  assert.equal(keyIsSubject('Tollgate Fabrication', 'Tol'), false);
  assert.equal(keyIsSubject('Tollgate Fabrication Ltd', 'Tollgate Fabrication'), false);
  // An investigation's subject names the record, then what happened to it.
  assert.equal(keyIsSubject('Bellhaven Castings', 'Bellhaven Castings — never touched'), true);
  assert.equal(keyIsSubject('Bell', 'Bellhaven Castings — never touched'), false);
  assert.equal(keyIsSubject('Cole Reyes', 'Cole Reyes, Toledo plant — no touch'), true);
  assert.equal(keyIsSubject('Cole', 'Cole Reyes, Toledo plant — no touch'), false);
  // Review of round 8, N3: a name that itself holds a dash or a comma is matched whole first.
  assert.equal(keyIsSubject('Vantagepoint Precision — Cole Reyes', 'Vantagepoint Precision — Cole Reyes'), true);
  assert.equal(keyIsSubject('Vantagepoint Precision — Cole Reyes (line 4)', 'Vantagepoint Precision — Cole Reyes'), true);
});

// Review N5: the planted-disposition check reads a ledger's rows by region kind. A ledger row with no
// disposition fails; a table region's rows (M11's next contact) are not ledger rows.
const tenant = buildTenant(PHASE1_SEED, PHASE1_TENANT);
const rowsOps = (kind: 'ledger' | 'table', keys: string[], withDisposition?: string): Op[] => [
  {op: 'region.opened', stageId: 'X.s1', region: kind === 'ledger' ? {regionId: 'r1', title: 'r', kind, fields: ['a'], total: keys.length} : {regionId: 'r1', title: 'r', kind, fields: ['a']}, by: {kind: 'code'}} as Op,
  {op: 'rows.resolved', regionId: 'r1', rows: keys.map((key, index) => ({index, key, cells: [key], sources: ['m'], ...(withDisposition ? {disposition: withDisposition} : {}), reason: 'r', receipts: []})), by: {kind: 'code'}} as Op,
];

for (const jobId of ['M04', 'M08']) {
  test(jobId + ': every planted ledger row with no disposition fails', () => {
    const truth = tenant.scenarios.find((scenario) => scenario.jobId === jobId)!.groundTruth;
    assert.equal(truth.shape, 'investigate');
    if (truth.shape !== 'investigate') return;
    const planted = [...(truth.markerDisposition ? [truth.subject] : []), ...truth.exceptions.map((entry) => entry.subject)];
    const failures: string[] = [];
    checkShapeTruth(jobId, truth, rowsOps('ledger', planted), (what) => failures.push(what));
    const undecided = failures.filter((what) => /is undefined, the truth plants/.test(what));
    assert.equal(undecided.length, planted.length, jobId + ' fails each planted row: ' + failures.join(' | '));
  });
}

test('a table region\'s rows are not read as ledger rows', () => {
  const truth = tenant.scenarios.find((scenario) => scenario.jobId === 'M04')!.groundTruth;
  if (truth.shape !== 'investigate') throw new Error('M04 investigates');
  const failures: string[] = [];
  checkShapeTruth('M11', truth, rowsOps('table', ['Cobbleworth Instruments']), (what) => failures.push(what));
  assert.deepEqual(failures.filter((what) => /^ledger row /.test(what)), []);
});
