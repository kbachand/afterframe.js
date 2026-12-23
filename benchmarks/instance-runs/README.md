# Dynamic transparent instance runs

This test asks how much CPU work a renderer can save by combining adjacent transparent draws while keeping the same image. Each frame animates 96 objects with 32 translucent quads apiece. The group order changes as the objects exchange depths. For the grouped arm, Afterframe packs up to 16 compatible objects at a time with `renderer.batchInstances(objects, {shaderCompatible: true})`.

## Recorded result

On one desktop, grouping reduced CPU submission time by **0.175 ms (38%)** against ordinary Afterframe and **0.205 ms (41%)** against ordinary Three.js instancing. The grouped path had a higher median GPU time. All three paths paced at about 16.67 ms per frame. These results support a CPU submission saving for this scene. They do not establish a frame-rate improvement.

| Path | Draws | CPU submit ms | Pose and submit ms | GPU ms | Frame gap ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Afterframe grouped | 6 | 0.290 / 0.490 | 0.755 / 1.025 | 0.449 / 0.453 | 16.670 / 16.735 |
| Afterframe ordinary | 96 | 0.465 / 0.790 | 0.895 / 1.280 | 0.275 / 0.982 | 16.665 / 16.725 |
| Three.js 0.188.0 | 96 | 0.495 / 0.765 | 0.940 / 1.305 | 0.278 / 1.894 | 16.670 / 16.730 |

Each timing pair shows the median of the three run medians and the median of the three run p95 values. Each run uses nearest-rank percentiles. The [compact results](result.json) contain the nine per-run summaries, full-frame reference digests and machine details. They omit individual frame samples. The measured configuration used headless Edge 159 on Windows, an Intel Core i7-8700K and an NVIDIA GTX 1080 Ti through ANGLE Direct3D 11.

CPU submission medians ranged from 0.290–0.295 ms for grouped draws, 0.445–0.480 ms for ordinary Afterframe and 0.435–0.505 ms for Three.js. GPU timings were much less consistent. The grouped GPU median ranged from 0.089 to 0.453 ms across runs. Treat GPU ordering cautiously. The hardware and workload differ substantially from a phone, a shader-heavy scene or a large production application.

## Repeat the comparison

Run the following commands in this directory with Node.js 22 or newer and Microsoft Edge installed. The two reference packages stay outside the checkout.

```sh
export AFTERFRAME_BENCH_ROOT="$(mktemp -d)"
npm install --prefix "$AFTERFRAME_BENCH_ROOT" --no-save --no-package-lock playwright@1.66.1 three@0.188.0
node bench.mjs
node bench.mjs --measure --out local.json
node summary.mjs local.json
```

For PowerShell, set the same variable before the npm and Node commands.

```powershell
$env:AFTERFRAME_BENCH_ROOT = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $env:AFTERFRAME_BENCH_ROOT
npm install --prefix $env:AFTERFRAME_BENCH_ROOT --no-save --no-package-lock playwright@1.66.1 three@0.188.0
node bench.mjs
node bench.mjs --measure --out local.json
node summary.mjs local.json
```

Run `node summary.mjs` without arguments to check the included per-run data and recompute the table. This step has no package or GPU requirements. Avoid competing GPU work when measuring. The runner intercepts all page requests locally and records a digest of the framework sources, reference modules and workload it serves.

## What the test holds constant

- The [workload](workload.mjs) uses one indexed quad, one shared standard material per renderer and identical minimal vertex and fragment shader bodies. Each frame updates every local instance matrix and every object's position. The geometry totals 3,072 quads, 6,144 triangles and 196,608 bytes of matrix data per frame. Grouping adds slot attributes and transform uniforms. The measured byte count is for buffer uploads on the validation frames and excludes uniforms.
- All paths use a 640 × 360 WebGL 2 buffer, pixel ratio one, the same orthographic projection, ordered alpha blending with opacity 0.39, back-face culling, depth testing and disabled depth writes. Antialiasing, shadows, postprocessing and object-level frustum culling are off. Explicit origin-centered bounds keep the engines' transparent depth keys equivalent.
- The [runner](bench.mjs) checks real draw commands, draw state, triangle counts, uploaded bytes and full-frame RGBA hashes. Frames 0 and 37 must differ. Reversing the transparent order at frame 37 must also change the image. Every path must reproduce all three hashes within that run. The validation wrappers and readback are removed from timing.
- Each arm runs in a fresh page. Three rounds rotate the starting engine so each path appears first, second and third once. After 36 warm-up frames, 120 frames measure CPU and pacing. Submission starts before marking instance buffers dirty and ends when render returns. It includes collection, sorting, any grouping and GL command submission. Pose and submit also includes matrix generation. Frame gaps use browser animation timestamps.
- A separate phase requests 30 asynchronous GPU time queries per run when supported. It discards outstanding measurements on a disjoint timer and reports missing results. CPU and GPU numbers describe overlapping pipeline stages and cannot simply be added.
- This compares the convenience of retaining independent scene objects. A developer can manually repack instances or use a specialized batching strategy in other engines too. The shader reads only the documented vertex transforms and order-independent per-instance data. It does not use draw-local instance IDs. Materials needing separate passes, expensive lighting, different states or interleaved incompatible draws may behave differently.
