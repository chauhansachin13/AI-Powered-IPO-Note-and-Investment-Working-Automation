// What the case record does with the readings of "Fill gaps with AI" (work package 3): a readings
// event changes nothing in the note; a value a person accepted names its page and the person's
// reason; a reading turned down on reopening is never offered again; a later answer that is not
// checked never replaces a checked one. The model is the stand-in Messages API. Every page here is
// made up: the company, the dates and the figures belong to no real offer.

import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callClaude, type AiCall } from '../src/engine/ai/claude';
import { buildCorpus, buildPagesFile } from '../src/engine/ai/corpus';
import { acceptanceEvents, fieldsToAsk, fillGaps, gapFields, hasCheckedReading, readingsEvent } from '../src/engine/ai/fill';
import { CaseCorpus } from '../src/engine/ai/tasks';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData, type CaseResult } from '../src/engine/pipeline';
import { buildNoteDoc, type Block } from '../src/engine/output/noteModel';
import { buildIpoWorkingXlsx } from '../src/engine/output/xlsx';
import { DEMO_USERS, makeEvent } from '../src/engine/review/events';
import type { Candidate, Citation, Line, ParsedDocument, ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';
import { type MockApi, type MockBlock, type MockRequest, cite, requestPrompt, startMockApi } from './helpers/mockMessagesApi';

// ---------------------------------------------------------------------------------------------
// A made-up case
// ---------------------------------------------------------------------------------------------

function line(y: number, ...cells: [number, string][]): Line {
  const cs = cells.map(([x0, text]) => ({ text, x0, x1: x0 + text.length * 5, y, h: 9 }));
  return { y, x0: cs[0].x0, x1: cs[cs.length - 1].x1, h: 9, text: cs.map((c) => c.text).join(' '), cells: cs };
}
function page(lines: Line[], pageNo: number, section: string | null = null): ParsedPage {
  return { pageNo, printedPage: null, width: 612, height: 792, lines, text: lines.map((l) => l.text).join('\n'), source: 'text', section };
}
const fig = (right: number, text: string): [number, string] => [right - text.length * 5, text];
const C = [370, 460, 550];
const row = (y: number, label: string, ...figures: string[]): Line => line(y, [60, label], ...figures.map((f, i) => fig(C[i], f)));
const YEARS = (y: number) => line(y, [60, 'Particulars'], fig(C[0], 'Fiscal 2026'), fig(C[1], 'Fiscal 2025'), fig(C[2], 'Fiscal 2024'));
const prose = (y: number, text: string) => line(y, [60, text]);

const SUMMARY = 'SUMMARY OF FINANCIAL INFORMATION';
const REVENUE_ROW = 'Revenue from operations 6,143.27 5,208.61 4,417.93';
const PBT_ROW = 'Profit before tax 702.31 611.85 498.26';
const FACE_LINE = 'Initial public offer of Equity Shares of face value of ₹ 2 each';

const RHP_PAGES: ParsedPage[] = [
  page([prose(740, 'RED HERRING PROSPECTUS'), prose(720, 'ELMBROOK VALVES LIMITED'), prose(700, FACE_LINE)], 1),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Revenue from operations', '6,143.27', '5,208.61', '4,417.93'),
      row(694, 'Other income', '71.36', '58.14', '48.97'),
      row(682, 'Total income', '6,214.63', '5,266.75', '4,466.90'),
      row(670, 'Finance costs', '183.44', '171.09', '160.57'),
      row(646, 'Profit before tax', '702.31', '611.85', '498.26'),
      row(634, 'Profit for the year', '527.19', '455.63', '371.48'),
    ],
    2,
    SUMMARY,
  ),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF ASSETS AND LIABILITIES'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Total assets', '9,318.74', '8,406.12', '7,552.39'),
      row(682, 'Total equity', '3,871.56', '3,344.37', '2,888.74'),
    ],
    3,
    SUMMARY,
  ),
];

function sourceDocument(docId: string, docType: SourceDocument['docType'], confidentiality: SourceDocument['confidentiality'], pageCount: number, rank: number): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality, checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages: [], hierarchyRank: rank,
  };
}
const DOCS = [sourceDocument('rhp', 'RHP', 'PUBLIC', RHP_PAGES.length, 1)];
const PARSED: Record<string, ParsedDocument> = { rhp: { docId: 'rhp', pages: RHP_PAGES, printedPageIndex: {}, sections: [], warnings: [] } };

let n = 0;
const stated = (fieldKey: string, period: string, value: number, pageNo: number): Candidate =>
  ({ id: `c${n++}`, fieldKey, period, value, unit: 'INR', rawText: String(value), citation: { docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', page: pageNo, section: SUMMARY, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: 1, precision: 10_000 }) as Candidate;

/** The readers read the two earlier years of the statements and left revenue and profit before tax of Fiscal 2026, and the face value, empty. */
const DATA: CaseData = {
  caseId: 'made-up-record',
  title: 'Made-up case',
  createdAt: '2026-10-14T10:00:00+05:30',
  createdBy: 'u',
  docs: DOCS,
  candidates: [
    stated('fin.revenue', 'FY2025', 5_208_610_000, 2),
    stated('fin.revenue', 'FY2024', 4_417_930_000, 2),
    stated('fin.pbt', 'FY2025', 611_850_000, 2),
    stated('fin.otherIncome', 'FY2026', 71_360_000, 2),
    stated('fin.totalIncome', 'FY2026', 6_214_630_000, 2),
    stated('fin.pat', 'FY2026', 527_190_000, 2),
    stated('fin.totalEquity', 'FY2026', 3_871_560_000, 3),
    stated('fin.totalAssets', 'FY2026', 9_318_740_000, 3),
    stated('fin.pat', 'FY2025', 455_630_000, 2),
    stated('fin.totalEquity', 'FY2025', 3_344_370_000, 3),
    stated('fin.otherIncome', 'FY2025', 58_140_000, 2),
    stated('fin.totalIncome', 'FY2025', 5_266_750_000, 2),
    stated('fin.pat', 'FY2024', 371_480_000, 2),
    stated('fin.totalEquity', 'FY2024', 2_888_740_000, 3),
    stated('fin.otherIncome', 'FY2024', 48_970_000, 2),
    stated('fin.totalIncome', 'FY2024', 4_466_900_000, 2),
  ],
  docNotes: {},
  baseParams: DEFAULT_PARAMS,
  events: [],
};

const corpus = new CaseCorpus(buildCorpus(buildPagesFile(DOCS, PARSED), DOCS), DOCS);
const REV = 'fin.revenue@FY2026';
const PBT = 'fin.pbt@FY2026';
const FACE = 'issue.faceValue';

const analyst = DEMO_USERS.find((u) => u.role === 'analyst')!;
const reviewer = DEMO_USERS.find((u) => u.role === 'reviewer')!;
const approver = DEMO_USERS.find((u) => u.role === 'approver')!;
const system = { id: 'system', name: 'System', role: 'system' as const };
const label = (c: Citation) => `${c.fileName} p.${c.page}`;
const AT = '2026-12-01T10:00:00+05:30';

// ---------------------------------------------------------------------------------------------
// The stand-in model
// ---------------------------------------------------------------------------------------------

type Scripted = { value: string; quote: string; unit?: string } | null;

function reply(req: MockRequest, answerFor: (item: string) => Scripted): { kind: 'reply'; blocks: MockBlock[] } {
  const prompt = requestPrompt(req);
  const listed = [...prompt.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => m[2]);
  const one = /^Find this value in the attached pages: (.+)$/m.exec(prompt);
  const items = listed.length ? listed : [one ? one[1] : prompt];
  const many = /^Find each of these/.test(prompt);
  const blocks: MockBlock[] = [];
  items.forEach((item, i) => {
    const k = many ? `${i + 1}. ` : '';
    const a = answerFor(item);
    const c = a ? cite(req, a.quote) : null;
    if (!a || !c) blocks.push({ text: `${k}value: NOT FOUND\n${k}unit: none\n${k}where: not stated on the attached pages\n` });
    else blocks.push({ text: `${k}value: ` }, { text: a.value, citations: [c] }, { text: `\n${k}unit: ${a.unit ?? '₹ million'}\n${k}where: the row quoted\n` });
  });
  return { kind: 'reply', blocks };
}

/** Revenue and face value read right; profit before tax read from the next column, which the period check turns away. */
const RIGHT_AND_WRONG = (item: string): Scripted =>
  item.startsWith('Revenue from operations')
    ? { value: '6,143.27', quote: REVENUE_ROW }
    : item.startsWith('Profit before tax')
      ? { value: '611.85', quote: PBT_ROW }
      : item.startsWith('Face value')
        ? { value: '2', quote: FACE_LINE, unit: '₹ per share' }
        : null;

/** The table rows of a note document whose first cell holds the given text. */
function rowsWith(doc: { blocks: Block[] }, text: string): string[][] {
  const out: string[][] = [];
  for (const b of doc.blocks) {
    if (b.kind !== 'table') continue;
    for (const r of b.rows) {
      const cells = r.cells.map((c) => (typeof c === 'string' ? c : c.map((x) => x.text).join('')));
      if (cells[0].includes(text)) out.push(cells);
    }
  }
  return out;
}

/** The Inputs sheet of the IPO Working: column 14 of the field's row. */
async function workingMethod(r: CaseResult, fieldId: string): Promise<string> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildIpoWorkingXlsx(r, analyst, AT)) as unknown as ArrayBuffer);
  let out = '';
  wb.getWorksheet('Inputs')!.eachRow((row) => {
    if (row.getCell(1).value === fieldId) out = String(row.getCell(14).value ?? '');
  });
  return out;
}

describe('the record of an AI run', () => {
  let api: MockApi;
  let call: AiCall;
  beforeAll(async () => {
    api = await startMockApi();
    call = (req) => callClaude({ baseUrl: api.url, model: 'claude-opus-5-5', apiKey: 'test-key' }, req);
  });
  afterAll(async () => {
    await api.close();
  });

  /** One run over the given fields with the stand-in answers, recorded on top of the given events. */
  async function record(events: ReviewEvent[], answers: (item: string) => Scripted, fields = [REV, PBT]): Promise<ReviewEvent[]> {
    api.handle((req) => reply(req, answers));
    const now = runCase(DATA, events);
    const run = await fillGaps(corpus, now, call, { fields: fields.map((id) => now.fields[id]), retry: false });
    const ev = readingsEvent(corpus, now, run, DATA.caseId);
    return [...events, makeEvent(events, ev.type, analyst, ev.fields)];
  }
  const accept = (events: ReviewEvent[], reason: string): ReviewEvent[] => {
    const out = [...events];
    for (const a of acceptanceEvents(Object.values(runCase(DATA, out).fields).filter(hasCheckedReading), reason, label)) out.push(makeEvent(out, a.type, analyst, a.fields));
    return out;
  };
  const start = (): ReviewEvent[] => [makeEvent([], 'pipeline-run', system, {})];

  // -------------------------------------------------------------------------------------------
  it('leaves the note, its exceptions table and its approval as they were when readings are recorded', async () => {
    const events = start();
    events.push(makeEvent(events, 'section-approved', reviewer, { target: { kind: 'section', id: 'exceptions' }, reason: 'Open items listed' }));
    // a note is submitted only with the analyst's recommendation written
    events.push(makeEvent(events, 'narrative-edited', analyst, { target: { kind: 'section', id: 'recommendation' }, after: 'Apply for the proposed amount.', reason: 'Recommendation' }));
    events.push(makeEvent(events, 'note-submitted', analyst, { target: { kind: 'note', id: 'note' }, reason: 'For approval' }));
    events.push(makeEvent(events, 'note-approved', approver, { target: { kind: 'note', id: 'note' }, reason: 'Approved' }));
    const before = runCase(DATA, events);
    expect(before.state.note.status).toBe('approved');
    const withReadings = await record(events, RIGHT_AND_WRONG);
    const after = runCase(DATA, withReadings);
    expect(after.fields[REV].aiReading?.outcome).toBe('checked');
    expect(after.fields[PBT].aiReading?.outcome).toBe('failed-check');
    expect(after.version).toBe(before.version);
    expect(after.state.note.status).toBe('approved');
    // the note and the file exported from it are the same, word for word, and the approval still stands
    expect(after.note).toEqual(before.note);
    expect(after.note.sections.find((s) => s.id === 'exceptions')!.review?.stale).toBeNull();
    expect(buildNoteDoc(after, approver, AT)).toEqual(buildNoteDoc(before, approver, AT));
    // the open exceptions cite no page for a reading nobody accepted; the page is named in their text only
    for (const id of [REV, PBT]) {
      const x = after.exceptions.find((e) => e.id === `missing:${id}`)!;
      expect(x.status).toBe('open');
      expect(x.citations).toEqual([]);
      expect(x.detail).toContain('rhp.pdf, page 2');
    }
  });

  // -------------------------------------------------------------------------------------------
  it('names the page and the person’s reason in the note for a value accepted from a checked reading', async () => {
    const reason = 'Compared with the printed cover myself';
    const events = accept(await record(start(), RIGHT_AND_WRONG, [FACE]), reason);
    const r = runCase(DATA, events);
    expect(r.fields[FACE].status).toBe('analyst-input');
    expect(r.fields[FACE].override!.citation).toMatchObject({ docId: 'rhp', page: 1 });
    const rows = rowsWith(buildNoteDoc(r, analyst, AT), 'Face value');
    expect(rows.length).toBeGreaterThan(0);
    for (const cells of rows) {
      expect(cells[3]).toBe('Analyst input');
      expect(cells[2]).toBe(`Reviewer input: ${reason} (source: rhp.pdf p.1 (AI reading, checked against the page)); read on S1 p.1`);
      // the passage the model quoted is not passed off as the person's input
      expect(cells[2]).not.toContain(FACE_LINE);
    }
    // a value typed by a person is shown as before
    const typed = start();
    typed.push(makeEvent(typed, 'analyst-input', analyst, { target: { kind: 'field', id: FACE }, before: null, after: 2, reason, source: 'rhp.pdf cover', payload: { unit: 'INR_PER_SHARE' } }));
    const typedRows = rowsWith(buildNoteDoc(runCase(DATA, typed), analyst, AT), 'Face value');
    expect(typedRows.length).toBeGreaterThan(0);
    for (const cells of typedRows) expect(cells[2]).toBe(`Reviewer input: ${reason} (source: rhp.pdf cover)`);
  });

  // -------------------------------------------------------------------------------------------
  it('does not call a value from the one-field AI search a changed reading', async () => {
    // the payload of "Find with AI" for one field (src/app/ai/FindValue.tsx): no reading, no value, no page citation
    const events = start();
    const payload = { unit: 'INR', ai: { model: 'claude-opus-5-5', task: 'find-value', docId: 'rhp', page: 2, quote: REVENUE_ROW, checks: 4 } };
    events.push(makeEvent(events, 'analyst-input', analyst, { target: { kind: 'field', id: REV }, before: null, after: 6_143_270_000, reason: 'Found on the page and checked', source: 'S1 p.2', payload }));
    const r = runCase(DATA, events);
    expect(r.fields[REV].value).toBe(6_143_270_000);
    expect(r.fields[REV].override!.ai ?? null).toBeNull();
    expect(await workingMethod(r, REV)).not.toMatch(/changed/);

    // a checked reading accepted as it was read, and one typed over before it was recorded
    const read = await record(start(), RIGHT_AND_WRONG, [REV]);
    const asRead = runCase(DATA, accept(read, 'Read against the page'));
    expect(asRead.fields[REV].override!.ai).toMatchObject({ model: 'claude-opus-5-5' });
    expect(await workingMethod(asRead, REV)).toBe('AI reading, checked and accepted');
    const [a] = acceptanceEvents([runCase(DATA, read).fields[REV]], 'Typed over the reading', label);
    const typedOver = runCase(DATA, [...read, makeEvent(read, a.type, analyst, { ...a.fields, after: 6_143_000_000 })]);
    expect(await workingMethod(typedOver, REV)).toBe('AI reading, checked (value changed by the person) and accepted');
  });

  // -------------------------------------------------------------------------------------------
  it('keeps a reading turned down on reopening as declined, and never offers it again', async () => {
    const accepted = accept(await record(start(), RIGHT_AND_WRONG, [REV]), 'Read against the page');
    const why = 'Wrong row: this is not the restated total';
    const events = [...accepted, makeEvent(accepted, 'exception-reopened', reviewer, { target: { kind: 'exception', id: `missing:${REV}` }, reason: why, payload: { fieldId: REV } })];
    const r = runCase(DATA, events);
    const f = r.fields[REV];
    expect(f.status).toBe('missing');
    expect(hasCheckedReading(f)).toBe(false);
    expect(acceptanceEvents(Object.values(r.fields), 'Accept all', label)).toEqual([]);
    // kept for the record, with who accepted it, who turned it down and why
    const declined = r.state.declinedReadings[REV];
    expect(declined).toHaveLength(1);
    expect(declined[0]).toMatchObject({ by: reviewer.name, reason: why, acceptedBy: analyst.name, eventId: events[events.length - 1].id, reading: { value: 6_143_270_000, outcome: 'checked' } });
    const x = r.exceptions.find((e) => e.id === `missing:${REV}`)!;
    expect(x.status).toBe('open');
    expect(x.citations).toEqual([]);
    expect(x.detail).toContain(`was accepted by ${analyst.name} and then turned down by ${reviewer.name}: ${why}`);
    expect(x.detail).toContain('It is not offered again.');
    expect(x.detail).not.toContain('It is a suggestion and is not used until a person accepts it');

    // asked again, the model reads the same figure: it is not offered either
    const again = await record(events, RIGHT_AND_WRONG, [REV]);
    const r2 = runCase(DATA, again);
    expect(hasCheckedReading(r2.fields[REV])).toBe(false);
    expect(acceptanceEvents(Object.values(r2.fields), 'Accept all', label)).toEqual([]);
    expect(r2.state.declinedReadings[REV].map((d) => d.reading.eventId)).toEqual([events[1].id, again[again.length - 1].id]);
    expect(r2.exceptions.find((e) => e.id === `missing:${REV}`)!.detail).toContain('A later AI search read the same value again. It is not offered again.');

    // a checked reading of another figure is offered as usual
    const other = JSON.parse(JSON.stringify(again[again.length - 1])) as ReviewEvent;
    (other.payload as { readings: { value: number }[] }).readings[0].value = 6_150_000_000;
    other.id = 'ev-other';
    other.seq += 1;
    expect(hasCheckedReading(runCase(DATA, [...again, other]).fields[REV])).toBe(true);
  });

  // -------------------------------------------------------------------------------------------
  it('does not turn down a reading on reopening a value the person changed before recording it', async () => {
    const read = await record(start(), RIGHT_AND_WRONG, [REV]);
    const readingId = read[read.length - 1].id;
    // the person typed over the checked reading before recording it: the value is the person's own
    const [a] = acceptanceEvents([runCase(DATA, read).fields[REV]], 'Typed over the reading', label);
    const typedOver = [...read, makeEvent(read, a.type, analyst, { ...a.fields, after: 6_143_000_000 })];
    expect(runCase(DATA, typedOver).fields[REV].override!.ai).toBeTruthy();
    const why = 'The typed value is not on the page';
    const events = [...typedOver, makeEvent(typedOver, 'exception-reopened', reviewer, { target: { kind: 'exception', id: `missing:${REV}` }, reason: why, payload: { fieldId: REV } })];
    const r = runCase(DATA, events);
    const f = r.fields[REV];
    expect(f.status).toBe('missing');
    // the reading itself was never accepted: it is offered again, as it was
    expect(r.state.declinedReadings[REV] ?? []).toEqual([]);
    expect(f.aiReading).toMatchObject({ eventId: readingId, outcome: 'checked', value: 6_143_270_000 });
    expect(hasCheckedReading(f)).toBe(true);
    expect(acceptanceEvents(Object.values(r.fields), 'Accept all', label).map((x) => x.fields.target?.id)).toEqual([REV]);
    const x = r.exceptions.find((e) => e.id === `missing:${REV}`)!;
    expect(x.detail).not.toMatch(/accepted by|turned down|not offered again/);
    expect(x.detail).toContain('It is a suggestion and is not used until a person accepts it');
  });

  // -------------------------------------------------------------------------------------------
  it('keeps a checked reading that waits when a later answer for the same value is not checked', async () => {
    const first = await record(start(), RIGHT_AND_WRONG, [REV]);
    const checkedId = first[first.length - 1].id;
    expect(hasCheckedReading(runCase(DATA, first).fields[REV])).toBe(true);
    // asked again, the model finds nothing
    const notFound = await record(first, () => null, [REV]);
    expect(runCase(DATA, notFound).fields[REV].aiReading).toMatchObject({ outcome: 'checked', eventId: checkedId });
    // asked again, the model gives the figure of the next column
    const wrong = await record(first, (item) => (item.startsWith('Revenue from operations') ? { value: '5,208.61', quote: REVENUE_ROW } : null), [REV]);
    expect(runCase(DATA, wrong).fields[REV].aiReading).toMatchObject({ outcome: 'checked', eventId: checkedId });
    expect(hasCheckedReading(runCase(DATA, wrong).fields[REV])).toBe(true);
    // a reading that failed a check is replaced by a later checked one
    const failedFirst = await record(start(), (item) => (item.startsWith('Revenue from operations') ? { value: '5,208.61', quote: REVENUE_ROW } : null), [REV]);
    expect(runCase(DATA, failedFirst).fields[REV].aiReading?.outcome).toBe('failed-check');
    expect(hasCheckedReading(runCase(DATA, await record(failedFirst, RIGHT_AND_WRONG, [REV])).fields[REV])).toBe(true);
    // a checked reading whose page left the case no longer stands: what a later search found takes its place
    const removed = [...first, makeEvent(first, 'document-removed', analyst, { target: { kind: 'document', id: 'rhp' }, reason: 'Superseded' })];
    expect(runCase(DATA, removed).fields[REV].aiReading).toBeUndefined();
    expect(runCase(DATA, await record(removed, () => null, [REV])).fields[REV].aiReading?.outcome).toBe('not-found');
  });

  it('asks a new run only for the values with no checked reading waiting', async () => {
    const first = await record(start(), RIGHT_AND_WRONG);
    const r = runCase(DATA, first);
    // the fields "Fill gaps with AI" counts, plans and starts a run with (src/app/ai/FillGaps.tsx)
    const ask = fieldsToAsk(r);
    expect(gapFields(r).map((f) => f.id)).toContain(REV);
    expect(ask.map((f) => f.id)).not.toContain(REV);
    // the reading that failed a check is asked again
    expect(ask.map((f) => f.id)).toContain(PBT);
    expect(ask.map((f) => f.id)).toEqual(gapFields(r).filter((f) => f.id !== REV).map((f) => f.id));

    // a run that is given no list of fields asks those, and not the value whose reading waits
    api.handle((req) => reply(req, () => null));
    const at = api.requests.length;
    const run = await fillGaps(corpus, r, call, { retry: false });
    expect(run.readings.map((x) => x.fieldId)).toEqual(ask.map((f) => f.id));
    const asked = api.requests.slice(at).flatMap((q) => [...requestPrompt(q).matchAll(/^(?:\d+\. |Find this value in the attached pages: )(.+)$/gm)].map((m) => m[1]));
    expect(asked.some((x) => x.startsWith('Revenue from operations'))).toBe(false);
    expect(asked.some((x) => x.startsWith('Profit before tax'))).toBe(true);
  });
});
