// OCR settings shared by the browser and the command line, so a scanned page reads the same in both.

/**
 * Tesseract page segmentation mode. Tesseract.js otherwise keeps the library default, PSM 6 ("a
 * single uniform block of text"), which reads a whole scanned letter or advertisement as one block:
 * table rules and column gaps end up inside the text lines, and figures are misread ("7,85,304" as
 * "7.85304", "9.24%" as "924%") or dropped. On six scanned pages from four IPOs (241 figures checked
 * by hand against the page images) PSM 6 read 75.9% of the figures exactly, PSM 3 (automatic page
 * layout) 90.0% and PSM 4 ("a single column of text of variable sizes") 92.1%.
 */
export const OCR_PAGE_SEG_MODE = '4';
