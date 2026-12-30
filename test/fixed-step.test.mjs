import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFixedStepClock} from '../src/fixed-step.mjs';
import {createRound} from '../examples/bankshot/round.mjs';

test('different display cadences produce identical simulation ticks and game state', () => {
  let reference;
  for (const fps of [24, 30, 60, 90, 120, 144, 240]) {
    const clock = createFixedStepClock({hz: 120});
    const {step, state} = createRound();
    let ticks = 0;
    for (let frame = 0; frame <= 10 * fps; frame++) {
      const count = clock.advance(124.5 + frame * 1000 / fps);
      for (let i = 0; i < count; i++) {
        state.target = state.x;
        step(clock.stepSeconds);
        ticks++;
      }
      assert.ok(clock.alpha >= 0 && clock.alpha < 1);
    }
    assert.equal(ticks, 1200);
    assert.equal(clock.droppedSteps, 0);
    assert.ok(state.lit > 0 && state.returns > 0);
    reference ??= state;
    assert.deepEqual(state, reference);
  }
});

test('interpolation spans two poses while catch-up drops only excess whole ticks', () => {
  const clock = createFixedStepClock({hz: 100, maxSteps: 3});
  assert.equal(clock.stepSeconds, .01);
  assert.equal(clock.advance(10), 0);
  assert.equal(clock.advance(15), 0);
  assert.equal(clock.alpha, .5);
  assert.equal(clock.advance(2022.5), 3);
  assert.equal(clock.alpha, .25);
  assert.equal(clock.droppedSteps, 198);
  assert.equal(clock.advance(2025), 0);
  assert.equal(clock.alpha, .5);
  assert.equal(clock.advance(2030), 1);
  assert.equal(clock.alpha, 0);
});

test('pause retains the displayed pose and ignores time in the background', () => {
  const clock = createFixedStepClock();
  clock.advance(10);
  assert.equal(clock.advance(35), 1);
  clock.pause();
  assert.equal(clock.advance(5000), 0);
  clock.resume();
  assert.equal(clock.advance(8000), 0);
  assert.equal(clock.alpha, .5);
  clock.resume();
  assert.equal(clock.advance(8025), 2);
  assert.equal(clock.advance(9025), 8);
  assert.equal(clock.droppedSteps, 52);
  clock.pause();
  clock.reset();
  assert.equal(clock.alpha, 0);
  assert.equal(clock.droppedSteps, 0);
  assert.equal(clock.advance(5), 0);
  assert.equal(clock.advance(55), 3);
});

test('spurious callbacks do not change the anchor or the interpolant', () => {
  const clock = createFixedStepClock();
  clock.advance(0);
  clock.advance(25);
  for (const value of [24, 25, undefined, null, '50', NaN, Infinity, Number.MAX_VALUE]) {
    assert.equal(clock.advance(value), 0);
    assert.equal(clock.alpha, .5);
  }
  assert.equal(clock.advance(50), 2);
  assert.equal(clock.droppedSteps, 0);
});

test('rejects unsafe or ambiguous step settings', () => {
  for (const value of [0, -1, .5, NaN, '60', Infinity, 1001]) {
    assert.throws(() => createFixedStepClock({hz: value}), RangeError);
    assert.throws(() => createFixedStepClock({maxSteps: value}), RangeError);
  }
});

test('a missed return ends Bankshot and freezes the final pose', () => {
  const {state, step} = createRound();
  state.direction = -1;
  for (let i = 0; i < 360; i++) step(1 / 120);
  assert.ok(state.finished && state.z > 4);
  assert.equal(state.returns, 0);
  assert.equal(state.lit, 16);
  const last = structuredClone(state);
  step(1 / 120);
  assert.deepEqual(state, last);
});

test('a replay can light every target in four returns', () => {
  const {state, step} = createRound();
  const aim = [1, 1.25, -1.25, 1.75];
  for (let i = 0; i < 2400 && !state.finished; i++) {
    state.target = aim[state.returns] ?? 0;
    step(1 / 120);
  }
  assert.equal(state.finished, true);
  assert.equal(state.returns, 4);
  assert.equal(state.lit, 31);
});
