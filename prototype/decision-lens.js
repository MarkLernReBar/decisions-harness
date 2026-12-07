/* Decision lens: two canvas interactions over a saved result.
 *
 *  decision-lens       Pull the edge of a cohort. Typed conditions over the result's own
 *                      columns split the rows into included, near miss (exactly one
 *                      failed condition), unknown (no failure, but a needed value is blank
 *                      or unreadable) and excluded. Blank is never a failure.
 *  decision-challenge  Mute one piece of evidence and recompute only the claims that read
 *                      it, under the same approved rule. The original stays on screen.
 *
 * Classic script. Loads after canvas-actions.js. The pure core is exported for tests
 * (CommonJS or window.DecisionLens). Nothing here calls a model directly: the challenge
 * posts to /api/work/replay, which owns the model and the rule checks.
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.DecisionLens = api;
  if (root.CanvasInteractions && typeof root.CanvasInteractions.register === 'function') {
    root.CanvasInteractions.register(api.cohortInteraction);
    root.CanvasInteractions.register(api.challengeInteraction);
  } else if (typeof module !== 'object') {
    throw new Error('canvas-actions.js must load before decision-lens.js.');
  }
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  var COHORT_ID = 'decision-lens';
  var CHALLENGE_ID = 'decision-challenge';
  var ENDPOINT = '/api/work/replay';
  var NEED_EVIDENCE = 'Need evidence';
  var RULE_MARKER = 'Approved outcomes, in priority order:';
  var OUTCOME_FIELD = /^(?:outcome|outcomes|decision|disposition)$/i;
  var NUMERIC_TEXT = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
  var BOOLEAN_VALUES = {yes: true, true: true, y: true, no: false, false: false, n: false};
  var OPS = {
    gte: {label: 'at least', numeric: true},
    gt: {label: 'more than', numeric: true},
    lte: {label: 'at most', numeric: true},
    lt: {label: 'fewer than', numeric: true},
    eq: {label: 'is', numeric: false},
    neq: {label: 'is not', numeric: false},
    present: {label: 'is filled in', numeric: false},
    missing: {label: 'is blank', numeric: false}
  };
  var OP_ORDER = ['gte', 'gt', 'lte', 'lt', 'eq', 'neq', 'present', 'missing'];

  // ---------------------------------------------------------------------------
  // Typed values. Same readings as the rule compiler: "$1,200" and "12" are numbers,
  // "yes"/"no" are booleans, and anything else is text that a number test cannot read.
  // ---------------------------------------------------------------------------

  function cellText(value) {
    return value == null ? '' : String(value).trim();
  }

  function normalise(text) {
    return cellText(text).replace(/\s+/g, ' ').toLowerCase();
  }

  function parseNumber(text) {
    var compact = cellText(text).replace(/[$,\s]/g, '');
    if (!compact || !NUMERIC_TEXT.test(compact)) return null;
    var number = Number(compact);
    return isFinite(number) ? number : null;
  }

  function booleanValue(text) {
    var key = normalise(text);
    return Object.prototype.hasOwnProperty.call(BOOLEAN_VALUES, key) ? BOOLEAN_VALUES[key] : null;
  }

  // A column is numeric when most of its filled cells read as numbers.
  function columnKind(rows, index) {
    var filled = 0;
    var numeric = 0;
    rows.forEach(function (row) {
      var value = cellText(row.cells[index]);
      if (!value) return;
      filled += 1;
      if (parseNumber(value) !== null) numeric += 1;
    });
    return filled && numeric / filled >= 0.8 ? 'numeric' : 'text';
  }

  function compare(op, actual, expected) {
    if (op === 'gt') return actual > expected;
    if (op === 'gte') return actual >= expected;
    if (op === 'lt') return actual < expected;
    return actual <= expected;
  }

  // ---------------------------------------------------------------------------
  // One condition against one cell. Three outcomes: pass, fail, unknown. A blank or
  // unreadable cell is unknown for a comparison; it is never treated as zero or "no".
  // ---------------------------------------------------------------------------

  function testCondition(condition, cell, columnFound) {
    if (!columnFound) {
      return {status: 'unknown', value: '', detail: '“' + condition.field + '” is not a column in this result'};
    }
    var raw = cellText(cell);
    var present = raw !== '';
    if (condition.op === 'present') return {status: present ? 'pass' : 'fail', value: raw, detail: ''};
    if (condition.op === 'missing') return {status: present ? 'fail' : 'pass', value: raw, detail: ''};
    if (!present) return {status: 'unknown', value: '', detail: 'no value recorded'};
    if (condition.op === 'eq' || condition.op === 'neq') {
      var expectedBoolean = booleanValue(condition.value);
      var same;
      if (expectedBoolean !== null) {
        var observed = booleanValue(raw);
        if (observed === null) return {status: 'unknown', value: raw, detail: '“' + raw + '” is not yes or no'};
        same = observed === expectedBoolean;
      } else {
        same = normalise(raw) === normalise(condition.value);
      }
      var holds = condition.op === 'eq' ? same : !same;
      return {status: holds ? 'pass' : 'fail', value: raw, detail: ''};
    }
    var number = parseNumber(raw);
    if (number === null) return {status: 'unknown', value: raw, detail: '“' + raw + '” is not a number'};
    var expected = Number(condition.value);
    return {status: compare(condition.op, number, expected) ? 'pass' : 'fail', value: raw, detail: ''};
  }

  // ---------------------------------------------------------------------------
  // Stored conditions. Only a well-formed condition is kept; anything else from storage
  // is dropped rather than evaluated.
  // ---------------------------------------------------------------------------

  function cleanCondition(raw, index) {
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.field !== 'string' || !raw.field.trim() || raw.field.length > 120) return null;
    if (!Object.prototype.hasOwnProperty.call(OPS, raw.op)) return null;
    var condition = {
      id: typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(raw.id) ? raw.id : 'c' + (index + 1),
      field: raw.field,
      op: raw.op,
      source: raw.source === 'rule' ? 'rule' : 'operator'
    };
    if (OPS[raw.op].numeric) {
      var number = typeof raw.value === 'number' ? raw.value : parseNumber(raw.value);
      if (number === null || !isFinite(number)) return null;
      condition.value = number;
    } else if (raw.op === 'present' || raw.op === 'missing') {
      condition.value = '';
    } else {
      if (typeof raw.value !== 'string' || !raw.value.trim() || raw.value.length > 200) return null;
      condition.value = raw.value.trim();
    }
    if (typeof raw.quote === 'string' && raw.quote.length <= 400) condition.quote = raw.quote;
    return condition;
  }

  function cleanConditions(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    var seen = {};
    list.forEach(function (raw, index) {
      var condition = cleanCondition(raw, index);
      if (!condition || seen[condition.id]) return;
      seen[condition.id] = true;
      out.push(condition);
    });
    return out.slice(0, 12);
  }

  // ---------------------------------------------------------------------------
  // The cohort: candidate universe = the rows of the displayed result.
  // ---------------------------------------------------------------------------

  function evaluateCohort(object, conditions) {
    var fields = object.fields;
    var rows = object.rows.map(function (row, index) {
      var results = conditions.map(function (condition) {
        var column = fields.indexOf(condition.field);
        var test = testCondition(condition, column < 0 ? '' : row.cells[column], column >= 0);
        return {id: condition.id, status: test.status, value: test.value, detail: test.detail};
      });
      var fails = results.filter(function (r) { return r.status === 'fail'; });
      var unknowns = results.filter(function (r) { return r.status === 'unknown'; });
      var status;
      if (!conditions.length) status = 'unevaluated';
      else if (fails.length >= 2) status = 'excluded';
      else if (fails.length === 1) status = 'near';
      else if (unknowns.length) status = 'unknown';
      else status = 'included';
      return {
        index: index,
        label: cellText(row.cells[0]) || 'Row ' + (index + 1),
        status: status,
        failed: fails.map(function (r) { return r.id; }),
        unknown: unknowns.map(function (r) { return r.id; }),
        results: results
      };
    });
    var counts = {included: 0, near: 0, unknown: 0, excluded: 0, unevaluated: 0};
    rows.forEach(function (row) { counts[row.status] += 1; });
    return {rows: rows, counts: counts, ranked: rankRows(rows, conditions, object)};
  }

  // Near misses first: a row that failed exactly one condition, the closest to its
  // threshold first. Unknowns follow, listed by the number of values still missing.
  // Included rows are in result order.
  function rankRows(rows, conditions, object) {
    var near = rows.filter(function (r) { return r.status === 'near'; });
    var unknown = rows.filter(function (r) { return r.status === 'unknown'; });
    var included = rows.filter(function (r) { return r.status === 'included'; });
    near.forEach(function (row) {
      row.gap = gapFor(row, conditions, object);
    });
    near.sort(function (a, b) {
      var ca = conditionIndex(conditions, a.failed[0]);
      var cb = conditionIndex(conditions, b.failed[0]);
      return ca - cb || (a.gap == null ? Infinity : a.gap) - (b.gap == null ? Infinity : b.gap) || a.index - b.index;
    });
    unknown.sort(function (a, b) { return b.unknown.length - a.unknown.length || a.index - b.index; });
    return {near: near, unknown: unknown, included: included};
  }

  function conditionIndex(conditions, id) {
    for (var i = 0; i < conditions.length; i += 1) if (conditions[i].id === id) return i;
    return conditions.length;
  }

  function gapFor(row, conditions, object) {
    var condition = conditions[conditionIndex(conditions, row.failed[0])];
    if (!condition || !OPS[condition.op].numeric) return null;
    var result = row.results.filter(function (r) { return r.id === condition.id; })[0];
    var number = parseNumber(result && result.value);
    return number === null ? null : Math.abs(number - Number(condition.value));
  }

  // A numeric column's observed span, for a bounded range control.
  function numericSpan(object, field) {
    var column = object.fields.indexOf(field);
    if (column < 0) return null;
    var values = object.rows.map(function (row) { return parseNumber(row.cells[column]); })
      .filter(function (n) { return n !== null; });
    if (!values.length) return null;
    return {min: Math.min.apply(null, values), max: Math.max.apply(null, values), median: median(values)};
  }

  function median(values) {
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var middle = Math.floor(sorted.length / 2);
    var value = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    return Math.round(value * 100) / 100;
  }

  // ---------------------------------------------------------------------------
  // Clauses of the approved rule, read from the compiler's output. Only a clause whose
  // conditions must all hold is a cohort: an any-of clause is not a single edge.
  // ---------------------------------------------------------------------------

  function clausesFromTable(table, headers, rule) {
    if (!table || !Array.isArray(table.rules)) return [];
    var clauses = [];
    table.rules.forEach(function (clause, index) {
      if (!clause || clause.match !== 'all' || !Array.isArray(clause.when) || !clause.when.length) return;
      var conditions = [];
      var all = clause.when.every(function (condition, k) {
        var field = headers[condition.field];
        if (typeof field !== 'string') return false;
        var op = condition.op;
        var value = condition.value;
        if (!Object.prototype.hasOwnProperty.call(OPS, op)) return false;
        if (OPS[op].numeric) value = Number(value);
        conditions.push({id: 'r' + (index + 1) + 'k' + (k + 1), field: field, op: op, value: value, source: 'rule', quote: clause.quote});
        return true;
      });
      // A condition that does not read cleanly would silently widen the cohort if it were
      // dropped, so the whole clause is left out instead.
      var kept = cleanConditions(conditions);
      if (!all || kept.length !== clause.when.length) return;
      clauses.push({
        id: 'clause-' + (index + 1),
        outcome: clause.outcome,
        quote: typeof clause.quote === 'string' ? clause.quote : '',
        conditions: kept
      });
    });
    return clauses;
  }

  // ---------------------------------------------------------------------------
  // The challenge: outcome column, premises and their readers.
  // ---------------------------------------------------------------------------

  function outcomeFieldIndex(object, outcomes) {
    var named = object.fields.findIndex(function (f) { return OUTCOME_FIELD.test(String(f).trim()); });
    if (named >= 0) return named;
    var best = -1;
    var bestHits = 0;
    object.fields.forEach(function (_, index) {
      var hits = object.rows.filter(function (row) { return outcomes.indexOf(cellText(row.cells[index])) >= 0; }).length;
      if (hits > bestHits) { best = index; bestHits = hits; }
    });
    return best;
  }

  function ruleSourceIds(sources) {
    var ids = {};
    sources.forEach(function (source) {
      if (typeof source.text === 'string' && source.text.indexOf(RULE_MARKER) >= 0) ids[source.id] = true;
    });
    return ids;
  }

  // Same rule as decision-replay.mjs premisesOf(): a cited packet that an excerpt of the
  // same packet covers is not a premise on its own.
  function premisesOf(row, sources) {
    var byId = {};
    sources.forEach(function (source) { byId[source.id] = source; });
    var ruleIds = ruleSourceIds(sources);
    var cited = (row.sources || []).filter(function (id) { return byId[id] && !ruleIds[id]; });
    var covered = {};
    cited.forEach(function (id) {
      var parent = byId[id].parentId;
      if (parent && byId[parent]) covered[parent] = true;
    });
    return cited.filter(function (id) { return !covered[id]; }).map(function (id) { return byId[id]; });
  }

  // Evidence that at least one claim reads, with the claims that read it.
  function evidenceReaders(object, sources) {
    var readers = {};
    var order = [];
    object.rows.forEach(function (row, index) {
      premisesOf(row, sources).forEach(function (premise) {
        if (!readers[premise.id]) {
          readers[premise.id] = {source: premise, rows: []};
          order.push(premise.id);
        }
        readers[premise.id].rows.push({index: index, label: cellText(row.cells[0]) || 'Row ' + (index + 1)});
      });
    });
    return order.map(function (id) { return readers[id]; });
  }

  function mutedClosure(sources, muted) {
    var closed = {};
    muted.forEach(function (id) { closed[id] = true; });
    sources.forEach(function (source) {
      if (source.parentId && muted.indexOf(source.parentId) >= 0) closed[source.id] = true;
    });
    return closed;
  }

  function pickRule(rev, skills, outcomes) {
    if (rev && rev.skill && typeof rev.skill.name === 'string') return {rule: rev.skill, from: 'result'};
    var choices = (Array.isArray(skills) ? skills : []).filter(function (skill) {
      return skill && typeof skill.name === 'string' && typeof skill.instructions === 'string' &&
        Array.isArray(skill.outcomes) && outcomes.every(function (label) {
          return label === NEED_EVIDENCE || skill.outcomes.indexOf(label) >= 0;
        });
    });
    return {choices: choices, from: 'choice'};
  }

  // ---------------------------------------------------------------------------
  // Metadata under rev.interactions[id]. Read tolerantly, written additively.
  // ---------------------------------------------------------------------------

  function bucket(rev, id) {
    if (!rev) return null;
    if (!rev.interactions || typeof rev.interactions !== 'object' || Array.isArray(rev.interactions)) {
      rev.interactions = {};
    }
    if (!rev.interactions[id] || typeof rev.interactions[id] !== 'object' || Array.isArray(rev.interactions[id])) {
      rev.interactions[id] = {};
    }
    return rev.interactions[id];
  }

  function readBucket(rev, id) {
    var value = rev && rev.interactions && rev.interactions[id];
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  function persistSafely(ctx) {
    if (ctx && typeof ctx.persist === 'function') ctx.persist();
  }

  // ---------------------------------------------------------------------------
  // DOM helpers. Native elements for inputs; CanvasInteractions for the buttons.
  // ---------------------------------------------------------------------------

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      if (key === 'text') node.textContent = attrs[key];
      else if (key === 'class') node.className = attrs[key];
      else if (attrs[key] !== undefined && attrs[key] !== null) node.setAttribute(key, attrs[key]);
    });
    (children || []).forEach(function (child) {
      if (child) node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  // The control carries its own name. A wrapping label would otherwise name a select by
  // all of its option text, which is not what a screen reader should announce.
  function labelled(text, control) {
    if (control && !control.getAttribute('aria-label')) control.setAttribute('aria-label', text);
    return el('label', {class: 'dl-field'}, [el('span', {text: text}), control]);
  }

  function option(value, text, selected) {
    var node = el('option', {value: value, text: text});
    if (selected) node.selected = true;
    return node;
  }

  function button(label, onclick, disabled) {
    var api = root.CanvasInteractions;
    var wrapper = api.button(label, onclick);
    var target = wrapper && wrapper.tagName === 'BUTTON' ? wrapper : (wrapper && wrapper.querySelector && wrapper.querySelector('button'));
    if (target && disabled) target.disabled = true;
    return wrapper;
  }

  function setPressed(wrapper, pressed) {
    var target = wrapper && wrapper.tagName === 'BUTTON' ? wrapper : (wrapper && wrapper.querySelector && wrapper.querySelector('button'));
    if (target) target.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  }

  function announce(container, text) {
    var status = container.querySelector('.dl-status');
    if (status) status.textContent = text;
  }

  function fieldOptions(fields, selected) {
    return fields.map(function (field) { return option(field, field, field === selected); });
  }

  // ---------------------------------------------------------------------------
  // Interaction 1: the cohort edge.
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Population. The result may be a filtered view of a larger table. The source it was
  // read from, when the operator saved it with the result, is the population instead.
  // The source is read with the library's own CSV reader; a record is the source's own
  // row; a field is taken from a column the operator matched or the labels matched
  // exactly. A blank or unreadable cell stays unknown. Nothing is invented.
  // ---------------------------------------------------------------------------

  function library() {
    return root.CanvasLibrary && root.CanvasLibrary.core ? root.CanvasLibrary.core : null;
  }

  function normaliseLabel(text) {
    return cellText(text).replace(/\s+/g, ' ').toLowerCase();
  }

  // A saved source's table, with completeness: how many records the source holds and how
  // many the reader returned. A plain-text source is not a table and says why.
  function readSourceTable(core, source) {
    if (!core || typeof core.readCsv !== 'function' || typeof core.parseCsvRecords !== 'function' || typeof core.detectDelimiter !== 'function') {
      return {ok: false, reason: 'The table reader is not loaded.'};
    }
    var delimiter = core.detectDelimiter(source.text);
    if (!delimiter) return {ok: false, reason: 'Not a delimited table with a header row.'};
    var table;
    try {
      table = core.readCsv(source.text);
    } catch (error) {
      return {ok: false, reason: error && error.message ? error.message : 'Not readable as a table.'};
    }
    var records = core.parseCsvRecords(source.text, delimiter);
    var meaningful = records.filter(function (record) {
      return record.cells.some(function (cell) { return cellText(cell) !== ''; });
    });
    var inSource = Math.max(0, meaningful.length - 1);
    var read = table.data.length;
    return {
      ok: true,
      headers: table.collections[0].fields.slice(),
      rows: table.data,
      receipt: {inSource: inSource, read: read, ragged: table.ragged || 0, truncated: read < inSource}
    };
  }

  // Every source the result or its earlier revisions saved, newest first. A derived
  // excerpt belongs to its packet and is not a population of its own.
  function candidateSources(core, record, rev) {
    var revisions = [rev];
    if (record && Array.isArray(record.revisions)) revisions = revisions.concat(record.revisions.slice().reverse());
    var seen = {};
    var list = [];
    revisions.forEach(function (item) {
      var sources = item && Array.isArray(item.sources) ? item.sources : [];
      sources.forEach(function (source) {
        if (!source || typeof source.id !== 'string' || typeof source.text !== 'string') return;
        if (source.parentId || seen[source.id]) return;
        if (source.text.indexOf(RULE_MARKER) >= 0) return;
        seen[source.id] = true;
        var table = readSourceTable(core, source);
        list.push({id: source.id, title: source.title || source.id, table: table.ok ? table : null, reason: table.ok ? '' : table.reason});
      });
    });
    return list;
  }

  // Effective field mapping: a reviewed choice if the operator saved one and it still
  // names a column; otherwise an exact (case- and space-insensitive) label match.
  function effectiveMapping(fields, headers, saved) {
    var mapping = {};
    fields.forEach(function (field) {
      var reviewed = saved && typeof saved[field] === 'string' ? saved[field] : '';
      if (reviewed && headers.indexOf(reviewed) >= 0) { mapping[field] = reviewed; return; }
      var match = headers.filter(function (header) { return normaliseLabel(header) === normaliseLabel(field); })[0];
      mapping[field] = match || '';
    });
    return mapping;
  }

  // Evaluate the conditions over the source's own records. Incompatible when a condition
  // has no mapped column: then nothing is decided, rather than guessed.
  function populationFor(object, conditions, table, mapping) {
    var missing = [];
    conditions.forEach(function (condition) {
      if (!mapping[condition.field] && missing.indexOf(condition.field) < 0) missing.push(condition.field);
    });
    if (missing.length) return {compatible: false, missing: missing};
    if (!conditions.length) return {compatible: true, evaluation: evaluateCohort(object, []), idMapped: false};
    var headers = [];
    conditions.forEach(function (condition) {
      if (headers.indexOf(mapping[condition.field]) < 0) headers.push(mapping[condition.field]);
    });
    var mapped = conditions.map(function (condition) {
      return {id: condition.id, field: mapping[condition.field], op: condition.op, value: condition.value, source: condition.source};
    });
    var rows = table.rows.map(function (record) {
      return {cells: headers.map(function (header) { return record[header] == null ? '' : String(record[header]); }), sources: []};
    });
    var synthetic = {fields: headers, rows: rows, title: '', kind: '', notes: [], blocks: []};
    var evaluation = evaluateCohort(synthetic, mapped);
    var identityField = object.fields[0];
    var identityHeader = mapping[identityField] || '';
    var ids = table.rows.map(function (record) { return identityHeader ? cellText(record[identityHeader]) : ''; });
    var counts = {};
    ids.forEach(function (id) { if (id) counts[id] = (counts[id] || 0) + 1; });
    var shown = {};
    object.rows.forEach(function (row) { shown[cellText(row.cells[0])] = true; });
    evaluation.rows.forEach(function (row, index) {
      var id = ids[index];
      row.label = id || 'Record ' + (index + 1);
      row.id = id;
      row.inResult = identityHeader && id ? !!shown[id] : null;
      row.duplicate = !!id && counts[id] > 1;
      if (row.duplicate && (row.status === 'included' || row.status === 'near' || row.status === 'unknown')) {
        // A repeated identifier cannot say which record this is, so it cannot be decided.
        row.status = 'unknown';
        row.note = 'the identifier appears ' + counts[id] + ' times in the source';
      }
    });
    var recounted = {included: 0, near: 0, unknown: 0, excluded: 0, unevaluated: 0};
    evaluation.rows.forEach(function (row) { recounted[row.status] += 1; });
    evaluation.counts = recounted;
    evaluation.ranked = rankRows(evaluation.rows, mapped, synthetic);
    return {compatible: true, evaluation: evaluation, idMapped: !!identityHeader};
  }

  function cleanPopulation(raw, candidates) {
    if (!raw || typeof raw !== 'object' || typeof raw.source !== 'string') return null;
    var mapping = {};
    if (raw.mapping && typeof raw.mapping === 'object' && !Array.isArray(raw.mapping)) {
      Object.keys(raw.mapping).forEach(function (key) {
        if (typeof raw.mapping[key] === 'string') mapping[key] = raw.mapping[key];
      });
    }
    return {source: raw.source, mapping: mapping};
  }

  function cohortState(rev) {
    var saved = readBucket(rev, COHORT_ID);
    return {conditions: cleanConditions(saved.conditions), clauses: Array.isArray(saved.clauses) ? saved.clauses : [], clauseId: typeof saved.clauseId === 'string' ? saved.clauseId : ''};
  }

  function defaultCondition(object, conditions) {
    var numeric = object.fields.filter(function (field, index) { return columnKind(object.rows, index) === 'numeric'; });
    var field = numeric[0] || object.fields[0];
    var index = object.fields.indexOf(field);
    var span = numericSpan(object, field);
    var isNumeric = numeric.indexOf(field) >= 0;
    var value = isNumeric && span ? span.median : firstDistinct(object, index);
    return {
      id: 'c' + (conditions.length + 1) + '-' + Date.now().toString(36),
      field: field,
      op: isNumeric ? 'gte' : 'eq',
      value: value,
      source: 'operator'
    };
  }

  function firstDistinct(object, index) {
    for (var i = 0; i < object.rows.length; i += 1) {
      var value = cellText(object.rows[i].cells[index]);
      if (value) return value;
    }
    return '';
  }

  function conditionLabel(condition) {
    if (condition.op === 'present' || condition.op === 'missing') return condition.field + ' ' + OPS[condition.op].label;
    return condition.field + ' ' + OPS[condition.op].label + ' ' + condition.value;
  }

  function renderConditionRow(ctx, object, conditions, condition, index, onChange, editable) {
    var item = el('div', {class: 'dl-condition', role: 'group', 'aria-label': 'Condition ' + (index + 1)});
    var fieldSelect = el('select', {disabled: editable ? null : 'disabled'});
    object.fields.forEach(function (field) { fieldSelect.appendChild(option(field, field, field === condition.field)); });
    if (object.fields.indexOf(condition.field) < 0) fieldSelect.appendChild(option(condition.field, condition.field + ' (missing)', true));
    fieldSelect.addEventListener('change', function () {
      var next = {id: condition.id, field: fieldSelect.value, op: condition.op, value: condition.value, source: 'operator'};
      var kind = object.fields.indexOf(next.field) >= 0 ? columnKind(object.rows, object.fields.indexOf(next.field)) : 'text';
      if (kind === 'numeric' && !OPS[next.op].numeric) { next.op = 'gte'; next.value = (numericSpan(object, next.field) || {median: 0}).median; }
      else if (kind !== 'numeric' && OPS[next.op].numeric) { next.op = 'eq'; next.value = firstDistinct(object, object.fields.indexOf(next.field)); }
      onChange(conditions.map(function (c) { return c.id === condition.id ? next : c; }));
    });
    var opSelect = el('select', {disabled: editable ? null : 'disabled'});
    var numericColumn = object.fields.indexOf(condition.field) >= 0 && columnKind(object.rows, object.fields.indexOf(condition.field)) === 'numeric';
    OP_ORDER.forEach(function (op) {
      if (OPS[op].numeric !== numericColumn && op !== 'present' && op !== 'missing') return;
      opSelect.appendChild(option(op, OPS[op].label, op === condition.op));
    });
    opSelect.addEventListener('change', function () {
      var next = {id: condition.id, field: condition.field, op: opSelect.value, value: condition.value, source: 'operator'};
      if (OPS[next.op].numeric && typeof next.value !== 'number') next.value = (numericSpan(object, next.field) || {median: 0}).median;
      if (!OPS[next.op].numeric && (next.op === 'eq' || next.op === 'neq') && typeof next.value !== 'string') next.value = firstDistinct(object, object.fields.indexOf(next.field));
      onChange(conditions.map(function (c) { return c.id === condition.id ? next : c; }));
    });
    var valueInput;
    if (condition.op === 'present' || condition.op === 'missing') {
      valueInput = el('span', {class: 'dl-muted', text: 'no value needed'});
    } else if (OPS[condition.op].numeric) {
      valueInput = el('input', {type: 'number', step: 'any', value: String(condition.value), 'aria-label': 'Threshold for ' + condition.field, disabled: editable ? null : 'disabled'});
    } else {
      valueInput = el('input', {type: 'text', value: String(condition.value), maxlength: '200', 'aria-label': 'Value for ' + condition.field, disabled: editable ? null : 'disabled'});
    }
    var commit = function (raw) {
      var next = {id: condition.id, field: condition.field, op: condition.op, value: raw, source: 'operator'};
      if (OPS[condition.op].numeric) {
        var number = parseNumber(raw);
        if (number === null) return;
        next.value = number;
      } else if (!String(raw).trim()) {
        return;
      }
      onChange(conditions.map(function (c) { return c.id === condition.id ? next : c; }));
    };
    if (valueInput.tagName === 'INPUT') {
      valueInput.addEventListener('change', function () { commit(valueInput.value); });
    }
    var children = [labelled('Column', fieldSelect), labelled('Test', opSelect), labelled('Value', valueInput)];
    if (OPS[condition.op].numeric && numericColumn) {
      var span = numericSpan(object, condition.field);
      if (span) {
        // Bounded to what the column holds, so the slider cannot pick a value the rows
        // could not test. Typing a value outside that span still works.
        var range = el('input', {
          type: 'range', step: 'any',
          min: String(span.min), max: String(span.max), value: String(Math.min(span.max, Math.max(span.min, Number(condition.value)))),
          'aria-label': 'Adjust threshold for ' + condition.field
        });
        range.addEventListener('input', function () {
          valueInput.value = range.value;
        });
        range.addEventListener('change', function () { commit(range.value); });
        children.push(labelled('Adjust', range));
      }
    }
    var remove = button('Remove condition', function () {
      onChange(conditions.filter(function (c) { return c.id !== condition.id; }));
    }, !editable);
    children.push(remove);
    item.appendChild(el('div', {class: 'dl-condition-fields'}, children));
    return item;
  }

  function renderRows(list, rows, object, conditions) {
    if (!rows.length) {
      list.appendChild(el('li', {class: 'dl-empty', text: 'None.'}));
      return;
    }
    rows.forEach(function (row) {
      var parts = row.results.filter(function (r) { return r.status !== 'pass'; }).map(function (r) {
        var condition = conditions.filter(function (c) { return c.id === r.id; })[0];
        var text = condition ? conditionLabel(condition) : r.id;
        if (r.status === 'fail') return 'Missed: ' + text + (r.value ? ' (it is ' + r.value + ')' : '');
        return 'Unknown: ' + text + ' — ' + (r.detail || 'value missing');
      });
      var tags = [];
      if (row.inResult === false) tags.push('not in this result');
      if (row.note) tags.push(row.note);
      var suffix = (tags.length ? ' [' + tags.join('; ') + ']' : '') + (parts.length ? ' ' + parts.join('; ') : '');
      list.appendChild(el('li', {class: 'dl-row dl-row-' + row.status + (row.inResult === false ? ' dl-row-outside' : '')}, [
        el('strong', {text: row.label}),
        el('span', {class: 'dl-muted', text: suffix})
      ]));
    });
  }

  function renderCohort(ctx, container) {
    var rev = ctx.rev;
    var object = rev.object;
    var editable = ctx.editable !== false;
    var state = cohortState(rev);
    var conditions = state.conditions;
    var showEdges = false;
    container.innerHTML = '';
    container.classList.add('dl-cohort');

    var heading = el('h3', {text: 'Edge of the cohort'});
    var intro = el('p', {class: 'dl-muted', text: 'Each condition is tested on every record of the chosen population. A blank or unreadable value is unknown, never a failure.'});
    var summary = el('p', {class: 'dl-summary', role: 'status', 'aria-live': 'polite'});
    var status = el('p', {class: 'dl-status', role: 'status', 'aria-live': 'polite'});
    var provenanceHost = el('div', {});
    var populationHost = el('div', {class: 'dl-population'});
    var fieldset = el('fieldset', {class: 'dl-conditions'}, [el('legend', {text: 'Conditions (a row must meet all of them)'})]);
    var edges = el('div', {class: 'dl-edges', hidden: 'hidden'});

    function commitConditions(next) {
      var bucketValue = bucket(rev, COHORT_ID);
      bucketValue.conditions = cleanConditions(next);
      bucketValue.clauseId = '';
      persistSafely(ctx);
      render();
    }

    function savePopulation(next) {
      var bucketValue = bucket(rev, COHORT_ID);
      if (next) bucketValue.population = next;
      else delete bucketValue.population;
      persistSafely(ctx);
      render();
    }

    // The population the lens is evaluated on. The result itself unless the operator chose a
    // saved source that is a readable table; an incompatible choice says why and falls back.
    function resolve(current, candidates) {
      var saved = cleanPopulation(readBucket(rev, COHORT_ID).population, candidates);
      var chosen = saved ? candidates.filter(function (c) { return c.id === saved.source; })[0] : null;
      var resultPath = {mode: 'result', evaluation: evaluateCohort(object, current), note: ''};
      if (!saved) return {mode: 'result', evaluation: resultPath.evaluation, saved: null, candidate: null, mapping: null, note: ''};
      if (!chosen || !chosen.table) {
        return {mode: 'result', evaluation: resultPath.evaluation, saved: saved, candidate: chosen || null, mapping: null,
          note: 'The chosen source is no longer available, so this saved result is shown.'};
      }
      var mapping = effectiveMapping(object.fields, chosen.table.headers, saved.mapping);
      var evaluated = populationFor(object, current, chosen.table, mapping);
      if (!evaluated.compatible) {
        return {mode: 'result', evaluation: resultPath.evaluation, saved: saved, candidate: chosen, mapping: mapping,
          note: 'Not compatible: the source has no column for ' + evaluated.missing.join(', ') + '. Map it below, or the saved result is shown.'};
      }
      return {mode: 'source', evaluation: evaluated.evaluation, saved: saved, candidate: chosen, mapping: mapping, idMapped: evaluated.idMapped, note: ''};
    }

    function renderPopulation(candidates, resolved) {
      populationHost.innerHTML = '';
      var tables = candidates.filter(function (c) { return c.table; });
      // No readable table saved with this result: there is no other population to offer.
      if (!tables.length) return;
      var select = el('select', {disabled: editable ? null : 'disabled'});
      select.appendChild(option('result', 'This saved result · ' + object.rows.length + (object.rows.length === 1 ? ' row' : ' rows'), !resolved.saved));
      candidates.forEach(function (candidate) {
        var label = candidate.table
          ? candidate.title + ' · ' + candidate.table.rows.length + ' records' + (candidate.table.receipt.truncated ? ' (truncated)' : '')
          : candidate.title + ' · not a table (' + candidate.reason + ')';
        var item = option('src:' + candidate.id, label, resolved.saved && resolved.saved.source === candidate.id);
        if (!candidate.table) item.disabled = true;
        select.appendChild(item);
      });
      select.addEventListener('change', function () {
        var value = select.value;
        if (value === 'result') return savePopulation(null);
        savePopulation({source: value.slice(4), mapping: resolved.saved && resolved.saved.source === value.slice(4) ? resolved.saved.mapping : {}});
      });
      populationHost.appendChild(labelled('Population', select));
      if (resolved.candidate && resolved.candidate.table && resolved.mapping) {
        var table = resolved.candidate.table;
        var mapRow = el('fieldset', {class: 'dl-mapping'}, [el('legend', {text: 'Match each column to the source column'})]);
        object.fields.forEach(function (field) {
          var choose = el('select', {'aria-label': 'Source column for ' + field, disabled: editable ? null : 'disabled'});
          choose.appendChild(option('', '— not in the source —', !resolved.mapping[field]));
          table.headers.forEach(function (header) { choose.appendChild(option(header, header, header === resolved.mapping[field])); });
          choose.addEventListener('change', function () {
            var next = {};
            object.fields.forEach(function (f) { next[f] = resolved.mapping[f] || ''; });
            next[field] = choose.value;
            savePopulation({source: resolved.candidate.id, mapping: next});
          });
          mapRow.appendChild(labelled(field, choose));
        });
        populationHost.appendChild(mapRow);
      }
    }

    function populationProvenance(resolved) {
      if (resolved.mode !== 'source') return provenance(rev).textContent;
      var receipt = resolved.candidate.table.receipt;
      var text = 'Population: every record in “' + resolved.candidate.title + '” (' + receipt.read + ' read of ' + receipt.inSource + ' records' +
        (receipt.truncated ? ' — truncated, so records are missing' : ', complete') + (receipt.ragged ? '; ' + receipt.ragged + ' ragged rows' : '') + '). ';
      var shown = resolved.evaluation.rows.filter(function (r) { return r.inResult === true; }).length;
      text += shown + ' of them are in this saved result; records not in it are marked.';
      if (!resolved.idMapped) text += ' The first column is not mapped, so records cannot be matched to this result.';
      return text;
    }

    function render() {
      var current = cohortState(rev).conditions;
      conditions = current;
      fieldset.querySelectorAll('.dl-condition').forEach(function (n) { n.remove(); });
      current.forEach(function (condition, index) {
        fieldset.appendChild(renderConditionRow(ctx, object, current, condition, index, commitConditions, editable));
      });
      if (!current.length) fieldset.appendChild(el('p', {class: 'dl-muted', text: 'No condition yet. Add one, or read one from the approved rule.'}));
      var candidates = candidateSources(library(), ctx.record, rev);
      var resolved = resolve(current, candidates);
      renderPopulation(candidates, resolved);
      provenanceHost.innerHTML = '';
      provenanceHost.appendChild(el('p', {class: 'dl-muted dl-provenance', text: resolved.mode === 'source' ? populationProvenance(resolved) : provenance(rev).textContent}));
      status.textContent = resolved.note || '';
      var result = resolved.evaluation;
      var c = result.counts;
      var outside = resolved.mode === 'source' ? result.rows.filter(function (r) { return r.inResult === false; }).length : 0;
      summary.textContent = current.length
        ? c.included + ' included · ' + c.near + ' near ' + (c.near === 1 ? 'miss' : 'misses') + ' · ' + c.unknown + ' unknown · ' + c.excluded + ' excluded' +
          (resolved.mode === 'source' ? ' · ' + outside + ' not in this result' : '')
        : 'Add a condition to pull an edge.';
      edges.innerHTML = '';
      if (current.length) {
        edges.appendChild(el('h4', {text: 'Near misses (one condition missed)'}));
        var near = el('ul', {class: 'dl-list', 'aria-label': 'Near misses'});
        renderRows(near, result.ranked.near, object, current);
        edges.appendChild(near);
        edges.appendChild(el('h4', {text: 'Unknown (evidence needed to decide)'}));
        var unknown = el('ul', {class: 'dl-list', 'aria-label': 'Unknown'});
        renderRows(unknown, result.ranked.unknown, object, current);
        edges.appendChild(unknown);
        edges.appendChild(el('h4', {text: 'Included'}));
        var included = el('ul', {class: 'dl-list', 'aria-label': 'Included'});
        renderRows(included, result.ranked.included, object, current);
        edges.appendChild(included);
      }
      edges.hidden = !showEdges;
    }

    var addButton = button('Add condition', function () {
      var next = cohortState(rev).conditions.concat([defaultCondition(object, cohortState(rev).conditions)]);
      commitConditions(next);
    }, !editable);
    var toggle = button('Show near misses', function () {
      showEdges = !showEdges;
      setPressed(toggle, showEdges);
      edges.hidden = !showEdges;
      toggleLabel(toggle, showEdges);
    });
    setPressed(toggle, false);
    var bar = el('div', {class: 'dl-bar'}, [addButton, toggle]);

    // Read the approved rule's conditions. Compiled once per result and kept with it.
    var rule = rev.skill && typeof rev.skill.name === 'string' ? rev.skill : null;
    if (rule) {
      var clauseHost = el('div', {class: 'dl-clauses'});
      var saved = readBucket(rev, COHORT_ID).clauses;
      var readRule = button('Read the approved rule’s conditions', function () {
        readRule.disabled = true;
        status.textContent = 'Reading the approved rule…';
        postJson(ENDPOINT, {action: 'compile', rule: ruleBody(rule), headers: object.fields})
          .then(function (reply) {
            var clauses = clausesFromTable(reply.table, object.fields, rule);
            var saveBucket = bucket(rev, COHORT_ID);
            saveBucket.clauses = clauses;
            saveBucket.compiledFor = rule.name;
            persistSafely(ctx);
            status.textContent = clauses.length ? 'Read ' + clauses.length + ' single-test clause' + (clauses.length === 1 ? '' : 's') + ' from the rule.' : 'The rule has no clause that is a single set of conditions.';
            renderClauses(clauses);
          })
          .catch(function (error) {
            status.textContent = error.message || 'The rule could not be read.';
          })
          .then(function () { readRule.disabled = false; });
      }, false);
      bar.appendChild(readRule);
      renderClauses(Array.isArray(saved) ? saved : []);
      function renderClauses(clauses) {
        clauseHost.innerHTML = '';
        if (!clauses.length) return;
        var options = clauses.map(function (clause) {
          return {value: clause.id, label: 'Clause · ' + (clause.outcome || 'outcome') + ' · ' + clause.quote.slice(0, 80)};
        });
        var pick = root.CanvasInteractions.select('Approved rule clause', options, '', function (value) {
          var chosen = clauses.filter(function (clause) { return clause.id === value; })[0];
          if (!chosen) return;
          var saveBucket = bucket(rev, COHORT_ID);
          saveBucket.clauseId = chosen.id;
          persistSafely(ctx);
          commitConditions(chosen.conditions);
        });
        clauseHost.appendChild(pick);
      }
      container.appendChild(clauseHost);
    }

    container.appendChild(heading);
    container.appendChild(intro);
    container.appendChild(provenanceHost);
    container.appendChild(populationHost);
    container.appendChild(fieldset);
    container.appendChild(bar);
    container.appendChild(summary);
    container.appendChild(status);
    container.appendChild(edges);
    render();
  }

  // What the population is. The lens sees only the rows of this saved result, and a
  // result can be a filtered view of a larger source. The sentence says which.
  function provenance(rev) {
    var sources = Array.isArray(rev.sources) ? rev.sources : [];
    var packets = sources.filter(function (source) { return !source.parentId && !/\bApproved outcomes, in priority order:/.test(source.text || ''); });
    var cited = {};
    rev.object.rows.forEach(function (row) { (row.sources || []).forEach(function (id) { cited[id] = true; }); });
    var uncited = rev.object.rows.filter(function (row) { return !(row.sources || []).length; }).length;
    var text = 'Population: the ' + rev.object.rows.length + ' rows of this saved result only' +
      (packets.length ? ', read from ' + packets.length + ' source' + (packets.length === 1 ? '' : 's') + ' (' + packets.map(function (p) { return p.title; }).join('; ') + ')' : '') +
      '. Rows the source never returned are not here: “included” means included among these rows.' +
      (uncited ? ' ' + uncited + ' row' + (uncited === 1 ? ' cites' : 's cite') + ' no source.' : '');
    return el('p', {class: 'dl-muted dl-provenance', text: text});
  }

  function toggleLabel(button, open) {
    var target = button && button.tagName === 'BUTTON' ? button : (button && button.querySelector && button.querySelector('button'));
    if (target) target.textContent = open ? 'Hide near misses' : 'Show near misses';
  }

  function ruleBody(rule) {
    return {name: rule.name, instructions: rule.instructions, outcomes: rule.outcomes};
  }

  // ---------------------------------------------------------------------------
  // Interaction 2: challenge one piece of evidence.
  // ---------------------------------------------------------------------------

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body)
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) throw new Error(data.error || 'The request failed (' + response.status + ').');
        return data;
      });
    });
  }

  function challengeState(rev) {
    var saved = readBucket(rev, CHALLENGE_ID);
    return {
      muted: Array.isArray(saved.muted) ? saved.muted.filter(function (id) { return typeof id === 'string'; }) : [],
      result: saved.result && typeof saved.result === 'object' ? saved.result : null,
      rule: saved.rule && typeof saved.rule === 'object' && typeof saved.rule.name === 'string' ? saved.rule : null
    };
  }

  // Saved rules whose outcomes cover the labels of an outcome column in this result. The
  // column is the named outcome column when there is one; otherwise any column with two
  // to six distinct labels is a candidate. A rule is offered, never chosen for the person.
  function savedRuleChoices(object, skills) {
    var list = (Array.isArray(skills) ? skills : []).filter(function (skill) {
      return skill && typeof skill.name === 'string' && typeof skill.instructions === 'string' && Array.isArray(skill.outcomes);
    });
    var named = object.fields.findIndex(function (f) { return OUTCOME_FIELD.test(String(f).trim()); });
    var columns = named >= 0 ? [named] : object.fields.map(function (_, index) { return index; });
    var labelSets = columns.map(function (index) {
      var seen = [];
      object.rows.forEach(function (row) {
        var value = cellText(row.cells[index]);
        if (value && seen.indexOf(value) < 0) seen.push(value);
      });
      return seen;
    }).filter(function (labels) {
      // A named outcome column is the decision itself, so one label is enough; an
      // unnamed column must look like a decision (two to six labels) to be a candidate.
      var minimum = named >= 0 ? 1 : 2;
      return labels.length >= minimum && labels.length <= 6;
    });
    return list.filter(function (skill) {
      return labelSets.some(function (labels) {
        return labels.every(function (label) { return label === NEED_EVIDENCE || skill.outcomes.indexOf(label) >= 0; });
      });
    });
  }

  function renderChallenge(ctx, container) {
    var rev = ctx.rev;
    var object = rev.object;
    var sources = Array.isArray(rev.sources) ? rev.sources : [];
    var editable = ctx.editable !== false;
    container.innerHTML = '';
    container.classList.add('dl-challenge');

    var state = challengeState(rev);
    var rows = object.rows;
    var headingNode = el('h3', {text: 'Would we still decide the same?'});
    var intro = el('p', {class: 'dl-muted', text: 'Mute a piece of evidence to see which decisions it holds up. Only the decisions that read it are recomputed, under the same approved rule. The original decisions stay on screen.'});
    var status = el('p', {class: 'dl-status', role: 'status', 'aria-live': 'polite'});
    container.appendChild(headingNode);
    container.appendChild(intro);
    container.appendChild(status);

    if (!rows.length || !sources.length) {
      container.appendChild(el('p', {class: 'dl-muted', text: 'This result has no cited evidence to challenge.'}));
      return;
    }

    // The held rule: the rule the result says it applied, else a saved rule the operator
    // picks. A saved rule is offered only when it carries every outcome in this result.
    var rule = rev.skill && typeof rev.skill.name === 'string' ? ruleBody(rev.skill) : (state.rule || null);
    if (!rule) {
      var choices = savedRuleChoices(object, ctx.skills);
      if (!choices.length) {
        container.appendChild(el('p', {class: 'dl-muted', text: 'This result does not say which approved rule it applied, and no saved rule has all of its outcomes. Teach or pick a rule first.'}));
        return;
      }
      var choose = el('select', {'aria-label': 'Saved rule to hold fixed'});
      choices.forEach(function (candidate, index) { choose.appendChild(option(String(index), candidate.name, index === 0)); });
      var useRule = button('Hold this rule fixed', function () {
        var chosen = choices[Number(choose.value)];
        var saveBucket = bucket(rev, CHALLENGE_ID);
        saveBucket.rule = ruleBody(chosen);
        persistSafely(ctx);
        renderChallenge(ctx, container);
      }, !editable);
      container.appendChild(el('div', {class: 'dl-bar'}, [labelled('Saved rule', choose), useRule]));
      return;
    }
    renderBody(rule, state);

    function renderBody(rule, stateNow) {
      var held = el('p', {class: 'dl-muted', text: 'Held rule: ' + rule.name + ' · outcomes ' + rule.outcomes.join(', ')});
      container.appendChild(held);
      var premises = evidenceReaders(object, sources);
      if (!premises.length) {
        container.appendChild(el('p', {class: 'dl-muted', text: 'No decision cites evidence that can be muted.'}));
        return;
      }
      var list = el('ul', {class: 'dl-premises', 'aria-label': 'Evidence read by decisions'});
      premises.forEach(function (reader) {
        var id = reader.source.id;
        var muted = stateNow.muted.indexOf(id) >= 0;
        var toggleId = 'dl-mute-' + id;
        var box = el('input', {type: 'checkbox', role: 'switch', id: toggleId, disabled: editable ? null : 'disabled'});
        box.checked = muted;
        box.addEventListener('change', function () {
          var saveBucket = bucket(rev, CHALLENGE_ID);
          var next = challengeState(rev).muted.filter(function (x) { return x !== id; });
          if (box.checked) next.push(id);
          saveBucket.muted = next;
          // A changed set of mutes makes the last recomputation stale; it is dropped, not
          // carried forward as if it still answered the new question.
          saveBucket.result = null;
          persistSafely(ctx);
          renderChallenge(ctx, container);
        });
        var readers = reader.rows.map(function (r) { return r.label; }).join(', ');
        var text = reader.source.text || '';
        var item = el('li', {class: 'dl-premise' + (muted ? ' dl-premise-muted' : '')}, [
          el('label', {for: toggleId, class: 'dl-switch'}, [
            box,
            el('span', {text: ' Mute “' + reader.source.title + '”'})
          ]),
          el('p', {class: 'dl-muted', text: 'Read by ' + reader.rows.length + ' ' + (reader.rows.length === 1 ? 'decision' : 'decisions') + ': ' + readers}),
          el('details', {class: 'dl-premise-open'}, [
            el('summary', {text: 'Open the exact evidence'}),
            el('blockquote', {text: text})
          ])
        ]);
        list.appendChild(item);
      });
      container.appendChild(list);

      var recompute = button('Would we still decide the same?', function () {
        var muted = challengeState(rev).muted;
        if (!muted.length) {
          status.textContent = 'Mute a piece of evidence first.';
          return;
        }
        recompute.disabled = true;
        status.textContent = 'Recomputing the decisions that read muted evidence…';
        postJson(ENDPOINT, {
          action: 'challenge',
          object: object,
          sources: sources,
          rule: ruleBody(rule),
          muted: muted
        }).then(function (reply) {
          var saveBucket = bucket(rev, CHALLENGE_ID);
          saveBucket.result = reply;
          persistSafely(ctx);
          renderChallenge(ctx, container);
          status.textContent = reply.results.length
            ? reply.results.length + ' decision' + (reply.results.length === 1 ? '' : 's') + ' recomputed; ' + reply.unaffected + ' untouched.'
            : 'No decision reads the muted evidence. All ' + reply.unaffected + ' stay.';
        }).catch(function (error) {
          status.textContent = error.message || 'The decisions could not be recomputed.';
          recompute.disabled = false;
        });
      }, !editable || !stateNow.muted.length);
      var restore = button('Restore all evidence', function () {
        var saveBucket = bucket(rev, CHALLENGE_ID);
        saveBucket.muted = [];
        saveBucket.result = null;
        persistSafely(ctx);
        renderChallenge(ctx, container);
      }, !editable || !stateNow.muted.length);
      container.appendChild(el('div', {class: 'dl-bar'}, [recompute, restore]));

      if (stateNow.result && Array.isArray(stateNow.result.results)) {
        container.appendChild(renderResults(stateNow.result));
      }
    }
  }

  function renderResults(result) {
    var wrap = el('section', {class: 'dl-results', 'aria-label': 'Recomputed decisions'});
    wrap.appendChild(el('h4', {text: 'Recomputed under “' + result.rule + '”'}));
    if (!result.results.length) {
      wrap.appendChild(el('p', {class: 'dl-muted', text: 'No decision reads the muted evidence.'}));
      return wrap;
    }
    var table = el('table', {class: 'dl-table'});
    table.appendChild(el('caption', {class: 'sronly', text: 'Original and recomputed decision per row'}));
    var head = el('tr', {}, [el('th', {scope: 'col', text: 'Row'}), el('th', {scope: 'col', text: 'Original'}), el('th', {scope: 'col', text: 'Without muted evidence'}), el('th', {scope: 'col', text: 'Effect'}), el('th', {scope: 'col', text: 'Why'})]);
    table.appendChild(el('thead', {}, [head]));
    var body = el('tbody');
    result.results.forEach(function (item) {
      var effect = item.status === 'stays' ? 'Stays' : item.status === 'unknown' ? 'Loses support' : 'Changes';
      var why = item.status === 'unknown' ? (item.need ? 'Needs: ' + item.need + '. ' : '') + item.reason : item.reason;
      body.appendChild(el('tr', {class: 'dl-effect-' + item.status}, [
        el('th', {scope: 'row', text: item.label}),
        el('td', {text: item.before || '—'}),
        el('td', {text: item.after}),
        el('td', {text: effect}),
        el('td', {text: why + (item.warning ? ' ' + item.warning : '')})
      ]));
    });
    table.appendChild(body);
    wrap.appendChild(table);
    if (result.unaffected) wrap.appendChild(el('p', {class: 'dl-muted', text: result.unaffected + ' decision' + (result.unaffected === 1 ? '' : 's') + ' did not read muted evidence and were not recomputed.'}));
    return wrap;
  }

  // ---------------------------------------------------------------------------
  // Registration
  // ---------------------------------------------------------------------------

  // A challenge needs grounded decisions: an outcome column whose labels the held rule
  // defines, and rows that cite evidence. A raw table (a CRM snapshot, an export with no
  // decision) is not a decision, so the challenge is not offered for it.
  function challengeAvailable(ctx) {
    var rev = ctx && ctx.rev;
    var object = rev && rev.object;
    if (!object || !Array.isArray(object.rows) || !object.rows.length) return false;
    if (!object.rows.some(function (row) { return Array.isArray(row.sources) && row.sources.length; })) return false;
    var sources = Array.isArray(rev.sources) ? rev.sources : [];
    if (!sources.length) return false;
    if (rev.skill && typeof rev.skill.name === 'string' && Array.isArray(rev.skill.outcomes)) {
      return outcomeFieldIndex(object, rev.skill.outcomes) >= 0;
    }
    // No rule was saved with the result: a saved rule must be selectable that covers its labels.
    return savedRuleChoices(object, ctx.skills).length > 0;
  }

  function available(kind) {
    return function (ctx) {
      var rev = ctx && ctx.rev;
      if (!rev || !rev.object || !Array.isArray(rev.object.rows) || !rev.object.rows.length) return false;
      if (kind === 'challenge') return challengeAvailable(ctx);
      return rev.object.fields.length > 0;
    };
  }

  var cohortInteraction = {
    id: COHORT_ID,
    title: 'Edge of the cohort',
    available: available('cohort'),
    render: renderCohort
  };

  var challengeInteraction = {
    id: CHALLENGE_ID,
    title: 'Would we still decide the same?',
    available: available('challenge'),
    render: renderChallenge
  };

  return {
    cohortInteraction: cohortInteraction,
    challengeInteraction: challengeInteraction,
    ENDPOINT: ENDPOINT,
    // Pure core, exported for tests.
    testCondition: testCondition,
    cleanConditions: cleanConditions,
    evaluateCohort: evaluateCohort,
    readSourceTable: readSourceTable,
    candidateSources: candidateSources,
    effectiveMapping: effectiveMapping,
    populationFor: populationFor,
    rankRows: rankRows,
    numericSpan: numericSpan,
    clausesFromTable: clausesFromTable,
    outcomeFieldIndex: outcomeFieldIndex,
    premisesOf: premisesOf,
    evidenceReaders: evidenceReaders,
    mutedClosure: mutedClosure,
    parseNumber: parseNumber,
    booleanValue: booleanValue,
    columnKind: columnKind
  };
});
