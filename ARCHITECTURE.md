# Afterframe rendering architecture

Afterframe’s WebGL 2 engine exposes two ready-to-use renderers and a lower-level API for custom passes. All three share [context and resource management](src/webgl2.mjs). The application owns the canvas, chooses when to draw and supplies the scene data.

| Entry point | Setup | Per frame |
| --- | --- | --- |
| [`createMeshRenderer`](MESH_RENDERER.md) | Validate indexed triangles, pack instance transforms and normal matrices, upload geometry | Apply camera, material and light settings, then draw all instances of the mesh together |
| [`createSceneRenderer`](SCENE_RENDERER.md) | Validate a compiled timeline, link a fragment shader and bind its active track uniforms | Sample the timeline, adapt the buffer if requested and draw a fullscreen triangle |
| [`createWebGL2Renderer`](src/webgl2.mjs) | Run application setup with a live context and scoped resource factories | Pass the application’s frame record to its draw callback |

## Follow a frame through Penumbra

1. The browser fetches [`orbit.scene`](examples/penumbra/orbit.scene) and the [planet shader](examples/penumbra/planet.frag) in parallel. The [JavaScript compiler](src/compiler.mjs) converts the timeline text into a program once at startup.
2. The [demo](examples/penumbra/demo.mjs) reads [context capabilities](CAPABILITIES.md) and fits a full-size drawing buffer to the canvas.
3. On playback, the browser supplies a timestamp. The application advances its playhead and passes elapsed time and the measured frame interval to `draw`, both in milliseconds.
4. The renderer samples `angle`, `tilt`, `sunlight` and `zoom`. It binds those values, the actual buffer resolution and time in seconds. The shader computes the planet, rings, moon and shadows in one pass.
5. A seek supplies a new playhead time without an interval. The [frame budget](FRAME_BUDGET.md) resets to full fitted resolution and the application stops requesting frames until the next input.

Other renderers can sample the same [version 2 timeline](FORMAT.md#version-2-timelines) using `loadTimeline(program).sample(timeMs, output)`. Reuse the output record during playback. For a mesh, a track can drive a camera field or a material override. Application code interprets optional versioned surface identifiers.

## Build custom GPU passes

Use [`createWebGL2Renderer`](src/webgl2.mjs) for multiple meshes, offscreen buffers, custom vertex shaders or a sequence of effects. The simplest pass clears the canvas to a color supplied by the application.

```js
import { createWebGL2Renderer } from "./src/webgl2.mjs";

const canvas = document.querySelector("canvas");
const renderer = createWebGL2Renderer(canvas, {
  setup(gl, resources) {
    return ({ color }) => {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clearColor(...color, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    };
  },
  invalidate() { paint(); }
});
function paint() {
  renderer.draw({ color: [.08, .14, .22] });
}
paint();
```

Inside `setup(gl, resources)`, compile trusted GLSL with `resources.program(vertexSource, fragmentSource)`. Allocate tracked objects with `buffer()`, `vertexArray()`, `texture()`, `framebuffer()` and `renderbuffer()` on the same resource scope. Keep CPU-side inputs available for rebuilding the pass.

Use a [render plan](src/render-plan.mjs) to order synchronous passes and reuse persistent outputs. For example, a camera orbit can reuse a shadow map when the light, geometry, caster poses and target all stay unchanged.

```js
import { createRenderPlan } from "./src/render-plan.mjs";

function makePlan(drawShadow, drawView) {
  return createRenderPlan([
    { name: "shadow", cacheKey: frame => frame.shadowRevision, draw: drawShadow },
    { name: "view", after: ["shadow"], draw: drawView }
  ]);
}
```

Call `plan.execute(frame)` inside the draw callback. Change `shadowRevision` whenever a shadow input changes. A pass can reuse its stored result only when its defined key and all dependency revisions match. Call `plan.invalidate()` when storage changes outside the plan. Leave the presentation pass uncached because the browser can discard the canvas buffer.

An optional [version 1 policy](GETTING_STARTED.md#skip-work-with-a-pass-policy) can skip work when a registered input is exactly zero. The application remains responsible for the validity of downstream inputs.

## Scheduling and recovery

- [`createFrameScheduler`](src/scheduler.mjs) coalesces invalidations into one pending frame. Suspend it when hidden and resume on visibility changes. A [visual clock](GETTING_STARTED.md#pace-an-interactive-timeline) can cap the motion shown after a stall.
- `onState(state, error)` may run during construction. Handle `unavailable` or `error` with a fallback. Draws outside `ready` return `false`.
- On context loss, the renderer drops invalid handles. After restoration it runs setup again and requests a repaint through `invalidate`. Refresh the capability snapshot, reset the time anchor and rebuild any application-owned resources.
- On removal, cancel pending frames, disconnect event handlers and call `dispose()`. The engine releases scoped objects and detaches its context listeners.

## Optional WebGPU compute

[`createWebGPUCompute`](src/webgpu.mjs) manages a separate compute device, WGSL compilation, buffers and device loss. The [WebGPU example](examples/webgpu/) uses compute output as vertex data in a render pass on that same device. Run `node examples/webgpu/serve.mjs` and open [the local example](http://127.0.0.1:4175/). Check for a ready device before dispatching work.

Use the [measurement guide](BENCHMARKING.md) to separate initialization, CPU submission, GPU work and visible frame intervals.
