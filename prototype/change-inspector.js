/* Change inspector — explain the change between two saved reads in one click,
 * and catch a manual edit when fresh data arrives.
 *
 * window.ChangeInspector is the testable core: amounts, table parsing, read
 * scopes, diffing, row identity and reconciliation decisions. It is pure: no
 * network, no storage, no model calls, and every figure it reports traces to a
 * source id the operator can open.
 *
 * Registered as a CanvasInteractions feature when the shared registry is
 * present. It owns no markup outside the container it is handed, styles its own
 * elements through change-inspector.css, and uses only the ctx the host passes:
 *
 *   render(ctx, container)     the compare panel (#1) and the edit-conflict
 *                              panel (#6); keyboard-operable native controls.
 *   onEdit(ctx, change)        captures the edit base immutably on the first
 *                              edit of a record+field, then tracks the local
 *                              value. Row identity is a stable key — a connector
 *                              identity value, a natural key field, or the row's
 *                              own excerpt — never a row index.
 *   onRevision(ctx, prev)      reconciles stored local edits against the fresh
 *                              revision: preserves local-only edits on common
 *                              keys, and raises one three-way conflict
 *                              (base / local / incoming) per record+field when
 *                              the upstream moved and the edit differs. A
 *                              resolution is stored with its revision, and a
 *                              later refresh with the same incoming value never
 *                              restarts the conflict.
 *   decorate(ctx, panel)       marks conflicted cells in place and anchors an
 *                              inline resolver popover to the cell.
 *
 * Coverage: a read says whether it saw the whole set through its readReceipt
 * ({keyField, complete, shown, total, observedAt}). A stored read without a
 * receipt has unknown coverage: entered/left are reported as indeterminate and
 * no departure is ever asserted from missing rows alone. Nothing here infers a
 * departure, an amount or a label that the sources do not state.
 */
(function (root) {
  'use strict';

  var FEATURE_ID = 'change-inspector';

  /* Stored metadata is additive JSON under record.interactions[id] and
     rev.interactions[id]. Bounds keep one stale record from filling storage. */
  var LIMITS = {
    edits: 200,
    conflicts: 100,
    resolutions: 400,
    rounds: 20,
    value: 4000,
    reads: 80,
    contributions: 400
  };

  var PARTIAL_TITLE = /\u00b7\s*(\d+)\s+of\s+(\d+)\s+rows?\b/;

  /* ------------------------------------------------------------------ */
  /* Amounts                                                             */
  /* ------------------------------------------------------------------ */

  var NUMBER_BODY = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?|\\.\\d+';
  /* Same shapes calculations.mjs accepts: sign, currency symbol, number, %. */
  var AMOUNT_PATTERN = new RegExp('^([+-])?\\s*([$\u20ac\u00a3\u00a5])?\\s*([+-])?\\s*(' + NUMBER_BODY + ')\\s*(%)?$');

  function parseAmount(raw) {
    if (typeof raw !== 'string') return null;
    var text = raw.replace(/\u00a0/g, ' ').trim();
    if (!text) return null;
    var match = AMOUNT_PATTERN.exec(text);
    if (!match) return null;
    var firstSign = match[1] || '';
    var symbol = match[2] || '';
    var secondSign = match[3] || '';
    var body = match[4];
    var percent = match[5] || '';
    if (symbol && percent) return null;
    if (firstSign && secondSign && firstSign !== secondSign) return null;
    var sign = secondSign || firstSign;
    var number = Number(body.replace(/,/g, ''));
    if (!Number.isFinite(number)) return null;
    return {
      value: sign === '-' ? -number : number,
      unit: symbol || (percent ? '%' : ''),
      decimals: body.includes('.') ? body.split('.')[1].length : 0
    };
  }

  /* The column or field names an operator writes often state the currency
     ("Amount in USD"). The display uses that label, never the cell text: a
     bare 48000 next to a USD-labelled column reads as $48,000. Only explicit
     currency words map to a symbol; a generic word like "amount" maps to
     nothing. */
  var CURRENCY_WORDS = [
    [/\b(?:usd|us\$|dollars?)\b|\$/i, '$'],
    [/\b(?:eur|euros?)\b|€/i, '€'],
    [/\b(?:gbp|pounds?)\b|£/i, '£'],
    [/¥|\b(?:jpy|yen)\b/i, '¥']
  ];

  function currencyHint(labels) {
    var text = (Array.isArray(labels) ? labels : [labels]).filter(function (label) {
      return typeof label === 'string';
    }).join(' \u00b7 ');
    for (var i = 0; i < CURRENCY_WORDS.length; i += 1) {
      if (CURRENCY_WORDS[i][0].test(text)) return CURRENCY_WORDS[i][1];
    }
    return '';
  }

  function displayUnit(contribution, hint) {
    var side = contribution.to && contribution.to.amount ? contribution.to.amount : contribution.from && contribution.from.amount;
    return (side && side.unit) || hint || '';
  }

  function sameUnit(a, b) {
    return (a && a.unit || '') === (b && b.unit || '');
  }

  /* Display form: "$48,000", "-$9,000", "45%". Display only — values are
     computed from the parsed numbers, never re-parsed from this text. */
  function formatAmount(amount) {
    if (!amount || !Number.isFinite(amount.value)) return '';
    var negative = amount.value < 0;
    var magnitude = Math.abs(amount.value);
    var money = Boolean(amount.unit) && amount.unit !== '%';
    var digits;
    if (money) {
      var cents = Math.round(magnitude * 100) / 100;
      var whole = String(Math.trunc(cents));
      var grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      var fraction = cents % 1 ? ('.' + cents.toFixed(2).split('.')[1]) : '';
      digits = grouped + fraction;
    } else if (amount.unit === '%') {
      digits = String(Math.round(magnitude * 100) / 100);
    } else {
      digits = String(magnitude).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }
    if (amount.unit === '%') return (negative ? '-' : '') + digits + '%';
    return (negative ? '-' : '') + (amount.unit || '') + digits;
  }

  /* Signed delta for display: "+$3,000", "\u2212$9,000", "$0". */
  function formatSigned(value, unit) {
    if (!Number.isFinite(value)) return '';
    var amount = { value: Math.abs(value), unit: unit || '' };
    var body = formatAmount(amount);
    if (value > 0) return '+' + body;
    if (value < 0) return '\u2212' + body;
    return body;
  }

  function formatWhen(iso) {
    if (typeof iso !== 'string' || !iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit'
    });
  }

  /* ------------------------------------------------------------------ */
  /* Snapshot tables (page-local mirror of work-object.mjs's reader)     */
  /* ------------------------------------------------------------------ */

  function parseRecords(text, delimiter) {
    var records = [];
    var cells = [];
    var cell = '';
    var quoted = false;
    var line = 1;
    var recordLine = 1;
    for (var index = 0; index < text.length; index += 1) {
      var char = text[index];
      if (quoted) {
        if (char === '"') {
          if (text[index + 1] === '"') { cell += '"'; index += 1; } else { quoted = false; }
        } else {
          if (char === '\n') line += 1;
          cell += char;
        }
        continue;
      }
      if (char === '"') { quoted = true; continue; }
      if (char === delimiter) { cells.push(cell); cell = ''; continue; }
      if (char === '\r') continue;
      if (char === '\n') {
        cells.push(cell); cell = '';
        records.push({ cells: cells, line: recordLine });
        cells = []; line += 1; recordLine = line;
        continue;
      }
      cell += char;
    }
    if (cell.length || cells.length) {
      cells.push(cell);
      records.push({ cells: cells, line: recordLine });
    }
    return records;
  }

  function looksTabular(text) {
    var lines = text.split('\n').map(function (line) { return line.trim(); }).filter(Boolean).slice(0, 12);
    if (lines.length < 2) return null;
    var best = null;
    var delimiters = [',', '\t', ';', '|'];
    for (var i = 0; i < delimiters.length; i += 1) {
      var delimiter = delimiters[i];
      var counts = lines.map(function (line) { return parseRecords(line, delimiter)[0].cells.length - 1; });
      var headerCount = counts[0];
      if (headerCount < 1) continue;
      var agreeing = counts.filter(function (count) { return count === headerCount; }).length;
      if (agreeing < 2) continue;
      if (!best || headerCount > best.headerCount) best = { delimiter: delimiter, headerCount: headerCount };
    }
    return best ? best.delimiter : null;
  }

  function parseTable(text) {
    if (typeof text !== 'string') return null;
    var clean = text.replace(/^\uFEFF/, '');
    var delimiter = looksTabular(clean);
    if (!delimiter) return null;
    var records = parseRecords(clean, delimiter).filter(function (record) {
      return record.cells.some(function (cell) { return String(cell).trim(); });
    });
    if (records.length < 2) return null;
    var header = records[0].cells.map(function (cell, index) {
      return String(cell).trim() || 'column ' + (index + 1);
    });
    var lines = clean.split('\n');
    var rows = [];
    for (var i = 1; i < records.length; i += 1) {
      var record = records[i];
      var cells = record.cells.map(function (cell) { return String(cell).trim(); });
      while (cells.length < header.length) cells.push('');
      var start = Math.max(0, record.line - 1);
      var stop = i + 1 < records.length ? Math.max(start, records[i + 1].line - 1) : lines.length;
      rows.push({ cells: cells.slice(0, header.length), line: record.line, text: lines.slice(start, stop).join('\n').trim() });
    }
    return rows.length ? { delimiter: delimiter, header: header, rows: rows } : null;
  }

  /* ------------------------------------------------------------------ */
  /* Read scopes: one connector snapshot per read                        */
  /* ------------------------------------------------------------------ */

  function clipped(value, max) {
    var text = typeof value === 'string' ? value : '';
    return text.length > max ? text.slice(0, max) : text;
  }

  /* The stored shape of one fetched snapshot: {keyField, complete, shown,
     total, observedAt}. Anything else is refused, so a hostile or stale blob
     cannot smuggle structure into the diff. */
  function readReceiptOf(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var receipt = {};
    if (typeof raw.keyField === 'string' && raw.keyField.trim()) receipt.keyField = clipped(raw.keyField.trim(), 200);
    if (typeof raw.complete === 'boolean') receipt.complete = raw.complete;
    if (Number.isFinite(raw.shown) && raw.shown >= 0) receipt.shown = raw.shown;
    if (Number.isFinite(raw.total) && raw.total >= 0) receipt.total = raw.total;
    if (typeof raw.observedAt === 'string' && raw.observedAt) receipt.observedAt = clipped(raw.observedAt, 64);
    return Object.keys(receipt).length ? receipt : null;
  }

  /* One snapshot becomes a scope when it parses as a table. Coverage is the
     receipt when one is stored; otherwise a partial marker in the saved title
     is the only durable evidence, and its absence stays "unknown". */
  function readScope(source) {
    if (!source || typeof source.id !== 'string' || typeof source.text !== 'string') return null;
    if (!/^cnx-/.test(source.id) || source.parentId) return null;
    var table = parseTable(source.text);
    if (!table) return null;
    var receipt = readReceiptOf(source.readReceipt);
    var title = String(source.title || '');
    var partialTitle = PARTIAL_TITLE.exec(title);
    var complete;
    if (receipt && typeof receipt.complete === 'boolean') complete = receipt.complete;
    else if (partialTitle) complete = Number(partialTitle[1]) >= Number(partialTitle[2]);
    else complete = null;
    var keyIndex = 0;
    if (receipt && receipt.keyField) {
      var named = table.header.indexOf(receipt.keyField);
      if (named >= 0) keyIndex = named;
    }
    var rows = [];
    var seen = {};
    var duplicateKeys = false;
    for (var i = 0; i < table.rows.length; i += 1) {
      var row = table.rows[i];
      var key = row.cells[keyIndex];
      if (!key) { duplicateKeys = true; continue; }
      if (seen[key]) { duplicateKeys = true; continue; }
      seen[key] = true;
      rows.push({ key: key, cells: row.cells, line: row.line, text: row.text });
    }
    return {
      sourceId: source.id,
      title: title,
      capabilityId: typeof source.capabilityId === 'string' ? source.capabilityId : '',
      keyField: receipt && receipt.keyField ? receipt.keyField : table.header[keyIndex],
      complete: complete,
      shown: receipt && Number.isFinite(receipt.shown) ? receipt.shown : rows.length,
      total: receipt && Number.isFinite(receipt.total) ? receipt.total : rows.length,
      observedAt: receipt && receipt.observedAt ? receipt.observedAt : '',
      header: table.header,
      keyIndex: keyIndex,
      rows: rows,
      duplicateKeys: duplicateKeys
    };
  }

  function readScopes(revSources) {
    var scopes = [];
    var list = Array.isArray(revSources) ? revSources : [];
    for (var i = 0; i < list.length; i += 1) {
      var scope = readScope(list[i]);
      if (scope) scopes.push(scope);
    }
    return scopes;
  }

  /* Object field -> snapshot column, read from the stored column lineage
     ("Column 4 of the snapshot, copied as read."). Labels may differ between
     the object and the snapshot; the basis is the binding. A basis without a
     column number ("use=tables, maps to column header in source table") binds
     nothing here; the value match below takes over. */
  var BASIS_COLUMN = /Column (\d+) of the snapshot/;

  /* Display layers rename fields ("Amount in USD (sourced)"). Matching never
     trusts the displayed label alone: the parenthetical is display dressing,
     and identity lives in the snapshot column, not in the wording. */
  function normalizeField(label) {
    return String(label || '').replace(/\s*\([^()]*\)\s*$/, '').trim().toLowerCase();
  }

  function fieldMatches(a, b) {
    return Boolean(a && b) && normalizeField(a) === normalizeField(b) && normalizeField(a) !== '';
  }

  function columnBasisFor(object, field) {
    if (!object || !Array.isArray(object.columns)) return -1;
    for (var i = 0; i < object.columns.length; i += 1) {
      var column = object.columns[i];
      if (column && column.field === field && typeof column.basis === 'string') {
        var match = BASIS_COLUMN.exec(column.basis);
        if (match) return Number(match[1]) - 1;
        return -1;
      }
    }
    return -1;
  }

  /* ------------------------------------------------------------------ */
  /* Entries and the diff                                                */
  /* ------------------------------------------------------------------ */

  function entryLabel(cells, skipIndexes) {
    for (var i = 0; i < cells.length; i += 1) {
      if (skipIndexes.indexOf(i) >= 0) continue;
      if (cells[i]) return cells[i];
    }
    return '';
  }

  function entriesFromScope(scope, column) {
    var entries = new Map();
    var ambiguous = scope.duplicateKeys;
    var skip = [scope.keyIndex];
    if (column >= 0 && column !== scope.keyIndex) skip.push(column);
    for (var i = 0; i < scope.rows.length; i += 1) {
      var row = scope.rows[i];
      var amount = column >= 0 ? parseAmount(row.cells[column] || '') : null;
      entries.set(row.key, {
        key: row.key,
        label: entryLabel(row.cells, [scope.keyIndex, column]),
        amount: amount,
        amountRaw: column >= 0 ? (row.cells[column] || '') : '',
        sourceIds: [scope.sourceId],
        line: row.text,
        at: scope.observedAt
      });
    }
    return { entries: entries, ambiguous: ambiguous };
  }

  function entriesFromObject(object, options) {
    var entries = new Map();
    var ambiguous = false;
    var fields = (object && object.fields) || [];
    var matchAt = fields.indexOf(options.matchField);
    var amountAt = fields.indexOf(options.amountField);
    if (matchAt < 0 || amountAt < 0) return { entries: entries, ambiguous: false };
    var rows = (object && object.rows) || [];
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var cells = Array.isArray(row && row.cells) ? row.cells : [];
      var key = String(cells[matchAt] || '').trim();
      if (!key) continue;
      if (entries.has(key)) { ambiguous = true; continue; }
      var labelCell = fields.findIndex(function (field, index) {
        return index !== matchAt && index !== amountAt && String(cells[index] || '').trim();
      });
      entries.set(key, {
        key: key,
        label: labelCell >= 0 ? String(cells[labelCell]).trim() : '',
        amount: parseAmount(String(cells[amountAt] || '')),
        amountRaw: String(cells[amountAt] || ''),
        sourceIds: Array.isArray(row.sources) ? row.sources.slice() : [],
        line: null,
        at: ''
      });
    }
    return { entries: entries, ambiguous: ambiguous };
  }

  /* The headline a panel shows for a diff. Kept pure so the browser and the
     tests read the same sentence from the same numbers. */
  function headlineFor(diff, hint) {
    if (!(diff && diff.fromTotal && diff.toTotal)) return 'Totals could not be compared as written.';
    var unit = diff.fromTotal.unit || diff.toTotal.unit || hint || '';
    return formatAmount({ value: diff.fromTotal.value, unit: diff.fromTotal.unit || unit })
      + ' \u2192 ' + formatAmount({ value: diff.toTotal.value, unit: diff.toTotal.unit || unit })
      + (diff.totalDelta != null ? ' (' + formatSigned(diff.totalDelta, unit) + ')' : '');
  }

  /* One diff over matched identity keys. Departures ("left") are asserted only
     when the later read is known complete; arrivals ("entered") only when the
     earlier read is. Otherwise the pair is reported as indeterminate and the
     totals carry a caveat. */
  function diffEntries(fromEntries, toEntries, coverage) {
    var from = fromEntries instanceof Map ? fromEntries : new Map();
    var to = toEntries instanceof Map ? toEntries : new Map();
    var fromComplete = coverage && coverage.fromComplete === true;
    var toComplete = coverage && coverage.toComplete === true;
    var contributions = [];
    var keys = new Set();
    from.forEach(function (value, key) { keys.add(key); });
    to.forEach(function (value, key) { keys.add(key); });
    keys.forEach(function (key) {
      var f = from.get(key) || null;
      var t = to.get(key) || null;
      var kind;
      var delta = null;
      var note = '';
      if (f && t) {
        if (f.amount && t.amount && sameUnit(f.amount, t.amount)) {
          delta = t.amount.value - f.amount.value;
          kind = delta === 0 ? 'unchanged' : 'changed';
        } else {
          kind = 'changed';
          note = 'The amounts could not be compared as written: '
            + (f.amountRaw || 'blank') + ' and ' + (t.amountRaw || 'blank') + '.';
        }
      } else if (t && !f) {
        if (fromComplete) {
          kind = 'entered';
          delta = t.amount ? t.amount.value : null;
          if (!t.amount) note = 'The arrived row states no comparable amount.';
        } else {
          kind = 'uncertain-entered';
          note = 'The earlier read does not state complete coverage, so this row is not claimed as new.';
        }
      } else if (f && !t) {
        if (toComplete) {
          kind = 'left';
          delta = f.amount ? -f.amount.value : null;
          if (!f.amount) note = 'The departed row stated no comparable amount.';
        } else {
          kind = 'uncertain-left';
          note = 'The later read does not state complete coverage, so no departure is claimed.';
        }
      }
      contributions.push({
        key: key,
        label: (t && t.label) || (f && f.label) || key,
        kind: kind,
        delta: delta,
        note: note,
        from: f,
        to: t
      });
    });
    contributions.sort(function (a, b) {
      var label = String(a.label).localeCompare(String(b.label));
      return label !== 0 ? label : String(a.key).localeCompare(String(b.key));
    });
    if (contributions.length > LIMITS.contributions) contributions.length = LIMITS.contributions;

    function total(entries) {
      var sum = 0;
      var unit = '';
      var readable = true;
      entries.forEach(function (entry) {
        if (!entry.amount) { readable = false; return; }
        if (!unit) unit = entry.amount.unit;
        else if (unit !== entry.amount.unit) readable = false;
        sum += entry.amount.value;
      });
      return readable ? { value: sum, unit: unit } : null;
    }

    var fromTotal = total(from);
    var toTotal = total(to);
    var totalDelta = fromTotal && toTotal && sameUnit(fromTotal, toTotal)
      ? toTotal.value - fromTotal.value
      : null;
    var caveats = [];
    if (coverage && coverage.fromComplete !== true) {
      caveats.push(coverage && coverage.fromComplete === false
        ? 'The earlier read was incomplete (' + (coverage.fromShown != null ? coverage.fromShown : '?') + ' of '
          + (coverage.fromTotal != null ? coverage.fromTotal : '?') + ' rows), so rows it missed are not claimed as new.'
        : 'The earlier read does not state its coverage, so rows it missed are not claimed as new.');
    }
    if (coverage && coverage.toComplete !== true) {
      caveats.push(coverage && coverage.toComplete === false
        ? 'The later read was incomplete (' + (coverage.toShown != null ? coverage.toShown : '?') + ' of '
          + (coverage.toTotal != null ? coverage.toTotal : '?') + ' rows), so departures are not claimed.'
        : 'The later read does not state its coverage, so departures are not claimed.');
    }
    return {
      contributions: contributions,
      fromTotal: fromTotal,
      toTotal: toTotal,
      totalDelta: totalDelta,
      caveats: caveats,
      coverage: { fromComplete: coverage ? coverage.fromComplete : null, toComplete: coverage ? coverage.toComplete : null }
    };
  }

  /* Default amount column for a scope pair: the earlier read's own bound
     column when the lineage binds one, else the first column whose values read
     as amounts on both sides. The operator can always override. */
  function defaultAmountColumn(fromScope, toScope, object) {
    if (!object || !Array.isArray(object.fields)) return -1;
    var fromBind = {};
    var toBind = {};
    var fields = [];
    for (var i = 0; i < object.fields.length; i += 1) {
      var field = object.fields[i];
      var fromColumn = columnBasisFor(object, field);
      var toColumn = toScope && toScope !== fromScope ? -1 : fromColumn;
      fields.push({ field: field, fromColumn: fromColumn, toColumn: toColumn });
    }
    function readable(scope, column) {
      if (column < 0 || column >= scope.header.length) return false;
      var seen = false;
      for (var j = 0; j < scope.rows.length; j += 1) {
        var cell = scope.rows[j].cells[column] || '';
        if (!String(cell).trim()) continue;
        seen = true;
        if (!parseAmount(String(cell))) return false;
      }
      return seen;
    }
    for (var k = 0; k < fields.length; k += 1) {
      var candidate = fields[k];
      if (candidate.fromColumn === candidate.toColumn
        && readable(fromScope, candidate.fromColumn) && (!toScope || readable(toScope, candidate.toColumn))) {
        return candidate.fromColumn;
      }
    }
    for (var column = 0; column < fromScope.header.length; column += 1) {
      if (column === fromScope.keyIndex) continue;
      if (readable(fromScope, column) && (!toScope || readable(toScope, column))) return column;
    }
    return -1;
  }

  /* ------------------------------------------------------------------ */
  /* Row identity for edits                                              */
  /* ------------------------------------------------------------------ */

  function normalize(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  /* The row's cited excerpts point back to the snapshot line it was copied
     from; that line carries the identity value. Exact normalized line text
     first, then the same containment rule connector-display uses when it had
     to rebuild a row. */
  function snapshotIdentity(row, revSources) {
    var scopes = readScopes(revSources);
    if (!scopes.length) return null;
    var cited = Array.isArray(row && row.sources) ? row.sources : [];
    for (var i = 0; i < cited.length; i += 1) {
      var parent = revSources.find(function (source) { return source && source.id === cited[i]; });
      if (!parent || !parent.parentId) continue;
      var scope = null;
      for (var s = 0; s < scopes.length; s += 1) {
        if (scopes[s].sourceId === parent.parentId) { scope = scopes[s]; break; }
      }
      if (!scope) continue;
      var excerpt = normalize(parent.text);
      if (!excerpt) continue;
      for (var r = 0; r < scope.rows.length; r += 1) {
        var candidate = scope.rows[r];
        if (normalize(candidate.text) === excerpt) {
          return {
            key: candidate.key, via: 'snapshot', field: scope.header[scope.keyIndex],
            scopeId: scope.capabilityId, keyField: scope.keyField,
            scope: scope, scopeRowIndex: r
          };
        }
      }
      for (var c = 0; c < scope.rows.length; c += 1) {
        var hay = normalize(scope.rows[c].text).toLowerCase();
        var needles = (Array.isArray(row.cells) ? row.cells : []).map(normalize).filter(Boolean).map(function (cell) {
          return cell.toLowerCase();
        });
        var covered = needles.length && needles.every(function (needle) { return hay.indexOf(needle) >= 0; });
        if (covered) {
          return {
            key: scope.rows[c].key, via: 'snapshot', field: scope.header[scope.keyIndex],
            scopeId: scope.capabilityId, keyField: scope.keyField,
            scope: scope, scopeRowIndex: c
          };
        }
      }
    }
    return null;
  }

  /* A field every row fills distinctly is a natural key. The metadata hint
     wins so a later refresh keeps matching on the same field. */
  function naturalKeyField(object, hint) {
    var fields = (object && object.fields) || [];
    var rows = (object && object.rows) || [];
    if (hint) {
      var hinted = fields.find(function (field) { return fieldMatches(field, hint); });
      if (hinted) return hinted;
    }
    var candidates = [];
    for (var i = 0; i < fields.length; i += 1) {
      var seen = {};
      var ok = rows.length > 0;
      for (var r = 0; r < rows.length; r += 1) {
        var value = normalize((rows[r].cells || [])[i]);
        if (!value) { ok = false; break; }
        if (seen[value]) { ok = false; break; }
        seen[value] = true;
      }
      if (ok) candidates.push(fields[i]);
    }
    if (!candidates.length) return null;
    var named = candidates.find(function (field) { return /(^|_|\b)id($|_|\b)|^key$/i.test(field); });
    return named || candidates[0];
  }

  function rowIdentity(row, object, revSources, hint) {
    var fromSnapshot = snapshotIdentity(row, revSources);
    if (fromSnapshot && fromSnapshot.key) return fromSnapshot;
    var field = naturalKeyField(object, hint);
    if (field) {
      var value = normalize((row.cells || [])[object.fields.indexOf(field)]);
      if (value) return { key: value, via: 'field', field: field, scopeId: '', keyField: field };
    }
    var cited = Array.isArray(row && row.sources) ? row.sources : [];
    if (cited.length && cited[0]) return { key: 'excerpt:' + cited[0], via: 'excerpt', field: '', scopeId: '', keyField: '' };
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Stored metadata                                                     */
  /* ------------------------------------------------------------------ */

  function metaOf(host, name) {
    if (!host || typeof host !== 'object') return null;
    if (!host.interactions || typeof host.interactions !== 'object') host.interactions = {};
    if (!host.interactions[FEATURE_ID] || typeof host.interactions[FEATURE_ID] !== 'object') {
      host.interactions[FEATURE_ID] = {};
    }
    var meta = host.interactions[FEATURE_ID];
    if (name === 'record') {
      if (!meta.edits || typeof meta.edits !== 'object') meta.edits = {};
      if (!meta.conflicts || typeof meta.conflicts !== 'object') meta.conflicts = {};
      if (!meta.keyFields || typeof meta.keyFields !== 'object') meta.keyFields = {};
      if (!meta.mappings || typeof meta.mappings !== 'object') meta.mappings = {};
    }
    if (name === 'revision') {
      if (!meta.resolutions || typeof meta.resolutions !== 'object') meta.resolutions = {};
    }
    return meta;
  }

  function editKey(rowKey, field) {
    return rowKey + '\u0000' + field;
  }

  function stored(value) {
    return clipped(String(value == null ? '' : value), LIMITS.value);
  }

  function countOf(map) {
    return map ? Object.keys(map).length : 0;
  }

  /* The first edit writes the base down before the local value can move; the
     base is never rewritten afterwards. Reverting to the base value keeps the
     entry but marks it inactive, so a later refresh treats the field as
     untouched. */
  function captureEdit(record, identity, change) {
    var meta = metaOf(record, 'record');
    if (!meta || !identity || !identity.key) return null;
    var field = String(change.field || '');
    if (!field) return null;
    var basisColumn = Number.isInteger(change.basisColumn) ? change.basisColumn : -1;
    /* The canonical field is the snapshot column header when the lineage knows
       it — stable across display renames — else the label as written. */
    var canonicalField = typeof change.canonicalField === 'string' && change.canonicalField
      ? change.canonicalField
      : (identity.via === 'snapshot' && basisColumn >= 0 && identity.scope
        ? identity.scope.header[basisColumn]
        : field);
    var key = editKey(identity.key, canonicalField);
    var edits = meta.edits;
    var now = new Date().toISOString();
    var entry = edits[key];
    if (!entry) {
      if (countOf(edits) >= LIMITS.edits) return null;
      entry = edits[key] = {
        rowKey: identity.key,
        field: field,
        canonicalField: canonicalField,
        base: stored(change.before),
        local: stored(change.after),
        baseSourceId: stored(change.baseSourceId || ''),
        at: now,
        localAt: now,
        via: identity.via,
        scopeId: identity.scopeId || '',
        keyField: identity.keyField || '',
        basisColumn: basisColumn
      };
      if (identity.via === 'snapshot' || identity.via === 'field') {
        meta.keyFields[identity.scopeId || ''] = identity.keyField || identity.field || '';
      }
    } else {
      entry.local = stored(change.after);
      entry.localAt = now;
      if (basisColumn >= 0 && !Number.isInteger(entry.basisColumn)) entry.basisColumn = basisColumn;
    }
    entry.active = entry.local !== entry.base;
    /* An operator answering a live conflict by typing chooses that value
       without visiting the resolver: the base, the incoming figure, or a
       custom value (which stands as the local choice). */
    var conflict = meta.conflicts[key];
    if (conflict && !conflict.resolved) {
      var typed = entry.local === conflict.base ? 'base'
        : entry.local === conflict.incoming ? 'incoming'
          : entry.active ? 'local' : null;
      if (typed) {
        conflict.resolved = { choice: typed, incoming: conflict.incoming, at: now };
        conflict.local = entry.local;
        conflict.localAt = now;
      }
    }
    return entry;
  }

  /* Latest resolution for a key across the record's revisions. Resolutions
     live with the revision that carried the conflict, so they survive reload
     and older revisions keep their own history. Older ledgers keyed a display
     label; the canonical key is tried first, then the stored label. */
  function findResolution(record, rowKey, field, altField) {
    var revisions = (record && Array.isArray(record.revisions)) ? record.revisions : [];
    for (var i = revisions.length - 1; i >= 0; i -= 1) {
      var rev = revisions[i];
      var meta = rev && rev.interactions && rev.interactions[FEATURE_ID];
      var resolutions = meta && meta.resolutions;
      var found = resolutions && (resolutions[editKey(rowKey, field)]
        || (altField && altField !== field ? resolutions[editKey(rowKey, altField)] : null));
      if (found) return found;
    }
    return null;
  }

  function storeResolution(rev, rowKey, field, resolution) {
    var meta = metaOf(rev, 'revision');
    if (!meta) return;
    var map = meta.resolutions;
    if (countOf(map) >= LIMITS.resolutions && !map[editKey(rowKey, field)]) return;
    map[editKey(rowKey, field)] = {
      choice: resolution.choice,
      base: stored(resolution.base),
      local: stored(resolution.local),
      incoming: stored(resolution.incoming),
      at: resolution.at
    };
  }

  /* Reconcile every stored edit against the fresh revision. Decisions are
     computed here; the caller applies the writes. A row index appears only as
     a transient write pointer and is never stored. */
  var OUTCOME_BUCKET = { conflict: 'conflicts', preserved: 'preserved', matches: 'matches', reapplied: 'reapplied', 'at-base': 'matches' };

  function rowKeyOf(rows, object, revSources, rowKey) {
    for (var i = 0; i < rows.length; i += 1) {
      var identity = rowIdentity(rows[i], object, revSources, null);
      if (identity && identity.key === rowKey) return { index: i, identity: identity };
    }
    return null;
  }

  /* Which object field carries the stored edit in THIS revision. Order of
     trust: the stored snapshot column (lineage), then the values themselves
     against the snapshot rows, then the display label with its dressing
     stripped. Exact displayed labels are the last resort, never the rule. */
  function bindEntryField(entry, object, revSources, pairs) {
    var fields = (object && object.fields) || [];
    var scope = null;
    var scopes = readScopes(revSources);
    for (var s = 0; s < scopes.length; s += 1) {
      if (entry.scopeId && scopes[s].capabilityId === entry.scopeId) { scope = scopes[s]; break; }
    }
    var basisColumn = Number.isInteger(entry.basisColumn) ? entry.basisColumn : -1;

    if (scope && basisColumn >= 0 && basisColumn < scope.header.length) {
      for (var f = 0; f < fields.length; f += 1) {
        if (columnBasisFor(object, fields[f]) === basisColumn) {
          return { field: fields[f], column: f, via: 'lineage' };
        }
      }
      if (pairs && pairs.length) {
        var best = { field: null, column: -1, score: -1 };
        for (var g = 0; g < fields.length; g += 1) {
          var score = 0;
          for (var p = 0; p < pairs.length; p += 1) {
            var snapshotRow = scope.rows[pairs[p].scopeRowIndex];
            var objectRow = (object.rows[pairs[p].index].cells || []);
            if (normalize(objectRow[g]) === normalize(snapshotRow.cells[basisColumn])) score += 1;
          }
          if (score > best.score) best = { field: fields[g], column: g, score: score };
        }
        if (best.score > 0) return { field: best.field, column: best.column, via: 'values' };
      }
    }
    for (var l = 0; l < fields.length; l += 1) {
      if (fieldMatches(fields[l], entry.field)) return { field: fields[l], column: l, via: 'label' };
    }
    var canonical = entry.canonicalField || (scope && basisColumn >= 0 ? scope.header[basisColumn] : '');
    if (canonical) {
      for (var m = 0; m < fields.length; m += 1) {
        if (fieldMatches(fields[m], canonical)) return { field: fields[m], column: m, via: 'label' };
      }
    }
    return null;
  }

  /* Every snapshot-anchored row of the object, for value-based binding. */
  function snapshotPairs(rows, object, revSources, scopeId) {
    var pairs = [];
    for (var i = 0; i < rows.length; i += 1) {
      var identity = rowIdentity(rows[i], object, revSources, null);
      if (identity && identity.via === 'snapshot'
        && (!scopeId || identity.scopeId === scopeId) && Number.isInteger(identity.scopeRowIndex)) {
        pairs.push({ index: i, scopeRowIndex: identity.scopeRowIndex });
      }
    }
    return pairs;
  }

  /* The three-way decision for one stored edit against an incoming value.
     Shared by the same-record refresh and the cross-record fresh read. */
  function threeWayOutcome(entry, incoming, citedSource, record, rowKey, canonicalField, now) {
    var outcome = {
      rowKey: rowKey, field: entry.field, canonicalField: canonicalField || entry.field,
      base: entry.base, local: entry.local, incoming: incoming,
      baseSourceId: entry.baseSourceId || '', incomingSourceId: citedSource || '',
      at: now
    };
    if (incoming === entry.base) {
      /* The fresh read agrees with the original value: keep the local edit. */
      if (entry.local !== entry.base) outcome.write = entry.local;
      outcome.kind = entry.local !== entry.base ? 'preserved' : 'at-base';
      return outcome;
    }
    if (incoming === entry.local) {
      /* The fresh read already carries the operator's value. */
      outcome.kind = 'matches';
      return outcome;
    }
    var resolution = findResolution(record, rowKey, canonicalField || entry.field, entry.field);
    if (resolution && resolution.incoming === incoming) {
      var chosen = resolution.choice === 'local' ? entry.local
        : resolution.choice === 'incoming' ? incoming
          : resolution.choice === 'base' ? entry.base : null;
      if (chosen != null && chosen !== incoming) outcome.write = chosen;
      outcome.kind = 'reapplied';
      outcome.resolution = resolution;
      return outcome;
    }
    /* Upstream moved and the operator's value differs: one three-way conflict.
       A previous resolution to a different incoming value starts a new round
       with the standing value as the local side. */
    outcome.kind = 'conflict';
    return outcome;
  }

  function reconcileEdits(options) {
    var object = options.object;
    var revSources = options.revSources || [];
    var edits = options.edits || {};
    var mappings = options.mappings || {};
    var now = options.now || new Date().toISOString();
    var record = options.record;
    var rows = (object && object.rows) || [];
    var fields = (object && object.fields) || [];
    var result = { writes: [], preserved: [], matches: [], conflicts: [], reapplied: [], unmatched: [], at: now };

    Object.keys(edits).forEach(function (key) {
      var entry = edits[key];
      if (!entry || entry.active === false) return;
      var rowKey = mappings[entry.rowKey] || entry.rowKey;
      var match = rowKeyOf(rows, object, revSources, rowKey);
      if (!match) { result.unmatched.push({ key: key, entry: entry }); return; }
      var binding = bindEntryField(entry, object, revSources,
        snapshotPairs(rows, object, revSources, entry.scopeId));
      if (!binding) { result.unmatched.push({ key: key, entry: entry }); return; }
      var cells = Array.isArray(rows[match.index].cells) ? rows[match.index].cells : [];
      var incoming = String(cells[binding.column] == null ? '' : cells[binding.column]).trim();
      var citedSource = (Array.isArray(rows[match.index].sources) && rows[match.index].sources[0]) || '';
      var canonicalField = entry.canonicalField
        || (entry.scopeId && Number.isInteger(entry.basisColumn) && entry.basisColumn >= 0
          ? (readScopes(revSources).find(function (scope) { return scope.capabilityId === entry.scopeId; }) || { header: [] }).header[entry.basisColumn]
          : '') || entry.field;
      var outcome = threeWayOutcome(entry, incoming, citedSource, record, rowKey, canonicalField, now);
      outcome.key = key;
      outcome.rowIndex = match.index;
      outcome.field = binding.field;
      outcome.canonicalField = canonicalField;
      result[OUTCOME_BUCKET[outcome.kind] || 'unmatched'].push(outcome);
      if (outcome.write) result.writes.push(outcome);
    });
    return result;
  }

  /* A fresh read the host opens as a NEW record (the ordinary "New work"
     path) has no previous revision of its own. Its edit state is inherited
     from the most recent record that holds an edit ledger in the same
     connector scope, matched by capabilityId, row key and the object field's
     stored snapshot column. The donor's ledger and snapshots are never
     touched; the fresh record gets its own copies and its own resolutions.
     Independent sources that happen to repeat a key value do not match: the
     scope id must be identical on both sides. */
  function inheritEdits(ctx, now) {
    var target = ctx.record;
    var meta = metaOf(target, 'record');
    if (meta.inherited) return null; // this record already owns its edit state
    var scopes = readScopes((ctx.rev && ctx.rev.sources) || []);
    var scopeIds = {};
    scopes.forEach(function (scope) {
      if (scope.capabilityId) scopeIds[scope.capabilityId] = scope;
    });
    if (!Object.keys(scopeIds).length) return null;
    var records = Array.isArray(ctx.records) ? ctx.records : [];
    var donors = records.filter(function (candidate) {
      if (!candidate || candidate === target) return false;
      var donorMeta = candidate.interactions && candidate.interactions[FEATURE_ID];
      return donorMeta && countOf(donorMeta.edits) > 0;
    }).sort(function (a, b) {
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
    var fields = (ctx.object && ctx.object.fields) || [];
    var rows = (ctx.object && ctx.object.rows) || [];
    var revSources = (ctx.rev && ctx.rev.sources) || [];
    var result = { writes: [], preserved: [], matches: [], conflicts: [], reapplied: [], unmatched: [], at: now };

    for (var d = 0; d < donors.length; d += 1) {
      var donor = donors[d];
      var donorMeta = donor.interactions[FEATURE_ID];
      var taken = [];
      Object.keys(donorMeta.edits).forEach(function (key) {
        var entry = donorMeta.edits[key];
        if (!entry || entry.active === false) return;
        /* Same scope, same field, and the same snapshot column when the
           lineage records one. Everything else is an independent source. */
        if (!entry.scopeId || !scopeIds[entry.scopeId]) return;
        if (fields.indexOf(entry.field) < 0) return;
        if (Number.isInteger(entry.basisColumn) && entry.basisColumn >= 0
          && columnBasisFor(ctx.object, entry.field) !== entry.basisColumn) return;
        taken.push(entry);
      });
      if (!taken.length) continue;

      taken.forEach(function (entry) {
        var canonical = entry.canonicalField || entry.field;
        var key = editKey(entry.rowKey, canonical);
        if (meta.edits[key]) return;
        if (countOf(meta.edits) >= LIMITS.edits) return;
        meta.edits[key] = {
          rowKey: entry.rowKey, field: entry.field, canonicalField: canonical,
          base: entry.base, local: entry.local,
          baseSourceId: entry.baseSourceId || '',
          at: entry.at, localAt: entry.localAt,
          via: entry.via, scopeId: entry.scopeId, keyField: entry.keyField || '',
          basisColumn: Number.isInteger(entry.basisColumn) ? entry.basisColumn : -1,
          active: entry.active !== false,
          inheritedFrom: String(donor.id)
        };
        var match = rowKeyOf(rows, ctx.object, revSources, entry.rowKey);
        if (!match) { result.unmatched.push({ key: key, entry: entry }); return; }
        var binding = bindEntryField(meta.edits[key], ctx.object, revSources,
          snapshotPairs(rows, ctx.object, revSources, entry.scopeId));
        if (!binding) { result.unmatched.push({ key: key, entry: entry }); return; }
        var cells = Array.isArray(rows[match.index].cells) ? rows[match.index].cells : [];
        var incoming = String(cells[binding.column] == null ? '' : cells[binding.column]).trim();
        var citedSource = (Array.isArray(rows[match.index].sources) && rows[match.index].sources[0]) || '';
        var outcome = threeWayOutcome(meta.edits[key], incoming, citedSource, donor, entry.rowKey, canonical, now);
        outcome.key = key;
        outcome.rowIndex = match.index;
        outcome.field = binding.field;
        result[OUTCOME_BUCKET[outcome.kind] || 'unmatched'].push(outcome);
        if (outcome.write) result.writes.push(outcome);
        /* A resolution the operator already made carries into the fresh
           record, so a reload never resurrects the disagreement. */
        if (outcome.resolution) {
          storeResolution(ctx.rev, entry.rowKey, canonical, {
            choice: outcome.resolution.choice,
            base: outcome.resolution.base,
            local: outcome.resolution.local,
            incoming: outcome.resolution.incoming,
            at: outcome.resolution.at
          });
        }
      });
      meta.inherited = { at: now, from: String(donor.id), edits: taken.length };
      break;
    }
    if (!meta.inherited) return null;
    return result;
  }

  /* ------------------------------------------------------------------ */
  /* Saved reads (the timeline)                                          */
  /* ------------------------------------------------------------------ */

  function listReads(records) {
    var reads = [];
    var list = Array.isArray(records) ? records : [];
    for (var i = 0; i < list.length; i += 1) {
      var record = list[i];
      if (!record || !Array.isArray(record.revisions)) continue;
      for (var r = 0; r < record.revisions.length; r += 1) {
        var rev = record.revisions[r];
        if (!rev || !rev.object || !Array.isArray(rev.object.rows)) continue;
        reads.push({
          id: String(record.id) + '#' + r,
          recordId: String(record.id),
          recordName: String(record.name || 'Untitled object'),
          index: r,
          at: typeof rev.at === 'string' ? rev.at : '',
          edited: rev.edited === true,
          sample: record.sample === true,
          rev: rev,
          object: rev.object
        });
      }
    }
    reads.sort(function (a, b) {
      var at = String(a.at).localeCompare(String(b.at));
      if (at !== 0) return at;
      if (a.recordId !== b.recordId) return a.recordId.localeCompare(b.recordId);
      return a.index - b.index;
    });
    if (reads.length > LIMITS.reads) reads = reads.slice(reads.length - LIMITS.reads);
    return reads;
  }

  function readById(reads, id) {
    for (var i = 0; i < reads.length; i += 1) {
      if (reads[i].id === id) return reads[i];
    }
    return null;
  }

  /* Shared connector scopes between two reads: same capabilityId on both
     sides, one snapshot each. Ties prefer the latest observedAt. */
  function sharedScopes(fromRead, toRead) {
    var fromScopes = readScopes(fromRead && fromRead.rev && fromRead.rev.sources);
    var toScopes = readScopes(toRead && toRead.rev && toRead.rev.sources);
    var byCapability = {};
    fromScopes.forEach(function (scope) {
      if (!scope.capabilityId) return;
      var current = byCapability[scope.capabilityId] || (byCapability[scope.capabilityId] = { from: null, to: null });
      if (!current.from || String(scope.observedAt).localeCompare(String(current.from.observedAt)) > 0) current.from = scope;
    });
    toScopes.forEach(function (scope) {
      if (!scope.capabilityId) return;
      var current = byCapability[scope.capabilityId];
      if (!current) return;
      if (!current.to || String(scope.observedAt).localeCompare(String(current.to.observedAt)) > 0) current.to = scope;
    });
    return Object.keys(byCapability)
      .filter(function (id) { return byCapability[id].from && byCapability[id].to; })
      .map(function (id) { return { capabilityId: id, from: byCapability[id].from, to: byCapability[id].to }; });
  }

  /* ------------------------------------------------------------------ */
  /* The feature                                                         */
  /* ------------------------------------------------------------------ */

  function meta(ctx) {
    return metaOf(ctx && ctx.record, 'record');
  }

  function activeConflicts(ctx) {
    var m = meta(ctx);
    if (!m) return [];
    return Object.keys(m.conflicts).map(function (key) { return m.conflicts[key]; })
      .filter(function (conflict) { return conflict && !conflict.resolved; })
      .sort(function (a, b) { return String(b.at).localeCompare(String(a.at)); });
  }

  function available(ctx) {
    if (!ctx || !ctx.record || !ctx.rev || !ctx.object) return false;
    var reads = listReads(ctx.records).length;
    var m = metaOf(ctx.record, 'record');
    var tracked = m && (countOf(m.edits) || countOf(m.conflicts));
    return reads >= 2 || tracked > 0;
  }

  function resolveConflictInPlace(ctx, conflict, choice) {
    var now = new Date().toISOString();
    var chosen = choice === 'local' ? conflict.local : choice === 'incoming' ? conflict.incoming : conflict.base;
    var revSources = (ctx.rev && ctx.rev.sources) || [];
    var binding = null;
    var exact = ctx.object.fields.indexOf(conflict.field);
    if (exact >= 0) binding = { field: conflict.field, column: exact };
    else binding = bindEntryField({
      field: conflict.field,
      canonicalField: conflict.canonicalField || conflict.field,
      scopeId: conflict.scopeId || '',
      basisColumn: Number.isInteger(conflict.basisColumn) ? conflict.basisColumn : -1
    }, ctx.object, revSources, snapshotPairs(ctx.object.rows, ctx.object, revSources, conflict.scopeId));
    var column = binding ? binding.column : -1;
    if (column >= 0 && chosen != null && chosen !== '') {
      var rowIndex = -1;
      for (var i = 0; i < ctx.object.rows.length; i += 1) {
        var identity = rowIdentity(ctx.object.rows[i], ctx.object, revSources, null);
        if (identity && identity.key === conflict.rowKey) { rowIndex = i; break; }
      }
      if (rowIndex >= 0) {
        var row = ctx.object.rows[rowIndex];
        while (!Array.isArray(row.cells) || row.cells.length <= column) (row.cells = row.cells || []).push('');
        row.cells[column] = chosen;
        if (!Array.isArray(row.editedFields)) row.editedFields = [];
        if (!row.editedFields.includes(conflict.field)) row.editedFields.push(conflict.field);
        if (ctx.record) ctx.record.updatedAt = now;
      }
    }
    conflict.resolved = { choice: choice, incoming: conflict.incoming, at: now };
    storeResolution(ctx.rev, conflict.rowKey, conflict.canonicalField || conflict.field, {
      choice: choice, base: conflict.base, local: conflict.local, incoming: conflict.incoming, at: now
    });
    return chosen;
  }

  /* ---- rendering ---- */

  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') node[key] = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key === 'on') {
          Object.keys(value).forEach(function (name) { node.addEventListener(name, value[name]); });
        } else if (key === 'size') node.setAttribute('size', String(value));
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    for (var i = 2; i < arguments.length; i += 1) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) {
        child.forEach(function (one) { if (one) node.append(one.nodeType ? one : document.createTextNode(String(one))); });
        continue;
      }
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  function option(value, label, selected) {
    return el('option', { value: value, selected: selected === true }, label);
  }

  function readLabel(read) {
    var parts = [formatWhen(read.at) || 'Undated', read.recordName + (read.sample ? ' (sample)' : ''), 'revision ' + (read.index + 1)];
    if (read.edited) parts.push('edited');
    return parts.join(' \u00b7 ');
  }

  function sourceNote(sourceIds, when) {
    var ids = (sourceIds || []).filter(Boolean);
    if (!ids.length) return 'No source cited.';
    return ids.join(', ') + (when ? ' \u00b7 read ' + formatWhen(when) : '');
  }

  function contributionText(contribution) {
    return contributionTextIn(contribution, '');
  }

  function contributionTextIn(contribution, hint) {
    var sign = '';
    if (contribution.delta != null) sign = ' (' + formatSigned(contribution.delta, displayUnit(contribution, hint)) + ')';
    else if (contribution.kind === 'uncertain-entered' || contribution.kind === 'uncertain-left') sign = ' (coverage unknown)';
    else if (contribution.note) sign = ' (not comparable)';
    var prefix = {
      changed: 'changed', entered: 'entered', left: 'left', unchanged: 'unchanged',
      'uncertain-entered': 'entered?', 'uncertain-left': 'left?'
    }[contribution.kind] || '';
    return (prefix ? '[' + prefix + '] ' : '') + (contribution.label || contribution.key) + sign;
  }

  function unitOf(contribution) {
    var side = contribution.to && contribution.to.amount ? contribution.to.amount : contribution.from && contribution.from.amount;
    return side ? side.unit : '';
  }

  function amountText(side, hint) {
    if (!side) return '';
    if (side.amount) return formatAmount({ value: side.amount.value, unit: side.amount.unit || hint || '' });
    return side.amountRaw ? side.amountRaw + ' (not a comparable amount)' : 'no amount stated';
  }

  function render(ctx, container) {
    container.textContent = '';
    var reads = listReads(ctx.records);
    var m = meta(ctx);

    var compare = el('section', { class: 'ci-section ci-compare' });
    compare.append(el('h3', { class: 'ci-heading' }, 'What changed between two reads'));
    var conflicts = activeConflicts(ctx);
    if (reads.length < 2) {
      compare.append(el('p', { class: 'ci-hint' },
        'Save a second read (a later revision of this result, or a new read in another result) to compare them here.'));
    } else {
      renderCompare(ctx, compare, reads, m);
    }
    container.append(compare);

    var edits = el('section', { class: 'ci-section ci-edits' });
    edits.append(el('h3', { class: 'ci-heading' }, 'Your edits and fresh reads'));
    renderEdits(ctx, edits, m, conflicts);
    container.append(edits);
  }

  function renderCompare(ctx, host, reads, m) {
    var state = { from: null, to: null, scopeIndex: 0, column: -1, generic: null, selected: '' };
    var prior = m && m.compare;
    if (prior && prior.from && prior.to) {
      state.from = prior.from;
      state.to = prior.to;
      state.scopeIndex = Number(prior.scopeIndex) || 0;
      state.column = Number.isInteger(prior.column) ? prior.column : -1;
      state.generic = prior.generic || null;
      state.selected = prior.selected || '';
    }

    var body = el('div', { class: 'ci-compare-body' });
    host.append(body);

    if (!state.from || !state.to || state.from === state.to) {
      /* Default to the pair the contextual button would explain, so the panel
         and the one-click affordance tell the same story. */
      var suggested = quickCompare(ctx);
      state.from = (suggested && suggested.fromId) || reads[0].id;
      state.to = (suggested && suggested.toId) || reads[reads.length - 1].id;
      if (state.from === state.to) {
        state.from = reads[0].id;
        state.to = reads.length > 1 ? reads[reads.length - 1].id : reads[0].id;
      }
    }

    /* The timeline is a radio pair per saved read: one group marks the earlier
       read, one the later. Native controls stay visible to the SDK bridge and
       operable from the keyboard without custom event wiring. */
    var timeline = el('ui-timeline', { class: 'ci-timeline' });
    timeline.setAttribute('aria-label', 'Timeline of saved reads');
    var group = 'ci-reads-' + Math.random().toString(36).slice(2, 8);
    reads.forEach(function (read) {
      var coverage = coverageOf(read);
      var coverageChip = coverage.complete === true ? 'full read'
        : coverage.complete === false ? 'partial read'
          : 'coverage unknown';
      var fromRadio = el('input', {
        type: 'radio', name: group + '-from', class: 'ci-radio', value: read.id,
        checked: state.from === read.id, 'aria-label': 'Compare from ' + readLabel(read)
      });
      var toRadio = el('input', {
        type: 'radio', name: group + '-to', class: 'ci-radio', value: read.id,
        checked: state.to === read.id, 'aria-label': 'Compare to ' + readLabel(read)
      });
      fromRadio.addEventListener('change', function () {
        state.from = read.id;
        state.selected = '';
        state.column = -1;
        remember();
        draw();
      });
      toRadio.addEventListener('change', function () {
        state.to = read.id;
        state.selected = '';
        state.column = -1;
        remember();
        draw();
      });
      timeline.append(el('ui-timeline-item', { class: 'ci-read' },
        el('label', { class: 'ci-read-pick' }, fromRadio, el('span', { class: 'ci-read-role' }, 'Earlier')),
        el('span', { class: 'ci-read-main' },
          el('ui-timeline-title', { class: 'ci-read-name' }, read.recordName + (read.sample ? ' (sample)' : '')),
          el('ui-timeline-time', { class: 'ci-read-when' }, el('time', read.at ? { datetime: read.at } : {}, formatWhen(read.at) || 'Undated')),
          el('ui-timeline-description', { class: 'ci-read-meta' }, 'revision ' + (read.index + 1) + (read.edited ? ' \u00b7 edited' : '') + ' \u00b7 ' + coverageChip)),
        el('label', { class: 'ci-read-pick' }, toRadio, el('span', { class: 'ci-read-role' }, 'Later'))
      ));
    });

    function remember() {
      metaOf(ctx.record, 'record').compare = {
        from: state.from, to: state.to, scopeIndex: state.scopeIndex, column: state.column,
        generic: state.generic, selected: state.selected
      };
    }

    function draw() {
      body.textContent = '';
      body.append(timeline);
      var fromRead = readById(reads, state.from);
      var toRead = readById(reads, state.to);
      if (!fromRead || !toRead || fromRead === toRead) return;

      var scopes = sharedScopes(fromRead, toRead);
      if (scopes.length) {
        drawScopeCompare(ctx, body, fromRead, toRead, scopes, state, remember);
      } else {
        drawGenericCompare(ctx, body, fromRead, toRead, state, remember);
      }
    }

    draw();
  }

  /* A read is known complete only when every snapshot it carries says so. Any
     known-incomplete snapshot makes the read incomplete; otherwise unknown
     coverage stays unknown. */
  function coverageOf(read) {
    var scopes = readScopes(read.rev.sources);
    var complete = null;
    var shown = null;
    var total = null;
    scopes.forEach(function (scope) {
      if (scope.complete === false) { complete = false; }
      else if (scope.complete === true && complete !== false) complete = true;
      shown = scope.shown;
      total = scope.total;
    });
    return { complete: complete, shown: shown, total: total, at: read.at };
  }

  /* Registry-provided controls are the SDK-observed path for view choices:
     which read pair, which record set, which amount. They change only the
     comparison view and its stored choice — never conflict resolution, which
     stays in the feature's own resolver. Falls back to a plain select when
     the shared registry is not loaded. */
  function registrySelect(label, options, initial, onchange) {
    var registry = root.CanvasInteractions;
    if (registry && typeof registry.select === 'function') {
      try {
        return registry.select(label, options, initial, onchange, { allowLocal: true });
      } catch (error) { /* fall through to a plain control */ }
    }
    var select = el('select', { class: 'ci-select', 'aria-label': label });
    options.forEach(function (item) {
      select.append(option(item.value, item.label, item.value === initial));
    });
    if (initial != null) select.value = initial;
    select.addEventListener('change', function () { onchange(select.value); });
    return select;
  }

  function drawScopeCompare(ctx, body, fromRead, toRead, scopes, state, remember) {
    var previous = body.querySelector('.ci-scope-host');
    if (previous) previous.remove();
    var host = el('div', { class: 'ci-scope-host' });

    function redraw() {
      drawScopeCompare(ctx, body, fromRead, toRead, scopes, state, remember);
    }

    var scopeIndex = Math.min(Math.max(state.scopeIndex, 0), scopes.length - 1);
    state.scopeIndex = scopeIndex;
    var pair = scopes[scopeIndex];

    if (scopes.length > 1) {
      var scopeSelect = registrySelect('Which record set to compare',
        scopes.map(function (scope, index) {
          return { value: String(index), label: scope.from.title || scope.capabilityId };
        }),
        String(scopeIndex),
        function (value) {
          state.scopeIndex = Number(value) || 0;
          state.column = -1;
          remember();
          redraw();
        });
      host.append(el('div', { class: 'ci-field' }, el('span', { class: 'ci-label' }, 'Record set'), scopeSelect));
    }

    var fromScope = pair.from;
    var toScope = pair.to;
    var column = state.column;
    if (column < 0) {
      column = defaultAmountColumn(fromScope, toScope, fromRead.object);
      state.column = column;
    }
    var fromCoverage = coverageOf(fromRead);
    var toCoverage = coverageOf(toRead);

    var bound = [];
    (fromRead.object.fields || []).forEach(function (field) {
      var at = columnBasisFor(fromRead.object, field);
      if (at < 0 || at >= fromScope.header.length) return;
      var headerName = fromScope.header[at];
      if (toScope.header[at] !== headerName) return;
      bound.push({ at: at, field: field, headerName: headerName });
    });
    var amountOptions = bound.map(function (item) {
      return { value: String(item.at), label: item.field + ' (snapshot column: ' + item.headerName + ')' };
    });
    for (var i = 0; i < fromScope.header.length; i += 1) {
      if (i === fromScope.keyIndex) continue;
      if (bound.some(function (item) { return item.at === i; })) continue;
      if (toScope.header[i] !== fromScope.header[i]) continue;
      amountOptions.push({ value: String(i), label: 'Snapshot column: ' + fromScope.header[i] });
    }
    var amountSelect = registrySelect('Amount to compare', amountOptions,
      column >= 0 ? String(column) : null,
      function (value) {
        state.column = Number(value);
        state.selected = '';
        remember();
        redraw();
      });
    host.append(el('div', { class: 'ci-field' }, el('span', { class: 'ci-label' }, 'Amount to compare'), amountSelect));

    if (column < 0) {
      host.append(el('p', { class: 'ci-hint' }, 'No column in these reads holds comparable amounts. Choose the fields to match on below.'));
      body.append(host);
      drawGenericCompare(ctx, body, fromRead, toRead, state, remember, true);
      return;
    }

    var fromSide = entriesFromScope(fromScope, column);
    var toSide = entriesFromScope(toScope, column);
    if (fromSide.ambiguous || toSide.ambiguous) {
      host.append(el('p', { class: 'ci-warn' },
        'These reads repeat an identity value, so rows cannot be matched automatically. Use the manual match below.'));
      body.append(host);
      drawGenericCompare(ctx, body, fromRead, toRead, state, remember, true);
      return;
    }

    var diff = diffEntries(fromSide.entries, toSide.entries, {
      fromComplete: fromCoverage.complete, toComplete: toCoverage.complete,
      fromShown: fromCoverage.shown, fromTotal: fromCoverage.total,
      toShown: toCoverage.shown, toTotal: toCoverage.total
    });
    var boundLabel = '';
    bound.forEach(function (item) {
      if (item.at === column) boundLabel = item.field + ' ' + item.headerName;
    });
    host.append(buildDiffView(ctx, diff, state, remember, {
      kindName: fromScope.title || 'these reads',
      whenFrom: fromCoverage.at, whenTo: toCoverage.at,
      hint: currencyHint([boundLabel, fromScope.header[column], toScope.header[column]])
    }));
    body.append(host);
  }

  function drawGenericCompare(ctx, body, fromRead, toRead, state, remember, inline) {
    var fromFields = (fromRead.object && fromRead.object.fields) || [];
    var toFields = (toRead.object && toRead.object.fields) || [];
    var generic = state.generic || {};
    var host = el('div', { class: 'ci-generic' });
    if (inline !== true) host.append(el('p', { class: 'ci-hint' },
      'These two reads do not share a saved connector snapshot, so you choose which fields identify a row and which hold the amount.'));

    function fieldSelect(label, fields, current, key) {
      var select = el('select', { class: 'ci-select', 'aria-label': label });
      fields.forEach(function (field) {
        select.append(option(field, field, current === field));
      });
      if (!current || !fields.includes(current)) {
        select.value = fields[0] || '';
        generic[key] = select.value;
      }
      select.addEventListener('change', function () {
        generic[key] = select.value;
        state.selected = '';
        remember();
        drawAgain();
      });
      return el('label', { class: 'ci-field' }, el('span', { class: 'ci-label' }, label), select);
    }
    host.append(
      fieldSelect('Match rows by (earlier read)', fromFields, generic.matchFrom, 'matchFrom'),
      fieldSelect('Match rows by (later read)', toFields, generic.matchTo, 'matchTo'),
      fieldSelect('Amount (earlier read)', fromFields, generic.amountFrom, 'amountFrom'),
      fieldSelect('Amount (later read)', toFields, generic.amountTo, 'amountTo')
    );
    body.append(host);

    function drawAgain() {
      var previous = host.parentNode ? host.querySelector('.ci-diff, .ci-warn') : null;
      if (previous) previous.remove();
      var fromSide = entriesFromObject(fromRead.object, { matchField: generic.matchFrom, amountField: generic.amountFrom });
      var toSide = entriesFromObject(toRead.object, { matchField: generic.matchTo, amountField: generic.amountTo });
      if (fromSide.ambiguous || toSide.ambiguous) {
        host.append(el('p', { class: 'ci-warn' }, 'The chosen match field repeats a value in one of the reads. Choose a field that identifies each row.'));
        return;
      }
      var diff = diffEntries(fromSide.entries, toSide.entries, {
        fromComplete: null, toComplete: null
      });
      host.append(buildDiffView(ctx, diff, state, remember, {
        kindName: 'these reads',
        whenFrom: fromRead.at, whenTo: toRead.at,
        hint: currencyHint([generic.amountFrom, generic.amountTo])
      }));
    }
    drawAgain();
  }

  function buildDiffView(ctx, diff, state, remember, names) {
    var hint = names && names.hint ? names.hint : '';
    var view = el('div', { class: 'ci-diff' });
    var unit = '';
    for (var i = 0; i < diff.contributions.length; i += 1) {
      var u = unitOf(diff.contributions[i]);
      if (u) { unit = u; break; }
    }
    if (!unit) unit = hint;
    var headline = headlineFor(diff, hint);
    view.append(el('p', { class: 'ci-total' }, headline));

    diff.caveats.forEach(function (caveat) {
      view.append(el('p', { class: 'ci-caveat' }, caveat));
    });

    if (!diff.contributions.length) {
      view.append(el('p', { class: 'ci-hint' }, 'No rows to compare in ' + names.kindName + '.'));
      return view;
    }

    var listbox = el('select', {
      class: 'ci-listbox', size: Math.min(8, Math.max(3, diff.contributions.length)),
      'aria-label': 'Contributions to the change'
    });
    diff.contributions.forEach(function (contribution) {
      listbox.append(option(contribution.key, contributionTextIn(contribution, hint), state.selected === contribution.key));
    });
    if (!state.selected || !diff.contributions.some(function (item) { return item.key === state.selected; })) {
      state.selected = diff.contributions[0].key;
      listbox.value = state.selected;
    } else {
      listbox.value = state.selected;
    }
    var detail = el('div', { class: 'ci-detail' });
    listbox.addEventListener('change', function () {
      state.selected = listbox.value;
      remember();
      renderDetail();
    });
    view.append(el('div', { class: 'ci-listbox-host' }, listbox), detail);

    function sideLine(contribution, side, name, when) {
      if (!side) return el('p', { class: 'ci-side ci-side-absent' }, name + ': ' + (contribution.kind === 'left' ? 'no row — the record left this read.' : 'no row in this read.'));
      var shown = amountText(side, hint);
      var line = el('p', { class: 'ci-side' },
        el('strong', null, name + ' '), shown,
        el('span', { class: 'ci-when' }, ' \u00b7 ' + (when ? formatWhen(when) : 'undated')));
      if (side.line) line.append(el('code', { class: 'ci-line' }, side.line));
      line.append(el('span', { class: 'ci-source' }, sourceNote(side.sourceIds, side.at)));
      return line;
    }

    function renderDetail() {
      detail.textContent = '';
      var contribution = diff.contributions.find(function (item) { return item.key === state.selected; });
      if (!contribution) return;
      var kindLabel = {
        changed: 'changed', entered: 'entered', left: 'left', unchanged: 'unchanged',
        'uncertain-entered': 'possibly new — coverage unknown', 'uncertain-left': 'possibly left — coverage unknown'
      }[contribution.kind] || contribution.kind;
      var head = el('p', { class: 'ci-kind' }, el('strong', null, kindLabel));
      if (contribution.delta != null) {
        head.append(' \u00b7 ' + formatSigned(contribution.delta, displayUnit(contribution, hint)));
      } else if (contribution.note) {
        head.append(el('span', { class: 'ci-note' }, ' \u00b7 ' + contribution.note));
      }
      detail.append(head);
      detail.append(sideLine(contribution, contribution.from, 'Earlier read', names.whenFrom));
      detail.append(sideLine(contribution, contribution.to, 'Later read', names.whenTo));
    }
    renderDetail();
    return view;
  }

  /* ---- edits and conflicts panel ---- */

  function renderEdits(ctx, host, m, conflicts) {
    var rows = el('div', { class: 'ci-edit-list' });
    if (m && countOf(m.edits)) {
      Object.keys(m.edits).forEach(function (key) {
        var entry = m.edits[key];
        if (!entry) return;
        var hint = currencyHint([entry.field, entry.canonicalField]);
        var line = el('p', { class: 'ci-edit' + (entry.active === false ? ' is-inactive' : '') },
          el('strong', null, entry.field), ' \u00b7 was ', formatCell(entry.base, hint), ', yours ',
          formatCell(entry.local, hint),
          el('span', { class: 'ci-when' }, ' \u00b7 edited ' + formatWhen(entry.localAt)));
        rows.append(line);
      });
    } else {
      rows.append(el('p', { class: 'ci-hint' }, 'Edit a cell in this result and the original value is kept here, so a later read can be checked against it.'));
    }

    if (m && m.lastReconcile) {
      var last = m.lastReconcile;
      rows.append(el('p', { class: 'ci-reconcile' },
        'Last fresh read ' + formatWhen(last.at) + ': '
        + last.preserved.length + ' local edit' + (last.preserved.length === 1 ? '' : 's') + ' kept, '
        + last.conflicts.length + ' conflict' + (last.conflicts.length === 1 ? '' : 's') + ' raised, '
        + last.unmatched.length + ' awaiting a match.'));
    }

    if (conflicts.length) {
      conflicts.forEach(function (conflict) {
        rows.append(buildConflictRow(ctx, conflict));
      });
    }
    host.append(rows);
  }

  function formatCell(value, hint) {
    var parsed = parseAmount(String(value == null ? '' : value));
    if (!parsed) return String(value == null ? '' : value).trim() || 'blank';
    return formatAmount({ value: parsed.value, unit: parsed.unit || hint || '' });
  }

  function buildConflictRow(ctx, conflict) {
    var row = el('div', { class: 'ci-conflict' });
    row.append(el('p', { class: 'ci-conflict-head' },
      el('strong', null, conflict.field || 'value'),
      ' \u00b7 raised ' + formatWhen(conflict.at)));
    row.append(buildResolver(ctx, conflict, {
      compact: true,
      onApplied: function () {
        if (ctx.refresh) ctx.refresh();
      }
    }));
    return row;
  }

  /* The resolver: a fieldset of three radios, one per figure, each carrying
     the value, its origin and its source. Keyboard: radios group natively,
     Escape closes a popover, Apply commits. */
  function buildResolver(ctx, conflict, options) {
    var name = 'ci-choice-' + Math.random().toString(36).slice(2, 9);
    var form = el('div', { class: 'ci-resolver', role: options && options.popover ? 'dialog' : 'group' });
    if (options && options.popover) form.setAttribute('aria-label', 'Resolve ' + conflict.field + ' for ' + conflict.rowKey);
    var hint = currencyHint([conflict.field, conflict.canonicalField]);
    var choices = [
      { choice: 'base', label: 'Keep the original source value', value: conflict.base, when: '', source: conflict.baseSourceId },
      { choice: 'local', label: 'Keep your edit', value: conflict.local, when: conflict.localAt, source: '' },
      { choice: 'incoming', label: 'Use the fresh source value', value: conflict.incoming, when: conflict.incomingAt, source: conflict.incomingSourceId }
    ];
    var checked = 'incoming';
    choices.forEach(function (item) {
      var radio = el('input', { type: 'radio', name: name, value: item.choice, class: 'ci-radio' });
      if (item.choice === checked) radio.checked = true;
      var text = el('span', { class: 'ci-choice-text' },
        formatCell(item.value, hint) + ' \u2014 ' + item.label,
        item.source ? el('span', { class: 'ci-source' }, ' \u00b7 ' + item.source) : null,
        item.when ? el('span', { class: 'ci-when' }, ' \u00b7 ' + formatWhen(item.when)) : null);
      form.append(el('label', { class: 'ci-choice' }, radio, text));
    });
    var status = el('p', { class: 'ci-status', role: 'status' });
    var actions = el('div', { class: 'ci-actions' });
    var apply = el('button', { type: 'button', class: 'btn ci-apply' }, 'Apply choice');
    var cancel = el('button', { type: 'button', class: 'btn btn-quiet ci-cancel' }, 'Not now');
    actions.append(apply, cancel);
    form.append(actions, status);

    function close() {
      if (options && options.onClose) options.onClose();
    }
    cancel.addEventListener('click', close);
    form.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
    });
    apply.addEventListener('click', function () {
      var picked = form.querySelector('input[type="radio"]:checked');
      var choice = picked ? picked.value : 'incoming';
      var chosen = resolveConflictInPlace(ctx, conflict, choice);
      status.textContent = 'Kept ' + formatCell(chosen, hint) + ' for ' + conflict.field + '.';
      if (ctx.persist) ctx.persist();
      if (options && options.onApplied) options.onApplied();
      else close();
    });
    return form;
  }

  function openResolverNearCell(ctx, td, conflict) {
    td.classList.add('ci-conflict-cell');
    var existing = td.querySelector('.ci-resolver');
    if (existing) { existing.remove(); return; }
    var popover = buildResolver(ctx, conflict, {
      popover: true,
      onClose: function () {
        popover.remove();
        marker.focus();
      },
      onApplied: function () {
        popover.remove();
        marker.classList.add('is-resolved');
        if (ctx.refresh) ctx.refresh();
      }
    });
    td.append(popover);
    var first = popover.querySelector('input[type="radio"]');
    if (first) first.focus();
    var marker = td.querySelector('.ci-flag');
  }

  /* ---- hooks ---- */

  function onEdit(ctx, change) {
    if (!ctx || !ctx.record || !ctx.rev || !change) return;
    var rows = (ctx.object && ctx.object.rows) || [];
    var row = rows[change.rowIndex];
    if (!row) return;
    var revSources = (ctx.rev && ctx.rev.sources) || [];
    var identity = rowIdentity(row, ctx.object, revSources, null);
    if (!identity) return;
    var field = String(change.field || '');
    var baseSourceId = (Array.isArray(row.sources) && row.sources[0]) || '';
    var basisColumn = columnBasisFor(ctx.object, field);
    captureEdit(ctx.record, identity, {
      field: field,
      before: change.before,
      after: change.after,
      baseSourceId: baseSourceId,
      basisColumn: basisColumn,
      canonicalField: identity.via === 'snapshot' && basisColumn >= 0 && identity.scope
        ? identity.scope.header[basisColumn]
        : field
    });
    if (ctx.persist) ctx.persist();
  }

  /* Called by the host after a revision is added. A revision in the same
     record reconciles against this record's own edit ledger; a brand-new
     record (previousRevision null, the ordinary "New work" read) inherits
     state from the most recent ledger in the same connector scope. */
  function onRevision(ctx, previousRevision) {
    if (!ctx || !ctx.record || !ctx.rev || !ctx.object) return null;
    var now = new Date().toISOString();
    var m = metaOf(ctx.record, 'record');
    var report;
    if (previousRevision && previousRevision.object) {
      if (!m || !countOf(m.edits)) return null;
      report = reconcileEdits({
        record: ctx.record,
        object: ctx.object,
        revSources: (ctx.rev && ctx.rev.sources) || [],
        edits: m.edits,
        mappings: m.mappings,
        now: now
      });
    } else {
      report = inheritEdits(ctx, now);
      if (!report) return null;
    }

    report.writes.forEach(function (write) {
      var row = ctx.object.rows[write.rowIndex];
      var column = ctx.object.fields.indexOf(write.field);
      if (!row || column < 0) return;
      while (!Array.isArray(row.cells) || row.cells.length <= column) (row.cells = row.cells || []).push('');
      row.cells[column] = write.write;
      if (!Array.isArray(row.editedFields)) row.editedFields = [];
      if (!row.editedFields.includes(write.field)) row.editedFields.push(write.field);
    });

    report.conflicts.forEach(function (outcome) {
      var canonical = outcome.canonicalField || outcome.field;
      var key = editKey(outcome.rowKey, canonical);
      var existing = m.conflicts[key];
      var conflict = {
        rowKey: outcome.rowKey,
        field: outcome.field,
        canonicalField: canonical,
        base: outcome.base,
        local: outcome.local,
        incoming: outcome.incoming,
        baseSourceId: outcome.baseSourceId || '',
        incomingSourceId: outcome.incomingSourceId || '',
        incomingAt: now,
        at: now,
        rounds: existing && existing.rounds ? existing.rounds.slice(-LIMITS.rounds + 1) : []
      };
      if (existing && existing.resolved) conflict.rounds.push({ incoming: existing.resolved.incoming, choice: existing.resolved.choice, at: existing.resolved.at });
      else if (existing) conflict.rounds.push({ incoming: existing.incoming, at: existing.at });
      m.conflicts[key] = conflict;
    });

    m.lastReconcile = {
      at: now,
      inherited: Boolean(m.inherited),
      preserved: report.preserved.map(function (item) { return item.field; }),
      conflicts: report.conflicts.map(function (item) { return { field: item.field, rowKey: item.rowKey }; }),
      unmatched: report.unmatched.map(function (item) { return item.entry.field; })
    };
    if (ctx.record) ctx.record.updatedAt = now;
    if (ctx.persist) ctx.persist();
    return report;
  }

  /* The one-click affordance on the displayed result itself: one button near
     the heading carries the actual signed delta ("Explain +$20,000"). The
     candidates are bound to the revision the operator has open — the nearest
     predecessor sharing the connector's identity, or, when the oldest read is
     open, the nearest successor. A figure appears only when the open read and
     its counterpart both state complete coverage and every amount is readable;
     a partial or unknown-coverage open read offers "Compare reads" and never
     borrows a signed number from an unrelated complete pair. Results with no
     shared connector identity fall back to the operator-matched generic
     compare. The button only opens the feature — it is a view control, never
     a resolver. */
  function currentReadIndex(ctx, reads) {
    for (var i = 0; i < reads.length; i += 1) {
      if (reads[i].rev === ctx.rev) return i;
    }
    var recordId = String(ctx.record && ctx.record.id || '');
    var index = ctx.record && Number.isInteger(ctx.record.revisionIndex) ? ctx.record.revisionIndex : -1;
    for (var j = 0; j < reads.length; j += 1) {
      if (reads[j].recordId === recordId && reads[j].index === index) return j;
    }
    return -1;
  }

  function scopedPair(ctx, fromRead, toRead) {
    var scopes = sharedScopes(fromRead, toRead);
    if (!scopes.length) return null;
    var pair = scopes[0];
    var column = defaultAmountColumn(pair.from, pair.to, fromRead.object);
    if (column < 0) return null;
    return {
      pair: pair,
      column: column,
      hint: currencyHint([pair.from.header[column], pair.to.header[column]])
    };
  }

  function signedLabel(scoped, fromRead, toRead) {
    var diff = diffEntries(
      entriesFromScope(scoped.pair.from, scoped.column).entries,
      entriesFromScope(scoped.pair.to, scoped.column).entries,
      { fromComplete: true, toComplete: true }
    );
    if (diff.totalDelta == null) return null;
    return 'Explain ' + formatSigned(diff.totalDelta, diff.fromTotal.unit || diff.toTotal.unit || scoped.hint);
  }

  function quickCompare(ctx) {
    if (!ctx || !ctx.record || !ctx.rev) return null;
    var reads = listReads(ctx.records);
    if (reads.length < 2) return null;
    var at = currentReadIndex(ctx, reads);
    if (at < 0) return null;
    var current = reads[at];
    var currentComplete = coverageOf(current).complete === true;
    var fallback = null;

    function consider(other) {
      var scoped = scopedPair(ctx, other, current);
      if (!scoped) return false;
      if (currentComplete && coverageOf(other).complete === true) {
        var label = signedLabel(scoped, other, current);
        if (label) return { label: label, fromId: other.id, toId: current.id };
      }
      if (!fallback) fallback = { label: 'Compare reads', fromId: other.id, toId: current.id };
      return null;
    }

    /* Nearest predecessor sharing the connector identity: the first one is
       the candidate; it is never skipped in favour of an older read. */
    for (var i = at - 1; i >= 0; i -= 1) {
      var hit = consider(reads[i]);
      if (hit) return hit;
      if (fallback) break;
    }
    /* Open read is the oldest of its scope: the nearest successor explains it. */
    if (!fallback) {
      for (var s = at + 1; s < reads.length; s += 1) {
        var later = scopedPair(ctx, current, reads[s]);
        if (!later) continue;
        if (currentComplete && coverageOf(reads[s]).complete === true) {
          var forward = diffEntries(
            entriesFromScope(later.pair.from, later.column).entries,
            entriesFromScope(later.pair.to, later.column).entries,
            { fromComplete: true, toComplete: true }
          );
          if (forward.totalDelta != null) {
            return {
              label: 'Explain ' + formatSigned(forward.totalDelta, forward.fromTotal.unit || forward.toTotal.unit || later.hint),
              fromId: current.id, toId: reads[s].id
            };
          }
        }
        if (!fallback) fallback = { label: 'Compare reads', fromId: current.id, toId: reads[s].id };
        break;
      }
    }
    /* No shared connector identity at all: the operator can still match
       fields by hand, so the affordance opens the generic compare. */
    if (!fallback) {
      var neighbour = at > 0 ? reads[at - 1] : reads[at + 1];
      fallback = { label: 'Compare reads', fromId: neighbour.id, toId: current.id };
    }
    return fallback;
  }

  function mountQuickCompare(ctx, panel) {
    var info = quickCompare(ctx);
    var existing = panel.querySelector('.ci-quick');
    if (!info) {
      if (existing) existing.remove();
      return;
    }
    if (!existing) {
      existing = el('div', { class: 'ci-quick' });
      panel.insertBefore(existing, panel.firstChild);
    }
    existing.textContent = '';
    function open() {
      var registry = root.CanvasInteractions;
      if (registry && typeof registry.openAction === 'function') {
        try {
          registry.openAction(ctx, FEATURE_ID);
          return;
        } catch (error) { /* the host owns the surface; a refused open stays silent */ }
      }
    }
    var registry = root.CanvasInteractions;
    var button;
    if (registry && typeof registry.button === 'function') {
      try {
        button = registry.button(info.label, open, { allowLocal: true });
      } catch (error) { button = null; }
    }
    if (!button) {
      button = el('button', { type: 'button', class: 'btn ci-quick-btn' }, info.label);
      button.addEventListener('click', open);
    }
    existing.append(button);
  }

  function decorate(ctx, panel) {
    if (!ctx || !ctx.record || !ctx.object || !panel) return;
    mountQuickCompare(ctx, panel);
    var conflicts = activeConflicts(ctx);
    if (!conflicts.length) return;
    var revSources = (ctx.rev && ctx.rev.sources) || [];
    conflicts.forEach(function (conflict) {
      var rowIndex = -1;
      for (var i = 0; i < ctx.object.rows.length; i += 1) {
        var identity = rowIdentity(ctx.object.rows[i], ctx.object, revSources, null);
        if (identity && identity.key === conflict.rowKey) { rowIndex = i; break; }
      }
      if (rowIndex < 0) return;
      var tr = panel.querySelector('.obj-row[data-row="' + rowIndex + '"]');
      if (!tr) return;
      var inputs = tr.querySelectorAll('input, textarea');
      var cell = null;
      for (var input = 0; input < inputs.length; input += 1) {
        var label = inputs[input].getAttribute('aria-label') || '';
        if (label.indexOf(', ' + conflict.field) >= 0
          || (conflict.canonicalField && label.indexOf(', ' + conflict.canonicalField) >= 0)) {
          cell = inputs[input].closest('td') || inputs[input].closest('.card-fields dd') || inputs[input].parentElement;
          break;
        }
      }
      if (!cell) return;
      if (cell.querySelector('.ci-flag')) return;
      cell.classList.add('ci-conflict-cell');
      var markerHint = currencyHint([conflict.field, conflict.canonicalField]);
      var marker = el('button', {
        type: 'button',
        class: 'ci-flag',
        'aria-label': 'Conflict on ' + conflict.field + ': was ' + formatCell(conflict.base, markerHint) + ', yours ' + formatCell(conflict.local, markerHint)
          + ', fresh read ' + formatCell(conflict.incoming, markerHint) + '. Resolve.',
        title: 'Was ' + formatCell(conflict.base, markerHint) + ' \u00b7 yours ' + formatCell(conflict.local, markerHint)
          + ' \u00b7 fresh read ' + formatCell(conflict.incoming, markerHint)
      }, '!');
      marker.addEventListener('click', function () {
        openResolverNearCell(ctx, cell, conflict);
      });
      cell.append(marker);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Exports and registration                                            */
  /* ------------------------------------------------------------------ */

  var api = {
    FEATURE_ID: FEATURE_ID,
    LIMITS: LIMITS,
    parseAmount: parseAmount,
    formatAmount: formatAmount,
    formatSigned: formatSigned,
    formatWhen: formatWhen,
    parseTable: parseTable,
    readScope: readScope,
    readScopes: readScopes,
    columnBasisFor: columnBasisFor,
    entriesFromScope: entriesFromScope,
    entriesFromObject: entriesFromObject,
    diffEntries: diffEntries,
    headlineFor: headlineFor,
    currencyHint: currencyHint,
    displayUnit: displayUnit,
    defaultAmountColumn: defaultAmountColumn,
    naturalKeyField: naturalKeyField,
    rowIdentity: rowIdentity,
    metaOf: metaOf,
    captureEdit: captureEdit,
    findResolution: findResolution,
    storeResolution: storeResolution,
    reconcileEdits: reconcileEdits,
    listReads: listReads,
    readById: readById,
    sharedScopes: sharedScopes,
    coverageOf: coverageOf,
    activeConflicts: activeConflicts,
    quickCompare: quickCompare,
    resolveConflictInPlace: resolveConflictInPlace,
    available: available,
    render: render,
    onEdit: onEdit,
    onRevision: onRevision,
    decorate: decorate
  };

  if (root.CanvasInteractions && typeof root.CanvasInteractions.register === 'function') {
    root.CanvasInteractions.register({
      id: FEATURE_ID,
      title: 'Change inspector',
      available: available,
      render: render,
      onEdit: onEdit,
      onRevision: onRevision,
      decorate: decorate
    });
  }

  root.ChangeInspector = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
