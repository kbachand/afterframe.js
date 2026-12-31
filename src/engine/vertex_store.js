// Vertex arrays capture attribute pointers and the element binding. The data
// buffers are shared by identity across programs, shadow passes and instances.
import {BufferAttribute} from './geometry_buffers.js';
import {StaticDrawUsage, DynamicDrawUsage} from './constants.js';

// Pack only pristine, CPU-owned float streams. An edit switches back to the
// normal independent upload path so a partial change never copies its peer.
function staticVector(a) {
  return a && a.version === 0 && a.itemSize === 3 && !a.normalized && !a.isInstancedBufferAttribute &&
    a.usage === StaticDrawUsage && !a.updateRanges?.length && a.array instanceof Float32Array &&
    a.onUploadCallback === BufferAttribute.prototype.onUploadCallback;
}

function dynamicVector(a) {
  return a && a.usage === DynamicDrawUsage && a.itemSize === 3 && !a.normalized && !a.isInstancedBufferAttribute &&
    a.array instanceof Float32Array && a.count > 0 && a.array.length === 3 * a.count && Number.isInteger(a.count) &&
    a.onUploadCallback === BufferAttribute.prototype.onUploadCallback;
}

function affineRows(a) {
  for (let i = 3; i < a.length; i += 16) {
    if (a[i] !== 0 || a[i+4] !== 0 || a[i+8] !== 0 || a[i+12] !== 1) return false;
  }
  return true;
}

function componentType(gl, array) {
  if (array instanceof Float32Array) return gl.FLOAT;
  if (array instanceof Uint16Array) return gl.UNSIGNED_SHORT;
  if (array instanceof Uint32Array) return gl.UNSIGNED_INT;
  if (array instanceof Uint8Array || array instanceof Uint8ClampedArray) return gl.UNSIGNED_BYTE;
  if (array instanceof Int8Array) return gl.BYTE;
  if (array instanceof Int16Array) return gl.SHORT;
  if (array instanceof Int32Array) return gl.INT;
  throw new TypeError('Unsupported WebGL vertex array type');
}

function reflect(gl, program) {
  const inputs = [];
  const count = gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES);
  const signed = [gl.INT, gl.INT_VEC2, gl.INT_VEC3, gl.INT_VEC4];
  const unsigned = [gl.UNSIGNED_INT, gl.UNSIGNED_INT_VEC2, gl.UNSIGNED_INT_VEC3, gl.UNSIGNED_INT_VEC4];
  for (let i = 0; i < count; i++) {
    const {name, size, type} = gl.getActiveAttrib(program, i);
    const location = gl.getAttribLocation(program, name);
    if (location < 0) continue;
    const key = name.replace(/\[0\]$/, '');
    const affine = key === 'instanceMatrix' && type != null && type === gl.FLOAT_MAT4x3;
    const columns = affine || type === gl.FLOAT_MAT4 ? 4 : type === gl.FLOAT_MAT3 ? 3 : type === gl.FLOAT_MAT2 ? 2 : 1;
    const integer = signed.includes(type) ? -1 : unsigned.includes(type) ? 1 : 0;
    const morph = /^morph(Target|Normal|Color)(\d+)$/.exec(key);
    const family = morph && (morph[1] === 'Target' ? 'position' : morph[1].toLowerCase());
    const slots = columns * size;
    const packedOffset = slots !== 1 || integer ? -1 : key === 'position' ? 0 : key === 'normal' ? 12 : -1;
    inputs.push({key, location, slots, affine, integer, packedOffset, family, target:morph && Number(morph[2])});
  }
  inputs.pair = inputs.some(i => i.packedOffset === 0) && inputs.some(i => i.packedOffset === 12);
  inputs.packed = inputs.findIndex(input => input.packedOffset >= 0);
  return inputs;
}

function resolve(object, input) {
  const {geometry} = object;
  // Built-in streams use direct property loads. Custom names and
  // morph families retain their reflected lookup path.
  switch (input.key) {
    case 'position': return geometry.attributes.position;
    case 'normal': return geometry.attributes.normal;
    case 'uv': return geometry.attributes.uv;
    case 'color': return geometry.attributes.color;
    case 'afTransformSlot': return object.afTransformSlot || geometry.attributes.afTransformSlot;
    case 'instanceMatrix': return object.instanceMatrix || geometry.attributes.instanceMatrix;
    case 'instanceColor': return object.instanceColor || geometry.attributes.instanceColor;
  }
  if (input.family) return geometry.morphAttributes?.[input.family]?.[input.target];
  return geometry.attributes[input.key];
}

function edgeIndex(source, count) {
  const size = 6 * Math.floor(count / 3);
  const wide = source ? source.array instanceof Uint32Array : count > 65535;
  const array = wide ? new Uint32Array(size) : new Uint16Array(size);
  for (let i = 0, j = 0; j < size; i += 3) {
    const a = source ? source.array[i] : i, b = source ? source.array[i + 1] : i + 1, c = source ? source.array[i + 2] : i + 2;
    array[j++] = a; array[j++] = b; array[j++] = b;
    array[j++] = c; array[j++] = c; array[j++] = a;
  }
  return {array, count:size, itemSize:1, usage:35044, version:0};
}

function wireIndex(record, source, count) {
  const previous = record.edges;
  if (!previous || previous.source !== source || previous.array !== source?.array ||
      previous.version !== source?.version || previous.count !== count) {
    record.edges = {source, array:source?.array, version:source?.version, count, index:edgeIndex(source, count)};
  }
  return record.edges.index;
}

function setDefault(gl, input) {
  // Generic attribute values are context state, not part of a VAO.
  const white = input.key === 'color' || input.key === 'instanceColor';
  const z = white || input.key === 'normal' ? 1 : 0;
  for (let c = 0; c < input.slots; c++) {
    const slot = input.location + c;
    if (input.integer < 0) gl.vertexAttribI4i(slot, 0, 0, 0, 1);
    else if (input.integer > 0) gl.vertexAttribI4ui(slot, 0, 0, 0, 1);
    else gl.vertexAttrib4f(slot, white ? 1 : 0, white ? 1 : 0, z, 1);
  }
}

export function createVertexStore(gl, info) {
  const layouts = new WeakMap(), buffers = new Map(), geometries = new Map(), instances = new Map();
  const pairs = new WeakMap();
  // ARRAY_BUFFER is context state. The element binding belongs to each VAO
  // and must still be attached independently, even for a shared index.
  let boundArray = null, boundVao = null;
  let uploads = 0;
  function invalidateBindings() { boundArray = boundVao = null; }

  function acquire(attribute) {
    let data = buffers.get(attribute);
    if (!data) {
      const handle = gl.createBuffer();
      if (!handle) throw new Error('Unable to allocate a WebGL vertex buffer');
      // Initialize layout metadata together to keep a consistent record
      // shape for unchanged, shared and streaming buffers.
      data = {handle, attribute, users:0, bytes:-1, array:null, type:0, version:-1, usage:undefined, affine:false};
      buffers.set(attribute, data);
    }
    data.users++;
    return data;
  }

  function release(data) {
    if (!data || --data.users) return;
    if (data.attribute) buffers.delete(data.attribute);
    else if (pairs.get(data.position) === data) pairs.delete(data.position);
    if (boundArray === data.handle) boundArray = null;
    gl.deleteBuffer(data.handle);
  }

  function packedPair(position, normal, create) {
    if (!staticVector(position) || !staticVector(normal) || position === normal ||
        position.count !== normal.count || position.count > 65535 || !Number.isInteger(position.count) ||
        position.array.length !== 3 * position.count || normal.array.length !== position.array.length) return null;
    const current = pairs.get(position);
    if (current && !current.stream && current.positions === position.array && current.normal === normal &&
        current.normals === normal.array) return current;
    if (!create || current || buffers.has(position) || buffers.has(normal)) return null;
    // Keep the public arrays, triangle order, vertex IDs and precision intact.
    // The staging array dies after upload. Only the VAOs own the GPU buffer.
    const positions = position.array, normals = normal.array;
    const packed = new Float32Array(positions.length * 2);
    for (let i = 0, j = 0; i < positions.length; i += 3, j += 6) {
      packed[j] = positions[i]; packed[j+1] = positions[i+1]; packed[j+2] = positions[i+2];
      packed[j+3] = normals[i]; packed[j+4] = normals[i+1]; packed[j+5] = normals[i+2];
    }
    const handle = gl.createBuffer();
    if (!handle) throw new Error('Unable to allocate a WebGL vertex buffer');
    gl.bindBuffer(gl.ARRAY_BUFFER, handle);
    boundArray = handle;
    gl.bufferData(gl.ARRAY_BUFFER, packed, gl.STATIC_DRAW);
    uploads++;
    const data = {position, normal, positions, normals, handle, users:0, count:position.count, length:positions.length};
    pairs.set(position, data);
    return data;
  }

  // Adjacent dynamic planes need no interleaving or staging copy. A joint
  // update sends both views at once. Preserve the independent revision and
  // subrange semantics when only part of either plane was modified.
  function streamPair(position, normal) {
    if (!dynamicVector(position) || !dynamicVector(normal) || position.count !== normal.count) return null;
    const positions = position.array, normals = normal.array;
    if (positions.buffer !== normals.buffer || positions.byteOffset + positions.byteLength !== normals.byteOffset) return null;
    let pair = pairs.get(position);
    if (!pair) {
      if (buffers.has(position) || buffers.has(normal)) return null;
      const stream = new Float32Array(positions.buffer, positions.byteOffset, positions.length * 2);
      const handle = gl.createBuffer();
      if (!handle) throw new Error('Unable to allocate a WebGL vertex buffer');
      pair = {position, normal, positions, normals, handle, users:0, stream};
      gl.bindBuffer(gl.ARRAY_BUFFER, handle);
      boundArray = handle;
      gl.bufferData(gl.ARRAY_BUFFER, stream, DynamicDrawUsage);
      uploads++;
      pairs.set(position, pair);
    } else {
      if (!pair.stream || pair.normal !== normal || pair.positions !== positions || pair.normals !== normals ||
          pair.stream.length !== positions.length * 2) return null;
      const p = pair.pVersion !== position.version, n = pair.nVersion !== normal.version;
      if (!p && !n) return pair;
      if (boundArray !== pair.handle) {
        gl.bindBuffer(gl.ARRAY_BUFFER, pair.handle);
        boundArray = pair.handle;
      }
      if (p && n && !position.updateRanges.length && !normal.updateRanges.length) {
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, pair.stream);
        uploads++;
      } else {
        if (p) updatePlane(position, pair.pVersion, 0);
        if (n) updatePlane(normal, pair.nVersion, positions.byteLength);
      }
    }
    if (pair.pVersion !== position.version) position.clearUpdateRanges();
    if (pair.nVersion !== normal.version) normal.clearUpdateRanges();
    pair.pVersion = position.version;
    pair.nVersion = normal.version;
    return pair;
  }

  function updatePlane(a, version, offset) {
    if (version + 1 === a.version && a.updateRanges.length) {
      for (const {start, count} of a.updateRanges) {
        if (count > 0) gl.bufferSubData(gl.ARRAY_BUFFER, offset + start * 4, a.array, start, count);
      }
    } else gl.bufferSubData(gl.ARRAY_BUFFER, offset, a.array);
    uploads++;
  }

  function upload(data, target, attach, affine = false) {
    const a = data.attribute, array = a.array, usage = a.usage ?? gl.STATIC_DRAW;
    const changed = data.version !== a.version || data.array !== array || data.usage !== usage;
    if (!changed && !attach) return;
    if (target !== gl.ARRAY_BUFFER || boundArray !== data.handle) {
      gl.bindBuffer(target, data.handle);
      if (target === gl.ARRAY_BUFFER) boundArray = data.handle;
    }
    if (!changed) return;
    let partial = false;
    if (data.bytes !== array.byteLength || data.usage !== usage) {
      gl.bufferData(target, array, usage);
    // A different renderer may have consumed the ranges for an earlier
    // revision. A partial patch is safe only against its immediate base.
    } else if (data.array === array && data.version + 1 === a.version && a.updateRanges?.length) {
      partial = true;
      for (const {start, count} of a.updateRanges) {
        if (count > 0) gl.bufferSubData(target, start * array.BYTES_PER_ELEMENT, array, start, count);
      }
    } else gl.bufferSubData(target, 0, array);
    // A specialized program already verified the entire incoming stream.
    // A full upload from another pass can certify it here. A patch cannot.
    data.affine = !partial && (affine || (a.itemSize === 16 && array instanceof Float32Array && affineRows(array)));
    a.clearUpdateRanges?.();
    if (data.array !== array) data.type = componentType(gl, array);
    data.bytes = array.byteLength;
    data.array = array;
    data.version = a.version;
    data.usage = usage;
    uploads++;
    a.onUploadCallback?.();
  }

  function close(entry) {
    if (boundVao === entry.vao) boundVao = null;
    gl.deleteVertexArray(entry.vao);
    for (const field of entry.fields) release(field?.data);
    release(entry.index);
  }

  function clearBucket(bucket) {
    for (const map of [bucket.solid, bucket.wire]) {
      for (const entry of map.values()) close(entry);
      map.clear();
    }
  }

  function removeInstance(object) {
    const owner = instances.get(object);
    if (!owner) return;
    object.removeEventListener('dispose', owner.dispose);
    owner.record.instances.delete(object);
    instances.delete(object);
    clearBucket(owner);
  }

  function removeGeometry(geometry) {
    const record = geometries.get(geometry);
    if (!record) return;
    geometry.removeEventListener('dispose', record.dispose);
    for (const object of record.instances) removeInstance(object);
    clearBucket(record);
    geometries.delete(geometry);
    info.memory.geometries--;
  }

  function getRecord(geometry) {
    let record = geometries.get(geometry);
    if (!record) {
      record = {solid:new Map(), wire:new Map(), instances:new Set(), dispose:() => removeGeometry(geometry)};
      geometry.addEventListener('dispose', record.dispose);
      geometries.set(geometry, record);
      info.memory.geometries++;
    }
    return record;
  }

  function instanceBucket(record, object) {
    let owner = instances.get(object);
    if (owner && owner.record !== record) {
      removeInstance(object);
      owner = undefined;
    }
    if (!owner) {
      owner = {record, solid:new Map(), wire:new Map(), dispose:() => removeInstance(object)};
      object.addEventListener('dispose', owner.dispose);
      instances.set(object, owner);
      record.instances.add(object);
    }
    return owner;
  }

  function bind(object, program, wireframe = false) {
    const geometry = object.geometry, position = geometry?.attributes.position;
    if (!position) return null;
    const record = getRecord(geometry), instanced = !!object.isInstancedMesh;
    const bucket = instanced ? instanceBucket(record, object) : record;
    const lines = wireframe && !object.isPoints && !object.isLine;
    const cache = lines ? bucket.wire : bucket.solid;
    let entry = cache.get(program);
    if (!entry) {
      if (!layouts.has(program)) layouts.set(program, reflect(gl, program));
      const vao = gl.createVertexArray();
      if (!vao) throw new Error('Unable to allocate a WebGL vertex array');
      entry = {vao, inputs:layouts.get(program), fields:[], index:null, draw:null};
      cache.set(program, entry);
    }
    if (boundVao !== entry.vao) {
      gl.bindVertexArray(entry.vao);
      boundVao = entry.vao;
    }
    let limit = instanced ? Math.max(0, Math.floor(object.count)) : null;
    let pair = null;
    if (geometry.index && geometry.streamPositionNormal && entry.inputs.packed >= 0) {
      pair = streamPair(position, geometry.attributes.normal);
    } else if (geometry.index) {
      // The VAO still owns this stream until its first packed input is
      // replaced. Match both sources, including edits without a version bump.
      const normal = geometry.attributes.normal;
      const current = entry.inputs.packed >= 0 ? entry.fields[entry.inputs.packed]?.data : null;
      if (current?.position === position && !current.stream && current.positions === position.array &&
          current.normal === normal && current.normals === normal.array &&
          position.count === current.count && normal.count === current.count &&
          position.array.length === current.length && normal.array.length === current.length &&
          staticVector(position) && staticVector(normal)) pair = current;
      else if (entry.inputs.pair || pairs.has(position)) pair = packedPair(position, normal, entry.inputs.pair);
    }
    for (let i = 0; i < entry.inputs.length; i++) {
      const input = entry.inputs[i], old = entry.fields[i];
      if (pair && input.packedOffset >= 0) {
        if (old?.data === pair) continue;
        pair.users++;
        release(old?.data);
        entry.fields[i] = {data:pair};
        if (boundArray !== pair.handle) {
          gl.bindBuffer(gl.ARRAY_BUFFER, pair.handle);
          boundArray = pair.handle;
        }
        gl.enableVertexAttribArray(input.location);
        if (pair.stream) gl.vertexAttribPointer(input.location, 3, gl.FLOAT, false, 0, input.packedOffset ? pair.positions.byteLength : 0);
        else gl.vertexAttribPointer(input.location, 3, gl.FLOAT, false, 24, input.packedOffset);
        gl.vertexAttribDivisor(input.location, 0);
        continue;
      }
      const attribute = resolve(object, input);
      if (!attribute) {
        if (old) {
          for (let k = 0; k < input.slots; k++) gl.disableVertexAttribArray(input.location + k);
          release(old.data);
          entry.fields[i] = null;
        }
        setDefault(gl, input);
        continue;
      }
      const divisor = attribute.isInstancedBufferAttribute ? attribute.meshPerAttribute : 0;
      if (divisor) limit = Math.min(limit ?? Infinity, attribute.count * divisor);
      // Check the layout captured by this VAO, independently of the shared
      // buffer. Another program may already have uploaded a different view.
      if (old && old.data.attribute === attribute && old.data.array === attribute.array && old.type === old.data.type &&
          old.itemSize === attribute.itemSize && old.normalized === attribute.normalized && old.divisor === divisor) {
        if (old.data.version !== attribute.version ||
            old.data.usage !== (attribute.usage ?? gl.STATIC_DRAW)) upload(old.data, gl.ARRAY_BUFFER, false, input.affine);
        continue;
      }
      const type = componentType(gl, attribute.array);
      const width = attribute.itemSize / input.slots;
      if (!Number.isInteger(width) || width < 1 || width > 4) throw new RangeError('Invalid vertex layout for ' + input.key);
      const changed = !old || old.data.attribute !== attribute || old.type !== type || old.width !== width ||
        old.normalized !== attribute.normalized || old.divisor !== divisor;
      if (!changed) {
        upload(old.data, gl.ARRAY_BUFFER, false, input.affine);
        continue;
      }
      const data = acquire(attribute);
      release(old?.data);
      entry.fields[i] = {data, type, width, normalized:attribute.normalized, divisor, itemSize:attribute.itemSize};
      upload(data, gl.ARRAY_BUFFER, true, input.affine);
      const bytes = width * attribute.array.BYTES_PER_ELEMENT, stride = input.slots > 1 ? input.slots * bytes : 0;
      for (let k = 0; k < input.slots; k++) {
        const slot = input.location + k;
        gl.enableVertexAttribArray(slot);
        if (input.integer) gl.vertexAttribIPointer(slot, width, type, stride, k * bytes);
        else gl.vertexAttribPointer(slot, input.affine ? 3 : width, type, attribute.normalized, stride, k * bytes);
        gl.vertexAttribDivisor(slot, divisor);
      }
    }

    const source = geometry.index, count = source?.count ?? position.count;
    const index = lines ? wireIndex(record, source, count) : source;
    const changed = entry.index?.attribute !== (index ?? undefined);
    if (changed) {
      release(entry.index);
      entry.index = index ? acquire(index) : null;
      if (!index) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    }
    if (entry.index && (changed || entry.index.version !== index.version || entry.index.array !== index.array ||
        entry.index.usage !== (index.usage ?? gl.STATIC_DRAW))) upload(entry.index, gl.ELEMENT_ARRAY_BUFFER, changed);
    const mode = object.isPoints ? gl.POINTS : lines ? gl.LINES : object.isLine ? gl.LINE_STRIP : gl.TRIANGLES;
    const indexType = index ? entry.index.type : 0, stride = index?.array.BYTES_PER_ELEMENT ?? 1;
    const drawCount = index?.count ?? position.count, draw = entry.draw;
    // Reuse only the final scalar parameters after validating the live VAO.
    // A retained result must remain correct across edits and nested draws.
    if (draw && draw.indexType === indexType && draw.stride === stride && draw.count === drawCount &&
        draw.mode === mode && draw.instances === limit) return draw;
    entry.draw = Object.freeze({indexType, stride, count:drawCount, mode, instances:limit});
    return entry.draw;
  }

  function dispose() {
    for (const geometry of geometries.keys()) removeGeometry(geometry);
  }

  // Compilation can precede writes to a new array. Cache the layout only
  // on the actual uploaded buffer, never on a speculative compile.
  function affineStream(attribute) {
    const a = attribute?.array;
    if (!(a instanceof Float32Array) || attribute.itemSize !== 16 || attribute.normalized ||
        !a.length || a.length % 16 || attribute.updateRanges?.length ||
        attribute.onUploadCallback !== BufferAttribute.prototype.onUploadCallback) return false;
    const data = buffers.get(attribute);
    if (data?.array === a && data.version === attribute.version && data.usage === (attribute.usage ?? gl.STATIC_DRAW)) {
      return data.affine;
    }
    return affineRows(a);
  }

  return {bind, dispose, affineStream, invalidateBindings, get uploads() { return uploads; }};
}
