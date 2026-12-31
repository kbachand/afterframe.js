import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const base=new URL('../benchmarks/three-scenes/',import.meta.url);
const reference=JSON.parse(readFileSync(new URL('result.json',base)));
const script=fileURLToPath(new URL('summary.mjs',base));

function compare(t,...runs) {
  const folder=mkdtempSync(join(tmpdir(),'gpu-comparison-'));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  const paths=runs.map((run,i)=>{
    const path=join(folder,i+'.json');
    writeFileSync(path,JSON.stringify(run));
    return path;
  });
  return spawnSync(process.execPath,[script,...paths],{encoding:'utf8'});
}

test('matched GPU summary keeps launch order, ties and every repetition',t=>{
  const first=structuredClone(reference);
  for(const row of first.rows){
    const time=row.name==='three'?2:row.mode==='moving'?row.round%2?1:3:1;
    Object.assign(row.gpu,{median:time,p95:4});
  }
  const second=structuredClone(first);
  second.manifest.date='2027-01-01T00:00:00Z';
  second.rows[0].gpu.median=2;
  const result=compare(t,first,second);
  assert.equal(result.status,0,result.stderr);
  assert.ok(result.stdout.includes('| retained | 7 / 1 / 0 | -1.0000 | -1.0000 | -1.0000 | no |'));
  assert.ok(result.stdout.includes('| moving | 4 / 0 / 4 | 0.0000 | -1.0000 | 1.0000 | no |'));
  assert.ok(result.stdout.includes('| instanced | 8 / 0 / 0 | -1.0000 | -1.0000 | -1.0000 | yes |'));
});

test('matched GPU summary rejects repeated trials, mismatches and incomplete timers',t=>{
  assert.notEqual(compare(t,reference,reference).status,0);
  for(const edit of [
    r=>r.manifest.inputsSHA256='changed',
    r=>r.manifest.browser='different',
    r=>r.images.retained[0].hash='0'.repeat(64),
    r=>{r.rows[0].dropped++;r.rows[0].gpu.n--;},
    r=>r.rows[0].disjoint++
  ]){
    const other=structuredClone(reference);
    other.manifest.date='2027-01-01T00:00:00Z';
    edit(other);
    assert.notEqual(compare(t,reference,other).status,0);
  }
});
