// The Red Flag Detector: fixed checks for the matters that most often stop a credit or investment
// committee, each with the rule it applies, what was found and the page it stands on. It reads what the
// engine has already extracted (the SEBI litigation table, the statements, the document's own sentences,
// see extract/signals.ts) and no model is asked. A flag is a prompt to look, never a decision.
//
// Every check ends in one of three ways. "flag": the rule is met. "clear": the figures were there and do
// not meet it, or the document itself says there is nothing (cited). "open": what the check needs was not
// read, or the document is silent: never shown as clear.
//
// The levels below are VeriIPO's own screening levels, the same for every case. They are not limits of the
// bank's Investment Policy, which are checked apart (policy/engine.ts).

import type { Citation, FieldRecord, MetricRecord, TableValue } from '../types';
import type { CasePeriods } from '../resolve/reconcile';
import { periodName } from '../catalog/periods';
import { fmtCrore, fmtPct } from '../util/numbers';

export type RedFlagLevel = 'high' | 'medium' | 'low';
export interface RedFlagCheck {
  id: string;
  title: string;
  group: 'Legal and regulatory' | 'Promoters' | 'Financial' | 'Offer';
  status: 'flag' | 'clear' | 'open';
  /** how much it matters, for a flag */
  level: RedFlagLevel | null;
  finding: string;
  /** the rule applied, with its level */
  rule: string;
  refs: string[];
  citations: Citation[];
}

export const LEVELS = {
  /** claims on the issuer and its subsidiaries, as a share of net worth */
  claimsHighPct: 10,
  /** contingent liabilities as a share of net worth */
  contingentPct: 25,
  contingentHighPct: 50,
  /** borrowings to net worth */
  debtToEquity: 2,
  /** cash from operations as a share of profit after tax, over the years read */
  cashToProfitPct: 50,
  /** how much faster receivables grew than revenue, in percentage points */
  receivablesGapPct: 25,
  /** receivables under this share of revenue are too small to tell anything */
  receivablesMinPct: 5,
  /** revenue from the top customers */
  customersPct: 50,
  /** offer for sale as a share of the offer */
  ofsPct: 75,
  /** P/E at the cap above the average of the peers */
  premiumPct: 25,
} as const;

export interface RedFlagInput {
  fields: Record<string, FieldRecord>;
  metrics: Record<string, MetricRecord>;
  periods: CasePeriods;
}

type Found = Omit<RedFlagCheck, 'level'> & { level?: RedFlagLevel | null };
type Base = Pick<RedFlagCheck, 'id' | 'title' | 'group' | 'rule' | 'refs'>;

const OK = new Set(['validated', 'single-source', 'low-confidence', 'reviewer-corrected', 'reviewer-resolved', 'analyst-input']);
const SCALE: [RegExp, number][] = [[/crore/i, 1e7], [/million/i, 1e6], [/lakh|lac\b/i, 1e5]];
const ORDER: Record<RedFlagLevel, number> = { high: 0, medium: 1, low: 2 };

/** "7", "1#", "2,559.36", "59.65(1)": the figure without its footnote mark; null for "Nil", "-" and "NA" */
export function figure(cell: unknown): number | null {
  const m = /^\s*(?:₹|Rs\.?)?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(?:[#*^@$†‡]+|\(\d{1,2}\)))*\s*$/.exec(String(cell ?? ''));
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/** whom a row of cases is against: "Against our Company" -> "the company", "KMPs: Against the Directors" -> "the kmps"; null for cases filed by them */
export function partyOf(label: string): string | null {
  const m = /^(?:(.+?):\s*)?against\s+(?:the\s+|our\s+)?(.+)$/i.exec(label.replace(/\s*\([^)]*\)/g, '').trim());
  return m ? `the ${(m[1] ?? m[2]).trim().toLowerCase()}` : null;
}
const all = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** the kinds of case SEBI's headings name: a heading that names two was run together on the page */
const KINDS_OF_CASE = [/\bcriminal/i, /\btax/i, /\b(?:statutory|regulatory)/i, /\bcivil/i, /disciplinary/i];
const quote = (s: string, n = 230) => `“${s.length > n ? `${s.slice(0, n).replace(/\s\S*$/, '')} ...` : s}”`;

export function detectRedFlags({ fields, metrics, periods }: RedFlagInput): RedFlagCheck[] {
  const out: RedFlagCheck[] = [];
  const f = (id: string) => (fields[id] && OK.has(fields[id].status) && fields[id].value !== null ? fields[id] : null);
  const num = (id: string) => {
    const v = f(id)?.value;
    return typeof v === 'number' ? v : null;
  };
  const cite = (...ids: string[]) => {
    const all = ids.flatMap((id) => (f(id)?.primary ? [f(id)!.primary!.citation] : []));
    return all.filter((c, i) => all.findIndex((x) => x.docId === c.docId && x.page === c.page) === i);
  };
  const push = (c: Found) => void out.push({ ...c, level: c.level ?? null });
  const years = periods.annual;
  const L = periods.latestAnnual;
  const prev = L && years.length >= 2 ? years[years.length - 2] : null;
  const allPeriods = [...periods.annual, ...periods.stub];
  const worth = L ? num(`fin.totalEquity@${L}`) : null;
  const worthId = L ? [`fin.totalEquity@${L}`] : [];

  // ---------------------------------------------------------------- the SEBI litigation table
  const lit = f('risk.litigationSummary');
  const t = lit ? (lit.value as TableValue) : null;
  const col = (re: RegExp) => (t ? t.columns.findIndex((c, i) => i > 0 && re.test(String(c))) : -1);
  const against = t ? t.rows.map((r, i) => ({ r, i, who: partyOf(String(r[0] ?? '')) })).filter((x): x is typeof x & { who: string } => x.who !== null) : [];
  const litCite = (rows: { i: number }[]): Citation[] => {
    const base = lit?.primary?.citation;
    if (!base) return [];
    const pages = [...new Set(rows.map((x) => t?.rowPages?.[x.i] ?? base.page))];
    return (pages.length ? pages : [base.page]).map((p) => (p === base.page ? base : { ...base, page: p, printedPage: null, bbox: null }));
  };
  const counted = (c: number) =>
    against.flatMap((x) => {
      const n = figure(x.r[c]);
      return n !== null && n > 0 ? [{ ...x, n }] : [];
    });
  const noTable = 'The summary table of outstanding litigation was not read.';
  /**
   * Whether a column is the one its heading says. SEBI's format puts the criminal cases first, so a first
   * column that names them is theirs, whatever else ran into its heading. A heading that names another kind
   * of case as well is not certain, nor is one that swallowed cells, nor a column kept for the promoters
   * alone that holds cases against others.
   */
  const sure = (c: number, re: RegExp, whose: RegExp): boolean => {
    // a first row that ran into the headings does no harm, unless it is one of cases against somebody
    const h = String(t!.columns[c]).replace(/\s+(?:Nil|N\.?A\.?|-|@|[\d,.]+)$/i, '');
    if (/\bN\.?A\.?\b|\bNil\b/i.test(h) || /\bagainst\b/i.test(String(t!.columns[0]))) return false;
    if (c === 1 && /criminal/i.test(h) && re.test('criminal')) return true;
    return KINDS_OF_CASE.filter((k) => k.test(h)).length <= 1 && !counted(c).some((x) => !whose.test(x.who));
  };
  const litCheck = (base: Base, re: RegExp, one: string, many: string, level: (who: string) => RedFlagLevel, whose: RegExp = /./) => {
    const c = col(re);
    const rows = against.filter((x) => whose.test(x.who));
    const unsure = 'The headings of the litigation table run into each other on the page, so this column is not certain. Read it on the page cited.';
    const unread = !t || !against.length ? noTable : c < 0 ? 'The litigation table was read, but this column was not found in it.' : !sure(c, re, whose) ? unsure : !rows.length ? 'The litigation table was read, but no row for them was found in it.' : null;
    if (unread) return push({ ...base, status: 'open', finding: unread, citations: cite('risk.litigationSummary') });
    const hits = counted(c).filter((x) => whose.test(x.who));
    if (!hits.length) return push({ ...base, status: 'clear', finding: 'The litigation table of the offer document shows none.', citations: litCite(rows.slice(0, 1)) });
    if (hits.some((x) => !Number.isInteger(x.n))) return push({ ...base, status: 'open', finding: 'The litigation table prints amounts in this column, not the number of cases. Read it on the page cited.', citations: litCite(hits) });
    const total = hits.reduce((a, x) => a + x.n, 0);
    const worst = hits.map((x) => level(x.who)).sort((a, b) => ORDER[a] - ORDER[b])[0];
    push({ ...base, status: 'flag', level: worst, finding: `${total} ${total === 1 ? one : many}: ${all(hits.map((x) => `${x.n} against ${x.who}`))}.`, citations: litCite(hits) });
  };
  litCheck(
    { id: 'RF1', title: 'Criminal proceedings', group: 'Legal and regulatory', refs: ['risk.litigationSummary'], rule: 'Any outstanding criminal proceeding against the issuer, its promoters, directors, subsidiaries or managers (high against the first three)' },
    /criminal/i,
    'criminal proceeding is outstanding',
    'criminal proceedings are outstanding',
    (who) => (/compan(?:y|ies)\b|issuer|promoter|director/i.test(who) && !/subsidiar|group/i.test(who) ? 'high' : 'medium'),
  );
  litCheck(
    { id: 'RF2', title: 'Disciplinary action by SEBI or the exchanges', group: 'Legal and regulatory', refs: ['risk.litigationSummary'], rule: 'Any disciplinary action by SEBI or a stock exchange against the promoters in the last five years' },
    /disciplinary/i,
    'disciplinary action is shown',
    'disciplinary actions are shown',
    () => 'high',
    /promoter/i,
  );

  // ---------------------------------------------------------------- the document's own sentences
  const sig = f('risk.signals');
  const said = (kind: string, says: string) => {
    const base = sig?.primary?.citation;
    if (!sig || !base) return [];
    return (sig.value as TableValue).rows
      .filter((r) => r[0] === kind && r[1] === says)
      .map((r) => ({ text: String(r[2]), cite: { ...base, page: Number(r[3]), printedPage: null, bbox: null, excerpt: String(r[2]), locator: String(r[2]).startsWith('Table: ') ? 'Read from a table on this page' : 'In the words of the offer document' } as Citation }));
  };
  const textCheck = (base: Omit<Base, 'refs'>, kind: string, level: RedFlagLevel | ((texts: string[]) => RedFlagLevel)) => {
    const yes = said(kind, 'present');
    const no = said(kind, 'denied');
    const b = { ...base, refs: ['risk.signals'] };
    if (yes.length)
      push({ ...b, status: 'flag', level: typeof level === 'string' ? level : level(yes.map((x) => x.text)), finding: `The offer document says: ${quote(yes[0].text)}${yes.length > 1 ? ` (and ${yes.length - 1} more, on the pages cited)` : ''}`, citations: yes.map((x) => x.cite) });
    else if (no.length) push({ ...b, status: 'clear', finding: `The offer document says: ${quote(no[0].text)}`, citations: [no[0].cite] });
    else push({ ...b, status: 'open', finding: 'No sentence on this was found in the offer document. That is not a statement that there is nothing: search the document if it matters.', citations: [] });
  };
  textCheck(
    { id: 'RF3', title: 'Notices and penalties of regulators', group: 'Legal and regulatory', rule: 'Any show-cause notice received, or penalty imposed, that the offer document tells of (high where SEBI, the RBI or the Enforcement Directorate is named)' },
    'notice',
    (texts) => (texts.some((x) => /\bSEBI\b(?! (?:Listing|ICDR|LODR|\())|Securities and Exchange Board|\bRBI\b|Reserve Bank|Directorate of Enforcement|Enforcement Directorate/.test(x)) ? 'high' : 'medium'),
  );

  // claims on the issuer, set against its own materiality threshold and net worth
  {
    // the aggregate amount is the last column of SEBI's format; its unit may have run into the heading beside it
    const c = t && /amount|aggregate|involved|₹/i.test(String(t.columns[t.columns.length - 1])) ? t.columns.length - 1 : -1;
    const unit = t && c >= 0 ? SCALE.find(([re]) => re.test(`${t.columns[c - 1]} ${t.columns[c]}`))?.[1] ?? null : null;
    const taxAt = col(/\btax/i);
    const tax = taxAt >= 0 && sure(taxAt, /\btax/i, /./) ? taxAt : -1;
    const threshold = num('risk.materialityThreshold');
    const base: Base = { id: 'RF4', title: 'Tax and other claims', group: 'Legal and regulatory', rule: `Claims on the issuer and its subsidiaries above the issuer's own materiality threshold (high above ${LEVELS.claimsHighPct}% of net worth)`, refs: ['risk.litigationSummary', 'risk.materialityThreshold', ...worthId] };
    if (!t || c < 0 || !unit) push({ ...base, status: 'open', finding: !t ? noTable : 'The litigation table gives no amount with its unit, so the claims were not added up.', citations: cite('risk.litigationSummary') });
    else {
      // what is claimed from the issuer and its subsidiaries is set against its net worth; what is claimed
      // from its promoters and directors is their own (a bank that is a promoter has thousands of cases)
      const sums = counted(c);
      const own = sums.filter((x) => /\bcompan(?:y|ies)\b|issuer|\bbank\b|subsidiar/i.test(x.who) && !/promoter|director|group compan/i.test(x.who));
      const others = sums.filter((x) => !own.includes(x));
      const add = (xs: { n: number }[]) => xs.reduce((a, x) => a + x.n, 0) * unit;
      const inTax = tax >= 0 ? counted(tax) : [];
      const taxIsAmount = inTax.some((x) => !Number.isInteger(x.n));
      const cases = tax >= 0 && !taxIsAmount ? counted(tax).reduce((a, x) => a + x.n, 0) : 0;
      const total = add(own);
      const share = worth && worth > 0 ? (total / worth) * 100 : null;
      const limit = threshold ?? (worth && worth > 0 ? worth * 0.05 : null);
      const at = [...litCite(sums.length ? sums : against.slice(0, 1)), ...cite('risk.materialityThreshold', ...worthId)].slice(0, 4);
      const more = `${others.length ? ` A further ${fmtCrore(add(others))} is claimed from ${all(others.map((x) => x.who))}, which is not counted here.` : ''}${cases ? ` The table counts ${cases} tax proceeding${cases === 1 ? '' : 's'}.` : ''}`;
      const words = own.length ? `Claims of ${fmtCrore(total)} on the issuer and its subsidiaries${share !== null ? `, ${fmtPct(share, 1)} of net worth` : ''}${threshold !== null ? `, against a materiality threshold of ${fmtCrore(threshold)}` : ''}.${more}` : `The litigation table gives no amount claimed from the issuer.${more}`;
      if (!own.length && taxIsAmount) push({ ...base, status: 'open', finding: 'The litigation table prints amounts among the tax cases and none in its column of amounts, so the claims were not added up. Read it on the page cited.', citations: at });
      else if (!own.length) push({ ...base, status: 'clear', finding: words, citations: at });
      else if (limit === null) push({ ...base, status: 'open', finding: `${words} Neither the materiality threshold nor net worth was read, so there is nothing to set it against.`, citations: at });
      else {
        const over = total > limit;
        push({ ...base, status: over ? 'flag' : 'clear', level: over ? (share !== null && share > LEVELS.claimsHighPct ? 'high' : 'medium') : null, finding: threshold === null ? `${words} The materiality threshold was not read: 5% of net worth is used in its place.` : words, citations: at });
      }
    }
  }

  // ---------------------------------------------------------------- promoters
  textCheck({ id: 'RF5', title: 'Promoter shares pledged', group: 'Promoters', rule: 'Any pledge over shares of the issuer held by the promoters' }, 'pledge', 'high');

  // ---------------------------------------------------------------- financial
  const negative = (id: string, title: string, key: string, words: string, rule: string) => {
    const ids = (ps: string[]) => ps.map((p) => `${key}@${p}`);
    const have = allPeriods.filter((p) => num(`${key}@${p}`) !== null);
    const bad = have.filter((p) => num(`${key}@${p}`)! < 0);
    const base: Base = { id, title, group: 'Financial', rule, refs: ids(have) };
    if (!have.length) return push({ ...base, status: 'open', finding: `${words} was not read for any period.`, citations: [] });
    const list = (ps: string[]) => ps.map((p) => `${fmtCrore(num(`${key}@${p}`)!)} in ${periodName(p)}`).join(', ');
    const usual = key === 'fin.cfo' && lender;
    if (bad.length) push({ ...base, status: 'flag', level: usual ? 'low' : L && bad.includes(L) ? 'high' : 'medium', finding: `${words} was below zero in ${bad.length} of ${have.length} period${have.length === 1 ? '' : 's'}: ${list(bad)}.${usual ? ' The issuer looks to be a lender: the loans it gives count here, so this is usual while it grows.' : ''}`, citations: cite(...ids(bad)) });
    else push({ ...base, status: 'clear', finding: `${words} was above zero in every period read: ${list(have)}.`, citations: cite(...ids(have)) });
  };
  // a lender's cash goes out as loans, and it borrows to lend: these measures say little of it
  const lender = /\b(?:NBFC|non-banking|bank|lend(?:ing|er)|housing finance|insurance)\b/i.test(String(f('issuer.business')?.value ?? '')) || /\b(?:bank|finance|financial|finserv|fincorp|insurance)\b/i.test(String(f('issuer.name')?.value ?? ''));
  const notForLenders = 'Not measured: the issuer looks to be a lender or a financial company, for which this says little. Its capital ratio and bad loans say more.';
  negative('RF6', 'Negative cash from operations', 'fin.cfo', 'Net cash from operating activities', 'Cash from operations below zero in any period read (high in the latest financial year)');
  negative('RF7', 'Losses', 'fin.pat', 'Profit after tax', 'A loss after tax in any period read (high in the latest financial year)');

  {
    const ys = years.filter((y) => num(`fin.cfo@${y}`) !== null && num(`fin.pat@${y}`) !== null);
    const ids = ys.flatMap((y) => [`fin.cfo@${y}`, `fin.pat@${y}`]);
    const cash = ys.reduce((a, y) => a + num(`fin.cfo@${y}`)!, 0);
    const pat = ys.reduce((a, y) => a + num(`fin.pat@${y}`)!, 0);
    const base = { id: 'RF8', title: 'Profit that does not turn into cash', group: 'Financial' as const, rule: `Cash from operations under ${LEVELS.cashToProfitPct}% of profit after tax, over the financial years read together`, refs: ids, citations: cite(...ids) };
    if (lender) push({ ...base, status: 'open', finding: notForLenders });
    else if (ys.length < 2) push({ ...base, status: 'open', finding: 'Cash from operations and profit were not both read for two years.' });
    else if (pat <= 0) push({ ...base, status: 'open', finding: `Not measured: there was no profit over the ${ys.length} years together.` });
    else {
      const s = (cash / pat) * 100;
      const bad = s < LEVELS.cashToProfitPct;
      push({ ...base, status: bad ? 'flag' : 'clear', level: bad ? 'medium' : null, finding: `Over ${ys.length} years, cash from operations was ${fmtCrore(cash)} against a profit after tax of ${fmtCrore(pat)} (${fmtPct(s, 0)}).` });
    }
  }
  {
    const ids = L && prev ? [`fin.tradeReceivables@${L}`, `fin.tradeReceivables@${prev}`, `fin.revenue@${L}`, `fin.revenue@${prev}`] : [];
    const [r1, r0, s1, s0] = ids.map(num);
    const base = { id: 'RF9', title: 'Receivables growing faster than sales', group: 'Financial' as const, rule: `Trade receivables growing more than ${LEVELS.receivablesGapPct} percentage points faster than revenue in the latest year, where they are ${LEVELS.receivablesMinPct}% of revenue or more`, refs: ids, citations: cite(...ids) };
    if (!r1 || !r0 || !s1 || !s0) push({ ...base, status: 'open', finding: 'Trade receivables and revenue were not both read for the last two years.' });
    else {
      const [gr, gs] = [(r1 / r0 - 1) * 100, (s1 / s0 - 1) * 100];
      const share = (r1 / s1) * 100;
      const bad = gr - gs > LEVELS.receivablesGapPct && share >= LEVELS.receivablesMinPct;
      push({ ...base, status: bad ? 'flag' : 'clear', level: bad ? 'medium' : null, finding: `In ${periodName(L!)} trade receivables changed by ${fmtPct(gr, 1)} and revenue by ${fmtPct(gs, 1)}; they are ${fmtPct(share, 1)} of revenue.` });
    }
  }
  {
    const lt = L ? num(`fin.ltBorrowings@${L}`) : null;
    const st = L ? num(`fin.stBorrowings@${L}`) : null;
    const debt = (L ? num(`fin.totalBorrowings@${L}`) : null) ?? (lt !== null && st !== null ? lt + st : null);
    const ids = L ? [...worthId, `fin.ltBorrowings@${L}`, `fin.stBorrowings@${L}`] : [];
    const base = { id: 'RF10', title: 'Debt against net worth', group: 'Financial' as const, rule: `Borrowings above ${LEVELS.debtToEquity} times net worth, or net worth below zero, in the latest financial year`, refs: ids, citations: cite(...ids) };
    if (worth === null) push({ ...base, status: 'open', finding: 'Net worth was not read for the latest year.' });
    else if (worth <= 0) push({ ...base, status: 'flag', level: 'high', finding: `Net worth was ${fmtCrore(worth)} in ${periodName(L!)}.` });
    else if (lender) push({ ...base, status: 'open', finding: notForLenders });
    else if (debt === null) push({ ...base, status: 'open', finding: 'Borrowings were not read for the latest year.' });
    else {
      const bad = debt / worth > LEVELS.debtToEquity;
      push({ ...base, status: bad ? 'flag' : 'clear', level: bad ? 'medium' : null, finding: `Borrowings of ${fmtCrore(debt)} against net worth of ${fmtCrore(worth)} in ${periodName(L!)}: ${(debt / worth).toFixed(2)} times.` });
    }
  }
  {
    const cl = num('risk.contingentLiabilities');
    const base = { id: 'RF11', title: 'Contingent liabilities', group: 'Financial' as const, rule: `Contingent liabilities above ${LEVELS.contingentPct}% of net worth (high above ${LEVELS.contingentHighPct}%)`, refs: ['risk.contingentLiabilities', ...worthId], citations: cite('risk.contingentLiabilities', ...worthId) };
    if (cl === null || !worth || worth <= 0) push({ ...base, status: 'open', finding: cl === null ? 'The total of contingent liabilities was not read.' : 'Net worth was not read, or is not above zero.' });
    else {
      const s = (cl / worth) * 100;
      push({ ...base, status: s > LEVELS.contingentPct ? 'flag' : 'clear', level: s > LEVELS.contingentHighPct ? 'high' : s > LEVELS.contingentPct ? 'medium' : null, finding: `Contingent liabilities of ${fmtCrore(cl)}, ${fmtPct(s, 1)} of the net worth of ${periodName(L!)}.` });
    }
  }
  textCheck({ id: 'RF12', title: 'Remarks of the auditor', group: 'Financial', rule: 'Any qualification, adverse remark or emphasis of matter by the auditor that the offer document tells of' }, 'audit', 'medium');
  textCheck({ id: 'RF13', title: 'Default or delay on loans', group: 'Financial', rule: 'Any default, or delay in repayment, on borrowings that the offer document tells of' }, 'default', 'high');
  textCheck({ id: 'RF14', title: 'Delays in statutory dues and filings', group: 'Financial', rule: 'Any delay in paying statutory dues or filing returns that the offer document tells of' }, 'dues', 'low');
  {
    const base: Base = { id: 'RF15', title: 'Few customers give most of the revenue', group: 'Financial', rule: `The top customers (up to ten) giving ${LEVELS.customersPct}% of revenue or more in any period shown`, refs: ['risk.signals'] };
    // the shares printed with the customers they are of, one for each period: "our top ten customers
    // contributed 87.40%, 81.20% and 79.10%"; some documents print the latest period first, some last
    const hit = said('customers', 'present')
      .map((x) => {
        const at = /(?:top|largest)[^.%]{0,40}customers?/i.exec(x.text);
        const run = at ? /^[^%]{0,170}?\d{1,3}(?:\.\d+)?\s?%(?:(?:(?!customer|supplier)[^%]){0,40}?\d{1,3}(?:\.\d+)?\s?%)*/i.exec(x.text.slice(at.index + at[0].length)) : null;
        const before = /(\d{1,3}(?:\.\d+)?)\s?%[^%]{0,60}(?:top|largest)[^.%]{0,20}customers?/i.exec(x.text);
        const all = run ? [...run[0].matchAll(/(\d{1,3}(?:\.\d+)?)\s?%/g)].map((m) => Number(m[1])) : before ? [Number(before[1])] : [];
        return { ...x, pct: Math.max(...all.filter((n) => n <= 100), 0) };
      })
      .filter((x) => x.pct > 0)
      .sort((a, b) => b.pct - a.pct)[0];
    if (!hit) push({ ...base, status: 'open', finding: 'No sentence or table row giving the share of the top customers was found.', citations: [] });
    else push({ ...base, status: hit.pct >= LEVELS.customersPct ? 'flag' : 'clear', level: hit.pct >= LEVELS.customersPct ? 'medium' : null, finding: hit.text.startsWith('Table: ') ? `By the table of the offer document, ${hit.text.slice(7)}.` : `The offer document says: ${quote(hit.text)}`, citations: [hit.cite] });
  }

  // ---------------------------------------------------------------- offer
  {
    const type = String(f('issue.type')?.value ?? '');
    const total = num('issue.totalOfferShares');
    const ofs = num('issue.ofsShares');
    const share = /^offer for sale$/i.test(type) ? 100 : ofs === 0 || /^fresh issue$/i.test(type) ? 0 : total && ofs !== null ? (ofs / total) * 100 : null;
    const ids = ['issue.type', 'issue.ofsShares', 'issue.totalOfferShares'];
    const base = { id: 'RF16', title: 'Money that goes to the sellers', group: 'Offer' as const, rule: `${LEVELS.ofsPct}% of the offer or more sold by existing shareholders, so that little or none of the money reaches the company`, refs: ids, citations: cite(...ids) };
    if (share === null) push({ ...base, status: 'open', finding: type ? 'The offer has both a fresh issue and an offer for sale, and their share counts are not both known yet.' : 'The type of the offer was not read.' });
    else push({ ...base, status: share >= LEVELS.ofsPct ? 'flag' : 'clear', level: share >= LEVELS.ofsPct ? 'low' : null, finding: share === 100 ? 'The whole offer is an offer for sale: the company receives none of the money.' : share === 0 ? 'The whole offer is a fresh issue.' : `${fmtPct(share, 1)} of the shares offered are sold by existing shareholders.` });
  }
  {
    const m = metrics.pePremiumToPeers;
    const base = { id: 'RF17', title: 'Priced above its peers', group: 'Offer' as const, rule: `P/E at the cap more than ${LEVELS.premiumPct}% above the average of the listed peers`, refs: m ? ['metric:pePremiumToPeers'] : [], citations: m ? m.inputs.flatMap((i) => (i.citation ? [i.citation] : [])).slice(0, 3) : [] };
    if (!m || m.status !== 'ok' || m.value === null) push({ ...base, status: 'open', finding: 'The P/E at the cap and the average of the peers are not both known yet.' });
    else push({ ...base, status: m.value > LEVELS.premiumPct ? 'flag' : 'clear', level: m.value > LEVELS.premiumPct ? 'medium' : null, finding: `The P/E at the cap is ${fmtPct(Math.abs(m.value), 1)} ${m.value >= 0 ? 'above' : 'below'} the average of the peers.` });
  }
  return out;
}

/** The flags raised, the most serious first. */
export const raised = (checks: RedFlagCheck[]): RedFlagCheck[] => checks.filter((c) => c.status === 'flag').sort((a, b) => ORDER[a.level ?? 'low'] - ORDER[b.level ?? 'low']);
