import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Group, Matrix4, PerspectiveCamera, Vector3 } from '../src/engine/index.js';

function position(node) {
  return new Vector3().setFromMatrixPosition(node.matrixWorld).toArray();
}

function trace(node) {
  const calls = { local: 0, world: 0 };
  const compose = node.matrix.compose, sync = node.syncWorld;
  node.matrix.compose = function (...args) {
    calls.local++;
    return compose.apply(this, args);
  };
  node.syncWorld = function () {
    calls.world++;
    return sync.call(this);
  };
  return calls;
}

test('an unchanged tree needs no composition or world multiplication', () => {
  const root = new Group(), arm = new Group(), tip = new Group(), fixed = new Group();
  root.add(arm, fixed);
  arm.add(tip);
  tip.position.set(2, 0, 0);
  root.updateMatrixWorld();
  const calls = [root, arm, tip, fixed].map(trace);
  for (let i = 0; i < 5; i++) root.updateMatrixWorld();
  tip.getWorldPosition(new Vector3());
  for (const count of calls) assert.deepEqual(count, { local: 0, world: 0 });
  arm.rotation.z = Math.PI * .5;
  arm.scale.x = 2;
  root.updateMatrixWorld();
  assert.deepEqual(calls, [
    { local: 0, world: 0 }, { local: 1, world: 1 },
    { local: 0, world: 1 }, { local: 0, world: 0 }
  ]);
  assert.ok(Math.abs(position(tip)[1] - 4) < 1e-12);
  arm.quaternion.identity();
  root.updateMatrixWorld();
  assert.deepEqual(position(tip), [4, 0, 0]);
  fixed.matrixWorldNeedsUpdate = true;
  root.updateMatrixWorld();
  assert.equal(calls[3].world, 1);
  root.updateMatrixWorld(true);
  assert.equal(calls[3].world, 2);
});

test('a world query on one branch does not swallow changes for a sibling', () => {
  const root = new Group(), a = new Group(), b = new Group(), leaf = new Group();
  root.add(a, b);
  b.add(leaf);
  root.updateMatrixWorld();
  root.position.x = 7;
  assert.equal(a.getWorldPosition(new Vector3()).x, 7);
  assert.equal(position(leaf)[0], 0);
  root.updateMatrixWorld();
  assert.equal(position(leaf)[0], 7);
  root.position.y = 4;
  b.updateWorldMatrix(true, true);
  assert.deepEqual(position(leaf), [7, 4, 0]);
  root.updateMatrixWorld();
  assert.deepEqual(position(a), [7, 4, 0]);
});

test('mixed nodes detect every pose component independently after cloning', () => {
  const root = new Group(), camera = new PerspectiveCamera(), copy = camera.clone();
  root.add(camera, copy);
  copy.custom = true;
  root.updateMatrixWorld();
  const source = trace(camera), target = trace(copy);
  let edits = 0;
  for (const field of ['position', 'scale', 'quaternion']) {
    for (const axis of field === 'quaternion' ? 'xyzw' : 'xyz') {
      copy[field][axis] += .125;
      edits++;
      root.updateMatrixWorld();
      root.updateMatrixWorld();
      assert.equal(source.local, 0);
      assert.equal(target.local, edits);
      assert.deepEqual(copy.matrix.elements, new Matrix4().compose(copy.position, copy.quaternion, copy.scale).elements);
    }
  }
  copy.position = new Vector3(3, 4, 5);
  root.updateMatrixWorld();
  assert.deepEqual(position(copy), [3, 4, 5]);
});

test('indexed traversal observes additions during a visit and prunes entire hidden branches', () => {
  const root = new Group(), hidden = new Group(), tip = new Group(), last = new Group();
  hidden.visible = false;
  hidden.add(tip);
  root.add(hidden);
  const all = [], visible = [];
  root.traverse(item => {
    all.push(item);
    if (item === tip) root.add(last);
  });
  root.traverseVisible(item => visible.push(item));
  assert.deepEqual(all, [root, hidden, tip, last]);
  assert.deepEqual(visible, [root, last]);
});

test('manual transforms survive reparenting, removal, clearing and switching to automatic mode', () => {
  const left = new Group(), right = new Group(), node = new Group(), tip = new Group();
  left.position.x = 8;
  right.position.x = -2;
  node.position.x = 31;
  node.matrixAutoUpdate = false;
  node.matrix.makeTranslation(3, 0, 0);
  node.add(tip);
  left.add(node);
  left.updateMatrixWorld();
  right.updateMatrixWorld();
  assert.deepEqual(position(tip), [11, 0, 0]);
  right.add(node);
  right.updateMatrixWorld();
  assert.deepEqual(position(tip), [1, 0, 0]);
  node.matrix.elements[13] = -3;
  right.updateMatrixWorld();
  assert.deepEqual(position(tip), [1, -3, 0]);
  right.clear();
  node.updateMatrixWorld();
  assert.deepEqual(position(tip), [3, -3, 0]);
  left.add(node);
  left.updateMatrixWorld();
  node.removeFromParent();
  node.updateMatrixWorld();
  assert.deepEqual(position(tip), [3, -3, 0]);
  node.matrixAutoUpdate = true;
  node.updateMatrixWorld();
  assert.deepEqual(position(tip), [31, 0, 0]);
  node.matrixAutoUpdate = false;
  node.position.y = 6;
  node.updateMatrixWorld();
  assert.deepEqual(position(tip), [31, 0, 0]);
  node.updateMatrix();
  node.updateMatrixWorld();
  assert.deepEqual(position(tip), [31, 6, 0]);
});

test('manual world edits refresh descendants and camera inverses, including after a mode switch', () => {
  const root = new Group(), camera = new PerspectiveCamera(), marker = new Group();
  root.add(camera);
  camera.add(marker);
  root.position.set(20, 0, 2);
  camera.position.set(0, 2, 0);
  camera.matrixWorldAutoUpdate = false;
  camera.matrixWorld.makeTranslation(1, 2, 3);
  root.updateMatrixWorld();
  assert.deepEqual(position(marker), [1, 2, 3]);
  camera.matrixWorld.elements[14] = 5;
  root.updateMatrixWorld();
  assert.deepEqual(position(marker), [1, 2, 5]);
  assert.deepEqual(new Vector3(1, 2, 5).applyMatrix4(camera.matrixWorldInverse).toArray(), [0, 0, 0]);
  camera.matrixWorldAutoUpdate = true;
  root.updateMatrixWorld();
  assert.deepEqual(position(marker), [20, 2, 2]);
  assert.deepEqual(new Vector3(20, 2, 2).applyMatrix4(camera.matrixWorldInverse).toArray(), [0, 0, 0]);
});

test('copy and clone cannot inherit a stale world transform from a different parent', () => {
  const origin = new Group(), destination = new Group(), original = new Group(), copy = new Group();
  origin.position.z = 11;
  destination.position.z = 7;
  original.position.x = 3;
  copy.position.x = 3;
  origin.add(original);
  destination.add(copy);
  origin.updateMatrixWorld();
  destination.updateMatrixWorld();
  copy.copy(original);
  const clone = original.clone();
  destination.add(clone);
  destination.updateMatrixWorld();
  assert.deepEqual(position(copy), [3, 0, 7]);
  assert.deepEqual(position(clone), [3, 0, 7]);
  clone.applyMatrix4(new Matrix4().makeTranslation(0, 4, 0));
  destination.updateMatrixWorld();
  assert.deepEqual(position(clone), [3, 4, 7]);
  assert.deepEqual(position(original), [3, 0, 11]);
});

test('non-affine manual matrices use the full homogeneous product', () => {
  const root = new Group(), node = new Group();
  root.add(node);
  root.matrixAutoUpdate = node.matrixAutoUpdate = false;
  root.matrix.makeTranslation(3, 1, 2);
  node.matrix.makeTranslation(5, 0, 1);
  root.matrix.elements[7] = .25;
  node.matrix.elements[3] = -.5;
  root.updateMatrixWorld();
  assert.deepEqual(node.matrixWorld.elements, new Matrix4().multiplyMatrices(root.matrix, node.matrix).elements);
});

test('4x4 column products preserve projective terms with either operand in place',()=>{
  for (let n=1; n<=20; n++) {
    const a=new Matrix4().fromArray(Array.from({length:16},(_,i)=>Math.cos(i*17+n)));
    const b=new Matrix4().fromArray(Array.from({length:16},(_,i)=>Math.sin(i*19-n)));
    const expected=Array.from({length:16},(_,i)=>{
      const r=i%4, c=i-r;
      const x=a.elements,y=b.elements;
      return x[r]*y[c]+x[r+4]*y[c+1]+x[r+8]*y[c+2]+x[r+12]*y[c+3];
    });
    assert.deepEqual(Array.from(new Matrix4().multiplyMatrices(a,b).elements),expected);
    assert.deepEqual(Array.from(a.clone().multiply(b).elements),expected);
    assert.deepEqual(Array.from(b.clone().premultiply(a).elements),expected);
  }
});

test('in-place 4x4 products read every original value before overwriting it', () => {
  function check(a, b) {
    const expected = new Matrix4().multiplyMatrices(a, b).elements;
    const values = a.elements;
    assert.equal(a.multiply(b), a);
    assert.equal(a.elements, values);
    const rounded = values instanceof Float32Array ? expected.map(Math.fround) : expected;
    assert.deepEqual(Array.from(values), rounded);
  }
  const entries = Array.from({length:24}, (_,i) => Math.cos(i * .7) + i * .016);
  const square = new Matrix4().fromArray(entries);
  check(square, square);
  for (const Type of [Float32Array, Float64Array]) {
    const left = new Matrix4(), right = new Matrix4();
    left.elements = new Type(entries.slice(0,16));
    check(left, left);
    right.elements = new Type(entries.slice(8));
    check(left, right);
    const shared = new Type(entries);
    left.elements = shared.subarray(8);
    right.elements = shared.subarray(0,16);
    check(left, right);
  }
});

test('inverse columns match independent cofactors for projective, affine and exceptional inputs', () => {
  function reference(a) {
    const axes = [0, 1, 2, 3];
    const inverse = Array.from({length: 16}, (_, n) => {
      const row = n >> 2, column = n & 3;
      const [i, j, k] = axes.filter(x => x !== row);
      const [p, q, s] = axes.filter(x => x !== column).map(x => 4*x);
      const minor = a[i+p] * (a[j+q]*a[k+s] - a[k+q]*a[j+s])
        + a[i+q] * (a[j+s]*a[k+p] - a[j+p]*a[k+s])
        + a[i+s] * (a[j+p]*a[k+q] - a[k+p]*a[j+q]);
      return (row + column) % 2 ? -minor : minor;
    });
    const det = a[0]*inverse[0] + a[1]*inverse[4] + a[2]*inverse[8] + a[3]*inverse[12];
    return det === 0 ? inverse.fill(0) : inverse.map(x => x * (1/det));
  }
  function check(matrix) {
    const expected = reference(matrix.elements);
    assert.equal(matrix.invert(), matrix);
    assert.deepEqual(matrix.elements, expected);
  }
  check(new Matrix4());
  for (let n = 1; n <= 128; n++) {
    const m = new Matrix4().fromArray(Array.from({length:16}, (_, i) => Math.cos(i*i + n*i + .2)));
    const a = m.elements;
    if (n % 2 === 0) {
      a[3] = a[7] = a[11] = 0;
      a[15] = 1;
    }
    if (n % 5 === 0) a.copyWithin(4, 0, 4);
    check(m);
  }
  for (const value of [-0, Number.MIN_VALUE, 1e-180, 1e200, Infinity, NaN]) {
    check(new Matrix4().makeScale(value, 2, -3));
  }
});
