// OCR settings shared by the browser and the command line, so a scanned page reads the same in both.

/**
 * Tesseract page segmentation mode. Tesseract.js otherwise keeps the library default, PSM 6 ("a
 * single uniform block of text"), which reads a whole scanned letter or advertisement as one block:
 * table rules and column gaps end up inside the text lines, and figures are misread ("7,85,304" as
 * "7.85304", "9.24%" as "924%") or dropped. On six scanned pages from four IPOs (241 figures checked
 * by hand against the page images) PSM 6 read 75.9% of the figures exactly, PSM 3 (automatic page
 * layout) 90.0% and PSM 4 ("a single column of text of variable sizes") 92.1%.
 *
 * PSM 11 (sparse text) reads more figures on dense newspaper pages (840 of 1,003 on 16 pages,
 * against 768), but it breaks lines and sentences apart, and the readers of anchor letters and
 * advertisements work on those: with it the nine held-out IPOs fell from 654 to 645 of 657 values
 * and one wrong amount was read. So whole pages stay on PSM 4 (docs/EVALUATION.md, section 11).
 */
export const OCR_PAGE_SEG_MODE = '4';

/**
 * Tesseract's mode for an image that holds separate pieces of text and no page layout ("sparse
 * text"). The second reading for rupee signs uses it: that image is a white page with only the
 * lines in question left on it.
 */
export const OCR_SPARSE_SEG_MODE = '11';

/**
 * Tesseract's uniform-block mode (PSM 6), used ONLY as a conditional third-pass rescue on scanned
 * anchor allocation letters whose table still fails to add up after Pass 1 (raw PSM 4), Pass 2
 * (thin-rule-cleaned PSM 11), and ROVER row fusion. After thin-rule removal clears gridlines,
 * PSM 6 keeps dense tabular rows aligned across wide column gaps.
 */
export const OCR_BLOCK_SEG_MODE = '6';

/**
 * The model that reads a line a second time to tell a rupee sign from a digit (see rupee.ts). The
 * English model has no rupee sign; of the bundled models the Hindi one has it and the Latin digits.
 */
export const RUPEE_SECOND_READING_LANG = 'hin';

/**
 * The third reading of a figure the two readings of a page give differently (ocr/figureForm.ts): the
 * first reading's box with a margin of FIGURE_MARGIN pixels, enlarged FIGURE_ZOOM times and read as one
 * line. Chosen on the 26 hand-listed pages: twice and three times enlarged read alike and better than
 * the page as rendered; single-word mode and wider margins took in neighbouring text.
 */
export const OCR_LINE_SEG_MODE = '7';
export const FIGURE_ZOOM = 2;
export const FIGURE_MARGIN = 4;
