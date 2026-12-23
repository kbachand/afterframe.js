# Move mesh instances efficiently

Use `renderer.updateInstances(first, matrices)` when a few copies of an
[indexed mesh](../MESH_RENDERER.md) move. The renderer retains the vertex and
index buffers, updates the affected transforms, and draws the batch together.

## Edit a scene graph mesh

For a scene graph `InstancedMesh`, use `createInstanceUpdates`. The packed setters accept one or more consecutive XYZ or RGB triples. Each call validates the whole input before writing its first row. Use `setPosition` and `setColor` for isolated changes.

```js
import {
  BoxGeometry, Color, InstancedMesh, MeshStandardMaterial, createInstanceUpdates
} from '../src/engine/index.js';

const boxes = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 12);
boxes.setColorAt(0, new Color(1, 1, 1)); // Allocate instance colors before linking.
const edits = createInstanceUpdates(boxes);
const positions = new Float32Array([2, 1, 0, 3, 1, 0]);
const colors = new Float32Array([1, .3, .1, .1, .4, 1]);

// Edit instances 4 and 5. Reuse the source arrays for the next frame.
const changedComponents = edits.setPositions(4, positions).setColors(4, colors).flush();
// Call edits.dispose() when the application releases the mesh.
```

The first argument is a zero-based row within allocated capacity. Pass a nonempty, non-shared `Float32Array` of finite values with three components per row. Subarrays work. Overlapping source and destination views use a snapshot so an in-place shift keeps its original values. Position edits retain rotation and scale. Color edits require a color buffer. Each setter returns the editor.

Changes are immediately readable on the CPU. Call `flush()` before drawing to publish the changed scalar components and receive their count. Repeating a value or reverting an edit before flushing avoids unnecessary uploads. Storage changes require reconnecting the editor. See [CPU measurements and limitations](../benchmarks/mesh-updates/README.md).

## Move one of two objects

Serve this example from a page beside the repository's `src/` directory.
The left octahedron stays still. The right one moves up and down, using the
same matrix array throughout the animation.

```html
<canvas width="800" height="400" aria-label="Two octahedra"></canvas>
<script type="module">
  import { createMeshRenderer } from "./src/mesh-renderer.mjs";

  const positions = new Float32Array([1,0,0, -1,0,0, 0,1,0, 0,-1,0, 0,0,1, 0,0,-1]);
  const model = x => [.65,0,0,0, 0,.65,0,0, 0,0,.65,0, x,0,0,1];
  const moving = new Float32Array(model(1));
  const renderer = createMeshRenderer(document.querySelector("canvas"), {
    positions, normals: positions,
    indices: new Uint16Array([
      4,0,2, 4,2,1, 4,1,3, 4,3,0,
      5,2,0, 5,1,2, 5,3,1, 5,0,3
    ]),
    instances: new Float32Array([...model(-1), ...moving])
  });

  let frame;
  function paint(ms) {
    moving[13] = .48 * Math.sin(ms * .002);
    renderer.updateInstances(1, moving);
    renderer.draw();
    frame = requestAnimationFrame(paint);
  }
  frame = requestAnimationFrame(paint);

  // Call when removing the canvas.
  function stop() {
    cancelAnimationFrame(frame);
    renderer.dispose();
  }
</script>
```

## Editing a range

- `first` is a zero-based instance index. Supply a nonempty `Float32Array`
  with 16 column-major values per transform. A 32-element array starting at
  index 3 replaces instances 3 and 4. Translation occupies elements 12–14.
- The range must fit within `renderer.instanceCount`. Use
  `setInstances(matrices)` to replace the entire batch or change its size.
- Every matrix must be finite, affine and invertible, with a final row of
  `[0, 0, 0, 1]`. The inverse-transpose normal transform must fit in a
  `Float32Array`. Invalid input throws before any record in the edit changes.
  Previously accepted edits remain pending.
- A changed edit returns `true` and calls `invalidate` when ready. An unchanged
  edit returns `false`. The renderer snapshots accepted values, so the caller
  can reuse the source array immediately.
- During context loss, edits update the CPU snapshot. Restoration uploads the
  latest batch and requests a repaint. An unavailable, failed or disposed
  renderer returns `false` without accepting edits.

## Upload cost

The next `draw()` combines touching and overlapping ranges. Later edits win.
To batch multiple calls, let `invalidate` schedule a frame instead of drawing
synchronously inside the callback. The example above already owns its frame loop.

Each GPU record holds 16 transform floats and 9 normal-matrix floats. Moving
one instance in a 1,000-instance batch transfers **100 bytes** of instance data.
A complete upload transfers **100,000 bytes**. These are payload sizes. Actual
frame time also depends on geometry, shading, the driver and the device.

At most eight range uploads are issued per draw. When a ninth separate range
arrives, the renderer joins the pair with the smallest gap, including the
unchanged records in between. This bounds submission overhead for scattered
edits. Group instances that move together next to each other when possible.

The renderer reuses CPU staging space sized to the largest edit since the last
count change. Equal-sized `setInstances` calls use the same range tracking.
A count change reallocates GPU storage on the next draw if the size still
differs. Every instance remains part of the draw.

## Verify

Run `node --test test/mesh-renderer.test.mjs`. Set `AFTERFRAME_PLAYWRIGHT_ROOT`
to a local project containing Playwright to include a browser pixel check. It
moves the second instance and verifies that the first stays in place.
