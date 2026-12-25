import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDetailBudget,createCarbonFiber,EffectComposer} from '../src/engine/index.js';

const full = {maxWidth:8192,maxHeight:8192,pixelBudget:4147200,threads:8,memoryGiB:8,
  maxSamples:4,fragmentPrecision:23,compact:false};
const compact = {...full,threads:2,memoryGiB:2,pixelBudget:1440000,compact:true};

test('Carbon earns two steps, then returns extra pixels before reducing under load',()=>{
  const budget=createDetailBudget(full,{ratioCap:1.4,composite:true});
  const fiber=createCarbonFiber(null,{targetMs:20,maxScale:budget.maxScale});
  const read=()=>budget.sample(fiber.values[0],358,480,3,2);
  const vector=read();
  assert.deepEqual([...vector],[1.4,1.4,1,1.4]);
  function feed(n,dt=20,gpu=3) {
    for(let i=0;i<n;i++)fiber.monitor.record(dt,2,gpu);
    fiber.sync();
    assert.equal(read(),vector);
  }
  feed(84);
  assert.equal(vector[0],1.75);
  feed(84);
  assert.equal(vector[0],1.4*1.5);
  assert.equal(vector[1],vector[0]);
  feed(14,40,38);
  assert.equal(vector[2],1.25);
  feed(28,40,38);
  assert.ok(vector[0]<1.4);
  assert.equal(vector[1],1.4);
  fiber.dispose();
});

test('sizing follows the current display and extent without upsampling large or constrained targets',()=>{
  const plan=createDetailBudget(full,{ratioCap:2});
  assert.deepEqual([...plan.sample(1.5,430,320,1)],[1.5,1.5,1.5,1]);
  assert.deepEqual([...plan.sample(1.5,430,320,3)],[3,3,1.5,2]);
  assert.deepEqual([...plan.sample(1.5,2200,1800,3)],[2,2,1,2]);
  assert.equal(plan.sample(.8,430,320,3)[1],1.6);
  for(const profile of [{...full,maxHeight:2048},{...full,fragmentPrecision:16}])
    assert.equal(createDetailBudget(profile,{ratioCap:1}).maxScale,1);
  assert.equal(createDetailBudget(full,{ratioCap:1,software:true}).maxScale,1);
  assert.equal(createDetailBudget(compact,{ratioCap:1}).maxScale,1.25);
  assert.equal(createDetailBudget({...compact,threads:1},{ratioCap:1}).maxScale,1.12);
});

test('multisample, glow and depth allocations share the upgrade allowance',()=>{
  const plan=createDetailBudget(compact,{ratioCap:1,composite:true});
  const direct=plan.sample(1.25,760,500,3)[0];
  const hdr=plan.sample(1.25,760,500,3,4)[0];
  assert.ok(hdr>1&&hdr<direct);
  assert.ok(Math.floor(760*hdr)*Math.floor(500*hdr)*116<=48*1024*1024);
  assert.equal(plan.sample(1.25,760,500,3,0)[0],direct);
  assert.equal(plan.sample(1.25,760,500,3,4)[0],hdr);
  assert.equal(plan.sample(1.25,760,500,3)[0],direct);
  assert.throws(()=>createDetailBudget(full,{ratioCap:0}), RangeError);
  for(const args of [[0,200,100,1],[1,0,100,2],[1,200,100,NaN],[1,200,100,1,-2]])
    assert.throws(()=>plan.sample(...args), RangeError);
});

test('extra detail stays optional and updating a composer size and scale allocates each pass once',()=>{
  const a=createDetailBudget(full,{ratioCap:1,fineDetail:true});
  const b=createDetailBudget(compact,{ratioCap:1,fineDetail:true});
  assert.equal(a.maxScale,2);
  assert.equal(b.maxScale,1.25);
  assert.equal(a.sample(2,360,342,3)[0],2);
  assert.equal(a.sample(2,360,342,1)[0],2);
  const log=[];
  const target={width:100,height:100,samples:2,texture:{},setSize:(...size)=>log.push(size),clone(){return {...this};}};
  const composer=new EffectComposer({getPixelRatio:()=>2,profile:full,limitPixels:true},target);
  composer.setSize(880,512,1.25);
  assert.equal(composer.pixelRatio,1.25);
  assert.deepEqual(log,[[1100,640],[1100,640]]);
  composer.setSize(400,300);
  assert.deepEqual(log.slice(2),[[500,375],[500,375]]);
});

function measure(fiber, windows, gpu, cpu=2, interval=20) {
  for(let n=0; n<windows; n++){
    const revision=fiber.monitor.revision;
    for(let i=0;i<200 && revision===fiber.monitor.revision;i++){
      fiber.monitor.record(interval,cpu,typeof gpu==='function'?gpu(i):gpu);
    }
    assert.equal(fiber.monitor.revision,revision+1);
    fiber.sync();
  }
}

test('project at the actual attachment ceiling and forget unsupported detail on a larger pass',()=>{
  const budget=createDetailBudget(full,{ratioCap:1,fineDetail:true,composite:true});
  const fiber=createCarbonFiber(null,{targetMs:20,maxScale:budget.maxScale});
  const monitor=fiber.monitor;
  assert.equal(budget.scaleLimit,1);
  const sample=(w,h)=>{
    const ratio=budget.sample(fiber.values[0],w,h,2,4)[0];
    monitor.setScaleLimit(budget.scaleLimit);
    return ratio;
  };
  assert.equal(sample(1600,900),1);
  const cap=budget.scaleLimit;
  assert.ok(cap>1.09&&cap<1.10);
  measure(fiber,3,10);
  assert.equal(monitor.scale,cap);
  assert.equal(monitor.tier,0,'a partial increment cannot promote a separate material');
  assert.ok(Math.abs(sample(1600,900)-cap)<1e-6);
  assert.equal(sample(1920,1080),1);
  measure(fiber,10,3);
  assert.equal(monitor.scale,1);
  assert.equal(monitor.tier,0);
  assert.equal(sample(360,480),1);
  measure(fiber,2,3);
  assert.equal(monitor.scale,1);
  measure(fiber,1,3);
  assert.equal(monitor.scale,1.25);
  for(const bad of [0,.99,2.01,Infinity,NaN,null])assert.throws(()=>monitor.setScaleLimit(bad),RangeError);
  fiber.dispose();
});

test('a bounded surface can earn one stable intermediate step with GPU evidence',()=>{
  for(const [profile,load,middle,fullStep] of [[full,9,1.125,1.25],[compact,10.56,1.0625,1.125]]){
    const budget=createDetailBudget(profile,{ratioCap:1});
    const fiber=createCarbonFiber(null,{targetMs:20,maxScale:budget.maxScale});
    const monitor=fiber.monitor;
    budget.sample(1,390,410,2);
    monitor.setScaleLimit(budget.scaleLimit);
    measure(fiber,1,load);
    measure(fiber,2,2);
    assert.equal(monitor.scale,middle,'the cheapest safe proposal wins across the window streak');
    assert.equal(monitor.tier,0);
    measure(fiber,8,load*middle**2);
    assert.equal(monitor.scale,middle,'no repeated tiny resizes');
    measure(fiber,3,3);
    assert.equal(monitor.scale,fullStep);
    assert.equal(monitor.tier,1);
    measure(fiber,1,18);
    assert.equal(monitor.scale,1);
    assert.equal(monitor.level,0);
    fiber.dispose();
  }
});

test('mixed, bursty and missing GPU readings cannot buy speculative intermediate detail',()=>{
  const fiber=createCarbonFiber(null,{targetMs:20,maxScale:2});
  const monitor=fiber.monitor;
  monitor.setScaleLimit(2);
  measure(fiber,5,null);
  measure(fiber,1,9);
  assert.equal(monitor.scale,1);
  measure(fiber,8,i=>i===1?16:8.8);
  assert.equal(monitor.scale,1,'room in the mean but a peak would miss cadence');
  measure(fiber,6,null);
  assert.equal(monitor.scale,1);
  measure(fiber,3,9);
  assert.equal(monitor.scale,1.125);
  measure(fiber,1,28,3,36);
  assert.equal(monitor.scale,1);
  assert.equal(monitor.level,0);
  measure(fiber,10,3);
  assert.equal(monitor.scale,1,'overload backs off even after an intermediate step');
  fiber.reset();
  measure(fiber,6,3);
  assert.equal(monitor.scale,1.5);
  measure(fiber,3,7.2);
  assert.equal(monitor.scale,1.625);
  measure(fiber,1,null);
  assert.equal(monitor.scale,1.5);
  fiber.dispose();
});
