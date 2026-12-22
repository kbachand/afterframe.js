import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVisualClock } from '../src/visual-clock.mjs';

test('normal cadences advance presentation time at the same rate', () => {
  for (const framesPerSecond of [20, 30, 60, 120]) {
    const clock = createVisualClock();
    assert.equal(clock.advance(200), 0);
    for (let frame = 1; frame <= framesPerSecond; frame++) {
      clock.advance(200 + frame * 1000 / framesPerSecond);
    }
    assert.ok(Math.abs(clock.elapsedMs - 1000) < 1e-9);
  }
});

test('a long frame contributes one bounded step and leaves no catch-up debt', () => {
  const clock = createVisualClock({ maxStepMs: 40 });
  assert.equal(clock.advance(10), 0);
  assert.equal(clock.advance(26), 16);
  assert.equal(clock.advance(400), 56);
  assert.equal(clock.advance(433), 89);
  assert.equal(clock.advance(449), 105);
});

test('nonfinite, repeated and regressing timestamps leave the anchor untouched', () => {
  const clock = createVisualClock();
  assert.equal(clock.advance(NaN), 0);
  assert.equal(clock.advance(100), 0);
  assert.equal(clock.advance(116), 16);
  for (const invalid of [undefined, '130', NaN, Infinity, -Infinity, 116, 30]) {
    assert.equal(clock.advance(invalid), 16);
  }
  assert.equal(clock.advance(132), 32);
});

test('pause and reset anchor again without advancing through hidden time', () => {
  const clock = createVisualClock();
  clock.advance(10);
  assert.equal(clock.advance(26), 16);
  clock.pause();
  assert.equal(clock.advance(1000), 16);
  clock.resume();
  assert.equal(clock.advance(1800), 16);
  assert.equal(clock.advance(1820), 36);
  clock.resume();
  assert.equal(clock.advance(1840), 56);
  clock.pause();
  clock.reset();
  assert.equal(clock.elapsedMs, 0);
  assert.equal(clock.advance(2000), 0);
  assert.equal(clock.advance(2033), 33);
});

test('rejects invalid step bounds', () => {
  for (const maxStepMs of [-1, 0, Infinity, NaN, '50']) {
    assert.throws(() => createVisualClock({ maxStepMs }), RangeError);
  }
});
