import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const contentTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8'
};

createServer((request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const relativePath = normalize(decodeURIComponent(pathname).replace(/^\/+/, ''));
  const path = join(root, relativePath);
  if (!path.startsWith(root) || request.method !== 'GET') {
    response.writeHead(404).end();
    return;
  }

  try {
    if (!statSync(path).isFile()) {
      response.writeHead(404).end();
      return;
    }
  } catch {
    response.writeHead(404).end();
    return;
  }

  response.writeHead(200, {
    'Content-Type': contentTypes[extname(path)] || 'application/octet-stream',
    'Cache-Control': 'no-store'
  });
  createReadStream(path).pipe(response);
}).listen(4173, '127.0.0.1');
