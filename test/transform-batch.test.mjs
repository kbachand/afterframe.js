import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import {
  AfterframeRenderer, BufferAttribute, DoubleSide, Group, InstancedMesh, Matrix3, Matrix4,
  Mesh, MeshStandardMaterial, OrthographicCamera, PlaneGeometry
} from '../src/engine/index.js';
import { prepareTransformRun, TRANSFORM_SLOTS } from '../src/engine/transform_batch.js';

function fixture(count = 3) {
  const renderer = Object.create(AfterframeRenderer.prototype);
  renderer.batches = new Map();
  const material = new MeshStandardMaterial({ side: DoubleSide });
  const parent = new Group(), camera = new OrthographicCamera();
  const meshes = Array.from({ length: count }, (_, i) => {
    const mesh = new Mesh(new PlaneGeometry(1, 1, i + 1, 1), material);
    mesh.position.set(i - 1, i / 3, 0);
    mesh.scale.set(1 + i / 5, .8, 1);
    mesh.rotation.y = i * .23;
    parent.add(mesh);
    return mesh;
  });
  camera.position.z = 4;
  camera.updateMatrixWorld();
  parent.updateMatrixWorld();
  const renderList = objects => objects.map(o => ({ o, m: o.material, group: null }));
  const run = (objects, start = 0) => prepareTransformRun(renderer.batches, renderList(objects), start, camera);
  return { renderer, meshes, material, camera, parent, run };
}

test('single-sided ranges split on winding and restore each run before drawing', () => {
  const {renderer, meshes, material, parent, run} = fixture();
  material.side = 0;
  material.transparent = true;
  const options = {matchWinding:true, orderedAlpha:true, staticIndices:true};
  for (const change of [{staticIndices:false}, {matchWinding:1}, {orderedAlpha:false}, {matchWinding:false}]) {
    assert.equal(renderer.batchMeshes(meshes, {...options, ...change}), null);
  }
  const handle = renderer.batchMeshes(meshes, options);
  const batch = renderer.batches.get(meshes[0]).batch;
  assert.equal(run(meshes), 3);
  meshes[1].scale.x *= -1;
  meshes[2].scale.x *= -1;
  parent.updateMatrixWorld();
  assert.equal(run(meshes), 1);
  assert.ok(batch.mesh.matrixWorld.determinant() > 0);
  assert.equal(run(meshes, 1), 2);
  assert.ok(batch.mesh.matrixWorld.determinant() < 0);
  material.depthPrepass = true;
  assert.equal(run(meshes, 1), 0);
  handle.dispose();
  assert.equal(renderer.batches.size, 0);
});

test('registration is atomic and limits batching to compatible indexed opaque meshes', () => {
  const { renderer, meshes, material } = fixture(TRANSFORM_SLOTS + 1);
  const [a, b] = meshes;
  const reject = list => {
    assert.equal(renderer.batchMeshes(list), null);
    assert.equal(renderer.batches.size, 0);
  };
  reject(null);
  reject([]);
  reject([a]);
  reject([a, null]);
  reject([a, a]);
  reject(meshes);
  reject([a, new Mesh(b.geometry, material.clone())]);
  reject([a, new InstancedMesh(b.geometry, material, 1)]);
  reject([a, new Mesh(b.geometry.toNonIndexed(), material)]);
  for (const change of [
    o => { o.onBeforeRender = () => {}; },
    o => { o.onAfterRender = () => {}; },
    o => o.geometry.setDrawRange(0, 3),
    o => o.geometry.deleteAttribute('uv'),
    o => o.geometry.attributes.position.onUpload(() => {}),
    o => { o.geometry.morphAttributes.position = [o.geometry.attributes.position]; },
    o => o.geometry.setAttribute('afTransformSlot', new BufferAttribute(new Uint8Array(4), 1))
  ]) {
    const candidate = new Mesh(new PlaneGeometry(), material);
    change(candidate);
    reject([a, candidate]);
  }
  for (const flags of [{transparent:true}, {transmission:.4}, {wireframe:true}, {side:0}]) {
    const m = new MeshStandardMaterial({side:DoubleSide, ...flags});
    reject([new Mesh(a.geometry, m), new Mesh(b.geometry, m)]);
  }
  const handle = renderer.batchMeshes(meshes.slice(0, TRANSFORM_SLOTS));
  assert(handle);
  assert.equal(renderer.batchMeshes([a, meshes.at(-1)]), null);
  assert.equal(renderer.batches.size, TRANSFORM_SLOTS);
  handle.dispose();
  assert.equal(renderer.batches.size, 0);
  renderer.disposed = true;
  assert.equal(renderer.batchMeshes([a, b]), null);
});

test('owned vertices use disjoint views and retain editable local geometry after disposal', () => {
  const {renderer, meshes, run} = fixture();
  const originals = meshes.map(o => o.geometry.clone());
  const handle = renderer.batchMeshes(meshes, {adoptVertices:true});
  assert.ok(handle);
  const {batch} = renderer.batches.get(meshes[0]), merged = batch.mesh.geometry;
  for (const [i, mesh] of meshes.entries()) {
    for (const [key, field] of Object.entries(mesh.geometry.attributes)) {
      assert.equal(field.array.buffer, merged.attributes[key].array.buffer);
      assert.deepEqual(field.array, originals[i].attributes[key].array);
    }
    assert.equal(renderer.batches.get(mesh).indices, mesh.geometry.index.array);
    assert.deepEqual(mesh.geometry.index.array, originals[i].index.array);
  }
  assert.equal(run(meshes), 3);
  const first = meshes[0].geometry.attributes.position;
  first.array.fill(24);
  first.needsUpdate = true;
  assert.equal(run(meshes), 0);
  assert.equal(run(meshes, 1), 2);
  handle.dispose();
  assert.equal(first.getX(0), 24);
  assert.deepEqual(meshes[1].geometry.attributes.position.array, originals[1].attributes.position.array);
});

test('ownership rejects overlapping, shared and read-only streams atomically', () => {
  const {renderer, meshes} = fixture();
  assert.equal(renderer.batchMeshes(meshes, {adoptVertices:'false'}), null);
  const {index} = meshes[0].geometry;
  index.array = new Uint16Array(new SharedArrayBuffer(index.array.byteLength));
  assert.equal(renderer.batchMeshes(meshes, {adoptVertices:true}), null);
  assert.equal(renderer.batches.size, 0);
  for (const change of [
    (a,b) => {b.normal.array = a.normal.array;},
    (_,b) => {b.normal.array = new Float32Array(b.normal.array.length+1).subarray(1);},
    (_,b) => {Object.freeze(b.uv);},
    (_,b) => {b.normal.array = new Float32Array(new SharedArrayBuffer(b.normal.array.byteLength));}
  ]) {
    const {renderer, meshes} = fixture();
    const [a, ,b] = meshes.map(o => o.geometry.attributes);
    const first = a.position.array;
    change(a,b);
    assert.equal(renderer.batchMeshes(meshes, {adoptVertices:true}), null);
    assert.equal(a.position.array, first);
    assert.equal(renderer.batches.size, 0);
  }
});

test('static index registration rejects invalid options and empty ranges before taking ownership', () => {
  const {renderer, meshes} = fixture();
  const position = meshes[0].geometry.attributes.position.array;
  function reject(staticIndices) {
    assert.equal(renderer.batchMeshes(meshes, {adoptVertices:true, staticIndices}), null);
    assert.equal(renderer.batches.size, 0);
    assert.equal(meshes[0].geometry.attributes.position.array, position);
  }
  for (const option of [null, 1, 'false']) reject(option);
  meshes[1].geometry.setIndex([]);
  reject(true);
});

test('only opted-in static batches keep sorted ranges as opaque meshes fade', () => {
  const {renderer, meshes, material, run} = fixture();
  const [a, b, c] = meshes;
  const options = {staticIndices:true, orderedAlpha:true};
  for (const orderedAlpha of [null, 1, 'false']) {
    assert.equal(renderer.batchMeshes(meshes, {...options, orderedAlpha}), null);
  }
  assert.equal(renderer.batchMeshes(meshes, {orderedAlpha:true}), null);
  const ordinary = renderer.batchMeshes(meshes, {staticIndices:true});
  assert.equal(run([b]), 0);
  material.transparent = true;
  assert.equal(run(meshes), 0);
  ordinary.dispose();
  assert.equal(renderer.batchMeshes(meshes, options), null, 'registration still requires opaque meshes');
  material.transparent = false;
  const handle = renderer.batchMeshes(meshes, options);
  assert.ok(handle);
  const {batch} = renderer.batches.get(a);
  const {index} = batch.mesh.geometry, {version} = index;
  const fixed = index.array.slice();
  const other = new Mesh(new PlaneGeometry(), material);
  const sorted = [c, a, other, b];
  material.transparent = true;
  material.opacity = .6;
  assert.equal(run(sorted), 2);
  const {spans} = batch;
  assert.equal(spans.length, 2);
  assert.deepEqual([...spans.starts.slice(0, 2)], [36, 0]);
  assert.deepEqual([...spans.counts.slice(0, 2)], [18, 6]);
  assert.equal(run(sorted, 2), 0);
  assert.equal(run(sorted, 3), 1);
  assert.equal(spans.length, 1);
  assert.equal(spans.starts[0], 12);
  assert.equal(spans.counts[0], 12);
  assert.deepEqual(batch.mesh.geometry.drawRange, {start:6, count:12});
  assert.equal(batch.liveSlots, 2);
  assert.deepEqual(index.array, fixed);
  assert.equal(index.version, version);
  assert.deepEqual(index.updateRanges, []);
  material.transmission = .4;
  assert.equal(run(sorted), 0);
  material.transmission = 0;
  b.geometry.index.needsUpdate = true;
  assert.equal(run(sorted, 3), 0, 'a stale singleton must fall back to the source geometry');
  handle.dispose();
});

test('only static batches with enough uniform vectors can use slots 32 through 47', () => {
  for (const [vectors, limit] of [[639, 16], [640, 48]]) {
    const {renderer, meshes, run} = fixture(49);
    let queries = 0;
    renderer.gl = {MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb, getParameter(key) {
      assert.equal(key, this.MAX_VERTEX_UNIFORM_VECTORS);
      queries++;
      return vectors;
    }};
    assert.equal(renderer.maxStaticBatchSize, limit);
    assert.equal(renderer.batchMeshes(meshes.slice(0, 17)), null);
    assert.equal(renderer.batchMeshes(meshes.slice(0, limit + 1), {staticIndices:true}), null);
    const handle = renderer.batchMeshes(meshes.slice(0, limit), {staticIndices:true});
    assert.ok(handle);
    assert.equal(queries, 1);
    const {batch} = renderer.batches.get(meshes[0]);
    assert.equal(batch.views.length, 16 * limit);
    if (limit === 48) {
      // 0 and 32 share a bit position in different words, as do 15 and 47.
      assert.equal(run([0, 32, 15, 47, 32, 2].map(i => meshes[i])), 4);
      assert.equal(batch.liveSlots, 48);
      assert.equal(batch.worlds[47 * 16 + 12], meshes[47].position.x);
    }
    handle.dispose();
  }
});

test('one fixed capture reuses the range table through the second pass', t => {
  const {renderer, meshes, camera} = fixture(4);
  const handle = renderer.batchMeshes(meshes, {staticIndices:true});
  const {batch} = renderer.batches.get(meshes[0]);
  const range = t.mock.method(batch.mesh.geometry, 'setDrawRange');
  const items = [2, 0, 1, 3].map(i => ({o:meshes[i], m:meshes[i].material}));
  const token = {};
  for (const pass of [{capture:token}, {replay:token}]) {
    assert.equal(prepareTransformRun(renderer.batches, items, 0, camera, pass), 4);
    assert.equal(batch.spans.length, 3);
    assert.equal(range.mock.callCount(), 1);
  }
  prepareTransformRun(renderer.batches, items, 0, camera, {capture:{}});
  assert.equal(range.mock.callCount(), 2);
  handle.dispose();
});

test('only a matching static capture reuses poses, restoring each split range on replay', t => {
  for (const staticIndices of [false, true]) {
    const {renderer, meshes, camera} = fixture(4);
    const handle = renderer.batchMeshes(meshes, {staticIndices});
    const {batch} = renderer.batches.get(meshes[0]);
    const multiply = t.mock.method(meshes[3].modelViewMatrix, 'multiplyMatrices');
    const normal = t.mock.method(meshes[1].normalMatrix, 'getNormalMatrix');
    meshes[1].receiveShadow = meshes[2].receiveShadow = true;
    const items = [3, 0, 1, 2].map(i => ({o:meshes[i], m:meshes[i].material}));
    function draw(pass, expectedWrites) {
      for (const start of [0, 2]) {
        assert.equal(prepareTransformRun(renderer.batches, items, start, camera, pass), 2);
        assert.equal(batch.mesh.receiveShadow, start === 2);
        assert.equal(batch.liveSlots, start ? 3 : 4);
        if (!staticIndices) continue;
        const {starts, counts, length} = batch.spans;
        assert.deepEqual([...starts.slice(0, length)], start ? [12] : [72, 0]);
        assert.deepEqual([...counts.slice(0, length)], start ? [30] : [24, 6]);
        assert.deepEqual(batch.mesh.geometry.drawRange, start ? {start:6, count:30} : {start:36, count:24});
      }
      assert.equal(multiply.mock.callCount(), expectedWrites);
      assert.equal(normal.mock.callCount(), expectedWrites);
    }
    const token = {};
    draw({capture:token}, 1);
    draw({replay:token}, staticIndices ? 1 : 2);
    meshes[3].position.x = 12;
    meshes[3].updateMatrixWorld();
    draw({replay:{}}, staticIndices ? 2 : 3);
    assert.equal(batch.worlds[3 * 16 + 12], 12);
    draw({}, staticIndices ? 3 : 4);
    handle.dispose();
  }
});

test('static batches preserve fixed indices through reordered, contiguous and split byte ranges', () => {
  for (const wide of [false, true]) for (const adoptVertices of [false, true]) {
    const {renderer, meshes, camera, run} = fixture(6);
    if (wide) {
      // Each source still uses 16-bit indices. The merged vertex offsets
      // require 32 bits, so the byte stride must come from the merged data.
      const g = meshes[0].geometry;
      for (const [key, attr] of Object.entries(g.attributes))
        g.setAttribute(key, new BufferAttribute(new Float32Array(65535 * attr.itemSize), attr.itemSize));
    }
    const handle = renderer.batchMeshes(meshes, {staticIndices:true, adoptVertices});
    assert.ok(handle);
    const {batch} = renderer.batches.get(meshes[0]);
    const {geometry} = batch.mesh, {index} = geometry, {array, version} = index;
    const fixed = array.slice(), stride = wide ? 4 : 2;
    assert.equal(array.BYTES_PER_ELEMENT, stride);
    const offsets = meshes.map((_, i) => meshes.slice(0, i).reduce((sum, m) => sum + m.geometry.attributes.position.count, 0));
    function check(ids, expected, start = 0, pass = {}) {
      const items = ids.map(i => ({o:meshes[i], m:meshes[i].material}));
      const length = prepareTransformRun(renderer.batches, items, start, camera, pass);
      const selected = ids.slice(start, start + length);
      const {starts, counts, length:spans} = batch.spans;
      assert.ok(starts instanceof Int32Array && counts instanceof Int32Array);
      assert.equal(spans, expected.length);
      const actual = [];
      for (let i = 0; i < spans; i++) {
        const [first, count] = expected[i];
        assert.equal(starts[i], first * stride);
        assert.equal(counts[i], count);
        actual.push(...array.subarray(first, first + count));
      }
      assert.deepEqual(actual, selected.flatMap(i => Array.from(meshes[i].geometry.index.array, k => k + offsets[i])));
      assert.deepEqual(geometry.drawRange, {start:expected[0][0], count:expected[0][1]});
      assert.equal(batch.liveSlots, 1 + Math.max(...selected));
      assert.equal(index.array, array);
      assert.deepEqual(array, fixed);
      assert.equal(index.version, version);
      assert.deepEqual(index.updateRanges, []);
      return length;
    }
    // The six source slices begin at 0, 6, 18, 36, 60 and 90 indices.
    assert.equal(check([5, 2, 0], [[90,36], [18,18], [0,6]]), 3);
    assert.equal(check([1, 2, 3], [[6,54]]), 3);
    const pass = {}, order = [5, 1, 2, 4, 0, 3];
    for (const i of [4, 0, 3]) meshes[i].receiveShadow = true;
    assert.equal(check(order, [[90,36], [6,30]], 0, pass), 3);
    assert.equal(check(order, [[60,30], [0,6], [36,24]], 3, pass), 3);
    meshes[5].geometry.index.needsUpdate = true;
    assert.equal(run([meshes[5], meshes[2]]), 0);
    assert.equal(check([2, 1], [[18,18], [6,12]]), 2);
    handle.dispose();
  }
});

test('split runs preserve sorted indices and avoid reuploads in a second pass', () => {
  for (const adoptVertices of [false,true]) {
    const {renderer, meshes, camera} = fixture(8);
    const handle = renderer.batchMeshes(meshes, {adoptVertices});
    const {geometry} = renderer.batches.get(meshes[0]).batch.mesh;
    const gpu = geometry.index.array.slice();
    const offsets = meshes.map((_, i) => meshes.slice(0,i).reduce((n,m) => n + m.geometry.attributes.position.count,0));
    function draw(groups) {
      const pass = {};
      let offset = 0;
      for (const group of groups) {
        const items = group.map(i => ({o:meshes[i], m:meshes[i].material}));
        assert.equal(prepareTransformRun(renderer.batches, items, 0, camera, pass), group.length);
        const expected = group.flatMap(i => Array.from(meshes[i].geometry.index.array, k => k + offsets[i]));
        assert.equal(geometry.drawRange.start, offset);
        assert.equal(geometry.drawRange.count, expected.length);
        for (const {start,count} of geometry.index.updateRanges)
          gpu.set(geometry.index.array.subarray(start,start+count),start);
        geometry.index.clearUpdateRanges();
        assert.deepEqual(Array.from(gpu.slice(offset,offset+expected.length)),expected);
        offset += expected.length;
      }
    }
    for (const groups of [[[7,0],[5,1,4],[3,6,2]], [[2,3],[0,5]], [[1,4,3],[5,6],[7,0]], [[7,6,0,2],[1,3,5,4]]]) {
      draw(groups);
      const version = geometry.index.version;
      draw(groups);
      assert.equal(geometry.index.version,version);
    }
    handle.dispose();
  }
});

test('visible runs preserve triangle order, vertex inputs and independent camera and world transforms', () => {
  const { renderer, meshes, parent, camera, run } = fixture();
  const [a, b, c] = meshes;
  const untouched = meshes.map(o => o.geometry.index.array.slice());
  const handle = renderer.batchMeshes(meshes);
  const { batch } = renderer.batches.get(a);
  const merged = batch.mesh.geometry;
  let offset = 0;
  const triangles = meshes.map((o, slot) => {
    const first = offset;
    const original = o.geometry;
    offset += original.attributes.position.count;
    for (const key of ['position', 'normal', 'uv']) {
      const field = original.attributes[key];
      assert.deepEqual(merged.attributes[key].array.slice(first * field.itemSize, offset * field.itemSize), field.array);
    }
    assert(merged.attributes.afTransformSlot.array.slice(first, offset).every(value => value === slot));
    return Array.from(original.index.array, i => i + first);
  });
  const active = () => Array.from(merged.index.array.subarray(0, merged.drawRange.count));
  assert.equal(run([c, a]), 2);
  assert.deepEqual(active(), [...triangles[2], ...triangles[0]]);
  const version = merged.index.version;
  parent.rotation.z = .42;
  parent.position.y = -.6;
  a.scale.y = 1.3;
  camera.position.x = .55;
  parent.updateMatrixWorld();
  camera.updateMatrixWorld();
  assert.equal(run([c, a]), 2);
  assert.equal(merged.index.version, version, 'motion alone does not rewrite indices');
  for (const slot of [0, 2]) {
    const o = meshes[slot], world = o.matrixWorld;
    const view = new Matrix4().multiplyMatrices(camera.matrixWorldInverse, world);
    const normal = new Matrix3().getNormalMatrix(view);
    for (const [data, matrix, width] of [[batch.worlds, world, 16], [batch.views, view, 16], [batch.normals, normal, 9]]) {
      assert.deepEqual(data.slice(slot * width, (slot + 1) * width), Float32Array.from(matrix.elements));
    }
  }
  assert.equal(run([a, c, b]), 3);
  assert(merged.index.version > version);
  assert.deepEqual(active(), [...triangles[0], ...triangles[2], ...triangles[1]]);
  const gap = new Mesh(new PlaneGeometry(), a.material);
  assert.equal(run([a, gap, b, c]), 0);
  assert.equal(run([a, gap, b, c], 2), 2);
  assert.deepEqual(active(), [...triangles[1], ...triangles[2]]);
  assert.equal(run([b]), 0);
  handle.dispose();
  for (const [i, mesh] of meshes.entries()) {
    assert.equal(mesh.parent, parent);
    assert.deepEqual(mesh.geometry.index.array, untouched[i]);
    assert.equal(mesh.geometry.attributes.afTransformSlot, undefined);
  }
});

test('small reorders patch only displaced indices, including variable-width intervening slices', () => {
  const {renderer, meshes, run} = fixture(6);
  const [a,b,c,d,e,f] = meshes;
  const handle = renderer.batchMeshes(meshes);
  const {batch} = renderer.batches.get(a);
  const {geometry} = batch.mesh, {index} = geometry;
  const initial = index.array.slice(), mirror = initial.slice();
  function check(objects, ranges) {
    const version = index.version;
    assert.equal(run(objects), objects.length);
    assert.equal(index.version, version + Number(ranges.length > 0));
    assert.deepEqual(index.updateRanges, ranges);
    for (const {start,count} of ranges) mirror.set(index.array.subarray(start, start+count), start);
    index.clearUpdateRanges();
    const expected = objects.flatMap(o => Array.from(renderer.batches.get(o).indices));
    assert.equal(geometry.drawRange.count, expected.length);
    assert.deepEqual(Array.from(mirror.subarray(0, expected.length)), expected);
  }
  // The merged geometry starts in registration order. Culling just the
  // tail leaves all surviving triangles in their original location.
  check(meshes, []);
  check([a,b,c,d,e], []);
  check([a,c,b,d,e], [{start:6,count:30}]);
  check([a,d,b,c,e], [{start:6,count:54}]);
  check([a,d,b,c,e,f], [{start:90,count:36}]);
  check([a,d,b], []);
  check([a,c,d,e], [{start:6,count:72}]);
  handle.dispose();
});

test('source changes, differing shadow receivers and custom draw hooks return to ordinary draws', () => {
  for (const change of [
    o => { o.geometry.attributes.position.needsUpdate = true; },
    o => { o.geometry.attributes.uv.array = o.geometry.attributes.uv.array.slice(); },
    o => { o.geometry.index.needsUpdate = true; },
    o => { o.geometry.index.count -= 3; },
    o => { o.geometry.attributes.position.count--; },
    o => o.geometry.setAttribute('color', new BufferAttribute(new Float32Array(o.geometry.attributes.position.count * 3), 3)),
    o => o.geometry.attributes.normal.onUpload(() => {}),
    o => { o.geometry.morphAttributes.position = [o.geometry.attributes.position]; },
    o => { o.geometry = new PlaneGeometry(); },
    o => { o.material = o.material.clone(); },
    o => { o.material.transparent = true; },
    o => { o.onAfterRender = () => {}; },
    o => { o.receiveShadow = true; },
    o => o.geometry.setDrawRange(3, 3)
  ]) {
    const { renderer, meshes, run } = fixture();
    const handle = renderer.batchMeshes(meshes);
    assert.equal(run(meshes), 3);
    change(meshes[1]);
    assert.equal(run(meshes), 0);
    handle.dispose();
  }
});

test('source or explicit disposal releases the merged geometry once and preserves other registrations', () => {
  for (const release of ['geometry', 'material', 'handle']) {
    const { renderer, meshes, material } = fixture();
    const other = fixture(2).meshes;
    const handle = renderer.batchMeshes(meshes);
    const second = renderer.batchMeshes(other);
    const { batch } = renderer.batches.get(meshes[0]);
    let released = 0, untouched = 0;
    batch.mesh.geometry.addEventListener('dispose', () => released++);
    meshes[0].geometry.addEventListener('dispose', () => untouched++);
    if (release === 'geometry') meshes[1].geometry.dispose();
    if (release === 'material') material.dispose();
    if (release === 'handle') handle.dispose();
    assert.equal(released, 1);
    assert.equal(untouched, 0);
    for (const mesh of meshes) assert.equal(renderer.batches.has(mesh), false);
    assert.equal(renderer.batches.size, other.length);
    handle.dispose();
    second.dispose();
    assert.equal(released, 1);
    assert.equal(renderer.batches.size, 0);
  }
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('batchMeshes preserves framebuffer pixels during motion, reordering, edits and teardown', { timeout: 60000 }, async () => {
  const { chromium, firefox, webkit } = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = { chromium, edge: chromium, firefox, webkit };
  assert(Object.hasOwn(engines, name));
  const browser = await engines[name].launch(name === 'edge' ? { channel: 'msedge' } : {});
  try {
    const page = await browser.newPage();
    const failures = [];
    page.on('pageerror', e => failures.push(e.message));
    page.on('console', message => { if (message.type() === 'error') failures.push(message.text()); });
    // Serve the real ES modules on an isolated origin with no network access.
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://127.0.0.1:4178') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Transforms</title>' });
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      const body = await readFile(new URL('..' + url.pathname, import.meta.url));
      return route.fulfill({ contentType: 'text/javascript', body });
    });
    await page.goto('http://127.0.0.1:4178/');
    const result = await page.evaluate(async () => {
      const AF = await import('/src/engine/index.js');
      const width = 128, height = 80;
      function createRenderer() {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        return new AF.AfterframeRenderer({ canvas, antialias: false });
      }
      const separate = createRenderer(), grouped = createRenderer();
      const scene = new AF.Scene(), parent = new AF.Group();
      const camera = new AF.OrthographicCamera(-2, 2, 1.25, -1.25, .1, 12);
      camera.position.z = 5;
      const key = new AF.DirectionalLight(0xffffff, 2);
      key.position.set(1, 2, 4);
      scene.add(parent, key, new AF.AmbientLight(0xffffff, .4));
      const map = new AF.DataTexture(new Uint8Array([
        255, 255, 255, 255, 96, 96, 96, 255,
        140, 140, 140, 255, 215, 215, 215, 255
      ]), 2, 2);
      const material = new AF.MeshStandardMaterial({ side: AF.DoubleSide, vertexColors: true, map });
      const meshes = [0, 1, 2].map(i => {
        const geometry = new AF.PlaneGeometry(.95, 1.1, i + 1, 1);
        const color = new Float32Array(geometry.attributes.position.count * 3);
        for (let j = 0; j < color.length; j += 3) color[j + i] = .92;
        geometry.setAttribute('color', new AF.BufferAttribute(color, 3));
        if (i === 1) {
          const uv = geometry.attributes.uv;
          for (let j = 0; j < uv.count; j++) uv.setX(j, 1 - uv.getX(j));
        }
        const mesh = new AF.Mesh(geometry, material);
        mesh.position.set((i - 1) * 1.18, .1 * i, 0);
        mesh.rotation.y = .24 * (i - 1);
        mesh.scale.set(.87 + .07 * i, 1.1 - .08 * i, .8);
        parent.add(mesh);
        return mesh;
      });
      const [a, b, c] = meshes;
      let handle = grouped.batchMeshes([c, b, a], {adoptVertices:true});
      if (!handle) throw Error('Expected a supported transform batch');
      function read(renderer) {
        renderer.render(scene, camera);
        const gl = renderer.getContext(), data = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
        const error = gl.getError();
        if (error) throw Error('WebGL error ' + error);
        return data;
      }
      const rows = [];
      function compare(label, expectedSeparate, expectedGrouped) {
        const original = read(separate), actual = read(grouped);
        let changed = 0, coverage = 0;
        for (let i = 0; i < actual.length; i += 4) {
          if (actual[i] + actual[i + 1] + actual[i + 2] > 30) coverage++;
          for (let j = i; j < i + 4; j++) {
            if (actual[j] !== original[j]) { changed++; break; }
          }
        }
        rows.push({label, changed, coverage, expectedSeparate, expectedGrouped,
          separate:separate.info.render.calls, grouped:grouped.info.render.calls,
          triangles:grouped.info.render.triangles, originalTriangles:separate.info.render.triangles});
        return actual;
      }
      const changed = (a, b) => a.some((value, i) => value !== b[i]);
      const first = compare('different meshes and UVs', 3, 1);
      parent.position.y = -.21;
      parent.rotation.z = .14;
      parent.scale.set(1.04, .81, 1);
      camera.position.x = .06;
      const motion = compare('nonuniform parent motion', 3, 1);
      c.visible = false;
      compare('hidden mesh', 2, 1);
      b.visible = false;
      compare('one survivor', 1, 1);
      b.visible = c.visible = true;
      c.position.x = 20;
      compare('frustum culling', 2, 1);
      c.position.x = 1.18;
      // Equal depth makes submission order observable at the center.
      a.position.copy(b.position);
      a.rotation.copy(b.rotation);
      a.scale.copy(b.scale);
      a.renderOrder = -1;
      const green = compare('coplanar green last', 3, 1);
      a.renderOrder = 1;
      const red = compare('coplanar red last', 3, 1);
      const center = ((height >> 1) * width + (width >> 1)) * 4;
      handle.dispose();
      handle = grouped.batchMeshes([c, b, a], {staticIndices:true});
      if (!handle) throw Error('Expected a static transform batch');
      const extension = grouped.getContext().getExtension('WEBGL_multi_draw');
      const calls = extension ? 1 : 3;
      // Force the last stored range to draw first. The other two draws
      // must still run even though that first range ends at the EBO end.
      a.renderOrder = -2;
      b.renderOrder = -1;
      const fixedGreen = compare('reversed static ranges', 3, calls);
      material.depthPrepass = true;
      compare('reversed static ranges with prepass', 6, 2 * calls);
      const prepass = {calls:grouped.info.render.prepassCalls, expected:calls,
        triangles:grouped.info.render.prepassTriangles, expectedTriangles:separate.info.render.prepassTriangles};
      material.depthPrepass = false;
      a.renderOrder = 1;
      const fixedRed = compare('coplanar static ranges change order', 3, calls);
      c.renderOrder = -2;
      compare('contiguous static ranges', 3, 1);
      if (grouped.maxStaticBatchSize === 48) {
        // The same material must select a different program for the upper
        // slots, even when all the intervening mesh ranges are invisible.
        const parts = Array.from({length:48}, (_, i) => {
          const part = new AF.Mesh(i ? b.geometry : a.geometry, material);
          part.visible = i === 0 || i === 47;
          part.renderOrder = 2 + i;
          part.scale.set(.5, .35, 1);
          part.position.set(i ? .7 : -.7, i ? .72 : -.6, .2);
          parent.add(part);
          return part;
        });
        const wide = grouped.batchMeshes(parts, {staticIndices:true});
        if (!wide) throw Error('Expected support for wider transforms');
        compare('ordinary and wide static batches together', 5, extension ? 2 : 3);
        wide.dispose();
        for (const part of parts) part.removeFromParent();
        compare('return to ordinary static batch', 3, 1);
      }
      b.renderOrder = c.renderOrder = 0;
      handle.dispose();
      handle = grouped.batchMeshes(meshes);
      c.visible = false;
      a.position.x = -1.18;
      b.receiveShadow = true;
      compare('incompatible shadow flags', 2, 2);
      b.receiveShadow = false;
      let hooks = 0;
      b.onBeforeRender = () => { hooks++; };
      compare('custom callback', 2, 2);
      delete b.onBeforeRender;
      material.transparent = true;
      material.opacity = .65;
      compare('transparent sorting', 2, 2);
      material.transparent = false;
      material.opacity = 1;
      const previous = compare('eligible again', 2, 1);
      material.color.setRGB(.55, .85, 1);
      map.offset.x = .21;
      const repaint = compare('shared pigment and UV transform', 2, 1);
      const colors = a.geometry.attributes.color;
      colors.array.fill(.24);
      colors.needsUpdate = true;
      const edit = compare('edited source colors', 2, 2);
      handle.dispose();
      handle = grouped.batchMeshes(meshes);
      compare('rebuild with edited attributes', 2, 1);
      a.geometry.dispose();
      compare('source disposal', 2, 2);
      handle.dispose();

      // Three colored layers share a batch. An unregistered gray layer
      // crosses the others as they fade, splitting the sorted alpha pass.
      parent.visible = false;
      const paint = new AF.MeshStandardMaterial({side:AF.DoubleSide, vertexColors:true});
      const layers = [[1,0,0], [0,1,0], [0,0,1], [.3,.3,.3]].map((rgb, i) => {
        const geometry = new AF.PlaneGeometry(1.3, 1.3, i + 1, 1);
        const colors = new Float32Array(geometry.attributes.position.count * 3);
        for (let j = 0; j < colors.length; j += 3) colors.set(rgb, j);
        geometry.setAttribute('color', new AF.BufferAttribute(colors, 3));
        const layer = new AF.Mesh(geometry, paint);
        scene.add(layer);
        return layer;
      });
      const fading = grouped.batchMeshes(layers.slice(0, 3), {staticIndices:true, orderedAlpha:true});
      if (!fading) throw Error('Expected a static batch with ordered alpha');
      const gl = grouped.getContext(), uploads = [];
      const {bufferData, bufferSubData} = gl;
      for (const [name, original] of Object.entries({bufferData, bufferSubData})) {
        gl[name] = function(target, ...args) {
          if (target === gl.ELEMENT_ARRAY_BUFFER) uploads.push(name);
          return original.call(this, target, ...args);
        };
      }
      function overlap(label, depths, calls) {
        layers.forEach((layer, i) => { layer.position.z = depths[i]; });
        const pixels = compare(label, 4, calls);
        return pixels.slice(center, center + 3);
      }
      overlap('opaque layers before fading', [2,1,0,-1], 2);
      const initialUploads = uploads.splice(0);
      paint.transparent = true;
      paint.depthWrite = false;
      paint.opacity = .65;
      const frontBlue = overlap('alpha contiguous after gray', [0,1,2,-1], 2);
      const frontGreen = overlap('alpha blue, red, gray, green', [0,2,-1,1], extension ? 3 : 4);
      const frontRed = overlap('alpha green, blue, gray, red', [2,-1,0,1], 3);
      const depthOrder = [frontRed, frontGreen, frontBlue].every((pixel, i) =>
        pixel[i] > pixel[(i + 1) % 3] + 30 && pixel[i] > pixel[(i + 2) % 3] + 30);
      Object.assign(gl, {bufferData, bufferSubData});
      fading.dispose();
      const sided = new AF.MeshBasicMaterial({transparent:true, opacity:.65, depthWrite:false, vertexColors:true});
      for (const layer of layers) layer.material = sided;
      const decals = grouped.batchMeshes(layers.slice(0, 3), {staticIndices:true, orderedAlpha:true, matchWinding:true});
      if (!decals) throw Error('Expected single-sided ranges');
      overlap('one-sided overlapping decals', [0,1,2,3], 2);
      layers[0].scale.x = layers[1].scale.x = -1;
      overlap('two mirrored decals then a regular decal', [0,1,2,3], 3);
      layers[2].scale.x = -1;
      overlap('a mirrored run followed by a regular draw', [0,1,2,3], 2);
      decals.dispose();
      sided.dispose();
      for (const layer of layers) {
        layer.removeFromParent();
        layer.geometry.dispose();
      }
      paint.dispose();
      parent.visible = true;
      const active = grouped.batchMeshes(meshes);
      compare('re-register retained sources', 2, 1);
      grouped.dispose();
      active.dispose();
      separate.dispose();
      map.dispose();
      material.dispose();
      for (const mesh of meshes) mesh.geometry.dispose();
      return { rows, hooks, prepass, initialUploads, uploads, depthOrder,
        motion: changed(first, motion), recolor: changed(previous, repaint), edit: changed(repaint, edit),
        fixedRedWins: fixedRed[center] > fixedRed[center + 1] + 30,
        fixedGreenWins: fixedGreen[center + 1] > fixedGreen[center] + 30,
        redWins: red[center] > red[center + 1] + 30, greenWins: green[center + 1] > green[center] + 30,
        disposed: grouped.batchMeshes(meshes) === null, memory: grouped.info.memory, programs: grouped.info.programs.length };
    });
    assert.deepEqual(failures, []);
    for (const row of result.rows) {
      assert.equal(row.changed, 0, row.label + ' changed pixels');
      assert(row.coverage > 200, row.label + ' has insufficient visible geometry');
      assert.equal(row.separate, row.expectedSeparate, row.label);
      assert.equal(row.grouped, row.expectedGrouped, row.label);
      assert.equal(row.triangles, row.originalTriangles, row.label);
    }
    assert.equal(result.hooks, 2);
    assert.deepEqual(result.initialUploads, ['bufferData', 'bufferData'], 'one batch and one separate index buffer');
    assert.deepEqual(result.uploads, [], 'fading and depth changes must reuse the existing index buffers');
    assert(result.depthOrder, 'each front layer must dominate the overlapping center');
    assert.equal(result.prepass.calls, result.prepass.expected);
    assert.equal(result.prepass.triangles, 12);
    assert.equal(result.prepass.triangles, result.prepass.expectedTriangles);
    assert(result.fixedRedWins && result.fixedGreenWins);
    for (const key of ['motion', 'recolor', 'edit', 'redWins', 'greenWins', 'disposed']) assert(result[key], key);
    assert.deepEqual(result.memory, { geometries: 0, textures: 0 });
    assert.equal(result.programs, 0);
  } finally {
    await browser.close();
  }
});
