<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/afterframe-dark.svg">
    <img src="docs/brand/afterframe-light.svg" width="504" alt="Afterframe.js">
  </picture>
</h1>

<p align="center">
  <strong>JavaScript 3D Library</strong><br>
  Build interactive scenes in the browser with WebGL 2, physical materials and a small animation language.<br>
  The renderer and scene compiler ship as standard ES modules with no third-party dependencies.
</p>

<p align="center">
  <a href="GETTING_STARTED.md">Get&nbsp;started</a> &nbsp;
  <a href="SCENE_GRAPH.md">Scene&nbsp;graph</a> &nbsp;
  <a href="SCENE_GRAPH.md#reuse-a-directional-shadow-while-the-camera-moves">Shadow&nbsp;caching</a> &nbsp;
  <a href="docs/charts.md">Interactive&nbsp;charts</a> &nbsp;
  <a href="#more-examples">Examples</a> &nbsp;
  <a href="BENCHMARKING.md">Benchmarks</a>
</p>

[![Calibre 01 in Afterframe.js, with a sunray dial and a cutaway showing the moving train](docs/images/calibre.png)](examples/calibre/)

## Use Afterframe.js

Serve the `src/` directory alongside your page and import the engine from a module script. Any static host works. You can build scenes entirely in JavaScript.

```js
import { Scene, PerspectiveCamera, AfterframeRenderer } from "./src/engine/index.js";
```

For a project with a bundler, install the local checkout with `npm install ../afterframe.js` and import from `"afterframe.js"`. [Draw your first mesh](GETTING_STARTED.md) or [build an interactive scene](SCENE_GRAPH.md).

The optional [scene language](FORMAT.md) works in the browser, in a JavaScript build step, or through the [Ruby and Rails integration](GETTING_STARTED.md#rails-integration). Any backend can serve the resulting JSON.

## Explore Calibre 01

Serve the checkout with Python 3 or your preferred static server. No build step is required.

```sh
git clone https://github.com/kbachand/afterframe.js.git
cd afterframe.js
python -m http.server 8000 --bind 127.0.0.1
```

Open [Calibre 01](http://127.0.0.1:8000/examples/calibre/) in a WebGL 2 browser. Drag, pinch or scroll to inspect the watch. With the canvas focused, use the arrow keys and + or −. Select **Movement** for the balance wheel or **Crown** to inspect the flutes. Move the light to see how flat, turned and brushed surfaces reflect the same studio.

The [movement](examples/calibre/movement.mjs) groups static geometry by finish. Three toothed wheels share a pitch and turn in proportion to their tooth counts. The [shaders](examples/calibre/surfaces.mjs) use procedural engraving, analytic reflections and hand shadows. The timing is illustrative. This example uses direct multisampled rendering with bounded supersampling and keeps the whole watch in focus. Pause stops the render loop once the camera settles.

For camera effects in other projects, see [depth-aware focus](docs/lens-pass.md). See the [matched Three.js workloads](benchmarks/three-scenes/README.md) for measurements of CPU submission and GPU time.

## Try the rangefinder

[![AF / 35, a vermilion rangefinder with a pebbled leather grip, brushed aluminium top plate and coated lens, rendered in Afterframe.js](docs/images/rangefinder.png)](examples/rangefinder/)

Open [AF / 35](http://127.0.0.1:8000/examples/rangefinder/) in a WebGL 2 browser. Drag to orbit, scroll or pinch to zoom, and try the three finishes. Watch the iris close as you move the aperture from ƒ/1.4 to ƒ/16.

Orbit toward the shutter dial to see light catch the leather grain and sweep across the brushed aluminium. Turn the camera around to see the film door and its ISO 400 reminder card.

The [surface shaders](examples/rangefinder/surfaces.mjs) share one 256 × 256 texture generated at startup. Two channels tilt the surface normals, one varies the leather’s color and roughness, and the last supplies fine machining marks. Switching finishes reuses the same texture. The [model](examples/rangefinder/instrument.mjs) adds turned controls, instanced dial ridges and engraved markings. The [studio shaders](examples/rangefinder/studio.mjs) simulate the iris, reflections and soft contact shadow.

The [viewer](examples/rangefinder/main.mjs) redraws on demand. To reproduce the image above, open the [clean view](http://127.0.0.1:8000/examples/rangefinder/?still) at 1680 × 950 with a device pixel ratio of 1.

## Adaptive rendering

[Match a faster display](docs/frame-feedback.md#match-a-faster-display) to budget optional supersampling against the actual animation cadence. Automatic GPU sampling backs off during light frames. [Reuse opaque color](SCENE_GRAPH.md#reuse-opaque-color-for-refraction) to avoid redrawing opaque meshes behind glass on compatible HDR targets. [Filter glossy highlights](docs/specular-aa.md) to keep small curved surfaces steadier during motion.

In a [moving-camera benchmark](benchmarks/render-order/README.md), reusing draw order reduced CPU preparation time by **36–47%** for 512 and 2,048 visible meshes. The benchmark checks the exact submission sequence and excludes GPU work.

[Adaptive detail](docs/frame-feedback.md#adaptive-detail-for-small-surfaces) gives small canvases extra samples when measurements allow. The same controller can size a direct renderer, an HDR pass and its visible output. [Carbon network sensing](docs/frame-feedback.md#carbon-network-sensing) exposes a reusable vector for optional downloads as connectivity changes. [GPU feedback](docs/frame-feedback.md#nonblocking-animation-feedback) lets an animation coalesce frames while the previous submission is busy. Both keep visual quality under application control.

[Carbon Fiber](docs/frame-feedback.md#carbon-fiber) uses frame cadence, CPU time and asynchronous GPU readings to raise a pass from LITE through BALANCED to HIGH when the device has room. A single vector graph can feed sampling decisions into shader controls and individual mesh instances. You choose the starting quality, allocation ceiling and which visual details can change.

[Shared Carbon feedback](docs/frame-feedback.md#share-gpu-feedback-across-canvases) spreads GPU timing queries across active charts and scenes. It checks their combined costs before granting extra pixels to a view. Each canvas keeps its own render loop.

[Starting a second canvas](docs/frame-feedback.md#starting-a-second-canvas) shows how to spread first-use GPU work across short submissions while another scene animates. The final render uses the same geometry, lighting and resolution.

A [vector graph](docs/vector-graphs.md) tracks which inputs changed. In a [16-branch test](benchmarks/node-fibers/README.md), changing one input took **1.64 µs** of CPU time per sample, down from 6.38 µs. With all inputs moving, it took 5.07 µs, down from 6.19 µs. [Updating 1,024 moving instances](benchmarks/mesh-updates/README.md) through connected nodes took **55.36 µs** per pose, down from 78.40 µs. These are paired Node.js measurements on one desktop CPU, before GPU submission.

## More examples

### Bankshot

[Play Bankshot](http://127.0.0.1:8000/examples/bankshot/) on the same server. Drag the paddle or use the arrow keys to light five targets in one rally. Its [fixed-step simulation](docs/fixed-step.md) runs the ball and paddle at 120 ticks per second. Interpolation smooths motion between ticks, and bounded catch-up limits the work after a stall.

### Spectrum atlas

[![A 3D signal surface with a linked frequency trace and sample controls](docs/images/spectrum-atlas.png)](docs/charts.md)

[Explore the interactive atlas](http://127.0.0.1:8000/examples/spectrum/) on the same server. Rotate the surface, sweep through time and inspect any of the 24,321 synthetic samples. A shared row drives a lit WebGL 2 mesh and a responsive SVG trace. The trace remains available without WebGL.

[Build a chart](docs/charts.md) with exact fiber readouts, a peak-preserving index and in-place mesh updates. In a [CPU test](benchmarks/charts/README.md) with 160,003 samples, switching resolutions took 185 µs using the prepared index and 552 µs rescanning the same values. The index costs time and memory up front. The benchmark includes the setup and one-off tradeoffs.

### Port Meridian

[![Sunset across Port Meridian, with ferries under a suspension bridge and high-rise windows reflected in the harbor](docs/images/port-meridian.png)](docs/instance-cells.md)

[Open the harbor](http://127.0.0.1:8000/examples/instance-cells/) on the same server. Look across the water, move up to the [bridge](http://127.0.0.1:8000/examples/instance-cells/?view=crossing) or pull back to see the whole city. A second camera below the waterline captures the skyline and bridge. The water shader breaks up that reflection with ripples and fills the gaps with the evening sky.

The [city](examples/instance-cells/city.js) has 1,892 buildings. Switch from **Full batches** to **Cells** to see how much geometry each camera can skip. **[Packed cells](docs/compact-cells.md)** also checks individual buildings along the edges of the view and draws each visible set in one call. **Compare pixels** checks all three images at your current resolution. [See the measurements and source](docs/instance-cells.md#observed-work-per-frame).

### Phase Field

[![Forty-nine opal lamps moving in copper cradles](docs/images/phase-field.png)](docs/node-fibers.md)

[Play the sculpture](http://127.0.0.1:8000/examples/node-fibers/). Tap an opal lamp to send a wave of light through the array. Drag across the recessed sockets to layer ripples, or pause to hold a shape and move the sun. A [vector graph](docs/vector-graphs.md) connects the direction, color and strength of the light.

[Frame input](docs/interaction.md) combines drag and pinch events before a camera update. In a [96-frame camera comparison](benchmarks/orbit-input/README.md), twelve mouse moves took 12.08 µs per frame versus 33.54 µs in the earlier implementation. The new path keeps the same camera poses.

### Penumbra

[![A banded planet and its illuminated rings against a star field](docs/images/penumbra.png)](examples/penumbra/)

Open [Penumbra](http://127.0.0.1:8000/examples/penumbra/) on the same static server. Play the 32-second orbit or seek to 15.5 seconds for [the eclipse](docs/images/eclipse.png).

The [player](examples/penumbra/demo.mjs) compiles [four animation tracks](examples/penumbra/orbit.scene) in the browser and binds them to a [fullscreen shader](examples/penumbra/planet.frag) that draws the atmosphere, rings, shadows and moon.

## Rendering APIs

| Task | Entry point | What Afterframe handles |
| --- | --- | --- |
| Build interactive 3D scenes | [`AfterframeRenderer`](SCENE_GRAPH.md) | Hierarchies, cameras, controls, materials, lights, shadows, textures, postprocessing and context recovery |
| Plot a series or a 3D scalar field | [Interactive charts](docs/charts.md) | Responsive SVG, precise probes, reusable surface geometry and a shared wire grid |
| Connect a simulation or timeline to scene data | [Vector graphs and node fibers](docs/vector-graphs.md) | Shared scalar and vector math, material inputs, lights, uniforms and partial attribute uploads |
| Draw a 3D object or many copies of it | [`createMeshRenderer`](MESH_RENDERER.md) | Indexed geometry, instance transforms, perspective camera, lighting and metallic-roughness shading |
| Animate a fullscreen effect | [`createSceneRenderer`](SCENE_RENDERER.md) | Timeline sampling, uniform binding, a fullscreen triangle and optional adaptive resolution |
| Submit geometry and measure GPU time | [Draw streams and timers](DRAW_STREAMS.md) | Indexed and instanced draws, optional multi-draw batching and nonblocking samples |
| Build custom passes | [`createWebGL2Renderer`](ARCHITECTURE.md#build-custom-gpu-passes) | Shader compilation, scoped GPU objects, cleanup and context restoration |

Start with [a working mesh and an animated scene](GETTING_STARTED.md). [Move mesh instances efficiently](docs/mesh-updates.md) when only part of the scene changes.

## Guides

- [Frame preparation](docs/frame-preparation.md) spreads setup work across browser tasks. [Frame feedback](docs/frame-feedback.md) connects CPU and GPU timings to live scene adjustments.
- [Adaptive depth passes](docs/adaptive-depth.md) compare both draw paths with Carbon's GPU timings. [Automatic mesh refinement](docs/compact-cells.md) balances boundary checks against the geometry saved. [Compare CPU and GPU costs](docs/draw-costs.md) for single batches, overlapping geometry and moving cameras. [See the follow-up tests](docs/opaque-visibility.md) for automatic opaque lighting and reuse of visible rows.
- [Lighting in a single draw](docs/ambient-lighting.md) shows when built-in materials can skip sky calculations and how the GPU timings compare across workloads.
- [Custom lighting](docs/shared-brdf.md) shares view-dependent reflection terms across lights while keeping per-light transmission.
- [Opaque surface depth options](SCENE_GRAPH.md#reduce-shading-on-overlapping-opaque-triangles) reduce hidden shading and expose the cost of an optional depth pass.
- [Instance cells](docs/instance-cells.md) let the camera skip entire regions of a large static layout. [Incremental mesh preparation](docs/instance-cells.md#prepare-a-large-mesh-across-browser-tasks) spreads normals and spatial partitioning across browser tasks. [Instance batches](docs/instance-batches.md) combine adjacent groups of moving copies while preserving transparent order.
- [Independent transform batches](SCENE_GRAPH.md#batch-meshes-with-independent-transforms) let compatible moving parts with different geometry share a draw.
- [Texture regions and octahedral directions](docs/texture-regions.md) let you update rectangular parts of a texture and share compact directions between JavaScript and shaders.
- [Material fibers](FIBERS.md) connect scalar tracks and packed vectors to shader inputs and explain how linked draws reuse driver state.
- [Scene language](FORMAT.md) covers keyframes, easing, surface versions and pass policies.
- [Capabilities](CAPABILITIES.md) explains how to fit a drawing buffer to the current device. [Frame budgets](FRAME_BUDGET.md) adapt resolution during playback.
- [Architecture](ARCHITECTURE.md) covers frame scheduling, reusable passes, resource lifetime and optional WebGPU compute.
- [Lighting measurements](benchmarks/light-volumes/README.md) cover twelve moving lights at 1080p. [Node update measurements](benchmarks/node-fibers/README.md) compare ways to animate 1,024 instances.
- [Testing and performance](BENCHMARKING.md) includes the Penumbra browser verifier and a cross-device measurement protocol. [Transform timings](benchmarks/transforms/README.md) cover static, partly animated and fully animated hierarchies. [Matched instancing results](benchmarks/instancing/README.md) include the workload, frame samples and competing engine versions. [Moving through a large scene](benchmarks/instancing/visibility.md) compares full batches, spatial groups and packed cells on the same camera path.
- [Security](SECURITY.md) covers validation and resource ownership.

[Afterframe.js logo files](docs/brand/) · Released under the [MIT License](LICENSE).
