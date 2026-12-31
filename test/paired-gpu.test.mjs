import test from 'node:test';
import assert from 'node:assert/strict';
import {timePairs} from '../benchmarks/three-scenes/paired.mjs';
import {summarizePairs} from '../benchmarks/three-scenes/paired-stats.mjs';

const options={rounds:2,queries:4};
function trials() {
  return [1,2].flatMap(round=>['retained','moving','instanced'].map(mode=>{
    const names=round===1?['afterframe','three']:['three','afterframe'];
    return {round,mode,createdFirst:names[0],dropped:{disjoint:0,incomplete:0,invalid:0},
      samples:[1,10,3,20].map((ms,step)=>({
        first:names[step%2],step,afterframe:ms*1e6,three:[2,15,30,21][step]*1e6
      }))};
  }));
}

test('paired GPU reports use the paired differences and retain the full tails',()=>{
  const {moving:r}=summarizePairs(trials(),options);
  assert.equal(r.pairs,8);
  assert.deepEqual(r.afterframe,{median:6.5,p95:20});
  assert.deepEqual(r.three,{median:18,p95:30});
  assert.deepEqual(r.delta,{median:-3,mad:2,p05:-27,p95:-1});
  assert.deepEqual(r.byRound,[{n:4,medianDelta:-3},{n:4,medianDelta:-3}]);
  assert.equal(r.afterframeFaster,8);
  assert.equal(r.consistentDirection,true);
});

test('a faster first draw, tied samples, missing rounds and incomplete pairs stay visible',()=>{
  const rows=trials();
  for (const r of rows) {
    if (r.mode==='moving') for (const p of r.samples) {
      p.afterframe=p.three+(p.first==='afterframe'?-1000:2000);
    }
    if (r.mode==='retained') {
      r.samples=[];
      r.dropped.disjoint=4;
    }
    if (r.mode==='instanced' && r.round===2) {
      r.samples[0].afterframe=r.samples[0].three;
      r.samples.pop();
      r.dropped.incomplete++;
    }
  }
  const {moving,retained,instanced}=summarizePairs(rows,options);
  assert.deepEqual(moving.byFirstDraw.afterframe,{n:4,medianDelta:-.001});
  assert.deepEqual(moving.byFirstDraw.three,{n:4,medianDelta:.002});
  assert.equal(moving.consistentDirection,false);
  assert.equal(moving.threeFaster,4);
  assert.equal(retained.missingRounds,2);
  assert.equal(retained.delta.median,null);
  assert.equal(retained.consistentDirection,false);
  assert.equal(retained.dropped.disjoint,8);
  assert.equal(instanced.ties,1);
  assert.equal(instanced.dropped.incomplete,1);
  assert.equal(instanced.pairs,7);
});

test('paired GPU reports reject missing or duplicate frames, first-arm skew and bad times',()=>{
  for (const edit of [
    r=>r.samples.pop(),r=>r.samples[2].step=0,r=>r.createdFirst='three',
    r=>r.samples[1].first='afterframe',r=>r.samples[2].three=NaN,r=>r.samples[2].afterframe=0
  ]) {
    const rows=trials();
    edit(rows[0]);
    assert.throws(()=>summarizePairs(rows,options),assert.AssertionError);
  }
});

test('the GPU queue discards both arms on one-sided failures and deletes every query',async()=>{
  const deleted=[],draws=[],warm=[];
  let frame=-1;
  const arms=['three','afterframe'].map((name,i)=>{
    const ext={GPU_DISJOINT_EXT:3,TIME_ELAPSED_EXT:4};
    let step=-1,active=null;
    const gl={
      QUERY_RESULT_AVAILABLE:1,QUERY_RESULT:2,
      createQuery:()=>({step}),
      beginQuery(target,q){assert.equal(target,4);active=q;},
      endQuery(){active=null;},
      readPixels(x,y,w,h){assert.equal(active,null);assert.deepEqual([x,y,w,h],[0,0,1,1]);},
      getParameter(target){assert.equal(target,3);return frame===2 && i===1;},
      getQueryParameter(q,param) {
        if (param===1) return frame>q.step && !(i===0 && q.step===5);
        assert.equal(param,2);
        return q.step===3 && i===0?0:100+q.step+i;
      },
      deleteQuery(q){deleted.push([name,q.step]);}
    };
    const engine={
      pose(index){step=index;},
      draw(){
        if (!active) {assert.equal(step,frame+6);warm.push(name);return;}
        assert.equal(active.step,frame);draws.push(name);
      }
    };
    return {name,ext,gl,engine};
  });
  const r=await timePairs(arms,6,async()=>{frame++;});
  assert.equal(r.createdFirst,'three');
  assert.deepEqual(draws,Array(3).fill(['three','afterframe','afterframe','three']).flat());
  assert.deepEqual(warm,draws);
  assert.deepEqual(r.samples,[
    {step:0,first:'three',three:100,afterframe:101},
    {step:4,first:'three',three:104,afterframe:105}
  ]);
  assert.deepEqual(r.dropped,{disjoint:2,incomplete:1,invalid:1});
  assert.equal(deleted.length,12);
  assert.equal(new Set(deleted.map(x=>x.join('-'))).size,12);
});

test('sustained timing keeps each pose, alternates every pair and primes only once per frame',async()=>{
  let frame=-1;
  const warm=[],draws=[];
  const arms=['afterframe','three'].map((name,i)=>{
    let pose,active=false;
    const gl={
      QUERY_RESULT_AVAILABLE:1,QUERY_RESULT:2,
      createQuery:()=>({pose,frame}),
      beginQuery(){active=true;},endQuery(){active=false;},
      readPixels(){assert.equal(active,false);},getParameter(){return false;},
      getQueryParameter(q,param){return param===1?frame>q.frame:1+q.pose+i;},
      deleteQuery(){}
    };
    const engine={pose(step){pose=step;},draw(){(active?draws:warm).push([frame,i,pose]);}};
    return {name,gl,engine,ext:{}};
  });
  const result=await timePairs(arms,6,async()=>{frame++;},3);
  assert.deepEqual(warm,[[0,0,6],[0,1,6],[1,1,9],[1,0,9]]);
  assert.equal(result.samples.length,6);
  for(let i=0;i<6;i++){
    const f=Math.floor(i/3);
    assert.deepEqual(draws.slice(i*2,i*2+2),[[f,i%2,i],[f,1-i%2,i]]);
    assert.deepEqual(result.samples[i],{step:i,first:arms[i%2].name,afterframe:i+1,three:i+2});
  }
});
