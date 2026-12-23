import { createWebGL2Renderer } from './webgl2.mjs';

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in mat4 transform;
layout(location=6) in mat3 normalMatrix;
uniform vec3 eye;
uniform mat3 view;
uniform vec4 projection;
out vec3 surfaceNormal, toEye;
void main() {
  vec3 world = (transform * vec4(position, 1.)).xyz;
  toEye = eye - world;
  surfaceNormal = normalize(normalMatrix * normal);
  vec3 p = view * -toEye;
  gl_Position = vec4(projection.xy * p.xy, projection.z * p.z + projection.w, -p.z);
}`;

const fragment = `#version 300 es
precision highp float;
in vec3 surfaceNormal, toEye;
uniform vec3 baseColor, direction, radiance, ambient;
uniform vec2 finish;
out vec4 color;
const float PI = 3.14159265;

vec3 fresnel(vec3 f0, float cosine) {
  return f0 + (1. - f0) * pow(clamp(1. - cosine, 0., 1.), 5.);
}
vec3 displayColor(vec3 linear) {
  vec3 x = linear / (1. + linear);
  return mix(1.055 * pow(x, vec3(1. / 2.4)) - .055, 12.92 * x, lessThanEqual(x, vec3(.0031308)));
}
void main() {
  vec3 v = normalize(toEye), n = normalize(surfaceNormal);
  if (dot(n, v) < 0.) n = -n;
  float nv = max(dot(n, v), .0001);
  float nl = max(dot(n, direction), 0.);
  float metal = finish.x, rough = max(.06, finish.y);
  vec3 f0 = mix(vec3(.04), baseColor, metal);
  vec3 body = baseColor * (1. - metal);
  vec3 reflection = reflect(-v, n);
  vec3 light = ambient * (body * (.65 + .35 * n.y)
    + fresnel(f0, nv) * (.65 + .35 * reflection.y) * (1. - .5 * rough));
  if (nl > 0.) {
    vec3 h = normalize(v + direction);
    float nh = max(dot(n, h), 0.);
    float a2 = rough * rough * rough * rough;
    float d = nh * nh * (a2 - 1.) + 1.;
    float distribution = a2 / (PI * d * d);
    // Height-correlated Smith visibility includes the BRDF denominator.
    float visibility = .5 / (nl * sqrt(a2 + (1. - a2) * nv * nv)
      + nv * sqrt(a2 + (1. - a2) * nl * nl));
    vec3 f = fresnel(f0, dot(v, h));
    light += radiance * nl * ((1. - f) * body / PI + f * distribution * visibility);
  }
  color = vec4(displayColor(light), 1.);
}`;

const identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const stride = 25; // mat4 model transform followed by its inverse-transpose mat3

function floats(array, step, name) {
  if (!(array instanceof Float32Array) || !array.length || array.length % step || !array.every(Number.isFinite)) {
    throw new TypeError(`${name} must be a nonempty Float32Array of finite ${step}-component records`);
  }
}

function cross([x, y, z], [a, b, c]) {
  return [y * c - z * b, z * a - x * c, x * b - y * a];
}

function unit([x, y, z]) {
  const length = Math.hypot(x, y, z);
  if (!length || !Number.isFinite(length)) throw new RangeError('Expected a nonzero direction');
  return [x / length, y / length, z / length];
}

// Compute the normal transform once per instance, including nonuniform scaling
// and shear. A static mesh never needs a per-vertex matrix inverse.
function packInstances(matrices) {
  floats(matrices, 16, 'instances');
  const packed = new Float32Array(matrices.length / 16 * stride);
  for (let i = 0, dst = 0; i < matrices.length; i += 16, dst += stride) {
    const m = matrices.subarray(i, i + 16);
    if (m[3] || m[7] || m[11] || m[15] !== 1) throw new RangeError('Expected an affine transform');
    const x = m.subarray(0, 3), y = m.subarray(4, 7), z = m.subarray(8, 11);
    const a = cross(y, z), b = cross(z, x), c = cross(x, y);
    const determinant = x[0] * a[0] + x[1] * a[1] + x[2] * a[2];
    if (!determinant) throw new RangeError('Expected an invertible transform');
    packed.set(m, dst);
    for (let k = 0; k < 3; k++) {
      packed[dst + 16 + k] = a[k] / determinant;
      packed[dst + 19 + k] = b[k] / determinant;
      packed[dst + 22 + k] = c[k] / determinant;
    }
  }
  if (!packed.every(Number.isFinite)) throw new RangeError('Normal transform is outside Float32 range');
  return packed;
}

function vector(value, label, min = -Infinity, max = Infinity) {
  if (!(Array.isArray(value) || value instanceof Float32Array) || value.length !== 3) throw new RangeError('Invalid ' + label);
  for (const x of value) {
    if (!Number.isFinite(x) || !Number.isFinite(Math.fround(x)) || x < min || x > max) throw new RangeError('Invalid ' + label);
  }
  return value;
}

function viewSettings({ eye = [0, 0, 4], target = [0, 0, 0], up = [0, 1, 0], fov = 45, near = .01, far = 1000 }) {
  vector(eye, 'eye'); vector(target, 'target'); vector(up, 'up');
  if (![near, far, fov].every(Number.isFinite) || near <= 0 || far <= near || fov <= 0 || fov >= 180) {
    throw new RangeError('Invalid perspective camera');
  }
  const back = unit([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const right = unit(cross(up, back)), top = cross(back, right);
  return {
    eye: new Float32Array(eye),
    view: new Float32Array([right[0], top[0], back[0], right[1], top[1], back[1], right[2], top[2], back[2]]),
    focal: 1 / Math.tan(fov * Math.PI / 360), depth: (far + near) / (near - far), offset: 2 * far * near / (near - far)
  };
}

function surface({ baseColor = [.55, .58, .65], metallic = 0, roughness = .45 }) {
  if (![metallic, roughness].every(x => Number.isFinite(x) && x >= 0 && x <= 1)) throw new RangeError('Invalid material finish');
  return { baseColor: new Float32Array(vector(baseColor, 'baseColor', 0, 1)), metallic, roughness };
}

function lighting({ direction = [1, 2, 3], radiance = [4, 4, 4], ambient = [.25, .28, .35] }) {
  return {
    direction: new Float32Array(unit(vector(direction, 'direction'))),
    radiance: new Float32Array(vector(radiance, 'radiance', 0)),
    ambient: new Float32Array(vector(ambient, 'ambient', 0))
  };
}

/** One indexed triangle mesh, one material and one draw for all its instances. */
export function createMeshRenderer(canvas, {
  positions, normals, indices, instances = identity, camera = {}, material = {}, light = {}, onState, invalidate
}) {
  floats(positions, 3, 'positions');
  floats(normals, 3, 'normals');
  if (normals.length !== positions.length) throw new RangeError('Each vertex needs a normal');
  for (let i = 0; i < normals.length; i += 3) {
    if (!normals[i] && !normals[i + 1] && !normals[i + 2]) throw new RangeError('Normals must be nonzero');
  }
  if (!(indices instanceof Uint16Array || indices instanceof Uint32Array) || !indices.length || indices.length % 3 ||
      indices.some(i => i >= positions.length / 3 || i === (indices.BYTES_PER_ELEMENT === 2 ? 65535 : 4294967295))) {
    throw new RangeError('Expected complete, in-bounds Uint16 or Uint32 triangles');
  }
  const defaults = { camera: viewSettings(camera), material: surface(material), light: lighting(light) };
  const frame = { ...defaults };
  let packed = packInstances(instances);
  const renderer = createWebGL2Renderer(canvas, {
    attributes: { alpha: false, depth: true, antialias: true }, onState, invalidate,
    setup(gl, resources) {
      const shader = resources.program(vertex, fragment);
      const vao = resources.vertexArray();
      gl.bindVertexArray(vao);
      function upload(target, array) {
        const buffer = resources.buffer();
        gl.bindBuffer(target, buffer);
        gl.bufferData(target, array, gl.STATIC_DRAW);
        return buffer;
      }
      for (const [slot, data] of [positions, normals].entries()) {
        upload(gl.ARRAY_BUFFER, data);
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 0, 0);
      }
      upload(gl.ELEMENT_ARRAY_BUFFER, indices);
      const type = indices instanceof Uint16Array ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
      const transforms = upload(gl.ARRAY_BUFFER, packed);
      let uploaded = packed;
      for (let i = 0, offset = 0; i < 7; i++) {
        const size = i < 4 ? 4 : 3;
        gl.enableVertexAttribArray(2 + i);
        gl.vertexAttribPointer(2 + i, size, gl.FLOAT, false, stride * 4, offset);
        gl.vertexAttribDivisor(2 + i, 1);
        offset += size * 4;
      }
      const locations = {};
      for (const name of ['eye', 'view', 'projection', 'direction', 'radiance', 'ambient', 'baseColor', 'finish']) {
        locations[name] = gl.getUniformLocation(shader, name);
      }
      gl.enable(gl.DEPTH_TEST);
      gl.clearColor(.018, .022, .032, 1);
      return ({ camera: c, material: m, light: l }) => {
        const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
        gl.viewport(0, 0, w, h);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(shader);
        gl.bindVertexArray(vao);
        if (uploaded !== packed) {
          gl.bindBuffer(gl.ARRAY_BUFFER, transforms);
          if (uploaded.length === packed.length) gl.bufferSubData(gl.ARRAY_BUFFER, 0, packed);
          else gl.bufferData(gl.ARRAY_BUFFER, packed, gl.DYNAMIC_DRAW);
          uploaded = packed;
        }
        gl.uniform3fv(locations.eye, c.eye);
        gl.uniformMatrix3fv(locations.view, false, c.view);
        gl.uniform4f(locations.projection, c.focal * h / w, c.focal, c.depth, c.offset);
        gl.uniform3fv(locations.direction, l.direction);
        gl.uniform3fv(locations.radiance, l.radiance);
        gl.uniform3fv(locations.ambient, l.ambient);
        gl.uniform3fv(locations.baseColor, m.baseColor);
        gl.uniform2f(locations.finish, m.metallic, m.roughness);
        gl.drawElementsInstanced(gl.TRIANGLES, indices.length, type, 0, packed.length / stride);
      };
    }
  });
  return {
    get state() { return renderer.state; },
    get width() { return renderer.width; },
    get height() { return renderer.height; },
    get instanceCount() { return packed.length / stride; },
    resize: renderer.resize,
    setInstances(matrices) {
      if (renderer.state !== 'ready' && renderer.state !== 'lost') return false;
      packed = packInstances(matrices);
      if (renderer.state === 'ready') invalidate?.();
      return true;
    },
    draw(overrides = {}) {
      if (renderer.state !== 'ready') return false;
      frame.camera = overrides.camera === undefined ? defaults.camera : viewSettings({ ...camera, ...overrides.camera });
      frame.material = overrides.material === undefined ? defaults.material : surface({ ...material, ...overrides.material });
      frame.light = overrides.light === undefined ? defaults.light : lighting({ ...light, ...overrides.light });
      return renderer.draw(frame);
    },
    dispose: renderer.dispose
  };
}
