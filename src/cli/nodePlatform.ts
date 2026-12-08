// Node implementation of the engine platform: PDF.js legacy build, @napi-rs/canvas
// rendering and Tesseract.js with language data served from the local repo.

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas } from '@napi-rs/canvas';
import { createWorker, type Worker } from 'tesseract.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Platform, RenderedPage } from '../engine/platform';
import { setPlatform } from '../engine/platform';
import { tesseractToOcrPage } from '../engine/ocr/tesseractResult';
import { OCR_PAGE_SEG_MODE } from '../engine/ocr/settings';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..', '..');
const LANG_PATH = path.join(REPO_ROOT, 'public', 'tessdata');

const workers = new Map<string, Promise<Worker>>();

/** The page segmentation mode in use; VERIIPO_OCR_PSM overrides it to compare modes on the same cases. */
export function ocrPageSegMode(): string {
  return process.env.VERIIPO_OCR_PSM || OCR_PAGE_SEG_MODE;
}

function workerFor(lang: string): Promise<Worker> {
  let w = workers.get(lang);
  if (!w) {
    w = createWorker(lang, 1, { langPath: LANG_PATH, gzip: true, cacheMethod: 'none', logger: () => {} } as any).then(async (worker) => {
      await worker.setParameters({ tessedit_pageseg_mode: ocrPageSegMode() as any });
      return worker;
    });
    workers.set(lang, w);
  }
  return w;
}

export async function terminateOcr(): Promise<void> {
  for (const w of workers.values()) (await w).terminate();
  workers.clear();
}

export function nodePlatform(): Platform {
  return {
    pdfjs,
    // The same assets the browser loads from /pdfjs/: without wasmUrl, PDF.js cannot decode JBIG2
    // or JPEG 2000 images, so a scan stored that way renders blank and OCR reads nothing useful.
    pdfjsOptions: {
      standardFontDataUrl: path.join(REPO_ROOT, 'node_modules', 'pdfjs-dist', 'standard_fonts') + path.sep,
      cMapUrl: path.join(REPO_ROOT, 'node_modules', 'pdfjs-dist', 'cmaps') + path.sep,
      cMapPacked: true,
      wasmUrl: path.join(REPO_ROOT, 'node_modules', 'pdfjs-dist', 'wasm') + path.sep,
      iccUrl: path.join(REPO_ROOT, 'node_modules', 'pdfjs-dist', 'iccs') + path.sep,
      useSystemFonts: false,
    },
    async renderPage(page: any, scale: number): Promise<RenderedPage> {
      const vp = page.getViewport({ scale });
      const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx as any, viewport: vp, canvas: canvas as any }).promise;
      return { image: canvas.toBuffer('image/png'), width: canvas.width, height: canvas.height };
    },
    async ocr(image: unknown, lang: string) {
      const worker = await workerFor(lang);
      const res = await worker.recognize(image as Buffer, {}, { text: true, blocks: true } as any);
      const d: any = res.data;
      // image size: derive from the largest word box when not provided
      return tesseractToOcrPage(d, 0, 0);
    },
    async renderPdf(dd: object): Promise<Uint8Array> {
      const mod: any = await import('pdfmake');
      const pdfmake = mod.default ?? mod;
      const fontDir = path.join(REPO_ROOT, 'node_modules', 'pdfmake', 'fonts', 'Roboto');
      pdfmake.setUrlAccessPolicy(() => false);
      if (typeof pdfmake.setLocalAccessPolicy === 'function') pdfmake.setLocalAccessPolicy((p: string) => path.resolve(p).startsWith(fontDir));
      pdfmake.fonts = {
        Roboto: {
          normal: path.join(fontDir, 'Roboto-Regular.ttf'),
          bold: path.join(fontDir, 'Roboto-Medium.ttf'),
          italics: path.join(fontDir, 'Roboto-Italic.ttf'),
          bolditalics: path.join(fontDir, 'Roboto-MediumItalic.ttf'),
        },
      };
      const buf = await pdfmake.createPdf(dd).getBuffer();
      return new Uint8Array(buf);
    },
    log: (m) => console.error(m),
  };
}

export function useNodePlatform(): Platform {
  const p = nodePlatform();
  setPlatform(p);
  return p;
}
