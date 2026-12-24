import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSurfaceInput} from '../src/engine/index.js';

function surface() {
  const target = new EventTarget();
  let reads = 0, wakes = 0;
  const rect = {left:20, top:10, width:500, height:300};
  target.getBoundingClientRect = () => { reads++; return rect; };
  const input = createSurfaceInput(target, () => { wakes++; });
  function send(type, x, y, pointerType = 'mouse') {
    target.dispatchEvent(Object.assign(new Event(type), {button:0, pointerId:1,
      clientX:x, clientY:y, pointerType, isPrimary:true, detail:0}));
  }
  return {input, send, rect, counts:() => [reads, wakes]};
}

test('surface input projects only the latest sample against the current display bounds', () => {
  const {input, send, rect, counts} = surface();
  send('pointerdown', 20, 30);
  for (let i=1; i<=400; i++) send('pointermove', 20+i, 160);
  assert.deepEqual(counts(), [0,1]);
  rect.width = 800;
  const first = input.read();
  assert.deepEqual(first, {x:.5,y:.5,drag:false,seq:1});
  assert.equal(input.read(), first);
  assert.deepEqual(counts(), [1,1]);
  send('pointermove', 1000, -20);
  send('pointerup', 1000, -20);
  assert.deepEqual(input.read(), {x:1,y:0,drag:true,seq:2});
  assert.deepEqual(first, {x:.5,y:.5,drag:false,seq:1});
  send('click');
  assert.deepEqual(input.read(), {x:.5,y:.5,drag:false,seq:3});
  assert.deepEqual(counts(), [2,3]);
  input.dispose();
  send('click');
  assert.equal(input.read(), undefined);
  assert.deepEqual(counts(), [2,3]);
});

test('touch scroll and cancellation stay silent, a tap wakes once and a hidden surface cannot divide by zero', () => {
  const {input, send, rect, counts} = surface();
  send('pointerdown', 120, 130, 'touch');
  send('pointermove', 123, 171, 'touch');
  send('pointercancel', 123, 171, 'touch');
  assert.deepEqual(counts(), [0,0]);
  send('pointerdown', 120, 130, 'touch');
  send('pointerup', 120, 130, 'touch');
  assert.deepEqual(input.read(), {x:.2,y:.4,drag:false,seq:1});
  rect.height = 0;
  send('pointerdown', 225, 20);
  assert.equal(input.read().seq, 1);
  assert.deepEqual(counts(), [2,2]);
  input.dispose();
});
