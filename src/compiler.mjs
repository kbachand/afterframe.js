import {
  easingMode, isName, isRecord, isSlotName, isTrackName,
  maxAbsValue, maxDurationMs, maxFibers, maxKeys, maxTracks
} from "./timeline-format.mjs";

const maxSourceBytes = 1_048_576;
const integer = /^(?:0|[1-9][0-9]{0,6})$/;
const decimal = /^[+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
const policyName = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const quote = JSON.stringify;

export class CompileError extends Error {
  constructor(filename, line, message) {
    super(filename + ":" + line + ": " + message);
    this.name = "CompileError";
    this.filename = filename;
    this.line = line;
  }
}

function* statements(source, fail) {
  let line = 0;
  for (const text of source.split("\n")) {
    line++;
    if (/[\uD800-\uDFFF]/u.test(text)) fail(line, "invalid source encoding");
    // Match the ASCII whitespace and line comments accepted by the Ruby compilers.
    const words = text.split("#", 1)[0].match(/[^\t\v\f\r ]+/g);
    if (words) yield {words, line};
  }
}

function readScene(source, filename, version) {
  function fail(line, message) {
    throw new CompileError(filename, line, message);
  }

  if (typeof source !== "string") fail(1, "expected source text");
  if (version === 2 && (source.length > maxSourceBytes || new TextEncoder().encode(source).length > maxSourceBytes)) {
    fail(1, "source exceeds " + maxSourceBytes + " bytes");
  }

  const rows = statements(source, fail);
  const {words = [], line = 1} = rows.next().value ?? {};
  const [keyword, scene, label, number] = words;
  if (words.length !== 4 || keyword !== "scene" || label !== "version" || (version === 2 && !isName(scene))) {
    fail(line, version === 2 ? "expected 'scene <name> version 2'" : "expected 'scene <name> version <number>'");
  }
  if (number !== String(version)) fail(line, "unsupported language version " + quote(number));
  return {scene, line, rows, fail};
}

// A pass can have a name such as "__proto__". Keep it an own data property.
function sortedRecord(entries) {
  return Object.freeze(Object.fromEntries([...entries.keys()].sort().map(name => [name, entries.get(name)])));
}

function validRegistry(contracts) {
  if (!isRecord(contracts)) return false;
  for (const scene of Object.getOwnPropertyNames(contracts)) {
    const passes = contracts[scene];
    if (!policyName.test(scene) || !isRecord(passes)) return false;
    for (const pass of Object.getOwnPropertyNames(passes)) {
      const input = passes[pass];
      if (!policyName.test(pass) || typeof input !== "string" || !policyName.test(input)) return false;
    }
  }
  return true;
}

/** Compile a version 1 skip policy against a trusted scene-to-pass registry. */
export function compilePolicy(source, {contracts, filename = "<scene>"} = {}) {
  if (!validRegistry(contracts)) {
    throw new TypeError("contracts must map scene identifiers to records of pass and input identifiers");
  }
  const {scene, line: headerLine, rows, fail} = readScene(source, filename, 1);
  if (!Object.hasOwn(contracts, scene)) fail(headerLine, "unknown scene " + quote(scene));

  const contract = contracts[scene];
  const passes = new Map();
  for (const {words, line} of rows) {
    const [keyword, pass, condition, input, operator, value] = words;
    if (words.length !== 6 || keyword !== "skip" || condition !== "when" || operator !== "is" || value !== "zero") {
      fail(line, "expected 'skip <pass> when <input> is zero'");
    }
    if (!Object.hasOwn(contract, pass)) fail(line, "unknown pass " + quote(pass) + " for scene " + quote(scene));
    if (input !== contract[pass]) fail(line, "pass " + quote(pass) + " expects input " + quote(contract[pass]));
    if (passes.has(pass)) fail(line, "duplicate rule for pass " + quote(pass));
    passes.set(pass, Object.freeze({input, op: "zero"}));
  }
  if (!passes.size) fail(headerLine, "expected at least one skip rule");
  return Object.freeze({version: 1, scene, passes: sortedRecord(passes)});
}

function scalar(token) {
  return token.length <= 32 && decimal.test(token) ? Number(token) : NaN;
}

function parseSurface({words, line}, fail) {
  const [, name, label, number] = words;
  if (words.length !== 4 || !isName(name) || label !== "version" || !integer.test(number)) {
    fail(line, "expected 'surface <profile> version <number>'");
  }
  const version = Number(number);
  if (version < 1 || version > 65535) fail(line, "surface version must be between 1 and 65535");
  return Object.freeze({name, version});
}

function parseBudget({words, line}, fail) {
  const [, target, number, option, scale] = words;
  if (words.length !== 5 || target !== "frame" || !integer.test(number) || option !== "min-scale") {
    fail(line, "expected 'budget frame <milliseconds> min-scale <fraction>'");
  }
  const frame_ms = Number(number);
  const min_scale = scalar(scale);
  if (frame_ms < 8 || frame_ms > 100) fail(line, "frame budget must be between 8 and 100 milliseconds");
  if (!(min_scale >= 0.5 && min_scale <= 1)) fail(line, "minimum scale must be between 0.5 and 1");
  return Object.freeze({frame_ms, min_scale});
}

function parseFibers(declarations, tracks, fail) {
  const slots = new Set();
  return Object.freeze(declarations.map(({words, line}) => {
    if (words.length < 4 || words.length > 7 || words.at(-2) !== "->") {
      fail(line, "expected 'fiber <track> [<track> ...] -> <slot>' with one to four tracks");
    }
    const names = words.slice(1, -2);
    for (const name of names) {
      if (!Object.hasOwn(tracks, name)) fail(line, "unknown fiber track " + quote(name));
    }
    const slot = words.at(-1);
    if (!isSlotName(slot)) fail(line, "invalid fiber slot " + quote(slot));
    if (slots.has(slot)) fail(line, "duplicate fiber slot " + quote(slot));
    slots.add(slot);
    return Object.freeze(names.length === 1 ? {track: names[0], slot} : {tracks: Object.freeze(names), slot});
  }));
}

function parseTracks(row, rows, duration, fail) {
  const tracks = new Map();
  const lastLines = new Map();
  while (row) {
    const {words, line} = row;
    const [keyword, name, time, token, ease] = words;
    if (words.length !== 5 || keyword !== "key") {
      fail(line, "expected 'key <track> <milliseconds> <value> <linear|smooth|hold>'");
    }
    if (!isTrackName(name)) fail(line, "invalid track name " + quote(name));
    const at = Number(time);
    if (!integer.test(time) || at > duration) {
      fail(line, "key time must be an integer between 0 and " + duration + " milliseconds");
    }
    const value = scalar(token);
    if (!Number.isFinite(value) || Math.abs(value) > maxAbsValue) {
      fail(line, "key value must be a finite number between -" + maxAbsValue + " and " + maxAbsValue);
    }
    if (!Object.hasOwn(easingMode, ease)) fail(line, "unknown easing " + quote(ease));

    let keys = tracks.get(name);
    if (keys) {
      if (keys.length >= maxKeys) fail(line, "track " + quote(name) + " exceeds " + maxKeys + " keys");
      if (at <= keys.at(-1).at) fail(line, "times for track " + quote(name) + " must be strictly increasing");
    } else {
      if (tracks.size >= maxTracks) fail(line, "scene exceeds " + maxTracks + " tracks");
      if (at !== 0) fail(line, "track " + quote(name) + " must start at 0 milliseconds");
      keys = [];
      tracks.set(name, keys);
    }
    keys.push(Object.freeze({at, value, ease}));
    lastLines.set(name, line);
    row = rows.next().value;
  }
  for (const [name, keys] of tracks) {
    if (keys.at(-1).at !== duration) {
      fail(lastLines.get(name), "track " + quote(name) + " must end at " + duration + " milliseconds");
    }
    Object.freeze(keys);
  }
  return sortedRecord(tracks);
}

/** Compile version 2 source into a program for loadTimeline or createSceneRenderer. */
export function compileTimeline(source, {filename = "<scene>"} = {}) {
  const {scene, line: headerLine, rows, fail} = readScene(source, filename, 2);
  const {words = [], line = headerLine} = rows.next().value ?? {};
  if (words.length !== 2 || words[0] !== "duration" || !integer.test(words[1])) {
    fail(line, "expected 'duration <milliseconds>'");
  }
  const duration = Number(words[1]);
  if (duration < 1 || duration > maxDurationMs) {
    fail(line, "duration must be between 1 and " + maxDurationMs + " milliseconds");
  }

  let row = rows.next().value;
  let surface, budget;
  if (row?.words[0] === "surface") {
    surface = parseSurface(row, fail);
    row = rows.next().value;
  }
  if (row?.words[0] === "budget") {
    budget = parseBudget(row, fail);
    row = rows.next().value;
  }
  // Resolve forward references only after all interleaved tracks have been read.
  const declarations = [];
  while (row?.words[0] === "fiber") {
    if (declarations.length >= maxFibers) fail(row.line, "scene exceeds " + maxFibers + " fibers");
    declarations.push(row);
    row = rows.next().value;
  }
  if (!row) fail(line, "expected at least one animation track");
  const tracks = parseTracks(row, rows, duration, fail);
  const program = {version: 2, scene, duration_ms: duration, tracks};
  if (surface) program.surface = surface;
  if (budget) program.budget = budget;
  if (declarations.length) program.fibers = parseFibers(declarations, tracks, fail);
  return Object.freeze(program);
}
