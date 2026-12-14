// The engine must not know any case. No file of the engine, or of the cloud OCR function, may hold
// the name of an issuer, lead manager, registrar or market maker from an answer key, a case's short
// name, a company identity number, or a figure from an answer key (in rupees, lakh, million or
// crore). A rule written for one document would pass its own case and tell nothing about the next
// one; this test fails the build if one slips in, even inside a comment.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GOLD = path.join(ROOT, 'data/gold');
const SCANNED = ['src/engine', 'api/src'];

interface GoldFile {
  fields: { id: string; value: unknown }[];
  priceDependent?: { id: string; atCap?: number; atFloor?: number }[];
}

function sourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(?:tsx?|m?js|json)$/.test(e.name) && !/package(?:-lock)?\.json$/.test(e.name) ? [p] : [];
  });
}

const sources = SCANNED.flatMap((d) => sourceFiles(path.join(ROOT, d))).map((file) => ({ file: path.relative(ROOT, file), text: fs.readFileSync(file, 'utf8') }));
const golds = fs.readdirSync(GOLD).filter((f) => f.endsWith('.json')).map((f) => ({ name: f.replace(/\.json$/, ''), gold: JSON.parse(fs.readFileSync(path.join(GOLD, f), 'utf8')) as GoldFile }));

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

/** Where a pattern occurs in the scanned files: "file:line". */
function occurrences(re: RegExp): string[] {
  const out: string[] = [];
  for (const s of sources) for (const m of s.text.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) out.push(`${s.file}:${lineOf(s.text, m.index)}`);
  return out;
}

/**
 * The words that tell one firm from another: the name without its legal form, cut after its second
 * word of three letters or more ("Northlight Capital Advisors Private Limited" gives "Northlight
 * Capital"); the whole of a shorter name. Any punctuation or spacing may stand between the words.
 */
function namePattern(name: string): RegExp | null {
  const bare = name.replace(/\s*\(P\)/gi, ' ').replace(/\b(?:Private|Pvt\.?|Limited|Ltd\.?|LLP)\b/gi, ' ').trim();
  const words = [...bare.matchAll(/[A-Za-z0-9]+/g)];
  const long = words.filter((w) => w[0].length >= 3);
  if (!long.length) return null;
  const end = long.length >= 2 ? long[1].index + long[1][0].length : bare.length;
  const kept = [...bare.slice(0, end).matchAll(/[A-Za-z0-9]+/g)].map((w) => w[0]);
  if (kept.join('').length < 6) return null;
  return new RegExp(`(?<![A-Za-z0-9])${kept.join('[^A-Za-z0-9]{0,4}')}(?![A-Za-z0-9])`, 'i');
}

/** The digits that make a figure what it is, whatever its unit: 6,477.75 million and 6477750000 both give "647775". */
function significant(digits: string): string {
  return digits.replace(/[^0-9]/g, '').replace(/^0+/, '').replace(/0+$/, '');
}

describe('the engine holds nothing from a case', () => {
  it('reads the answer keys and the engine files it is about to compare', () => {
    expect(golds.length).toBeGreaterThanOrEqual(13);
    expect(sources.length).toBeGreaterThanOrEqual(60);
  });

  it('names no issuer, lead manager, registrar or market maker of a case', () => {
    const NAMED = new Set(['issuer.name', 'issue.brlms', 'issue.registrar', 'issue.marketMaker']);
    const found: string[] = [];
    const seen = new Set<string>();
    for (const { gold } of golds)
      for (const f of gold.fields) {
        if (!NAMED.has(f.id)) continue;
        for (const name of (Array.isArray(f.value) ? f.value : [f.value]).filter((v): v is string => typeof v === 'string')) {
          const re = namePattern(name);
          if (!re || seen.has(re.source)) continue;
          seen.add(re.source);
          for (const at of occurrences(re)) found.push(`"${name}" at ${at}`);
        }
      }
    expect(seen.size).toBeGreaterThan(30);
    expect(found).toEqual([]);
  });

  it('holds no short name of a case and no company identity number', () => {
    const found: string[] = [];
    for (const { name, gold } of golds) {
      for (const at of occurrences(new RegExp(`(?<![A-Za-z0-9])${name}(?![A-Za-z0-9])`, 'i'))) found.push(`case name "${name}" at ${at}`);
      const cin = gold.fields.find((f) => f.id === 'issuer.cin')?.value;
      if (typeof cin === 'string') for (const at of occurrences(new RegExp(cin, 'i'))) found.push(`identity number of ${name} at ${at}`);
    }
    expect(found).toEqual([]);
  });

  it('holds no figure from an answer key, in any unit', () => {
    // figures of five significant digits or more: shorter ones (a face value, a percentage, a round
    // amount) are shared by too many documents to point at one
    const figures = new Map<string, string>();
    const note = (v: unknown, where: string) => {
      if (typeof v !== 'number' || !Number.isFinite(v)) return;
      const s = significant(Math.abs(v).toFixed(4));
      if (s.length >= 5 && !figures.has(s)) figures.set(s, where);
    };
    for (const { name, gold } of golds) {
      for (const f of gold.fields) note(f.value, `${name} ${f.id}`);
      for (const p of gold.priceDependent ?? []) {
        note(p.atCap, `${name} ${p.id} at the cap price`);
        note(p.atFloor, `${name} ${p.id} at the floor price`);
      }
    }
    expect(figures.size).toBeGreaterThan(400);
    const found: string[] = [];
    // a number as code or a comment writes it: 12_500_000, 1,25,00,000, 12,500,000.50, 12.5
    const NUMBER = /\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d[\d_]*(?:\.\d+)?/g;
    for (const s of sources)
      for (const m of s.text.matchAll(NUMBER)) {
        const where = figures.get(significant(m[0]));
        if (where) found.push(`${m[0]} (${where}) at ${s.file}:${lineOf(s.text, m.index)}`);
      }
    expect(found).toEqual([]);
  });
});

describe('the made-up pages of the plausibility and second-reading tests hold nothing from a case', () => {
  // the tests replay real failures on made-up figures; a figure of a case there would test the
  // rule on the case it came from
  const FILES = ['tests/plausibility.test.ts', 'tests/secondReading.test.ts'].filter((f) => fs.existsSync(path.join(ROOT, f)));
  const texts = FILES.map((file) => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }));
  const NUMBER = /\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d[\d_]*(?:\.\d+)?/g;

  it('has the test files to check', () => {
    expect(FILES).toContain('tests/plausibility.test.ts');
    expect(FILES).toContain('tests/secondReading.test.ts');
  });

  it('holds no answer-key figure of five significant digits or more, and no price band end, P/E or EPS of a case', () => {
    const long = new Map<string, string>();
    const exact = new Map<number, string>();
    const SHORT = /^(?:issue\.priceBand(?:High|Low)|val\.peAt(?:Cap|Floor)|fin\.eps(?:Basic|Diluted)(?:@.*)?)$/;
    for (const { name, gold } of golds)
      for (const f of gold.fields) {
        if (typeof f.value !== 'number' || !Number.isFinite(f.value)) continue;
        const s = significant(Math.abs(f.value).toFixed(4));
        if (s.length >= 5 && !long.has(s)) long.set(s, `${name} ${f.id}`);
        if (SHORT.test(f.id)) exact.set(Math.abs(f.value), `${name} ${f.id}`);
      }
    const found: string[] = [];
    for (const t of texts)
      for (const m of t.text.matchAll(NUMBER)) {
        const at = `${t.file}:${lineOf(t.text, m.index)}`;
        const big = long.get(significant(m[0]));
        if (big) found.push(`${m[0]} (${big}) at ${at}`);
        const v = Number(m[0].replace(/[,_]/g, ''));
        // a percentage is a rule's limit ("within 120% of the floor"), not a price; a number of one
        // significant digit (8, 700, a page coordinate) is shared by too many documents to point at one
        const small = t.text[m.index + m[0].length] === '%' || significant(m[0]).length < 2 ? undefined : exact.get(v);
        if (small) found.push(`${m[0]} (${small}) at ${at}`);
      }
    expect(found).toEqual([]);
  });
});
