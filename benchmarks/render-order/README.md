# CPU cost of preparing draw order

The renderer retains a permutation of traversal slots for each opaque, transparent and shadow queue. Each frame still traverses the current scene, tests visibility and updates depth, material and batch keys. If an order remains valid, one adjacent comparison per pair is enough. Small crossings use insertion sort. The renderer switches to the browser's stable sort when the repair budget runs out, the number of items changes, a key is nonfinite or a queue exceeds 4,096 items. Ties follow the new traversal. The permutation stores integers only.

## Reproduce

Use Node.js 22 or later with Git and tar. From a checkout that includes the baseline commit, run the following in PowerShell or a POSIX shell.

```sh
node -e "require('node:fs').mkdirSync('tmp/order-base',{recursive:true})"
git archive --format=tar --output=tmp/order-base.tar ed6f0b7 -- src
tar -xf tmp/order-base.tar -C tmp/order-base
node benchmarks/render-order/bench.mjs tmp/order-base
node --test test/render-order.test.mjs
```

The argument may also point to another checkout. Run on an idle machine. Each JSON line reports the median elapsed microseconds per frame and the raw samples. Positive `savedPercent` values indicate less CPU time in the current checkout.

The two scenes contain 512 and 2,048 meshes, with sixteen shared materials including four transparent ones. All objects remain in view. **Track** moves the camera, **orbit** adds a turn that changes depth ordering, and **shuffle** assigns a new priority to every mesh every frame to stress the fallback. The benchmark alternates which version runs first, discards four warm-up rounds, then measures twelve paired rounds. Each round visits 65,536 meshes per version. It compares every submitted mesh index in order after every pair, outside the timer.

The timer includes camera and priority edits, transform updates, lighting, culling and submission order. WebGL calls are replaced by writes into a preallocated trace. GPU time, shader work, draw calls on hardware and display cadence require separate browser measurements. The shuffle case can incur additional CPU work because a failed repair precedes a full sort.

## Recorded run

[Raw samples](result.jsonl) were measured on Windows with an Intel Core i7-8700K and Node.js 22.0.0. Both versions produced identical submission traces in all six workloads. Lower elapsed time is better.

| Meshes | Workload | Baseline ed6f0b7 (µs) | Reused order (µs) |
| ---: | --- | ---: | ---: |
| 512 | Track | 219.28 | 136.37 |
| 512 | Orbit | 237.49 | 151.33 |
| 512 | Shuffle | 224.84 | 207.28 |
| 2,048 | Track | 1,166.76 | 667.97 |
| 2,048 | Orbit | 1,196.13 | 638.64 |
| 2,048 | Shuffle | 1,020.64 | 962.60 |

In this run, tracking and turning used 36–47% less CPU preparation time. Shuffling showed a smaller difference within the spread of individual samples. These measurements describe one machine and workload. Browser and device timings can differ.
