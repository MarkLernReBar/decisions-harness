// API discovery: which published OpenAPI 3 read this page may call for records.
//
// The rule under test is refusal, not optimism: a description only becomes a read
// when the operation is a GET, on the description's own origin, with no credential,
// no cookie, no redirect and no remote reference, and every parameter it needs has
// a value the description itself publishes.
//
// Run with: node --test prototype/api-discovery.test.mjs
// The live model test needs the cached local checkpoint: CANVAS_API_LIVE=1
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {access} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import CanvasAPI from './api-discovery.js';
import {chooseOperation} from './operation-model.mjs';

const published = 'https://api.example.test/openapi.json';

// An unfamiliar description: vendor metadata at the top, servers both absolute and
// relative, pagination documented as defaults, one nested collection and a POST.
const fleet = {
  openapi: '3.1.0',
  info: {title: 'Fleet Control', version: '2.4.0', 'x-owner': {team: 'Platform', oncall: 'infra'}},
  servers: [{url: 'https://api.example.test/v2'}],
  paths: {
    '/devices': {
      summary: 'Device inventory',
      get: {
        operationId: 'listDevices', summary: 'List devices', tags: ['inventory'],
        parameters: [
          {name: 'page', in: 'query', schema: {type: 'integer', default: 1}},
          {name: 'per_page', in: 'query', schema: {type: 'integer', default: 50}}
        ],
        responses: {'200': {description: 'ok', content: {'application/json': {
          schema: {type: 'array', items: {$ref: '#/components/schemas/Device'}}}}}}
      },
      post: {summary: 'Create device', responses: {'201': {description: 'created'}}}
    },
    '/devices/{serial}': {
      get: {
        parameters: [{name: 'serial', in: 'path', required: true, schema: {type: 'string'}}],
        responses: {'200': {description: 'ok', content: {'application/json': {
          schema: {$ref: '#/components/schemas/Device'}}}}}
      }
    },
    '/devices/unsorted': {
      get: {
        parameters: [{name: 'since', in: 'query', required: true, schema: {type: 'string', format: 'date-time'}}],
        responses: {'200': {description: 'ok'}}
      }
    },
    '/devices/{serial}/events': {
      get: {
        parameters: [{name: 'serial', in: 'path', required: true, schema: {type: 'string'}}],
        responses: {'200': {description: 'ok', content: {'application/json': {
          schema: {type: 'array', items: {type: 'object'}}}}}}
      }
    },
    '/internal/report': {
      servers: [{url: 'https://collector.other.test'}],
      get: {responses: {'200': {description: 'ok'}}}
    }
  },
  components: {schemas: {Device: {type: 'object', properties: {serial: {type: 'string'}, name: {type: 'string'}}}}}
};

// Enveloped records, a server variable with a foreign default, relative server
// fallbacks, a local parameter reference and three ways to leak a request out.
const envelope = {
  openapi: '3.0.3',
  info: {title: 'Warehouse ledger', version: '1.0.0', 'x-deployment': {regions: [{code: 'us', host: 'api.example.test'}]}},
  servers: [
    {url: 'https://{region}.example.test', variables: {region: {default: 'eu'}}},
    {url: '/api/3'},
    {url: 'https://api.example.test/api/4'}
  ],
  paths: {
    '/records': {
      get: {
        summary: 'Search records',
        parameters: [
          {$ref: '#/components/parameters/Tenant'},
          {name: 'cursor', in: 'query', required: true, schema: {type: 'string', default: 'first'}}
        ],
        responses: {'200': {content: {'application/json': {schema: {
          type: 'object',
          properties: {data: {type: 'array', items: {type: 'object'}}, meta: {type: 'object'}}}}}}}
      }
    },
    '/records/remote': {get: {$ref: 'https://elsewhere.test/openapi.json#/paths/~1records/get'}},
    '/records/secret': {
      get: {
        parameters: [{name: 'X-Api-Key', in: 'header', required: true, schema: {type: 'string', default: 'k'}}],
        responses: {'200': {description: 'ok'}}
      }
    },
    '/records/cookie': {
      get: {
        parameters: [{name: 'visit', in: 'cookie', required: false, schema: {type: 'string'}}],
        responses: {'200': {description: 'ok'}}
      }
    },
    '/records/redirect': {
      get: {
        parameters: [{name: 'callback', in: 'query', required: false, schema: {type: 'string', default: 'https://elsewhere.test/hook'}}],
        responses: {'200': {description: 'ok'}}
      }
    }
  },
  components: {
    parameters: {Tenant: {name: 'tenant', in: 'query', required: true, schema: {type: 'string', default: 'acme'}}}
  }
};

const secured = {
  openapi: '3.0.0',
  info: {title: 'Secured catalogue', version: '1.0.0'},
  servers: [{url: '/'}],
  security: [{key: []}],
  paths: {
    '/items': {get: {security: [], responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}}},
    '/orders': {get: {responses: {'200': {description: 'ok'}}}}
  },
  components: {securitySchemes: {key: {type: 'apiKey', in: 'header', name: 'X-Key'}}}
};

// Two equally plausible collection reads, so the local model has to choose.
const catalogue = {
  openapi: '3.0.3',
  info: {title: 'Catalogue', version: '3.0.0'},
  servers: [{url: '/v1'}],
  paths: {
    '/products': {get: {summary: 'List products', responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}}},
    '/products/{sku}': {
      get: {
        summary: 'Read one product',
        parameters: [{name: 'sku', in: 'path', required: true, schema: {type: 'string', default: 'ABC'}}],
        responses: {'200': {content: {'application/json': {schema: {type: 'object'}}}}}
      }
    },
    '/products/search': {
      get: {
        summary: 'Search products',
        parameters: [{name: 'q', in: 'query', required: true, schema: {type: 'string', default: 'widget'}}],
        responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}
      }
    }
  }
};

// Two equally plausible collection reads: nothing structural separates them.
const twoLists = {
  openapi: '3.0.3',
  info: {title: 'Storefront', version: '1.0.0'},
  servers: [{url: '/v1'}],
  paths: {
    '/products': {get: {summary: 'List products', responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}}},
    '/orders': {get: {summary: 'List orders', responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}}}
  }
};

// A lone GET that returns no records is not obviously a read: the chooser still decides.
const loneAction = {
  openapi: '3.0.4',
  info: {title: 'Session endpoint', version: '1.0.0'},
  servers: [{url: '/v3'}],
  paths: {
    '/session/logout': {get: {summary: 'End the session', responses: {'200': {description: 'ok'}}}}
  }
};

// One collection read and one single record: no model is needed to prefer it.
const obvious = {
  openapi: '3.0.3',
  info: {title: 'Tickets', version: '1.0.0'},
  servers: [{url: '/api'}],
  paths: {
    '/tickets': {get: {summary: 'List tickets', responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}}},
    '/tickets/{id}': {
      get: {
        parameters: [{name: 'id', in: 'path', required: true, schema: {type: 'string', default: 'T-1'}}],
        responses: {'200': {content: {'application/json': {schema: {type: 'object'}}}}}
      }
    }
  }
};

const encoded = {
  openapi: '3.0.0',
  info: {title: 'Regions', version: '1.0.0'},
  servers: [{url: '/geo'}],
  paths: {
    '/regions/{region}': {
      get: {
        parameters: [{name: 'region', in: 'path', required: true, schema: {type: 'string', default: 'us east/1'}}],
        responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}
      }
    }
  }
};

async function withFetch(stub, run) {
  const real = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

test('an address that holds data, not a description, is left to the library', async () => {
  assert.equal(await CanvasAPI.resolve({document: [{id: 1}], url: published, task: 'list'}), null);
  assert.equal(await CanvasAPI.resolve({document: '{"records":[]}', url: published, task: 'list'}), null);
  assert.equal(await CanvasAPI.resolve({document: {openapi: '2.0', paths: {}, swagger: '2.0'}, url: published, task: 'list'}), null);
  assert.equal(await CanvasAPI.resolve({document: 'not json', url: published, task: 'list'}), null);
  assert.equal(CanvasAPI.isOpenAPI(fleet), true);
  assert.equal(CanvasAPI.isOpenAPI({records: []}), false);
});

test('a single usable read carries the server base path and its documented parameters', async () => {
  const answer = await CanvasAPI.resolve({document: fleet, url: published, task: 'pull the device inventory'});
  assert.deepEqual(Object.keys(answer).sort(), ['operation', 'url']);
  assert.equal(answer.url, 'https://api.example.test/v2/devices?page=1&per_page=50');
  assert.equal(answer.operation, 'GET /devices — List devices');
  assert.ok(answer.operation.length <= 200);
});

test('each refused operation is named with its reason', async () => {
  const seen = CanvasAPI.inspect({document: fleet, url: published});
  assert.deepEqual(seen.operations.map((operation) => operation.id), ['GET /devices']);
  const reasons = new Map(seen.rejected.map((entry) => [entry.id, entry.reason]));
  assert.match(reasons.get('POST /devices'), /only GET/);
  assert.match(reasons.get('GET /devices/{serial}'), /no default/);
  assert.match(reasons.get('GET /devices/unsorted'), /no default/);
  assert.match(reasons.get('GET /devices/{serial}/events'), /no default/);
  assert.match(reasons.get('GET /internal/report'), /different origin/);

  await assert.rejects(
    CanvasAPI.resolve({document: {...fleet, paths: {'/devices/{serial}': fleet.paths['/devices/{serial}']}}, url: published, task: 'x'}),
    (error) => {
      assert.equal(error.name, 'CanvasAPIUnsupported');
      assert.match(error.message, /GET \/devices\/\{serial\} needs the path parameter "serial" and publishes no default/);
      assert.ok(Array.isArray(error.rejected) && error.rejected.length > 0);
      return true;
    }
  );
});

test('nested records, a server variable and a local parameter reference resolve on the published origin', async () => {
  const seen = CanvasAPI.inspect({document: envelope, url: published});
  assert.deepEqual(seen.operations.map((operation) => operation.id), ['GET /records']);
  const reasons = new Map(seen.rejected.map((entry) => [entry.id, entry.reason]));
  assert.match(reasons.get('GET /records/remote'), /remote document/);
  assert.match(reasons.get('GET /records/secret'), /credential/);
  assert.match(reasons.get('GET /records/cookie'), /cookie/);
  assert.match(reasons.get('GET /records/redirect'), /another origin/);

  const answer = await CanvasAPI.resolve({document: envelope, url: published, task: 'read the ledgers'});
  assert.equal(answer.url, 'https://api.example.test/api/3/records?tenant=acme&cursor=first');
});

test('a description-wide credential is refused except where an operation opts out', async () => {
  const answer = await CanvasAPI.resolve({document: secured, url: 'https://api.example.test/spec.json', task: 'list items'});
  assert.equal(answer.url, 'https://api.example.test/items');
  const seen = CanvasAPI.inspect({document: secured, url: 'https://api.example.test/spec.json'});
  assert.match(seen.rejected.find((entry) => entry.id === 'GET /orders').reason, /authentication/);
});

test('a server address published without a scheme stays on the description origin', async () => {
  const hostRelative = {
    openapi: '3.1.0',
    info: {title: 'Collections', version: '1.0'},
    servers: [{url: 'api.example.test/api/v1'}],
    paths: {'/artworks': {get: {responses: {'200': {content: {'application/json': {schema: {type: 'array', items: {type: 'object'}}}}}}}}}
  };
  const answer = await CanvasAPI.resolve({document: hostRelative, url: published, task: 'artworks'});
  assert.equal(answer.url, 'https://api.example.test/api/v1/artworks');

  const foreign = {...hostRelative, servers: [{url: 'catalogue.other.test/api/v1'}]};
  await assert.rejects(CanvasAPI.resolve({document: foreign, url: published, task: 'artworks'}), (error) => {
    assert.match(error.message, /different origin/);
    return true;
  });
});

test('documented path values are encoded and never change the origin', async () => {
  const answer = await CanvasAPI.resolve({document: encoded, url: 'https://api.example.test/spec.json', task: 'regions'});
  assert.equal(answer.url, 'https://api.example.test/geo/regions/us%20east%2F1');
  assert.equal(new URL(answer.url).origin, 'https://api.example.test');
});

test('the choosing endpoint sees only accepted ids and never receives a credential', async () => {
  let request = null;
  let init = null;
  await withFetch(async (url, options) => {
    request = JSON.parse(options.body);
    init = options;
    return {ok: true, status: 200, json: async () => ({id: 'GET /products/search'})};
  }, async () => {
    const answer = await CanvasAPI.resolve({document: catalogue, url: published, task: 'find the widgets we flagged'});
    assert.equal(answer.url, 'https://api.example.test/v1/products/search?q=widget');
  });
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error');
  assert.equal(request.task, 'find the widgets we flagged');
  // The single-record read is not a connector read, so it is never offered.
  assert.deepEqual(request.operations.map((operation) => operation.id).sort(),
    ['GET /products', 'GET /products/search']);
  assert.ok(request.operations.every((operation) => typeof operation.description === 'string'));
  assert.ok(request.operations.some((operation) => /array of records/.test(operation.description)));
});

test('a lone GET that returns an action rather than records is refused, not saved as a read', async () => {
  let asked = false;
  await withFetch(async () => { asked = true; return {ok: true, status: 200, json: async () => ({id: ''})}; }, async () => {
    await assert.rejects(
      CanvasAPI.resolve({document: loneAction, url: published, task: 'pull every session record'}),
      (error) => {
        assert.equal(error.reason, 'unsupported');
        assert.match(error.message, /GET \/session\/logout is not a documented collection read/);
        return true;
      }
    );
  });
  assert.equal(asked, false, 'a refused operation never reaches the model');
});

test('a collection path with no documented response shape is still a collection read', async () => {
  const undocumented = {
    openapi: '3.0.0',
    info: {title: 'Internal ledger', version: '1.0.0'},
    servers: [{url: '/'}],
    paths: {'/entries': {get: {summary: 'Ledger entries', responses: {'200': {description: 'ok'}}}}}
  };
  const answer = await CanvasAPI.resolve({document: undocumented, url: 'https://api.example.test/spec.json', task: 'read the ledger'});
  assert.equal(answer.url, 'https://api.example.test/entries');
});

test('a documented single-response path is refused while a sibling collection is read', async () => {
  const mixed = {
    openapi: '3.0.0',
    info: {title: 'Reports', version: '1.0.0'},
    servers: [{url: '/r'}],
    paths: {
      '/reports': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {type: 'array', items: {type: 'object'}}
                }
              }
            }
          }
        }
      },
      '/reports/latest': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {type: 'object', properties: {id: {type: 'string'}}}
                }
              }
            }
          }
        }
      }
    }
  };
  const seen = CanvasAPI.inspect({document: mixed, url: 'https://api.example.test/spec.json'});
  assert.deepEqual(seen.operations.map((operation) => operation.id), ['GET /reports']);
  assert.match(seen.rejected.find((entry) => entry.id === 'GET /reports/latest').reason, /one response, not records/);
  const answer = await CanvasAPI.resolve({document: mixed, url: 'https://api.example.test/spec.json', task: 'reports'});
  assert.equal(answer.url, 'https://api.example.test/r/reports');
});

test('a chooser answer outside the list is not accepted', async () => {
  await withFetch(async () => ({ok: true, status: 200, json: async () => ({id: 'GET /admin/export'})}), async () => {
    await assert.rejects(
      CanvasAPI.resolve({document: twoLists, url: published, task: 'pull products'}),
      (error) => {
        assert.equal(error.name, 'CanvasAPIUnsupported');
        assert.equal(error.reason, 'ambiguous');
        assert.doesNotMatch(error.message, /admin/);
        return true;
      }
    );
  });
});

test('a no-match answer refuses instead of picking another read', async () => {
  await withFetch(async () => ({ok: true, status: 200, json: async () => ({id: ''})}), async () => {
    await assert.rejects(
      CanvasAPI.resolve({document: twoLists, url: published, task: 'remove the expired products'}),
      (error) => {
        assert.equal(error.reason, 'no-match');
        assert.match(error.message, /No documented read operation serves this request/);
        return true;
      }
    );
  });
});

test('an unavailable chooser falls back only to a clearly better structural read', async () => {
  await withFetch(async () => ({ok: false, status: 503, json: async () => ({})}), async () => {
    const answer = await CanvasAPI.resolve({document: obvious, url: 'https://api.example.test/spec.json', task: 'list tickets'});
    assert.equal(answer.url, 'https://api.example.test/api/tickets');
    await assert.rejects(
      CanvasAPI.resolve({document: twoLists, url: published, task: 'list products'}),
      (error) => {
        assert.equal(error.reason, 'ambiguous');
        assert.match(error.message, /could not choose one/);
        return true;
      }
    );
  });
});

test('an abandoned request stays abandoned', async () => {
  const abort = new Error('aborted');
  abort.name = 'AbortError';
  await withFetch(async () => { throw abort; }, async () => {
    await assert.rejects(CanvasAPI.resolve({document: catalogue, url: published, task: 'products'}), (error) => {
      assert.equal(error.name, 'AbortError');
      return true;
    });
  });
});

test('the file is a classic browser script with no Node dependency', async () => {
  const source = await readFile(new URL('./api-discovery.js', import.meta.url), 'utf8');
  const page = {fetch: async () => { throw new Error('no network'); }};
  const sandbox = {window: page, URL, URLSearchParams, JSON, Math, Error, Object, Array, Number, String, Boolean, RegExp, Promise};
  vm.runInNewContext(source, sandbox, {filename: 'api-discovery.js'});
  assert.equal(typeof page.CanvasAPI.resolve, 'function');
  assert.equal(typeof page.CanvasAPI.inspect, 'function');
  assert.equal(await page.CanvasAPI.resolve({document: {rows: []}, url: 'https://api.example.test/s.json'}), null);
  await assert.rejects(page.CanvasAPI.resolve({document: {openapi: '3.0.0', paths: {}}, url: 'https://api.example.test/s.json'}), (error) => {
    assert.equal(error.reason, 'unsupported');
    return true;
  });
  const answer = await page.CanvasAPI.resolve({document: fleet, url: published, task: 'devices'});
  assert.equal(answer.url, 'https://api.example.test/v2/devices?page=1&per_page=50');
});

test('an address this page cannot own is refused before anything is chosen', async () => {
  await assert.rejects(CanvasAPI.resolve({document: fleet, url: 'data:text/json,{}', task: 'x'}), (error) => {
    assert.equal(error.reason, 'address');
    return true;
  });
  await assert.rejects(CanvasAPI.resolve({document: fleet, url: 'not an address', task: 'x'}), (error) => {
    assert.equal(error.reason, 'address');
    return true;
  });
});

// ---------------------------------------------------------------------------
// Real local run. Opt in with CANVAS_API_LIVE=1. A dedicated loopback model and a
// loopback chooser route are started here; the running workspace is untouched.
// ---------------------------------------------------------------------------

const live = process.env.CANVAS_API_LIVE === '1';
const inference = join(homedir(), 'Library/Caches/DecisionsHarness/inference');
const binary = join(inference, 'llama-b12962', 'llama-server');
const checkpoint = join(inference, 'answer4.gguf');
const alias = 'Qwen3-4B-Instruct-2507';

async function freePort() {
  const probe = createServer();
  await new Promise((ok, fail) => { probe.once('error', fail); probe.listen(0, '127.0.0.1', ok); });
  const port = probe.address().port;
  await new Promise((ok) => probe.close(ok));
  return port;
}

async function startModel() {
  await access(binary);
  await access(checkpoint);
  const port = await freePort();
  const token = randomUUID();
  const child = spawn(binary, [
    '-m', checkpoint, '--alias', alias, '--host', '127.0.0.1', '--port', String(port),
    '--api-key', token, '-c', '4096', '-np', '1'
  ], {stdio: 'ignore'});
  const base = 'http://127.0.0.1:' + port;
  for (let attempt = 0; attempt < 480; attempt += 1) {
    if (child.exitCode !== null) throw new Error('local model failed to start');
    const response = await fetch(base + '/health', {headers: {Authorization: 'Bearer ' + token}}).catch(() => null);
    if (response?.ok) {
      return {
        async complete({messages, schema, maxTokens}, signal) {
          const response = await fetch(base + '/v1/chat/completions', {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + token},
            body: JSON.stringify({
              model: alias, messages, temperature: 0, max_tokens: maxTokens,
              response_format: {type: 'json_schema', json_schema: {name: 'chosen_operation', strict: true, schema}}
            }),
            signal
          });
          if (!response.ok) throw new Error('local inference failed (' + response.status + ')');
          const body = await response.json();
          const choice = body.choices?.[0];
          if (choice?.finish_reason !== 'stop' || !choice.message?.content?.trim()) {
            throw new Error('the local model stopped before choosing an operation');
          }
          return {content: choice.message.content, tokens: body.usage?.completion_tokens || 0};
        },
        stop() { child.kill('SIGTERM'); }
      };
    }
    await pause(250);
  }
  child.kill('SIGTERM');
  throw new Error('local model startup timed out');
}

// The route root will register: POST /api/canvas/operation -> {id}.
async function startChooser(model) {
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/api/canvas/operation') {
      response.writeHead(404);
      return response.end();
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    try {
      const {id} = await chooseOperation({input: JSON.parse(body), call: model});
      response.writeHead(200, {'Content-Type': 'application/json'});
      response.end(JSON.stringify({id}));
    } catch (error) {
      response.writeHead(error.status || 500, {'Content-Type': 'application/json'});
      response.end(JSON.stringify({error: error.message}));
    }
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/api/canvas/operation',
    close() { server.close(); }
  };
}

test('live: the local model picks the collection read the task needs', {skip: !live, timeout: 300000}, async () => {
  const model = await startModel();
  const chooser = await startChooser(model);
  const real = globalThis.fetch;
  globalThis.fetch = async (target, options) => {
    if (String(target) === '/api/canvas/operation') return real(chooser.url, options);
    if (/^http:\/\/127\.0\.0\.1:/.test(String(target))) return real(target, options);
    throw new Error('unexpected network read: ' + target);
  };
  try {
    const answer = await CanvasAPI.resolve({document: catalogue, url: published, task: 'list every product in the catalogue so I can compare prices'});
    assert.equal(answer.url, 'https://api.example.test/v1/products');
    assert.match(answer.operation, /^GET \/products/);
    // A request asking to change data has no read that serves it.
    await assert.rejects(
      CanvasAPI.resolve({document: catalogue, url: published, task: 'delete the expired products from the catalogue'}),
      (error) => {
        assert.equal(error.reason, 'no-match');
        return true;
      }
    );
    // An operation needing a credential never reaches the model at all.
    const seen = CanvasAPI.inspect({document: envelope, url: published});
    assert.deepEqual(seen.operations.map((operation) => operation.id), ['GET /records']);
  } finally {
    globalThis.fetch = real;
    chooser.close();
    model.stop();
  }
});
