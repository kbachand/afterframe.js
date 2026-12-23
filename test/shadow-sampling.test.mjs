import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { shadowCompareGLSL } from '../src/engine/shaders.js';

// Resolve integer addresses independently of the GPU's normalized UV math.
function address(i, size, mode) {
  if (mode === 'CLAMP_TO_EDGE') return Math.max(0, Math.min(size - 1, i));
  const period = mode === 'REPEAT' ? size : size * 2;
  const wrapped = ((i % period) + period) % period;
  return wrapped < size ? wrapped : period - 1 - wrapped;
}

function reference({ width, height, depths }, [wrapS, wrapT], func, [u, v, z]) {
  const x = u * width - .5, y = v * height - .5;
  let result = 0;
  for (let j = Math.floor(y); j <= Math.floor(y) + 1; j++) {
    for (let i = Math.floor(x); i <= Math.floor(x) + 1; i++) {
      const index = address(j, height, wrapT) * width + address(i, width, wrapS);
      const depth = depths[index];
      const passes = func === 'LEQUAL' ? z <= depth : z > depth;
      if (passes) result += (1 - Math.abs(x - i)) * (1 - Math.abs(y - j));
    }
  }
  return result;
}

const wraps = [
  ['CLAMP_TO_EDGE', 'CLAMP_TO_EDGE'],
  ['REPEAT', 'MIRRORED_REPEAT'],
  ['MIRRORED_REPEAT', 'REPEAT']
];
const comparisons = ['LEQUAL', 'GREATER'];

test('the shadow oracle interpolates comparisons and handles ties and borders', () => {
  const map = {width: 2, height: 2, depths: [.5, .125, 0, 1]};
  assert.equal(reference(map, wraps[0], 'LEQUAL', [.5, .5, .5]), .5);
  assert.equal(reference(map, wraps[0], 'GREATER', [.25, .25, .5]), 0);
  assert.equal(reference(map, wraps[0], 'LEQUAL', [0, .25, .5]), 1);
  assert.equal(reference(map, wraps[1], 'LEQUAL', [0, .25, .5]), .5);
  assert.equal(reference(map, wraps[2], 'LEQUAL', [0, .25, .5]), 1);
  assert.equal(reference(map, wraps[0], 'LEQUAL', [.375, .25, .5]), .75);
});

const root = process.env.AFTERFRAME_PLAYWRIGHT_ROOT;
if (root) test('WebGL shadow helper matches the independent bilinear oracle', { timeout: 60000 }, async () => {
  const { chromium, firefox, webkit } = createRequire(resolve(root, 'package.json'))('playwright');
  const name = process.env.AFTERFRAME_BROWSER ?? 'chromium';
  const engines = { chromium, edge: chromium, firefox, webkit };
  assert(Object.hasOwn(engines, name));
  const browser = await engines[name].launch(name === 'edge' ? { channel: 'msedge' } : {});
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' || /depth texture comparison|deprecated/i.test(m.text())) errors.push(m.text());
    });
    // Dyadic coordinates keep all weights exact. D32F covers exact interior
    // ties. Fixed-point samples stay away from interior quantization boundaries.
    const maps = [[4, 4, true], [7, 3, false], [1, 7, true]].map(([width, height, floating]) => {
      const levels = floating ? [0, .125, .375, .5, .75, 1, .875, .25, .625]
        : [0, 3/16, 5/16, 7/16, 9/16, 1, 13/16, 15/16, 1/16];
      const depths = Array.from({length: width * height}, (_, i) => levels[(i * 5 + Math.floor(i / width)) % levels.length]);
      return {width, height, floating, depths};
    });
    const probes = [];
    for (const u of [-1.0625, -.25, -.0625, 0, .125, .28125, .5, .78125, .9375, 1, 1.125, 2.125])
      for (const v of [-.3125, -.03125, 0, .125, .25, .5625, .8125, 1, 1.125])
        for (const z of [0, .125, .5 - 1/4096, .5, .5 + 1/4096, .6875, .875, 1]) probes.push([u, v, z]);

    const rows = await page.evaluate(({ helper, maps, probes, wraps, comparisons }) => {
      const gl = document.createElement('canvas').getContext('webgl2', {antialias: false});
      if (!gl) throw Error('A WebGL 2 context is required');
      const program = gl.createProgram();
      function attach(type, source) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, '#version 300 es\nprecision highp float;\nprecision highp int;\n' + source);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      attach(gl.VERTEX_SHADER, [
        'layout(location=0) in vec3 probe;',
        'flat out vec3 sampleAt;',
        'uniform float count;',
        'void main(){',
        '  sampleAt=probe;',
        '  gl_PointSize=1.;',
        '  gl_Position=vec4(2.*(float(gl_VertexID)+.5)/count-1.,0.,0.,1.);',
        '}'
      ].join('\n'));
      attach(gl.FRAGMENT_SHADER, [
        'precision highp sampler2DShadow;',
        'uniform sampler2DShadow atlas;',
        'flat in vec3 sampleAt;',
        'out uvec4 result;',
        helper,
        'void main(){result=uvec4(floatBitsToUint(afShadowLinear(atlas,sampleAt)),1u,0u,0u);}'
      ].join('\n'));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);
      gl.uniform1f(gl.getUniformLocation(program, 'count'), probes.length);
      gl.uniform1i(gl.getUniformLocation(program, 'atlas'), 0);
      const vertices = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(probes.flat()), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);

      // Preserve float bits without an optional floating-point color extension.
      const target = gl.createTexture(), framebuffer = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, target);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, probes.length, 1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('Incomplete oracle target');
      gl.viewport(0, 0, probes.length, 1);
      const bits = new Uint32Array(probes.length * 4), values = new Float32Array(bits.buffer);
      const atlas = gl.createTexture(), rows = [];
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      const parameter = (key, value) => gl.texParameteri(gl.TEXTURE_2D, key, value);
      parameter(gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      parameter(gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      parameter(gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      for (const {width, height, floating, depths} of maps) {
        gl.texImage2D(gl.TEXTURE_2D, 0, floating ? gl.DEPTH_COMPONENT32F : gl.DEPTH_COMPONENT24,
          width, height, 0, gl.DEPTH_COMPONENT, floating ? gl.FLOAT : gl.UNSIGNED_INT,
          floating ? new Float32Array(depths) : Uint32Array.from(depths, x => Math.round(x * 0xffffffff)));
        for (const [s, t] of wraps) for (const func of comparisons) {
          parameter(gl.TEXTURE_WRAP_S, gl[s]);
          parameter(gl.TEXTURE_WRAP_T, gl[t]);
          parameter(gl.TEXTURE_COMPARE_FUNC, gl[func]);
          gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array(4));
          gl.drawArrays(gl.POINTS, 0, probes.length);
          gl.readPixels(0, 0, probes.length, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits);
          const error = gl.getError();
          if (error || gl.isContextLost()) throw Error('WebGL shadow readback failed: ' + error);
          rows.push(probes.map((_, i) => {
            if (bits[4*i+1] !== 1) throw Error('Missing rendered probe ' + i);
            return values[4*i];
          }));
        }
      }
      gl.deleteBuffer(vertices);
      gl.deleteTexture(atlas);
      gl.deleteTexture(target);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteProgram(program);
      return rows;
    }, {helper: shadowCompareGLSL, maps, probes, wraps, comparisons});
    assert.deepEqual(errors, []);
    assert.equal(rows.length, maps.length * wraps.length * comparisons.length);
    let row = 0;
    for (const map of maps) for (const wrap of wraps) for (const func of comparisons) {
      const actual = rows[row++];
      assert.equal(actual.length, probes.length);
      for (const [i, probe] of probes.entries()) {
        const expected = reference(map, wrap, func, probe);
        assert.equal(actual[i], expected, [map.width, map.height, ...wrap, func, ...probe].join(' '));
      }
    }
  } finally {
    await browser.close();
  }
});
