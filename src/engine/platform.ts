// Platform services injected into the engine, so the same code runs in the browser
// (PDF.js worker, canvas, Tesseract.js worker) and in Node (CLI, tests, evaluation).

export interface OcrWord {
  text: string;
  conf: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number; // pixel coordinates, origin top-left
  /** The characters as the OCR read them, each with its own confidence (0 to 100), where it reports them. */
  symbols?: { text: string; conf: number }[];
  /** a figure the second reading of the page gives the same at this place (ocr/agree.ts) */
  agreed?: boolean;
  /** what the second reading gives at this place where it gives another figure; '' where it read nothing */
  second?: string;
}

/** How the text lies on the image: a page of running text, separate pieces scattered on it, one uniform table block, or one line (a single figure cut out of the page). */
export type OcrLayout = 'page' | 'sparse' | 'block' | 'line';
/** Optional pixel preprocessing applied before local OCR (leaves the original image intact for cloud OCR / viewer). */
export type OcrPreprocess = 'none' | 'thin-rules';

export interface OcrLine {
  text: string;
  conf: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  words: OcrWord[];
}

export interface OcrPage {
  width: number;
  height: number;
  confidence: number;
  text: string;
  lines: OcrLine[];
  /** Which OCR read the page: the one in the application, or the cloud service. */
  engine?: 'local' | 'cloud';
}

export interface RenderedPage {
  image: unknown; // whatever the platform's OCR accepts (canvas, PNG bytes, ...)
  width: number; // pixels
  height: number;
}

export interface Platform {
  /** PDF.js module exposing getDocument(). */
  pdfjs: any;
  /** Extra options merged into getDocument() (worker settings, font paths...). */
  pdfjsOptions?: Record<string, unknown>;
  renderPage(page: any, scale: number): Promise<RenderedPage>;
  ocr(image: unknown, lang: string, opts?: { layout?: OcrLayout; preprocess?: OcrPreprocess }): Promise<OcrPage>;
  /** How many pages ocr() can read at the same time; 1 where it is not given. */
  ocrLanes?: number;
  /**
   * A copy of a rendered page with everything outside the given boxes (pixels) painted white, for a
   * second OCR reading of just those parts. Without it the second reading is skipped.
   */
  keepRegions?(image: unknown, boxes: { x0: number; y0: number; x1: number; y1: number }[]): Promise<unknown>;
  /**
   * A box of a rendered page (pixels) cut out with a white margin and enlarged `zoom` times, for a third
   * reading of one figure (ocr/figureForm.ts). Without it figures the two readings give differently stay
   * as the first reading gives them.
   */
  cutOut?(image: unknown, box: { x0: number; y0: number; x1: number; y1: number }, zoom: number): Promise<unknown>;
  /**
   * Cloud OCR of one rendered page, where the platform has it set up (see ocr/azureRead.ts). The
   * engine calls it only for a page of a PUBLIC document and only when cloud OCR was asked for; when
   * it throws, the page is read by ocr() instead.
   */
  cloudOcr?(image: unknown): Promise<OcrPage>;
  /** Render a pdfmake document definition to PDF bytes. */
  renderPdf?(docDefinition: object): Promise<Uint8Array>;
  log?(message: string): void;
}

let current: Platform | null = null;

export function setPlatform(p: Platform): void {
  current = p;
}

export function platform(): Platform {
  if (!current) throw new Error('VeriIPO engine platform not initialised (call setPlatform first).');
  return current;
}

export function hasPlatform(): boolean {
  return current !== null;
}
