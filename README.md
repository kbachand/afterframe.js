# Afterframe.js

Afterframe.js is a JavaScript 3D library with its own WebGL 2 renderer and a small scene language. The browser runtime uses standard ES modules and has no third-party dependencies.

[Draw a lit mesh](GETTING_STARTED.md#draw-an-indexed-mesh) with JavaScript, [animate a fullscreen shader](GETTING_STARTED.md#animate-a-fullscreen-shader) with a timeline, or [build custom GPU passes](ARCHITECTURE.md#build-custom-gpu-passes).

![Penumbra, a banded planet surrounded by illuminated rings against a star field](docs/images/penumbra.png)

## Run Penumbra

With Git, Node.js and Ruby on your path, run the following commands.

```sh
git clone https://github.com/kbachand/afterframe.js.git
cd afterframe.js
node examples/penumbra/serve.mjs
```

Open [Penumbra](http://127.0.0.1:4174/) in a WebGL 2 browser. Drag the slider to 15.5 seconds to see [the shadowed side of the same planet](docs/images/eclipse.png). Press **Play** to follow the moon through the 32-second orbit.

The server compiles [four animation tracks](examples/penumbra/orbit.scene) to JSON at startup. Each frame, Afterframe binds their values to [one fragment shader](examples/penumbra/planet.frag) that draws the atmosphere, rings, shadows and moon. The [demo code](examples/penumbra/demo.mjs) shows how to resize, seek and pause for reduced motion.

<details>
<summary>See the eclipse at 15.5 seconds</summary>

![A closer view of the darkened planet and its illuminated rings](docs/images/eclipse.png)

</details>

## Explore Port Meridian

![A harbor bridge and the evening lights of Port Meridian rendered in Afterframe.js](docs/images/port-meridian.png)

[Run the interactive city](docs/instance-cells.md) and move between the harbor, downtown and a view of all 2,856 buildings. Compare the two rendering paths pixel by pixel. The live counters show when skipping distant geometry justifies more draw calls.

## Play Phase Field

[![Phase Field, a moving array of opal lamps in brass cradles](docs/images/phase-field.png)](docs/node-fibers.md)

[Connect frame timings to a vector graph](docs/frame-feedback.md) to adjust effects when the CPU or GPU comes under sustained load. [Measure lighting and material costs](benchmarks/light-volumes/README.md) on a 1080p scene with twelve moving lights. [Compare node update costs](benchmarks/node-fibers/README.md) for 1,024 animated instances.

[Animate 49 lamps](docs/node-fibers.md) and try the independent daylight slider. Pause the wave, then move the sun to see the glass, brass and pools of light respond together. The [vector graph](docs/vector-graphs.md) computes the light direction, color and strength. The [rendering guide](docs/frame-preparation.md) shows how to prepare a large scene and reuse camera transforms.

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

- [Opaque surface depth options](SCENE_GRAPH.md#reduce-shading-on-overlapping-opaque-triangles) reduce hidden shading and expose the cost of an optional depth pass.
- [Instance cells](docs/instance-cells.md) let the camera skip entire regions of a large static layout. [Incremental mesh preparation](docs/instance-cells.md#prepare-a-large-mesh-across-browser-tasks) spreads normals and spatial partitioning across browser tasks. [Instance batches](docs/instance-batches.md) combine adjacent groups of moving copies while preserving transparent order.
- [Independent transform batches](SCENE_GRAPH.md#batch-meshes-with-independent-transforms) let compatible moving parts with different geometry share a draw.
- [Material fibers](FIBERS.md) connect scalar tracks and packed vectors to shader inputs and explain how linked draws reuse driver state.
- [Scene language](FORMAT.md) covers keyframes, easing, surface versions and pass policies.
- [Capabilities](CAPABILITIES.md) explains how to fit a drawing buffer to the current device. [Frame budgets](FRAME_BUDGET.md) adapt resolution during playback.
- [Architecture](ARCHITECTURE.md) covers frame scheduling, reusable passes, resource lifetime and optional WebGPU compute.
- [Testing and performance](BENCHMARKING.md) includes the Penumbra browser verifier and a cross-device measurement protocol. [Transform timings](benchmarks/transforms/README.md) cover static, partly animated and fully animated hierarchies. [Matched instancing results](benchmarks/instancing/README.md) include the workload, frame samples and competing engine versions.
- [Security](SECURITY.md) covers validation and resource ownership.

Released under the [MIT License](LICENSE).
