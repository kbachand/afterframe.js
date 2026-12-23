import { Vector3 } from './math_core.js';

const point = new Vector3(), direction = new Vector3();
export class Box3 {
  constructor(min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity)) {
    this.min = min; this.max = max;
  }
  get isBox3() { return true; }
  set(min, max) { this.min.copy(min); this.max.copy(max); return this; }
  copy(b) { return this.set(b.min, b.max); }
  clone() { return new Box3().copy(this); }
  equals(b) { return this.min.equals(b.min) && this.max.equals(b.max); }
  makeEmpty() { this.min.setScalar(Infinity); this.max.setScalar(-Infinity); return this; }
  isEmpty() { return this.max.x < this.min.x || this.max.y < this.min.y || this.max.z < this.min.z; }
  getCenter(out) { return this.isEmpty() ? out.setScalar(0) : out.addVectors(this.min, this.max).multiplyScalar(.5); }
  getSize(out) { return this.isEmpty() ? out.setScalar(0) : out.subVectors(this.max, this.min); }
  getBoundingSphere(out) {
    if (this.isEmpty()) return out.makeEmpty();
    this.getCenter(out.center);
    out.radius = .5 * this.getSize(direction).length();
    return out;
  }
  setFromCenterAndSize(center, size) {
    direction.copyScaled(size, .5);
    this.min.subVectors(center, direction); this.max.addVectors(center, direction);
    return this;
  }
  setFromPoints(points) {
    this.makeEmpty();
    for (const p of points) this.expandByPoint(p);
    return this;
  }
  setFromArray(values) {
    this.makeEmpty();
    for (let i = 0; i < values.length; i += 3) this.expandByPoint(point.fromArray(values, i));
    return this;
  }
  setFromBufferAttribute(attr) {
    this.makeEmpty();
    for (let i = 0; i < attr.count; i++) this.expandByPoint(point.fromBufferAttribute(attr, i));
    return this;
  }
  setFromObject(root, precise = false) { return this.makeEmpty().expandByObject(root, precise); }
  expandByObject(node, precise = false) {
    node.updateWorldMatrix(false, false);
    const geometry = node.geometry;
    if (geometry) {
      const positions = geometry.attributes.position;
      if (precise && positions && !node.isInstancedMesh) {
        for (let i = 0; i < positions.count; i++) {
          if (node.getVertexPosition) node.getVertexPosition(i, point);
          else point.fromBufferAttribute(positions, i);
          this.expandByPoint(point.applyMatrix4(node.matrixWorld));
        }
      } else {
        // Instanced geometry has aggregate local bounds on the node itself.
        const owner = node.boundingBox !== undefined ? node : geometry;
        if (!owner.boundingBox) owner.computeBoundingBox();
        this.union(transformed.copy(owner.boundingBox).applyMatrix4(node.matrixWorld));
      }
    }
    for (const child of node.children) this.expandByObject(child, precise);
    return this;
  }
  expandByPoint(p) { this.min.min(p); this.max.max(p); return this; }
  expandByScalar(s) { this.min.subScalar(s); this.max.addScalar(s); return this; }
  expandByVector(v) { this.min.sub(v); this.max.add(v); return this; }
  containsPoint(p) {
    return p.x >= this.min.x && p.y >= this.min.y && p.z >= this.min.z &&
      p.x <= this.max.x && p.y <= this.max.y && p.z <= this.max.z;
  }
  containsBox(b) { return this.containsPoint(b.min) && this.containsPoint(b.max); }
  clampPoint(p, out) { return out.copy(p).clamp(this.min, this.max); }
  distanceToPoint(p) { return this.clampPoint(p, point).distanceTo(p); }
  intersectsBox(b) {
    return this.max.x >= b.min.x && this.min.x <= b.max.x && this.max.y >= b.min.y &&
      this.min.y <= b.max.y && this.max.z >= b.min.z && this.min.z <= b.max.z;
  }
  intersectsSphere(s) { return this.clampPoint(s.center, point).distanceToSquared(s.center) <= s.radius * s.radius; }
  union(b) { this.min.min(b.min); this.max.max(b.max); return this; }
  intersect(b) { this.min.max(b.min); this.max.min(b.max); return this.isEmpty() ? this.makeEmpty() : this; }
  translate(delta) { this.min.add(delta); this.max.add(delta); return this; }
  applyMatrix4(matrix) {
    if (this.isEmpty()) return this;
    const x0 = this.min.x, y0 = this.min.y, z0 = this.min.z;
    const x1 = this.max.x, y1 = this.max.y, z1 = this.max.z;
    this.makeEmpty();
    for (let i = 0; i < 8; i++) {
      point.set(i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0);
      this.expandByPoint(point.applyMatrix4(matrix));
    }
    return this;
  }
}
const transformed = new Box3();

export class Sphere {
  constructor(center = new Vector3(), radius = -1) { this.center = center; this.radius = radius; }
  get isSphere() { return true; }
  set(center, radius) { this.center.copy(center); this.radius = radius; return this; }
  clone() { return new Sphere().copy(this); }
  copy(s) { return this.set(s.center, s.radius); }
  equals(s) { return this.radius === s.radius && this.center.equals(s.center); }
  isEmpty() { return this.radius < 0; }
  makeEmpty() { this.center.setScalar(0); this.radius = -1; return this; }
  setFromPoints(points, center) {
    if (center) this.center.copy(center);
    else transformed.setFromPoints(points).getCenter(this.center);
    let maxSq = 0;
    for (const p of points) maxSq = Math.max(maxSq, this.center.distanceToSquared(p));
    this.radius = Math.sqrt(maxSq);
    return this;
  }
  containsPoint(p) { return this.center.distanceToSquared(p) <= this.radius * this.radius; }
  distanceToPoint(p) { return this.center.distanceTo(p) - this.radius; }
  intersectsSphere(s) { return this.center.distanceToSquared(s.center) <= (this.radius + s.radius) ** 2; }
  intersectsBox(b) { return b.intersectsSphere(this); }
  clampPoint(p, out) {
    out.copy(p);
    return this.containsPoint(p) ? out : out.sub(this.center).normalize().multiplyScalar(this.radius).add(this.center);
  }
  getBoundingBox(out) { return this.isEmpty() ? out.makeEmpty() : out.set(this.center, this.center).expandByScalar(this.radius); }
  translate(delta) { this.center.add(delta); return this; }
  applyMatrix4(m) { this.center.applyMatrix4(m); this.radius *= m.getMaxScaleOnAxis(); return this; }
  expandByPoint(p) {
    if (this.isEmpty()) return this.set(p, 0);
    const lengthSq = direction.subVectors(p, this.center).lengthSq();
    if (lengthSq > this.radius * this.radius) {
      const length = Math.sqrt(lengthSq), growth = .5 * (length - this.radius);
      this.center.addScaledVector(direction, growth / length);
      this.radius += growth;
    }
    return this;
  }
  union(s) {
    if (s.isEmpty()) return this;
    if (this.isEmpty()) return this.copy(s);
    if (this.center.equals(s.center)) { this.radius = Math.max(this.radius, s.radius); return this; }
    // Include both endpoints of the other sphere's diameter on the common axis.
    offset.subVectors(s.center, this.center).setLength(s.radius);
    this.expandByPoint(point.addVectors(s.center, offset));
    return this.expandByPoint(point.subVectors(s.center, offset));
  }
}
const offset = new Vector3();
