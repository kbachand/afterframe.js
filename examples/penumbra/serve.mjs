import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const file = path => fileURLToPath(new URL(path, import.meta.url));
const port = Number(process.env.AFTERFRAME_PORT ?? 4174);
const program = execFileSync(process.env.AFTERFRAME_RUBY ?? 'ruby',
  [file('../../bin/compile-timeline'), file('orbit.scene')]);
const routes = new Map([['/orbit.json', [program, 'application/json']]]);
for (const source of ['index.html', 'demo.mjs', 'orbit.scene', 'planet.frag',
  ...['animation','frame-budget','draw-stream','webgl2','scene-renderer','capabilities'].map(name => 'src/' + name + '.mjs')]) {
  const path = source.startsWith('src/') ? '../../' + source : source;
  const type = source.endsWith('.mjs') ? 'text/javascript' : source.endsWith('.html') ? 'text/html' : 'text/plain';
  routes.set(source === 'index.html' ? '/' : '/' + source, [await readFile(file(path)), type]);
}
export const server = createServer((request, response) => {
  if (!['GET','HEAD'].includes(request.method)) return response.writeHead(405).end();
  const route = routes.get(request.url.split('?', 1)[0]);
  if (!route) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': route[1] + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  response.end(request.method === 'HEAD' ? undefined : route[0]);
});
server.listen(port, '127.0.0.1', () => console.log('Penumbra at http://127.0.0.1:' + server.address().port + '/'));
