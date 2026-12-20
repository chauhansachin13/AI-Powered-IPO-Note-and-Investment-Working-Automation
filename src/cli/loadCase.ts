// Node helpers: read a case manifest, register and parse its documents (with an on-disk parse
// cache keyed by checksum, OCR language and parser version, so OCR runs once), and extract candidates.

import fs from 'node:fs';
import path from 'node:path';
import type { Confidentiality, DocType, ParsedDocument, ParsedPage, SourceDocument } from '../engine/types';
import { registerDocument } from '../engine/ingest/registry';
import { cloudOcrAllowed, ocrLanguageFor, parseDocument } from '../engine/ingest/parse';
import { REPO_ROOT, cloudOcrRequested, ocrPageSegMode } from './nodePlatform';
import { OCR_PAGE_SEG_MODE } from '../engine/ocr/settings';
import { FIGURE_RULES_VERSION } from '../engine/ocr/figureForm';
import { type SectionRoute, assignSections } from '../engine/pdf/sections';
import { detectPrintedPage, linesToText, retypeset } from '../engine/pdf/layout';
import { outlineOf, textLayerNeedsOcr } from '../engine/pdf/load';
import { needsAnchorBlockRescue } from '../engine/extract/anchor';

export interface ManifestDoc {
  path: string;
  docType?: DocType;
  /** the class, where it is not the default of the type (a type found from the first page does not open it) */
  confidentiality?: Confidentiality;
  title?: string;
  versionDate?: string;
  sourceUrl?: string;
  sourceOwner?: string;
  notes?: string[];
  approve?: { by: string; note?: string };
}

export interface CaseManifest {
  caseId: string;
  title: string;
  createdBy: string;
  /** when the case was opened (ISO time with offset); seeded events follow it minute by minute */
  createdAt?: string;
  /**
   * The analyst's confirmation of the bank's industry classification, when the case starts with
   * one. Without it the derived classification stays unconfirmed for a reviewer.
   */
  /** a person's confirmation of the industry proposed from the bank's book; `value` names it where several are proposed */
  industryConfirmation?: { reason: string; by?: string; value?: string };
  parameters: Record<string, unknown>;
  scenarios?: { id: string; label: string; appraisalDate: string; acquisitionPrice?: number }[];
  documents: ManifestDoc[];
}

export function readManifest(file: string): CaseManifest {
  return JSON.parse(fs.readFileSync(path.resolve(REPO_ROOT, file), 'utf8'));
}

// Bump when parsing changes so cached parses are recomputed (p4: OCR page segmentation mode set;
// p5: words Tesseract read twice are dropped, and touching OCR words keep their space; p6: amounts
// on scanned pages get their rupee sign from a second reading; p7: a scanned page whose text layer
// was made by the scanner is read by OCR).
export const PARSER_VERSION = 'p7';
const CACHE = path.join(REPO_ROOT, '.cache', 'parsed');

export interface LoadedDoc {
  doc: SourceDocument;
  parsed: ParsedDocument;
  bytes: Uint8Array;
  manifest: ManifestDoc;
  fromCache: boolean;
}

/**
 * VERIIPO_SECTIONS=headings or headings-only: chapters are found from the headings on the pages
 * and not from the contents list; none: no chapters are found (see findSections). For measuring
 * what the engine reads when a contents list cannot be followed; not set, the application's own
 * rule is used.
 */
export function sectionRoute(): SectionRoute {
  const v = process.env.VERIIPO_SECTIONS;
  if (!v) return 'auto';
  if (v !== 'headings' && v !== 'headings-only' && v !== 'none') throw new Error('VERIIPO_SECTIONS takes headings, headings-only or none');
  return v;
}

export async function loadDocument(m: ManifestDoc, ingestedBy: string, ingestedAt: string, log = (s: string) => console.error(s)): Promise<LoadedDoc> {
  const abs = path.resolve(REPO_ROOT, m.path);
  const bytes = new Uint8Array(fs.readFileSync(abs));
  const doc = await registerDocument({
    fileName: path.basename(abs),
    bytes,
    docType: m.docType,
    confidentiality: m.confidentiality,
    title: m.title,
    versionDate: m.versionDate ?? null,
    sourceUrl: m.sourceUrl ?? null,
    sourceOwner: m.sourceOwner,
    ingestedBy,
    ingestedAt,
    notes: m.notes,
  });
  const lang = ocrLanguageFor(doc.fileName).lang ?? 'none';
  const psm = ocrPageSegMode();
  const localKey = `${PARSER_VERSION}-${doc.checksumSha256.slice(0, 24)}-${lang.replace('+', '_')}${psm !== OCR_PAGE_SEG_MODE ? `-psm${psm}` : ''}`;
  // VERIIPO_OCR=azure: scanned pages of public documents are read by the cloud service, and that
  // parse is cached beside the local one. A document already parsed without any OCR page reads the
  // same either way, so its cached parse is used as it is.
  const cloud = cloudOcrRequested() && cloudOcrAllowed(doc, { cloudOcr: true }) && lang !== 'none';
  const localFile = path.join(CACHE, `${localKey}.json`);
  const read = (f: string) => (!process.env.VERIIPO_NO_CACHE && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
  const local = cloud ? read(localFile) : null;
  const noScans = !!local && !(local.parsed.pages as ParsedPage[]).some((p) => p.source === 'ocr' || textLayerNeedsOcr(p.text));
  const cacheFile = cloud && !noScans ? path.join(CACHE, `${localKey}-azure.json`) : localFile;
  // VERIIPO_NO_CACHE=1 parses again (the evaluation uses it to time a cold run with OCR)
  const c = noScans ? local : read(cacheFile);
  // a cached page read from its text layer that would now be read by OCR (the test for a usable text
  // layer has changed since it was cached): the document is parsed again. A page whose OCR failed is
  // left as cached.
  // A page read by the OCR in the application before pages were read twice (WP8; it has no
  // ocrReadings), or before the figure rules or with another version of them (ocrReadings.settled), is parsed again too; documents
  // with no such page keep their cached parse.
  const wantsAlt = doc.docType === 'ANCHOR_ALLOCATION' || doc.docType === 'PRICE_BAND_AD';
  const stale =
    !!c &&
    lang !== 'none' &&
    doc.mediaType === 'application/pdf' &&
    ((c.parsed.pages as ParsedPage[]).some((p) => p.source === 'text' && textLayerNeedsOcr(p.text) && !(c.parsed.warnings ?? []).some((w: string) => w.startsWith(`OCR failed on page ${p.pageNo}:`))) ||
      (lang === 'eng' && (c.parsed.pages as ParsedPage[]).some((p) => p.source === 'ocr' && p.ocrEngine !== 'cloud' && p.ocrReadings === undefined)) ||
      // read twice before the figure rules of ocr/figureForm.ts, or with another version of them (they need the page image)
      (lang === 'eng' && (c.parsed.pages as ParsedPage[]).some((p) => p.source === 'ocr' && p.ocrEngine !== 'cloud' && !!p.ocrReadings && p.ocrReadings.settled !== FIGURE_RULES_VERSION)) ||
      (lang === 'eng' && wantsAlt && (c.parsed.pages as ParsedPage[]).some((p) => p.source === 'ocr' && p.ocrEngine !== 'cloud' && p.ocrReadings !== null && p.ocrAlt === undefined)) ||
      (lang === 'eng' && doc.docType === 'ANCHOR_ALLOCATION' && (c.parsed.pages as ParsedPage[]).some((p) => p.source === 'ocr' && p.ocrEngine !== 'cloud' && p.ocrReadings !== null && p.ocrBlock === undefined) && needsAnchorBlockRescue(c.parsed.pages as ParsedPage[])));
  if (c && !stale) {
    // printed page numbers and sections come from the page lines alone: found again, so a change to
    // how they are found applies without parsing the document again
    // typography that carries no meaning is written one way when cells are built (pdf/layout.ts);
    // a parse cached before that is put through the same rule, so cached and fresh parses read alike
    for (const p of c.parsed.pages as ParsedPage[]) {
      const lines = retypeset(p.lines);
      if (lines !== p.lines) {
        p.lines = lines;
        p.text = linesToText(lines);
      }
      if (p.ocrAlt) {
        const alt = retypeset(p.ocrAlt.lines);
        if (alt !== p.ocrAlt.lines) p.ocrAlt = { lines: alt, text: linesToText(alt) };
      }
      if (p.ocrBlock) {
        const block = retypeset(p.ocrBlock.lines);
        if (block !== p.ocrBlock.lines) p.ocrBlock = { lines: block, text: linesToText(block) };
      }
    }
    for (const p of c.parsed.pages as ParsedPage[]) p.printedPage = detectPrintedPage(p.lines, p.height);
    // a parse cached before the bookmarks were kept: they are read from the file now (no page is
    // parsed for that) and stored with the cached parse
    if (c.parsed.outline === undefined && doc.mediaType === 'application/pdf') {
      c.parsed.outline = await outlineOf(bytes);
      if (!process.env.VERIIPO_NO_CACHE) fs.writeFileSync(noScans ? localFile : cacheFile, JSON.stringify({ docPatch: c.docPatch, parsed: c.parsed }));
    }
    Object.assign(c.parsed, assignSections(c.parsed.pages, sectionRoute(), c.parsed.outline ?? []));
    Object.assign(doc, c.docPatch, { versionDate: m.versionDate ?? c.docPatch.versionDate ?? null });
    return { doc, parsed: c.parsed, bytes, manifest: m, fromCache: true };
  }
  const t0 = Date.now();
  const before = JSON.stringify(doc);
  const parsed = await parseDocument(doc, bytes, {
    cloudOcr: cloud,
    onProgress: (d, t, phase) => {
      if (phase === 'ocr') log(`  OCR ${doc.fileName}: page ${d}/${t}`);
    },
  });
  log(`parsed ${doc.fileName} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const after = JSON.parse(JSON.stringify(doc));
  const b = JSON.parse(before);
  const docPatch: Record<string, unknown> = {};
  for (const k of Object.keys(after)) if (JSON.stringify(after[k]) !== JSON.stringify(b[k])) docPatch[k] = after[k];
  fs.mkdirSync(CACHE, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ docPatch, parsed }));
  if (sectionRoute() !== 'auto') Object.assign(parsed, assignSections(parsed.pages, sectionRoute(), parsed.outline ?? []));
  return { doc, parsed, bytes, manifest: m, fromCache: false };
}
