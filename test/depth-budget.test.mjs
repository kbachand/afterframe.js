import assert from 'node:assert/strict';
import test from 'node:test';
import {createDepthBudget,createFrameFeedback} from '../src/engine/index.js';

function fixture(options) {
  const monitor=createFrameFeedback(null,{targetMs:20});
  const policy=createDepthBudget(monitor,options);
  function window(gpu=10,cpu=1,view=0) {
    const old=monitor.revision;
    for(let i=0;i<28;i++)monitor.record(20,cpu,gpu);
    assert.equal(monitor.revision,old+1);
    return policy.update(view);
  }
  return {policy,monitor,window};
}

test('one monitor feeds multiple reads and excludes the first asynchronous window',()=>{
  const {policy,window}=fixture();
  window(2);
  assert.equal(window(),false);
  for(let i=0;i<80;i++)assert.equal(policy.update(),false);
  assert.equal(window(),true);
  assert.equal(policy.stage,'trial');
  window(14);
  window(8);
  assert.equal(window(8),true);
  assert.equal(policy.stage,'hold');
  for(let i=0;i<25;i++)assert.equal(window(8),true);
  assert.equal(policy.update('new-pose'),false);
});

test('trials work in both directions and reject GPU losses or extra submission cost',()=>{
  const a=fixture({initial:true});
  a.window();a.window();assert.equal(a.window(),false);
  a.window();a.window(8);assert.equal(a.window(8),false);
  assert.equal(a.policy.reset(),true);
  for(const [gpu,cpu] of [[11,1],[9.7,1],[6,2],[15,1]]) {
    const b=fixture();
    b.window();b.window();b.window();b.window();
    b.window(gpu,cpu);
    assert.equal(b.window(gpu,cpu),false);
    assert.equal(b.policy.stage,'hold');
  }
});

test('missing timings, CPU bottlenecks, noise and stale feedback cannot promote passes',()=>{
  const {window,monitor,policy}=fixture();
  for(let i=0;i<12;i++){
    assert.equal(window(null),false);
    assert.equal(window(3,5),false);
    assert.equal(window(.2,.1),false);
  }
  window(7);window(12);window(7);assert.equal(policy.stage,'baseline');
  window(7);assert.equal(policy.enabled,true);
  monitor.reset();assert.equal(policy.update(),false);
  window();window();window();
  assert.equal(window(null),false);
  window();window();window();
  assert.equal(window(8,1,2),false);
  assert.equal(policy.stage,'baseline');
});

test('reject comparisons across scale changes, skipped revisions and invalid settings',()=>{
  let scale=1;
  const m={revision:0,signals:{sample(_,out){Object.assign(out,{gpuValid:1,gpuMs:5,cpuMs:1,cpuLoad:.1,scale});}}};
  const policy=createDepthBudget(m);
  for(let i=0;i<3;i++){m.revision++;policy.update();}
  assert.equal(policy.enabled,true);
  scale=1.25;m.revision++;assert.equal(policy.update(),false);
  for(let i=0;i<3;i++){m.revision++;policy.update();}
  assert.equal(policy.enabled,true);
  m.revision+=2;assert.equal(policy.update(),false);
  for(const options of [{minSaving:0},{minSaving:1},{minGpuMs:-1},{initial:1}])
    assert.throws(()=>createDepthBudget(m,options),TypeError);
  assert.throws(()=>createDepthBudget({}),TypeError);
});
