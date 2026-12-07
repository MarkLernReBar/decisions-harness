// ADR 0008 over the canvas source: motion is one-shot and event-driven, through the Web
// Animations API and CSS transitions only. No keyframes, no repeating animation, no timers or
// animation-frame loops, and no HTML injected from a stream. The development replay
// (src/app/replay.ts) is the one file allowed timers: they pace the delivery of recorded
// data, never motion.
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../src', import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir, {withFileTypes: true}).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]));
const source = files(root)
  .filter((path) => /\.(tsx?|css)$/.test(path) && !path.includes('/contracts/') && !path.includes('/legacy/'))
  .map((path) => ({path: relative(root, path), text: readFileSync(path, 'utf8')}));
const REPLAY = 'app/replay.ts';

const forbidden: Array<[string, RegExp]> = [
  ['@keyframes', /@keyframes/],
  ['a CSS animation', /(^|[\s;{])animation(-name)?\s*:\s*(?!none)/m],
  ['a repeating animation', /iterations\s*:\s*Infinity|infinite/],
  ['requestAnimationFrame', /requestAnimationFrame\s*\(/],
  ['HTML injection', /dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML/],
  ['browser storage', /localStorage|sessionStorage/],
];

test('the canvas source has no keyframes, repeating animation, frame loop, HTML injection or storage', () => {
  assert.ok(source.length > 10, 'the canvas source was found');
  for (const {path, text} of source) {
    for (const [what, pattern] of forbidden) assert.doesNotMatch(text, pattern, path + ' has ' + what);
  }
});

test('only the development replay uses timers, and it names them as replay pacing', () => {
  for (const {path, text} of source) {
    const timers = /\bset(Timeout|Interval)\s*\(/.test(text);
    if (path === REPLAY) {
      assert.ok(timers, 'the replay paces recorded data with timers');
      assert.match(text, /REPLAY PACING/);
      assert.doesNotMatch(text, /setInterval\s*\(|\.animate\s*\(/, 'the replay never animates and never repeats on an interval');
    } else {
      assert.equal(timers, false, path + ' uses a timer');
    }
  }
});

// ADR 0019: while the page shows an earlier step, and in the one frame that returns to now,
// nothing animates. Every file that starts a Web Animation checks `still` (motion.ts) first.
// Regression (confirm review P1): the proof sheet's "Copied" fade ran under data-still.
test('every file that starts an animation skips it while the page shows an earlier step', () => {
  const animating = source.filter(({path, text}) => /\.tsx?$/.test(path) && /\.animate\(/.test(text));
  assert.ok(animating.length >= 3, 'found only ' + animating.length + ' files that animate');
  for (const {path, text} of animating) {
    assert.match(text, /\bstill\(/, path + ' starts an animation without checking data-still');
  }
});

test('every animation is started with a finite duration', () => {
  for (const {path, text} of source) {
    for (const match of text.matchAll(/\.animate\s*\(/g)) {
      const call = text.slice(match.index, match.index + 600);
      assert.match(call, /duration/, path + ' starts an animation without a duration');
    }
  }
});
