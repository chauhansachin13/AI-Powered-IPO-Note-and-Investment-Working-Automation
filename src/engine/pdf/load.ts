// Load a PDF into the ParsedDocument model: text layer via PDF.js, OCR for scanned pages.

import type { Line, ParsedDocument, ParsedPage } from '../types';
import { platform, OcrPage } from '../platform';
import { buildLines, detectPrintedPage, itemsFromPdfjs, linesToText, RawItem } from './layout';
import { assignSections } from './sections';

export interface PdfParseOptions {
  /** 'auto' runs OCR on pages without a usable text layer. */
  ocr: 'auto' | 'force' | 'off';
  ocrLang?: string; // e.g. 'eng' or 'eng+hin'
  /** Target width in pixels for the OCR render. */
  ocrTargetWidth?: number;
  maxPages?: number;
  onProgress?: (done: number, total: number, phase: 'text' | 'ocr') => void;
}

const MIN_TEXT_CHARS = 60;

function meaningfulChars(s: string): number {
  return (s.match(/[A-Za-z0-9ऀ-ॿ]/g) || []).length;
}

/** Garbled text layers (custom font encodings) come back as replacement characters. */
function isGarbled(s: string): boolean {
  const bad = (s.match(/[�\u0000-\u0008]/g) || []).length;
  return bad > 10 && bad > meaningfulChars(s) * 0.3;
}

/**
 * A text layer too thin to read the page from: few letters and digits once a run of one repeated
 * character counts once (a scanned newspaper page whose text layer is its masthead and a line of
 * "bbbb…"), or garbled. Such a page is read by OCR.
 */
export function textLayerNeedsOcr(text: string): boolean {
  return meaningfulChars(text.replace(/(.)\1{4,}/g, '$1')) < MIN_TEXT_CHARS || isGarbled(text);
}

export async function parsePdf(docId: string, bytes: Uint8Array, opts: PdfParseOptions): Promise<ParsedDocument> {
  const pf = platform();
  const data = new Uint8Array(bytes); // PDF.js may detach the buffer
  const task = pf.pdfjs.getDocument({ data, isEvalSupported: false, verbosity: 0, ...(pf.pdfjsOptions ?? {}) });
  const pdf = await task.promise;
  const total = Math.min(pdf.numPages, opts.maxPages ?? pdf.numPages);
  const pages: ParsedPage[] = [];
  const warnings: string[] = [];
  for (let i = 1; i <= total; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const raw = itemsFromPdfjs(tc.items);
    let lines = buildLines(raw);
    let text = linesToText(lines);
    let source: 'text' | 'ocr' = 'text';
    let ocrConfidence: number | undefined;
    const needsOcr = opts.ocr === 'force' || (opts.ocr === 'auto' && textLayerNeedsOcr(text));
    if (needsOcr && opts.ocr !== 'off') {
      try {
        const target = opts.ocrTargetWidth ?? 2600;
        const scale = Math.max(1, Math.min(4, target / vp.width));
        const rendered = await pf.renderPage(page, scale);
        const res = await pf.ocr(rendered.image, opts.ocrLang ?? 'eng');
        lines = ocrToLines(res, scale, vp.height);
        text = linesToText(lines);
        source = 'ocr';
        ocrConfidence = res.confidence;
      } catch (e) {
        warnings.push(`OCR failed on page ${i}: ${(e as Error).message}`);
      }
      opts.onProgress?.(i, total, 'ocr');
    } else {
      opts.onProgress?.(i, total, 'text');
    }
    pages.push({
      pageNo: i,
      printedPage: detectPrintedPage(lines, vp.height),
      width: vp.width,
      height: vp.height,
      lines,
      text,
      source,
      ocrConfidence,
    });
    page.cleanup?.();
  }
  await pdf.destroy?.();
  const { printedPageIndex, sections } = assignSections(pages);
  return { docId, pages, printedPageIndex, sections, warnings };
}

/** Page skew from Tesseract's own line grouping: median least-squares slope of word bottoms. */
export function estimateSkew(res: OcrPage): number {
  const slopes: number[] = [];
  for (const ln of res.lines) {
    const ws = ln.words.filter((w) => w.text.trim().length > 1);
    if (ws.length < 4) continue;
    const xs = ws.map((w) => (w.x0 + w.x1) / 2);
    const ys = ws.map((w) => w.y1);
    const span = Math.max(...xs) - Math.min(...xs);
    if (span < 150) continue;
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0;
    let den = 0;
    for (let i = 0; i < xs.length; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) ** 2;
    }
    if (den > 0) slopes.push(num / den);
  }
  if (slopes.length < 3) return 0;
  slopes.sort((a, b) => a - b);
  const m = slopes[Math.floor(slopes.length / 2)];
  return Math.abs(m) > 0.0004 && Math.abs(m) < 0.06 ? m : 0;
}

/** Convert OCR words (pixels, top-left origin) to PDF-space lines and cells, correcting skew. */
export function ocrToLines(res: OcrPage, scale: number, pageHeightPt: number): Line[] {
  const items: RawItem[] = [];
  const skew = estimateSkew(res);
  for (const ln of res.lines) {
    const words = ln.words.filter((w) => w.text.trim());
    words.forEach((w, k) => {
      const t = w.text.trim();
      const hPx = Math.max(1, w.y1 - w.y0);
      const yBottom = w.y1 - skew * ((w.x0 + w.x1) / 2); // shear-corrected
      const y = pageHeightPt - yBottom / scale + (hPx * 0.15) / scale; // approximate baseline
      items.push({ str: t, x: w.x0 / scale, y, w: (w.x1 - w.x0) / scale, h: hPx / scale, conf: w.conf });
      // explicit spacer so words on the same line join with a space; placed just before the next
      // word, as Tesseract's boxes may touch or overlap ("of" ending where "net" starts)
      const next = words[k + 1];
      const sx = Math.max(w.x0 + 0.5, Math.min(w.x1, next ? next.x0 : w.x1) - 0.05) / scale;
      items.push({ str: ' ', x: sx, y, w: 0.5, h: hPx / scale });
    });
  }
  return buildLines(items);
}
