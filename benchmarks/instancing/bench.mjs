// Run from a checkout root, or pass --source pointing to its src folder.
// All external modules are loaded from the isolated benchmark installation.
import {checkView,names,visibilityDigest} from './visibility-summary.mjs';
import {createRequire} from 'node:module';
import {readFileSync, readdirSync, writeFileSync, mkdirSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {createHash} from 'node:crypto';
const {values}=parseArgs({options:{
  measure:{type:'boolean',default:false},'check-files':{type:'boolean',default:false},frames:{type:'string',default:'180'},runs:{type:'string',default:'3'},
  warmup:{type:'string',default:'45'},gpu:{type:'string',default:'30'},out:{type:'string'},source:{type:'string'},
  visibility:{type:'boolean'},sustained:{type:'string'}, scale:{type:'string',default:'1'},throttle:{type:'string',default:'1'}
}});
const scale=Number(values.scale),rate=Number(values.throttle);
const options={width:960,height:540,columns:32*scale,rows:18*scale,warmup:Number(values.warmup),
  frames:values.measure?Number(values.frames):0,gpuSamples:Number(values.gpu)};
const rounds=values.measure?Number(values.runs):1;
if(![1,2,3].includes(scale)||![1,2,4,6].includes(rate)||!Number.isInteger(rounds)||rounds<1)throw Error('Invalid scale, throttle or run count');
for(const n of Object.values(options))if(!Number.isInteger(n)||n<0)throw Error('Invalid frame count');
if(values.sustained!==undefined){
  const batch=Number(values.sustained);
  if(!values.measure||![4,8,16,32].includes(batch)||!options.gpuSamples||!options.warmup||!options.frames)
    throw Error('Sustained timing requires --measure, a batch of 4/8/16/32, warmup, CPU and GPU samples');
  options.batch=batch;
}
if(values.visibility){
  if(!values.measure||options.batch||scale!==1||rate!==1||!options.gpuSamples)
    throw Error('Use --visibility with --measure, a positive --gpu and the default scale and throttle');
  Object.assign(options,{samples:options.gpuSamples,repeat:4,width:960,height:480,columns:80,rows:48,warmup:10});
  delete options.gpuSamples;
  delete options.frames;
}
const root=process.env.AFTERFRAME_BENCH_ROOT;
if(!root)throw Error('Set AFTERFRAME_BENCH_ROOT to the directory containing the external node_modules.');
const modules=resolve(root,'node_modules');
const versions={};
for(const name of ['babylonjs','playwright','three']) {
  const pkg=JSON.parse(readFileSync(resolve(modules,name,'package.json'),'utf8'));
  if(pkg.name!==name)throw Error('Unexpected package '+name);
  versions[name]=pkg.version;
}
const {chromium}=createRequire(resolve(root,'package.json'))(resolve(modules,'playwright'));
const afterframe=resolve(values.source??process.env.AFTERFRAME_SOURCE??'src');
const files=new Map();
function add(url,path){files.set(url,readFileSync(path));}
for(const f of readdirSync(afterframe+'/engine').filter(f=>f.endsWith('.js')))add('/af/engine/'+f,afterframe+'/engine/'+f);
for(const f of ['draw-stream.mjs','capabilities.mjs'])add('/af/'+f,afterframe+'/'+f);
for(const f of ['three.module.js','three.core.js'])add('/three/'+f,resolve(modules,'three/build',f));
add('/babylon.js',resolve(modules,'babylonjs/babylon.js'));
add('/workload.mjs',new URL('./workload.mjs',import.meta.url));
const sha=createHash('sha256');
for(const [url,src] of files)if(url.startsWith('/af/'))sha.update(url).update(src);
const workload=files.get('/workload.mjs').toString('utf8').replaceAll('\r\n','\n').trimEnd()+'\n';
const manifest={rendererSource:'RENDERER',engineDigest:sha.digest('hex'),workloadDigest:createHash('sha256').update(workload).digest('hex'),versions,
  options,rounds,rate,started:new Date().toISOString(),mode:values.measure?'timed':'validation-only'};
const percent=(a,p)=>a.length?[...a].sort((a,b)=>a-b)[Math.ceil(a.length*p)-1]:null;
const stats=values=>({n:values.length,median:percent(values,.5),p95:percent(values,.95),
  mean:values.length?values.reduce((a,b)=>a+b,0)/values.length:null});
const rows=[],reference=[];
function validateSamples(data){
  for(const [i,v] of data.validation.entries()){
    const sample=Buffer.from(v.sample,'base64');delete v.sample;
    if(!reference[i])reference[i]=sample;
    let changed=0,sum=0;
    for(let k=0;k<sample.length;k+=3){
      let delta=0;
      for(let c=0;c<3;c++){
        const diff=Math.abs(sample[k+c]-reference[i][k+c]);delta=Math.max(diff,delta);sum+=diff;
      }
      if(delta>1)changed++;
    }
    v.meanChannelDelta=sum/sample.length;v.differentFraction=3*changed/sample.length;
    if(rows.length&&rows[0].validation[i].hash!==v.hash)throw Error('Different full-frame RGB result for '+data.name+': '+JSON.stringify(v));
    if(rows.length&&JSON.stringify(v.raster)!==JSON.stringify(rows[0].validation[i].raster))throw Error('Different raster state '+data.name+': '+JSON.stringify(v.raster));
    if(v.meanChannelDelta>.2||v.differentFraction>.005)throw Error('Unequal rendered pixels for '+data.name+': '+JSON.stringify(v));
    if(v.uploadedBytes!==options.columns*options.rows*64)throw Error('Unexpected upload size '+JSON.stringify(v));
  }
  if(!data.isolation||data.context.antialias||data.context.stencil||data.context.alpha)throw Error('Inconsistent context or clock quality');
}
if(values.visibility){
  add('/visibility.mjs',new URL('./visibility.mjs',import.meta.url));
  manifest.visibilityDigest=visibilityDigest();
  delete manifest.workloadDigest;
}
if(values['check-files']){
  console.log(JSON.stringify({engineDigest:manifest.engineDigest,workloadDigest:manifest.workloadDigest,versions}));
  process.exit(0);
}
if(options.batch){
  files.set('/workload.mjs',workload+'export {prepare, pose, validate};\n');
  add('/sustained.mjs',new URL('./sustained.mjs',import.meta.url));
  manifest.sustainedDigest=createHash('sha256').update(files.get('/sustained.mjs').toString('utf8').replaceAll('\r\n','\n')).digest('hex');
}
const browser=await chromium.launch({channel:'msedge',headless:true});
manifest.edge=browser.version();
const out=values.out ?? (values.measure?'results/measured.json':'results/check.json');
mkdirSync(dirname(out),{recursive:true});
const save=()=>writeFileSync(out,JSON.stringify({manifest,rows},null,2)+'\n');
console.log(JSON.stringify(manifest));
const engines=values.visibility?names:['afterframe','three','babylon'];
try{
  for(let i=0;i<rounds;i++)for(let slot=0;slot<engines.length;slot++){
    const at=options.batch&&i%6>=3 ? 2-slot : slot;
    const name=engines[(at+i)%engines.length];
    const page=await browser.newPage({viewport:{width:options.width,height:options.height},deviceScaleFactor:1});
    const errors=[];
    page.on('pageerror',e=>{errors.push(e.message);console.error(e.message.slice(0,600));});
    page.on('console',entry=>{if(entry.type()==='error'||/GL_INVALID|INVALID_OPERATION|WebGL:/.test(entry.text())){errors.push(entry.text());console.error(entry.text().slice(0,500));}});
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!=='https://bench.invalid')return route.abort();
      const html=url.pathname==='/';
      const body=html?'<!doctype html><meta charset="utf-8"><style>body{margin:0;overflow:hidden}</style><body>':files.get(url.pathname);
      if(!body)return route.fulfill({status:404,body:''});
      return route.fulfill({status:200,contentType:html?'text/html':'text/javascript',body,
        headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'}});
    });
    try{
      await page.goto('https://bench.invalid/');
      if(rate>1){const session=await page.context().newCDPSession(page);await session.send('Emulation.setCPUThrottlingRate',{rate});}
      const result=await page.evaluate(async args=>(await import(args[1].repeat?'/visibility.mjs':args[1].batch?'/sustained.mjs':'/workload.mjs')).run(...args),[name,options]);
      if(options.batch&&(result.final.uploadedBytes!==options.columns*options.rows*64||
          rows.length&&rows[0].final.hash!==result.final.hash))throw Error('Different final frame or upload');
      if(values.visibility)checkView(rows,{round:i+1,slot:slot+1,...result},manifest);
      else validateSamples(result);
      if(errors.length)throw Error(errors[0].slice(0,460));
      if(rows.length&&result.renderer!==rows[0].renderer)throw Error('GPU changed between runs');
      const summary=values.measure&&!values.visibility?{submit:stats(result.submit),cpu:stats(result.cpu),pacing:stats(result.intervals),
        fps:1000/stats(result.intervals).mean,gpu:stats(result.gpu.values),gpuSupported:result.gpu.supported}:null;
      rows.push({round:i+1,slot:slot+1,...result,summary});
      console.log(name,i+1,result.renderer,JSON.stringify(result.validation[0]),JSON.stringify(values.visibility?stats(result.gpu):summary));save();
    }finally{await page.close();}
  }
  manifest.finished=new Date().toISOString();save();
}finally{await browser.close();}
