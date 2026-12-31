import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const paths=process.argv.slice(2);
if (!paths.length) paths.push(new URL('./result.json',import.meta.url));
const reports=paths.map(path=>JSON.parse(readFileSync(path)));
const {manifest,images}=reports[0];
const {width,height,rounds:perRun,frames,queries}=manifest.options;
const rounds=perRun*reports.length;
const modes=['retained','moving','instanced'];
assert.ok(frames>0 && Number.isInteger(perRun) && perRun>=2 && !(perRun%2));
const {date,...environment}=manifest;
assert.ok(date && environment.inputsSHA256,'Expected a dated, versioned benchmark');
const dates=new Set();
const rows=reports.flatMap((report,index)=>{
  const {date:stamp,...settings}=report.manifest;
  assert.ok(stamp && !dates.has(stamp),'Use separate benchmark runs');
  dates.add(stamp);
  assert.deepEqual(settings,environment,'Different benchmark inputs or environment');
  assert.deepEqual(report.images,images,'Different image or workload validation');
  assert.equal(report.rows.length,perRun*modes.length*2);
  return report.rows.map(row=>({...row,round:row.round+index*perRun}));
});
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

if (reports.length>1) {
  console.log('\nGPU medians by matched round. Negative gaps favor Afterframe.\n');
  console.log('| Workload | Wins / ties / losses | Median gap (ms) | Afterframe first | Three.js first | Faster every round |');
  console.log('| --- | ---: | ---: | ---: | ---: | --- |');
  for (const mode of modes) {
    const group=rows.filter(row=>row.mode===mode);
    const deltas=[];
    for (let i=0;i<group.length;i+=2) {
      const [a,b]=group[i].name==='afterframe'?[group[i],group[i+1]]:[group[i+1],group[i]];
      assert.ok([a,b].every(r=>r.supported && r.gpu?.n===queries && r.disjoint===0 && r.dropped===0),
        'Matched comparisons require complete GPU timers');
      deltas.push(a.gpu.median-b.gpu.median);
    }
    const wins=deltas.filter(x=>x<0).length,ties=deltas.filter(x=>x===0).length;
    const byOrder=first=>ms(median(deltas.filter((_,i)=>i%2===first)));
    console.log('| '+[mode,[wins,ties,rounds-wins-ties].join(' / '),ms(median(deltas)),
      byOrder(0),byOrder(1),wins===rounds?'yes':'no'].join(' | ')+' |');
  }
}
