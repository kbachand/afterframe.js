import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const input = process.argv[2] ?? new URL('./edge-159.json', import.meta.url);
const {rows, rounds, current, previous} = JSON.parse(readFileSync(input, 'utf8'));
assert.ok(Number.isInteger(rounds) && rounds >= 2 && rounds % 2 === 0);
assert.equal(rows.length, rounds * 2);
assert.notEqual(current, previous);
assert.equal(new Set(rows[0].snapshot).size, 3);
const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[(values.length >> 1) - 1] + sorted[values.length >> 1]) / 2;
};
for (const [i,row] of rows.entries()) {
  assert.equal(row.round, 1 + Math.floor(i / 2));
  assert.equal(row.name, ['previous','current','current','previous'][i % 4]);
  assert.equal(row.device, rows[0].device);
  assert.equal(row.calls, 145);
  assert.equal(row.triangles, 63362);
  assert.deepEqual(row.snapshot, rows[0].snapshot);
  assert.equal(row.gpu.length, 60);
  assert.equal(row.cpu.length, 120);
  assert.ok([...row.cpu, ...row.gpu].every(v => Number.isFinite(v) && v > 0));
}
for (const field of ['cpu','gpu']) {
  const times = name => rows.filter(row => row.name === name).map(row => {
    const a = row[field].slice().sort((x, y) => x - y);
    return a[Math.ceil(a.length * .5) - 1];
  });
  const a = times('previous'), b = times('current');
  console.log(field,{previous: median(a),current: median(b),lowerIn: b.filter((x,i) => x<a[i]).length,
    rounds, percentLess: 100 * (1 - median(b) / median(a))});
}
