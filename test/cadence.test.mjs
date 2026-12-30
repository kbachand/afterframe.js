import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFrameFeedback, createCarbonGroup} from '../src/engine/index.js';

function feed(monitor, count, interval, cpu, gpu) {
  for (let i=0; i<count; i++) monitor.record(interval, cpu, gpu);
}

test('promotion budgets follow fast displays without lowering the application floor', () => {
  for (const [cpu, gpu] of [[1, 5], [5, 1], [4, null]]) {
    const options = {targetMs:20, maxScale:1.5};
    const fixed = createFrameFeedback(null, options);
    const fast = createFrameFeedback(null, {...options, followCadence:true});
    for (const m of [fixed,fast]) feed(m, 520, 1000/120, cpu, gpu);
    assert.ok(fixed.scale > 1);
    assert.equal(fast.scale, 1);
    assert.equal(fast.level, 0);
    assert.ok(Math.abs(fast.cadenceMs - 1000/120) < .001);
    assert.equal(fixed.cadenceMs, 20);
    assert.equal(fast.signals.sample(0).cpuLoad, cpu/20);
  }
});

test('a hitch cannot raise the frame budget of a promoted pass', () => {
  const bus = createFrameFeedback(null, {followCadence:true, maxScale:1.5});
  feed(bus,257,8,1,1);
  bus.record(154,1,1);
  assert.equal(bus.scale,1.25);
  assert.equal(bus.cadenceMs,8);
  feed(bus,170,13,1,1);
  assert.equal(bus.scale,1);
  assert.equal(bus.cadenceMs,13);
  bus.dispose();
});

test('a sustained change to half refresh returns surplus, then relearns a new clock', () => {
  const bus = createFrameFeedback(null, {followCadence:true, maxScale:1.5});
  feed(bus, 225, 8, 1, 2);
  assert.equal(bus.scale,1.25);
  feed(bus, 1, 16, 1, 2);
  feed(bus, 68, 8, 1, 2);
  assert.equal(bus.scale,1.25);
  feed(bus, 36, 16, 1, 2);
  assert.equal(bus.scale,1);
  assert.equal(bus.level,0);
  assert.equal(bus.reason,'cadence');
  feed(bus, 430, 16, 1, 2);
  assert.ok(bus.scale>1);
  assert.equal(bus.cadenceMs,16);
  bus.record(300,0,0);
  assert.equal(bus.cadenceMs,1000/60);
  feed(bus, 180, 33, 2, 2);
  assert.equal(bus.level,0);
  assert.equal(bus.scale,1);
  bus.reset();
  assert.equal(bus.cadenceMs,1000/60);
});

function measured(sampleEvery, group, maxScale) {
  const probes = [];
  let tick = 0, device = 2;
  const gl = {
    getExtension:() => ({}), isContextLost:() => false, getQuery:() => null,
    createQuery:() => ({}), beginQuery:(_,q) => { q.device=device; probes.push(tick); }, endQuery() {}, deleteQuery() {},
    QUERY_RESULT_AVAILABLE:1, QUERY_RESULT:2, getParameter:() => false,
    getQueryParameter:(q, key) => key === 1 ? true : q.device*1e6
  };
  const bus = createFrameFeedback(gl, {group, sampleEvery, maxScale, followCadence:true, clock:() => tick});
  return {bus, probes, draw(interval, cost=2) {
    device = cost;
    bus.begin(tick+=interval);
    bus.end();
  }};
}

test('healthy 120 Hz views use fewer queries and resume close sampling when frames slow down', () => {
  for (const group of [undefined, createCarbonGroup({maxQueriesPerFrame:1})]) {
    const auto = measured('auto',group), fixed = measured(5);
    for (let i=0;i<600;i++) { auto.draw(1000/120); fixed.draw(1000/120); }
    assert.ok(auto.probes.length < fixed.probes.length*.5);
    assert.equal(auto.bus.signals.sample(0).gpuMs, 2);
    assert.equal(auto.bus.revision,fixed.bus.revision);
    for (let i=0;i<120;i++) auto.draw(30,26);
    assert.equal(auto.bus.reason,'gpu');
    assert.ok(auto.bus.scale < 1);
    assert.equal(auto.probes.at(-1)-auto.probes.at(-2),150);
    auto.bus.dispose();
    fixed.bus.dispose();
  }
});

test('quiet sampling still measures alternating heavy frames on a 120 Hz clock', () => {
  for (const parity of [0,1]) {
    const {bus,draw} = measured('auto',undefined,1.5);
    for (let i=0;i<210;i++) draw(1000/120, i>=75 && i%2===parity ? 7.8 : 1);
    assert.equal(bus.scale,1);
    assert.ok(bus.signals.sample(0).gpuMs>3);
    bus.dispose();
  }
});

test('two fast canvases share the shorter display budget and unavailable timers stay unknown', () => {
  const group = createCarbonGroup(), a = measured('auto',group,1.5), b = measured('auto',group,1.5);
  for (let i=0;i<300;i++) { a.draw(8,3); b.draw(8,3); }
  assert.equal(group.sample(2400).gpuMs,6);
  assert.equal(a.bus.scale,1);
  assert.equal(b.bus.scale,1);
  b.bus.dispose();
  for (let i=0;i<75;i++) a.draw(8,3);
  assert.equal(a.bus.scale,1.25);
  a.bus.dispose();
  const noTimer = createFrameFeedback({getExtension:()=>null}, {sampleEvery:'auto', followCadence:true, clock:()=>0});
  for(let i=0;i<200;i++){ noTimer.begin(8*i); noTimer.end(); }
  assert.equal(noTimer.signals.sample(0).gpuValid,0);
  assert.throws(()=>createFrameFeedback(null,{followCadence:1}), RangeError);
  assert.throws(()=>createFrameFeedback(null,{sampleEvery:'5'}), RangeError);
});
