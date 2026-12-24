import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCarbonFiber, createCarbonGroup} from '../src/engine/index.js';

function chart(group, {gpu = 2, cpu = 1, sampleEvery = 5} = {}) {
  const samples = [];
  let now = 0;
  const gl = gpu === null ? null : {
    getExtension: () => ({}), isContextLost: () => false, getQuery: () => null,
    createQuery: () => ({}), beginQuery: () => samples.push(now), endQuery() {}, deleteQuery() {},
    getParameter: () => false, QUERY_RESULT_AVAILABLE: 1, QUERY_RESULT: 2,
    getQueryParameter: (_, key) => key === 1 ? true : gpu * 1e6
  };
  const fiber = createCarbonFiber(gl, {group, sampleEvery, targetMs:20, clock:() => now});
  function draw(t) {
    now = t;
    assert.ok(fiber.begin(now));
    now += cpu;
    assert.ok(fiber.end());
  }
  return {fiber, samples, draw};
}

test('fixed draw order cannot starve later views or exceed the shared query budget', () => {
  const group = createCarbonGroup({maxQueriesPerFrame:2});
  const views = Array.from({length:15}, () => chart(group));
  for (let i = 0; i < 120; i++) {
    for (const view of views) view.draw(i * 20);
    assert.equal(views.filter(v => v.samples.at(-1) === i * 20).length, 2);
  }
  for (const view of views) {
    // Even when the two slots straddle the end of the draw order,
    // every view gets measured within one complete rotation.
    assert.ok(view.samples.length >= 15);
    for (let i = 1; i < view.samples.length; i++) {
      assert.ok(view.samples[i] - view.samples[i - 1] <= 8 * 20);
    }
  }
  const out = {};
  assert.equal(group.sample(2380, out), out);
  assert.deepEqual(out, {active:15, reported:15, timed:15, cpuMs:15, gpuMs:30});
  for (const view of views) assert.equal(view.fiber.monitor.tier, 0);
  assert.equal(group.sample(2630).active, 0);
  for (const view of views) view.fiber.dispose();
  assert.equal(group.sample(2380).active, 0);
});

test('a paused or removed waiter releases its slot and old costs expire on resume', () => {
  const group = createCarbonGroup({maxQueriesPerFrame:1});
  const [first, idle, gone, last] = Array.from({length:4}, () => chart(group));
  for (const view of [first, idle, gone, last]) view.draw(0);
  gone.fiber.dispose();
  last.draw(20);
  last.draw(40);
  assert.deepEqual(last.samples, [40]);
  for (let i = 3; i <= 34; i++) last.draw(i * 20);
  assert.equal(group.sample(680).timed, 1);
  last.draw(1000);
  assert.equal(group.sample(1000).reported, 0);
  last.fiber.reset();
  assert.equal(group.sample(1000).active, 0);
});

test('only one neighbour promotes per window and missing timers stay unknown', () => {
  const group = createCarbonGroup();
  const a = chart(group), b = chart(group), fallback = chart(group, {gpu:null});
  for (let i = 0; i < 90; i++) for (const view of [a,b,fallback]) view.draw(i * 20);
  assert.deepEqual(group.sample(1780), {active:3, reported:3, timed:2, cpuMs:3, gpuMs:4});
  assert.equal(a.fiber.monitor.tier + b.fiber.monitor.tier, 1);
  assert.equal(fallback.fiber.monitor.tier, 0);
  for (let i = 90; i < 120; i++) for (const view of [a,b,fallback]) view.draw(i * 20);
  assert.equal(a.fiber.monitor.tier + b.fiber.monitor.tier, 2);
});

test('group membership and limits are explicit', () => {
  for (const n of [NaN,0,1.5,33]) assert.throws(() => createCarbonGroup({maxQueriesPerFrame:n}), RangeError);
  assert.throws(() => createCarbonFiber(null, {group:{}}), TypeError);
  assert.throws(() => createCarbonGroup().sample(NaN), RangeError);
});

test('the projected GPU cost of neighbours can hold a tier without lowering base detail', () => {
  const group = createCarbonGroup();
  // Each view alone can afford the first step. Together they exceed the budget.
  const a = chart(group,{gpu:8}), b = chart(group,{gpu:8});
  for (let i = 0; i < 120; i++) { a.draw(i * 20); b.draw(i * 20); }
  assert.equal(group.sample(2380).gpuMs, 16);
  assert.equal(a.fiber.monitor.scale, 1);
  assert.equal(b.fiber.monitor.scale, 1);
  b.fiber.dispose();
  for (let i = 120; i < 150; i++) a.draw(i * 20);
  assert.equal(a.fiber.monitor.tier, 1);
  a.fiber.dispose();
});

test('an external recording has no shared animation timestamp', () => {
  const group = createCarbonGroup(), view = chart(group);
  for (let i = 0; i < 100; i++) view.fiber.monitor.record(20, 1, 2);
  assert.equal(view.fiber.monitor.tier, 1);
  assert.equal(group.sample(2000).active, 0);
});
