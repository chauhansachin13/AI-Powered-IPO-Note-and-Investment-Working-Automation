// Node implementation of the engine platform: PDF.js legacy build, @napi-rs/canvas
// rendering and Tesseract.js with language data served from the local repo.

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { createWorker, type Worker } from 'tesseract.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import type { OcrLayout, Platform, RenderedPage } from '../engine/platform';
import { type PageImages, type PageTile, pageImageScale, tileBoxes } from '../engine/ai/second';
import { setPlatform } from '../engine/platform';
import { tesseractToOcrPage } from '../engine/ocr/tesseractResult';
import { preprocessRgbaForOcr, thinRuleOptionsForWidth } from '../engine/ocr/preprocess';
import { OCR_BLOCK_SEG_MODE, OCR_LINE_SEG_MODE, OCR_PAGE_SEG_MODE, OCR_SPARSE_SEG_MODE } from '../engine/ocr/settings';
import { AZURE_JPEG_QUALITY, AZURE_MAX_IMAGE_BYTES, azureRead, azureReadToOcrPage, type AzureFetch } from '../engine/ocr/azureRead';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..', '..');
const LANG_PATH = path.join(REPO_ROOT, 'public', 'tessdata');

const workers = new Map<string, Promise<Worker>>();

/** The page segmentation mode in use; VERIIPO_OCR_PSM overrides it to compare modes on the same cases. */
export function ocrPageSegMode(): string {
  return process.env.VERIIPO_OCR_PSM || OCR_PAGE_SEG_MODE;
}

function workerFor(lang: string, layout: OcrLayout = 'page'): Promise<Worker> {
  const key = `${lang}|${layout}`;
  let w = workers.get(key);
  if (!w) {
    w = createWorker(lang, 1, { langPath: LANG_PATH, gzip: true, cacheMethod: 'none', logger: () => {} } as any).then(async (worker) => {
      const psm = layout === 'sparse' ? OCR_SPARSE_SEG_MODE : layout === 'block' ? OCR_BLOCK_SEG_MODE : layout === 'line' ? OCR_LINE_SEG_MODE : ocrPageSegMode();
      await worker.setParameters({ tessedit_pageseg_mode: psm as any });
      return worker;
    });
    workers.set(key, w);
  }
  return w;
}

/**
 * Cloud OCR for the command line: VERIIPO_OCR=azure with AZURE_DI_ENDPOINT and AZURE_DI_KEY set (the
 * key is read from the environment only and is never written anywhere). Used to measure the cloud
 * service on the same cases; without it every scanned page is read by Tesseract, as before.
 */
export function cloudOcrRequested(): boolean {
  return process.env.VERIIPO_OCR === 'azure';
}

async function toJpeg(png: Buffer): Promise<Uint8Array> {
  const img = await loadImage(png);
  const canvas = createCanvas(img.width, img.height);
  canvas.getContext('2d').drawImage(img, 0, 0);
  let q = Math.round(AZURE_JPEG_QUALITY * 100);
  let jpg = canvas.toBuffer('image/jpeg', q);
  while (jpg.length > AZURE_MAX_IMAGE_BYTES && q > 60) {
    q -= 6;
    jpg = canvas.toBuffer('image/jpeg', q);
  }
  return new Uint8Array(jpg);
}

async function azureCloudOcr(image: unknown) {
  const endpoint = process.env.AZURE_DI_ENDPOINT ?? '';
  const key = process.env.AZURE_DI_KEY ?? '';
  if (!endpoint || !key) throw new Error('AZURE_DI_ENDPOINT and AZURE_DI_KEY are not set');
  const result = await azureRead(fetch as unknown as AzureFetch, endpoint, key, await toJpeg(image as Buffer), 'image/jpeg');
  return azureReadToOcrPage(result);
}

export async function terminateOcr(): Promise<void> {
  for (const w of workers.values()) (await w).terminate();
  workers.clear();
}

/**
 * The page images of the second reading: a page rendered as for OCR (2,600 pixels wide, at a scale
 * between 1 and 4), cut into four overlapping tiles, each a JPEG. Only the files given can be
 * rendered; a page of any other document has no image.
 */
export function nodePageImages(files: { docId: string; abs: string }[]): PageImages {
  const open = new Map<string, Promise<any>>();
  const pf = nodePlatform();
  const doc = (docId: string) => {
    const f = files.find((x) => x.docId === docId);
    if (!f) return null;
    if (!open.has(docId)) open.set(docId, pf.pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(f.abs)), isEvalSupported: false, verbosity: 0, ...(pf.pdfjsOptions ?? {}) }).promise);
    return open.get(docId)!;
  };
  return async (docId, pageNo) => {
    const pdf = await doc(docId);
    if (!pdf || pageNo < 1 || pageNo > pdf.numPages) return [];
    const page = await pdf.getPage(pageNo);
    const at1 = page.getViewport({ scale: 1 });
    const rendered = await pf.renderPage(page, pageImageScale(at1.width, at1.height));
    const img = await loadImage(rendered.image as Buffer);
    return tileBoxes(rendered.width, rendered.height).map((b): PageTile => {
      const c = createCanvas(b.w, b.h);
      c.getContext('2d').drawImage(img, b.x, b.y, b.w, b.h, 0, 0, b.w, b.h);
      return { mediaType: 'image/jpeg', data: c.toBuffer('image/jpeg', 90).toString('base64') };
    });
  };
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
    async ocr(image: unknown, lang: string, opts) {
      let input = image as Buffer;
      if (opts?.preprocess === 'thin-rules') {
        const img = await loadImage(input);
        const canvas = createCanvas(img.width, img.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0);
        const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const cleaned = preprocessRgbaForOcr(id.data, canvas.width, canvas.height, thinRuleOptionsForWidth(canvas.width));
        const out = ctx.createImageData(canvas.width, canvas.height);
        out.data.set(cleaned);
        ctx.putImageData(out, 0, 0);
        input = canvas.toBuffer('image/png');
      }
      const worker = await workerFor(lang, opts?.layout);
      const res = await worker.recognize(input, {}, { text: true, blocks: true } as any);
      const d: any = res.data;
      // image size: derive from the largest word box when not provided
      return tesseractToOcrPage(d, 0, 0);
    },
    async keepRegions(image: unknown, boxes) {
      const img = await loadImage(image as Buffer);
      const canvas = createCanvas(img.width, img.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const b of boxes) {
        const x = Math.max(0, b.x0);
        const y = Math.max(0, b.y0);
        const w = Math.min(img.width, b.x1) - x;
        const h = Math.min(img.height, b.y1) - y;
        if (w > 0 && h > 0) ctx.drawImage(img, x, y, w, h, x, y, w, h);
      }
      return canvas.toBuffer('image/png');
    },
    async cutOut(image: unknown, box, zoom) {
      const img = await loadImage(image as Buffer);
      const x = Math.max(0, Math.floor(box.x0));
      const y = Math.max(0, Math.floor(box.y0));
      const w = Math.min(img.width, Math.ceil(box.x1)) - x;
      const h = Math.min(img.height, Math.ceil(box.y1)) - y;
      const canvas = createCanvas(Math.max(1, Math.round(w * zoom)) + 20, Math.max(1, Math.round(h * zoom)) + 20);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (w > 0 && h > 0) ctx.drawImage(img, x, y, w, h, 10, 10, Math.round(w * zoom), Math.round(h * zoom));
      return canvas.toBuffer('image/png');
    },
    ...(cloudOcrRequested() ? { cloudOcr: azureCloudOcr } : {}),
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
