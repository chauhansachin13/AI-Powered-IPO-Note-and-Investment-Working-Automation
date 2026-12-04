// Financial statement tables (balance sheet, profit and loss, cash flow) -> periodic fields.

import type { ParsedPage } from '../types';
import { readTables, Table, TRow } from '../pdf/tables';
import { LabelSpec, matchLabel, norm } from '../util/text';
import { MoneyScale, parseNumber, SCALE_EXP, shiftDecimal } from '../util/numbers';
import { add, confidenceForPage, ExtractContext } from './common';

export type Statement = 'BS' | 'PL' | 'CF' | 'KPI';

interface RowRule {
  key: string;
  stmt: Statement;
  spec: LabelSpec;
  perShare?: boolean;
  /** Sum all matching rows (e.g. trade payables split into MSME and others). */
  sum?: boolean;
  /** Use the group heading to disambiguate (e.g. "Borrowings" under non-current liabilities). */
  group?: RegExp;
}

export const STATEMENT_RULES: RowRule[] = [
  // balance sheet
  { key: 'fin.ppe', stmt: 'BS', spec: { any: ['property, plant and equipment'], not: ['capital work', 'right of use', 'purchase', 'turnover'] } },
  { key: 'fin.intangibles', stmt: 'BS', spec: { any: ['intangible assets', 'other intangible assets'], not: ['under development', 'purchase'] } },
  { key: 'fin.cwip', stmt: 'BS', spec: { any: ['capital work-in-progress', 'capital work in progress'], not: ['intangible'] } },
  { key: 'fin.nonCurrentAssets', stmt: 'BS', spec: { any: ['total non-current assets', 'total non current assets'] } },
  { key: 'fin.inventories', stmt: 'BS', spec: { any: ['inventories'], not: ['changes', 'increase', 'decrease'] } },
  { key: 'fin.tradeReceivables', stmt: 'BS', spec: { any: ['trade receivables'], not: ['increase', 'decrease', 'days'] } },
  { key: 'fin.cash', stmt: 'BS', spec: { any: ['cash and bank balances', 'cash and cash equivalents'], not: ['beginning', 'end of', 'increase', 'decrease'] } },
  { key: 'fin.otherBankBalances', stmt: 'BS', spec: { any: ['other bank balances', 'bank balances other than cash and cash equivalents'] } },
  { key: 'fin.currentAssets', stmt: 'BS', spec: { any: ['total current assets'] } },
  { key: 'fin.totalAssets', stmt: 'BS', spec: { any: ['total assets'] } },
  { key: 'fin.shareCapital', stmt: 'BS', spec: { any: ['equity share capital'], minScore: 0.8 } },
  { key: 'fin.otherEquity', stmt: 'BS', spec: { any: ['other equity'], minScore: 0.78 } },
  { key: 'fin.totalEquity', stmt: 'BS', spec: { any: ['total equity'], not: ['liabilities'] } },
  { key: 'fin.ltBorrowings', stmt: 'BS', spec: { any: ['long term borrowings', 'non-current borrowings', 'long-term borrowings'] } },
  { key: 'fin.stBorrowings', stmt: 'BS', spec: { any: ['short term borrowings', 'current borrowings', 'short-term borrowings'], not: ['proceeds', 'repayment'] } },
  { key: 'fin.leaseLiabilities', stmt: 'BS', spec: { any: ['long term lease liabilities', 'short term lease liabilities', 'lease liabilities'], not: ['repayment'], minScore: 0.8 }, sum: true },
  { key: 'fin.deferredTaxLiab', stmt: 'BS', spec: { any: ['deferred tax liabilities net', 'deferred tax liabilities'] } },
  { key: 'fin.tradePayables', stmt: 'BS', spec: { any: ['total outstanding dues of micro enterprises and small enterprises', 'total outstanding dues of creditors other than micro and small enterprises', 'trade payables'], not: ['increase', 'decrease', 'days'], minScore: 0.8 }, sum: true },
  { key: 'fin.nonCurrentLiabilities', stmt: 'BS', spec: { any: ['total non-current liabilities', 'total non current liabilities'] } },
  { key: 'fin.currentLiabilities', stmt: 'BS', spec: { any: ['total current liabilities'] } },
  { key: 'fin.totalEquityAndLiabilities', stmt: 'BS', spec: { any: ['total equity and liabilities', 'total liabilities and equity'] } },
  // profit and loss
  { key: 'fin.revenue', stmt: 'PL', spec: { any: ['revenue from operations'], not: ['growth', 'split'] } },
  { key: 'fin.otherIncome', stmt: 'PL', spec: { any: ['other income'], not: ['comprehensive'] } },
  { key: 'fin.totalIncome', stmt: 'PL', spec: { any: ['total income'], not: ['comprehensive'] } },
  { key: 'fin.materialCost', stmt: 'PL', spec: { any: ['cost of materials consumed'] } },
  { key: 'fin.inventoryChange', stmt: 'PL', spec: { any: ['changes in inventories of finished goods', 'changes in inventories'], minScore: 0.8 } },
  { key: 'fin.employeeCost', stmt: 'PL', spec: { any: ['employee benefits expenses', 'employee benefit expenses', 'employee benefits expense'] } },
  { key: 'fin.financeCost', stmt: 'PL', spec: { any: ['finance costs', 'finance cost'], not: ['paid'] } },
  { key: 'fin.depreciation', stmt: 'PL', spec: { any: ['depreciation and amortisation expenses', 'depreciation and amortization expense', 'depreciation and amortisation'] } },
  { key: 'fin.otherExpenses', stmt: 'PL', spec: { any: ['other expenses'] } },
  { key: 'fin.totalExpenses', stmt: 'PL', spec: { any: ['total expenses'] } },
  { key: 'fin.pbtPreExceptional', stmt: 'PL', spec: { any: ['profit before exceptional items and tax', 'profit loss before exceptional and extraordinary items and tax'], minScore: 0.8 } },
  { key: 'fin.exceptionalItems', stmt: 'PL', spec: { any: ['exceptional items'], not: ['before', 'after'] } },
  { key: 'fin.pbt', stmt: 'PL', spec: { any: ['restated profit before tax', 'profit before tax', 'profit loss before tax'], not: ['exceptional', 'net profit before tax'] } },
  { key: 'fin.pat', stmt: 'PL', spec: { any: ['restated profit net of tax', 'profit after tax', 'restated profit for the year', 'profit for the year', 'profit loss for the year'], not: ['comprehensive', 'before', 'attributable to non', 'margin'], minScore: 0.8 } },
  { key: 'fin.epsBasic', stmt: 'PL', perShare: true, spec: { any: ['basic earnings per share', 'basic eps'], minScore: 0.72 } },
  { key: 'fin.epsDiluted', stmt: 'PL', perShare: true, spec: { any: ['diluted earnings per share', 'diluted eps'], minScore: 0.72 } },
  // cash flow
  { key: 'fin.cfo', stmt: 'CF', spec: { any: ['net cash from operating activities', 'net cash generated from operating activities', 'net cash flow from operating activities', 'net cash used in operating activities'], minScore: 0.8 } },
  { key: 'fin.cfi', stmt: 'CF', spec: { any: ['net cash from used in investing activities', 'net cash used in investing activities', 'net cash from investing activities'], minScore: 0.8 } },
  { key: 'fin.cff', stmt: 'CF', spec: { any: ['net cash from used in financing activities', 'net cash from financing activities', 'net cash used in financing activities'], minScore: 0.8 } },
  { key: 'fin.capex', stmt: 'CF', spec: { any: ['payments for purchase of property, plant and equipment', 'payments for purchase of intangible assets and capital work in progress', 'purchase of property, plant and equipment'], not: ['right of use', 'proceeds', 'sale'], minScore: 0.8 }, sum: true },
  { key: 'fin.closingCash', stmt: 'CF', spec: { any: ['cash and cash equivalents at the end of the year/period', 'cash and cash equivalents at the end'], minScore: 0.8 } },
];

export function classifyTable(t: Table, prev: Statement | null): Statement | null {
  const s = norm(`${t.caption} ${t.headerText}`);
  if (/assets and liabilities|balance sheet|financial position/.test(s)) return 'BS';
  if (/profit and loss|profit or loss|income statement/.test(s)) return 'PL';
  if (/cash flow/.test(s)) return 'CF';
  if (/key performance indicators|kpis/.test(s)) return 'KPI';
  return prev;
}

export interface StatementTable {
  stmt: Statement;
  table: Table;
  page: ParsedPage;
}

/** Read and classify all statement tables in a page range (statement type carries across pages). */
export function readStatementTables(pages: ParsedPage[], defaultScale: MoneyScale | null): StatementTable[] {
  const out: StatementTable[] = [];
  let cur: Statement | null = null;
  let lastScale: MoneyScale | null = defaultScale;
  for (const page of pages) {
    const tables = readTables(page);
    for (const t of tables) {
      // a caption that is just the previous data row is not a caption
      const stmt = classifyTable(t, cur);
      if (!stmt) continue;
      if (stmt !== cur && classifyTable(t, null)) {
        cur = stmt;
      }
      if (!t.scale) t.scale = lastScale;
      else lastScale = t.scale;
      out.push({ stmt: cur ?? stmt, table: t, page });
    }
  }
  return out;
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
}

/**
 * Emit candidates for statement rows. For "sum" rules the matching rows of one statement are
 * added together (method derived-in-source) and every component is listed in the excerpt.
 */
export function extractStatementRows(ctx: ExtractContext, tables: StatementTable[], locatorPrefix: string, confidence = 0.97): number {
  let n = 0;
  for (const rule of STATEMENT_RULES) {
    // period -> hits (best single row, or all rows for sum rules)
    const byPeriod = new Map<string, Hit[]>();
    for (const st of tables) {
      if (st.stmt !== rule.stmt) continue;
      const t = st.table;
      const matches = t.rows.filter((r) => matchLabel(r.label, rule.spec) > 0);
      if (!matches.length) continue;
      const rows = rule.sum ? matches : [matches.sort((a, b) => matchLabel(b.label, rule.spec) - matchLabel(a.label, rule.spec))[0]];
      t.columns.forEach((col, ci) => {
        if (!col.period) return;
        const pk = col.period.key;
        const list = byPeriod.get(pk) ?? [];
        if (!rule.sum && list.length) return; // first statement occurrence wins
        for (const r of rows) {
          const c = r.values[ci];
          if (!c || c.parsed.value === null) continue;
          if (list.some((h) => h.row === r)) continue;
          list.push({ st, row: r, ci });
        }
        if (list.length) byPeriod.set(pk, list);
      });
    }
    for (const [pk, hits] of byPeriod) {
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
      const t0 = hits[0].st.table;
      add(ctx, rule.key, total, {
        period: pk,
        raw: hits.map((h) => h.row.values[h.ci]!.text).join(' + '),
        page: hits[0].st.page,
        excerpt: `${hits.map((h) => rowExcerpt(h.st.table, h.row, h.ci)).join(' + ')}${scale ? ` (₹ ${scale.toLowerCase()})` : ''}`,
        bbox,
        locator: `${locatorPrefix}${t0.caption && /statement|summary|balance|profit|cash/i.test(t0.caption) ? `: ${t0.caption}` : ''}`.slice(0, 160),
        confidence: confidenceForPage(hits[0].st.page, derived ? confidence - 0.02 : confidence),
        method: derived ? 'derived-in-source' : 'table',
        precision,
        notes: derived ? [`Sum of ${hits.length} line items disclosed in the statement`] : undefined,
      });
      n++;
    }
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
  { key: 'kpi.patMargin', spec: { any: ['pat margin', 'profit after tax margin'] }, pct: true },
  { key: 'kpi.roce', spec: { any: ['roce', 'return on capital employed'] }, pct: true },
  { key: 'kpi.roe', spec: { any: ['roe', 'return on equity'] }, pct: true },
  { key: 'kpi.fixedAssetTurnover', spec: { any: ['net tangible fixed asset turnover'], minScore: 0.75 } },
  { key: 'kpi.workingCapitalDays', spec: { any: ['working capital days'] } },
  { key: 'kpi.exportShare', spec: { any: ['export share in revenue', 'export share'] }, pct: true },
  { key: 'kpi.orderBook', spec: { any: ['confirmed order book', 'order book'], not: ['split'] } },
];

/** Strip unit words that sit in the label zone of KPI tables ("₹ million", "%", "Times"). */
function kpiLabel(label: string): { label: string; scale: MoneyScale | null } {
  let scale: MoneyScale | null = null;
  if (/₹\s*(in\s+)?million|rs\.?\s*million|in million/i.test(label)) scale = 'MILLION';
  else if (/₹\s*(in\s+)?crore|in crore/i.test(label)) scale = 'CRORE';
  else if (/₹\s*(in\s+)?lakh|in lakh/i.test(label)) scale = 'LAKH';
  const clean = label
    .replace(/^\d{1,2}\s+/, '')
    .replace(/\(\d{1,2}\)/g, ' ')
    .replace(/₹\s*(in\s+)?(million|crore|lakhs?)/gi, ' ')
    .replace(/\bno\.? of days\b/gi, ' ')
    .replace(/\brefer note \d+#?/gi, ' ')
    .replace(/\btimes\s*$/i, ' ')
    .replace(/(^|\s)%(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { label: clean, scale };
}

export function extractKpiTable(ctx: ExtractContext, pages: ParsedPage[]): number {
  let n = 0;
  for (const page of pages) {
    if (!/key performance indicators|\bKPIs?\b/i.test(page.text)) continue;
    const tables = readTables(page);
    for (const t of tables) {
      const periods = t.columns.filter((c) => c.period);
      if (periods.length < 2) continue;
      // KPI tables list our company only (peer comparison tables have company columns, no periods)
      for (const rule of KPI_RULES) {
        const match = t.rows
          .map((r) => ({ r, k: kpiLabel(r.label) }))
          .map((x) => ({ ...x, s: matchLabel(x.k.label, rule.spec) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)[0];
        if (!match) continue;
        const scale = match.k.scale;
        t.columns.forEach((col, ci) => {
          if (!col.period) return;
          const cell = match.r.values[ci];
          if (!cell || cell.parsed.value === null) return;
          const v = cell.parsed.value;
          const isMoney = !rule.pct && rule.key !== 'kpi.workingCapitalDays' && rule.key !== 'kpi.fixedAssetTurnover';
          if (isMoney && !scale) return;
          const value = isMoney && scale ? shiftDecimal(v, SCALE_EXP[scale]) : v;
          const precision = isMoney && scale ? shiftDecimal(Math.pow(10, -cell.parsed.decimals), SCALE_EXP[scale]) : Math.pow(10, -cell.parsed.decimals);
          add(ctx, rule.key, value, {
            period: col.period.key,
            raw: cell.text,
            page,
            excerpt: `${match.k.label} — ${col.period.kind === 'FY' ? 'FY ended' : `${col.period.months}M ended`} ${col.period.endDate}: ${cell.text}${match.k.scale ? ` (₹ ${match.k.scale.toLowerCase()})` : ''}`,
            bbox: [match.r.x0, match.r.y - 2, match.r.x1, match.r.yTop],
            locator: 'Basis for Offer Price: Key Performance Indicators',
            confidence: confidenceForPage(page, 0.95),
            method: 'table',
            precision,
            notes: /\*/.test(cell.text) ? ['Not annualised (stub period)'] : undefined,
          });
          n++;
        });
      }
      if (n) return n; // first KPI table only (later tables compare peers)
    }
  }
  return n;
}

export function numberCells(text: string): number[] {
  return (text.match(/\(?-?\d[\d,]*\.?\d*\)?%?/g) ?? []).map((t) => parseNumber(t).value).filter((v): v is number => v !== null);
}
