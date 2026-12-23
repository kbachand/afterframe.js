import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {readFile} from 'node:fs/promises';
import {
  BoxGeometry, Color, Group, InstancedBufferAttribute, InstancedMesh, Matrix4,
  MeshBasicMaterial, MeshPhysicalMaterial, OrthographicCamera, Raycaster, Sphere,
  Vector3, partitionInstances
} from '../src/engine/index.js';
import {clipPlanes, culled} from '../src/engine/lighting.js';

function row(xs) {
  const source = new InstancedMesh(new BoxGeometry(), new MeshPhysicalMaterial(), xs.length);
  for (const [i, x] of xs.entries()) {
    source.setMatrixAt(i, new Matrix4().makeTranslation(x, 0, 0));
    source.setColorAt(i, new Color().setRGB(i / xs.length, .33, .77));
  }
  return source;
}

test('negative cells, boundaries, occupancy caps and the active count keep stable source IDs', () => {
  const mesh = row([0, -.25, 1, -2, 2, 1.5, 50]);
  mesh.count--;
  mesh.layers.set(3);
  mesh.renderOrder = 14;
  mesh.castShadow = mesh.receiveShadow = true;
  const group = partitionInstances(mesh, {cellSize: 2, maxInstancesPerCell: 2});
  assert(group.isGroup);
  assert.deepEqual(group.children.map(cell => Array.from({length: cell.count}, (_, i) => group.sourceId(cell, i))),
    [[0, 2], [1, 3], [4], [5]]);
  for (const cell of group.children) {
    assert.equal(cell.geometry, mesh.geometry);
    assert.equal(cell.material, mesh.material);
    assert.equal(cell.layers.mask, mesh.layers.mask);
    assert.equal(cell.renderOrder, 14);
    assert(cell.castShadow && cell.receiveShadow);
    for (let i = 0; i < cell.count; i++) {
      const id = group.sourceId(cell, i);
      for (const key of ['instanceMatrix', 'instanceColor']) {
        const stride = cell[key].itemSize;
        assert.deepEqual(cell[key].array.slice(i * stride, (i + 1) * stride),
          mesh[key].array.slice(id * stride, (id + 1) * stride));
      }
    }
    assert.equal(group.sourceId(cell, cell.count), undefined);
    assert.equal(group.sourceId(cell, -1), undefined);
  }
  assert.equal(group.sourceId(mesh, 0), undefined);
  mesh.setMatrixAt(0, new Matrix4().makeTranslation(1, 2, 3));
  mesh.setColorAt(0, new Color(0));
  assert.equal(group.children[0].instanceMatrix.getComponent(0, 12), 0);
  assert(group.children[0].instanceColor.getY(0) > 0);
  assert.equal(partitionInstances(row([]), {cellSize: 2}).children.length, 0);
});

test('local transforms and manual matrices stay on the root, and picks recover original IDs', () => {
  for (const manual of [false, true]) {
    const parent = new Group(), mesh = row([-4, 9, 0, 3]);
    mesh.instanceColor = null;
    mesh.position.set(1, 2, -3);
    mesh.rotation.set(.12, .02, .01, 'YXZ');
    mesh.scale.set(1, 1.5, .7);
    if (manual) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.makeTranslation(-3, 1, 1);
    }
    parent.add(mesh);
    const cells = partitionInstances(mesh, {cellSize: 5});
    assert.equal(mesh.parent, parent);
    assert.equal(cells.parent, null);
    parent.position.set(14, -3, 2);
    parent.add(cells);
    parent.updateMatrixWorld();
    for (const cell of cells.children) {
      assert.deepEqual(cell.matrixWorld.elements, mesh.matrixWorld.elements);
      assert.equal(cell.instanceColor, null);
    }
    const origin = new Vector3(0, 0, 10).applyMatrix4(mesh.matrixWorld);
    const direction = new Vector3(0, 0, -1).transformDirection(mesh.matrixWorld);
    const picker = new Raycaster(origin, direction);
    const hit = picker.intersectObject(cells)[0];
    assert.equal(cells.sourceId(hit.object, hit.instanceId), 2);
    assert.equal(hit.distance, picker.intersectObject(mesh)[0].distance);
  }
});

test('bounds span complete geometry under rotation, large offsets, shear and nested scales', () => {
  const source = row([0, 0]);
  source.geometry.translate(6, 0, 0);
  source.geometry.boundingBox = null;
  source.geometry.boundingSphere = new Sphere(new Vector3(), .001);
  source.setMatrixAt(0, new Matrix4().makeScale(3, 3, 1).setPosition(-17, 0, 0));
  const skew = new Matrix4().makeRotationX(.2).setPosition(27, 2, -3);
  skew.elements[4] = 1.4;
  source.setMatrixAt(1, skew);
  const cells = partitionInstances(source, {cellSize: 1});
  assert.equal(source.geometry.boundingBox, null);
  const camera = new OrthographicCamera(-.2, .2, .2, -.2, .1, 20);
  camera.position.z = 5;
  camera.updateMatrixWorld();
  cells.updateMatrixWorld();
  assert.deepEqual(cells.children.map(cell => culled(cell, clipPlanes(camera))), [false, true]);
  const parent = new Group();
  parent.scale.set(3.1, .8, .3);
  cells.rotation.set(-.4, .85, .1);
  parent.add(cells);
  parent.updateMatrixWorld();
  for (const cell of cells.children) {
    const sphere = cell.boundingSphere.clone().applyMatrix4(cell.matrixWorld);
    const matrix = new Matrix4(), pos = source.geometry.attributes.position;
    cell.getMatrixAt(0, matrix);
    for (let i = 0; i < pos.count; i++) {
      const p = new Vector3().fromBufferAttribute(pos, i).applyMatrix4(matrix);
      assert(cell.boundingBox.containsPoint(p));
      assert(sphere.containsPoint(p.applyMatrix4(cell.matrixWorld)));
    }
  }
});

test('dispose releases each cell once without touching its source, geometry or material', () => {
  const mesh = row([0, 2]);
  const cells = partitionInstances(mesh, {cellSize: 1});
  const parent = new Group().add(mesh, cells);
  const owned = [...cells.children];
  let released = 0;
  for (const item of owned) item.addEventListener('dispose', () => released++);
  for (const item of [mesh, mesh.geometry, mesh.material]) {
    item.addEventListener('dispose', () => assert.fail('Borrowed object was disposed'));
  }
  cells.dispose();
  cells.dispose();
  assert.equal(released, 2);
  assert.equal(cells.sourceId(owned[0], 0), undefined);
  assert.equal(cells.children.length, 0);
  assert.deepEqual(parent.children, [mesh]);
});

test('invalid grids and inputs that cannot be reproduced are rejected before use', () => {
  const mesh = row([0, 1]);
  for (const v of [0, -1, NaN, Infinity, '3', undefined]) {
    assert.throws(() => partitionInstances(mesh, {cellSize: v}), RangeError);
  }
  for (const v of [0, 1.5, '2', NaN]) {
    assert.throws(() => partitionInstances(mesh, {cellSize: 2, maxInstancesPerCell: v}), RangeError);
  }
  for (const change of [
    m => m.add(new Group()), m => m.material.transparent = true, m => m.material.transmission = .3,
    m => m.material.depthWrite = false, m => m.material = [new MeshBasicMaterial()],
    m => m.material.onBeforeCompile = () => {}, m => m.onBeforeRender = () => {},
    m => m.count++, m => m.instanceMatrix.array[3] = 2, m => m.instanceMatrix.array[5] = NaN,
    m => m.geometry.setAttribute('speed', new InstancedBufferAttribute(new Float32Array(2), 1))
  ]) {
    const invalid = row([0, 1]);
    change(invalid);
    assert.throws(() => partitionInstances(invalid, {cellSize: 1}));
  }
});

test('Port Meridian allocates separate packed camera views lazily and reuses and releases both', async () => {
  const {createCity} = await import('../examples/instance-cells/city.js');
  const city = createCity(), packed = new Set(), passes = [];
  let released = 0;
  const renderer = {
    profile:{maxWidth:4096, maxHeight:4096, maxSamples:4, pixelBudget:4147200},
    info:{}, getContext:() => ({drawingBufferWidth:980, drawingBufferHeight:505}),
    getRenderTarget:() => null, setRenderTarget() {},
    render(scene, camera) {
      scene.updateMatrixWorld();
      camera.updateWorldMatrix(true, false);
      const planes = clipPlanes(camera), visible = [];
      let calls = 0, triangles = 0;
      scene.traverseVisible(mesh => {
        if (!mesh.isMesh || culled(mesh, planes) || mesh.count === 0) return;
        calls++;
        triangles += mesh.geometry.index.count / 3 * (mesh.count ?? 1);
        if (!mesh.isInstancedMesh || mesh.material.transparent || mesh.frustumCulled) return;
        visible.push(mesh);
        if (!packed.has(mesh)) {
          packed.add(mesh);
          mesh.addEventListener('dispose', () => released++);
        }
      });
      if (visible.length) passes.push(visible);
      this.info.render = {calls, triangles};
    }
  };
  city.frame('harbor', 980 / 505);
  const normal = city.draw(renderer, 'cells');
  assert.equal(packed.size, 0);
  const first = city.draw(renderer, 'packed');
  assert.equal(first.calls, 9);
  assert(first.triangles > 0 && first.triangles < normal.triangles);
  assert.equal(packed.size, 6);
  assert.deepEqual(passes.map(p => p.length), [3, 3]);
  const versions = [...packed].map(mesh => mesh.instanceMatrix.version);
  assert.deepEqual(city.draw(renderer, 'packed'), first);
  assert.deepEqual([...packed].map(mesh => mesh.instanceMatrix.version), versions);
  assert.deepEqual(city.draw(renderer, 'cells'), normal);
  city.frame('crossing', 390 / 544);
  assert(city.draw(renderer, 'packed').triangles < city.draw(renderer, 'cells').triangles);
  assert.equal(packed.size, 6);
  city.dispose();
  assert.equal(released, 6);
  for (const mesh of packed) assert.equal(mesh.parent, null);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('Port Meridian preserves WebGL pixels, including after resize and context restoration',
  {timeout: 60000}, async t => {
    const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
    const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
    const engines = {chromium, edge: chromium, firefox, webkit};
    assert(Object.hasOwn(engines, name));
    const browser = await engines[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
    try {
      const page = await browser.newPage({viewport: {width: 980, height: 700}});
      const failures = [];
      page.on('pageerror', err => failures.push(err.message));
      page.on('console', msg => { if (msg.type() === 'error') failures.push(msg.text()); });
      await page.route('**/*', async route => {
        const {pathname, origin} = new URL(route.request().url());
        if (origin !== 'http://127.0.0.1:4180' ||
            !/^\/(examples\/instance-cells\/(index\.html|main\.js|city\.js|bridge\.js|sky\.js|harbor\.js|quays\.js)|src\/(engine\/)?[\w-]+\.m?js)$/.test(pathname)) {
          return route.abort();
        }
        let body = await readFile(new URL('..' + pathname, import.meta.url), 'utf8');
        if (pathname.endsWith('/main.js')) body = body.replace('  mountCity();', '  window.port = mountCity();');
        return route.fulfill({body, contentType: pathname.endsWith('.html') ? 'text/html' : 'text/javascript'});
      });
      await page.goto('http://127.0.0.1:4180/examples/instance-cells/index.html');
      assert.deepEqual(failures, []);
      async function measure(view) {
        await page.click('[data-view="' + view + '"]');
        const stats = await page.evaluate(() => {
          const {a, b, packed, width, height, changed, packedChanged, error} = window.port.compare();
          const colors = new Set(a.pixels);
          return {width, height, changed, packedChanged, error, colors: colors.size,
            calls: [a.calls, b.calls, packed.calls], triangles: [a.triangles, b.triangles, packed.triangles]};
        });
        t.diagnostic(view + ' ' + JSON.stringify(stats));
        assert.equal(stats.error, 0);
        assert.equal(stats.changed, 0);
        assert.equal(stats.packedChanged, 0);
        assert(stats.triangles[2] > 0 && stats.triangles[2] <= stats.triangles[1]);
        if (view !== 'wide') assert(stats.triangles[2] < stats.triangles[1]);
        assert.equal(stats.calls[2], 9);
        if(process.env.AFTERFRAME_REPORT_CELLS) console.log(view, JSON.stringify(stats));
        assert(stats.colors > 100);
        assert.equal(stats.calls[0], 9);
        assert(stats.calls[1] > stats.calls[0]);
        if (view === 'wide') assert.equal(stats.triangles[0], stats.triangles[1]);
        else assert(stats.triangles[1] < stats.triangles[0] * .8);
        return stats;
      }
      assert.equal(await page.getAttribute('[data-mode="cells"]', 'aria-pressed'), 'true');
      await measure('harbor');
      await measure('crossing');
      await measure('wide');
      await page.click('[data-mode="batch"]');
      assert.equal(await page.textContent('#calls'), '9');
      await page.click('#compare');
      assert.match(await page.textContent('#result'), /^0 of /);
      await page.click('[data-mode="cells"]');
      await page.click('[data-mode="packed"]');
      assert.equal(await page.getAttribute('[data-mode="packed"]', 'aria-pressed'), 'true');
      assert.equal(await page.textContent('#calls'), '9');
      await page.setViewportSize({width: 390, height: 844});
      await page.waitForFunction(() => document.querySelector('canvas').width === 390);
      const mobile = await measure('harbor');
      assert.equal(await page.textContent('#calls'), '9');
      const restored = await page.evaluate(async () => {
        const {renderer} = window.port;
        const ext = renderer.getContext().getExtension('WEBGL_lose_context');
        if (!ext) return false;
        const wait = name => new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Timed out awaiting ' + name)), 10000);
          renderer.domElement.addEventListener(name, () => {
            clearTimeout(timeout);
            resolve();
          }, {once: true});
        });
        const lost = wait('webglcontextlost');
        ext.loseContext();
        await lost;
        const ready = wait('webglcontextrestored');
        await new Promise(resolve => setTimeout(resolve, 60));
        ext.restoreContext();
        await ready;
        return true;
      });
      if (restored) {
        assert.deepEqual(await measure('harbor'), mobile);
        assert.equal(await page.getAttribute('[data-mode="packed"]', 'aria-pressed'), 'true');
        assert.equal(await page.textContent('#calls'), '9');
      }
      assert.deepEqual(failures, []);
    } finally {
      await browser.close();
    }
  });
