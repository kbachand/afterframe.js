import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DirectionalLight,Fog,Matrix4,OrthographicCamera,PerspectiveCamera,Scene} from '../src/engine/index.js';
import {clipPlanes,collectLighting} from '../src/engine/lighting.js';

test('per-view plane buffers match independent homogeneous clipping through camera changes', () => {
  const scratch = {}, camera = new OrthographicCamera(-4, 2, 2, -1, .1, 120);
  const initial = clipPlanes(camera), pooled = clipPlanes(camera, scratch), slots = pooled.slice();
  const saved = structuredClone(initial);
  assert.deepEqual(pooled, initial);
  assert.notEqual(initial[0], pooled[0]);
  for (const eye of [camera, new PerspectiveCamera(45, 1.5, .01, 600)]) {
    for (let i = 0; i < 12; i++) {
      eye.position.set(i * .4, 1, -i * .5);
      eye.rotation.y = i * .2;
      eye.zoom = .7 + i * .05;
      eye.updateProjectionMatrix();
      eye.updateMatrixWorld();
      const matrix = new Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse).elements;
      const actual = clipPlanes(eye, scratch);
      assert.equal(actual, pooled);
      actual.forEach((row, k) => {
        const sign = k < 3 ? 1 : -1, axis = k % 3;
        const expected = [0,4,8,12].map(n => matrix[n+3] + sign * matrix[n+axis]);
        assert.equal(row, slots[k]);
        assert.deepEqual(row, [...expected, Math.hypot(...expected.slice(0, 3))]);
      });
    }
  }
  assert.deepEqual(initial, saved);
});

test('reused light vectors refresh each pass without retaining removed lights or changing nested inputs', () => {
  const scene = new Scene(), camera = new PerspectiveCamera(), scratch = {};
  const renderer = {shadowMap:{enabled:false}, toneMappingExposure:1, getRenderTarget:() => null};
  const light = new DirectionalLight(0xffffff, 2);
  scene.fog = new Fog(0x443322, 1, 50);
  scene.add(light);
  const read = pool => collectLighting(scene, camera, renderer, null, pool);
  const first = read(scratch), other = read({});
  camera.position.set(2, 3, 4);
  camera.updateMatrixWorld();
  light.position.set(0,0,2);
  light.intensity = 3;
  scene.updateMatrixWorld();
  scene.fog.color.set(0xaaffcc);
  const moved = read(scratch), independent = read();
  for (const name of ['cameraPosition','fogColor','directionalLights[0].direction','directionalLights[0].color']) {
    assert.equal(moved.u[name], first.u[name]);
    assert.notEqual(moved.u[name], other.u[name]);
    assert.deepEqual(moved.u[name], independent.u[name]);
  }
  assert.equal(other.u.cameraPosition.x, 0);
  assert.equal(other.u['directionalLights[0].color'].r, 2);
  assert.notEqual(first.token, moved.token);
  scene.clear();
  scene.fog = null;
  const cleared = read(scratch);
  assert.equal(cleared.u['directionalLights[0].color'], undefined);
  assert.equal(cleared.u.fogColor, undefined);
});
