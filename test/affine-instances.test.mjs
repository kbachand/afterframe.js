import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  BufferAttribute, BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute,
  InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, ShaderMaterial
} from '../src/engine/index.js';
import {createPrograms} from '../src/engine/program_store.js';
import {createVertexStore} from '../src/engine/vertex_store.js';

const vertexShader = `void main() {
  mat4 world = modelMatrix;
  #ifdef USE_INSTANCING
    world = modelMatrix * instanceMatrix;
  #endif
  gl_Position = projectionMatrix * (viewMatrix * (world * vec4(position,1.)));
}`;
const material = options => new ShaderMaterial({
  vertexShader, fragmentShader:'void main(){gl_FragColor=vec4(1.);}', ...options
});
const affine = source => /^in mat4x3 instanceMatrix;$/m.test(source);

// Simulate reflection of the linked matrix input. Record the actual
// byte offsets and data behind each VAO as the two programs alternate.
function fixture() {
  let array, vao;
  const uploads = [];
  const gl = {
    ARRAY_BUFFER:1, FLOAT:2, FLOAT_VEC3:3, FLOAT_MAT4:4, FLOAT_MAT4x3:5, VERTEX_SHADER:6,
    getExtension:()=>null, createProgram:()=>({}), createShader:type=>({type}),
    shaderSource(shader,source){ shader.source=source; },
    compileShader(){}, linkProgram(){}, bindAttribLocation(){},
    attachShader(program,shader){ if(shader.type===gl.VERTEX_SHADER)program.source=shader.source; },
    getProgramParameter:()=>2,
    getActiveAttrib:(p,i)=>i
      ? {name:'instanceMatrix', size:1, type:affine(p.source)?gl.FLOAT_MAT4x3:gl.FLOAT_MAT4}
      : {name:'position', size:1, type:gl.FLOAT_VEC3},
    getAttribLocation:(_,name)=>name==='position'?0:1,
    createBuffer:()=>({}), createVertexArray:()=>[],
    bindVertexArray(v){ vao=v; },
    bindBuffer(target,buffer){ assert.equal(target,gl.ARRAY_BUFFER); array=buffer; },
    bufferData(_,data){ array.data=data.slice(); uploads.push([array,0,data.byteLength]); },
    bufferSubData(_,offset,data,start=0,count=data.length){
      array.data.set(data.subarray(start,start+count),offset/4);
      uploads.push([array,offset,count*4]);
    },
    enableVertexAttribArray(){},
    vertexAttribPointer(i,size,type,normalized,stride,offset){
      assert.equal(type,gl.FLOAT);
      vao[i]={array,size,normalized,stride,offset};
    },
    vertexAttribDivisor(i,divisor){ vao[i].divisor=divisor; }
  };
  const info = {programs:[], memory:{geometries:0}};
  const store = createVertexStore(gl,info);
  const programs = createPrograms({getContext:()=>gl,info,vertices:store}, {});
  const frame = {key:0,local:[],directional:[],u:{projectionMatrix:new Matrix4(),viewMatrix:new Matrix4()}};
  const geometry = new BufferGeometry().setAttribute('position',new BufferAttribute(new Float32Array(9),3));
  const mesh = new InstancedMesh(geometry,material(),3);
  mesh.instanceMatrix.setUsage(DynamicDrawUsage);
  const prepare = (object=mesh,m=object.material,depth=false)=>programs.prepare(m,object,frame,depth).program.program;
  function bind(width) {
    const program=prepare();
    assert.equal(affine(program.source),width===3);
    assert.equal(store.bind(mesh,program).instances,mesh.count);
    const buffer=vao[1].array;
    assert.equal(vao.length,5);
    for (let i=0;i<4;i++) {
      assert.equal(vao[i+1].array,buffer);
      assert.deepEqual(vao[i+1],{array:buffer,size:width,normalized:false,stride:64,offset:i*16,divisor:1});
    }
    return {program,buffer,vao};
  }
  return {mesh,prepare,bind,frame,uploads};
}

test('affine instances preserve multiplication order and keep custom shader inputs intact',()=>{
  const {mesh,prepare}=fixture();
  const source=prepare().source;
  assert.ok(affine(source));
  assert.doesNotMatch(source,/in mat4 instanceMatrix;/);
  assert.match(source,/world = mat4\(mat4x3\(modelMatrix\)\) \* mat4\(instanceMatrix\);/);
  mesh.matrixWorld.elements[3]=.125;
  const projective=prepare().source;
  assert.match(projective,/world = modelMatrix \* mat4\(instanceMatrix\);/);
  assert.ok(affine(projective));
  mesh.matrixWorld.elements[3]=0;
  assert.equal(prepare().source,source);
  assert.equal(prepare(mesh,material({uniforms:{modelMatrix:{value:new Matrix4()}}})).source,projective);
  const direct='void main(){gl_Position = instanceMatrix * vec4(position,1.);}';
  assert.ok(affine(prepare(mesh,material({vertexShader:direct})).source));
  for (const options of [
    {affineInstances:false}, {onBeforeCompile(){}}, {defines:{LOCAL_SPACE:1}},
    {uniforms:{instanceMatrix:{value:new Matrix4()}}},
    {vertexShader:direct.replace('instanceMatrix','rig.instanceMatrix')},
    {vertexShader:direct.replace('instanceMatrix','mat4(instanceMatrix)')},
    {vertexShader:'vec4 column(mat4 instanceMatrix){return instanceMatrix[2];}\n'+direct},
    {vertexShader:'#define local instanceMatrix\n'+direct},
    {vertexShader:'// instanceMatrix\n'+direct}
  ]) {
    const result=prepare(mesh,material(options)).source;
    assert.equal(affine(result),false);
    assert.match(result,/in mat4 instanceMatrix;/);
    if (options.vertexShader) assert.ok(result.endsWith(options.vertexShader));
  }
  assert.equal(affine(prepare(new Mesh(mesh.geometry,mesh.material)).source),false);
  assert.equal(affine(prepare(mesh,new MeshStandardMaterial()).source),false);
  assert.equal(affine(prepare(mesh,mesh.material,true).source),false);
  mesh.transformBatch={capacity:16};
  assert.equal(affine(prepare().source),false);
});

test('shared materials select independent camera and instance layouts from the live inputs',()=>{
  const {mesh,prepare,frame}=fixture(), other=new InstancedMesh(mesh.geometry,mesh.material,2);
  const sparse=prepare();
  assert.equal(prepare(other),sparse);
  mesh.material.affineInstances=false;
  const full=prepare();
  assert.equal(affine(full.source),false);
  mesh.material.affineInstances=true;
  for (const i of [3,7,11,15]) {
    const transform=new Matrix4();
    transform.elements[i]=.125;
    other.setMatrixAt(1,transform);
    other.instanceMatrix.needsUpdate=true;
    assert.equal(prepare(other),full);
    assert.equal(prepare(),sparse);
    other.setMatrixAt(1,new Matrix4());
    other.instanceMatrix.needsUpdate=true;
    assert.equal(prepare(other),sparse);
  }
  frame.u.projectionMatrix.elements[11]=-1;
  const perspective=prepare();
  assert.notEqual(perspective,sparse);
  assert.ok(affine(perspective.source));
  other.instanceMatrix.array[31]=NaN;
  other.instanceMatrix.needsUpdate=true;
  const projective=prepare(other);
  assert.notEqual(projective,full);
  assert.equal(affine(projective.source),false);
  other.instanceMatrix.array=mesh.instanceMatrix.array.slice(0,32);
  assert.equal(prepare(other),perspective,'a new array can change the layout at the same version');
  other.instanceMatrix.onUploadCallback=()=>{};
  assert.equal(prepare(other),projective);
  for (const attribute of [
    new InstancedBufferAttribute(new Float32Array(0),16),
    new InstancedBufferAttribute(mesh.instanceMatrix.array,16,true),
    new InstancedBufferAttribute(mesh.instanceMatrix.array,4),
    new InstancedBufferAttribute(new Uint16Array(mesh.instanceMatrix.array),16)
  ]) {
    other.instanceMatrix=attribute;
    assert.equal(prepare(other),projective);
  }
});

test('warming a shader before the first upload cannot freeze a speculative matrix layout',()=>{
  const {mesh,prepare,bind}=fixture();
  assert.ok(affine(prepare().source));
  mesh.instanceMatrix.array[7]=.75;
  const {buffer}=bind(4);
  assert.equal(buffer.data[7],.75);
  // A pending CPU edit has no effect on the actual uploaded row.
  mesh.instanceMatrix.array[7]=0;
  assert.equal(bind(4).buffer,buffer);
  mesh.instanceMatrix.needsUpdate=true;
  bind(3);
});

test('a partial upload after compilation invalidates the proposed affine layout',()=>{
  const {mesh,prepare,bind}=fixture(), attr=mesh.instanceMatrix;
  attr.array[7]=.5;
  const {buffer}=bind(4);
  attr.array[7]=0;
  attr.needsUpdate=true;
  assert.ok(affine(prepare().source));
  attr.addUpdateRange(12,1);
  bind(4);
  assert.equal(attr.updateRanges.length,0);
  assert.equal(buffer.data[7],.5);
  bind(4);
});

test('a separate pass can consume update ranges before affine program selection',()=>{
  const {mesh,bind}=fixture(),attr=mesh.instanceMatrix;
  mesh.material.affineInstances=false;
  attr.array[11]=.5;
  const {buffer}=bind(4);
  attr.array[11]=0;
  attr.array[12]=10;
  attr.addUpdateRange(12,1);
  attr.needsUpdate=true;
  bind(4);
  assert.equal(attr.updateRanges.length,0);
  assert.equal(buffer.data[11],.5);
  mesh.material.affineInstances=true;
  assert.equal(bind(4).buffer,buffer);
  attr.needsUpdate=true;
  assert.equal(bind(3).buffer,buffer);
  assert.deepEqual(buffer.data,attr.array);
});

test('both instance VAOs share one 64-byte stream through partial and full uploads',()=>{
  const {mesh,bind,uploads}=fixture(), attr=mesh.instanceMatrix;
  mesh.setMatrixAt(2,new Matrix4().makeTranslation(3,-5,7));
  const initial=bind(3);
  assert.deepEqual(initial.buffer.data,attr.array);
  attr.array[28]=12;
  attr.addUpdateRange(28,1);
  attr.needsUpdate=true;
  const fallback=bind(4);
  assert.notEqual(fallback.vao,initial.vao);
  assert.equal(fallback.buffer,initial.buffer);
  assert.deepEqual(fallback.buffer.data,attr.array);
  assert.equal(attr.updateRanges.length,0);
  attr.array[35]=.25;
  attr.needsUpdate=true;
  assert.equal(bind(4).vao,fallback.vao);
  assert.deepEqual(initial.buffer.data,attr.array);
  // Stage a future affine pose on the CPU, but send only its translation.
  // Clearing the range must not change how the current GPU row is interpreted.
  attr.array[35]=0;
  attr.array[44]=5;
  attr.addUpdateRange(44,1);
  attr.needsUpdate=true;
  assert.equal(bind(4).vao,fallback.vao);
  assert.equal(attr.updateRanges.length,0);
  assert.equal(initial.buffer.data[44],5);
  assert.equal(initial.buffer.data[35],.25);
  assert.equal(bind(4).vao,fallback.vao);
  attr.needsUpdate=true;
  assert.equal(bind(3).vao,initial.vao);
  assert.deepEqual(initial.buffer.data,attr.array);
  mesh.material.affineInstances=false;
  assert.equal(bind(4).vao,fallback.vao);
  assert.deepEqual(uploads.filter(([buffer])=>buffer===initial.buffer).map(([,offset,size])=>[offset,size]),
    [[0,192],[112,4],[0,192],[176,4],[0,192]]);
});
