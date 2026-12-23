# Shared vector outputs and mesh updates

This CPU benchmark measures one connected node fiber updating 1,024 instances. It uses 32 animated position groups, a common RGB tint and a custom scalar attribute. Each sample visits 3,072 destinations. The mesh starts with a bounding sphere so moving rows also exercise conservative bounds updates.

## Packed position and color updates

The [new paired recording](typed-rows.json) compares with `a801fec` on Node 24.22.3, Windows x64 and an Intel Core i7-8700K. The input, 1,024 instances, 3,072 destinations and reference checks are unchanged. Each value is the median of eight block means.

| Workload | Before | After | CPU time saved |
| --- | ---: | ---: | ---: |
| Held pose | 34.934 µs | 17.551 µs | 49.8% |
| One external position edit per sample | 36.451 µs | 17.627 µs | 51.6% |
| All rows moving and changing color and weight | 145.529 µs | 77.033 µs | 47.1% |

The moving path reads transform columns directly and avoids expanding a bounding sphere when the new instance fits safely inside it. Near a boundary it still performs the full union. Position and RGB channels use 32-bit views over the same floating-point storage to compare and copy triples, including signed zeros, while preserving separate upload spans. All 24 paired blocks took less CPU time in this test. GPU execution and frame rate are outside its scope.

To reproduce this comparison, use a checkout that contains the reference revision and run the following command.

```sh
node benchmarks/node-fibers/bench.mjs --revision a801fec30e059df5941ee8cce49d91393bd81ec1
```

## Earlier grouping comparison

The [paired measurements](result.json) used Node 24.22.3 on Windows x64 and an Intel Core i7-8700K. Times are median microseconds per sample across eight blocks. Lower values mean less CPU time.

| Workload | Revision `82f4270` | Grouped updates | CPU time saved |
| --- | ---: | ---: | ---: |
| Held pose | 172.382 µs | 35.717 µs | 79.3% |
| Held pose with one external position edit per sample | 214.387 µs | 36.026 µs | 83.2% |
| All rows moving and changing color and weight | 455.521 µs | 142.688 µs | 68.7% |

Grouping lets a connection validate storage once per owner and skip undo records for rows it can only write once. A held pose also reuses the derived values of the vector graph. The connection continues to inspect live storage so it can repair an external edit.

## Reproduce

Run from the repository root with Node 24 and Git. The checkout must contain commit `82f42709e4ebfea120a2767bc4bd047dc5baf812`. The script loads its modules directly from Git objects in an isolated module namespace and compares them with the current working tree.

```sh
node benchmarks/node-fibers/bench.mjs
```

Each workload checks 32 samples against the reference before timing. These checks cover returned poses, complete matrix, color and weight buffers, attribute versions, queued ranges and bounding spheres. Some checks retain pending ranges across samples to exercise upload merging. Each version then warms up for 128 samples. The benchmark alternates which version runs first in each pair of 96-sample blocks and checks the final state after every pair. CPU time saved is one minus the ratio of the two median block means.

The timed loop includes the input sample, graph calculations, destination checks, writes, bounds maintenance and clearing upload ranges as a renderer would after consuming them. The repair case also includes the outside edit. Setup, validation against the reference, rendering and GPU uploads are outside the timed loop. These results describe this workload on one machine. Device frame rates depend on other work in the application and on the GPU.
