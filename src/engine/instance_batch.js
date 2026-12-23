import { BufferAttribute, InstancedBufferAttribute } from './geometry_buffers.js';
import { MeshStandardMaterial } from './appearance.js';
import { InstancedMesh, Mesh } from './graph.js';
import { DoubleSide, DynamicDrawUsage, NormalBlending } from './constants.js';
import { TRANSFORM_SLOTS } from './transform_batch.js';

// Preserve the sorted list, including intervening translucent surfaces. A slot
// selects one object's parent matrices. Local instance matrices stay untouched.
function supported(m) {
  return m?.isMeshStandardMaterial && m.blending === NormalBlending &&
    !m.transmission && !m.wireframe && !m.depthPrepass;
}

function compatible(g) {
  if (!g?.attributes.position || g.attributes.afTransformSlot || g.attributes.instanceColor ||
      g.attributes.instanceMatrix) return false;
  for (const key in g.attributes) if (g.attributes[key].isInstancedBufferAttribute) return false;
  return true;
}

function eligible(o, g, m, capacity) {
  const a = o?.instanceMatrix;
  return o?.isInstancedMesh && o.geometry === g && o.material === m && !o.instanceColor &&
    o.onBeforeRender === Mesh.prototype.onBeforeRender && o.onAfterRender === Mesh.prototype.onAfterRender &&
    a?.isInstancedBufferAttribute && a.meshPerAttribute === 1 && a.itemSize === 16 &&
    !a.normalized && a.array instanceof Float32Array && a.onUploadCallback === BufferAttribute.prototype.onUploadCallback &&
    Number.isSafeInteger(o.count) && o.count > 0 && o.count <= capacity &&
    o.count <= a.count && o.count * 16 <= a.array.length;
}

export function registerInstanceBatch(registry, objects, {shaderCompatible = false} = {}) {
  if (!Array.isArray(objects) || objects.length < 2 || new Set(objects).size !== objects.length) return null;
  const geometry = objects[0]?.geometry, material = objects[0]?.material;
  if (!supported(material) || !compatible(geometry)) return null;
  const hook = material.onBeforeCompile;
  if (hook !== MeshStandardMaterial.prototype.onBeforeCompile && shaderCompatible !== true) return null;
  const counts = [];
  for (const o of objects) {
    if (registry.has(o) || !eligible(o, geometry, material, Infinity)) return null;
    counts.push(o.count);
  }
  // Capacity is bounded by one run, even with thousands of registered objects.
  const slots = Math.min(objects.length, TRANSFORM_SLOTS);
  const capacity = counts.sort((a,b) => b - a).slice(0, slots).reduce((sum,n) => sum + n, 0);
  const max = counts[0];
  const mesh = new InstancedMesh(geometry, material, capacity);
  // Even static sources can occupy different slots on every sorted run.
  // Only the renderer's staging buffers need a streaming usage hint.
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  // A uniform run fetches one slot per mesh. Let the vertex divisor
  // repeat it, even when the meshes move or exchange places in the sort.
  const repeated = max === counts[counts.length - 1];
  const SlotArray = max < Float32Array.BYTES_PER_ELEMENT ? Uint8Array : Float32Array;
  mesh.afTransformSlot = repeated
    ? new InstancedBufferAttribute(SlotArray.from({length:slots}, (_, i) => i), 1, false, max)
    : new InstancedBufferAttribute(new Uint8Array(capacity), 1).setUsage(DynamicDrawUsage);
  const batch = {
    geometry, material, mesh, max, hook, capacity, dispose, liveSlots:0, repeated, entries:objects.slice(),
    matrixRange:{start:0, count:0}, slotRange:{start:0, count:0},
    order:Array.from({length:slots}, () => ({})),
    item:{o:mesh, m:material, group:null},
    views:new Float32Array(16 * TRANSFORM_SLOTS),
    worlds:new Float32Array(16 * TRANSFORM_SLOTS),
    normals:new Float32Array(9 * TRANSFORM_SLOTS)
  };
  mesh.transformBatch = batch;
  for (const o of batch.entries) {
    registry.set(o, batch);
    o.addEventListener('dispose', dispose);
  }
  geometry.addEventListener('dispose', dispose);
  material.addEventListener('dispose', dispose);
  function dispose() {
    if (!batch.entries.length) return;
    for (const o of batch.entries) {
      registry.delete(o);
      o.removeEventListener('dispose', dispose);
    }
    batch.entries.length = 0;
    geometry.removeEventListener('dispose', dispose);
    material.removeEventListener('dispose', dispose);
    // Only the scratch VAO and attributes belong to us.
    mesh.dispose();
  }
  return {dispose};
}

// Coalesce changed copies into one upload, including any range still queued
// by an unconsumed run. BufferAttribute ranges are in components, not bytes.
function markRange(attribute, range, first, end) {
  const start = first * attribute.itemSize, stop = end * attribute.itemSize;
  if (attribute.updateRanges.length) {
    const previousEnd = range.start + range.count;
    range.start = Math.min(start, range.start);
    range.count = Math.max(stop, previousEnd) - range.start;
  } else {
    range.start = start;
    range.count = stop - start;
    attribute.updateRanges.push(range);
  }
  attribute.needsUpdate = true;
}

export function prepareInstanceRun(registry, list, start, camera) {
  const first = list[start].o, batch = registry.get(first);
  if (!batch || !supported(batch.material) || batch.material.onBeforeCompile !== batch.hook || !compatible(batch.geometry)) return 0;
  const {mesh, geometry, material, views, normals, worlds, order, max} = batch;
  const sided = material.side !== DoubleSide;
  const flip = sided && first.matrixWorld.determinant() < 0;
  const stop = Math.min(list.length, start + order.length);
  let end = start, instances = 0, copies = first.count;
  while (end < stop) {
    const {o, m, group} = list[end];
    if (registry.get(o) !== batch || group || m !== material || !eligible(o, geometry, m, max) ||
        o.receiveShadow !== first.receiveShadow || instances + o.count > batch.capacity ||
        (sided && end !== start && (o.matrixWorld.determinant() < 0) !== flip)) break;
    if (o.count !== copies) copies = 0;
    instances += o.count;
    end++;
  }
  if (end - start < 2) return 0;
  let offset = 0, matrixStart = instances, matrixEnd = 0, slotStart = instances, slotEnd = 0;
  const slots = mesh.afTransformSlot;
  slots.meshPerAttribute = copies || 1;
  if (copies && !batch.repeated) {
    // Seed every slot so extending a later equal run only changes its count.
    for (let i = 0; i < order.length; i++) slots.array[i] = i;
    slotStart = 0;
    slotEnd = order.length;
  } else if (!copies && slots.count < batch.capacity) {
    // Grow once on the first irregular run. Keep this same buffer thereafter
    // so alternating run lengths never churn GPU allocations or VAOs.
    slots.array = new Uint8Array(batch.capacity);
    slots.count = batch.capacity;
    slots.setUsage(DynamicDrawUsage);
  }
  for (let i = start; i < end; i++) {
    const slot = i - start, last = order[slot], o = list[i].o, a = o.instanceMatrix;
    const moved = last.offset !== offset || last.count !== o.count;
    if (moved || last.a !== a || last.array !== a.array || last.version !== a.version) {
      const n = o.count * 16;
      mesh.instanceMatrix.array.set(n === a.array.length ? a.array : a.array.subarray(0, n), offset * 16);
      matrixStart = Math.min(matrixStart, offset);
      matrixEnd = offset + o.count;
      last.a = a;
      last.array = a.array;
      last.version = a.version;
    }
    if (!copies && (moved || batch.repeated)) {
      slots.array.fill(slot, offset, offset + o.count);
      slotStart = Math.min(slotStart, offset);
      slotEnd = offset + o.count;
    }
    if (moved) {
      last.offset = offset;
      last.count = o.count;
    }
    offset += o.count;
    o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
    o.normalMatrix.getNormalMatrix(o.modelViewMatrix);
    views.set(o.modelViewMatrix.elements, slot * 16);
    worlds.set(o.matrixWorld.elements, slot * 16);
    normals.set(o.normalMatrix.elements, slot * 9);
  }
  // A shorter run can overwrite data for slots it no longer uses.
  for (let i = end - start; i < batch.liveSlots; i++) order[i].offset = -1;
  // Slot indices are dense within this run, regardless of instance counts.
  batch.liveSlots = end - start;
  batch.repeated = copies > 0;
  if (matrixEnd) markRange(mesh.instanceMatrix, batch.matrixRange, matrixStart, matrixEnd);
  if (slotEnd) markRange(mesh.afTransformSlot, batch.slotRange, slotStart, slotEnd);
  mesh.matrixWorld.copy(first.matrixWorld);
  mesh.receiveShadow = first.receiveShadow;
  mesh.count = offset;
  return end - start;
}
