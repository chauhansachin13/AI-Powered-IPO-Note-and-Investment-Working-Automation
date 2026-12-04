// Red herring prospectus extractor. Works on the parsed text layer; every candidate carries the
// physical page, printed page, section and the excerpt it was read from. Figures the RHP leaves
// blank ([●]) are never filled in here: they come from later filings (price band ad, anchor letter).

import type { ParsedPage, TableValue } from '../types';
import { parseDate } from '../util/dates';
import { cleanProse, splitSentences, titleCase } from '../util/text';
import { MoneyScale, parseNumber } from '../util/numbers';
import { periodFromHeader } from '../catalog/periods';
import {
  add,
  confidenceForPage,
  ExtractContext,
  first,
  firstFlat,
  intOf,
  lineBox,
  money,
  pagesIn,
  search,
  searchFlat,
  TextHit,
} from './common';
import { extractKpiTable, extractStatementRows, readStatementTables } from './statements';

const sec = (re: RegExp) => ({ section: re });
const COVER = { from: 1, to: 5 };

function hitBox(h: TextHit) {
  return lineBox(h.lines);
}

function addHit(ctx: ExtractContext, key: string, value: any, h: TextHit, conf = 0.97, extra: Partial<Parameters<typeof add>[3]> = {}) {
  return add(ctx, key, value, {
    raw: h.match[0],
    page: h.page,
    excerpt: h.excerpt,
    bbox: hitBox(h),
    confidence: confidenceForPage(h.page, conf),
    method: 'pattern',
    ...extra,
  });
}

/** Pick the document-wide money scale from "Certain conventions" ("in ₹ million"). */
export function documentScale(ctx: ExtractContext): MoneyScale {
  const h = firstFlat(ctx.parsed, /(?:all figures|financial information)[^.]{0,200}?(?:in|are presented in)\s+(?:₹|rupees|INR)?\s*(million|crore|lakh)/i, { from: 1, to: 40 });
  if (h) return h.match[1].toLowerCase() === 'crore' ? 'CRORE' : h.match[1].toLowerCase() === 'lakh' ? 'LAKH' : 'MILLION';
  return 'MILLION';
}

// ---------------------------------------------------------------------------
// Cover pages
// ---------------------------------------------------------------------------

function cover(ctx: ExtractContext) {
  const P = ctx.parsed;
  let h = first(P, /^RED HERRING PROSPECTUS\s*\n\s*Dated\s+([A-Za-z]+ \d{1,2}, \d{4})/m, COVER);
  if (h) addHit(ctx, 'issue.rhpDate', parseDate(h.match[1]), h, 0.98);

  h = first(P, /^([A-Z][A-Z0-9&.,'’() -]{3,80}\bLIMITED)\s*$/m, COVER);
  if (h) addHit(ctx, 'issuer.name', titleCase(h.match[1]).replace(/\bLimited\b/i, 'Limited'), h, 0.96);

  h = firstFlat(P, /CORPORATE IDENTITY NUMBER:?\s*([LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6})/i, COVER);
  if (h) addHit(ctx, 'issuer.cin', h.match[1], h, 0.98);

  h = firstFlat(P, /OUR PROMOTERS?:\s*([A-Z][A-Z .,'’&-]+?)(?=\s+(?:DETAILS|INITIAL|CORPORATE|REGISTERED|\n|$))/, COVER);
  if (h) {
    const names = h.match[1]
      .split(/,|\bAND\b/)
      .map((s) => titleCase(s.trim()))
      .filter((s) => s.length > 2);
    addHit(ctx, 'issuer.promoters', names, h, 0.95);
  }

  h = firstFlat(P, /Registered Office:\s*([^;]{10,200}?India)/i, COVER);
  if (h) addHit(ctx, 'issuer.registeredOffice', cleanProse(h.match[1]), h, 0.9);

  // total offer
  h = firstFlat(P, /INITIAL PUBLIC OFFER(?:ING)? OF UP TO ([\d,]+) EQUITY SHARES/i, COVER);
  if (h) addHit(ctx, 'issue.totalOfferShares', intOf(h.match[1]), h, 0.98);

  // issue type
  const fresh = firstFlat(P, /FRESH ISSUE OF UP TO ([\d,]+) EQUITY SHARES/i, COVER);
  const ofs = firstFlat(P, /OFFER FOR SALE/i, COVER);
  const typeHit = firstFlat(P, /DETAILS OF THE OFFER TO PUBLIC.{0,200}?(Offer for Sale|Fresh Issue(?: and Offer for Sale)?)/i, COVER) ?? fresh ?? ofs;
  if (typeHit) {
    const type = fresh && ofs ? 'Fresh issue and offer for sale' : fresh ? 'Fresh issue' : 'Offer for sale';
    addHit(ctx, 'issue.type', type, typeHit, 0.95);
    if (fresh) addHit(ctx, 'issue.freshIssueShares', intOf(fresh.match[1]), fresh, 0.97);
    else {
      const na = firstFlat(P, /Offer for\s+Not\s+Sale\s+applicable|FRESH ISSUE SIZE.{0,80}?Not\s+applicable/i, COVER) ?? typeHit;
      add(ctx, 'issue.freshIssueShares', 0, {
        raw: 'Not applicable',
        page: na.page,
        excerpt: 'Details of the offer to public: fresh issue size - Not applicable (offer for sale only)',
        bbox: hitBox(na),
        confidence: 0.93,
        method: 'derived-in-source',
      });
    }
  }

  h = firstFlat(P, /RESERVATION OF UP TO ([\d,]+) EQUITY SHARES[^.]{0,200}?ELIGIBLE EMPLOYEES/i, COVER);
  if (h) addHit(ctx, 'issue.employeeReservationShares', intOf(h.match[1]), h, 0.97);

  // face value: the most frequent "face value of ₹X" on the cover
  const fvHits = searchFlat(P, /FACE VALUE OF (?:THE EQUITY SHARES? IS )?₹\s?(\d+(?:\.\d+)?)\s*EACH/i, COVER);
  if (fvHits.length) {
    const counts = new Map<string, number>();
    for (const x of fvHits) counts.set(x.match[1], (counts.get(x.match[1]) ?? 0) + 1);
    const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const hit = fvHits.find((x) => x.match[1] === best)!;
    addHit(ctx, 'issue.faceValue', +best, hit, 0.98, { notes: [`Stated ${counts.get(best)} times on the cover pages`] });
  }

  // allocation percentages
  h = firstFlat(P, /not more than (\d{1,2})% of the Net Offer shall be (?:available for allocation|allocated)[^.]{0,120}?(?:Qualified Institutional Buyers|QIBs)/i, COVER);
  if (h) addHit(ctx, 'issue.qibPortionPct', +h.match[1], h, 0.96);
  h = firstFlat(P, /not less than (\d{1,2})% of the Net Offer shall be available for allocation to Non-Institutional/i, COVER);
  if (h) addHit(ctx, 'issue.niiPortionPct', +h.match[1], h, 0.96);
  h = firstFlat(P, /not less than (\d{1,2})% of the Net Offer shall be available for allocation to Retail/i, COVER);
  if (h) addHit(ctx, 'issue.retailPortionPct', +h.match[1], h, 0.96);

  // listing
  h = firstFlat(P, /proposed to be listed on[^.]{0,120}?(BSE)[^.]{0,80}?(National Stock Exchange)/i, COVER);
  if (h) addHit(ctx, 'issue.exchanges', ['BSE', 'NSE'], h, 0.95);
  const sme = firstFlat(P, /\b(SME Platform|NSE EMERGE|EMERGE Platform|BSE SME)\b/i, COVER);
  const mb = firstFlat(P, /Regulation 6\(1\) of the (?:Securities and Exchange Board of India|SEBI ICDR)/i, COVER) ?? firstFlat(P, /MAIN BOARD/i, COVER);
  if (sme) addHit(ctx, 'issue.board', 'SME', sme, 0.9);
  else if (mb) addHit(ctx, 'issue.board', 'Mainboard', mb, 0.9, { notes: ['Offer under Regulation 6(1) of SEBI ICDR; no SME platform reference on the cover'] });

  // book running lead managers and registrar (cover table)
  const brlmBlock = firstFlat(P, /BOOK RUNNING LEAD MANAGERS?(.{0,1400}?)REGISTRAR TO THE OFFER(.{0,500}?)(?:BID\/OFFER PERIOD|BID\/ OFFER|$)/i, COVER);
  if (brlmBlock) {
    const names = Array.from(brlmBlock.match[1].replace(/\(formerly known as[^)]*\)/gi, ' ').matchAll(/([A-Z][A-Za-z&.]+(?: [A-Z][A-Za-z&.]+){0,5} (?:Limited|Ltd\.?))/g)).map((m) => m[1].trim());
    const uniq = Array.from(new Set(names)).filter((n) => !/^(Lodha|Centrium|Cnergy|Place|Floor)/.test(n));
    if (uniq.length) addHit(ctx, 'issue.brlms', uniq, brlmBlock, 0.9);
    const regText = brlmBlock.match[2].replace(/NAME OF THE REGISTRAR|CONTACT PERSON|TELEPHONE AND E-?\s?MAIL|E-?MAIL/gi, ' ');
    const reg = /([A-Z][A-Za-z&.]+(?: [A-Z][A-Za-z&.]+){0,4} (?:Limited|Ltd\.?|Private Limited))/.exec(regText);
    if (reg) addHit(ctx, 'issue.registrar', reg[1], brlmBlock, 0.9);
  }

  sellingShareholders(ctx);
}

/** Selling shareholders from the cover paragraph; cost of acquisition from the cover table. */
function sellingShareholders(ctx: ExtractContext) {
  const P = ctx.parsed;
  const h = firstFlat(P, /THROUGH AN OFFER FOR SALE(.{50,4000}?)\(?["“]?OFFERED SHARES["”]?\)/i, COVER);
  if (!h) return;
  const body = h.match[1];
  // split into categories by the collective-name brackets
  const cats: { cat: string; re: RegExp }[] = [
    { cat: 'Promoter', re: /PROMOTER SELLING SHAREHOLDERS?["”]?\)/i },
    { cat: 'Promoter group', re: /PROMOTER GROUP SELLING SHAREHOLDERS?["”]?\)/i },
    { cat: 'Investor', re: /INVESTOR SELLING SHAREHOLDERS?["”]?\)/i },
    { cat: 'Other', re: /OTHER SELLING SHAREHOLDERS?["”]?/i },
  ];
  const segments: { cat: string; text: string }[] = [];
  let rest = body;
  for (const c of cats) {
    const m = c.re.exec(rest);
    if (!m) continue;
    segments.push({ cat: c.cat, text: rest.slice(0, m.index) });
    rest = rest.slice(m.index + m[0].length);
  }
  const rows: { name: string; cat: string; shares: number }[] = [];
  for (const s of segments) {
    for (const m of s.text.matchAll(/UP TO ([\d,]+) EQUITY SHARES OF FACE VALUE OF ₹\s?\d+ EACH(?: AGGREGATING TO ₹\s?\[[^\]]*\] MILLION)? BY ([A-Z][A-Za-z0-9 .’'&-]+?)(?=\*|,|\s+\(|\s+AND\s+UP|\s+AND\s*$|$)/gi)) {
      let name = m[2].replace(/\s+AND\s*$/i, '').trim();
      name = name.replace(/\s+/g, ' ');
      rows.push({ name: titleCase(name).replace(/\bLlp\b/, 'LLP').replace(/\bL\.p\./i, 'L.P.').replace(/\bPte\b/, 'Pte'), cat: s.cat, shares: intOf(m[1]) ?? 0 });
    }
  }
  if (!rows.length) return;
  // weighted average cost of acquisition from the cover table (page 1)
  const waca = new Map<string, string>();
  for (const page of pagesIn(P, { from: 1, to: 3 })) {
    for (const ln of page.lines) {
      const m = /(Promoter Selling|Promoter Group Selling|Investor Selling|Other Selling)[^\d]*Up to ([\d,]+) Equity Shares of face value(?: of)?\s+(Nil\^?|Negligible|[\d.]+)/i.exec(ln.text);
      if (m) waca.set(m[2], m[3].replace('^', ''));
    }
  }
  const table: TableValue = {
    columns: ['Selling shareholder', 'Category', 'Shares offered', 'Weighted average cost of acquisition (₹ per share)'],
    rows: rows.map((r) => [r.name, r.cat, r.shares, waca.get(r.shares.toLocaleString('en-US')) ?? null]),
  };
  addHit(ctx, 'issue.sellingShareholders', table, h, 0.9, {
    raw: `${rows.length} selling shareholders`,
    excerpt: `Cover page: offer for sale by ${rows.length} selling shareholders (${rows.map((r) => `${r.name} ${r.shares.toLocaleString('en-IN')}`).slice(0, 4).join('; ')}; ...)`,
  });
  const promoterOfs = rows.filter((r) => r.cat === 'Promoter' || r.cat === 'Promoter group').reduce((s, r) => s + r.shares, 0);
  addHit(ctx, 'cap.promoterOfsShares', promoterOfs, h, 0.9, {
    method: 'derived-in-source',
    raw: rows.filter((r) => r.cat.startsWith('Promoter')).map((r) => r.shares).join(' + '),
    excerpt: `Promoter and promoter group selling shareholders: ${rows
      .filter((r) => r.cat.startsWith('Promoter'))
      .map((r) => `${r.name} up to ${r.shares.toLocaleString('en-IN')}`)
      .join('; ')}`,
    notes: ['Sum of shares offered by promoter and promoter group selling shareholders'],
  });
  const totalOfs = rows.reduce((s, r) => s + r.shares, 0);
  addHit(ctx, 'issue.ofsShares', totalOfs, h, 0.9, {
    method: 'derived-in-source',
    raw: `${rows.length} selling shareholders`,
    notes: ['Sum of shares offered by each selling shareholder on the cover page'],
  });
}

// ---------------------------------------------------------------------------
// The Offer, capital structure, objects
// ---------------------------------------------------------------------------

function theOffer(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = sec(/^THE OFFER$/i);
  let h = firstFlat(P, /Offer for Sale\s*\(\d\)\s*Up to ([\d,]+) Equity Shares/i, S);
  if (h) addHit(ctx, 'issue.ofsShares', intOf(h.match[1]), h, 0.97);
  h = firstFlat(P, /Fresh Issue\s*(?:\(\d\))*\s*Up to ([\d,]+) Equity Shares/i, S);
  if (h) addHit(ctx, 'issue.freshIssueShares', intOf(h.match[1]), h, 0.97);
  h = firstFlat(P, /Employee Reservation Portion\s*(?:\(\d\))*\s*Up to ([\d,]+) Equity Shares/i, S);
  if (h) addHit(ctx, 'issue.employeeReservationShares', intOf(h.match[1]), h, 0.97);
  h = firstFlat(P, /Equity Shares outstanding prior to and after the Offer[^0-9]{0,80}?([\d,]{7,}) Equity Shares/i, S);
  if (h) {
    addHit(ctx, 'cap.preIssueShares', intOf(h.match[1]), h, 0.97);
    addHit(ctx, 'cap.postIssueShares', intOf(h.match[1]), h, 0.97, { notes: ['Offer for sale only: share count unchanged by the offer'] });
  } else {
    h = firstFlat(P, /Equity Shares outstanding prior to the Offer[^0-9]{0,80}?([\d,]{7,}) Equity Shares/i, S);
    if (h) addHit(ctx, 'cap.preIssueShares', intOf(h.match[1]), h, 0.97);
    h = firstFlat(P, /Equity Shares outstanding after the Offer[^0-9]{0,80}?([\d,]{7,}) Equity Shares/i, S);
    if (h) addHit(ctx, 'cap.postIssueShares', intOf(h.match[1]), h, 0.97);
  }
  h = firstFlat(P, /Use of proceeds of the Offer\s+(.{20,220}?\.)/i, S);
  if (h) addHit(ctx, 'objects.summary', cleanProse(h.match[1]), h, 0.93);
}

function capitalStructure(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = sec(/CAPITAL STRUCTURE/i);
  let h = firstFlat(P, /PAID-UP SHARE CAPITAL BEFORE THE OFFER\s*\d?\.?\s*([\d,]{7,}) Equity Shares/i, S);
  if (h) addHit(ctx, 'cap.preIssueShares', intOf(h.match[1]), h, 0.97);
  h = firstFlat(P, /PAID-UP SHARE CAPITAL AFTER THE OFFER\*?\s*\d?\.?\s*([\d,]{7,}) Equity Shares/i, S);
  if (h) addHit(ctx, 'cap.postIssueShares', intOf(h.match[1]), h, 0.95);

  // shareholding pattern (category-wise)
  for (const page of pagesIn(P, S)) {
    if (!/shareholding pattern/i.test(page.text)) continue;
    const lines = page.lines;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].text;
      const prom = /^\(A\)\s+Promoters?\s+\d+\s+([\d,]{6,})\s+.*?\s(\d{1,3}\.\d{2})\s/.exec(t);
      if (prom) {
        const box = lineBox(lines.slice(i, i + 3));
        add(ctx, 'cap.promoterPreShares', intOf(prom[1]), {
          raw: prom[1], page, excerpt: `Shareholding pattern — (A) Promoters and Promoter Group: ${prom[1]} shares, ${prom[2]}%`, bbox: box,
          locator: 'Capital Structure: Our shareholding pattern', confidence: confidenceForPage(page, 0.96), method: 'table',
        });
        add(ctx, 'cap.promoterPrePct', +prom[2], {
          raw: prom[2], page, excerpt: `Shareholding pattern — (A) Promoters and Promoter Group: ${prom[2]}% of total shares`, bbox: box,
          locator: 'Capital Structure: Our shareholding pattern', confidence: confidenceForPage(page, 0.96), method: 'table', precision: 0.01,
        });
      }
      const trust = /^\(C2\)\s+Shares held\s+\d+\s+([\d,]{5,})\s/.exec(t);
      if (trust && /Employee/i.test(lines.slice(i, i + 4).map((l) => l.text).join(' '))) {
        add(ctx, 'cap.nonPublicOtherShares', intOf(trust[1]), {
          raw: trust[1], page, excerpt: `Shareholding pattern — (C2) Shares held by Employee Trusts: ${trust[1]}`, bbox: lineBox(lines.slice(i, i + 4)),
          locator: 'Capital Structure: Our shareholding pattern', confidence: confidenceForPage(page, 0.95), method: 'table',
        });
      }
    }
  }
}

function objects(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = sec(/OBJECTS OF THE (OFFER|ISSUE)/i);
  const h =
    firstFlat(P, /(The objects of the Offer are[^.]{10,400}\.)/i, S) ??
    firstFlat(P, /(Our Company will not receive any (?:portion of the )?proceeds (?:from|of) the Offer[^.]{0,200}\.)/i, S);
  if (h) addHit(ctx, 'objects.summary', cleanProse(h.match[1]), h, 0.95);
  // fresh issue: utilisation table rows "(object) (amount)" under "Utilisation of Net Proceeds"
  const table = firstFlat(P, /(?:Utilisation|Utilization) of (?:the )?Net Proceeds/i, S);
  if (table) {
    const rows: (string | number | null)[][] = [];
    for (const ln of table.page.lines) {
      const m = /^(?:\d+\.\s*)?([A-Za-z][^\d]{8,140}?)\s+([\d,]+\.\d{2})$/.exec(ln.text);
      if (m && !/total/i.test(m[1])) rows.push([cleanProse(m[1]), parseNumber(m[2]).value]);
    }
    if (rows.length) addHit(ctx, 'objects.freshIssueUse', { columns: ['Object', 'Amount (₹ million)'], rows }, table, 0.85);
  }
}

// ---------------------------------------------------------------------------
// Bid/offer programme, rating, business, risks, contingent liabilities, litigation
// ---------------------------------------------------------------------------

function programme(ctx: ExtractContext) {
  const P = ctx.parsed;
  let h = firstFlat(P, /BID\/\s?OFFER OPENS ON\s*(?:\(\d\))*\s*((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+ \d{1,2}, \d{4})/i, { section: /TERMS OF THE OFFER|OFFER STRUCTURE/i });
  if (h) addHit(ctx, 'issue.openDate', parseDate(h.match[1]), h, 0.97);
  h = firstFlat(P, /BID\/\s?OFFER CLOSES ON\s*(?:\(\d\))*\s*((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+ \d{1,2}, \d{4})/i, { section: /TERMS OF THE OFFER|OFFER STRUCTURE/i });
  if (h) addHit(ctx, 'issue.closeDate', parseDate(h.match[1]), h, 0.97);
  h =
    firstFlat(P, /Anchor Investor Bidding Date will be[^.]{0,80}?i\.e\.,?\s*((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+ \d{1,2}, \d{4})/i, { section: /TERMS OF THE OFFER|OFFER STRUCTURE/i }) ??
    firstFlat(P, /Anchor Investor Bidding\s+The date being\s+((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+[A-Za-z]+ \d{1,2}, \d{4})/i, { section: /DEFINITIONS/i });
  if (h) addHit(ctx, 'issue.anchorBidDate', parseDate(h.match[1]), h, 0.96);
}

function rating(ctx: ExtractContext) {
  const P = ctx.parsed;
  const h = firstFlat(
    P,
    /long[- ]term rating of\s+([A-D]{1,3}[+-]?)\s*\/\s*(Stable|Positive|Negative|Developing)(?:\s+and a\s+short[- ]term rating of\s+([A-D]\d\+?))?\s+by\s+([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+){0,3} (?:Limited|Ltd\.?))/i,
  );
  if (h) {
    addHit(ctx, 'rating.longTerm', h.match[1].toUpperCase(), h, 0.95);
    addHit(ctx, 'rating.outlook', titleCase(h.match[2]), h, 0.95);
    if (h.match[3]) addHit(ctx, 'rating.shortTerm', h.match[3].toUpperCase(), h, 0.93);
    addHit(ctx, 'rating.agency', h.match[4], h, 0.93);
    return;
  }
  const g = firstFlat(P, /(CRISIL|ICRA|CARE|India Ratings|Acuite|Infomerics|Brickwork)[^.]{0,80}?\b(AAA|AA[+-]?|A[+-]?|BBB[+-]?|BB[+-]?|B[+-]?)\b\s*\(?\s*(Stable|Positive|Negative)/i);
  if (g) {
    addHit(ctx, 'rating.longTerm', g.match[2].toUpperCase(), g, 0.85);
    addHit(ctx, 'rating.outlook', titleCase(g.match[3]), g, 0.85);
    addHit(ctx, 'rating.agency', g.match[1], g, 0.8);
  }
}

function business(ctx: ExtractContext) {
  const P = ctx.parsed;
  const h =
    firstFlat(P, /((?:Our Company is|We are) (?:an?|one of|the) [^.]{20,320}(?:manufacturer|company|provider|player|OEM)[^.]{0,200}\.)/i, sec(/^OUR BUSINESS$/i)) ??
    firstFlat(P, /((?:Our Company is|We are) (?:an?|one of|the) [^.]{20,400}\.)/i, sec(/^OUR BUSINESS$/i));
  if (h) addHit(ctx, 'issuer.business', cleanProse(h.match[1]), h, 0.9);
}

function risks(ctx: ExtractContext) {
  const P = ctx.parsed;
  const pages = pagesIn(P, sec(/RISK FACTORS/i));
  const items: { n: number; text: string; page: ParsedPage }[] = [];
  let expect = 1;
  for (const page of pages) {
    const lines = page.lines;
    for (let i = 0; i < lines.length && items.length < 12; i++) {
      const m = /^(\d{1,2})\.\s+([A-Z][^]*)$/.exec(lines[i].text.trim());
      if (!m || +m[1] !== expect) continue;
      let text = m[2];
      let j = i + 1;
      while (!/[.?]$/.test(text.trim()) && j < lines.length && j < i + 5) {
        text += ' ' + lines[j].text.trim();
        j++;
      }
      if (text.length < 30) continue;
      items.push({ n: expect, text: cleanProse(text), page });
      expect++;
    }
    if (items.length >= 12) break;
  }
  if (!items.length) return;
  const top = items.slice(0, 10);
  const table: TableValue = {
    columns: ['#', 'Risk factor', 'Printed page in RHP'],
    rows: top.map((r) => [r.n, r.text, r.page.printedPage ?? String(r.page.pageNo)]),
  };
  add(ctx, 'risk.topRisks', table, {
    raw: `${top.length} risk factor headings`,
    page: top[0].page,
    excerpt: top.map((r) => `${r.n}. ${r.text}`).join(' | '),
    locator: 'Section II - Risk Factors (first risk factors as presented)',
    confidence: 0.85,
    method: 'pattern',
    notes: top.map((r) => `Risk ${r.n}: physical page ${r.page.pageNo}${r.page.printedPage ? ` (printed ${r.page.printedPage})` : ''}`),
  });
  const lit = items.find((r) => /litigation|legal proceedings|proceedings/i.test(r.text));
  if (lit) {
    add(ctx, 'risk.litigation', lit.text, {
      raw: lit.text,
      page: lit.page,
      excerpt: `${lit.n}. ${lit.text}`,
      locator: 'Risk Factors',
      confidence: 0.8,
      method: 'pattern',
    });
  }
}

function contingentLiabilities(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = sec(/CONTINGENT LIABILITIES/i);
  const page = pagesIn(P, S)[0];
  if (!page) return;
  const asAt = /as at ([A-Za-z]+ \d{1,2}, \d{4})/i.exec(page.text);
  const scaleM = /\(in ₹\s*(millions?|crores?|lakhs?)\)/i.exec(page.text);
  const tot = first(P, /^Total\s+([\d,]+\.\d{2})$/m, { pages: [page.pageNo] });
  if (tot && scaleM) {
    const scale: MoneyScale = /crore/i.test(scaleM[1]) ? 'CRORE' : /lakh/i.test(scaleM[1]) ? 'LAKH' : 'MILLION';
    const m = money(tot.match[1], scale);
    if (m)
      addHit(ctx, 'risk.contingentLiabilities', m.value, tot, 0.95, {
        method: 'table',
        precision: m.precision,
        observedAt: asAt ? parseDate(asAt[1]) : null,
        excerpt: `Summary of contingent liabilities${asAt ? ` as at ${asAt[1]}` : ''}: Total ${tot.match[1]} (₹ ${scaleM[1]})`,
      });
  }
  const mat = firstFlat(P, /i\.e\.,?\s*₹\s?([\d.,]+) million\s*\(["“]Materiality Amount["”]\)/i);
  if (mat) {
    const m = money(mat.match[1], 'MILLION');
    if (m) addHit(ctx, 'risk.materialityThreshold', m.value, mat, 0.93, { precision: m.precision });
  }
}

// ---------------------------------------------------------------------------
// Basis for offer price
// ---------------------------------------------------------------------------

function periodFromRowDate(text: string): string | null {
  const p = periodFromHeader(text, '');
  return p ? p.key : null;
}

function basisForOfferPrice(ctx: ExtractContext) {
  const P = ctx.parsed;
  const S = sec(/BASIS FOR (OFFER|ISSUE) PRICE/i);
  const pages = pagesIn(P, S);
  type Block = 'eps' | 'ronw' | 'nav' | 'peers' | null;
  let block: Block = null;
  const peerRows: { cells: (string | number | null)[]; page: ParsedPage; lines: any[] }[] = [];
  let currentPeer: { cells: (string | number | null)[]; page: ParsedPage; lines: any[] } | null = null;
  for (const page of pages) {
    for (const ln of page.lines) {
      const t = ln.text.trim();
      if (/^\(a\)\s+Basic and Diluted Earnings/i.test(t)) block = 'eps';
      else if (/^\(b\)\s+Price\s*\/\s*Earning/i.test(t)) block = null;
      else if (/^\(d\)\s+Return on Net Worth/i.test(t)) block = 'ronw';
      else if (/^\(e\)\s+Net Asset Value/i.test(t)) block = 'nav';
      else if (/^\(f\)\s+Comparison of accounting ratios/i.test(t)) block = 'peers';
      else if (/^Key Performance Indicators/i.test(t) || /^Source:/i.test(t)) {
        if (block === 'peers' && currentPeer) {
          peerRows.push(currentPeer);
          currentPeer = null;
        }
        if (/^Key Performance Indicators/i.test(t)) block = null;
      }
      if (!block) continue;
      const box = lineBox([ln]);
      if (block === 'eps' || block === 'ronw') {
        const dm = /^(?:As (?:on|at) )?([A-Za-z]+ \d{1,2}, \d{4})\s+(.*)$/.exec(t);
        const wm = /^Weighted Average\s+(.*)$/i.exec(t);
        const nums = (s: string) => (s.match(/\(?-?\d[\d,]*\.\d+\)?/g) ?? []).map((x) => ({ raw: x, v: parseNumber(x).value as number }));
        if (dm) {
          const pk = periodFromRowDate(dm[1]);
          const vals = nums(dm[2]);
          if (!pk || !vals.length) continue;
          if (block === 'eps') {
            if (vals[0]) add(ctx, 'fin.epsBasic', vals[0].v, { period: pk, raw: vals[0].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: basic and diluted EPS', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01 });
            if (vals[1]) add(ctx, 'fin.epsDiluted', vals[1].v, { period: pk, raw: vals[1].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: basic and diluted EPS', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01 });
          } else {
            add(ctx, 'val.ronw', vals[0].v, { period: pk, raw: vals[0].raw, page, excerpt: `Basis for Offer Price (d) RoNW — ${t}`, bbox: box, locator: 'Basis for Offer Price: return on net worth', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01, notes: /\*/.test(t) ? ['Not annualised'] : undefined });
          }
        } else if (wm) {
          const vals = nums(wm[1]);
          if (block === 'eps' && vals.length >= 2) {
            add(ctx, 'val.epsWeightedBasic', vals[0].v, { raw: vals[0].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: weighted average EPS', confidence: 0.95, method: 'table', precision: 0.01 });
            add(ctx, 'val.epsWeightedDiluted', vals[1].v, { raw: vals[1].raw, page, excerpt: `Basis for Offer Price (a) EPS — ${t}`, bbox: box, locator: 'Basis for Offer Price: weighted average EPS', confidence: 0.95, method: 'table', precision: 0.01 });
          }
          if (block === 'ronw' && vals.length >= 1) {
            add(ctx, 'val.ronwWeighted', vals[0].v, { raw: vals[0].raw, page, excerpt: `Basis for Offer Price (d) RoNW — ${t}`, bbox: box, locator: 'Basis for Offer Price: weighted average RoNW', confidence: 0.95, method: 'table', precision: 0.01 });
          }
        }
      } else if (block === 'nav') {
        const nm = /^As (?:on|at) ([A-Za-z]+ \d{1,2}, \d{4})\s+([\d,]+\.\d+)/i.exec(t);
        if (nm) {
          const pk = periodFromRowDate(nm[1]);
          if (pk) add(ctx, 'val.navPerShare', parseNumber(nm[2]).value, { period: pk, raw: nm[2], page, excerpt: `Basis for Offer Price (e) NAV per share — ${t}`, bbox: box, locator: 'Basis for Offer Price: net asset value per share', confidence: confidenceForPage(page, 0.95), method: 'table', precision: 0.01 });
        }
      } else if (block === 'peers') {
        const tokens = t.split(/\s+/);
        const numericIdx = tokens.map((x, i) => (/^\(?-?[\d,]+(\.\d+)?\)?$|^NA$/i.test(x) ? i : -1)).filter((i) => i >= 0);
        if (numericIdx.length >= 6) {
          if (currentPeer) peerRows.push(currentPeer);
          const firstNum = numericIdx[0];
          const head = tokens.slice(0, firstNum);
          const basis = head.find((x) => /^(Consolidated|Standalone)$/i.test(x)) ?? null;
          const name = head.filter((x) => !/^(Consolidated|Standalone)$/i.test(x)).join(' ');
          const nums = tokens.slice(firstNum).map((x) => (/^NA$/i.test(x) ? null : parseNumber(x).value));
          currentPeer = { cells: [name, basis, ...nums.slice(0, 8)], page, lines: [ln] };
        } else if (currentPeer && /^[A-Z(]/.test(t) && t.length < 40 && !/^(Name of|Source|Notes?)\b/i.test(t)) {
          currentPeer.cells[0] = `${currentPeer.cells[0]} ${t}`.trim();
          currentPeer.lines.push(ln);
        }
      }
    }
  }
  if (currentPeer) peerRows.push(currentPeer);
  if (peerRows.length >= 2) {
    const rows = peerRows.map((r) => {
      const name = String(r.cells[0]).replace(/^Our(?: Company)?$/i, 'Issuer (this company)').replace(/\s+/g, ' ');
      return [name, ...r.cells.slice(1)];
    });
    const peers: TableValue = {
      columns: ['Company', 'Basis', 'Revenue from operations (₹ mn)', 'Face value (₹)', 'Closing price (₹)', 'P/E (x)', 'EPS basic (₹)', 'EPS diluted (₹)', 'RoNW (%)', 'NAV per share (₹)'],
      rows,
    };
    add(ctx, 'val.peers', peers, {
      raw: `${rows.length} rows`,
      page: peerRows[0].page,
      excerpt: rows.map((r) => `${r[0]} P/E ${r[5] ?? 'NA'}`).join('; '),
      bbox: lineBox(peerRows.flatMap((r) => r.lines.filter((l: any) => r.page === peerRows[0].page))),
      locator: 'Basis for Offer Price: comparison of accounting ratios with listed industry peers',
      confidence: 0.88,
      method: 'table',
    });
  }
  // industry P/E sentence
  // numbers as digits with an optional decimal part, so a sentence's full stop is not read as part of one
  const pe = firstFlat(P, /highest P\/E ratio is (\d+(?:\.\d+)?),? the lowest P\/E ratio is (\d+(?:\.\d+)?) and the average P\/E ratio is (\d+(?:\.\d+)?)/i, S);
  if (pe) {
    addHit(ctx, 'val.peerPeHigh', +pe.match[1], pe, 0.96, { precision: 0.01 });
    addHit(ctx, 'val.peerPeLow', +pe.match[2], pe, 0.96, { precision: 0.01 });
    addHit(ctx, 'val.peerPeAvg', +pe.match[3], pe, 0.96, { precision: 0.01 });
  }
  // P/E at floor / cap if filled in (Prospectus); RHPs normally show [●]
  const pc = firstFlat(P, /Based on diluted EPS for (?:Fiscal|FY|Financial Year) ?\d{4}\s+([\d.]+)\s+([\d.]+)/i, S);
  if (pc) {
    addHit(ctx, 'val.peAtFloor', +pc.match[1], pc, 0.93, { precision: 0.01 });
    addHit(ctx, 'val.peAtCap', +pc.match[2], pc, 0.93, { precision: 0.01 });
  } else {
    const ph = firstFlat(P, /Based on diluted EPS for (?:Fiscal|FY|Financial Year) ?\d{4}\s+\[[^\]]*\]\s+\[[^\]]*\]/i, S);
    if (ph) ctx.notes.push(`P/E at floor and cap price left blank ([●]) in the RHP (page ${ph.page.printedPage ?? ph.page.pageNo}); to be read from the price band advertisement.`);
  }
}

// ---------------------------------------------------------------------------
// Industry and group classification (derived, needs reviewer confirmation)
// ---------------------------------------------------------------------------

export const INDUSTRY_KEYWORDS: Record<string, RegExp> = {
  'Aerospace & Defence': /\b(defen[cs]e|aerospace|military|armed forces)\b/i,
  'Banks & Financial Services': /\b(bank|nbfc|lending|financial services|insurance)\b/i,
  'Information Technology': /\b(software|it services|saas|digital transformation)\b/i,
  'Pharmaceuticals & Healthcare': /\b(pharma|hospital|healthcare|diagnostic)\b/i,
  'Automobiles & Auto Components': /\b(automobile|auto component|vehicle)\b/i,
  'Capital Goods & Engineering': /\b(engineering|capital goods|machinery)\b/i,
  'Consumer Goods': /\b(fmcg|consumer goods|apparel|retail)\b/i,
  'Infrastructure & Construction': /\b(infrastructure|construction|epc)\b/i,
  'Chemicals': /\b(chemical)\b/i,
  'Power & Energy': /\b(power|energy|renewable|solar)\b/i,
};

function classify(ctx: ExtractContext) {
  const biz = ctx.out.find((c) => c.fieldKey === 'issuer.business');
  if (biz && typeof biz.value === 'string') {
    for (const [industry, re] of Object.entries(INDUSTRY_KEYWORDS)) {
      if (re.test(biz.value)) {
        add(ctx, 'issuer.industry', industry, {
          raw: biz.value.slice(0, 120),
          page: ctx.parsed.pages.find((p) => p.pageNo === biz.citation.page) ?? null,
          excerpt: biz.citation.excerpt,
          bbox: biz.citation.bbox,
          confidence: 0.72,
          method: 'derived-in-source',
          notes: [`Keyword classification of the business description into the bank industry list ("${industry}"); reviewer to confirm.`],
        });
        break;
      }
    }
  }
  const prom = ctx.out.find((c) => c.fieldKey === 'issuer.promoters');
  if (prom && Array.isArray(prom.value)) {
    const corporate = (prom.value as string[]).some((n) => /\b(limited|ltd|llp|trust|holdings?)\b/i.test(n));
    add(ctx, 'issuer.group', corporate ? `Promoter group: ${(prom.value as string[]).join(', ')}` : 'No business group (individual promoters)', {
      raw: (prom.value as string[]).join(', '),
      page: ctx.parsed.pages.find((p) => p.pageNo === prom.citation.page) ?? null,
      excerpt: prom.citation.excerpt,
      bbox: prom.citation.bbox,
      confidence: 0.7,
      method: 'derived-in-source',
      notes: ['Derived from the promoter list; reviewer to confirm the group mapping used for concentration limits.'],
    });
  }
}

// ---------------------------------------------------------------------------

export function extractRhp(ctx: ExtractContext): void {
  cover(ctx);
  theOffer(ctx);
  capitalStructure(ctx);
  objects(ctx);
  programme(ctx);
  rating(ctx);
  business(ctx);
  risks(ctx);
  contingentLiabilities(ctx);
  basisForOfferPrice(ctx);
  const scale = documentScale(ctx);
  const summary = pagesIn(ctx.parsed, sec(/SUMMARY FINANCIAL INFORMATION/i));
  if (summary.length) extractStatementRows(ctx, readStatementTables(summary, scale), 'Summary Financial Information');
  const restated = pagesIn(ctx.parsed, sec(/RESTATED (CONSOLIDATED|STANDALONE)? ?FINANCIAL (STATEMENTS|INFORMATION)/i)).slice(0, 14);
  if (restated.length) extractStatementRows(ctx, readStatementTables(restated, scale), 'Restated Financial Statements', 0.95);
  extractKpiTable(ctx, pagesIn(ctx.parsed, sec(/BASIS FOR (OFFER|ISSUE) PRICE/i)));
  classify(ctx);
}
