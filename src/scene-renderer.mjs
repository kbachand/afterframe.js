import { loadTimeline } from './animation.mjs';
import { createFrameBudget } from './frame-budget.mjs';
import { createWebGL2Renderer } from './webgl2.mjs';

const vertex = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1.);
  gl_Position = vec4(p, 0., 1.);
}`;

// Resolve only active uniforms, once per linked program. A driver can remove
// unused declarations. Validate types here so a bad binding fails before draw.
function bindings(gl, shader, names) {
  const result = [];
  const count = gl.getProgramParameter(shader, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const uniform = gl.getActiveUniform(shader, i);
    const name = uniform.name.replace(/\[0\]$/, '');
    if (name !== 'uTime' && name !== 'uResolution' && !names.includes(name)) continue;
    const resolution = name === 'uResolution';
    if (name !== uniform.name || uniform.size !== 1 || uniform.type !== (resolution ? gl.FLOAT_VEC2 : gl.FLOAT)) {
      throw new TypeError(`Expected uniform ${resolution ? 'vec2' : 'float'} ${name}`);
    }
    const location = gl.getUniformLocation(shader, name);
    if (location === null) throw new TypeError(`Expected a standalone uniform for ${name}`);
    result.push({ name, location });
  }
  return result;
}

/** Draw a single fullscreen fragment shader from a compiled timeline. */
export function createSceneRenderer(canvas, { program, fragment, onState, invalidate }) {
  const timeline = loadTimeline(program);
  if (typeof fragment !== 'string' || !fragment.trim()) throw new TypeError('A fragment shader is required');
  if (timeline.trackNames.includes('uTime') || timeline.trackNames.includes('uResolution')) {
    throw new TypeError('uTime and uResolution are reserved scene uniforms');
  }
  const budget = timeline.budget && createFrameBudget(timeline.budget);
  const values = Object.create(null);
  let baseWidth = Math.max(1, canvas.width);
  let baseHeight = Math.max(1, canvas.height);
  let resizingForDraw = false;
  const renderer = createWebGL2Renderer(canvas, {
    attributes: { depth: false, stencil: false, antialias: false },
    onState(state, error) {
      if (state === 'lost') budget?.reset();
      onState?.(state, error);
    },
    invalidate() {
      if (!resizingForDraw) invalidate?.();
    },
    setup(gl, resources) {
      const shader = resources.program(vertex, fragment);
      const uniforms = bindings(gl, shader, timeline.trackNames);
      return elapsedMs => {
        timeline.sample(elapsedMs, values);
        values.uTime = elapsedMs / 1000;
        const { drawingBufferWidth: width, drawingBufferHeight: height } = gl;
        gl.viewport(0, 0, width, height);
        gl.useProgram(shader);
        for (const { name, location } of uniforms) {
          if (name === 'uResolution') gl.uniform2f(location, width, height);
          else gl.uniform1f(location, values[name]);
        }
        resources.stream.draw(gl.TRIANGLES, 0, 3);
      };
    }
  });

  function applySize(scale) {
    return renderer.resize(Math.max(1, Math.round(baseWidth * scale)), Math.max(1, Math.round(baseHeight * scale)));
  }

  return {
    get state() { return renderer.state; },
    get durationMs() { return timeline.durationMs; },
    get width() { return renderer.width; },
    get height() { return renderer.height; },
    get scale() { return budget?.scale ?? 1; },
    resize(width, height) {
      if (renderer.state !== 'ready' && renderer.state !== 'lost') return false;
      if (![width, height].every(value => Number.isInteger(value) && value > 0 && value <= 0xffffffff)) {
        throw new RangeError('Drawing buffer dimensions must be positive integers');
      }
      baseWidth = width;
      baseHeight = height;
      return applySize(budget?.scale ?? 1);
    },
    draw(elapsedMs, intervalMs = 0) {
      if (renderer.state !== 'ready') return false;
      if (!Number.isFinite(elapsedMs) || !Number.isFinite(intervalMs) || intervalMs < 0) {
        throw new TypeError('Expected a finite time and a finite, nonnegative frame interval');
      }
      if (budget) {
        const scale = intervalMs === 0 ? budget.reset() : budget.sample(intervalMs);
        // This draw already presents the resized buffer. Do not schedule a
        // second draw through the host's invalidation callback.
        resizingForDraw = true;
        try { applySize(scale); } finally { resizingForDraw = false; }
      }
      return renderer.draw(elapsedMs);
    },
    dispose: renderer.dispose
  };
}
