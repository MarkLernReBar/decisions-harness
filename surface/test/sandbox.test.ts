// The local CRM sandbox (ADR 0011): a copy-on-write overlay over the tenant, whole-set apply,
// a change log, and copies for a replay. Nothing writes the base tenant.
import assert from 'node:assert/strict';
import {describe, test} from 'node:test';
import {createTenantSource} from '../server/tenant/source.ts';
import {buildTenant} from '../server/tenant/world.ts';
import {createSandbox} from '../server/sandbox.ts';
import type {WriteSet} from '../src/contracts/stream.ts';

const tenant = buildTenant('phase-1', 'tenant-a');
const source = createTenantSource(tenant);
const account = tenant.accounts.find((entry) => entry.ownerUserId !== null)!;
const other = tenant.accounts.find((entry) => entry.id !== account.id)!;
const rule = tenant.routingRules[0]!;

describe('the sandbox', () => {
  test('reads a place from the tenant, and refuses one the tenant does not hold', () => {
    const sandbox = createSandbox(source, tenant.tenantId);
    const [value] = sandbox.read([{object: 'account', recordId: account.id, field: 'ownerUserId'}]);
    assert.equal(value!.value, account.ownerUserId);
    // A value of null would say the place exists and is empty; an unheld place is refused.
    assert.throws(() => sandbox.read([{object: 'account', recordId: 'acct-nope', field: 'ownerUserId'}]), /does not hold account acct-nope ownerUserId/);
    assert.throws(() => sandbox.read([{object: 'account', recordId: account.id, field: 'nope'}]), /does not hold/);
    assert.throws(() => sandbox.read([{object: 'account', recordId: account.id, field: 'billingLocation'}]), /does not hold/, 'an object-valued field is not a place');
    assert.throws(() => sandbox.read([{object: 'no-such-object', recordId: account.id, field: 'ownerUserId'}]), /does not hold/);
  });

  test('applies a whole set, logs every place in order, and never writes the base tenant', () => {
    const sandbox = createSandbox(source, tenant.tenantId);
    const set: WriteSet = {
      writes: [
        {object: 'account', recordId: account.id, field: 'ownerUserId', before: account.ownerUserId, after: null},
        {object: 'routing-rule', recordId: rule.id, field: 'condition', before: rule.condition, after: 'A new condition.'},
      ],
    };
    assert.deepEqual(sandbox.apply(set), {applied: 2});
    assert.deepEqual(sandbox.changeLog(), set.writes.map(({object, recordId, field}) => ({object, recordId, field})));
    assert.equal(sandbox.read([{object: 'account', recordId: account.id, field: 'ownerUserId'}])[0]!.value, null);
    // The base tenant is untouched.
    assert.equal(source.accountById(tenant.tenantId, account.id)!.ownerUserId, account.ownerUserId);
    assert.equal(source.routingRules(tenant.tenantId)[0]!.condition, rule.condition);
  });

  test('refuses the whole set when a before is not the current value, and changes nothing', () => {
    const sandbox = createSandbox(source, tenant.tenantId);
    const set: WriteSet = {
      writes: [
        {object: 'account', recordId: account.id, field: 'ownerUserId', before: 'a value it does not hold', after: null},
        {object: 'routing-rule', recordId: rule.id, field: 'condition', before: rule.condition, after: 'A new condition.'},
      ],
    };
    const result = sandbox.apply(set);
    assert.ok('refused' in result && /is .*not .*as the preview read it/.test(result.refused), JSON.stringify(result));
    assert.deepEqual(sandbox.changeLog(), [], 'a refused set changes nothing');
    assert.equal(sandbox.read([{object: 'routing-rule', recordId: rule.id, field: 'condition'}])[0]!.value, rule.condition);
  });

  test('refuses a place the tenant does not hold', () => {
    const sandbox = createSandbox(source, tenant.tenantId);
    const set: WriteSet = {writes: [{object: 'account', recordId: account.id, field: 'billingLocation', before: null, after: 'x'}]};
    const result = sandbox.apply(set);
    assert.ok('refused' in result && /cannot write account/.test(result.refused), JSON.stringify(result));
    assert.deepEqual(sandbox.changeLog(), []);
  });

  test('a copy shares nothing: applying to it leaves the sandbox and the log alone', () => {
    const sandbox = createSandbox(source, tenant.tenantId);
    const copy = sandbox.copy();
    const set: WriteSet = {writes: [{object: 'account', recordId: other.id, field: 'ownerUserId', before: other.ownerUserId, after: null}]};
    assert.deepEqual(copy.apply(set), {applied: 1});
    assert.deepEqual(copy.changeLog().length, 1, 'the copy logs its own write');
    assert.deepEqual(sandbox.changeLog(), [], 'the sandbox is untouched');
    assert.equal(sandbox.read([{object: 'account', recordId: other.id, field: 'ownerUserId'}])[0]!.value, other.ownerUserId);
    assert.equal(copy.read([{object: 'account', recordId: other.id, field: 'ownerUserId'}])[0]!.value, null);
  });
});
