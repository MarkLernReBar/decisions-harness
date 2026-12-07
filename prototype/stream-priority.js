/* Steer a run while its records are arriving.
 *
 * The server publishes a run-control event before any record is decided. It names the
 * steering controls this run offers (for example "Unassigned first", bound to the owner
 * column of the operator's own records) and carries the run's capability. Choosing a control
 * posts one small amendment to /api/work/amend. The server reorders only the records that
 * have not started; it does not restart the run, and the amendment event on the same stream
 * streams the revised order.
 *
 * This feature never calls the live-surface steering path, never aborts the stream, and never
 * starts a second /api/work request. Its toolbar is built once per mount; later events update
 * text in place, so the focused control keeps focus through the preview and the acknowledgement.
 *
 * Host glue: the host calls feature.onStream(ctx, event) for every NDJSON event of a
 * /api/work request. Events are the only input; this file reads no other state.
 *
 * Registry: window.CanvasInteractions.register({id, title, available, render, onStream}).
 * Controls use CanvasInteractions.button when present, otherwise a native button.
 */
(function (root) {
  'use strict';

  var FEATURE_ID = 'stream-priority';
  var RESTORE = 'original-order';
  var mounted = [];
  var runs = new Map();
  var currentRunId = null;

  function text(value) {
    return value == null ? '' : String(value);
  }

  // Pure reduction of one stream event into one run record. Returns true when something
  // visible changed. The capability is kept only in memory and is dropped when the run ends.
  function reduceEvent(event) {
    if (!event || typeof event !== 'object') return false;
    if (event.type === 'run-control') {
      if (!event.runId || typeof event.capability !== 'string' || runs.has(event.runId)) return false;
      var controls = Array.isArray(event.controls) ? event.controls.filter(function (control) {
        return control && typeof control.id === 'string' && typeof control.label === 'string';
      }).map(function (control) {
        return {id: control.id, label: control.label, field: text(control.field), state: text(control.state)};
      }) : [];
      runs.set(event.runId, {
        runId: event.runId,
        capability: event.capability,
        total: Number(event.total) || 0,
        pending: Number(event.pending) || 0,
        finished: Number(event.finished) || 0,
        owner: event.owner || null,
        controls: controls,
        order: [],
        applied: [],
        message: controls.length ? '' : (event.owner && event.owner.reason) || 'No steering control applies to this run.',
        amending: false,
        finishedRun: false
      });
      currentRunId = event.runId;
      return true;
    }
    var run = currentRunId ? runs.get(currentRunId) : null;
    if (!run) return false;
    if (event.type === 'amendment') {
      if (event.runId !== run.runId) return false;
      run.applied.push({control: text(event.control), label: text(event.label), afterRows: Number(event.finished) || 0});
      run.finished = Number(event.finished) || run.finished;
      run.pending = Array.isArray(event.order) ? event.order.length : run.pending;
      run.order = Array.isArray(event.order) ? event.order.slice(0, 5) : [];
      // The stream receipt is the record of the change. It persists across later clicks and
      // is never replaced by a request acknowledgement.
      run.receipt = text(event.label) + ' applied after ' + run.finished + ' of ' + run.total
        + ' records had finished. ' + run.pending + ' waiting, in the revised order'
        + (run.order.length ? ': next ' + run.order.map(function (item) { return item.id; }).join(', ') + '.' : '.');
      run.receiptSeq = Number(event.sequence) || run.receiptSeq;
      run.notice = '';
      if (run.applied.length && !run.controls.some(function (c) { return c.id === RESTORE; })) {
        run.controls.push({id: RESTORE, label: 'Original order', field: '', state: ''});
      }
      return true;
    }
    if (event.type === 'work-preview' && event.stage === 'rows') {
      var processed = Number(event.processed);
      if (!isNaN(processed) && processed >= run.finished) run.finished = processed;
      if (Number(event.total) > 0) run.total = Number(event.total);
      return true;
    }
    // run-end is the host's synthetic terminal event on disconnect or Stop, even before an answer.
    if (event.type === 'answer' || event.type === 'error' || event.type === 'cancelled' || event.type === 'run-end') {
      // The request is over: drop the capability, keep the final status line.
      run.capability = '';
      run.finishedRun = true;
      run.message = event.type === 'error' || event.type === 'run-end' && !run.applied.length && run.finished < run.total
        ? 'The run stopped before every record was decided.' : run.message;
      currentRunId = null;
      return true;
    }
    return false;
  }

  // The HTTP acknowledgement. If the stream already delivered this change (or a later one), the
// receipt stands and the acknowledgement adds nothing. The arrival order does not matter.
function applyAck(run, ack) {
  run.amending = false;
  var sequence = Number(ack && ack.sequence) || 0;
  if (run.receiptSeq && sequence && sequence <= run.receiptSeq) return;
  run.notice = 'Accepted. The revised order arrives in the stream.';
}

function applyFailure(run, message) {
  run.amending = false;
  run.notice = text(message) || 'The change was not applied.';
}

function activeRun() {
    var run = currentRunId ? runs.get(currentRunId) : null;
    return run && !run.finishedRun ? run : null;
  }

  function statusLine(run) {
    if (!run) return '';
    var parts = [];
    if (run.receipt) parts.push(run.receipt);
    if (run.notice) parts.push(run.notice);
    if (parts.length) return parts.join(' ');
    if (run.message) return run.message;
    if (!run.controls.length) return 'No steering control applies to this run.';
    return run.finished + ' of ' + run.total + ' records decided; ' + Math.max(0, run.total - run.finished) + ' remaining.';
  }

  function makeButton(label, onClick, description) {
    var api = root.CanvasInteractions;
    var wrapper;
    if (api && typeof api.button === 'function') {
      wrapper = api.button(label, onClick);
    } else {
      wrapper = root.document.createElement('button');
      wrapper.type = 'button';
      wrapper.textContent = label;
      wrapper.addEventListener('click', onClick);
    }
    if (description) {
      var target = wrapper.tagName === 'BUTTON' ? wrapper : wrapper.querySelector('button');
      if (target) target.setAttribute('title', description);
    }
    return wrapper;
  }

  function buttonIn(wrapper) {
    return wrapper.tagName === 'BUTTON' ? wrapper : wrapper.querySelector('button');
  }

  // One toolbar instance. Controls are appended once and never rebuilt, so the focused control
  // stays the same DOM node through the preview and the acknowledgement.
  function mount(container) {
    var doc = root.document;
    var toolbar = doc.createElement('div');
    toolbar.className = 'stream-priority';
    toolbar.setAttribute('role', 'toolbar');
    toolbar.setAttribute('aria-label', 'Steer this run while records arrive');
    var buttons = doc.createElement('div');
    buttons.className = 'stream-priority__controls';
    var status = doc.createElement('p');
    status.className = 'stream-priority__status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    toolbar.appendChild(buttons);
    toolbar.appendChild(status);
    container.appendChild(toolbar);
    var instance = {toolbar: toolbar, buttons: buttons, status: status, rendered: new Map(), container: container};
    mounted.push(instance);
    update(instance);
    return instance;
  }

  function update(instance) {
    var run = activeRun();
    if (!run) {
      instance.toolbar.hidden = true;
      return;
    }
    instance.toolbar.hidden = false;
    run.controls.forEach(function (control) {
      if (instance.rendered.has(control.id)) return;
      var wrapper = makeButton(control.label, function () { amend(run, control, instance); },
        control.field ? 'Applies to the ' + control.field + ' column of the records not yet decided.' : 'Restores the order the records were supplied in.');
      wrapper.setAttribute('data-control', control.id);
      instance.buttons.appendChild(wrapper);
      instance.rendered.set(control.id, wrapper);
    });
    instance.status.textContent = statusLine(run);
  }

  function refreshAll() {
    mounted = mounted.filter(function (instance) {
      return instance.container.isConnected !== false;
    });
    mounted.forEach(update);
  }

  // Posts one amendment. The toolbar is not rebuilt and no control is disabled while the
  // request is in flight, because disabling the focused control would drop focus.
  function amend(run, control, instance) {
    if (run.amending) return;
    run.amending = true;
    instance.toolbar.setAttribute('aria-busy', 'true');
    run.notice = 'Applying ' + control.label.toLowerCase() + '…';
    refreshAll();
    var capability = run.capability;
    return root.fetch('/api/work/amend', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Run-Capability': capability},
      body: JSON.stringify({runId: run.runId, control: control.id})
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        return {ok: response.ok, data: data};
      });
    }).then(function (result) {
      instance.toolbar.removeAttribute('aria-busy');
      if (result.ok) applyAck(run, result.data);
      else applyFailure(run, result.data && result.data.error);
      refreshAll();
    }, function () {
      instance.toolbar.removeAttribute('aria-busy');
      applyFailure(run, 'The change could not reach the service. Nothing was reordered.');
      refreshAll();
    });
  }

  // Dispose: the operator cancelled, the host navigated away, or the stream ended without
  // an answer. The capability is dropped, the run is closed, and every toolbar is hidden,
  // so a finished run cannot be steered from a stale control.
  function dispose() {
    var run = currentRunId ? runs.get(currentRunId) : null;
    if (run) {
      run.capability = '';
      run.finishedRun = true;
    }
    currentRunId = null;
    mounted.forEach(function (instance) {
      instance.toolbar.hidden = true;
      instance.toolbar.removeAttribute('aria-busy');
    });
  }

  var feature = {
    id: FEATURE_ID,
    title: 'Steer while arriving',
    // Page placement: the host's page-level registry delivers onStream for every event,
    // including the first run-control, which precedes any answer.
    placement: 'page',
    dispose: dispose,
    available: function () {
      return !!activeRun();
    },
    render: function (ctx, container) {
      return mount(container).toolbar;
    },
    onStream: function (ctx, event) {
      if (reduceEvent(event)) refreshAll();
    }
  };

  var api = {feature: feature, reduceEvent: reduceEvent, applyAck: applyAck, applyFailure: applyFailure,
    statusLine: statusLine, dispose: dispose, reset: function () {
    runs.clear(); currentRunId = null; mounted = [];
  }, __runs: runs};
  root.CanvasStreamPriority = api;
  if (root.CanvasInteractions && typeof root.CanvasInteractions.register === 'function') {
    root.CanvasInteractions.register(feature);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
