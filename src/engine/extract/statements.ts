// Financial statement tables (balance sheet, profit and loss, cash flow) -> periodic fields.

import type { Doubt, ParsedPage } from '../types';
import { LIST_MARKER, readTables, Table, TCell, TRow } from '../pdf/tables';
import { LabelSpec, matchLabel, norm, tokens } from '../util/text';
import { MoneyScale, parseNumber, scalesNamed, SCALE_EXP, shiftDecimal } from '../util/numbers';
import { findDates } from '../util/dates';
import { Period, periodFromKey } from '../catalog/periods';
import { fieldDef } from '../catalog/fields';
import { add, confidenceForPage, doubt, ExtractContext, mergeDoubts, noteAbsent, noteUnread } from './common';

export type Statement = 'BS' | 'PL' | 'CF' | 'KPI';

interface RowRule {
  key: string;
  stmt: Statement;
  spec: LabelSpec;
  perShare?: boolean;
  /** Sum all matching rows (e.g. trade payables split into MSME and others). */
  sum?: boolean;
  /**
   * Only rows printed under this balance sheet heading (Schedule III lists "Borrowings" once under
   * non-current and once under current liabilities).
   */
  section?: BsSection;
  /** Used only for periods the earlier rules for the same field did not fill. */
  fallback?: boolean;
  /**
   * Only a line with figures of its own: the caption is also the heading that opens the block
   * ("Cash flow from investing activities" over the lines it adds up), so neither the heading nor
   * the lines under it are the figure.
   */
  figuresOnly?: boolean;
  /**
   * The caption says "loss" alone. The figure is read only where it is printed as a negative one: a
   * loss printed without brackets has no sign to go by.
   */
  lossOnly?: boolean;
  /** Optional check against the raw (un-normalised) label, e.g. to require a trailing "(A)" marker. */
  rawTest?: RegExp;
}

export type BsSection = 'non-current assets' | 'current assets' | 'equity' | 'non-current liabilities' | 'current liabilities';

export const STATEMENT_RULES: RowRule[] = [
  // balance sheet
  { key: 'fin.ppe', stmt: 'BS', spec: { any: ['property, plant and equipment', 'property, plant and equipment including right of use asset'], not: ['capital work', 'purchase', 'turnover'] } },
  { key: 'fin.intangibles', stmt: 'BS', spec: { any: ['intangible assets', 'other intangible assets'], not: ['under development', 'purchase'] } },
  { key: 'fin.cwip', stmt: 'BS', spec: { any: ['capital work-in-progress', 'capital work in progress'], not: ['intangible'] } },
  { key: 'fin.nonCurrentAssets', stmt: 'BS', spec: { any: ['total non-current assets', 'total non current assets'] } },
  { key: 'fin.inventories', stmt: 'BS', spec: { any: ['inventories'], not: ['changes', 'change in', 'increase', 'decrease'] } },
  { key: 'fin.tradeReceivables', stmt: 'BS', spec: { any: ['trade receivables'], not: ['increase', 'decrease', 'days'] } },
  { key: 'fin.cash', stmt: 'BS', spec: { any: ['cash and bank balances', 'cash and cash equivalents'], not: ['beginning', 'end of', 'increase', 'decrease'] } },
  { key: 'fin.otherBankBalances', stmt: 'BS', spec: { any: ['other bank balances', 'bank balances other than cash and cash equivalents'] } },
  { key: 'fin.currentAssets', stmt: 'BS', spec: { any: ['total current assets'] } },
  { key: 'fin.totalAssets', stmt: 'BS', spec: { any: ['total assets'], not: ['current', 'fixed', 'tangible', 'intangible'] } },
  // Indian GAAP balance sheets (SME issuers): "Share Capital" and "Reserves and Surplus"
  { key: 'fin.shareCapital', stmt: 'BS', spec: { any: ['equity share capital', 'share capital'], not: ['preference', 'application', 'suspense'], minScore: 0.8 } },
  { key: 'fin.otherEquity', stmt: 'BS', spec: { any: ['other equity', 'reserves and surplus'], minScore: 0.78 } },
  // "Total Shareholder's Fund" (Indian GAAP) is the same total; "Total Equity & Liability" is not
  { key: 'fin.totalEquity', stmt: 'BS', spec: { any: ['total equity', 'total shareholders funds'], not: ['liabilit'] } },
  { key: 'fin.ltBorrowings', stmt: 'BS', spec: { any: ['long term borrowings', 'non-current borrowings', 'long-term borrowings'] } },
  { key: 'fin.stBorrowings', stmt: 'BS', spec: { any: ['short term borrowings', 'current borrowings', 'short-term borrowings'], not: ['proceeds', 'repayment'] } },
  // Ind AS Schedule III: "Borrowings" (and, for finance companies, "Debt securities" and
  // "Borrowings (other than debt securities)") under the non-current and current liability headings
  {
    key: 'fin.ltBorrowings',
    stmt: 'BS',
    section: 'non-current liabilities',
    sum: true,
    fallback: true,
    spec: { any: ['borrowings', 'debt securities', 'borrowings other than debt securities'], not: ['lease', 'proceeds', 'repayment', 'maturities', 'interest'] },
  },
  {
    key: 'fin.stBorrowings',
    stmt: 'BS',
    section: 'current liabilities',
    sum: true,
    fallback: true,
    spec: { any: ['borrowings', 'debt securities', 'borrowings other than debt securities'], not: ['lease', 'proceeds', 'repayment', 'maturities', 'interest'] },
  },
  { key: 'fin.leaseLiabilities', stmt: 'BS', spec: { any: ['long term lease liabilities', 'short term lease liabilities', 'lease liabilities'], not: ['repayment'], minScore: 0.8 }, sum: true },
  { key: 'fin.deferredTaxLiab', stmt: 'BS', spec: { any: ['deferred tax liabilities net', 'deferred tax liabilities'], not: ['assets'] } },
  { key: 'fin.tradePayables', stmt: 'BS', spec: { any: ['total outstanding dues of micro enterprises and small enterprises', 'total outstanding dues of creditors other than micro and small enterprises', 'trade payables'], not: ['increase', 'decrease', 'days'], minScore: 0.8 }, sum: true },
  { key: 'fin.nonCurrentLiabilities', stmt: 'BS', spec: { any: ['total non-current liabilities', 'total non current liabilities'] } },
  { key: 'fin.currentLiabilities', stmt: 'BS', spec: { any: ['total current liabilities'] } },
  { key: 'fin.totalEquityAndLiabilities', stmt: 'BS', spec: { any: ['total equity and liabilities', 'total liabilities and equity'] } },
  // profit and loss
  { key: 'fin.revenue', stmt: 'PL', spec: { any: ['revenue from operations'], not: ['growth', 'split'] } },
  { key: 'fin.otherIncome', stmt: 'PL', spec: { any: ['other income'], not: ['comprehensive', 'operating'] } },
  { key: 'fin.totalIncome', stmt: 'PL', spec: { any: ['total income'], not: ['comprehensive'] } },
  // the older Schedule III caption: "Total Revenue (I + II)", revenue from operations plus other income
  { key: 'fin.totalIncome', stmt: 'PL', fallback: true, figuresOnly: true, spec: { any: ['total revenue'], not: ['operations', 'comprehensive'] } },
  { key: 'fin.materialCost', stmt: 'PL', spec: { any: ['cost of materials consumed'] } },
  { key: 'fin.inventoryChange', stmt: 'PL', spec: { any: ['changes in inventories of finished goods', 'changes in inventories'], minScore: 0.8 } },
  { key: 'fin.employeeCost', stmt: 'PL', spec: { any: ['employee benefits expenses', 'employee benefit expenses', 'employee benefits expense', 'employees benefit expenses', 'employees benefit expense', 'employees benefits expenses'] } },
  { key: 'fin.financeCost', stmt: 'PL', spec: { any: ['finance costs', 'finance cost', 'finance charges', 'financial charges', 'financial costs'], not: ['paid'] } },
  { key: 'fin.depreciation', stmt: 'PL', spec: { any: ['depreciation and amortisation expenses', 'depreciation and amortization expense', 'depreciation and amortisation'] } },
  { key: 'fin.otherExpenses', stmt: 'PL', spec: { any: ['other expenses'] } },
  { key: 'fin.totalExpenses', stmt: 'PL', spec: { any: ['total expenses'] } },
  { key: 'fin.pbtPreExceptional', stmt: 'PL', spec: { any: ['profit before exceptional items and tax', 'profit loss before exceptional and extraordinary items and tax'], minScore: 0.8 } },
  { key: 'fin.exceptionalItems', stmt: 'PL', spec: { any: ['exceptional items'], not: ['before', 'after'] } },
  { key: 'fin.pbt', stmt: 'PL', spec: { any: ['restated profit before tax', 'profit before tax', 'profit loss before tax'], not: ['exceptional', 'extraordinary', 'net profit before tax', 'discontinued', 'discontinuing'] } },
  { key: 'fin.pat', stmt: 'PL', spec: { any: ['restated profit net of tax', 'profit after tax', 'restated profit for the year', 'profit for the year', 'profit loss for the year'], not: ['comprehensive', 'before', 'attributable to non', 'minority', 'non controlling', 'non-controlling', 'margin'], minScore: 0.8 } },
  { key: 'fin.pbt', stmt: 'PL', fallback: true, figuresOnly: true, spec: { any: ['net profit before tax'], not: ['exceptional', 'extraordinary'] } },
  // an issuer with losses in every period prints "Restated loss before tax", "Restated loss for the period/year"
  { key: 'fin.pbt', stmt: 'PL', fallback: true, lossOnly: true, spec: { any: ['restated loss before tax', 'loss before tax'], not: ['exceptional', 'extraordinary', 'discontinued', 'profit'] } },
  { key: 'fin.pat', stmt: 'PL', fallback: true, lossOnly: true, spec: { any: ['restated loss for the period year', 'restated loss for the year', 'loss for the period year', 'loss for the year', 'loss after tax'], not: ['comprehensive', 'before', 'attributable', 'margin', 'discontinued', 'profit'], minScore: 0.8 } },
  { key: 'fin.epsBasic', stmt: 'PL', perShare: true, spec: { any: ['basic earnings per share', 'basic eps'], minScore: 0.72 } },
  { key: 'fin.epsDiluted', stmt: 'PL', perShare: true, spec: { any: ['diluted earnings per share', 'diluted eps'], minScore: 0.72 } },
  // cash flow
  { key: 'fin.cfo', stmt: 'CF', spec: { any: ['net cash from operating activities', 'net cash generated from operating activities', 'net cash flow from operating activities', 'net cash used in operating activities', 'net cash utilised generated in operating activities', 'net cash used in provided by operating activities'], minScore: 0.8 } },
  { key: 'fin.cfi', stmt: 'CF', spec: { any: ['net cash from used in investing activities', 'net cash used in investing activities', 'net cash from investing activities', 'net cash used in investment activities'], minScore: 0.8 } },
  { key: 'fin.cff', stmt: 'CF', spec: { any: ['net cash from used in financing activities', 'net cash from financing activities', 'net cash used in financing activities'], minScore: 0.8 } },
  // the block's total printed without "Net": "Cash Flow From Investing Activities (B)"
  ...(['operating', 'investing', 'financing'] as const).map(
    (a): RowRule => ({
      key: a === 'operating' ? 'fin.cfo' : a === 'investing' ? 'fin.cfi' : 'fin.cff',
      stmt: 'CF',
      fallback: true,
      figuresOnly: true,
      spec: { any: [`cash flow from ${a} activities`, `cash flows from ${a} activities`], not: ['before', 'after', 'change', 'adjust'] },
    }),
  ),
  // "NET CASH GENERATED FROM OPERATION", under the line before the tax paid
  { key: 'fin.cfo', stmt: 'CF', fallback: true, figuresOnly: true, spec: { any: ['net cash generated from operations', 'net cash generated from operation', 'net cash from operations'], not: ['before', 'change', 'adjust'], minScore: 0.8 } },
  // NBFC cash flows occasionally label the operating total "Cash generated from/(used in) operations (A)";
  // rawTest requires "(A)" so the pre-tax subtotal line of the same wording is never taken.
  {
    key: 'fin.cfo',
    stmt: 'CF',
    fallback: true,
    figuresOnly: true,
    rawTest: /\(\s*A\s*\)\s*$/i,
    spec: { any: ['cash generated from used in operations', 'cash generated from operations'], not: ['before', 'after', 'change', 'adjust'] },
  },
  { key: 'fin.capex', stmt: 'CF', spec: { any: ['payments for purchase of property, plant and equipment', 'payments for purchase of intangible assets and capital work in progress', 'purchase of property, plant and equipment'], not: ['right of use', 'proceeds', 'sale'], minScore: 0.8 }, sum: true },
  {
    key: 'fin.closingCash',
    stmt: 'CF',
    spec: { any: ['cash and cash equivalents at the end of the year/period', 'cash and cash equivalents at the end', 'closing balance of cash and cash equivalents', 'closing balance of cash and bank balances'], minScore: 0.8 },
  },
];

function classifyText(s: string): Statement | null {
  // a title misspelt in print ("ASSETS AND LIABILITES") names the statement all the same
  if (/assets and liabilit|balance sheet|financial position/.test(s)) return 'BS';
  if (/profit and loss|profit or loss|income statement/.test(s)) return 'PL';
  if (/cash flow/.test(s)) return 'CF';
  if (/key performance indicators|kpis/.test(s)) return 'KPI';
  return null;
}

/** A statement title line ("Summary of restated consolidated statement of profit and loss"). */
const TITLE_LINE = /^(?:summary\s+(?:of\s+)?)?(?:the\s+)?(?:restated\s+)?(?:(?:consolidated|standalone)\s+)?(?:summary\s+)?(?:statement\s+of\s+|balance\s+sheet\b|cash\s+flow\s+statement\b)/i;

export function classifyTable(t: Table, prev: Statement | null): Statement | null {
  const direct = classifyText(norm(`${t.caption} ${t.headerText}`));
  if (direct) return direct;
  // a title printed a few lines above the column headers (only title lines, so a row such as
  // "...gains on cash flow hedges" above a table does not make it a cash flow statement)
  for (const line of t.context ?? []) {
    if (!TITLE_LINE.test(line.trim())) continue;
    const s = classifyText(norm(line));
    if (s) return s;
  }
  return prev;
}

/**
 * The balance sheet heading in force at every figure line of the statement pages, read in page
 * order so a heading carries over a page break ("Current liabilities" on one page, its rows on
 * the next). Keyed by page number and line baseline.
 */
export function balanceSheetSections(pages: ParsedPage[]): Map<string, BsSection> {
  const out = new Map<string, BsSection>();
  let cur: BsSection | null = null;
  for (const page of pages) {
    for (const ln of page.lines) {
      // headings numbered without a stop ("2 Non-Current Liabilities", "II ASSETS") as well
      const t = ln.text
        .replace(LIST_MARKER, '')
        .replace(/^\(?[A-Z]\)?[.)]?\s+/, '')
        .replace(/^(?:\d{1,2}|[IVX]{1,4})\s+(?=[A-Za-z])/, '')
        .trim();
      const hasFigures = /\d/.test(t);
      const head = /^(total\s+)?(non[-\s]*current|current)\s+(assets|liabilities)\b/i.exec(t);
      // a heading opens a section; its "Total ..." line is the last line of it
      if (head && !head[1] && !hasFigures) cur = `${/non/i.test(head[2]) ? 'non-current' : 'current'} ${head[3].toLowerCase()}` as BsSection;
      else if (!hasFigures && /^(equity|equity and liabilities|shareholder'?s'? funds?)$/i.test(t.replace(/[’‘]/g, "'"))) cur = 'equity';
      if (cur) out.set(`${page.pageNo}:${ln.y.toFixed(1)}`, cur);
      if (head && head[1]) cur = null;
    }
  }
  return out;
}

/** "Financial Liabilities Borrowings": the Ind AS sub-heading printed on the line of its first item. */
function withoutSubHeading(label: string): string {
  return label.replace(/^\s*financial\s+(?:assets|liabilities)\b\s*[:\-–]?\s*/i, '');
}

/**
 * "Basic" / "Diluted" rows under an earnings per share heading, or labelled "(₹ per share)". A row
 * restated for a later bonus issue or split ("- Basic (post bonus) II.X") is the same row: the
 * statements count shares as they stand after it. A row before it ("(pre bonus)") is not read.
 */
function epsRowScore(row: TRow, kind: 'basic' | 'diluted'): number {
  const bare = row.label
    .replace(LIST_MARKER, '')
    .replace(/\((?:in\s*)?(?:₹|rs\.?|inr)[^)]*\)|\(₹\s*per\s*(?:equity\s*)?share\)/gi, ' ')
    .replace(/\(\s*(?:post|after|adjusted\s+for)[\s-]*(?:the\s+)?(?:bonus|split|sub[\s-]*division)(?:\s+issue)?\s*\)/gi, ' ')
    .replace(/\s[IVX]{1,4}\.(?:[IVX]{1,5}|\d{1,2})\s*$/i, ' ')
    .replace(/[^A-Za-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!new RegExp(`^${kind}(?: eps)?$`).test(bare)) return 0;
  const context = `${row.group ?? ''} ${row.label}`;
  return /earnings per|per (?:equity )?share|\beps\b|₹|\brs\b/i.test(context) ? 0.9 : 0;
}

export interface StatementTable {
  stmt: Statement;
  table: Table;
  page: ParsedPage;
}

/** Read and classify all statement tables in a page range (statement type carries across pages). */
/**
 * Whose accounts a statement's title says it is: "Restated standalone statement of ..." (the company
 * alone) or "Restated consolidated statement of ..." (the company with its subsidiaries).
 */
function basisNamed(titles: string[]): 'own' | 'group' | null {
  const t = titles.filter((x) => /\b(?:statements?\s+of|balance\s+sheet|financial\s+(?:statements?|information)|cash\s+flows?)\b/i.test(x) && x.length < 140).join(' ');
  const [own, group] = [/\bstandalone\b/i.test(t), /\bconsolidated\b/i.test(t)];
  return own === group ? null : own ? 'own' : 'group';
}

export function readStatementTables(pages: ParsedPage[], defaultScale: MoneyScale | null): StatementTable[] {
  const out: StatementTable[] = [];
  let cur: Statement | null = null;
  let basis: 'own' | 'group' | null = null;
  const ofCompanyAlone = new Set<StatementTable>();
  let lastScale: MoneyScale | null = defaultScale;
  for (const page of pages) {
    const tables = readTables(page);
    basis = basisNamed(page.lines.slice(0, 10).map((l) => l.text)) ?? basis;
    for (const t of tables) {
      // a caption that is just the previous data row is not a caption
      const stmt = classifyTable(t, cur);
      if (!stmt) continue;
      if (stmt !== cur && classifyTable(t, null)) {
        cur = stmt;
      }
      if (!t.scale) {
        t.scale = lastScale;
        if (t.scale) {
          t.scaleFrom = 'carried';
          // the unit carried from an earlier table, on a page that names another one for its amounts
          const other = scalesNamed(page.text).find((s) => s !== t.scale);
          if (other) t.doubts = mergeDoubts(t.doubts, [doubt('scale-vs-heading', `The amount was converted as ₹ ${t.scale.toLowerCase()}, the unit of an earlier table, but page ${page.pageNo} says ${other.toLowerCase()}`)]);
        }
      } else lastScale = t.scale;
      const st: StatementTable = { stmt: cur ?? stmt, table: t, page };
      basis = basisNamed([...(t.context ?? []), t.caption, t.headerText]) ?? basis;
      if (basis === 'own') ofCompanyAlone.add(st);
      out.push(st);
    }
  }
  // an offer document that prints both sets of statements: the issuer is appraised on the group's, and
  // the company's own are never mixed with them
  const both = new Set(out.filter((x) => !ofCompanyAlone.has(x)).map((x) => x.stmt));
  return out.filter((x) => {
    if (!ofCompanyAlone.has(x) || !both.has(x.stmt)) return true;
    // the group's may go back fewer years (a subsidiary bought lately): the earlier ones stand in the
    // company's own statements alone, and are read from there with a doubt for a person to settle
    const given = new Set(out.filter((y) => y.stmt === x.stmt && !ofCompanyAlone.has(y)).flatMap((y) => y.table.columns.map((c) => c.period?.key)));
    for (const c of x.table.columns) if (c.period && given.has(c.period.key)) c.period = null;
    if (!x.table.columns.some((c) => c.period)) return false;
    x.table.doubts = mergeDoubts(x.table.doubts, [doubt('column-vs-period', `It is from the company's own (standalone) statements on page ${x.page.pageNo}: the consolidated ones do not go back to this period`)]);
    return true;
  });
}

/** What the table, and the column a figure is read from, give to doubt it (see Table.doubts). */
function doubtsAt(t: Table, cell: TCell | null | undefined): Doubt[] | undefined {
  const d = mergeDoubts(t.doubts, cell?.doubts);
  return d.length ? d : undefined;
}

function rowExcerpt(t: Table, r: TRow, ci: number): string {
  const col = t.columns[ci];
  const head = col.period ? `${col.period.kind === 'FY' ? 'FY ended' : `${col.period.months}M ended`} ${col.period.endDate}` : col.header;
  return `${r.label} — ${head}: ${r.values[ci]?.text ?? ''}`;
}

interface Hit {
  st: StatementTable;
  row: TRow;
  ci: number;
  /** the line or heading the figure is printed under, when the caption itself has no figure */
  under?: string;
}

/** A figure in at least one period column. */
function hasFigures(t: Table, r: TRow): boolean {
  return t.columns.some((col, ci) => !!col.period && r.values[ci]?.parsed.value != null);
}

/** "(b) Trade Payables" with no figures, then "- Due to Micro and Small Enterprises", "- Due to Others". */
function subLines(t: Table, r: TRow): TRow[] {
  const out: TRow[] = [];
  for (let i = t.rows.indexOf(r) + 1; i < t.rows.length && /^[-–•·]\s*\S/.test(t.rows[i].label.trim()); i++) out.push(t.rows[i]);
  return out;
}

const OPENS_NEXT_BLOCK = /^(?:total|profit|loss|net)\b/;

/**
 * A caption printed as a heading with its figures on the lines under it ("Exceptional items (IV)",
 * then "Statutory impact of new Labour Codes"). The lines run until the next line another rule reads,
 * a total, profit or net line, or a line that is not a sub-line: under a numbered heading ("(b) Trade
 * Payables") only dashed lines are its own, the next numbered line ("(c) ...") is the heading's
 * neighbour. More than four lines, or none, and nothing is read.
 */
function linesUnderHeading(t: Table, rule: RowRule): { heading: string; rows: TRow[] } | null {
  const first = t.rows.findIndex((r) => !!r.group && matchLabel(r.group, rule.spec) > 0);
  if (first < 0) return null;
  const heading = t.rows[first].group!;
  const numbered = LIST_MARKER.test(heading.trim());
  const rows: TRow[] = [];
  for (let i = first; i < t.rows.length && t.rows[i].group === heading; i++) {
    const r = t.rows[i];
    const label = r.label.trim();
    const subLine = /^[-–•·]\s*\S/.test(label) || (!numbered && !LIST_MARKER.test(label));
    if (!subLine || OPENS_NEXT_BLOCK.test(norm(label)) || STATEMENT_RULES.some((x) => x.stmt === rule.stmt && x.key !== rule.key && matchLabel(label, x.spec) > 0)) break;
    rows.push(r);
    if (rows.length > 4) return null;
  }
  return rows.length ? { heading, rows } : null;
}

/**
 * Emit candidates for statement rows. For "sum" rules the matching rows of one statement are
 * added together (method derived-in-source) and every component is listed in the excerpt.
 */
export function extractStatementRows(ctx: ExtractContext, tables: StatementTable[], locatorPrefix: string, confidence = 0.97): number {
  let n = 0;
  const bsPages: ParsedPage[] = [];
  for (const st of tables) if (st.stmt === 'BS' && !bsPages.includes(st.page)) bsPages.push(st.page);
  const sections = balanceSheetSections(bsPages);
  const emitted = new Set<string>();
  // values emitted per field and period, for the totals worked out from their parts below
  const values = new Map<string, { value: number; precision: number; hit: Hit }>();
  for (const rule of STATEMENT_RULES) {
    const score = (r: TRow): number => {
      // "oprating", "opertaing": a misspelling of the one word every cash flow rule turns on
      const label = rule.stmt === 'CF' ? r.label.replace(/\b(?:oprating|opertaing|operatng|opearting|operting)\b/gi, 'operating').replace(/\bactivit(?:es|eis|is)\b/gi, 'activities').replace(/\bcashflow/gi, 'cash flow') : r.label;
      // the share of an associate's or a joint venture's result is one line of the statement, never its result
      if (rule.key === 'fin.pat' && /^\W*share\s+of\b|\b(?:associates?|joint ventures?)\b/i.test(label)) return 0;
      const s = Math.max(matchLabel(label, rule.spec), rule.stmt === 'BS' ? matchLabel(withoutSubHeading(r.label), rule.spec) : 0);
      if (s > 0 || !rule.perShare) return s;
      return epsRowScore(r, rule.key === 'fin.epsDiluted' ? 'diluted' : 'basic');
    };
    // period -> hits (best single row, or all rows for sum rules)
    const byPeriod = new Map<string, Hit[]>();
    for (const st of tables) {
      if (st.stmt !== rule.stmt) continue;
      const t = st.table;
      let matches = t.rows.filter((r) => score(r) > 0 && (!rule.rawTest || rule.rawTest.test(r.label)));
      // earnings per share before and after a bonus issue, each under its own heading: those after it, which the
      // price is compared with
      if (rule.perShare && t.rows.some((r) => /\bpost[\s-]*bonus\b/i.test(`${r.group ?? ''} ${r.label}`))) matches = matches.filter((r) => !/\bpre[\s-]*bonus\b/i.test(`${r.group ?? ''} ${r.label}`));
      if (rule.section) matches = matches.filter((r) => sections.get(`${st.page.pageNo}:${r.y.toFixed(1)}`) === rule.section);
      if (rule.figuresOnly) matches = matches.filter((r) => hasFigures(t, r));
      // "Cash flow from operating activities" before the tax paid, and "... [A]" after it: the lettered line is the total
      if (rule.key === 'fin.cfo') {
        const lettered = matches.filter((r) => /[([]\s*A\s*[)\]]\s*$/.test(r.label) && hasFigures(t, r));
        if (lettered.length) matches = lettered;
      }
      // each line read, with the caption it is printed under when the caption has no figure itself
      let rows: { r: TRow; under?: string }[];
      if (matches.length) {
        const picked = rule.sum ? matches : [matches.sort((a, b) => score(b) - score(a))[0]];
        rows = picked.flatMap((p) => (hasFigures(t, p) ? [{ r: p }] : subLines(t, p).map((r) => ({ r, under: p.label.trim() }))));
      } else {
        const h = rule.section || rule.perShare || rule.figuresOnly ? null : linesUnderHeading(t, rule);
        if (!h) continue;
        rows = h.rows.map((r) => ({ r, under: h.heading.trim() }));
      }
      if (!rows.length) continue;
      t.columns.forEach((col, ci) => {
        if (!col.period) return;
        const pk = col.period.key;
        const list = byPeriod.get(pk) ?? [];
        if (!rule.sum && list.length) return; // first statement occurrence wins
        for (const { r, under } of rows) {
          const c = r.values[ci];
          if (!c || c.parsed.value === null) continue;
          if (rule.lossOnly && c.parsed.value > 0) continue;
          if (list.some((h) => h.row === r)) continue;
          list.push({ st, row: r, ci, under });
        }
        if (list.length) byPeriod.set(pk, list);
      });
    }
    for (const [pk, hits] of byPeriod) {
      if (rule.fallback && emitted.has(`${rule.key}@${pk}`)) continue;
      // a dash for the year's profit is a line that does not apply (discontinued operations), never a
      // profit of nil; no later table is read in its place
      if ((rule.key === 'fin.pat' || rule.key === 'fin.pbt' || rule.perShare) && hits.every((h) => h.row.values[h.ci]!.parsed.isDash)) continue;
      const scale: MoneyScale | null = rule.perShare ? null : hits[0].st.table.scale;
      if (!rule.perShare && !scale) continue;
      let total = 0;
      let decimals = 0;
      for (const h of hits) {
        const c = h.row.values[h.ci]!;
        const v = c.parsed.value as number;
        total += scale ? shiftDecimal(v, SCALE_EXP[scale]) : v;
        decimals = Math.max(decimals, c.parsed.decimals);
      }
      total = Number(total.toFixed(4));
      const precision = scale ? shiftDecimal(Math.pow(10, -decimals), SCALE_EXP[scale]) : Math.pow(10, -decimals);
      const samePage = hits.filter((h) => h.st.page === hits[0].st.page);
      const bbox: [number, number, number, number] = [
        Math.min(...samePage.map((h) => h.row.x0)),
        Math.min(...samePage.map((h) => h.row.y)) - 2,
        Math.max(...samePage.map((h) => h.row.x1)),
        Math.max(...samePage.map((h) => h.row.yTop)),
      ];
      const derived = hits.length > 1;
      const under = hits.find((h) => h.under)?.under;
      const t0 = hits[0].st.table;
      add(ctx, rule.key, total, {
        period: pk,
        raw: hits.map((h) => h.row.values[h.ci]!.text).join(' + '),
        page: hits[0].st.page,
        excerpt: `${under ? `${under}: ` : ''}${hits.map((h) => `${rowExcerpt(h.st.table, h.row, h.ci)}${h.st.page === hits[0].st.page ? '' : ` (page ${h.st.page.pageNo})`}`).join(' + ')}${scale ? ` (₹ ${scale.toLowerCase()})` : ''}`,
        bbox,
        locator: `${locatorPrefix}${t0.caption && /statement|summary|balance|profit|cash/i.test(t0.caption) ? `: ${t0.caption}` : ''}`.slice(0, 160),
        confidence: confidenceForPage(hits[0].st.page, derived || under ? confidence - 0.02 : confidence),
        method: derived ? 'derived-in-source' : 'table',
        precision,
        doubts: mergeDoubts(...hits.map((h) => doubtsAt(h.st.table, h.row.values[h.ci]))),
        notes: derived
          ? [`Sum of ${hits.length} line items disclosed in the statement${under ? ` (printed under "${under}", which has no figure of its own)` : ''}`]
          : under
            ? [`The line printed under "${under}", which has no figure of its own`]
            : undefined,
      });
      emitted.add(`${rule.key}@${pk}`);
      if (!values.has(`${rule.key}@${pk}`)) values.set(`${rule.key}@${pk}`, { value: total, precision, hit: hits[0] });
      n++;
    }
  }
  n += shareholdersFundsTotal(ctx, tables, locatorPrefix, confidence, emitted);
  n += sectionTotals(ctx, tables, sections, locatorPrefix, confidence, emitted);
  n += grandTotals(ctx, tables, sections, values, locatorPrefix, confidence, emitted);
  n += equityFromParts(ctx, values, locatorPrefix, confidence, emitted);
  n += assetsFromOtherSide(ctx, values, locatorPrefix, confidence, emitted);
  n += nbfcDivision3(ctx, tables, locatorPrefix, confidence, emitted);
  return n;
}

/**
 * Companies Act 2013 Schedule III Division III (NBFC / MFI / HFC) balance sheets present assets and
 * liabilities in order of liquidity ("Financial assets / Non-financial assets", "Financial liabilities /
 * Non-financial liabilities") with no current / non-current split and no manufacturing cost lines.
 * When detected, sum `fin.totalBorrowings` from Debt securities + Borrowings (other than debt
 * securities) + Subordinated liabilities + Deposits, and record absent notes for Division-II-only
 * mandatory fields so they are marked not-applicable rather than missing.
 */
function isNbfcDiv3(tables: StatementTable[]): StatementTable[] {
  const bs = tables.filter((st) => st.stmt === 'BS' && st.table.scale);
  if (!bs.length) return [];
  const allLabels = bs.flatMap((st) => st.table.rows.map((r) => norm(r.label)));
  const hasFinAssets = allLabels.some((l) => l.includes('total financial assets'));
  const hasFinLiab = allLabels.some((l) => l.includes('total financial liabilities'));
  const hasDebt = allLabels.some((l) => /\bdebt securities\b/.test(l) || /\bborrowings other than debt securities\b/.test(l));
  const hasCurrSplit = allLabels.some((l) => /\btotal (?:non[- ]?)?current liabilities\b/.test(l));
  if (!(hasFinAssets && hasFinLiab && hasDebt && !hasCurrSplit)) return [];
  return bs;
}

function nbfcDivision3(ctx: ExtractContext, tables: StatementTable[], locatorPrefix: string, confidence: number, emitted: Set<string>): number {
  const div3 = isNbfcDiv3(tables);
  if (!div3.length) return 0;
  const BORROW_SPEC = { any: ['debt securities', 'borrowings other than debt securities', 'borrowings other than debt', 'subordinated liabilities', 'deposits'], not: ['proceeds', 'repayment', 'interest', 'lease', 'bank', 'fixed', 'security'] };
  const byPeriod = new Map<string, Hit[]>();
  for (const st of div3) {
    const t = st.table;
    const matches = t.rows.filter((r) => hasFigures(t, r) && matchLabel(r.label, BORROW_SPEC) > 0);
    if (!matches.length) continue;
    t.columns.forEach((col, ci) => {
      if (!col.period) return;
      const pk = col.period.key;
      const list: Hit[] = [];
      for (const r of matches) {
        const c = r.values[ci];
        if (!c || c.parsed.value === null) continue;
        list.push({ st, row: r, ci });
      }
      // Prefer the table that has the most complete set of borrowing lines for this period
      // (avoids truncated summary tables where a wrapped caption or blank cell drops a line).
      if (list.length > (byPeriod.get(pk)?.length ?? 0)) byPeriod.set(pk, list);
    });
  }
  let n = 0;
  for (const [pk, hits] of byPeriod) {
    if (emitted.has(`fin.totalBorrowings@${pk}`)) continue;
    const scale = hits[0].st.table.scale!;
    let total = 0;
    let decimals = 0;
    for (const h of hits) {
      const c = h.row.values[h.ci]!;
      total += shiftDecimal(c.parsed.value as number, SCALE_EXP[scale]);
      decimals = Math.max(decimals, c.parsed.decimals);
    }
    total = Number(total.toFixed(4));
    const samePage = hits.filter((h) => h.st.page === hits[0].st.page);
    const bbox: [number, number, number, number] = [
      Math.min(...samePage.map((h) => h.row.x0)),
      Math.min(...samePage.map((h) => h.row.y)) - 2,
      Math.max(...samePage.map((h) => h.row.x1)),
      Math.max(...samePage.map((h) => h.row.yTop)),
    ];
    add(ctx, 'fin.totalBorrowings', total, {
      period: pk,
      raw: hits.map((h) => h.row.values[h.ci]!.text).join(' + '),
      page: hits[0].st.page,
      excerpt: `${hits.map((h) => rowExcerpt(h.st.table, h.row, h.ci)).join(' + ')} (₹ ${scale.toLowerCase()})`,
      bbox,
      locator: `${locatorPrefix}: Schedule III Division III borrowings`,
      confidence: confidenceForPage(hits[0].st.page, confidence - 0.02),
      method: 'derived-in-source',
      precision: shiftDecimal(Math.pow(10, -decimals), SCALE_EXP[scale]),
      notes: [`Sum of ${hits.length} Schedule III Division III (NBFC) borrowing lines: Debt securities, Borrowings (other than debt securities), Subordinated liabilities, and Deposits`],
    });
    emitted.add(`fin.totalBorrowings@${pk}`);
    n++;
  }
  const naKeys = ['fin.ltBorrowings', 'fin.stBorrowings', 'fin.currentAssets', 'fin.nonCurrentAssets', 'fin.currentLiabilities', 'fin.nonCurrentLiabilities', 'fin.inventories', 'fin.materialCost', 'fin.inventoryChange'];
  const p0 = div3[0].page;
  noteAbsent(
    ctx,
    naKeys,
    `Schedule III Division III (NBFC) format presents financial statements in order of liquidity without a current/non-current or manufacturing split (${ctx.doc.fileName}, page ${p0.printedPage ?? p0.pageNo}).`,
  );
  return n;
}

/**
 * Indian GAAP balance sheets end each side with a bare "Total" (or "T O T A L"): one under equity and
 * liabilities, one under the assets. A balance sheet balances, so where a total on the liabilities side
 * equals a total on the assets side in every period both print, they are total equity and
 * liabilities and total assets. (A heading's own "Total" adds up only that heading, so it is not
 * equal to one on the other side.)
 */
function isGrandTotalLabel(label: string): boolean {
  return /^total(?:\s*\(\s*[a-z]\s*=\s*[a-z](?:\s*\+\s*[a-z])+\s*\)|\s*\(\s*[a-z](?:\s*\+\s*[a-z])+\s*\))?$/i.test(label.replace(/\s+/g, ' ').trim());
}

function grandTotals(ctx: ExtractContext, tables: StatementTable[], sections: Map<string, BsSection>, values: Map<string, { value: number; precision: number; hit: Hit }>, locatorPrefix: string, confidence: number, emitted: Set<string>): number {
  const bare: { st: StatementTable; row: TRow; side: 'assets' | 'liabilities' }[] = [];
  for (const st of tables) {
    if (st.stmt !== 'BS' || !st.table.scale) continue;
    let prevSec: BsSection | null = null;
    for (const row of st.table.rows) {
      const ownSec = sections.get(`${st.page.pageNo}:${row.y.toFixed(1)}`) ?? null;
      if (isGrandTotalLabel(row.label)) {
        // A formula-labeled grand total ("Total (C = A+B)") often follows "Total Current Assets (B)",
        // which clears the active section heading; inherit the immediately preceding section.
        const sec = ownSec ?? prevSec;
        if (sec && sec !== 'equity') bare.push({ st, row, side: sec.endsWith('assets') ? 'assets' : 'liabilities' });
      }
      if (ownSec) prevSec = ownSec;
    }
  }
  const byPeriod = (x: (typeof bare)[number]) => {
    const m = new Map<string, { value: number; ci: number }>();
    x.st.table.columns.forEach((col, ci) => {
      const v = x.row.values[ci]?.parsed.value;
      if (col.period && v != null) m.set(col.period.key, { value: v, ci });
    });
    return m;
  };
  let n = 0;
  for (const liab of bare.filter((x) => x.side === 'liabilities')) {
    const lv = byPeriod(liab);
    const assets = bare.find((x) => {
      if (x.side !== 'assets') return false;
      const av = byPeriod(x);
      const common = [...lv.keys()].filter((k) => av.has(k));
      return common.length >= Math.min(2, lv.size) && common.every((k) => Math.abs(lv.get(k)!.value - av.get(k)!.value) <= 0.011);
    });
    if (!assets) continue;
    const av = byPeriod(assets);
    for (const [key, x, m] of [['fin.totalEquityAndLiabilities', liab, lv], ['fin.totalAssets', assets, av]] as const) {
      const scale = x.st.table.scale!;
      for (const [pk, { ci }] of m) {
        if (!lv.has(pk) || !av.has(pk) || emitted.has(`${key}@${pk}`)) continue;
        const tc = x.row.values[ci]!;
        add(ctx, key, Number(shiftDecimal(tc.parsed.value!, SCALE_EXP[scale]).toFixed(4)), {
          period: pk,
          raw: tc.text,
          page: x.st.page,
          excerpt: `${key === 'fin.totalAssets' ? 'Assets' : 'Equity and liabilities'} — Total: ${tc.text} (₹ ${scale.toLowerCase()})`,
          bbox: [x.row.x0, x.row.y - 2, x.row.x1, x.row.yTop],
          locator: `${locatorPrefix}: balance sheet total`,
          confidence: confidenceForPage(x.st.page, confidence - 0.02),
          method: 'table',
          precision: shiftDecimal(Math.pow(10, -tc.parsed.decimals), SCALE_EXP[scale]),
          doubts: doubtsAt(x.st.table, tc),
          notes: [`The bare "Total" closing the ${key === 'fin.totalAssets' ? 'assets' : 'equity and liabilities'}, equal to the total on the other side of the balance sheet`],
        });
        emitted.add(`${key}@${pk}`);
        n++;
      }
    }
  }
  // When "Total Equity and Liabilities" carries its full label (matched above by STATEMENT_RULES)
  // while the assets side closes with a formula-labeled total ("Total (C = A+B)"), match the assets
  // row against the already-extracted liabilities-side total for every common period.
  for (const assets of bare.filter((x) => x.side === 'assets')) {
    const scale = assets.st.table.scale!;
    const av = byPeriod(assets);
    const common = [...av.keys()].filter((pk) => values.has(`fin.totalEquityAndLiabilities@${pk}`));
    if (!common.length || !common.every((pk) => {
      const scaled = shiftDecimal(av.get(pk)!.value, SCALE_EXP[scale]);
      const eqLiab = values.get(`fin.totalEquityAndLiabilities@${pk}`)!;
      return Math.abs(scaled - eqLiab.value) <= Math.max(shiftDecimal(0.011, SCALE_EXP[scale]), eqLiab.precision);
    })) continue;
    for (const pk of common) {
      if (emitted.has(`fin.totalAssets@${pk}`)) continue;
      const tc = assets.row.values[av.get(pk)!.ci]!;
      add(ctx, 'fin.totalAssets', Number(shiftDecimal(tc.parsed.value!, SCALE_EXP[scale]).toFixed(4)), {
        period: pk,
        raw: tc.text,
        page: assets.st.page,
        excerpt: `Assets — ${assets.row.label}: ${tc.text} (₹ ${scale.toLowerCase()})`,
        bbox: [assets.row.x0, assets.row.y - 2, assets.row.x1, assets.row.yTop],
        locator: `${locatorPrefix}: balance sheet total`,
        confidence: confidenceForPage(assets.st.page, confidence - 0.02),
        method: 'table',
        precision: shiftDecimal(Math.pow(10, -tc.parsed.decimals), SCALE_EXP[scale]),
        doubts: doubtsAt(assets.st.table, tc),
        notes: [`The "${assets.row.label}" row closing the assets side, equal to total equity and liabilities`],
      });
      emitted.add(`fin.totalAssets@${pk}`);
      n++;
    }
  }
  return n;
}

/**
 * Total assets of a balance sheet that names only the total of its other side ("Total Equity and
 * Liabilities") and prints a bare "Total" under the assets: the two sides are equal.
 */
function assetsFromOtherSide(ctx: ExtractContext, values: Map<string, { value: number; precision: number; hit: Hit }>, locatorPrefix: string, confidence: number, emitted: Set<string>): number {
  let n = 0;
  for (const [k, total] of values) {
    const pk = /^fin\.totalEquityAndLiabilities@(.+)$/.exec(k)?.[1];
    if (!pk || emitted.has(`fin.totalAssets@${pk}`)) continue;
    const { st, row, ci } = total.hit;
    const cell = row.values[ci]!;
    // the same figure stands under the assets as well
    const twice = st.table.rows.some((r) => r !== row && /^total$/i.test(r.label.trim()) && r.values[ci]?.parsed.value === cell.parsed.value);
    if (!twice) continue;
    add(ctx, 'fin.totalAssets', total.value, {
      period: pk,
      raw: cell.text,
      page: st.page,
      excerpt: `${rowExcerpt(st.table, row, ci)}, the same as the total under the assets${st.table.scale ? ` (₹ ${st.table.scale.toLowerCase()})` : ''}`,
      bbox: [row.x0, row.y - 2, row.x1, row.yTop],
      locator: `${locatorPrefix}: total of the balance sheet`,
      confidence: confidenceForPage(st.page, confidence - 0.03),
      doubts: doubtsAt(st.table, cell),
      method: 'table',
      precision: total.precision,
      notes: ['The total under the assets carries no name of its own; it equals the total of equity and liabilities on the same statement'],
    });
    emitted.add(`fin.totalAssets@${pk}`);
    n++;
  }
  return n;
}

/**
 * Total equity where an Indian GAAP balance sheet prints no line for it: share capital plus reserves
 * and surplus, both read from the same statement for the period.
 */
function equityFromParts(ctx: ExtractContext, values: Map<string, { value: number; precision: number; hit: Hit }>, locatorPrefix: string, confidence: number, emitted: Set<string>): number {
  let n = 0;
  for (const [k, cap] of values) {
    const m = /^fin\.shareCapital@(.+)$/.exec(k);
    if (!m) continue;
    const pk = m[1];
    const other = values.get(`fin.otherEquity@${pk}`);
    if (!other || emitted.has(`fin.totalEquity@${pk}`)) continue;
    // Same balance sheet table only. Indian GAAP uses reserves and surplus; Ind AS may omit the
    // Total Equity line when there is no non-controlling/minority interest row on the statement.
    if (cap.hit.st.table !== other.hit.st.table) continue;
    const isReserves = /reserves?\s*(?:&|and)\s*surplus/i.test(other.hit.row.label);
    const hasNci = cap.hit.st.table.rows.some((r) => /\b(?:non[- ]?controlling|minority)\b/i.test(r.label));
    if (!isReserves && (hasNci || !/other\s+equity/i.test(other.hit.row.label))) continue;
    const tot = cap.value + other.value;
    const ta = values.get(`fin.totalEquityAndLiabilities@${pk}`)?.value ?? values.get(`fin.totalAssets@${pk}`)?.value;
    const ncl = values.get(`fin.nonCurrentLiabilities@${pk}`)?.value;
    const cl = values.get(`fin.currentLiabilities@${pk}`)?.value;
    if (!isReserves && ta !== undefined && ncl !== undefined && cl !== undefined) {
      if (Math.abs(tot - (ta - ncl - cl)) > Math.max(cap.precision, other.precision) * 5) continue;
    }
    const scale = cap.hit.st.table.scale;
    const unit = scale ? ` (₹ ${scale.toLowerCase()})` : '';
    const a = cap.hit.row.values[cap.hit.ci]!.text;
    const b = other.hit.row.values[other.hit.ci]!.text;
    add(ctx, 'fin.totalEquity', Number((cap.value + other.value).toFixed(4)), {
      period: pk,
      raw: `${a} + ${b}`,
      page: cap.hit.st.page,
      excerpt: `${rowExcerpt(cap.hit.st.table, cap.hit.row, cap.hit.ci)} + ${rowExcerpt(other.hit.st.table, other.hit.row, other.hit.ci)}${other.hit.st.page === cap.hit.st.page ? '' : ` (page ${other.hit.st.page.pageNo})`}${unit}`,
      bbox: [Math.min(cap.hit.row.x0, other.hit.row.x0), Math.min(cap.hit.row.y, other.hit.row.y) - 2, Math.max(cap.hit.row.x1, other.hit.row.x1), Math.max(cap.hit.row.yTop, other.hit.row.yTop)],
      locator: `${locatorPrefix}: share capital and other equity`,
      confidence: confidenceForPage(cap.hit.st.page, confidence - 0.03),
      doubts: mergeDoubts(doubtsAt(cap.hit.st.table, cap.hit.row.values[cap.hit.ci]), doubtsAt(other.hit.st.table, other.hit.row.values[other.hit.ci])),
      method: 'derived-in-source',
      precision: Math.max(cap.precision, other.precision),
      derivedFrom: ['fin.shareCapital', 'fin.otherEquity'],
      notes: ['The balance sheet prints no total for equity; this is share capital plus other equity (reserves and surplus) on the same statement'],
    });
    emitted.add(`fin.totalEquity@${pk}`);
    n++;
  }
  return n;
}

const SECTION_TOTAL: Record<Exclude<BsSection, 'equity'>, string> = {
  'non-current assets': 'fin.nonCurrentAssets',
  'current assets': 'fin.currentAssets',
  'non-current liabilities': 'fin.nonCurrentLiabilities',
  'current liabilities': 'fin.currentLiabilities',
};

/**
 * Indian GAAP balance sheets close each heading (non-current liabilities, current liabilities,
 * non-current assets, current assets) with a bare "Total". That row is the heading's total when it
 * is the heading's last line and equals the sum of the lines printed under the heading.
 */
function sectionTotals(ctx: ExtractContext, tables: StatementTable[], sections: Map<string, BsSection>, locatorPrefix: string, confidence: number, emitted: Set<string>): number {
  let n = 0;
  for (const st of tables) {
    if (st.stmt !== 'BS' || !st.table.scale) continue;
    const scale = st.table.scale;
    const rows = st.table.rows;
    const sectionOf = (r: TRow) => sections.get(`${st.page.pageNo}:${r.y.toFixed(1)}`);
    rows.forEach((row, i) => {
      const sec = sectionOf(row);
      if (norm(row.label) !== 'total' || !sec || sec === 'equity') return;
      const key = SECTION_TOTAL[sec];
      // the heading's last line: the next line is under another heading, or a grand total
      const next = rows[i + 1];
      if (next && sectionOf(next) === sec && !/^total (assets|liabilities|equity and liabilities)$/.test(norm(next.label))) return;
      const parts: TRow[] = [];
      for (let j = i - 1; j >= 0 && sectionOf(rows[j]) === sec && norm(rows[j].label) !== 'total'; j--) parts.unshift(rows[j]);
      st.table.columns.forEach((col, ci) => {
        if (!col.period || emitted.has(`${key}@${col.period.key}`)) return;
        const tc = row.values[ci];
        if (!tc || tc.parsed.value === null) return;
        const figures = parts.map((r) => r.values[ci]?.parsed.value).filter((v): v is number => v != null);
        if (figures.length < 2) return;
        const sum = figures.reduce((a, v) => a + v, 0);
        if (Math.abs(sum - tc.parsed.value) > 0.011 * figures.length) return; // a rounding difference per line at most
        add(ctx, key, Number(shiftDecimal(tc.parsed.value, SCALE_EXP[scale]).toFixed(4)), {
          period: col.period.key,
          raw: tc.text,
          page: st.page,
          excerpt: `${sec[0].toUpperCase()}${sec.slice(1)} — Total: ${tc.text} (₹ ${scale.toLowerCase()})`,
          bbox: [row.x0, row.y - 2, row.x1, row.yTop],
          locator: `${locatorPrefix}: ${sec}`,
          confidence: confidenceForPage(st.page, confidence - 0.02),
          method: 'table',
          precision: shiftDecimal(Math.pow(10, -tc.parsed.decimals), SCALE_EXP[scale]),
          doubts: doubtsAt(st.table, tc),
          notes: [`The "Total" closing the ${sec} heading, equal to the sum of the ${figures.length} lines printed under it`],
        });
        emitted.add(`${key}@${col.period.key}`);
        n++;
      });
    });
  }
  return n;
}

/**
 * Indian GAAP balance sheets have no "Total equity" caption: shareholders' funds end in a bare
 * "Total" after share capital and reserves. That row is total equity when it is their sum.
 */
function shareholdersFundsTotal(ctx: ExtractContext, tables: StatementTable[], locatorPrefix: string, confidence: number, emitted: Set<string>): number {
  let n = 0;
  for (const st of tables) {
    if (st.stmt !== 'BS' || !st.table.scale) continue;
    const scale = st.table.scale;
    const rows = st.table.rows;
    const i = rows.findIndex((r) => norm(r.label) === 'total');
    if (i < 2) continue;
    const parts = rows.slice(Math.max(0, i - 4), i);
    const cap = parts.some((r) => matchLabel(r.label, { any: ['share capital', 'equity share capital'], not: ['preference', 'application'] }) > 0);
    const res = parts.some((r) => matchLabel(r.label, { any: ['reserves and surplus', 'other equity'] }) > 0);
    if (!cap || !res) continue;
    st.table.columns.forEach((col, ci) => {
      if (!col.period || emitted.has(`fin.totalEquity@${col.period.key}`)) return;
      const tc = rows[i].values[ci];
      if (!tc || tc.parsed.value === null) return;
      const sum = parts.reduce((acc, r) => acc + (r.values[ci]?.parsed.value ?? 0), 0);
      if (Math.abs(sum - tc.parsed.value) > 0.011 * parts.length) return; // a rounding difference per line at most
      add(ctx, 'fin.totalEquity', Number(shiftDecimal(tc.parsed.value, SCALE_EXP[scale]).toFixed(4)), {
        period: col.period.key,
        raw: tc.text,
        page: st.page,
        excerpt: `Shareholders' funds — Total: ${tc.text} (₹ ${scale.toLowerCase()})`,
        bbox: [rows[i].x0, rows[i].y - 2, rows[i].x1, rows[i].yTop],
        locator: `${locatorPrefix}: shareholders' funds`,
        confidence: confidenceForPage(st.page, confidence - 0.02),
        method: 'table',
        precision: shiftDecimal(Math.pow(10, -tc.parsed.decimals), SCALE_EXP[scale]),
        doubts: doubtsAt(st.table, tc),
        notes: ["The \"Total\" of shareholders' funds, equal to share capital plus reserves on the same statement"],
      });
      emitted.add(`fin.totalEquity@${col.period.key}`);
      n++;
    });
  }
  return n;
}

// ---------------------------------------------------------------------------
// KPI table
// ---------------------------------------------------------------------------

interface KpiRule {
  key: string;
  spec: LabelSpec;
  pct?: boolean;
}

const KPI_RULES: KpiRule[] = [
  { key: 'fin.revenue', spec: { any: ['revenue from operations'], not: ['growth', 'split'] } },
  { key: 'kpi.revenueGrowth', spec: { any: ['revenue growth'] }, pct: true },
  { key: 'kpi.grossProfit', spec: { any: ['gross profit'], not: ['margin'] } },
  { key: 'kpi.grossMargin', spec: { any: ['gross profit margin', 'gross margin'] }, pct: true },
  { key: 'kpi.ebitda', spec: { any: ['ebitda'], not: ['margin'] } },
  { key: 'kpi.ebitdaMargin', spec: { any: ['ebitda margin'] }, pct: true },
  { key: 'fin.pat', spec: { any: ['pat', 'profit after tax'], not: ['margin'] } },
  // "Profit for the year / period margin", "Net profit margin"; never a gross, operating or EBITDA margin
  { key: 'kpi.patMargin', spec: { any: ['pat margin', 'profit after tax margin', 'profit margin'], not: ['gross', 'operating', 'ebit'] }, pct: true },
  { key: 'kpi.roce', spec: { any: ['roce', 'return on capital employed'] }, pct: true },
  { key: 'kpi.roe', spec: { any: ['roe', 'return on equity'] }, pct: true },
  { key: 'kpi.fixedAssetTurnover', spec: { any: ['net tangible fixed asset turnover'], minScore: 0.75 } },
  { key: 'kpi.workingCapitalDays', spec: { any: ['working capital days'] } },
  { key: 'kpi.exportShare', spec: { any: ['export share in revenue', 'export share'] }, pct: true },
  { key: 'kpi.orderBook', spec: { any: ['confirmed order book', 'order book'], not: ['split'] } },
  { key: 'fin.totalBorrowings', spec: { any: ['total borrowings'] } },
];

/**
 * Words that make a measure another measure: "Adjusted EBITDA", "Operating EBITDA", "Cash PAT",
 * "EBITDA before exceptional items", "Pre-Ind AS 116 EBITDA". A row labelled so is never read as
 * the plain measure, whether or not the table also prints the plain one.
 */
const QUALIFIED_MEASURE = /\b(?:adjusted|adj|operating|normali[sz]ed|core|cash|excluding|excl|before|without|segment|(?:pre|post)[\s-]*ind[\s-]*as)\b/i;

/** Strip unit words that sit in the label zone of KPI tables ("₹ million", "%", "Times"). */
function kpiLabel(label: string): { label: string; scale: MoneyScale | null; pct: boolean; money: boolean } {
  let scale: MoneyScale | null = null;
  if (/₹\s*(in\s+)?million|rs\.?\s*million|in million/i.test(label)) scale = 'MILLION';
  else if (/₹\s*(in\s+)?crore|in crore/i.test(label)) scale = 'CRORE';
  else if (/₹\s*(in\s+)?lakh|in lakh/i.test(label)) scale = 'LAKH';
  const pct = /%|\bper\s?cent\b/i.test(label);
  const money = scale !== null || /₹|\brs\.?(?=\s|$|\))|\binr\b/i.test(label);
  const clean = label
    .replace(/^\d{1,2}\.?\s+/, '')
    .replace(/\(\d{1,2}\)/g, ' ')
    // the definition after the name: "EBITDA Margin as a percentage of Total Income", "PAT Margin (% of Total Income)"
    .replace(/\s+as\s+(?:a\s+)?(?:%\s+)?(?:a\s+)?(?:percentage|%)\s+of\b.*$/i, '')
    .replace(/\s*\(\s*%\s+of\b[^)]*\)?.*$/i, '')
    .replace(/([A-Za-z)])\d{1,2}\b/g, '$1') // footnote numbers glued to a word: "EBITDA2", "Margin (%)3"
    .replace(/₹\s*(in\s+)?(million|crore|lakhs?)/gi, ' ')
    // "EBITDA (Rs. in Lakhs)", "PAT (INR in million)"
    .replace(/\(\s*(?:Rs\.?|INR)\s*(?:in\s+)?(?:million|crores?|lakhs?)\s*\)/gi, ' ')
    .replace(/\bno\.? of days\b/gi, ' ')
    .replace(/\brefer note \d+#?/gi, ' ')
    .replace(/\(\s*(?:%|in %|₹|times|x)\s*\)/gi, ' ')
    .replace(/\btimes\s*$/i, ' ')
    .replace(/(^|\s)%(?=\s|$)/g, ' ')
    .replace(/([A-Za-z])%(?=\s|$)/g, '$1') // "ROCE%"
    .replace(/\(\s*\)/g, ' ') // the brackets a unit was taken out of: "EBITDA ( )"
    .replace(/\s+/g, ' ')
    .trim();
  return { label: clean, scale, pct, money };
}

export function extractKpiTable(ctx: ExtractContext, pages: ParsedPage[], knownPeriods?: Set<string>): number {
  let n = 0;
  // Where the periods of the financial statements are known, only those columns are read: a column
  // whose heading reads as some other period (a date from the sentence above the table, say) is
  // left alone and never filed under a period the company does not report.
  const reported = (t: Table): Table => (knownPeriods?.size ? { ...t, columns: t.columns.map((c) => (c.period && !knownPeriods.has(c.period.key) ? { ...c, period: null } : c)) } : t);
  // the first KPI table read (later tables compare peers); its continuation on the next page counts
  let first: { pageNo: number; table: Table; fullCols: number } | null = null;
  for (const page of pages) {
    if (first && page.pageNo > first.pageNo + 1) break;
    if (!first && !/key performance indicators|\bKPIs?\b/i.test(page.text)) continue;
    for (const raw of readTables(page)) {
      let t = reported(raw);
      let fullCols = t.columns.length;
      if (first) {
        // Continuation after a side-by-side Restated | Combined KPI table: keep only the Restated half.
        if (first.fullCols > first.table.columns.length && t.columns.length === first.fullCols && Math.abs(t.columns[0].right - first.table.columns[0].right) <= 12) {
          t = { ...t, columns: t.columns.slice(0, first.table.columns.length) };
        }
        // Carried over to the next page: either without a header row of its own, or with the same
        // period header row repeated across the page break ("Repeat Header Rows").
        const sameCols = sameColumns(first.table, t);
        const repeatedPeriods =
          t.columns.some((c) => c.period) &&
          t.columns.length === first.table.columns.length &&
          t.columns.every((c, i) => !c.period || c.period.key === first!.table.columns[i].period?.key);
        if (page.pageNo !== first.pageNo + 1 || !sameCols || (t.columns.some((c) => c.period) && !repeatedPeriods)) continue;
        const above = first.table;
        t = { ...t, scale: t.scale ?? above.scale, columns: t.columns.map((c, i) => ({ ...c, period: c.period ?? above.columns[i].period })) };
      } else if (t.columns.filter((c) => c.period).length < 2) continue;
      // the same period in two columns: peer comparison (skip), unless explicitly Restated vs Combined/Proforma
      else if (repeatsPeriod(t)) {
        const half = restatedHalf(page, t);
        if (!half) continue;
        fullCols = t.columns.length;
        t = half;
      }
      // KPI tables list our company only (peer comparison tables have company columns, no periods)
      const got = kpiRows(ctx, page, t, !!first);
      if (got && !first) first = { pageNo: page.pageNo, table: t, fullCols };
      n += got;
    }
  }
  return n;
}

const PLAIN_MEASURES: { key: string; target: string; pct: boolean }[] = [
  { key: 'kpi.ebitda', target: 'ebitda', pct: false },
  { key: 'kpi.ebitdaMargin', target: 'ebitda margin', pct: true },
];

/**
 * EBITDA and the EBITDA margin from the accounting ratios of "Other Financial Information", for the
 * periods the key performance indicators table gave none for (a company whose own indicators are
 * "Adjusted EBITDA" still prints the plain measure here). Only a row labelled with the measure
 * alone is read ("EBITDA (6)", "EBITDA Margin % (M) = (E)/(L)"): never "Adjusted EBITDA" or
 * "EBITDA (excluding other income)". The first table that prints the row is read.
 */
export function extractPlainEbitda(ctx: ExtractContext, pages: ParsedPage[], knownPeriods: Set<string>): number {
  let n = 0;
  const have = (key: string, period: string) => ctx.out.some((c) => c.fieldKey === key && c.period === period);
  for (const m of PLAIN_MEASURES) {
    const want = new Set(tokens(m.target));
    const done = new Set<string>();
    for (const page of pages) {
      for (const t of readTables(page)) {
        const rows = t.rows
          .map((r) => ({ r, k: kpiLabel(r.label) }))
          .filter((x) => (m.pct ? !x.k.money : !x.k.pct))
          .filter((x) => {
            const got = new Set(tokens(x.k.label));
            return got.size === want.size && [...want].every((w) => got.has(w));
          });
        if (rows.length !== 1) continue;
        const { r, k } = rows[0];
        const scale = m.pct ? null : k.scale ?? t.scale;
        if (!m.pct && !scale) continue;
        t.columns.forEach((col, ci) => {
          if (!col.period || !knownPeriods.has(col.period.key) || done.has(col.period.key) || have(m.key, col.period.key)) return;
          const cell = r.values[ci];
          if (!cell || cell.parsed.value === null) return;
          // a margin is printed as a percentage; a bare number in its row is something else
          if (m.pct && !/%/.test(`${cell.text} ${r.label}`)) return;
          const v = cell.parsed.value;
          add(ctx, m.key, scale ? shiftDecimal(v, SCALE_EXP[scale]) : v, {
            period: col.period.key,
            raw: cell.text,
            page,
            excerpt: `${k.label} — ${col.period.kind === 'FY' ? 'FY ended' : `${col.period.months}M ended`} ${col.period.endDate}: ${cell.text}${scale ? ` (₹ ${scale.toLowerCase()})` : ''}`,
            bbox: [r.x0, r.y - 2, r.x1, r.yTop],
            locator: 'Other Financial Information: accounting ratios',
            confidence: confidenceForPage(page, 0.95),
            method: 'table',
            precision: scale ? shiftDecimal(Math.pow(10, -cell.parsed.decimals), SCALE_EXP[scale]) : Math.pow(10, -cell.parsed.decimals),
            notes: [
              `Read from "Other Financial Information": the key performance indicators table gives no plain ${m.pct ? 'EBITDA margin' : 'EBITDA'} for this period.`,
              ...(/\*/.test(cell.text) ? ['Not annualised (stub period)'] : []),
            ],
          });
          done.add(col.period.key);
          n++;
        });
      }
    }
  }
  return n;
}

function repeatsPeriod(t: Table): boolean {
  const keys = t.columns.flatMap((c) => (c.period ? [c.period.key] : []));
  return new Set(keys).size < keys.length;
}

/**
 * Side-by-side KPI table ("Restated Financial Statements" on the left, "Special Purpose Combined"
 * or "Proforma" on the right) repeating the exact same period sequence twice: return only the
 * Restated (left) half so standalone/restated company metrics are read without mixing combined figures.
 */
function restatedHalf(page: ParsedPage, t: Table): Table | null {
  const pIdx = t.columns.map((c, i) => (c.period ? i : -1)).filter((i) => i >= 0);
  if (pIdx.length < 4 || pIdx.length % 2 !== 0) return null;
  const half = pIdx.length / 2;
  const left = pIdx.slice(0, half).map((i) => t.columns[i].period!.key);
  const right = pIdx.slice(half).map((i) => t.columns[i].period!.key);
  if (new Set(left).size !== half || !left.every((k, j) => k === right[j])) return null;
  const topY = t.rows[0]?.yTop;
  if (topY === undefined) return null;
  const headerLines = page.lines.filter((l) => l.y >= topY && l.y <= topY + 140);
  const sameLine = headerLines.some((l) => /\bRestated\b.*\b(?:Special\s+Purpose\s+Combined|Combined\s+Financial|Pro[- ]?forma)\b/i.test(l.text));
  const restatedLine = headerLines.find((l) => /\bRestated\b/i.test(l.text));
  const combinedLine = headerLines.find((l) => /\b(?:Special\s+Purpose\s+Combined|Combined\s+Financial|Pro[- ]?forma)\b/i.test(l.text));
  if (!sameLine && (!restatedLine || !combinedLine || combinedLine.x0 <= restatedLine.x0 + 30)) return null;
  return { ...t, columns: t.columns.slice(0, pIdx[half]) };
}

/** Two tables with the same number of columns at the same places (a table continued on a new page). */
function sameColumns(a: Table, b: Table): boolean {
  return a.columns.length === b.columns.length && a.columns.every((c, i) => Math.abs(c.right - b.columns[i].right) <= 12);
}

function kpiRows(ctx: ExtractContext, page: ParsedPage, t: Table, continued: boolean): number {
  let n = 0;
  for (const rule of KPI_RULES) {
    const isMoney = !rule.pct && rule.key !== 'kpi.workingCapitalDays' && rule.key !== 'kpi.fixedAssetTurnover';
    const matches = t.rows
      .map((r) => ({ r, k: kpiLabel(r.label) }))
      // a percentage row never fills an amount, and an amount row never fills a percentage
      .filter((x) => (rule.pct ? !x.k.money : !(isMoney && x.k.pct)))
      .map((x) => ({ ...x, s: matchLabel(x.k.label, rule.spec) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s);
    // an adjusted, operating or cash measure is another measure than the plain one
    const match = matches.find((x) => !QUALIFIED_MEASURE.test(x.k.label));
    if (!match) {
      if (matches.length)
        noteUnread(ctx, [rule.key], `${fieldDef(rule.key).label}: the key performance indicators table on page ${page.pageNo} prints "${matches[0].k.label}", a measure of its own and not the plain one; not read.`);
      continue;
    }
    // the unit printed with the row, else the table's "(₹ in million)" note
    const scale = match.k.scale ?? (isMoney ? t.scale : null);
    t.columns.forEach((col, ci) => {
      if (!col.period) return;
      const cell = match.r.values[ci];
      if (!cell || cell.parsed.value === null) return;
      const v = cell.parsed.value;
      if (isMoney && !scale) return;
      const value = isMoney && scale ? shiftDecimal(v, SCALE_EXP[scale]) : v;
      const precision = isMoney && scale ? shiftDecimal(Math.pow(10, -cell.parsed.decimals), SCALE_EXP[scale]) : Math.pow(10, -cell.parsed.decimals);
      const notes: string[] = [];
      if (/\*/.test(cell.text)) notes.push('Not annualised (stub period)');
      if (continued) notes.push('Table continued from the previous page; columns as headed there');
      add(ctx, rule.key, value, {
        period: col.period.key,
        raw: cell.text,
        page,
        excerpt: `${match.k.label} — ${col.period.kind === 'FY' ? 'FY ended' : `${col.period.months}M ended`} ${col.period.endDate}: ${cell.text}${isMoney && scale ? ` (₹ ${scale.toLowerCase()})` : ''}`,
        bbox: [match.r.x0, match.r.y - 2, match.r.x1, match.r.yTop],
        locator: 'Basis for Offer Price: Key Performance Indicators',
        confidence: confidenceForPage(page, match.k.scale || !isMoney ? 0.95 : 0.93),
        method: 'table',
        precision,
        notes: notes.length ? notes : undefined,
      });
      n++;
    });
  }
  return n;
}

// ---------------------------------------------------------------------------
// Accounting ratios ("Other Financial Information")
// ---------------------------------------------------------------------------

/** The net asset value row of the accounting ratios table, not a value after the issue at a price. */
export const NAV_ROW: LabelSpec = {
  any: ['net asset value per equity share', 'net asset value per share', 'net asset value per'],
  not: ['after the issue', 'after the offer', 'post issue', 'post offer', 'floor price', 'cap price', 'issue price', 'offer price'],
};

/**
 * Net asset value per share for every period of the accounting ratios table printed under "Other
 * Financial Information" (SEBI ICDR Regulations, Schedule VI Part A, clause 11). Only columns
 * whose period the financial statements also report are read, so a column heading read as some
 * other period is left alone. A table with more than one net asset value row (before and after a
 * bonus issue) is left to the analyst with a note: the labels do not say which row to use. The
 * first table that gives a period wins.
 */
export function extractAccountingRatios(ctx: ExtractContext, pages: ParsedPage[], knownPeriods: Set<string>): number {
  let n = 0;
  const done = new Set<string>();
  for (const page of pages) {
    for (const t of readTables(page)) {
      const rows = t.rows.filter((r) => matchLabel(r.label, NAV_ROW) > 0);
      if (!rows.length) continue;
      const cols = t.columns.flatMap((col, ci) => (col.period && knownPeriods.has(col.period.key) && !done.has(col.period.key) ? [{ period: col.period, ci }] : []));
      if (!cols.length) continue;
      if (rows.length > 1) {
        noteUnread(ctx, ['val.navPerShare'], `Net asset value per share: the accounting ratios table on page ${page.pageNo} prints ${rows.length} rows for it (${rows.map((r) => `"${r.label}"`).join(', ')}); not read, because the labels do not say which one to use`);
        continue;
      }
      const r = rows[0];
      for (const { period, ci } of cols) {
        const cell = r.values[ci];
        if (!cell || cell.parsed.value === null) continue;
        add(ctx, 'val.navPerShare', cell.parsed.value, {
          period: period.key,
          raw: cell.text,
          page,
          excerpt: `${r.label} — ${period.kind === 'FY' ? 'FY ended' : `${period.months}M ended`} ${period.endDate}: ${cell.text}`,
          bbox: [r.x0, r.y - 2, r.x1, r.yTop],
          locator: 'Other Financial Information: accounting ratios',
          confidence: confidenceForPage(page, 0.95),
          method: 'table',
          precision: Math.pow(10, -cell.parsed.decimals),
        });
        done.add(period.key);
        n++;
      }
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// Capitalisation statement
// ---------------------------------------------------------------------------

/** The total borrowings row of the capitalisation statement, not a ratio row ("Total borrowings/Total equity"). */
export const CAP_TOTAL_ROW: LabelSpec = { any: ['total borrowings', 'total debt', 'total debts'], not: ['equity', 'ratio'] };

/**
 * A ratio row of the capitalisation statement: one caption over another ("Total debt / shareholders'
 * funds", "Long term debt to equity"). Its figure is a number of times, never an amount of borrowings.
 */
const CAP_RATIO_ROW = /\bratio\b|\btimes\b|(?:\/|\bto\b|\bby\b|\bdivided\b)\W*(?:total\s+|long[- ]term\s+|short[- ]term\s+)?(?:share\s?holders?\b|equity\b|net\s?worth\b|own(?:ed)?\s+funds?\b|funds?\b|capital\b)/i;

/** Drop the line references these tables print after a label: "(B)", "(C = A + B)", "(E=B+C)", "(III = I + II)". */
const lineRefsOff = (label: string) => label.replace(/\(\s*[A-Za-z]{1,4}(?:\s*[=+\-/]\s*[A-Za-z]{1,4})*\s*\)/g, ' ');

/**
 * Total borrowings from the capitalisation statement (SEBI ICDR Regulations, Schedule VI): the
 * company's borrowings and equity as at its last restated balance sheet, before the offer and "as
 * adjusted for the offer". Only the figure before the offer is read: the first column with a
 * figure whose heading does not say adjusted or post. Its date is the column heading's, else the
 * one in the opening sentence ("capitalisation as at June 30, 2026"); when both give a date they
 * must agree. The figure is read only for a period the financial statements report.
 */
export function extractCapitalisation(ctx: ExtractContext, pages: ParsedPage[], knownPeriods: Set<string>): number {
  const byEnd = new Map<string, Period>();
  for (const key of knownPeriods) {
    const p = periodFromKey(key);
    if (p) byEnd.set(p.endDate, p);
  }
  for (const page of pages) {
    const opening = /capitali[sz]ation\s+as\s+(?:at|on)\s+/i.exec(page.text);
    const from = opening ? opening.index + opening[0].length : -1;
    const stated = opening ? (findDates(page.text.slice(from, from + 40)).find((d) => d.index === 0)?.iso ?? null) : null;
    for (const t of readTables(page, { minNumericCols: 1 })) {
      if (!t.scale) continue;
      const rows = t.rows.filter((r) => !CAP_RATIO_ROW.test(lineRefsOff(r.label)) && matchLabel(lineRefsOff(r.label), CAP_TOTAL_ROW) > 0);
      if (rows.length !== 1) continue;
      const r = rows[0];
      const ci = r.values.findIndex((v, i) => v !== null && v.parsed.value !== null && !/adjusted|post/i.test(t.columns[i].header));
      if (ci < 0) continue;
      const heading = t.columns[ci].period?.endDate ?? null;
      if (heading && stated && heading !== stated) continue;
      const period = byEnd.get(heading ?? stated ?? '');
      if (!period) continue;
      const cell = r.values[ci]!;
      add(ctx, 'fin.totalBorrowings', Number(shiftDecimal(cell.parsed.value!, SCALE_EXP[t.scale]).toFixed(4)), {
        period: period.key,
        raw: cell.text,
        page,
        excerpt: `${r.label} — as at ${period.endDate}, before the offer: ${cell.text} (₹ ${t.scale.toLowerCase()})`,
        bbox: [r.x0, r.y - 2, r.x1, r.yTop],
        locator: 'Capitalisation statement',
        confidence: confidenceForPage(page, 0.95),
        method: 'table',
        precision: shiftDecimal(Math.pow(10, -cell.parsed.decimals), SCALE_EXP[t.scale]),
      });
      return 1;
    }
  }
  return 0;
}

export function numberCells(text: string): number[] {
  return (text.match(/\(?-?\d[\d,]*\.?\d*\)?%?/g) ?? []).map((t) => parseNumber(t).value).filter((v): v is number => v !== null);
}
