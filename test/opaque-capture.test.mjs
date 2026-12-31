import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {DepthTexture, HalfFloatType, WebGLRenderTarget} from '../src/engine/index.js';
import {createTextureStore} from '../src/engine/texture_store.js';

test('linear glass capture is opt-in and survives target cloning', () => {
  assert.equal(new WebGLRenderTarget().reuseOpaque, false);
  const target = new WebGLRenderTarget(64, 32, {type: HalfFloatType, reuseOpaque: true});
  assert.equal(target.clone().reuseOpaque, true);
});

function sampleStore(options) {
  const events = [];
  let read, draw, frames = 0;
  const gl = {
    FRAMEBUFFER: 'both', READ_FRAMEBUFFER: 'read', DRAW_FRAMEBUFFER: 'draw', FRAMEBUFFER_COMPLETE: 1,
    COLOR_ATTACHMENT0: 'color', DEPTH_ATTACHMENT: 'depth', DEPTH_COMPONENT24: 24, DEPTH24_STENCIL8: 32,
    COLOR_BUFFER_BIT: 1, DEPTH_BUFFER_BIT: 2, RGBA16F: 16,
    getExtension: name => name === 'EXT_color_buffer_float' ? {} : null,
    getInternalformatParameter: () => [4], checkFramebufferStatus: () => 1,
    createTexture: () => ({}), createRenderbuffer: () => ({}), createFramebuffer: () => ++frames,
    activeTexture() {}, bindTexture() {}, texImage2D() {}, texParameteri() {}, framebufferTexture2D() {},
    bindRenderbuffer() {}, renderbufferStorageMultisample() {}, framebufferRenderbuffer() {}, viewport() {},
    bindFramebuffer(which, handle) {
      if (which !== this.DRAW_FRAMEBUFFER) read = handle;
      if (which !== this.READ_FRAMEBUFFER) draw = handle;
    },
    blitFramebuffer(...args) { events.push(['blit', read, draw, args[8]]); },
    invalidateFramebuffer(which, slots) { events.push(['discard', which, read, slots]); }
  };
  const store = createTextureStore(gl, {memory:{}}, {maxTextureSize:256, maxRenderbufferSize:256, maxSamples:4});
  const target = new WebGLRenderTarget(64, 32, {type:HalfFloatType, samples:4, ...options});
  store.target(target);
  return {gl, store, target, events};
}

test('discardSamples keeps the opaque snapshot intact and releases only the final MSAA source', () => {
  const {store, target, events} = sampleStore({discardSamples:true, reuseOpaque:true, depthTexture:new DepthTexture(64,32)});
  assert.equal(target.clone().discardSamples, true);
  assert.equal(store.canCapture(target), true);
  assert.equal(store.captureColor(target), target.texture);
  store.target(target);
  assert.deepEqual(events, [['blit', 2, 1, 1]]);
  store.target(null);
  assert.deepEqual(events.slice(1), [['blit', 2, 1, 3], ['discard', 'read', 2, ['color','depth']]]);
});

test('discardSamples respects actual attachments, sample fallback, opt-in and failed blits', () => {
  assert.equal(new WebGLRenderTarget().discardSamples, false);
  for (const options of [{}, {discardSamples:true, stencilBuffer:true}, {discardSamples:true, samples:2, depthBuffer:false}]) {
    const {store, events} = sampleStore(options);
    store.target(null);
    assert.deepEqual(events, options.samples === 2 ? [] : [['blit', 2, 1, 1]]);
  }
  for (const depthBuffer of [false, true]) {
    const {store, events} = sampleStore({discardSamples:true, depthBuffer});
    store.target(null);
    assert.deepEqual(events, [['blit', 2, 1, 1], ['discard', 'read', 2, depthBuffer ? ['color','depth'] : ['color']]]);
  }
  const {gl, store, events} = sampleStore({discardSamples:true});
  gl.blitFramebuffer = () => { throw new Error('blit failed'); };
  assert.throws(() => store.target(null), /blit failed/);
  assert.deepEqual(events, []);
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
        function draw(reuse, discard = false) {
          target.reuseOpaque = reuse;
          target.discardSamples = discard;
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
          const before = draw(false), after = draw(true, true);
          const center = 4 * (size/2 + size*size/2);
          red.color.set(0x0000ff);
          const changed = draw(true, true);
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
      // The separate capture can skip a small opaque mesh to one side.
      // The screen pass always draws it, and moving the glass over it
      // must restore it to the capture on that same frame.
      plane.computeBoundingBox();
      front.position.z = .25;
      front.scale.set(.10, .10, 1);
      glass.scale.set(.18, .18, 1);
      for (const [x, expected] of [[.5,4],[-.75,5],[.5,4]]) {
        glass.position.x = x;
        const images = [];
        for (const bounded of [false, true]) {
          glass.material.boundTransmission = bounded;
          renderer.render(scene, camera);
          if (renderer.info.render.calls !== (bounded ? expected : 5)) throw Error('Unexpected glass draw count');
          const pixels = new Uint8Array(100 * 100 * 4);
          gl.readPixels(0,0,100,100,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
          images.push(pixels);
        }
        if (!images[0].every((v,i)=>images[1][i]===v)) throw Error('Glass bounds changed visible pixels');
      }
      front.onBeforeRender = () => {};
      renderer.render(scene, camera);
      if (renderer.info.render.calls !== 5) throw Error('A draw hook must keep the full capture');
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
