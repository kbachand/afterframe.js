import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import {loadTimeline, TimelineError} from '../src/animation.mjs';
import {createFiber, DoubleSide, FrontSide, Matrix4, MeshStandardMaterial} from '../src/engine/index.js';
import {linkDrawFiber, reflectGPUInputs} from '../src/engine/fiber.js';

const keys = (a, b, ease = 'linear') => [{at: 0, value: a, ease}, {at: 1000, value: b, ease: 'linear'}];
const tracks = {x: keys(0, 1), y: keys(4, 0, 'smooth'), z: keys(2, -1, 'hold'), w: keys(-1, 1)};
const program = fibers => ({version: 2, scene: 'compass', duration_ms: 1000, tracks, fibers});
const scalar = {track: 'x', slot: 'gain'};
const vec2 = {tracks: ['y', 'x'], slot: 'offset'};
const vec3 = {tracks: ['x', 'z', 'y'], slot: 'direction'};
const vec4 = {tracks: ['w', 'z', 'w', 'x'], slot: 'tint'};
const input = n => ({value: new Float32Array(n)});

test('vector declarations are copied, deeply frozen and checked independently of scalar records', () => {
  const raw = program(structuredClone([scalar, vec2, vec3, vec4]));
  const timeline = loadTimeline(raw);
  raw.fibers[2].tracks.reverse();
  assert.deepEqual(timeline.fibers, [scalar, vec2, vec3, vec4]);
  assert(timeline.fibers.every(Object.isFrozen));
  assert(Object.isFrozen(timeline.fibers[2].tracks));
  assert.throws(() => timeline.fibers[2].tracks.push('x'), TypeError);
  const extra = ['x', 'y'];
  extra.slot = 'bad';
  for (const bad of [undefined, null, 'xy', {}, [], ['x'], ['x', 'y', 'z', 'w', 'w'], new Array(2),
    ['x', , 'z'], ['x', null], ['x', 5], ['x', 'missing'], extra]) {
    assert.throws(() => loadTimeline(program([{...vec2, tracks: bad}])), TimelineError);
  }
  for (const bindings of [[{...vec2, track: 'x'}], [{...vec2, slot: 'layer.color'}],
    [{...vec3, another: 1}], [scalar, {...vec4, slot: 'gain'}], [vec2, {...vec3, slot: 'offset'}]]) {
    assert.throws(() => loadTimeline(program(bindings)), TimelineError);
  }
});

test('mixed widths retain typed storage, scalar precision, easing and seek behavior', () => {
  const timeline = loadTimeline(program([scalar, vec2, vec3, vec4]));
  const gain = {value: 0}, offset = input(2), direction = input(3), tint = input(4);
  const original = direction.value;
  const fiber = createFiber(timeline, {gain, offset, direction, tint});
  const scratch = fiber.sample(250);
  assert.deepEqual(scratch, {x: .25, y: 3.375, z: 2, w: -.5});
  assert.deepEqual([...offset.value], [3.375, .25]);
  assert.deepEqual([...direction.value], [.25, 2, 3.375]);
  assert.deepEqual([...tint.value], [-.5, 2, -.5, .25]);
  direction.value.fill(0);
  assert.equal(fiber.sample(250), scratch);
  assert.deepEqual([...direction.value], [.25, 2, 3.375]);
  const out = Object.create(null);
  assert.equal(fiber.sample(1000 / 3, out), out);
  assert.equal(gain.value, out.x);
  assert.equal(direction.value[0], Math.fround(out.x));
  assert.notEqual(gain.value, direction.value[0]);
  fiber.sample(2000);
  assert.deepEqual([...direction.value], [1, -1, 0]);
  fiber.sample(-1);
  assert.equal(direction.value, original);
  assert.deepEqual([...direction.value], [0, 2, 4]);
  fiber.dispose();
  fiber.dispose();
  assert.throws(() => fiber.sample(1), /disconnected/);
});

test('binding rejects malformed cells and overlapping storage but permits disjoint views', () => {
  const timeline = loadTimeline(program([vec2, vec3]));
  const data = new Float32Array(5), offset = {value: data.subarray(0, 2)};
  for (const value of [[1, 2, 3], new Float64Array(3), 0, new Float32Array(2),
    new Float32Array(4), Float32Array.of(1, Infinity, 0), Float32Array.of(NaN, 1, 2)]) {
    assert.throws(() => createFiber(timeline, {offset, direction: {value}}), TypeError);
  }
  assert.throws(() => createFiber(timeline, {offset, direction: offset}), /distinct/);
  assert.throws(() => createFiber(timeline, {offset, direction: {value: data.subarray(1, 4)}}), /overlap/);
  assert.throws(() => createFiber(timeline, {offset, direction: Object.create(input(3))}), TypeError);
  const direction = {value: data.subarray(2)};
  const fiber = createFiber(timeline, {offset, direction});
  for (const malformed of [[vec2, vec2], [{...vec2, tracks: ['x']}], [{...vec2, track: 'x'}],
    [{...vec2, slot: 'a.b'}], [{...vec2, tracks: ['x', 'noSuchTrack']}]]) {
    assert.throws(() => createFiber({...timeline, fibers: malformed}, {offset, direction}));
  }
  fiber.sample(250);
  assert.deepEqual([...data], [3.375, .25, .25, 2, 3.375]);
  assert.throws(() => fiber.sample(500, direction), /alias/);
  assert.throws(() => createFiber(loadTimeline(program([scalar])), {gain: Object.freeze({value: 1})}), /writable/);
});

test('a track matching a slot cannot overwrite the input table through the sample output', () => {
  const timeline = loadTimeline(program([{tracks: ['x', 'y'], slot: 'x'}, {track: 'z', slot: 'z'}]));
  const x = input(2), z = {value: 7}, slots = {x, z};
  const fiber = createFiber(timeline, slots);
  assert.throws(() => fiber.sample(500, slots), /alias/);
  assert.equal(slots.x, x);
  assert.equal(slots.z, z);
  assert.deepEqual([...x.value], [0, 0]);
  assert.equal(z.value, 7);
  fiber.sample(500);
  assert.deepEqual([...x.value], [.5, 2]);
  assert.equal(z.value, 2);
});

test('vectors accept foreign-realm floats and reject shared storage and disguised buffer overlap', () => {
  const timeline = loadTimeline(program([vec2, vec3]));
  const value = runInNewContext('new Float32Array(3)');
  assert.equal(value instanceof Float32Array, false);
  assert.equal(value.buffer instanceof ArrayBuffer, false);
  createFiber(timeline, {offset: input(2), direction: {value}}).sample(250);
  assert.deepEqual([...value], [.25, 2, 3.375]);

  const bytes = new SharedArrayBuffer(12), clone = structuredClone(bytes);
  assert.notEqual(bytes, clone);
  const shared = new Float32Array(bytes, 0, 2);
  const alias = new Float32Array(clone);
  assert.throws(() => createFiber(timeline, {offset: {value: shared}, direction: {value: alias}}), /non-shared/);
  const remote = runInNewContext('new Float32Array(new SharedArrayBuffer(12))');
  Object.defineProperty(remote, 'buffer', {value: new ArrayBuffer(12)});
  assert.throws(() => createFiber(timeline, {offset: input(2), direction: {value: remote}}), /non-shared/);
  const storage = new Float32Array(4), disguised = storage.subarray(1);
  Object.defineProperty(disguised, 'byteOffset', {value: 8});
  assert.throws(() => createFiber(timeline, {
    offset: {value: storage.subarray(0, 2)}, direction: {value: disguised}
  }), /overlap/);
});

test('double-sided draws restore counterclockwise winding and invalidate the preceding mirror state', () => {
  const changes = [], draws = [];
  const gl = {
    CW: 2304, CCW: 2305, enable() {}, disable() {}, depthMask() {}, colorMask() {},
    cullFace() {}, useProgram() {}, frontFace(value) { changes.push(value); }
  };
  const renderer = {
    state: {}, getContext: () => gl,
    stream: {draw() { draws.push([changes.at(-1), renderer.state.flip]); }}
  };
  const material = new MeshStandardMaterial();
  const submit = linkDrawFiber(renderer, {program: {}}, [], {}, material, {}, false);
  const frame = {u: {}, token: {}};
  const mirror = {matrixWorld: new Matrix4().makeScale(-1, 1, 1)};
  const standard = {matrixWorld: new Matrix4()};
  submit(frame, mirror);
  material.side = DoubleSide;
  submit(frame, standard);
  submit(frame, mirror);
  material.side = FrontSide;
  submit(frame, mirror);
  assert.deepEqual(changes, [gl.CW, gl.CCW, gl.CW]);
  assert.deepEqual(draws, [[gl.CW, true], [gl.CCW, false], [gl.CCW, false], [gl.CW, true]]);
});

test('later errors, float overflow and invalidated vector views leave earlier destinations untouched', () => {
  const timeline = loadTimeline(program([scalar, vec2, vec3]));
  const gain = {value: 8}, offset = input(2), direction = input(3);
  for (const z of [undefined, '2', NaN, -Infinity, Number.MAX_VALUE]) {
    const malformed = {...timeline, sample() { return {x: .55, y: .5, z}; }};
    const fiber = createFiber(malformed, {gain, offset, direction});
    assert.throws(() => fiber.sample(100), /Nonfinite/);
    assert.equal(gain.value, 8);
    assert.deepEqual([...offset.value], [0, 0]);
    assert.deepEqual([...direction.value], [0, 0, 0]);
  }
  const fiber = createFiber(timeline, {gain, offset, direction});
  const linked = direction.value;
  direction.value = new Float32Array(3);
  assert.throws(() => fiber.sample(500), /storage changed/);
  direction.value = linked;
  structuredClone(linked.buffer, {transfer: [linked.buffer]});
  assert.throws(() => fiber.sample(500), /storage changed/);
  assert.equal(gain.value, 8);
  assert.deepEqual([...offset.value], [0, 0]);
  const output = input(2);
  const mixed = createFiber(loadTimeline(program([vec2, scalar])), {offset: output, gain});
  Object.freeze(gain);
  assert.throws(() => mixed.sample(500), /scalar fiber destination/);
  assert.deepEqual([...output.value], [0, 0]);
});

test('reflected vector uniforms see in-place edits and skip equal float32 samples', () => {
  const bindings = [vec2, vec3, vec4];
  const slots = {offset: input(2), direction: input(3), tint: input(4)};
  const fiber = createFiber(loadTimeline(program(bindings)), slots);
  const writes = [];
  const record = (name, value) => writes.push([name, ...value]);
  const gl = {
    FLOAT_VEC2: 2, FLOAT_VEC3: 3, FLOAT_VEC4: 4, ACTIVE_UNIFORMS: 5,
    getProgramParameter: () => 3,
    getActiveUniform: (_, i) => ({name: bindings[i].slot, type: i + 2, size: 1}),
    getUniformLocation: (_, name) => name,
    uniform2fv: record, uniform3fv: record, uniform4fv: record
  };
  const uniforms = reflectGPUInputs(gl, {}, {});
  for (const time of [250, 250, 250 + 1e-8, 1000]) {
    fiber.sample(time);
    for (const input of uniforms) input.write(slots[input.name].value);
  }
  assert.deepEqual(writes, [
    ['offset', 3.375, .25], ['direction', .25, 2, 3.375], ['tint', -.5, 2, -.5, .25],
    ['offset', 0, 1], ['direction', 1, -1, 0], ['tint', 1, -1, 1, 1]
  ]);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('the documented RGB timeline compiles and drives a live WebGL material', {timeout: 30000}, async t => {
  const guide = await readFile(new URL('../FIBERS.md', import.meta.url), 'utf8');
  const input = guide.match(/scene beacon version 2[^`]+/)[0];
  const json = execFileSync(process.env.AFTERFRAME_RUBY ?? 'ruby', [
    '-I.', '-rjson', '-rafterframe', '-e', 'puts JSON.generate(Afterframe.compile(STDIN.read))'
  ], {cwd: new URL('../lib/', import.meta.url), input, encoding: 'utf8'});
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = {chromium, edge: chromium, firefox, webkit};
  assert(Object.hasOwn(engines, name));
  const browser = await engines[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
  try {
    const page = await browser.newPage();
    await page.route('**/*', async route => {
      const {pathname, origin} = new URL(route.request().url());
      if (origin !== 'http://127.0.0.1:4181') return route.abort();
      if (pathname === '/') return route.fulfill({contentType: 'text/html', body: '<canvas width="32" height="32"></canvas>'});
      if (!/^\/src\/(engine\/)?[\w-]+\.m?js$/.test(pathname)) return route.abort();
      return route.fulfill({contentType: 'text/javascript', body: await readFile(new URL('..' + pathname, import.meta.url))});
    });
    await page.goto('http://127.0.0.1:4181/');
    const result = await page.evaluate(async program => {
      const {loadTimeline} = await import('/src/animation.mjs');
      const AF = await import('/src/engine/index.js');
      const renderer = new AF.AfterframeRenderer({canvas: document.querySelector('canvas')});
      const scene = new AF.Scene(), camera = new AF.OrthographicCamera();
      camera.position.z = 2;
      const diffuse = {value: new Float32Array(3)}, lamp = new AF.MeshBasicMaterial();
      lamp.onBeforeCompile = shader => { shader.uniforms.diffuse = diffuse; };
      const fiber = AF.createFiber(loadTimeline(program), {diffuse});
      const geometry = new AF.PlaneGeometry(2, 2);
      scene.add(new AF.Mesh(geometry, lamp));
      const gl = renderer.getContext();
      const frames = [0, 500, 1000, 0].map(time => {
        fiber.sample(time);
        renderer.render(scene, camera);
        const pixel = new Uint8Array(4);
        gl.readPixels(16, 16, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return [...pixel];
      });
      const error = gl.getError();
      fiber.dispose();
      geometry.dispose();
      lamp.dispose();
      renderer.dispose();
      return {frames, error};
    }, JSON.parse(json));
    t.diagnostic('Beacon RGBA ' + JSON.stringify(result.frames));
    assert.equal(result.error, 0);
    const [start, middle, end, restored] = result.frames;
    assert(start[0] > middle[0] && middle[0] > end[0]);
    assert(start[2] < middle[2] && middle[2] < end[2]);
    assert.deepEqual(start, restored);
  } finally {
    await browser.close();
  }
});
