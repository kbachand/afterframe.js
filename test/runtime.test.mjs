import test from "node:test";
import assert from "node:assert/strict";
import {loadProgram} from "../src/runtime.mjs";

const contract = {scene: "gallery", passes: {glow: "intensity", reflection: "reflectivity", labels: "visible_count"}};
const valid = {
  version: 1,
  scene: "gallery",
  passes: {glow: {input: "intensity", op: "zero"}, reflection: {input: "reflectivity", op: "zero"}}
};

test("only declared rules skip numeric zero work", () => {
  const policy = loadProgram(JSON.stringify(valid), contract);
  assert.equal(policy.shouldSkip("glow", 0), true);
  assert.equal(policy.shouldSkip("reflection", -0), true);
  assert.equal(policy.shouldSkip("labels", 0), false);
  assert.equal(policy.shouldSkip("unknown", 0), false);
  for (const value of [null, undefined, false, "0", 0n, [], 1e-14, -0.5, NaN, Infinity]) {
    assert.equal(policy.shouldSkip("glow", value), false);
  }
});

test("contracts from distinct applications do not share pass definitions", () => {
  const mapContract = {scene: "map", passes: {glow: "selected_markers", labels: "visible_labels"}};
  const mapProgram = {version: 1, scene: "map", passes: {glow: {input: "selected_markers", op: "zero"}}};
  const policy = loadProgram(JSON.stringify(mapProgram), mapContract);
  assert.equal(policy.shouldSkip("glow", 0), true);
  assert.equal(policy.shouldSkip("labels", 0), false);
  assert.equal(loadProgram(JSON.stringify(valid), mapContract), null);
  assert.equal(loadProgram(JSON.stringify(mapProgram), contract), null);
});

test("invalid JSON and malformed or unsupported v1 schemas leave work enabled", () => {
  for (const serialized of [undefined, null, valid, "{", "null", "0", "[]", "{}", '"literal"']) {
    assert.equal(loadProgram(serialized, contract), null);
  }
  for (const program of [
    {...valid, version: 2}, {...valid, version: "1"}, {...valid, extra: true}, {...valid, scene: "map"},
    {...valid, passes: {}}, {...valid, passes: []}, {...valid, passes: "glow"},
    {...valid, passes: {glow: {input: "unknown", op: "zero"}}},
    {...valid, passes: {glow: {input: "intensity", op: "always"}}},
    {...valid, passes: {glow: {input: "intensity", op: "zero", override: true}}},
    {...valid, passes: {glow: null}}, {...valid, passes: {glow: ["intensity", "zero"]}},
    {...valid, passes: {...valid.passes, unknown: {input: "intensity", op: "zero"}}}
  ]) {
    assert.equal(loadProgram(JSON.stringify(program), contract), null, JSON.stringify(program));
  }
  for (const invalidContract of [undefined, null, [], {}, {scene: "gallery", passes: null}, {scene: "gallery", passes: []}]) {
    assert.equal(loadProgram(JSON.stringify(valid), invalidContract), null);
  }
});

test("only own pass names are approved and a loaded rule is independent of later edits", () => {
  const serialized = '{"version":1,"scene":"example","passes":{"__proto__":{"input":"activity","op":"zero"}}}';
  const inherited = Object.create({["__proto__"]: "activity"});
  assert.equal(loadProgram(serialized, {scene: "example", passes: inherited}), null);

  const own = { ["__proto__"]: "activity" };
  const policy = loadProgram(serialized, {scene: "example", passes: own});
  own["__proto__"] = "other_activity";
  assert.equal(policy.shouldSkip("__proto__", 0), true);
  assert.equal(loadProgram(serialized, {scene: "example", passes: own}), null);
});
