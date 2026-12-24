# Chart preparation on the CPU

Run the benchmark from the repository root with Node.js 22 or newer. It has no package dependencies.

```sh
node benchmarks/charts/bench.mjs
```

The [benchmark](bench.mjs) checks results before timing. It reports the median time per operation across 15 blocks after four warm-up blocks, reversing case order between blocks. Each case prints its batch size. The numbers below come from one run on an Intel Core i7-8700K with Node.js 22.0.0 on Windows x64. They include JavaScript overhead and garbage collection. Browser layout, rasterization, GPU uploads and frame time are outside the measurement.

## Changing the viewport

With 160,003 samples, switching between 900 and 450 columns took **184.529 µs** per change using the existing extrema index and **551.696 µs** scanning the source. The alternating widths force different bucket strides of 256 and 512 samples, so every call generates a new path.

Both implementations return the earliest minimum and latest maximum in each bucket in chronological order, retain both endpoints and include the partial final bucket. The checks compare indices, normalized coordinates, automatic bounds and both SVG paths exactly. The data contains adjacent positive and negative spikes. Separate fixtures exercise ties and flat signals.

The index takes time and space to build. The dense case uses about 5.22 MiB for its copied values and two index arrays alone. For a single reduced view, the direct scan was cheaper here. Reusing the index across many changes is what paid off.

## Reads and edits

Times in microseconds per operation. Construction includes disposal but excludes the first geometry request. The two cases that regenerate paths alternate the last sample between its initial value and a new peak, both using a 900-column viewport. A rebuild creates and disposes a fresh chart for every edit.

| Operation | 14 samples | 160,003 samples |
| --- | ---: | ---: |
| Construct and dispose | 3.863 | 5,488.125 |
| Request unchanged geometry | 0.018 | 0.109 |
| Read the same sample | 0.007 | 0.009 |
| Move the cursor by 127 samples, wrapping at the end | 0.112 | 0.131 |
| Update one sample without generating paths | 0.039 | 0.129 |
| Update one sample and regenerate paths | 6.800 | 253.812 |
| Rebuild and generate paths | 11.073 | 5,791.700 |

A cache hit returns the same geometry object. Cursor reads reuse the same result object. The shortest times are sensitive to loop overhead, JIT optimization and timer precision.

## Updating a 3D surface

On a 96 × 64 height field, alternating between two snapshots that differ at one central sample took **37.746 µs** per in-place refresh and **489.650 µs** per rebuild including disposal. Each refresh still validates the entire input. The benchmark compares positions, colors, normals, UVs, triangle and grid indices and the bounding sphere against a new mesh for both snapshots. Larger changed regions can require more work.
