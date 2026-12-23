import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const {manifest, reference, rows} = JSON.parse(readFileSync(process.argv[2] ?? new URL('result.json', import.meta.url)));
const {options: {layers, copies, frames, queries}} = manifest;
assert.equal(reference.length, 3);
assert.equal(new Set(reference.map(p => p.hash)).size, 3);
assert(reference.every(p => /^[0-9a-f]{64}$/.test(p.hash) && p.covered > 0));
assert.equal(rows.length, 9);
const names = ['grouped', 'ordinary', 'three'];
for (const [i, row] of rows.entries()) {
  assert.equal(row.round, Math.floor(i / 3) + 1);
  assert.equal(row.slot, i % 3 + 1);
  assert.equal(row.name, names[(row.round + row.slot - 2) % 3]);
  assert.equal(row.calls, layers / (row.name === 'grouped' ? 16 : 1));
  assert.equal(row.triangles, layers * copies * 2);
  assert.equal(row.bytes, layers * copies * 64);
  for (const key of ['submit', 'poseAndSubmit', 'frame']) assert.equal(row[key].n, frames);
  assert.equal((row.gpu?.n ?? 0) + row.dropped, queries);
  for (const stat of [row.submit,row.poseAndSubmit,row.frame,row.gpu]) {
    if (stat) assert(Number.isFinite(stat.p95) && stat.p95 >= stat.median && stat.median >= 0);
  }
}
console.log(manifest.edge, manifest.gpu);
for (const name of names) {
  const samples = rows.filter(row => row.name === name);
  const result = {name, calls:samples[0].calls};
  for (const metric of ['submit', 'poseAndSubmit', 'frame', 'gpu']) {
    if (samples.some(s => !s[metric])) {result[metric] = null; continue;}
    const sorted = key => samples.map(s => s[metric][key]).sort((a,b) => a-b);
    const values = sorted('median');
    result[metric] = {median:values[1],p95:sorted('p95')[1],range:[values[0],values[2]]};
  }
  console.log(JSON.stringify(result));
}
