import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadTimeline} from '../src/animation.mjs';
import {
  BoxGeometry, Color, Group, InstancedMesh, Matrix4, MeshStandardMaterial,
  PointLight, Vector3, createNodeFiber
} from '../src/engine/index.js';

const keys = (a, b) => [{at: 0, value: a, ease: 'linear'}, {at: 1000, value: b, ease: 'linear'}];
const travel = {tracks: ['x', 'y', 'z'], slot: 'move'};
const signal = {track: 'x', slot: 'level'};
function timeline(fibers = [travel, signal]) {
  return loadTimeline({version: 2, scene: 'balancer', duration_ms: 1000,
    tracks: {x: keys(0, 1), y: keys(1, 0), z: keys(.25, .75)}, fibers});
}
function fleet() {
  const mesh = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 2048);
  mesh.setColorAt(0, new Color(0));
  return mesh;
}

test('one sample drives nested scene nodes, surface, light, instances and uniforms', () => {
  const mesh = fleet(), pivot = new Group(), anchor = new Group(), light = new PointLight();
  const tint = {value: new Float32Array(3)}, roughness = {value: 0};
  const clock = timeline();
  let samples = 0;
  const counted = {...clock, sample(t, out) { samples++; return clock.sample(t, out); }};
  pivot.position.set(-1, 2, 1);
  pivot.add(anchor);
  mesh.setMatrixAt(799, new Matrix4().makeScale(2, 3, 1));
  const fiber = createNodeFiber(counted, {
    move: [
      {node: anchor, property: 'position'}, {node: light, property: 'color'},
      {material: mesh.material, property: 'color'}, {cell: tint},
      {mesh, instance: 799, property: 'position'}, {mesh, instance: 801, property: 'color'}
    ],
    level: [
      {node: light, property: 'intensity'}, {material: mesh.material, property: 'roughness'},
      {node: mesh, property: 'rotationY'}, {cell: roughness}
    ]
  });
  const pose = fiber.sample(250);
  assert.deepEqual(pose, {x: .25, y: .75, z: .375});
  assert.equal(samples, 1);
  assert.deepEqual([...tint.value], [.25, .75, .375]);
  assert.equal(roughness.value, .25);
  assert.deepEqual(anchor.getWorldPosition(new Vector3()).toArray(), [-.75, 2.75, 1.375]);
  assert.deepEqual(mesh.material.color.toArray(), [...tint.value]);
  assert.deepEqual(light.color.toArray(), [...tint.value]);
  assert.equal(light.intensity, .25);
  assert.equal(mesh.rotation.y, .25);
  assert.equal(mesh.material.roughness, .25);
  assert.equal(mesh.instanceMatrix.array[799 * 16], 2);
  assert.deepEqual([...mesh.instanceMatrix.array.slice(799 * 16 + 12, 799 * 16 + 15)], [...tint.value]);
  assert.deepEqual([...mesh.instanceColor.array.slice(801 * 3, 802 * 3)], [...tint.value]);
  const versions = () => [mesh.instanceMatrix.version, mesh.instanceColor.version, anchor._worldRevision];
  const initial = versions();
  for (let i = 0; i < 30; i++) {
    assert.equal(fiber.sample(250), pose);
    pivot.updateMatrixWorld();
  }
  assert.deepEqual(versions(), initial);
  assert.equal(samples, 31);
  fiber.sample(1000);
  fiber.sample(0);
  assert.equal(mesh.instanceMatrix.array[799 * 16 + 12], 0);
  assert.equal(mesh.rotation.y, 0);
  assert.equal(mesh.instanceColor.array[801 * 3 + 1], 1);
  fiber.dispose();
  fiber.dispose();
  assert.throws(() => fiber.sample(10), /disconnected/);
  assert.equal(mesh.count, 2048);
});

test('sparse motion expands cached bounds without rescanning thousands of resting instances', () => {
  const mesh = fleet();
  const fiber = createNodeFiber(timeline([travel]), {
    move: [0, 1, 1750].map(instance => ({mesh, instance, property: 'position'}))
  });
  mesh.computeBoundingSphere();
  const old = mesh.boundingSphere;
  const reads = mesh.getMatrixAt;
  let scans = 0;
  mesh.getMatrixAt = function (...args) { scans++; return reads.apply(this, args); };
  for (const at of [0, 250, 500, 750, 1000, 700, 0]) {
    const {x, y, z} = fiber.sample(at);
    assert.equal(mesh.boundingSphere, old);
    const distance = old.center.distanceTo(new Vector3(x, y, z)) + mesh.geometry.boundingSphere.radius;
    assert.ok(distance <= old.radius + 1e-6);
    assert.ok(mesh.instanceMatrix.updateRanges.length <= 2);
    mesh.instanceMatrix.clearUpdateRanges();
  }
  assert.equal(scans, 0);
  mesh.count = 20;
  fiber.sample(0);
  assert.equal(mesh.boundingSphere, null);
  mesh.computeBoundingSphere();
  assert.equal(scans, 20);
  fiber.dispose();
});

test('binding rejects invalid selectors, duplicate channels, paths and shared storage', () => {
  const node = new Group(), mesh = fleet();
  const position = {node, property: 'position'};
  const level = {node, property: 'rotationX'};
  for (const move of [[], [position, position], {node, property: 'matrix.elements'},
    {node, property: 'opacity'}, {node, property: 'scaleX'}, {material: mesh.material, property: 'version'},
    {mesh, instance: 2048, property: 'position'}, {mesh, instance: -1, property: 'color'},
    {mesh, instance: 2, property: 'constructor'}, {node, mesh, property: 'position'},
    [{mesh, instance: 0, property: 'position'}, {cell: {value: mesh.instanceMatrix.array.subarray(0, 3)}}]]) {
    assert.throws(() => createNodeFiber(timeline(), {move, level}));
  }
  assert.throws(() => createNodeFiber(timeline(), {move: position, level: {node, property: 'positionY'}}), /Conflicting/);
  assert.throws(() => createNodeFiber(timeline(), {move: position}), /Unbound/);
  node.matrixAutoUpdate = false;
  assert.throws(() => createNodeFiber(timeline(), {move: position, level}), /automatically/);
});

test('invalid samples or changed stores cannot expose a partial pose', () => {
  const node = new Group(), mesh = fleet(), cell = {value: new Float32Array(3)};
  const levels = [{node, property: 'positionX'}, {material: mesh.material, property: 'metalness'}];
  const bindings = {move: [{cell}, {mesh, instance: 2, property: 'position'}], level: levels};
  const bad = {...timeline(), sample() {return {x: .9, y: 1, z: 1e90};}};
  assert.throws(() => createNodeFiber(bad, bindings).sample(1), /Nonfinite/);
  const fiber = createNodeFiber(timeline(), bindings);
  const original = cell.value;
  cell.value = new Float32Array(3);
  assert.throws(() => fiber.sample(500), /storage/);
  cell.value = original;
  mesh.instanceMatrix = mesh.instanceMatrix.clone();
  assert.throws(() => fiber.sample(500));
  assert.equal(node.position.x, 0);
  assert.equal(mesh.material.metalness, 0);
  assert.deepEqual([...cell.value], [0, 0, 0]);
  fiber.dispose();
});
