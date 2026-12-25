# Opaque lighting and moving-camera costs

December 24, 2026 · [Previous tests](draw-costs.md) · [Scene graph](../SCENE_GRAPH.md#reduce-shading-on-overlapping-opaque-triangles)

## What changes automatically

- An opaque stock standard or physical material with no color or alpha map can omit its redundant alpha discard. This lets the GPU reject occluded fragments before shading. The material still uses the same lighting, depth, geometry and samples. No depth prepass is enabled. Cutouts, transmission, blending, custom stages and overridden shader chunks keep the general path. An existing explicit coverage guarantee still has its own rules.
- The program cache distinguishes the presence of a color map, alpha map and transmission even after switching an opacity or cutoff. Continue to mark a material for recompilation when editing shader code.
- [Compact views](compact-cells.md) test axis-aligned planes with a single projected component. For at most 64 boundary instances, matching visibility words at the same output offset can reuse matrix, color and picking rows. Inactive cells invalidate their cache. The camera margin remains zero by default.
- Each pass can reuse light vectors and clipping planes. A nested render gets its own storage. Affine transforms use a shorter determinant evaluation while retaining the full path for singular, extreme and projective cases.

## Opaque lighting in one draw

The same WebGL 2 context alternated two copies of each revision. Four launches reversed scene and creation order in pairs. The scene used 576 or 2,304 moving, individually colored cubes, two directional lights, ambient light and a metallic finish with clearcoat. The overlap test enlarged the cubes and distributed them across seven depths. Each entry used 96 GPU queries with two draws per query after warmup. The last launch overlapped an unrelated browser startup, so the range below includes that variation.

| Surface | 8720644 GPU µs | Updated GPU µs | Reduction across launches |
| --- | ---: | ---: | ---: |
| LITE | 27.84 | 26.61 | 4.0–4.9% |
| HIGH | 97.40 | 96.75 | 0.1–1.0% |
| LITE overlap | 253.69 | 72.86 | 71.1–71.4% |
| HIGH overlap | 1,205.91 | 235.18 | 80.4–80.6% |

The timings are averages of per-copy medians. Five poses per workload were read back in full RGBA. No channel differed by more than one 8-bit level. The overlap savings depend on depth complexity and draw order. These are comparisons with the previous library release. They do not measure competing material systems.

## Equivalent workloads across libraries

Edge 159, Windows, GTX 1080 Ti, driver 560.94. The tiers describe scene sizes on this GPU. Each cell shows CPU submission / GPU execution in microseconds per render. CPU and GPU may overlap. Two launches rotated context order four ways each. The second launch included the final material cache key. Numbers average the eight run medians, each using 96 timer queries. Engine order changed inside each run. Samples were checked for disjoint queries, lost contexts and WebGL errors.

| Workload | 8720644 | Updated | Three.js 0.188.0 | Babylon.js 9.40.0 |
| --- | ---: | ---: | ---: | ---: |
| LITE simple | 18.16 / 7.91 | 17.83 / 7.91 | 19.61 / 7.86 | 42.77 / 7.88 |
| HIGH simple | 33.65 / 38.31 | 33.95 / 38.33 | 34.43 / 37.97 | 51.00 / 38.36 |
| LITE metallic | 24.06 / 22.17 | 24.57 / 22.27 | 29.10 / 22.36 | 67.97 / 22.47 |
| HIGH metallic | 43.91 / 84.87 | 43.75 / 84.75 | 49.61 / 86.11 | 81.80 / 86.21 |
| LITE field | 57.66 / 23.43 | 46.84 / 22.90 | 99.65 / 42.77 | 155.31 / 36.58 |
| HIGH field | 60.23 / 48.85 | 50.70 / 48.78 | 108.05 / 58.74 | 162.23 / 53.60 |
| HIGH field, four poses | 93.83 / 51.32 | 85.00 / 51.32 | 143.44 / 59.14 | 280.70 / 56.20 |

The [single batches](../benchmarks/instancing/) used equivalent custom shaders with full matrix updates at 960 × 540 and 1,920 × 1,080. They do not exercise the stock opaque specialization. The [field](../benchmarks/instancing/visibility.md) used 3,840 instances, moving-camera culling and eight poses per query unless indicated. Three sampled frame hashes matched across all engines for each workload.

Field CPU time improved by 16–19% at eight poses. GPU differences from the previous release varied by launch, especially for LITE. The LITE field took 25.31 → 23.10 µs in the first launch and 21.55 → 22.69 µs in the second. Simple scenes remained close on GPU time. HIGH simple and LITE metallic cost 0.30 and 0.51 µs more CPU time than 8720644 in the combined results. Differences this small can reverse with context order.

In a separate six-round isolated HIGH field run, automatic refinement measured 93.1 µs CPU and 46.2 µs GPU, compared with 138.8 / 230.6 for Three.js cells and 312.8 / 58.4 for Babylon.js cells. The previous revision already measured 103.4 / 45.9 in a fresh run. The large isolated slowdown in the previous report did not reproduce on that revision. Use application traces on the target device before selecting a visibility strategy.
