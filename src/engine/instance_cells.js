import {Group, InstancedMesh, Mesh} from './graph.js';
import {Box3, Matrix4, Sphere, Vector3} from './math.js';
import {InstancedBufferAttribute} from './geometry_buffers.js';
import {MeshBasicMaterial} from './appearance.js';
import {DynamicDrawUsage, NoBlending, NormalBlending} from './constants.js';
import {clipPlanes, culled} from './lighting.js';

function checkAttribute(attribute, size, count) {
  if (!attribute?.isInstancedBufferAttribute || attribute.itemSize !== size ||
      attribute.meshPerAttribute !== 1 || !(attribute.array instanceof Float32Array) ||
      attribute.normalized || attribute.array.length < count * size) {
    throw new TypeError('Expected one float matrix and optional RGB color per instance');
  }
}

function checkSource(source, bounded) {
  if (!source?.isInstancedMesh || source.children.length || !source.matrixWorldAutoUpdate ||
      source.onBeforeRender !== Mesh.prototype.onBeforeRender ||
      source.onAfterRender !== Mesh.prototype.onAfterRender || source.customDepthMaterial) {
    throw new TypeError('Expected a leaf InstancedMesh with ordinary world updates and no draw hooks');
  }
  const {count, material: m, geometry: g} = source;
  if (!Number.isSafeInteger(count) || count < 0 || count > 0xffffffff) {
    throw new RangeError('Invalid instance count');
  }
  if (!(m?.isMeshStandardMaterial || m?.isMeshBasicMaterial || m?.isMeshNormalMaterial) ||
      m.transparent || m.transmission || !m.depthTest || !m.depthWrite ||
      (m.blending !== NormalBlending && m.blending !== NoBlending) ||
      (!bounded && m.onBeforeCompile !== MeshBasicMaterial.prototype.onBeforeCompile)) {
    throw new TypeError('Instance cells require one opaque built-in material with depth testing and writing');
  }
  const position = g?.attributes?.position;
  if (!position || position.itemSize !== 3 || !Number.isSafeInteger(position.count) || !position.count ||
      g.isInstancedBufferGeometry || Object.values(g.attributes).some(a => a.isInstancedBufferAttribute) ||
      Object.values(g.morphAttributes).some(targets => targets.length)) {
    throw new TypeError('Expected static position geometry without morphs or extra instance attributes');
  }
  checkAttribute(source.instanceMatrix, 16, count);
  if (source.instanceColor) checkAttribute(source.instanceColor, 3, count);
}

// The renderer scales a sphere by the longest world-matrix column. Under
// shear, columns can reinforce one another. Bound that extra distance by
// their pairwise dot products, updating only when the world matrix changes.
class Cell extends InstancedMesh {
  isInstanceCell = true;
  syncWorld() {
    super.syncWorld();
    const e = this.matrixWorld.elements;
    const xy = e[0] * e[4] + e[1] * e[5] + e[2] * e[6];
    const yz = e[4] * e[8] + e[5] * e[9] + e[6] * e[10];
    const zx = e[8] * e[0] + e[9] * e[1] + e[10] * e[2];
    const {x, y, z} = this.halfSize;
    const cross = Math.abs(xy) * x * y + Math.abs(yz) * y * z + Math.abs(zx) * z * x;
    const extra = cross ? 2 * cross / this.matrixWorld.getMaxScaleOnAxis() ** 2 : 0;
    this.boundingSphere.radius = Math.sqrt(x * x + y * y + z * z + extra);
  }
}

// Cache source-local boxes once, shared by all refined views. Use the
// original scanned geometry bounds, even if a geometry cache is stale.
function writeBounds(field, boxes, dst, a, k) {
  const {origin:o, half:h, displacement:d} = field;
  for (let j = 0; j < 3; j++) {
    const x = a[k+j], y = a[k+j+4], z = a[k+j+8];
    boxes[dst+j] = x*o.x + y*o.y + z*o.z + a[k+j+12];
    boxes[dst+j+3] = Math.abs(x)*h.x + Math.abs(y)*h.y + Math.abs(z)*h.z + d;
  }
}
function instanceBounds(field, ids, capacity) {
  const boxes = new Float64Array(6 * capacity);
  // Lay out boxes in cell order even when source IDs are scattered.
  let dst = 0;
  for (const [cell, source] of ids) {
    const a = cell.instanceMatrix.array;
    for (let i = 0; i < source.length; i++, dst += 6) {
      writeBounds(field, boxes, dst, a, i * 16);
    }
  }
  return boxes;
}

// Pull all six world planes into field space once. The plane tolerance
// stays in world units, including under nonuniform scale and shear.
function updatePlanes(out, planes, e) {
  let same = true;
  for (let i = 0; i < 6; i++) {
    const p = planes[i], k = i * 8;
    for (let j = 0; j < 4; j++) {
      const offset = j * 4;
      const value = p[0]*e[offset] + p[1]*e[offset+1] + p[2]*e[offset+2] + p[3]*e[offset+3];
      if (out[k+j] !== value) same = false;
      out[k+j] = value;
      if (j < 3) out[k+j+4] = Math.abs(value);
    }
    const epsilon = 1e-6 * p[4];
    if (out[k+7] !== epsilon) same = false;
    out[k+7] = epsilon;
  }
  return same;
}

// Cache a slightly wider frustum during translation. Reuse requires the
// same plane normals and tolerance, and a containing offset for every
// plane. Rotation, projection or scale changes fall back to a fresh test.
class TranslationCache {
  current = new Float64Array(48);
  padded = false;

  constructor(margin) { this.margin = margin; }

  update(local, planes, same, refining, prior, quiet) {
    const current = this.current;
    if (same && refining === prior && !(this.padded && quiet === 3)) return true;
    let parallel = !same && refining && prior, contains = true;
    for (let k = 0; parallel && k < 48; k += 8) {
      parallel = current[k] === local[k] && current[k+1] === local[k+1] &&
        current[k+2] === local[k+2] && current[k+7] === local[k+7];
      if (!(current[k+3] <= local[k+3])) contains = false;
    }
    if (parallel && contains) return true;
    local.set(current);
    this.padded = parallel;
    if (parallel) {
      for (let i = 0; i < 6; i++) local[i*8+3] += this.margin * planes[i][4];
    }
    return false;
  }
}

// A negative result rejects a complete box. Otherwise only the planes
// crossing the parent box can possibly reject an individual instance.
function crossingPlanes(p, x, y, z, hx, hy, hz) {
  let crossing = 0;
  for (let k = 0, bit = 1; k < 48; k += 8, bit <<= 1) {
    const distance = p[k]*x + p[k+1]*y + p[k+2]*z + p[k+3];
    const radius = p[k+4]*hx + p[k+5]*hy + p[k+6]*hz;
    if (distance < -radius - p[k+7]) return -1;
    if (distance < radius) crossing |= bit;
  }
  return crossing;
}

// Most boundary boxes meet only one plane. Visit only the set bits and
// skip computing a child mask, since instances have no descendants.
function outside(p, b, k, mask) {
  while (mask) {
    const bit = 31 - Math.clz32(mask), i = bit * 8;
    const distance = p[i]*b[k] + p[i+1]*b[k+1] + p[i+2]*b[k+2] + p[i+3];
    const radius = p[i+4]*b[k+3] + p[i+5]*b[k+4] + p[i+6]*b[k+5];
    if (distance < -radius - p[i+7]) return true;
    mask ^= 1 << bit;
  }
  return false;
}

// Test up to 32 consecutive rows against one plane at a time. The plane
// coefficients stay in registers, even for cells spanning several planes.
// Bit j corresponds to row j, including the sign bit for a full block.
function visibleBits(p, b, start, count, mask) {
  let result = 0xffffffff >>> (32 - count);
  while (mask && result) {
    const bit = 31 - Math.clz32(mask), i = bit * 8;
    const x = p[i], y = p[i+1], z = p[i+2], d = p[i+3];
    const rx = p[i+4], ry = p[i+5], rz = p[i+6], epsilon = p[i+7];
    let rejected = 0;
    // An axis-aligned plane needs just one projected component. Keep the
    // comparison in plane space with the same tolerance and rounding.
    if ((x !== 0) + (y !== 0) + (z !== 0) === 1) {
      const axis = x !== 0 ? 0 : y !== 0 ? 1 : 2;
      const normal = p[i+axis], extent = p[i+axis+4];
      for (let j = 0, k = start + axis; j < count; j++, k += 6) {
        rejected |= (normal*b[k] + d < -extent*b[k+3] - epsilon) << j;
      }
    } else for (let j = 0, k = start; j < count; j++, k += 6) {
      const distance = x*b[k] + y*b[k+1] + z*b[k+2] + d;
      const radius = rx*b[k+3] + ry*b[k+4] + rz*b[k+5];
      rejected |= (distance < -radius - epsilon) << j;
    }
    result &= ~rejected;
    mask ^= 1 << bit;
  }
  return result;
}

// Fixed-size row copy avoids constructing temporary typed-array views.
function copyMatrix(dst, i, src, j) {
  dst[i] = src[j]; dst[i+1] = src[j+1]; dst[i+2] = src[j+2]; dst[i+3] = src[j+3];
  dst[i+4] = src[j+4]; dst[i+5] = src[j+5]; dst[i+6] = src[j+6]; dst[i+7] = src[j+7];
  dst[i+8] = src[j+8]; dst[i+9] = src[j+9]; dst[i+10] = src[j+10]; dst[i+11] = src[j+11];
  dst[i+12] = src[j+12]; dst[i+13] = src[j+13]; dst[i+14] = src[j+14]; dst[i+15] = src[j+15];
}

// Estimates choose a strategy only. A row is removed exclusively by its
// own conservative box test, never by another instance's sample.
class BoundaryBudget {
  sample = {};
  moving = 0;
  quiet = 0;
  evidence = 0;
  refine = false;
  cpuBusy = false;
  gpuBusy = false;

  constructor(geometry, monitor) {
    this.vertices = geometry.attributes.position.count;
    this.monitor = monitor;
  }

  choose(same) {
    const monitor = this.monitor;
    if (monitor && monitor.revision !== this.revision) {
      monitor.signals.sample(0, this.sample);
      this.revision = monitor.revision;
      const {cpuLoad, gpuValid, gpuLoad} = this.sample;
      this.cpuBusy = cpuLoad > (this.cpuBusy ? .58 : .76);
      this.gpuBusy = !!gpuValid && gpuLoad > (this.gpuBusy ? .52 : .7);
    }
    if (same) {
      // One pack can be reused indefinitely for a stationary camera.
      // Do not unpack already-refined rows just because the CPU got busy.
      if (++this.quiet >= 3 && !this.cpuBusy && !this.refine) {
        this.refine = true;
        this.evidence = 0;
      }
    } else {
      this.quiet = 0;
      this.moving++;
      if (this.cpuBusy || this.evidence <= -6) this.refine = false;
      else if (this.evidence >= 3) this.refine = true;
    }
    return this.refine;
  }

  observe(boundary, rejected) {
    if (this.cpuBusy) { this.evidence = 0; return; }
    // Require both absolute savings and enough work saved per tested row.
    // A measured GPU bottleneck lowers both thresholds. Keep hysteresis
    // around marginal changes in the camera's clipping planes.
    const threshold = this.gpuBusy ? Math.max(1024, boundary * 6) : Math.max(4096, boundary * 18);
    if (rejected * this.vertices >= threshold) this.evidence = Math.min(3, Math.max(0, this.evidence) + 1);
    else this.evidence = Math.max(-6, Math.min(0, this.evidence) - 1);
  }
}

// Keep the partition independent of any particular camera. Each view owns
// its packed buffers and can be retained across multiple passes or frames.
class CompactView {
  #views;
  #field;
  #runs;
  #ids;
  #matrix;
  #color;
  #probe;
  #planes;
  #translation;
  #budget;
  #refining;
  #ranges = [];
  #used = 0;

  constructor(owner, field, ids, capacity, views, refine, monitor, reuseMargin) {
    this.#field = field;
    this.#refining = refine === true;
    if (refine === 'auto') this.#budget = new BoundaryBudget(field.geometry, monitor);
    if (reuseMargin) this.#translation = new TranslationCache(reuseMargin);
    if (refine) {
      field.boxes ??= instanceBounds(field, ids, capacity);
      this.#planes = new Float64Array(48);
    }
    this.#views = views;
    const mesh = this.mesh = new InstancedMesh(field.geometry, field.material, capacity);
    // Copy the group transform only, never its children or parent.
    mesh.rotation.order = owner.rotation.order;
    Group.prototype.copy.call(mesh, owner, false);
    mesh.renderOrder = field.renderOrder;
    mesh.receiveShadow = field.receiveShadow;
    mesh.frustumCulled = false;
    mesh.count = 0;
    this.#matrix = mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    if (field.rgb) {
      mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage);
    }
    this.#color = mesh.instanceColor;
    this.#ids = new Uint32Array(capacity).fill(0xffffffff);
    let base = 0;
    this.#runs = Array.from(ids, ([cell, source]) => {
      const run = {cell, source, base, offset:0, count:0, tested:0, kept:0, lo:0, hi:0, cached:false};
      base += source.length * 6;
      return run;
    });
    // Reuse the renderer's exact oriented-box test, including its tolerance.
    // The cells' own world matrices belong to the detached partition.
    this.#probe = {isInstancedMesh:true, isInstanceCell:true, frustumCulled:true, matrixWorld:mesh.matrixWorld};
    mesh.addEventListener('dispose', this.#release);
    views.add(this);
  }

  sourceId(index) {
    if (this.#views && Number.isInteger(index) && index >= 0 && index < this.mesh.count) return this.#ids[index];
  }

  get refining() { return this.#refining; }

  update(camera) {
    if (!this.#views) throw new Error('Compact view has been disposed');
    if (!camera?.isCamera || typeof camera.updateWorldMatrix !== 'function') throw new TypeError('Expected a camera');
    const {mesh} = this, field = this.#field, matrix = this.#matrix, color = this.#color;
    if (mesh.instanceMatrix !== matrix || mesh.instanceColor !== color || mesh.geometry !== field.geometry ||
        mesh.material !== field.material || mesh.material.onBeforeCompile !== field.hook ||
        mesh.castShadow || mesh.frustumCulled) throw new TypeError('Incompatible compact view layout or material');
    checkSource(mesh, field.bounded);
    camera.updateWorldMatrix(true, false);
    mesh.updateWorldMatrix(true, false);
    const probe = this.#probe, planes = clipPlanes(camera, probe);
    probe.matrixWorld = mesh.matrixWorld;
    // Validate before publishing any writes. In particular an invalid count
    // must never cause a read beyond a cell's immutable source-ID array.
    for (let i = 0; i < this.#runs.length; i++) {
      const {cell, source} = this.#runs[i];
      if (!Number.isSafeInteger(cell.count) || cell.count < 0 || cell.count > source.length ||
          cell.geometry !== field.geometry || cell.material !== field.material || cell.castShadow ||
          cell.onBeforeRender !== Mesh.prototype.onBeforeRender || cell.onAfterRender !== Mesh.prototype.onAfterRender)
        throw new TypeError('Compact views require intact instance cells');
    }
    const local = this.#planes, budget = this.#budget, translation = this.#translation;
    const same = local && updatePlanes(translation ? translation.current : local, planes, mesh.matrixWorld.elements);
    const refine = budget ? budget.choose(same) : this.#refining;
    const unchanged = translation ? translation.update(local, planes, same, refine, this.#refining, budget.quiet) :
      same && refine === this.#refining;
    this.#refining = refine;
    const active = mesh.visible && mesh.material.visible && mesh.layers.test(camera.layers);
    let offset = 0, boundary = 0, rejected = 0;
    this.#used = 0;
    for (let i = 0; i < this.#runs.length; i++) {
      const run = this.#runs[i], {cell, source} = run;
      const n = cell.count;
      if (!active || !n || !cell.visible || !cell.layers.test(camera.layers)) {
        run.cached = false;
        run.count = run.tested = 0;
        continue;
      }
      let mask = 0;
      if (local) {
        if (unchanged && run.tested === n && run.offset === offset) {
          offset += run.kept;
          continue;
        }
        const c = cell.boundingSphere.center, h = cell.halfSize;
        mask = crossingPlanes(local, c.x, c.y, c.z, h.x, h.y, h.z);
        run.tested = n;
        if (mask > 0 && !refine) {
          // Stagger probes across cells. A low-discrepancy phase also
          // spreads them out when neighboring rows are spatially sorted.
          if (!same && !budget.cpuBusy && n > 1) {
            boundary += n;
            const phase = (Math.imul(budget.moving, 0x9e3779b9) + Math.imul(i, 0x3c6ef35f)) >>> 0;
            const j = Math.floor(phase * n / 0x100000000);
            if (outside(local, field.boxes, run.base + j * 6, mask)) rejected += n;
          }
          mask = 0;
        }
      } else {
        probe.boundingSphere = cell.boundingSphere;
        probe.halfSize = cell.halfSize;
        if (culled(probe, planes)) mask = -1;
      }
      const start = offset;
      // Cache both visibility words for short boundary runs. Identical
      // masks at the same offset guarantee identical IDs, matrices and RGB.
      // Cells that went inactive or used another path invalidate both words.
      if (mask > 0 && n <= 64) {
        const lo = visibleBits(local, field.boxes, run.base, Math.min(32, n), mask);
        const hi = n > 32 ? visibleBits(local, field.boxes, run.base + 32 * 6, n - 32, mask) : 0;
        if (run.cached && run.offset === start && run.lo === lo && run.hi === hi) {
          offset += run.kept;
          run.count = run.kept === n ? n : 0;
          if (budget && n > 1) {
            boundary += n;
            rejected += n - run.kept;
          }
          continue;
        }
        run.lo = lo;
        run.hi = hi;
        run.cached = true;
      } else run.cached = false;
      const first = !mask && run.offset === start ? Math.min(run.count, n) : 0;
      run.offset = start;
      if (mask < 0) {
        run.count = run.kept = 0;
        continue;
      }
      // If a previously complete cell moves within the old live prefix,
      // every destination changes (source IDs are unique in that prefix).
      // Beyond the prefix a hidden row may still be resident, so compare it.
      if (!mask && !first && n === source.length && run.count === n && offset + n <= mesh.count) {
        this.#ids.set(source, offset);
        matrix.array.set(cell.instanceMatrix.array, offset * 16);
        if (color) color.array.set(cell.instanceColor.array, offset * 3);
        this.#dirty(offset, n);
        offset += n;
        continue;
      }
      offset += first;
      for (let base = first; base < n; base += 32) {
        const width = Math.min(32, n - base);
        let bits = run.cached ? (base ? run.hi : run.lo) :
          mask ? visibleBits(local, field.boxes, run.base + base * 6, width, mask) : 0xffffffff >>> (32 - width);
        let changed = offset;
        // Consume low bits first to preserve the stable picking order.
        while (bits) {
          const j = base + 31 - Math.clz32(bits & -bits);
          bits &= bits - 1;
          const dst = offset++;
          if (this.#ids[dst] === source[j]) {
            if (dst > changed) this.#dirty(changed, dst - changed);
            changed = offset;
            continue;
          }
          this.#ids[dst] = source[j];
          copyMatrix(matrix.array, dst * 16, cell.instanceMatrix.array, j * 16);
          if (color) {
            const c = cell.instanceColor.array;
            for (let k = 0; k < 3; k++) color.array[dst * 3 + k] = c[j * 3 + k];
          }
        }
        if (offset > changed) this.#dirty(changed, offset - changed);
      }
      run.kept = offset - start;
      run.count = run.kept === n ? n : 0;
      if (budget && mask && n > 1) {
        boundary += n;
        rejected += n - run.kept;
      }
    }
    if (budget && !same && !unchanged && active) budget.observe(boundary, rejected);
    if (this.#used) {
      this.#publish(matrix, 'matrix');
      if (color) this.#publish(color, 'color');
    }
    if (this.#used || offset !== mesh.count) mesh.boundingBox = mesh.boundingSphere = null;
    mesh.count = offset;
    return offset;
  }

  #dirty(index, length = 1) {
    const last = this.#ranges[this.#used - 1];
    if (last && last.end === index) { last.end += length; return; }
    const range = this.#ranges[this.#used++] ??= {matrix:{}, color:{}};
    range.start = index;
    range.end = index + length;
  }

  #publish(attribute, key) {
    // The store uploads the full array when it missed a version. Keep a
    // bounded covering range for consumers that inspect pending edits.
    const pending = attribute.updateRanges, width = attribute.itemSize;
    const n = this.#used;
    if (pending.length) {
      const start = pending[0].start, last = pending[pending.length - 1];
      const end = last.start + last.count;
      const range = this.#ranges[0][key];
      range.start = Math.min(start, this.#ranges[0].start * width);
      range.count = Math.max(end, this.#ranges[n - 1].end * width) - range.start;
      pending[0] = range;
      pending.length = 1;
    } else {
      for (let i = 0; i < n; i++) {
        const span = this.#ranges[i], range = span[key];
        range.start = span.start * width;
        range.count = (span.end - span.start) * width;
        pending.push(range);
      }
    }
    attribute.needsUpdate = true;
  }

  #release = () => {
    this.mesh.removeEventListener('dispose', this.#release);
    this.#views.delete(this);
    this.#views = this.#field = this.#ids = this.#runs = this.#probe = this.#planes = this.#budget = this.#translation = null;
    this.#ranges.length = 0;
    this.mesh.count = 0;
    this.mesh.removeFromParent();
  };

  dispose() {
    if (this.#views) this.mesh.dispose();
  }
}

class InstanceCells extends Group {
  #ids = new Map();
  #capacity;
  #count;
  #views = new Set();
  #field;

  constructor(source, displacement, origin, half) {
    super();
    this.#field = {
      geometry:source.geometry, material:source.material, hook:source.material.onBeforeCompile,
      bounded:displacement !== undefined, displacement:displacement ?? 0, origin, half,
      castShadow:source.castShadow, receiveShadow:source.receiveShadow,
      renderOrder:source.renderOrder, rgb:!!source.instanceColor
    };
    // Keep the original local transform on a single parent. Moving this group
    // later leaves the local matrices and all the uploaded buffers untouched.
    this.#count = this.#capacity = source.count;
    this.name = source.name;
    this.up.copy(source.up);
    this.position.copy(source.position);
    this.rotation.order = source.rotation.order;
    this.quaternion.copy(source.quaternion);
    this.scale.copy(source.scale);
    this.matrixAutoUpdate = source.matrixAutoUpdate;
    this.matrix.copy(source.matrix);
    this.visible = source.visible;
    this.layers.mask = source.layers.mask;
  }

  *populate(source, buckets, displacement, prepareBounds) {
    const field = this.#field;
    // Fuse optional box construction with the existing cooperative copy.
    if (prepareBounds) field.boxes = new Float64Array(6 * source.count);
    let work = 0, dst = 0;
    for (const {ids, bounds} of buckets) {
      // Account for per-cell object construction even with singleton buckets.
      work += 16;
      if (work >= 512) { work = 0; yield; }
      if (displacement) bounds.expandByScalar(displacement);
      const cell = new Cell(source.geometry, source.material, ids.length);
      cell.layers.mask = source.layers.mask;
      cell.castShadow = source.castShadow;
      cell.receiveShadow = source.receiveShadow;
      cell.renderOrder = source.renderOrder;
      if (source.instanceColor) {
        cell.instanceColor = new InstancedBufferAttribute(new Float32Array(ids.length * 3), 3);
      }
      const matrices = source.instanceMatrix.array, colors = source.instanceColor?.array;
      const target = cell.instanceMatrix.array, rgb = cell.instanceColor?.array;
      for (let i = 0; i < ids.length; i++) {
        if (++work >= 512) { work = 0; yield; }
        // Avoid allocating a temporary subarray per attribute and instance.
        const from = ids[i];
        if (prepareBounds) { writeBounds(field, field.boxes, dst, matrices, 16 * from); dst += 6; }
        for (let j = 0; j < 16; j++) target[16 * i + j] = matrices[16 * from + j];
        if (rgb) for (let j = 0; j < 3; j++) rgb[3 * i + j] = colors[3 * from + j];
      }
      cell.boundingBox = bounds;
      cell.halfSize = bounds.getSize(new Vector3()).multiplyScalar(.5);
      cell.boundingSphere = bounds.getBoundingSphere(new Sphere());
      this.#ids.set(cell, Uint32Array.from(ids));
      this.add(cell);
    }
  }

  get count() { return this.#count; }

  // Buckets keep source IDs in ascending order. A density change can trim
  // each prefix without copying instance data or changing picking IDs.
  set count(value) {
    if (!Number.isSafeInteger(value) || value < 0 || value > this.#capacity)
      throw new RangeError('Instance count outside snapshot capacity');
    if (value === this.#count) return;
    for (const [cell, ids] of this.#ids) {
      let lo = 0, hi = ids.length;
      while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (ids[mid] < value) lo = mid + 1;
        else hi = mid;
      }
      cell.count = lo;
    }
    this.#count = value;
  }

  sourceId(cell, index) {
    if (Number.isInteger(index) && index >= 0 && index < (cell?.count ?? 0)) return this.#ids.get(cell)?.[index];
  }

  createView({refine = false, monitor, reuseMargin = 0} = {}) {
    if (!Number.isFinite(reuseMargin) || reuseMargin < 0 || (reuseMargin > 0 && refine !== 'auto'))
      throw new TypeError('Expected a nonnegative reuse margin for auto refinement');
    if (typeof refine !== 'boolean' && refine !== 'auto') throw new TypeError('Expected boolean or auto refinement');
    if (monitor !== undefined && (refine !== 'auto' || !Number.isSafeInteger(monitor?.revision) ||
        typeof monitor.signals?.sample !== 'function')) throw new TypeError('Expected a frame monitor with auto refinement');
    const field = this.#field;
    if (!field) throw new Error('Instance cells have been disposed');
    if (field.castShadow || field.material.onBeforeCompile !== field.hook)
      throw new TypeError('Compact views require a non-casting snapshot with its original material hook');
    for (const [cell, ids] of this.#ids) {
      checkSource(cell, field.bounded);
      if (cell.parent !== this || cell.geometry !== field.geometry || cell.material !== field.material ||
          cell.count > ids.length || !!cell.instanceColor !== field.rgb || cell.castShadow)
        throw new TypeError('Compact views require intact instance cells');
    }
    return new CompactView(this, field, this.#ids, this.#capacity, this.#views, refine, monitor, reuseMargin);
  }

  clone() {
    throw new TypeError('Call partitionInstances again to create an independent snapshot');
  }

  dispose() {
    this.#field = null;
    for (const view of this.#views) view.dispose();
    this.removeFromParent();
    for (const cell of this.#ids.keys()) {
      cell.removeFromParent();
      cell.dispose();
    }
    this.#ids.clear();
  }
}

// A one-time, camera-independent partition. Standard scene traversal tests
// each occupied cell separately for every camera, including the shadow pass.
export function partitionInstances(source, options) {
  const steps = partitionInstanceSteps(source, options);
  let step;
  do { step = steps.next(); } while (!step.done);
  return step.value;
}

// The caller controls the time budget. Keep the source stable until completion.
// No partial group is attached or uploaded if the caller abandons the iterator.
export function* partitionInstanceSteps(source, {cellSize, maxInstancesPerCell = Infinity, displacement, prepareBounds = false} = {}) {
  if (typeof prepareBounds !== 'boolean') throw new TypeError('Expected boolean prepareBounds');
  if (!(Number.isFinite(cellSize) && cellSize > 0)) throw new RangeError('cellSize must be finite and positive');
  if (maxInstancesPerCell !== Infinity && !(Number.isSafeInteger(maxInstancesPerCell) && maxInstancesPerCell > 0)) {
    throw new RangeError('maxInstancesPerCell must be a positive integer or Infinity');
  }
  if (displacement !== undefined && !(Number.isFinite(displacement) && displacement >= 0))
    throw new RangeError('Expected a nonnegative displacement bound');
  checkSource(source, displacement !== undefined);
  // Read the actual positions. A cached aggregate sphere can be stale after
  // authoring, and an object's geometry can extend well beyond its grid cell.
  const base = new Box3(), point = new Vector3(), position = source.geometry.attributes.position;
  for (let i = 0; i < position.count; i++) {
    if (i && !(i % 2048)) yield;
    base.expandByPoint(point.fromBufferAttribute(position, i));
  }
  const origin = base.getCenter(new Vector3()), half = base.getSize(new Vector3()).multiplyScalar(.5);
  const matrix = new Matrix4(), box = new Box3(), center = new Vector3(), span = new Vector3();
  const tail = new Map(), buckets = [];
  for (let i = 0; i < source.count; i++) {
    if (i && !(i % 512)) yield;
    source.getMatrixAt(i, matrix);
    const e = matrix.elements;
    if (e[3] !== 0 || e[7] !== 0 || e[11] !== 0 || e[15] !== 1) {
      throw new RangeError('Instance matrices must be affine');
    }
    // One affine center and three absolute row products give the same
    // enclosing box as transforming eight corners, including shear.
    center.copy(origin).applyMatrix4(matrix);
    span.set(
      Math.abs(e[0])*half.x + Math.abs(e[4])*half.y + Math.abs(e[8])*half.z,
      Math.abs(e[1])*half.x + Math.abs(e[5])*half.y + Math.abs(e[9])*half.z,
      Math.abs(e[2])*half.x + Math.abs(e[6])*half.y + Math.abs(e[10])*half.z
    );
    box.min.subVectors(center, span);
    box.max.addVectors(center, span);
    const x = Math.floor(center.x / cellSize), y = Math.floor(center.y / cellSize), z = Math.floor(center.z / cellSize);
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(z)) {
      throw new RangeError('Nonfinite geometry, transform or unsafe grid coordinates');
    }
    const key = x + ',' + y + ',' + z;
    let bucket = tail.get(key);
    if (!bucket || bucket.ids.length === maxInstancesPerCell) {
      bucket = {ids: [], bounds: new Box3()};
      buckets.push(bucket);
      tail.set(key, bucket);
    }
    bucket.bounds.union(box);
    bucket.ids.push(i);
  }
  const group = new InstanceCells(source, displacement, origin, half);
  yield* group.populate(source, buckets, displacement, prepareBounds);
  return group;
}
