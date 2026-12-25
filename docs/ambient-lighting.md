# Lighting cost in a single instanced draw

December 24, 2026 · [Previous measurements](opaque-visibility.md) · [Run the matched instancing benchmark](../benchmarks/instancing/README.md)

## When the renderer can skip work

A standard or physical material can have ambient light and direct lights without a sky or ground contribution. Afterframe now checks for an irradiance probe and for hemisphere lights visible to the current camera. When both are absent, its built-in shader skips the two ground-to-sky blends. It keeps ambient light, direct lighting, the softbox reflection, material response and shadows. The mesh, texture formats and render resolution stay the same.

No new flag is required. For example, this setup uses the shorter path until a visible hemisphere light or an irradiance probe is added.

```js
const finish = new MeshPhysicalMaterial({
  color: 0xc49068, metalness: 0.62, roughness: 0.36, clearcoat: 0.24,
  clearcoatRoughness: 0.38
})
const key = new DirectionalLight(0xffedde, 2.4)
key.position.set(1, 1, 2)
scene.add(new Mesh(geometry, finish), key, new AmbientLight(0xe4f1ff, 0.32))
renderer.render(scene, camera)
```

Changing intensity through zero keeps the current program. Adding a probe or changing a hemisphere light's visibility or camera layer can compile a second variant on first use. Switching back reuses the cached variant. Shader replacements and custom lighting hooks retain the general inputs.

## Physical material, previous and current engine

The test used one draw with per-instance color, the finish above, ambient and key lights, and a second directional light at (−0.75, 1, −0.5). The overlap test increased cube scale from 0.58 to 2.6 and distributed instances across seven depths. Each launch alternated two copies of each revision in the same WebGL 2 context, resetting state outside the timed region. Four launches reversed creation order in pairs. The last two used the final material cache key. Each paired column lists the four launch medians in order, averaging the two copies per revision. The reduction averages the percentage improvement within each launch. Each measurement includes 96 GPU timer queries of two successive renders after 16 warmup blocks.

| Workload | ed1aa63 GPU µs | Updated GPU µs | Reduction |
| --- | ---: | ---: | ---: |
| LITE | 28.66 · 27.38 · 28.49 · 78.08 | 26.11 · 24.78 · 25.86 · 75.26 | 7.8% |
| HIGH | 104.43 · 97.52 · 123.39 · 583.30 | 95.23 · 88.54 · 112.38 · 575.62 | 7.1% |
| LITE overlap | 87.93 · 81.12 · 163.58 · 102.40 | 79.74 · 72.88 · 147.97 · 93.18 | 9.5% |
| HIGH overlap | 303.74 · 292.85 · 882.04 · 314.37 | 274.17 · 263.92 · 814.85 · 283.61 | 9.3% |

Five poses were read back in each configuration. The maximum change was at most one 8-bit step in a channel. A separate repeat of the same renderer also showed one-step variation. The verifier rejected any larger change, a change count above 0.001 × the framebuffer pixel count across the comparisons, missing motion or incorrect draw and upload sizes.

## Matched controls across libraries

The simple and metallic cases supply matching custom shaders to each library. They bypass the built-in lighting optimization. The simple case uses one indexed draw and a full 64-byte matrix upload for each visible instance. LITE uses 576 cubes at 960 × 540 and HIGH uses 2,304 at 1920 × 1080. The moving-camera field is a separate visibility control. These are scene sizes on a single Windows desktop with an NVIDIA GeForce GTX 1080 Ti and Edge 159.0.4402.78.

Each cell shows CPU submission / GPU execution in microseconds per render. The numbers for the final build average the four run medians, rotating context creation and cycling all 24 submission orders. Each entry uses 96 disjoint-checked GPU timer queries. Each query covers 16 renders for simple and eight for metallic and field. Three moving frame hashes matched across all four entries in every configuration.

| Workload | ed1aa63 | Updated | Three.js 0.188.0 | Babylon.js 9.40.0 |
| --- | ---: | ---: | ---: | ---: |
| LITE simple | 11.37 / 18.62 | 11.45 / 19.07 | 11.68 / 19.75 | 26.13 / 19.46 |
| HIGH simple | 26.95 / 40.46 | 26.72 / 39.81 | 27.38 / 41.29 | 40.63 / 41.51 |
| LITE metallic | 19.92 / 39.58 | 21.02 / 39.61 | 26.02 / 39.49 | 61.88 / 39.58 |
| HIGH metallic | 30.23 / 76.87 | 29.53 / 76.99 | 36.41 / 78.17 | 65.16 / 78.26 |
| LITE field | 39.77 / 21.51 | 40.08 / 21.31 | 79.53 / 38.08 | 121.25 / 32.89 |
| HIGH field | 42.34 / 93.25 | 42.19 / 97.97 | 87.81 / 98.70 | 129.30 / 94.22 |

Afterframe's simple GPU mean was lower than both comparison libraries at both sizes. It finished ahead of Three.js in four of four rotations and Babylon.js in three of four at each size. The previous build was already close. This experiment does not establish a reliable speedup for custom shaders. LITE simple took 0.45 µs more GPU time than the previous release, and LITE metallic took 1.10 µs more CPU time. The LITE metallic GPU averages were within 0.12 µs across all four entries.

Keep the range in mind. The device moved between power states, including P8 during part of the final launch. The HIGH field difference from the previous revision came almost entirely from one rotation (242.82 → 261.57 µs). The other three differed by at most 0.13 µs. The earlier launch, also included below, had a HIGH field average of 40.34 → 40.53 µs. Measure the target workload on the intended hardware before drawing conclusions about frame pacing.

[Inspect the per-run medians, validation hashes and image differences](../benchmarks/instancing/reference/edge-159-lighting.json).
