# WebGL 2 scene comparison with Three.js

This benchmark measures two ways to draw the same moving field of 512 ellipsoids, plus a retained scene with a moving camera and transparent surfaces. It uses the public scene graph, renderer and `InstancedMesh` APIs in both libraries. Three.js and Playwright are optional comparison tools and stay outside the runtime.

## Recorded comparison

Afterframe used less median CPU submission time than Three.js 0.188.0 in all 12 paired trials. Across four rounds, the reductions were 35.5% for retained meshes, 12.8% for individually moving meshes and 22.8% for instancing. Afterframe also had lower median and p95 times when pose generation was included. Both engines had a median browser frame interval of 16.665 ms. GPU ranges overlap in all three cases.

The largest saving for both engines came from drawing 512 identical shapes in one instanced call. This reduced median pose and submission time from 1.0675 to 0.3225 ms in Afterframe and from 1.2075 to 0.3450 ms in Three.js. All nine validation images matched across the engines and retained the previous comparison's digests.

Each pair below gives the median of four run medians and the median of the four p95s, in milliseconds. The range column shows the lowest and highest GPU run medians. The [24 trial summaries](result.json) include every repetition and the reference image digests. They omit individual frame samples.

| Workload | Engine | CPU submit | Pose + submit | GPU | GPU median range | Frame interval |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Retained | Afterframe | 0.8225 / 1.2650 | 0.8325 / 1.2750 | 0.2319 / 0.2504 | 0.2017–0.2417 | 16.6650 / 16.7250 |
| Retained | Three.js | 1.2750 / 1.8825 | 1.2875 / 1.8925 | 0.2406 / 0.9078 | 0.2335–2.0716 | 16.6650 / 16.7325 |
| Moving | Afterframe | 0.8325 / 1.2975 | 1.0675 / 1.6000 | 0.2509 / 0.2632 | 0.2458–2.0091 | 16.6650 / 16.7250 |
| Moving | Three.js | 0.9550 / 1.4125 | 1.2075 / 1.7150 | 0.2483 / 0.2652 | 0.2437–0.2550 | 16.6650 / 16.7325 |
| Instanced | Afterframe | 0.1100 / 0.1575 | 0.3225 / 0.4250 | 0.1792 / 0.1930 | 0.1741–0.1853 | 16.6650 / 16.7300 |
| Instanced | Three.js | 0.1425 / 0.2125 | 0.3450 / 0.4525 | 0.1782 / 0.1925 | 0.1731–0.1833 | 16.6650 / 16.7300 |

The run used Windows, an Intel Core i7-8700K, headless Edge 159, Node.js 24.22.1 and Playwright 1.66.1. The manifest identifies the exact source by its input digest. The standard WebGL renderer string reported only `WebKit WebGL`. All 864 timer queries returned. Two unusually high GPU medians in round two (Three.js retained and Afterframe moving) remain in the measurements. These figures describe this browser, hardware and workload.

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
