import test from 'node:test';
import assert from 'node:assert/strict';
import {BufferAttribute, BufferGeometry, Float32BufferAttribute} from '../src/engine/geometry_buffers.js';

const bits = a => new Uint32Array(a.buffer, a.byteOffset, a.length);
const drain = steps => { for (const _ of steps) void _; };

test('indexed Float32 normals match the accessor path bit for bit across shared corners and yields', () => {
  const count = 2099;
  const vertices = new Float32Array(count * 3 + 2);
  for (let i = 1; i <= count * 3; i++) vertices[i] = Math.sin(i * .43) * 10 ** (i % 9 - 4);
  const position = new BufferAttribute(vertices.subarray(1, -1), 3);
  for (const Type of [Uint16Array, Uint32Array]) {
    const order = Type.from({length: 7200}, (_, i) => i % 3 ? (i * 59) % (count - 1) : 0);
    order.fill(2, 3072, 3075); // Degenerate triangle at a chunk boundary.
    const mesh = new BufferGeometry().setIndex(order).setAttribute('position', position);
    const reference = mesh.clone();
    let reads = 0;
    reference.attributes.position.getX = function(i) { reads++; return this.array[i * 3]; };
    reference.computeVertexNormals();
    assert.equal(reads, order.length);
    const expected = bits(reference.attributes.normal.array);
    mesh.computeVertexNormals();
    assert.deepEqual(bits(mesh.attributes.normal.array), expected);
    const target = new Float32Array(count * 3 + 2).fill(17);
    const normal = new BufferAttribute(target.subarray(1, -1), 3);
    mesh.setAttribute('normal', normal);
    const steps = mesh.computeVertexNormalsSteps();
    assert.equal(steps.next().done, false);
    assert.ok(target.every(x => x === 17));
    drain(steps);
    assert.equal(mesh.attributes.normal, normal);
    assert.equal(normal.version, 1);
    assert.equal(target[0], 17);
    assert.equal(target.at(-1), 17);
    assert.deepEqual(bits(normal.array), expected);
  }
});

test('custom reads and writes, geometry hooks and padded attributes retain their behavior', () => {
  const mesh = new BufferGeometry().setIndex([0, 1, 2]);
  const p = new Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0], 3);
  const n = new Float32BufferAttribute(9, 3);
  mesh.setAttribute('position', p).setAttribute('normal', n);
  p.getY = i => -p.array[i * 3 + 1];
  mesh.computeVertexNormals();
  assert.equal(n.getZ(0), -1);
  delete p.getY;
  let writes = 0;
  n.setComponent = function(...args) { writes++; return BufferAttribute.prototype.setComponent.apply(this, args); };
  mesh.computeVertexNormals();
  assert.equal(writes, 18);
  delete n.setComponent;
  mesh.normalizeNormals = () => n.setZ(0, .5);
  mesh.computeVertexNormals();
  assert.equal(n.getZ(0), .5);
  delete mesh.normalizeNormals;
  mesh.setAttribute('position', new Float32BufferAttribute([0,0,0,7, 1,0,0,7, 0,1,0,7], 4));
  mesh.computeVertexNormals();
  assert.deepEqual([...n.array], [0,0,1, 0,0,1, 0,0,1]);
});

test('incremental normals respect an accessor installed between slices', () => {
  const mesh = new BufferGeometry().setIndex(new Uint16Array(3075));
  const p = new Float32BufferAttribute([0,0,0, 1,0,0, 0,1,0], 3);
  mesh.setAttribute('position', p).index.array.set([0,1,2], 3072);
  const steps = mesh.computeVertexNormalsSteps();
  steps.next();
  p.getX = i => -p.array[i * 3];
  drain(steps);
  assert.equal(mesh.attributes.normal.getZ(0), -1);
});
