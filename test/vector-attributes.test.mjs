import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadTimeline} from '../src/animation.mjs';
import {
  BufferAttribute, Float32BufferAttribute, InstancedBufferAttribute, Group, InstancedMesh, createInstanceUpdates,
  compileVectorGraph, createAttributeUpdates, createNodeFiber
} from '../src/engine/index.js';
import {composeCameraPair} from '../src/engine/program_store.js';

const timeline = loadTimeline({
  version: 2, scene: 'signal', duration_ms: 1000,
  tracks: {amount: [{at: 0, value: 0, ease: 'linear'}, {at: 1000, value: 1, ease: 'linear'}]},
  fibers: [{track: 'amount', slot: 'gain'}]
});
const graph = compileVectorGraph(timeline, {
  light: {op: 'multiply', args: [[1, .5, .25, 1], 'gain']}
});

test('one vector graph drives a uniform, a custom instance stream and scalar vertices', () => {
  const tint = {value: new Float32Array(4)};
  const weight = new Float32BufferAttribute([0, 0, 0], 1);
  const glow = new InstancedBufferAttribute(new Float32Array(4096 * 4), 4);
  const fiber = createNodeFiber(graph, {
    light: [{cell: tint}, {attribute: glow, index: 4095}, {attribute: glow, index: 5}],
    gain: {attribute: weight, index: 1}
  });
  fiber.sample(500);
  assert.deepEqual([...tint.value], [.5, .25, .125, .5]);
  assert.deepEqual(glow.array.slice(-4), tint.value);
  assert.deepEqual(glow.array.slice(20, 24), tint.value);
  assert.deepEqual(glow.updateRanges, [{start: 20, count: 4}, {start: 16380, count: 4}]);
  assert.deepEqual([...weight.array], [0, .5, 0]);
  for (let i = 0; i < 120; i++) fiber.sample(500);
  assert.equal(glow.version, 1);
  assert.equal(weight.version, 1);
  fiber.sample(0);
  assert.equal(glow.version, 2);
  assert.deepEqual([...glow.array.slice(-4)], [0, 0, 0, 0]);
  fiber.dispose();
  assert.throws(() => fiber.sample(1), /disconnected/);
});

test('attribute edits compare stored precision, validate the complete row and preserve earlier writes', () => {
  for (const width of [1, 2, 3, 4]) {
    const attribute = new Float32BufferAttribute(new Float32Array(width * 10), width);
    const edits = createAttributeUpdates(attribute);
    const v = width === 1 ? .1 : Array(width).fill(.1);
    assert.equal(edits.set(3, v).flush(), width);
    assert.equal(edits.set(3, v).flush(), 0);
    assert.throws(() => edits.set(10, v));
    assert.throws(() => edits.set(5, width === 1 ? Infinity : [...v.slice(1), 1e50]));
    assert.deepEqual(attribute.array.slice(5 * width, 6 * width), new Float32Array(width));
    edits.set(0, v).dispose();
    assert.deepEqual(attribute.updateRanges, [{start: 0, count: width}, {start: 3 * width, count: width}]);
    assert.throws(() => edits.set(1, v), /disposed/);
  }
});

test('node destinations reject conflicting writers, changed storage and overflow before a live update', () => {
  const attr = new Float32BufferAttribute([0, 0, 0, 0], 4);
  const binding = {attribute: attr, index: 0};
  for (const light of [[binding, binding], {...binding, index: 1}, {...binding, index: .1},
    {...binding, node: new Group()}, [binding, {cell: {value: attr.array}}],
    {...binding, attribute: new Float32BufferAttribute([0, 0], 2)}]) {
    assert.throws(() => createNodeFiber(graph, {light}));
  }
  const mesh = new InstancedMesh(undefined, undefined, 1);
  const alias = new InstancedBufferAttribute(mesh.instanceMatrix.array.subarray(12), 4);
  const pose = compileVectorGraph(timeline, {
    move: {op: 'multiply', args: [[1, 1, 0], 'gain']}, paint: {op: 'multiply', args: [[1, 0, 0, 1], 'gain']}
  });
  assert.throws(() => createNodeFiber(pose, {
    move: {mesh, instance: 0, property: 'position'}, paint: {attribute: alias, index: 0}
  }), /alias/);
  const node = new Group();
  const link = createNodeFiber(graph, {gain: {node, property: 'positionY'}, light: binding});
  attr.array = attr.array.slice();
  assert.throws(() => link.sample(250), /storage/);
  assert.equal(node.position.y, 0);
  link.dispose();
  const big = compileVectorGraph(timeline, {large: {op: 'multiply', args: ['gain', 1e60]}});
  const scalar = new Float32BufferAttribute([0], 1);
  const overflow = createNodeFiber(big, {gain: {node, property: 'positionY'}, large: {attribute: scalar, index: 0}});
  assert.throws(() => overflow.sample(500), /Nonfinite/);
  assert.equal(node.position.y, 0);
  overflow.dispose();
});

test('camera composition only handles grouped built-ins and preserves function argument parentheses', () => {
  const material = {isShaderMaterial: true};
  const vertex = 'void main() { gl_Position = ( projectionMatrix * viewMatrix ) * vec4(position, 1.); }';
  const recipe = (vertexShader = vertex, uniforms = {}) => ({vertexShader, fragmentShader: '', uniforms});
  for (const source of ['#define viewMatrix local\n' + vertex, 'mat4 viewMatrix; ' + vertex,
    'mat4 afClipFromWorld; ' + vertex, vertex.replace(' * viewMatrix )', ' ) * viewMatrix'),
    vertex.replace('projectionMatrix * viewMatrix', 'viewMatrix * projectionMatrix')]) {
    const r = recipe(source);
    assert.equal(composeCameraPair(material, r), false);
    assert.equal(r.vertexShader, source);
  }
  for (const key of ['projectionMatrix', 'viewMatrix', 'afClipFromWorld']) {
    assert.equal(composeCameraPair(material, recipe(vertex, {[key]: {value: 1}})), false);
  }
  assert.equal(composeCameraPair({...material, precomposeCamera: false}, recipe()), false);
  const basic = {isMeshBasicMaterial: true};
  assert.equal(composeCameraPair(basic, recipe()), true);
  assert.equal(composeCameraPair({...basic, precomposeCamera: false}, recipe()), false);
  assert.equal(composeCameraPair(basic, recipe(vertex, {projectionMatrix:{}})), false);
  assert.equal(composeCameraPair({isMeshStandardMaterial:true}, recipe()), false);
  const input = recipe('mat4 copy = transpose(projectionMatrix*viewMatrix);');
  assert.equal(composeCameraPair(material, input), true);
  assert.match(input.vertexShader, /transpose\(afClipFromWorld\)/);
});

test('incremental bounds publish once and match the normal culling path after cancellation', () => {
  const mesh = new InstancedMesh(undefined, undefined, 1300);
  const geometry = mesh.geometry, data = new Float32Array(6000 * 3);
  for (let i = 0; i < data.length; i++) data[i] = Math.sin(.4582 * i) * (i % 301);
  geometry.setAttribute('position', new Float32BufferAttribute(data, 3));
  for (let i = 0; i < mesh.count; i++) mesh.instanceMatrix.array[i * 16 + 12] = i * .1;
  for (const owner of [geometry, mesh]) {
    owner.computeBoundingSphere();
    const expected = owner.boundingSphere.clone();
    owner.boundingSphere = null;
    const steps = owner.computeBoundingSphereSteps();
    assert.equal(steps.next().done, false);
    steps.return();
    assert.equal(owner.boundingSphere, null);
    assert([...owner.computeBoundingSphereSteps()].length >= 2);
    assert.deepEqual(owner.boundingSphere, expected);
  }
});

test('a new revision invalidates a partially scanned bound', () => {
  const mesh = new InstancedMesh(undefined, undefined, 513);
  mesh.geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(7000 * 3), 3));
  const scan = mesh.geometry.computeBoundingSphereSteps();
  scan.next();
  mesh.geometry.attributes.position.setX(0, 12).needsUpdate = true;
  assert(scan.next().done);
  assert.equal(mesh.geometry.boundingSphere, null);
  mesh.geometry.computeBoundingSphere();
  const rows = mesh.computeBoundingSphereSteps();
  rows.next();
  const edits = createInstanceUpdates(mesh);
  edits.setPosition(0, 100, 0, 0).flush();
  assert(rows.next().done);
  assert.equal(mesh.boundingSphere, null);
  mesh.computeBoundingSphere();
  assert(mesh.boundingSphere.radius >= 50);
  edits.dispose();
});

test('the same bytes cannot be driven as an attribute and a cell or by competing mesh views', () => {
  const input = new Float32Array(4), view = input.subarray();
  Object.defineProperty(view, 'buffer', {value: new ArrayBuffer(16)});
  const attr = new BufferAttribute(view, 4);
  assert.throws(() => createNodeFiber(graph, {light: [{cell: {value: input}}, {attribute: attr, index: 0}]}), /overlap/);
  const shared = new Float32Array(new SharedArrayBuffer(16));
  Object.defineProperty(shared, 'buffer', {value: new ArrayBuffer(16)});
  assert.throws(() => createAttributeUpdates(new BufferAttribute(shared, 4)), /non-shared/);
  const a = new InstancedMesh(undefined, undefined, 1), b = new InstancedMesh(undefined, undefined, 1);
  b.instanceMatrix = new InstancedBufferAttribute(a.instanceMatrix.array, 16);
  const movement = compileVectorGraph(timeline, {point: {op: 'multiply', args: [[1, 2, 3], 'gain']}});
  const point = [a, b].map(mesh => ({mesh, instance: 0, property: 'position'}));
  assert.throws(() => createNodeFiber(movement, {point}), /alias/);
});
