import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebGL2Renderer } from '../src/webgl2.mjs';

function fixture({ unavailable = false, compileFailure, linkFailure = false } = {}) {
  const created = [];
  const removed = [];
  const sizeWrites = [];
  let lost = false;
  let width = 640;
  let height = 480;
  let requests = 0;
  function allocate(kind) {
    const resource = { kind, id: created.length };
    created.push(resource);
    return resource;
  }
  const gl = {
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    createShader: type => allocate(type === 1 ? 'vertex' : 'fragment'),
    shaderSource() {},
    compileShader() {},
    getShaderParameter: shader => shader.kind !== compileFailure,
    getShaderInfoLog: () => 'test compiler diagnostic',
    deleteShader: shader => removed.push(shader),
    createProgram: () => allocate('program'),
    attachShader() {},
    detachShader() {},
    linkProgram() {},
    getProgramParameter: () => !linkFailure,
    getProgramInfoLog: () => 'test linker diagnostic',
    deleteProgram: object => removed.push(object),
    createBuffer: () => allocate('buffer'),
    deleteBuffer: object => removed.push(object),
    createVertexArray: () => allocate('vao'),
    deleteVertexArray: object => removed.push(object),
    createTexture: () => allocate('texture'),
    deleteTexture: object => removed.push(object),
    createFramebuffer: () => allocate('framebuffer'),
    deleteFramebuffer: object => removed.push(object),
    createRenderbuffer: () => allocate('renderbuffer'),
    deleteRenderbuffer: object => removed.push(object),
    isContextLost: () => lost
  };
  class Canvas extends EventTarget {
    get width() { return width; }
    set width(value) { width = value; sizeWrites.push(['width', value]); }
    get height() { return height; }
    set height(value) { height = value; sizeWrites.push(['height', value]); }
    getContext(kind, attributes) {
      assert.equal(kind, 'webgl2');
      this.attributes = attributes;
      requests++;
      return unavailable ? null : gl;
    }
  }
  const canvas = new Canvas();
  return {
    gl, canvas, created, removed, sizeWrites,
    get requests() { return requests; },
    lose() {
      lost = true;
      const event = new Event('webglcontextlost', { cancelable: true });
      canvas.dispatchEvent(event);
      return event.defaultPrevented;
    },
    restore() {
      lost = false;
      canvas.dispatchEvent(new Event('webglcontextrestored'));
    }
  };
}

test('exposes an unavailable canvas without attempting setup', () => {
  const { canvas } = fixture({ unavailable: true });
  const states = [];
  const attributes = { alpha: false };
  const renderer = createWebGL2Renderer(canvas, {
    attributes,
    setup: () => assert.fail('setup requires a context'),
    onState: state => states.push(state)
  });
  assert.equal(canvas.attributes, attributes);
  assert.equal(renderer.state, 'unavailable');
  assert.equal(renderer.resize(400, 300), false);
  assert.equal(renderer.draw({}), false);
  renderer.dispose();
  renderer.dispose();
  assert.deepEqual(states, ['unavailable', 'disposed']);
});

test('forwards frame data and changes only dimensions that need resizing', () => {
  const { canvas, gl, sizeWrites } = fixture();
  const frames = [];
  let invalidations = 0;
  const renderer = createWebGL2Renderer(canvas, {
    setup(context) {
      assert.equal(context, gl);
      return frame => frames.push(frame);
    },
    invalidate: () => invalidations++
  });
  assert.equal(renderer.state, 'ready');
  assert.equal(renderer.resize(640, 480), false);
  assert.equal(renderer.resize(800, 480), true);
  assert.equal(renderer.width, 800);
  assert.equal(renderer.height, 480);
  assert.equal(invalidations, 1);
  assert.deepEqual(sizeWrites, [['width', 800]]);
  assert.throws(() => renderer.resize(1.5, 480), RangeError);
  assert.throws(() => renderer.resize(800, 0), RangeError);
  assert.equal(renderer.draw({ t: 25 }), true);
  assert.deepEqual(frames, [{ t: 25 }]);
});

test('disposes linked programs and all scoped attachments once', () => {
  const { canvas, created, removed } = fixture();
  let scope;
  const renderer = createWebGL2Renderer(canvas, {
    setup(_gl, resources) {
      scope = resources;
      resources.program('vertex source', 'fragment source');
      resources.buffer();
      resources.vertexArray();
      resources.texture();
      resources.framebuffer();
      resources.renderbuffer();
      return () => {};
    }
  });
  assert.deepEqual(removed.map(resource => resource.kind), ['vertex', 'fragment']);
  renderer.dispose();
  renderer.dispose();
  assert.deepEqual([...removed].sort((a, b) => a.id - b.id), created);
  assert.throws(() => scope.buffer(), /scope is closed/);
});

test('releases partial setup after compile and link errors and reports diagnostics', () => {
  for (const options of [{ compileFailure: 'fragment' }, { linkFailure: true }]) {
    const { canvas, created, removed } = fixture(options);
    const reports = [];
    const renderer = createWebGL2Renderer(canvas, {
      setup(_gl, resources) {
        resources.buffer();
        resources.program('vertex source', 'fragment source');
        return () => {};
      },
      onState: (state, error) => reports.push([state, error?.message])
    });
    assert.equal(renderer.state, 'error');
    assert.equal(renderer.draw({}), false);
    assert.equal(reports.length, 1);
    assert.match(reports[0][1], options.linkFailure ? /test linker diagnostic/ : /test compiler diagnostic/);
    assert.deepEqual([...removed].sort((a, b) => a.id - b.id), created);
  }
});

test('restores with a new resource generation and ignores draw requests while lost', () => {
  const browser = fixture();
  const scopes = [];
  const states = [];
  const draws = [];
  let invalidations = 0;
  const renderer = createWebGL2Renderer(browser.canvas, {
    setup(_gl, resources) {
      scopes.push(resources);
      const buffer = resources.buffer();
      return frame => draws.push([buffer.id, frame]);
    },
    onState: state => states.push(state),
    invalidate: () => invalidations++
  });
  assert.equal(renderer.draw('before'), true);
  assert.equal(browser.lose(), true);
  assert.equal(renderer.draw('lost'), false);
  assert.equal(renderer.resize(800, 600), true);
  assert.equal(invalidations, 0);
  assert.throws(() => scopes[0].texture(), /scope is closed/);
  assert.deepEqual(browser.removed, []);
  browser.restore();
  assert.equal(invalidations, 1);
  assert.equal(browser.requests, 1);
  assert.equal(renderer.draw('restored'), true);
  assert.deepEqual(draws, [[0, 'before'], [1, 'restored']]);
  renderer.dispose();
  browser.restore();
  assert.deepEqual(states, ['ready', 'lost', 'ready', 'disposed']);
  assert.deepEqual(browser.removed, [browser.created[1]]);
});

test('a draw failure disables further work and releases its live resources', () => {
  const browser = fixture();
  const errors = [];
  const renderer = createWebGL2Renderer(browser.canvas, {
    setup(_gl, resources) {
      resources.buffer();
      return () => { throw new Error('draw failed'); };
    },
    onState: (_state, error) => { if (error) errors.push(error); }
  });
  assert.equal(renderer.draw({}), false);
  assert.equal(renderer.state, 'error');
  assert.deepEqual(browser.removed, browser.created);
  assert.equal(renderer.draw({}), false);
  assert.match(errors[0].message, /draw failed/);
  assert.equal(errors.length, 1);
});
