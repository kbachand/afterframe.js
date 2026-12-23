import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {arch, cpus, platform} from 'node:os';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import * as current from '../../src/engine/index.js';
import {loadTimeline} from '../../src/animation.mjs';

// Read the reference implementation without a second working tree, dependency
// install or generated copy of the source. Keep the original comparison
// reproducible and accept a pinned commit for incremental comparisons.
const {values: {revision}} = parseArgs({options: {
  revision: {type: 'string', default: '82f42709e4ebfea120a2767bc4bd047dc5baf812'}
}});
if (!/^[0-9a-f]{40}$/.test(revision)) throw new TypeError('Expected a full Git commit ID');
const root = fileURLToPath(new URL('../../', import.meta.url));
const prefix = 'reference://local/src/';
async function reference() {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name.startsWith(prefix) || context.parentURL?.startsWith(prefix)) {
        const url = new URL(name, context.parentURL).href;
        if (url.startsWith(prefix)) return {url, shortCircuit: true};
      }
      return next(name, context);
    },
    load(url, context, next) {
      if (!url.startsWith(prefix)) return next(url, context);
      const path = new URL(url).pathname.slice(1);
      const source = execFileSync('git', ['show', revision + ':' + path], {cwd: root, encoding: 'utf8'});
      return {format: 'module', shortCircuit: true, source};
    }
  });
  try {
    const engine = await import(prefix + 'engine/index.js');
    const {loadTimeline} = await import(prefix + 'animation.mjs');
    return {engine, loadTimeline};
  } finally {
    hooks.deregister();
  }
}

const rows = 1024, groups = 32, rounds = 8, frames = 96, warmup = 128;
function scene({engine, loadTimeline}) {
  const mesh = new engine.InstancedMesh(new engine.BoxGeometry(), undefined, rows);
  mesh.setColorAt(0, new engine.Color(0));
  mesh.computeBoundingSphere();
  const weight = new engine.InstancedBufferAttribute(new Float32Array(rows), 1);
  const channels = [mesh.instanceMatrix, mesh.instanceColor, weight];
  const timeline = loadTimeline({
    version: 2, scene: 'motion', duration_ms: 1000,
    tracks: {phase: [{at: 0, value: 0, ease: 'linear'}, {at: 1000, value: 1, ease: 'linear'}]},
    fibers: [{slot: 'level', track: 'phase'}]
  });
  const definitions = {
    tint: {op: 'mix', args: [[1, .3, .1], [.5, .8, 1], 'level']},
    direction: {op: 'normalize', args: ['tint']}
  };
  const targets = {tint: [], level: []};
  for (let i = 0; i < groups; i++) {
    const slot = 'offset' + i;
    definitions[slot] = {op: 'add', args: [[i, i % 8, -i], 'direction']};
    targets[slot] = [];
    for (let j = 0; j < rows / groups; j++) {
      const instance = i * (rows / groups) + j;
      targets[slot].push({mesh, instance, property: 'position'});
      targets.tint.push({mesh, instance, property: 'color'});
      targets.level.push({attribute: weight, index: instance});
    }
  }
  const fiber = engine.createNodeFiber(engine.compileVectorGraph(timeline, definitions), targets);
  function sample(mode, frame) {
    if (mode === 'repair') mesh.instanceMatrix.array[(frame % rows) * 16 + 13] = 999;
    return fiber.sample(mode === 'moving' ? (frame * 37) % 1001 : 425);
  }
  function consume() {
    for (let k = 0; k < channels.length; k++) channels[k].clearUpdateRanges();
  }
  function run(mode, start, count) {
    for (let frame = start; frame < start + count; frame++) {
      sample(mode, frame);
      consume();
    }
  }
  return {mesh, channels, sample, consume, run, dispose: fiber.dispose};
}

function compare(a, b) {
  for (let i = 0; i < a.channels.length; i++) {
    const x = a.channels[i], y = b.channels[i];
    assert.deepEqual(x.array, y.array);
    assert.equal(x.version, y.version);
    assert.deepEqual(x.updateRanges, y.updateRanges);
  }
  assert.deepEqual(a.mesh.boundingSphere?.center.toArray(), b.mesh.boundingSphere?.center.toArray());
  assert.equal(a.mesh.boundingSphere?.radius, b.mesh.boundingSphere?.radius);
}

const before = await reference(), after = {engine: current, loadTimeline};
const modes = ['held', 'repair', 'moving'];
const result = {
  revision, node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0].model,
  rows, groups, rounds, frames, warmup, unit: 'microseconds per sample', cases: {}
};
const microseconds = (x, mode, start) => {
  const t = performance.now();
  x.run(mode, start, frames);
  return (performance.now() - t) * 1000 / frames;
};
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2;
};
for (const mode of modes) {
  const a = scene(before), b = scene(after);
  for (let i = 0; i < 32; i++) {
    assert.deepEqual(a.sample(mode, i), b.sample(mode, i));
    compare(a, b);
    if (i % 3) { a.consume(); b.consume(); }
  }
  a.run(mode, 0, warmup);
  b.run(mode, 0, warmup);
  const baseline = [], candidate = [];
  for (let r = 0; r < rounds; r++) {
    const start = warmup + r * frames;
    if (r % 2) candidate.push(microseconds(b, mode, start));
    baseline.push(microseconds(a, mode, start));
    if (!(r % 2)) candidate.push(microseconds(b, mode, start));
    compare(a, b);
  }
  result.cases[mode] = {
    baseline, candidate, medianBaseline: median(baseline), medianCandidate: median(candidate),
    percentSaved: 100 * (1 - median(candidate) / median(baseline))
  };
  a.dispose();
  b.dispose();
}
console.log(JSON.stringify(result, (_, value) => typeof value === 'number' ? +value.toFixed(3) : value, 2));
