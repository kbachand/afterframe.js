// Compare two source trees with the same scene, camera and light animation.
import {createRequire} from 'node:module';
import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
const {values}=parseArgs({options:{reference:{type:'string'},out:{type:'string'},rounds:{type:'string',default:'4'}}});
const rounds=Number(values.rounds);
const root=process.env.AFTERFRAME_BENCH_ROOT;
if(!root||!values.reference||!values.out||!Number.isInteger(rounds)||rounds<2||rounds%2)throw Error('Provide AFTERFRAME_BENCH_ROOT, --reference <src>, --out <file> and an even number of rounds');
const {chromium}=createRequire(resolve(root,'package.json'))('playwright');
function source(dir){
  const files=new Map(), digest=createHash('sha256');
  for(const part of ['','engine/'])for(const name of readdirSync(resolve(dir,part)).sort()){
    if(!/\.m?js$/.test(name))continue;
    const text=readFileSync(resolve(dir,part,name),'utf8').replaceAll('\r\n','\n');
    files.set('/'+part+name,text);
    digest.update(part+name).update(text);
  }
  return {files,hash:digest.digest('hex')};
}
const previous=source(values.reference),current=source('src');
const browser=await chromium.launch({channel:'msedge'});
const rows=[], report={browser:browser.version(),previous:previous.hash,current:current.hash,rounds,rows};
try {
  for(let i=0;i<rounds;i++)for(const name of i%2?['current','previous']:['previous','current']){
    const files=(name==='current'?current:previous).files;
    const page=await browser.newPage({viewport:{width:1920,height:1080}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const url=new URL(route.request().url()),html=url.pathname==='/';
      if(url.origin!=='https://lab.invalid'||!html&&!files.has(url.pathname))return route.abort();
      return route.fulfill({contentType:html?'text/html':'text/javascript',body:html?'<!doctype html><body>':files.get(url.pathname),
        headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}});
    });
    await page.goto('https://lab.invalid/');
    const result=await page.evaluate(async()=>{
      const M=await import('/engine/index.js');
      const canvas=document.createElement('canvas');canvas.width=1920;canvas.height=1080;document.body.append(canvas);
      const gl=canvas.getContext('webgl2',{antialias:false,alpha:false});
      const ext=gl.getExtension('EXT_disjoint_timer_query_webgl2'),info=gl.getExtension('WEBGL_debug_renderer_info');
      if(!ext||!crossOriginIsolated)throw Error('GPU timer and isolated clock required');
      const renderer=new M.AfterframeRenderer({context:gl}),camera=new M.OrthographicCamera(-8,8,4.5,-4.5,.1,35);
      camera.position.z=12;
      const scene=new M.Scene(),sphere=new M.SphereGeometry(.435,20,12),panel=new M.PlaneGeometry(16,9);
      const materials=[.17,.35,.56,.83].map((roughness,i)=>new M.MeshPhysicalMaterial({roughness,metalness:i*.2,color:0xe0b784}));
      scene.add(new M.Mesh(panel,new M.MeshStandardMaterial({color:0x657997,roughness:.6})),new M.AmbientLight(0xffffff,.28));
      for(let i=0;i<144;i++){
        const o=new M.Mesh(sphere,materials[i%4]);
        o.position.set(i%16-7.5,Math.floor(i/16)-4,.48);
        scene.add(o);
      }
      const lamps=Array.from({length:12},(_,i)=>new M.PointLight([0xffa678,0x87cbff,0xffebc8][i%3],8,3.15,2));
      scene.add(...lamps);
      const pose=t=>lamps.forEach((l,i)=>l.position.set(i%4*4-6+.7*Math.cos(t*.036+i),Math.floor(i/4)*3-3+.55*Math.sin(t*.043+i),1.65));
      const draw=()=>renderer.render(scene,camera);
      // Four complete consecutive frames per query. Amortize timer overhead
      // and keep the device occupied across the sampling window.
      const burst=t=>{for(let j=0;j<4;j++){pose(4*t+j);draw();}};
      const snapshot=[];
      for(const t of [0,41,125]){
        pose(t);draw();
        const pixels=new Uint8Array(1920*1080*4);
        gl.readPixels(0,0,1920,1080,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const sum=await crypto.subtle.digest('SHA-256',pixels);
        snapshot.push(Array.from(new Uint8Array(sum),v=>v.toString(16).padStart(2,'0')).join(''));
      }
      if(new Set(snapshot).size!==3||renderer.info.render.calls!==145)throw Error('Missing geometry or animation');
      const next=()=>new Promise(requestAnimationFrame);
      const cpu=[],gpu=[],pending=[];
      for(let t=0;t<165;t++){
        await next();pose(4*t);
        const start=performance.now();draw();
        if(t>=45)cpu.push(performance.now()-start);
        for(let j=1;j<4;j++){pose(4*t+j);draw();}
      }
      for(let t=0;t<100&&(t<60||pending.length);t++){
        await next();
        if(t<60){
          const q=gl.createQuery();gl.beginQuery(ext.TIME_ELAPSED_EXT,q);burst(t);gl.endQuery(ext.TIME_ELAPSED_EXT);gl.flush();pending.push(q);
        }
        if(gl.getParameter(ext.GPU_DISJOINT_EXT))throw Error('Disjoint GPU timer');
        while(pending.length&&gl.getQueryParameter(pending[0],gl.QUERY_RESULT_AVAILABLE)){
          const q=pending.shift();gpu.push(gl.getQueryParameter(q,gl.QUERY_RESULT)/4e6);gl.deleteQuery(q);
        }
      }
      if(gl.isContextLost()||gl.getError()||gpu.length!==60)throw Error('Incomplete run');
      const {calls,triangles}=renderer.info.render;
      const device=gl.getParameter(info?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
      renderer.dispose();
      return {device,calls,triangles,snapshot,cpu,gpu};
    });
    await page.close();
    if(errors.length)throw Error(errors.join('\n'));
    for(const key of ['device','calls','triangles','snapshot'])if(rows.length&&JSON.stringify(result[key])!==JSON.stringify(rows[0][key]))throw Error('Mismatch '+key+' '+JSON.stringify(result[key]));
    rows.push({round:i+1,name,...result});
    writeFileSync(values.out,JSON.stringify(report)+'\n');
    const median=a=>[...a].sort((x,y)=>x-y)[a.length/2-1];
    console.log(i+1,name,median(result.cpu),median(result.gpu));
  }
}finally{await browser.close();}
