import {BufferAttribute, BufferGeometry} from './geometry_buffers.js';
import {Box3, Color, Sphere, Vector3} from './math.js';
import {DynamicDrawUsage} from './constants.js';

const spectrum = [0x19164d, 0x3148ba, 0x168cd4, 0x15d1d2, 0x7af5c4, 0xffed9c];

function palette(colors) {
  if (!Array.isArray(colors) || colors.length < 2) throw new TypeError('Expected at least two colors');
  return Array.from(colors, value => {
    if (!(Number.isInteger(value) && value >= 0 && value <= 0xffffff) &&
        !(typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value))) {
      throw new TypeError('Expected a 24-bit sRGB number or #rrggbb color');
    }
    return new Color(value);
  });
}

function surfaceIndex(Index, columns, rows) {
  const order = new Index(6 * (columns - 1) * (rows - 1));
  let p = 0;
  for (let row = 0; row < rows - 1; row++) {
    for (let x = 0; x < columns - 1; x++) {
      const a = row * columns + x, b = a + columns;
      order[p++] = a; order[p++] = b; order[p++] = a + 1;
      order[p++] = b; order[p++] = b + 1; order[p++] = a + 1;
    }
  }
  return order;
}

// WebGL 2 primitive restart separates the strips in a single Line draw.
// Keep boundary strips and every sample along a strip, even on a coarse grid.
function gridIndex(Index, columns, rows, step) {
  const nx = Math.ceil((columns - 1) / step) + 1;
  const nz = Math.ceil((rows - 1) / step) + 1;
  const order = new Index(nx * (rows + 1) + nz * (columns + 1) - 1);
  let p = 0;
  for (let i = 0; i < nz; i++) {
    if (i) order[p++] = -1;
    const start = Math.min(i * step, rows - 1) * columns;
    for (let j = 0; j < columns; j++) order[p++] = start + j;
  }
  for (let i = 0; i < nx; i++) {
    order[p++] = -1;
    const start = Math.min(i * step, columns - 1);
    for (let j = 0; j < rows; j++) order[p++] = start + j * columns;
  }
  return order;
}

// Coalesce edits made between draws. The vertex store clears ranges on upload.
function publish(attribute, first, end) {
  const start = first * 3, limit = end * 3, range = attribute.updateRanges[0];
  if (range) {
    const previousEnd = range.start + range.count;
    range.start = Math.min(range.start, start);
    range.count = Math.max(previousEnd, limit) - range.start;
  } else {
    attribute.addUpdateRange(start, limit - start);
    // The vertex store patches only the revision following its last upload.
    // Keep intervening edits in one range until a renderer consumes it.
    attribute.needsUpdate = true;
  }
}

/**
 * A row-major scalar field on the XZ plane. Height and color share a fixed
 * clamped domain. valueAt retains the unscaled number for accurate labels.
 * Attach geometry to a vertex-colored Mesh and the optional grid to a Line.
 */
export function createHeightField({
  columns, rows, values, width = 2, depth = 2, height = 1,
  domain = [0, 1], colors = spectrum, gridStep = 1
}) {
  const count = rows * columns;
  if (!Number.isSafeInteger(columns) || !Number.isSafeInteger(rows) ||
      columns < 2 || rows < 2 || count > 0xffffffff / 6) {
    throw new RangeError('Expected a rectangular field of at least 2 × 2 samples');
  }
  if (!Number.isSafeInteger(gridStep) || gridStep < 0) throw new RangeError('Invalid grid step');
  for (const size of [width, depth, height]) {
    if (!Number.isFinite(size) || !Number.isFinite(Math.fround(size)) || Math.fround(size) <= 0) {
      throw new RangeError('Expected positive finite field dimensions');
    }
  }
  if (!Math.fround(width / (columns - 1) / 2) || !Math.fround(depth / (rows - 1) / 2)) {
    throw new RangeError('Field spacing is too small');
  }
  const lo = domain?.[0], hi = domain?.[1];
  if (domain?.length !== 2 || !Number.isFinite(lo) || !Number.isFinite(hi) ||
      !(hi > lo) || !Number.isFinite(hi - lo)) {
    throw new RangeError('Expected an increasing finite domain');
  }
  if (values?.length !== count) throw new RangeError('Expected one value per grid point');
  const stops = palette(colors);
  const Index = count > 65535 ? Uint32Array : Uint16Array;
  const position = new BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
  const normal = new BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
  const color = new BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
  const uv = new BufferAttribute(new Float32Array(count * 2), 2);
  const geometry = new BufferGeometry().setIndex(surfaceIndex(Index, columns, rows))
    .setAttribute('position', position).setAttribute('normal', normal)
    .setAttribute('color', color).setAttribute('uv', uv);
  const grid = gridStep ? new BufferGeometry().setAttribute('position', position)
    .setIndex(gridIndex(Index, columns, rows, gridStep)) : null;

  const xyz = position.array;
  for (let row = 0; row < rows; row++) {
    for (let x = 0; x < columns; x++) {
      const i = row * columns + x, u = x / (columns - 1), v = row / (rows - 1);
      xyz[3*i] = (u - .5) * width;
      xyz[3*i+2] = (v - .5) * depth;
      uv.array[2*i] = u;
      uv.array[2*i+1] = v;
    }
  }
  const box = geometry.boundingBox = new Box3();
  const sphere = geometry.boundingSphere = new Sphere();
  if (grid) { grid.boundingBox = box; grid.boundingSphere = sphere; }

  const dx = width / (columns - 1), dz = depth / (rows - 1);
  const normalize = value => value <= lo ? 0 : value >= hi ? 1 : (value - lo) / (hi - lo);
  let current = new Float64Array(count), staging = new Float64Array(count);
  let disposed = false, initialized = false;

  function update(samples) {
    if (disposed) throw new Error('Height field disposed');
    if (samples?.length !== count) throw new RangeError('Expected one value per grid point');
    // Stage the complete input before changing any vertex or probe.
    let first = count, end = 0, min = Infinity, max = -Infinity;
    for (let i = 0; i < count; i++) {
      const value = samples[i];
      if (!Number.isFinite(value)) throw new TypeError('Expected finite numeric samples');
      staging[i] = value;
      if (value < min) min = value;
      if (value > max) max = value;
      if (!initialized || !Object.is(current[i], value)) {
        if (i < first) first = i;
        end = i + 1;
      }
    }
    if (end === 0) return false;
    const previous = current;
    current = staging;
    staging = previous;
    for (let i = first; i < end; i++) {
      const t = normalize(current[i]);
      xyz[i*3+1] = t * height;
      const at = t * (stops.length - 1), left = Math.min(Math.floor(at), stops.length - 2);
      const a = stops[left], b = stops[left + 1], mix = at - left;
      color.array[3*i] = a.r + (b.r - a.r) * mix;
      color.array[3*i+1] = a.g + (b.g - a.g) * mix;
      color.array[3*i+2] = a.b + (b.b - a.b) * mix;
    }
    // Central differences keep lighting independent of the triangle diagonal.
    // Normals one sample beyond each changed height are affected as well.
    const from = Math.max(0, first - columns), to = Math.min(count, end + columns);
    for (let i = from; i < to; i++) {
      const x = i % columns;
      const l = x ? i - 1 : i, r = x + 1 < columns ? i + 1 : i;
      const b = i < columns ? i : i - columns, f = i + columns < count ? i + columns : i;
      const nx = (xyz[l*3+1] - xyz[r*3+1]) / ((r - l) * dx);
      const nz = (xyz[b*3+1] - xyz[f*3+1]) / (b === i || f === i ? dz : 2 * dz);
      const inv = 1 / Math.sqrt(nx*nx + 1 + nz*nz);
      normal.array[i*3] = nx * inv;
      normal.array[i*3+1] = inv;
      normal.array[i*3+2] = nz * inv;
    }
    box.min.set(xyz[0], Math.fround(normalize(min) * height), xyz[2]);
    box.max.set(xyz[xyz.length-3], Math.fround(normalize(max) * height), xyz[xyz.length-1]);
    box.getBoundingSphere(sphere);
    if (initialized) {
      publish(position, first, end);
      publish(color, first, end);
      publish(normal, from, to);
    }
    initialized = true;
    return true;
  }

  function index(column, row) {
    if (disposed) throw new Error('Height field disposed');
    if (!Number.isInteger(column) || column < 0 || column >= columns ||
        !Number.isInteger(row) || row < 0 || row >= rows) throw new RangeError('Invalid field sample');
    return row * columns + column;
  }

  update(values);
  return {
    geometry, grid, columns, rows, update,
    point(column, row, target = new Vector3()) {
      return target.fromBufferAttribute(position, index(column, row));
    },
    valueAt(column, row) { return current[index(column, row)]; },
    dispose() {
      if (disposed) return;
      disposed = true;
      current = staging = null;
      geometry.dispose();
      grid?.dispose();
    }
  };
}
