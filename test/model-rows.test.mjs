import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Matrix4, ShaderMaterial} from '../src/engine/index.js';
import {linkProgramInputs, reflectGPUInputs} from '../src/engine/fiber.js';
import {createPrograms, packModelRows} from '../src/engine/program_store.js';

const vertexShader = 'void main(){ vec4 p = modelMatrix * vec4(position,1.); gl_Position = projectionMatrix * viewMatrix * p; }';
const fragmentShader = 'void main(){ gl_FragColor = vec4(1.); }';
const recipe = () => ({vertexShader, fragmentShader, uniforms:{}});

test('sparse camera products specialize exact matrix layouts and return to the general program on edits', () => {
  const gl = {
    getExtension:()=>null, createProgram:()=>({}), createShader:()=>({}),
    shaderSource(shader, source){ shader.source=source; }, compileShader(){}, attachShader(){},
    bindAttribLocation(){}, linkProgram(){}
  };
  const programs = createPrograms({getContext:()=>gl,info:{programs:[]}}, {});
  const p = new Matrix4(), v = new Matrix4();
  const frame = {key:0, local:[], directional:[], u:{projectionMatrix:p,viewMatrix:v}};
  const vertex = vertexShader.replace('projectionMatrix * viewMatrix * p','projectionMatrix * (viewMatrix * p)');
  const make = options => new ShaderMaterial({...recipe(), vertexShader:vertex, ...options});
  const material = make();
  const prepare = (m=material)=>programs.prepare(m, {}, frame).program;
  const sparse = prepare();
  assert.match(sparse.vertexShader.source, /projectionMatrix\[0\]\.x/);
  assert.match(sparse.vertexShader.source, /vec4\(viewMatrix\[3\]\.xyz,1\.\)/);
  const plain = prepare(make({precomposeCamera:false}));
  assert.notEqual(plain, sparse);
  for (const [matrix,indices] of [[p,[1,2,3,4,6,7,8,9,11,15]], [v,[3,7,11,15]]]) {
    for (const index of indices) {
      matrix.elements[index]=.125;
      assert.equal(prepare(), plain);
      matrix.identity();
      assert.equal(prepare(), sparse);
    }
  }
  p.elements[12]=5;
  v.makeTranslation(.5,.25,.75);
  assert.equal(prepare(), sparse);
  for(const key of ['viewMatrix','projectionMatrix']){
    assert.equal(prepare(make({uniforms:{[key]:{value:v}}})), plain);
  }
  assert.equal(prepare(make({onBeforeCompile(){}})), plain);
  const custom=prepare(make({vertexShader:'float f(float viewMatrix){return viewMatrix;}\n'+vertex}));
  assert.doesNotMatch(custom.vertexShader.source, /projectionMatrix\[0\]\.x/);
});

test('model row packing preserves expression order and leaves custom bindings and declarations alone', () => {
  const m = new ShaderMaterial({packModelRows:true}), r = recipe();
  assert.equal(packModelRows(m, r), true);
  assert.match(r.vertexShader, /transpose\(mat4\(afModelRows\[0\],afModelRows\[1\],afModelRows\[2\],afModelRows\[3\]\)\)/);
  assert.ok(r.vertexShader.endsWith(vertexShader));
  for (const vertex of [
    '#define modelMatrix localMatrix\n' + vertexShader,
    'uniform vec4 afModelRows[4];\n' + vertexShader,
    'vec4 project(mat4 modelMatrix){ return modelMatrix[3]; }\n' + vertexShader,
    vertexShader.replace('vec4 p', 'mat4 tmp, modelMatrix; vec4 p'),
    vertexShader.replace('vec4 p', 'float transpose = 1.; vec4 p'),
    vertexShader.replace('modelMatrix', 'rig.modelMatrix'),
    vertexShader.replace('modelMatrix', 'modelViewMatrix')
  ]) {
    const input = {...recipe(), vertexShader:vertex};
    assert.equal(packModelRows(m, input), false, vertex);
    assert.equal(input.vertexShader, vertex);
  }
  for (const key of ['modelMatrix','afModelRows']) {
    assert.equal(packModelRows(m, {...recipe(), uniforms:{[key]:{value:null}}}), false);
    assert.equal(packModelRows(m, {...recipe(), fragmentShader:'void main(){gl_FragColor='+key+'[0];}'}), false);
  }
  for (const other of [{}, new ShaderMaterial(), {...m, packModelRows:false}, {...m, defines:{LOCAL_SPACE:1}}])
    assert.equal(packModelRows(other, recipe()), false);
});

function fixture(size = 4) {
  const data = new Float32Array(4*size), lengths = [];
  const gl = {
    FLOAT_VEC4:1, ACTIVE_UNIFORMS:2, LINK_STATUS:3,
    getProgramParameter:(_,key)=>key===gl.LINK_STATUS ? true : 1,
    getActiveUniform:()=>({name:'afModelRows[0]',type:gl.FLOAT_VEC4,size}),
    getUniformLocation:(_,key)=>key,
    uniform4fv(location, values, start=0, count=values.length) {
      assert.equal(location,'afModelRows[0]');
      data.set(values.subarray(start,start+count));
      lengths.push(count);
    }
  };
  function verify(matrix) {
    const e = matrix.elements;
    for (let i=0; i<data.length; i++) assert.equal(data[i], Math.fround(e[(i%4)*4+(i>>2)]));
  }
  return {gl, data, lengths, verify};
}

test('application-owned afModelRows remains a regular vector array by default', () => {
  const {gl, data} = fixture(), [field] = reflectGPUInputs(gl, {}, {});
  assert.equal(field.name, 'afModelRows');
  const values = Float32Array.from(data, (_,i)=>i+.25);
  field.write(values);
  assert.deepEqual(data, values);
});

test('packed writes cover the last changed row, including projective transitions and signed zeros', () => {
  const {gl, lengths, verify} = fixture(), [field] = reflectGPUInputs(gl, {}, {}, true);
  const matrix = new Matrix4();
  function write() { field.write(matrix); verify(matrix); }
  write();
  write();
  for (const [index,value] of [[12,1/3],[13,-7],[14,41],[7,.25],[7,0],[3,-0],[3,0],[0,1+1e-12]]) {
    matrix.elements[index] = value;
    write();
  }
  assert.deepEqual(lengths, [16,4,8,12,16,16,16,16]);
  const subset = fixture(2);
  reflectGPUInputs(subset.gl, {}, {}, true)[0].write(matrix);
  subset.verify(matrix);
  assert.deepEqual(subset.lengths, [8]);
});

test('two materials sharing one program upload 512 distinct transforms without redundant last rows', () => {
  const {gl, lengths, verify} = fixture();
  Object.assign(gl, {getExtension:()=>null, createProgram:()=>({}), createShader:()=>({}),
    shaderSource(){}, compileShader(){}, attachShader(){}, bindAttribLocation(){}, linkProgram(){}});
  const programs = createPrograms({getContext:()=>gl, info:{programs:[]}}, {});
  const a = new ShaderMaterial({...recipe(), packModelRows:true});
  const b = new ShaderMaterial({...recipe(), packModelRows:true});
  const prepare = m=>programs.prepare(m, {}, {key:0, local:[], directional:[]}).program;
  const program = prepare(a);
  assert.equal(prepare(b), program);
  const values = {modelMatrix:new Matrix4()}, token = {};
  const bind = [a,b].map(m=>linkProgramInputs(program.getUniforms(), m.uniforms, m, values, program));
  for (let i=0; i<512; i++) {
    values.modelMatrix.makeTranslation(-i/3, i*i/7, 2*i+3);
    values.modelMatrix.elements[4] = i/11;
    bind[i%2](values, token);
    verify(values.modelMatrix);
  }
  assert.deepEqual(lengths, [16,...Array(511).fill(12)]);
  const custom = new ShaderMaterial({...recipe(), uniforms:{afModelRows:{value:new Float32Array(16)}}});
  const packed = recipe();
  packModelRows(a, packed);
  custom.vertexShader = packed.vertexShader;
  assert.equal(prepare(custom).getUniforms()[0].name, 'afModelRows');
});
