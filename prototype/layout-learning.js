/* Operator layout learning for the saved-object workspace.
 *
 * The gap this fills: an operator explicitly arranges the same layout on two
 * separate saved results, and nothing offers that layout on the next table with
 * the same shape. This module reads past revisions (no second log), proposes the
 * repeated layout once, and hands the decision to the operator.
 *
 * Every observation is an explicit choice the host recorded, never an inference:
 * a revision counts only when it carries `layoutChoice === true`, which the host
 * sets when the operator deliberately designed a view for that result. A view
 * that arrived from a saved preference, a continuation, or a program-generated
 * default has no marker and is ignored. Revisions of one result count once, and
 * only the latest marked revision of a result counts at all, so a later change of
 * mind supersedes an earlier layout.
 *
 * API (classic script, no imports, no network, no writes of its own):
 *   window.CanvasLayoutLearning.suggest(records, currentRecordId, object, options)
 *       -> suggestion | null
 *       `records` is the workspace's saved objects, `currentRecordId` the open one,
 *       `object` the work object now on screen (fields, rows, columns, viewSpec).
 *       A suggestion appears only when >=2 distinct saved objects carry the same
 *       marked layout, the open object is newer than all of them, its full
 *       field/kind set matches them, it has no view of its own, no saved
 *       preference already covers it, and this object has not dismissed it.
 *   CanvasLayoutLearning.render(suggestion, {object, document, focus, returnFocus,
 *       onApprove, onDismiss}) -> HTMLElement | null
 *       `object` is the result on screen, so the Use button can apply the view.
 *       `focus` is opt-in: the suggestion never takes the caret from the composer
 *       unless the host asks. On either choice focus moves to `returnFocus` (or to
 *       the outcome message), never to a button that no longer exists.
 *   CanvasLayoutLearning.apply(suggestion, object)
 *       -> {applied, saved, spec} | {applied:false, reason}
 *       Writes the validated spec onto `object.viewSpec` and calls the existing
 *       window.CanvasViews.savePreference(object). It copies no cells.
 *   CanvasLayoutLearning.focusOffer(box)           -> boolean
 *       Call after appending the offer, and only when the operator is not typing.
 *   CanvasLayoutLearning.observe(records)          -> observations (read only)
 *   CanvasLayoutLearning.schemaSignature(object)   -> full field/kind signature
 *   CanvasLayoutLearning.dismissKey(suggestion)    -> the value to persist
 *
 * Persisted state owned by the host, never by this file:
 *   revision.layoutChoice = true                  explicit view design on a result
 *   record.layoutDismissed = <dismissKey>         "Not now" for that result
 *   localStorage 'canvas-views.preferences.v1'    written only by CanvasViews
 *
 * Deliberately not learned: the `document` and `checklist` kinds. Their spec names
 * no field, so they are a property of the object's schema rather than a choice
 * this module can attribute to the operator.
 *
 * Limits: a suggestion needs at least two distinct results and one shared layout;
 * only the last 20 revisions of a result survive the workspace, so evidence older
 * than that is gone; saved preferences are capped at 12 by canvas-views.js.
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var MARKER = 'layoutChoice';
  var DISMISS_FIELD = 'layoutDismissed';
  // Only kinds whose spec names fields: board, chart, explorer.
  var LEARNABLE_KINDS = ['board', 'chart', 'explorer'];
  var SPEC_KINDS = ['board', 'chart', 'explorer', 'document', 'checklist'];
  var MIN_EVIDENCE = 2;

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  function text(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function fieldKey(field) {
    return text(field).trim().toLowerCase();
  }

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function fieldIndex(object) {
    var map = new Map();
    (object && Array.isArray(object.fields) ? object.fields : []).forEach(function (field) {
      var key = fieldKey(field);
      if (key && !map.has(key)) map.set(key, {name: text(field).trim(), index: map.size});
    });
    return map;
  }

  // A field's kind comes from the object's own column metadata; a field without
  // metadata is a sourced field, exactly as canvas-views.js reads it.
  function kindOf(object, field) {
    var key = fieldKey(field);
    var columns = object && Array.isArray(object.columns) ? object.columns : [];
    for (var i = 0; i < columns.length; i += 1) {
      if (columns[i] && fieldKey(columns[i].field) === key) return text(columns[i].kind) || 'sourced';
    }
    return 'sourced';
  }

  function fieldsOf(object) {
    return object && Array.isArray(object.fields) ? object.fields : [];
  }

  // -------------------------------------------------------------------------
  // Schema identity: the full field/kind set, order independent
  // -------------------------------------------------------------------------

  function schemaSignature(object) {
    var index = fieldIndex(object);
    if (!index.size) return '';
    return Array.from(index.keys()).sort().map(function (key) {
      return key + ':' + kindOf(object, key);
    }).join('|');
  }

  // -------------------------------------------------------------------------
  // Spec identity and validation against one object
  // -------------------------------------------------------------------------

  function resolveList(index, values) {
    var out = [];
    var seen = new Set();
    (Array.isArray(values) ? values : []).forEach(function (field) {
      var hit = index.get(fieldKey(field));
      if (hit && !seen.has(fieldKey(hit.name))) {
        seen.add(fieldKey(hit.name));
        out.push(hit.name);
      }
    });
    return out;
  }

  /* Resolve a stored spec onto an object, using the object's own field names.
     Returns null when any bound field is missing, so a layout is never half
     applied. The result is the same small declarative shape canvas-views.js
     validates: nothing here executes or invents a value. */
  function usableSpec(spec, object) {
    if (!isObject(spec) || SPEC_KINDS.indexOf(spec.kind) === -1) return null;
    if (!fieldsOf(object).length) return null;
    if (spec.kind === 'document' || spec.kind === 'checklist') {
      return {version: VERSION, kind: spec.kind};
    }
    var index = fieldIndex(object);
    if (spec.kind === 'board' || spec.kind === 'chart') {
      var group = index.get(fieldKey(spec.groupBy));
      if (!group) return null;
      return {version: VERSION, kind: spec.kind, groupBy: group.name};
    }
    var columns = resolveList(index, spec.columns);
    var facets = resolveList(index, spec.facets);
    // Every named column and facet must still exist: fewer of them is a different
    // layout, and this module must not propose a degraded one.
    var wanted = (Array.isArray(spec.columns) ? spec.columns.length : 0)
      + (Array.isArray(spec.facets) ? spec.facets.length : 0);
    if (!columns.length || columns.length + facets.length !== wanted) return null;
    return {version: VERSION, kind: 'explorer', columns: columns, facets: facets};
  }

  function specKey(spec) {
    if (!spec) return '';
    if (spec.kind === 'board' || spec.kind === 'chart') {
      return spec.kind + '|' + fieldKey(spec.groupBy);
    }
    if (spec.kind === 'explorer') {
      return 'explorer|' + (spec.columns || []).map(fieldKey).join(',')
        + '|' + (spec.facets || []).map(fieldKey).join(',');
    }
    return spec.kind + '|';
  }

  // The fields a spec reads. A document or checklist reads every field of the
  // result it was saved on, so its whole field set is bound.
  function boundFields(spec, object) {
    if (spec.kind === 'document' || spec.kind === 'checklist') return fieldsOf(object).slice();
    var out = [];
    [spec.groupBy].concat(spec.columns || [], spec.facets || []).forEach(function (field) {
      if (field && !out.some(function (name) { return fieldKey(name) === fieldKey(field); })) {
        out.push(field);
      }
    });
    return out;
  }

  // -------------------------------------------------------------------------
  // Reading past revisions (the only observation source)
  // -------------------------------------------------------------------------

  function displayName(record, revision) {
    var name = text(record && record.name).trim();
    if (name) return name;
    var title = text(revision && revision.object && revision.object.title).trim();
    return title || 'an untitled result';
  }

  function choiceSpec(revision) {
    if (!isObject(revision)) return null;
    if (revision.viewSpec !== undefined) return revision.viewSpec;
    return revision.object ? revision.object.viewSpec : null;
  }

  function latestChoice(record) {
    var revisions = record && Array.isArray(record.revisions) ? record.revisions : [];
    for (var i = revisions.length - 1; i >= 0; i -= 1) {
      var revision = revisions[i];
      if (!isObject(revision)) continue;
      if (revision[MARKER] !== true) continue;
      if (!isObject(revision.object)) continue;
      // The workspace keeps a revision's spec on the object it drew
      // (revision.object.viewSpec); a revision-level copy is accepted too.
      var spec = revision.viewSpec !== undefined ? revision.viewSpec : revision.object.viewSpec;
      if (!usableSpec(spec, revision.object)) continue;
      return {revision: revision, index: i};
    }
    return null;
  }

  function stamp(value) {
    if (typeof value !== 'string' || !value) return NaN;
    var parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function observe(records) {
    var out = [];
    (Array.isArray(records) ? records : []).forEach(function (record) {
      if (!isObject(record) || !text(record.id)) return;
      var pick = latestChoice(record);
      if (!pick) return;
      var object = pick.revision.object;
      var spec = usableSpec(choiceSpec(pick.revision), object);
      if (!spec || LEARNABLE_KINDS.indexOf(spec.kind) === -1) return;
      out.push({
        recordId: text(record.id),
        name: displayName(record, pick.revision),
        at: text(pick.revision.at) || text(record.updatedAt),
        revisionIndex: pick.index,
        spec: spec,
        key: specKey(spec),
        schema: schemaSignature(object),
        bound: boundFields(spec, object).map(function (field) {
          return {key: fieldKey(field), kind: kindOf(object, field)};
        })
      });
    });
    return out;
  }

  // -------------------------------------------------------------------------
  // Compatibility and ordering
  // -------------------------------------------------------------------------

  function compatibleBound(observation, object) {
    var index = fieldIndex(object);
    return observation.bound.every(function (bound) {
      var hit = index.get(bound.key);
      return Boolean(hit) && kindOf(object, hit.name) === bound.kind;
    });
  }

  function compatible(observation, object, currentSchema, mode) {
    if (mode !== 'bound' && observation.schema !== currentSchema) return false;
    return compatibleBound(observation, object);
  }

  /* The open object must be newer than every result it learned from. ISO stamps
     decide when they exist; otherwise the workspace's own list order is used,
     where the newest saved result comes first. */
  function laterThan(records, currentStamp, observation, currentPosition) {
    var mine = stamp(observation.at);
    if (Number.isFinite(currentStamp) && Number.isFinite(mine)) return currentStamp > mine;
    if (currentPosition < 0) return true;
    var theirs = records.findIndex(function (record) { return text(record && record.id) === observation.recordId; });
    return theirs < 0 || currentPosition < theirs;
  }

  function newestStamp(record, object) {
    var candidates = [
      record && record.updatedAt,
      record && record.createdAt,
      object && object.createdAt
    ];
    var revisions = record && Array.isArray(record.revisions) ? record.revisions : [];
    var last = revisions[revisions.length - 1];
    if (last && last.at) candidates.push(last.at);
    var newest = NaN;
    candidates.forEach(function (value) {
      var parsed = stamp(value);
      if (Number.isFinite(parsed) && (!Number.isFinite(newest) || parsed > newest)) newest = parsed;
    });
    return newest;
  }

  // -------------------------------------------------------------------------
  // Dismissal (per saved result, persisted by the host on that record)
  // -------------------------------------------------------------------------

  function dismissKey(suggestion) {
    return suggestion && suggestion.key ? suggestion.key : '';
  }

  function isDismissed(record, key) {
    if (!isObject(record) || !key) return false;
    var stored = record[DISMISS_FIELD];
    if (Array.isArray(stored)) return stored.map(String).indexOf(key) !== -1;
    return text(stored) === key;
  }

  // -------------------------------------------------------------------------
  // Proposing
  // -------------------------------------------------------------------------

  function fieldList(spec) {
    if (spec.kind === 'explorer') return (spec.columns || []).join(', ');
    return spec.groupBy;
  }

  function layoutWords(spec) {
    if (spec.kind === 'board') return 'a board grouped by ' + spec.groupBy;
    if (spec.kind === 'chart') return 'a count chart grouped by ' + spec.groupBy;
    return 'an explorer with ' + fieldList(spec);
  }

  function joinNames(names) {
    if (names.length <= 1) return names.join('');
    if (names.length === 2) return names[0] + ' and ' + names[1];
    return names.slice(0, -1).join(', ') + ', and ' + names[names.length - 1];
  }

  function describe(spec, evidence) {
    var names = evidence.map(function (item) { return '\u201c' + item.name + '\u201d'; });
    return 'You chose ' + layoutWords(spec) + ' on ' + joinNames(names) + '.';
  }

  function suggest(records, currentRecordId, object, options) {
    options = isObject(options) ? options : {};
    var list = Array.isArray(records) ? records : [];
    if (!isObject(object) || !Array.isArray(object.rows) || !fieldsOf(object).length) return null;
    // An explicit view, or one already applied from a saved preference, wins.
    if (object.viewSpec !== null && object.viewSpec !== undefined) return null;

    var currentSchema = schemaSignature(object);
    if (!currentSchema) return null;

    var currentId = text(currentRecordId);
    var current = list.find(function (record) { return text(record && record.id) === currentId; }) || null;
    // A saved preference already covers this shape: nothing to ask. If it existed
    // the host's own preferred() path would have applied it.
    if (global.CanvasViews && typeof global.CanvasViews.preferenceFor === 'function') {
      if (global.CanvasViews.preferenceFor(object)) return null;
    }

    var observed = observe(list).filter(function (item) { return item.recordId !== currentId; });
    if (observed.length < MIN_EVIDENCE) return null;

    var mode = options.schemaMatch === 'bound' ? 'bound' : 'full';
    var currentStamp = Number.isFinite(stamp(options.now)) ? stamp(options.now) : newestStamp(current, object);
    var currentPosition = list.findIndex(function (record) { return text(record && record.id) === currentId; });

    var groups = new Map();
    observed.forEach(function (item) {
      if (!groups.has(item.key)) groups.set(item.key, []);
      groups.get(item.key).push(item);
    });

    var candidates = [];
    groups.forEach(function (items, key) {
      // One observation per saved result: repeated revisions are one choice.
      var byRecord = new Map();
      items.forEach(function (item) {
        if (!byRecord.has(item.recordId)) byRecord.set(item.recordId, item);
      });
      var pool = Array.from(byRecord.values());
      if (pool.length < MIN_EVIDENCE) return;
      if (isDismissed(current, key)) return;
      if (pool.some(function (item) { return !compatible(item, object, currentSchema, mode); })) return;
      if (pool.some(function (item) { return !laterThan(list, currentStamp, item, currentPosition); })) return;

      pool.sort(function (a, b) {
        var left = stamp(a.at);
        var right = stamp(b.at);
        if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return right - left;
        return b.revisionIndex - a.revisionIndex;
      });
      candidates.push({
        kind: 'layout',
        key: key,
        spec: pool[0].spec,
        evidence: pool.map(function (item) {
          return {recordId: item.recordId, name: item.name, at: item.at, revisionIndex: item.revisionIndex};
        }),
        schema: currentSchema,
        summary: describe(pool[0].spec, pool)
      });
    });

    if (!candidates.length) return null;
    candidates.sort(function (a, b) {
      if (b.evidence.length !== a.evidence.length) return b.evidence.length - a.evidence.length;
      var left = stamp(a.evidence[0].at);
      var right = stamp(b.evidence[0].at);
      if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return right - left;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    var best = candidates[0];
    best.title = 'Use the same layout here?';
    best.count = best.evidence.length;
    return best;
  }

  // -------------------------------------------------------------------------
  // Applying: the existing preference store does the remembering
  // -------------------------------------------------------------------------

  function apply(suggestion, object) {
    if (!isObject(suggestion) || !isObject(suggestion.spec)) {
      return {applied: false, saved: false, reason: 'There is no layout to apply.'};
    }
    if (!isObject(object)) {
      return {applied: false, saved: false, reason: 'The open result is missing.'};
    }
    if (object.viewSpec !== null && object.viewSpec !== undefined) {
      return {applied: false, saved: false, reason: 'This result already shows a view.'};
    }
    var spec = usableSpec(suggestion.spec, object);
    if (!spec) {
      return {applied: false, saved: false, reason: 'This result does not have the fields that layout needs.'};
    }
    object.viewSpec = spec;
    var saved = false;
    if (global.CanvasViews && typeof global.CanvasViews.savePreference === 'function') {
      saved = Boolean(global.CanvasViews.savePreference(object));
    }
    return {applied: true, saved: saved, spec: spec};
  }

  // -------------------------------------------------------------------------
  // Rendering (plain DOM; the host decides where it goes)
  // -------------------------------------------------------------------------

  function render(suggestion, options) {
    options = isObject(options) ? options : {};
    var doc = options.document || global.document;
    if (!doc || !isObject(suggestion) || typeof doc.createElement !== 'function') return null;

    function node(tag, className, content) {
      var element = doc.createElement(tag);
      if (className) element.className = className;
      if (content !== undefined) element.textContent = content;
      return element;
    }

    var box = node('aside', 'lx-suggest');
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Repeated layout');
    var status = node('p', 'lx-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    box.appendChild(node('p', 'lx-title', suggestion.title || 'Use the same layout here?'));
    box.appendChild(node('p', 'lx-detail', suggestion.summary || ''));

    var actions = node('div', 'lx-actions');
    var use = node('button', 'lx-use', 'Use this layout');
    use.setAttribute('type', 'button');
    use.setAttribute('aria-label', 'Use this layout and save it in this browser');
    var dismiss = node('button', 'lx-dismiss', 'Not now');
    dismiss.setAttribute('type', 'button');
    dismiss.setAttribute('aria-label', 'Do not offer this layout for this result');
    actions.appendChild(use);
    actions.appendChild(dismiss);
    box.appendChild(actions);
    box.appendChild(node('p', 'lx-note',
      'Only the view and the field names it uses are remembered. No cell, note or value is stored.'));
    box.appendChild(status);

    function settle(message) {
      box.setAttribute('data-settled', 'true');
      actions.textContent = '';
      actions.setAttribute('hidden', 'hidden');
      status.textContent = message;
      var target = options.returnFocus;
      if (target && typeof target.focus === 'function') target.focus();
      // A container that cannot take focus leaves the caret on a vanished button.
      // The outcome message is the honest fallback.
      if (!target || doc.activeElement !== target) {
        status.setAttribute('tabindex', '-1');
        if (typeof status.focus === 'function') status.focus();
      }
    }

    use.addEventListener('click', function () {
      var result = apply(suggestion, options.object);
      if (!result.applied) {
        status.textContent = result.reason || 'This layout could not be applied.';
        return;
      }
      settle(result.saved ? 'Layout applied and saved in this browser.' : 'Layout applied.');
      if (options.onApprove) options.onApprove(suggestion, result);
    });

    dismiss.addEventListener('click', function () {
      settle('Not offered again for this result.');
      if (options.onDismiss) options.onDismiss(suggestion);
    });

    // Focus only when the host says the operator is not typing, and only once the
    // offer is actually in the document: focusing a detached node does nothing.
    if (options.focus === true && box.isConnected) focusOffer(box);

    return box;
  }

  /* Move focus to the offer's primary choice. Call it after appending the offer, and
     only when the operator is not typing in the composer. */
  function focusOffer(box) {
    if (!box || typeof box.querySelector !== 'function') return false;
    var use = box.querySelector('.lx-use');
    if (!use || typeof use.focus !== 'function') return false;
    use.focus();
    return true;
  }

  var api = {
    version: VERSION,
    marker: MARKER,
    dismissedField: DISMISS_FIELD,
    kinds: LEARNABLE_KINDS.slice(),
    minEvidence: MIN_EVIDENCE,
    schemaSignature: schemaSignature,
    observe: observe,
    suggest: suggest,
    apply: apply,
    render: render,
    focusOffer: focusOffer,
    dismissKey: dismissKey
  };

  global.CanvasLayoutLearning = api;
})(typeof window !== 'undefined' ? window : globalThis);
