/* Audience brief — a recipient-view export of a decision, built only from
 * explicitly shared content.
 *
 * The operator names one or more audiences (for example a director who is
 * about to receive a decision brief). For the displayed revision the operator
 * then builds an explicit sharing allowlist:
 *
 *   - the brief title, each field label and each row's cell text are private
 *     until the operator ticks them shareable (default deny, headings and
 *     labels included);
 *   - evidence reaches an audience only as an approved excerpt: the operator
 *     chooses a source, types text that must appear verbatim in that source,
 *     and names the audiences that may see it. No source is ever included
 *     wholesale, no paraphrase, summary or model wording is ever exported;
 *   - each row's support for each audience is an explicit choice. A claim whose
 *     support the audience cannot see (for example one that cites a private
 *     note) shows as a gap until the operator replaces its support with an
 *     approved excerpt.
 *
 * The packet for one audience is then reviewed and exported as exact bytes.
 * The preview renders the very string the download carries, in a sandboxed
 * iframe. The packet is a standalone HTML file with no script, no comment,
 * no hidden node and no metadata: everything in the file is what the recipient
 * sees. Nothing is sent anywhere; the export is a local file.
 *
 * Construction guarantee: every content string in the packet is either
 *   (a) a template label of the packet format itself (generic words like
 *       "Claims", "Evidence", "Not supported by the shared evidence."),
 *   (b) content the operator explicitly allowed (title, field label, cell),
 *   (c) an approved excerpt, re-verified verbatim against its source at
 *       build time, together with that source's title,
 *   (d) the audience name the operator typed.
 * Everything else in the record, revision or material — notes, prompt and
 * answer text, view state, skill names, source origins and ids — is excluded
 * from the packet, not merely hidden.
 *
 * Text that looks like a credential (an API key, a bearer token, a private
 * key block, a "password:" assignment) is refused as shareable content and
 * refused again at build time, so a secret cannot ride along inside an
 * approved string.
 *
 * Registry contract (canvas-actions):
 *   window.CanvasInteractions.register({id, title, available, render, ...hooks})
 *   window.CanvasInteractions.button(label, onclick) -> wrapper element
 *   window.CanvasInteractions.select(label, options, initial, onchange)
 * Optional hooks this feature supplies to the registry:
 *   onEdit(ctx, {rowIndex, field, before, after}) — clears review on any edit
 *   onRevision(ctx, previousRevision) — carries audience names only; the new
 *     revision starts with an empty allowlist (default deny again).
 *
 * State lives additively on the displayed revision, so a packet belongs to
 * the exact evidence it was reviewed against:
 *   rev.interactions['audience-brief'] = {
 *     version, audiences: [{id, name}],
 *     allow: {title: bool, fields: {name: bool}, cells: {rowIndex: {name: bool}},
 *             excerpts: [{id, sourceId, sourceTitle, text, audienceIds: []}]},
 *     support: {audienceId: {rowIndex: excerptId}},
 *     review:  {audienceId: {at, revAt}}
 *   }
 *
 * This file is a classic script exposing one namespace, window.AudienceBrief,
 * and registering itself with window.CanvasInteractions when that registry is
 * present. Nothing else is global.
 */
(function (root) {
  'use strict';

  var ID = 'audience-brief';
  var STATE_VERSION = 1;

  var MAX_AUDIENCES = 8;
  var MAX_EXCERPTS = 40;
  var MAX_EXCERPT_LENGTH = 1200;
  var MAX_AUDIENCE_NAME = 60;

  /* Words the packet format itself is made of. Generic vocabulary only —
     nothing here is derived from the record, the material or the model. */
  var PACKET_LABELS = {
    preparedFor: 'Prepared for',
    claims: 'Claims',
    evidence: 'Evidence',
    gap: 'Not supported by the shared evidence.',
    from: 'From',
    fallbackTitle: 'Decision brief'
  };

  /* A content string that matches any of these is refused as shareable, and
     the build refuses again independently. Deliberately narrow: an ordinary
     number or date must never trip it, a credential-shaped token always does. */
  var SECRET_PATTERNS = [
    /AKIA[0-9A-Z]{16}/,
    /gh[pousr]_[A-Za-z0-9]{20,}/,
    /github_pat_[A-Za-z0-9_]{20,}/,
    /sk-[A-Za-z0-9-]{20,}/,
    /xox[baprs]-[A-Za-z0-9-]{10,}/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\b(?:password|passwd|pwd|secret|api[-_]?key|apikey|access[-_]?token|auth[-_]?token|client[-_]?secret)\b\s*[:=]\s*\S+/i,
    /\bbearer\s+[A-Za-z0-9._~+/-]{10,}\b/i,
    /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/
  ];

  // ---------------------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------------------

  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  function hasText(value) {
    return text(value).trim() !== '';
  }

  function collapse(value) {
    return text(value).replace(/\s+/g, ' ').trim();
  }

  function escapeHtml(value) {
    return text(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function uid() {
    var crypto = root && root.crypto;
    if (crypto && typeof crypto.randomUUID === 'function') {
      return 'abe-' + crypto.randomUUID();
    }
    return 'abe-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function slug(value) {
    return collapse(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'decision-brief';
  }

  function el(tag, props) {
    var node = (typeof document !== 'undefined' ? document : null);
    if (!node) return null;
    node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'value' || key === 'checked' || key === 'disabled') node[key] = value;
        else if (key === 'on') {
          Object.keys(value).forEach(function (name) {
            node.addEventListener(name, value[name]);
          });
        } else if (key === 'html') {
          throw new Error('Refused: this feature does not inject HTML.');
        } else {
          node.setAttribute(key, value === true ? '' : String(value));
        }
      });
    }
    appendChildren(node, Array.prototype.slice.call(arguments, 2));
    return node;
  }

  function appendChildren(node, children) {
    children.forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) { appendChildren(node, child); return; }
      node.appendChild(child.nodeType ? child : document.createTextNode(String(child)));
    });
  }

  function clearNode(node) {
    if (!node) return;
    if (typeof node.replaceChildren === 'function') { node.replaceChildren(); return; }
    while (node.firstChild && node.removeChild(node.firstChild)) { /* keep going */ }
  }

  function containsSecret(value) {
    var value_ = text(value);
    if (!value_) return false;
    return SECRET_PATTERNS.some(function (pattern) { return pattern.test(value_); });
  }

  /* Whitespace-collapsed containment: the quote must appear verbatim in the
     source (whitespace runs may differ). Anything else is invention. */
  function findInSource(sourceText, excerptText) {
    var haystack = collapse(sourceText);
    var needle = collapse(excerptText);
    if (!needle) return { ok: false, error: 'Type the excerpt text exactly as the source states it.' };
    return haystack.indexOf(needle) !== -1
      ? { ok: true }
      : { ok: false, error: 'That text does not appear verbatim in the chosen source, so it cannot be approved as an excerpt.' };
  }

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------

  function defaultState() {
    return {
      version: STATE_VERSION,
      audiences: [],
      allow: { title: false, fields: {}, cells: {}, excerpts: [] },
      support: {},
      review: {}
    };
  }

  function stateFor(rev) {
    if (!rev) return null;
    if (!rev.interactions || typeof rev.interactions !== 'object') rev.interactions = {};
    var state = rev.interactions[ID];
    if (!state || typeof state !== 'object' || state.version !== STATE_VERSION) {
      state = defaultState();
      rev.interactions[ID] = state;
      return state;
    }
    if (!state.audiences || typeof state.audiences !== 'object') state.audiences = [];
    if (!state.allow || typeof state.allow !== 'object') state.allow = { title: false, fields: {}, cells: {}, excerpts: [] };
    if (!state.allow.fields || typeof state.allow.fields !== 'object') state.allow.fields = {};
    if (!state.allow.cells || typeof state.allow.cells !== 'object') state.allow.cells = {};
    if (!Array.isArray(state.allow.excerpts)) state.allow.excerpts = [];
    if (!state.support || typeof state.support !== 'object') state.support = {};
    if (!state.review || typeof state.review !== 'object') state.review = {};
    return state;
  }

  function invalidateReview(state) {
    state.review = {};
  }

  function audienceById(state, id) {
    return state.audiences.find(function (item) { return item.id === id; }) || null;
  }

  function excerptsFor(state, audienceId) {
    return state.allow.excerpts.filter(function (excerpt) {
      return Array.isArray(excerpt.audienceIds) && excerpt.audienceIds.indexOf(audienceId) !== -1;
    });
  }

  function excerptById(state, id) {
    return state.allow.excerpts.find(function (excerpt) { return excerpt && excerpt.id === id; }) || null;
  }

  /* The support one row shows one audience, resolved to an approved excerpt
     or null (a gap). A stored choice is honoured only while the excerpt
     still exists and is still visible to that audience. */
  function supportExcerpt(state, rowIndex, audienceId) {
    var choices = state.support[audienceId];
    if (!choices) return null;
    var id = choices[rowIndex];
    if (!id) return null;
    var excerpt = excerptById(state, id);
    if (!excerpt || excerpt.audienceIds.indexOf(audienceId) === -1) return null;
    return excerpt;
  }

  function sourcesOf(rev, ctx) {
    var list = [];
    if (rev && Array.isArray(rev.sources)) list = list.concat(rev.sources);
    if (ctx && ctx.record && Array.isArray(ctx.record.sources)) list = list.concat(ctx.record.sources);
    if (ctx && ctx.record && ctx.record.revisions) {
      ctx.record.revisions.forEach(function (other) {
        if (other && other !== rev && Array.isArray(other.sources)) list = list.concat(other.sources);
      });
    }
    return mergeSources(list);
  }

  function mergeSources(list) {
    var order = [];
    var byId = new Map();
    list.forEach(function (raw) {
      if (!raw || typeof raw.id !== 'string' || typeof raw.text !== 'string') return;
      var id = raw.id.trim();
      if (!id) return;
      var source = {
        id: id,
        title: hasText(raw.title) ? raw.title.trim() : id,
        text: raw.text,
        origin: text(raw.origin)
      };
      if (!byId.has(id)) { byId.set(id, source); order.push(id); return; }
      var current = byId.get(id);
      if (current.text.length < source.text.length) { byId.set(id, source); }
    });
    return order.map(function (id) { return byId.get(id); });
  }

  // ---------------------------------------------------------------------------
  // Packet builder — deterministic, string-in/string-out, DOM-free
  // ---------------------------------------------------------------------------

  function visibleCells(state, object, rowIndex) {
    var fields = Array.isArray(object.fields) ? object.fields : [];
    var row = object.rows[rowIndex];
    var cells = Array.isArray(row && row.cells) ? row.cells : [];
    var perRow = state.allow.cells[rowIndex] || {};
    var out = [];
    fields.forEach(function (field, index) {
      var name = text(field);
      /* Cells are keyed by position, so a cell stays shareable even when its
         field has no label. The label travels only when its name is allowed. */
      if (!perRow[index]) return;
      var value = text(cells[index]);
      if (!hasText(value)) return;
      out.push({
        label: state.allow.fields[name] === true && hasText(name) ? name : null,
        value: value
      });
    });
    return out;
  }

  function rowHasContent(object, rowIndex) {
    var row = object.rows[rowIndex];
    if (!row) return false;
    return (Array.isArray(row.cells) ? row.cells : []).some(function (cell) { return hasText(cell); });
  }

  function rowCitations(object, rowIndex, sources) {
    var row = object.rows[rowIndex];
    var ids = Array.isArray(row && row.sources) ? row.sources : [];
    return ids.map(function (id) {
      return sources.find(function (source) { return source.id === id; }) || null;
    }).filter(Boolean);
  }

  /* Builds the exact packet for one audience. Returns {ok, html} or
     {ok:false, error}. Pure: the same inputs always give the same bytes, so
     the preview and the download cannot drift apart. */
  function buildPacket(state, object, sources, audienceId) {
    var audience = audienceById(state, audienceId);
    if (!audience) return { ok: false, error: 'Choose the audience this packet is for.' };
    var review = state.review[audienceId];
    if (!review) {
      return { ok: false, error: 'This packet is not reviewed for ' + audience.name + ' yet. Read the recipient view, then mark it reviewed.' };
    }

    var excerptList = excerptsFor(state, audienceId);

    /* Citation labels. Naming a source in the packet is its own approval:
       an excerpt approved from a source titled “Private note — …” exports
       only a neutral label unless the operator separately chose to name that
       source. Labels are assigned by the excerpt's position in the
       audience's evidence list, so the packet stays deterministic. */
    var citationLabels = new Map();
    excerptList.forEach(function (excerpt, index) {
      citationLabels.set(excerpt.id, excerpt.showSourceTitle === true
        ? text(excerpt.sourceTitle)
        : 'Evidence ' + (index + 1));
    });

    /* Re-verify every excerpt against its source right here, so a packet can
       never be built from state whose source has changed underneath it. */
    for (var e = 0; e < excerptList.length; e += 1) {
      var excerpt = excerptList[e];
      var source = sources.find(function (item) { return item.id === excerpt.sourceId; });
      if (!source) {
        return { ok: false, error: 'An approved excerpt no longer names a source in this revision, so the packet was not built.' };
      }
      var check = findInSource(source.text, excerpt.text);
      if (!check.ok) {
        return { ok: false, error: 'An approved excerpt no longer matches its source verbatim, so the packet was not built.' };
      }
    }

    /* A claim ships only when the recipient can substantiate it. A claim
       with shared text but no approved support renders as a neutral gap
       marker alone — never its own prose, which may be a paraphrase of
       private material. A claim with no shared text is omitted entirely. */
    var claims = [];
    var rows = Array.isArray(object.rows) ? object.rows : [];
    for (var i = 0; i < rows.length; i += 1) {
      if (!rowHasContent(object, i)) continue;
      var cells = visibleCells(state, object, i);
      if (!cells.length) continue;
      var support = supportExcerpt(state, i, audienceId);
      claims.push({
        cells: support ? cells : [],
        support: support ? { id: support.id, text: support.text, label: citationLabels.get(support.id) } : null,
        gap: !support
      });
    }
    if (!claims.length) {
      return { ok: false, error: 'No claim text is shared with ' + audience.name + ' yet, so the packet would be empty.' };
    }

    var title = state.allow.title === true && hasText(object.title) ? text(object.title) : PACKET_LABELS.fallbackTitle;
    var audienceName = text(audience.name);

    /* Every string that will enter the packet, guard-checked as a whole.
       A source title enters only through its separate naming approval. */
    var strings = [title, audienceName, PACKET_LABELS.fallbackTitle];
    excerptList.forEach(function (excerpt) {
      strings.push(excerpt.text, citationLabels.get(excerpt.id));
      if (excerpt.showSourceTitle === true) strings.push(excerpt.sourceTitle);
    });
    claims.forEach(function (claim) {
      claim.cells.forEach(function (cell) {
        strings.push(cell.value);
        if (cell.label) strings.push(cell.label);
      });
      if (claim.support) strings.push(claim.support.text, citationLabels.get(claim.support.id));
    });
    for (var s = 0; s < strings.length; s += 1) {
      if (containsSecret(strings[s])) {
        return { ok: false, error: 'A shareable string looks like a credential, so the packet was not built. Check the allowlist and the excerpts.' };
      }
    }

    var html = packetHtml({
      title: title,
      audienceName: audienceName,
      claims: claims,
      excerpts: excerptList.map(function (excerpt) {
        return { text: excerpt.text, label: citationLabels.get(excerpt.id) };
      })
    });
    return { ok: true, html: html, filename: exportFilename(state, object) };
  }

  /* The exported file's name is public or neutral: it carries the object
     title only when the operator allowed the title, never otherwise. */
  function exportFilename(state, object) {
    if (state && state.allow && state.allow.title === true && object && hasText(object.title)) {
      return 'audience-brief-' + slug(object.title) + '.html';
    }
    return 'audience-brief.html';
  }

  function packetHtml(data) {
    var out = [];
    out.push('<!DOCTYPE html>');
    out.push('<html lang="en">');
    out.push('<head>');
    out.push('<meta charset="utf-8">');
    out.push('<meta name="viewport" content="width=device-width, initial-scale=1">');
    out.push('<title>' + escapeHtml(data.title) + '</title>');
    out.push('<style>');
    out.push('body{font:16px/1.55 Georgia,serif;margin:0 auto;max-width:46rem;padding:2rem 1.25rem;color:#1c1c1c;background:#fff}');
    out.push('h1{font-size:1.55rem;line-height:1.25;margin:0 0 .35rem}');
    out.push('h2{font-size:1.05rem;letter-spacing:.06em;text-transform:uppercase;color:#555;margin:2.25rem 0 .75rem}');
    out.push('.from{color:#555;margin:0 0 1.75rem}');
    out.push('.claim{margin:0 0 1.5rem;padding-left:1rem;border-left:3px solid #ddd}');
    out.push('.cell{margin:0}');
    out.push('.cell-label{font:600 .72rem/1.4 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#666;display:block;margin:.35rem 0 0}');
    out.push('.support{margin:.5rem 0 0;font-size:.92rem;color:#333}');
    out.push('.support .from{display:inline;color:#666}');
    out.push('.gap{margin:.5rem 0 0;font-size:.92rem;color:#8a4b12;font-style:italic}');
    out.push('.excerpt{margin:0 0 1.25rem;padding-left:1rem;border-left:3px solid #ddd}');
    out.push('.excerpt q{quotes:"\\201C" "\\201D"}');
    out.push('.attribution{display:block;margin:.25rem 0 0;font:600 .72rem/1.4 system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#666}');
    out.push('</style>');
    out.push('</head>');
    out.push('<body>');
    out.push('<article>');
    out.push('<h1>' + escapeHtml(data.title) + '</h1>');
    out.push('<p class="from">' + escapeHtml(PACKET_LABELS.preparedFor) + ': ' + escapeHtml(data.audienceName) + '</p>');
    out.push('<h2>' + escapeHtml(PACKET_LABELS.claims) + '</h2>');
    data.claims.forEach(function (claim) {
      out.push('<div class="claim">');
      claim.cells.forEach(function (cell) {
        out.push('<p class="cell">');
        if (cell.label) {
          out.push('<span class="cell-label">' + escapeHtml(cell.label) + '</span>');
        }
        out.push(escapeHtml(cell.value));
        out.push('</p>');
      });
      if (claim.support) {
        out.push('<p class="support">' + escapeHtml(PACKET_LABELS.from) + ' ' + escapeHtml(claim.support.label)
          + ': <q>' + escapeHtml(claim.support.text) + '</q></p>');
      } else {
        /* An uncovered conclusion: the neutral gap marker alone. No claim
           prose travels without approved support behind it. */
        out.push('<p class="gap">' + escapeHtml(PACKET_LABELS.gap) + '</p>');
      }
      out.push('</div>');
    });
    out.push('<h2>' + escapeHtml(PACKET_LABELS.evidence) + '</h2>');
    data.excerpts.forEach(function (excerpt) {
      out.push('<div class="excerpt"><p class="cell"><q>' + escapeHtml(excerpt.text) + '</q></p>'
        + '<span class="attribution">' + escapeHtml(PACKET_LABELS.from) + ' ' + escapeHtml(excerpt.label) + '</span></div>');
    });
    out.push('</article>');
    out.push('</body>');
    out.push('</html>');
    return out.join('\n') + '\n';
  }

  // ---------------------------------------------------------------------------
  // Registry plumbing
  // ---------------------------------------------------------------------------

  function registry() {
    return root.CanvasInteractions && typeof root.CanvasInteractions.register === 'function' ? root.CanvasInteractions : null;
  }

  function makeButton(label, onclick) {
    var api = root.CanvasInteractions;
    if (api && typeof api.button === 'function') {
      return api.button(label, onclick);
    }
    var button = el('button', { type: 'button', class: 'ab-btn', on: { click: onclick } }, label);
    return button;
  }

  function makeSelect(label, options, initial, onchange) {
    var api = root.CanvasInteractions;
    if (api && typeof api.select === 'function') {
      return api.select(label, options, initial, onchange);
    }
    var select = el('select', {
      class: 'ab-select',
      'aria-label': label,
      on: { change: function (event) { onchange(event.target.value); } }
    }, options.map(function (option) {
      var node = el('option', { value: option.value }, option.label);
      if (option.value === initial) node.selected = true;
      return node;
    }));
    return select;
  }

  /* The registry wrapper is opaque: its inner structure and committed value
     are implementation-specific, so the feature never queries into it. A
     select's choice is captured through its onchange (seeded with the same
     initial the helper was given); as a last resort a wrapper that exposes a
     plain `value` string may be read directly. */
  function readSelectValue(value, wrapper) {
    if (typeof value === 'string' && value) return value;
    if (value && value.target && typeof value.target.value === 'string' && value.target.value) return value.target.value;
    if (wrapper && typeof wrapper.value === 'string' && wrapper.value) return wrapper.value;
    return '';
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function available(ctx) {
    return Boolean(
      ctx && ctx.record && ctx.rev && ctx.object &&
      Array.isArray(ctx.object.fields) &&
      Array.isArray(ctx.object.rows)
    );
  }

  function render(ctx, container) {
    if (!available(ctx)) return;
    var state = stateFor(ctx.rev);
    var sources = sourcesOf(ctx.rev, ctx);
    var object = ctx.object;
    var panel = el('section', { class: 'ab', 'aria-label': 'Audience brief' });
    var rerender = function () {
      clearNode(container);
      render(ctx, container);
    };

    panel.appendChild(el('p', { class: 'ab-hint' },
      'Build a recipient view from explicitly shared content only. The export is a local file; nothing is sent.'));

    /* --- Audience segmented control ---------------------------------- */
    var group = el('div', { class: 'ab-segments', role: 'radiogroup', 'aria-label': 'Audience' });
    var current = selectedAudience(state);
    state.audiences.forEach(function (audience) {
      var input = el('input', {
        type: 'radio', name: 'ab-audience', class: 'ab-segment-input',
        value: audience.id, checked: audience.id === current
      });
      input.addEventListener('change', function () {
        state.lastAudienceId = audience.id;
        ctx.persist();
        rerender();
      });
      group.appendChild(el('label', { class: 'ab-segment' }, input,
        el('span', { class: 'ab-segment-label' }, audience.name)));
    });
    panel.appendChild(group);

    if (!state.audiences.length) {
      panel.appendChild(el('p', { class: 'ab-hint' }, 'Name the audience that will read this brief to begin.'));
    }

    /* --- Add audience -------------------------------------------------- */
    var nameInput = el('input', {
      type: 'text', class: 'ab-input', maxlength: String(MAX_AUDIENCE_NAME),
      placeholder: 'Audience name, e.g. Director', 'aria-label': 'New audience name'
    });
    nameInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); addAudience(); }
    });
    var addRow = el('div', { class: 'ab-row' }, nameInput,
      makeButton('Add audience', function () { addAudience(); }));
    panel.appendChild(addRow);

    function addAudience() {
      var name = collapse(nameInput.value).slice(0, MAX_AUDIENCE_NAME);
      if (!name) { setStatus('Type a name for the audience first.'); return; }
      if (state.audiences.some(function (item) { return collapse(item.name).toLowerCase() === name.toLowerCase(); })) {
        setStatus('That audience is already here.'); return;
      }
      if (state.audiences.length >= MAX_AUDIENCES) { setStatus('The list of audiences is full for one brief.'); return; }
      if (containsSecret(name)) { setStatus('That name looks like a credential, so it was not added.'); return; }
      state.audiences.push({ id: uid(), name: name });
      state.lastAudienceId = state.audiences[state.audiences.length - 1].id;
      ctx.persist();
      rerender();
    }

    /* --- Audience-scoped view ------------------------------------------ */
    var audience = audienceById(state, current);
    var notice = function (message) { setStatus(message); };
    if (audience) {
      panel.appendChild(buildEvidencePopover(state, sources, audience, rerender));
      panel.appendChild(buildClaims(state, ctx, object, sources, audience, rerender));
      panel.appendChild(buildExcerptEditor(state, ctx, sources, state.audiences, notice, rerender));
      panel.appendChild(buildHeadingAllows(state, ctx, object, notice, rerender));
      panel.appendChild(buildReviewExport(state, ctx, object, sources, audience, notice, rerender));
    } else {
      panel.appendChild(el('p', { class: 'ab-hint' },
        'Nothing is shared yet. Every title, label, claim and piece of evidence stays private until you allow it.'));
    }

    /* --- Status line ---------------------------------------------------- */
    var status = el('p', { class: 'ab-status', role: 'status', 'aria-live': 'polite' });
    panel.appendChild(status);
    function setStatus(message) { status.textContent = message || ''; }

    container.appendChild(panel);
  }

  function selectedAudience(state) {
    if (state.lastAudienceId && audienceById(state, state.lastAudienceId)) return state.lastAudienceId;
    return state.audiences.length ? state.audiences[state.audiences.length - 1].id : null;
  }

  /* --- Popover: what evidence this audience can see -------------------- */

  function buildEvidencePopover(state, sources, audience, rerender) {
    var wrapper = el('div', { class: 'ab-popover-host' });
    var pop = el('div', {
      class: 'ab-popover', id: 'ab-evidence-popover', hidden: true,
      role: 'group', 'aria-label': 'Evidence available to ' + audience.name, tabindex: '-1'
    });
    var list = excerptsFor(state, audience.id);
    if (!list.length) {
      pop.appendChild(el('p', { class: 'ab-popover-empty' }, 'No evidence is shared with ' + audience.name + ' yet.'));
    } else {
      list.forEach(function (excerpt) {
        pop.appendChild(el('blockquote', { class: 'ab-popover-quote' },
          el('p', { class: 'ab-popover-text', text: excerpt.text }),
          el('span', { class: 'ab-popover-attribution' }, 'From ' + excerpt.sourceTitle)));
      });
    }
    /* A disclosure toggle, not a data-changing action: a native button keeps
       aria-expanded and focus return without probing the registry wrapper. */
    var buttonNode = el('button', {
      type: 'button', class: 'ab-btn',
      'aria-expanded': 'false', 'aria-controls': 'ab-evidence-popover'
    }, 'Evidence available to ' + audience.name);
    buttonNode.addEventListener('click', function () { toggle(); });
    function toggle() {
      var opening = pop.hasAttribute('hidden');
      if (opening) {
        pop.removeAttribute('hidden');
        buttonNode.setAttribute('aria-expanded', 'true');
        pop.focus();
      } else {
        pop.setAttribute('hidden', '');
        buttonNode.setAttribute('aria-expanded', 'false');
        buttonNode.focus();
      }
    }
    pop.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        pop.setAttribute('hidden', '');
        buttonNode.setAttribute('aria-expanded', 'false');
        buttonNode.focus();
      }
    });
    wrapper.appendChild(buttonNode);
    wrapper.appendChild(pop);
    return wrapper;
  }

  /* --- Claims: each row, its shareable text and its support ------------ */

  function buildClaims(state, ctx, object, sources, audience, rerender) {
    var box = el('div', { class: 'ab-claims' });
    box.appendChild(el('h3', { class: 'ab-heading' }, 'Claims in this brief'));
    var rows = Array.isArray(object.rows) ? object.rows : [];
    var fields = Array.isArray(object.fields) ? object.fields : [];
    var shown = 0;

    rows.forEach(function (row, rowIndex) {
      if (!rowHasContent(object, rowIndex)) return;
      shown += 1;
      var cells = Array.isArray(row.cells) ? row.cells : [];
      var perRow = state.allow.cells[rowIndex] || {};
      var item = el('div', { class: 'ab-claim' });

      item.appendChild(el('p', { class: 'ab-claim-number' }, 'Claim ' + shown));

      fields.forEach(function (field, index) {
        var name = text(field);
        var value = text(cells[index]);
        if (!hasText(value)) return;
        var line = el('div', { class: 'ab-claim-cell' });
        if (hasText(name)) {
          line.appendChild(el('span', { class: 'ab-claim-label' }, name));
        }
        line.appendChild(el('span', { class: 'ab-claim-value' }, value));
        if (ctx.editable) {
          var allowText = 'Share this text with ' + audience.name + (hasText(name) ? ' (' + name + ')' : ' (unlabeled cell)');
          var check = el('input', {
            type: 'checkbox', class: 'ab-check', 'aria-label': allowText,
            checked: perRow[index] === true
          });
          check.addEventListener('change', function () {
            state.allow.cells[rowIndex] = state.allow.cells[rowIndex] || {};
            if (check.checked) state.allow.cells[rowIndex][index] = true;
            else delete state.allow.cells[rowIndex][index];
            invalidateReview(state);
            ctx.persist();
            rerender();
          });
          line.appendChild(el('label', { class: 'ab-allow' }, check,
            el('span', { class: 'ab-allow-text' }, 'Share')));
        }
        item.appendChild(line);
      });

      /* Support: what the row cites, and whether the audience can see it. */
      var cited = rowCitations(object, rowIndex, sources);
      var visible = supportExcerpt(state, rowIndex, audience.id);
      var statusLine = el('p', { class: 'ab-claim-status' });
      if (visible) {
        statusLine.appendChild(el('span', { class: 'ab-chip ok' }, 'Supported by an approved excerpt'));
      } else if (cited.length) {
        statusLine.appendChild(el('span', { class: 'ab-chip warn' }, 'Gap for ' + audience.name
          + ' — cites ' + cited.map(function (source) { return source.title; }).join(', ')
          + ', which is not shared'));
      } else {
        statusLine.appendChild(el('span', { class: 'ab-chip warn' }, 'Gap for ' + audience.name + ' — no evidence shared'));
      }
      item.appendChild(statusLine);

      if (ctx.editable) {
        var options = excerptsFor(state, audience.id).map(function (excerpt) {
          return {
            value: excerpt.id,
            label: 'Excerpt from ' + excerpt.sourceTitle + ': ' + collapse(excerpt.text).slice(0, 60) + (collapse(excerpt.text).length > 60 ? '…' : '')
          };
        });
        var support = supportExcerpt(state, rowIndex, audience.id);
        var select = makeSelect(
          'Support for claim ' + shown + ' as seen by ' + audience.name,
          [{ value: '', label: 'No shared support (gap)' }].concat(options),
          support ? support.id : '',
          function (value) {
            state.support[audience.id] = state.support[audience.id] || {};
            if (value) state.support[audience.id][rowIndex] = value;
            else delete state.support[audience.id][rowIndex];
            invalidateReview(state);
            ctx.persist();
            rerender();
          }
        );
        var selectRow = el('div', { class: 'ab-row' },
          el('span', { class: 'ab-select-label' }, 'Support:'),
          select);
        item.appendChild(selectRow);
      }
      box.appendChild(item);
    });

    if (!shown) {
      box.appendChild(el('p', { class: 'ab-hint' }, 'This object has no claim rows yet.'));
    }
    return box;
  }

  /* --- Approved excerpts ------------------------------------------------ */

  function buildExcerptEditor(state, ctx, sources, audiences, notice, rerender) {
    if (!ctx.editable) {
      var readBox = el('div', { class: 'ab-excerpts' });
      readBox.appendChild(el('h3', { class: 'ab-heading' }, 'Approved excerpts'));
      readBox.appendChild(el('p', { class: 'ab-hint' }, String(state.allow.excerpts.length) + ' approved excerpt' + (state.allow.excerpts.length === 1 ? '' : 's') + ' on this revision.'));
      return readBox;
    }
    var box = el('div', { class: 'ab-excerpts' });
    box.appendChild(el('h3', { class: 'ab-heading' }, 'Approve an excerpt'));

    var sourceOptions = sources.map(function (source) {
      return { value: source.id, label: source.title + (source.origin === 'row' ? ' (excerpt)' : '') };
    });
    /* The chosen source is captured through onchange (seeded with the same
       initial the helper got), never by reaching into the wrapper. */
    var selectedSourceId = sourceOptions.length ? sourceOptions[0].value : '';
    var sourceSelect = makeSelect('Evidence source',
      sourceOptions.length ? sourceOptions : [{ value: '', label: 'No source available' }],
      selectedSourceId,
      function (value) { selectedSourceId = readSelectValue(value, null) || selectedSourceId; });
    var quoteInput = el('textarea', {
      class: 'ab-textarea', rows: '3', maxlength: String(MAX_EXCERPT_LENGTH),
      'aria-label': 'Exact excerpt text', placeholder: 'Type the exact words from the source…'
    });
    var audienceChecks = audiences.map(function (audience) {
      var check = el('input', {
        type: 'checkbox', class: 'ab-check', checked: false,
        'aria-label': 'Visible to ' + audience.name
      });
      return { audience: audience, node: check, label: el('label', { class: 'ab-allow' }, check, el('span', { class: 'ab-allow-text' }, audience.name)) };
    });
    /* Naming the source in the packet is a separate approval from sharing
       its words: unchecked, the excerpt carries a neutral citation label. */
    var nameSourceCheck = el('input', {
      type: 'checkbox', class: 'ab-check', checked: false,
      'aria-label': 'Name the source in the packet'
    });
    var checkRow = el('div', { class: 'ab-row ab-wrap' });
    audienceChecks.forEach(function (entry) { checkRow.appendChild(entry.label); });
    var localStatus = el('p', { class: 'ab-status', role: 'status' });

    box.appendChild(el('div', { class: 'ab-row' },
      el('span', { class: 'ab-select-label' }, 'Source:'), sourceSelect));
    box.appendChild(quoteInput);
    box.appendChild(checkRow);
    box.appendChild(el('label', { class: 'ab-allow' }, nameSourceCheck,
      el('span', { class: 'ab-allow-text' }, 'Name the source in the packet')));
    box.appendChild(makeButton('Approve excerpt', function () { approve(); }));
    box.appendChild(localStatus);

    function approve() {
      var sourceId = readSelectValue(undefined, sourceSelect) || selectedSourceId;
      var source = sources.find(function (item) { return item.id === sourceId; });
      if (!source) { localStatus.textContent = 'Choose the source the excerpt comes from.'; return; }
      var quote = text(quoteInput.value).trim();
      if (!quote) { localStatus.textContent = 'Type the exact text to approve.'; return; }
      if (quote.length > MAX_EXCERPT_LENGTH) { localStatus.textContent = 'The excerpt is too long; approve a shorter passage.'; return; }
      if (containsSecret(quote)) { localStatus.textContent = 'That text looks like a credential, so it was not approved.'; return; }
      var check = findInSource(source.text, quote);
      if (!check.ok) { localStatus.textContent = check.error; return; }
      var audienceIds = audienceChecks.filter(function (entry) { return entry.node.checked; }).map(function (entry) { return entry.audience.id; });
      if (!audienceIds.length) { localStatus.textContent = 'Choose at least one audience that may see this excerpt.'; return; }
      if (state.allow.excerpts.length >= MAX_EXCERPTS) { localStatus.textContent = 'The allowlist is full for this revision.'; return; }
      state.allow.excerpts.push({
        id: uid(),
        sourceId: source.id,
        sourceTitle: source.title,
        text: quote,
        audienceIds: audienceIds,
        showSourceTitle: nameSourceCheck.checked === true
      });
      invalidateReview(state);
      ctx.persist();
      rerender();
    }

    var list = el('div', { class: 'ab-excerpt-list' });
    if (!state.allow.excerpts.length) {
      list.appendChild(el('p', { class: 'ab-hint' }, 'No excerpt is approved on this revision yet.'));
    }
    state.allow.excerpts.forEach(function (excerpt) {
      var item = el('div', { class: 'ab-excerpt' });
      item.appendChild(el('p', { class: 'ab-popover-text', text: excerpt.text }));
      item.appendChild(el('span', { class: 'ab-popover-attribution' },
        excerpt.showSourceTitle === true
          ? 'Named in packet as “' + excerpt.sourceTitle + '” — visible to ' + excerptAudienceNames(state, excerpt).join(', ')
          : 'Neutral citation — visible to ' + excerptAudienceNames(state, excerpt).join(', ')));
      if (ctx.editable) {
        var remove = el('button', {
          type: 'button', class: 'ab-btn ab-btn-small',
          'aria-label': 'Remove excerpt from ' + excerpt.sourceTitle
        }, 'Remove');
        remove.addEventListener('click', function () {
          state.allow.excerpts = state.allow.excerpts.filter(function (entry) { return entry.id !== excerpt.id; });
          invalidateReview(state);
          ctx.persist();
          rerender();
        });
        item.appendChild(remove);
      }
      list.appendChild(item);
    });
    box.appendChild(list);
    return box;
  }

  /* audienceNames is not part of the stored excerpt shape; compute it. */
  function excerptAudienceNames(state, excerpt) {
    return (excerpt.audienceIds || []).map(function (id) {
      var audience = audienceById(state, id);
      return audience ? audience.name : id;
    });
  }

  /* --- Heading and label allowlist -------------------------------------- */

  function buildHeadingAllows(state, ctx, object, notice, rerender) {
    if (!ctx.editable) {
      return el('div', { class: 'ab-headings' },
        el('h3', { class: 'ab-heading' }, 'Shared headings and labels'),
        el('p', { class: 'ab-hint' }, 'Read-only view: the allowlist can be changed in edit mode.'));
    }
    var box = el('div', { class: 'ab-headings' });
    box.appendChild(el('h3', { class: 'ab-heading' }, 'Shared headings and labels'));

    var titleCheck = el('input', {
      type: 'checkbox', class: 'ab-check',
      'aria-label': 'Share the brief title', checked: state.allow.title === true
    });
    titleCheck.addEventListener('change', function () {
      state.allow.title = titleCheck.checked;
      invalidateReview(state);
      ctx.persist();
      rerender();
    });
    box.appendChild(el('label', { class: 'ab-allow ab-allow-titled' }, titleCheck,
      el('span', { class: 'ab-allow-text' }, 'Share the brief title'
        + (hasText(object.title) ? ': ' + collapse(object.title) : ''))));

    var fields = Array.isArray(object.fields) ? object.fields : [];
    fields.forEach(function (field) {
      var name = text(field);
      if (!hasText(name)) return;
      var check = el('input', {
        type: 'checkbox', class: 'ab-check',
        'aria-label': 'Share the label ' + name, checked: state.allow.fields[name] === true
      });
      check.addEventListener('change', function () {
        if (check.checked) {
          if (containsSecret(name)) {
            if (typeof notice === 'function') notice('The label “' + name + '” looks like a credential, so it stays private.');
            rerender();
            return;
          }
          state.allow.fields[name] = true;
        } else {
          delete state.allow.fields[name];
        }
        invalidateReview(state);
        ctx.persist();
        rerender();
      });
      box.appendChild(el('label', { class: 'ab-allow' }, check,
        el('span', { class: 'ab-allow-text' }, 'Label: ' + name)));
    });
    return box;
  }

  /* --- Review and export ------------------------------------------------- */

  function buildReviewExport(state, ctx, object, sources, audience, notice, rerender) {
    var box = el('div', { class: 'ab-export' });
    box.appendChild(el('h3', { class: 'ab-heading' }, 'Review and export'));

    var status = el('p', { class: 'ab-status', role: 'status', 'aria-live': 'polite' });
    var reviewed = Boolean(state.review[audience.id]);

    if (ctx.editable) {
      var reviewLine = el('p', { class: 'ab-status' }, reviewed
        ? 'Reviewed for ' + audience.name + '. The export is built from the allowlist as it stands now.'
        : 'Not reviewed for ' + audience.name + ' yet.');
      box.appendChild(reviewLine);
      box.appendChild(makeButton('Mark reviewed for ' + audience.name, function () {
        state.review[audience.id] = { at: nowIso(), revAt: text(ctx.rev.at) };
        ctx.persist();
        rerender();
      }));
      var previewButton = makeButton('Preview exact export', function () { preview(); });
      var downloadButton = makeButton('Download packet (.html)', function () { download(); });
      var previewHolder = el('div', { class: 'ab-preview' });
      box.appendChild(el('div', { class: 'ab-row' }, previewButton, downloadButton));
      box.appendChild(previewHolder);
      box.appendChild(status);
    } else {
      box.appendChild(el('p', { class: 'ab-hint' },
        reviewed ? 'Reviewed for ' + audience.name + '. The export is available in edit mode.' : 'Not reviewed for ' + audience.name + ' yet.'));
      box.appendChild(status);
      return box;
    }

    function build() {
      return buildPacket(state, ctx.object, sourcesOf(ctx.rev, ctx), audience.id);
    }

    function preview() {
      var result = build();
      if (!result.ok) { status.textContent = result.error; clearNode(previewHolder); return; }
      clearNode(previewHolder);
      var frame = el('iframe', {
        class: 'ab-frame', title: 'Exact export preview for ' + audience.name,
        sandbox: '', srcdoc: result.html
      });
      previewHolder.appendChild(frame);
      status.textContent = 'The preview is the exact bytes the download carries.';
    }

    function download() {
      var result = build();
      if (!result.ok) { status.textContent = result.error; return; }
      status.textContent = 'Packet saved locally. Nothing was sent.';
      if (typeof Blob === 'undefined' || typeof document === 'undefined') return;
      var blob = new Blob([result.html], { type: 'text/html' });
      var url = URL.createObjectURL(blob);
      var anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = result.filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    return box;
  }

  // ---------------------------------------------------------------------------
  // Optional hooks
  // ---------------------------------------------------------------------------

  /* Any cell edit can change content the packet is built from, so review
     cannot survive it. */
  function onEdit(ctx, change) {
    if (!ctx || !ctx.rev) return;
    var state = stateFor(ctx.rev);
    if (Object.keys(state.review).length) {
      invalidateReview(state);
      if (typeof ctx.persist === 'function') ctx.persist();
    }
    return change;
  }

  /* A new revision starts private again. Only the audience names — labels the
     operator typed, not evidence or permissions — are carried forward. */
  function onRevision(ctx, previousRevision) {
    if (!ctx || !ctx.rev) return;
    var state = stateFor(ctx.rev);
    var previous = previousRevision && previousRevision.interactions && previousRevision.interactions[ID];
    if (!previous || !Array.isArray(previous.audiences)) return;
    previous.audiences.forEach(function (audience) {
      if (!audience || !hasText(audience.name)) return;
      if (state.audiences.some(function (item) { return collapse(item.name).toLowerCase() === collapse(audience.name).toLowerCase(); })) return;
      if (state.audiences.length >= MAX_AUDIENCES) return;
      state.audiences.push({ id: uid(), name: collapse(audience.name).slice(0, MAX_AUDIENCE_NAME) });
    });
    if (typeof ctx.persist === 'function') ctx.persist();
  }

  // ---------------------------------------------------------------------------
  // Registration and exports
  // ---------------------------------------------------------------------------

  var feature = {
    id: ID,
    title: 'Audience brief',
    available: available,
    render: render,
    onEdit: onEdit,
    onRevision: onRevision
  };

  /* Small helpers the excerpt list needs after the state has been read back
     from storage; exposed for the tests and for the registry. */
  function excerptNames(state, excerpt) {
    return excerptAudienceNames(state, excerpt);
  }

  var api = {
    id: ID,
    feature: feature,
    stateFor: stateFor,
    defaultState: defaultState,
    buildPacket: buildPacket,
    exportFilename: exportFilename,
    packetHtml: packetHtml,
    containsSecret: containsSecret,
    findInSource: findInSource,
    sourcesOf: sourcesOf,
    excerptsFor: excerptsFor,
    supportExcerpt: supportExcerpt,
    invalidateReview: invalidateReview,
    excerptAudienceNames: excerptAudienceNames,
    excerptNames: excerptNames,
    PACKET_LABELS: PACKET_LABELS
  };

  if (root && typeof root === 'object') root.AudienceBrief = api;

  var api2 = registry();
  if (api2) api2.register(feature);

  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
