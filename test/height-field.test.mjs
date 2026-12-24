import test from 'node:test';
import assert from 'node:assert/strict';
import {DynamicDrawUsage, Vector3} from '../src/engine/index.js';
import {createHeightField} from '../src/engine/height_field.js';

const small = {columns: 2, rows: 2, values: [0, 1, 0, 1]};

test('field uses row-major positions, upward winding, UVs and a linear-light color ramp', () => {
  const field = createHeightField({
    columns: 3, rows: 2, values: [-5, 2, 4, 1, 3, 7],
    domain: [0, 4], width: 8, depth: 6, height: 2, colors: [0, '#ffffff']
  });
  const {position, normal, uv, color} = field.geometry.attributes;
  const target = new Vector3();
  assert.equal(field.point(0, 0, target), target);
  assert.deepEqual(target.toArray(), [-4, 0, -3]);
  assert.deepEqual(field.point(1, 0).toArray(), [0, 1, -3]);
  assert.deepEqual(field.point(2, 1).toArray(), [4, 2, 3]);
  assert.equal(field.valueAt(0, 0), -5);
  assert.equal(field.valueAt(2, 1), 7);
  assert.deepEqual([...uv.array], [0, 0, .5, 0, 1, 0, 0, 1, .5, 1, 1, 1]);
  assert.deepEqual([...color.array.slice(0, 9)], [0, 0, 0, .5, .5, .5, 1, 1, 1]);
  const indices = field.geometry.index.array;
  assert.equal(indices.length, 12);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = Array.from(indices.slice(i, i + 3), j => new Vector3().fromBufferAttribute(position, j));
    assert.ok(b.sub(a).cross(c.sub(a)).y > 0);
  }
  for (const a of [position, normal, color]) assert.equal(a.usage, DynamicDrawUsage);
  for (let i = 0; i < normal.count; i++) {
    const n = new Vector3().fromBufferAttribute(normal, i);
    assert.ok(n.y > 0 && Math.abs(n.length() - 1) < 1e-6);
  }
  field.dispose();
});

test('differential normals respect unequal spacing and become vertical on a flat field', () => {
  const values = Array.from({length: 12}, (_, i) => (i % 4) * 2 + Math.floor(i / 4) * 3);
  const field = createHeightField({columns: 4, rows: 3, width: 6, depth: 2,
    height: 12, domain: [0, 12], values, gridStep: 0});
  assert.equal(field.grid, null);
  const {normal} = field.geometry.attributes;
  const expected = new Vector3(-1, 1, -3).normalize();
  for (let i = 0; i < values.length; i++) {
    assert.ok(new Vector3().fromBufferAttribute(normal, i).distanceTo(expected) < 1e-6);
  }
  field.update(values.fill(0));
  for (let i = 0; i < values.length; i++) {
    assert.deepEqual(new Vector3().fromBufferAttribute(normal, i).toArray(), [0, 1, 0]);
  }
  assert.equal(field.geometry.boundingBox.max.y, 0);
  assert.equal(field.geometry.boundingBox.min.y, 0);
  field.dispose();
});

test('grid shares vertices and draws independent strips including both outer edges', () => {
  const field = createHeightField({columns: 4, rows: 3, gridStep: 2, values: new Float32Array(12)});
  assert.equal(field.grid.attributes.position, field.geometry.attributes.position);
  assert.equal(field.grid.boundingBox, field.geometry.boundingBox);
  assert.equal(field.grid.boundingSphere, field.geometry.boundingSphere);
  assert.deepEqual([...field.grid.index.array], [
    0, 1, 2, 3, 65535, 8, 9, 10, 11, 65535,
    0, 4, 8, 65535, 2, 6, 10, 65535, 3, 7, 11
  ]);
  field.dispose();
});

test('large fields reserve the WebGL restart index even when vertex 65,535 exists', () => {
  const field = createHeightField({columns: 256, rows: 256, values: new Float32Array(65536)});
  const index = field.geometry.index.array;
  assert.ok(index instanceof Uint32Array);
  assert.equal(index.at(-2), 65535);
  assert.equal(field.grid.index.array[256], 0xffffffff);
  assert.equal(field.grid.index.array.at(-1), 65535);
  field.dispose();
});

test('updates preserve storage and exact probes, coalesce dirty spans, and refresh bounds', () => {
  const values = new Float64Array(30);
  const options = {columns: 6, rows: 5, values, width: 5, height: 1.3, depth: 4};
  const field = createHeightField(options);
  const {geometry, grid} = field, {position, color, normal} = geometry.attributes;
  const original = [position.array, color.array, normal.array, geometry.index.array, grid.index.array];
  assert.equal(field.update(values), false);
  assert.equal(position.version, 0);
  values[10] = 1 / 3;
  assert.equal(field.valueAt(4, 1), 0);
  assert.equal(field.update(values), true);
  assert.equal(field.valueAt(4, 1), 1 / 3);
  assert.equal(position.version, 1);
  assert.deepEqual(position.updateRanges, [{start: 30, count: 3}]);
  assert.deepEqual(normal.updateRanges, [{start: 12, count: 39}]);
  values[25] = .9;
  assert.equal(field.update(values), true);
  assert.deepEqual(color.updateRanges, [{start: 30, count: 48}]);
  assert.equal(grid.boundingBox.max.y, Math.fround(.9 * 1.3));
  for (let i = 0; i < values.length; i++) {
    const p = field.point(i % 6, Math.floor(i / 6));
    assert.ok(grid.boundingBox.containsPoint(p));
    assert.ok(grid.boundingSphere.center.distanceTo(p) <= grid.boundingSphere.radius + 1e-12);
  }
  [position.array, color.array, normal.array, geometry.index.array, grid.index.array].forEach(
    (a, i) => assert.equal(a, original[i]));
  const fresh = createHeightField(options);
  for (const key of ['position', 'normal', 'color']) {
    assert.deepEqual(geometry.attributes[key].array, fresh.geometry.attributes[key].array);
  }
  assert.equal(field.update(values), false);
  for (const a of [position, normal, color]) {
    assert.equal(a.version, 1, 'several pending edits share one upload revision');
    a.clearUpdateRanges(); // consumed by the vertex store
  }
  values[3] = .5;
  assert.equal(field.update(values), true);
  for (const a of [position, normal, color]) assert.equal(a.version, 2);
  assert.deepEqual(position.updateRanges, [{start: 9, count: 3}]);
  field.dispose();
  fresh.dispose();
});

test('invalid input cannot partly change the field or its displayed values', () => {
  for (const invalid of [
    {columns: 1}, {rows: 1.1}, {width: 0}, {height: Infinity}, {depth: 1e-55},
    {gridStep: -1}, {gridStep: .5}, {domain: [0, 0]}, {domain: [-2, -3]},
    {domain: [0, Infinity]}, {colors: [0]}, {colors: ['invalid', 1]}, {values: []}
  ]) assert.throws(() => createHeightField({...small, ...invalid}));
  const field = createHeightField(small);
  const xyz = field.geometry.attributes.position.array.slice();
  for (const input of [[1, 0, 0, NaN], [1, 0, 0, Infinity], [1, 0, 0, '2'], [1, 0], null]) {
    assert.throws(() => field.update(input));
    assert.equal(field.valueAt(0, 0), 0);
    assert.equal(field.geometry.attributes.position.version, 0);
    assert.deepEqual(field.geometry.attributes.position.array, xyz);
  }
  for (const bad of [-1, 2, .5, NaN]) {
    assert.throws(() => field.point(bad, 0), RangeError);
    assert.throws(() => field.valueAt(0, bad), RangeError);
  }
  let count = 0;
  for (const g of [field.geometry, field.grid]) g.addEventListener('dispose', () => count++);
  field.dispose();
  field.dispose();
  assert.equal(count, 2);
  assert.throws(() => field.update(small.values), /disposed/);
  assert.throws(() => field.point(0, 0), /disposed/);
});
