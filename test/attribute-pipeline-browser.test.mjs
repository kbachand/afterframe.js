import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('prepared custom vectors and composed cameras match independent moving draws', {timeout: 60000}, async t => {
  const {chromium, firefox, webkit} = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = {chromium, edge: chromium, firefox, webkit};
  const browser = await engines[name].launch(name === 'edge' ? {channel: 'msedge'} : {});
  try {
    const page = await browser.newPage();
    const errors = [], origin = 'http://127.0.0.1:4192';
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/') return route.fulfill({body: '<!doctype html><title>Signal</title>', contentType: 'text/html'});
      if (!/^\/src\/(?:engine\/)?[a-z0-9_-]+\.m?js$/.test(url.pathname)) return route.abort();
      return route.fulfill({body: await readFile(new URL('..' + url.pathname, import.meta.url)), contentType: 'text/javascript'});
    });
    await page.goto(origin + '/');
    const rows = await page.evaluate(async () => {
      const A = await import('/src/engine/index.js');
      const {loadTimeline} = await import('/src/animation.mjs');
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 128;
      const renderer = new A.AfterframeRenderer({canvas, antialias: false});
      const gl = renderer.getContext(), scene = new A.Scene(), camera = new A.OrthographicCamera(-2, 2, 1, -1, .1, 25);
      const timeline = loadTimeline({version: 2, scene: 'changes', duration_ms: 1000, tracks: {
        x: [{at: 0, value: 0, ease: 'linear'}, {at: 1000, value: 1, ease: 'linear'}]
      }, fibers: [{slot: 'signal', track: 'x'}]});
      const graph = A.compileVectorGraph(timeline, {
        sheen: {op: 'mix', args: [[1, 0, .25], [0, 1, .25], 'signal']}
      });
      function batch(precomposeCamera) {
        const g = new A.PlaneGeometry(.625, .625);
        const colors = new A.InstancedBufferAttribute(new Float32Array(12).fill(.375), 3);
        g.setAttribute('tint', colors);
        const gain = {value: 0};
        const material = new A.ShaderMaterial({
          precomposeCamera, uniforms: {gain},
          vertexShader: 'in vec3 tint; out vec3 vTint; void main(){vTint=tint;gl_Position=(projectionMatrix * viewMatrix)*(instanceMatrix * vec4(position,1.));}',
          fragmentShader: 'in vec3 vTint; uniform float gain; void main(){gl_FragColor=vec4(vTint*(.5+.5*gain),1.);}'
        });
        const mesh = new A.InstancedMesh(g, material, 4);
        for (let i = 0; i < 4; i++) mesh.setMatrixAt(i, new A.Matrix4().makeTranslation(i - 1.5, 0, 0));
        return {mesh, colors, gain};
      }
      const a = batch(true), b = batch(false);
      b.mesh.material.affineInstances = false;
      const link = A.createNodeFiber(graph, {sheen: {attribute: a.colors, index: 2}, signal: {cell: a.gain}});
      camera.position.z = 4;
      scene.add(a.mesh, b.mesh);
      await renderer.compileAsync(scene, camera);
      const warm = [...renderer.prepareVertexSteps(scene, camera)].length;
      const snapshots = renderer.info.programs.map(p => p.getUniforms().map(input => input.name));
      if (warm !== 2 || renderer.info.render.calls || !snapshots.some(u => u.includes('afClipFromWorld')) ||
          !snapshots.some(u => u.includes('projectionMatrix') && u.includes('viewMatrix'))) throw Error('Expected two camera paths');
      const uploads = [], sub = gl.bufferSubData;
      gl.bufferSubData = function(target, offset, data, start = 0, count = data.length) {
        uploads.push([offset, count]); return sub.apply(this, arguments);
      };
      function draw(first) {
        a.mesh.visible = first;
        b.mesh.visible = !first;
        renderer.render(scene, camera);
        const bytes = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
      }
      const results = [];
      for (const ms of [0, 250, 750, 750, 125, 1000]) {
        const x = ms / 1000;
        camera.position.x = x * .125;
        camera.position.y = .125 - x / 4;
        camera.zoom = 1 - x / 8;
        camera.updateProjectionMatrix();
        link.sample(ms);
        uploads.length = 0;
        const actual = draw(true), changes = uploads.slice();
        b.gain.value = x;
        b.colors.setXYZ(2, 1 - x, x, .25);
        b.colors.needsUpdate = true;
        const expected = draw(false);
        let different = 0, lit = 0;
        for (let i = 0; i < actual.length; i++) {
          if (actual[i] !== expected[i]) different++;
          if ((i & 3) === 2 && actual[i]) lit++;
        }
        results.push({ms, different, lit, changes, error: gl.getError()});
      }
      // Verify both the linked GLSL type and the actual image as the same
      // instance becomes projective, then returns to an affine transform.
      for (const w of [1, 1.25, 1]) {
        for (const {mesh} of [a, b]) {
          mesh.instanceMatrix.array[15] = w;
          mesh.instanceMatrix.needsUpdate = true;
        }
        const actual = draw(true);
        const program = gl.getParameter(gl.CURRENT_PROGRAM);
        const inputs = Array.from({length: gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES)},
          (_, i) => gl.getActiveAttrib(program, i));
        const matrix = inputs.find(input => input.name === 'instanceMatrix');
        if (matrix?.type !== (w === 1 ? gl.FLOAT_MAT4x3 : gl.FLOAT_MAT4)) throw Error('Unexpected instance input');
        const reference = draw(false);
        if (actual.some((v, i) => v !== reference[i])) throw Error('Instance layout changed the image');
      }
      // Change the parent independently of the instance stream. Compare
      // the specialized matrix product with the full opt-out shader.
      for (const {mesh} of [a, b]) {
        mesh.material.vertexShader = mesh.material.vertexShader.replace('instanceMatrix *', 'modelMatrix * instanceMatrix *');
        mesh.material.precomposeCamera = false;
        mesh.material.needsUpdate = true;
        mesh.matrixAutoUpdate = false;
      }
      for (const shear of [0, .125, 0]) {
        for (const {mesh} of [a, b]) {
          mesh.matrix.makeTranslation(.125, .25, 0);
          mesh.matrix.elements[3] = shear;
          mesh.matrixWorldNeedsUpdate = true;
        }
        const actual = draw(true), reference = draw(false);
        if (!reference.some((v, i) => (i & 3) === 2 && v) || actual.some((v, i) => v !== reference[i])) {
          throw Error('Parent transform changed the instance image');
        }
      }
      // A basic replacement follows the same composition rules as a shader
      // material. Alternate it with the stock and opt-out paths on one mesh.
      const panel = new A.Mesh(new A.PlaneGeometry(1, 1), new A.MeshBasicMaterial());
      const single = new A.Scene();
      single.add(panel);
      const basic = panel.material;
      const capture = () => {
        renderer.render(single, camera);
        if (renderer.info.render.calls !== 1) throw Error('Expected one opaque draw');
        const bytes = new Uint8Array(canvas.width * canvas.height * 4);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
        return bytes;
      };
      const stock = capture();
      basic.alphaTest = .25;
      if (!stock.some(x => x) || capture().some((x, i) => stock[i] !== x)) throw Error('Stock coverage mismatch');
      basic.alphaTest = 0;
      basic.onBeforeCompile = shader => {
        shader.vertexShader = 'void main(){gl_Position=(projectionMatrix * viewMatrix)*vec4(position,1.);}';
        shader.fragmentShader = 'void main(){gl_FragColor=vec4(.75,1.,.25,1.);}';
      };
      basic.needsUpdate = true;
      const composed = capture();
      if (!renderer.info.programs.at(-1).getUniforms().some(u => u.name === 'afClipFromWorld')) {
        throw Error('Expected a composed camera for the replacement vertex stage');
      }
      basic.precomposeCamera = false;
      if (capture().some((x, i) => composed[i] !== x)) throw Error('Camera composition mismatch');
      const monitor = A.createFrameFeedback(gl, {sampleEvery: 4, targetMs: 20});
      // Use real RAF timestamps for the driver. Supply elapsed time to the
      // controller independently of the monitor's wall-clock CPU sample.
      for (let i = 0; i < 41; i++) {
        const time = await new Promise(requestAnimationFrame);
        monitor.begin(time);
        try { renderer.render(scene, camera); } finally { monitor.end(); }
      }
      const readings = monitor.signals.sample(0);
      monitor.dispose();
      // Switch the final row mid-sequence and restore it on the same
      // program. Compare every pixel against the regular mat4 path.
      const shader = new A.ShaderMaterial({
        vertexShader: 'void main(){vec4 p=modelMatrix*vec4(position,1.);gl_Position=projectionMatrix*(viewMatrix*p);}',
        fragmentShader: 'void main(){gl_FragColor=vec4(.5,.7,.2,1.);}'
      });
      panel.material = shader;
      panel.matrixAutoUpdate = false;
      panel.frustumCulled = false;
      const locations = new Set(), writes = [];
      const locate = gl.getUniformLocation, upload = gl.uniform4fv;
      gl.getUniformLocation = function(program, name) {
        const location = locate.call(this, program, name);
        if (name.startsWith('afModelRows')) locations.add(location);
        return location;
      };
      gl.uniform4fv = function(...args) {
        if (locations.has(args[0])) writes.push(args[3]);
        return upload.apply(this, args);
      };
      for (const [x, projection] of [[0,0],[.25,0],[-.5,.25],[.25,0]]) {
        panel.matrix.makeTranslation(x,0,0);
        panel.matrix.elements[3] = projection;
        panel.matrixWorldNeedsUpdate = true;
        shader.packModelRows = false;
        const reference = capture();
        shader.packModelRows = true;
        if (!reference.some((v,i)=>v && !(i%4)) || capture().some((v,i)=>v!==reference[i])) {
          throw Error('Model row upload changed the image');
        }
      }
      gl.getUniformLocation = locate;
      gl.uniform4fv = upload;
      if (writes.join(',') !== '16,4,16,16') throw Error('Unexpected model uploads ' + writes);
      shader.packModelRows = false;
      for (const skew of [0,.25,0]) {
        camera.projectionMatrix.elements[4] = skew;
        shader.precomposeCamera = false;
        const regular = capture();
        shader.precomposeCamera = true;
        if (capture().some((v,i)=>v!==regular[i])) throw Error('Camera layout change altered the image');
      }
      const error = gl.getError();
      const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
      const idle = !ext || !gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY);
      link.dispose();
      renderer.dispose();
      return {results, readings, error, idle};
    });
    t.diagnostic(JSON.stringify(rows));
    assert.equal(rows.error, 0);
    assert.equal(rows.idle, true);
    assert(rows.readings.frameMs >= 0 && rows.readings.cpuMs >= 0);
    if (rows.readings.gpuValid) assert(rows.readings.gpuMs > 0);
    for (const [i, row] of rows.results.entries()) {
      assert.equal(row.error, 0);
      assert.equal(row.different, 0);
      assert(row.lit > 4000);
      if (row.ms === rows.results[i - 1]?.ms) assert.deepEqual(row.changes, []);
      else assert.deepEqual(row.changes, [[24, i === 0 ? 3 : 2]]);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
