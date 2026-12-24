import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCarbonGate} from '../src/engine/index.js';

function context(...queue) {
  const gl = {
    made:0, polled:0, deleted:0, lost:false,
    SYNC_GPU_COMMANDS_COMPLETE:1, ALREADY_SIGNALED:2, CONDITION_SATISFIED:3,
    TIMEOUT_EXPIRED:4, WAIT_FAILED:5,
    isContextLost(){return this.lost;},
    fenceSync(type, flags){
      assert.equal(type,1); assert.equal(flags,0);
      assert.equal(this.made,this.deleted);
      return ++this.made;
    },
    clientWaitSync(fence, flags, timeout){
      this.polled++;
      assert.deepEqual([fence,flags,timeout],[this.made,0,0]);
      return queue.shift() ?? 2;
    },
    deleteSync(fence){assert.equal(fence,++this.deleted);}
  };
  return gl;
}

test('busy animation keeps one fence, retries without blocking and resumes the latest frame',()=>{
  const gl=context(4,4,3), gate=createCarbonGate(gl);
  assert.ok(gate.ready(0));
  gate.submitted(0);
  assert.equal(gate.ready(16),false);
  assert.ok(gate.busy);
  gate.submitted(16);
  assert.equal(gate.ready(32),false);
  assert.equal(gl.made,1);
  assert.ok(gate.ready(48));
  assert.equal(gate.busy,false);
  assert.equal(gl.polled,3);
  assert.equal(gl.deleted,1);
  gate.submitted(48); gate.reset();
  assert.equal(gl.deleted,2);
  gate.submitted(64); gate.dispose(); gate.dispose();
  gate.submitted(80);
  assert.equal(gl.deleted,3);
  assert.equal(gl.made,3);
});

test('a first animation timestamp just before submission still probes the GPU',()=>{
  const gl=context(4,3), gate=createCarbonGate(gl);
  gate.submitted(12);
  assert.equal(gate.ready(8),false);
  assert.equal(gate.ready(24),true);
  assert.equal(gl.deleted,1);
  gate.dispose();
});

test('fast frames back off to periodic probes and pressure re-arms immediately',()=>{
  const gl=context(), gate=createCarbonGate(gl,{probeEvery:4});
  for(let i=0;i<=4;i++){assert.ok(gate.ready(i*16));gate.submitted(i*16);}
  assert.equal(gl.made,3);
  gate.submitted(80,true);
  assert.equal(gl.made,4);
  gate.dispose();
});

test('a slow startup frees the marker and retries after a cooldown',()=>{
  const gl=context(4,4), gate=createCarbonGate(gl,{maxWaitMs:80});
  gate.submitted(0);
  assert.ok(gate.ready(80));
  gate.submitted(100,true);
  assert.equal(gl.made,1);
  assert.equal(gl.deleted,1);
  gate.submitted(160);
  assert.equal(gl.made,2);
  assert.equal(gate.ready(175),false);
  gate.dispose();
});

test('failed and unsupported probes leave drawing available until reset',()=>{
  for(const reason of ['failed','lost','throws','missing']){
    const gl=context(reason==='failed'?5:4);
    if(reason==='throws')gl.clientWaitSync=()=>{throw Error('driver');};
    if(reason==='missing')gl.fenceSync=null;
    const gate=createCarbonGate(gl,{maxWaitMs:80});
    gate.submitted(0);
    if(reason==='lost')gl.lost=true;
    assert.ok(gate.ready(80));
    gate.submitted(120);
    assert.equal(gl.made,gl.deleted);
    assert.equal(gate.busy,false);
    gate.dispose();
  }
  assert.ok(createCarbonGate(null).ready(1));
  for(const options of [{maxWaitMs:0},{maxWaitMs:Infinity},{probeEvery:0},{probeEvery:1.5}])
    assert.throws(()=>createCarbonGate(null,options),RangeError);
});
