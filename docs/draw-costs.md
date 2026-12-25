# Draw and visibility costs

Updated December 24, 2026. Compare the result to the [previous measurements](visibility-costs.md). The reference here is 90b3bdf, which already had automatic refinement. The earlier table used packed geometry as its reference.

## One draw

The renderer can send a lone opaque item directly after the clear when there are no registered batch groups. It still invokes draw hooks, applies draw ranges, binds the same geometry and restores the write masks. Eligible [camera products](frame-preparation.md) now reuse a pass-local matrix. Nested draws borrow separate storage.

An unmodified, untextured `MeshBasicMaterial` with full opacity, no alpha cutoff and no transparency can omit the fragment discard. The GPU can then reject hidden fragments earlier. This is automatic and adds no draw. Changing opacity, enabling a cutoff or using a color or alpha map selects the general path. Shader replacements, overridden chunks and custom uniforms retain control of coverage.

Two runs shared one WebGL context between two copies each of the previous and current renderers. The second launch reversed creation and workload order. Each measurement used 96 GPU timers, four draws per timer and balanced submission order. Full-frame hashes matched for three sampled poses. These percentages compare the mean of each version's two median times within a launch.

| Single unlit batch | GPU time saved in run 1 | GPU time saved in run 2 |
| --- | ---: | ---: |
| LITE | 5.8% | 5.7% |
| HIGH | 4.1% | 1.7% |
| LITE with overlap | 3.9% | 19.2% |
| HIGH with overlap | 18.4% | 18.6% |

The test animated 576 or 2,304 individually colored cubes, at 960 × 540 or 1,920 × 1,080. The overlap test enlarged the cubes and distributed them in depth. CPU medians moved both ways, from 7.1% slower to 8.0% faster. The custom shaders below do their own lighting and do not use this specialization.

## Visibility

[Compact views](compact-cells.md) now clip boundary rows in groups of 32 and copy displaced complete cells in bulk. For a camera translating with a fixed orientation, a small optional `reuseMargin` allows additional offscreen rows in exchange for fewer copies and uploads. It defaults to zero. After three stationary updates the view tightens again. Check the GPU cost before increasing the margin.

The table reports **CPU submission / GPU execution in microseconds** per render. All engines ran in Edge 159 on one GTX 1080 Ti with driver 560.94. LITE and HIGH are fixed workloads on that GPU. Each engine occupied all four context creation positions, with all 24 submission orders four times per position. Each cell is the arithmetic mean of the four run medians. Each run covered 96 queries per engine. Timings include a full matrix upload for the single-batch controls and camera movement plus culling for the field. CPU and GPU work can overlap.

| Workload | 90b3bdf | Current | Three.js 0.188.0 | Babylon.js 9.40.0 |
| --- | ---: | ---: | ---: | ---: |
| LITE simple | 13.24 / 7.20 | 12.42 / 7.17 | 13.40 / 7.23 | 29.22 / 7.24 |
| HIGH simple | 28.67 / 35.96 | 27.30 / 35.97 | 30.31 / 35.92 | 43.59 / 35.93 |
| LITE metallic | 19.84 / 20.12 | 19.61 / 20.15 | 24.22 / 20.31 | 55.47 / 20.25 |
| HIGH metallic | 30.94 / 81.08 | 29.92 / 81.08 | 36.33 / 82.40 | 64.06 / 82.47 |
| LITE field | 50.78 / 23.07 | 44.14 / 23.93 | 76.02 / 42.81 | 115.47 / 38.46 |
| HIGH field | 48.83 / 47.05 | 43.67 / 46.98 | 71.17 / 56.78 | 110.39 / 51.27 |
| HIGH field, four poses | 71.41 / 48.22 | 67.66 / 47.80 | 102.97 / 57.01 | 182.34 / 52.65 |

The [field](../benchmarks/instancing/visibility.md) used 3,840 parts at 960 × 480 or 1,920 × 960, eight poses per timer unless marked. Using a 0.75-unit margin in a separate balanced run reduced CPU submission from 52.50 to 35.47 µs on LITE and from 49.30 to 34.06 µs on HIGH. GPU time increased from 32.01 to 34.62 µs and from 46.38 to 46.42 µs respectively. The default avoids this extra coverage. The tighter LITE path still measured 0.86 µs slower on the GPU in the table. Context order alone could reverse the apparent winner in the single-batch tests.

A separate six-round run of the original four-pose HIGH harness launched workloads in isolation. Median GPU time was 353 µs for automatic refinement, 476 µs for Three.js and 161 µs for Babylon.js. The automatic path ranged from 46 to 898 µs across rounds. The isolated test and the interleaved runs answer different questions. Repeat both on target hardware. The measurements do not establish a universal performance lead.
