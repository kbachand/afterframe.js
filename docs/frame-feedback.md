# Connect frame timings to scene controls

Use `createFrameFeedback(gl)` for a moving scene with a variable workload. Wrap the entire frame, including simulation, shadow passes and postprocessing. Read the previous completed window before the next draw. The controller never changes the scene on its own.

## Commit the viewport and scale together

Use `renderer.setDrawingBufferSize(width, height, ratio)` when a layout change also changes the pixel ratio. Pass the measured logical width and height and a positive ratio. This applies the existing device limits and optional pixel budget in one sizing pass. CSS sizing stays with the application. Skip zero-area notifications while the view is hidden.

```js
const {width, height} = canvas.getBoundingClientRect();
if (width > 0 && height > 0) {
  renderer.setDrawingBufferSize(width, height, Math.min(devicePixelRatio, 2));
}
```

For an unchanged logical size, `setPixelRatio` remains sufficient. For shader-driven effects, adjust the effect target alone when the main surface should stay sharp.

## Mesh and material costs

Standard batches transfer the matrix slots up to the highest visible index. Two dense slots use 328 bytes with all three arrays active, compared with 2,624 bytes for sixteen slots. Sparse runs preserve gaps to keep the original vertex indices. Custom shader sources and custom uniform arrays retain full transfers. No new batch options are required.

The physical lighting path skips zero-weight sheen and coat terms and rejects local lights outside their finite radii. See [the measured scene and variant warm-up advice](../benchmarks/light-volumes/README.md).

## Drive a selective effect

This example connects the measured load to a blur target and an optional shader control. The main camera stays at full size. The same output can drive several fields through [node fibers](node-fibers.md), including per-instance values in a custom shader.

```js
import {createFrameFeedback, compileVectorGraph, createNodeFiber} from './src/engine/index.js';

export function connectEffects(renderer, blur, film, draw) {
  const feedback = createFrameFeedback(renderer.getContext(), {
    targetMs: 1000 / 60, minScale: .8, sampleEvery: 5
  });
  const graph = compileVectorGraph(feedback.signals, {
    blurScale: {op: 'mix', args: [1, .72, 'fillPressure']},
    controls: {op: 'vec', args: ['blurScale', 'pressure', 'gpuValid']}
  });
  const cell = {value: new Float32Array(3)};
  const link = createNodeFiber(graph, {
    controls: [{cell}, {cell: film.uniforms.quality}]
  });
  let revision = -1, width = 0, height = 0;

  return {
    frame(time, w, h) {
      if (feedback.revision !== revision) {
        link.sample(time);
        revision = feedback.revision;
      }
      const nextW = Math.max(1, Math.round(w * cell.value[0]));
      const nextH = Math.max(1, Math.round(h * cell.value[0]));
      if (width !== nextW || height !== nextH) {
        blur.setSize(nextW, nextH);
        width = nextW;
        height = nextH;
      }
      const timing = feedback.begin(time);
      try { draw(time); }
      finally { if (timing) feedback.end(); }
    },
    reset() { feedback.reset(); },
    dispose() { link.dispose(); feedback.dispose(); }
  };
}
```

Supply a separate writable `Float32Array(3)` for `film.uniforms.quality.value`. Pass a requestAnimationFrame timestamp in milliseconds and the unscaled effect dimensions. Call `reset()` when returning from a hidden tab, switching graphics contexts or beginning close inspection. Draw stills and exports at fixed resolution outside the adaptive loop. Dispose the connection before tearing down its WebGL context.

## What the graph receives

| Slot | Meaning |
| --- | --- |
| `frameMs` | Mean interval between rendered frames in the last published window |
| `cpuMs` | Mean wall time between begin and end, including any blocking in the application or driver |
| `gpuMs`, `gpuValid` | Mean GPU milliseconds and a numeric validity flag. A zero flag means no usable GPU estimate |
| `cpuLoad`, `gpuLoad` | Time divided by the target frame duration |
| `level`, `pressure` | Reversible step from 0 to 3 and the same value normalized to 0–1 |
| `fillPressure`, `scale` | Pressure suitable for rescaling a pass and the suggested resolution multiplier. CPU-only overload preserves the pixel budget |

`feedback.reason` reports `steady`, `cpu`, `gpu` or `cadence` for the last window. Use `signals.sample(time, reusableObject)` for a diagnostic snapshot. The CPU and GPU may run concurrently. Adding their times together overstates the cost. CPU time includes JavaScript and driver waits and does not measure system utilization.

## Stability and overhead

- One timer query can be outstanding. On supported WebGL 2 contexts the default samples every fifth frame. Results are read on later frames only after availability. Other active elapsed-time queries are left alone. A disjoint interval, reset or loss invalidates pending work. There are no pixel reads, forced finishes or polling loops.
- If timers are unavailable, CPU duration and frame intervals still drive the policy. Delayed GPU samples describe a recent window, not necessarily the current pose. A valid window needs two usable GPU readings. With an external profiler use `createFrameFeedback(null)` and call `record(intervalMs, cpuMs, gpuMs)` instead of `begin` and `end`.
- A window spans at least 550 ms and ten intervals. At least 45% of intervals must exceed the target by 18% to raise pressure. Two lightly loaded processors on a capped display can leave resolution intact. The policy excludes pauses of 250 ms or longer, waits 850 ms after a level change, and needs three healthy windows to recover one level.
- The target accepts 4–100 ms, the scale floor .5–1, and the sampling interval 1–60 frames. Test the thresholds on target hardware. Browser privacy settings, driver queueing, compositing and screen refresh affect the estimates. A frame can miss its deadline even with adequate reported GPU headroom.

See [vector operations and sparse attribute writes](vector-graphs.md) and [measured node update costs](../benchmarks/node-fibers/README.md).
