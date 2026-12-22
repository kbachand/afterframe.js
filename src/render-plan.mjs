function orderPasses(definitions) {
  if (!Array.isArray(definitions)) throw new TypeError("Expected an array of render passes");

  const byName = new Map();
  const passes = [];
  for (const definition of definitions) {
    const {name, after = [], cacheKey, draw} = definition ?? {};
    if (typeof name !== "string" || name.trim().length === 0 || typeof draw !== "function") {
      throw new TypeError("A render pass needs a name and a draw function");
    }
    if (byName.has(name)) throw new Error(`Duplicate render pass ${name}`);
    if (!Array.isArray(after)) throw new TypeError(`Dependencies for render pass ${name} must be an array`);
    if (cacheKey !== undefined && typeof cacheKey !== "function") {
      throw new TypeError(`Cache key for render pass ${name} must be a function`);
    }
    const pass = {
      name, after, cacheKey, draw,
      dependencies: null,
      dependencyRevisions: new Float64Array(after.length),
      revision: 0,
      cached: false,
      key: undefined
    };
    byName.set(name, pass);
    passes.push(pass);
  }

  for (const pass of passes) {
    pass.dependencies = Array.from(pass.after, name => {
      if (typeof name !== "string") throw new TypeError(`Dependency names for render pass ${pass.name} must be strings`);
      const dependency = byName.get(name);
      if (!dependency) throw new Error(`Render pass ${pass.name} depends on unknown pass ${name}`);
      return dependency;
    });
  }

  const ordered = [];
  const ready = new Set();
  while (ordered.length < passes.length) {
    // Choosing the first eligible declaration keeps independent passes stable.
    const next = passes.find(pass => !ready.has(pass) && pass.dependencies.every(dependency => ready.has(dependency)));
    if (!next) throw new Error("Render pass dependencies contain a cycle");
    ready.add(next);
    ordered.push(next);
  }
  return ordered;
}

function dependenciesMatch(pass) {
  const {dependencies, dependencyRevisions} = pass;
  for (let index = 0; index < dependencies.length; index++) {
    if (dependencies[index].revision !== dependencyRevisions[index]) return false;
  }
  return true;
}

function cachePass(pass, key) {
  const {dependencies, dependencyRevisions} = pass;
  for (let index = 0; index < dependencies.length; index++) {
    dependencyRevisions[index] = dependencies[index].revision;
  }
  pass.key = key;
  pass.cached = true;
}

/** Plan synchronous draws once. Opt into caching only when a pass's output persists between frames. */
export function createRenderPlan(definitions) {
  const passes = orderPasses(definitions);
  let generation = 0;
  let executing = false;

  return Object.freeze({
    execute(frame) {
      if (executing) throw new Error("Cannot execute a render plan from inside a pass");
      const activeGeneration = generation;
      let drawn = 0;
      executing = true;
      try {
        for (let index = 0; index < passes.length; index++) {
          const pass = passes[index];
          const {cacheKey, draw} = pass;
          const key = cacheKey?.(frame);
          if (key !== undefined && pass.cached && Object.is(pass.key, key) && dependenciesMatch(pass)) continue;

          // A failing draw may have already changed or discarded its previous output.
          pass.cached = false;
          pass.key = undefined;
          const result = draw(frame);
          if (typeof result?.then === "function") throw new TypeError(`Render pass ${pass.name} must draw synchronously`);
          pass.revision++;
          drawn++;
          if (key !== undefined && activeGeneration === generation) cachePass(pass, key);
        }
      } finally {
        executing = false;
      }
      return drawn;
    },
    invalidate() {
      generation++;
      for (let index = 0; index < passes.length; index++) {
        passes[index].cached = false;
        passes[index].key = undefined;
      }
    }
  });
}
