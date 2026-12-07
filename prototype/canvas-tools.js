// Interactive controls for a WorkObject with a .toolSpec.
//
// Loaded as a module (it imports the same engine the server validates with):
//   <script type="module" src="/canvas-tools.js"></script>
//
// window.CanvasTools.render(object, {onChange}) returns an HTMLElement, or null when
// the object carries no valid tool spec. Every string reaches the page through
// textContent; no markup, script or expression from a model is ever executed.
//
// onChange is optional. After each valid edit the object's toolSpec, fields, rows,
// columns and notes are updated in place by applyToolState, then onChange(object) is
// called so the caller can persist or re-render. An invalid input is not written.
//
// Three direct-manipulation touches sit on top of the plain controls: a derived value
// rolls to its new text when it changes, a percentage result gets a thin meter, and a
// number field's label can be dragged sideways to scrub the value. All motion is one
// shot and event driven (no keyframes, timers or loops); prefers-reduced-motion drops
// the roll and the meter transition while scrubbing, which is direct manipulation,
// keeps working.

import {
  validateToolSpec,
  evaluateTool,
  applyToolState,
  defaultValues,
  formatToolNumber
} from './tool-spec.mjs';

const MAX_NOTE = 500;
const ROLL_MS = 280;
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const SCRUB_REACH = 3;
const SCRUB_PX_PER_STEP = 6;

// Value a horizontal drag of dx pixels asks for: start plus whole steps, rounded to
// six places so a 0.1 step lands on 0.3 rather than 0.30000000000000004. A missing
// min/max leaves that side unbounded. Used by the label scrub handle below.
export function scrubValue({start, dx, step, min, max}) {
  const origin = Number.isFinite(Number(start)) ? Number(start) : 0;
  const size = Number(step) > 0 ? Number(step) : 1;
  // Half a step rounds away from zero in both directions (Math.round alone takes -0.5 to 0).
  const steps = Number(dx) / SCRUB_PX_PER_STEP;
  const offset = Math.sign(steps) * Math.round(Math.abs(steps)) * size;
  let next = origin + (Number.isFinite(offset) ? offset : 0);
  if (Number.isFinite(min) && next < min) next = min;
  if (Number.isFinite(max) && next > max) next = max;
  return Number(next.toFixed(6));
}

// Fraction of a full bar for a formatted result, or null when the text is not a
// percentage. A number that does not parse reads as an empty bar, never a full one.
export function meterFraction(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim();
  if (!raw.endsWith('%')) return null;
  const number = Number.parseFloat(raw);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number / 100));
}

function el(name, props, text) {
  const node = document.createElement(name);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'text') node.textContent = String(value);
      else if (key === 'class') node.className = String(value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
  }
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function inputId(spec, id) {
  return 'tool-' + spec.kind + '-' + id;
}

export function render(object, options) {
  options = options || {};
  if (typeof document === 'undefined') return null;
  if (!object || typeof object !== 'object' || !object.toolSpec) return null;
  let spec;
  try {
    spec = validateToolSpec(object.toolSpec);
  } catch {
    return null;
  }
  const onChange = typeof options.onChange === 'function' ? options.onChange : null;
  return build(object, spec, onChange);
}

function build(object, spec, onChange) {
  const root = el('section', {class: 'canvas-tool', 'data-tool-kind': spec.kind, 'aria-label': object.title || 'Interactive tool'});
  const state = {
    values: {...defaultValues(spec), ...(spec.values || {})},
    checked: {...(spec.checked || {})},
    notes: {...(spec.notes || {})},
    invalid: new Set()
  };
  const derivedNodes = new Map();
  const errorNodes = new Map();
  const controlNodes = new Map();
  let statusNode = null;
  // True while a label drag is driving the value: the text is changing on every few
  // pixels, so rolling it would be noise.
  let scrubbing = false;

  const head = el('div', {class: 'canvas-tool-head'});
  head.append(el('p', {class: 'canvas-tool-kicker'}, spec.kind === 'checklist' ? 'Editable checklist' : 'Interactive calculator'));
  if (spec.purpose) head.append(el('p', {class: 'canvas-tool-purpose'}, spec.purpose));
  root.append(head);

  const displayValues = () => {
    const copy = {...state.values};
    for (const id of state.invalid) copy[id] = null;
    return copy;
  };

  const reducedMotion = () => typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // A formatted value as a number, for deciding which way the text should move. Text
  // with no digits in it counts as zero, so an emptied result still animates sanely.
  const numericText = (text) => {
    const value = Number.parseFloat(String(text).replace(/[^0-9.eE+-]/g, ''));
    return Number.isFinite(value) ? value : 0;
  };

  // The previous text leaves as an aria-hidden ghost while the live span arrives from
  // the other side: an increase travels up, a decrease down. One ghost per result.
  const rollValue = (entry, previous, next) => {
    const holder = entry.value;
    if (!holder.isConnected) return;
    const stale = holder.querySelector('.canvas-tool-roll-ghost');
    if (stale) stale.remove();
    const rise = numericText(next) >= numericText(previous) ? 1 : -1;
    const ghost = el('span', {class: 'canvas-tool-roll-ghost', 'aria-hidden': 'true'}, previous);
    holder.append(ghost);
    const timing = {duration: ROLL_MS, easing: EASE_OUT};
    const leaving = ghost.animate([
      {transform: 'translateY(0)', opacity: 1},
      {transform: 'translateY(' + (-rise * 100) + '%)', opacity: 0}
    ], timing);
    const drop = () => ghost.remove();
    leaving.onfinish = drop;
    leaving.oncancel = drop;
    entry.node.animate([
      {transform: 'translateY(' + (rise * 100) + '%)', opacity: 0},
      {transform: 'translateY(0)', opacity: 1}
    ], timing);
  };

  const syncMeter = (entry, text) => {
    const fraction = meterFraction(text);
    if (fraction === null) {
      if (entry.meter) entry.meter.remove();
      entry.meter = null;
      entry.bar = null;
      return;
    }
    if (!entry.meter) {
      const meter = el('dd', {class: 'canvas-tool-meter', 'aria-hidden': 'true'});
      const bar = el('i');
      meter.append(bar);
      entry.value.after(meter);
      entry.meter = meter;
      entry.bar = bar;
    }
    entry.bar.style.transform = 'scaleX(' + fraction + ')';
  };

  const setDerivedText = (entry, text) => {
    const previous = entry.node.textContent;
    if (previous !== text) {
      entry.node.textContent = text;
      if (previous !== '' && !scrubbing) {
        // Reduced motion keeps the change visible without movement: a short fade only.
        if (!reducedMotion()) rollValue(entry, previous, text);
        else if (entry.node.isConnected) entry.node.animate([{opacity: 0.4}, {opacity: 1}], {duration: 150});
      }
    }
    syncMeter(entry, text);
  };

  // A number field's label is a horizontal scrub handle. The input keeps its keyboard
  // behaviour untouched; this only adds a pointer gesture on the label.
  const scrubbable = (labelNode, control, field) => {
    labelNode.classList.add('canvas-tool-scrub');
    labelNode.title = 'Drag sideways to adjust';
    let pointerId = null;
    let x0 = 0;
    let start = 0;
    let dragging = false;
    let scrubbed = false;
    const release = () => {
      if (pointerId !== null
        && typeof labelNode.hasPointerCapture === 'function'
        && labelNode.hasPointerCapture(pointerId)) {
        labelNode.releasePointerCapture(pointerId);
      }
      pointerId = null;
    };
    labelNode.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || control.disabled) return;
      pointerId = event.pointerId;
      x0 = event.clientX;
      start = Number(control.value);
      dragging = false;
      scrubbed = false;
      if (typeof labelNode.setPointerCapture === 'function') labelNode.setPointerCapture(pointerId);
    });
    labelNode.addEventListener('pointermove', (event) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      if (typeof labelNode.hasPointerCapture === 'function'
        && !labelNode.hasPointerCapture(pointerId)) return;
      const dx = event.clientX - x0;
      if (!dragging) {
        if (Math.abs(dx) < SCRUB_REACH) return;
        dragging = true;
        scrubbing = true;
        field.classList.add('is-scrubbing');
      }
      const step = Number(control.step) > 0 ? Number(control.step) : 1;
      const min = control.min === '' ? undefined : Number(control.min);
      const max = control.max === '' ? undefined : Number(control.max);
      const next = String(scrubValue({start, dx, step, min, max}));
      if (next === control.value) return;
      control.value = next;
      control.dispatchEvent(new Event('input', {bubbles: true}));
    });
    const finish = (event) => {
      if (pointerId === null || event.pointerId !== pointerId) return;
      release();
      if (!dragging) return;
      dragging = false;
      scrubbing = false;
      field.classList.remove('is-scrubbing');
      scrubbed = true;
      control.dispatchEvent(new Event('change', {bubbles: true}));
    };
    labelNode.addEventListener('pointerup', finish);
    labelNode.addEventListener('pointercancel', finish);
    // A drag is not a click on the label: keep focus where it was instead of pulling
    // it into the field at the end of the gesture.
    labelNode.addEventListener('click', (event) => {
      if (!scrubbed) return;
      event.preventDefault();
      scrubbed = false;
    });
  };

  const summaryNode = el('p', {class: 'canvas-tool-summary', role: 'status', 'aria-live': 'polite'});
  const refresh = () => {
    const result = evaluateTool(spec, displayValues());
    for (const [id, entry] of derivedNodes) {
      const item = result.derived.find((candidate) => candidate.id === id);
      setDerivedText(entry, formatToolNumber(item.value, item.unit, item.decimals));
    }
    if (spec.kind === 'checklist') {
      const done = spec.items.filter((item) => state.checked[item.id] === true).length;
      summaryNode.textContent = done + ' of ' + spec.items.length + ' complete';
    } else {
      summaryNode.textContent = result.derived
        .filter((item) => spec.derived.find((candidate) => candidate.id === item.id)?.show)
        .map((item) => item.label + ': ' + formatToolNumber(item.value, item.unit, item.decimals))
        .join(' · ');
    }
  };

  const persist = () => {
    if (statusNode) statusNode.textContent = '';
    try {
      const next = {...spec, values: state.values};
      if (spec.kind === 'checklist') {
        next.checked = state.checked;
        next.notes = state.notes;
      }
      applyToolState(object, next);
      if (onChange) onChange(object);
    } catch (error) {
      if (statusNode) statusNode.textContent = 'This change could not be recorded: ' + (error && error.message ? error.message : 'invalid value');
    }
  };

  if (spec.kind === 'calculator') {
    const form = el('form', {class: 'canvas-tool-form'});
    form.addEventListener('submit', (event) => event.preventDefault());
    for (const input of spec.inputs) {
      const id = inputId(spec, input.id);
      const field = el('div', {class: 'canvas-tool-field', 'data-input': input.id});
      const labelNode = el('label', {for: id, class: 'canvas-tool-label', text: input.label});
      field.append(labelNode);
      let control;
      let output = null;
      if (input.type === 'select') {
        control = el('select', {id, class: 'canvas-tool-control'});
        for (const option of input.options) control.append(el('option', {value: option.value, text: option.label}));
        control.value = state.values[input.id];
      } else if (input.type === 'toggle') {
        control = el('input', {id, type: 'checkbox', class: 'canvas-tool-toggle'});
        control.checked = state.values[input.id] === true;
      } else if (input.type === 'text') {
        control = el('input', {id, type: 'text', class: 'canvas-tool-control', maxlength: '200', value: state.values[input.id] || ''});
      } else if (input.type === 'range') {
        const wrap = el('div', {class: 'canvas-tool-range'});
        control = el('input', {
          id, type: 'range', class: 'canvas-tool-control',
          min: String(input.min), max: String(input.max), step: String(input.step ?? 'any'),
          value: String(state.values[input.id])
        });
        output = el('output', {for: id, class: 'canvas-tool-range-value'});
        output.textContent = formatToolNumber(state.values[input.id], input.unit, 2);
        wrap.append(control, output);
        field.append(wrap);
      } else {
        control = el('input', {
          id, type: 'number', class: 'canvas-tool-control', inputmode: 'decimal',
          min: input.min === undefined ? null : String(input.min),
          max: input.max === undefined ? null : String(input.max),
          step: input.step === undefined ? 'any' : String(input.step),
          value: String(state.values[input.id])
        });
      }
      if (!output) field.append(control);
      // A range already shows its value and unit in the output beside the slider.
      if (input.unit && input.type !== 'range') field.append(el('span', {class: 'canvas-tool-unit', 'aria-hidden': 'true'}, input.unit));
      const error = el('p', {class: 'canvas-tool-error', role: 'status'});
      errorNodes.set(input.id, error);
      controlNodes.set(input.id, control);
      field.append(error);

      const read = () => {
        if (input.type === 'text') return control.value;
        if (input.type === 'toggle') return control.checked;
        if (input.type === 'select') return control.value;
        const raw = control.value.trim();
        if (!raw) return null;
        const number = Number(raw);
        if (!Number.isFinite(number)) return null;
        if (input.min !== undefined && number < input.min) return null;
        if (input.max !== undefined && number > input.max) return null;
        return number;
      };
      const onEdit = () => {
        const value = read();
        if (value === null) {
          state.invalid.add(input.id);
          control.setAttribute('aria-invalid', 'true');
          error.textContent = input.type === 'number' || input.type === 'range'
            ? (input.min !== undefined || input.max !== undefined
              ? 'Enter a number' + (input.min !== undefined ? ' from ' + input.min : '') + (input.max !== undefined ? ' to ' + input.max : '') + '.'
              : 'Enter a number.')
            : 'Choose a value.';
          refresh();
          return;
        }
        state.invalid.delete(input.id);
        control.removeAttribute('aria-invalid');
        error.textContent = '';
        state.values[input.id] = value;
        if (output) output.textContent = formatToolNumber(value, input.unit, 2);
        refresh();
        persist();
      };
      control.addEventListener('input', onEdit);
      control.addEventListener('change', onEdit);
      if (control.type === 'number') scrubbable(labelNode, control, field);
      form.append(field);
    }
    root.append(form);

    if (spec.derived.some((item) => item.show)) {
      const results = el('dl', {class: 'canvas-tool-results'});
      for (const item of spec.derived.filter((candidate) => candidate.show)) {
        const row = el('div', {class: 'canvas-tool-result', 'data-derived': item.id});
        row.append(el('dt', {text: item.label}));
        const value = el('dd', {class: 'canvas-tool-value'});
        const node = el('span');
        value.append(node);
        derivedNodes.set(item.id, {node, value, meter: null, bar: null});
        row.append(value);
        row.append(el('dd', {class: 'canvas-tool-formula', text: item.formula}));
        results.append(row);
      }
      root.append(results);
    }

    const reset = el('button', {type: 'button', class: 'canvas-tool-reset'}, 'Reset values');
    reset.addEventListener('click', () => {
      state.values = defaultValues(spec);
      state.invalid.clear();
      for (const input of spec.inputs) {
        const control = controlNodes.get(input.id);
        if (!control) continue;
        if (input.type === 'toggle') control.checked = state.values[input.id] === true;
        else control.value = String(state.values[input.id]);
        control.removeAttribute('aria-invalid');
        const error = errorNodes.get(input.id);
        if (error) error.textContent = '';
      }
      refresh();
      persist();
    });
    // Same wrapper the page uses for buttons the bundled SDK bridge can list and press.
    const wrapped = el('ui-button');
    wrapped.append(reset);
    root.append(wrapped);
  } else {
    const list = el('ul', {class: 'canvas-tool-checklist'});
    for (const item of spec.items) {
      const id = inputId(spec, item.id);
      const row = el('li', {class: 'canvas-tool-item', 'data-item': item.id});
      const line = el('div', {class: 'canvas-tool-item-line'});
      const toggle = el('input', {id, type: 'checkbox', class: 'canvas-tool-toggle'});
      toggle.checked = state.checked[item.id] === true;
      const label = el('label', {for: id, text: item.label});
      line.append(toggle, label);
      row.append(line);
      if (item.detail) row.append(el('p', {class: 'canvas-tool-detail', text: item.detail}));
      const noteId = id + '-note';
      row.append(el('label', {for: noteId, class: 'canvas-tool-note-label sr-only', text: 'Note for ' + item.label}));
      const note = el('input', {id: noteId, type: 'text', class: 'canvas-tool-note', maxlength: String(MAX_NOTE), placeholder: 'Add a note', value: state.notes[item.id] || ''});
      row.append(note);
      toggle.addEventListener('change', () => {
        state.checked[item.id] = toggle.checked;
        refresh();
        persist();
      });
      note.addEventListener('input', () => {
        state.notes[item.id] = note.value;
        persist();
      });
      list.append(row);
    }
    root.append(list);
  }

  root.append(summaryNode);
  statusNode = el('p', {class: 'canvas-tool-status', role: 'status'});
  root.append(statusNode);
  refresh();
  return root;
}

if (typeof window !== 'undefined') {
  window.CanvasTools = {render, validateSpec: validateToolSpec};
}
