import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCarbonNetwork} from '../src/engine/index.js';

function fixture(link) {
  const host = new EventTarget(), changes = [];
  let time = 10000, send, disconnected = 0;
  Object.assign(host, {
    navigator:{connection:link, onLine:true}, location:{origin:'https://scene.test'},
    performance:{now:()=>time},
    PerformanceObserver:class {
      constructor(fn) { send = (...entries) => fn({getEntries:()=>entries}); }
      observe(config) { assert.deepEqual(config,{type:'resource',buffered:true}); }
      disconnect() { disconnected++; }
    }
  });
  const net=createCarbonNetwork({host,onChange:next=>changes.push(next.mode)});
  function sample(overrides={}) {
    time += 1000;
    send({name:'https://scene.test/a',transferSize:66000,encodedBodySize:65536,
      responseStart:time-800,responseEnd:time,...overrides});
  }
  return {net,host,sample,changes,advance:dt=>{time+=dt;},disconnects:()=>disconnected};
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
