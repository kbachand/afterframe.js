# Responsive camera and surface input

Afterframe can consume multiple pointer samples on the same frame as lighting, animation and rendering. The host owns the frame clock. Neither API starts another loop.

## Drag, pinch and wheel

```js
import {OrbitControls} from './src/engine/index.js';

let request;
function wake() {
  if (request === undefined) request = requestAnimationFrame(draw);
}
const controls = new OrbitControls(camera, canvas, {onInput: wake});
function draw() {
  request = undefined;
  controls.update();
  renderer.render(scene, camera);
}
wake();
```

With `onInput`, a drag or zoom wakes the owner once until the next `update()`. In an existing animation loop, use the callback to wake a sleeping scene and call `update()` before each draw. The callback must queue the draw to get the benefit of batching. A drag follows the full pointer travel at that update, even with damping enabled. Stops and direction changes within the burst still count. A zoom uses the sequence of wheel or pinch ratios. Manually applied momentum still uses the configured damping.

Omit the third argument for the original immediate updates. Call `controls.dispose()` at teardown. See the [matched camera benchmark](../benchmarks/orbit-input/README.md).

## A responsive surface

```js
import {createSurfaceInput} from './src/engine/surface_input.js';

const pointer = createSurfaceInput(button, wake, {spacing: 5});
let last;
function draw() {
  request = undefined;
  const sample = pointer.read();
  if (sample && sample.seq !== last) {
    last = sample.seq;
    pick(sample.x, sample.y, sample.drag);
  }
  renderer.render(scene, camera);
}
```

Use a native button over the canvas for keyboard access. The first sample in a burst wakes the owner. Read once before rendering or posting to a worker. A read normalizes the latest client coordinates against current bounds and returns `{x, y, drag, seq}` with the origin at the top left. An unchanged read returns the previous object. Before the first sample it returns `undefined`. This API is for picking and effects that need the latest point. Use orbit controls for accumulated motion.

`spacing` defaults to zero CSS pixels. Touch waits for a tap or a horizontal movement of at least `touchSlop` (default 6 CSS pixels). Set `touch-action: pan-y pinch-zoom` on the button to keep page gestures available. Keyboard activation selects the centre. Call `pointer.dispose()` when removing the surface.

## Fine-detail drawing buffers

Use [`detailPixelRatio(profile, width, height, devicePixelRatio)`](../src/capabilities.mjs) with `renderer.profile` and CSS dimensions. Pass the result to `renderer.setDrawingBufferSize` on resize. It targets at least two samples along each axis on small canvases and supports native densities up to 3×. For larger areas, extra sampling tapers off. The calculation bounds the viewport, pixel count and estimated colour and depth storage including up to four MSAA samples.

[Phase Field](../examples/node-fibers/main.mjs) combines that limit with Carbon’s live scale during animation and restores full detail at rest. Where changing the backing buffer can drop the visible surface, the demo keeps the initial buffer and adjusts its projection to the displayed bounds.
