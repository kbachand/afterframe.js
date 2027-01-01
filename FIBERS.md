# Connect a timeline to a material

To control lights, local transforms, material properties and individual mesh instances from one sample, see [node fibers and Phase Field](docs/node-fibers.md). For mixing, vector arithmetic, reflection and custom attribute updates, see [vector graphs](docs/vector-graphs.md).

A fiber connects one to four timeline tracks to a named material input. A single track drives a scalar. Several tracks drive the components of one vector in declaration order. The renderer also links reflected shader inputs to their owners for each material and program variant. Both layers run in the caller's draw loop. They create no threads or background frame requests.

For example, give the hub in the [gyroscope](SCENE_GRAPH.md) an animated metallic finish. Save this as `alloy.scene` and run `node bin/afterframe.mjs timeline alloy.scene > alloy.json` from the project root. The [scene language guide](FORMAT.md#compile-a-scene) also shows how to compile in the browser or with Ruby.

```text
scene alloy version 2
duration 1000
fiber mix -> metalness
key mix 0 0 smooth
key mix 1000 1 linear
```

Import the loader and binding function in `gyroscope.js`. Load the JSON once during initialization. Pass the loaded timeline to `mountGyroscope` as a second argument.

```js
import {loadTimeline} from './src/animation.mjs';
import {createFiber} from './src/engine/index.js';

const response = await fetch('./alloy.json');
if (!response.ok) throw new Error('Cannot load material timeline');
const alloy = loadTimeline(await response.json());
```

In `mountGyroscope`, after creating `enamel` and before the first draw, expose the cell to the shader and link the input.

```js
const metalness = {value: 0};
enamel.onBeforeCompile = shader => {
  shader.uniforms.metalness = metalness;
};
const finish = createFiber(alloy, {metalness});
```

Call `finish.sample(timeMs)` before `renderer.render(scene, camera)`. With the supplied keys, `finish.sample(500)` produces a metalness of 0.5. Use elapsed time in milliseconds, or scrub it with a slider and call `invalidate()`. A repeated sample only writes to cells that differ. Sampling returns the current track values in a reused object. Pass a second output object if you need to retain a sample. Call `finish.dispose()` when disposing the scene.

## Animate an RGB color

Save the following as `beacon.scene`, then run `node bin/afterframe.mjs timeline beacon.scene > beacon.json`. These three scalar tracks animate a material from amber to blue. The shader receives linear RGB values.

```text
scene beacon version 2
duration 1000
fiber red green blue -> diffuse
key red 0 0.9 linear
key red 1000 0.02 linear
key green 0 0.08 smooth
key green 1000 0.52 linear
key blue 0 0.02 linear
key blue 1000 0.85 linear
```

With the imports above, install the following binding before the first draw of a new material. Assign `lamp` to a mesh in your scene.

```js
import {MeshBasicMaterial} from './src/engine/index.js';

const response = await fetch('./beacon.json');
if (!response.ok) throw new Error('Cannot load beacon timeline');
const beacon = loadTimeline(await response.json());
const diffuse = {value: new Float32Array(3)};
const lamp = new MeshBasicMaterial();
lamp.onBeforeCompile = shader => { shader.uniforms.diffuse = diffuse; };
const color = createFiber(beacon, {diffuse});
color.sample(500); // diffuse.value is approximately [0.46, 0.30, 0.435]
```

Call `color.sample(timeMs)` before each draw. Call `color.dispose()` when the scene ends. The connection updates the same typed array in place. The renderer can skip a vector upload when every component matches the preceding draw.

| Declaration | Supplied cell | Shader type |
| --- | --- | --- |
| `fiber strength -> gain` | `{value: 0}` | `float` |
| `fiber u v -> offset` | `{value: new Float32Array(2)}` | `vec2` |
| `fiber x y z -> direction` | `{value: new Float32Array(3)}` | `vec3` |
| `fiber r g b a -> tint` | `{value: new Float32Array(4)}` | `vec4` |

Allocate one cell per slot. Vectors need finite components in a `Float32Array` of the declared length. Two views may share an ordinary `ArrayBuffer` if their byte ranges are disjoint. Shared memory is rejected. Keep the views attached and the scalar cells writable. Reconnect after replacing a vector or cell. The optional output record passed to `sample` must be separate from the cells and the slot table.

The binder stages and validates all component values before updating any cell. It allocates staging storage once when linking. Vector writes use float32 precision. Scalar cells and the returned track record keep JavaScript number precision. Each track retains its own easing and key times. For a unit direction, normalize the interpolated components in your application or shader. Arbitrary side effects or exceptions in application setters cannot be rolled back.

Run `node --test test/compiler.test.mjs test/vector-fibers.test.mjs` to check the compiler and runtime. With the [optional Playwright environment](BENCHMARKING.md), the browser also compiles this example, draws its colors through WebGL 2 and verifies that seeking back restores the original pixel.

## How the connection works

1. The [compiler](FORMAT.md) checks each track and slot. The timeline loader checks the compiled data again. The binding receives only the cells the application explicitly supplies.
2. After linking a shader, the renderer reflects its active inputs once. The first draw of each variant separates shared pass inputs, per-object transforms, material fields, custom cells and samplers. Texture units follow reflection order even if two materials share a program.
3. Later draws visit those bindings directly. Per-pass inputs can be shared across objects. A custom override invalidates the corresponding shared value. Component snapshots catch in-place changes to vectors and matrices. Texture revisions drive image uploads.
4. Replacing a custom cell with another cell of the same name is supported. Reconnect the timeline to that new cell. When adding a new input or changing a shader, set `material.needsUpdate = true` so its variant is linked again. Context restoration reconstructs GPU bindings from the current material data.

A fiber accepts finite scalar signals. A slot cannot execute a script or access an arbitrary object path. The CPU still submits WebGL 2 commands through the browser and the driver compiles GLSL. Binding changes reduce input lookup work. They do not reduce the shading or geometry work required for a given image.

Each compiled track keeps its last sample time and numeric result. Readers sampling the same time reuse the interpolation, even with separate output records. Each call still fills the supplied record. Changing it cannot modify the timeline or another reader. Seeking to a different time recomputes the sample.

## Measured CPU cost

The [binding benchmark](benchmarks/bindings/README.md) compares the original lookup loop with linked dispatch. In a two-pass, 512-draw synthetic test on one desktop, median dispatch time fell from 0.208 to 0.117 ms. Both paths produced the same 12,960 test writes across the verification cases. This measurement excludes GL calls, driver work and shader execution. See the [complete browser benchmark](benchmarks/instancing/README.md) for separate submission and frame interval measurements.

## GPU interface

The WebGL 2 backend reflects the active inputs of each linked shader. Their actual GLSL types select `uniform1f`, vector, matrix or sampler setters. Input names are resolved during linking. Scalar, vector, matrix and short float-array snapshots are shared by the linked program so switching materials cannot silently reuse a different value. The array cache covers at most 64 components. Larger arrays stream directly. Texture uploads remain revision-based. A draw fiber selects the program, applies changed raster state, writes inputs and sends the draw through the [command stream](DRAW_STREAMS.md).

Single matrix bindings compare values at source precision and reuse float32 storage for GPU uploads. With [independent transform batches](SCENE_GRAPH.md#batch-meshes-with-independent-transforms), a per-vertex slot selects the world, view-relative and normal matrices. The CPU writes into reusable typed arrays and sends the group through the linked program. The browser and graphics driver remain responsible for the device commands.

For [opaque depth prepasses](SCENE_GRAPH.md#reduce-shading-on-overlapping-opaque-triangles), a draw fiber binds the shader and inputs once. It reuses them for a color-masked depth draw and the final color draw. Depth-only shadow variants also omit the stock alpha discard for untextured, unmasked casters with an unchanged depth fragment shader.

The [browser test](test/scene-graph.test.mjs) instruments real WebGL calls on a mesh. It checks a first draw, an identical draw and an in-place edit to one float in an array, then compares framebuffer pixels. A separate test changes a material with a timeline and verifies that returning to the original key restores the image.
