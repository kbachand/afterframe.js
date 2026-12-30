import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DepthTexture,LensPass,OutputPass,OrthographicCamera,PerspectiveCamera} from '../src/engine/index.js';

test('perspective focus is signed, centered on the selected distance and bounded',()=>{
  const depth=new DepthTexture(512,512),lens=new LensPass(depth);
  assert.ok(lens instanceof OutputPass);
  const camera=new PerspectiveCamera(32,1,.1,2000);
  const u=lens.focus(camera,6,{taps:200,radius:90}).material.uniforms;
  assert.equal(u.lensDepth.value,depth);
  assert.equal(u.taps.value,32);
  assert.equal(u.limitPx.value,24);
  for(const z of [.1,2,6,10,2000]){
    const hardwareDepth=(1/camera.near-1/z)/(1/camera.near-1/camera.far);
    const signed=u.scaleZ.value*hardwareDepth+u.biasZ.value;
    assert.ok(Math.abs(signed-(1-6/z))<1e-10);
  }
  lens.focus(camera,4,{aperture:0,taps:0,foreground:-10});
  assert.equal(u.aperture.value,0);
  assert.equal(u.foreground.value,0);
  assert.equal(u.taps.value,4);
  lens.dispose();
});

test('reject missing depth or unsupported projections before rendering',()=>{
  assert.throws(()=>new LensPass(null),TypeError);
  const pass=new LensPass(new DepthTexture(5,5));
  assert.throws(()=>pass.focus(new OrthographicCamera(),5),RangeError);
  assert.throws(()=>pass.focus(new PerspectiveCamera(),NaN),RangeError);
  pass.dispose();
});
