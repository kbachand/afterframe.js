import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BufferAttribute, Color, Group, InstancedMesh, Matrix4, MeshBasicMaterial,
  PlaneGeometry, partitionInstances, partitionInstanceSteps
} from '../src/engine/index.js';

function drain(iterator) {
  let steps = 0, result;
  do {
    result = iterator.next();
    if (!result.done) steps++;
  } while (!result.done);
  return {steps, value: result.value};
}

test('normal preparation publishes once and keeps exact triangle order', () => {
  const surface = new PlaneGeometry(8, 6, 60, 50);
  const p = surface.attributes.position;
  for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(i * .17) * .02);
  for (const mesh of [surface, surface.toNonIndexed(), surface.clone().deleteAttribute('normal')]) {
    const control = mesh.clone();
    control.computeVertexNormals();
    const bound = mesh.attributes.normal, previous = bound?.array.slice(), version = bound?.version ?? 0;
    const partial = mesh.computeVertexNormalsSteps();
    assert.equal(partial.next().done, false);
    partial.return();
    assert.equal(mesh.attributes.normal, bound);
    assert.deepEqual(bound?.array, previous);
    assert.ok(drain(mesh.computeVertexNormalsSteps()).steps >= 5);
    if (bound) assert.equal(mesh.attributes.normal, bound);
    assert.equal(mesh.attributes.normal.version, version + 1);
    assert.deepEqual(mesh.attributes.normal.array, control.attributes.normal.array);
  }
});

test('normal preparation preserves normalized integer storage and degenerate faces', () => {
  const mesh = new PlaneGeometry(1, 1, 35, 35);
  mesh.attributes.position.array.fill(0, 0, 111);
  const normal = new BufferAttribute(new Int16Array(mesh.attributes.position.array.length), 3, true);
  mesh.setAttribute('normal', normal);
  const control = mesh.clone();
  control.computeVertexNormals();
  drain(mesh.computeVertexNormalsSteps());
  assert.deepEqual(normal.array, control.attributes.normal.array);
  assert.equal(normal.normalized, true);
});

test('partitioning yields during dense and sparse copies and leaves the input attached', () => {
  for (const spacing of [0, 3]) {
    const mesh = new InstancedMesh(new PlaneGeometry(1, 1, 50, 50), new MeshBasicMaterial(), 1541);
    const parent = new Group().add(mesh), matrix = new Matrix4(), color = new Color();
    for (let i = 0; i < mesh.count; i++) {
      mesh.setMatrixAt(i, matrix.makeTranslation(i * spacing, 0, 0));
      mesh.setColorAt(i, color.setRGB(i / mesh.count, .2, .3));
    }
    const options = {cellSize: 2, displacement: .2};
    const cancelled = partitionInstanceSteps(mesh, options);
    for (let i = 0; i < 5; i++) assert.equal(cancelled.next().done, false);
    cancelled.return();
    assert.deepEqual(parent.children, [mesh]);
    const {value, steps} = drain(partitionInstanceSteps(mesh, options));
    assert.ok(steps >= 7);
    const control = partitionInstances(mesh, options);
    assert.equal(value.children.length, spacing ? mesh.count : 1);
    for (const [i, cell] of value.children.entries()) {
      const original = control.children[i];
      assert.deepEqual(cell.boundingSphere, original.boundingSphere);
      assert.deepEqual(cell.instanceMatrix.array, original.instanceMatrix.array);
      assert.deepEqual(cell.instanceColor.array, original.instanceColor.array);
      const index = cell.count - 1;
      assert.equal(value.sourceId(cell, index), spacing ? i : index);
    }
  }
});
