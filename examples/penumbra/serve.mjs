import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { compileTimeline } from '../../src/compiler.mjs';

const port = Number(process.env.AFTERFRAME_PORT ?? 4174);
const sourceText = await readFile(new URL('orbit.scene', import.meta.url), 'utf8');
const program = compileTimeline(sourceText, { filename: 'orbit.scene' });
const routes = new Map([
  ['/orbit.scene', [sourceText, 'text/plain']],
  ['/orbit.json', [JSON.stringify(program), 'application/json']]
]);
const modules = ['animation', 'compiler', 'timeline-format', 'frame-budget', 'draw-stream', 'webgl2', 'scene-renderer', 'capabilities'];
for (const source of ['index.html', 'demo.mjs', 'planet.frag', ...modules.map(name => 'src/' + name + '.mjs')]) {
  const path = source.startsWith('src/') ? '../../' + source : source;
  const type = source.endsWith('.mjs') ? 'text/javascript' : source.endsWith('.html') ? 'text/html' : 'text/plain';
  routes.set(source === 'index.html' ? '/' : '/' + source, [await readFile(new URL(path, import.meta.url)), type]);
}
export const server = createServer((request, response) => {
  if (!['GET','HEAD'].includes(request.method)) return response.writeHead(405).end();
  const route = routes.get(request.url.split('?', 1)[0]);
  if (!route) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': route[1] + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  response.end(request.method === 'HEAD' ? undefined : route[0]);
});
server.listen(port, '127.0.0.1', () => console.log('Penumbra at http://127.0.0.1:' + server.address().port + '/'));
