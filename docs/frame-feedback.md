# Connect frame timings to scene controls

Use `createFrameFeedback(gl)` for a moving scene with a variable workload. Wrap the entire frame, including simulation, shadow passes and postprocessing. Read the previous completed window before the next draw. The controller never changes the scene on its own.

## Match a faster display

Pass the browser's animation timestamp to `begin`. The following options work with both `createFrameFeedback` and `createCarbonFiber`.

```js
const feedback = createFrameFeedback(renderer.getContext(), {
  targetMs: 1000 / 60,
  maxScale: 1.5,
  followCadence: true,
  sampleEvery: 'auto'
});
```

With `followCadence`, the controller budgets **extra** resolution against the observed time between frames, bounded between 4 ms and `targetMs`. At 120 Hz that gives a 5 ms GPU pass about 3.3 ms of room before the next frame. A 1.25× scale projects 7.8 ms and fails the safety margin. The controller holds the baseline. A less expensive view can still earn extra samples.

`feedback.cadenceMs` reports the current budget for promotions. It can tighten while promoted. It can grow again at baseline or after a clock interruption. If more than a fifth of the intervals run over 125% of the learned budget, a promoted view gives back a step. This leaves the normal CPU and GPU load signals relative to the application's target and keeps a faster display from forcing a lower baseline. The clock measures the host's submitted frames. Pass continuous animation timestamps and reset after scene changes.

`sampleEvery: 'auto'` starts at five frames between GPU timer requests. During a clean, lightly loaded window it spreads roughly four readings across each 550 ms window, with gaps of 5–31 frames. Staggered odd gaps sample both phases of alternating workloads. A long interval restores frequent sampling. Missing timers remain unknown, and a shared group still enforces its query limit. Sparse readings can miss short spikes. Keep a numeric interval for profiling. The defaults remain `followCadence: false` and `sampleEvery: 5`.

Run `node --test test/cadence.test.mjs` to exercise synthetic fast clocks, alternating GPU costs, a long frame, shared views and unavailable timers.

## Carbon Fiber

Use `createCarbonFiber` for a moving scene that can afford additional samples when the hardware is keeping up. When only the built-in four-float control vector is needed, Carbon Fiber copies the published scale, pressure, headroom and tier into its reusable `values` array directly. Adding nodes or bindings connects the same timing source to a compiled vector graph and a node fiber. See [measured feedback and mesh costs](../benchmarks/mesh-updates/README.md). Each new window can update a blur target, a shader uniform and selected mesh attributes together. Between publications the connection skips the whole graph. An outside edit to a linked destination can be repaired with `sync(true)`.

The starting size is the author's baseline. With `maxScale: 1.25`, a 960 × 540 pass starts at 960 × 540, can advance to 1080 × 608 after rounding, then reach 1200 × 675. Each step adds pixels to the same scene. A selected tier can also choose a prepared material or mesh. Keep expensive setup and shader compilation outside the timing loop.

```js
import {createCarbonFiber} from './src/engine/index.js';

export function adaptivePass(renderer, target, material, weights, draw) {
  const fiber = createCarbonFiber(renderer.getContext(), {
    targetMs: 1000 / 60,
    minScale: .8,
    maxScale: 1.25,
    nodes: {
      detail: {op: 'multiply', args: ['tier', .5]},
      surface: {op: 'vec', args: ['detail', 'pressure', 'gpuValid']}
    },
    bindings: {
      surface: {cell: material.uniforms.surface},
      detail: {attribute: weights, index: 0}
    }
  });
  let width = 0, height = 0;
  return {
    frame(time) {
      if (!fiber.begin(time)) return;
      try {
        const scale = fiber.values[0];
        const w = Math.round(960 * scale), h = Math.round(540 * scale);
        if (w !== width || h !== height) {
          target.setSize(w, h);
          width = w;
          height = h;
        }
        draw(time);
      } finally {
        fiber.end();
      }
    },
    reset: fiber.reset,
    dispose: fiber.dispose
  };
}
```

Use a writable `Float32Array(3)` for `material.uniforms.surface.value` and a single-component instanced attribute for `weights`. Keep the target within the device's [allocation limits](../CAPABILITIES.md). A larger pass can reallocate storage. A host that needs a strict transition budget can switch between already prepared targets. Reset when resuming from a hidden tab or entering a protected inspection view. Keep export rendering at its requested resolution.

| Reading | Meaning |
| --- | --- |
| `fiber.values[0]` | Suggested linear scale, including overload reductions |
| `fiber.values[1]` | Frame pressure from zero to one |
| `fiber.values[2]` | Estimated headroom for the next step, considering CPU load, missed intervals and projected GPU cost |
| `fiber.values[3]` | Sampling tier 0 (LITE), 1 (BALANCED) or 2 (HIGH) |

The graph exposes `headroom` and `tier` alongside the original timing channels. The name `carbon` is reserved for the four-component control vector. Read `fiber.monitor.signals.sample(0)` for diagnostics. For an external timing source, feed `fiber.monitor.record(intervalMs, cpuMs, gpuMs)` and call `fiber.sync()` before drawing. Use only one timing source.

### Adaptive detail for small surfaces

Use `createDetailBudget` to map the first lane of Carbon's control vector into pixel ratios. The budget retains its four numbers and caches display bounds until the extent, device scale or intermediate sample count changes. The first frame uses the application ratio. Extra resolution needs sustained headroom. A browser without timers can still increase its resolution up to 1.5× when it meets the stricter cadence requirements.

```js
import {createCarbonFiber, createDetailBudget, watchDisplayDensity} from './src/engine/index.js';

const budget = createDetailBudget(renderer.profile, {
  ratioCap: 1.5, fineDetail: true, composite: true
});
const fiber = createCarbonFiber(renderer.gl, {maxScale: budget.maxScale});
const stop = watchDisplayDensity(() => {
  fiber.reset();
  invalidate(); // Request one frame on the application's existing clock.
});

function draw(time, width, height) {
  if (width <= 0 || height <= 0 || !fiber.begin(time)) return;
  try {
    const [scene, output] = budget.sample(fiber.values[0], width, height,
      devicePixelRatio, composer.readBuffer.samples);
    fiber.monitor.setScaleLimit(budget.scaleLimit);
    if (width !== renderer.width || height !== renderer.height || output !== renderer.getPixelRatio())
      renderer.setDrawingBufferSize(width, height, output);
    if (width !== composer.width || height !== composer.height || scene !== composer.pixelRatio)
      composer.setSize(width, height, scene);
    composer.render();
  } finally { fiber.end(); }
}

// Call stop() and fiber.dispose() on teardown.
```

The result contains the scene ratio, visible output ratio, effective multiplier and base ratio in that order. Read it before the next call. For a direct canvas omit `composite` and the sample argument, and use the output ratio for the renderer alone. Pass zero samples for a single-sample intermediate target. A composited view can reduce the internal ratio while keeping a clear output canvas. Promotions raise both ratios together. Size a composer and its passes once with `composer.setSize(width, height, ratio)` instead of resizing the previous extent first.

The ceiling is 1.25× on compact profiles, 1.12× at one reported core or 1 GiB and 1.5× otherwise. Set `software: true` for a known software renderer to turn off increases. Low fragment precision and small maximum surface dimensions also prevent increases. `fineDetail: true` lets a capable profile request up to 2×. Beyond 1.5× each step requires three more windows with live GPU readings, zero missed intervals, projected GPU load below 48% and CPU load below 40%. The HIGH tier stays 2. The scale lane carries the finer increments. A missing GPU window or elevated load releases the extra steps.

Small surfaces can supersample a standard display. High-density displays use at most 3× for extra detail. The planner accounts for area, both axes, multisampling and an optional intermediate colour/depth set. It reserves additional space for compositing. These bounds limit increases. Keep the renderer's pixel limits enabled for the base image. Recreate the budget when a context is restored. A bandwidth change should affect optional downloads independently of local image quality.

### Projecting the cost of a real pass

Call `fiber.monitor.setScaleLimit(budget.scaleLimit)` after sizing. The planner exposes the highest affordable multiplier for that display and pass, including its intermediate attachments. It starts at 1 before the first size is known. The limit applies to the next timing decision. The returned ratios already respect the limit on the current frame. A limit change restarts the promotion streak. The monitor keeps its configured maximum and accepts limits from 1 to 2.

An example with a 20 ms frame budget shows why the extra signal matters. Suppose the current pass takes 9 ms on the GPU. Raising the scale from 1 to 1.25 projects 14.06 ms, above the 13.2 ms allowance. A 1.125 scale projects 11.39 ms and adds about 27% more pixels. With three clean measured windows the bounded pass can earn that smaller step. A target capped by memory at 1.1 can go straight to 1.1 if its timings allow. Its controller will stop requesting more pixels at that point.

The controller allows one midpoint per regular step of at least 0.125. Midpoints need measured GPU timing, no missed intervals and projected load under 60% (44% above 1.5×). The smallest safe proposal in the qualifying streak wins. The projected worst GPU sample must also fit inside 92% of the frame budget for a bounded promotion. Only a completed regular step advances the material tier. Keep reading the scale lane for sizing. This adds no extra GPU probes.

### How promotion works

- Require three clean windows with usable GPU readings. Estimate the next GPU cost using the square of the change in scale. The projected load must stay below 66% and measured CPU load below 55%. A long spike or a missed cadence breaks the streak.
- Without GPU timers, require six clean windows and CPU load below 40%. Missing readings after a previously valid timer cannot count as new headroom. CPU duration and GPU elapsed time describe work on the current page. Neither measures system-wide utilization.
- A busy GPU or repeated missed intervals gives back an extra step before the normal overload policy cuts below baseline. After stepping down, eight windows must pass before a new promotion streak. Caps, app pauses and driver behavior can still affect frame pacing.
- The upper multiplier accepts 1–2. A value of 1 keeps promotion off. Plain `createFrameFeedback(gl)` retains the previous one-way scale range and signal list. Pass an explicit `maxScale` to opt into the extended signals without a node connection.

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

## Share GPU feedback across canvases

A dashboard can keep its chart renderers independent and still limit bursts of GPU profiling. Use one group for canvases driven by the same animation clock. Pass the **same requestAnimationFrame timestamp** to every visible chart. For several passes on a single context, use one fiber around the entire pass chain.

```js
import {createCarbonFiber, createCarbonGroup} from './src/engine/index.js';

const group = createCarbonGroup({maxQueriesPerFrame: 2});
const panels = charts.map(chart => ({
  chart,
  fiber: createCarbonFiber(chart.renderer.getContext(), {
    group, targetMs: 1000 / 60, maxScale: 1.2
  })
}));

// Call from the application's existing animation loop.
function drawPanels(time) {
  for (const {chart, fiber} of panels) {
    if (!chart.visible) continue;
    const measuring = fiber.begin(time);
    try {
      chart.draw(fiber.values[0]);
    } finally {
      if (measuring) fiber.end();
    }
  }
}

// Call fiber.reset() when pausing a panel and fiber.dispose() on removal.
```

The default limit is two new GPU timer queries per timestamp. Choose an integer from 1 to 32. Waiting views keep their place across frames, so later charts in a fixed draw order also get sampled. Results are polled asynchronously. A busy group may sample a chart less frequently than its requested `sampleEvery`. Missing or invalid GPU timings stay unknown. CPU and cadence feedback still run. The group never queues a draw, starts a clock or waits for a fence.

Only optional supersampling is coordinated. While multiple panels are active, at most one can move up a tier per 550 ms. A promotion needs recent reports from all active panels, combined CPU cost at most 70% of the requesting panel's frame budget and projected combined **known** GPU cost at most 75%. Local pressure and recovery remain independent. Set `maxScale: 1` to keep the base resolution as the ceiling. External `monitor.record()` samples have no shared timestamp and keep their independent policy.

For an occasional diagnostic read, `group.sample(time, out)` fills an optional reusable object with `active`, `reported`, `timed`, `cpuMs` and `gpuMs`. Views idle for 250 ms and reports older than two seconds are excluded from cost totals. The costs sum recent per-view averages. Overlapping driver work means these estimates cannot measure whole-device utilisation or display latency. Compare `timed` to `active` before interpreting GPU totals. Use one group per worker. Groups do not exchange contexts or send messages between threads.

### Check a multi-view integration

Run `node --test test/carbon-group.test.mjs` for the fixed-order 15-view load, inactive views, mixed timer support and joint promotion decisions. To exercise six live WebGL contexts, set `AFTERFRAME_PLAYWRIGHT_ROOT` to a local project with Playwright installed and `AFTERFRAME_BROWSER` to `edge`, `chromium`, `firefox` or `webkit`. Run `node --test test/pipeline-preparation-browser.test.mjs`. The test checks the peak query count, draw counts for each view, GL errors and cleanup. A peak of zero is expected when the browser withholds timer queries.

## Starting a second canvas

A driver may specialize a linked shader for its first actual vertex layout and framebuffer. If another canvas is already animating, that burst of work can interrupt it. After linking, call `preparePipelines` **once on a new, hidden canvas**. Keep its CSS dimensions measurable with `visibility: hidden`. Configure the camera, drawing buffer and lights first.

```js
async function reveal(renderer, scene, camera, signal) {
  const canvas = renderer.domElement;
  canvas.style.visibility = 'hidden';
  await renderer.compileAsync(scene, camera);
  if (signal.aborted) return;
  await renderer.preparePipelines(scene, camera, {signal, budgetMs: 120});
  if (signal.aborted || renderer.getContext().isContextLost()) return;
  renderer.render(scene, camera);
  await renderer.waitForSubmission(signal);
  if (!signal.aborted && !renderer.getContext().isContextLost()) {
    canvas.style.visibility = 'visible';
  }
}
```

With one linked program and shadows disabled, preparation returns immediately. There is no other pipeline to interleave. Otherwise the renderer submits the shadow pass when present, then exercises a triangle from each eligible opaque or transparent mesh program through its normal draw fiber. It uses the current transform and instance batches. It skips wireframes, transmission, and meshes with custom render callbacks. Preparation writes to the drawing buffer. Always draw the complete scene before revealing the canvas. Keep the other canvas on its regular animation clock.

Carbon checks a WebGL 2 fence between submissions. Every poll has a zero driver wait. The first check yields to a browser task. If the driver is still busy, retries back off from 1 ms to 4 ms. The browser runs other work between polls. `budgetMs` defaults to 140 and bounds optional preparation across all programs. A value of zero skips it. The budget cannot interrupt a command already submitted to the driver. Missing sync support, cancellation, context loss, a changed render target or a normal render ends preparation. Keep the scene and camera stable during the call.

`waitForSubmission(signal, deadline)` is optional. It reports whether the GPU reached a marker after previously submitted work. The deadline is an absolute `performance.now()` time, defaulting to 140 ms from the call. A false result means completion was unconfirmed. It is safe to continue normal rendering when the context is healthy. This signal does not measure display presentation. Keep fences out of steady-state animation.

Measure frame intervals on the already-running canvas alongside time to first complete frame on the new canvas. Compare the final pixels with an ordinary render at the same pose and resolution. Results depend on browser, driver and scene complexity.

## Carbon network sensing

Use `createCarbonNetwork` from the engine entry point to limit **optional** preload work. Start the visible scene and user-requested assets immediately. The policy never changes render resolution, lighting, meshes or textures.

```js
import {createCarbonNetwork} from './src/engine/index.js';

const pending = [...optionalAssets];
let active = 0;
const network = createCarbonNetwork({onChange: pump});
function pump(_policy, lanes = network.sample()) {
  const parallel = lanes[0];
  while (pending.length && active < parallel) {
    const url = pending.shift();
    active++;
    fetch(url, {priority:'low'}).catch(() => {}).finally(() => {
      active--;
      pump();
    });
  }
  if (!pending.length) network.dispose();
}
pump();
// On view teardown, clear pending and call network.dispose().
```

| Mode | Maximum concurrent hints | Typical signal |
| --- | ---: | --- |
| defer | 0 | Offline, Save-Data, 2G/3G, RTT ≥450 ms or under 1.5 Mbps |
| limited | 1 | Cellular, RTT ≥200 ms or under 4 Mbps |
| normal | 4 | Unknown or moderate bandwidth |
| fast | 8 | At least 8 Mbps without a stronger constraint |

`network.read()` still returns a frozen `{mode, parallel}` policy. For queues or numeric consumers, `network.sample()` refreshes and returns the same four-lane `Float32Array` each time. Treat the array as borrowed. Copy it if you need a historical snapshot or plan to transfer it to a worker. Each consumer has its own array.

| Lane | Graph track | Meaning |
| --- | --- | --- |
| 0 | `parallel` | Maximum number of optional transfers for the queue |
| 1 | `mbps` | Recent passive rate, then browser downlink hint, or zero if unknown |
| 2 | `rttMs` | Browser round-trip estimate in milliseconds, or zero if unknown |
| 3 | `measured` | 1 when the rate comes from recent resource timing, otherwise 0 |

Use lane 0 for admission decisions. A fast transfer can coincide with Save-Data or a metered link. To check a single optional download, `sampleCarbonNetwork()` returns a fresh vector without starting an observer. Both APIs use an active estimate when available.

With `onChange(policy, lanes)`, subscriptions in the same engine module and host share a single listener set and resource observer. Each queue receives a callback when its mode changes. Coordinate a single queue if several views share one transfer limit. Existing transfers may finish. Dispose each subscription on teardown to release the observer and pending expiry timer after the last subscriber leaves.

Carbon discards cached, intercepted, cross-origin, tiny, stale and pre-handoff transfers. The rolling rate gives the newest sample 60% weight. A single timeout expires the estimate after 30 seconds without another usable transfer, so a deferred queue can resume even when no further assets arrive. Reads also check freshness, including when the browser delays timers. There is no polling, speed-test download, persistent identifier or analytics upload.

To use the same signals with a compiled graph, connect `network.signals` once and sample on demand or on policy changes. Skip this adapter for queues that only need lane 0.

```js
import {compileVectorGraph, createNodeFiber} from './src/engine/index.js';

const graph = compileVectorGraph(network.signals, {
  link: {op:'vec', args:['parallel', 'mbps', 'rttMs', 'measured']}
});
const cell = {value:new Float32Array(4)};
const fiber = createNodeFiber(graph, {link:{cell}});
fiber.sample(0);
```

Transport and effective throughput are different signals. Browsers may withhold both. An effective type of 4G alone cannot identify cellular hardware. These limits guide application-issued hints. Browser caching, prioritization and module dependencies determine actual transfers.

## Nonblocking animation feedback

`createCarbonGate(gl)` holds at most one WebGL 2 fence by default. Use one gate per context for optional animation. Keep input, simulation and required renders independent of the gate.

Use `createCarbonGate(gl, {maxInFlight: 2})` when CPU submission overlaps GPU execution. A pending first probe leaves one more slot open. Two pending probes defer the next draw until the oldest completes. This can improve cadence at the cost of allowing one more frame of latency. Only 1 and 2 are supported. The gate controls sampled submissions. Set `probeEvery: 1` to probe every frame.

```js
const gate = createCarbonGate(renderer.getContext());
function animate(time) {
  updateSimulation(time);
  if (gate.ready(time)) {
    renderer.render(scene, camera);
    gate.submitted(time, monitor.level > 0);
  }
  requestAnimationFrame(animate);
}
```

Polls have a zero timeout. After three clear observations the default cadence drops to one probe per 60 submissions. Pass pressure to re-arm sooner. A slow marker times out after 500 ms by default and enters a cooldown of the same length before retrying. Unsupported or failed probes allow drawing. Use `reset()` on suspension or context restoration and `dispose()` at teardown. Tune `probeEvery` from 1 to 600 and `maxWaitMs` from 16 to 5000. Keep the same clock for both calls.

Custom standard-material extensions may set `material.boundedLights = true` only when a local light with exactly zero attenuation contributes nothing. This lets the fragment shader skip its response outside the light radius. Directional light evaluation is unchanged. The default for extensions is off and the program cache tracks live changes.
