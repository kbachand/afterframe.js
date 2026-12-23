// Isolate fragment shader work. Both sides use the same renderer, context,
// vertex data and lights. A sample is one pair of three complete renders.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const {values} = parseArgs({ options: {
  reference: {type:'string'}, out: {type:'string'}, pairs: {type:'string', default:'100'}
}});
const root = process.env.AFTERFRAME_BENCH_ROOT, count = Number(values.pairs);
if (!root || !values.out || !/^[a-f0-9]{7,40}$/.test(values.reference ?? '') ||
    !Number.isSafeInteger(count) || count < 10 || count % 2)
  throw Error('Set AFTERFRAME_BENCH_ROOT and provide --reference <git SHA> --out <file> [--pairs <positive even count >=10>]');
const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).replaceAll('\r\n','\n');
const reference = git('rev-parse','--verify',values.reference+'^{commit}').trim();
const previous = git('show',reference+':src/engine/shaders.js');
for (const flag of ['AF_BOUNDED_LIGHTS','AF_SKIP_COAT','AF_SKIP_SHEEN'])
  if (!previous.includes(flag)) throw Error('Incompatible reference lighting flags');
const digest = file => createHash('sha256').update(readFileSync(file,'utf8').replaceAll('\r\n','\n')).digest('hex');
const { chromium } = createRequire(resolve(root,'package.json'))('playwright');
const browser = await chromium.launch({ channel:'msedge' });
try {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type()==='error') errors.push(message.text()); });
  await page.route('**/*', route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (url.origin !== 'https://lab.invalid') return route.abort();
    if (path === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><body>'});
    if (!/^\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(path)) return route.abort();
    return route.fulfill({contentType:'text/javascript',
      body: path === '/reference.js' ? previous : readFileSync('src'+path,'utf8')});
  });
  await page.goto('https://lab.invalid/');
  const result = await page.evaluate(async count => {
    const M = await import('/engine/index.js'), old = await import('/reference.js');
    const canvas = document.createElement('canvas');
    canvas.width = 1920; canvas.height = 1080;
    const gl = canvas.getContext('webgl2',{antialias:false,alpha:false});
    const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2'), info = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) throw Error('WebGL 2 elapsed query extension required');
    const device = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
    const renderer = new M.AfterframeRenderer({context:gl}), camera = new M.OrthographicCamera(-8,8,4.5,-4.5,.1,35);
    camera.position.z = 12;
    const scene = new M.Scene(), sphere = new M.SphereGeometry(.435,20,12);
    const objects = [new M.Mesh(new M.PlaneGeometry(16,9), new M.MeshStandardMaterial())];
    for (let i=0;i<144;i++) {
      const mesh = new M.Mesh(sphere,objects[0].material);
      mesh.position.set(i%16-7.5,Math.floor(i/16)-4,.48);
      objects.push(mesh);
    }
    const lamps = Array.from({length:12},(_,i) => new M.PointLight([0xffa678,0x87cbff,0xffebc8][i%3],8,3.15,2));
    const sun = new M.DirectionalLight(0xffeede,1.5);
    sun.castShadow = true;
    scene.add(...objects,...lamps,sun,new M.AmbientLight(0xffffff,.28));
    const draw = t => {
      sun.position.set(.4+.35*Math.cos(t*.027),.7,.6);
      lamps.forEach((light,i) => light.position.set(i%4*4-6+.7*Math.cos(t*.036+i),Math.floor(i/4)*3-3+.55*Math.sin(t*.043+i),1.65));
      renderer.render(scene,camera);
    };
    // Expand the reference's own chunks. Passing it through the current
    // include resolver would accidentally measure parts of the new shader.
    const original = old.ShaderLib.standard.fragmentShader.replace(/#include\s*<([A-Za-z0-9_]+)>/g,
      (_,key) => '\n'+old.ShaderChunk[key]+'\n');
    const options = [{color:0x657997,roughness:.6},...[.17,.35,.56,.83].map((roughness,i) =>
      ({roughness,metalness:i*.2,color:0xe0b784}))];
    const next = () => new Promise(requestAnimationFrame);
    const median = values => {
      const v = [...values].sort((a,b) => a-b);
      return (v[v.length/2-1]+v[v.length/2])/2;
    };
    const cases = [];
    for (const name of ['finite','mixed','extension']) {
      const custom = name==='extension';
      renderer.shadowMap.enabled = custom;
      renderer.shadowMap.autoUpdate = false;
      sun.visible = name!=='finite';
      lamps.forEach((light,i) => {
        light.visible = name==='finite' || (name==='mixed' && i<4);
        light.distance = name==='finite' ? 3.15 : 0;
        light.intensity = name==='finite' ? 8 : 2;
      });
      const variants = [false,true].map(current => options.map((opts,i) => {
        const m = i ? new M.MeshPhysicalMaterial(opts) : new M.MeshStandardMaterial(opts);
        if (!current) {
          if (!custom) Object.assign(m.defines,{AF_BOUNDED_LIGHTS:1,AF_SKIP_SHEEN:1,AF_SKIP_COAT:1});
          m.onBeforeCompile = recipe => { recipe.fragmentShader = original; };
        }
        if (custom) {
          m.omitZeroLobes = m.specializeShadows = current;
          m.onBeforeCompile = recipe => {
            const src = current ? recipe.fragmentShader : original;
            recipe.fragmentShader = src.replace('vec4(diffuse,opacity)','vec4(diffuse*vec3(.95,1.,.93),opacity)');
          };
        }
        return m;
      }));
      const select = side => objects.forEach((o,i) => {o.material=variants[side][i ? (i-1)%4+1 : 0];});
      let referencePixels;
      const hashes = [], differences = [], pixels = new Uint8Array(1920*1080*4);
      for (const t of [0,41,125]) for (const side of [0,1]) {
        select(side); draw(t);
        if (renderer.info.render.calls!==145 || renderer.info.render.triangles!==63362) throw Error('Geometry changed');
        gl.readPixels(0,0,1920,1080,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pixels)),v=>v.toString(16).padStart(2,'0')).join('');
        if (!side) {
          hashes.push(hash);
          referencePixels=pixels.slice();
        } else {
          let channels=0,max=0;
          if (hashes.at(-1)!==hash) for (let k=0;k<pixels.length;k++) {
            const delta=Math.abs(pixels[k]-referencePixels[k]);
            if (delta) channels++;
            max=Math.max(max,delta);
          }
          differences.push({channels,max,currentHash:hash});
          if (channels && (!custom || max>1 || channels>pixels.length/100000))
            throw Error(name+' RGBA mismatch at pose '+t+': '+channels+' channels, max '+max);
        }
      }
      if (new Set(hashes).size!==3) throw Error('Missing animation');
      const pending = [], rows = Array.from({length:count},()=>[]);
      for (let i=-36;i<count || pending.length;i++) {
        if (i>count+90) throw Error('Incomplete queries');
        await next();
        if (i<count) {
          for (const side of i&1 ? [1,0] : [0,1]) {
            select(side);
            const q=gl.createQuery();
            gl.beginQuery(ext.TIME_ELAPSED_EXT,q);
            draw(i*3); draw(i*3+1); draw(i*3+2);
            gl.endQuery(ext.TIME_ELAPSED_EXT);
            pending.push({q,side,i});
          }
          gl.flush();
        }
        if (gl.getParameter(ext.GPU_DISJOINT_EXT)) throw Error('Disjoint GPU timer');
        while (pending.length && gl.getQueryParameter(pending[0].q,gl.QUERY_RESULT_AVAILABLE)) {
          const {q,side,i} = pending.shift(), ms = gl.getQueryParameter(q,gl.QUERY_RESULT)/3e6;
          if (i>=0) rows[i][side]=ms;
          gl.deleteQuery(q);
        }
      }
      if (gl.isContextLost() || gl.getError() || rows.some(([a,b])=>!(a>0 && b>0))) throw Error('Invalid GPU run');
      cases.push({name,hashes,differences,previousMs:median(rows.map(r=>r[0])),currentMs:median(rows.map(r=>r[1])),
        pairedPercentLess:100*(1-median(rows.map(([a,b])=>b/a))),lowerIn:rows.filter(([a,b])=>b<a).length,rows});
    }
    renderer.dispose();
    return {device,cases};
  }, count);
  if (errors.length) throw Error(errors.join('\n'));
  const report = {reference,browser:browser.version(),count,
    shaders:digest('src/engine/shaders.js'),programs:digest('src/engine/program_store.js'),...result};
  writeFileSync(values.out,JSON.stringify(report)+'\n');
  for (const {name,previousMs,currentMs,pairedPercentLess,lowerIn} of result.cases)
    console.log({name,previousMs,currentMs,pairedPercentLess,lowerIn,count});
} finally { await browser.close(); }
