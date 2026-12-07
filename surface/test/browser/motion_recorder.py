"""The motion recorder every browser check shares (ADR 0008).

A poll of `document.getAnimations()` can miss an animation that starts and ends between two
samples, and it cannot tell a CSS `@keyframes` animation from a script's. This recorder is
installed as an init script, so it runs before any page script and sees every animation the page
starts:

  - `Element.prototype.animate` and the `Animation` constructor are wrapped: every Web Animations
    call (`el.animate(...)`, `new Animation(new KeyframeEffect(...)).play()`) is recorded with its
    keyframe properties, duration, delay and iteration count;
  - `transitionrun` and `animationstart` are listened to on the document in the capture phase:
    every CSS transition is recorded with its property, and every CSS animation (which ADR 0008
    forbids outright) is recorded with its name.

At the end of a run `read(page)` also takes `document.getAnimations()` and adds every animation the
page still holds that the events and wrappers did not record (a CSS animation still in its delay,
one built another way), by identity.

A check installs it on the browser context, reads the log with `read(page)` at the end of a run,
and asserts ADR 0008 on every record with `violations(records, reduced)`: in every run, no CSS
keyframes animation and nothing repeats; under reduced motion also only opacity or colour, for 150
ms or less (delay included). Nothing here changes what the page does.
"""
from __future__ import annotations

# Under reduced motion, only these properties may animate (ADR 0008: opacity or colour).
ALLOWED_PROPS = {'opacity', 'backgroundColor', 'color', 'borderColor', 'outlineColor', 'fill'}
ALLOWED_TRANSITIONS = {'opacity', 'background-color', 'color', 'border-color', 'outline-color', 'fill'}
LIMIT_MS = 150.5

INIT_SCRIPT = r"""
(() => {
  if (window.__motionLog) return;
  const log = [];
  Object.defineProperty(window, '__motionLog', {value: log, enumerable: false});
  const skip = new Set(['offset', 'computedOffset', 'composite', 'easing']);
  const describe = (el) => {
    if (!el || !el.tagName) return '';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
  };
  const iterationsOf = (n) => (Number.isFinite(n) ? n : String(n));
  const timingOf = (animation) => {
    try {
      const timing = animation.effect.getTiming();
      return {
        duration: typeof timing.duration === 'number' ? timing.duration : null,
        delay: timing.delay + (timing.endDelay || 0),
        iterations: iterationsOf(timing.iterations),
      };
    } catch (e) { return {duration: null, delay: 0, iterations: 1}; }
  };
  // Animation objects already in the log, so one animation is one record however it was seen.
  const seen = new WeakSet();
  const propsOf = (animation) => {
    try {
      return [...new Set(animation.effect.getKeyframes().flatMap((k) => Object.keys(k).filter((x) => !skip.has(x))))];
    } catch (e) { return null; }
  };
  const noteWaapi = (animation, target) => {
    seen.add(animation);
    log.push({kind: 'waapi', props: propsOf(animation), target: describe(target), ...timingOf(animation)});
  };
  const original = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    const animation = original.call(this, keyframes, options);
    noteWaapi(animation, this);
    return animation;
  };
  const NativeAnimation = window.Animation;
  const WrappedAnimation = new Proxy(NativeAnimation, {
    construct(target, args, newTarget) {
      const animation = Reflect.construct(target, args, newTarget === WrappedAnimation ? target : newTarget);
      // An animation built without an effect has nothing to record yet; the end-of-run read takes it if it gets one.
      if (animation.effect) noteWaapi(animation, animation.effect.target);
      return animation;
    },
  });
  window.Animation = WrappedAnimation;
  // A CSS transition or animation whose Animation object the event could not be matched to.
  const unmatched = new Set();
  const listSeconds = (value) => value.split(',').map((part) => {
    const text = part.trim();
    return text.endsWith('ms') ? parseFloat(text) : parseFloat(text) * 1000;
  });
  document.addEventListener('transitionrun', (event) => {
    const el = event.target;
    let animation = null;
    try {
      animation = (el.getAnimations ? el.getAnimations() : []).find((a) => a.constructor.name === 'CSSTransition' && a.transitionProperty === event.propertyName) || null;
    } catch (e) { animation = null; }
    if (animation) seen.add(animation); else unmatched.add('transition|' + describe(el) + '|' + event.propertyName);
    let timing = animation ? timingOf(animation) : null;
    if (!timing || timing.duration === null) {
      // A pseudo-element's transition has no animation on its element: read it from the style.
      try {
        const style = getComputedStyle(el, event.pseudoElement || null);
        const names = style.transitionProperty.split(',').map((x) => x.trim());
        const durations = listSeconds(style.transitionDuration);
        const delays = listSeconds(style.transitionDelay);
        let at = names.indexOf(event.propertyName);
        if (at < 0) at = names.indexOf('all');
        timing = at < 0 ? null : {duration: durations[at % durations.length], delay: delays[at % delays.length], iterations: 1};
      } catch (e) { timing = null; }
    }
    log.push({kind: 'transition', prop: event.propertyName, target: describe(el), ...(timing || {duration: null, delay: 0, iterations: 1})});
  }, true);
  document.addEventListener('animationstart', (event) => {
    const el = event.target;
    let animation = null;
    try {
      animation = (el.getAnimations ? el.getAnimations() : []).find((a) => a.constructor.name === 'CSSAnimation' && a.animationName === event.animationName) || null;
    } catch (e) { animation = null; }
    if (animation) seen.add(animation); else unmatched.add('css-animation|' + describe(el) + '|' + event.animationName);
    log.push({kind: 'css-animation', name: event.animationName, target: describe(el), ...(animation ? timingOf(animation) : {duration: null, delay: 0, iterations: 1})});
  }, true);
  // The log plus every animation the page still holds that nothing above recorded.
  Object.defineProperty(window, '__motionSnapshot', {value: () => {
    for (const animation of document.getAnimations()) {
      if (seen.has(animation)) continue;
      seen.add(animation);
      const kind = animation.constructor.name;
      const el = animation.effect && animation.effect.target;
      if (kind === 'CSSTransition') {
        if (unmatched.has('transition|' + describe(el) + '|' + animation.transitionProperty)) continue;
        log.push({kind: 'transition', prop: animation.transitionProperty, target: describe(el), ...timingOf(animation)});
      } else if (kind === 'CSSAnimation') {
        if (unmatched.has('css-animation|' + describe(el) + '|' + animation.animationName)) continue;
        log.push({kind: 'css-animation', name: animation.animationName, target: describe(el), ...timingOf(animation)});
      } else {
        log.push({kind: 'waapi', props: propsOf(animation), target: describe(el), ...timingOf(animation)});
      }
    }
    return [...log];
  }});
})();
"""


def install(context) -> None:
    """Install the recorder on a browser context, before any page of it navigates."""
    context.add_init_script(INIT_SCRIPT)


def read(page) -> list[dict]:
    """Every animation the page has started so far, in start order."""
    return page.evaluate('() => (window.__motionSnapshot ? window.__motionSnapshot() : null)') or []


def read_checked(page) -> list[dict]:
    """The log, or an error when the recorder was never installed on this page (a check that
    forgot to install it would otherwise report no animations and pass)."""
    log = page.evaluate('() => (window.__motionSnapshot ? window.__motionSnapshot() : null)')
    if log is None:
        raise RuntimeError('the motion recorder is not installed on this page')
    return log


def violation_of(item: dict, reduced: bool = True) -> str | None:
    """Why one recorded animation breaks ADR 0008, or None. ADR 0008 bans @keyframes animations
    and repeating animations in every run; only under reduced motion are the property (opacity or
    colour) and the 150 ms limit also held."""
    if item['kind'] == 'css-animation':
        return 'a CSS @keyframes animation (' + str(item.get('name')) + '); ADR 0008 allows none'
    if item['kind'] not in ('transition', 'waapi'):
        return 'an animation of unknown kind ' + str(item.get('kind'))
    if item.get('iterations', 1) != 1:
        return 'it repeats (' + str(item.get('iterations')) + ' iterations)'
    if not reduced:
        return None
    total = item.get('duration')
    if not isinstance(total, (int, float)):
        return 'its duration cannot be read'
    total += item.get('delay') or 0
    if item['kind'] == 'transition':
        if item.get('prop') not in ALLOWED_TRANSITIONS:
            return 'a transition of ' + str(item.get('prop')) + ', not opacity or colour'
    else:
        props = item.get('props')
        if not isinstance(props, list):
            return 'its keyframes cannot be read'
        extra = sorted(set(props) - ALLOWED_PROPS)
        if extra:
            return 'it animates ' + ', '.join(extra) + ', not only opacity or colour'
    if total > LIMIT_MS:
        return 'it takes ' + str(total) + ' ms, more than 150'
    return None


def violations(records: list[dict], reduced: bool = True) -> list[dict]:
    """Every recorded animation that breaks ADR 0008, with the reason."""
    return [{**item, 'why': why} for item in records for why in [violation_of(item, reduced)] if why]


def report(records: list[dict], reduced: bool) -> dict:
    """What a check keeps of a run's animations: the totals by kind and every violation of ADR 0008
    (every run: no @keyframes, no repeats; under reduced motion also opacity or colour only, 150 ms)."""
    by_kind: dict[str, int] = {}
    for item in records:
        by_kind[item['kind']] = by_kind.get(item['kind'], 0) + 1
    return {
        'reduced': reduced,
        'total': len(records),
        'byKind': by_kind,
        'violations': violations(records, reduced),
    }


def totals(summary: dict) -> str:
    """One line over a check's summary: the recorded animations and the reduced-motion runs."""
    runs = [seen['motion'] for seen in summary.values() if isinstance(seen, dict) and 'motion' in seen]
    reduced = [run for run in runs if run['reduced']]
    return ('motion recorder: ' + str(sum(run['total'] for run in runs)) + ' animations in ' + str(len(runs)) + ' runs; '
            + str(sum(run['total'] for run in reduced)) + ' in ' + str(len(reduced)) + ' reduced-motion runs; '
            + str(sum(len(run['violations']) for run in reduced)) + ' ADR 0008 violations')
