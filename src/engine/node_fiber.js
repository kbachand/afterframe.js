import {bindVector, createFiber, floatStorage} from './fiber.js';
import {createFiberUpdates} from './instance_updates.js';
import {connectVectorGraph} from './vector_graph.js';

// Compile a closed set of scene destinations once. Programs supply numbers,
// never paths or object identities. The host owns the scene and the wiring.
const transforms = /^(position|rotation|scale)([XYZ])?$/;
const materialScalars = new Set(['opacity', 'roughness', 'metalness', 'emissiveIntensity']);
const axes = ['x', 'y', 'z'];

function expectWidth(width, expected) {
  if (width !== expected) throw new TypeError('Expected a fiber input of width ' + expected);
}

function reserve(claims, object, key) {
  let keys = claims.get(object);
  if (!keys) claims.set(object, keys = new Set());
  if (keys.has(key)) throw new TypeError('Conflicting node fiber destinations');
  keys.add(key);
}

function scalar(target, key, input, claims) {
  expectWidth(input.width, 1);
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor?.writable || !Number.isFinite(descriptor.value)) throw new TypeError('Expected a writable scalar destination');
  reserve(claims, target, key);
  return () => {
    const value = input.value;
    if (!Object.is(target[key], value)) target[key] = value;
  };
}

function rgb(owner, key, input, claims) {
  expectWidth(input.width, 3);
  const color = owner[key];
  if (!color?.isColor) throw new TypeError('Expected a color destination');
  reserve(claims, color, 'rgb');
  const v = input.value;
  return () => {
    if (!Object.is(color.r, v[0]) || !Object.is(color.g, v[1]) || !Object.is(color.b, v[2])) color.setRGB(v[0], v[1], v[2]);
  };
}

// A sequence of uniform cells is common in a vector graph. Validate every
// target before publishing anything, then copy the bound lanes in order.
function vectorBlock(checks, writes) {
  const rows = [];
  checks.push(() => {
    for (let i = 0; i < rows.length; i++) {
      const {cell, vector, width} = rows[i];
      if (cell.value !== vector || vector.length !== width) throw new TypeError('Fiber vector storage changed');
    }
  });
  writes.push(() => {
    for (let i = 0; i < rows.length; i++) {
      const {vector, value, width} = rows[i];
      for (let j = 0; j < width; j++) if (!Object.is(vector[j], value[j])) vector[j] = value[j];
    }
  });
  return rows;
}

function sceneTarget(target, input, claims) {
  const {property, node, material} = target;
  if (typeof property !== 'string') throw new TypeError('Expected a scene property');
  if (material?.isMaterial) {
    if (property === 'color' || property === 'emissive') return rgb(material, property, input, claims);
    if (materialScalars.has(property)) return scalar(material, property, input, claims);
  }
  if (!node?.isObject3D) throw new TypeError('Unsupported node fiber destination');
  if (node.isLight && property === 'intensity') return scalar(node, property, input, claims);
  if (node.isLight && property === 'color') return rgb(node, property, input, claims);
  const match = transforms.exec(property);
  if (!match || !node.matrixAutoUpdate || !node.matrixWorldAutoUpdate) {
    throw new TypeError('Expected an automatically updated scene transform');
  }
  const local = node[match[1]];
  if (match[2]) {
    expectWidth(input.width, 1);
    const axis = match[2].toLowerCase();
    reserve(claims, local, axis);
    return () => {
      if (!Object.is(local[axis], input.value)) local[axis] = input.value;
    };
  }
  expectWidth(input.width, 3);
  for (const axis of axes) reserve(claims, local, axis);
  const v = input.value;
  return () => {
    if (!Object.is(local.x, v[0]) || !Object.is(local.y, v[1]) || !Object.is(local.z, v[2])) local.set(v[0], v[1], v[2]);
  };
}

function meshTarget(target, input, claims, meshes, row) {
  const {mesh, property, instance} = target;
  expectWidth(input.width, 3);
  if (!mesh?.isInstancedMesh || !Number.isSafeInteger(instance) || instance < 0 ||
      instance >= mesh.instanceMatrix.count) throw new RangeError('Expected an allocated mesh instance');
  const color = property === 'color';
  if (!color && property !== 'position') throw new TypeError('Only instance position and color are supported');
  const buffer = color ? mesh.instanceColor : mesh.instanceMatrix;
  if (!buffer || instance >= buffer.count) throw new RangeError('Allocate instance colors before binding');
  reserve(claims, buffer, instance);
  let updates = meshes.get(mesh);
  if (!updates) meshes.set(mesh, updates = createFiberUpdates(mesh, true));
  row(updates, property, instance);
}

function timelineInputs(timeline) {
  if (!Array.isArray(timeline?.fibers) ||
      !timeline.fibers.length || timeline.fibers.length > 64) throw new TypeError('Expected scene fiber bindings');
  const inputs = Object.create(null);
  for (const binding of timeline.fibers) {
    const width = binding?.tracks?.length ?? 1;
    if (!Number.isInteger(width) || width < 1 || width > 4) throw new TypeError('Invalid fiber width');
    inputs[binding.slot] = {width, value: width === 1 ? 0 : new Float32Array(width)};
  }
  return {inputs, bindings: timeline.fibers, ...createFiber(timeline, inputs)};
}

export function createNodeFiber(timeline, bindings) {
  if (!bindings || typeof bindings !== 'object') throw new TypeError('Expected scene fiber bindings');
  const staged = connectVectorGraph(timeline, bindings) ?? timelineInputs(timeline);
  const {inputs} = staged;
  const meshes = new Map(), attributes = new Map(), claims = new Map(), ranges = [], checks = [], writes = [];
  let disposed = false;
  const updates = [];
  function dispose() {
    if (disposed) return;
    disposed = true;
    staged.dispose();
    for (const updates of meshes.values()) updates.dispose();
    meshes.clear();
    for (const edits of attributes.values()) edits.dispose();
    attributes.clear();
    updates.length = 0;
    checks.length = writes.length = 0;
  }
  try {
    let vectors = null;
    for (const {slot} of staged.bindings) {
      if (!Object.hasOwn(bindings, slot)) throw new RangeError('Unbound scene fiber input ' + slot);
      const input = inputs[slot], selected = bindings[slot];
      const targets = Array.isArray(selected) ? selected : [selected];
      if (!targets.length) throw new TypeError('Empty node fiber destination list');
      // A shared value can feed many rows. Keep a single writer per owner
      // and property, preserving the original order within each channel.
      const groups = new Map();
      let checkFloat = false;
      function row(owner, property, index) {
        let group = groups.get(owner);
        if (!group) groups.set(owner, group = Object.create(null));
        if (!group[property]) writes.push(owner.link(input, group[property] = [], property));
        group[property].push(index);
      }
      for (const target of targets) {
        if (target == null || typeof target !== 'object' ||
            ['node', 'material', 'mesh', 'cell', 'attribute'].filter(key => Object.hasOwn(target, key)).length !== 1) {
          throw new TypeError('Expected one node, material, mesh, attribute or input cell');
        }
        if (input.width === 1 || !Object.hasOwn(target, 'cell')) vectors = null;
        if (Object.hasOwn(target, 'mesh')) {
          meshTarget(target, input, claims, meshes, row);
        } else if (Object.hasOwn(target, 'attribute')) {
          const {attribute, index} = target;
          expectWidth(input.width, attribute?.itemSize);
          if (!Number.isSafeInteger(index) || index < 0 || index >= attribute.count) {
            throw new RangeError('Index outside attribute capacity');
          }
          reserve(claims, attribute, index);
          let edits = attributes.get(attribute);
          if (!edits) attributes.set(attribute, edits = createFiberUpdates(attribute));
          if (input.width === 1) checkFloat = true;
          row(edits, 'attribute', index);
        } else if (Object.hasOwn(target, 'cell')) {
          groups.clear();
          const {cell} = target;
          if (input.width === 1) writes.push(scalar(cell, 'value', input, claims));
          else {
            const vector = Object.getOwnPropertyDescriptor(cell, 'value')?.value;
            const {width, value} = input;
            bindVector(vector, width, slot, ranges);
            vectors ??= vectorBlock(checks, writes);
            vectors.push({cell, vector, value, width});
          }
        } else {
          groups.clear();
          writes.push(sceneTarget(target, input, claims));
        }
      }
      if (checkFloat) checks.push(() => {
        if (!Number.isFinite(Math.fround(input.value))) throw new RangeError('Nonfinite attribute sample');
      });
    }
    // Reject competing upload owners even if they currently write different
    // rows. A second view of a dirty buffer has its own version and ranges.
    for (const attribute of attributes.keys()) {
      const {buffer, start, end} = floatStorage(attribute.array);
      if (ranges.some(r => r.buffer === buffer && r.start < end && start < r.end)) {
        throw new TypeError('Node fiber attribute storage must not overlap');
      }
      ranges.push({buffer, start, end});
    }
    const shared = new Set();
    for (const mesh of meshes.keys()) {
      for (const attribute of [mesh.instanceMatrix, mesh.instanceColor]) {
        if (!attribute || shared.has(attribute)) continue;
        const {buffer, start, end} = floatStorage(attribute.array);
        if (ranges.some(r => r.buffer === buffer && r.start < end && start < r.end)) {
          throw new TypeError('Node fiber destinations cannot alias instance storage');
        }
        shared.add(attribute);
        ranges.push({buffer, start, end});
      }
    }
  } catch (error) {
    dispose();
    throw error;
  }
  for (const group of meshes.values()) updates.push(group);
  for (const group of attributes.values()) updates.push(group);
  claims.clear();
  ranges.length = 0;
  return {
    sample(time) {
      if (disposed) throw new Error('Node fiber is disconnected');
      // Validate the entire timeline before touching any live destination.
      const pose = staged.sample(time);
      for (let i = 0; i < checks.length; i++) checks[i]();
      for (let i = 0; i < updates.length; i++) updates[i].validate();
      for (let i = 0; i < writes.length; i++) writes[i]();
      for (let i = 0; i < updates.length; i++) updates[i].flush();
      return pose;
    },
    dispose
  };
}
