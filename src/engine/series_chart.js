import {createFiber} from './fiber.js';

// The tree stores indices rather than rounded measurements. At any zoom level
// emit a bucket's low and high in time order, plus the two ends of the trace.
export function createSeriesChart(values, {domain} = {}) {
  const n = values?.length;
  if (!Number.isInteger(n) || n < 1 || n > 4194304) throw new RangeError('Expected 1 to 4194304 samples');
  const fixed = domain !== undefined;
  if (fixed && domain?.length !== 2) throw new RangeError('Expected a two-value domain');
  let [low, high] = fixed ? domain : [0, 1];
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low || !Number.isFinite(high - low)) {
    throw new RangeError('Expected an increasing finite domain');
  }
  const size = 2 ** Math.ceil(Math.log2(n));
  let data = new Float64Array(n), staging;
  let minima = new Int32Array(2 * size), maxima = new Int32Array(2 * size);
  function validate(value) {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_VALUE / 2) throw new RangeError('Invalid chart value');
    return value;
  }
  for (let i = 0; i < size; i++) {
    if (i < n) data[i] = validate(values[i]);
    minima[size + i] = maxima[size + i] = Math.min(i, n - 1);
  }
  function combine(parent) {
    const a = 2 * parent, b = a + 1;
    minima[parent] = data[minima[a]] <= data[minima[b]] ? minima[a] : minima[b];
    maxima[parent] = data[maxima[a]] > data[maxima[b]] ? maxima[a] : maxima[b];
  }
  for (let i = size - 1; i; i--) combine(i);
  function scale() {
    if (fixed) return;
    low = Math.min(0, data[minima[1]]);
    high = Math.max(0, data[maxima[1]]);
    if (low === high) high = 1;
  }
  scale();
  const x = i => n > 1 ? i / (n - 1) : .5;
  const y = v => v <= low ? 1 : v >= high ? 0 : (high - v) / (high - low);
  const cell = {value: 0}, point = {value: new Float32Array(2)};
  const cursor = {index: -1, value: 0, position: point.value};
  const fiber = createFiber({
    trackNames: ['value', 'x', 'y'],
    fibers: [{track: 'value', slot: 'value'}, {tracks: ['x', 'y'], slot: 'position'}],
    sample(i, out) {
      out.value = data[i]; out.x = x(i); out.y = y(data[i]);
      return out;
    }
  }, {value: cell, position: point});
  let stride = 0, cached, disposed = false;
  function alive() {
    if (disposed) throw new Error('Chart is disposed');
  }
  function check(i) {
    alive();
    if (!Number.isInteger(i) || i < 0 || i >= n) throw new RangeError('Invalid sample index');
  }
  function read(i) {
    check(i);
    if (cursor.index !== i) {
      fiber.sample(i);
      cursor.index = i;
      cursor.value = cell.value;
    }
    return cursor;
  }
  function update(i, value) {
    check(i);
    if (Object.is(data[i], validate(value))) return false;
    data[i] = value;
    for (let p = (size + i) >> 1; p; p >>= 1) combine(p);
    scale();
    cursor.index = -1;
    cached = undefined;
    return true;
  }
  // A new slice of a field or a batched stream can replace the window in
  // linear time. Validate into reusable scratch before publishing any values.
  function replace(samples) {
    alive();
    if (samples?.length !== n) throw new RangeError('Window size changed');
    staging ??= new Float64Array(n);
    let changed = false;
    for (let i = 0; i < n; i++) {
      staging[i] = validate(samples[i]);
      if (!Object.is(data[i], staging[i])) changed = true;
    }
    if (!changed) return false;
    const old = data;
    data = staging;
    staging = old;
    for (let i = size - 1; i; i--) combine(i);
    scale();
    cursor.index = -1;
    cached = undefined;
    return true;
  }
  function geometry(width) {
    alive();
    if (!(width > 0 && Number.isFinite(width))) throw new RangeError('Expected a positive viewport width');
    const columns = Math.max(1, Math.floor(width));
    const step = n <= columns ? 1 : 2 ** Math.ceil(Math.log2(n / columns));
    if (cached && step === stride) return cached;
    stride = step;
    const indices = [];
    const add = i => { if (indices[indices.length - 1] !== i) indices.push(i); };
    add(0);
    if (step === 1) {
      for (let i = 1; i < n; i++) add(i);
    } else {
      for (let i = size / step, end = i + Math.ceil(n / step); i < end; i++) {
        const a = minima[i], b = maxima[i];
        add(Math.min(a, b)); add(Math.max(a, b));
      }
      add(n - 1);
    }
    const xy = new Float32Array(indices.length * 2);
    for (let k = 0; k < indices.length; k++) {
      const i = indices[k];
      xy[2*k] = x(i) * 1000;
      xy[2*k+1] = y(data[i]) * 100;
    }
    const line = trace(xy, step === 1);
    const zero = round(y(0) * 100);
    const area = line + 'L1000 ' + zero + 'H0Z';
    cached = {line, area, indices, xy, low, high};
    return cached;
  }
  return {
    length: n, update, replace, read, geometry,
    at(t) {
      if (!Number.isFinite(t)) throw new RangeError('Invalid pointer coordinate');
      return read(Math.round(Math.max(0, Math.min(1, t)) * (n - 1)));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      data = staging = minima = maxima = cached = undefined;
      fiber.dispose();
    }
  };
}

const round = v => Math.round(v * 10000) / 10000;

// Shape-preserving cubic Hermite interpolation. The derivative vanishes at
// reversals, so a path can't invent peaks between measurements. Reduced
// traces use straight segments to avoid implying detail in unresolved bins.
function trace(p, smooth) {
  if (p.length === 2) return 'M0 ' + round(p[1]) + 'H1000';
  let d = 'M0 ' + round(p[1]);
  let slope = p[3] - p[1];
  for (let i = 2; i < p.length; i += 2) {
    if (smooth) {
      const a = p[i+1] - p[i-1], b = i + 2 < p.length ? p[i+3] - p[i+1] : a;
      const next = a * b > 0 ? 2 * a * b / (a + b) : 0;
      const dx = (p[i] - p[i-2]) / 3;
      d += 'C' + round(p[i-2]+dx) + ' ' + round(p[i-1]+slope/3) + ' ' +
        round(p[i]-dx) + ' ' + round(p[i+1]-next/3) + ' ';
      slope = next;
    } else d += 'L';
    d += round(p[i]) + ' ' + round(p[i+1]);
  }
  return d;
}
