import assert from 'node:assert/strict';
import {arch, cpus, platform} from 'node:os';
import {createSeriesChart} from '../../src/engine/series_chart.js';
import {createHeightField} from '../../src/engine/height_field.js';

// Match geometry(width) for *reduced* traces with automatic scaling. Find
// extrema directly from the source instead of building or querying a tree.
function scan(data, width) {
  const n = data.length, indices = [0];
  const stride = 2 ** Math.ceil(Math.log2(n / Math.floor(width)));
  if (stride < 2) throw new Error('Expected a reduced trace');
  const add = i => { if (indices[indices.length - 1] !== i) indices.push(i); };
  let low = 0, high = 0;
  for (let start = 0; start < n; start += stride) {
    const end = Math.min(start + stride, n);
    let min = start, max = start, bottom = data[start], top = bottom;
    for (let i = start + 1; i < end; i++) {
      // Earliest minimum and latest maximum, including flat buckets.
      const sample = data[i];
      if (sample < bottom) { bottom = sample; min = i; }
      if (sample >= top) { top = sample; max = i; }
    }
    low = Math.min(low, bottom);
    high = Math.max(high, top);
    add(Math.min(min, max));
    add(Math.max(min, max));
  }
  add(n - 1);
  if (low === high) high = 1;

  const xy = new Float32Array(2 * indices.length);
  for (let k = 0; k < indices.length; k++) {
    const i = indices[k];
    xy[2*k] = i / (n - 1) * 1000;
    xy[2*k+1] = (high - data[i]) / (high - low) * 100;
  }
  const round = v => Math.round(v * 10000) / 10000;
  let line = 'M0 ' + round(xy[1]);
  for (let j = 2; j < xy.length; j += 2) line += 'L' + round(xy[j]) + ' ' + round(xy[j+1]);
  const area = line + 'L1000 ' + round(high / (high - low) * 100) + 'H0Z';
  return {line, area, indices, xy, low, high};
}

const small = Float64Array.of(2, 9, 4, 6, 10, 2, 0, 3, 12, 3, 8, 1, 5, 0);
const dense = Float64Array.from({length: 160003}, (_, i) =>
  Math.round(50 * Math.sin(i / 600) + 6 * Math.cos(i / 13)) / 10);
dense[87210] = 104;
dense[87211] = -91;
const widths = [900, 450]; // Alternate strides 256 and 512 to force a fresh path.
const columns = 96, rows = 64, center = (rows / 2) * columns + columns / 2;
const base = Float64Array.from({length: columns * rows}, (_, i) => .5 + .4 * Math.sin(i / 19));
const raised = base.slice();
raised[center] = 1;
const surface = values => createHeightField({columns, rows, values, gridStep: 4});

function verify() {
  for (const data of [dense, new Float64Array(25), Float64Array.of(3, 6, 6, 3, 2, 2, 7, 4, 5)]) {
    const chart = createSeriesChart(data);
    for (const w of data === dense ? widths : [2, 1]) {
      const geometry = chart.geometry(w);
      assert.deepEqual(geometry, scan(data, w));
      if (data === dense) {
        assert.ok(geometry.indices.includes(87210) && geometry.indices.includes(87211));
        assert.equal(chart.at(87210 / (data.length - 1)).value, 104);
      }
      assert.equal(chart.update(0, data[0]), false);
      assert.strictEqual(chart.geometry(w), geometry);
    }
    chart.dispose();
  }
  for (const src of [dense, small]) {
    const data = src.slice(), chart = createSeriesChart(src);
    for (const i of [src.length - 1, src.length - 1, 1, 0]) {
      const previous = chart.geometry(900);
      data[i] = data[i] === 125 ? src[i] : 125;
      assert.equal(chart.update(i, data[i]), true);
      const fresh = createSeriesChart(data);
      assert.notStrictEqual(chart.geometry(900), previous);
      assert.deepEqual(chart.geometry(900), fresh.geometry(900));
      assert.equal(chart.read(i).value, data[i]);
      fresh.dispose();
    }
    chart.dispose();
  }
  const field = surface(base);
  for (const snapshot of [raised, base]) {
    assert.equal(field.update(snapshot), true);
    const fresh = surface(snapshot);
    for (const key of ['position', 'color', 'normal', 'uv']) {
      assert.deepEqual(field.geometry.attributes[key].array, fresh.geometry.attributes[key].array);
    }
    assert.deepEqual(field.geometry.index.array, fresh.geometry.index.array);
    assert.deepEqual(field.grid.index.array, fresh.grid.index.array);
    assert.deepEqual(field.geometry.boundingSphere, fresh.geometry.boundingSphere);
    fresh.dispose();
  }
  field.dispose();
}

// Alternate order between blocks. Keep the operation's result observable.
// Even batch lengths put each case back at the same phase after every block.
const warmups = 4, rounds = 15;
let checksum = 0;
function measure(cases) {
  const workloads = Object.entries(cases).map(([name, [repetitions, run]]) =>
    ({name, repetitions, run, times: []}));
  for (let round = 0; round < warmups + rounds; round++) {
    for (const {repetitions, run, times} of workloads) {
      let sum = 0;
      const start = performance.now();
      for (let i = 0; i < repetitions; i++) sum += run(i);
      const elapsed = performance.now() - start;
      checksum += sum;
      if (round >= warmups) times.push(elapsed * 1000 / repetitions);
    }
    workloads.reverse();
  }
  for (const {name, repetitions, times} of workloads) {
    times.sort((a, b) => a - b);
    console.log(name.padEnd(38), times[rounds >> 1].toFixed(3).padStart(10), 'µs/op', repetitions, 'ops/block');
  }
}

function series(data) {
  const samples = data.slice(), chart = createSeriesChart(data), clean = createSeriesChart(data);
  const large = data.length > widths[0], last = data.length - 1;
  const next = i => i % 2 ? data[last] : 125;
  const value = path => path.line.length + path.area.length + path.indices.length;
  const mark = count => data.length.toLocaleString('en-US') + ' / ' + count;
  clean.geometry(900);
  measure({
    [mark('build + dispose')]: [large ? 4 : 1000, () => {
      const fresh = createSeriesChart(data);
      fresh.dispose();
      return fresh.length;
    }],
    [mark('cached geometry')]: [200000, () => value(clean.geometry(900))],
    [mark('held read')]: [400000, () => clean.read(1).value],
    [mark('moving read')]: [20000, i => clean.read((i * 127) % data.length).value],
    [mark('single update')]: [40000, i => Number(chart.update(last, next(i)))],
    [mark('update + geometry')]: [large ? 24 : 1000, i => {
      chart.update(last, next(i));
      return value(chart.geometry(900));
    }],
    [mark('rebuild + geometry + dispose')]: [large ? 4 : 1000, i => {
      samples[last] = next(i);
      const fresh = createSeriesChart(samples);
      const result = value(fresh.geometry(900));
      fresh.dispose();
      return result;
    }]
  });
  if (large) measure({
    'viewport / linear scan': [24, i => value(scan(data, widths[i % 2]))],
    'viewport / indexed': [24, i => value(chart.geometry(widths[i % 2]))]
  });
  chart.dispose();
  clean.dispose();
}

verify();
console.log(process.version, platform(), arch(), cpus()[0].model);
console.log('Checks passed. Median of', rounds, 'blocks after', warmups, 'warm-ups.');
series(small);
series(dense);
const field = surface(base);
measure({
  '96 × 64 / refresh one height': [100, i => {
    field.update(i % 2 ? base : raised);
    return field.geometry.attributes.position.array[3*center+1];
  }],
  '96 × 64 / rebuild + dispose': [20, i => {
    const fresh = surface(i % 2 ? base : raised);
    const result = fresh.geometry.attributes.position.array[3*center+1];
    fresh.dispose();
    return result;
  }]
});
field.dispose();
assert.ok(Number.isFinite(checksum));
console.log('Checksum', checksum);
