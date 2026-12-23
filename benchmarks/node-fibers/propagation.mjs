import assert from 'node:assert/strict';
import {arch, cpus, platform} from 'node:os';
import {parseArgs} from 'node:util';
import {reference} from './reference.mjs';
import * as current from '../../src/engine/index.js';
import {loadTimeline} from '../../src/animation.mjs';

const {values: {revision}} = parseArgs({options: {
  revision: {type: 'string', default: 'dbc56f7b811d4b0ac89e626977a06590c22db2fa'}
}});
const before = await reference(revision), after = {engine: current, loadTimeline};
const branches = 16, rounds = 12, frames = 2048, warmup = 2048;

// Each independently animated direction drives a reflected ray and a tint.
// Include the cost of sampling the whole timeline and checking every output.
function scene({engine, loadTimeline}, mode) {
  const tracks = {}, fibers = [], graph = {}, bindings = {}, data = [];
  for (let i = 0; i < branches; i++) {
    const track = 'phase' + i, slot = 'amount' + i;
    const start = i / branches;
    const end = mode === 'all' || (mode === 'one' && !i) ? start + .75 : start;
    tracks[track] = [{at: 0, value: start, ease: 'smooth'}, {at: 1000, value: end, ease: 'linear'}];
    fibers.push({track, slot});
    graph['ray' + i] = {op: 'mix', args: [[1, .18, .8], [-.22, .62, -.42], slot]};
    graph['normal' + i] = {op: 'normalize', args: ['ray' + i]};
    graph['reflected' + i] = {op: 'reflect', args: [[1, -.3, .25], 'normal' + i]};
    graph['tint' + i] = {op: 'multiply', args: ['reflected' + i, [.875, .5, .25]]};
    for (const key of ['reflected', 'tint']) {
      const value = new Float32Array(3);
      bindings[key + i] = {cell: {value}};
      data.push(value);
    }
  }
  const timeline = loadTimeline({version: 2, scene: 'panels', duration_ms: 1000, tracks, fibers});
  const fiber = engine.createNodeFiber(engine.compileVectorGraph(timeline, graph), bindings);
  function sample(i) {return fiber.sample((i * 37) % 1001);}
  function run(start, count) {
    const begin = performance.now();
    for (let i = start; i < start + count; i++) sample(i);
    return (performance.now() - begin) * 1000 / count;
  }
  return {sample, run, data, dispose: fiber.dispose};
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2;
}
const result = {revision, node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0].model,
  branches, rounds, frames, warmup, unit: 'microseconds per sample', cases: {}};
for (const mode of ['held', 'one', 'all']) {
  const a = scene(before, mode), b = scene(after, mode);
  for (let i = 0; i < 128; i++) {
    if (i % 3 === 2) a.data[i % a.data.length][1] = b.data[i % b.data.length][1] = 15;
    assert.deepEqual(a.sample(i), b.sample(i));
    assert.deepEqual(a.data, b.data);
  }
  a.run(0, warmup);
  b.run(0, warmup);
  const baseline = [], candidate = [];
  for (let i = 0; i < rounds; i++) {
    const start = warmup + i * frames;
    if (i % 2) candidate.push(b.run(start, frames));
    baseline.push(a.run(start, frames));
    if (!(i % 2)) candidate.push(b.run(start, frames));
    assert.deepEqual(a.data, b.data);
  }
  result.cases[mode] = {
    baseline, candidate, medianBaseline: median(baseline), medianCandidate: median(candidate),
    percentSaved: 100 * (1 - median(candidate) / median(baseline))
  };
  a.dispose();
  b.dispose();
}
console.log(JSON.stringify(result, (_, value) => typeof value === 'number' ? +value.toFixed(3) : value, 2));
