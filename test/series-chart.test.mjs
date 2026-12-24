import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createSeriesChart} from '../src/engine/index.js';

test('a retained fiber exposes exact scalar values even for visually identical samples', () => {
  const source = new Float64Array([0, 16777216, 16777217, 16777217, 1 / 3]);
  const chart = createSeriesChart(source);
  source.fill(9);
  const cursor = chart.read(1), position = cursor.position;
  assert.equal(chart.length, 5);
  assert.ok(position instanceof Float32Array);
  assert.equal(cursor.value, 16777216);
  assert.equal(chart.at(.5), cursor);
  assert.equal(cursor.value, 16777217);
  assert.equal(cursor.position, position);
  assert.deepEqual([...position], [.5, 0]);
  assert.equal(chart.read(3).value, 16777217);
  assert.deepEqual([...position], [.75, 0]);
  assert.equal(chart.at(.625).index, 3);
  assert.equal(chart.at(-1).index, 0);
  assert.equal(chart.at(1.5).value, 1 / 3);
  assert.equal(chart.update(0, -0), true);
  assert.equal(chart.read(0).value, -0);
  assert.equal(chart.update(0, -0), false);
  chart.dispose();
});

test('a resize retains compatible geometry and recomputes when the detail level changes', () => {
  const chart = createSeriesChart([3, 1, 7, 6, 2, 3, 8, 2, 1]);
  const coarse = chart.geometry(3);
  assert.equal(chart.geometry(4.25), coarse);
  assert.doesNotMatch(coarse.line, /C/);
  const full = chart.geometry(9);
  assert.notEqual(full, coarse);
  assert.equal(chart.geometry(1200), full);
  assert.equal(full.indices.length, chart.length);
  assert.match(full.line, /C/);
  chart.read(3);
  assert.equal(chart.update(3, 6), false);
  assert.equal(chart.geometry(9), full);
  assert.equal(chart.update(3, 10), true);
  const next = chart.geometry(9);
  assert.notEqual(next, full);
  assert.equal(next.high, 10);
  assert.equal(full.high, 8);
  assert.equal(chart.read(3).value, 10);
  assert.equal(chart.read(3).position[1], 0);
  // A change elsewhere can move this same cursor on the vertical scale.
  chart.update(8, 20);
  assert.equal(chart.read(3).position[1], .5);
  chart.update(8, -5);
  assert.equal(chart.geometry(3).low, -5);
  assert.equal(chart.geometry(3).high, 10);
  chart.dispose();
});

test('a single pixel retains both spike directions in sample order, plus the endpoints', () => {
  const chart = createSeriesChart([5, 5, 90, 12, -50, 11, 0]);
  assert.deepEqual(chart.geometry(.4).indices, [0, 2, 4, 6]);
  assert.equal(chart.at(.5).value, 12);
  chart.update(2, -95);
  assert.deepEqual(chart.geometry(1).indices, [0, 2, 3, 6]);
  chart.update(3, -95);
  assert.deepEqual(chart.geometry(1).indices, [0, 2, 5, 6]);
  assert.equal(chart.read(3).value, -95);
  chart.dispose();
});

test('odd-sized buckets preserve sample extrema and bound SVG output by viewport width', () => {
  const samples = Float64Array.from({length: 8197}, (_, i) => (i * 17) % 11 - 5);
  samples[8195] = 700;
  samples[239] = -600;
  const chart = createSeriesChart(samples);
  for (const width of [1, 7, 23, 128, 389, 999, 2049]) {
    const {indices, xy, line, area} = chart.geometry(width);
    assert.ok(indices.length <= width * 2 + 2);
    assert.equal(indices[0], 0);
    assert.equal(indices.at(-1), samples.length - 1);
    assert.equal(xy.length, indices.length * 2);
    assert.doesNotMatch(area, /NaN|Infinity|undefined/);
    assert.ok(area.startsWith(line));
    const retained = new Set(indices);
    assert.ok(retained.has(239) && retained.has(8195));
    for (let j = 0; j < indices.length; j++) {
      if (j) assert.ok(indices[j] > indices[j - 1]);
      assert.equal(xy[2*j], Math.fround(indices[j] / (samples.length - 1) * 1000));
      assert.equal(xy[2*j+1], Math.fround((700 - samples[indices[j]]) / 1300 * 100));
    }
    const stride = 2 ** Math.ceil(Math.log2(samples.length / width));
    for (let start = 0; start < samples.length; start += stride) {
      const end = Math.min(samples.length, start + stride);
      let min = start, max = start;
      for (let i = start + 1; i < end; i++) {
        if (samples[i] < samples[min]) min = i;
        if (samples[i] >= samples[max]) max = i;
      }
      assert.ok(retained.has(min) && retained.has(max));
    }
  }
  chart.dispose();
});

test('full-resolution Bézier controls stay inside each measured interval', () => {
  const samples = [-3, -3, 1, 1.01, 10, 1, 1, .5, -6, 7, -1];
  const chart = createSeriesChart(samples);
  const {line, xy} = chart.geometry(samples.length);
  const curves = line.split('C').slice(1);
  assert.equal(curves.length, samples.length - 1);
  curves.forEach((segment, i) => {
    const path = segment.split(' ').map(Number);
    assert.equal(path.length, 6);
    for (let axis = 0; axis < 2; axis++) {
      const a = xy[2*i+axis], b = xy[2*i+2+axis];
      for (let k = axis; k < path.length; k += 2) {
        assert.ok(path[k] >= Math.min(a, b) - .0001 && path[k] <= Math.max(a, b) + .0001);
      }
      assert.ok(Math.abs(path[axis+4] - b) < .0001);
    }
  });
  chart.dispose();
});

test('flat, zero, negative and mixed domains close the area at the visible zero line', () => {
  for (const [values, low, high, baseline] of [
    [[0, 0, 0], 0, 1, 100], [[4, 4, 4], 0, 4, 100], [[-4, -4, -4], -4, 0, 0],
    [[-10, -3, -5], -10, 0, 0], [[-2, 0, 6], -2, 6, 75]
  ]) {
    const chart = createSeriesChart(values);
    const shape = chart.geometry(300);
    assert.equal(shape.low, low);
    assert.equal(shape.high, high);
    assert.equal(shape.area, shape.line + 'L1000 ' + baseline + 'H0Z');
    assert.ok(shape.xy.every(Number.isFinite));
    for (let i = 0; i < values.length; i++) {
      assert.equal(shape.xy[2*i+1], Math.fround((high - values[i]) / (high - low) * 100));
    }
    chart.dispose();
  }
});

test('a singleton centers its probe and draws a horizontal trace across the plot', () => {
  const chart = createSeriesChart([0]);
  for (const t of [-1, 0, .42, 1, 2]) {
    assert.equal(chart.at(t).index, 0);
    assert.deepEqual([...chart.at(t).position], [.5, 1]);
  }
  const shape = chart.geometry(1);
  assert.deepEqual([...shape.xy], [500, 100]);
  assert.equal(shape.line, 'M0 100H1000');
  chart.update(0, 3);
  assert.equal(chart.geometry(1).line, 'M0 0H1000');
  assert.equal(chart.at(1).value, 3);
  chart.dispose();
});

test('a fixed domain clips only the plot coordinates and preserves exact outliers', () => {
  const domain = [10, 14];
  const chart = createSeriesChart([-100, 11, 100], {domain});
  domain[1] = 18;
  assert.deepEqual([...chart.geometry(20).xy], [0, 100, 500, 75, 1000, 0]);
  assert.equal(chart.read(0).value, -100);
  assert.equal(chart.read(2).value, 100);
  chart.update(1, 16);
  assert.equal(chart.geometry(20).high, 14);
  assert.equal(chart.read(1).value, 16);
  assert.equal(chart.read(1).position[1], 0);
  chart.dispose();
});

test('invalid inputs fail before changing the current sample, scale or cache', () => {
  for (const values of [null, [], [3, , 1], [1, NaN], [Infinity], [null], ['2'], {length:4194305}]) {
    assert.throws(() => createSeriesChart(values), RangeError);
  }
  for (const domain of [null, [], [1], [0, 1, 2], [1, 1], [2, 1], [NaN, 1], [0, Infinity],
    [-Number.MAX_VALUE, Number.MAX_VALUE]]) {
    assert.throws(() => createSeriesChart([1], {domain}), RangeError);
  }
  const chart = createSeriesChart([1, 3, 2]);
  const before = chart.geometry(100);
  const cursor = chart.read(1);
  for (const index of [-1, .25, 3, NaN, '1']) {
    assert.throws(() => chart.read(index), RangeError);
    assert.throws(() => chart.update(index, 42), RangeError);
  }
  for (const bad of [NaN, Infinity, -Infinity, '1', null]) {
    assert.throws(() => chart.update(1, bad), RangeError);
    assert.throws(() => chart.at(bad), RangeError);
    assert.throws(() => chart.geometry(bad), RangeError);
  }
  for (const bad of [0, -1]) assert.throws(() => chart.geometry(bad), RangeError);
  assert.equal(cursor.index, 1);
  assert.equal(cursor.value, 3);
  assert.equal(chart.geometry(100), before);
  chart.dispose();
});

test('dispose disconnects every entry point including the cached sample and geometry', () => {
  const chart = createSeriesChart([0, 1]);
  const cursor = chart.read(0);
  chart.geometry(10);
  chart.dispose();
  chart.dispose();
  for (const operation of [
    () => chart.read(0), () => chart.at(1), () => chart.geometry(10), () => chart.update(0, 1)
  ]) assert.throws(operation, /disposed/);
  assert.equal(cursor.value, 0);
});

test('a streamed window is atomic and retains its buffers and cursor', () => {
  const chart = createSeriesChart([3, 7, 1, 9]);
  const cursor = chart.read(1), vector = cursor.position;
  const path = chart.geometry(300);
  assert.throws(() => chart.replace([2, 3, 7, NaN]), RangeError);
  assert.throws(() => chart.replace([2]), RangeError);
  assert.equal(chart.read(1).value, 7);
  assert.equal(chart.replace([3, 7, 1, 9]), false);
  assert.equal(chart.geometry(300), path);
  assert.equal(chart.replace(new Float64Array([-2, 2, 5, 10])), true);
  assert.equal(chart.read(1), cursor);
  assert.equal(cursor.position, vector);
  assert.equal(cursor.value, 2);
  assert.equal(chart.geometry(300).low, -2);
  assert.equal(chart.geometry(300).high, 10);
  chart.dispose();
  assert.throws(() => chart.replace([0,0,0,0]), /disposed/);
});
