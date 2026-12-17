// npx tsx tests/redFlagBench/real.ts      (needs the parsed prospectuses in .cache/rhpparsed and .cache/r2parsed)
// The two litigation checks of the Red Flag Detector on real offer documents, against the tables read by
// eye on their pages: [criminal proceedings against all parties, disciplinary actions against promoters],
// null where the document prints no such column. These documents were used while the checks were written,
// so this is a check that nothing slips, not a score on unseen documents.
import fs from 'node:fs';
import { extractDocument } from '../../src/engine/extract';
import { DEFAULT_PARAMS } from '../../src/engine/params';
import { runCase } from '../../src/engine/pipeline';

const KEY: Record<string, [number, number | null]> = {
  'r2parsed/SWIGGY': [7, null], 'r2parsed/VMM': [16, 0], 'r2parsed/WAAREEENER': [3, 0], 'r2parsed/HEXT': [1, 0], 'r2parsed/FLYSBS': [0, 0], 'r2parsed/CANHLIFE': [9, 2], 'r2parsed/ICICIAMC': [476, 12],
  'r2parsed/VMSTMT': [3, 1], 'r2parsed/TAURIAN': [4, 0], 'r2parsed/HYUNDAI': [4, 0], 'r2parsed/ACMESOLAR': [4, 0], 'r2parsed/LEMONTREE': [3, null], 'rhpparsed/tonbo': [1, 0], 'rhpparsed/atomberg': [0, 0],
  'rhpparsed/mahacoal': [51, 1], 'rhpparsed/swara': [7, 0], 'rhpparsed/maxwell': [7, 0], 'rhpparsed/lalbaba': [6, 0], 'rhpparsed/ajpack': [2, 0], 'rhpparsed/TATACAP': [316, 0], 'rhpparsed/URBANCO': [1, 0],
};
const tb = JSON.parse(fs.readFileSync('public/cases/tonbo/case.json', 'utf8'));
const t = { right: 0, open: 0, wrong: 0 };
for (const [file, want] of Object.entries(KEY)) {
  const doc = { ...tb.docs.find((d: { docType: string }) => d.docType === 'RHP'), docId: 'rhp', fileName: `${file}.pdf` };
  const ctx = extractDocument(doc, JSON.parse(fs.readFileSync(`.cache/${file}.json`, 'utf8')));
  const r = runCase({ caseId: file, title: file, createdAt: tb.createdAt, createdBy: tb.createdBy, docs: [doc], candidates: ctx.out, docNotes: {}, fieldNotes: {}, baseParams: { ...DEFAULT_PARAMS, ...tb.baseParams }, events: [] });
  ['RF1', 'RF2'].forEach((id, i) => {
    const c = r.redFlags.find((x) => x.id === id)!;
    const got = c.status === 'open' ? null : c.status === 'clear' ? 0 : Number(/^\d+/.exec(c.finding)?.[0]);
    const v = got === want[i] ? 'right' : got === null ? 'open' : 'wrong';
    t[v as keyof typeof t]++;
    if (v !== 'right') console.log(`${file} ${c.title}: want ${want[i]}, ${v === 'open' ? 'left as not checked' : `got ${got}`}`);
  });
}
console.log(`TOTAL right ${t.right}/${t.right + t.open + t.wrong}  not checked ${t.open}  wrong ${t.wrong}`);
