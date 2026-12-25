import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  AdditiveBlending, AfterframeRenderer, Color, DataTexture, DirectionalLight, DoubleSide,
  AmbientLight, HemisphereLight, InstancedMesh, Mesh, MeshBasicMaterial, Scene,
  MeshPhysicalMaterial, MeshStandardMaterial, OrthographicCamera, PlaneGeometry, ShaderMaterial
} from '../src/engine/index.js';
import { createPrograms } from '../src/engine/program_store.js';
import { collectLighting } from '../src/engine/lighting.js';

// Record the state seen by each command, keeping the actual program cache,
// renderer submission, draw range and material state transitions in the loop.
function fixture(material) {
  let color = true, program, binds = 0, before = 0, after = 0;
  const draws = [];
  const gl = {
    LINK_STATUS: 1, ACTIVE_UNIFORMS: 2, TRIANGLES: 4,
    getExtension: () => null, createProgram: () => ({}), createShader: () => ({}),
    getProgramParameter: (_, key) => key === gl.LINK_STATUS ? true : 0,
    shaderSource(shader, source) { shader.source = source; },
    compileShader() {}, attachShader() {}, bindAttribLocation() {}, linkProgram() {},
    useProgram(p) { program = p; },
    colorMask(r, g, b, a) {
      assert.deepEqual([g, b, a], [r, r, r]);
      color = r;
    },
    enable() {}, disable() {}, depthMask() {}, cullFace() {}, frontFace() {}, blendFuncSeparate() {}
  };
  const renderer = Object.assign(Object.create(AfterframeRenderer.prototype), {
    gl, state: {}, info: { programs: [], render: { prepassCalls: 0, prepassTriangles: 0 } }, emissive: new Color(),
    vertices: { bind() {
      binds++;
      return { mode: 4, indexType: 5123, stride: 2, count: 12, instances: null };
    } },
    stream: { draw(...args) { draws.push({ color, program, binds, args }); } }
  });
  renderer.programs = createPrograms(renderer, {});
  const o = new Mesh(new PlaneGeometry(1, 1, 2, 1), material);
  o.geometry.setDrawRange(3, 6);
  o.onBeforeRender = () => before++;
  o.onAfterRender = () => after++;
  const frame = { key: 0, u: {}, token: {}, directional: [], local: [] };
  const camera = new OrthographicCamera();
  function submit() {
    draws.length = 0;
    before = after = binds = 0;
    renderer.submit({ o, m: material, group: null }, null, camera, frame);
    assert.deepEqual([before, after, binds], [1, 1, 1]);
    return draws.slice();
  }
  return { renderer, submit, color: () => color };
}

test('depth prepass reuses the visible program, vertex binding and indexed range', () => {
  for (const Type of [MeshStandardMaterial, MeshPhysicalMaterial]) {
    const material = new Type({map: new DataTexture(new Uint8Array([255,255,255,255]), 1, 1)});
    const { submit, renderer } = fixture(material);
    const ordinary = submit();
    assert.deepEqual(ordinary.map(d => d.color), [true]);
    material.depthPrepass = true;
    const pair = submit();
    assert.deepEqual(pair.map(d => d.color), [false, true]);
    assert.equal(pair[0].program, pair[1].program);
    assert.notEqual(pair[0].program, ordinary[0].program);
    assert.deepEqual(pair.map(d => d.binds), [1, 1]);
    assert.deepEqual(pair[0].args, [4, 6, 6, 5123, null]);
    assert.deepEqual(pair[1].args, pair[0].args);
    assert.deepEqual(renderer.info.render, { prepassCalls: 1, prepassTriangles: 2 });
    const fragment = p => renderer.info.programs.find(entry => entry.program === p).fragmentShader.source;
    assert.match(fragment(ordinary[0].program), /\bdiscard\b/);
    assert.doesNotMatch(fragment(pair[0].program), /\bdiscard\b/);
    material.depthPrepass = false;
    material.solidCoverage = true;
    const solid = submit();
    assert.deepEqual(solid.map(d => d.color), [true]);
    assert.notEqual(solid[0].program, ordinary[0].program);
    assert.doesNotMatch(fragment(solid[0].program), /\bdiscard\b/);
    assert.deepEqual(renderer.info.render, { prepassCalls: 1, prepassTriangles: 2 });
    material.solidCoverage = false;
    assert.equal(submit()[0].program, ordinary[0].program);
  }
});

test('stock opaque lit surfaces omit the cutoff without opting into a second draw', () => {
  for (const Type of [MeshStandardMaterial, MeshPhysicalMaterial]) {
    const material = new Type();
    const { submit, renderer } = fixture(material);
    const source = () => {
      const draws = submit();
      assert.deepEqual(draws.map(d => d.color), [material.colorWrite]);
      return renderer.info.programs.find(entry => entry.program === draws[0].program).fragmentShader.source;
    };
    const cutoff = /\bdiscard\b/;
    assert.doesNotMatch(source(), cutoff);
    const version = material.version;
    for (const [key, value] of Object.entries({
      alphaTest: .1, opacity: .5, transparent: true, transmission: .4, wireframe: true,
      map: new DataTexture(new Uint8Array(4)), alphaMap: new DataTexture(new Uint8Array(4)),
      depthWrite: false, depthTest: false, colorWrite: false, blending: AdditiveBlending
    })) {
      const previous = material[key];
      material[key] = value;
      assert.match(source(), cutoff, key);
      material[key] = previous;
      assert.doesNotMatch(source(), cutoff, key);
    }
    material.alphaTest = .1;
    assert.doesNotMatch(source(), /^#define USE_(MAP|ALPHAMAP|TRANSMISSION) /m);
    for (const key of ['map', 'alphaMap', 'transmission']) {
      const previous = material[key];
      material[key] = key === 'transmission' ? .25 : new DataTexture(new Uint8Array(4));
      assert.match(source(), new RegExp('^#define USE_' + key.toUpperCase() + ' 1', 'm'));
      material[key] = previous;
      assert.doesNotMatch(source(), /^#define USE_(MAP|ALPHAMAP|TRANSMISSION) /m);
    }
    material.alphaTest = 0;
    material.depthPrepass = true;
    assert.deepEqual(submit().map(d => d.color), [false, true]);
    material.depthPrepass = false;
    assert.doesNotMatch(source(), cutoff);
    assert.equal(material.version, version);
    for (const extend of [
      shader => { shader.uniforms.alphaTest = {value: .8}; },
      shader => { shader.fragmentShader = shader.fragmentShader.replace('if(diffuseColor.a', 'diffuseColor.a -= .8; if(diffuseColor.a'); }
    ]) {
      material.onBeforeCompile = extend;
      material.needsUpdate = true;
      assert.match(source(), cutoff);
    }
  }
});

test('custom fragment coverage and explicit fragment depth keep a single visible draw', () => {
  for (const snippet of ['if(vUv.x < .2) discard;', 'gl_FragDepth = gl_FragCoord.z;']) {
    const material = new MeshStandardMaterial({ depthPrepass: true });
    material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', snippet + '\n#include <opaque_fragment>');
    };
    const { submit } = fixture(material);
    assert.deepEqual(submit().map(d => d.color), [true]);
  }
});

test('live material changes suspend and resume the opt-ins without a version bump', () => {
  for (const flag of ['depthPrepass', 'solidCoverage']) {
    const material = new MeshPhysicalMaterial({ [flag]: true });
    const { submit } = fixture(material);
    const active = submit();
    const version = material.version;
    for (const [key, value] of Object.entries({
      alphaTest: .25, transparent: true, depthWrite: false, depthTest: false, colorWrite: false,
      opacity: .8, alphaMap: new DataTexture(new Uint8Array(4)), transmission: .4,
      wireframe: true, blending: AdditiveBlending
    })) {
      const previous = material[key];
      material[key] = value;
      const fallback = submit();
      assert.deepEqual(fallback.map(d => d.color), [material.colorWrite], flag + ' with ' + key);
      assert.notEqual(fallback[0].program, active[0].program, key);
      material[key] = previous;
      const resumed = submit();
      assert.equal(resumed[0].program, active[0].program, key);
      assert.deepEqual(resumed.map(d => d.color), active.map(d => d.color), key);
    }
    assert.equal(material.version, version);
  }
});

test('only intact untextured basic surfaces can omit the cutoff without an explicit hint', () => {
  const material = new MeshBasicMaterial();
  const { submit, renderer } = fixture(material);
  const source = () => {
    const program = submit()[0].program;
    return renderer.info.programs.find(entry => entry.program === program).fragmentShader.source;
  };
  assert.doesNotMatch(source(), /\bdiscard\b/);
  for (const [key, value] of Object.entries({
    alphaTest: .3, transparent: true, opacity: .5, map: new DataTexture(), alphaMap: new DataTexture()
  })) {
    const original = material[key];
    material[key] = value;
    assert.match(source(), /\bdiscard\b/);
    material[key] = original;
    assert.doesNotMatch(source(), /\bdiscard\b/);
  }
  material.onBeforeCompile = shader => { shader.fragmentShader += '\n// extended'; };
  material.needsUpdate = true;
  assert.match(source(), /\bdiscard\b/);
});

test('basic and custom shaders ignore opaque depth hints', () => {
  for (const material of [new MeshBasicMaterial(), new ShaderMaterial({
    vertexShader: 'void main(){gl_Position=vec4(position,1.);}',
    fragmentShader: 'void main(){gl_FragColor=vec4(1.);}'
  })]) {
    const { submit } = fixture(material);
    const ordinary = submit()[0].program;
    material.depthPrepass = material.solidCoverage = true;
    const draws = submit();
    assert.deepEqual(draws.map(d => d.color), [true]);
    assert.equal(draws[0].program, ordinary);
  }
});

test('a failed masked draw restores color writes for the next submission', () => {
  const material = new MeshStandardMaterial({ depthPrepass: true });
  const { submit, renderer, color } = fixture(material);
  const stream = renderer.stream;
  renderer.stream = { draw() {
    assert.equal(color(), false);
    throw Error('interrupted prepass');
  } };
  assert.throws(submit, /interrupted prepass/);
  assert.equal(color(), true);
  renderer.stream = stream;
  material.depthPrepass = false;
  assert.deepEqual(submit().map(d => d.color), [true]);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('WebGL preserves exact RGBA, depth ties, alpha cutouts and shadows', { timeout: 60000 }, async () => {
  const { chromium, firefox, webkit } = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = { chromium, edge: chromium, firefox, webkit };
  assert(Object.hasOwn(engines, name));
  const browser = await engines[name].launch(name === 'edge' ? { channel: 'msedge' } : {});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error' || /depth texture comparison|deprecated/i.test(m.text())) errors.push(m.text()); });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://127.0.0.1:4178') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Depth</title>' });
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      const body = await readFile(new URL('..' + url.pathname, import.meta.url));
      return route.fulfill({ contentType: 'text/javascript', body });
    });
    await page.goto('http://127.0.0.1:4178/');
    const result = await page.evaluate(async () => {
      const AF = await import('/src/engine/index.js');
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const renderer = new AF.AfterframeRenderer({ canvas, antialias: false });
      const gl = renderer.getContext(), scene = new AF.Scene();
      const camera = new AF.OrthographicCamera(-1, 1, 1, -1, .1, 10);
      camera.position.z = 4;
      const key = new AF.DirectionalLight(0xffffff, 1.7);
      key.position.set(2, 1, 4);
      key.castShadow = true;
      key.shadow.mapSize.set(128, 128);
      scene.add(key, new AF.AmbientLight(0xffffff, .4));
      function panel(x, z, rgb) {
        const g = new AF.PlaneGeometry(1.16, 1.3).translate(x, 0, z);
        g.setAttribute('color', new AF.Float32BufferAttribute([...rgb, ...rgb, ...rgb, ...rgb], 3));
        return g;
      }
      // Overlap two coplanar colors in front of a third panel, all in one draw.
      const geometry = AF.mergeGeometries([
        panel(-.23, .3, [1, .02, .02]), panel(0, 0, [.02, .02, 1]), panel(.23, .3, [.02, 1, .02])
      ]);
      const map = new AF.DataTexture(new Uint8Array([255, 255, 255, 0, 255, 255, 255, 255]), 2, 1);
      const m = new AF.MeshPhysicalMaterial({ map, vertexColors: true });
      const mesh = new AF.Mesh(geometry, m);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      const rows = [];
      function frame() {
        renderer.render(scene, camera);
        const pixels = new Uint8Array(96 * 96 * 4);
        gl.readPixels(0, 0, 96, 96, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        return {
          pixels, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles,
          passes: renderer.info.render.prepassCalls, prepassTriangles: renderer.info.render.prepassTriangles,
          alphaTest: gl.getUniformLocation(program, 'alphaTest') !== null,
          state: gl.getParameter(gl.COLOR_WRITEMASK).every(Boolean) && gl.getParameter(gl.DEPTH_FUNC) === gl.LEQUAL,
          error: gl.getError()
        };
      }
      const changed = (a, b) => a.reduce((n, v, i) => n + Number(v !== b[i]), 0);
      function compare(label, flag, enabled) {
        m.depthPrepass = m.solidCoverage = false;
        const reference = frame();
        m[flag] = true;
        const candidate = frame();
        const extra = Number(enabled && flag === 'depthPrepass');
        rows.push({ label, changed: changed(reference.pixels, candidate.pixels),
          calls: candidate.calls, expected: 1 + Number(renderer.shadowMap.enabled) + extra,
          passes: candidate.passes, prepassTriangles: candidate.prepassTriangles, extra,
          triangles: candidate.triangles, expectedTriangles: reference.triangles + 6 * extra,
          discard: candidate.alphaTest, enabled, state: candidate.state, error: candidate.error });
        return candidate.pixels;
      }
      const original = compare('depth', 'depthPrepass', true);
      compare('coverage only', 'solidCoverage', true);
      m.alphaTest = .5;
      const cutout = compare('alpha cutout', 'depthPrepass', false);
      m.alphaTest = 0;
      compare('alpha restored', 'depthPrepass', true);
      m.transparent = true;
      compare('transparent', 'depthPrepass', false);
      m.transparent = false;
      renderer.shadowMap.enabled = true;
      mesh.rotation.z = .19;
      compare('shadow caster', 'depthPrepass', true);
      // Exercise the same receiver and program cache through filter transitions.
      // Read the actual bound GPU state, not just the requested texture settings.
      const atlas = key.shadow.map.depthTexture;
      function shadowFrame(filter) {
        atlas.minFilter = atlas.magFilter = filter;
        atlas.needsUpdate = true;
        const draw = frame();
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const unit = gl.getUniform(program, gl.getUniformLocation(program, 'directionalShadowMap'));
        const previous = gl.getParameter(gl.ACTIVE_TEXTURE);
        gl.activeTexture(gl.TEXTURE0 + unit);
        const get = key => gl.getTexParameter(gl.TEXTURE_2D, key);
        const state = get(gl.TEXTURE_MIN_FILTER) === gl.NEAREST && get(gl.TEXTURE_MAG_FILTER) === gl.NEAREST &&
          get(gl.TEXTURE_COMPARE_MODE) === gl.COMPARE_REF_TO_TEXTURE && get(gl.TEXTURE_COMPARE_FUNC) === gl.LEQUAL;
        gl.activeTexture(previous);
        if (!state || draw.error || gl.getError()) throw Error('Invalid shadow sampler');
        return { program, pixels: draw.pixels };
      }
      const hard = shadowFrame(AF.NearestFilter);
      const soft = shadowFrame(AF.LinearFilter);
      key.shadow.radius = 0;
      const centerSoft = shadowFrame(AF.LinearFilter);
      const centerHard = shadowFrame(AF.NearestFilter);
      key.shadow.radius = 1;
      const back = shadowFrame(AF.NearestFilter);
      key.shadow.mapSize.set(64, 96);
      const resized = shadowFrame(AF.LinearFilter);
      const filterChecks = {
        variant: hard.program !== soft.program && back.program === hard.program && resized.program === soft.program,
        center: changed(centerSoft.pixels, centerHard.pixels),
        smooth: changed(hard.pixels, soft.pixels), restored: changed(hard.pixels, back.pixels)
      };
      key.shadow.mapSize.set(128, 128);
      let revision = 0;
      key.shadow.getCacheKey = (light, root) => {
        if (light !== key || root !== scene) throw Error('Wrong shadow owner');
        return revision;
      };
      const fresh = frame(), reused = frame();
      const hits = [];
      function checkPass(label, refresh, act) {
        act();
        const result = frame();
        if (result.error || result.calls !== fresh.calls - Number(!refresh))
          throw Error('Unexpected shadow pass for ' + label);
        hits.push(label);
      }
      checkPass('camera', false, () => { camera.position.x = .1; });
      checkPass('revision', true, () => { revision++; mesh.rotation.z += .11; });
      const moved = frame();
      key.shadow.needsUpdate = true;
      const forced = frame();
      checkPass('light direction', true, () => { key.position.x += .5; });
      checkPass('frustum', true, () => { key.shadow.camera.zoom = 1.2; });
      checkPass('renderer refresh', true, () => { renderer.shadowMap.needsUpdate = true; });
      checkPass('resize', true, () => { key.shadow.mapSize.set(96, 64); });
      checkPass('disposed target', true, () => key.shadow.map.dispose());
      checkPass('replacement callback', true, () => { key.shadow.getCacheKey = () => revision; });
      checkPass('same key', false, () => {});
      checkPass('live', true, () => { revision = null; });
      checkPass('live again', true, () => {});
      checkPass('recache', true, () => { revision = 1; });
      checkPass('external write', true, () => {
        renderer.setRenderTarget(key.shadow.map);
        renderer.setRenderTarget(null);
      });
      checkPass('opt-out', true, () => { delete key.shadow.getCacheKey; });
      filterChecks.cache = { hits: hits.length, saved: fresh.calls - reused.calls,
        diff: changed(fresh.pixels, reused.pixels) + changed(moved.pixels, forced.pixels),
        forced: forced.calls - moved.calls };
      key.shadow.mapSize.set(128, 128);
      key.shadow.camera.zoom = 1;
      key.position.x = 2;
      camera.position.x = 0;
      const center = (48 * 96 + 48) * 4;
      // Compare optimized lighting with an otherwise identical extension.
      // A curved normal field crosses both the light horizon and cutoff.
      scene.remove(mesh);
      const sphere = new AF.Mesh(new AF.SphereGeometry(.93, 32, 24), m);
      sphere.castShadow = sphere.receiveShadow = true;
      const spot = new AF.SpotLight(0xffab55, 2, 2.35, .58, .22, 1.35);
      const fill = new AF.PointLight(0x4488ff, 2, 0, 2);
      const rim = new AF.DirectionalLight(0xa8bdff, .85);
      spot.position.set(.75, -.25, 1.6);
      fill.position.set(-1.2, .5, .15);
      rim.position.set(1, -1, -1);
      scene.add(sphere, spot, fill, rim);
      const lighting = [];
      for (const surface of [
        new AF.MeshStandardMaterial({ roughness: .045, metalness: .85 }),
        new AF.MeshPhysicalMaterial({ roughness: .8, sheen: .3, clearcoat: .7 })
      ]) {
        sphere.material = surface;
        const stock = frame();
        surface.onBeforeCompile = shader => { shader.fragmentShader += '\n// force general lighting'; };
        surface.needsUpdate = true;
        const general = frame();
        sphere.receiveShadow = false;
        const noReceive = frame();
        surface.omitZeroLobes = surface.specializeShadows = true;
        const specialized = frame();
        sphere.receiveShadow = true;
        const restored = frame();
        // Backlighting belongs to the extension, even when GGX is exactly zero.
        surface.onBeforeCompile = shader => {
          const call = "RE_Direct( directLight,";
          const scatter = "reflectedLight.directDiffuse += directLight.color * .17 * max(0., dot(-geometryNormal, directLight.direction));";
          shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_begin>",
            AF.ShaderChunk.lights_fragment_begin.replace(call, scatter + call));
        };
        surface.needsUpdate = true;
        const backlit = frame();
        surface.sharedBRDF = true;
        const shared = frame();
        lighting.push({ scatter: changed(restored.pixels, backlit.pixels),
          changes: changed(stock.pixels, general.pixels) + changed(backlit.pixels, shared.pixels) +
          changed(noReceive.pixels, specialized.pixels) + changed(general.pixels, restored.pixels),
          levels: new Set(stock.pixels).size, error: stock.error || general.error ||
            noReceive.error || specialized.error || restored.error || backlit.error || shared.error });
        surface.dispose();
      }
      sphere.geometry.dispose();
      mesh.geometry.dispose();
      m.dispose();
      map.dispose();
      key.shadow.map?.dispose();
      renderer.dispose();
      return { rows, lighting, filterChecks, holes: changed(original, cutout), greenWins: original[center + 1] > original[center] + 50 };
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(result.filterChecks.cache, { hits: 14, saved: 1, diff: 0, forced: 1 });
    assert(result.filterChecks.variant, 'changing shadow filters selects the matching cached program');
    assert(result.filterChecks.center > 0, 'a collapsed filter retains sub-texel comparison smoothing');
    assert(result.filterChecks.smooth > 0, 'explicit interpolation must change the shadow edge');
    assert.equal(result.filterChecks.restored, 0, 'restoring nearest restores the exact original image');
    for (const check of result.lighting) {
      assert(check.levels > 32, 'the lit sphere has visible color variation');
      assert(check.scatter > 100, 'the extension adds visible backlighting');
      assert.equal(check.error, 0);
      assert.equal(check.changes, 0, 'stock GGX and the general extension give identical RGBA');
    }
    assert(result.greenWins, 'the later coplanar panel should win the depth tie');
    assert(result.holes > 100, 'the alpha cutout must change the image');
    for (const row of result.rows) {
      assert.equal(row.changed, 0, row.label);
      assert.equal(row.calls, row.expected, row.label);
      assert.equal(row.passes, row.extra, row.label);
      assert.equal(row.prepassTriangles, 6 * row.extra, row.label);
      assert.equal(row.triangles, row.expectedTriangles, row.label);
      assert.equal(row.discard, !row.enabled, row.label);
      assert(row.state, row.label);
      assert.equal(row.error, 0, row.label);
    }
  } finally {
    await browser.close();
  }
});

test('stock lighting follows visible hemispheres and probes without invalidating the material', () => {
  for (const Type of [MeshStandardMaterial, MeshPhysicalMaterial]) {
    for (const startWithSky of [true, false]) {
      const material = new Type(), {renderer} = fixture(material);
      const camera = new OrthographicCamera(), scene = new Scene(), scratch = {};
      const object = new Mesh(new PlaneGeometry(), material);
      const hemisphere = new HemisphereLight(0xffffff, 0x335577, 1.5);
      const ambient = new AmbientLight(0xffffff, .4);
      scene.add(ambient, new DirectionalLight(0xffcc88, .8), hemisphere);
      renderer.shadowMap = {enabled:false};
      renderer.activeTarget = null;
      const programs = new Map(), version = material.version;
      const check = sky => {
        const frame = collectLighting(scene,camera,renderer,null,scratch);
        assert.equal(frame.skyLight, sky);
        assert.equal(frame.u.afAmbient.r, .4);
        if (!sky) {
          assert.deepEqual(frame.u.afSky, new Color(0));
          assert.deepEqual(frame.u.afGround, new Color(0));
        }
        const entry = renderer.programs.prepare(material,object,frame);
        const source = entry.program.fragmentShader.source;
        assert.equal(/#define AF_SKIP_SKY 1/.test(source), !sky);
        assert.match(source,/vec3 afIrradiance=afAmbient;/);
        assert.match(source,/afReflection\+=vec3/);
        if (programs.has(sky)) assert.equal(entry, programs.get(sky));
        programs.set(sky, entry);
        return frame;
      };
      hemisphere.visible = startWithSky;
      check(startWithSky);
      hemisphere.visible = !startWithSky;
      check(!startWithSky);
      hemisphere.visible = true;
      assert.equal(check(true).u.afSky.r, 1.5);
      hemisphere.intensity = 0;
      check(true);
      hemisphere.layers.set(1);
      check(false);
      hemisphere.intensity = 2;
      camera.layers.enable(1);
      assert.equal(check(true).u.afSky.r, 2);
      scene.remove(hemisphere);
      check(false);
      scene.environment = {userData:{irradiance:{base:new Color(0x776655),top:new Color(0xffffff)}}};
      assert.equal(check(true).u.afSky.r, 2.3);
      scene.environmentIntensity = 0;
      check(true);
      scene.environment = {userData:{}};
      check(false);
      assert.equal(material.version, version);
      assert.equal(renderer.info.programs.length, 2);
      assert.notEqual(programs.get(true).program, programs.get(false).program);
    }
  }
});

test('custom lighting retains both sky inputs across scene changes', () => {
  const camera = new OrthographicCamera(), scene = new Scene();
  const hemisphere = new HemisphereLight(0xffffff, 0x335577, 1.5);
  scene.add(hemisphere);
  const custom = new ShaderMaterial({
    vertexShader:'void main(){gl_Position=vec4(position,1.);}',
    fragmentShader:'uniform vec3 afGround,afSky;void main(){gl_FragColor=vec4(afGround+afSky,1.);}'
  });
  for (const material of [new MeshPhysicalMaterial(), custom]) {
    if (material.isMeshStandardMaterial) material.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <irradiance_fragment>',
        'afIrradiance+=afGround+afSky;');
    };
    const {renderer} = fixture(material), object = new Mesh(new PlaneGeometry(),material);
    renderer.shadowMap = {enabled:false};
    let first;
    for (const visible of [false,true,false]) {
      hemisphere.visible = visible;
      const frame = collectLighting(scene,camera,renderer);
      const entry = renderer.programs.prepare(material,object,frame);
      first ??= entry;
      if (material === custom) assert.equal(entry, first);
      const source = entry.program.fragmentShader.source;
      assert.doesNotMatch(source,/#define AF_SKIP_SKY 1/);
      if (material.isMeshStandardMaterial) assert.match(source,/afIrradiance\+=afGround\+afSky;/);
    }
    assert.equal(renderer.info.programs.length, 1);
  }
});

test('physical variants follow live sheen and coat and retain custom lighting hooks', () => {
  const m=new MeshPhysicalMaterial(), {renderer,submit}=fixture(m);
  const object=new Mesh(new PlaneGeometry(),m);
  const frame={key:8,local:[{}],directional:[]};
  const source=()=>renderer.programs.prepare(m,object,frame).program.fragmentShader.source;
  const baseline=source();
  assert.doesNotMatch(baseline,/#define AF_STOCK_LIGHTING 1/);
  assert.match(baseline,/#define AF_BOUNDED_LIGHTS 1/);
  assert.match(baseline,/#define AF_SKIP_SHEEN 1/);
  assert.match(baseline,/#define AF_SKIP_COAT 1/);
  m.sheen=.6;
  assert.doesNotMatch(source(),/#define AF_SKIP_SHEEN 1/);
  m.clearcoat=.4;
  assert.doesNotMatch(source(),/#define AF_SKIP_COAT 1/);
  m.sheen=m.clearcoat=0;
  assert.equal(source(),baseline);
  m.onBeforeCompile=recipe=>{recipe.fragmentShader+='\n// custom extension';};
  m.needsUpdate=true;
  const custom=source();
  assert.doesNotMatch(custom,/#define AF_(?:SKIP_COAT|SKIP_SHEEN|BOUNDED_LIGHTS|STOCK_LIGHTING) 1/);
  assert.doesNotMatch(custom, /#define AF_SHARED_BRDF 1/);
  const depth=renderer.programs.prepare(m,object,frame,true).program;
  m.sharedBRDF=true;
  const shared=source();
  assert.match(shared,/#define AF_SHARED_BRDF 1/);
  assert.doesNotMatch(shared,/#define AF_(?:STOCK_LIGHTING|BOUNDED_LIGHTS) 1/);
  assert.equal(renderer.programs.prepare(m,object,frame,true).program,depth);
  m.boundedLights=true;
  assert.match(source(),/#define AF_SHARED_BRDF 1/);
  m.sharedBRDF=false;
  assert.doesNotMatch(source(),/#define AF_SHARED_BRDF 1/);
  assert.match(source(),/#define AF_BOUNDED_LIGHTS 1/);
  assert.doesNotMatch(source(),/#define AF_STOCK_LIGHTING 1/);
  m.boundedLights=false;
  assert.equal(source(),custom);
  assert.equal(submit().length,1);
});

test('optional custom material specializations track live shadow receivers and zero crossings', () => {
  const material = new MeshPhysicalMaterial();
  material.onBeforeCompile = shader => { shader.fragmentShader += '\n// custom'; };
  const {renderer} = fixture(material), mesh = new Mesh(new PlaneGeometry(), material);
  const frame = {key:521, local:[{}], directional:[{}], shadow:{}};
  const program = (depth=false) => renderer.programs.prepare(material, mesh, frame, depth).program;
  const general = program(), depth = program(true);
  assert.match(general.fragmentShader.source, /#define USE_SHADOWMAP 1/);
  assert.doesNotMatch(general.fragmentShader.source, /#define AF_SKIP_/);
  material.omitZeroLobes = material.specializeShadows = true;
  const fast = program();
  assert.doesNotMatch(fast.fragmentShader.source, /#define (USE_SHADOWMAP|AF_BOUNDED_LIGHTS|AF_STOCK_LIGHTING) 1/);
  assert.match(fast.fragmentShader.source, /#define AF_SKIP_SHEEN 1/);
  assert.match(fast.fragmentShader.source, /#define AF_SKIP_COAT 1/);
  assert.equal(program(true), depth);
  mesh.receiveShadow = true;
  assert.match(program().fragmentShader.source, /#define USE_SHADOWMAP 1/);
  material.sheen = .45;
  assert.doesNotMatch(program().fragmentShader.source, /#define AF_SKIP_SHEEN 1/);
  material.clearcoat = .8;
  assert.doesNotMatch(program().fragmentShader.source, /#define AF_SKIP_COAT 1/);
  mesh.receiveShadow = false;
  material.sheen = material.clearcoat = 0;
  assert.equal(program(), fast);
  material.omitZeroLobes = material.specializeShadows = false;
  assert.equal(program(), general);
});

test('batch warmup follows registered shadow receivers without mutating the staging mesh', () => {
  for (const instanced of [false, true]) {
    const material = new MeshStandardMaterial({ specializeShadows: true, side: DoubleSide });
    const { renderer } = fixture(material);
    renderer.batches = new Map();
    renderer.instanceBatches = new Map();
    renderer.shadowMap = { enabled: true };
    const scene = new Scene(), camera = new OrthographicCamera(), light = new DirectionalLight();
    light.castShadow = true;
    const geometry = new PlaneGeometry(), meshes = Array.from({length:4},() =>
      instanced ? new InstancedMesh(geometry, material, 3) : new Mesh(geometry, material));
    for (const mesh of meshes) mesh.receiveShadow = true;
    scene.add(light, ...meshes);
    const handle = instanced ? renderer.batchInstances(meshes) : renderer.batchMeshes(meshes);
    assert(handle);
    const batch = instanced ? renderer.instanceBatches.get(meshes[0]) : renderer.batches.get(meshes[0]).batch;
    const warmed = () => renderer.info.programs.filter(p => p.cacheKey.includes('AF_TRANSFORM_SLOTS'));
    renderer.compile(scene, camera);
    assert.equal(warmed().length, 1);
    assert.match(warmed()[0].cacheKey, /USE_SHADOWMAP/);
    assert.equal(batch.mesh.receiveShadow, false);
    meshes[2].receiveShadow = false;
    renderer.compile(scene, camera);
    renderer.compile(scene, camera);
    assert.equal(warmed().length, 2);
    assert.doesNotMatch(warmed()[1].cacheKey, /USE_SHADOWMAP/);
    assert.equal(batch.mesh.receiveShadow, false);
    handle.dispose();
  }
});

test('one shadowed stock light rejects zero incidence without changing extension lighting', () => {
  const m = new MeshStandardMaterial();
  const { renderer } = fixture(m);
  const object = new Mesh(new PlaneGeometry(), m);
  const frame = { key: 513, directional: [{}], local: [], shadow: {} };
  const source = () => renderer.programs.prepare(m, object, frame).program.fragmentShader.source;
  assert.match(source(), /#define AF_STOCK_LIGHTING 1/);
  m.onBeforeCompile = shader => { shader.fragmentShader += '\n// backlit extension'; };
  m.needsUpdate = true;
  assert.doesNotMatch(source(), /#define AF_STOCK_LIGHTING 1/);
});

test('only lit stock surfaces share view terms across lights', () => {
  for (const Type of [MeshStandardMaterial, MeshPhysicalMaterial, MeshBasicMaterial]) {
    const material = new Type(), { renderer } = fixture(material);
    const mesh = new Mesh(new PlaneGeometry(), material);
    const source = (directional, local, depth = false) => renderer.programs.prepare(material, mesh,
      { key: directional + local * 8, directional: Array(directional), local: Array(local) }, depth
    ).program.fragmentShader.source;
    const stock = /#define AF_STOCK_LIGHTING 1/;
    assert.doesNotMatch(source(0, 0), stock);
    assert.doesNotMatch(source(1, 1, true), stock);
    assert.doesNotMatch(source(1, 0), stock);
    assert.doesNotMatch(source(0, 1), stock);
    for (const [directional, local] of [[2, 0], [0, 2], [2, 3]]) {
      assert.equal(stock.test(source(directional, local)), !!material.isMeshStandardMaterial);
    }
    material.onBeforeCompile = shader => { shader.uniforms.customTint = { value: 1 }; };
    material.needsUpdate = true;
    assert.doesNotMatch(source(2, 3), stock);
  }
});

test('first-match extensions still patch the active sheen, coat and sky expressions', () => {
  const material = new MeshPhysicalMaterial({sheen:.5,clearcoat:.4});
  material.onBeforeCompile = recipe => {
    for (const name of ['sheenSpecularIndirect','clearcoatSpecularIndirect','afIrradiance','afReflection']) {
      const declaration = 'vec3 ' + name + '=';
      recipe.fragmentShader = recipe.fragmentShader.replace(declaration, declaration + '2.*');
    }
  };
  const {renderer, submit} = fixture(material);
  submit();
  const fragment = renderer.info.programs[0].fragmentShader.source;
  assert.match(fragment, /vec3 sheenSpecularIndirect=2\.\*sheen\*/);
  assert.match(fragment, /vec3 clearcoatSpecularIndirect=2\.\*material\.clearcoat\*/);
  assert.match(fragment, /vec3 afIrradiance=2\.\*afAmbient\+mix/);
  assert.match(fragment, /vec3 afReflection=2\.\*mix/);
  assert.doesNotMatch(fragment, /#define AF_SKIP_/);
});
