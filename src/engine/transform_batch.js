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

// For newly built, exclusively owned attributes the merged CPU arrays can
// replace the individual allocations. Validate the whole set before changing
// any attribute. Keep the original local indices for culling and fallback.
function canAdopt(objects) {
  const seen = new Set();
  for (const {geometry} of objects) {
    const index = geometry.index.array.buffer;
    if (!(index instanceof ArrayBuffer) || index.resizable || seen.has(index) ||
        geometry.index.array.byteLength !== index.byteLength) return false;
    seen.add(index);
    for (const a of Object.values(geometry.attributes)) {
      const {array} = a;
      if (!Object.getOwnPropertyDescriptor(a, 'array')?.writable ||
          !(array.buffer instanceof ArrayBuffer) || array.buffer.resizable ||
          array.byteLength !== array.buffer.byteLength || seen.has(array.buffer) ||
          !Number.isInteger(a.count) || a.count * a.itemSize !== array.length) return false;
      seen.add(array.buffer);
    }
  }
  return true;
}

// Opt-in for static indexed topology with independent animated transforms.
// The original objects stay in the graph for picking, culling and shadows.
// Only contiguous runs after the renderer's regular opaque sort can coalesce.
export function registerTransformBatch(registry, objects, {groupOpaque = false, adoptVertices = false} = {}) {
  if (typeof adoptVertices !== 'boolean') return null;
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
  if (adoptVertices && !canAdopt(objects)) return null;
  const merged = mergeGeometries(objects.map(o => o.geometry));
  if (!merged) return null;
  const slots = new Uint8Array(merged.attributes.position.count);
  merged.setAttribute('afTransformSlot', new BufferAttribute(slots, 1));
  const mesh = new Mesh(merged, material);
  const batch = {
    mesh, material, entries:[], order:[], dispose, groupOpaque:groupOpaque === true, liveSlots:0,
    pass:null, written:objects.length, used:0, offset:0, previousOffset:0,
    item:{o:mesh, m:material, group:null},
    views:new Float32Array(16 * TRANSFORM_SLOTS),
    worlds:new Float32Array(16 * TRANSFORM_SLOTS),
    normals:new Float32Array(9 * TRANSFORM_SLOTS)
  };
  mesh.transformBatch = batch;
  let offset = 0, vertex = 0;
  // In ownership mode the local indices are the reorder source. This avoids
  // retaining a second full index buffer for mostly stationary groups.
  const indices = adoptVertices ? null : merged.index.array.slice();
  for (let i = 0; i < objects.length; i++) {
    const object = objects[i], geometry = object.geometry;
    if (adoptVertices) {
      for (const [key, a] of Object.entries(geometry.attributes)) {
        const start = vertex * a.itemSize;
        a.array = merged.attributes[key].array.subarray(start, start + a.array.length);
      }
    }
    const end = offset + geometry.index.count;
    const entry = {batch, object, geometry, slot:i, index:source(geometry.index),
      indices:indices ? indices.subarray(offset, end) : geometry.index.array,
      baseVertex:indices ? 0 : vertex,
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

export function prepareTransformRun(registry, list, start, camera, pass = null) {
  const first = registry.get(list[start].o);
  if (!first || !supported(first.batch.material)) return 0;
  const {batch} = first;
  const {mesh, views, worlds, normals, order} = batch;
  const receive = first.object.receiveShadow;
  let end = start, mask = 0;
  while (end < list.length) {
    const item = list[end], entry = registry.get(item.o);
    if (entry?.batch !== batch || item.o.receiveShadow !== receive || !valid(entry, item)) break;
    if (mask & (1 << entry.slot)) break;
    mask |= 1 << entry.slot;
    end++;
  }
  const count = end - start;
  if (count < 2) return 0;
  const index = mesh.geometry.index;
  // Sorting may split a batch into several disjoint runs. Give each one
  // its own slice so later runs and a second camera pass can reuse the
  // same buffer without overwriting the first run on every submission.
  if (!pass || pass !== batch.pass || (mask & batch.used)) {
    order.length = batch.written;
    batch.pass = pass;
    batch.written = batch.offset = batch.previousOffset = batch.used = 0;
  }
  batch.used |= mask;
  const base = batch.offset;
  let liveSlots = 0, offset = base, previousOffset = batch.previousOffset, dirtyStart = -1, dirtyEnd = 0;
  for (let i = 0; i < count; i++) {
    const j = batch.written++;
    const o = list[start + i].o, entry = registry.get(o), previous = order[j];
    // Unequal mesh sizes can move an unchanged neighbor's slice. Copy
    // only displaced entries and keep the exact sorted triangle order.
    if (previous !== entry || previousOffset !== offset) {
      if (dirtyStart < 0) dirtyStart = offset;
      if (entry.baseVertex) {
        const indices = entry.indices, dst = index.array, vertex = entry.baseVertex;
        for (let k = 0; k < indices.length; k++) dst[offset+k] = indices[k] + vertex;
      } else index.array.set(entry.indices, offset);
      dirtyEnd = offset + entry.indices.length;
      order[j] = entry;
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
  batch.offset = offset;
  batch.previousOffset = previousOffset;
  const range = mesh.geometry.drawRange;
  if (range.start !== base || range.count !== offset - base) mesh.geometry.setDrawRange(base, offset - base);
  batch.liveSlots = liveSlots;
  mesh.receiveShadow = receive;
  return count;
}
