const maxDurationMs = 3_600_000;
const maxTracks = 64;
const maxFibers = 64;
const maxKeys = 1_024;
const maxAbsValue = 1_000_000;
const identifier = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const slotIdentifier = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const reservedNames = new Set(["__proto__", "constructor", "prototype"]);
const easingMode = Object.freeze({linear: 0, smooth: 1, hold: 2});

export class TimelineError extends Error {
  constructor(message) {
    super(message);
    this.name = "TimelineError";
  }
}

function isRecord(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasKeys(value, keys) {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isName(value) {
  return typeof value === "string" && identifier.test(value);
}

function loadTrack(name, keys, durationMs) {
  if (!isName(name) || reservedNames.has(name)) throw new TimelineError(`Invalid track name: ${name}`);
  if (!Array.isArray(keys) || keys.length < 2 || keys.length > maxKeys) {
    throw new TimelineError(`Track ${name} must have between 2 and ${maxKeys} keys`);
  }

  const times = new Uint32Array(keys.length);
  const values = new Float64Array(keys.length);
  const easing = new Uint8Array(keys.length);
  let previous = -1;

  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (!hasKeys(key, ["at", "value", "ease"])) throw new TimelineError(`Invalid key in track ${name}`);
    const {at, value, ease} = key;
    if (!Number.isInteger(at) || at < 0 || at > durationMs || at <= previous) {
      throw new TimelineError(`Times in track ${name} must be strictly increasing integers in the timeline`);
    }
    if (!Number.isFinite(value) || Math.abs(value) > maxAbsValue) {
      throw new TimelineError(`Track ${name} has an invalid scalar value`);
    }
    if (typeof ease !== "string" || !Object.hasOwn(easingMode, ease)) {
      throw new TimelineError(`Track ${name} has an invalid easing`);
    }
    times[index] = at;
    values[index] = value;
    easing[index] = easingMode[ease];
    previous = at;
  }

  if (times[0] !== 0 || previous !== durationMs) {
    throw new TimelineError(`Track ${name} must start at 0 and end at ${durationMs} milliseconds`);
  }
  return {name, times, values, easing, sampledAt: NaN, sampledValue: 0};
}

function loadFibers(input, trackNames) {
  if (!Array.isArray(input) || input.length < 1 || input.length > maxFibers) {
    throw new TimelineError(`Expected between 1 and ${maxFibers} fibers`);
  }
  const slots = new Set();
  const fibers = [];
  for (let i = 0; i < input.length; i++) {
    const record = input[i];
    const vector = hasKeys(record, ["tracks", "slot"]);
    if (!vector && !hasKeys(record, ["track", "slot"])) throw new TimelineError("Invalid fiber declaration");
    const {slot} = record;
    const names = vector ? record.tracks : [record.track];
    if (!Array.isArray(names) || names.length < (vector ? 2 : 1) || names.length > 4 ||
        Object.keys(names).length !== names.length) throw new TimelineError("Invalid fiber tracks");
    const tracks = [];
    for (let j = 0; j < names.length; j++) {
      const name = names[j];
      if (!Object.hasOwn(names, j) || !trackNames.includes(name)) throw new TimelineError("Unknown fiber track");
      tracks.push(name);
    }
    if (typeof slot !== "string" || !slotIdentifier.test(slot) || slot.startsWith("gl_") ||
        slot.includes("__") || reservedNames.has(slot)) {
      throw new TimelineError("Invalid fiber slot");
    }
    if (slots.has(slot)) throw new TimelineError(`Duplicate fiber slot: ${slot}`);
    slots.add(slot);
    fibers.push(Object.freeze(vector ? {tracks: Object.freeze(tracks), slot} : {track: tracks[0], slot}));
  }
  return Object.freeze(fibers);
}

function sampleTrack(track, time) {
  const {times, values, easing} = track;
  let left = 0;
  let right = times.length - 1;
  if (time <= times[0]) return values[0];
  if (time >= times[right]) return values[right];

  while (right - left > 1) {
    const middle = (left + right) >>> 1;
    if (times[middle] <= time) left = middle;
    else right = middle;
  }

  const mode = easing[left];
  const start = values[left];
  if (mode === easingMode.hold || time === times[left]) return start;
  const progress = (time - times[left]) / (times[right] - times[left]);
  const weight = mode === easingMode.smooth ? progress * progress * (3 - 2 * progress) : progress;
  return start + (values[right] - start) * weight;
}

/** Validate the same budget record for standalone controllers and compiled timelines. */
export function loadFrameBudget(input) {
  if (!hasKeys(input, ["frame_ms", "min_scale"])) throw new TimelineError("Invalid frame budget");
  const {frame_ms, min_scale} = input;
  if (!Number.isInteger(frame_ms) || frame_ms < 8 || frame_ms > 100 ||
      !Number.isFinite(min_scale) || min_scale < 0.5 || min_scale > 1) {
    throw new TimelineError("Expected a frame budget of 8–100 ms and a minimum scale of 0.5–1");
  }
  return Object.freeze({frame_ms, min_scale});
}

/** Validate and copy a parsed version-2 program once before sampling it. */
export function loadTimeline(program) {
  const fields = ["version", "scene", "duration_ms", "tracks"];
  if (isRecord(program) && Object.hasOwn(program, "surface")) fields.push("surface");
  if (isRecord(program) && Object.hasOwn(program, "budget")) fields.push("budget");
  if (isRecord(program) && Object.hasOwn(program, "fibers")) fields.push("fibers");
  if (!hasKeys(program, fields) || program.version !== 2 || !isName(program.scene)) {
    throw new TimelineError("Expected an Afterframe version-2 scene program");
  }

  const {scene, duration_ms: durationMs, tracks: sourceTracks, surface: surfaceInput} = program;
  const budget = Object.hasOwn(program, "budget") ? loadFrameBudget(program.budget) : null;
  let surface = null;
  if (Object.hasOwn(program, "surface")) {
    if (!hasKeys(surfaceInput, ["name", "version"]) || !isName(surfaceInput.name) ||
        !Number.isInteger(surfaceInput.version) || surfaceInput.version < 1 || surfaceInput.version > 65535) {
      throw new TimelineError("Invalid Afterframe surface profile");
    }
    surface = Object.freeze({name: surfaceInput.name, version: surfaceInput.version});
  }
  if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > maxDurationMs) {
    throw new TimelineError(`Duration must be between 1 and ${maxDurationMs} milliseconds`);
  }
  if (!isRecord(sourceTracks)) throw new TimelineError("Expected a record of animation tracks");
  const trackNames = Object.freeze(Object.keys(sourceTracks).sort());
  if (trackNames.length === 0 || trackNames.length > maxTracks) {
    throw new TimelineError(`A timeline must contain between 1 and ${maxTracks} tracks`);
  }
  const fibers = Object.hasOwn(program, "fibers") ? loadFibers(program.fibers, trackNames) : Object.freeze([]);
  const tracks = trackNames.map(name => loadTrack(name, sourceTracks[name], durationMs));

  return Object.freeze({
    scene,
    durationMs,
    surface,
    budget,
    fibers,
    trackNames,
    sample(timeMs, out = {}) {
      if (!Number.isFinite(timeMs)) throw new TypeError("Timeline sample time must be finite");
      if (!isRecord(out)) throw new TypeError("Timeline output must be a record");
      for (let index = 0; index < tracks.length; index++) {
        const track = tracks[index];
        // Separate readers can share interpolation without sharing their
        // output objects. A setter may even re-enter with another time.
        if (track.sampledAt !== timeMs) {
          track.sampledValue = sampleTrack(track, timeMs);
          track.sampledAt = timeMs;
        }
        out[track.name] = track.sampledValue;
      }
      return out;
    }
  });
}
