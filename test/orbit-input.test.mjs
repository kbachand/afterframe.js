import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OrbitControls, PerspectiveCamera} from '../src/engine/index.js';

function rig(batched = true) {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 0, 6);
  const element = new EventTarget();
  const count = {reads:0, wakes:0, changes:0};
  element.style = {touchAction:'pan-y'};
  Object.defineProperty(element, 'clientHeight', {get(){count.reads++; return 360;}});
  const controls = new OrbitControls(camera, element, batched ? {onInput:()=>count.wakes++} : undefined);
  controls.addEventListener('change', ()=>count.changes++);
  const send = (type, props) => element.dispatchEvent(Object.assign(new Event(type, {cancelable:true}), props));
  const point = (type, pointerId, clientX, clientY=0) => send(type, {pointerId, clientX, clientY, button:0});
  const wheel = deltaY => send('wheel', {deltaY, deltaMode:0});
  return {camera, controls, element, count, point, wheel};
}

function samePose(a,b) {
  assert.ok(a.camera.position.distanceTo(b.camera.position) < 1e-9);
  assert.ok(1-Math.abs(a.camera.quaternion.dot(b.camera.quaternion)) < 1e-9);
}

test('a burst wakes once and reads layout once, with direct drag and no hidden damping tail', () => {
  const a=rig(), b=rig();
  for (const {controls,point} of [a,b]) {
    controls.enableDamping=true;
    controls.dampingFactor=.05;
    point('pointerdown',1,0);
  }
  for(let i=1;i<=480;i++) a.point('pointermove',1,i/8,i/16);
  b.point('pointermove',1,60,30);
  a.point('pointerup',1,60,30);
  assert.deepEqual(a.count,{reads:1,wakes:1,changes:0});
  assert.ok(a.controls.update());
  b.controls.update();
  samePose(a,b);
  assert.ok(Math.abs(a.controls.getAzimuthalAngle()+Math.PI/3)<1e-10);
  assert.ok(Math.abs(a.controls.getPolarAngle()-Math.PI/3)<1e-10);
  assert.equal(a.controls.update(),false);
  assert.deepEqual(a.count,{reads:1,wakes:1,changes:1});
  a.point('pointerdown',1,60,30);
  a.point('pointermove',1,61,30);
  assert.deepEqual(a.count,{reads:2,wakes:2,changes:1});
  a.controls.dispose(); b.controls.dispose();
});

test('clamped rotation, wheel and pinch reversals match immediate updates even within one draw', () => {
  const a=rig(), b=rig(false);
  for (const {controls,point,wheel} of [a,b]) {
    Object.assign(controls,{minDistance:5,maxDistance:7,minPolarAngle:.3,maxPolarAngle:2.5,
      minAzimuthAngle:-.5,maxAzimuthAngle:.5});
    point('pointerdown',1,0);
    point('pointermove',1,145,-100);
    point('pointermove',1,134,-80);
    assert.equal(wheel(-900),false);
    wheel(100);
  }
  a.controls.update();
  samePose(a,b);
  assert.ok(Math.abs(a.controls.getDistance()-5*Math.exp(.1))<1e-10);
  for(const {point} of [a,b]) {
    point('pointerdown',2,234,-80);
    point('pointermove',2,144,-80);
    point('pointermove',2,146,-80);
    point('pointerup',2,146,-80);
    point('pointermove',1,132,-76);
    point('pointerup',1,132,-76);
  }
  a.controls.update();
  samePose(a,b);
  assert.ok(Math.abs(a.controls.getDistance()-7*10/12)<1e-10);
  assert.deepEqual(a.count,{reads:2,wakes:2,changes:2});
  a.controls.dispose(); b.controls.dispose();
});

test('zero span, pointer cancellation and disposal leave no latent input', () => {
  const {controls,element,point,wheel,count}=rig();
  point('pointerdown',1,10);
  point('pointerdown',2,10);
  point('pointermove',2,14);
  point('pointermove',2,10);
  point('pointercancel',2,10);
  point('lostpointercapture',1,10);
  point('pointermove',1,90);
  assert.deepEqual(count,{reads:0,wakes:0,changes:0});
  wheel(120);
  controls.enabled=false;
  controls.update();
  controls.enabled=true;
  assert.equal(controls.getDistance(),6);
  wheel(-120);
  controls.dispose();
  assert.equal(controls.update(),false);
  assert.equal(wheel(120),true);
  assert.equal(element.style.touchAction,'pan-y');
  assert.equal(controls.getDistance(),6);
  assert.equal(count.wakes,2);
});

test('a pending drag composes with camera motion authored before the next frame', () => {
  const a=rig(), b=rig(false);
  a.point('pointerdown',1,0);
  a.point('pointermove',1,15,25);
  for (const {camera} of [a,b]) camera.position.set(2,1,4);
  b.point('pointerdown',1,0);
  b.point('pointermove',1,15,25);
  a.controls.update();
  samePose(a,b);
  a.controls.dispose(); b.controls.dispose();
});
