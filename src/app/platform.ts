// Browser implementation of the engine platform: PDF.js with its worker, canvas rendering,
// Tesseract.js OCR and pdfmake, all loaded from this site (no CDN). Cloud OCR, when the analyst
// turns it on, goes through this site's own /api/ocr (see cloudOcr.ts).

import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { OcrLayout, Platform, RenderedPage } from '../engine/platform';
import { setPlatform, hasPlatform } from '../engine/platform';
import { tesseractToOcrPage } from '../engine/ocr/tesseractResult';
import { OCR_PAGE_SEG_MODE, OCR_SPARSE_SEG_MODE } from '../engine/ocr/settings';
import { canvasToJpeg, readPageInCloud } from './cloudOcr';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const PDFJS_OPTIONS = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

const ocrWorkers = new Map<string, Promise<any>>();

async function ocrWorker(lang: string, layout: OcrLayout = 'page') {
  const key = `${lang}|${layout}`;
  let w = ocrWorkers.get(key);
  if (!w) {
    w = import('tesseract.js').then(async ({ createWorker }) => {
      const worker = await createWorker(lang, 1, {
        workerPath: '/tesseract/worker.min.js',
        corePath: '/tesseract/',
        langPath: '/tessdata',
        gzip: true,
        cacheMethod: 'none',
        workerBlobURL: false,
        logger: () => {},
      } as any);
      await worker.setParameters({ tessedit_pageseg_mode: (layout === 'sparse' ? OCR_SPARSE_SEG_MODE : OCR_PAGE_SEG_MODE) as any });
      return worker;
    });
    ocrWorkers.set(key, w);
  }
  return w;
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
      const worker = await ocrWorker(lang, opts?.layout);
      const res = await worker.recognize(image, {}, { text: true, blocks: true });
      return tesseractToOcrPage(res.data, 0, 0);
    },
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
