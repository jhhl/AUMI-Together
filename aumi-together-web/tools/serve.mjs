#!/usr/bin/env node
// Development server for AUMI Together: serves this folder (no caching, so edits show at once)
// and relays AUMI instrument downloads.
//
// The AUMI instrument catalog (aumiinst-json.php) and the .aumiinst archives don't send CORS
// headers, so a web page from another site can't read them. GET /aumiinst-proxy?url=… fetches
// them for the page — only from the AUMI instrument hosts below, only GET, size-limited.
// A server that hosts AUMI Together for real can do the same, or the instrument host can send
// Access-Control-Allow-Origin, and then no relay is needed.
//
//   node tools/serve.mjs [port]      (default 8765, localhost only)

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 8765);
export const PROXY_HOSTS = ['aumiapp.com', 'www.aumiapp.com', 'jhhl.net', 'www.jhhl.net'];
const MAX_BYTES = 64 * 1024 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.aif': 'audio/aiff', '.aiff': 'audio/aiff',
  '.caf': 'audio/x-caf', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.plist': 'application/xml', '.aumi': 'application/octet-stream',
  '.aumiinst': 'application/octet-stream', '.sfz': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm', '.tflite': 'application/octet-stream',
};

/** aumiinst://host/path → https://host/path; only http(s) to the allowed hosts. */
export function proxyTarget(raw) {
  let u;
  try { u = new URL(String(raw).replace(/^aumiinst:\/\//i, 'https://')); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || !PROXY_HOSTS.includes(u.hostname.toLowerCase())) return null;
  return u;
}

async function relay(req, res, url) {
  const target = proxyTarget(url.searchParams.get('url'));
  if (!target) { res.writeHead(403, { 'content-type': 'text/plain' }).end('Only AUMI instrument hosts can be fetched.'); return; }
  let r;
  try { r = await fetch(target, { redirect: 'follow' }); } catch (e) { res.writeHead(502, { 'content-type': 'text/plain' }).end(`Fetch failed: ${e.message}`); return; }
  if (!PROXY_HOSTS.includes(new URL(r.url).hostname.toLowerCase())) { res.writeHead(403).end('Redirected off the AUMI hosts.'); return; }
  const len = Number(r.headers.get('content-length') ?? 0);
  if (len > MAX_BYTES) { res.writeHead(413).end('Too big.'); return; }
  const body = Buffer.from(await r.arrayBuffer());
  if (body.length > MAX_BYTES) { res.writeHead(413).end('Too big.'); return; }
  res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
}

async function serveFile(res, pathname) {
  const file = normalize(join(ROOT, decodeURIComponent(pathname)));
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  let path = file;
  try { if ((await stat(path)).isDirectory()) path = join(path, 'index.html'); } catch { res.writeHead(404).end('Not found'); return; }
  try {
    const data = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(data);
  } catch { res.writeHead(404).end('Not found'); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    if (url.pathname === '/aumiinst-proxy') { await relay(req, res, url); return; }
    if (url.pathname === '/') { res.writeHead(302, { location: '/public/index.html' }).end(); return; }
    await serveFile(res, url.pathname);
  }).listen(PORT, '127.0.0.1', () => console.log(`AUMI Together: http://localhost:${PORT}/public/index.html`));
}
