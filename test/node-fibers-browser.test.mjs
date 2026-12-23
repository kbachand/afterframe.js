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
          !/^\/(examples\/node-fibers\/(index\.html|main\.mjs|sculpture\.mjs)|src\/(engine\/)?[\w-]+\.m?js)$/.test(url.pathname)) {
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
        ref.frame(width / height);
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
        return {width, height, frames, error: gl.getError(), overflow: document.body.scrollWidth > innerWidth};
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
    await page.waitForFunction(() => document.querySelector('canvas').width === document.querySelector('canvas').clientWidth);
    const mobile = await compare();
    assert(mobile.width < desktop.width);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
