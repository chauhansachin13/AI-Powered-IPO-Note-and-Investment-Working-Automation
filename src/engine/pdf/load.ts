// Load a PDF into the ParsedDocument model: text layer via PDF.js, OCR for scanned pages.

import type { Line, OutlineEntry, ParsedDocument, ParsedPage } from '../types';
import { platform, OcrPage, OcrWord } from '../platform';
import { buildLines, detectPrintedPage, itemsFromPdfjs, linesToText, RawItem, rejoinSplitRows } from './layout';
import { assignSections } from './sections';
import { applyRupeeSecondReading, rupeeCheckRegions } from '../ocr/rupee';
import { FIGURE_MARGIN, FIGURE_ZOOM, RUPEE_SECOND_READING_LANG } from '../ocr/settings';
import { FIGURE_RULES_VERSION, settleFigures, type FigureChange } from '../ocr/figureForm';
import { compareReadings, readingsOf } from '../ocr/agree';
import { ADAPTIVE_OCR_TARGET_WIDTH, fuseScaledOcrReadings, medianDigitHeightPx, reconcileSparseWithLinePass, repairOcrPagePunctuation, TINY_DIGIT_HEIGHT_THRESHOLD_PX } from '../ocr/punct';
import { textLayerKind } from './scan';

export interface PdfParseOptions {
  /** 'auto' runs OCR on pages without a usable text layer. */
  ocr: 'auto' | 'force' | 'off';
  ocrLang?: string; // e.g. 'eng' or 'eng+hin'
  /** Target width in pixels for the OCR render. */
  ocrTargetWidth?: number;
  /**
   * 'cloud' reads a scanned page with the platform's cloud OCR when it has one, and with the OCR in
   * the application when it has none or the cloud call fails. The caller decides whether the
   * document may leave the machine (parseDocument asks for it only for a PUBLIC document).
   */
  ocrEngine?: 'local' | 'cloud';
  /**
   * A page read by the OCR in the application with English data is read a second time in
   * sparse-text mode, and the figures the two readings give differently are kept with the page
   * (ocr/agree.ts). On by default; it about doubles the OCR time of a page with figures, so the
   * browser offers it as a choice. Off, the page's ocrReadings is null: not compared.
   */
  ocrTwice?: boolean;
  /**
   * The figure rules of ocr/figureForm.ts on pages read twice (on unless false). Off only to measure
   * what they do (scripts/ocr-bench.ts --loader).
   */
  figureRules?: boolean;
  /**
   * Optional predicate run after the main page loop: when it returns true, scanned local English
   * pages (up to 10) are read a third time with thin-rule removal in uniform-block mode (PSM 6),
   * attaching `ocrBlock` for stubborn table layouts.
   */
  shouldRunBlockRescue?: (pages: ParsedPage[]) => boolean;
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

/** At most this many bookmarks are read: a prospectus has a few dozen chapters, and a file can carry thousands of bookmarks. */
const MAX_BOOKMARKS = 2000;

/** The parts of a PDF.js document this reads. */
interface OutlineSource {
  getOutline(): Promise<unknown>;
  getDestination(name: string): Promise<unknown>;
  getPageIndex(ref: unknown): Promise<number>;
}

/**
 * The bookmarks of a PDF with the page each points to, in document order. A bookmark whose
 * destination cannot be resolved to a page (a link to a web address, a broken reference) is left
 * out; a document without bookmarks, or one whose bookmarks cannot be read, gives none.
 */
export async function readOutline(pdf: OutlineSource): Promise<OutlineEntry[]> {
  const out: OutlineEntry[] = [];
  let tree: unknown;
  try {
    tree = await pdf.getOutline();
  } catch {
    return out;
  }
  const walk = async (items: unknown, level: number): Promise<void> => {
    if (!Array.isArray(items)) return;
    for (const it of items as { title?: unknown; dest?: unknown; items?: unknown }[]) {
      if (out.length >= MAX_BOOKMARKS) return;
      const title = typeof it?.title === 'string' ? it.title.replace(/\s+/g, ' ').trim() : '';
      let page: number | null = null;
      try {
        let dest = it?.dest;
        if (typeof dest === 'string') dest = await pdf.getDestination(dest);
        if (Array.isArray(dest) && dest[0] !== null && dest[0] !== undefined) {
          // an explicit destination starts with the page: its reference, or (rarely) its index
          page = (typeof dest[0] === 'number' ? dest[0] : await pdf.getPageIndex(dest[0])) + 1;
        }
      } catch {
        page = null;
      }
      if (title && page !== null && Number.isInteger(page) && page >= 1) out.push({ title, page, level });
      await walk(it?.items, level + 1);
    }
  };
  await walk(tree, 1);
  return out;
}

/** The bookmarks of a PDF file, without reading its pages (for a parse cached before bookmarks were kept). */
export async function outlineOf(bytes: Uint8Array): Promise<OutlineEntry[]> {
  const pf = platform();
  const pdf = await pf.pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0, ...(pf.pdfjsOptions ?? {}) }).promise;
  try {
    return await readOutline(pdf);
  } finally {
    await pdf.destroy?.();
  }
}

/**
 * The number of pages and the text of the first page, enough to guess the type of a file when it
 * is added: its text layer, or, where the page is a scan and `ocr` is asked for, one reading by
 * OCR in English at the resolution the document is read at later. `read` says which: 'none' is a
 * scan that was not read.
 */
export async function firstPageOf(bytes: Uint8Array, opts: { ocr?: boolean } = {}): Promise<{ pageCount: number; text: string; read: 'text' | 'ocr' | 'none' }> {
  const pf = platform();
  const pdf = await pf.pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0, ...(pf.pdfjsOptions ?? {}) }).promise;
  try {
    const page = await pdf.getPage(1);
    const tc = await page.getTextContent();
    const text = linesToText(buildLines(itemsFromPdfjs(tc.items)));
    if (!textLayerNeedsOcr(text)) return { pageCount: pdf.numPages, text, read: 'text' };
    if (!opts.ocr) return { pageCount: pdf.numPages, text: '', read: 'none' };
    const vp = page.getViewport({ scale: 1 });
    const scale = Math.max(1, Math.min(4, FIRST_PAGE_OCR_WIDTH / vp.width));
    const rendered = await pf.renderPage(page, scale);
    const res = await pf.ocr(rendered.image, 'eng');
    return { pageCount: pdf.numPages, text: linesToText(ocrToLines(res, scale, vp.height)), read: 'ocr' };
  } finally {
    await pdf.destroy?.();
  }
}

/** the width in pixels a scanned first page is rendered at for OCR: that of parsePdf's default */
const FIRST_PAGE_OCR_WIDTH = 2600;

export async function parsePdf(docId: string, bytes: Uint8Array, opts: PdfParseOptions): Promise<ParsedDocument> {
  const pf = platform();
  const data = new Uint8Array(bytes); // PDF.js may detach the buffer
  const task = pf.pdfjs.getDocument({ data, isEvalSupported: false, verbosity: 0, ...(pf.pdfjsOptions ?? {}) });
  const pdf = await task.promise;
  const outline = await readOutline(pdf);
  const total = Math.min(pdf.numPages, opts.maxPages ?? pdf.numPages);
  const pages: ParsedPage[] = new Array(total);
  // kept by page, so they read in page order whichever page is finished first
  const pageWarnings: string[][] = [];
  // scanned pages whose text layer was made by the scanner: read by OCR / left as they were
  const scannerLayerRead: number[] = [];
  const scannerLayerKept: number[] = [];
  // Scanned pages are read side by side where the platform has several OCR workers. Cloud OCR is
  // asked for one page at a time, as before: the service limits how fast it may be called.
  const lanes = opts.ocrEngine === 'cloud' && pf.cloudOcr ? 1 : Math.max(1, Math.min(total, pf.ocrLanes ?? 1));
  const blockCandidates: { pageIdx: number; pageNo: number; image: unknown; scale: number; heightPt: number }[] = [];
  let finished = 0;
  const readPage = async (i: number) => {
    const warnings: string[] = (pageWarnings[i] = []);
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const raw = itemsFromPdfjs(tc.items);
    let lines = buildLines(raw);
    let text = linesToText(lines);
    let source: 'text' | 'ocr' = 'text';
    let ocrConfidence: number | undefined;
    let ocrEngine: 'local' | 'cloud' | undefined;
    let ocrReadings: ParsedPage['ocrReadings'];
    let ocrAlt: ParsedPage['ocrAlt'];
    let needsOcr = opts.ocr === 'force' || (opts.ocr === 'auto' && textLayerNeedsOcr(text));
    // A page with a usable text layer may still be a scan: one image, with the words a scanner
    // read drawn invisibly over it. That reading is not relied on; the page is read by OCR here.
    let scannerLayer = false;
    if (!needsOcr && opts.ocr === 'auto' && pf.pdfjs.OPS && typeof page.getOperatorList === 'function') {
      try {
        const ops = await page.getOperatorList();
        scannerLayer = textLayerKind(ops.fnArray, ops.argsArray, pf.pdfjs.OPS, vp.width * vp.height).scan;
      } catch {
        scannerLayer = false;
      }
      needsOcr = scannerLayer;
    }
    const layerLines = lines;
    const layerText = text;
    if (needsOcr && opts.ocr !== 'off') {
      try {
        const target = opts.ocrTargetWidth ?? 2600;
        const scale = Math.max(1, Math.min(4, target / vp.width));
        const rendered = await pf.renderPage(page, scale);
        let res: OcrPage | null = null;
        if (opts.ocrEngine === 'cloud' && pf.cloudOcr) {
          try {
            res = await pf.cloudOcr(rendered.image);
            ocrEngine = 'cloud';
          } catch (e) {
            // the page is still read, by the OCR in the application, and the reader is told
            warnings.push(`Cloud OCR failed on page ${i} (${(e as Error).message}); the page was read by the OCR in the application instead.`);
          }
        }
        if (!res) {
          const lang = opts.ocrLang ?? 'eng';
          res = await pf.ocr(rendered.image, lang);
          ocrEngine = 'local';
          if (lang === 'eng') {
            // the figures compared with a second reading first, then the rupee signs put right:
            // the comparison is of the digits both read, and the readers see the corrected words.
            // Pass 2 uses thin-rule removal + sparse layout (different preprocessing & segmentation).
            const second = opts.ocrTwice === false ? null : await sparseSecondReading(res, rendered.image, page, vp.width, target, rendered.width, warnings, i);
            const compared = second?.page ?? null;
            res = await rupeeSecondReading(compared ?? res, rendered.image, warnings, i);
            // figures written in a form no figure has, or read differently by the two readings, put
            // right where their form or a third reading of the place decides (ocr/figureForm.ts)
            let changes: FigureChange[] = [];
            if (compared && opts.figureRules !== false) ({ page: res, changes } = await settleFigures(res, i, thirdReading(rendered.image, warnings, i)));
            const skew = estimateSkew(res);
            const boxOf = (w: OcrWord) => wordBox(w, scale, vp.height, skew).map((v) => Math.round(v * 100) / 100) as [number, number, number, number];
            ocrReadings = compared
              ? { ...readingsOf(res, boxOf), changed: changes.map((c) => ({ read: c.read, as: c.as, box: boxOf(c.word), kind: c.kind, text: c.text })), settled: FIGURE_RULES_VERSION }
              : null;
            if (second?.alt) {
              const altLines = ocrToLines(second.alt, scale, vp.height);
              ocrAlt = { lines: altLines, text: linesToText(altLines) };
            }
            if (opts.shouldRunBlockRescue && blockCandidates.length < 10) {
              blockCandidates.push({ pageIdx: i - 1, pageNo: i, image: rendered.image, scale, heightPt: vp.height });
            }
          }
        }
        lines = ocrToLines(res, scale, vp.height);
        text = linesToText(lines);
        source = 'ocr';
        ocrConfidence = res.confidence;
        if (scannerLayer) {
          // a reading far thinner than the scanner's own (a faint or low-resolution image) is not
          // an improvement: the text layer is kept, as before, and the document says so
          if (meaningfulChars(text) < meaningfulChars(layerText) * 0.5) {
            lines = layerLines;
            text = layerText;
            source = 'text';
            ocrConfidence = undefined;
            ocrEngine = undefined;
            ocrReadings = undefined;
            ocrAlt = undefined;
            scannerLayerKept.push(i);
          } else scannerLayerRead.push(i);
        }
      } catch (e) {
        warnings.push(`OCR failed on page ${i}: ${(e as Error).message}`);
      }
      opts.onProgress?.(++finished, total, 'ocr');
    } else {
      opts.onProgress?.(++finished, total, 'text');
    }
    pages[i - 1] = {
      pageNo: i,
      printedPage: detectPrintedPage(lines, vp.height),
      width: vp.width,
      height: vp.height,
      lines,
      text,
      source,
      ocrConfidence,
      ...(source === 'ocr' && ocrEngine ? { ocrEngine } : {}),
      ...(source === 'ocr' && ocrReadings !== undefined ? { ocrReadings } : {}),
      ...(source === 'ocr' && ocrAlt ? { ocrAlt } : {}),
    };
    page.cleanup?.();
  };
  let next = 1;
  const lane = async () => {
    while (next <= total) await readPage(next++);
  };
  await Promise.all(Array.from({ length: lanes }, lane));
  const warnings = pageWarnings.flat();
  scannerLayerRead.sort((x, y) => x - y);
  scannerLayerKept.sort((x, y) => x - y);
  await pdf.destroy?.();
  // Conditional third-pass table-block rescue (thin-rules + PSM 6): zero cost unless triggered.
  blockCandidates.sort((a, b) => a.pageIdx - b.pageIdx);
  if (opts.shouldRunBlockRescue && blockCandidates.length > 0 && opts.shouldRunBlockRescue(pages)) {
    for (const bc of blockCandidates) {
      const target = pages[bc.pageIdx];
      if (target?.source !== 'ocr' || target.ocrEngine !== 'local') continue;
      try {
        const blk = await pf.ocr(bc.image, 'eng', { layout: 'block', preprocess: 'thin-rules' });
        const blkLines = ocrToLines(blk, bc.scale, bc.heightPt);
        target.ocrBlock = { lines: blkLines, text: linesToText(blkLines) };
      } catch (e) {
        target.ocrBlock = null;
        warnings.push(`The third OCR table-block pass failed on page ${bc.pageNo}: ${(e as Error).message}`);
      }
    }
  }
  blockCandidates.length = 0;
  const pagesText = (ps: number[]) => (ps.length === 1 ? `Page ${ps[0]} is a scan` : `Pages ${ps.join(', ')} are scans`);
  if (scannerLayerRead.length)
    warnings.push(`${pagesText(scannerLayerRead)} with a text layer made by the scanner. That text is not relied on: ${scannerLayerRead.length === 1 ? 'the page was' : 'the pages were'} read by OCR.`);
  if (scannerLayerKept.length)
    warnings.push(`${pagesText(scannerLayerKept)} with a text layer made by the scanner. OCR read far less than that layer holds, so the scanner's text was kept; check the figures taken from ${scannerLayerKept.length === 1 ? 'this page' : 'these pages'} against the image.`);
  const { printedPageIndex, sections } = assignSections(pages, 'auto', outline);
  return { docId, pages, printedPageIndex, sections, outline, warnings };
}

/**
 * The English model cannot print the rupee sign (ocr/rupee.ts). The lines holding an amount that
 * may start with a misread sign are read again with the Hindi model, which knows the sign, and the
 * English reading is corrected where the two agree on it. A failure here leaves the first reading
 * as it is.
 */
async function rupeeSecondReading(res: OcrPage, image: unknown, warnings: string[], pageNo: number): Promise<OcrPage> {
  const pf = platform();
  if (!pf.keepRegions) return res;
  const regions = rupeeCheckRegions(res);
  if (!regions.length) return res;
  try {
    // what is left on that image is scattered lines, not a page: read as sparse text
    const second = await pf.ocr(await pf.keepRegions(image, regions), RUPEE_SECOND_READING_LANG, { layout: 'sparse' });
    return applyRupeeSecondReading(res, second).page;
  } catch (e) {
    warnings.push(`The second OCR reading for rupee signs failed on page ${pageNo}: ${(e as Error).message}`);
    return res;
  }
}

/**
 * A third reading of one figure (ocr/figureForm.ts, rule 3): the first reading's box with a margin, cut
 * out, enlarged and read as one line. Undefined when the platform cannot cut out a box; a failure reads
 * nothing (the figure stays as the first reading gives it) and is noted once for the page.
 */
function thirdReading(image: unknown, warnings: string[], pageNo: number): ((w: OcrWord) => Promise<string | null>) | undefined {
  const pf = platform();
  if (!pf.cutOut) return undefined;
  let failed = false;
  return async (w) => {
    if (failed) return null;
    try {
      const box = { x0: w.x0 - FIGURE_MARGIN, y0: w.y0 - FIGURE_MARGIN, x1: w.x1 + FIGURE_MARGIN, y1: w.y1 + FIGURE_MARGIN };
      const read = await pf.ocr(await pf.cutOut!(image, box, FIGURE_ZOOM), 'eng', { layout: 'line' });
      return read.lines.map((l) => l.text).join(' ').trim() || read.text.trim() || null;
    } catch (e) {
      failed = true;
      warnings.push(`The third OCR reading of disputed figures failed on page ${pageNo}: ${(e as Error).message}`);
      return null;
    }
  };
}

/**
 * The page read a second time with thin table rules removed in sparse-text mode, and each figure of
 * the first reading marked by what the second gives at the same place (ocr/agree.ts). Also returns
 * the raw second OcrPage so anchor/ad readers can fall back to it without extra OCR calls.
 * Null when the second reading failed: the page is then as the first reading left it.
 */
async function sparseSecondReading(
  res: OcrPage,
  image: unknown,
  page: any,
  pageWidthPt: number,
  targetWidth: number,
  renderedWidth: number,
  warnings: string[],
  pageNo: number,
): Promise<{ page: OcrPage; alt?: OcrPage } | null> {
  if (!res.lines.some((l) => l.words.some((w) => /\d/.test(w.text)))) return { page: res };
  try {
    const pf = platform();
    const base = await pf.ocr(image, 'eng', { layout: 'sparse', preprocess: 'thin-rules' });
    let alt = base;
    // Adaptive ~300-DPI pass ONLY on genuinely tiny-type scans (p50 pure-digit height <= 17px at 2600px).
    // Normal-sized pages and anchor letters skip this with zero extra OCR time.
    const medH = medianDigitHeightPx(base);
    if (targetWidth < ADAPTIVE_OCR_TARGET_WIDTH && medH > 0 && medH <= TINY_DIGIT_HEIGHT_THRESHOLD_PX && page && pageWidthPt > 0) {
      const hiScale = Math.max(1, Math.min(4, ADAPTIVE_OCR_TARGET_WIDTH / pageWidthPt));
      if (hiScale > renderedWidth / pageWidthPt * 1.05) {
        try {
          const hiRendered = await pf.renderPage(page, hiScale);
          const hiAlt = await pf.ocr(hiRendered.image, 'eng', { layout: 'sparse', preprocess: 'thin-rules' });
          alt = fuseScaledOcrReadings(base, hiAlt, hiRendered.width / Math.max(1, renderedWidth));
        } catch (e) {
          warnings.push(`The adaptive high-resolution OCR pass failed on page ${pageNo}: ${(e as Error).message}`);
        }
      }
    }
    alt = repairOcrPagePunctuation(alt);
    // the figures are compared with the second reading as it read the page: the reconciled view below
    // takes figures from the first reading, and a reading compared with itself hides the misreadings
    // the two share (ocr/figureForm.ts, rule 3 of the project)
    const independent = alt;
    alt = reconcileSparseWithLinePass(alt, res);
    return { page: compareReadings(res, independent).page, alt };
  } catch (e) {
    warnings.push(`The second OCR reading of the figures failed on page ${pageNo}: ${(e as Error).message}`);
    return null;
  }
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

/** Where an OCR word (pixels, top-left origin) lies on the page in PDF space: left, approximate baseline, width and height, skew corrected. */
function wordPlace(w: OcrWord, scale: number, pageHeightPt: number, skew: number): { x: number; y: number; w: number; h: number } {
  const hPx = Math.max(1, w.y1 - w.y0);
  const yBottom = w.y1 - skew * ((w.x0 + w.x1) / 2); // shear-corrected
  const y = pageHeightPt - yBottom / scale + (hPx * 0.15) / scale; // approximate baseline
  return { x: w.x0 / scale, y, w: (w.x1 - w.x0) / scale, h: hPx / scale };
}

/** An OCR word's box on the page in PDF space, [x0, y0, x1, y1] as a reading's bbox gives it. */
function wordBox(w: OcrWord, scale: number, pageHeightPt: number, skew: number): [number, number, number, number] {
  const p = wordPlace(w, scale, pageHeightPt, skew);
  return [p.x, p.y, p.x + p.w, p.y + p.h];
}

/** Convert OCR words (pixels, top-left origin) to PDF-space lines and cells, correcting skew. */
export function ocrToLines(res: OcrPage, scale: number, pageHeightPt: number): Line[] {
  const items: RawItem[] = [];
  const skew = estimateSkew(res);
  for (const ln of res.lines) {
    const words = ln.words.filter((w) => w.text.trim());
    words.forEach((w, k) => {
      const t = w.text.trim();
      const { x, y, w: width, h } = wordPlace(w, scale, pageHeightPt, skew);
      items.push({ str: t, x, y, w: width, h, conf: w.conf });
      // explicit spacer so words on the same line join with a space; placed just before the next
      // word, as Tesseract's boxes may touch or overlap ("of" ending where "net" starts)
      const next = words[k + 1];
      const sx = Math.max(w.x0 + 0.5, Math.min(w.x1, next ? next.x0 : w.x1) - 0.05) / scale;
      items.push({ str: ' ', x: sx, y, w: 0.5, h });
    });
  }
  return rejoinSplitRows(buildLines(items));
}
