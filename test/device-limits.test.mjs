import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AfterframeRenderer, DataTexture, WebGLRenderTarget } from '../src/engine/index.js';
import { createTextureStore } from '../src/engine/texture_store.js';

function context() {
  const limits = { view: [512, 256], texture: 4096, buffer: 1024, samples: 0, anisotropy: 8 };
  const queries = [], settings = [], viewports = [];
  const gl = {
    canvas: Object.assign(new EventTarget(), { width: 160, height: 90 }),
    MAX_VIEWPORT_DIMS: 'view', MAX_TEXTURE_SIZE: 'texture', MAX_RENDERBUFFER_SIZE: 'buffer', MAX_SAMPLES: 'samples',
    FRAMEBUFFER_COMPLETE: 0x8cd5, TEXTURE0: 0x84c0,
    getParameter(key) { queries.push(key); return limits[key]; },
    getExtension(name) {
      if (name !== 'EXT_texture_filter_anisotropic') return null;
      queries.push('extension');
      return limits.anisotropy ? { MAX_TEXTURE_MAX_ANISOTROPY_EXT: 'anisotropy', TEXTURE_MAX_ANISOTROPY_EXT: 1 } : null;
    },
    getSupportedExtensions: () => [], getShaderPrecisionFormat: () => ({ precision: 23 }),
    isContextLost: () => false, drawArraysInstanced() {}, depthFunc() {},
    createTexture: () => ({}), deleteTexture() {}, activeTexture() {}, bindTexture() {},
    pixelStorei() {}, texImage2D() {}, texParameteri() {}, texParameterf(_, key, value) { settings.push(value); },
    createFramebuffer: () => ({}), deleteFramebuffer() {}, bindFramebuffer() {}, framebufferTexture2D() {},
    checkFramebufferStatus() { return this.FRAMEBUFFER_COMPLETE; }, bindRenderbuffer() {},
    viewport(x, y, width, height) { viewports.push([width, height]); }
  };
  return { gl, limits, queries, settings, viewports };
}

test('renderer shares one set of raw limits without changing the serialized drawing profile', () => {
  const { gl, queries, settings, viewports } = context();
  const renderer = new AfterframeRenderer({ context: gl });
  assert.equal(renderer.profile.maxWidth, 512);
  assert.equal(renderer.profile.maxHeight, 256);
  assert.equal(renderer.capabilities.maxTextureSize, 512);
  const serialized = JSON.parse(JSON.stringify(renderer.profile));
  assert(!('maxTextureSize' in serialized));
  assert(!('maxRenderbufferSize' in serialized));
  // A texture can exceed the viewport and renderbuffer limit. An attachment
  // must respect both storage limits, even on a zero-sample device.
  const texture = new DataTexture(new Uint8Array(2048 * 4), 2048, 1);
  texture.anisotropy = 32;
  renderer.initTexture(texture);
  assert.equal(settings.at(-1), 8);
  const target = new WebGLRenderTarget(1800, 900, { depthBuffer: false, samples: 4 });
  renderer.setRenderTarget(target);
  assert.deepEqual(viewports.at(-1), [1024, 900]);
  for (let i = 0; i < 5; i++) assert.equal(renderer.capabilities.getMaxAnisotropy(), 8);
  assert.deepEqual(queries.sort(), ['anisotropy', 'buffer', 'extension', 'samples', 'texture', 'view']);
  renderer.dispose();
});

test('restoration re-reads limits and respects a missing anisotropy extension', () => {
  const { gl, limits, queries } = context();
  const renderer = new AfterframeRenderer({ context: gl });
  const initial = renderer.profile;
  gl.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  Object.assign(limits, { texture: 128, samples: 2, anisotropy: null });
  queries.length = 0;
  gl.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.notEqual(renderer.profile, initial);
  assert.equal(renderer.capabilities.maxTextureSize, 128);
  assert.equal(renderer.capabilities.maxSamples, 2);
  assert.equal(renderer.capabilities.getMaxAnisotropy(), 1);
  assert.throws(() => renderer.initTexture(new DataTexture(null, 129, 1)), /texture size/);
  assert.deepEqual(queries.sort(), ['buffer', 'extension', 'samples', 'texture', 'view']);
  renderer.dispose();
});

test('standalone texture stores still obtain their own limits without a renderer profile', () => {
  const { gl, queries } = context();
  const store = createTextureStore(gl, { memory: {} });
  assert.throws(() => store.bind(new DataTexture(null, 4097, 1)), /texture size/);
  assert.deepEqual(queries.sort(), ['anisotropy', 'buffer', 'extension', 'samples', 'texture']);
  store.dispose();
});

test('one sizing pass applies the requested ratio to the new viewport and preserves CSS', () => {
  const {gl, viewports} = context(), renderer = new AfterframeRenderer({context:gl,limitPixels:true});
  gl.canvas.style={width:'100%',height:'auto'};
  renderer.setDrawingBufferSize(250,100,2);
  assert.deepEqual(viewports, [[500,200]]);
  assert.deepEqual(gl.canvas.style,{width:'100%',height:'auto'});
  assert.equal(renderer.getPixelRatio(),2);
  assert.equal(renderer.width,250);
  renderer.setDrawingBufferSize(1024,512,3);
  assert.deepEqual(viewports.at(-1),[512,256]);
  for(const args of [[0,1,1],[1,NaN,1],[1,1,-1],[1,1,Infinity],[1e300,1e300,1]]){
    assert.throws(()=>renderer.setDrawingBufferSize(...args),RangeError);
  }
  assert.equal(renderer.getPixelRatio(),3);
  assert.equal(renderer.width,1024);
  assert.equal(viewports.length,2);
  renderer.dispose();
});
