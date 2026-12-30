import test from 'node:test';
import assert from 'node:assert/strict';
import {IcosphereGeometry, PointLight, SpotLight, Scene, PerspectiveCamera, Vector3} from '../src/engine/index.js';
import {collectLighting} from '../src/engine/lighting.js';

test('each subdivided sphere is closed, indexed, outward-facing and smooth at shared vertices', () => {
  for (let level = 0; level <= 4; level++) {
    const mesh = new IcosphereGeometry(.37, level);
    const {position, normal} = mesh.attributes;
    assert.equal(position.count, 10 * 4 ** level + 2);
    assert.equal(mesh.index.count, 60 * 4 ** level);
    assert.equal(mesh.attributes.uv, undefined);
    const points = Array.from({length: position.count}, (_, i) => {
      const p = new Vector3().fromBufferAttribute(position, i);
      const n = new Vector3().fromBufferAttribute(normal, i);
      assert.ok(Math.abs(n.length() - 1) < 1e-6);
      assert.ok(p.distanceTo(n.multiplyScalar(.37)) < 1e-6);
      return p;
    });
    const edges = new Map();
    for (let i = 0; i < mesh.index.count; i += 3) {
      const [a,b,c] = mesh.index.array.subarray(i,i+3);
      const first = points[a], cross = points[b].clone().sub(first).cross(points[c].clone().sub(first));
      assert.ok(cross.dot(first) > 0);
      for (const [u,v] of [[a,b],[b,c],[c,a]]) {
        const edge = Math.min(u,v) * position.count + Math.max(u,v);
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
    assert.equal(edges.size, 30 * 4 ** level);
    for (const count of edges.values()) assert.equal(count, 2);
  }
  assert.ok(new IcosphereGeometry(1,7).index.array instanceof Uint32Array);
  for (const n of [9,-1,1.5,NaN]) assert.throws(() => new IcosphereGeometry(1,n), RangeError);
  assert.throws(() => new IcosphereGeometry(0), RangeError);
});

test('finite point lights retain cutoff and share the same program until the last emitter is removed', () => {
  const renderer = {getRenderTarget: () => null, shadowMap: {enabled: false}};
  const camera = new PerspectiveCamera(), scene = new Scene(), scratch = {};
  const point = new PointLight(0xff9966, 2, 3, 2), spot = new SpotLight();
  scene.add(point, spot);
  const pass = () => collectLighting(scene, camera, renderer, null, scratch);
  const original = pass(), angle = original.u.afSpread[1];
  point.sourceRadius = .25;
  const wide = pass();
  assert.notEqual(wide.key, original.key);
  assert.equal(wide.u.afLamps[3], 3);
  assert.equal(wide.u.afSpread[0], .25 ** 2 / 4);
  assert.equal(wide.u.afSpread[1], angle);
  assert.equal(wide.u.afCone[3], -2);
  assert.equal(point.clone().sourceRadius, .25);
  point.sourceRadius = .125;
  assert.equal(pass().key, wide.key);
  for (const invalid of [0,-1,NaN,Infinity]) {
    point.sourceRadius = invalid;
    const ordinary = pass();
    assert.equal(ordinary.key, original.key);
    assert.equal(ordinary.u.afSpread[0], 0);
    assert.equal(ordinary.u.afCone[3], -1);
  }
});
