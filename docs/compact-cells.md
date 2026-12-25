# Draw visible instance cells together

A compact view packs the visible parts of a [static instance partition](instance-cells.md) into one persistent `InstancedMesh`. An ordinary opaque color pass can draw that partition in one call, or zero calls when no instances are visible. By default the renderer submits every active instance in a visible cell. The camera test uses the same oriented boxes and displacement allowance as ordinary cells.

## Set up one camera

```js
import {partitionInstances} from './src/engine/index.js';

function mountField(source, parent) {
  const cells = partitionInstances(source, {cellSize: 8});
  const view = cells.createView();
  source.removeFromParent();
  parent.add(view.mesh);

  return {
    beforeRender(camera) {
      return view.update(camera);
    },
    setDensity(count) {
      cells.count = count;
    },
    pick(hit) {
      if (hit.object === view.mesh) return view.sourceId(hit.instanceId);
    },
    dispose() {
      cells.dispose();
    }
  };
}
```

Call `beforeRender(camera)` after moving the camera or scene and before `renderer.render(scene, camera)`. The returned number is the visible instance count. The mesh starts empty. The view copies the partition's local transform once. Mount it under the original parent, keep the partition detached, and move `view.mesh` to reposition the field. Camera and mesh ancestors update automatically.

Set `cells.count` from zero through the initial snapshot count to draw a prefix of the original source IDs. The next update applies the new density. Visible rows follow partition order, then source order within each cell. Call `view.sourceId(index)` before the next update to recover the original ID of a hit. An invalid or hidden index returns `undefined`.

## Refine cells at the edge of the camera

Use `const view = cells.createView({refine: true})` for large cells or meshes with many vertices. The update, density and picking APIs stay the same. A cell entirely outside the camera is rejected in one test. A cell entirely inside is accepted as a unit. For a cell that crosses a camera plane, the view checks each active instance against only the crossing planes. This can reduce submitted triangles while retaining the same single draw.

The first refined view builds one axis-aligned box per instance in the partition's local coordinates. Bounds include the original geometry extent, each affine instance transform and the declared `displacement`. The six camera planes are transformed into this same space, accounting for rotated, scaled and sheared parents. Instances touching a plane remain eligible. This is a conservative test, so some geometry outside the image can still be drawn.

The boxes cost 48 bytes per instance, shared across refined views until the partition is disposed. Initial preparation takes time proportional to the snapshot capacity. Unchanged camera planes, counts and packed offsets let a view reuse previous boundary results. With moving cameras, the extra CPU work and buffer changes can outweigh the vertices saved. Compare frame times and triangle counts against the default `cells.createView()` on your target devices.

## Let the view choose at runtime

Use `refine: 'auto'` when the amount of geometry at the camera edges varies. The view still packs one mesh. It switches between including complete visible cells and checking individual boundary boxes. Read `view.refining` after `update` to see which strategy produced the current rows.

```js
// Reuse the frame monitor already timing the complete render.
const view = cells.createView({refine: 'auto', monitor: carbon.monitor});
parent.add(view.mesh);

function draw(time) {
  const measuring = carbon.begin(time);
  try {
    view.update(camera);
    renderer.render(scene, camera);
  } finally {
    if (measuring) carbon.end();
  }
}
```

If the host already calls `begin` and `end`, put the update inside that frame and omit the extra timing pair. Pass a `createFrameFeedback` result directly as `monitor`, or omit the option entirely. Dispose the view before disposing its monitor. Several views can read one monitor. Each reads the latest CPU and GPU loads once per feedback revision and starts no timer of its own.

While the camera moves, the packed strategy samples one row from each crossing cell with multiple active instances. It uses the estimated number of rejected rows and the vertices per instance to decide whether full boundary testing is worth the CPU time. Three favorable updates enable refinement on the next move. Six low-return updates switch back. Refinement measures the actual rejected rows. Sample estimates never remove geometry. A row can be excluded only by a conservative test of its cell or its own box.

Measured GPU pressure lowers the threshold for refinement. CPU pressure favors whole cells in motion. Without a GPU timer the view still uses available CPU data and local geometry. A stationary camera can reuse an exact result after three unchanged updates. Switching modes can shift packed rows, so resolve picking IDs before updating again. Automatic views use the same shared box cache and displacement allowance as `refine: true`. Use the boolean options to force a consistent strategy for a specific workload.

## Reuse a packed draw during a pan

For moving cameras that keep the same orientation, try a small `reuseMargin` in world units. This option requires automatic refinement and defaults to zero.

```js
// One unit is four frames of travel at 0.25 world units per frame.
const view = cells.createView({refine: 'auto', monitor: carbon.monitor, reuseMargin: 1});
```

During translation, the view can pack a slightly wider frustum. It reuses those rows only while all six current planes have identical normals and tolerances in field space and the saved frustum contains the current one. Changed counts, layers and visibility still take effect immediately. A change of direction that rotates the planes triggers fresh clipping. After three stationary updates the margin clears.

A wider margin can reduce packing, buffer updates and CPU time. It can also submit extra offscreen instances, so `mesh.count` may exceed the count obtained with exact refinement. Compare CPU time, GPU time and uploaded bytes while panning in both directions. Start with a few frames of travel, and leave the margin at zero for a camera that mostly rotates.

Refined views test boundary boxes in groups of up to 32, using one bit per row. For boundary cells with at most 64 active rows, the view checks the two visibility masks and the packed offset before copying. If all three match, a moving camera can reuse the rows without widening the frustum. Axis-aligned planes test only the relevant component at the original tolerance. Whole cells that change position within the previous draw can move with a single copy per attribute. Both paths preserve source order and picking IDs.

## Choose a rendering path

- Each view reserves space for the snapshot's full capacity. The packed arrays use 64 bytes per matrix, 4 bytes per source ID and optionally 12 bytes per RGB color, plus per-cell bookkeeping and GPU buffers. Geometry and material remain shared.
- Unchanged visibility leaves attribute versions and upload ranges alone. Moving a boundary may shift the rest of the packed array. Only changed rows are copied, with adjacent changes published together. The first bind and skipped versions can require full uploads. If a fast-moving camera repeatedly changes most rows, compare with ordinary cells.
- Give each camera its own view for independent visibility caches. Draw only the matching mesh for each pass. A single view can also be updated immediately before each sequential camera pass, at the cost of repacking when visibility differs.
- Use a static, opaque source that meets the [partition requirements](instance-cells.md). Views can receive shadows. For shadow casters use ordinary cells so that offscreen casters still participate in the light's pass. A bounded material hook must be independent of local instance numbers and draw order. Leave cell transforms, buffers and render hooks intact. Avoid surfaces that rely on depth ties or on interleaving draws from different cells.
- `view.dispose()` removes that mesh and releases its renderer resources. `cells.dispose()` also disposes every remaining view. Both preserve the source, geometry and material.

Run `node --test test/compact-cells.test.mjs test/instance-cells.test.mjs` from the repository root to check visibility, density, picking, transforms and cleanup.

For large fields, pass `prepareBounds: true` to `partitionInstanceSteps` alongside `cellSize`. This creates the six Float64 bounds per instance (48 bytes) during the existing incremental copy. It avoids scanning the entire field synchronously when the first refined or automatic view is created. Leave it off for packed-only views.
