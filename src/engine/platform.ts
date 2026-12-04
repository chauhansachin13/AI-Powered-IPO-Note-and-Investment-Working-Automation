// Platform services injected into the engine, so the same code runs in the browser
// (PDF.js worker, canvas, Tesseract.js worker) and in Node (CLI, tests, evaluation).

export interface OcrWord {
  text: string;
  conf: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number; // pixel coordinates, origin top-left
}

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
  ocr(image: unknown, lang: string, onProgress?: (fraction: number) => void): Promise<OcrPage>;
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
