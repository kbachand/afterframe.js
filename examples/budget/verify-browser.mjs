import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const workspace = resolve(process.env.AFTERFRAME_PLAYWRIGHT_ROOT ?? '.');
const { chromium, firefox, webkit } = createRequire(join(workspace, 'package.json'))('playwright');
const engines = { edge: chromium, chromium, firefox, webkit };
const engine = process.env.AFTERFRAME_BROWSER ?? 'edge';
assert(Object.hasOwn(engines, engine), 'Choose edge, chromium, firefox or webkit.');
process.env.AFTERFRAME_BUDGET_PORT = '0';
const { server } = await import('./serve.mjs');
if (!server.listening) await once(server, 'listening');
let browser;
try {
  browser = await engines[engine].launch(engine === 'edge' ? { channel: 'msedge' } : {});
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  const button = page.locator('#play');
  await page.waitForSelector('#play:enabled');
  assert.equal(await button.textContent(), 'Play');
  const width = () => page.locator('canvas').evaluate(canvas => canvas.width);
  const image = () => page.locator('canvas').evaluate(canvas => canvas.toDataURL());
  const original = await image();
  const full = await width();
  await page.locator('#time').press('ArrowRight');
  await page.locator('#time').evaluate(input => {
    input.value = 3900;
    input.dispatchEvent(new Event('input'));
  });
  assert(original !== await image(), 'Seeking draws a distinct pose');
  await page.getByText('Slow', { exact: true }).click();
  await button.click();
  await page.waitForFunction(() => document.querySelector('#scale').textContent === '70%');
  assert.equal(await width(), Math.round(full * .7));
  await page.getByText('Fast', { exact: true }).click();
  await page.waitForFunction(() => document.querySelector('canvas').width > Math.round(document.querySelector('canvas').clientWidth * .7));
  await button.click();
  assert.equal(await width(), full);
  assert.equal(await button.textContent(), 'Play');
  const paused = await image();
  await page.waitForTimeout(150);
  assert(paused === await image(), 'Paused pose is stable');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.waitForFunction(() => document.querySelector('canvas').width === document.querySelector('canvas').clientWidth);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  assert.deepEqual(errors, []);
  console.log(engine, browser.version(), 'passed seeking, adaptation, recovery, pause and resize');
} finally {
  await browser?.close();
  server.close();
}
