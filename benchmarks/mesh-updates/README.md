# CPU cost of mesh edits and adaptive controls

The measurements below compare the same scene data before and after the update on an Intel Core i7-8700K with Windows x64 and Node 24.22.3. The reference is `dbc56f7b811d4b0ac89e626977a06590c22db2fa`. Lower elapsed times are better. The benchmarks exercise JavaScript, including preparation of upload ranges. They do not time GPU execution, browser rendering or mobile hardware.

## Packed edits

In this [paired run](standalone.json), each batch updates positions and colors for 1,024 instances. The held case writes identical values. The moving case alternates two sets of packed vectors, changing one position component and two color components per row. All cases use `mergeGap: 15`. The quantity of uploaded data can differ with other gap settings.

| Workload | Reference | Updated | CPU time saved |
| --- | ---: | ---: | ---: |
| Held, per-row calls replaced with packed input | 119.280 µs | 28.136 µs | 76.4% |
| Moving, per-row calls replaced with packed input | 243.703 µs | 100.257 µs | 58.9% |
| Moving, same per-row API on both sides | 286.169 µs | 218.471 µs | 23.7% |
| One 28-frame Carbon Fiber window | 2.162 µs | 1.748 µs | 19.1% |

Read each row as an independent comparison. Each reported value is the median of eleven block means with alternating order. The harness prepares source arrays before timing, verifies 32 sample results, warms up three blocks, and checks the final matrix, RGB, version and upload ranges after each pair of 96-batch blocks. No renderer is attached. The code clears consumed ranges between batches. The cost of generating or converting packed input is outside the measurement. Use the [packed API](../../docs/mesh-updates.md#edit-a-scene-graph-mesh) when the application already has these vectors.

The feedback case uses a separate synthetic workload of 4,096 windows per block. Each window includes 28 calls each to `monitor.record` and `sync` with one published revision. It compares the four-float control vectors. There is no timer query, scene graph binding or real workload in that test. The absolute saving is less than one microsecond per window on this machine.

## Linked rows

The [node fiber comparison](linked-rows.json) uses the same API for both revisions. A single graph updates 32 groups of positions, shared colors and an attribute across 1,024 instances. The reference checks also compare bounding spheres. See the [published protocol](../node-fibers/README.md) for details of the eight paired blocks and warm-up.

| Workload | Reference | Updated | CPU time saved |
| --- | ---: | ---: | ---: |
| Held | 16.091 µs | 8.078 µs | 49.8% |
| One external edit to repair | 16.538 µs | 9.286 µs | 43.9% |
| Positions, colors and weights moving | 78.401 µs | 55.361 µs | 29.4% |

The fast path recognizes consecutive destinations once, checks the current storage for changed values and joins consecutive writes into spans. It still detects external edits to a held pose. Scattered, partial and out-of-order edits keep their component-level checks.

## Reproduce

Use Node 24 and a checkout containing the reference commit. Run both commands from the repository root. Each benchmark reads the reference modules directly from local Git objects.

```sh
node benchmarks/mesh-updates/bench.mjs --revision dbc56f7b811d4b0ac89e626977a06590c22db2fa
node benchmarks/node-fibers/bench.mjs --revision dbc56f7b811d4b0ac89e626977a06590c22db2fa
```
