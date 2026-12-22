import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFrameScheduler } from '../src/scheduler.mjs';
import { loadProgram } from '../src/runtime.mjs';

function frameSource() {
  let handle = 0;
  const callbacks = new Map();
  return {
    requestFrame(callback) {
      callbacks.set(handle, callback);
      return handle++;
    },
    cancelFrame(id) {
      callbacks.delete(id);
    },
    next() {
      return callbacks.values().next().value;
    },
    tick(time) {
      const current = [...callbacks.values()];
      callbacks.clear();
      current.forEach(callback => callback(time));
    },
    get queued() {
      return callbacks.size;
    }
  };
}

test('coalesces invalidations, draws only the requested frame, and wakes from idle', () => {
  const source = frameSource();
  const draws = [];
  const scheduler = createFrameScheduler({ ...source, draw: time => draws.push(time) });
  assert.equal(source.queued, 0);
  scheduler.invalidate();
  scheduler.invalidate();
  assert.equal(source.queued, 1);
  source.tick(16);
  source.tick(32);
  assert.deepEqual(draws, [16]);
  scheduler.invalidate();
  source.tick(48);
  assert.deepEqual(draws, [16, 48]);
});

test('an active scene advances once per frame, then idles under its loaded policy', () => {
  const source = frameSource();
  const program = loadProgram(
    '{"version":1,"scene":"orbit","passes":{"frame":{"input":"motion","op":"zero"}}}',
    { scene: 'orbit', passes: { frame: 'motion' } }
  );
  const draws = [];
  const scheduler = createFrameScheduler({
    ...source,
    draw: time => draws.push(time),
    shouldContinue: () => !program.shouldSkip('frame', Number(draws.length < 3))
  });
  scheduler.invalidate();
  for (const time of [16, 32, 48, 64]) source.tick(time);
  assert.deepEqual(draws, [16, 32, 48]);
  assert.equal(source.queued, 0);
});

test('preserves a canceled repaint through suspend and ignores its stale callback', () => {
  const source = frameSource();
  const draws = [];
  const scheduler = createFrameScheduler({ ...source, draw: time => draws.push(time) });
  scheduler.invalidate();
  const stale = source.next();
  scheduler.suspend();
  assert.equal(source.queued, 0);
  scheduler.resume();
  stale(16);
  assert.equal(source.queued, 1);
  source.tick(32);
  assert.deepEqual(draws, [32]);

  scheduler.suspend();
  scheduler.resume();
  assert.equal(source.queued, 0);
  scheduler.suspend();
  scheduler.invalidate();
  assert.equal(source.queued, 0);
  scheduler.resume();
  source.tick(48);
  assert.deepEqual(draws, [32, 48]);
});

test('coalesces invalidations during draw without dropping them when policy idles', () => {
  const source = frameSource();
  const draws = [];
  const scheduler = createFrameScheduler({
    ...source,
    draw(time) {
      draws.push(time);
      if (time === 16) {
        scheduler.invalidate();
        scheduler.invalidate();
        assert.equal(source.queued, 0, 'cannot queue during the current draw');
      }
    }
  });
  scheduler.invalidate();
  source.tick(16);
  assert.equal(source.queued, 1);
  source.tick(32);
  assert.deepEqual(draws, [16, 32]);
  assert.equal(source.queued, 0);
});

test('suspending during draw retains future animation work until resume', () => {
  const source = frameSource();
  const draws = [];
  const scheduler = createFrameScheduler({
    ...source,
    draw(time) {
      draws.push(time);
      if (time === 16) scheduler.suspend();
    },
    shouldContinue: () => draws.length < 2
  });
  scheduler.invalidate();
  source.tick(16);
  assert.equal(source.queued, 0);
  scheduler.resume();
  source.tick(32);
  assert.deepEqual(draws, [16, 32]);
  assert.equal(source.queued, 0);
});

test('dispose cancels queued and reentrant work permanently', () => {
  const source = frameSource();
  const draws = [];
  const scheduler = createFrameScheduler({
    ...source,
    draw(time) {
      draws.push(time);
      scheduler.invalidate();
      scheduler.dispose();
    },
    shouldContinue() { assert.fail('disposed scenes must stop consulting the policy'); }
  });
  scheduler.invalidate();
  source.tick(16);
  scheduler.resume();
  scheduler.invalidate();
  assert.deepEqual(draws, [16]);
  assert.equal(source.queued, 0);

  const unused = createFrameScheduler({ ...source, draw: () => assert.fail('unexpected draw') });
  unused.invalidate();
  const stale = source.next();
  unused.dispose();
  stale(32);
  assert.equal(source.queued, 0);
});
