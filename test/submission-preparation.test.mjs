import {test} from 'node:test';
import assert from 'node:assert/strict';
import {waitForSubmission} from '../src/engine/carbon_fiber.js';

function context(...statuses) {
  const calls=[], fence={};
  return {
    calls, lost:false, SYNC_GPU_COMMANDS_COMPLETE:1, ALREADY_SIGNALED:2,
    CONDITION_SATISFIED:3, TIMEOUT_EXPIRED:4, WAIT_FAILED:5,
    isContextLost(){return this.lost;},
    fenceSync(...args){calls.push(['fence',...args]);return fence;},
    flush(){calls.push(['flush']);},
    clientWaitSync(handle,...args){
      calls.push(['poll',handle===fence,...args]);
      return statuses.shift()??this.TIMEOUT_EXPIRED;
    },
    deleteSync(handle){calls.push(['delete',handle===fence]);}
  };
}

test('cold submissions yield to the browser and never block the driver',async()=>{
  const gl=context(4,3);
  const done=waitForSubmission(gl,undefined,performance.now()+1000);
  assert.deepEqual(gl.calls,[['fence',1,0],['flush']]);
  assert.equal(await done,true);
  assert.deepEqual(gl.calls.slice(2),[['poll',true,0,0],['poll',true,0,0],['delete',true]]);
});

test('expired budgets and missing sync support skip work before submission',async()=>{
  const gl=context();
  assert.equal(await waitForSubmission(gl,undefined,performance.now()-1),false);
  gl.clientWaitSync=null;
  assert.equal(await waitForSubmission(gl,undefined,performance.now()+1000),false);
  assert.deepEqual(gl.calls,[]);
});

test('loss, cancellation, wait failure and timeouts all release the fence once',async()=>{
  for(const reason of ['lost','cancelled','failed','exception','timeout']){
    const gl=context(reason==='failed'?5:4),controller=new AbortController();
    if(reason==='exception')gl.clientWaitSync=()=>{throw Error('Unavailable');};
    const done=waitForSubmission(gl,controller.signal,performance.now()+(reason==='timeout'?18:1000));
    if(reason==='lost')gl.lost=true;
    if(reason==='cancelled')controller.abort();
    assert.equal(await done,false,reason);
    assert.deepEqual(gl.calls.filter(([name])=>name==='delete'),[['delete',true]],reason);
    if(reason==='lost'||reason==='cancelled')assert.equal(gl.calls.length,3);
  }
});

test('a fast driver can finish on the first browser task without a fixed timer',async()=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'scheduler');
  let probes=0,priority;
  Object.defineProperty(globalThis,'scheduler',{configurable:true,value:{
    async postTask(run,options){probes++;priority=options.priority;run();}
  }});
  try{
    const gl=context(2);
    assert.equal(await waitForSubmission(gl,undefined,performance.now()+1000),true);
    assert.equal(probes,1);
    assert.equal(priority,'user-visible');
    assert.deepEqual(gl.calls.slice(2),[['poll',true,0,0],['delete',true]]);
  }finally{
    if(descriptor)Object.defineProperty(globalThis,'scheduler',descriptor);
    else delete globalThis.scheduler;
  }
});
