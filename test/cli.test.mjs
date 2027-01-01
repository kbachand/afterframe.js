import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Scene} from "afterframe.js";
import {compileTimeline} from "afterframe.js/compiler";
import {loadTimeline} from "afterframe.js/animation";
import {loadProgram} from "afterframe.js/runtime";

const root = new URL("../", import.meta.url);
const header = "scene preview version 1\n";
const rule = "skip glow when intensity is zero\n";
const contracts = {preview: {glow: "intensity"}};
const timeline = [
  "scene preview version 2", "duration 100", "surface alloy version 1", "budget frame 18 min-scale .7",
  "fiber z -> depth", "fiber x z x -> tint", "key z 0 -2e-1 hold", "key x 0 0 smooth",
  "key z 100 .8 linear", "key x 100 1 linear"
].join("\r\n");

function files(t) {
  const dir = mkdtempSync(join(tmpdir(), "afterframe test "));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const registry = join(dir, "contracts.json");
  const source = join(dir, "preview.scene");
  writeFileSync(registry, JSON.stringify(contracts));
  writeFileSync(source, header + rule);
  return {registry, source};
}

function run(...args) {
  return spawnSync(process.execPath, ["bin/afterframe.mjs", ...args], {cwd: root, encoding: "utf8"});
}

function program(result) {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

test("package imports and the CLI work without a build or a browser", t => {
  const {registry, source} = files(t);
  const policy = program(run("policy", registry, source));
  assert(loadProgram(JSON.stringify(policy), {scene: "preview", passes: contracts.preview}).shouldSkip("glow", 0));
  writeFileSync(source, timeline);
  const compiled = program(run("timeline", source));
  assert.deepEqual(compiled, compileTimeline(timeline));
  const scene = new Scene();
  scene.position.x = loadTimeline(compiled).sample(50).x;
  assert.equal(scene.position.x, .5);
});

test("CLI errors leave stdout empty and identify the file or invalid command", t => {
  const {registry, source} = files(t);
  function fails(args, reason, status = 1) {
    const result = run(...args);
    assert.equal(result.status, status);
    assert.equal(result.stdout, "");
    assert(result.stderr.includes(reason), result.stderr);
  }
  fails([], "Usage:", 2);
  fails(["timeline", source], source + ":1: unsupported language version");
  writeFileSync(source, header + rule + rule);
  fails(["policy", registry, source], source + ":3: duplicate rule");
  writeFileSync(registry, "{");
  fails(["policy", registry, source], registry + ": invalid JSON");
  writeFileSync(registry, "[]");
  fails(["policy", registry, source], registry + ": contracts must map");
  writeFileSync(source, Buffer.from([0xff]));
  fails(["timeline", source], source + ": invalid UTF-8");
});

// Only the optional interoperability job runs a second toolchain.
if (process.env.AFTERFRAME_COMPARE_RUBY === "1") test("Ruby and JavaScript emit equivalent programs", t => {
  const {registry, source} = files(t);
  function compare(command, ...args) {
    const script = command === "timeline" ? "bin/compile-timeline" : "bin/compile";
    const ruby = spawnSync("ruby", [script, ...args], {cwd: root, encoding: "utf8"});
    assert.deepEqual(program(run(command, ...args)), program(ruby));
  }
  compare("policy", registry, source);
  writeFileSync(source, timeline);
  compare("timeline", source);
  compare("timeline", "examples/penumbra/orbit.scene");
  compare("timeline", "examples/budget/signal.scene");
});
