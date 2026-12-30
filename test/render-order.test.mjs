import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  AfterframeRenderer, DirectionalLight, Mesh, MeshStandardMaterial, PerspectiveCamera,
  PlaneGeometry, Scene, Vector3
} from '../src/engine/index.js';

// Record the queue presented to submit() without requiring a WebGL context.
function fixture() {
  const scene = new Scene(), camera = new PerspectiveCamera(), trace = [];
  camera.position.z = 8;
  const renderer = Object.assign(Object.create(AfterframeRenderer.prototype), {
    gl:{isContextLost:()=>false,colorMask(){},depthMask(){},clear(){},LEQUAL:515},
    info:{render:{frame:0}}, shadowMap:{enabled:false,autoUpdate:true}, maxShadow:1024,
    instanceBatches:new Map(), batches:new Map(), activeTarget:null,
    clear(){}, enableWrites(){}, setRenderTarget(value){this.activeTarget = value;},
    submit({o,m,group},scene,camera,frame,depth=false){trace.push([depth,o.id,m.id,group?.start]);}
  });
  function draw() {
    trace.length = 0;
    renderer.render(scene,camera);
    return trace;
  }
  return {renderer,scene,camera,draw};
}

// Reference order from a fresh traversal and stable sort on each pass.
function expected(scene,camera,shadow=false) {
  const opaque = [], alpha = [];
  scene.traverseVisible(o=>{
    if (!o.geometry || !o.layers.test(camera.layers) || (shadow && !o.castShadow)) return;
    const z = -new Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z;
    function push(m,group) {
      if (m.visible) (!shadow && m.transparent ? alpha : opaque).push({o,m,group,z});
    }
    if (Array.isArray(o.material)) for (const group of o.geometry.groups) push(o.material[group.materialIndex],group);
    else push(o.material);
  });
  opaque.sort((a,b)=>a.o.renderOrder-b.o.renderOrder || a.m.id-b.m.id || a.z-b.z || a.o.id-b.o.id);
  alpha.sort((a,b)=>a.o.renderOrder-b.o.renderOrder || b.z-a.z || a.o.id-b.o.id);
  return opaque.concat(alpha).map(({o,m,group})=>[shadow,o.id,m.id,group?.start]);
}

test('camera turns, depth crossings, changing membership and shadow passes match fresh sorts', () => {
  const {scene,camera,renderer,draw} = fixture();
  const geometry = new PlaneGeometry(), sun = new DirectionalLight();
  sun.castShadow = true;
  scene.add(sun);
  renderer.shadowMap.enabled = true;
  const materials = Array.from({length:4},(_,i)=>new MeshStandardMaterial({transparent:i===0}));
  const meshes = Array.from({length:128},(_,i)=>{
    const mesh = new Mesh(geometry,materials[i%4]);
    mesh.frustumCulled = false;
    mesh.castShadow = i%3!==0;
    mesh.position.set(Math.cos(i),0,Math.sin(i));
    scene.add(mesh);
    return mesh;
  });
  for (let tick=0; tick<60; tick++) {
    camera.rotation.y = tick*.02;
    sun.position.set(4,1,tick-30);
    if (tick===12) meshes[15].layers.disable(0);
    if (tick===18) meshes[17].visible = false;
    if (tick===21) [meshes[0].material,meshes[1].material] = [meshes[1].material,meshes[0].material];
    if (tick===24) materials[2].transparent = true;
    if (tick===25) scene.children.reverse();
    if (tick===30) for (const [i,mesh] of meshes.entries()) mesh.renderOrder = i%5;
    if (tick===31) for (const mesh of meshes) mesh.renderOrder *= -1;
    if (tick===38) meshes[5].renderOrder = NaN;
    if (tick===39) meshes[5].renderOrder = 1;
    if (tick===41) meshes[3].castShadow = false;
    assert.deepEqual(draw(),expected(scene,sun.shadow.camera,true).concat(expected(scene,camera)));
  }
});

test('equal group keys retain traversal order after the previous frame sorted them differently', () => {
  const {scene,camera,draw} = fixture();
  const a = new MeshStandardMaterial(), b = new MeshStandardMaterial(), geometry = new PlaneGeometry();
  geometry.addGroup(0,3,0);
  geometry.addGroup(3,3,1);
  const mesh = new Mesh(geometry,[b,a]);
  scene.add(mesh);
  assert.deepEqual(draw().map(row=>row[3]),[3,0]);
  mesh.material[0] = a;
  assert.deepEqual(draw().map(row=>row[3]),[0,3]);
  a.transparent = true;
  assert.deepEqual(draw(),expected(scene,camera));
  geometry.groups.reverse();
  assert.deepEqual(draw().map(row=>row[3]),[3,0]);
});

test('coherent passes require only linear comparisons and release all borrowed records', () => {
  const {renderer,scene,draw} = fixture();
  const geometry = new PlaneGeometry();
  let reads = 0;
  const n = 512;
  for (let i=0; i<n; i++) {
    const material = new MeshStandardMaterial();
    Object.defineProperty(material,'id',{get(){reads++;return i*157%n;}});
    scene.add(new Mesh(geometry,material));
  }
  const initial = draw().slice();
  reads = 0;
  assert.deepEqual(draw(),initial);
  assert.ok(reads<=4*n);
  const submit = renderer.submit;
  renderer.submit = ()=>{throw Error('interrupted');};
  assert.throws(draw,/interrupted/);
  const list = renderer.renderScratch.list;
  for (const key of ['spare','opaque','alpha','glass']) assert.equal(list[key].length,0);
  assert.ok(list.items.every(item=>item.o===null && item.m===null && item.group===null));
  renderer.submit = submit;
  assert.deepEqual(draw(),initial);
});

test('one-off queues above the pool cap avoid retaining a large permutation', () => {
  const {renderer,scene,draw} = fixture();
  const geometry = new PlaneGeometry();
  for (let i=0; i<4097; i++) geometry.addGroup(i*3,3,0);
  scene.add(new Mesh(geometry,[new MeshStandardMaterial()]));
  assert.equal(draw().length,4097);
  const list = renderer.renderScratch.list;
  assert.equal(list.items.length,4096);
  assert.equal(list.opaqueOrder.length,0);
});
