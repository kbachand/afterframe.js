# Use Afterframe.js in your app

Use Ruby to compile scene source and native JavaScript modules to render it. Compile during your build or server boot. Browsers only receive the JSON and the modules your app imports.

## Build a first scene

From the repository root, save this as `opening.scene`. The `radius` and `opacity` names belong to this scene. The runtime will sample them without knowing how the app displays them.

```text
scene opening version 2
duration 1600
key radius 0 6 smooth
key radius 1600 56 linear
key opacity 0 0.2 linear
key opacity 1600 1 linear
```

```sh
ruby bin/compile-timeline opening.scene > opening.json
```

Create `opening.html` beside those files. This page starts in a still state, plays on demand, and sleeps after drawing its last frame. It honors reduced motion at replay time.

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Afterframe opening</title>
<canvas id="preview" width="240" height="180" aria-label="An animated green circle">
  An animated green circle
</canvas>
<button id="play" type="button" disabled>Replay</button>
<script type="module">
  import { loadTimeline } from "./src/animation.mjs";
  import { createFrameScheduler } from "./src/scheduler.mjs";

  const response = await fetch("./opening.json");
  if (!response.ok) throw new Error("Could not load opening.json");
  const timeline = loadTimeline(await response.json());
  const canvas = document.querySelector("#preview");
  const context = canvas.getContext("2d");
  const play = document.querySelector("#play");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const tracks = {};
  let start = null;
  let playing = false;

  const frames = createFrameScheduler({
    requestFrame: callback => requestAnimationFrame(callback),
    cancelFrame: handle => cancelAnimationFrame(handle),
    draw(timestamp) {
      if (playing) start ??= timestamp;
      const time = playing ? Math.min(timestamp - start, timeline.durationMs) : timeline.durationMs;
      timeline.sample(time, tracks);
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = `rgba(33, 123, 91, ${tracks.opacity})`;
      context.beginPath();
      context.arc(canvas.width / 2, canvas.height / 2, tracks.radius, 0, 2 * Math.PI);
      context.fill();
      playing = time < timeline.durationMs;
    },
    shouldContinue: () => playing
  });

  play.disabled = false;
  play.addEventListener("click", () => {
    start = null;
    playing = !reducedMotion.matches;
    frames.invalidate();
  });
  frames.invalidate();
</script>
</html>
```

Serve the directory over HTTP. For example, run `python -m http.server --bind 127.0.0.1 4176` with Python 3, then open [opening.html](http://127.0.0.1:4176/opening.html). Use the usual local server for your framework if you already have one. The [frame budget demo](examples/budget/) runs with Node and Ruby.

In a bundled frontend, place the modules you use under your source tree and adjust the imports. For a static build, place the compiled JSON and the modules under its served directory. To bring the same timeline into a larger scene, bind sampled values to uniforms, a transform, camera, or material settings. Call `invalidate()` on input, resize, or resource changes, and `dispose()` when the host removes its scene. The host owns playback time and visibility behavior.

## Pace an interactive timeline

To keep a camera move or reveal readable after a dropped frame, calculate the sampling time in your existing draw callback with a visual clock. Create one clock per active animation and reuse the output record.

```js
import { createVisualClock } from "./src/visual-clock.mjs";

const clock = createVisualClock({ maxStepMs: 50 });
const tracks = {};

// Call reset() when playback starts. Call draw() with the frame timestamp.
function draw(timestamp) {
  const time = Math.min(clock.advance(timestamp), timeline.durationMs);
  timeline.sample(time, tracks);
  // Apply tracks to the renderer and continue until time reaches durationMs.
}
```

The first frame anchors the clock at zero. A later frame can add up to 50 ms and any excess gap is discarded. Steady playback at 30 or 60 frames per second retains its authored duration. Call `pause()` when the surface is hidden and `resume()` when it returns. The next frame then keeps the previous pose and becomes the new anchor. For reduced motion, sample the final pose directly. Keep real-time media and deadlines on a separate clock.

## Rails integration

Copy `lib/afterframe.rb` to your application's `lib/` and `src/animation.mjs` to `app/javascript/afterframe/`. Record the source commit in your app. Put the authored `opening.scene` under `config/afterframe/`.

Compile the scene once at boot in `config/initializers/afterframe.rb`.

```ruby
require "json"
require Rails.root.join("lib/afterframe").to_s

path = Rails.root.join("config/afterframe/opening.scene")
source = path.read(encoding: "UTF-8")
program = Afterframe.compile(source, filename: path.to_s)
Rails.application.config.x.afterframe_opening = JSON.generate(program)
```

Use a Rails tag helper to escape the serialized data when adding it to your view.

```erb
<%= tag.canvas width: 240, height: 180, data: {
  controller: "opening",
  opening_timeline_value: Rails.application.config.x.afterframe_opening
} %>
```

Read it in `app/javascript/controllers/opening_controller.js`. This simple connector draws the final pose. Use the browser example's frame scheduler if your canvas should play the tracks.

```js
import { Controller } from "@hotwired/stimulus";
import { loadTimeline } from "../afterframe/animation.mjs";

export default class extends Controller {
  static values = { timeline: Object };

  connect() {
    const timeline = loadTimeline(this.timelineValue);
    const { radius, opacity } = timeline.sample(timeline.durationMs);
    const context = this.element.getContext("2d");
    context.clearRect(0, 0, this.element.width, this.element.height);
    context.fillStyle = `rgba(33, 123, 91, ${opacity})`;
    context.beginPath();
    context.arc(this.element.width / 2, this.element.height / 2, radius, 0, 2 * Math.PI);
    context.fill();
  }
}
```

The import above uses a bundler with relative source module resolution. An import map can pin the shipped module by its asset path and import it by that pin instead. Register `opening` in Stimulus if your host app uses explicit registration. Keep user content outside the scene program.

## Skip work with a pass policy

A version 1 policy stays separate from the version 2 timeline. Declare the application-approved pass and input in `contracts.json`.

```json
{ "preview": { "glow": "glow_strength" } }
```

Save the following as `preview.scene`.

```text
scene preview version 1
skip glow when glow_strength is zero
```

```sh
ruby bin/compile contracts.json preview.scene > preview.json
```

The host can load the program and check the pass's actual input before drawing.

```js
import { loadProgram } from "./afterframe/runtime.mjs";

const response = await fetch("./preview.json");
const policy = response.ok ? loadProgram(await response.text(), {
  scene: "preview",
  passes: { glow: "glow_strength" }
}) : null;

export function needsGlow(strength) {
  return !policy?.shouldSkip("glow", strength);
}
```

Test `needsGlow` with zero, a positive value, and an unavailable signal. The check should leave the pass enabled when no compatible program or usable signal is available. Confirm that a skipped draw leaves the expected output in your renderer. If the pass writes an intermediate texture that downstream work will still read, supply a valid identity texture or use a [render plan](ARCHITECTURE.md#build-custom-gpu-passes) with explicit dependencies.

## Choose the modules you need

| Module | Use |
| --- | --- |
| [animation.mjs](src/animation.mjs) | Validate, seek, and sample compiled timeline tracks |
| [runtime.mjs](src/runtime.mjs) | Evaluate a policy against your renderer's allowlisted contract |
| [scheduler.mjs](src/scheduler.mjs) | Coalesce invalidations, animate, suspend, and release frame requests |
| [visual-clock.mjs](src/visual-clock.mjs) | Limit visual progress after a delayed frame |
| [render-plan.mjs](src/render-plan.mjs) | Track pass dependencies and selectively reuse persistent output |
| [webgl2.mjs](src/webgl2.mjs) | Set up custom GLSL passes and scope resources to a context generation |
| [webgpu.mjs](src/webgpu.mjs) | Compile WGSL compute kernels and manage buffers and device loss |
| [frame-budget.mjs](src/frame-budget.mjs) | [Adapt a buffer](FRAME_BUDGET.md) when the renderer misses its target |
