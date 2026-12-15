// Cloud OCR (Azure Document Intelligence, Read): the result adapter, the call that waits for the
// result, and the rules on when a page may be sent: only when asked for, only for a PUBLIC
// document, and with the OCR in the application as the fallback.

import { describe, expect, it } from 'vitest';
import { CLOUD_OCR_PATH, canvasToJpeg, cloudOcrAvailable, readPageInCloud } from '../src/app/cloudOcr';
import { azureAnalyzeUrl, azureRead, azureReadToOcrPage, type AzureFetch } from '../src/engine/ocr/azureRead';
import { setPlatform, type OcrPage, type Platform } from '../src/engine/platform';
import { parsePdf } from '../src/engine/pdf/load';
import { cloudOcrAllowed, parseDocument } from '../src/engine/ingest/parse';
import { registerDocument } from '../src/engine/ingest/registry';

const poly = (x0: number, y0: number, x1: number, y1: number) => [x0, y0, x1, y0, x1, y1, x0, y1];

// "Price Band: ₹105 to ₹111" on one line and "1,25,000" on the next, as the service returns them
const RESULT = {
  apiVersion: '2024-11-30',
  modelId: 'prebuilt-read',
  pages: [
    {
      pageNumber: 1,
      width: 2600,
      height: 3600,
      unit: 'pixel',
      angle: 0.1,
      words: [
        { content: 'Price', polygon: poly(100, 200, 180, 230), confidence: 0.995, span: { offset: 0, length: 5 } },
        { content: 'Band:', polygon: poly(190, 200, 270, 230), confidence: 0.99, span: { offset: 6, length: 5 } },
        { content: '₹105', polygon: poly(280, 200, 360, 230), confidence: 0.98, span: { offset: 12, length: 4 } },
        { content: 'to', polygon: poly(370, 200, 400, 230), confidence: 0.99, span: { offset: 17, length: 2 } },
        { content: '₹111', polygon: poly(410, 200, 490, 230), confidence: 0.62, span: { offset: 20, length: 4 } },
        { content: '1,25,000', polygon: poly(100, 300, 240, 330), confidence: 0.97, span: { offset: 25, length: 8 } },
        { content: 'stray', polygon: poly(900, 900, 980, 930), confidence: 0.5, span: { offset: 40, length: 5 } },
      ],
      lines: [
        { content: 'Price Band: ₹105 to ₹111', polygon: poly(100, 200, 490, 230), spans: [{ offset: 0, length: 24 }] },
        { content: '1,25,000', polygon: poly(100, 300, 240, 330), spans: [{ offset: 25, length: 8 }] },
      ],
    },
  ],
};

describe('cloud OCR: the Read result as an OCR page', () => {
  it('keeps the lines, the words, their boxes in pixels and the rupee sign', () => {
    const p = azureReadToOcrPage(RESULT);
    expect(p.engine).toBe('cloud');
    expect([p.width, p.height]).toEqual([2600, 3600]);
    expect(p.lines.map((l) => l.text)).toEqual(['Price Band: ₹105 to ₹111', '1,25,000', 'stray']);
    expect(p.lines[0].words.map((w) => w.text)).toEqual(['Price', 'Band:', '₹105', 'to', '₹111']);
    expect(p.lines[0].words[2]).toEqual({ text: '₹105', conf: 98, x0: 280, y0: 200, x1: 360, y1: 230 });
    expect(p.text).toBe('Price Band: ₹105 to ₹111\n1,25,000\nstray');
  });

  it('puts confidence on the 0 to 100 scale the engine uses', () => {
    const p = azureReadToOcrPage(RESULT);
    expect(p.lines[0].words.map((w) => w.conf)).toEqual([100, 99, 98, 99, 62]);
    expect(p.lines[0].conf).toBe(92); // mean of the five words, rounded
    expect(p.confidence).toBe(Math.round((100 + 99 + 98 + 99 + 62 + 97 + 50) / 7));
  });

  it('keeps a word the service put in no line, as a line of its own', () => {
    const p = azureReadToOcrPage(RESULT);
    expect(p.lines[2]).toMatchObject({ text: 'stray', conf: 50, x0: 900, y0: 900, x1: 980, y1: 930 });
  });

  it('refuses a result with no page, and one not measured in pixels', () => {
    expect(() => azureReadToOcrPage({ pages: [] })).toThrow(/no page/);
    expect(() => azureReadToOcrPage(null)).toThrow(/no page/);
    expect(() => azureReadToOcrPage({ pages: [{ unit: 'inch', words: [], lines: [] }] })).toThrow(/inch/);
  });

  it('drops a word without a usable box or text', () => {
    const p = azureReadToOcrPage({ pages: [{ unit: 'pixel', width: 10, height: 10, words: [{ content: 'a', polygon: [1, 2, 3], span: { offset: 0, length: 1 } }, { content: '  ', polygon: poly(0, 0, 5, 5), span: { offset: 2, length: 2 } }], lines: [] }] });
    expect(p.lines).toEqual([]);
    expect(p.confidence).toBe(0);
  });
});

type Step = { status: number; headers?: Record<string, string>; body?: any };
function scripted(steps: Step[]) {
  const calls: { url: string; method: string; headers: Record<string, string>; bytes: number }[] = [];
  const f: AzureFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, bytes: init.body?.byteLength ?? 0 });
    const s = steps.shift();
    if (!s) throw new Error('no scripted reply left');
    return { status: s.status, headers: { get: (n: string) => s.headers?.[n.toLowerCase()] ?? null }, json: async () => s.body, text: async () => JSON.stringify(s.body ?? '') };
  };
  return { f, calls };
}
const noWait = { sleep: async () => {}, pollMs: 0 };
const OP = 'https://res.example/documentintelligence/documentModels/prebuilt-read/analyzeResults/abc?api-version=2024-11-30';

describe('cloud OCR: sending a page and waiting for the result', () => {
  it('builds the analyze address from the endpoint, with or without a trailing slash', () => {
    const want = 'https://res.example/documentintelligence/documentModels/prebuilt-read:analyze?api-version=2024-11-30';
    expect(azureAnalyzeUrl('https://res.example/')).toBe(want);
    expect(azureAnalyzeUrl('https://res.example')).toBe(want);
  });

  it('posts the image with the key, then asks for the result until it has succeeded', async () => {
    const { f, calls } = scripted([
      { status: 202, headers: { 'operation-location': OP } },
      { status: 200, body: { status: 'running' } },
      { status: 200, body: { status: 'succeeded', analyzeResult: RESULT } },
    ]);
    const r = await azureRead(f, 'https://res.example/', 'k', new Uint8Array(1000), 'image/jpeg', noWait);
    expect(r.pages?.[0].words?.length).toBe(7);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'GET', 'GET']);
    expect(calls[0]).toMatchObject({ url: azureAnalyzeUrl('https://res.example/'), bytes: 1000, headers: { 'Ocp-Apim-Subscription-Key': 'k', 'Content-Type': 'image/jpeg' } });
    expect(calls[1].url).toBe(OP);
  });

  it('waits out one refusal for rate, on the post and on the result', async () => {
    const { f, calls } = scripted([
      { status: 429, headers: { 'retry-after': '1' } },
      { status: 202, headers: { 'operation-location': OP } },
      { status: 429 },
      { status: 200, body: { status: 'succeeded', analyzeResult: RESULT } },
    ]);
    await azureRead(f, 'https://res.example', 'k', new Uint8Array(10), 'image/png', noWait);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'POST', 'GET', 'GET']);
  });

  it('fails with the reason when the service refuses, fails or gives no address', async () => {
    await expect(azureRead(scripted([{ status: 401 }]).f, 'https://res.example', 'k', new Uint8Array(10), 'image/jpeg', noWait)).rejects.toThrow(/HTTP 401/);
    await expect(azureRead(scripted([{ status: 429 }, { status: 429 }]).f, 'https://res.example', 'k', new Uint8Array(10), 'image/jpeg', noWait)).rejects.toThrow(/HTTP 429/);
    await expect(azureRead(scripted([{ status: 202 }]).f, 'https://res.example', 'k', new Uint8Array(10), 'image/jpeg', noWait)).rejects.toThrow(/no address/);
    await expect(azureRead(scripted([{ status: 202, headers: { 'operation-location': OP } }, { status: 200, body: { status: 'failed', error: { message: 'bad image' } } }]).f, 'https://res.example', 'k', new Uint8Array(10), 'image/jpeg', noWait)).rejects.toThrow(/bad image/);
  });

  it('sends nothing without an endpoint and key, or for an image over 4 MB', async () => {
    const a = scripted([]);
    await expect(azureRead(a.f, '', '', new Uint8Array(10), 'image/jpeg', noWait)).rejects.toThrow(/not set up/);
    await expect(azureRead(a.f, 'https://res.example', 'k', new Uint8Array(4_000_001), 'image/jpeg', noWait)).rejects.toThrow(/over the 4 MB/);
    expect(a.calls.length).toBe(0);
  });

  it('gives up when the result does not come in time', async () => {
    const { f } = scripted([{ status: 202, headers: { 'operation-location': OP } }]);
    await expect(azureRead(f, 'https://res.example', 'k', new Uint8Array(10), 'image/jpeg', { ...noWait, timeoutMs: -1 })).rejects.toThrow(/in time/);
  });
});

// A one-page "scanned" PDF for the page loader: no text layer, so the page needs OCR.
function fakePlatform(opts: { cloud?: 'ok' | 'fails' | 'absent' }) {
  const seen = { local: 0, cloud: 0 };
  const word = (text: string, x0: number): OcrPage['lines'][number]['words'][number] => ({ text, conf: 90, x0, y0: 100, x1: x0 + 80, y1: 130 });
  const pageOf = (engine: 'local' | 'cloud', texts: string[]): OcrPage => ({ width: 1000, height: 1400, confidence: 90, text: texts.join(' '), lines: [{ text: texts.join(' '), conf: 90, x0: 100, y0: 100, x1: 900, y1: 130, words: texts.map((t, i) => word(t, 100 + i * 120)) }], engine });
  const p: Platform = {
    pdfjs: {
      getDocument: () => ({
        promise: Promise.resolve({
          numPages: 1,
          getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 500 * scale, height: 700 * scale }), getTextContent: async () => ({ items: [] }) }),
        }),
      }),
    },
    renderPage: async () => ({ image: new Uint8Array(4), width: 1000, height: 1400 }),
    // a page read by the OCR in the application; its second reading in sparse-text mode (ocr/agree.ts) is not counted
    ocr: async (_image: unknown, _lang: string, o?: { layout?: string }) => {
      if (!o?.layout) seen.local++;
      return pageOf('local', ['PRICE', 'BAND', '3105', 'TO', '3111']);
    },
  };
  if (opts.cloud !== 'absent')
    p.cloudOcr = async () => {
      seen.cloud++;
      if (opts.cloud === 'fails') throw new Error('HTTP 503');
      return pageOf('cloud', ['PRICE', 'BAND', '₹105', 'TO', '₹111']);
    };
  setPlatform(p);
  return seen;
}

describe('cloud OCR: when a scanned page is sent', () => {
  it('is not used unless asked for', async () => {
    const seen = fakePlatform({ cloud: 'ok' });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto' });
    expect(seen).toEqual({ local: 1, cloud: 0 });
    expect(d.pages[0]).toMatchObject({ source: 'ocr', ocrEngine: 'local' });
    expect(d.pages[0].text).toContain('3105');
  });

  it('reads the page with the cloud service when asked for', async () => {
    const seen = fakePlatform({ cloud: 'ok' });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto', ocrEngine: 'cloud' });
    expect(seen).toEqual({ local: 0, cloud: 1 });
    expect(d.pages[0]).toMatchObject({ source: 'ocr', ocrEngine: 'cloud' });
    expect(d.pages[0].text).toContain('₹105');
    expect(d.warnings).toEqual([]);
  });

  it('falls back to the OCR in the application when the cloud call fails, and says so', async () => {
    const seen = fakePlatform({ cloud: 'fails' });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto', ocrEngine: 'cloud' });
    expect(seen).toEqual({ local: 1, cloud: 1 });
    expect(d.pages[0]).toMatchObject({ source: 'ocr', ocrEngine: 'local' });
    expect(d.warnings).toEqual(['Cloud OCR failed on page 1 (HTTP 503); the page was read by the OCR in the application instead.']);
  });

  it('reads the page in the application when the platform has no cloud OCR', async () => {
    const seen = fakePlatform({ cloud: 'absent' });
    const d = await parsePdf('d1', new Uint8Array(8), { ocr: 'auto', ocrEngine: 'cloud' });
    expect(seen).toEqual({ local: 1, cloud: 0 });
    expect(d.pages[0].ocrEngine).toBe('local');
    expect(d.warnings).toEqual([]);
  });

  it('applies to a PUBLIC document only: a page of an internal one is never sent', async () => {
    expect(cloudOcrAllowed({ confidentiality: 'PUBLIC' }, { cloudOcr: true })).toBe(true);
    expect(cloudOcrAllowed({ confidentiality: 'PUBLIC' }, {})).toBe(false);
    for (const c of ['INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'] as const) expect(cloudOcrAllowed({ confidentiality: c }, { cloudOcr: true })).toBe(false);

    const bytes = new TextEncoder().encode('%PDF-1.4 stand-in');
    const pub = await registerDocument({ fileName: 'Anchor Intimation Letter.pdf', bytes, docType: 'ANCHOR_ALLOCATION', ingestedBy: 'u-test' });
    expect(pub.confidentiality).toBe('PUBLIC');
    let seen = fakePlatform({ cloud: 'ok' });
    const sent = await parseDocument(pub, bytes, { cloudOcr: true });
    expect(seen).toEqual({ local: 0, cloud: 1 });
    // what left the application is on the record with the document
    expect(sent.warnings).toEqual(['Page 1 was read by Azure Document Intelligence (Read), a cloud OCR service: the page image was sent to it. The document is classed PUBLIC.']);
    expect(pub.ocrPages).toEqual([1]);
    expect(pub.cloudOcrPages).toEqual([1]);

    const internal = await registerDocument({ fileName: 'Investment Policy.pdf', bytes, docType: 'INVESTMENT_POLICY', ingestedBy: 'u-test' });
    expect(internal.confidentiality).not.toBe('PUBLIC');
    seen = fakePlatform({ cloud: 'ok' });
    const kept = await parseDocument(internal, bytes, { cloudOcr: true });
    expect(seen).toEqual({ local: 1, cloud: 0 });
    expect(kept.warnings.filter((w) => /cloud/i.test(w))).toEqual([]);
    expect(internal.ocrPages).toEqual([1]);
    expect(internal.cloudOcrPages).toBeUndefined();
  });

  it('keeps the note on the OCR language only for pages the application read', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 stand-in');
    const doc = await registerDocument({ fileName: 'Jansatta Hindi price band.pdf', bytes, docType: 'PRICE_BAND_AD', ingestedBy: 'u-test' });
    fakePlatform({ cloud: 'ok' });
    const cloud = await parseDocument(doc, bytes, { cloudOcr: true });
    expect(cloud.warnings.filter((w) => /Hindi edition/.test(w))).toEqual([]);
    fakePlatform({ cloud: 'ok' });
    const local = await parseDocument(doc, bytes, {});
    expect(local.warnings.filter((w) => /Hindi edition/.test(w)).length).toBe(1);
    expect(doc.cloudOcrPages).toBeUndefined();
  });
});

// The web app's side: it asks this site's own /api/ocr, never the service itself.
describe('cloud OCR in the web app', () => {
  type Reply = { ok: boolean; status: number; type?: string; body?: unknown; bad?: boolean };
  const site = (reply: Reply | 'down') => {
    const calls: { url: string; method?: string; headers?: Record<string, string>; body?: unknown }[] = [];
    const fetchFn = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: unknown }) => {
      calls.push({ url, ...init });
      if (reply === 'down') throw new Error('offline');
      return {
        ok: reply.ok,
        status: reply.status,
        headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? (reply.type ?? 'application/json') : null) },
        json: async () => {
          if (reply.bad) throw new Error('not JSON');
          return reply.body;
        },
      };
    };
    return { fetchFn, calls };
  };
  const RESULT = { pages: [{ width: 1000, height: 1400, unit: 'pixel', words: [{ content: '₹105', polygon: [10, 10, 60, 10, 60, 30, 10, 30], confidence: 0.98, span: { offset: 0, length: 4 } }], lines: [{ content: '₹105', polygon: [10, 10, 60, 10, 60, 30, 10, 30], spans: [{ offset: 0, length: 4 }] }] }] };

  it('offers the switch only where the site answers that cloud OCR is set up', async () => {
    expect(await cloudOcrAvailable(site({ ok: true, status: 200, body: { available: true } }).fetchFn)).toBe(true);
    expect(await cloudOcrAvailable(site({ ok: true, status: 200, body: { available: false } }).fetchFn)).toBe(false);
    // a static host answers any address with the application page
    expect(await cloudOcrAvailable(site({ ok: true, status: 200, type: 'text/html; charset=utf-8', bad: true }).fetchFn)).toBe(false);
    expect(await cloudOcrAvailable(site({ ok: false, status: 404, type: 'text/html' }).fetchFn)).toBe(false);
    expect(await cloudOcrAvailable(site({ ok: true, status: 200, bad: true }).fetchFn)).toBe(false);
    expect(await cloudOcrAvailable(site('down').fetchFn)).toBe(false);
    const s = site({ ok: true, status: 200, body: { available: true } });
    await cloudOcrAvailable(s.fetchFn);
    expect(s.calls).toEqual([{ url: CLOUD_OCR_PATH, method: 'GET', headers: { Accept: 'application/json' } }]);
  });

  it('sends the page image to its own site and reads the answer as an OCR page', async () => {
    const s = site({ ok: true, status: 200, body: { result: RESULT } });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const page = await readPageInCloud(jpeg, 'image/jpeg', s.fetchFn);
    expect(s.calls).toEqual([{ url: '/api/ocr', method: 'POST', headers: { 'Content-Type': 'image/jpeg', Accept: 'application/json' }, body: jpeg }]);
    expect(page.engine).toBe('cloud');
    expect(page.lines[0].words[0]).toMatchObject({ text: '₹105', conf: 98 });
  });

  it('gives the reason when the page is not read, so the application reads it instead', async () => {
    const img = new Uint8Array([0xff, 0xd8, 0xff]);
    await expect(readPageInCloud(img, 'image/jpeg', site({ ok: false, status: 429, body: { error: 'too many pages in a minute' } }).fetchFn)).rejects.toThrow('too many pages in a minute');
    await expect(readPageInCloud(img, 'image/jpeg', site({ ok: false, status: 502, type: 'text/html', bad: true }).fetchFn)).rejects.toThrow('the cloud OCR of this site answered 502');
    await expect(readPageInCloud(img, 'image/jpeg', site({ ok: true, status: 200, body: {} }).fetchFn)).rejects.toThrow('sent no result');
    await expect(readPageInCloud(img, 'image/jpeg', site('down').fetchFn)).rejects.toThrow('could not be reached');
    await expect(readPageInCloud(img, 'image/jpeg', site({ ok: true, status: 200, body: { result: { pages: [] } } }).fetchFn)).rejects.toThrow();
  });

  it('lowers the JPEG quality until the page fits the size the service takes', async () => {
    const asked: number[] = [];
    const canvas = (sizeAt: (q: number) => number | null) => ({
      toBlob(cb: (b: Blob | null) => void, type: string, q: number) {
        asked.push(Math.round(q * 100));
        expect(type).toBe('image/jpeg');
        const n = sizeAt(q);
        cb(n === null ? null : ({ size: n } as Blob));
      },
    });
    expect((await canvasToJpeg(canvas(() => 1_000_000))).size).toBe(1_000_000);
    expect(asked).toEqual([92]);
    asked.length = 0;
    // too large at 92 and 86, fits at 80
    expect((await canvasToJpeg(canvas((q) => (q > 0.83 ? 5_000_000 : 3_500_000)))).size).toBe(3_500_000);
    expect(asked).toEqual([92, 86, 80]);
    asked.length = 0;
    await expect(canvasToJpeg(canvas(() => 6_000_000))).rejects.toThrow('too large for cloud OCR (6.0 MB)');
    expect(asked).toEqual([92, 86, 80, 74, 68, 62]);
    await expect(canvasToJpeg(canvas(() => null))).rejects.toThrow('could not be made');
  });
});

