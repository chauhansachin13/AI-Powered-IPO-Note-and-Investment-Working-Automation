// What the offer document says, in its own sentences, about the matters the Red Flag Detector looks
// for: notices and penalties of a regulator, pledged promoter shares, remarks of the auditor, delays in
// statutory dues, defaults on loans, and how much of the revenue a few customers give.
// A sentence counts only for what it says has happened ("present") or has not ("denied"). One on what
// may happen ("could issue us show cause notices") is neither: offer documents are full of them. The
// sentence is kept as printed with its page; nothing is summed up or guessed.

import type { ParsedPage, TableValue } from '../types';
import { cleanProse, splitSentences } from '../util/text';
import { add, type ExtractContext } from './common';

export type SignalKind = 'notice' | 'pledge' | 'audit' | 'dues' | 'default' | 'customers';
export interface Signal {
  kind: SignalKind;
  says: 'present' | 'denied';
  text: string;
  page: ParsedPage;
}

const REGULATOR = /\b(?:SEBI|Securities and Exchange Board|RBI|Reserve Bank|BSE|NSE|(?:National )?Stock Exchanges?|Registrar of Companies|RoC|Directorate|Enforcement|GST|Goods and Services Tax|Income[- ]tax|Customs|IRDAI|Competition Commission|CCI|FSSAI|Pollution Control|Ministry|Labour|authorit(?:y|ies)|department)\b/;
const MAYBE = /\b(?:may(?! \d)|might|could|would|can|cannot|shall|should|will|if|in the event|in case|any (?:future|further|failure|delay|default)|no assurance|inability|unable|going forward)\b/i;
const DONE = /\b(?:has|have|had|was|were|did|received|issued|served|imposed|levied|compounded|paid|dated|is|are|include[sd]?|contain(?:s|ed)?|made|contributed|accounted|derived|delayed)\b/i;
const NO = /\b(?:no|not|none|nor|neither|never|nil|without|free (?:from|of))\b/i;

/**
 * What the sentence says of a matter. A heading run into it names the matter before the sentence does
 * ("QUALIFICATIONS OF AUDITORS The Statements do not contain any qualifications"), so every mention is
 * looked at, and a denial goes first.
 */
function says(s: string, matter: RegExp): 'present' | 'denied' | null {
  const all = [...s.matchAll(new RegExp(matter.source, `${matter.flags.replace('g', '')}g`))].map((m) => saysAt(s, m));
  return all.includes('denied') ? 'denied' : all.includes('present') ? 'present' : null;
}

function saysAt(s: string, m: RegExpMatchArray & { index?: number }): 'present' | 'denied' | null {
  if (m.index === undefined) return null;
  // the clause the matter stands in, so a "may" or a "not" of another clause does not count
  const before = s.slice(0, m.index).split(/;|,\s(?:and|but|which|however|while)\s|\bhowever\b/i).pop() ?? '';
  const after = s.slice(m.index + m[0].length).split(/;|,\s(?:and|but|which|however|while)\s|\bhowever\b/i)[0] ?? '';
  const clause = `${before}${m[0]}${after}`;
  if (/\b(?:agreed|undertaken?|consent(?:ed)?)\b.{0,60}\bnot\b/i.test(clause)) return null;
  // "shares that are subject to any pledge", "any qualifications, if any": a class of things, not an event
  if (/\bany\s+(?:[a-z]+\s+(?:or|and)\s+)?$/i.test(before) && !NO.test(before)) return null;
  if (MAYBE.test(before) || /^\s*(?:[a-z]+\s){0,6}?(?:may|might|could|would|shall|will|can)\b/i.test(after)) return null;
  if (!DONE.test(clause)) return null;
  // "Except as stated elsewhere, there is no default" does not say there is none
  if (/\b(?:except (?:as|for)|other than as|save (?:as|for))\b/i.test(before) && NO.test(clause)) return null;
  // "no" belongs to the matter when it stands before it, or right after the verb that follows it
  // (a sentence that opens with "None of" or "No" denies all that follows, however far)
  if (NO.test(before.slice(-90)) || /(?:^|[.;:,]\s+|\b(?:Further|Prospectus|date),?\s+)(?:none of|no)\b/i.test(before) || /^(?:free|no)\b/i.test(m[0]) || /^.{0,60}\b(?:has|have|is|are|was|were) not\b/i.test(after)) return 'denied';
  return 'present';
}

/** What one sentence says of one matter: that it has happened, that it has not, or nothing that counts. */
export function signalIn(kind: SignalKind, sentence: string): 'present' | 'denied' | null {
  const s = sentence.replace(/\s+/g, ' ').replace(/\bno-show[\s-]cause/i, 'no show cause').trim();
  switch (kind) {
    case 'notice': {
      // a notice a court or the authority has since put an end to is no longer open
      if (/\b(?:quashed|set aside|withdrawn|dropped)\b/i.test(s)) return null;
      // how the issuer's policy or the offer document sorts notices
      if (/\bexcluding (?:those |any )?(?:notices|show[\s-]?cause)|\bthird parties \(excluding/i.test(s)) return null;
      const scn = says(s, /\bshow[\s-]?cause notices?\b/i);
      if (scn) return scn;
      if (!REGULATOR.test(s)) return null;
      const p = says(s, /\b(?:penalt(?:y|ies)|fines?)\b(?=[^.]{0,30}(?:₹|Rs\.?|INR)\s?[\d.])/i);
      return p === 'present' && /\b(?:imposed|levied|compounded|paid)\b/i.test(s) ? 'present' : null;
    }
    case 'pledge': {
      if (!/\bPromoters?\b/.test(s) || !/\b(?:Equity Shares?|shares|shareholding)\b/i.test(s)) return null;
      if (/\b(?:invo(?:cation|ked?)|lock(?:ed)?[\s-]?in|contribution)\b/i.test(s) && !/\bnone\b|\bnot pledged\b|\b(?:has|have) pledged\b/i.test(s)) return null;
      // what a subsidiary has pledged is shares of another company
      if (/\bSubsidiar(?:y|ies)\b[^.;]{0,40}\b(?:has|have|had) (?:also )?pledged\b/i.test(s)) return null;
      return says(s, /\b(?:pledged?|free from any pledge)\b/i);
    }
    case 'audit': {
      if (!/\baudit(?:or|ors|ors’|ed)?\b|\bexamination report\b|\bRestated\b/i.test(s)) return null;
      // "C. Emphasis of matter (EOM): There are no EOM in the report"; and a person's own qualifications
      if (/\bthere (?:are|is|were|was|have been|has been) no\b[^.]{0,40}\b(?:EOM|qualif|emphasis|adverse|modif|reservation)/i.test(s)) return 'denied';
      if (/\b(?:post|professional|educational|academic)[\s-]qualification|\bwork experience\b/i.test(s)) return null;
      return says(s, /\b(?:qualifications?(?! course)|emphasis of matters?|adverse (?:remarks?|opinions?)|modified opinions?|material uncertainty)\b/i);
    }
    case 'dues': {
      const p = says(s, /\bdelay(?:s|ed)?\b(?=[^.]{0,80}\b(?:statutory dues|provident fund|EPF|ESIC|GST|TDS|returns?|statutory)\b)/i);
      return p === 'present' && /\b(?:instances?|occasions?|in the past|had delayed|have been delays|has (?:at [a-z ]+)?delayed|were delays)\b/i.test(s) ? 'present' : null;
    }
    case 'default': {
      if (!/\b(?:loans?|borrowings?|lenders?|banks?|instal?lments?|interest)\b/i.test(s)) return null;
      // a loan agreement's terms ("penalties for delayed payment or default in repayment") are not an event,
      // and a claim against a customer is not a default of the company
      if (/\b(?:complainants?|borrowers?|petitioners?|respondents?|accused|customers?|unable to comment|extended by|provided by us|given to|where there (?:are|is)|loans where)\b/i.test(s)) return null;
      if (/\b(?:provisions?|prescrib\w+|covenants?|terms? of|shall have the right)\b/i.test(s) || !/\b(?:(?:have|has|had) (?:not |never )?(?:been )?(?:in )?(?:any |certain |some |no |instances of )*(?:default|delay)|there (?:is|are|was|were|have been|has been) (?:no |certain |some |any |instances of )*(?:default|delay))/i.test(s)) return null;
      return says(s, /\b(?:default(?:s|ed)?|delays?)\b(?= in (?:the )?(?:re)?payments?\b)/i);
    }
    case 'customers':
      return /\b(?:(?:top|largest)\s+(?:ten|10|five|5|three|3|one|1)?\s*|(?:ten|five|three) largest\s+)customers?\b/i.test(s) && /\d{1,3}(?:\.\d+)?\s?%/.test(s) && /\brevenue|\bsales\b|\bincome\b/i.test(s) ? 'present' : null;
  }
}

const KINDS: SignalKind[] = ['notice', 'pledge', 'audit', 'dues', 'default', 'customers'];
/** chapters that define terms, quote the law or describe the market: what they say is not of the issuer */
const SKIP = /DEFINITION|INDUSTRY|REGULATIONS AND POLICIES|KEY (?:INDUSTRY )?REGULATION|CONVENTIONS|OFFER PROCEDURE|ISSUE PROCEDURE|ARTICLES|TAX BENEFIT|TABLE OF CONTENTS/i;
const EACH = 3;
/** Cells of a table run together are no sentence: its headings, or figures for more than a third of its words. */
function isTableText(s: string): boolean {
  const w = s.split(' ');
  return /\b(?:Particulars|Sr\. ?(?:No)?|S\. No|Annexure \d|Name of the Criminal|Primary security|Impact on the|To the extent quantifiable|Repayment schedule)\b/.test(s) || w.filter((x) => /^[(₹-]?[\d.,%)-]+$/.test(x)).length > w.length / 3;
}

/**
 * The row of a table that gives the share of the top ten customers: "Top 10" / "353.48 98.17 2,822.25 77.83"
 * / "customers". The shares are the figures with a percent sign, or every second figure where amounts and
 * shares take turns, or all of them where the label says they are percentages.
 */
export function topCustomersRow(lines: string[]): string | null {
  for (let i = 0; i < lines.length; i++) {
    const m = /^\W*(?:(?:our|revenue from(?: our)?)\s+)?top (?:10|ten)\b(.*)$/i.exec(lines[i].trim());
    if (!m) continue;
    const near = `${m[1]} ${lines[i + 1]?.trim().slice(0, 24) ?? ''}`;
    if (!/\b(?:customers?|clients?)\b/i.test(near) || /supplier|vendor/i.test(near)) continue;
    const row = m[1].replace(/\([^)]*\)/g, ' ');
    if (/[a-z]{3,}\s+[a-z]{3,}/i.test(row)) continue; // a sentence, read as one
    const all = row.match(/\d[\d,]*(?:\.\d+)?\s?%?/g) ?? [];
    const n = (x: string) => Number(x.replace(/[,%\s]/g, ''));
    const signed = all.filter((x) => x.includes('%'));
    const turns = all.length >= 2 && all.length % 2 === 0 ? all.filter((_, j) => j % 2 === 1) : [];
    const shares = signed.length ? signed : /%/.test(m[1]) ? all : turns.length && turns.every((x) => /\.\d/.test(x) && n(x) <= 100) && all.some((x) => n(x) > 100) ? turns : [];
    if (shares.length && shares.every((x) => n(x) > 0 && n(x) <= 100)) return `Table: the top 10 customers gave ${shares.map((x) => `${x.replace(/[%\s]/g, '')}%`).join(', ')} of revenue from operations, in the order of the columns`;
  }
  return null;
}

/** The sentences of the document that say something of each matter: up to three that say it has happened, else one that says it has not. */
export function readSignals(pages: ParsedPage[]): Signal[] {
  const found: Signal[] = [];
  for (const page of pages) {
    if (page.section && SKIP.test(page.section)) continue;
    if (!/show[\s-]?cause|penalt|fine|pledg|audit|qualif|emphasis|delay|default|customers|clients/i.test(page.text)) continue;
    const top = /customers|clients/i.test(page.text) && !found.some((x) => x.text.startsWith('Table:')) ? topCustomersRow(page.lines.map((l) => l.text)) : null;
    if (top) found.push({ kind: 'customers', says: 'present', text: top, page });
    for (const raw of splitSentences(page.text)) {
      if (raw.length < 30 || raw.length > 900) continue;
      const s = cleanProse(raw).replace(/^\d{1,3}\.\s+/, '').replace(/([.!?])\s+\d{1,3}$/, '$1');
      if (isTableText(s)) continue;
      for (const kind of KINDS) {
        const v = signalIn(kind, s);
        // cells of a table run together before the sentence are left off
        if (v) found.push({ kind, says: v, text: kind === 'pledge' ? s.replace(/^.{60,}?(?=(?:As (?:of|on) the date of this|None of the Equity Shares))/, '') : s, page });
      }
    }
  }
  const out: Signal[] = [];
  for (const kind of KINDS) {
    const of = found.filter((x) => x.kind === kind);
    const key = (x: Signal) => x.text.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
    const yes = of.filter((x, i) => x.says === 'present' && of.findIndex((y) => y.says === 'present' && key(y) === key(x)) === i);
    // what SEBI, the RBI or the Enforcement Directorate has said goes first
    const weight = (x: Signal) => (/\bSEBI\b|Securities and Exchange Board|\bRBI\b|Reserve Bank|Enforcement/.test(x.text) ? 0 : 1);
    if (kind === 'notice') yes.sort((a, b) => weight(a) - weight(b));
    out.push(...(yes.length ? yes.slice(0, EACH) : of.slice(0, 1)));
  }
  return out;
}

export function signals(ctx: ExtractContext): void {
  const found = readSignals(ctx.parsed.pages);
  if (!found.length) return;
  const table: TableValue = { columns: ['Matter', 'Says', 'Statement', 'Page'], rows: found.map((x) => [x.kind, x.says, x.text.length > 420 ? `${x.text.slice(0, 417)}...` : x.text, x.page.pageNo]) };
  add(ctx, 'risk.signals', table, { raw: `${found.length} statements`, page: found[0].page, excerpt: found[0].text.slice(0, 400), locator: 'Statements on notices, pledges, audit remarks, dues, defaults and customers', confidence: 0.8, method: 'pattern' });
}
