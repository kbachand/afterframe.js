# Choosing a visibility strategy

An automatic view trades some CPU work for fewer vertices near the frustum boundary. The public defaults remain unchanged. Use a packed view if CPU submission matters most, and try automatic selection for dense geometry.

## December 24, 2026 bench notes

Each entry is **CPU submission / GPU elapsed time in milliseconds per render**. Smaller is faster. The tests ran in headless Edge 159 on one GeForce GTX 1080 Ti with driver 560.94. LITE and HIGH describe fixed workloads on that machine. They are not measurements of phone hardware.

| Workload | Previous release | Afterframe.js | Three.js 0.188.0 | Babylon.js 9.40.0 |
| --- | ---: | ---: | ---: | ---: |
| LITE field | 0.02750 / 0.02944 | 0.04937 / 0.02698 | 0.07531 / 0.04173 | 0.11219 / 0.03936 |
| HIGH field | 0.02875 / 0.05068 | 0.05031 / 0.04723 | 0.07656 / 0.06029 | 0.11688 / 0.05203 |
| LITE single batch | 0.01375 / 0.00826 | 0.01313 / 0.00832 | 0.01344 / 0.00909 | 0.03078 / 0.00845 |
| HIGH single batch | 0.02656 / 0.03664 | 0.02719 / 0.03728 | 0.02750 / 0.03750 | 0.04094 / 0.03664 |
| LITE four-light batch | 0.02125 / 0.02136 | 0.02062 / 0.02155 | 0.02406 / 0.02149 | 0.05594 / 0.02148 |
| HIGH four-light batch | 0.03125 / 0.08242 | 0.03125 / 0.08256 | 0.03563 / 0.08384 | 0.06312 / 0.08396 |

The previous release was [62d1fe9](https://github.com/kbachand/afterframe.js/commit/62d1fe9a236ad20a702bf5dc9bb56d3c3d88e478). The field compares its **packed** path with the new **automatic** path. Automatic selection saved about 7–8% GPU time at the cost of about 0.022 ms more CPU work per render. Switching to the packed path remains a single option. The other libraries used separately culled cells. These are different submission strategies for identical visible images. The numbers do not establish a general renderer ranking.

### Measurement protocol

- A local harness adapted the [instancing controls](../benchmarks/instancing/) and [visibility workload](../benchmarks/instancing/visibility.md). Four contexts on one page alternated submissions through all 24 permutations four times. A second launch reversed context creation and workload order. Values are pooled medians of 192 measurements per engine and workload. No adaptive rescaling, antialiasing or geometry simplification was used.
- The field used 3,840 machined parts at 960 × 480 or 1,920 × 960. Each query covered eight camera poses. CPU time includes camera movement, culling and submission. The automatic path received the completed times through the existing monitor with a nominal 60 Hz frame interval.
- The single-batch controls used 576 or 2,304 animated instances at 960 × 540 or 1,920 × 1,080. Queries covered 16 draws of the simple shader or eight draws of a common four-light metallic shader. Matrices were staged before timing and copied during submission. These custom controls isolate submission and do not exercise the built-in material optimizations.
- Full-frame hashes matched at three validation poses in every comparison. The harness rejected GL errors, timer disjoint events, incomplete queries, wrong instance uploads and blank motion. CPU submission and GPU execution overlap. Do not sum them to estimate frame time.

Short workloads were sensitive to run order and device clocks. In a separate isolated run with four poses per query, HIGH automatic visibility took 1.092 ms on the GPU versus 1.014 and 1.042 ms for the other two engines. The LITE result favored automatic visibility. Repeat on the target device and measure the complete application's frame cadence before enabling it. Sub-microsecond differences on the single-batch controls do not demonstrate a reliable gain.

## Applying the results

See [automatic visibility and incremental bounds](compact-cells.md), [adaptive depth comparisons](adaptive-depth.md), [shared reflection terms](shared-brdf.md) and [bounded resolution feedback](frame-feedback.md). Measure one change at a time and compare the same camera, lighting, image dimensions and color output.
