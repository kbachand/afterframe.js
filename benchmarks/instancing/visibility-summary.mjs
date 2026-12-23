import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {checkWorkloadDigest} from './workload-digest.mjs';

export const names=['afterframe-batch','three-cells','babylon-batch','afterframe-compact',
  'three-batch','babylon-cells','afterframe-cells','afterframe-refined'];
export function visibilityDigest(){
  return createHash('sha256').update(readFileSync(new URL('./visibility.mjs',import.meta.url),'utf8')
    .replaceAll('\r\n','\n')).digest('hex');
}

export function checkView(rows,row,manifest) {
  const {validation,gpu,cpu,renderer,name}=row;
  const i=rows.length;
  assert.equal(name,names[(i%names.length+Math.floor(i/names.length))%names.length]);
  assert.equal(row.slot,i%names.length+1);
  assert.equal(row.round,1+Math.floor(i/names.length));
  assert.equal(renderer,rows[0]?.renderer??renderer);
  assert.equal(validation.length,5);
  assert.equal(new Set(validation.map(v=>v.hash)).size,5);
  for(const [j,v] of validation.entries()){
    const ref=rows[0]?.validation[j]??v;
    assert.equal(v.t,[0,21,66,100,138][j]);
    assert.equal(v.hash,ref.hash,'Image mismatch '+name+' at '+v.t);
    assert.equal(v.covered,ref.covered);
    assert.deepEqual(v.raster,ref.raster);
    assert.ok(v.raster.cull&&v.raster.depth&&v.raster.depthWrite&&!v.raster.blend&&!v.raster.samples);
    assert.ok(Number.isInteger(v.calls)&&v.calls>0&&v.calls<=60);
    assert.equal(v.triangles%240,0);
    assert.ok(v.covered>100000);
    assert.ok(v.triangles>=512*240&&v.triangles<=3840*240);
    if(name.endsWith('-batch')) assert.equal(v.triangles,3840*240);
    if(!name.endsWith('-cells')) assert.equal(v.calls,1);
  }
  for(const times of [gpu,cpu]){
    assert.equal(times.length,manifest.options.samples);
    assert.ok(times.every(n=>Number.isFinite(n)&&n>=0));
  }
  assert.ok(gpu.every(n=>n>0));
}

export function summary({manifest,rows}){
  checkWorkloadDigest('visibility',manifest,visibilityDigest());
  assert.equal(manifest.mode,'timed');
  assert.equal(manifest.rate,1);
  const {samples}=manifest.options;
  assert.ok(Number.isInteger(samples)&&samples>0);
  assert.deepEqual(manifest.options,{width:960,height:480,columns:80,rows:48,warmup:10,samples,repeat:4});
  assert.ok(manifest.finished&&manifest.rounds>=1);
  assert.equal(rows.length,names.length*manifest.rounds);
  const seen=[];
  for(const row of rows){checkView(seen,row,manifest);seen.push(row);}
  const median=a=>{const sorted=a.slice().sort((a,b)=>a-b);return (sorted[Math.floor((a.length-1)/2)]+sorted[a.length>>1])/2;};
  const result={};
  for(const name of names){
    const runs=rows.filter(r=>r.name===name);
    const gpu=runs.map(r=>median(r.gpu)),cpu=runs.map(r=>median(r.cpu));
    result[name]={gpu:median(gpu),cpu:median(cpu),calls:runs[0].validation.map(r=>r.calls),
      triangles:runs[0].validation.map(r=>r.triangles),gpuRuns:gpu};
  }
  return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const file=process.argv[2]??new URL('./reference/edge-159-visibility.json',import.meta.url);
  console.log(JSON.stringify(summary(JSON.parse(readFileSync(file))),null,2));
}
