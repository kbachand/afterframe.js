import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  AfterframeRenderer, AmbientLight, Color, DirectionalLight, Fog, InstancedMesh, Mesh, createNodeFiber,
  OrthographicCamera, PlaneGeometry, PointLight, Scene, ShaderMaterial
} from '../src/engine/index.js';
import {clipPlanes, collectLighting, captureLighting, culled} from '../src/engine/lighting.js';

// Track context-wide ARRAY_BUFFER separately from each VAO's element binding.
// The store must upload to the right buffer even when the VAO does not change.
function setup(t) {
  const stats = {arrays: 0, vaos: 0, clears: 0, colors: [], uploads: [], draws: []};
  let vao, array;
  const gl = {
    canvas: Object.assign(new EventTarget(), {width: 320, height: 240}),
    MAX_VIEWPORT_DIMS: 1, ACTIVE_ATTRIBUTES: 2, ACTIVE_UNIFORMS: 3, TRIANGLES: 4,
    ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, FLOAT_MAT4: 7, FLOAT_VEC3: 8, FLOAT: 9, UNSIGNED_SHORT: 10,
    getParameter(key) {return key === 1 ? [4096, 4096] : 4096;},
    getShaderPrecisionFormat: () => ({precision: 23}), getSupportedExtensions: () => [],
    getExtension: () => null, isContextLost: () => false,
    createProgram: () => ({}), createShader: () => ({}), createVertexArray: () => ({}), createBuffer: () => ({}),
    getProgramParameter(_, key) {return key === this.ACTIVE_ATTRIBUTES ? 2 : key === this.ACTIVE_UNIFORMS ? 0 : true;},
    getActiveAttrib(_, i) {return {name: i ? 'instanceMatrix' : 'position', type: i ? this.FLOAT_MAT4 : this.FLOAT_VEC3, size: 1};},
    getAttribLocation(_, key) {return key === 'position' ? 0 : 1;},
    bindVertexArray(next) {vao = next; stats.vaos++;},
    bindBuffer(target, buffer) {
      if (target === this.ARRAY_BUFFER) {array = buffer; stats.arrays++;}
      else vao.index = buffer;
    },
    deleteBuffer(buffer) {if (array === buffer) array = null;},
    deleteVertexArray(value) {if (vao === value) vao = null;},
    vertexAttribPointer(slot) {vao[slot] = array;},
    bufferData(target, data) {(target === this.ARRAY_BUFFER ? array : vao.index).data = data.slice();},
    bufferSubData(target, offset, data, start = 0, count = data.length) {
      const buffer = target === this.ARRAY_BUFFER ? array : vao.index;
      stats.uploads.push([offset, count]);
      buffer.data.set(data.subarray(start, start + count), offset / data.BYTES_PER_ELEMENT);
    },
    clearColor(...rgba) {stats.colors.push(rgba);}, clear() {stats.clears++;},
    drawElementsInstanced(mode, count, type, offset, instances) {
      assert.equal(count, vao.index.data.length);
      stats.draws.push([instances, vao[0].data[0], vao[1].data[12]]);
    },
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {}, bindAttribLocation() {},
    deleteShader() {}, deleteProgram() {}, drawArraysInstanced() {}, useProgram() {}, enable() {}, disable() {},
    colorMask() {}, depthMask() {}, depthFunc() {}, cullFace() {}, frontFace() {}, vertexAttribDivisor() {},
    enableVertexAttribArray() {}, bindFramebuffer() {}, viewport() {}
  };
  const renderer = new AfterframeRenderer({context: gl, alpha: true});
  const material = new ShaderMaterial({
    vertexShader: 'void main(){gl_Position=instanceMatrix*vec4(position,1.0);}',
    fragmentShader: 'void main(){gl_FragColor=vec4(1.0);}'
  });
  const camera = new OrthographicCamera(-2, 2, 2, -2, .1, 30), scene = new Scene();
  camera.position.z = 5;
  const mesh = new InstancedMesh(new PlaneGeometry(), material, 4);
  mesh.frustumCulled = false;
  scene.add(mesh);
  t.after(() => renderer.dispose());
  return {gl, renderer, camera, mesh, scene, stats, draw: () => renderer.render(scene, camera)};
}

test('ordinary siblings reuse a material program while binding distinct vertex layouts', t => {
  const {gl, renderer, mesh, scene, draw} = setup(t);
  scene.remove(mesh);
  const parameter = gl.getProgramParameter;
  gl.getProgramParameter = (p,k) => k === gl.ACTIVE_ATTRIBUTES ? 1 : parameter.call(gl,p,k);
  const counts = [];
  gl.drawElements = (_,count) => counts.push(count);
  const parts = [1,2,3,4].map(n => new Mesh(new PlaneGeometry(1,1,n,1),mesh.material));
  parts[3].geometry.setAttribute('color',parts[3].geometry.attributes.normal.clone());
  scene.add(...parts);
  draw();
  counts.length = 0;
  const prepare = t.mock.method(renderer.programs,'prepare');
  draw();
  assert.deepEqual(counts,[6,12,18,24]);
  assert.equal(prepare.mock.callCount(),2);
  parts[1].onBeforeRender = () => {};
  prepare.mock.resetCalls();
  draw();
  assert.equal(prepare.mock.callCount(),4);
});

test('a changing instance stream keeps its bindings while every pose is submitted', t => {
  const {mesh, stats, draw} = setup(t);
  draw();
  const initial = stats.arrays;
  for (let i = 1; i <= 10; i++) {
    mesh.instanceMatrix.array[12] = i;
    mesh.instanceMatrix.needsUpdate = true;
    draw();
    assert.deepEqual(stats.draws.at(-1), [4, -.5, i]);
  }
  assert.equal(stats.draws.length, 11);
  assert.equal(stats.clears, 11);
  assert.equal(stats.uploads.length, 10);
  assert.equal(stats.arrays, initial);
  assert.equal(stats.vaos, 1);
  assert.deepEqual(stats.colors, [[0, 0, 0, 0]]);
  mesh.geometry.attributes.position.setX(0, -.75).needsUpdate = true;
  draw();
  mesh.instanceMatrix.array[12] = 42;
  mesh.instanceMatrix.addUpdateRange(12, 1);
  mesh.instanceMatrix.needsUpdate = true;
  draw();
  assert.equal(stats.arrays, initial + 2);
  assert.deepEqual(stats.uploads.at(-1), [48, 1]);
  assert.deepEqual(stats.draws.at(-1), [4, -.75, 42]);
});

test('one node fiber sends only eight moving translations from a 4096-instance mesh', t => {
  const {mesh, stats, scene, draw} = setup(t);
  const field = new InstancedMesh(mesh.geometry, mesh.material, 4096);
  scene.remove(mesh);
  scene.add(field);
  const fiber = createNodeFiber({
    trackNames: ['x', 'y', 'z'], fibers: [{tracks: ['x', 'y', 'z'], slot: 'lift'}],
    sample(t, out) {out.x = t; out.y = 2 * t; out.z = -t; return out;}
  }, {lift: Array.from({length: 8}, (_, i) => ({mesh: field, instance: i * 512, property: 'position'}))});
  t.after(() => fiber.dispose());
  draw();
  fiber.sample(1);
  draw();
  assert.equal(stats.draws.at(-1)[0], 4096);
  assert.equal(stats.uploads.length, 8);
  assert.equal(stats.uploads.reduce((total, [, n]) => total + 4 * n, 0), 96);
  for (let i = 0; i < 8; i++) assert.deepEqual(stats.uploads[i], [64 * i * 512 + 48, 3]);
  for (let i = 0; i < 10; i++) { fiber.sample(1); draw(); }
  assert.equal(stats.uploads.length, 8);
  assert.equal(stats.draws.length, 12);
});

test('a renderer that missed an intermediate upload gets the complete current pose', t => {
  const a = setup(t), b = setup(t);
  b.mesh.instanceMatrix = a.mesh.instanceMatrix;
  const buffer = a.mesh.instanceMatrix;
  a.draw();
  b.draw();
  buffer.array[12] = 7;
  buffer.addUpdateRange(12, 1);
  buffer.needsUpdate = true;
  a.draw();
  buffer.array[28] = 11;
  buffer.addUpdateRange(28, 1);
  buffer.needsUpdate = true;
  b.draw();
  assert.equal(b.stats.draws.at(-1)[2], 7);
  assert.deepEqual(b.stats.uploads.at(-1), [0, buffer.array.length]);
  assert.deepEqual(a.stats.uploads.at(-1), [48, 1]);
});

test('switching objects, release, foreign bindings and context restoration reacquire the correct state', t => {
  const {gl, renderer, mesh, scene, stats, draw} = setup(t);
  draw();
  const other = new InstancedMesh(mesh.geometry, mesh.material, 2);
  other.instanceMatrix.array[12] = 9;
  other.frustumCulled = false;
  scene.add(other);
  draw();
  assert.deepEqual(stats.draws.slice(-2), [[4, -.5, 0], [2, -.5, 9]]);
  scene.remove(other);
  other.dispose();
  draw();
  gl.bindVertexArray({});
  gl.bindBuffer(gl.ARRAY_BUFFER, {});
  gl.clearColor(1, 1, 1, 1);
  renderer.resetState();
  mesh.instanceMatrix.array[12] = 6;
  mesh.instanceMatrix.needsUpdate = true;
  draw();
  assert.deepEqual(stats.draws.at(-1), [4, -.5, 6]);
  assert.deepEqual(stats.colors.at(-1), [0, 0, 0, 0]);
  scene.background = new Color(.4, .7, .1);
  draw();
  scene.background.r = .9;
  draw();
  const expected = scene.background.clone().convertLinearToSRGB();
  assert.deepEqual(stats.colors.at(-1), [expected.r, expected.g, expected.b, 1]);
  const before = stats.colors.length;
  gl.canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true}));
  gl.canvas.dispatchEvent(new Event('webglcontextrestored'));
  draw();
  assert.equal(stats.colors.length, before + 1);
  assert.deepEqual(stats.draws.at(-1), [4, -.5, 6]);
});

test('sphere culling delays the scale calculation until the center crosses a plane', t => {
  const {mesh}=setup(t);
  mesh.frustumCulled=true;
  mesh.computeBoundingSphere();
  mesh.boundingSphere.radius=.25;
  const world=mesh.matrixWorld, scale=world.getMaxScaleOnAxis.bind(world);
  let reads=0;
  world.getMaxScaleOnAxis=()=>{reads++;return scale();};
  const lens=new OrthographicCamera(-1,1,1,-1,1,9);
  lens.position.z=5;
  lens.updateMatrixWorld();
  const planes=clipPlanes(lens);
  const check=(x,y,expected,count)=>{
    mesh.position.set(x,y,0);
    mesh.scale.set(2,1,1);
    mesh.updateMatrixWorld(true);
    reads=0;
    assert.equal(culled(mesh,planes),expected);
    assert.equal(reads,count);
  };
  check(0,0,false,0);
  check(1,1,false,0);
  check(1.5,1.4,false,1);
  check(-1.3,1.51,true,1);
  mesh.boundingSphere.radius=-1;
  check(0,0,true,1);
});

test('clip planes are computed only when a visible object requests frustum testing', t => {
  const {camera, mesh, stats, draw} = setup(t);
  let reads = 0;
  const elements = camera.projectionMatrix.elements;
  Object.defineProperty(camera.projectionMatrix, 'elements', {get() {reads++; return elements;}});
  mesh.position.x = 30;
  draw();
  assert.equal(reads, 0);
  mesh.frustumCulled = true;
  draw();
  assert.ok(reads > 0);
  assert.equal(stats.draws.length, 1);
  mesh.position.x = 0;
  draw();
  assert.equal(stats.draws.length, 2);
});

test('lighting inputs remain independent across passes, including custom names and fog conversion', () => {
  const scene = new Scene(), camera = new OrthographicCamera();
  const renderer = {shadowMap: {enabled: false}, toneMappingExposure: 1, getRenderTarget: () => null};
  scene.fog = new Fog(0x806040, 2, 8);
  scene.add(new AmbientLight(0xffffff, .3), new DirectionalLight(0xffffff, 2), new PointLight(0xffffff, 4));
  const first = collectLighting(scene, camera, renderer).u;
  assert.equal(first.constructor, undefined);
  assert.equal(first.toString, undefined);
  assert.equal(first.afAmbient.r, .3);
  assert.equal(first['directionalLights[0].color'].r, 2);
  assert.equal(first.afEmission[0], 4);
  assert.deepEqual(first.fogColor, scene.fog.color.clone().convertLinearToSRGB());
  renderer.getRenderTarget = () => ({});
  scene.clear();
  const second = collectLighting(scene, camera, renderer).u;
  assert.equal(second.fogColor, scene.fog.color);
  assert.equal(second.afAmbient.r, 0);
  assert.equal(second.afEmission, undefined);
  assert.equal(second['directionalLights[0].color'], undefined);
  assert.equal(first.afAmbient.r, .3);
});

test('vertex preparation warms each layout without presenting, and normal draws see subsequent edits', t => {
  const {renderer, camera, mesh, scene, stats, draw} = setup(t);
  renderer.compile(scene, camera);
  const steps = renderer.prepareVertexSteps(scene, camera);
  assert.equal(steps.next().done, false);
  assert.equal(stats.clears, 0);
  assert.equal(stats.vaos, 1);
  assert.deepEqual(stats.draws, []);
  assert.deepEqual(steps.next(), {done: true, value: 1});
  mesh.instanceMatrix.array[12] = 8;
  mesh.instanceMatrix.needsUpdate = true;
  draw();
  assert.deepEqual(stats.draws, [[4, -.5, 8]]);
  assert.equal(stats.vaos, 1);
  assert.equal(stats.clears, 1);
});

test('cancelled or stale warmups cannot draw, keep running across a context reset or invoke render hooks', t => {
  const {gl, renderer, camera, mesh, scene, stats, draw} = setup(t);
  const second = new InstancedMesh(mesh.geometry, mesh.material, 1);
  scene.add(second);
  const steps = renderer.prepareVertexSteps(scene, camera);
  steps.next();
  gl.canvas.dispatchEvent(new Event('webglcontextlost', {cancelable: true}));
  gl.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(steps.next().done, true);
  let calls = 0;
  second.onBeforeRender = () => calls++;
  assert.equal([...renderer.prepareVertexSteps(scene, camera)].length, 1);
  assert.equal(calls, 0);
  assert.equal(stats.draws.length, 0);
  draw();
  assert.equal(calls, 1);
  assert.equal(stats.draws.length, 2);
});

test('one traversal gathers unshadowed lights and draws, retaining the late shadow path', t => {
  const {scene, renderer, draw, stats} = setup(t);
  const visit = t.mock.method(scene, 'traverseVisible');
  scene.add(new AmbientLight());
  draw();
  assert.equal(visit.mock.callCount(), 1);
  renderer.shadowMap.enabled = true;
  draw();
  assert.equal(visit.mock.callCount(), 3);
  assert.equal(stats.draws.length, 2);
});

test('a retained layout observes array type changes in both programs sharing one attribute', t => {
  const {gl, mesh, draw} = setup(t);
  gl.BYTE = 27;
  const pointer = t.mock.method(gl, 'vertexAttribPointer');
  const position = mesh.geometry.attributes.position;
  const original = mesh.material;
  const second = new ShaderMaterial({vertexShader: original.vertexShader + '\n ', fragmentShader: original.fragmentShader});
  draw();
  mesh.material = second;
  draw();
  position.array = new Int8Array(position.array.length);
  position.normalized = true;
  draw();
  mesh.material = original;
  draw();
  const bindings = () => pointer.mock.calls.filter(c => c.arguments[0] === 0).map(c => c.arguments[2]);
  assert.deepEqual(bindings(), [gl.FLOAT, gl.FLOAT, gl.BYTE, gl.BYTE]);
  position.array = new Float32Array(position.array.length);
  draw();
  mesh.material = second;
  draw();
  assert.deepEqual(bindings(), [gl.FLOAT, gl.FLOAT, gl.BYTE, gl.BYTE, gl.FLOAT, gl.FLOAT]);
  position.itemSize = 5;
  assert.throws(draw, /Invalid vertex layout/);
});

test('nested renders and throwing hooks cannot change or retain the active queue', t => {
  const {scene, camera, mesh, renderer, draw, stats} = setup(t);
  const other = new Scene(), nested = new InstancedMesh(mesh.geometry,mesh.material,1);
  nested.frustumCulled=false;
  nested.instanceMatrix.array[12]=17;
  other.add(nested);
  mesh.onBeforeRender=()=>renderer.render(other,camera);
  draw();
  assert.deepEqual(stats.draws.map(s=>s[2]),[17,0]);
  const pool=renderer.renderScratch.list, first=pool.items[0];
  assert.equal(first.o,null);
  mesh.onBeforeRender=()=>{throw Error('interruption');};
  assert.throws(draw,/interruption/);
  assert.equal(first.m,null);
  assert.equal(pool.opaque.length,0);
  assert.equal(pool.count,0);
  mesh.onBeforeRender=()=>{};
  draw();
  assert.equal(renderer.renderScratch.list.items[0],first);
  assert.equal(stats.draws.length,3);
});

test('shared capture lighting matches independent linear lighting without reusing draw inputs', t => {
  const {scene,renderer,camera}=setup(t), scratch={};
  const point=new PointLight(0xffaa66,2,6), sun=new DirectionalLight(0xf0eeee,1.1);
  point.position.set(1,2,3);
  point.sourceRadius=.4;
  scene.add(point,sun,new AmbientLight(0x515151));
  scene.fog=new Fog(0x774444,.2,5);
  renderer.toneMapping=1;
  for(const target of [null,{}]){
    renderer.getRenderTarget=()=>target;
    const main=collectLighting(scene,camera,renderer,null,scratch);
    renderer.getRenderTarget=()=>({});
    const expected=collectLighting(scene,camera,renderer);
    const capture=captureLighting(main,camera,renderer,scratch);
    assert.deepEqual(capture,expected);
    assert.notEqual(capture.u,main.u);
    assert.notEqual(capture.token,main.token);
    assert.equal(capture.u.afLamps,main.u.afLamps);
    capture.u.afReceive=true;
    assert.equal(main.u.afReceive,undefined);
    assert.equal(capture.u.fogColor,scene.fog.color);
    if(!target)assert.notDeepEqual(main.u.fogColor,capture.u.fogColor);
    scene.remove(point,sun);
  }
});

test('lighting vector reuse resets spot cones when the next frame has point lights', t => {
  const {scene,renderer,camera}=setup(t);
  const light=new PointLight(0xffffff,5,8),scratch={};
  light.isSpotLight=true;
  light.target=camera;
  light.angle=.7;
  light.penumbra=.1;
  scene.add(light);
  const a=collectLighting(scene,camera,renderer,null,scratch);
  assert.ok(a.u.afSpread[0]>0);
  light.isSpotLight=false;
  const b=collectLighting(scene,camera,renderer,null,scratch);
  assert.equal(b.u.afCone,a.u.afCone);
  assert.deepEqual([...b.u.afCone],[0,0,0,-1]);
  assert.deepEqual([...b.u.afSpread],[0]);
  assert.notEqual(a.token,b.token);
  scene.remove(light);
  assert.equal(collectLighting(scene,camera,renderer,null,scratch).u.afLamps,undefined);
});
