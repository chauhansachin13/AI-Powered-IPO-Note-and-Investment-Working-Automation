// Browser implementation of the engine platform: PDF.js with its worker, canvas rendering,
// Tesseract.js OCR and pdfmake, all loaded from this site (no CDN). Cloud OCR, when the analyst
// turns it on, goes through this site's own /api/ocr (see cloudOcr.ts).

import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Platform, RenderedPage } from '../engine/platform';
import { setPlatform, hasPlatform } from '../engine/platform';
import { tesseractToOcrPage } from '../engine/ocr/tesseractResult';
import { OcrPool, ocrLanesFor, type OcrWorker } from '../engine/ocr/pool';
import { preprocessRgbaForOcr, thinRuleOptionsForWidth } from '../engine/ocr/preprocess';
import { canvasToJpeg, readPageInCloud } from './cloudOcr';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const PDFJS_OPTIONS = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

const ocrLanes = () => ocrLanesFor(navigator.hardwareConcurrency, (navigator as { deviceMemory?: number }).deviceMemory);

let ocrPool: OcrPool | undefined;

/** One worker more than the pages read at once, for the second reading in another language (ocr/rupee.ts). */
function pool(): OcrPool {
  ocrPool ??= new OcrPool(
    async (lang) => {
      const { createWorker } = await import('tesseract.js');
      return (await createWorker(lang, 1, {
        workerPath: '/tesseract/worker.min.js',
        corePath: '/tesseract/',
        langPath: '/tessdata',
        gzip: true,
        cacheMethod: 'none',
        workerBlobURL: false,
        logger: () => {},
      } as any)) as unknown as OcrWorker;
    },
    ocrLanes() + 1,
    { idleMs: 20_000 },
  );
  return ocrPool;
}

export function browserPlatform(): Platform {
  return {
    pdfjs,
    pdfjsOptions: PDFJS_OPTIONS,
    async renderPage(page: any, scale: number): Promise<RenderedPage> {
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
      return { image: canvas, width: canvas.width, height: canvas.height };
    },
    async ocr(image: unknown, lang: string, opts) {
      let input: unknown = image;
      if (opts?.preprocess === 'thin-rules') {
        const src = image as HTMLCanvasElement;
        const canvas = document.createElement('canvas');
        canvas.width = src.width;
        canvas.height = src.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(src, 0, 0);
        const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const cleaned = preprocessRgbaForOcr(id.data, canvas.width, canvas.height, thinRuleOptionsForWidth(canvas.width));
        const out = ctx.createImageData(canvas.width, canvas.height);
        out.data.set(cleaned);
        ctx.putImageData(out, 0, 0);
        input = canvas;
      }
      return tesseractToOcrPage(await pool().read(input, lang, opts?.layout), 0, 0);
    },
    ocrLanes: ocrLanes(),
    async keepRegions(image: unknown, boxes) {
      const src = image as HTMLCanvasElement;
      const canvas = document.createElement('canvas');
      canvas.width = src.width;
      canvas.height = src.height;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const b of boxes) {
        const x = Math.max(0, b.x0);
        const y = Math.max(0, b.y0);
        const w = Math.min(src.width, b.x1) - x;
        const h = Math.min(src.height, b.y1) - y;
        if (w > 0 && h > 0) ctx.drawImage(src, x, y, w, h, x, y, w, h);
      }
      return canvas;
    },
    async cutOut(image: unknown, box, zoom) {
      const src = image as HTMLCanvasElement;
      const x = Math.max(0, Math.floor(box.x0));
      const y = Math.max(0, Math.floor(box.y0));
      const w = Math.min(src.width, Math.ceil(box.x1)) - x;
      const h = Math.min(src.height, Math.ceil(box.y1)) - y;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * zoom)) + 20;
      canvas.height = Math.max(1, Math.round(h * zoom)) + 20;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (w > 0 && h > 0) ctx.drawImage(src, x, y, w, h, 10, 10, Math.round(w * zoom), Math.round(h * zoom));
      return canvas;
    },
    // used only when the analyst has turned cloud OCR on, and then only for public documents
    async cloudOcr(image: unknown) {
      return readPageInCloud(await canvasToJpeg(image as HTMLCanvasElement), 'image/jpeg');
    },
    async renderPdf(dd: object): Promise<Uint8Array> {
      const mod: any = await import('pdfmake/build/pdfmake');
      const pdfMake = mod.default ?? mod;
      const fonts: any = await import('pdfmake/build/vfs_fonts');
      const vfs = fonts.default?.vfs ?? fonts.default ?? fonts.vfs ?? fonts;
      if (typeof pdfMake.addVirtualFileSystem === 'function') pdfMake.addVirtualFileSystem(vfs);
      else pdfMake.vfs = vfs;
      const blob: Blob = await pdfMake.createPdf(dd).getBlob();
      return new Uint8Array(await blob.arrayBuffer());
    },
    log: (m) => console.info(m),
  };
}

export function ensurePlatform() {
  if (!hasPlatform()) setPlatform(browserPlatform());
}
