/* Saved-object views for the operator workspace.
 *
 * window.CanvasViews.render(object, options) -> HTMLElement | null
 *   Draws object.viewSpec over the object's own rows. It never edits, filters or
 *   regenerates the object: every element is built with createElement and textContent,
 *   and every count comes from the rows already on screen.
 *
 *   A checklist is interactive. Pass
 *     {stateHost: <the revision object>, onChange: persistNow, readOnly: !editable}
 *   so a tick is written to that revision's object.viewState and saved. Without
 *   stateHost the displayed object holds the state for the session only. readOnly
 *   disables ticks on an earlier revision.
 *
 * Delivery: this file is a classic script with no imports, so the page can load it with
 *   <script src="/canvas-views.js" defer></script>
 * after workspace.css / before workspace.js. It exposes one namespace and nothing else.
 *
 * Remembered layouts
 *   CanvasViews.preferred(object)       -> validated viewSpec | null
 *       A layout saved explicitly in this browser, reprojected onto a compatible
 *       object. Returns null when the object already carries its own viewSpec, so an
 *       explicit view always wins.
 *   CanvasViews.savePreference(object)  -> {signature,savedAt,spec,fields} | null
 *   CanvasViews.preferenceFor(object)   -> the matching record | null (attribution)
 *   CanvasViews.forgetPreference(object)-> boolean
 *   CanvasViews.clearPreferences()      -> boolean
 *
 *   A preference stores only the declarative spec and the field names/kinds it binds.
 *   It never stores cells, edited values, notes, formulas or object identity, so a cell
 *   edit, a finance figure or a policy decision cannot become a remembered layout.
 *   Rendering an object that carries a viewSpec from a preference shows "Saved layout"
 *   and a Forget control.
 */
(function (global) {
  'use strict';

  var SPEC_VERSION = 1;
  var STATE_VERSION = 1;
  var KINDS = ['board', 'chart', 'explorer', 'document', 'checklist'];
  var STORE_KEY = 'canvas-views.preferences.v1';
  var MAX_PREFERENCES = 12;
  var MAX_BOARD_LANES = 60;
  var MAX_CHART_CATEGORIES = 24;
  var MAX_EXPLORER_ROWS = 120;
  var MAX_FACET_VALUES = 50;
  var MAX_COLUMNS = 8;
  var MAX_FACETS = 5;
  var MAX_CARDS_PER_LANE = 40;
  var uid = 0;

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  function text(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var key in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, key)) continue;
        var value = attrs[key];
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = text(value);
        else node.setAttribute(key, String(value));
      }
    }
    for (var i = 2; i < arguments.length; i += 1) append(node, arguments[i]);
    return node;
  }

  function append(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (item) { append(node, item); });
      return;
    }
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
      return;
    }
    node.appendChild(child);
  }

  function countLabel(count) {
    return count + (count === 1 ? ' row' : ' rows');
  }

  function optionsNote(count, singular, plural) {
    return count + ' ' + (count === 1 ? singular : plural);
  }

  function indexOfFields(fields) {
    var map = new Map();
    fields.forEach(function (field, index) {
      var key = text(field).trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, {name: text(field).trim(), index: index});
    });
    return map;
  }

  function fieldKey(field) {
    return text(field).trim().toLowerCase();
  }

  // -------------------------------------------------------------------------
  // Spec validation (mirrors the service; the service stays authoritative)
  // -------------------------------------------------------------------------

  function normaliseSpec(value, object) {
    if (!object || !Array.isArray(object.fields) || !object.fields.length) {
      return {spec: null, error: 'This object has no fields.'};
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return {spec: null, error: 'The view specification is not an object.'};
    }
    var index = indexOfFields(object.fields);
    if (value.version !== SPEC_VERSION) {
      return {spec: null, error: 'Unsupported view specification version.'};
    }
    if (KINDS.indexOf(value.kind) === -1) {
      return {spec: null, error: 'Unsupported view kind.'};
    }
    if (value.kind === 'document' || value.kind === 'checklist') {
      return {spec: {version: SPEC_VERSION, kind: value.kind}, error: ''};
    }
    function resolve(name) {
      return index.get(fieldKey(name)) || null;
    }
    if (value.kind === 'board' || value.kind === 'chart') {
      var group = resolve(value.groupBy);
      if (!group) return {spec: null, error: 'The grouping field is not in this object.'};
      return {spec: {version: SPEC_VERSION, kind: value.kind, groupBy: group.name}, error: ''};
    }
    var columns = [];
    var seenColumns = new Set();
    (Array.isArray(value.columns) ? value.columns : []).forEach(function (field) {
      var hit = resolve(field);
      if (hit && !seenColumns.has(hit.name)) {
        seenColumns.add(hit.name);
        columns.push(hit.name);
      }
    });
    if (!columns.length) return {spec: null, error: 'An explorer needs at least one column.'};
    if (columns.length > MAX_COLUMNS) columns = columns.slice(0, MAX_COLUMNS);
    var facets = [];
    var seenFacets = new Set();
    (Array.isArray(value.facets) ? value.facets : []).forEach(function (field) {
      var hit = resolve(field);
      if (hit && !seenFacets.has(hit.name) && facets.length < MAX_FACETS) {
        seenFacets.add(hit.name);
        facets.push(hit.name);
      }
    });
    return {spec: {version: SPEC_VERSION, kind: 'explorer', columns: columns, facets: facets}, error: ''};
  }

  function validateSpec(value, object) {
    var result = normaliseSpec(value, object);
    if (result.error) throw new Error(result.error);
    return result.spec;
  }

  function specsEqual(a, b) {
    if (!a || !b || a.kind !== b.kind) return false;
    function sameList(left, right) {
      left = left || [];
      right = right || [];
      if (left.length !== right.length) return false;
      for (var i = 0; i < left.length; i += 1) {
        if (fieldKey(left[i]) !== fieldKey(right[i])) return false;
      }
      return true;
    }
    return fieldKey(a.groupBy || '') === fieldKey(b.groupBy || '')
      && sameList(a.columns, b.columns)
      && sameList(a.facets, b.facets);
  }

  // -------------------------------------------------------------------------
  // Preferences (this browser only)
  // -------------------------------------------------------------------------

  function storage() {
    try {
      var local = global.localStorage;
      if (!local) return null;
      var probe = '__canvas_views_probe__';
      local.setItem(probe, '1');
      local.removeItem(probe);
      return local;
    } catch (error) {
      return null;
    }
  }

  function readPreferences() {
    var local = storage();
    if (!local) return [];
    var parsed = null;
    try {
      parsed = JSON.parse(local.getItem(STORE_KEY) || 'null');
    } catch (error) {
      return [];
    }
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items)) return [];
    return parsed.items.filter(function (item) {
      return item && typeof item.signature === 'string' && typeof item.savedAt === 'string'
        && item.spec && typeof item.spec === 'object';
    });
  }

  function writePreferences(items) {
    var local = storage();
    if (!local) return false;
    try {
      local.setItem(STORE_KEY, JSON.stringify({version: 1, items: items.slice(0, MAX_PREFERENCES)}));
      return true;
    } catch (error) {
      return false;
    }
  }

  function columnKind(object, field) {
    var key = fieldKey(field);
    var columns = Array.isArray(object && object.columns) ? object.columns : [];
    for (var i = 0; i < columns.length; i += 1) {
      if (columns[i] && fieldKey(columns[i].field) === key) return text(columns[i].kind) || 'sourced';
    }
    return 'sourced';
  }

  function boundFields(spec, object) {
    // A document or checklist reads every field, so every field is part of what makes
    // the saved layout compatible with a later object.
    if (spec.kind === 'document' || spec.kind === 'checklist') {
      return object.fields.slice();
    }
    var names = [];
    [spec.groupBy].concat(spec.columns || [], spec.facets || []).forEach(function (field) {
      if (field && !names.some(function (name) { return fieldKey(name) === fieldKey(field); })) names.push(field);
    });
    return names;
  }

  // Compatibility is exactly the fields the spec reads, with their kinds. A new result
  // may have more fields; it applies when every bound field is present and unchanged
  // in kind, and when it asks for the same kind of view.
  function signatureFor(spec, object) {
    return spec.kind + '|' + boundFields(spec, object).map(function (field) {
      return fieldKey(field) + ':' + columnKind(object, field);
    }).join('|');
  }

  function compatible(item, spec, object) {
    if (spec.kind !== 'document' && spec.kind !== 'checklist') {
      return signatureFor(spec, object) === item.signature;
    }
    // A memo or checklist reads every field, so every field saved with it must still be
    // present with the same kind. Extra fields are fine: the new document shows them too.
    var index = indexOfFields(object.fields);
    return (item.fields || []).every(function (field) {
      var hit = index.get(fieldKey(field.name));
      return Boolean(hit) && columnKind(object, hit.name) === (field.kind || 'sourced');
    });
  }

  function reproject(spec, object) {
    var index = indexOfFields(object.fields);
    var raw = {version: SPEC_VERSION, kind: spec.kind};
    if (spec.kind === 'document' || spec.kind === 'checklist') {
      return normaliseSpec({version: SPEC_VERSION, kind: spec.kind}, object).spec;
    }
    if (spec.kind === 'board' || spec.kind === 'chart') {
      var group = index.get(fieldKey(spec.groupBy));
      if (!group) return null;
      raw.groupBy = group.name;
    } else if (spec.kind === 'explorer') {
      raw.columns = [];
      raw.facets = [];
      (spec.columns || []).forEach(function (field) {
        var hit = index.get(fieldKey(field));
        if (hit) raw.columns.push(hit.name);
      });
      (spec.facets || []).forEach(function (field) {
        var hit = index.get(fieldKey(field));
        if (hit) raw.facets.push(hit.name);
      });
    } else {
      return null;
    }
    return normaliseSpec(raw, object).spec;
  }

  function matchPreference(object) {
    if (!object || !Array.isArray(object.fields)) return null;
    var found = null;
    readPreferences().forEach(function (item) {
      var spec = reproject(item.spec, object);
      if (!spec) return;
      if (!compatible(item, spec, object)) return;
      if (!found || String(item.savedAt) > String(found.savedAt)) {
        found = {spec: spec, savedAt: item.savedAt, signature: item.signature, fields: item.fields || []};
      }
    });
    return found;
  }

  function preferred(object) {
    if (!object || !Array.isArray(object.fields)) return null;
    // An explicit view on this object is never overridden by a remembered one.
    if (object.viewSpec != null && normaliseSpec(object.viewSpec, object).spec) return null;
    var match = matchPreference(object);
    return match ? match.spec : null;
  }

  function preferenceFor(object) {
    return matchPreference(object);
  }

  function savePreference(object) {
    if (!object) return null;
    var valid = normaliseSpec(object.viewSpec, object);
    if (!valid.spec) return null;
    var spec = valid.spec;
    // Only the spec and its bound field names/kinds are stored. No cells, no edits, no
    // formulas, no notes and no object identity go into the preference.
    var item = {
      signature: signatureFor(spec, object),
      savedAt: new Date().toISOString(),
      spec: spec,
      fields: boundFields(spec, object).map(function (field) {
        return {name: field, kind: columnKind(object, field)};
      })
    };
    var items = readPreferences().filter(function (existing) {
      return existing.signature !== item.signature;
    });
    items.unshift(item);
    return writePreferences(items) ? item : null;
  }

  function forgetPreference(object) {
    var items = readPreferences();
    if (!items.length) return false;
    var remove = new Set();
    if (object) {
      // Remove every stored layout that would apply here, not just the newest, so an
      // older compatible copy cannot reappear after Forget.
      items.forEach(function (item) {
        var spec = reproject(item.spec, object);
        if (spec && compatible(item, spec, object)) remove.add(item.signature);
      });
      if (!remove.size) return false;
    }
    var kept = object
      ? items.filter(function (item) { return !remove.has(item.signature); })
      : [];
    if (kept.length === items.length) return false;
    return writePreferences(kept);
  }

  function clearPreferences() {
    var local = storage();
    if (!local) return false;
    try {
      local.removeItem(STORE_KEY);
      return true;
    } catch (error) {
      return false;
    }
  }

  // -------------------------------------------------------------------------
  // Reading rows (never writing)
  // -------------------------------------------------------------------------

  function valueOf(object, index, field, row) {
    var at = index.get(fieldKey(field));
    if (!at) return '';
    return text(row && row.cells ? row.cells[at.index] : '').trim();
  }

  function groupedRows(object, index, field) {
    var groups = new Map();
    object.rows.forEach(function (row, position) {
      var value = valueOf(object, index, field, row);
      if (!groups.has(value)) groups.set(value, []);
      groups.get(value).push({row: row, position: position});
    });
    return Array.from(groups.entries()).map(function (entry) {
      return {label: entry[0], rows: entry[1], count: entry[1].length};
    }).sort(function (a, b) {
      return b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
    });
  }

  function blankLabel(value) {
    return value === '' ? '(blank)' : value;
  }

  // -------------------------------------------------------------------------
  // Preference controls
  // -------------------------------------------------------------------------

  function actionButton(label, ariaLabel, onClick) {
    var button = el('button', {type: 'button', class: 'cv-button', 'aria-label': ariaLabel, text: label});
    button.addEventListener('click', onClick);
    var wrap = document.createElement('ui-button');
    wrap.appendChild(button);
    return wrap;
  }

  function formatWhen(iso) {
    var when = new Date(iso);
    if (!iso || Number.isNaN(when.getTime())) return '';
    try {
      return when.toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'});
    } catch (error) {
      return iso.slice(0, 10);
    }
  }

  function buildPreferenceActions(object, spec, actions, status) {
    actions.replaceChildren();
    var match = preferenceFor(object);
    var remembered = match && specsEqual(match.spec, spec);
    if (!storage()) {
      actions.append(el('span', {class: 'cv-note', text: 'Saved layouts are unavailable in this browser.'}));
      return;
    }
    if (remembered) {
      actions.append(el('span', {class: 'cv-chip', text: 'Saved layout'}));
      var when = formatWhen(match.savedAt);
      actions.append(el('span', {
        class: 'cv-note',
        text: 'Applied from this browser' + (when ? ' · ' + when : '') + '.'
      }));
      actions.append(actionButton('Forget', 'Forget this saved layout', function () {
        if (forgetPreference(object)) {
          if (status) status.textContent = 'Layout forgotten in this browser.';
          buildPreferenceActions(object, spec, actions, status);
        } else if (status) {
          status.textContent = 'The saved layout could not be removed.';
        }
      }));
      return;
    }
    actions.append(actionButton('Save this layout', 'Save this layout in this browser', function () {
      var saved = savePreference(object);
      if (saved) {
        if (status) status.textContent = 'Layout saved in this browser.';
        buildPreferenceActions(object, spec, actions, status);
      } else if (status) {
        status.textContent = 'This layout could not be saved in this browser.';
      }
    }));
  }

  // -------------------------------------------------------------------------
  // Document and checklist (reformatting, not repartitioning)
  // -------------------------------------------------------------------------

  function hash128(text) {
    var h1 = 1779033703;
    var h2 = 3144134277;
    var h3 = 1013904242;
    var h4 = 2773480762;
    for (var i = 0; i < text.length; i += 1) {
      var k = text.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
      h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
      h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    h1 ^= h2 ^ h3 ^ h4;
    h2 ^= h1;
    h3 ^= h1;
    h4 ^= h1;
    return [h1, h2, h3, h4].map(function (part) {
      return (part >>> 0).toString(16).padStart(8, '0');
    }).join('');
  }

  // Must match view-object.mjs rowAnchor: field names in order, every cell, the sorted
  // set of source ids, and the operator-edit markers. No cell value is stored in the
  // state, only this digest. Edit markers are included so an edited-then-reverted row
  // cannot look approved just because its text matches again.
  function rowAnchor(object, row) {
    if (!object || !Array.isArray(object.fields) || !row) return '';
    var canonical = JSON.stringify([
      object.fields.map(function (field) { return String(field); }),
      Array.isArray(row.cells) ? row.cells.map(function (cell) { return String(cell === null || cell === undefined ? '' : cell); }) : [],
      Array.isArray(row.sources)
        ? [...new Set(row.sources.filter(function (id) { return typeof id === 'string' && id; }))].sort()
        : [],
      Array.isArray(row.editedFields) ? [...new Set(row.editedFields.map(String))].sort() : []
    ]);
    return 'v1-' + hash128(canonical);
  }

  function normaliseState(value, rows) {
    var empty = {version: STATE_VERSION, checks: []};
    if (value === null || value === undefined) return empty;
    if (typeof value !== 'object' || Array.isArray(value) || value.version !== STATE_VERSION) return empty;
    var list = Array.isArray(value.checks) ? value.checks : [];
    var byRow = new Map();
    list.slice(0, 400).forEach(function (entry) {
      if (!entry || !Number.isInteger(entry.row) || entry.row < 0 || entry.row >= rows) return;
      byRow.set(entry.row, {
        row: entry.row,
        at: typeof entry.at === 'string' ? entry.at.slice(0, 40) : '',
        anchor: typeof entry.anchor === 'string' ? entry.anchor.slice(0, 200) : ''
      });
    });
    return {version: STATE_VERSION, checks: [...byRow.values()].sort(function (a, b) { return a.row - b.row; })};
  }

  // A tick counts only when its content anchor still matches the row at that same
  // index. Legacy index-only checks have no anchor and are never promoted to approval.
  function reconcile(object) {
    var rows = object && Array.isArray(object.rows) ? object.rows : [];
    var state = normaliseState(object && object.viewState, rows.length);
    var checks = state.checks.filter(function (check) {
      return Boolean(check.anchor)
        && check.row >= 0
        && check.row < rows.length
        && check.anchor === rowAnchor(object, rows[check.row]);
    });
    return {version: STATE_VERSION, checks: checks};
  }

  // Removes every check that no longer describes its row. The workspace calls this in
  // the editable-table input handler, so an edit prunes the tick before the debounced
  // save runs. Reverting the text later cannot restore a check that is already gone.
  function reconcileInPlace(object) {
    if (!object || !object.viewSpec || object.viewSpec.kind !== 'checklist') return false;
    var rows = Array.isArray(object.rows) ? object.rows : [];
    var before = JSON.stringify(normaliseState(object.viewState, rows.length).checks);
    var next = reconcile(object);
    var after = JSON.stringify(next.checks);
    if (before === after) return false;
    object.viewState = next;
    return true;
  }

  function checksFor(object, stateHost, rows) {
    var host = stateHost && Array.isArray(stateHost.fields) && Array.isArray(stateHost.rows) ? stateHost : object;
    var map = new Map();
    if (!host || !Array.isArray(host.rows)) return map;
    reconcile(host).checks.forEach(function (check) { map.set(check.row, check); });
    return map;
  }

  function writeCheck(object, stateHost, row, checked, onChange) {
    var host = stateHost && Array.isArray(stateHost.fields) && Array.isArray(stateHost.rows) ? stateHost : object;
    if (!host || !Array.isArray(host.rows)) return;
    var checks = reconcile(host).checks.filter(function (check) { return check.row !== row; });
    if (checked && row >= 0 && row < host.rows.length) {
      checks.push({row: row, at: new Date().toISOString(), anchor: rowAnchor(host, host.rows[row])});
    }
    checks.sort(function (a, b) { return a.row - b.row; });
    host.viewState = {version: STATE_VERSION, checks: checks};
    if (typeof onChange === 'function') onChange(host);
  }

  function rowName(object, index, row, position) {
    for (var i = 0; i < object.fields.length; i += 1) {
      var value = valueOf(object, index, object.fields[i], row);
      if (value) return value;
    }
    return 'Record ' + (position + 1);
  }

  function editedChip(row, field) {
    if (!Array.isArray(row.editedFields) || row.editedFields.indexOf(field) === -1) return null;
    return el('span', {class: 'cv-chip cv-edited', text: 'edited'});
  }

  function fieldsList(object, index, row) {
    var list = el('dl', {class: 'cv-fields'});
    object.fields.forEach(function (field) {
      var item = el('div', {class: 'cv-field'});
      item.append(el('dt', {text: field}));
      var value = el('dd');
      value.append(el('span', {class: 'cv-value', text: valueOf(object, index, field, row) || '—'}));
      var chip = editedChip(row, field);
      if (chip) value.append(chip);
      item.append(value);
      list.append(item);
    });
    return list;
  }

  function sourcesLine(row) {
    var ids = Array.isArray(row.sources) ? row.sources.filter(function (id) { return typeof id === 'string' && id; }) : [];
    var line = el('p', {class: 'cv-sources'});
    line.append(el('span', {class: 'cv-sources-label', text: 'Sources: '}));
    line.append(el('span', {class: 'cv-source-ids', text: ids.length ? ids.join(', ') : 'none recorded'}));
    return line;
  }

  function renderDocument(object, index) {
    var memo = el('div', {class: 'cv-memo'});
    memo.append(el('p', {
      class: 'cv-memo-lede',
      text: object.rows.length + (object.rows.length === 1 ? ' record' : ' records') + ' · '
        + object.fields.length + (object.fields.length === 1 ? ' field' : ' fields')
        + '. Every value below comes from the current table; nothing here is inferred.'
    }));
    var records = el('ol', {class: 'cv-memo-records'});
    object.rows.forEach(function (row, position) {
      var record = el('li', {class: 'cv-memo-record'});
      var title = el('h4', {class: 'cv-memo-title'});
      title.append(el('span', {class: 'cv-memo-index', text: 'Record ' + (position + 1)}));
      title.append(el('span', {class: 'cv-memo-name', text: rowName(object, index, row, position)}));
      record.append(title);
      record.append(fieldsList(object, index, row));
      record.append(sourcesLine(row));
      records.append(record);
    });
    memo.append(records);
    return memo;
  }

  function renderChecklist(object, index, status, options) {
    var stateHost = options.stateHost || object;
    var readOnly = Boolean(options.readOnly);
    var rows = object.rows.length;
    var checks = checksFor(object, stateHost, rows);
    var count = el('p', {class: 'cv-check-count'});
    function updateCount(announcement) {
      count.textContent = checks.size + ' of ' + rows + ' signed off'
        + (readOnly ? ' · earlier revision, read only' : '');
      if (announcement && status) {
        status.textContent = announcement + ' ' + checks.size + ' of ' + rows + ' signed off.';
      }
    }
    var list = el('ul', {class: 'cv-checks'});
    object.rows.forEach(function (row, position) {
      var name = rowName(object, index, row, position);
      var item = el('li', {
        class: 'cv-check-row',
        'data-check-row': String(position),
        'data-checked': checks.has(position) ? 'true' : 'false'
      });
      var head = el('label', {class: 'cv-check-head'});
      var box = el('input', {
        type: 'checkbox',
        class: 'cv-checkbox',
        'aria-label': 'Sign off ' + name + ', record ' + (position + 1)
      });
      box.checked = checks.has(position);
      box.disabled = readOnly;
      box.addEventListener('change', function () {
        if (readOnly) return;
        if (box.checked) checks.set(position, {row: position, at: new Date().toISOString(), anchor: rowAnchor(stateHost && stateHost.fields ? stateHost : object, (stateHost && stateHost.fields ? stateHost : object).rows[position])});
        else checks.delete(position);
        item.setAttribute('data-checked', box.checked ? 'true' : 'false');
        writeCheck(object, stateHost, position, box.checked, options.onChange);
        updateCount(box.checked ? 'Signed off ' + name + '.' : 'Removed sign-off for ' + name + '.');
      });
      head.append(box);
      head.append(el('span', {class: 'cv-check-title', text: name}));
      head.append(el('span', {class: 'cv-check-index', text: 'Record ' + (position + 1)}));
      item.append(head);
      item.append(fieldsList(object, index, row));
      item.append(sourcesLine(row));
      list.append(item);
    });
    var wrap = el('div', {class: 'cv-checklist'});
    wrap.append(count, list);
    updateCount('');
    return wrap;
  }

  // -------------------------------------------------------------------------
  // Board
  // -------------------------------------------------------------------------

  function renderBoard(object, spec, index) {
    var groups = groupedRows(object, index, spec.groupBy);
    var lanes = groups;
    var overflow = null;
    if (groups.length > MAX_BOARD_LANES) {
      var kept = groups.slice(0, MAX_BOARD_LANES - 1);
      var rest = groups.slice(MAX_BOARD_LANES - 1);
      overflow = rest.reduce(function (sum, group) { return sum + group.count; }, 0);
      lanes = kept.concat([{label: 'Other (' + rest.length + ' values)', rows: [], count: overflow, other: true}]);
    }
    var primary = object.fields.find(function (field) { return fieldKey(field) !== fieldKey(spec.groupBy); });
    if (!primary) primary = object.fields[0];
    var metaFields = object.fields.filter(function (field) {
      return fieldKey(field) !== fieldKey(spec.groupBy) && fieldKey(field) !== fieldKey(primary);
    }).slice(0, 3);

    var list = el('ul', {class: 'cv-lanes', 'aria-label': 'Rows grouped by ' + spec.groupBy});
    lanes.forEach(function (group) {
      var lane = el('li', {class: 'cv-lane'});
      var head = el('div', {class: 'cv-lane-head'});
      head.append(el('h4', {class: 'cv-lane-title', text: blankLabel(group.label)}));
      head.append(el('span', {class: 'cv-count', text: countLabel(group.count)}));
      lane.append(head);
      if (group.other) {
        lane.append(el('p', {class: 'cv-note', text: 'Remaining lanes combined so the board stays readable.'}));
        list.append(lane);
        return;
      }
      var cards = el('ul', {class: 'cv-cards'});
      group.rows.slice(0, MAX_CARDS_PER_LANE).forEach(function (entry) {
        var card = el('li', {class: 'cv-card'});
        var title = valueOf(object, index, primary, entry.row) || primary;
        card.append(el('span', {class: 'cv-card-title', text: title}));
        var lines = metaFields.map(function (field) {
          var value = valueOf(object, index, field, entry.row);
          return value ? {field: field, value: value} : null;
        }).filter(Boolean);
        if (lines.length) {
          var meta = el('span', {class: 'cv-card-meta'});
          lines.forEach(function (line, position) {
            if (position) meta.append(' · ');
            meta.append(el('span', {class: 'cv-card-field', text: line.field + ': '}));
            meta.append(el('span', {class: 'cv-card-value', text: line.value.slice(0, 90)}));
          });
          card.append(meta);
        }
        card.append(el('span', {class: 'cv-row-mark', text: 'Row ' + (entry.position + 1)}));
        cards.append(card);
      });
      lane.append(cards);
      if (group.rows.length > MAX_CARDS_PER_LANE) {
        lane.append(el('p', {
          class: 'cv-note',
          text: 'And ' + (group.rows.length - MAX_CARDS_PER_LANE) + ' more rows in this lane; the table below has all of them.'
        }));
      }
      list.append(lane);
    });
    return list;
  }

  // -------------------------------------------------------------------------
  // Chart
  // -------------------------------------------------------------------------

  function renderChart(object, spec, index) {
    var groups = groupedRows(object, index, spec.groupBy);
    var shown = groups;
    var other = null;
    if (groups.length > MAX_CHART_CATEGORIES) {
      shown = groups.slice(0, MAX_CHART_CATEGORIES - 1);
      var rest = groups.slice(MAX_CHART_CATEGORIES - 1);
      other = {label: 'Other (' + rest.length + ' values)', count: rest.reduce(function (sum, group) {
        return sum + group.count;
      }, 0)};
      shown = shown.concat([other]);
    }
    var max = shown.reduce(function (top, group) { return Math.max(top, group.count); }, 0);
    var list = el('ul', {class: 'cv-bars', 'aria-label': 'Count of rows by ' + spec.groupBy});
    shown.forEach(function (group) {
      var item = el('li', {class: 'cv-bar-row'});
      var labels = el('span', {class: 'cv-bar-label', text: blankLabel(group.label)});
      var count = el('span', {class: 'cv-bar-count', text: String(group.count)});
      var track = el('div', {class: 'cv-track', 'aria-hidden': 'true'});
      var bar = el('div', {class: 'cv-bar'});
      bar.style.width = (max ? Math.max(2, Math.round((group.count / max) * 100)) : 0) + '%';
      track.append(bar);
      item.append(labels, count, track);
      list.append(item);
    });
    var wrap = el('div', {class: 'cv-chart'}, list);
    if (other) {
      wrap.append(el('p', {
        class: 'cv-note',
        text: 'Top ' + (MAX_CHART_CATEGORIES - 1) + ' categories shown; the rest are combined as Other. The table below has every row.'
      }));
    }
    return wrap;
  }

  // -------------------------------------------------------------------------
  // Explorer
  // -------------------------------------------------------------------------

  function renderExplorer(object, spec, index, actions, status) {
    var filters = new Map();
    var body = el('div', {class: 'cv-explorer'});
    var toolbar = el('div', {class: 'cv-facets', role: 'group', 'aria-label': 'Filters for this explorer'});
    var results = el('div', {class: 'cv-results'});

    function visibleRows() {
      return object.rows.map(function (row, position) { return {row: row, position: position}; })
        .filter(function (entry) {
          var keep = true;
          filters.forEach(function (value, field) {
            if (value !== null && valueOf(object, index, field, entry.row) !== value) keep = false;
          });
          return keep;
        });
    }

    function update() {
      var all = visibleRows();
      var shown = all.slice(0, MAX_EXPLORER_ROWS);
      results.replaceChildren(buildTable(object, spec.columns, shown, all.length));
      var message = all.length + ' of ' + object.rows.length + (object.rows.length === 1 ? ' row' : ' rows');
      if (all.length > shown.length) message += ' · showing the first ' + MAX_EXPLORER_ROWS;
      if (status) status.textContent = message;
    }

    spec.facets.forEach(function (field) {
      var groups = groupedRows(object, index, field);
      var label = el('label', {class: 'cv-facet'});
      label.append(el('span', {class: 'cv-facet-label', text: field}));
      var select = el('select', {class: 'cv-select', 'aria-label': 'Filter by ' + field});
      select.append(el('option', {value: '', text: 'All'}));
      groups.slice(0, MAX_FACET_VALUES).forEach(function (group) {
        select.append(el('option', {
          value: 'v:' + group.label,
          text: blankLabel(group.label) + ' (' + group.count + ')'
        }));
      });
      select.addEventListener('change', function () {
        if (select.value === '') filters.delete(field);
        else {
          var labelText = select.value.slice(2);
          filters.set(field, labelText);
        }
        update();
      });
      label.append(select);
      toolbar.append(label);
      if (groups.length > MAX_FACET_VALUES) {
        toolbar.append(el('p', {
          class: 'cv-note',
          text: 'Only the ' + MAX_FACET_VALUES + ' most common values of ' + field + ' are offered.'
        }));
      }
    });

    var clear = actionButton('Clear filters', 'Clear all filters in this explorer', function () {
      filters.clear();
      toolbar.querySelectorAll('select').forEach(function (select) { select.value = ''; });
      update();
    });
    if (!spec.facets.length) {
      toolbar.append(el('p', {class: 'cv-note', text: 'No filter fields were chosen; every row is listed.'}));
    } else {
      toolbar.append(clear);
    }

    body.append(toolbar, results);
    body.append(el('p', {
      class: 'cv-note',
      text: 'Filters change this view only. The object, its rows and its edits stay as they are.'
    }));
    update();
    return body;
  }

  function buildTable(object, columns, entries, totalVisible) {
    var index = indexOfFields(object.fields);
    var wrap = el('div', {class: 'cv-table-scroll'});
    var table = el('table', {class: 'cv-table'});
    table.append(el('caption', {
      class: 'sr-only',
      text: 'Explorer rows: ' + entries.length + ' of ' + totalVisible + ' matching rows shown'
    }));
    var head = el('tr');
    head.append(el('th', {scope: 'col', class: 'cv-num'}, '#'));
    columns.forEach(function (field) { head.append(el('th', {scope: 'col', text: field})); });
    table.append(el('thead', null, head));
    var tbody = el('tbody');
    entries.forEach(function (entry) {
      var row = el('tr');
      row.append(el('th', {scope: 'row', class: 'cv-num', text: String(entry.position + 1)}));
      columns.forEach(function (field) {
        var cell = el('td');
        var value = valueOf(object, index, field, entry.row);
        cell.append(el('span', {class: 'cv-cell', text: value || '—'}));
        if (Array.isArray(entry.row.editedFields) && entry.row.editedFields.indexOf(field) !== -1) {
          cell.append(el('span', {class: 'cv-chip cv-edited', text: 'edited'}));
        }
        row.append(cell);
      });
      tbody.append(row);
    });
    if (!entries.length) {
      var empty = el('tr');
      empty.append(el('td', {colspan: columns.length + 1, class: 'cv-empty', text: 'No rows match these filters.'}));
      tbody.append(empty);
    }
    table.append(tbody);
    wrap.append(table);
    return wrap;
  }

  // -------------------------------------------------------------------------
  // Entry point
  // -------------------------------------------------------------------------

  function render(object, options) {
    options = options || {};
    if (!object || typeof object !== 'object') return null;
    if (!Array.isArray(object.fields) || !object.fields.length) return null;
    if (!Array.isArray(object.rows)) return null;
    var valid = normaliseSpec(object.viewSpec, object);
    if (!valid.spec) return null;
    var spec = valid.spec;
    if (!object.rows.length) return null;
    var index = indexOfFields(object.fields);

    var headingId = 'cv-heading-' + (++uid);
    var section = el('section', {
      class: 'canvas-view canvas-view--' + spec.kind,
      role: 'region',
      'aria-labelledby': headingId,
      'data-canvas-view': spec.kind
    });
    var head = el('header', {class: 'cv-head'});
    var title = spec.kind === 'board' ? 'Board by ' + spec.groupBy
      : spec.kind === 'chart' ? 'Count of rows by ' + spec.groupBy
        : spec.kind === 'document' ? 'Review memo'
          : spec.kind === 'checklist' ? 'Sign-off checklist'
            : 'Explorer';
    var subtitle;
    if (spec.kind === 'document' || spec.kind === 'checklist') {
      subtitle = object.rows.length + (object.rows.length === 1 ? ' record' : ' records') + ' · '
        + object.fields.length + (object.fields.length === 1 ? ' field' : ' fields');
    } else if (spec.kind === 'explorer') {
      subtitle = object.rows.length + (object.rows.length === 1 ? ' row' : ' rows') + ' · '
        + optionsNote(spec.facets.length, 'filter', 'filters') + ' · '
        + optionsNote(spec.columns.length, 'column', 'columns');
    } else {
      subtitle = object.rows.length + (object.rows.length === 1 ? ' row' : ' rows') + ' · '
        + optionsNote(groupedRows(object, index, spec.groupBy).length, 'group', 'groups');
    }
    head.append(el('h3', {class: 'cv-title', id: headingId, text: title}));
    head.append(el('p', {class: 'cv-sub', text: subtitle}));
    var actions = el('div', {class: 'cv-actions'});
    head.append(actions);
    section.append(head);

    var status = el('p', {class: 'cv-status', role: 'status', 'aria-live': 'polite'});
    if (spec.kind === 'board') section.append(renderBoard(object, spec, index));
    else if (spec.kind === 'chart') section.append(renderChart(object, spec, index));
    else if (spec.kind === 'document') section.append(renderDocument(object, index));
    else if (spec.kind === 'checklist') section.append(renderChecklist(object, index, status, options));
    else section.append(renderExplorer(object, spec, index, actions, status));

    buildPreferenceActions(object, spec, actions, status);
    section.append(status);
    section.append(el('p', {
      class: 'cv-note cv-provenance',
      text: spec.kind === 'document' || spec.kind === 'checklist'
        ? (spec.kind === 'checklist'
          ? 'Every value above comes from the editable table below. Ticks belong to this revision only; the CSV is unchanged.'
          : 'Every value above comes from the editable table below. This memo adds no value or conclusion, and the CSV is unchanged.')
        : 'This view is drawn from the table below. It does not replace the table or change a row.'
    }));
    return section;
  }

  var api = {
    version: 1,
    specVersion: SPEC_VERSION,
    stateVersion: STATE_VERSION,
    anchor: rowAnchor,
    reconcile: reconcile,
    reconcileInPlace: reconcileInPlace,
    kinds: KINDS.slice(),
    render: render,
    validate: validateSpec,
    preferred: preferred,
    preferenceFor: preferenceFor,
    savePreference: savePreference,
    forgetPreference: forgetPreference,
    clearPreferences: clearPreferences
  };

  global.CanvasViews = api;
})(typeof window !== 'undefined' ? window : globalThis);