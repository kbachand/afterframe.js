# Cull static instances by location

A single `InstancedMesh` lets the GPU draw many copies with one call. If a camera sees only the corner of a neighborhood, that call still submits the entire neighborhood. `partitionInstances` splits a static placement into smaller, independently culled meshes once. The normal renderer checks each occupied cell against the current camera, including a separate shadow camera.

## Try Port Meridian

From the repository root run `python -m http.server 8000 --bind 127.0.0.1` and open [the waterfront](http://127.0.0.1:8000/examples/instance-cells/). The [example](../examples/instance-cells/city.js) generates 2,856 buildings, their windows, the quays, lamps and three bridges. It runs directly in a WebGL 2 browser with no package installation.

Choose **Harbor**, **District** or **Whole city**, then switch between **Full batches** and **Cells**. **Skipped** is the reduction in submitted triangles relative to the three original batches. **Compare pixels** renders both paths at the same size and compares every RGBA pixel. Readback blocks the GPU and only runs when requested.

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

The first command needs only Node.js. The optional [browser setup](../BENCHMARKING.md) accepts `edge`, `chromium`, `firefox` or `webkit`. The test loads the actual example, verifies that both paths draw nonempty images, compares all pixels, exercises the controls and resizes to a 390 × 844 CSS viewport. It repeats the comparison after WebGL context recovery when the loss extension is present.

### Observed work per frame

Desktop Edge and Firefox produced these results at 980 × 505 drawing pixels with eight-unit cells. WebKit also matched every pixel at its own canvas dimensions. The checks compare images within each browser. Toolbar wrapping, fonts and the resulting canvas aspect can change cell counts.

| View | Original draws | Cell draws | Original triangles | Cell triangles | Pixels changed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Harbor | 3 | 72 | 96,084 | 31,332 | 0 |
| District | 3 | 126 | 96,084 | 55,080 | 0 |
| Whole city | 3 | 215 | 96,084 | 96,084 | 0 |

Harbor submitted 66.3% fewer triangles. Whole city kept all geometry and required 212 more calls. Use larger cells when submission overhead dominates. Keep the original batch when most instances are usually visible. Smaller cells can help when each instance contains expensive geometry and the camera sees a small region. Account for extra buffers, partition construction and each additional pass. Measure frame time on target hardware separately before drawing conclusions about speed.
