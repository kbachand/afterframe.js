# Fit a WebGL 2 drawing buffer

Use [`inspectCapabilities`](src/capabilities.mjs) to read the limits of the renderer’s live context. Use `fitDrawingBuffer` to translate CSS dimensions into backing pixels. This sets a starting resolution for each canvas. A [frame budget](FRAME_BUDGET.md) can reduce it further during motion.

## Size an existing renderer

Call this helper after construction. Give the canvas a CSS size independent of its `width` and `height` attributes. Call it again after context restoration and disconnect the previous observer when replacing it.

```js
import { inspectCapabilities, fitDrawingBuffer } from "./src/capabilities.mjs";

function observeSize(canvas, renderer) {
  const profile = inspectCapabilities(canvas.getContext("webgl2"));
  function resize() {
    const { clientWidth, clientHeight } = canvas;
    if (!clientWidth || !clientHeight) return;
    const { width, height } = fitDrawingBuffer(
      profile, clientWidth, clientHeight, window.devicePixelRatio
    );
    renderer.resize(width, height);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  return () => observer.disconnect();
}
```

Use the renderer’s `invalidate` callback to request a repaint. Refit when the pixel ratio changes, even if the CSS size stays the same. The [Penumbra demo](examples/penumbra/demo.mjs) also caps its requested ratio at 2.

## Read the profile

`AfterframeRenderer` reads storage limits during context setup and passes those values to its texture store. The store uses the raw texture, renderbuffer and sample limits even when a smaller viewport restricts the drawing buffer. It looks up anisotropic filtering support and its maximum once per context. Context restoration refreshes the limits. No per-frame hardware polling is required for these values.

`inspectCapabilities(gl, host = globalThis)` returns a frozen snapshot. Read it once per context generation. A missing or lost WebGL 2 context and invalid drawing limits are errors. The optional host supplies browser hints and can be replaced in tests.

| Fields | Meaning |
| --- | --- |
| `maxWidth`, `maxHeight` | Per-axis minimum of viewport, texture and renderbuffer limits |
| `maxSamples`, `fragmentPrecision` | Reported sample limit and fragment high-float precision in bits |
| `threads`, `memoryGiB` | Browser-reported concurrency and approximate memory, or `null` when unavailable |
| `compact`, `pixelBudget` | Initial sizing recommendation and maximum backing pixels per target |
| `workers` | Suggested worker count, zero if workers are unavailable, at most one for compact profiles and four otherwise |
| `reducedMotion` | Motion preference at inspection time |
| `gpuTimer`, `parallelCompile`, `floatColor` | Advertised timer-query, parallel shader compilation and floating-point color-buffer extensions |
| `webGPUExposed` | Whether the browser exposes `navigator.gpu`. Adapter and device requests can still fail. |

The compact profile uses **1,440,000 pixels** when any reported CPU count or memory estimate is at most 4, either drawing limit is below 4,096 pixels, or fragment precision is below 23 bits. Otherwise it uses **4,147,200 pixels**. Missing CPU or memory hints alone do not select the compact profile. These are starting heuristics. Inspection does not time the GPU, enable extensions or launch workers.

## Fit the dimensions

`fitDrawingBuffer(profile, cssWidth, cssHeight, dpr = 1)` returns integer `{ width, height }`. It limits a shared scale by the requested ratio, both axes and the pixel budget, rounds down and keeps each dimension at least one pixel. For example, a 1,200 × 800 CSS canvas at ratio 2 requests 2,400 × 1,600 pixels. A budget of 960,000 pixels with sufficient axis limits fits it to 1,200 × 800.

Use positive finite dimensions and ratio, and positive integer limits. To share memory among several targets, pass a lower budget using `{ ...profile, pixelBudget: Math.min(profile.pixelBudget, 960000) }`. The helper sizes one target at a time. Account separately for multisampling, depth, textures and other canvases.

For the [scene renderer](SCENE_RENDERER.md), pass the fitted dimensions to `resize` as the full size. Pass measured intervals to `draw` during playback. Reusing an already scaled width as the next full size would compound reductions.

## Budget for offscreen targets

Import `planPassResolution` from `src/capabilities.mjs`. Supply the capability profile, CSS width, CSS height, pixel ratio and options such as `{hdr: true, samples: 4, glow: true}`. The result includes `width`, `height`, `bytesPerPixel`, `attachmentBytes` and `budgetBytes`. The planner accounts for resolved color, depth, sample storage and an allowance for downsampled glow. It caps the estimate at 48 MiB for a compact profile and 192 MiB otherwise, subject to the drawing limits above. These budgets leave room for other resources but cannot measure available VRAM, driver overhead or other tabs.

For the [scene graph](SCENE_GRAPH.md), construct `new AfterframeRenderer({canvas, limitPixels: true})` to apply the device pixel budget. Use `renderer.getDrawingBufferSize(new Vector2())` to observe the resulting dimensions after a resize. Leave the option off for exact-size rendering within the device limits. Re-read the profile after context recovery. Measure sustained frame times on physical devices before choosing a quality preset.
