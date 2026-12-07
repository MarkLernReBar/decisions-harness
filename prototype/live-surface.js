/* Live surface — the temporary in-flight panel for one canvas run.
 *
 * It shows only what the run has actually produced: phase messages, source
 * records as they arrive, and an optional preview of rows. It estimates no
 * progress and keeps nothing after the panel closes. Motion is allowed only as
 * a one-shot response to an event the run reported (docs/adr/0008): never a
 * loop, never a timer, and a short fade instead of movement under reduced motion.
 *
 *   var surface = window.LiveSurface.start({
 *     onSteer: function (instruction) { ... }   // abort, then start the revised run
 *   });
 *   surface.status('Searching saved connectors…');
 *   surface.source({ id: 's1', title: 'Inbound leads', text: '…' });
 *   surface.preview({ type: 'work-preview', title: 'Exceptions',
 *                     fields: ['Account'], rows: [{ cells: ['Acme'], sources: ['s1'] }],
 *                     processed: 137, total: 400 });   // rows are a bounded prefix
 *   surface.finish();   // or surface.cancel()
 *
 * The ledger. A plan preview that names its waiting records turns the preview
 * into one row per record from the start (relational-work.mjs):
 *   {stage: 'plan', slots: [{index, key, cells}], decisionFields: {record, outcome}}
 *   {stage: 'deciding', deciding: {index, key}}       that record's row is marked
 *   {stage: 'rows', rows: [{cells, sources, index, key}], tally: [{outcome, count}]}
 *   surface.amend({type: 'amendment', order: [{index, id}]})   waiting rows move
 *   surface.stop()      the person stopped the run: the decided rows stay, the rest
 *                       read "Not reached", and the panel stays until dismissed
 * A decided row is the same node the reader saw waiting, keyed by the record's
 * index. The tally is the server's count over the whole run, never a sum of the
 * bounded prefix on screen.
 *
 * Every supplied value is inserted as text, never as HTML. A source id is an
 * opaque key on a data attribute, so a retrieved snapshot keeps its identity in
 * saved work. `kind` is optional and drawn as a small label when supplied; the
 * surface never guesses whether a record is a memory, a file or a fetch.
 *
 * The panel draws into #canvas-progress when the page provides it and into the
 * body otherwise. One panel exists at a time: start() closes any previous one.
 */
(function (root) {
  'use strict';

  var EXCERPT = 600;        // characters visible before "Show all"
  var TEXT_LIMIT = 20000;   // characters kept from one source, so a huge record cannot stall a page
  var STATUS_LIMIT = 2000;
  var TITLE_LIMIT = 200;
  var FIELD_LIMIT = 24;
  var ROW_LIMIT = 40;
  var CELL_LIMIT = 500;
  var STEER_LIMIT = 2000;
  var PHASE_LIMIT = 8;
  var SNIPPET = 120;
  var KIND_LIMIT = 24;
  var ID_LIMIT = 128;

  var sequence = 0;
  var current = null;

  // Motion curves (emil-design-eng): a strong ease-out for arrivals, ease-in-out for moves.
  var EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
  var EASE_MOVE = 'cubic-bezier(0.77, 0, 0.175, 1)';
  var FADE_MS = 150;

  function isIndex(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 && Math.floor(value) === value;
  }

  // 'full' where the page can animate, 'fade' under reduced motion, 'none' without a
  // layout engine (the node test document has neither matchMedia nor element.animate).
  function motionFor(doc) {
    var view = doc && doc.defaultView ? doc.defaultView : root;
    if (!view || typeof view.matchMedia !== 'function') return 'none';
    return view.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'fade' : 'full';
  }

  // One-shot Web Animation. Nothing here repeats, and nothing waits on a timer.
  function play(node, keyframes, timing) {
    if (!node || typeof node.animate !== 'function') return null;
    return node.animate(keyframes, timing);
  }

  function element(doc, tag, className) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  // Trimmed text for labels and cells; a non-string is empty rather than "[object Object]".
  function text(value, limit) {
    if (typeof value !== 'string') return '';
    var trimmed = value.trim();
    return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
  }

  // One-line preview of a record: whitespace collapsed, never used for the body.
  function flat(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  }

  function cell(value) {
    if (typeof value === 'string') return text(value, CELL_LIMIT);
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return '';
  }

  function excerpt(value) {
    return value.length > EXCERPT ? value.slice(0, EXCERPT) + '…' : value;
  }

  function count(count, one, many) {
    return count + ' ' + (count === 1 ? one : many);
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function start(options) {
    options = options || {};
    var doc = options.document || (root && root.document);
    if (!doc || typeof doc.createElement !== 'function') throw new Error('LiveSurface needs a document to draw in.');

    var onSteer = typeof options.onSteer === 'function' ? options.onSteer : null;
    var onDismiss = typeof options.onDismiss === 'function' ? options.onDismiss : null;
    var mount = options.mount || null;
    if (!mount && typeof doc.getElementById === 'function') mount = doc.getElementById('canvas-progress');
    if (!mount || typeof mount.appendChild !== 'function') mount = doc.body || null;
    if (!mount) throw new Error('LiveSurface needs a page body or a #canvas-progress mount.');

    if (current) current.cancel();

    // A page usually leaves its mount hidden so an empty wrapper takes no space.
    // The panel is only useful if it can be seen, so start() reveals the mount and
    // unmount() puts the page's attribute back once nothing of ours is left in it.
    var mountWasHidden = typeof mount.getAttribute === 'function' && mount.getAttribute('hidden') !== null;
    if (mountWasHidden) mount.removeAttribute('hidden');

    var stamp = 'ls' + (++sequence);
    var finished = false;
    // A stopped panel keeps what the run decided on screen and accepts no further events.
    var frozen = false;
    var latest = '';
    var phaseCount = 0;
    var sourceNodes = Object.create(null);
    var chipNodes = Object.create(null);

    var host = element(doc, 'section', 'ls');
    host.setAttribute('data-live-surface', stamp);

    var head = element(doc, 'div', 'ls-head');
    var heading = element(doc, 'h2', 'ls-title');
    heading.id = stamp + '-title';
    heading.textContent = 'In progress';
    host.setAttribute('aria-labelledby', heading.id);
    var line = element(doc, 'p', 'ls-status');
    line.setAttribute('role', 'status');
    line.setAttribute('aria-live', 'polite');
    line.setAttribute('aria-atomic', 'true');
    head.appendChild(heading);
    head.appendChild(line);
    host.appendChild(head);

    var trail = element(doc, 'ol', 'ls-phases');
    trail.setAttribute('aria-label', 'Earlier steps');
    host.appendChild(trail);

    var sourcesBlock = element(doc, 'section', 'ls-block ls-sources');
    sourcesBlock.setAttribute('hidden', '');
    var sourcesHead = element(doc, 'div', 'ls-block-head');
    var sourcesTitle = element(doc, 'h3', 'ls-h3');
    sourcesTitle.textContent = 'Records';
    var sourcesCount = element(doc, 'span', 'ls-count');
    sourcesHead.appendChild(sourcesTitle);
    sourcesHead.appendChild(sourcesCount);
    var sourceList = element(doc, 'ul', 'ls-source-list');
    sourcesBlock.appendChild(sourcesHead);
    sourcesBlock.appendChild(sourceList);
    host.appendChild(sourcesBlock);

    var previewBlock = element(doc, 'section', 'ls-block ls-preview');
    previewBlock.setAttribute('hidden', '');
    var scroller = element(doc, 'div', 'ls-table-scroll');
    scroller.setAttribute('tabindex', '0');
    scroller.setAttribute('role', 'region');
    var previewNote = element(doc, 'p', 'ls-note ls-row-note');
    previewNote.id = stamp + '-preview-note';
    previewNote.setAttribute('hidden', '');
    // The counts belong to the table they describe, so focusing the rows reads them.
    scroller.setAttribute('aria-describedby', previewNote.id);
    previewBlock.appendChild(scroller);
    previewBlock.appendChild(previewNote);
    host.appendChild(previewBlock);

    function setStatus(message) {
      if (finished || frozen) return;
      var next = text(message, STATUS_LIMIT);
      if (!next || next === latest) return;
      if (latest) {
        if (phaseCount >= PHASE_LIMIT) {
          if (trail.firstChild) trail.removeChild(trail.firstChild);
          phaseCount--;
        }
        var phase = element(doc, 'li', 'ls-phase');
        phase.textContent = latest;
        trail.appendChild(phase);
        phaseCount++;
      }
      latest = next;
      line.textContent = next;
    }

    function titleOf(id) {
      var entry = sourceNodes[id];
      return entry ? entry.title : '';
    }

    // A row's evidence is a chip. When its record has not arrived yet the chip
    // carries the id it was given, and is filled in when that record lands.
    function chipFor(id) {
      var key = text(id, ID_LIMIT);
      var node = element(doc, 'span', 'ls-chip');
      if (!key) {
        node.textContent = 'unidentified';
        return node;
      }
      var known = sourceNodes[key];
      if (known) node.textContent = known.title;
      else {
        node.textContent = key;
        node.setAttribute('data-unresolved', '');
      }
      node.setAttribute('data-chip-id', key);
      (chipNodes[key] = chipNodes[key] || []).push(node);
      return node;
    }

    function fillChips(id, titleValue) {
      var list = chipNodes[id];
      if (!list) return;
      for (var i = 0; i < list.length; i++) {
        list[i].textContent = titleValue;
        list[i].removeAttribute('data-unresolved');
      }
    }

    function addSource(input) {
      if (finished || frozen || !input || typeof input !== 'object') return;
      var id = text(input.id, ID_LIMIT);
      if (!id) return;

      var titleValue = text(input.title, TITLE_LIMIT) || 'Untitled record';
      var body = typeof input.text === 'string' ? input.text : '';
      var clipped = body.length > TEXT_LIMIT;
      var full = clipped ? body.slice(0, TEXT_LIMIT) : body;
      var kind = text(input.kind, KIND_LIMIT);

      var entry = sourceNodes[id];
      if (entry) {
        entry.title = titleValue;
        entry.name.textContent = titleValue;
        entry.snippet.textContent = flat(full).slice(0, SNIPPET);
        entry.meta.textContent = count(full.length, 'character', 'characters');
        entry.full = full;
        entry.note.textContent = clipped ? 'Only the first ' + TEXT_LIMIT + ' characters are shown.' : '';
        if (entry.note.textContent) entry.note.removeAttribute('hidden');
        else entry.note.setAttribute('hidden', '');
        if (!entry.kind && kind) {
          entry.kind = element(doc, 'span', 'ls-kind');
          entry.kind.textContent = kind;
          entry.row.insertBefore(entry.kind, entry.meta);
        } else if (entry.kind) entry.kind.textContent = kind;
        entry.textNode.textContent = entry.expanded ? full : excerpt(full);
        fillChips(id, titleValue);
        return;
      }

      var item = element(doc, 'li', 'ls-source');
      item.setAttribute('data-source-id', id);
      var details = element(doc, 'details', 'ls-details');
      var summary = element(doc, 'summary', 'ls-summary');
      // One flex row inside the summary keeps the native disclosure marker beside
      // the title; a grid here collided with that marker and shuffled the labels.
      var summaryRow = element(doc, 'span', 'ls-summary-row');
      var nameNode = element(doc, 'span', 'ls-source-title');
      nameNode.textContent = titleValue;
      summaryRow.appendChild(nameNode);
      var kindNode = null;
      if (kind) {
        kindNode = element(doc, 'span', 'ls-kind');
        kindNode.textContent = kind;
        summaryRow.appendChild(kindNode);
      }
      var meta = element(doc, 'span', 'ls-meta');
      meta.textContent = count(full.length, 'character', 'characters');
      summaryRow.appendChild(meta);
      summary.appendChild(summaryRow);
      var snippet = element(doc, 'span', 'ls-source-snippet');
      snippet.textContent = flat(full).slice(0, SNIPPET);
      summary.appendChild(snippet);
      details.appendChild(summary);

      var bodyNode = element(doc, 'p', 'ls-source-text');
      bodyNode.textContent = excerpt(full);
      details.appendChild(bodyNode);

      var note = element(doc, 'p', 'ls-note');
      if (clipped) note.textContent = 'Only the first ' + TEXT_LIMIT + ' characters are shown.';
      else note.setAttribute('hidden', '');
      details.appendChild(note);

      var created = {
        node: item,
        summary: summary,
        row: summaryRow,
        name: nameNode,
        kind: kindNode,
        meta: meta,
        snippet: snippet,
        textNode: bodyNode,
        note: note,
        title: titleValue,
        full: full,
        expanded: false
      };

      if (full.length > EXCERPT) {
        var more = element(doc, 'button', 'ls-more');
        more.setAttribute('type', 'button');
        more.setAttribute('aria-expanded', 'false');
        more.textContent = 'Show all';
        more.addEventListener('click', function () {
          if (finished) return;
          created.expanded = !created.expanded;
          more.setAttribute('aria-expanded', created.expanded ? 'true' : 'false');
          more.textContent = created.expanded ? 'Show less' : 'Show all';
          created.textNode.textContent = created.expanded ? created.full : excerpt(created.full);
        });
        details.appendChild(more);
      }

      item.appendChild(details);
      sourceList.appendChild(item);
      sourceNodes[id] = created;
      sourcesBlock.removeAttribute('hidden');
      sourcesCount.textContent = count(sourceList.children.length, 'record', 'records');
      fillChips(id, titleValue);
    }

    // A preview carries a bounded prefix of the rows finished so far. `processed`
    // and `total` are the run's own counts and are shown exactly as given: the panel
    // never turns rows-shown into work-done, and never estimates either number.
    var lastPreview = '';

    function counter(value) {
      return typeof value === 'number' && isFinite(value) && value >= 0 ? Math.floor(value) : null;
    }

    function progressNote(shown, payloadRows, processed, total, trimmedColumns) {
      var parts = [];
      if (processed !== null) {
        var head = 'Showing ' + shown + ' of ' + processed + ' processed';
        if (total !== null && total > processed) head += ' (' + total + ' total)';
        parts.push(head + '.');
      } else if (payloadRows > shown) {
        parts.push('Showing ' + shown + ' of ' + payloadRows + ' rows.');
      }
      if (trimmedColumns) parts.push('Only the first ' + FIELD_LIMIT + ' columns are shown.');
      return parts.join(' ');
    }

    function showNote(note) {
      previewNote.textContent = note;
      if (note) previewNote.removeAttribute('hidden');
      else previewNote.setAttribute('hidden', '');
    }

    function addPreview(event) {
      if (finished || frozen || !event || typeof event !== 'object') return;
      if (typeof event.type === 'string' && event.type !== 'work-preview') return;
      if (event.stage === 'plan' && Array.isArray(event.slots) && event.slots.length && ledgerOpen(event)) return;
      if (ledger) { ledgerUpdate(event); return; }

      var rows = Array.isArray(event.rows) ? event.rows : [];
      // An update with no rows is a partial, not a result: keep what is already shown.
      if (!rows.length) return;

      var fields = Array.isArray(event.fields)
        ? event.fields.slice(0, FIELD_LIMIT).map(function (field) { return text(field, TITLE_LIMIT); })
        : [];
      var titleValue = text(event.title, TITLE_LIMIT) || 'Preview';
      var columns = fields.length;
      var trimmedColumns = Array.isArray(event.fields) && event.fields.length > FIELD_LIMIT;
      var processed = counter(event.processed);
      var total = counter(event.total);
      var hasSources = false;
      var prepared = [];
      var shown = 0;

      for (var i = 0; i < rows.length && shown < ROW_LIMIT; i++) {
        var row = rows[i];
        if (!row || typeof row !== 'object') continue;
        var cells = Array.isArray(row.cells) ? row.cells : [];
        var evidence = Array.isArray(row.sources) ? row.sources.filter(function (id) {
          return typeof id === 'string' && id.trim();
        }) : [];
        if (cells.length > FIELD_LIMIT) trimmedColumns = true;
        if (cells.length > columns) columns = Math.min(cells.length, FIELD_LIMIT);
        if (evidence.length) hasSources = true;
        prepared.push({cells: cells, evidence: evidence});
        shown++;
      }
      if (!prepared.length) return;

      var rendered = [];
      for (var r = 0; r < prepared.length; r++) {
        var cellsOut = [];
        for (var k = 0; k < columns; k++) cellsOut.push(cell(prepared[r].cells[k]));
        rendered.push({cells: cellsOut, evidence: prepared[r].evidence});
      }
      var headers = [];
      for (var h = 0; h < columns; h++) headers.push(fields[h] || 'Column ' + (h + 1));

      // Rows already on screen are finished work too, so the count never reads lower than them.
      if (processed !== null && processed < shown) processed = shown;
      var note = progressNote(shown, rows.length, processed, total, trimmedColumns);
      var label = titleValue + ' table';
      var signature = JSON.stringify([titleValue, headers, rendered, hasSources]);

      previewBlock.removeAttribute('hidden');
      if (signature === lastPreview && scroller.firstChild) {
        // Only the counts moved: keep the rows, their evidence and the reader's place.
        scroller.setAttribute('aria-label', label);
        showNote(note);
        return;
      }
      lastPreview = signature;

      var keepLeft = typeof scroller.scrollLeft === 'number' ? scroller.scrollLeft : 0;
      var keepTop = typeof scroller.scrollTop === 'number' ? scroller.scrollTop : 0;
      chipNodes = Object.create(null);
      clear(scroller);

      var table = element(doc, 'table', 'ls-table');
      var caption = element(doc, 'caption', 'ls-caption');
      caption.textContent = titleValue;
      table.appendChild(caption);

      if (columns) {
        var thead = element(doc, 'thead');
        var headRow = element(doc, 'tr');
        for (var c = 0; c < columns; c++) {
          var th = element(doc, 'th');
          th.setAttribute('scope', 'col');
          th.textContent = headers[c];
          headRow.appendChild(th);
        }
        if (hasSources) {
          var evidenceHead = element(doc, 'th', 'ls-col-sources');
          evidenceHead.setAttribute('scope', 'col');
          evidenceHead.textContent = 'Sources';
          headRow.appendChild(evidenceHead);
        }
        thead.appendChild(headRow);
        table.appendChild(thead);
      }

      var tbody = element(doc, 'tbody');
      for (var t = 0; t < rendered.length; t++) {
        var tr = element(doc, 'tr');
        // Positional identity, so a compositor can find the same row after an update.
        tr.setAttribute('data-row-index', String(t));
        for (var m = 0; m < columns; m++) {
          var td = element(doc, 'td');
          td.textContent = rendered[t].cells[m];
          tr.appendChild(td);
        }
        if (hasSources) {
          var evidenceCell = element(doc, 'td', 'ls-row-sources');
          var list = rendered[t].evidence;
          for (var e = 0; e < list.length; e++) evidenceCell.appendChild(chipFor(list[e]));
          tr.appendChild(evidenceCell);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      scroller.appendChild(table);
      scroller.setAttribute('aria-label', label);
      scroller.scrollLeft = keepLeft;
      scroller.scrollTop = keepTop;
      showNote(note);
    }

    // ── Ledger ──────────────────────────────────────────────────────────────
    // Built once from the plan. Rows are keyed by the record's index, so the decided row
    // is the node the reader saw waiting. DOM order is always: decided rows in arrival
    // order, then the waiting rows in the server's order (the one being decided first).
    var ledger = null;
    var band = null;
    var tallyBox = null;
    var resizeWatch = null;
    var bandAt = null;
    var PILL = {waiting: 'Waiting', deciding: 'Deciding', 'not-reached': 'Not reached'};

    function ledgerOpen(event) {
      var fields = Array.isArray(event.fields)
        ? event.fields.slice(0, FIELD_LIMIT).map(function (field) { return text(field, TITLE_LIMIT); })
        : [];
      var prepared = [];
      var seen = Object.create(null);
      var width = 0;
      for (var i = 0; i < event.slots.length && prepared.length < ROW_LIMIT; i++) {
        var slot = event.slots[i];
        if (!slot || typeof slot !== 'object' || !isIndex(slot.index) || seen[slot.index]) continue;
        seen[slot.index] = true;
        var cells = Array.isArray(slot.cells) ? slot.cells.slice(0, FIELD_LIMIT) : [];
        if (cells.length > width) width = cells.length;
        prepared.push({id: String(slot.index), key: text(slot.key, ID_LIMIT), cells: cells});
      }
      if (!prepared.length) return false;

      var pair = event.decisionFields && typeof event.decisionFields === 'object' ? event.decisionFields : null;
      var outcomeName = pair ? text(pair.outcome, TITLE_LIMIT) : '';
      var outcome = outcomeName ? fields.indexOf(outcomeName) : -1;
      // Only the columns the stream fills are drawn; a column such as Evidence exists only
      // in the finished object and would otherwise sit empty for the whole run.
      var columns = Math.min(FIELD_LIMIT, Math.max(width, outcome + 1, 1));
      var titleValue = text(event.title, TITLE_LIMIT) || 'Preview';

      lastPreview = '';
      chipNodes = Object.create(null);
      tallyBox = null;
      clear(scroller);
      var oldTally = previewBlock.firstChild !== scroller ? previewBlock.firstChild : null;
      if (oldTally) previewBlock.removeChild(oldTally);

      var table = element(doc, 'table', 'ls-table ls-ledger');
      var caption = element(doc, 'caption', 'ls-caption');
      caption.textContent = titleValue;
      table.appendChild(caption);
      var thead = element(doc, 'thead');
      var headRow = element(doc, 'tr');
      for (var c = 0; c < columns; c++) {
        var th = element(doc, 'th');
        th.setAttribute('scope', 'col');
        th.textContent = fields[c] || 'Column ' + (c + 1);
        if (c === outcome) th.className = 'ls-col-outcome';
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);
      var tbody = element(doc, 'tbody');
      table.appendChild(tbody);

      // The decision cursor: one band behind the record being decided. Decorative; the
      // row's own "Deciding" label carries the same fact as text.
      band = element(doc, 'div', 'ls-cursor');
      band.setAttribute('aria-hidden', 'true');
      band.setAttribute('data-on', 'false');
      scroller.appendChild(band);
      scroller.appendChild(table);
      scroller.setAttribute('aria-label', titleValue + ' table');
      host.setAttribute('data-ledger', '');
      // The ledger is the run's output, so it leads; the records it reads follow it.
      if (previewBlock.parentNode === host) host.insertBefore(previewBlock, sourcesBlock);
      bandAt = null;

      ledger = {
        columns: columns, outcome: outcome, table: table, tbody: tbody, headRow: headRow,
        rows: Object.create(null), decided: [], waiting: [], deciding: null,
        sourcesOn: false, processed: null, total: null, stopped: false
      };
      var mode = motionFor(doc);
      prepared.forEach(function (slot, n) {
        var row = ledgerRow(slot.id, slot.key);
        for (var k = 0; k < columns; k++) if (k !== outcome) row.tds[k].textContent = cell(slot.cells[k]);
        setState(row, 'waiting');
        ledger.waiting.push(slot.id);
        tbody.appendChild(row.tr);
        // The waiting rows settle in once, top to bottom: the plan has just been read.
        if (mode === 'full') play(row.tr, [{opacity: 0, transform: 'translateY(6px)'}, {opacity: 1, transform: 'translateY(0)'}],
          {duration: 320, easing: EASE_OUT, delay: Math.min(n, 12) * 28, fill: 'backwards'});
        else if (mode === 'fade') play(row.tr, [{opacity: 0}, {opacity: 1}], {duration: FADE_MS});
      });
      // Rows change height when the panel is resized; the band follows its row.
      if (resizeWatch) resizeWatch.disconnect();
      resizeWatch = typeof root.ResizeObserver === 'function' ? new root.ResizeObserver(placeBand) : null;
      if (resizeWatch) resizeWatch.observe(table);
      previewBlock.removeAttribute('hidden');
      ledgerCounts(event);
      return true;
    }

    function ledgerRow(id, key) {
      var tr = element(doc, 'tr', 'ls-lrow');
      tr.setAttribute('data-row-index', id);
      if (key) tr.setAttribute('data-row-key', key);
      var tds = [];
      for (var c = 0; c < ledger.columns; c++) {
        var td = element(doc, 'td');
        if (c === ledger.outcome) td.className = 'ls-outcome';
        // The ink reaches each column a little after the one before it (see .ls-lrow td).
        if (td.style && typeof td.style.setProperty === 'function') td.style.setProperty('--ls-col', String(c));
        tr.appendChild(td);
        tds.push(td);
      }
      var row = {id: id, tr: tr, tds: tds, sourcesCell: null, state: '', signature: '', pending: false};
      if (ledger.sourcesOn) {
        row.sourcesCell = element(doc, 'td', 'ls-row-sources');
        tr.appendChild(row.sourcesCell);
      }
      ledger.rows[id] = row;
      return row;
    }

    function setState(row, state) {
      if (!row || row.state === state) return;
      row.state = state;
      row.tr.setAttribute('data-state', state);
      if (state === 'decided' || ledger.outcome < 0) return;
      var td = row.tds[ledger.outcome];
      var pill = td.firstChild && td.firstChild.className === 'ls-pill' ? td.firstChild : null;
      if (!pill) {
        clear(td);
        pill = element(doc, 'span', 'ls-pill');
        td.appendChild(pill);
      }
      pill.setAttribute('data-pill', state);
      pill.textContent = PILL[state];
    }

    function ensureSources() {
      if (ledger.sourcesOn) return;
      ledger.sourcesOn = true;
      var th = element(doc, 'th', 'ls-col-sources');
      th.setAttribute('scope', 'col');
      th.textContent = 'Sources';
      ledger.headRow.appendChild(th);
      for (var id in ledger.rows) {
        var row = ledger.rows[id];
        row.sourcesCell = element(doc, 'td', 'ls-row-sources');
        row.tr.appendChild(row.sourcesCell);
      }
    }

    // A record the run has moved past is decided; its label follows with the next batch of rows.
    function settle(row) {
      var at = ledger.waiting.indexOf(row.id);
      if (at >= 0) ledger.waiting.splice(at, 1);
      ledger.decided.push(row.id);
      if (ledger.outcome >= 0) {
        var td = row.tds[ledger.outcome];
        clear(td);
        var verdict = element(doc, 'span', 'ls-verdict');
        verdict.setAttribute('data-pending', '');
        verdict.textContent = 'Decided';
        td.appendChild(verdict);
      }
      row.pending = true;
      setState(row, 'decided');
    }

    // Returns true when the row's visible values changed.
    function fillDecided(row, cells, sources) {
      var signature = JSON.stringify([cells, sources]);
      if (row.state === 'decided' && row.signature === signature) return false;
      row.signature = signature;
      for (var c = 0; c < ledger.columns; c++) {
        var td = row.tds[c];
        var value = cell(cells[c]);
        if (c !== ledger.outcome) {
          if (td.textContent !== value) td.textContent = value;
          continue;
        }
        var verdict = td.firstChild && td.firstChild.className === 'ls-verdict' ? td.firstChild : null;
        if (!verdict) {
          clear(td);
          verdict = element(doc, 'span', 'ls-verdict');
          td.appendChild(verdict);
        }
        verdict.textContent = value || 'Undecided';
        verdict.removeAttribute('data-pending');
        if (value) verdict.removeAttribute('data-undecided');
        else verdict.setAttribute('data-undecided', '');
      }
      row.pending = false;
      if (sources.length) ensureSources();
      if (row.sourcesCell) {
        clear(row.sourcesCell);
        for (var s = 0; s < sources.length; s++) row.sourcesCell.appendChild(chipFor(sources[s]));
      }
      setState(row, 'decided');
      return true;
    }

    function ledgerUpdate(event) {
      if (event.stage === 'deciding') ledgerDeciding(event.deciding);
      else if (Array.isArray(event.rows) && event.rows.length) ledgerRows(event.rows);
      if (Array.isArray(event.tally)) renderTally(event.tally);
      ledgerCounts(event);
    }

    function ledgerDeciding(target) {
      var id = target && typeof target === 'object' && isIndex(target.index) ? String(target.index) : null;
      if (ledger.deciding !== null && ledger.deciding !== id) {
        // Records are decided one at a time: the next one starts only once this one is decided.
        // On a long run its row arrives with a later batch; until then it reads Decided.
        var previous = ledger.rows[ledger.deciding];
        if (previous && previous.state === 'deciding') settle(previous);
      }
      ledger.deciding = id;
      var row = id !== null ? ledger.rows[id] : null;
      if (row && row.state !== 'decided') {
        // The record the server took is the next one, whatever order the page last drew.
        var at = ledger.waiting.indexOf(id);
        if (at > 0) {
          ledger.waiting.splice(at, 1);
          ledger.waiting.unshift(id);
        }
        setState(row, 'deciding');
      }
      place(null);
    }

    function ledgerRows(rows) {
      var fresh = [];
      for (var i = 0; i < rows.length && i < ROW_LIMIT; i++) {
        var input = rows[i];
        if (!input || typeof input !== 'object') continue;
        var id = isIndex(input.index) ? String(input.index) : 'p' + i;
        var cells = Array.isArray(input.cells) ? input.cells.slice(0, FIELD_LIMIT) : [];
        var sources = Array.isArray(input.sources) ? input.sources.filter(function (value) {
          return typeof value === 'string' && value.trim();
        }) : [];
        var row = ledger.rows[id] || ledgerRow(id, text(input.key, ID_LIMIT));
        if (row.state !== 'decided') {
          ledger.decided.push(id);
          var at = ledger.waiting.indexOf(id);
          if (at >= 0) ledger.waiting.splice(at, 1);
          fresh.push(row);
        } else if (row.pending) fresh.push(row);
        fillDecided(row, cells, sources);
      }
      // Bounded like every preview: decided rows first, then the waiting rows that still fit.
      while (ledger.decided.length + ledger.waiting.length > ROW_LIMIT && ledger.waiting.length) {
        var dropped = ledger.rows[ledger.waiting.pop()];
        if (dropped.tr.parentNode) dropped.tr.parentNode.removeChild(dropped.tr);
        delete ledger.rows[dropped.id];
        if (ledger.deciding === dropped.id) ledger.deciding = null;
      }
      place(null);
      for (var f = 0; f < fresh.length; f++) ink(fresh[f]);
    }

    // The decided row inks in: the copied cells darken column by column (a CSS colour
    // transition), and the label lands like a stamp once the ink reaches it.
    function ink(row) {
      var mode = motionFor(doc);
      var verdict = ledger.outcome >= 0 ? row.tds[ledger.outcome].firstChild : null;
      if (mode === 'fade') {
        if (verdict) play(verdict, [{opacity: 0}, {opacity: 1}], {duration: FADE_MS});
        return;
      }
      if (mode !== 'full') return;
      if (verdict) play(verdict, [
        {opacity: 0, transform: 'scale(1.45)', filter: 'blur(3px)'},
        {opacity: 1, transform: 'scale(1)', filter: 'blur(0px)'}
      ], {duration: 360, easing: EASE_OUT, delay: Math.max(0, ledger.outcome) * 45, fill: 'backwards'});
      wash(row, 'ink');
    }

    function wash(row, kind) {
      var view = doc.defaultView || root;
      if (!view || typeof view.getComputedStyle !== 'function') return;
      var colour = view.getComputedStyle(host).getPropertyValue(kind === 'moved' ? '--ls-moved' : '--ls-wash').trim();
      if (colour) play(row.tr, [{backgroundColor: colour}, {backgroundColor: 'transparent'}], {duration: 1100, easing: EASE_OUT});
    }

    // Puts the rows in ledger order. Rows that change place glide there (FLIP); under
    // reduced motion a moved row fades in instead.
    function place(moved) {
      var want = ledger.decided.concat(ledger.waiting).map(function (id) { return ledger.rows[id].tr; });
      var now = Array.prototype.slice.call(ledger.tbody.children);
      var same = want.length === now.length && want.every(function (tr, i) { return now[i] === tr; });
      if (!same) {
        var mode = motionFor(doc);
        var before = null;
        if (mode === 'full') {
          before = new Map();
          now.forEach(function (tr) { before.set(tr, tr.getBoundingClientRect().top); });
        }
        want.forEach(function (tr) { ledger.tbody.appendChild(tr); });
        if (before) {
          want.forEach(function (tr) {
            if (!before.has(tr)) return;
            var dy = before.get(tr) - tr.getBoundingClientRect().top;
            if (Math.abs(dy) >= 1) play(tr, [{transform: 'translateY(' + dy + 'px)'}, {transform: 'translateY(0)'}], {duration: 460, easing: EASE_MOVE});
          });
        }
        (moved || []).forEach(function (row) {
          if (mode === 'full') wash(row, 'moved');
          else if (mode === 'fade') play(row.tr, [{opacity: 0.35}, {opacity: 1}], {duration: FADE_MS});
        });
      }
      placeBand();
    }

    function placeBand() {
      if (!band || !ledger) return;
      var row = ledger.deciding !== null && !ledger.stopped ? ledger.rows[ledger.deciding] : null;
      if (!row || !row.tr.parentNode || typeof row.tr.offsetTop !== 'number' || !band.style) {
        band.setAttribute('data-on', 'false');
        bandAt = null;
        return;
      }
      // Layout offsets, not the painted box: a row that is still settling in or gliding to
      // a new place is drawn shifted, and the band must land where the row will rest.
      var top = ledger.table.offsetTop + row.tr.offsetTop;
      var height = row.tr.offsetHeight;
      var first = band.getAttribute('data-on') !== 'true';
      var shownTop = scroller.scrollTop + ledger.headRow.offsetHeight;
      var shownBottom = scroller.scrollTop + scroller.clientHeight;
      var following = !bandAt || (bandAt.top + bandAt.height > shownTop && bandAt.top < shownBottom);
      // The first placement appears in place; later ones glide from row to row.
      if (first) band.style.transition = 'none';
      band.style.transform = 'translateY(' + top + 'px)';
      band.style.height = height + 'px';
      if (first) {
        void band.offsetWidth;
        band.style.transition = '';
      }
      bandAt = {top: top, height: height};
      // On a row that has already landed, the band rests until the next record starts.
      band.setAttribute('data-rest', row.state === 'deciding' ? 'false' : 'true');
      band.setAttribute('data-on', 'true');
      // A reader watching the band keeps it in view as it moves down a long table; a reader
      // who scrolled elsewhere in the table is left where they are.
      if (!following || !scroller.clientHeight || typeof scroller.scrollTo !== 'function') return;
      if (top >= shownTop && top + height <= shownBottom) return;
      var target = top < shownTop ? top - ledger.headRow.offsetHeight : top + height - scroller.clientHeight;
      scroller.scrollTo({top: Math.max(0, target), behavior: motionFor(doc) === 'full' ? 'smooth' : 'auto'});
    }

    // The tally is the server's own count over the whole run, drawn as chips whose
    // numbers roll when they change.
    function renderTally(list) {
      var entries = [];
      for (var i = 0; i < list.length && entries.length < 12; i++) {
        var entry = list[i];
        if (!entry || typeof entry !== 'object') continue;
        var countValue = counter(entry.count);
        var labelValue = entry.outcome === null ? '' : text(entry.outcome, TITLE_LIMIT);
        if (countValue === null || (entry.outcome !== null && !labelValue)) continue;
        entries.push({label: labelValue, count: countValue});
      }
      if (!entries.length) return;
      if (!tallyBox) {
        tallyBox = element(doc, 'div', 'ls-tally');
        tallyBox.setAttribute('role', 'group');
        tallyBox.setAttribute('aria-label', 'Decisions so far');
        previewBlock.insertBefore(tallyBox, scroller);
      }
      var mode = motionFor(doc);
      var chips = Object.create(null);
      Array.prototype.slice.call(tallyBox.children).forEach(function (chip) {
        chips[chip.getAttribute('data-outcome')] = chip;
      });
      entries.forEach(function (item) {
        var keyValue = item.label || '\u0000undecided';
        var chip = chips[keyValue];
        if (!chip) {
          chip = element(doc, 'span', 'ls-tchip');
          chip.setAttribute('data-outcome', keyValue);
          if (!item.label) chip.setAttribute('data-undecided', '');
          var name = element(doc, 'span', 'ls-tchip-label');
          name.textContent = item.label || 'Undecided';
          var number = element(doc, 'span', 'ls-tchip-n');
          chip.appendChild(name);
          chip.appendChild(number);
          tallyBox.appendChild(chip);
          if (mode === 'full') play(chip, [{opacity: 0, transform: 'scale(0.92)'}, {opacity: 1, transform: 'scale(1)'}], {duration: 260, easing: EASE_OUT});
          else if (mode === 'fade') play(chip, [{opacity: 0}, {opacity: 1}], {duration: FADE_MS});
        }
        roll(chip.children[1], item.count, mode);
      });
    }

    function roll(holder, value, mode) {
      var next = String(value);
      var shown = holder.firstChild;
      if (shown && shown.textContent === next) return;
      var old = shown ? shown.textContent : '';
      clear(holder);
      var digits = element(doc, 'span', 'ls-n');
      digits.textContent = next;
      holder.appendChild(digits);
      if (!old) return;
      if (mode === 'fade') {
        play(digits, [{opacity: 0}, {opacity: 1}], {duration: FADE_MS});
        return;
      }
      if (mode !== 'full') return;
      var ghost = element(doc, 'span', 'ls-n');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.textContent = old;
      holder.appendChild(ghost);
      var timing = {duration: 280, easing: EASE_OUT};
      var leaving = play(ghost, [{opacity: 1, transform: 'translateY(0)'}, {opacity: 0, transform: 'translateY(-85%)', filter: 'blur(2px)'}], timing);
      play(digits, [{opacity: 0, transform: 'translateY(85%)', filter: 'blur(2px)'}, {opacity: 1, transform: 'translateY(0)', filter: 'blur(0px)'}], timing);
      if (leaving) leaving.onfinish = leaving.oncancel = function () {
        if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
      };
    }

    function ledgerCounts(event) {
      var processed = counter(event.processed);
      var total = counter(event.total);
      if (processed !== null) ledger.processed = Math.max(processed, ledger.decided.length);
      if (total !== null) ledger.total = total;
      var parts = [];
      if (ledger.processed !== null) {
        var of = ledger.total !== null && ledger.total >= ledger.processed ? ledger.total : ledger.processed;
        parts.push(ledger.processed + ' of ' + count(of, 'record', 'records') + ' decided.');
      }
      var shownRows = ledger.decided.length + ledger.waiting.length;
      if (ledger.total !== null && ledger.total > shownRows) parts.push('Showing ' + shownRows + ' of ' + ledger.total + '.');
      showNote(parts.join(' '));
    }

    // The waiting rows take the server's revised order. The row being decided stays first.
    function amend(event) {
      if (finished || frozen || !ledger || !event || typeof event !== 'object') return;
      var order = Array.isArray(event.order) ? event.order : [];
      var rank = Object.create(null);
      var ranked = 0;
      for (var i = 0; i < order.length; i++) {
        var entry = order[i];
        if (entry && isIndex(entry.index) && rank[entry.index] === undefined) rank[entry.index] = ranked++;
      }
      if (!ranked) return;
      var before = ledger.waiting.slice();
      var first = [], listed = [], rest = [];
      before.forEach(function (id) {
        if (id === ledger.deciding) first.push(id);
        else if (rank[id] !== undefined) listed.push(id);
        else rest.push(id);
      });
      listed.sort(function (a, b) { return rank[a] - rank[b]; });
      ledger.waiting = first.concat(listed, rest);
      // A row that moved up is one the steering brought forward.
      var moved = ledger.waiting.filter(function (id, at) { return before.indexOf(id) > at; })
        .map(function (id) { return ledger.rows[id]; });
      place(moved);
    }

    // The person stopped the run. What it decided stays readable; the rest is marked as
    // not reached, and the panel waits to be dismissed or replaced by the next run.
    function stop() {
      if (finished || frozen) return;
      if (previewBlock.getAttribute('hidden') !== null) {
        unmount();
        return;
      }
      frozen = true;
      handle.stopped = true;
      host.setAttribute('data-state', 'stopped');
      heading.textContent = 'Stopped';
      var decidedCount = null;
      var totalCount = null;
      if (ledger) {
        ledger.stopped = true;
        ledger.waiting.forEach(function (id) { setState(ledger.rows[id], 'not-reached'); });
        placeBand();
        decidedCount = ledger.processed !== null ? ledger.processed : ledger.decided.length;
        totalCount = ledger.total;
      }
      var message = decidedCount !== null && totalCount !== null
        ? 'Stopped after ' + decidedCount + ' of ' + count(totalCount, 'record', 'records') + ' ' + (decidedCount === 1 ? 'was' : 'were') + ' decided. These rows were not saved.'
        : 'Stopped before the run finished. These rows were not saved.';
      latest = message;
      line.textContent = message;
      if (form && form.parentNode) form.parentNode.removeChild(form);
      var dismiss = element(doc, 'button', 'ls-dismiss');
      dismiss.setAttribute('type', 'button');
      dismiss.textContent = 'Dismiss';
      dismiss.addEventListener('click', function () {
        unmount();
        if (onDismiss) onDismiss();
      });
      head.appendChild(dismiss);
    }


    if (onSteer) {
      var form = element(doc, 'form', 'ls-steer');
      form.setAttribute('novalidate', '');
      form.setAttribute('aria-busy', 'false');
      var label = element(doc, 'label', 'ls-visually-hidden');
      label.textContent = 'Change direction for this run';
      label.setAttribute('for', stamp + '-steer');
      var input = element(doc, 'textarea', 'ls-steer-input');
      input.id = stamp + '-steer';
      input.setAttribute('rows', '2');
      input.setAttribute('maxlength', String(STEER_LIMIT));
      input.setAttribute('placeholder', 'Change direction for this run');
      var send = element(doc, 'button', 'ls-steer-send');
      send.setAttribute('type', 'submit');
      send.textContent = 'Send change';
      var problem = element(doc, 'p', 'ls-steer-error');
      problem.setAttribute('role', 'alert');
      problem.id = stamp + '-steer-error';
      input.setAttribute('aria-describedby', problem.id);
      var controls = element(doc, 'div', 'ls-steer-row');
      controls.appendChild(input);
      controls.appendChild(send);
      form.appendChild(label);
      form.appendChild(controls);
      form.appendChild(problem);
      host.appendChild(form);

      var sending = false;
      var beforeSteer = '';

      function setBusy(busy) {
        sending = busy;
        send.disabled = busy;
        input.disabled = busy;
        form.setAttribute('aria-busy', busy ? 'true' : 'false');
      }
      function settled() {
        if (finished) return;
        setBusy(false);
      }
      function failed(reason) {
        if (finished) return;
        setBusy(false);
        // The run's phase did not change, so the panel stops claiming that it is.
        latest = beforeSteer;
        line.textContent = beforeSteer;
        var detail = reason && typeof reason.message === 'string' ? text(reason.message, STATUS_LIMIT) : '';
        problem.textContent = 'The change was not sent.' + (detail ? ' ' + detail : '');
        if (typeof input.focus === 'function') input.focus();
      }

      form.addEventListener('submit', function (event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (finished || sending) return;
        var instruction = input.value.trim();
        if (!instruction) {
          if (typeof input.focus === 'function') input.focus();
          return;
        }
        if (instruction.length > STEER_LIMIT) {
          problem.textContent = 'Keep the change to ' + STEER_LIMIT + ' characters or fewer.';
          if (typeof input.focus === 'function') input.focus();
          return;
        }
        problem.textContent = '';
        beforeSteer = latest;
        setBusy(true);
        setStatus('Changing direction…');
        var result;
        try {
          result = onSteer(instruction);
        } catch (reason) {
          failed(reason);
          return;
        }
        if (result && typeof result.then === 'function') result.then(settled, failed);
        else settled();
      });
    }

    function unmount() {
      if (finished) return;
      finished = true;
      if (resizeWatch) resizeWatch.disconnect();
      var parent = host.parentNode;
      if (parent && typeof parent.removeChild === 'function') parent.removeChild(host);
      // Only re-hide an empty mount: anything the page put there is its own to show.
      if (mountWasHidden && !mount.firstChild && typeof mount.setAttribute === 'function') mount.setAttribute('hidden', '');
      if (current === handle) current = null;
    }

    var handle = {
      element: host,
      status: setStatus,
      source: addSource,
      preview: addPreview,
      amend: amend,
      stop: stop,
      stopped: false,
      finish: unmount,
      cancel: unmount
    };

    mount.appendChild(host);
    current = handle;
    return handle;
  }

  // The page clears a stopped panel when it moves on (new work, a saved object). A panel
  // whose run is still going is left alone: only its own run may end it.
  function clearStopped() {
    if (current && current.stopped) current.cancel();
  }

  var api = {start: start, clearStopped: clearStopped};
  if (root && typeof root === 'object') root.LiveSurface = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
