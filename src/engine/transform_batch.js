import {BufferAttribute, mergeGeometries} from './geometry_buffers.js';
import {Mesh} from './graph.js';
import {FrontSide, BackSide, DoubleSide, NormalBlending} from './constants.js';

// Each slot needs at most eleven vertex uniform vectors. Sixteen slots
// leave space for the camera and material under WebGL 2's minimum limits.
export const TRANSFORM_SLOTS = 16;
export const WIDE_TRANSFORM_SLOTS = 48;

function eligible(o, material) {
  const g = o.geometry;
  return o.isMesh && !o.isInstancedMesh && o.material === material &&
    o.onBeforeRender === Mesh.prototype.onBeforeRender && o.onAfterRender === Mesh.prototype.onAfterRender &&
    g?.index && g.attributes.position && !g.attributes.afTransformSlot &&
    g.index.itemSize === 1 && g.index.count === g.index.array.length &&
    g.index.count % 3 === 0 && !g.drawRange.start && g.drawRange.count >= g.index.count;
}

function supported(m, orderedAlpha = false, matchWinding = false) {
  return (m?.isMeshStandardMaterial || (matchWinding && m?.isMeshBasicMaterial)) &&
    (m.side === DoubleSide || (matchWinding && (m.side === FrontSide || m.side === BackSide))) &&
    !m.wireframe && (!matchWinding || !m.depthPrepass) &&
    (!m.transparent || orderedAlpha) && !m.transmission && m.blending === NormalBlending;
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
// Only consecutive entries in the sorted pass can coalesce. A batch that
// opts into alpha keeps its immutable ranges even for isolated entries.
export function registerTransformBatch(registry, objects, {groupOpaque = false, adoptVertices = false, staticIndices = false, orderedAlpha = false, matchWinding = false} = {}, maxSlots = TRANSFORM_SLOTS) {
  if (typeof adoptVertices !== 'boolean' || typeof staticIndices !== 'boolean') return null;
  if (typeof orderedAlpha !== 'boolean' || (orderedAlpha && !staticIndices)) return null;
  const capacity = staticIndices && maxSlots === WIDE_TRANSFORM_SLOTS && objects?.length > TRANSFORM_SLOTS
    ? WIDE_TRANSFORM_SLOTS : TRANSFORM_SLOTS;
  if (!Array.isArray(objects) || objects.length < 2 || objects.length > capacity ||
      new Set(objects).size !== objects.length) return null;
  const material = objects[0]?.material;
  if (typeof matchWinding !== 'boolean' || (matchWinding && !staticIndices)) return null;
  if (!supported(material, matchWinding && orderedAlpha, matchWinding)) return null;
  for (const o of objects) {
    if (!o || registry.has(o) || !eligible(o, material)) return null;
    const g = o.geometry;
    if (staticIndices && !g.index.count) return null;
    if (Object.keys(g.morphAttributes).length || g.index.isInstancedBufferAttribute || uploadHook(g.index) ||
        Object.values(g.attributes).some(a => a.isInstancedBufferAttribute || uploadHook(a) ||
          a.count !== g.attributes.position.count)) return null;
  }
  if (adoptVertices && !canAdopt(objects)) return null;
  const merged = mergeGeometries(objects.map(o => o.geometry));
  if (!merged) return null;
  // Multi-draw takes signed byte offsets even for unsigned index data.
  if (staticIndices && merged.index.array.byteLength > 0x7fffffff) return null;
  const slots = new Uint8Array(merged.attributes.position.count);
  merged.setAttribute('afTransformSlot', new BufferAttribute(slots, 1));
  const mesh = new Mesh(merged, material);
  const batch = {
    mesh, material, entries:[], order:[], dispose, orderedAlpha, matchWinding, groupOpaque:groupOpaque === true, liveSlots:0,
    pass:null, written:objects.length, used:0, offset:0, previousOffset:0,
    spans:staticIndices ? {starts:new Int32Array(objects.length), counts:new Int32Array(objects.length), length:0, owner:null} : null,
    item:{o:mesh, m:material, group:null},
    capacity,
    views:new Float32Array(16 * capacity),
    worlds:new Float32Array(16 * capacity),
    normals:new Float32Array(9 * capacity)
  };
  mesh.transformBatch = batch;
  let offset = 0, vertex = 0;
  // In ownership mode the local indices are the reorder source. This avoids
  // retaining a second full index buffer for mostly stationary groups.
  const indices = adoptVertices || staticIndices ? null : merged.index.array.slice();
  for (let i = 0; i < objects.length; i++) {
    const object = objects[i], geometry = object.geometry;
    if (adoptVertices) {
      for (const [key, a] of Object.entries(geometry.attributes)) {
        const start = vertex * a.itemSize;
        a.array = merged.attributes[key].array.subarray(start, start + a.array.length);
      }
    }
    const end = offset + geometry.index.count;
    const entry = {batch, object, geometry, slot:i, first:offset, index:source(geometry.index),
      capture:null, capturedStart:0, capturedCount:0,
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

function writePose(batch, o, camera, slot) {
  o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
  o.normalMatrix.getNormalMatrix(o.modelViewMatrix);
  batch.views.set(o.modelViewMatrix.elements, slot * 16);
  batch.normals.set(o.normalMatrix.elements, slot * 9);
  batch.worlds.set(o.matrixWorld.elements, slot * 16);
}

// Never sort the index storage. Combine neighbors only when their original
// slices are also consecutive in the visible order. The first range doubles
// as a safe single-draw range for the one-triangle pipeline warmup.
function prepareSpans(registry, batch, list, start, end, camera, replay) {
  const {spans, mesh} = batch, {starts, counts} = spans;
  const stride = mesh.geometry.index.array.BYTES_PER_ELEMENT;
  let length = 0, previousEnd = -1, liveSlots = 0, firstSlot = batch.entries.length;
  for (let i = start; i < end; i++) {
    const {o} = list[i], {slot, first, indices} = registry.get(o);
    if (first === previousEnd) counts[length-1] += indices.length;
    else {
      starts[length] = first * stride;
      counts[length++] = indices.length;
    }
    previousEnd = first + indices.length;
    firstSlot = Math.min(firstSlot, slot);
    liveSlots = Math.max(liveSlots, slot + 1);
    if (!replay) writePose(batch, o, camera, slot);
  }
  spans.owner = list[start].o;
  spans.length = length;
  batch.firstSlot = firstSlot;
  batch.liveSlots = liveSlots;
  // A single draw has one front face. The slot still owns the actual
  // position and normal transforms, including for a mirrored run.
  if (batch.matchWinding) mesh.matrixWorld.copy(list[start].o.matrixWorld);
  mesh.receiveShadow = list[start].o.receiveShadow;
  mesh.geometry.setDrawRange(starts[0] / stride, counts[0]);
  return end - start;
}

export function prepareTransformRun(registry, list, start, camera, pass = null) {
  const first = registry.get(list[start].o);
  if (!first || !supported(first.batch.material, first.batch.orderedAlpha, first.batch.matchWinding)) return 0;
  const {batch} = first;
  const {mesh, order} = batch;
  // Only fixed indices keep every split run's poses in disjoint slots.
  // The same sorted list is drawn twice for a separate glass capture.
  if (pass?.replay && first.capture === pass.replay && first.capturedStart === start) {
    // A single contiguous run still owns the exact range table from the
    // capture. Split runs overwrite this table and must restore their slice.
    if (batch.spans.owner === first.object) return first.capturedCount;
    return prepareSpans(registry, batch, list, start, start + first.capturedCount, camera, true);
  }
  const receive = first.object.receiveShadow;
  const sided = batch.matchWinding && batch.material.side !== DoubleSide;
  const mirror = sided && first.object.matrixWorld.determinant() < 0;
  let end = start, mask = 0, high = 0;
  while (end < list.length) {
    const item = list[end], entry = registry.get(item.o);
    if (entry?.batch !== batch || item.o.receiveShadow !== receive || !valid(entry, item)) break;
    if (sided && end !== start && (item.o.matrixWorld.determinant() < 0) !== mirror) break;
    const bit = 1 << entry.slot;
    if (entry.slot < 32) {
      if (mask & bit) break;
      mask |= bit;
    } else {
      if (high & bit) break;
      high |= bit;
    }
    end++;
  }
  const count = end - start;
  if (!count || (count === 1 && !batch.orderedAlpha)) return 0;
  if (batch.spans) {
    first.capture = pass?.capture ?? null;
    first.capturedStart = start;
    first.capturedCount = count;
    return prepareSpans(registry, batch, list, start, end, camera, false);
  }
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
    writePose(batch, o, camera, slot);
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
