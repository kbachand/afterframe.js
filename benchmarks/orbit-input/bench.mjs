// Run at the repository root with a separate, local benchmark dependency directory.
import {createRequire} from 'node:module';
import {resolve, dirname} from 'node:path';
const load = root => createRequire(resolve(root || '.', 'package.json'));
const {chromium} = load(process.env.AFTERFRAME_PLAYWRIGHT_ROOT)('playwright');
const touch = process.argv.includes('--touch');
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {strict as assert} from 'node:assert';
const old=execFileSync('git',['show','70e28d275de4e39f75740509d70894fe012e3632:src/engine/controls.js']);
const afterframe=await readFile('./src/engine/controls.js');
const origin='http://127.0.0.1:4155';
const three = load(process.env.AFTERFRAME_THREE_ROOT || process.env.AFTERFRAME_PLAYWRIGHT_ROOT);
const threePath = resolve(dirname(three.resolve('three')), '..')+'/';
const threelibs=new Map([
 ['/three.module.js',threePath+'build/three.module.js'],
 ['/three.core.js',threePath+'build/three.core.js'],
 ['/OrbitControls.js',threePath+'examples/jsm/controls/OrbitControls.js']
]);
const assets=new Map();
const browser=await chromium.launch({channel:process.env.AFTERFRAME_CHANNEL || undefined});
try{
 const page=await browser.newPage({viewport:{width:1024,height:800},hasTouch:touch});
 page.on('console',msg=>{if(msg.type()==='error'||msg.type()==='warning') console.log(msg.text().slice(0,250))});
 page.on('pageerror',e=>console.log(e.message.slice(0,200)));
 await page.route('**/*', async r=>{
   const url=new URL(r.request().url()),path=url.pathname;
   if(url.origin!==origin)return r.abort();
   if(path==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><script type=importmap>{"imports":{"three":"/three.module.js"}}</script><canvas width=960 height=720></canvas>'});
   if(!assets.has(path)){
     if(path==='/af/baseline.js') assets.set(path,old);
     else if(path==='/af/controls.js') assets.set(path,afterframe);
     else if(threelibs.has(path)) assets.set(path,await readFile(threelibs.get(path)));
     else if(/^\/af\/[a-z_0-9]+\.js$/.test(path))assets.set(path,await readFile('./src/engine/'+path.slice(4)));
     else return r.abort();
   }
   return r.fulfill({body:assets.get(path),contentType:'text/javascript'});
 });
 await page.goto(origin+'/');
 const results=await page.evaluate(async options=>{
   const [old,af,A,tc,T]=await Promise.all(['/af/baseline.js','/af/controls.js','/af/graph.js','/OrbitControls.js','three'].map(path=>import(path)));
   const element=document.querySelector('canvas');
   // Synthetic events do not acquire OS capture. All are addressed to the same real canvas.
   element.setPointerCapture=element.releasePointerCapture=()=>{};
   let dim=0;
   const height=Object.getOwnPropertyDescriptor(Element.prototype,'clientHeight').get;
   const variants={baseline:[old.OrbitControls,A.PerspectiveCamera],three:[tc.OrbitControls,T.PerspectiveCamera]};
   variants.framed=[af.OrbitControls,A.PerspectiveCamera];
   const kFrames=96;
   const pointer=(type,x,y)=>new PointerEvent(type,{clientX:x,clientY:y,bubbles:true,pointerId:1,pointerType:options.touch?'touch':'mouse',isPrimary:true,button:type==='pointermove'?-1:0,buttons:type==='pointerup'?0:1,cancelable:true});
   function movement(rate){
     // Every frame has the same endpoint at all rates. Subdivide the path, avoiding camera limits.
     const points=[];
     for(let i=1;i<=kFrames*rate;i++){
       const f=i/rate;
       const x=480+(24-Math.abs(24-f%48))*8;
       const y=320+(12-Math.abs(12-f%24))*4;
       points.push(pointer('pointermove',x,y));
     }return points;
   }
   function trial(name,rate,events,always,check){
     const [Orbit,Camera]=variants[name];
     const camera=new Camera(48,4/3,.1,100);
     camera.position.set(0,0,7);
     let wakes=0,poses=0,changes=0;
     const controls=new Orbit(camera,element,{onInput:()=>wakes++});
     controls.enableDamping=false;
     controls.enablePan=false;
     controls.rotateSpeed=1;
     if(check){
       const look=camera.lookAt;
       camera.lookAt=function(...args){poses++;return look.apply(this,args)};
       Object.defineProperty(element,'clientHeight',{get(){dim++;return height.call(this)},configurable:true});
       dim=0;
     }
     controls.addEventListener('change',()=>changes++);
     element.dispatchEvent(pointer('pointerdown',480,320));
     const frames=[];
     const repeats=check?1:Math.ceil(4800/events.length);
     const start=performance.now();
     for(let repeat=0;repeat<repeats;repeat++){
       for(let i=0;i<events.length;){
         for(let j=0;j<rate;j++)element.dispatchEvent(events[i++]);
         if(always||name==='framed')controls.update();
         if(check)frames.push([...camera.position.toArray(),camera.quaternion.x,camera.quaternion.y,camera.quaternion.z,camera.quaternion.w]);
       }
     }
     const cpu=(performance.now()-start)*1000/(repeats*kFrames);
     const stats={poses,changes,wakes,heightReads:dim};
     element.dispatchEvent(pointer('pointerup',480,320));controls.dispose();
     if(check)delete element.clientHeight;
     return {frames,cpu,stats};
   }
   const all=[];
   const names=Object.keys(variants);
   function delta(a,b){
     let err=0;
     for(let i=0;i<a.length;i++){
       const x=a[i],y=b[i];
       for(let j=0;j<3;j++)err=Math.max(err,Math.abs(x[j]-y[j]));
       const sign=Math.sign(x.slice(3).reduce((sum,v,k)=>sum+v*y[k+3],0));
       for(let j=3;j<7;j++)err=Math.max(err,Math.abs(x[j]-sign*y[j]));
     }
     if(!Number.isFinite(err)||err>1e-7)throw Error('Pose mismatch '+err);
     return +err.toExponential(3);
   }
   for(const rate of [1,4,12]){
     const path=movement(rate);
     for(const always of [true,false]){
       const stats={},timings={};let ref;
       for(const name of names){
         const check=trial(name,rate,path,always,true);
         if(!ref)ref=check.frames;
         stats[name]={...check.stats,error:delta(check.frames,ref)};
         if(name==='framed'&&check.stats.wakes!==kFrames)throw Error('Expected one wake per frame '+check.stats.wakes);
         timings[name]=[];
       }
       for(let rep=0;rep<options.rounds+3;rep++){
         for(let j=0;j<names.length;j++){
           const name=names[(j+rep)%names.length];
           const time=trial(name,rate,path,always,false).cpu;
           if(rep>=3)timings[name].push(time);
         }
       }
       const quantiles=Object.fromEntries(names.map(n=>{
         const x=timings[n].sort((a,b)=>a-b);
         const q=[.25,.5,.75].map(v=>+x[Math.floor(v*x.length)].toFixed(2));
         return [n,q];
       }));
       all.push({rate,always,stats,quantiles});
     }
   }
   return {version:T.REVISION,frames:kFrames,rounds:options.rounds,all};
 },{touch,rounds:process.argv.includes('--fast')?3:15});
 assert.equal(results.version,'188');console.log(JSON.stringify({...results,touch,browser:browser.version()}));
}finally{await browser.close()}
