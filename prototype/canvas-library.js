/* Canvas library — operator-connected sources and personal memory.
 *
 * A connector is a saved read-only GET endpoint plus the record location and
 * field mapping the operator approved. A memory is a note the operator wrote.
 * Both live in this browser only. This file:
 *
 *   - validates and stores those two things (localStorage, versioned),
 *   - fetches a connector in the browser with no credentials and no redirects,
 *   - asks the local service to name, map and select saved items,
 *   - turns a fresh response into the {id,title,text} sources the workspace runs on.
 *
 * Nothing is sent anywhere except the operator's own endpoint (a plain GET) and
 * this origin's /api/canvas/plan and /api/canvas/select. No stored rows are ever
 * reused: every run fetches the endpoint again.
 *
 * Loaded as a classic script; exposes window.CanvasLibrary.
 */
(function (root) {
  'use strict';

  var STORAGE_KEY = 'operator.canvas.library.v1';
  var RECOVERED_KEY = 'operator.canvas.library.v1.recovered';
  var SNAPSHOT_KEY = 'operator.canvas.snapshot.v1';
  var VERSION = 1;
  var API_VERSION = '1.0.0';

  /* The local CRM sandbox: a control page on this origin and the read facade it
     authorises with a path-scoped, HttpOnly browser session. No token is ever
     read, stored or written by this file. */
  var SANDBOX_PATH = '/api/crm-sandbox/deals';
  var SANDBOX_CONTROL_PATH = '/crm-sandbox';
  var SANDBOX_TASK = 'Track deals by stage and amount';
  var SANDBOX_HASH = '#connect-crm-sandbox';

  var LIMITS = Object.freeze({
    NAME_MAX: 80,
    PURPOSE_MAX: 240,
    SEMANTICS_MAX: 1000,
    LABEL_MAX: 60,
    MEMORY_TEXT_MAX: 1200,
    SOURCE_TITLE_MAX: 120,
    /* work-object.mjs refuses more than this per source and per run. */
    SOURCE_TEXT_MAX: 40000,
    MAX_TOTAL_SOURCE_TEXT: 160000,
    MAX_SOURCES: 16,
    MAX_CONNECTORS: 40,
    MAX_MEMORIES: 40,
    MAX_FIELDS: 40,
    MAX_COLLECTIONS: 6,
    PREVIEW_ROWS: 4,
    SCAN_ROWS: 50,
    MAX_ROWS: 5000,
    MAX_BYTES: 2 * 1024 * 1024,
    FETCH_MS: 20000,
    PLAN_MS: 60000,
    SELECT_MS: 60000
  });

  var FAILURE_HINTS = {
    cors: 'The endpoint could not be reached from this page — usually a network error or a missing CORS header. The browser refuses a cross-origin response without Access-Control-Allow-Origin.',
    status: 'The endpoint answered with an error status.',
    timeout: 'The endpoint did not answer in time.',
    scheme: 'That address is not allowed. Use https, or http on this machine (loopback only).',
    size: 'The response is larger than a snapshot this page will read.',
    parse: 'The response was not a JSON array of records or a CSV table.'
  };

  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  function trim(value) {
    return text(value).replace(/\r\n/g, '\n').trim();
  }

  function noop() {}

  function nowIso() {
    return new Date().toISOString();
  }

  function randomHex(bytes) {
    var out = '';
    var i;
    if (root.crypto && typeof root.crypto.getRandomValues === 'function') {
      var buf = new Uint8Array(bytes);
      root.crypto.getRandomValues(buf);
      for (i = 0; i < buf.length; i += 1) out += ('0' + buf[i].toString(16)).slice(-2);
    } else {
      for (i = 0; i < bytes; i += 1) out += ('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2);
    }
    return out;
  }

  function newId(prefix) {
    if (root.crypto && typeof root.crypto.randomUUID === 'function') {
      return prefix + '-' + root.crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    }
    return prefix + '-' + Date.now().toString(36) + randomHex(4);
  }

  function slug(value) {
    return trim(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  }

  function isAbort(error) {
    return Boolean(error) && (error.name === 'AbortError' || error.code === 20);
  }

  /* ---------------------------------------------------------------- storage */

  function storageOf(deps) {
    if (deps && deps.storage) return deps.storage;
    try {
      return root.localStorage || null;
    } catch (error) {
      return null;
    }
  }

  function emptyLibrary() {
    return { version: VERSION, connectors: [], memories: [], skipped: 0 };
  }

  function readRaw(storage) {
    if (!storage || typeof storage.getItem !== 'function') return null;
    try {
      return storage.getItem(STORAGE_KEY);
    } catch (error) {
      return null;
    }
  }

  /* A stored payload that cannot be read is kept, moved aside and reported. It
     is never deleted: the operator's own notes are not recoverable elsewhere. */
  function readLibrary(storage) {
    var raw = readRaw(storage);
    var library = emptyLibrary();
    if (raw === null || raw === '') {
      library.recovered = null;
      return library;
    }
    var data = null;
    try {
      data = JSON.parse(raw);
    } catch (error) {
      data = null;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      library.recovered = 'Saved sources could not be read. The original text was kept in this browser under ' + RECOVERED_KEY + '.';
      try {
        if (storage.setItem) storage.setItem(RECOVERED_KEY, raw);
      } catch (error) { /* the payload stays where it is */ }
      return library;
    }
    var skipped = 0;
    if (Array.isArray(data.connectors)) {
      data.connectors.forEach(function (entry) {
        var connector = readConnector(entry);
        if (connector && library.connectors.length < LIMITS.MAX_CONNECTORS) library.connectors.push(connector);
        else skipped += 1;
      });
    }
    if (Array.isArray(data.memories)) {
      data.memories.forEach(function (entry) {
        var memory = readMemory(entry);
        if (memory && library.memories.length < LIMITS.MAX_MEMORIES) library.memories.push(memory);
        else skipped += 1;
      });
    }
    library.skipped = skipped;
    library.recovered = null;
    return library;
  }

  function writeLibrary(storage, library) {
    if (!storage || typeof storage.setItem !== 'function') return false;
    var payload = {
      version: VERSION,
      connectors: (library.connectors || []).map(function (connector) {
        return {
          id: connector.id, kind: connector.kind === 'file' ? 'file' : 'connector', name: connector.name,
          purpose: connector.purpose, semantics: connector.semantics,
          url: connector.url, path: connector.path.slice(),
          locator: connector.locator, fileName: connector.fileName,
          key: connector.key, fields: connector.fields.map(function (field) {
            return { source: field.source, label: field.label };
          }),
          mapping: connector.mapping === 'manual' ? 'manual' : 'plan',
          sandbox: connector.sandbox === true,
          disabled: connector.disabled === true,
          useOnce: connector.useOnce === true,
          provenance: connector.provenance ? {
            descriptionUrl: connector.provenance.descriptionUrl,
            operation: connector.provenance.operation,
            resolvedAt: connector.provenance.resolvedAt
          } : undefined,
          createdAt: connector.createdAt, updatedAt: connector.updatedAt
        };
      }),
      memories: (library.memories || []).map(function (memory) {
        return {
          id: memory.id, kind: 'memory', name: memory.name, text: memory.text,
          disabled: memory.disabled === true,
          useOnce: memory.useOnce === true,
          createdAt: memory.createdAt, updatedAt: memory.updatedAt
        };
      })
    };
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch (error) {
      return false;
    }
  }

  /* ------------------------------------------------------------ validation */

  function readConnector(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var isFile = raw.kind === 'file';
    var file = isFile ? readFileRecord(raw) : null;
    if (isFile && !file) return null;
    var checked = isFile ? null : normalizeUrl(raw.url);
    if (!isFile && !checked.ok) return null;
    var name = trim(raw.name);
    if (!name || name.length > LIMITS.NAME_MAX) return null;
    var path = Array.isArray(raw.path) ? raw.path.map(function (part) {
      return typeof part === 'number' ? String(part) : text(part);
    }).filter(function (part) { return part !== ''; }) : null;
    if (path === null) return null;
    var key = trim(raw.key);
    if (!key || key.length > LIMITS.LABEL_MAX) return null;
    var fields = [];
    var seen = new Set();
    if (Array.isArray(raw.fields)) {
      raw.fields.forEach(function (field) {
        if (!field || typeof field !== 'object') return;
        var source = trim(field.source);
        var label = trim(field.label) || source;
        if (!source || source.length > LIMITS.LABEL_MAX) return;
        if (!label || label.length > LIMITS.LABEL_MAX) return;
        if (seen.has(source)) return;
        seen.add(source);
        if (fields.length < LIMITS.MAX_FIELDS) fields.push({ source: source, label: label });
      });
    }
    if (!fields.length) return null;
    var createdAt = text(raw.createdAt) || nowIso();
    var provenance = isFile ? null : readProvenance(raw.provenance, checked.url);
    var connector = {
      id: trim(raw.id) || newId('cnx'),
      kind: isFile ? 'file' : 'connector',
      name: name,
      purpose: trim(raw.purpose).slice(0, LIMITS.PURPOSE_MAX),
      semantics: trim(raw.semantics).slice(0, LIMITS.SEMANTICS_MAX),
      url: isFile ? '' : checked.url,
      path: path,
      key: key,
      fields: fields,
      mapping: raw.mapping === 'manual' ? 'manual' : 'plan',
      /* Only a definition saved for this origin's exact sandbox resource may
         carry the read session on later runs. A derived address never does. */
      sandbox: !isFile && raw.sandbox === true && checked.ok && isSandboxUrl(checked.url),
      disabled: raw.disabled === true,
      useOnce: raw.useOnce === true,
      createdAt: createdAt,
      updatedAt: text(raw.updatedAt) || createdAt
    };
    if (isFile) {
      connector.locator = file.locator;
      connector.fileName = file.fileName;
    }
    if (provenance) connector.provenance = provenance;
    return connector;
  }

  /* Lineage is local only: which description a saved read came from, and the
     operation label the resolver chose. The description address passes the same
     anonymous-URL policy as any other saved address. */
  var FILE_LOCATOR = /^fsrc-[a-f0-9]{8,40}$/;

  /* A local source keeps an opaque handle id from CanvasFileSource. No path, no
     bytes, no size: the file is re-read on every run. */
  function sanitizeFileName(value) {
    return trim(value).replace(/[\\/\u0000-\u001f\u007f]+/g, '-').replace(/^\.+/, '').slice(0, 120);
  }

  function readFileRecord(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var locator = trim(raw.locator);
    if (!FILE_LOCATOR.test(locator)) return null;
    return { locator: locator, fileName: sanitizeFileName(raw.fileName) };
  }

  function readProvenance(raw, dataUrl) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var description = normalizeUrl(raw.descriptionUrl);
    if (!description.ok || description.url === dataUrl) return null;
    return {
      descriptionUrl: description.url,
      operation: trim(raw.operation).slice(0, 200),
      resolvedAt: text(raw.resolvedAt) || nowIso()
    };
  }

  function readMemory(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var name = trim(raw.name);
    var body = trim(raw.text);
    if (!name || name.length > LIMITS.NAME_MAX) return null;
    if (!body || body.length > LIMITS.MEMORY_TEXT_MAX) return null;
    var createdAt = text(raw.createdAt) || nowIso();
    return {
      id: trim(raw.id) || newId('mem'),
      kind: 'memory',
      name: name,
      text: body,
      disabled: raw.disabled === true,
      useOnce: raw.useOnce === true,
      createdAt: createdAt,
      updatedAt: text(raw.updatedAt) || createdAt
    };
  }

  /* ------------------------------------------------------------- endpoint */

  var SECRET_PARAM = /(token|key|secret|password|passwd|signature|sig|auth|bearer|credential|session|cookie)/i;
  var LOOPBACK = ['127.0.0.1', 'localhost', '[::1]', '::1'];

  /* A connector URL is read by the browser, so the rules are the browser's:
     https anywhere, http only on this machine, no user info, no fragment, no
     redirects, and no parameter that looks like a credential. */
  function normalizeUrl(raw) {
    var value = trim(raw);
    if (!value) return { ok: false, message: 'Enter the endpoint address.' };
    if (value.length > 2048) return { ok: false, message: 'That address is too long.' };
    var url;
    try {
      url = new URL(value);
    } catch (error) {
      return { ok: false, message: 'That is not a complete address. Include https:// at the start.' };
    }
    if (url.username || url.password) {
      return { ok: false, message: 'Remove the user name and password from the address. This page never sends credentials.' };
    }
    if (url.hash) return { ok: false, message: 'Remove the #fragment from the address.' };
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return { ok: false, message: 'Use https, or http on this machine only.' };
    }
    if (url.protocol === 'http:' && LOOPBACK.indexOf(url.hostname) === -1) {
      return { ok: false, message: 'Plain http is only allowed on this machine (127.0.0.1 or localhost). Use https for a remote endpoint.' };
    }
    var params = url.searchParams.keys();
    for (var step = params.next(); !step.done; step = params.next()) {
      if (SECRET_PARAM.test(step.value)) {
        return { ok: false, message: 'The address carries a "' + step.value + '" parameter. A saved source must not store a secret; use the endpoint\'s own session or an address without it.' };
      }
    }
    return { ok: true, url: url.href };
  }

  /* The sandbox facade is this origin's own resource. Browser credentials are
     offered only for that exact address, and only when the caller says the
     operator (or a saved definition) chose it. A candidate resolved from a
     different description is never the sandbox, however its path looks. */
  function pageLocation() {
    var loc = root.location;
    if (!loc || typeof loc.origin !== 'string' || !loc.origin || loc.origin === 'null') return null;
    return loc;
  }

  function sandboxUrl() {
    var loc = pageLocation();
    if (!loc) return '';
    try {
      var url = new URL(SANDBOX_PATH, loc.origin);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
      return url.href;
    } catch (error) {
      return '';
    }
  }

  function isSandboxUrl(value) {
    var expected = sandboxUrl();
    if (!expected) return false;
    var checked = normalizeUrl(value);
    return checked.ok && checked.url === expected;
  }

  function requestSignal(signal, ms) {
    var timeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(ms) : null;
    if (!signal) return timeout || undefined;
    if (!timeout) return signal;
    if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeout]);
    return signal;
  }

  function failure(kind, message, extra) {
    var error = new Error(message);
    error.kind = kind;
    if (extra) Object.keys(extra).forEach(function (key) { error[key] = extra[key]; });
    return error;
  }

  function describeFailure(error) {
    if (!error) return 'Unknown failure.';
    if (error.kind && FAILURE_HINTS[error.kind]) return error.message || FAILURE_HINTS[error.kind];
    return error.message || 'Unknown failure.';
  }

  /* One plain GET, no redirects, no arbitrary server-side call. Every byte this
     page reads from an operator endpoint passes through here. Browser
     credentials are attached only for the sandbox facade, and only when the
     caller explicitly chose it; every other read stays anonymous. */
  async function fetchText(url, deps, signal, options) {
    var checked = normalizeUrl(url);
    if (!checked.ok) throw failure('scheme', checked.message);
    var net = deps && typeof deps.fetch === 'function' ? deps.fetch : root.fetch;
    if (typeof net !== 'function') throw failure('cors', 'This browser cannot fetch a saved endpoint.');
    var sandbox = Boolean(options && options.sandbox === true && isSandboxUrl(checked.url));
    var response;
    try {
      response = await net(checked.url, {
        method: 'GET',
        credentials: sandbox ? 'same-origin' : 'omit',
        redirect: 'error',
        mode: 'cors',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json, text/csv;q=0.9, text/plain;q=0.8' },
        signal: requestSignal(signal, LIMITS.FETCH_MS)
      });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw failure('cors', 'Could not reach ' + hostOf(checked.url) + '. ' + FAILURE_HINTS.cors, { cause: error });
    }
    if (!response || !response.ok) {
      var status = response ? response.status : 0;
      if (sandbox && status === 401) {
        throw failure('sandbox-auth',
          'The CRM sandbox read session is not authorized or has expired. Open ' + SANDBOX_CONTROL_PATH +
          ' and choose Authorize read access to reconnect, then fetch this source.',
          { status: status, repairUrl: SANDBOX_CONTROL_PATH });
      }
      throw failure('status', 'The endpoint answered ' + (status || 'without a response') + '.', { status: status });
    }
    var declared = Number(response.headers && response.headers.get ? response.headers.get('content-length') : 0);
    if (declared && declared > LIMITS.MAX_BYTES) {
      throw failure('size', 'The response is ' + Math.round(declared / 1024) + ' KB; this page reads at most ' + Math.round(LIMITS.MAX_BYTES / 1024) + ' KB.');
    }
    var body;
    try {
      body = await response.text();
    } catch (error) {
      if (isAbort(error)) throw error;
      throw failure('cors', 'The response could not be read from this page.', { cause: error });
    }
    if (body.length > LIMITS.MAX_BYTES) {
      throw failure('size', 'The response is larger than the ' + Math.round(LIMITS.MAX_BYTES / 1024) + ' KB this page reads.');
    }
    var contentType = response.headers && response.headers.get ? text(response.headers.get('content-type')) : '';
    var link = response.headers && response.headers.get ? text(response.headers.get('link')) : '';
    return { url: checked.url, body: body, contentType: contentType, link: link };
  }

  /* A description documents operations; it is never a record set, even though it
     contains arrays of names and parameters. */
  function looksLikeDescription(document) {
    return Boolean(document) && typeof document === 'object' && !Array.isArray(document) &&
      (typeof document.openapi === 'string' || typeof document.swagger === 'string');
  }

  function stripPeriod(value) {
    return text(value).replace(/\s*\.\s*$/, '');
  }

  /* A description stays readable to the operator but is never offered as records.
     A document that really does carry records is kept as data: the resolved read
     failed, the entered address still answers, and the operator keeps their rows. */
  function descriptionSnapshot(document, reason) {
    var snapshot;
    try {
      snapshot = readJsonDocument(document);
    } catch (error) {
      snapshot = { kind: 'json', data: document, collections: [] };
    }
    snapshot.resolveIgnored = reason;
    var empty = !snapshot.collections.some(function (collection) { return collection.recordCount > 0; });
    if (looksLikeDescription(document) || empty) {
      snapshot.description = true;
      snapshot.descriptionOnly = true;
    }
    return snapshot;
  }

  /* The local-file module exposes CanvasLocalFile with
     CanvasFileSource as an alias. Nothing here ever sees a disk path. */
  function fileSourceOf(deps) {
    if (deps && deps.fileSource) return deps.fileSource;
    if (deps && deps.localFile) return deps.localFile;
    return root.CanvasLocalFile || root.CanvasFileSource || null;
  }

  /* A local source is read through its handle on every run, then parsed by the
     same snapshot code an endpoint uses. No network is involved. */
  async function readFileSnapshot(connector, deps, signal) {
    var module = fileSourceOf(deps);
    if (!module || typeof module.read !== 'function') {
      throw failure('file', 'This browser has no local-file reader, so this source cannot be read.', {
        fileCode: 'unsupported',
        action: 'Choose the file again'
      });
    }
    if (signal && signal.aborted) throw failure('abort', 'Stopped.');
    var got;
    try {
      got = await module.read(connector.locator, { signal: signal || undefined });
    } catch (error) {
      if (isAbort(error) || (error && error.code === 'aborted')) throw failure('abort', 'Stopped.');
      throw failure('file', (error && error.message) || 'The local file could not be read.', {
        fileCode: (error && error.code) || 'unreadable',
        action: (error && error.action) || '',
        cause: error
      });
    }
    if (!got || typeof got !== 'object' || typeof got.text !== 'string') {
      throw failure('file', 'The local reader returned no text for this file.', {
        fileCode: 'unreadable',
        action: 'Choose the file again'
      });
    }
    if (got.text.length > LIMITS.MAX_BYTES) {
      throw failure('size', 'The file is larger than the ' + Math.round(LIMITS.MAX_BYTES / 1024) + ' KB this page reads.', {
        fileCode: 'size'
      });
    }
    var snapshot = readSnapshot(got.text, text(got.contentType) || '');
    snapshot.url = null;
    snapshot.file = {
      locator: connector.locator,
      name: sanitizeFileName(got.name) || sanitizeFileName(connector.fileName) || 'Local file',
      contentType: text(got.contentType)
    };
    return snapshot;
  }

  /* An OpenAPI description is not data. When the CanvasAPI submodule recognises
     one, its GET operation is used instead — same origin, same GET, same limits,
     and only after that address proves it holds records. Any failure keeps the
     address the operator entered. */
  async function resolveCandidate(document, entered, deps, signal, task) {
    var module = deps && deps.canvasApi ? deps.canvasApi : root.CanvasAPI;
    if (!module || typeof module.resolve !== 'function') return null;
    var candidate;
    try {
      candidate = await module.resolve({ document: document, url: entered, task: text(task), signal: signal || undefined });
    } catch (error) {
      if (isAbort(error)) throw error;
      /* A refusal is a reason to keep the address the operator entered, and the
         sentence it carries is what the operator gets to read. */
      if (error && error.name === 'CanvasAPIUnsupported') {
        return { ignored: trim(error.message) || 'no collection read qualified in this API description' };
      }
      return null;
    }
    if (!candidate || typeof candidate !== 'object' || typeof candidate.url !== 'string' || !trim(candidate.url)) return null;
    var target;
    try {
      target = new URL(candidate.url, entered);
    } catch (error) {
      return null;
    }
    if (target.origin !== new URL(entered).origin) {
      return { ignored: 'the candidate address is not on this endpoint\'s origin' };
    }
    return { url: target.href, operation: trim(candidate.operation).slice(0, 200) };
  }

  async function fetchSnapshot(url, deps, signal, options) {
    /* Only the address the operator actually chose may carry the sandbox
       session. A resolved candidate is a different address, so the probe below
       is always anonymous even when it lands on the same path. */
    var sandbox = Boolean(options && options.sandbox === true && isSandboxUrl(url));
    var fetched = await fetchText(url, deps, signal, { sandbox: sandbox });
    var body = fetched.body;
    var isJson = /json/i.test(fetched.contentType || '') || /^[\uFEFF\s]*[\[{]/.test(body);
    var snapshot;
    if (!isJson) {
      snapshot = readSnapshot(body, fetched.contentType);
    } else {
      var document;
      try {
        document = JSON.parse(body.replace(/^\uFEFF/, ''));
      } catch (error) {
        throw failure('parse', 'The response is not valid JSON.');
      }
      var candidate = await resolveCandidate(document, fetched.url, deps, signal, options && options.task);
      if (candidate && candidate.ignored) {
        snapshot = descriptionSnapshot(document, candidate.ignored);
      } else if (candidate && candidate.url && candidate.url !== fetched.url) {
        var verified = null;
        var unreadable = '';
        try {
          var probe = await fetchText(candidate.url, deps, signal, { sandbox: false });
          verified = readSnapshot(probe.body, probe.contentType);
          if (!verified.collections.some(function (collection) { return collection.recordCount > 0; })) {
            unreadable = 'the resolved address returned no records';
            verified = null;
          }
        } catch (error) {
          if (isAbort(error)) throw error;
          unreadable = 'the resolved address could not be read: ' + describeFailure(error);
        }
        if (verified) {
          verified.url = candidate.url;
          verified.resolvedFrom = fetched.url;
          verified.linkNext = /rel="?next"?/i.test(probe.link || '');
          if (candidate.operation) verified.operation = candidate.operation;
          return verified;
        }
        snapshot = descriptionSnapshot(document, unreadable);
      } else {
        snapshot = readJsonDocument(document);
        if (candidate && candidate.operation) snapshot.operation = candidate.operation;
      }
    }
    snapshot.url = fetched.url;
    snapshot.linkNext = /rel="?next"?/i.test(fetched.link || '');
    return snapshot;
  }


  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch (error) {
      return 'the endpoint';
    }
  }

  /* ------------------------------------------------------------------ CSV */

  /* RFC 4180 reader. Quotes start a cell only at its first character; a doubled
     quote inside a quoted cell is one quote; CRLF and LF both end a record and
     are kept as a newline inside a quoted cell. */
  function parseCsvRecords(source, delimiter) {
    var input = text(source).replace(/^\uFEFF/, '');
    var records = [];
    var row = [];
    var cell = '';
    var quoted = false;
    var inQuotes = false;
    var line = 1;
    var i = 0;
    while (i < input.length) {
      var ch = input[i];
      if (inQuotes) {
        if (ch === '"') {
          if (input[i + 1] === '"') { cell += '"'; i += 2; continue; }
          inQuotes = false; i += 1; continue;
        }
        if (ch === '\r') { if (input[i + 1] === '\n') i += 1; cell += '\n'; line += 1; i += 1; continue; }
        if (ch === '\n') { cell += '\n'; line += 1; i += 1; continue; }
        cell += ch; i += 1; continue;
      }
      if (ch === '"' && !quoted && cell === '') { quoted = true; inQuotes = true; i += 1; continue; }
      if (ch === delimiter) { row.push(cell); cell = ''; quoted = false; i += 1; continue; }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && input[i + 1] === '\n') i += 1;
        row.push(cell);
        records.push({ cells: row, line: line });
        row = []; cell = ''; quoted = false; line += 1; i += 1; continue;
      }
      cell += ch; i += 1;
    }
    if (cell !== '' || row.length) {
      row.push(cell);
      records.push({ cells: row, line: line });
    }
    return records;
  }

  function detectDelimiter(source) {
    var input = text(source).replace(/^\uFEFF/, '');
    var counts = { ',': 0, '\t': 0, ';': 0 };
    var inQuotes = false;
    var lines = 0;
    for (var i = 0; i < input.length && lines < 5; i += 1) {
      var ch = input[i];
      if (ch === '"') {
        if (inQuotes && input[i + 1] === '"') { i += 1; continue; }
        inQuotes = !inQuotes; continue;
      }
      if (inQuotes) continue;
      if (ch === '\n') { lines += 1; continue; }
      if (Object.prototype.hasOwnProperty.call(counts, ch)) counts[ch] += 1;
    }
    var best = null;
    Object.keys(counts).forEach(function (key) {
      if (counts[key] > 0 && (best === null || counts[key] > counts[best])) best = key;
    });
    return best;
  }

  function uniqueHeader(cells) {
    var used = Object.create(null);
    return cells.map(function (cell, index) {
      var base = trim(cell) || 'column ' + (index + 1);
      var name = base;
      var suffix = 2;
      while (used[name]) { name = base + ' (' + suffix + ')'; suffix += 1; }
      used[name] = true;
      return name;
    });
  }

  function readCsv(body) {
    var delimiter = detectDelimiter(body);
    if (!delimiter) throw failure('parse', 'The response is plain text, not a records table with a header row.');
    var records = parseCsvRecords(body, delimiter);
    var meaningful = records.filter(function (record) {
      return record.cells.some(function (cell) { return trim(cell) !== ''; });
    });
    if (meaningful.length < 2) {
      throw failure('parse', 'The CSV has no data rows below its header.');
    }
    var header = uniqueHeader(meaningful[0].cells);
    var rows = [];
    var ragged = 0;
    meaningful.slice(1, 1 + LIMITS.MAX_ROWS).forEach(function (record) {
      var cells = record.cells.slice();
      if (cells.length > header.length) ragged += 1;
      while (cells.length < header.length) cells.push('');
      var row = {};
      /* Cell text is kept exactly as sent: an identifier may be opaque and its
         spacing may be significant. Only the header is normalised. */
      header.forEach(function (name, index) { row[name] = text(cells[index]); });
      rows.push(row);
    });
    return {
      kind: 'csv',
      delimiter: delimiter,
      ragged: ragged,
      data: rows,
      collections: [{
        path: [],
        fields: header.slice(0, LIMITS.MAX_FIELDS),
        preview: rows.slice(0, LIMITS.PREVIEW_ROWS),
        recordCount: rows.length
      }]
    };
  }

  function csvCell(value) {
    var body = value === null || value === undefined ? '' : String(value);
    if (/[",\r\n]/.test(body) || /^\s|\s$/.test(body)) return '"' + body.replace(/"/g, '""') + '"';
    return body;
  }

  function writeCsv(header, rows) {
    var lines = [header.map(csvCell).join(',')];
    rows.forEach(function (row) {
      lines.push(row.map(csvCell).join(','));
    });
    return lines.join('\n');
  }

  /* ----------------------------------------------------------------- JSON */

  function isScalar(value) {
    return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
  }

  function recordFields(records) {
    var fields = [];
    var seen = new Set();
    records.slice(0, LIMITS.SCAN_ROWS).forEach(function (record) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) return;
      Object.keys(record).forEach(function (key) {
        if (seen.has(key) || fields.length >= LIMITS.MAX_FIELDS) return;
        if (!isScalar(record[key])) return;
        seen.add(key);
        fields.push(key);
      });
    });
    return fields;
  }

  function isRecordList(value) {
    if (!Array.isArray(value) || !value.length) return false;
    var records = value.slice(0, 10).filter(function (entry) {
      return entry && typeof entry === 'object' && !Array.isArray(entry);
    });
    return records.length > 0 && recordFields(records).length > 0;
  }

  function shallowPreview(records, fields) {
    return records.slice(0, LIMITS.PREVIEW_ROWS).map(function (record) {
      var row = {};
      fields.forEach(function (field) { row[field] = record[field]; });
      return row;
    });
  }

  /* Every array of shallow records reachable from the root, with the key path
     that reaches it. An id outside the array is a key; inside it is an index. */
  function findCollections(value, path, depth, found, budget) {
    if (found.length >= LIMITS.MAX_COLLECTIONS || budget.visited > 400) return;
    budget.visited += 1;
    if (Array.isArray(value)) {
      /* An empty array at a named key is still the saved location: it is
         reported as an empty record set, not as a moved collection. */
      if (!value.length) {
        if (path.length || depth === 0) found.push({ path: path.slice(), fields: [], preview: [], recordCount: 0 });
        return;
      }
      if (isRecordList(value)) {
        var fields = recordFields(value);
        found.push({
          path: path.slice(),
          fields: fields,
          preview: shallowPreview(value, fields),
          recordCount: value.length
        });
        return;
      }
      if (depth >= 6) return;
      value.slice(0, 6).forEach(function (entry, index) {
        if (entry && typeof entry === 'object') findCollections(entry, path.concat(String(index)), depth + 1, found, budget);
      });
      return;
    }
    if (!value || typeof value !== 'object' || depth >= 6) return;
    var keys = Object.keys(value).slice(0, 60);
    for (var i = 0; i < keys.length; i += 1) {
      var key = keys[i];
      var child = value[key];
      if (child && typeof child === 'object') findCollections(child, path.concat(key), depth + 1, found, budget);
      if (found.length >= LIMITS.MAX_COLLECTIONS) return;
    }
  }

  function readJsonDocument(data) {
    var found = [];
    findCollections(data, [], 0, found, { visited: 0 });
    if (!found.length) {
      var shape = Array.isArray(data) ? 'an array with no records' : (data && typeof data === 'object' ? 'an object with no array of records' : 'a single ' + typeof data);
      throw failure('parse', 'This response is ' + shape + '. A source needs an array of records, or an envelope that holds one.');
    }
    /* The array with the most records is offered first; an empty location stays
       available (and visible) so a schema that returns nothing is explainable. */
    found.sort(function (left, right) { return right.recordCount - left.recordCount; });
    return {
      kind: 'json',
      data: data,
      collections: found
    };
  }

  function readJson(body) {
    var data;
    try {
      data = JSON.parse(body);
    } catch (error) {
      throw failure('parse', 'The response is not valid JSON.');
    }
    return readJsonDocument(data);
  }

  /* A CSV typed into the composer is not this: this one comes from an endpoint.
     The browser receives text, so the sniff is on content first, header second. */
  function readSnapshot(body, contentType) {
    var source = text(body).replace(/^\uFEFF/, '');
    if (!trim(source)) throw failure('parse', 'The endpoint returned an empty response.');
    var type = text(contentType).toLowerCase();
    if (type.indexOf('json') !== -1 || source[0] === '{' || source[0] === '[') {
      return readJson(source);
    }
    return readCsv(source);
  }

  /* Resolve a saved path to the array it names, checking the type on the way. */
  function resolveCollection(snapshot, path) {
    var walk = snapshot && snapshot.collections && snapshot.collections.find(function (collection) {
      return collection.path.join('\u0000') === path.join('\u0000');
    });
    return walk || null;
  }

  /* ------------------------------------------------------------- plan call */

  function planRequest(task, snapshot, collection) {
    var chosen = collection || snapshot.collections[0];
    return {
      task: trim(task).slice(0, 500),
      collections: [{
        path: chosen.path.slice(),
        fields: chosen.fields.slice(0, LIMITS.MAX_FIELDS),
        preview: chosen.preview.map(function (row) {
          var shallow = {};
          Object.keys(row).slice(0, LIMITS.MAX_FIELDS).forEach(function (key) {
            var value = row[key];
            shallow[key] = typeof value === 'string' ? value.slice(0, 200) : value;
          });
          return shallow;
        })
      }]
    };
  }

  function readPlan(raw, snapshot, collection) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw failure('parse', 'The local service returned no plan.');
    var chosen = collection || snapshot.collections[0];
    var name = trim(raw.name);
    if (!name) throw failure('parse', 'The plan has no name.');
    if (name.length > LIMITS.NAME_MAX) name = name.slice(0, LIMITS.NAME_MAX);
    var purpose = trim(raw.purpose).slice(0, LIMITS.PURPOSE_MAX);
    var path = [];
    if (snapshot.kind !== 'csv') {
      if (!Array.isArray(raw.path)) throw failure('parse', 'The plan names no record location.');
      path = raw.path.map(function (part) { return String(part); });
      if (path.join('\u0000') !== chosen.path.join('\u0000')) {
        throw failure('parse', 'The plan points at records this response does not contain.');
      }
    }
    var fields = chosen.fields;
    var key = trim(raw.key);
    if (!key || fields.indexOf(key) === -1) {
      throw failure('parse', 'The plan chose an identity field that is not in the response' + (key ? ' ("' + key + '")' : '') + '.');
    }
    var mapped = [];
    var seen = new Set();
    if (Array.isArray(raw.fields)) {
      raw.fields.forEach(function (field) {
        if (!field || typeof field !== 'object') return;
        var source = trim(field.source);
        if (fields.indexOf(source) === -1 || seen.has(source)) return;
        var label = trim(field.label) || source;
        if (label.length > LIMITS.LABEL_MAX) label = label.slice(0, LIMITS.LABEL_MAX);
        seen.add(source);
        mapped.push({ source: source, label: label });
      });
    }
    if (!mapped.length) throw failure('parse', 'The plan maps no fields.');
    return { name: name, purpose: purpose, path: path, key: key, fields: mapped };
  }

  async function requestPlan(input, deps, signal) {
    var net = deps && typeof deps.fetch === 'function' ? deps.fetch : root.fetch;
    if (typeof net !== 'function') throw failure('parse', 'This browser cannot ask for a plan.');
    var body = JSON.stringify(input);
    var response;
    try {
      response = await net('/api/canvas/plan', {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        signal: requestSignal(signal, LIMITS.PLAN_MS)
      });
    } catch (error) {
      if (isAbort(error)) throw error;
      throw failure('parse', 'The local service could not be reached to plan this source.', { cause: error });
    }
    if (!response || !response.ok) {
      var detail = '';
      try { detail = trim(await response.text()).slice(0, 200); } catch (error) { detail = ''; }
      throw failure('parse', 'Planning the source failed (' + (response ? response.status : 0) + ')' + (detail ? ': ' + detail : '.'));
    }
    var data;
    try {
      data = await response.json();
    } catch (error) {
      throw failure('parse', 'The plan was not readable JSON.');
    }
    return data;
  }

  /* ----------------------------------------------------------- select call */

  function buildCatalog(connectors, memories, skills) {
    var catalogue = [];
    connectors.forEach(function (connector) {
      var description = connector.name;
      if (connector.purpose) description += ' — ' + connector.purpose;
      if (connector.semantics) description += ' · ' + connector.semantics;
      catalogue.push({
        id: connector.id,
        kind: 'connector',
        name: connector.name,
        description: description.slice(0, 600)
      });
    });
    memories.forEach(function (memory) {
      catalogue.push({
        id: memory.id,
        kind: 'memory',
        name: memory.name,
        description: ('Operator memory · ' + memory.text).slice(0, 600)
      });
    });
    skills.forEach(function (skill) {
      catalogue.push({
        id: skill.id,
        kind: 'skill',
        name: skill.name,
        description: (skill.instructions + (skill.outcomes && skill.outcomes.length ? ' · outcomes: ' + skill.outcomes.join(' / ') : '')).slice(0, 600)
      });
    });
    return catalogue.slice(0, 60);
  }

  function readSkills(raw) {
    if (!Array.isArray(raw)) return [];
    var skills = [];
    raw.forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var id = trim(entry.id);
      var name = trim(entry.name);
      if (!id || !name) return;
      /* A skill may name the sources it was taught on. Those links stay with the
         skill definition for this run; they are never copied into storage here,
         so a portable skill export cannot gain private source definitions. */
      var links = Array.isArray(entry.connectorIds) ? entry.connectorIds
        : (Array.isArray(entry.requiredConnectorIds) ? entry.requiredConnectorIds : []);
      skills.push({
        id: id,
        name: name,
        instructions: trim(entry.instructions).slice(0, 2000),
        outcomes: Array.isArray(entry.outcomes) ? entry.outcomes.map(function (label) { return trim(label); }).filter(Boolean) : [],
        connectorIds: links.map(function (value) { return trim(value); }).filter(Boolean)
      });
    });
    return skills;
  }

  function pause(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  /* Selection is a retrieval hint, so a dropped connection is retried once before
     it is reported. A response with an error status or an unusable body is still a
     hard failure: the caller asked for a decision and did not get one. */
  async function selectRelevant(prompt, catalogue, deps, signal) {
    if (!catalogue.length) return { ids: [], failure: null };
    var net = deps && typeof deps.fetch === 'function' ? deps.fetch : root.fetch;
    if (typeof net !== 'function') return { ids: [], failure: 'this browser cannot make that request' };
    var lastError = null;
    for (var attempt = 0; attempt < 2; attempt += 1) {
      if (signal && signal.aborted) throw failure('abort', 'Stopped.');
      if (attempt) await pause(250);
      var response;
      try {
        response = await net('/api/canvas/select', {
          method: 'POST',
          credentials: 'omit',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: prompt, catalog: catalogue }),
          signal: requestSignal(signal, LIMITS.SELECT_MS)
        });
      } catch (error) {
        if (isAbort(error)) throw error;
        lastError = error;
        continue;
      }
      if (!response || !response.ok) {
        throw failure('select', 'Choosing saved sources failed (' + (response ? response.status : 0) + ').');
      }
      var data;
      try {
        data = await response.json();
      } catch (error) {
        throw failure('select', 'Choosing saved sources returned unreadable output.');
      }
      if (!data || !Array.isArray(data.ids)) throw failure('select', 'Choosing saved sources returned no list.');
      var known = new Set(catalogue.map(function (entry) { return entry.id; }));
      return {
        ids: data.ids.filter(function (id) { return typeof id === 'string' && known.has(id); }),
        failure: null
      };
    }
    var detail = lastError && lastError.message ? ' (' + lastError.message + ')' : '';
    return { ids: [], failure: 'the local service could not be reached' + detail };
  }

  /* --------------------------------------------------------------- snapshot
     One id per retrieved snapshot. The profile nonce plus the persisted counter
     means a later run can never reuse the id of an earlier snapshot still held
     in saved work, even after a reload. */
  function snapshotBook(storage) {
    var book = { install: '', next: 0 };
    if (storage && typeof storage.getItem === 'function') {
      try {
        var raw = JSON.parse(storage.getItem(SNAPSHOT_KEY) || 'null');
        if (raw && typeof raw === 'object') {
          book.install = trim(raw.install).slice(0, 8);
          book.next = Number.isFinite(raw.next) && raw.next > 0 ? raw.next : 0;
        }
      } catch (error) { book = { install: '', next: 0 }; }
    }
    if (!book.install) book.install = randomHex(4);
    return book;
  }

  /* Source ids carry their kind, so a caller can drop a snapshot it considers
     stale: cnx- is a fetched record set, mem- is an operator note. */
  function takeSnapshotId(storage, kind, entityId) {
    var book = snapshotBook(storage);
    book.next += 1;
    if (storage && typeof storage.setItem === 'function') {
      try {
        storage.setItem(SNAPSHOT_KEY, JSON.stringify({ install: book.install, next: book.next }));
      } catch (error) { /* the id still differs by its random tail */ }
    }
    var prefix = kind === 'memory' ? 'mem' : 'cnx';
    var id = prefix + '-' + book.install + '-' + book.next.toString(36) + '-' + slug(entityId).slice(0, 12) + '-' + randomHex(2);
    return id.slice(0, 64);
  }

  /* ----------------------------------------------------------- row mapping */

  function scalar(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  }

  /* The saved schema is checked against the live response before anything is
     sent: a moved collection, a missing identity or a renamed field is reported
     as a schema change, never as "no matches". */
  /* A response that says it holds only part of the rows must not become a
     source. The indicator is reported so the operator can repair the address. */
  var PAGINATION_KEY = /^(next|next_?page|next_?cursor|next_?link|next_?url|nextpage|nextcursor|nextlink|has_?more|hasmore|more|more_?results|continuation)$/i;

  function truthyValue(value) {
    if (value === null || value === undefined || value === false || value === '' || value === 0) return false;
    if (Array.isArray(value)) return value.length > 0;
    return true;
  }

  function paginationOf(snapshot, path) {
    if (!snapshot) return null;
    if (snapshot.linkNext) return { indicator: 'the Link header names a next page' };
    if (snapshot.kind !== 'json' || !snapshot.data) return null;
    var nodes = [{ node: snapshot.data, label: 'the response' }];
    var node = snapshot.data;
    for (var i = 0; i < path.length; i += 1) {
      if (node === null || typeof node !== 'object') break;
      node = Array.isArray(node) ? node[Number(path[i])] : node[path[i]];
      if (node && typeof node === 'object' && !Array.isArray(node)) {
        nodes.push({ node: node, label: path.slice(0, i + 1).join(' \u2192 ') });
      }
    }
    for (var n = 0; n < nodes.length; n += 1) {
      var keys = Object.keys(nodes[n].node);
      for (var k = 0; k < keys.length; k += 1) {
        if (PAGINATION_KEY.test(keys[k]) && truthyValue(nodes[n].node[keys[k]])) {
          return { indicator: (nodes[n].label === 'the response' ? '' : nodes[n].label + ': ') + keys[k] };
        }
      }
    }
    return null;
  }

  function validateSaved(snapshot, connector) {
    if (snapshot && snapshot.description) {
      return {
        ok: false,
        reason: 'schema',
        message: 'the saved address returned an API description, not records' +
          (snapshot.resolveIgnored ? ' (' + stripPeriod(snapshot.resolveIgnored) + ')' : ''),
        repair: 'Open the source and point it at the data address the description names, then fetch it again.'
      };
    }
    var collection = resolveCollection(snapshot, connector.path);
    if (!collection) {
      return {
        ok: false,
        reason: 'schema',
        message: 'the saved record location (' + (connector.path.join(' \u2192 ') || 'whole response') + ') is not in the current response',
        repair: 'Open the source and choose the records location again, or point it at an endpoint that still returns that array.'
      };
    }
    if (!collection.recordCount) {
      return {
        ok: false,
        reason: 'empty',
        message: 'the saved record location is empty',
        repair: 'Read it again once the export has rows, or point the source at a report that is populated.'
      };
    }
    var page = paginationOf(snapshot, connector.path);
    if (page) {
      return {
        ok: false,
        reason: 'pagination',
        message: 'the endpoint says more rows exist (' + page.indicator + ')',
        repair: 'Point the source at an export that returns every row in one response, then fetch it again. A partial page is never used.'
      };
    }
    var rows = collection.preview;
    var allRows = collectionRows(snapshot, connector.path);
    var key = connector.key;
    var keyed = allRows.slice(0, LIMITS.MAX_ROWS).filter(function (row) { return row && typeof row === 'object'; });
    var keysPresent = rows.filter(function (row) {
      return scalar(row[key]) !== '';
    }).length;
    if (!keysPresent) {
      return {
        ok: false,
        reason: 'schema',
        message: 'the identity field "' + key + '" is missing from the current records',
        repair: 'Open the source and set the identity to a field every row carries.'
      };
    }
    var emptyKeys = keyed.filter(function (row) { return scalar(row[key]) === ''; }).length;
    if (emptyKeys) {
      return {
        ok: false,
        reason: 'schema',
        message: 'the identity field "' + key + '" is empty in ' + emptyKeys + ' of ' + keyed.length + ' current rows',
        repair: 'Choose an identity that is filled in every row, or fix the export. Empty identities would merge different rows.'
      };
    }
    var counts = new Map();
    keyed.forEach(function (row) {
      var value = scalar(row[key]);
      counts.set(value, (counts.get(value) || 0) + 1);
    });
    var repeated = null;
    counts.forEach(function (count, value) {
      if (count > 1 && (!repeated || count > repeated.count)) repeated = { value: value, count: count };
    });
    if (repeated) {
      return {
        ok: false,
        reason: 'duplicate-key',
        message: 'the identity field "' + key + '" repeats "' + repeated.value + '" in ' + repeated.count + ' current rows',
        repair: 'Pick a field that is unique per row (or add one to the export) so two records cannot be merged into one.'
      };
    }
    var missing = connector.fields.filter(function (field) {
      return collection.fields.indexOf(field.source) === -1;
    }).map(function (field) { return field.source; });
    var usable = connector.fields.filter(function (field) {
      return collection.fields.indexOf(field.source) !== -1;
    });
    if (!usable.length) {
      return {
        ok: false,
        reason: 'schema',
        message: 'none of the mapped fields (' + connector.fields.map(function (field) { return field.source; }).join(', ') + ') is in the current records',
        repair: 'Open the source and map the fields the endpoint returns now.'
      };
    }
    return {
      ok: true,
      collection: collection,
      rows: allRows.slice(0, LIMITS.MAX_ROWS),
      total: Math.max(collection.recordCount, allRows.length),
      missingFields: missing,
      fields: usable
    };
  }

  /* The collection index keeps a sample only. A validated run reads every row
     from the parsed response this run fetched, never from a sample, so a
     mapping cannot depend on the first few records. */
  function collectionRows(snapshot, path) {
    if (!snapshot || !snapshot.data) return [];
    var node = snapshot.data;
    for (var i = 0; i < path.length; i += 1) {
      if (node === null || typeof node !== 'object') return [];
      node = Array.isArray(node) ? node[Number(path[i])] : node[path[i]];
    }
    return Array.isArray(node) ? node : [];
  }

  function buildSource(connector, checked, storage, budget) {
    var keyLabel = connector.key;
    connector.fields.forEach(function (field) {
      if (field.source === connector.key) keyLabel = field.label;
    });
    /* The identity is always the first column. A mapping that also names it is
       not repeated: the row is labelled with that value once. */
    var mapped = checked.fields.filter(function (field) { return field.source !== connector.key; });
    var header = [keyLabel].concat(mapped.map(function (field) {
      return field.label;
    })).slice(0, LIMITS.MAX_FIELDS + 1);
    var sources = [{ source: connector.key, label: keyLabel }].concat(mapped);
    var rows = checked.rows;
    var allowance = Math.min(LIMITS.SOURCE_TEXT_MAX, typeof budget === 'number' ? budget : LIMITS.SOURCE_TEXT_MAX);
    /* The header line and every separator are part of the same text budget, so
       a body is never written past the cap and then silently truncated at a
       cell boundary: a row either fits whole or is not shown. A read that
       loses rows to the budget is therefore never marked complete. The
       accounting is exact — the header counts once, each row adds one \n
       separator plus its own length, and join('\n') adds no trailing
       newline — so a row that fits exactly is kept, and the body is still
       written by writeCsv's canonical line endings. */
    var headerText = header.map(csvCell).join(',');
    var used = headerText.length;
    var keptCells = [];
    var shown = 0;
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      if (!row || typeof row !== 'object') continue;
      var cells = sources.map(function (field) { return scalar(row[field.source]); });
      if (!cells.some(function (cell) { return cell !== ''; })) continue;
      var line = cells.map(csvCell).join(',');
      if (used + 1 + line.length > allowance) break;
      keptCells.push(cells);
      used += 1 + line.length;
      shown += 1;
    }
    var partial = shown < checked.total;
    /* A receipt travels with every built source, whatever path built it: what
       the identity was read as, how many rows a run actually carried, and
       whether the read covered every row and every mapped field. */
    var title = connector.name;
    if (partial) title += ' · ' + shown + ' of ' + checked.total + ' rows';
    else title += ' · ' + shown + (shown === 1 ? ' row' : ' rows');
    title = title.slice(0, LIMITS.SOURCE_TITLE_MAX);
    var body = writeCsv(header, keptCells);
    return {
      source: {
        id: takeSnapshotId(storage, 'connector', connector.id),
        title: title,
        text: body,
        capabilityId: connector.id,
        readReceipt: {
          keyField: keyLabel,
          complete: !partial && !checked.missingFields.length,
          shown: shown,
          total: checked.total,
          observedAt: nowIso()
        }
      },
      partial: partial,
      shown: shown,
      total: checked.total
    };
  }

  /* ------------------------------------------------- single-source read

     A rehearsal, a verification or a revision refresh must not change what a
     future run will do: this read never consumes a use-once flag, never writes
     the library, and never reads anything but the one saved definition named
     here. Policy, credentials, limits and validation are exactly a run's: the
     browser session travels only for this origin's exact sandbox resource, the
     response is validated against the saved mapping before any of it is used,
     and a read that fails raises instead of quietly returning less. The task
     for description resolution is the saved job on the source, never the
     operator's current question, so a re-read resolves the way the original
     save did. */
  function keyLabelOf(connector) {
    var label = connector.key;
    connector.fields.forEach(function (field) {
      if (field.source === connector.key) label = field.label;
    });
    return label;
  }

  function snapshotNotes(connector, snapshot, built, checked) {
    var notes = [];
    if (snapshot && snapshot.resolvedFrom) {
      notes.push({ kind: 'resolved', message: connector.name + ': read ' + snapshot.url +
        (snapshot.operation ? ' (operation ' + snapshot.operation + ')' : '') + '.',
        id: connector.id, reason: 'resolved' });
    }
    if (built.partial) {
      notes.push({ kind: 'truncated', message: connector.name + ': ' + built.shown + ' of ' +
        built.total + ' rows fit in one source; the rest were left out.',
        id: connector.id, reason: 'truncated',
        repair: 'Map fewer fields or point the source at a filtered export so every row fits in one request.' });
    }
    if (checked.missingFields.length) {
      notes.push({ kind: 'fields-missing', message: connector.name + ': the current records no longer have ' +
        checked.missingFields.join(', ') + '.', id: connector.id, reason: 'fields-missing',
        repair: 'Open the source and re-map ' + checked.missingFields.join(', ') + ', or fix the endpoint.' });
    }
    return notes;
  }

  async function readConnectorSnapshot(id, options) {
    var call = options && typeof options === 'object' ? options : {};
    if (typeof id !== 'string' || !trim(id)) {
      throw failure('input', 'readConnectorSnapshot needs the saved source id.');
    }
    if (call.signal !== undefined && call.signal !== null && typeof call.signal.aborted !== 'boolean') {
      throw failure('input', 'readConnectorSnapshot takes an AbortSignal.');
    }
    var env = depsFor({ fetch: call.fetch, canvasApi: call.canvasApi, storage: call.storage });
    var library = readLibrary(env.storage);
    var connector = library.connectors.find(function (entry) { return entry.id === id; });
    if (!connector) {
      throw failure('unknown-source', 'No saved source with id ' + id + ' is stored in this browser.');
    }
    if (connector.disabled) {
      throw failure('disabled', 'The saved source "' + connector.name + '" is turned off. Turn it on in Sources and memory to read it.');
    }
    var snapshot = connector.kind === 'file'
      ? await readFileSnapshot(connector, env, call.signal)
      : await fetchSnapshot(connector.url, env, call.signal, {
          task: connector.semantics || connector.purpose || connector.name,
          sandbox: connector.sandbox === true && isSandboxUrl(connector.url)
        });
    var checked = validateSaved(snapshot, connector);
    if (!checked.ok) {
      throw failure(checked.reason, connector.name + ': ' + checked.message, { repair: checked.repair });
    }
    var built = buildSource(connector, checked, env.storage, LIMITS.SOURCE_TEXT_MAX);
    if (!built.shown) {
      throw failure('limit', connector.name + ': no row fits in the source text cap, so the snapshot holds nothing usable.');
    }
    /* buildSource carries the capabilityId and the read receipt for every
       path that builds a source, this one included. */
    /* Every column the current response carries, so a caller can offer
       replacement candidates without fetching again. ok:true is additive and
       matches rehearseConnectorMapping, so a host can check result.ok === true
       on both read and save. */
    var allFields = checked.collection ? checked.collection.fields.slice(0, LIMITS.MAX_FIELDS) : [];
    return { ok: true, source: built.source, fields: allFields, notes: snapshotNotes(connector, snapshot, built, checked) };
  }

  /* ------------------------------------------------- candidate rehearsal

     One read-only fetch against a CANDIDATE mapping: what a run would read if
     this mapping were saved. The saved definition is never touched here — an
     apply is the host's saveConnectionMapping, called only after the operator
     has seen this result. A semantic failure (duplicate identity, missing
     field, partial page) is returned as a result the operator can read; only a
     failed fetch raises. */
  function normalizeCandidate(raw) {
    if (!raw || typeof raw !== 'object') {
      return { ok: false, message: 'rehearseConnectorMapping needs a candidate mapping.' };
    }
    var key = trim(raw.key);
    var fields = [];
    var seen = new Set();
    (Array.isArray(raw.fields) ? raw.fields : []).forEach(function (field) {
      if (!field || typeof field !== 'object') return;
      var source = trim(field.source);
      var label = trim(field.label) || source;
      if (!source || seen.has(source.toLowerCase())) return;
      seen.add(source.toLowerCase());
      if (fields.length < LIMITS.MAX_FIELDS) fields.push({ source: source, label: label.slice(0, LIMITS.LABEL_MAX) });
    });
    if (!key) return { ok: false, message: 'the candidate mapping needs an identity field.' };
    if (!fields.length) return { ok: false, message: 'the candidate mapping needs at least one mapped field.' };
    if (!fields.some(function (field) { return field.source.toLowerCase() === key.toLowerCase(); })) {
      return { ok: false, message: 'the identity field must be among the mapped fields.' };
    }
    return { ok: true, key: key, fields: fields };
  }

  function profileOf(rows, source) {
    var numeric = 0;
    var empty = 0;
    var other = 0;
    var total = 0;
    rows.forEach(function (row) {
      if (!row || typeof row !== 'object') return;
      total += 1;
      var cell = scalar(row[source]);
      if (!trim(cell)) { empty += 1; return; }
      if (scalarTypeNumeric(cell)) numeric += 1; else other += 1;
    });
    return { numeric: numeric, empty: empty, other: other, total: total };
  }

  /* Same numeric shapes calculations.mjs parses, so a type check and a later
     recalculation agree about what a number is. */
  var NUMERIC_PATTERN = /^(?:[+-]\s*)?[$€£¥]?\s*[+-]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[%]?$/;
  function scalarTypeNumeric(cell) {
    var value = trim(cell).replace(/\u00a0/g, ' ');
    if (!value) return false;
    return NUMERIC_PATTERN.test(value);
  }

  async function rehearseConnectorMapping(id, candidateRaw, options) {
    var call = options && typeof options === 'object' ? options : {};
    if (typeof id !== 'string' || !trim(id)) {
      throw failure('input', 'rehearseConnectorMapping needs the saved source id.');
    }
    var candidate = normalizeCandidate(candidateRaw);
    if (!candidate.ok) throw failure('input', candidate.message);
    if (call.signal !== undefined && call.signal !== null && typeof call.signal.aborted !== 'boolean') {
      throw failure('input', 'rehearseConnectorMapping takes an AbortSignal.');
    }
    var env = depsFor({ fetch: call.fetch, canvasApi: call.canvasApi, storage: call.storage });
    var library = readLibrary(env.storage);
    var connector = library.connectors.find(function (entry) { return entry.id === id; });
    if (!connector) {
      throw failure('unknown-source', 'No saved source with id ' + id + ' is stored in this browser.');
    }
    if (connector.disabled) {
      throw failure('disabled', 'The saved source "' + connector.name + '" is turned off. Turn it on in Sources and memory to rehearse it.');
    }
    var snapshot = connector.kind === 'file'
      ? await readFileSnapshot(connector, env, call.signal)
      : await fetchSnapshot(connector.url, env, call.signal, {
          task: connector.semantics || connector.purpose || connector.name,
          sandbox: connector.sandbox === true && isSandboxUrl(connector.url)
        });
    var view = Object.assign({}, connector, { key: candidate.key, fields: candidate.fields });
    var checked = validateSaved(snapshot, view);
    var collection = resolveCollection(snapshot, connector.path);
    var fields = collection ? collection.fields.slice(0, LIMITS.MAX_FIELDS) : [];
    if (!checked.ok) {
      return {
        ok: false,
        reason: checked.reason,
        fields: fields,
        rows: [],
        checks: [{ verdict: 'fail', detail: checked.message + (checked.repair ? ' ' + checked.repair : '') }],
        profiles: {},
        missingFields: []
      };
    }
    var rows = checked.rows;
    var checks = [{
      verdict: 'pass',
      detail: 'identity “' + keyLabelOf(view) + '” is filled and unique across ' + rows.length +
        ' row' + (rows.length === 1 ? '' : 's') + ' of the fresh read.'
    }];
    if (checked.missingFields.length) {
      checks.push({
        verdict: 'fail',
        detail: 'the current records no longer carry ' + checked.missingFields.join(', ') + '.'
      });
    }
    /* Type consistency for every candidate column that replaces a different
       source under the same label, plus the identity. Computed over every row
       this read returned, not a sample. */
    var profiles = {};
    var currentByLabel = new Map();
    connector.fields.forEach(function (field) {
      if (!currentByLabel.has(field.label.toLowerCase())) currentByLabel.set(field.label.toLowerCase(), field.source);
    });
    candidate.fields.forEach(function (field) {
      var before = currentByLabel.get(field.label.toLowerCase());
      if (!before || before.toLowerCase() === field.source.toLowerCase()) return;
      profiles[field.source] = { before: profileOf(rows, before), after: profileOf(rows, field.source) };
    });
    var built = buildSource(view, checked, env.storage, LIMITS.SOURCE_TEXT_MAX);
    if (!built.shown) {
      return {
        ok: false, reason: 'limit', fields: fields, rows: [],
        checks: [{ verdict: 'fail', detail: 'no row fits in the source text cap, so a run with this mapping would attach nothing.' }],
        profiles: profiles, missingFields: checked.missingFields
      };
    }
    /* buildSource carries the capabilityId and the read receipt, keyed to the
       candidate mapping this rehearsal validated. */
    /* The replay works on raw row values, bounded to what one surface needs. */
    var wanted = new Set();
    candidate.fields.forEach(function (field) { wanted.add(field.source); });
    connector.fields.forEach(function (field) { wanted.add(field.source); });
    wanted.add(connector.key);
    var sample = rows.slice(0, 200).map(function (row) {
      if (!row || typeof row !== 'object') return {};
      var picked = {};
      wanted.forEach(function (source) { picked[source] = scalar(row[source]); });
      return picked;
    });
    return {
      ok: true,
      fields: fields,
      rows: sample,
      checks: checks,
      profiles: profiles,
      missingFields: checked.missingFields,
      source: built.source,
      notes: snapshotNotes(view, snapshot, built, checked)
    };
  }

  /* ------------------------------------------------ explicit mapping apply

     The one write path for a reviewed mapping. The host's
     ctx.saveConnectionMapping calls this; the source editor's rehearse
     affordance leads to it through the same host path. Everything the operator
     approved stays exactly as saved — kind, address, record location, local
     file handle, sandbox grant, provenance, name, purpose — and only the
     identity and the field mapping are replaced, never guessed. The saved
     definition is read back from storage before ok:true is returned, so a
     caller can trust the write, and a refusal keeps the old definition. */
  function sameFields(left, right) {
    if (left.length !== right.length) return false;
    return left.every(function (field, index) {
      return field.source === right[index].source && field.label === right[index].label;
    });
  }

  function saveConnectionMapping(id, mapping, options) {
    var call = options && typeof options === 'object' ? options : {};
    if (typeof id !== 'string' || !trim(id)) {
      return { ok: false, reason: 'input', message: 'saveConnectionMapping needs the saved source id.' };
    }
    var candidate = normalizeCandidate(mapping);
    if (!candidate.ok) {
      return { ok: false, reason: 'invalid-mapping', message: candidate.message };
    }
    var env = depsFor({ storage: call.storage });
    var library = readLibrary(env.storage);
    var connector = library.connectors.find(function (entry) { return entry.id === id; });
    if (!connector) {
      return { ok: false, reason: 'unknown-source', message: 'No saved source with id ' + id + ' is stored in this browser.' };
    }
    var savedName = connector.name;
    connector.key = candidate.key;
    connector.fields = candidate.fields;
    connector.updatedAt = nowIso();
    /* Readback through the same validator the page trusts, before anything is
       written. A mapping the page cannot read back is refused, old state kept. */
    var checked = readConnector(JSON.parse(JSON.stringify(connector)));
    if (!checked || checked.key !== candidate.key || !sameFields(checked.fields, candidate.fields)) {
      return {
        ok: false, reason: 'readback',
        message: 'The new mapping for "' + savedName + '" could not be read back as saved, so nothing was changed.'
      };
    }
    if (!writeLibrary(env.storage, library)) {
      return {
        ok: false, reason: 'storage',
        message: 'This browser refused the save, so "' + savedName + '" keeps its old mapping.'
      };
    }
    /* Read the write back from storage: the definition an operator sees on
       reopen must be the one that was accepted. */
    var reread = readLibrary(env.storage).connectors.find(function (entry) { return entry.id === id; });
    if (!reread || reread.key !== checked.key || !sameFields(reread.fields, checked.fields)) {
      return {
        ok: false, reason: 'readback',
        message: 'The saved mapping for "' + savedName + '" did not survive the write. Reopen the source and check it before running.'
      };
    }
    return { ok: true, connector: reread };
  }

  /* -------------------------------------------------- reviewed mappings

     What is actually saved, per source: the identity, the mapped fields and
     the review state. A host can list this without fetching anything. */
  function listConnectionMappings(options) {
    var call = options && typeof options === 'object' ? options : {};
    var env = depsFor({ storage: call.storage });
    var library = readLibrary(env.storage);
    return {
      ok: true,
      mappings: library.connectors.map(function (connector) {
        return {
          id: connector.id,
          name: connector.name,
          kind: connector.kind,
          key: connector.key,
          keyLabel: keyLabelOf(connector),
          fields: connector.fields.map(function (field) {
            return { source: field.source, label: field.label };
          }),
          mapping: connector.mapping === 'manual' ? 'manual' : 'plan',
          sandbox: connector.sandbox === true,
          disabled: connector.disabled === true,
          updatedAt: connector.updatedAt
        };
      })
    };
  }

  /* Provenance survives a field edit or an unchanged re-fetch, and is cleared the
     moment the saved address stops being the one the description resolved to. */
  function lineageFor(existing, snapshot, url) {
    var checked = normalizeUrl(url);
    if (!checked.ok) return null;
    if (snapshot && snapshot.resolvedFrom) {
      var from = normalizeUrl(snapshot.resolvedFrom);
      if (!from.ok || from.url === checked.url) return null;
      return {
        descriptionUrl: from.url,
        operation: trim(snapshot.operation).slice(0, 200),
        resolvedAt: nowIso()
      };
    }
    if (existing && existing.provenance && existing.url === checked.url) {
      return {
        descriptionUrl: existing.provenance.descriptionUrl,
        operation: existing.provenance.operation,
        resolvedAt: existing.provenance.resolvedAt
      };
    }
    return null;
  }

  /* --------------------------------------------------------------- prepare */

  /* Sources the caller already attached occupy slots and characters of the same
     protocol budget. A value outside the cap is clamped, never guessed upward. */
  function clampCount(value, ceiling) {
    var number = Number(value);
    if (!isFinite(number) || number <= 0) return 0;
    return Math.min(Math.floor(number), ceiling);
  }

  function readPrepareInput(input) {
    if (!input || typeof input !== 'object') throw new TypeError('prepare needs an object');
    var prompt = trim(input.prompt);
    if (!prompt) throw new TypeError('prepare needs the operator question');
    if (input.signal !== undefined && input.signal !== null && typeof input.signal.aborted !== 'boolean') {
      throw new TypeError('prepare takes an AbortSignal');
    }
    return {
      prompt: prompt,
      signal: input.signal || null,
      skills: readSkills(input.skills),
      selectedSkillId: trim(input.selectedSkillId),
      hasFreshRecords: input.hasFreshRecords === true,
      reservedSourceCount: clampCount(input.reservedSourceCount, LIMITS.MAX_SOURCES),
      reservedTextChars: clampCount(input.reservedTextChars, LIMITS.MAX_TOTAL_SOURCE_TEXT),
      /* Never truncated: a specifically linked source that was named must be
         either read or reported missing. */
      requiredConnectorIds: Array.isArray(input.requiredConnectorIds)
        ? input.requiredConnectorIds.map(function (id) { return trim(id); }).filter(Boolean)
        : [],
      onStatus: typeof input.onStatus === 'function' ? input.onStatus : noop,
      onPreview: typeof input.onPreview === 'function' ? input.onPreview : noop
    };
  }

  /* Carry every injected collaborator (fetch, storage, canvasApi), so a test or a
     host can supply one without the call path dropping it. */
  function depsFor(deps, extra) {
    var merged = {};
    if (deps) Object.keys(deps).forEach(function (key) { merged[key] = deps[key]; });
    merged.storage = storageOf(deps);
    if (extra) Object.keys(extra).forEach(function (key) { merged[key] = extra[key]; });
    return merged;
  }

  /* A use-once entry is turned off the moment a run actually used it, so a
     connector is not read again by the next unrelated request. */
  function consumeOnce(storage, used) {
    if (!used.length) return;
    var library = readLibrary(storage);
    var changed = false;
    used.forEach(function (entry) {
      var list = entry.kind === 'connector' ? library.connectors : library.memories;
      var saved = list.find(function (candidate) { return candidate.id === entry.id; });
      if (!saved || !saved.useOnce) return;
      saved.disabled = true;
      saved.useOnce = false;
      saved.updatedAt = nowIso();
      changed = true;
    });
    if (changed) writeLibrary(storage, library);
  }

  /* The single run path. It chooses saved items for this prompt, fetches every
     chosen connector again, and returns only what this run read. */
  /* Every note says what to do next, so a caller that stops before inference can
     show a specific repair instead of a generic failure. */
  async function prepare(input, deps) {
    var options = readPrepareInput(input);
    var env = depsFor(deps);
    var library = readLibrary(env.storage);
    var sources = [];
    var notes = [];
    var incomplete = false;
    var usedChars = 0;
    var capacity = {
      slots: Math.max(0, LIMITS.MAX_SOURCES - options.reservedSourceCount),
      chars: Math.max(0, LIMITS.MAX_TOTAL_SOURCE_TEXT - options.reservedTextChars)
    };
    function addNote(kind, message, extra) {
      var entry = { kind: kind, message: message };
      if (extra) Object.keys(extra).forEach(function (key) { entry[key] = extra[key]; });
      notes.push(entry);
      if (kind === 'unavailable' || kind === 'truncated' || kind === 'fields-missing' || kind === 'limit') incomplete = true;
    }
    var connectors = library.connectors.filter(function (connector) { return !connector.disabled; });
    var memories = library.memories.filter(function (memory) { return !memory.disabled; });
    var skills = options.skills;
    var explicit = skills.find(function (skill) { return skill.id === options.selectedSkillId; }) || null;
    var bindings = [];

    /* A skill linked to a source must never run without that source. Every named
       link is checked, reported and refused individually — a long list is never
       trimmed to fit. */
    function linkedProblems(ids) {
      return ids.map(function (id) {
        var connector = library.connectors.find(function (entry) { return entry.id === id; });
        if (!connector) return { id: id, message: 'the linked source ' + id + ' is not saved in this browser' };
        if (connector.disabled) return { id: id, name: connector.name, message: 'the linked source "' + connector.name + '" is turned off' };
        return null;
      }).filter(Boolean);
    }
    function refuseLinks(problems) {
      problems.forEach(function (problem) {
        addNote('unavailable', 'The linked skill was not run: ' + problem.message + '.', {
          id: problem.id,
          reason: 'required-missing',
          repair: 'Turn that source back on in Sources and memory, or link the skill to a source that exists. Nothing was sent to a model.'
        });
      });
      options.onStatus('The linked source is unavailable — ' + problems.map(function (problem) { return problem.message; }).join('; ') + '.');
      return { sources: [], skillId: undefined, notes: notes, state: 'incomplete', bindings: [] };
    }
    if (options.requiredConnectorIds.length) {
      var earlyProblems = linkedProblems(options.requiredConnectorIds);
      if (earlyProblems.length) return refuseLinks(earlyProblems);
    }

    if (library.recovered) {
      addNote('storage', library.recovered, { repair: 'Saved sources were left untouched. Remove or re-add the one you meant to change.' });
      options.onStatus(library.recovered);
    }
    if (library.skipped) {
      addNote('storage', library.skipped + ' saved ' + (library.skipped === 1 ? 'entry could' : 'entries could') +
        ' not be read back and ' + (library.skipped === 1 ? 'was' : 'were') + ' left out.', {
        reason: 'damaged-definition',
        repair: 'Open Sources and memory and re-add ' + (library.skipped === 1 ? 'that source' : 'those sources') +
          '. A damaged file handle is reported as missing when the file is read.'
      });
    }
    if (!connectors.length && !memories.length && !skills.length) {
      options.onStatus('No saved sources, memories or skills are enabled for this request.');
      return { sources: sources, skillId: explicit ? explicit.id : undefined, notes: notes, state: incomplete ? 'incomplete' : 'complete', bindings: bindings };
    }

    options.onStatus('Choosing saved sources for this request…');
    var catalogue = buildCatalog(connectors, memories, skills);
    var selection = await selectRelevant(options.prompt, catalogue, env, options.signal);
    if (options.signal && options.signal.aborted) throw failure('abort', 'Stopped.');
    var chosen = new Set(selection.ids);
    if (selection.failure) {
      if (explicit) {
        /* An explicit run still reads the sources it was linked to; only the
           optional extra context from the selector is lost. */
        addNote('select-unavailable', 'The selector could not be reached, so only the sources linked to ' + explicit.name + ' were read.', {
          reason: 'network',
          repair: 'Nothing else changed. Try again if you expected other saved context to be included.'
        });
      } else {
        addNote('unavailable', 'Choosing saved sources is unavailable: ' + selection.failure + '.', {
          reason: 'network',
          repair: 'Try again. No saved source was applied and nothing was sent to a model.'
        });
        options.onStatus('Choosing saved sources is unavailable — ' + selection.failure + '.');
        return { sources: [], skillId: undefined, notes: notes, state: 'incomplete', bindings: [] };
      }
    }
    var chosenSkill = explicit || skills.find(function (skill) { return chosen.has(skill.id); }) || null;
    var linkedIds = options.requiredConnectorIds.slice();
    if (chosenSkill) {
      chosenSkill.connectorIds.forEach(function (id) {
        if (linkedIds.indexOf(id) === -1) linkedIds.push(id);
      });
    }
    if (linkedIds.length) {
      var lateProblems = linkedProblems(linkedIds);
      if (lateProblems.length) return refuseLinks(lateProblems);
    }
    linkedIds.forEach(function (id) { chosen.add(id); });
    if (!chosen.size) {
      addNote('no-match', 'No saved source or memory matched this request.', {
        repair: 'Add a source or note for this question, or turn a saved one back on. Nothing was sent to a model.'
      });
      options.onStatus('No saved source matched this request.');
      return { sources: sources, skillId: explicit ? explicit.id : undefined, notes: notes, state: 'complete', bindings: bindings };
    }

    /* Memory first and clearly labelled: it is what the operator wrote, not a
       record fetched from anywhere. */
    var used = [];
    memories.forEach(function (memory) {
      if (!chosen.has(memory.id)) return;
      if (sources.length >= capacity.slots) {
        addNote('limit', memory.name + ' was not added: ' + options.reservedSourceCount + ' attached sources already fill the ' + LIMITS.MAX_SOURCES + '-source run.', {
          id: memory.id,
          reason: 'capacity',
          repair: 'Attach fewer records with this request, or ask the question without that material.'
        });
        return;
      }
      var memoryText = memory.text.slice(0, LIMITS.SOURCE_TEXT_MAX);
      if (usedChars + memoryText.length > capacity.chars) {
        addNote('limit', memory.name + ' was not added: the run has ' + capacity.chars + ' characters for saved sources and ' + memoryText.length + ' are needed.', {
          id: memory.id,
          reason: 'budget',
          repair: 'Shorten the note in Sources and memory, or send fewer attached characters.'
        });
        return;
      }
      var memorySourceId = takeSnapshotId(env.storage, 'memory', memory.id);
      sources.push({
        id: memorySourceId,
        capabilityId: memory.id,
        title: ('Memory · ' + memory.name).slice(0, LIMITS.SOURCE_TITLE_MAX),
        text: memoryText
      });
      bindings.push({ sourceId: memorySourceId, capabilityId: memory.id, kind: 'memory' });
      usedChars += memoryText.length;
      used.push({ kind: 'memory', id: memory.id });
    });

    for (var index = 0; index < connectors.length; index += 1) {
      var connector = connectors[index];
      if (!chosen.has(connector.id)) continue;
      if (sources.length >= capacity.slots) {
        addNote('limit', connector.name + ' was not added: ' + options.reservedSourceCount + ' attached sources already fill the ' + LIMITS.MAX_SOURCES + '-source run.', {
          id: connector.id,
          reason: 'capacity',
          repair: 'Attach fewer records with this request, or turn off a saved source it does not need.'
        });
        continue;
      }
      var remaining = capacity.chars - usedChars;
      if (remaining < 200) {
        addNote('limit', connector.name + ' was not added: this run has ' + capacity.chars + ' characters for saved sources and ' + usedChars + ' are used.', {
          id: connector.id,
          reason: 'budget',
          repair: 'Turn off a source, map fewer fields, or send fewer attached characters so the run fits in ' + LIMITS.MAX_TOTAL_SOURCE_TEXT + ' characters.'
        });
        continue;
      }
      options.onStatus('Reading ' + connector.name + '…');
      try {
        var snapshot = connector.kind === 'file'
          ? await readFileSnapshot(connector, env, options.signal)
          : await fetchSnapshot(connector.url, env, options.signal, {
              task: options.prompt,
              /* A saved definition that names the exact sandbox resource chose
                 it; anything else is read anonymously. */
              sandbox: connector.sandbox === true && isSandboxUrl(connector.url)
            });
        var checked = validateSaved(snapshot, connector);
        if (!checked.ok) {
          addNote('unavailable', connector.name + ' was not used: ' + checked.message + '.', {
            id: connector.id,
            reason: checked.reason,
            repair: checked.repair
          });
          options.onStatus(connector.name + ' is unavailable — ' + checked.message + '.');
          continue;
        }
        var built = buildSource(connector, checked, env.storage, remaining);
        if (!built.shown) {
          addNote('limit', connector.name + ' was not added: no row fits in the ' + remaining + ' characters left for this source.', {
            id: connector.id,
            reason: 'budget',
            repair: 'Map fewer fields, or turn off a source so this one has room.'
          });
          continue;
        }
        sources.push(built.source);
        bindings.push({ sourceId: built.source.id, capabilityId: connector.id, kind: 'connector' });
        usedChars += built.source.text.length;
        if (snapshot.resolvedFrom) {
          addNote('resolved', connector.name + ': read ' + snapshot.url + (snapshot.operation ? ' (operation ' + snapshot.operation + ')' : '') + '.', {
            id: connector.id,
            reason: 'resolved'
          });
        }
        if (built.partial) {
          addNote('truncated', connector.name + ': ' + built.shown + ' of ' + built.total + ' rows fit in one source; the rest were left out.', {
            id: connector.id,
            reason: 'truncated',
            repair: 'Map fewer fields or point the source at a filtered export so every row fits in one request.'
          });
        }
        if (checked.missingFields.length) {
          addNote('fields-missing', connector.name + ': the current records no longer have ' + checked.missingFields.join(', ') + '.', {
            id: connector.id,
            reason: 'fields-missing',
            repair: 'Open the source and re-map ' + checked.missingFields.join(', ') + ', or fix the endpoint.'
          });
        }
        options.onStatus(connector.name + ': ' + checked.total + ' current ' + (checked.total === 1 ? 'record' : 'records') + ' read.');
        options.onPreview(built.source);
        used.push({ kind: 'connector', id: connector.id });
      } catch (error) {
        if (isAbort(error)) throw error;
        var isLocal = connector.kind === 'file';
        var action = isLocal && error && error.action ? error.action : '';
        var sandboxAuth = !isLocal && error && error.kind === 'sandbox-auth';
        addNote('unavailable', connector.name + ' is unavailable: ' + describeFailure(error), {
          id: connector.id,
          reason: isLocal ? ((error && error.fileCode) || 'unreadable') : (error && error.kind ? error.kind : 'unknown'),
          action: action,
          repair: isLocal
            ? (action
              ? 'Click "' + action + '" for ' + connector.name + ' in Sources and memory, then run this again.'
              : 'Choose the file again in Sources and memory, then run this again.')
            : (sandboxAuth
              ? 'Choose Authorize read access on the CRM sandbox page (' + SANDBOX_CONTROL_PATH + ') to reconnect, then run this again.'
              : 'Check the address answers a plain GET that allows this page (CORS), then fetch it once in Sources and memory.')
        });
        options.onStatus(connector.name + ' is unavailable — ' + describeFailure(error) + (action ? ' (' + action + ')' : ''));
      }
    }

    /* A skill runs only on records this request actually holds: a fetched
       connector, or material the caller attached for this request. A memory is
       context, never a record set. */
    var freshRecords = options.hasFreshRecords || sources.some(function (source) {
      return source.title.indexOf('Memory · ') !== 0;
    });
    var skillId;
    if (explicit) {
      skillId = explicit.id;
    } else {
      if (chosenSkill && freshRecords) skillId = chosenSkill.id;
      else if (chosenSkill) {
        addNote('skill-skipped', chosenSkill.name + ' was not run: no current records were retrieved for this request.', {
          id: chosenSkill.id,
          reason: 'stale-context',
          repair: 'Attach the records the skill should read, or add a source that returns current rows, then run it again.'
        });
        options.onStatus(chosenSkill.name + ' was not run — attach or reach a source that returns current records first.');
      }
    }

    if (!sources.length) {
      addNote('empty', 'Nothing current was retrieved for this request.', {
        repair: 'Check the source address and its records location, then try again.'
      });
      if (!notes.some(function (entry) { return entry.kind === 'unavailable'; })) {
        options.onStatus('No saved source matched this request.');
      }
    }
    consumeOnce(env.storage, used);
    var turnedOff = used.filter(function (entry) {
      var source = entry.kind === 'connector'
        ? library.connectors.find(function (item) { return item.id === entry.id; })
        : library.memories.find(function (item) { return item.id === entry.id; });
      return source && source.useOnce;
    });
    turnedOff.forEach(function (entry) {
      var source = entry.kind === 'connector'
        ? library.connectors.find(function (item) { return item.id === entry.id; })
        : library.memories.find(function (item) { return item.id === entry.id; });
      addNote('used-once', source.name + ' was used once and turned off.', { id: entry.id });
    });
    return { sources: sources, skillId: skillId, notes: notes, state: incomplete ? 'incomplete' : 'complete', bindings: bindings };
  }

  /* -------------------------------------------------------------------- UI */

  var ui = null;

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'text') node.textContent = value;
        else if (key === 'class') node.className = value;
        else if (key === 'dataset') Object.keys(value).forEach(function (name) { node.dataset[name] = value[name]; });
        else if (key.slice(0, 2) === 'on' && typeof value === 'function') node.addEventListener(key.slice(2), value);
        else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, String(value));
      });
    }
    var list = children === undefined ? [] : (Array.isArray(children) ? children : [children]);
    list.forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function field(labelText, control, hint) {
    var id = control.getAttribute('id');
    control.setAttribute('aria-describedby', id + '-hint');
    return el('div', { class: 'cl-field' }, [
      el('label', { class: 'cl-label', for: id }, labelText),
      control,
      el('p', { class: 'cl-hint', id: id + '-hint' }, hint || '')
    ]);
  }

  function buildDialog() {
    var status = el('p', { class: 'cl-status', id: 'canvas-library-status', role: 'status', 'aria-live': 'polite' });

    var connectorList = el('ul', { class: 'cl-list', id: 'canvas-library-connectors' });
    var connectorEmpty = el('p', { class: 'cl-hint cl-empty', id: 'canvas-library-connectors-empty' },
      'Add a local export or a read-only endpoint to use fresh records on future jobs.');
    var memoryList = el('ul', { class: 'cl-list', id: 'canvas-library-memories' });
    var memoryEmpty = el('p', { class: 'cl-hint cl-empty', id: 'canvas-library-memories-empty' },
      'No notes yet. Anything you write here is offered with a request when it is relevant.');

    /* connector draft */
    var urlInput = el('input', { type: 'url', id: 'canvas-library-url', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://api.example.com/reports/open-accounts' });
    var taskInput = el('textarea', { id: 'canvas-library-task', rows: '2', maxlength: '500', placeholder: 'What should this source help the workspace answer?' });
    var fetchButton = el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-fetch' }, 'Fetch and preview');
    var kindHttp = el('button', { type: 'button', class: 'cl-kind', id: 'canvas-library-kind-http', 'aria-pressed': 'true' }, 'Web endpoint');
    var kindFile = el('button', { type: 'button', class: 'cl-kind', id: 'canvas-library-kind-file', 'aria-pressed': 'false' }, 'Local file');
    var kindRow = el('div', { class: 'cl-kind-row', role: 'group', 'aria-label': 'Source type' }, [kindHttp, kindFile]);
    var filePick = el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-file-pick' }, 'Choose a local file…');
    var fileName = el('p', { class: 'cl-hint', id: 'canvas-library-file-name' }, 'No file chosen yet.');
    var fileRow = el('div', { class: 'cl-field', id: 'canvas-library-file-row', hidden: true }, [
      el('span', { class: 'cl-label' }, 'Private local export'),
      el('div', { class: 'cl-row' }, [filePick]),
      fileName,
      el('p', { class: 'cl-hint' }, 'Read on this device on every run; no upload and no network request. The browser keeps an opaque handle, never a file path.')
    ]);
    var collectionRow = el('div', { class: 'cl-field', id: 'canvas-library-collection-row', hidden: true }, [
      el('label', { class: 'cl-label', for: 'canvas-library-collection' }, 'Records to use'),
      el('select', { id: 'canvas-library-collection' }),
      el('p', { class: 'cl-hint' }, 'This response holds more than one array of records.')
    ]);
    var previewHost = el('div', { class: 'cl-preview', id: 'canvas-library-preview', hidden: true });
    var nameInput = el('input', { type: 'text', id: 'canvas-library-name', maxlength: String(LIMITS.NAME_MAX), autocomplete: 'off' });
    var purposeInput = el('textarea', { id: 'canvas-library-purpose', rows: '2', maxlength: String(LIMITS.PURPOSE_MAX) });
    var semanticsInput = el('textarea', { id: 'canvas-library-semantics', rows: '3', maxlength: String(LIMITS.SEMANTICS_MAX), placeholder: 'In your words: what is one row, and what must a reader not assume about it?' });
    var keySelect = el('select', { id: 'canvas-library-key' });
    var fieldsHost = el('ul', { class: 'cl-fields', id: 'canvas-library-fields' });
    var saveButton = el('button', { type: 'button', class: 'btn btn-primary', id: 'canvas-library-save' }, 'Save source');
    var cancelButton = el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-cancel' }, 'Cancel');
    var planNote = el('p', { class: 'cl-hint cl-plan-note', id: 'canvas-library-plan-note', hidden: true });
    var provenanceNote = el('p', { class: 'cl-hint cl-provenance', id: 'canvas-library-provenance', hidden: true });
    /* A 401 is a session problem, not a bad address. The page that re-authorises
       is linked here so the operator can go straight to it and come back. */
    var sandboxAuth = el('p', { class: 'cl-hint cl-warn', id: 'canvas-library-sandbox-auth', hidden: true }, [
      'The CRM sandbox needs read authorization. ',
      el('a', { class: 'cl-link', id: 'canvas-library-sandbox-auth-link', href: SANDBOX_CONTROL_PATH }, 'Open the CRM sandbox page'),
      ' and choose Authorize read access to reconnect, then fetch this source again. Nothing has been saved.'
    ]);

    var draftForm = el('section', { class: 'cl-draft', id: 'canvas-library-draft', hidden: true, 'aria-label': 'Source details' }, [
      el('h3', { id: 'canvas-library-draft-title' }, 'Add a source'),
      kindRow,
      el('div', { id: 'canvas-library-url-row' }, [
        field('Endpoint URL', urlInput, 'A GET request from this page, with no credentials. https anywhere, or http on this machine.')
      ]),
      fileRow,
      field('What it is for', taskInput, 'Used to name and map the records; kept as the source purpose.'),
      el('div', { class: 'cl-row' }, [fetchButton]),
      collectionRow,
      previewHost,
      sandboxAuth,
      planNote,
      provenanceNote,
      field('Source name', nameInput, 'Shown when the workspace chooses a source.'),
      field('Purpose', purposeInput, 'One line on the question this source answers.'),
      field('What the records mean', semanticsInput, 'Optional. Kept with the source and shown to the workspace when choosing it.'),
      el('div', { class: 'cl-field' }, [
        el('label', { class: 'cl-label', for: 'canvas-library-key' }, 'Identity field'),
        keySelect,
        el('p', { class: 'cl-hint' }, 'Every row is labelled with this value. It is the key a later result cites.')
      ]),
      el('div', { class: 'cl-field' }, [
        el('span', { class: 'cl-label', id: 'canvas-library-fields-label' }, 'Fields to include'),
        fieldsHost,
        el('p', { class: 'cl-hint' }, 'Tick what a run should see, and give each a readable label.')
      ]),
      el('div', { class: 'cl-actions' }, [cancelButton, saveButton])
    ]);

    /* memory form */
    var memoryName = el('input', { type: 'text', id: 'canvas-library-memory-name', maxlength: String(LIMITS.NAME_MAX), autocomplete: 'off' });
    var memoryText = el('textarea', { id: 'canvas-library-memory-text', rows: '3', maxlength: String(LIMITS.MEMORY_TEXT_MAX), placeholder: 'A standing fact, preference or definition you want available when it is relevant.' });
    var memoryForm = el('section', { class: 'cl-draft', id: 'canvas-library-memory-draft', hidden: true, 'aria-label': 'Memory note' }, [
      el('h3', { id: 'canvas-library-memory-title' }, 'Add a note'),
      field('Note name', memoryName, 'Short, so you recognise it in the list.'),
      field('Note', memoryText, 'Kept in this browser. It is offered as a source when it matches the request.'),
      el('div', { class: 'cl-actions' }, [
        el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-memory-cancel' }, 'Cancel'),
        el('button', { type: 'button', class: 'btn btn-primary', id: 'canvas-library-memory-save' }, 'Save memory')
      ])
    ]);

    var dialog = el('dialog', {
      class: 'canvas-library-dialog',
      id: 'canvas-library-dialog',
      'aria-labelledby': 'canvas-library-title',
      'aria-describedby': 'canvas-library-intro'
    }, [
      el('div', { class: 'cl-body' }, [
        el('div', { class: 'cl-head' }, [
          el('div', null, [
            el('h2', { id: 'canvas-library-title' }, 'Sources and memory'),
            el('p', { class: 'cl-hint', id: 'canvas-library-intro' },
              'Sources are read again on every run, in this browser, without credentials. Notes you write here stay on this device.')
          ]),
          el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-close' }, 'Close')
        ]),
        el('section', { 'aria-labelledby': 'canvas-library-sources-title' }, [
          el('div', { class: 'cl-section-head' }, [
            el('h3', { id: 'canvas-library-sources-title' }, 'Sources'),
            el('div', { class: 'cl-row' }, [
              el('a', { class: 'cl-link', id: 'canvas-library-sandbox-link', href: SANDBOX_CONTROL_PATH }, 'Try CRM sandbox'),
              el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-add' }, 'Add a source')
            ])
          ]),
          connectorList,
          connectorEmpty
        ]),
        el('section', { 'aria-labelledby': 'canvas-library-memory-heading' }, [
          el('div', { class: 'cl-section-head' }, [
            el('h3', { id: 'canvas-library-memory-heading' }, 'Memory'),
            el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-memory-add' }, 'Add a note')
          ]),
          memoryList,
          memoryEmpty
        ]),
        draftForm,
        memoryForm,
        status
      ])
    ]);

    return {
      dialog: dialog,
      status: status,
      connectorList: connectorList,
      connectorEmpty: connectorEmpty,
      memoryList: memoryList,
      memoryEmpty: memoryEmpty,
      draftForm: draftForm,
      draftTitle: dialog.querySelector('#canvas-library-draft-title'),
      url: urlInput,
      urlRow: dialog.querySelector('#canvas-library-url-row'),
      kindHttp: kindHttp,
      kindFile: kindFile,
      fileRow: fileRow,
      filePick: filePick,
      fileName: fileName,
      regrant: null,
      task: taskInput,
      fetch: fetchButton,
      collectionRow: collectionRow,
      collection: dialog.querySelector('#canvas-library-collection'),
      preview: previewHost,
      sandboxAuth: sandboxAuth,
      planNote: planNote,
      provenance: provenanceNote,
      name: nameInput,
      purpose: purposeInput,
      semantics: semanticsInput,
      key: keySelect,
      fields: fieldsHost,
      save: saveButton,
      cancel: cancelButton,
      memoryForm: memoryForm,
      memoryTitle: dialog.querySelector('#canvas-library-memory-title'),
      memoryName: memoryName,
      memoryText: memoryText,
      memorySave: dialog.querySelector('#canvas-library-memory-save'),
      memoryCancel: dialog.querySelector('#canvas-library-memory-cancel'),
      add: dialog.querySelector('#canvas-library-add'),
      memoryAdd: dialog.querySelector('#canvas-library-memory-add'),
      close: dialog.querySelector('#canvas-library-close')
    };
  }

  function setStatus(message, tone) {
    if (!ui) return;
    ui.status.textContent = message || '';
    ui.status.dataset.tone = tone || '';
  }

  function library() {
    return ui.library;
  }

  function persist() {
    var ok = writeLibrary(ui.storage, ui.library);
    if (!ok) setStatus('This browser refused to store the change. Sources are kept in this profile only, and storage may be full or blocked.', 'warn');
    renderLists();
    summary();
    return ok;
  }

  function rowButton(name, label, handler, extra) {
    var node = el('button', { type: 'button', class: 'btn btn-quiet cl-row-button', 'aria-label': label }, name);
    node.addEventListener('click', handler);
    if (extra) Object.keys(extra).forEach(function (key) { node.setAttribute(key, extra[key]); });
    return node;
  }

  function useOnceButton(entry, kind) {
    var label = (entry.useOnce ? 'Keep ' : 'Use once ') + entry.name;
    var node = rowButton(entry.useOnce ? 'Keep' : 'Use once', label, function () { toggleOnce(kind, entry.id); });
    node.setAttribute('aria-pressed', entry.useOnce ? 'true' : 'false');
    return node;
  }

  function toggleOnce(kind, id) {
    var lib = library();
    var list = kind === 'connector' ? lib.connectors : lib.memories;
    var entry = list.find(function (candidate) { return candidate.id === id; });
    if (!entry) return;
    entry.useOnce = !entry.useOnce;
    entry.updatedAt = nowIso();
    setStatus(entry.useOnce
      ? entry.name + ' will be used once, then turned off.'
      : entry.name + ' will keep being offered.');
    persist();
  }

  function renderLists() {
    var lib = library();
    ui.connectorList.textContent = '';
    lib.connectors.forEach(function (connector) {
      var status = connector.disabled ? 'Off' : 'On';
      ui.connectorList.appendChild(el('li', { class: 'cl-item', dataset: { id: connector.id } }, [
        el('div', { class: 'cl-item-body' }, [
          el('p', { class: 'cl-item-name' }, connector.name),
          el('p', { class: 'cl-item-meta' }, status + (connector.useOnce ? ' · once' : '') +
            (connector.kind === 'file' ? ' · local file ' + (connector.fileName || '') : ' · ' + hostOf(connector.url)) +
            ' · ' + (connector.mapping === 'manual' ? 'mapped by hand' : 'named by the local service') +
            (connector.purpose ? ' — ' + connector.purpose : '')),
          connector.kind === 'file'
            ? el('p', { class: 'cl-item-meta cl-item-url' }, 'Read locally each run · no network')
            : el('p', { class: 'cl-item-meta cl-item-url' }, connector.url),
          connector.provenance
            ? el('p', { class: 'cl-item-meta cl-provenance' },
                'Via ' + (connector.provenance.operation || 'a documented operation') +
                ' from ' + connector.provenance.descriptionUrl)
            : null
        ]),
        el('div', { class: 'cl-item-actions' }, [
          rowButton('Edit', 'Edit ' + connector.name, function () { startConnectorEdit(connector.id); }),
          rowButton('Rehearse', 'Rehearse changes to ' + connector.name, function () {
            /* The rehearsal is a registered work surface; the host decides where
               it opens. The event carries the connector, never a definition. */
            try {
              document.dispatchEvent(new CustomEvent('canvas-rehearsal-request', {
                detail: { connectorId: connector.id }
              }));
            } catch (error) { /* without a host listener nothing opens */ }
          }),
          connector.kind === 'file'
            ? rowButton('Reopen permission', 'Reopen permission for ' + connector.name, function () { reopenFile(connector); })
            : null,
          useOnceButton(connector, 'connector'),
          rowButton(connector.disabled ? 'Enable' : 'Disable', (connector.disabled ? 'Enable ' : 'Disable ') + connector.name, function () {
            toggle('connector', connector.id);
          }),
          rowButton('Remove', 'Remove ' + connector.name, function () {
            removeEntry('connector', connector.id);
          })
        ])
      ]));
    });
    ui.connectorEmpty.hidden = lib.connectors.length > 0;

    ui.memoryList.textContent = '';
    lib.memories.forEach(function (memory) {
      ui.memoryList.appendChild(el('li', { class: 'cl-item', dataset: { id: memory.id } }, [
        el('div', { class: 'cl-item-body' }, [
          el('p', { class: 'cl-item-name' }, memory.name),
          el('p', { class: 'cl-item-meta' }, (memory.disabled ? 'Off · ' : (memory.useOnce ? 'On · once · ' : 'On · ')) + memory.text.slice(0, 140))
        ]),
        el('div', { class: 'cl-item-actions' }, [
          rowButton('Edit', 'Edit ' + memory.name, function () { startMemoryEdit(memory.id); }),
          useOnceButton(memory, 'memory'),
          rowButton(memory.disabled ? 'Enable' : 'Disable', (memory.disabled ? 'Enable ' : 'Disable ') + memory.name, function () {
            toggle('memory', memory.id);
          }),
          rowButton('Remove', 'Remove ' + memory.name, function () {
            removeEntry('memory', memory.id);
          })
        ])
      ]));
    });
    ui.memoryEmpty.hidden = lib.memories.length > 0;
  }

  function summary() {
    if (!ui || !ui.trigger) return null;
    var lib = library();
    var counts = {
      connectors: lib.connectors.length,
      memories: lib.memories.length,
      enabled: lib.connectors.filter(function (connector) { return !connector.disabled; }).length +
        lib.memories.filter(function (memory) { return !memory.disabled; }).length
    };
    ui.trigger.dataset.count = String(counts.connectors + counts.memories);
    return counts;
  }

  function toggle(kind, id) {
    var lib = library();
    var list = kind === 'connector' ? lib.connectors : lib.memories;
    var entry = list.find(function (candidate) { return candidate.id === id; });
    if (!entry) return;
    entry.disabled = !entry.disabled;
    entry.updatedAt = nowIso();
    setStatus((entry.disabled ? 'Turned off ' : 'Turned on ') + entry.name + '.');
    persist();
  }

  async function reopenFile(connector) {
    var module = sourceModule();
    if (!module || typeof module.regrant !== 'function') {
      setStatus('This browser cannot reopen that file. Choose the file again after reading it fresh.', 'warn');
      return;
    }
    try {
      await module.regrant(connector.locator);
      setStatus('Permission granted for ' + connector.name + '. Read it again to see current records.');
    } catch (error) {
      setStatus((error && error.message) || 'Permission was not granted for ' + connector.name + '.', 'warn');
    }
  }

  function removeEntry(kind, id) {
    var lib = library();
    var list = kind === 'connector' ? lib.connectors : lib.memories;
    var index = list.findIndex(function (candidate) { return candidate.id === id; });
    if (index === -1) return;
    var removed = list.splice(index, 1)[0];
    setStatus('Removed ' + removed.name + '.');
    if (kind === 'connector' && removed.kind === 'file') {
      var module = sourceModule();
      if (module && typeof module.forget === 'function') {
        Promise.resolve(module.forget(removed.locator)).catch(function () {
          setStatus('Removed ' + removed.name + '. The browser could not release its file handle; no reference is kept in this library.', 'warn');
        });
      }
    }
    persist();
    if (kind === 'connector' && ui.draft && ui.draft.id === id) cancelDraft();
  }

  function clearPreview() {
    ui.preview.textContent = '';
    ui.preview.hidden = true;
    ui.planNote.hidden = true;
    ui.planNote.textContent = '';
    if (ui.sandboxAuth) ui.sandboxAuth.hidden = true;
  }

  function renderPreview(snapshot, collection) {
    ui.preview.textContent = '';
    var columns = collection.fields.slice(0, 8);
    var head = el('tr', null, columns.map(function (name) { return el('th', { scope: 'col' }, name); }));
    var body = collection.preview.map(function (row) {
      return el('tr', null, columns.map(function (name) {
        var value = row[name];
        return el('td', null, typeof value === 'string' ? value : (value === null || value === undefined ? '' : String(value)));
      }));
    });
    ui.preview.appendChild(el('p', { class: 'cl-hint' }, 'Actual response: ' + collection.recordCount + (collection.recordCount === 1 ? ' record' : ' records') +
      ', first ' + collection.preview.length + ' shown' + (columns.length < collection.fields.length ? ', first ' + columns.length + ' fields' : '') + '.'));
    ui.preview.appendChild(el('div', { class: 'cl-table-wrap' }, [
      el('table', { class: 'cl-table' }, [el('thead', null, [head]), el('tbody', null, body)])
    ]));
    if (snapshot.kind === 'csv' && snapshot.ragged) {
      ui.preview.appendChild(el('p', { class: 'cl-hint cl-warn' }, snapshot.ragged + ' row(s) had more cells than the header. Extra cells are dropped for those rows.'));
    }
    ui.preview.hidden = false;
  }

  function fillEditor(plan, snapshot, collection) {
    ui.name.value = plan.name;
    ui.purpose.value = plan.purpose;
    if (!ui.semantics.value) ui.semantics.value = '';
    ui.key.textContent = '';
    collection.fields.forEach(function (name) {
      ui.key.appendChild(el('option', { value: name, selected: name === plan.key }, name));
    });
    var mapped = new Map(plan.fields.map(function (entry) { return [entry.source, entry.label]; }));
    ui.fields.textContent = '';
    collection.fields.forEach(function (name) {
      var checkbox = el('input', { type: 'checkbox', id: 'cl-field-' + slug(name), value: name, checked: mapped.has(name) });
      var labelInput = el('input', { type: 'text', maxlength: String(LIMITS.LABEL_MAX), value: mapped.get(name) || name, 'aria-label': 'Label for ' + name, 'data-source': name });
      ui.fields.appendChild(el('li', { class: 'cl-field-row' }, [
        el('label', { class: 'cl-field-check', for: 'cl-field-' + slug(name) }, [checkbox, el('span', null, name)]),
        labelInput
      ]));
    });
  }

  function selectKind(kind) {
    if (!ui.draft) return;
    ui.draft.source = kind;
    ui.draft.snapshot = null;
    ui.kindHttp.setAttribute('aria-pressed', kind === 'http' ? 'true' : 'false');
    ui.kindFile.setAttribute('aria-pressed', kind === 'file' ? 'true' : 'false');
    ui.urlRow.hidden = kind === 'file';
    ui.fileRow.hidden = kind !== 'file';
    ui.fetch.textContent = kind === 'file' ? 'Read and preview' : 'Fetch and preview';
    ui.save.disabled = true;
    clearPreview();
    setStatus(kind === 'file'
      ? 'Choose a local export. It is read on this device on every run.'
      : 'Paste the endpoint address, then fetch it.');
    if (kind === 'file' && ui.filePick) ui.filePick.focus();
    else ui.url.focus();
  }

  function startConnectorDraft(mode, connector) {
    ui.draft = {
      mode: mode,
      id: connector ? connector.id : '',
      connector: connector || null,
      source: connector && connector.kind === 'file' ? 'file' : 'http',
      locator: connector && connector.kind === 'file' ? connector.locator : '',
      fileName: connector && connector.kind === 'file' ? connector.fileName : '',
      snapshot: null,
      collectionIndex: 0,
      busy: false,
      /* Credentials follow an explicit choice of the exact sandbox resource:
         the saved definition, the caller's address, or what the operator typed.
         A resolved candidate never sets this. */
      sandboxChosen: Boolean(connector && connector.sandbox === true && isSandboxUrl(connector.url))
    };
    ui.draftTitle.textContent = mode === 'edit' ? 'Edit source' : 'Add a source';
    ui.url.value = connector ? connector.url : '';
    ui.task.value = connector ? connector.purpose : '';
    ui.name.value = connector ? connector.name : '';
    ui.purpose.value = connector ? connector.purpose : '';
    ui.semantics.value = connector ? connector.semantics : '';
    ui.key.textContent = '';
    ui.fields.textContent = '';
    ui.collectionRow.hidden = true;
    ui.collection.textContent = '';
    ui.save.disabled = false;
    clearPreview();
    ui.draftForm.hidden = false;
    ui.memoryForm.hidden = true;
    renderProvenance();
    renderFileRow();
    ui.kindHttp.setAttribute('aria-pressed', ui.draft.source === 'http' ? 'true' : 'false');
    ui.kindFile.setAttribute('aria-pressed', ui.draft.source === 'file' ? 'true' : 'false');
    ui.urlRow.hidden = ui.draft.source === 'file';
    ui.fileRow.hidden = ui.draft.source !== 'file';
    ui.fetch.textContent = ui.draft.source === 'file' ? 'Read and preview' : 'Fetch and preview';
    setStatus(mode === 'edit'
      ? 'Editing ' + connector.name + '. Read it again to see the current records.'
      : (ui.draft.source === 'file' ? 'Choose a local export. It is read on this device on every run.' : 'Paste the endpoint address, then fetch it.'));
    if (ui.draft.source === 'file') ui.filePick.focus();
    else ui.url.focus();
  }

  function startConnectorEdit(id) {
    var connector = library().connectors.find(function (entry) { return entry.id === id; });
    if (!connector) return;
    startConnectorDraft('edit', connector);
  }

  function cancelDraft() {
    if (ui.draft) ui.draft = null;
    ui.provenance.hidden = true;
    ui.provenance.textContent = '';
    ui.draftForm.hidden = true;
    clearPreview();
    setStatus('Nothing was saved.');
    if (ui.add) ui.add.focus();
  }

  function startMemoryDraft(mode, memory) {
    ui.memoryDraft = { mode: mode, id: memory ? memory.id : '' };
    ui.memoryTitle.textContent = mode === 'edit' ? 'Edit note' : 'Add a note';
    ui.memoryName.value = memory ? memory.name : '';
    ui.memoryText.value = memory ? memory.text : '';
    ui.memoryForm.hidden = false;
    ui.draftForm.hidden = true;
    setStatus(mode === 'edit' ? 'Editing ' + memory.name + '.' : 'Write the note, then save it.');
    ui.memoryName.focus();
  }

  function startMemoryEdit(id) {
    var memory = library().memories.find(function (entry) { return entry.id === id; });
    if (!memory) return;
    startMemoryDraft('edit', memory);
  }

  function cancelMemoryDraft() {
    ui.memoryDraft = null;
    ui.memoryForm.hidden = true;
    setStatus('Nothing was saved.');
    if (ui.memoryAdd) ui.memoryAdd.focus();
  }

  function draftCollection() {
    var draft = ui.draft;
    if (!draft || !draft.snapshot) return null;
    var index = Number(ui.collection.value || draft.collectionIndex || 0);
    return draft.snapshot.collections[index] || null;
  }

  function renderProvenance() {
    var draft = ui.draft;
    var provenance = draft ? lineageFor(draft.connector, draft.snapshot, ui.url.value) : null;
    if (!provenance) {
      ui.provenance.hidden = true;
      ui.provenance.textContent = '';
      return;
    }
    ui.provenance.textContent = 'Read via ' + (provenance.operation || 'a documented operation') +
      ' from ' + provenance.descriptionUrl +
      '. Changing the endpoint below clears this lineage.';
    ui.provenance.hidden = false;
  }

  function renderCollections() {
    var draft = ui.draft;
    var collections = draft.snapshot.collections;
    ui.collection.textContent = '';
    collections.forEach(function (collection, index) {
      ui.collection.appendChild(el('option', { value: String(index), selected: index === draft.collectionIndex },
        (collection.path.join(' → ') || 'whole response') + ' · ' + collection.recordCount + ' rows'));
    });
    ui.collectionRow.hidden = collections.length < 2;
  }

  async function planDraft(collection) {
    var draft = ui.draft;
    var task = trim(ui.task.value) || trim(ui.purpose.value) || 'Name and map these records for an operator workspace.';
    setStatus('Naming the source and mapping its fields…');
    /* Save waits for the plan: an unnamed, unmapped draft is not savable. */
    ui.save.disabled = true;
    var plan;
    try {
      plan = readPlan(await requestPlan(planRequest(task, draft.snapshot, collection), depsFor({}), null), draft.snapshot, collection);
    } catch (error) {
      draft.mapping = 'manual';
      draft.planError = error && error.message ? error.message : 'unknown failure';
      setStatus('Manual setup: the local service could not plan this source (' + draft.planError +
        '). Nothing is named for you; check every field before saving.', 'warn');
      var inferred = {
        name: hostOf(ui.url.value) + ' records',
        purpose: trim(ui.task.value).slice(0, LIMITS.PURPOSE_MAX),
        key: collection.fields[0],
        fields: collection.fields.map(function (name) { return { source: name, label: name }; })
      };
      plan = {
        name: inferred.name.slice(0, LIMITS.NAME_MAX),
        purpose: inferred.purpose,
        path: collection.path,
        key: inferred.key,
        fields: inferred.fields.slice(0, 8)
      };
      ui.planNote.textContent = 'Manual setup — the local service could not plan this source: ' + draft.planError +
        '. The fields below are observed in the response, not chosen for you.';
      ui.planNote.hidden = false;
    }
    if (draft.mapping !== 'manual') {
      draft.mapping = 'plan';
      draft.planError = '';
      /* A resolved operation stays on screen after the plan succeeds: it is the
         provenance of the rows, not part of the failure report. */
      if (!draft.snapshot || !draft.snapshot.resolvedFrom) ui.planNote.hidden = true;
    }
    fillEditor(plan, draft.snapshot, collection);
    ui.draft.plan = plan;
    ui.draftForm.hidden = false;
    ui.save.disabled = false;
  }

  /* A partial page or an empty location is refused before a plan is written, so
     a saved source can only ever describe rows the operator actually saw. */
  function draftBlocked(collection) {
    if (!collection) {
      ui.save.disabled = true;
      setStatus('Choose which records to use.', 'warn');
      return true;
    }
    if (ui.draft && ui.draft.snapshot && ui.draft.snapshot.description) {
      ui.save.disabled = true;
      setStatus('This address is an API description, not records. ' +
        (ui.draft.snapshot.resolveIgnored || 'No documented read returned rows.'), 'warn');
      return true;
    }
    if (ui.draft && ui.draft.snapshot) {
      var page = paginationOf(ui.draft.snapshot, collection.path);
      if (page) {
        ui.save.disabled = true;
        setStatus('The endpoint says more rows exist (' + page.indicator + '). Point this source at an export that returns every row in one response, then fetch it again. A partial page is never saved.', 'warn');
        return true;
      }
    }
    if (!collection.recordCount) {
      ui.save.disabled = true;
      setStatus('The endpoint answered, but that records list is empty. A source needs at least one record before it can be saved.', 'warn');
      return true;
    }
    ui.save.disabled = false;
    return false;
  }

  function sourceModule() {
    return (ui && ui.fileSource) || root.CanvasLocalFile || root.CanvasFileSource || null;
  }

  function renderFileRow() {
    var draft = ui.draft;
    ui.fileName.textContent = draft && draft.locator
      ? (draft.fileName || 'Local file') + ' · read from this device on every run'
      : 'No file chosen yet.';
    if (ui.regrant) {
      ui.regrant.remove();
      ui.regrant = null;
    }
  }

  function showRegrant(action, locator) {
    if (ui.regrant) ui.regrant.remove();
    var label = action || 'Reopen permission';
    var button = el('button', { type: 'button', class: 'btn btn-quiet', id: 'canvas-library-file-regrant' }, label);
    button.addEventListener('click', async function () {
      var module = sourceModule();
      if (!module || typeof module.regrant !== 'function') {
        setStatus('This browser cannot reopen that file.', 'warn');
        return;
      }
      try {
        await module.regrant(locator);
        setStatus('Permission granted. Reading the file again…');
        await readFileIntoDraft();
      } catch (error) {
        setStatus((error && error.message) || 'Permission was not granted.', 'warn');
      }
    });
    ui.fileRow.appendChild(button);
    ui.regrant = button;
  }

  async function pickFile() {
    var module = sourceModule();
    if (!module || typeof module.pick !== 'function') {
      setStatus('This browser cannot read a local file. Use the Attach control instead — that adds a one-time copy which will not refresh.', 'warn');
      return;
    }
    var picked;
    try {
      picked = await module.pick({ purpose: trim(ui.task.value) });
    } catch (error) {
      setStatus((error && error.message) || 'The file could not be chosen.', 'warn');
      return;
    }
    if (!picked) {
      setStatus('No file chosen.');
      return;
    }
    /* CanvasLocalFile.pick names the opaque handle `id`; the saved record calls
       it `locator`. Both are accepted so either alias works. */
    var record = readFileRecord({ locator: picked.locator || picked.id, fileName: picked.name });
    if (!record) {
      setStatus('That file handle was not usable. Choose the file again.', 'warn');
      return;
    }
    ui.draft.source = 'file';
    ui.draft.locator = record.locator;
    ui.draft.fileName = record.fileName;
    renderFileRow();
    setStatus('Reading ' + (record.fileName || 'the file') + '…');
    await readFileIntoDraft();
  }

  async function readFileIntoDraft() {
    var draft = ui.draft;
    if (!draft || !draft.locator) return;
    ui.fetch.disabled = true;
    ui.fetch.setAttribute('aria-busy', 'true');
    try {
      var snapshot = await readFileSnapshot({ kind: 'file', locator: draft.locator, fileName: draft.fileName, name: draft.fileName }, depsFor({}, { fileSource: sourceModule() }), null);
      await applySnapshot(snapshot);
    } catch (error) {
      clearPreview();
      draft.snapshot = null;
      setStatus((error && error.message) || 'The file could not be read.', 'warn');
      if (error && error.fileCode === 'needs-permission') showRegrant(error.action, draft.locator);
    } finally {
      ui.fetch.disabled = false;
      ui.fetch.removeAttribute('aria-busy');
    }
  }

  async function applySnapshot(snapshot) {
    if (!ui.draft) return;
    if (ui.sandboxAuth) ui.sandboxAuth.hidden = true;
    ui.draft.snapshot = snapshot;
    ui.draft.collectionIndex = 0;
    if (!snapshot.file) {
      if (snapshot.resolvedFrom) {
        ui.url.value = snapshot.url;
        if (ui.draft) ui.draft.sandboxChosen = false;
        ui.planNote.textContent = 'Reads ' + snapshot.url + (snapshot.operation ? ' via ' + snapshot.operation : '') + '.';
        ui.planNote.hidden = false;
      } else if (snapshot.resolveIgnored) {
        ui.planNote.textContent = 'Used the address you entered: ' + snapshot.resolveIgnored + '.';
        ui.planNote.hidden = false;
      }
      if (snapshot.description) {
        var reason = stripPeriod(snapshot.resolveIgnored || 'this API description names no usable read');
        ui.save.disabled = true;
        ui.collectionRow.hidden = true;
        ui.collection.textContent = '';
        ui.preview.textContent = '';
        ui.preview.appendChild(el('p', { class: 'cl-hint cl-warn' },
          'That address is an API description, not records. Nothing here can be saved as a source.'));
        ui.preview.hidden = false;
        ui.planNote.textContent = 'Used the address you entered: ' + reason + '.';
        ui.planNote.hidden = false;
        setStatus('Used the address you entered: ' + reason + '. Point the source at the data address instead.', 'warn');
        return;
      }
    }
    renderProvenance();
    renderCollections();
    var collection = draftCollection();
    renderPreview(snapshot, collection);
    if (draftBlocked(collection)) return;
    await planDraft(collection);
    if (ui.draft && ui.draft.mapping === 'manual') {
      setStatus('Manual setup: the local service could not plan this source (' + ui.draft.planError +
        '). Check every field before saving.', 'warn');
    } else {
      setStatus('Read ' + collection.recordCount + ' records. Check the preview, then save.');
    }
  }

  async function fetchDraft() {
    if (!ui.draft) return;
    if (ui.draft.source === 'file') {
      await readFileIntoDraft();
      return;
    }
    var checked = normalizeUrl(ui.url.value);
    if (!checked.ok) {
      setStatus(checked.message, 'warn');
      ui.url.focus();
      return;
    }
    ui.url.value = checked.url;
    ui.fetch.disabled = true;
    ui.fetch.setAttribute('aria-busy', 'true');
    setStatus('Reading ' + hostOf(checked.url) + '…');
    try {
      await applySnapshot(await fetchSnapshot(checked.url, depsFor({}), null, {
        task: trim(ui.task.value),
        sandbox: Boolean(ui.draft && ui.draft.sandboxChosen === true) && isSandboxUrl(checked.url)
      }));
    } catch (error) {
      clearPreview();
      ui.draft.snapshot = null;
      if (error && error.kind === 'sandbox-auth') {
        if (ui.sandboxAuth) ui.sandboxAuth.hidden = false;
        setStatus(error.message, 'warn');
      } else {
        var message = error && error.kind === 'cors'
          ? 'Could not read that endpoint from this page. ' + FAILURE_HINTS.cors
          : (error && error.kind === 'status' ? 'The endpoint answered ' + error.status + '.' : (error.message || 'Unknown failure.'));
        setStatus(message, 'warn');
      }
    } finally {
      ui.fetch.disabled = false;
      ui.fetch.removeAttribute('aria-busy');
    }
  }

  function selectedMapping() {
    var result = [];
    var inputs = ui.fields.querySelectorAll('input[type="checkbox"]');
    Array.prototype.forEach.call(inputs, function (checkbox) {
      if (!checkbox.checked) return;
      var row = checkbox.closest('li');
      var labelInput = row ? row.querySelector('input[type="text"]') : null;
      result.push({ source: checkbox.value, label: trim(labelInput ? labelInput.value : checkbox.value) || checkbox.value });
    });
    return result;
  }

  function saveConnector() {
    var draft = ui.draft;
    if (!draft || !draft.snapshot) {
      setStatus('Fetch the endpoint before saving; a source that was never read cannot be verified.', 'warn');
      return;
    }
    if (draft.snapshot.description || !draft.snapshot.collections.length) {
      setStatus('This address is an API description, not records. Point it at the data address before saving.', 'warn');
      return;
    }
    var collection = draftCollection();
    if (!collection) {
      setStatus('Choose which records to use.', 'warn');
      return;
    }
    var name = trim(ui.name.value);
    var key = trim(ui.key.value);
    var fields = selectedMapping();
    var problems = [];
    if (!name) problems.push('a name');
    if (name.length > LIMITS.NAME_MAX) problems.push('a name of at most ' + LIMITS.NAME_MAX + ' characters');
    if (!key) problems.push('an identity field');
    if (!fields.length) problems.push('at least one ticked field');
    if (fields.some(function (field) { return field.label.length > LIMITS.LABEL_MAX; })) {
      problems.push('labels of at most ' + LIMITS.LABEL_MAX + ' characters');
    }
    if (problems.length) {
      setStatus('Saving needs ' + problems.join(', ') + '.', 'warn');
      return;
    }
    var lib = library();
    var existing = draft.id ? lib.connectors.find(function (entry) { return entry.id === draft.id; }) : null;
    if (!existing && lib.connectors.length >= LIMITS.MAX_CONNECTORS) {
      setStatus('This library already holds ' + LIMITS.MAX_CONNECTORS + ' sources. Remove one first.', 'warn');
      return;
    }
    var isFile = draft.source === 'file';
    if (isFile && !draft.locator) {
      setStatus('Choose the local file before saving; a source that was never read cannot be verified.', 'warn');
      return;
    }
    var createdAt = existing ? existing.createdAt : nowIso();
    var connector = {
      id: existing ? existing.id : newId('cnx'),
      kind: isFile ? 'file' : 'connector',
      name: name,
      purpose: trim(ui.purpose.value).slice(0, LIMITS.PURPOSE_MAX),
      semantics: trim(ui.semantics.value).slice(0, LIMITS.SEMANTICS_MAX),
      url: isFile ? '' : ui.url.value,
      path: collection.path.slice(),
      key: key,
      fields: fields,
      mapping: draft.mapping === 'manual' ? 'manual' : 'plan',
      sandbox: !isFile && draft.sandboxChosen === true && isSandboxUrl(ui.url.value),
      provenance: isFile ? null : lineageFor(existing, draft.snapshot, ui.url.value),
      disabled: existing ? existing.disabled : false,
      useOnce: existing ? existing.useOnce === true : false,
      createdAt: createdAt,
      updatedAt: nowIso()
    };
    if (isFile) {
      connector.locator = draft.locator;
      connector.fileName = draft.fileName;
    }
    var checked = readConnector(connector);
    if (!checked) {
      setStatus('That source could not be read back as saved. Check the address and fields.', 'warn');
      return;
    }
    if (existing) {
      lib.connectors[lib.connectors.findIndex(function (entry) { return entry.id === existing.id; })] = checked;
    } else {
      lib.connectors.push(checked);
    }
    if (!persist()) return;
    ui.draft = null;
    ui.draftForm.hidden = true;
    clearPreview();
    setStatus('Saved ' + checked.name + '. Every run will read it again.');
    ui.close.focus();
  }

  function saveMemory() {
    var name = trim(ui.memoryName.value);
    var body = trim(ui.memoryText.value);
    var problems = [];
    if (!name) problems.push('a name');
    if (name.length > LIMITS.NAME_MAX) problems.push('a name of at most ' + LIMITS.NAME_MAX + ' characters');
    if (!body) problems.push('note text');
    if (body.length > LIMITS.MEMORY_TEXT_MAX) problems.push('note text of at most ' + LIMITS.MEMORY_TEXT_MAX + ' characters');
    if (problems.length) {
      setStatus('Saving needs ' + problems.join(', ') + '.', 'warn');
      return;
    }
    var lib = library();
    var draft = ui.memoryDraft || { mode: 'add', id: '' };
    var existing = draft.id ? lib.memories.find(function (entry) { return entry.id === draft.id; }) : null;
    if (!existing && lib.memories.length >= LIMITS.MAX_MEMORIES) {
      setStatus('This library already holds ' + LIMITS.MAX_MEMORIES + ' notes. Remove one first.', 'warn');
      return;
    }
    var memory = readMemory({
      id: existing ? existing.id : newId('mem'),
      name: name,
      text: body,
      disabled: existing ? existing.disabled : false,
      useOnce: existing ? existing.useOnce === true : false,
      createdAt: existing ? existing.createdAt : nowIso(),
      updatedAt: nowIso()
    });
    if (!memory) {
      setStatus('That note could not be read back as saved.', 'warn');
      return;
    }
    if (existing) lib.memories[lib.memories.findIndex(function (entry) { return entry.id === existing.id; })] = memory;
    else lib.memories.push(memory);
    if (!persist()) return;
    ui.memoryDraft = null;
    ui.memoryForm.hidden = true;
    setStatus('Saved ' + memory.name + '.');
    ui.memoryAdd.focus();
  }

  function open() {
    if (!ui) return false;
    if (ui.dialog.showModal) {
      if (!ui.dialog.open) ui.dialog.showModal();
    } else {
      ui.dialog.setAttribute('open', '');
    }
    renderLists();
    summary();
    var first = ui.library.connectors.length || ui.library.memories.length ? ui.close : ui.add;
    if (first && first.focus) first.focus();
    return true;
  }

  function close() {
    if (!ui) return false;
    ui.draft = null;
    ui.memoryDraft = null;
    ui.draftForm.hidden = true;
    ui.memoryForm.hidden = true;
    clearPreview();
    if (ui.dialog.close && ui.dialog.open) ui.dialog.close();
    else ui.dialog.removeAttribute('open');
    if (ui.trigger && ui.trigger.focus) ui.trigger.focus();
    return true;
  }

  /* Root routes an explicit request here: "connect <url>" opens the ordinary
     editable approval, already addressed, and reads the endpoint so the person
     still approves real records rather than a guess. Nothing is saved. One
     address may feed several saved jobs, so this never edits an existing one. */
  function openBuild(input) {
    if (!ui) return false;
    var options = input && typeof input === 'object' ? input : {};
    var url = trim(options.url);
    var task = trim(options.task);
    open();
    startConnectorDraft('add', null);
    if (url) ui.url.value = url;
    ui.draft.sandboxChosen = Boolean(url) && isSandboxUrl(url);
    if (task) {
      ui.task.value = task;
      ui.purpose.value = task.slice(0, LIMITS.PURPOSE_MAX);
    }
    ui.url.focus();
    if (!url) {
      setStatus('Paste the endpoint address, then fetch it.');
      return true;
    }
    var checked = normalizeUrl(url);
    if (!checked.ok) {
      setStatus(checked.message, 'warn');
      return true;
    }
    setStatus('Check the address, then save the source. Fetching it now so you can see the records.');
    fetchDraft();
    return true;
  }

  function memoryNameFrom(body) {
    var flat = trim(body).replace(/\s+/g, ' ');
    if (!flat) return '';
    var first = flat.split(/[.!?;\n]/)[0] || flat;
    var words = first.split(' ').slice(0, 8).join(' ');
    return words.slice(0, LIMITS.NAME_MAX).trim();
  }

  /* "remember that …" becomes an editable note, never a silent write. */
  function proposeMemory(input) {
    if (!ui) return false;
    var options = input && typeof input === 'object' ? input : {};
    var body = trim(options.text).slice(0, LIMITS.MEMORY_TEXT_MAX);
    open();
    startMemoryDraft('add', null);
    ui.memoryName.value = trim(options.name) || memoryNameFrom(body);
    ui.memoryText.value = body;
    setStatus(body ? 'Check the note, then save it.' : 'Write the note, then save it.');
    ui.memoryName.focus();
    return true;
  }

  function init(options) {
    if (ui) return true;
    var trigger = document.getElementById('canvas-library');
    if (!trigger) return false;
    var storage = options && options.storage ? options.storage : storageOf(options);
    var built = buildDialog();
    document.body.appendChild(built.dialog);
    ui = built;
    ui.trigger = trigger;
    ui.storage = storage;
    ui.fileSource = (options && (options.fileSource || options.localFile)) || null;
    ui.library = readLibrary(storage);

    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', 'canvas-library-dialog');
    trigger.addEventListener('click', function (event) {
      event.preventDefault();
      open();
    });
    ui.close.addEventListener('click', close);
    ui.cancel.addEventListener('click', cancelDraft);
    ui.save.addEventListener('click', saveConnector);
    ui.add.addEventListener('click', function () { startConnectorDraft('add', null); });
    ui.fetch.addEventListener('click', fetchDraft);
    ui.kindHttp.addEventListener('click', function () { selectKind('http'); });
    ui.kindFile.addEventListener('click', function () { selectKind('file'); });
    ui.filePick.addEventListener('click', function () { pickFile(); });
    ui.url.addEventListener('input', function () {
      if (ui.draft) ui.draft.sandboxChosen = isSandboxUrl(ui.url.value);
    });
    ui.collection.addEventListener('change', function () {
      if (!ui.draft || !ui.draft.snapshot) return;
      var collection = draftCollection();
      if (!collection) return;
      renderPreview(ui.draft.snapshot, collection);
      if (draftBlocked(collection)) return;
      planDraft(collection);
    });
    ui.memoryAdd.addEventListener('click', function () { startMemoryDraft('add', null); });
    ui.memorySave.addEventListener('click', saveMemory);
    ui.memoryCancel.addEventListener('click', cancelMemoryDraft);
    ui.dialog.addEventListener('close', function () {
      if (!ui.status.dataset.tone) setStatus('');
      if (ui.trigger && ui.trigger.focus) ui.trigger.focus();
    });
    if (root.addEventListener) root.addEventListener('hashchange', consumeHashConnect);
    consumeHashConnect();
    renderLists();
    summary();
    if (ui.library.recovered) setStatus(ui.library.recovered, 'warn');
    else if (ui.library.skipped) {
      setStatus(ui.library.skipped + ' saved ' + (ui.library.skipped === 1 ? 'entry' : 'entries') +
        ' could not be read back and ' + (ui.library.skipped === 1 ? 'was' : 'were') + ' left out.', 'warn');
    }
    return true;
  }

  /* The sandbox deep link only recovers a definition the operator already
     approved for this exact resource. Reconnecting restores the read session;
     it must not re-plan, edit or save their name, semantics and mapping. */
  function savedSandboxConnector() {
    if (!ui) return null;
    var target = sandboxUrl();
    if (!target) return null;
    return library().connectors.find(function (connector) {
      return connector.kind !== 'file' && connector.sandbox === true && connector.url === target;
    }) || null;
  }

  function openSandboxConnect() {
    if (!ui) return false;
    if (savedSandboxConnector()) {
      open();
      ui.draft = null;
      ui.memoryDraft = null;
      ui.draftForm.hidden = true;
      ui.memoryForm.hidden = true;
      clearPreview();
      setStatus('Your CRM sandbox source is saved. Run it again to read the latest deals.');
      return true;
    }
    return openBuild({ url: sandboxUrl(), task: SANDBOX_TASK });
  }

  /* The workspace may hand over /#connect-crm-sandbox. It is read once and
     removed from the address bar. Nothing is saved without the operator. */
  function consumeHashConnect() {
    var loc = pageLocation();
    if (!loc) return false;
    if (text(loc.hash) !== SANDBOX_HASH) return false;
    if (!sandboxUrl()) return false;
    try {
      if (root.history && typeof root.history.replaceState === 'function') {
        root.history.replaceState(null, '', loc.pathname + loc.search);
      } else {
        loc.hash = '';
      }
    } catch (error) { /* the builder still opens */ }
    openSandboxConnect();
    return true;
  }

  var api = {
    version: API_VERSION,
    LIMITS: LIMITS,
    init: init,
    prepare: prepare,
    readConnectorSnapshot: readConnectorSnapshot,
    rehearseConnectorMapping: rehearseConnectorMapping,
    saveConnectionMapping: saveConnectionMapping,
    listConnectionMappings: listConnectionMappings,
    open: open,
    openBuild: openBuild,
    proposeMemory: proposeMemory,
    close: close,
    summary: function () {
      if (!ui) return null;
      return summary();
    },
    core: {
      STORAGE_KEY: STORAGE_KEY,
      SNAPSHOT_KEY: SNAPSHOT_KEY,
      normalizeUrl: normalizeUrl,
      parseCsvRecords: parseCsvRecords,
      detectDelimiter: detectDelimiter,
      writeCsv: writeCsv,
      readSnapshot: readSnapshot,
      readJson: readJson,
      readJsonDocument: readJsonDocument,
      resolveCandidate: resolveCandidate,
      readCsv: readCsv,
      resolveCollection: resolveCollection,
      planRequest: planRequest,
      readPlan: readPlan,
      requestPlan: requestPlan,
      selectRelevant: selectRelevant,
      buildCatalog: buildCatalog,
      readConnector: readConnector,
      readMemory: readMemory,
      readLibrary: readLibrary,
      writeLibrary: writeLibrary,
      buildSource: buildSource,
      validateSaved: validateSaved,
      readFileRecord: readFileRecord,
      readFileSnapshot: readFileSnapshot,
      fileSourceOf: fileSourceOf,
      readProvenance: readProvenance,
      lineageFor: lineageFor,
      sandboxUrl: sandboxUrl,
      isSandboxUrl: isSandboxUrl,
      savedSandboxConnector: savedSandboxConnector,
      openSandboxConnect: openSandboxConnect,
      consumeHashConnect: consumeHashConnect,
      paginationOf: paginationOf,
      fetchText: fetchText,
      fetchSnapshot: fetchSnapshot,
      collectionRows: collectionRows,
      takeSnapshotId: takeSnapshotId,
      consumeOnce: consumeOnce,
      describeFailure: describeFailure,
      depsFor: depsFor
    }
  };

  root.CanvasLibrary = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
