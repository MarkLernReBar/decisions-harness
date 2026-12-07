/* Requires the existing workspaceBridge; never creates a runtime or registry.
 * Bundle glue: import {elementOf} from '@ui-sdk/web/observe'; window.workspaceElementOf = elementOf;
 * Host glue: OperatorSDK.mountAgent(ctx, panel); mark ONLY transient viewing controls with allowLocal(control).
 */
(function (root) {
  'use strict';
  var controls = new WeakMap();
  function node(tag, text) {
    var el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function button(label, onclick) {
    var wrapper = node('ui-button'), native = node('button', label);
    native.type = 'button'; native.className = 'btn btn-quiet';
    native.addEventListener('click', onclick);
    wrapper.append(native);
    controls.set(wrapper, {component:'button',allowed:false});
    return wrapper;
  }
  function select(label, options, initial, onchange) {
    if (!Array.isArray(options) || options.some(function (o) { return !o || typeof o.value !== 'string' || typeof o.label !== 'string'; }) || new Set(options.map(function(o){return o.value;})).size !== options.length) throw Error('Select needs distinct string values and labels.');
    if (initial !== null && initial !== undefined && !options.some(function(o){return o.value === initial;})) throw Error('Initial selection is not an available choice.');
    // beta.23 omits empty item keys; retain the caller's empty value through an explicit key mapping.
    var emptyKey = '__operator_empty__';
    while (options.some(function(o){return o.value === emptyKey;})) emptyKey += '_';
    function sdkValue(value) { return value === '' ? emptyKey : value; }
    var wrapper = node('ui-select'), trigger = node('ui-select-trigger'), native = node('button');
    native.type = 'button'; native.className = 'btn btn-quiet';
    native.append(node('ui-select-value'));
    trigger.append(native);
    wrapper.setAttribute('placeholder', 'Choose…');
    if (initial !== null && initial !== undefined) wrapper.setAttribute('default-value', sdkValue(initial));
    var content = node('ui-select-content');
    content.style.cssText = 'background:Canvas;color:CanvasText;border:1px solid;padding:8px;max-height:260px;overflow:auto;z-index:20';
    options.forEach(function (option) {
      var item = node('ui-select-item', option.label);
      item.setAttribute('value', sdkValue(option.value));
      item.style.cssText = 'padding:6px 12px;cursor:pointer';
      content.append(item);
    });
    wrapper.append(node('ui-select-label', label), trigger, content);
    wrapper.addEventListener('valuechange', function (event) {
      // The SDK emits before committing; wait so callback reads the accepted value.
      queueMicrotask(function () { if (!event.defaultPrevented && wrapper.isConnected && onchange) onchange(wrapper.value === emptyKey ? '' : wrapper.value); });
    });
    controls.set(wrapper, {component:'select',allowed:false});
    return wrapper;
  }
  // This is a host assertion about the callback, never inferred from a button's label.
  function allowLocal(control) {
    var meta = controls.get(control);
    if (!meta) throw Error('Only OperatorSDK controls can be allowed.');
    meta.allowed = true;
    return control;
  }
  function createSurface(ctx, panel) {
    var bridge = root.workspaceBridge, resolve = root.workspaceElementOf;
    if (!bridge || typeof bridge.query !== 'function' || typeof resolve !== 'function') throw Error('The SDK bridge or element resolver is unavailable.');
    if (!ctx.record || !ctx.rev || !ctx.object) throw Error('Open a saved work object first.');
    var index = ctx.record.revisionIndex, objectBefore = JSON.stringify(ctx.object);
    var scope = {recordId:ctx.record.id,revisionId:String(index) + ':' + (ctx.rev.at || '')};
    function current() {
      if (!panel.isConnected || ctx.record.revisionIndex !== index || ctx.record.revisions[index] !== ctx.rev || JSON.stringify(ctx.object) !== objectBefore) throw Error('The open object changed. Run the command again.');
    }
    function allowed(entry) {
      if (!entry || entry.offPage || entry.confirm || !['button','select'].includes(entry.component)) return false;
      var el = resolve(entry.ref);
      if (!el || !panel.contains(el) || el.closest('[data-agent-secret],[data-agent-hidden],[data-agent-confirm],[inert]')) return false;
      for (var own = el; own && own !== panel; own = own.parentElement) {
        var meta = controls.get(own);
        if (meta) return meta.allowed && meta.component === entry.component;
      }
      return false;
    }
    async function snapshot() {
      current();
      var result = [];
      for (var entry of bridge.snapshot()) {
        if (!allowed(entry)) continue;
        var action = entry.component === 'select' ? 'setValue' : 'press';
        if (!Array.isArray(entry.actions) || !entry.actions.includes(action)) continue;
        var copy = {ref:entry.ref,component:entry.component,label:entry.label || '',actions:[action]};
        if (entry.component === 'select') {
          copy.value = entry.value;
          var found = await bridge.query({within:entry.ref});
          current();
          if (!Array.isArray(found)) throw Error(found.error || 'SDK query failed.');
          var queried = found.find(function(c){return c.ref === entry.ref;});
          if (!queried || queried.more) throw Error('The SDK has not presented every selection choice.');
          copy.items = (queried.items || []).map(function(item){return {value:item.value,label:item.label};});
        }
        result.push(copy);
      }
      current();
      return result;
    }
    return {scope:scope,snapshot:snapshot,act:async function(plan, signal) {
      current();
      var shown = await snapshot(), entry = shown.find(function(c){return c.ref === plan.ref;});
      if (!entry || !entry.actions.includes(plan.action) || (plan.action === 'setValue' && !entry.items.some(function(i){return i.value === plan.value;})) || (plan.action === 'press' && plan.value !== null)) throw Error('Action is outside the currently allowed surface.');
      signal?.throwIfAborted();
      // Use the real ref from this same SDK instance, never a label or invented ref.
      return bridge.act({steps:[{ref:plan.ref,action:plan.action,args:plan.action === 'press' ? [] : [plan.value]}]}, {signal:signal});
    }};
  }
  function mountAgent(ctx, panel) {
    var details = node('details'), summary = node('summary','Operate this surface');
    var form = node('form'), label = node('label','One local action'), input = node('input');
    input.type = 'text'; input.required = true; input.maxLength = 4000;
    label.append(input);
    var submit = node('button','Run local command'), stop = node('button','Stop');
    submit.type = 'submit'; stop.type = 'button'; stop.hidden = true;
    var status = node('p'); status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
    var controller;
    stop.addEventListener('click',function(){controller?.abort();});
    form.append(label,submit,stop,status); details.append(summary,node('p','Ask for one viewing or selection action on this object.'),form); panel.append(details);
    form.addEventListener('submit',async function(event){
      event.preventDefault(); if (submit.disabled) return;
      controller = new AbortController(); submit.disabled = true; stop.hidden = false;
      status.textContent = 'Reading current controls…';
      try {
        var surface = createSurface(ctx,panel), module = await import('/interaction-agent.mjs');
        var result = await module.runInteraction({command:input.value,scope:surface.scope,surface:surface,signal:controller.signal,
          plan:async function(request,signal){
            var response = await fetch('/api/interactions/plan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request),signal:signal});
            var body = await response.json();
            if (!response.ok) throw Error(body.error || body.message || 'Planning request failed.');
            return body;
          },
          onProgress:function(event){status.textContent = event.type === 'act' ? 'Using SDK control ' + event.step.ref + '…' : event.type === 'readback' ? 'Reading the result…' : 'Planning from current controls…';}
        });
        status.textContent = (result.status === 'applied' ? 'Applied: ' : 'Not completed: ') + result.message;
      } catch(error) { status.textContent = 'Not completed: ' + error.message; }
      finally {submit.disabled = false; stop.hidden = true;}
    });
    return details;
  }
  root.OperatorSDK = {button:button,select:select,allowLocal:allowLocal,createSurface:createSurface,mountAgent:mountAgent};
})(typeof window === 'undefined' ? globalThis : window);
