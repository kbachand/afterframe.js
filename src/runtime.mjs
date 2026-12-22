function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasKeys(value, keys) {
  return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

// The application declares which numeric signal it supplies to each pass.
// A missing or incompatible program leaves the application's work enabled.
export function loadProgram(serialized, contract) {
  if (typeof serialized !== "string" || !isRecord(contract)) return null;
  const {scene, passes} = contract;
  if (typeof scene !== "string" || scene.length === 0 || !isRecord(passes)) return null;

  let program;
  try {
    program = JSON.parse(serialized);
  } catch {
    return null;
  }

  if (!hasKeys(program, ["version", "scene", "passes"]) || program.version !== 1 ||
      program.scene !== scene || !isRecord(program.passes)) return null;

  const entries = Object.entries(program.passes);
  if (entries.length === 0) return null;
  for (const [pass, rule] of entries) {
    if (!Object.hasOwn(passes, pass) || !hasKeys(rule, ["input", "op"]) || rule.op !== "zero" ||
        typeof rule.input !== "string" || rule.input.length === 0 || rule.input !== passes[pass]) return null;
  }

  const allowed = new Set(entries.map(([pass]) => pass));
  return Object.freeze({
    shouldSkip(pass, value) {
      return allowed.has(pass) && value === 0;
    }
  });
}
