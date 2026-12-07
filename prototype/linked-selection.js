// Linked selection — carry one operator selection between saved artifacts.
//
// Classic script. Loaded after sdk.js and canvas-actions.js, before workspace.js.
// Registers one interaction through window.CanvasInteractions:
//
//   linked-selection   pick rows (native checkboxes, or a cohort brush inside the
//                      same surface), then follow that selection on another saved
//                      view. Row checkboxes and the brush share one selection.
//
// Identity is a shared identifier, never a display name. A row's entity key is
// `<identifier field namespace>:<value>`, e.g. `account:acc-2299`. Two artifacts
// link automatically only when the value and the namespace match, so an Account
// "1" and a Deal "1" never meet. Different namespace names ("Account ID" vs
// "CRM Id") are not auto-linked either: the operator sees the proposed pairings
// and confirms one reviewed identifier match. A view that publishes no identifier
// cannot be linked at all; its selected ids stay listed as unmatched.
//
// State is additive JSON: record.interactions['linked-selection'] (a discovery
// mirror for cross-object following) and rev.interactions['linked-selection']
// (the selection belonging to the displayed revision). Nothing secret is stored:
// entity ids, labels, field names, row keys and row indexes already exist in the
// record.
//
// scopeRequest(ctx, payload) narrows a normal question to the selected entities:
// a prompt clause, evidence from passages that name a selected identifier (or the
// selected row's own attached source), no `previous` object, and history only when
// it names a selected identifier. It never answers the question itself.
(function (window) {
  'use strict';

  var FEATURE = 'linked-selection';
  var VERSION = 1;
  var MAX_ENTITIES = 400;
  var MAX_PREVIEW = 12;
  var MAX_PASSAGE = 700;
  // Request caps from work-object.mjs: 16 sources, 40000 per source, 160000 total.
  var MAX_SOURCES = 16;
  var SOURCE_CAP = 40000;
  var TOTAL_CAP = 160000;
  var BATCH_CAP = 12000;
  var PER_ENTITY_CAP = 900;
  var MIN_PER_ENTITY = 200;
  var PROMPT_CAP = 3900;
  var LIST_ALL = 24;

  // Naming conventions for an identifier column, not a list of business domains.
  var ID_TOKENS = ['id', 'ids', 'identifier', 'identifiers', 'ref', 'reference', 'key',
    'uuid', 'guid', 'slug', 'number', 'no', 'code'];

  // ---------------------------------------------------------------------------
  // Small helpers.
  // ---------------------------------------------------------------------------

  function norm(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function keyNorm(value) {
    return norm(value).toLowerCase();
  }

  function clip(value, max) {
    var text = norm(value);
    return text.length > max ? text.slice(0, max - 1) + '…' : text;
  }

  function slug(value) {
    var base = keyNorm(value).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    return base || 'entity';
  }

  function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function hashish(value) {
    var h1 = 5381;
    var h2 = 52711;
    var text = String(value);
    for (var i = 0; i < text.length; i += 1) {
      var code = text.charCodeAt(i);
      h1 = (h1 * 33) ^ code;
      h2 = (h2 * 31) ^ code;
    }
    return ((h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)).slice(0, 32);
  }

  function rowAnchor(object, row) {
    var fields = Array.isArray(object && object.fields) ? object.fields.map(String) : [];
    var cells = Array.isArray(row && row.cells) ? row.cells.map(function (cell) {
      return String(cell == null ? '' : cell);
    }) : [];
    var sources = Array.isArray(row && row.sources)
      ? row.sources.filter(function (id) { return typeof id === 'string' && id; }).sort()
      : [];
    return 'ls1-' + hashish(JSON.stringify([fields, cells, sources]));
  }

  function tokenList(name) {
    return String(name == null ? '' : name).toLowerCase()
      .replace(/[^a-z0-9#]+/g, ' ').trim().split(' ').filter(Boolean);
  }

  function isIdName(name) {
    var tokens = tokenList(name);
    if (!tokens.length) return false;
    if (tokens.some(function (token) { return ID_TOKENS.indexOf(token) >= 0; })) return true;
    return /(?:^|[\s_-])(?:id|no\.?|#)$/i.test(String(name || ''));
  }

  // The words a field spends on "this is an identifier" name the entity kind.
  // "Account ID" → account, "Deal #" → deal, plain "ID" → no kind at all.
  function namespaceOf(name) {
    return tokenList(name).filter(function (token) {
      return ID_TOKENS.indexOf(token) < 0;
    }).join('-');
  }

  // A caption is cosmetic. The first non-identifier column that carries words is
  // used; nothing about it is treated as identity.
  function pickLabelField(info, idField) {
    var candidates = info.filter(function (field) {
      return (!idField || field.name !== idField.name) && field.filled > 0;
    });
    var wordy = candidates.filter(function (field) {
      return field.values.some(function (value) { return /[a-z]/i.test(value); });
    });
    return wordy.length ? wordy[0] : null;
  }

  // ---------------------------------------------------------------------------
  // Entity model for one work object.
  // ---------------------------------------------------------------------------

  function entityIndex(object) {
    var fields = Array.isArray(object && object.fields) ? object.fields.map(String) : [];
    var rows = Array.isArray(object && object.rows) ? object.rows : [];
    var info = fields.map(function (name, index) {
      var values = rows.map(function (row) {
        return norm(row && Array.isArray(row.cells) ? row.cells[index] : '');
      });
      var counts = Object.create(null);
      values.forEach(function (value) {
        if (value) counts[value] = (counts[value] || 0) + 1;
      });
      return {
        name: name, index: index, values: values, counts: counts,
        idish: isIdName(name),
        filled: values.filter(Boolean).length,
        distinct: Object.keys(counts).length
      };
    });

    var idField = null;
    info.forEach(function (field) {
      if (!idField && field.idish && field.filled === rows.length && field.distinct > 0) idField = field;
    });
    var labelField = pickLabelField(info, idField);
    var namespace = idField ? namespaceOf(idField.name) : '';

    var entities = [];
    var byKey = Object.create(null);

    rows.forEach(function (row, rowIndex) {
      var id = idField ? norm(row && row.cells ? row.cells[idField.index] : '') : '';
      var label = labelField ? norm(row && row.cells ? row.cells[labelField.index] : '') : '';
      if (!label) {
        var cells = Array.isArray(row && row.cells) ? row.cells : [];
        for (var i = 0; i < cells.length; i += 1) {
          if (norm(cells[i]) && (!idField || String(i) !== String(idField.index))) {
            label = norm(cells[i]);
            break;
          }
        }
      }
      var key;
      var granularity = 'row';
      if (idField && id) {
        key = 'id:' + namespace + ':' + keyNorm(id);
        if ((idField.counts[id] || 0) > 1) granularity = 'group';
      } else {
        // No shared identifier: the row is addressable only inside this object.
        key = 'row:' + rowAnchor(object, row);
      }
      var entity = {
        key: key,
        id: id,
        namespace: id ? namespace : '',
        label: label || id || 'Row ' + (rowIndex + 1),
        field: idField ? idField.name : '',
        granularity: granularity,
        ambiguous: !idField,
        linkable: Boolean(idField && id && namespace),
        row: rowIndex,
        anchor: rowAnchor(object, row),
        sourceIds: Array.isArray(row && row.sources)
          ? row.sources.filter(function (sourceId) { return typeof sourceId === 'string' && sourceId; }).slice(0, 16)
          : []
      };
      entities.push(entity);
      if (!byKey[key]) byKey[key] = {key: key, rows: [], example: entity};
      byKey[key].rows.push(rowIndex);
    });

    return {
      fields: fields,
      rows: rows,
      idField: idField ? idField.name : '',
      idNamespace: namespace,
      labelField: labelField ? labelField.name : '',
      linkable: Boolean(idField && namespace),
      entities: entities,
      byKey: byKey
    };
  }

  // The DOM attribute carries the identifier value (what an operator or a harness
  // can match on); the internal key keeps the namespace that decides linking.
  function valueKey(entity) {
    return entity.id ? 'id:' + entity.id : entity.key;
  }

  function keySet(entities) {
    var set = Object.create(null);
    (entities || []).forEach(function (entity) {
      if (entity && entity.key) set[entity.key] = true;
    });
    return set;
  }

  // ---------------------------------------------------------------------------
  // Cross-object mapping. Automatic only on a shared identifier value inside the
  // same namespace. A value shared across different namespaces is offered for a
  // reviewed match; a display name never matches anything.
  // ---------------------------------------------------------------------------

  function mapSelection(target, selection, options) {
    var opts = options || {};
    var matched = [];
    var unmatched = [];
    var reviewable = [];
    var byId = Object.create(null);

    target.entities.forEach(function (entity, rowIndex) {
      if (!entity.id) return;
      var value = keyNorm(entity.id);
      (byId[value] || (byId[value] = [])).push(rowIndex);
    });

    (selection || []).forEach(function (entity) {
      var hit = target.byKey[entity.key];
      if (hit) {
        matched.push({key: entity.key, rows: hit.rows.slice(), matchedBy: 'key', entity: entity});
        return;
      }
      if (entity.key.indexOf('row:') === 0) {
        unmatched.push(unmatchedEntry(entity, 'the selection came from a view that publishes no identifier'));
        return;
      }
      if (!target.idField) {
        unmatched.push(unmatchedEntry(entity, 'this view publishes no identifier, so it cannot be linked automatically'));
        return;
      }
      var rows = byId[keyNorm(entity.id)];
      if (!rows || !rows.length) {
        unmatched.push(unmatchedEntry(entity, 'no matched row in this read; activity unknown'));
        return;
      }
      var keys = uniqueKeys(rows, target);
      var targetEntity = target.entities[rows[0]];
      var sameNamespace = Boolean(entity.namespace) && entity.namespace === targetEntity.namespace;
      if (sameNamespace) {
        matched.push({key: keys[0], rows: target.byKey[keys[0]].rows.slice(), matchedBy: 'key', entity: entity});
        return;
      }
      var reason = 'identifier kinds differ (' + (entity.field || 'id') + ' vs ' + (targetEntity.field || 'id') + ')';
      if (opts.allowReviewed && keys.length === 1) {
        matched.push({key: keys[0], rows: target.byKey[keys[0]].rows.slice(), matchedBy: 'reviewed', entity: entity});
        return;
      }
      var entry = unmatchedEntry(entity, keys.length === 1
        ? reason + ' — needs a reviewed identifier match'
        : reason + ' — this view groups several rows under that value');
      if (keys.length === 1) {
        entry.reviewable = {value: entity.id, targetKey: keys[0], namespace: targetEntity.namespace, field: targetEntity.field};
        reviewable.push(entry);
      }
      unmatched.push(entry);
    });

    return {matched: matched, unmatched: unmatched, reviewable: reviewable};
  }

  function uniqueKeys(rowIndexes, target) {
    var seen = Object.create(null);
    var out = [];
    rowIndexes.forEach(function (rowIndex) {
      var key = target.entities[rowIndex].key;
      if (!seen[key]) { seen[key] = true; out.push(key); }
    });
    return out;
  }

  function unmatchedEntry(entity, reason) {
    return {
      key: entity.key,
      id: entity.id || '',
      label: entity.label || entity.id || 'Row',
      field: entity.field || '',
      reason: reason
    };
  }

  // ---------------------------------------------------------------------------
  // Persisted state.
  // ---------------------------------------------------------------------------

  function blankState() {
    return {
      version: VERSION,
      active: false,
      origin: null,
      entities: [],
      unmatched: [],
      onlySelected: false,
      reviewed: false,
      restorable: null,
      updatedAt: ''
    };
  }

  function hostFor(container) {
    if (!container || typeof container !== 'object') return null;
    if (!container.interactions || typeof container.interactions !== 'object'
      || Array.isArray(container.interactions)) {
      try { container.interactions = {}; } catch (error) { return null; }
    }
    return container.interactions;
  }

  function sanitizeState(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    var state = blankState();
    state.active = value.active === true;
    if (value.origin && typeof value.origin === 'object') {
      state.origin = {
        recordId: clip(value.origin.recordId || '', 80),
        revIndex: Number.isInteger(value.origin.revIndex) ? value.origin.revIndex : 0,
        title: clip(value.origin.title || '', 120),
        at: clip(value.origin.at || '', 40)
      };
    }
    state.entities = sanitizeEntities(value.entities);
    state.unmatched = sanitizeUnmatched(value.unmatched);
    state.onlySelected = value.onlySelected === true;
    state.reviewed = value.reviewed === true;
    state.updatedAt = clip(value.updatedAt || '', 40);
    if (value.restorable && typeof value.restorable === 'object') {
      var restored = sanitizeState(value.restorable);
      if (restored) {
        restored.restorable = null;
        state.restorable = restored;
      }
    }
    return state;
  }

  function sanitizeEntities(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    list.slice(0, MAX_ENTITIES).forEach(function (entry) {
      if (!entry || typeof entry !== 'object') return;
      var key = clip(entry.key || '', 200);
      if (!key) return;
      out.push({
        key: key,
        id: clip(entry.id || '', 120),
        namespace: clip(entry.namespace || '', 80),
        label: clip(entry.label || '', 160),
        field: clip(entry.field || '', 80),
        granularity: entry.granularity === 'group' ? 'group' : 'row',
        ambiguous: entry.ambiguous === true,
        matched: entry.matched === true || (entry.matched === undefined
          && Array.isArray(entry.rows) && entry.rows.length > 0),
        reason: clip(entry.reason || '', 200),
        rows: Array.isArray(entry.rows)
          ? entry.rows.filter(function (row) { return Number.isInteger(row) && row >= 0; }).slice(0, 400)
          : [],
        sourceIds: Array.isArray(entry.sourceIds)
          ? entry.sourceIds.filter(function (id) { return typeof id === 'string' && id; }).slice(0, 16)
          : []
      });
    });
    return out;
  }

  function sanitizeUnmatched(list) {
    if (!Array.isArray(list)) return [];
    return list.slice(0, MAX_ENTITIES).map(function (entry) {
      if (!entry || typeof entry !== 'object') return null;
      var label = clip(entry.label || entry.id || '', 160);
      if (!label) return null;
      return {
        key: clip(entry.key || '', 200),
        id: clip(entry.id || '', 120),
        label: label,
        field: clip(entry.field || '', 80),
        reason: clip(entry.reason || '', 200)
      };
    }).filter(Boolean);
  }

  function readState(ctx) {
    var revHost = hostFor(ctx && ctx.rev);
    var recordHost = hostFor(ctx && ctx.record);
    var fromRev = revHost && Object.prototype.hasOwnProperty.call(revHost, FEATURE)
      ? sanitizeState(revHost[FEATURE]) : null;
    if (fromRev) return fromRev;
    var fromRecord = recordHost ? recordHost[FEATURE] : null;
    if (!fromRecord || typeof fromRecord !== 'object') return blankState();
    var carried = sanitizeState(fromRecord.carried);
    if (carried && carried.entities.length) return carried;
    return sanitizeState(fromRecord) || blankState();
  }

  function writeState(ctx, state) {
    if (!ctx || !ctx.record) return state;
    var next = sanitizeState(state) || blankState();
    next.updatedAt = new Date().toISOString();
    next.reviewed = state.reviewed === true;
    next.restorable = state.restorable ? sanitizeState(state.restorable) : null;

    var revHost = hostFor(ctx.rev);
    if (revHost) revHost[FEATURE] = next;

    var recordHost = hostFor(ctx.record);
    if (recordHost) {
      recordHost[FEATURE] = {
        version: VERSION,
        carried: next.active && next.entities.length
          ? {version: VERSION, active: true, origin: next.origin, entities: next.entities,
            unmatched: next.unmatched, onlySelected: next.onlySelected, reviewed: next.reviewed,
            restorable: null, updatedAt: next.updatedAt}
          : null,
        updatedAt: next.updatedAt
      };
    }
    if (typeof ctx.persist === 'function') ctx.persist();
    announce(ctx, next);
    return next;
  }

  // One page can mount the surface and the row gesture at once; a change made in
  // either place is announced so the other repaints without root glue.
  function announce(ctx, state) {
    var documentRef = doc();
    if (!documentRef || typeof documentRef.dispatchEvent !== 'function') return;
    if (typeof window.CustomEvent !== 'function') return;
    try {
      documentRef.dispatchEvent(new window.CustomEvent('canvas-linked-selection', {
        detail: {feature: FEATURE, active: state.active, count: state.entities.length}
      }));
    } catch (error) { /* an environment without CustomEvent simply does not fan out */ }
  }

  function carriedCandidates(ctx) {
    var out = [];
    var mine = ctx && ctx.record ? ctx.record.id : '';
    var records = Array.isArray(ctx && ctx.records) ? ctx.records : [];
    records.forEach(function (record) {
      if (!record || record.id === mine) return;
      (Array.isArray(record.revisions) ? record.revisions : []).forEach(function (rev, revIndex) {
        var host = rev && rev.interactions && rev.interactions[FEATURE];
        var state = sanitizeState(host);
        if (!state || !state.active || !state.entities.length) return;
        out.push({
          recordId: record.id,
          revIndex: revIndex,
          title: (state.origin && state.origin.title) || record.name || 'another object',
          state: state,
          at: (state.origin && state.origin.at) || state.updatedAt || ''
        });
      });
    });
    out.sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
    var seen = Object.create(null);
    return out.filter(function (candidate) {
      var id = candidate.recordId + '|' + (candidate.state.origin ? candidate.state.origin.at : '');
      if (seen[id]) return false;
      seen[id] = true;
      return true;
    });
  }

  function newestCarried(ctx) {
    var list = carriedCandidates(ctx);
    return list.length ? list[0] : null;
  }

  // ---------------------------------------------------------------------------
  // Selection mutations. Pointer click, Space on a native checkbox, brush and
  // Select all all land here, so input methods cannot disagree.
  // ---------------------------------------------------------------------------

  function selectionFromKeys(index, keys) {
    var entities = [];
    Object.keys(keys || {}).forEach(function (key) {
      var group = index.byKey[key];
      if (!group) return;
      var example = group.example;
      entities.push({
        key: key,
        id: example.id,
        namespace: example.namespace,
        label: group.rows.length > 1 ? example.label + ' (+' + (group.rows.length - 1) + ' rows)' : example.label,
        field: example.field,
        granularity: example.granularity,
        ambiguous: example.ambiguous,
        matched: group.rows.length > 0,
        reason: '',
        rows: group.rows.slice(),
        sourceIds: unionSourceIds(group.rows, index)
      });
    });
    return entities;
  }

  function unionSourceIds(rowIndexes, index) {
    var seen = Object.create(null);
    var out = [];
    rowIndexes.forEach(function (rowIndex) {
      var entity = index.entities[rowIndex];
      if (!entity) return;
      entity.sourceIds.forEach(function (id) {
        if (!seen[id]) { seen[id] = true; out.push(id); }
      });
    });
    return out.slice(0, 16);
  }

  function setSelection(ctx, index, keys, options) {
    var opts = options || {};
    var previous = readState(ctx);
    var entities = selectionFromKeys(index, keys);
    var origin = opts.origin || (previous.active && previous.origin) || {
      recordId: ctx.record ? ctx.record.id : '',
      revIndex: typeof ctx.revIndex === 'number' ? ctx.revIndex : 0,
      title: (ctx.object && ctx.object.title) || (ctx.record && ctx.record.name) || 'this object',
      at: ''
    };
    origin = {
      recordId: clip(origin.recordId || (ctx.record ? ctx.record.id : ''), 80),
      revIndex: Number.isInteger(origin.revIndex) ? origin.revIndex : 0,
      title: clip(origin.title || '', 120),
      at: new Date().toISOString()
    };
    var restorable = previous.active && previous.entities.length
      ? {version: VERSION, active: true, origin: previous.origin, entities: previous.entities,
        unmatched: previous.unmatched, onlySelected: previous.onlySelected, reviewed: previous.reviewed,
        restorable: null, updatedAt: previous.updatedAt}
      : previous.restorable;
    var next = {
      version: VERSION,
      active: entities.length > 0,
      origin: entities.length ? origin : null,
      entities: entities,
      unmatched: opts.unmatched || [],
      onlySelected: opts.onlySelected != null ? opts.onlySelected === true : previous.onlySelected,
      reviewed: opts.reviewed != null ? opts.reviewed === true : previous.reviewed,
      restorable: restorable || null,
      updatedAt: ''
    };
    return writeState(ctx, next);
  }

  function toggleKey(ctx, index, key, on) {
    var state = readState(ctx);
    var keys = keySet(state.entities);
    var wanted = on === undefined ? !keys[key] : on === true;
    if (wanted) keys[key] = true;
    else delete keys[key];
    return setSelection(ctx, index, keys, {
      origin: state.origin,
      onlySelected: state.onlySelected,
      reviewed: state.reviewed,
      unmatched: state.unmatched.filter(function (entry) { return keys[entry.key]; })
    });
  }

  function clearSelection(ctx) {
    var previous = readState(ctx);
    var next = {
      version: VERSION,
      active: false,
      origin: null,
      entities: [],
      unmatched: [],
      onlySelected: false,
      reviewed: false,
      restorable: previous.active && previous.entities.length
        ? {version: VERSION, active: true, origin: previous.origin, entities: previous.entities,
          unmatched: previous.unmatched, onlySelected: previous.onlySelected, reviewed: previous.reviewed,
          restorable: null, updatedAt: previous.updatedAt}
        : null,
      updatedAt: ''
    };
    return writeState(ctx, next);
  }

  function restoreSelection(ctx) {
    var previous = readState(ctx);
    var restore = previous.restorable;
    if (!restore || !restore.entities.length) return previous;
    return writeState(ctx, {
      version: VERSION,
      active: true,
      origin: restore.origin,
      entities: restore.entities,
      unmatched: restore.unmatched,
      onlySelected: restore.onlySelected,
      reviewed: restore.reviewed,
      restorable: null,
      updatedAt: ''
    });
  }

  function followSelection(ctx, candidate, options) {
    var opts = options || {};
    var index = entityIndex(ctx.object);
    var mapping = mapSelection(index, candidate.state.entities, {allowReviewed: opts.allowReviewed === true});
    var byKeyMatched = Object.create(null);
    mapping.matched.forEach(function (match) { byKeyMatched[match.entity.key] = match; });
    var byKeyUnmatched = Object.create(null);
    mapping.unmatched.forEach(function (entry) { byKeyUnmatched[entry.key] = entry; });

    // Every selected identity is preserved, including ids with no row in this
    // read. A missing activity row must not shrink the operator's selection.
    var entities = candidate.state.entities.map(function (origin) {
      var match = byKeyMatched[origin.key];
      var missed = byKeyUnmatched[origin.key];
      var rows = match ? match.rows.slice() : [];
      return {
        key: origin.key,
        id: origin.id,
        namespace: match ? index.entities[index.byKey[match.key].rows[0]].namespace : origin.namespace,
        label: origin.label,
        field: origin.field,
        granularity: match ? index.byKey[match.key].example.granularity : origin.granularity,
        ambiguous: origin.ambiguous === true,
        matched: Boolean(match),
        reason: match ? '' : (missed ? missed.reason : 'no matched row in this read; activity unknown'),
        rows: rows,
        sourceIds: match ? unionSourceIds(rows, index) : (origin.sourceIds || []).slice(0, 16)
      };
    });
    var previous = readState(ctx);
    var next = {
      version: VERSION,
      active: entities.length > 0,
      origin: {
        recordId: candidate.recordId,
        revIndex: candidate.revIndex,
        title: candidate.title,
        at: new Date().toISOString()
      },
      entities: entities,
      unmatched: unmatchedFromEntities(entities),
      onlySelected: true,
      reviewed: mapping.matched.some(function (match) { return match.matchedBy === 'reviewed'; }),
      restorable: previous.active && previous.entities.length
        ? {version: VERSION, active: true, origin: previous.origin, entities: previous.entities,
          unmatched: previous.unmatched, onlySelected: previous.onlySelected, reviewed: previous.reviewed,
          restorable: null, updatedAt: previous.updatedAt}
        : null,
      updatedAt: ''
    };
    return writeState(ctx, next);
  }

  // The unmatched list is a projection of the preserved identity set, so the two
  // can never drift: every selected id stays in `entities`, and one that has no
  // row in this read carries matched:false plus the reason.
  function unmatchedFromEntities(entities) {
    return (entities || []).filter(function (entity) {
      return entity && entity.matched !== true;
    }).map(function (entity) {
      return unmatchedEntry(entity, entity.reason || 'no matched row in this read; activity unknown');
    });
  }

  function selectedRows(ctx, index) {
    var state = readState(ctx);
    var rows = Object.create(null);
    if (!state.active) return rows;
    state.entities.forEach(function (entity) {
      var group = index.byKey[entity.key];
      if (group) group.rows.forEach(function (row) { rows[row] = true; });
    });
    return rows;
  }

  // ---------------------------------------------------------------------------
  // scopeRequest: narrow the work request to the selected entities only.
  // ---------------------------------------------------------------------------

  function collectSources(ctx, payload) {
    var seen = Object.create(null);
    var out = [];
    function add(source) {
      if (!source || typeof source !== 'object') return;
      var id = typeof source.id === 'string' ? source.id : '';
      var text = typeof source.text === 'string' ? source.text : '';
      if (!id && !text) return;
      if (id && seen[id]) return;
      if (id) seen[id] = true;
      out.push({id: id, title: clip(source.title || id || 'Material', 120), text: text});
    }
    (Array.isArray(payload && payload.sources) ? payload.sources : []).forEach(add);
    (Array.isArray(ctx && ctx.rev && ctx.rev.sources) ? ctx.rev.sources : []).forEach(add);
    (Array.isArray(ctx && ctx.record && ctx.record.sources) ? ctx.record.sources : []).forEach(add);
    return out;
  }

  function hasIdentifier(value) {
    return Boolean(value) && norm(value).length >= 3;
  }

  function mentionsValue(text, value) {
    if (!hasIdentifier(value)) return false;
    return keyNorm(text).indexOf(keyNorm(value)) >= 0;
  }

  // Passages, never the whole source body. An identifier is the only automatic
  // handle; a row with no identifier uses its own attached source and its caption,
  // which is row evidence and not a cross-object identity claim.
  function passages(text, entity) {
    var pieces = String(text).split(/\n{2,}|(?<=[.!?])\s+(?=[A-Z])/).map(norm).filter(Boolean);
    function matching(value) {
      if (!value || norm(value).length < 3) return [];
      var pattern = new RegExp(escapeRegExp(norm(value)), 'i');
      return pieces.filter(function (piece) { return pattern.test(piece); });
    }
    if (hasIdentifier(entity.id)) return matching(entity.id).slice(0, 3);
    return matching(entity.label).slice(0, 3);
  }

  function entityEvidence(ctx, payload, entity) {
    var pool = collectSources(ctx, payload);
    var chunks = [];
    pool.forEach(function (source) {
      if (hasIdentifier(entity.id)) {
        if (!mentionsValue(source.text, entity.id)) return;
      } else {
        // No identifier: only the source attached to this row, and only its
        // passages that name this row. Never an unrelated source body.
        if ((entity.sourceIds || []).indexOf(source.id) < 0) return;
      }
      var slices = passages(source.text, entity);
      if (!slices.length) return;
      chunks.push('From “' + source.title + '”: ' + clip(slices.join(' '), MAX_PASSAGE));
    });
    return chunks;
  }

  // One passage per selected identifier, packed into at most MAX_SOURCES bounded
  // batches. Packing (not slicing) is what keeps every id represented: the old
  // slice could drop the 17th entity while still claiming it had evidence.
  function scopeEvidence(ctx, payload, entities) {
    var n = Math.max(entities.length, 1);
    var perEntity = Math.max(MIN_PER_ENTITY, Math.min(PER_ENTITY_CAP, Math.floor(120000 / n)));
    var chunks = [];

    entities.forEach(function (entity) {
      var caption = 'Selected: ' + clip(entity.label, 80) + (entity.id ? ' (' + clip(entity.id, 60) + ')' : '');
      if (entity.matched === false) {
        // A selected identity with no counterpart row here is still part of the
        // scope. Say exactly that: no row matched, so activity is unknown. No
        // activity is invented and nothing from the rest of the material is used.
        chunks.push({key: entity.key, gap: true,
          text: caption + ' — no matched row in this read; activity unknown.'});
        return;
      }
      var body = entityEvidence(ctx, payload, entity);
      if (!body.length) return;
      chunks.push({key: entity.key, gap: false,
        text: caption + ' — ' + clip(body.join(' '), perEntity)});
    });

    var batches = [];
    var current = [];
    var currentLength = 0;
    var total = 0;
    var included = Object.create(null);
    var withEvidence = Object.create(null);
    var omitted = [];

    function flush() {
      if (!current.length) return;
      batches.push(current.join('\n'));
      current = [];
      currentLength = 0;
    }

    chunks.forEach(function (chunk) {
      var length = chunk.text.length + 1;
      if (total + length > TOTAL_CAP) { omitted.push(chunk.key); return; }
      if (current.length && currentLength + length > BATCH_CAP) {
        flush();
        if (batches.length >= MAX_SOURCES) { omitted.push(chunk.key); return; }
      }
      current.push(chunk.text);
      currentLength += length;
      total += length;
      included[chunk.key] = true;
      if (!chunk.gap) withEvidence[chunk.key] = true;
    });
    flush();

    var sources = batches.slice(0, MAX_SOURCES).map(function (text, index) {
      return {
        id: 'sel-batch-' + (index + 1),
        title: batches.length > 1
          ? 'Selected entities (passages ' + (index + 1) + ' of ' + batches.length + ')'
          : 'Selected entities',
        text: text.slice(0, SOURCE_CAP)
      };
    });

    return {sources: sources, withEvidence: withEvidence, omitted: omitted, passages: included};
  }

  function entityLine(entity, index) {
    var id = entity.id ? ' [' + (entity.field || 'id') + ': ' + clip(entity.id, 40) + ']' : ' [row in the origin view]';
    return (index + 1) + '. ' + clip(entity.label, 48) + id;
  }

  function boundedList(items, render, max) {
    var out = items.slice(0, max).map(render);
    if (items.length > max) out.push('…and ' + (items.length - max) + ' more');
    return out.join(', ');
  }

  // The prompt has its own 4000-character request cap, so a large selection is
  // described, not enumerated. Every id still travels in the packed evidence and
  // in selection.entities; the model reads the identifiers from there.
  function scopeClause(entities, withoutEvidence, options) {
    var opts = options || {};
    var summary = entities.length > LIST_ALL;
    var parts = [
      'Focused selection — this question is only about the ' + entities.length
        + (entities.length === 1 ? ' entity' : ' entities') + ' below. Do not add or answer for any other entity.'
    ];
    if (summary) {
      var omitted = opts.omittedCount || 0;
      parts.push('All ' + entities.length + ' selected identifiers are listed in the attached selection evidence ('
        + (opts.sourceCount || 0) + ' bounded passage batch' + ((opts.sourceCount || 0) === 1 ? '' : 'es')
        + (omitted
          ? '; ' + omitted + ' could not be included within the request size limit and are marked unknown'
          : '')
        + '). Use only those identifiers.');
    } else {
      parts.push(entities.map(entityLine).join('\n'));
    }
    parts.push('Rules: the attached material is filtered to these entities only. '
      + 'If that material shows no activity evidence for an entity, answer “unknown” for it; '
      + 'do not report “never called” from missing evidence. Do not use entities outside this list.');

    var gaps = entities.filter(function (entity) { return entity.matched === false; });
    if (gaps.length) {
      parts.push('No matched row exists in this read for: '
        + boundedList(gaps, function (entity) {
          return entity.label + (entity.id ? ' (' + entity.id + ')' : '');
        }, 8)
        + '. Their activity is unknown; do not infer it from a missing row.');
    }
    var silent = withoutEvidence.filter(function (entity) { return entity.matched !== false; });
    if (silent.length) {
      parts.push('No evidence mentions: '
        + boundedList(silent, function (entity) {
          return entity.label + (entity.id ? ' (' + entity.id + ')' : '');
        }, 8)
        + '. Answer unknown for those.');
    }
    var text = parts.join('\n');
    var cap = Math.max(600, (opts.promptLength ? PROMPT_CAP - opts.promptLength : PROMPT_CAP));
    if (text.length > cap) {
      // Structural fallback, not a mid-sentence cut.
      text = [
        'Focused selection — this question is only about the ' + entities.length + ' selected entities.',
        'Every selected identifier is listed in the attached selection evidence. Use only those identifiers.',
        'Rules: if the material shows no activity evidence for an entity, answer “unknown”; '
          + 'do not report “never called” from missing evidence. Do not use entities outside this list.'
      ].join('\n');
    }
    return text;
  }

  function scopeRequest(ctx, payload) {
    var state = readState(ctx);
    if (!state.active || !state.entities.length) return payload;
    var base = payload && typeof payload === 'object' ? payload : {};
    var entities = state.entities.slice(0, MAX_ENTITIES);
    var scoped = scopeEvidence(ctx, base, entities);
    var evidence = scoped.sources;
    var withoutEvidence = entities.filter(function (entity) {
      return !scoped.withEvidence[entity.key];
    });
    var prompt = typeof base.prompt === 'string' ? base.prompt.trim() : '';
    var clause = scopeClause(entities, withoutEvidence, {
      promptLength: prompt.length,
      sourceCount: evidence.length,
      omittedCount: scoped.omitted.length
    });
    // Keep the whole prompt under the request's 4000-character cap. The scope is
    // authoritative; if a very long question leaves no room, the question head is
    // shortened rather than the scope being dropped.
    var room = 3990 - clause.length - 2;
    var head = prompt;
    if (head.length > room) head = room > 20 ? head.slice(0, room - 1) + '…' : '';

    return Object.assign({}, base, {
      prompt: (head ? head + '\n\n' : '') + clause,
      sources: evidence,
      // The scoped question carries its own entity proof. Free-text history can
      // mention a selected customer and an unrelated one in the same turn, so none
      // is sent.
      history: [],
      previous: null,
      selection: {
        version: VERSION,
        origin: state.origin,
        reviewed: state.reviewed,
        entities: entities.map(function (entity) {
          return {key: entity.key, id: entity.id, label: entity.label, field: entity.field, namespace: entity.namespace};
        }),
        withoutEvidence: withoutEvidence.map(function (entity) { return entity.label; }),
        unmatched: state.unmatched.slice(0, MAX_ENTITIES)
      }
    });
  }

  // ---------------------------------------------------------------------------
  // DOM
  // ---------------------------------------------------------------------------

  function doc() {
    return (window && window.document) || null;
  }

  function el(tag, props, text) {
    var documentRef = doc();
    if (!documentRef || typeof documentRef.createElement !== 'function') return null;
    var node = documentRef.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = String(value);
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'checked') node.checked = value === true;
        else if (key === 'value') node.value = String(value);
        else if (key === 'disabled') { if (value === true) node.setAttribute('disabled', ''); }
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function registry() {
    return (window && window.CanvasInteractions) || null;
  }

  function controlButton(label, onClick, extra) {
    var reg = registry();
    var props = extra || {};
    if (reg && typeof reg.button === 'function') {
      var made = reg.button(label, onClick);
      if (made) {
        Object.keys(props).forEach(function (key) {
          if (key === 'disabled' && props[key]) made.setAttribute('disabled', '');
          else if (key !== 'disabled') made.setAttribute(key, String(props[key]));
        });
        return made;
      }
    }
    var button = el('button', Object.assign({type: 'button'}, props), label);
    if (button && typeof onClick === 'function') button.addEventListener('click', onClick);
    return button;
  }

  function controlSelect(label, options, initial, onChange) {
    var reg = registry();
    if (reg && typeof reg.select === 'function') {
      var made = reg.select(label, options, initial, onChange);
      if (made) return made;
    }
    var wrap = el('label', {class: 'ls-field'});
    if (!wrap) return null;
    wrap.appendChild(el('span', {class: 'ls-field-label'}, label));
    var select = el('select', {class: 'ls-select'});
    (options || []).forEach(function (option) {
      var item = el('option', {value: option.value}, option.label);
      if (item) {
        item.value = option.value;
        if (option.value === initial) item.setAttribute('selected', '');
        select.appendChild(item);
      }
    });
    select.value = initial;
    select.addEventListener('change', function () { onChange(select.value); });
    wrap.appendChild(select);
    return wrap;
  }

  function statusLine(ctx, index, state) {
    var total = index.rows.length;
    var selected = state.active ? state.entities.length : 0;
    var missing = state.unmatched && state.unmatched.length ? ' · ' + state.unmatched.length + ' unmatched' : '';
    return selected
      ? selected + ' selected · ' + total + (total === 1 ? ' row' : ' rows') + ' here' + missing
      : total + (total === 1 ? ' row' : ' rows') + ' · nothing selected';
  }

  function entityCaption(entity, index) {
    var bits = [clip(entity.label, 60)];
    if (entity.id && keyNorm(entity.id) !== keyNorm(entity.label)) {
      bits.push('(' + (entity.field || 'id') + ' ' + clip(entity.id, 40) + ')');
    } else if (!entity.id) {
      bits.push('· no identifier in this view');
    }
    if (entity.granularity === 'group') bits.push('· group');
    return bits.join(' ');
  }

  // ---------------------------------------------------------------------------
  // The interaction surface
  // ---------------------------------------------------------------------------

  function available(ctx) {
    return Boolean(ctx && ctx.object && Array.isArray(ctx.object.rows) && ctx.object.rows.length
      && Array.isArray(ctx.object.fields) && ctx.object.fields.length);
  }

  function render(ctx, container) {
    if (!available(ctx)) return null;
    var index = entityIndex(ctx.object);
    var state = readState(ctx);
    var root = el('section', {
      class: 'ls-panel',
      'aria-label': 'Linked selection',
      'data-ls-feature': FEATURE
    });
    if (!root) return null;

    root.appendChild(el('h3', {class: 'ls-title'}, 'Linked selection'));
    root.appendChild(el('p', {class: 'ls-sub'},
      'Pick rows here, then follow the same identifiers on another saved view. Identity is the identifier column, not the name.'));

    var status = el('p', {class: 'ls-status', role: 'status', 'aria-live': 'polite'});
    root.appendChild(status);

    var carriedBox = el('div', {class: 'ls-carried'});
    var list = el('ul', {class: 'ls-list'});
    var valueHost = el('div', {class: 'ls-values'});
    var unmatchedBox = el('div', {class: 'ls-unmatched'});
    var scopeBox = el('div', {class: 'ls-scope'});
    var checkboxes = Object.create(null);
    var rowsByKey = Object.create(null);
    var brushBoxes = Object.create(null);
    var brushFieldCache = null;

    function paint() {
      var live = readState(ctx);
      var keys = keySet(live.entities);
      status.textContent = statusLine(ctx, index, live)
        + (live.origin && live.origin.recordId && live.origin.recordId !== (ctx.record && ctx.record.id)
          ? ' · following “' + live.origin.title + '”' : '')
        + (live.reviewed ? ' · reviewed identifier match' : '');
      Object.keys(checkboxes).forEach(function (key) {
        if (checkboxes[key]) checkboxes[key].checked = Boolean(keys[key]);
      });
      renderUnmatched(unmatchedBox, live.unmatched);
      renderScopePreview(scopeBox, ctx, live);
      if (root.setAttribute) {
        root.setAttribute('data-ls-selected', String(live.entities.length));
        root.setAttribute('data-ls-active', live.active ? 'true' : 'false');
      }
      paintBrush();
    }

    function toggle(key, on) {
      var next = toggleKey(ctx, index, key, on);
      paint();
      updateDecorations(ctx, next);
      return next;
    }

    // Row list. The caption carries the identifier, so two accounts with the same
    // display name are two visibly different checkboxes.
    index.entities.forEach(function (entity) {
      var key = entity.key;
      if (rowsByKey[key]) return;
      rowsByKey[key] = true;
      var group = index.byKey[key];
      var item = el('li', {class: 'ls-item', 'data-ls-key': key});
      var id = 'ls-pick-' + slug(key);
      var box = el('input', {type: 'checkbox', class: 'ls-checkbox', id: id,
        'data-ls-key': valueKey(entity), 'data-ls-entity-key': key});
      box.checked = Boolean(keySet(state.entities)[key]);
      checkboxes[key] = box;
      box.addEventListener('change', function () { toggle(key, box.checked); });
      item.appendChild(box);
      item.appendChild(el('label', {for: id, class: 'ls-item-label'}, entityCaption(entity, index)));
      if (group.rows.length > 1) item.appendChild(el('span', {class: 'ls-note'}, group.rows.length + ' rows'));
      if (entity.ambiguous) {
        item.appendChild(el('span', {class: 'ls-warn'},
          'no identifier here — this row can be selected, but not carried'));
      }
      list.appendChild(item);
    });
    root.appendChild(list);

    var tools = el('div', {class: 'ls-tools', role: 'group', 'aria-label': 'Selection actions'});
    tools.appendChild(controlButton('Select all', function () {
      var keys = Object.create(null);
      Object.keys(index.byKey).forEach(function (key) { keys[key] = true; });
      setSelection(ctx, index, keys, {origin: readState(ctx).origin});
      paint();
      updateDecorations(ctx, readState(ctx));
    }, {class: 'ls-btn'}));
    tools.appendChild(controlButton('Clear selection', function () {
      var next = clearSelection(ctx);
      paint();
      updateDecorations(ctx, next);
    }, {class: 'ls-btn'}));
    tools.appendChild(controlButton('Restore last', function () {
      var next = restoreSelection(ctx);
      paint();
      updateDecorations(ctx, next);
    }, {class: 'ls-btn', disabled: !state.restorable}));
    root.appendChild(tools);

    root.appendChild(carriedBox);
    function paintCarried() {
      if (carriedBox.replaceChildren) carriedBox.replaceChildren();
      else carriedBox.textContent = '';
      var candidate = newestCarried(ctx);
      if (!candidate || readState(ctx).active) return;
      var preview = mapSelection(index, candidate.state.entities);
      carriedBox.appendChild(el('p', {class: 'ls-carried-text'},
        candidate.state.entities.length + ' selected in “' + clip(candidate.title, 80) + '” · '
        + preview.matched.length + ' link here by identifier, '
        + (candidate.state.entities.length - preview.matched.length) + ' unmatched'));
      if (preview.matched.length) {
        carriedBox.appendChild(controlButton(
          'Follow this selection',
          function () {
            var next = followSelection(ctx, candidate);
            paint(); paintCarried(); updateDecorations(ctx, next);
          },
          {class: 'ls-btn ls-follow'}
        ));
      }
      if (preview.reviewable.length) {
        var review = el('div', {class: 'ls-review'});
        review.appendChild(el('p', {class: 'ls-carried-text'},
          preview.reviewable.length + ' selected id value'
          + (preview.reviewable.length === 1 ? '' : 's')
          + ' exists under a different identifier name. Nothing is linked until you confirm:'));
        var ul = el('ul', {class: 'ls-unmatched-list', 'aria-label': 'Proposed identifier matches'});
        preview.reviewable.slice(0, MAX_PREVIEW).forEach(function (entry) {
          ul.appendChild(el('li', null,
            clip(entry.label, 60) + ' (' + clip(entry.field, 40) + ' ' + clip(entry.id, 40) + ') → '
            + (entry.reviewable.field || 'id') + ' ' + entry.reviewable.value));
        });
        review.appendChild(ul);
        review.appendChild(controlButton(
          'Confirm this identifier match (' + preview.reviewable.length + ')',
          function () {
            var next = followSelection(ctx, candidate, {allowReviewed: true});
            paint(); paintCarried(); updateDecorations(ctx, next);
          },
          {class: 'ls-btn ls-review-confirm'}
        ));
        carriedBox.appendChild(review);
      }
    }
    paintCarried();

    // Cohort brush, in the same surface and the same selection.
    var brush = el('details', {class: 'ls-brush'});
    brush.appendChild(el('summary', null, 'Brush a cohort'));
    brush.appendChild(el('p', {class: 'ls-sub'},
      'Tick a group value to select every entity that carries it. Same selection, same following.'));
    var fieldHost = el('div', {class: 'ls-field-host'});
    brush.appendChild(fieldHost);
    brush.appendChild(valueHost);
    root.appendChild(brush);
    var brushField = brushFields(index)[0] || '';

    function paintBrushSelect() {
      if (fieldHost.replaceChildren) fieldHost.replaceChildren();
      else fieldHost.textContent = '';
      var fields = brushFields(index);
      if (!fields.length) return;
      if (fields.indexOf(brushField) < 0) brushField = fields[0];
      var select = controlSelect('Brush by', fields.map(function (field) {
        return {value: field, label: field};
      }), brushField, function (value) {
        brushField = value;
        paintBrush();
      });
      if (select) fieldHost.appendChild(select);
    }

    // Incremental so ticking one cohort does not rebuild the others (and keep
    // keyboard focus on the checkbox the operator just used).
    function paintBrush() {
      if (!valueHost || !brushField) return;
      if (brushFieldCache !== brushField) {
        if (valueHost.replaceChildren) valueHost.replaceChildren();
        else valueHost.textContent = '';
        brushBoxes = Object.create(null);
        brushFieldCache = brushField;
      }
      var position = index.fields.indexOf(brushField);
      var buckets = Object.create(null);
      index.entities.forEach(function (entity) {
        var row = index.rows[entity.row];
        var value = norm(row && row.cells ? row.cells[position] : '');
        if (!value) return;
        if (!buckets[value]) buckets[value] = {rows: [], keys: Object.create(null)};
        buckets[value].rows.push(entity.row);
        buckets[value].keys[entity.key] = true;
      });
      var liveKeys = keySet(readState(ctx).entities);
      Object.keys(buckets).forEach(function (value) {
        var entry = brushBoxes[value];
        if (!entry) {
          var item = el('label', {class: 'ls-value'});
          var box = el('input', {type: 'checkbox', class: 'ls-value-box', 'data-ls-value': value});
          var keys = buckets[value].keys;
          box.addEventListener('change', function () {
            var current = readState(ctx);
            var selected = keySet(current.entities);
            Object.keys(keys).forEach(function (key) {
              if (box.checked) selected[key] = true;
              else delete selected[key];
            });
            var next = setSelection(ctx, index, selected, {
              origin: current.origin, onlySelected: current.onlySelected, reviewed: current.reviewed
            });
            paint();
            updateDecorations(ctx, next);
          });
          item.appendChild(box);
          item.appendChild(el('span', {class: 'ls-value-label'}, value + ' · ' + buckets[value].rows.length));
          valueHost.appendChild(item);
          entry = brushBoxes[value] = {box: box, item: item, keys: keys};
        }
        entry.box.checked = Object.keys(entry.keys).length > 0
          && Object.keys(entry.keys).every(function (key) { return liveKeys[key]; });
      });
      Object.keys(brushBoxes).forEach(function (value) {
        if (buckets[value]) return;
        var entry = brushBoxes[value];
        if (entry.item && typeof entry.item.remove === 'function') entry.item.remove();
        delete brushBoxes[value];
      });
    }

    root.appendChild(unmatchedBox);
    root.appendChild(scopeBox);
    paintBrushSelect();
    paint();

    if (doc() && typeof doc().addEventListener === 'function') {
      doc().addEventListener('canvas-linked-selection', function () {
        if (root.isConnected === false) return;
        paint();
        paintCarried();
      });
    }

    if (container && typeof container.appendChild === 'function' && container !== root) {
      container.appendChild(root);
    }
    return root;
  }

  function brushFields(index) {
    return index.fields.filter(function (name) {
      var position = index.fields.indexOf(name);
      var values = Object.create(null);
      index.rows.forEach(function (row) {
        var value = norm(row && row.cells ? row.cells[position] : '');
        if (value) values[value] = true;
      });
      var count = Object.keys(values).length;
      return count >= 2 && count <= 24;
    });
  }

  function renderUnmatched(box, unmatched) {
    if (!box) return;
    if (box.replaceChildren) box.replaceChildren();
    else box.textContent = '';
    if (!unmatched || !unmatched.length) return;
    box.appendChild(el('p', {class: 'ls-unmatched-head'},
      unmatched.length + ' selected ' + (unmatched.length === 1 ? 'entity has' : 'entities have')
      + ' no row here. They stay visible:'));
    var list = el('ul', {class: 'ls-unmatched-list', 'aria-label': 'Unmatched selected entities'});
    unmatched.slice(0, MAX_ENTITIES).forEach(function (entry) {
      list.appendChild(el('li', null,
        clip(entry.label, 80) + (entry.id ? ' (' + clip(entry.id, 40) + ')' : '') + ' — ' + entry.reason));
    });
    box.appendChild(list);
  }

  function renderScopePreview(box, ctx, state) {
    if (!box) return;
    if (box.replaceChildren) box.replaceChildren();
    else box.textContent = '';
    if (!state.active || !state.entities.length) return;
    var preview = scopeRequest(ctx, {prompt: '', sources: [], history: [], previous: null});
    var details = el('details', {class: 'ls-scope-details'});
    details.appendChild(el('summary', null, 'What the next question will be scoped to'));
    details.appendChild(el('pre', {class: 'ls-scope-pre'}, preview.prompt));
    details.appendChild(el('p', {class: 'ls-note'},
      preview.sources.length + ' selected-entity passage' + (preview.sources.length === 1 ? '' : 's')
      + ' · unrelated history and the previous object are dropped'));
    box.appendChild(details);
  }

  // ---------------------------------------------------------------------------
  // Row gesture: a native checkbox per row, so Space works without a pointer.
  // ---------------------------------------------------------------------------

  function decorate(ctx, panel) {
    if (!ctx || !ctx.object || !panel || typeof panel.querySelectorAll !== 'function') return;
    if (typeof ctx.record !== 'object' || typeof ctx.rev !== 'object') return;
    var index = entityIndex(ctx.object);
    if (!index.rows.length) return;

    var existing = typeof panel.querySelector === 'function' ? panel.querySelector('.ls-toolbar') : null;
    if (existing && typeof existing.remove === 'function') existing.remove();

    var rows = Array.prototype.slice.call(panel.querySelectorAll('[data-row]'));
    if (rows.length !== index.rows.length) rows = [];

    var state = readState(ctx);
    var toolbar = buildToolbar(ctx, index, state);
    var first = panel.firstChild || null;
    if (typeof panel.insertBefore === 'function') panel.insertBefore(toolbar, first);
    else panel.appendChild(toolbar);

    if (!rows.length) return;

    var isTableRow = String(rows[0].tagName || '').toUpperCase() === 'TR';
    if (isTableRow) markHeadCell(rows[0]);

    var selectedKeys = keySet(state.entities);
    rows.forEach(function (rowNode, rowIndex) {
      var entity = index.entities[rowIndex];
      if (!entity) return;
      var box = typeof rowNode.querySelector === 'function' ? rowNode.querySelector('[data-ls-row]') : null;
      if (!box) {
        box = el('input', {
          type: 'checkbox',
          class: 'ls-row-check',
          id: 'ls-deco-' + rowIndex + '-' + slug(entity.key),
          'data-ls-row': String(rowIndex),
          'data-ls-key': valueKey(entity),
          'data-ls-entity-key': entity.key,
          'aria-label': 'Select ' + entityCaption(entity, index)
        });
        box.addEventListener('change', function () {
          toggleKey(ctx, index, entity.key, box.checked);
          syncRows(ctx, panel, index, readState(ctx));
          redrawToolbar(ctx, panel, index);
        });
        var cell = isTableRow && rowNode.children && rowNode.children.length ? rowNode.children[0] : null;
        if (cell && typeof cell.insertBefore === 'function') {
          var wrap = el('span', {class: 'ls-row-cell'});
          wrap.appendChild(box);
          cell.insertBefore(wrap, cell.firstChild || null);
        } else if (typeof rowNode.insertBefore === 'function') {
          rowNode.insertBefore(box, rowNode.firstChild || null);
        }
      }
      box.checked = Boolean(selectedKeys[entity.key]);
    });

    applyOnlySelected(ctx, panel, index, readState(ctx));
  }

  // Each row's checkbox goes into that row's first cell, beside the row number, so the
  // selection column is the table's first column. Its header is marked, not joined by a new
  // cell: an extra header cell would sit every header one column away from its values.
  function markHeadCell(firstRow) {
    var table = firstRow;
    var guard = 0;
    while (table && String(table.tagName || '').toUpperCase() !== 'TABLE' && guard < 8) {
      table = table.parentNode;
      guard += 1;
    }
    if (!table || String(table.tagName || '').toUpperCase() !== 'TABLE') return;
    var head = null;
    for (var i = 0; i < (table.children || []).length; i += 1) {
      if (String(table.children[i].tagName || '').toUpperCase() === 'THEAD') { head = table.children[i]; break; }
    }
    var headRow = head && head.children && head.children[0];
    var cell = headRow && headRow.children && headRow.children[0];
    if (!cell) return;
    var name = String(cell.className || '');
    if ((' ' + name + ' ').indexOf(' ls-col-head ') < 0) cell.className = name ? name + ' ls-col-head' : 'ls-col-head';
  }

  function buildToolbar(ctx, index, state) {
    var bar = el('div', {class: 'ls-toolbar', role: 'group', 'aria-label': 'Selection'});
    bar.appendChild(el('span', {class: 'ls-toolbar-count', role: 'status', 'aria-live': 'polite'},
      statusLine(ctx, index, state)));
    var candidate = !state.active ? newestCarried(ctx) : null;
    var preview = candidate ? mapSelection(index, candidate.state.entities) : null;

    function refresh() {
      if (typeof ctx.refresh === 'function') { ctx.refresh(); return; }
      var panel = findPanel(ctx);
      syncRows(ctx, panel, index, readState(ctx));
      syncToolbar(ctx, panel, bar, readState(ctx));
    }

    if (candidate && preview && preview.matched.length) {
      bar.appendChild(controlButton('Follow this selection', function () {
        followSelection(ctx, candidate);
        refresh();
      }, {class: 'ls-btn ls-follow'}));
    }
    if (candidate && preview && preview.reviewable.length && !preview.matched.length) {
      bar.appendChild(controlButton('Confirm identifier match (' + preview.reviewable.length + ')', function () {
        followSelection(ctx, candidate, {allowReviewed: true});
        refresh();
      }, {class: 'ls-btn'}));
    }
    if (candidate && preview && !preview.matched.length && !preview.reviewable.length) {
      bar.appendChild(el('span', {class: 'ls-note'}, 'This view cannot link that selection: no shared identifier.'));
    }
    if (state.active) {
      bar.appendChild(controlButton('Clear selection', function () {
        clearSelection(ctx);
        refresh();
      }, {class: 'ls-btn'}));
    }
    if (state.restorable) {
      bar.appendChild(controlButton('Restore last', function () {
        restoreSelection(ctx);
        refresh();
      }, {class: 'ls-btn'}));
    }
    var only = el('label', {class: 'ls-only'});
    var box = el('input', {type: 'checkbox', class: 'ls-only-box', 'data-ls-only': '1'});
    box.checked = state.active && state.onlySelected && Boolean(state.origin)
      && state.origin.recordId !== (ctx.record && ctx.record.id);
    box.addEventListener('change', function () {
      var live = readState(ctx);
      live.onlySelected = box.checked;
      writeState(ctx, live);
      applyOnlySelected(ctx, findPanel(ctx), index, readState(ctx));
    });
    only.appendChild(box);
    only.appendChild(el('span', null, 'Only selected rows'));
    bar.appendChild(only);
    return bar;
  }

  function findPanel(ctx) {
    var documentRef = doc();
    if (!documentRef || typeof documentRef.getElementById !== 'function') return null;
    return documentRef.getElementById('object-panel');
  }

  function syncToolbar(ctx, panel, bar, state) {
    if (!bar || !bar.children) return;
    var count = bar.children[0];
    if (count && count.textContent !== undefined) {
      count.textContent = statusLine(ctx, entityIndex(ctx.object), state);
    }
  }

  function syncRows(ctx, panel, index, state) {
    if (!panel || typeof panel.querySelectorAll !== 'function') return;
    state = state || readState(ctx);
    var keys = keySet(state.entities);
    Array.prototype.slice.call(panel.querySelectorAll('[data-ls-row]')).forEach(function (box) {
      var rowIndex = Number(box.getAttribute('data-ls-row'));
      var entity = index.entities[rowIndex];
      if (entity) box.checked = Boolean(keys[entity.key]);
    });
    applyOnlySelected(ctx, panel, index, state);
  }

  function applyOnlySelected(ctx, panel, index, state) {
    if (!panel || typeof panel.querySelectorAll !== 'function') return;
    var covered = selectedRows(ctx, index);
    var following = state.active && state.onlySelected && Object.keys(covered).length > 0;
    Array.prototype.slice.call(panel.querySelectorAll('[data-row]')).forEach(function (rowNode) {
      var rowIndex = Number(rowNode.getAttribute('data-row'));
      var hide = following && !covered[rowIndex];
      if (hide) rowNode.setAttribute('hidden', '');
      else rowNode.removeAttribute('hidden');
      rowNode.className = toggleClass(rowNode.className, 'ls-row-dim', hide);
    });
    if (panel.setAttribute) {
      panel.setAttribute('data-ls-following', following ? 'true' : 'false');
      panel.setAttribute('data-ls-selected', String(state.active ? state.entities.length : 0));
    }
  }

  function toggleClass(className, name, on) {
    var list = String(className || '').split(/\s+/).filter(Boolean).filter(function (part) { return part !== name; });
    if (on) list.push(name);
    return list.join(' ');
  }

  function redrawToolbar(ctx, panel, index) {
    if (!panel || typeof panel.querySelector !== 'function') return;
    var old = panel.querySelector('.ls-toolbar');
    var bar = buildToolbar(ctx, index, readState(ctx));
    if (!bar) return;
    if (old && old.parentNode && typeof old.parentNode.insertBefore === 'function') {
      old.parentNode.insertBefore(bar, old);
      if (typeof old.remove === 'function') old.remove();
    } else if (typeof panel.insertBefore === 'function') {
      panel.insertBefore(bar, panel.firstChild || null);
    }
  }

  function updateDecorations(ctx, state) {
    var panel = findPanel(ctx);
    if (!panel) return;
    var index = entityIndex(ctx.object);
    syncRows(ctx, panel, index, state);
    redrawToolbar(ctx, panel, index);
  }

  // ---------------------------------------------------------------------------
  // Hooks and registration
  // ---------------------------------------------------------------------------

  function onEdit(ctx, change) {
    if (!ctx || !change || !ctx.object) return;
    var state = readState(ctx);
    if (!state.active) return;
    var rowIndex = change.rowIndex;
    if (!Number.isInteger(rowIndex) || rowIndex < 0) return;
    var index = entityIndex(ctx.object);
    var entity = index.entities[rowIndex];
    if (!entity) return;
    var touched = state.entities.filter(function (entry) {
      return entry.rows && entry.rows.indexOf(rowIndex) >= 0;
    });
    if (!touched.length) return;
    var field = String(change.field || '');
    // Any edit that changes how this row is addressed (the identifier, or the row
    // anchor when there is none) re-keys the selection onto the row the operator
    // chose, instead of leaving it pointing at a value that no longer exists.
    if (field === index.idField || !index.idField) {
      var keys = keySet(state.entities);
      touched.forEach(function (entry) {
        delete keys[entry.key];
        if (index.byKey[entity.key]) keys[entity.key] = true;
      });
      setSelection(ctx, index, keys, {
        origin: state.origin,
        onlySelected: state.onlySelected,
        reviewed: state.reviewed,
        unmatched: state.unmatched
      });
      if (typeof ctx.refresh === 'function') ctx.refresh();
    }
  }

  function onRevision(ctx) {
    var state = readState(ctx);
    if (!state.active || !state.entities.length) return;
    var index = entityIndex(ctx.object);
    var changed = false;
    var entities = state.entities.map(function (entity) {
      var group = index.byKey[entity.key];
      var rows = group ? group.rows.slice() : [];
      var matched = Boolean(group && rows.length);
      var reason = matched ? '' : (entity.reason || 'no matched row in this revision; activity unknown');
      if (matched !== (entity.matched === true) || String(rows) !== String(entity.rows)
        || reason !== (entity.reason || '')) changed = true;
      var next = Object.assign({}, entity, {rows: rows, matched: matched, reason: reason});
      if (matched) next.sourceIds = unionSourceIds(rows, index);
      return next;
    });
    if (!changed) return;
    writeState(ctx, {
      version: VERSION,
      active: entities.length > 0,
      origin: state.origin,
      entities: entities,
      unmatched: unmatchedFromEntities(entities),
      onlySelected: state.onlySelected,
      reviewed: state.reviewed,
      restorable: state.restorable,
      updatedAt: ''
    });
    if (typeof ctx.refresh === 'function') ctx.refresh();
  }

  var registration = {
    id: FEATURE,
    title: 'Linked selection',
    available: available,
    render: render,
    decorate: decorate,
    scopeRequest: scopeRequest,
    scopeActive: function (ctx) { return !!(ctx && ctx.rev && readState(ctx).active); },
    onEdit: onEdit,
    onRevision: onRevision
  };

  function registerAll(reg) {
    if (!reg || typeof reg.register !== 'function') return false;
    reg.register(registration);
    return true;
  }

  var api = {
    version: VERSION,
    feature: FEATURE,
    registrations: [registration],
    registerAll: registerAll,
    available: available,
    entityIndex: entityIndex,
    mapSelection: mapSelection,
    readState: readState,
    sanitizeState: sanitizeState,
    sanitize: sanitizeState,
    writeState: writeState,
    setSelection: setSelection,
    toggleKey: toggleKey,
    clearSelection: clearSelection,
    restoreSelection: restoreSelection,
    followSelection: followSelection,
    selectedRows: selectedRows,
    carriedCandidates: carriedCandidates,
    newestCarried: newestCarried,
    scopeRequest: scopeRequest,
    render: render,
    decorate: decorate,
    state: function state(ctx) {
      var live = readState(ctx);
      return {
        active: live.active,
        reviewed: live.reviewed,
        entities: live.entities.map(function (entity) {
          return {key: entity.key, id: entity.id, namespace: entity.namespace,
            label: entity.label, matched: entity.matched === true,
            reason: entity.reason || '', rows: (entity.rows || []).slice()};
        }),
        unmatched: live.unmatched.slice(),
        origin: live.origin
      };
    }
  };

  if (window) window.CanvasLinkedSelection = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  registerAll(registry());
}(typeof window !== 'undefined' ? window : {}));
