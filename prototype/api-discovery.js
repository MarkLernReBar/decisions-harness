/* API discovery — read the records a published OpenAPI 3 description offers.
 *
 * The library fetches an address the operator typed. When that address holds an
 * API description instead of data, this module reads the description and names
 * one GET it can call anonymously, on the same origin, with no credential, no
 * redirect and no remote reference. Everything else is refused with a reason.
 *
 * Loaded as a classic script before canvas-library.js; exposes window.CanvasAPI.
 * It never calls the network except for the local chooser endpoint, and it never
 * writes anything.
 */
(function (root) {
  'use strict';

  /* The local service route that picks between several documented operations.
     The browser sends only the operator's task and the operations this page has
     already accepted; the model can name an id it was given, never a new one. */
  var OPERATION_ENDPOINT = '/api/canvas/operation';
  var FALLBACK_TASK = 'Read the records this API publishes for an operator.';

  var LIMITS = {
    task: 500,
    operations: 40,
    description: 200,
    label: 200,
    refDepth: 6,
    shapeDepth: 3
  };

  /* A parameter or server that carries a credential is never sent from this page,
     even when the description publishes a value for it. */
  var HOSTNAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(\/|$)/i;

  var CREDENTIAL = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey|api_key|access-token|access_token|refresh-token|id-token|token|bearer|session|session-id|sessionid|secret|client-secret|client_secret|password|x-auth-token|x-csrf-token|x-amz-security-token)$/i;

  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  function trim(value) {
    return text(value).trim();
  }

  function plainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
  }

  function unsupported(reason, message, rejected) {
    var error = new Error(message);
    error.name = 'CanvasAPIUnsupported';
    error.reason = reason;
    error.rejected = rejected || [];
    return error;
  }

  function isAbort(error) {
    return !!error && (error.name === 'AbortError' || error.code === 20);
  }

  /* ------------------------------------------------------------------ reading */

  function parseDocument(document) {
    if (typeof document === 'string') {
      var source = document.trim();
      if (!source) return null;
      try {
        return JSON.parse(source);
      } catch (error) {
        return null;
      }
    }
    return document;
  }

  function isOpenAPI(document) {
    var spec = parseDocument(document);
    return plainObject(spec) && /^3\./.test(trim(spec.openapi)) && plainObject(spec.paths);
  }

  /* A $ref is followed only when it stays inside this document. A remote one is a
     refusal, not a fetch: this page reads the description it already has. */
  function deref(spec, node, depth) {
    var steps = depth || 0;
    while (plainObject(node) && typeof node.$ref === 'string') {
      var ref = trim(node.$ref);
      if (ref.charAt(0) !== '#') {
        var remote = new Error('refers to a remote document');
        remote.code = 'remote-reference';
        throw remote;
      }
      steps += 1;
      if (steps > LIMITS.refDepth) {
        var deep = new Error('has a reference chain this page will not follow');
        deep.code = 'broken-reference';
        throw deep;
      }
      node = walkPointer(spec, ref);
    }
    return node;
  }

  function walkPointer(spec, ref) {
    var parts = ref.replace(/^#\/?/, '').split('/');
    var current = spec;
    for (var i = 0; i < parts.length; i += 1) {
      var key = parts[i].replace(/~1/g, '/').replace(/~0/g, '~');
      if (!current || typeof current !== 'object' || !Object.prototype.hasOwnProperty.call(current, key)) {
        var broken = new Error('has a reference this page cannot resolve');
        broken.code = 'broken-reference';
        throw broken;
      }
      current = current[key];
    }
    return current;
  }

  function referenceReason(error) {
    if (error && error.code === 'remote-reference') return 'refers to a remote document';
    if (error && error.code === 'broken-reference') return 'has a reference this page cannot resolve';
    return 'could not be read';
  }

  /* ---------------------------------------------------------------- selecting */

  function mergeParameters(spec, pathItem, operation) {
    var seen = {};
    var order = [];
    function add(list) {
      if (!Array.isArray(list)) return;
      list.forEach(function (entry) {
        var parameter = deref(spec, entry);
        if (!plainObject(parameter)) return;
        var key = trim(parameter.name).toLowerCase() + '|' + trim(parameter.in).toLowerCase();
        if (!seen[key]) order.push(key);
        /* An operation parameter overrides the same path-level parameter. */
        seen[key] = parameter;
      });
    }
    add(pathItem.parameters);
    add(operation.parameters);
    return order.map(function (key) { return seen[key]; });
  }

  function documentedDefault(spec, parameter) {
    try {
      var schema = plainObject(parameter.schema) ? deref(spec, parameter.schema) : null;
      if (plainObject(schema) && Object.prototype.hasOwnProperty.call(schema, 'default')) {
        return { value: schema.default };
      }
      if (Object.prototype.hasOwnProperty.call(parameter, 'default')) {
        return { value: parameter.default };
      }
    } catch (error) {
      return { error: referenceReason(error) };
    }
    return { missing: true };
  }

  function scalar(value) {
    if (typeof value === 'string') return true;
    if (typeof value === 'number' && Number.isFinite(value)) return true;
    if (typeof value === 'boolean') return true;
    return false;
  }

  function chooseServer(spec, base, pathItem, operation) {
    var list = [];
    if (Array.isArray(operation.servers)) list = operation.servers;
    else if (Array.isArray(pathItem.servers)) list = pathItem.servers;
    else if (Array.isArray(spec.servers)) list = spec.servers;
    if (!list.length) list = [{ url: '/' }];
    var reason = '';
    for (var i = 0; i < list.length; i += 1) {
      var entry = serverEntry(list[i], base);
      if (entry.error) {
        if (!reason) reason = entry.error;
        continue;
      }
      return entry;
    }
    return { error: reason || 'has no readable server address' };
  }

  function serverEntry(entry, base) {
    if (!plainObject(entry)) return { error: 'has an unreadable server address' };
    var raw = trim(entry.url);
    if (!raw) return { error: 'has an empty server address' };
    var variables = plainObject(entry.variables) ? entry.variables : {};
    var unresolved = false;
    raw = raw.replace(/\{([^}]+)\}/g, function (match, name) {
      var variable = variables[name];
      var fallback = plainObject(variable) && Object.prototype.hasOwnProperty.call(variable, 'default')
        ? variable.default
        : undefined;
      if (fallback === undefined || fallback === null || !scalar(fallback)) {
        unresolved = true;
        return match;
      }
      return encodeURIComponent(String(fallback));
    });
    if (unresolved) return { error: 'has a server address with an undocumented variable' };
    /* A published server address sometimes names its host without a scheme
       ("api.example.test/v1"). Read that as the description's own scheme; the
       same-origin check below still decides whether it may be called. */
    if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && raw.charAt(0) !== '/' && HOSTNAME.test(raw)) {
      raw = base.protocol + '//' + raw;
    }
    /* The path is resolved against the origin this description was published at,
       never against another host. */
    var url;
    try {
      url = new URL(raw, base.origin + '/');
    } catch (error) {
      return { error: 'has a server address that is not readable' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { error: 'has a non-http server address' };
    }
    if (url.username || url.password) return { error: 'embeds a credential in its server address' };
    if (url.origin !== base.origin) return { error: 'serves from a different origin (' + url.origin + ')' };
    if (url.search || url.hash) return { error: 'has a server address with a query or fragment' };
    return { path: url.pathname.replace(/\/+$/, '') };
  }

  function joinPath(prefix, path) {
    var left = trim(prefix).replace(/\/+$/, '');
    var right = trim(path);
    if (right && right.charAt(0) !== '/') right = '/' + right;
    return (left + right) || '/';
  }

  /* 'array' (records at the top), 'nested-array' (records inside an envelope),
     'single' (the description documents one response, not records) or '' (no
     response shape documented at all). */
  function schemaShape(spec, schema, depth) {
    if (depth < 0) return '';
    try {
      schema = deref(spec, schema);
    } catch (error) {
      return '';
    }
    if (!plainObject(schema)) return '';
    var keys = Object.keys(schema);
    if (!keys.length) return '';
    if (schema.type === 'array' || schema.items) return 'array';
    var composed = Array.isArray(schema.allOf) ? schema.allOf
      : Array.isArray(schema.oneOf) ? schema.oneOf
        : Array.isArray(schema.anyOf) ? schema.anyOf : [];
    var single = false;
    for (var i = 0; i < composed.length; i += 1) {
      var part = schemaShape(spec, composed[i], depth - 1);
      if (part === 'array' || part === 'nested-array') return 'nested-array';
      if (part) single = true;
    }
    if (plainObject(schema.properties)) {
      var names = Object.keys(schema.properties);
      for (var j = 0; j < names.length; j += 1) {
        var child = schemaShape(spec, schema.properties[names[j]], depth - 1);
        if (child === 'array') return 'nested-array';
        if (child === 'nested-array') return 'nested-array';
        if (child) single = true;
      }
    }
    return single || schema.type ? 'single' : '';
  }

  /* The best documented 2xx JSON shape: records win over a single response. */
  function responseShape(spec, operation) {
    var responses = plainObject(operation.responses) ? operation.responses : {};
    var keys = Object.keys(responses).filter(function (key) {
      return /^2\d\d$/.test(key) || key === 'default';
    });
    keys.sort(function (left, right) {
      if (left === 'default') return 1;
      if (right === 'default') return -1;
      return Number(left) - Number(right);
    });
    var best = '';
    var rank = {'': 0, single: 1, 'nested-array': 2, array: 3};
    for (var i = 0; i < keys.length; i += 1) {
      var response;
      try {
        response = deref(spec, responses[keys[i]]);
      } catch (error) {
        continue;
      }
      if (!plainObject(response) || !plainObject(response.content)) continue;
      var media = response.content['application/json'] || response.content['application/*+json'] || null;
      if (!plainObject(media) || !media.schema) continue;
      var shape = schemaShape(spec, media.schema, LIMITS.shapeDepth);
      if (rank[shape] > rank[best]) best = shape;
    }
    return best;
  }


  function scoreFor(path, shape) {
    var score = 0;
    if (shape === 'array') score += 3;
    else if (shape === 'nested-array') score += 2;
    if (/\{[^}]+\}/.test(path)) score -= 1;
    else score += 1;
    var last = trim(path).replace(/\/+$/, '').split('/').pop() || '';
    if (/[a-z]s$/i.test(last) || /ies$/i.test(last)) score += 1;
    return score;
  }

  /* A saved connector reads records. A GET that the description says returns one
     response is not that, and a GET that documents no response at all is only a
     collection when its path says so and takes no identifier. */
  function collectionRead(path, shape) {
    if (shape === 'array' || shape === 'nested-array') return true;
    if (shape === 'single') return false;
    var last = trim(path).replace(/\/+$/, '').split('/').pop() || '';
    var plural = /[a-z]s$/i.test(last) || /ies$/i.test(last);
    return plural && !/\{[^}]+\}/.test(path);
  }

  function eligibilityReason(shape) {
    return shape === 'single'
      ? 'returns one response, not records'
      : 'is not a documented collection read';
  }

  function labelFor(operation, id) {
    var summary = trim(operation.summary) || trim(operation.operationId);
    var label = summary ? id + ' — ' + summary : id;
    return label.length > LIMITS.label ? label.slice(0, LIMITS.label - 1) + '…' : label;
  }

  function descriptionFor(operation, parameterNames, shape) {
    var parts = [];
    var summary = trim(operation.summary) || trim(operation.description);
    if (summary) parts.push(summary.slice(0, 110));
    if (parameterNames.length) parts.push('Parameters: ' + parameterNames.slice(0, 6).join(', '));
    parts.push(shape === 'array' ? 'Returns a JSON array of records'
      : shape === 'nested-array' ? 'Returns JSON holding a list of records'
        : 'Returns records in an undocumented JSON shape');
    if (Array.isArray(operation.tags) && typeof operation.tags[0] === 'string' && trim(operation.tags[0])) {
      parts.push('Group: ' + trim(operation.tags[0]).slice(0, 40));
    }
    return parts.join('. ').slice(0, LIMITS.description);
  }

  function buildCandidate(spec, base, path, pathItem, operation, id) {
    var security = operation.security !== undefined ? operation.security : spec.security;
    /* An explicit empty list is the description saying "no credential needed". */
    if (security !== undefined && !(Array.isArray(security) && security.length === 0)) {
      return { error: 'requires authentication' };
    }

    var parameters;
    try {
      parameters = mergeParameters(spec, pathItem, operation);
    } catch (error) {
      return { error: referenceReason(error) };
    }

    var pathValues = {};
    var query = [];
    var names = [];
    for (var i = 0; i < parameters.length; i += 1) {
      var parameter = parameters[i];
      var name = trim(parameter.name);
      var place = trim(parameter.in).toLowerCase();
      if (!name || ['path', 'query', 'header', 'cookie'].indexOf(place) < 0) {
        return { error: 'has a parameter this page cannot place' };
      }
      if (CREDENTIAL.test(name)) return { error: 'needs the credential "' + name + '"' };
      if (place === 'cookie') return { error: 'uses a cookie parameter' };
      var required = place === 'path' || parameter.required === true;
      if (place === 'header') {
        /* The library sends its own anonymous headers; a documented custom header
           cannot be added to that read, so a required one is a refusal. */
        if (required) return { error: 'needs the header "' + name + '"' };
        continue;
      }
      var documented = documentedDefault(spec, parameter);
      if (documented.error) return { error: documented.error };
      if (documented.missing) {
        if (required) return { error: 'needs the ' + place + ' parameter "' + name + '" and publishes no default' };
        continue;
      }
      var value = documented.value;
      if (!scalar(value)) {
        if (required) return { error: 'publishes no usable default for "' + name + '"' };
        continue;
      }
      if (typeof value === 'string' && /^https?:\/\//i.test(trim(value))) {
        var pointed;
        try {
          pointed = new URL(trim(value));
        } catch (error) {
          pointed = null;
        }
        if (pointed && pointed.origin !== base.origin) {
          return { error: 'publishes a default that points at another origin' };
        }
      }
      names.push(name + ':' + place);
      if (place === 'path') pathValues[name] = value;
      else query.push([name, value]);
    }

    var server = chooseServer(spec, base, pathItem, operation);
    if (server.error) return { error: server.error };

    var unresolvedPath = false;
    var joined = joinPath(server.path, path).replace(/\{([^}]+)\}/g, function (match, name) {
      if (!Object.prototype.hasOwnProperty.call(pathValues, name)) {
        unresolvedPath = true;
        return match;
      }
      return encodeURIComponent(String(pathValues[name]));
    });
    if (unresolvedPath) return { error: 'needs a path parameter with no published default' };

    var url;
    try {
      url = new URL(joined, base.origin + '/');
    } catch (error) {
      return { error: 'has a path that is not a readable address' };
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== base.origin) {
      return { error: 'resolves outside the address it was published at' };
    }
    for (var q = 0; q < query.length; q += 1) {
      url.searchParams.set(query[q][0], String(query[q][1]));
    }

    var shape = responseShape(spec, operation);
    if (!collectionRead(path, shape)) return { error: eligibilityReason(shape) };
    return {
      candidate: {
        id: id,
        method: 'GET',
        path: path,
        url: url.href,
        label: labelFor(operation, id),
        description: descriptionFor(operation, names, shape),
        shape: shape,
        score: scoreFor(path, shape)
      }
    };
  }

  /* Every GET the description documents, with the refused ones kept so a failure
     can say why instead of guessing. */
  function inspect(input) {
    var spec = parseDocument(input && input.document);
    if (!isOpenAPI(spec)) return null;
    var published = trim(input && input.url);
    var base;
    try {
      base = new URL(published);
    } catch (error) {
      throw unsupported('address', 'An API description needs the http address it was published at.');
    }
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      throw unsupported('address', 'Only http and https addresses can be read from this page.');
    }
    if (!plainObject(spec.paths)) return { operations: [], rejected: [], base: base };

    var operations = [];
    var rejected = [];
    Object.keys(spec.paths).forEach(function (path) {
      var pathItem;
      try {
        pathItem = deref(spec, spec.paths[path]);
      } catch (error) {
        rejected.push({ id: 'GET ' + path, reason: referenceReason(error) });
        return;
      }
      if (!plainObject(pathItem)) return;
      Object.keys(pathItem).forEach(function (method) {
        var lower = method.toLowerCase();
        if (['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'].indexOf(lower) < 0) return;
        var id = lower.toUpperCase() + ' ' + path;
        if (lower !== 'get') {
          rejected.push({ id: id, reason: 'only GET reads are supported' });
          return;
        }
        var operation;
        try {
          operation = deref(spec, pathItem.get);
        } catch (error) {
          rejected.push({ id: id, reason: referenceReason(error) });
          return;
        }
        if (!plainObject(operation)) {
          rejected.push({ id: id, reason: 'the operation is not described' });
          return;
        }
        var built = buildCandidate(spec, base, path, pathItem, operation, id);
        if (built.error) rejected.push({ id: id, reason: built.error });
        else operations.push(built.candidate);
      });
    });

    /* Two servers on one path can resolve to the same address; report it once. */
    var seen = {};
    var unique = operations.filter(function (candidate) {
      if (seen[candidate.url]) return false;
      seen[candidate.url] = true;
      return true;
    });
    return { operations: unique, rejected: rejected, base: base };
  }

  function ordered(candidates) {
    return candidates.slice().sort(function (left, right) {
      if (right.score !== left.score) return right.score - left.score;
      if (left.path.length !== right.path.length) return left.path.length - right.path.length;
      return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
    });
  }

  /* GETs first: a description whose record reads are authenticated should say so
     before it lists the writes it also refuses. */
  function refusalSummary(inspection, limit) {
    var ordered = inspection.rejected.slice().sort(function (left, right) {
      return (left.id.indexOf('GET ') === 0 ? 0 : 1) - (right.id.indexOf('GET ') === 0 ? 0 : 1);
    });
    var shown = ordered.slice(0, limit || 4).map(function (entry) {
      return entry.id + ' ' + entry.reason;
    });
    return shown.length ? 'Refused: ' + shown.join('; ') + '.' : '';
  }

  function refuse(inspection) {
    var message = 'This API description documents no read operation this page can call anonymously on its own origin.';
    var detail = refusalSummary(inspection);
    if (detail) message += ' ' + detail;
    return unsupported('unsupported', message, inspection.rejected);
  }

  /* The chooser runs on the local service, so the model sees only ids this page
     already accepted. A relative route keeps the request same-origin. */
  async function chooseFromModel(candidates, task, signal) {
    var request = {
      task: (trim(task) || FALLBACK_TASK).slice(0, LIMITS.task),
      operations: candidates.slice(0, LIMITS.operations).map(function (candidate) {
        return { id: candidate.id, description: candidate.description };
      })
    };
    var response = await root.fetch(OPERATION_ENDPOINT, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request),
      signal: signal
    });
    if (!response || !response.ok) {
      throw new Error('the local chooser answered ' + (response ? response.status : 'nothing'));
    }
    var body = await response.json();
    if (!plainObject(body) || typeof body.id !== 'string') {
      throw new Error('the local chooser returned no operation id');
    }
    return body.id;
  }

  function answer(candidate) {
    return { url: candidate.url, operation: candidate.label };
  }

  /* resolve({document, url, task, signal})
   *   null                      the address holds no OpenAPI 3 description
   *   {url, operation}           one anonymous same-origin GET to read instead
   *   throws CanvasAPIUnsupported when the description exists but nothing in it
   *          is safe to read; the message names each refused operation and why.
   */
  async function resolve(options) {
    var input = plainObject(options) ? options : {};
    var inspection = inspect(input);
    if (!inspection) return null;
    var candidates = ordered(inspection.operations);
    if (!candidates.length) throw refuse(inspection);
    /* One documented collection read needs no judgment about which to read. */
    if (candidates.length === 1) return answer(candidates[0]);

    var chosen = null;
    var chooserError = null;
    try {
      var id = await chooseFromModel(candidates, input.task, input.signal);
      if (id === '') {
        throw unsupported('no-match',
          'No documented read operation serves this request. ' + refusalSummary(inspection),
          inspection.rejected);
      }
      chosen = candidates.filter(function (candidate) { return candidate.id === id; })[0] || null;
      if (!chosen) chooserError = new Error('the chosen id is not a documented operation');
    } catch (error) {
      if (isAbort(error)) throw error;
      if (error && error.name === 'CanvasAPIUnsupported') throw error;
      chooserError = error;
    }
    if (chosen) return answer(chosen);

    /* Only a clearly better collection read is taken without the chooser; a
       single-record read or a close call is a refusal, never a guess. */
    if (candidates[0].shape && candidates[0].score > candidates[1].score) return answer(candidates[0]);
    throw unsupported('ambiguous',
      'This API description documents ' + candidates.length + ' documented read operation' + (candidates.length === 1 ? '' : 's') + ' and this page could not choose one' +
      (chooserError ? ' (' + chooserError.message + ')' : '') + '. ' + refusalSummary(inspection),
      inspection.rejected);
  }

  function describe(options) {
    var inspection = inspect(plainObject(options) ? options : {});
    if (!inspection) return null;
    return {
      operations: inspection.operations.map(function (candidate) {
        return { id: candidate.id, url: candidate.url, label: candidate.label };
      }),
      rejected: inspection.rejected
    };
  }

  var api = {
    resolve: resolve,
    inspect: describe,
    isOpenAPI: isOpenAPI,
    OPERATION_ENDPOINT: OPERATION_ENDPOINT,
    LIMITS: LIMITS
  };

  root.CanvasAPI = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
