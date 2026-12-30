import assert from 'node:assert/strict';

const names=['afterframe','three'];
const sorted=values=>values.sort((a,b)=>a-b);
const median=a=>a.length?(a[(a.length-1)>>1]+a[a.length>>1])/2:null;
const rank=(a,p)=>a.length?a[Math.ceil(p*a.length)-1]:null;
const ms=n=>n===null?null:n/1e6;
const deltas=pairs=>sorted(pairs.map(p=>p.afterframe-p.three));

// Keep the raw nanoseconds in the trial records. Report milliseconds here.
export function summarizePairs(rows,{queries,rounds}) {
  assert.ok(Number.isInteger(queries) && queries>0 && queries%2===0);
  assert.ok(Number.isInteger(rounds) && rounds>0 && rounds%2===0);
  const modes=['retained','moving','instanced'],result={};
  assert.equal(rows.length,modes.length*rounds);
  for (const mode of modes) {
    const group=rows.filter(row=>row.mode===mode);
    assert.equal(group.length,rounds);
    const dropped={disjoint:0,incomplete:0,invalid:0};
    for (const [index,row] of group.entries()) {
      assert.equal(row.round,index+1);
      assert.equal(row.createdFirst,names[index%2]);
      let total=row.samples.length,last=-1;
      for (const reason in dropped) {
        const n=row.dropped[reason];
        assert.ok(Number.isInteger(n) && n>=0);
        total+=n;
        dropped[reason]+=n;
      }
      assert.equal(total,queries);
      for (const p of row.samples) {
        assert.ok(Number.isInteger(p.step) && p.step>last && p.step<queries);
        assert.equal(p.first,names[(index+p.step)%2]);
        assert.ok(names.every(key=>Number.isFinite(p[key]) && p[key]>0));
        last=p.step;
      }
    }
    const pairs=group.flatMap(row=>row.samples);
    const diff=deltas(pairs),mid=median(diff);
    const times=name=>{
      const values=sorted(pairs.map(p=>p[name]));
      return {median:ms(median(values)),p95:ms(rank(values,.95))};
    };
    const split=items=>({n:items.length,medianDelta:ms(median(deltas(items)))});
    const byFirstDraw=names.map(name=>split(pairs.filter(p=>p.first===name)));
    const byFirstContext=names.map(name=>split(group.filter(r=>r.createdFirst===name).flatMap(r=>r.samples)));
    const byRound=group.map(row=>split(row.samples));
    const agreement=items=>mid!==null && mid!==0 &&
      items.every(s=>s.n>0 && Math.sign(s.medianDelta)===Math.sign(mid));
    result[mode]={
      pairs:pairs.length,dropped,missingRounds:byRound.filter(s=>s.n===0).length,
      afterframe:times('afterframe'),three:times('three'),
      delta:{median:ms(mid),mad:ms(median(sorted(diff.map(d=>Math.abs(d-mid))))),
        p05:ms(rank(diff,.05)),p95:ms(rank(diff,.95))},
      afterframeFaster:diff.filter(d=>d<0).length,ties:diff.filter(d=>d===0).length,
      threeFaster:diff.filter(d=>d>0).length,
      byFirstDraw:{afterframe:byFirstDraw[0],three:byFirstDraw[1]},
      byFirstContext:{afterframe:byFirstContext[0],three:byFirstContext[1]},
      byRound,consistentDirection:agreement([...byFirstDraw,...byFirstContext,...byRound])
    };
  }
  return result;
}
