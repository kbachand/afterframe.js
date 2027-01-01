import test from "node:test";
import assert from "node:assert/strict";
import {CompileError, compilePolicy, compileTimeline} from "../src/compiler.mjs";
import {loadTimeline} from "../src/animation.mjs";
import {loadProgram} from "../src/runtime.mjs";

const header = "scene lantern version 2\nduration 1000\n";
const keys = "key glow 0 0 smooth\nkey glow 1000 1 linear\n";
const contracts = {gallery: {glow: "intensity", "soft-focus": "blur_radius"}};
const policyHeader = "scene gallery version 1\n";
const rule = "skip glow when intensity is zero\n";

function expectError(compile, source, line, reason) {
  const filename = "example.scene";
  assert.throws(() => compile(source, {filename, contracts}), error => {
    assert(error instanceof CompileError);
    assert.equal(error.filename, filename);
    assert.equal(error.line, line);
    assert(error.message.startsWith(`${filename}:${line}: ${reason}`), error.message);
    return true;
  });
}

function assertFrozen(value) {
  if (typeof value !== "object") return;
  assert(Object.isFrozen(value));
  for (const child of Object.values(value)) assertFrozen(child);
}

test("compiles interleaved tracks, surface, budget and ordered fibers for playback", () => {
  const source = [
    "# Lumière", "\tscene lantern version 2", "duration 1000", "",
    "surface brushed-metal version 2", "budget frame 24 min-scale .8",
    "fiber key-angle -> offset", "fiber glow key-angle glow -> diffuse",
    "key key-angle 0 -2e-1 hold", "key glow 0 0 smooth # fade in",
    "key key-angle 1000 +.4 linear", "key glow 1000 1 linear"
  ].join("\r\n");
  const program = compileTimeline(source);
  assertFrozen(program);
  assert.deepEqual(Object.keys(program.tracks), ["glow", "key-angle"]);
  assert.deepEqual(program.surface, {name: "brushed-metal", version: 2});
  assert.deepEqual(program.budget, {frame_ms: 24, min_scale: 0.8});
  assert.deepEqual(program.fibers, [
    {track: "key-angle", slot: "offset"}, {tracks: ["glow", "key-angle", "glow"], slot: "diffuse"}
  ]);
  const timeline = loadTimeline(JSON.parse(JSON.stringify(program)));
  assert.deepEqual(timeline.sample(250), {glow: 0.15625, "key-angle": -0.2});
  assert.deepEqual(timeline.sample(1000), {glow: 1, "key-angle": 0.4});
  assert.deepEqual(Object.keys(compileTimeline(header + keys)).sort(), ["duration_ms", "scene", "tracks", "version"]);
});

test("reports source locations for missing, malformed and misplaced statements", () => {
  for (const [source, line, reason] of [
    [null, 1, "expected source text"],
    ["# Empty", 1, "expected 'scene"],
    [header + "# \ud800\n" + keys, 3, "invalid source encoding"],
    ["\nscene lantern version 1", 2, "unsupported language version"],
    ["scene lantern version 2\nduration 01", 2, "expected 'duration"],
    ["scene lantern version 2\nduration 3600001", 2, "duration must be between"],
    [header, 2, "expected at least one animation track"],
    [header + "surface glass version 0\n" + keys, 3, "surface version"],
    [header + "budget frame 024 min-scale .8\n" + keys, 3, "expected 'budget"],
    [header + "budget frame 7 min-scale .8\n" + keys, 3, "frame budget"],
    [header + "budget frame 24 min-scale .49\n" + keys, 3, "minimum scale"],
    [header + "budget frame 24 min-scale .8\nsurface glass version 1\n" + keys, 4, "expected 'key"],
    [header + keys + "fiber glow -> strength", 5, "expected 'key"]
  ]) expectError(compileTimeline, source, line, reason);
});

test("rejects out-of-range, malformed and unordered keys at the offending line", () => {
  for (const name of ["__proto__", "constructor", "prototype", "x".repeat(65)]) {
    expectError(compileTimeline, header + `key ${name} 0 1 hold`, 3, "invalid track name");
  }
  for (const value of ["1e999", "NaN", "0xff", "-1000001", "1.", "0".repeat(33)]) {
    expectError(compileTimeline, header + `key glow 0 ${value} hold`, 3, "key value");
  }
  expectError(compileTimeline, header + "key glow 0 1 constructor", 3, "unknown easing");
  expectError(compileTimeline, header + "key glow -1 1 hold", 3, "key time");
  expectError(compileTimeline, header + "key glow 1 1 hold", 3, 'track "glow" must start');
  expectError(compileTimeline, header + keys + "key glow 1000 0 hold", 5, "times for track");
  expectError(compileTimeline, header + "key x 0 1 hold\n" + keys, 3, 'track "x" must end');
});

test("validates every fiber component and slot at its declaration", () => {
  for (const [declaration, reason] of [
    ["fiber glow => x", "expected 'fiber"],
    ["fiber glow glow glow glow glow -> tint", "expected 'fiber"],
    ["fiber glow missing glow -> tint", "unknown fiber track"],
    ["fiber glow glow -> gain", "duplicate fiber slot"],
    ...["gl_color", "x__y", "a.b", "constructor", "prototype", "x".repeat(65)]
      .map(slot => [`fiber glow -> ${slot}`, "invalid fiber slot"])
  ]) {
    expectError(compileTimeline, header + "fiber glow -> gain\n" + declaration + "\n" + keys, 4, reason);
  }
});

test("enforces UTF-8 byte, track, fiber and key limits", () => {
  const prefix = header + keys + "#";
  const full = prefix + "é" + " ".repeat(1_048_576 - prefix.length - 2);
  assert.deepEqual(compileTimeline(full), compileTimeline(header + keys));
  expectError(compileTimeline, full + " ", 1, "source exceeds");
  const fibers = Array.from({length: 64}, (_, i) => `fiber glow glow -> slot${i}\n`).join("");
  assert.equal(compileTimeline(header + fibers + keys).fibers.length, 64);
  expectError(compileTimeline, header + fibers + "fiber glow -> extra\n" + keys, 67, "scene exceeds 64 fibers");
  const tracks = Array.from({length: 65}, (_, i) => `key t${i} 0 0 hold\n`).join("");
  expectError(compileTimeline, header + tracks, 67, "scene exceeds 64 tracks");
  const manyKeys = Array.from({length: 1025}, (_, i) => `key glow ${i} 0 hold\n`).join("");
  expectError(compileTimeline, "scene lantern version 2\nduration 2000\n" + manyKeys, 1027, 'track "glow" exceeds');
});

test("compiles deterministic, immutable policies that match the application contract", () => {
  const focus = "skip soft-focus when blur_radius is zero\n";
  const program = compilePolicy(policyHeader + focus + rule, {contracts});
  assertFrozen(program);
  assert.deepEqual(Object.keys(program.passes), ["glow", "soft-focus"]);
  const json = JSON.stringify(program);
  assert.equal(json, JSON.stringify(compilePolicy(policyHeader + rule + focus, {contracts})));
  const policy = loadProgram(json, {scene: "gallery", passes: contracts.gallery});
  assert.equal(policy.shouldSkip("soft-focus", 0), true);
  assert.equal(policy.shouldSkip("glow", "0"), false);
  const own = {gallery: {["__proto__"]: "active"}};
  const special = compilePolicy(policyHeader + "skip __proto__ when active is zero", {contracts: own});
  assert(Object.hasOwn(special.passes, "__proto__"));
});

test("rejects invalid registries, inherited names and rules outside the declared contract", () => {
  const hidden = Object.defineProperty({}, "bad.pass", {value: "intensity"});
  for (const invalid of [null, [], {"bad scene": {}}, {gallery: []}, {gallery: {glow: 42}}, {gallery: hidden}]) {
    assert.throws(() => compilePolicy(policyHeader + rule, {contracts: invalid}), TypeError);
  }
  expectError(compilePolicy, "# Comment\n" + policyHeader, 2, "expected at least one skip rule");
  expectError(compilePolicy, "scene gallery version 2", 1, "unsupported language version");
  expectError(compilePolicy, "scene constructor version 1", 1, "unknown scene");
  expectError(compilePolicy, policyHeader + "skip toString when x is zero", 2, "unknown pass");
  expectError(compilePolicy, policyHeader + "skip glow when blur_radius is zero", 2, 'pass "glow" expects');
  expectError(compilePolicy, policyHeader + "skip glow when intensity is false", 2, "expected 'skip");
  expectError(compilePolicy, policyHeader + rule + rule, 3, "duplicate rule");
});
