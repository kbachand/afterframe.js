import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compileVectorGraph, createNodeFiber, Float32BufferAttribute, Group} from '../src/engine/index.js';

function source() {
  return {
    trackNames: ['x', 'y', 'z'],
    fibers: [{slot: 'left', tracks: ['x', 'y']}, {slot: 'right', tracks: ['z', 'y']}],
    x: 1, y: 2, z: 3,
    sample(time, out) {
      out.x = this.x;
      out.y = this.y;
      out.z = this.z;
      return out;
    }
  };
}
const cell = width => ({cell: {value: width === 1 ? 0 : new Float32Array(width)}});

test('a change follows its own branches through both instruction words, including bits 31 and 63', t => {
  const pose = source(), definitions = {}, outputs = {};
  for (let i = 0; i < 64; i++) {
    const input = i === 31 ? 'left' : i === 63 ? 'branch31' : 'right';
    definitions['branch' + i] = {op: 'normalize', args: [input]};
    outputs['branch' + i] = cell(2);
  }
  const fiber = createNodeFiber(compileVectorGraph(pose, definitions), outputs);
  const hypot = t.mock.method(Math, 'hypot');
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 64);
  const held = outputs.branch32.cell.value.slice();
  outputs.branch32.cell.value.fill(17);
  pose.x = 0;
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 66);
  assert.deepEqual([...outputs.branch63.cell.value], [0, 1]);
  assert.deepEqual(outputs.branch32.cell.value, held);
  pose.z = 0;
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 128);
  assert.deepEqual([...outputs.branch32.cell.value], [0, 1]);
  pose.x = pose.z = 2;
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 192);
  fiber.dispose();
});

test('shared and constant ancestors run once and failures force a complete retry', t => {
  const pose = source();
  const graph = compileVectorGraph(pose, {
    constant: {op: 'normalize', args: [[3, 4]]},
    shared: {op: 'add', args: ['left', 'right']},
    axis: {op: 'normalize', args: ['shared']},
    scale: {op: 'length', args: ['shared']},
    limit: {op: 'clamp', args: [0, {track: 'z'}, 5]}
  });
  const outputs = {constant: cell(2), axis: cell(2), scale: cell(1), limit: cell(1)};
  const fiber = createNodeFiber(graph, outputs);
  const hypot = t.mock.method(Math, 'hypot');
  fiber.sample(0);
  pose.x = 0;
  pose.z = 4;
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 5);
  const previous = outputs.axis.cell.value.slice();
  pose.z = 6;
  assert.throws(() => fiber.sample(0), /bounds/);
  assert.deepEqual(outputs.axis.cell.value, previous);
  pose.z = 4;
  fiber.sample(0);
  assert.equal(hypot.mock.callCount(), 10);
  assert.deepEqual(outputs.axis.cell.value, previous);
  fiber.dispose();
});

test('sine and cosine use radians for scalar, broadcast and typed vector signals', () => {
  const pose = source();
  const graph = compileVectorGraph(pose, {
    sine: {op: 'sin', args: [{track: 'x'}]},
    cosine: {op: 'cos', args: [{track: 'x'}]},
    pair: {op: 'sin', args: ['left']},
    phases: {op: 'add', args: [[0, Math.PI / 2, Math.PI, -Math.PI], {track: 'x'}]},
    waves: {op: 'cos', args: ['phases']},
    offset: {op: 'vec', args: ['sine', 0, 'cosine']}
  });
  const node = new Group(), attr = new Float32BufferAttribute([0, 0, 0, 0], 4);
  const pair = cell(2), sine = cell(1), cosine = cell(1);
  const fiber = createNodeFiber(graph, {
    sine, cosine, pair, offset: {node, property: 'position'}, waves: {attribute: attr, index: 0}
  });
  for (const x of [0, -0, Math.PI / 2, -Math.PI / 2, 50]) {
    pose.x = x;
    fiber.sample(0);
    assert.equal(sine.cell.value, Math.sin(x));
    assert.equal(cosine.cell.value, Math.cos(x));
    const p = Float32Array.of(x, pose.y);
    assert.deepEqual(pair.cell.value, p.map(Math.sin));
    assert.deepEqual(attr.array, Float32Array.of(x, x + Math.PI / 2, x + Math.PI, x - Math.PI).map(Math.cos));
    assert.deepEqual(node.position.toArray(), [...Float32Array.of(Math.sin(x), 0, Math.cos(x))]);
  }
  assert.throws(() => compileVectorGraph(pose, {bad: {op: 'sin', args: [0, 1]}}), /operand count/);
  assert.throws(() => compileVectorGraph(pose, {bad: {op: 'cos', args: []}}), /operands/);
  fiber.dispose();
});

test('a vector block validates every lane owner before publishing and repairs held storage', () => {
  const pose = source();
  const graph = compileVectorGraph(pose, {
    triple: {op: 'vec', args: [{track: 'x'}, 2, 3]},
    quartet: {op: 'vec', args: [3, 4, 5, {track: 'z'}]}
  });
  const a = cell(2), b = cell(3), c = cell(4), d = cell(2);
  const fiber = createNodeFiber(graph, {left: [a, d], triple: b, quartet: c});
  const original = c.cell.value;
  fiber.sample(0);
  pose.x = 42;
  c.cell.value = new Float32Array(4);
  assert.throws(() => fiber.sample(0), /storage/);
  assert.equal(a.cell.value[0], 1);
  assert.equal(b.cell.value[0], 1);
  assert.equal(d.cell.value[0], 1);
  c.cell.value = original;
  c.cell.value.fill(-1);
  fiber.sample(0);
  assert.equal(a.cell.value[0], 42);
  assert.equal(b.cell.value[0], 42);
  assert.deepEqual([...c.cell.value], [3, 4, 5, 3]);
  assert.equal(d.cell.value[0], 42);
  fiber.dispose();
});
