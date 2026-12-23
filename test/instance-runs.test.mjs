import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {AfterframeRenderer, DoubleSide, DynamicDrawUsage, StaticDrawUsage, InstancedMesh, Mesh, MeshStandardMaterial, Matrix4,
  OrthographicCamera, PlaneGeometry, partitionInstances} from '../src/engine/index.js';
import {prepareInstanceRun} from '../src/engine/instance_batch.js';
import {createVertexStore} from '../src/engine/vertex_store.js';
import {opaqueGroupKey} from '../src/engine/transform_batch.js';

function fixture(counts = [3, 2, 1]) {
  const g = new PlaneGeometry(), m = new MeshStandardMaterial({transparent:true, opacity:.45, depthWrite:false});
  const renderer = Object.assign(Object.create(AfterframeRenderer.prototype), {instanceBatches:new Map()});
  const camera = new OrthographicCamera();
  const meshes = counts.map((count, j) => {
    const o = new InstancedMesh(g, m, count);
    for (let i = 0; i < count; i++) o.setMatrixAt(i, new Matrix4().makeTranslation(i + j * 10, 0, 0));
    o.position.set(j, j+1, 0);
    o.updateMatrixWorld();
    return o;
  });
  const run = (list = meshes) => prepareInstanceRun(renderer.instanceBatches, list.map(o=>({o, m:o.material})), 0, camera);
  return {g, m, renderer, meshes, run};
}

test('a run preserves local matrices, order, changing counts and versions without mutating sources', () => {
  const {renderer:r,meshes,run} = fixture([1,1,1,3]);
  const [a,b,c,d] = meshes;
  assert(r.batchInstances(meshes));
  const batch = r.instanceBatches.get(a), {mesh} = batch;
  const inspect = (list, expected) => {
    assert.equal(run(list), list.length);
    const got = Array.from({length:mesh.count}, (_,i) => mesh.instanceMatrix.array[i*16+12]);
    assert.deepEqual(got, expected);
    const slots = mesh.afTransformSlot;
    assert.deepEqual(Array.from({length:mesh.count}, (_, i) => slots.getX(Math.floor(i / slots.meshPerAttribute))),
      list.flatMap((o,i)=>Array(o.count).fill(i)));
    list.forEach((o,i)=>assert.equal(batch.worlds[16*i+12],o.position.x));
  };
  inspect([a,b,c], [0,10,20]);
  const versions = [mesh.instanceMatrix.version,mesh.afTransformSlot.version];
  b.position.x = -4;
  b.updateMatrixWorld();
  inspect([a,b,c], [0,10,20]);
  assert.deepEqual([mesh.instanceMatrix.version,mesh.afTransformSlot.version],versions);
  inspect([d,b], [30,31,32,10]);
  inspect([a,b,c], [0,10,20]); // trailing scratch slot was overwritten
  c.setMatrixAt(0, new Matrix4().makeTranslation(-5,0,0));
  c.instanceMatrix.needsUpdate = true;
  inspect([a,b,c], [0,10,-5]);
  d.count = 2;
  inspect([b,d,a], [10,30,31,0]);
  assert.equal(d.instanceMatrix.array[44],32);
});

test('unrelated draws, hooks, incompatible vertex layouts and winding changes split or decline the run', () => {
  const {g,m,renderer:r,meshes,run} = fixture();
  const [a,b,c] = meshes;
  assert.equal(r.batchInstances([a,a]),null);
  m.onBeforeCompile = () => {};
  assert.equal(r.batchInstances(meshes),null);
  assert.equal(r.instanceBatches.size,0);
  const handle = r.batchInstances(meshes,{shaderCompatible:true});
  assert(handle);
  assert.equal(run([a,new Mesh(g,m),b]),0);
  c.onBeforeRender = () => {};
  assert.equal(run(),2);
  b.scale.set(-1,1,1);
  b.updateMatrixWorld();
  assert.equal(run(),0);
  b.scale.x = 1;
  b.updateMatrixWorld();
  b.receiveShadow = true;
  assert.equal(run(),0);
  b.receiveShadow = false;
  m.onBeforeCompile = () => {};
  assert.equal(run(),0);
  let freed=0;
  r.instanceBatches.get(a).mesh.addEventListener('dispose',()=>freed++);
  b.dispose(); handle.dispose();
  assert.equal(freed,1); assert.equal(r.instanceBatches.size,0);
  b.setColorAt(0,m.color);
  assert.equal(r.batchInstances([a,b],{shaderCompatible:true}),null);
});

test('a large registration uses the sum of its largest sixteen inputs and splits overflow', () => {
  const {renderer:r,meshes,run} = fixture([100,...Array(22).fill(1)]);
  r.batchInstances(meshes);
  assert.equal(run(),16);
  assert.equal(r.instanceBatches.get(meshes[0]).mesh.instanceMatrix.count,115);
  meshes[1].instanceMatrix=meshes[0].instanceMatrix;
  meshes[1].count=100;
  assert.equal(run(),0);
  assert.equal(run(meshes.slice(1)),16);
});

test('equal runs reuse one static slot per mesh when counts, order and visibility change', () => {
  for (const size of [1, 2, 3, 4]) {
    const tiny = fixture([size, size, size]);
    const handle = tiny.renderer.batchInstances(tiny.meshes);
    assert.equal(tiny.run(), 3);
    const {mesh} = tiny.renderer.instanceBatches.get(tiny.meshes[0]);
    assert.ok(mesh.afTransformSlot.array.byteLength <= mesh.count);
    assert.equal(mesh.afTransformSlot.meshPerAttribute, size);
    handle.dispose();
  }
  const {renderer:r, meshes, run} = fixture(Array(20).fill(32));
  r.batchInstances(meshes);
  const {mesh} = r.instanceBatches.get(meshes[0]);
  assert.equal(run(), 16);
  const slots = mesh.afTransformSlot;
  assert.equal(mesh.count, 512);
  assert.equal(slots.count, 16);
  assert.equal(slots.meshPerAttribute, 32);
  assert.equal(slots.array.byteLength, 64);
  assert.equal(slots.usage, StaticDrawUsage);
  const initial = slots.array;
  for (const count of [32, 7, 1, 24, 32]) {
    for (const o of meshes) o.count = count;
    const order = meshes.slice(2, count === 7 ? 4 : 18).reverse();
    assert.equal(run(order), order.length);
    assert.equal(mesh.count, count * order.length);
    assert.equal(slots.meshPerAttribute, count);
    assert.equal(slots.array, initial);
    assert.equal(slots.version, 0);
    assert.deepEqual(slots.updateRanges, []);
    for (let i = 0; i < mesh.count; i++) {
      const slot = Math.floor(i / count);
      assert.equal(slots.getX(slot), slot);
      assert.equal(mesh.instanceMatrix.array[i * 16 + 12], order[slot].instanceMatrix.array[(i % count) * 16 + 12]);
    }
  }
});

test('a cached VAO follows equal and irregular run changes without truncation or stale slots', () => {
  const {renderer:r, meshes, run} = fixture([6, 6, 6, 6]);
  r.batchInstances(meshes);
  const {mesh} = r.instanceBatches.get(meshes[0]);
  const slots = mesh.afTransformSlot;
  let activeBuffer, activeVAO, allocations = 0, slotUploads = 0;
  const gl = {
    ARRAY_BUFFER:1, ELEMENT_ARRAY_BUFFER:2, FLOAT:3, FLOAT_MAT4:4, UNSIGNED_BYTE:5, UNSIGNED_SHORT:6,
    createBuffer() { allocations++; return {}; }, createVertexArray: () => ({}),
    getProgramParameter: () => 2,
    getActiveAttrib(_, i) { return i ? {name:'afTransformSlot', type:3, size:1} : {name:'instanceMatrix', type:4, size:1}; },
    getAttribLocation: (_, key) => key === 'afTransformSlot' ? 4 : 0,
    bindBuffer(_, value) { activeBuffer = value; }, bindVertexArray(vao) { activeVAO = vao; },
    deleteVertexArray() {}, deleteBuffer() {}, enableVertexAttribArray() {},
    vertexAttribPointer(index, size, type) {
      if (index === 4) { activeVAO.slots = activeBuffer; activeVAO.type = type; }
    },
    vertexAttribDivisor(index, divisor) { if (index === 4) activeVAO.divisor = divisor; },
    bufferData(_, data) {
      if (data === slots.array) slotUploads++;
      activeBuffer.data = data.slice();
    },
    bufferSubData(_, offset, data, start = 0, count = data.length) {
      if (data === slots.array) slotUploads++;
      activeBuffer.data.set(data.subarray(start, start + count), offset / data.BYTES_PER_ELEMENT);
    }
  };
  const store = createVertexStore(gl, {memory:{geometries:0}}), programs = [{}, {}];
  function inspect(counts, index = 0) {
    const list = meshes.slice(0, counts.length);
    list.forEach((o, i) => { o.count = counts[i]; });
    assert.equal(run(list), counts.length);
    const expected = counts.flatMap((n, i) => Array(n).fill(i));
    const draw = store.bind(mesh, programs[index]);
    assert.equal(draw.instances, expected.length);
    assert.equal(activeVAO.divisor, counts.every(n => n === counts[0]) ? counts[0] : 1);
    assert.equal(activeVAO.type, slots.array instanceof Float32Array ? gl.FLOAT : gl.UNSIGNED_BYTE);
    assert.deepEqual(Array.from({length: draw.instances}, (_, i) =>
      activeVAO.slots.data[Math.floor(i / activeVAO.divisor)]), expected);
  }
  inspect([6, 6, 6, 6]);
  inspect([2, 2], 1);
  inspect([3, 3]);
  assert.equal(slotUploads, 1, 'changing only the divisor never uploads the slot table');
  const buffers = allocations;
  inspect([3, 2, 3]);
  const dense = slots.array;
  inspect([3, 2, 3], 1);
  inspect([3, 3]);
  inspect([3, 3, 3, 3], 1);
  inspect([3, 3, 3, 2]); // unchanged prefix must be restored from repeated mode
  inspect([1, 1, 1, 1]);
  inspect([6, 2, 6, 6], 1);
  inspect([6, 6, 6, 6]);
  assert.equal(slots.array, dense);
  assert.equal(allocations, buffers);
  store.dispose();
});

test('dynamic staging uploads changed matrices and slots without changing source usage or ranges', () => {
  const {renderer:r, meshes, run} = fixture([5, 3, 4, 2]);
  const [a,b,c,d] = meshes;
  const sourceUsage = b.instanceMatrix.usage;
  b.instanceMatrix.addUpdateRange(0, 16);
  r.batchInstances(meshes);
  const {mesh} = r.instanceBatches.get(a);
  const matrix = mesh.instanceMatrix, slots = mesh.afTransformSlot;
  assert.equal(matrix.usage, DynamicDrawUsage);
  assert.equal(slots.usage, DynamicDrawUsage);
  run();
  const retained = matrix.updateRanges[0];
  matrix.clearUpdateRanges();
  slots.clearUpdateRanges();
  b.instanceMatrix.needsUpdate = true;
  run();
  assert.deepEqual(matrix.updateRanges, [{start:5*16, count:3*16}]);
  assert.equal(matrix.updateRanges[0], retained);
  assert.deepEqual(slots.updateRanges, []);
  // A second change before the first upload must include both dirty spans.
  d.instanceMatrix.needsUpdate = true;
  run();
  assert.deepEqual(matrix.updateRanges, [{start:5*16, count:9*16}]);
  matrix.clearUpdateRanges();
  b.count = 1;
  run([a,b,c]);
  assert.deepEqual(matrix.updateRanges, [{start:5*16, count:5*16}]);
  assert.deepEqual(slots.updateRanges, [{start:5, count:5}]);
  assert.equal(b.instanceMatrix.usage, sourceUsage);
  assert.deepEqual(b.instanceMatrix.updateRanges, [{start:0, count:16}]);
});

test('spatial density preserves the source prefix, bounds displaced surfaces and avoids re-upload', () => {
  const {meshes:[source]} = fixture([6]);
  source.material.transparent=false;
  source.material.depthWrite=true;
  source.material.onBeforeCompile = () => {};
  for (let i=0;i<6;i++) source.setMatrixAt(i,new Matrix4().makeTranslation(i%2*8,0,0));
  assert.throws(()=>partitionInstances(source,{cellSize:2}));
  for (const displacement of [-1,Infinity,NaN]) assert.throws(()=>partitionInstances(source,{cellSize:2,displacement}));
  const cities=partitionInstances(source,{cellSize:2,displacement:.5});
  assert.equal(cities.children.length,2);
  const versions=cities.children.map(c=>c.instanceMatrix.version);
  for(const n of [5,0,2,1,6]){
    cities.count=n;
    const ids=cities.children.flatMap(c=>Array.from({length:c.count},(_,i)=>cities.sourceId(c,i))).sort();
    assert.deepEqual(ids,Array.from({length:n},(_,i)=>i));
    for(const cell of cities.children) {
      assert.equal(cities.sourceId(cell,cell.count),undefined);
      assert.equal(cell.boundingBox.max.y,1);
    }
  }
  assert.throws(()=>{cities.count=7;});
  assert.deepEqual(cities.children.map(c=>c.instanceMatrix.version),versions);
  cities.dispose();
});

test('opaque grouping is opt-in and turns off for changes to visibility semantics', () => {
  const r = Object.assign(Object.create(AfterframeRenderer.prototype), {batches:new Map()});
  const m = new MeshStandardMaterial({side:DoubleSide});
  const parts=Array.from({length:4},()=>new Mesh(new PlaneGeometry(),m));
  r.batchMeshes(parts.slice(0,2));r.batchMeshes(parts.slice(2),{groupOpaque:true});
  const keys=()=>parts.map(o=>opaqueGroupKey(r.batches,o,m));
  const [a,b,c,d]=keys();
  assert.equal(a+b,0);assert(c>0 && c===d);
  m.depthWrite=false;assert.deepEqual(keys(),[0,0,0,0]);
  m.depthWrite=true;m.transparent=true;assert.deepEqual(keys(),[0,0,0,0]);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('transparent runs preserve sorted framebuffer pixels through motion, insertions and disposal', { timeout: 60000 }, async () => {
  const { chromium, firefox, webkit } = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = { chromium, edge: chromium, firefox, webkit };
  assert(Object.hasOwn(engines, name));
  const browser = await engines[name].launch(name === 'edge' ? { channel: 'msedge' } : {});
  try {
    const page = await browser.newPage();
    const failures = [];
    page.on('pageerror', e => failures.push(e.message));
    page.on('console', message => { if (message.type() === 'error') failures.push(message.text()); });
    // Serve the real ES modules on an isolated origin with no network access.
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://127.0.0.1:4178') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Transforms</title>' });
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      const body = await readFile(new URL('..' + url.pathname, import.meta.url));
      return route.fulfill({ contentType: 'text/javascript', body });
    });
    await page.goto('http://127.0.0.1:4178/');
    const result = await page.evaluate(async () => {
      const AF = await import('/src/engine/index.js');
      const canvas = document.createElement('canvas');
      canvas.width=160; canvas.height=100;
      const r=new AF.AfterframeRenderer({canvas,antialias:false});
      const scene=new AF.Scene(), camera=new AF.OrthographicCamera(-1.6,1.6,1,-1,.1,12);
      camera.position.z=4;
      const g=new AF.PlaneGeometry(.9,.9);
      const m=new AF.MeshStandardMaterial({transparent:true,opacity:.54,depthWrite:false,color:0xff8899});
      scene.add(new AF.AmbientLight(0xffffff,1.2));
      const nodes=Array.from({length:6},(_,i)=>{
        const a=new AF.InstancedMesh(g,m,2);
        a.setMatrixAt(0,new AF.Matrix4().makeTranslation(-.24,.13,0));
        a.setMatrixAt(1,new AF.Matrix4().makeTranslation(.13,-.17,0));
        a.position.set(i*.32-.9,0,i*.17);
        a.rotation.y=i*.063;
        scene.add(a);
        return a;
      });
      const divider=new AF.Mesh(g,new AF.MeshStandardMaterial({transparent:true,color:0x2255ff,opacity:.7,depthWrite:false}));
      divider.position.z=.4; scene.add(divider);
      const gl=r.getContext(), frames=[];
      function render(){
        r.render(scene,camera);
        const bytes=new Uint8Array(160*100*4);
        gl.readPixels(0,0,160,100,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
        return {bytes,calls:r.info.render.calls,tris:r.info.render.triangles,error:gl.getError()};
      }
      const handle=r.batchInstances(nodes), registered=r.instanceBatches;
      if(!handle)throw Error('Unexpected rejection');
      r.compile(scene,camera);
      for(let i=0;i<6;i++){
        if(i===1){nodes[1].position.x-=.23;nodes[1].count=1;}
        if(i===2){nodes[0].position.z=.93;nodes[1].count=2;}
        if(i===3){nodes[1].visible=false;nodes[2].position.x=9;}
        if(i===4){nodes[5].setMatrixAt(0,new AF.Matrix4().makeTranslation(-.7,.1,0));nodes[5].instanceMatrix.needsUpdate=true;}
        if(i===5)handle.dispose();
        r.instanceBatches=new Map(); const ref=render();
        r.instanceBatches=registered; const actual=render();
        frames.push({same:ref.bytes.every((x,j)=>x===actual.bytes[j]),
          visible:ref.bytes.filter((x,j)=>j%4===0&&x).length,
          before:ref.calls,after:actual.calls,triangles:ref.tris===actual.tris,error:ref.error||actual.error});
      }
      r.dispose();
      return frames;
    });
    assert.deepEqual(failures,[]);
    for (const [i,f] of result.entries()){
      assert.equal(f.error,0);
      assert(f.visible>1000);
      assert(f.same && f.triangles,JSON.stringify(f));
      if(i===0)assert.deepEqual([f.before,f.after],[7,3]);
      if(i===5)assert.equal(f.before,f.after);
      else assert(f.before>f.after);
    }
  } finally {await browser.close();}
});
