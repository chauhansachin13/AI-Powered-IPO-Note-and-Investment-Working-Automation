// Parse any supported input into the ParsedDocument model: PDFs (text layer, OCR for scanned
// pages), JSON public-data snapshots and XLSX workbooks.

import type { ParsedDocument, SourceDocument } from '../types';
import { parsePdf, PdfParseOptions } from '../pdf/load';
import { readWorkbook, workbookText } from './workbook';
import { readSlides } from './slides';
import type { Snapshot } from '../extract/snapshot';
import { AZURE_READ_NAME } from '../ocr/azureRead';
import { needsAnchorBlockRescue } from '../extract/anchor';

export interface ParseOptions {
  ocr?: PdfParseOptions['ocr'];
  /** Override the OCR language ('eng', 'kan+eng'); null means "do not OCR". */
  ocrLang?: string | null;
  /**
   * Read scanned pages with the cloud OCR service where the platform has one. It applies to a
   * PUBLIC document only: a page of any other document is read by the OCR in the application, so
   * nothing internal or confidential is sent anywhere.
   */
  cloudOcr?: boolean;
  /** Read each page the OCR in the application reads a second time, to compare the figures (PdfParseOptions.ocrTwice; on unless false). */
  ocrTwice?: boolean;
  onProgress?: PdfParseOptions['onProgress'];
}

const LANG_HINTS: [RegExp, string | null, string][] = [
  // Hindi dailies print the advertisement in English as a rule, and Hindi OCR reads that English
  // badly: the digit 1 as the danda ("15.73 TIMES" became "5.73") and "₹163" as "र63". English OCR
  // reads it as printed; text in Devanagari is then not read, and no extractor reads it.
  [/jansatta|hindi|navbharat|dainik|amar\s*ujala|rashtriya\s*sahara/i, 'eng', 'Hindi edition: scanned pages are read with English OCR, as the advertisement is printed in English; text in Devanagari is not read'],
  [/vishwavani|kannada|prajavani|vijay\s*karnataka|udayavani/i, 'kan+eng', 'Kannada edition: OCR in Kannada and English'],
  // Regional editions often print the advertisement itself in English under a regional masthead,
  // so without data for the language the scanned pages are still read with English OCR.
  [/marathi|loksatta|sakal|gujarat|sandesh|tamil|telugu|bengali|anandabazar|malayalam/i, 'eng', 'Regional-language edition: no OCR data for its language is bundled, so scanned pages are read with English OCR and text in the regional script is not read'],
];

/** "1, 2, 5" for a few pages; the first and last with a count for many. */
function listPages(pages: number[]): string {
  return pages.length <= 12 ? pages.join(', ') : `${pages[0]} to ${pages[pages.length - 1]} (${pages.length} pages)`;
}

/** Cloud OCR is used only when asked for and only for a document classed PUBLIC. */
export function cloudOcrAllowed(doc: Pick<SourceDocument, 'confidentiality'>, opts: Pick<ParseOptions, 'cloudOcr'>): boolean {
  return !!opts.cloudOcr && doc.confidentiality === 'PUBLIC';
}

export function ocrLanguageFor(fileName: string): { lang: string | null; note: string | null } {
  for (const [re, lang, note] of LANG_HINTS) if (re.test(fileName)) return { lang, note };
  return { lang: 'eng', note: null };
}

/** "..._12.10.2026.pdf" -> 2026-10-12 (Indian day-month-year order). */
export function dateFromFileName(fileName: string): string | null {
  const m = /(?:^|[^\d])(\d{2})[._-](\d{2})[._-](20\d{2})(?:[^\d]|$)/.exec(fileName);
  if (!m) return null;
  const [d, mo, y] = [+m[1], +m[2], +m[3]];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export async function parseDocument(doc: SourceDocument, bytes: Uint8Array, opts: ParseOptions = {}): Promise<ParsedDocument> {
  const mt = doc.mediaType;
  if (mt === 'application/json') {
    let json: any;
    try {
      json = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error('The file is not valid JSON.');
    }
    if (doc.docType === 'PUBLIC_SNAPSHOT') {
      // A snapshot without its retrieval time or its values cannot be judged for freshness or used.
      if (!json || json.kind !== 'public-snapshot') throw new Error('Not a public-data snapshot: the JSON needs "kind": "public-snapshot", the retrieval time, the date the data refers to and the values read from the site.');
      if (typeof json.retrievedAt !== 'string' || Number.isNaN(Date.parse(json.retrievedAt))) throw new Error('The snapshot has no retrieval time (retrievedAt), so its freshness cannot be judged.');
      if (!Array.isArray(json.fields)) throw new Error('The snapshot has no values (fields).');
    }
    if (json && json.kind === 'public-snapshot') {
      const snap = json as Snapshot;
      doc.retrievedAt = snap.retrievedAt ?? doc.retrievedAt ?? null;
      doc.dataAsOf = snap.dataAsOf ?? doc.dataAsOf ?? null;
      doc.sourceUrl = snap.url ?? doc.sourceUrl ?? null;
      if (snap.source) doc.sourceOwner = snap.source;
      if (snap.title) doc.title = snap.title;
      doc.versionLabel = `retrieved ${snap.retrievedAt?.slice(0, 16).replace('T', ' ') ?? 'n/a'}`;
      doc.versionDate = snap.dataAsOf?.slice(0, 10) ?? null;
      if (snap.dataAsOfNote) doc.notes = [...(doc.notes ?? []), snap.dataAsOfNote];
    }
    return { docId: doc.docId, pages: [], printedPageIndex: {}, sections: [], structured: json, warnings: [] };
  }
  if (/spreadsheetml/.test(mt)) {
    const wb = await readWorkbook(bytes);
    doc.pageCount = wb.sheets.length;
    const warnings: string[] = [];
    if (!wb.sheets.length) warnings.push('Workbook has no sheets.');
    return { docId: doc.docId, pages: [], printedPageIndex: {}, sections: [], structured: wb, warnings, ...(workbookText(wb) ? {} : {}) };
  }
  if (/presentationml/.test(mt)) {
    const deck = await readSlides(bytes);
    doc.pageCount = deck.sheets.length;
    return { docId: doc.docId, pages: [], printedPageIndex: {}, sections: [], structured: deck, warnings: deck.sheets.length ? [] : ['The presentation has no slides.'] };
  }
  if (mt === 'application/pdf') {
    const hint = ocrLanguageFor(doc.fileName);
    const lang = opts.ocrLang !== undefined ? opts.ocrLang : hint.lang;
    const ocr = lang === null ? 'off' : opts.ocr ?? 'auto';
    const shouldRunBlockRescue = doc.docType === 'ANCHOR_ALLOCATION' && lang === 'eng' && opts.ocrTwice !== false ? needsAnchorBlockRescue : undefined;
    const parsed = await parsePdf(doc.docId, bytes, { ocr, ocrLang: lang ?? 'eng', ocrEngine: cloudOcrAllowed(doc, opts) ? 'cloud' : 'local', ocrTwice: opts.ocrTwice, shouldRunBlockRescue, onProgress: opts.onProgress });
    doc.pageCount = parsed.pages.length;
    doc.ocrPages = parsed.pages.filter((p) => p.source === 'ocr').map((p) => p.pageNo);
    const cloudPages = parsed.pages.filter((p) => p.source === 'ocr' && p.ocrEngine === 'cloud').map((p) => p.pageNo);
    if (cloudPages.length) {
      doc.cloudOcrPages = cloudPages;
      // on the record with the document: which pages left the application, and to where
      parsed.warnings.push(`${cloudPages.length === 1 ? `Page ${cloudPages[0]} was` : `Pages ${listPages(cloudPages)} were`} read by ${AZURE_READ_NAME}, a cloud OCR service: the page image was sent to it. The document is classed PUBLIC.`);
    } else delete doc.cloudOcrPages;
    // the note on the OCR language is about the OCR in the application: it does not apply when the
    // cloud service, which reads every script, read every scanned page
    if (hint.note && !(cloudPages.length && cloudPages.length === doc.ocrPages.length)) parsed.warnings.push(hint.note);
    const textless = parsed.pages.filter((p) => p.text.replace(/\s/g, '').length < 20).length;
    if (textless && lang === null) parsed.warnings.push(`${textless} of ${parsed.pages.length} pages have no text layer and were not OCR'd.`);
    if (!doc.versionDate) doc.versionDate = dateFromFileName(doc.fileName);
    // Keep companion thin-rule sparse OCR view only on anchor letters and price-band ads (where
    // dense ruled tables live), avoiding cache bloat on long prospectuses.
    if (doc.docType !== 'ANCHOR_ALLOCATION' && doc.docType !== 'PRICE_BAND_AD') {
      for (const p of parsed.pages) delete p.ocrAlt;
    }
    return parsed;
  }
  return { docId: doc.docId, pages: [], printedPageIndex: {}, sections: [], warnings: [`Unsupported file type ${mt}; registered for reference only.`] };
}
