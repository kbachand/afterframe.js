# Afterframe.js · JavaScript 3D Library

Build interactive 3D scenes in the browser with a WebGL 2 renderer, physical materials and a small animation language. The runtime ships as standard ES modules with no third-party dependencies.

[Get started](GETTING_STARTED.md) · [Scene graph](SCENE_GRAPH.md) · [Examples](#more-examples) · [Benchmarks](BENCHMARKING.md)

[![AF / 35, a vermilion rangefinder with a pebbled leather grip, brushed aluminium top plate and coated lens, rendered in Afterframe.js](docs/images/rangefinder.png)](examples/rangefinder/)

## Try the rangefinder

Serve the checkout with Python 3 or your preferred static server. No build step is required.

```sh
git clone https://github.com/kbachand/afterframe.js.git
cd afterframe.js
python -m http.server 8000 --bind 127.0.0.1
```

Open [AF / 35](http://127.0.0.1:8000/examples/rangefinder/) in a WebGL 2 browser. Drag to orbit, scroll or pinch to zoom, and try the three finishes. Watch the iris close as you move the aperture from ƒ/1.4 to ƒ/16.

Orbit toward the shutter dial to see light catch the leather grain and sweep across the brushed aluminium. Turn the camera around to see the film door and its ISO 400 reminder card.

The [surface shaders](examples/rangefinder/surfaces.mjs) share one 256 × 256 texture generated at startup. Two channels tilt the surface normals, one varies the leather’s color and roughness, and the last supplies fine machining marks. Switching finishes reuses the same texture. The [model](examples/rangefinder/instrument.mjs) adds turned controls, instanced dial ridges and engraved markings. The [studio shaders](examples/rangefinder/studio.mjs) simulate the iris, reflections and soft contact shadow.

The [viewer](examples/rangefinder/main.mjs) redraws on demand. To reproduce the image above, open the [clean view](http://127.0.0.1:8000/examples/rangefinder/?still) at 1680 × 950 with a device pixel ratio of 1.

## Adaptive rendering

[Carbon Fiber](docs/frame-feedback.md#carbon-fiber) uses frame cadence, CPU time and asynchronous GPU readings to raise a pass from LITE through BALANCED to HIGH when the device has room. A single vector graph can feed sampling decisions into shader controls and individual mesh instances. You choose the starting quality, allocation ceiling and which visual details can change.

In a [1,024-instance animation test](benchmarks/node-fibers/README.md), updating 3,072 connected values took **77 µs per moving pose**, down from 146 µs on the previous revision. The [1080p lighting study](benchmarks/light-volumes/README.md) measured a **40.2% reduction in GPU time** between two earlier revisions with identical reference frames. Each report includes the workload, machine and reproduction steps.

## More examples

| [Port Meridian](docs/instance-cells.md) | [Phase Field](docs/node-fibers.md) |
| --- | --- |
| [![Harbor bridges and the lights of Port Meridian](docs/images/port-meridian.png)](docs/instance-cells.md) | [![Forty-nine opal lamps moving in brass cradles](docs/images/phase-field.png)](docs/node-fibers.md) |
| [Explore the city](http://127.0.0.1:8000/examples/instance-cells/) with the same server. Compare full batches and spatial cells across 2,856 buildings. Check the draw counts and compare the rendered pixels. | [Play the sculpture](http://127.0.0.1:8000/examples/node-fibers/). Pause the wave and move the sun. A [vector graph](docs/vector-graphs.md) connects the direction, color and strength of the light. |

### Penumbra

[![A banded planet and its illuminated rings against a star field](docs/images/penumbra.png)](examples/penumbra/)

With Node.js and Ruby installed, run `node examples/penumbra/serve.mjs`. Open [Penumbra](http://127.0.0.1:4174/) and play the 32-second orbit, or seek to 15.5 seconds for [the eclipse](docs/images/eclipse.png).

The server compiles [four animation tracks](examples/penumbra/orbit.scene) to JSON. The [player](examples/penumbra/demo.mjs) binds them to a [fullscreen shader](examples/penumbra/planet.frag) that draws the atmosphere, rings, shadows and moon.

## Rendering APIs

| Task | Entry point | What Afterframe handles |
| --- | --- | --- |
| Build interactive 3D scenes | [`AfterframeRenderer`](SCENE_GRAPH.md) | Hierarchies, cameras, controls, materials, lights, shadows, textures, postprocessing and context recovery |
| Connect a simulation or timeline to scene data | [Vector graphs and node fibers](docs/vector-graphs.md) | Shared scalar and vector math, material inputs, lights, uniforms and partial attribute uploads |
| Draw a 3D object or many copies of it | [`createMeshRenderer`](MESH_RENDERER.md) | Indexed geometry, instance transforms, perspective camera, lighting and metallic-roughness shading |
| Animate a fullscreen effect | [`createSceneRenderer`](SCENE_RENDERER.md) | Timeline sampling, uniform binding, a fullscreen triangle and optional adaptive resolution |
| Submit geometry and measure GPU time | [Draw streams and timers](DRAW_STREAMS.md) | Indexed and instanced draws, optional multi-draw batching and nonblocking samples |
| Build custom passes | [`createWebGL2Renderer`](ARCHITECTURE.md#build-custom-gpu-passes) | Shader compilation, scoped GPU objects, cleanup and context restoration |

Start with [a working mesh and an animated scene](GETTING_STARTED.md). [Move mesh instances efficiently](docs/mesh-updates.md) when only part of the scene changes. Ruby is needed to compile `.scene` source. Meshes, custom passes and precompiled timelines run directly in the browser.

## Guides

- [Frame preparation](docs/frame-preparation.md) spreads setup work across browser tasks. [Frame feedback](docs/frame-feedback.md) connects CPU and GPU timings to live scene adjustments.
- [Opaque surface depth options](SCENE_GRAPH.md#reduce-shading-on-overlapping-opaque-triangles) reduce hidden shading and expose the cost of an optional depth pass.
- [Instance cells](docs/instance-cells.md) let the camera skip entire regions of a large static layout. [Incremental mesh preparation](docs/instance-cells.md#prepare-a-large-mesh-across-browser-tasks) spreads normals and spatial partitioning across browser tasks. [Instance batches](docs/instance-batches.md) combine adjacent groups of moving copies while preserving transparent order.
- [Independent transform batches](SCENE_GRAPH.md#batch-meshes-with-independent-transforms) let compatible moving parts with different geometry share a draw.
- [Material fibers](FIBERS.md) connect scalar tracks and packed vectors to shader inputs and explain how linked draws reuse driver state.
- [Scene language](FORMAT.md) covers keyframes, easing, surface versions and pass policies.
- [Capabilities](CAPABILITIES.md) explains how to fit a drawing buffer to the current device. [Frame budgets](FRAME_BUDGET.md) adapt resolution during playback.
- [Architecture](ARCHITECTURE.md) covers frame scheduling, reusable passes, resource lifetime and optional WebGPU compute.
- [Lighting measurements](benchmarks/light-volumes/README.md) cover twelve moving lights at 1080p. [Node update measurements](benchmarks/node-fibers/README.md) compare ways to animate 1,024 instances.
- [Testing and performance](BENCHMARKING.md) includes the Penumbra browser verifier and a cross-device measurement protocol. [Transform timings](benchmarks/transforms/README.md) cover static, partly animated and fully animated hierarchies. [Matched instancing results](benchmarks/instancing/README.md) include the workload, frame samples and competing engine versions.
- [Security](SECURITY.md) covers validation and resource ownership.

Released under the [MIT License](LICENSE).
