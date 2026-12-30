# WebGL 2 scene comparison with Three.js

This benchmark measures two ways to draw the same moving field of 512 ellipsoids, plus a retained scene with a moving camera and transparent surfaces. It uses the public scene graph, renderer and `InstancedMesh` APIs in both libraries. Three.js and Playwright are optional comparison tools and stay outside the runtime.

## Recorded comparison

Afterframe had lower median and p95 CPU submission times than Three.js 0.188.0 in all 12 paired trials. Across four rounds, median submission time was 28.9% lower for retained meshes, 15.4% lower for individually moving meshes and 26.7% lower for instancing. Including pose generation, Afterframe had the lower median in all 12 pairs and the lower p95 in 11. Three.js had the lower p95 in the first instanced pair.

The largest saving for both engines came from drawing 512 identical shapes in one instanced call. This reduced median pose and submission time from 0.9375 to 0.3400 ms in Afterframe and from 1.0550 to 0.3825 ms in Three.js. All nine validation images matched across the engines and retained the previous comparison's digests.

Both engines had a median browser frame interval of 16.665 ms in all three workloads. Afterframe had the lower median GPU time in 7 of 12 pairs and the lower GPU p95 in 9. Across rounds, Afterframe had lower GPU medians for moving and instanced meshes, while Three.js had the lower median for retained meshes. The GPU ranges overlap in all three workloads.

Each pair below gives the median of four run medians and the median of the four p95s, in milliseconds. The range column shows the lowest and highest GPU run medians. The [24 trial summaries](result.json) include every repetition and the reference image digests. They omit individual frame samples.

| Workload | Engine | CPU submit | Pose + submit | GPU | GPU median range | Frame interval |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Retained | Afterframe | 0.7275 / 1.0975 | 0.7350 / 1.1125 | 0.3441 / 1.7925 | 0.1116–0.8294 | 16.6650 / 16.7200 |
| Retained | Three.js | 1.0225 / 1.6200 | 1.0350 / 1.6275 | 0.3287 / 0.6164 | 0.1147–1.2780 | 16.6650 / 16.7225 |
| Moving | Afterframe | 0.6875 / 1.0275 | 0.9375 / 1.2775 | 0.3231 / 0.3348 | 0.3195–0.3256 | 16.6650 / 16.7200 |
| Moving | Three.js | 0.8125 / 1.1325 | 1.0550 / 1.3975 | 0.3251 / 0.3436 | 0.3205–1.5360 | 16.6650 / 16.7175 |
| Instanced | Afterframe | 0.1100 / 0.1650 | 0.3400 / 0.4650 | 0.2222 / 0.2335 | 0.0276–0.2232 | 16.6650 / 16.7075 |
| Instanced | Three.js | 0.1500 / 0.2100 | 0.3825 / 0.4775 | 0.2253 / 0.2391 | 0.2222–0.2294 | 16.6650 / 16.7175 |

The run used Windows, an Intel Core i7-8700K, headless Edge 159, Node.js 24.22.1 and Playwright 1.66.1. The manifest identifies the exact source by its input digest. The standard WebGL renderer string reported only `WebKit WebGL`. All 864 timer queries returned without disjoint readings. The results include the unusually low Afterframe instanced GPU median in round four (0.0276 ms) and the high Three.js moving GPU median in round one (1.5360 ms). These figures describe this browser, hardware and workload.

## Reproduce

Use Node.js 22 or newer and Microsoft Edge. From the repository root, install the comparison tools in the ignored temporary directory. The first run checks images and draw commands without collecting timings. Close competing GPU workloads before the second run.

```sh
npm install --prefix tmp/three-compare --ignore-scripts --no-save --no-package-lock playwright@1.66.1 three@0.188.0
node benchmarks/three-scenes/bench.mjs
node benchmarks/three-scenes/bench.mjs --measure --out tmp/three-scenes.json
node benchmarks/three-scenes/summary.mjs tmp/three-scenes.json
```

Alternatively, set `AFTERFRAME_BENCH_ROOT` to a directory containing the two installed packages. Use `--channel chrome` for an installed Chrome browser. Compare both libraries in the same browser and session. The [summary](summary.mjs) also accepts no arguments to validate and tabulate the [recorded run](result.json) using only Node.

For a regression check, retain the reference version, browser, workload and display settings. Run the baseline and candidate on the same machine with separate output filenames. Compare the run medians and p95s in both reports. Recheck a suspected regression when the reference arm also shifts or when the difference is comparable with the spread between rounds. The manifest captures dependency versions and a digest of the exact modules and workload served. Refresh the comparison in a separate run when updating Three.js.

To check consistency, run the standard measurement twice on the same revision and machine. Choose the number of repetitions before timing and keep all completed runs.

```sh
node benchmarks/three-scenes/bench.mjs --measure --out tmp/first.json
node benchmarks/three-scenes/bench.mjs --measure --out tmp/second.json
node benchmarks/three-scenes/summary.mjs tmp/first.json tmp/second.json
```

The combined summary requires distinct run timestamps, matching inputs, environment, image checks and complete timers. It pools the round summaries and shows which engine submitted each scene faster on the GPU in each matched round. The median gap subtracts Three.js from Afterframe in each round before taking the median. This can differ from the difference of the two pooled medians. Both order columns show median gaps in milliseconds. A positive gap in either order is a reason to check timing sensitivity. The last column requires a lower Afterframe GPU median in every round. An advantage on one device cannot predict a win on another.

## Workload and parity

The [workload](workload.mjs) builds one indexed ellipsoid with 168 triangles. All 512 shapes remain in view, giving 86,016 triangles per frame. The drawing buffer is 960 × 540 at a device pixel ratio of one. Both libraries use the same orthographic camera motion, geometry arrays, shader bodies, fixed directional light, specular highlight and rim light. The shader applies the same color conversion. Both use back-face culling and less-than-or-equal depth testing. Frustum tests are enabled with explicit conservative bounds. Shadows, postprocessing, multisampling and optional draw grouping are off.

| Workload | Animation | Draws | Buffer uploads per validation frame |
| --- | --- | ---: | ---: |
| Retained | Camera moves past 512 fixed meshes sharing eight materials. The 128 alpha-blended meshes test depth without writing it. | 512 | 0 bytes |
| Moving | All 512 opaque meshes translate and rotate independently with one shared material. | 512 | 0 bytes |
| Instanced | The same opaque transforms are written with `setMatrixAt` into one dynamic batch. | 1 | 32,768 bytes |

Uniform writes are excluded from buffer byte counts. In the [runner](bench.mjs), Playwright serves local modules in an isolated page and rejects external requests. Every trial checks WebGL draw commands, depth, blending, culling, triangle counts and uploads at poses 0, 37 and 89. Full RGBA hashes must match across both libraries and all repetitions for each workload. The moving and instanced versions must also match each other. The three poses must produce distinct images. The runner aborts on disagreement, WebGL errors or context loss. Instrumentation and pixel readback run before warmup.

## Measurement

Each of four rounds tests all three workloads. The first engine alternates across rounds and every arm starts on a fresh page. After 36 warm-up frames, 120 animation frames measure the CPU and browser cadence. **CPU submit** starts immediately before marking any instance buffer dirty and calling render. **Pose + submit** also includes camera movement, procedural animation and instance matrix generation. **Frame interval** uses successive browser animation timestamps. **GPU** measures rendering during a separate 36-frame phase with asynchronous `EXT_disjoint_timer_query_webgl2` queries when available. The runner discards pending samples on a disjoint reading and records missing queries. CPU and GPU work can overlap.

The results cover a shared application shader. The two libraries' built-in physical materials, loading, first-use compilation, texture streaming, shadow maps and heavy offscreen culling require different experiments. Browser scheduling, GPU clocks and driver behavior can affect these small timings. Test on representative target hardware before choosing a rendering strategy.

## Optional paired GPU measurement

Use this separate trial to check how much the timing result depends on when each engine draws. With the comparison dependencies above installed, run the following command from the repository root.

```sh
node benchmarks/three-scenes/bench.mjs --paired-gpu --out tmp/paired-gpu.json
```

Each workload runs on two visible WebGL 2 canvases in the same page, each with its own 960 × 540 drawing buffer. Both engines use the same scene preparation, camera poses and draw calls as the standard comparison. The runner checks the three RGBA hashes, raster state, coverage, topology and uploads before timing. It alternates context creation order across four rounds. Within each round the first draw alternates every animation frame, including the 36 warm-up frames. Each measured frame uses the same pose for both engines. Only the draw is inside each timer query.

The output includes all accepted frame pairs in raw nanoseconds. Each of the four rounds attempts 120 pairs per workload. A GPU disjoint signal from either context discards every pending pair. Nonpositive or nonfinite readings and queries still pending after 30 extra frames count as invalid or incomplete pairs. No slow positive sample is trimmed. The command fails on missing timer support, unequal images, GL errors or a round with no usable pairs.

The `summary` section reports milliseconds. A negative `delta.median` means Afterframe took less GPU time for the median pair. The runner subtracts the two times for each frame before taking this median. Review the 5th and 95th percentiles, median absolute deviation, win and tie counts, discarded pairs and the medians by round, first draw and first context. `consistentDirection` is true only when the median differences in all of these groups have the same nonzero sign. This is a sensitivity check. It cannot establish statistical significance or predict the ranking on another device.

After each animation frame wait, the runner draws one untimed pose per engine in the same order as the first measured pair. These draws use the camera and animation one trial length ahead to exercise the same uploads and reduce the effect of GPU idle time on the first draw. After each warm and timed draw, a single pixel read finishes that context's work before the next draw. All readbacks are outside the timers. This changes scheduling and can affect clock speeds, so this mode measures isolated draws.

For a sustained workload, add `--sustained` to `--paired-gpu`. This runs three consecutive measured pairs between animation frames, 360 pairs per round. An odd number of pairs lets both engines take turns drawing first after the wait. Each draw still has its own query and pose. The extra work can change GPU clocks and makes this a separate measurement. Use the original `--measure` run for asynchronous playback, CPU cost and frame cadence. The original `summary.mjs` expects that separate-page format.
