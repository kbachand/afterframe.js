import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const {manifest,images,rows}=JSON.parse(readFileSync(process.argv[2]??new URL('./result.json',import.meta.url)));
const {width,height,rounds,frames,queries}=manifest.options;
const modes=['retained','moving','instanced'];
assert.ok(frames>0 && rounds>=2 && !(rounds%2));
assert.equal(rows.length,rounds*modes.length*2);
const median=list=>{
  const sorted=[...list].sort((a,b)=>a-b), i=sorted.length>>1;
  return sorted.length%2 ? sorted[i] : (sorted[i-1]+sorted[i])/2;
};
const ms=n=>n.toFixed(4);
console.log('| Workload | Engine | CPU submit | Pose + submit | GPU | GPU median range | Frame interval |');
console.log('| --- | --- | ---: | ---: | ---: | ---: | ---: |');
for (const [index,mode] of modes.entries()) {
  const checks=images[mode];
  assert.deepEqual(checks.map(x=>x.step),[0,37,89]);
  assert.equal(new Set(checks.map(x=>x.hash)).size,3);
  for (const record of checks) {
    assert.equal(record.calls,mode==='instanced'?1:512);
    assert.equal(record.transparent,mode==='retained'?128:0);
    assert.equal(record.triangles,86016);
    assert.equal(record.bytes,mode==='instanced'?32768:0);
    assert.ok(record.covered>=width*height*.3 && record.covered<=width*height);
    assert.match(record.hash,/^[a-f0-9]{64}$/);
  }
  if (mode==='instanced') assert.deepEqual(checks.map(x=>x.hash),images.moving.map(x=>x.hash));
  for (const [arm,name] of ['afterframe','three'].entries()) {
    const group=[];
    for (let i=0;i<rounds;i++) {
      const row=rows[2*(i*modes.length+index)+(i%2 ? 1-arm : arm)];
      assert.equal(row.mode,mode);
      assert.equal(row.name,name);
      assert.equal(row.round,i+1);
      for (const key of ['submit','poseAndSubmit','frame','gpu']) {
        const n=key==='gpu' ? (row.supported ? queries-row.dropped : 0) : frames;
        if (n===0) { assert.equal(row[key],null); continue; }
        assert.equal(row[key].n,n);
        assert.ok(row[key].median>=0 && row[key].median<=row[key].p95 && Number.isFinite(row[key].p95));
      }
      group.push(row);
    }
    const pair=key=>['median','p95'].map(field=>ms(median(group.map(r=>r[key][field])))).join(' / ');
    const gpu=group.every(r=>r.gpu!==null);
    const range=gpu ? [Math.min,Math.max].map(f=>ms(f(...group.map(r=>r.gpu.median)))).join('–') : 'n/a';
    console.log('| '+[mode,name,pair('submit'),pair('poseAndSubmit'),gpu?pair('gpu'):'n/a',range,pair('frame')].join(' | ')+' |');
  }
}
