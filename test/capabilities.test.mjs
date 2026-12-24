import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectCapabilities, fitDrawingBuffer, detailPixelRatio } from '../src/capabilities.mjs';

const gl = {
  drawArraysInstanced() {}, isContextLost: () => false,
  MAX_VIEWPORT_DIMS: 'view', MAX_TEXTURE_SIZE: 'tex', MAX_RENDERBUFFER_SIZE: 'rb', MAX_SAMPLES: 'ms',
  getParameter: key => ({ view: [8192, 4096], tex: 8000, rb: 6000, ms: 4 })[key],
  getShaderPrecisionFormat: () => ({ precision: 23 }),
  getSupportedExtensions: () => ['EXT_color_buffer_float', 'KHR_parallel_shader_compile']
};
test('uses joint GPU limits and detects optional capabilities without enabling them', () => {
  const p = inspectCapabilities(gl, { navigator: { hardwareConcurrency: 16, gpu: {} }, Worker: class {},
    matchMedia: () => ({ matches: true }) });
  assert.deepEqual([p.maxWidth, p.maxHeight, p.maxSamples, p.workers], [6000, 4096, 4, 4]);
  assert.ok(p.reducedMotion && p.webGPUExposed && p.floatColor && p.parallelCompile && !p.gpuTimer);
  assert.ok(Object.isFrozen(p));
  assert.equal(p.memoryGiB, null);
});
test('reduced or unavailable host signals do not require a worker or an adapter', () => {
  const plain = inspectCapabilities({ ...gl, getSupportedExtensions: () => null }, {});
  assert.deepEqual([plain.workers, plain.threads, plain.gpuTimer], [0, null, false]);
  for (const navigator of [{ hardwareConcurrency: 2 }, { deviceMemory: 2, hardwareConcurrency: 16 }]) {
    const p = inspectCapabilities(gl, { navigator, Worker: class {} });
    assert.ok(p.compact && p.workers === 1 && p.pixelBudget < plain.pixelBudget);
  }
  assert.ok(inspectCapabilities({ ...gl, getShaderPrecisionFormat: () => null }, {}).compact);
  assert.throws(() => inspectCapabilities({ ...gl, isContextLost: () => true }), TypeError);
  assert.throws(() => inspectCapabilities({ ...gl, getParameter: () => [] }), /limits/);
});
test('clamps area, dimensions and extreme aspect ratios before allocation', () => {
  const p = { maxWidth: 1024, maxHeight: 512, pixelBudget: 64000 };
  assert.deepEqual(fitDrawingBuffer(p, 80, 50, 2), { width: 160, height: 100 });
  assert.deepEqual(fitDrawingBuffer(p, 1000, 10, 4), { width: 1024, height: 10 });
  for (const x of [0.01, 1, 16, 390, 1024, 16000, 1e9]) {
    for (const y of [0.05, 1, 844, 2000, 1e9]) {
      const { width, height } = fitDrawingBuffer(p, x, y, 3);
      assert.ok(width * height <= p.pixelBudget && width <= 1024 && height <= 512 && width >= 1 && height >= 1);
    }
  }
  for (const n of [0, -1, NaN, Infinity]) assert.throws(() => fitDrawingBuffer(p, 30, n), RangeError);
});

test('bounds HDR multi-pass surfaces by both working memory and hardware limits', async () => {
  const {planPassResolution} = await import('../src/capabilities.mjs');
  const small = inspectCapabilities(gl,{navigator:{hardwareConcurrency:2}});
  const large = inspectCapabilities(gl,{navigator:{hardwareConcurrency:12}});
  const a=planPassResolution(small,1920,1080,3,{samples:4});
  const b=planPassResolution(large,1920,1080,3,{samples:4});
  assert(a.width<b.width && a.height<b.height);
  for(const p of [a,b]){
    assert(p.attachmentBytes<=p.budgetBytes);
    assert(Math.abs(p.width/p.height-16/9)<.005);
  }
  assert.deepEqual(planPassResolution(small,375,640,1,{samples:0,glow:false}),{
    width:375,height:640,bytesPerPixel:12,attachmentBytes:2880000,budgetBytes:48*1024*1024
  });
  assert.throws(()=>planPassResolution(small,300,300,1,{samples:-1}),RangeError);
});

test('detail canvases keep native phone pixels and bound multisample storage on large displays', () => {
  for (const cores of [2,16]) {
    const profile = inspectCapabilities(gl,{navigator:{hardwareConcurrency:cores}});
    assert.equal(detailPixelRatio(profile,302,269,3),3);
    assert.equal(detailPixelRatio(profile,430,382,1),2);
    assert.equal(detailPixelRatio(profile,302,269,4),3);
    for (const [w,h] of [[854,491],[1200,1100],[8000,4000]]) {
      const ratio = detailPixelRatio(profile,w,h,3);
      const buffer = fitDrawingBuffer(profile,w,h,ratio);
      assert.ok(buffer.width*buffer.height*40 <= (profile.compact ? 48 : 192)*1024*1024);
      assert.ok(buffer.width <= profile.maxWidth && buffer.height <= profile.maxHeight);
    }
    assert.throws(() => detailPixelRatio(profile,300,0,2), RangeError);
  }
});
