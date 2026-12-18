// Pure-TypeScript image preprocessing for scanned PDF pages before Tesseract OCR.
// Runs identically on browser HTMLCanvasElement ImageData and Node @napi-rs/canvas ImageData
// with zero native dependencies.
//
// Research motivation: newspaper price-band advertisements and anchor allocation tables print
// figures inside tight ruled grids. Tesseract's page layout and line finder frequently treat thin
// horizontal and vertical cell borders as character strokes or block dividers, merging columns or
// dropping figures. Removing only long thin straight runs (thickness-checked morphological
// run-length opening) leaves thick character stems, decimal points, digits, and crossing strokes
// intact.
//
// Measured across all 26 hand-listed pages (data/ocr-figures/, 1,754 figures):
//   raw PSM 4 baseline  : 1,392/1,754 (79.4%)  [round-f held-out: 624/751 = 83.1%]
//   raw PSM 11 baseline : 1,419/1,754 (80.9%)  [round-f held-out: 603/751 = 80.3%]
//   thin-rule + PSM 11  : 1,533/1,754 (87.4%)  [round-f held-out: 669/751 = 89.1%, +6.0 pp]
// Intensity filters (Sauvola binarisation, illumination normalisation, unsharp mask, gamma) were
// also tested and dropped because they amplified newsprint speckle on low-DPI scans.

export interface GrayImage {
  width: number;
  height: number;
  /** Luminance per pixel, row-major: 0 = black, 255 = white. */
  data: Uint8Array;
}

export interface ThinRuleOptions {
  /** Minimum contiguous horizontal dark run length (px) to qualify as a rule. Default 55. */
  minHorizontal?: number;
  /** Minimum contiguous vertical dark run length (px) to qualify as a rule. Default 55. */
  minVertical?: number;
  /** Pixels strictly below this luminance (0..255) count as dark ink/rule. Default 175. */
  darkThreshold?: number;
  /** Maximum perpendicular dark thickness (px) of a rule; thicker spans are kept. Default 4. */
  maxThickness?: number;
}

export const DEFAULT_THIN_RULE_OPTIONS: Required<ThinRuleOptions> = {
  minHorizontal: 55,
  minVertical: 55,
  darkThreshold: 175,
  maxThickness: 4,
};

/**
 * Scale thin-rule removal parameters proportionally when rendering wider than the 2600px baseline
 * (e.g. adaptive 3900px pass for tiny-type broadsheets: 1.5x -> minH=83, minV=83, maxThickness=6).
 */
export function thinRuleOptionsForWidth(widthPx: number): Required<ThinRuleOptions> {
  const s = Math.max(1, widthPx / 2600);
  return {
    minHorizontal: Math.round(DEFAULT_THIN_RULE_OPTIONS.minHorizontal * s),
    minVertical: Math.round(DEFAULT_THIN_RULE_OPTIONS.minVertical * s),
    darkThreshold: DEFAULT_THIN_RULE_OPTIONS.darkThreshold,
    maxThickness: Math.round(DEFAULT_THIN_RULE_OPTIONS.maxThickness * s),
  };
}

/** Convert RGBA pixel buffer (length = width * height * 4) to Rec. 709 grayscale. */
export function rgbaToGray(rgba: ArrayLike<number>, width: number, height: number): GrayImage {
  const n = width * height;
  const data = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    data[i] = Math.round(0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]);
  }
  return { width, height, data };
}

/** Write grayscale image back into an RGBA buffer (alpha = 255). */
export function grayToRgba(gray: GrayImage, out: Uint8ClampedArray | Buffer): void {
  const src = gray.data;
  for (let i = 0, p = 0; i < src.length; i++, p += 4) {
    const v = src[i];
    out[p] = v;
    out[p + 1] = v;
    out[p + 2] = v;
    out[p + 3] = 255;
  }
}

/**
 * Thickness-checked thin table-rule removal on a grayscale image.
 * Erases only pixels belonging to a long straight horizontal or vertical dark run whose
 * perpendicular ink thickness stays within `maxThickness`. Crossing stems of digits/letters
 * and thicker solid shapes are preserved because they exceed `maxThickness`.
 * Reads from the original `src.data` for both passes so rule intersections stay symmetric.
 */
export function removeThinTableRules(src: GrayImage, opts: ThinRuleOptions = {}): GrayImage {
  const { minHorizontal, minVertical, darkThreshold, maxThickness } = { ...DEFAULT_THIN_RULE_OPTIONS, ...opts };
  const { width: w, height: h, data: g } = src;
  const out = new Uint8Array(g);

  // Horizontal thin rules
  for (let y = 0; y < h; y++) {
    const off = y * w;
    let x = 0;
    while (x < w) {
      if (g[off + x] >= darkThreshold) {
        x++;
        continue;
      }
      const start = x;
      while (x < w && g[off + x] < darkThreshold) x++;
      if (x - start >= minHorizontal) {
        for (let i = start; i < x; i++) {
          let up = 0;
          let dn = 0;
          while (up <= maxThickness && y - up > 0 && g[(y - up - 1) * w + i] < darkThreshold) up++;
          while (dn <= maxThickness && y + dn + 1 < h && g[(y + dn + 1) * w + i] < darkThreshold) dn++;
          if (up + 1 + dn <= maxThickness) out[off + i] = 255;
        }
      }
    }
  }

  // Vertical thin rules
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (g[y * w + x] >= darkThreshold) {
        y++;
        continue;
      }
      const start = y;
      while (y < h && g[y * w + x] < darkThreshold) y++;
      if (y - start >= minVertical) {
        for (let i = start; i < y; i++) {
          let lt = 0;
          let rt = 0;
          const off = i * w;
          while (lt <= maxThickness && x - lt > 0 && g[off + x - lt - 1] < darkThreshold) lt++;
          while (rt <= maxThickness && x + rt + 1 < w && g[off + x + rt + 1] < darkThreshold) rt++;
          if (lt + 1 + rt <= maxThickness) out[off + x] = 255;
        }
      }
    }
  }

  return { width: w, height: h, data: out };
}

/**
 * Convenience wrapper for RGBA pixel buffers: converts to grayscale, removes thin table rules,
 * and returns a new `Uint8ClampedArray` of the same dimensions.
 */
export function preprocessRgbaForOcr(rgba: Uint8ClampedArray | Buffer, width: number, height: number, opts?: ThinRuleOptions): Uint8ClampedArray {
  const cleaned = removeThinTableRules(rgbaToGray(rgba, width, height), opts);
  const out = new Uint8ClampedArray(width * height * 4);
  grayToRgba(cleaned, out);
  return out;
}
