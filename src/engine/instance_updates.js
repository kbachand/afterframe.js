import {Sphere} from './math.js';
import {floatStorage} from './fiber.js';

// Versions belong to the attribute, even if several writers share a mesh.
// After upload the vertex store clears its ranges without changing its version.
const queued = new WeakMap();
const limit = 16;

function valid(a, width, capacity) {
  return a?.isInstancedBufferAttribute && a.meshPerAttribute === 1 && !a.normalized &&
    a.itemSize === width && a.count === capacity && a.array instanceof Float32Array &&
    a.array.length === capacity * width && Array.isArray(a.updateRanges);
}

function channel(attribute, mergeGap, linked) {
  return {
    attribute, array: attribute.array, width: attribute.itemSize, mergeGap,
    // One small lookup per instance. Allocate and reuse snapshots only for
    // the high-water mark of rows touched between two flushes.
    indices: linked ? null : new Uint32Array(attribute.count), rows: [], size: 0,
    spans: new Float64Array(2 * (limit + 1)), used: 0
  };
}

function component(value) {
  if (typeof value !== 'number') throw new TypeError('Expected a numeric instance component');
  const rounded = Math.fround(value);
  if (!Number.isFinite(rounded)) throw new RangeError('Instance component must fit in a finite float32');
  return rounded;
}

function write(c, index, column, value) {
  const offset = index * c.width + column, previous = c.array[offset];
  if (Object.is(previous, value)) return false;
  let id = c.indices[index];
  if (!id) {
    id = c.indices[index] = ++c.size;
    const row = c.rows[id - 1] ??= {before: new Float32Array(c.width)};
    row.index = index;
    row.version = c.attribute.version;
    row.mask = 0;
  }
  const row = c.rows[id - 1], bit = 1 << column;
  if (!(row.mask & bit)) {
    row.before[column] = previous;
    row.mask |= bit;
  }
  c.array[offset] = value;
  return true;
}

// Insert a half-open scalar span into a sorted union. If there are too many
// separate regions, fill the cheapest gap to bound the number of GPU calls.
function include(c, start, end) {
  const spans = c.spans;
  // Consecutive rows commonly extend the last span without a search.
  let i = 0;
  if (c.used && start >= spans[c.used - 2]) {
    if (start <= spans[c.used - 1] + c.mergeGap) {
      if (end > spans[c.used - 1]) spans[c.used - 1] = end;
      return;
    }
    i = c.used;
  } else {
    while (i < c.used && spans[i + 1] + c.mergeGap < start) i += 2;
  }
  let j = i;
  while (j < c.used && spans[j] <= end + c.mergeGap) {
    start = Math.min(start, spans[j]);
    end = Math.max(end, spans[j + 1]);
    j += 2;
  }
  if (j !== i + 2 && j < c.used) spans.copyWithin(i + 2, j, c.used);
  spans[i] = start;
  spans[i + 1] = end;
  c.used += 2 - (j - i);
  if (c.used > 2 * limit) {
    let gap = 1;
    for (let k = 3; k < c.used - 1; k += 2) {
      if (spans[k + 1] - spans[k] < spans[gap + 1] - spans[gap]) gap = k;
    }
    spans.copyWithin(gap, gap + 2, c.used);
    c.used -= 2;
  }
}

function flushChannel(c) {
  if (!c?.size) return 0;
  if (!c.indices) {
    const count = c.size;
    queueRanges(c);
    c.used = c.size = 0;
    return count;
  }
  c.used = 0;
  let count = 0;
  for (let i = 0; i < c.size; i++) {
    const {index, before, mask, version} = c.rows[i], offset = index * c.width;
    // Another writer may have flushed an intermediate value. In that case
    // undoing our own edit still needs to reach the GPU.
    const intervening = version !== c.attribute.version;
    c.indices[index] = 0;
    // Visit only the written components. Translation edits typically touch
    // three entries near the end of a sixteen-component matrix.
    let start = -1, end = 0;
    for (let pending = mask; pending; pending &= pending - 1) {
      const j = 31 - Math.clz32(pending & -pending);
      if (!intervening && Object.is(before[j], c.array[offset + j])) continue;
      if (start < 0 || end !== j) {
        if (start >= 0) include(c, offset + start, offset + end);
        start = j;
      }
      end = j + 1;
      count++;
    }
    if (start >= 0) include(c, offset + start, offset + end);
  }
  c.size = 0;
  if (!count) return 0;
  queueRanges(c);
  return count;
}

function queueRanges(c) {
  const a = c.attribute, ranges = a.updateRanges;
  let state = queued.get(a);
  if (!state) queued.set(a, state = {version: 0, pool: []});
  // A version bump without explicit ranges can mean a pending full upload.
  // Preserve it, even on first connection to an externally edited attribute.
  if (!ranges.length && state.version !== a.version) include(c, 0, c.array.length);
  for (const {start, count} of ranges) if (count > 0) include(c, start, start + count);
  for (let i = 0; i < c.used; i += 2) {
    const range = state.pool[i / 2] ??= {};
    range.start = c.spans[i];
    range.count = c.spans[i + 1] - range.start;
    ranges[i / 2] = range;
  }
  ranges.length = c.used / 2;
  a.needsUpdate = true;
  state.version = a.version;
}

// The staged vectors and streams are finite float32s. Their bit patterns
// preserve signed zero and let a single set of three loads serve every row.
function words(array) {
  const {buffer, start, end} = floatStorage(array);
  return new Uint32Array(buffer, start, (end - start) / 4);
}

// The connector finishes collecting destinations after linking a writer.
// Discover sequential groups once, on the first sample.
function sequential(indices) {
  return indices.length >= 8 && indices.every((v, i) => v === indices[0] + i);
}

function linkTriples(c, values, indices, invalidate) {
  const data = c.words ??= words(c.array), source = words(values);
  const stride = c.width, column = invalidate ? 12 : 0;
  let dense;
  return () => {
    dense ??= stride - 3 <= c.mergeGap && sequential(indices);
    const x = source[0], y = source[1], z = source[2];
    let i = 0;
    if (dense) {
      const first = indices[0], stop = first + indices.length;
      let index = first, base = first * stride + column;
      while (index < stop && data[base] === x && data[base + 1] === y && data[base + 2] === z) {
        index++; base += stride;
      }
      if (index === stop) return;
      // Consecutive complete writes join without an intervening range.
      // For insertions before the tail preserve the bounded union order.
      if (!c.used || base >= c.spans[c.used - 2]) {
        const start = base, at = index;
        while (index < stop && data[base] !== x && data[base + 1] !== y && data[base + 2] !== z) {
          data[base] = x;
          data[base + 1] = y;
          data[base + 2] = z;
          if (invalidate) invalidate(index);
          index++; base += stride;
        }
        if (index !== at) {
          include(c, start, base - stride + 3);
          c.size += (index - at) * 3;
        }
      }
      i = index - first;
    }
    for (; i < indices.length; i++) {
      const index = indices[i], base = index * stride + column;
      const dx = data[base] !== x, dy = data[base + 1] !== y, dz = data[base + 2] !== z;
      if (!(dx || dy || dz)) continue;
      if (dx) data[base] = x;
      if (dy) data[base + 1] = y;
      if (dz) data[base + 2] = z;
      c.size += dx + dy + dz;
      // Preserve a clean middle component on a sparse custom attribute.
      if (dx && !dy && dz) {
        include(c, base, base + 1);
        include(c, base + 2, base + 3);
      } else include(c, base + (dx ? 0 : dy ? 1 : 2), base + (dz ? 3 : dy ? 2 : 1));
      if (invalidate) invalidate(index);
    }
  };
}

// A node fiber validates all owners and inputs before writing. It also
// reserves each row exactly once. No row can be reverted later in a sample,
// so record the final upload intervals directly instead of saving old rows.
function linkRows(c, input, indices, invalidate) {
  const {array, width: stride} = c, width = input.width, column = invalidate ? 12 : 0;
  let dense;
  if (width === 1) return () => {
    const value = Math.fround(input.value);
    dense ??= sequential(indices);
    if (dense && (!c.used || indices[0] >= c.spans[c.used - 2])) {
      const end = indices[0] + indices.length;
      let at = indices[0];
      while (at < end) {
        if (Object.is(array[at], value)) { at++; continue; }
        const start = at;
        do { array[at++] = value; } while (at < end && !Object.is(array[at], value));
        c.size += at - start;
        include(c, start, at);
      }
      return;
    }
    for (let i = 0; i < indices.length; i++) {
      const at = indices[i];
      if (Object.is(array[at], value)) continue;
      array[at] = value;
      c.size++;
      include(c, at, at + 1);
    }
  };
  const values = input.value;
  if (width === 3) return linkTriples(c, values, indices, invalidate);
  return () => {
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i], base = index * stride + column;
      let start = -1, changed = false;
      for (let j = 0; j < width; j++) {
        const value = values[j];
        if (!Object.is(array[base + j], value)) {
          array[base + j] = value;
          changed = true;
          c.size++;
          if (start < 0) start = base + j;
        } else if (start >= 0) {
          include(c, start, base + j);
          start = -1;
        }
      }
      if (start >= 0) include(c, start, base + width);
      if (changed && invalidate) invalidate(index);
    }
  };
}

// Internal to the scene connector. Standalone editors retain validation on
// each call and continue to support arbitrary write order and reversions.
export function createFiberUpdates(owner, mesh = false) {
  return mesh ? instanceEdits(owner, true, 15, true) : attributeEdits(owner, 0, true);
}

// Custom shader channels use the same deferred range union as mesh matrices.
// Keep a stable view until disposal. Values are checked before changing a row.
export function createAttributeUpdates(attribute, {mergeGap = 0} = {}) {
  return attributeEdits(attribute, mergeGap, false);
}

function attributeEdits(attribute, mergeGap, linked) {
  const width = attribute?.itemSize, count = attribute?.count;
  function validLayout() {
    return attribute?.isBufferAttribute && attribute.itemSize === width && attribute.count === count &&
      attribute.array instanceof Float32Array && attribute.array.length === count * width &&
      attribute.array.buffer instanceof ArrayBuffer && !attribute.normalized && Array.isArray(attribute.updateRanges);
  }
  if (!Number.isSafeInteger(mergeGap) || mergeGap < 0 || !Number.isSafeInteger(width) || width < 1 ||
      width > 4 || !Number.isSafeInteger(count) || count < 0 || !validLayout()) {
    throw new TypeError('Expected a float32 scalar or vector attribute and a nonnegative component gap');
  }
  const {start, end} = floatStorage(attribute.array);
  if (end - start !== count * width * 4) throw new TypeError('Invalid attribute storage');
  let slots = channel(attribute, mergeGap, linked);
  const scratch = linked ? null : new Float32Array(width);
  function validate() {
    if (!slots) throw new Error('Attribute updates are disposed');
    if (!validLayout() || slots.array !== attribute.array) throw new Error('Attribute storage changed. Reconnect the updater');
    return api;
  }
  function dispose() {
    if (slots?.size && validLayout() && slots.array === attribute.array) flushChannel(slots);
    slots = attribute = null;
  }
  const api = linked ? {
    validate, dispose,
    link(input, indices) { return linkRows(slots, input, indices); },
    flush() { return flushChannel(slots); }
  } : {
    validate,
    set(index, value) {
      validate();
      if (!Number.isSafeInteger(index) || index < 0 || index >= count) throw new RangeError('Index outside attribute capacity');
      if (width === 1) scratch[0] = component(value);
      else {
        if (value?.length !== width) throw new TypeError('Unexpected vector width');
        for (let j = 0; j < width; j++) scratch[j] = component(value[j]);
      }
      for (let j = 0; j < width; j++) write(slots, index, j, scratch[j]);
      return api;
    },
    flush() { validate(); return flushChannel(slots); },
    dispose
  };
  return api;
}

// Writes are immediately readable on the mesh. Flush before rendering.
// Indices address allocated capacity, including the temporarily hidden suffix.
export function createInstanceUpdates(mesh, {expandBounds = false, mergeGap = 0} = {}) {
  return instanceEdits(mesh, expandBounds, mergeGap, false);
}

function axisLengthSquared(a, i) {
  return a[i] * a[i] + a[i + 1] * a[i + 1] + a[i + 2] * a[i + 2];
}

// Same center projection and maximum column scale as Sphere.applyMatrix4,
// operating directly on one packed instance without copying all 16 floats.
function transformedSphere(out, base, a, i) {
  const {x, y, z} = base.center;
  const w = 1 / (x * a[i + 3] + y * a[i + 7] + z * a[i + 11] + a[i + 15]);
  out.center.set(
    (x * a[i] + y * a[i + 4] + z * a[i + 8] + a[i + 12]) * w,
    (x * a[i + 1] + y * a[i + 5] + z * a[i + 9] + a[i + 13]) * w,
    (x * a[i + 2] + y * a[i + 6] + z * a[i + 10] + a[i + 14]) * w
  );
  out.radius = base.radius * Math.sqrt(Math.max(axisLengthSquared(a, i),
    axisLengthSquared(a, i + 4), axisLengthSquared(a, i + 8)));
}

function instanceEdits(mesh, expandBounds, mergeGap, linked) {
  if (!Number.isSafeInteger(mergeGap) || mergeGap < 0 || typeof expandBounds !== 'boolean') {
    throw new TypeError('Expected a nonnegative component gap and boolean expandBounds');
  }
  const capacity = mesh?.instanceMatrix?.count;
  if (!mesh?.isInstancedMesh || mesh.isInstanceCell || !Number.isSafeInteger(capacity) || capacity < 0 ||
      !valid(mesh.instanceMatrix, 16, capacity) || (mesh.instanceColor && !valid(mesh.instanceColor, 3, capacity))) {
    throw new TypeError('Expected a writable InstancedMesh with float32 matrices and optional RGB colors');
  }
  floatStorage(mesh.instanceMatrix.array);
  if (mesh.instanceColor) floatStorage(mesh.instanceColor.array);
  let matrices = channel(mesh.instanceMatrix, mergeGap, linked);
  let colors = mesh.instanceColor ? channel(mesh.instanceColor, mergeGap, linked) : null;
  if (colors && colors.array.buffer === matrices.array.buffer &&
      colors.array.byteOffset < matrices.array.byteOffset + matrices.array.byteLength &&
      matrices.array.byteOffset < colors.array.byteOffset + colors.array.byteLength) {
    throw new TypeError('Instance colors and matrices must not overlap');
  }
  const scratch = linked ? null : new Float32Array(16);
  const extent = expandBounds ? new Sphere() : null;
  let previousCount = mesh.count;

  function invalidate(index) {
    mesh.boundingBox = null;
    const base = mesh.geometry?.boundingSphere;
    if (!expandBounds || !base || !mesh.boundingSphere || mesh.count !== previousCount) {
      mesh.boundingSphere = null;
      return;
    }
    if (index >= mesh.count) return;
    transformedSphere(extent, base, matrices.array, index * 16);
    // Avoid constructing both endpoints of a diameter for fully enclosed
    // instances. Near a boundary, including at large world coordinates, let
    // Sphere.union resolve the exact rounding and growth as usual.
    const bound = mesh.boundingSphere, center = bound.center;
    const margin = 32 * Number.EPSILON * (Math.abs(center.x) + Math.abs(center.y) + Math.abs(center.z) + bound.radius);
    const room = bound.radius - extent.radius - margin;
    if (room > 0 && center.distanceToSquared(extent.center) < room * room) return;
    bound.union(extent);
  }

  function current(c, a) {
    return c ? a === c.attribute && a.array === c.array && valid(a, c.width, capacity) : a == null;
  }
  function validate() {
    if (!mesh) throw new Error('Instance updates are disposed');
    if (!Number.isSafeInteger(mesh.count) || mesh.count < 0 || mesh.count > capacity ||
        !current(matrices, mesh.instanceMatrix) || !current(colors, mesh.instanceColor)) {
      throw new Error('Instance storage changed. Reconnect the updater');
    }
    return api;
  }
  function check(index) {
    validate();
    if (!Number.isSafeInteger(index) || index < 0 || index >= capacity) throw new RangeError('Index outside instance capacity');
  }
  // Validate every component before any writes, including when a range
  // crosses the visible instance count. Overlapping source and destination
  // views read the original vectors, even for a forward in-place shift.
  function setTriples(target, first, values, column) {
    validate();
    if (!target) throw new TypeError('Initialize instanceColor before connecting');
    const {buffer, start, end} = floatStorage(values);
    const count = (end - start) / 12;
    if (!Number.isSafeInteger(first) || first < 0 || !Number.isInteger(count) ||
        count < 1 || first + count > capacity) throw new RangeError('Expected complete xyz or RGB rows within capacity');
    const length = count * 3;
    for (let i = 0; i < length; i++) {
      if (!Number.isFinite(values[i])) throw new RangeError('Instance component must fit in a finite float32');
    }
    const dest = floatStorage(target.array);
    const data = buffer === dest.buffer && start < dest.end && dest.start < end
      ? new Float32Array(buffer, start, length).slice() : values;
    for (let j = 0, index = first; j < length; j += 3, index++) {
      let moved = write(target, index, column, data[j]);
      moved = write(target, index, column + 1, data[j + 1]) || moved;
      moved = write(target, index, column + 2, data[j + 2]) || moved;
      if (column && moved) invalidate(index);
    }
    return api;
  }
  function flush() {
    if (!linked) validate();
    if (mesh.count !== previousCount) {
      mesh.boundingBox = mesh.boundingSphere = null;
      previousCount = mesh.count;
    }
    return flushChannel(matrices) + flushChannel(colors);
  }
  function dispose() {
    if (!mesh) return;
    mesh.removeEventListener('dispose', dispose);
    try {
      // A detached buffer must not dirty its replacement or prevent other
      // resource owners from receiving the mesh disposal event.
      if (matrices.size && current(matrices, mesh.instanceMatrix)) flushChannel(matrices);
      if (colors?.size && current(colors, mesh.instanceColor)) flushChannel(colors);
    } finally {
      mesh = matrices = colors = null;
    }
  }
  const api = linked ? {
    validate, flush, dispose,
    link(input, indices, property) {
      return property === 'color' ? linkRows(colors, input, indices) : linkRows(matrices, input, indices, invalidate);
    }
  } : {
    validate, flush, dispose,
    setPositions(first, xyz) { return setTriples(matrices, first, xyz, 12); },
    setColors(first, rgb) { return setTriples(colors, first, rgb, 0); },
    setPosition(index, x, y, z) {
      check(index);
      x = component(x); y = component(y); z = component(z);
      let moved = write(matrices, index, 12, x);
      moved = write(matrices, index, 13, y) || moved;
      moved = write(matrices, index, 14, z) || moved;
      if (moved) invalidate(index);
      return api;
    },
    setColor(index, r, g, b) {
      check(index);
      if (!colors) throw new TypeError('Initialize instanceColor before connecting');
      r = component(r); g = component(g); b = component(b);
      write(colors, index, 0, r);
      write(colors, index, 1, g);
      write(colors, index, 2, b);
      return api;
    },
    setMatrixAt(index, matrix) {
      check(index);
      const values = matrix?.elements ?? matrix;
      if (values?.length !== 16) throw new TypeError('Expected 16 column-major matrix components');
      for (let i = 0; i < 16; i++) scratch[i] = component(values[i]);
      let changed = false;
      for (let i = 0; i < 16; i++) changed = write(matrices, index, i, scratch[i]) || changed;
      if (changed) invalidate(index);
      return api;
    }
  };
  validate();
  mesh.addEventListener('dispose', dispose);
  return api;
}
