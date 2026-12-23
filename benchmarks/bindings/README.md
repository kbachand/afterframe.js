# Program input binding benchmark

This Node benchmark compares the renderer’s previous dynamic uniform lookup loop with `linkProgramInputs`. A linked variant records which inputs come from the pass, draw, material, custom uniform table or sampler list. Both implementations still receive current values on each draw.

## Recorded result

The [raw results](result.json) were collected with Node 24.22.3 on Windows x64 and an Intel Core i7-8700K. The table reports median microseconds per simulated frame. Lower values mean less CPU time spent on this work.

| Draws per frame | Dynamic lookup | Linked inputs | CPU time saved |
| ---: | ---: | ---: | ---: |
| 24 | 10.108 µs | 6.146 µs | 39.2% |
| 512 | 208.304 µs | 117.331 µs | 43.7% |

This amounts to about 0.004 ms and 0.091 ms per simulated frame, respectively. The impact on a real application depends on its input layout, draw count and other costs.

## Reproduce

Run these commands from the framework checkout with Node 22 or newer. The first command checks the emitted data without measuring time. The second command repeats those checks, warms both implementations and writes all recorded samples to JSON. There are no package dependencies.

```sh
node benchmarks/bindings/bench.mjs
node benchmarks/bindings/bench.mjs --measure > binding-results.json
```

Use `--source` with a path to an alternate `fiber.js` module when comparing a local change. Keep Node version, machine and power settings constant. Avoid concurrent CPU-heavy work.

## What is checked

One simulated frame draws each object once in a depth pass and again in a color pass. The two passes use three programs with 6, 13 and 24 active inputs, and twelve material variants per pass. The 12-object case exercises each material once per pass. The 256-object case frequently switches back to a previously used variant.

The synthetic inputs include model, view and projection matrices, shared directional lighting, fog, material scalars, textures and changing custom scalar cells. Each pass receives a fresh token. Some custom cells are replaced between draws. The benchmark models stable input ownership over a linked variant’s lifetime.

Before timing, both implementations record all writes over three frames. The check compares the program, input index, name, copied value and texture unit of each write. It sorts only the independent writes within a single draw. Draw sequence and write multiplicity must match. The two cases together compare 1,608 draws and 12,960 writes.

## Reading the timings

Each case discards four paired warm-up rounds and records twelve paired rounds, alternating which implementation goes first. Each round contains 800 frames for 12 objects or 60 frames for 256 objects. The timer covers pass setup, updates to shared and per-draw fields, lookup or linked dispatch, and inexpensive counting writers. Linking and scene construction happen before the timer starts. Write counts and checksums are compared outside the timer.

Each sample is elapsed microseconds per simulated two-pass frame, averaged over one round. The report gives the median of those twelve averages and includes the individual samples. `dynamicOverLinked` divides the old median by the linked median. A value above one means the linked version took less CPU time in this workload.

The writers exercise dispatch without WebGL calls, GPU work, driver synchronization or shader execution. These measurements cannot predict a whole scene’s frame rate. Timing does not determine test success.
