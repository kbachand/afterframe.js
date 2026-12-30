import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {HalfFloatType, WebGLRenderTarget} from '../src/engine/index.js';

test('linear glass capture is opt-in and survives target cloning', () => {
  assert.equal(new WebGLRenderTarget().reuseOpaque, false);
  const target = new WebGLRenderTarget(64, 32, {type: HalfFloatType, reuseOpaque: true});
  assert.equal(target.clone().reuseOpaque, true);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('linear glass reads opaque color once and keeps depth, including after resize', {timeout:90000}, async t => {
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const browser = await ({chromium, edge:chromium, firefox, webkit})[name].launch(name === 'edge' ? {channel:'msedge'} : {});
  try {
    const page = await browser.newPage(), origin = 'http://127.0.0.1:4198';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({body:'<!doctype html>', contentType:'text/html'});
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      return route.fulfill({body:await readFile(new URL('..' + url.pathname, import.meta.url)), contentType:'text/javascript'});
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(async () => {
      const A = await import('/src/engine/index.js');
      const gl = document.createElement('canvas').getContext('webgl2', {antialias:false});
      if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) return null;
      const renderer = new A.AfterframeRenderer({context:gl}), scene = new A.Scene();
      const camera = new A.OrthographicCamera(-1, 1, 1, -1, .1, 20);
      camera.position.z = 4;
      const plane = new A.PlaneGeometry(2, 2);
      const red = new A.MeshBasicMaterial({color:0xff0000});
      const back = new A.Mesh(plane, red);
      const front = new A.Mesh(plane, new A.MeshBasicMaterial({color:0x00ff00}));
      front.position.set(-.75, 0, 1);
      front.scale.x = .25;
      const glass = new A.Mesh(plane, new A.MeshPhysicalMaterial({color:0xffffff, transmission:.85, roughness:.1}));
      glass.position.z = .5;
      scene.add(back, front, glass);
      const output = new A.OutputPass();
      output.renderToScreen = true;
      const reports = [];
      let blits = 0;
      const blit = gl.blitFramebuffer.bind(gl);
      gl.blitFramebuffer = (...args) => { blits++; blit(...args); };
      for (const samples of [0, 4]) {
        const target = new A.WebGLRenderTarget(1, 1, {type:A.HalfFloatType, samples, depthTexture:new A.DepthTexture(1,1)});
        function draw(reuse) {
          target.reuseOpaque = reuse;
          renderer.setRenderTarget(target);
          const actualSamples = gl.getParameter(gl.SAMPLES);
          blits = 0;
          renderer.render(scene, camera);
          const calls = renderer.info.render.calls, copies = blits;
          output.render(renderer, null, target);
          const pixels = new Uint8Array(target.width * target.height * 4);
          gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          if (gl.getError() !== gl.NO_ERROR) throw Error('GL error during capture');
          return {calls, copies, pixels, actualSamples};
        }
        for (const size of [64, 100]) {
          renderer.setSize(size,size);
          target.setSize(size,size);
          red.color.set(0xff0000);
          const before = draw(false), after = draw(true);
          const center = 4 * (size/2 + size*size/2);
          red.color.set(0x0000ff);
          const changed = draw(true);
          reports.push({samples:after.actualSamples, before:before.calls, after:after.calls, copies:after.copies,
            transmitted:after.pixels[center], refreshed:changed.pixels[center+2],
            foreground:changed.pixels[1], delta:after.pixels.reduce((d,x,i)=>Math.max(d,Math.abs(x-before.pixels[i])),0)});
        }
        const hook = glass.onBeforeRender;
        glass.onBeforeRender = () => { renderer.setRenderTarget(null); renderer.setRenderTarget(target); };
        if (draw(true).calls !== 5) throw Error('Glass hooks need separate capture storage');
        glass.onBeforeRender = hook;
        target.dispose();
      }
      const fallback = [];
      for (const target of [null, new A.WebGLRenderTarget(16,16,{reuseOpaque:true}),
        new A.WebGLRenderTarget(16,16,{type:A.HalfFloatType,depthBuffer:false,reuseOpaque:true}),
        new A.WebGLRenderTarget(1600,16,{type:A.HalfFloatType,reuseOpaque:true})]) {
        renderer.setRenderTarget(target);
        renderer.render(scene,camera);
        fallback.push(renderer.info.render.calls);
        renderer.setRenderTarget(null);
        target?.dispose();
      }
      output.dispose();
      renderer.dispose();
      return {reports, fallback, error:gl.getError(), textures:renderer.info.memory.textures};
    });
    if (!result) return t.skip('Floating-point WebGL 2 target unavailable');
    assert.equal(result.error, 0);
    assert.equal(result.textures, 0);
    t.diagnostic(JSON.stringify(result.reports));
    assert.deepEqual(result.fallback,[5,5,5,5]);
    for (const r of result.reports) {
      assert.equal(r.before, 5);
      assert.equal(r.after, 3);
      assert.equal(r.copies, 1);
      assert.ok(r.transmitted > 180 && r.refreshed > 180 && r.foreground > 245, JSON.stringify(r));
      assert.ok(r.delta <= 1, JSON.stringify(r));
    }
  } finally { await browser.close(); }
});
