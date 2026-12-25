import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('spectrum renders on demand, links exact samples and keeps the slice without WebGL', {timeout: 125000}, async () => {
  const {chromium, firefox, webkit} = createRequire(resolve(root,'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const browser = await ({chromium, edge:chromium, firefox, webkit})[name].launch(name === 'edge' ?
    {channel:'msedge', args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']} : {});
  try {
    const origin = 'http://127.0.0.1:4187';
    const page = await browser.newPage({viewport:{width:1440,height:880}, reducedMotion:'reduce'});
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || !/^\/(examples\/spectrum\/(index\.html|main\.mjs|atlas\.css)|docs\/brand\/(afterframe-dark|mark)\.svg|src\/(engine\/)?[\w-]+\.m?js)$/.test(url.pathname)) {
        return route.abort();
      }
      const body = await readFile(new URL('..' + url.pathname, import.meta.url));
      const types = {html:'text/html',css:'text/css',svg:'image/svg+xml'};
      return route.fulfill({body,contentType:types[url.pathname.split('.').pop()] ?? 'text/javascript'});
    });
    await page.addInitScript(() => {
      window.metrics = {draws:0, allocations:0};
      const proto = WebGL2RenderingContext.prototype;
      for (const key of ['drawElements','drawArrays','drawElementsInstanced','drawArraysInstanced','createBuffer']) {
        const original = proto[key];
        proto[key] = function(...args) {
          window.metrics[key === 'createBuffer' ? 'allocations' : 'draws']++;
          return original.apply(this,args);
        };
      }
    });
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve({...window.metrics}))))));
    const url = origin + '/examples/spectrum/index.html';
    await page.goto(url);
    const logo = page.getByRole('img', {name:'Afterframe.js', exact:true});
    await logo.evaluate(image => image.decode());
    assert.deepEqual(errors, []);
    await page.waitForFunction(() => document.querySelector('#strength').value === '77.2');
    const metrics = await settle();
    assert.ok(metrics.draws > 0);
    assert.deepEqual(await settle(), metrics, 'idle frames must not submit work');
    const path = page.locator('#chart [data-layer="line"]');
    const original = await path.getAttribute('d');
    const canvas = page.locator('canvas');
    const initial = await canvas.screenshot();
    await page.locator('#frequency').press('Home');
    await page.waitForFunction(() => document.querySelector('#hz').value === '0 Hz');
    assert.equal(await path.getAttribute('d'), original);
    assert.equal((await settle()).allocations, metrics.allocations, 'cursor scrubbing allocated GPU buffers');
    await page.locator('#time').press('End');
    await page.waitForFunction(() => document.querySelector('#seconds').value === '60.0 s');
    assert.notEqual(await path.getAttribute('d'), original);
    assert.equal((await settle()).allocations, metrics.allocations, 'switching rows reallocated mesh buffers');
    await page.click('#orbit');
    await settle();
    assert.notDeepEqual(await canvas.screenshot(), initial);
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('#time').valueAsNumber < 120);
    await page.click('#play');
    const paused = await settle();
    assert.deepEqual(await settle(), paused);
    await page.setViewportSize({width:320,height:780});
    await settle();
    assert.ok(await logo.evaluate(image => image.width > 0 &&
      image.getBoundingClientRect().right < image.nextElementSibling.getBoundingClientRect().left));
    // Keep layout fixed while moving to a denser display. The chart must
    // get another frame even though its size observer won't fire.
    await canvas.scrollIntoViewIfNeeded();
    await settle();
    const resolution = () => canvas.evaluate(el => [el.width / el.clientWidth, el.height / el.clientHeight]);
    assert.deepEqual(await resolution(), [2,2]);
    await page.evaluate(() => {
      Object.defineProperty(window,'devicePixelRatio',{value:3, configurable:true});
      window.dispatchEvent(new Event('resize'));
    });
    const sharp = await settle();
    assert.deepEqual(await resolution(), [3,3]);
    assert.deepEqual(await settle(), sharp);
    assert.equal(sharp.allocations, metrics.allocations);
    // Dense vector paths retain more samples on the same CSS grid.
    const shape = await page.evaluate(async () => {
      const {createSeriesChart,mountSeriesChart} = await import('/src/engine/index.js');
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.style.cssText = 'width:120px;height:60px';
      document.body.appendChild(svg);
      const data = createSeriesChart(Float64Array.from({length:320}, (_,i) => i));
      const plot = mountSeriesChart(svg,data);
      const path = svg.querySelector('[data-layer="line"]');
      const full = path.getAttribute('d');
      Object.defineProperty(window,'devicePixelRatio',{value:1, configurable:true});
      window.dispatchEvent(new Event('resize'));
      await new Promise(requestAnimationFrame);
      const reduced = path.getAttribute('d');
      const exact = data.read(173).value;
      plot.dispose(); data.dispose(); svg.remove();
      return [full.includes('C'), reduced.includes('C'), exact];
    });
    assert.deepEqual(shape, [true,false,173]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
    await page.addInitScript(() => {
      const get = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type,...args) {
        return type.startsWith('webgl') ? null : get.call(this,type,...args);
      };
    });
    // A reload can restore the last slider values in Firefox. Exercise
    // a fresh navigation with the same initial readings as the 3D view.
    await page.goto(url + '?view=fallback');
    await page.waitForFunction(() => document.querySelector('#strength').value === '77.2');
    assert.ok(await page.isVisible('#notice'));
    await page.locator('#time').press('Home');
    await page.waitForFunction(() => document.querySelector('#seconds').value === '0.0 s');
    assert.ok(await path.getAttribute('d'));
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
