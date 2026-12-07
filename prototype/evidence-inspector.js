/* Evidence inspector: what decided one row, read from the row's own evidence text and from
 * the attached tables it cites. The workspace draws it inside #row-evidence.
 *
 *  parseEvidence(text, knownFields)  The evidence cell is assembled by relational-work.mjs and
 *                                     row-decision.mjs from fixed phrases:
 *                                       "<label> — criterion N: <the operator's sentence> Evidence: <field value>; …."
 *                                       "“<file>”: no matching record"
 *                                       "Decided “<label>” from the supplied records." /
 *                                       "Left undecided: the supplied records do not establish an outcome."
 *                                     Returns {basis, label, criterion, rule, cited, absent}.
 *  receiptsFor(record, sources, read) The record's own lines in each attached table, read in this
 *                                     browser: [{id, title, line, pairs: [[header, value]]}], at most
 *                                     three lines per table, exact key match only.
 *  summarize(object, row, lookup, read)  Everything drawn for one row, or null when the object does
 *                                     not name its decision fields (object.decisionFields).
 *  render(doc, summary)              The decision, the deciding criterion and the receipts as nodes.
 *  nextWithSame(object, order, from) The next row (in the on-screen order) with the same decision.
 *  readTable(text, core)             A CSV/TSV source as {header, rows}, or null when it is not a table.
 *  recordLabel / recordExcerpt /     Asking about one record: its name, the text sent with the question,
 *  recordQuestion(scope, words)       and the /api/work body that carries that record and nothing else.
 *  enter / swap / fly / arrive /     One-shot motion (docs/adr/0008-live-ledger-motion.md): no timers,
 *  attachSheet                        no loops; reduced motion turns every movement into a short fade.
 *
 * Classic script. Every string reaches the page through textContent. The pure core is exported
 * for node tests (CommonJS) and the whole API as window.EvidenceInspector.
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.EvidenceInspector = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  var DASH = ' — ';
  var SEP = ' · ';
  var RECEIPT_LINES = 3;
  var EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
  var EASE_SHEET = 'cubic-bezier(0.32, 0.72, 0, 1)';
  var EASE_MOVE = 'cubic-bezier(0.77, 0, 0.175, 1)';
  var FADE_MS = 150;
  var FLY_MS = 560;

  function text(value) {
    return value === undefined || value === null ? '' : String(value);
  }

  // ── Parsing ────────────────────────────────────────────────────────────

  function parseEvidence(input, knownFields) {
    var source = text(input);
    var out = {basis: '', label: '', criterion: null, rule: '', cited: [], absent: []};
    if (!source) return out;

    var absent = /“([^”]+)”: no matching record/g;
    var match;
    while ((match = absent.exec(source))) if (out.absent.indexOf(match[1]) < 0) out.absent.push(match[1]);

    var closing = source.search(/(?:^| · )(?:Decided “[^”]*” from the supplied records\.|Left undecided: )/);
    if (closing >= 0) out.basis = /Left undecided: /.test(source.slice(closing)) ? 'undecided' : 'decided';
    var body = closing >= 0 ? source.slice(0, closing) : source;

    // The reason is pushed just before the closing sentence, and only when a decision exists.
    // Parts are joined with " · ", but a cited value may itself hold " · ", so the search walks
    // back from the end to the first tail that reads as a reason.
    if (closing < 0) return out;
    var reason = '';
    var end = body.length;
    for (;;) {
      var cut = end > 0 ? body.lastIndexOf(SEP, end - 1) : -1;
      var tail = cut >= 0 ? body.slice(cut + SEP.length) : body;
      if (/^No catalog label was supported/.test(tail) || tail.indexOf(DASH) > 0) { reason = tail; break; }
      if (cut <= 0) break;
      end = cut;
    }
    if (!reason) return out;

    var head = reason;
    var cited = '';
    if (/^No catalog label was supported/.test(reason)) {
      var read = reason.indexOf(' Read: ');
      head = read >= 0 ? reason.slice(0, read) : reason;
      cited = read >= 0 ? reason.slice(read + 7) : '';
      out.rule = head.trim();
    } else {
      var dash = reason.indexOf(DASH);
      out.label = reason.slice(0, dash).trim();
      var rest = reason.slice(dash + DASH.length);
      var evidence = rest.lastIndexOf(' Evidence: ');
      head = evidence >= 0 ? rest.slice(0, evidence) : rest;
      cited = evidence >= 0 ? rest.slice(evidence + 11) : '';
      var criterion = /^criterion (\d+): ([\s\S]+)$/.exec(head.trim());
      if (criterion) {
        out.criterion = Number(criterion[1]);
        out.rule = criterion[2].trim();
      } else if (!/^decided from the supplied record\.?$/i.test(head.trim())) {
        out.rule = head.trim();
      }
    }

    if (cited) {
      var names = (Array.isArray(knownFields) ? knownFields : [])
        .map(function (name) { return text(name).trim(); })
        .filter(Boolean)
        .sort(function (a, b) { return b.length - a.length; });
      cited.replace(/[.…]\s*$/, '').split('; ').forEach(function (part) {
        for (var i = 0; i < names.length; i += 1) {
          if (part.indexOf(names[i] + ' ') === 0) {
            var key = names[i].toLowerCase();
            if (out.cited.indexOf(key) < 0) out.cited.push(key);
            return;
          }
        }
      });
    }
    return out;
  }

  // ── Tables ─────────────────────────────────────────────────────────────

  // Parsed sources by their text, most recently read last. Every redraw of the materials list
  // reads each attachment, so the bound sits well above what a person attaches at once.
  var tableCache = new Map();
  var TABLE_CACHE_LIMIT = 64;

  function readTable(body, core) {
    var value = text(body);
    if (!value || !core || typeof core.parseCsvRecords !== 'function' || typeof core.detectDelimiter !== 'function') return null;
    if (tableCache.has(value)) {
      var hit = tableCache.get(value);
      tableCache.delete(value);
      tableCache.set(value, hit);
      return hit;
    }
    var rows = core.parseCsvRecords(value, core.detectDelimiter(value));
    var header = rows.length ? rows[0].cells.map(function (cell) { return text(cell).trim(); }) : [];
    var table = rows.length >= 2 && header.length >= 2 && header.every(Boolean) ? {header: header, rows: rows.slice(1)} : null;
    tableCache.set(value, table);
    if (tableCache.size > TABLE_CACHE_LIMIT) tableCache.delete(tableCache.keys().next().value);
    return table;
  }

  function receiptsFor(record, sources, read) {
    var out = [];
    var field = text(record && record.field).trim().toLowerCase();
    var value = text(record && record.value).trim();
    if (!field || !value || typeof read !== 'function') return out;
    (Array.isArray(sources) ? sources : []).forEach(function (source) {
      if (!source || typeof source.text !== 'string') return;
      var table = read(source.text);
      if (!table) return;
      var at = -1;
      for (var i = 0; i < table.header.length; i += 1) {
        if (text(table.header[i]).trim().toLowerCase() === field) { at = i; break; }
      }
      if (at < 0) return;
      var found = 0;
      for (var r = 0; r < table.rows.length && found < RECEIPT_LINES; r += 1) {
        var line = table.rows[r];
        if (text(line.cells[at]).trim() !== value) continue;
        found += 1;
        out.push({
          id: text(source.id),
          title: text(source.title) || text(source.id),
          line: line.line,
          pairs: table.header.map(function (name, column) { return [text(name).trim(), text(line.cells[column]).trim()]; })
        });
      }
    });
    return out;
  }

  // ── One row ────────────────────────────────────────────────────────────

  function narrativeIndex(object) {
    var fields = object.fields.map(text);
    var columns = Array.isArray(object.columns) ? object.columns : [];
    for (var i = 0; i < columns.length; i += 1) {
      if (columns[i] && columns[i].kind === 'narrative') {
        var at = fields.indexOf(text(columns[i].field));
        if (at >= 0) return at;
      }
    }
    return -1;
  }

  function decisionColumns(object) {
    if (!object || !Array.isArray(object.fields)) return null;
    var pair = object.decisionFields;
    if (!pair || typeof pair !== 'object') return null;
    var fields = object.fields.map(text);
    var record = fields.indexOf(text(pair.record));
    var outcome = fields.indexOf(text(pair.outcome));
    if (record < 0 || outcome < 0) return null;
    return {record: record, outcome: outcome, evidence: narrativeIndex(object)};
  }

  function summarize(object, row, lookup, read) {
    var columns = decisionColumns(object);
    if (!columns || !row || !Array.isArray(row.cells)) return null;
    var fields = object.fields.map(text);
    var sources = (Array.isArray(row.sources) ? row.sources : [])
      .map(function (id) { return typeof lookup === 'function' ? lookup(id) : null; })
      .filter(function (source) { return source && typeof source.text === 'string'; });
    var known = fields.slice();
    if (typeof read === 'function') {
      sources.forEach(function (source) {
        var table = read(source.text);
        if (table) table.header.forEach(function (name) { if (known.indexOf(name) < 0) known.push(name); });
      });
    }
    var parsed = parseEvidence(columns.evidence >= 0 ? row.cells[columns.evidence] : '', known);
    var record = {field: fields[columns.record], value: text(row.cells[columns.record]).trim()};
    var receipts = receiptsFor(record, sources, read);
    var outcome = {field: fields[columns.outcome], value: text(row.cells[columns.outcome]).trim()};
    var edited = Array.isArray(row.editedFields) && row.editedFields.indexOf(outcome.field) >= 0;
    return {
      record: record,
      outcome: outcome,
      basis: edited ? 'edited' : parsed.basis,
      label: parsed.label,
      criterion: parsed.criterion,
      rule: parsed.rule,
      cited: parsed.cited,
      receipts: receipts,
      absent: parsed.absent.filter(function (title) {
        return !receipts.some(function (receipt) { return receipt.title === title; });
      })
    };
  }

  // The next row in the on-screen order that carries the same decision, wrapping once; -1 when
  // no other row does. order is the row indexes as drawn (a view may sort or hide rows).
  function nextWithSame(object, order, from) {
    var columns = decisionColumns(object);
    if (!columns || !Array.isArray(order) || !Array.isArray(object.rows)) return -1;
    var current = object.rows[from];
    if (!current || !Array.isArray(current.cells)) return -1;
    var wanted = text(current.cells[columns.outcome]).trim();
    var start = order.indexOf(from);
    if (start < 0) return -1;
    for (var step = 1; step < order.length; step += 1) {
      var index = order[(start + step) % order.length];
      var row = object.rows[index];
      if (row && Array.isArray(row.cells) && text(row.cells[columns.outcome]).trim() === wanted) return index;
    }
    return -1;
  }

  function outcomeOf(object, index) {
    var columns = decisionColumns(object);
    var row = columns && Array.isArray(object.rows) ? object.rows[index] : null;
    return row && Array.isArray(row.cells) ? text(row.cells[columns.outcome]).trim() : null;
  }

  // ── Asking about one record ────────────────────────────────────────────
  // A question about one row is sent with that record and its evidence only: no other material,
  // no earlier conversation, no open object. The limits are parseWorkRequest's (work-object.mjs).

  var PROMPT_LIMIT = 4000;
  var TITLE_LIMIT = 120;
  var ID_FIELD = /^(?:lead|account|deal|contact|site|record|ticket)\s*id$|^id$/i;
  var NAME_FIELD = /^(?:account(?: name)?|company(?: name)?|deal name|site name|name)$/i;
  var WHOLE_SOURCE = /\b(?:all (?:records|accounts|leads|deals)|entire (?:queue|portfolio|dataset))\b/i;
  var GROUND = '\n\nAnswer from the attached record and its evidence only. When you cite a number, name its field as ' +
    'the source does (for example “Age hours 20”). Where the evidence says a file has no matching record, say ' +
    'exactly that; do not describe activity, inactivity or intent that the evidence does not state.';

  function columnWhere(fields, pattern) {
    for (var i = 0; i < fields.length; i += 1) if (pattern.test(fields[i].trim())) return i;
    return -1;
  }

  // What the record is called: its key and its name when the object has both ("L-402 · Blue
  // Quarry"), else whichever it has, else its first filled cell, else "Row N".
  function recordLabel(object, index) {
    var fields = object.fields.map(text);
    var row = Array.isArray(object.rows) ? object.rows[index] : null;
    var cells = row && Array.isArray(row.cells) ? row.cells : [];
    var columns = decisionColumns(object);
    var keyAt = columns ? columns.record : columnWhere(fields, ID_FIELD);
    var nameAt = columnWhere(fields, NAME_FIELD);
    var key = keyAt >= 0 ? text(cells[keyAt]).trim() : '';
    var name = nameAt >= 0 && nameAt !== keyAt ? text(cells[nameAt]).trim() : '';
    var label = key && name && key !== name ? key + SEP + name : key || name;
    for (var i = 0; !label && i < cells.length; i += 1) label = text(cells[i]).trim();
    label = label || 'Row ' + (index + 1);
    return label.length > TITLE_LIMIT ? label.slice(0, TITLE_LIMIT - 1).trim() + '…' : label;
  }

  // The text sent with the question: every field with its value (a blank reads "—"), then the
  // record's own line in each attached table, as the inspector shows them.
  function recordExcerpt(object, index, summary) {
    var row = Array.isArray(object.rows) ? object.rows[index] : null;
    var cells = row && Array.isArray(row.cells) ? row.cells : [];
    var lines = object.fields.map(function (field, at) {
      return text(field) + ': ' + (text(cells[at]).trim() || '—');
    });
    (summary && Array.isArray(summary.receipts) ? summary.receipts : []).forEach(function (receipt) {
      lines.push(receipt.title);
      lines.push('Line ' + receipt.line + SEP + receipt.pairs.map(function (pair) {
        return pair[0] + ': ' + (pair[1] || '—');
      }).join(SEP));
    });
    return lines.join('\n');
  }

  // The /api/work body for a question about one record ({label, text} from recordLabel and
  // recordExcerpt). Throws with the sentence to show when it cannot be sent this way.
  function recordQuestion(scope, words) {
    var asked = text(words).trim();
    if (!asked) throw new Error('Write a question about ' + scope.label + ' first.');
    if (WHOLE_SOURCE.test(asked)) {
      throw new Error('This asks about more than ' + scope.label + '. Remove the record beside the attach button to ask about all material.');
    }
    var prompt = 'Regarding ' + scope.label + ': ' + asked + GROUND;
    if (prompt.length > PROMPT_LIMIT) {
      throw new Error('This question is too long to send with ' + scope.label + '. Shorten it by ' +
        (prompt.length - PROMPT_LIMIT) + ' characters.');
    }
    return {
      prompt: prompt,
      sources: [{id: 'selected-record', title: scope.label, text: scope.text}],
      history: [],
      previous: null
    };
  }

  // ── Drawing ────────────────────────────────────────────────────────────

  function make(doc, tag, className, value) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = text(value);
    return node;
  }

  function basisText(summary) {
    if (summary.basis === 'edited') {
      return 'edited by you' + (summary.label && summary.label !== summary.outcome.value
        ? ' · the run decided “' + summary.label + '”' : '');
    }
    if (summary.basis === 'decided') return 'from the supplied records';
    if (summary.basis === 'undecided') return 'the supplied records do not establish an outcome';
    return '';
  }

  function receiptNode(doc, receipt, cited) {
    var box = make(doc, 'section', 'ei-receipt');
    box.setAttribute('data-kind', 'source');
    var head = make(doc, 'h4', 'ei-receipt-head');
    head.appendChild(make(doc, 'span', 'ei-file', receipt.title));
    if (receipt.line !== undefined && receipt.line !== null) head.appendChild(make(doc, 'span', 'ei-line', 'Line ' + receipt.line));
    box.appendChild(head);
    var list = make(doc, 'dl', 'ei-pairs');
    receipt.pairs.forEach(function (pair) {
      var item = make(doc, 'div', 'ei-kv');
      item.setAttribute('data-field', pair[0]);
      if (cited.indexOf(pair[0].toLowerCase()) >= 0) item.setAttribute('data-cited', 'true');
      item.appendChild(make(doc, 'dt', '', pair[0]));
      item.appendChild(make(doc, 'dd', '', pair[1] || '(blank)'));
      list.appendChild(item);
    });
    box.appendChild(list);
    return box;
  }

  function absentNode(doc, title, record) {
    var box = make(doc, 'section', 'ei-receipt');
    box.setAttribute('data-kind', 'absent');
    var head = make(doc, 'h4', 'ei-receipt-head');
    head.appendChild(make(doc, 'span', 'ei-file', title));
    box.appendChild(head);
    box.appendChild(make(doc, 'p', 'ei-absent',
      'No matching record' + (record.value ? ' for ' + record.field + ' ' + record.value : '') + '.'));
    return box;
  }

  function render(doc, summary) {
    var box = make(doc, 'div', 'ei');
    var line = make(doc, 'p', 'ei-decision');
    line.appendChild(make(doc, 'span', 'ei-k', 'Decision'));
    var verdict = make(doc, 'span', 'ei-verdict', summary.outcome.value || 'Undecided');
    if (!summary.outcome.value) verdict.setAttribute('data-undecided', '');
    line.appendChild(verdict);
    var basis = basisText(summary);
    if (basis) line.appendChild(make(doc, 'span', 'ei-basis', basis));
    box.appendChild(line);

    if (summary.rule) {
      var quote = make(doc, 'blockquote', 'ei-rule');
      quote.appendChild(make(doc, 'span', 'ei-rule-k',
        summary.criterion ? 'Criterion ' + summary.criterion + ' of your request' : 'Reason'));
      quote.appendChild(make(doc, 'span', 'ei-rule-text', summary.rule));
      box.appendChild(quote);
    }

    if (summary.receipts.length || summary.absent.length) {
      var list = make(doc, 'div', 'ei-receipts');
      summary.receipts.forEach(function (receipt) { list.appendChild(receiptNode(doc, receipt, summary.cited)); });
      summary.absent.forEach(function (title) { list.appendChild(absentNode(doc, title, summary.record)); });
      box.appendChild(list);
      var marked = summary.receipts.some(function (receipt) {
        return receipt.pairs.some(function (pair) { return summary.cited.indexOf(pair[0].toLowerCase()) >= 0; });
      });
      if (marked) box.appendChild(make(doc, 'p', 'ei-legend', 'Marked values are the ones the decision cites.'));
    }
    return box;
  }

  // ── Motion ─────────────────────────────────────────────────────────────

  function motionFor(view) {
    var host = view || root;
    if (!host || typeof host.matchMedia !== 'function') return 'none';
    return host.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'fade' : 'full';
  }

  function play(node, frames, timing) {
    if (!node || typeof node.animate !== 'function') return null;
    return node.animate(frames, timing);
  }

  // The region arriving: beside the table it settles in place; as a phone sheet it rises.
  function enter(node, mode, kind) {
    if (mode === 'full' && kind === 'sheet') {
      return play(node, [{transform: 'translateY(100%)'}, {transform: 'translateY(0)'}], {duration: 340, easing: EASE_SHEET});
    }
    if (mode === 'full') {
      return play(node, [{opacity: 0, transform: 'translateY(8px)'}, {opacity: 1, transform: 'translateY(0)'}], {duration: 260, easing: EASE_OUT});
    }
    if (mode === 'fade') return play(node, [{opacity: 0}, {opacity: 1}], {duration: FADE_MS});
    return null;
  }

  // Another row's evidence replacing this one: it arrives from the side the row lies on.
  function swap(node, mode, direction) {
    if (mode === 'full') {
      var from = direction < 0 ? -8 : 8;
      return play(node, [{opacity: 0.35, transform: 'translateY(' + from + 'px)'}, {opacity: 1, transform: 'translateY(0)'}],
        {duration: 220, easing: EASE_OUT});
    }
    if (mode === 'fade') return play(node, [{opacity: 0.5}, {opacity: 1}], {duration: FADE_MS});
    return null;
  }

  // A small label that travels from where a record was picked up to where it now lives: the
  // composer's chip. from and to are viewport rectangles; the label is removed when it lands.
  function fly(doc, from, to, label) {
    if (!doc || !doc.body || !from || !to) return null;
    var ghost = make(doc, 'div', 'ei-ghost', label);
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.left = from.left + 'px';
    ghost.style.top = (from.top + from.height / 2 - 14) + 'px';
    doc.body.appendChild(ghost);
    var dx = Math.round(to.left - from.left);
    var dy = Math.round(to.top + to.height / 2 - (from.top + from.height / 2));
    var flight = play(ghost, [
      {transform: 'translate(0, 0) scale(0.96)', opacity: 0},
      {opacity: 1, offset: 0.14},
      {transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(0.94)', opacity: 1, offset: 0.84},
      {transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(0.9)', opacity: 0}
    ], {duration: FLY_MS, easing: EASE_MOVE});
    var land = function () { if (ghost.parentNode) ghost.parentNode.removeChild(ghost); };
    if (!flight) { land(); return null; }
    flight.onfinish = land;
    flight.oncancel = land;
    return flight;
  }

  // Something taking a new value in place (the composer chip): it settles from slightly small
  // and soft once delay ms have passed. Reduced motion: a short fade with no delay.
  function arrive(node, mode, delay) {
    if (mode === 'full') {
      return play(node, [
        {opacity: 0, transform: 'scale(0.92)', filter: 'blur(2px)'},
        {opacity: 1, transform: 'scale(1.03)', filter: 'blur(0)', offset: 0.6},
        {opacity: 1, transform: 'scale(1)', filter: 'blur(0)'}
      ], {duration: 360, delay: delay || 0, easing: EASE_OUT, fill: 'backwards'});
    }
    if (mode === 'fade') return play(node, [{opacity: 0}, {opacity: 1}], {duration: FADE_MS});
    return null;
  }

  // Phone sheet: pull the head down to dismiss; a quick flick is enough. Upward pulls meet
  // growing friction instead of a wall. Only the head starts a pull, so the body still scrolls.
  function attachSheet(region, options) {
    var settings = options || {};
    var active = typeof settings.active === 'function' ? settings.active : function () { return false; };
    var onDismiss = typeof settings.onDismiss === 'function' ? settings.onDismiss : function () {};
    var start = null;
    var startedAt = 0;
    var pointer = null;
    var offset = 0;

    region.addEventListener('pointerdown', function (event) {
      if (!active() || start !== null || event.button !== 0) return;
      var target = event.target;
      if (!target || typeof target.closest !== 'function' || !target.closest('.evidence-head')) return;
      if (target.closest('button, a, input, textarea, select')) return;
      start = event.clientY;
      startedAt = event.timeStamp;
      pointer = event.pointerId;
      offset = 0;
      if (typeof region.setPointerCapture === 'function') region.setPointerCapture(pointer);
    });
    region.addEventListener('pointermove', function (event) {
      if (start === null || event.pointerId !== pointer) return;
      var raw = event.clientY - start;
      offset = raw < 0 ? -Math.sqrt(-raw) * 2 : raw;
      region.style.transform = 'translateY(' + offset + 'px)';
    });
    function finish(event) {
      if (start === null || event.pointerId !== pointer) return;
      var elapsed = Math.max(1, event.timeStamp - startedAt);
      var velocity = Math.abs(offset) / elapsed;
      var from = 'translateY(' + offset + 'px)';
      start = null;
      if (typeof region.hasPointerCapture === 'function' && region.hasPointerCapture(pointer)) region.releasePointerCapture(pointer);
      pointer = null;
      region.style.transform = '';
      var mode = motionFor(region.ownerDocument && region.ownerDocument.defaultView);
      if (offset > 110 || (offset > 12 && velocity > 0.11)) {
        var leaving = mode === 'full'
          ? play(region, [{transform: from}, {transform: 'translateY(100%)'}], {duration: 220, easing: EASE_OUT, fill: 'forwards'})
          : play(region, [{transform: from, opacity: 1}, {transform: from, opacity: 0}], {duration: FADE_MS, fill: 'forwards'});
        if (!leaving) { onDismiss(); return; }
        var done = function () { onDismiss(); leaving.cancel(); };
        leaving.onfinish = done;
        return;
      }
      if (offset && mode === 'full') play(region, [{transform: from}, {transform: 'translateY(0)'}], {duration: 240, easing: EASE_OUT});
    }
    region.addEventListener('pointerup', finish);
    region.addEventListener('pointercancel', finish);
  }

  return {
    parseEvidence: parseEvidence,
    readTable: readTable,
    receiptsFor: receiptsFor,
    summarize: summarize,
    nextWithSame: nextWithSame,
    outcomeOf: outcomeOf,
    recordLabel: recordLabel,
    recordExcerpt: recordExcerpt,
    recordQuestion: recordQuestion,
    render: render,
    motionFor: motionFor,
    enter: enter,
    swap: swap,
    fly: fly,
    arrive: arrive,
    attachSheet: attachSheet
  };
});
