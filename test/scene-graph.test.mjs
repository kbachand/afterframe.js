import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  AfterframeRenderer, Box3, Group, Matrix3, Mesh, MeshPhysicalMaterial, OrbitControls,
  PerspectiveCamera, Raycaster, Scene, SphereGeometry, TorusGeometry, Vector2, Vector3
} from '../src/engine/index.js';

function close(a, b) { assert(Math.abs(a - b) < 1e-10, a + ' differs from ' + b); }

test('a rotor moves its marker while the housing and shared hoop stay fixed', () => {
  const scene = new Scene(), housing = new Group(), rotor = new Group();
  const ring = new TorusGeometry(1.25, .065, 12, 72);
  const brass = new MeshPhysicalMaterial({ color: 0xdba44e, roughness: .28, metalness: .78 });
  const outer = new Mesh(ring, brass), inner = new Mesh(ring, brass);
  const marker = new Mesh(new SphereGeometry(.12, 16, 8), brass);
  scene.add(housing);
  housing.add(outer, rotor);
  rotor.add(inner, marker);
  housing.position.set(1, .5, 2);
  housing.rotation.z = Math.PI / 2;
  inner.scale.setScalar(.78);
  marker.position.x = .975;
  const initial = new Box3().setFromObject(scene);
  const origin = new Vector3(1, .5, 2);
  const world = marker.getWorldPosition(new Vector3());
  close(world.distanceTo(new Vector3(1, 1.475, 2)), 0);
  assert(initial.containsPoint(world));
  const first = outer.matrixWorld.clone();
  rotor.rotation.y = Math.PI / 2;
  scene.updateMatrixWorld();
  marker.getWorldPosition(world);
  close(world.distanceTo(new Vector3(1, .5, 1.025)), 0);
  close(world.distanceTo(origin), .975);
  close(rotor.worldToLocal(world.clone()).distanceTo(marker.position), 0);
  assert(outer.matrixWorld.equals(first));
  assert.equal(inner.geometry, outer.geometry);
  assert.equal(ring.index.count, 12 * 72 * 6);
  assert.equal(brass.color.getHex(), 0xdba44e);
  assert.equal(inner.material.metalness, .78);
});

test('projection and picking agree under a rotated, nonuniform parent transform', () => {
  const camera = new PerspectiveCamera(38, 1.5, .1, 30);
  camera.position.set(1.4, 1.1, 5.6);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const parent = new Group(), hub = new Mesh(new SphereGeometry(.44, 24, 16));
  parent.scale.set(.85, 1.7, .55);
  parent.rotation.set(.4, -.7, .5);
  hub.position.set(.4, .2, .09);
  parent.add(hub);
  parent.updateMatrixWorld();
  const center = hub.getWorldPosition(new Vector3()), pixel = center.clone().project(camera);
  close(pixel.clone().unproject(camera).distanceTo(center), 0);
  const picker = new Raycaster();
  picker.setFromCamera(new Vector2(pixel.x, pixel.y), camera);
  const hits = picker.intersectObject(parent);
  assert.equal(hits[0].object, hub);
  assert(hits[0].distance < camera.position.distanceTo(center));
  assert(hits.at(-1).distance > camera.position.distanceTo(center));
  const tangent = new Vector3(1, 1, 0).transformDirection(hub.matrixWorld);
  const normal = new Vector3(1, -1, 0).applyNormalMatrix(new Matrix3().getNormalMatrix(hub.matrixWorld));
  close(tangent.dot(normal), 0);
});

test('orbit input respects distance limits and detaches without changing the host style', () => {
  const element = Object.assign(new EventTarget(), { style: { touchAction: 'pan-y' }, clientHeight: 240 });
  const camera = new PerspectiveCamera();
  camera.position.set(0, 0, 6);
  const controls = new OrbitControls(camera, element);
  controls.minDistance = 5;
  controls.maxDistance = 7;
  const wheel = deltaY => element.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY, deltaMode: 0 }));
  assert.equal(wheel(-900), false);
  close(controls.getDistance(), 5);
  wheel(900);
  close(controls.getDistance(), 7);
  controls.dispose();
  assert.equal(element.style.touchAction, 'pan-y');
  assert.equal(wheel(-900), true);
  close(controls.getDistance(), 7);
});

test('an unavailable graphics context fails before any view listeners are attached', () => {
  let calls = 0;
  const canvas = { getContext(type) { assert.equal(type, 'webgl2'); calls++; return null; } };
  assert.throws(() => new AfterframeRenderer({ canvas }), /WebGL 2 unavailable/);
  assert.equal(calls, 1);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('documented gyroscope renders, responds to input, recovers and releases resources', { timeout: 60000 }, async t => {
  const { chromium, firefox, webkit } = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = { chromium, edge: chromium, firefox, webkit };
  assert(Object.hasOwn(engines, name));
  const guide = (await readFile(new URL('../SCENE_GRAPH.md', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const block = language => {
    const source = guide.split('```' + language + '\n')[1]?.split('\n```')[0];
    assert(source, 'Missing ' + language + ' example');
    return source;
  };
  const browser = await engines[name].launch(name === 'edge' ? { channel: 'msedge' } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 400, height: 360 }, reducedMotion: 'reduce' });
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    page.on('console', message => { if (message.type() === 'error') failures.push(message.text()); });
    // Serve the public example verbatim. A thin import wrapper retains its
    // return value for inspection without adding test hooks to the demo.
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://127.0.0.1:4178') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: block('html') });
      let body;
      if (url.pathname === '/gyroscope.js') {
        body = "import { mountGyroscope as mount } from './example.js';" +
          "export function mountGyroscope(canvas) { return window.instrument = mount(canvas); }";
      } else if (url.pathname === '/example.js') body = block('js');
      else if (/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) {
        body = await readFile(new URL('..' + url.pathname, import.meta.url));
      } else return route.abort();
      return route.fulfill({ contentType: 'text/javascript', body });
    });
    await page.goto('http://127.0.0.1:4178/');
    assert.deepEqual(failures, []);
    const start = await page.evaluate(() => window.instrument.controls.getAzimuthalAngle());
    await page.mouse.move(180, 130);
    await page.mouse.down();
    await page.mouse.move(212, 139, { steps: 3 });
    await page.mouse.up();
    const after = await page.evaluate(() => window.instrument.controls.getAzimuthalAngle());
    assert(Math.abs(start - after) > .1);
    await page.setViewportSize({ width: 240, height: 510 });
    await page.waitForFunction(() => window.instrument.camera.aspect < .65);
    const result = await page.evaluate(async () => {
      const { scene, rotor, camera, controls, key, renderer, dispose } = window.instrument;
      const gl = renderer.getContext(), canvas = renderer.domElement;
      const { gpuTimer, floatColor, maxSamples } = renderer.profile;
      const extensions = gl.getSupportedExtensions();
      if (gpuTimer !== extensions.includes('EXT_disjoint_timer_query_webgl2') ||
          floatColor !== extensions.includes('EXT_color_buffer_float') ||
          maxSamples !== gl.getParameter(gl.MAX_SAMPLES)) throw new Error('Incorrect context capabilities');
      function capture() {
        renderer.render(scene, camera);
        const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const error = gl.getError();
        if (error) throw new Error('WebGL readback error ' + error);
        return pixels;
      }
      function changed(a, b) {
        let count = 0;
        for (let i = 0; i < a.length; i += 4) {
          if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 15) count++;
        }
        return count;
      }
      // Count actual browser calls, including an in-place change to a small
      // array. Probe a single object to keep material and transform stable.
      const AF = await import('/src/engine/index.js');
      const probe = new AF.Scene(), levels = new Float32Array([.2, .3]);
      const ink = new AF.ShaderMaterial({
        uniforms:{levels:{value:levels}},
        vertexShader:'void main(){gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);}',
        fragmentShader:`#include <packing>
          uniform float levels[2];
          void main(){
            float depth = -perspectiveDepthToViewZ(.5,1.,3.);
            gl_FragColor = vec4(levels[0],levels[1],depth / 3.,1.);
          }`
      });
      probe.add(new AF.Mesh(rotor.children[1].geometry,ink));
      const callsToGL = ['uniform1fv','uniformMatrix4fv','getUniformLocation','useProgram'];
      const originals = new Map(), uploads = [];
      let events;
      for(const name of callsToGL) {
        const fn = gl[name];
        originals.set(name,fn);
        gl[name] = function(...args){events[name]++;return fn.apply(this,args);};
      }
      try {
        for(const value of [.2,.2,.8]){
          levels[0] = value;
          events = Object.fromEntries(callsToGL.map(key=>[key,0]));
          renderer.render(probe,camera);
          const pixel = new Uint8Array(4);
          gl.readPixels(gl.drawingBufferWidth>>1,gl.drawingBufferHeight>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
          uploads.push({...events,red:pixel[0],depth:pixel[2]});
        }
      } finally {
        for(const [name,fn] of originals) gl[name] = fn;
        ink.dispose();
      }
      const initial = capture();
      // Repeated frames share driver state. A caller can explicitly yield
      // the context to another pass and invalidate the cached bindings.
      const steady = changed(initial, capture());
      gl.useProgram(null);
      gl.colorMask(false, false, false, false);
      gl.depthMask(false);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      renderer.resetState();
      const reset = changed(initial, capture());
      const { loadTimeline } = await import('/src/animation.mjs');
      const { createFiber } = await import('/src/engine/index.js');
      const amount = {value:0}, hub = rotor.children[1].material;
      const animation = loadTimeline({scene:'alloy',version:2,duration_ms:1000,
        tracks:{mix:[{at:0,value:0,ease:'linear'},{at:1000,value:1,ease:'linear'}]},
        fibers:[{track:'mix',slot:'metalness'}]});
      const fiber = createFiber(animation, {metalness:amount});
      hub.onBeforeCompile = shader => {shader.uniforms.metalness = amount;};
      hub.needsUpdate = true;
      fiber.sample(0);
      const dielectric = capture();
      fiber.sample(1000);
      const alloy = changed(dielectric, capture());
      fiber.sample(0);
      const reverted = changed(dielectric, capture());
      fiber.dispose();
      const { calls, triangles } = renderer.info.render;
      const geometries = renderer.info.memory.geometries;
      const width = gl.drawingBufferWidth;
      let coverage = 0;
      for (let i = 0; i < initial.length; i += 4) {
        const delta = Math.abs(initial[i] - initial[0]) + Math.abs(initial[i + 1] - initial[1]) +
          Math.abs(initial[i + 2] - initial[2]);
        if (delta <= 15) continue;
        const x = i / 4 % width;
        if (x < 2 || x >= width - 2) throw new Error('Portrait frame clipped the rings');
        coverage++;
      }
      rotor.rotation.y += .9;
      const rotated = capture();
      const intensity = key.intensity;
      key.intensity = 0;
      const relit = capture();
      key.intensity = intensity;
      const wheel = () => canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -140, cancelable: true }));
      const before = controls.getDistance();
      wheel();
      const distance = controls.getDistance(), zoomed = capture();
      const loss = gl.getExtension('WEBGL_lose_context');
      let restored = null;
      if (loss) {
        const wait = name => new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Timed out awaiting ' + name)), 10000);
          canvas.addEventListener(name, () => { clearTimeout(timeout); resolve(); }, { once: true });
        });
        const lost = wait('webglcontextlost');
        loss.loseContext();
        await lost;
        if (!renderer.lost) throw new Error('Renderer missed context loss');
        const ready = wait('webglcontextrestored');
        await new Promise(resolve => setTimeout(resolve, 60));
        loss.restoreContext();
        await ready;
        restored = changed(zoomed, capture());
      }
      dispose();
      wheel();
      const retired = { distance: controls.getDistance(), ...renderer.info.memory };
      return { calls, triangles, geometries, coverage, steady, reset, alloy, reverted, uploads, rotation: changed(initial, rotated),
        lighting: changed(rotated, relit), zoom: changed(rotated, zoomed), before, distance,
        restored, retired, gpuTimer, floatColor, maxSamples };
    });
    assert.deepEqual(failures, []);
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.calls, 4);
    assert.equal(result.steady, 0);
    assert.equal(result.reset, 0);
    assert(result.alloy > 100);
    assert.equal(result.reverted, 0);
    const [cold,still,edited] = result.uploads;
    assert(cold.getUniformLocation >= 3 && cold.uniformMatrix4fv === 2 && cold.useProgram === 1);
    assert.deepEqual(result.uploads.map(row => row.uniform1fv), [1,0,1]);
    for(const row of [still, edited]){
      assert.equal(row.uniformMatrix4fv,0);
      assert.equal(row.getUniformLocation,0);
      assert.equal(row.useProgram,0);
    }
    assert(Math.abs(cold.depth-128)<=1);
    assert.equal(cold.red,still.red);
    assert(edited.red > still.red + 60);
    assert.equal(result.geometries, 2);
    assert(result.triangles > 3000);
    assert(result.coverage > 1000);
    assert(result.rotation > 250 && result.lighting > 250 && result.zoom > 250);
    assert(result.distance < result.before);
    if (result.restored !== null) assert(result.restored < result.coverage * .05);
    assert.equal(result.retired.distance, result.distance);
    assert.equal(result.retired.geometries, 0);
    assert.equal(result.retired.textures, 0);
    assert.equal(typeof result.gpuTimer, 'boolean');
    assert.equal(typeof result.floatColor, 'boolean');
    assert(Number.isInteger(result.maxSamples) && result.maxSamples >= 0);
  } finally {
    await browser.close();
  }
});

test('shadow preparation retains the actual caster and its custom deformation', () => {
  const renderer = Object.create(AfterframeRenderer.prototype);
  const mesh = new Mesh(new SphereGeometry(), new MeshPhysicalMaterial());
  renderer.depthMaterials = new WeakMap();
  const calls = [];
  renderer.programs = {prepare(material, object, frame, depth) {
    calls.push({material,object,frame,depth});
    return {program:material};
  }};
  const standard = renderer.prepareShadow(mesh, mesh.material);
  assert(standard.isMeshDepthMaterial);
  assert.equal(standard, renderer.prepareShadow(mesh, mesh.material));
  mesh.customDepthMaterial = {name:'deformed'};
  assert.equal(renderer.prepareShadow(mesh, mesh.material), mesh.customDepthMaterial);
  for (const call of calls) {
    assert.equal(call.object,mesh);
    assert.equal(call.frame.key,0);
    assert.equal(call.depth,true);
  }
});
