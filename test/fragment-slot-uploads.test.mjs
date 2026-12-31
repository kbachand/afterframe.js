import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MeshPhysicalMaterial, MeshStandardMaterial, ShaderChunk} from '../src/engine/index.js';
import {createPrograms} from '../src/engine/program_store.js';
import {linkProgramInputs} from '../src/engine/fiber.js';

function fixture(size = 16) {
  const writes = [];
  const fields = ['afViews', 'afWorlds', 'afNormals'];
  const upload = (name, transpose, data, offset = 0, count = data.length) => {
    assert.equal(transpose, false);
    const width = name.startsWith('afNormals') ? 9 : 16;
    assert.equal(offset, width * Number(name.match(/\[(\d+)\]/)[1]));
    writes.push([name, count / width]);
  };
  const gl = {
    ACTIVE_UNIFORMS:1, LINK_STATUS:2, FLOAT_MAT3:3, FLOAT_MAT4:4,
    getExtension:()=>null, createShader:()=>({}), createProgram:()=>({}),
    shaderSource(shader, source) { shader.source = source; },
    attachShader() {}, compileShader() {}, linkProgram() {}, bindAttribLocation() {},
    getProgramParameter:(_, key)=>key===gl.LINK_STATUS ? true : fields.length,
    getActiveUniform:(_, i)=>({name:fields[i]+'[0]',size,type:i===2 ? gl.FLOAT_MAT3 : gl.FLOAT_MAT4}),
    getUniformLocation:(_, key)=>key, uniformMatrix4fv:upload, uniformMatrix3fv:upload
  };
  const programs = createPrograms({getContext:()=>gl,info:{programs:[]}}, {});
  const batch = {capacity:size,firstSlot:0,liveSlots:5,views:new Float32Array(16*size),
    worlds:new Float32Array(16*size),normals:new Float32Array(9*size)};
  const u = {afViews:batch.views,afWorlds:batch.worlds,afNormals:batch.normals};
  function prepare(material) {
    const {program,custom} = programs.prepare(material, {transformBatch:batch}, {key:0,local:[],directional:[]});
    const bind = linkProgramInputs(program.getUniforms(), custom, material, u, program);
    return {program,custom,draw(first=0,end=5) {
      writes.length = 0;
      batch.firstSlot = first;
      batch.liveSlots = end;
      bind(u, {}, program.slotIndexed ? batch : undefined);
      return writes.slice();
    }};
  }
  return {prepare,batch};
}

function tint(shader) {
  shader.uniforms.factor = {value:0.8};
  shader.fragmentShader = 'uniform float factor;\n' +
    shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= factor;');
}

const span = (start,count) => ['afViews','afWorlds','afNormals'].map(field=>[field+'['+start+']',count]);

test('fragment-only shading keeps the original lighting and uploads just the visible matrix range', () => {
  for (const Type of [MeshStandardMaterial, MeshPhysicalMaterial]) {
    const {prepare} = fixture(48);
    const material = new Type({transparent:true,onBeforeCompile:tint});
    const a = prepare(material);
    assert.equal(a.program.slotIndexed, true);
    assert.doesNotMatch(a.program.fragmentShader.source, /#define AF_SKIP_COAT/);
    assert.deepEqual(a.draw(), span(0,5));
    assert.deepEqual(a.draw(42,44), span(40,4));
    material.transparent = false;
    assert.deepEqual(prepare(material).draw(9,15), span(8,7));
  }
});

test('custom cells sharing a fragment program always upload their whole arrays in either link order', () => {
  for (const overrideFirst of [false,true]) {
    const {prepare,batch} = fixture();
    const basic = new MeshStandardMaterial({onBeforeCompile:tint});
    const override = new MeshStandardMaterial({onBeforeCompile(shader) {
      tint(shader);
      shader.uniforms.afWorlds = {value:batch.worlds};
    }});
    const [a,b] = overrideFirst ? [override,basic].map(prepare).reverse() : [basic,override].map(prepare);
    assert.equal(a.program,b.program);
    assert.deepEqual(a.draw(), span(0,5));
    assert.deepEqual(b.draw(), [['afViews[0]',5],['afNormals[0]',5],['afWorlds[0]',16]]);
    b.custom.afWorlds = {value:new Float32Array(16*16)};
    assert.deepEqual(b.draw(8,10), [['afViews[8]',2],['afNormals[8]',2],['afWorlds[0]',16]]);
    assert.deepEqual(a.draw(8,10), span(8,2));
  }
});

test('extension slot references, macros, custom defines and vertex changes keep the complete stream', () => {
  const {prepare} = fixture();
  for (const prefix of [
    'uniform mat4 afViews[16];', 'uniform mat4 afWorlds[16];', 'uniform mat3 afNormals[16];',
    'in float afTransformSlot;', '#if AF_TRANSFORM_SLOTS > 0\n#endif', '#define combine(x,y) x ## y',
    '# define custom hidden', 'uniform mat4 afWor\\\nlds[16];'
  ]) {
    const material = new MeshStandardMaterial({onBeforeCompile(shader) {
      tint(shader);
      shader.fragmentShader = prefix+'\n'+shader.fragmentShader;
    }});
    assert.deepEqual(prepare(material).draw(), span(0,16), prefix);
  }
  const material = new MeshStandardMaterial({defines:{CUSTOM:1},onBeforeCompile:tint});
  assert.deepEqual(prepare(material).draw(), span(0,16));
  delete material.defines.CUSTOM;
  material.onBeforeCompile = shader => { tint(shader); shader.vertexShader += '\n'; };
  material.needsUpdate = true;
  assert.deepEqual(prepare(material).draw(), span(0,16));
});

test('existing and additional chunk changes cannot inherit a cached restricted layout', () => {
  const {prepare} = fixture();
  const original = ShaderChunk.begin_vertex;
  const extended = () => new MeshStandardMaterial({onBeforeCompile:tint});
  const safe = prepare(extended());
  try {
    ShaderChunk.begin_vertex += '\ntransformed.x += afViews[15][3].x;';
    const changed = prepare(extended());
    assert.notEqual(changed.program,safe.program);
    assert.deepEqual(changed.draw(),span(0,16));
    ShaderChunk.begin_vertex = original;
    ShaderChunk.extra = 'uniform mat4 afViews[16];';
    const injected = new MeshStandardMaterial({onBeforeCompile(shader) {
      tint(shader);
      shader.fragmentShader = '#include <extra>\n'+shader.fragmentShader;
    }});
    assert.deepEqual(prepare(injected).draw(),span(0,16));
  } finally {
    ShaderChunk.begin_vertex = original;
    delete ShaderChunk.extra;
  }
  assert.equal(prepare(extended()).program,safe.program);
});
