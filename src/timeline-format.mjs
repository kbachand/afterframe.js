// Shared by .scene compilation and validation of precompiled version 2 data.
export const maxDurationMs = 3_600_000;
export const maxTracks = 64;
export const maxFibers = 64;
export const maxKeys = 1_024;
export const maxAbsValue = 1_000_000;
export const easingMode = Object.freeze({linear: 0, smooth: 1, hold: 2});

const identifier = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const slotIdentifier = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const reservedNames = new Set(["__proto__", "constructor", "prototype"]);

export function isRecord(value) {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isName(value) {
  return typeof value === "string" && identifier.test(value);
}

export function isTrackName(value) {
  return isName(value) && !reservedNames.has(value);
}

export function isSlotName(value) {
  return typeof value === "string" && slotIdentifier.test(value) && !value.startsWith("gl_") &&
    !value.includes("__") && !reservedNames.has(value);
}
