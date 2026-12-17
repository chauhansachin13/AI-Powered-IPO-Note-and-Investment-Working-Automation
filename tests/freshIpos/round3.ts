// npx tsx tests/freshIpos/round3.ts [sme] [--detail]     (needs the parsed prospectuses in .cache/r3parsed, r4parsed)
// Six Mainboard prospectuses of December 2026 from SEBI's site, to test the row finder
// (src/engine/extract/rowFinder.ts). APPL and VERITAS are two a teammate had also tried; the other four
// were drawn at random (seed 20261217) from twelve on SEBI's list. The engine was frozen first (4875a33).
// This key was written by hand from the PDFs with another tool, the statements checked on the page images,
// and committed before the engine read any of them. The holding of the promoters is left out (the documents
// give it for the promoters alone, the engine with their group). SME issues are not on SEBI's list.
// The case is dated after the documents: one published after the appraisal date is set aside by rule.
// First run, on the frozen engine: right 208/224 (92.9%), asks 1, wrong 0, blank 15. The engine before the
// row finder (6b2ae5a): the same 208, so the finder added nothing here. The engine of f29a4d1 (main before
// that work): 196/224 (87.5%), wrong 1. (Two entries of the key were put right after that run, against the
// page images: VERITAS revenue, where pdftotext had set the interest income beside the heading, and one
// hundredth in APPL's assets of 2024. On the key as first written the scores were 205, 205 and 193.)
//   right; asks (the document prints two figures and the right one is offered); wrong; blank
import fs from 'node:fs';
import { runCase } from '../../src/engine/pipeline';
import { extractDocument } from '../../src/engine/extract';
import { DEFAULT_PARAMS } from '../../src/engine/params';

type Row = (number | null)[];
interface Key { u: number; fy: (number | string)[]; one: Record<string, unknown>; money: Record<string, Row>; ratio: Record<string, Row> }
const MN = 1e6;
const LAKH = 1e5;
const BOTH = ['BSE', 'NSE'];
const MIX = 'Fresh issue and offer for sale';
const MUFG = 'MUFG Intime India Private Limited';
const FY = [2026, 2025, 2024];
const KEYS: Record<string, Key> = {
  APPL: { u: LAKH, fy: FY, one: { 'issuer.cin': 'U28129GJ2021PLC126531', 'issue.rhpDate': '2026-12-09', 'issue.openDate': '2026-12-17', 'issue.closeDate': '2026-12-21', 'issue.anchorBidDate': '2026-12-16', 'issue.board': 'Mainboard', 'issue.exchanges': BOTH, 'issue.registrar': 'Bigshare Services Private Limited', 'issue.brlms': ['Cumulative Capital Private Limited', 'Shannon Advisors Private Limited'], 'issue.faceValue': 10, 'issue.type': MIX, 'issue.freshIssueShares': 1230000, 'issue.ofsShares': 2515000, 'issue.totalOfferShares': 3745000, 'cap.preIssueShares': 13728570, 'val.peerPeHigh': 48.64, 'val.peerPeLow': 40.94 }, money: { 'fin.revenue': [11756.38, 32581.96, 24394.14], 'fin.pbt': [2044.23, 6535.93, 3284.55], 'fin.pat': [1573.92, 5191.53, 2619.48], 'fin.totalAssets': [13485.04, 13502.22, 9659.39], 'fin.cfo': [1431.96, 6159.84, 2673.03] }, ratio: { 'fin.epsBasic': [11.74, 41.53, 20.96], 'val.ronw': [16.84, 211.6, -95.66] } },
  VERITAS: { u: MN, fy: FY, one: { 'issuer.cin': 'U65923TN2015PLC100328', 'issue.rhpDate': '2026-12-03', 'issue.openDate': '2026-12-09', 'issue.closeDate': '2026-12-11', 'issue.anchorBidDate': '2026-12-08', 'issue.board': 'Mainboard', 'issue.exchanges': BOTH, 'issue.registrar': 'KFin Technologies Limited', 'issue.brlms': ['ICICI Securities Limited', 'IIFL Capital Services Limited', 'JM Financial Limited', 'SBI Capital Markets Limited'], 'issue.faceValue': 10, 'issue.type': MIX, 'issue.ofsShares': 8078966, 'val.navPerShare@FY2026': 238.24, 'val.peerPeHigh': 23.15, 'val.peerPeLow': 9.78, 'val.peerPeAvg': 15.54 }, money: { 'fin.revenue': [18442.11, 15506.79, 11112.03], 'fin.pbt': [4360.83, 3883.24, 3229.64], 'fin.pat': [3303.95, 2951.12, 2450.52], 'fin.totalAssets': [106336.5, 85156.27, 64215.93], 'fin.cfo': [-14397.15, -13323.91, -19388.37] }, ratio: { 'fin.epsBasic': [25.17, 22.44, 19.04], 'val.ronw': [11.25, 11.52, 12.27] } },
  CARLSBERG: { u: MN, fy: FY, one: { 'issuer.cin': 'U15111DL2006PLC148579', 'issue.rhpDate': '2026-12-12', 'issue.openDate': '2026-12-17', 'issue.closeDate': '2026-12-21', 'issue.anchorBidDate': '2026-12-16', 'issue.board': 'Mainboard', 'issue.exchanges': BOTH, 'issue.registrar': MUFG, 'issue.brlms': ['Kotak Mahindra Capital Company Limited', 'Citigroup Global Markets India Private Limited', 'J.P. Morgan India Private Limited'], 'issue.faceValue': 1, 'issue.type': 'Offer for sale', 'issue.ofsShares': 86418887, 'cap.preIssueShares': 576125910, 'val.navPerShare@FY2026': 37.31, 'val.peerPeHigh': 103.72, 'val.peerPeLow': 59.83, 'val.peerPeAvg': 87.13 }, money: { 'fin.revenue': [87087.9, 89064.95, 79424.91], 'fin.pbt': [7174.18, 5933.69, 4132.43], 'fin.pat': [5345.07, 4379.43, 3210.25], 'fin.totalAssets': [33505.52, 32324.91, 26420.12], 'fin.cfo': [3011.53, 4820.55, 1670.53] }, ratio: { 'fin.epsBasic': [9.28, 7.6, 5.57], 'val.ronw': [24.87, 19.37, 17.61] } },
  SUPREET: { u: MN, fy: FY, one: { 'issuer.cin': 'U24231GJ1992PLC017944', 'issue.rhpDate': '2026-12-15', 'issue.openDate': '2026-12-22', 'issue.closeDate': '2026-12-24', 'issue.anchorBidDate': '2026-12-21', 'issue.board': 'Mainboard', 'issue.exchanges': BOTH, 'issue.registrar': MUFG, 'issue.brlms': ['IIFL Capital Services Limited'], 'issue.faceValue': 2, 'issue.type': 'Fresh issue', 'cap.preIssueShares': 70490830, 'val.navPerShare@FY2026': 46.31, 'val.peerPeHigh': 269.2, 'val.peerPeLow': 15.22, 'val.peerPeAvg': 66.31 }, money: { 'fin.revenue': [4072.9, 3625.47, 2397.56], 'fin.pbt': [797.18, 688.3, 348.24], 'fin.pat': [582.22, 519.18, 255.94], 'fin.totalAssets': [5733.4, 5191.48, 3387.58], 'fin.cfo': [541.02, 412.06, 86.4] }, ratio: { 'fin.epsBasic': [9.17, 8.17, 4.03], 'val.ronw': [21.91, 24.51, 14.68] } },
  MEHTA: { u: MN, fy: FY, one: { 'issuer.cin': 'U72200GJ2000PLC038163', 'issue.rhpDate': '2026-12-01', 'issue.openDate': '2026-12-08', 'issue.closeDate': '2026-12-10', 'issue.anchorBidDate': '2026-12-07', 'issue.board': 'Mainboard', 'issue.exchanges': BOTH, 'issue.registrar': 'KFin Technologies Limited', 'issue.brlms': ['Beeline Capital Advisors Private Limited'], 'issue.faceValue': 10, 'issue.type': 'Fresh issue', 'issue.freshIssueShares': 6396000, 'cap.preIssueShares': 17655657, 'val.navPerShare@FY2026': 39.07, 'val.peerPeHigh': 70.36, 'val.peerPeLow': 61.9, 'val.peerPeAvg': 66.13 }, money: { 'fin.revenue': [3291.45, 2561.18, 1950.3], 'fin.pbt': [159.44, 232, 96.68], 'fin.pat': [119.78, 185.29, 66.14], 'fin.totalAssets': [1999, 1419.54, 1118.83], 'fin.cfo': [28.07, -13.39, 103.62] }, ratio: { 'fin.epsBasic': [6.91, 11.03, 3.94], 'val.ronw': [17.36, 44.81, 29.01] } },
  ORAVEL: { u: MN, fy: FY, one: { 'issuer.cin': 'U63090GJ2012PLC107088', 'issue.rhpDate': '2026-12-05', 'issue.openDate': '2026-12-11', 'issue.closeDate': '2026-12-15', 'issue.anchorBidDate': '2026-12-10', 'issue.board': 'Mainboard', 'issue.exchanges': BOTH, 'issue.registrar': MUFG, 'issue.brlms': ['Axis Capital Limited', 'Citigroup Global Markets India Private Limited', 'Goldman Sachs (India) Securities Private Limited', 'ICICI Securities Limited', 'InCred Capital Financial Services Limited', 'Intensive Fiscal Services Private Limited', 'JM Financial Limited', 'SBI Capital Markets Limited'], 'issue.faceValue': 1, 'issue.type': 'Fresh issue', 'val.navPerShare@FY2026': 4.51, 'val.peerPeHigh': 65.97, 'val.peerPeLow': 43.22, 'val.peerPeAvg': 55.44 }, money: { 'fin.revenue': [93579.84, 62528.31, 53887.89], 'fin.pbt': [3989.33, -4893.16, 2358.2], 'fin.pat': [9941.84, 2448.22, 2295.79], 'fin.totalAssets': [200199, 166953.23, 64434.73], 'fin.cfo': [25112.12, 3212.52, 5982.25] }, ratio: { 'fin.epsBasic': [0.68, 0.18, 0.17], 'val.ronw': [15.17, 5.18, 11.82] } },
};

// Three SME prospectuses of 2026 from BSE's SME site, drawn at random (seed 20261218) from seven found there.
// The engine was frozen at 636ba9f and this key committed before it read them. Left out: MOTHERAGRI's earnings
// per share of two years, printed both before and after a bonus, and its shares before the issue.
// First run on the frozen engine: right 99/112 (88.4%), asks 2, wrong 1, blank 10. 6b2ae5a, before the row
// finder and the wordings of the first six: 92/112 (82.1%), wrong 1. f29a4d1 (main): 69/112 (61.6%), wrong 1.
// A later run follows general fixes for what these three showed, so it is not a score on unseen documents.
const SME: Record<string, Key> = {
  LAPL: { u: LAKH, fy: FY, one: { 'issuer.cin': 'U34300MH2004PLC149728', 'issue.rhpDate': '2026-07-29', 'issue.openDate': '2026-08-06', 'issue.closeDate': '2026-08-10', 'issue.anchorBidDate': '2026-08-05', 'issue.board': 'SME', 'issue.exchanges': ['BSE'], 'issue.registrar': 'Maashitla Securities Private Limited', 'issue.brlms': ['GYR Capital Advisors Private Limited'], 'issue.faceValue': 10, 'issue.type': 'Fresh issue', 'issue.freshIssueShares': 3446400, 'cap.preIssueShares': 9089818, 'cap.postIssueShares': 12536218, 'val.navPerShare@FY2026': 28.7, 'val.peerPeHigh': 45.35, 'val.peerPeLow': 23.77, 'val.peerPeAvg': 34.56 }, money: { 'fin.revenue': [9325.17, 6597.53, 6073.48], 'fin.pbt': [1167.95, 687.01, 312.21], 'fin.pat': [862.69, 503.45, 217.37], 'fin.totalAssets': [6267.75, 4434.19, 3279.26], 'fin.cfo': [195.4, 264.11, 349.51] }, ratio: { 'fin.epsBasic': [9.8, 5.72, 2.47], 'val.ronw': [34.16, 30.28, 18.75] } },
  BLACKOPAL: { u: LAKH, fy: FY, one: { 'issuer.cin': 'U68100DL2020PLC369011', 'issue.rhpDate': '2026-09-22', 'issue.openDate': '2026-09-29', 'issue.closeDate': '2026-10-01', 'issue.anchorBidDate': '2026-09-28', 'issue.board': 'SME', 'issue.exchanges': ['BSE'], 'issue.registrar': 'Skyline Financial Services Private Limited', 'issue.brlms': ['Khambatta Securities Limited'], 'issue.faceValue': 10, 'issue.type': MIX, 'issue.freshIssueShares': 2238000, 'issue.ofsShares': 558000, 'issue.totalOfferShares': 2796000, 'cap.preIssueShares': 8339190, 'cap.postIssueShares': 10577190, 'val.navPerShare@FY2026': 39.17 }, money: { 'fin.revenue': [4196.56, 3286.08, 1975.24], 'fin.pbt': [1649.37, 1537.06, 580.63], 'fin.pat': [1220.41, 1147.68, 432.27], 'fin.totalAssets': [5962.27, 2243.89, 1313.53], 'fin.cfo': [1580.74, -65.47, 560.29] }, ratio: { 'fin.epsBasic': [14.65, 13.76, 5.18], 'val.ronw': [37.4, 56.24, 48.41] } },
  MOTHERAGRI: { u: LAKH, fy: FY, one: { 'issuer.cin': 'U46209GJ2023PLC144912', 'issue.rhpDate': '2026-12-01', 'issue.openDate': '2026-12-08', 'issue.closeDate': '2026-12-10', 'issue.anchorBidDate': '2026-12-07', 'issue.board': 'SME', 'issue.exchanges': ['BSE'], 'issue.registrar': 'Purva Sharegistry (India) Private Limited', 'issue.brlms': ['Finshore Management Services Limited'], 'issue.faceValue': 10, 'issue.type': 'Fresh issue', 'issue.freshIssueShares': 6327000, 'val.navPerShare@FY2026': 15.99, 'val.peerPeHigh': 34.93, 'val.peerPeLow': 12.79, 'val.peerPeAvg': 23.86 }, money: { 'fin.revenue': [15422.64, 12767.6, 8779.81], 'fin.pbt': [960.93, 784.34, 607.69], 'fin.pat': [711.14, 586.61, 450.65], 'fin.totalAssets': [4213.89, 3037.47, 2431.77], 'fin.cfo': [-228.76, -303.01, 338.86] }, ratio: { 'fin.epsBasic': [4.83, null, null], 'val.ronw': [30.19, 35.7, 43.24] } },
};

const tb: any = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8'));
const simple = (s: unknown) => String(s).toLowerCase().replace(/\b(?:private|pvt|limited|ltd)\b\.?/g, '').replace(/\badvisors\b/g, 'advisory').replace(/[^a-z0-9]/g, '');
const same = (w: unknown, v: unknown): boolean =>
  typeof w === 'number' ? typeof v === 'number' && Math.abs(v - w) <= Math.max(Math.abs(w) * 1e-7, 1e-6) : Array.isArray(w) ? Array.isArray(v) && w.map(simple).sort().join() === v.map(simple).sort().join() : simple(v) === simple(w);
const sme = process.argv[2] === 'sme';
const set = sme ? SME : KEYS;
const at = (y: number | string) => (typeof y === 'number' ? `FY${y}` : y);
const t = { right: 0, asks: 0, wrong: 0, blank: 0, n: 0 };
for (const [name, k] of Object.entries(set)) {
  const doc: any = { ...tb.docs.find((d: any) => d.docType === 'RHP'), docId: `rhp-${name}`, key: 'S1', fileName: `${name}_RHP.pdf`, versionDate: null, versionLabel: null, publishedAt: null };
  const ctx = extractDocument(doc, JSON.parse(fs.readFileSync(`.cache/${sme ? 'r4parsed' : 'r3parsed'}/${name}.json`, 'utf8')));
  const board = k.one['issue.board'] === 'SME' ? 'SME' : 'MAINBOARD';
  const r = runCase({ caseId: name, title: name, createdAt: tb.createdAt, createdBy: tb.createdBy, docs: [doc], candidates: ctx.out, docNotes: {}, fieldNotes: { [doc.docId]: ctx.fieldNotes ?? [] }, baseParams: { ...DEFAULT_PARAMS, ...tb.baseParams, board, appraisalDate: '2026-12-31' }, events: [] });
  const want: [string, unknown][] = Object.entries(k.one);
  for (const [f, row] of Object.entries(k.money)) row.forEach((v, i) => v !== null && want.push([`${f}@${at(k.fy[i])}`, v * k.u]));
  for (const [f, row] of Object.entries(k.ratio)) row.forEach((v, i) => v !== null && want.push([`${f}@${at(k.fy[i])}`, v]));
  const c = { right: 0, asks: 0, wrong: 0, blank: 0 };
  const bad: string[] = [];
  for (const [id, w] of want) {
    const f = r.fields[id];
    const v = f?.status === 'conflict' ? (f.conflict!.values.some((x) => same(w, x.value)) ? 'asks' : 'wrong') : !f || f.value === null || f.status === 'missing' ? 'blank' : same(w, f.value) ? 'right' : 'wrong';
    c[v]++;
    t[v]++;
    t.n++;
    if (v !== 'right') bad.push(`    ${v.padEnd(6)}${id.padEnd(28)}want ${JSON.stringify(w)} got ${f?.status === 'conflict' ? f.conflict!.values.map((x) => JSON.stringify(x.value)).join(' / ') : JSON.stringify(f?.value ?? null)} (${f?.status ?? 'no field'}${f?.primary?.citation.page ? `, p${f.primary.citation.page}` : ''})`.slice(0, 400));
  }
  console.log(`${name.padEnd(11)}${board === 'SME' ? 'SME  ' : 'main '} right ${c.right}/${want.length}  asks ${c.asks}  wrong ${c.wrong}  blank ${c.blank}`);
  if (process.argv.includes('--detail')) bad.forEach((b) => console.log(b));
}
console.log(`TOTAL right ${t.right}/${t.n} (${((100 * t.right) / t.n).toFixed(1)}%)  asks ${t.asks}  wrong ${t.wrong}  blank ${t.blank}`);
