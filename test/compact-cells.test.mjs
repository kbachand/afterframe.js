import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BoxGeometry, Color, DynamicDrawUsage, Group, InstancedMesh, Matrix4, MeshBasicMaterial,
  OrthographicCamera, PerspectiveCamera, Raycaster, Vector3, createFrameFeedback, partitionInstances
} from '../src/engine/index.js';
import {clipPlanes, culled} from '../src/engine/lighting.js';

function field(xs, rgb = true) {
  const mesh = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), xs.length);
  for (let i = 0; i < xs.length; i++) {
    mesh.setMatrixAt(i, new Matrix4().makeTranslation(xs[i], 0, 0));
    if (rgb) mesh.setColorAt(i, new Color().setRGB(i / xs.length, .7, .1));
  }
  mesh.receiveShadow = true;
  mesh.renderOrder = 7;
  return mesh;
}
function eye(radius = 5) {
  const c = new OrthographicCamera(-radius, radius, radius, -radius, .1, 100);
  c.position.z = 8;
  return c;
}
function ids(view) {
  return Array.from({length:view.mesh.count}, (_, i) => view.sourceId(i));
}

test('visible cells keep the partition order and exact matrix, RGB and picking IDs', () => {
  const source = field([0, 3, .25, 31, -2, 17, -1.25]);
  const cells = partitionInstances(source, {cellSize:2}), camera = eye();
  const view = cells.createView(), {mesh} = view;
  assert.equal(mesh.geometry, source.geometry);
  assert.equal(mesh.material, source.material);
  assert.equal(mesh.receiveShadow, true);
  assert.equal(mesh.renderOrder, 7);
  assert.equal(mesh.frustumCulled, false);
  assert.equal(mesh.count, 0);
  assert.equal(view.update(camera), 5);
  assert.deepEqual(ids(view), [0, 2, 1, 4, 6]);
  for (const key of ['instanceMatrix', 'instanceColor']) {
    const a = mesh[key], width = a.itemSize;
    assert.equal(a.usage, DynamicDrawUsage);
    for (const [i, id] of ids(view).entries()) {
      assert.deepEqual(a.array.slice(i * width, (i + 1) * width),
        source[key].array.slice(id * width, (id + 1) * width));
    }
    a.clearUpdateRanges();
  }
  for (const i of [-1, .2, 5, NaN, '0']) assert.equal(view.sourceId(i), undefined);
  const hit = new Raycaster(new Vector3(3, 0, 8), new Vector3(0, 0, -1)).intersectObject(mesh)[0];
  assert.equal(view.sourceId(hit.instanceId), 1);
  const matrices = mesh.instanceMatrix.array, colors = mesh.instanceColor.array;
  camera.position.x = .12;
  view.update(camera);
  assert.equal(mesh.instanceMatrix.array, matrices);
  assert.equal(mesh.instanceColor.array, colors);
  for (const a of [mesh.instanceMatrix, mesh.instanceColor]) {
    assert.equal(a.version, 1);
    assert.deepEqual(a.updateRanges, []);
  }
  cells.dispose();
});

test('density changes restore hidden rows, publish only changed spans and coalesce pending edits', () => {
  const cells = partitionInstances(field([0, 3, .25, 3.25, 6, 6.25]), {cellSize:2});
  const view = cells.createView(), camera = eye(20), {instanceMatrix:m, instanceColor:c} = view.mesh;
  const check = (count, expected) => {
    cells.count = count;
    assert.equal(view.update(camera), expected.length);
    assert.deepEqual(ids(view), expected);
    for (const [i,id] of expected.entries()) assert.equal(c.array[i * 3], Math.fround(id / 6));
  };
  check(6, [0, 2, 1, 3, 4, 5]);
  m.clearUpdateRanges(); c.clearUpdateRanges();
  check(0, []);
  check(6, [0, 2, 1, 3, 4, 5]);
  check(4, [0, 2, 1, 3]);
  assert.deepEqual([m.version, c.version], [1, 1]);
  check(2, [0, 1]);
  assert.deepEqual(m.updateRanges, [{start:16, count:16}]);
  assert.deepEqual(c.updateRanges, [{start:3, count:3}]);
  cells.children[0].visible = false;
  check(6, [1, 3, 4, 5]);
  assert.deepEqual(m.updateRanges, [{start:0, count:64}]);
  assert.deepEqual(c.updateRanges, [{start:0, count:12}]);
  cells.children[0].visible = true;
  check(6, [0, 2, 1, 3, 4, 5]);
  cells.dispose();
});

test('separated replacements leave intervening slots untouched', () => {
  const cells = partitionInstances(field([0, 1, 2, 3, 4]), {cellSize:1});
  const view = cells.createView(), camera = eye(10), {instanceMatrix:m, instanceColor:c} = view.mesh;
  cells.children[1].visible = cells.children[3].visible = false;
  view.update(camera);
  assert.deepEqual(ids(view), [0, 2, 4]);
  m.clearUpdateRanges(); c.clearUpdateRanges();
  for (const i of [0, 1, 3, 4]) cells.children[i].visible = !cells.children[i].visible;
  view.update(camera);
  assert.deepEqual(ids(view), [1, 2, 3]);
  assert.deepEqual(m.updateRanges, [{start:0, count:16}, {start:32, count:16}]);
  assert.deepEqual(c.updateRanges, [{start:0, count:3}, {start:6, count:3}]);
  cells.dispose();
});

test('nested camera and mesh transforms match normal culling under shear and bounded displacement', () => {
  const source = field([-10, -3, -.6, 0, 1.1, 3, 7, 22], false);
  source.matrixAutoUpdate = false;
  source.matrix.makeTranslation(1, 0, -3);
  source.matrix.elements[4] = 1.6;
  source.material.onBeforeCompile = () => {};
  const cells = partitionInstances(source, {cellSize:1, displacement:.45});
  const view = cells.createView(), parent = new Group(), rig = new Group();
  const camera = new PerspectiveCamera(35, 1.5, .1, 100);
  camera.position.z = 6;
  rig.add(camera);
  parent.add(view.mesh);
  assert.equal(view.mesh.instanceColor, null);
  assert.equal(view.mesh.matrixAutoUpdate, false);
  assert.deepEqual(view.mesh.matrix.elements, cells.matrix.elements);
  parent.scale.set(1.7, .6, 1.4);
  for (let i = -6; i <= 6; i++) {
    parent.rotation.y = i * .07;
    parent.position.x = i * .34;
    rig.position.x = i * 2;
    view.update(camera);
    // The ordinary group is a separate reference, under an equivalent parent.
    cells.matrix.multiplyMatrices(parent.matrixWorld, source.matrix);
    cells.updateMatrixWorld();
    const planes = clipPlanes(camera);
    const expected = cells.children.filter(c => !culled(c, planes))
      .flatMap(c => Array.from({length:c.count}, (_, j) => cells.sourceId(c, j)));
    assert.deepEqual(ids(view), expected);
    assert.deepEqual(view.mesh.matrixWorld.elements, cells.matrixWorld.elements);
  }
  cells.dispose();
});

test('independent views respect camera layers, zero capacity, cleanup and borrowed resources', () => {
  const empty = partitionInstances(field([]), {cellSize:1}), camera = eye();
  assert.equal(empty.createView().update(camera), 0);
  empty.dispose();
  const source = field([0, 9, 20]);
  for (const resource of [source, source.material, source.geometry])
    resource.addEventListener('dispose', () => assert.fail('released a borrowed resource'));
  const cells = partitionInstances(source, {cellSize:1}), parent = new Group();
  const a = cells.createView(), b = cells.createView(), c = cells.createView();
  parent.add(a.mesh, b.mesh, c.mesh);
  assert.equal(cells.parent, null);
  a.update(camera);
  camera.position.x = 9;
  b.update(camera);
  assert.deepEqual(ids(a), [0]);
  assert.deepEqual(ids(b), [1]);
  camera.layers.set(1);
  assert.equal(b.update(camera), 0);
  let releases = 0;
  for (const view of [a,b,c]) view.mesh.addEventListener('dispose', () => releases++);
  a.dispose(); a.dispose();
  c.mesh.dispose();
  assert.equal(releases, 2);
  assert.deepEqual(parent.children, [b.mesh]);
  cells.dispose(); cells.dispose();
  assert.equal(releases, 3);
  assert.equal(parent.children.length, 0);
  for (const view of [a,b,c]) {
    assert.equal(view.sourceId(0), undefined);
    assert.throws(() => view.update(camera), /disposed/);
  }
  assert.throws(() => cells.createView(), /disposed/);
});

test('reject invalid cameras, custom draw hooks, shadow casters and incompatible mutations', () => {
  const source = field([0, 3]);
  source.castShadow = true;
  const shadow = partitionInstances(source, {cellSize:1});
  assert.throws(() => shadow.createView(), TypeError);
  shadow.dispose();
  source.castShadow = false;
  const cells = partitionInstances(source, {cellSize:1}), view = cells.createView();
  assert.throws(() => view.update({}), TypeError);
  assert.throws(() => view.update(null), TypeError);
  const camera = eye();
  assert.equal(view.update(camera), 2);
  cells.children[1].count = Infinity;
  assert.throws(() => view.update(camera), TypeError);
  assert.deepEqual(ids(view), [0, 1]);
  cells.children[1].count = 1;
  const before = cells.children[0].onBeforeRender;
  cells.children[0].onBeforeRender = () => {};
  assert.throws(() => cells.createView(), TypeError);
  assert.throws(() => view.update(camera), TypeError);
  cells.children[0].onBeforeRender = before;
  view.mesh.onAfterRender = () => {};
  assert.throws(() => view.update(eye()), TypeError);
  source.material.onBeforeCompile = () => {};
  assert.throws(() => cells.createView(), TypeError);
  cells.dispose();
});

test('refinement filters boundary rows, preserves order and color, and reuses unchanged contents', () => {
  const source = field([0, 3, .25, .75, -4, -1.25, 7]);
  const cells = partitionInstances(source, {cellSize:10});
  assert.throws(() => cells.createView({refine:'yes'}), TypeError);
  const full = cells.createView(), view = cells.createView({refine:true}), camera = eye(1);
  const other = cells.createView({refine:true});
  full.update(camera);
  assert.deepEqual(ids(full), [0, 1, 2, 3, 6, 4, 5]);
  const {instanceMatrix:m, instanceColor:c} = view.mesh;
  function check(expected) {
    assert.equal(view.update(camera), expected.length);
    assert.deepEqual(ids(view), expected);
    for (const [i, id] of expected.entries()) {
      assert.deepEqual(m.array.slice(16*i, 16*i+16), source.instanceMatrix.array.slice(16*id, 16*id+16));
      assert.deepEqual(c.array.slice(3*i, 3*i+3), source.instanceColor.array.slice(3*id, 3*id+3));
    }
    assert.equal(view.sourceId(expected.length), undefined);
  }
  check([0, 2, 3, 5]);
  m.clearUpdateRanges(); c.clearUpdateRanges();
  check([0, 2, 3, 5]);
  camera.position.x = .05;
  check([0, 2, 3, 5]);
  assert.deepEqual([m.version,c.version], [1,1]);
  assert.deepEqual([m.updateRanges,c.updateRanges], [[],[]]);
  camera.position.x = 3;
  check([1]);
  other.update(camera);
  camera.position.x = 0;
  check([0, 2, 3, 5]);
  assert.deepEqual(ids(other), [1]);
  cells.count = 3;
  check([0, 2]);
  cells.count = 0;
  check([]);
  cells.count = 7;
  check([0, 2, 3, 5]);
  camera.zoom = .05;
  camera.updateProjectionMatrix();
  check([0, 1, 2, 3, 6, 4, 5]);
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  check([0, 2, 3, 5]);
  cells.children[0].visible = false;
  check([5]);
  cells.children[0].visible = true;
  check([0, 2, 3, 5]);
  other.dispose();
  cells.dispose();
  assert.equal(view.mesh.count, 0);
  assert.throws(() => view.update(camera), /disposed/);
  const empty = partitionInstances(field([]), {cellSize:1});
  assert.equal(empty.createView({refine:true}).update(camera), 0);
  empty.dispose();
});

test('refined boxes retain bounded motion, including exactly touching and near-plane cases', () => {
  const source = field([0, 1.5, 1.5000005, 1.8, 2, 8], false), camera = eye(1);
  source.material.onBeforeCompile = () => {};
  for (const [displacement, expected] of [[0, [0, 1, 2]], [.4, [0, 1, 2, 3]]]) {
    const cells = partitionInstances(source, {cellSize:10, displacement});
    const view = cells.createView({refine:true});
    view.update(camera);
    assert.deepEqual(ids(view), expected);
    view.mesh.position.z = camera.position.z + 2;
    assert.equal(view.update(camera), 0);
    view.mesh.position.z = camera.position.z + .35;
    view.update(camera);
    assert.deepEqual(ids(view), expected);
    cells.dispose();
  }
});

test('auto selects boundary checks when worthwhile and keeps stationary uploads stable', () => {
  const source = field(Array.from({length:256}, (_, i) => i));
  const cells = partitionInstances(source, {cellSize:512}), camera = eye(1);
  const view = cells.createView({refine:'auto'});
  assert.throws(() => cells.createView({refine:'auto', monitor:{}}), TypeError);
  assert.throws(() => cells.createView({monitor:null}), TypeError);
  // An individual probe only guides the next strategy. No estimated
  // visibility can affect the packed result.
  for (let i = 0; i < 3; i++) {
    camera.position.x = i / 100;
    assert.equal(view.update(camera), 256);
    assert.equal(view.refining, false);
  }
  camera.position.x = .03;
  assert.equal(view.update(camera), 2);
  assert.equal(view.refining, true);
  assert.deepEqual(ids(view), [0,1]);
  const m = view.mesh.instanceMatrix;
  const version = m.version;
  m.clearUpdateRanges();
  for (let i = 0; i < 20; i++) view.update(camera);
  assert.equal(m.version, version);
  assert.deepEqual(m.updateRanges, []);
  camera.zoom = .001;
  camera.updateProjectionMatrix();
  for (let i = 0; i < 7; i++) {
    camera.position.x++;
    assert.equal(view.update(camera), 256);
    assert.equal(view.refining, i < 6);
  }
  cells.dispose();
});

test('auto consumes each feedback revision once, respects CPU load and needs no GPU timer', () => {
  const cells = partitionInstances(field(Array.from({length:60}, (_, i) => i)), {cellSize:80});
  const camera = eye(1), feedback = createFrameFeedback(null, {targetMs:20});
  let samples = 0;
  const monitor = {
    get revision() { return feedback.revision; },
    signals:{sample(t, out) { samples++; return feedback.signals.sample(t, out); }}
  };
  const view = cells.createView({refine:'auto', monitor});
  function record(cpu, gpu) {
    for (let i = 0; i < 28; i++) feedback.record(20, cpu, gpu);
  }
  function move(n) {
    for (let i = 0; i < n; i++) {
      camera.position.x += .001;
      view.update(camera);
    }
  }
  record(2, null);
  move(10);
  assert.equal(samples, 1);
  assert.equal(view.refining, false);
  record(2, 17);
  move(5);
  assert.equal(samples, 2);
  assert.equal(view.refining, true);
  assert.deepEqual(ids(view), [0, 1]);
  record(16, 17);
  move(1);
  assert.equal(view.refining, false);
  assert.equal(view.mesh.count, 60);
  record(13, null); // Within the CPU hysteresis band.
  for (let i = 0; i < 5; i++) assert.equal(view.update(camera), 60);
  record(2, null);
  // A stationary camera can amortize refinement even on a timerless device.
  assert.equal(view.update(camera), 2);
  assert.equal(samples, 5);
  assert.deepEqual(ids(view), [0,1]);
  cells.dispose();
  feedback.dispose();
});

test('automatic switches preserve exact rows during density, layer, transform and visibility edits', () => {
  const source = field(Array.from({length:320}, (_, i) => (i * 19 % 97) - 48));
  const cells = partitionInstances(source, {cellSize:15, displacement:.25}), camera = eye(7);
  const monitor = createFrameFeedback(null, {targetMs:20});
  const auto = cells.createView({refine:'auto', monitor});
  const packed = cells.createView(), refined = cells.createView({refine:true});
  const parent = new Group();
  parent.add(auto.mesh, packed.mesh, refined.mesh);
  const modes = new Set();
  for (let i = 0; i < 180; i++) {
    if (i % 15 === 0) {
      for (let j = 0; j < 28; j++) monitor.record(20, i % 30 ? 17 : 2, 16);
      parent.rotation.y = Math.sin(i) * 1.1;
      parent.scale.x = .5 + Math.abs(Math.cos(i));
    }
    cells.count = i * 179 % 321;
    cells.children[2].visible = i % 3 !== 0;
    cells.children[1].layers.mask = i % 4 ? 1 : 2;
    if (i % 15 < 7) camera.position.x = Math.sin(i) * 15;
    auto.update(camera);
    packed.update(camera);
    refined.update(camera);
    modes.add(auto.refining);
    const expected = auto.refining ? refined : packed;
    assert.deepEqual(ids(auto), ids(expected));
    for (const [key,width] of [['instanceMatrix',16],['instanceColor',3]]) {
      const end = auto.mesh.count * width;
      assert.deepEqual(auto.mesh[key].array.subarray(0, end), expected.mesh[key].array.subarray(0, end));
    }
  }
  assert.equal(modes.size, 2);
  cells.dispose();
  monitor.dispose();
});

test('refined visibility matches singleton cells through shear, rotation, scaling and density changes', () => {
  const source = field(Array.from({length:72}, (_, i) => i - 36), false);
  source.geometry.translate(.6, -.25, .31);
  for (let i = 0; i < source.count; i++) {
    const local = new Matrix4().makeRotationY(i * .07);
    local.elements[4] = .34 * Math.sin(i);
    local.setPosition((i * 13 % 29) - 12, (i * 5 % 17) - 8, (i * 17 % 31) - 19);
    source.setMatrixAt(i, local);
  }
  const options = {cellSize:8, displacement:.17};
  const cells = partitionInstances(source, options);
  const singles = partitionInstances(source, {...options, maxInstancesPerCell:1});
  const view = cells.createView({refine:true}), parent = new Group(), rig = new Group();
  const camera = new PerspectiveCamera(56, 1.41, .17, 80);
  camera.position.z = 17;
  rig.add(camera);
  parent.add(view.mesh, singles);
  parent.scale.set(1.8, .9, 1.2);
  singles.matrixAutoUpdate = view.mesh.matrixAutoUpdate = false;
  singles.matrix.elements[4] = view.mesh.matrix.elements[4] = .9;
  const reference = new Map(singles.children.map(c => [singles.sourceId(c, 0), c]));
  for (let i = 0; i < 72; i++) {
    cells.count = singles.count = (i * 41) % 73;
    rig.position.x = 7 * Math.sin(i * .16);
    parent.rotation.set(.12, .11*i, -.23);
    view.update(camera);
    singles.updateWorldMatrix(true, true);
    const planes = clipPlanes(camera);
    const expected = cells.children.flatMap(cell => Array.from({length:cell.count}, (_, j) => cells.sourceId(cell, j)))
      .filter(id => !culled(reference.get(id), planes));
    assert.deepEqual(ids(view), expected);
    const version = view.mesh.instanceMatrix.version;
    view.update(camera);
    assert.equal(view.mesh.instanceMatrix.version, version);
  }
  cells.dispose();
  singles.dispose();
});

test('cooperatively prepared bounds match lazy boxes, including displacement and scattered IDs', () => {
  const source = field(Array.from({length: 1351}, (_, i) => ((i * 37) % 513) / 10 - 21));
  const partition = prepareBounds => partitionInstances(source, {
    cellSize: 3, maxInstancesPerCell: 65, displacement: .35, prepareBounds
  }).createView({refine:true});
  const a = partition(true), b = partition(false), camera = eye();
  for (const x of [0, 5.4, -8, 2, 22]) {
    camera.position.x = x;
    a.update(camera);
    b.update(camera);
    assert.deepEqual(ids(a), ids(b));
    assert.deepEqual(a.mesh.instanceColor.array, b.mesh.instanceColor.array);
  }
  assert.throws(() => partition('auto'), TypeError);
});

test('boundary blocks retain sign bits, partial tails and conjunctions of crossing planes', () => {
  const source = field(Array.from({length:99}, (_, i) => i % 32 === 31 || i === 98 ? 1 : 5));
  for (let i = 0; i < source.count; i++) source.instanceMatrix.array[16*i+13] = i === 63 ? 5 : 1;
  const cells = partitionInstances(source, {cellSize:8});
  const view = cells.createView({refine:true}), camera = eye(2);
  assert.equal(cells.children.length, 1);
  for (const [count, visible] of [[99,[31,95,98]], [96,[31,95]], [64,[31]], [31,[]], [32,[31]], [99,[31,95,98]]]) {
    cells.count = count;
    view.update(camera);
    assert.deepEqual(ids(view), visible);
    for (const [i, id] of visible.entries()) {
      assert.equal(view.mesh.instanceColor.array[i*3], Math.fround(id / 99));
      assert.equal(view.mesh.instanceMatrix.array[i*16+13], 1);
    }
  }
  cells.dispose();
});

test('reused visibility words survive a changing hidden tail before full inclusion', () => {
  const source = field(Array.from({length:64}, (_,i) => i < 33 ? 1 : 6));
  const cells = partitionInstances(source, {cellSize:8});
  const view = cells.createView({refine:true}), camera = eye(2);
  const prefix = n => Array.from({length:n}, (_,i) => i);
  try {
    for (const n of [64, 33, 51, 38, 64]) {
      cells.count = n;
      camera.position.x += .025;
      view.update(camera);
      assert.deepEqual(ids(view), prefix(33));
    }
    const all = eye(12);
    view.update(all);
    assert.deepEqual(ids(view), prefix(64));
    assert.deepEqual(view.mesh.instanceMatrix.array, source.instanceMatrix.array);
    assert.deepEqual(view.mesh.instanceColor.array, source.instanceColor.array);
  } finally { cells.dispose(); }
});

test('moving boundary masks keep both sign bits and invalidate rows displaced by hidden cells', () => {
  const xs = Array.from({length:128}, (_, i) => i % 64 === 63 ? 2.625 : i % 64 === 31 ? 1 : 6);
  const cells = partitionInstances(field(xs), {cellSize:8, maxInstancesPerCell:64});
  const view = cells.createView({refine:true}), camera = eye(2);
  const {instanceMatrix:m, instanceColor:c} = view.mesh;
  function move(x, expected) {
    camera.position.x = x;
    view.update(camera);
    assert.deepEqual(ids(view), expected);
    for (const [i, id] of expected.entries()) {
      assert.equal(c.array[3*i], id / xs.length);
      assert.equal(m.array[16*i+12], xs[id]);
    }
  }
  move(0, [31,95]);
  move(.25, [31,63,95,127]);
  m.clearUpdateRanges(); c.clearUpdateRanges();
  move(.375, [31,63,95,127]);
  assert.deepEqual([m.updateRanges,c.updateRanges], [[],[]]);
  cells.children[0].visible = false;
  move(.5, [95,127]);
  cells.children[0].visible = true;
  move(.25, [31,63,95,127]);
  move(20, []);
  move(0, [31,95]);
  cells.dispose();
});

test('boundary edits preserve gaps and coalesce changed spans across mask words', () => {
  const xs = [...Array(30).fill(2.5), 1, 4, 1, 4, 2.5, 1, 4];
  const cells = partitionInstances(field(xs), {cellSize:8});
  const view = cells.createView({refine:true}), camera = eye(.5);
  const {instanceMatrix:m, instanceColor:c} = view.mesh;
  camera.position.x = 1.6;
  view.update(camera);
  assert.deepEqual(ids(view).slice(30), [30,32,34,35]);
  m.clearUpdateRanges(); c.clearUpdateRanges();
  camera.position.x = 3.4;
  view.update(camera);
  assert.deepEqual(ids(view).slice(30), [31,33,34,36]);
  assert.deepEqual(m.updateRanges, [{start:30*16,count:2*16}, {start:33*16,count:16}]);
  assert.deepEqual(c.updateRanges, [{start:30*3,count:2*3}, {start:33*3,count:3}]);
  cells.dispose();
});

test('moving complete cells move picking IDs, matrices and RGB as one changed span', () => {
  const source = field(Array.from({length:96}, (_, i) => i % 3 * 4 + i / 100));
  const cells = partitionInstances(source, {cellSize:4}), camera = eye(20);
  const view = cells.createView({refine:true});
  const {instanceMatrix:m, instanceColor:c} = view.mesh;
  assert.equal(view.update(camera), 96);
  m.clearUpdateRanges(); c.clearUpdateRanges();
  cells.children[0].visible = false;
  assert.equal(view.update(camera), 64);
  assert.deepEqual(m.updateRanges, [{start:0,count:64*16}]);
  assert.deepEqual(c.updateRanges, [{start:0,count:64*3}]);
  for (let i = 0; i < 64; i++) {
    const id = i % 32 * 3 + (i < 32 ? 1 : 2);
    assert.equal(view.sourceId(i), id);
    assert.equal(m.array[i*16+12], source.instanceMatrix.array[id*16+12]);
    assert.equal(c.array[i*3], source.instanceColor.array[id*3]);
  }
  cells.children[0].visible = true;
  assert.equal(view.update(camera), 96);
  assert.equal(view.sourceId(95), 95);
  cells.dispose();
});

test('translation reuse only spans contained views and settles back to exact bounds', () => {
  const source = field(Array.from({length:512}, (_, i) => i / 2));
  const cells = partitionInstances(source, {cellSize:256}), camera = eye(2);
  for (const reuseMargin of [-1, NaN, Infinity, true]) {
    assert.throws(() => cells.createView({refine:'auto', reuseMargin}), TypeError);
  }
  assert.throws(() => cells.createView({refine:true, reuseMargin:1}), TypeError);
  const view = cells.createView({refine:'auto', reuseMargin:1});
  const exact = cells.createView({refine:true});
  const move = x => {
    camera.position.x = x;
    view.update(camera);
    exact.update(camera);
    const visible = new Set(ids(view));
    assert.ok(ids(exact).every(id => visible.has(id)), 'a visible row disappeared');
  };
  for (let i = 0; i < 6; i++) move(10 + i * .5);
  assert.equal(view.refining, true);
  move(26);
  const version = view.mesh.instanceMatrix.version;
  assert.ok(view.mesh.count > exact.mesh.count);
  for (const x of [26.5,27,25.5,25]) {
    move(x);
    assert.equal(view.mesh.instanceMatrix.version, version);
  }
  move(24.5);
  assert.ok(view.mesh.instanceMatrix.version > version);
  for (let i = 0; i < 3; i++) move(24.5);
  assert.deepEqual(ids(view), ids(exact));
  for (const x of [26,26.4,26.8]) move(x);
  camera.zoom = .75;
  camera.updateProjectionMatrix();
  move(26.9);
  assert.deepEqual(ids(view), ids(exact));
  for (const x of [30,30.1,30.2]) move(x);
  camera.rotation.y = .2;
  move(30.3);
  assert.deepEqual(ids(view), ids(exact));
  cells.dispose();
});

test('translation cache respects projection, transformed parents, layers and density edits', () => {
  const source = field(Array.from({length:640}, (_, i) => i % 105 - 42));
  const cells = partitionInstances(source, {cellSize:22, displacement:.35});
  const view = cells.createView({refine:'auto', reuseMargin:1}), exact = cells.createView({refine:true});
  const camera = new PerspectiveCamera(47, 1.3, .25, 70), group = new Group();
  camera.position.z = 10;
  group.add(view.mesh, exact.mesh);
  group.scale.set(1.4, .8, 1.7);
  let refined = 0;
  for (let i = 0; i < 130; i++) {
    if (i % 17 === 0) group.rotation.y += .06;
    if (i % 23 === 0) camera.rotation.y += .05;
    camera.position.x = Math.sin(i * .04) * 9;
    cells.count = 400 + i * 31 % 241;
    cells.children[2].visible = i % 7 !== 0;
    cells.children[1].layers.mask = i % 5 ? 1 : 2;
    view.update(camera);
    exact.update(camera);
    if (view.refining) refined++;
    const visible = new Set(ids(view));
    assert.equal(visible.size, view.mesh.count);
    assert.ok(ids(exact).every(id => visible.has(id)));
    for (const [j,id] of ids(view).entries()) {
      assert.ok(id < cells.count);
      assert.equal(view.mesh.instanceColor.array[j*3], source.instanceColor.array[id*3]);
    }
  }
  assert.ok(refined > 50);
  cells.dispose();
});
