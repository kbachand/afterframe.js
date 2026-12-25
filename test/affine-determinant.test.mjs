import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix4 } from '../src/engine/math_core.js';

// General first-column expansion, including the translation cofactor.
// Compare the computed value exactly because its sign selects the front face.
function reference(a) {
  function minor(i, j, k) {
    return a[i+4] * (a[j+8] * a[k+12] - a[k+8] * a[j+12])
      + a[i+8] * (a[j+12] * a[k+4] - a[j+4] * a[k+12])
      + a[i+12] * (a[j+4] * a[k+8] - a[k+4] * a[j+8]);
  }
  return a[0] * minor(1,2,3) - a[1] * minor(0,2,3) + a[2] * minor(0,1,3) - a[3] * minor(0,1,2);
}

test('affine determinants keep the exact winding of nearly dependent columns', () => {
  // Expanding along the first row instead rounds this to a positive value.
  const m = new Matrix4().fromArray([
    -.2325638101901859, .23289815103635192, -.15479134232737124, 0,
    -.04008884634822607, .030921756522729993, .1769805052317679, 0,
    -.2726526565384119, .2638199075590819, .022189162904396625, 0,
    17, -5, 31, 1
  ]);
  assert.ok(m.determinant() < 0);
  assert.equal(m.determinant(), reference(m.elements));
  m.elements[0] *= -1;
  assert.equal(m.determinant(), reference(m.elements));
});

test('sheared, mirrored, singular and projective matrices agree with all four cofactors', () => {
  const matrix = new Matrix4(), a = matrix.elements;
  let state = 731;
  function sample() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 4294967296 - .5) * 13;
  }
  for (let i = 0; i < 4096; i++) {
    for (let k = 0; k < 16; k++) a[k] = sample();
    if (i % 4 !== 0) {
      a[3] = a[7] = a[11] = 0;
      a[15] = 1;
      if (i % 7 === 0) a.copyWithin(8, 4, 7);
    }
    assert.equal(matrix.determinant(), reference(a));
  }
  matrix.makePerspective(-1, 2, 1, -2, .1, Infinity);
  assert.equal(matrix.determinant(), reference(a));
});

test('exceptional products and signed zero keep the general expansion result', () => {
  const matrix = new Matrix4(), a = matrix.elements;
  for (const value of [-0, Number.MIN_VALUE, 1e-160, 1e120, Number.MAX_VALUE, Infinity, NaN]) {
    matrix.identity();
    a[5] = a[10] = a[12] = value;
    assert.equal(matrix.determinant(), reference(a));
  }
  matrix.identity();
  a[14] = Infinity;
  assert.ok(Number.isNaN(matrix.determinant()));
});
