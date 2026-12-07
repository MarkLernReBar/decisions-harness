/* Canvas file source — a saved connection backed by one local export file.
 *
 * An operator whose only copy of a report is a CSV or JSON file on their own
 * disk can save it as a source. The browser's file handle is kept in
 * IndexedDB for this origin; the saved source records only an opaque id, never
 * a path. Every run calls handle.getFile() and reads the bytes again, so a
 * changed export shows its new rows with no re-choosing, and nothing is cached
 * between runs.
 *
 * This module owns the handle and the read. It does not parse records, map
 * fields, store snapshots, or talk to any network: the library does all of that
 * with the {text, contentType} it gets back from read().
 *
 * Loaded as a classic script; exposes window.CanvasLocalFile (CanvasFileSource
 * is the same object). No dependencies, no credentials, no writes.
 */
(function (root) {
  'use strict';

  var VERSION = '1.0.0';
  var DB_NAME = 'canvas-file-source';
  var DB_VERSION = 1;
  var STORE = 'handles';

  var LIMITS = Object.freeze({
    /* Matches canvas-library's own read ceiling, so a file that passes here is
       not refused there. */
    MAX_BYTES: 2 * 1024 * 1024,
    /* Opaque, nonsecret, and safe as a saved-library locator. The shape matches
       canvas-library's own loader exactly, so a record that saves there is never
       refused here for looking different. pick() emits 20 hex; the wider range
       only tolerates an older or hand-edited id. */
    ID_PATTERN: /^fsrc-[a-f0-9]{8,40}$/,
    NAME_MAX: 120
  });

  var ACTIONS = {
    needsPermission: 'Reopen permission',
    missing: 'Choose the file again',
    unreadable: 'Try again'
  };

  var PICKER_TYPES = [{
    description: 'CSV or JSON export',
    accept: {
      'text/csv': ['.csv', '.tsv'],
      'application/json': ['.json']
    }
  }];

  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  function nowIso() {
    return new Date().toISOString();
  }

  /* A file name is a basename shown to the operator. It is never a path, and a
     name that somehow carries one is reduced to its last segment. */
  function safeName(value) {
    var name = text(value).replace(/\\/g, '/');
    var cut = name.lastIndexOf('/');
    if (cut !== -1) name = name.slice(cut + 1);
    return name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, LIMITS.NAME_MAX);
  }

  function newId(env) {
    var bytes = new Uint8Array(10);
    var crypto = env && env.crypto ? env.crypto : root.crypto;
    if (crypto && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes);
    } else {
      for (var i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    var hex = '';
    for (var j = 0; j < bytes.length; j += 1) hex += ('0' + bytes[j].toString(16)).slice(-2);
    return 'fsrc-' + hex;
  }

  function error(code, message, action) {
    var failure = new Error(message);
    failure.name = 'CanvasFileSourceError';
    failure.code = code;
    failure.action = action || '';
    return failure;
  }

  function isAbort(candidate) {
    return Boolean(candidate) && (candidate.name === 'AbortError' || candidate.code === 20 || candidate.code === 'aborted');
  }

  function abortIf(signal) {
    if (signal && signal.aborted) throw error('aborted', 'Stopped.', '');
  }

  /* Chrome reports a missing file as NotFoundError and a lost grant as
     NotAllowedError; anything else is a real read failure. None of these may
     become an empty source. */
  function fromFileError(candidate, name) {
    if (isAbort(candidate)) return error('aborted', 'Stopped.', '');
    var kind = candidate && candidate.name;
    if (kind === 'NotFoundError') {
      return error('missing', 'The file "' + name + '" is no longer where it was — it may have been moved, renamed or deleted. ' + ACTIONS.missing + ' to point this source at the export.', ACTIONS.missing);
    }
    if (kind === 'NotAllowedError' || kind === 'SecurityError') {
      return error('needs-permission', 'The browser needs permission again to read "' + name + '". Choose ' + ACTIONS.needsPermission + ' and allow access; the source stays saved.', ACTIONS.needsPermission);
    }
    var detail = text(candidate && candidate.message) || 'the browser refused the read';
    return error('unreadable', 'The file "' + name + '" could not be read this time: ' + detail + '. The saved source was kept — try again, or choose the file again if it moved.', ACTIONS.unreadable);
  }

  /* ------------------------------------------------------------------ deps */

  function envOf(deps) {
    var given = deps && typeof deps === 'object' ? deps : {};
    return {
      indexedDB: given.indexedDB !== undefined ? given.indexedDB : (root.indexedDB || null),
      picker: given.picker !== undefined ? given.picker : (typeof root.showOpenFilePicker === 'function' ? root.showOpenFilePicker.bind(root) : null),
      crypto: given.crypto || null,
      now: typeof given.now === 'function' ? given.now : nowIso
    };
  }

  function supported(deps) {
    var env = envOf(deps);
    return typeof env.picker === 'function' && Boolean(env.indexedDB) && typeof env.indexedDB.open === 'function';
  }

  /* -------------------------------------------------------------- storage */

  var dbPromise = null;
  var dbFor = null;

  function openDb(env) {
    if (dbPromise && dbFor === env.indexedDB) return dbPromise;
    dbFor = env.indexedDB;
    dbPromise = new Promise(function (resolve, reject) {
      var request;
      try {
        request = env.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (candidate) {
        reject(error('unreadable', 'This browser refused to open the place saved file handles live. Sources cannot be reopened here.', ''));
        return;
      }
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () {
        reject(error('unreadable', 'This browser refused to open the place saved file handles live. Sources cannot be reopened here.', ''));
      };
    });
    dbPromise.catch(function () { dbPromise = null; dbFor = null; });
    return dbPromise;
  }

  function asPromise(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('the browser refused the request')); };
    });
  }

  /* One transaction per call: a read never writes, so a run can never leave a
     second copy of the file behind. */
  async function withStore(env, mode, run) {
    var db = await openDb(env);
    var tx = db.transaction(STORE, mode);
    var store = tx.objectStore(STORE);
    var result = await run(store);
    if (mode !== 'readonly') {
      await new Promise(function (resolve, reject) {
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error || new Error('the browser refused the write')); };
        tx.onabort = function () { reject(tx.error || new Error('the write was abandoned')); };
      });
    }
    return result;
  }

  function getRecord(env, id) {
    return withStore(env, 'readonly', function (store) { return asPromise(store.get(id)); });
  }

  function allRecords(env) {
    return withStore(env, 'readonly', function (store) { return asPromise(store.getAll()); });
  }

  /* -------------------------------------------------------------- handles */

  async function permissionOf(handle) {
    if (!handle || typeof handle.queryPermission !== 'function') return 'prompt';
    try {
      /* An empty descriptor is required by Chrome here. */
      return await handle.queryPermission({ mode: 'read' });
    } catch (candidate) {
      return 'prompt';
    }
  }

  function requireId(id) {
    var value = text(id);
    if (!LIMITS.ID_PATTERN.test(value)) {
      throw error('missing', 'That saved file source is not one this page can reopen. ' + ACTIONS.missing + ' in Sources and memory.', ACTIONS.missing);
    }
    return value;
  }

  async function recordFor(env, id) {
    var record = await getRecord(env, id);
    if (!record || !record.handle) {
      throw error('missing', 'This saved file source no longer has a file handle in this browser — it was removed, or this browser cleared its site data. ' + ACTIONS.missing + ' in Sources and memory.', ACTIONS.missing);
    }
    return record;
  }

  /* The picker must run from a click. A cancelled picker is a normal "no", not
     a failure: nothing is stored and null comes back. */
  async function pick(options, deps) {
    var env = envOf(deps);
    if (!supported(env)) {
      throw error('unsupported', 'This browser cannot reopen a file on its own. Use Attach to add a one-time copy of the export — it will not refresh when the file changes.', '');
    }
    var opts = options && typeof options === 'object' ? options : {};
    var chosen;
    try {
      chosen = await env.picker({
        multiple: false,
        excludeAcceptAllOption: false,
        types: Array.isArray(opts.types) && opts.types.length ? opts.types : PICKER_TYPES
      });
    } catch (candidate) {
      if (candidate && (candidate.name === 'AbortError' || isAbort(candidate))) return null;
      if (candidate && (candidate.name === 'SecurityError' || candidate.name === 'NotAllowedError')) {
        throw error('needs-permission', 'Choosing a file must start from a click on the button. ' + ACTIONS.needsPermission + ' from the file source in Sources and memory.', ACTIONS.needsPermission);
      }
      throw error('unreadable', 'The file could not be chosen: ' + (text(candidate && candidate.message) || 'the browser refused the picker') + '. Nothing was saved.', '');
    }
    var handle = Array.isArray(chosen) ? chosen[0] : chosen;
    if (!handle || typeof handle.getFile !== 'function') return null;
    var permission = await permissionOf(handle);
    if (permission !== 'granted') {
      throw error('needs-permission', 'The browser did not grant read access to that file. ' + ACTIONS.needsPermission + ' and allow access when asked.', ACTIONS.needsPermission);
    }
    var id = newId(env);
    var name = safeName(handle.name);
    await withStore(env, 'readwrite', function (store) {
      return asPromise(store.put({ id: id, handle: handle, name: name, chosenAt: env.now() }));
    });
    var size = 0;
    var lastModified = 0;
    try {
      var file = await handle.getFile();
      size = file.size;
      lastModified = file.lastModified;
    } catch (candidate) { /* metadata only: a stat failure is not a save failure */ }
    /* `id` is the locator. `locator` repeats it so a caller that names the
       field either way cannot end up storing undefined. */
    return { id: id, locator: id, name: name, size: size, lastModified: lastModified };
  }

  /* Every read is the file now: fresh bytes, no cache, nothing written. */
  async function read(id, options, deps) {
    var env = envOf(deps);
    var opts = options && typeof options === 'object' ? options : {};
    var key = requireId(id);
    abortIf(opts.signal);
    var record = await recordFor(env, key);
    var name = safeName(record.name) || 'the saved file';
    var permission = await permissionOf(record.handle);
    if (permission !== 'granted') {
      throw error('needs-permission', 'The browser needs permission again to read "' + name + '". Choose ' + ACTIONS.needsPermission + ' and allow access; the source stays saved.', ACTIONS.needsPermission);
    }
    abortIf(opts.signal);
    var file;
    try {
      file = await record.handle.getFile();
    } catch (candidate) {
      throw fromFileError(candidate, name);
    }
    if (!file || typeof file.size !== 'number') {
      throw error('unreadable', 'The file "' + name + '" could not be read this time. The saved source was kept — ' + ACTIONS.unreadable.toLowerCase() + '.', ACTIONS.unreadable);
    }
    if (file.size > LIMITS.MAX_BYTES) {
      throw error('size', 'The file "' + name + '" is ' + Math.round(file.size / 1024) + ' KB; this page reads at most ' + Math.round(LIMITS.MAX_BYTES / 1024) + ' KB. Point the source at a filtered export, or split it.', '');
    }
    var body;
    try {
      body = await file.text();
    } catch (candidate) {
      throw fromFileError(candidate, name);
    }
    abortIf(opts.signal);
    return {
      text: text(body),
      name: name,
      size: file.size,
      lastModified: file.lastModified,
      contentType: contentTypeOf(name, file.type)
    };
  }

  function contentTypeOf(name, declared) {
    var type = text(declared);
    if (type && type.indexOf('/') !== -1) return type;
    var lower = name.toLowerCase();
    if (/\.json$/.test(lower)) return 'application/json';
    if (/\.(csv|tsv)$/.test(lower)) return 'text/csv';
    if (/\.(txt|md)$/.test(lower)) return 'text/plain';
    return '';
  }

  async function permissionState(id, deps) {
    var env = envOf(deps);
    var value = text(id);
    if (!LIMITS.ID_PATTERN.test(value)) return 'missing';
    var record = await getRecord(env, value);
    if (!record || !record.handle) return 'missing';
    return permissionOf(record.handle);
  }

  /* Chrome will not show the permission prompt outside a user gesture, so this
     is only ever called from the operator's click. */
  async function regrant(id, deps) {
    var env = envOf(deps);
    var key = requireId(id);
    var record = await recordFor(env, key);
    var name = safeName(record.name) || 'the saved file';
    if (typeof record.handle.requestPermission !== 'function') {
      throw error('needs-permission', 'This browser cannot ask for file access again in place. ' + ACTIONS.missing + ' in Sources and memory to reopen the export.', ACTIONS.missing);
    }
    var state;
    try {
      state = await record.handle.requestPermission({ mode: 'read' });
    } catch (candidate) {
      if (isAbort(candidate)) throw error('aborted', 'Stopped.', '');
      throw error('needs-permission', 'The browser did not grant access to "' + name + '". Choose ' + ACTIONS.needsPermission + ' from a click on the button and allow access.', ACTIONS.needsPermission);
    }
    if (state !== 'granted') {
      throw error('needs-permission', 'Access to "' + name + '" was declined, so the source cannot be read. Choose ' + ACTIONS.needsPermission + ' and allow access, or remove the source.', ACTIONS.needsPermission);
    }
    return { permission: 'granted' };
  }

  /* Removal revokes the local reference: after this resolves true, read() on
     the id fails, and no handle is left in this browser. */
  async function forget(id, deps) {
    var env = envOf(deps);
    var value = text(id);
    if (!LIMITS.ID_PATTERN.test(value)) return false;
    try {
      await withStore(env, 'readwrite', function (store) { return asPromise(store.delete(value)); });
      return true;
    } catch (candidate) {
      return false;
    }
  }

  async function list(deps) {
    var env = envOf(deps);
    var records = (await allRecords(env)) || [];
    var out = [];
    for (var i = 0; i < records.length; i += 1) {
      var record = records[i];
      if (!record || !record.handle) continue;
      out.push({
        id: record.id,
        name: safeName(record.name),
        chosenAt: text(record.chosenAt),
        permission: await permissionOf(record.handle)
      });
    }
    return out;
  }

  var api = {
    version: VERSION,
    LIMITS: LIMITS,
    supported: supported,
    pick: pick,
    read: read,
    regrant: regrant,
    permissionState: permissionState,
    forget: forget,
    list: list,
    core: {
      DB_NAME: DB_NAME,
      STORE: STORE,
      safeName: safeName,
      contentTypeOf: contentTypeOf,
      newId: newId,
      envOf: envOf
    }
  };

  root.CanvasLocalFile = api;
  root.CanvasFileSource = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
