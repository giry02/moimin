import { createReadStream, statSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createLocalApi } from './server.mjs';

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.gz': 'application/gzip',
  '.html': 'text/html; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const root = await realpath(fileURLToPath(new URL('../../group-site/dist/', import.meta.url)));
const index = resolve(root, 'index.html');
if (!statSync(index).isFile()) throw new Error('Build the Moimin web app before starting the server.');

function sendStatus(res, status, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', ...headers });
  res.end();
}

async function serveWeb(req, res, url, db) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendStatus(res, 405, { Allow: 'GET, HEAD' });

  if (url.pathname === '/healthz') {
    db.prepare('SELECT 1 FROM users LIMIT 1').get();
    return sendStatus(res, 204);
  }

  let path;
  try { path = decodeURIComponent(url.pathname); }
  catch { return sendStatus(res, 400); }
  if (path === '/') path = '/index.html';
  if (path.split('/').slice(1).some(segment => !segment || segment.startsWith('.')) || /[\\:\x00-\x1f]/u.test(path)) {
    return sendStatus(res, 404);
  }

  let file, info;
  try {
    file = await realpath(resolve(root, '.' + path));
    if (!file.startsWith(root + sep)) return sendStatus(res, 404);
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return sendStatus(res, 404);
    throw error;
  }
  if (!info.isFile()) return sendStatus(res, 404);

  const cache = path.startsWith('/assets/') || path.startsWith('/media/') ? 'public, max-age=3600' : 'no-cache';
  res.writeHead(200, {
    'Content-Type': mimeTypes[extname(file)] || 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': cache,
  });
  if (req.method === 'HEAD') { res.end(); return; }
  await pipeline(createReadStream(file), res);
}

const host = process.env.MOIMIN_BIND_HOST || '127.0.0.1';
const port = Number(process.env.MOIMIN_PORT || 8080);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid MOIMIN_PORT.');

process.umask(0o077);
const api = createLocalApi({
  origin: process.env.MOIMIN_ORIGIN || 'http://127.0.0.1:' + port,
  serveWeb,
  onError: error => console.error('Moimin request failed', error.code || error.name),
});
api.server.listen(port, host, () => console.log('Moimin web and API listening on ' + host + ':' + port));

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const timeout = setTimeout(() => api.server.closeAllConnections(), 8000);
  timeout.unref();
  await api.close();
  clearTimeout(timeout);
}
process.once('SIGTERM', () => void shutdown());
process.once('SIGINT', () => void shutdown());
