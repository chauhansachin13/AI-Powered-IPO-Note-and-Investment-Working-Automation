// Several OCR workers side by side (ocr/pool.ts), and the pages they read put back in order.

import { describe, expect, it } from 'vitest';
import { OcrPool, ocrLanesFor, type OcrWorker } from '../src/engine/ocr/pool';
import { parsePdf } from '../src/engine/pdf/load';
import { setPlatform, type OcrPage, type Platform } from '../src/engine/platform';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Workers that note what they were asked, how many ran at once, and whether they were stopped. */
function fakeWorkers(fail: { start?: number; read?: string } = {}) {
  const seen = { started: 0, stopped: 0, running: 0, most: 0, modes: [] as string[], langs: [] as string[] };
  const start = async (lang: string): Promise<OcrWorker> => {
    seen.started++;
    seen.langs.push(lang);
    await wait(1);
    if (fail.start && seen.started <= fail.start) throw new Error('no worker');
    let mode = '';
    return {
      async setParameters(p: any) {
        mode = p.tessedit_pageseg_mode;
      },
      async recognize(image: any) {
        seen.most = Math.max(seen.most, ++seen.running);
        await wait(3);
        seen.running--;
        if (image === fail.read) throw new Error('unreadable');
        seen.modes.push(`${image}:${mode}`);
        return { data: `${image}:${mode}` };
      },
      async terminate() {
        seen.stopped++;
      },
    };
  };
  return { seen, start };
}

describe('OCR workers side by side', () => {
  it('starts no more workers than allowed, and gives each page its own reading', async () => {
    const { seen, start } = fakeWorkers();
    const pool = new OcrPool(start, 3);
    const got = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((p, i) => pool.read(p, 'eng', i % 2 ? 'sparse' : 'page')));
    expect(got).toEqual(['a:4', 'b:11', 'c:4', 'd:11', 'e:4', 'f:11', 'g:4']);
    expect(seen.started).toBe(3);
    expect(seen.most).toBe(3);
  });

  it('starts one worker where pages come one after another', async () => {
    const { seen, start } = fakeWorkers();
    const pool = new OcrPool(start, 4);
    for (const p of ['a', 'b', 'c']) await pool.read(p, 'eng');
    expect(seen.started).toBe(1);
  });

  it('goes on after a page that cannot be read and a worker that does not start', async () => {
    const read = fakeWorkers({ read: 'b' });
    const pool = new OcrPool(read.start, 1);
    const r = await Promise.allSettled(['a', 'b', 'c'].map((p) => pool.read(p, 'eng')));
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    const started = fakeWorkers({ start: 1 });
    const second = new OcrPool(started.start, 1);
    const s = await Promise.allSettled(['a', 'b', 'c'].map((p) => second.read(p, 'eng')));
    expect(s.map((x) => x.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  });

  it('stops every worker, one still reading once it is done', async () => {
    const { seen, start } = fakeWorkers();
    const pool = new OcrPool(start, 2);
    await Promise.all([pool.read('a', 'eng'), pool.read('b', 'eng')]);
    const last = pool.read('c', 'eng');
    await pool.terminate();
    await last;
    await wait(1);
    expect(seen.stopped).toBe(2);
  });

  it('keeps to the limit over all languages, stopping a free worker of one to start another', async () => {
    const { seen, start } = fakeWorkers();
    const pool = new OcrPool(start, 2);
    await Promise.all([pool.read('a', 'eng'), pool.read('b', 'eng')]);
    expect(await pool.read('c', 'hin')).toBe('c:4');
    expect(await Promise.all(['d', 'e', 'f'].map((p, i) => pool.read(p, i === 1 ? 'kan' : 'eng')))).toEqual(['d:4', 'e:4', 'f:4']);
    expect(seen.langs.slice(0, 3)).toEqual(['eng', 'eng', 'hin']);
    expect(seen.started - seen.stopped).toBeLessThanOrEqual(2);
    expect(seen.most).toBe(2);
  });

  it('stops its workers after a while with nothing to read, and starts again when asked', async () => {
    const { seen, start } = fakeWorkers();
    const pool = new OcrPool(start, 2, { idleMs: 10 });
    await pool.read('a', 'eng');
    await wait(40);
    expect(seen.stopped).toBe(1);
    expect(await pool.read('b', 'eng')).toBe('b:4');
  });

  it('reads half as many pages at once as there are threads, four at most, two with 8 GB of memory or less', () => {
    expect([undefined, 1, 2, 4, 8, 32].map((n) => ocrLanesFor(n, 16))).toEqual([1, 1, 1, 2, 4, 4]);
    expect(ocrLanesFor(8, 4)).toBe(2);
    expect(ocrLanesFor(8, 8)).toBe(2);
    expect(ocrLanesFor(8, undefined)).toBe(2);
  });
});

describe('a scanned document read by several workers', () => {
  const page = (n: number): OcrPage => {
    const words = [`Page`, `${n}`, `net`, `proceeds`].map((text, k) => ({ text, conf: 90, x0: 50 + k * 100, x1: 130 + k * 100, y0: 100, y1: 130 }));
    return { width: 600, height: 800, confidence: 90, text: words.map((w) => w.text).join(' '), lines: [{ text: '', conf: 90, x0: 50, x1: 430, y0: 100, y1: 130, words }] };
  };
  const scanned = (pages: number, lanes: number | undefined, broken?: number) => {
    const asked: string[] = [];
    const pf = {
      pdfjs: {
        getDocument: () => ({
          promise: Promise.resolve({
            numPages: pages,
            getOutline: async () => null,
            getPage: async (n: number) => ({ n, getViewport: () => ({ width: 600, height: 800 }), getTextContent: async () => ({ items: [] }) }),
          }),
        }),
      },
      renderPage: async (p: any) => ({ image: p.n, width: 600, height: 800 }),
      ocr: async (n: any, _lang: string, opts: any) => {
        asked.push(`${n}${opts?.layout === 'sparse' ? 's' : ''}`);
        await wait(8 - n); // later pages are finished first
        if (n === broken) throw new Error('unreadable');
        return page(n);
      },
      ...(lanes ? { ocrLanes: lanes } : {}),
    } as unknown as Platform;
    setPlatform(pf);
    return asked;
  };

  it('gives the same document as one worker, in page order, with progress that only goes up', async () => {
    scanned(6, undefined, 3);
    const one = await parsePdf('d', new Uint8Array(8), { ocr: 'auto' });
    scanned(6, 4, 3);
    const done: number[] = [];
    const four = await parsePdf('d', new Uint8Array(8), { ocr: 'auto', onProgress: (n) => done.push(n) });
    expect(four).toEqual(one);
    expect(four.pages.map((p) => p.pageNo)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(four.pages[4].text).toContain('Page 5');
    expect(four.warnings).toEqual(['OCR failed on page 3: unreadable']);
    expect(done).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('reads a single page both ways at once, and once only where that is asked for', async () => {
    const asked = scanned(1, 4);
    await parsePdf('d', new Uint8Array(8), { ocr: 'auto' });
    expect(asked).toEqual(['1s', '1']);
    const once = scanned(1, 4);
    await parsePdf('d', new Uint8Array(8), { ocr: 'auto', ocrTwice: false });
    expect(once).toEqual(['1']);
  });
});
