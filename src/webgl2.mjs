import { createDrawStream } from './draw-stream.mjs';

function compileShader(gl, type, source, label) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(`Unable to allocate ${label} shader`);

  try {
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      throw new Error(`${label} shader compilation failed${log ? `\n${log}` : ''}`);
    }
    return shader;
  } catch (error) {
    gl.deleteShader(shader);
    throw error;
  }
}

function linkProgram(gl, vertexSource, fragmentSource) {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource, 'Vertex');
  let fragment;
  let program;

  try {
    fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource, 'Fragment');
    program = gl.createProgram();
    if (!program) throw new Error('Unable to allocate shader program');
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      throw new Error(`Shader program link failed${log ? `\n${log}` : ''}`);
    }
    gl.detachShader(program, vertex);
    gl.detachShader(program, fragment);
    return program;
  } catch (error) {
    if (program) gl.deleteProgram(program);
    throw error;
  } finally {
    gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
  }
}

function resourceScope(gl) {
  const owned = [];
  let open = true;

  function track(object, destroy, label) {
    if (!object) throw new Error(`Unable to allocate ${label}`);
    owned.push([object, destroy]);
    return object;
  }

  function assertOpen() {
    if (!open) throw new Error('WebGL resource scope is closed');
  }

  function factory(create, destroy, label) {
    return () => {
      assertOpen();
      return track(gl[create](), destroy, label);
    };
  }

  return {
    api: Object.freeze({
      stream: createDrawStream(gl),
      program(vertex, fragment) {
        assertOpen();
        return track(linkProgram(gl, vertex, fragment), 'deleteProgram', 'shader program');
      },
      buffer: factory('createBuffer', 'deleteBuffer', 'buffer'),
      vertexArray: factory('createVertexArray', 'deleteVertexArray', 'vertex array'),
      texture: factory('createTexture', 'deleteTexture', 'texture'),
      framebuffer: factory('createFramebuffer', 'deleteFramebuffer', 'framebuffer'),
      renderbuffer: factory('createRenderbuffer', 'deleteRenderbuffer', 'renderbuffer')
    }),
    close(remove) {
      open = false;
      while (owned.length) {
        const [object, destroy] = owned.pop();
        if (remove) gl[destroy](object);
      }
    }
  };
}

// Each setup owns one generation of GPU objects. The application chooses the
// render passes and calls draw from its own scheduler.
export function createWebGL2Renderer(canvas, { attributes, setup, onState, invalidate }) {
  if (typeof setup !== 'function') throw new TypeError('WebGL2 renderer requires a setup callback');

  let state = 'unavailable';
  let gl;
  let contextError;
  let resources;
  let submit;

  function changeState(next, error) {
    state = next;
    onState?.(next, error);
  }

  function release(remove) {
    const scope = resources;
    resources = undefined;
    submit = undefined;
    scope?.close(remove);
  }

  function markLost() {
    if (state === 'lost' || state === 'disposed') return;
    release(false);
    changeState('lost');
  }

  function fail(error) {
    if (state === 'disposed') return;
    if (gl.isContextLost()) {
      markLost();
    } else {
      release(true);
      changeState('error', error);
    }
  }

  function initialize() {
    if (gl.isContextLost()) {
      markLost();
      return;
    }
    resources = resourceScope(gl);
    try {
      submit = setup(gl, resources.api);
      if (typeof submit !== 'function') throw new TypeError('WebGL2 setup must return a draw callback');
    } catch (error) {
      fail(error);
      return;
    }
    if (gl.isContextLost()) markLost();
    else changeState('ready');
  }

  function contextLost(event) {
    event.preventDefault();
    markLost();
  }

  function contextRestored() {
    if (state !== 'lost') return;
    initialize();
    if (state === 'ready') invalidate?.();
  }

  try {
    gl = canvas.getContext('webgl2', attributes);
  } catch (error) {
    contextError = error;
  }

  if (gl) {
    canvas.addEventListener('webglcontextlost', contextLost);
    canvas.addEventListener('webglcontextrestored', contextRestored);
    initialize();
  } else {
    changeState('unavailable', contextError);
  }

  return {
    get state() { return state; },
    get width() { return canvas.width; },
    get height() { return canvas.height; },
    resize(width, height) {
      if (state !== 'ready' && state !== 'lost') return false;
      if (!validDimension(width) || !validDimension(height)) {
        throw new RangeError('Drawing buffer dimensions must be positive integers');
      }
      if (canvas.width === width && canvas.height === height) return false;
      // Setting an unchanged canvas dimension still clears its drawing buffer.
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      if (state === 'ready') invalidate?.();
      return true;
    },
    draw(frame) {
      if (state !== 'ready') return false;
      if (gl.isContextLost()) {
        markLost();
        return false;
      }
      try {
        submit(frame);
      } catch (error) {
        fail(error);
        return false;
      }
      if (gl.isContextLost()) markLost();
      return state === 'ready';
    },
    dispose() {
      if (state === 'disposed') return;
      if (gl) {
        canvas.removeEventListener('webglcontextlost', contextLost);
        canvas.removeEventListener('webglcontextrestored', contextRestored);
        release(!gl.isContextLost());
      }
      changeState('disposed');
    }
  };
}

function validDimension(value) {
  return Number.isInteger(value) && value > 0 && value <= 0xffffffff;
}
