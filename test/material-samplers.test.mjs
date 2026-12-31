import test from 'node:test';
import assert from 'node:assert/strict';
import {DataTexture, MeshPhysicalMaterial, MeshStandardMaterial} from '../src/engine/appearance.js';
import {linkProgramInputs, reflectGPUInputs} from '../src/engine/fiber.js';
import {createTextureStore} from '../src/engine/texture_store.js';

const image = () => new DataTexture(new Uint8Array(4), 1, 1);
const pair = ['bumpMap', 'roughnessMap'];

function device(fields = pair) {
  const units = {}, binds = [], writes = [], uploads = [];
  let unit;
  const gl = {
    SAMPLER_2D:35678, SAMPLER_2D_SHADOW:35682, TEXTURE_2D:3553, TEXTURE0:33984,
    getProgramParameter:() => fields.length,
    getActiveUniform:(_, i) => ({type:gl.SAMPLER_2D, size:1,
      ...(typeof fields[i] === 'string' ? {name:fields[i]} : fields[i])}),
    getUniformLocation:(_, name) => name,
    uniform1i(name, slot) { units[name] = slot; writes.push([name, slot]); },
    createTexture:() => ({}), getExtension:() => null, getParameter:() => 4096,
    activeTexture(id) { unit = id - gl.TEXTURE0; },
    bindTexture() { binds.push(unit); },
    texImage2D() { uploads.push(unit); },
    pixelStorei() {}, texParameteri() {}, deleteTexture() {}, generateMipmap() {}
  };
  const program = {}, store = createTextureStore(gl, {memory:{}});
  const inputs = reflectGPUInputs(gl, program, store);
  return {units, binds, uploads, writes, store, link(material, custom = {}, values = {}) {
    return linkProgramInputs(inputs, custom, material, values, program);
  }};
}

test('packed material maps share a binding through texture edits and context state resets', () => {
  const d = device(), tex = image();
  const material = new MeshPhysicalMaterial({bumpMap:tex, roughnessMap:tex});
  const draw = d.link(material);
  draw({});
  assert.deepEqual(d.units, {bumpMap:0, roughnessMap:0});
  assert.deepEqual(d.binds, [0]);
  tex.needsUpdate = true;
  draw({});
  assert.deepEqual(d.uploads, [0,0]);
  assert.deepEqual(d.binds, [0]);
  d.store.invalidateBindings();
  draw({});
  assert.deepEqual(d.binds, [0,0]);
  assert.equal(d.writes.length, 2);
  d.store.dispose();
});

test('shared programs handle map splits and replacements without moving unrelated units', () => {
  const d = device(['map', 'roughnessMap', 'normalMap', 'bumpMap', 'aoMap']);
  const a = image(), b = image();
  const maps = {map:image(), normalMap:image(), aoMap:image(), roughnessMap:a, bumpMap:a};
  const m = new MeshStandardMaterial(maps);
  const shared = d.link(m), split = d.link(new MeshStandardMaterial({...maps, bumpMap:b}));
  shared({});
  assert.deepEqual(d.units, {map:0, roughnessMap:1, normalMap:2, bumpMap:1, aoMap:4});
  assert.deepEqual(d.binds, [0,1,2,4]);
  split({});
  shared({});
  m.roughnessMap = b;
  shared({});
  m.bumpMap = b;
  shared({});
  assert.deepEqual(d.writes.filter(([key]) => key === 'bumpMap').map(([,i]) => i), [1,3,1,3,1]);
  assert.deepEqual(d.binds, [0,1,2,4,3,1,3]);
  d.store.dispose();
});

test('only individual 2D material inputs can reuse a unit', () => {
  const tex = image(), m = new MeshStandardMaterial({roughnessMap:tex, bumpMap:tex, map:tex});
  for (const fields of [
    ['map', 'roughnessMap'], ['bumpMap', 'map'],
    [{name:'bumpMap', type:35682}, 'roughnessMap'],
    ['bumpMap', {name:'roughnessMap[0]'}], [{name:'bumpMap', size:2}, 'roughnessMap']
  ]) {
    const d = device(fields);
    d.link(m)({});
    assert.deepEqual(d.binds, [0,1]);
    d.store.dispose();
  }
  const d = device();
  d.link({roughnessMap:tex, bumpMap:tex})({});
  d.link(m, {roughnessMap:{value:tex}})({});
  d.link(m, {}, {bumpMap:tex})({bumpMap:tex});
  assert.deepEqual(d.writes, [['bumpMap',0],['roughnessMap',1]]);
  d.store.dispose();
});

test('missing maps, depth and render target images retain separate sampler assignments', () => {
  const d = device(), m = new MeshStandardMaterial(), draw = d.link(m);
  for (const value of [null, Object.assign(image(), {isDepthTexture:true}),
    Object.assign(image(), {isRenderTargetTexture:true})]) {
    m.bumpMap = m.roughnessMap = value;
    draw({});
    assert.deepEqual(d.units, {bumpMap:0, roughnessMap:1});
  }
  d.store.dispose();
});
