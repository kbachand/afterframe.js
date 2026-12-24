import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCarbonFiber,createFrameFeedback,InstancedBufferAttribute} from '../src/engine/index.js';

function windows(fiber,n,cpu=3,gpu=5,interval=20){
  const monitor=fiber.monitor;
  for(let k=0;k<n;k++){
    const old=monitor.revision;
    for(let i=0;i<300&&old===monitor.revision;i++)monitor.record(interval,cpu,gpu);
    assert.equal(monitor.revision,old+1);
    fiber.sync();
  }
}

test('one revision steers a shader cell and a sparse instance attribute from LITE through HIGH',()=>{
  const cell={value:new Float32Array(2)}, attr=new InstancedBufferAttribute(new Float32Array(4),1);
  const link=createCarbonFiber(null,{targetMs:20,maxScale:1.4,
    nodes:{pass:{op:'vec',args:['scale','tier']},weight:{op:'multiply',args:['tier',.5]}},
    bindings:{pass:{cell},weight:{attribute:attr,index:2}}});
  assert(link.sync());
  assert.deepEqual([...cell.value],[1,0]);
  windows(link,2);
  assert.deepEqual([...cell.value],[1,0]);
  windows(link,1);
  assert.deepEqual([...cell.value],[Math.fround(1.2),1]);
  assert.equal(attr.array[2],.5);
  windows(link,3);
  assert.deepEqual([...cell.value],[Math.fround(1.4),2]);
  assert.deepEqual([...attr.array],[0,0,1,0]);
  assert.deepEqual([...link.values],[Math.fround(1.4),0,Math.fround(1-.25*(1.4/1.2)**2),2]);
  const version=attr.version;
  assert.equal(link.sync(),false);
  assert.equal(version,attr.version);
  attr.array[2]=0;
  link.sync(true);
  assert.equal(attr.array[2],1);
  link.reset();
  assert.deepEqual([...link.values],[1,0,0,0]);
  assert.equal(attr.array[2],0);
  link.dispose();link.dispose();
  assert.equal(link.begin(0),false);
  assert.equal(link.sync(),false);
});

test('sustained overload surrenders optional work first and delays a retry',()=>{
  const q=createCarbonFiber(null,{targetMs:20,maxScale:1.3});
  windows(q,6);
  windows(q,1,3,18);
  assert.equal(q.monitor.tier,1);
  assert.equal(q.monitor.reason,'gpu');
  assert.equal(q.monitor.level,0);
  windows(q,1,3,28,36);
  assert.equal(q.monitor.tier,0);
  assert.equal(q.monitor.scale,1);
  windows(q,10);
  assert.equal(q.monitor.tier,0);
  windows(q,1);
  assert.equal(q.monitor.tier,1);
  windows(q,6,2,35,40);
  assert.equal(q.monitor.scale,.8);
  assert.equal(q.monitor.level,3);
  assert.equal(q.monitor.tier,0);
  q.dispose();
});

test('project next-step area, reject incomplete data and cap promotions after pauses',()=>{
  for (const [cpu,gpu,interval] of [[3,10,20],[15,2,20],[2,2,33],[2,null,33]]){
    const link=createCarbonFiber(null,{targetMs:20,maxScale:1.5});
    windows(link,8,cpu,gpu,interval);
    assert.equal(link.monitor.tier,0);
    link.dispose();
  }
  const link=createCarbonFiber(null,{targetMs:20});
  windows(link,2);
  link.monitor.record(400,1,2);
  windows(link,2);
  assert.equal(link.monitor.tier,0);
  for(let i=0;i<10;i++){
    link.monitor.record(55,3,4);
    windows(link,1);
  }
  assert.equal(link.monitor.tier,0);
  windows(link,10,2,null);
  assert.equal(link.monitor.tier,0,'a missing timer following a live timer is not headroom');
  link.reset();
  windows(link,5,2,null);
  assert.equal(link.monitor.tier,0);
  windows(link,1,2,null);
  assert.equal(link.monitor.tier,1);
  link.dispose();
});

test('fixed ceilings preserve the original policy and tolerate a disconnected destination',()=>{
  const old=createFrameFeedback(null);
  assert.equal(old.signals.trackNames.includes('tier'),false);
  const link=createCarbonFiber(null,{maxScale:1,targetMs:20});
  windows(link,20);
  assert.equal(link.monitor.scale,1);
  assert.equal(link.monitor.tier,0);
  for(const maxScale of [.9,2.01,NaN,Infinity,null])assert.throws(()=>createCarbonFiber(null,{maxScale}),RangeError);
  assert.throws(()=>createCarbonFiber(null,{nodes:{carbon:1}}),/reserved/);
  const accessors={get source(){throw Error('should not invoke');}};
  assert.throws(()=>createCarbonFiber(null,{nodes:accessors}),/data property/);
  assert.throws(()=>createCarbonFiber(null,{bindings:accessors}),/data property/);
  assert.throws(()=>createCarbonFiber(null,{nodes:[]}),/plain Carbon Fiber record/);
  const cell={value:new Float32Array(2)};
  const bad=createCarbonFiber(null,{nodes:{a:{op:'vec',args:['scale','tier']}},bindings:{a:{cell}}});
  cell.value=new Float32Array(3);
  assert.throws(()=>bad.begin(0),/storage changed/);
  assert(bad.monitor.begin(20),'the failed binding closed its timing scope');
  bad.monitor.end();bad.dispose();old.dispose();link.dispose();
});

test('a bare Carbon vector matches its compiled equivalent across promotions, overload and reset',()=>{
  const options={targetMs:20,maxScale:1.45,minScale:.63};
  const bare=createCarbonFiber(null,options);
  const linked=createCarbonFiber(null,{...options,nodes:{quality:{op:'multiply',args:['tier',.5]}},
    bindings:{quality:{cell:{value:0}}}});
  for(const [interval,cpu,gpu] of [[20,4,5],[32,23,25],[20,3,null],[20,2,4]]){
    for(let i=0;i<600;i++){
      for(const q of [bare,linked])q.monitor.record(interval,cpu,gpu);
      assert.equal(bare.sync(),linked.sync());
      assert.deepEqual(bare.values,linked.values);
    }
  }
  bare.values.fill(-1);
  assert.equal(bare.sync(),false);
  assert.equal(bare.sync(true),true);
  assert.deepEqual(bare.values,linked.values);
  bare.reset();linked.reset();
  assert.deepEqual(bare.values,linked.values);
  for(let i=0;i<28;i++)bare.monitor.record(20,2,3);
  structuredClone(bare.values,{transfer:[bare.values.buffer]});
  assert.throws(()=>bare.begin(0),/storage changed/);
  assert(bare.monitor.begin(20));
  bare.monitor.end();
  bare.dispose();linked.dispose();
  assert.throws(()=>createCarbonFiber(null,{nodes:{invalid:{op:'add',args:['missing',1]}}}),/Unknown/);
});

test('fine sampling needs live GPU evidence, keeps tier semantics and retreats on loss',()=>{
  const q=createCarbonFiber(null,{targetMs:20,maxScale:2});
  windows(q,6,2,3);
  assert.equal(q.monitor.scale,1.5);
  windows(q,5,2,8); // Next area would exceed 48% of the budget.
  assert.equal(q.monitor.scale,1.5);
  windows(q,3,2,3);
  assert.equal(q.monitor.scale,1.75);
  windows(q,3,2,3);
  assert.equal(q.monitor.scale,2);
  assert.equal(q.monitor.tier,2);
  windows(q,1,2,null);
  assert.equal(q.monitor.scale,1.5);
  windows(q,1,2,38,40);
  assert.equal(q.monitor.scale,1.25);
  q.reset();
  windows(q,30,2,null);
  assert.equal(q.monitor.scale,1.5);
  q.dispose();
});
