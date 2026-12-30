import assert from 'node:assert/strict';
import {cpus,platform} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as current from '../../src/engine/index.js';

const [base] = process.argv.slice(2);
if (!base) throw Error('Pass a baseline checkout path, e.g. node benchmarks/render-order/bench.mjs tmp/order-base');
const baseline = await import(pathToFileURL(resolve(base,'src/engine/index.js')));
const warmup = 4, rounds = 12;

// Time the real scene graph, visibility, lighting and queue selection. Replace
// WebGL submission with an exact trace of the traversal slots drawn per frame.
function workload(AF, count, mode, frames) {
  const camera = new AF.PerspectiveCamera(58, 1.6, .1, 80);
  const scene = new AF.Scene(), plane = new AF.PlaneGeometry(.12,.12);
  const materials = Array.from({length: 16}, (_, i) => new AF.MeshStandardMaterial({transparent:i%4===0}));
  const trace = new Uint32Array(count * frames);
  let offset = 0;
  const renderer = Object.assign(Object.create(AF.AfterframeRenderer.prototype), {
    gl:{isContextLost:()=>false}, info:{render:{frame:0}}, shadowMap:{enabled:false},
    instanceBatches:new Map(), batches:new Map(), activeTarget:null,
    clear(){}, enableWrites(){}, submit({o}){ trace[offset++] = o.userData.index; }
  });
  const meshes = Array.from({length:count}, (_, i) => {
    const mesh = new AF.Mesh(plane, materials[i%materials.length]);
    mesh.userData.index = i;
    mesh.position.set(2*Math.cos(i*17),2*Math.sin(i*7),Math.sin(i*43)*2);
    scene.add(mesh);
    return mesh;
  });
  scene.add(new AF.HemisphereLight(),new AF.DirectionalLight());
  return {trace, run(round) {
    offset = 0;
    const start = performance.now();
    for (let i=0; i<frames; i++) {
      const t = (round*frames+i)*.016;
      camera.position.set(Math.sin(t),0,10+.5*Math.cos(t));
      if (mode==='orbit') camera.rotation.y = .12*Math.sin(t);
      if (mode==='shuffle') {
        for (let j=0; j<count; j++) meshes[j].renderOrder = Math.imul(j+1,Math.imul(round*frames+i+1,2654435761))>>>0;
      }
      renderer.render(scene,camera);
    }
    const elapsed = performance.now()-start;
    assert.equal(offset, trace.length);
    return elapsed*1000/frames;
  }};
}

function median(values) {
  const sorted = [...values].sort((a,b)=>a-b);
  return (sorted[rounds/2-1]+sorted[rounds/2])/2;
}
console.log(JSON.stringify({cpu:cpus()[0].model, platform:platform(), node:process.version, warmup, rounds, unit:'µs/frame'}));
for (const count of [512,2048]) {
  const frames = 65536 / count;
  for (const mode of ['track','orbit','shuffle']) {
    const a = workload(baseline,count,mode,frames), b = workload(current,count,mode,frames);
    const before = [], after = [];
    for (let round=0; round<warmup+rounds; round++) {
      const first = (round%2 ? b : a).run(round);
      const second = (round%2 ? a : b).run(round);
      assert.deepEqual(a.trace, b.trace);
      if (round>=warmup) {
        before.push(round%2 ? second : first);
        after.push(round%2 ? first : second);
      }
    }
    const oldUs = median(before), newUs = median(after);
    console.log(JSON.stringify({count,mode,frames,oldUs,newUs,savedPercent:(1-newUs/oldUs)*100,before,after}));
  }
}
