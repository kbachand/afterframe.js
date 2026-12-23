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
