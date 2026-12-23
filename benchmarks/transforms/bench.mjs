// Node-only transform comparison. The reference installation stays outside
// the framework checkout. See README.md for commands and workload details.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const external = process.env.AFTERFRAME_BENCH_ROOT;
if (!external) throw new Error('Set AFTERFRAME_BENCH_ROOT to an external directory containing node_modules/three');
const folder = resolve(external, 'node_modules/three');
const version = JSON.parse(readFileSync(resolve(folder, 'package.json'), 'utf8')).version;
assert.equal(version, '0.188.0', 'Use the pinned reference package for comparable runs');
const framework = process.env.AFTERFRAME_SOURCE_ROOT
  ? pathToFileURL(resolve(process.env.AFTERFRAME_SOURCE_ROOT, 'src/engine/graph.js'))
  : new URL('../../src/engine/graph.js', import.meta.url);
const afterframe = await import(framework);
const reference = await import(pathToFileURL(resolve(folder, 'build/three.module.js')));
assert.equal(reference.REVISION, '188');
const engines = [afterframe, reference];
const rounds = 12, warmup = 4, tolerance = 1e-11;
const forward = [0, 1], reverse = [1, 0];

// Build the very same hierarchy and initial transforms in both libraries.
// No library-specific node freezing or dirty flags are used.
function build(engine, width) {
  const scene = new engine.Group(), all = [scene], branches = [], leaves = [];
  for (let i = 0; i < width; i++) {
    const branch = new engine.Group();
    scene.add(branch);
    branches.push(branch);
    all.push(branch);
    for (let j = 0; j < width; j++) {
      const leaf = new engine.Group();
      branch.add(leaf);
      leaves.push(leaf);
      all.push(leaf);
    }
  }
  for (let i = 0; i < all.length; i++) {
    const node = all[i];
    node.position.set(Math.sin(.15 * i), Math.cos(.18 * i), i * .005);
    node.rotation.set((i % 15) * .061, (i % 21) * .023, -.27);
    node.scale.set(.7 + (i % 11) * .03, .71 + (i % 3) * .061, .86);
  }
  scene.updateMatrixWorld();
  return { scene, all, branches, leaves };
}

function compare(a, b) {
  assert.equal(a.all.length, b.all.length);
  let max = 0;
  for (let i = 0; i < a.all.length; i++) {
    for (const name of ['matrix', 'matrixWorld']) {
      const left = a.all[i][name].elements, right = b.all[i][name].elements;
      for (let j = 0; j < 16; j++) max = Math.max(max, Math.abs(left[j] - right[j]));
    }
  }
  assert.ok(max <= tolerance, 'Transform mismatch, maximum absolute error ' + max);
  return max;
}

function frame(tree, type, t) {
  const { scene, branches, leaves, all } = tree;
  if (type === 'mixed') {
    branches[0].position.y = .2 + .0001 * t;
    for (let i = 0; i < leaves.length; i += 20) {
      leaves[i].position.x = .01 * i + .0002 * t;
      leaves[i].rotation.y = .014 * t + .003 * i;
    }
  } else if (type === 'moving') {
    for (let i = 0; i < all.length; i++) {
      all[i].position.x = .004 * i + .0002 * t;
      all[i].rotation.y = .014 * t + .003 * i;
    }
  }
  scene.updateMatrixWorld();
}

function median(samples) {
  const a = [...samples].sort((x, y) => x - y), half = a.length / 2;
  return (a[half - 1] + a[half]) / 2;
}

function summarize([current, baseline], maxError) {
  return {
    afterframe_us: median(current),
    three_us: median(baseline),
    three_over_afterframe: median(baseline) / median(current),
    max_absolute_error: maxError,
    rounds_us: { afterframe: current, three: baseline }
  };
}

function measureBuild(width) {
  const samples = [[], []];
  let maxError = 0;
  for (let r = -warmup; r < rounds; r++) {
    const trees = [];
    for (const id of r % 2 ? reverse : forward) {
      const engine = engines[id];
      const start = performance.now();
      const tree = build(engine, width);
      const elapsed = performance.now() - start;
      trees[id] = tree;
      if (r >= 0) samples[id].push(elapsed * 1000);
    }
    maxError = Math.max(maxError, compare(...trees));
  }
  return summarize(samples, maxError);
}

function measureFrames(width, type, frames) {
  const samples = [[], []], trees = engines.map(engine => build(engine, width));
  let maxError = compare(...trees);
  for (let r = -warmup; r < rounds; r++) {
    const startFrame = (r + warmup) * frames;
    for (const id of r % 2 ? reverse : forward) {
      const tree = trees[id];
      const start = performance.now();
      for (let i = 0; i < frames; i++) frame(tree, type, startFrame + i);
      const elapsed = performance.now() - start;
      if (r >= 0) samples[id].push(elapsed * 1000 / frames);
    }
    // Read all local and world outputs, outside both timed sections.
    maxError = Math.max(maxError, compare(...trees));
  }
  return summarize(samples, maxError);
}

function measure(width, frames) {
  const size = 1 + width + width * width;
  return {
    size, width, frames, changed_local_nodes: { static: 0, mixed: 1 + Math.ceil(width * width / 20), moving: size },
    setup: measureBuild(width),
    static: measureFrames(width, 'static', frames),
    mixed: measureFrames(width, 'mixed', frames),
    moving: measureFrames(width, 'moving', frames)
  };
}

const report = {
  node: process.version, v8: process.versions.v8, platform: platform(), os: release(), arch: arch(), cpu: cpus()[0]?.model,
  reference_version: version, rounds, warmup, tolerance, results: [measure(32, 90), measure(64, 24)]
};
console.log(JSON.stringify(report, null, 2));
