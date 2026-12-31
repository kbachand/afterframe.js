import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Box3, BoxGeometry, setTransmissionBox, BufferGeometry, InstancedMesh, Mesh, MeshPhysicalMaterial,
  OrthographicCamera, PerspectiveCamera, Sphere, Vector3
} from '../src/engine/index.js';
import { neededForTransmission, transmissionBounds } from '../src/engine/transmission_bounds.js';

function glass(x = 0, z = -2, Type = Mesh) {
  const m = new MeshPhysicalMaterial({transmission:1, ior:1, boundTransmission:true});
  const o = new Type(new BufferGeometry(), m, 2);
  o.geometry.boundingBox = new Box3(new Vector3(-.1,-.1,-.1), new Vector3(.1,.1,.1));
  o.position.set(x, 0, z);
  o.updateMatrixWorld();
  return {o,m};
}
function opaque(x, y = 0, z = -4, radius = 0) {
  const o = new Mesh();
  o.geometry.boundingSphere = new Sphere(new Vector3(), radius);
  o.position.set(x, y, z);
  o.updateMatrixWorld();
  return {o};
}
const ortho = new OrthographicCamera(-1, 1, 1, -1, .1, 10);
const bounds = items => transmissionBounds(items, ortho, 1000, 1000, {});
const keep = (regions, item) => neededForTransmission(regions, [item], 0, 1);

test('separate panes leave the gap empty and retain a whole run when any member intersects', () => {
  const regions = bounds([glass(-.55), glass(.55)]);
  const items = [-.55, 0, .3, .55].map(x => opaque(x));
  assert.deepEqual(items.map(item => keep(regions, item)), [true, false, false, true]);
  assert.equal(neededForTransmission(regions, items, 1, 2), false);
  assert.equal(neededForTransmission(regions, items, 1, 3), true);
  items[1].o.frustumCulled = false;
  assert.equal(neededForTransmission(regions, items, 1, 2), true);
});

test('refraction and bilinear margins scale with the index of refraction and each target dimension', () => {
  const pane = glass();
  const project = () => transmissionBounds([pane], ortho, 200, 100, {});
  assert.equal(keep(project(), opaque(.15)), false);
  pane.m.ior = 2;
  const regions = project();
  // A .1 edge plus .055 refraction in NDC still needs the filter footprint.
  assert.equal(keep(regions, opaque(.15)), true);
  assert.equal(keep(regions, opaque(-.17)), true);
  assert.equal(keep(regions, opaque(.19)), false);
  assert.equal(keep(regions, opaque(0, .19)), true);
  assert.equal(keep(regions, opaque(0, -.21)), false);
});

test('perspective bounds follow camera motion, discard rear objects and fall back across the eye plane', () => {
  const camera = new PerspectiveCamera(90, 1, .1, 10), scratch = {};
  const project = (...items) => transmissionBounds(items, camera, 500, 500, scratch);
  const pane = glass(0, -1);
  assert.equal(keep(project(pane), opaque(0)), true);
  assert.equal(keep(project(pane), opaque(0,0,1)), false);
  camera.position.x = .6;
  camera.updateMatrixWorld();
  const moved = project(pane);
  assert.equal(keep(moved, opaque(0)), false);
  assert.equal(keep(moved, opaque(-1.8)), true);
  assert.equal(project(pane, glass(0, -.05)), null);
  assert.equal(project(glass(0, 1)), null);
});

test('mirrored nonuniform shear uses the projected radius, with conservative fallback for unknown bounds', () => {
  const regions = bounds([glass()]), item = opaque(.34, 0, -4, .1);
  // The x support is .1 * hypot(2, 1.7), greater than either column length times .1.
  item.o.matrixWorld.set(-2,1.7,0,.34, 0,.2,0,0, 0,0,1,-4, 0,0,0,1);
  assert.equal(keep(regions, item), true);
  item.o.matrixWorld.elements[12] = .4;
  assert.equal(keep(regions, item), false);
  item.o.geometry.boundingSphere = null;
  assert.equal(keep(regions, item), true);
});

test('a local capture box stays independent of camera culling and ordinary geometry bounds', () => {
  const regions = bounds([glass()]), item = opaque(.6, 0, -4, 2), {o} = item;
  o.geometry = new BoxGeometry(.04, 3, .04);
  o.geometry.computeBoundingSphere();
  assert.equal(keep(regions, item), true, 'sphere intersects the sampling region');
  const box = new Box3(new Vector3(-.02,-1.5,-.02), new Vector3(.02,1.5,.02));
  assert.equal(setTransmissionBox(o, box), true);
  box.makeEmpty();
  assert.equal(keep(regions, item), false, 'a tight box can reject a narrow object');
  assert.equal(o.geometry.boundingBox, null);
  o.frustumCulled = false;
  assert.equal(keep(regions, item), false);
  o.matrixWorld.set(-2,.6,0,.6, 0,.3,0,0, 0,0,2,-4, 0,0,0,1);
  assert.equal(keep(regions, item), true, 'shear moves an end into the region');
  o.matrixWorld.elements[12] = 1.5;
  assert.equal(keep(regions, item), false);
  o.matrixWorld.elements[3] = .02;
  assert.equal(keep(regions, item), true, 'projective transforms fall back');
  o.updateMatrixWorld(true);
  assert.equal(setTransmissionBox(o, null), false);
  assert.equal(keep(regions, item), true);
});

test('a capture box falls back on geometry, buffer, material or version changes', () => {
  const regions = bounds([glass()]);
  for (const change of [
    o => { o.geometry.attributes.position.needsUpdate = true; },
    o => { o.geometry.attributes.position.array = o.geometry.attributes.position.array.slice(); },
    o => { o.geometry.attributes.position = o.geometry.attributes.position.clone(); },
    o => { o.geometry = o.geometry.clone(); },
    o => { o.material = o.material.clone(); },
    o => { o.material.needsUpdate = true; },
    o => setTransmissionBox(o, new Box3()),
    o => setTransmissionBox(o, new Box3(new Vector3(-Infinity,0,0), new Vector3(1,1,1)))
  ]) {
    const item = opaque(.55), {o} = item;
    o.geometry = new BoxGeometry(.1, 1, .1);
    o.geometry.computeBoundingBox();
    o.frustumCulled = false;
    assert.equal(setTransmissionBox(o, o.geometry.boundingBox), true);
    assert.equal(keep(regions, item), false);
    change(o);
    assert.equal(keep(regions, item), true);
  }
  assert.equal(setTransmissionBox(new InstancedMesh(new BoxGeometry(), new MeshPhysicalMaterial(), 2),
    new Box3(new Vector3(), new Vector3(1,1,1))), false);
});

test('a box straddling the eye plane stays visible under an asymmetric projection', () => {
  const camera = new PerspectiveCamera(60, 1, .15, 20);
  camera.projectionMatrix.elements[8] = .2;
  const regions = transmissionBounds([glass(.2)],camera,512,400,{});
  const item = opaque(0,0,0), {o} = item;
  o.geometry = new BoxGeometry(.3,.1,1);
  o.geometry.computeBoundingBox();
  o.frustumCulled = false;
  assert.equal(setTransmissionBox(o, o.geometry.boundingBox), true);
  assert.equal(keep(regions, item), true);
  o.position.x = .9;
  o.updateMatrixWorld();
  assert.equal(keep(regions, item), false);
});

test('a single unbounded or customized pane disables the optimization for the whole capture', () => {
  for (const edit of [
    ({m}) => { m.boundTransmission = false; },
    ({m}) => { delete m.boundTransmission; },
    ({m}) => { m.onBeforeCompile = () => {}; },
    ({m}) => { m.ior = NaN; },
    ({m}) => { m.defines = {CUSTOM:1}; },
    ({o}) => { o.isMesh = false; },
    ({o}) => { o.geometry.boundingBox = null; }
  ]) {
    const pane = glass();
    edit(pane);
    assert.equal(bounds([glass(), pane]), null);
  }
  assert.equal(bounds([glass(0, -2, InstancedMesh)]), null);
  assert.equal(bounds(Array.from({length:9}, () => glass())), null);
});
