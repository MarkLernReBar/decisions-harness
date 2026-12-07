/* Canvas interactions: the shared registry and host for actions on a result.

   Feature scripts call CanvasInteractions.register() before workspace.js runs.
   The host renders a "Work with this result" article with quick buttons and a
   compact picker; the chosen action mounts into its own surface. Hooks are
   optional on each feature:
     available(ctx) -> boolean            filters the action out when false
     render(ctx, container)               mounts the surface (required)
     decorate(ctx, panel)                 after the result panel is in the page
     onEdit(ctx, {rowIndex, field, before, after})
     onRevision(ctx, previousRevision)    previousRevision is a frozen copy
     scopeRequest(ctx, payload) -> payload|Promise   for the selected action
     handlePrompt(ctx, text) -> boolean|Promise      for the selected action
     onStream(ctx, event)                 progress events, before the terminal one
   Metadata lives under record.interactions[id] and rev.interactions[id]. */
(function (root) {
  'use strict';

  var ID_PATTERN = /^[a-z][a-z0-9-]{0,47}$/;
  /* Only prototype-pollution keys are removed. Business field names, record
     ids and labels are data and are kept exactly as written. */
  var UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  /* Controls whose words say they hand work off, change stored data or act
     irreversibly can never be local to the agent scope. */
  var BLOCKED_CONTROL = /export|save|hand\s?-?off|delete|remove|send|submit|publish|download|copy|share|reset|clear|confirm|sign.?off|write|archive|approve|import|discard/i;
  var HOOKS = ['available', 'render', 'decorate', 'onEdit', 'onRevision', 'scopeRequest', 'scopeActive', 'handlePrompt', 'onStream'];
  var PLACEMENTS = ['surface', 'page'];

  var features = new Map();
  var order = [];
  var contextFactory = null;
  var selection = { recordId: null, id: null };
  var mounted = null;
  var pageMounts = new Map();
  var sequence = 0;

  function doc() { return root.document; }

  /* A plain object is one whose prototype is null or some realm's Object.prototype. */
  function isPlain(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    var proto = Object.getPrototypeOf(value);
    return proto === null || Object.getPrototypeOf(proto) === null;
  }

  function report(ctx, id, error) {
    var message = error && error.message ? error.message : String(error);
    var title = features.get(id) ? features.get(id).title : id;
    if (root.console && root.console.error) root.console.error('[canvas-interactions] ' + id + ':', error);
    if (ctx && typeof ctx.report === 'function') ctx.report(title + ' could not finish: ' + message);
  }

  function reportAsync(ctx, id, result) {
    if (result && typeof result.then === 'function') {
      result.then(undefined, function (error) { report(ctx, id, error); });
    }
    return result;
  }

  function el(tag, attrs, children) {
    var node = doc().createElement(tag);
    Object.keys(attrs || {}).forEach(function (key) {
      var value = attrs[key];
      if (value === null || value === undefined || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    });
    (children || []).forEach(function (child) { node.append(child); });
    return node;
  }

  /* ------------------------------------------------------------------ */
  /* Registry                                                            */
  /* ------------------------------------------------------------------ */

  function register(feature) {
    if (!feature || typeof feature !== 'object') {
      throw new TypeError('register takes an interaction object with id, title and render.');
    }
    var id = feature.id;
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      throw new TypeError('Interaction id must be lowercase letters, digits and dashes, not ' + JSON.stringify(id) + '.');
    }
    if (features.has(id)) throw new Error('Interaction "' + id + '" is already registered.');
    if (typeof feature.title !== 'string' || !feature.title.trim() || feature.title.length > 80) {
      throw new TypeError('Interaction "' + id + '" needs a title of 1 to 80 characters.');
    }
    if (typeof feature.render !== 'function') throw new TypeError('Interaction "' + id + '" needs a render(ctx, container) function.');
    HOOKS.forEach(function (name) {
      if (feature[name] !== undefined && typeof feature[name] !== 'function') {
        throw new TypeError('Interaction "' + id + '" has a non-function ' + name + ' hook.');
      }
    });
    var placement = feature.placement === undefined ? 'surface' : feature.placement;
    if (PLACEMENTS.indexOf(placement) === -1) throw new TypeError('Interaction "' + id + '" placement must be surface or page.');
    var group = typeof feature.group === 'string' ? feature.group.trim().slice(0, 60) : '';
    features.set(id, {
      id: id,
      title: feature.title.trim(),
      group: group,
      quick: feature.quick === true,
      placement: placement,
      available: feature.available,
      render: feature.render,
      decorate: feature.decorate,
      onEdit: feature.onEdit,
      onRevision: feature.onRevision,
      scopeRequest: feature.scopeRequest,
      scopeActive: feature.scopeActive,
      handlePrompt: feature.handlePrompt,
      onStream: feature.onStream
    });
    order.push(id);
    return id;
  }

  function isAvailable(feature, ctx) {
    if (typeof feature.available !== 'function') return true;
    try {
      return Boolean(feature.available(ctx));
    } catch (error) {
      report(ctx, feature.id, error);
      return false;
    }
  }

  function listAvailable(ctx, placement) {
    return order.map(function (id) { return features.get(id); }).filter(function (feature) {
      return (!placement || feature.placement === placement) && isAvailable(feature, ctx);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Controls: SDK helpers when present, the SDK ui-button otherwise     */
  /* ------------------------------------------------------------------ */

  /* Why a control may not be local to the agent scope, or null when it may. */
  function localBlockReason(control) {
    var label = [control.getAttribute('aria-label'), control.textContent, control.getAttribute('title')].join(' ');
    if (BLOCKED_CONTROL.test(label)) return 'its label names a handoff, export, save or destructive action';
    if (control.tagName === 'A' || control.getAttribute('download') !== null || control.getAttribute('href') !== null) {
      return 'it is a link or download';
    }
    if (control.tagName === 'BUTTON' && control.getAttribute('type') === 'submit') return 'it submits a form';
    if (control.tagName === 'FORM') return 'it is a form';
    return null;
  }

  /* Opt-in for a harmless view control (a picker, an evidence opener, a
     selection). Throws for anything that changes data or hands work off. */
  function allowLocal(control) {
    if (!control || typeof control.setAttribute !== 'function') throw new TypeError('allowLocal takes a control element.');
    var reason = localBlockReason(control);
    if (reason) throw new Error('allowLocal refused this control because ' + reason + '.');
    control.setAttribute('data-agent-local', 'view');
    if (root.OperatorSDK) root.OperatorSDK.allowLocal(control);
    return control;
  }

  /* Internal: marks a host-owned control only when it is clearly a view control. */
  function markViewControl(control) {
    if (!localBlockReason(control)) control.setAttribute('data-agent-local', 'view');
    return control;
  }

  function button(label, onclick) {
    var sdk = root.OperatorSDK;
    if (sdk && typeof sdk.button === 'function') return sdk.button(label, onclick);
    var inner = el('button', { type: 'button', class: 'btn btn-quiet' }, [String(label)]);
    inner.addEventListener('click', function (event) {
      if (typeof onclick === 'function') onclick(event);
    });
    return el('ui-button', null, [inner]);
  }

  function select(label, options, initial, onchange, settings) {
    var sdk = root.OperatorSDK;
    if (sdk && typeof sdk.select === 'function') {
      var control = sdk.select(label, options, initial, onchange);
      return settings && settings.allowLocal === true ? allowLocal(control) : control;
    }
    sequence += 1;
    var field = el('select', { class: 'interaction-select', id: 'interaction-select-' + sequence, 'aria-label': String(label) });
    options.forEach(function (option) {
      field.append(el('option', { value: String(option.value) }, [String(option.label)]));
    });
    field.value = String(initial === undefined || initial === null ? '' : initial);
    field.addEventListener('change', function () {
      if (typeof onchange === 'function') onchange(field.value);
    });
    return el('label', { class: 'interaction-field' }, [
      el('span', { class: 'interaction-field-label' }, [String(label)]),
      field
    ]);
  }

  /* ------------------------------------------------------------------ */
  /* Metadata: JSON-only, bounded, no unsafe or secret-like keys         */
  /* ------------------------------------------------------------------ */

  /* JSON-safe copy of a value: strings, finite numbers, booleans, null, arrays
     and plain objects. Anything else is omitted. Unsafe prototype keys are
     omitted. A circular value cannot be stored and throws. */
  function sanitizeValue(value, ancestors) {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (typeof value !== 'object') return undefined;
    if (ancestors.has(value)) throw new TypeError('Interaction metadata cannot contain a circular reference.');
    ancestors.add(value);
    var result;
    if (Array.isArray(value)) {
      result = value.map(function (item) {
        var copy = sanitizeValue(item, ancestors);
        return copy === undefined ? null : copy;
      });
    } else if (isPlain(value)) {
      result = {};
      Object.keys(value).forEach(function (key) {
        if (UNSAFE_KEYS.has(key)) return;
        var copy = sanitizeValue(value[key], ancestors);
        if (copy !== undefined) result[key] = copy;
      });
    }
    ancestors.delete(value);
    return result;
  }

  /* Returns { featureId: {...} } for every registry-shaped id with a plain
     object bucket. Buckets are copied whole, with no size or count limits. */
  function sanitizeBuckets(raw) {
    var out = {};
    if (!isPlain(raw)) return out;
    Object.keys(raw).forEach(function (id) {
      if (!ID_PATTERN.test(id)) return;
      var value = sanitizeValue(raw[id], new Set());
      if (isPlain(value)) out[id] = value;
    });
    return out;
  }

  /* Initialises holder.interactions and the feature's bucket when absent. */
  function bucketFor(holder, id) {
    if (!holder || typeof holder !== 'object') throw new TypeError('bucketFor needs a record or revision.');
    if (!isPlain(holder.interactions)) holder.interactions = {};
    if (!isPlain(holder.interactions[id])) holder.interactions[id] = {};
    return holder.interactions[id];
  }

  function deepFreeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      Object.keys(value).forEach(function (key) { deepFreeze(value[key]); });
    }
    return value;
  }

  /* ------------------------------------------------------------------ */
  /* Context and selection                                               */
  /* ------------------------------------------------------------------ */

  function setContextFactory(factory) {
    if (typeof factory !== 'function') throw new TypeError('setContextFactory takes a function.');
    contextFactory = factory;
  }

  function current() {
    return contextFactory ? contextFactory() : null;
  }

  /* The action the operator opened for this result, if it is still available.
     Targeted hooks (scopeRequest, handlePrompt) only run for this one. */
  function targetFor(ctx) {
    var recordId = ctx && ctx.record ? ctx.record.id : null;
    if (!recordId || selection.recordId !== recordId || !selection.id) return null;
    var feature = features.get(selection.id);
    if (!feature || !isAvailable(feature, ctx)) return null;
    return feature;
  }

  /* The request sent to /api/work: a prompt plus the evidence the hook chose.
     Only these keys survive; everything else the hook returned is dropped. */
  function finalRequest(raw) {
    if (!isPlain(raw) || typeof raw.prompt !== 'string' || !raw.prompt.trim()) {
      throw new TypeError('A request needs a prompt.');
    }
    var copy = sanitizeValue(raw, new Set());
    if (copy.sources !== undefined && !Array.isArray(copy.sources)) throw new TypeError('A request takes sources as a list.');
    (copy.sources || []).forEach(function (source) {
      if (!isPlain(source) || typeof source.id !== 'string' || typeof source.text !== 'string') {
        throw new TypeError('Each request source needs an id and text.');
      }
    });
    if (copy.history !== undefined && !Array.isArray(copy.history)) throw new TypeError('A request takes history as a list.');
    var out = { prompt: copy.prompt, sources: copy.sources || [], history: copy.history || [], previous: copy.previous || null };
    if (copy.selection !== undefined) out.selection = copy.selection;
    if (copy.coverage !== undefined) out.coverage = copy.coverage;
    if (copy.skillAction !== undefined) out.skillAction = copy.skillAction;
    return out;
  }

  /* Runs the selected action's scopeRequest on a copy of the payload and returns
     the sanitised request. Callers must send exactly this value. */
  // A followed selection still scopes the visible artifact after reload or closing its settings.
  function requestFeatures(ctx) {
    var target = targetFor(ctx);
    var scoped = [];
    if (target && target.scopeRequest && !target.scopeActive) scoped.push(target);
    features.forEach(function (feature) {
      if (feature.scopeRequest && feature.scopeActive && feature.scopeActive(ctx)) scoped.push(feature);
    });
    return scoped;
  }

  async function prepareRequest(ctx, payload) {
    var hooks = requestFeatures(ctx);
    if (!hooks.length) return payload;
    var next = JSON.parse(JSON.stringify(payload));
    for (var feature of hooks) {
      next = await feature.scopeRequest(ctx, next);
      if (!isPlain(next)) throw new TypeError(feature.title + ' did not return a request to send.');
    }
    return finalRequest(next);
  }

  /* Resolves true when the selected action handled the text itself. False
     means the text is an ordinary request and goes to /api/work. */
  async function handlePrompt(ctx, text) {
    var feature = targetFor(ctx);
    if (!feature || typeof feature.handlePrompt !== 'function') return false;
    var handled = await feature.handlePrompt(ctx, String(text));
    if (typeof handled !== 'boolean') {
      throw new TypeError(feature.title + ' must answer true or false to handlePrompt.');
    }
    return handled;
  }

  function notifyEdit(ctx, info) {
    features.forEach(function (feature) {
      if (typeof feature.onEdit !== 'function') return;
      try { reportAsync(ctx, feature.id, feature.onEdit(ctx, info)); }
      catch (error) { report(ctx, feature.id, error); }
    });
  }

  /* previous is null when the revision opens a new record. */
  function notifyRevision(ctx, previous) {
    var frozen = previous ? deepFreeze(JSON.parse(JSON.stringify(previous))) : null;
    features.forEach(function (feature) {
      if (typeof feature.onRevision !== 'function') return;
      try { reportAsync(ctx, feature.id, feature.onRevision(ctx, frozen)); }
      catch (error) { report(ctx, feature.id, error); }
    });
  }

  function decorate(ctx, panel) {
    listAvailable(ctx).forEach(function (feature) {
      if (typeof feature.decorate !== 'function') return;
      try { reportAsync(ctx, feature.id, feature.decorate(ctx, panel)); }
      catch (error) { report(ctx, feature.id, error); }
    });
  }

  /* Progress events go to every available onStream hook. Call emit() before
     the terminal answer or error is applied, so a progressive control sees
     the whole sequence. */
  function startStream(ctx) {
    var targets = Array.from(features.values()).filter(function (feature) { return typeof feature.onStream === 'function'; });
    return function emit(event) {
      targets.forEach(function (feature) {
        try { reportAsync(ctx, feature.id, feature.onStream(ctx, event)); }
        catch (error) { report(ctx, feature.id, error); }
      });
    };
  }

  /* ------------------------------------------------------------------ */
  /* Host                                                                */
  /* ------------------------------------------------------------------ */

  function ensureHolders(ctx, available) {
    if (ctx.record) {
      if (!isPlain(ctx.record.interactions)) ctx.record.interactions = {};
      available.forEach(function (feature) { bucketFor(ctx.record, feature.id); });
    }
    if (ctx.rev) {
      if (!isPlain(ctx.rev.interactions)) ctx.rev.interactions = {};
      available.forEach(function (feature) { bucketFor(ctx.rev, feature.id); });
    }
  }

  function renderSurface(host, ctx, feature, focusHeading) {
    host.replaceChildren();
    if (!feature) return;
    sequence += 1;
    var titleId = 'interaction-surface-title-' + sequence;
    var heading = el('h4', { class: 'interaction-surface-title', id: titleId, tabindex: '-1' }, [feature.title]);
    var close = button('Close action', function () { openAction(ctx, null); });
    close.querySelector('button').setAttribute('aria-label', 'Close ' + feature.title);
    var body = el('div', { class: 'interaction-body', 'data-interaction-body': feature.id });
    var section = el('section', {
      class: 'interaction-surface',
      'data-interaction': feature.id,
      'aria-labelledby': titleId
    }, [
      el('div', { class: 'interaction-surface-head' }, [heading, close]),
      body
    ]);
    host.append(section);
    try {
      reportAsync(ctx, feature.id, feature.render(ctx, body));
    } catch (error) {
      report(ctx, feature.id, error);
      body.append(el('p', { class: 'interaction-error', role: 'alert' }, [
        feature.title + ' could not open: ' + (error && error.message ? error.message : String(error))
      ]));
    }
    if (focusHeading) heading.focus({ preventScroll: false });
  }

  function syncPressed() {
    if (!mounted) return;
    mounted.quick.forEach(function (entry) {
      var inner = entry.wrapper.querySelector('button');
      if (inner) inner.setAttribute('aria-pressed', String(selection.id === entry.id));
    });
    if (mounted.picker) {
      var field = mounted.picker.tagName === 'UI-SELECT' ? mounted.picker : mounted.picker.querySelector('select');
      if (field && field.value !== (selection.id || '')) field.value = selection.id || '';
    }
  }

  function openAction(ctx, id, fromKeyboard) {
    if (!mounted) return;
    var feature = id ? features.get(id) : null;
    if (id && (!feature || !isAvailable(feature, ctx))) return;
    selection = { recordId: ctx.record ? ctx.record.id : null, id: feature ? feature.id : null };
    if (feature) ensureHolders(ctx, [feature]);
    renderSurface(mounted.surface, ctx, feature, Boolean(fromKeyboard && feature));
    syncPressed();
    if (!feature && fromKeyboard === true && mounted.picker) {
      var field = mounted.picker.querySelector('select, ui-select-trigger button');
      if (field) field.focus();
    }
  }

  /* Mounts the "Work with this result" article into container for ctx.
     Keeps the chosen action's surface when the result is re-rendered. */
  function mountHost(container, ctx) {
    if (!container || !ctx) throw new TypeError('mountHost needs a container and a context.');
    var recordId = ctx.record ? ctx.record.id : null;
    if (selection.recordId !== recordId) selection = { recordId: recordId, id: null };
    var available = listAvailable(ctx, 'surface');
    if (selection.id && !available.some(function (feature) { return feature.id === selection.id; })) {
      selection = { recordId: recordId, id: null };
    }
    ensureHolders(ctx, available);
    container.replaceChildren();
    var quick = [];
    var picker = null;
    var surface = el('div', { class: 'interaction-surface-host' });
    var article = el('article', { class: 'interaction-host', 'aria-labelledby': 'work-with-result-title' });
    article.append(el('div', { class: 'interaction-head' }, [
      el('h3', { id: 'work-with-result-title', class: 'interaction-title' }, ['Work with this result'])
    ]));
    if (ctx.editable === false) {
      article.append(el('p', { class: 'hint interaction-note' }, ['Earlier revision: actions read it but do not change it.']));
    }
    if (!available.length) {
      article.append(el('p', { class: 'hint interaction-note' }, ['No action applies to this result yet.']));
    } else {
      var row = el('div', { class: 'interaction-actions', role: 'group', 'aria-label': 'Quick actions' });
      available.filter(function (feature) { return feature.quick; }).forEach(function (feature) {
        var wrapper = button(feature.title, function () { openAction(ctx, feature.id, true); });
        var inner = wrapper.querySelector('button');
        if (inner) inner.setAttribute('aria-pressed', String(selection.id === feature.id));
        quick.push({ id: feature.id, wrapper: wrapper });
        if (inner) markViewControl(inner);
        if (root.OperatorSDK && !localBlockReason(inner || wrapper)) root.OperatorSDK.allowLocal(wrapper);
        row.append(wrapper);
      });
      var options = [{ value: '', label: 'Choose an action…' }].concat(available.map(function (feature) {
        return { value: feature.id, label: (feature.group ? feature.group + ' · ' : '') + feature.title };
      }));
      picker = select('Action', options, selection.id || '', function (value) {
        openAction(ctx, value || null, true);
      });
      var pickerField = picker.querySelector('select');
      if (pickerField) markViewControl(pickerField);
      // This picker opens a view; actions that save, export or modify data require separate controls.
      if (root.OperatorSDK) root.OperatorSDK.allowLocal(picker);
      row.append(picker);
      article.append(row);
    }
    article.append(surface);
    container.append(article);
    mounted = { container: container, article: article, surface: surface, ctx: ctx, quick: quick, picker: picker };
    var feature = selection.id ? features.get(selection.id) : null;
    renderSurface(surface, ctx, feature, false);
    syncPressed();
    return article;
  }

  /* Page-level controls, shown above the result. Each is mounted once and
     kept while it stays available, so a re-render does not restart it. */
  function mountPage(container, ctx) {
    if (!container) throw new TypeError('mountPage needs a container.');
    var pageFeatures = listAvailable(ctx, 'page');
    var keep = new Set(pageFeatures.map(function (feature) { return feature.id; }));
    pageMounts.forEach(function (node, id) {
      if (!keep.has(id)) { node.remove(); pageMounts.delete(id); }
    });
    pageFeatures.forEach(function (feature) {
      if (pageMounts.has(feature.id) && pageMounts.get(feature.id).isConnected) return;
      var section = el('section', { class: 'interaction-page-item', 'data-interaction': feature.id, 'aria-label': feature.title });
      var body = el('div', { class: 'interaction-body', 'data-interaction-body': feature.id });
      section.append(el('h3', { class: 'interaction-surface-title' }, [feature.title]), body);
      container.append(section);
      pageMounts.set(feature.id, section);
      try {
        reportAsync(ctx, feature.id, feature.render(ctx, body));
      } catch (error) {
        report(ctx, feature.id, error);
        body.append(el('p', { class: 'interaction-error', role: 'alert' }, [feature.title + ' could not open.']));
      }
    });
    return pageFeatures.map(function (feature) { return feature.id; });
  }

  function reset() {
    selection = { recordId: null, id: null };
    mounted = null;
    pageMounts.clear();
  }

  function selectedFor(ctx) {
    var feature = targetFor(ctx);
    return feature ? feature.id : null;
  }

  var api = {
    version: '1.0.0',
    ID_PATTERN: ID_PATTERN,
    register: register,
    list: function (ctx) {
      return listAvailable(ctx).map(function (feature) {
        return { id: feature.id, title: feature.title, group: feature.group, quick: feature.quick, placement: feature.placement };
      });
    },
    button: button,
    select: select,
    allowLocal: allowLocal,
    markViewControl: markViewControl,
    sanitizeBuckets: sanitizeBuckets,
    bucketFor: bucketFor,
    setContextFactory: setContextFactory,
    current: current,
    mountHost: mountHost,
    mountPage: mountPage,
    openAction: function (ctx, id) { openAction(ctx, id, false); },
    selectedFor: selectedFor,
    targetFor: targetFor,
    scopesRequest: function (ctx) { return requestFeatures(ctx).length > 0; },
    prepareRequest: prepareRequest,
    finalRequest: finalRequest,
    handlePrompt: handlePrompt,
    notifyEdit: notifyEdit,
    notifyRevision: notifyRevision,
    decorate: decorate,
    startStream: startStream,
    reset: reset
  };

  root.CanvasInteractions = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
