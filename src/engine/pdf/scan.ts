// A scanned page that carries a text layer made by the scanner: the page is one image, and the
// words of its text layer are drawn invisibly over it. That text is the output of an OCR engine
// nobody chose or measured, so such a page is read by the OCR of the application instead, whose
// reading carries a confidence and is checked like every other OCR page.

/** The operator codes of PDF.js this test reads (pdfjs.OPS). */
export type PdfOps = Record<string, number>;

export interface TextLayerKind {
  /** the largest image on the page, as a share of the page area (0..1) */
  image: number;
  /** glyphs drawn in an invisible text rendering mode */
  hidden: number;
  /** glyphs drawn to be seen */
  visible: number;
  /** the page is one image and (nearly) all of its text is invisible */
  scan: boolean;
}

type Matrix = [number, number, number, number, number, number];

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** Glyphs of one text-showing operator; the numbers between them are spacing, blanks are not counted. */
function glyphs(args: unknown): number {
  const list = Array.isArray(args) ? (Array.isArray(args[0]) ? args[0] : args) : [];
  let n = 0;
  for (const g of list) {
    if (g === null || typeof g !== 'object') continue;
    const u = (g as { unicode?: unknown }).unicode;
    if (typeof u === 'string' && u.trim() === '') continue;
    n++;
  }
  return n;
}

/** A scan covers at least this share of its page. */
const PAGE_IMAGE = 0.8;
/** Fewer invisible glyphs than this is a stray mark, not a text layer. */
const MIN_HIDDEN = 20;
/** Text added to a scan on purpose (a stamp, a page number) may be visible: up to this share of the glyphs. */
const VISIBLE_SHARE = 0.05;

/**
 * Reads a page's operator list (PDF.js getOperatorList) for the size of its largest image and for
 * how its text is drawn. Text rendering modes 3 (invisible) and 7 (clipping only) leave no mark on
 * the page. The mode and the transformation are part of the graphics state, so both are kept and
 * put back with it.
 */
export function textLayerKind(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, OPS: PdfOps, pageArea: number): TextLayerKind {
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  let mode = 0;
  const stack: { ctm: Matrix; mode: number }[] = [];
  let image = 0;
  let hidden = 0;
  let visible = 0;
  const shows = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText].filter((x) => typeof x === 'number'));
  const paints = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat, OPS.paintJpegXObject].filter((x) => typeof x === 'number'));
  for (let k = 0; k < fnArray.length; k++) {
    const fn = fnArray[k];
    const a = argsArray[k] as unknown[] | null;
    if (fn === OPS.save) stack.push({ ctm, mode });
    else if (fn === OPS.restore) {
      const s = stack.pop();
      if (s) ({ ctm, mode } = s);
    } else if (fn === OPS.transform && a && a.length >= 6) ctm = multiply(ctm, a.slice(0, 6) as Matrix);
    else if (fn === OPS.setTextRenderingMode && a) mode = Number(a[0]) || 0;
    else if (shows.has(fn)) {
      const n = glyphs(a);
      if (mode === 3 || mode === 7) hidden += n;
      else visible += n;
    } else if (paints.has(fn) && pageArea > 0) {
      // an image fills the unit square, placed by the current transformation
      image = Math.max(image, Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]) / pageArea);
    }
  }
  const scan = image >= PAGE_IMAGE && hidden >= MIN_HIDDEN && visible <= (hidden + visible) * VISIBLE_SHARE;
  return { image: Math.min(1, image), hidden, visible, scan };
}
