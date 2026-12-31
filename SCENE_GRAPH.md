# Build a brass gyroscope with the scene graph

The [scene graph module](src/engine/index.js) draws meshes in a hierarchy. Rotate the inner frame and the small brass marker follows its rim. Drag to orbit the instrument. Use the wheel or pinch to change distance.

## Run the example

Save both files in the project root next to `src/`. Run `python -m http.server 8000 --bind 127.0.0.1` from that root and open [the local example](http://127.0.0.1:8000/). The example uses native JavaScript modules and generates every shape in memory.

### index.html

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Brass gyroscope</title>
<style>
  body { margin: 0; background: #101923; color: #f5e3bf; font: 1rem system-ui; }
  canvas { display: block; width: 100%; height: 80vh; }
  canvas[hidden] { display: none; }
  p { text-align: center; }
</style>
<canvas aria-label="A rotating brass gyroscope with a teal hub"></canvas>
<p>Drag to orbit. Pinch or scroll to zoom.</p>
<script type="module">
  import { mountGyroscope } from './gyroscope.js';
  const canvas = document.querySelector('canvas');
  try {
    const instrument = mountGyroscope(canvas);
    addEventListener('pagehide', event => {
      if (!event.persisted) instrument.dispose();
    });
  } catch (error) {
    canvas.hidden = true;
    document.querySelector('p').textContent = 'This view requires WebGL 2.';
    console.error(error);
  }
</script>
</html>
```

### gyroscope.js

```js
import {
  AfterframeRenderer, ACESFilmicToneMapping, Color, DirectionalLight,
  Group, HemisphereLight, Mesh, MeshPhysicalMaterial, OrbitControls,
  PerspectiveCamera, Scene, SphereGeometry, TorusGeometry
} from './src/engine/index.js';

export function mountGyroscope(canvas) {
  const renderer = new AfterframeRenderer({ canvas, antialias: true, limitPixels: true });
  renderer.toneMapping = ACESFilmicToneMapping;
  const scene = new Scene();
  scene.background = new Color(0x101923);
  const camera = new PerspectiveCamera(38, 1, .1, 30);
  camera.position.set(1.4, 1.1, 5.6);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 4.8;
  controls.maxDistance = 9;

  const key = new DirectionalLight(0xffedcf, 4);
  key.position.set(-3, 4, 5);
  scene.add(key, new HemisphereLight(0xfff7ea, 0x60789d, 1.2));

  const brass = new MeshPhysicalMaterial({
    color: 0xdba44e, metalness: .78, roughness: .28, clearcoat: .15
  });
  const enamel = new MeshPhysicalMaterial({
    color: 0x167b88, roughness: .32, clearcoat: .55
  });
  const hoop = new TorusGeometry(1.25, .065, 12, 72);
  const ball = new SphereGeometry(.44, 24, 16);
  const housing = new Group();
  housing.rotation.z = .32;
  const rotor = new Group();
  rotor.rotation.set(.7, .25, 0);
  const inner = new Mesh(hoop, brass);
  inner.scale.setScalar(.78);
  const hub = new Mesh(ball, enamel);
  const marker = new Mesh(ball, brass);
  marker.scale.setScalar(.28);
  marker.position.x = .975;
  rotor.add(inner, hub, marker);
  housing.add(new Mesh(hoop, brass), rotor);
  scene.add(housing);

  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let request = null, previous = null;

  function invalidate() {
    if (request === null && !document.hidden && !renderer.lost) {
      request = requestAnimationFrame(draw);
    }
  }
  function draw(now) {
    request = null;
    if (previous !== null && !motion.matches) {
      rotor.rotation.y += .0008 * Math.min(50, now - previous);
    }
    previous = now;
    renderer.render(scene, camera);
    if (!motion.matches) invalidate();
  }
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || renderer.lost || document.hidden) return;
    const dpr = Math.min(devicePixelRatio, renderer.profile.compact ? 1 : 1.5);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.zoom = Math.min(1, camera.aspect); // Fit the rings to the shorter side.
    camera.updateProjectionMatrix();
    invalidate();
  }
  function resume() {
    cancelAnimationFrame(request);
    request = previous = null;
    resize();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  controls.addEventListener('change', invalidate);
  motion.addEventListener('change', resume, options);
  document.addEventListener('visibilitychange', resume, options);
  canvas.addEventListener('webglcontextlost', resume, options);
  canvas.addEventListener('webglcontextrestored', resume, options);
  resize();

  function dispose() {
    cancelAnimationFrame(request);
    observer.disconnect();
    listeners.abort();
    controls.removeEventListener('change', invalidate);
    controls.dispose();
    key.dispose();
    hoop.dispose();
    ball.dispose();
    brass.dispose();
    enamel.dispose();
    renderer.dispose();
  }
  return { scene, rotor, camera, controls, key, renderer, invalidate, dispose };
}
```

## How the scene works

- Each mesh combines a geometry and a material. The outer and inner rings share one vertex buffer layout. Scaling the inner mesh leaves the outer mesh unchanged. The hub and marker similarly share one sphere.
- Positions and rotations are local to the parent. The marker is offset by `1.25 × .78` units, so it stays on the inner hoop as the rotor turns. Euler angles are radians. The camera's vertical field of view is in degrees.
- Hex colors are sRGB. Numeric RGB components passed to `setRGB` are linear by default. The directional light points toward the origin. The hemisphere light gives the shaded faces a cooler tint.
- The sample caps drawing density at one device pixel per CSS pixel on compact profiles and 1.5 elsewhere. Pass CSS dimensions to `setSize` and let `limitPixels: true` enforce the [drawing-buffer budget](CAPABILITIES.md). The final argument `false` keeps CSS in control of layout. The camera uses the shorter dimension so the rings fit in portrait and landscape.
- With reduced motion enabled the example draws on resize, input or explicit invalidation. After changing a material or a transform in your own code, call `instrument.invalidate()` to request a frame. The controls update on input with damping disabled. If you enable damping, call `controls.update()` each active frame.
- The renderer handles WebGL context loss and reconstructs its caches when the browser restores the context. Keep the scene and its CPU-side geometry and image data available. Call `dispose()` when removing the view. Release shared resources only after their last user has finished.

## Scope and diagnostics

For animated indexed geometry, set `geometry.streamPositionNormal = true` when the position and normal attributes are adjacent views into the same `Float32Array` storage. Use `DynamicDrawUsage`, matching counts and three unnormalized components per vertex. Put all positions first, immediately followed by all normals. Mark each edited attribute with `needsUpdate = true`. Full updates to both views share one upload. Single-plane edits and update ranges still affect only the indicated data. Independent storage, custom upload callbacks and incompatible layouts fall back to separate buffers.

For an `InstancedMesh` with a compatible `ShaderMaterial`, the renderer can read the four columns of an affine `instanceMatrix` as three floats each. It reconstructs the constant last row `(0, 0, 0, 1)` before multiplication. The same constant row is available to the compiler for compatible products with an affine parent model matrix. A projective parent keeps all four model rows. The buffer still uses 16 floats per instance, so full and specialized passes can share it. Set `instanceMatrix.needsUpdate = true` after edits. Projective rows, partial updates, custom compilation and unsupported shader expressions keep the full input. Set `material.affineInstances = false` to force the full input for a custom shader.

On a first draw that uses both position and normal, the renderer can upload the two streams in a single 24-byte vertex layout. This applies to indexed geometry with up to 65,535 vertices and matching static, unnormalized float32 triples. Packing preserves the input order and precision. The temporary copy is released after upload. Instanced attributes, dynamic buffers and streams with custom upload callbacks retain their independent storage.

Set `needsUpdate = true` after editing an attribute in place. The first edit of a packed pair restores independent buffers, so subsequent partial uploads can update one stream at a time. For geometry that changes every frame, set `DynamicDrawUsage` before the first render to skip the temporary copy.

The renderer caches program, texture and material bindings across frames. Give it a dedicated WebGL 2 context. If diagnostic code alters bindings, restore the context defaults and call `renderer.resetState()` before drawing again. Context creation can fail, and a browser can decline to restore a lost context. Keep a fallback visible when graphics are unavailable. The materials approximate coated, metallic and diffuse surfaces with direct and ambient lighting. The demo simulates a rotating assembly without solving gyroscopic forces.

The application controls frame scheduling. The scene graph does not automatically sample a timeline or adapt resolution to measured frame time. For multiple copies of one mesh, consider `InstancedMesh` or the [indexed mesh renderer](MESH_RENDERER.md). For one fullscreen fragment program, see the [scene renderer](SCENE_RENDERER.md).

Inspect `renderer.info.render.calls` and `renderer.info.render.triangles` immediately after a frame. The default counters reset on each render. `renderer.info.memory` counts cached geometry and texture objects. `renderer.profile.gpuTimer` and `renderer.profile.floatColor` indicate optional capabilities. Neither is required for this demo. Readback and GPU timing queries belong in diagnostics, outside the animation loop.

When `bumpMap` and `roughnessMap` on a standard or physical material share the same 2D texture, the renderer can bind them to one texture unit. Each map keeps its own sampling logic. Assigning different textures restores separate bindings on the next draw. Depth textures, render targets and custom sampler inputs keep independent units.

## Round geometry and studio highlights

For smooth, untextured objects, import `IcosphereGeometry` from the scene graph module. Adjacent faces share positions and unit normals across the entire surface. Use `SphereGeometry` when the material needs UV coordinates.

```js
const geometry = new IcosphereGeometry(.44, 2)
const brass = new MeshPhysicalMaterial({ metalness: .9, roughness: .16, specularAA: true })
const marker = new Mesh(geometry, brass)
const lamp = new PointLight(0xffedd5, 4, 8)
lamp.position.set(1, 2, 1)
lamp.sourceRadius = .1
scene.add(marker, lamp)
```

`IcosphereGeometry(radius = 1, subdivisions = 2)` accepts a positive finite radius and an integer level from 0 through 8. Level n has `10 × 4ⁿ + 2` vertices and `20 × 4ⁿ` triangles. Level 2 uses 162 vertices and 320 triangles. Reuse the mesh geometry across instances.

`PointLight.sourceRadius` defaults to zero. A positive finite radius in world units broadens a glossy reflection according to the apparent size of the emitter. Diffuse falloff, light range and shadow edges stay the same. The first light with a radius enables a shader variant. Adjusting its radius above zero reuses that variant.

Enable `specularAA` on smooth physical materials to filter small highlights from direct lights and the studio softbox. The filter uses screen-space normal variation in the material pass and requires no extra render target.

## Reuse opaque color for refraction

When a scene already renders into a full-size linear HDR target, glass and water can read a snapshot of that pass. The renderer draws opaque meshes once, copies color, then draws transmitting and transparent surfaces against the original depth. Present the target with your usual output pass.

```js
import {HalfFloatType, WebGLRenderTarget} from './src/engine/index.js';

const target = new WebGLRenderTarget(960, 540, {
  type: HalfFloatType, depthBuffer: true, reuseOpaque: true
});
renderer.setRenderTarget(target);
try {
  renderer.render(scene, camera);
} finally {
  renderer.setRenderTarget(null);
}
```

The default is off. Enable it when opaque render hooks can run once and their output is appropriate for both the scene and the transmission source. The copy uses a WebGL 2 color [blit](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext/blitFramebuffer). With multisampling the renderer borrows the target's resolve texture until the final resolve. Refracted edges can therefore include antialiased colors. A single-sample target uses a reusable color-only image. The copy has a bandwidth cost. Compare both modes on your own scene.

The renderer falls back to the separate opaque pass for direct canvas output, reduced-size captures, unsupported formats, missing depth, custom glass draw hooks or incompatible texture settings. The fast path requires RGBA16F, linear filtering, clamp-to-edge wrapping, no mipmaps and a longest side of at most 768 pixels on compact profiles or 1,536 otherwise. Set `target.reuseOpaque = false` to compare the same camera and material settings. See [the browser test](test/opaque-capture.test.mjs) for single-sample and multisample checks, including resizing and depth occlusion.

For small glossy objects, [geometric specular filtering](docs/specular-aa.md) can reduce glints that flicker during motion.

For a separate capture with a few small transparent surfaces, set `glassMaterial.boundTransmission = true` on every transmitting material and call `geometry.computeBoundingBox()` on each transmitting mesh. This is an opt-in guarantee that the standard glass shader samples inside the projected box plus its refraction and filtering margin. The renderer checks up to eight boxes independently. Opaque objects outside every sampling region can skip the capture. A group with any visible member still draws in full. The screen pass and capture resolution remain unchanged.

For a narrow opaque mesh, `setTransmissionBox(mesh, localBox)` snapshots a local `Box3` for just this capture. The box can reject work even with `frustumCulled = false`. It must enclose every vertex after deformation. The renderer follows object and camera motion. Supply a fresh box after editing positions or shader displacement, and mark edited attributes with `needsUpdate`. Changes to geometry, position storage, material or their tracked versions disable the hint. Pass `null` to remove it. Instanced meshes and material arrays do not accept the hint.

Keep the glass boxes and opaque bounding spheres conservative through all vertex motion. For a displaced opaque mesh without reliable bounds, use `mesh.frustumCulled = false`. Recompute boxes after edits. The full capture remains active for missing bounds, custom glass shader hooks, instanced glass, boxes crossing the eye plane or draw callbacks. Disable the optimization when modifying material or camera state during submission.

This capture is valid only for the opted-in glass surfaces. Keep the full capture if any other custom shader reads the opaque texture.

## Orthographic cameras and model matrix uploads

For simple vertex products in a `ShaderMaterial`, the renderer checks for an orthographic projection without shear and an affine view at upload precision. It exposes the constant components to the shader compiler while retaining the original product order. A skewed projection or projective view switches back to the general program. Set `precomposeCamera: false` to leave camera expressions untouched.

Set `packModelRows: true` on a compatible `ShaderMaterial` to represent the built-in vertex `modelMatrix` as four uniform rows and reconstruct the original matrix in the shader. The first upload fills the active rows. Later draws only send the prefix through the last changed row. Moving between two affine transforms typically takes 12 floats instead of 16. A projective transform can change all four rows. A completely unchanged matrix requires no upload.

The renderer keeps the original path for custom matrix bindings, shader declarations that conflict with the internal names, fragment reads of the model matrix and transform batches. Set `material.packModelRows = false` to compare both paths on a device. A smaller uniform update does not guarantee lower GPU time. The driver may copy a larger block internally.

## Preparing a later draw

After linking, an application can supply a detached group of representative meshes to `renderer.preparePipelineSteps(scene, camera, signal, deadline, {root})`. The lighting comes from the scene. For this group the renderer queues one triangle per available program and yields after each submission, so the caller can continue preparing buffers while the GPU works. A yielded step is not a GPU completion signal. Use `waitForSubmission` when completion matters.

Only use this option before the first real frame on a hidden canvas. To prepare a different framebuffer format, bind a disposable render target and pass the same object as `{root, target}`. The caller must restore the target and close the iterator on cancellation. Preparation stops on a target switch, first frame, context change, abort or deadline. Detached preparation skips scenes with shadow maps enabled. Regular scene preparation keeps its original GPU checkpoints.

## Discard multisample data after a full redraw

Set `discardSamples: true` on a `WebGLRenderTarget` only if you clear or fully overwrite color and depth every time you return to it. Switching targets resolves the image and lets the GPU discard the source samples, which can save memory bandwidth on tile-based GPUs. Resolved color and depth textures stay available. Opaque snapshots, single-sample targets and targets with stencil are unaffected. Leave the default `false` for incremental draws or render hooks that switch targets mid-pass.

## Move objects efficiently

The renderer checks the last opaque, transparent and shadow draw order against each new traversal. It repairs small changes and uses a full stable sort for larger changes. The [CPU benchmark](benchmarks/render-order/README.md) compares the submitted mesh sequences while moving the camera and shuffling priorities.

Afterframe compares local translation, quaternion and scale with the previous update. An unchanged node can reuse its world matrix. A changed parent invalidates its descendants, even if a world-space query updated the parent before the full traversal. When using manual matrices, edit `matrix.elements` with `matrixAutoUpdate = false` or set `matrixWorldAutoUpdate = false` to supply the world transform. A forced `scene.updateMatrixWorld(true)` recomputes the full tree. See [timings for several animation patterns](benchmarks/transforms/README.md).

The standard lighting path handles up to six directional and twelve local lights. The primary shadow-casting directional light supplies the shadow map. Indirect highlights use an analytic environment and refraction samples the opaque scene. Transparent surfaces can hide objects outside the camera view. Test representative materials and view angles on the target device.

## Batch meshes with independent transforms

Use `renderer.batchMeshes(meshes)` when several parts share a material, move independently and have different static shapes. For example, the scales of a meter can have different lengths and angles.

```js
import { DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry } from './src/engine/index.js';

const enamel = new MeshStandardMaterial({ color: 0x87b0ae, side: DoubleSide });
const marks = Array.from({ length: 12 }, (_, i) => {
  const mark = new Mesh(new PlaneGeometry(0.04, i % 3 ? 0.14 : 0.25), enamel);
  const angle = i * Math.PI / 6;
  mark.rotation.z = -angle;
  mark.position.set(Math.sin(angle), Math.cos(angle), 0);
  scene.add(mark);
  return mark;
});
const registration = renderer.batchMeshes(marks);
// Continue animating each mark and calling renderer.render(scene, camera).
// When retiring the group, call registration?.dispose() to release the copy.
```

Register 2–16 different meshes once, preferably before preparing shaders. Use one shared, opaque, double-sided standard or physical material with normal blending, no transmission and no wireframe. The renderer needs compatible indexed triangle attributes and full draw ranges. Keep per-object draw hooks, upload hooks, morph attributes and instancing out of the batch. Registration returns `null` for unsupported input. The meshes remain drawable individually.

After visibility checks and sorting, adjacent compatible parts with the same shadow reception can share a draw. The renderer keeps their triangle order, UVs, colors and per-object normal transforms. Picking and shadow passes still use the originals. An incompatible material or an edited attribute falls back to ordinary drawing. By default a single visible part does too. Set `attribute.needsUpdate = true` after editing a buffer. Dispose and register again to pack edited sources. Disposing a source geometry, the shared material or the renderer releases the registration.

Budget for a copy of the attributes and indices, a second index list for reordering, one byte per vertex for the slot, and three matrix arrays. The GPU also indexes a transform per vertex. Measure CPU, GPU and memory separately on your target devices. For many copies of one shape, consider `InstancedMesh`.

For freshly generated meshes with exclusively owned buffers, use `renderer.batchMeshes(meshes, {adoptVertices: true})` before the first upload. This replaces each vertex attribute's `array` with a disjoint view of the merged storage. Read and edit through the attribute after registration. Old array references no longer address the live vertices. Never transfer or detach a view's backing buffer. The views remain valid after disposal and can keep the entire allocation alive, so group objects with similar lifetimes.

This option needs writable attributes backed by independent, fixed-length buffers. It keeps local index arrays and rebases them as the draw order changes, saving the second index list. Split runs occupy separate ranges in the merged index buffer. Unchanged runs can reuse those ranges across passes. A scene with frequent crossings may benefit from the default precomputed indices.

For frequent changes in visibility or depth order, try `renderer.batchMeshes(meshes, {staticIndices: true})`. The merged index buffer stays fixed. The renderer sends visible ranges in sorted order through `WEBGL_multi_draw`, combining adjacent ranges. Without the extension it draws each range separately. This can increase the number of calls. The two range arrays cost eight bytes per mesh and replace the second index list. Every mesh must have a nonempty index buffer. This option works with `adoptVertices`.

For an opaque group that fades in or out, register with `{staticIndices: true, orderedAlpha: true}` while its material is opaque. You can then animate `opacity` and toggle `transparent`. The renderer retains the merged buffers for isolated parts in both passes. It takes the normal back-to-front order for transparent objects and splits a run wherever another object intervenes. An opaque grouping preference never changes this order. Set `depthWrite` as you would for unbatched transparent meshes. Transmission, custom blending and per-object hooks still use separate draws.

For one-sided surfaces, `{staticIndices: true, matchWinding: true}` accepts basic, standard and physical materials without a depth prepass. The renderer splits a run when the sign of the world transform determinant changes so a mirrored object keeps the correct front face. Add `orderedAlpha: true` to this combination to register a group that is already transparent. A shared material must still use normal blending and a compatible vertex stage.

Fixed ranges on stock materials also skip unused leading groups of eight transforms. For example, a draw using only slot 47 of a 48-slot array writes slots 40–47. A standard or physical material with a fragment-only extension can use the same optimization when the vertex stage, chunks and defines remain standard and the extension leaves transform indexing alone. Custom matrix inputs retain their full arrays.

With fixed indices, `renderer.maxStaticBatchSize` reports 16 or 48 meshes. Batches above 16 use a separate shader with 48 transform slots on devices offering at least 640 vertex uniform vectors. Reserve 528 vectors for those transforms when extending the vertex shader. Groups up to 16 keep the smaller shader. Measure the cost of extra uniforms, shader compilation and any switch to 32-bit indices before choosing a group size.

Use `reuseCaptureLighting: true` on the renderer when the camera, lights, fog and environment stay fixed during submission, including compile and upload callbacks. A separate glass capture can then reuse the same light directions, colors and intensities. It keeps its own linear fog and draw uniforms. Shadow mapping or opaque draw hooks force a separate light collection. The option defaults to false and is independent of transform reuse.

For scenes with glass, the renderer option `reuseCaptureTransforms: true` lets ordinary meshes and fixed batches reuse their transforms between a separate opaque capture and the main pass of the same render. Both passes still shade the scene. Use this only if the camera, geometry, materials and transforms stay unchanged throughout submission, including compile and upload callbacks. Opaque draw hooks disable reuse. A mesh omitted from the capture computes its transforms in the main pass. The next render always recomputes the poses.

The [browser comparison](test/transform-batch.test.mjs) uses three differently shaped meshes. The grouped pass takes one draw instead of three during parent motion. The test checks exact RGBA pixels and triangle counts through motion, culling, ordering changes, edits and disposal. Draw counts alone do not predict frame rate.

## Reduce shading on overlapping opaque triangles

Stock `MeshStandardMaterial` and `MeshPhysicalMaterial` surfaces with no color or alpha map can skip the alpha cutoff automatically. The material must be fully opaque, with the default blending mode, depth testing, depth and color writes enabled, and no wireframe, transmission or alpha test. The renderer checks the original shader stages, chunks, defines and uniforms before removing the cutoff. This uses one draw. Keep setting `material.needsUpdate = true` when changing shader code or features.

Use `solidCoverage` on a standard or physical material only when every covered sample can write depth. It removes the stock alpha discard from the linked shader and lets the GPU reject occluded fragments earlier. The material can still use color, normal, bump and roughness textures. For example, a solid engine housing with a costly finish can use the following setup.

```js
import { MeshPhysicalMaterial } from './src/engine/index.js';

const enamel = new MeshPhysicalMaterial({
  color: 0x26485e,
  roughness: 0.31,
  solidCoverage: true
});

// Measure with and without an additional depth-only draw.
enamel.depthPrepass = true;
renderer.render(scene, camera);
const { calls, triangles, prepassCalls, prepassTriangles } = renderer.info.render;
```

`depthPrepass` implies solid coverage. For each eligible triangle draw the renderer masks color writes, submits the same indexed range or vertex range, restores color writes and submits the visible draw. The two commands share a linked program, vertex array, transforms and material inputs. The normal `LEQUAL` depth test preserves equal-depth ties. Object hooks run once per submission pair. The extra draw is included in `calls` and `triangles`. The two `prepass` counters identify its cost within those totals.

Both hints default to false. Turning a hint on or off does not require increasing the material version. Normal blending, opacity 1, enabled depth test and depth/color writes, no transmission, no wireframe, no alpha map and an alpha threshold of zero are required. Ordinary rendering resumes when these conditions change. Recompile as usual for changes to texture layouts or custom shader code. Keep the hints off for holes, custom coverage or fragment-depth logic, including code injected by shader chunks. The renderer also retains the ordinary path for custom shaders and for compile hooks that leave explicit discard or depth writes in the fragment source.

The extra pass repeats vertex processing. It can help an expensive surface with many layers of self-occlusion and hurt a dense mesh with little overlap. Measure both modes on the actual scene and device. Keep the one-pass hint if the second draw costs more than the shading it saves. The [browser tests](test/opaque-depth.test.mjs) check exact color and alpha, depth ties, cutouts, state restoration, shadows and draw accounting.

## Verify locally

Run the CPU checks with `node --test test/scene-graph.test.mjs`. To include the browser check, set `AFTERFRAME_PLAYWRIGHT_ROOT` to a project directory containing a local Playwright installation and run the same command. Set `AFTERFRAME_BROWSER` to `chromium` (default), `edge`, `firefox` or `webkit`. Install the corresponding browser locally first.

The browser test serves the example from this document through intercepted local requests. It verifies pixel changes after motion, lighting and zoom, checks resource counts and tests recovery when the browser exposes `WEBGL_lose_context`. Cross-device comparisons use coverage and color differences because antialiasing and shader precision can vary.

### Prepare shadows and read depth

`renderer.compile(scene, camera)` submits color variants and active directional shadow variants. To prewarm a specific caster before enabling shadows, call `renderer.prepareShadow(mesh, mesh.material)` for a single material or call once per material in the geometry groups. This uses the caster’s actual vertex attributes and custom depth deformation. The returned program record can be polled with `isReady()` when parallel compilation is available.

#### Reuse a directional shadow while the camera moves

By default, automatic updates draw the shadow map every frame. When the application knows which changes affect depth, it can return a stable value from `light.shadow.getCacheKey(light, scene)`. For example, in a product viewer where only the camera moves during inspection, track edits to the model with a revision number.

```js
let revision = 0
let animating = false
keyLight.shadow.getCacheKey = () => animating ? null : revision

function rotateModel(angle) {
  model.rotation.y = angle
  revision++
}
```

Change the key whenever a caster can change the map, including its geometry, visibility, layers, transform, alpha mask or vertex deformation. Return `null` or `undefined` while you cannot certify all casters. A stale key can leave a stale shadow. Moving the viewing camera alone requires no change for camera-independent casters. A cache hit skips the depth pass and its draw callbacks. The receiver still evaluates shadows at full resolution.

The renderer checks the scene, light, callback identity, light projection, shadow camera layers and depth allocation. Resizing, disposing or rebinding the target for writing invalidates the stored result. Set `keyLight.shadow.needsUpdate = true` or `renderer.shadowMap.needsUpdate = true` to force a refresh. Remove the callback to restore the default. Manual update mode retains its existing behavior.

#### Filter comparison results

Afterframe binds depth comparison textures with `NEAREST` for both filters. WebGL 2 leaves interpolation of comparison results up to the driver. The default directional shadow uses four comparison reads per lit fragment. To smooth the edges on a supplied directional shadow target, set both filters on its comparison depth texture to `LinearFilter`. Afterframe then interpolates four comparison results per tap in the shader. At nonzero radius this takes 16 comparisons without an extra render pass or larger map. When `light.shadow.radius` is zero, the four taps coincide, so the renderer needs just one nearest comparison or four for linear filtering. Stock lighting also skips the filter when the light cannot contribute. Custom lighting extensions keep control of their backlighting. Set `depth.needsUpdate = true` when changing a texture already in use.

```js
import * as AF from './src/engine/index.js'

// Configure the light before the first render.
const depth = new AF.DepthTexture(1024, 1024)
depth.compareFunction = renderer.getContext().LEQUAL
depth.minFilter = depth.magFilter = AF.LinearFilter
light.shadow.mapSize.set(1024, 1024)
light.shadow.map = new AF.WebGLRenderTarget(1024, 1024, { depthTexture: depth })
light.shadow.map.depthOnly = true
light.shadow.needsUpdate = true
```

For a custom GLSL ES 3.00 fragment shader, insert the exported `shadowCompareGLSL` once before `main`. Call `afShadowLinear(atlas, vec3(uv, referenceDepth))` with a `highp sampler2DShadow` and a nearest comparison texture. This helper computes one texel center and uses constant offsets at mip level zero. It compares before interpolation and respects the texture’s wrapping at borders. A plain `texture(atlas, p)` reads a single comparison. Color textures keep their own filter settings.

For a perspective camera, add `#include <packing>` on its own line in a custom fragment shader. `perspectiveDepthToViewZ(depth, nearPlane, farPlane)` converts a sampled depth from [0, 1] into a negative view-space Z coordinate. Negate the result for positive distance along the camera axis.
