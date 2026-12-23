import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('subimages retain adjacent texels and octahedral directions agree across CPU and GPU', {timeout: 60000}, async t => {
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const browser = await ({chromium, edge: chromium, firefox, webkit})[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
  try {
    const page = await browser.newPage({serviceWorkers: 'block'});
    const errors = [], origin = 'http://127.0.0.1:4194';
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({body: '<!doctype html><title>Texture</title>', contentType: 'text/html'});
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      return route.fulfill({body: await readFile(new URL('..' + url.pathname, import.meta.url)), contentType: 'text/javascript'});
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(async () => {
      const A = await import('/src/engine/index.js');
      const canvas = document.createElement('canvas');
      canvas.width = 2;
      canvas.height = 1;
      const renderer = new A.AfterframeRenderer({canvas, antialias: false});
      const gl = renderer.getContext(), calls = [];
      const full = gl.texImage2D, update = gl.texSubImage2D;
      gl.texImage2D = function(...args) { calls.push(['full']); return full.apply(this, args); };
      gl.texSubImage2D = function(...args) {
        calls.push(['rect', ...args.slice(2, 6), gl.getParameter(gl.UNPACK_ROW_LENGTH), args[9]]);
        return update.apply(this, args);
      };

      // Start from a nonzero byte offset. The region ends on the last texel,
      // and is narrower than the backing image, so a packed-row copy is wrong.
      const width = 7, height = 5;
      const data = new Uint8Array(width * height * 4 + 12).subarray(9, -3);
      for (let i = 0; i < data.length; i++) data[i] = i + 1;
      const tex = new A.DataTexture(data, width, height);
      const fb = gl.createFramebuffer();
      const pixels = new Uint8Array(data.length);
      const samples = [];
      function read() {
        renderer.initTexture(tex);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('Unreadable color texture');
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        samples.push({equal: pixels.every((v, i) => v === data[i]), stride: gl.getParameter(gl.UNPACK_ROW_LENGTH), error: gl.getError()});
      }
      read();
      for (let y = 2; y < height; y++) for (let x = 4; x < width; x++) {
        data.set([20 * x, 38 * y, x + y, 255], 4 * (y * width + x));
      }
      tex.updateRegion(4, 2, 3, 3);
      read();
      read();
      data[0] = 244;
      tex.updateRegion(0, 0, 1, 1);
      data[16] = 78;
      tex.updateRegion(4, 0, 1, 1);
      read();
      gl.deleteFramebuffer(fb);
      tex.dispose();
      gl.texImage2D = full;
      gl.texSubImage2D = update;

      const direction = new Float32Array(3), packed = new Float32Array(2);
      const material = new A.ShaderMaterial({
        uniforms: {direction: {value: direction}, packedDirection: {value: packed}},
        vertexShader: 'void main() { gl_Position = vec4(position.xy, 0., 1.); }',
        fragmentShader: `#include <octahedral>
          uniform vec3 direction;
          uniform vec2 packedDirection;
          void main() {
            vec3 result = gl_FragCoord.x < 1.
              ? vec3(afOctEncode(direction), 0.) : afOctDecode(packedDirection);
            gl_FragColor = vec4(.5 * result + .5, 1.);
          }`
      });
      const scene = new A.Scene(), camera = new A.OrthographicCamera(-1, 1, 1, -1, .1, 10);
      camera.position.z = 2;
      const mesh = new A.Mesh(new A.PlaneGeometry(2, 2), material);
      scene.add(mesh);
      const directions = [[0, 0, 1], [0, 0, -1], [-0, -0, -1], [1, 0, 0], [0, -1, 0],
        [0, 3, -4], [-3, 0, -4], [1, -2, 3], [-5, 6, -7], [1, 2, -.001], [-1, 2, .001],
        [1e-32, -2e-32, 3e-32], [-1e-32, 2e-32, -3e-32]];
      let maxError = 0;
      for (const d of directions) {
        direction.set(d);
        A.encodeOctahedral(...d, packed);
        renderer.render(scene, camera);
        gl.readPixels(0, 0, 2, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const length = Math.hypot(...d);
        const expected = [...packed, 0, 1, ...d.map(c => c / length), 1];
        for (let i = 0; i < 8; i++) {
          const expectedByte = Math.round((expected[i] + 1) * 127.5);
          maxError = Math.max(maxError, Math.abs(expectedByte - pixels[i]));
        }
      }
      mesh.geometry.dispose();
      material.dispose();
      renderer.dispose();
      return {calls, samples, directions: directions.length, maxError, error: gl.getError()};
    });
    t.diagnostic(JSON.stringify(result));
    assert.deepEqual(result.calls, [['full'], ['rect', 4, 2, 3, 3, 7, 72], ['full']]);
    assert.equal(result.samples.length, 4);
    for (const row of result.samples) assert.deepEqual(row, {equal: true, stride: 0, error: 0});
    assert.ok(result.maxError <= 1, 'encoded UV or decoded direction exceeded one color step');
    assert.equal(result.error, 0);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
