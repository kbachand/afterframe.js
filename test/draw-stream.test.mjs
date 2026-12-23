import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDrawStream, createGpuTimer } from '../src/draw-stream.mjs';

function commands(supported) {
  const calls = [], records = [];
  const record = name => (...args) => calls.push([name, ...args]);
  const ext = new Proxy({}, { get: (_, key) => record(key) });
  const gl = new Proxy({ getExtension: () => supported ? ext : null },
    { get: (o, key) => o[key] ?? record(key) });
  return {calls, records, stream:createDrawStream(gl, {onSubmit:(...args) => records.push(args)})};
}

test('single draws preserve byte offsets and omit empty work', () => {
  const {stream, calls, records} = commands(false);
  stream.draw(4, 2, 3);
  stream.draw(4, 2, 3, 0, 2);
  stream.draw(4, 8, 3, 5125);
  stream.draw(4, 8, 3, 5125, 5);
  stream.draw(4, 0, 0);
  stream.draw(4, 0, 3, 5125, 0);
  assert.deepEqual(calls, [['drawArrays',4,2,3], ['drawArraysInstanced',4,2,3,2],
    ['drawElements',4,3,5125,8], ['drawElementsInstanced',4,3,5125,8,5]]);
  assert.deepEqual(records, [[3,4,1],[3,4,2],[3,4,1],[3,4,5]]);
});

test('batch range capacity, byte offsets and active prefix are identical with and without multi-draw', () => {
  const starts = Int32Array.of(0, 16, 999), counts = Int32Array.of(3, 6, 999), copies = Int32Array.of(2, 3, 999);
  for (const hw of [true,false]) {
    const {stream, calls, records} = commands(hw);
    for (const length of [4, -1, 1.2]) assert.throws(() => stream.batch(4, starts, counts, length), RangeError);
    assert.throws(() => stream.batch(4, starts, counts, 2, 0, [1]), RangeError);
    stream.batch(4, starts, counts, 0);
    assert.equal(calls.length, 0);
    for (const type of [0,5125]) for (const n of [null, copies]) stream.batch(4, starts, counts, 2, type, n);
    assert.equal(records.reduce((sum,[count,,n]) => sum + count*n, 0), 66);
    if (hw) assert.deepEqual(calls, [
      ['multiDrawArraysWEBGL',4,starts,0,counts,0,2],
      ['multiDrawArraysInstancedWEBGL',4,starts,0,counts,0,copies,0,2],
      ['multiDrawElementsWEBGL',4,counts,0,5125,starts,0,2],
      ['multiDrawElementsInstancedWEBGL',4,counts,0,5125,starts,0,copies,0,2]
    ]);
    else {
      assert.equal(calls.length, 8);
      assert.deepEqual(calls.at(-1), ['drawElementsInstanced',4,6,5125,16,3]);
    }
  }
});

function clock() {
  const state = {created:0, removed:[], reads:0, active:null, lost:false, ready:false, disjoint:false};
  const gl = {
    getExtension: () => ({ TIME_ELAPSED_EXT:1, GPU_DISJOINT_EXT:2 }),
    CURRENT_QUERY:3, QUERY_RESULT_AVAILABLE:4, QUERY_RESULT:5,
    isContextLost: () => state.lost, getParameter: () => state.disjoint,
    createQuery: () => ++state.created, deleteQuery:q => state.removed.push(q),
    getQuery: () => state.active, beginQuery:(_,q) => {state.active=q;}, endQuery:() => {state.active=null;},
    getQueryParameter(q,k) { if (k===4) return state.ready; state.reads++; return q*250000; }
  };
  return {state, timer:createGpuTimer(gl,{capacity:2})};
}

test('timer reads completed results only, reuses slots and never interrupts another profiler', () => {
  const {state,timer} = clock();
  state.active = 42;
  assert.equal(timer.begin(), false);
  assert.equal(timer.end(), false);
  assert.equal(state.active, 42);
  state.active=null;
  for (let i=0;i<2;i++) {assert.ok(timer.begin()); assert.ok(!timer.begin()); assert.ok(timer.end());}
  assert.equal(timer.begin(), false);
  assert.equal(timer.poll(), null);
  assert.equal(state.reads, 0);
  state.ready=true;
  assert.equal(timer.poll(), .25);
  assert.ok(timer.begin());
  assert.ok(timer.end());
  assert.equal(state.created,2);
  assert.equal(timer.poll(),.5);
  assert.equal(timer.poll(),.25);
  timer.dispose(); timer.dispose();
  assert.equal(timer.begin(),false);
  assert.deepEqual(state.removed.sort(),[1,2]);
});

test('disjoint samples, lost contexts and unsupported timers produce no fabricated timing', () => {
  const {state,timer} = clock();
  timer.begin(); timer.end();
  state.disjoint = state.ready = true;
  assert.equal(timer.poll(),null);
  assert.equal(state.reads,0);
  assert.deepEqual(state.removed,[1]);
  state.disjoint=false;
  timer.begin(); state.lost=true;
  assert.equal(timer.end(),false);
  assert.equal(timer.poll(),null);
  assert.deepEqual(state.removed,[1]);
  const unavailable=createGpuTimer({getExtension:()=>null,isContextLost:()=>false});
  assert.equal(unavailable.supported,false);
  assert.equal(unavailable.begin(),false);
  assert.equal(unavailable.poll(),null);
  unavailable.dispose();
  assert.throws(()=>createGpuTimer({}, {capacity:0}),RangeError);
});
