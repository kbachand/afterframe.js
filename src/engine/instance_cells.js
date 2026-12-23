import {Group, InstancedMesh, Mesh} from './graph.js';
import {Box3, Matrix4, Sphere, Vector3} from './math.js';
import {InstancedBufferAttribute} from './geometry_buffers.js';
import {MeshBasicMaterial} from './appearance.js';
import {NoBlending, NormalBlending} from './constants.js';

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

class InstanceCells extends Group {
  #ids = new Map();
  #capacity;
  #count;

  constructor(source) {
    super();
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

  *populate(source, buckets, displacement) {
    let work = 0;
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

  clone() {
    throw new TypeError('Call partitionInstances again to create an independent snapshot');
  }

  dispose() {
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
export function* partitionInstanceSteps(source, {cellSize, maxInstancesPerCell = Infinity, displacement} = {}) {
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
  const group = new InstanceCells(source);
  yield* group.populate(source, buckets, displacement);
  return group;
}
