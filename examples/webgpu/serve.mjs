import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const port = Number(process.env.AFTERFRAME_WEBGPU_PORT ?? 4175);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Specify a valid local port');
const routes = new Map();
for (const [route, filename, mime] of [
  ['/', './index.html', 'text/html'],
  ['/verify.mjs', './verify.mjs', 'text/javascript'],
  ['/src/webgpu.mjs', '../../src/webgpu.mjs', 'text/javascript']
]) {
  routes.set(route, { body: await readFile(new URL(filename, import.meta.url)), mime });
}

const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const resource = routes.get(request.url.split('?', 1)[0]);
  if (!resource) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'Content-Type': `${resource.mime}; charset=utf-8` });
  response.end(request.method === 'HEAD' ? undefined : resource.body);
});
server.listen(port, '127.0.0.1', () => console.log(`WebGPU verification at http://127.0.0.1:${server.address().port}/`));
