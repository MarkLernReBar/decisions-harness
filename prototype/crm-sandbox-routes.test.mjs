import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {requestListener} from './live.mjs';

async function workspace(t) {
  const state = {get authority() { return '127.0.0.1:' + server.address().port; }};
  const server = createServer(requestListener(state));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = 'http://' + state.authority;
  const get = (path, cookie = '') => fetch(base + '/api/crm-sandbox/' + path, {headers: {cookie}});
  const command = (action, cookie = '', origin = base, body = '{}') =>
    fetch(base + '/api/crm-sandbox/' + action, {method: 'POST', headers: {cookie, origin, 'content-type':'application/json'}, body});
  return {base, get, command};
}

test('authorize, reread changed deals, revoke, reconnect, and isolate a second browser', async t => {
  const {get,command} = await workspace(t);
  assert.equal((await get('deals')).status, 401);
  assert.equal((await command('authorize', '', 'https://other.invalid')).status, 403);
  const grant = await command('authorize');
  assert.equal(grant.status, 200);
  const header = grant.headers.get('set-cookie');
  assert.ok(header.includes('HttpOnly') && header.includes('SameSite=Strict') && header.includes('Path=/api/crm-sandbox/'));
  assert.deepEqual(await grant.json(), {day: 1, authorized: true});
  const cookie = header.split(';')[0];
  const snapshot = async c => {
    const res = await get('deals', c);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const {deals} = await res.json();
    return deals.map(({deal_id, stage, amount_usd}) => [deal_id, stage, amount_usd]);
  };
  const before = await snapshot(cookie);
  assert.deepEqual(before, [['D-101','Proposal',48000],['D-102','Discovery',12000],['D-103','Qualified',9000]]);
  assert.equal((await get('deals')).status, 401);
  assert.equal((await command('advance', '', undefined)).status, 401);
  const second = (await command('authorize')).headers.get('set-cookie').split(';')[0];
  assert.equal((await command('advance', cookie)).status, 200);
  const after = await snapshot(cookie);
  assert.deepEqual(after, [['D-101','Negotiation',51000],['D-102','Discovery',12000],['D-104','Won',26000]]);
  assert.deepEqual(await snapshot(second), before);
  assert.equal((await command('revoke', cookie)).status, 200);
  assert.equal((await get('deals',cookie)).status, 401);
  assert.deepEqual(await snapshot(second), before);
  assert.equal((await command('authorize', cookie)).status, 200);
  assert.deepEqual(await snapshot(cookie), after);
});

test('commands and reads are fixed local operations', async t => {
  const {base, get, command} = await workspace(t);
  assert.equal((await get('authorize')).status, 405);
  assert.equal((await command('deals')).status, 405);
  assert.equal((await command('authorize','',base,'{"tenant":"another"}')).status, 400);
  assert.equal((await get('unknown')).status, 404);
  assert.equal((await get('deals?tenant=another')).status, 404);
  const page = await fetch(base + '/crm-sandbox');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /synthetic deals/);
});
