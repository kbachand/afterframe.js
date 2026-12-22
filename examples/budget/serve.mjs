import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.AFTERFRAME_BUDGET_PORT ?? 4176);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Choose a valid local port.');
const file = path => fileURLToPath(new URL(path, import.meta.url));
const program = execFileSync(process.env.AFTERFRAME_RUBY ?? 'ruby', [file('../../bin/compile-timeline'), file('signal.scene')]);
const routes = new Map([['/signal.json', [program, 'application/json']]]);
for (const [url, path, type] of [
  ['/', 'index.html', 'text/html'],
  ['/style.css', 'style.css', 'text/css'],
  ['/signal.scene', 'signal.scene', 'text/plain'],
  ['/demo.mjs', 'demo.mjs', 'text/javascript'],
  ['/src/animation.mjs', '../../src/animation.mjs', 'text/javascript'],
  ['/src/frame-budget.mjs', '../../src/frame-budget.mjs', 'text/javascript']
]) routes.set(url, [await readFile(file(path)), type]);

export const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
  }
  const entry = routes.get(request.url.split('?', 1)[0]);
  if (!entry) return response.writeHead(404).end();
  const [body, type] = entry;
  response.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  response.end(request.method === 'HEAD' ? undefined : body);
});
server.listen(port, '127.0.0.1', () => console.log('Afterframe frame budget at http://127.0.0.1:' + server.address().port + '/'));
