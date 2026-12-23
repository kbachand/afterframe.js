import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {checkWorkloadDigest} from './workload-digest.mjs';

const input=process.argv[2]??new URL('./reference/edge-159.json',import.meta.url);
const {manifest,rows}=JSON.parse(readFileSync(input));
const {frames,columns,rows:height}=manifest.options;
const instances=columns*height;
assert.equal(manifest.mode,'timed');
assert.ok(manifest.finished);
assert.equal(rows.length,manifest.rounds*3);
const workload=readFileSync(new URL('./workload.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n').trimEnd()+'\n';
const digest=s=>createHash('sha256').update(s).digest('hex');
checkWorkloadDigest('workload',manifest,digest(workload));
const engines=['afterframe','three','babylon'];
const {batch,warmup,gpuSamples}=manifest.options;
if(batch){
  const source=readFileSync(new URL('./sustained.mjs',import.meta.url),'utf8').replaceAll('\r\n','\n');
  checkWorkloadDigest('sustained',manifest,digest(source));
  assert.ok([4,8,16,32].includes(batch));
  assert.ok(gpuSamples>0&&frames>0&&warmup>0);
}
function stats(values){
  const sorted=values.slice().sort((a,b)=>a-b);
  const quantile=p=>sorted[Math.ceil(sorted.length*p)-1]??null;
  return {n:values.length,median:quantile(.5),p95:quantile(.95),
    mean:values.length?values.reduce((a,b)=>a+b,0)/values.length:null};
}
for(const [i,r] of rows.entries()){
  assert.equal(r.round,1+Math.floor(i/3));
  assert.equal(r.slot,1+i%3);
  const slot=batch&&(r.round-1)%6>=3 ? 3-r.slot : r.slot-1;
  assert.equal(r.name,engines[(r.round-1+slot)%3]);
  if(batch){
    assert.equal(r.gpu.supported,true);
    assert.equal(r.gpu.disjoint,0);
    assert.equal(r.gpu.dropped,0);
    assert.equal(r.gpu.values.length,gpuSamples);
    assert.ok(r.gpu.values.every(v=>v>0));
    assert.equal(r.final.pose,frames+(2*warmup+gpuSamples)*batch);
    assert.equal(r.final.hash,rows[0].final.hash);
    assert.equal(r.final.uploadedBytes,instances*64);
    assert.equal(r.isolation,true);
    assert.equal(r.context.antialias||r.context.stencil||r.context.alpha,false);
  }
  assert.equal(r.renderer,rows[0].renderer);
  assert.equal(r.validation.length,2);
  assert.notEqual(r.validation[0].hash,r.validation[1].hash);
  for(const [pose,v] of r.validation.entries()){
    assert.equal(v.draws,1);
    assert.equal(v.triangles,instances*12);
    assert.equal(v.uploadedBytes,instances*64);
    assert.equal(v.hash,rows[0].validation[pose].hash);
    assert.deepEqual(v.raster,rows[0].validation[pose].raster);
    assert.ok(v.meanChannelDelta<=.2&&v.differentFraction<=.005);
  }
  const data={submit:r.submit,cpu:r.cpu,pacing:r.intervals,gpu:r.gpu.values};
  for(const [name,values] of Object.entries(data)){
    if(name!=='gpu')assert.equal(values.length,frames);
    assert.ok(values.every(v=>Number.isFinite(v)&&v>=0));
    assert.deepEqual(r.summary[name],stats(values),r.name+' '+name+' statistics do not match raw data');
  }
  assert.equal(r.summary.fps,1000/r.summary.pacing.mean);
}
const median=a=>{const s=a.filter(Number.isFinite).sort((a,b)=>a-b);if(!s.length)return null;return (s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2};
const round=n=>n==null?null:+n.toFixed(4);
const summarize=a=>{a=a.filter(Number.isFinite);return a.length?{min:round(Math.min(...a)),median:round(median(a)),max:round(Math.max(...a))}:null;};
const summary={};
for(const name of ['afterframe','three','babylon']){
  const runs=rows.filter(r=>r.name===name);
  const get=(k,s)=>summarize(runs.map(r=>r.summary[k][s]));
  summary[name]={
    submitMedianMs:get('submit','median'),submitMeanMs:get('submit','mean'),submitP95Ms:get('submit','p95'),
    poseAndSubmitMedianMs:get('cpu','median'),frameIntervalMedianMs:get('pacing','median'),
    frameIntervalP95Ms:get('pacing','p95'),fps:summarize(runs.map(r=>r.summary.fps)),
    gpuMs:get('gpu','median'),gpuCount:runs.reduce((n,r)=>n+r.gpu.values.length,0),
    missed20Ms:runs.map(r=>r.intervals.filter(x=>x>20).length)
  };
}
console.log(JSON.stringify({source:basename(input.pathname??input),manifest,renderer:rows[0].renderer,validation:rows[0].validation,summary},null,2));
