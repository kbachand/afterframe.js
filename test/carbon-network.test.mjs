import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileVectorGraph, createCarbonNetwork, createNodeFiber, sampleCarbonNetwork} from '../src/engine/index.js';

function fixture(link) {
  const host = new EventTarget(), changes = [];
  let time = 10000, send, disconnected = 0, observed = 0;
  Object.assign(host, {
    navigator:{connection:link, onLine:true}, location:{origin:'https://scene.test'},
    performance:{now:()=>time},
    PerformanceObserver:class {
      constructor(fn) { send = (...entries) => fn({getEntries:()=>entries}); }
      observe(config) { observed++; assert.deepEqual(config,{type:'resource',buffered:true}); }
      disconnect() { disconnected++; }
    }
  });
  const net=createCarbonNetwork({host,onChange:next=>changes.push(next.mode)});
  function sample(overrides={}) {
    time += 1000;
    send({name:'https://scene.test/a',transferSize:66000,encodedBodySize:65536,
      responseStart:time-800,responseEnd:time,...overrides});
  }
  return {net,host,sample,changes,advance:dt=>{time+=dt;},disconnects:()=>disconnected,observers:()=>observed};
}

test('network hints distinguish link speed, data saving and transport',()=>{
  const link=Object.assign(new EventTarget(),{type:'cellular',downlink:12,effectiveType:'4g'});
  const {net,host,changes}=fixture(link);
  assert.equal(net.read().parallel,1);
  for(const patch of [{type:'wifi'},{effectiveType:'3g'},{effectiveType:'4g',rtt:500},
    {rtt:20,downlink:2},{downlink:9,saveData:true},{saveData:false}]){
    Object.assign(link,patch);
    link.dispatchEvent(new Event('change'));
  }
  host.navigator.onLine=false;
  host.dispatchEvent(new Event('offline'));
  assert.deepEqual(changes,['fast','defer','limited','defer','fast','defer']);
  net.dispose();
});

test('passive same-origin throughput expires and never uses cached or intercepted responses',()=>{
  const {net,sample,advance,changes,disconnects}=fixture();
  assert.equal(net.read().mode,'normal');
  for(const patch of [{transferSize:0},{workerStart:1},{name:'https://scene.test.evil/a'},
    {encodedBodySize:4096},{responseStart:0}])sample(patch);
  assert.deepEqual(changes,[]);
  sample();
  assert.equal(net.read().parallel,0);
  sample({encodedBodySize:2000000});
  assert.equal(net.read().mode,'fast');
  advance(31000);
  assert.equal(net.read().mode,'normal');
  net.dispose();net.dispose();sample();
  assert.equal(disconnects(),1);
  assert.deepEqual(changes,['defer','fast']);
});

test('handoff ignores pending transfers from the previous network and releases listeners',()=>{
  const link=Object.assign(new EventTarget(),{downlink:9});
  const {net,sample,changes}=fixture(link);
  sample();
  link.dispatchEvent(new Event('change'));
  sample({responseStart:9500});
  assert.equal(net.read().mode,'fast');
  net.dispose();
  link.saveData=true;
  link.dispatchEvent(new Event('change'));
  assert.deepEqual(changes,['defer','fast']);
  assert.equal(createCarbonNetwork({host:{}}).read().mode,'normal');
  assert.equal(createCarbonNetwork({host:{navigator:{get connection(){throw Error();}}}}).read().mode,'normal');
});

test('one passive observer supplies independent queue buffers, one-shot reads and a node fiber',()=>{
  const {net,host,sample,changes,observers,disconnects}=fixture();
  const lanes=net.sample(), updates=[];
  const next=createCarbonNetwork({host,onChange:(policy,values)=>updates.push([policy.parallel,values])});
  assert.equal(observers(),1);
  assert.ok(lanes instanceof Float32Array);
  assert.deepEqual([...lanes],[4,0,0,0]);
  assert.notEqual(lanes,next.sample());
  const cell={value:new Float32Array(4)};
  const graph=compileVectorGraph(next.signals,{link:{op:'vec',args:['parallel','mbps','rttMs','measured']}});
  const fiber=createNodeFiber(graph,{link:{cell}});
  sample();
  assert.equal(net.sample(),lanes);
  assert.deepEqual([...lanes],[0,Math.fround(65536*.008/800),0,1]);
  assert.deepEqual(updates,[[0,next.sample()]]);
  assert.equal(updates[0][1],next.sample());
  assert.deepEqual(sampleCarbonNetwork(host),lanes);
  assert.deepEqual(createCarbonNetwork({host}).sample(),lanes);
  lanes[0]=8;
  fiber.sample(0);
  assert.deepEqual(cell.value,next.sample());
  assert.equal(cell.value[0],0);
  net.dispose();
  assert.equal(disconnects(),0);
  sample({encodedBodySize:2000000});
  assert.deepEqual(changes,['defer']);
  assert.deepEqual(updates.map(entry=>entry[0]),[0,8]);
  fiber.sample(0);
  assert.equal(cell.value[0],8);
  next.dispose();
  assert.equal(disconnects(),1);
  assert.deepEqual([...sampleCarbonNetwork(host)],[4,0,0,0]);
});

test('a deferred queue wakes when passive evidence expires and no further downloads complete',()=>{
  const link=Object.assign(new EventTarget(),{downlink:10,rtt:40});
  const {net,host,sample,advance,changes}=fixture(link);
  const timers=new Map();
  let id=0;
  host.setTimeout=(fn,delay)=>{timers.set(++id,{fn,delay});return id;};
  host.clearTimeout=key=>timers.delete(key);
  function fire(delay) {
    assert.equal(timers.size,1);
    const timer=timers.get(id);
    assert.equal(timer.delay,delay);
    timers.delete(id);
    timer.fn();
  }
  sample();
  sample();
  assert.deepEqual(changes,['defer']);
  assert.equal(id,1);
  advance(29000);
  fire(30000);
  assert.deepEqual(changes,['defer']);
  advance(1000);
  fire(1000);
  assert.deepEqual(changes,['defer','fast']);
  assert.deepEqual([...net.sample()],[8,10,40,0]);
  assert.equal(timers.size,0);
  sample();
  link.saveData=true;
  link.dispatchEvent(new Event('change'));
  assert.equal(timers.size,0);
  assert.deepEqual([...net.sample()],[0,10,40,0]);
  sample();
  net.dispose();
  assert.equal(timers.size,0);
});

test('one-shot hints need no observer or listeners, malformed readings stay finite',()=>{
  const host={navigator:{connection:{downlink:Infinity,rtt:NaN}},
    addEventListener:()=>assert.fail('unexpected listener')};
  assert.deepEqual([...sampleCarbonNetwork(host)],[4,0,0,0]);
  Object.assign(host.navigator.connection,{downlink:12,rtt:220});
  assert.deepEqual([...sampleCarbonNetwork(host)],[1,12,220,0]);
  host.navigator.onLine=false;
  assert.deepEqual([...sampleCarbonNetwork(host)],[0,12,220,0]);
});
