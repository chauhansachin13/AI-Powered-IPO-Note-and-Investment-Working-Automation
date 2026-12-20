// Several OCR workers side by side, so the scanned pages of a document are read at the same time.
// Each page is read exactly as one worker would read it: only the waiting is shorter.

import type { OcrLayout } from '../platform';
import { OCR_BLOCK_SEG_MODE, OCR_LINE_SEG_MODE, OCR_PAGE_SEG_MODE, OCR_SPARSE_SEG_MODE } from './settings';

/** The parts of a Tesseract.js worker this uses. */
export interface OcrWorker {
  setParameters(p: any): Promise<unknown>;
  recognize(image: any, options: any, output: any): Promise<{ data: any }>;
  terminate(): Promise<unknown>;
}

/**
 * How many pages to read at once: half the processor's threads, as a thread pair shares one core, and
 * at most four. Each worker holds its own copy of a language model and of the page, so a machine with
 * 8 GB of memory, or one that does not say, reads two: with three, the newspaper advertisements of the
 * reference case left an 8 GB laptop almost no free memory.
 */
export function ocrLanesFor(threads: number | undefined, memoryGb: number | undefined): number {
  const most = memoryGb !== undefined && memoryGb > 8 ? 4 : 2;
  return Math.max(1, Math.min(most, Math.floor((threads || 2) / 2)));
}

interface Held {
  worker: OcrWorker;
  lang: string;
  mode: string;
}

/**
 * The OCR workers of every language together. One is started only when a page is waiting and none of
 * its language is free, and there are never more than `max`: past that, a free worker of another
 * language is stopped to make room, or the page waits its turn. The page layout is set before a
 * reading where the worker's last one used another.
 */
export class OcrPool {
  private idle: Held[] = []; // the one used longest ago first
  private waiting: (() => void)[] = [];
  private started = 0;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly start: (lang: string) => Promise<OcrWorker>,
    private readonly max: number,
    private readonly opts: { pageMode?: () => string; /** stop the workers after this long with nothing to read */ idleMs?: number } = {},
  ) {}

  async read(image: unknown, lang: string, layout: OcrLayout = 'page'): Promise<any> {
    clearTimeout(this.timer);
    this.closed = false;
    const w = await this.take(lang);
    try {
      const mode = layout === 'sparse' ? OCR_SPARSE_SEG_MODE : layout === 'block' ? OCR_BLOCK_SEG_MODE : layout === 'line' ? OCR_LINE_SEG_MODE : (this.opts.pageMode?.() ?? OCR_PAGE_SEG_MODE);
      if (w.mode !== mode) {
        w.mode = ''; // not known until it is set
        await w.worker.setParameters({ tessedit_pageseg_mode: mode });
        w.mode = mode;
      }
      return (await w.worker.recognize(image, {}, { text: true, blocks: true })).data;
    } finally {
      if (this.closed && !this.waiting.length) {
        this.started--;
        void w.worker.terminate();
      } else this.idle.push(w);
      this.waiting.shift()?.();
      if (this.opts.idleMs && this.idle.length === this.started) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.terminate(), this.opts.idleMs);
      }
    }
  }

  /** Stops the workers: a free one now, one that is reading when it has no more pages to read. */
  async terminate(): Promise<void> {
    clearTimeout(this.timer);
    this.closed = true;
    await Promise.all(this.idle.splice(0).map((w) => this.stop(w)));
  }

  private async stop(w: Held): Promise<void> {
    this.started--;
    await w.worker.terminate();
  }

  private async take(lang: string): Promise<Held> {
    for (;;) {
      const free = this.idle.findLastIndex((w) => w.lang === lang);
      if (free >= 0) return this.idle.splice(free, 1)[0];
      if (this.started >= Math.max(1, this.max) && this.idle.length) void this.stop(this.idle.shift()!);
      if (this.started < Math.max(1, this.max)) {
        this.started++;
        try {
          return { worker: await this.start(lang), lang, mode: '' };
        } catch (e) {
          // the place is free again: a page that waited for a worker tries to start one itself
          this.started--;
          this.waiting.shift()?.();
          throw e;
        }
      }
      await new Promise<void>((r) => this.waiting.push(r));
    }
  }
}
