// Browser implementation of the engine platform: PDF.js with its worker, canvas rendering,
// Tesseract.js OCR and pdfmake, all loaded from this site (no CDN).

import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { Platform, RenderedPage } from '../engine/platform';
import { setPlatform, hasPlatform } from '../engine/platform';
import { tesseractToOcrPage } from '../engine/ocr/tesseractResult';
import { OCR_PAGE_SEG_MODE } from '../engine/ocr/settings';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export const PDFJS_OPTIONS = {
  cMapUrl: '/pdfjs/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

const ocrWorkers = new Map<string, Promise<any>>();

async function ocrWorker(lang: string) {
  let w = ocrWorkers.get(lang);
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
      await worker.setParameters({ tessedit_pageseg_mode: OCR_PAGE_SEG_MODE as any });
      return worker;
    });
    ocrWorkers.set(lang, w);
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
    async ocr(image: unknown, lang: string) {
      const worker = await ocrWorker(lang);
      const res = await worker.recognize(image, {}, { text: true, blocks: true });
      return tesseractToOcrPage(res.data, 0, 0);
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
