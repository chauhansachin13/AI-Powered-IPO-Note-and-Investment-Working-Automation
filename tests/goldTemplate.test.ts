// The answer-key template for a new round of IPOs (scripts/gold-template.ts): every value holdout
// can score is in the template once, a draft is written into data/gold-drafts/ and nowhere else, a
// draft with an empty slot is refused by the check, and a filled draft has the shape of the answer
// keys in data/gold/ and reads the way holdout reads one. Every company, name and figure here is
// made up; the answer keys in data/gold/ are read only for their field ids and the kinds of value.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FIELDS, FIELD_MAP, splitFieldId } from '../src/engine/catalog/fields';
import {
  type AnswerKey,
  type KeyField,
  TemplateError,
  caseNameProblems,
  checkAnswerKey,
  draftText,
  main,
  makeTemplate,
  safeDraftPath,
  writeDraft,
} from '../scripts/gold-template';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PERIODS = ['FY2024', 'FY2025', 'FY2026', '3M2026-06'];
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const idsOf = (k: AnswerKey) => [...k.fields, ...k.priceDependent].map((f) => f.id);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------------------------
// A made-up repository: an answer key and a case already used, an engine file, and the documents
// of the new case "newco" (one of them twice, in two folders)
// ---------------------------------------------------------------------------------------------

let tmp = '';
const FILES = {
  rhp: 'Example Instruments RHP.pdf',
  ad: 'Example price band ad FE.pdf',
  anchor: 'Example anchor letter.pdf',
  circular: 'POSTANCHOR_PARAMETERS_EXAMPLE.pdf',
};
const TWIN = 'Example addendum.pdf';
const ENGINE_CIN = 'U77777ZZ2010PLC077777';
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gold-template-'));
  write(path.join(tmp, 'data/gold/oldcase.json'), '{ "caseId": "oldcase-ipo-2026", "fields": [] }\n');
  write(path.join(tmp, 'data/cases/oldcase.case.json'), '{ "caseId": "oldcase-ipo-2026" }\n');
  write(path.join(tmp, 'src/engine/reader.ts'), `// widgetworks: a made-up engine file\nexport const LIMIT = 98765.4321;\n// ${ENGINE_CIN}: a made-up identity number\n`);
  const src = path.join(tmp, 'data/sources/newco');
  write(path.join(src, 'nse_rhp_example/RHP_EXAMPLE', FILES.rhp), 'made-up document');
  write(path.join(src, 'nse_ratios_example/RATIOS_EXAMPLE', FILES.ad), 'made-up document');
  write(path.join(src, 'nse_anchor_example/ANCHOR_EXAMPLE', FILES.anchor), 'made-up document');
  write(path.join(src, 'nse_postanchor_parameters_example/POSTANCHOR_PARAMETERS_EXAMPLE', FILES.circular), 'made-up document');
  write(path.join(src, 'nse_rhp_example/RHP_EXAMPLE', TWIN), 'made-up document');
  write(path.join(src, 'nse_forms_example/FORMS_EXAMPLE', TWIN), 'made-up document');
});

afterAll(() => {
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const goldFiles = () => fs.readdirSync(path.join(tmp, 'data/gold')).sort();

// ---------------------------------------------------------------------------------------------
// A filled draft, with made-up values of the right form
// ---------------------------------------------------------------------------------------------

const TEXT: Record<string, string> = {
  'issuer.name': 'Example Instruments Limited',
  'issuer.cin': 'U99999XX2001PLC000001',
  'rating.longTerm': 'AA-',
  'rating.outlook': 'Stable',
  'rating.agency': 'Sample Ratings Limited',
  'rating.shortTerm': 'A1+',
  'issue.type': 'Fresh issue and offer for sale',
  'issue.board': 'Mainboard',
  'issue.registrar': 'Sample Registry Services Limited',
  'issue.marketMaker': 'Sample Market Makers Limited',
  'mkt.symbol': 'EXAMPLE',
};
const LISTS: Record<string, string[]> = {
  'issuer.promoters': ['A Sample Person', 'B Sample Person'],
  'issue.exchanges': ['BSE', 'NSE'],
  'issue.brlms': ['First Sample Capital Limited', 'Second Sample Securities Limited'],
};

function madeUpValue(id: string, i: number): KeyField['value'] {
  const def = FIELD_MAP[splitFieldId(id).key];
  switch (def.unit) {
    case 'TEXT':
      return TEXT[def.key];
    case 'LIST':
      return LISTS[def.key];
    case 'DATE':
      return '2026-11-20';
    case 'SHARES':
    case 'COUNT':
      return 1000 + i;
    case 'PCT':
      return 12.5;
    default:
      return 1000 + i + 0.25;
  }
}

function fileFor(id: string): string {
  if (id.startsWith('anchor.')) return FILES.anchor;
  if (/^issue\.(?:priceBand|lotSize)|^issue\.brlms$/.test(id)) return FILES.circular;
  if (/^issue\.size|^val\.(?:mcap|pe)At/.test(id)) return FILES.ad;
  return FILES.rhp;
}

function filledKey(board: 'MAINBOARD' | 'SME' = 'MAINBOARD'): AnswerKey {
  const { key } = makeTemplate({ periods: PERIODS, board, priceDependent: ['issue.freshIssueShares', 'cap.postIssueShares'], calculations: true });
  key.caseId = 'example-instruments-ipo-2026';
  key.appraisalDate = '2026-11-20';
  key.note = 'Made-up values for a test of the template: amounts in rupees, periods as in the made-up RHP.';
  key.review = { writtenBy: 'AB', writtenOn: '2026-12-15', checkedBy: 'CD', checkedOn: '2026-12-16' };
  key.fields.forEach((f, i) => Object.assign(f, { value: madeUpValue(f.id, i), file: fileFor(f.id), page: 1 + (i % 400), evidence: `made-up printed line ${i}` }));
  key.priceDependent.forEach((p, i) => Object.assign(p, { atCap: 2000 + i, atFloor: 2100 + i, file: FILES.ad, page: 1, evidence: `made-up share count ${i}` }));
  const EXPR = ['1000 * 450', '450 / 12.25', '1000 * 450 / 30000', '1000 * 450 - 10 * 20', '1001.25 + 1002.25 + 1003.25 - 1004.25', '(1001.25 / 3001.25) * 100', '1001.25 / 3001.25 * 100', '(1300 / 1200 - 1) * 100', '(Math.pow(1300 / 1000, 1 / 2) - 1) * 100', 'Math.floor(1000 / 7) * 7'];
  key.calculations!.forEach((c, i) => (c.expr = EXPR[i % EXPR.length]));
  key.notScored = [
    { id: 'objects.summary', value: 'The objects of the Offer are made up for this test.', file: FILES.rhp, page: 90, evidence: 'The objects of the Offer are' },
    { id: 'objects.freshIssueUse', value: { columns: ['Object', 'Amount in rupees'], rows: [['Repayment of made-up borrowings', 100000000], ['General corporate purposes', 'Left blank in the RHP'], ['Total', 100000000]] }, file: FILES.rhp, page: 91, evidence: 'Repayment of made-up borrowings' },
    { id: 'risk.litigation', value: { columns: ['Name of entity (by or against)', 'Criminal proceedings', 'Tax proceedings', 'Statutory or regulatory actions', 'Disciplinary actions against promoters', 'Material civil litigation', 'Aggregate amount involved in rupees'], rows: [['Company (by)', 1, 0, 0, 0, 2, 5000000], ['Company (against)', 0, 3, 1, 0, 0, 'Not quantifiable']] }, file: FILES.rhp, page: 30, evidence: 'Summary of outstanding litigation' },
    { id: 'strengths', value: ['A made-up first strength', 'A made-up second strength'], file: FILES.rhp, page: 150, evidence: 'A made-up first strength' },
  ];
  return key;
}

// ---------------------------------------------------------------------------------------------

describe('the template holds every value holdout can score, once', () => {
  it('has each id once, and a statement figure once for each period given', () => {
    // the rule, written out again: holdout scores the pre-bid run of a new IPO by comparing values,
    // so a table, a free text, a value from the synthetic internal files, a value known only after
    // the issue opens or lists, and a value no reader takes from a new case's documents are out
    const NO_DOCUMENT = new Set(['issuer.industry', 'issuer.group', 'cap.promoterPostPct', 'anchor.lockIn50End', 'anchor.lockInRestEnd']);
    for (const board of ['MAINBOARD', 'SME'] as const) {
      const ids = idsOf(makeTemplate({ periods: PERIODS, board }).key);
      expect(new Set(ids).size).toBe(ids.length);
      for (const d of FIELDS) {
        const out =
          d.unit === 'TABLE' ||
          d.compare === 'none' ||
          d.confidentiality === 'CONFIDENTIAL' ||
          d.confidentiality === 'RESTRICTED' ||
          d.changeable ||
          d.condition === 'postListing' ||
          d.condition === 'afterOpen' ||
          NO_DOCUMENT.has(d.key) ||
          !d.applicableTo.includes(board);
        const want = out ? [] : !d.periodic ? [d.key] : PERIODS.filter((p) => d.periods !== 'annual' || p.startsWith('FY')).map((p) => `${d.key}@${p}`);
        expect(ids.filter((id) => splitFieldId(id).key === d.key).sort(), `${board} ${d.key}`).toEqual(want.sort());
      }
      expect(ids.length).toBeGreaterThan(250);
    }
  });

  it('covers every field that an answer key in data/gold/ has scored', () => {
    const template = new Set(idsOf(makeTemplate({ periods: PERIODS, board: 'SME' }).key).map((id) => splitFieldId(id).key));
    const keyed = new Set<string>();
    for (const f of fs.readdirSync(path.join(ROOT, 'data/gold')).filter((x) => x.endsWith('.json'))) {
      const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/gold', f), 'utf8')) as { fields: { id: string }[]; priceDependent?: { id: string }[] };
      for (const e of [...g.fields, ...(g.priceDependent ?? [])]) keyed.add(splitFieldId(e.id).key);
    }
    // the policy and exposure values come from the synthetic files of the reference case
    const missing = [...keyed].filter((k) => !template.has(k) && !/^(?:pol|exp)\./.test(k));
    expect(keyed.size).toBeGreaterThan(50);
    expect(missing).toEqual([]);
  });

  it('puts the market maker in the template of an SME issue only', () => {
    const main = idsOf(makeTemplate({ periods: PERIODS }).key);
    const sme = idsOf(makeTemplate({ periods: PERIODS, board: 'SME' }).key);
    expect(main).not.toContain('issue.marketMaker');
    expect(sme).toEqual(expect.arrayContaining(['issue.marketMaker', 'issue.marketMakerShares']));
  });

  it('moves the share counts that depend on the price to priceDependent, and refuses any other id there', () => {
    const plain = makeTemplate({ periods: PERIODS }).key;
    const { key } = makeTemplate({ periods: PERIODS, priceDependent: ['issue.freshIssueShares', 'cap.postIssueShares'] });
    expect(key.priceDependent.map((p) => p.id)).toEqual(['issue.freshIssueShares', 'cap.postIssueShares']);
    expect(key.fields.map((f) => f.id)).not.toContain('issue.freshIssueShares');
    expect(idsOf(key).sort()).toEqual(idsOf(plain).sort());
    expect(key.priceDependent[0]).toEqual({ id: 'issue.freshIssueShares', atCap: null, atFloor: null, file: '', page: null, evidence: '' });
    for (const id of ['fin.revenue@FY2026', 'issue.priceBandHigh', 'issue.lotSize', 'issue.marketMakerShares', 'anchor.shares', 'issue.made-up'])
      expect(() => makeTemplate({ periods: PERIODS, priceDependent: [id] }), id).toThrow(TemplateError);
  });

  it('takes only real periods, with at least one fiscal year', () => {
    const bad = [['FY26'], ['FY2026', '3M2026-6'], ['FY2026', 'Q1FY27'], ['FY2026', 'FY2026'], ['3M2026-06'], []];
    // no month 00 or 13, no 0 or 13 months, and twelve months to March are FY2026
    bad.push(['FY2026', '3M2026-13'], ['FY2026', '3M2026-00'], ['FY2026', '0M2026-06'], ['FY2026', '13M2026-06'], ['FY2025', '12M2026-03'], ['FY2026', '03M2026-06']);
    for (const periods of bad) expect(() => makeTemplate({ periods }), periods.join(',')).toThrow(TemplateError);
    // a year to 31 December is twelve months, as the engine reads it
    expect(makeTemplate({ periods: ['FY2025', '12M2025-12'] }).key.fields.map((f) => f.id)).toContain('fin.revenue@12M2025-12');
    expect(makeTemplate({ periods: ['3M2026-06', 'FY2026', 'FY2025'] }).key.fields.filter((f) => f.id.startsWith('fin.revenue@')).map((f) => f.id)).toEqual([
      'fin.revenue@FY2025',
      'fin.revenue@FY2026',
      'fin.revenue@3M2026-06',
    ]);
    expect(makeTemplate({ periods: ['FY2026', '6M2026-06'] }).warnings.join(' ')).toMatch(/does not start on 1 April/);
  });

  it('offers ten calculations, on the latest year given', () => {
    const calcs = makeTemplate({ periods: PERIODS, calculations: true }).key.calculations!;
    expect(calcs).toHaveLength(10);
    expect(calcs.map((c) => c.id)).toEqual(expect.arrayContaining(['mcapAtCap', 'ebitda@FY2026', 'revenueGrowth@FY2026', 'revenueCagr', 'anchorAmount']));
    expect(calcs.every((c) => c.expr === '')).toBe(true);
    expect(makeTemplate({ periods: PERIODS }).key.calculations).toBeUndefined();
  });

  it('is written as JSON that reads back as the same key, one entry to a line', () => {
    const { key } = makeTemplate({ periods: PERIODS, calculations: true });
    const text = draftText(key);
    expect(JSON.parse(text)).toEqual(key);
    const lines = text.split('\n');
    for (const f of key.fields) expect(lines.filter((l) => l.includes(`"id": "${f.id}"`))).toHaveLength(1);
  });

  it('runs no command when it is imported', () => {
    expect(process.exitCode ?? 0).toBe(0);
  });
});

describe('a draft is written into data/gold-drafts/ and nowhere else', () => {
  it('writes data/gold-drafts/<case>.json, and writes over it only when asked', () => {
    const { file } = writeDraft({ root: tmp, name: 'newco', periods: PERIODS });
    expect(file).toBe(path.join(tmp, 'data/gold-drafts/newco.json'));
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(makeTemplate({ periods: PERIODS }).key);
    expect(goldFiles()).toEqual(['oldcase.json']);
    fs.writeFileSync(file, 'values a person wrote');
    expect(() => writeDraft({ root: tmp, name: 'newco', periods: PERIODS })).toThrow(/already exists/);
    expect(fs.readFileSync(file, 'utf8')).toBe('values a person wrote');
    writeDraft({ root: tmp, name: 'newco', periods: PERIODS, force: true });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(makeTemplate({ periods: PERIODS }).key);
    expect(goldFiles()).toEqual(['oldcase.json']);
  });

  it('refuses every path into data/gold/ and every path that is not a draft', () => {
    const paths = [
      'data/gold/newco.json',
      'data/gold-drafts/../gold/newco.json',
      'data/gold/../gold-drafts/../gold/newco.json',
      'data/GOLD/newco.json',
      'data/Gold-Drafts/../gold/newco.json',
      path.join(tmp, 'data/gold/newco.json'),
      'data/gold-drafts/sub/newco.json',
      'data/gold-drafts/newco.txt',
      'data/gold-drafts/Newco.json',
      '../newco.json',
    ];
    for (const p of paths) expect(() => safeDraftPath(tmp, p, true), p).toThrow(TemplateError);
    expect(safeDraftPath(tmp, 'data/gold-drafts/newco.json')).toBe(path.join(tmp, 'data/gold-drafts/newco.json'));
    expect(goldFiles()).toEqual(['oldcase.json']);
  });

  it('refuses odd case names, names already used and names the engine code holds', () => {
    const names = ['', 'ab', '../gold/newco', 'gold/../newco', 'Newco', 'new co', 'newco.json', 'new--co', '-newco', 'newco-', 'new_co', 'café', 'con', 'lpt1', 'oldcase', 'widgetworks', 'x'.repeat(41)];
    for (const name of names) expect(() => writeDraft({ root: tmp, name, periods: PERIODS }), name).toThrow(TemplateError);
    expect(caseNameProblems(tmp, 'widgetworks').join(' ')).toMatch(/src\/engine\/reader\.ts:1/);
    expect(caseNameProblems(tmp, 'oldcase').join(' ')).toMatch(/data\/gold\/oldcase\.json already exists/);
    expect(goldFiles()).toEqual(['oldcase.json']);
    expect(fs.readdirSync(path.join(tmp, 'data/gold-drafts'))).toEqual(['newco.json']);
  });

  it('is kept out of git', () => {
    expect(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/).map((l) => l.trim())).toContain('data/gold-drafts/');
  });

  it('refuses a draft that is a hard link, so a file in data/gold/ is never written through it', () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'gold-template-hard-'));
    try {
      fs.mkdirSync(path.join(other, 'data/gold'), { recursive: true });
      fs.mkdirSync(path.join(other, 'data/gold-drafts'));
      fs.writeFileSync(path.join(other, 'data/gold/other.json'), 'a finished answer key');
      fs.linkSync(path.join(other, 'data/gold/other.json'), path.join(other, 'data/gold-drafts/newco.json'));
      expect(() => writeDraft({ root: other, name: 'newco', periods: PERIODS, force: true })).toThrow(/hard link/);
      expect(fs.readFileSync(path.join(other, 'data/gold/other.json'), 'utf8')).toBe('a finished answer key');
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('refuses a data/gold-drafts that is a symbolic link, and a draft that is one', () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'gold-template-link-'));
    try {
      fs.mkdirSync(path.join(other, 'data/gold'), { recursive: true });
      fs.symlinkSync(path.join(other, 'data/gold'), path.join(other, 'data/gold-drafts'));
      expect(() => writeDraft({ root: other, name: 'newco', periods: PERIODS, force: true })).toThrow(/symbolic link/);
      fs.unlinkSync(path.join(other, 'data/gold-drafts'));
      fs.mkdirSync(path.join(other, 'data/gold-drafts'));
      fs.symlinkSync(path.join(other, 'data/gold/newco.json'), path.join(other, 'data/gold-drafts/newco.json'));
      expect(() => writeDraft({ root: other, name: 'newco', periods: PERIODS, force: true })).toThrow(/symbolic link/);
      expect(fs.readdirSync(path.join(other, 'data/gold'))).toEqual([]);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});

describe('the check refuses a draft that is not ready', () => {
  it('refuses the empty template and names every empty value', () => {
    const { key } = makeTemplate({ periods: PERIODS, priceDependent: ['cap.postIssueShares'], calculations: true });
    const r = checkAnswerKey(key, { root: tmp, caseName: 'newco' });
    for (const e of [...key.fields.map((f) => `${f.id} (fields)`), 'cap.postIssueShares (priceDependent)', ...key.calculations!.map((c) => `${c.id} (calculations)`), 'strengths (notScored)'])
      expect(r.problems.some((p) => p.startsWith(`${e}:`)), e).toBe(true);
    expect(r.problems.join('\n')).toMatch(/caseId[\s\S]*appraisalDate[\s\S]*note is empty[\s\S]*review/);
  });

  it('passes a draft whose every slot is filled, and refuses it again when any one slot is emptied', () => {
    for (const board of ['MAINBOARD', 'SME'] as const) {
      const key = filledKey(board);
      expect(checkAnswerKey(key, { root: tmp, caseName: 'newco' })).toEqual({ problems: [], warnings: [] });
    }
    // each slot set back to its form in the empty template: "" for a text, null for a number, [""] for a list
    const empty = makeTemplate({ periods: PERIODS, priceDependent: ['issue.freshIssueShares', 'cap.postIssueShares'] }).key;
    type Section = 'fields' | 'priceDependent' | 'notScored';
    const entry = (k: AnswerKey, section: Section, id: string) => (k[section] as unknown as Record<string, unknown>[]).find((e) => e.id === id)!;
    const cases: [Section, string, string[]][] = [];
    const units = new Set<string>();
    for (const f of empty.fields) {
      const unit = FIELD_MAP[splitFieldId(f.id).key].unit;
      if (!units.has(unit)) cases.push(['fields', f.id, ['value', 'file', 'page', 'evidence']]);
      units.add(unit);
    }
    for (const p of empty.priceDependent) cases.push(['priceDependent', p.id, ['atCap', 'atFloor', 'file', 'page', 'evidence']]);
    for (const n of empty.notScored!) cases.push(['notScored', n.id, ['file', 'page', 'evidence', ...(n.value && typeof n.value === 'object' && !Array.isArray(n.value) ? [] : ['value'])]]);
    expect(units.size).toBeGreaterThan(8);
    for (const [section, id, slots] of cases)
      for (const slot of slots) {
        const key = filledKey();
        entry(key, section, id)[slot] = clone(entry(empty, section, id)[slot]);
        const r = checkAnswerKey(key, { root: tmp, caseName: 'newco' });
        expect(r.problems, `${id} ${slot}`).toHaveLength(1);
        expect(r.problems[0], `${id} ${slot}`).toMatch(new RegExp(`^${esc(id)} \\(${section}\\): ${slot} is empty`));
      }
  });

  it('refuses values holdout would misread, and names the field without its value', () => {
    type Change = [string, (k: AnswerKey) => unknown, RegExp];
    const field = (k: AnswerKey, id: string) => k.fields.find((f) => f.id === id)!;
    const changes: Change[] = [
      ['a percentage in quotes', (k) => (field(k, 'issue.qibPortionPct').value = '50%'), /issue\.qibPortionPct \(fields\): value must be a number/],
      ['part of a share', (k) => (field(k, 'cap.preIssueShares').value = 1500.5), /cap\.preIssueShares \(fields\): value must be a whole number/],
      ['a date as printed', (k) => (field(k, 'issue.openDate').value = '20/11/2026'), /issue\.openDate \(fields\): value must be a real date/],
      ['a date that does not exist', (k) => (field(k, 'issue.closeDate').value = '2026-02-30'), /issue\.closeDate \(fields\): value must be a real date/],
      ['a rating with its agency', (k) => (field(k, 'rating.longTerm').value = 'SAMPLE AA+'), /rating\.longTerm \(fields\): value must be the long-term grade only/],
      ['a board in other words', (k) => (field(k, 'issue.board').value = 'Main Board'), /issue\.board \(fields\): value must be one of/],
      ['an empty name in a list', (k) => (field(k, 'issue.brlms').value = ['First Sample Capital Limited', '']), /issue\.brlms \(fields\): value must be a list/],
      ['an exchange spelt out', (k) => (field(k, 'issue.exchanges').value = ['National Stock Exchange']), /issue\.exchanges \(fields\): value may hold only BSE and NSE/],
      ['a mistyped id', (k) => (field(k, 'fin.revenue@FY2026').id = 'fin.revenu@FY2026'), /fin\.revenu@FY2026 \(fields\): the id is not a field/],
      ['a table among the values', (k) => k.fields.push({ id: 'val.peers', value: 'made-up', file: FILES.rhp, page: 1, evidence: 'x' }), /val\.peers \(fields\): holdout cannot score this field/],
      ['a statement figure without its period', (k) => (field(k, 'fin.revenue@FY2026').id = 'fin.revenue'), /fin\.revenue \(fields\): a statement figure needs its period/],
      ['a yearly figure for a part-year', (k) => (field(k, 'kpi.revenueGrowth@FY2026').id = 'kpi.revenueGrowth@3M2026-06'), /whole years only/],
      ['the same id twice', (k) => k.fields.push(clone(field(k, 'issuer.name'))), /issuer\.name \(fields\): the same id is given twice/],
      ['an id in fields and in priceDependent', (k) => k.fields.push({ ...clone(field(k, 'cap.preIssueShares')), id: 'cap.postIssueShares' }), /cap\.postIssueShares \(priceDependent\): the id is also in fields/],
      ['the same count at the cap and the floor', (k) => (k.priceDependent[0].atFloor = k.priceDependent[0].atCap), /does not depend on the price/],
      ['a file that is not among the documents', (k) => (field(k, 'issuer.name').file = 'Example RHP.PDF'), /issuer\.name \(fields\): file is not the name of a file in data\/sources\/newco/],
      ['a file with its folder', (k) => (field(k, 'issuer.name').file = `RHP_EXAMPLE/${FILES.rhp}`), /file is the file name only/],
      ['a printed page number in words', (k) => (field(k, 'issuer.name').page = 'ii' as unknown as number), /issuer\.name \(fields\): page is the page number of the PDF/],
      ['a reading that is not of the form of the value', (k) => (field(k, 'fin.pat@FY2026').accept = ['1,234.50']), /fin\.pat@FY2026 \(fields\): each reading in accept/],
      ['a mark of its own on a value', (k) => Object.assign(field(k, 'issuer.name'), { checked: true }), /"checked" is not part of a value/],
      ['one person writing and checking', (k) => (k.review.checkedBy = 'ab'), /checked by a second person/],
      ['figures with commas in a calculation', (k) => (k.calculations![0].expr = '12,34,567 * 2'), /mcapAtCap \(calculations\): expr has a comma outside Math\.pow/],
      ['words in a calculation', (k) => (k.calculations![0].expr = 'shares * price'), /expr may hold only figures/],
      ['a power written with ^', (k) => (k.calculations![0].expr = '(1300 / 1000) ^ (1 / 2)'), /expr may hold only figures/],
      ['a comment in a calculation', (k) => (k.calculations![0].expr = '1000 // 3'), /expr may hold only figures/],
      ['a calculation the engine does not make', (k) => (k.calculations![0].id = 'ebitdaa@FY2026'), /ebitdaa@FY2026 \(calculations\): the id is not a calculation/],
      ['a calculation without its period', (k) => (k.calculations![0].id = 'ebitda'), /ebitda \(calculations\): the id needs a period/],
      ['an empty cell in a table', (k) => ((k.notScored![1].value as { rows: unknown[][] }).rows[0][1] = null), /objects\.freshIssueUse \(notScored\): the table has an empty cell/],
      ['an id notScored does not keep', (k) => (k.notScored![3].id = 'weaknesses'), /notScored holds only/],
      ['a figure the engine code holds', (k) => (field(k, 'cap.preIssueShares').value = 987654321), /cap\.preIssueShares: the same figure is written in engine code \(src\/engine\/reader\.ts:2\)/],
      ['a name the engine code holds', (k) => (field(k, 'issuer.name').value = 'Widgetworks Limited'), /issuer\.name: a name in it also appears in engine code \(src\/engine\/reader\.ts:1\)/],
      ['an identity number the engine code holds', (k) => (field(k, 'issuer.cin').value = ENGINE_CIN), /issuer\.cin: it appears in engine code \(src\/engine\/reader\.ts:3\)/],
      ['a file name two documents share', (k) => (field(k, 'issuer.name').file = TWIN), /issuer\.name \(fields\): two files in data\/sources\/newco\/ have this name/],
      ['a check dated before the writing', (k) => (k.review.checkedOn = '2026-12-14'), /review: checkedOn is before writtenOn/],
      ['a period on a value that has none', (k) => (field(k, 'issuer.name').id = 'issuer.name@FY2026'), /issuer\.name@FY2026 \(fields\): this value takes no period/],
      ['a period with no such month', (k) => (field(k, 'fin.revenue@FY2026').id = 'fin.revenue@3M2026-13'), /fin\.revenue@3M2026-13 \(fields\): a statement figure needs its period/],
      ['a calculation for a period with no such month', (k) => (k.calculations!.find((c) => c.id === 'ebitda@FY2026')!.id = 'ebitda@3M2026-13'), /ebitda@3M2026-13 \(calculations\): the id needs a period/],
      ['another scenario', (k) => ((k as { scenario: string }).scenario = 'post-listing'), /scenario must be "pre-bid"/],
      ['a case id in other words', (k) => (k.caseId = 'Example Instruments IPO'), /caseId must be/],
      ['a section no answer key has', (k) => Object.assign(k, { extra: [] }), /"extra" is not part of an answer key/],
    ];
    for (const [what, change, want] of changes) {
      const key = filledKey();
      const bad = change(key);
      const r = checkAnswerKey(key, { root: tmp, caseName: 'newco' });
      expect(r.problems.join('\n'), what).toMatch(want);
      // the findings name fields, never the values written
      if (typeof bad === 'string' && bad.length > 3 && !/^[a-z]+(?:\.[a-zA-Z]+)?(?:@\S+)?$/.test(bad)) expect(r.problems.join('\n'), what).not.toContain(bad);
    }
  });

  it('asks for a second look at a percentage written as a fraction and at a missing new field', () => {
    const key = filledKey();
    key.fields.find((f) => f.id === 'kpi.patMargin@FY2026')!.value = 0.125;
    key.fields = key.fields.filter((f) => f.id !== 'risk.contingentLiabilities');
    key.notScored = key.notScored!.filter((e) => e.id !== 'strengths');
    const r = checkAnswerKey(key, { root: tmp, caseName: 'newco' });
    expect(r.problems).toEqual([]);
    expect(r.warnings.join('\n')).toMatch(/kpi\.patMargin@FY2026: below 1[\s\S]*risk\.contingentLiabilities is not given[\s\S]*strengths is not in notScored/);
  });
});

describe('the command line', () => {
  const draft = (name: string) => path.join(tmp, 'data/gold-drafts', `${name}.json`);
  /** run the command on the made-up repository, with what it prints */
  const run = (...argv: string[]) => {
    const said: string[] = [];
    const keep = (...a: unknown[]) => void said.push(a.join(' '));
    const log = vi.spyOn(console, 'log').mockImplementation(keep);
    const err = vi.spyOn(console, 'error').mockImplementation(keep);
    try {
      return { code: main(argv, tmp), said: said.join('\n') };
    } finally {
      log.mockRestore();
      err.mockRestore();
    }
  };

  it('writes a draft, keeps one with work in it unless --force is given, and checks the draft only', () => {
    expect(run('--case', 'newco2', '--periods', 'FY2026').code).toBe(0);
    fs.writeFileSync(draft('newco2'), 'values a person wrote');
    expect(run('--case', 'newco2', '--periods', 'FY2026').code).toBe(2);
    expect(fs.readFileSync(draft('newco2'), 'utf8')).toBe('values a person wrote');
    expect(run('--case', 'newco2', '--periods', 'FY2026', '--force').code).toBe(0);
    expect(JSON.parse(fs.readFileSync(draft('newco2'), 'utf8'))).toEqual(makeTemplate({ periods: ['FY2026'] }).key);
    expect(run('--check', 'newco2').code).toBe(1);
    fs.writeFileSync(draft('newco'), draftText(filledKey()));
    expect(run('--check', 'newco').code).toBe(0);
    // data/gold/oldcase.json exists, but the check reads drafts only
    expect(run('--check', 'oldcase').code).toBe(2);
    expect(goldFiles()).toEqual(['oldcase.json']);
  });

  it('refuses an unknown, misspelt or repeated option, and writes nothing', () => {
    const base = ['--case', 'newco3', '--periods', 'FY2026'];
    for (const extra of [['--bord', 'SME'], ['--price-dependant', 'issue.totalOfferShares'], ['--periods', 'FY2025'], ['--calc'], ['--force', '--force'], ['newco3'], ['--board']])
      expect(run(...base, ...extra).code, extra.join(' ')).toBe(2);
    expect(fs.existsSync(draft('newco3'))).toBe(false);
  });

  it('names the line of a draft that is not JSON, never its text', () => {
    fs.writeFileSync(draft('newco4'), '{\n  "caseId": "",\n  "fields": [\n    { "id": "issuer.name", "value": Madeup Widgets Limited, "file": "", "page": null, "evidence": "" }\n  ]\n}\n');
    const r = run('--check', 'newco4');
    expect(r.code).toBe(1);
    expect(r.said).toMatch(/newco4\.json is not valid JSON (?:on|near) line 4\b/);
    expect(r.said).not.toMatch(/Madeup|Widgets/);
  });
});

describe('a filled draft has the shape of the answer keys in data/gold/ and reads as holdout reads one', () => {
  const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? (v.every((x) => typeof x === 'string') ? 'string[]' : 'list') : typeof v);
  /** the keys of the entries of each section of the answer keys in data/gold/, with the kinds of value each holds */
  function shapes() {
    const top = new Set<string>();
    const entries: Record<string, Map<string, Set<string>>> = { fields: new Map(), priceDependent: new Map(), calculations: new Map() };
    for (const f of fs.readdirSync(path.join(ROOT, 'data/gold')).filter((x) => x.endsWith('.json'))) {
      const g = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/gold', f), 'utf8')) as Record<string, unknown>;
      for (const k of Object.keys(g)) top.add(k);
      for (const [section, seen] of Object.entries(entries))
        for (const e of (g[section] as Record<string, unknown>[] | undefined) ?? [])
          for (const [k, v] of Object.entries(e)) seen.set(k, (seen.get(k) ?? new Set<string>()).add(kind(v)));
    }
    return { top, entries };
  }

  it('has the sections, entry keys and kinds of value of the answer keys in data/gold/, and two sections no scorer reads', () => {
    const { top, entries } = shapes();
    const key = filledKey('SME');
    // review and notScored are new with this template; the answer keys moved in later have them too
    expect(Object.keys(key).filter((k) => !top.has(k) && k !== 'review' && k !== 'notScored')).toEqual([]);
    for (const file of ['src/cli/holdout.ts', 'src/cli/goldScore.ts', 'src/cli/eval.ts', 'src/cli/evalAi.ts', 'tests/leak.test.ts', 'tests/case.test.ts'])
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).not.toMatch(/notScored|gold\.review|\.review\.(?:writtenBy|checkedBy)/);
    for (const section of ['fields', 'priceDependent', 'calculations'] as const) {
      const seen = entries[section];
      const list = key[section] as unknown as Record<string, unknown>[];
      expect(list.length, section).toBeGreaterThan(0);
      for (const e of list)
        for (const [k, v] of Object.entries(e)) {
          expect(seen.has(k), `${section}: ${k}`).toBe(true);
          expect([...seen.get(k)!], `${section}: ${k} of ${String(e.id)}`).toContain(kind(v));
        }
    }
    // every price-dependent entry of an answer key has the same six keys
    for (const e of key.priceDependent) expect(Object.keys(e).sort()).toEqual([...entries.priceDependent.keys()].sort());
  });

  it('goes through the reads holdout, eval and the leak test make on an answer key without an error', () => {
    // holdout.ts reads the answer key inside scoreCase and starts itself on import, so these are
    // the same reads, in the same words; this guard fails when holdout.ts reads a key another way
    // (the comparison of a value with its key is in goldScore.ts, which holdout.ts and the robustness bench share)
    const holdout = ['src/cli/holdout.ts', 'src/cli/goldScore.ts'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
    for (const read of ['data/gold/${name}.json', 'gold.fields as GoldField[]', 'splitFieldId(g.id).key', '[g.value, ...(g.accept ?? [])]', 'g.file.length', 'norm(g.evidence)', 'gold.priceDependent ?? []', 'p.atCap.toLocaleString'])
      expect(holdout, read).toContain(read);

    const gold = JSON.parse(draftText(filledKey('SME')));
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const g of gold.fields as KeyField[]) {
      const def = FIELD_MAP[splitFieldId(g.id).key];
      expect(def, g.id).toBeDefined();
      for (const want of [g.value, ...(g.accept ?? [])]) expect(['number', 'string', 'string[]'], g.id).toContain(kind(want));
      if (def.unit === 'DATE') expect(String(g.value).slice(0, 10)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(() => [g.file.length, norm(g.evidence), `${g.file}${g.page ? ` p.${g.page}` : ''}`], g.id).not.toThrow();
      expect(Number.isInteger(g.page), g.id).toBe(true);
    }
    for (const p of gold.priceDependent as { atCap: number; atFloor: number }[]) {
      expect(() => `${p.atCap.toLocaleString('en-IN')} / ${p.atFloor.toLocaleString('en-IN')}`).not.toThrow();
      expect(p.atCap).not.toBe(p.atFloor);
    }
    // eval.ts and tests/case.test.ts work a calculation out this way
    for (const c of gold.calculations as { expr: string }[]) expect(Number.isFinite(Function(`return (${c.expr})`)() as number), c.expr).toBe(true);
    // tests/leak.test.ts takes the identity number as a pattern
    const cin = (gold.fields as KeyField[]).find((f) => f.id === 'issuer.cin')!.value as string;
    expect(new RegExp(cin, 'i').test('')).toBe(false);
  });
});
