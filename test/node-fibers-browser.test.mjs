import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createSculpture} from '../examples/node-fibers/sculpture.mjs';

test('the sculpture loops, seeks backwards and keeps every lamp with its cradle', () => {
  const model = createSculpture();
  const {timeline, fiber, globes, cups, table, brass} = model;
  try {
    for (const time of [0, 7100, 12000, 1333, 0]) {
      const sample = timeline.sample(time);
      fiber.sample(time);
      assert.equal(table.rotation.y, sample.turn);
      assert.equal(brass.roughness, sample.finish);
      assert.deepEqual(globes.instanceMatrix.array, cups.instanceMatrix.array);
      for (let i = 0; i < 49; i++) {
        const start = i * 16 + 12;
        assert.deepEqual([...globes.instanceMatrix.array.slice(start, start + 3)],
          [i % 7 - 3, Math.fround(sample['lift' + i]), Math.floor(i / 7) - 3]);
      }
    }
    assert.deepEqual(timeline.sample(0), timeline.sample(timeline.durationMs));
  } finally {
    model.dispose();
  }
  assert.throws(() => fiber.sample(0), /disconnected/i);
});

test('the daylight graph raises and cools the sun independently of a paused wave', () => {
  const model = createSculpture();
  const {fiber, daylight, sun, sky, rim, opal, globes, cups, reflection} = model;
  try {
    fiber.sample(1812);
    const versions = [globes.instanceMatrix.version, cups.instanceMatrix.version];
    const light = () => [sun.position.y, sun.intensity, sun.color.b, sky.intensity, rim.intensity];
    let previous;
    for (const time of [0, 250, 560, 750, 1000]) {
      daylight.sample(time);
      assert(Math.abs(sun.position.length() - 1) < 1e-7);
      assert.equal(opal.emissiveIntensity, reflection.opacity);
      assert.deepEqual(opal.emissive.toArray(), reflection.color.toArray());
      const day = (sun.intensity - .95) / (3.2 - .95);
      assert(Math.abs(opal.emissiveIntensity - (.43 + (.08 - .43) * day)) < 1e-12);
      const current = light();
      if (previous) assert(current.every((v, i) => v > previous[i]));
      previous = current;
    }
    assert.equal(opal.emissiveIntensity, .08);
    assert.deepEqual(versions, [globes.instanceMatrix.version, cups.instanceMatrix.version]);
    fiber.sample(9000);
    assert.deepEqual(previous, light());
    assert.deepEqual(opal.emissive.toArray(), reflection.color.toArray());
    daylight.sample(0);
    assert(opal.emissiveIntensity > .42);
  } finally {
    model.dispose();
  }
  assert.throws(() => daylight.sample(0), /disconnected/i);
});

test('overlapping touches follow the rotating table and settle back to the exact fiber pose', () => {
  const model = createSculpture();
  const {fiber, globes, cups, ripples} = model;
  try {
    model.frame(1.12);
    fiber.sample(1900);
    const initial = globes.instanceMatrix.array.slice();
    const first = {x:.32,y:.45,seq:1,drag:false};
    ripples.apply(first,0,false);
    const frozen = globes.instanceMatrix.array.slice();
    assert.notDeepEqual(frozen,initial);
    assert.deepEqual(frozen,cups.instanceMatrix.array);
    fiber.sample(1900);
    ripples.apply(first,0,false);
    assert.deepEqual(frozen,globes.instanceMatrix.array);
    for (let seq=2;seq<40;seq++) {
      fiber.sample(1900+seq*32);
      ripples.apply({x:(seq%13)/13,y:.48,seq,drag:seq%5!==0},seq*32,true);
      assert.deepEqual(globes.instanceMatrix.array,cups.instanceMatrix.array);
      assert(globes.instanceColor.array.every(Number.isFinite));
    }
    fiber.sample(1900);
    ripples.apply(undefined,4000,true);
    assert.deepEqual(globes.instanceMatrix.array,initial);
    assert(globes.instanceColor.array.every(x=>x===1));
  } finally {
    model.dispose();
  }
});

test('the opal, turned copper and recessed pads share one deterministic, disposable surface map', () => {
  const model = createSculpture();
  const {globes, cups, copper, reflection, opal, table} = model;
  const pools = table.children.find(item => item.material === reflection);
  assert.equal(pools.instanceMatrix, globes.instanceMatrix);
  assert.equal(cups.instanceColor, globes.instanceColor);
  assert.equal(table.children.filter(item => item.isInstancedMesh).length, 4);
  function shaders(material) {
    const shader = {uniforms:{}, vertexShader:'#include <begin_vertex>',
      fragmentShader:'#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <opaque_fragment>'};
    material.onBeforeCompile(shader);
    return shader;
  }
  const map = shaders(opal).uniforms.grainMap.value;
  let disposed = 0;
  map.addEventListener('dispose', () => { disposed++; });
  const peer = createSculpture();
  try {
    assert.equal(map.generateMipmaps, true);
    assert.equal(map.image.data.byteLength, 128*128*4);
    assert.deepEqual(map.image.data, shaders(peer.opal).uniforms.grainMap.value.image.data);
    assert.equal(shaders(reflection).uniforms.grainMap.value, map);
    assert.equal(shaders(copper).uniforms.grainMap.value, map);
    assert.equal(shaders(copper).uniforms.lampTint.value, opal.color);
    assert.equal(opal.roughness, .26);
    assert.match(shaders(opal).fragmentShader, /totalSpecular/);
  } finally {
    model.dispose();
    peer.dispose();
  }
  assert.equal(disposed, 1);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('node fibers match direct scene writes in the final WebGL framebuffer', {timeout: 60000}, async t => {
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = {chromium, edge: chromium, firefox, webkit};
  assert(Object.hasOwn(engines, name));
  const browser = await engines[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
  try {
    const page = await browser.newPage({viewport: {width: 970, height: 740}, reducedMotion: 'reduce'});
    const errors = [], origin = 'http://127.0.0.1:4182';
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin ||
          !/^\/(examples\/node-fibers\/(index\.html|main\.mjs|sculpture\.mjs|ripples\.mjs|finishes\.mjs)|src\/(engine\/)?[\w-]+\.m?js)$/.test(url.pathname)) {
        return route.abort();
      }
      const body = await readFile(new URL('..' + url.pathname, import.meta.url));
      return route.fulfill({body, contentType: url.pathname.endsWith('.html') ? 'text/html' : 'text/javascript'});
    });
    await page.goto(origin + '/examples/node-fibers/index.html');
    assert.deepEqual(errors, []);
    assert.equal(await page.textContent('#toggle'), 'Play');
    await page.click('#toggle');
    await page.waitForFunction(() => document.querySelector('#seek').valueAsNumber > 0);
    await page.focus('#daylight');
    await page.keyboard.press('Home');
    assert.equal(await page.textContent('#angle'), '7°');
    assert.equal(await page.textContent('#toggle'), 'Pause');
    await page.click('#toggle');

    async function compare() {
      const result = await page.evaluate(async verifyRepeats => {
        const {player} = await import('./main.mjs');
        const {createSculpture} = await import('./sculpture.mjs');
        const {Matrix4} = await import('/src/engine/index.js');
        const {renderer} = player, gl = renderer.getContext(), slider = document.querySelector('#seek');
        const lighting = document.querySelector('#daylight');
        const width = gl.drawingBufferWidth, height = gl.drawingBufferHeight;
        const read = () => {
          const bytes = new Uint8Array(width * height * 4);
          gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          return new Uint32Array(bytes.buffer);
        };
        // On WebKit a repeat of the identical draw can shift an antialiased
        // pixel by one RGB level. Require an exact two-of-three result at
        // every pixel, without resampling the timeline or updating the pose.
        function capture(model) {
          const a = read();
          if (!verifyRepeats) return {pixels: a, unstable: 0};
          renderer.render(model.scene, model.camera);
          const b = read();
          let unstable = 0, c;
          for (let i = 0; i < a.length; i++) {
            if (a[i] === b[i]) continue;
            if (++unstable > 4 || (a[i] >>> 24) !== (b[i] >>> 24)) throw Error('Unstable coverage');
            for (const shift of [0, 8, 16]) {
              if (Math.abs(((a[i] >>> shift) & 255) - ((b[i] >>> shift) & 255)) > 1) {
                throw Error('Unstable color');
              }
            }
            if (!c) {
              renderer.render(model.scene, model.camera);
              c = read();
            }
            if (a[i] !== c[i] && b[i] !== c[i]) throw Error('No repeatable pixel');
            a[i] = c[i];
          }
          return {pixels: a, unstable};
        }
        // Independent scene. Compute the daylight response directly, with
        // the same float32 boundaries for interpolated and unit vectors.
        function setLighting(model, hour) {
          const t = hour / 1000;
          const ray = [-1 + .78 * t, .12 + .88 * t, .07 + .25 * t].map(Math.fround);
          const length = Math.hypot(...ray);
          model.sun.position.set(...ray.map(x => Math.fround(x / length)));
          const y = model.sun.position.y;
          const u = Math.max(0, Math.min(1, (y - .1) / (.92 - .1)));
          const day = u * u * (3 - 2 * u);
          model.sun.color.setRGB(1, Math.fround(.25 + (.96 - .25) * day), Math.fround(.07 + (.91 - .07) * day));
          model.sun.intensity = .95 + (3.2 - .95) * day;
          model.sky.intensity = .62 + (1.75 - .62) * day;
          model.rim.intensity = 1.6 + (3.15 - 1.6) * day;
          model.opal.emissiveIntensity = model.reflection.opacity = .43 + (.08 - .43) * day;
        }
        const ref = createSculpture();
        const canvas = document.querySelector('canvas');
        const aspect = typeof OffscreenCanvas === 'undefined' ? canvas.clientWidth / canvas.clientHeight : width / height;
        ref.frame(aspect);
        const translation = new Matrix4(), frames = [];
        let first, previous, lastTime;
        for (const [time, hour] of [[0, 560], [6143, 560], [1812, 560], [1812, 0], [1812, 1000], [12000, 560]]) {
          if (lastTime !== time) {
            slider.value = time;
            slider.dispatchEvent(new Event('input'));
          }
          if (lighting.valueAsNumber !== hour) {
            lighting.value = hour;
            lighting.dispatchEvent(new Event('input'));
          }
          if (slider.valueAsNumber !== time) throw Error('Relighting moved the playhead');
          const {pixels: actual, unstable: fiberVariance} = capture(player.sculpture);
          first ??= actual;
          const p = ref.timeline.sample(time);
          setLighting(ref, hour);
          ref.table.rotation.y = p.turn;
          ref.brass.roughness = p.finish;
          ref.opal.color.setRGB(Math.fround(p.red), Math.fround(p.green), Math.fround(p.blue));
          ref.opal.emissive.copy(ref.opal.color);
          ref.reflection.color.copy(ref.opal.color);
          for (let i = 0; i < 49; i++) {
            translation.makeTranslation(i % 7 - 3, p['lift' + i], Math.floor(i / 7) - 3);
            ref.globes.setMatrixAt(i, translation);
            ref.cups.setMatrixAt(i, translation);
          }
          ref.globes.instanceMatrix.needsUpdate = ref.cups.instanceMatrix.needsUpdate = true;
          renderer.render(ref.scene, ref.camera);
          const {pixels: expected, unstable: directVariance} = capture(ref);
          let visible = 0, different = 0, changed = 0, relit = 0;
          for (let i = 0; i < actual.length; i++) {
            if (actual[i]) visible++;
            if (actual[i] !== expected[i]) different++;
            if (actual[i] !== first[i]) changed++;
            if (lastTime === time && actual[i] !== previous[i]) relit++;
          }
          frames.push({time, hour, visible, different, changed, relit, fiberVariance, directVariance});
          previous = actual;
          lastTime = time;
        }
        ref.dispose();
        return {width, height, displayWidth:canvas.clientWidth, frames, error: gl.getError(), overflow: document.body.scrollWidth > innerWidth};
      }, name === 'webkit');
      t.diagnostic(JSON.stringify(result));
      assert.equal(result.error, 0);
      assert.equal(result.overflow, false);
      for (const {time, hour, visible, different, changed, relit} of result.frames) {
        assert(visible > result.width * result.height * .07);
        assert.equal(different, 0);
        if (time === 0 || time === 12000) assert.equal(changed, 0);
        else assert(changed > visible * .25);
        if (hour !== 560) assert(relit > visible * .25);
      }
      assert.equal(await page.textContent('#toggle'), 'Play');
      assert.equal(await page.textContent('#clock'), '12.00');
      return result;
    }

    const desktop = await compare();
    await page.setViewportSize({width: 390, height: 844});
    await page.evaluate(async previousWidth => {
      const canvas = document.querySelector('canvas');
      const {renderer, sculpture: {camera}} = (await import('./main.mjs')).player;
      const {detailPixelRatio} = await import('/src/capabilities.mjs');
      const gl = renderer.getContext();
      // The compositor can apply layout before ResizeObserver presents the
      // new projection. Require both the handheld layout and a matching pose.
      for (let i = 0; i < 90; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const w = canvas.clientWidth, h = canvas.clientHeight;
        if (!w || !h || w >= previousWidth) continue;
        if (typeof OffscreenCanvas === 'undefined') {
          if (Math.abs(camera.right / camera.top - w/h) < .001) return;
        } else {
          const ratio = detailPixelRatio(renderer.profile,w,h,devicePixelRatio);
          if (gl.drawingBufferWidth === Math.floor(w*ratio) &&
              gl.drawingBufferHeight === Math.floor(h*ratio) &&
              Math.abs(camera.right / camera.top - gl.drawingBufferWidth / gl.drawingBufferHeight) < .001) return;
        }
      }
      throw Error('Mobile buffer and camera never settled');
    }, desktop.displayWidth);
    const mobile = await compare();
    assert(mobile.displayWidth < desktop.displayWidth);
    if (await page.evaluate(() => typeof OffscreenCanvas !== 'undefined')) assert(mobile.width < desktop.width);
    else assert.equal(mobile.width, desktop.width);
    const surface = page.locator('.phase-touch'), canvas = page.locator('canvas');
    async function change(action) {
      const before = await canvas.screenshot();
      const revision = await page.evaluate(async () => (await import('./main.mjs')).player.sculpture.globes.instanceColor.version);
      await action();
      await page.waitForFunction(async previous =>
        (await import('./main.mjs')).player.sculpture.globes.instanceColor.version > previous, revision, {timeout:5000});
      // A worker or compositor can present the updated frame later than the GPU upload.
      for (let frame = 0; frame < 10; frame++) {
        if (!before.equals(await canvas.screenshot())) return;
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      }
      assert.fail('The displayed lamps did not change');
    }
    await change(() => surface.click());
    await change(() => surface.press('Enter'));
    assert.equal(await page.textContent('#clock'), '12.00');
    assert.equal(await page.textContent('#toggle'), 'Play');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
