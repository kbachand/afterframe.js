import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {summary,names,visibilityDigest} from '../benchmarks/instancing/visibility-summary.mjs';
import {checkWorkloadDigest} from '../benchmarks/instancing/workload-digest.mjs';

const read = () => JSON.parse(readFileSync(new URL(
  '../benchmarks/instancing/reference/edge-159-visibility.json', import.meta.url)));

test('recorded GPU labels match only the pinned renderer-query update', () => {
  const {manifest} = JSON.parse(readFileSync(new URL(
    '../benchmarks/instancing/reference/edge-159-sustained-a.json', import.meta.url)));
  const visibility = read();
  for (const name of ['workload','sustained','visibility']) {
    const original = name === 'visibility' ? visibility.manifest : manifest;
    const key = name + 'Digest';
    let source = readFileSync(new URL('../benchmarks/instancing/' + name + '.mjs', import.meta.url),
      'utf8').replaceAll('\r\n','\n');
    if (name === 'workload') source = source.trimEnd()+'\n';
    const hash = text => createHash('sha256').update(text).digest('hex');
    const current = hash(source);
    assert.match(source, /gl\.getParameter\(gl\.RENDERER\)/);
    assert.notEqual(original[key], current);
    checkWorkloadDigest(name, original, current);
    assert.throws(() => checkWorkloadDigest(name, original, hash(source + '// changed')), assert.AssertionError);
    assert.throws(() => checkWorkloadDigest(name, {...original, [key]: 'unrelated'}, current), assert.AssertionError);
    const live = {...original, rendererSource: 'RENDERER'};
    assert.throws(() => checkWorkloadDigest(name, live, current), assert.AssertionError);
    checkWorkloadDigest(name, {...live, [key]:current}, current);
  }
  visibility.manifest.rendererSource = 'RENDERER';
  visibility.manifest.visibilityDigest = visibilityDigest();
  assert.ok(summary(visibility));
});

test('visibility samples retain every camera, renderer, measured pair and GPU query', () => {
  const data = read();
  assert.equal(data.manifest.rounds, names.length);
  assert.equal(data.manifest.options.samples, 40);
  const result = summary(data);
  for (const name of names) {
    assert.equal(result[name].gpuRuns.length, names.length);
    const runs = data.rows.filter(row => row.name === name);
    assert.equal(new Set(runs.map(row => row.slot)).size, names.length);
  }
  const packed = result['afterframe-compact'], refined = result['afterframe-refined'];
  for (let i = 0; i < packed.calls.length; i++) {
    assert.equal(packed.calls[i], 1);
    assert.equal(refined.calls[i], 1);
    assert(refined.triangles[i] < packed.triangles[i]);
  }
});

test('visibility reports reject image, clock, order and render state mismatches', () => {
  for (const corrupt of [
    r => r.validation[2].hash = 'different',
    r => r.gpu.pop(),
    r => r.gpu[0] = 0,
    r => r.slot++,
    r => r.renderer = 'unrelated',
    r => r.validation[1].raster.depth = false,
    r => r.validation[0].triangles = 0
  ]) {
    const data = read();
    corrupt(data.rows.at(-1));
    assert.throws(() => summary(data), assert.AssertionError);
  }
});
