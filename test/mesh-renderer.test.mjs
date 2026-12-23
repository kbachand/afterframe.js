import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createMeshRenderer } from '../src/mesh-renderer.mjs';

const points = new Float32Array([1,0,0, -1,0,0, 0,1,0, 0,-1,0, 0,0,1, 0,0,-1]);
const mesh = {
  positions: points, normals: points,
  indices: new Uint16Array([4,0,2, 4,2,1, 4,1,3, 4,3,0, 5,2,0, 5,1,2, 5,3,1, 5,0,3])
};
const transform = [2,0,0,0, 0,4,0,0, 0,0,.5,0, 1,2,3,1];

function fixture() {
  const canvas = Object.assign(new EventTarget(), { width: 800, height: 400 });
  const uploads = [], draws = [], deleted = [], divisors = [], uniforms = {};
  const gl = {
    TRIANGLES: 4, UNSIGNED_SHORT: 5123, UNSIGNED_INT: 5125, ARRAY_BUFFER: 34962, ELEMENT_ARRAY_BUFFER: 34963,
    get drawingBufferWidth() { return canvas.width; }, get drawingBufferHeight() { return canvas.height; },
    isContextLost: () => false,
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true, deleteShader() {},
    createProgram: () => ({}), attachShader() {}, detachShader() {}, linkProgram() {}, getProgramParameter: () => true,
    createVertexArray: () => ({}), bindVertexArray() {}, createBuffer: () => ({}), bindBuffer() {},
    deleteProgram: obj => deleted.push(obj), deleteBuffer: obj => deleted.push(obj), deleteVertexArray: obj => deleted.push(obj),
    bufferData: (_, data) => uploads.push(['allocate', data.slice(), 0, data]),
    bufferSubData: (_, offset, data, from = 0, length = data.length) =>
      uploads.push(['update', data.slice(from, from + length), offset, data]),
    enableVertexAttribArray() {}, vertexAttribPointer() {}, vertexAttribDivisor: (...args) => divisors.push(args),
    enable() {}, clearColor() {}, viewport() {}, clear() {}, useProgram() {},
    getUniformLocation: (_, key) => key,
    uniform3fv: (key, value) => { uniforms[key] = [...value]; },
    uniformMatrix3fv: (key, _, value) => { uniforms[key] = [...value]; },
    uniform4f: (key, ...values) => { uniforms[key] = values; },
    uniform2f: (key, ...values) => { uniforms[key] = values; },
    drawElementsInstanced: (...args) => draws.push(args)
  };
  canvas.getContext = () => gl;
  return { canvas, uploads, draws, deleted, divisors, uniforms };
}

test('uploads one mesh, corrects nonuniform normal scales and draws all instances at once', () => {
  const { canvas, uploads, draws, divisors, uniforms } = fixture();
  const renderer = createMeshRenderer(canvas, { ...mesh, instances: new Float32Array([...transform, ...transform]) });
  assert.equal(renderer.instanceCount, 2);
  assert.deepEqual([...uploads[3][1].slice(16, 25)], [.5, 0, 0, 0, .25, 0, 0, 0, 2]);
  assert.deepEqual(divisors, [2, 3, 4, 5, 6, 7, 8].map(i => [i, 1]));
  assert(renderer.draw({ material: { metallic: .82 }, camera: { fov: 90 } }));
  assert.deepEqual(draws, [[4, 24, 5123, 0, 2]]);
  assert.deepEqual(uniforms.finish, [.82, .45]);
  assert(Math.abs(uniforms.projection[0] - .5) < 1e-6);
  assert(renderer.draw());
  assert.deepEqual(uniforms.finish, [0, .45]);
  assert.equal(uploads.length, 4);
});

test('updates instance storage on demand and restores the latest matrices after a loss', () => {
  const { canvas, uploads, draws, deleted } = fixture();
  let invalidations = 0;
  const renderer = createMeshRenderer(canvas, { ...mesh, indices: new Uint32Array(mesh.indices), invalidate: () => invalidations++ });
  renderer.setInstances(new Float32Array(transform));
  assert.equal(uploads.length, 4);
  renderer.draw();
  assert.equal(uploads.at(-1)[0], 'update');
  assert.deepEqual(draws.at(-1), [4, 24, 5125, 0, 1]);
  renderer.setInstances(new Float32Array([...transform, ...transform]));
  renderer.draw();
  assert.equal(uploads.at(-1)[0], 'allocate');
  canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  renderer.setInstances(new Float32Array(transform));
  assert.equal(renderer.draw(), false);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(invalidations, 3);
  assert.equal(uploads.at(-1)[1].length, 25);
  assert(renderer.draw());
  renderer.dispose();
  renderer.dispose();
  assert.equal(deleted.length, 6);
  assert.equal(renderer.draw(), false);
  assert.equal(renderer.setInstances(new Float32Array(transform)), false);
});

test('rejects invalid geometry, perspective and shading inputs without losing the last good state', () => {
  const { canvas } = fixture();
  for (const bad of [
    { positions: [] }, { normals: new Float32Array(points.length) }, { indices: new Uint16Array([6, 2, 0]) },
    { indices: new Uint16Array([1, 2]) }, { instances: new Float32Array(16) }, { camera: { near: 5, far: 2 } },
    { camera: { up: [0, 0, 1] } }, { material: { baseColor: [2, 1, 0] } }, { light: { direction: [0, 0, 0] } }
  ]) assert.throws(() => createMeshRenderer(canvas, { ...mesh, ...bad }));
  const renderer = createMeshRenderer(canvas, mesh);
  assert.throws(() => renderer.setInstances(new Float32Array([...transform.slice(0, 8), 0,0,0,0, 1,2,3,1])), /invertible/);
  assert.throws(() => renderer.draw({ camera: { fov: 180 } }), RangeError);
  assert.throws(() => renderer.draw({ material: { roughness: NaN } }), RangeError);
  assert(renderer.draw());
});

const translated = x => [...transform.slice(0, 12), x, 0, 0, 1];
const batch = (...xs) => new Float32Array(xs.flatMap(translated));

test('snapshots edits, joins overlapping runs, and uploads only changed records on draw', () => {
  const { canvas, uploads, draws } = fixture();
  let invalidations = 0;
  const renderer = createMeshRenderer(canvas, {
    ...mesh, instances: batch(0, 1, 2, 3, 4, 5, 6), invalidate: () => invalidations++
  });
  const source = uploads[3][3];
  assert.equal(renderer.updateInstances(2, batch(2, 3)), false);
  const edit = batch(20, 30);
  assert(renderer.updateInstances(2, edit));
  edit.fill(0);
  assert(renderer.updateInstances(6, batch(60)));
  assert(renderer.updateInstances(1, batch(10, 21)));
  assert(renderer.updateInstances(4, batch(40)));
  assert.equal(invalidations, 4);
  assert.equal(uploads.length, 4);
  assert(renderer.draw());
  assert.equal(draws.at(-1).at(-1), 7);
  assert.deepEqual(uploads.slice(4).map(([kind, data, offset]) => [kind, offset, data.byteLength]),
    [['update', 100, 400], ['update', 600, 100]]);
  assert.deepEqual([12, 37, 62, 87].map(j => uploads[4][1][j]), [10, 21, 30, 40]);
  assert.equal(uploads[5][1][12], 60);
  assert(renderer.setInstances(batch(0, 10, 21, 3, 40, 5, 60)));
  assert(renderer.draw());
  assert.equal(uploads.length, 7);
  assert.equal(uploads[6][2], 300);
  assert.equal(uploads[6][1].byteLength, 100);
  assert(uploads.slice(4).every(record => record[3] === source));
  assert(renderer.draw());
  assert.equal(uploads.length, 7);
});

test('invalid batches are atomic and recovery retains edits made before and during context loss', () => {
  const { canvas, uploads } = fixture();
  let invalidations = 0;
  const renderer = createMeshRenderer(canvas, {
    ...mesh, instances: batch(0, 1, 2, 3), invalidate: () => invalidations++
  });
  assert(renderer.updateInstances(0, batch(9)));
  for (const first of [-1, .5, 4, NaN]) assert.throws(() => renderer.updateInstances(first, batch(1)), /range/);
  assert.throws(() => renderer.updateInstances(3, batch(1, 2)), /range/);
  assert.throws(() => renderer.updateInstances(0, new Float32Array()), TypeError);
  assert.throws(() => renderer.updateInstances(0, batch(2, Infinity)), TypeError);
  const bad = batch(6, 7);
  bad[16] = 0;
  assert.throws(() => renderer.updateInstances(0, bad), /invertible/);
  bad[16] = 1e-40;
  assert.throws(() => renderer.updateInstances(0, bad), /Float32 range/);
  assert.equal(invalidations, 1);
  canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  assert(renderer.updateInstances(3, batch(8)));
  assert.equal(renderer.draw(), false);
  assert.equal(invalidations, 1);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(invalidations, 2);
  assert.deepEqual([12, 37, 62, 87].map(j => uploads.at(-1)[1][j]), [9, 1, 2, 8]);
  assert(renderer.draw());
  assert.equal(uploads.length, 8);
  renderer.dispose();
  assert.equal(renderer.updateInstances(0, batch(9)), false);
});

test('bounded sparse uploads reconstruct the exact batch including clean gaps and pending resizes', () => {
  const { canvas, uploads } = fixture();
  const xs = Array.from({ length: 64 }, (_, i) => i);
  const renderer = createMeshRenderer(canvas, { ...mesh, instances: batch(...xs) });
  const gpu = uploads[3][1].slice();
  for (const index of [48, 3, 24, 39, 0, 18, 6, 12, 57, 28, 33, 43, 63, 22, 53]) {
    xs[index] += 100;
    renderer.updateInstances(index, batch(xs[index]));
  }
  renderer.draw();
  assert.equal(uploads.length - 4, 8);
  for (const [kind, data, offset] of uploads.slice(4)) {
    assert.equal(kind, 'update');
    gpu.set(data, offset / 4);
  }
  assert.deepEqual(xs.map((_, i) => gpu[i * 25 + 12]), xs);
  renderer.setInstances(batch(12, 13));
  renderer.updateInstances(1, batch(15));
  renderer.draw();
  assert.equal(uploads.at(-1)[0], 'allocate');
  assert.equal(uploads.at(-1)[1].length, 50);
  assert.equal(uploads.at(-1)[1][37], 15);
  renderer.setInstances(batch(1, 2, 3));
  renderer.setInstances(batch(8, 9));
  renderer.draw();
  assert.equal(uploads.at(-1)[0], 'update');
  assert.equal(uploads.at(-1)[1][37], 9);
});

test('a sheared reflected transform preserves normal and tangent orthogonality after a partial edit', () => {
  const { canvas, uploads } = fixture();
  const renderer = createMeshRenderer(canvas, { ...mesh, instances: batch(0, 1) });
  const matrix = new Float32Array([-2,1,0,0, 1,3,1,0, 0,2,4,0, 5,6,7,1]);
  renderer.updateInstances(1, matrix);
  renderer.draw();
  const record = uploads.at(-1)[1];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let dot = 0;
    for (let k = 0; k < 3; k++) dot += record[4 * i + k] * record[16 + 3 * j + k];
    assert(Math.abs(dot - Number(i === j)) < 1e-6);
  }
});

// Opt in with a local Playwright install. Intercept runtime module requests so
// this test needs neither a server nor an external network connection.
if (process.env.AFTERFRAME_PLAYWRIGHT_ROOT) test('WebGL 2 paints distinct instances and responds to light and camera changes', async () => {
  const { chromium, firefox, webkit } = createRequire(resolve(process.env.AFTERFRAME_PLAYWRIGHT_ROOT, 'package.json'))('playwright');
  const engine = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = { edge: chromium, chromium, firefox, webkit };
  assert(Object.hasOwn(engines, engine));
  const browser = await engines[engine].launch(engine === 'edge' ? { channel: 'msedge' } : {});
  try {
    const page = await browser.newPage();
    await page.route('**/*', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><canvas></canvas>' });
      if (!/^\/[a-z0-9-]+\.mjs$/.test(path)) return route.abort();
      return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../src' + path, import.meta.url)) });
    });
    await page.goto('http://127.0.0.1:4178/');
    const result = await page.evaluate(async ({ positions, indices }) => {
      const { createMeshRenderer } = await import('/mesh-renderer.mjs');
      const canvas = document.querySelector('canvas');
      const matrix = x => [.65,0,0,0, 0,.65,0,0, 0,0,.65,0, x,0,0,1];
      const errors = [];
      const renderer = createMeshRenderer(canvas, {
        positions: new Float32Array(positions), normals: new Float32Array(positions), indices: new Uint16Array(indices),
        instances: new Float32Array([...matrix(-1), ...matrix(1)]),
        onState(state, error) { if (error) errors.push(error.message); }
      });
      renderer.resize(320, 160);
      const gl = canvas.getContext('webgl2');
      function capture(options) {
        if (!renderer.draw(options)) throw new Error(errors.join('\n') || renderer.state);
        const pixels = new Uint8Array(320 * 160 * 4);
        gl.readPixels(0, 0, 320, 160, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        if (gl.getError()) throw new Error('WebGL readback failed');
        return pixels;
      }
      const first = capture();
      const changed = next => first.reduce((n, v, i) => n + Number(Math.abs(v - next[i]) > 5), 0);
      const light = changed(capture({ light: { direction: [-2, 1, 0] } }));
      const finish = changed(capture({ material: { metallic: 1, roughness: .9 } }));
      const camera = changed(capture({ camera: { eye: [2, 1, 4] } }));
      const row = (data, x) => data[(80 * 320 + x) * 4];
      const pair = [112, 160, 208].map(x => row(first, x));
      renderer.updateInstances(1, new Float32Array(matrix(0)));
      const moved = capture();
      const partial = [112, 160, 208].map(x => row(moved, x));
      renderer.setInstances(new Float32Array(matrix(0)));
      const center = row(capture(), 160);
      renderer.dispose();
      return { pair, partial, center, light, finish, camera };
    }, { positions: [...points], indices: [...mesh.indices] });
    const { pair, center, light, finish, camera } = result;
    assert(pair[0] > 50 && pair[1] < 15 && pair[2] > 50 && center > 50, JSON.stringify(result));
    assert(result.partial[0] === pair[0] && result.partial[1] > 50 && result.partial[2] < 15, JSON.stringify(result));
    assert(light > 500 && finish > 500 && camera > 500, JSON.stringify(result));
  } finally {
    await browser.close();
  }
});
