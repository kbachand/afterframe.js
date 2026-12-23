import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Color, InstancedBufferAttribute, InstancedMesh, Matrix4, PlaneGeometry} from '../src/engine/index.js';
import {createAttributeUpdates, createInstanceUpdates} from '../src/engine/instance_updates.js';
import {createNodeFiber} from '../src/engine/node_fiber.js';
import {compileVectorGraph} from '../src/engine/vector_graph.js';
import {createVertexStore} from '../src/engine/vertex_store.js';

function fixture(count = 8) {
  const mesh = new InstancedMesh(new PlaneGeometry(), undefined, count);
  mesh.setColorAt(0, new Color(1, 1, 1));
  return {mesh, matrix: mesh.instanceMatrix, color: mesh.instanceColor, updates: createInstanceUpdates(mesh)};
}

test('sparse translation and RGB updates preserve transforms, coalesce scalars and invalidate bounds', () => {
  const {mesh, matrix, color, updates} = fixture();
  const pose = new Matrix4().makeRotationZ(.4);
  pose.elements[3] = .25;
  mesh.setMatrixAt(1, pose);
  const before = matrix.array.slice(16, 32);
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  updates.setColor(2, .1, .2, .3).setColor(1, .4, .5, .6);
  assert.ok(mesh.boundingBox && mesh.boundingSphere);
  updates.setPosition(1, 2, 3, 4).setPosition(1, 5, 3, 4);
  assert.equal(mesh.boundingBox, null);
  assert.equal(mesh.boundingSphere, null);
  assert.deepEqual(matrix.array.slice(16, 28), before.slice(0, 12));
  assert.deepEqual([...matrix.array.slice(28, 32)], [5, 3, 4, before[15]]);
  assert.equal(matrix.version, 0);
  assert.equal(updates.flush(), 9);
  assert.deepEqual(matrix.updateRanges, [{start: 28, count: 3}]);
  assert.deepEqual(color.updateRanges, [{start: 3, count: 6}]);
  assert.equal(matrix.version, 1);
  assert.equal(color.version, 1);
  mesh.computeBoundingSphere();
  const bound = mesh.boundingSphere;
  updates.setPosition(1, 5, 3, 4).setColor(2, .1, .2, .3);
  assert.equal(updates.flush(), 0);
  assert.equal(mesh.boundingSphere, bound);
  assert.equal(matrix.version, 1);
  assert.equal(color.version, 1);
});

test('matrix changes round once, distinguish signed zero and skip edits reverted before a flush', () => {
  const {matrix, updates} = fixture();
  const pose = new Matrix4();
  pose.elements[1] = -0;
  pose.elements[12] = .1;
  updates.setMatrixAt(0, pose).setPosition(1, 1, 0, 0).setPosition(1, 0, 0, 0);
  assert.equal(updates.flush(), 2);
  assert.deepEqual(matrix.updateRanges, [{start: 1, count: 1}, {start: 12, count: 1}]);
  assert.ok(Object.is(matrix.array[1], -0));
  assert.equal(updates.setMatrixAt(0, pose.elements).flush(), 0);
  matrix.clearUpdateRanges();
  pose.elements[1] = 0;
  assert.equal(updates.setMatrixAt(0, pose).flush(), 1);
  assert.ok(Object.is(matrix.array[1], 0));
  assert.deepEqual(matrix.updateRanges, [{start: 1, count: 1}]);
});

test('preexisting ranges and pending full uploads survive skipped draws and stay bounded', () => {
  const {matrix, color, updates} = fixture(128);
  matrix.addUpdateRange(65, 5);
  matrix.addUpdateRange(6, 7);
  matrix.addUpdateRange(64, 5);
  matrix.needsUpdate = true;
  color.needsUpdate = true;
  assert.equal(updates.setPosition(0, 2, 3, 4).setColor(3, 0, 1, 1).flush(), 4);
  assert.deepEqual(matrix.updateRanges, [{start: 6, count: 9}, {start: 64, count: 6}]);
  assert.deepEqual(color.updateRanges, [{start: 0, count: color.array.length}]);
  const first = matrix.updateRanges[0];
  for (let frame = 1; frame <= 24; frame++) {
    for (let k = 0; k < 128; k++) updates.setPosition((k * 23) % 128, frame + 10, frame, frame);
    assert.equal(updates.flush(), 384);
    assert.ok(matrix.updateRanges.length <= 16);
    assert.equal(matrix.updateRanges[0], first);
    for (let i = 0; i < 128; i++) {
      const x = 16 * i + 12;
      assert.ok(matrix.updateRanges.some(r => r.start <= x && r.start + r.count >= x + 3));
    }
  }
  assert.ok(matrix.updateRanges.some(r => r.start <= 6 && r.start + r.count >= 13));
  assert.ok(matrix.updateRanges.some(r => r.start <= 64 && r.start + r.count >= 70));
  assert.equal(matrix.version, 26);
});

test('the vertex store consumes separated changes exactly once across updater handles', () => {
  const {mesh, matrix, updates} = fixture();
  const uploads = [];
  const gl = {
    ARRAY_BUFFER: 1, ELEMENT_ARRAY_BUFFER: 2, FLOAT: 3, FLOAT_MAT4: 4,
    createBuffer: () => ({}), createVertexArray: () => ({}), getProgramParameter: () => 1,
    getActiveAttrib: () => ({name: 'instanceMatrix', size: 1, type: 4}), getAttribLocation: () => 0,
    bindBuffer() {}, bindVertexArray() {}, enableVertexAttribArray() {}, vertexAttribPointer() {}, vertexAttribDivisor() {},
    bufferData() {}, deleteVertexArray() {}, deleteBuffer() {},
    bufferSubData(_, offset, data, start, count) {uploads.push([offset, start, count]);}
  };
  const store = createVertexStore(gl, {memory: {geometries: 0}}), program = {};
  store.bind(mesh, program);
  updates.setPosition(2, 2, 3, 4).setPosition(0, 1, 0, 0).flush();
  store.bind(mesh, program);
  assert.deepEqual(matrix.updateRanges, []);
  const other = createInstanceUpdates(mesh);
  other.setPosition(3, 0, 0, 6).flush();
  store.bind(mesh, program);
  updates.setPosition(0, 0, 0, 0).flush();
  store.bind(mesh, program);
  store.bind(mesh, program);
  assert.deepEqual(uploads, [[48, 12, 1], [176, 44, 3], [248, 62, 1], [48, 12, 1]]);
  updates.setPosition(0, 5, 0, 0);
  other.setPosition(0, 8, 0, 0).flush();
  store.bind(mesh, program);
  assert.equal(updates.setPosition(0, 0, 0, 0).flush(), 1);
  store.bind(mesh, program);
  assert.deepEqual(uploads.slice(-2), [[48, 12, 1], [48, 12, 1]]);
  store.dispose();
});

test('validation is atomic, accepts hidden capacity and rejects invalid or detached layouts', () => {
  const {mesh, matrix, color, updates} = fixture();
  mesh.count = 1;
  assert.equal(updates.setPosition(7, 1, 0, 0).flush(), 1);
  for (const i of [-1, 8, .5, NaN]) assert.throws(() => updates.setPosition(i, 1, 2, 3), RangeError);
  const prior = matrix.array.slice(), pose = new Matrix4();
  pose.elements[0] = 2;
  pose.elements[15] = Infinity;
  assert.throws(() => updates.setMatrixAt(2, pose), RangeError);
  assert.throws(() => updates.setMatrixAt(2, [1]), TypeError);
  assert.throws(() => updates.setColor(1, .3, .2, NaN), RangeError);
  assert.throws(() => updates.setPosition(0, 1, 2, 1e100), RangeError);
  assert.deepEqual(matrix.array, prior);
  assert.equal(color.array[3], 1);
  assert.equal(updates.flush(), 0);
  updates.setPosition(3, 1, 2, 3);
  mesh.instanceMatrix = matrix.clone();
  assert.throws(() => updates.validate(), /storage/);
  assert.throws(() => updates.flush(), /storage/);
  assert.equal(mesh.instanceMatrix.version, 0);
  mesh.dispose();
  updates.dispose();
  assert.throws(() => updates.validate(), /disposed/);
  assert.throws(() => updates.setPosition(0, 1, 2, 3), /disposed/);
  const plain = new InstancedMesh(undefined, undefined, 2);
  const writer = createInstanceUpdates(plain);
  assert.throws(() => writer.setColor(0, 1, 1, 1), /instanceColor/);
  writer.setPosition(0, 1, 0, 0).dispose();
  assert.equal(plain.instanceMatrix.version, 1);
  plain.instanceColor = new InstancedBufferAttribute(plain.instanceMatrix.array.subarray(0, 6), 3);
  assert.throws(() => createInstanceUpdates(plain), /overlap/);
  plain.instanceColor = null;
  plain.isInstanceCell = true;
  assert.throws(() => createInstanceUpdates(plain), TypeError);
});

test('packed vectors match individual rows, including hidden capacity and deferred reversions', () => {
  const a = fixture(), b = fixture();
  for (const {mesh} of [a, b]) {
    mesh.count = 4;
    mesh.setMatrixAt(3, new Matrix4().makeRotationZ(.35));
    mesh.computeBoundingBox();
    mesh.computeBoundingSphere();
  }
  const xyz = Float32Array.of(9, -0, .1, 2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 9).subarray(1, 13);
  const rgb = Float32Array.of(.1, .2, .3, .4, .5, .6, .7, .8, .9, 1, 1, .9);
  for (let step = 0; step < 5; step++) {
    if (step === 1) {
      for (const {matrix, color} of [a, b]) { matrix.clearUpdateRanges(); color.clearUpdateRanges(); }
    }
    if (step === 2) { xyz[0] = 0; xyz[7] = -5; rgb[9] = .5; }
    if (step === 4) { a.mesh.count = b.mesh.count = 8; }
    a.updates.setPositions(2, xyz).setColors(2, rgb);
    for (let i = 0; i < 4; i++) {
      b.updates.setPosition(i + 2, ...xyz.subarray(i * 3, i * 3 + 3));
      b.updates.setColor(i + 2, ...rgb.subarray(i * 3, i * 3 + 3));
    }
    if (step === 3) for (const {updates} of [a,b]) {
      updates.setPosition(2, 99, 28, 33).setPositions(2, xyz.subarray(0,3));
    }
    assert.equal(a.updates.flush(), b.updates.flush());
    for (const key of ['matrix','color']) {
      assert.deepEqual(a[key].array, b[key].array);
      assert.deepEqual(a[key].updateRanges, b[key].updateRanges);
      assert.equal(a[key].version, b[key].version);
    }
    assert.deepEqual(a.mesh.boundingSphere, b.mesh.boundingSphere);
    assert.deepEqual(a.mesh.boundingBox, b.mesh.boundingBox);
  }
  a.updates.dispose(); b.updates.dispose();
});

test('packed updates validate the whole call first and support overlapping in-place shifts', () => {
  const {matrix, color, updates} = fixture(4);
  color.array.set([1,2,3, 4,5,6, 7,8,9, 10,11,12]);
  const original = matrix.array.slice();
  updates.setColor(3, 0, 0, 0);
  for (const [first, data] of [[-1, new Float32Array(3)], [2.5, new Float32Array(3)], [3, new Float32Array(6)],
    [0, new Float32Array(4)], [0, new Float32Array(0)], [0, Float32Array.of(1,2,3,4,5,Infinity)]]) {
    assert.throws(() => updates.setPositions(first, data), RangeError);
  }
  for (const data of [new Float64Array(3), [1,2,3], new Float32Array(new SharedArrayBuffer(12))]) {
    assert.throws(() => updates.setPositions(0, data), TypeError);
  }
  assert.deepEqual(matrix.array, original);
  assert.equal(updates.flush(), 3);
  color.clearUpdateRanges();
  assert.equal(updates.setColors(1, color.array.subarray(0, 9)).flush(), 9);
  assert.deepEqual([...color.array], [1,2,3, 1,2,3, 4,5,6, 7,8,9]);
  assert.deepEqual(color.updateRanges, [{start:3,count:9}]);
  updates.dispose();
  assert.throws(() => updates.setColors(0, new Float32Array(3)), /disposed/);
});

test('consecutive fiber groups repair sparse external edits without bridging clean lanes', () => {
  const count = 96, triples = new InstancedBufferAttribute(new Float32Array(count * 3), 3);
  const weights = new InstancedBufferAttribute(new Float32Array(count), 1);
  const reference = [triples, weights].map(a => {
    const attr = new InstancedBufferAttribute(a.array.slice(), a.itemSize);
    return {attr, edits: createAttributeUpdates(attr)};
  });
  const groups = [[0,24],[48,96],[24,48]];
  const targets = {};
  for (const [first, end] of groups) {
    const indices = Array.from({length: end - first}, (_, i) => first + i);
    targets['p'+first] = indices.map(index => ({attribute:triples,index}));
    targets['w'+first] = indices.map(index => ({attribute:weights,index}));
  }
  const timeline = {
    trackNames:['x','y','z'], fibers:[{slot:'source',tracks:['x','y','z']},{slot:'weight',track:'x'}],
    sample(x, out) { out.x = x; out.y = 2; out.z = 3; return out; }
  };
  const graph = compileVectorGraph(timeline, Object.fromEntries(Object.keys(targets).map(slot =>
    [slot, {op:'multiply',args:[slot.startsWith('p')?'source':'weight',1]}])));
  const fiber = createNodeFiber(graph, targets);
  for (const [step,x] of [.1, .1, -.75, -0, 0, 0].entries()) {
    for (const a of [triples,weights,...reference.map(r => r.attr)]) {
      if (step !== 2) a.clearUpdateRanges();
      if (step === 1 || step === 5) {
        for (let i = 5; i < count; i += 3) {
          a.array[i * a.itemSize] = -5;
          a.array[(i + 1) * a.itemSize - 1] = NaN;
        }
      }
      if (step === 4) a.needsUpdate = true;
    }
    fiber.sample(x);
    for (const [first,end] of groups) for (let i=first;i<end;i++) {
      reference[0].edits.set(i,[x,2,3]);
      reference[1].edits.set(i,x);
    }
    for (const [i,a] of [triples,weights].entries()) {
      const {attr,edits} = reference[i];
      edits.flush();
      assert.deepEqual(a.array, attr.array);
      assert.deepEqual(a.updateRanges, attr.updateRanges);
      assert.equal(a.version, attr.version);
    }
  }
  fiber.dispose();
  for (const {edits} of reference) edits.dispose();
});
