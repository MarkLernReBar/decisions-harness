/* First use — one quiet group of reversible, fictional GTM examples.
 *
 * Each click is the whole action: attach that packet as ordinary material and
 * send its request through the page's normal /api/work submit. There is no
 * editor, stored sample draft or local answer path here.
 */
(function (root) {
  'use strict';

  var JOBS = [
    {
      id: 'triage',
      label: 'Triage inbound leads',
      packetTitle: 'Fictional inbound leads',
      packet: [
        'Fictional inbound review. First meaningful contact is due within 12 hours.',
        'L-118 | Bramwell | owner Pat | age 2h | no touch.',
        'L-121 | Cedar & Fir | owner Jo | age 17h | no touch.',
        'L-124 | Dovetail | owner Pat | age 26h | contacted at hour 3.',
        'L-127 | Evergreen | owner not assigned | age 31h | no touch; region missing.'
      ].join('\n'),
      request: 'Which inbound exceptions need action today? Make a handoff with an owner and a reason for each. Keep the other records available to check.'
    },
    {
      id: 'hire',
      label: 'Model a delayed hire',
      packetTitle: 'Fictional rep capacity plan',
      packet: [
        'Fictional staffing review — Rep J-14 (West).',
        'Signed plan, expected new-bookings capacity, USD by month: January 0; February 20000; March 40000.',
        'Delayed start, expected new-bookings capacity, USD by month: January 0; February 0; March 20000.',
        'Capacity means expected new-bookings capacity, not actual bookings.',
        'HR owns the revised start date. The decision is still pending.'
      ].join('\n'),
      request: 'Compare the signed plan and the delayed-start scenario for rep J-14 by month. Show each month in both scenarios, the monthly gap, and the total gap. Capacity means expected new-bookings capacity, not actual bookings. These are fictional USD figures. Name who owns the start date and what decision is pending.'
    },
    {
      id: 'launch',
      label: 'Draft a launch brief',
      packetTitle: 'Fictional launch note',
      packet: [
        'Cedar & Fir is a fictional company.',
        'The launch was due 14 March. Testing slipped to 21 March.',
        'Priya owns the new date; she has not confirmed it.',
        'The team can ship the pricing page before testing finishes.'
      ].join('\n'),
      request: 'Write a short launch brief from this fictional note. Cover the situation, the decision still open, who owns it, and what happens next. Do not invent approval or a confirmed date.'
    }
  ];

  var adapter = null;
  var dom = {};
  var built = false;
  var jobButtons = [];
  var state = { visible: false, busy: false, sample: null };

  function el(tag, props, children) {
    var node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === null || value === undefined || value === false) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else node.setAttribute(key, value === true ? '' : String(value));
      });
    }
    (Array.isArray(children) ? children : children ? [children] : []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    });
    return node;
  }

  function run(job) {
    if (state.busy || !adapter || typeof adapter.startSample !== 'function') return;
    state.busy = true;
    refresh();
    var started;
    try {
      started = adapter.startSample(job);
    } catch (error) {
      state.busy = false;
      refresh();
      return;
    }
    Promise.resolve(started).then(function () {
      state.busy = false;
      refresh();
    }, function () {
      state.busy = false;
      refresh();
    });
  }

  function build() {
    dom.host = document.getElementById('first-use');
    dom.note = document.getElementById('sample-note');
    dom.noteText = document.getElementById('sample-note-text');
    dom.noteClear = document.getElementById('sample-clear');
    if (!dom.host) return false;

    dom.host.replaceChildren();
    var head = el('div', { class: 'first-use-head' });
    head.append(el('h2', { class: 'first-use-label', id: 'first-use-title' }, 'Try with sample data'));
    head.append(el('p', { class: 'hint' }, 'Try a sample, attach records, or connect a source. Model calls run on this device.'));
    dom.host.append(head);

    var list = el('div', { class: 'job-list' });
    jobButtons = JOBS.map(function (job) {
      var button = el('button', { type: 'button', class: 'btn job-try', text: job.label });
      button.addEventListener('click', function () { run(job); });
      list.append(button);
      return button;
    });
    dom.host.append(list);

    if (dom.noteClear) {
      dom.noteClear.addEventListener('click', function () {
        if (state.busy) return;
        if (adapter && typeof adapter.clearSample === 'function') adapter.clearSample();
      });
    }
    return true;
  }

  function renderNote() {
    if (!dom.note) return;
    var sample = state.sample && state.sample.active ? state.sample : null;
    dom.note.hidden = !sample;
    if (!sample) return;
    var label = typeof sample.label === 'string' && sample.label ? sample.label : 'Fictional example';
    dom.noteText.textContent = state.busy
      ? 'Running the fictional example: ' + label + '…'
      : 'Fictional example: ' + label + '.';
    if (dom.noteClear) dom.noteClear.disabled = state.busy;
  }

  function refresh() {
    if (!built) return;
    state.busy = Boolean(adapter && adapter.isBusy && adapter.isBusy());
    state.sample = adapter && adapter.getSample ? adapter.getSample() : null;
    var show = Boolean(adapter && adapter.canStartSample && adapter.canStartSample()) && !state.busy;
    state.visible = show;
    dom.host.hidden = !show;
    dom.host.setAttribute('aria-busy', String(state.busy));
    jobButtons.forEach(function (button) { button.disabled = state.busy; });
    renderNote();
  }

  function isVisible() {
    return state.visible;
  }

  function init(options) {
    adapter = options || null;
    if (!adapter) return;
    built = build();
    if (!built) {
      state.busy = Boolean(adapter.isBusy && adapter.isBusy());
      state.sample = adapter.getSample ? adapter.getSample() : null;
      renderNote();
      return;
    }
    refresh();
  }

  var api = { init: init, refresh: refresh, isVisible: isVisible, jobs: JOBS };
  root.FirstUse = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
