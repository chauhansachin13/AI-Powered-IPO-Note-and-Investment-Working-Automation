// The cloud OCR function of the Azure deployment (api/src/ocrHandler.js), run without Azure: what
// it accepts, what it refuses, its limits, and that the key never leaves it.

import { describe, expect, it } from 'vitest';
import { MAX_BYTES, PER_CALLER_PER_MINUTE, PER_DAY, caller, createLimiter, handleOcr, imageType, sameSite, trimResult, type OcrApiDeps } from '../api/src/ocrHandler.js';
import { azureAnalyzeUrl, azureReadToOcrPage } from '../src/engine/ocr/azureRead';

const ENV = { AZURE_DI_ENDPOINT: 'https://example-region.api.cognitive.microsoft.com/', AZURE_DI_KEY: 'k-test-not-a-real-key' };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const SITE = { host: 'veriipo.example.net', origin: 'https://veriipo.example.net', 'x-forwarded-for': '203.0.113.9:51234' };

const RESULT = {
  apiVersion: '2024-11-30',
  modelId: 'prebuilt-read',
  content: 'Price Band ₹105',
  pages: [
    {
      pageNumber: 1,
      width: 1000,
      height: 1400,
      unit: 'pixel',
      angle: 0,
      words: [
        { content: 'Price', polygon: [10, 10, 60, 10, 60, 30, 10, 30], confidence: 0.99, span: { offset: 0, length: 5 } },
        { content: 'Band', polygon: [70, 10, 120, 10, 120, 30, 70, 30], confidence: 0.98, span: { offset: 6, length: 4 } },
        { content: '₹105', polygon: [130, 10, 190, 10, 190, 30, 130, 30], confidence: 0.97, span: { offset: 11, length: 4 } },
      ],
      lines: [{ content: 'Price Band ₹105', polygon: [10, 10, 190, 10, 190, 30, 10, 30], spans: [{ offset: 0, length: 15 }] }],
      spans: [{ offset: 0, length: 15 }],
    },
    { pageNumber: 2, width: 1, height: 1, unit: 'pixel', words: [], lines: [] },
  ],
  paragraphs: [{ content: 'Price Band ₹105' }],
  styles: [],
};

type Call = { url: string; method: string; headers: Record<string, string>; bytes: number };
function service(script: { status: number; headers?: Record<string, string>; body?: unknown }[] | 'unreachable') {
  const calls: Call[] = [];
  let i = 0;
  const fetch: OcrApiDeps['fetch'] = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, bytes: (init.body as Uint8Array | undefined)?.length ?? 0 });
    if (script === 'unreachable') throw new Error('network down');
    const s = script[Math.min(i++, script.length - 1)];
    return { status: s.status, headers: { get: (n: string) => s.headers?.[n.toLowerCase()] ?? null }, json: async () => s.body };
  };
  return { fetch, calls };
}
function deps(fetch: OcrApiDeps['fetch'], extra: Partial<OcrApiDeps> = {}): OcrApiDeps {
  let t = 1_000_000;
  return { fetch, limiter: createLimiter(() => t), sleep: async (ms) => void (t += ms), now: () => t, ...extra };
}
const post = (body: Uint8Array | null, headers: Record<string, string> = SITE) => ({ method: 'POST', headers, body });
const OP = 'https://example-region.api.cognitive.microsoft.com/documentintelligence/documentModels/prebuilt-read/analyzeResults/abc?api-version=2024-11-30';
const ACCEPTED = { status: 202, headers: { 'operation-location': OP } };

describe('cloud OCR function: reading a page', () => {
  it('passes the image to the Read model with the key and returns only the first page', async () => {
    const s = service([ACCEPTED, { status: 200, body: { status: 'running' } }, { status: 200, body: { status: 'succeeded', analyzeResult: RESULT } }]);
    const r = await handleOcr(post(JPEG), ENV, deps(s.fetch));
    expect(r.status).toBe(200);
    expect(s.calls[0]).toEqual({ url: azureAnalyzeUrl(ENV.AZURE_DI_ENDPOINT), method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': ENV.AZURE_DI_KEY, 'Content-Type': 'image/jpeg' }, bytes: JPEG.length });
    expect(s.calls.slice(1).map((c) => [c.url, c.method])).toEqual([[OP, 'GET'], [OP, 'GET']]);
    expect(r.jsonBody.result.pages).toHaveLength(1);
    expect(Object.keys(r.jsonBody.result).sort()).toEqual(['apiVersion', 'modelId', 'pages']);
    expect(r.headers['Cache-Control']).toBe('no-store');
    // the web app reads the answer with the same adapter as the command line
    const page = azureReadToOcrPage(r.jsonBody.result);
    expect(page.lines.map((l) => l.text)).toEqual(['Price Band ₹105']);
    expect(page.engine).toBe('cloud');
  });

  it('tells the image type from its bytes, whatever the request says', async () => {
    const s = service([ACCEPTED, { status: 200, body: { status: 'succeeded', analyzeResult: RESULT } }]);
    await handleOcr(post(PNG, { ...SITE, 'content-type': 'image/jpeg' }), ENV, deps(s.fetch));
    expect(s.calls[0].headers['Content-Type']).toBe('image/png');
    expect(imageType(JPEG)).toBe('image/jpeg');
    expect(imageType(new TextEncoder().encode('%PDF-1.7 ...'))).toBeNull();
    expect(imageType(new Uint8Array(0))).toBeNull();
  });

  it('never puts the key or the address of the Azure resource in an answer', async () => {
    const scripts: Parameters<typeof service>[0][] = [
      [ACCEPTED, { status: 200, body: { status: 'succeeded', analyzeResult: RESULT } }],
      [{ status: 401 }],
      [ACCEPTED, { status: 200, body: { status: 'failed', error: { code: 'InvalidRequest', message: `bad call to ${ENV.AZURE_DI_ENDPOINT} with ${ENV.AZURE_DI_KEY}` } } }],
      [{ status: 202 }],
      [ACCEPTED, { status: 500 }],
      'unreachable',
    ];
    for (const sc of scripts) {
      const r = await handleOcr(post(JPEG), ENV, deps(service(sc).fetch));
      const text = JSON.stringify(r);
      expect(text).not.toContain(ENV.AZURE_DI_KEY);
      expect(text).not.toContain('example-region');
    }
    const info = await handleOcr({ method: 'GET', headers: {}, body: null }, ENV, deps(service([]).fetch));
    expect(JSON.stringify(info)).not.toContain(ENV.AZURE_DI_KEY);
    expect(JSON.stringify(info)).not.toContain('example-region');
  });
});

describe('cloud OCR function: what it refuses', () => {
  const none = () => service([{ status: 500 }]);

  it('says whether it is set up, and reads nothing without a key', async () => {
    const s = none();
    expect((await handleOcr({ method: 'GET', headers: {}, body: null }, ENV, deps(s.fetch))).jsonBody).toMatchObject({ available: true, model: 'prebuilt-read', maxBytes: MAX_BYTES });
    expect((await handleOcr({ method: 'GET', headers: {}, body: null }, {}, deps(s.fetch))).jsonBody.available).toBe(false);
    const r = await handleOcr(post(JPEG), { AZURE_DI_ENDPOINT: ENV.AZURE_DI_ENDPOINT }, deps(s.fetch));
    expect(r.status).toBe(503);
    expect(s.calls).toHaveLength(0);
  });

  it('answers only its own site', async () => {
    const s = none();
    const other = await handleOcr(post(JPEG, { host: 'veriipo.example.net', origin: 'https://elsewhere.example.org' }), ENV, deps(s.fetch));
    expect(other.status).toBe(403);
    expect(s.calls).toHaveLength(0);
    expect(sameSite({ host: 'a.example', origin: 'https://a.example' })).toBe(true);
    expect(sameSite({ host: 'internal:7071', 'x-forwarded-host': 'a.example', origin: 'https://a.example' })).toBe(true);
    expect(sameSite({ host: 'a.example', origin: 'https://a.example.evil.test' })).toBe(false);
    expect(sameSite({ host: 'a.example', origin: 'null' })).toBe(false);
    expect(sameSite({ origin: 'https://a.example' })).toBe(false);
    expect(sameSite({ host: 'a.example' })).toBe(true); // no Origin: not a cross-site browser call
    // behind Azure Static Web Apps the function's own host differs; the address the browser asked for is passed on
    expect(sameSite({ host: 'internal.azurewebsites.example', 'x-ms-original-url': 'https://a.example/api/ocr', origin: 'https://a.example' })).toBe(true);
    expect(sameSite({ host: 'internal.azurewebsites.example', 'x-ms-original-url': 'https://a.example/api/ocr', origin: 'https://b.example' })).toBe(false);
    expect(sameSite({ host: 'internal.azurewebsites.example', 'x-ms-original-url': 'not an address', origin: 'https://a.example' })).toBe(false);
  });

  it('refuses an empty body, a file that is not an image, a large image and other methods', async () => {
    const s = none();
    expect((await handleOcr(post(null), ENV, deps(s.fetch))).status).toBe(400);
    expect((await handleOcr(post(new Uint8Array(0)), ENV, deps(s.fetch))).status).toBe(400);
    expect((await handleOcr(post(new TextEncoder().encode('%PDF-1.7 not an image')), ENV, deps(s.fetch))).status).toBe(415);
    const big = new Uint8Array(MAX_BYTES + 1);
    big.set(JPEG);
    expect((await handleOcr(post(big), ENV, deps(s.fetch))).status).toBe(413);
    const del = await handleOcr({ method: 'DELETE', headers: SITE, body: null }, ENV, deps(s.fetch));
    expect(del.status).toBe(405);
    expect(del.headers.Allow).toBe('GET, POST');
    expect(s.calls).toHaveLength(0);
  });

  it('reports each way the service can fail, with a status the web app falls back on', async () => {
    const run = async (sc: Parameters<typeof service>[0]) => handleOcr(post(JPEG), ENV, deps(service(sc).fetch));
    expect(await run('unreachable')).toMatchObject({ status: 502, jsonBody: { error: 'the OCR service could not be reached' } });
    expect(await run([{ status: 401 }])).toMatchObject({ status: 502, jsonBody: { error: 'the OCR service refused the page (401)' } });
    expect(await run([{ status: 429 }])).toMatchObject({ status: 429, headers: { 'Retry-After': '60' } });
    expect(await run([{ status: 202 }])).toMatchObject({ status: 502, jsonBody: { error: 'the OCR service gave no address for the result' } });
    expect(await run([ACCEPTED, { status: 404 }])).toMatchObject({ status: 502, jsonBody: { error: 'the OCR result was not available (404)' } });
    expect(await run([ACCEPTED, { status: 200, body: { status: 'failed' } }])).toMatchObject({ status: 502, jsonBody: { error: 'the OCR service could not read the image' } });
    expect(await run([ACCEPTED, { status: 200, body: { status: 'succeeded', analyzeResult: { pages: [] } } }])).toMatchObject({ status: 502, jsonBody: { error: 'the OCR result has no page' } });
    expect(await run([ACCEPTED, { status: 200, body: { status: 'running' } }])).toMatchObject({ status: 504 });
  });

  it('waits when the result address asks it to slow down, then carries on', async () => {
    const s = service([ACCEPTED, { status: 429 }, { status: 200, body: { status: 'succeeded', analyzeResult: RESULT } }]);
    expect((await handleOcr(post(JPEG), ENV, deps(s.fetch))).status).toBe(200);
    expect(s.calls).toHaveLength(3);
  });
});

describe('cloud OCR function: limits', () => {
  it('lets one caller read a set number of pages a minute, and others are not affected', () => {
    let t = 0;
    const lim = createLimiter(() => t);
    for (let i = 0; i < PER_CALLER_PER_MINUTE; i++) expect(lim.take('a').ok).toBe(true);
    expect(lim.take('a')).toMatchObject({ ok: false, retryAfter: 60 });
    expect(lim.take('b').ok).toBe(true);
    t += 61_000;
    expect(lim.take('a').ok).toBe(true);
  });

  it('stops for the day at the site limit and starts again the next day', () => {
    let t = Date.UTC(2026, 11, 13, 10, 0, 0);
    const lim = createLimiter(() => t);
    for (let i = 0; i < PER_DAY; i++) {
      expect(lim.take(`caller-${i}`).ok).toBe(true);
      t += 10;
    }
    expect(lim.take('someone')).toMatchObject({ ok: false, reason: 'the daily limit of this site for cloud OCR is reached' });
    t = Date.UTC(2026, 11, 14, 0, 0, 1);
    expect(lim.take('someone').ok).toBe(true);
  });

  it('answers 429 without calling the service when a limit is reached', async () => {
    const s = service([ACCEPTED, { status: 200, body: { status: 'succeeded', analyzeResult: RESULT } }]);
    const d = deps(s.fetch, { limiter: { take: () => ({ ok: false, reason: 'too many pages in a minute', retryAfter: 60 }) } });
    const r = await handleOcr(post(JPEG), ENV, d);
    expect(r).toMatchObject({ status: 429, jsonBody: { error: 'too many pages in a minute' }, headers: { 'Retry-After': '60' } });
    expect(s.calls).toHaveLength(0);
  });

  it('counts a caller by the address the platform added, without its port', () => {
    expect(caller({ 'x-forwarded-for': '198.51.100.7, 203.0.113.9:51234' })).toBe('203.0.113.9');
    expect(caller({ 'x-forwarded-for': '[2001:db8::1]:443' })).toBe('2001:db8::1');
    expect(caller({ 'x-forwarded-for': '203.0.113.9' })).toBe('203.0.113.9');
    expect(caller({})).toBe('unknown');
  });

  it('keeps only what the web app reads from a result', () => {
    const t = trimResult(RESULT);
    expect(t.pages[0]).toEqual({ width: 1000, height: 1400, unit: 'pixel', angle: 0, words: RESULT.pages[0].words, lines: RESULT.pages[0].lines });
    expect(trimResult({ pages: [] })).toBeNull();
    expect(trimResult(null)).toBeNull();
  });
});
