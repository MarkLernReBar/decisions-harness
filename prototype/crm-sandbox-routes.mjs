import {randomBytes} from 'node:crypto';
import {startSandboxCRM} from './crm-fixture.mjs';

const prefix = '/api/crm-sandbox/';
const commands = new Set(['authorize', 'advance', 'revoke']);

function respond(res, status, body) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(body));
}

// The browser gets an opaque session. Only this adapter can present a tenant's grant at the CRM.
export function crmSandboxRoutes() {
  const sessions = new Map();
  let starting;

  function provider(server) {
    if (!starting) {
      starting = startSandboxCRM().catch(error => {
        starting = undefined;
        throw error;
      });
      const current = starting;
      server.once('close', () => {
        sessions.clear();
        current.then(fixture => fixture.close(), () => {});
      });
    }
    return starting;
  }

  return async function handle(req, res, authority) {
    const action = req.url.slice(prefix.length);
    const origin = 'http://' + authority;
    const cookieName = 'dh_sandbox_' + new URL(origin).port;
    const cookie = (req.headers.cookie || '').split(';').map(part => part.trim())
      .find(part => part.startsWith(cookieName + '='));
    let session = sessions.get(cookie?.slice(cookieName.length + 1));
    const status = () => ({authorized: Boolean(session?.grant), day: session?.day || 1});
    const unauthorized = () => respond(res, 401, {error: 'Open the CRM sandbox and authorize read access to reconnect your saved source.'});

    if (req.headers.origin && req.headers.origin !== origin) return respond(res, 403, {error: 'Use the local workspace.'});
    try {
      if (action === 'status' && req.method === 'GET') return respond(res, 200, status());
      if (action === 'deals' && req.method === 'GET') {
        if (!session?.grant) return unauthorized();
        const issued = session.grant;
        const crm = await provider(req.socket.server);
        const source = await fetch(crm.origin + '/v1/deals', {
          headers: {Authorization: 'Bearer ' + issued}, redirect: 'error', cache: 'no-store',
          signal: AbortSignal.timeout(5000)
        });
        if (source.status === 401 || source.status === 403) {
          if (session.grant === issued) session.grant = null;
          return unauthorized();
        }
        if (!source.ok) return respond(res, 502, {error: 'The sandbox CRM could not return its deals.'});
        const data = await source.json();
        if (session.grant !== issued) return unauthorized();
        if (!Array.isArray(data.deals)) return respond(res, 502, {error: 'The sandbox CRM returned an unreadable deal collection.'});
        return respond(res, 200, {deals: data.deals});
      }
      if (!commands.has(action)) {
        const known = action === 'status' || action === 'deals';
        if (known) res.setHeader('Allow', 'GET');
        return respond(res, known ? 405 : 404, {error: known ? 'This resource supports reads only.' : 'Unknown sandbox resource.'});
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return respond(res, 405, {error: 'Use the controls in the CRM sandbox.'});
      }
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
        return respond(res, 403, {error: 'Open the sandbox controls in this workspace.'});
      }
      // Commands accept no arguments. Resource addresses, grants and tenant identities come from the server.
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 64) return respond(res, 400, {error: 'Sandbox controls take no arguments.'});
      }
      if (!/^[{]\s*[}]$/.test(body.trim())) return respond(res, 400, {error: 'Sandbox controls take no arguments.'});
      if (action !== 'authorize' && !session) return unauthorized();
      const crm = await provider(req.socket.server);
      if (action === 'authorize') {
        if (!session) {
          const id = randomBytes(32).toString('base64url');
          session = {tenant: crm.createTenant(), day: 1, grant: null};
          sessions.set(id, session);
          res.setHeader('Set-Cookie', cookieName + '=' + id + '; Path=' + prefix + '; HttpOnly; SameSite=Strict');
        }
        session.grant = crm.issue(session.tenant);
      } else if (action === 'advance') {
        crm.advance(session.tenant);
        session.day = 2;
      } else {
        crm.revoke(session.tenant);
        session.grant = null;
      }
      return respond(res, 200, status());
    } catch {
      if (!res.destroyed && !res.headersSent) respond(res, 503, {error: 'The local CRM sandbox is unavailable. Reopen it and try again.'});
    }
  };
}
