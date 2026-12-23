import {execFileSync} from 'node:child_process';
import {registerHooks} from 'node:module';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
export async function reference(revision) {
  const prefix = 'reference://' + revision + '/src/';
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new TypeError('Expected a full Git commit ID');
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name.startsWith(prefix) || context.parentURL?.startsWith(prefix)) {
        const url = new URL(name, context.parentURL).href;
        if (url.startsWith(prefix)) return {url, shortCircuit: true};
      }
      return next(name, context);
    },
    load(url, context, next) {
      if (!url.startsWith(prefix)) return next(url, context);
      const path = new URL(url).pathname.slice(1);
      const source = execFileSync('git', ['show', revision + ':' + path], {cwd: root, encoding: 'utf8'});
      return {format: 'module', shortCircuit: true, source};
    }
  });
  try {
    const engine = await import(prefix + 'engine/index.js');
    const {loadTimeline} = await import(prefix + 'animation.mjs');
    return {engine, loadTimeline};
  } finally {
    hooks.deregister();
  }
}
