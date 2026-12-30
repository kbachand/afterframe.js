import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('finite point sources and filtered softbox reflections redistribute a glint in one draw', {timeout: 60000}, async t => {
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const browser = await ({chromium, edge: chromium, firefox, webkit})[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
  try {
    const page = await browser.newPage(), origin = 'http://127.0.0.1:4197';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({body: '<!doctype html>', contentType: 'text/html'});
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      return route.fulfill({body: await readFile(new URL('..' + url.pathname, import.meta.url)), contentType: 'text/javascript'});
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(async () => {
      const A = await import('/src/engine/index.js');
      const renderer = new A.AfterframeRenderer({antialias: false});
      const gl = renderer.getContext(), scene = new A.Scene();
      const camera = new A.OrthographicCamera(-1.25, 1.25, 1.25, -1.25, .1, 100);
      camera.position.z = 40;
      const size = 128;
      renderer.setRenderTarget(new A.WebGLRenderTarget(size, size));
      const material = new A.MeshPhysicalMaterial({color: 0, roughness: .235, envMapIntensity: 0});
      const sphere = new A.Mesh(new A.SphereGeometry(1, 96, 48), material);
      // Isolate the variable emitter in red. A coincident green point tests
      // that the finite-source shader leaves ordinary lights unaffected.
      const light = new A.PointLight(0xff0000, 2.5);
      const control = new A.PointLight(0x00ff00, 2.5);
      light.position.set(0, 0, 3);
      control.position.copy(light.position);
      scene.add(sphere, light, control);
      function frame() {
        renderer.render(scene, camera);
        if (renderer.info.render.calls !== 1) throw Error('Expected one draw');
        const pixels = new Uint8Array(size * size * 4);
        gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      }
      // Count the half-maximum footprint in pixels, using linear RGBA8.
      function profile(pixels) {
        let peak = 0, sum = 0, area = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          peak = Math.max(peak, pixels[i]);
          sum += pixels[i];
        }
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i] * 2 >= peak) area++;
        return {peak, area, sum};
      }
      const point = frame();
      light.sourceRadius = .2;
      const small = frame(), compiled = renderer.info.programs.length;
      light.sourceRadius = .4;
      const wide = frame();
      light.sourceRadius = 0;
      const restored = frame();
      const reused = renderer.info.programs.length === compiled;
      let controlError = 0;
      for (let i = 1; i < point.length; i += 4) {
        controlError = Math.max(controlError, Math.abs(point[i] - small[i]), Math.abs(point[i] - wide[i]));
      }
      // Leave only the analytic studio reflection on a smaller sphere, where
      // the projected width of a pixel significantly affects the highlight.
      light.visible = control.visible = false;
      material.envMapIntensity = 10;
      sphere.scale.setScalar(.5);
      const plain = frame();
      material.specularAA = true;
      const filtered = frame();
      return {points: [point, small, wide].map(profile), softbox: [plain, filtered].map(profile),
        controlError, restored: restored.every((value, i) => value === point[i]), reused, error: gl.getError()};
    });
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.error, 0);
    assert.ok(result.restored, 'returning to zero radius should restore the exact image');
    assert.ok(result.reused, 'resizing and disabling the light source should reuse the compiled programs');
    assert.ok(result.controlError <= 1, 'source radius must be local to one emitter');
    for (const sequence of [result.points, result.softbox]) {
      assert.ok(sequence[0].peak > 20 && sequence[0].peak < 255);
      for (let i = 1; i < sequence.length; i++) {
        const a = sequence[i - 1], b = sequence[i];
        assert.ok(b.peak < a.peak && b.peak > 0, 'the peak should soften without vanishing');
        assert.ok(b.area > a.area, 'the half-maximum footprint should expand');
        assert.ok(b.sum > .85 * a.sum && b.sum < 1.15 * a.sum, 'the total response should remain comparable');
      }
    }
  } finally {
    await browser.close();
  }
});
