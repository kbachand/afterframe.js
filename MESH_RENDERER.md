# Indexed 3D meshes

[createMeshRenderer](src/mesh-renderer.mjs) draws one opaque triangle mesh at one or more transforms in a single WebGL 2 draw. It supplies a perspective camera, depth testing, a directional light, ambient fill and a metallic–roughness material. Bring your own vertex data. The renderer uses the [WebGL 2 resource lifecycle](src/webgl2.mjs) and requires no other modules.

## Try two octahedra

Serve this HTML alongside the `src/` directory over HTTP. Both instances share the same six vertices, eight triangles and copper-colored finish.

```html
<canvas width="800" height="400" style="width:100%;aspect-ratio:2"></canvas>
<script type="module">
  import { createMeshRenderer } from "./src/mesh-renderer.mjs";

  const positions = new Float32Array([1,0,0, -1,0,0, 0,1,0, 0,-1,0, 0,0,1, 0,0,-1]);
  const indices = new Uint16Array([
    4,0,2, 4,2,1, 4,1,3, 4,3,0,
    5,2,0, 5,1,2, 5,3,1, 5,0,3
  ]);
  const model = x => [
    .7,0,0,0,  0,.9,0,0,  0,0,.7,0,  x,0,0,1
  ];
  const renderer = createMeshRenderer(document.querySelector("canvas"), {
    positions, normals: positions, indices,
    instances: new Float32Array([...model(-1), ...model(1)]),
    material: { baseColor: [.92, .43, .21], metallic: .85, roughness: .38 },
    camera: { eye: [0, .6, 4], target: [0, 0, 0] },
    invalidate() { renderer.draw(); },
    onState(state, error) { if (error) console.error(error); }
  });
  renderer.draw();
</script>
```

The six vertices lie on a unit sphere, so their positions also serve as smooth outward normals. For crisp edges, give adjacent faces separate vertices with their own face normals.

## Data and transforms

| Option | Format |
| --- | --- |
| `positions` | Nonempty `Float32Array` of xyz triples |
| `normals` | One finite, nonzero xyz triple per vertex, in a `Float32Array` |
| `indices` | `Uint16Array` or `Uint32Array` of triangle triples. WebGL reserves each type's maximum value for primitive restart. |
| `instances` | Optional `Float32Array` containing one or more affine 4×4 matrices in column-major order. The default is one identity matrix. |

Each transform maps local points to world space. The translation occupies elements 12–14 of each 16-element record. Use invertible transforms with a final row of `[0, 0, 0, 1]`. The renderer computes an inverse-transpose normal matrix per instance so nonuniform scale and shear preserve the lighting direction. It retains the source geometry for recovery after context loss. Keep those arrays intact while the renderer is alive.

## Camera and appearance

All color triples except the displayed output use linear RGB. A vector may be an array or a `Float32Array`. Use a right-handed coordinate system. The default camera looks toward the origin along negative Z.

| Group | Defaults |
| --- | --- |
| `camera` | `eye: [0,0,4]`, `target: [0,0,0]`, `up: [0,1,0]`, vertical `fov: 45` degrees, `near: .01`, `far: 1000` |
| `material` | `baseColor: [.55,.58,.65]`, `metallic: 0`, `roughness: .45`. Each component is in [0, 1]. |
| `light` | `direction: [1,2,3]` points toward the light. `radiance: [4,4,4]` and `ambient: [.25,.28,.35]` accept nonnegative values. |

The direct lighting uses a GGX distribution, height-correlated Smith visibility and Schlick Fresnel. A small roughness floor of 0.06 keeps the highlight finite. The shader adds a hemispherical ambient approximation, applies per-channel Reinhard tone mapping and encodes sRGB. Both faces are shaded. This renderer has no cast shadows, environment maps, transparency or texture sampling.

## Update and release

- Call `draw()` once per requested frame. It returns whether submission succeeded. Pass partial groups to override the constructor settings for that frame, for example `renderer.draw({ camera: { eye: [2,1,4] }, material: { roughness: .7 } })`. You can bind sampled timeline values directly to those numbers.
- `setInstances(matrices)` snapshots the new transforms and calls `invalidate` when ready. On the next draw the renderer reuses the instance buffer for equal-sized data or reallocates it if the count changed. The indexed geometry stays on the GPU.
- `resize(width, height)` takes positive drawing-buffer dimensions in pixels. Use `width`, `height`, `instanceCount` and `state` to inspect the current renderer.
- The renderer owns the canvas context. It schedules no frames. Use `invalidate` to request a repaint after a resize, transform change or successful context restoration. `onState(state, error)` reports `ready`, `lost`, `unavailable`, `error` and `disposed`. Supply a fallback if WebGL 2 is unavailable.
- Call `dispose()` on teardown to release the program, vertex array and buffers. Stop any host animation loop separately.

## Verify

Run `node --test test/mesh-renderer.test.mjs` for geometry, uniform, buffer reuse and recovery checks. Set `AFTERFRAME_PLAYWRIGHT_ROOT` to a local project containing Playwright and run the same command to add a real pixel test. Select an installed engine with `AFTERFRAME_BROWSER=chromium`, `edge`, `firefox` or `webkit`. The test draws two instances, changes the light, material and viewpoint independently, then replaces the pair with one centered instance.
