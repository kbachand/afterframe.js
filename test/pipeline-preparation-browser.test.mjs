import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('pipeline preparation preserves pixels and yields to the first real frame or target', {timeout: 60000}, async t => {
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = {chromium, edge: chromium, firefox, webkit};
  const browser = await engines[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
  try {
    const page = await browser.newPage({serviceWorkers: 'block'});
    const errors = [], origin = 'http://127.0.0.1:4192';
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({body: '<!doctype html><title>Pipeline preparation</title>', contentType: 'text/html'});
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      return route.fulfill({body: await readFile(new URL('..' + url.pathname, import.meta.url)), contentType: 'text/javascript'});
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(async () => {
      const A = await import('/src/engine/index.js');
      const width = 96, height = 48, renderers = [], order = [];
      function fixture(label) {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const gl = canvas.getContext('webgl2', {antialias: false});
        const draws = [], hooks = [];
        for (const key of ['drawElements', 'drawElementsInstanced']) {
          const draw = gl[key];
          gl[key] = function(mode, count, type, offset, instances) {
            draws.push([count, offset, instances ?? 1]);
            order.push(label);
            return draw.apply(this, arguments);
          };
        }
        const renderer = new A.AfterframeRenderer({canvas, context: gl});
        renderers.push(renderer);
        const scene = new A.Scene(), camera = new A.OrthographicCamera(-2, 2, 1, -1, .1, 10);
        camera.position.z = 3;
        const amber = new A.MeshBasicMaterial({color: 0xfca241});
        const teal = new A.MeshBasicMaterial({color: 0x28b7ad});
        // This object is first in draw order, but must never run application
        // callbacks while the user has not requested a frame.
        const custom = new A.Mesh(new A.PlaneGeometry(.7, .7), amber);
        custom.position.x = -1.5;
        custom.renderOrder = -1;
        custom.onBeforeRender = () => hooks.push('before');
        custom.onAfterRender = () => hooks.push('after');
        const geometry = new A.PlaneGeometry(.8, .8);
        geometry.clearGroups();
        geometry.addGroup(3, 3, 0);
        const triangle = new A.Mesh(geometry, [amber]);
        triangle.position.x = -.5;
        const pair = new A.InstancedMesh(new A.PlaneGeometry(.7, .7), teal, 2);
        pair.setMatrixAt(0, new A.Matrix4().makeTranslation(.5, 0, 0));
        pair.setMatrixAt(1, new A.Matrix4().makeTranslation(1.5, 0, 0));
        pair.renderOrder = 1;
        scene.add(custom, triangle, pair);
        function render() {
          renderer.render(scene, camera);
          const pixels = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          return pixels;
        }
        return {gl, renderer, scene, camera, draws, hooks, render};
      }
      try {
        const live = fixture('live'), warm = fixture('warm');
        const compile = f => f.renderer.compileAsync(f.scene, f.camera);
        await Promise.all([compile(live), compile(warm)]);
        // No timing assumptions. A real frame on the second context must fit
        // between the first submission and the continuation after its fence.
        const pending = warm.renderer.preparePipelines(warm.scene, warm.camera, {budgetMs: 1500});
        const expected = live.render();
        await pending;
        const work = warm.draws.slice(), before = warm.hooks.slice(), sequence = order.slice();
        const frame = warm.renderer.info.render.frame;
        const actual = warm.render();
        let different = 0, amber = 0, teal = 0;
        for (let i = 0; i < actual.length; i++) {
          if (expected[i] !== actual[i]) different++;
          if (i % 4 !== 0) continue;
          if (actual[i] > actual[i + 1]) amber++;
          if (actual[i] < actual[i + 1]) teal++;
        }
        const single = fixture('single');
        single.scene.remove(single.scene.children[2]);
        await compile(single);
        await single.renderer.preparePipelines(single.scene, single.camera);
        const solo = [single.renderer.info.programs.length, single.draws.length];
        single.render();
        solo.push(single.draws.length);
        const takeover = [], panels = [live, warm, single];
        for (const mode of ['target', 'frame', 'abort']) {
          const f = fixture(mode), cancel = new AbortController();
          panels.push(f);
          await compile(f);
          const steps = f.renderer.preparePipelineSteps(f.scene, f.camera, cancel.signal, performance.now() + 1500);
          const first = steps.next();
          if (first.done) throw Error('Expected a pending fence');
          const target = mode === 'target' ? new A.WebGLRenderTarget(16, 16) : null;
          if (target) f.renderer.setRenderTarget(target);
          if (mode === 'frame') f.render();
          if (mode === 'abort') cancel.abort();
          const count = f.draws.length;
          const completed = await first.value;
          const next = steps.next(completed);
          steps.return();
          const preserved = f.renderer.getRenderTarget() === target;
          if (target) { f.renderer.setRenderTarget(null); target.dispose(); }
          takeover.push({mode, completed, done: next.done, preserved, extra: f.draws.length - count, error: f.gl.getError()});
        }
        // Detached meshes can warm the target layout without rendering the rest
        // of the lit scene. A switch back to the canvas cancels the iterator.
        const detached = fixture('detached');
        const root = new A.Group();
        root.add(new A.Mesh(new A.PlaneGeometry(1, 1), new A.MeshBasicMaterial()));
        root.add(detached.scene.children[2]);
        const target = new A.WebGLRenderTarget(16, 16);
        detached.renderer.setRenderTarget(target);
        await detached.renderer.compileAsync(root, detached.camera, detached.scene);
        const steps = detached.renderer.preparePipelineSteps(detached.scene, detached.camera,
          undefined, performance.now()+1500, {root, target});
        if (steps.next().done || detached.draws.length!==1 || detached.draws[0][0]!==3) throw Error('No detached draw');
        detached.renderer.setRenderTarget(null);
        if (!steps.next().done || detached.draws.length!==1 || detached.hooks.length) throw Error('Drew after target change');
        target.dispose();
        if(detached.gl.getError() || detached.renderer.info.render.frame) throw Error('Detached target failed');
        const hooks = warm.hooks.slice();
        // Reuse all six real contexts. Browsers without timers should still
        // draw every chart, with no synthetic GPU measurement.
        const group = A.createCarbonGroup();
        let queries = 0, peak = 0;
        const fibers = panels.map(({gl}) => {
          const begin = gl.beginQuery;
          gl.beginQuery = function(...args) { queries++; return begin.apply(this, args); };
          return A.createCarbonFiber(gl, {group, maxScale: 1});
        });
        const start = panels.map(f => f.draws.length);
        let last;
        try {
          for (let i = 0; i < 12; i++) {
            last = await new Promise(resolve => requestAnimationFrame(resolve));
            queries = 0;
            panels.forEach((f, index) => {
              const fiber = fibers[index];
              if (!fiber.begin(last)) throw Error('Missed measurement');
              try { f.renderer.render(f.scene, f.camera); } finally { fiber.end(); }
            });
            peak = Math.max(peak, queries);
          }
          if (group.sample(last).active !== 6) throw Error('Missing panel');
        } finally { fibers.forEach(f => f.dispose()); }
        const panelDraws = panels.map((f, i) => f.draws.length - start[i]);
        const groupErrors = panels.map(f => f.gl.getError());
        return {peak, panelDraws, groupErrors, remaining: group.sample(last).active,
          solo, work, before, sequence, frame, hooks, different, amber, teal, takeover,
          errors: [live.gl.getError(), warm.gl.getError()]};
      } finally {
        for (const renderer of renderers) renderer.dispose();
      }
    });
    t.diagnostic(JSON.stringify(result));
    assert.deepEqual(result.solo, [1, 0, 2]);
    assert.equal(result.frame, 0);
    assert.ok(result.peak <= 2);
    assert.equal(result.remaining, 0);
    assert.deepEqual(result.panelDraws, [36, 36, 24, 36, 36, 36]);
    assert.deepEqual(result.groupErrors, [0, 0, 0, 0, 0, 0]);
    assert.deepEqual(result.before, []);
    assert.deepEqual(result.hooks, ['before', 'after']);
    assert.equal(result.work.length, 2);
    assert.equal(result.work[0][0], 3);
    assert(result.work[0][1] > 0, 'preserve the nonzero group start');
    assert.deepEqual(result.work[1], [3, 0, 2]);
    assert.deepEqual(result.sequence, ['warm', 'live', 'live', 'live', 'warm']);
    assert.equal(result.different, 0);
    assert(result.amber > 300 && result.teal > 300);
    assert.deepEqual(result.errors, [0, 0]);
    for (const row of result.takeover) {
      assert.equal(row.completed, row.mode !== 'abort');
      assert.equal(row.done, true);
      assert.equal(row.preserved, true);
      assert.equal(row.extra, 0);
      assert.equal(row.error, 0);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
