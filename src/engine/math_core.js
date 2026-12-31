// Right-handed world space. Vectors are columns and matrices store contiguous
// columns, so buffers can be uploaded to WebGL without transposition.
const clamp = (x, min, max) => Math.max(min, Math.min(x, max));
const radians = Math.PI / 180, degrees = 180 / Math.PI;
const modulo = (value, period) => (value % period + period) % period;
const interval = (x, lo, hi) => x <= lo ? 0 : x >= hi ? 1 : (x - lo) / (hi - lo);
let sequence = 0;

export const MathUtils = {
  DEG2RAD: radians, RAD2DEG: degrees, clamp, euclideanModulo: modulo,
  degToRad: angle => angle * radians, radToDeg: angle => angle * degrees,
  lerp: (a, b, t) => (1 - t) * a + t * b,
  smoothstep(x, lo, hi) { const t = interval(x, lo, hi); return t * t * (3 - 2 * t); },
  smootherstep(x, lo, hi) { const t = interval(x, lo, hi); return t * t * t * (t * (6 * t - 15) + 10); },
  generateUUID() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    // Scene-local identity on non-secure preview origins.
    return '00000000-0000-4000-8000-' + (++sequence).toString(16).padStart(12, '0');
  }
};

// Shared length operations call the concrete vector's arithmetic so all
// hot component updates below stay scalar and allocation-free.
class Coordinates {
  lengthSq() { return this.dot(this); }
  length() { return Math.sqrt(this.lengthSq()); }
  distanceTo(v) { return Math.sqrt(this.distanceToSquared(v)); }
  divideScalar(s) { return this.multiplyScalar(1 / s); }
  normalize() { return this.divideScalar(this.length() || 1); }
  setLength(s) { return this.normalize().multiplyScalar(s); }
  clampLength(lo, hi) {
    const length = this.length();
    return this.divideScalar(length || 1).multiplyScalar(clamp(length, lo, hi));
  }
  negate() { return this.multiplyScalar(-1); }
  angleTo(other) {
    const scale = Math.sqrt(this.lengthSq() * other.lengthSq());
    return scale ? Math.acos(clamp(this.dot(other) / scale, -1, 1)) : Math.PI / 2;
  }
  clone() { return new this.constructor().copy(this); }
  *[Symbol.iterator]() { yield* this.toArray(); }
  getComponent(i) { return this['xyzw'[i]]; }
  setComponent(i, value) { this['xyzw'[i]] = value; return this; }
  setX(x) { this.x = x; return this; }
  setY(y) { this.y = y; return this; }
}

export class Vector2 extends Coordinates {
  constructor(x = 0, y = 0) { super(); this.x = x; this.y = y; }
  get isVector2() { return true; }
  get width() { return this.x; }
  get height() { return this.y; }
  set width(v) { this.x = v; }
  set height(v) { this.y = v; }
  set(x, y) { this.x = x; this.y = y; return this; }
  setScalar(s) { return this.set(s, s); }
  copy(v) { return this.set(v.x, v.y); }
  equals(v) { return this.x === v.x && this.y === v.y; }
  add(v) { return this.addVectors(this, v); }
  addVectors(a, b) { return this.set(a.x + b.x, a.y + b.y); }
  addScalar(s) { return this.set(this.x + s, this.y + s); }
  addScaledVector(v, s) { return this.set(this.x + v.x * s, this.y + v.y * s); }
  sub(v) { return this.subVectors(this, v); }
  subVectors(a, b) { return this.set(a.x - b.x, a.y - b.y); }
  subScalar(s) { return this.addScalar(-s); }
  multiply(v) { return this.set(this.x * v.x, this.y * v.y); }
  multiplyScalar(s) { return this.set(this.x * s, this.y * s); }
  divide(v) { return this.set(this.x / v.x, this.y / v.y); }
  min(v) { return this.set(Math.min(this.x, v.x), Math.min(this.y, v.y)); }
  max(v) { return this.set(Math.max(this.x, v.x), Math.max(this.y, v.y)); }
  clamp(min, max) { return this.max(min).min(max); }
  floor() { return this.set(Math.floor(this.x), Math.floor(this.y)); }
  round() { return this.set(Math.round(this.x), Math.round(this.y)); }
  dot(v) { return this.x * v.x + this.y * v.y; }
  cross(v) { return this.x * v.y - this.y * v.x; }
  angle() { return Math.atan2(-this.y, -this.x) + Math.PI; }
  distanceToSquared(v) { const x = this.x - v.x, y = this.y - v.y; return x * x + y * y; }
  lerp(v, t) { return this.lerpVectors(this, v, t); }
  lerpVectors(a, b, t) { return this.set(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)); }
  applyMatrix3(m) {
    const e = m.elements, { x, y } = this;
    return this.set(e[0] * x + e[3] * y + e[6], e[1] * x + e[4] * y + e[7]);
  }
  rotateAround(center, angle) {
    const x = this.x - center.x, y = this.y - center.y, c = Math.cos(angle), s = Math.sin(angle);
    return this.set(x * c - y * s + center.x, y * c + x * s + center.y);
  }
  fromArray(a, i = 0) { return this.set(a[i], a[i + 1]); }
  fromBufferAttribute(a, i) { return this.set(a.getX(i), a.getY(i)); }
  toArray(a = [], i = 0) { a[i] = this.x; a[i + 1] = this.y; return a; }
}

export class Vector3 extends Coordinates {
  constructor(x = 0, y = 0, z = 0) { super(); this.x = x; this.y = y; this.z = z; }
  get isVector3() { return true; }
  set(x, y, z = this.z) { this.x = x; this.y = y; this.z = z; return this; }
  setScalar(s) { return this.set(s, s, s); }
  setZ(z) { this.z = z; return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z; }
  add(v) { return this.addVectors(this, v); }
  addVectors(a, b) { return this.set(a.x + b.x, a.y + b.y, a.z + b.z); }
  addScalar(s) { return this.set(this.x + s, this.y + s, this.z + s); }
  addScaledVector(v, s) { return this.set(this.x + v.x * s, this.y + v.y * s, this.z + v.z * s); }
  sub(v) { return this.subVectors(this, v); }
  subScalar(s) { return this.addScalar(-s); }
  subVectors(a, b) { return this.set(a.x - b.x, a.y - b.y, a.z - b.z); }
  multiply(v) { return this.multiplyVectors(this, v); }
  multiplyVectors(a, b) { return this.set(a.x * b.x, a.y * b.y, a.z * b.z); }
  multiplyScalar(s) { return this.set(this.x * s, this.y * s, this.z * s); }
  divide(v) { return this.set(this.x / v.x, this.y / v.y, this.z / v.z); }
  min(v) { return this.set(Math.min(this.x, v.x), Math.min(this.y, v.y), Math.min(this.z, v.z)); }
  max(v) { return this.set(Math.max(this.x, v.x), Math.max(this.y, v.y), Math.max(this.z, v.z)); }
  clamp(min, max) { return this.max(min).min(max); }
  clampScalar(lo, hi) { return this.set(clamp(this.x, lo, hi), clamp(this.y, lo, hi), clamp(this.z, lo, hi)); }
  floor() { return this.set(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z)); }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }
  cross(v) { return this.crossVectors(this, v); }
  crossVectors(a, b) { return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x); }
  distanceToSquared(v) {
    const x = this.x - v.x, y = this.y - v.y, z = this.z - v.z;
    return x * x + y * y + z * z;
  }
  lerp(v, t) { return this.lerpVectors(this, v, t); }
  lerpVectors(a, b, t) { return this.set(a.x + t * (b.x - a.x), a.y + t * (b.y - a.y), a.z + t * (b.z - a.z)); }
  projectOnVector(v) {
    const d = v.lengthSq();
    return d ? this.copyScaled(v, this.dot(v) / d) : this.setScalar(0);
  }
  copyScaled(v, t) { return this.set(v.x * t, v.y * t, v.z * t); }
  projectOnPlane(n) { const d = n.lengthSq(); return d ? this.addScaledVector(n, -this.dot(n) / d) : this; }
  reflect(n) { return this.addScaledVector(n, -2 * this.dot(n)); }
  applyMatrix3(m) {
    const e = m.elements, { x, y, z } = this;
    return this.set(x * e[0] + y * e[3] + z * e[6], x * e[1] + y * e[4] + z * e[7], x * e[2] + y * e[5] + z * e[8]);
  }
  applyNormalMatrix(m) { return this.applyMatrix3(m).normalize(); }
  applyMatrix4(m) {
    const e = m.elements, { x, y, z } = this;
    const w = 1 / (x * e[3] + y * e[7] + z * e[11] + e[15]);
    return this.set((x * e[0] + y * e[4] + z * e[8] + e[12]) * w,
      (x * e[1] + y * e[5] + z * e[9] + e[13]) * w, (x * e[2] + y * e[6] + z * e[10] + e[14]) * w);
  }
  transformDirection(m) {
    const e = m.elements, { x, y, z } = this;
    return this.set(x * e[0] + y * e[4] + z * e[8], x * e[1] + y * e[5] + z * e[9],
      x * e[2] + y * e[6] + z * e[10]).normalize();
  }
  project(camera) { return this.applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix); }
  unproject(camera) { return this.applyMatrix4(camera.projectionMatrixInverse).applyMatrix4(camera.matrixWorld); }
  applyQuaternion(q) {
    const { x, y, z } = this, a = q.x, b = q.y, c = q.z, d = q.w;
    const u = 2 * (b * z - c * y), v = 2 * (c * x - a * z), w = 2 * (a * y - b * x);
    return this.set(x + d * u + b * w - c * v, y + d * v + c * u - a * w, z + d * w + a * v - b * u);
  }
  applyAxisAngle(axis, angle) { return this.applyQuaternion(rotationScratch.setFromAxisAngle(axis, angle)); }
  applyEuler(euler) { return this.applyQuaternion(rotationScratch.setFromEuler(euler)); }
  setFromMatrixPosition(m) { return this.fromArray(m.elements, 12); }
  setFromMatrixColumn(m, i) { return this.fromArray(m.elements, i * 4); }
  setFromMatrix3Column(m, i) { return this.fromArray(m.elements, i * 3); }
  setFromMatrixScale(m) { return this.set(columnLength(m, 0), columnLength(m, 4), columnLength(m, 8)); }
  setFromSpherical(s) { return this.setFromSphericalCoords(s.radius, s.phi, s.theta); }
  setFromSphericalCoords(radius, phi, theta) {
    const ring = radius * Math.sin(phi);
    return this.set(ring * Math.sin(theta), Math.cos(phi) * radius, ring * Math.cos(theta));
  }
  fromArray(a, i = 0) { return this.set(a[i], a[i + 1], a[i + 2]); }
  fromBufferAttribute(a, i) { return this.set(a.getX(i), a.getY(i), a.getZ(i)); }
  toArray(a = [], i = 0) { a[i] = this.x; a[i + 1] = this.y; a[i + 2] = this.z; return a; }
}

function columnLengthSquared(m, i) {
  const a = m.elements;
  return a[i] * a[i] + a[i + 1] * a[i + 1] + a[i + 2] * a[i + 2];
}
function columnLength(m, i) { return Math.sqrt(columnLengthSquared(m, i)); }

export class Vector4 extends Coordinates {
  constructor(x = 0, y = 0, z = 0, w = 1) { super(); this.set(x, y, z, w); }
  get isVector4() { return true; }
  get width() { return this.z; }
  get height() { return this.w; }
  set width(v) { this.z = v; }
  set height(v) { this.w = v; }
  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  setZ(z) { this.z = z; return this; }
  setW(w) { this.w = w; return this; }
  setScalar(v) { return this.set(v, v, v, v); }
  copy(v) { return this.set(v.x, v.y, v.z, v.w ?? 1); }
  equals(v) { return this.x === v.x && this.y === v.y && this.z === v.z && this.w === v.w; }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z + this.w * v.w; }
  add(v) { return this.set(this.x + v.x, this.y + v.y, this.z + v.z, this.w + v.w); }
  sub(v) { return this.set(this.x - v.x, this.y - v.y, this.z - v.z, this.w - v.w); }
  multiplyScalar(s) { return this.set(this.x * s, this.y * s, this.z * s, this.w * s); }
  floor() { return this.set(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z), Math.floor(this.w)); }
  round() { return this.set(Math.round(this.x), Math.round(this.y), Math.round(this.z), Math.round(this.w)); }
  applyMatrix4(m) {
    const e = m.elements, { x, y, z, w } = this;
    return this.set(x * e[0] + y * e[4] + z * e[8] + w * e[12], x * e[1] + y * e[5] + z * e[9] + w * e[13],
      x * e[2] + y * e[6] + z * e[10] + w * e[14], x * e[3] + y * e[7] + z * e[11] + w * e[15]);
  }
  fromArray(a, i = 0) { return this.set(a[i], a[i + 1], a[i + 2], a[i + 3]); }
  fromBufferAttribute(a, i) { return this.set(a.getX(i), a.getY(i), a.getZ(i), a.getW(i)); }
  toArray(a = [], i = 0) { a[i] = this.x; a[i + 1] = this.y; a[i + 2] = this.z; a[i + 3] = this.w; return a; }
}

export class Spherical {
  constructor(radius = 1, phi = 0, theta = 0) { this.set(radius, phi, theta); }
  set(radius, phi, theta) { this.radius = radius; this.phi = phi; this.theta = theta; return this; }
  copy(s) { return this.set(s.radius, s.phi, s.theta); }
  clone() { return new Spherical().copy(this); }
  makeSafe() { this.phi = clamp(this.phi, 1e-6, Math.PI - 1e-6); return this; }
  setFromVector3(v) { return this.setFromCartesianCoords(v.x, v.y, v.z); }
  setFromCartesianCoords(x, y, z) {
    const r = Math.sqrt(x * x + y * y + z * z);
    return this.set(r, r ? Math.acos(clamp(y / r, -1, 1)) : 0, r ? Math.atan2(x, z) : 0);
  }
}

// Euler and quaternion edits notify their owner once, after every component
// has been committed. Linked rotations can suppress the reciprocal update.
class Rotation {
  constructor(x, y, z) { this._x = x; this._y = y; this._z = z; }
  get x() { return this._x; }
  get y() { return this._y; }
  get z() { return this._z; }
  set x(value) { this._x = value; this._onChangeCallback(); }
  set y(value) { this._y = value; this._onChangeCallback(); }
  set z(value) { this._z = value; this._onChangeCallback(); }
  _onChangeCallback() {}
  _onChange(callback) { this._onChangeCallback = callback; return this; }
  clone() { return new this.constructor().copy(this); }
  *[Symbol.iterator]() { yield* this.toArray(); }
}

const axes = {
  XYZ: [0, 1, 2, 1], YZX: [1, 2, 0, 1], ZXY: [2, 0, 1, 1],
  XZY: [0, 2, 1, -1], YXZ: [1, 0, 2, -1], ZYX: [2, 1, 0, -1]
};

export class Quaternion extends Rotation {
  constructor(x = 0, y = 0, z = 0, w = 1) { super(x, y, z); this._w = w; }
  get isQuaternion() { return true; }
  get w() { return this._w; }
  set w(value) { this._w = value; this._onChangeCallback(); }
  set(x, y, z, w, update = true) {
    this._x = x; this._y = y; this._z = z; this._w = w;
    if (update) this._onChangeCallback();
    return this;
  }
  identity() { return this.set(0, 0, 0, 1); }
  copy(q) { return this.set(q.x, q.y, q.z, q.w); }
  equals(q) { return this.x === q.x && this.y === q.y && this.z === q.z && this.w === q.w; }
  setFromEuler(e, update = true) {
    // The middle axis contributes the opposite sign to the two outer
    // axes. Parity of the ordered basis handles all six conventions.
    const order = axes[e.order], middle = order[1], sign = order[3];
    const a = e.x / 2, b = e.y / 2, c = e.z / 2;
    const x = Math.sin(a), y = Math.sin(b), z = Math.sin(c);
    const u = Math.cos(a), v = Math.cos(b), w = Math.cos(c);
    return this.set(x * v * w + (middle === 0 ? -sign : sign) * u * y * z,
      u * y * w + (middle === 1 ? -sign : sign) * x * v * z,
      u * v * z + (middle === 2 ? -sign : sign) * x * y * w,
      u * v * w - sign * x * y * z, update);
  }
  setFromAxisAngle(axis, angle) {
    const s = Math.sin(angle * .5);
    return this.set(axis.x * s, axis.y * s, axis.z * s, Math.cos(angle * .5));
  }
  setFromUnitVectors(a, b) {
    const w = 1 + a.dot(b);
    if (w < 1e-8) {
      if (Math.abs(a.x) > Math.abs(a.z)) this.set(-a.y, a.x, 0, 0, false);
      else this.set(0, -a.z, a.y, 0, false);
    } else this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x, w, false);
    return this.normalize();
  }
  setFromRotationMatrix(m) {
    const r = m.elements, trace = r[0] + r[5] + r[10];
    if (trace > 0) {
      const k = .5 / Math.sqrt(1 + trace);
      return this.set((r[6] - r[9]) * k, (r[8] - r[2]) * k, (r[1] - r[4]) * k, .25 / k);
    }
    // Extract the dominant imaginary component first to avoid loss of
    // precision at rotations close to a half-turn.
    const i = r[0] > r[5] && r[0] > r[10] ? 0 : r[5] > r[10] ? 1 : 2;
    const j = (i + 1) % 3, k = (i + 2) % 3;
    const d = 2 * Math.sqrt(1 + r[i * 5] - r[j * 5] - r[k * 5]);
    const a = d / 4, b = (r[i + j * 4] + r[j + i * 4]) / d;
    const c = (r[i + k * 4] + r[k + i * 4]) / d, w = (r[k + j * 4] - r[j + k * 4]) / d;
    return i === 0 ? this.set(a, b, c, w) : i === 1 ? this.set(c, a, b, w) : this.set(b, c, a, w);
  }
  dot(q) { return this.x * q.x + this.y * q.y + this.z * q.z + this.w * q.w; }
  lengthSq() { return this.dot(this); }
  length() { return Math.sqrt(this.lengthSq()); }
  normalize() {
    const l = this.length();
    if (!l) return this.identity();
    const s = 1 / l;
    return this.set(this.x * s, this.y * s, this.z * s, this.w * s);
  }
  angleTo(q) { return 2 * Math.acos(Math.min(1, Math.abs(this.dot(q)))); }
  conjugate() { return this.set(-this.x, -this.y, -this.z, this.w); }
  invert() { return this.conjugate(); }
  multiply(q) { return this.multiplyQuaternions(this, q); }
  premultiply(q) { return this.multiplyQuaternions(q, this); }
  multiplyQuaternions(a, b) {
    return this.set(a.x * b.w + a.w * b.x + a.y * b.z - a.z * b.y,
      a.y * b.w + a.w * b.y + a.z * b.x - a.x * b.z,
      a.z * b.w + a.w * b.z + a.x * b.y - a.y * b.x,
      a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z);
  }
  slerp(q, t) { return this.slerpQuaternions(this, q, t); }
  slerpQuaternions(a, b, t) {
    if (t === 0) return this.copy(a);
    if (t === 1) return this.copy(b);
    const dot = a.dot(b), sign = dot < 0 ? -1 : 1, cosine = Math.abs(dot);
    if (cosine >= 1) return this.copy(a);
    const sine = Math.sqrt(1 - cosine * cosine), angle = Math.atan2(sine, cosine);
    const u = Math.sin((1 - t) * angle) / sine, v = sign * Math.sin(t * angle) / sine;
    return this.set(a.x * u + b.x * v, a.y * u + b.y * v, a.z * u + b.z * v, a.w * u + b.w * v);
  }
  fromArray(a, i = 0) { return this.set(a[i], a[i + 1], a[i + 2], a[i + 3]); }
  fromBufferAttribute(a, i) { return this.set(a.getX(i), a.getY(i), a.getZ(i), a.getW(i)); }
  toArray(a = [], i = 0) { a[i] = this.x; a[i + 1] = this.y; a[i + 2] = this.z; a[i + 3] = this.w; return a; }
}

const rotationScratch = new Quaternion();
let conversion;

export class Euler extends Rotation {
  static DEFAULT_ORDER = 'XYZ';
  constructor(x = 0, y = 0, z = 0, order = Euler.DEFAULT_ORDER) { super(x, y, z); this._order = order; }
  get isEuler() { return true; }
  get order() { return this._order; }
  set order(value) { this._order = value; this._onChangeCallback(); }
  set(x, y, z, order = this.order, update = true) {
    this._x = x; this._y = y; this._z = z; this._order = order;
    if (update) this._onChangeCallback();
    return this;
  }
  copy(e) { return this.set(e.x, e.y, e.z, e.order); }
  equals(e) { return this.x === e.x && this.y === e.y && this.z === e.z && this.order === e.order; }
  setFromQuaternion(q, order, update) {
    conversion ??= new Matrix4();
    return this.setFromRotationMatrix(conversion.makeRotationFromQuaternion(q), order, update);
  }
  setFromRotationMatrix(m, order = this.order, update = true) {
    const [i, j, k, sign] = axes[order], r = m.elements;
    const value = sign * r[i + k * 4], mid = Math.asin(clamp(value, -1, 1));
    const free = Math.abs(value) < .9999999;
    const first = free ? Math.atan2(-sign * r[j + k * 4], r[k * 5]) : Math.atan2(sign * r[k + j * 4], r[j * 5]);
    const last = free ? Math.atan2(-sign * r[i + j * 4], r[i * 5]) : 0;
    return this.set(i === 0 ? first : j === 0 ? mid : last, i === 1 ? first : j === 1 ? mid : last,
      i === 2 ? first : j === 2 ? mid : last, order, update);
  }
  reorder(order) { return this.setFromQuaternion(rotationScratch.setFromEuler(this), order); }
  fromArray(a) { return this.set(a[0], a[1], a[2], a[3]); }
  toArray(a = [], i = 0) { a[i] = this.x; a[i + 1] = this.y; a[i + 2] = this.z; a[i + 3] = this.order; return a; }
}

const work = new Float64Array(16);
class Matrix {
  constructor(n, values) {
    this.elements = new Array(n * n);
    if (values.length) this.set(...values);
    else this.identity();
  }
  identity() {
    const a = this.elements, n = a.length === 9 ? 3 : 4;
    a.fill(0);
    for (let i = 0; i < n; i++) a[i * (n + 1)] = 1;
    return this;
  }
  set(...rows) {
    const a = this.elements, n = a.length === 9 ? 3 : 4;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) a[i + j * n] = rows[i * n + j];
    return this;
  }
  copy(other) { return this.fromArray(other.elements); }
  clone() { return new this.constructor().copy(this); }
  equals(m) { return this.elements.every((value, i) => value === m.elements[i]); }
  toArray(array = [], offset = 0) {
    const e = this.elements;
    for (let i = 0; i < e.length; i++) array[offset + i] = e[i];
    return array;
  }
  fromArray(array, offset = 0) {
    const e = this.elements;
    for (let i = 0; i < e.length; i++) e[i] = array[offset + i];
    return this;
  }
  transpose() {
    const a = this.elements, n = a.length === 9 ? 3 : 4;
    for (let i = 1; i < n; i++) for (let j = 0; j < i; j++) {
      const p = i * n + j, q = j * n + i, tmp = a[p];
      a[p] = a[q]; a[q] = tmp;
    }
    return this;
  }
  multiply(m) { return this.multiplyMatrices(this, m); }
  premultiply(m) { return this.multiplyMatrices(m, this); }
  multiplyScalar(s) {
    const a = this.elements;
    for (let i = 0; i < a.length; i++) a[i] *= s;
    return this;
  }
  multiplyMatrices(left, right) {
    const a = left.elements, b = right.elements, size = a.length === 9 ? 3 : 4;
    // The destination may alias either input.
    const out = this === left || this === right ? work : this.elements;
    for (let j = 0; j < a.length; j += size) {
      const x = b[j], y = b[j + 1], z = b[j + 2], w = b[j + 3];
      for (let i = 0; i < size; i++) {
        let value = a[i] * x + a[i + size] * y + a[i + 2 * size] * z;
        if (size === 4) value += a[i + 12] * w;
        out[j + i] = value;
      }
    }
    return out === work ? this.fromArray(out) : this;
  }
}

export class Matrix3 extends Matrix {
  constructor(...values) { super(3, values); }
  get isMatrix3() { return true; }
  setFromMatrix4(m) {
    const a = m.elements;
    return this.set(a[0], a[4], a[8], a[1], a[5], a[9], a[2], a[6], a[10]);
  }
  getNormalMatrix(m) {
    // Every mesh needs the inverse transpose of its linear transform.
    // Write cofactors in their final order, without a temporary matrix.
    const r = m.elements, out = this.elements;
    const x = r[5] * r[10] - r[6] * r[9], y = r[6] * r[8] - r[4] * r[10], z = r[4] * r[9] - r[5] * r[8];
    const det = x * r[0] + y * r[1] + z * r[2];
    if (det === 0) { out.fill(0); return this; }
    const k = 1 / det;
    out[0] = x * k; out[1] = y * k; out[2] = z * k;
    out[3] = (r[2] * r[9] - r[1] * r[10]) * k;
    out[4] = (r[0] * r[10] - r[2] * r[8]) * k;
    out[5] = (r[1] * r[8] - r[0] * r[9]) * k;
    out[6] = (r[1] * r[6] - r[2] * r[5]) * k;
    out[7] = (r[2] * r[4] - r[0] * r[6]) * k;
    out[8] = (r[0] * r[5] - r[1] * r[4]) * k;
    return this;
  }
  extractBasis(x, y, z) {
    x.setFromMatrix3Column(this, 0); y.setFromMatrix3Column(this, 1); z.setFromMatrix3Column(this, 2);
    return this;
  }
  determinant() {
    const a = this.elements;
    return a[0] * (a[4] * a[8] - a[5] * a[7]) - a[3] * (a[1] * a[8] - a[2] * a[7]) + a[6] * (a[1] * a[5] - a[2] * a[4]);
  }
  invert() {
    const a = this.elements;
    const x = a[4] * a[8] - a[5] * a[7], y = a[5] * a[6] - a[3] * a[8], z = a[3] * a[7] - a[4] * a[6];
    const det = x * a[0] + y * a[1] + z * a[2];
    if (det === 0) { a.fill(0); return this; }
    return this.set(x, y, z,
      a[2] * a[7] - a[1] * a[8], a[0] * a[8] - a[2] * a[6], a[1] * a[6] - a[0] * a[7],
      a[1] * a[5] - a[2] * a[4], a[2] * a[3] - a[0] * a[5], a[0] * a[4] - a[1] * a[3]).multiplyScalar(1 / det);
  }
  setUvTransform(tx, ty, sx, sy, rotation, cx, cy) {
    const c = Math.cos(rotation), s = Math.sin(rotation);
    return this.set(sx * c, sx * s, tx + cx - sx * (cx * c + cy * s),
      -sy * s, sy * c, ty + cy - sy * (cy * c - cx * s), 0, 0, 1);
  }
}

// Index triples for deleting a row or column from the projective transform.
const minorAxes = [[1, 2, 3], [0, 2, 3], [0, 1, 3], [0, 1, 2]];
function cofactor(a, row, col) {
  const r = minorAxes[row], c = minorAxes[col];
  const i = r[0], j = r[1], k = r[2], p = c[0] * 4, q = c[1] * 4, s = c[2] * 4;
  const minor = a[i + p] * (a[j + q] * a[k + s] - a[k + q] * a[j + s])
    + a[i + q] * (a[j + s] * a[k + p] - a[j + p] * a[k + s])
    + a[i + s] * (a[j + p] * a[k + q] - a[k + p] * a[j + q]);
  return (row + col) % 2 ? -minor : minor;
}

// One column of the adjugate comes from deleting one row and, in turn,
// each column of the input. Keep the terms in cofactor order, including
// the reversed subtractions that would otherwise change signed zero.
function adjugateColumn(a, offset, sign, i, j, k) {
  const j0 = a[j], j1 = a[j+4], j2 = a[j+8], j3 = a[j+12];
  const k0 = a[k], k1 = a[k+4], k2 = a[k+8], k3 = a[k+12];
  const p01 = j0*k1 - k0*j1, p02 = j0*k2 - k0*j2;
  const p12 = j1*k2 - k1*j2, p13 = j1*k3 - k1*j3;
  const p20 = j2*k0 - j0*k2, p23 = j2*k3 - k2*j3;
  const p30 = j3*k0 - j0*k3, p31 = j3*k1 - j1*k3;
  const x = a[i], y = a[i+4], z = a[i+8], w = a[i+12];
  work[offset]   =  sign * (y*p23 + z*p31 + w*p12);
  work[offset+1] = -sign * (x*p23 + z*p30 + w*p02);
  work[offset+2] =  sign * (x*p13 + y*p30 + w*p01);
  work[offset+3] = -sign * (x*p12 + y*p20 + z*p01);
}

const origin = new Vector3(), unit = new Vector3(1, 1, 1);
const forward = new Vector3(), right = new Vector3(), vertical = new Vector3();
let normalizedFrame;

// A left-hand destination overwrites values needed by every column.
// Keep those values in locals. Each right column is complete before
// its first store, so squaring a matrix in place also works.
function multiplyLeft4(left, right) {
  const a = left.elements, b = right.elements;
  // Different views of the same buffer can overlap at an offset.
  if (a !== b && ArrayBuffer.isView(a) && a.buffer === b.buffer) {
    return Matrix.prototype.multiplyMatrices.call(left, left, right);
  }
  const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3];
  const a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7];
  const a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11];
  const a12 = a[12], a13 = a[13], a14 = a[14], a15 = a[15];
  for (let j = 0; j < 16; j += 4) {
    const x = b[j], y = b[j + 1], z = b[j + 2], w = b[j + 3];
    a[j]     = a0*x + a4*y + a8*z  + a12*w;
    a[j + 1] = a1*x + a5*y + a9*z  + a13*w;
    a[j + 2] = a2*x + a6*y + a10*z + a14*w;
    a[j + 3] = a3*x + a7*y + a11*z + a15*w;
  }
  return left;
}

export class Matrix4 extends Matrix {
  constructor(...values) { super(4, values); }
  get isMatrix4() { return true; }
  multiplyMatrices(left, right) {
    if (this === left) return multiplyLeft4(this, right);
    const a = left.elements, b = right.elements, out = this.elements;
    for (let j = 0; j < 16; j += 4) {
      const x = b[j], y = b[j + 1], z = b[j + 2], w = b[j + 3];
      out[j]     = a[0]*x + a[4]*y + a[8]*z  + a[12]*w;
      out[j + 1] = a[1]*x + a[5]*y + a[9]*z  + a[13]*w;
      out[j + 2] = a[2]*x + a[6]*y + a[10]*z + a[14]*w;
      out[j + 3] = a[3]*x + a[7]*y + a[11]*z + a[15]*w;
    }
    return this;
  }
  determinant() {
    const a = this.elements;
    // World transforms are affine. Expand along the same column as the
    // projective path so nearly singular transforms keep their winding.
    if (a[3] === 0 && a[7] === 0 && a[11] === 0 && a[15] === 1) {
      const det = a[0] * (a[5] * a[10] - a[9] * a[6])
        - a[1] * (a[4] * a[10] - a[8] * a[6])
        + a[2] * (a[4] * a[9] - a[8] * a[5]);
      // Singular and extreme matrices retain the original signed zero and
      // non-finite behavior. All omitted triple products must fit a Number.
      if (det !== 0 && Math.abs(a[4]) + Math.abs(a[5]) + Math.abs(a[6]) +
          Math.abs(a[8]) + Math.abs(a[9]) + Math.abs(a[10]) +
          Math.abs(a[12]) + Math.abs(a[13]) + Math.abs(a[14]) < 1e100) return det;
    }
    return a[0] * cofactor(a, 0, 0) + a[1] * cofactor(a, 1, 0) + a[2] * cofactor(a, 2, 0) + a[3] * cofactor(a, 3, 0);
  }
  invert() {
    const a = this.elements;
    adjugateColumn(a, 0,  1, 1, 2, 3);
    adjugateColumn(a, 4, -1, 0, 2, 3);
    adjugateColumn(a, 8,  1, 0, 1, 3);
    adjugateColumn(a,12, -1, 0, 1, 2);
    const det = a[0] * work[0] + a[1] * work[4] + a[2] * work[8] + a[3] * work[12];
    if (det === 0) { a.fill(0); return this; }
    const factor = 1 / det;
    for (let i = 0; i < 16; i++) a[i] = work[i] * factor;
    return this;
  }
  makeBasis(x, y, z) {
    return this.set(x.x, y.x, z.x, 0, x.y, y.y, z.y, 0, x.z, y.z, z.z, 0, 0, 0, 0, 1);
  }
  extractBasis(x, y, z) {
    x.setFromMatrixColumn(this, 0); y.setFromMatrixColumn(this, 1); z.setFromMatrixColumn(this, 2);
    return this;
  }
  lookAt(eye, target, up) {
    forward.subVectors(eye, target);
    if (!forward.lengthSq()) forward.z = 1;
    forward.normalize();
    right.crossVectors(up, forward);
    if (!right.lengthSq()) {
      if (Math.abs(up.z) === 1) forward.x += .0001;
      else forward.z += .0001;
      right.crossVectors(up, forward.normalize());
    }
    right.normalize();
    vertical.crossVectors(forward, right);
    right.toArray(this.elements); vertical.toArray(this.elements, 4); forward.toArray(this.elements, 8);
    return this;
  }
  extractRotation(m) {
    const a = m.elements, b = this.elements;
    for (let i = 0; i <= 8; i += 4) {
      const s = 1 / columnLength(m, i);
      b[i] = a[i] * s; b[i + 1] = a[i + 1] * s; b[i + 2] = a[i + 2] * s; b[i + 3] = 0;
    }
    b[12] = b[13] = b[14] = 0; b[15] = 1;
    return this;
  }
  setPosition(x, y, z) {
    if (x?.isVector3) return this.setPosition(x.x, x.y, x.z);
    const a = this.elements;
    a[12] = x; a[13] = y; a[14] = z;
    return this;
  }
  copyPosition(m) { const a = m.elements; return this.setPosition(a[12], a[13], a[14]); }
  setFromMatrix3(m) {
    const a = m.elements;
    return this.set(a[0], a[3], a[6], 0, a[1], a[4], a[7], 0, a[2], a[5], a[8], 0, 0, 0, 0, 1);
  }
  makeTranslation(x, y, z) { return this.identity().setPosition(x, y, z); }
  makeScale(x, y, z) { return this.set(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1); }
  scale(v) {
    const a = this.elements;
    for (let i = 0; i < 4; i++) { a[i] *= v.x; a[i + 4] *= v.y; a[i + 8] *= v.z; }
    return this;
  }
  getMaxScaleOnAxis() {
    return Math.sqrt(Math.max(columnLengthSquared(this, 0), columnLengthSquared(this, 4), columnLengthSquared(this, 8)));
  }
  makeRotationX(t) {
    const s = Math.sin(t), c = Math.cos(t);
    return this.set(1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1);
  }
  makeRotationY(t) {
    const s = Math.sin(t), c = Math.cos(t);
    return this.set(c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1);
  }
  makeRotationZ(t) {
    const s = Math.sin(t), c = Math.cos(t);
    return this.set(c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  }
  makeRotationAxis(n, angle) {
    const { x, y, z } = n, c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    return this.set(c + t * x * x, t * x * y - s * z, t * x * z + s * y, 0,
      t * x * y + s * z, c + t * y * y, t * y * z - s * x, 0,
      t * x * z - s * y, t * y * z + s * x, c + t * z * z, 0, 0, 0, 0, 1);
  }
  makeRotationFromQuaternion(q) { return this.compose(origin, q, unit); }
  makeRotationFromEuler(e) { return this.makeRotationFromQuaternion(rotationScratch.setFromEuler(e)); }
  compose(position, q, scale) {
    const a = this.elements, { x, y, z, w } = q;
    const xx = 2 * x * x, yy = 2 * y * y, zz = 2 * z * z;
    const xy = 2 * x * y, yz = 2 * y * z, zx = 2 * z * x;
    const wx = 2 * w * x, wy = 2 * w * y, wz = 2 * w * z;
    a[0] = (1 - (yy + zz)) * scale.x; a[1] = (xy + wz) * scale.x; a[2] = (zx - wy) * scale.x;
    a[4] = (xy - wz) * scale.y; a[5] = (1 - (xx + zz)) * scale.y; a[6] = (yz + wx) * scale.y;
    a[8] = (zx + wy) * scale.z; a[9] = (yz - wx) * scale.z; a[10] = (1 - (xx + yy)) * scale.z;
    a[3] = a[7] = a[11] = 0; a[15] = 1;
    return this.setPosition(position.x, position.y, position.z);
  }
  decompose(position, rotation, scale) {
    position.setFromMatrixPosition(this);
    scale.setFromMatrixScale(this);
    if (this.determinant() < 0) scale.x = -scale.x;
    normalizedFrame ??= new Matrix4();
    normalizedFrame.copy(this).scale(right.set(1 / scale.x, 1 / scale.y, 1 / scale.z));
    rotation.setFromRotationMatrix(normalizedFrame);
    return this;
  }
  makePerspective(left, right, top, bottom, near, far) {
    const width = right - left, height = top - bottom, range = far - near;
    const z = far === Infinity ? -1 : -(far + near) / range, w = far === Infinity ? -2 * near : -2 * far * near / range;
    return this.set(2 * near / width, 0, (right + left) / width, 0,
      0, 2 * near / height, (top + bottom) / height, 0, 0, 0, z, w, 0, 0, -1, 0);
  }
  makeOrthographic(left, right, top, bottom, near, far) {
    const width = right - left, height = top - bottom, depth = far - near;
    return this.set(2 / width, 0, 0, -(right + left) / width, 0, 2 / height, 0, -(top + bottom) / height,
      0, 0, -2 / depth, -(far + near) / depth, 0, 0, 0, 1);
  }
}
