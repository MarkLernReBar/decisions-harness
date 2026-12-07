/* Reconcile two saved measures as one working object.
 *
 * The failure this module owns: an operator can join two supplied tables once, in
 * the middle of one request, but cannot keep a reconciliation between two measures
 * as an object. Closed-won in the CRM and bookings in finance arrive from different
 * saved reads on different days; the gap has to stay explainable line by line, and
 * reopening it has to re-run against the latest permitted read rather than the rows
 * that happened to be on screen the first time.
 *
 * Contract
 *   window.CanvasReconciliation.compare({a, b, settings, decisions}) -> result
 *       Pure. `a`/`b` are {label, object, fields:{key,amount,date}, read}; `object`
 *       is a work object ({fields:[string], rows:[{cells:[string]}]}). No DOM, no
 *       storage, no model. This is the whole comparison.
 *
 *   Every row line lands in exactly one group, and every in-period line is counted
 *   once, so this holds in cents with no rounding:
 *       aTotal - bTotal === sum(group.delta)
 *       sum(group.aIn) === aTotal        sum(group.bIn) === bTotal
 *   result.coverage.check records it. A false check is reported as an issue, never
 *   smoothed over.
 *
 * Categories (a group is one key):
 *   matched          both sides inside the period at the same amount
 *   timing           the amount exists on both sides, only one inside the period
 *   amount_mismatch  one line each side, same key, different amounts
 *   ambiguous        several lines each side with no amount-exact pairing
 *   unmatched_a/b    present on one side only (inside the period)
 *   missing_key      the key cell is blank; the line is kept, never merged
 *   bad_amount       the amount cell is not a number; listed, excluded from totals
 *   currency_mismatch a cell shows a different currency than the reviewed one
 *   out_of_scope     paired but both dates fall outside the period
 *
 * Duplicates are never collapsed: grain "row" (the default) keeps every line, and a
 * key that appears more than once is shown with its line count and each line listed.
 * Grain "key" sums a key's lines per side and labels the group "aggregated" with the
 * line counts, so the collapse is explicit rather than silent.
 *
 * Identity follows the workspace's rule: two cells are the same key only when their
 * text is identical. A case/space-folded form recovers a match only when it names
 * exactly one group on each side; otherwise the groups stay apart and the near miss
 * is reported.
 *
 * Persistence (additive, per record and per revision)
 *   record.interactions.reconciliation = {version, tie}
 *       tie = {id, title, a, b, settings, decisions, receipt, savedAt}
 *       Only definitions, reviewed keys and receipts are stored. Decision receipts
 *       bind reviewed key/amount/date values; they never supply comparison rows.
 *       Sides point at a saved record (and revision)
 *       or a connection library entry.
 *   rev.interactions.reconciliation = {receipt}
 *       What the comparison reported on that read, so an older revision keeps the
 *       receipt its own data produced.
 *
 *   workspace.js must preserve those keys in sanitizeRecord. The glue is:
 *       revision.interactions = copyInteractions(rev.interactions)
 *       record.interactions   = copyInteractions(raw.interactions)
 *   where copyInteractions keeps an object of JSON-safe interaction metadata and
 *   drops anything else. normalizeTie() below re-validates the tie on read, so a
 *   damaged or hand-edited entry can only produce a smaller valid tie.
 *
 * Reading a connection library source again
 *   The tie points at the connection entry and never at rows. Each open re-reads the
 *   bound connector through the host's ordinary read:
 *       ctx.readConnector(capabilityId, {connectionId, capabilityId, prompt}) ->
 *           Promise<{source:{id,title,text,capabilityId,readReceipt}, notes:Array}>
 *   The returned text is read with the workspace's own reader (CanvasLibrary.core
 *   .readSnapshot), so a CSV or JSON envelope means what it means everywhere else.
 *   The live table belongs to this open only; the saved tie keeps the definition and
 *   a read receipt. When the host has no readConnector, the control writes the same
 *   prepared request into the composer with ctx.setPrompt() and says so. It never
 *   silently reuses the rows from an older read.
 *
 * Delivery: classic script, no imports. Load after canvas-actions.js and before
 * workspace.js:  <script src="/reconciliation.js" defer></script>
 * Styles: /reconciliation.css
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var FEATURE_ID = 'reconciliation';
  var FEATURE_TITLE = 'Reconcile two measures';
  var MAX_DECISIONS = 200;
  var MAX_PAIRS = 40;
  var MAX_NOTE = 400;
  var MAX_TITLE = 120;
  var MAX_LABEL = 80;
  var MAX_FIELD = 120;
  var MAX_KEY = 200;
  var MAX_GROUPS_RENDERED = 200;
  var MAX_LINES_RENDERED = 60;
  var MAX_RECEIPT = 24;

  var STATUS = {
    matched: {label: 'Matched', rank: 7},
    timing: {label: 'Timing', rank: 5},
    amount_mismatch: {label: 'Amount difference', rank: 3},
    ambiguous: {label: 'Ambiguous', rank: 2},
    unmatched_a: {label: 'Missing from B', rank: 4},
    unmatched_b: {label: 'Missing from A', rank: 4},
    missing_key: {label: 'No key', rank: 1},
    bad_amount: {label: 'Unreadable amount', rank: 1},
    currency_mismatch: {label: 'Currency differs', rank: 1},
    out_of_scope: {label: 'Outside period', rank: 8}
  };
  // A dollar in one of these groups is not explained by the comparison itself.
  var UNRESOLVED = {
    amount_mismatch: true,
    ambiguous: true,
    unmatched_a: true,
    unmatched_b: true,
    missing_key: true,
    bad_amount: true,
    currency_mismatch: true
  };
  // Timing is explained, but a person still looks at it once.
  var NEEDS_REVIEW = {timing: true};

  var uid = 0;

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function text(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function clip(value, limit) {
    var out = text(value).replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    return out.length > limit ? out.slice(0, limit) : out;
  }

  function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function newId() {
    uid += 1;
    return 'tie-' + Date.now().toString(36) + '-' + uid.toString(36);
  }

  function isoNow() {
    return new Date().toISOString();
  }

  function isoOr(value, fallback) {
    if (typeof value !== 'string' || !value) return fallback;
    var time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : fallback;
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (name) {
        var value = attrs[name];
        if (value === null || value === undefined || value === false) return;
        if (name === 'text') node.textContent = text(value);
        else if (name === 'class') node.className = text(value);
        else node.setAttribute(name, value === true ? '' : text(value));
      });
    }
    for (var i = 2; i < arguments.length; i += 1) {
      var child = arguments[i];
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) child.forEach(function (item) { if (item) node.append(item); });
      else if (typeof child === 'string' || typeof child === 'number') node.append(document.createTextNode(String(child)));
      else node.append(child);
    }
    return node;
  }

  /* ------------------------------------------------------------------ */
  /* Reading a cell                                                      */
  /* ------------------------------------------------------------------ */

  var MONEY_BODY = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^\.\d+$/;

  // Amounts come from operator exports. Accepted shapes: a plain or thousands-
  // separated decimal, an optional leading currency symbol, a leading sign, and
  // accounting parentheses for a negative. Anything else is unreadable and is
  // reported as such instead of guessed at.
  function parseMoney(raw) {
    var source = text(raw).replace(/\u00a0/g, ' ').trim();
    if (!source) return {ok: false, cents: null, reason: 'blank', symbol: ''};
    var body = source;
    var negative = false;
    var paren = /^\((.*)\)$/.exec(body);
    if (paren) {
      negative = true;
      body = paren[1].trim();
    }
    var symbol = '';
    var lead = /^([$\u20ac\u00a3\u00a5])\s*/.exec(body);
    if (lead) {
      symbol = lead[1];
      body = body.slice(lead[0].length);
    }
    var trailing = /([+-])$/.exec(body);
    var sign = 1;
    var signSeen = false;
    if (trailing) {
      signSeen = true;
      if (trailing[1] === '-') sign = -1;
      body = body.slice(0, -1).trim();
    }
    var leading = /^([+-])\s*/.exec(body);
    if (leading) {
      if (signSeen) return {ok: false, cents: null, reason: 'two signs', symbol: symbol};
      signSeen = true;
      if (leading[1] === '-') sign = -1;
      body = body.slice(leading[0].length).trim();
    }
    if (!MONEY_BODY.test(body)) return {ok: false, cents: null, reason: 'not a number', symbol: symbol};
    var value = Number(body.replace(/,/g, ''));
    if (!Number.isFinite(value)) return {ok: false, cents: null, reason: 'not a number', symbol: symbol};
    if (negative && sign === -1) return {ok: false, cents: null, reason: 'two signs', symbol: symbol};
    var cents = Math.round(value * 100);
    if (negative || sign === -1) cents = -cents;
    return {ok: true, cents: cents, reason: '', symbol: symbol};
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  // Dates: an ISO day or datetime, or a US month/day/year. A day that does not
  // exist in that month is not a date.
  function parseDate(raw) {
    var value = text(raw).trim();
    if (!value) return null;
    var iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+Z?)?$/.exec(value);
    var us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
    var year, month, day;
    if (iso) {
      year = Number(iso[1]); month = Number(iso[2]); day = Number(iso[3]);
    } else if (us) {
      year = Number(us[3]); month = Number(us[1]); day = Number(us[2]);
    } else {
      return null;
    }
    if (month < 1 || month > 12) return null;
    if (day < 1 || day > daysInMonth(year, month)) return null;
    var mm = month < 10 ? '0' + month : String(month);
    var dd = day < 10 ? '0' + day : String(day);
    return String(year) + '-' + mm + '-' + dd;
  }

  function inWindow(date, period) {
    if (!date) return true;
    if (period.start && date < period.start) return false;
    if (period.end && date > period.end) return false;
    return true;
  }

  var SYMBOLS = {USD: '$', EUR: '\u20ac', GBP: '\u00a3', JPY: '\u00a5', CAD: 'CA$', AUD: 'A$'};

  function symbolFor(currency) {
    var code = text(currency).toUpperCase();
    return SYMBOLS[code] || (code ? code + ' ' : '');
  }

  function formatCents(cents, currency) {
    if (cents === null || cents === undefined || !Number.isFinite(cents)) return '\u2014';
    var sign = cents < 0 ? '\u2212' : '';
    var abs = Math.abs(Math.round(cents));
    var whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    var frac = abs % 100;
    return sign + symbolFor(currency) + whole + '.' + (frac < 10 ? '0' + frac : String(frac));
  }

  /* ------------------------------------------------------------------ */
  /* Settings, sides, tie shape                                          */
  /* ------------------------------------------------------------------ */

  function normalizeCurrency(value) {
    var code = text(value).trim().toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? code : 'USD';
  }

  function normalizeSettings(raw) {
    var source = isObject(raw) ? raw : {};
    var period = isObject(source.period) ? source.period : {};
    var start = parseDate(period.start) || '';
    var end = parseDate(period.end) || '';
    return {
      currency: normalizeCurrency(source.currency),
      period: {start: start, end: end},
      grain: source.grain === 'key' ? 'key' : 'row'
    };
  }

  function normalizeFields(raw, allowed) {
    var source = isObject(raw) ? raw : {};
    var names = Array.isArray(allowed) ? allowed : null;
    function pick(value) {
      var name = clip(value, MAX_FIELD);
      if (!name) return '';
      if (names && names.indexOf(name) < 0) return '';
      return name;
    }
    return {
      key: pick(source.key),
      amount: pick(source.amount),
      date: pick(source.date)
    };
  }

  function normalizeSide(raw, role) {
    var source = isObject(raw) ? raw : {};
    var recordId = clip(source.recordId, MAX_FIELD) || '';
    var connectionId = clip(source.connectionId, MAX_FIELD) || '';
    if (!recordId && !connectionId) return null;
    var revision = Number.isInteger(source.revisionIndex) && source.revisionIndex >= 0
      ? source.revisionIndex
      : null;
    var lastRead = isObject(source.lastRead) ? {
      at: isoOr(source.lastRead.at, ''),
      title: clip(source.lastRead.title, MAX_TITLE),
      readReceipt: clip(source.lastRead.readReceipt, MAX_KEY)
    } : null;
    return {
      role: role,
      label: clip(source.label, MAX_LABEL) || (role === 'a' ? 'Side A' : 'Side B'),
      recordId: recordId,
      connectionId: connectionId,
      capabilityId: clip(source.capabilityId, MAX_FIELD),
      revisionIndex: revision,
      objectTitle: clip(source.objectTitle, MAX_TITLE),
      fields: normalizeFields(source.fields, null),
      lastRead: lastRead
    };
  }

  function normalizePairs(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.slice(0, MAX_PAIRS).forEach(function (item) {
      if (!isObject(item)) return;
      if (!Number.isInteger(item.a) || !Number.isInteger(item.b)) return;
      if (item.a < 0 || item.b < 0) return;
      out.push({a: item.a, b: item.b});
    });
    return out;
  }

  function normalizeDecisions(raw) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    var seen = {};
    raw.slice(0, MAX_DECISIONS).forEach(function (item) {
      if (!isObject(item)) return;
      var key = clip(item.key, MAX_KEY);
      if (!key) return;
      var action = item.action === 'accept' || item.action === 'unresolved' ? item.action : 'unresolved';
      if (seen[key]) return;
      seen[key] = true;
      out.push({
        key: key,
        action: action,
        note: clip(item.note, MAX_NOTE),
        pairs: normalizePairs(item.pairs),
        evidence: typeof item.evidence === 'string' ? item.evidence : '',
        at: isoOr(item.at, isoNow())
      });
    });
    return out;
  }

  function normalizeReceipt(raw) {
    if (!isObject(raw)) return null;
    var cents = isObject(raw.cents) ? raw.cents : {};
    function num(value) {
      return Number.isFinite(value) ? Math.round(value) : null;
    }
    return {
      at: isoOr(raw.at, ''),
      tieId: clip(raw.tieId, 80),
      settings: normalizeSettings(raw.settings),
      reads: Array.isArray(raw.reads) ? raw.reads.slice(0, 4).map(function (read) {
        if (!isObject(read)) return null;
        return {
          role: read.role === 'b' ? 'b' : 'a',
          recordId: clip(read.recordId, MAX_FIELD),
          connectionId: clip(read.connectionId, MAX_FIELD),
          capabilityId: clip(read.capabilityId, MAX_FIELD),
          revisionIndex: Number.isInteger(read.revisionIndex) ? read.revisionIndex : null,
          title: clip(read.title, MAX_TITLE),
          at: isoOr(read.at, ''),
          readReceipt: clip(read.readReceipt, MAX_KEY)
        };
      }).filter(Boolean) : [],
      counts: isObject(raw.counts) ? {
        matched: Number.isFinite(raw.counts.matched) ? raw.counts.matched : 0,
        timing: Number.isFinite(raw.counts.timing) ? raw.counts.timing : 0,
        amount: Number.isFinite(raw.counts.amount) ? raw.counts.amount : 0,
        ambiguous: Number.isFinite(raw.counts.ambiguous) ? raw.counts.ambiguous : 0,
        unmatchedA: Number.isFinite(raw.counts.unmatchedA) ? raw.counts.unmatchedA : 0,
        unmatchedB: Number.isFinite(raw.counts.unmatchedB) ? raw.counts.unmatchedB : 0,
        missingKey: Number.isFinite(raw.counts.missingKey) ? raw.counts.missingKey : 0,
        unread: Number.isFinite(raw.counts.unread) ? raw.counts.unread : 0
      } : null,
      cents: {
        aTotal: num(cents.aTotal),
        bTotal: num(cents.bTotal),
        gap: num(cents.gap),
        matched: num(cents.matched),
        timing: num(cents.timing),
        amount: num(cents.amount),
        ambiguous: num(cents.ambiguous),
        unmatchedA: num(cents.unmatchedA),
        unmatchedB: num(cents.unmatchedB),
        missingKey: num(cents.missingKey),
        unresolved: num(cents.unresolved)
      },
      check: raw.check === true,
      comparable: raw.comparable !== false
    };
  }

  function normalizeTie(raw) {
    if (!isObject(raw)) return null;
    var a = normalizeSide(raw.a, 'a');
    var b = normalizeSide(raw.b, 'b');
    if (!a && !b) return null;
    return {
      version: VERSION,
      id: clip(raw.id, 80) || newId(),
      title: clip(raw.title, MAX_TITLE) || 'Two-measure tie',
      a: a,
      b: b,
      settings: normalizeSettings(raw.settings),
      decisions: normalizeDecisions(raw.decisions),
      receipt: normalizeReceipt(raw.receipt),
      savedAt: isoOr(raw.savedAt, isoNow())
    };
  }

  function emptyTie(title) {
    return {
      version: VERSION,
      id: newId(),
      title: clip(title, MAX_TITLE) || 'Two-measure tie',
      a: null,
      b: null,
      settings: normalizeSettings(null),
      decisions: [],
      receipt: null,
      savedAt: isoNow()
    };
  }

  /* ------------------------------------------------------------------ */
  /* Work objects and saved records                                      */
  /* ------------------------------------------------------------------ */

  function fieldsOf(object) {
    if (!isObject(object) || !Array.isArray(object.fields)) return [];
    return object.fields.map(function (field) { return text(field); });
  }

  function rowsOf(object) {
    if (!isObject(object) || !Array.isArray(object.rows)) return [];
    return object.rows;
  }

  function revisionOf(record, index) {
    if (!isObject(record) || !Array.isArray(record.revisions) || !record.revisions.length) return null;
    var revisions = record.revisions;
    if (Number.isInteger(index) && index >= 0 && index < revisions.length) return revisions[index];
    return revisions[revisions.length - 1];
  }

  function latestIndex(record) {
    return isObject(record) && Array.isArray(record.revisions) && record.revisions.length
      ? record.revisions.length - 1
      : null;
  }

  function recordTitle(record) {
    var revision = revisionOf(record, null);
    var title = revision && revision.object ? text(revision.object.title) : '';
    return clip(record && record.name ? record.name : title, MAX_TITLE) || 'Untitled object';
  }

  function findRecord(records, id) {
    if (!Array.isArray(records) || !id) return null;
    for (var i = 0; i < records.length; i += 1) {
      if (records[i] && records[i].id === id) return records[i];
    }
    return null;
  }

  function usableObject(record) {
    var revision = revisionOf(record, null);
    if (!revision || !isObject(revision.object)) return false;
    return fieldsOf(revision.object).length > 0 && Array.isArray(revision.object.rows);
  }

  function candidatesFrom(ctx) {
    var out = [];
    var records = Array.isArray(ctx && ctx.records) ? ctx.records : [];
    records.forEach(function (record) {
      if (!record || !usableObject(record)) return;
      var revision = revisionOf(record, null);
      out.push({
        kind: 'record',
        value: 'record:' + record.id,
        label: recordTitle(record),
        recordId: record.id,
        rowCount: rowsOf(revision.object).length,
        detail: rowsOf(revision.object).length + ' rows \u00b7 ' + fieldsOf(revision.object).length + ' fields'
      });
    });
    var connections = [];
    try {
      if (ctx && typeof ctx.readConnections === 'function') {
        var raw = ctx.readConnections();
        if (Array.isArray(raw)) connections = raw;
      }
    } catch (error) {
      connections = [];
    }
    connections.forEach(function (entry) {
      if (!isObject(entry)) return;
      var id = clip(entry.id || entry.connectionId, MAX_FIELD);
      if (!id) return;
      var label = clip(entry.name || entry.label || entry.title, MAX_TITLE) || 'Saved connection';
      out.push({
        kind: 'connection',
        value: 'connection:' + id,
        label: label,
        connectionId: id,
        capabilityId: clip(entry.capabilityId, MAX_FIELD) || id,
        detail: 'Connection library'
      });
    });
    return out;
  }

  function findConnection(ctx, connectionId) {
    if (!connectionId) return null;
    var list = [];
    try {
      if (ctx && typeof ctx.readConnections === 'function') {
        var raw = ctx.readConnections();
        if (Array.isArray(raw)) list = raw;
      }
    } catch (error) {
      return null;
    }
    for (var i = 0; i < list.length; i += 1) {
      var entry = list[i];
      if (!isObject(entry)) continue;
      if (text(entry.id || entry.connectionId) === connectionId) return entry;
    }
    return null;
  }

  // Deterministic defaults, no domain wording: the date column is the one whose
  // cells read as dates; the amount column is the money-shaped one that actually
  // shows cents or a currency symbol; the key is the most distinct of the rest.
  function guessFields(object) {
    var fields = fieldsOf(object);
    var rows = rowsOf(object);
    var picked = {key: '', amount: '', date: ''};
    if (!fields.length || !rows.length) {
      picked.key = fields[0] || '';
      return picked;
    }
    var limit = Math.min(rows.length, 60);
    var stats = fields.map(function (field, index) {
      var dates = 0;
      var money = 0;
      var moneyStyled = 0;
      var filled = 0;
      var values = {};
      var distinct = 0;
      var spaced = 0;
      for (var r = 0; r < limit; r += 1) {
        var cells = rows[r] && Array.isArray(rows[r].cells) ? rows[r].cells : [];
        var raw = text(cells[index]).trim();
        if (raw) filled += 1;
        if (raw && /\s/.test(raw)) spaced += 1;
        if (raw && parseDate(raw)) dates += 1;
        if (raw) {
          var moneyResult = parseMoney(raw);
          if (moneyResult.ok) {
            money += 1;
            if (moneyResult.symbol || /[.,]/.test(raw)) moneyStyled += 1;
          }
        }
        if (raw && !Object.prototype.hasOwnProperty.call(values, raw)) {
          values[raw] = true;
          distinct += 1;
        }
      }
      return {index: index, field: field, dates: dates, money: money, moneyStyled: moneyStyled, filled: filled, distinct: distinct, spaced: filled ? spaced / filled : 0};
    });
    function ratio(count, base) { return base ? count / base : 0; }

    stats.forEach(function (stat) {
      if (!picked.date && ratio(stat.dates, limit) >= 0.8 && stat.distinct > 1) picked.date = stat.field;
    });
    var moneyCandidates = stats.filter(function (stat) {
      return stat.field !== picked.date && ratio(stat.money, limit) >= 0.8;
    });
    moneyCandidates.sort(function (a, b) {
      return b.moneyStyled - a.moneyStyled || b.distinct - a.distinct || a.index - b.index;
    });
    if (moneyCandidates.length) picked.amount = moneyCandidates[0].field;
    var keyCandidates = stats.filter(function (stat) {
      return stat.field !== picked.date && stat.field !== picked.amount;
    });
    // A join key is usually one compact token per row; a name field is usually
    // several words. Distinctness still leads, a value with no spaces weighs in next.
    keyCandidates.forEach(function (stat) {
      stat.score = ratio(stat.distinct, Math.max(stat.filled, 1)) * (stat.spaced > 0.5 ? 0.5 : 1);
    });
    keyCandidates.sort(function (a, b) {
      return b.score - a.score
        || ratio(b.distinct, Math.max(b.filled, 1)) - ratio(a.distinct, Math.max(a.filled, 1))
        || a.spaced - b.spaced
        || b.filled - a.filled
        || a.index - b.index;
    });
    if (keyCandidates.length) picked.key = keyCandidates[0].field;
    if (!picked.key) picked.key = fields[0] || '';
    return picked;
  }

  /* ------------------------------------------------------------------ */
  /* Persistence                                                         */
  /* ------------------------------------------------------------------ */

  function ensureInteractions(host) {
    if (!isObject(host)) return null;
    if (!isObject(host.interactions)) host.interactions = {};
    return host.interactions;
  }

  function readTie(ctx) {
    var record = ctx && ctx.record;
    if (!isObject(record)) return null;
    var host = isObject(record.interactions) ? record.interactions : null;
    if (!host || !isObject(host.reconciliation)) return null;
    return normalizeTie(host.reconciliation.tie);
  }

  function writeTie(ctx, tie) {
    var record = ctx && ctx.record;
    if (!isObject(record) || !tie) return;
    var host = ensureInteractions(record);
    if (!host) return;
    tie.savedAt = isoNow();
    host.reconciliation = {version: VERSION, tie: normalizeTie(tie)};
    if (typeof ctx.persist === 'function') ctx.persist();
  }

  function readReceipt(rev) {
    if (!isObject(rev) || !isObject(rev.interactions) || !isObject(rev.interactions.reconciliation)) return null;
    return normalizeReceipt(rev.interactions.reconciliation.receipt);
  }

  function writeReceipt(rev, receipt) {
    if (!isObject(rev)) return;
    var host = ensureInteractions(rev);
    if (!host) return;
    host.reconciliation = {receipt: receipt};
  }

  function receiptOf(result, tie) {
    if (!result || !result.summary) return null;
    var summary = result.summary;
    var reads = result.reads || {};
    return {
      at: isoNow(),
      tieId: tie ? tie.id : '',
      settings: result.settings,
      reads: ['a', 'b'].map(function (role) {
        var read = reads[role];
        if (!read) return null;
        return {
          role: role,
          recordId: read.recordId || '',
          connectionId: read.connectionId || '',
          capabilityId: read.capabilityId || '',
          revisionIndex: Number.isInteger(read.revisionIndex) ? read.revisionIndex : null,
          title: read.title || '',
          at: read.at || '',
          readReceipt: read.readReceipt || ''
        };
      }).filter(Boolean).slice(0, 2),
      counts: {
        matched: summary.counts.matched,
        timing: summary.counts.timing,
        amount: summary.counts.amount,
        ambiguous: summary.counts.ambiguous,
        unmatchedA: summary.counts.unmatchedA,
        unmatchedB: summary.counts.unmatchedB,
        missingKey: summary.counts.missingKey,
        unread: summary.unread.a + summary.unread.b
      },
      cents: {
        aTotal: summary.aTotal,
        bTotal: summary.bTotal,
        gap: summary.gap,
        matched: summary.matched,
        timing: summary.timing,
        amount: summary.amount,
        ambiguous: summary.ambiguous,
        unmatchedA: summary.unmatchedA,
        unmatchedB: summary.unmatchedB,
        missingKey: summary.missingKey,
        unresolved: summary.unresolved
      },
      check: summary.check === true,
      comparable: result.comparable !== false
    };
  }

  /* ------------------------------------------------------------------ */
  /* The comparison                                                      */
  /* ------------------------------------------------------------------ */

  function emptySummary() {
    return {
      aTotal: 0, bTotal: 0, gap: 0,
      matched: 0, timing: 0, amount: 0, ambiguous: 0,
      unmatchedA: 0, unmatchedB: 0, missingKey: 0,
      unresolved: 0, accepted: 0, needsReview: 0,
      outOfScopeA: 0, outOfScopeB: 0,
      unread: {a: 0, b: 0},
      counts: {matched: 0, timing: 0, amount: 0, ambiguous: 0, unmatchedA: 0, unmatchedB: 0, missingKey: 0, badAmount: 0, currency: 0, outOfScope: 0, groups: 0},
      check: true
    };
  }

  function readSide(side, role, settings, result) {
    var out = {ok: false, role: role, lines: [], issues: [], read: null};
    if (!isObject(side) || !isObject(side.object)) {
      out.issues.push({code: 'missing_source', side: role, message: 'Pick a saved object for ' + (role === 'a' ? 'side A' : 'side B') + '.'});
      return out;
    }
    var fields = fieldsOf(side.object);
    var rows = rowsOf(side.object);
    if (!fields.length || !rows.length) {
      out.issues.push({code: 'empty_object', side: role, message: 'That saved object has no rows to compare.'});
      return out;
    }
    var fieldSpec = isObject(side.fields) ? side.fields : {};
    if (!fieldSpec.key || fields.indexOf(fieldSpec.key) < 0) {
      out.issues.push({code: 'missing_field', side: role, field: 'key', message: 'Choose the key field for ' + (role === 'a' ? 'side A' : 'side B') + '; it is missing or no longer in this object.'});
      return out;
    }
    if (!fieldSpec.amount || fields.indexOf(fieldSpec.amount) < 0) {
      out.issues.push({code: 'missing_field', side: role, field: 'amount', message: 'Choose the amount field for ' + (role === 'a' ? 'side A' : 'side B') + '; it is missing or no longer in this object.'});
      return out;
    }
    if (fieldSpec.date && fields.indexOf(fieldSpec.date) < 0) {
      out.issues.push({code: 'missing_field', side: role, field: 'date', message: 'The date field for ' + (role === 'a' ? 'side A' : 'side B') + ' is no longer in this object. Choose another or clear it.'});
      return out;
    }
    var index = {};
    fields.forEach(function (field, i) { index[field] = i; });
    var keyIndex = index[fieldSpec.key];
    var amountIndex = index[fieldSpec.amount];
    var dateIndex = fieldSpec.date ? index[fieldSpec.date] : -1;
    var expectedSymbol = symbolFor(settings.currency);
    out.ok = true;
    out.read = side.read || null;
    rows.forEach(function (row, rowIndex) {
      var cells = row && Array.isArray(row.cells) ? row.cells : [];
      var keyRaw = text(cells[keyIndex]).trim();
      var money = parseMoney(cells[amountIndex]);
      var dateRaw = dateIndex >= 0 ? text(cells[dateIndex]).trim() : '';
      var date = dateRaw ? parseDate(dateRaw) : null;
      var inPeriod = dateIndex >= 0 ? inWindow(date, settings.period) : true;
      var line = {
        role: role,
        row: rowIndex,
        key: keyRaw,
        folded: foldKey(keyRaw),
        amountText: text(cells[amountIndex]).trim(),
        cents: money.ok ? money.cents : null,
        amountIssue: money.ok ? '' : money.reason,
        symbol: money.symbol || '',
        date: date,
        dateText: dateRaw,
        dateIssue: dateRaw && !date ? 'not a date' : '',
        undated: dateIndex >= 0 && !dateRaw,
        inPeriod: inPeriod,
        periodApplied: dateIndex >= 0,
        currencyIssue: money.symbol && money.symbol !== expectedSymbol ? money.symbol : ''
      };
      out.lines.push(line);
    });
    if (dateIndex < 0) {
      out.issues.push({code: 'no_date_field', side: role, message: 'No date field is chosen for ' + (role === 'a' ? 'side A' : 'side B') + ', so the period cannot be applied to it.'});
    }
    return out;
  }

  function foldKey(value) {
    return text(value).replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function singleLineGroup(line) {
    var group = {
      key: line.key, aliasKey: '', folded: line.folded, keyState: line.key ? 'exact' : 'missing',
      a: [], b: [], pairs: [], status: line.key ? 'bad_amount' : 'missing_key',
      aIn: 0, bIn: 0, delta: 0, issues: [], review: null, aggregated: false
    };
    if (line.role === 'a') group.a.push(line); else group.b.push(line);
    group.issues.push({code: line.key ? 'bad_amount' : 'missing_key', message: line.key ? 'The amount cell "' + line.amountText + '" is not a number.' : 'The key cell is blank, so this line cannot be paired.'});
    if (line.cents !== null && line.inPeriod) {
      if (line.role === 'a') group.aIn = line.cents; else group.bIn = line.cents;
    }
    group.delta = group.aIn - group.bIn;
    return group;
  }

  function pairLines(group, pinned) {
    var aLines = group.a.slice();
    var bLines = group.b.slice();
    var usedA = {};
    var usedB = {};
    var pairs = [];
    (pinned || []).forEach(function (pin) {
      var aLine = aLines.filter(function (line) { return line.row === pin.a; })[0];
      var bLine = bLines.filter(function (line) { return line.row === pin.b; })[0];
      if (!aLine || !bLine) return;
      if (usedA[aLine.row] || usedB[bLine.row]) return;
      if (aLine.cents === null || bLine.cents === null) return;
      usedA[aLine.row] = true;
      usedB[bLine.row] = true;
      pairs.push({a: aLine, b: bLine, pinned: true});
    });
    aLines.forEach(function (aLine) {
      if (usedA[aLine.row] || aLine.cents === null) return;
      for (var i = 0; i < bLines.length; i += 1) {
        var bLine = bLines[i];
        if (usedB[bLine.row] || bLine.cents === null) continue;
        if (bLine.cents !== aLine.cents) continue;
        usedA[aLine.row] = true;
        usedB[bLine.row] = true;
        pairs.push({a: aLine, b: bLine, pinned: false});
        return;
      }
    });
    return {
      pairs: pairs,
      restA: aLines.filter(function (line) { return !usedA[line.row]; }),
      restB: bLines.filter(function (line) { return !usedB[line.row]; })
    };
  }

  function pairStatus(pair) {
    if (pair.a.currencyIssue || pair.b.currencyIssue) return 'currency_mismatch';
    if (pair.a.inPeriod && pair.b.inPeriod) return 'matched';
    if (pair.a.inPeriod || pair.b.inPeriod) return 'timing';
    return 'out_of_scope';
  }

  function classifyGroup(group, decision) {
    var pairing = pairLines(group, decision && decision.pairs);
    group.pairs = pairing.pairs.map(function (pair) {
      return {
        a: pair.a.row, b: pair.b.row, pinned: pair.pinned,
        status: pairStatus(pair),
        aCents: pair.a.cents, bCents: pair.b.cents,
        aInPeriod: pair.a.inPeriod, bInPeriod: pair.b.inPeriod,
        aDate: pair.a.date, bDate: pair.b.date
      };
    });
    var restA = pairing.restA;
    var restB = pairing.restB;
    var restAIn = restA.filter(function (line) { return line.inPeriod; });
    var restBIn = restB.filter(function (line) { return line.inPeriod; });
    var status = 'matched';
    if (group.keyState === 'missing') {
      status = 'missing_key';
    } else if (restAIn.length || restBIn.length) {
      if (restAIn.length && restBIn.length) {
        status = restAIn.length === 1 && restBIn.length === 1 ? 'amount_mismatch' : 'ambiguous';
      } else if (restAIn.length) {
        status = 'unmatched_a';
      } else {
        status = 'unmatched_b';
      }
    } else if (restA.length || restB.length) {
      status = 'out_of_scope';
    } else if (group.pairs.length) {
      status = 'matched';
      for (var i = 0; i < group.pairs.length; i += 1) {
        var pair = group.pairs[i];
        if (pair.status === 'timing') { status = 'timing'; break; }
        if (pair.status === 'currency_mismatch') { status = 'currency_mismatch'; break; }
        if (pair.status === 'out_of_scope') { status = 'out_of_scope'; }
      }
    }
    if (status !== 'out_of_scope' && status !== 'missing_key') {
      var mixed = group.pairs.some(function (pair) { return pair.status === 'currency_mismatch'; });
      if (mixed) status = 'currency_mismatch';
    }
    group.status = status;
    group.restA = restA;
    group.restB = restB;
    group.aIn = group.a.reduce(function (sum, line) {
      return sum + (line.inPeriod && line.cents !== null ? line.cents : 0);
    }, 0);
    group.bIn = group.b.reduce(function (sum, line) {
      return sum + (line.inPeriod && line.cents !== null ? line.cents : 0);
    }, 0);
    group.delta = group.aIn - group.bIn;
    group.review = decision ? {action: decision.action, note: decision.note || '', at: decision.at} : null;
    group.unread = group.a.concat(group.b).some(function (line) { return line.cents === null; });
    group.undated = group.a.concat(group.b).some(function (line) { return line.undated || line.dateIssue; });
    group.currency = group.a.concat(group.b).some(function (line) { return Boolean(line.currencyIssue); });
    return group;
  }

  function decisionFor(decisions, group) {
    if (!Array.isArray(decisions)) return null;
    for (var i = 0; i < decisions.length; i += 1) {
      var decision = decisions[i];
      if (!decision) continue;
      if (decision.key !== group.key && (!group.aliasKey || decision.key !== group.aliasKey)) continue;
      if (decision.evidence && decision.evidence === group.evidence) return decision;
      group.issues.push({code: 'stale_decision', message: 'The saved decision belongs to different or unrecorded evidence. Review this difference again.'});
      return null;
    }
    return null;
  }

  function reviewEvidence(group, source, settings) {
    return JSON.stringify([settings, ['a', 'b'].map(function (role) {
      var side = source[role];
      var read = side.read || {};
      var fields = side.fields;
      return [read.recordId || '', read.connectionId || '', read.capabilityId || '',
        read.revisionIndex === undefined ? null : read.revisionIndex, read.readReceipt || '',
        fields.key, fields.amount, fields.date || '', group[role].map(function (line) {
          // Row positions bind pinned pairs; values prevent edits at that position inheriting approval.
          var row = side.object.rows[line.row];
          return [line.row, line.key, line.amountText, line.dateText,
            row && Array.isArray(row.sources) ? row.sources.map(text) : []];
        })];
    })]);
  }

  function compare(input) {
    var source = isObject(input) ? input : {};
    var settings = normalizeSettings(source.settings);
    var decisions = normalizeDecisions(source.decisions);
    var result = {
      status: 'ready',
      issues: [],
      settings: settings,
      groups: [],
      decisions: decisions,
      summary: emptySummary(),
      coverage: null,
      reads: {a: null, b: null},
      comparable: true,
      currency: {
        code: settings.currency,
        symbol: symbolFor(settings.currency),
        seen: {a: [], b: []},
        mismatch: false
      }
    };
    var a = readSide(source.a, 'a', settings, result);
    var b = readSide(source.b, 'b', settings, result);
    result.issues = a.issues.concat(b.issues);
    result.reads = {a: a.read || null, b: b.read || null};
    if (!a.ok || !b.ok) {
      result.status = 'blocked';
      result.summary = summarize(result, a, b);
      return result;
    }

    var expected = symbolFor(settings.currency);
    a.lines.concat(b.lines).forEach(function (line) {
      if (!line.symbol) return;
      var bucket = result.currency.seen[line.role];
      if (bucket.indexOf(line.symbol) < 0) bucket.push(line.symbol);
      if (line.symbol !== expected) result.currency.mismatch = true;
    });
    if (result.currency.mismatch) {
      result.status = 'currency';
      result.comparable = false;
      result.issues.push({
        code: 'currency_mismatch',
        message: 'The cells show ' + result.currency.seen.a.concat(result.currency.seen.b).join(' and ')
          + ' while the reviewed currency is ' + settings.currency
          + '. Amounts are listed per side and left unresolved until the currency is reviewed.'
      });
    }

    // Group by exact key. A blank key is its own group, never merged.
    var groups = [];
    var byKey = {};
    var byFolded = {};
    function bucketFor(line) {
      var key = line.key;
      if (!key) {
        var single = singleLineGroup(line);
        groups.push(single);
        return null;
      }
      if (!Object.prototype.hasOwnProperty.call(byKey, key)) {
        var group = {
          key: key, aliasKey: '', folded: line.folded, keyState: 'exact',
          a: [], b: [], pairs: [], status: 'matched',
          aIn: 0, bIn: 0, delta: 0, issues: [], review: null, aggregated: false
        };
        byKey[key] = group;
        groups.push(group);
        if (!Object.prototype.hasOwnProperty.call(byFolded, line.folded)) byFolded[line.folded] = [];
        byFolded[line.folded].push(group);
      }
      return byKey[key];
    }
    a.lines.forEach(function (line) {
      var group = bucketFor(line);
      if (!group) return;
      if (line.cents === null) {
        group.issues.push({code: 'bad_amount', message: 'The amount cell "' + line.amountText + '" is not a number.'});
      }
      group.a.push(line);
    });
    b.lines.forEach(function (line) {
      var group = bucketFor(line);
      if (!group) return;
      if (line.cents === null) {
        group.issues.push({code: 'bad_amount', message: 'The amount cell "' + line.amountText + '" is not a number.'});
      }
      group.b.push(line);
    });

    // Recover one-to-one near matches only. Two folded keys covering different
    // identifiers stay apart, and the near miss is named.
    var aOnly = groups.filter(function (group) { return group.a.length && !group.b.length && group.key; });
    var bOnly = groups.filter(function (group) { return group.b.length && !group.a.length && group.key; });
    var foldedA = {};
    var foldedB = {};
    aOnly.forEach(function (group) { (foldedA[group.folded] = foldedA[group.folded] || []).push(group); });
    bOnly.forEach(function (group) { (foldedB[group.folded] = foldedB[group.folded] || []).push(group); });
    var absorbed = [];
    aOnly.forEach(function (group) {
      var candidates = foldedB[group.folded] || [];
      if (candidates.length !== 1) return;
      if ((foldedA[group.folded] || []).length !== 1) return;
      var other = candidates[0];
      group.b = other.b;
      group.aliasKey = other.key;
      group.keyState = 'recovered';
      group.issues.push({code: 'key_recovered', message: 'The keys differ only by case or spacing: "' + group.key + '" and "' + other.key + '".'});
      absorbed.push(other);
    });
    bOnly.forEach(function (group) {
      var candidates = foldedA[group.folded] || [];
      if (!candidates.length) return;
      if (absorbed.indexOf(group) >= 0) return;
      var foldedTwins = foldedB[group.folded] || [];
      if (foldedTwins.length > 1) {
        group.issues.push({code: 'near_key', message: 'More than one key folds to "' + group.folded + '"; the groups were kept apart.'});
      }
    });
    groups = groups.filter(function (group) { return absorbed.indexOf(group) < 0; });

    groups.forEach(function (group) {
      group.evidence = reviewEvidence(group, source, settings);
      classifyGroup(group, decisionFor(decisions, group));
    });

    groups.sort(function (x, y) {
      var rank = (STATUS[x.status] ? STATUS[x.status].rank : 6) - (STATUS[y.status] ? STATUS[y.status].rank : 6);
      if (rank) return rank;
      var size = Math.abs(y.delta) - Math.abs(x.delta);
      if (size) return size;
      return x.key < y.key ? -1 : x.key > y.key ? 1 : 0;
    });

    result.groups = groups;
    result.summary = summarize(result, a, b);
    return result;
  }

  function summarize(result, a, b) {
    var summary = emptySummary();
    var dollars = {a: 0, b: 0};
    (a.lines || []).forEach(function (line) {
      if (line.cents === null) { summary.unread.a += 1; return; }
      if (line.inPeriod) dollars.a += line.cents;
      else summary.outOfScopeA += line.cents;
    });
    (b.lines || []).forEach(function (line) {
      if (line.cents === null) { summary.unread.b += 1; return; }
      if (line.inPeriod) dollars.b += line.cents;
      else summary.outOfScopeB += line.cents;
    });
    summary.aTotal = dollars.a;
    summary.bTotal = dollars.b;
    summary.gap = dollars.a - dollars.b;

    var sumA = 0;
    var sumB = 0;
    result.groups.forEach(function (group) {
      sumA += group.aIn;
      sumB += group.bIn;
      var pairMatched = 0;
      var pairTiming = 0;
      group.pairs.forEach(function (pair) {
        if (pair.status === 'matched') {
          pairMatched += pair.aCents;
          summary.counts.matched += 1;
        } else if (pair.status === 'timing') {
          pairTiming += (pair.aInPeriod ? pair.aCents : 0) - (pair.bInPeriod ? pair.bCents : 0);
          summary.counts.timing += 1;
        } else if (pair.status === 'currency_mismatch') {
          summary.counts.currency += 1;
        } else if (pair.status === 'out_of_scope') {
          summary.counts.outOfScope += 1;
        }
      });
      summary.matched += pairMatched;
      summary.timing += pairTiming;
      var restA = group.restA ? group.restA.filter(function (line) { return line.inPeriod; }) : [];
      var restB = group.restB ? group.restB.filter(function (line) { return line.inPeriod; }) : [];
      if (group.status === 'missing_key') {
        summary.missingKey += group.delta;
        summary.counts.missingKey += 1;
      } else if (group.status === 'amount_mismatch') {
        summary.amount += group.delta;
        summary.counts.amount += 1;
      } else if (group.status === 'ambiguous') {
        summary.ambiguous += group.delta;
        summary.counts.ambiguous += 1;
      } else if (group.status === 'unmatched_a') {
        summary.unmatchedA += restA.reduce(function (sum, line) { return sum + (line.cents || 0); }, 0);
        summary.counts.unmatchedA += 1;
      } else if (group.status === 'unmatched_b') {
        summary.unmatchedB -= restB.reduce(function (sum, line) { return sum + (line.cents || 0); }, 0);
        summary.counts.unmatchedB += 1;
      }
      if (group.unread) summary.counts.badAmount += 1;
      var resolvedByReview = group.review && group.review.action === 'accept';
      var unresolvedDollars = UNRESOLVED[group.status]
        ? (group.status === 'currency_mismatch' ? Math.abs(group.aIn) + Math.abs(group.bIn) : Math.abs(group.delta))
        : 0;
      if (group.unread) unresolvedDollars = Math.max(unresolvedDollars, Math.abs(group.aIn) + Math.abs(group.bIn));
      if (resolvedByReview) summary.accepted += unresolvedDollars;
      else summary.unresolved += unresolvedDollars;
      if (!resolvedByReview && (UNRESOLVED[group.status] || NEEDS_REVIEW[group.status])) summary.needsReview += 1;
      summary.counts.groups += 1;
    });

    summary.check = sumA === summary.aTotal && sumB === summary.bTotal && summary.gap === sumA - sumB;
    if (!summary.check) {
      result.issues.push({
        code: 'coverage',
        message: 'The grouped lines do not add back to the side totals (' + sumA + ' vs ' + summary.aTotal
          + ', ' + sumB + ' vs ' + summary.bTotal + '). The comparison is reported as incomplete rather than as a gap.'
      });
      if (result.status === 'ready') result.status = 'incomplete';
    }
    var groups = [];
    if (summary.counts.matched) groups.push(summary.counts.matched + ' matched line' + (summary.counts.matched === 1 ? '' : 's'));
    if (summary.counts.timing) groups.push(summary.counts.timing + ' timing');
    if (summary.counts.amount) groups.push(summary.counts.amount + ' amount difference' + (summary.counts.amount === 1 ? '' : 's'));
    if (summary.counts.ambiguous) groups.push(summary.counts.ambiguous + ' ambiguous');
    if (summary.counts.unmatchedA) groups.push(summary.counts.unmatchedA + ' missing from B');
    if (summary.counts.unmatchedB) groups.push(summary.counts.unmatchedB + ' missing from A');
    if (summary.counts.missingKey) groups.push(summary.counts.missingKey + ' without a key');
    if (summary.counts.badAmount) groups.push(summary.counts.badAmount + ' with an unreadable amount');
    summary.line = groups.join(' \u00b7 ') || 'No lines in the reviewed period.';
    summary.checkText = summary.check
      ? 'Lines add back to both side totals.'
      : 'Lines do not add back to both side totals.';
    result.coverage = {
      check: summary.check,
      aTotal: summary.aTotal,
      bTotal: summary.bTotal,
      gap: summary.gap,
      contributions: {
        timing: summary.timing,
        amount: summary.amount,
        ambiguous: summary.ambiguous,
        unmatchedA: summary.unmatchedA,
        unmatchedB: summary.unmatchedB,
        missingKey: summary.missingKey
      },
      unresolved: summary.unresolved,
      accepted: summary.accepted,
      unread: summary.unread
    };
    return summary;
  }

  /* ------------------------------------------------------------------ */
  /* Resolution against the host's saved records                         */
  /* ------------------------------------------------------------------ */

  function resolveSide(ctx, side, role, tie) {
    var out = {side: null, read: null, issues: []};
    if (!isObject(side)) {
      out.issues.push({code: 'unbound', side: role, message: (role === 'a' ? 'Side A' : 'Side B') + ' is not bound to a saved object yet.'});
      return out;
    }
    if (!side.recordId && side.connectionId) {
      var entry = LIVE[liveKey(tie, role)];
      if (entry && entry.loading) {
        out.issues.push({code: 'reading', side: role, message: (role === 'a' ? 'Side A' : 'Side B') + ' is being read from the connection library now. Its rows are not reused from an older read.'});
        return out;
      }
      if (entry && entry.error) {
        out.issues.push({code: 'read_failed', side: role, message: entry.error});
        return out;
      }
      if (!entry || !entry.object) {
        out.issues.push({code: 'needs_read', side: role, message: (role === 'a' ? 'Side A' : 'Side B') + ' is bound to \u201c' + (side.objectTitle || side.label || 'a saved connection') + '\u201d and has not been read in this open. Use Read this source again.'});
        return out;
      }
      out.read = entry.read;
      out.side = {
        label: side.label,
        object: entry.object,
        fields: isObject(side.fields) ? side.fields : {},
        read: entry.read
      };
      return out;
    }
    var record = side.recordId ? findRecord(ctx && ctx.records, side.recordId) : null;
    if (!record) {
      out.issues.push({
        code: 'missing_source', side: role,
        message: (role === 'a' ? 'Side A' : 'Side B') + ' was bound to \u201c' + (side.objectTitle || 'a saved object')
          + '\u201d, which is not in this browser any more. Pick the saved object again.'
      });
      return out;
    }
    var index = Number.isInteger(side.revisionIndex) ? side.revisionIndex : latestIndex(record);
    var revision = revisionOf(record, index);
    if (!revision || !isObject(revision.object)) {
      out.issues.push({code: 'missing_revision', side: role, message: 'That saved object has no readable revision.'});
      return out;
    }
    var actualIndex = Number.isInteger(index) ? index : latestIndex(record);
    out.read = {
      recordId: record.id,
      revisionIndex: actualIndex,
      title: recordTitle(record),
      at: revision.at || ''
    };
    out.side = {
      label: side.label,
      object: revision.object,
      fields: isObject(side.fields) ? side.fields : {},
      read: out.read
    };
    return out;
  }

  function compareForCtx(ctx, tie) {
    var resolvedTie = tie || readTie(ctx) || ensureTie(ctx);
    if (!resolvedTie) {
      return {
        result: {
          status: 'blocked', issues: [{code: 'no_record', message: 'Open a saved result first.'}],
          groups: [], settings: normalizeSettings(null), summary: emptySummary(),
          coverage: null, reads: {a: null, b: null}, comparable: false,
          currency: {code: 'USD', symbol: '$', seen: {a: [], b: []}, mismatch: false}
        },
        reads: {a: null, b: null}
      };
    }
    var a = resolveSide(ctx, resolvedTie.a, 'a', resolvedTie);
    var b = resolveSide(ctx, resolvedTie.b, 'b', resolvedTie);
    var result = compare({
      a: a.side, b: b.side,
      settings: resolvedTie.settings,
      decisions: resolvedTie.decisions
    });
    result.issues = a.issues.concat(b.issues, result.issues);
    result.reads = {a: a.read, b: b.read};
    return {result: result, reads: result.reads};
  }

  function ensureTie(ctx) {
    var record = ctx && ctx.record;
    if (!isObject(record)) return null;
    var existing = readTie(ctx);
    if (existing) return existing;
    var tie = emptyTie(recordTitle(record));
    var candidates = candidatesFrom(ctx);
    var own = candidates.filter(function (entry) { return entry.kind === 'record' && entry.recordId === record.id; })[0];
    var other = candidates.filter(function (entry) { return entry.kind === 'record' && entry.recordId !== record.id; })[0];
    var first = own || candidates[0] || null;
    var second = other || candidates.filter(function (entry) { return entry !== first; })[0] || null;
    [first, second].forEach(function (candidate, index) {
      if (!candidate) return;
      var role = index === 0 ? 'a' : 'b';
      var sideRecord = candidate.kind === 'record' ? findRecord(ctx.records, candidate.recordId) : null;
      var revision = sideRecord ? revisionOf(sideRecord, null) : null;
      var guessed = revision && revision.object ? guessFields(revision.object) : {key: '', amount: '', date: ''};
      tie[role] = {
        role: role,
        label: candidate.label,
        recordId: candidate.kind === 'record' ? candidate.recordId : '',
        connectionId: candidate.kind === 'connection' ? candidate.connectionId : '',
        capabilityId: candidate.kind === 'connection' ? (candidate.capabilityId || candidate.connectionId) : '',
        revisionIndex: null,
        objectTitle: candidate.label,
        fields: guessed
      };
    });
    var host = ensureInteractions(record);
    if (host) host.reconciliation = {version: VERSION, tie: normalizeTie(tie)};
    return tie;
  }

  /* ------------------------------------------------------------------ */
  /* Decisions                                                           */
  /* ------------------------------------------------------------------ */

  function withDecision(tie, group, patch) {
    var next = normalizeTie(JSON.parse(JSON.stringify(tie)));
    var decision = {
      key: group.key,
      action: patch && patch.action === 'accept' ? 'accept' : 'unresolved',
      note: clip(patch && patch.note, MAX_NOTE),
      pairs: normalizePairs(patch && patch.pairs),
      evidence: group.evidence || '',
      at: isoNow()
    };
    next.decisions = next.decisions.filter(function (item) { return item.key !== group.key; });
    next.decisions.push(decision);
    if (next.decisions.length > MAX_DECISIONS) next.decisions = next.decisions.slice(-MAX_DECISIONS);
    return next;
  }

  function clearDecision(tie, key) {
    var next = normalizeTie(JSON.parse(JSON.stringify(tie)));
    next.decisions = next.decisions.filter(function (item) { return item.key !== key; });
    return next;
  }

  /* ------------------------------------------------------------------ */
  /* Reading a connection library source again                           */
  /* ------------------------------------------------------------------ */

  var LIVE = {};
  var READ_TOKEN = 0;

  function liveKey(tie, role) {
    return (tie && tie.id ? tie.id : 'no-tie') + ':' + role;
  }

  function connectionPrompt(side, connection) {
    var fields = side && side.fields ? side.fields : {};
    var wanted = [fields.key, fields.amount, fields.date].filter(Boolean);
    var name = clip(connection && (connection.name || connection.label || connection.title), MAX_TITLE) || 'the saved connection';
    return 'Read ' + name + ' again'
      + (wanted.length ? ' with ' + wanted.join(', ') : '')
      + ', so I can re-run the tie against what it returns now.';
  }

  function capabilityOf(connection, side) {
    return clip(
      (connection && (connection.capabilityId || connection.id))
        || (side && side.capabilityId)
        || (side && side.connectionId),
      MAX_FIELD
    );
  }

  function cellText(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try { return JSON.stringify(value); } catch (error) { return ''; }
  }

  // Read the connector's text with the workspace's own reader, so this surface
  // never invents a table shape the rest of the page would not produce.
  function tableFromText(body, title) {
    var library = global.CanvasLibrary;
    var core = library && library.core ? library.core : null;
    if (!core || typeof core.readSnapshot !== 'function') {
      return {ok: false, message: 'This page cannot read a connector response by itself. Open the source from Connections & memory and pick the saved object it makes.'};
    }
    var snapshot;
    try {
      snapshot = core.readSnapshot(body, '');
    } catch (error) {
      return {ok: false, message: 'The fresh read is not a records table: ' + (error && error.message ? error.message : String(error))};
    }
    var collection = snapshot && Array.isArray(snapshot.collections) ? snapshot.collections[0] : null;
    if (!collection) return {ok: false, message: 'The fresh read held no record collection.'};
    var fields = Array.isArray(collection.fields) ? collection.fields.map(String) : [];
    var records = [];
    if (snapshot.kind === 'csv') {
      records = Array.isArray(snapshot.data) ? snapshot.data : [];
    } else {
      var value = snapshot.data;
      var path = Array.isArray(collection.path) ? collection.path : [];
      for (var i = 0; i < path.length; i += 1) {
        value = value === null || value === undefined ? null : value[path[i]];
      }
      records = Array.isArray(value) ? value : [];
    }
    if (!fields.length && records.length) {
      var first = records[0];
      if (isObject(first)) fields = Object.keys(first).slice(0, 60);
    }
    if (!records.length) return {ok: false, message: 'The fresh read returned no records.'};
    var rows = records.map(function (record) {
      var cells = fields.map(function (field) {
        return isObject(record) ? cellText(record[field]) : '';
      });
      return {cells: cells, sources: []};
    });
    return {ok: true, object: {title: clip(title, MAX_TITLE) || 'Live read', fields: fields, rows: rows}};
  }

  function readConnectionSide(ctx, side) {
    return Promise.resolve().then(function () {
      var connection = findConnection(ctx, side && side.connectionId);
      if (!connection) {
        return {ok: false, message: 'That connection is no longer in the connection library. Pick a saved object instead.'};
      }
      if (!ctx || typeof ctx.readConnector !== 'function') {
        var prepared = connectionPrompt(side, connection);
        if (typeof ctx.setPrompt === 'function') {
          ctx.setPrompt(prepared);
          return {ok: false, prepared: true, message: 'The read is written into the question field: this surface has no connector read yet, so send it and pick the saved object it makes. The older rows are not reused.'};
        }
        return {ok: false, message: 'This surface cannot re-read a connection. Open it from the workspace instead.'};
      }
      var capabilityId = capabilityOf(connection, side);
      return Promise.resolve(ctx.readConnector(capabilityId, {
        connectionId: side.connectionId,
        capabilityId: capabilityId,
        prompt: connectionPrompt(side, connection)
      })).then(function (result) {
        var source = result && result.source ? result.source : null;
        if (!source || typeof source.text !== 'string') {
          return {ok: false, message: 'The connector read returned no source text, so the older rows are not reused.'};
        }
        if (result.ok === false) {
          return {ok: false, message: 'The connector refused this read, so the older rows are not reused.'};
        }
        if (source.capabilityId !== capabilityId) {
          return {ok: false, message: 'The connector response identity does not match the bound source.'};
        }
        var receipt = source.readReceipt;
        if (isObject(receipt) && (receipt.complete === false
          || (Number.isFinite(receipt.shown) && Number.isFinite(receipt.total) && receipt.shown < receipt.total))) {
          return {ok: false, message: 'The connector read is incomplete; partial financial rows cannot be used for this tie.'};
        }
        var snapshotId = clip(source.id, MAX_KEY) || (typeof receipt === 'string' ? clip(receipt, MAX_KEY) : '');
        if (!snapshotId) return {ok: false, message: 'The connector read has no snapshot identity.'};
        var table = tableFromText(source.text, source.title || connection.name || side.label);
        if (!table.ok) return {ok: false, message: table.message, notes: result && result.notes ? result.notes : []};
        var readAt = isObject(receipt) ? (receipt.observedAt || receipt.at || '') : (typeof receipt === 'string' ? receipt : '');
        return {
          ok: true,
          object: table.object,
          read: {
            recordId: '',
            connectionId: side.connectionId,
            capabilityId: clip(source.capabilityId, MAX_FIELD) || capabilityId,
            revisionIndex: null,
            title: clip(source.title, MAX_TITLE) || side.label || 'Connection read',
            at: isoOr(readAt, isoNow()),
            readReceipt: snapshotId
          },
          notes: Array.isArray(result.notes) ? result.notes : []
        };
      }, function (error) {
        return {ok: false, message: 'The connector read failed: ' + (error && error.message ? error.message : String(error))};
      });
    });
  }

  // One read per side per open. A new open (a new token) re-reads, so reopening a
  // tie never compares the rows from an older read.
  function requestReads(ctx, tie, token, done) {
    ['a', 'b'].forEach(function (role) {
      var side = tie[role];
      if (!side || side.recordId || !side.connectionId) return;
      var key = liveKey(tie, role);
      var entry = LIVE[key];
      if (entry && entry.token === token) return;
      LIVE[key] = {token: token, loading: true, object: null, read: null, error: ''};
      readConnectionSide(ctx, side).then(function (outcome) {
        if (!LIVE[key] || LIVE[key].token !== token) return;
        LIVE[key] = {
          token: token,
          loading: false,
          object: outcome.ok ? outcome.object : null,
          read: outcome.ok ? outcome.read : null,
          error: outcome.ok ? '' : (outcome.message || 'The source could not be read.'),
          prepared: Boolean(outcome.prepared)
        };
        if (outcome.ok) {
          side.lastRead = {at: outcome.read.at, title: outcome.read.title, readReceipt: outcome.read.readReceipt || ''};
          if (!side.fields.key || !side.fields.amount) side.fields = guessFields(outcome.object);
          var host = ctx && ctx.record ? (isObject(ctx.record.interactions) ? ctx.record.interactions : null) : null;
          if (host && isObject(host.reconciliation)) {
            var saved = normalizeTie(host.reconciliation.tie);
            if (saved && saved.id === tie.id) {
              saved[role].lastRead = side.lastRead;
              saved[role].fields = side.fields;
              host.reconciliation = {version: VERSION, tie: saved};
              if (typeof ctx.persist === 'function') ctx.persist();
            }
          }
        }
        if (typeof done === 'function') done(role, outcome);
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Host hooks                                                          */
  /* ------------------------------------------------------------------ */

  function onEdit(ctx, change) {
    var tie = readTie(ctx);
    if (!tie || !change) return;
    var field = text(change.field);
    var bound = [tie.a, tie.b].some(function (side) {
      if (!side || side.recordId !== (ctx.record && ctx.record.id)) return false;
      return side.fields.key === field || side.fields.amount === field || side.fields.date === field;
    });
    if (!bound) return;
    var run = compareForCtx(ctx, tie);
    tie.receipt = receiptOf(run.result, tie);
    writeTie(ctx, tie);
    writeReceipt(ctx.rev, tie.receipt);
  }

  function onRevision(ctx) {
    var tie = readTie(ctx);
    if (!tie) return;
    var run = compareForCtx(ctx, tie);
    tie.receipt = receiptOf(run.result, tie);
    writeTie(ctx, tie);
    writeReceipt(ctx.rev, tie.receipt);
  }

  function scopeRequest(ctx, payload) {
    if (!isObject(payload)) return payload;
    var tie = readTie(ctx);
    if (!tie || Object.prototype.hasOwnProperty.call(payload, 'reconciliation')) return payload;
    var run = compareForCtx(ctx, tie);
    payload.reconciliation = {
      tieId: tie.id,
      settings: tie.settings,
      sides: [tie.a, tie.b].filter(Boolean).map(function (side) {
        return {
          label: side.label,
          recordId: side.recordId,
          revisionIndex: side.revisionIndex,
          connectionId: side.connectionId,
          fields: side.fields
        };
      }),
      receipt: run.result.summary ? {
        gap: run.result.summary.gap,
        unresolved: run.result.summary.unresolved,
        check: run.result.summary.check
      } : null
    };
    return payload;
  }

  function decorate(ctx, panel) {
    if (!panel || typeof document === 'undefined') return;
    var tie = readTie(ctx);
    var host = el('div', {class: 'recon-decorate'});
    var heading = el('h3', {class: 'recon-decorate-title', text: 'Two-measure tie'});
    host.append(heading);
    if (!tie || (!tie.a && !tie.b)) {
      host.append(el('p', {class: 'recon-note', text: 'Tie this result to another saved measure and keep the gap as an object.'}));
    } else {
      var run = compareForCtx(ctx, tie);
      var summary = run.result.summary;
      var pending = run.result.issues.filter(function (issue) {
        return issue.code === 'reading' || issue.code === 'needs_read' || issue.code === 'read_failed';
      });
      var line = el('p', {class: 'recon-note'});
      line.append(el('span', {text: tie.title + ': '}));
      if (pending.length) {
        line.append(el('strong', {text: 'not read in this view'}));
        line.append(el('span', {text: ' \u00b7 open the reconciliation to read both sides again'}));
      } else {
        line.append(el('strong', {text: 'gap ' + formatCents(summary.gap, tie.settings.currency)}));
        line.append(el('span', {
          text: ' \u00b7 ' + (summary.check ? 'lines add back to both totals' : 'coverage incomplete')
            + ' \u00b7 unresolved ' + formatCents(summary.unresolved, tie.settings.currency)
        }));
      }
      host.append(line);
    }
    var mountHost = el('div', {class: 'recon-decorate-surface', hidden: true});
    var toggle = el('button', {type: 'button', class: 'recon-button', 'aria-expanded': 'false', text: 'Open reconciliation'});
    toggle.addEventListener('click', function () {
      var open = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', open ? 'false' : 'true');
      toggle.textContent = open ? 'Open reconciliation' : 'Hide reconciliation';
      mountHost.hidden = open;
      if (open) return;
      render(ctx, mountHost);
      var focus = mountHost.querySelector('select, button, input');
      if (focus) focus.focus();
    });
    host.append(toggle, mountHost);
    panel.append(host);
  }

  /* ------------------------------------------------------------------ */
  /* Controls                                                            */
  /* ------------------------------------------------------------------ */

  function registry() {
    var api = global.CanvasInteractions;
    return api && typeof api.button === 'function' ? api : (api && typeof api.select === 'function' ? api : null);
  }

  function controlNode(control) {
    if (!control) return null;
    if (control.nodeType === 1) return control;
    var keys = ['el', 'element', 'node', 'root', 'control', 'wrapper', 'trigger'];
    for (var i = 0; i < keys.length; i += 1) {
      var value = control[keys[i]];
      if (value && value.nodeType === 1) return value;
    }
    return null;
  }

  function makeButton(label, onclick, attrs) {
    var api = registry();
    if (api && typeof api.button === 'function') {
      var control = api.button(label, onclick);
      var node = controlNode(control);
      if (node) {
        if (attrs) Object.keys(attrs).forEach(function (name) { node.setAttribute(name, attrs[name]); });
        if (!node.getAttribute('type')) node.setAttribute('type', 'button');
        return node;
      }
    }
    var button = el('button', {type: 'button', class: 'recon-button', text: label});
    if (attrs) Object.keys(attrs).forEach(function (name) { button.setAttribute(name, attrs[name]); });
    button.addEventListener('click', onclick);
    return button;
  }

  function makeSelect(spec) {
    var options = Array.isArray(spec.options) ? spec.options : [];
    var api = registry();
    if (api && typeof api.select === 'function') {
      var control = api.select(spec.label, options, spec.initial, spec.onchange);
      var node = controlNode(control);
      if (node) {
        if (spec.id) node.id = spec.id;
        node.setAttribute('aria-label', spec.label);
        return node;
      }
    }
    var wrap = el('div', {class: 'recon-field'});
    var id = 'recon-' + FEATURE_ID + '-' + (++uid);
    var label = el('label', {class: 'recon-field-label', for: id, text: spec.label});
    var select = el('select', {id: id, class: 'recon-select', 'aria-label': spec.label});
    options.forEach(function (option) {
      var item = el('option', {value: text(option.value), text: text(option.label)});
      if (text(option.value) === text(spec.initial)) item.selected = true;
      select.append(item);
    });
    select.addEventListener('change', function () { spec.onchange(select.value); });
    wrap.append(label, select);
    return wrap;
  }

  function makeField(label, input) {
    var wrap = el('div', {class: 'recon-field'});
    var id = input.id || ('recon-input-' + (++uid));
    input.id = id;
    var labelNode = el('label', {class: 'recon-field-label', for: id, text: label});
    wrap.append(labelNode, input);
    return wrap;
  }

  function makeTextInput(value, opts) {
    var options = opts || {};
    var input = el('input', {
      type: options.type || 'text',
      class: 'recon-input',
      value: text(value),
      inputmode: options.inputmode || null,
      placeholder: options.placeholder || null,
      autocomplete: 'off'
    });
    if (options.label) input.setAttribute('aria-label', options.label);
    if (input.value === '' && options.type !== 'date') input.value = '';
    return input;
  }

  /* ------------------------------------------------------------------ */
  /* Rendering                                                           */
  /* ------------------------------------------------------------------ */

  function fieldOptions(object, selected) {
    var fields = fieldsOf(object);
    var options = [{value: '', label: fields.length ? 'Choose a field' : 'No fields in this object'}];
    fields.forEach(function (field) { options.push({value: field, label: field}); });
    if (selected && fields.indexOf(selected) < 0) {
      options.push({value: selected, label: selected + ' (missing)'});
    }
    return options;
  }

  function statusLabel(status) {
    return STATUS[status] ? STATUS[status].label : status;
  }

  function formatDate(date) {
    return date || '\u2014';
  }

  function buildSideBlock(ctx, tie, role, rerender) {
    var side = tie[role];
    var block = el('fieldset', {class: 'recon-side recon-side-' + role});
    block.append(el('legend', {class: 'recon-legend', text: role === 'a' ? 'Side A' : 'Side B'}));
    var candidates = candidatesFrom(ctx);
    var options = [{value: '', label: candidates.length ? 'Choose a saved object' : 'No saved objects yet'}];
    candidates.forEach(function (entry) {
      options.push({value: entry.value, label: entry.label + ' \u2014 ' + entry.detail});
    });
    var sourceValue = side ? (side.recordId ? 'record:' + side.recordId : side.connectionId ? 'connection:' + side.connectionId : '') : '';
    if (sourceValue && !options.some(function (option) { return option.value === sourceValue; })) {
      options.push({value: sourceValue, label: (side.objectTitle || 'Saved object') + ' (not available)'});
    }
    block.append(makeSelect({
      label: 'Saved object or measure',
      options: options,
      initial: sourceValue,
      onchange: function (value) {
        var next = normalizeTie(JSON.parse(JSON.stringify(tie)));
        var record = value.indexOf('record:') === 0 ? findRecord(ctx.records, value.slice(7)) : null;
        var revision = record ? revisionOf(record, null) : null;
        var connectionId = value.indexOf('connection:') === 0 ? value.slice(11) : '';
        var catalogued = connectionId ? candidatesFrom(ctx).filter(function (entry) { return entry.connectionId === connectionId; })[0] : null;
        next[role] = value
          ? {
            role: role,
            label: record ? recordTitle(record) : (catalogued ? catalogued.label : value),
            recordId: record ? record.id : '',
            connectionId: connectionId,
            capabilityId: catalogued ? (catalogued.capabilityId || connectionId) : '',
            revisionIndex: null,
            objectTitle: record ? recordTitle(record) : (catalogued ? catalogued.label : value),
            fields: revision && revision.object ? guessFields(revision.object) : {key: '', amount: '', date: ''}
          }
          : null;
        tie = next;
        writeTie(ctx, tie);
        rerender();
      }
    }));

    var record = side && side.recordId ? findRecord(ctx.records, side.recordId) : null;
    if (record) {
      var revisionOptions = [{value: 'latest', label: 'Latest read'}];
      record.revisions.forEach(function (item, index) {
        revisionOptions.push({value: String(index), label: 'Revision ' + (index + 1) + (index === record.revisions.length - 1 ? ' (latest)' : '')});
      });
      block.append(makeSelect({
        label: 'Read this revision',
        options: revisionOptions,
        initial: Number.isInteger(side.revisionIndex) ? String(side.revisionIndex) : 'latest',
        onchange: function (value) {
          var next = normalizeTie(JSON.parse(JSON.stringify(tie)));
          next[role].revisionIndex = value === 'latest' ? null : Number(value);
          tie = next;
          writeTie(ctx, tie);
          rerender();
        }
      }));
    }

    var revision = record ? revisionOf(record, side.revisionIndex) : null;
    var live = side && side.connectionId ? LIVE[liveKey(tie, role)] : null;
    var object = revision && revision.object ? revision.object : (live && live.object ? live.object : null);
    var fields = object ? fieldsOf(object) : [];
    var fieldHost = el('div', {class: 'recon-fields'});
    block.append(fieldHost);

    if (!record && side && side.connectionId) {
      var connection = findConnection(ctx, side.connectionId);
      var readButton = makeButton(live && live.object ? 'Read this source again' : 'Read this source', function () {
        LIVE[liveKey(tie, role)] = null;
        rerender(null, {reread: role});
      }, {class: 'recon-button recon-button-quiet'});
      readButton.setAttribute('data-recon-key', 'read-' + role);
      if (!connection) {
        fieldHost.append(el('p', {class: 'recon-note recon-warn', text: 'That connection is no longer in the connection library. Pick a saved object instead.'}));
        return block;
      }
      if (live && live.loading) {
        fieldHost.append(el('p', {class: 'recon-note', role: 'status', text: 'Reading \u201c' + connection.name + '\u201d now. The rows from an older read are not used.'}));
        fieldHost.append(readButton);
        return block;
      }
      if (live && live.error) {
        fieldHost.append(el('p', {class: 'recon-note recon-warn', role: 'status', text: live.error}));
        fieldHost.append(readButton);
        fieldHost.append(el('p', {class: 'recon-note', text: 'The tie stays unresolved until this source can be read. Pick a saved object instead if the connection is gone.'}));
        return block;
      }
      if (!live || !live.object) {
        fieldHost.append(el('p', {class: 'recon-note', text: 'Rows come from the connection library, and this open has not read it yet.'}));
        fieldHost.append(readButton);
        return block;
      }
      var readNote = el('p', {class: 'recon-note recon-connection-state', role: 'status'});
      readNote.textContent = 'Live read \u00b7 ' + (live.read.title || connection.name)
        + (live.read.at ? ' \u00b7 ' + new Date(live.read.at).toLocaleString() : '')
        + (live.read.readReceipt ? ' \u00b7 receipt ' + live.read.readReceipt : '')
        + ' \u00b7 ' + rowsOf(object).length + ' rows';
      fieldHost.append(readNote, readButton);
    } else if (!object) {
      fieldHost.append(el('p', {class: 'recon-note', text: 'Choose a saved object to review its key, amount and date fields.'}));
      return block;
    }

    var fieldSpecs = [
      {key: 'key', label: 'Key field', hint: 'Reviewed join key'},
      {key: 'amount', label: 'Amount field', hint: 'Money to tie'},
      {key: 'date', label: 'Date field (for the period)', hint: 'Optional'}
    ];
    fieldSpecs.forEach(function (spec) {
      var current = side.fields ? side.fields[spec.key] : '';
      var opts = spec.key === 'date'
        ? [{value: '', label: fields.length ? 'No date field' : 'No fields in this object'}].concat(fields.map(function (field) {
          return {value: field, label: field};
        }))
        : fieldOptions(object, current);
      if (spec.key === 'date' && current && fields.indexOf(current) < 0) {
        opts.push({value: current, label: current + ' (missing)'});
      }
      fieldHost.append(makeSelect({
        label: spec.label,
        options: opts,
        initial: current || '',
        onchange: function (value) {
          var next = normalizeTie(JSON.parse(JSON.stringify(tie)));
          next[role].fields[spec.key] = value;
          tie = next;
          writeTie(ctx, tie);
          rerender();
        }
      }));
    });
    var fieldNote = el('p', {class: 'recon-note'});
    fieldNote.textContent = fields.length + ' fields \u00b7 ' + rowsOf(object).length + ' rows';
    fieldHost.append(fieldNote);
    return block;
  }

  function renderSummary(result, tie) {
    var summary = result.summary;
    var currency = tie.settings.currency;
    var wrap = el('div', {class: 'recon-summary'});
    var list = el('dl', {class: 'recon-metrics'});
    function metric(label, value, cls) {
      list.append(el('div', {class: 'recon-metric' + (cls ? ' ' + cls : '')},
        el('dt', {text: label}),
        el('dd', {text: value})));
    }
    metric('Side A', formatCents(summary.aTotal, currency));
    metric('Side B', formatCents(summary.bTotal, currency));
    metric('Gap', result.comparable === false ? 'not reported' : formatCents(summary.gap, currency), 'recon-metric-gap');
    metric('Matched', formatCents(summary.matched, currency));
    metric('Timing', formatCents(summary.timing, currency));
    metric('Amount differences', formatCents(summary.amount, currency));
    metric('Ambiguous', formatCents(summary.ambiguous, currency));
    metric('Missing from B', formatCents(summary.unmatchedA, currency));
    metric('Missing from A', formatCents(summary.unmatchedB, currency));
    metric('Unresolved', formatCents(summary.unresolved, currency), 'recon-metric-unresolved');
    wrap.append(list);

    var coverage = el('p', {class: 'recon-coverage'});
    if (result.comparable === false) {
      coverage.append(el('span', {text: 'No gap is reported: the two sides show different currencies, and this surface does not convert. '}));
      coverage.append(el('span', {text: 'Unresolved ' + formatCents(summary.unresolved, currency) + '.'}));
      wrap.append(coverage);
      var sideTotals = el('p', {class: 'recon-coverage'});
      sideTotals.append(el('span', {text: 'Side A ' + formatCents(summary.aTotal, currency)
        + ' and side B ' + formatCents(summary.bTotal, currency) + ' are listed per side.'}));
      wrap.append(sideTotals);
    } else {
      coverage.append(el('span', {text: formatCents(summary.aTotal, currency) + ' \u2212 ' + formatCents(summary.bTotal, currency)
        + ' = ' + formatCents(summary.gap, currency) + ' gap: '}));
    var parts = [];
    if (summary.matched) parts.push('matched ' + formatCents(summary.matched, currency));
    if (summary.timing) parts.push('timing ' + formatCents(summary.timing, currency));
    if (summary.amount) parts.push('amount differences ' + formatCents(summary.amount, currency));
    if (summary.ambiguous) parts.push('ambiguous ' + formatCents(summary.ambiguous, currency));
    if (summary.unmatchedA) parts.push('missing from B ' + formatCents(summary.unmatchedA, currency));
    if (summary.unmatchedB) parts.push('missing from A ' + formatCents(summary.unmatchedB, currency));
    if (summary.missingKey) parts.push('without a key ' + formatCents(summary.missingKey, currency));
    if (summary.accepted) parts.push('accepted by review ' + formatCents(summary.accepted, currency));
    coverage.append(el('span', {text: parts.join(' \u00b7 ') || 'no lines in period'}));
    wrap.append(coverage);
    }

    var totals = el('p', {class: 'recon-coverage'});
    totals.append(el('strong', {text: summary.check ? 'Coverage check passed. ' : 'Coverage check failed. '}));
    totals.append(el('span', {text: summary.check
      ? 'Every in-period line is in exactly one group, so the groups add back to both side totals.'
      : 'The groups do not add back to the side totals; the comparison is marked incomplete.'}));
    wrap.append(totals);

    if (summary.unread.a + summary.unread.b) {
      wrap.append(el('p', {
        class: 'recon-note recon-warn',
        text: (summary.unread.a + summary.unread.b) + ' line' + (summary.unread.a + summary.unread.b === 1 ? '' : 's')
          + ' could not be read as an amount and are not in these totals ('
          + summary.unread.a + ' on side A, ' + summary.unread.b + ' on side B). They stay listed below.'
      }));
    }
    if (summary.outOfScopeA || summary.outOfScopeB) {
      wrap.append(el('p', {
        class: 'recon-note',
        text: 'Outside the reviewed period: ' + formatCents(summary.outOfScopeA, currency) + ' on side A and '
          + formatCents(summary.outOfScopeB, currency) + ' on side B. Widen the period to bring them in.'
      }));
    }
    wrap.append(el('p', {class: 'recon-note', text: summary.line}));
    return wrap;
  }

  function lineRow(line, currency) {
    return el('tr', {},
      el('td', {text: line.date ? formatDate(line.date) : (line.dateIssue ? line.dateIssue : 'no date')}),
      el('td', {class: 'recon-num', text: line.cents === null ? (line.amountText || '(blank)') : formatCents(line.cents, currency)}),
      el('td', {class: 'recon-detail', text: line.cents === null ? line.amountIssue : (line.inPeriod ? '' : 'outside period')})
    );
  }

  function renderGroupDetails(group, currency) {
    var details = el('details', {class: 'recon-lines'});
    var count = group.a.length + group.b.length;
    details.append(el('summary', {text: count + ' line' + (count === 1 ? '' : 's')}));
    ['a', 'b'].forEach(function (role) {
      var lines = group[role];
      if (!lines.length) return;
      var heading = el('h4', {class: 'recon-lines-heading', text: (role === 'a' ? 'Side A' : 'Side B') + ' \u00b7 ' + lines.length + ' line' + (lines.length === 1 ? '' : 's')});
      details.append(heading);
      var table = el('table', {class: 'recon-lines-table'});
      table.append(el('thead', {}, el('tr', {},
        el('th', {scope: 'col', text: 'Date'}),
        el('th', {scope: 'col', class: 'recon-num', text: 'Amount'}),
        el('th', {scope: 'col', text: 'Note'})
      )));
      var body = el('tbody');
      lines.slice(0, MAX_LINES_RENDERED).forEach(function (line) {
        body.append(lineRow(line, currency));
      });
      table.append(body);
      details.append(table);
      if (lines.length > MAX_LINES_RENDERED) {
        details.append(el('p', {class: 'recon-note', text: (lines.length - MAX_LINES_RENDERED) + ' more lines not shown.'}));
      }
    });
    return details;
  }

  function renderResultsHost(ctx, tie, result, rerender) {
    var host = el('div', {class: 'recon-results', role: 'region', 'aria-label': 'Comparison result'});
    if (result.issues.length) {
      var list = el('ul', {class: 'recon-issues'});
      result.issues.forEach(function (issue) {
        list.append(el('li', {text: issue.message}));
      });
      host.append(list);
    }
    if (result.status !== 'ready' && result.status !== 'currency' && result.status !== 'incomplete') {
      host.append(el('p', {class: 'recon-empty', text: 'The tie cannot run yet. Every issue above has to be settled first; amounts are not guessed.'}));
      return host;
    }
    host.append(renderSummary(result, tie));
    if (!result.groups.length) {
      host.append(el('p', {class: 'recon-empty', text: 'No lines were read for these two measures.'}));
      return host;
    }
    var table = el('table', {class: 'recon-table'});
    table.append(el('thead', {}, el('tr', {},
      el('th', {scope: 'col', text: 'Status'}),
      el('th', {scope: 'col', text: 'Key'}),
      el('th', {scope: 'col', class: 'recon-num', text: 'Side A'}),
      el('th', {scope: 'col', class: 'recon-num', text: 'Side B'}),
      el('th', {scope: 'col', class: 'recon-num', text: 'Difference'}),
      el('th', {scope: 'col', text: 'Review'})
    )));
    var body = el('tbody');
    result.groups.slice(0, MAX_GROUPS_RENDERED).forEach(function (group) {
      var row = el('tr', {class: 'recon-row recon-status-' + group.status});
      var statusCell = el('td', {});
      statusCell.append(el('span', {class: 'recon-status', text: statusLabel(group.status)}));
      if (group.review && group.review.action === 'accept') {
        statusCell.append(el('span', {class: 'recon-review-flag', text: 'Accepted'}));
      }
      row.append(statusCell);
      var keyCell = el('td', {class: 'recon-key'});
      keyCell.append(el('span', {text: group.key || '(blank key)'}));
      if (group.aliasKey) keyCell.append(el('span', {class: 'recon-alias', text: ' \u2194 ' + group.aliasKey}));
      if (group.a.length + group.b.length > 1) {
        keyCell.append(el('span', {class: 'recon-count', text: ' \u00b7 ' + (group.a.length + group.b.length) + ' lines'}));
      }
      row.append(keyCell);
      row.append(el('td', {class: 'recon-num', text: group.a.length ? formatCents(group.aIn, tie.settings.currency) : '\u2014'}));
      row.append(el('td', {class: 'recon-num', text: group.b.length ? formatCents(group.bIn, tie.settings.currency) : '\u2014'}));
      row.append(el('td', {class: 'recon-num', text: formatCents(group.delta, tie.settings.currency)}));
      var reviewCell = el('td', {});
      if (group.status !== 'matched' && group.status !== 'out_of_scope') {
        var reviewButton = makeButton('Decide\u2026', function () {
          openDecision(ctx, tie, group, rerender);
        }, {class: 'recon-button recon-button-quiet', 'aria-label': 'Decide about ' + (group.key || 'the line without a key')});
        reviewCell.append(reviewButton);
      }
      if (group.review && group.review.note) {
        reviewCell.append(el('p', {class: 'recon-note', text: group.review.note}));
      }
      row.append(reviewCell);
      body.append(row);
      if (group.a.length + group.b.length > 1 || group.issues.length) {
        var detailRow = el('tr', {class: 'recon-detail-row'});
        var detailCell = el('td', {colspan: '6'});
        detailCell.append(renderGroupDetails(group, tie.settings.currency));
        if (group.issues.length) {
          var notes = el('ul', {class: 'recon-group-issues'});
          group.issues.forEach(function (issue) { notes.append(el('li', {text: issue.message})); });
          detailCell.append(notes);
        }
        detailRow.append(detailCell);
        body.append(detailRow);
      }
    });
    table.append(body);
    host.append(table);
    if (result.groups.length > MAX_GROUPS_RENDERED) {
      host.append(el('p', {class: 'recon-note', text: 'Showing the first ' + MAX_GROUPS_RENDERED + ' of ' + result.groups.length + ' groups.'}));
    }
    return host;
  }

  /* ------------------------------------------------------------------ */
  /* Decision dialog                                                     */
  /* ------------------------------------------------------------------ */

  function openDecision(ctx, tie, group, rerender) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    var currency = tie.settings.currency;
    var dialog = el('dialog', {class: 'recon-dialog', 'aria-labelledby': 'recon-dialog-title'});
    var form = el('form', {method: 'dialog', class: 'recon-dialog-form'});
    var heading = el('h3', {id: 'recon-dialog-title', text: 'Decide \u201c' + (group.key || 'line without a key') + '\u201d'});
    form.append(heading);
    form.append(el('p', {class: 'recon-dialog-lede', text:
      statusLabel(group.status) + ' \u00b7 side A ' + formatCents(group.aIn, currency)
      + ' \u00b7 side B ' + formatCents(group.bIn, currency)
      + ' \u00b7 difference ' + formatCents(group.delta, currency)}));
    form.append(renderGroupDetails(group, currency));

    var fieldset = el('fieldset', {class: 'recon-choice'});
    fieldset.append(el('legend', {text: 'Review decision'}));
    var options = [
      {value: 'accept', label: 'Accept this difference as explained'},
      {value: 'unresolved', label: 'Keep it unresolved'}
    ];
    var current = group.review && group.review.action === 'accept' ? 'accept' : 'unresolved';
    options.forEach(function (option) {
      var id = 'recon-decision-' + (++uid);
      var input = el('input', {type: 'radio', name: 'recon-decision', id: id, value: option.value});
      if (option.value === current) input.checked = true;
      fieldset.append(el('div', {class: 'recon-choice-row'}, input, el('label', {for: id, text: option.label})));
    });
    form.append(fieldset);

    var noteId = 'recon-note-' + (++uid);
    var note = el('input', {type: 'text', id: noteId, class: 'recon-input', value: group.review ? group.review.note : '', maxlength: String(MAX_NOTE), autocomplete: 'off', placeholder: 'Why (optional)'});
    form.append(el('div', {class: 'recon-field'}, el('label', {class: 'recon-field-label', for: noteId, text: 'Note'}), note));

    var pinned = [];
    if (group.status === 'ambiguous' || group.status === 'amount_mismatch') {
      var pairSet = el('fieldset', {class: 'recon-pairs'});
      pairSet.append(el('legend', {text: 'Pin a pairing'}));
      pairSet.append(el('p', {class: 'recon-note', text: 'Pair one line from each side; the rest still compare by amount.'}));
      var aLines = group.a.filter(function (line) { return line.cents !== null; });
      var bLines = group.b.filter(function (line) { return line.cents !== null; });
      var aSelect = el('select', {class: 'recon-select', 'aria-label': 'Side A line'});
      var bSelect = el('select', {class: 'recon-select', 'aria-label': 'Side B line'});
      aLines.forEach(function (line) {
        aSelect.append(el('option', {value: String(line.row), text: 'Row ' + (line.row + 1) + ' \u00b7 ' + formatCents(line.cents, currency)}));
      });
      bLines.forEach(function (line) {
        bSelect.append(el('option', {value: String(line.row), text: 'Row ' + (line.row + 1) + ' \u00b7 ' + formatCents(line.cents, currency)}));
      });
      var chips = el('ul', {class: 'recon-chips'});
      var addPair = makeButton('Pin this pair', function (event) {
        if (event && event.preventDefault) event.preventDefault();
        var aRow = Number(aSelect.value);
        var bRow = Number(bSelect.value);
        if (!Number.isInteger(aRow) || !Number.isInteger(bRow)) return;
        var already = pinned.some(function (pair) { return pair.a === aRow && pair.b === bRow; });
        if (!already && pinned.length < MAX_PAIRS) {
          pinned.push({a: aRow, b: bRow});
          chips.append(el('li', {text: 'Row ' + (aRow + 1) + ' \u2194 row ' + (bRow + 1)}));
        }
      }, {class: 'recon-button recon-button-quiet'});
      pairSet.append(el('div', {class: 'recon-pair-row'}, aSelect, bSelect, addPair), chips);
      form.append(pairSet);
    }

    var actions = el('div', {class: 'recon-dialog-actions'});
    var save = makeButton('Save decision', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      var chosen = 'unresolved';
      var radios = form.querySelectorAll('input[name="recon-decision"]');
      Array.prototype.forEach.call(radios, function (radio) { if (radio.checked) chosen = radio.value; });
      var next = withDecision(tie, group, {action: chosen, note: note.value, pairs: pinned});
      writeTie(ctx, next);
      close();
      rerender(next);
    }, {class: 'recon-button recon-button-primary'});
    var cancel = makeButton('Cancel', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      close();
    }, {class: 'recon-button recon-button-quiet'});
    var clear = makeButton('Clear decision', function (event) {
      if (event && event.preventDefault) event.preventDefault();
      var next = clearDecision(tie, group.key);
      writeTie(ctx, next);
      close();
      rerender(next);
    }, {class: 'recon-button recon-button-quiet'});
    actions.append(save, cancel, clear);
    form.append(actions);
    dialog.append(form);

    function close() {
      if (typeof dialog.close === 'function') dialog.close();
      if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
    }
    dialog.addEventListener('close', function () {
      if (dialog.parentNode) dialog.parentNode.removeChild(dialog);
    });

    (document.body || document.documentElement).append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    save.focus();
  }

  /* ------------------------------------------------------------------ */
  /* Mount                                                               */
  /* ------------------------------------------------------------------ */

  function render(ctx, container) {
    if (!container || typeof document === 'undefined') return null;
    var focusKey = null;
    var active = document.activeElement;
    if (active && container.contains && container.contains(active)) {
      focusKey = active.getAttribute('data-recon-key') || active.id || null;
    }
    container.replaceChildren();
    container.classList.add('recon');

    if (!ctx || !isObject(ctx.record)) {
      container.append(el('p', {class: 'recon-empty', text: 'Open a saved result first; a tie belongs to one object.'}));
      return container;
    }

    var tie = ensureTie(ctx);
    if (!tie) {
      container.append(el('p', {class: 'recon-empty', text: 'Open a saved result first; a tie belongs to one object.'}));
      return container;
    }
    var state = container.__reconState || (container.__reconState = {notice: '', token: 0});
    state.token = ++READ_TOKEN;

    function mount(currentTie) {
      if (currentTie) tie = currentTie;
      var run = compareForCtx(ctx, tie);
      if (run.result.status === 'ready' || run.result.status === 'currency' || run.result.status === 'incomplete') {
        tie.receipt = receiptOf(run.result, tie);
        if (ctx.rev) writeReceipt(ctx.rev, tie.receipt);
        if (typeof ctx.persist === 'function') ctx.persist();
      }

      container.replaceChildren();
      var head = el('div', {class: 'recon-head'});
      var titleId = 'recon-title-' + (++uid);
      head.append(el('h3', {class: 'recon-title', id: titleId, text: FEATURE_TITLE}));
      head.append(el('p', {class: 'recon-lede', text:
        'Pick two saved measures, review the key, period, currency and grain, then keep the tie. '
        + 'It re-runs against the latest permitted read each time it opens.'}));
      container.append(head);

      var sources = el('div', {class: 'recon-sources'});
      var rerender = function (nextTie, options) {
        var opts = options || {};
        if (nextTie) tie = nextTie;
        if (opts.reread) {
          LIVE[liveKey(tie, opts.reread)] = null;
          state.token = ++READ_TOKEN;
        }
        mount();
      };
      sources.append(buildSideBlock(ctx, tie, 'a', rerender));
      sources.append(buildSideBlock(ctx, tie, 'b', rerender));
      container.append(sources);

      var settings = el('fieldset', {class: 'recon-settings'});
      settings.append(el('legend', {class: 'recon-legend', text: 'Review the comparison'}));
      var currencyInput = makeTextInput(tie.settings.currency, {label: 'Currency code', placeholder: 'USD'});
      currencyInput.setAttribute('maxlength', '3');
      currencyInput.setAttribute('data-recon-key', 'currency');
      currencyInput.addEventListener('change', function () {
        tie.settings.currency = normalizeCurrency(currencyInput.value);
        currencyInput.value = tie.settings.currency;
        writeTie(ctx, tie);
        mount();
      });
      settings.append(makeField('Currency', currencyInput));
      var startInput = makeTextInput(tie.settings.period.start, {type: 'date', label: 'Period start'});
      startInput.setAttribute('data-recon-key', 'period-start');
      startInput.addEventListener('change', function () {
        tie.settings.period.start = parseDate(startInput.value) || '';
        writeTie(ctx, tie);
        mount();
      });
      settings.append(makeField('Period start', startInput));
      var endInput = makeTextInput(tie.settings.period.end, {type: 'date', label: 'Period end'});
      endInput.setAttribute('data-recon-key', 'period-end');
      endInput.addEventListener('change', function () {
        tie.settings.period.end = parseDate(endInput.value) || '';
        writeTie(ctx, tie);
        mount();
      });
      settings.append(makeField('Period end', endInput));
      var grainSelect = makeSelect({
        label: 'Grain',
        options: [
          {value: 'row', label: 'One line per row (keeps duplicates)'},
          {value: 'key', label: 'Sum each key (states the line count)'}
        ],
        initial: tie.settings.grain,
        onchange: function (value) {
          tie.settings.grain = value === 'key' ? 'key' : 'row';
          writeTie(ctx, tie);
          mount();
        }
      });
      if (grainSelect.getAttribute) grainSelect.setAttribute('data-recon-key', 'grain');
      settings.append(grainSelect);
      container.append(settings);

      var actions = el('div', {class: 'recon-actions'});
      var runButton = makeButton('Run the tie again', function () {
        mount();
      }, {class: 'recon-button'});
      runButton.setAttribute('data-recon-key', 'run');
      var refreshButton = makeButton('Refresh both reads', function () {
        state.token = ++READ_TOKEN;
        LIVE[liveKey(tie, 'a')] = null;
        LIVE[liveKey(tie, 'b')] = null;
        state.notice = 'Re-reading both sides now. Saved objects use their latest revision; a connection is read again.';
        mount();
      }, {class: 'recon-button recon-button-quiet'});
      refreshButton.setAttribute('data-recon-key', 'refresh');
      var saveButton = makeButton('Save this tie', function () {
        writeTie(ctx, tie);
        state.notice = 'Saved. Reopening this object re-runs the tie against the latest permitted reads.';
        mount();
      }, {class: 'recon-button recon-button-primary'});
      saveButton.setAttribute('data-recon-key', 'save');
      actions.append(runButton, refreshButton, saveButton);
      container.append(actions);

      if (state.notice) {
        var notice = el('p', {class: 'recon-notice', role: 'status', text: state.notice});
        container.append(notice);
        state.notice = '';
      }
      if (tie.receipt && tie.receipt.at) {
        container.append(el('p', {class: 'recon-receipt', text:
          'Last run ' + new Date(tie.receipt.at).toLocaleString()
          + ' \u00b7 coverage ' + (tie.receipt.check ? 'checked' : 'incomplete')
          + (tie.receipt.comparable === false ? ' \u00b7 gap not reported (currency differs)' : ' \u00b7 gap ' + formatCents(tie.receipt.cents.gap, tie.settings.currency))}));
      }
      container.append(renderResultsHost(ctx, tie, run.result, rerender));

      if (focusKey) {
        var restored = container.querySelector('[data-recon-key="' + focusKey + '"]');
        if (restored && typeof restored.focus === 'function') restored.focus();
      }

      requestReads(ctx, tie, state.token, function () { mount(); });
    }

    mount(tie);
    return container;
  }

  function available(ctx) {
    if (!ctx || !isObject(ctx.record)) return false;
    return candidatesFrom(ctx).length >= 2;
  }

  /* ------------------------------------------------------------------ */
  /* Registration                                                        */
  /* ------------------------------------------------------------------ */

  var feature = {
    id: FEATURE_ID,
    title: FEATURE_TITLE,
    available: available,
    render: render,
    onEdit: onEdit,
    onRevision: onRevision,
    decorate: decorate,
    scopeRequest: scopeRequest
  };

  var api = {
    version: VERSION,
    id: FEATURE_ID,
    title: FEATURE_TITLE,
    feature: feature,
    STATUS: STATUS,
    UNRESOLVED: UNRESOLVED,
    parseMoney: parseMoney,
    parseDate: parseDate,
    inWindow: inWindow,
    formatCents: formatCents,
    symbolFor: symbolFor,
    normalizeSettings: normalizeSettings,
    normalizeTie: normalizeTie,
    normalizeDecisions: normalizeDecisions,
    emptyTie: emptyTie,
    guessFields: guessFields,
    candidatesFrom: candidatesFrom,
    fieldsOf: fieldsOf,
    rowsOf: rowsOf,
    revisionOf: revisionOf,
    recordTitle: recordTitle,
    ensureTie: ensureTie,
    readTie: readTie,
    writeTie: writeTie,
    readReceipt: readReceipt,
    writeReceipt: writeReceipt,
    receiptOf: receiptOf,
    compare: compare,
    compareForCtx: compareForCtx,
    sumOf: function (result) { return result && result.summary ? result.summary : emptySummary(); },
    withDecision: withDecision,
    clearDecision: clearDecision,
    readConnectionSide: readConnectionSide,
    tableFromText: tableFromText,
    requestReads: requestReads,
    connectionPrompt: connectionPrompt,
    liveKey: liveKey,
    resetLive: function () {
      Object.keys(LIVE).forEach(function (key) { delete LIVE[key]; });
      READ_TOKEN += 1;
    },
    foldKey: foldKey,
    render: render,
    decorate: decorate,
    available: available,
    onEdit: onEdit,
    onRevision: onRevision,
    scopeRequest: scopeRequest
  };

  var registered = false;
  function register() {
    var host = global.CanvasInteractions;
    if (registered || !host || typeof host.register !== 'function') return false;
    host.register(feature);
    registered = true;
    return true;
  }

  global.CanvasReconciliation = api;
  if (typeof module === 'object' && module.exports) module.exports = api;

  if (!register() && typeof global.addEventListener === 'function') {
    global.addEventListener('canvas-interactions-ready', register);
    global.addEventListener('load', register, {once: true});
  }
})(typeof window !== 'undefined' ? window : globalThis);