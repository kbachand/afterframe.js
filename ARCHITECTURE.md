# Architecture

The compiler validates the names and rules an adapter understands, the evaluator decides whether to skip a pass, and the optional scheduler coalesces frame requests. Applications own animation, materials, geometry, canvas lifecycle, and the meaning of each signal. The same program format can be used by Canvas 2D, WebGL and any future adapter that can express the same pass semantics.

| Boundary | Responsibility |
| --- | --- |
| Authoring | Versioned `.scene` source plus an app-owned registry of passes and signals |
| Build | Deterministic, portable JSON with errors tied to file and line |
| Runtime | Exact pass checks against the renderer's contract |
| Scheduler | One pending frame, invalidation during drawing, suspension, resumption and disposal |
| Timeline | Deterministic sampling of camera, light, material and other scene tracks |
| [Frame budget](FRAME_BUDGET.md) | Measure sustained misses, recommend a buffer scale and recover gradually |
| Visual clock | Bounded animation progress per presented frame, with explicit pause and resume |
| Render plan | Stable pass dependencies and explicit reuse of persistent outputs |
| GPU backends | Scoped WebGL 2 shaders and objects, plus WebGPU compute on a feature-detected device |
| Adapter | Signal calculation, wake-ups, drawing and resource recovery |

## Saved appearances and live animation

Version policy separately from appearance. A new model, camera path or material recipe can coexist with saved designs. Use the same policy for old and new scenes when its pass condition holds in both. Assign a visual enhancement its own presentation revision when the output changes. Retain each saved design's seed, settings and fallback.

Update motion and draw the visible state before deciding whether another frame is needed. When suspending, let the adapter pause or rebase its clock and retain any pending repaint. Invalidate after input, resize, async resource completion or graphics restoration. Provide a reduced-motion still with input and replay controls appropriate to the application.

For user-triggered animation, a visual clock can limit how far a pose moves in the first frame after a stall. A 50 ms cap preserves the timing of steady 30 Hz and 60 Hz playback. When a frame takes longer, playback extends to show the intervening poses. Use this for purely visual progress. Audio and state deadlines use their own real-time clocks. [Visual clock integration](GETTING_STARTED.md#pace-an-interactive-timeline)

## Scale from measured bottlenecks

1. **Startup and editing.** Measure geometry preparation, transfer, shader warmup and first draw separately. Move deterministic preparation behind bounded worker messages where profiling justifies it. Cache geometry by version, seed, capability profile and all inputs that alter the buffers.
2. **Animation.** Profile scene update, shadows and effects independently. Reuse immutable calculations first. Permit cross-frame resource reuse only when every relevant dependency has an invalidation path. Keep camera, growth and lighting tracks separately measurable.
3. **GPU resources.** Account for render targets, textures, contexts and their lifetimes. Compare output before reusing resources. Rebuild invalid resources after context loss and show the fallback while recovery runs.
4. **New backends.** Compare WebGPU or worker rendering using the same complete scene, shader features, quality, effect order and output. Record CPU and GPU timings separately.

Measure desktop engines, narrow browser viewports, software rendering and physical iOS and Android separately. Use the [comparison protocol](BENCHMARKING.md) to check frame cadence and quality in motion before making cross-device or comparative performance claims.

## Build custom GPU passes

`createWebGL2Renderer(canvas, { setup, onState, invalidate })` lets an application compile GLSL and allocate buffers, vertex arrays, textures, framebuffers and renderbuffers in `setup(gl, resources)`. Return a draw callback from setup and feed it scene state through `renderer.draw(frame)`. Resources belong to one context generation. The adapter reconstructs that generation after context restoration and invalidates the presentation when the canvas size changes. Keep CPU-side scene parameters available for rebuild. [MDN context restoration](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/webglcontextrestored_event)

If a pass produces persistent output such as a shadow map, a render plan can reuse it when all its input revisions match. Pass dependencies are sorted at setup and propagate a revision when they draw again. Call `invalidate()` when retained storage changes outside the plan. Draw the presentation pass into the canvas each time a frame is requested. Its framebuffer can be discarded by the browser.

`createWebGPUCompute()` handles adapter and device selection, WGSL validation, tracked buffers, compute encoding, and device loss. An app can encode compute and a render pass on the same device and read the compute output as a vertex buffer without copying it back to JavaScript. The loopback WebGPU fixture verifies this with compute-generated vertices. WebGPU capability depends on the browser and hardware, and requires a secure context or a trusted loopback origin. [MDN WebGPU adapter selection](https://developer.mozilla.org/en-US/docs/Web/API/GPU/requestAdapter)
