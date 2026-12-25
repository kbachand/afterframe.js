# Prepare a scene for its first frame

Use `renderer.compileAsync(scene, camera)` to finish shader linking, then `renderer.prepareVertexSteps(scene, camera)` to spread vertex setup across browser tasks. This lets a loading screen, controls or other content stay responsive during uploads. Small scenes can continue to call `render` immediately.

```js
async function enter(renderer, scene, camera, signal) {
  await renderer.compileAsync(scene, camera);
  signal.throwIfAborted();
  let deadline = performance.now() + 6;
  for (const step of renderer.prepareVertexSteps(scene, camera)) {
    signal.throwIfAborted();
    if (performance.now() < deadline) continue;
    await new Promise(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
    deadline = performance.now() + 6;
  }
  if (!renderer.lost && !renderer.disposed) renderer.render(scene, camera);
}
```

Set the drawing size and camera first. For a subtree use `renderer.prepareVertexSteps(root, camera, scene)`. The iterator computes missing culling bounds for ordinary geometry and instances, reflects active vertex inputs, allocates vertex arrays and uploads ordinary source buffers. It prepares eligible shadow layouts separately. The normal draw still handles custom render hooks, registered batch layouts, materials that are still linking and anything that changes afterwards. Preparing buffers can invoke attribute upload callbacks. It never clears or draws the framebuffer.

Each yield is an opportunity to return control to the browser. A single driver call can exceed the time budget. There is no guarantee of a fixed frame time. Keep the scene and active target stable during preparation. Stop iteration when leaving the scene. Already warmed resources follow ordinary geometry, mesh and renderer disposal. A lost or replaced context ends the current iterator.

For geometry work in isolation, `BufferGeometry.computeBoundingSphereSteps()` and `InstancedMesh.computeBoundingSphereSteps()` publish the new sphere only after the complete scan. Mark changed arrays with `needsUpdate` and restart interrupted scans after edits. A previous sphere stays usable during the scan only if it still encloses the new geometry.

## Reuse the camera transform

When writing a `ShaderMaterial` or replacing the vertex shader of a `MeshBasicMaterial` in `onBeforeCompile`, group the camera matrices explicitly for world-space positions.

```glsl
gl_Position = (projectionMatrix * viewMatrix) * worldPosition;
```

For eligible shaders Afterframe multiplies the two camera matrices once for the pass and sends one matrix to the vertex shader. The matrix inputs are rounded to the precision used by WebGL. The product belongs to the current pass so a nested camera draw cannot overwrite it. Materials with custom camera uniforms, other uses of the camera matrices in the vertex source, macros or ambiguous source use the ordinary path. Multiplication in a different order is left alone.

Floating-point rounding can differ from a particular GPU's fused arithmetic. Use `precomposeCamera: false` on the material when a custom pass needs the original operation order for exact depth matching. Geometry, lighting, textures and fragment code do not change. See the [single-batch measurements](../benchmarks/instancing/README.md) for the workload and hardware limits.

An `EnvironmentProbe` with `isAnalytic === true` computes irradiance directly from scene colors. Applications can skip allocating temporary capture targets and compiling filtering shaders for that probe. Environment maps that actually render a capture still need their normal preparation.
