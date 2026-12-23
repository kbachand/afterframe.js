import { Vector3, Matrix3, MathUtils } from './math_core.js';

// Queries reuse scratch vectors. The supplied result is the only returned
// point, including when the caller reuses it for thousands of triangle faces.
const ab = new Vector3(), ac = new Vector3(), relative = new Vector3();
const u = new Vector3(), v = new Vector3(), hit = new Vector3();

function segmentPosition(start, end, p, bounded) {
  const x = end.x - start.x, y = end.y - start.y, z = end.z - start.z;
  const lengthSq = x * x + y * y + z * z;
  if (lengthSq === 0) return 0;
  const t = (x * (p.x - start.x) + y * (p.y - start.y) + z * (p.z - start.z)) / lengthSq;
  return bounded ? MathUtils.clamp(t, 0, 1) : t;
}

export class Line3 {
  constructor(start = new Vector3(), end = new Vector3()) { this.start = start; this.end = end; }
  set(start, end) { this.start.copy(start); this.end.copy(end); return this; }
  clone() { return new Line3().copy(this); }
  copy(line) { return this.set(line.start, line.end); }
  at(t, out) { return out.lerpVectors(this.start, this.end, t); }
  delta(out) { return out.subVectors(this.end, this.start); }
  distanceSq() { return this.start.distanceToSquared(this.end); }
  distance() { return this.start.distanceTo(this.end); }
  closestPointToPointParameter(p, bounded = false) { return segmentPosition(this.start, this.end, p, bounded); }
  closestPointToPoint(p, bounded, out) { return this.at(this.closestPointToPointParameter(p, bounded), out); }
  applyMatrix4(m) { this.start.applyMatrix4(m); this.end.applyMatrix4(m); return this; }
}

export class Triangle {
  constructor(a = new Vector3(), b = new Vector3(), c = new Vector3()) { this.a = a; this.b = b; this.c = c; }
  set(a, b, c) { this.a.copy(a); this.b.copy(b); this.c.copy(c); return this; }
  copy(t) { return this.set(t.a, t.b, t.c); }
  clone() { return new Triangle().copy(this); }
  setFromAttributeAndIndices(attr, a, b, c) {
    this.a.fromBufferAttribute(attr, a); this.b.fromBufferAttribute(attr, b); this.c.fromBufferAttribute(attr, c);
    return this;
  }
  static getNormal(a, b, c, out) {
    ab.subVectors(c, b); ac.subVectors(a, b);
    return out.crossVectors(ab, ac).normalize();
  }
  getNormal(out) { return Triangle.getNormal(this.a, this.b, this.c, out); }
  getArea() {
    ab.subVectors(this.c, this.b); ac.subVectors(this.a, this.b);
    return ab.cross(ac).length() / 2;
  }
  getMidpoint(out) { return out.addVectors(this.a, this.b).add(this.c).multiplyScalar(1 / 3); }
  closestPointToPoint(p, out) {
    const { a, b, c } = this;
    ab.subVectors(b, a); ac.subVectors(c, a); relative.subVectors(p, a);
    const xx = ab.lengthSq(), yy = ac.lengthSq(), xy = ab.dot(ac);
    const px = ab.dot(relative), py = ac.dot(relative);
    const area = xx * yy - xy * xy;
    const x = px * yy - py * xy, y = py * xx - px * xy;
    if (area > 0 && x >= 0 && y >= 0 && x + y <= area) {
      return out.copy(a).addScaledVector(ab, x / area).addScaledVector(ac, y / area);
    }
    // Outside the triangle, the minimizer is on its perimeter. Checking
    // all three segments also handles collapsed triangles at tapered tips.
    u.lerpVectors(a, b, segmentPosition(a, b, p, true));
    v.lerpVectors(b, c, segmentPosition(b, c, p, true));
    hit.lerpVectors(c, a, segmentPosition(c, a, p, true));
    const closest = u.distanceToSquared(p) <= v.distanceToSquared(p) ? u : v;
    return out.copy(closest.distanceToSquared(p) <= hit.distanceToSquared(p) ? closest : hit);
  }
}

const dimensions = ['x', 'y', 'z'];
export class Ray {
  constructor(origin = new Vector3(), direction = new Vector3(0, 0, -1)) { this.origin = origin; this.direction = direction; }
  set(o, d) { this.origin.copy(o); this.direction.copy(d); return this; }
  copy(ray) { return this.set(ray.origin, ray.direction); }
  clone() { return new Ray().copy(this); }
  at(t, out) { return out.copy(this.direction).multiplyScalar(t).add(this.origin); }
  lookAt(p) { this.direction.subVectors(p, this.origin).normalize(); return this; }
  applyMatrix4(m) { this.origin.applyMatrix4(m); this.direction.transformDirection(m); return this; }
  closestPointToPoint(p, out) {
    const t = relative.subVectors(p, this.origin).dot(this.direction);
    return t < 0 ? out.copy(this.origin) : this.at(t, out);
  }
  distanceSqToPoint(p) { return this.closestPointToPoint(p, hit).distanceToSquared(p); }
  distanceToPoint(p) { return Math.sqrt(this.distanceSqToPoint(p)); }
  intersectsSphere(sphere) { return this.distanceSqToPoint(sphere.center) <= sphere.radius * sphere.radius; }
  intersectSphere(sphere, out) {
    relative.subVectors(sphere.center, this.origin);
    const projection = relative.dot(this.direction);
    const chordSq = sphere.radius * sphere.radius - (relative.lengthSq() - projection * projection);
    if (chordSq < 0) return null;
    const half = Math.sqrt(chordSq);
    if (projection + half < 0) return null;
    return this.at(projection >= half ? projection - half : projection + half, out);
  }
  intersectsBox(b) { return this.intersectBox(b, hit) !== null; }
  intersectBox(box, out) {
    let enter = -Infinity, exit = Infinity;
    for (const axis of dimensions) {
      const d = this.direction[axis], o = this.origin[axis], low = box.min[axis], high = box.max[axis];
      if (!d) {
        if (o < low || o > high) return null;
        continue;
      }
      const a = (low - o) / d, b = (high - o) / d;
      enter = Math.max(enter, Math.min(a, b));
      exit = Math.min(exit, Math.max(a, b));
      if (enter > exit || exit < 0) return null;
    }
    return this.at(enter >= 0 ? enter : exit, out);
  }
  intersectTriangle(a, b, c, cull, out) {
    ab.subVectors(b, a); ac.subVectors(c, a);
    u.crossVectors(this.direction, ac);
    const det = ab.dot(u);
    if (det === 0 || (cull && det < 0)) return null;
    relative.subVectors(this.origin, a);
    const s = relative.dot(u) / det;
    if (s < 0 || s > 1) return null;
    v.crossVectors(relative, ab);
    const t = this.direction.dot(v) / det;
    if (t < 0 || s + t > 1) return null;
    const distance = ac.dot(v) / det;
    return distance >= 0 ? this.at(distance, out) : null;
  }
}

// Project each oriented half-extent onto a candidate separating axis.
function radiusOn(box, axis) {
  const e = box.rotation.elements, { x, y, z } = axis, size = box.halfSize;
  return size.x * Math.abs(x * e[0] + y * e[1] + z * e[2]) +
    size.y * Math.abs(x * e[3] + y * e[4] + z * e[5]) +
    size.z * Math.abs(x * e[6] + y * e[7] + z * e[8]);
}
function separated(a, b, axis, epsilon) {
  return Math.abs(relative.dot(axis)) > radiusOn(a, axis) + radiusOn(b, axis) + epsilon;
}
const basisA = [new Vector3(), new Vector3(), new Vector3()];
const basisB = [new Vector3(), new Vector3(), new Vector3()];
const frame = new Matrix3();

export class OBB {
  constructor(center = new Vector3(), halfSize = new Vector3(), rotation = new Matrix3()) {
    this.center = center; this.halfSize = halfSize; this.rotation = rotation;
  }
  clone() { return new OBB().copy(this); }
  copy(box) { this.center.copy(box.center); this.halfSize.copy(box.halfSize); this.rotation.copy(box.rotation); return this; }
  fromBox3(box) {
    box.getCenter(this.center); box.getSize(this.halfSize).multiplyScalar(.5); this.rotation.identity();
    return this;
  }
  getSize(target) { return target.copy(this.halfSize).multiplyScalar(2); }
  applyMatrix4(m) {
    const scale = u.setFromMatrixScale(m);
    if (m.determinant() < 0) scale.x = -scale.x;
    const r = frame.setFromMatrix4(m).elements;
    for (let i = 0; i < 9; i++) r[i] *= 1 / scale[dimensions[Math.floor(i / 3)]];
    this.rotation.premultiply(frame);
    this.halfSize.multiply(scale);
    // The archived arrangement-v1 solver translates its authored local
    // center directly. Scale and rotation act on the box axes only.
    this.center.add(v.setFromMatrixPosition(m));
    return this;
  }
  intersectsOBB(other, epsilon = Number.EPSILON) {
    relative.subVectors(other.center, this.center);
    this.rotation.extractBasis(...basisA); other.rotation.extractBasis(...basisB);
    for (let i = 0; i < 3; i++) {
      if (separated(this, other, basisA[i], epsilon) || separated(this, other, basisB[i], epsilon)) return false;
    }
    for (const a of basisA) for (const b of basisB) {
      if (separated(this, other, u.crossVectors(a, b), epsilon)) return false;
    }
    return true;
  }
}
