// Node-only binding dispatch benchmark. With no --measure flag, just check
// the complete stream of emitted values and sampler assignments.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {parseArgs} from 'node:util';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {cpus} from 'node:os';

const {values} = parseArgs({options:{measure:{type:'boolean'}, source:{type:'string'}}});
const source = values.source ? pathToFileURL(resolve(values.source)) : new URL('../../src/engine/fiber.js', import.meta.url);
const {linkProgramInputs} = await import(source.href);

function dynamic(program, custom, m) {
  const {uniforms} = program;
  return (u, token) => {
    const first = program.lastFrame !== token;
    program.lastFrame = token;
    let unit = 0;
    for (const {name, texture, write, perFrame} of uniforms) {
      if (perFrame && !first && custom[name] === undefined) continue;
      const v = custom[name]?.value ?? u[name] ?? m[name];
      if (texture) write(v, unit++);
      else if (v != null) write(v);
    }
  };
}

const shared = ['projectionMatrix', 'viewMatrix', 'cameraPosition', 'afGround', 'afSky',
  'directionalLights[0].direction', 'directionalLights[0].color', 'afShadowClip', 'fogDensity'];
const textures = ['map', 'directionalShadowMap', 'uNoise', 'normalMap'];
const layouts = [
  ['projectionMatrix', 'modelViewMatrix', 'map', 'opacity', 'alphaTest', 'uPhase'],
  ['modelMatrix', 'viewMatrix', 'map', 'normalMatrix', 'projectionMatrix', 'diffuse', 'opacity', 'uPhase',
    'afSky', 'afGround', 'modelViewMatrix', 'directionalLights[0].direction', 'directionalLights[0].color'],
  [...shared, 'modelMatrix', 'map', 'modelViewMatrix', 'directionalShadowMap', 'normalMatrix', 'afMapMatrix',
    'uPhase', 'uNoise', 'afReceive', 'diffuse', 'normalMap', 'roughness', 'metalness', 'opacity', 'uDetail']
];

function matrix(x, size=16) {
  const elements = new Float32Array(size);
  for (let j=0; j<size; j+=Math.sqrt(size)+1) elements[j]=1;
  elements[size-2]=x;
  return {elements};
}

function build(linked, count, capture) {
  const sink = {writes:0, sum:0, trace:[]};
  // A program shares its reflected fields across materials. The order is
  // deliberately interleaved, as in linked shaders with multiple samplers.
  const programs = layouts.map((names, id) => ({
    uniforms:names.map((name, index) => ({
      name, texture:textures.includes(name), perFrame:shared.includes(name),
      write:capture ? (value, unit) => {
        // Snapshot before later draws mutate their matrices or cell values.
        sink.trace.at(-1).push([id, index, name, unit, structuredClone(value)]);
      } : (value, unit) => {
        sink.writes++;
        sink.sum += typeof value === 'number' ? value : unit ?? 1;
      }
    }))
  }));
  const passes = [0, 1].map(pass => {
    const u = Object.assign(Object.create(null), {
      projectionMatrix:matrix(pass), viewMatrix:matrix(3+pass), cameraPosition:[0,1,6],
      afGround:[.2,.2,.1], afSky:[.5,.6,.8], afShadowClip:matrix(7), fogDensity:.01,
      'directionalLights[0].direction':[0,1,0], 'directionalLights[0].color':[1,.85,.64],
      directionalShadowMap:{id:101}, afMapMatrix:matrix(4,9), modelMatrix:null,
      modelViewMatrix:null, normalMatrix:null, afReceive:false, diffuse:null
    });
    const variants = Array.from({length:Math.min(12,count)}, (_, i) => {
      const program = programs[pass ? 1+i%2 : 0];
      const m = {opacity:1-i*.012, roughness:.45+i*.02, metalness:i*.04, alphaTest:.1,
        map:{id:10+i}, normalMap:{id:40+i}, color:[1-i*.04,.55,.4]};
      const custom = {uPhase:{value:0}, uDetail:{value:.5}, uNoise:{value:{id:60+i}}};
      const bind = linked ? linkProgramInputs(program.uniforms,custom,m,u) : dynamic(program,custom,m);
      return {bind, custom, m};
    });
    return {u, variants};
  });
  const objects=Array.from({length:count},(_,i)=>({world:matrix(i),view:matrix(i+.1),normal:matrix(i+.2,9)}));
  function frame(t) {
    for (const {u,variants} of passes) {
      const token={};
      u.viewMatrix.elements[12]=t/100;
      u['directionalLights[0].color'][1]=.5+(t%90)/180;
      for (let i=0;i<objects.length;i++) {
        const object=objects[i], {bind,custom,m}=variants[i%variants.length];
        u.modelMatrix=object.world; u.modelViewMatrix=object.view; u.normalMatrix=object.normal;
        u.afReceive=(i%3)!==0; u.diffuse=m.color;
        custom.uPhase.value=(t+i)%128;
        if ((i+t)%32===0) custom.uDetail={value:(t%17)/17};
        m.roughness=.25+(i%10)*.05;
        if (capture) sink.trace.push([]);
        bind(u,token);
      }
    }
  }
  return {frame,sink};
}

function verify(count) {
  const traces=[false,true].map(linked=>{
    const run=build(linked,count,true);
    for(let t=0;t<3;t++) run.frame(t);
    for(const writes of run.sink.trace) writes.sort((a,b)=>a[1]-b[1]);
    return run.sink.trace;
  });
  assert.equal(traces[0].length,6*count);
  // Only independent writes within the same draw may move. The draw and
  // program, slot, copied value, unit and multiplicity must all agree.
  for(let i=0;i<traces[0].length;i++) assert.deepEqual(traces[1][i],traces[0][i], 'draw '+i);
  return {draws:traces[0].length,writes:traces[0].reduce((n,row)=>n+row.length,0)};
}

function median(a) {
  const x=a.slice().sort((l,r)=>l-r), mid=x.length>>1;
  return x.length%2 ? x[mid] : (x[mid-1]+x[mid])/2;
}
function measure(count, frames) {
  const arms=[build(false,count,false),build(true,count,false)], samples=[[],[]];
  const warmup=4, rounds=12;
  for(let round=0;round<warmup+rounds;round++) {
    for(const i of (round%2 ? [1,0] : [0,1])) {
      const run=arms[i], start=performance.now();
      for(let t=0;t<frames;t++) run.frame(round*frames+t);
      const elapsed=performance.now()-start;
      if(round>=warmup) samples[i].push(elapsed*1000/frames);
    }
    assert.equal(arms[0].sink.writes,arms[1].sink.writes);
    assert.equal(arms[0].sink.sum,arms[1].sink.sum);
  }
  const [dynamicUs,linkedUs]=samples.map(median);
  return {warmup,rounds,frames,dynamicUs,linkedUs,dynamicOverLinked:dynamicUs/linkedUs,
    samplesUs:{dynamic:samples[0],linked:samples[1]},checksum:arms[0].sink.sum};
}

const report={node:process.version,platform:process.platform,arch:process.arch,cpu:cpus()[0]?.model,
  mode:values.measure?'measured':'validation',cases:[]};
for(const [count,frames] of [[12,800],[256,60]]) {
  const result={objects:count,drawsPerFrame:count*2,validation:verify(count)};
  if(values.measure) result.timing=measure(count,frames);
  report.cases.push(result);
}
console.log(JSON.stringify(report,null,2));
