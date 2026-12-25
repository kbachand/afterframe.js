# Matched WebGL 2 instancing benchmark

The benchmark measures the CPU time it takes to submit one moving batch. Each engine renders the same 576 cubes through its own scene graph and instancing API. The test uses matching custom shaders to keep lighting cost equal.

[Updated lighting tests](../../docs/ambient-lighting.md) cover stock physical materials, matching shaders and camera movement.

## Single draws and sustained submission

For a scene with offscreen objects, see the [large-field comparison](visibility.md). Here all 576 cubes are visible and the three engines issue the same draw. Each GPU column shows milliseconds per render. The CPU column shows milliseconds per submission during the isolated run. Each number is the median of six run medians.

| Engine | CPU submit | Isolated GPU | Sustained GPU A | Sustained GPU B |
| --- | ---: | ---: | ---: | ---: |
| Afterframe.js | 0.1300 | 0.1137 | 0.0527 | 0.0782 |
| Three.js 0.188.0 | 0.1400 | 0.1162 | 0.0785 | 0.0794 |
| Babylon.js 9.40.0 | 0.2525 | 0.1203 | 0.0440 | 0.0789 |

The [isolated test](reference/edge-159-isolated.json) used 45 warmup frames, 180 CPU samples and 60 GPU queries per run. Afterframe had lower GPU medians in three of six rounds against Three.js and six of six against Babylon.js. Frame interval p95 was 16.74 ms for all three to two decimal places.

[Sustained A](reference/edge-159-sustained-a.json) and [sustained B](reference/edge-159-sustained-b.json) measure throughput over 16 successive poses per GPU query. Every render still clears the framebuffer, uploads 36,864 bytes of matrices and submits all 6,912 triangles. The test stages the poses before the query and includes copying them into each engine's arrays. It checks the initial two poses and an additional final pose for matching hashes and upload sizes. Each session uses all six engine orders, 12 warmup blocks, 60 separately sampled CPU frames, another 12 warmup blocks and 48 GPU queries per run. Session B and the isolated test include the optional boundary refinement code added after A. This scene does not use any culling.

All sessions ran on Edge 159.0.4402.78 and a GeForce GTX 1080 Ti via ANGLE D3D11. Across the two sustained sessions Afterframe had lower GPU medians in 10 of 12 rounds against Three.js and 9 of 12 against Babylon.js. Babylon.js had the lowest overall median in A. Individual run medians ranged from 0.0074 to 0.1686 ms, with large shifts between runs. The small differences in session B do not establish a consistent speed advantage on equal draws.

Use the [dependency setup](#repeat-the-benchmark) below, then run from this directory.

```sh
node bench.mjs --source ../../src --measure --runs 6 --warmup 45 --frames 180 --gpu 60 --out results/isolated.json
node bench.mjs --source ../../src --measure --sustained 16 --runs 6 --warmup 12 --frames 60 --gpu 48 --out results/sustained.json
node summary.mjs reference/edge-159-isolated.json
node summary.mjs reference/edge-159-sustained-a.json
node summary.mjs reference/edge-159-sustained-b.json
```

## Earlier vector and mesh updates

[Session B](reference/edge-159-vector-b.json) and [session C](reference/edge-159-vector-c.json) used the same engine digest, Windows, Edge 159.0.4402.78 and a GTX 1080 Ti. Each engine drew 576 moving cubes at 960 × 540 in one call, submitting 6,912 triangles and uploading 36,864 bytes. Both validation frames matched across all 36 runs.

| Engine | CPU submit | Pose + submit | GPU B | GPU C | Frame interval p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Afterframe.js | 0.1200 ms | 0.1725 ms | 0.1106 ms | 0.0660 ms | 16.7300 ms |
| Three.js 0.188.0 | 0.1350 ms | 0.1850 ms | 0.1213 ms | 0.0717 ms | 16.7300 ms |
| Babylon.js 9.40.0 | 0.2500 ms | 0.3075 ms | 0.1183 ms | 0.0686 ms | 16.7275 ms |

Afterframe used **11.1% less median CPU submission time** than Three.js and **52.0% less** than Babylon.js. It had the lowest CPU submission median in all 12 paired rounds. Frame intervals were similar. The GPU median was lower in 9 of 12 rounds against Three.js and 11 of 12 against Babylon.js. GPU readings varied substantially between sessions, so the table keeps them separate.

[Session A](reference/edge-159-vector-a.json) preceded the final texture and shader utility edits. Its CPU submission medians were 0.1100, 0.1325 and 0.2375 ms respectively. The corresponding GPU medians were 0.0594, 0.0538 and 0.1132 ms, with Three.js ahead. Some individual GPU medians were near 0.01 ms and others exceeded 0.1 ms. The spread is too large for a consistent GPU ranking.

Each session rotated engine order across six rounds. Each run recorded 180 CPU samples after 45 warm-up frames, followed by 60 separate GPU queries. CPU and frame interval columns report medians of the 12 run medians or p95 values. Each GPU column reports the median of six run medians. Reproduce with the setup below and `--measure --runs 6 --warmup 45 --frames 180 --gpu 60`. Check a recording with `node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-vector-b.json`, changing the filename for A or C.

This benchmark updates every matrix and uses matching custom shaders. See the separate [vector propagation](../node-fibers/README.md) and [mesh edit](../mesh-updates/README.md) measurements for workloads with shared inputs and sparse writes.

## Physical shading and render list reuse

On [0089834](https://github.com/kbachand/afterframe.js/tree/00898348b876aa4946c82c8e65c985fc82eeb4ca), the single moving batch had the following medians. The test still uses the same custom shader workload. The [physical light comparison](../light-volumes/README.md) separately measures the effect of changes to the standard shader.

| Engine | CPU submit | Pose and submit | GPU, session A | GPU, session B | GPU, combined | Frame interval p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Afterframe.js | 0.125 ms | 0.180 ms | 0.110080 ms | 0.107008 ms | 0.108032 ms | 16.735 ms |
| Three.js 0.188.0 | 0.145 ms | 0.2025 ms | 0.114176 ms | 0.117248 ms | 0.115712 ms | 16.730 ms |
| Babylon.js 9.40.0 | 0.2575 ms | 0.315 ms | 0.115712 ms | 0.118272 ms | 0.117760 ms | 16.735 ms |

Afterframe had lower CPU submission and GPU medians in all 12 paired rounds against both engines. CPU submission time was 13.8% lower than Three.js and 51.5% lower than Babylon.js. The GPU differences were 6.6% and 8.3%, both under 0.010 ms. All three engines ran at about 60 FPS. This test cannot establish which engine is fastest on a different device or scene.

[Session A](reference/edge-159-pass-a.json) and [session B](reference/edge-159-pass-b.json) used Edge 159.0.4402.78 on Windows with ANGLE D3D11 and a GTX 1080 Ti. Dynamic scaling was disabled. Each validation frame used one draw, 576 visible cubes, 6,912 triangles and a 36,864-byte matrix transfer. Both RGB hashes and sampled channels matched in all 36 runs. Six rounds per session rotated engine order at 960 × 540. Each run used 45 warm-up frames, 180 CPU samples and 60 separate GPU queries. Combined values are medians of the 12 run medians or p95 values. Clock state and background activity can affect the ranges in the raw results.

Use the setup below with `--measure --runs 6 --warmup 45 --frames 180 --gpu 60` twice. Check each file with `node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-pass-a.json` and repeat with `edge-159-pass-b.json`.

## Frame feedback and shared vector updates

Two new recordings use a fixed resolution. The optional [frame feedback controller](../../docs/frame-feedback.md) is inactive during this comparison. Every engine shades the same pixels, updates all 576 transforms and submits 6,912 triangles in a single draw. Both reference frames matched exactly in all 36 runs. Each run uploaded the full 36,864 bytes on both validation frames.

| Engine | CPU submit | Pose + submit | GPU session A | GPU session B | GPU combined | Frame interval p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Afterframe.js | 0.130 ms | 0.1875 ms | 0.11264 ms | 0.10957 ms | 0.11110 ms | 16.738 ms |
| Three.js 0.188.0 | 0.145 ms | 0.2025 ms | 0.11624 ms | 0.11366 ms | 0.11469 ms | 16.735 ms |
| Babylon.js 9.40.0 | 0.265 ms | 0.3200 ms | 0.11779 ms | 0.11573 ms | 0.11677 ms | 16.735 ms |

Afterframe used 10.3% less median CPU submission time than Three.js and 50.9% less than Babylon.js. It had the lowest CPU median in each of 12 rounds. Its median GPU time was 3.1% lower than Three.js and 4.9% lower than Babylon.js. In paired rounds it was lower 11 times against each engine, higher once against Three.js and tied once with Babylon.js. All three sustained about 60 FPS. The absolute GPU differences were under 0.006 ms. Individual runs varied widely, especially at the start of each session. These measurements support a small advantage on this desktop and workload. They do not establish a general speed ranking.

[Session A](reference/edge-159-feedback-a.json) and [session B](reference/edge-159-feedback-b.json) used the same workload and engine digests, Edge 159 on Windows, ANGLE D3D11 and a GTX 1080 Ti. Each session used six rounds with rotating order at 960 × 540. Each run warmed up for 45 frames and collected 180 CPU samples followed by 60 separate GPU queries. Combined columns use the median of 12 run medians or 12 run p95 values. The [node update comparison](../node-fibers/README.md) measures a separate CPU workload against an earlier Afterframe revision.

Use the setup below with `--measure --runs 6 --warmup 45 --frames 180 --gpu 60` twice. To validate the saved samples, run

```sh
node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-feedback-a.json
node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-feedback-b.json
```

## Shared camera transform

The [frame preparation guide](../../docs/frame-preparation.md) describes how Afterframe can compute a grouped projection and view matrix once per pass. The benchmark still uses the original shaders, lighting, instance count and motion. All engines draw 576 visible cubes in one call, submit 6,912 triangles and upload 36,864 bytes per frame. Both reference poses matched exactly in all 36 runs across two sessions.

| Engine | CPU submit | CPU submit p95 | Pose + submit | GPU time | Frame interval p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Afterframe.js | 0.130 ms | 0.1975 ms | 0.1900 ms | 0.09216 ms | 16.7300 ms |
| Three.js 0.188.0 | 0.1425 ms | 0.2050 ms | 0.1975 ms | 0.11469 ms | 16.7325 ms |
| Babylon.js 9.40.0 | 0.265 ms | 0.3650 ms | 0.3250 ms | 0.11418 ms | 16.7300 ms |

The [final recording](reference/edge-159-camera.json) shows 19.6% lower median GPU time than Three.js and 19.3% lower than Babylon.js. In an [earlier trial](reference/edge-159-camera-trial.json) with the same camera optimization, before pass isolation and additional validation, the medians were 0.10752, 0.11622 and 0.11366 ms respectively. That gives smaller differences of 7.5% and 5.4%. Run medians overlapped. For example, Afterframe's final GPU medians ranged from 0.0123 to 0.1096 ms. All three engines sustained about 60 FPS. These measurements describe one workload and device. They cannot establish a general ranking or isolate a causal speedup.

Both sessions ran on Edge 159 on Windows with ANGLE D3D11 and a GTX 1080 Ti at 960 × 540. Each session used six rounds with rotating engine order, 45 warmup frames, 180 CPU samples and 60 separate GPU queries per engine per round. Columns show the median of six run medians or six run p95s. Reproduce with the setup below and `--measure --runs 6 --warmup 45 --frames 180 --gpu 60`. Check the recorded results with

```sh
node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-camera.json
node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-camera-trial.json
```

## Retained bindings

Afterframe keeps the current vertex array, array buffer and clear color across frames. The renderer still uploads every changed pose. A camera pass builds its clipping planes only when an eligible object requests culling. The scene, transforms and competing engines are unchanged.

| Engine | CPU submit | CPU submit p95 | Pose + submit | GPU time | Frame interval p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Afterframe.js | 0.115 ms | 0.180 ms | 0.175 ms | 0.1126 ms | 16.735 ms |
| Three.js 0.188.0 | 0.140 ms | 0.200 ms | 0.185 ms | 0.1126 ms | 16.730 ms |
| Babylon.js 9.40.0 | 0.245 ms | 0.350 ms | 0.295 ms | 0.1044 ms | 16.740 ms |

Median CPU submission was 18% lower than Three.js and 53% lower than Babylon.js. Including pose generation, the differences were 5% and 41%. All engines kept the same display cadence. Babylon.js recorded the lowest median GPU time. Per-run GPU variation was large.

The [nine runs](reference/edge-159-bindings.json) used headless Edge 159 on Windows, a GTX 1080 Ti, ANGLE D3D11 and 960 × 540 pixels. Each engine ran once in each position. Each run had 45 warmup frames, 180 CPU samples and 60 separate GPU queries. The table gives medians of the three run statistics per engine. Both reference images matched exactly with one draw, 6,912 triangles and 36,864 bytes uploaded per frame.

Check the recording with `node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-bindings.json`. For a new recording use `--measure --runs 3 --warmup 45 --frames 180 --gpu 60`. Repeat on the target device before choosing a renderer based on small timing differences.

## Instance cells and vector fibers revision

The [recorded validation and samples](reference/edge-159-cells.json) cover the same **one-draw** scene with every copy visible. This tests the normal instanced path. Spatial partitioning and grouping many separate draws are deliberately disabled. The [city example](../../docs/instance-cells.md) measures how much work partitioning skips when only a subset is visible.

| Engine | CPU submission | Pose and submission | GPU query | Frame interval p95 |
| --- | ---: | ---: | ---: | ---: |
| Afterframe.js | 0.145 ms | 0.205 ms | 0.1167 ms | 16.74 ms |
| Three.js 0.188.0 | 0.140 ms | 0.190 ms | 0.1178 ms | 16.74 ms |
| Babylon.js 9.40.0 | 0.260 ms | 0.320 ms | 0.1147 ms | 16.74 ms |

These are medians of three run medians, except for the last column which reports the median of three run p95s. Each run used 45 warmup frames, 180 measured frames and a separate 60-sample GPU phase on Edge 159, ANGLE D3D11, GTX 1080 Ti, 960 × 540. The engine order rotated each round. All reference frame comparisons matched. Three.js had a small CPU lead in this run. GPU query medians varied by roughly an order of magnitude across some runs, so differences between the aggregate GPU values cannot establish a speed ranking.

Recompute with `node benchmarks/instancing/summary.mjs benchmarks/instancing/reference/edge-159-cells.json`. To collect another series using the setup below, pass `--measure --runs 3 --warmup 45 --frames 180 --gpu 60` to the benchmark.

## Earlier recorded result

On this desktop, the median time to submit the batch was 0.0075 ms lower with Afterframe than with Three.js. That gap is small compared with variation between runs. Afterframe used 47% less submission time than Babylon.js. All three engines paced at approximately 60 frames per second.

| Engine | CPU submission median | CPU submission p95 | Pose and submission median | Frame interval p95 |
| --- | ---: | ---: | ---: | ---: |
| Afterframe | 0.1325 ms | 0.1975 ms | 0.1825 ms | 16.7325 ms |
| Three.js 0.188.0 | 0.1400 ms | 0.1975 ms | 0.1925 ms | 16.7300 ms |
| Babylon.js 9.40.0 | 0.2500 ms | 0.3700 ms | 0.3075 ms | 16.7375 ms |

These are medians of six per-run statistics. Each engine contributed 1,080 timed frames. The run used headless Microsoft Edge 159.0.4402.55 with ANGLE on an NVIDIA GeForce GTX 1080 Ti and Direct3D 11. GPU timer samples varied between rounds, so this result does not establish a GPU ranking. It also cannot predict results on phones, with built-in material systems, or in complex scenes.

The measured source is [revision d81299d](https://github.com/kbachand/afterframe.js/tree/d81299d0ed717b867f7baa555a77a19be3105046). It precedes the follow-up matrix multiplication, depth conversion and shadow preparation changes. [Raw measurements](reference/edge-159.json) include every sampled duration, draw checks, browser version and engine source digest. Run `node summary.mjs` from this folder with Node 24 to check and recompute the recorded statistics. This step needs no external packages or GPU.

## Renderer identification and recorded workloads

The instancing, instance-run and light-volume runners now read `gl.getParameter(gl.RENDERER)`. Browsers may return a generic label. Record the GPU and driver separately when comparing machines. A matching browser label alone cannot establish that two runs used the same hardware.

Instancing reports mark this label with `manifest.rendererSource = "RENDERER"` and record the exact workload digest. New reports must match the current script. The older reports in `reference/` retain their original GPU names, timings and hashes. For reports without this marker, [the validator](workload-digest.mjs) also accepts one pinned SHA-256 pair per script. Each pair connects the original [workload, sustained or visibility source at 230e906](https://github.com/kbachand/afterframe.js/tree/230e9065ae232c0e7a21892e1130e465bd80973f/benchmarks/instancing) with the revision changing only the renderer label query. Any further source change invalidates that exception. The image, geometry, timing and order checks are unchanged.

## Repeat the benchmark

Run these commands from this folder, assumed to be two levels below the checkout root. Use Node 24 and Microsoft Edge. Install the three packages in a separate directory outside the project. Set `AFTERFRAME_BENCH_ROOT` to the directory containing that external `node_modules`. No package is installed into the framework.

```sh
mkdir -p ../../../afterframe-bench-deps
npm install --prefix ../../../afterframe-bench-deps --ignore-scripts --no-audit --no-fund --save-exact playwright@1.66.1 three@0.188.0 babylonjs@9.40.0
export AFTERFRAME_BENCH_ROOT=../../../afterframe-bench-deps
```

In PowerShell set `$env:AFTERFRAME_BENCH_ROOT='../../../afterframe-bench-deps'`. Point `--source` at the framework’s `src` folder.

```sh
node bench.mjs --source ../../src --check-files
node bench.mjs --source ../../src --out results/check.json
node bench.mjs --source ../../src --measure --runs 6 --out results/measured.json
node summary.mjs results/measured.json
```

The file check resolves the supplied packages and reads the engine without opening a browser. The next command checks the actual draws and pixels without timing. The command above runs six rounds with 45 warm-up frames, 180 measured frames and up to 30 GPU samples in a separate phase. Use `--runs`, `--frames`, `--warmup` or `--gpu` to change those counts. Keep the number of rounds a multiple of three to balance order.

The runner reads engine modules once and records a source digest. It serves only the selected files through an in-memory Playwright route. No listening HTTP server is required. Measurements are written to the specified output file. Use a different name for each run.

## Workload

- One indexed, 24-vertex cube mesh with 36 unsigned 16-bit indices. A grid of 576 animated instances produces 6,912 triangles per frame. Every frame updates the same 576 column-major transform matrices in a single 36,864-byte upload.
- Identical directional Lambert lighting and ambient contribution in a custom shader on each engine. Shader adapters handle instance attribute names and camera uniforms. Each engine runs its own scene graph, traversal, uniform binding, buffer updates and instancing path. The materials are intentionally simple to isolate these operations.
- One orthographic camera and one 960 × 540 drawing buffer at device pixel ratio 1. Depth testing and back-face culling are enabled. Blending, antialiasing, shadow passes and postprocessing are disabled. Object-level frustum rejection is disabled because every instance is visible.
- Each run uses a fresh headless Edge page. The three engines run sequentially in rotating order so each gets one start, middle and final slot. No other GPU benchmarks should run at the same time.

## Correctness

The lab validates WebGL commands and reads pixels before timing. It checks that each pose has one indexed instance draw, matching triangle counts, the full transform upload and matching raster state. It checks two poses for movement, color variation and coverage. Identical full-frame RGB checksums and a sampled channel comparison are required across all runs. Error or context loss stops the run. The validation instrumentation is removed before warm-up.

## Interpretation

- **Submission** measures CPU time from marking or uploading the new instance data through return from the engine’s render call. **Pose and submission** includes calculation of the matrices as well. Both exclude any synchronous GPU readback.
- **Pacing** uses requestAnimationFrame timestamps across the measured frames. The reported rate is bounded by the browser and display cadence. Differences in submission time may have no visible effect on this rate.
- **GPU** uses WebGL 2 disjoint timer queries only when supported. Results are polled on later animation frames and discarded on clock disjoint. Missing samples stay missing. The GPU phase runs after the CPU and pacing phase.
- Each summary reports the minimum, median and maximum of run statistics. Per-run medians and 95th percentiles use nearest rank. Keep raw samples when publishing an interpretation. Small differences near the timer resolution or with overlapping run ranges are inconclusive.

To increase the geometry workload use `--scale 2` for 2,304 cubes. For a CPU scheduling experiment use `--throttle 4`. These are different workloads and should be reported separately. Throttling does not model a phone GPU or a mobile operating system.
