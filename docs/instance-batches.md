# Draw adjacent instance groups together

Use `renderer.batchInstances(objects)` when many moving assemblies each own a small set of copies. Examples include lights attached to vehicles or repeated translucent markers on a model. For large fixed layouts, start with [instance cells](instance-cells.md).

```js
import {
  AfterframeRenderer, InstancedMesh, Matrix4, MeshStandardMaterial,
  PlaneGeometry, Scene
} from './src/engine/index.js';

const renderer = new AfterframeRenderer({canvas: document.querySelector('canvas')});
const scene = new Scene();
const shape = new PlaneGeometry(.2, .2);
const coating = new MeshStandardMaterial({
  emissive: 0xffac53, transparent: true, opacity: .72, depthWrite: false
});

const panels = Array.from({length: 12}, (_, i) => {
  const row = new InstancedMesh(shape, coating, 4);
  row.position.y = (i - 5.5) * .27;
  for (let j = 0; j < 4; j++) {
    row.setMatrixAt(j, new Matrix4().makeTranslation((j - 1.5) * .3, 0, 0));
  }
  scene.add(row);
  return row;
});
const handle = renderer.batchInstances(panels);
```

Animate each row normally. The original objects still own visibility, picking, transforms and shadow passes. Update `instanceMatrix.needsUpdate` and recompute local bounds after changing the placement of individual copies. Use `handle?.dispose()` to stop batching. A rejected registration returns `null` and leaves the objects available for ordinary rendering.

## Ordering and capacity

The renderer culls and sorts first. The next contiguous run of up to 16 compatible objects draws in one call. Another translucent surface, incompatible face orientation or a different shadow receiver flag splits the run. A single remaining group uses its normal path. A WebGL test renders six overlapping groups around a separate translucent panel. Seven calls become three with the same triangles and identical RGBA pixels. It repeats the comparison after motion, reordering, culling, local edits and disposal.

The [moving-panel benchmark](../benchmarks/instance-runs/README.md) compares grouped and ordinary Afterframe draws with separate instanced meshes in Three.js. The results include both static and dynamic staging runs on a desktop GPU. Measure both costs on the target hardware before enabling this path.

Scratch buffers use dynamic uploads. After an edit, set `instanceMatrix.needsUpdate = true` on the source as usual. The renderer coalesces changed slots into one contiguous span. It leaves the source attribute's own update ranges alone. If a source is drawn only through a batch, prefer `needsUpdate` alone or clear any manually queued source ranges when you no longer need them. When handing the same WebGL context to other code, call `renderer.resetState()` before Afterframe draws again so retained bindings and clear colors are reacquired.

Local matrices keep their original floating-point values. When each mesh in a run has the same active count, a WebGL attribute divisor repeats one transform index per mesh. For 16 meshes of 32 copies this needs 64 bytes of slot data on first bind, down from 512 bytes. When counts diverge, one byte per instance indexes the parent world, view and normal matrices. A run can switch back to the divisor without re-registering. Parent animation alone reuses the local matrix buffer. Capacity is the sum of the largest 16 registered counts, or all counts for smaller lists. Runs split or fall back if counts grow beyond their allocation. Re-register after large count changes.

Use a shared geometry and a shared standard or physical material, with ordinary per-instance float matrices and normal blending. Instance colors, custom instance attributes, render callbacks, wireframe, depth prepasses and transmission are excluded. For a custom material hook, opt in with `{shaderCompatible: true}` only if it does not rely on restarting `gl_InstanceID`, the reserved `afTransformSlot` attribute, or per-object matrices in the fragment stage. Disposing a source object, geometry, material or renderer unregisters the whole batch. The handle only owns scratch resources.

## Opaque geometry with different shapes

For indexed shapes that share one double-sided material, [batchMeshes](../SCENE_GRAPH.md#batch-meshes-with-independent-transforms) keeps its original ordering by default. If depth ties have no visible effect, use `renderer.batchMeshes(parts, {groupOpaque: true})` on groups of up to 16 objects. This puts registered opaque groups together within one material and render order. Avoid this option on coplanar layers, order-dependent effects or scenes with ordering-sensitive callbacks. It can increase overdraw. Check frame time in addition to draw counts.

Run `node --test test/instance-runs.test.mjs` from the checkout. Set `AFTERFRAME_PLAYWRIGHT_ROOT` to an external project with Playwright and `AFTERFRAME_BROWSER` to `edge`, `firefox` or `webkit` for pixel checks. The browser runtime requires no test dependencies.
