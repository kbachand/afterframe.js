# Lighting 144 physical surfaces

This comparison measures the cost of lighting one panel and 144 spheres with twelve moving point lights. Each render draws the same 145 meshes and 63,362 triangles into a 1920 × 1080 WebGL 2 canvas with antialiasing off. All three full RGBA buffer hashes match across all twelve runs. The camera, light radius, materials and geometry are identical. Adaptive scaling is off.

| Revision | Median CPU submission | Median GPU interval per render |
| --- | ---: | ---: |
| [d10909b](https://github.com/kbachand/afterframe.js/tree/d10909b61c9b8884d1b866913402cad07665ee18) | 0.435 ms | 1.537408 ms |
| [0089834](https://github.com/kbachand/afterframe.js/tree/00898348b876aa4946c82c8e65c985fc82eeb4ca) | 0.415 ms | 0.919296 ms |

The new revision used **40.2% less GPU time** and **4.6% less CPU submission time** by these medians. GPU intervals were lower in six of six pairs. CPU medians were lower in four. The comparison measures the complete set of changes between the two revisions, including render list reuse. These are results from Edge 159 with a GTX 1080 Ti through ANGLE D3D11. They apply to this local-light scene. Other renderers are measured separately in the [single-batch comparison](../instancing/README.md).

## How it works

The standard and physical shaders can skip direct lighting where a finite light's attenuation is zero. Lights with unlimited range still apply. The renderer omits unused sheen and clearcoat calculations when the corresponding material weights are zero. Changing either weight through zero selects a separate program variant, so prewarm the variants before a latency-sensitive transition. Shader extensions that modify the built-in source or uniforms retain the general path. The renderer also reuses numeric lighting vectors and render records while keeping nested passes independent.

The harness alternates order over six pairs of fresh pages. Each page captures three poses before timing. It warms up for 45 animation callbacks and records CPU submission on the first of four complete animated renders in each of the following 120 callbacks. A separate phase measures 60 asynchronous elapsed queries, each covering four complete renders at different light positions. It flushes after each query and divides the GPU interval by four. This measures sustained rendering throughput. A single frame on an idle GPU can behave differently. The harness rejects disjoint or incomplete results. Each time shown is the median of six per-run lower medians.

## Reproduce

Use Node 24, Edge and the external Playwright setup in [the instancing guide](../instancing/README.md#repeat-the-benchmark). Start at the repository root. Pass the previous revision's extracted `src` directory. For an exact replay, use the measured source revision as the current `src` and keep this benchmark directory.

```sh
node benchmarks/light-volumes/bench.mjs --reference ../previous/src --rounds 6 --out tmp/lights.json
node benchmarks/light-volumes/summary.mjs tmp/lights.json
```

Run `node benchmarks/light-volumes/summary.mjs` to validate the [recorded measurements](edge-159.json) without a browser.

## Shared lighting work and extension controls

With two or more directional or local lights, unmodified standard and physical surfaces calculate the view-dependent part of GGX masking once per fragment. They can also skip evaluation when the light is behind the shaded normal. The original roughness floor, Fresnel, attenuation, clearcoat, sheen and texture sampling remain in use. A single light has no shared term to hoist.

For a custom standard or physical surface, these independent controls are off by default.

```js
material.omitZeroLobes = true
material.specializeShadows = true
renderer.compile(scene, camera)
```

- Set `omitZeroLobes` only if the extension leaves the corresponding indirect terms at zero whenever `material.sheen` or `material.clearcoat` is exactly zero. The shader skips each inactive term separately. If your code injects a reflection through one of these terms regardless of weight, leave this switch off.
- Set `specializeShadows` only if a mesh with `receiveShadow === false` can compile and run without `USE_SHADOWMAP` and its sampler and uniforms. A shadow-receiving mesh that shares the material keeps the shadow code. The depth pass and shadow casting are unchanged.
- Changing a flag, crossing zero or changing a mesh's receiver state selects a cached variant automatically. Prewarm states that matter before playback. For registered mesh and instance batches, `compile` also checks the receiver states actually present in their members. These switches do not opt extensions into stock direct lighting or transform shortcuts.

### Paired shader results

These [120 pairs per case](paired-edge.json) use Edge 159 and a GeForce GTX 1080 Ti through ANGLE D3D11. The reference uses the fragment code from [2d3e4ce](https://github.com/kbachand/afterframe.js/tree/2d3e4ce877528d32e9791e6543646a0265c791d0). The same 145 meshes and 63,362 triangles fill a 1920 × 1080 canvas throughout.

| Lighting | Reference median | Current median | Median paired GPU reduction | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Twelve finite point lights | 0.5453 ms | 0.5323 ms | 0.86% | 87/120 |
| Four unlimited point lights and one directional | 0.6519 ms | 0.6608 ms | 8.22% | 87/120 |
| Tinted custom shader, one directional, both controls enabled | 0.5031 ms | 0.4144 ms | 17.29% | 84/120 |

The mixed scene's separate median rose by 0.0089 ms even though most matched pairs were faster. The small finite-light result is sensitive to run conditions. These measurements describe one desktop GPU and do not establish a portable speedup. The extension test uses a directional shadow map with no receivers and zero sheen and coat. It measures the two controls together.

Both stock scenes matched exactly at every checked pose. The extension differed by one 8-bit value in 1, 0 and 5 channels respectively out of 8,294,400 per pose. Its first exact comparison flagged a one-level difference. The harness now reports each hash and mismatch count. It still requires exact stock images and rejects an extension difference over one level or more than 0.001% changed channels.

### Reproduce the paired shader test

With the same Node, Edge and Playwright setup, run this at the repository root.

```sh
node benchmarks/light-volumes/paired.mjs --reference 2d3e4ce877528d32e9791e6543646a0265c791d0 --pairs 120 --out tmp/paired.json
```

The reference must be a trusted local Git commit with compatible lighting flags. The harness expands its fragment source with that commit's own chunks. Both sides use the current renderer, geometry, light animation and WebGL 2 context. It compares the full RGBA buffers at three poses using the criteria above. Following 36 warmup pairs, the test alternates which side runs first. Each elapsed query covers three renders. A disjoint or incomplete timer invalidates the run. Rows in the [raw data](paired-edge.json) are milliseconds per render, with the reference first. The paired change uses the median of the current/reference ratios, which can differ from dividing the two separate medians.
