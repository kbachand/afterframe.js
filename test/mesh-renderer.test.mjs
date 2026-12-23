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
    bufferData: (_, data) => uploads.push(['allocate', data]),
    bufferSubData: (_, offset, data) => uploads.push(['update', data, offset]),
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

// Opt in with a local Playwright install. Intercept both module requests so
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
      if (path !== '/mesh-renderer.mjs' && path !== '/webgl2.mjs') return route.abort();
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
      renderer.setInstances(new Float32Array(matrix(0)));
      const center = row(capture(), 160);
      renderer.dispose();
      return { pair, center, light, finish, camera };
    }, { positions: [...points], indices: [...mesh.indices] });
    const { pair, center, light, finish, camera } = result;
    assert(pair[0] > 50 && pair[1] < 15 && pair[2] > 50 && center > 50, JSON.stringify(result));
    assert(light > 500 && finish > 500 && camera > 500, JSON.stringify(result));
  } finally {
    await browser.close();
  }
});
