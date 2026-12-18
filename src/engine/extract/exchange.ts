// Exchange issue information (NSE / BSE "security parameters" circulars, pre- and post-anchor).

import { parseDate } from '../util/dates';
import { parseNumber } from '../util/numbers';
import { add, ExtractContext, firstFlat, first, intOf, keyValue, KeyValueHit, lineBox, noteUnread, TextHit } from './common';

function hit(ctx: ExtractContext, key: string, value: any, h: TextHit | null, conf = 0.96, extra: Record<string, any> = {}) {
  if (!h || value === null || value === undefined) return;
  add(ctx, key, value, { raw: h.match[0], page: h.page, excerpt: h.excerpt, bbox: lineBox(h.lines), confidence: conf, method: 'pattern', ...extra });
}

function kvHit(ctx: ExtractContext, key: string, value: any, kv: KeyValueHit | null, conf = 0.96, extra: Record<string, any> = {}) {
  if (!kv || value === null || value === undefined) return;
  add(ctx, key, value, { raw: kv.text, page: kv.page, excerpt: `${kv.label}: ${kv.text}`, bbox: lineBox(kv.lines), confidence: conf, method: 'pattern', ...extra });
}

/**
 * "A Limited, B Limited and C Limited" -> ["A Limited", "B Limited", "C Limited"]. A name that
 * itself contains "and" ("X Securities and Investments Limited") is kept whole, because a part
 * only ends a name when it ends in Limited or Ltd.
 */
export function companyList(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const part of text.split(/(,\s*|\s+and\s+)/)) {
    if (/^(?:,\s*|\s+and\s+)$/.test(part)) {
      if (cur) cur += part;
      continue;
    }
    cur += part;
    if (/\b(?:Limited|Ltd\.?)$/.test(cur.trim())) {
      out.push(cur.replace(/\s+/g, ' ').trim());
      cur = '';
    }
  }
  return out;
}

export function extractExchangeParameters(ctx: ExtractContext): void {
  const P = ctx.parsed;
  const post = /anchor reservation portion|Post[- ]?Anchor/i.test(P.pages.map((p) => p.text).join('\n'));
  ctx.doc.versionLabel = post ? 'post-anchor' : 'pre-anchor';

  let h = first(P, /^Security symbol\s+([A-Z0-9&-]{2,20})$/im);
  hit(ctx, 'mkt.symbol', h?.match[1], h, 0.97);
  h = first(P, /^Company Name\s+(.+?(?:Limited|Ltd\.?))$/im);
  hit(ctx, 'issuer.name', h?.match[1].trim(), h, 0.96);

  // Issue size: an offer for sale and/or a fresh issue, each stated as a number of shares or as
  // an amount. The total is a share count only when every part of the offer is one.
  const size = keyValue(P, /^Issue size$/i);
  if (size) {
    const t = size.text;
    const freshShares = /Fresh issue of up to ([\d,]+)\s+Equity Shares/i.exec(t);
    // a part sized as an amount, in any currency form, or as a placeholder count: its share count
    // depends on the final price
    const byAmount = (part: string) =>
      new RegExp(`${part} (?:of [^,]{0,40}?)?aggregating up\\s?to (?:Rs\\.?|₹|INR|\\[)`, 'i').test(t) || new RegExp(`${part} of (?:up\\s?to )?\\[[^\\]\\d]{0,3}\\]`, 'i').test(t);
    const freshAmount = byAmount('Fresh issue');
    const ofsShares = /Offer for Sale of up to ([\d,]+)\s+Equity Shares/i.exec(t);
    const ofsAmount = byAmount('Offer for Sale');
    if (ofsShares) kvHit(ctx, 'issue.ofsShares', intOf(ofsShares[1]), size, 0.95);
    if (freshShares) kvHit(ctx, 'issue.freshIssueShares', intOf(freshShares[1]), size, 0.95);
    const amountBased = freshAmount || ofsAmount;
    if (!amountBased) {
      if (ofsShares && !freshShares && !/Fresh\s+issue/i.test(t)) kvHit(ctx, 'issue.totalOfferShares', intOf(ofsShares[1]), size, 0.96, { notes: ['Offer for sale only: the offer size is the offer for sale'] });
      else if (freshShares && !ofsShares && !/Offer for Sale/i.test(t)) kvHit(ctx, 'issue.totalOfferShares', intOf(freshShares[1]), size, 0.96, { notes: ['Fresh issue only'] });
      else if (freshShares && ofsShares)
        kvHit(ctx, 'issue.totalOfferShares', intOf(freshShares[1])! + intOf(ofsShares[1])!, size, 0.94, {
          method: 'derived-in-source',
          derivedFrom: ['issue.freshIssueShares', 'issue.ofsShares'],
          notes: ['Fresh issue shares plus offer for sale shares, both stated in the issue size'],
        });
    } else {
      noteUnread(ctx, ['issue.totalOfferShares'], `Issue size is stated partly as an amount ("${t.slice(0, 160)}"); the number of shares offered depends on the final price and is not read from this circular.`);
    }
    // SME issues: "(including Market Maker portion of 2,22,400 Equity Shares and Anchor Allocation
    // 10,24,000 Equity Shares)", or "Anchor Allocation portion of 13,86,000 Equity Shares"; the
    // anchor figure is the allocation made, so only after it is made
    const mm = /Market Maker (?:Reservation )?portion of (?:up ?to )?([\d,]+)\s+Equity Shares/i.exec(t);
    if (mm) kvHit(ctx, 'issue.marketMakerShares', intOf(mm[1]), size, 0.95);
    const anc = /Anchor Allocation (?:portion )?(?:of )?([\d,]+)\s+Equity Shares/i.exec(t);
    if (anc && post) kvHit(ctx, 'anchor.shares', intOf(anc[1]), size, 0.95);
  }
  h = firstFlat(P, /Employee Reservation Portion of up to ([\d,]+)\s+Equity Shares/i);
  hit(ctx, 'issue.employeeReservationShares', h ? intOf(h.match[1]) : null, h, 0.96);
  h = firstFlat(P, /Anchor reservation portion of ([\d,]+)\s+Equity Shares/i);
  hit(ctx, 'anchor.shares', h ? intOf(h.match[1]) : null, h, 0.95);
  h = firstFlat(P, /Face Value\s+Rs\.?\s*([\d.]+)(?:\/-)?\s+per Equity Share/i);
  hit(ctx, 'issue.faceValue', h ? +h.match[1] : null, h, 0.97);
  h = firstFlat(P, /Price Range\s+Rs\.?\s*([\d,]+(?:\.\d+)?)(?:\/-)?\s+to\s+Rs\.?\s*([\d,]+(?:\.\d+)?)(?:\/-)?\s+per Equity Share/i);
  if (h) {
    hit(ctx, 'issue.priceBandLow', parseNumber(h.match[1]).value, h, 0.97, { precision: 1 });
    hit(ctx, 'issue.priceBandHigh', parseNumber(h.match[2]).value, h, 0.97, { precision: 1 });
  }
  h = firstFlat(P, /Discount\s+(?:of\s+)?Rs\.?\s*([\d,.]+?)(?:\/-)?\s+per Equity Share[^.]{0,45}?offered to Eligible Employees/i);
  hit(ctx, 'issue.employeeDiscount', h ? parseNumber(h.match[1]).value : null, h, 0.96);
  h = firstFlat(P, /Lot size\s+(\d+)\s+Equity shares/i);
  hit(ctx, 'issue.lotSize', h ? +h.match[1] : null, h, 0.97);
  const brlm = keyValue(P, /^Book Running Lead Managers?$/i);
  if (brlm) {
    const names = companyList(brlm.text.replace(/\(\s*formerly[^)]*\)?/gi, ' '));
    if (names.length) kvHit(ctx, 'issue.brlms', names, brlm, 0.95);
  }
  const reg = keyValue(P, /^Registrar to (?:the )?Issue$/i);
  const regName = reg ? /^(.+?(?:Limited|Ltd\.?))(?:\s|$)/.exec(reg.text) : null;
  kvHit(ctx, 'issue.registrar', regName?.[1], reg, 0.95);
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
