# Get started with Afterframe.js

[Draw an indexed mesh](#draw-an-indexed-mesh) or [animate a fullscreen shader](#animate-a-fullscreen-shader) using just a browser and a static server. For multiple render targets or custom GLSL stages, start with [custom GPU passes](ARCHITECTURE.md#build-custom-gpu-passes).

## Choose how to import the library

**Browser modules.** Copy `src/` into your site, preserving its directory structure. Serve `.mjs` and `.js` files as JavaScript. If you copy individual files, keep `timeline-format.mjs` alongside `animation.mjs` and `compiler.mjs`. The examples below use relative imports and require no package manager or build step.

**Package imports.** If your project uses a bundler, run `npm install ../afterframe.js` from a project beside the checkout. Adjust the path to match your folders. Import the scene graph from the package root and other modules by name.

```js
import { Scene, Mesh, AfterframeRenderer } from "afterframe.js";
import { createMeshRenderer } from "afterframe.js/mesh-renderer";
import { compileTimeline } from "afterframe.js/compiler";
import { loadTimeline } from "afterframe.js/animation";
```

The compiler is optional. For example, the mesh below uses only the mesh renderer. A project that already has [timeline JSON](FORMAT.md#version-2-timelines) can pass it directly to `loadTimeline` or `createSceneRenderer`.

## Draw an indexed mesh

Save this as `tile.html` beside the repository’s `src/` directory. The mesh uses four positions, four normals and two triangles. Move the slider to change the surface roughness. The page draws on demand.

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Afterframe material sample</title>
<canvas width="640" height="400" aria-label="A copper tile"></canvas>
<label>Roughness <input type="range" min="0" max="1" step=".01" value=".35"></label>
<output></output>
<script type="module">
  import { createMeshRenderer } from "./src/mesh-renderer.mjs";

  const canvas = document.querySelector("canvas");
  const slider = document.querySelector("input");
  const status = document.querySelector("output");
  const renderer = createMeshRenderer(canvas, {
    positions: Float32Array.of(-1,-1,0, 1,-1,0, 1,1,0, -1,1,0),
    normals: Float32Array.of(0,0,1, 0,0,1, 0,0,1, 0,0,1),
    indices: Uint16Array.of(0,1,2, 0,2,3),
    light: { direction: [.12, .1, 1] },
    material: { baseColor: [.91, .42, .21], metallic: .85 },
    onState(state) {
      slider.disabled = state !== "ready";
      status.value = state === "ready" ? "" : "Graphics " + state;
    },
    invalidate: paint
  });
  function paint() {
    renderer.draw({ material: { roughness: slider.valueAsNumber } });
  }
  slider.addEventListener("input", paint);
  paint();
</script>
</html>
```

Serve the repository root over HTTP, for example with `python -m http.server --bind 127.0.0.1 4176` using Python 3. Open [the tile](http://127.0.0.1:4176/tile.html). A low roughness concentrates the highlight and a higher value spreads it across the tile.

Keep the source arrays available for context restoration. In a component, disconnect input handlers and call `renderer.dispose()` on removal. See [mesh rendering](MESH_RENDERER.md) for camera controls, lighting and instancing and [capabilities](CAPABILITIES.md) for responsive sizing.

## Animate a fullscreen shader

Open [Penumbra](http://127.0.0.1:4176/examples/penumbra/) on the same static server and scrub to 15.5 seconds. To serve just this example with Node.js, run `node examples/penumbra/serve.mjs` from the repository root and open [port 4174](http://127.0.0.1:4174/).

![A closer view of Penumbra with a bright rim and the ring shadow across the planet](docs/images/eclipse.png)

The browser compiles [`orbit.scene`](examples/penumbra/orbit.scene) once at startup. These keys control how close the planet appears during the orbit.

```text
key zoom 0 1 smooth
key zoom 16500 1.48 smooth
key zoom 32000 1 linear
```

Try changing `1.48` to `1.15` and reload. If you use the dedicated Node.js server, restart it first. At 16.5 seconds the planet will occupy less of the frame. The [fragment shader](examples/penumbra/planet.frag) receives `zoom` as a float uniform. The [scene renderer](SCENE_RENDERER.md) supplies `uResolution` in pixels and `uTime` in seconds.

To sample the same animation on your own page beside `src/`, load the source as text.

```js
import { compileTimeline } from "./src/compiler.mjs";
import { loadTimeline } from "./src/animation.mjs";

const filename = "./examples/penumbra/orbit.scene";
const response = await fetch(filename);
if (!response.ok) throw new Error("Could not load orbit.scene");
const program = compileTimeline(await response.text(), { filename });
const timeline = loadTimeline(program);
console.log(timeline.sample(16500).zoom); // 1.48
```

To serve the demo unchanged, copy `src/` and `examples/penumbra/` to your static host. To ship precompiled JSON, use either [compiler](FORMAT.md) during your build. This command creates `orbit.json` in the checkout.

```sh
node bin/afterframe.mjs timeline examples/penumbra/orbit.scene > orbit.json
```

Fetch `./orbit.json` in your app and use `const program = await response.json()`. You can omit the compiler import.

## Pace an interactive timeline

Call `scene.draw(elapsedMs, intervalMs)` on each frame of continuous motion. On pause or seek, call `scene.draw(elapsedMs)` to reset adaptive resolution and restore the full fitted size. For reduced motion, draw a still and let the viewer start playback. The [Penumbra controller](examples/penumbra/demo.mjs) shows playback, visibility and resize handling.

For a transition that should remain readable after a stall, use a [visual clock](src/visual-clock.mjs) to limit the change in pose per frame. Keep the actual frame interval as the second argument for the budget.

```js
import { createVisualClock } from "./src/visual-clock.mjs";

const clock = createVisualClock({ maxStepMs: 50 });
function drawTransition(timestamp, intervalMs) {
  const time = Math.min(clock.advance(timestamp), scene.durationMs);
  return scene.draw(time, intervalMs);
}
```

The first timestamp anchors the clock at zero. Call `clock.pause()` and `clock.resume()` across hidden periods, then pass a zero interval on the first resumed draw. Call `clock.reset()` for replay. Use the [frame scheduler](src/scheduler.mjs) to coalesce requests and stop when the scene is still.

## Rails integration

Ruby applications can compile timelines and policies without Node.js. Copy [`lib/afterframe.rb`](lib/afterframe.rb) into your application’s `lib/` and place `orbit.scene` in `config/afterframe/`. In `config/initializers/afterframe.rb`, compile once at boot.

```ruby
require "json"
require Rails.root.join("lib/afterframe").to_s

path = Rails.root.join("config/afterframe/orbit.scene")
program = Afterframe.compile(path.read(encoding: "UTF-8"), filename: path.to_s)
Rails.application.config.x.orbit_json = JSON.generate(program)
```

Use the tag helper to escape the JSON in your view.

```erb
<%= tag.canvas width: 800, height: 450, data: { orbit: Rails.application.config.x.orbit_json } %>
```

Serve the runtime modules and trusted shader with your assets. In a browser module, pass `JSON.parse(canvas.dataset.orbit)` as the scene renderer’s `program` and the shader source as its `fragment`. Dispose the renderer when the component disconnects.

## Skip work with a pass policy

A version 1 policy can enable a fast path for an optional custom pass. Declare its trusted contract in `contracts.json` and save the rule in a separate `preview.scene`.

```json
{ "preview": { "glow": "glow_strength" } }
```

```text
scene preview version 1
skip glow when glow_strength is zero
```

Run `node bin/afterframe.mjs policy contracts.json preview.scene > preview.json` or use the [Ruby policy compiler](FORMAT.md). Load the serialized program and test the current signal before drawing.

```js
import { loadProgram } from "./src/runtime.mjs";

const response = await fetch("./preview.json");
const policy = response.ok ? loadProgram(await response.text(), {
  scene: "preview", passes: { glow: "glow_strength" }
}) : null;
const needsGlow = strength => !policy?.shouldSkip("glow", strength);
```

Only numeric zero skips the pass. If any downstream pass reads its output, provide a valid substitute when skipping. Use a [render plan](ARCHITECTURE.md#build-custom-gpu-passes) when the output can persist across frames.
