// The VeriIPO site on Azure App Service, where it has an address of our choosing
// (https://aureka-veriipo.azurewebsites.net). It serves the built app (the dist folder, copied to
// ./site by scripts/deploy-appservice.sh) with the same security headers, file types and caching
// as the Static Web App, read from the same file (infra/azure/staticwebapp.config.json), and it
// answers /api/ocr with the same handler as the Static Web App's function (api/src/ocrHandler.js).
// It also holds the sites' connection to Claude, under /api/claude (claudeRelay.mjs): the three
// VeriIPO sites call it, so a person needs no API key of their own.
//
// Node's own modules only: nothing is installed on the server.
//
// What it will and will not do:
//  - It serves files under ./site only. A path that leaves that folder, names a hidden file or
//    asks for a precompressed copy directly is refused.
//  - GET and HEAD for files; GET and POST for /api/ocr; /api/claude as claudeRelay.mjs allows;
//    anything else is refused.
//  - A file with a brotli copy beside it (name.br, made at deploy time) is sent compressed to a
//    browser that accepts it. One byte range is served on request (PDF.js asks for them).
//  - It logs nothing of a request's content.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { RELAY_PATH, createRelay } from './claudeRelay.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** The largest request body read for /api/ocr; the handler refuses an image over its own limit. */
const MAX_BODY = 4_500_000;

/** Static Web App route patterns of the form "/assets/*" or "/exact/path". */
function routeMatches(route, urlPath) {
  return route.endsWith('/*') ? urlPath.startsWith(route.slice(0, -1)) : urlPath === route;
}

/** The file under root that a URL path names, or null when the path leaves root or is not allowed. */
export function fileFor(root, urlPath) {
  let p;
  try {
    p = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (p.includes('\0') || p.includes('\\')) return null;
  const parts = p.split('/').filter(Boolean);
  if (parts.some((s) => s === '..' || s.startsWith('.'))) return null;
  if (/\.br$/i.test(p)) return null;
  const full = path.resolve(root, ...parts);
  const base = path.resolve(root);
  return full === base || full.startsWith(base + path.sep) ? full : null;
}

/**
 * The request handler. `ocr` is the cloud OCR handler ({handleOcr, createLimiter}); `env` holds
 * its settings; `fetch` is passed on to it.
 */
export function createHandler({ root, config, ocr, relay = null, env = process.env, fetch = globalThis.fetch }) {
  const base = path.resolve(root);
  const types = { ...TYPES };
  for (const [ext, type] of Object.entries(config.mimeTypes ?? {})) types[ext.toLowerCase()] = type;
  const global = { ...(config.globalHeaders ?? {}), 'Strict-Transport-Security': 'max-age=31536000' };
  const routes = config.routes ?? [];
  const limiter = ocr.createLimiter();

  const send = (res, status, headers, body) => {
    res.writeHead(status, { ...global, ...headers });
    res.end(body);
  };
  const plain = (res, status, text, extra = {}) => send(res, status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra }, text);

  async function api(req, res) {
    if (req.method !== 'GET' && req.method !== 'POST') return plain(res, 405, 'Method not allowed', { Allow: 'GET, POST' });
    let body = null;
    if (req.method === 'POST') {
      const chunks = [];
      let size = 0;
      for await (const c of req) {
        size += c.length;
        if (size > MAX_BODY) {
          req.destroy();
          return send(res, 413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, JSON.stringify({ error: 'the image is too large' }));
        }
        chunks.push(c);
      }
      body = Buffer.concat(chunks);
    }
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
    const out = await ocr.handleOcr({ method: req.method, headers, body }, env, { fetch, limiter });
    send(res, out.status, out.headers ?? {}, JSON.stringify(out.jsonBody ?? {}));
  }

  function file(req, res, urlPath) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    let full = fileFor(base, urlPath);
    if (!full) return plain(res, 404, 'Not found');
    let st;
    try {
      st = fs.statSync(full);
      if (st.isDirectory()) {
        full = path.join(full, 'index.html');
        st = fs.statSync(full);
      }
    } catch {
      return plain(res, 404, 'Not found');
    }
    if (!st.isFile()) return plain(res, 404, 'Not found');

    const headers = {
      'Content-Type': types[path.extname(full).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'Accept-Ranges': 'bytes',
      Vary: 'Accept-Encoding',
    };
    for (const r of routes) if (r.headers && routeMatches(r.route, urlPath)) Object.assign(headers, r.headers);
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    headers.ETag = etag;
    if (req.headers['if-none-match'] === etag) return send(res, 304, headers);

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
      let start = NaN;
      let end = NaN;
      if (m && (m[1] || m[2])) {
        if (m[1]) {
          start = Number(m[1]);
          end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
        } else {
          start = Math.max(st.size - Number(m[2]), 0);
          end = st.size - 1;
        }
      }
      if (!(start >= 0 && start <= end && end < st.size)) return send(res, 416, { ...headers, 'Content-Range': `bytes */${st.size}` });
      res.writeHead(206, { ...global, ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(full, { start, end }).pipe(res);
    }

    let send_ = full;
    let length = st.size;
    if (/\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      try {
        const bst = fs.statSync(full + '.br');
        if (bst.isFile()) {
          send_ = full + '.br';
          length = bst.size;
          headers['Content-Encoding'] = 'br';
        }
      } catch {
        // no compressed copy: the file is sent as it is
      }
    }
    res.writeHead(200, { ...global, ...headers, 'Content-Length': length });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(send_).on('error', () => res.destroy()).pipe(res);
  }

  return (req, res) => {
    let urlPath;
    try {
      urlPath = new URL(req.url ?? '/', 'http://site').pathname;
    } catch {
      return plain(res, 400, 'Bad request');
    }
    if (urlPath === '/api/ocr') {
      api(req, res).catch(() => {
        if (!res.headersSent) plain(res, 500, 'Server error');
        else res.destroy();
      });
      return;
    }
    if (relay && (urlPath === RELAY_PATH || urlPath.startsWith(`${RELAY_PATH}/`))) {
      relay(req, res, urlPath);
      return;
    }
    if (urlPath.startsWith('/api/')) return plain(res, 404, 'Not found');
    file(req, res, urlPath);
  };
}

// Run as the App Service start command: `node server.mjs` in the deployed folder.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const require = createRequire(import.meta.url);
  const besides = (name, fallback) => (fs.existsSync(path.join(HERE, name)) ? path.join(HERE, name) : path.resolve(HERE, fallback));
  const config = JSON.parse(fs.readFileSync(besides('staticwebapp.config.json', '../azure/staticwebapp.config.json'), 'utf8'));
  const ocr = require(besides('ocrHandler.js', '../../api/src/ocrHandler.js'));
  const root = process.env.SITE_ROOT ?? besides('site', '../../dist');
  const port = Number(process.env.PORT ?? 8080);
  const prompts = JSON.parse(fs.readFileSync(besides('claude-prompts.json', 'claude-prompts.json'), 'utf8')).prompts;
  // on App Service, /home is kept across restarts: the relay's day's spend is saved there
  const env = { ...process.env };
  if (!env.CLAUDE_RELAY_STATE && env.WEBSITE_SITE_NAME) env.CLAUDE_RELAY_STATE = '/home/data/veriipo/relay-spend.json';
  const relay = createRelay({ env, prompts });
  const server = http.createServer(createHandler({ root, config, ocr, relay })).listen(port, () => console.log(`VeriIPO site on port ${port}`));
  // App Service stops the app with SIGTERM (on a restart, a setting change, an idle free plan): the
  // day's spend still being written is written first, for at most five seconds
  process.once('SIGTERM', () => {
    server.close();
    Promise.race([relay.flush(), new Promise((r) => setTimeout(r, 5000))]).finally(() => process.exit(0));
  });
}
