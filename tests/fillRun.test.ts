// A run of "fill gaps with AI" that meets what a real model service does: an error that will
// repeat stops the run, an error that may pass is counted and its values are asked once more, a
// reply that was billed but gave no answer is counted in the spend, the cost limit holds with
// every request in flight counted at its full output limit, a retry of several values of one long
// chapter stays within the pages of one retry, and the record keeps every page the model read for
// a value. Every page here is made up: the company, the dates and the figures belong to no real offer.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiError, MAX_OUTPUT_TOKENS, callClaude, type AiCall, type AiReply, type AiRequest } from '../src/engine/ai/claude';
import { buildCorpus, buildPagesFile } from '../src/engine/ai/corpus';
import { fillGaps, planRetry, readingsEvent } from '../src/engine/ai/fill';
import { CaseCorpus, rankPages } from '../src/engine/ai/tasks';
import { DEFAULT_PARAMS } from '../src/engine/params';
import { runCase, type CaseData } from '../src/engine/pipeline';
import { DEMO_USERS, makeEvent } from '../src/engine/review/events';
import type { AiReading, Candidate, FieldRecord, Line, ParsedDocument, ParsedPage, ReviewEvent, SourceDocument } from '../src/engine/types';
import { type MockApi, type MockBlock, type MockRequest, cite, requestPrompt, startMockApi } from './helpers/mockMessagesApi';

// ---------------------------------------------------------------------------------------------
// A made-up case
// ---------------------------------------------------------------------------------------------

/** A line of text cells: [x, text] pairs; a cell is five points wide per character. */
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

function sourceDocument(docId: string, docType: SourceDocument['docType'], confidentiality: SourceDocument['confidentiality'], pageCount: number, rank: number): SourceDocument {
  return {
    docId, fileName: `${docId}.pdf`, docType, title: docId, versionLabel: '', versionDate: null, sourceOwner: '', confidentiality, checksumSha256: '', sizeBytes: 0,
    mediaType: 'application/pdf', ingestedAt: '2026-10-14T10:00:00+05:30', ingestedBy: 'u', pageCount, ocrPages: [], hierarchyRank: rank,
  };
}
const parsedOf = (docId: string, pages: ParsedPage[]): ParsedDocument => ({ docId, pages, printedPageIndex: {}, sections: [], warnings: [] });

const SUMMARY = 'SUMMARY OF FINANCIAL INFORMATION';
const RHP_PAGES: ParsedPage[] = [
  page([prose(740, 'RED HERRING PROSPECTUS'), prose(720, 'WESTBROOK VALVES LIMITED'), prose(700, 'Initial public offer of Equity Shares of face value of ₹ 2 each')], 1),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF PROFIT AND LOSS'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Revenue from operations', '3,846.52', '3,217.09', '2,705.66'),
      row(694, 'Other income', '42.18', '37.91', '31.47'),
      row(682, 'Total income', '3,888.70', '3,255.00', '2,736.90'),
      row(670, 'Employee benefits expense', '402.73', '361.58', '318.06'),
      row(658, 'Finance costs', '96.37', '88.15', '79.42'),
      row(646, 'Depreciation and amortisation expense', '137.64', '121.39', '109.81'),
      row(634, 'Profit before tax', '421.63', '366.27', '298.14'),
      row(622, 'Profit for the year', '315.08', '273.55', '222.71'),
    ],
    2,
    SUMMARY,
  ),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF ASSETS AND LIABILITIES'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Total assets', '5,612.39', '4,987.25', '4,403.16'),
      row(682, 'Total equity', '2,318.47', '2,003.39', '1,729.84'),
    ],
    3,
    SUMMARY,
  ),
  ...[4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) =>
    page([prose(750, `Risk factor ${n}`), prose(730, `We buy castings from a few foundries and a delay at works ${n} could harm our operations and our revenue.`), prose(710, 'Our cash flows and finance costs may vary from year to year.')], n, 'RISK FACTORS'),
  ),
  page(
    [
      prose(750, 'SUMMARY OF RESTATED STATEMENT OF CASH FLOWS'),
      line(736, [430, '(₹ in million)']),
      YEARS(722),
      row(706, 'Net cash generated from operating activities', '512.86', '447.03', '389.75'),
    ],
    16,
    SUMMARY,
  ),
];
const DOCS = [sourceDocument('rhp', 'RHP', 'PUBLIC', RHP_PAGES.length, 1)];

let n = 0;
/** A value the readers did read, on a page of the prospectus. */
const stated = (fieldKey: string, period: string | null, value: number, pageNo: number): Candidate =>
  ({ id: `c${n++}`, fieldKey, period, value, unit: 'INR', rawText: String(value), citation: { docId: 'rhp', fileName: 'rhp.pdf', docType: 'RHP', page: pageNo, section: SUMMARY, excerpt: '' }, confidence: 0.95, method: 'table', hierarchyRank: 1, precision: 10_000 }) as Candidate;

/** The readers read the two earlier years and some lines of Fiscal 2026, and left the rest of Fiscal 2026 empty. */
const DATA: CaseData = {
  caseId: 'made-up-run',
  title: 'Made-up case',
  createdAt: '2026-10-14T10:00:00+05:30',
  createdBy: 'u',
  docs: DOCS,
  candidates: [
    stated('fin.revenue', 'FY2025', 3_217_090_000, 2),
    stated('fin.revenue', 'FY2024', 2_705_660_000, 2),
    stated('fin.pbt', 'FY2025', 366_270_000, 2),
    stated('fin.totalAssets', 'FY2025', 4_987_250_000, 3),
    stated('fin.cfo', 'FY2025', 447_030_000, 16),
    stated('fin.pat', 'FY2026', 315_080_000, 2),
    stated('fin.totalEquity', 'FY2026', 2_318_470_000, 3),
    stated('fin.otherIncome', 'FY2026', 42_180_000, 2),
    stated('fin.totalIncome', 'FY2026', 3_888_700_000, 2),
    stated('fin.totalBorrowings', 'FY2026', 1_074_330_000, 3),
    stated('fin.pat', 'FY2025', 273_550_000, 2),
    stated('fin.totalEquity', 'FY2025', 2_003_390_000, 3),
    stated('fin.otherIncome', 'FY2025', 37_910_000, 2),
    stated('fin.totalIncome', 'FY2025', 3_255_000_000, 2),
    stated('fin.pat', 'FY2024', 222_710_000, 2),
    stated('fin.totalEquity', 'FY2024', 1_729_840_000, 3),
    stated('fin.otherIncome', 'FY2024', 31_470_000, 2),
    stated('fin.totalIncome', 'FY2024', 2_736_900_000, 2),
  ],
  docNotes: {},
  baseParams: DEFAULT_PARAMS,
  events: [],
};

const corpus = new CaseCorpus(buildCorpus(buildPagesFile(DOCS, { rhp: parsedOf('rhp', RHP_PAGES) }), DOCS), DOCS);
const base = runCase(DATA);
const F = (id: string): FieldRecord => {
  const f = base.fields[id];
  if (!f || f.status !== 'missing') throw new Error(`not a gap of the made-up case: ${id}`);
  return f;
};
/** Five gaps of the statements, each asked in a request of its own when maxFields is 1. */
const FIVE = () => [F('fin.revenue@FY2026'), F('fin.pbt@FY2026'), F('fin.financeCost@FY2026'), F('fin.totalAssets@FY2026'), F('fin.cfo@FY2026')];
const analyst = DEMO_USERS.find((u) => u.role === 'analyst')!;
const key = (p: { docId: string; page: number }) => `${p.docId}|${p.page}`;
const reasonOf = (run: Awaited<ReturnType<typeof fillGaps>>) => readingsEvent(corpus, base, run, DATA.caseId).fields.reason!;
const recordedReadings = (run: Awaited<ReturnType<typeof fillGaps>>) => (readingsEvent(corpus, base, run, DATA.caseId).fields.payload as { readings: Omit<AiReading, 'eventId' | 'at'>[] }).readings;

// ---------------------------------------------------------------------------------------------
// Stand-in replies
// ---------------------------------------------------------------------------------------------

/** A reply, written by a function instead of a service, that finds none of the values asked. */
function nothingFound(req: AiRequest, usage: AiReply['usage'] = { inputTokens: 1000, outputTokens: 50 }): AiReply {
  const prompt = req.content.filter((c) => c.type === 'text').map((c) => (c as { text: string }).text).join('\n');
  const items = [...prompt.matchAll(/^(\d+)\. /gm)].map((m) => m[1]);
  const text = (items.length ? items : ['']).map((k) => `${k ? `${k}. ` : ''}value: NOT FOUND\n${k ? `${k}. ` : ''}unit: none\n${k ? `${k}. ` : ''}where: not stated on the attached pages\n`).join('');
  return { blocks: [{ text, citations: [] }], text, model: 'claude-opus-5-5', requestedModel: 'claude-opus-5-5', fallback: false, stopReason: 'end_turn', usage };
}
/** The characters of the pages a request carries. */
const pageChars = (req: AiRequest) => req.content.reduce((a, c) => a + (c.type === 'document' && c.source.type === 'text' ? c.source.data.length : 0), 0);

/** The values a stand-in request asks for, in its own order. */
const askedIn = (req: MockRequest): string[] => {
  const prompt = requestPrompt(req);
  const items = [...prompt.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => m[2]);
  if (items.length) return items;
  const one = /^Find this value in the attached pages: (.+)$/m.exec(prompt);
  return [one ? one[1] : prompt];
};
/** A stand-in reply that gives revenue from its row and finds nothing else. */
function revenueOnly(req: MockRequest): { kind: 'reply'; blocks: MockBlock[] } {
  const items = askedIn(req);
  const many = /^Find each of these/.test(requestPrompt(req));
  const blocks: MockBlock[] = [];
  items.forEach((item, i) => {
    const k = many ? `${i + 1}. ` : '';
    const c = item.startsWith('Revenue from operations') ? cite(req, 'Revenue from operations 3,846.52 3,217.09 2,705.66') : null;
    if (!c) blocks.push({ text: `${k}value: NOT FOUND\n${k}unit: none\n${k}where: not stated on the attached pages\n` });
    else blocks.push({ text: `${k}value: ` }, { text: '3,846.52', citations: [c] }, { text: `\n${k}unit: ₹ million\n${k}where: the row quoted\n` });
  });
  return { kind: 'reply', blocks };
}

/** A local server that answers every request with the given handler, and counts the requests. */
async function rawServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<{ url: string; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    req.resume();
    req.on('end', () => handler(req, res));
  });
  await new Promise<void>((ok) => server.listen(0, 'localhost', ok));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    hits: () => hits,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections();
        server.close(() => ok());
      }),
  };
}

describe('a gap-filling run against a real service', () => {
  let api: MockApi;
  let call: AiCall;
  beforeAll(async () => {
    api = await startMockApi();
    call = (req) => callClaude({ baseUrl: api.url, model: 'claude-opus-5-5', apiKey: 'test-key' }, req);
  });
  afterAll(async () => {
    await api.close();
  });

  it('has the gaps the tests ask for', () => {
    expect(FIVE().map((f) => f.status)).toEqual(['missing', 'missing', 'missing', 'missing', 'missing']);
    expect(F('fin.depreciation@FY2026').status).toBe('missing');
  });

  // -------------------------------------------------------------------------------------------
  describe('an error every request would meet stops the run', () => {
    it('stops at a lost connection or a timeout when no request has been answered yet', async () => {
      for (const [kind, message] of [
        ['connection', 'Could not reach the made-up host. Check the base URL and the network.'],
        ['timeout', 'The request to the made-up host timed out.'],
      ] as const) {
        let calls = 0;
        const down: AiCall = async () => {
          calls++;
          throw new AiError(kind, message);
        };
        const run = await fillGaps(corpus, base, down, { fields: FIVE(), maxFields: 1, parallel: 1 });
        expect(calls).toBe(1);
        expect(run.progress.stopped).toBe('error');
        expect(run.progress.message).toBe(message);
        expect(run.readings.map((r) => r.outcome)).toEqual(['error', 'not-asked', 'not-asked', 'not-asked', 'not-asked']);
        for (const r of run.readings.slice(1)) expect(r.note).toBe(`Not asked: ${message}`);
      }
    });

    it('goes on after one lost connection between answers, and stops at the second in a row', async () => {
      // answered, lost, answered, lost, lost
      const script = ['ok', 'lost', 'ok', 'lost', 'lost', 'ok', 'ok'];
      let calls = 0;
      const shaky: AiCall = async (req) => {
        const what = script[calls++];
        if (what === 'lost') throw new AiError('connection', 'Could not reach the made-up host.');
        return nothingFound(req);
      };
      const fields = [...FIVE(), F('fin.depreciation@FY2026')];
      const run = await fillGaps(corpus, base, shaky, { fields, maxFields: 1, parallel: 1, retry: false });
      expect(calls).toBe(5);
      expect(run.progress.stopped).toBe('error');
      expect(run.requests).toHaveLength(5);
      expect(run.readings.map((r) => r.outcome)).toEqual(['not-found', 'error', 'not-found', 'error', 'error', 'not-asked']);
    });

    it('stops at the first request when the connection is lost on every try, through the real client', async () => {
      // the server drops every connection: the client tries each request three times (two retries)
      const srv = await rawServer((req) => req.socket.destroy());
      try {
        const lost: AiCall = (req) => callClaude({ baseUrl: srv.url, model: 'claude-opus-5-5', apiKey: 'test-key' }, req);
        const run = await fillGaps(corpus, base, lost, { fields: FIVE(), maxFields: 1, parallel: 1 });
        expect(run.progress.stopped).toBe('error');
        expect(run.progress.message).toMatch(new RegExp(`^Could not reach ${new URL(srv.url).host}\\.`));
        expect(run.requests).toHaveLength(1);
        expect(srv.hits()).toBe(3);
      } finally {
        await srv.close();
      }
    }, 40_000);

    it('stops when the same refusal of the request comes twice in a row, and not for two different ones', async () => {
      const at = api.requests.length;
      api.handle(() => ({ kind: 'error', status: 400, type: 'invalid_request_error', message: 'this gateway does not take adaptive thinking' }));
      const run = await fillGaps(corpus, base, call, { fields: FIVE(), maxFields: 1, parallel: 1 });
      expect(api.requests.length - at).toBe(2);
      expect(run.progress.stopped).toBe('error');
      expect(run.progress.message).toBe('The request was refused: this gateway does not take adaptive thinking');

      // a refusal that names something of its own request is not one every request would meet
      let k = 0;
      const from = api.requests.length;
      api.handle(() => ({ kind: 'error', status: 400, type: 'invalid_request_error', message: `request ${++k} is too large` }));
      const own = await fillGaps(corpus, base, call, { fields: FIVE(), maxFields: 1, parallel: 1, retry: false });
      expect(own.progress.stopped).toBeNull();
      expect(api.requests.length - from).toBe(5);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('a request that failed on an error that may pass', () => {
    const RATE = 'The rate limit for this key was reached. Wait a minute and try again.';

    it('is counted apart from a value not asked, and its values are asked once more', async () => {
      let calls = 0;
      const limited: AiCall = async () => {
        calls++;
        throw new AiError('rate-limit', RATE, 429);
      };
      const run = await fillGaps(corpus, base, limited, { fields: FIVE(), maxFields: 1, parallel: 1 });
      expect(run.progress).toMatchObject({ fields: 5, checked: 0, failedCheck: 0, notFound: 0, errors: 5, firstError: RATE, stopped: null });
      // each value is asked once more, and not a third time
      expect(run.requests.filter((q) => q.attempt === 1)).toHaveLength(5);
      expect(run.requests.filter((q) => q.attempt === 2)).toHaveLength(5);
      expect(calls).toBe(10);
      for (const r of run.readings) expect(r).toMatchObject({ outcome: 'error', attempts: 2, note: RATE });
      // the record says why nothing was read, and does not call the values not asked
      const reason = reasonOf(run);
      expect(reason).toContain(`5 not read: the request failed (${RATE})`);
      expect(reason).not.toMatch(/not asked/);
    });

    it('is read when it is asked once more, and counted as asked once', async () => {
      let calls = 0;
      // the first request of every value fails on the service's side; the stand-in answers the rest
      const flaky: AiCall = async (req) => {
        if (calls++ < 5) throw new AiError('server', 'The model service returned an error (529). Try again shortly.', 529);
        return call(req);
      };
      api.handle(revenueOnly);
      const run = await fillGaps(corpus, base, flaky, { fields: FIVE(), maxFields: 1, parallel: 1 });
      const revenue = run.readings[0];
      expect(revenue).toMatchObject({ outcome: 'checked', attempts: 2 });
      expect(revenue.result).toMatchObject({ value: 3_846_520_000, verified: true });
      expect(run.progress).toMatchObject({ checked: 1, notFound: 4, errors: 0, stopped: null });
      expect(run.progress.firstError).toBeUndefined();
      expect(reasonOf(run)).toBe('AI search for 5 missing values: 1 read and checked, 0 failed a check, 4 not found');
      // the model answered once for it: the record says so, with the pages of that one request
      const [rec] = recordedReadings(run);
      expect(rec).toMatchObject({ fieldId: 'fin.revenue@FY2026', outcome: 'checked', attempts: 1 });
      const answered = run.requests.filter((q) => !q.error && q.fieldIds.includes('fin.revenue@FY2026'));
      expect(answered).toHaveLength(1);
      expect(rec.pages.map(key).sort()).toEqual(answered[0].pages.map(key).sort());
    });

    it('is not asked again when the request itself was refused or cut off: the same request would fail again', async () => {
      const at = api.requests.length;
      api.handle(() => ({ kind: 'reply', blocks: [{ text: 'x'.repeat(400) }], stopReason: 'max_tokens', inputTokens: 2000 }));
      const run = await fillGaps(corpus, base, call, { fields: [F('fin.revenue@FY2026')] });
      expect(api.requests.length - at).toBe(1);
      expect(run.readings[0].outcome).toBe('error');
      expect(run.progress.errors).toBe(1);
      expect(run.progress.firstError).toMatch(/cut off at the output limit/);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the spend', () => {
    it('counts the tokens of a reply that was cut off at the output limit or refused', async () => {
      for (const stop of ['max_tokens', 'refusal'] as const) {
        api.handle(() => ({
          kind: 'reply',
          blocks: [{ text: 'x'.repeat(4000) }],
          stopReason: stop,
          inputTokens: 48_000,
          ...(stop === 'refusal' ? { stopDetails: { type: 'refusal' as const, category: null, explanation: null } } : {}),
        }));
        const err = await call({ system: 's', content: [{ type: 'text', text: 'q' }] }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(AiError);
        expect(err).toMatchObject({ kind: stop === 'refusal' ? 'refused' : 'truncated', usage: { inputTokens: 48_000, outputTokens: 1000 } });

        const run = await fillGaps(corpus, base, call, { fields: [F('fin.revenue@FY2026')], price: [4, 20], costLimitUsd: 15, retry: false });
        expect(run.progress).toMatchObject({ inputTokens: 48_000, outputTokens: 1000 });
        expect(run.progress.costUsd).toBeCloseTo((48_000 * 4 + 1000 * 20) / 1e6, 9);
        expect(run.requests[0]).toMatchObject({ inputTokens: 48_000, outputTokens: 1000 });
        expect(run.requests[0].error).toBeTruthy();
      }
    });

    it('counts the input of a reply whose stream broke off after it began', async () => {
      const srv = await rawServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        const usage = { input_tokens: 31_500, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
        res.write(`event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_x', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage } })}\n\n`);
        setTimeout(() => req.socket.destroy(), 50);
      });
      try {
        const broken: AiCall = (req) => callClaude({ baseUrl: srv.url, model: 'claude-opus-5-5', apiKey: 'test-key' }, req);
        const run = await fillGaps(corpus, base, broken, { fields: [F('fin.revenue@FY2026')], price: [4, 20], retry: false });
        expect(run.readings[0].outcome).toBe('error');
        expect(run.progress.inputTokens).toBe(31_500);
        expect(run.progress.costUsd).toBeGreaterThanOrEqual((31_500 * 4) / 1e6);
      } finally {
        await srv.close();
      }
    }, 40_000);

    it('asks the model for no more output than the limit the cost check counts', async () => {
      api.handle((req) => revenueOnly(req));
      const at = api.requests.length;
      await fillGaps(corpus, base, call, { fields: [F('fin.revenue@FY2026')], retry: false });
      expect(MAX_OUTPUT_TOKENS).toBe(64_000);
      expect(api.requests[at].body.max_tokens).toBe(MAX_OUTPUT_TOKENS);
    });

    it('waits for a request in flight to end before it stops at the cost limit', async () => {
      // replies that use far less than a request is counted at while it is in flight
      const brief: AiCall = async (req) => {
        await new Promise((ok) => setTimeout(ok, 20));
        return nothingFound(req, { inputTokens: Math.ceil(pageChars(req) / 3), outputTokens: 900 });
      };
      for (const parallel of [4, 8]) {
        const run = await fillGaps(corpus, base, brief, { fields: FIVE(), maxFields: 1, parallel, retry: false, price: [4, 20], costLimitUsd: 5 });
        // four requests counted at their full output limit would pass US$5; the fourth waits for one of the first three to end
        expect(run.requests.length).toBe(5);
        expect(run.progress.stopped).toBeNull();
        expect(run.readings.filter((r) => r.outcome === 'not-asked')).toEqual([]);
        expect(run.progress.costUsd!).toBeLessThanOrEqual(5);
      }
    });

    it('never passes its cost limit, with every request in flight counted at its full output limit', async () => {
      // each reply thinks up to the output limit; the input is no more than the estimate
      const thinking: AiCall = async (req) => {
        await new Promise((ok) => setTimeout(ok, 20));
        return nothingFound(req, { inputTokens: Math.ceil(pageChars(req) / 3), outputTokens: 64_000 });
      };
      for (const parallel of [1, 4]) {
        const run = await fillGaps(corpus, base, thinking, { fields: FIVE(), maxFields: 1, parallel, retry: false, price: [4, 20], costLimitUsd: 3 });
        expect(run.requests.length).toBeGreaterThan(0);
        expect(run.progress.stopped).toBe('cost-limit');
        expect(run.progress.costUsd!).toBeLessThanOrEqual(3);
        expect(run.readings.filter((r) => r.outcome === 'not-asked').length).toBeGreaterThan(0);
      }
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('the pages a value was asked with', () => {
    it('records every page the model read for a value asked twice, each once', async () => {
      api.handle((req) => revenueOnly(req));
      const f = F('fin.cfo@FY2026');
      const run = await fillGaps(corpus, base, call, { fields: [f] });
      expect(run.requests.map((q) => q.attempt)).toEqual([1, 2]);
      const union = new Set(run.requests.flatMap((q) => q.pages.map(key)));
      // the retry alone does not carry every page the first request did
      expect(union.size).toBeGreaterThan(run.requests[1].pages.length);
      const [rec] = recordedReadings(run);
      expect(rec).toMatchObject({ outcome: 'not-found', attempts: 2 });
      expect(rec.pages.map(key)).toEqual([...new Set(rec.pages.map(key))]);
      expect(new Set(rec.pages.map(key))).toEqual(union);
      // the exception counts the pages the model read
      const ev = readingsEvent(corpus, base, run, DATA.caseId);
      const events: ReviewEvent[] = [makeEvent([], ev.type, analyst, ev.fields)];
      const x = runCase(DATA, events).exceptions.find((e) => e.id === `missing:${f.id}`)!;
      expect(x.detail).toContain(`An AI search of ${union.size} public pages did not find it either.`);
    });

    it('leaves out the pages of a request that failed, and does not count it as asked', async () => {
      let calls = 0;
      // the first request is answered; the retry fails on the service's side
      const second: AiCall = async (req) => {
        if (calls++ === 1) throw new AiError('server', 'The model service returned an error (500). Try again shortly.', 500);
        return nothingFound(req);
      };
      const run = await fillGaps(corpus, base, second, { fields: [F('fin.cfo@FY2026')] });
      expect(run.requests.map((q) => [q.attempt, !!q.error])).toEqual([
        [1, false],
        [2, true],
      ]);
      expect(run.readings[0]).toMatchObject({ outcome: 'not-found', attempts: 2 });
      const [rec] = recordedReadings(run);
      expect(rec).toMatchObject({ outcome: 'not-found', attempts: 1 });
      expect(rec.pages.map(key).sort()).toEqual(run.requests[0].pages.map(key).sort());
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The retry of several values of one long chapter
// ---------------------------------------------------------------------------------------------

describe('the retry of several values of one long chapter', () => {
  const ITEMS = ['Revenue from operations', 'Profit before tax', 'Finance costs', 'Total assets', 'Trade receivables', 'Inventories', 'Total borrowings', 'Other income', 'Employee benefits expense', 'Cost of materials consumed', 'Cash and cash equivalents'];
  const CHAPTER = 'RESTATED FINANCIAL INFORMATION';
  const pages: ParsedPage[] = [
    page([prose(750, 'RED HERRING PROSPECTUS'), prose(730, 'Made-up pumps limited')], 1),
    ...Array.from({ length: 40 }, (_, i) =>
      page([prose(750, `Note ${i + 1}`), prose(730, `${ITEMS[i % ITEMS.length]} and ${ITEMS[(i * 7 + 3) % ITEMS.length]} for the year, schedule ${i + 1}`), prose(710, `See also ${ITEMS[(i * 5 + 1) % ITEMS.length]}`)], i + 2, CHAPTER),
    ),
    ...Array.from({ length: 20 }, (_, i) => page([prose(750, `Our business ${i + 1}`), prose(730, `${ITEMS[(i * 3) % ITEMS.length]} grew at our plant ${i + 1}`)], i + 42, 'OUR BUSINESS')),
  ];
  const docs = [sourceDocument('rhp', 'RHP', 'PUBLIC', pages.length, 1)];
  const long = new CaseCorpus(buildCorpus(buildPagesFile(docs, { rhp: parsedOf('rhp', pages) }), docs), docs);
  const field = (fieldKey: string, label: string): FieldRecord =>
    ({ id: `${fieldKey}@FY2026`, fieldKey, label, period: 'FY2026', unit: 'INR', status: 'missing', candidates: [], primary: null, group: 'financial', mandatory: 'critical' }) as unknown as FieldRecord;
  const fields = [
    field('fin.revenue', 'Revenue from operations'),
    field('fin.pbt', 'Profit before tax'),
    field('fin.financeCost', 'Finance cost'),
    field('fin.totalAssets', 'Total assets'),
    field('fin.inventories', 'Inventories'),
    field('fin.tradeReceivables', 'Trade receivables'),
  ];
  const record = Object.fromEntries(fields.map((f) => [f.id, f]));

  it('sends one set of the chapter’s best pages, in page order, and stays within the pages of one retry request', () => {
    for (const [o, most] of [
      [{}, 48],
      [{ retryMaxPages: 36 }, 36],
    ] as const) {
      const plan = planRetry(long, fields, record, new Map(), o);
      // every value is asked once
      expect(plan.flatMap((q) => q.fields.map((f) => f.id)).sort()).toEqual(fields.map((f) => f.id).sort());
      for (const q of plan) {
        // the chapter's best pages for all the values of the request (24 of its 40), then the next pages of the search
        expect(q.pages.length).toBeLessThanOrEqual(most);
        const head = q.pages.slice(0, 24);
        for (const p of head) expect(p.section).toBe(CHAPTER);
        expect(head.map((p) => p.page)).toEqual([...head.map((p) => p.page)].sort((a, b) => a - b));
        expect(new Set(q.pages).size).toBe(q.pages.length);
        expect(q.hits.map(key)).toEqual(q.pages.map(key));
        // the page the search ranks first for each value is sent with it
        for (const f of q.fields) expect(q.pages).toContain(long.pages[rankPages(long, f)[0].i]);
      }
      // values of one chapter are still asked together
      expect(plan.length).toBeLessThan(fields.length);
    }
  });

  it('plans one value alone as before: its own best pages of the chapter, then its next pages', () => {
    const [one] = planRetry(long, [fields[0]], record, new Map());
    const chapter = one.pages.filter((p, i) => i < 24);
    expect(chapter.every((p) => p.section === CHAPTER)).toBe(true);
    expect(one.pages.length).toBe(30);
    const ranked = rankPages(long, fields[0]).map((h) => long.pages[h.i]);
    const best = ranked.filter((p) => p.section === CHAPTER).slice(0, 24);
    expect(new Set(chapter)).toEqual(new Set(best));
  });
});
