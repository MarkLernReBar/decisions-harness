// Motion on the canvas follows ADR 0008: one-shot, started by an operation or by a
// person, with the DOM changed first. WAAPI and CSS transitions only — no keyframes, no
// loops, no timers. Under reduced motion nothing moves: an opacity change of 150 ms or
// less, or nothing.
const reducedQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

export const reducedMotion = (): boolean => reducedQuery?.matches ?? false;

// While the page shows an earlier step of the run (rewind, ADR 0019), and in the one frame that
// returns to now, the canvas root carries `data-still`: regions appear and leave as the step
// says, with no entrance, stamp or roll. The attribute is set in the same commit that draws the
// step, before any layout effect runs.
export const still = (node: Element): boolean => node.closest('[data-still]') !== null;

export const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
export const EASE_MOVE = 'cubic-bezier(0.77, 0, 0.175, 1)';

// A region, block or line enters with a rise and fade. Under reduced motion it simply
// appears, like every other change.
export const enter = (node: Element, dy = 8, duration = 260): void => {
  if (still(node)) return;
  if (reducedMotion() || typeof node.animate !== 'function') return;
  node.animate(
    [{opacity: 0, transform: `translateY(${dy}px)`}, {opacity: 1, transform: 'none'}],
    {duration, easing: EASE_OUT},
  );
};

// An outcome label is stamped into its row.
export const stamp = (node: Element): void => {
  if (still(node)) return;
  if (reducedMotion() || typeof node.animate !== 'function') return;
  node.animate(
    [{opacity: 0, transform: 'scale(0.96)'}, {opacity: 1, transform: 'none'}],
    {duration: 160, easing: EASE_OUT},
  );
};

// A count rolls to its new number. Reduced motion: the number simply changes.
export const roll = (node: Element): void => {
  if (still(node)) return;
  if (reducedMotion() || typeof node.animate !== 'function') return;
  node.animate(
    [{opacity: 0, transform: 'translateY(35%)'}, {opacity: 1, transform: 'none'}],
    {duration: 180, easing: EASE_OUT},
  );
};

// A line or badge fades in. Under reduced motion the fade keeps its opacity-only shape,
// capped at 150 ms.
export const fadeIn = (node: Element, duration = 200): void => {
  if (still(node)) return;
  if (typeof node.animate !== 'function') return;
  if (reducedMotion()) {
    node.animate([{opacity: 0}, {opacity: 1}], {duration: 150, easing: 'ease'});
    return;
  }
  node.animate([{opacity: 0}, {opacity: 1}], {duration, easing: EASE_OUT});
};

// A name is carried from its ledger row to its place in a later region (FLIP): the name
// is already in its new place; the animation only covers the distance.
export const carry = (node: Element, fromRect: DOMRect | undefined): void => {
  if (still(node)) return;
  if (reducedMotion() || !fromRect || typeof node.animate !== 'function') return;
  const toRect = node.getBoundingClientRect();
  node.animate(
    [
      {opacity: 0.35, transform: `translate(${fromRect.left - toRect.left}px, ${fromRect.top - toRect.top}px)`},
      {opacity: 1, transform: 'none'},
    ],
    {duration: 560, easing: EASE_MOVE},
  );
};

// A carried part's line enters once, when its stage.carried op arrives (ADR 0015). Movement
// keeps to transform and opacity; under reduced motion it is an opacity change of 150 ms.
export const carriedIn = (node: Element): void => {
  if (still(node)) return;
  if (typeof node.animate !== 'function') return;
  if (reducedMotion()) {
    node.animate([{opacity: 0}, {opacity: 1}], {duration: 150, easing: 'ease'});
    return;
  }
  node.animate(
    [{opacity: 0, transform: 'translateY(4px)'}, {opacity: 1, transform: 'none'}],
    {duration: 220, easing: EASE_OUT},
  );
};

// Waiting rows appear with a short stagger.
export const enterStaggered = (node: Element, delayMs: number): void => {
  if (still(node)) return;
  if (reducedMotion() || typeof node.animate !== 'function') return;
  node.animate([{opacity: 0}, {opacity: 1}], {duration: 200, delay: delayMs, easing: EASE_OUT, fill: 'backwards'});
};

// An event slides in from the left in full motion; a fade under reduced motion.
export const slideIn = (node: Element): void => {
  if (still(node)) return;
  if (reducedMotion() || typeof node.animate !== 'function') return;
  node.animate(
    [{opacity: 0, transform: 'translateX(-6px)'}, {opacity: 1, transform: 'none'}],
    {duration: 220, easing: EASE_OUT},
  );
};

// The evidence inspector's drawer slides 16 px and fades in (DESIGN.md). Under reduced motion
// only its opacity changes, for 150 ms.
export const panelIn = (node: Element): void => {
  if (still(node)) return;
  if (typeof node.animate !== 'function') return;
  if (reducedMotion()) {
    node.animate([{opacity: 0}, {opacity: 1}], {duration: 150, easing: 'ease'});
    return;
  }
  node.animate(
    [{opacity: 0, transform: 'translateX(16px)'}, {opacity: 1, transform: 'none'}],
    {duration: 240, easing: EASE_OUT},
  );
};

// The phone sheet rises from the bottom edge. Under reduced motion it is an opacity change.
export const sheetIn = (node: Element): void => {
  if (still(node)) return;
  if (typeof node.animate !== 'function') return;
  if (reducedMotion()) {
    node.animate([{opacity: 0}, {opacity: 1}], {duration: 150, easing: 'ease'});
    return;
  }
  node.animate(
    [{transform: 'translateY(100%)'}, {transform: 'none'}],
    {duration: 320, easing: 'cubic-bezier(0.32, 0.72, 0, 1)'},
  );
};
