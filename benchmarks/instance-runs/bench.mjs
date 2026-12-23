import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {cpus, platform, release} from 'node:os';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {measure: {type: 'boolean'}, out: {type:'string'}}});
const root = process.env.AFTERFRAME_BENCH_ROOT;
if (!root) throw Error('Set AFTERFRAME_BENCH_ROOT to the external directory containing node_modules');
const external = resolve(root, 'node_modules');
const {chromium} = createRequire(resolve(root, 'package.json'))(resolve(external, 'playwright'));
const options = {width: 640, height: 360, layers: 96, copies: 32, warmup: 36, frames: values.measure ? 120 : 0, queries: 30};
const files = new Map();
const add = (url, path) => files.set(url, readFileSync(path, 'utf8').replaceAll('\r\n','\n'));
const source = new URL('../../src/', import.meta.url);
for (const path of ['', 'engine/']) {
  for (const name of readdirSync(new URL(path, source)).sort()) {
    if (/\.m?js$/.test(name)) add('/src/' + path + name, new URL(path + name, source));
  }
}
for (const f of ['three.core.js', 'three.module.js']) add('/ref/' + f, resolve(external, 'three/build', f));
add('/workload.mjs', new URL('./workload.mjs', import.meta.url));
const digest = createHash('sha256');
for (const [url, text] of files) digest.update(url).update(text);
const version = name => JSON.parse(readFileSync(resolve(external, name, 'package.json'), 'utf8')).version;
const browser = await chromium.launch({channel: 'msedge', headless: true});
const manifest = {date: new Date().toISOString(), node: process.version, platform: platform() + ' ' + release(),
  cpu: cpus()[0].model, edge: browser.version(), playwright: version('playwright'), three: version('three'),
  inputsSHA256: digest.digest('hex'), options};
const names = ['grouped', 'ordinary', 'three'];
const rows = [], reference = [];
const stats = list => {
  if (!list.length) return null;
  if (list.some(v => !Number.isFinite(v) || v < 0)) throw Error('Invalid duration');
  const sorted = [...list].sort((a,b) => a-b);
  const percentile = p => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(6);
  return {n: list.length, median: percentile(.5), p95: percentile(.95)};
};
async function sample(name) {
  const page = await browser.newPage({viewport: {width: options.width, height: options.height}, deviceScaleFactor: 1});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', e => { if (e.type() === 'error' || /INVALID_OPERATION|GL_INVALID/.test(e.text())) errors.push(e.text()); });
  try {
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://bench.invalid') return route.abort();
      const html = url.pathname === '/';
      const body = html ? '<!doctype html><style>body{margin:0;overflow:hidden}</style><body>' : files.get(url.pathname);
      if (!body) return route.abort();
      return route.fulfill({body, contentType:html ? 'text/html' : 'text/javascript',
        headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'}});
    });
    await page.goto('https://bench.invalid/');
    const data = await page.evaluate(async args => (await import('/workload.mjs')).run(...args), [name, options]);
    if (errors.length) throw Error(errors.join('\n').slice(0,800));
    manifest.gpu ??= data.renderer;
    if (data.renderer !== manifest.gpu) throw Error('GPU changed');
    for (const [i, {step, reverse, hash, covered}] of data.check.entries()) {
      reference[i] ??= {step, reverse, hash, covered};
      if (hash !== reference[i].hash) throw Error('Different RGBA frame for ' + name + ' pose ' + i);
    }
    const {calls, triangles, bytes} = data.check[0];
    const row = {name, calls, triangles, bytes};
    if (options.frames) Object.assign(row, {
      submit:stats(data.submit), poseAndSubmit:stats(data.total), frame:stats(data.intervals),
      gpu:stats(data.gpu.ms), gpuSupported:data.gpu.supported, dropped:data.gpu.dropped, disjoint:data.gpu.disjoint
    });
    return row;
  } catch(e) {
    if (errors.length) console.error(errors[0].slice(0,800));
    throw e;
  } finally { await page.close(); }
}
try {
  console.log(JSON.stringify(manifest));
  for (let r = 0; r < (options.frames ? 3 : 1); r++) for (let slot = 0; slot < 3; slot++) {
    const row = {round:r+1, slot:slot+1, ...await sample(names[(slot+r)%3])};
    rows.push(row);
    console.log(JSON.stringify(row));
  }
  console.log('Validated three identical full-frame RGBA digests per run, including reversed order.');
  if (values.out) writeFileSync(values.out, JSON.stringify({manifest,reference,rows}, null, 2) + '\n');
} finally { await browser.close(); }
