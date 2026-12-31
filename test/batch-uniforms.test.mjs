import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  AfterframeRenderer, Color, DoubleSide, InstancedMesh, Mesh,
  MeshStandardMaterial, OrthographicCamera, PlaneGeometry, ShaderChunk
} from '../src/engine/index.js';
import {createPrograms} from '../src/engine/program_store.js';
import {prepareInstanceRun} from '../src/engine/instance_batch.js';
import {prepareTransformRun, TRANSFORM_SLOTS, WIDE_TRANSFORM_SLOTS} from '../src/engine/transform_batch.js';

const fields = [['afViews', 'views', 16], ['afWorlds', 'worlds', 16], ['afNormals', 'normals', 9]];
const bytesPerSlot = (16 + 16 + 9) * Float32Array.BYTES_PER_ELEMENT;

// Retain the uniform state of each linked program, just as WebGL does when
// several batches and materials share it. Only the driver is simulated.
function fixture(size = TRANSFORM_SLOTS) {
  const calls = [], camera = new OrthographicCamera();
  const frame = {key: 0, local: [], directional: [], token: {}, u: {}};
  let active;
  function upload({name, slot}, transpose, array, offset = 0, length = array.length) {
    const width = name === 'afNormals' ? 9 : 16;
    assert.equal(transpose, false);
    assert.equal(offset, slot * width, 'source and destination slots must match');
    assert.ok(length > 0 && length % width === 0 && offset + length <= array.length);
    active[name] ??= new Float32Array(width * size);
    active[name].set(array.subarray(offset, offset + length), slot * width);
    calls.push({name, array, offset, length});
  }
  const gl = {
    LINK_STATUS: 1, ACTIVE_UNIFORMS: 2, TRIANGLES: 4, FLOAT_MAT4: 5, FLOAT_MAT3: 6,
    createShader: () => ({}), createProgram: () => ({}), getExtension: () => null,
    shaderSource(shader, source) { shader.source = source; },
    attachShader() {}, compileShader() {}, linkProgram() {}, bindAttribLocation() {},
    useProgram(p) { active = p; },
    MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb,
    getParameter: key => key === gl.MAX_VERTEX_UNIFORM_VECTORS ? 640 : null,
    getProgramParameter: (_, key) => key === gl.LINK_STATUS ? true : fields.length,
    getActiveUniform(_, i) {
      const [key, , width] = fields[i];
      return {name: key + '[0]', size, type: width === 16 ? gl.FLOAT_MAT4 : gl.FLOAT_MAT3};
    },
    getUniformLocation(_, full) {
      const [name, slot] = full.slice(0, -1).split('[');
      return {name, slot: Number(slot)};
    },
    uniformMatrix4fv: upload, uniformMatrix3fv: upload,
    depthMask() {}, colorMask() {}, enable() {}, disable() {}, cullFace() {}, frontFace() {}
  };
  const renderer = Object.assign(Object.create(AfterframeRenderer.prototype), {
    gl, state: {}, info: {programs: []}, emissive: new Color(), batches: new Map(), instanceBatches: new Map(),
    vertices: {bind: o => ({mode: 4, indexType: 5123, count: o.geometry.index.count, stride: 2, instances: o.count ?? null})},
    stream: {draw() {}, batch() {}}
  });
  renderer.programs = createPrograms(renderer, {});
  function submit(batch, span, custom = {}, first = 0) {
    calls.length = 0;
    renderer.submit(batch.item, null, camera, frame);
    assert.equal(calls.length, 3);
    for (const [name, field, width] of fields) {
      const source = custom[name] ?? batch[field];
      const {array, offset, length} = calls.find(call => call.name === name);
      assert.equal(array, source, 'upload the retained storage directly');
      assert.equal(offset, width * (custom[name] ? 0 : first), name);
      assert.equal(length, width * (custom[name] ? size : span), name);
      assert.deepEqual(active[name].subarray(offset, offset + length), source.subarray(offset, offset + length));
    }
    return calls.reduce((n, c) => n + c.length * 4, 0);
  }
  return {renderer, camera, frame, submit};
}

function group({renderer, camera}, instanced, count, material, offset = 0, options) {
  const geometry = new PlaneGeometry();
  const objects = Array.from({length: count}, (_, i) => {
    const o = instanced ? new InstancedMesh(geometry, material, i % 4 + 1) : new Mesh(geometry.clone(), material);
    o.position.set(offset + i, 2 * i, -1);
    o.scale.set(1, 1 + i, 2);
    o.updateMatrixWorld();
    return o;
  });
  const handle = instanced ? renderer.batchInstances(objects, {shaderCompatible: true}) : renderer.batchMeshes(objects, options);
  assert.ok(handle);
  const registry = instanced ? renderer.instanceBatches : renderer.batches;
  const prepare = instanced ? prepareInstanceRun : prepareTransformRun;
  const batch = instanced ? registry.get(objects[0]) : registry.get(objects[0]).batch;
  return {
    batch, objects,
    run(...ids) {
      const list = ids.map(i => ({o: objects[i], m: material, group: null}));
      assert.equal(prepare(registry, list, 0, camera), ids.length);
      return batch;
    }
  };
}

test('merged geometry retains sparse slots and grows its matrix span after another batch draws', () => {
  const f = fixture(), material = new MeshStandardMaterial({side: DoubleSide});
  const a = group(f, false, 16, material), b = group(f, false, 6, material, 150);
  assert.equal(f.submit(a.run(0, 1), 2), 328);
  assert.equal(f.submit(a.run(4, 1), 5), 820);
  assert.equal(f.submit(b.run(0, 4, 3), 5), 820);
  a.objects[4].position.x = -21;
  a.objects[4].updateMatrixWorld();
  f.camera.position.z = 10;
  f.camera.updateMatrixWorld();
  assert.equal(f.submit(a.run(1, 4), 5), 820);
  assert.equal(a.batch.worlds[4 * 16 + 12], -21);
  assert.equal(a.batch.views[4 * 16 + 14], -11);
  assert.equal(f.submit(a.run(15, 0), 16), 2624);
  assert.equal(f.submit(a.run(1, 0), 2), 328);
  assert.equal(f.renderer.info.programs.length, 1);
});

test('split static batches reuse reflected matrix blocks through the final slot', () => {
  for (const size of [TRANSFORM_SLOTS, WIDE_TRANSFORM_SLOTS]) {
    const f = fixture(size), material = new MeshStandardMaterial({side: DoubleSide});
    const options = {staticIndices: true};
    const a = group(f, false, size, material, 0, options), b = group(f, false, size, material, 150, options);
    const {program} = f.renderer.programs.prepare(material, a.batch.mesh, f.frame);
    program.getUniforms();
    f.renderer.gl.getUniformLocation = () => assert.fail('uniform lookup during submission');

    // Both batches overwrite the final block of the same program. The last
    // pair straddles a block boundary, with the lower slot drawn second.
    const pairs = [
      {source:a, slots:[size - 1, size - 3], first:size - 8, span:8},
      {source:b, slots:[size - 2, size - 1], first:size - 8, span:8},
      {source:a, slots:[size - 6, size - 5], first:size - 8, span:4},
      {source:b, slots:[8, 7], first:0, span:9}
    ];
    const list = pairs.flatMap(({source, slots}) => slots.map(slot => ({o: source.objects[slot], m: material})));
    const token = {};
    for (const pass of [{capture:token}, {replay:token}, {}]) {
      for (const [index, {source, slots, first, span}] of pairs.entries()) {
        const {batch} = source;
        assert.equal(prepareTransformRun(f.renderer.batches, list, index * 2, f.camera, pass), 2);
        assert.equal(batch.firstSlot, Math.min(...slots));
        assert.equal(batch.liveSlots, Math.max(...slots) + 1);
        assert.equal(f.submit(batch, span, {}, first), bytesPerSlot * span);
      }
    }
    assert.equal(f.renderer.info.programs.length, 1);
  }
});

test('instance runs use dense slots independent of source indices and per-source instance counts', () => {
  const f = fixture(), material = new MeshStandardMaterial({solidCoverage: true});
  const a = group(f, true, 16, material);
  for (const order of [[15, 7], [7, 12, 8, 15], [0, 1], [1, 12, 7, 15, 2]]) {
    const batch = a.run(...order);
    assert.equal(f.submit(batch, order.length), bytesPerSlot * order.length);
    const slots = batch.mesh.afTransformSlot;
    assert.deepEqual(Array.from({length: batch.mesh.count}, (_, i) => slots.getX(Math.floor(i / slots.meshPerAttribute))),
      order.flatMap((i, slot) => Array(a.objects[i].count).fill(slot)));
  }
});

test('an extension chunk can read a hidden transform and must retain the whole stream', () => {
  const f = fixture(), material = new MeshStandardMaterial({side: DoubleSide});
  const a = group(f, false, 16, material);
  const original = ShaderChunk.begin_vertex;
  try {
    ShaderChunk.begin_vertex += '\ntransformed.x += afViews[15][3].x;';
    f.submit(a.run(15, 3), 16);
    assert.equal(f.submit(a.run(0, 1), 16), 2624);
  } finally {
    ShaderChunk.begin_vertex = original;
  }
});

test('shader access outside the drawn slots and unmarked programs retain complete matrix arrays', () => {
  for (const instanced of [false, true]) {
    const f = fixture(), material = new MeshStandardMaterial({side: DoubleSide});
    material.onBeforeCompile = shader => {
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\ntransformed.x += afWorlds[15][3].x;');
    };
    const a = group(f, instanced, 16, material);
    f.submit(a.run(15, 2), 16);
    assert.equal(f.submit(a.run(0, 1), 16), 2624);
    assert.notEqual(f.renderer.info.programs[0].slotIndexed, true);
  }
  const f = fixture(), material = new MeshStandardMaterial();
  const batch = group(f, true, 2, material).run(1, 0);
  const {program} = f.renderer.programs.prepare(material, batch.mesh, f.frame);
  delete program.slotIndexed;
  assert.equal(f.submit(batch, 16), 2624);
});

test('a uniform cell override remains full size, including a replacement pointing to batch storage', () => {
  const f = fixture(), material = new MeshStandardMaterial({side: DoubleSide});
  const batch = group(f, false, 2, material).run(0, 1);
  const {program, custom} = f.renderer.programs.prepare(material, batch.mesh, f.frame);
  assert.equal(program.slotIndexed, true);
  custom.afWorlds = {value: new Float32Array(16 * TRANSFORM_SLOTS).fill(-3)};
  f.submit(batch, 2, {afWorlds: custom.afWorlds.value});
  custom.afWorlds = {value: batch.worlds};
  f.submit(batch, 2, {afWorlds: batch.worlds});
});
