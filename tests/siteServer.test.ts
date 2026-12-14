// The server of the App Service copy of the site (infra/appservice/server.mjs), run on made-up
// files in a temporary folder: the same headers and file types as the Static Web App, compressed
// copies, byte ranges, the paths it refuses, and the cloud OCR route.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHandler, fileFor } from '../infra/appservice/server.mjs';
import { precompress } from '../infra/appservice/precompress.mjs';
import * as ocr from '../api/src/ocrHandler.js';

const CONFIG = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../infra/azure/staticwebapp.config.json'), 'utf8'));
const PAGE = '<!doctype html><title>made-up</title>' + '<p>made-up page text</p>'.repeat(200);
const SCRIPT = 'console.log("made-up script");\n'.repeat(300);

let dir: string;
let site: string;
let server: http.Server;
let base: string;

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-server-'));
  site = path.join(dir, 'site');
  fs.mkdirSync(path.join(site, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(site, 'tessdata'), { recursive: true });
  fs.mkdirSync(path.join(site, '.hidden'), { recursive: true });
  fs.writeFileSync(path.join(site, 'index.html'), PAGE);
  fs.writeFileSync(path.join(site, 'assets', 'index-made-up.js'), SCRIPT);
  fs.writeFileSync(path.join(site, 'module.wasm'), Buffer.alloc(4096, 7));
  fs.writeFileSync(path.join(site, 'tessdata', 'eng.traineddata'), Buffer.alloc(64, 1));
  fs.writeFileSync(path.join(site, 'doc.pdf'), Buffer.from('0123456789abcdef'));
  fs.writeFileSync(path.join(site, '.hidden', 'note.txt'), 'hidden');
  fs.writeFileSync(path.join(site, '.env'), 'NOT_SERVED=1');
  // beside the site folder, as on the server: never served
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'outside the site folder');
  precompress(site);
  server = http.createServer(createHandler({ root: site, config: CONFIG, ocr, env: {} }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A request with nothing added by fetch: raw status, headers and bytes. */
function raw(p: string, opts: { method?: string; headers?: Record<string, string>; body?: Buffer } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request(base + p, { method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

describe('the site', () => {
  it('serves the start page with the security headers of the Static Web App', async () => {
    const r = await raw('/');
    expect(r.status).toBe(200);
    expect(r.body.toString()).toBe(PAGE);
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(r.headers['cache-control']).toBe('no-cache');
    for (const [k, v] of Object.entries(CONFIG.globalHeaders as Record<string, string>)) expect(r.headers[k.toLowerCase()], k).toBe(v);
    expect(r.headers['strict-transport-security']).toBe('max-age=31536000');
  });

  it('keeps the built files a year, as the Static Web App does', async () => {
    const r = await raw('/assets/index-made-up.js');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(r.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('gives the file types of the Static Web App settings', async () => {
    expect((await raw('/module.wasm')).headers['content-type']).toBe('application/wasm');
    expect((await raw('/tessdata/eng.traineddata')).headers['content-type']).toBe('application/octet-stream');
    expect((await raw('/doc.pdf')).headers['content-type']).toBe('application/pdf');
  });

  it('sends the compressed copy only to a browser that accepts it', async () => {
    const br = await raw('/assets/index-made-up.js', { headers: { 'accept-encoding': 'gzip, deflate, br' } });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toBe('Accept-Encoding');
    expect(Number(br.headers['content-length'])).toBeLessThan(SCRIPT.length / 2);
    expect(zlib.brotliDecompressSync(br.body).toString()).toBe(SCRIPT);
    const plain = await raw('/assets/index-made-up.js', { headers: { 'accept-encoding': 'gzip' } });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString()).toBe(SCRIPT);
  });

  it('serves one byte range, and refuses one past the end', async () => {
    const r = await raw('/doc.pdf', { headers: { range: 'bytes=2-5' } });
    expect(r.status).toBe(206);
    expect(r.body.toString()).toBe('2345');
    expect(r.headers['content-range']).toBe('bytes 2-5/16');
    expect((await raw('/doc.pdf', { headers: { range: 'bytes=-3' } })).body.toString()).toBe('def');
    expect((await raw('/doc.pdf', { headers: { range: 'bytes=40-50' } })).status).toBe(416);
  });

  it('answers HEAD without a body, and a known file version with 304', async () => {
    const h = await raw('/', { method: 'HEAD' });
    expect(h.status).toBe(200);
    expect(h.body.length).toBe(0);
    expect(Number(h.headers['content-length'])).toBe(PAGE.length);
    const again = await raw('/', { headers: { 'if-none-match': String(h.headers.etag) } });
    expect(again.status).toBe(304);
  });

  it('refuses a path out of the site folder, a hidden file and a compressed copy asked for directly', async () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/%2e%2e/%2e%2e/secret.txt', '/.env', '/.hidden/note.txt', '/assets/index-made-up.js.br', '/%00', '/assets\\..\\..\\secret.txt']) {
      const r = await raw(p);
      expect(r.status, p).toBe(404);
      expect(r.body.toString(), p).not.toContain('outside the site folder');
    }
    expect(fileFor(site, '/../secret.txt')).toBeNull();
    expect(fileFor(site, '/%E0%A4%A')).toBeNull();
    expect(fileFor(site, '/assets/index-made-up.js')).toBe(path.join(site, 'assets', 'index-made-up.js'));
  });

  it('refuses other methods on files, and other paths under /api', async () => {
    const r = await raw('/', { method: 'POST', body: Buffer.from('x') });
    expect(r.status).toBe(405);
    expect(r.headers.allow).toBe('GET, HEAD');
    expect((await raw('/api/other')).status).toBe(404);
    expect((await raw('/missing.js')).status).toBe(404);
  });
});

describe('the cloud OCR route', () => {
  it('says that cloud OCR is not set up when the app has no settings for it', async () => {
    const r = await raw('/api/ocr');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body.toString())).toMatchObject({ available: false });
    expect(r.headers['content-security-policy']).toBe(CONFIG.globalHeaders['Content-Security-Policy']);
  });

  it('answers only its own site', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
    const r = await raw('/api/ocr', { method: 'POST', headers: { origin: 'https://other.example.org', 'content-type': 'image/jpeg' }, body: jpeg });
    expect(r.status).toBe(403);
  });

  it('stops reading an upload that is too large', async () => {
    const r = await raw('/api/ocr', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: Buffer.alloc(5_000_000, 1) }).catch(() => null);
    // the server answers 413 and closes the connection; the client may see either
    if (r) expect(r.status).toBe(413);
  });

  it('refuses other methods', async () => {
    const r = await raw('/api/ocr', { method: 'DELETE' });
    expect(r.status).toBe(405);
    expect(r.headers.allow).toBe('GET, POST');
  });
});
