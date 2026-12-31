import test from 'node:test';
import assert from 'node:assert/strict';
import {BufferAttribute, BufferGeometry, Float32BufferAttribute} from '../src/engine/geometry_buffers.js';

const mesh = p => new BufferGeometry().setAttribute('position', p);

test('Float32 box and sphere scans match accessor math at slice boundaries and nonzero offsets', () => {
  for (const count of [0, 1, 2047, 2048, 2049, 4096, 6217]) {
    const a = new Float32Array(3 * count + 2).fill(1e25).subarray(1, -1);
    for (let i = 0; i < a.length; i++) a[i] = Math.sin(i * .023) * 10 ** (i % 12 - 5);
    const direct = mesh(new BufferAttribute(a, 3)), control = mesh(new Float32BufferAttribute(a, 3));
    let reads = 0;
    control.attributes.position.getX = i => { reads++; return a[3 * i]; };
    direct.computeBoundingBox();
    direct.computeBoundingSphere();
    control.computeBoundingBox();
    control.computeBoundingSphere();
    assert.equal(reads, count * 3);
    assert.deepEqual(direct.boundingBox, control.boundingBox);
    assert.deepEqual(direct.boundingSphere, control.boundingSphere);
    direct.boundingSphere = null;
    const yields = [...direct.computeBoundingSphereSteps()].length;
    assert.equal(yields, count < 2048 ? 0 : 2 * Math.ceil(count / 2048) - 1);
    assert.deepEqual(direct.boundingSphere, control.boundingSphere);
  }
});

test('bounds keep signed zeros, nonfinite coordinates and custom box expansion', () => {
  const geometry = mesh(new Float32BufferAttribute([0,-0,3, -0,0,NaN], 3));
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  assert.equal(box.min.x, -0);
  assert.equal(box.max.y, 0);
  assert.ok(Number.isNaN(box.max.z));
  geometry.computeBoundingSphere();
  assert.ok(Number.isNaN(geometry.boundingSphere.radius));
  let calls = 0;
  box.expandByPoint = () => { calls++; };
  geometry.computeBoundingBox();
  assert.equal(calls, 2);
});

test('sphere preparation rechecks accessors and never publishes a stale radius scan', () => {
  const position = new Float32BufferAttribute(4096 * 3, 3);
  const geometry = mesh(position);
  geometry.computeBoundingSphere();
  const previous = geometry.boundingSphere;
  const scan = geometry.computeBoundingSphereSteps();
  scan.next();
  position.getX = i => i === 4095 ? 12 : 0;
  scan.next();
  scan.next();
  assert.equal(previous.radius, 0);
  position.needsUpdate = true;
  assert.equal(scan.next().done, true);
  assert.equal(previous.radius, 0);
  const fresh = geometry.computeBoundingSphereSteps();
  delete position.getX;
  fresh.next();
  position.getX = i => i === 4095 ? 12 : 0;
  assert.equal([...fresh].length, 2);
  assert.equal(geometry.boundingSphere, previous);
  assert.equal(previous.center.x, 6);
  assert.equal(previous.radius, 6);
});
