import {Box3, MathUtils, Matrix3, Matrix4, Sphere, Vector3} from './math.js';

let attributeId = 0;
let geometryId = 0;

// Integer attributes are stored in GPU format. Geometry operations use their
// decoded values, while merging and deindexing copy the raw bytes exactly.
function integerRange(array) {
  if (array instanceof Float32Array || array instanceof Float64Array) return 0;
  const signed = array instanceof Int8Array || array instanceof Int16Array || array instanceof Int32Array;
  return 2 ** (8 * array.BYTES_PER_ELEMENT - Number(signed)) - 1;
}

export class BufferAttribute {
  constructor(array, itemSize, normalized = false) {
    if (!ArrayBuffer.isView(array) || array instanceof DataView) throw new TypeError('A vertex attribute needs a typed array');
    this.isBufferAttribute = true;
    this.id = attributeId++;
    this.name = '';
    this.array = array;
    this.itemSize = itemSize;
    this.count = array.length / itemSize;
    this.normalized = normalized;
    this.usage = 35044; // STATIC_DRAW
    this.gpuType = 1015; // float input, including normalized integer buffers
    this.version = 0;
    this.updateRanges = [];
  }

  set needsUpdate(value) { if (value) this.version++; }
  setUsage(usage) { this.usage = usage; return this; }
  addUpdateRange(start, count) { this.updateRanges.push({start, count}); }
  clearUpdateRanges() { this.updateRanges.length = 0; }
  set(array, offset = 0) { this.array.set(array, offset); return this; }
  copyArray(array) { return this.set(array); }
  copyAt(to, other, from) {
    const offset = from * other.itemSize;
    return this.set(other.array.subarray(offset, offset + this.itemSize), to * this.itemSize);
  }
  getComponent(index, axis) {
    const value = this.array[index * this.itemSize + axis];
    const scale = this.normalized && integerRange(this.array);
    return scale ? Math.max(-1, value / scale) : value;
  }
  setComponent(index, axis, value) {
    const scale = this.normalized && integerRange(this.array);
    this.array[index * this.itemSize + axis] = scale ? Math.round(scale * value) : value;
    return this;
  }
  getX(i) { return this.getComponent(i, 0); }
  getY(i) { return this.getComponent(i, 1); }
  getZ(i) { return this.getComponent(i, 2); }
  getW(i) { return this.getComponent(i, 3); }
  setX(i, x) { return this.setComponent(i, 0, x); }
  setY(i, y) { return this.setComponent(i, 1, y); }
  setZ(i, z) { return this.setComponent(i, 2, z); }
  setW(i, w) { return this.setComponent(i, 3, w); }
  setXY(i, x, y) { return this.setX(i, x).setY(i, y); }
  setXYZ(i, x, y, z) { return this.setXY(i, x, y).setZ(i, z); }
  setXYZW(i, x, y, z, w) { return this.setXYZ(i, x, y, z).setW(i, w); }
  copy(source) {
    this.array = source.array.slice();
    for (const key of ['itemSize', 'count', 'normalized', 'usage', 'gpuType', 'name', 'meshPerAttribute']) {
      if (key in source) this[key] = source[key];
    }
    return this;
  }
  clone() { return new this.constructor(this.array.subarray(0, 0), this.itemSize).copy(this); }
  onUpload(callback) { this.onUploadCallback = callback; return this; }
  onUploadCallback() {}
  transform(method, matrix) {
    const v = new Vector3();
    for (let i = 0; i < this.count; i++) {
      v.set(this.getX(i), this.getY(i), this.getZ(i))[method](matrix);
      this.setXYZ(i, v.x, v.y, v.z);
    }
    return this;
  }
  applyMatrix4(matrix) { return this.transform('applyMatrix4', matrix); }
  applyNormalMatrix(matrix) { return this.transform('applyNormalMatrix', matrix); }
  transformDirection(matrix) { return this.transform('transformDirection', matrix); }
}

export class Float32BufferAttribute extends BufferAttribute {
  constructor(array, size, normalized) { super(new Float32Array(array), size, normalized); }
}
export class Uint8BufferAttribute extends BufferAttribute {
  constructor(array, size, normalized) { super(new Uint8Array(array), size, normalized); }
}
export class InstancedBufferAttribute extends BufferAttribute {
  constructor(array, size, normalized, meshPerAttribute = 1) {
    super(array, size, normalized);
    this.meshPerAttribute = meshPerAttribute;
    this.isInstancedBufferAttribute = true;
  }
}

function normalizeRange(n, start, end) {
  const v = new Vector3();
  for (let i = start; i < end; i++) {
    v.fromBufferAttribute(n, i).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
  }
}

// Direct access is only safe for the built-in, tightly packed attribute
// layout. Preserve decoded reads, custom accessors and hooks elsewhere.
const accessors = ['getComponent', 'getX', 'getY', 'getZ', 'setComponent', 'setX', 'setY',
  'setZ', 'setXY', 'setXYZ', 'onUploadCallback'].map(key => [key, BufferAttribute.prototype[key]]);
function plainAttribute(a, size) {
  const proto = Object.getPrototypeOf(a);
  if ((proto !== BufferAttribute.prototype && proto !== Float32BufferAttribute.prototype) ||
      a.itemSize !== size || a.normalized || !Number.isInteger(a.count) || a.count * size !== a.array.length) return false;
  for (const [key, fn] of accessors) if (a[key] !== fn) return false;
  return true;
}

function floatPositions(p) {
  return p.array instanceof Float32Array && plainAttribute(p, 3);
}

// Keep Math.min/max for signed zero and NaN. Each slice extends the same
// box, without allocating a vertex or rounding the resulting bounds.
function extendFloatBox(box, data, start, end) {
  const {min, max} = box;
  let lx = min.x, ly = min.y, lz = min.z, hx = max.x, hy = max.y, hz = max.z;
  for (let i = start * 3; i < end * 3; i += 3) {
    const x = data[i], y = data[i + 1], z = data[i + 2];
    lx = Math.min(lx, x); ly = Math.min(ly, y); lz = Math.min(lz, z);
    hx = Math.max(hx, x); hy = Math.max(hy, y); hz = Math.max(hz, z);
  }
  min.set(lx, ly, lz);
  max.set(hx, hy, hz);
}

function maxFloatDistance2(center, data, start, end, max) {
  const {x, y, z} = center;
  for (let i = start * 3; i < end * 3; i += 3) {
    const dx = data[i] - x, dy = data[i + 1] - y, dz = data[i + 2] - z;
    max = Math.max(max, dx * dx + dy * dy + dz * dz);
  }
  return max;
}

function directNormals(p, n, index, order, start, end) {
  if (!(order instanceof Uint16Array || order instanceof Uint32Array) || order.length % 3 || index?.array !== order ||
      !(p.array instanceof Float32Array && n.array instanceof Float32Array) || p.count !== n.count ||
      n.array.buffer === order.buffer || !plainAttribute(p, 3) || !plainAttribute(n, 3) || !plainAttribute(index, 1)) return false;
  // Validate only this slice so incremental preparation remains bounded.
  for (let i = start; i < end; i++) if (order[i] >= p.count) return false;
  return true;
}

function accumulateFloatNormals(position, normal, order, start, end) {
  const p = position.array, n = normal.array;
  for (let i = start; i < end; i += 3) {
    const a = order[i] * 3, b = order[i + 1] * 3, c = order[i + 2] * 3;
    const ax = p[a] - p[b], ay = p[a + 1] - p[b + 1], az = p[a + 2] - p[b + 2];
    const cx = p[c] - p[b], cy = p[c + 1] - p[b + 1], cz = p[c + 2] - p[b + 2];
    const x = cy * az - cz * ay, y = cz * ax - cx * az, z = cx * ay - cy * ax;
    // Each corner rounds to Float32 before the next one, including repeats.
    for (let j = i; j < i + 3; j++) {
      const k = order[j] * 3;
      n[k] += x; n[k + 1] += y; n[k + 2] += z;
    }
  }
}

function normalizeFloats(normal, start, end) {
  const n = normal.array;
  for (let i = start * 3; i < end * 3; i += 3) {
    const x = n[i], y = n[i + 1], z = n[i + 2];
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    n[i] = x * scale; n[i + 1] = y * scale; n[i + 2] = z * scale;
  }
}

function accumulateNormals(position, normal, order, start, end) {
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  // Shared vertices accumulate area vectors in draw order. Rounding after
  // each write keeps even fine mesh folds stable across reloads.
  for (let i = start; i + 2 < end; i += 3) {
    const ia = order ? order[i] : i, ib = order ? order[i + 1] : i + 1, ic = order ? order[i + 2] : i + 2;
    a.fromBufferAttribute(position, ia);
    b.fromBufferAttribute(position, ib);
    c.fromBufferAttribute(position, ic).sub(b).cross(a.sub(b));
    if (!order) {
      normal.setXYZ(ia, c.x, c.y, c.z).setXYZ(ib, c.x, c.y, c.z).setXYZ(ic, c.x, c.y, c.z);
    } else {
      for (let j = 0; j < 3; j++) {
        const k = order[i + j];
        normal.setXYZ(k, normal.getX(k) + c.x, normal.getY(k) + c.y, normal.getZ(k) + c.z);
      }
    }
  }
}

function triangleIndex(values) {
  if (values == null || values.isBufferAttribute) return values;
  // The largest unsigned value is reserved for primitive restart in WebGL2.
  if (Array.isArray(values)) values = values.some(i => i >= 65535) ? new Uint32Array(values) : new Uint16Array(values);
  return new BufferAttribute(values, 1);
}

export class BufferGeometry {
  constructor() {
    this.isBufferGeometry = true;
    this.id = geometryId++;
    this.uuid = MathUtils.generateUUID();
    this.name = '';
    this.type = 'BufferGeometry';
    this.attributes = {};
    this.index = null;
    this.morphAttributes = {};
    this.morphTargetsRelative = false;
    this.groups = [];
    this.drawRange = {start:0, count:Infinity};
    this.boundingBox = this.boundingSphere = null;
    this.userData = {};
  }

  addEventListener(type, fn) {
    this.listeners ??= new Map();
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  hasEventListener(type, fn) { return this.listeners?.get(type)?.has(fn) ?? false; }
  removeEventListener(type, fn) { this.listeners?.get(type)?.delete(fn); }
  dispatchEvent(event) {
    const handlers = this.listeners?.get(event.type);
    if (!handlers) return;
    event.target = this;
    for (const handler of [...handlers]) handler.call(this, event);
    event.target = null;
  }
  dispose() { this.dispatchEvent({type:'dispose'}); }
  getAttribute(key) { return this.attributes[key]; }
  setAttribute(key, value) { this.attributes[key] = value; return this; }
  deleteAttribute(key) { delete this.attributes[key]; return this; }
  hasAttribute(key) { return this.attributes[key] !== undefined; }
  getIndex() { return this.index; }
  setIndex(values) { this.index = triangleIndex(values); return this; }
  addGroup(start, count, materialIndex = 0) { this.groups.push({start, count, materialIndex}); }
  clearGroups() { this.groups.length = 0; }
  setDrawRange(start, count) { this.drawRange.start = start; this.drawRange.count = count; }
  setFromPoints(points) {
    let pos = this.attributes.position;
    if (!pos) {
      pos = new Float32BufferAttribute(3 * points.length, 3);
      this.setAttribute('position', pos);
    } else pos.needsUpdate = true;
    for (let i = 0; i < Math.min(points.length, pos.count); i++) {
      const p = points[i];
      pos.setXYZ(i, p.x, p.y, p.z ?? 0);
    }
    return this;
  }
  applyMatrix4(matrix) {
    const {position, normal, tangent} = this.attributes;
    if (position) position.applyMatrix4(matrix).needsUpdate = true;
    if (normal) normal.applyNormalMatrix(new Matrix3().getNormalMatrix(matrix)).needsUpdate = true;
    if (tangent) tangent.transformDirection(matrix).needsUpdate = true;
    if (this.boundingBox) this.computeBoundingBox();
    if (this.boundingSphere) this.computeBoundingSphere();
    return this;
  }
  applyQuaternion(q) { return this.applyMatrix4(new Matrix4().makeRotationFromQuaternion(q)); }
  rotateX(angle) { return this.applyMatrix4(new Matrix4().makeRotationX(angle)); }
  rotateY(angle) { return this.applyMatrix4(new Matrix4().makeRotationY(angle)); }
  rotateZ(angle) { return this.applyMatrix4(new Matrix4().makeRotationZ(angle)); }
  translate(x, y, z) { return this.applyMatrix4(new Matrix4().makeTranslation(x, y, z)); }
  scale(x, y, z) { return this.applyMatrix4(new Matrix4().makeScale(x, y, z)); }
  lookAt(target) { return this.applyMatrix4(new Matrix4().lookAt(target, new Vector3(), new Vector3(0, 1, 0))); }
  center() {
    this.computeBoundingBox();
    const c = this.boundingBox.getCenter(new Vector3());
    return this.translate(-c.x, -c.y, -c.z);
  }
  computeBoundingBox() {
    const box = this.boundingBox ??= new Box3();
    box.makeEmpty();
    const position = this.attributes.position;
    if (!position) return;
    if (floatPositions(position) && box.expandByPoint === Box3.prototype.expandByPoint &&
        box.min.min === Vector3.prototype.min && box.max.max === Vector3.prototype.max) {
      return extendFloatBox(box, position.array, 0, position.count);
    }
    const point = new Vector3();
    for (let i = 0; i < position.count; i++) box.expandByPoint(point.fromBufferAttribute(position, i));
  }
  computeBoundingSphere() {
    const sphere = this.boundingSphere ??= new Sphere();
    const position = this.attributes.position;
    if (!position) return;
    const box = new Box3();
    if (floatPositions(position)) {
      extendFloatBox(box, position.array, 0, position.count);
      box.getCenter(sphere.center);
      sphere.radius = Math.sqrt(maxFloatDistance2(sphere.center, position.array, 0, position.count, 0));
      return;
    }
    const point = new Vector3();
    for (let i = 0; i < position.count; i++) box.expandByPoint(point.fromBufferAttribute(position, i));
    box.getCenter(sphere.center);
    let distance2 = 0;
    for (let i = 0; i < position.count; i++) {
      distance2 = Math.max(distance2, point.fromBufferAttribute(position, i).distanceToSquared(sphere.center));
    }
    sphere.radius = Math.sqrt(distance2);
  }
  // Match computeBoundingSphere exactly, including normalized attribute
  // decoding. Cancellation leaves the previous bound intact.
  *computeBoundingSphereSteps() {
    const position = this.attributes.position;
    if (!position) { this.boundingSphere ??= new Sphere(); return; }
    const {array, version, count} = position, previous = this.boundingSphere;
    const stale = () => this.attributes.position !== position || position.array !== array ||
      position.version !== version || position.count !== count || previous !== this.boundingSphere;
    const box = new Box3(), center = new Vector3();
    let point;
    for (let i = 0; i < count; i += 2048) {
      if (i) { yield; if (stale()) return; }
      const end = Math.min(i + 2048, count);
      if (floatPositions(position)) extendFloatBox(box, array, i, end);
      else {
        point ??= new Vector3();
        for (let j = i; j < end; j++) box.expandByPoint(point.fromBufferAttribute(position, j));
      }
    }
    box.getCenter(center);
    let distance2 = 0;
    for (let i = 0; i < count; i += 2048) {
      if (i || count >= 2048) { yield; if (stale()) return; }
      const end = Math.min(i + 2048, count);
      if (floatPositions(position)) distance2 = maxFloatDistance2(center, array, i, end, distance2);
      else {
        point ??= new Vector3();
        for (let j = i; j < end; j++) {
          distance2 = Math.max(distance2, point.fromBufferAttribute(position, j).distanceToSquared(center));
        }
      }
    }
    const sphere = this.boundingSphere ??= new Sphere();
    sphere.center.copy(center);
    sphere.radius = Math.sqrt(distance2);
  }
  normalizeNormals() {
    const n = this.attributes.normal;
    if (n) normalizeRange(n, 0, n.count);
  }
  computeVertexNormals() {
    const {position} = this.attributes;
    if (!position) return;
    const normal = this.attributes.normal ??= new BufferAttribute(new Float32Array(position.count * 3), 3);
    const order = this.index?.array;
    normal.array.fill(0);
    if (this.normalizeNormals === BufferGeometry.prototype.normalizeNormals &&
        directNormals(position, normal, this.index, order, 0, order?.length)) {
      accumulateFloatNormals(position, normal, order, 0, order.length);
      normalizeFloats(normal, 0, normal.count);
    } else {
      accumulateNormals(position, normal, order, 0, order?.length ?? position.count);
      this.normalizeNormals();
    }
    normal.needsUpdate = true;
  }
  // The current attribute remains renderable throughout preparation. Publish
  // once at the end, preserving any existing GPU binding and array format.
  *computeVertexNormalsSteps() {
    const {position, normal} = this.attributes;
    if (!position) return;
    const next = normal
      ? new BufferAttribute(new normal.array.constructor(normal.array.length), normal.itemSize, normal.normalized)
      : new BufferAttribute(new Float32Array(position.count * 3), 3);
    const order = this.index?.array, count = order?.length ?? position.count;
    let direct = true;
    for (let i = 0; i < count; i += 3072) {
      const end = Math.min(count, i + 3072);
      direct &&= directNormals(position, normal ?? next, this.index, order, i, end);
      const accumulate = direct ? accumulateFloatNormals : accumulateNormals;
      accumulate(position, next, order, i, end);
      if (i + 3072 < count) yield;
    }
    const normalize = direct && count ? normalizeFloats : normalizeRange;
    for (let i = 0; i < next.count; i += 2048) {
      if (i || count >= 3072) yield;
      normalize(next, i, Math.min(next.count, i + 2048));
    }
    if (normal) normal.array.set(next.array);
    else this.setAttribute('normal', next);
    this.attributes.normal.needsUpdate = true;
  }
  toNonIndexed() {
    if (!this.index) return this;
    const result = new BufferGeometry();
    for (const [key, value] of Object.entries(this.attributes)) result.setAttribute(key, remap(value, this.index.array));
    result.groups = this.groups.map(group => ({...group}));
    return result;
  }
  copy(source) {
    this.name = source.name;
    this.index = source.index?.clone() ?? null;
    this.attributes = {};
    for (const [key, value] of Object.entries(source.attributes)) this.setAttribute(key, value.clone());
    this.groups = source.groups.map(group => ({...group}));
    this.drawRange = {...source.drawRange};
    this.boundingBox = source.boundingBox?.clone() ?? null;
    this.boundingSphere = source.boundingSphere?.clone() ?? null;
    this.userData = source.userData;
    if (source.parameters) this.parameters = {...source.parameters};
    return this;
  }
  clone() {
    // Avoid constructing unused default shapes or requiring a path for a tube.
    const result = Object.setPrototypeOf(new BufferGeometry(), Object.getPrototypeOf(this));
    result.type = this.type;
    for (const key of ['tangents', 'normals', 'binormals']) if (this[key]) result[key] = this[key].slice();
    return result.copy(this);
  }
}

function remap(source, rows) {
  const {array, itemSize, normalized} = source;
  const values = new array.constructor(rows.length * itemSize);
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < itemSize; j++) values[i * itemSize + j] = array[rows[i] * itemSize + j];
  }
  return new BufferAttribute(values, itemSize, normalized);
}

export function mergeGeometries(geometries, useGroups = false) {
  if (!geometries.length) return null;
  const first = geometries[0], keys = Object.keys(first.attributes), indexed = !!first.index;
  const result = new BufferGeometry();
  let vertexCount = 0, elements = 0;
  for (const [i, part] of geometries.entries()) {
    if (indexed !== !!part.index || Object.keys(part.attributes).length !== keys.length) return null;
    for (const key of keys) {
      const a = first.attributes[key], b = part.attributes[key];
      if (!b || a.itemSize !== b.itemSize || a.normalized !== b.normalized || a.array.constructor !== b.array.constructor) return null;
    }
    const n = part.attributes.position.count, count = indexed ? part.index.count : n;
    if (useGroups) result.addGroup(elements, count, i);
    elements += count;
    vertexCount += n;
  }
  if (indexed) {
    const values = vertexCount > 65535 ? new Uint32Array(elements) : new Uint16Array(elements);
    let offset = 0, cursor = 0;
    for (const part of geometries) {
      const order = part.index.array;
      for (let i = 0; i < order.length; i++) values[cursor++] = offset + order[i];
      offset += part.attributes.position.count;
    }
    result.setIndex(values);
  }
  for (const key of keys) {
    const source = first.attributes[key];
    const length = geometries.reduce((n, part) => n + part.attributes[key].array.length, 0);
    const combined = new source.array.constructor(length);
    let cursor = 0;
    for (const part of geometries) {
      const array = part.attributes[key].array;
      combined.set(array, cursor);
      cursor += array.length;
    }
    result.setAttribute(key, new BufferAttribute(combined, source.itemSize, source.normalized));
  }
  return result;
}

export function mergeVertices(geometry, tolerance = 1e-4) {
  const scale = 1 / Math.max(tolerance, Number.EPSILON);
  const attributes = Object.values(geometry.attributes);
  const count = geometry.index?.count ?? geometry.attributes.position.count;
  const references = new Map(), order = [], rows = [];
  // Quantize the complete vertex tuple. A normal or UV seam stays split even
  // when two corners share a position. Keep first occurrence in draw order.
  for (let i = 0; i < count; i++) {
    const row = geometry.index ? geometry.index.array[i] : i;
    let key = '';
    for (const attr of attributes) {
      for (let d = 0; d < attr.itemSize; d++) key += Math.trunc(attr.getComponent(row, d) * scale + .5) + ',';
    }
    if (!references.has(key)) {
      references.set(key, rows.length);
      rows.push(row);
    }
    order.push(references.get(key));
  }
  const result = geometry.clone();
  for (const [name, attr] of Object.entries(geometry.attributes)) result.setAttribute(name, remap(attr, rows));
  return result.setIndex(order);
}
