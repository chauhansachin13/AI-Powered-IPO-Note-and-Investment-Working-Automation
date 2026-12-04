// Extractor dispatch by document type.

import type { ParsedDocument, SourceDocument } from '../types';
import { ExtractContext, newContext } from './common';
import { extractRhp } from './rhp';
import { extractAnchor } from './anchor';
import { extractExchangeParameters } from './exchange';
import { extractPriceBandAd } from './priceBandAd';
import { extractSnapshot } from './snapshot';
import { extractPolicy } from './policy';
import { extractExposure } from './exposure';

export function extractDocument(doc: SourceDocument, parsed: ParsedDocument): ExtractContext {
  const ctx = newContext(doc, parsed);
  const t0 = Date.now();
  try {
    switch (doc.docType) {
      case 'RHP':
      case 'DRHP':
        extractRhp(ctx);
        break;
      case 'ANCHOR_ALLOCATION':
        extractAnchor(ctx);
        break;
      case 'EXCHANGE_ISSUE_INFO':
        extractExchangeParameters(ctx);
        break;
      case 'PRICE_BAND_AD':
        if (parsed.pages.some((p) => p.text.replace(/\s/g, '').length > 200)) extractPriceBandAd(ctx);
        else ctx.notes.push('No readable text; nothing extracted.');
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
      default:
        ctx.notes.push('Registered for reference; this document type has no extractor.');
    }
  } catch (e) {
    ctx.notes.push(`Extraction error: ${(e as Error).message}`);
  }
  // Document-level dates used for point-in-time checks
  if (!doc.versionDate) {
    const byKey = (k: string) => ctx.out.find((c) => c.fieldKey === k)?.value as string | undefined;
    doc.versionDate = (doc.docType === 'RHP' ? byKey('issue.rhpDate') : doc.docType === 'ANCHOR_ALLOCATION' ? byKey('anchor.date') : undefined) ?? null;
  }
  ctx.notes.push(`${ctx.out.length} values extracted in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
  return ctx;
}
