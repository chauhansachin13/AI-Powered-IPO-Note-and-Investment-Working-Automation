// Node helpers: read a case manifest, register and parse its documents (with an on-disk parse
// cache keyed by checksum, OCR language and parser version, so OCR runs once), and extract candidates.

import fs from 'node:fs';
import path from 'node:path';
import type { DocType, ParsedDocument, ParsedPage, SourceDocument } from '../engine/types';
import { registerDocument } from '../engine/ingest/registry';
import { ocrLanguageFor, parseDocument } from '../engine/ingest/parse';
import { REPO_ROOT, ocrPageSegMode } from './nodePlatform';
import { OCR_PAGE_SEG_MODE } from '../engine/ocr/settings';
import { assignSections } from '../engine/pdf/sections';
import { detectPrintedPage } from '../engine/pdf/layout';
import { textLayerNeedsOcr } from '../engine/pdf/load';

export interface ManifestDoc {
  path: string;
  docType?: DocType;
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
  industryConfirmation?: { reason: string; by?: string };
  parameters: Record<string, unknown>;
  scenarios?: { id: string; label: string; appraisalDate: string; acquisitionPrice?: number }[];
  documents: ManifestDoc[];
}

export function readManifest(file: string): CaseManifest {
  return JSON.parse(fs.readFileSync(path.resolve(REPO_ROOT, file), 'utf8'));
}

// Bump when parsing changes so cached parses are recomputed (p4: OCR page segmentation mode set;
// p5: words Tesseract read twice are dropped, and touching OCR words keep their space).
export const PARSER_VERSION = 'p5';
const CACHE = path.join(REPO_ROOT, '.cache', 'parsed');

export interface LoadedDoc {
  doc: SourceDocument;
  parsed: ParsedDocument;
  bytes: Uint8Array;
  manifest: ManifestDoc;
  fromCache: boolean;
}

export async function loadDocument(m: ManifestDoc, ingestedBy: string, ingestedAt: string, log = (s: string) => console.error(s)): Promise<LoadedDoc> {
  const abs = path.resolve(REPO_ROOT, m.path);
  const bytes = new Uint8Array(fs.readFileSync(abs));
  const doc = await registerDocument({
    fileName: path.basename(abs),
    bytes,
    docType: m.docType,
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
  const key = `${PARSER_VERSION}-${doc.checksumSha256.slice(0, 24)}-${lang.replace('+', '_')}${psm !== OCR_PAGE_SEG_MODE ? `-psm${psm}` : ''}.json`;
  const cacheFile = path.join(CACHE, key);
  // VERIIPO_NO_CACHE=1 parses again (the evaluation uses it to time a cold run with OCR)
  const c = !process.env.VERIIPO_NO_CACHE && fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : null;
  // a cached page read from its text layer that would now be read by OCR (the test for a usable text
  // layer has changed since it was cached): the document is parsed again. A page whose OCR failed is
  // left as cached.
  const stale =
    !!c &&
    lang !== 'none' &&
    doc.mediaType === 'application/pdf' &&
    (c.parsed.pages as ParsedPage[]).some((p) => p.source === 'text' && textLayerNeedsOcr(p.text) && !(c.parsed.warnings ?? []).some((w: string) => w.startsWith(`OCR failed on page ${p.pageNo}:`)));
  if (c && !stale) {
    // printed page numbers and sections come from the page lines alone: found again, so a change to
    // how they are found applies without parsing the document again
    for (const p of c.parsed.pages as ParsedPage[]) p.printedPage = detectPrintedPage(p.lines, p.height);
    Object.assign(c.parsed, assignSections(c.parsed.pages));
    Object.assign(doc, c.docPatch, { versionDate: m.versionDate ?? c.docPatch.versionDate ?? null });
    return { doc, parsed: c.parsed, bytes, manifest: m, fromCache: true };
  }
  const t0 = Date.now();
  const before = JSON.stringify(doc);
  const parsed = await parseDocument(doc, bytes, {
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
  return { doc, parsed, bytes, manifest: m, fromCache: false };
}
