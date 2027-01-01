# Adaptive resolution during motion

A scene can describe how much spatial detail a renderer may trade for smoother motion. The controller starts at full resolution and watches the intervals between rendered frames. It recommends a smaller buffer only after sustained missed deadlines. The host chooses when to apply the recommendation and which render target to resize.

## Author a budget

Save this as `opening.scene` and run `node bin/afterframe.mjs timeline opening.scene > opening.json`. See [other compilation options](FORMAT.md#compile-a-scene) for browsers and Ruby projects.

```text
scene opening version 2
duration 4000
budget frame 24 min-scale 0.8
key radius 0 0.1 smooth
key radius 4000 1 linear
```

Here, 24 ms is the target interval between frames. A scale of 0.8 allows each dimension of the selected buffer to shrink to 80% of its normal size. A 1000 × 750 target then becomes 800 × 600, with 36% fewer pixels. Actual frame time depends on the hardware and how much work varies with pixel count. Geometry processing, draw count and CPU simulation can still limit performance.

Use a whole number from 8 to 100 for the interval and a fraction from 0.5 to 1 for the floor. A floor of 1 keeps full resolution. See the [language reference](FORMAT.md#version-2-timelines) for the declaration order and JSON shape. Install the updated compiler and loader together before serving programs with a budget. Earlier loaders reject unrecognized fields. Existing scenes without a budget compile as before.

## Connect a renderer

Keep [animation.mjs](src/animation.mjs), [timeline-format.mjs](src/timeline-format.mjs) and [frame-budget.mjs](src/frame-budget.mjs) in the same directory. Create one controller for each separately sized scene. The host in this example supplies the normal drawing-buffer dimensions and a function to resize the scene target.

```js
import { loadTimeline } from "./src/animation.mjs";
import { createFrameBudget } from "./src/frame-budget.mjs";

export function motionResolution(program, resizeTarget) {
  const timeline = loadTimeline(program);
  const budget = timeline.budget && createFrameBudget(timeline.budget);
  let width = 0, height = 0;

  return function update(intervalMs, moving, baseWidth, baseHeight) {
    const scale = budget ? (moving ? budget.sample(intervalMs) : budget.reset()) : 1;
    const w = Math.max(1, Math.round(baseWidth * scale));
    const h = Math.max(1, Math.round(baseHeight * scale));
    if (w !== width || h !== height) {
      resizeTarget(w, h);
      width = w;
      height = h;
    }
  };
}
```

Call the returned function before drawing. Use the elapsed milliseconds between consecutive rendered frames, before any clamping for animation physics. Supply zero for the first interval. Derive each size from the unscaled dimensions for the current tier and viewport. Applying the scale to an already scaled target would compound the reduction. Keep text and controls at the display resolution. A renderer with an offscreen color buffer can resize that buffer and continue presenting to its usual canvas.

Use `moving = false` on the last frame of motion to restore a sharp still. Do the same for reduced motion, close inspection and exports. Clear the time anchor when suspending or restoring a context and reapply the target size if the renderer has replaced its buffers. Give each buffer a single owner so two resolution controllers cannot fight over its size.

## How decisions work

`createFrameBudget({frame_ms, min_scale})` validates and copies its settings using `loadFrameBudget` from `animation.mjs`. Both entry points reject missing, extra or invalid fields with `TimelineError`. The controller reads no device identifiers, allocates no sample history and makes no graphics calls.

| API | Result |
| --- | --- |
| `controller.scale` | Current dimension multiplier, initially 1 |
| `controller.sample(intervalMs)` | Updated multiplier for this frame |
| `controller.reset()` | Clears cooldown and measurement history, restores 1 and returns it |

Intervals that are nonnumeric, nonfinite, nonpositive or at least 250 ms are ignored. A measurement window needs at least 600 ms and 12 valid frames. Each frame over 105% of the target counts as a miss. A frame taking at most 90% of the target counts as early.

- When at least 60% of frames miss in one window, the scale drops one level.
- To recover one level, three consecutive windows must each have at least 90% early frames and at most 5% misses.
- Levels descend in steps of 0.1 from 1 and stop exactly at the floor. A floor of 0.84 yields levels of 1, 0.9 and 0.84.
- After each change, the controller waits for 1000 ms of valid intervals before starting another measurement window. This gives the renderer time to resize and settle.

## Verify the tradeoff

Run `node --test test/frame-budget.test.mjs test/animation.test.mjs test/compiler.test.mjs`. The tests use controlled interval sequences to verify the thresholds, reset, minimum scale, recovery and unchanged timeline samples.

For a browser comparison, use the same scene, camera path, animation progress, device and viewport with and without adaptation. Record actual buffer sizes, scale transitions, frame-interval percentiles and a final full-resolution capture. A fixed refresh limit or a CPU bottleneck can produce long intervals even when a smaller buffer saves little time. Pick a target with enough headroom for the display cadence and check sustained motion and recovery on physical devices before claiming a speedup.
