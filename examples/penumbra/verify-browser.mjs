import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(process.env.AFTERFRAME_PLAYWRIGHT_ROOT ?? '.');
const { chromium, firefox, webkit } = createRequire(join(root, 'package.json'))('playwright');
const engine = process.env.AFTERFRAME_BROWSER ?? 'edge';
const type = { edge: chromium, chromium, firefox, webkit }[engine];
const dir = resolve(process.env.AFTERFRAME_OUTPUT ?? 'tmp/penumbra');
await mkdir(dir, { recursive: true });
process.env.AFTERFRAME_PORT = '0';
const { server } = await import('./serve.mjs');
if (!server.listening) await once(server, 'listening');
let browser;
try {
  browser = await type.launch(engine === 'edge' ? { channel: 'msedge' } : {});
  const page = await browser.newPage({ viewport: { width: 1540, height: 980 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()); });
  // Read the actual drawing buffer before the compositor can discard it.
  // This probe runs only in the verifier, outside timed playback.
  await page.addInitScript(() => {
    const draw = WebGL2RenderingContext.prototype.drawArrays;
    WebGL2RenderingContext.prototype.drawArrays = function (...args) {
      draw.apply(this, args);
      if (window.captureNext) {
        window.lastFrame = this.canvas.toDataURL();
        window.captureNext = false;
      }
    };
  });
  await page.goto('http://127.0.0.1:' + server.address().port);
  const canvas = page.locator('canvas');
  await page.waitForFunction(() => document.querySelector('canvas').dataset.state);
  assert.equal(await canvas.getAttribute('data-state'), 'ready', errors.join('\n'));
  await page.waitForFunction(() => document.querySelector('canvas').width > 1200);
  const pose = async ms => {
    await page.locator('input').evaluate((input, value) => {
      window.captureNext = true;
      input.value = value;
      input.dispatchEvent(new Event('input'));
    }, ms);
    await page.waitForFunction(value => document.querySelector('output').value === (value / 1000).toFixed(1) + ' s', ms);
    await page.waitForFunction(() => !window.captureNext);
    const capture = Buffer.from(await page.evaluate(() => window.lastFrame.split(',')[1]), 'base64');
    await writeFile(join(dir, 'planet-' + ms + '.png'), capture);
    assert(capture.length > 50000, 'Scene contains detailed pixels');
    return capture;
  };
  const still = await pose(0);
  assert.notDeepEqual(await pose(15500), still);
  assert.deepEqual(await pose(0), still, 'Seeking restores a deterministic frame');
  assert.notDeepEqual(await pose(24600), still);
  await page.locator('button').click();
  await page.waitForFunction(() => Number(document.querySelector('input').value) > 24700);
  await page.locator('button').click();
  await page.waitForFunction(() => document.querySelector('button').textContent === 'Play');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('canvas').width < 390);
  assert.equal(await canvas.evaluate(c => c.getContext('webgl2').getError()), 0);
  assert.deepEqual(errors, []);
  console.log(engine, browser.version(), 'passed three native poses, deterministic seeking, playback, pause and compact resize');
} finally {
  await browser?.close();
  server.close();
}
