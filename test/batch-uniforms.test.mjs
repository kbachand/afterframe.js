import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  AfterframeRenderer, Color, DoubleSide, InstancedMesh, Mesh,
  MeshStandardMaterial, OrthographicCamera, PlaneGeometry, ShaderChunk
} from '../src/engine/index.js';
import {createPrograms} from '../src/engine/program_store.js';
import {prepareInstanceRun} from '../src/engine/instance_batch.js';
import {prepareTransformRun, TRANSFORM_SLOTS} from '../src/engine/transform_batch.js';

const fields = [['afViews', 'views', 16], ['afWorlds', 'worlds', 16], ['afNormals', 'normals', 9]];
const bytesPerSlot = (16 + 16 + 9) * Float32Array.BYTES_PER_ELEMENT;

// Retain the uniform state of each linked program, just as WebGL does when
// several batches and materials share it. Only the driver is simulated.
function fixture() {
  const calls = [], camera = new OrthographicCamera();
  const frame = {key: 0, local: [], directional: [], token: {}, u: {}};
  let active;
  function upload(name, transpose, array, offset = 0, length = array.length) {
    const width = name === 'afNormals' ? 9 : 16;
    assert.equal(transpose, false);
    assert.equal(offset, 0);
    assert.ok(length > 0 && length % width === 0 && length <= array.length);
    active[name] ??= new Float32Array(width * TRANSFORM_SLOTS);
    active[name].set(array.subarray(offset, offset + length));
    calls.push({name, array, length});
  }
  const gl = {
    LINK_STATUS: 1, ACTIVE_UNIFORMS: 2, TRIANGLES: 4, FLOAT_MAT4: 5, FLOAT_MAT3: 6,
    createShader: () => ({}), createProgram: () => ({}), getExtension: () => null,
    shaderSource(shader, source) { shader.source = source; },
    attachShader() {}, compileShader() {}, linkProgram() {}, bindAttribLocation() {},
    useProgram(p) { active = p; },
    getProgramParameter: (_, key) => key === gl.LINK_STATUS ? true : fields.length,
    getActiveUniform(_, i) {
      const [key, , width] = fields[i];
      return {name: key + '[0]', size: TRANSFORM_SLOTS, type: width === 16 ? gl.FLOAT_MAT4 : gl.FLOAT_MAT3};
    },
    getUniformLocation: (_, name) => name.split('[')[0],
    uniformMatrix4fv: upload, uniformMatrix3fv: upload,
    depthMask() {}, colorMask() {}, enable() {}, disable() {}, cullFace() {}, frontFace() {}
  };
  const renderer = Object.assign(Object.create(AfterframeRenderer.prototype), {
    gl, state: {}, info: {programs: []}, emissive: new Color(), batches: new Map(), instanceBatches: new Map(),
    vertices: {bind: o => ({mode: 4, indexType: 5123, count: o.geometry.index.count, stride: 2, instances: o.count ?? null})},
    stream: {draw() {}}
  });
  renderer.programs = createPrograms(renderer, {});
  function submit(batch, span, custom = {}) {
    calls.length = 0;
    renderer.submit(batch.item, null, camera, frame);
    assert.equal(calls.length, 3);
    for (const [name, field, width] of fields) {
      const source = custom[name] ?? batch[field];
      const {array, length} = calls.find(call => call.name === name);
      assert.equal(array, source, 'upload the retained storage directly');
      assert.equal(length, width * (custom[name] ? TRANSFORM_SLOTS : span), name);
      assert.deepEqual(active[name].subarray(0, length), source.subarray(0, length));
    }
    return calls.reduce((n, c) => n + c.length * 4, 0);
  }
  return {renderer, camera, frame, submit};
}

function group({renderer, camera}, instanced, count, material, offset = 0) {
  const geometry = new PlaneGeometry();
  const objects = Array.from({length: count}, (_, i) => {
    const o = instanced ? new InstancedMesh(geometry, material, i % 4 + 1) : new Mesh(geometry.clone(), material);
    o.position.set(offset + i, 2 * i, -1);
    o.scale.set(1, 1 + i, 2);
    o.updateMatrixWorld();
    return o;
  });
  const handle = instanced ? renderer.batchInstances(objects, {shaderCompatible: true}) : renderer.batchMeshes(objects);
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
