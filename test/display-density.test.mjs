import {test} from 'node:test';
import assert from 'node:assert/strict';
import {watchDisplayDensity} from '../src/engine/display_density.js';

function events() {
  const records = new Map();
  return {
    addEventListener(name, fn) { records.set(name, fn); },
    removeEventListener(name, fn) { assert.equal(records.get(name), fn); records.delete(name); },
    emit(name) { records.get(name)?.(); },
    get size() { return records.size; }
  };
}

test('plots share one density subscription per window and re-arm on scale changes', () => {
  const host = events(), queries = [], calls = [];
  host.devicePixelRatio = 1;
  host.matchMedia = text => {
    assert.equal(text, '(resolution: ' + host.devicePixelRatio + 'dppx)');
    const media = events();
    queries.push(media);
    return media;
  };
  const one = watchDisplayDensity(value => calls.push(['one', value]), host);
  const two = watchDisplayDensity(value => calls.push(['two', value]), host);
  assert.equal(queries.length, 1);
  assert.equal(host.size, 1);
  host.emit('resize');
  assert.deepEqual(calls, []);
  host.devicePixelRatio = 2.625;
  queries[0].emit('change');
  host.emit('resize');
  assert.equal(queries[0].size, 0);
  assert.equal(queries[1].size, 1);
  assert.deepEqual(calls, [['one',2.625], ['two',2.625]]);
  two(); two();
  host.devicePixelRatio = 3;
  host.emit('resize');
  assert.deepEqual(calls.at(-1), ['one',3]);
  one();
  assert.equal(queries[2].size, 0);
  assert.equal(host.size, 0);
});

test('resize alone works, skipped subscribers stay disconnected and invalid scales use 1', () => {
  const host = events(), calls = [];
  const stop = watchDisplayDensity(value => { calls.push(value); skip(); }, host);
  const skip = watchDisplayDensity(() => calls.push('stale'), host);
  host.devicePixelRatio = 2;
  host.emit('resize');
  host.devicePixelRatio = NaN;
  host.emit('resize');
  assert.deepEqual(calls, [2,1]);
  stop();
  const close = watchDisplayDensity(() => {}, host);
  stop();
  assert.equal(host.size, 1);
  close();
  assert.throws(() => watchDisplayDensity(null, host), TypeError);
});
