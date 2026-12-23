import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {
  DataTexture, HalfFloatType, RGBAFormat, SRGBColorSpace, UnsignedByteType, UnsignedIntType,
  encodeOctahedral, decodeOctahedral, LinearFilter, RepeatWrapping
} from '../src/engine/index.js';
import {createTextureStore} from '../src/engine/texture_store.js';

function device() {
  const events = [], info = {memory: {}};
  let stride = 0;
  const gl = {
    TEXTURE_2D: 3553, TEXTURE0: 33984, RGBA: 6408, RGBA8: 32856, RGBA16F: 34842, SRGB8_ALPHA8: 35907,
    UNSIGNED_BYTE: 5121, HALF_FLOAT: 5131, FLOAT: 5126, UNPACK_ROW_LENGTH: 3314,
    createTexture: () => ({}), getExtension: () => null, getParameter: () => 4096,
    deleteTexture() {}, bindTexture() {}, activeTexture() {}, samplerWrites: 0,
    texParameteri() { this.samplerWrites++; },
    pixelStorei(p, value) { if (p === this.UNPACK_ROW_LENGTH) stride = value; },
    texImage2D(...args) { events.push(['full', ...args.slice(2, 5), args[7], stride]); },
    texSubImage2D(...args) {
      events.push(['rect', ...args.slice(2, 6), args[7], stride, args[9]]);
      if (this.fail) throw new Error('simulated upload failure');
    },
    generateMipmap() { events.push(['mip']); }
  };
  const store = createTextureStore(gl, info);
  return {gl, events, info, stride: () => stride, bind: store.bind, reset: store.invalidateBindings, dispose: store.dispose};
}

test('region notifications are bounded, chainable and atomic on invalid input', () => {
  const t = new DataTexture(new Uint8Array(4 * 7 * 3), 7, 3);
  const d = device();
  d.bind(t);
  assert.equal(t.updateRegion(5, 1, 2, 2), t);
  const version = t.version;
  assert.equal(version, 1);
  for (const args of [[-1, 0, 1, 1], [0, -1, 1, 1], [0, 0, 0, 1], [0, 0, 1, 0],
    [6, 0, 2, 1], [1, 1, 1, 3], [NaN, 0, 1, 1], [0, .5, 1, 1], [0, 0, 1, Infinity], ['0', 0, 1, 1]]) {
    assert.throws(() => t.updateRegion(...args), RangeError);
    assert.equal(t.version, version);
  }
  d.bind(t);
  assert.deepEqual(d.events.at(-1), ['rect', 5, 1, 2, 2, d.gl.UNSIGNED_BYTE, 7, 48]);
  assert.equal(d.stride(), 0);
  d.dispose();
});

test('each context tracks its own version and falls back to full uploads after missed edits', () => {
  const a = device(), b = device(), t = new DataTexture(new Uint8Array(64), 4, 4);
  t.updateRegion(0, 0, 1, 2);
  a.bind(t);
  a.bind(t);
  assert.deepEqual(a.events.map(e => e[0]), ['full']);
  t.updateRegion(2, 1, 2, 2);
  a.bind(t);
  b.bind(t);
  assert.equal(b.events[0][0], 'full');
  t.updateRegion(1, 1, 2, 1);
  a.bind(t);
  t.updateRegion(0, 2, 4, 1);
  a.bind(t);
  b.bind(t);
  assert.deepEqual(a.events.map(e => e[0]), ['full', 'rect', 'rect', 'rect']);
  assert.deepEqual(b.events.map(e => e[0]), ['full', 'full']);
  t.updateRegion(1, 0, 1, 3);
  b.bind(t);
  a.bind(t);
  assert.deepEqual(a.events.at(-1), b.events.at(-1));
  assert.equal(a.events.at(-1)[0], 'rect');
  t.needsUpdate = true;
  a.bind(t);
  t.updateRegion(0, 0, 1, 1).updateRegion(3, 3, 1, 1);
  a.bind(t);
  assert.deepEqual(a.events.slice(-2).map(e => e[0]), ['full', 'full']);
  t.dispose();
  assert.equal(a.info.memory.textures, 0);
  assert.equal(b.info.memory.textures, 0);
  a.bind(t);
  assert.equal(a.events.at(-1)[0], 'full');
  a.dispose();
  b.dispose();
});

test('cloning an edited texture keeps pending regions independent at equal versions', () => {
  const d = device(), a = new DataTexture(new Uint8Array(64), 4, 4);
  a.updateRegion(0, 0, 1, 1);
  const b = a.clone();
  d.bind(a);
  d.bind(b);
  a.updateRegion(1, 0, 1, 1);
  b.updateRegion(2, 3, 2, 1);
  d.bind(a);
  d.bind(b);
  assert.deepEqual(d.events.slice(-2).map(e => e.slice(0, 5)), [['rect', 1, 0, 1, 1], ['rect', 2, 3, 2, 1]]);
  d.dispose();
});

test('storage replacement, resize, conversion, non-default packing and mipmap regeneration', () => {
  const d = device(), t = new DataTexture(new Uint8Array(96), 4, 6);
  d.bind(t);
  function update(expected = 'full') {
    t.updateRegion(0, 0, 1, 1);
    d.bind(t);
    assert.equal(d.events.at(-1)[0], expected);
    assert.equal(d.stride(), 0);
  }
  t.image.data = t.image.data.slice();
  update();
  t.image.width = 6;
  t.image.height = 4;
  update();
  t.colorSpace = SRGBColorSpace;
  update();
  assert.equal(d.events.at(-1)[1], d.gl.SRGB8_ALPHA8);
  for (const property of ['flipY', 'premultiplyAlpha', 'unpackAlignment']) {
    const old = t[property];
    t[property] = property === 'unpackAlignment' ? 4 : true;
    update();
    t[property] = old;
    update();
    update('rect');
  }
  t.generateMipmaps = true;
  update('mip');
  assert.equal(d.events.at(-2)[0], 'rect');
  d.dispose();
});

test('failed partial upload restores unpack state and the next bind recreates the full image', () => {
  const d = device(), t = new DataTexture(new Uint8Array(60), 5, 3);
  d.bind(t);
  t.updateRegion(1, 1, 2, 2);
  d.gl.fail = true;
  assert.throws(() => d.bind(t), /simulated upload/);
  assert.equal(d.stride(), 0);
  assert.equal(d.info.memory.textures, 0);
  d.bind(t);
  assert.deepEqual(d.events.at(-1), ['full', d.gl.RGBA8, 5, 3, d.gl.UNSIGNED_BYTE, 0]);
  d.dispose();
});

test('RGBA regions keep component offsets and source types across JavaScript realms', () => {
  for (const [ArrayType, type, kind] of [
    [Uint8Array, UnsignedByteType, 'UNSIGNED_BYTE'], [Uint8ClampedArray, UnsignedByteType, 'UNSIGNED_BYTE'],
    [Float32Array, HalfFloatType, 'FLOAT'], [Uint16Array, HalfFloatType, 'HALF_FLOAT']
  ]) {
    for (const data of [new ArrayType(64), runInNewContext('new ' + ArrayType.name + '(64)')]) {
      const d = device(), t = new DataTexture(data, 4, 4, RGBAFormat, type);
      d.bind(t);
      t.updateRegion(1, 2, 2, 2);
      d.bind(t);
      assert.equal(d.events[0][4], d.gl[kind]);
      assert.deepEqual(d.events[1], ['rect', 1, 2, 2, 2, d.gl[kind], 4, 36]);
      d.dispose();
    }
  }
});

test('bad backing shapes and element types cannot publish a region', () => {
  for (const [data, width = 2, height = 2, type = UnsignedByteType] of [
    [null], [new Uint8Array(15)], [new DataView(new ArrayBuffer(16))], [new Int8Array(16)],
    [new Float32Array(16)], [new Uint16Array(16)], [new Uint8Array(16), 2, 2, HalfFloatType],
    [new Float64Array(16), 2, 2, HalfFloatType], [new Uint32Array(16), 2, 2, UnsignedIntType],
    [new Uint8Array(16), 2.25], [new Uint8Array(16), 2, NaN], [new Uint8Array(16), '2']
  ]) {
    const t = new DataTexture(data, width, height, RGBAFormat, type);
    assert.throws(() => t.updateRegion(0, 0, 1, 1));
    assert.equal(t.version, 0);
  }
});

test('octahedral directions have canonical axes, a stable fold and reusable output storage', () => {
  for (const out of [[0, 0], new Float64Array(2), new Float32Array(2), runInNewContext('new Float32Array(2)')]) {
    for (const [direction, expected] of [
      [[1, 0, 0], [1, 0]], [[0, -3, 0], [0, -1]], [[0, 0, 1], [0, 0]], [[0, 0, -1], [1, 1]],
      [[-0, -0, -1], [1, 1]], [[-1, 1, -2], [-.75, .75]], [[1, -2, 1], [.25, -.5]]
    ]) {
      assert.equal(encodeOctahedral(...direction, out), out);
      assert.deepEqual(Array.from(out), expected);
    }
  }
  const out = [12, 34];
  for (const d of [[0, 0, 0], [NaN, 0, 1], [Infinity, 1, 1], ['1', 1, 0], [null, 1, 0]]) {
    assert.throws(() => encodeOctahedral(...d, out));
    assert.deepEqual(out, [12, 34]);
  }
  for (const bad of [null, {}, [0], new Uint16Array(2), new Float32Array(1)]) {
    assert.throws(() => encodeOctahedral(1, 0, 0, bad));
  }
});

test('partial writes retain sampler state and honor live sampler edits and resets', () => {
  const d = device(), t = new DataTexture(new Uint8Array(64), 4, 4);
  d.bind(t);
  assert.equal(d.gl.samplerWrites, 4);
  function upload(expected) {
    const before = d.gl.samplerWrites;
    d.bind(t.updateRegion(1, 1, 1, 1));
    assert.equal(d.gl.samplerWrites - before, expected);
    assert.equal(d.events.findLast(e => e[0] !== 'mip')[0], 'rect');
  }
  upload(0);
  for (const [key, value] of Object.entries({magFilter: LinearFilter, minFilter: LinearFilter,
    wrapS: RepeatWrapping, wrapT: RepeatWrapping, anisotropy: 2, generateMipmaps: true})) {
    t[key] = value;
    upload(4);
    upload(0);
  }
  d.reset();
  upload(4);
  upload(0);
  d.dispose();
});

test('typed views use their true lengths and element types, including shadowed properties', () => {
  const fakeLength = (view, length) => Object.defineProperty(view, 'length', {value: length});
  const short = fakeLength(new Uint8Array(15), 16);
  const fakeType = Object.defineProperty(new Float32Array(16), Symbol.toStringTag, {value: 'Uint8Array'});
  for (const data of [short, fakeType]) {
    const t = new DataTexture(data, 2, 2);
    assert.throws(() => t.updateRegion(0, 0, 1, 1), TypeError);
    assert.equal(t.version, 0);
  }
  const d = device(), t = new DataTexture(fakeLength(new Uint8Array(16), 0), 2, 2);
  d.bind(t);
  d.bind(t.updateRegion(1, 1, 1, 1));
  assert.equal(d.events.at(-1)[0], 'rect');
  d.dispose();
  const a = fakeLength(new Float32Array([8]), 2);
  const b = fakeLength(new Float64Array([4, 8]), 3);
  assert.throws(() => encodeOctahedral(1, 2, 3, a), TypeError);
  assert.throws(() => decodeOctahedral(.25, .5, b), TypeError);
  assert.equal(a[0], 8);
  assert.deepEqual(Array.from(b), [4, 8]);
});

test('octahedral decoding reconstructs unit directions across both hemispheres and the fold', () => {
  const uv = new Float64Array(2);
  for (const out of [[0, 0, 0], new Float64Array(3), new Float32Array(3), runInNewContext('new Float64Array(3)')]) {
    for (const x of [-3, 0, 5]) for (const y of [-4, 0, 2]) for (const z of [-9, 0, 1]) {
      const length = Math.hypot(x, y, z);
      if (!length) continue;
      encodeOctahedral(x, y, z, uv);
      assert.equal(decodeOctahedral(uv[0], uv[1], out), out);
      const tolerance = out.BYTES_PER_ELEMENT === 4 ? 1e-7 : 1e-14;
      assert.ok(Math.hypot(out[0] - x / length, out[1] - y / length, out[2] - z / length) < tolerance);
    }
  }
  const out = [2, 3, 4];
  for (const values of [[1.01, 0], [0, -2], [NaN, 0], [0, Infinity], [null, .5]]) {
    assert.throws(() => decodeOctahedral(...values, out));
    assert.deepEqual(out, [2, 3, 4]);
  }
  for (const bad of [null, [], new Float64Array(2), new Uint16Array(3)]) {
    assert.throws(() => decodeOctahedral(0, 0, bad), TypeError);
  }
});
