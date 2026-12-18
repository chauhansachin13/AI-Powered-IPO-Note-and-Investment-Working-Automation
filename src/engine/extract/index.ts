// Extractor dispatch by document type.

import type { ParsedDocument, SectionMapSummary, SourceDocument } from '../types';
import { ExtractContext, newContext } from './common';
import { extractRhp } from './rhp';
import { extractAbridged } from './abridged';
import { extractAnchor } from './anchor';
import { extractExchangeParameters } from './exchange';
import { extractPriceBandAd } from './priceBandAd';
import { extractSnapshot } from './snapshot';
import { extractPolicy } from './policy';
import { extractExposure } from './exposure';
import { extractRatingRationale } from './rating';

export interface ExtractOptions {
  /**
   * `false` switches off the readers of an offer document's financial statements (balance sheet,
   * profit and loss, cash flows). What is then read of its figures comes from the summary tables
   * alone. This is the fallback test of those second readers; it is never set in normal use.
   */
  statements?: boolean;
}

export function extractDocument(doc: SourceDocument, parsed: ParsedDocument, options: ExtractOptions = {}): ExtractContext {
  const ctx = newContext(doc, parsed);
  // found again on every run: the list belongs to this reading of the document
  delete parsed.chaptersNotFound;
  const t0 = Date.now();
  try {
    switch (doc.docType) {
      case 'RHP':
      case 'DRHP':
        extractRhp(ctx, options);
        break;
      case 'ABRIDGED_PROSPECTUS':
        extractAbridged(ctx);
        break;
      case 'ANCHOR_ALLOCATION': {
        extractAnchor(ctx);
        if (parsed.pages.some((p) => p.ocrAlt)) {
          const altParsed: ParsedDocument = {
            ...parsed,
            pages: parsed.pages.map((p) => (p.ocrAlt ? { ...p, lines: p.ocrAlt.lines, text: p.ocrAlt.text, ocrAlt: undefined } : p)),
          };
          const altCtx = newContext(doc, altParsed);
          // Share Primary's clean prose openShares/openPrice when checking the companion sparse table
          const pShares = ctx.out.find((c) => c.fieldKey === 'anchor.shares')?.value;
          const pPrice = ctx.out.find((c) => c.fieldKey === 'anchor.price')?.value;
          extractAnchor(altCtx, typeof pShares === 'number' ? pShares : null, typeof pPrice === 'number' ? pPrice : null);
          const have = new Set(ctx.out.map((c) => c.fieldKey));
          for (const c of altCtx.out) {
            if (!have.has(c.fieldKey)) {
              ctx.out.push({ ...c, notes: [...(c.notes ?? []), 'Read from thin-rule-cleaned sparse OCR second pass'] });
            }
          }
        }
        break;
      }
      case 'EXCHANGE_ISSUE_INFO':
        extractExchangeParameters(ctx);
        break;
      case 'PRICE_BAND_AD':
        if (parsed.pages.some((p) => p.text.replace(/\s/g, '').length > 200)) {
          extractPriceBandAd(ctx);
          if (parsed.pages.some((p) => p.ocrAlt)) {
            const altParsed: ParsedDocument = {
              ...parsed,
              pages: parsed.pages.map((p) => (p.ocrAlt ? { ...p, lines: p.ocrAlt.lines, text: p.ocrAlt.text, ocrAlt: undefined } : p)),
            };
            const altCtx = newContext(doc, altParsed);
            extractPriceBandAd(altCtx);
            const have = new Set(ctx.out.map((c) => c.fieldKey));
            for (const c of altCtx.out) {
              if (!have.has(c.fieldKey)) {
                ctx.out.push({ ...c, notes: [...(c.notes ?? []), 'Read from thin-rule-cleaned sparse OCR second pass'] });
              }
            }
          }
        } else ctx.notes.push('No readable text; nothing extracted.');
        break;
      case 'PUBLIC_SNAPSHOT':
        extractSnapshot(ctx);
        break;
      case 'INVESTMENT_POLICY':
        extractPolicy(ctx);
        break;
      case 'EXPOSURE_SUMMARY':
        extractExposure(ctx);
        break;
      case 'RATING_RATIONALE':
        extractRatingRationale(ctx);
        break;
      default:
        ctx.notes.push('Registered for reference; this document type has no extractor.');
    }
  } catch (e) {
    ctx.notes.push(`Extraction error: ${(e as Error).message}`);
  }
  // Document-level dates used for point-in-time checks
  if (!doc.versionDate) {
    const byKey = (k: string) => ctx.out.find((c) => c.fieldKey === k)?.value as string | undefined;
    doc.versionDate =
      (doc.docType === 'RHP' ? byKey('issue.rhpDate') : doc.docType === 'ANCHOR_ALLOCATION' ? byKey('anchor.date') : doc.docType === 'RATING_RATIONALE' ? byKey('rating.date') : undefined) ?? null;
  }
  describeReading(doc, parsed, ctx);
  ctx.notes.push(`${ctx.out.length} values extracted in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
  return ctx;
}

/**
 * What the document record keeps about how the document was read, for the "Document health" panel
 * and the exceptions: the mean OCR confidence of its scanned pages, and, for an offer document,
 * how its chapters were found and which chapters the readers asked for and did not get.
 */
function describeReading(doc: SourceDocument, parsed: ParsedDocument, ctx: ExtractContext): void {
  const scanned = parsed.pages.filter((p) => p.source === 'ocr' && typeof p.ocrConfidence === 'number');
  if (scanned.length) doc.ocrMeanConfidence = Math.round((scanned.reduce((a, p) => a + (p.ocrConfidence as number), 0) / scanned.length) * 10) / 10;
  else delete doc.ocrMeanConfidence;
  if (doc.docType !== 'RHP' && doc.docType !== 'DRHP') return;
  const byMethod: SectionMapSummary['byMethod'] = {};
  for (const s of parsed.sections) if (s.method) byMethod[s.method] = (byMethod[s.method] ?? 0) + 1;
  const notFound = (parsed.chaptersNotFound ?? []).map((c) => ({ ...c }));
  doc.sectionMap = { found: parsed.sections.length, confirmed: parsed.sections.filter((s) => s.confirmed).length, byMethod, notFound };
  if (!parsed.sections.length) ctx.notes.push('No chapter map could be built for this document (no contents list, bookmarks or chapter headings could be followed): each reader looked for its chapter in the body, and what it read that way is marked low-confidence.');
  for (const c of notFound) {
    const read = ctx.out.filter((x) => x.chapterNotFound === c.name).length;
    ctx.notes.push(`Section not found: ${c.name}. ${c.searched === 'heading' ? `The pages under a heading of that name on page ${c.page} were read in its place` : 'The whole document was searched in its place'} (${read} ${read === 1 ? 'value' : 'values'} read that way, at low confidence).`);
  }
}
