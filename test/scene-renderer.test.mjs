import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSceneRenderer } from '../src/scene-renderer.mjs';

const program = {
  version: 2, scene: 'gradient', duration_ms: 2000,
  tracks: {
    intensity: [{ at: 0, value: 0, ease: 'linear' }, { at: 2000, value: 1, ease: 'linear' }],
    unused: [{ at: 0, value: 8, ease: 'hold' }, { at: 2000, value: 2, ease: 'linear' }]
  }
};
const fragment = `#version 300 es
precision highp float;
uniform vec2 uResolution;
uniform float uTime, intensity;
out vec4 color;
void main() { color = vec4(gl_FragCoord.x / uResolution.x, uTime, intensity, 1.); }`;

// Record the WebGL boundary. Uniform locations belong to a specific program
// generation so reusing stale bindings after context restoration fails.
function fixture() {
  const canvas = Object.assign(new EventTarget(), { width: 640, height: 480 });
  const frames = [], removed = [], states = [], errors = [];
  let generation = 0, active, viewport, lookups = 0, updates = 0;
  const uniforms = [
    { name: 'uResolution', size: 1, type: 0x8b50 },
    { name: 'uTime', size: 1, type: 0x1406 },
    { name: 'intensity', size: 1, type: 0x1406 }
  ];
  const gl = {
    FLOAT: 0x1406, FLOAT_VEC2: 0x8b50, TRIANGLES: 4,
    VERTEX_SHADER: 0x8b31, FRAGMENT_SHADER: 0x8b30, ACTIVE_UNIFORMS: 0x8b86, LINK_STATUS: 0x8b82,
    get drawingBufferWidth() { return canvas.width; },
    get drawingBufferHeight() { return canvas.height; },
    isContextLost: () => false,
    createShader: type => ({ type }),
    shaderSource(shader, text) { shader.source = text; },
    compileShader() {}, deleteShader() {},
    getShaderParameter: shader => shader.type === gl.VERTEX_SHADER ? shader.source.includes('gl_VertexID') : shader.source === fragment,
    createProgram: () => ({ generation: ++generation, values: {} }),
    attachShader() {}, detachShader() {}, linkProgram() {},
    deleteProgram(shader) { removed.push(shader.generation); },
    getProgramParameter: (_, key) => key === gl.ACTIVE_UNIFORMS ? uniforms.length : key === gl.LINK_STATUS,
    getActiveUniform: (_, i) => uniforms[i],
    getUniformLocation(shader, name) { lookups++; return { shader, name }; },
    viewport(...size) { viewport = size; },
    useProgram(shader) { active = shader; },
    uniform2f({ shader, name }, x, y) { assert.equal(shader, active); shader.values[name] = [x, y]; },
    uniform1f({ shader, name }, value) { assert.equal(shader, active); shader.values[name] = value; },
    drawArrays(...draw) { frames.push({ draw, viewport, generation: active.generation, values: { ...active.values } }); }
  };
  canvas.getContext = () => gl;
  return {
    canvas, frames, removed, uniforms, states, errors,
    get lookups() { return lookups; },
    get updates() { return updates; },
    create(source = program) {
      return createSceneRenderer(canvas, {
        program: source, fragment,
        onState(state, error) { states.push(state); if (error) errors.push(error); },
        invalidate() { updates++; }
      });
    }
  };
}

test('draws one triangle at the sampled time and binds only linked uniforms once per generation', () => {
  const target = fixture();
  const renderer = target.create();
  assert.equal(renderer.state, 'ready');
  assert.equal(renderer.durationMs, 2000);
  assert.equal(renderer.resize(640, 480), false);
  assert.equal(renderer.resize(800, 450), true);
  assert.equal(renderer.draw(500), true);
  assert.deepEqual(target.frames, [{
    viewport: [0, 0, 800, 450], generation: 1, draw: [4, 0, 3],
    values: { uTime: .5, uResolution: [800, 450], intensity: .25 }
  }]);
  assert.equal(renderer.draw(3000, 40), true);
  assert.equal(target.frames[1].values.intensity, 1);
  assert.equal(target.frames[1].values.uTime, 3);
  assert.equal(target.lookups, 3);
  assert.equal(target.updates, 1);
  assert.equal(renderer.scale, 1);
});

const adaptive = { ...program, budget: { frame_ms: 20, min_scale: .8 } };
test('scales against the unscaled size, preserves the timeline and restores detail on a still draw', () => {
  const target = fixture();
  const renderer = target.create(adaptive);
  for (let i = 0; i < 44; i++) assert(renderer.draw(500, 50));
  assert.equal(renderer.scale, .8);
  assert.equal(renderer.width, 512);
  assert.equal(renderer.height, 384);
  assert.equal(target.frames[43].values.intensity, .25);
  assert.deepEqual(target.frames[43].values.uResolution, [512, 384]);
  assert.equal(target.updates, 0);
  assert(renderer.resize(801, 401));
  assert.equal(renderer.width, 641);
  assert.equal(renderer.height, 321);
  assert(renderer.draw(500));
  assert.equal(renderer.scale, 1);
  assert.deepEqual(target.frames.at(-1).viewport, [0, 0, 801, 401]);
  assert.equal(target.updates, 1);
});

test('restoration rebuilds uniform locations, resets adaptation and invalidates exactly once', () => {
  const target = fixture();
  const renderer = target.create(adaptive);
  for (let i = 0; i < 12; i++) renderer.draw(400, 50);
  assert.equal(renderer.scale, .9);
  target.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  assert.equal(renderer.draw(800), false);
  assert.equal(renderer.resize(1200, 800), true);
  assert.equal(target.updates, 0);
  target.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(target.updates, 1);
  assert(renderer.draw(1000, 16));
  assert.equal(target.frames.at(-1).generation, 2);
  assert.equal(target.lookups, 6);
  assert.equal(renderer.scale, 1);
  assert.deepEqual(target.frames.at(-1).values, { uTime: 1, uResolution: [1200, 800], intensity: .5 });
  renderer.dispose();
  renderer.dispose();
  assert.equal(renderer.draw(200), false);
  assert.equal(renderer.resize(240, 180), false);
  assert.deepEqual(target.removed, [2]);
  assert.deepEqual(target.states, ['ready', 'lost', 'ready', 'disposed']);
});

test('rejects invalid arguments without dropping a working program', () => {
  const target = fixture();
  const renderer = target.create(adaptive);
  for (const size of [0, 1.5, -1, 2 ** 32, NaN]) assert.throws(() => renderer.resize(size, 100), RangeError);
  for (const args of [[NaN], [0, -1], [100, '1']]) assert.throws(() => renderer.draw(...args), TypeError);
  assert(renderer.draw(0));
  assert.equal(renderer.width, 640);
  assert.throws(() => createSceneRenderer(target.canvas, { program, fragment: '' }), /fragment/);
  for (const name of ['uTime', 'uResolution']) {
    assert.throws(() => target.create({ ...program, tracks: { [name]: program.tracks.intensity } }), /reserved/);
  }
});

test('reports unavailable contexts and releases a program when a linked uniform has the wrong shape', () => {
  const unavailable = fixture();
  unavailable.canvas.getContext = () => null;
  assert.equal(unavailable.create().state, 'unavailable');
  for (const bad of [{ type: 0x8b50 }, { size: 2 }, { name: 'intensity[0]' }]) {
    const target = fixture();
    Object.assign(target.uniforms[2], bad);
    const renderer = target.create();
    assert.equal(renderer.state, 'error');
    assert.equal(renderer.draw(1), false);
    assert.match(target.errors[0].message, /uniform float intensity/);
    assert.deepEqual(target.removed, [1]);
    assert.deepEqual(target.frames, []);
  }
});
