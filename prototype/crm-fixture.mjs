// Loopback CRM with two synthetic snapshots and a scoped read grant per tenant.
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';

const HOST = '127.0.0.1';
const DEALS_PATH = '/v1/deals';
const SCOPE = 'deals:read';

// Synthetic, fixed, and deliberately small. Day one is the world the connector
// first sees; day two is the same world after one renewal moved, one deal did
// not move at all, and one deal was lost and replaced.
const DAY_ONE = Object.freeze([
  Object.freeze({deal_id:'D-101',deal_name:'Northwind renewal',stage:'Proposal',amount_usd:48000}),
  Object.freeze({deal_id:'D-102',deal_name:'Cobalt expansion',stage:'Discovery',amount_usd:12000}),
  Object.freeze({deal_id:'D-103',deal_name:'Harborline pilot',stage:'Qualified',amount_usd:9000})
]);

const DAY_TWO = Object.freeze([
  Object.freeze({deal_id:'D-101',deal_name:'Northwind renewal',stage:'Negotiation',amount_usd:51000}),
  Object.freeze({deal_id:'D-102',deal_name:'Cobalt expansion',stage:'Discovery',amount_usd:12000}),
  Object.freeze({deal_id:'D-104',deal_name:'Vantage rollout',stage:'Won',amount_usd:26000})
]);

const DAYS = Object.freeze({1: DAY_ONE, 2: DAY_TWO});

function opaque(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type':'application/json; charset=utf-8',
    'content-length':Buffer.byteLength(payload),
    'cache-control':'no-store',
    ...extraHeaders
  });
  res.end(payload);
}

function bearerOf(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer[ ]+(\S+)$/.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * Start the sandbox on an ephemeral loopback port.
 *
 * @returns {Promise<{
 *   origin: string,
 *   createTenant: () => string,
 *   issue: (tenantId: string) => string,
 *   advance: (tenantId: string) => void,
 *   revoke: (tenantId: string) => void,
 *   close: () => Promise<void>
 * }>}
 */
export async function startSandboxCRM() {
  // tenantId -> {day: 1|2}
  const tenants = new Map();
  // Revocation and rotation remove a grant from the same table consulted on each read.
  const grants = new Map();

  function requireTenant(tenantId) {
    if (typeof tenantId !== 'string' || !tenants.has(tenantId)) {
      throw new Error('unknown sandbox tenant');
    }
    return tenants.get(tenantId);
  }

  const server = createServer((req, res) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://sandbox.invalid').pathname;
    } catch {
      sendJson(res, 400, {error:'bad_request'});
      return;
    }

    if (pathname !== DEALS_PATH) {
      sendJson(res, 404, {error:'not_found'});
      return;
    }

    // There is no HTTP mutation endpoint by design. Refuse every method except
    // the one read, and never touch the data while doing it.
    if (req.method !== 'GET') {
      sendJson(res, 405, {error:'method_not_allowed'}, {allow:'GET'});
      return;
    }

    const token = bearerOf(req);
    if (!token) {
      sendJson(res, 401, {error:'unauthorized'});
      return;
    }

    const grant = grants.get(token);
    if (!grant || grant.scope !== SCOPE || !tenants.has(grant.tenantId)) {
      sendJson(res, 401, {error:'unauthorized'});
      return;
    }

    const tenant = tenants.get(grant.tenantId);
    const deals = DAYS[tenant.day].map((deal) => ({...deal}));
    sendJson(res, 200, {deals});
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, HOST);
  });

  const {port} = server.address();
  const origin = `http://${HOST}:${port}`;

  return {
    origin,

    createTenant() {
      const tenantId = opaque(18);
      tenants.set(tenantId, {day:1});
      return tenantId;
    },

    issue(tenantId) {
      requireTenant(tenantId);
      // Rotate: drop this tenant's existing grants before minting the new one, so
      // a prior token can never be presented alongside the current token.
      for (const [token, grant] of grants) {
        if (grant.tenantId === tenantId) grants.delete(token);
      }
      const token = opaque(32);
      grants.set(token, {tenantId, scope:SCOPE});
      return token;
    },

    advance(tenantId) {
      const tenant = requireTenant(tenantId);
      tenant.day = 2; // idempotent: advancing again stays on day two
    },

    revoke(tenantId) {
      requireTenant(tenantId);
      for (const [token, grant] of grants) {
        if (grant.tenantId === tenantId) grants.delete(token);
      }
    },

    async close() {
      grants.clear();
      tenants.clear();
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    }
  };
}
