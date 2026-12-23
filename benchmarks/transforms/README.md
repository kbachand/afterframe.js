# Scene graph transform benchmark

This Node.js benchmark measures the CPU time required to build groups, change transforms and update world matrices. It exercises the default automatic matrix settings in Afterframe and Three.js 0.188.0. It excludes WebGL, rendering, scene assets and display timing.

## Reproduce the comparison

Use a clean temporary directory outside the checkout for the reference package. The benchmark loads it by explicit path. The framework has no runtime or test dependency on the package.

From the framework repository root in a POSIX shell, run

```sh
export AFTERFRAME_BENCH_ROOT="$(mktemp -d)"
npm install --prefix "$AFTERFRAME_BENCH_ROOT" --ignore-scripts --no-save --no-package-lock three@0.188.0
node benchmarks/transforms/bench.mjs > local-transforms.json
```

In PowerShell the equivalent commands are

```powershell
$env:AFTERFRAME_BENCH_ROOT = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
npm install --prefix $env:AFTERFRAME_BENCH_ROOT --ignore-scripts --no-save --no-package-lock three@0.188.0
node benchmarks/transforms/bench.mjs | Set-Content -Encoding utf8 local-transforms.json
```

When running the script outside the repository, set `AFTERFRAME_SOURCE_ROOT` to the framework checkout. Close other workloads and compare repeated runs on the same machine and Node version. The JSON includes CPU, OS, runtime, package version and individual timing samples.

## Method

Each hierarchy contains one root, 32 or 64 branches and the same number of leaves per branch. Every node starts with a deterministic translation, rotation and nonuniform scale. Both implementations receive identical edits through their public APIs.

| Workload | Work inside the timer |
| --- | --- |
| Setup | Construct all groups, attach children, assign transforms and complete the first world update. |
| Static | Call `updateMatrixWorld()` on the root without changing any transforms. |
| Mixed | Move the first branch and move and rotate every twentieth leaf, then update the root. This edits 53 or 206 local transforms and also moves the unedited descendants of the first branch. |
| Moving | Move and rotate every node, including the root and all branches, then update the root. |

Setup measures one complete tree per round. Each update workload reuses its own tree across rounds. A round contains 90 frames for 1,057 nodes and 24 frames for 4,161 nodes. The script alternates which implementation runs first, discards four warm-up rounds and records twelve paired rounds. It measures elapsed time using `performance.now()`. Each update sample is the round's average time per frame. The reported value is the median of those twelve samples. Garbage collection and operating-system scheduling can affect individual rounds, particularly during setup.

After every paired round, the script compares all 16 elements of every local and world matrix outside the timed section. It also compares the initial trees. A maximum absolute difference above `1e-11`, or a nonfinite difference, fails the run. The `three_over_afterframe` field divides the Three.js median time by the Afterframe median time. Values above 1 mean Afterframe took less time in that workload.

## Recorded run

The accompanying [raw results](result.json) were measured on Windows x64 with an Intel Core i7-8700K and Node.js 22.0.0. Values are median microseconds, with lower values indicating less elapsed time. All recorded matrix comparisons had zero maximum absolute difference.

| Nodes | Workload | Afterframe µs | Three.js µs |
| ---: | --- | ---: | ---: |
| 1,057 | Setup | 1,385.95 | 5,102.25 |
| 1,057 | Static | 28.01 | 58.97 |
| 1,057 | Mixed | 38.33 | 64.93 |
| 1,057 | Moving | 261.73 | 207.27 |
| 4,161 | Setup | 13,905.70 | 19,227.95 |
| 4,161 | Static | 179.99 | 429.84 |
| 4,161 | Mixed | 232.68 | 352.44 |
| 4,161 | Moving | 946.65 | 1,124.85 |

On this run, Afterframe took less time for setup, static updates and mixed updates at both sizes. The fully moving results changed direction with tree size. Unchanged transforms can reuse cached matrices, while fully animated nodes also pay for the change checks. These measurements cover one CPU and runtime. Manually frozen trees, different hierarchies, browser rendering and mobile GPU performance require separate measurements.
