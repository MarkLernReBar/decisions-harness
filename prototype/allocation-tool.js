// Balance-against-quota interaction for the canvas library.
//
// Load order: sdk.js, canvas-actions.js (CanvasInteractions registry), then this file,
// then workspace.js. The pure logic lives in allocation-design.mjs and is imported here,
// so the browser and the server validate with the same code.
//
// Flow: the operator demonstrates one owner change on a real row (unit column, owner
// column, row, from, to). That demonstrated move is sent with the open object to
// /api/allocation/compose, which proposes measure and quota columns. The proposal is
// validated locally against the actual cells. The demonstrated move becomes the first,
// undoable move of the scenario. A saved tool is stored on the record as column names
// only, and on any roster with those columns it is applied again with no model call.

(function () {
  'use strict';

  var ID = 'allocation-tool';
  var TITLE = 'Balance against quota';
  var DEFAULT_REQUEST = 'Make me a tool to balance the rest against quota';
  var MAX_REQUEST = 500;
  var INTENT = /\bmake\b[\s\S]{0,40}\btool\b/i;
  var engine = null;
  var engineP = null;
  var states = Object.create(null);

  function loadEngine() {
    if (!engineP) {
      engineP = import('./allocation-design.mjs').then(function (mod) {
        engine = mod;
        return mod;
      });
    }
    return engineP;
  }

  function isPlain(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function objectOf(ctx) {
    var object = ctx && ctx.rev && ctx.rev.object;
    return object && Array.isArray(object.fields) && Array.isArray(object.rows) ? object : null;
  }

  function blankDemo() {
    return { item: '', rep: '', rowIndex: -1, from: '', to: '', unit: '', moved: false };
  }

  function stateFor(ctx) {
    var key = ctx.record.id + '|' + (ctx.rev && ctx.rev.at);
    if (!states[key]) {
      states[key] = {
        request: DEFAULT_REQUEST,
        demo: blankDemo(),
        selected: '',
        proposal: null,
        proposalSeq: 0,
        scenario: null,
        scenarioKey: '',
        from: '',
        unit: '',
        to: '',
        mappings: Object.create(null),
        busy: false,
        error: '',
        notice: '',
        ctx: ctx,
        container: null
      };
    }
    states[key].ctx = ctx;
    return states[key];
  }

  function el(name, props, text) {
    var node = document.createElement(name);
    if (props) {
      Object.keys(props).forEach(function (key) {
        var value = props[key];
        if (value === undefined || value === null || value === false) return;
        if (key === 'class') node.className = String(value);
        else node.setAttribute(key, String(value));
      });
    }
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function focusable(node) {
    if (!node || !node.querySelector) return node;
    if (node.matches && node.matches('button,select,input,textarea,[tabindex]')) return node;
    return node.querySelector('button,select,input,textarea,[tabindex]') || node;
  }

  function setDisabled(node, disabled) {
    var target = node && node.matches && node.matches('button') ? node : node && node.querySelector && node.querySelector('button');
    if (target) target.disabled = !!disabled;
  }

  function repaint(st) {
    if (st.container && st.container.isConnected && engine) {
      var focusKey = null;
      var active = document.activeElement;
      var holder = active && active.closest ? active.closest('[data-focus]') : null;
      if (holder && st.container.contains(holder)) focusKey = holder.getAttribute('data-focus');
      draw(st.ctx, st.container);
      if (focusKey) {
        var target = st.container.querySelector('[data-focus="' + focusKey + '"]');
        if (target) focusable(target).focus();
      }
    } else if (st.ctx && typeof st.ctx.refresh === 'function') {
      st.ctx.refresh();
    }
  }

  function formatAmount(value, unit) {
    return engine.formatAmount(value, unit);
  }

  function savedDefinitions(ctx) {
    var records = Array.isArray(ctx.records) ? ctx.records.slice() : [];
    if (ctx.record && !records.some(function (record) { return record && record.id === ctx.record.id; })) records.push(ctx.record);
    var out = [];
    records.forEach(function (record) {
      var slot = record && isPlain(record.interactions) && isPlain(record.interactions[ID]) ? record.interactions[ID] : null;
      if (!slot) return;
      engine.sanitizeDefinitions(slot.definitions).forEach(function (definition) {
        out.push({ key: 'saved:' + record.id + ':' + definition.id, definition: definition, source: record.name || 'Saved result' });
      });
    });
    return out;
  }

  function issueList(container, heading, issues, count) {
    if (!issues || !issues.length) return;
    container.appendChild(el('p', { class: 'alloc-issue-head' }, heading));
    var list = el('ul', { class: 'alloc-issues' });
    issues.forEach(function (issue) { list.appendChild(el('li', {}, issue.message)); });
    if (count > issues.length) list.appendChild(el('li', {}, '…and ' + (count - issues.length) + ' more.'));
    container.appendChild(list);
  }

  function selectOptions(fields, placeholder) {
    var options = [{ value: '', label: placeholder }];
    fields.forEach(function (field) { options.push({ value: field, label: field }); });
    return options;
  }

  /* ---------- demonstration ---------- */

  function demonstrationSection(ctx, st, object, container) {
    var section = el('section', { class: 'alloc-block', 'aria-label': 'Demonstrate a move' });
    section.appendChild(el('h4', {}, '1. Demonstrate one move'));
    section.appendChild(el('p', { class: 'alloc-hint' }, 'Pick the column that names each unit and the column that names its owner, then move one unit. The tool is built from that move.'));

    var itemWrap = CanvasInteractions.select('Unit column', selectOptions(object.fields, 'Choose a column'), st.demo.item, function (value) {
      st.demo = Object.assign(blankDemo(), { item: value, rep: st.demo.rep });
      st.proposal = null; st.selected = ''; st.error = ''; st.notice = '';
      repaint(st);
    });
    itemWrap.setAttribute('data-focus', 'demo-item');
    section.appendChild(itemWrap);

    var repWrap = CanvasInteractions.select('Owner column', selectOptions(object.fields, 'Choose a column'), st.demo.rep, function (value) {
      st.demo = Object.assign(blankDemo(), { item: st.demo.item, rep: value });
      st.proposal = null; st.selected = ''; st.error = ''; st.notice = '';
      repaint(st);
    });
    repWrap.setAttribute('data-focus', 'demo-rep');
    section.appendChild(repWrap);

    if (st.demo.item && st.demo.rep && st.demo.item !== st.demo.rep) {
      var rowOptions = [{ value: '', label: 'Choose a unit' }];
      object.rows.forEach(function (row, index) {
        var unit = row.cells[object.fields.indexOf(st.demo.item)] || '';
        var owner = row.cells[object.fields.indexOf(st.demo.rep)] || '';
        if (unit && owner) rowOptions.push({ value: String(index), label: 'Row ' + (index + 1) + ': ' + unit + ' (owner ' + owner + ')' });
      });
      var unitWrap = CanvasInteractions.select('Unit to move', rowOptions, st.demo.rowIndex >= 0 ? String(st.demo.rowIndex) : '', function (value) {
        st.demo = Object.assign(blankDemo(), { item: st.demo.item, rep: st.demo.rep, rowIndex: value === '' ? -1 : Number(value) });
        repaint(st);
      });
      unitWrap.setAttribute('data-focus', 'demo-unit');
      section.appendChild(unitWrap);

      var pickedRow = st.demo.rowIndex >= 0 ? object.rows[st.demo.rowIndex] : null;
      var currentOwner = pickedRow ? pickedRow.cells[object.fields.indexOf(st.demo.rep)] || '' : '';
      var owners = [];
      object.rows.forEach(function (row) {
        var owner = row.cells[object.fields.indexOf(st.demo.rep)] || '';
        if (owner && owners.indexOf(owner) < 0) owners.push(owner);
      });
      var toOptions = [{ value: '', label: 'Move to' }];
      owners.forEach(function (owner) {
        if (owner !== currentOwner) toOptions.push({ value: owner, label: owner });
      });
      var toWrap = CanvasInteractions.select('Move to owner', toOptions, st.demo.to || '', function (value) {
        st.demo = Object.assign(blankDemo(), { item: st.demo.item, rep: st.demo.rep, rowIndex: st.demo.rowIndex, to: value });
        repaint(st);
      });
      toWrap.setAttribute('data-focus', 'demo-to');
      section.appendChild(toWrap);

      var demoButton = CanvasInteractions.button('Demonstrate this move', function () {
        var row = object.rows[st.demo.rowIndex];
        if (!row || !st.demo.to) {
          st.error = 'Choose a unit and an owner to move it to.';
          return repaint(st);
        }
        var from = row.cells[object.fields.indexOf(st.demo.rep)] || '';
        var unit = row.cells[object.fields.indexOf(st.demo.item)] || '';
        st.demo = { item: st.demo.item, rep: st.demo.rep, rowIndex: st.demo.rowIndex, from: from, to: st.demo.to, unit: unit, moved: true };
        st.proposal = null; st.selected = ''; st.error = ''; st.scenario = null; st.scenarioKey = '';
        st.notice = 'Demonstrated: ' + unit + ' moves from ' + from + ' to ' + st.demo.to + '. Ask for the tool next.';
        repaint(st);
      });
      demoButton.setAttribute('data-focus', 'demo-apply');
      section.appendChild(demoButton);
    }

    if (st.demo.moved) {
      section.appendChild(el('p', { class: 'alloc-hint' }, 'Demonstrated: “' + st.demo.unit + '” moves from ' + st.demo.from + ' to ' + st.demo.to + ' (row ' + (st.demo.rowIndex + 1) + ').'));
      var clear = CanvasInteractions.button('Clear demonstration', function () {
        st.demo = blankDemo(); st.proposal = null; st.selected = ''; st.scenario = null; st.scenarioKey = ''; st.notice = '';
        repaint(st);
      });
      clear.setAttribute('data-focus', 'demo-clear');
      section.appendChild(clear);
    }
    container.appendChild(section);
    return section;
  }

  function composerSection(st, container) {
    var section = el('section', { class: 'alloc-block', 'aria-label': 'Ask for a tool' });
    section.appendChild(el('h4', {}, '2. Ask for the tool'));
    var label = el('label', { class: 'alloc-field', for: 'alloc-request-' + ID }, 'Request');
    var input = el('input', { type: 'text', id: 'alloc-request-' + ID, maxlength: String(MAX_REQUEST), 'data-focus': 'request' });
    input.value = st.request;
    input.addEventListener('input', function () { st.request = input.value; });
    section.appendChild(label);
    section.appendChild(input);
    var build = CanvasInteractions.button(st.busy ? 'Asking the local model…' : 'Build tool', function () {
      st.request = input.value.trim() || DEFAULT_REQUEST;
      startBuild(st);
    });
    build.setAttribute('data-focus', 'build');
    setDisabled(build, st.busy || !st.demo.moved);
    section.appendChild(build);
    if (!st.demo.moved) section.appendChild(el('p', { class: 'alloc-hint' }, 'Demonstrate a move first; the tool needs it.'));
    container.appendChild(section);
  }

  /* ---------- proposal ---------- */

  function startBuild(st) {
    var object = objectOf(st.ctx);
    if (!object || !st.demo.moved) return;
    st.busy = true; st.error = ''; st.notice = '';
    repaint(st);
    var body = {
      request: st.request,
      fields: object.fields.slice(),
      rows: object.rows.map(function (row) { return { cells: row.cells.slice() }; }),
      demonstration: { item: st.demo.item, rep: st.demo.rep, rowIndex: st.demo.rowIndex, from: st.demo.from, to: st.demo.to }
    };
    loadEngine().then(function () {
      return fetch('/api/allocation/compose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    }).then(function (res) {
      return res.json().then(function (json) {
        if (!res.ok) throw new Error(json && json.error ? json.error : 'The balance tool could not be proposed (' + res.status + ').');
        return json;
      });
    }).then(function (json) {
      st.proposalSeq += 1;
      st.proposal = { composition: json.composition, check: json.check, seq: st.proposalSeq };
      st.selected = 'proposal';
      st.scenario = null; st.scenarioKey = '';
      st.busy = false;
      st.notice = 'Proposed “' + json.composition.name + '”. Check the bindings, then use the tool or save it.';
      repaint(st);
    }).catch(function (error) {
      st.busy = false;
      st.error = error.message || 'The balance tool could not be proposed.';
      repaint(st);
    });
  }

  /* ---------- scenario ---------- */

  function chooseComposition(st, object, defs) {
    if (st.selected === 'proposal') return st.proposal ? { composition: st.proposal.composition, saved: false, key: 'proposal' + st.proposal.seq } : null;
    if (st.selected && st.selected.indexOf('saved:') === 0) {
      var hit = defs.find(function (item) { return item.key === st.selected; });
      if (!hit) return null;
      var mapping = st.mappings[hit.key] || engine.suggestMapping(hit.definition.composition, object.fields);
      var complete = engine.roles.every(function (role) { return mapping[role] && object.fields.indexOf(mapping[role]) >= 0; });
      return { composition: complete ? engine.remapComposition(hit.definition.composition, mapping) : null, saved: true, key: hit.key, definition: hit, mapping: mapping };
    }
    return null;
  }

  function mappingSection(st, object, chosen, container) {
    var section = el('section', { class: 'alloc-block', 'aria-label': 'Column mapping' });
    section.appendChild(el('p', { class: 'alloc-issue-head' }, 'This saved tool names columns this roster does not have. Choose the column for each role.'));
    engine.roles.forEach(function (role) {
      var wrap = CanvasInteractions.select('Column for ' + role, selectOptions(object.fields, 'Choose a column'), chosen.mapping[role] || '', function (value) {
        var next = Object.assign({}, chosen.mapping);
        next[role] = value;
        st.mappings[chosen.key] = next;
        st.scenario = null; st.scenarioKey = '';
        repaint(st);
      });
      wrap.setAttribute('data-focus', 'map-' + role);
      section.appendChild(wrap);
    });
    container.appendChild(section);
  }

  function scenarioSection(ctx, st, object, mod, chosen, container) {
    var analysis;
    try {
      analysis = mod.analyzeRoster(chosen.composition, object.fields, object.rows);
    } catch (error) {
      if (!(error instanceof mod.AllocationError)) throw error;
      container.appendChild(el('p', { class: 'alloc-error', role: 'alert' }, error.message));
      return;
    }
    var composition = chosen.composition;
    var head = el('section', { class: 'alloc-block', 'aria-label': 'Tool bindings' });
    head.appendChild(el('h4', {}, '3. ' + composition.name));
    var defs = el('dl', { class: 'alloc-bindings' });
    [
      ['Unit', composition.roles.item],
      ['Owner', composition.roles.rep],
      ['Load', composition.roles.load],
      ['Quota', composition.roles.quota],
      ['Unit type', composition.unit],
      ['Authority', 'moves change the owner column only']
    ].forEach(function (pair) {
      defs.appendChild(el('dt', {}, pair[0]));
      defs.appendChild(el('dd', {}, pair[1]));
    });
    head.appendChild(defs);
    if (composition.rationale) head.appendChild(el('p', { class: 'alloc-hint' }, composition.rationale));
    container.appendChild(head);

    if (analysis.status !== 'ok') {
      var stop = el('section', { class: 'alloc-block alloc-stop', 'aria-label': 'Why the tool is not running' });
      stop.appendChild(el('p', { class: 'alloc-issue-head' }, analysis.status === 'incompatible'
        ? 'This tool does not fit this roster.'
        : 'Balancing is blocked until these values are filled in.'));
      issueList(stop, '', analysis.issues, analysis.issueCount);
      container.appendChild(stop);
      return;
    }

    var key = chosen.key + '|' + composition.unit + '|' + composition.roles.item + composition.roles.rep + composition.roles.load + composition.roles.quota;
    if (st.scenarioKey !== key || !st.scenario) {
      var scenario = mod.createScenario(analysis.roster);
      if (!chosen.saved && st.demo.moved && composition.roles.rep === st.demo.rep && composition.roles.item === st.demo.item) {
        scenario = mod.moveItem(scenario, st.demo.rowIndex, st.demo.to);
      }
      st.scenario = scenario;
      st.scenarioKey = key;
      st.from = ''; st.unit = ''; st.to = '';
    }
    var s = st.scenario;
    var reps = mod.repTotals(s);
    var totals = mod.currentTotals(s);
    var ok = mod.conserved(s);
    var summary = el('p', { class: 'alloc-summary', role: 'status', 'aria-live': 'polite' },
      'Total quota ' + formatAmount(totals.quota, composition.unit) + ' · total load ' + formatAmount(totals.load, composition.unit) +
      (ok ? ' · unchanged by moves' : ' · CONSERVATION CHECK FAILED'));
    container.appendChild(summary);

    if (!st.from || !reps.some(function (rep) { return rep.name === st.from; })) st.from = reps[0].name;
    var fromRep = st.from;
    var section = el('section', { class: 'alloc-block', 'aria-label': 'Move a unit' });

    var meters = el('div', { class: 'alloc-meters' });
    var maxRatio = 1.5;
    reps.forEach(function (rep) { if (rep.ratio !== null && rep.ratio > maxRatio) maxRatio = rep.ratio; });
    reps.forEach(function (rep) {
      var row = el('div', { class: 'alloc-meter-row' });
      var name = el('span', { class: 'alloc-meter-name', id: 'alloc-m-' + ID + '-' + reps.indexOf(rep) }, rep.name);
      row.appendChild(name);
      if (rep.ratio === null) {
        row.appendChild(el('span', { class: 'alloc-meter-text' }, 'no quota assigned (load ' + formatAmount(rep.load, composition.unit) + ')'));
      } else {
        var meter = el('ui-meter', { min: '0', max: String(maxRatio), value: String(rep.ratio), 'aria-labelledby': 'alloc-m-' + ID + '-' + reps.indexOf(rep), class: 'alloc-meter alloc-' + rep.state });
        var track = el('ui-meter-track');
        track.appendChild(el('ui-meter-indicator'));
        meter.appendChild(track);
        row.appendChild(meter);
        row.appendChild(el('span', { class: 'alloc-meter-text' }, formatAmount(rep.load, composition.unit) + ' of ' + formatAmount(rep.quota, composition.unit) + ' · ' + Math.round(rep.ratio * 100) + '% (company ' + Math.round(rep.target * 100) + '%)'));
      }
      meters.appendChild(row);
    });
    section.appendChild(meters);

    var listRow = el('div', { class: 'alloc-listboxes' });
    var fromBox = el('label', { class: 'alloc-field' }, 'From owner');
    var fromSelect = el('select', { size: String(Math.min(reps.length, 6)), 'data-focus': 'from', 'aria-label': 'From owner' });
    reps.forEach(function (rep) {
      var option = el('option', { value: rep.name }, rep.name + (rep.ratio === null ? ' — no quota' : ' — ' + Math.round(rep.ratio * 100) + '%'));
      if (rep.name === fromRep) option.setAttribute('selected', 'selected');
      fromSelect.appendChild(option);
    });
    fromSelect.addEventListener('change', function () { st.from = fromSelect.value; st.unit = ''; repaint(st); });
    fromBox.appendChild(fromSelect);
    listRow.appendChild(fromBox);

    var unitOptions = [{ value: '', label: 'Choose a unit' }];
    s.roster.items.forEach(function (item, index) {
      if (s.owners[index] === fromRep) unitOptions.push({ value: String(index), label: item.label + ' · quota ' + formatAmount(item.quota, composition.unit) });
    });
    if (unitOptions.length === 1) unitOptions = [{ value: '', label: 'No units owned' }];
    var unitWrap = CanvasInteractions.select('Unit to move', unitOptions, st.unit, function (value) { st.unit = value; repaint(st); });
    unitWrap.setAttribute('data-focus', 'unit');
    listRow.appendChild(unitWrap);

    var toBox = el('label', { class: 'alloc-field' }, 'To owner');
    var toSelect = el('select', { size: String(Math.min(reps.length, 6)), 'data-focus': 'to', 'aria-label': 'To owner' });
    reps.forEach(function (rep) {
      if (rep.name === fromRep) return;
      var option = el('option', { value: rep.name }, rep.name + (rep.ratio === null ? ' — no quota' : ' — ' + Math.round(rep.ratio * 100) + '%'));
      if (rep.name === st.to) option.setAttribute('selected', 'selected');
      toSelect.appendChild(option);
    });
    toSelect.addEventListener('change', function () { st.to = toSelect.value; repaint(st); });
    toBox.appendChild(toSelect);
    listRow.appendChild(toBox);
    section.appendChild(listRow);

    var controls = el('div', { class: 'alloc-controls' });
    var move = CanvasInteractions.button('Move unit', function () {
      if (st.unit === '') { st.error = 'Choose a unit to move.'; return repaint(st); }
      if (!st.to) { st.error = 'Choose an owner to move the unit to.'; return repaint(st); }
      try {
        var index = Number(st.unit);
        var label = s.roster.items[index].label;
        st.scenario = mod.moveItem(s, index, st.to);
        st.notice = 'Moved ' + label + ' from ' + fromRep + ' to ' + st.to + '. Quota total unchanged.';
        st.error = '';
        st.unit = '';
      } catch (error) {
        if (!(error instanceof mod.AllocationError)) throw error;
        st.error = error.message;
      }
      repaint(st);
    });
    move.setAttribute('data-focus', 'move');
    controls.appendChild(move);
    var undo = CanvasInteractions.button('Undo', function () { st.scenario = mod.undoMove(s); st.notice = 'Undid the last move.'; st.error = ''; repaint(st); });
    undo.setAttribute('data-focus', 'undo');
    setDisabled(undo, s.past.length === 0);
    controls.appendChild(undo);
    var redo = CanvasInteractions.button('Redo', function () { st.scenario = mod.redoMove(s); st.notice = 'Redid the move.'; st.error = ''; repaint(st); });
    redo.setAttribute('data-focus', 'redo');
    setDisabled(redo, s.future.length === 0);
    controls.appendChild(redo);
    var suggest = CanvasInteractions.button('Suggest a move', function () {
      var next = mod.suggestMove(s);
      st.error = '';
      if (!next) { st.notice = 'No single move improves the balance.'; return repaint(st); }
      st.from = next.from; st.unit = String(next.index); st.to = next.to;
      st.notice = 'Suggested: move ' + s.roster.items[next.index].label + ' from ' + next.from + ' to ' + next.to + '. Press Move unit to apply it.';
      repaint(st);
    });
    suggest.setAttribute('data-focus', 'suggest');
    controls.appendChild(suggest);
    var reset = CanvasInteractions.button('Reset scenario', function () {
      st.scenario = mod.createScenario(analysis.roster);
      st.notice = 'Back to the roster as it was.'; st.error = ''; st.unit = '';
      repaint(st);
    });
    reset.setAttribute('data-focus', 'reset');
    controls.appendChild(reset);
    section.appendChild(controls);
    container.appendChild(section);

    if (s.past.length) {
      var history = el('ol', { class: 'alloc-history', 'aria-label': 'Moves made' });
      s.past.forEach(function (move, n) {
        var label = s.roster.items[move.index].label;
        history.appendChild(el('li', {}, label + ': ' + move.from + ' → ' + move.to + (n === 0 && !chosen.saved && st.demo.moved ? ' (demonstrated)' : '')));
      });
      container.appendChild(history);
    }

    if (!chosen.saved) {
      var save = CanvasInteractions.button('Save for next roster', function () { saveDefinition(ctx, st, composition); });
      save.setAttribute('data-focus', 'save');
      container.appendChild(save);
    }
  }

  function saveDefinition(ctx, st, composition) {
    var mod = engine;
    var record = ctx.record;
    var slot = isPlain(record.interactions) && isPlain(record.interactions[ID]) ? record.interactions[ID] : { definitions: [] };
    var existing = mod.sanitizeDefinitions(slot.definitions);
    if (existing.length >= mod.limits.definitions) {
      st.error = 'This result already keeps ' + mod.limits.definitions + ' saved tools. Remove one before saving another.';
      return repaint(st);
    }
    var definition = mod.makeDefinition(composition, {
      id: 'tool_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
      createdAt: new Date().toISOString()
    });
    record.interactions = isPlain(record.interactions) ? record.interactions : {};
    record.interactions[ID] = { definitions: existing.concat([definition]) };
    if (typeof ctx.persist === 'function') ctx.persist();
    st.selected = 'saved:' + record.id + ':' + definition.id;
    st.proposal = null;
    st.error = '';
    st.notice = 'Saved “' + definition.name + '”. Open it on any roster with these columns.';
    repaint(st);
  }

  /* ---------- panel ---------- */

  function draw(ctx, container) {
    var st = stateFor(ctx);
    st.container = container;
    container.textContent = '';
    container.className = 'alloc-tool';
    if (!engine) {
      container.textContent = 'Loading the balance engine…';
      loadEngine().then(function () { draw(st.ctx, container); }, function (error) {
        container.textContent = 'The balance engine failed to load: ' + error.message;
      });
      return;
    }
    var object = objectOf(ctx);
    if (!object) return;
    var defs = savedDefinitions(ctx);
    if (st.selected && st.selected !== 'proposal' && !defs.some(function (item) { return item.key === st.selected; })) st.selected = '';
    if (st.selected === 'proposal' && !st.proposal) st.selected = '';

    var options = [{ value: '', label: 'New tool from a demonstrated move' }];
    if (st.proposal) options.push({ value: 'proposal', label: 'Proposed: ' + st.proposal.composition.name });
    defs.forEach(function (item) {
      options.push({ value: item.key, label: 'Saved: ' + item.definition.name + ' (from ' + item.source + ')' });
    });
    var chooser = CanvasInteractions.select('Tool', options, st.selected, function (value) {
      st.selected = value; st.scenario = null; st.scenarioKey = ''; st.error = ''; st.notice = '';
      repaint(st);
    });
    chooser.setAttribute('data-focus', 'tool');
    container.appendChild(chooser);

    if (st.selected === '') {
      demonstrationSection(ctx, st, object, container);
      composerSection(st, container);
    } else {
      var chosen = chooseComposition(st, object, defs);
      if (chosen && chosen.composition) {
        scenarioSection(ctx, st, object, engine, chosen, container);
      } else if (chosen && chosen.definition) {
        mappingSection(st, object, chosen, container);
      }
      if (chosen && chosen.saved) {
        var use = CanvasInteractions.button('Start a new tool instead', function () { st.selected = ''; st.scenario = null; st.scenarioKey = ''; repaint(st); });
        use.setAttribute('data-focus', 'new');
        container.appendChild(use);
      }
    }
    if (st.error) container.appendChild(el('p', { class: 'alloc-error', role: 'alert' }, st.error));
    if (st.notice) container.appendChild(el('p', { class: 'alloc-notice', role: 'status' }, st.notice));
    if (st.proposal && st.proposal.check && st.proposal.check.status !== 'ok' && st.selected === 'proposal') {
      container.appendChild(el('p', { class: 'alloc-hint' }, 'The proposal does not run on this roster yet; see the reasons above.'));
    }
  }

  function available(ctx) {
    var object = objectOf(ctx);
    return !!object && object.fields.length >= 4 && object.rows.length >= 2;
  }

  // Host hook: a typed request is taken only when it is this tool, a move has been
  // demonstrated on the open object, and the object has the columns and rows a balance
  // needs. Every other text returns false so ordinary routing continues untouched.
  function handlePrompt(ctx, text) {
    var object = objectOf(ctx);
    if (!object || object.fields.length < 4 || object.rows.length < 2) return false;
    var prompt = String(text || '').trim();
    if (!INTENT.test(prompt) || !/\bbalance\b/i.test(prompt) || !/\bquota\b/i.test(prompt)) return false;
    var st = stateFor(ctx);
    if (!st.demo.moved) return false;
    st.request = prompt.slice(0, MAX_REQUEST);
    st.selected = '';
    loadEngine().then(function () { startBuild(st); });
    return true;
  }

  var feature = {
    id: ID,
    title: TITLE,
    available: available,
    render: function (ctx, container) { draw(ctx, container); },
    handlePrompt: handlePrompt
  };

  if (!window.CanvasInteractions || typeof window.CanvasInteractions.register !== 'function') {
    throw new Error('allocation-tool.js needs canvas-actions.js loaded before it.');
  }
  window.CanvasInteractions.register(feature);
  window.AllocationTool = { feature: feature };
}());
