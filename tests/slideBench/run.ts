// npx tsx tests/slideBench/run.ts dev|locked [--detail]
// Exposure figures from PowerPoint decks (made up, see make_decks.py). "none" are the values a deck
// does not give: a blank cell, a figure without a unit, parts without a total. Filling one in is
// counted as invented, apart from the misses. D1 to D6 are for practice; L1 to L5 are locked.
import fs from 'node:fs';
import { registerDocument } from '../../src/engine/ingest/registry';
import { parseDocument } from '../../src/engine/ingest/parse';
import { extractDocument } from '../../src/engine/extract';

const CR = 1e7;
const A = ['exp.asOf', 'exp.netWorth', 'exp.directCme', 'exp.aggregateCme', 'exp.ipoYtd', 'exp.ipoOutstanding'];
/** every key of A not named is expected to be absent */
const WANT: Record<string, Record<string, unknown>> = {
  D1: { 'exp.asOf': '2026-08-31', 'exp.netWorth': 9450.5 * CR, 'exp.directCme': 812.25 * CR, 'exp.aggregateCme': 1604 * CR, 'exp.ipoYtd': 96.4 * CR, 'exp.ipoOutstanding': 71.15 * CR },
  D2: { 'exp.asOf': '2026-08-31', 'exp.netWorth': 7300 * CR, 'exp.directCme': 410 * CR, 'exp.aggregateCme': 1065 * CR },
  D3: { 'exp.asOf': '2026-08-31', 'exp.netWorth': 7300 * CR },
  D4: { 'exp.asOf': '2026-09-15', 'exp.industryBook': [['Textiles', 22.5 * CR], ['Logistics', 14 * CR]], 'exp.groupBook': [['Group K', 11 * CR]] },
  D5: { 'exp.asOf': '2026-09-30', 'exp.directCme': 905 * CR, 'exp.aggregateCme': 1310 * CR },
  D6: { 'exp.asOf': '2026-08-31' },
  L1: { 'exp.asOf': '2026-06-30', 'exp.netWorth': 11020.75 * CR, 'exp.directCme': 1145.1 * CR, 'exp.aggregateCme': 2260 * CR, 'exp.ipoOutstanding': 133.8 * CR },
  L2: { 'exp.asOf': '2026-06-30', 'exp.netWorth': 5612.4 * CR, 'exp.directCme': 288 * CR, 'exp.aggregateCme': 638.5 * CR },
  L3: { 'exp.asOf': '2026-06-30' },
  L4: { 'exp.asOf': '2026-06-30', 'exp.netWorth': 5612.4 * CR, 'exp.ipoYtd': 80.5 * CR, 'exp.issuerBook': [['Example Foods Limited', 12 * CR]] },
  L5: { 'exp.asOf': '2026-06-30', 'exp.directCme': 0, 'exp.aggregateCme': 640.5 * CR },
};
export async function readDeck(name: string) {
  const bytes = new Uint8Array(fs.readFileSync(`tests/slideBench/decks/${name}.pptx`));
  const doc = await registerDocument({ fileName: `CME_exposure_${name}.pptx`, bytes, ingestedBy: 'bench' });
  return { doc, ctx: extractDocument(doc, await parseDocument(doc, bytes)) };
}
const same = (a: unknown, b: unknown) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1 : a === b);
export async function scoreDecks(prefix: string, detail = false) {
  const t = { right: 0, n: 0, wrong: 0, invented: 0, missed: 0 };
  for (const [name, want] of Object.entries(WANT).filter(([k]) => k.startsWith(prefix))) {
    const { doc, ctx } = await readDeck(name);
    const bad: string[] = [];
    for (const key of [...new Set([...A, ...Object.keys(want)])]) {
      t.n++;
      const got = ctx.out.filter((c) => c.fieldKey === key).map((c) => c.value as any);
      const w = want[key];
      if (w === undefined) { if (got.length) { t.invented++; bad.push(`${key} invented ${got}`); } else t.right++; continue; }
      const ok = got.length === 1 && (Array.isArray(w) ? w.length === got[0].rows.length && w.every((r: any, i) => same(r[0], got[0].rows[i][0]) && same(r[1], got[0].rows[i][1])) : same(got[0], w));
      if (ok) t.right++;
      else { if (got.length) t.wrong++; else t.missed++; bad.push(`${key} want ${JSON.stringify(w)} got ${JSON.stringify(got)}`); }
    }
    console.log(`${name} (${doc.docType}) ${bad.length ? '' : 'all right'}`);
    if (detail) for (const b of bad) console.log('    ' + b);
  }
  console.log(`TOTAL right ${t.right}/${t.n}  wrong ${t.wrong}  invented ${t.invented}  missed ${t.missed}`);
  return t;
}
if (process.argv[1]?.replaceAll('\\', '/').endsWith('slideBench/run.ts')) void scoreDecks(process.argv[2] === 'locked' ? 'L' : 'D', process.argv.includes('--detail'));
