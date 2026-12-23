import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadTimeline} from '../src/animation.mjs';
import {
  BoxGeometry, Color, DirectionalLight, Group, InstancedMesh, MeshStandardMaterial,
  compileVectorGraph, createNodeFiber
} from '../src/engine/index.js';

const keys = (a, b) => [{at: 0, value: a, ease: 'linear'}, {at: 1000, value: b, ease: 'linear'}];
function clock() {
  return loadTimeline({
    version: 2, scene: 'lighting', duration_ms: 1000,
    tracks: {t: keys(0, 1), x: keys(3, 0), y: keys(0, 4), z: keys(0, 0)},
    fibers: [{slot: 'phase', track: 't'}, {slot: 'ray', tracks: ['x', 'y', 'z']}]
  });
}
const cell = width => ({cell: {value: width === 1 ? 0 : new Float32Array(width)}});

test('one sample lights an object, moves instances and fills a uniform with a shared expression', () => {
  const timeline = clock();
  let samples = 0;
  const counted = {...timeline, sample(t, out) { samples++; return timeline.sample(t, out); }};
  const graph = compileVectorGraph(counted, {
    // Forward references are resolved independently of declaration order.
    tint: {op: 'mix', args: [[1, .25, 0], [.5, 1, 1], 'day']},
    direct: {op: 'multiply', args: [3, 'day']},
    position: {op: 'add', args: ['scaled', [1, 0, -2]]},
    scaled: {op: 'multiply', args: ['direction', 5]},
    day: {op: 'clamp', args: ['sunY', 0, 1]},
    sunY: {op: 'dot', args: ['direction', [0, 1, 0]]},
    direction: {op: 'normalize', args: ['ray']}
  });
  assert.equal(graph.widths.day, 1);
  assert.equal(graph.widths.direction, 3);
  assert.ok(Object.isFrozen(graph.widths));
  const material = new MeshStandardMaterial(), light = new DirectionalLight(), node = new Group();
  const mesh = new InstancedMesh(new BoxGeometry(), material, 256);
  mesh.setColorAt(0, new Color(1, 1, 1));
  const uniform = cell(3), storage = uniform.cell.value;
  const fiber = createNodeFiber(graph, {
    tint: [uniform, {node: light, property: 'color'}, {material, property: 'emissive'}, {mesh, instance: 10, property: 'color'}],
    direct: {node: light, property: 'intensity'},
    position: [{node, property: 'position'}, {mesh, instance: 7, property: 'position'}],
    phase: {material, property: 'roughness'}
  });
  const pose = fiber.sample(500);
  assert.equal(samples, 1);
  assert.deepEqual(pose, {t: .5, x: 1.5, y: 2, z: 0});
  const day = Math.fround(.8), tint = [1 - .5 * day, .25 + .75 * day, day].map(Math.fround);
  assert.deepEqual([...storage], tint);
  assert.deepEqual(material.emissive.toArray(), tint);
  assert.deepEqual(light.color.toArray(), tint);
  assert.equal(light.intensity, 3 * day);
  assert.equal(material.roughness, .5);
  assert.deepEqual(node.position.toArray(), [4, 4, -2]);
  assert.deepEqual([...mesh.instanceMatrix.array.slice(124, 127)], [4, 4, -2]);
  assert.deepEqual([...mesh.instanceColor.array.slice(30, 33)], tint);
  for (let i = 0; i < 20; i++) assert.equal(fiber.sample(500), pose);
  assert.equal(uniform.cell.value, storage);
  assert.equal(samples, 21);
  assert.equal(mesh.instanceMatrix.version, 1);
  assert.equal(mesh.instanceColor.version, 1);
  fiber.dispose();
});

test('separate connections share the program, keep independent scratch and skip unselected branches', () => {
  const v = [1, 3, 5, 9];
  const graph = compileVectorGraph(clock(), {
    shifted: {op: 'subtract', args: [v, 'phase']},
    invalid: {op: 'multiply', args: ['phase', [1e38, 0]]},
    overflow: {op: 'multiply', args: ['invalid', 1000]}
  });
  v.fill(0);
  const a = cell(4), b = cell(4);
  const first = createNodeFiber(graph, {shifted: a}), second = createNodeFiber(graph, {shifted: b});
  const pose = first.sample(1000);
  assert.notEqual(second.sample(250), pose);
  assert.deepEqual([...a.cell.value], [0, 2, 4, 8]);
  assert.deepEqual([...b.cell.value], [.75, 2.75, 4.75, 8.75]);
  first.dispose();
  assert.throws(() => first.sample(500), /disconnected/);
  second.sample(0);
  assert.deepEqual([...b.cell.value], [1, 3, 5, 9]);
  second.dispose();
});

test('direct tracks, safe normalization, reflection, cross products and smoothstep have defined edge behavior', () => {
  const timeline = loadTimeline({version: 2, scene: 'flight', duration_ms: 1000, tracks: {turn: keys(0, 1)}});
  const graph = compileVectorGraph(timeline, {
    incident: {op: 'vec', args: [3, -4, {track: 'turn'}]},
    bounce: {op: 'reflect', args: ['incident', [0, 2, 0]]},
    noSurface: {op: 'reflect', args: ['incident', [0, 0, 0]]},
    speed: {op: 'length', args: ['bounce']},
    radial: {op: 'normalize', args: [[0, 0], [0, 7]]},
    still: {op: 'normalize', args: [[0, 0, 0, 0]]},
    axis: {op: 'cross', args: [[1, 0, 0], [0, 1, 0]]},
    ease: {op: 'smoothstep', args: [.25, .75, {track: 'turn'}]},
    blend: {op: 'mix', args: [1e18, .125, 'ease']}
  });
  const outputs = {bounce: cell(3), noSurface: cell(3), speed: cell(1), radial: cell(2), still: cell(4),
    axis: cell(3), ease: cell(1), blend: cell(1)};
  const fiber = createNodeFiber(graph, outputs);
  fiber.sample(0);
  assert.deepEqual([...outputs.bounce.cell.value], [3, 4, 0]);
  assert.deepEqual([...outputs.noSurface.cell.value], [3, -4, 0]);
  assert.deepEqual([...outputs.radial.cell.value], [0, 1]);
  assert.deepEqual([...outputs.still.cell.value], [0, 0, 0, 0]);
  assert.deepEqual([...outputs.axis.cell.value], [0, 0, 1]);
  assert.equal(outputs.speed.cell.value, 5);
  assert.equal(outputs.ease.cell.value, 0);
  fiber.sample(500);
  assert.equal(outputs.ease.cell.value, .5);
  fiber.sample(1000);
  assert.equal(outputs.blend.cell.value, .125);
  assert.equal(outputs.speed.cell.value, Math.hypot(3, 4, 1));
  fiber.dispose();
});

test('invalid operations fail before exposing any destination and later samples can recover', () => {
  const node = new Group(), surface = cell(3);
  const graph = compileVectorGraph(clock(), {
    bad: {op: 'multiply', args: ['ray', 1e38]},
    bounded: {op: 'clamp', args: [1, 'phase', .75]}
  });
  const a = createNodeFiber(graph, {phase: {node, property: 'positionX'}, bad: surface});
  a.sample(500);
  const previous = surface.cell.value.slice();
  assert.throws(() => a.sample(1000), /Nonfinite/);
  assert.equal(node.position.x, .5);
  assert.deepEqual(surface.cell.value, previous);
  a.sample(0);
  assert.equal(node.position.x, 0);
  const b = createNodeFiber(graph, {ray: surface, bounded: cell(1)});
  const previousValue = surface.cell.value.slice();
  assert.throws(() => b.sample(1000), /bounds/);
  assert.deepEqual(surface.cell.value, previousValue);
  a.dispose();
  b.dispose();
});

test('graphs reject cycles, unsafe names, accessors, mismatched dimensions and excessive work', () => {
  const timeline = clock(), compile = defs => compileVectorGraph(timeline, defs);
  assert.throws(() => compile({a: {op: 'add', args: ['b', 1]}, b: {op: 'add', args: [2, 'a']}}), /Cycle/);
  for (const spec of [
    {op: 'add', args: ['ray', [2, 3]]}, {op: 'dot', args: [1, 2]}, {op: 'length', args: ['phase']},
    {op: 'cross', args: [[1, 0], [0, 1]]}, {op: 'normalize', args: ['ray', [0, 1]]},
    {op: 'vec', args: ['ray', 1]}, {op: 'mix', args: ['ray', 'ray']}, {op: 'add', args: ['missing', 1]},
    {op: 'add', args: [{track: 'missing'}, 1]}, {op: 'add', args: [[0, Infinity], 0]},
    {op: 'add', args: [1, , 2]}, {op: 'add', args: [1, () => 1]}, {op: 'toString', args: [1]},
    {op: 'add', args: [1, 2], extra: true}
  ]) assert.throws(() => compile({out: spec}));
  const expr = {op: 'multiply', args: [2, 'phase']};
  for (const name of ['phase', 'gl_x', '__proto__', 'constructor', 'a.b']) assert.throws(() => compile({[name]: expr}));
  let read = false;
  assert.throws(() => compile({get out() { read = true; return expr; }}), /data property/);
  assert.equal(read, false);
  const defs = Object.fromEntries(Array.from({length: 65}, (_, i) => ['step' + i, expr]));
  assert.throws(() => compile(defs), /64/);
  const graph = compile({out: expr});
  assert.throws(() => createNodeFiber(graph, {}));
  assert.throws(() => createNodeFiber(graph, {missing: cell(1)}), /Unknown/);
  assert.throws(() => createNodeFiber(graph, {out: cell(3)}));
  const dest = cell(1);
  assert.throws(() => createNodeFiber(graph, {phase: dest, out: dest}), /Conflicting/);
});
