// Static server for the web app. Serves web/ at /web/ and the shared modules in src/ at /src/ (not src/node/).
// Binds to 127.0.0.1 by default: photos are processed in the browser and never uploaded anywhere.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MOUNTS = [
  { prefix: '/web/', dir: resolve(ROOT, 'web') },
  { prefix: '/src/', dir: resolve(ROOT, 'src'), hide: resolve(ROOT, 'src', 'node') },
];
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' blob: data:; worker-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'",
};

function send(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...HEADERS });
  res.end(`${text}\n`);
}

export function resolvePath(pathname) {
  if (pathname === '/web/') pathname = '/web/index.html';
  const mount = MOUNTS.find((m) => pathname.startsWith(m.prefix));
  if (!mount) return null;
  const file = resolve(mount.dir, `.${sep}${pathname.slice(mount.prefix.length)}`);
  if (!file.startsWith(mount.dir + sep)) return null;
  if (mount.hide && (file === mount.hide || file.startsWith(mount.hide + sep))) return null;
  if (!TYPES[extname(file)]) return null;
  return file;
}

export function createServer() {
  return http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      return send(res, 400, 'bad request');
    }
    if (pathname === '/' || pathname === '/web') {
      res.writeHead(302, { Location: '/web/', ...HEADERS });
      return res.end();
    }
    const file = pathname.includes('\0') ? null : resolvePath(pathname);
    if (!file) return send(res, 404, 'not found');
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)], 'Content-Length': body.length, ...HEADERS });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'EISDIR') return send(res, 404, 'not found');
      return send(res, 500, 'server error');
    }
  });
}
