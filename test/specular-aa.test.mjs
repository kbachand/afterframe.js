import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial} from '../src/engine/index.js';
import {createPrograms} from '../src/engine/program_store.js';

test('geometric specular filtering preserves both variants, extensions and depth programs', () => {
  const gl = {
    getExtension: () => null, createProgram: () => ({}), createShader: () => ({}),
    shaderSource(shader, source) { shader.source = source; },
    compileShader() {}, attachShader() {}, bindAttribLocation() {}, linkProgram() {}
  };
  const programs = createPrograms({getContext: () => gl, info: {programs: []}}, {});
  const frame = {key: 9, directional: [{}], local: [{}]};
  const prepare = (m, depth = false) => programs.prepare(m, {}, frame, depth);
  const enabled = /#define AF_SPECULAR_AA 1/;
  for (const Material of [MeshStandardMaterial, MeshPhysicalMaterial]) {
    const m = new Material();
    const plain = prepare(m), depth = prepare(m, true);
    assert.equal(m.specularAA, false);
    assert.doesNotMatch(plain.program.fragmentShader.source, enabled);
    m.specularAA = true;
    const filtered = prepare(m);
    assert.match(filtered.program.fragmentShader.source, enabled);
    assert.match(filtered.program.fragmentShader.source, /#define AF_STOCK_LIGHTING 1/);
    assert.equal(prepare(m.clone()).program, filtered.program);
    assert.equal(prepare(m, true), depth);
    assert.doesNotMatch(depth.program.fragmentShader.source, enabled);
    m.specularAA = false;
    assert.equal(prepare(m), plain);
    m.specularAA = true;
    assert.equal(prepare(m), filtered);
    m.onBeforeCompile = shader => { shader.fragmentShader += '\n// extension'; };
    m.needsUpdate = true;
    const source = prepare(m).program.fragmentShader.source;
    assert.match(source, enabled);
    assert.doesNotMatch(source, /#define AF_STOCK_LIGHTING 1/);
    assert.match(source, /dFdx\(afSmoothNormal\)[\s\S]*discard;/);
    m.specularAA = false;
    assert.match(prepare(m).program.fragmentShader.source, /\/\/ extension/);
  }
  for (const m of [new MeshBasicMaterial(), new MeshPhysicalMaterial({flatShading: true})]) {
    const ordinary = prepare(m);
    m.specularAA = true;
    assert.equal(prepare(m), ordinary);
    assert.doesNotMatch(ordinary.program.fragmentShader.source, enabled);
  }
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('a curved glint stays visible and steadier through subpixel motion', {timeout: 60000}, async t => {
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const browser = await ({chromium, edge: chromium, firefox, webkit})[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
  try {
    const page = await browser.newPage(), origin = 'http://127.0.0.1:4197';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({body: '<!doctype html>', contentType: 'text/html'});
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      return route.fulfill({body: await readFile(new URL('..' + url.pathname, import.meta.url)), contentType: 'text/javascript'});
    });
    await page.goto(origin + '/');
    const result = await page.evaluate(async () => {
      const A = await import('/src/engine/index.js');
      const renderer = new A.AfterframeRenderer({antialias: false});
      const gl = renderer.getContext(), scene = new A.Scene();
      const camera = new A.OrthographicCamera(-2, 2, 2, -2, .1, 100);
      camera.position.z = 40;
      // Linear RGBA8. Sample a 24-pixel diameter sphere with a single white
      // glint and no diffuse, sky or softbox contribution.
      renderer.setRenderTarget(new A.WebGLRenderTarget(64, 64));
      const light = new A.DirectionalLight(0xffffff, .1);
      light.position.set(0, 0, 1);
      const m = new A.MeshPhysicalMaterial({color: 0, roughness: .19, envMapIntensity: 0});
      const mesh = new A.Mesh(new A.SphereGeometry(.75, 48, 24), m);
      scene.add(light, mesh);
      const pixels = new Uint8Array(8 * 8 * 4);
      function frame(filtered, x, y) {
        m.specularAA = filtered;
        mesh.position.set(x / 16, y / 16, 0);
        renderer.render(scene, camera);
        if (renderer.info.render.calls !== 1) throw Error('Expected one draw');
        gl.readPixels(28, 28, 8, 8, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let sum = 0;
        for (let i = 0; i < pixels.length; i += 4) sum += pixels[i];
        return sum;
      }
      function sweep(filtered) {
        const samples = [];
        for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) {
          samples.push(frame(filtered, x / 8, y / 8));
        }
        return {min: Math.min(...samples), max: Math.max(...samples),
          mean: samples.reduce((a, b) => a + b) / samples.length};
      }
      const compare = () => ({roughness: m.roughness, raw: sweep(false), filtered: sweep(true)});
      const rows = [compare()];
      // The original denominator clamp matters on very smooth surfaces.
      // Use two lights for the shared GGX path and stay below RGBA8 saturation.
      m.roughness = .025;
      const second = new A.DirectionalLight(0xffffff, .375);
      second.position.copy(light.position);
      light.intensity = second.intensity;
      scene.add(second);
      rows.push(compare());
      // An extended material with coverage and derivative-based bump mapping.
      m.map = m.bumpMap = m.roughnessMap = new A.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      m.alphaTest = .5;
      m.roughness = .15;
      m.onBeforeCompile = shader => { shader.fragmentShader += '\n// extension'; };
      m.sharedBRDF = true;
      m.needsUpdate = true;
      light.intensity = second.intensity = .05;
      rows.push(compare());
      mesh.geometry = new A.PlaneGeometry(2, 2);
      frame(false, 0, 0);
      const plane = pixels.slice();
      frame(true, 0, 0);
      const planeError = pixels.reduce((max, v, i) => Math.max(max, Math.abs(v - plane[i])), 0);
      return {rows, planeError, error: gl.getError()};
    });
    t.diagnostic(JSON.stringify(result));
    assert.equal(result.error, 0);
    assert.ok(result.planeError <= 1);
    for (const {raw, filtered} of result.rows) {
      assert.ok(raw.max > 50 && raw.max > 2 * raw.min);
      assert.ok(filtered.min > 0);
      assert.ok(filtered.max - filtered.min < .4 * (raw.max - raw.min));
      assert.ok(filtered.mean > .7 * raw.mean && filtered.mean < 1.3 * raw.mean);
    }
  } finally {
    await browser.close();
  }
});
