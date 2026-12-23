import test from "node:test";
import assert from "node:assert/strict";
import {loadTimeline, TimelineError} from "../src/animation.mjs";

function program() {
  return {
    version: 2, scene: "lantern", duration_ms: 1000, tracks: {
      opens: [{at: 0, value: 0, ease: "smooth"}, {at: 1000, value: 1, ease: "linear"}],
      turns: [{at: 0, value: -2, ease: "linear"}, {at: 500, value: 0, ease: "hold"}, {at: 1000, value: 2, ease: "linear"}]
    }
  };
}

test("samples smooth, linear, and held values with deterministic seeking", () => {
  const timeline = loadTimeline(program());
  assert.equal(timeline.scene, "lantern");
  assert.equal(timeline.durationMs, 1000);
  assert.deepEqual(timeline.trackNames, ["opens", "turns"]);

  const initial = timeline.sample(-20);
  assert.deepEqual(initial, {opens: 0, turns: -2});
  assert.deepEqual(timeline.sample(250), {opens: 0.15625, turns: -1});
  assert.deepEqual(timeline.sample(500), {opens: 0.5, turns: 0});
  assert.deepEqual(timeline.sample(750), {opens: 0.84375, turns: 0});
  assert.deepEqual(timeline.sample(1250), {opens: 1, turns: 2});
  assert.deepEqual(timeline.sample(250), {opens: 0.15625, turns: -1});
  assert.deepEqual(initial, {opens: 0, turns: -2});
});

test("writes into a reusable record and snapshots authored tracks at load", () => {
  const source = program();
  const timeline = loadTimeline(source);
  const frame = Object.assign(Object.create(null), {viewportWidth: 680});
  source.tracks.opens[1].value = 600;
  delete source.tracks.turns;

  assert.equal(timeline.sample(1000, frame), frame);
  assert.equal(frame.opens, 1);
  assert.equal(frame.turns, 2);
  assert.equal(frame.viewportWidth, 680);
  assert.equal(timeline.sample(0, frame), frame);
  assert.equal(frame.opens, 0);
  assert.equal(frame.turns, -2);
});

test("validates and snapshots an optional versioned surface profile", () => {
  const source = {...program(), surface: {name: "brushed-metal", version: 1}};
  const timeline = loadTimeline(source);
  source.surface.name = "another-profile";
  assert.deepEqual(timeline.surface, {name: "brushed-metal", version: 1});
  assert(Object.isFrozen(timeline.surface));
  assert.equal(loadTimeline(program()).surface, null);
  for (const surface of [undefined, null, {name: "bad/name", version: 1}, {name: "tissue", version: 0}, {name: "tissue", version: 1, url: "/shader"}]) {
    assert.throws(() => loadTimeline({...program(), surface}), TimelineError);
  }
});

test("loads only bounded frame budgets without changing authored tracks", () => {
  const baseline = loadTimeline(program());
  assert.equal(baseline.budget, null);
  const source = {...program(), surface: {name: "tissue", version: 2}, budget: {frame_ms: 24, min_scale: 0.8}};
  const timeline = loadTimeline(source);
  source.budget.frame_ms = 88;
  assert.deepEqual(timeline.budget, {frame_ms: 24, min_scale: 0.8});
  assert(Object.isFrozen(timeline.budget));
  assert.deepEqual(timeline.sample(250), baseline.sample(250));
  for (const budget of [
    null, undefined, [], Object.create(timeline.budget), {frame_ms: 24}, {min_scale: 0.8},
    {...timeline.budget, extra: 0}, ...[7, 101, 20.2, "24", Infinity].map(frame_ms => ({frame_ms, min_scale: 0.8})),
    ...[NaN, "0.8", 0.499, 1.001, Infinity, null].map(min_scale => ({frame_ms: 24, min_scale}))
  ]) {
    assert.throws(() => loadTimeline({...program(), budget}), TimelineError);
  }
});

test("changes held values at exact key boundaries and clamps fractional seek times", () => {
  const source = program();
  source.tracks.turns[0].ease = "hold";
  const timeline = loadTimeline(source);

  assert.equal(timeline.sample(499.99).turns, -2);
  assert.equal(timeline.sample(500).turns, 0);
  assert.equal(timeline.sample(999.99).turns, 0);
  assert.equal(timeline.sample(1000).turns, 2);
});

test("rejects invalid versions, record shapes, keys, and endpoints", () => {
  const exercise = [
    value => { value.version = 1; },
    value => { value.duration_ms = 0; },
    value => { value.duration_ms = 3_600_001; },
    value => { value.tracks = {}; },
    value => { value.tracks = []; },
    value => { value.tracks.opens[0].value = Infinity; },
    value => { value.tracks.opens[1].value = -1_000_001; },
    value => { value.tracks.opens[1].at = 995; },
    value => { value.tracks.opens[0].at = 0.125; },
    value => { value.tracks.opens[1].ease = "constructor"; },
    value => { value.tracks.turns[2].at = 500; },
    value => { value.tracks.turns[1].extra = "unused"; },
    value => { value.tracks.turns.push(null); },
    value => { Object.defineProperty(value.tracks, "__proto__", {value: value.tracks.opens, enumerable: true}); }
  ];

  assert.throws(() => loadTimeline(null), TimelineError);
  assert.throws(() => loadTimeline(JSON.stringify(program())), TimelineError);
  for (const invalidate of exercise) {
    const source = program();
    invalidate(source);
    assert.throws(() => loadTimeline(source), TimelineError);
  }
});

test("fibers are frozen, independent declarations and do not change sampling", () => {
  const baseline = loadTimeline(program());
  assert.deepEqual(baseline.fibers, []);
  assert(Object.isFrozen(baseline.fibers));
  const declarations = [{track: "opens", slot: "uWidth"}, {track: "opens", slot: "_gain2"}];
  const source = {...program(), fibers: structuredClone(declarations), budget: {frame_ms: 20, min_scale: 0.7}};
  const timeline = loadTimeline(source);
  source.fibers[0].slot = "elsewhere";
  source.fibers.pop();
  assert.deepEqual(timeline.fibers, declarations);
  assert(Object.isFrozen(timeline.fibers));
  assert(timeline.fibers.every(Object.isFrozen));
  assert.deepEqual(timeline.sample(250), baseline.sample(250));
  assert.throws(() => { timeline.fibers[0].track = "turns"; }, TypeError);
});

test("validates fiber counts, exact records, track references and safe slot names", () => {
  const max = Array.from({length: 64}, (_, i) => ({track: "turns", slot: "u" + i}));
  max[0].slot = "x".repeat(64);
  assert.deepEqual(loadTimeline({...program(), fibers: max}).fibers, max);
  const valid = {track: "opens", slot: "uWidth"};
  for (const fibers of [
    null, undefined, {}, [], new Array(1), [...max, valid], [null], [[valid]], [Object.create(valid)],
    [valid, {track: "turns", slot: valid.slot}], [{track: "missing", slot: "value"}],
    [{track: "toString", slot: "value"}], [{track: 1, slot: "value"}], [{track: "opens"}],
    [{...valid, path: "material.opacity"}]
  ]) assert.throws(() => loadTimeline({...program(), fibers}), TimelineError);

  for (const slot of [1, null, [], "", "1value", "u-value", "u.value", "u[0]", "u()", "u\n", "gl_Position",
    "gl_", "u__value", "__proto__", "constructor", "prototype", "x".repeat(65)]) {
    assert.throws(() => loadTimeline({...program(), fibers: [{...valid, slot}]}), TimelineError);
  }
});

test("rejects invalid sample inputs", () => {
  const timeline = loadTimeline(program());
  for (const time of [NaN, Infinity, -Infinity, "250", null]) {
    assert.throws(() => timeline.sample(time), TypeError);
  }
  for (const out of [[], null, new Date(), "out"]) {
    assert.throws(() => timeline.sample(0, out), TypeError);
  }
});

test("readers at the same time share values without sharing mutable outputs", () => {
  const timeline = loadTimeline(program());
  const expected = timeline.sample(250);
  const other = timeline.sample(250);
  other.opens = 42;
  assert.deepEqual(timeline.sample(250), expected);
  let nested, first;
  const target = {set opens(value) { first = value; nested = timeline.sample(800); }};
  timeline.sample(250, target);
  assert.equal(first, expected.opens);
  assert.equal(target.turns, expected.turns);
  assert.deepEqual(nested, loadTimeline(program()).sample(800));
  assert.deepEqual(timeline.sample(250), expected);
  assert.throws(() => timeline.sample(NaN), TypeError);
});
