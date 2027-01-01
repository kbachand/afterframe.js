# Afterframe scene language and program formats

An Afterframe `.scene` file declares one program. The version in its header selects the grammar. Version 1 controls whether an application-defined render pass can be skipped. Version 2 defines time-based scalar tracks. Keep the two forms in separate files and load both when a scene uses both.

## Compile a scene

The [JavaScript compiler](src/compiler.mjs) runs in a browser or a JavaScript build script. Pass trusted source text and an optional filename. Both functions return a frozen, JSON-compatible object. Use the package import `afterframe.js/compiler` or a relative URL as shown here.

```js
import { compileTimeline, compilePolicy } from "./src/compiler.mjs";
import { loadTimeline } from "./src/animation.mjs";
import { loadProgram } from "./src/runtime.mjs";

const opening = compileTimeline(`scene opening version 2
duration 1000
key opacity 0 0 smooth
key opacity 1000 1 linear`, { filename: "opening.scene" });
loadTimeline(opening).sample(500).opacity; // 0.5

const contracts = { preview: { frame: "frame_activity" } };
const rules = compilePolicy(`scene preview version 1
skip frame when frame_activity is zero`, { contracts, filename: "preview.scene" });
const policy = loadProgram(JSON.stringify(rules), { scene: "preview", passes: contracts.preview });
policy.shouldSkip("frame", 0); // true
```

To generate JSON files ahead of time, choose one of the following command lines from the repository root. The Node.js commands use the same compiler as the browser.

```sh
node bin/afterframe.mjs timeline opening.scene > opening.json
node bin/afterframe.mjs policy contracts.json preview.scene > preview.json
```

With a local package installation, use `afterframe timeline` and `afterframe policy` in npm scripts. Ruby projects can use the standalone Ruby commands instead.

```sh
ruby bin/compile-timeline opening.scene > opening.json
ruby bin/compile contracts.json preview.scene > preview.json
```

The Ruby APIs are [`Afterframe.compile(source, filename: path)`](lib/afterframe.rb) and [`RenderPolicy.compile(source, contracts: registry, filename: path)`](lib/render_policy.rb). JavaScript and Ruby produce the same program format. Numeric spellings can differ after serialization.

Invalid statements raise a `CompileError` with a filename and line number. Keep scene source and compiled format versions separate from application asset versions. The [getting started guide](GETTING_STARTED.md) shows browser and Rails wiring.

## Version 1 render policies

The compiler takes a UTF-8 scene file and a trusted registry. The registry is an object whose keys are scene names. Each scene value maps pass names to their application-defined numeric input names. An adapter supplies the registry entry for the scene it is about to render.

```text
scene preview version 1
skip frame when frame_activity is zero
```

Line breaks delimit statements. A `#` starts a comment through the end of its line. The header occurs once before all rules. Scene, pass, and input identifiers match `[A-Za-z_][A-Za-z0-9_-]*`. Each program declares one or more unique passes.

The compiler emits a JSON object with exactly three fields.

| Field | Type | Meaning |
| --- | --- | --- |
| `version` | JSON number | Format and language version, currently `1` |
| `scene` | string | The registered scene identifier |
| `passes` | object | Pass names mapped to exact `{ "input": "name", "op": "zero" }` rules |

Pass entries are sorted at compilation so identical rules emit identical JSON with the same serializer. An evaluator rejects an unsupported version, mismatched scene, empty pass table, unknown pass, unknown operator, and any rule whose input differs from the adapter contract. On rejection the adapter resumes its default rendering behavior.

The `zero` operator skips a named pass only when the adapter provides numeric zero for its registered input. The JavaScript evaluator accepts `0` and `-0`. An absent signal, a string, a Boolean, or a nonzero number leaves the pass enabled. The caller controls when it supplies a fresh signal and owns frame requests, draws, resize and context recovery.

## Version 2 timelines

A timeline uses the same scene header, with `version 2`, then a `duration <milliseconds>` line, an optional surface declaration, an optional frame budget, optional fiber declarations, and one or more `key <track> <milliseconds> <value> <easing>` lines. Each track starts at zero and ends at the duration. Key times increase strictly within that track. Timelines accept up to 64 tracks, 1,024 keys per track, and a total duration of 3,600,000 ms. Source is limited to 1 MiB. Scalar values are finite and bounded by an absolute value of 1,000,000.

```text
scene preview version 2
duration 1000
surface brushed-metal version 1
budget frame 24 min-scale 0.8
fiber radius -> uRadius
key radius 0 0 smooth
key radius 1000 1 linear
```

As in version 1, blank lines and `#` comments are permitted. Identifiers are case-sensitive and have a maximum of 64 ASCII characters. The first character is a letter or underscore. Remaining characters can also include digits and hyphens. Track names reserve `__proto__`, `constructor`, and `prototype`. Milliseconds are non-negative decimal integers with no leading zeroes except `0`. Scalar tokens can contain up to 32 ASCII characters, including an optional sign, decimal point and scientific-notation exponent. Tracks can interleave in source. The compiler sorts the emitted tracks by name.

`surface <identifier> version <number>` declares an app-owned rendering profile. Its version is an integer from 1 to 65,535. The compiler emits it as an optional `surface` object with `name` and `version`. When supplied, `loadTimeline()` returns a frozen copy in `timeline.surface`. Existing timelines omit the declaration and return `null` there. Applications match the profile and version against their supported materials before applying a policy. The declaration contains an identifier and version only.

`budget frame <milliseconds> min-scale <fraction>` declares a target interval of 8 to 100 whole milliseconds and a minimum resolution scale of 0.5 to 1 inclusive. The fraction uses the scalar syntax. Specify this line once at most, after the surface if present and before all keys. The compiler omits `budget` when absent. The loader returns a frozen copy in `timeline.budget` or `null`. An application can feed measured intervals to the [frame budget controller](FRAME_BUDGET.md) and apply its scale during motion. The declaration has no effect on track values or timing.

### Fiber declarations

A fiber connects one to four sampled tracks to one input that the application explicitly exposes. For example, `fiber radius -> uRadius` routes a scalar to the `uRadius` slot. The declaration `fiber x y z -> direction` assembles a three-component vector in the stated order. Tracks can appear more than once, even within a vector such as `fiber luminance luminance luminance -> gray`. Each slot has one writer. Playback and frame requests remain under application control.

Put all `fiber <track> [<track> ...] -> <slot>` lines after the optional surface and budget and before the first key. Every referenced track must have keys in the same scene. Slot names match `[A-Za-z_][A-Za-z0-9_]{0,63}`. The `gl_` prefix, any double underscore, and the names `constructor`, `prototype`, and `__proto__` are reserved. Slots are literal names. The binding layer never evaluates an expression or follows an object path.

The compiler emits `fibers` in declaration order as an array of 1 to 64 records. A scalar keeps the exact shape `{"track":"radius","slot":"uRadius"}`. A vector uses `{"tracks":["x","y","z"],"slot":"direction"}` with two, three or four references. Each vector counts as one binding. Mixed `track` and `tracks` fields, extra fields and empty arrays are invalid. The compiler omits `fibers` when the scene has no bindings. The loader freezes the copied records and component lists and returns a frozen empty array when absent. Sampling still returns values by track name. See [material bindings](FIBERS.md#animate-an-rgb-color) for the matching typed cells.

### Keys and compiled example

`linear` interpolates to the next value at a constant rate. `smooth` uses cubic smoothstep. `hold` uses the current value until the next key. At the next key's exact time, sampling returns the new value. Sampling takes finite times, accepts fractional milliseconds, and clamps outside the authored interval.

```json
{
  "version": 2,
  "scene": "preview",
  "duration_ms": 1000,
  "surface": { "name": "brushed-metal", "version": 1 },
  "budget": { "frame_ms": 24, "min_scale": 0.8 },
  "fibers": [{ "track": "radius", "slot": "uRadius" }],
  "tracks": {
    "radius": [
      { "at": 0, "value": 0, "ease": "smooth" },
      { "at": 1000, "value": 1, "ease": "linear" }
    ]
  }
}
```

Load the parsed JSON with `loadTimeline(program)`. It validates the exact fields and track bounds, saves a copy of its inputs, and throws `TimelineError` when the program is invalid. The returned timeline exposes `scene`, `durationMs`, `surface`, `budget`, `fibers`, `trackNames`, and `sample(timeMs, out)`. The optional output argument is a plain or null-prototype object the caller can reuse.

Track values are data. Application code binds them to GPU uniforms, lights, or other scene state. The caller owns coordinate conventions, animation playback, and GPU resources.
