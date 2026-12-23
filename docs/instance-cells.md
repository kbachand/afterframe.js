# Cull static instances by location

A single `InstancedMesh` lets the GPU draw many copies with one call. If a camera sees only the corner of a neighborhood, that call still submits the entire neighborhood. `partitionInstances` splits a static placement into smaller, independently culled meshes once. The normal renderer checks each occupied cell against the current camera, including a separate shadow camera.

## Try Port Meridian

[![Port Meridian at sunset, with a suspension bridge spanning two illuminated quays](images/port-meridian.png)](../examples/instance-cells/)

From the repository root run `python -m http.server 8000 --bind 127.0.0.1` and open [the waterfront](http://127.0.0.1:8000/examples/instance-cells/) in a WebGL 2 browser. To reproduce the README image, use [the clean harbor view](http://127.0.0.1:8000/examples/instance-cells/?still) at 1680 × 950 and a device pixel ratio of 1. The scene generates its own geometry, lighting, sky and water. No image files are loaded.

Choose **Harbor**, **Bridge** or **Whole city**. **Full batches** submits all objects. **Cells** culls each region independently. **Packed cells** also checks individual objects in cells that cross the camera boundary, then gathers the survivors into one draw per source mesh. Each camera gets its own [persistent view](compact-cells.md) on first use. **Skipped** measures the reduction in submitted triangles across the complete frame. **Compare pixels** renders all three paths at the same size and checks every RGBA pixel. GPU readback runs only when requested.

### How the waterfront is drawn

- The [city generator](../examples/instance-cells/city.js) places 1,892 buildings on two shores. Floor height, glass, blinds and lit rooms depend on the building transform. Their appearance stays stable when instance IDs change. Sorting all three paths by the same cell key keeps the draw order stable where thin details tie in depth.
- The [suspension bridge](../examples/instance-cells/bridge.js) includes hangers, a truss deck and traffic. Five [ferries](../examples/instance-cells/quays.js) sit among the landing stages. The three opaque batches share a unit box. Their material hooks move no vertices, so the example specifies `displacement: 0`.
- A mirrored camera renders those batches at 72% of the drawing buffer dimensions. [Water](../examples/instance-cells/harbor.js) distorts the reflected city, mixes in the [sky](../examples/instance-cells/sky.js) through uncovered pixels and adds wakes near the two closest boats. The eye camera draws the same city, the sky and water, and one depth-tested batch for the glow of visible lamps.
- The last pass combines four filtered samples per output pixel. `planPassResolution` caps the intermediate image at the device budget. It requests up to 1.25× on compact profiles and 1.75× otherwise. The renderer redraws on input, resize and context restoration. This example uses a static sunset and a level water plane.

## Prepare a large mesh across browser tasks

Use `partitionInstanceSteps` when preparing thousands of copies at startup. It yields during position scanning, bucketing and matrix copying. The generator returns the same group as `partitionInstances`. The caller decides how often to return control to the browser. Keep the input geometry, transforms, colors and count stable until completion.

```js
import {partitionInstanceSteps} from './src/engine/index.js';

async function prepare(steps, signal) {
  try {
    for (;;) {
      const deadline = performance.now() + 6;
      do {
        signal?.throwIfAborted();
        const step = steps.next();
        if (step.done) return step.value;
      } while (performance.now() < deadline);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  } finally {
    steps.return();
  }
}

// Use this after changing positions on a mesh that needs smooth normals.
await prepare(mesh.geometry.computeVertexNormalsSteps(), signal);
const cells = await prepare(partitionInstanceSteps(mesh, {cellSize: 8}), signal);
scene.add(cells);
```

`computeVertexNormalsSteps()` accumulates face normals in the same order as `computeVertexNormals()`. It uses one temporary normal buffer and publishes only after normalization finishes. An aborted operation keeps the previous attribute unchanged. Only use this step when regenerating normals is intended. Authored hard edges and custom normals may need to be preserved.

Each yield is a place where the caller can pause. A time budget cannot interrupt a browser allocation or a driver call already in progress. The synchronous APIs remain available for smaller meshes, worker code and offline exports.

## Use the API

```js
import {
  BoxGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Scene, partitionInstances
} from './src/engine/index.js';

const scene = new Scene();
const geometry = new BoxGeometry();
const material = new MeshStandardMaterial({ color: 0x86b3d1 });
const buildings = new InstancedMesh(geometry, material, 4096);
const matrix = new Matrix4();
for (let i = 0; i < buildings.count; i++) {
  const height = 1 + i % 5;
  const x = (i % 64) * 2;
  const z = Math.floor(i / 64) * 2;
  buildings.setMatrixAt(i, matrix.makeScale(1, height, 1).setPosition(x, height / 2, z));
}
const cells = partitionInstances(buildings, { cellSize: 16, maxInstancesPerCell: 128 });
scene.add(cells);
```

- **Placement.** The returned group is detached. For an existing mesh, add the group under the same parent and remove the original from the rendered scene. The helper leaves the input unchanged. It copies local transforms, including manual local matrices, visibility, layer masks, render order and shadow flags. You can move the group as a unit.
- **Grid.** `cellSize` is the positive, finite side length in source-local units. Cells start at the local origin and extend along all three axes. Each instance belongs to the cell containing the center of its transformed geometry bounds. Full object extents contribute to culling even when they cross cell boundaries. `maxInstancesPerCell` is an optional positive integer limiting instances per mesh. The default is unlimited. Overflow creates another mesh in that cell.
- **Picking.** After world matrices have updated, call `const [hit] = raycaster.intersectObject(cells)`. Use `hit && cells.sourceId(hit.object, hit.instanceId)` to recover the original zero-based index. Unknown cells and invalid indices return `undefined`. The mapping preserves identities across regrouping. The ordinary raycaster still visits the instances.
- **Ownership.** Each cell owns a snapshot of its transforms, optional RGB values and source indices. The geometry and material are shared. Rebuild the partition after changing source placements, count, colors or geometry. Calling `cells.dispose()` detaches the group and releases cell buffers and index mappings. It is safe to call twice. Owners dispose the original mesh, geometry, textures and material separately when no longer needed. Call `partitionInstances` again to build a fresh group. Cloning the partition is unsupported.

### Supported input

Use a leaf `InstancedMesh` with automatic world updates, static triangle geometry and one opaque, depth-tested, depth-writing basic, standard, physical or normal material. Supply ordinary affine float matrices and optional per-instance float RGB colors. The active prefix of `source.count` is copied. The new meshes enable frustum culling even if the original mesh had it disabled.

The helper rejects render hooks, custom shader materials, custom depth materials, morphs, extra instanced attributes, transparency, transmission and material arrays. Keep cell transforms and buffers intact. Avoid coincident surfaces whose appearance depends on submission order. The cell layout changes draw order and GPU-local instance numbers. Rebuild the source geometry bounds too if other code relies on manually edited positions.

### Change density or allow bounded displacement

Set `cells.count` to an integer from zero through the original active count. Each cell draws the entries whose original IDs are below that limit. Changing the count uses a binary search per cell and leaves the GPU buffers intact. Restoring the count restores the same IDs. Bounds stay conservative when the count shrinks.

By default, a material with an `onBeforeCompile` hook is rejected. For a compatible built-in material with known deformation, pass `{cellSize: 12, displacement: 0.4}`. This pads the bounding box by 0.4 on every axis in source-local coordinates **after** applying instance matrices. Account for scale and shear when bounding a vertex movement. A one-unit displacement before a tenfold scale needs at least ten units of padding along that axis. The hook must be independent of draw order and local instance numbers. The CPU raycaster still tests the undeformed geometry.

The renderer projects each occupied box onto the six camera plane normals using the full world transform. This keeps long, thin groups from inflating into spheres and lets rotated or sheared groups cross cell boundaries safely.

## Reproduce the checks

```sh
node --test test/instance-cells.test.mjs
AFTERFRAME_PLAYWRIGHT_ROOT=/path/to/project-with-playwright AFTERFRAME_BROWSER=edge node --test test/instance-cells.test.mjs
```

The first command needs only Node.js. The optional [browser setup](../BENCHMARKING.md) accepts `edge`, `chromium`, `firefox` or `webkit`. The test loads the actual example, verifies that all three paths draw nonempty images, compares all pixels, exercises the controls and resizes to a 390 × 844 CSS viewport. It repeats the comparison after WebGL context recovery when the loss extension is present.

### Observed work per frame

At a 980 × 700 CSS viewport, Edge produced a 980 × 505 drawing buffer with six-unit cells. The totals include the mirror, main camera and final image pass. All three views matched pixel for pixel within Edge, Firefox and WebKit. Fonts and wrapping can change canvas dimensions and cell counts across browsers.

| View | Full draws | Cell draws | Packed draws | Full triangles | Cell triangles | Packed triangles | Pixels changed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Harbor | 9 | 490 | 9 | 303,904 | 213,268 | 192,688 | 0 |
| Bridge | 9 | 373 | 9 | 303,904 | 180,688 | 129,856 | 0 |
| Whole city | 9 | 901 | 9 | 303,904 | 303,904 | 303,904 | 0 |
| Harbor at 390 × 544 | 9 | 303 | 9 | 303,904 | 176,584 | 149,836 | 0 |

Packed cells skipped 36.6% of the full harbor triangles on desktop and 50.7% at the smaller size. They skipped 57.3% from the bridge. For the whole city, full batches need no visibility checks and submit the same geometry. A [moving-camera benchmark](../benchmarks/instancing/visibility.md) shows how packing costs can outweigh a reduction in triangle count. Profile your camera paths and hardware before choosing a cell size.
