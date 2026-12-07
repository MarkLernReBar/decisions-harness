/* Workspace — the main screen.
 *
 * One endpoint: POST /api/work, answered as JSON lines.
 *   { type: 'status', message }
 *   { type: 'answer', text, object, citations }
 *   { type: 'error', message }
 *
 * A WorkObject is
 *   { title, kind, fields[], rows[{ cells[], sources[] }], notes[],
 *     blocks[{ view, title, fields[] }] }
 * where a block is a model-chosen view of named fields on the same rows.
 *
 * Everything the model or the user supplies is inserted as text, never as
 * HTML. No generated code is executed. Validation belongs to the service;
 * this page only refuses to draw what it cannot read, and says so.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'workspace.v1';
  var MAX_TURNS_SENT = 8;
  var MAX_REVISIONS = 20;
  var VIEWS = ['table', 'cards', 'document', 'metrics'];
  var VIEW_LABEL = { table: 'Table', cards: 'Cards', document: 'Document', metrics: 'Metrics' };

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  /* Same breakpoint as evidence-inspector.css: below it the row evidence is a bottom sheet. */
  var sheetQuery = window.matchMedia('(max-width: 560px)');

  var dom = {
    health: document.getElementById('health'),
    healthText: document.getElementById('health-text'),
    library: document.getElementById('library'),
    libraryCount: document.getElementById('library-count'),
    libraryList: document.getElementById('library-list'),
    banner: document.getElementById('banner'),
    bannerText: document.getElementById('banner-text'),
    bannerDismiss: document.getElementById('banner-dismiss'),
    composer: document.getElementById('composer'),
    prompt: document.getElementById('prompt'),
    ask: document.getElementById('ask'),
    askExample: document.getElementById('ask-example'),
    stop: document.getElementById('stop'),
    formStatus: document.getElementById('form-status'),
    composerHint: document.getElementById('composer-hint'),
    continueRow: document.getElementById('continue-row'),
    continueText: document.getElementById('continue-text'),
    toggleContinue: document.getElementById('toggle-continue'),
    materials: document.getElementById('materials'),
    sourceCount: document.getElementById('source-count'),
    sourceSummary: document.getElementById('source-summary'),
    recordScope: document.getElementById('record-scope'),
    recordScopeChip: document.getElementById('record-scope-chip'),
    recordScopeLabel: document.getElementById('record-scope-label'),
    recordScopeClear: document.getElementById('record-scope-clear'),
    recordScopePanel: document.getElementById('record-scope-panel'),
    recordScopeName: document.getElementById('record-scope-name'),
    recordScopeExcerpt: document.getElementById('record-scope-excerpt'),
    recordScopeAll: document.getElementById('record-scope-all'),
    sourceList: document.getElementById('source-list'),
    sourcesEmpty: document.getElementById('sources-empty'),
    clearSources: document.getElementById('clear-sources'),
    attach: document.getElementById('attach'),
    file: document.getElementById('file'),
    pasteToggle: document.getElementById('paste-toggle'),
    pastePanel: document.getElementById('paste-panel'),
    paste: document.getElementById('paste'),
    addPaste: document.getElementById('add-paste'),
    pasteCancel: document.getElementById('paste-cancel'),
    status: document.getElementById('status'),
    statusText: document.getElementById('status-text'),
    reply: document.getElementById('reply'),
    replyScope: document.getElementById('reply-scope'),
    replyText: document.getElementById('reply-text'),
    citations: document.getElementById('citations'),
    objectHost: document.getElementById('object-host'),
    empty: document.getElementById('empty'),
    turns: document.getElementById('turns'),
    turnsCount: document.getElementById('turns-count'),
    turnsList: document.getElementById('turns-list'),
    copyDialog: document.getElementById('copy-dialog'),
    copyTitle: document.getElementById('copy-title'),
    copyHint: document.getElementById('copy-hint'),
    copyActions: document.getElementById('copy-actions'),
    copyText: document.getElementById('copy-text'),
    skills: document.getElementById('skills'),
    skillsCount: document.getElementById('skills-count'),
    skillsPanel: document.getElementById('skills-panel'),
    skillList: document.getElementById('skill-list'),
    skillsEmpty: document.getElementById('skills-empty'),
    skillsStatus: document.getElementById('skills-status'),
    skillImport: document.getElementById('skill-import'),
    skillFile: document.getElementById('skill-file'),
    skillRun: document.getElementById('skill-run'),
    skillRunName: document.getElementById('skill-run-name'),
    skillRunHint: document.getElementById('skill-run-hint'),
    skillRunStop: document.getElementById('skill-run-stop'),
    skillDialog: document.getElementById('skill-dialog'),
    skillDialogTitle: document.getElementById('skill-dialog-title'),
    skillDialogHint: document.getElementById('skill-dialog-hint'),
    skillTeachState: document.getElementById('skill-teach-state'),
    skillCorrection: document.getElementById('skill-correction'),
    skillDraftingState: document.getElementById('skill-drafting-state'),
    skillDraftingText: document.getElementById('skill-drafting-text'),
    skillReviewState: document.getElementById('skill-review-state'),
    skillWarning: document.getElementById('skill-warning'),
    skillTaskBlock: document.getElementById('skill-task-block'),
    skillOriginalTask: document.getElementById('skill-original-task'),
    skillOriginLabel: document.getElementById('skill-origin-label'),
    skillOriginal: document.getElementById('skill-original'),
    skillOriginNote: document.getElementById('skill-origin-note'),
    skillName: document.getElementById('skill-name'),
    skillInstructions: document.getElementById('skill-instructions'),
    skillOutcomesField: document.getElementById('skill-outcomes-field'),
    skillOutcomes: document.getElementById('skill-outcomes'),
    skillAddOutcome: document.getElementById('skill-add-outcome'),
    skillStatus: document.getElementById('skill-status'),
    skillCancel: document.getElementById('skill-cancel'),
    skillRedraft: document.getElementById('skill-redraft'),
    skillDiscard: document.getElementById('skill-discard'),
    skillDraft: document.getElementById('skill-draft'),
    skillSave: document.getElementById('skill-save')
  };

  var state = {
    sources: [],
    turns: [],
    records: [],
    activeId: null,
    continueId: null,
    reply: null,
    draft: '',
    pendingRequest: null,
    sample: null,
    busy: false,
    controller: null,
    status: '',
    evidenceRow: -1,
    /* A question about one row of the open work: {recordId, label, text}. */
    recordScope: null,
    tableOverride: new Set(),
    storageWarned: false,
    clearArmed: false,
    sdkAvailable: false,
    skills: [],
    skillRun: null,
    skillDialog: null,
    calc: { status: 'idle', module: null, error: '' }
  };

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  function el(tag, props) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'value' || key === 'readOnly' || key === 'checked' || key === 'disabled') node[key] = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key === 'on') {
          Object.keys(value).forEach(function (eventName) {
            node.addEventListener(eventName, value[eventName]);
          });
        } else if (key === 'html') {
          throw new Error('Refused: this page does not inject HTML.');
        } else {
          node.setAttribute(key, value === true ? '' : String(value));
        }
      });
    }
    append(node, Array.prototype.slice.call(arguments, 2));
    return node;
  }

  function append(node, children) {
    children.forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      if (Array.isArray(child)) { append(node, child); return; }
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    });
  }

  function uid(prefix) {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return prefix + '-' + window.crypto.randomUUID();
    }
    return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function clone(value) {
    if (typeof window.structuredClone === 'function') return window.structuredClone(value);
    return JSON.parse(JSON.stringify(value));
  }

  function text(value) {
    return typeof value === 'string' ? value : '';
  }

  function hasText(value) {
    return text(value).trim() !== '';
  }

  function fmtWhen(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function slug(value) {
    return text(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'object';
  }

  function countLabel(n, singular, plural) {
    return n + ' ' + (n === 1 ? singular : (plural || singular + 's'));
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments;
      window.clearTimeout(timer);
      timer = window.setTimeout(function () { fn.apply(null, args); }, wait);
    };
  }

  function activeRecord() {
    for (var i = 0; i < state.records.length; i += 1) {
      if (state.records[i].id === state.activeId) return state.records[i];
    }
    return null;
  }

  function currentRevision() {
    var record = activeRecord();
    if (!record || !record.revisions.length) return null;
    return record.revisions[record.revisionIndex] || record.revisions[record.revisions.length - 1];
  }

  /* ------------------------------------------------------------------ */
  /* Local storage                                                       */
  /* ------------------------------------------------------------------ */

  var persistNow = function () {
    var data = {
      version: 1,
      savedAt: new Date().toISOString(),
      records: state.records,
      skills: state.skills,
      session: {
        sources: state.sources,
        turns: state.turns,
        activeId: state.activeId,
        continueId: state.continueId,
        reply: state.reply,
        prompt: text(dom.prompt && dom.prompt.value),
        recordScope: state.recordScope,
        pendingRequest: state.pendingRequest,
        sample: state.sample
      }
    };
    /* setItem replaces the stored value only when it succeeds, so a refused
       save leaves the previous saved state in place. */
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      return true;
    } catch (error) {
      showBanner('This browser refused the save (' + (error && error.message ? error.message : 'unknown error') + '). The work on screen is not saved; the last saved state is still in this browser.', 'warn');
      return false;
    }
  };

  var persist = debounce(persistNow, 300);

  /* Saves made before column metadata existed have formulas but no columns.
     Rebuild only the entries a formula actually targets, so an object that is
     continued or validated on the next request still names them. */
  function restoreFormulaColumns(object) {
    if (!object || !Array.isArray(object.formulas) || !object.formulas.length) return object;
    if (Array.isArray(object.columns)) return object;
    var seen = new Set();
    var columns = [];
    object.formulas.forEach(function (formula) {
      if (!formula || typeof formula.field !== 'string' || seen.has(formula.field)) return;
      seen.add(formula.field);
      columns.push({ field: formula.field, kind: 'derived', basis: 'Calculated from the saved formula inputs.' });
    });
    if (columns.length) object.columns = columns;
    return object;
  }

  function sanitizeRecord(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
    if (!Array.isArray(raw.revisions)) return null;
    var revisions = raw.revisions.filter(function (rev) {
      return rev && rev.object && Array.isArray(rev.object.fields) && Array.isArray(rev.object.rows);
    }).map(function (rev) {
      var revision = {
        at: typeof rev.at === 'string' ? rev.at : new Date().toISOString(),
        prompt: text(rev.prompt),
        answer: text(rev.answer),
        citations: Array.isArray(rev.citations) ? rev.citations.filter(function (c) { return typeof c === 'string'; }) : [],
        sources: Array.isArray(rev.sources) ? mergeById(rev.sources) : [],
        object: restoreFormulaColumns(rev.object),
        notes: Array.isArray(rev.notes) ? rev.notes.map(String) : [],
        layoutChoice: rev.layoutChoice === true,
        edited: Boolean(rev.edited),
        interactions: interactionBuckets(rev.interactions)
      };
      /* A partial answer keeps what was not read, so it stays visible on reload. */
      var coverage = sanitizeCoverage(rev.coverage);
      if (coverage.length) revision.coverage = coverage;
      /* A result can outlive the rule that made it: the link keeps the
         approved wording, not a live reference to a possibly deleted skill. */
      var linked = normalizeRevisionSkill(rev.skill);
      if (linked) revision.skill = linked;
      return revision;
    });
    if (!revisions.length) return null;
    var index = Number.isInteger(raw.revisionIndex) ? raw.revisionIndex : revisions.length - 1;
    var sources = Array.isArray(raw.sources) ? mergeById(raw.sources) : [];
    return {
      id: raw.id,
      draft: text(raw.draft),
      layoutDismissed: text(raw.layoutDismissed),
      name: text(raw.name) || text(revisions[revisions.length - 1].object.title) || 'Untitled object',
      createdAt: text(raw.createdAt) || new Date().toISOString(),
      updatedAt: text(raw.updatedAt) || text(raw.createdAt) || new Date().toISOString(),
      sources: sources,
      sample: raw.sample === true || sources.some(function (source) { return source.origin === 'sample'; }),
      sampleLabel: text(raw.sampleLabel),
      turns: Array.isArray(raw.turns) ? raw.turns.filter(function (t) {
        return t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string';
      }) : [],
      revisions: revisions,
      revisionIndex: Math.max(0, Math.min(index, revisions.length - 1)),
      interactions: interactionBuckets(raw.interactions)
    };
  }

  /* Metadata for canvas interactions is additive and JSON-only. Without the
     shared registry script, there is nothing to keep, so buckets are empty. */
  function interactionBuckets(raw) {
    var registry = window.CanvasInteractions;
    return registry && typeof registry.sanitizeBuckets === 'function' ? registry.sanitizeBuckets(raw) : {};
  }

  /* Which parts of a request the answer could not cover: unavailable,
     truncated or missing-field notes, kept as short plain text. */
  function sanitizeCoverage(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (note) {
      return note && typeof note === 'object' && typeof note.kind === 'string';
    }).map(function (note) {
      return {
        kind: text(note.kind),
        id: text(note.id),
        reason: text(note.reason),
        message: text(note.message),
        repair: text(note.repair)
      };
    });
  }

  /* A sample run keeps the material and draft it displaced, so leaving the
     example puts the operator back exactly where they were. */
  function sanitizeSample(raw) {
    if (!raw || typeof raw !== 'object' || raw.active !== true) return null;
    var restore = raw.restore && typeof raw.restore === 'object' ? raw.restore : {};
    var reply = restore.reply && typeof restore.reply.text === 'string'
      ? {
        text: restore.reply.text,
        citations: Array.isArray(restore.reply.citations)
          ? restore.reply.citations.filter(function (id) { return typeof id === 'string'; })
          : [],
        sources: Array.isArray(restore.reply.sources) ? mergeById(restore.reply.sources) : []
      }
      : null;
    return {
      active: true,
      jobId: text(raw.jobId),
      label: text(raw.label) || 'Fictional example',
      request: text(raw.request),
      sourceId: text(raw.sourceId),
      recordId: text(raw.recordId),
      baselineSourceIds: Array.isArray(raw.baselineSourceIds)
        ? raw.baselineSourceIds.filter(function (id) { return typeof id === 'string'; })
        : [],
      restore: {
        prompt: text(restore.prompt),
        sources: Array.isArray(restore.sources) ? mergeById(restore.sources) : [],
        turns: Array.isArray(restore.turns) ? restore.turns.filter(function (turn) {
          return turn && (turn.role === 'user' || turn.role === 'assistant') && typeof turn.content === 'string';
        }) : [],
        reply: reply,
        activeId: text(restore.activeId) || null,
        continueId: text(restore.continueId) || null
      }
    };
  }

  function skillsApi() {
    var api = window.SkillsClient;
    return api && typeof api.readSkill === 'function' ? api : null;
  }

  function normalizeStoredSkill(raw) {
    var api = skillsApi();
    return api ? api.normalizeStoredSkill(raw) : null;
  }

  function normalizeRevisionSkill(raw) {
    var api = skillsApi();
    return api ? api.normalizeRevisionSkill(raw) : null;
  }

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (error) { return; }
    if (!raw) return;
    var data;
    try { data = JSON.parse(raw); } catch (error) {
      showBanner('The saved workspace could not be read, so this session started empty.', 'warn');
      return;
    }
    if (!data || data.version !== 1) return;
    state.records = Array.isArray(data.records) ? data.records.map(sanitizeRecord).filter(Boolean) : [];
    var seenSkillIds = new Set();
    var rawSkills = Array.isArray(data.skills) ? data.skills : [];
    state.skills = rawSkills.map(normalizeStoredSkill)
      .filter(function (skill) {
        if (!skill || seenSkillIds.has(skill.id)) return false;
        seenSkillIds.add(skill.id);
        return true;
      });
    if (rawSkills.length > state.skills.length) {
      showBanner('Some saved skills could not be read and were left out. Saved results are unchanged.', 'warn');
    }
    var session = data.session || {};
    state.sources = Array.isArray(session.sources) ? mergeById(session.sources) : [];
    state.turns = Array.isArray(session.turns) ? session.turns.filter(function (t) {
      return t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string';
    }) : [];
    state.activeId = typeof session.activeId === 'string' ? session.activeId : null;
    state.continueId = typeof session.continueId === 'string' ? session.continueId : null;
    state.reply = session.reply && typeof session.reply.text === 'string' ? session.reply : null;
    state.draft = text(session.prompt);
    state.recordScope = sanitizeRecordScope(session.recordScope);
    var interrupted = session.pendingRequest;
    if (interrupted && hasText(interrupted.prompt)) {
      if (!state.draft) state.draft = interrupted.prompt;
      var priorSkill = state.skills.find(function (skill) { return skill.id === interrupted.skillId && !skill.disabled; });
      if (priorSkill && state.draft.trim() === interrupted.prompt.trim()) state.skillRun = {skill: priorSkill, restore: null, promptAtSelect: state.draft, retryPrompt: interrupted.prompt};
      dom.formStatus.textContent = (text(interrupted.error) || 'The page closed during the previous run.') + ' Your request is here to retry.';
    }
    state.sample = sanitizeSample(session.sample);
    if (state.sample) {
      var restore = state.sample.restore;
      if (restore.activeId && !state.records.some(function (item) { return item.id === restore.activeId; })) restore.activeId = null;
      if (restore.continueId && !state.records.some(function (item) { return item.id === restore.continueId; })) restore.continueId = null;
    }
    if (state.activeId && !activeRecord()) state.activeId = null;
    if (state.activeId) {
      var openRecord = activeRecord();
      var openRev = currentRevision();
      if (openRev) recoverInlineSources(openRev);
      if (openRev && openRev.edited && (!state.reply || state.reply.text === openRev.answer)) refreshRuleSummary(openRev);
      if (!state.reply && openRev) {
        state.reply = { text: openRev.answer, citations: openRev.citations, sources: openRev.sources || [] };
      }
      if (openRecord && openRecord.sample && !state.sample) {
        state.sample = sampleContextFor(openRecord, {
          prompt: state.draft,
          sources: [],
          turns: [],
          reply: null,
          activeId: null,
          continueId: null
        });
      }
      if (state.sample && state.sample.recordId === openRecord.id) {
        state.sample.label = openRecord.sampleLabel || state.sample.label;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Notices                                                             */
  /* ------------------------------------------------------------------ */

  function showBanner(message, kind, scope) {
    dom.banner.hidden = false;
    dom.banner.dataset.scope = scope || '';
    dom.banner.dataset.kind = kind || 'warn';
    dom.bannerText.textContent = message;
  }

  function hideBanner() {
    dom.banner.hidden = true;
    dom.bannerText.textContent = '';
  }

  /* ------------------------------------------------------------------ */
  /* Sources                                                             */
  /* ------------------------------------------------------------------ */

  /* Material reads as a table when every record is as wide as its header; blank lines are not
     records. A note whose first line holds a comma is still a note. */
  function regularTable(body) {
    var table = readEvidenceTable(body);
    if (!table) return null;
    var rows = table.rows.filter(function (row) {
      return row.cells.some(function (cell) { return hasText(cell); });
    });
    if (!rows.length || !rows.every(function (row) { return row.cells.length === table.header.length; })) return null;
    return { header: table.header, rows: rows };
  }

  /* A pasted or dropped block that reads as a table is named by its shape and first columns, not
     by its header line. Prose keeps its first line. */
  function materialTitle(body) {
    var table = regularTable(body);
    if (!table) return defaultTitle(body);
    var named = 'Pasted table (' + countLabel(table.rows.length, 'row') + '): ' + table.header.slice(0, 3).join(', ')
      + (table.header.length > 3 ? ', …' : '');
    return named.length > 72 ? named.slice(0, 71).trimEnd() + '…' : named;
  }

  function defaultTitle(body) {
    var line = body.split('\n').find(function (item) { return item.trim() !== ''; }) || 'Untitled material';
    line = line.replace(/^#{1,6}\s*/, '').trim();
    return line.length > 72 ? line.slice(0, 72).trimEnd() + '…' : line;
  }

  function addSource(input) {
    var body = text(input.text).replace(/\r\n/g, '\n').trim();
    if (!body) return null;
    if (state.sample && input.origin !== 'sample') {
      if (state.busy) { showBanner('Finish or stop the example before adding your records.', 'warn'); return null; }
      var ownPrompt = dom.prompt.value === state.sample.request ? '' : dom.prompt.value;
      endSample({ prompt: ownPrompt, focus: false, silent: true });
    }
    var source = {
      id: uid('src'),
      title: text(input.title).trim() || defaultTitle(body),
      text: body,
      origin: input.origin || 'paste'
    };
    state.sources.push(source);
    /* Material added now is meant for the next question; a question about one record would leave it out. */
    if (source.origin !== 'sample') state.recordScope = null;
    return source;
  }

  function removeSource(id) {
    state.sources = state.sources.filter(function (source) { return source.id !== id; });
    persist();
    renderSources();
    renderWork({ animate: false });
  }

  /* A source carries the material the model was given. Row-specific evidence
     may be an excerpt of a larger source: it then names that source with
     parentId and is only used to read the row's evidence, never re-sent. */
  var INLINE_ID = /^(message|msg|prompt|operator|user|turn|inline|context)$/i;

  function normalizeSource(raw) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.text !== 'string') return null;
    var id = raw.id.trim();
    if (!id) return null;
    var parentId = typeof raw.parentId === 'string' ? raw.parentId.trim() : '';
    if (parentId === id) parentId = '';
    var origin = raw.origin === 'file' || raw.origin === 'drop' || raw.origin === 'paste' || raw.origin === 'sample'
      ? raw.origin
      : parentId ? 'row' : INLINE_ID.test(id) ? 'message' : 'reply';
    var source = { id: id, title: text(raw.title).trim() || id, text: raw.text, origin: origin };
    if (parentId) source.parentId = parentId;
    if (typeof raw.capabilityId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.capabilityId)) source.capabilityId = raw.capabilityId;
    var receipt = normalizeReadReceipt(raw.readReceipt);
    if (receipt) source.readReceipt = receipt;
    if (raw.recovered) source.recovered = true;
    return source;
  }

  /* What a connector read actually returned: how many keyed records were
     shown out of the total, and whether that was all of them. Only a
     well-formed receipt is kept; anything else is dropped, never guessed. */
  function normalizeReadReceipt(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var keyField = typeof raw.keyField === 'string' ? raw.keyField.trim() : '';
    if (!keyField) return null;
    if (typeof raw.complete !== 'boolean') return null;
    var isCount = function (value) { return Number.isInteger(value) && value >= 0; };
    if (!isCount(raw.shown) || !isCount(raw.total)) return null;
    if (typeof raw.observedAt !== 'string') return null;
    var observed = new Date(raw.observedAt);
    if (Number.isNaN(observed.getTime())) return null;
    return {
      keyField: keyField,
      complete: raw.complete,
      shown: raw.shown,
      total: raw.total,
      observedAt: observed.toISOString()
    };
  }

  /* One entry per id. If a saved record held both the excerpt and the
     original under the same id, the original wins and the excerpt text is
     kept only when it is longer. */
  function mergeById(list) {
    var order = [];
    var byId = new Map();
    list.forEach(function (raw) {
      var source = normalizeSource(raw);
      if (!source) return;
      var current = byId.get(source.id);
      if (!current) {
        byId.set(source.id, source);
        order.push(source.id);
        return;
      }
      if (current.parentId && !source.parentId) { byId.set(source.id, source); return; }
      if (!current.parentId && source.parentId) return;
      if (source.text.length > current.text.length) byId.set(source.id, source);
    });
    return order.map(function (id) { return byId.get(id); });
  }

  function revisionSources() {
    var rev = currentRevision();
    var list = [];
    if (rev && Array.isArray(rev.sources)) list = list.concat(rev.sources);
    if (state.reply && Array.isArray(state.reply.sources)) list = list.concat(state.reply.sources);
    return mergeById(list);
  }

  function contextSources() {
    var attached = new Set(state.sources.map(function (source) { return source.id; }));
    return revisionSources().filter(function (source) { return source && !attached.has(source.id); });
  }

  function allSources() {
    return state.sources.concat(contextSources());
  }

  function sourceById(id) {
    return allSources().find(function (source) { return source.id === id; }) || null;
  }

  function originLabel(source) {
    if (!source) return '';
    if (source.origin === 'file') return 'File';
    if (source.origin === 'drop') return 'Dropped text';
    if (source.origin === 'sample') return 'Fictional sample';
    if (source.origin === 'message') return 'Inline message';
    if (source.origin === 'row') return 'Row excerpt';
    if (source.origin === 'paste') return 'Pasted text';
    return 'From the reply';
  }

  function citedSourceIds(object) {
    var ids = [];
    var seen = new Set();
    ((object && object.rows) || []).forEach(function (row) {
      ((row && row.sources) || []).forEach(function (id) {
        if (typeof id !== 'string' || seen.has(id)) return;
        seen.add(id);
        ids.push(id);
      });
    });
    return ids;
  }

  /* An inline message from an older save can name a source id the page never
     stored. The prompt that produced the revision is the same material, so it
     is recovered from there rather than shown as a dead citation. */
  function recoverInlineSources(rev) {
    if (!rev || !rev.object) return;
    if (!Array.isArray(rev.sources)) rev.sources = [];
    if (!hasText(rev.prompt)) return;
    var known = new Set(rev.sources.map(function (source) { return source && source.id; }));
    citedSourceIds(rev.object).forEach(function (id) {
      if (known.has(id) || !INLINE_ID.test(id)) return;
      rev.sources.push({
        id: id,
        title: 'Your message',
        text: rev.prompt,
        origin: 'message',
        recovered: true
      });
      known.add(id);
    });
  }

  /* What the next request carries: every original source once, and no excerpt
     whose original is already in the payload. */
  function sourcesForRequest() {
    var merged = mergeById(state.sources.concat(contextSources()));
    var present = new Set(merged.map(function (source) { return source.id; }));
    var originalText = new Set();
    merged.forEach(function (source) {
      if (!source.parentId) originalText.add(source.text.replace(/\s+/g, ' ').trim());
    });
    return merged.filter(function (source) {
      // Saved capability evidence belongs to the historical revision. prepare() reads today's copy.
      if (/^(cnx-|mem-)/.test(source.id) || /^(cnx-|mem-)/.test(source.parentId || '')) return false;
      if (!source.parentId) return true;
      if (present.has(source.parentId)) return false;
      return !originalText.has(source.text.replace(/\s+/g, ' ').trim());
    }).map(function (source) {
      return Object.assign({ id: source.id, title: source.title, text: source.text }, source.capabilityId ? {capabilityId: source.capabilityId} : {});
    });
  }

  /* A glance at a table without opening it: the first rows and columns, shown on hover or
     while its Remove button has keyboard focus. Decorative; the full text is under Read the text. */
  function tablePeek(table) {
    var peek = el('div', { class: 'source-peek', 'aria-hidden': 'true' });
    var grid = el('table');
    var columns = table.header.slice(0, 4);
    var head = el('tr');
    columns.forEach(function (name) { head.append(el('th', null, name)); });
    grid.append(head);
    table.rows.slice(0, 3).forEach(function (row) {
      var line = el('tr');
      columns.forEach(function (_, c) { line.append(el('td', null, text(row.cells[c]).trim() || '—')); });
      grid.append(line);
    });
    peek.append(grid, el('p', null, countLabel(table.rows.length, 'row') + ' · ' + countLabel(table.header.length, 'column')
      + (table.rows.length > 3 || table.header.length > 4 ? ' · first ' + Math.min(3, table.rows.length) + ' shown' : '')));
    return peek;
  }

  function renderSources() {
    var total = state.sources.length;
    var context = contextSources();
    dom.sourceCount.textContent = String(total);
    dom.materials.hidden = total === 0 && context.length === 0;
    dom.sourcesEmpty.hidden = total + context.length > 0;
    dom.clearSources.hidden = total === 0;
    dom.sourceSummary.textContent = total === 0
      ? 'No material'
      : countLabel(total, 'item') + ' attached';
    dom.sourceList.replaceChildren();

    state.sources.forEach(function (source) {
      var item = el('li', { class: 'source', id: 'source-' + source.id });
      var head = el('div', { class: 'source-head' });
      var table = regularTable(source.text);
      head.append(el('span', { class: 'source-title' }, source.title));
      head.append(el('span', { class: 'chip' }, originLabel(source)));
      head.append(el('span', { class: 'source-meta' }, table
        ? countLabel(table.rows.length, 'row') + ' · ' + countLabel(table.header.length, 'column')
        : countLabel(source.text.length, 'character')));
      var remove = el('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': 'Remove ' + source.title }, 'Remove');
      remove.addEventListener('click', function () { removeSource(source.id); });
      head.append(remove);
      if (table) head.append(tablePeek(table));
      item.append(head);

      var body = el('details', { class: 'source-body' });
      body.append(el('summary', null, 'Read the text'));
      body.append(el('pre', { class: 'source-text' }, source.text));
      item.append(body);
      dom.sourceList.append(item);
    });

    /* Sources the reply carried itself (for example the operator's inline
       message, or an excerpt attached to one row). They belong to this
       revision, not to the attached material. */
    context.forEach(function (source) {
      var item = el('li', { class: 'source is-context', id: 'source-' + source.id });
      var head = el('div', { class: 'source-head' });
      head.append(el('span', { class: 'source-title' }, source.title || source.id));
      head.append(el('span', { class: 'chip context' }, originLabel(source)));
      head.append(el('span', { class: 'source-meta' }, countLabel(text(source.text).length, 'character')));
      item.append(head);

      var parent = source.parentId ? sourceById(source.parentId) : null;
      if (parent) {
        var line = el('p', { class: 'source-parent' }, 'Excerpt of ');
        var jump = el('button', { type: 'button', class: 'btn btn-quiet' }, parent.title);
        jump.addEventListener('click', function () { focusSource(parent.id); });
        line.append(jump);
        item.append(line);
      } else if (source.parentId) {
        item.append(el('p', { class: 'source-parent' }, 'Excerpt of “' + source.parentId + '”, which is not saved here.'));
      }
      if (source.recovered) {
        item.append(el('p', { class: 'source-parent' }, 'Recovered from the question that made this revision.'));
      }

      var body = el('details', { class: 'source-body' });
      body.append(el('summary', null, 'Read the text'));
      body.append(el('pre', { class: 'source-text' }, text(source.text)));
      item.append(body);
      dom.sourceList.append(item);
    });
    renderRunBar();
  }

  function focusSource(id) {
    var node = document.getElementById('source-' + id);
    if (!node) {
      showBanner('That source is not in the current material. It may have been removed after this object was made.', 'warn');
      return;
    }
    var details = node.querySelector('details');
    if (details) details.open = true;
    dom.materials.hidden = false;
    node.classList.add('is-flashing');
    node.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
    window.setTimeout(function () { node.classList.remove('is-flashing'); }, 1600);
  }

  function finishSourceAdd(added, problems) {
    if (added > 0) {
      persist();
      renderSources();
      renderWork({ animate: false });
    }
    if (problems.length) {
      showBanner(countLabel(added, 'item') + ' added. ' + problems.join('; ') + '.', 'warn');
    } else if (added > 0) {
      hideBanner();
      closePastePanel();
    }
    if (!added && !problems.length) showBanner('There was no text to add.', 'warn');
  }

  function openPastePanel() {
    dom.pastePanel.hidden = false;
    dom.pasteToggle.setAttribute('aria-expanded', 'true');
    dom.addPaste.textContent = state.reply && state.reply.requestForMaterial && dom.prompt.value.trim()
      ? 'Add records and run' : 'Add material';
    dom.paste.focus();
  }

  function closePastePanel() {
    dom.pastePanel.hidden = true;
    dom.pasteToggle.setAttribute('aria-expanded', 'false');
  }

  async function addFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    var problems = [];
    var added = 0;
    for (var i = 0; i < files.length; i += 1) {
      var file = files[i];
      var name = file.name || 'Dropped file';
      var looksTextual = /\.(txt|csv|tsv|md|markdown|json|log)$/i.test(name) ||
        /^text\//i.test(file.type || '') || file.type === 'application/json';
      if (!looksTextual) { problems.push(name + ' is not a text file'); continue; }
      if (file.size > 4 * 1024 * 1024) { problems.push(name + ' is larger than 4 MB'); continue; }
      var body = '';
      try { body = await file.text(); } catch (error) { problems.push(name + ' could not be read'); continue; }
      if (!body.trim()) { problems.push(name + ' is empty'); continue; }
      if (addSource({ title: name, text: body, origin: 'file' })) added += 1;
    }
    finishSourceAdd(added, problems);
  }

  /* ------------------------------------------------------------------ */
  /* Streaming                                                           */
  /* ------------------------------------------------------------------ */

  async function httpError(response) {
    var body = '';
    try { body = await response.text(); } catch (error) { body = ''; }
    var message = body.trim();
    try {
      var data = JSON.parse(body);
      message = text(data.error) || text(data.message) || message;
    } catch (error) { /* not JSON: keep the raw text */ }
    var failure = new Error(message || 'The service answered ' + response.status + '.');
    failure.status = response.status;
    return failure;
  }

  async function streamWork(payload, onEvent, signal) {
    var response = await fetch('/api/work', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/x-ndjson' },
      body: JSON.stringify(payload),
      signal: signal
    });
    if (!response.ok) throw await httpError(response);

    var contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (contentType.indexOf('application/json') !== -1) {
      var data = JSON.parse(await response.text());
      if (data && typeof data.type === 'string') { onEvent(data); return; }
      if (data && (data.error || data.message)) throw new Error(data.error || data.message);
      throw new Error('The service returned JSON that is not a stream event.');
    }
    if (!response.body) throw new Error('The service returned no body.');

    var reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    var buffer = '';
    for (;;) {
      var chunk = await reader.read();
      if (chunk.done) break;
      buffer += chunk.value;
      var newline = buffer.indexOf('\n');
      while (newline >= 0) {
        var line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.trim()) onEvent(JSON.parse(line));
        newline = buffer.indexOf('\n');
      }
    }
    var tail = buffer.trim();
    if (tail) onEvent(JSON.parse(tail));
  }

  /* ------------------------------------------------------------------ */
  /* Objects: shape, blocks, cells                                       */
  /* ------------------------------------------------------------------ */

  function coerceBlocks(raw, fields) {
    var notes = [];
    if (!Array.isArray(raw)) return { blocks: null, notes: notes };
    var index = new Map();
    fields.forEach(function (field, i) { if (!index.has(field)) index.set(field, i); });

    var blocks = [];
    raw.forEach(function (candidate, position) {
      if (!candidate || typeof candidate !== 'object') {
        notes.push('View ' + (position + 1) + ' was not an object, so it was skipped.');
        return;
      }
      var title = text(candidate.title).trim() || 'View ' + (position + 1);
      var requested = Array.isArray(candidate.fields)
        ? candidate.fields.filter(function (field) { return typeof field === 'string'; })
        : [];
      var kept = requested.filter(function (field) { return index.has(field); });
      var missing = requested.filter(function (field) { return !index.has(field); });

      if (!kept.length) {
        notes.push('View “' + title + '” names no field this object has, so there is nothing to draw.');
        return;
      }
      if (missing.length) {
        notes.push('View “' + title + '” refers to ' + countLabel(missing.length, 'field') +
          ' this object does not have (' + missing.join(', ') + ').');
      }
      var view = candidate.view;
      if (VIEWS.indexOf(view) === -1) {
        notes.push('View “' + title + '” asked for “' + String(view) + '”, which this page cannot draw; it is shown as a table.');
        view = 'table';
      }
      blocks.push({ view: view, title: title, fields: kept });
    });
    return { blocks: blocks, notes: notes };
  }

  function coerceObject(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { error: 'The reply carried no object.' };
    }
    var fields = Array.isArray(raw.fields)
      ? raw.fields.filter(function (field) { return typeof field === 'string' && field.trim() !== ''; })
      : [];
    if (!fields.length) return { error: 'The object has no fields, so there is no table to draw.' };

    var rows = Array.isArray(raw.rows) ? raw.rows : [];
    var notes = [];
    var normalRows = rows.map(function (row, position) {
      if (!row || typeof row !== 'object') {
        notes.push('Row ' + (position + 1) + ' was not an object; it is kept as an empty row.');
        return { cells: [], sources: [] };
      }
      var cells = Array.isArray(row.cells) ? row.cells.map(function (cell) {
        return typeof cell === 'string' ? cell : String(cell === null || cell === undefined ? '' : cell);
      }) : [];
      var sources = Array.isArray(row.sources) ? row.sources.filter(function (id) { return typeof id === 'string'; }) : [];
      var clean = { cells: cells, sources: sources };
      if (Array.isArray(row.editedFields)) clean.editedFields = row.editedFields.filter(function (field) { return fields.includes(field); });
      return clean;
    });

    var formulas = [];
    if (Array.isArray(raw.formulas)) {
      raw.formulas.forEach(function (formula, position) {
        if (!formula || typeof formula !== 'object' || Array.isArray(formula)) {
          notes.push('Formula ' + (position + 1) + ' was not an object, so it was skipped.');
          return;
        }
        if (!Number.isInteger(formula.row) || typeof formula.field !== 'string' ||
            (formula.op !== 'difference' && formula.op !== 'sum') || !Array.isArray(formula.refs)) {
          notes.push('Formula ' + (position + 1) + ' is not shaped like a row/field/op/refs formula, so it was skipped.');
          return;
        }
        formulas.push({
          row: formula.row,
          field: formula.field,
          op: formula.op,
          refs: formula.refs.filter(function (ref) {
            return ref && typeof ref === 'object' && Number.isInteger(ref.row) && typeof ref.field === 'string';
          })
        });
      });
    }

    var blockResult = coerceBlocks(raw.blocks, fields);
    var object = {
      title: text(raw.title).trim() || 'Untitled object',
      kind: text(raw.kind).trim(),
      fields: fields,
      rows: normalRows,
      notes: Array.isArray(raw.notes) ? raw.notes.map(String) : [],
      blocks: blockResult.blocks,
      formulas: formulas
    };
    if (raw.toolSpec && typeof raw.toolSpec === 'object') object.toolSpec = clone(raw.toolSpec);
    if (raw.decisionFields && raw.decisionFields.record !== raw.decisionFields.outcome &&
        fields.includes(raw.decisionFields.record) && fields.includes(raw.decisionFields.outcome)) {
      object.decisionFields = {record: raw.decisionFields.record, outcome: raw.decisionFields.outcome};
    }
    if (raw.viewSpec && typeof raw.viewSpec === 'object') object.viewSpec = clone(raw.viewSpec);
    if (object.viewSpec && object.viewSpec.kind === 'checklist' && raw.viewState) {
      object.viewState = clone(raw.viewState);
      if (window.CanvasViews) object.viewState = window.CanvasViews.reconcile(object);
    }
    if (raw.periodShift && typeof raw.periodShift === 'object') object.periodShift = clone(raw.periodShift);
    /* Column metadata is part of the object a formula is validated against.
       It is carried through untouched so a continued object still has it. */
    if (Array.isArray(raw.columns)) {
      object.columns = raw.columns.filter(function (column) {
        return column && typeof column === 'object' && !Array.isArray(column);
      }).map(function (column) { return Object.assign({}, column); });
    }
    return { object: object, notes: notes.concat(blockResult.notes) };
  }

  /* ------------------------------------------------------------------ */
  /* Formulas                                                            */
  /*                                                                    */
  /* Calculations belong to /calculations.mjs (recalculate(object)).    */
  /* This page never evaluates an expression: it calls that module,     */
  /* renders its result, and says so when the module is not there.      */
  /* ------------------------------------------------------------------ */

  var calcPromise = null;

  function ensureCalculations() {
    if (calcPromise) return calcPromise;
    state.calc.status = 'loading';
    calcPromise = import('./calculations.mjs')
      .then(function (module) {
        if (!module || typeof module.recalculate !== 'function') {
          throw new Error('calculations.mjs has no recalculate() export');
        }
        state.calc = { status: 'ready', module: module, error: '' };
        return module;
      })
      .catch(function (error) {
        state.calc = { status: 'unavailable', module: null, error: error.message };
        return null;
      });
    return calcPromise;
  }

  function hasFormulas(object) {
    return Boolean(object && Array.isArray(object.formulas) && object.formulas.length);
  }

  function boundCells(object) {
    var bound = new Map();
    var index = fieldIndex(object);
    (object.formulas || []).forEach(function (formula) {
      var column = index.get(formula.field);
      if (column === undefined) return;
      if (!Number.isInteger(formula.row) || formula.row < 0 || formula.row >= object.rows.length) return;
      bound.set(formula.row + ':' + column, formula);
    });
    return bound;
  }

  function computedFor(object) {
    if (!hasFormulas(object)) return { object: object, error: '' };
    if (state.calc.status !== 'ready') return { object: null, error: '' };
    try {
      var computed = state.calc.module.recalculate(object);
      if (!computed || !Array.isArray(computed.rows)) {
        return { object: null, error: 'recalculate() did not return an object with rows' };
      }
      return { object: computed, error: '' };
    } catch (error) {
      return { object: null, error: error.message };
    }
  }

  function formulaIssue(object, formula) {
    var index = fieldIndex(object);
    if (index.get(formula.field) === undefined) return 'field “' + formula.field + '” is not in this object';
    if (!Number.isInteger(formula.row) || formula.row < 0 || formula.row >= object.rows.length) {
      return 'row ' + (formula.row + 1) + ' is outside the object';
    }
    var refs = formula.refs || [];
    if (!refs.length) return 'it has no references';
    for (var i = 0; i < refs.length; i += 1) {
      var ref = refs[i];
      if (!Number.isInteger(ref.row) || ref.row < 0 || ref.row >= object.rows.length) {
        return 'reference row ' + (ref.row + 1) + ' is outside the object';
      }
      if (index.get(ref.field) === undefined) return 'reference field “' + ref.field + '” is not in this object';
    }
    return '';
  }

  function formulaText(object, formula) {
    var op = formula.op === 'sum' ? ' + ' : ' − ';
    var refs = (formula.refs || []).map(function (ref) {
      return 'row ' + (ref.row + 1) + ' ' + ref.field;
    });
    return 'row ' + (formula.row + 1) + ' ' + formula.field + ' = ' + (refs.join(op) || 'nothing');
  }

  function isBound(ctx, r, column) {
    return ctx.bound.has(r + ':' + column);
  }

  function displayValue(ctx, row, r, column) {
    if (isBound(ctx, r, column) && ctx.computed) return cellValue(ctx.computed.rows[r], column);
    return cellValue(row, column);
  }

  function derivedCell(row, r, column, field, ctx) {
    var key = r + ':' + column;
    var formula = ctx.bound.get(key);
    var loading = state.calc.status === 'loading' || state.calc.status === 'idle';
    var value = ctx.computed ? cellValue(ctx.computed.rows[r], column) : cellValue(row, column);
    var title = formula ? 'Derived: ' + formulaText(ctx.object, formula) : 'Derived value';
    if (!ctx.computed) title += loading ? ' — calculating…' : ' — shown as written by the model, not recalculated';
    var input = el('input', {
      class: 'cell-input is-derived' + (ctx.computed ? '' : loading ? ' is-loading' : ' is-unbound'),
      value: value,
      readOnly: true,
      'data-cell': key,
      'aria-label': 'Row ' + (r + 1) + ', ' + field + ', derived value',
      title: title,
      placeholder: ctx.computed || loading ? '—' : ''
    });
    var wrap = el('div', { class: 'derived' });
    wrap.append(input);
    wrap.append(el('span', { class: 'derived-mark', 'aria-hidden': 'true', title: title }, 'ƒ'));
    return wrap;
  }

  function exportObject(object) {
    if (!hasFormulas(object)) return object;
    if (state.calc.status !== 'ready') return object;
    try {
      return state.calc.module.recalculate(object);
    } catch (error) {
      showBanner('The calculation module rejected this object, so the export uses the values on screen: ' + error.message, 'warn');
      return object;
    }
  }

  function refreshDerived() {
    var rev = currentRevision();
    if (!rev || !hasFormulas(rev.object)) return;
    if (state.calc.status !== 'ready') return;
    var result = computedFor(rev.object);
    var panel = document.getElementById('object-panel');
    if (!panel) return;
    if (!result.object) {
      /* A rejected pass must not blank the cells that were on screen. */
      if (result.error) showBanner('The calculation module rejected this object: ' + result.error, 'warn');
      return;
    }
    var index = fieldIndex(rev.object);
    (rev.object.formulas || []).forEach(function (formula) {
      var column = index.get(formula.field);
      if (column === undefined) return;
      var key = formula.row + ':' + column;
      var value = cellValue(result.object.rows[formula.row], column);
      var nodes = panel.querySelectorAll('[data-cell="' + key + '"]');
      nodes.forEach(function (node) {
        if (node.tagName === 'INPUT') {
          node.value = value;
          node.classList.remove('is-loading');
          node.placeholder = '';
        } else node.textContent = value || '—';
      });
    });
  }

  function syncCalcNote() {
    var note = document.querySelector('#object-panel .formula-note');
    if (!note) return;
    if (state.calc.status === 'ready') {
      note.textContent = 'Read-only, and recalculated when an input cell changes.';
    } else if (state.calc.status === 'unavailable') {
      note.textContent = 'The calculation module did not load, so these cells show the text the model wrote and will not update when inputs change. Reload the page, or ask again.';
    }
  }

  function fieldIndex(object) {
    var index = new Map();
    object.fields.forEach(function (field, i) { if (!index.has(field)) index.set(field, i); });
    return index;
  }

  function cellValue(row, column) {
    if (!row || !Array.isArray(row.cells) || column === undefined) return '';
    var value = row.cells[column];
    return value === undefined || value === null ? '' : String(value);
  }

  function rowLabel(row, object) {
    if (!row) return '';
    for (var i = 0; i < object.fields.length; i += 1) {
      var value = cellValue(row, i).trim();
      if (value) return value.length > 48 ? value.slice(0, 48).trimEnd() + '…' : value;
    }
    return '';
  }

  function rowIsEmpty(row) {
    return !row || !row.cells || row.cells.every(function (cell) { return !hasText(cell); });
  }

  /* ------------------------------------------------------------------ */
  /* The generated object panel                                          */
  /* ------------------------------------------------------------------ */

  function setPanelOpen(panel, open) {
    panel.dataset.open = open ? 'true' : 'false';
    if (open) {
      panel.removeAttribute('inert');
      panel.removeAttribute('aria-hidden');
    } else {
      panel.setAttribute('inert', '');
      panel.setAttribute('aria-hidden', 'true');
    }
  }

  function reveal(panel) {
    setPanelOpen(panel, false);
    if (reduceMotion.matches) {
      setPanelOpen(panel, true);
      verifySdk(panel);
      return;
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        setPanelOpen(panel, true);
        verifySdk(panel);
      });
    });
  }

  function renderPanel(options) {
    var animate = Boolean(options && options.animate);
    var record = activeRecord();
    var rev = currentRevision();
    dom.objectHost.replaceChildren();
    if (!record || !rev) return;

    var object = rev.object;
    if (hasFormulas(object) && state.calc.status === 'idle') {
      ensureCalculations().then(function () {
        /* Refresh the values in place: rebuilding the panel here would cut a
           first-creation reveal short and looks like a replay. */
        if (!document.getElementById('object-panel')) return;
        refreshDerived();
        var current = currentRevision();
        if (current) refreshCanvasView(current.object);
        syncCalcNote();
      });
    }
    var result = computedFor(object);
    var ctx = {
      record: record,
      rev: rev,
      object: object,
      index: fieldIndex(object),
      computed: result.object,
      calcError: result.error,
      bound: boundCells(object),
      editable: record.revisionIndex === record.revisions.length - 1
    };

    var panel = el('article', {
      class: 'object-panel t-panel-slide',
      id: 'object-panel',
      role: 'region',
      'data-open': 'false',
      'aria-labelledby': 'object-title'
    });

    panel.append(buildPanelHead(ctx));
    var body = el('div', { class: 'object-body' });
    var warnings = buildWarnings(ctx);
    if (warnings) body.append(warnings);
    var shiftHost;
    if (object.periodShift) {
      shiftHost = el('div', { class: 'period-assumption' });
      body.append(shiftHost);
    }
    if (ctx.editable && !record.sample && !object.viewSpec && !object.toolSpec && window.CanvasLayoutLearning) {
      var learning = window.CanvasLayoutLearning;
      var proposal = learning.suggest(state.records.filter(function (item) { return !item.sample; }), record.id, object, {now: record.createdAt});
      if (proposal) {
        var offer = learning.render(proposal, {
          object: object,
          returnFocus: document.getElementById('canvas-new-work'),
          onApprove: function () {
            rev.layoutChoice = true;
            delete record.layoutDismissed;
            persistNow();
            renderAll({animate: false});
            document.getElementById('object-title').focus({preventScroll: true});
          },
          onDismiss: function () { record.layoutDismissed = learning.dismissKey(proposal); persistNow(); }
        });
        if (offer) body.append(offer);
      }
    }
    if (window.CanvasViews && object.viewSpec) {
      var view = window.CanvasViews.render(ctx.computed || object, {stateHost: object, onChange: persistNow, readOnly: !ctx.editable});
      if (view) body.append(view);
    }
    if (object.toolSpec) {
      var toolHost = el('div');
      body.append(toolHost);
      import('./canvas-tools.js').then(function (tools) {
        if (!toolHost.isConnected) return;
        var control = tools.render(object, {onChange: function () {
          if (object.viewState && window.CanvasViews) {
            if (hasFormulas(object) || object.periodShift) delete object.viewState;
            else window.CanvasViews.reconcileInPlace(object);
            refreshCanvasView(object);
          }
          rev.edited = true;
          record.updatedAt = new Date().toISOString();
          persistNow();
        }});
        if (!control) throw new Error('The saved controls could not be read.');
        if (!ctx.editable) control.querySelectorAll('input, select, textarea, button').forEach(function (field) { field.disabled = true; });
        toolHost.append(control);
        verifySdk(panel);
      }).catch(function (error) {
        if (!toolHost.isConnected) return;
        toolHost.textContent = error.message;
        toolHost.append(buildBlocks(Object.assign({}, ctx, {editable: false})));
      });
    } else body.append(buildBlocks(ctx));
    /* Row evidence opens directly under the rows it explains. */
    body.append(buildEvidence(ctx));
    var interactionSlot = el('div', { class: 'interaction-slot' });
    body.append(interactionSlot);
    var formulaBlock = buildFormulaBlock(ctx);
    if (formulaBlock) body.append(formulaBlock);
    if (object.notes.length && !object.toolSpec) body.append(buildNotes(object.notes, rev.edited && (rev.skill || object.decisionFields || legacyJoinedOutcome(object) >= 0)));
    body.append(buildAgentView(panel));
    panel.append(body);

    dom.objectHost.append(panel);
    if (window.CanvasInteractions) {
      window.CanvasInteractions.mountHost(interactionSlot, interactionContext());
      window.CanvasInteractions.decorate(interactionContext(), panel);
    }
    mountAgentFor(panel);
    if (shiftHost) mountPeriodShift(shiftHost, ctx, options && options.focusShift);
    document.title = (object.title || record.name) + ' · Workspace';
    if (animate) reveal(panel);
    else { setPanelOpen(panel, true); verifySdk(panel); }
    /* The rebuilt panel draws its evidence region closed; evidence that was open stays open. This runs
       once the panel is open: evidence reads the rows' layout, and a read while the panel is still
       closed would make the opening a transition, replaying the panel's reveal on every redraw. */
    renderEvidence();
  }

  function mountPeriodShift(host, ctx, focus) {
    import('./period-shift.mjs').then(function (engine) {
      if (!host.isConnected) return;
      var object = ctx.rev.object;
      var meta = object.periodShift;
      var custom = meta.mode === 'custom';
      var linkedObject = custom ? Object.assign({}, object, { periodShift: Object.assign({}, meta, {mode:'linked'}) }) : object;
      var info = engine.readPeriodShift(linkedObject);
      var offsets = engine.getPeriodShiftOptions(linkedObject);
      if (!offsets.length) {
        host.textContent = info.reason || 'The monthly amounts can be edited in the table.';
        return;
      }
      var label = el('label', { for: 'period-delay' }, 'Delay vs. signed plan');
      var select = el('select', { id: 'period-delay' });
      if (custom) select.append(el('option', { value: 'custom' }, 'Custom monthly amounts'));
      offsets.forEach(function (months) {
        select.append(el('option', { value: String(months) }, engine.periodShiftOptionLabel(linkedObject, months)));
      });
      select.value = custom ? 'custom' : String(meta.offset);
      select.disabled = !ctx.editable || state.busy;
      select.addEventListener('change', function () {
        if (select.value === 'custom' || state.busy || !ctx.editable) return;
        try {
          var base = Object.assign({}, ctx.rev.object, {periodShift: Object.assign({}, ctx.rev.object.periodShift, {mode:'linked'})});
          var updated = engine.applyPeriodShift(base, Number(select.value));
          delete updated.viewState;
          var now = new Date().toISOString();
          var revision = Object.assign({}, ctx.rev, { object: updated, at: now, edited: true,
            answer: 'The table compares the signed plan with the selected delay for the supplied months.' });
          state.reply = {text:revision.answer,citations:revision.citations,sources:revision.sources};
          ctx.record.revisions.push(revision);
          ctx.record.revisions = ctx.record.revisions.slice(-MAX_REVISIONS);
          ctx.record.revisionIndex = ctx.record.revisions.length - 1;
          ctx.record.updatedAt = now;
          persistNow();
          renderReply();
          renderPanel({ animate: false, focusShift: true });
        } catch (error) {
          select.value = custom ? 'custom' : String(meta.offset);
          showBanner(error.message, 'warn');
        }
      });
      var steps = el('div', { class: 'delay-steps' });
      [-1, 1].forEach(function (direction) {
        var step = el('button', {
          type: 'button', class: 'delay-step',
          'aria-label': direction < 0 ? 'Move one month earlier' : 'Move one month later',
          disabled: select.disabled || custom || !offsets.includes(meta.offset + direction)
        }, direction < 0 ? '−' : '+');
        step.addEventListener('click', function () {
          select.value = String(meta.offset + direction);
          select.dispatchEvent(new Event('change'));
        });
        if (direction > 0) steps.append(select);
        steps.append(el('ui-button', null, step));
      });
      var periodAt = object.fields.indexOf(meta.periodField);
      var months = object.rows.map(function (row) { return row.cells[periodAt]; }).filter(function (v) { return v && !/^total/i.test(v); });
      var range = months.length ? months[0] + '–' + months[months.length - 1] : 'the supplied months';
      var help = custom ? 'Custom amounts. Choosing a delay keeps these figures in the previous revision.'
        : 'Choose As supplied to restore the original monthly figures. Other choices model ' + range + '.';
      host.replaceChildren(label, steps, el('span', { class: 'hint shift-scope' }, help));
      if (focus) select.focus();
    }).catch(function (error) {
      if (host.isConnected) host.textContent = 'The delay control could not load. ' + error.message;
    });
  }

  function buildPanelHead(ctx) {
    var record = ctx.record;
    var rev = ctx.rev;
    var object = ctx.object;
    var head = el('header', { class: 'object-head' });

    var heading = el('div', { class: 'object-heading' });
    var eyebrow = el('p', { class: 'eyebrow' });
    eyebrow.append(el('span', { class: 'eyebrow-mark', 'aria-hidden': 'true' }));
    eyebrow.append('Generated object');
    heading.append(eyebrow);

    var title = el('input', {
      class: 'object-title',
      id: 'object-title',
      value: object.title,
      'aria-label': 'Object name',
      autocomplete: 'off',
      spellcheck: 'false'
    });
    title.addEventListener('input', function () {
      object.title = title.value;
      record.name = title.value.trim() || 'Untitled object';
      document.title = (title.value.trim() || 'Untitled object') + ' · Workspace';
      persist();
    });
    title.addEventListener('blur', function () {
      if (!title.value.trim()) {
        title.value = 'Untitled object';
        object.title = title.value;
        record.name = title.value;
      }
      persistNow();
      renderLibrary();
    });
    heading.append(title);

    var meta = el('div', { class: 'object-meta' });
    if (object.kind) meta.append(el('span', { class: 'chip kind' }, object.kind));
    if (rev.skill) {
      meta.append(el('span', {
        class: 'chip rule',
        title: 'Approved rule: ' + rev.skill.instructions
      }, 'Rule · ' + rev.skill.name));
    }
    if (record.revisions.length > 1) {
      var select = el('select', { class: 'rev-select', 'aria-label': 'Revision' });
      record.revisions.forEach(function (item, i) {
        select.append(el('option', { value: String(i), selected: i === record.revisionIndex },
          'Revision ' + (i + 1) + ' of ' + record.revisions.length));
      });
      select.addEventListener('change', function () {
        record.revisionIndex = Number(select.value);
        var picked = record.revisions[record.revisionIndex];
        recoverInlineSources(picked);
        state.reply = { text: picked.answer, citations: picked.citations, sources: picked.sources || [] };
        state.evidenceRow = -1;
        state.tableOverride.clear();
        persist();
        renderSources();
        renderReply();
        renderPanel({ animate: false });
      });
      meta.append(select);
    }
    meta.append(el('span', { class: 'chip', title: 'Last saved in this browser' }, fmtWhen(rev.at)));
    if (!ctx.editable) meta.append(el('span', { class: 'chip warn' }, 'Earlier revision · read only'));
    meta.append(el('span', { class: 'chip edited', hidden: !rev.edited }, 'Edited locally'));
    if (state.sdkAvailable) {
      meta.append(el('span', { class: 'chip sdk', title: 'The bundled UI SDK bridge can read these controls' }, 'SDK'));
    }
    heading.append(meta);

    var teachActions = el('div', { class: 'object-actions teach-actions', role: 'group', 'aria-label': 'Teach this result' });
    if (!(state.sample && state.sample.active)) {
      var teachButton = sdkButton('Teach a skill…', 'btn btn-quiet', openTeachDialog, 'Teach a skill…');
      var teachInner = teachButton.querySelector('button');
      if (teachInner) teachInner.id = 'teach-skill';
      teachActions.append(teachButton);

      if (rev.skill && !savedSkillMatches(rev.skill)) {
        var saveRule = el('button', {
          type: 'button',
          class: 'btn btn-quiet',
          id: 'save-applied-skill',
          title: 'Open the exact rule this result used, then save it explicitly'
        }, 'Save this rule…');
        saveRule.addEventListener('click', function () { openAppliedSkillDialog(rev.skill); });
        teachActions.append(saveRule);
      }
    }

    var actions = el('div', {
      class: 'object-actions',
      role: 'group',
      'aria-label': 'Copy or export this object'
    });
    actions.append(el('span', { class: 'actions-label' }, 'Export'));
    actions.append(sdkButton('Copy CSV', 'btn btn-ghost', function () { copyCsv(); },
      'Copy this object as CSV text to the clipboard'));
    actions.append(sdkButton('Export CSV…', 'btn btn-primary', function () { exportCsv(); },
      'Save this object as a CSV file'));
    head.append(heading, teachActions, actions);
    return head;
  }

  function buildWarnings(ctx) {
    var object = ctx.object;
    var notes = (ctx.rev.notes || []).slice();
    var mismatched = [];
    object.rows.forEach(function (row, i) {
      if (row.cells.length !== object.fields.length) mismatched.push(i + 1);
    });
    if (mismatched.length) {
      notes.push('Row' + (mismatched.length === 1 ? ' ' : 's ') + mismatched.slice(0, 6).join(', ') +
        (mismatched.length > 6 ? ' and ' + (mismatched.length - 6) + ' more' : '') +
        ' do not have one value per field. Nothing was dropped: missing values are marked.');
    }
    if (!notes.length) return null;
    var box = el('div', { class: 'object-warnings', role: 'note' });
    box.append(el('h2', { class: 'block-title small' }, 'What this page could not read'));
    var list = el('ul');
    notes.slice(0, 8).forEach(function (note) { list.append(el('li', null, note)); });
    if (notes.length > 8) list.append(el('li', null, 'And ' + (notes.length - 8) + ' more.'));
    box.append(list);
    return box;
  }

  function buildBlocks(ctx) {
    var object = ctx.object;
    var blocks = object.blocks;
    var fallback = !Array.isArray(blocks) || blocks.length === 0;
    var wrap = el('div', { class: 'blocks' });

    if (fallback) {
      var reason = Array.isArray(blocks)
        ? 'The service returned no views for this object, so it is shown as one table.'
        : 'This object came without views, so it is shown as one table.';
      wrap.append(el('p', { class: 'block-fallback' }, reason));
      blocks = [{ view: 'table', title: 'Table', fields: object.fields.slice() }];
    }

    blocks.forEach(function (block, i) { wrap.append(buildBlock(block, i, ctx)); });
    return wrap;
  }

  function buildBlock(block, index, ctx) {
    var section = el('section', {
      class: 'block',
      'data-block': String(index),
      'aria-labelledby': 'block-title-' + index
    });
    var head = el('div', { class: 'block-head' });
    head.append(el('h2', { class: 'block-title', id: 'block-title-' + index }, block.title));
    head.append(el('span', { class: 'chip view' }, VIEW_LABEL[block.view] || 'Table'));

    var overridden = state.tableOverride.has(index);
    var effective = overridden ? 'table' : block.view;
    if (effective !== 'table') {
      var copy = el('button', {
        type: 'button',
        class: 'btn btn-quiet block-copy',
        title: 'Copy this view as plain text, one field per line'
      }, 'Copy text');
      copy.addEventListener('click', function () { copyText(blockPlainText(block, ctx), 'block text'); });
      head.append(copy);
    }
    if (block.view === 'document' || block.view === 'metrics') {
      var toggle = el('button', { type: 'button', class: 'btn btn-quiet block-toggle' },
        overridden ? 'Back to ' + (VIEW_LABEL[block.view] || 'view').toLowerCase() : 'Edit as table');
      toggle.addEventListener('click', function () {
        if (state.tableOverride.has(index)) state.tableOverride.delete(index);
        else state.tableOverride.add(index);
        renderPanel({ animate: false });
      });
      head.append(toggle);
    }
    section.append(head);

    if (effective === 'cards') section.append(renderCards(block, ctx));
    else if (effective === 'document') section.append(renderDocument(block, ctx));
    else if (effective === 'metrics') section.append(renderMetrics(block, ctx));
    else section.append(renderTable(block, ctx));

    if (!ctx.editable && effective !== 'table') {
      section.append(el('p', { class: 'block-readonly' }, 'Earlier revision: this view is read only.'));
    }
    return section;
  }

  function renderTable(block, ctx) {
    var object = ctx.object;
    var wrap = el('div', { class: 'table-scroll' });
    var table = el('table', { class: 'object-table' });
    table.append(el('caption', { class: 'sr-only' }, block.title + ' — ' + object.title));

    var thead = el('thead');
    var headRow = el('tr');
    headRow.append(el('th', { scope: 'col', class: 'col-num' }, '#'));
    block.fields.forEach(function (field) { headRow.append(el('th', { scope: 'col' }, field.includes('.') ? field : field.replace(/_/g, ' '))); });
    var hasEvidenceField = object.fields.some(function (field) { return text(field).trim().toLowerCase() === 'evidence'; });
    headRow.append(el('th', { scope: 'col', class: 'col-ev' }, hasEvidenceField ? 'Sources' : 'Evidence'));
    thead.append(headRow);
    table.append(thead);

    var tbody = el('tbody');
    object.rows.forEach(function (row, r) { tbody.append(buildTableRow(block, row, r, ctx)); });
    table.append(tbody);
    wrap.append(table);
    return wrap;
  }

  function buildTableRow(block, row, r, ctx) {
    var tr = el('tr', { class: 'obj-row', 'data-row': String(r) });
    if (state.evidenceRow === r) tr.setAttribute('aria-current', 'true');
    tr.append(el('th', { scope: 'row', class: 'row-num' }, String(r + 1)));

    block.fields.forEach(function (field) {
      tr.append(buildCell(row, r, ctx.index.get(field), field, ctx));
    });
    tr.append(buildEvidenceCell(row, r, ctx));

    tr.addEventListener('click', function (event) {
      if (event.target.closest('input, button, a, summary, select')) return;
      openEvidence(r);
    });
    return tr;
  }

  function buildCell(row, r, column, field, ctx) {
    var td = el('td');
    var value = displayValue(ctx, row, r, column);
    var present = column !== undefined && Array.isArray(row.cells) && column < row.cells.length;

    if (isBound(ctx, r, column)) {
      td.append(derivedCell(row, r, column, field, ctx));
      return td;
    }
    if (!present) {
      td.classList.add('is-missing');
      if (ctx.editable) td.append(cellInput(row, r, column, field, ctx, { placeholder: 'not set' }));
      else td.append(el('span', { class: 'cell-missing' }, '—'));
      return td;
    }
    if (ctx.editable) td.append(cellInput(row, r, column, field, ctx, {}));
    else td.append(el('span', { class: 'cell-text' }, value === '' ? '—' : value));
    return td;
  }

  /* A rule run's answer is a grouping of the rows. Once the operator edits
     the Outcome or Record column, that grouping has to come from the table on
     screen, not from the machine's now-stale answer. */
  function legacyJoinedOutcome(object) {
    if (object.kind !== 'Reconciled worklist' || !Array.isArray(object.columns)) return -1;
    var column = object.columns.find(function (col) {
      return col.basis === "decided per row from the joined record and the operator's own labels";
    });
    return column ? object.fields.indexOf(column.field) : -1;
  }

  function ruleSummaryFor(rev) {
    var rule = rev && rev.skill;
    var object = rev && rev.object;
    if (!object || !Array.isArray(object.rows) || !Array.isArray(object.fields)) return null;
    var pair = object.decisionFields;
    var recordAt = rule ? object.fields.findIndex(function (field) { return /^record$/i.test(field); })
      : pair ? object.fields.indexOf(pair.record) : -1;
    var outcomeAt = rule ? object.fields.findIndex(function (field) { return /^outcome$/i.test(field); })
      : pair ? object.fields.indexOf(pair.outcome) : legacyJoinedOutcome(object);
    if (outcomeAt < 0 || (rule && recordAt < 0)) return null;

    var groups = new Map();
    var order = [];
    var needs = [];
    object.rows.forEach(function (row, index) {
      var cells = Array.isArray(row.cells) ? row.cells : [];
      var record = text(cells[recordAt]).trim() || 'Row ' + (index + 1);
      var outcome = text(cells[outcomeAt]).trim();
      if (outcome.replace(/\s+/g, ' ').toLowerCase() === 'need evidence') {
        needs.push(record);
        return;
      }
      var label = outcome || 'No outcome';
      if (!groups.has(label)) {
        groups.set(label, []);
        order.push(label);
      }
      groups.get(label).push(record);
    });

    var approved = rule && Array.isArray(rule.outcomes) ? rule.outcomes : [];
    var ordered = approved.filter(function (label) { return groups.has(label); })
      .concat(order.filter(function (label) { return approved.indexOf(label) === -1; }));
    var total = object.rows.length;
    var summary = rule ? 'Applied “' + rule.name + '” to ' + total + ' fresh ' +
      (total === 1 ? 'record' : 'records') + '.' : 'Current decisions for ' + total + (total === 1 ? ' record.' : ' records.');
    if (ordered.length) {
      summary += ' ' + ordered.map(function (label) {
        return label + ' (' + groups.get(label).join(', ') + ')';
      }).join('; ') + '.';
    }
    if (needs.length) summary += ' Need evidence: ' + needs.join(', ') + '.';
    return summary;
  }

  function refreshRuleSummary(rev) {
    var summary = ruleSummaryFor(rev);
    if (!summary) return;
    var record = activeRecord();
    [state.turns, record && record.turns].forEach(function (turns) {
      if (!turns || turns.length < 2) return;
      var question = turns[turns.length - 2];
      var reply = turns[turns.length - 1];
      if (question.role === 'user' && question.content === rev.prompt && reply.role === 'assistant' && reply.content === rev.answer) {
        reply.content = summary;
      }
    });
    rev.answer = summary;
    state.reply = { text: summary, citations: rev.citations || [], sources: rev.sources || [] };
    renderReply();
  }

  function refreshCanvasView(object) {
    var panel = document.querySelector('#object-panel [data-canvas-view]');
    if (!panel || !object.viewSpec || !window.CanvasViews) return;
    var record = activeRecord();
    var next = window.CanvasViews.render(computedFor(object).object || object, {
      stateHost: object, onChange: persistNow, readOnly: !record || record.revisionIndex !== record.revisions.length - 1
    });
    if (next) panel.replaceWith(next);
  }

  function cellInput(row, r, column, field, ctx, options) {
    var value = cellValue(row, column);
    var multiline = value.length > 28 || value.includes('\n');
    var input = el(multiline ? 'textarea' : 'input', {
      class: multiline && isNarrativeField(ctx.rev.object, field) ? 'cell-input is-narrative' : 'cell-input',
      type: multiline ? null : 'text',
      rows: multiline ? 2 : null,
      value: value,
      'aria-label': 'Row ' + (r + 1) + ', ' + field,
      placeholder: options && options.placeholder ? options.placeholder : '',
      autocomplete: 'off',
      spellcheck: 'false'
    });
    function markEdited() {
      input.classList.add('operator-edit');
      input.title = 'Edited by you in this browser';
      input.setAttribute('aria-description', input.title);
      var cell = input.closest('td');
      if (cell) cell.classList.add('has-operator-edit');
    }
    if (row.editedFields && row.editedFields.includes(field)) {
      markEdited();
      queueMicrotask(markEdited);
    }
    input.addEventListener('change', function () { refreshCanvasView(ctx.rev.object); });
    input.addEventListener('input', function () {
      if (!row.editedFields) row.editedFields = [];
      if (!row.editedFields.includes(field)) row.editedFields.push(field);
      markEdited();
      if (!Array.isArray(row.cells)) row.cells = [];
      while (row.cells.length < column) row.cells.push('');
      var changedValue = row.cells[column] !== input.value;
      var before = cellValue(row, column);
      row.cells[column] = input.value;
      if (changedValue && window.CanvasInteractions) {
        window.CanvasInteractions.notifyEdit(interactionContext(), { rowIndex: r, field: field, before: before, after: input.value });
      }
      if (changedValue && ctx.rev.object.viewState && window.CanvasViews) {
        if (hasFormulas(ctx.rev.object) || ctx.rev.object.periodShift) delete ctx.rev.object.viewState;
        else window.CanvasViews.reconcileInPlace(ctx.rev.object);
        refreshCanvasView(ctx.rev.object);
      }
      if (ctx.rev.skill || ctx.rev.object.decisionFields || legacyJoinedOutcome(ctx.rev.object) >= 0) {
        refreshRuleSummary(ctx.rev);
        var noteTitle = document.getElementById('object-notes');
        if (noteTitle) noteTitle.textContent = 'Notes from the original run';
      }
      var assumption = ctx.rev.object.periodShift;
      if (assumption && [assumption.periodField, assumption.planField, assumption.scenarioField].includes(field)) {
        if (assumption.mode !== 'custom') {
          ctx.rev.answer = 'The revised totals use your custom monthly amounts.';
          state.reply = {text:ctx.rev.answer,citations:ctx.rev.citations,sources:ctx.rev.sources};
          renderReply();
        }
        assumption.mode = 'custom';
        var shiftHost = document.querySelector('#object-panel .period-assumption');
        if (shiftHost) mountPeriodShift(shiftHost, ctx);
      }
      ctx.rev.edited = true;
      ctx.record.updatedAt = new Date().toISOString();
      var badge = document.querySelector('#object-panel .chip.edited');
      if (badge) badge.hidden = false;
      refreshDerived();
      persist();
    });
    return input;
  }

  function buildEvidenceCell(row, r, ctx) {
    var td = el('td', { class: 'col-ev' });
    td.append(evidenceButton(row, r));
    if (row.cells.length > ctx.object.fields.length) {
      td.append(el('span', { class: 'tag warn', title: 'This row has more values than the object has fields' },
        '+' + (row.cells.length - ctx.object.fields.length)));
    }
    if (rowIsEmpty(row)) td.append(el('span', { class: 'tag' }, 'unresolved'));
    return td;
  }

  function evidenceButton(row, r) {
    var count = Array.isArray(row.sources) ? row.sources.length : 0;
    var label = rowLabel(row, activeObject());
    var source = count === 1 ? sourceById(row.sources[0]) : null;
    var original = source && source.parentId ? sourceById(source.parentId) : source;
    var origin = original && original.origin;
    var evidenceLabel = count ? countLabel(count, 'source') : 'No source';
    if (origin === 'sample') evidenceLabel = 'Sample data';
    if (origin === 'paste') evidenceLabel = 'Pasted note';
    if (origin === 'file' || origin === 'drop') evidenceLabel = 'Attached file';
    if (origin === 'message' || (original && /^Your (request|message)$/i.test(original.title))) evidenceLabel = 'Your message';
    var button = el('button', {
      type: 'button',
      class: 'btn btn-row',
      'data-evidence': String(r),
      'aria-expanded': String(state.evidenceRow === r),
      'aria-controls': 'row-evidence',
      'aria-label': 'Evidence for row ' + (r + 1) + (label ? ': ' + label : '')
    }, evidenceLabel);
    if (!count) button.classList.add('is-empty');
    /* Row text is data: a row named "Export…" must not break the render, so this marks only when it is a view control. */
    if (window.CanvasInteractions) window.CanvasInteractions.markViewControl(button);
    button.addEventListener('click', function (event) {
      event.stopPropagation();
      openEvidence(r);
    });
    return el('ui-button', null, button);
  }

  function activeObject() {
    var rev = currentRevision();
    return rev ? rev.object : { fields: [] };
  }

  function renderCards(block, ctx) {
    var object = ctx.object;
    var grid = el('div', { class: 'cards' });
    object.rows.forEach(function (row, r) {
      var card = el('article', { class: 'card', 'data-row': String(r) });
      if (state.evidenceRow === r) card.setAttribute('aria-current', 'true');

      var head = el('div', { class: 'card-head' });
      var firstField = block.fields[0];
      var firstColumn = ctx.index.get(firstField);
      if (isBound(ctx, r, firstColumn)) head.append(derivedCell(row, r, firstColumn, firstField, ctx));
      else if (ctx.editable) head.append(cellInput(row, r, firstColumn, firstField, ctx, { placeholder: firstField }));
      else head.append(el('h3', { class: 'card-title' }, displayValue(ctx, row, r, firstColumn) || 'Row ' + (r + 1)));
      head.append(evidenceButton(row, r));
      card.append(head);

      var rest = block.fields.slice(1);
      if (rest.length) {
        var dl = el('dl', { class: 'card-fields' });
        rest.forEach(function (field) {
          var column = ctx.index.get(field);
          dl.append(el('dt', null, field));
          var dd = el('dd');
          if (isBound(ctx, r, column)) dd.append(derivedCell(row, r, column, field, ctx));
          else if (ctx.editable) dd.append(cellInput(row, r, column, field, ctx, { placeholder: 'not set' }));
          else {
            var value = displayValue(ctx, row, r, column);
            dd.append(el('span', { class: value ? 'cell-text' : 'cell-text is-empty' }, value || 'Not stated'));
          }
          dl.append(dd);
        });
        card.append(dl);
      }
      if (rowIsEmpty(row)) card.append(el('p', { class: 'card-note' }, 'Unresolved: no values in this row.'));
      card.addEventListener('click', function (event) {
        if (event.target.closest('input, button, a, summary')) return;
        openEvidence(r);
      });
      grid.append(card);
    });
    return grid;
  }

  function renderDocument(block, ctx) {
    var object = ctx.object;
    var doc = el('div', { class: 'doc' });
    object.rows.forEach(function (row, r) {
      var section = el('section', { class: 'doc-section', 'data-row': String(r) });
      if (state.evidenceRow === r) section.setAttribute('aria-current', 'true');

      var head = el('div', { class: 'doc-head' });
      var leadColumn = ctx.index.get(block.fields[0]);
      var lead = displayValue(ctx, row, r, leadColumn).trim();
      head.append(el('h3', { class: 'doc-title' }, lead || 'Row ' + (r + 1)));
      head.append(evidenceButton(row, r));
      section.append(head);

      var rest = block.fields.slice(1);
      if (!rest.length) {
        section.append(el('p', { class: 'doc-para' },
          el('span', { class: 'doc-value is-empty' }, 'This view has only one field.')));
      }
      rest.forEach(function (field) {
        var column = ctx.index.get(field);
        var bound = isBound(ctx, r, column);
        var value = displayValue(ctx, row, r, column);
        var para = el('p', { class: 'doc-para' });
        para.append(el('span', { class: 'doc-label' }, field));
        if (bound) {
          var span = el('span', { class: 'doc-value is-derived' + (hasText(value) ? '' : ' is-empty') });
          span.append(el('span', { class: 'value-text', 'data-cell': r + ':' + column }, hasText(value) ? value : '—'));
          span.append(el('span', { class: 'derived-mark', 'aria-hidden': 'true', title: 'Derived value' }, 'ƒ'));
          para.append(span);
        } else if (hasText(value)) {
          para.append(el('span', { class: 'doc-value' }, value));
        } else {
          para.append(el('span', { class: 'doc-value is-empty' }, 'Not stated'));
        }
        section.append(para);
      });
      if (rowIsEmpty(row)) section.append(el('p', { class: 'doc-note' }, 'Unresolved: this section has no values.'));
      section.addEventListener('click', function (event) {
        if (event.target.closest('button, a, summary')) return;
        openEvidence(r);
      });
      doc.append(section);
    });
    return doc;
  }

  function renderMetrics(block, ctx) {
    var object = ctx.object;
    var list = el('ul', { class: 'metrics' });
    object.rows.forEach(function (row, r) {
      var tile = el('li', { class: 'metric', 'data-row': String(r) });
      if (state.evidenceRow === r) tile.setAttribute('aria-current', 'true');

      var labelField = block.fields[0];
      var valueField = block.fields[1];
      var labelColumn = ctx.index.get(labelField);
      var valueColumn = valueField ? ctx.index.get(valueField) : undefined;
      var labelValue = displayValue(ctx, row, r, labelColumn);
      var value = valueColumn === undefined ? labelValue : displayValue(ctx, row, r, valueColumn);

      tile.append(el('p', { class: 'metric-label' }, valueField ? (labelValue || 'Row ' + (r + 1)) : 'Row ' + (r + 1)));
      var valueNode = el('p', { class: 'metric-value' + (hasText(value) ? '' : ' is-empty') });
      if (valueColumn !== undefined && isBound(ctx, r, valueColumn)) {
        valueNode.classList.add('is-derived');
        valueNode.append(el('span', { class: 'value-text', 'data-cell': r + ':' + valueColumn }, hasText(value) ? value : '—'));
        valueNode.append(el('span', { class: 'derived-mark', 'aria-hidden': 'true', title: 'Derived value' }, 'ƒ'));
      } else {
        valueNode.append(document.createTextNode(hasText(value) ? value : '—'));
      }
      tile.append(valueNode);

      var rest = block.fields.slice(2);
      if (rest.length) {
        var dl = el('dl', { class: 'metric-meta' });
        rest.forEach(function (field) {
          dl.append(el('dt', null, field));
          var column = ctx.index.get(field);
          var value = displayValue(ctx, row, r, column);
          dl.append(el('dd', null, hasText(value) ? value : '—'));
        });
        tile.append(dl);
      }
      tile.append(evidenceButton(row, r));
      tile.addEventListener('click', function (event) {
        if (event.target.closest('button, a, summary')) return;
        openEvidence(r);
      });
      list.append(tile);
    });
    return list;
  }

  function buildFormulaBlock(ctx) {
    var formulas = ctx.object.formulas || [];
    if (!formulas.length) return null;
    var box = el('section', { class: 'formulas', 'aria-labelledby': 'formulas-title' });
    box.append(el('h2', { class: 'block-title small', id: 'formulas-title' }, 'Derived values'));
    var list = el('ul', { class: 'formula-list' });
    formulas.forEach(function (formula) {
      var item = el('li', { class: 'formula' });
      item.append(el('code', { class: 'formula-expr' }, formulaText(ctx.object, formula)));
      item.append(el('span', { class: 'chip' }, formula.op));
      var issue = formulaIssue(ctx.object, formula);
      if (issue) item.append(el('span', { class: 'chip warn' }, issue));
      list.append(item);
    });
    box.append(list);

    if (ctx.calcError) {
      box.append(el('p', { class: 'hint is-warn' }, 'The calculation module rejected this object: ' + ctx.calcError));
    } else if (state.calc.status === 'unavailable') {
      box.append(el('p', { class: 'hint is-warn formula-note' },
        'The calculation module did not load, so these cells show the text the model wrote and will not update when inputs change. Reload the page, or ask again.'));
    } else if (state.calc.status !== 'ready') {
      box.append(el('p', { class: 'hint formula-note' }, 'Loading the calculation module…'));
    } else {
      box.append(el('p', { class: 'hint formula-note' }, 'Read-only, and recalculated when an input cell changes.'));
    }
    return box;
  }

  function buildNotes(notes, original) {
    var box = el('section', { class: 'notes-block', 'aria-labelledby': 'object-notes' });
    box.append(el('h2', { class: 'block-title small', id: 'object-notes' }, original ? 'Notes from the original run' : 'Notes'));
    var list = el('ul', { class: 'notes' });
    notes.forEach(function (note) { list.append(el('li', null, note)); });
    box.append(list);
    return box;
  }

  /* ------------------------------------------------------------------ */
  /* Row evidence                                                        */
  /* ------------------------------------------------------------------ */

  /* The evidence on screen ({recordId, row}), kept apart from the region element: a panel rebuild
     makes a new, closed region, and showing the same evidence in it again must not replay its entrance. */
  var evidenceOnScreen = null;

  function buildEvidence(ctx) {
    var region = el('section', {
      class: 'row-evidence',
      id: 'row-evidence',
      hidden: true,
      'aria-labelledby': 'row-evidence-title'
    });
    /* On a phone the region is a bottom sheet; pulling its head down closes it. */
    if (window.EvidenceInspector) {
      window.EvidenceInspector.attachSheet(region, {
        active: function () { return sheetQuery.matches && !region.hidden; },
        onDismiss: function () { closeEvidence(); }
      });
    }
    return region;
  }

  function isNarrativeField(object, field) {
    return Boolean(object) && Array.isArray(object.columns) && object.columns.some(function (column) {
      return column && column.kind === 'narrative' && column.field === field;
    });
  }

  function readEvidenceTable(body) {
    return window.EvidenceInspector && window.CanvasLibrary
      ? window.EvidenceInspector.readTable(body, window.CanvasLibrary.core)
      : null;
  }

  /* A field that uses its own keys (text, number, select, range); a checkbox or button does not. */
  function isTypingTarget(node) {
    return Boolean(node && typeof node.closest === 'function' && node.closest(
      'textarea, select, [contenteditable=""], [contenteditable="true"], ' +
      'input:not([type="checkbox"]):not([type="button"]):not([type="submit"]):not([type="reset"])'));
  }

  /* Row indexes in the order they are drawn; rows a view or a selection hides are skipped. */
  function visibleRowOrder() {
    var panel = document.getElementById('object-panel');
    if (!panel) return [];
    var order = [];
    panel.querySelectorAll('[data-row]').forEach(function (node) {
      var r = Number(node.dataset.row);
      if (Number.isInteger(r) && node.getClientRects().length && order.indexOf(r) < 0) order.push(r);
    });
    return order;
  }

  function evidenceKeys(object, r) {
    var keys = el('p', { class: 'evidence-keys' });
    var hint = function (labels, words) {
      var part = el('span');
      labels.forEach(function (label) { part.append(el('kbd', null, label)); });
      part.append(words);
      keys.append(part);
    };
    hint(['↑', '↓'], 'rows');
    var inspector = window.EvidenceInspector;
    var outcome = inspector ? inspector.outcomeOf(object, r) : null;
    if (outcome !== null && inspector.nextWithSame(object, visibleRowOrder(), r) >= 0) {
      hint(['N'], 'next “' + (outcome || 'Undecided') + '”');
    }
    hint(['Esc'], 'close');
    return keys;
  }

  function renderEvidence() {
    var region = document.getElementById('row-evidence');
    if (!region) return;
    var record = activeRecord();
    var rev = currentRevision();
    if (!record || !rev || state.evidenceRow < 0) {
      region.hidden = true;
      region.replaceChildren();
      delete region.dataset.row;
      evidenceOnScreen = null;
      return;
    }
    var object = rev.object;
    var row = object.rows[state.evidenceRow];
    if (!row) {
      state.evidenceRow = -1;
      syncRowState();
      region.hidden = true;
      evidenceOnScreen = null;
      return;
    }
    var shownRow = evidenceOnScreen && evidenceOnScreen.recordId === record.id ? evidenceOnScreen.row : -1;

    var label = rowLabel(row, object);
    var head = el('div', { class: 'evidence-head' });
    var heading = el('div', { class: 'evidence-heading' });
    var title = el('h3', { id: 'row-evidence-title', tabindex: '-1' },
      'Evidence · row ' + (state.evidenceRow + 1) + (label ? ': ' + label : ''));
    heading.append(title, evidenceKeys(object, state.evidenceRow));
    var close = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Close');
    close.addEventListener('click', function () { closeEvidence(); });
    var actions = el('div', { class: 'evidence-actions' });
    /* While a skill is armed the composer runs that skill, so a question about one record is not offered. */
    if (window.EvidenceInspector && !state.skillRun) {
      var ask = el('button', { type: 'button', class: 'btn btn-quiet evidence-ask' }, 'Ask about this record');
      var askedRow = state.evidenceRow;
      ask.addEventListener('click', function () { askAboutRecord(askedRow, ask); });
      actions.append(ask);
    }
    actions.append(close);
    head.append(heading, actions);

    var body = el('div', { class: 'evidence-body' });
    /* What decided the row: its decision, the criterion, and the record's own line in each
       attached table. Only objects that name their decision fields have one. */
    var summary = window.EvidenceInspector
      ? window.EvidenceInspector.summarize(object, row, sourceById, readEvidenceTable)
      : null;
    if (summary) body.append(window.EvidenceInspector.render(document, summary));
    if (!row.sources.length) {
      body.append(el('p', { class: 'evidence-empty' },
        'The model cited no source for this row. Treat these values as unverified, or check them against the material yourself.'));
    } else {
      if (summary) body.append(el('p', { class: 'evidence-subhead' }, 'Cited material'));
      row.sources.forEach(function (id) {
        var source = sourceById(id);
        if (!source) {
          body.append(el('div', { class: 'evidence-item is-missing' },
            el('h4', null, 'Source not in this workspace'),
            el('p', { class: 'hint' }, 'The object cites “' + id + '”, which is not among the material here. It may have been removed after the object was made.')));
          return;
        }
        var item = el('article', { class: 'evidence-item' });
        item.append(el('h4', null, source.title));
        item.append(el('p', { class: 'evidence-meta' }, originLabel(source) + ' · ' + countLabel(source.text.length, 'character')));
        if (source.recovered) {
          item.append(el('p', { class: 'hint' }, 'Recovered from the question that made this revision.'));
        }
        item.append(el('pre', { class: 'evidence-text' }, source.text));
        var parent = source.parentId ? sourceById(source.parentId) : null;
        if (parent) {
          var original = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Show original: ' + parent.title);
          original.addEventListener('click', function () { focusSource(parent.id); });
          item.append(original);
        }
        var jump = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Show in material');
        jump.addEventListener('click', function () { focusSource(source.id); });
        item.append(jump);
        body.append(item);
      });
    }

    region.replaceChildren(head, body);
    region.hidden = false;
    region.dataset.row = String(state.evidenceRow);
    evidenceOnScreen = { recordId: record.id, row: state.evidenceRow };

    /* Opening rises or settles in once; moving to another row slides the new evidence in from
       the side that row lies on. A refresh of the same row does not move. */
    if (window.EvidenceInspector && shownRow !== state.evidenceRow) {
      var mode = window.EvidenceInspector.motionFor(window);
      if (shownRow < 0) window.EvidenceInspector.enter(region, mode, sheetQuery.matches ? 'sheet' : 'panel');
      else {
        var order = visibleRowOrder();
        window.EvidenceInspector.swap(body, mode, order.indexOf(state.evidenceRow) < order.indexOf(shownRow) ? -1 : 1);
      }
    }
  }

  function syncRowState() {
    var panel = document.getElementById('object-panel');
    if (!panel) return;
    panel.querySelectorAll('[data-row]').forEach(function (node) {
      var r = Number(node.dataset.row);
      node.classList.toggle('is-selected', r === state.evidenceRow);
      if (r === state.evidenceRow) node.setAttribute('aria-current', 'true');
      else node.removeAttribute('aria-current');
    });
    panel.querySelectorAll('[data-evidence]').forEach(function (button) {
      button.setAttribute('aria-expanded', String(Number(button.dataset.evidence) === state.evidenceRow));
    });
  }

  function openEvidence(r) {
    state.evidenceRow = r;
    syncRowState();
    renderEvidence();
    var region = document.getElementById('row-evidence');
    if (region && !region.hidden) {
      /* A phone sheet is already on screen; elsewhere the region is brought into view. */
      if (!sheetQuery.matches) region.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
      var heading = region.querySelector('h3');
      if (heading) heading.focus({ preventScroll: true });
    }
  }

  function closeEvidence() {
    var previous = state.evidenceRow;
    state.evidenceRow = -1;
    syncRowState();
    renderEvidence();
    var panel = document.getElementById('object-panel');
    var trigger = panel && panel.querySelector('[data-evidence="' + previous + '"]');
    if (trigger) trigger.focus();
  }

  /* ------------------------------------------------------------------ */
  /* Asking about one record                                             */
  /*                                                                    */
  /* The next question goes with that record and its evidence only      */
  /* (EvidenceInspector.recordQuestion). Its answer is a reply titled by */
  /* the record; the open work is not revised by it.                    */
  /* ------------------------------------------------------------------ */

  function sanitizeRecordScope(value) {
    if (!value || typeof value !== 'object') return null;
    if (typeof value.recordId !== 'string' || typeof value.label !== 'string' || typeof value.text !== 'string') return null;
    if (!value.label.trim() || value.label.length > 120 || !value.text.trim() || value.text.length > 40000) return null;
    return { recordId: value.recordId, label: value.label, text: value.text };
  }

  /* A scope belongs to the work it was taken from; it ends when that work is no longer open. */
  function openRecordScope() {
    var scope = state.recordScope;
    if (scope && (scope.recordId !== state.activeId || state.skillRun)) state.recordScope = scope = null;
    return scope;
  }

  function composerHintText() {
    if (state.busy) return 'Draft kept · send when this run ends';
    var scope = openRecordScope();
    return scope ? '⌘ / Ctrl + Enter asks about ' + scope.label + ' only' : '⌘ / Ctrl + Enter to send';
  }

  function renderRecordScope() {
    var scope = openRecordScope();
    dom.recordScope.hidden = !scope;
    dom.sourceSummary.hidden = Boolean(scope);
    dom.recordScopeLabel.textContent = scope ? scope.label : '';
    dom.recordScopeChip.title = scope ? 'Show what your next question sends' : '';
    dom.recordScopeName.textContent = scope ? scope.label : '';
    dom.recordScopeExcerpt.textContent = !scope ? ''
      : scope.text.length > 1600 ? scope.text.slice(0, 1600) + '\n… ' + (scope.text.length - 1600).toLocaleString() + ' more characters, also sent.'
      : scope.text;
    if (!scope) toggleScopePanel(false);
    if (dom.composerHint) dom.composerHint.textContent = composerHintText();
    return scope;
  }

  function toggleScopePanel(open) {
    var show = Boolean(open && state.recordScope);
    if (dom.recordScopePanel.hidden === !show) return;
    dom.recordScopePanel.hidden = !show;
    dom.recordScopeChip.setAttribute('aria-expanded', String(show));
    if (show && window.EvidenceInspector) {
      window.EvidenceInspector.enter(dom.recordScopePanel, window.EvidenceInspector.motionFor(window), 'panel');
    }
  }

  function askAboutRecord(r, button) {
    var inspector = window.EvidenceInspector;
    var record = activeRecord();
    var rev = currentRevision();
    var row = rev && rev.object.rows[r];
    if (!inspector || !record || !row || state.skillRun) return;
    var object = rev.object;
    var summary = inspector.summarize(object, row, sourceById, readEvidenceTable);
    var scope = state.recordScope = {
      recordId: record.id,
      label: inspector.recordLabel(object, r),
      text: inspector.recordExcerpt(object, r, summary)
    };
    var from = button.getBoundingClientRect();
    var mode = inspector.motionFor(window);
    if (sheetQuery.matches && state.evidenceRow >= 0) {
      /* On a phone the sheet covers the page; it steps aside, without moving focus to the row. */
      state.evidenceRow = -1;
      syncRowState();
      renderEvidence();
    }
    renderContinue();
    toggleScopePanel(true);
    /* Focus first: the field grows when focused, which moves the chip that is measured below. */
    dom.prompt.focus({ preventScroll: true });

    /* The composer comes into view while the record's name flies to its chip. */
    var box = dom.composer.getBoundingClientRect();
    var shift = 0;
    if (box.top < 12 || box.bottom > window.innerHeight) {
      var most = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      var target = Math.min(most, Math.max(0, window.scrollY + box.top - 16));
      shift = target - window.scrollY;
      window.scrollTo({ top: target, behavior: mode === 'full' ? 'smooth' : 'auto' });
    }
    if (mode === 'full') {
      var chip = dom.recordScopeChip.getBoundingClientRect();
      inspector.fly(document, from, { left: chip.left, top: chip.top - shift, width: chip.width, height: chip.height }, scope.label);
      inspector.arrive(dom.recordScopeChip, mode, 420);
    } else {
      inspector.arrive(dom.recordScopeChip, mode, 0);
    }
    persistNow();
    announce('Your next question is about ' + scope.label + ' only.');
  }

  function clearRecordScope() {
    if (!state.recordScope) return;
    state.recordScope = null;
    renderContinue();
    if (window.EvidenceInspector) window.EvidenceInspector.arrive(dom.sourceSummary, 'fade', 0);
    dom.prompt.focus({ preventScroll: true });
    persistNow();
    announce('Your next question uses all material again.');
  }

  /* The row an answer about one record refers to, if it is still in the open revision. */
  function scopeRowIndex(scope) {
    var rev = currentRevision();
    if (!rev || !window.EvidenceInspector || scope.recordId !== state.activeId) return -1;
    for (var i = 0; i < rev.object.rows.length; i += 1) {
      if (window.EvidenceInspector.recordLabel(rev.object, i) === scope.label) return i;
    }
    return -1;
  }

  /* A reply that has just arrived settles in, and is brought into view when it is off screen. */
  function revealReply() {
    if (dom.reply.hidden || !window.EvidenceInspector) return;
    var mode = window.EvidenceInspector.motionFor(window);
    window.EvidenceInspector.enter(dom.reply, mode, 'panel');
    var box = dom.reply.getBoundingClientRect();
    if (box.top < 0 || box.top > window.innerHeight - 96) {
      dom.reply.scrollIntoView({ block: 'nearest', behavior: mode === 'full' ? 'smooth' : 'auto' });
    }
  }

  /* ------------------------------------------------------------------ */
  /* ------------------------------------------------------------------ */
  /* CSV, copy, and file export                                         */
  /*                                                                    */
  /* Export opens the dialog itself: the exact CSV is on screen and the  */
  /* Download link is there to click. The page cannot see whether the    */
  /* browser delivers that file, so it never says the file was saved.    */
  /* ------------------------------------------------------------------ */

  function csvCell(value) {
    var body = String(value === undefined || value === null ? '' : value);
    return /[",\r\n]/.test(body) ? '"' + body.replace(/"/g, '""') + '"' : body;
  }

  function toCsv(object) {
    if (object.periodShift && state.calc.module) object = state.calc.module.scenarioForExport(object);
    var hasEdits = object.rows.some(function (row) { return row.editedFields && row.editedFields.length; });
    var header = object.fields.concat(hasEdits ? ['Edited locally', 'Sources'] : ['Sources']);
    var lines = [header.map(csvCell).join(',')];
    object.rows.forEach(function (row) {
      var cells = object.fields.map(function (field, i) { return cellValue(row, i); });
      var sources = row.sources.map(function (id) {
        var source = sourceById(id);
        return source ? source.title : id;
      }).join('; ');
      if (hasEdits) cells.push((row.editedFields || []).join(', '));
      lines.push(cells.concat([sources]).map(csvCell).join(','));
    });
    return lines.join('\r\n');
  }

  function exportFilename() {
    var record = activeRecord();
    return slug(record ? record.name : 'object') + '.csv';
  }

  function csvBody() {
    var rev = currentRevision();
    if (!rev) return '';
    return '\uFEFF' + toCsv(exportObject(rev.object));
  }

  /* Human-readable text for a view that is not a table, so a memo or a set
     of metrics can leave the page without becoming a CSV first. */
  function blockPlainText(block, ctx) {
    var lines = [block.title];
    ctx.object.rows.forEach(function (row, r) {
      lines.push('');
      lines.push((r + 1) + '.');
      block.fields.forEach(function (field) {
        var column = ctx.index.get(field);
        var value = displayValue(ctx, row, r, column);
        lines.push(field + ': ' + (hasText(value) ? value : '—'));
      });
    });
    return lines.join('\n');
  }

  var copyUrl = null;

  function openCopyDialog(title, hint, body, downloadName, mimeType) {
    dom.copyTitle.textContent = title;
    dom.copyHint.textContent = hint;
    dom.copyText.value = body;
    dom.copyActions.querySelectorAll('[data-export-link]').forEach(function (node) { node.remove(); });
    if (copyUrl) { URL.revokeObjectURL(copyUrl); copyUrl = null; }
    if (downloadName) {
      /* The textarea normalises line endings, so the file is built from what
         is on screen: the download and the visible text are the same bytes. */
      copyUrl = URL.createObjectURL(new Blob([dom.copyText.value], { type: mimeType || 'text/csv;charset=utf-8' }));
      var link = el('a', {
        class: 'btn btn-primary',
        href: copyUrl,
        download: downloadName,
        'data-export-link': 'true'
      }, 'Download ' + downloadName);
      link.addEventListener('click', function () {
        announce('Download requested: ' + downloadName + '.');
      });
      dom.copyActions.prepend(link);
    }
    if (typeof dom.copyDialog.showModal === 'function') {
      dom.copyDialog.showModal();
      window.setTimeout(function () {
        if (downloadName) link.focus();
        else { dom.copyText.focus(); dom.copyText.select(); }
      }, 0);
    } else {
      showBanner('This browser cannot open the export dialog. ' + hint, 'warn');
    }
  }

  async function copyText(body, name) {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('this browser has no clipboard write');
      }
      await navigator.clipboard.writeText(body);
      announce(name + ' copied to the clipboard.');
      return true;
    } catch (error) {
      openCopyDialog('Copy ' + name,
        'The clipboard was blocked, so the text is here to select and copy with ⌘C or Ctrl+C.', body);
      return false;
    }
  }

  async function copyCsv() {
    if (!currentRevision()) return;
    if (currentRevision().object.periodShift) await ensureCalculations();
    await copyText(toCsv(exportObject(currentRevision().object)), 'CSV');
  }

  async function exportCsv() {
    if (!currentRevision()) return;
    if (currentRevision().object.periodShift) await ensureCalculations();
    var filename = exportFilename();
    openCopyDialog('Export ' + filename,
      'Download ' + filename + ' below, or select the text. The page cannot confirm that the file arrived.',
      csvBody(), filename);
  }

  function announce(message) {
    dom.formStatus.textContent = message;
    window.setTimeout(function () {
      if (dom.formStatus.textContent === message) dom.formStatus.textContent = '';
    }, 4000);
  }

  /* ------------------------------------------------------------------ */
  /* Canvas interactions: context and connector access                    */
  /* ------------------------------------------------------------------ */

  /* The context every registered interaction receives. It is built fresh for
     each call, so it reflects the open record and revision at that moment. */
  function interactionContext() {
    var record = activeRecord();
    var rev = currentRevision();
    var open = Boolean(record && rev);
    return {
      record: open ? record : null,
      rev: open ? rev : null,
      object: open ? rev.object : null,
      records: state.records,
      skills: state.skills,
      editable: open && record.revisionIndex === record.revisions.length - 1,
      persist: persistNow,
      refresh: function () { renderAll({ animate: false }); },
      openRecord: openRecord,
      setPrompt: function (value) {
        dom.prompt.value = String(value === null || value === undefined ? '' : value);
        state.draft = dom.prompt.value;
        autosize();
        persistNow();
      },
      readConnections: readConnectionSummaries,
      saveConnectionMapping: saveConnectionMappingFor,
      readConnector: readConnectorFor,
      report: function (message) { showBanner(String(message), 'warn'); }
    };
  }

  function connectionLibrary() {
    var lib = window.CanvasLibrary;
    return lib && lib.core && typeof lib.core.readLibrary === 'function' ? lib : null;
  }

  /* Connector summaries from the library's public core reader. No URLs,
     credentials or sandbox grants are passed on. */
  function readConnectionSummaries() {
    var lib = connectionLibrary();
    if (!lib) return [];
    return lib.core.readLibrary(window.localStorage).connectors.map(function (connector) {
      return {
        id: connector.id,
        name: connector.name,
        kind: connector.kind,
        key: connector.key,
        mapping: connector.mapping,
        disabled: connector.disabled,
        fields: connector.fields.map(function (field) { return { source: field.source, label: field.label }; })
      };
    });
  }

  /* A connector call succeeds only with an explicit { ok: true } result. An
     unavailable API, a refusal or a malformed answer rejects, and the failure
     is shown in the banner. Nothing local is written, so the previous mapping
     stays as it was. */
  function settleConnectorCall(pending, label) {
    return Promise.resolve(pending).then(function (result) {
      if (!result || typeof result !== 'object' || result.ok !== true) {
        throw new Error(label + ' did not succeed' + (result && typeof result.message === 'string' ? ': ' + result.message : '.'));
      }
      return result;
    }).catch(function (error) {
      showBanner(error.message, 'error');
      throw error;
    });
  }

  function saveConnectionMappingFor(id, mapping) {
    var lib = connectionLibrary();
    if (!lib || typeof lib.saveConnectionMapping !== 'function') {
      return settleConnectorCall(Promise.reject(new Error('The connector library has no saveConnectionMapping in this build.')), 'Saving the mapping');
    }
    return settleConnectorCall(lib.saveConnectionMapping(String(id), mapping), 'Saving the mapping');
  }

  function readConnectorFor(id, options) {
    var lib = connectionLibrary();
    if (!lib || typeof lib.readConnectorSnapshot !== 'function') {
      return settleConnectorCall(Promise.reject(new Error('CanvasLibrary.readConnectorSnapshot is not in this build.')), 'Reading the connector');
    }
    return settleConnectorCall(lib.readConnectorSnapshot(String(id), options || {}), 'Reading the connector');
  }

  /* The SDK agent scope for the ordinary result. It is used only when the SDK
     exposes OperatorSDK.mountAgent; nothing is simulated when it is absent. The
     only controls it may drive are ones marked with allowLocal. */
  function mountAgentFor(panel) {
    var sdk = window.OperatorSDK;
    if (!sdk || typeof sdk.mountAgent !== 'function') return null;
    try {
      return sdk.mountAgent(interactionContext(), panel);
    } catch (error) {
      showBanner('The SDK agent scope could not mount on this result: ' + error.message, 'warn');
      return null;
    }
  }

  /* Page-level controls sit above the result and render before any object exists. */
  function renderInteractionPage() {
    var host = document.getElementById('interaction-page');
    if (!host || !window.CanvasInteractions) return;
    var ids = window.CanvasInteractions.mountPage(host, interactionContext());
    host.hidden = ids.length === 0;
  }

  /* ------------------------------------------------------------------ */
  /* SDK: ui-button + window.workspaceBridge                             */
  /* ------------------------------------------------------------------ */

  function sdkBridge() {
    var bridge = window.workspaceBridge;
    return bridge && typeof bridge.snapshot === 'function' && typeof bridge.act === 'function' ? bridge : null;
  }

  function sdkButton(label, className, onClick, ariaLabel) {
    var button = el('button', { type: 'button', class: className, 'aria-label': ariaLabel || null }, label);
    button.addEventListener('click', onClick);
    return el('ui-button', null, button);
  }

  function verifySdk(panel, attempt) {
    var chip = panel.querySelector('.chip.sdk');
    if (!chip) return;
    var bridge = sdkBridge();
    if (!bridge) {
      chip.textContent = 'SDK not loaded';
      chip.classList.add('warn');
      return;
    }
    var entries;
    try { entries = bridge.snapshot() || []; } catch (error) {
      chip.textContent = 'SDK unreadable';
      chip.classList.add('warn');
      chip.title = 'The UI SDK bridge could not read this page: ' + error.message;
      return;
    }
    var labels = new Set();
    panel.querySelectorAll('ui-button > button').forEach(function (button) {
      labels.add((button.getAttribute('aria-label') || button.textContent || '').trim());
    });
    var found = entries.filter(function (entry) {
      return entry && entry.label && labels.has(entry.label);
    }).length;

    /* The bridge builds its list on the next microtask after a component
       connects, so a first look can legitimately be empty. Retry twice
       before claiming nothing is readable. */
    attempt = attempt || 0;
    if (!found && attempt < 2) {
      window.setTimeout(function () {
        if (panel.isConnected) verifySdk(panel, attempt + 1);
      }, 120);
      return;
    }
    if (found) {
      chip.classList.remove('warn');
      chip.textContent = 'SDK · ' + found;
      chip.title = found + ' control' + (found === 1 ? '' : 's') + ' in this object are readable by the UI SDK bridge. Open “Agent view” to see them.';
    } else {
      chip.textContent = 'SDK · none';
      chip.classList.add('warn');
      chip.title = 'The bridge did not list any control from this object.';
    }
  }

  function buildAgentView(panel) {
    var details = el('details', { class: 'agent-view' });
    var summary = el('summary');
    summary.append('Agent view');
    summary.append(el('span', { class: 'chip' }, 'UI SDK'));
    details.append(summary);
    details.append(el('p', { class: 'hint' },
      'This panel is built from the bundled UI SDK components. The list is window.workspaceBridge.snapshot(); “Press” sends a real step through bridge.act().'));
    var status = el('p', { class: 'agent-status', role: 'status', 'aria-live': 'polite' });
    var list = el('div', { class: 'agent-list', 'data-agent-list': '' });
    var json = el('pre', { class: 'agent-json', 'data-agent-json': '' });
    details.append(list, json, status);
    details.addEventListener('toggle', function () {
      if (details.open) refreshAgentView(panel);
    });
    return details;
  }

  function refreshAgentView(panel) {
    var list = panel.querySelector('[data-agent-list]');
    var json = panel.querySelector('[data-agent-json]');
    if (!list || !json) return;
    list.replaceChildren();
    json.textContent = '';

    var bridge = sdkBridge();
    if (!bridge) {
      list.append(el('p', { class: 'hint' }, 'The UI SDK did not load, so this page has no bridge.'));
      return;
    }
    var entries;
    try { entries = bridge.snapshot() || []; } catch (error) {
      list.append(el('p', { class: 'hint' }, 'The SDK could not read the page: ' + error.message));
      return;
    }
    var status = panel.querySelector('.agent-status');
    var shown = entries.filter(function (entry) { return entry && entry.label; });
    if (!shown.length) {
      list.append(el('p', { class: 'hint' }, 'The SDK reported no labelled controls on the page.'));
    }
    shown.slice(0, 40).forEach(function (entry) {
      var item = el('div', { class: 'agent-item' });
      item.append(el('code', { class: 'agent-ref' }, entry.ref || '—'));
      item.append(el('span', { class: 'agent-label' }, entry.label));
      if (entry.kind) item.append(el('span', { class: 'chip' }, entry.kind));
      var actions = Array.isArray(entry.actions) ? entry.actions : [];
      if (actions.indexOf('press') !== -1) {
        var press = el('button', { type: 'button', class: 'btn btn-row' }, 'Press');
        press.addEventListener('click', function () { pressThroughSdk(panel, entry.ref, status); });
        item.append(press);
      }
      list.append(item);
    });
    if (shown.length > 40) {
      list.append(el('p', { class: 'hint' }, 'And ' + (shown.length - 40) + ' more controls.'));
    }
    try { json.textContent = JSON.stringify(entries, null, 2).slice(0, 12000); }
    catch (error) { json.textContent = 'The snapshot could not be serialised: ' + error.message; }
  }

  async function pressThroughSdk(panel, ref, status) {
    var bridge = sdkBridge();
    if (!bridge) return;
    if (status && status.isConnected) status.textContent = 'Pressing…';
    try {
      var result = await bridge.act({ steps: [{ ref: ref, action: 'press' }] });
      if (status && status.isConnected) {
        status.textContent = result && result.ok === false
          ? 'The SDK reported that the press did not take.'
          : 'Pressed through the SDK.';
      }
    } catch (error) {
      if (status && status.isConnected) status.textContent = 'The SDK could not press it: ' + error.message;
    }
    var live = document.getElementById('object-panel');
    if (live && live === panel) refreshAgentView(panel);
  }

  function wireSdk() {
    state.sdkAvailable = Boolean(sdkBridge());
    var bridge = sdkBridge();
    if (!bridge || typeof bridge.subscribe !== 'function') return;
    try {
      bridge.subscribe(function () {
        var panel = document.getElementById('object-panel');
        var details = panel && panel.querySelector('.agent-view');
        if (details && details.open) refreshAgentView(panel);
      });
    } catch (error) {
      console.warn('[workspace] UI SDK subscribe failed:', error);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Replies, turns, status                                              */
  /* ------------------------------------------------------------------ */

  function renderReply() {
    var reply = state.reply;
    var hasReply = reply && (hasText(reply.text) || (reply.citations && reply.citations.length));
    dom.reply.hidden = !hasReply;
    dom.replyText.textContent = reply ? reply.text : '';
    dom.citations.replaceChildren();
    /* An answer about one record is titled by it; the title opens that row's evidence while
       the row is still in the open revision. */
    var scope = reply && reply.scope && typeof reply.scope.label === 'string' && reply.scope.label ? reply.scope : null;
    dom.replyScope.replaceChildren();
    dom.replyScope.hidden = !scope;
    if (scope) {
      var at = scopeRowIndex(scope);
      var tag = at >= 0
        ? el('button', { type: 'button', class: 'reply-record', title: 'Show the evidence for ' + scope.label }, scope.label)
        : el('span', { class: 'reply-record' }, scope.label);
      if (at >= 0) tag.addEventListener('click', function () { openEvidence(at); });
      dom.replyScope.append(tag);
      if (typeof scope.question === 'string' && scope.question) dom.replyScope.append(el('span', { class: 'reply-question' }, scope.question));
    }
    if (!reply) return;
    if (reply.requestForMaterial) {
      var add = el('button', { type: 'button', class: 'btn btn-ghost' }, 'Paste records for this request');
      add.addEventListener('click', function () {
        if (!dom.prompt.value.trim()) dom.prompt.value = reply.requestForMaterial;
        autosize();
        openPastePanel();
      });
      dom.citations.append(add);
    }

    var seen = new Set();
    (reply.citations || []).forEach(function (id) {
      if (seen.has(id)) return;
      seen.add(id);
      var source = sourceById(id);
      var chip = el('button', {
        type: 'button',
        class: 'cite' + (source ? '' : ' is-missing'),
        title: source ? 'Show this material' : 'This id is not among the material you supplied'
      }, source ? source.title : 'Unknown source: ' + id);
      if (source) chip.addEventListener('click', function () { focusSource(source.id); });
      dom.citations.append(chip);
    });
  }

  function renderTurns() {
    var earlier = state.turns.slice(0, Math.max(0, state.turns.length - 2));
    dom.turns.hidden = earlier.length < 2;
    dom.turnsCount.textContent = earlier.length ? '(' + earlier.length + ')' : '';
    dom.turnsList.replaceChildren();
    if (dom.turns.hidden) return;
    earlier.forEach(function (turn) {
      var item = el('li', { class: 'turn' });
      item.append(el('span', { class: 'turn-role' }, turn.role === 'user' ? 'You' : 'Reply'));
      item.append(el('p', { class: 'turn-text' }, turn.content || '—'));
      dom.turnsList.append(item);
    });
  }

  function renderStatus() {
    var visible = state.busy && Boolean(state.status);
    dom.status.hidden = !visible;
    dom.statusText.textContent = visible ? state.status : '';
  }

  function syncBusy() {
    var turned = state.busy !== composerBusy;
    composerBusy = state.busy;
    dom.ask.disabled = state.busy;
    document.getElementById('canvas-new-work').disabled = state.busy;
    renderAskScope();
    dom.attach.disabled = dom.pasteToggle.disabled = dom.addPaste.disabled = Boolean(state.sample && state.busy);
    dom.stop.hidden = !state.busy;
    dom.prompt.setAttribute('aria-busy', String(state.busy));
    /* The question field stays open during a run; what is typed there waits for the run. */
    if (dom.composerHint) dom.composerHint.textContent = composerHintText();
    if (state.busy) dom.formStatus.textContent = '';
    refreshFirstUse();
    if (turned) composerTurn(state.busy);
  }

  /* Composer motion (docs/adr/0008-live-ledger-motion.md): one-shot, played when a run starts
     or ends, never looping. Reduced motion keeps only short fades. */
  var composerBusy = false;
  var EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

  function playOnce(node, frames, timing) {
    return node && typeof node.animate === 'function' ? node.animate(frames, timing) : null;
  }

  function composerTurn(busy) {
    var fade = reduceMotion.matches;
    /* Ask reads Working… during a run and Ask after it; a short blur-fade joins the two words. */
    playOnce(dom.ask, fade ? [{ opacity: 0.6 }, { opacity: 1 }]
      : [{ opacity: 0.55, filter: 'blur(2px)' }, { opacity: 1, filter: 'blur(0)' }],
      { duration: fade ? 150 : 220, easing: EASE_OUT });
    if (busy) {
      playOnce(dom.stop, fade ? [{ opacity: 0 }, { opacity: 1 }]
        : [{ opacity: 0, transform: 'scale(0.96)', filter: 'blur(2px)' }, { opacity: 1, transform: 'scale(1)', filter: 'blur(0)' }],
        { duration: fade ? 150 : 200, easing: EASE_OUT });
      return;
    }
    /* A draft written during the run is ready to send: one ring around Ask, once. */
    if (dom.prompt.value.trim() && !dom.ask.disabled) {
      playOnce(dom.ask, fade ? [{ opacity: 0.6 }, { opacity: 1 }]
        : [{ boxShadow: '0 0 0 0 rgba(29, 107, 79, 0.45)' }, { boxShadow: '0 0 0 8px rgba(29, 107, 79, 0)' }],
        { duration: fade ? 150 : 720, easing: EASE_OUT });
    }
  }

  /* Changes of work (docs/adr/0008-live-ledger-motion.md): opening saved work, starting new work
     and a run's result taking the live panel's place. The change is made at once, inside the
     action that asks for it, so the page, the saved state and anything read straight afterwards
     (a reload, a keypress, a script) already see the new work. The motion follows the change:
     the work area eases in, a heading whose words changed blurs in, and the composer glides from
     where it was. Reduced motion keeps only the short fade; a hidden tab gets none. */
  function changeView(update) {
    var heading = document.getElementById('stage-title');
    var before = heading ? heading.textContent : '';
    var from = dom.composer && dom.composer.getClientRects().length ? dom.composer.getBoundingClientRect() : null;
    update();
    if (document.hidden) return;
    var fade = reduceMotion.matches;
    playOnce(document.getElementById('work'), [{ opacity: fade ? 0.6 : 0.3 }, { opacity: 1 }],
      { duration: fade ? 150 : 220, easing: EASE_OUT });
    if (fade) return;
    if (heading && heading.textContent !== before) {
      playOnce(heading, [{ opacity: 0.2, filter: 'blur(3px)' }, { opacity: 1, filter: 'blur(0)' }],
        { duration: 320, easing: 'ease' });
    }
    if (from && dom.composer.getClientRects().length) {
      var to = dom.composer.getBoundingClientRect();
      var dx = from.left - to.left;
      var dy = from.top - to.top;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
        playOnce(dom.composer, [{ transform: 'translate(' + dx + 'px, ' + dy + 'px)' }, { transform: 'none' }],
          { duration: 420, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
      }
    }
  }

  /* Send pressed during a run: nothing is sent, and the hint says why instead of staying silent. */
  function flashComposerHint() {
    if (!dom.composerHint) return;
    playOnce(dom.composerHint, [{ color: '#1d6b4f', opacity: 1 }, { color: '#6b776f', opacity: 1 }],
      { duration: reduceMotion.matches ? 150 : 900, easing: EASE_OUT });
  }

  function renderAskScope() {
    var sample = Boolean(state.sample && activeRecord()?.sample);
    dom.askExample.hidden = !sample;
    dom.askExample.disabled = state.busy;
    dom.ask.textContent = state.busy ? 'Working…' : sample ? 'Ask separately' : 'Ask';
  }

  function renderContinue() {
    renderAskScope();
    var scope = renderRecordScope();
    if (state.skillRun) {
      dom.composer.closest('.shell').classList.remove('has-open-work');
      dom.continueRow.hidden = true;
      document.getElementById('stage-title').textContent = 'Run “' + state.skillRun.skill.name + '” on a fresh packet';
      dom.prompt.placeholder = 'Paste or describe the fresh packet…';
      return;
    }
    var record = activeRecord();
    var isFollowUp = Boolean(record && state.continueId === record.id);
    dom.composer.closest('.shell').classList.toggle('has-open-work', isFollowUp);
    document.getElementById('stage-title').textContent = isFollowUp ? (record.sample ? 'Ask about the example or start your own work' : 'Continue this work') : 'What are you working on?';
    dom.prompt.placeholder = scope ? 'Ask about ' + scope.label + '…'
      : isFollowUp ? 'Ask a follow-up or describe a change…' : 'Ask a question, paste a meeting note, or drop in a CRM export…';
    /* A question about one record neither continues the open work nor starts a new object. */
    if (scope) { dom.continueRow.hidden = true; return; }
    if (state.sample && state.sample.active) { dom.continueRow.hidden = true; return; }
    if (!record) { dom.continueRow.hidden = true; return; }
    var continuing = state.continueId === record.id;
    dom.continueRow.hidden = false;
    dom.continueText.textContent = continuing
      ? 'Continuing “' + (record.name || 'Untitled object') + '”'
      : 'The next reply starts a new object';
    dom.toggleContinue.textContent = continuing ? 'Start a new object' : 'Continue “' + (record.name || 'Untitled object') + '”';
    dom.toggleContinue.dataset.continuing = continuing ? 'true' : 'false';
  }

  function renderAll(options) {
    renderSources();
    renderLibrary();
    renderSkills();
    renderRunBar();
    renderReply();
    refreshFirstUse();
    renderWork(options);
    renderInteractionPage();
    renderContinue();
    renderStatus();
  }

  function renderWork(options) {
    document.getElementById('canvas-new-work').hidden = Boolean(state.sample || state.skillRun || (!activeRecord() && !state.reply));
    var animate = Boolean(options && options.animate);
    var record = activeRecord();
    var rev = currentRevision();
    if (record && rev) renderPanel({ animate: animate });
    else {
      dom.objectHost.replaceChildren();
      evidenceOnScreen = null;
    }
    renderTurns();
    var firstUse = window.FirstUse && typeof window.FirstUse.isVisible === 'function' && window.FirstUse.isVisible();
    dom.empty.hidden = Boolean(firstUse || state.busy || (state.sample && state.sample.active) ||
      (record && rev) || (state.reply && hasText(state.reply.text)));
  }

  /* ------------------------------------------------------------------ */
  /* Library                                                             */
  /* ------------------------------------------------------------------ */

  function renderLibrary() {
    dom.libraryCount.textContent = String(state.records.length);
    dom.libraryList.replaceChildren();
    if (!state.records.length) {
      dom.libraryList.append(el('li', { class: 'hint' }, 'Nothing saved yet. Objects you keep appear here.'));
      return;
    }
    var sorted = state.records.slice().sort(function (a, b) {
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
    sorted.forEach(function (record) {
      var item = el('li', { class: 'library-item' });
      var open = el('button', { type: 'button', class: 'library-open' }, record.name || 'Untitled object');
      open.addEventListener('click', function () {
        if (record.id === state.activeId || state.busy || state.skillRun) { openRecord(record.id); return; }
        changeView(function () { openRecord(record.id); });
      });
      item.append(open);
      var meta = el('p', { class: 'library-meta' },
        countLabel(record.revisions.length, 'revision') + ' · ' + (fmtWhen(record.updatedAt) || 'unsaved'));
      if (record.sample) meta.append(' ', el('span', { class: 'chip' }, 'Sample'));
      item.append(meta);

      var actions = el('div', { class: 'library-actions' });
      actions.append(buildRename(record));
      actions.append(buildDelete(record));
      item.append(actions);
      dom.libraryList.append(item);
    });
  }

  function buildRename(record) {
    var button = el('button', { type: 'button', class: 'btn btn-quiet' }, 'Rename');
    button.addEventListener('click', function () {
      var item = button.closest('.library-item');
      var open = item && item.querySelector('.library-open');
      if (!open) return;
      var input = el('input', { class: 'library-rename', value: record.name, 'aria-label': 'New name for this object' });
      open.replaceWith(input);
      input.focus();
      input.select();

      var done = false;
      function commit() {
        if (done) return;
        done = true;
        var name = input.value.trim();
        if (name) {
          record.name = name;
          var rev = record.revisions[record.revisionIndex];
          if (rev) rev.object.title = name;
          persistNow();
          if (state.activeId === record.id) renderWork({ animate: false });
        }
        renderLibrary();
      }
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') { event.preventDefault(); commit(); }
        if (event.key === 'Escape') { event.preventDefault(); done = true; renderLibrary(); }
      });
      input.addEventListener('blur', commit);
    });
    return button;
  }

  function buildDelete(record) {
    var button = el('button', { type: 'button', class: 'btn btn-quiet danger' }, 'Delete');
    var armed = false;
    var timer = null;
    button.addEventListener('click', function () {
      if (!armed) {
        armed = true;
        button.textContent = 'Confirm delete';
        button.classList.add('is-armed');
        timer = window.setTimeout(function () {
          if (!button.isConnected) return;
          armed = false;
          button.textContent = 'Delete';
          button.classList.remove('is-armed');
        }, 4000);
        return;
      }
      window.clearTimeout(timer);
      if (state.sample && state.sample.recordId === record.id) {
        endSample({ focus: false, silent: true });
      }
      state.records = state.records.filter(function (item) { return item.id !== record.id; });
      if (state.activeId === record.id) {
        state.activeId = null;
        state.continueId = null;
        state.reply = null;
        state.evidenceRow = -1;
      }
      persistNow();
      renderAll({ animate: false });
    });
    return button;
  }

  function startNewWork() {
    if (state.busy || state.sample || state.skillRun) return;
    if (window.LiveSurface) window.LiveSurface.clearStopped();
    state.pendingRequest = null;
    var record = activeRecord();
    if (!record && state.reply && state.turns.length) {
      var fields = ['Speaker', 'Message'];
      var last = state.turns.length - 1;
      var rows = [];
      state.turns.forEach(function (turn, index) {
        var chunks = turn.content.match(/[\s\S]{1,1000}/g) || [''];
        chunks.forEach(function (message) {
          rows.push({cells:[turn.role === 'user' ? 'You' : 'Assistant', message],
            sources:index === last ? (state.reply.citations || []).slice() : []});
        });
      });
      var name = state.turns[0].content.slice(0, 96) || 'Conversation';
      applyObject({object:{title:name, kind:'conversation', fields:fields, rows:rows, notes:[],
        blocks:[{view:'document',title:name,fields:fields}], formulas:[]}, notes:[]},
        {answer:state.reply.text,prompt:state.turns[0].content,citations:state.reply.citations || [],sources:contextSources()});
      record = activeRecord();
    }
    if (!record) return;
    record.draft = dom.prompt.value;
    record.sources = clone(state.sources);
    state.sources = [];
    state.turns = [];
    state.reply = null;
    state.activeId = state.continueId = null;
    dom.prompt.value = state.draft = '';
    state.evidenceRow = -1;
    state.tableOverride.clear();
    document.title = 'Operator';
    autosize();
    persistNow();
    renderAll({animate:false});
    dom.prompt.focus();
  }

  function openRecord(id) {
    var record = state.records.find(function (item) { return item.id === id; });
    if (!record || state.busy) return;
    if (window.LiveSurface) window.LiveSurface.clearStopped();
    if (state.skillRun) {
      showBanner('Stop using the skill before opening saved work.', 'warn');
      return;
    }
    var alreadySample = Boolean(state.sample && state.sample.active && state.sample.recordId === id);
    if (state.sample && state.sample.active && !alreadySample) {
      endSample({ focus: false, silent: true });
    }
    /* Opening a saved sample puts the operator's own context aside, not on
       top of the sample's material. Start my own work brings it back. */
    var ownContext = record.sample && !alreadySample ? snapshotOwnContext() : null;
    var current = activeRecord();
    var carry = !record.sample && (!current || current.id === record.id) ? state.sources : [];
    if (current && current.id !== id) current.draft = dom.prompt.value;
    if (!dom.prompt.value || current && current.id !== id) {
      dom.prompt.value = state.draft = record.draft || '';
      autosize();
    }
    state.activeId = record.id;
    state.continueId = record.id;
    record.revisionIndex = Math.max(0, Math.min(record.revisionIndex, record.revisions.length - 1));
    state.sources = mergeById(clone(record.sources || []).concat(carry));
    state.turns = clone(record.turns || []);
    var rev = currentRevision();
    recoverInlineSources(rev);
    state.reply = rev ? { text: rev.answer, citations: rev.citations, sources: rev.sources || [] } : null;
    if (rev && rev.edited) refreshRuleSummary(rev);
    state.evidenceRow = -1;
    state.tableOverride.clear();
    if (record.sample) {
      if (alreadySample) {
        state.sample.label = record.sampleLabel || state.sample.label;
      } else {
        state.sample = sampleContextFor(record, ownContext);
        state.draft = '';
        dom.prompt.value = '';
        autosize();
      }
    }
    dom.library.open = false;
    persistNow();
    /* Opening saved work is not a creation: the panel is already there. */
    renderAll({ animate: false });
  }

  /* ------------------------------------------------------------------ */
  /* Skills: approved rules, kept in this browser                        */
  /* ------------------------------------------------------------------ */

  /* A natural request is only a rule request when it reads like one and a
     completed result is open. "What rule did I use?" stays a question. */
  var REMEMBER_RULE = /(?:^|\n)\s*(?:please\s+)?(?:remember|save|keep|store)\b[^\n]{0,80}\b(?:rule|method|preference|approach)\b/i;

  function isRememberRequest(prompt) {
    return hasText(prompt) && REMEMBER_RULE.test(prompt.trim());
  }

  function teachableResult() {
    var record = activeRecord();
    return Boolean(record && currentRevision() && !(state.sample && state.sample.active));
  }

  function sameOutcomes(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every(function (value, index) { return value === b[index]; });
  }

  /* The exact rule behind a result can already be saved here. Then there is
     nothing new to approve and no button to show. */
  function savedSkillMatches(rule) {
    if (!rule) return false;
    return state.skills.some(function (skill) {
      return skill.name === rule.name &&
        skill.instructions === rule.instructions &&
        sameOutcomes(skill.outcomes, rule.outcomes);
    });
  }

  function openAppliedSkillDialog(rule) {
    var checked = normalizeRevisionSkill(rule);
    if (!checked) {
      showBanner('This result does not carry a readable rule.', 'warn');
      return;
    }
    openSkillDialog({
      mode: 'review',
      origin: 'applied',
      form: {
        name: checked.name,
        instructions: checked.instructions,
        outcomes: checked.outcomes.slice()
      }
    });
  }

  function openTeachDialog() {
    if (state.busy) return;
    if (!teachableResult()) {
      showBanner('Open a result first: a skill is drafted from completed work.', 'warn');
      return;
    }
    var rev = currentRevision();
    openSkillDialog({
      mode: 'teach',
      origin: 'result',
      correction: '',
      originalTask: text(rev.prompt),
      previous: clone(rev.object),
      sources: clone(rev.sources || [])
    });
  }

  function openSkillDialog(options) {
    var opts = options || {};
    state.skillDialog = {
      mode: opts.mode === 'review' ? 'review' : 'teach',
      origin: opts.origin || 'result',
      correction: text(opts.correction),
      original: text(opts.original !== undefined ? opts.original : opts.correction),
      originalTask: text(opts.originalTask),
      warning: text(opts.warning),
      importName: text(opts.importName),
      previous: opts.previous || null,
      sources: Array.isArray(opts.sources) ? opts.sources : [],
      form: opts.form ? clone(opts.form) : { name: '', instructions: '', outcomes: ['', ''] },
      restorePrompt: text(opts.restorePrompt),
      busy: false,
      controller: null,
      token: 0
    };
    var recordSources = opts.origin === 'import' || !currentRevision() ? [] : currentRevision().sources;
    var connectorSources = recordSources.filter(function (source) { return source.capabilityId && source.id.startsWith('cnx-'); });
    state.skillDialog.connectorIds = Array.from(new Set(connectorSources.map(function (source) { return source.capabilityId; })));
    document.getElementById('skill-sources-label').hidden = !connectorSources.length;
    document.getElementById('skill-source-names').textContent = connectorSources.map(function (source) { return source.title.replace(/ · \d+ rows?$/, ''); }).join(', ');
    document.getElementById('skill-reuse-sources').checked = false;
    dom.skills.open = false;
    if (typeof dom.skillDialog.showModal !== 'function') {
      state.skillDialog = null;
      showBanner('This browser cannot open the skill review dialog.', 'warn');
      return;
    }
    if (!dom.skillDialog.open) dom.skillDialog.showModal();
    renderSkillDialog();
    if (state.skillDialog.mode === 'review') {
      dom.skillName.focus();
      var checked = skillsApi() ? skillsApi().readSkill(state.skillDialog.form) : null;
      showSkillErrors(checked, false);
    } else if (opts.autoDraft) {
      requestSkillDraft();
    } else {
      dom.skillCorrection.focus();
    }
  }

  function originIsBrief(dialog) {
    if (!dialog || dialog.origin === 'import' || dialog.origin === 'applied') return false;
    var wording = text(dialog.original).trim();
    return wording.length < 60 || isRememberRequest(wording);
  }

  function renderSkillDialog() {
    var dialog = state.skillDialog;
    if (!dialog) return;
    var review = dialog.mode === 'review';
    var drafting = Boolean(dialog.busy && !review);
    dom.skillDialogTitle.textContent = review ? 'Review skill before saving' : drafting ? 'Drafting a skill' : 'Teach a skill';
    dom.skillDialogHint.textContent = review
      ? 'Edit anything that does not match. Saving keeps only this rule in this browser.'
      : 'A rule is drafted from the open result and your correction. Nothing is saved until you approve it.';
    dom.skillTeachState.hidden = review;
    dom.skillDraftingState.hidden = !drafting;
    dom.skillReviewState.hidden = !review;

    if (!review) {
      if (dom.skillCorrection.value !== dialog.correction) dom.skillCorrection.value = dialog.correction;
      dom.skillCorrection.readOnly = Boolean(dialog.busy);
    } else {
      var hasTask = hasText(dialog.originalTask);
      dom.skillTaskBlock.hidden = !hasTask;
      if (hasTask) dom.skillOriginalTask.textContent = dialog.originalTask;
      if (dialog.origin === 'import') {
        dom.skillOriginLabel.textContent = 'Imported from';
        dom.skillOriginal.textContent = dialog.importName || 'a file on this device';
      } else if (dialog.origin === 'applied') {
        dom.skillOriginLabel.textContent = 'Applied rule';
        dom.skillOriginal.textContent = 'The exact rule this result used. Edit anything before saving.';
      } else {
        dom.skillOriginLabel.textContent = 'Your correction';
        dom.skillOriginal.textContent = dialog.original || 'No correction text was supplied.';
      }
      var brief = originIsBrief(dialog);
      dom.skillOriginNote.hidden = !brief;
      dom.skillOriginNote.textContent = 'Your correction was brief, so the rule below may infer more than you meant. Check every line.';
      dom.skillName.value = dialog.form.name;
      dom.skillInstructions.value = dialog.form.instructions;
      /* A warning proposal can arrive with no outcome labels. Show two empty
         rows so the operator can type the approved vocabulary first. */
      var minimum = skillsApi() ? skillsApi().OUTCOMES_MIN : 2;
      while (dialog.form.outcomes.length < minimum) dialog.form.outcomes.push('');
      renderOutcomeEditor();
      var usable = dialog.form.outcomes.filter(function (value) { return text(value).trim() !== ''; }).length;
      var warning = dialog.warning;
      if (!warning && usable < minimum) {
        warning = 'Add at least ' + minimum + ' outcome labels before saving.';
      }
      dom.skillWarning.hidden = !warning;
      dom.skillWarning.textContent = warning || '';
    }

    dom.skillDraft.hidden = review;
    dom.skillSave.hidden = !review;
    dom.skillRedraft.hidden = !review || dialog.origin === 'import' || dialog.origin === 'applied';
    dom.skillDiscard.hidden = !review;
    dom.skillCancel.textContent = dialog.busy ? 'Stop drafting' : 'Cancel';
    dom.skillDraft.disabled = Boolean(dialog.busy);
    dom.skillRedraft.disabled = Boolean(dialog.busy);
    dom.skillSave.disabled = Boolean(dialog.busy);
    dom.skillDialog.setAttribute('aria-busy', String(Boolean(dialog.busy)));
    if (review) updateSaveAvailability();
  }

  function renderOutcomeEditor() {
    var dialog = state.skillDialog;
    if (!dialog) return;
    var api = skillsApi();
    var max = api ? api.OUTCOMES_MAX : 6;
    var min = api ? api.OUTCOMES_MIN : 2;
    var labelMax = api ? api.OUTCOME_MAX : 60;
    dom.skillOutcomes.replaceChildren();
    dialog.form.outcomes.forEach(function (value, index) {
      var row = el('li', { class: 'outcome-row' });
      row.append(el('span', { class: 'outcome-index', 'aria-hidden': 'true' }, String(index + 1)));
      var input = el('input', {
        type: 'text',
        id: 'skill-outcome-' + (index + 1),
        maxlength: String(labelMax),
        'aria-label': 'Outcome ' + (index + 1),
        'data-outcome': String(index),
        value: value,
        autocomplete: 'off'
      });
      input.addEventListener('input', function () {
        dialog.form.outcomes[index] = input.value;
        clearSkillErrors();
        updateSaveAvailability();
      });
      row.append(input);

      var actions = el('div', { class: 'outcome-actions' });
      var up = el('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': 'Move outcome ' + (index + 1) + ' up', disabled: index === 0 }, '↑');
      up.addEventListener('click', function () { moveOutcome(index, -1); });
      var down = el('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': 'Move outcome ' + (index + 1) + ' down', disabled: index === dialog.form.outcomes.length - 1 }, '↓');
      down.addEventListener('click', function () { moveOutcome(index, 1); });
      var remove = el('button', {
        type: 'button',
        class: 'btn btn-quiet',
        'aria-label': 'Remove outcome ' + (index + 1),
        disabled: dialog.form.outcomes.length <= min
      }, '×');
      remove.addEventListener('click', function () { removeOutcome(index); });
      actions.append(up, down, remove);
      row.append(actions);
      dom.skillOutcomes.append(row);
    });
    dom.skillAddOutcome.disabled = dialog.form.outcomes.length >= max;
    updateSaveAvailability();
  }

  /* Save stays disabled only while the approved vocabulary is too small to
     approve. Other validation errors are reported when Save is pressed, so
     the reason is visible instead of a dead button. */
  function updateSaveAvailability() {
    var dialog = state.skillDialog;
    if (!dialog) return;
    var api = skillsApi();
    var minimum = api ? api.OUTCOMES_MIN : 2;
    var usable = dialog.form.outcomes.filter(function (value) { return text(value).trim() !== ''; }).length;
    dom.skillSave.disabled = Boolean(dialog.busy) || usable < minimum;
  }

  function syncOutcomeForm() {
    var dialog = state.skillDialog;
    if (!dialog) return;
    var inputs = dom.skillOutcomes.querySelectorAll('input[data-outcome]');
    if (!inputs.length) return;
    dialog.form.outcomes = Array.prototype.map.call(inputs, function (input) { return input.value; });
  }

  function moveOutcome(index, direction) {
    var dialog = state.skillDialog;
    if (!dialog) return;
    syncOutcomeForm();
    var list = dialog.form.outcomes;
    var next = index + direction;
    if (next < 0 || next >= list.length) return;
    var moved = list.splice(index, 1)[0];
    list.splice(next, 0, moved);
    renderOutcomeEditor();
    clearSkillErrors();
    focusOutcomeControl(next, direction < 0 ? 'up' : 'down');
  }

  function removeOutcome(index) {
    var dialog = state.skillDialog;
    if (!dialog) return;
    syncOutcomeForm();
    var api = skillsApi();
    var min = api ? api.OUTCOMES_MIN : 2;
    if (dialog.form.outcomes.length <= min) return;
    dialog.form.outcomes.splice(index, 1);
    var target = Math.min(index, dialog.form.outcomes.length - 1);
    renderOutcomeEditor();
    clearSkillErrors();
    focusOutcomeControl(target, 'remove');
  }

  /* Reordering is usually keyboard-driven. Keep focus on the same logical
     control instead of dropping it to the body when the rows re-render. */
  function focusOutcomeControl(index, control) {
    var label = control === 'remove'
      ? 'Remove outcome ' + (index + 1)
      : 'Move outcome ' + (index + 1) + ' ' + control;
    var button = dom.skillOutcomes.querySelector('[aria-label="' + label + '"]');
    if (button && !button.disabled) {
      button.focus();
      return;
    }
    var input = dom.skillOutcomes.querySelector('[aria-label="Outcome ' + (index + 1) + '"]');
    if (input) input.focus();
  }

  function addOutcome() {
    var dialog = state.skillDialog;
    if (!dialog) return;
    syncOutcomeForm();
    var api = skillsApi();
    var max = api ? api.OUTCOMES_MAX : 6;
    if (dialog.form.outcomes.length >= max) return;
    dialog.form.outcomes.push('');
    renderOutcomeEditor();
    var inputs = dom.skillOutcomes.querySelectorAll('input[data-outcome]');
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  function syncReviewForm() {
    var dialog = state.skillDialog;
    if (!dialog) return;
    dialog.form.name = dom.skillName.value;
    dialog.form.instructions = dom.skillInstructions.value;
    syncOutcomeForm();
  }

  function showSkillErrors(checked, focus) {
    var errors = checked && checked.errors ? checked.errors : {};
    var message = [errors.name, errors.instructions, errors.outcomes].filter(Boolean).join(' ');
    dom.skillStatus.textContent = message;
    dom.skillName.setAttribute('aria-invalid', errors.name ? 'true' : 'false');
    dom.skillInstructions.setAttribute('aria-invalid', errors.instructions ? 'true' : 'false');
    Array.prototype.forEach.call(dom.skillOutcomes.querySelectorAll('input'), function (input) {
      input.setAttribute('aria-invalid', errors.outcomes ? 'true' : 'false');
    });
    if (focus && message) {
      if (errors.name) dom.skillName.focus();
      else if (errors.instructions) dom.skillInstructions.focus();
      else {
        var first = dom.skillOutcomes.querySelector('input');
        if (first) first.focus();
      }
    }
    return !message;
  }

  function clearSkillErrors() {
    if (!state.skillDialog) return;
    dom.skillStatus.textContent = '';
    dom.skillName.setAttribute('aria-invalid', 'false');
    dom.skillInstructions.setAttribute('aria-invalid', 'false');
    Array.prototype.forEach.call(dom.skillOutcomes.querySelectorAll('input'), function (input) {
      input.setAttribute('aria-invalid', 'false');
    });
  }

  async function requestSkillDraft() {
    var dialog = state.skillDialog;
    if (!dialog || dialog.busy) return;
    var api = skillsApi();
    if (!api) {
      dom.skillStatus.textContent = 'The skill client did not load, so no rule can be drafted.';
      return;
    }
    dialog.correction = dom.skillCorrection.value;
    var correction = dialog.correction.trim();
    if (!correction) {
      dom.skillStatus.textContent = 'Say what should change before drafting a rule.';
      dom.skillCorrection.focus();
      return;
    }
    /* The original task is context for reading the correction; it is not
       evidence and it is not the instruction. Run still sends no history. */
    dialog.original = dialog.correction;
    var history = [];
    if (hasText(dialog.originalTask)) {
      history.push({ role: 'user', content: dialog.originalTask.trim().slice(0, 4000) });
    }
    dialog.busy = true;
    dialog.token += 1;
    var token = dialog.token;
    dialog.controller = new AbortController();
    var proposal = null;
    var unexpectedAnswer = false;
    renderSkillDialog();
    dom.skillStatus.textContent = 'Drafting the rule from your correction…';

    try {
      await streamWork({
        prompt: correction,
        sources: dialog.sources,
        history: history,
        previous: dialog.previous,
        skillAction: { type: 'draft' }
      }, function (event) {
        if (state.skillDialog !== dialog || dialog.token !== token) return;
        if (event.type === 'status') {
          dom.skillStatus.textContent = text(event.message) || 'Drafting the rule…';
        } else if (event.type === 'skill-proposal') {
          proposal = event.skill;
        } else if (event.type === 'answer') {
          unexpectedAnswer = true;
        } else if (event.type === 'error') {
          throw new Error(text(event.message) || 'The service reported an error.');
        }
      }, dialog.controller.signal);

      if (state.skillDialog !== dialog || dialog.token !== token) return;
      if (!proposal) {
        throw new Error(unexpectedAnswer
          ? 'This service build answered without a rule proposal. Nothing was saved; your correction is still here.'
          : 'The stream ended without a rule proposal. Nothing was saved.');
      }
      dialog.form = api.toReview(proposal);
      dialog.warning = text(proposal.warning);
      dialog.mode = 'review';
      dialog.returnToReview = false;
      dialog.busy = false;
      dialog.controller = null;
      renderSkillDialog();
      var checked = api.readSkill(dialog.form);
      showSkillErrors(checked, false);
      dom.skillName.focus();
    } catch (error) {
      if (state.skillDialog !== dialog || dialog.token !== token) return;
      dialog.busy = false;
      dialog.controller = null;
      if (!dialog.correction) dialog.correction = dom.skillCorrection.value;
      /* A failed redraft must not strand the draft the operator already
         reviewed: put the review back, with the failure reported. */
      if (dialog.returnToReview) {
        dialog.returnToReview = false;
        dialog.mode = 'review';
        renderSkillDialog();
      } else {
        renderSkillDialog();
      }
      dom.skillStatus.textContent = error && error.name === 'AbortError'
        ? 'Draft stopped. Your correction is still here.'
        : messageForError(error);
    }
  }

  function redraftSkill() {
    var dialog = state.skillDialog;
    if (!dialog || dialog.busy || dialog.origin === 'import') return;
    dialog.mode = 'teach';
    dialog.returnToReview = true;
    if (!dialog.correction) dialog.correction = dialog.original;
    renderSkillDialog();
    requestSkillDraft();
  }

  function saveSkillFromDialog() {
    var dialog = state.skillDialog;
    var api = skillsApi();
    if (!dialog || !api || dialog.busy) return;
    syncReviewForm();
    var checked = api.readSkill(dialog.form);
    if (!showSkillErrors(checked, true)) return;
    var now = new Date().toISOString();
    var skill = {
      id: api.newId(),
      requiredConnectorIds: document.getElementById('skill-reuse-sources').checked ? dialog.connectorIds.slice() : [],
      name: checked.skill.name,
      instructions: checked.skill.instructions,
      outcomes: checked.skill.outcomes.slice(),
      disabled: false,
      createdAt: now,
      updatedAt: now
    };
    /* Duplicates are separate private copies: a same-named rule never
       overwrites the one already here. */
    state.skills.push(skill);
    persistNow();
    renderSkills();
    var fromApplied = dialog.origin === 'applied';
    closeSkillDialog({ restore: false });
    if (fromApplied && activeRecord() && currentRevision()) {
      renderWork({ animate: false });
      var title = document.getElementById('object-title');
      if (title) title.focus();
    }
    announce('Skill “' + skill.name + '” saved in this browser.');
  }

  function closeSkillDialog(options) {
    var dialog = state.skillDialog;
    if (!dialog) {
      if (dom.skillDialog.open) dom.skillDialog.close();
      return;
    }
    if (dialog.controller) {
      try { dialog.controller.abort(); } catch (error) { /* already finished */ }
    }
    clearSkillErrors();
    state.skillDialog = null;
    dom.skillStatus.textContent = '';
    if (dom.skillDialog.open) dom.skillDialog.close();
    if (options && options.restore && dialog.restorePrompt && !hasText(dom.prompt.value)) {
      dom.prompt.value = dialog.restorePrompt;
      state.draft = dialog.restorePrompt;
      autosize();
      persistNow();
    }
  }

  function cancelSkillDialog() {
    closeSkillDialog({ restore: true });
  }

  function exportSkill(skill) {
    var api = skillsApi();
    if (!api) return;
    var body;
    try {
      body = api.exportDocument(skill);
    } catch (error) {
      showBanner(error.message, 'warn');
      return;
    }
    var name = api.exportFilename(skill);
    openCopyDialog('Export ' + name,
      'Download ' + name + ' below. It contains only the rule name, instructions and outcome labels. The page cannot confirm that the file arrived.',
      body, name, 'application/json;charset=utf-8');
  }

  function showSkillsStatus(message) {
    dom.skills.open = true;
    dom.skillsStatus.textContent = message;
    window.setTimeout(function () {
      if (dom.skillsStatus.textContent === message) dom.skillsStatus.textContent = '';
    }, 8000);
  }

  function importSkillFile(file) {
    var api = skillsApi();
    if (!file || !api || state.busy) return;
    if (file.size > api.MAX_FILE_BYTES) {
      showSkillsStatus('This file is larger than a skill export.');
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var parsed = api.parseExport(typeof reader.result === 'string' ? reader.result : '');
      if (!parsed.ok) {
        showSkillsStatus(parsed.message);
        return;
      }
      openSkillDialog({
        mode: 'review',
        origin: 'import',
        importName: file.name,
        original: '',
        form: api.toReview(parsed.skill)
      });
    };
    reader.onerror = function () {
      showSkillsStatus('That file could not be read from this device.');
    };
    reader.readAsText(file);
  }

  function renderSkills() {
    var api = skillsApi();
    dom.skillsCount.textContent = String(state.skills.length);
    dom.skillList.replaceChildren();
    dom.skillsEmpty.hidden = state.skills.length > 0;
    if (!api) {
      dom.skillsEmpty.hidden = false;
      dom.skillsEmpty.textContent = 'The skill client did not load, so skills are unavailable this session.';
      return;
    }
    if (!state.skills.length) {
      dom.skillsEmpty.textContent = 'No skills yet. Open a result and choose Teach a skill… to make one.';
      return;
    }

    state.skills.forEach(function (skill) {
      var item = el('li', { class: 'skill-item', 'data-skill-id': skill.id });
      var head = el('div', { class: 'skill-item-head' });
      head.append(el('h3', { class: 'skill-name' }, skill.name));
      if (skill.disabled) head.append(el('span', { class: 'chip warn' }, 'Disabled'));
      item.append(head);
      item.append(el('p', { class: 'hint skill-instructions', title: skill.instructions }, skill.instructions));

      var outcomes = el('ol', { class: 'skill-outcomes', 'aria-label': 'Outcomes for ' + skill.name });
      skill.outcomes.forEach(function (label) { outcomes.append(el('li', { class: 'chip' }, label)); });
      item.append(outcomes);

      var actions = el('div', { class: 'skill-actions' });
      var selected = Boolean(state.skillRun && state.skillRun.skill.id === skill.id);
      var run = el('button', {
        type: 'button',
        class: 'btn ' + (selected ? 'btn-quiet' : 'btn-primary'),
        'aria-label': 'Run ' + skill.name,
        disabled: state.busy || skill.disabled,
        title: skill.disabled ? 'Enable this skill before running it' : 'Run on a fresh packet'
      }, selected ? 'Running' : 'Run');
      run.addEventListener('click', function () { selectSkill(skill); });
      actions.append(run);

      var toggle = el('button', {
        type: 'button',
        class: 'btn btn-quiet',
        'aria-label': (skill.disabled ? 'Enable ' : 'Disable ') + skill.name
      }, skill.disabled ? 'Enable' : 'Disable');
      toggle.addEventListener('click', function () { setSkillDisabled(skill.id, !skill.disabled); });
      actions.append(toggle);

      var exportButton = el('button', { type: 'button', class: 'btn btn-quiet', 'aria-label': 'Export ' + skill.name }, 'Export');
      exportButton.addEventListener('click', function () { exportSkill(skill); });
      actions.append(exportButton);

      var removeButton = el('button', { type: 'button', class: 'btn btn-quiet danger', 'aria-label': 'Remove ' + skill.name }, 'Remove');
      var armed = false;
      var timer = null;
      removeButton.addEventListener('click', function () {
        if (state.busy) return;
        if (!armed) {
          armed = true;
          removeButton.textContent = 'Confirm remove';
          removeButton.setAttribute('aria-label', 'Confirm remove ' + skill.name);
          removeButton.classList.add('is-armed');
          timer = window.setTimeout(function () {
            if (!removeButton.isConnected) return;
            armed = false;
            removeButton.textContent = 'Remove';
            removeButton.setAttribute('aria-label', 'Remove ' + skill.name);
            removeButton.classList.remove('is-armed');
          }, 4000);
          return;
        }
        window.clearTimeout(timer);
        removeSkill(skill.id);
      });
      actions.append(removeButton);
      item.append(actions);
      dom.skillList.append(item);
    });
  }

  function setSkillDisabled(id, disabled) {
    var skill = state.skills.find(function (item) { return item.id === id; });
    if (!skill || state.busy) return;
    var focus = focusedSkillAction();
    if (disabled && state.skillRun && state.skillRun.skill.id === id) {
      stopSkillRun({ silent: true });
    }
    skill.disabled = disabled;
    skill.updatedAt = new Date().toISOString();
    persistNow();
    renderSkills();
    restoreSkillFocus(focus);
    announce('Skill “' + skill.name + '” ' + (disabled ? 'disabled' : 'enabled') + '.');
  }

  function removeSkill(id) {
    var skill = state.skills.find(function (item) { return item.id === id; });
    if (!skill || state.busy) return;
    var focus = focusedSkillAction();
    if (state.skillRun && state.skillRun.skill.id === id) stopSkillRun({ silent: true });
    state.skills = state.skills.filter(function (item) { return item.id !== id; });
    persistNow();
    renderSkills();
    restoreSkillFocus(focus);
    announce('Skill “' + skill.name + '” removed. Results it made are unchanged.');
  }

  /* A click that started inside the panel must not close it just because the
     clicked control was replaced while the event was still bubbling. */
  function clickStillInside(container, event) {
    if (container.contains(event.target)) return true;
    if (typeof event.composedPath !== 'function') return false;
    return event.composedPath().indexOf(container) !== -1;
  }

  /* Disable and Remove re-render the list. Remember which control the
     operator was using so keyboard focus lands on its replacement. */
  function focusedSkillAction() {
    var active = document.activeElement;
    if (!active || !dom.skillList.contains(active)) return null;
    var item = active.closest('.skill-item');
    if (!item) return null;
    var label = active.getAttribute('aria-label') || '';
    var action = label.indexOf('Run ') === 0 ? 'run'
      : label.indexOf('Export ') === 0 ? 'export'
      : label.indexOf('Disable ') === 0 || label.indexOf('Enable ') === 0 ? 'toggle'
      : label.indexOf('Remove ') === 0 || label.indexOf('Confirm remove ') === 0 ? 'remove'
      : '';
    return { id: item.dataset.skillId || '', action: action };
  }

  function restoreSkillFocus(previous) {
    if (!previous) return;
    var items = dom.skillList.querySelectorAll('.skill-item');
    var item = null;
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].dataset.skillId === previous.id) { item = items[i]; break; }
    }
    var selector = previous.action === 'run' ? '[aria-label^="Run "]'
      : previous.action === 'export' ? '[aria-label^="Export "]'
      : previous.action === 'toggle' ? '[aria-label^="Enable "], [aria-label^="Disable "]'
      : previous.action === 'remove' ? '[aria-label^="Remove "], [aria-label^="Confirm remove "]'
      : '';
    var node = item && selector ? item.querySelector(selector) : null;
    if (node && !node.disabled) {
      node.focus();
      return;
    }
    var summary = dom.skills.querySelector('summary');
    if (summary) summary.focus();
  }

  function selectSkill(skill) {
    var live = state.skills.find(function (item) { return item.id === skill.id; });
    if (!live || live.disabled || state.busy) return;
    var current = state.skillRun;
    if (current && current.skill.id === live.id) {
      dom.skills.open = false;
      dom.prompt.focus();
      return;
    }

    if (!current) {
      var sampleRequest = '';
      if (state.sample && state.sample.active) {
        sampleRequest = text(state.sample.request);
        endSample({ focus: false, silent: true });
        if (text(dom.prompt.value) === sampleRequest) {
          dom.prompt.value = '';
          state.draft = '';
          autosize();
        }
      }
      var restore = null;
      if (activeRecord() || state.turns.length) {
        var previousMaterial = new Set(revisionSources().concat(activeRecord() ? activeRecord().sources : []).map(function (source) { return source.id; }));
        var freshAttachments = state.sources.filter(function (source) { return !previousMaterial.has(source.id) && source.origin !== 'sample'; });
        var setAside = activeRecord();
        if (setAside) {
          /* Material attached to the open result belongs to it. Keep it with
             the saved record so a successful run cannot discard it. */
          setAside.sources = mergeById(clone(setAside.sources || []).concat(state.sources));
        }
        restore = snapshotOwnContext();
        state.activeId = null;
        state.continueId = null;
        state.reply = null;
        state.turns = [];
        state.sources = freshAttachments;
        state.evidenceRow = -1;
        state.tableOverride.clear();
      }
      state.skillRun = {
        skill: { id: live.id, name: live.name, instructions: live.instructions, outcomes: live.outcomes.slice(), requiredConnectorIds: live.requiredConnectorIds || [] },
        restore: restore,
        promptAtSelect: text(dom.prompt.value)
      };
    } else {
      current.skill = { id: live.id, name: live.name, instructions: live.instructions, outcomes: live.outcomes.slice(), requiredConnectorIds: live.requiredConnectorIds || [] };
    }

    dom.skills.open = false;
    persistNow();
    renderAll({ animate: false });
    renderRunBar();
    announce('Running “' + live.name + '” on a fresh packet.');
    dom.prompt.focus();
  }

  function stopSkillRun(options) {
    var run = state.skillRun;
    if (!run) return;
    state.skillRun = null;
    if (run.restore) {
      var restore = run.restore;
      state.sources = mergeById(clone(restore.sources || []));
      state.turns = clone(restore.turns || []);
      state.reply = restore.reply ? clone(restore.reply) : null;
      state.activeId = restore.activeId || null;
      state.continueId = restore.continueId || null;
      if (state.activeId && !activeRecord()) state.activeId = null;
      if (state.continueId && !activeRecord()) state.continueId = null;
      state.evidenceRow = -1;
      state.tableOverride.clear();
      /* A draft the operator wrote after selecting the skill is theirs. Only
         the untouched pre-selection text is restored. */
      if (!hasText(dom.prompt.value) || dom.prompt.value === run.promptAtSelect) {
        dom.prompt.value = text(restore.prompt);
        state.draft = dom.prompt.value;
        autosize();
      }
    }
    persistNow();
    renderAll({ animate: false });
    renderRunBar();
    if (!(options && options.silent)) announce('Stopped using the skill. Your earlier work is back.');
  }

  function renderRunBar() {
    var run = state.skillRun;
    dom.skillRun.hidden = !run;
    dom.skillRunStop.disabled = state.busy;
    if (!run) {
      dom.skillRunName.textContent = '';
      dom.skillRun.removeAttribute('title');
      return;
    }
    dom.skillRunName.textContent = run.skill.name;
    dom.skillRun.title = run.skill.instructions;
    /* State exactly what the request will carry, including material that was
       already attached when the skill was selected. No hidden inclusion. */
    var attached = state.sources.length;
    var linked = (run.skill.requiredConnectorIds || []).length;
    var parts = [];
    if (linked) parts.push(countLabel(linked, 'linked source') + ' will be read again.');
    if (attached) parts.push(countLabel(attached, 'attached item') + ' will be included.');
    if (!linked && !attached) parts.push('Attach a fresh packet or ask for records from a saved connection.');
    dom.skillRunHint.textContent = parts.join(' ');
  }

  /* ------------------------------------------------------------------ */
  /* Asking                                                              */
  /* ------------------------------------------------------------------ */

  function pushTurn(role, content, scoped) {
    if (!hasText(content)) return;
    state.turns.push(scoped ? { role: role, content: content, scoped: true } : { role: role, content: content });
    if (state.turns.length > 200) state.turns = state.turns.slice(-200);
  }

  function applyObject(parsed, meta) {
    var now = new Date().toISOString();
    var record = activeRecord();
    var continuing = record && state.continueId === record.id;

    if (!continuing) {
      record = {
        id: uid('rec'),
        name: parsed.object.title,
        createdAt: now,
        updatedAt: now,
        sources: clone(state.sources),
        turns: clone(state.turns),
        revisions: [],
        revisionIndex: 0,
        interactions: {}
      };
      state.records.unshift(record);
      state.activeId = record.id;
      state.continueId = record.id;
    }

    var revision = {
      at: now,
      prompt: meta.prompt,
      answer: meta.answer,
      citations: meta.citations,
      sources: meta.sources || [],
      object: parsed.object,
      notes: parsed.notes,
      layoutChoice: meta.layoutChoice === true,
      edited: false,
      interactions: {}
    };
    if (meta.skill) revision.skill = clone(meta.skill);
    if (Array.isArray(meta.coverage) && meta.coverage.length) revision.coverage = sanitizeCoverage(meta.coverage);
    record.revisions.push(revision);
    if (record.revisions.length > MAX_REVISIONS) record.revisions = record.revisions.slice(-MAX_REVISIONS);
    record.revisionIndex = record.revisions.length - 1;
    record.updatedAt = now;
    record.name = parsed.object.title || record.name;
    if (state.sample && state.sample.active) {
      record.sample = true;
      record.sampleLabel = state.sample.label;
      state.sample.recordId = record.id;
    }
    record.sources = clone(state.sources);
    record.turns = clone(state.turns);
    var stored = currentRevision();
    recoverInlineSources(stored);
    state.reply = { text: meta.answer, citations: meta.citations, sources: stored ? stored.sources : [] };
    state.evidenceRow = -1;
    state.tableOverride.clear();
    return { firstCreation: !continuing };
  }

  function handleAnswer(event, prompt, previous, extras) {
    var answer = text(event.text);
    var citations = Array.isArray(event.citations)
      ? event.citations.filter(function (id) { return typeof id === 'string'; })
      : [];
    var contextSources = Array.isArray(event.sources) ? mergeById(event.sources) : [];

    /* A question about one record is answered in the reply line, titled by the record. The open
       work keeps its rows: a table that came back with the sentence (in practice the record
       restated) is not saved as a revision, and the record's text is not kept as material, so a
       later question does not carry it. */
    if (extras && extras.scope) {
      /* Shown in this session's earlier turns, never sent as history: the turns quote the record. */
      pushTurn('user', 'About ' + extras.scope.label + ': ' + prompt, true);
      pushTurn('assistant', answer, true);
      state.reply = { text: answer, citations: [], sources: [], scope: { label: extras.scope.label, question: prompt, recordId: extras.scope.recordId } };
      /* The scope was for this one question; the next one uses all material again. */
      if (state.recordScope === extras.scope) state.recordScope = null;
      persistNow();
      renderAll({ animate: false });
      revealReply();
      return;
    }

    var parsed = null;
    if (event.object !== null && event.object !== undefined) {
      parsed = coerceObject(event.object);
    }

    if (previous && currentRevision()) {
      var referenced = new Set(citations);
      if (parsed && parsed.object) parsed.object.rows.forEach(function (row) {
        row.sources.forEach(function (id) { referenced.add(id); });
      });
      var priorSources = currentRevision().sources || [];
      priorSources.concat(contextSources).forEach(function (source) {
        if (referenced.has(source.id) && source.parentId) referenced.add(source.parentId);
      });
      contextSources = mergeById(priorSources.filter(function (s) { return referenced.has(s.id); }).concat(contextSources));
    }
    pushTurn('user', prompt);
    pushTurn('assistant', answer || (parsed && parsed.object ? 'Created “' + parsed.object.title + '”.' : ''));

    var applied = normalizeRevisionSkill(event.appliedSkill);
    var sentRule = extras && extras.skill ? normalizeRevisionSkill(extras.skill) : null;
    var rule = applied || sentRule;

    if (parsed && parsed.object) {
      var openedRecord = activeRecord();
      var priorRevision = openedRecord && state.continueId === openedRecord.id ? currentRevision() : null;
      if (!parsed.object.viewSpec && !parsed.object.toolSpec && window.CanvasViews) {
        var layout = previous && previous.viewSpec;
        var tableRequested = /\b(?:as|to|back to|instead of the board use) (?:a |the )?(?:plain )?(?:table|spreadsheet)\b/i.test(prompt);
        if (layout && !tableRequested) {
          try { parsed.object.viewSpec = window.CanvasViews.validate(layout, parsed.object); }
          catch { /* A layout bound to missing fields cannot render this revision. */ }
        }
        if (!parsed.object.viewSpec && !tableRequested && (!previous || layout)) {
          var preferred = window.CanvasViews.preferred(parsed.object);
          if (preferred) parsed.object.viewSpec = preferred;
        }
      }
      var created = applyObject(parsed, {
        prompt: prompt,
        answer: answer,
        citations: citations,
        sources: contextSources,
        previous: previous,
        skill: rule,
        layoutChoice: Boolean(extras && extras.layoutChoice && parsed.object.viewSpec),
        coverage: extras && extras.coverage ? extras.coverage : null
      });
      /* The result is now the open object; an armed run has done its job. */
      if (sentRule) state.skillRun = null;
      if (window.CanvasInteractions) {
        window.CanvasInteractions.notifyRevision(interactionContext(), priorRevision);
      }
      persistNow();
      renderAll({ animate: created.firstCreation });
      return;
    }

    state.reply = { text: answer, citations: citations, sources: contextSources, coverage: extras && extras.coverage ? sanitizeCoverage(extras.coverage) : [] };
    if (event.inputRequest === true) {
      state.reply.requestForMaterial = prompt;
      if (!dom.prompt.value.trim()) dom.prompt.value = prompt;
      autosize();
    }
    if (parsed && parsed.error) {
      showBanner('The reply carried an object this page cannot read: ' + parsed.error + ' The previous object, if any, is unchanged.', 'error');
    }
    persistNow();
    renderAll({ animate: false });
  }

  function messageForError(error) {
    if (error && error.status === 404) {
      return 'This service does not expose /api/work (404). It is probably an older build; restart it with the current one.';
    }
    if (error && error.status) {
      return 'The service refused the request (' + error.status + '): ' + error.message;
    }
    if (error && error.name === 'TypeError' && /fetch|network|load failed/i.test(error.message || '')) {
      return 'The page could not reach the service. Is it running, and is this page served from it?';
    }
    return error && error.message ? error.message : 'The request failed.';
  }

  async function submit(options) {
    if (state.busy) return;
    var viaSample = Boolean(options && options.sample);
    /* A question about one record goes with that record only; nothing below re-routes it. A steered
       re-send keeps the scope its run was sent with, even if the chip changed during the run. */
    var scope = options && 'scope' in options ? options.scope
      : !viaSample && !state.skillRun ? openRecordScope() : null;
    var typed = dom.prompt.value.trim();
    // Only the sample's own submit button sends its fictional packet.
    if (!viaSample && !scope && typed && state.sample && state.sample.active) {
      var retrying = !activeRecord() && typed === state.sample.request;
      if (!retrying) endSample({ prompt: typed, focus: false, silent: true });
    }
    var prompt = dom.prompt.value.trim();
    if (!prompt && state.skillRun) prompt = 'Run “' + state.skillRun.skill.name + '” on this packet.';
    if (!prompt) {
      dom.formStatus.textContent = 'Write a question first.';
      dom.prompt.focus();
      return;
    }
    var scopedBody = null;
    if (scope) {
      try {
        scopedBody = window.EvidenceInspector.recordQuestion(scope, prompt);
      } catch (error) {
        dom.formStatus.textContent = error.message;
        dom.prompt.focus();
        return;
      }
    }

    if (!viaSample && !scope && window.CanvasLibrary) {
      var endpoint = prompt.match(/https?:\/\/[^\s<>"']+/i);
      if (endpoint && /^(?:please\s+)?(?:connect|build (?:a |an )?connector|add (?:a |an )?(?:source|connection)|connect to)\b/i.test(prompt)) {
        window.CanvasLibrary.openBuild({ url: endpoint[0].replace(/[.,;)]+$/, ''), task: prompt.replace(endpoint[0], '').trim() });
        return;
      }
      var fact = prompt.match(/^(?:please\s+)?(?:remember (?:that|for future work[:,]?)|save (?:this |a )?(?:preference|convention)\s*[:—-])\s+([\s\S]+)/i);
      if (fact) {
        window.CanvasLibrary.proposeMemory({ text: fact[1] });
        return;
      }
    }

    /* A natural "remember this rule" with a completed result opens the same
       proposal flow. Nothing is saved until the operator approves it. */
    if (!viaSample && !scope && !state.skillRun && isRememberRequest(prompt) && teachableResult()) {
      var openRev = currentRevision();
      var previousObject = clone(openRev.object);
      var carriedSources = clone(openRev.sources || []);
      dom.prompt.value = '';
      state.draft = '';
      autosize();
      persistNow();
      openSkillDialog({
        mode: 'teach',
        origin: 'remember',
        correction: prompt,
        original: prompt,
        originalTask: text(openRev.prompt),
        previous: previousObject,
        sources: carriedSources,
        restorePrompt: prompt,
        autoDraft: true
      });
      return;
    }

    /* Only the action the operator opened for this result may take the text
       itself. On success the composer is cleared; on failure or when the action
       declines, the text stays in the composer and the request goes to /api/work. */
    if (!viaSample && !scope && !state.skillRun && window.CanvasInteractions) {
      var targetCtx = interactionContext();
      if (window.CanvasInteractions.targetFor(targetCtx)) {
        var handled = false;
        state.busy = true;
        state.status = 'Working in the open action…';
        syncBusy();
        renderStatus();
        try {
          handled = await window.CanvasInteractions.handlePrompt(targetCtx, prompt);
        } catch (error) {
          var handledFailure = messageForError(error);
          dom.formStatus.textContent = handledFailure;
          showBanner(handledFailure, 'error', 'request');
          return;
        } finally {
          state.busy = false;
          state.status = '';
          syncBusy();
          renderStatus();
        }
        if (handled) {
          dom.prompt.value = '';
          state.draft = '';
          autosize();
          persistNow();
          renderAll({ animate: false });
          dom.prompt.focus();
          return;
        }
      }
    }

    var runSkill = !viaSample && state.skillRun ? state.skillRun.skill : null;
    var record = activeRecord();
    var previous = null;
    if (!runSkill && !scope && record && state.continueId === record.id) {
      var rev = currentRevision();
      if (rev) previous = clone(rev.object);
    }

    var payload;
    if (scopedBody) {
      payload = scopedBody;
    } else if (runSkill) {
      /* Fresh context is part of the contract: no previous object and no
         earlier conversation. Only the material attached now is sent. */
      payload = {
        prompt: prompt,
        sources: sourcesForRequest(),
        history: [],
        previous: null,
        skillAction: {
          type: 'run',
          skill: {
            name: runSkill.name,
            instructions: runSkill.instructions,
            outcomes: runSkill.outcomes.slice()
          }
        }
      };
    } else {
      payload = {
        prompt: prompt,
        sources: sourcesForRequest(),
        history: state.turns.filter(function (turn) { return !turn.scoped; }).slice(-MAX_TURNS_SENT).map(function (turn) {
          return { role: turn.role, content: turn.content.slice(0, 4000) };
        }),
        previous: previous
      };
    }

    if (dom.banner.dataset.scope === 'request') hideBanner();
    var savedPrompt = prompt;
    state.pendingRequest = {prompt: prompt, skillId: runSkill ? runSkill.id : null};
    persistNow();
    state.busy = true;
    state.controller = new AbortController();
    state.status = 'Contacting the local service…';
    /* A draft typed during a run that was then steered rides along into the steered run. */
    dom.prompt.value = options && options.keepDraft ? options.keepDraft : '';
    if (options && options.keepDraft) state.draft = options.keepDraft;
    autosize();
    syncBusy();
    renderStatus();

    var steeredPrompt = '';
    var keptDraft = '';
    var controller = state.controller;
    var surface = window.LiveSurface && window.LiveSurface.start({
      onSteer: function (instruction) {
        if (controller.signal.aborted || !text(instruction).trim() || answered) return;
        steeredPrompt = savedPrompt + '\n\n' + text(instruction).trim();
        controller.abort();
      },
      // A stopped panel is dismissed by the person; the caret goes back to the question.
      onDismiss: function () { dom.prompt.focus({ preventScroll: true }); }
    });
    var answered = false;
    try {
      // A layout change operates on the open revision, even if its original material is still attached.
      /* A request aimed at the open action is final: no view, connector or
         saved-rule material is appended after its scopeRequest runs. */
      var scopedAction = !scope && !runSkill && !viaSample && Boolean(window.CanvasInteractions)
        && window.CanvasInteractions.scopesRequest(interactionContext());
      var priorMaterial = previous ? new Set(currentRevision().sources.map(function (s) { return s.id; })) : null;
      var savedView = !scopedAction && previous && state.sources.every(function (s) { return priorMaterial.has(s.id); })
        && (await import('./view-object.mjs')).isViewRequest(prompt);
      if (savedView) payload.sources = [];
      if (surface) payload.sources.forEach(function (source) { surface.source(source); });
      /* Attached material is the baseline. Acquired material is added to it, never replaces it. */
      var evidenceBaseline = payload.sources.slice();
      var acquired = [];
      if (!savedView && !scopedAction && !viaSample && !scope && window.CanvasLibrary) {
        var capabilities = await window.CanvasLibrary.prepare({
          prompt: prompt,
          hasFreshRecords: state.sources.length > 0,
          reservedSourceCount: payload.sources.length,
          reservedTextChars: payload.sources.reduce(function (sum, source) { return sum + source.text.length; }, 0),
          requiredConnectorIds: runSkill ? runSkill.requiredConnectorIds : [],
          skills: previous || runSkill ? [] : state.skills.filter(function (skill) { return !skill.disabled; }),
          signal: controller.signal,
          onStatus: function (message) {
            state.status = message;
            renderStatus();
            if (surface) surface.status(message);
          },
          onPreview: function (source) { if (surface) surface.source(source); }
        });
        controller.signal.throwIfAborted();
        var gaps = (capabilities.notes || []).filter(function (note) {
          return ['unavailable','truncated','fields-missing','limit'].includes(note.kind);
        });
        acquired = capabilities.sources;
        payload.sources = evidenceBaseline.concat(acquired);
        if (gaps.length) {
          var usable = payload.sources.some(function (source) { return !source.id.startsWith('mem-') && hasText(source.text); });
          if (!usable || gaps.some(function (note) { return note.reason === 'required-missing'; })) {
            throw new Error(gaps.map(function (note) { return note.message; }).join(' '));
          }
          payload.coverage = gaps.map(function (note) { return {kind: note.kind, id: note.id, reason: note.reason, message: note.message, repair: note.repair}; });
        }
        if (!gaps.length && !runSkill && !previous && capabilities.skillId && payload.sources.some(function (s) { return !s.id.startsWith('mem-'); })) {
          var saved = state.skills.find(function (s) { return !s.disabled && s.id === capabilities.skillId; });
          if (saved) {
            runSkill = saved;
            payload.history = [];
            payload.skillAction = {type:'run', skill:{name:saved.name, instructions:saved.instructions, outcomes:saved.outcomes.slice()}};
          }
        }
      }
      if (scopedAction) {
        payload = await window.CanvasInteractions.prepareRequest(interactionContext(), payload);
      }
      var requestMaterial = payload.sources.slice();
      var emitStream = !scope && window.CanvasInteractions ? window.CanvasInteractions.startStream(interactionContext()) : null;
      await streamWork(payload, function (event) {
        if (controller.signal.aborted) return;
        if (emitStream) emitStream(event);
        if (event.type === 'run-control') { renderInteractionPage(); return; }
        if (event.type === 'amendment') { if (surface) surface.amend(event); return; }
        if (event.type === 'status') {
          state.status = text(event.message);
          renderStatus();
          if (surface) surface.status(state.status);
        } else if (event.type === 'work-preview') {
          if (surface) surface.preview(event);
        } else if (event.type === 'answer') {
          if (scope && !hasText(event.text)) throw new Error('The reply about ' + scope.label + ' came back without an answer. Ask again.');
          state.pendingRequest = null;
          answered = true;
          // Keep the exact evidence used in the revision, even after a source is removed or refreshed.
          event.sources = mergeById(requestMaterial.concat(event.sources || []));
          var answerExtras = {skill: runSkill && !payload.coverage ? clone(runSkill) : null, layoutChoice: savedView, coverage: payload.coverage || null, scope: scope};
          /* The live panel leaves in the same change that shows the result, so nothing below it jumps. */
          var showAnswer = function () {
            if (surface) surface.finish();
            handleAnswer(event, savedPrompt, previous, answerExtras);
            if (payload.coverage && state.skillRun) state.skillRun.retryPrompt = savedPrompt;
          };
          if (scope) showAnswer();
          else changeView(showAnswer);
        } else if (event.type === 'error') {
          throw new Error(text(event.message) || 'The service reported an error.');
        } else {
          console.warn('[workspace] unknown stream event:', event.type);
        }
      }, controller.signal);
      if (!answered) throw new Error('The stream ended without an answer.');
    } catch (error) {
      state.pendingRequest = null;
      if (state.skillRun) state.skillRun.retryPrompt = savedPrompt;
      if (controller.signal.aborted) {
        dom.formStatus.textContent = steeredPrompt ? 'Applying your change…' : 'Stopped before an answer arrived.';
      } else {
        var failureText = messageForError(error);
        state.pendingRequest = {prompt: savedPrompt, skillId: runSkill ? runSkill.id : null, error: failureText};
        dom.formStatus.textContent = failureText;
        showBanner(failureText, 'error', 'request');
      }
      /* The field was emptied when this run started, so any text in it now was typed during the
         run: that draft is kept. Only an empty field gets the stopped or failed question back. */
      var draftDuringRun = dom.prompt.value.trim() ? dom.prompt.value : '';
      if (steeredPrompt) {
        keptDraft = draftDuringRun;
        dom.prompt.value = steeredPrompt;
      } else {
        dom.prompt.value = draftDuringRun || savedPrompt;
        if (draftDuringRun && controller.signal.aborted) dom.formStatus.textContent = 'Stopped before an answer arrived. Your new draft is kept.';
      }
      state.draft = dom.prompt.value;
      autosize();
      persistNow();
    } finally {
      if (surface) {
        if (answered) surface.finish();
        // Stop (not a change of direction, not a failure): what was decided stays readable.
        else if (controller.signal.aborted && !steeredPrompt) surface.stop();
        else surface.cancel();
      }
      if (emitStream) { emitStream({type:'run-end'}); renderInteractionPage(); }
      state.busy = false;
      state.controller = null;
      state.status = '';
      syncBusy();
      renderStatus();
    }
    if (steeredPrompt) return submit(Object.assign({}, options, { keepDraft: keptDraft, scope: scope }));

  }

  /* ------------------------------------------------------------------ */
  /* Fictional examples                                                  */
  /* ------------------------------------------------------------------ */

  /* Samples belong on an empty screen, not over saved work or in-flight own
     material. An answer-only turn leaves no saved object, so the samples can
     still be offered after ordinary help. */
  function canStartSample() {
    if (state.sample && state.sample.active) return false;
    if (state.skillRun) return false;
    if (state.records.some(function (record) { return !record.sample; })) return false;
    if (state.activeId || state.continueId) return false;
    if (state.sources.length) return false;
    return !hasText(dom.prompt.value);
  }

  function refreshFirstUse() {
    if (window.FirstUse && typeof window.FirstUse.refresh === 'function') window.FirstUse.refresh();
  }

  function initFirstUse() {
    if (!window.FirstUse || typeof window.FirstUse.init !== 'function') return;
    window.FirstUse.init({
      canStartSample: canStartSample,
      isBusy: function () { return state.busy; },
      getSample: function () { return state.sample; },
      startSample: startSample,
      clearSample: function () { endSample({ focus: true, announce: true }); }
    });
  }

  /* What an explicit switch set aside: the operator's own draft, material,
     conversation and open record. It is restored when they leave a sample. */
  function snapshotOwnContext() {
    return {
      prompt: text(dom.prompt.value),
      sources: clone(state.sources),
      turns: clone(state.turns),
      reply: state.reply ? clone(state.reply) : null,
      activeId: state.activeId,
      continueId: state.continueId
    };
  }

  function sampleContextFor(record, restore) {
    var rev = record.revisions[record.revisionIndex] || record.revisions[record.revisions.length - 1] || {};
    var source = (record.sources || []).find(function (item) { return item.origin === 'sample'; });
    return {
      active: true,
      jobId: '',
      label: text(record.sampleLabel) || 'Fictional example',
      request: text(rev.prompt),
      sourceId: source ? source.id : '',
      recordId: record.id,
      baselineSourceIds: (record.sources || []).filter(function (item) { return item.origin === 'sample'; }).map(function (item) { return item.id; }),
      restore: restore
    };
  }

  /* A sample is a normal turn: one attached packet, one natural-language
     request, sent through submit(). The material and draft it displaced are
     kept in the sample record so leaving the example cannot lose them. */
  async function startSample(job) {
    if (state.busy || state.skillRun) return;
    var body = text(job.packet).replace(/\r\n/g, '\n').trim();
    if (!body) return;
    if (state.sample) endSample({ focus: false, silent: true });

    state.sample = {
      active: true,
      jobId: text(job.id),
      label: text(job.label) || 'Fictional example',
      request: text(job.request),
      sourceId: '',
      recordId: '',
      baselineSourceIds: [],
      restore: snapshotOwnContext()
    };

    state.sources = [];
    state.turns = [];
    state.reply = null;
    state.activeId = null;
    state.continueId = null;
    state.evidenceRow = -1;
    state.tableOverride.clear();

    var title = ('Sample packet — ' + (text(job.packetTitle) || text(job.label))).slice(0, 120);
    var source = addSource({ title: title, text: body, origin: 'sample' });
    state.sample.sourceId = source ? source.id : '';
    state.sample.baselineSourceIds = source ? [source.id] : [];

    dom.prompt.value = text(job.request);
    state.draft = dom.prompt.value;
    autosize();
    persistNow();
    renderAll({ animate: false });
    return submit({ sample: true });
  }

  /* Leaving a sample restores the operator's own context. The sample record
     stays in Saved, labelled, so it can be shown again. */
  function endSample(options) {
    var sample = state.sample;
    if (!sample) return;
    var opts = options || {};
    var restore = sample.restore || {};
    var nextPrompt = typeof opts.prompt === 'string' ? opts.prompt : text(restore.prompt);

    /* Material the operator attached during the sample is still theirs. The
       sample's own packet and sources loaded with a saved sample stay out. */
    var baseline = new Set(sample.baselineSourceIds || []);
    var added = state.sources.filter(function (source) {
      return !baseline.has(source.id) && ['file','paste','drop'].includes(source.origin);
    });
    state.sample = null;
    state.sources = mergeById((restore.sources || []).concat(added));
    state.turns = clone(restore.turns || []);
    state.reply = restore.reply ? clone(restore.reply) : null;
    state.activeId = restore.activeId || null;
    state.continueId = restore.continueId || null;
    if (state.activeId && !activeRecord()) state.activeId = null;
    if (state.continueId && !activeRecord()) state.continueId = null;
    state.evidenceRow = -1;
    state.tableOverride.clear();

    dom.prompt.value = nextPrompt;
    state.draft = nextPrompt;
    autosize();
    persistNow();
    renderAll({ animate: false });
    if (!opts.silent) announce('Example closed. Your own work is back.');
    if (opts.focus !== false) dom.prompt.focus();
  }

  function autosize() {
    var field = dom.prompt;
    field.style.height = 'auto';
    field.style.height = Math.min(field.scrollHeight, 320) + 'px';
  }

  /* ------------------------------------------------------------------ */
  /* Wiring                                                              */
  /* ------------------------------------------------------------------ */

  function checkHealth() {
    fetch('/health', { headers: { Accept: 'application/json' } })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        dom.health.dataset.state = 'ok';
        dom.healthText.textContent = 'On-device model ready';
      })
      .catch(function () {
        dom.health.dataset.state = 'down';
        dom.healthText.textContent = 'Local service unreachable';
        dom.health.title = 'Start it with `node prototype/live.mjs` from the repository root.';
      });
  }

  function bind() {
    document.getElementById('canvas-new-work').addEventListener('click', function () {
      if (state.busy || state.sample || state.skillRun) return;
      changeView(startNewWork);
    });
    dom.askExample.addEventListener('click', function () { submit({ sample: true }); });
    dom.composer.addEventListener('submit', function (event) {
      event.preventDefault();
      submit();
    });

    dom.prompt.addEventListener('input', function () {
      if (!state.busy) {
        state.pendingRequest = null;
        if (state.skillRun && state.skillRun.retryPrompt && dom.prompt.value.trim() !== state.skillRun.retryPrompt.trim()) {
          state.skillRun = null;
          renderRunBar();
        }
      }
      state.draft = dom.prompt.value;
      autosize();
      refreshFirstUse();
      persist();
    });
    dom.prompt.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      if (state.busy) { flashComposerHint(); return; }
      submit();
    });

    dom.stop.addEventListener('click', function () {
      if (state.controller) state.controller.abort();
    });

    dom.recordScopeChip.addEventListener('click', function () { toggleScopePanel(dom.recordScopePanel.hidden); });
    dom.recordScopeClear.addEventListener('click', clearRecordScope);
    dom.recordScopeAll.addEventListener('click', clearRecordScope);

    dom.attach.addEventListener('click', function () { dom.file.click(); });

    /* The composer is the drop target: material is attached where the
       question is asked, not in a separate box below the result. */
    ['dragenter', 'dragover'].forEach(function (name) {
      dom.composer.addEventListener(name, function (event) {
        if (!event.dataTransfer || !Array.prototype.some.call(event.dataTransfer.types || [], function (type) {
          return type === 'Files' || type === 'text/plain';
        })) return;
        event.preventDefault();
        dom.composer.classList.add('is-over');
      });
    });
    ['dragleave', 'dragend'].forEach(function (name) {
      dom.composer.addEventListener(name, function (event) {
        if (event.relatedTarget && dom.composer.contains(event.relatedTarget)) return;
        dom.composer.classList.remove('is-over');
      });
    });
    dom.composer.addEventListener('drop', function (event) {
      if (!event.dataTransfer) return;
      event.preventDefault();
      dom.composer.classList.remove('is-over');
      var transfer = event.dataTransfer;
      if (transfer.files && transfer.files.length) {
        addFiles(transfer.files);
        return;
      }
      var dropped = transfer.getData('text/plain');
      if (dropped && dropped.trim()) {
        if (addSource({ title: materialTitle(dropped), text: dropped, origin: 'drop' })) finishSourceAdd(1, []);
      } else {
        showBanner('That drop had no files or text this page can read.', 'warn');
      }
    });
    document.addEventListener('dragover', function (event) {
      if (event.dataTransfer && Array.prototype.some.call(event.dataTransfer.types || [], function (type) {
        return type === 'Files';
      })) event.preventDefault();
    });
    document.addEventListener('drop', function (event) {
      if (dom.composer.contains(event.target)) return;
      event.preventDefault();
    });

    dom.file.addEventListener('change', function () {
      if (dom.file.files && dom.file.files.length) addFiles(dom.file.files);
      dom.file.value = '';
    });

    dom.pasteToggle.addEventListener('click', function () {
      if (dom.pastePanel.hidden) openPastePanel();
      else closePastePanel();
    });
    dom.pasteCancel.addEventListener('click', closePastePanel);

    dom.addPaste.addEventListener('click', function () {
      var body = dom.paste.value;
      if (!body.trim()) {
        showBanner('Paste some text first.', 'warn');
        dom.paste.focus();
        return;
      }
      var runAfterAdding = dom.addPaste.textContent === 'Add records and run' && dom.prompt.value.trim();
      if (!addSource({ title: materialTitle(body), text: body, origin: 'paste' })) return;
      dom.paste.value = '';
      finishSourceAdd(1, []);
      if (runAfterAdding) submit();
    });

    dom.clearSources.addEventListener('click', function () {
      if (!state.clearArmed) {
        state.clearArmed = true;
        dom.clearSources.textContent = 'Confirm remove all';
        dom.clearSources.classList.add('is-armed');
        window.setTimeout(function () {
          if (!dom.clearSources.isConnected) return;
          state.clearArmed = false;
          dom.clearSources.textContent = 'Remove all';
          dom.clearSources.classList.remove('is-armed');
        }, 4000);
        return;
      }
      state.clearArmed = false;
      dom.clearSources.textContent = 'Remove all';
      dom.clearSources.classList.remove('is-armed');
      state.sources = [];
      persistNow();
      renderAll({ animate: false });
    });

    dom.skills.addEventListener('toggle', function () {
      var summary = dom.skills.querySelector('summary');
      if (summary) summary.setAttribute('aria-expanded', String(dom.skills.open));
    });

    dom.bannerDismiss.addEventListener('click', hideBanner);

    dom.skillImport.addEventListener('click', function () {
      if (state.busy) return;
      dom.skillFile.click();
    });
    dom.skillFile.addEventListener('change', function () {
      if (dom.skillFile.files && dom.skillFile.files[0]) importSkillFile(dom.skillFile.files[0]);
      dom.skillFile.value = '';
    });
    dom.skillRunStop.addEventListener('click', function () { stopSkillRun(); });
    dom.skillDraft.addEventListener('click', requestSkillDraft);
    dom.skillSave.addEventListener('click', saveSkillFromDialog);
    dom.skillRedraft.addEventListener('click', redraftSkill);
    dom.skillDiscard.addEventListener('click', function () { closeSkillDialog({ restore: true }); });
    dom.skillCancel.addEventListener('click', cancelSkillDialog);
    dom.skillAddOutcome.addEventListener('click', addOutcome);
    dom.skillCorrection.addEventListener('input', function () {
      if (state.skillDialog) state.skillDialog.correction = dom.skillCorrection.value;
      clearSkillErrors();
    });
    dom.skillName.addEventListener('input', function () {
      if (state.skillDialog) state.skillDialog.form.name = dom.skillName.value;
      clearSkillErrors();
    });
    dom.skillInstructions.addEventListener('input', function () {
      if (state.skillDialog) state.skillDialog.form.instructions = dom.skillInstructions.value;
      clearSkillErrors();
    });
    dom.skillDialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      cancelSkillDialog();
    });

    dom.toggleContinue.addEventListener('click', function () {
      var record = activeRecord();
      if (!record) return;
      state.continueId = state.continueId === record.id ? null : record.id;
      persistNow();
      renderContinue();
    });

    document.addEventListener('click', function (event) {
      if (dom.library.open && !clickStillInside(dom.library, event)) dom.library.open = false;
      if (dom.skills.open && !clickStillInside(dom.skills, event)) dom.skills.open = false;
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (dom.library.open || dom.skills.open) {
        if (dom.library.open) dom.library.open = false;
        if (dom.skills.open) dom.skills.open = false;
        return;
      }
      /* What the next question sends is closed first; the record stays chosen. */
      if (!dom.recordScopePanel.hidden) {
        toggleScopePanel(false);
        return;
      }
      /* Esc closes open row evidence, unless a dialog has it or a field is being edited. */
      var shown = document.getElementById('row-evidence');
      if (state.evidenceRow >= 0 && shown && !shown.hidden && !event.defaultPrevented
        && !document.querySelector('dialog[open]') && !isTypingTarget(event.target)) {
        closeEvidence();
      }
    });

    /* With row evidence open: Up and Down move to the next row as drawn, N to the next row
       with the same decision. Keys typed into a field stay with the field. */
    document.addEventListener('keydown', function (event) {
      if (state.evidenceRow < 0 || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target) || document.querySelector('dialog[open]')) return;
      var region = document.getElementById('row-evidence');
      if (!region || region.hidden) return;
      var next = -1;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        var order = visibleRowOrder();
        var at = order.indexOf(state.evidenceRow);
        if (at >= 0) next = order[at + (event.key === 'ArrowDown' ? 1 : -1)];
      } else if ((event.key === 'n' || event.key === 'N') && window.EvidenceInspector) {
        var rev = currentRevision();
        if (rev) next = window.EvidenceInspector.nextWithSame(rev.object, visibleRowOrder(), state.evidenceRow);
      } else {
        return;
      }
      if (next === undefined || next < 0) return;
      event.preventDefault();
      openEvidence(next);
    });

    window.addEventListener('pagehide', persistNow);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') persistNow();
    });
  }

  function init() {
    load();
    if (state.reply && typeof state.reply.requestForMaterial === 'string' && !dom.prompt.value.trim()) {
      dom.prompt.value = state.reply.requestForMaterial;
    }
    bind();
    wireSdk();
    if (window.CanvasInteractions) window.CanvasInteractions.setContextFactory(interactionContext);
    if (state.draft) dom.prompt.value = state.draft;
    initFirstUse();
    if (window.CanvasLibrary) window.CanvasLibrary.init();
    autosize();
    renderAll({ animate: false });
    checkHealth();
  }

  try {
    init();
  } catch (error) {
    console.error('[workspace] start failed:', error);
    showBanner('The workspace could not start: ' + error.message, 'error');
  }
})();
