# Measure opaque depth passes with Carbon

Use `createDepthBudget` for geometry with substantial internal overlap and expensive fragment lighting. It compares the GPU time for the complete frame with and without an extra coverage pass. It uses the monitor already timing that frame. It never starts another timer, reads pixels or requests additional frames.

```js
import {createCarbonFiber, createDepthBudget} from './src/engine/index.js';

const carbon = createCarbonFiber(renderer.getContext(), {targetMs: 16.67});
const depth = createDepthBudget(carbon.monitor, {initial: false});
panel.solidCoverage = true;

function draw(time, viewRevision) {
  const active = carbon.begin(time);
  try {
    panel.depthPrepass = depth.update(viewRevision);
    renderer.render(scene, camera);
  } finally {
    if (active) carbon.end();
  }
}
// When the scene closes, call carbon.dispose().
```

Use one controller per group of related materials. Change `viewRevision` when the camera framing, framebuffer size or scene content changes materially. Keep it stable during minor motion. For a cut, call `depth.reset(viewRevision)` and apply its returned boolean immediately. If a separate controller already runs Carbon, call only `depth.update` inside that loop.

## Coverage contract

Check the [opaque triangle requirements](../SCENE_GRAPH.md#reduce-shading-on-overlapping-opaque-triangles) first. Set `solidCoverage` only when the material guarantees unbroken opaque coverage. Skip glass, alpha cutouts, custom depth, transmission and view-dependent discard. The depth pass uses the same geometry, vertex program, uniforms and pose as the color pass. It does not replace the color pass or change its resolution. Check `renderer.info.render.prepassCalls` and `prepassTriangles` separately when comparing work.

## Decision and cost

- `initial` defaults to `false`. Use `true` for an existing measured fast path. Missing or invalid GPU times revert to this choice.
- One completed window settles the path. Two consistent GPU-bound windows above `minGpuMs` (default 1 ms) establish the baseline. The other path gets one settling window and up to two comparison windows.
- A trial is real rendering work and can cost more. It needs to save at least `minSaving` (default 0.06, a 6% reduction) and more GPU time than the added CPU cost. Substantial CPU or GPU spikes end the trial early. A reset, skipped measurement window or scale change cancels the comparison.
- Read `depth.stage` for `baseline`, `trial` or `hold`. Repeated reads within the same monitor revision do not advance the trial. A rejected path has a twelve-window hold and needs a material change in baseline cost before retrying. An accepted choice holds until invalidation.

Compare at fixed dimensions before enabling [adaptive resolution](frame-feedback.md). Frame-level timing includes all passes, so avoid testing independent material groups simultaneously. Verify image parity and measure representative cameras on target devices.
