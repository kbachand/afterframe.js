import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileVectorGraph, createFrameFeedback, createNodeFiber, InstancedBufferAttribute} from '../src/engine/index.js';

function feed(bus, length, frame, cpu, gpu) {
  for(let i=0;i<length;i++)bus.record(frame,cpu,gpu);
}
test('live pressure connects to shader and mesh inputs, with independent CPU and GPU channels',()=>{
  const bus=createFrameFeedback(null,{targetMs:20,minScale:.7});
  const graph=compileVectorGraph(bus.signals,{
    weights:{op:'vec',args:['scale','pressure','gpuValid']},
    points:{op:'mix',args:[1,.5,'pressure']}
  });
  const cell={value:new Float32Array(3)}, attr=new InstancedBufferAttribute(new Float32Array(4),1);
  const link=createNodeFiber(graph,{weights:{cell},points:{attribute:attr,index:2}});
  link.sample(0);
  assert.deepEqual([...cell.value],[1,0,0]);
  feed(bus,18,32,22,2);
  assert.equal(bus.reason,'cpu');
  link.sample(0);
  assert.deepEqual([...cell.value],[1,Math.fround(1/3),1]);
  assert.equal(attr.array[2],Math.fround(5/6));
  feed(bus,50,32,4,28);
  link.sample(0);
  assert.equal(bus.reason,'gpu');
  assert.equal(bus.scale,.9);
  assert.equal(cell.value[0],Math.fround(.9));
  const version=attr.version;
  link.sample(50);
  assert.equal(attr.version,version);
  link.dispose();
  bus.dispose();
});
test('sustained overload, cooldown and gradual recovery obey the floor',()=>{
  const bus=createFrameFeedback(null,{targetMs:20,minScale:.83});
  feed(bus,30,20,1,4);
  bus.record(110,10,105);
  feed(bus,30,20,1,4);
  assert.equal(bus.level,0);
  feed(bus,220,40,4,27);
  assert.equal(bus.level,3);
  assert.equal(bus.scale,.83);
  feed(bus,100,17,5,4);
  assert.equal(bus.level,3);
  feed(bus,600,17,5,4);
  assert.equal(bus.scale,1);
  feed(bus,60,33,4,5);
  assert.equal(bus.level,0,'two idle processors on a capped display');
  feed(bus,100,33,4,null);
  assert.equal(bus.reason,'cadence');
  assert.ok(bus.scale<1);
  bus.reset();
  assert.equal(bus.scale,1);
  assert.equal(bus.signals.sample(0).gpuValid,0);
  bus.dispose();
  assert.equal(bus.record(50,40),false);
  assert.throws(()=>bus.signals.sample(0),/disposed/);
});
test('missing timers, isolated pauses and stale observations cannot act as GPU evidence',()=>{
  let time=0;
  const bus=createFrameFeedback({getExtension(){throw Error('not allowed');}},{targetMs:20,clock:()=>time});
  for(let i=0;i<100;i++){
    assert.equal(bus.begin(i*18),true);
    assert.equal(bus.begin(i*18),false);
    time+=2;
    assert.equal(bus.end(),true);
    assert.equal(bus.end(),false);
  }
  assert.equal(bus.signals.sample(0).cpuMs,2);
  assert.equal(bus.signals.sample(0).gpuValid,0);
  bus.reset();
  for(let i=0;i<10;i++){feed(bus,12,40,22,22);bus.record(300,299,299);}
  assert.equal(bus.level,0);
  for(const opts of [{targetMs:0},{minScale:NaN},{minScale:1.2},{sampleEvery:0},{sampleEvery:1.5},{clock:1}]){
    assert.throws(()=>createFrameFeedback(null,opts),RangeError);
  }
});
function driver(){
  let active=null;
  return {
    ext:{TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2},CURRENT_QUERY:3,QUERY_RESULT_AVAILABLE:4,QUERY_RESULT:5,
    reads:0,opened:0,closed:0,deleted:0,available:true,
    getExtension(){return this.ext;}, isContextLost(){return !!this.lost;},
    getQuery(){return this.external||active;},createQuery(){return {};},
    beginQuery(_,q){assert.equal(active,null);active=q;this.opened++;},
    endQuery(){assert.ok(active);active=null;this.closed++;},
    deleteQuery(){this.deleted++;},
    getParameter(){return this.disjoint;},
    getQueryParameter(_,what){
      if(what===this.QUERY_RESULT_AVAILABLE)return this.available;
      assert.ok(this.available&&!this.disjoint);
      this.reads++;return 28e6;
    }
  };
}
test('delayed GPU reads share one query, respect other profilers and recover from disjoint intervals',()=>{
  const gl=driver(),bus=createFrameFeedback(gl,{sampleEvery:4,targetMs:20,clock:()=>1});
  let t=0;
  const draw=n=>{for(let i=0;i<n;i++){bus.begin(t+=34);bus.end();}};
  gl.external={};
  draw(8);
  assert.equal(gl.opened,0);
  gl.external=null;gl.available=false;
  draw(8);
  assert.equal(gl.reads,0);
  assert.equal(gl.opened,1);
  gl.available=true;gl.disjoint=true;
  draw(16);
  assert.equal(gl.reads,0);
  assert.ok(gl.deleted>0);
  gl.disjoint=false;
  draw(90);
  assert.equal(bus.signals.sample(0).gpuMs,28);
  assert.equal(bus.reason,'gpu');
  assert.ok(gl.reads>3);
  assert.equal(gl.opened,gl.closed);
  bus.reset();
  bus.begin(t+=34);
  bus.dispose();
  assert.equal(gl.opened,gl.closed);
  assert.equal(bus.begin(t),false);
});
test('lost contexts discard queries and a restored context can sample again',()=>{
  const gl=driver(),bus=createFrameFeedback(gl,{sampleEvery:1,clock:()=>0});
  bus.begin(0);
  gl.lost=true;
  bus.end();
  assert.equal(gl.deleted,0);
  assert.equal(gl.closed,0);
  bus.reset();
  gl.lost=false;
  const restored=driver();
  Object.assign(gl,restored);
  for(let i=1;i<=9;i++){bus.begin(i*20);bus.end();}
  assert.ok(gl.reads>0);
  bus.dispose();
});

test('feedback snapshots write exactly the published channels in track order',()=>{
  for(const options of [{},{maxScale:1},{maxScale:1.25}]){
    const bus=createFrameFeedback(null,options),out={};
    assert.equal(bus.signals.sample(0,out),out);
    assert.deepEqual(Object.keys(out),bus.signals.trackNames);
    feed(bus,75,17,4,5);
    assert.deepEqual(bus.signals.sample(0,out),bus.signals.sample(0));
    assert.deepEqual(Object.keys(out),bus.signals.trackNames);
    bus.dispose();
  }
});
