// node --test prototype/canvas-tools.test.mjs
// The two pure helpers the calculator interactions depend on, plus the static rules the
// module and its stylesheet have to keep: one-shot motion only, no timers, no markup
// injection. Rendering and pointer gestures are browser behaviour; they are not proven
// here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {scrubValue, meterFraction} from './canvas-tools.js';

const dir = fileURLToPath(new URL('.', import.meta.url));

test('scrubValue moves one step per six pixels and rounds half away from zero', () => {
  assert.equal(scrubValue({start: 0, dx: 0, step: 1}), 0);
  assert.equal(scrubValue({start: 0, dx: 6, step: 1}), 1);
  assert.equal(scrubValue({start: 0, dx: 5, step: 1}), 1);
  assert.equal(scrubValue({start: 0, dx: 2, step: 1}), 0);
  assert.equal(scrubValue({start: 0, dx: -6, step: 1}), -1);
  assert.equal(scrubValue({start: 0, dx: -5, step: 1}), -1);
  assert.equal(scrubValue({start: 0, dx: -2, step: 1}), 0);
  // Exactly half a step: the same distance moves the same amount either way (review finding).
  assert.equal(scrubValue({start: 0, dx: 3, step: 1}), 1);
  assert.equal(scrubValue({start: 0, dx: -3, step: 1}), -1);
  assert.equal(scrubValue({start: 10, dx: 12, step: 10}), 30);
});

test('scrubValue treats a missing or non-positive step as one', () => {
  assert.equal(scrubValue({start: 0, dx: 6}), 1);
  assert.equal(scrubValue({start: 0, dx: 6, step: 0}), 1);
  assert.equal(scrubValue({start: 0, dx: 6, step: -2}), 1);
  assert.equal(scrubValue({start: 0, dx: 6, step: 'any'}), 1);
});

test('scrubValue keeps decimal steps free of float noise', () => {
  assert.equal(scrubValue({start: 0, dx: 6, step: 0.1}), 0.1);
  assert.equal(scrubValue({start: 0, dx: 18, step: 0.1}), 0.3);
  assert.equal(scrubValue({start: 0, dx: 24, step: 0.1}), 0.4);
  assert.equal(scrubValue({start: 0.1, dx: 12, step: 0.1}), 0.3);
  assert.equal(scrubValue({start: 0, dx: -18, step: 0.25}), -0.75);
});

test('scrubValue clamps to min and max, and leaves an absent bound unbounded', () => {
  assert.equal(scrubValue({start: 95, dx: 60, step: 1, min: 0, max: 100}), 100);
  assert.equal(scrubValue({start: 5, dx: -60, step: 1, min: 0, max: 100}), 0);
  assert.equal(scrubValue({start: 0, dx: 6000, step: 1}), 1000);
  assert.equal(scrubValue({start: 0, dx: -6000, step: 1}), -1000);
  assert.equal(scrubValue({start: 0, dx: 6000, step: 1, min: 0}), 1000);
  assert.equal(scrubValue({start: 0, dx: -6000, step: 1, max: 0}), -1000);
});

test('scrubValue reads an unparseable start as zero rather than producing NaN', () => {
  assert.equal(scrubValue({start: NaN, dx: 6, step: 1}), 1);
  assert.equal(scrubValue({start: '', dx: 6, step: 1}), 1);
});

test('meterFraction maps a percentage result onto a 0..1 bar', () => {
  assert.equal(meterFraction('42%'), 0.42);
  assert.equal(meterFraction('0%'), 0);
  assert.equal(meterFraction('100%'), 1);
  assert.equal(meterFraction('142.5%'), 1);
  assert.equal(meterFraction('-3%'), 0);
  assert.equal(meterFraction(' 55% '), 0.55);
});

test('meterFraction is null when the text is not a percentage', () => {
  assert.equal(meterFraction('12 USD'), null);
  assert.equal(meterFraction('$12.00'), null);
  assert.equal(meterFraction(''), null);
  assert.equal(meterFraction('—'), null);
  assert.equal(meterFraction(undefined), null);
});

test('meterFraction reads an unparseable percentage as an empty bar', () => {
  assert.equal(meterFraction('n/a%'), 0);
  assert.equal(meterFraction('%'), 0);
});

test('canvas-tools.js uses one-shot motion only and never writes markup', async () => {
  const source = await readFile(dir + 'canvas-tools.js', 'utf8');
  for (const forbidden of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'innerHTML', 'Infinity', '@keyframes']) {
    assert.equal(source.includes(forbidden), false, 'canvas-tools.js must not contain ' + forbidden);
  }
});

test('canvas-tools.css declares no keyframe animation', async () => {
  const source = await readFile(dir + 'canvas-tools.css', 'utf8');
  for (const forbidden of ['@keyframes', 'infinite', 'animation:']) {
    assert.equal(source.includes(forbidden), false, 'canvas-tools.css must not contain ' + forbidden);
  }
  assert.match(source, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(source, /\.canvas-tool-meter i\s*\{[^}]*transition: none/);
  assert.match(source, /transition: transform 380ms cubic-bezier\(0\.23, 1, 0\.32, 1\)/);
});
