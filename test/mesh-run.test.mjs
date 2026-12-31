import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  AfterframeRenderer, Color, InstancedMesh, Mesh, MeshPhysicalMaterial, MeshStandardMaterial,
  OrthographicCamera, PlaneGeometry, Scene
} from '../src/engine/index.js';
import {reflectGPUInputs} from '../src/engine/fiber.js';
import {createVertexStore} from '../src/engine/vertex_store.js';

function fixture(){
  const scene=new Scene(),camera=new OrthographicCamera(),geometry=new PlaneGeometry();
  camera.position.z=8;
  const material=new MeshStandardMaterial(),draws=[],binds=[],handle={};
  const renderer=Object.assign(Object.create(AfterframeRenderer.prototype),{
    gl:{isContextLost:()=>false},shadowMap:{enabled:false},emissive:new Color(),
    info:{render:{frame:0}},activeTarget:null,instanceBatches:new Map(),batches:new Map(),
    clear(){},enableWrites(){},
    programs:{prepare(m,o){
      const receive=o.receiveShadow;
      return {program:{program:handle,getUniforms:()=>[]},submit(frame,obj,mode,start,count,index,instances){
        draws.push({x:frame.u.modelMatrix.elements[12],receive,instances,count,start});
      }};
    }},
    vertices:{bind(o){
      binds.push(o);
      return {indexType:0,stride:1,count:o.geometry.index.count,mode:4,instances:o.isInstancedMesh?o.count:null};
    }}
  });
  const meshes=Array.from({length:5},(_,i)=>{
    const o=new Mesh(geometry,material);
    scene.add(o);o.position.x=i;o.frustumCulled=false;o.renderOrder=i;
    return o;
  });
  function draw(){binds.length=draws.length=0;renderer.render(scene,camera);}
  return {scene,camera,geometry,material,meshes,draws,binds,draw,renderer};
}

test('adjacent meshes share one layout and still update all object inputs on every pass',()=>{
  const {meshes,draws,binds,draw,geometry}=fixture();
  draw();
  assert.equal(binds.length,1);
  assert.deepEqual(draws.map(x=>x.x),[0,1,2,3,4]);
  meshes[1].position.x=23;
  geometry.setDrawRange(3,3);
  draw();
  assert.equal(binds.length,1);
  assert.deepEqual(draws.map(x=>x.x),[0,23,2,3,4]);
  assert.ok(draws.every(x=>x.start===3&&x.count===3));
  assert.equal(meshes[1].modelViewMatrix.elements[12],23);
});

test('a stable glass capture reuses ordinary poses only within one render',()=>{
  const {renderer,meshes,scene,draw,draws}=fixture();
  const pane=new Mesh(new PlaneGeometry(),new MeshPhysicalMaterial({transmission:1}));
  pane.frustumCulled=false;
  scene.add(pane);
  renderer.profile={compact:false};
  renderer.gl.drawingBufferWidth=renderer.gl.drawingBufferHeight=100;
  renderer.textures={canCapture:()=>false};
  renderer.setRenderTarget=t=>{renderer.activeTarget=t;};
  let calls=0;
  const {normalMatrix}=meshes[0],get=normalMatrix.getNormalMatrix;
  normalMatrix.getNormalMatrix=function(m){calls++;return get.call(this,m);};
  draw();
  assert.equal(calls,2);
  renderer.reuseCaptureTransforms=true;
  calls=0;draw();
  assert.equal(calls,1);
  assert.equal(draws.length,11);
  meshes[0].position.x=5;
  calls=0;draw();
  assert.equal(calls,1);
  assert.equal(meshes[0].modelViewMatrix.elements[12],5);
  meshes[3].onBeforeRender=()=>{};
  calls=0;draw();
  assert.equal(calls,2);
});

test('nested hooks and changing layouts break the run in both directions',()=>{
  const {meshes,draws,binds,draw,renderer,camera}=fixture();
  const child=new Scene(),other=new Mesh(new PlaneGeometry(1,1,2,2),meshes[0].material);
  other.frustumCulled=false;
  child.add(other);
  meshes[2].onBeforeRender=()=>{meshes[2].geometry=other.geometry;};
  meshes[2].onAfterRender=()=>renderer.render(child,camera);
  draw();
  assert.deepEqual(binds.map(o=>o.id),[meshes[0],meshes[2],other,meshes[3]].map(o=>o.id));
  assert.deepEqual(draws.map(x=>x.count),[6,6,24,24,6,6]);
});

test('separate shadow variants, instanced attributes, geometry groups and material changes bind again',()=>{
  const {meshes,draws,binds,draw,scene,geometry,material}=fixture();
  meshes[1].receiveShadow=true;
  meshes[3].material=new MeshStandardMaterial();
  geometry.addGroup(0,3,0);
  meshes[4].material=[material];
  const batch=new InstancedMesh(geometry,material,6);
  batch.renderOrder=5;batch.frustumCulled=false;scene.add(batch);
  draw();
  assert.equal(binds.length,6);
  assert.deepEqual(draws.map(x=>x.receive),[false,true,false,false,false,false]);
  assert.equal(draws[4].count,3);
  assert.equal(draws[5].instances,6);
  for(const key of ['afTransformSlot','instanceMatrix','instanceColor']){
    meshes[1].receiveShadow=false;
    meshes[1][key]={};
    draw();
    assert.equal(binds.length,6);
    delete meshes[1][key];
  }
});

test('alternating transparent materials share an existing VAO without sharing uniforms or ordering',()=>{
  const {renderer,meshes,material,binds,draw}=fixture();
  const second=new MeshStandardMaterial();
  material.transparent=second.transparent=true;
  const program={program:{},getUniforms:()=>[]},events=[];
  meshes[1].material=meshes[3].material=second;
  const prepared=[];
  renderer.programs.prepare=m=>{
    prepared.push(m.id);
    return {program,submit:(frame,obj)=>events.push([m.id,obj.id])};
  };
  draw();
  assert.equal(binds.length,1);
  assert.deepEqual(prepared,[material.id,second.id]);
  assert.deepEqual(events,meshes.map(o=>[o.material.id,o.id]));
  // An intervening hook must invalidate the shared binding on both sides.
  meshes[2].onBeforeRender=()=>{};
  draw();
  assert.deepEqual(binds.map(o=>o.id),[meshes[0],meshes[2],meshes[3]].map(o=>o.id));
});

test('an upload callback replacing the shared index takes effect on the next mesh',()=>{
  const {renderer,geometry,draws,draw}=fixture();
  const gl={createBuffer:()=>({}),createVertexArray:()=>({}),getProgramParameter:()=>0,
    bindBuffer(){},bindVertexArray(){},bufferData(){},deleteBuffer(){},UNSIGNED_SHORT:5123};
  renderer.vertices=createVertexStore(gl,{memory:{geometries:0}});
  geometry.index.onUpload(()=>geometry.setIndex([0,1,2]));
  draw();
  assert.deepEqual(draws.map(x=>x.count),[6,3,3,3,3]);
});

test('a first-link callback can invalidate the material for the next mesh',()=>{
  const {renderer,draw,material}=fixture(),programs=[],versions=[];
  const variant={program:{program:0,getUniforms:()=>[]},custom:{}};
  renderer.gl={...renderer.gl,useProgram:id=>programs.push(id),enable(){},disable(){},
    colorMask(){},depthMask(){},cullFace(){},frontFace(){}};
  renderer.state={};
  renderer.stream={draw(){}};
  const second={program:{program:1,getUniforms:()=>[]},custom:{}};
  material.onBeforeCompile=()=>{material.needsUpdate=true;};
  renderer.programs.prepare=m=>{
    versions.push(m.version);
    if(versions.length===1){m.onBeforeCompile();return variant;}
    return second;
  };
  draw();
  // Both first links require a recheck before the new variant can be reused.
  assert.deepEqual(versions,[0,1,1]);
  assert.deepEqual(programs,[0,1]);
});

test('matrix staging survives typed uploads, JS arrays, and in-place edits smaller than float32 precision',()=>{
  for(const width of [9,16]){
    const captured=[],upload=(_loc,_transpose,values)=>captured.push([...values]);
    const gl={FLOAT_MAT3:3,FLOAT_MAT4:4,getProgramParameter:()=>1,getUniformLocation:()=>1,
      getActiveUniform:()=>({type:Math.sqrt(width),name:'transform',size:1}),
      uniformMatrix3fv:upload,uniformMatrix4fv:upload};
    const [field]=reflectGPUInputs(gl,{});
    const first=Array.from({length:width},(_,i)=>i);
    field.write({elements:first});
    const typed=new Float32Array(first);typed[0]=77;
    field.write(typed);
    const next=[...typed];next[width-1]=99;
    field.write(next);
    field.write(next);
    assert.equal(captured.length,3);
    assert.deepEqual(captured[2],next);
    next[width-1]+=1e-10;
    field.write(next);
    assert.equal(captured.length,4);
    assert.deepEqual(captured[3],captured[2]);
  }
});
