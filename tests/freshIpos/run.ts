// npx tsx tests/freshIpos/run.ts practice|unseen [--detail]     (needs the parsed prospectuses in .cache/rhpparsed)
// The facts of real prospectuses the engine was not built on, offer document alone. The key was read
// by hand from the PDFs with another PDF tool (pdftotext). PRACTICE was used to find gaps; UNSEEN was
// opened only after the engine was frozen in a commit, and the engine is not changed for its misses.
// Amounts are in millions of rupees, latest year first.
//   right; asks (the sources in the document disagree and the right value is one of those offered);
//   wrong; blank (reported to the user as not read)
import fs from 'node:fs';
import { runCase } from '../../src/engine/pipeline';
import { extractDocument } from '../../src/engine/extract';
import { DEFAULT_PARAMS } from '../../src/engine/params';

type Row = [number, number, number];
interface Key { open: string; close: string; registrar: string; fy: Row; money: Record<string, Row>; eps?: Row }
const KFIN = 'KFin Technologies Limited';
const MUFG = 'MUFG Intime India Private Limited';
const PRACTICE: Record<string, Key> = {
  ANTHEM: { open: '2025-07-14', close: '2025-07-16', registrar: KFIN, fy: [2025, 2024, 2023], money: { 'fin.revenue': [18445.53, 14193.7, 10569.24], 'fin.pbt': [6568.68, 4773.18, 4972.98], 'fin.pat': [4512.59, 3673.1, 3851.85], 'fin.cfo': [4183.36, 1401.51, 3059.85], 'fin.totalAssets': [28075.83, 23981.14, 20144.58] }, eps: [8.07, 6.48, 6.75] },
  GROWW: { open: '2025-11-04', close: '2025-11-07', registrar: MUFG, fy: [2025, 2024, 2023], money: { 'fin.revenue': [39017.23, 26092.81, 11415.26] }, eps: [3.34, -1.5, 0.86] },
  HDBFS: { open: '2025-06-25', close: '2025-06-27', registrar: MUFG, fy: [2025, 2024, 2023], money: { 'fin.revenue': [163002.8, 141711.2, 124028.8], 'fin.pbt': [29278, 33046.7, 26274], 'fin.totalAssets': [1086632.9, 925565.1, 700503.9] }, eps: [27.4, 31.08, 24.78] },
  LENSKART: { open: '2025-10-31', close: '2025-11-04', registrar: MUFG, fy: [2025, 2024, 2023], money: { 'fin.revenue': [66525.17, 54277.03, 37880.28], 'fin.pbt': [3853.56, 590.31, -1011.76], 'fin.pat': [2973.4, -101.54, -637.57], 'fin.totalAssets': [104710.19, 95310.21, 95282.8] }, eps: [1.77, -0.11, -0.43] },
  LGEINDIA: { open: '2025-10-07', close: '2025-10-09', registrar: KFIN, fy: [2025, 2024, 2023], money: { 'fin.pbt': [29631.11, 20371.17, 18203.29], 'fin.pat': [22033.48, 15110.68, 13449.3] }, eps: [32.46, 22.26, 19.81] },
  MEESHO: { open: '2025-12-03', close: '2025-12-05', registrar: KFIN, fy: [2025, 2024, 2023], money: { 'fin.revenue': [93899.03, 76151.48, 57345.19], 'fin.pbt': [-14548.63, -3276.41, -16719.02], 'fin.pat': [-39417.05, -3276.41, -16719.02] } },
};
const UNSEEN: Record<string, Key> = {
  NSDL: { open: '2025-07-30', close: '2025-08-01', registrar: MUFG, fy: [2025, 2024, 2023], money: { 'fin.revenue': [14201.46, 12682.44, 10219.88], 'fin.pat': [3431.24, 2754.45, 2348.1], 'fin.cfo': [5578.46, 1128.82, 5079.39], 'fin.totalAssets': [29848.37, 22577.35, 20934.75] }, eps: [17.16, 13.77, 11.74] },
  PWL: { open: '2023-09-29', close: '2023-10-04', registrar: KFIN, fy: [2023, 2022, 2021], money: { 'fin.revenue': [1824.92, 1767.74, 1453.78], 'fin.pbt': [103.33, 86.35, 60.95], 'fin.pat': [75.1, 59.54, 42.44], 'fin.cfo': [85.99, 110.37, -24.38], 'fin.totalAssets': [1121.02, 1041.65, 992.8] }, eps: [2.46, 1.95, 1.39] },
  PINELABS: { open: '2025-11-07', close: '2025-11-11', registrar: KFIN, fy: [2025, 2024, 2023], money: { 'fin.revenue': [22742.74, 17695.46, 15976.58], 'fin.pbt': [-1363.9, -3975.66, -2894.6], 'fin.pat': [-1454.87, -3419.03, -2651.45], 'fin.cfo': [497.18, -2290.05, -1523.6], 'fin.totalAssets': [107157.37, 96485.64, 93632.06] } },
  TATACAP: { open: '2025-10-06', close: '2025-10-08', registrar: MUFG, fy: [2025, 2024, 2023], money: { 'fin.revenue': [283127.4, 181748.2, 136288.5], 'fin.pbt': [49185.6, 43920.3, 39365.6], 'fin.pat': [36550.2, 33269.6, 29457.7] }, eps: [9.3, 8.6, 8.4] },
  URBANCO: { open: '2025-09-10', close: '2025-09-12', registrar: MUFG, fy: [2025, 2024, 2023], money: { 'fin.revenue': [11444.65, 8280.18, 6365.97], 'fin.pbt': [285.53, -927.27, -3124.42], 'fin.pat': [2397.65, -927.72, -3124.84], 'fin.cfo': [545.58, -855.75, -2377.98], 'fin.totalAssets': [22006.37, 16386.46, 16312.2] }, eps: [1.66, -0.66, -2.25] },
};
const set = process.argv[2] === 'unseen' ? UNSEEN : PRACTICE;
const tb: any = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8'));
const t = { right: 0, asks: 0, wrong: 0, blank: 0, n: 0 };
const simple = (s: unknown) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
for (const [name, k] of Object.entries(set)) {
  const P = JSON.parse(fs.readFileSync(`.cache/rhpparsed/${name}.json`, 'utf8'));
  const doc: any = { ...tb.docs.find((d: any) => d.docType === 'RHP'), docId: `rhp-${name}`, key: 'S1', fileName: `${name}_RHP.pdf`, versionDate: null, versionLabel: null, publishedAt: null };
  const ctx = extractDocument(doc, P);
  const r = runCase({ caseId: name, title: name, createdAt: tb.createdAt, createdBy: tb.createdBy, docs: [doc], candidates: ctx.out, docNotes: {}, fieldNotes: { [doc.docId]: ctx.fieldNotes ?? [] }, baseParams: { ...DEFAULT_PARAMS, ...tb.baseParams, board: 'MAINBOARD' }, events: [] });
  const want: [string, unknown][] = [['issue.openDate', k.open], ['issue.closeDate', k.close], ['issue.board', 'Mainboard'], ['issue.registrar', k.registrar]];
  for (const [f, row] of Object.entries(k.money)) row.forEach((v, i) => want.push([`${f}@FY${k.fy[i]}`, v * 1e6]));
  k.eps?.forEach((v, i) => want.push([`fin.epsBasic@FY${k.fy[i]}`, v]));
  const c = { right: 0, asks: 0, wrong: 0, blank: 0 };
  const bad: string[] = [];
  for (const [id, w] of want) {
    const f = r.fields[id];
    const same = (v: unknown) => (typeof w === 'number' ? typeof v === 'number' && Math.abs(v - w) <= Math.max(Math.abs(w) * 1e-7, 1e-6) : simple(v) === simple(w));
    const v = f?.status === 'conflict' ? (f.conflict!.values.some((x) => same(x.value)) ? 'asks' : 'wrong') : !f || f.value === null || f.status === 'missing' ? 'blank' : same(f.value) ? 'right' : 'wrong';
    c[v]++;
    t[v]++;
    t.n++;
    if (v !== 'right') bad.push(`    ${v.padEnd(6)}${id.padEnd(26)}want ${w} got ${f?.status === 'conflict' ? f.conflict!.values.map((x) => x.value).join(' / ') : f?.value ?? '-'}`);
  }
  console.log(`${name.padEnd(10)} right ${c.right}/${want.length}  asks ${c.asks}  wrong ${c.wrong}  blank ${c.blank}`);
  if (process.argv.includes('--detail')) bad.forEach((b) => console.log(b));
}
console.log(`TOTAL right ${t.right}/${t.n} (${((100 * t.right) / t.n).toFixed(1)}%)  asks ${t.asks}  wrong ${t.wrong}  blank ${t.blank}`);
