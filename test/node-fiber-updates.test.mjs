import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  BoxGeometry, Color, Float32BufferAttribute, InstancedMesh, Matrix4, compileVectorGraph,
  createAttributeUpdates, createInstanceUpdates, createNodeFiber
} from '../src/engine/index.js';

function source() {
  return {
    trackNames: ['x', 'y', 'z'], fibers: [{slot: 'p', tracks: ['x', 'y', 'z']}, {slot: 'level', track: 'x'}],
    x: .5, y: 1, z: 0, reads: 0,
    sample(time, out) {
      this.reads++;
      out.x = this.x;
      out.y = this.y;
      out.z = this.z;
      return out;
    }
  };
}

test('reuse complete graph evaluations, still sampling live inputs and repairing held destinations', t => {
  const timeline = source(), attr = new Float32BufferAttribute([0, 0, 0], 3);
  const graph = compileVectorGraph(timeline, {direction: {op: 'normalize', args: ['p']}});
  const fiber = createNodeFiber(graph, {direction: {attribute: attr, index: 0}});
  const hypot = t.mock.method(Math, 'hypot');
  fiber.sample(0);
  const expected = attr.array.slice();
  attr.clearUpdateRanges();
  attr.array[1] = 42;
  timeline.y += 1e-10; // Same value at the source vector's float32 precision.
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 1);
  assert.equal(timeline.reads, 2);
  assert.deepEqual(attr.array, expected);
  assert.deepEqual(attr.updateRanges, [{start: 1, count: 1}]);
  timeline.z = -0;
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 2);
  assert.equal(attr.array[2], -0);
  timeline.z = 1e50;
  assert.throws(() => fiber.sample(0), /Nonfinite/);
  timeline.z = -0;
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 3);
  attr.array = attr.array.slice();
  assert.throws(() => fiber.sample(0), /storage/);
  fiber.dispose();
});

test('a partially computed graph cannot be reused after a failure, including repeated invalid poses', () => {
  const timeline = source(), attr = new Float32BufferAttribute([0, 0], 2);
  const graph = compileVectorGraph(timeline, {large: {op: 'multiply', args: ['level', [1e30, 1]]}});
  const fiber = createNodeFiber(graph, {large: {attribute: attr, index: 0}});
  fiber.sample(0);
  const before = attr.array.slice();
  timeline.x = 1e20;
  for (let i = 0; i < 3; i++) assert.throws(() => fiber.sample(0), /Nonfinite/);
  assert.deepEqual(attr.array, before);
  assert.equal(attr.version, 1);
  timeline.x = .25;
  fiber.sample(0);
  assert.deepEqual(attr.array, new Float32Array([2.5e29, .25]));
  fiber.dispose();
});

test('slot fan-out validates each buffer once regardless of the number of rows', () => {
  function readCount(n) {
    const attr = new Float32BufferAttribute(new Float32Array(n), 1), array = attr.array;
    const graph = compileVectorGraph(source(), {gain: {op: 'multiply', args: ['level', 3]}});
    const fiber = createNodeFiber(graph, {gain: Array.from({length: n}, (_, index) => ({attribute: attr, index}))});
    let count = 0;
    Object.defineProperty(attr, 'array', {get() { count++; return array; }});
    fiber.sample(1);
    assert.deepEqual(attr.updateRanges, [{start: 0, count: n}]);
    assert.ok(array.every(x => x === 1.5));
    assert.ok(count > 0);
    fiber.dispose();
    return count;
  }
  assert.equal(readCount(256), readCount(1));
});

test('grouped rows match direct edits for sparse motion, upload unions, pending full writes and bounds', () => {
  const n = 145, timeline = source(), order = Array.from({length: 55}, (_, i) => (i * 61) % n);
  function make() {
    const mesh = new InstancedMesh(new BoxGeometry(), undefined, n);
    mesh.setColorAt(0, new Color(0));
    mesh.setMatrixAt(order[3], new Matrix4().makeScale(3, 2, 4));
    mesh.computeBoundingSphere();
    const attr = new Float32BufferAttribute(new Float32Array(n * 3), 3);
    return {mesh, attr, channels: [mesh.instanceMatrix, mesh.instanceColor, attr]};
  }
  const linked = make(), direct = make();
  const graph = compileVectorGraph(timeline, {q: {op: 'multiply', args: ['p', -2]}});
  const p = [], q = [];
  for (const i of order) (i % 2 ? p : q).push(
    {mesh: linked.mesh, instance: i, property: 'position'},
    {mesh: linked.mesh, instance: i, property: 'color'},
    {attribute: linked.attr, index: i}
  );
  const fiber = createNodeFiber(graph, {p, q});
  const mesh = createInstanceUpdates(direct.mesh, {expandBounds: true, mergeGap: 15});
  const attrs = createAttributeUpdates(direct.attr);
  for (const [step, x] of [.5, .5, 1.25, 1.25, -0, 1, 1].entries()) {
    timeline.x = x;
    for (const scene of [linked, direct]) {
      if (step === 2 || step === 4) for (const c of scene.channels) c.clearUpdateRanges();
      if (step === 2) scene.attr.needsUpdate = true;
      if (step === 3) {
        scene.mesh.instanceMatrix.array[order[0] * 16 + 13] = 92;
        scene.mesh.instanceColor.array[order[2] * 3] = 12;
        scene.attr.array[order[3] * 3 + 2] = 1;
      }
      if (step === 6) scene.mesh.count = 3;
    }
    fiber.sample(0);
    for (const parity of [1, 0]) for (const i of order) if (i % 2 === parity) {
      const v = [x, timeline.y, timeline.z].map(v => parity ? v : -2 * v);
      mesh.setPosition(i, ...v).setColor(i, ...v);
      attrs.set(i, v);
    }
    mesh.flush();
    attrs.flush();
    for (let i = 0; i < linked.channels.length; i++) {
      const a = linked.channels[i], b = direct.channels[i];
      assert.deepEqual(a.array, b.array);
      assert.deepEqual(a.updateRanges, b.updateRanges);
      assert.equal(a.version, b.version);
      assert.ok(a.updateRanges.length <= 16);
    }
    assert.deepEqual(linked.mesh.boundingSphere, direct.mesh.boundingSphere);
  }
  fiber.dispose();
  mesh.dispose();
  attrs.dispose();
});
