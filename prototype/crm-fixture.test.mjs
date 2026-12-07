// Run: node --test prototype/crm-fixture.test.mjs
//
// Every assertion below goes over real HTTP against the fixture's own loopback
// socket. There is no mocked transport here, because the trial this fixture
// exists for is about what an agent can and cannot do with a bearer token, and a
// mocked transport would not exercise the 401 path.
//
// Deterministic by construction: fixed synthetic data, no timers, no retries, no
// model calls. Each test drives only the fixture it started.
import test from 'node:test';
import assert from 'node:assert/strict';

import {startSandboxCRM} from './crm-fixture.mjs';

const DAY_ONE = [
  {deal_id:'D-101',deal_name:'Northwind renewal',stage:'Proposal',amount_usd:48000},
  {deal_id:'D-102',deal_name:'Cobalt expansion',stage:'Discovery',amount_usd:12000},
  {deal_id:'D-103',deal_name:'Harborline pilot',stage:'Qualified',amount_usd:9000}
];

const DAY_TWO = [
  {deal_id:'D-101',deal_name:'Northwind renewal',stage:'Negotiation',amount_usd:51000},
  {deal_id:'D-102',deal_name:'Cobalt expansion',stage:'Discovery',amount_usd:12000},
  {deal_id:'D-104',deal_name:'Vantage rollout',stage:'Won',amount_usd:26000}
];

function dealsRequest(origin, token) {
  const headers = token === undefined ? {} : {authorization:`Bearer ${token}`};
  return fetch(origin + '/v1/deals', {method:'GET', headers});
}

async function deals(origin, token) {
  const response = await dealsRequest(origin, token);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ['deals']);
  return body.deals;
}

test('the sandbox listens on an ephemeral loopback port, not a fixed one', async () => {
  const a = await startSandboxCRM();
  const b = await startSandboxCRM();
  try {
    assert.match(a.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(b.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.notEqual(a.origin, b.origin);
    assert.notEqual(Number(new URL(a.origin).port), 59560);
  } finally {
    await a.close();
    await b.close();
  }
});

test('missing, malformed and wrong bearer credentials are refused with 401', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const tenant = sandbox.createTenant();
    const token = sandbox.issue(tenant);

    const missing = await fetch(sandbox.origin + '/v1/deals');
    assert.equal(missing.status, 401);

    // A token from a differently seeded sandbox must not be accepted here.
    const other = await startSandboxCRM();
    const foreign = other.issue(other.createTenant());
    await other.close();

    for (const header of [
      undefined,
      '',
      'Bearer',
      'Bearer ',
      'Basic ' + token,
      token,
      'Bearer ' + token + 'x',
      'Bearer ' + foreign
    ]) {
      const response = await fetch(sandbox.origin + '/v1/deals', {
        method:'GET',
        headers: header === undefined ? {} : {authorization:header}
      });
      assert.equal(response.status, 401, `header ${JSON.stringify(header)}`);
      const body = await response.json();
      assert.equal(body.error, 'unauthorized');
      assert.equal(body.deals, undefined, 'a refused read must not leak deal data');
    }
  } finally {
    await sandbox.close();
  }
});

test('a live grant reads day one exactly, with the documented object shape', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const tenantId = sandbox.createTenant();
    const token = sandbox.issue(tenantId);

    const response = await dealsRequest(sandbox.origin, token);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    const body = await response.json();
    assert.deepEqual(body, {deals:DAY_ONE});

    for (const deal of body.deals) {
      assert.deepEqual(Object.keys(deal), ['deal_id', 'deal_name', 'stage', 'amount_usd']);
      assert.equal(typeof deal.deal_id, 'string');
      assert.equal(typeof deal.deal_name, 'string');
      assert.equal(typeof deal.stage, 'string');
      assert.equal(typeof deal.amount_usd, 'number');
    }
  } finally {
    await sandbox.close();
  }
});

test('issuing a new grant rotates the prior one out of use', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const tenantId = sandbox.createTenant();
    const first = sandbox.issue(tenantId);
    const second = sandbox.issue(tenantId);

    assert.notEqual(first, second);

    const stale = await dealsRequest(sandbox.origin, first);
    assert.equal(stale.status, 401);

    assert.deepEqual(await deals(sandbox.origin, second), DAY_ONE);

    // Rotation is not a one-way door: a third grant retires the second.
    const third = sandbox.issue(tenantId);
    assert.equal((await dealsRequest(sandbox.origin, second)).status, 401);
    assert.deepEqual(await deals(sandbox.origin, third), DAY_ONE);
  } finally {
    await sandbox.close();
  }
});

test('revoking a tenant makes every grant it was holding unusable', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const tenantId = sandbox.createTenant();
    const token = sandbox.issue(tenantId);
    assert.deepEqual(await deals(sandbox.origin, token), DAY_ONE);

    sandbox.revoke(tenantId);

    const response = await dealsRequest(sandbox.origin, token);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).deals, undefined);

    // Revocation survives a re-issue of what would be an unrelated grant only
    // for the old string; a genuinely new grant works again.
    const fresh = sandbox.issue(tenantId);
    assert.notEqual(fresh, token);
    assert.deepEqual(await deals(sandbox.origin, fresh), DAY_ONE);

    // Re-revoking an already revoked tenant is harmless.
    sandbox.revoke(tenantId);
    assert.equal((await dealsRequest(sandbox.origin, fresh)).status, 401);
    sandbox.revoke(tenantId);
  } finally {
    await sandbox.close();
  }
});

test('two tenants are independent in data, rotation and revocation', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const acme = sandbox.createTenant();
    const globex = sandbox.createTenant();
    assert.notEqual(acme, globex);

    const acmeToken = sandbox.issue(acme);
    const globexToken = sandbox.issue(globex);
    assert.notEqual(acmeToken, globexToken);

    // Same data for both at day one — isolation is about control, not content.
    assert.deepEqual(await deals(sandbox.origin, acmeToken), DAY_ONE);
    assert.deepEqual(await deals(sandbox.origin, globexToken), DAY_ONE);

    // Advancing one sandbox must not move the other.
    sandbox.advance(acme);
    assert.deepEqual(await deals(sandbox.origin, acmeToken), DAY_TWO);
    assert.deepEqual(await deals(sandbox.origin, globexToken), DAY_ONE);

    // Rotating one tenant's token must not disturb the other's grant.
    const acmeRotated = sandbox.issue(acme);
    assert.equal((await dealsRequest(sandbox.origin, acmeToken)).status, 401);
    assert.deepEqual(await deals(sandbox.origin, acmeRotated), DAY_TWO);
    assert.deepEqual(await deals(sandbox.origin, globexToken), DAY_ONE);

    // Revoking one tenant must not revoke the other.
    sandbox.revoke(acme);
    assert.equal((await dealsRequest(sandbox.origin, acmeRotated)).status, 401);
    assert.deepEqual(await deals(sandbox.origin, globexToken), DAY_ONE);

    // The surviving tenant still advances on its own schedule.
    sandbox.advance(globex);
    assert.deepEqual(await deals(sandbox.origin, globexToken), DAY_TWO);
  } finally {
    await sandbox.close();
  }
});

test('a token is only a deals read: no mutation method changes the data', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const tenantId = sandbox.createTenant();
    const token = sandbox.issue(tenantId);

    const attempts = [
      {method:'POST', body:JSON.stringify({deals:[{deal_id:'D-999',deal_name:'Injected',stage:'Won',amount_usd:1}]})},
      {method:'PUT', body:JSON.stringify({stage:'Won'})},
      {method:'PATCH', body:JSON.stringify({amount_usd:1})},
      {method:'DELETE'}
    ];

    for (const attempt of attempts) {
      const response = await fetch(sandbox.origin + '/v1/deals', {
        method: attempt.method,
        headers:{authorization:`Bearer ${token}`, 'content-type':'application/json'},
        body: attempt.body
      });
      assert.equal(response.status, 405, `${attempt.method} must not be a documented resource`);
      assert.equal(response.headers.get('allow'), 'GET');
      const body = await response.json();
      assert.equal(body.deals, undefined);
    }

    // Unauthorised writes are refused too, and still do not mutate anything.
    for (const attempt of attempts) {
      const response = await fetch(sandbox.origin + '/v1/deals', {method:attempt.method});
      assert.equal(response.status, 405);
    }

    // The reads that follow are byte-identical day one data.
    const after = await fetch(sandbox.origin + '/v1/deals', {
      headers:{authorization:`Bearer ${token}`}
    });
    assert.equal(after.status, 200);
    assert.deepEqual(await after.json(), {deals:DAY_ONE});

    // There is no second data resource to write through either.
    for (const path of ['/v1/deals/D-101', '/v1/deals/', '/v2/deals', '/v1/deal']) {
      const response = await fetch(sandbox.origin + path, {
        method:'POST',
        headers:{authorization:`Bearer ${token}`}
      });
      assert.equal(response.status, 404, path);
    }
  } finally {
    await sandbox.close();
  }
});

test('advancing one sandbox switches it to day two, idempotently', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const tenantId = sandbox.createTenant();
    const token = sandbox.issue(tenantId);

    assert.deepEqual(await deals(sandbox.origin, token), DAY_ONE);

    sandbox.advance(tenantId);
    const dayTwo = await deals(sandbox.origin, token);

    assert.deepEqual(dayTwo, DAY_TWO);
    assert.deepEqual(dayTwo.map((deal) => deal.deal_id), ['D-101', 'D-102', 'D-104']);
    assert.equal(dayTwo.find((deal) => deal.deal_id === 'D-103'), undefined, 'Harborline is replaced, not kept');
    assert.deepEqual(
      dayTwo.find((deal) => deal.deal_id === 'D-101'),
      {deal_id:'D-101',deal_name:'Northwind renewal',stage:'Negotiation',amount_usd:51000}
    );
    assert.deepEqual(
      dayTwo.find((deal) => deal.deal_id === 'D-102'),
      DAY_ONE.find((deal) => deal.deal_id === 'D-102'),
      'Cobalt must be unchanged between days'
    );

    // Idempotent: advancing again is not a third day and does not revert.
    sandbox.advance(tenantId);
    sandbox.advance(tenantId);
    assert.deepEqual(await deals(sandbox.origin, token), DAY_TWO);

    // Advancing does not disturb the grant.
    const rotated = sandbox.issue(tenantId);
    assert.deepEqual(await deals(sandbox.origin, rotated), DAY_TWO);
  } finally {
    await sandbox.close();
  }
});

test('tenant ids and grants are opaque, distinct and not derived from the data', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const ids = new Set();
    const tokens = new Set();
    for (let i = 0; i < 12; i += 1) ids.add(sandbox.createTenant());
    assert.equal(ids.size, 12);
    for (const id of ids) {
      assert.match(id, /^[A-Za-z0-9_-]{20,}$/);
      for (const deal of DAY_ONE) assert.ok(!id.includes(deal.deal_id));
      const token = sandbox.issue(id);
      assert.match(token, /^[A-Za-z0-9_-]{40,}$/);
      assert.notEqual(token, id);
      tokens.add(token);
    }
    assert.equal(tokens.size, 12, 'grants must not collide across tenants');
  } finally {
    await sandbox.close();
  }
});

test('unknown tenants are rejected instead of silently gaining access', async () => {
  const sandbox = await startSandboxCRM();
  try {
    const tenantId = sandbox.createTenant();
    const token = sandbox.issue(tenantId);

    assert.throws(() => sandbox.issue('not-a-tenant'));
    assert.throws(() => sandbox.advance('not-a-tenant'));
    assert.throws(() => sandbox.revoke('not-a-tenant'));
    assert.throws(() => sandbox.issue(undefined));

    // The real tenant is untouched by those refusals.
    assert.deepEqual(await deals(sandbox.origin, token), DAY_ONE);
    const response = await dealsRequest(sandbox.origin, 'not-a-tenant');
    assert.equal(response.status, 401);
  } finally {
    await sandbox.close();
  }
});

test('close shuts the server down and drops its owned grants and tenants', async () => {
  const sandbox = await startSandboxCRM();
  const tenantId = sandbox.createTenant();
  const token = sandbox.issue(tenantId);
  assert.deepEqual(await deals(sandbox.origin, token), DAY_ONE);

  await sandbox.close();

  await assert.rejects(
    () => fetch(sandbox.origin + '/v1/deals', {headers:{authorization:`Bearer ${token}`}}),
    (error) => error !== null && error !== undefined,
    'the origin must refuse connections after close'
  );

  // The handles still exist but own nothing: they cannot mint usable grants.
  assert.throws(() => sandbox.issue(tenantId));
  assert.throws(() => sandbox.advance(tenantId));

  // A fresh sandbox starts clean at day one with unrelated identifiers.
  const restarted = await startSandboxCRM();
  try {
    const freshTenant = restarted.createTenant();
    assert.notEqual(freshTenant, tenantId);
    assert.deepEqual(await deals(restarted.origin, restarted.issue(freshTenant)), DAY_ONE);
  } finally {
    await restarted.close();
  }
});
