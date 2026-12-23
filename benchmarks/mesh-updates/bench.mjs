import assert from 'node:assert/strict';
import {arch, cpus, platform} from 'node:os';
import {parseArgs} from 'node:util';
import * as current from '../../src/engine/index.js';
import {reference} from '../node-fibers/reference.mjs';

const {values: {revision}} = parseArgs({options: {
  revision: {type: 'string', default: 'dbc56f7b811d4b0ac89e626977a06590c22db2fa'}
}});
const {engine: original} = await reference(revision);
const rows = 1024, rounds = 11;
const data = [0, 1].map(phase => {
  const xyz = new Float32Array(rows * 3), rgb = new Float32Array(rows * 3);
  for (let i = 0; i < rows; i++) {
    xyz.set([i + phase, i % 31, -i], 3 * i);
    rgb.set([.4 + phase * .2, .3, .8 - phase * .1], 3 * i);
  }
  return {xyz, rgb};
});

function meshWork(engine, packed, held) {
  const mesh = new engine.InstancedMesh(new engine.BoxGeometry(), undefined, rows);
  mesh.setColorAt(0, new engine.Color(0));
  const edits = engine.createInstanceUpdates(mesh, {mergeGap: 15});
  const matrix = mesh.instanceMatrix, color = mesh.instanceColor;
  function step(frame) {
    const {xyz, rgb} = data[held ? 0 : frame & 1];
    if (packed) edits.setPositions(0, xyz).setColors(0, rgb);
    else {
      for (let row = 0, i = 0; row < rows; row++, i += 3) {
        edits.setPosition(row, xyz[i], xyz[i+1], xyz[i+2]);
        edits.setColor(row, rgb[i], rgb[i+1], rgb[i+2]);
      }
    }
    return edits.flush();
  }
  function clear() { matrix.clearUpdateRanges(); color.clearUpdateRanges(); }
  function state() { return [matrix, color].map(a => [a.array, a.version, a.updateRanges]); }
  return {step, clear, state, dispose: edits.dispose};
}

function controlWork(engine) {
  const fiber = engine.createCarbonFiber(null, {targetMs: 20});
  function step(frame) {
    const gpu = frame % 9 + 3;
    // One publication per 28 frames. Include all the intervening checks.
    for (let i = 0; i < 28; i++) {
      fiber.monitor.record(20, 4, gpu);
      fiber.sync();
    }
    return fiber.monitor.revision;
  }
  return {step, clear() {}, state: () => fiber.values, dispose: fiber.dispose};
}

function measure(make, frames) {
  const a = make(original, false), b = make(current, true);
  function run(work, start) {
    const t = performance.now();
    for (let i = start; i < start + frames; i++) {
      work.step(i);
      if (i !== start + frames - 1) work.clear();
    }
    return (performance.now() - t) * 1000 / frames;
  }
  for (let i = 0; i < 32; i++) {
    assert.equal(b.step(i), a.step(i));
    assert.deepEqual(b.state(), a.state());
    if (i % 3) { a.clear(); b.clear(); }
  }
  for (let i = 0; i < 3; i++) { run(a, i * frames); run(b, i * frames); }
  const baseline = [], candidate = [];
  for (let i = 0; i < rounds; i++) {
    a.clear(); b.clear();
    if (i % 2) candidate.push(run(b, i * frames));
    baseline.push(run(a, i * frames));
    if (!(i % 2)) candidate.push(run(b, i * frames));
    assert.deepEqual(b.state(), a.state());
  }
  a.dispose(); b.dispose();
  const median = list => [...list].sort((a,b) => a-b)[Math.floor(rounds / 2)];
  const before = median(baseline), after = median(candidate);
  return {frames, baseline, candidate, before, after, percentSaved: 100 * (1 - after / before)};
}

const results = {
  revision, node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0].model,
  rows, rounds, unit: 'microseconds per edit batch or 28-frame feedback window',
  heldPacked: measure((engine, candidate) => meshWork(engine, candidate, true), 96),
  movingPacked: measure((engine, candidate) => meshWork(engine, candidate, false), 96),
  movingPerRow: measure(engine => meshWork(engine, false, false), 96),
  feedbackWindow: measure(controlWork, 4096)
};
console.log(JSON.stringify(results, (_, v) => typeof v === 'number' ? +v.toFixed(3) : v, 2));
