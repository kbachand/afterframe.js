import {BufferAttribute, mergeGeometries} from './geometry_buffers.js';
import {Mesh} from './graph.js';
import {DoubleSide, NormalBlending} from './constants.js';

// Each slot needs at most eleven vertex uniform vectors. Sixteen slots
// leave space for the camera and material under WebGL 2's minimum limits.
export const TRANSFORM_SLOTS = 16;

function eligible(o, material) {
  const g = o.geometry;
  return o.isMesh && !o.isInstancedMesh && o.material === material &&
    o.onBeforeRender === Mesh.prototype.onBeforeRender && o.onAfterRender === Mesh.prototype.onAfterRender &&
    g?.index && g.attributes.position && !g.attributes.afTransformSlot &&
    g.index.itemSize === 1 && g.index.count === g.index.array.length &&
    g.index.count % 3 === 0 && !g.drawRange.start && g.drawRange.count >= g.index.count;
}

function supported(m) {
  return m?.isMeshStandardMaterial && m.side === DoubleSide && !m.wireframe &&
    !m.transparent && !m.transmission && m.blending === NormalBlending;
}

function uploadHook(a) {
  return a.onUploadCallback && a.onUploadCallback !== BufferAttribute.prototype.onUploadCallback;
}

function source(a, key) {
  return {a, key, array:a.array, count:a.count, version:a.version, width:a.itemSize, normalized:a.normalized};
}

function unchanged(s, a) {
  return a === s.a && a.array === s.array && a.count === s.count && a.version === s.version &&
    a.itemSize === s.width && a.normalized === s.normalized && !a.isInstancedBufferAttribute && !uploadHook(a);
}

// Opt-in for static indexed topology with independent animated transforms.
// The original objects stay in the graph for picking, culling and shadows.
// Only contiguous runs after the renderer's regular opaque sort can coalesce.
export function registerTransformBatch(registry, objects, {groupOpaque = false} = {}) {
  if (!Array.isArray(objects) || objects.length < 2 || objects.length > TRANSFORM_SLOTS ||
      new Set(objects).size !== objects.length) return null;
  const material = objects[0]?.material;
  if (!supported(material)) return null;
  for (const o of objects) {
    if (!o || registry.has(o) || !eligible(o, material)) return null;
    const g = o.geometry;
    if (Object.keys(g.morphAttributes).length || g.index.isInstancedBufferAttribute || uploadHook(g.index) ||
        Object.values(g.attributes).some(a => a.isInstancedBufferAttribute || uploadHook(a) ||
          a.count !== g.attributes.position.count)) return null;
  }
  const merged = mergeGeometries(objects.map(o => o.geometry));
  if (!merged) return null;
  const slots = new Uint8Array(merged.attributes.position.count);
  merged.setAttribute('afTransformSlot', new BufferAttribute(slots, 1));
  const mesh = new Mesh(merged, material);
  const batch = {
    mesh, material, entries:[], order:[], dispose, groupOpaque:groupOpaque === true, liveSlots:0,
    item:{o:mesh, m:material, group:null},
    views:new Float32Array(16 * TRANSFORM_SLOTS),
    worlds:new Float32Array(16 * TRANSFORM_SLOTS),
    normals:new Float32Array(9 * TRANSFORM_SLOTS)
  };
  mesh.transformBatch = batch;
  let offset = 0, vertex = 0;
  const indices = merged.index.array.slice();
  for (let i = 0; i < objects.length; i++) {
    const object = objects[i], geometry = object.geometry;
    const end = offset + geometry.index.count;
    const entry = {batch, object, geometry, slot:i, index:source(geometry.index),
      indices:indices.subarray(offset, end),
      fields:Object.keys(geometry.attributes).map(key => source(geometry.attributes[key], key))};
    slots.fill(i, vertex, vertex + geometry.attributes.position.count);
    vertex += geometry.attributes.position.count;
    offset = end;
    batch.entries.push(entry);
    batch.order.push(entry);
    registry.set(object, entry);
    geometry.addEventListener('dispose', dispose);
  }
  material.addEventListener('dispose', dispose);
  function dispose() {
    if (!batch.entries.length) return;
    for (const {object,geometry} of batch.entries) {
      registry.delete(object);
      geometry.removeEventListener('dispose', dispose);
    }
    material.removeEventListener('dispose', dispose);
    batch.entries.length = 0;
    merged.dispose();
  }
  return {dispose};
}

function valid(entry, item) {
  const {object, geometry, index, fields} = entry;
  if (item.group || item.m !== entry.batch.material || object.geometry !== geometry ||
      !eligible(object, item.m) || !unchanged(index, geometry.index)) return false;
  const attributes = geometry.attributes;
  let attributeCount = 0;
  for (const key in attributes) if (Object.hasOwn(attributes, key)) attributeCount++;
  if (attributeCount !== fields.length) return false;
  for (const key in geometry.morphAttributes) if (Object.hasOwn(geometry.morphAttributes, key)) return false;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!unchanged(f, attributes[f.key])) return false;
  }
  return true;
}

// Ordering is opt-in: coplanar surfaces can depend on the depth tie-break.
// Never move an item across a material, render order, or transparency boundary.
export function opaqueGroupKey(registry, o, material) {
  const batch = registry.get(o)?.batch;
  return batch?.groupOpaque && batch.material === material && supported(material) &&
    material.depthWrite && material.depthTest && material.colorWrite && eligible(o, material)
    ? batch.mesh.id : 0;
}

export function prepareTransformRun(registry, list, start, camera) {
  const first = registry.get(list[start].o);
  if (!first || !supported(first.batch.material)) return 0;
  const {batch} = first;
  const {mesh, views, worlds, normals, order} = batch;
  const receive = first.object.receiveShadow;
  let end = start;
  while (end < list.length) {
    const item = list[end], entry = registry.get(item.o);
    if (entry?.batch !== batch || item.o.receiveShadow !== receive || !valid(entry, item)) break;
    end++;
  }
  const count = end - start;
  if (count < 2) return 0;
  const index = mesh.geometry.index;
  let liveSlots = 0, offset = 0, previousOffset = 0, dirtyStart = -1, dirtyEnd = 0;
  order.length = count;
  for (let i = 0; i < count; i++) {
    const o = list[start + i].o, entry = registry.get(o), previous = order[i];
    // Unequal mesh sizes can move an unchanged neighbor's slice. Copy
    // only displaced entries and keep the exact sorted triangle order.
    if (previous !== entry || previousOffset !== offset) {
      if (dirtyStart < 0) dirtyStart = offset;
      index.array.set(entry.indices, offset);
      dirtyEnd = offset + entry.indices.length;
      order[i] = entry;
    }
    previousOffset += previous?.indices.length ?? 0;
    offset += entry.indices.length;
    const slot = entry.slot;
    // The merged vertices retain their original slot even when earlier
    // objects are culled. A uniform prefix must cover the highest live slot.
    liveSlots = Math.max(liveSlots, slot + 1);
    o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
    o.normalMatrix.getNormalMatrix(o.modelViewMatrix);
    views.set(o.modelViewMatrix.elements, slot * 16);
    normals.set(o.normalMatrix.elements, slot * 9);
    worlds.set(o.matrixWorld.elements, slot * 16);
  }
  // One contiguous GPU patch preserves the single upload per reorder.
  // The vertex store uploads all indices if it missed a revision.
  if (dirtyStart >= 0) {
    index.clearUpdateRanges();
    index.addUpdateRange(dirtyStart, dirtyEnd - dirtyStart);
    index.needsUpdate = true;
  }
  if (mesh.geometry.drawRange.count !== offset) mesh.geometry.setDrawRange(0, offset);
  batch.liveSlots = liveSlots;
  mesh.receiveShadow = receive;
  return count;
}
