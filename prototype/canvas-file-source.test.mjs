// Canvas file source — focused tests. Run: node --test prototype/canvas-file-source.test.mjs
//
// Synthetic fixture values only. The browser's IndexedDB, file picker and file
// handle are replaced with small fakes that follow the same contracts, so the
// real storage and read paths in canvas-file-source.js are exercised. Nothing
// here simulates a model: this module has no model path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('./canvas-file-source.js', import.meta.url), 'utf8');
const realm = { crypto: globalThis.crypto };
const moduleShim = { exports: {} };
const factory = new Function('window', 'module', 'crypto', source + '\nreturn module.exports;');
const FileSource = factory(realm, moduleShim, globalThis.crypto);

/* ----------------------------------------------------------------- fakes */

function fakeStore() {
  const stores = new Map();
  function makeTx(names, mode) {
    let pending = 0;
    let done = false;
    const tx = {
      mode,
      objectStore(name) {
        const data = stores.get(name);
        if (!data) throw new Error('no such store ' + name);
        function op(fn) {
          const request = {};
          pending += 1;
          setTimeout(() => {
            pending -= 1;
            try {
              request.result = fn();
              if (request.onsuccess) request.onsuccess();
            } catch (candidate) {
              request.error = candidate;
              if (request.onerror) request.onerror();
            }
            if (pending === 0 && !done) {
              done = true;
              setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
            }
          }, 0);
          return request;
        }
        return {
          get: key => op(() => (data.has(key) ? data.get(key) : undefined)),
          put: record => op(() => { data.set(record.id, record); return record.id; }),
          delete: key => op(() => { data.delete(key); return undefined; }),
          getAll: () => op(() => Array.from(data.values()))
        };
      }
    };
    return tx;
  }
  return {
    stores,
    open(name, version) {
      const request = { result: undefined };
      request.result = {
        objectStoreNames: { contains: storeName => stores.has(storeName) },
        createObjectStore(storeName) { if (!stores.has(storeName)) stores.set(storeName, new Map()); },
        transaction: makeTx
      };
      setTimeout(() => {
        if (request.onupgradeneeded) request.onupgradeneeded();
        if (request.result.objectStoreNames.contains('handles') === false) request.result.createObjectStore('handles');
        if (request.onsuccess) request.onsuccess();
      }, 0);
      return request;
    },
    dump(storeName = 'handles') {
      const data = stores.get(storeName);
      return data ? Object.fromEntries(data) : {};
    }
  };
}

function fakeFileHandle(name, content, options = {}) {
  const handle = {
    name,
    /* getFile() is a stat; text() is the only call that reads bytes. */
    readCount: 0,
    byteReads: 0,
    permission: options.permission || 'granted',
    requestResult: options.requestResult,
    content,
    lastModified: options.lastModified || 1700000000000,
    mimeType: options.mimeType || '',
    failure: options.failure || null,
    async queryPermission() { return handle.permission; },
    async requestPermission() {
      handle.permission = handle.requestResult || 'granted';
      return handle.permission;
    },
    async getFile() {
      handle.readCount += 1;
      if (handle.failure) throw handle.failure;
      const body = handle.content;
      return {
        name: handle.name,
        size: body.length,
        lastModified: handle.lastModified,
        type: handle.mimeType,
        text: async () => { handle.byteReads += 1; return body; }
      };
    }
  };
  return handle;
}

function pickerReturning(handle) {
  const calls = [];
  const picker = async options => { calls.push(options); return handle ? [handle] : []; };
  picker.calls = calls;
  return picker;
}

/* -------------------------------------------------------------- fixtures */

const OPEN_ROWS = 'id,account,stage\nD-1,Northwind Logistics,Negotiation\nD-2,Cobalt Health,Renewal\n';
const CHANGED_ROWS = 'id,account,stage\nD-1,Northwind Logistics,Renewal\nD-2,Cobalt Health,Renewal\nD-3,Harborline Foods,Discovery\n';

/* ---------------------------------------------------------------- tests */

test('an unsupported browser refuses to save, and names the one-time attach instead', async () => {
  assert.equal(FileSource.supported({ indexedDB: null, picker: null }), false);
  await assert.rejects(
    () => FileSource.pick({}, { indexedDB: null, picker: null }),
    failure => {
      assert.equal(failure.name, 'CanvasFileSourceError');
      assert.equal(failure.code, 'unsupported');
      assert.match(failure.message, /Attach/);
      assert.match(failure.message, /will not refresh/);
      return true;
    }
  );
});

test('supported needs both a picker and a handle store', () => {
  assert.equal(FileSource.supported({ indexedDB: fakeStore(), picker: null }), false);
  assert.equal(FileSource.supported({ indexedDB: null, picker: pickerReturning(null) }), false);
  assert.equal(FileSource.supported({ indexedDB: fakeStore(), picker: pickerReturning(null) }), true);
});

test('picking stores the handle under an opaque id and returns no path', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS);
  const picker = pickerReturning(handle);
  const saved = await FileSource.pick({ purpose: 'open deals' }, { indexedDB: db, picker });

  assert.equal(saved.name, 'open-deals.csv');
  assert.equal(saved.size, OPEN_ROWS.length);
  assert.match(saved.id, /^fsrc-[a-f0-9]{20}$/);
  assert.equal(saved.locator, saved.id, 'the locator and the id are the same opaque value');
  for (const value of [saved.id, saved.name]) {
    assert.doesNotMatch(String(value), /\//);
  }
  assert.equal(picker.calls.length, 1);
  assert.equal(picker.calls[0].multiple, false);

  const records = db.dump();
  assert.deepEqual(Object.keys(records), [saved.id]);
  assert.equal(records[saved.id].handle, handle);
  assert.equal(records[saved.id].name, 'open-deals.csv');
});

test('a cancelled picker saves nothing and is not an error', async () => {
  const db = fakeStore();
  const picker = async () => { throw Object.assign(new Error('cancelled'), { name: 'AbortError' }); };
  assert.equal(await FileSource.pick({}, { indexedDB: db, picker }), null);
  assert.deepEqual(db.dump() === undefined ? {} : db.dump(), {});
});

test('every run reads the file again, so changed rows appear with no re-choosing', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS);
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });

  const first = await FileSource.read(saved.id, {}, { indexedDB: db });
  assert.equal(first.text, OPEN_ROWS);
  assert.equal(first.contentType, 'text/csv');
  assert.equal(first.name, 'open-deals.csv');

  /* The operator edits the export on disk between runs. */
  handle.content = CHANGED_ROWS;
  handle.lastModified += 60000;
  const second = await FileSource.read(saved.id, {}, { indexedDB: db });
  assert.equal(second.text, CHANGED_ROWS);
  assert.notEqual(second.text, first.text);
  assert.equal(second.lastModified, first.lastModified + 60000);
  assert.equal(handle.byteReads, 2, 'the bytes are read again on every run');
});

test('a read stores nothing, so no second copy of the file is left behind', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.json', '[{"id":"D-1"},{"id":"D-2"}]', { mimeType: 'application/json' });
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });
  const before = JSON.parse(JSON.stringify({ keys: Object.keys(db.dump()), chosenAt: db.dump()[saved.id].chosenAt }));

  const read = await FileSource.read(saved.id, {}, { indexedDB: db });
  assert.equal(read.contentType, 'application/json');
  assert.equal(JSON.parse(read.text).length, 2);

  const after = JSON.parse(JSON.stringify({ keys: Object.keys(db.dump()), chosenAt: db.dump()[saved.id].chosenAt }));
  assert.deepEqual(after, before);
  assert.equal(db.dump()[saved.id].handle, handle);
});

test('lost permission is reported actionably, and regrant restores the same source', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS, { permission: 'granted' });
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });

  /* The browser drops the grant (restart, site data change). */
  handle.permission = 'prompt';
  await assert.rejects(
    () => FileSource.read(saved.id, {}, { indexedDB: db }),
    failure => {
      assert.equal(failure.code, 'needs-permission');
      assert.equal(failure.action, 'Reopen permission');
      assert.match(failure.message, /open-deals\.csv/);
      assert.match(failure.message, /Reopen permission/);
      return true;
    }
  );
  assert.equal(await FileSource.permissionState(saved.id, { indexedDB: db }), 'prompt');

  const granted = await FileSource.regrant(saved.id, { indexedDB: db });
  assert.deepEqual(granted, { permission: 'granted' });
  const read = await FileSource.read(saved.id, {}, { indexedDB: db });
  assert.equal(read.text, OPEN_ROWS);
});

test('a declined regrant says so and keeps the source', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS);
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });

  /* The grant lapses, and this time the operator declines the prompt. */
  handle.permission = 'prompt';
  handle.requestResult = 'prompt';
  await assert.rejects(() => FileSource.regrant(saved.id, { indexedDB: db }), failure => {
    assert.equal(failure.code, 'needs-permission');
    assert.match(failure.message, /declined/);
    assert.match(failure.message, /remove the source/);
    return true;
  });
  assert.deepEqual(Object.keys(db.dump()), [saved.id], 'the source is kept');
  assert.equal(handle.byteReads, 0);
});

test('removal revokes the reference: reads stop and nothing is left stored', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS);
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });
  assert.equal(handle.byteReads, 0);

  assert.equal(await FileSource.forget(saved.id, { indexedDB: db }), true);
  assert.deepEqual(db.dump(), {});
  assert.equal(await FileSource.permissionState(saved.id, { indexedDB: db }), 'missing');
  await assert.rejects(() => FileSource.read(saved.id, {}, { indexedDB: db }), failure => {
    assert.equal(failure.code, 'missing');
    assert.match(failure.message, /no longer has a file handle/);
    return true;
  });
  assert.equal(handle.byteReads, 0, 'a removed source never reads the file again');
  assert.equal(await FileSource.forget('not-an-id', { indexedDB: db }), false);
});

test('a moved or deleted file is reported as missing, not as an empty source', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS, {
    failure: Object.assign(new Error('gone'), { name: 'NotFoundError' })
  });
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });
  await assert.rejects(() => FileSource.read(saved.id, {}, { indexedDB: db }), failure => {
    assert.equal(failure.code, 'missing');
    assert.equal(failure.action, 'Choose the file again');
    return true;
  });
});

test('an unreadable file keeps its reason and never becomes empty text', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS, {
    failure: Object.assign(new Error('the disk went away'), { name: 'InvalidStateError' })
  });
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });
  await assert.rejects(() => FileSource.read(saved.id, {}, { indexedDB: db }), failure => {
    assert.equal(failure.code, 'unreadable');
    assert.match(failure.message, /the disk went away/);
    return true;
  });
});

test('the size ceiling is refused before any bytes are read into a source', async () => {
  const db = fakeStore();
  const big = 'x'.repeat(64);
  const handle = fakeFileHandle('huge.csv', big);
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });
  Object.defineProperty(handle, 'getFile', {
    value: async () => ({ size: FileSource.LIMITS.MAX_BYTES + 1, lastModified: 1, type: 'text/csv', text: async () => big })
  });
  await assert.rejects(() => FileSource.read(saved.id, {}, { indexedDB: db }), failure => {
    assert.equal(failure.code, 'size');
    assert.match(failure.message, /at most/);
    return true;
  });
});

test('an aborted run stops before reading the file', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS);
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });
  const statsAfterPick = handle.readCount;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => FileSource.read(saved.id, { signal: controller.signal }, { indexedDB: db }), failure => {
    assert.equal(failure.code, 'aborted');
    return true;
  });
  assert.equal(handle.byteReads, 0);
  assert.equal(handle.readCount, statsAfterPick, 'not even the stat runs when the run is stopped first');
});

test('content type comes from the file, then the extension', async () => {
  const db = fakeStore();
  const declared = fakeFileHandle('export.json', '[]', { mimeType: 'application/json' });
  const byExtension = fakeFileHandle('export.json', '[]');
  const csv = fakeFileHandle('export.csv', 'a,b\n1,2\n');

  const a = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(declared) });
  const b = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(byExtension) });
  const c = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(csv) });

  assert.equal((await FileSource.read(a.id, {}, { indexedDB: db })).contentType, 'application/json');
  assert.equal((await FileSource.read(b.id, {}, { indexedDB: db })).contentType, 'application/json');
  assert.equal((await FileSource.read(c.id, {}, { indexedDB: db })).contentType, 'text/csv');
  assert.equal(FileSource.core.contentTypeOf('EXPORT.JSON', ''), 'application/json');
  assert.equal(FileSource.core.contentTypeOf('notes', ''), '');
});

test('a stored name is a basename, never a path', () => {
  assert.equal(FileSource.core.safeName('/Users/operator/exports/open-deals.csv'), 'open-deals.csv');
  assert.equal(FileSource.core.safeName('C:\\Exports\\open-deals.csv'), 'open-deals.csv');
  assert.equal(FileSource.core.safeName('open-deals.csv'), 'open-deals.csv');
});

/* Defence in depth, not the operator path: canvas-library rejects a malformed
   locator at load and reports it as a damaged definition, so this only runs if a
   caller constructs the id itself. The guard is here because read() must never
   turn an arbitrary string into a storage key. */
test('an unknown locator is refused without touching the store', async () => {
  const db = fakeStore();
  await assert.rejects(() => FileSource.read('../../Users/operator/open-deals.csv', {}, { indexedDB: db }), failure => {
    assert.equal(failure.code, 'missing');
    return true;
  });
  assert.deepEqual(db.dump(), {});
});

test('the accepted locator shape is the library\'s, so no saved record is refused here', () => {
  const pattern = FileSource.LIMITS.ID_PATTERN;
  /* canvas-library's readConnector accepts 8 to 40 hex; anything it lets through
     must not be refused by this module for shape alone. */
  for (const id of ['fsrc-01234567', 'fsrc-0123456789abcdef0123', 'fsrc-' + 'a'.repeat(40)]) {
    assert.match(id, pattern);
    assert.match(id, /^fsrc-[a-f0-9]{8,40}$/, 'the two patterns agree');
  }
  assert.doesNotMatch('fsrc-0123', pattern);
  assert.doesNotMatch('fsrc-' + 'a'.repeat(41), pattern);
  assert.doesNotMatch('fsrc-' + 'g'.repeat(20), pattern);
  assert.doesNotMatch('../../x', pattern);
});

test('listing reports saved handles and their permission without reading bytes', async () => {
  const db = fakeStore();
  const handle = fakeFileHandle('open-deals.csv', OPEN_ROWS);
  const saved = await FileSource.pick({}, { indexedDB: db, picker: pickerReturning(handle) });
  const list = await FileSource.list({ indexedDB: db });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, saved.id);
  assert.equal(list[0].name, 'open-deals.csv');
  assert.equal(list[0].permission, 'granted');
  assert.equal(handle.byteReads, 0);
});

test('the module never reaches for localStorage', () => {
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
  assert.doesNotMatch(source, /fetch\(|XMLHttpRequest|sendBeacon/, 'no network path at all');
});
