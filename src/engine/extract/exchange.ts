// Exchange issue information (NSE / BSE "security parameters" circulars, pre- and post-anchor).

import { parseDate } from '../util/dates';
import { parseNumber } from '../util/numbers';
import { add, ExtractContext, firstFlat, first, intOf, lineBox, TextHit } from './common';

function hit(ctx: ExtractContext, key: string, value: any, h: TextHit | null, conf = 0.96, extra: Record<string, any> = {}) {
  if (!h || value === null || value === undefined) return;
  add(ctx, key, value, { raw: h.match[0], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: conf, method: 'pattern', ...extra });
}

export function extractExchangeParameters(ctx: ExtractContext): void {
  const P = ctx.parsed;
  const post = /anchor reservation portion|Post-Anchor/i.test(P.pages.map((p) => p.text).join('\n'));
  ctx.doc.versionLabel = post ? 'post-anchor' : 'pre-anchor';

  let h = first(P, /^Security symbol\s+([A-Z0-9&-]{2,20})$/im);
  hit(ctx, 'mkt.symbol', h?.match[1], h, 0.97);
  h = first(P, /^Company Name\s+(.+?(?:Limited|Ltd\.?))$/im);
  hit(ctx, 'issuer.name', h?.match[1].trim(), h, 0.96);
  h = firstFlat(P, /Offer for Sale of up to ([\d,]+)\s+Equity Shares/i);
  hit(ctx, 'issue.totalOfferShares', h ? intOf(h.match[1]) : null, h, 0.96);
  hit(ctx, 'issue.ofsShares', h ? intOf(h.match[1]) : null, h, 0.95);
  h = firstFlat(P, /Employee Reservation Portion of up to ([\d,]+)\s+Equity Shares/i);
  hit(ctx, 'issue.employeeReservationShares', h ? intOf(h.match[1]) : null, h, 0.96);
  h = firstFlat(P, /Anchor reservation portion of ([\d,]+)\s+Equity Shares/i);
  hit(ctx, 'anchor.shares', h ? intOf(h.match[1]) : null, h, 0.95);
  h = firstFlat(P, /Face Value\s+Rs\.?\s*([\d.]+)\s+per Equity Share/i);
  hit(ctx, 'issue.faceValue', h ? +h.match[1] : null, h, 0.97);
  h = firstFlat(P, /Price Range\s+Rs\.?\s*([\d,.]+)\s+to\s+Rs\.?\s*([\d,.]+)\s+per Equity Share/i);
  if (h) {
    hit(ctx, 'issue.priceBandLow', parseNumber(h.match[1]).value, h, 0.97, { precision: 1 });
    hit(ctx, 'issue.priceBandHigh', parseNumber(h.match[2]).value, h, 0.97, { precision: 1 });
  }
  h = firstFlat(P, /Discount\s+Rs\.?\s*([\d,.]+)\s+per Equity Share offered to Eligible Employees/i);
  hit(ctx, 'issue.employeeDiscount', h ? parseNumber(h.match[1]).value : null, h, 0.96);
  h = firstFlat(P, /Lot size\s+(\d+)\s+Equity shares/i);
  hit(ctx, 'issue.lotSize', h ? +h.match[1] : null, h, 0.97);
  h = first(P, /^Book Running Lead Managers\s+(.+)$/im);
  if (h) {
    const names = h.match[1].split(/\s+and\s+|,\s*/).map((s) => s.trim()).filter((s) => /Limited|Ltd/.test(s));
    hit(ctx, 'issue.brlms', names, h, 0.95);
  }
  h = first(P, /^Registrar to (?:the )?Issue\s+(.+?(?:Limited|Ltd\.?))$/im);
  hit(ctx, 'issue.registrar', h?.match[1], h, 0.95);
  h = firstFlat(P, /Issue Period\s+(\d{1,2}-[A-Za-z]{3}-\d{4})\s+to\s+(\d{1,2}-[A-Za-z]{3}-\d{4})/i);
  if (h) {
    hit(ctx, 'issue.openDate', parseDate(h.match[1]), h, 0.97);
    hit(ctx, 'issue.closeDate', parseDate(h.match[2]), h, 0.97);
  }
  h = firstFlat(P, /EQ \((Mainboard|SME)\) IPO/i);
  hit(ctx, 'issue.board', h ? (/sme/i.test(h.match[1]) ? 'SME' : 'Mainboard') : null, h, 0.95);
  h = first(P, /\bRetail\s+([\d,]{6,})\s/m);
  hit(ctx, 'issue.retailShares', h ? intOf(h.match[1]) : null, h, 0.9);
  h = first(P, /^2\s+([\d,]{6,})\s+Equity Shares/m);
  hit(ctx, 'issue.niiShares', h ? intOf(h.match[1]) : null, h, 0.88);
  if (post) {
    h = first(P, /^([\d,]{6,}) Equity Shares in in multiples/m);
    hit(ctx, 'issue.qibSharesExAnchor', h ? intOf(h.match[1]) : null, h, 0.85, { notes: ['QIB portion excluding the anchor portion (post-anchor circular)'] });
  }
}
