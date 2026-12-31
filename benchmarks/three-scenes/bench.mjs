import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {cpus,platform} from 'node:os';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {summarizePairs} from './paired-stats.mjs';

const {values:{measure,out,channel,'paired-gpu':paired,sustained}}=parseArgs({options:{
  measure:{type:'boolean'}, out:{type:'string'}, channel:{type:'string',default:'msedge'},
  'paired-gpu':{type:'boolean'}, sustained:{type:'boolean'}
}});
if (paired && measure) throw Error('Run --paired-gpu and --measure separately');
if (sustained && !paired) throw Error('--sustained requires --paired-gpu');
const root=resolve(process.env.AFTERFRAME_BENCH_ROOT??'tmp/three-compare');
const require=createRequire(resolve(root,'package.json'));
const {chromium}=require('playwright');
const options={width:960,height:540,warmup:36,frames:measure?120:0,queries:36,rounds:measure?4:1};
if (paired) Object.assign(options,{pairedGPU:true,queries:sustained?360:120,pairsPerFrame:sustained?3:1,rounds:4});
const files=new Map();
function add(key,path) { files.set(key,readFileSync(path,'utf8').replaceAll('\r\n','\n')); }
for (const dir of ['src/','src/engine/']) {
  const base=new URL('../../'+dir,import.meta.url);
  for (const file of readdirSync(base).sort()) if (/\.m?js$/.test(file)) add('/'+dir+file,new URL(file,base));
}
for (const file of ['three.core.js','three.module.js']) add('/ref/'+file,resolve(root,'node_modules/three/build',file));
add('/workload.mjs',new URL('./workload.mjs',import.meta.url));
if (paired) add('/paired.mjs',new URL('./paired.mjs',import.meta.url));
const digest=createHash('sha256');
for (const [key,body] of files) digest.update(key).update(body);
const version=name=>JSON.parse(readFileSync(resolve(root,'node_modules',name,'package.json'))).version;
const browser=await chromium.launch({channel,headless:true});
const manifest={date:new Date().toISOString(),node:process.version,platform:platform(),cpu:cpus()[0].model,
  channel,browser:browser.version(),playwright:version('playwright'),three:version('three'),
  inputsSHA256:digest.digest('hex'),options};
const images={},rows=[];

function stats(samples) {
  if (!samples.length) return null;
  assert.ok(samples.every(v=>Number.isFinite(v) && v>=0));
  const sorted=[...samples].sort((a,b)=>a-b);
  const rank=p=>+sorted[Math.ceil(p*sorted.length)-1].toFixed(6);
  return {n:samples.length,median:rank(.5),p95:rank(.95)};
}

async function run(name,mode,round) {
  const page=await browser.newPage({viewport:{width:options.width,height:options.height},deviceScaleFactor:1});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',entry=>{ if (entry.type()==='error' || /INVALID_OPERATION|GL_INVALID/.test(entry.text())) errors.push(entry.text()); });
  try {
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if (url.origin!=='https://bench.invalid') return route.abort();
      const html=url.pathname==='/';
      const body=html?'<!doctype html><style>body{margin:0;overflow:hidden}</style><body>':files.get(url.pathname);
      if (!body) return route.abort();
      return route.fulfill({body,contentType:html?'text/html':'text/javascript',headers:{
        'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'
      }});
    });
    await page.goto('https://bench.invalid/');
    const data=paired
      ? await page.evaluate(async args=>(await import('/paired.mjs')).runPaired(...args),[round,mode,options])
      : await page.evaluate(async args=>(await import('/workload.mjs')).run(...args),[name,mode,options]);
    manifest.renderer??=data.renderer;
    assert.equal(data.renderer,manifest.renderer);
    images[mode]??=data.images;
    assert.deepEqual(data.images,images[mode],name+' '+mode+' differs in draw counts, coverage, uploads or RGBA');
    if (mode==='instanced') assert.deepEqual(data.images.map(x=>x.hash),images.moving.map(x=>x.hash));
    if (paired) return {mode,...data.gpu};
    const row={mode,name};
    if (measure) Object.assign(row,{submit:stats(data.submit),poseAndSubmit:stats(data.total),
      frame:stats(data.intervals),gpu:stats(data.gpu.times),supported:data.gpu.supported,
      dropped:data.gpu.dropped,disjoint:data.gpu.disjoint});
    return row;
  } finally {
    await page.close();
    if (errors.length) throw Error(errors.join('\n').slice(0,1000));
  }
}

try {
  console.log(JSON.stringify(manifest));
  for (let round=1;round<=options.rounds;round++) {
    for (const mode of ['retained','moving','instanced']) {
      for (const name of paired?['paired']:round%2?['afterframe','three']:['three','afterframe']) {
        const row={round,...await run(name,mode,round)};
        rows.push(row);
        console.log(JSON.stringify(paired?{round,mode,pairs:row.samples.length,dropped:row.dropped}:row));
      }
    }
  }
  const summary=paired?summarizePairs(rows,options):undefined;
  if (summary) console.log(JSON.stringify(summary));
  if (out) writeFileSync(out,JSON.stringify({manifest,images,rows,summary},null,2)+'\n');
  if (summary && Object.values(summary).some(result=>result.missingRounds)) process.exitCode=1;
} finally { await browser.close(); }
