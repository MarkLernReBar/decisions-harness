// The P4-B fix round's own tests (briefs/p4b-fix-define-communicate.md). Each one holds the
// runtime to a finding the round fixed: a case's scope is the records the material names (R-F8),
// "moved between parents mid-month" is bounded by the clock and the rule's window (R-F12),
// "seats added at close" counts only the contract in force (R-F13), the answer to a case is the
// one message that replies to its question (R-F21a), the class order is the ruling's and its
// margins are the recorded measurement (R-F11), and the unseen case comes from the collection the
// policy names, with no class value in the config (R-F9).
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {readFileSync} from 'node:fs';
import {StageConfigs} from '../src/contracts/stage-config.ts';
import type {CaseFieldRule, DefinePolicy} from '../src/contracts/stage-config.ts';
import {ANSWER_BARS} from '../server/decisions.ts';
import {TenantBuilder, buildTenant, hashSeed, mulberry32} from '../server/tenant/world.ts';
import {createTenantSource} from '../server/tenant/source.ts';
import {JobSession, type RuntimeDeps} from '../server/runtime.ts';
import {readCase, runDefineStage, runTeachingStage} from '../server/engines/define.ts';
import type {TeachingRule} from '../src/contracts/stage-config.ts';

const configs = StageConfigs.parse(JSON.parse(readFileSync(new URL('../library/stage-configs.json', import.meta.url), 'utf8')));
// N09's classes and the reply the real reranker was measured on (R-F11).
import {CRANE_REPLY, RULING_CLASSES} from '../server/tenant/scenarios/N09.ts';

const derived = (rule: 'seats-added-at-close' | 'moved-parent-mid-month'): CaseFieldRule => ({field: rule, label: rule, type: 'number', read: {kind: 'derived', rule}});

const session = (tenant: ReturnType<typeof createTenantSource>, tenantId: string): JobSession => new JobSession('p4b-test', 'cap-test', {
  tenant, tenantId, library: [], configs,
  model: {async probability() { return {probability: 0.99, model: 'stub'}; }, async rank(_query: string, candidates: readonly {id: string}[]) { return candidates.map((candidate, index) => ({id: candidate.id, score: index === 0 ? 0.99 : 0.05})); }},
  stream: async function* () { yield ''; }, generate: async () => ({value: {sentences: []}, tokens: 0}), now: () => 0,
} as unknown as RuntimeDeps);

describe('R-F12/R-F13: a derived case field reads the records, not a made-up date', () => {
  const builder = new TenantBuilder('tenant-probe', mulberry32(hashSeed('p4b-probe')));
  const account = (name: string) => builder.account({name, domain: null, parentId: null, status: 'customer', implementation: 'live', ownerUserId: null, region: 'north-america', billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt: '2025-01-01T00:00:00.000Z', createdSource: 'salesforce', doNotContact: false});
  const active = {startsAt: '2026-01-01', endsAt: '2026-12-31', status: 'active' as const, signedAt: '2026-01-01T00:00:00.000Z'};
  // Mid-month: a transfer on the 15th of the effective month counts; one on the first day, one
  // before the window, and one dated after the tenant's clock do not.
  const mid = account('Mid Month');
  builder.parentTransfer({accountId: mid.id, fromParentId: null, toParentId: null, movedAt: '2026-10-15T09:00:00.000Z'});
  const firstDay = account('First Day');
  builder.parentTransfer({accountId: firstDay.id, fromParentId: null, toParentId: null, movedAt: '2026-10-01T09:00:00.000Z'});
  const beforeWindow = account('Before Window');
  builder.parentTransfer({accountId: beforeWindow.id, fromParentId: null, toParentId: null, movedAt: '2026-09-15T09:00:00.000Z'});
  const afterClock = account('After Clock');
  builder.parentTransfer({accountId: afterClock.id, fromParentId: null, toParentId: null, movedAt: '2026-11-14T09:00:00.000Z'});
  // Seats: only a change on a contract in force, dated on or before the clock, counts.
  const seats = account('Seats In Force');
  const seatsContract = builder.contract({accountId: seats.id, seats: 10, ...active});
  builder.seatChange({accountId: seats.id, contractId: seatsContract.id, seatsAdded: 7, changedAt: '2026-10-15T00:00:00.000Z', reason: 'Expansion.'});
  builder.seatChange({accountId: seats.id, contractId: seatsContract.id, seatsAdded: 5, changedAt: '2026-12-01T00:00:00.000Z', reason: 'After the clock.'});
  const ended = account('Seats Ended');
  const endedContract = builder.contract({accountId: ended.id, seats: 5, startsAt: '2024-01-01', endsAt: '2025-12-31', status: 'ended', signedAt: '2024-01-01T00:00:00.000Z'});
  builder.seatChange({accountId: ended.id, contractId: endedContract.id, seatsAdded: 3, changedAt: '2025-06-01T00:00:00.000Z', reason: 'Old.'});
  const tenant = createTenantSource(builder.tenant('p4b-probe'));
  const tenantId = 'tenant-probe';
  const window = {from: '2026-10-01', to: null};
  const policy = (read: CaseFieldRule): DefinePolicy => ({kind: 'field-definition', definitionId: 'probe', subject: 'probe', source: {kind: 'tenant-record', collection: 'signed-definitions', matchOn: 'subject'}, object: 'account', field: 'domain', fields: [read], cases: {record: 'account', idField: 'id', labelField: 'name', cover: 'every-class', maxCases: 50, scope: {kind: 'named-in-material'}}, writersFrom: 'field-writers', consumersFrom: 'field-consumers'}) as unknown as DefinePolicy;
  const value = (record: Parameters<typeof readCase>[1], read: CaseFieldRule) => readCase(policy(read), record, tenant, tenantId, window).facts[read.field];

  test('mid-month counts only a transfer inside the window and on or before the clock', () => {
    assert.equal(value(mid, derived('moved-parent-mid-month')), true, 'a transfer on the 15th of the effective month counts');
    assert.equal(value(firstDay, derived('moved-parent-mid-month')), false, 'the month\'s first day is not mid-month');
    assert.equal(value(beforeWindow, derived('moved-parent-mid-month')), false, 'a transfer before the effective window does not count');
    assert.equal(value(afterClock, derived('moved-parent-mid-month')), false, 'a transfer dated after the tenant\'s clock does not count');
  });

  test('seats added counts only the contract in force, dated on or before the clock', () => {
    assert.equal(value(seats, derived('seats-added-at-close')), 7, 'only the change before the clock on the contract in force counts');
    assert.equal(value(ended, derived('seats-added-at-close')), 0, 'a change on a contract no longer in force does not count');
  });
});

describe('R-F8: the cases are the records the material names', () => {
  const builder = new TenantBuilder('tenant-scope', mulberry32(hashSeed('p4b-scope')));
  const account = (name: string, status: 'customer' | 'prospect') => builder.account({name, domain: null, parentId: null, status, implementation: 'live', ownerUserId: null, region: 'north-america', billingLocation: {city: 'Toledo', region: 'north-america', country: 'US'}, plantLocations: [], createdAt: '2025-01-01T00:00:00.000Z', createdSource: 'salesforce', doNotContact: false});
  const inScope = account('In Scope Works', 'customer');
  const outOfScope = account('Out Of Scope Works', 'prospect');
  builder.signedDefinition({id: 'def-probe', kind: 'booking-type', subject: 'probe-rule', words: 'A customer counts.', fields: [{field: 'status', label: 'Status', type: 'text'}], classes: [{classId: 'counts', label: 'Counts', when: {field: 'status', op: 'eq', value: 'customer'}}, {classId: 'other', label: 'Other'}], ownerUserId: 'user-nobody', signedByUserId: null, effectiveFrom: '2025-01-01', effectiveTo: null, signedAt: '2025-01-01T00:00:00.000Z'});
  const tenant = createTenantSource(builder.tenant('p4b-scope'));
  const tenantId = 'tenant-scope';
  const policy: DefinePolicy = {kind: 'signed-definition', definitionId: 'probe', subject: 'probe-rule', source: {kind: 'tenant-record', collection: 'signed-definitions', matchOn: 'subject'}, fields: [{field: 'status', label: 'Status', type: 'text', read: {kind: 'record-field', record: 'account', field: 'status'}}], cases: {record: 'account', idField: 'id', labelField: 'name', cover: 'every-class', maxCases: 50, scope: {kind: 'named-in-material'}}} as unknown as DefinePolicy;

  test('a record the material names is classified, and one it does not name is left out', () => {
    // The material names only In Scope Works; before the fix a hand-picked id list decided the
    // pool, so this record was invisible.
    const material = [{id: 'm1', title: 'records', kind: 'file' as const, text: 'Accounts: ' + inScope.id + '.'}];
    const made = session(tenant, tenantId);
    runDefineStage(made, 's1', policy, tenant, tenantId, 'probe-rule', material);
    const classified = made.ops.find((op) => op.op === 'cases.classified');
    assert.ok(classified && classified.op === 'cases.classified');
    assert.deepEqual(classified.cases.map((entry) => entry.caseId), [inScope.id]);
    assert.ok(!classified.cases.some((entry) => entry.caseId === outOfScope.id), 'a record the material does not name is not a case');
  });

  test('a record that meets the scope but is not among the expected cases is classified too', () => {
    // The failing-first probe: name a record the truth does not hold. After the fix it is in the
    // pool, so a truth comparison catches it.
    const extra = account('Also Named Works', 'customer');
    const material = [{id: 'm1', title: 'records', kind: 'file' as const, text: 'Accounts: ' + inScope.id + ', ' + extra.id + '.'}];
    const made = session(tenant, tenantId);
    runDefineStage(made, 's1', policy, tenant, tenantId, 'probe-rule', material);
    const classified = made.ops.find((op) => op.op === 'cases.classified');
    assert.ok(classified && classified.op === 'cases.classified');
    assert.deepEqual(classified.cases.map((entry) => entry.caseId).sort(), [extra.id, inScope.id].sort());
  });

  test('material naming a longer id does not scope the shorter one', () => {
    // The id is a whole token: our-scope-2 is not our-scope, so the pool is empty and the stage
    // stops rather than classifying the record the longer id merely contains.
    const material = [{id: 'm1', title: 'records', kind: 'file' as const, text: 'Accounts: ' + inScope.id + '-2.'}];
    const made = session(tenant, tenantId);
    assert.throws(() => runDefineStage(made, 's1', policy, tenant, tenantId, 'probe-rule', material), /No case of the definition could be read/);
  });

  test('a teaching check with no define result in the job stops with its reason', async () => {
    // The define stage's own result is the only place the rule's window comes from; a check that
    // finds none stops rather than reading the window from a made-up date.
    const made = session(tenant, tenantId);
    const teaching: TeachingRule = {definitionId: 'never-set', unseenFrom: 'colleague-queue', answers: {kind: 'operator', prompt: 'Which one is it?'}};
    await assert.rejects(
      () => runTeachingStage(made, 's1', 'c1', policy, teaching, tenant, tenantId, {async probability() { return {probability: 0.99, model: 'stub'}; }, async rank() { return []; }}),
      /No definition never-set was set before its teaching check/,
    );
  });
});

describe('R-F11: the class order is the ruling\'s, and the margins are the recorded measurement', () => {
  const measured = JSON.parse(readFileSync(new URL('./fixtures/measurements/answers.json', import.meta.url), 'utf8')) as {classes: {classId: string; label: string}[]; rows: {text: string; expected: string | null; topClassId: string; topScore: number; margin: number}[]};

  test('the ruling states its classes in the order the measurement used', () => {
    assert.deepEqual(RULING_CLASSES.map((rule) => rule.classId), measured.classes.map((entry) => entry.classId));
    assert.deepEqual(RULING_CLASSES.map((rule) => rule.label), measured.classes.map((entry) => entry.label));
  });

  test('the reply that answers the unseen case clears the bars the measurement recorded', () => {
    const row = measured.rows.find((entry) => entry.text === CRANE_REPLY && entry.expected === 'recalculated');
    assert.ok(row, 'the reply is the one measured');
    assert.equal(row.topClassId, 'recalculated', 'the measurement settles the recalculated branch');
    assert.ok(row.topScore >= ANSWER_BARS.top, 'the top clears the top bar');
    assert.ok(row.margin >= ANSWER_BARS.margin, 'the margin clears the margin bar');
  });
});

describe('R-F9: the unseen case comes from the collection the policy names', () => {
  test('N09 reads the cases the channel answers and N13 the case a colleague queue names, with no class in a config', () => {
    const n13 = configs['N13']!.s1!.define as unknown as {teaching: {unseenFrom: string; mustShowClass?: unknown}};
    const n09 = configs['N09']!.s1!.define as unknown as {teaching: {unseenFrom: string}};
    assert.equal(n13.teaching.unseenFrom, 'colleague-queue');
    assert.equal(n09.teaching.unseenFrom, 'later-cases');
    assert.equal(n13.teaching.mustShowClass, undefined, 'a class value no longer sits in the config');
  });
});
